// Full-screen camera: tap for a photo, hold for a video, live filters (WebGL), flash (torch or screen), front/back switch.
import { h, $, toast } from './util.js';

const lum = [0.2126, 0.7152, 0.0722];
const sat = (s) => lum.flatMap((_, row) => lum.map((l, col) => l * (1 - s) + (row === col ? s : 0)));
const mul = (a, k) => a.map((v) => v * k);
export const FILTERS = [
  { name: 'Normal', m: sat(1), o: [0, 0, 0], v: 0 },
  { name: 'Warm', m: [1.1, 0, 0, 0, 1.02, 0, 0, 0, 0.88], o: [0.02, 0.01, 0], v: 0.15 },
  { name: 'Cool', m: [0.9, 0, 0, 0, 1, 0, 0, 0, 1.12], o: [0, 0.01, 0.03], v: 0.15 },
  { name: 'Vivid', m: sat(1.6), o: [-0.03, -0.03, -0.03], v: 0.1 },
  { name: 'Fade', m: mul(sat(0.75), 0.88), o: [0.1, 0.1, 0.11], v: 0 },
  { name: 'Sepia', m: [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131], o: [0, 0, 0], v: 0.25 },
  { name: 'Mono', m: sat(0), o: [0, 0, 0], v: 0 },
  { name: 'Noir', m: mul(sat(0), 1.35), o: [-0.18, -0.18, -0.18], v: 0.45 },
];

const VS = 'attribute vec2 p;varying vec2 uv;void main(){uv=p*0.5+0.5;gl_Position=vec4(p,0.,1.);}';
const FS = `precision mediump float;varying vec2 uv;uniform sampler2D t;uniform mat3 m;uniform vec3 o;uniform float vig;uniform float flip;
void main(){vec2 c=vec2(flip>0.5?1.-uv.x:uv.x,1.-uv.y);vec3 col=m*texture2D(t,c).rgb+o;
float d=distance(uv,vec2(.5));col*=1.-vig*smoothstep(.35,.85,d);gl_FragColor=vec4(clamp(col,0.,1.),1.);}`;

function makeRenderer(canvas) {
  const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, alpha: false });
  if (!gl) return null;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  const u = (n) => gl.getUniformLocation(prog, n);
  return (video, f, flip) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);
    // GL wants column-major; our matrices are row-major, so transpose by passing transpose=false with swapped data
    const t = [f.m[0], f.m[3], f.m[6], f.m[1], f.m[4], f.m[7], f.m[2], f.m[5], f.m[8]];
    gl.uniformMatrix3fv(u('m'), false, t); gl.uniform3fv(u('o'), f.o); gl.uniform1f(u('vig'), f.v); gl.uniform1f(u('flip'), flip ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
}

const MODES = [['saved', 'Saved', 0], ['timed10', '10 seconds', 10], ['timed3600', '1 hour', 3600], ['timed86400', '1 day', 86400], ['view_once', 'View once', 0]];
export const modeLabel = (m) => MODES.find((x) => x[0] === m)?.[1] || 'Saved';
export const modeToApi = (m) => { const e = MODES.find((x) => x[0] === m) || MODES[0]; return e[0] === 'saved' ? { mode: 'saved' } : e[0] === 'view_once' ? { mode: 'view_once' } : { mode: 'timed', seconds: e[2] }; };
export { MODES };

