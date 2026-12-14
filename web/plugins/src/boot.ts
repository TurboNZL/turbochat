/** The bundle's entry: what js/plugins.js uses. React is only here, for plugin pages. */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { contextFor, ensureLoaded, pluginById, usePlugins } from './registry.ts';
import { getText } from './github.ts';
import { parseStore, type StoreEntry } from './pluginsPure.ts';
import { STORE } from './host.ts';

export { installPlugin, pluginRows, removePlugin, setPluginOn, startPlugins, usePlugins } from './registry.ts';
export { parseSource, trustedSource } from './pluginsPure.ts';
export { dbg } from './debug.ts';
export { APP, SOURCE_EXAMPLE, setScreen } from './host.ts';

/** The featured list from this app's repository. */
export async function readStore(token?: string): Promise<StoreEntry[]> {
  const f = await getText(STORE.owner, STORE.repo, STORE.path, token || undefined);
  return parseStore(JSON.parse(f.text));
}

/** Draws a plugin's page into `el`; returns the clean-up. `say` shows a line when there is no page to draw. */
export async function renderPage(el: HTMLElement, id: string, say: (t: string, bad?: boolean) => void): Promise<() => void> {
  const p = pluginById(id) ?? await ensureLoaded(id);
  if (!p) { say(usePlugins.getState().errors[id] ?? 'It could not be loaded.', true); return () => undefined; }
  if (!p.Page) { say('This plugin has no settings.'); return () => undefined; }
  const root = createRoot(el);
  root.render(React.createElement(p.Page, { ctx: contextFor(id) }));
  return () => root.unmount();
}
