/**
 * What TurboChat hands to the plugins module (turboengine `plugins`, API 2): no built-in plugins, where the featured list lives,
 * the app's name and look, and the shared UI. This file is the app's own and is NOT copied by the engine module.
 *
 * TurboChat's client is plain ES modules with no build step, so the module, React (for plugin pages) and this host are bundled
 * once into `web/public/js/vendor/plugins.js` (web/plugins/build.mjs) and that file is committed. Downloaded plugins are kept in
 * localStorage and imported from a Blob URL (the page has no script CSP), so no CODE_STORE.
 */
import * as React from 'react';
import { type HostApp, type PluginHost, type TurboPlugin } from './api.ts';

/** None: downloaded plugins are imported from a Blob URL. */
export const CODE_STORE = null;

export const BUILT_IN: TurboPlugin[] = [];

/** The featured list, in this app's repository, so plugins can be listed without an app update. */
export const STORE = { owner: 'TurboNZL', repo: 'turbochat', path: 'plugins/store.json' };

export const SOURCE_EXAMPLE = 'Author/Repo/Folder, for example TurboNZL/turboengine-extras/Plugins/feedback-toolbar';

/** The screen on screen now, set by the app (js/plugins.js) as it changes. */
let screen = '/';
export const setScreen = (s: string) => { screen = s; };

function lookNow(): Record<string, string> {
  const root = document.documentElement;
  const a = (k: string) => root.getAttribute(k) ?? '';
  return {
    look: a('data-ui'),
    colours: a('data-theme'),
    ...(a('data-glass') ? { glass: a('data-glass') } : {}),
    screen,
    'window size': `${innerWidth}x${innerHeight}`,
    touch: matchMedia('(pointer: coarse)').matches ? 'yes' : 'no',
  };
}

export const APP: HostApp = {
  name: 'TurboChat',
  slug: 'turbochat',
  appearance: lookNow,
  // TurboChat has no embed mode: a page opens with the look in use now, and the note says so
  preview(path) {
    return { url: new URL(path, location.href).toString(), notes: ['TurboChat cannot show a page with another look yet, so it is shown with the look you use now.'] };
  },
  embedded: false,
};

const h = React.createElement;

/** A settings card as TurboChat draws it (`section.card.bt-panel` with a `.bt-panel-title`). */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return h('section', { className: 'card bt-panel' }, h('h2', { className: 'bt-panel-title' }, title), children);
}

function Select({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return h('select', { className: 'input', value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) },
    options.map((o) => h('option', { key: o.value, value: o.value }, o.label)));
}

export const UI: PluginHost['ui'] = { Section, Select };
