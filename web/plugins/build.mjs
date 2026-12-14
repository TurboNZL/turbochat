// Bundles the plugins module (src/) with React into ../public/js/vendor/plugins.js. Run `npm install && npm run build` here
// after changing src/ or bumping React, and commit the output.
import { build } from 'esbuild';
await build({
  entryPoints: [new URL('./src/boot.ts', import.meta.url).pathname],
  outfile: new URL('../public/js/vendor/plugins.js', import.meta.url).pathname,
  bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: '// Built by web/plugins/build.mjs from web/plugins/src (turboengine plugins module, React, zustand). Do not edit by hand.' },
});
console.log('wrote public/js/vendor/plugins.js');