/** Opens the camera. `send({blob, kind, mode, caption})` is called when the user sends; the promise resolves when the camera closes. */
export function openCamera({ send, mode: startMode = 'saved' }) {
  return new Promise((resolve) => {
    let facing = 'user', stream = null, track = null, filter = 0, flash = (() => { try { return localStorage.getItem('cam-flash') || 'off'; } catch { return 'off'; } })(), raf = 0, recorder = null, chunks = [], micTrack = null;
    let mode = startMode, closed = false, review = null, holdTimer = 0, recTimer = 0, recStart = 0, torchOn = false;
    const video = h('video', { class: 'cam-src', playsInline: true, muted: true, autoplay: true });
    const canvas = h('canvas', { class: 'cam-view' });
    const render = makeRenderer(canvas);
    const ctx2d = render ? null : canvas.getContext('2d');
    const screenFlash = h('div', { class: 'cam-flash' });
    const ringLight = h('div', { class: 'cam-ringlight' });
    const flashBtn = h('button', { class: 'cam-btn', 'aria-label': 'Flash', onclick: () => { flash = flash === 'off' ? 'shutter' : flash === 'shutter' ? 'ring' : 'off'; try { localStorage.setItem('cam-flash', flash); } catch { /* ignore */ } paint(); ring_(); } });
    const flipBtn = h('button', { class: 'cam-btn', 'aria-label': 'Switch camera', onclick: () => { facing = facing === 'user' ? 'environment' : 'user'; start(); } }, '⟲');
    const shutter = h('button', { class: 'shutter', 'aria-label': 'Take photo or hold to record' });
    const ring = h('div', { class: 'ring' });
    const strip = h('div', { class: 'filters' }, FILTERS.map((f, i) => h('button', { class: 'chip' + (i === 0 ? ' on' : ''), onclick: (e) => { filter = i; for (const c of strip.children) c.classList.remove('on'); e.currentTarget.classList.add('on'); } }, f.name)));
    const msg = h('div', { class: 'cam-msg' });
    const live = h('div', { class: 'cam-live' }, video, canvas, ringLight, screenFlash, msg,
      h('div', { class: 'cam-top' }, h('button', { class: 'cam-btn', 'aria-label': 'Close', onclick: () => close() }, '✕'), h('div', { class: 'grow' }), flashBtn, flipBtn),
      h('div', { class: 'cam-bottom' }, strip, h('div', { class: 'shutter-wrap' }, ring, shutter)));
    const root = h('div', { class: 'cam' }, live);
    document.body.append(root);
    const paint = () => { flashBtn.textContent = flash === 'ring' ? '◎ Ring light' : flash === 'shutter' ? '⚡ On shutter' : '⚡ Off'; flashBtn.classList.toggle('on', flash !== 'off'); };
    paint();

    const frame = () => {
      if (closed) return;
      raf = requestAnimationFrame(frame);
      if (video.readyState < 2 || !video.videoWidth) return;
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.round(video.videoWidth * scale), hh = Math.round(video.videoHeight * scale);
      if (canvas.width !== w || canvas.height !== hh) { canvas.width = w; canvas.height = hh; }
      if (render) render(video, FILTERS[filter], facing === 'user');
      else { ctx2d.save(); if (facing === 'user') { ctx2d.translate(w, 0); ctx2d.scale(-1, 1); } ctx2d.drawImage(video, 0, 0, w, hh); ctx2d.restore(); }
    };

    async function start() {
      stream?.getTracks().forEach((t) => t.stop());
      msg.textContent = '';
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      } catch (e) { msg.textContent = e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow it in your browser settings.' : 'No camera available.'; return; }
      track = stream.getVideoTracks()[0];
      video.srcObject = stream; await video.play().catch(() => {});
      cancelAnimationFrame(raf); frame(); ring_();
    }

    const hasTorch = () => !!(track?.getCapabilities?.().torch);
    // Ring light: stays lit while the camera is open (rear: torch, front: a bright ring around the preview).
    async function ring_() {
      const lit = flash === 'ring';
      ringLight.classList.toggle('on', lit && !(facing === 'environment' && hasTorch()));
      if (!track || !hasTorch() || facing !== 'environment') return;
      try { await track.applyConstraints({ advanced: [{ torch: lit }] }); torchOn = lit; } catch { if (lit) toast('This camera has no torch'); }
    }
    async function flashOn() {
      if (flash !== 'shutter') return;
      if (facing === 'environment' && hasTorch()) { try { await track.applyConstraints({ advanced: [{ torch: true }] }); torchOn = true; await new Promise((r) => setTimeout(r, 250)); return; } catch { /* fall through */ } }
      screenFlash.classList.add('on'); await new Promise((r) => setTimeout(r, 300));
    }
    async function flashOff() {
      screenFlash.classList.remove('on');
      if (torchOn && flash !== 'ring') { torchOn = false; try { await track.applyConstraints({ advanced: [{ torch: false }] }); } catch { /* ignore */ } }
    }

    async function photo() {
      await flashOn();
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
      await flashOff();
      if (blob) showReview(blob, 'image');
    }

    async function beginVideo() {
      if (!window.MediaRecorder) { toast('Video recording is not supported here'); return; }
      const out = canvas.captureStream(30);
      if (!micTrack || micTrack.readyState !== 'live') {
        try { micTrack = (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0]; } catch { micTrack = null; }
      }
      if (micTrack) out.addTrack(micTrack);
      const type = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
      try { recorder = new MediaRecorder(out, type ? { mimeType: type, videoBitsPerSecond: 2_500_000 } : undefined); } catch { toast('Could not start recording'); return; }
      chunks = []; recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.onstop = () => {
        clearInterval(recTimer); shutter.classList.remove('rec'); ring.style.setProperty('--p', 0); flashOff();
        const mime = (recorder.mimeType || type || 'video/webm').split(';')[0];
        const blob = new Blob(chunks, { type: mime }); recorder = null;
        if (blob.size) showReview(blob, 'video');
      };
      await flashOn();
      recorder.start(250); recStart = Date.now(); shutter.classList.add('rec');
      recTimer = setInterval(() => {
        const p = (Date.now() - recStart) / 30000; ring.style.setProperty('--p', Math.min(1, p));
        if (p >= 1) endVideo();
      }, 100);
    }
    const endVideo = () => { if (recorder && recorder.state !== 'inactive') recorder.stop(); };

    // tap = photo, hold = video
    let holding = false;
    shutter.addEventListener('pointerdown', (e) => {
      e.preventDefault(); try { shutter.setPointerCapture(e.pointerId); } catch { /* synthetic events have no pointer to capture */ } holding = false;
      holdTimer = setTimeout(() => { holding = true; beginVideo(); }, 350);
    });
    const release = () => { clearTimeout(holdTimer); if (holding) endVideo(); else if (holdTimer) photo(); holdTimer = 0; };
    shutter.addEventListener('pointerup', release);
    shutter.addEventListener('pointercancel', () => { clearTimeout(holdTimer); holdTimer = 0; if (holding) endVideo(); });

    function showReview(blob, kind) {
      cancelAnimationFrame(raf);
      const url = URL.createObjectURL(blob);
      const media = kind === 'image' ? h('img', { src: url }) : h('video', { src: url, controls: true, loop: true, playsInline: true, autoplay: true });
      const caption = h('input', { type: 'text', placeholder: 'Add a caption', maxLength: 200 });
      const modeBtn = h('button', { class: 'chip', onclick: () => { const i = (MODES.findIndex((m) => m[0] === mode) + 1) % MODES.length; mode = MODES[i][0]; modeBtn.textContent = modeLabel(mode); } }, modeLabel(mode));
      const sendBtn = h('button', { class: 'btn', onclick: async () => {
        sendBtn.disabled = true; sendBtn.textContent = 'Sending';
        try { await send({ blob, kind, mode, caption: caption.value.trim() }); close(); }
        catch (e) { toast(e.message || 'Could not send'); sendBtn.disabled = false; sendBtn.textContent = 'Send'; }
      } }, 'Send');
      review = h('div', { class: 'cam-review' }, media,
        h('div', { class: 'cam-bottom' }, caption, h('div', { class: 'row' }, h('button', { class: 'btn ghost', onclick: () => { URL.revokeObjectURL(url); review.remove(); review = null; live.hidden = false; frame(); } }, 'Retake'), modeBtn, h('div', { class: 'grow' }), sendBtn)));
      live.hidden = true; root.append(review);
    }

    function close() {
      if (closed) return; closed = true;
      cancelAnimationFrame(raf); clearInterval(recTimer);
      if (recorder && recorder.state !== 'inactive') { recorder.onstop = null; recorder.stop(); }
      flashOff(); stream?.getTracks().forEach((t) => t.stop()); micTrack?.stop();
      root.remove(); resolve();
    }
    document.addEventListener('keydown', function esc(e) { if (closed) document.removeEventListener('keydown', esc); else if (e.key === 'Escape') close(); });
    start();
  });
}
