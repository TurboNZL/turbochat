# Plugins

TurboChat uses the turboengine `plugins` module (plugin API 2). A plugin can be switched on and off in Settings > Plugins and may have one page of its own.

## Where things are
- `web/plugins/src/`: the module (`api.ts`, `debug.ts`, `github.ts`, `pluginsPure.ts`, `registry.ts`, copied unchanged from the engine module) plus this app's `host.ts` (name, look, featured list, shared UI) and `boot.ts` (what the app uses).
- `web/plugins/build.mjs` bundles them with React and zustand into `web/public/js/vendor/plugins.js`. The client has no build step, so that file is committed. After changing `web/plugins/src` or bumping React: `cd web/plugins && npm install && npm run build`, then commit the output.
- `web/public/js/plugins.js`: the Plugins card, a plugin's page (drawn with the bundled React), starting the plugins that are on, and the screen in the address (`?screen=chats`, `chat`, `settings`...).
- `plugins/store.json`: the featured list, read from this repository so plugins can be listed without an app update.

## Downloads
A plugin is a GitHub folder (`Author/Repo/Folder`) holding `plugin.json` and a built ES module. Its code is kept in localStorage and imported from a Blob URL. Plugins from outside TurboNZL ask before downloading. A token for private repositories stays on the device (`turbo.plugins.token`).

## Feedback toolbar
The toolbar is `TurboNZL/turboengine-extras/Plugins/feedback-toolbar`. A device that had the old built-in toolbar set up (`feedback.on`, `feedback.repo`, `feedback.token`) gets the plugin downloaded and switched on once, with the same repository and token; the old keys are then removed.
