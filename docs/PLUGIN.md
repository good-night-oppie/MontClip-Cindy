# MontClip for Cindy (plugin shell)

> Architecture notes imported from the original MontClip repository. Original `plugins/montclip-cindy/`
> paths now refer to this repository's root; engine paths refer to `engine/`. For current build and
> packaging commands use [README.md](../README.md), with `dist/montclip/` as the Forge input.

The second shell around the one MontClip engine (the repository root). The first is the Windows app in
`desktop/`. See `docs/decisions/2026-11-04-montclip-cindy-plugin.md`.

| File | What it is |
| --- | --- |
| `ghost.json` | the plugin manifest (schema v3): tools, `taskView`, `preview.hosts`, `node` |
| `main.js` | the logic page (Cindy's browser sandbox): tool calls → the Node worker; answers the task view |
| `task-view.html`, `frame.js`, `frame.css` | the task view: binds the task's project and frames the editor at `http://127.0.0.1:<port>/` |
| `panel.html` | the right-sidebar panel shell (global, not per task): frames the engine's `/cindy/panel.html` |
| `embed/` | pages the engine serves at `/cindy/` (build.cjs copies them): the panel's 文稿 (Transcript) and 属性 (Properties) |
| `node/worker.cjs` | the Node worker (JSON-RPC over stdio): runs `app/server.js` and calls `app/mcp-server.js`'s tools in-process |
| `node/lib.cjs` | the worker's testable parts: Windows environment, session token, task → project binding, tool output |
| `build.cjs` | copies the engine into `node/app/` for packing (gitignored; never edit the copy) |

## How it fits together

- **Layout B.** The editor is a task view: a tab in the task's right sidebar, beside the chat. Each Cindy task
  has its own MontClip project (`<data dir>/sessions.json`); the page binds it when it opens and when the task
  comes back to the front. Binds run one at a time, so a new task never gets two projects.
- **The frame.** Cindy lets a plugin page frame `http://127.0.0.1:*` when the plugin declares a page, `node` and
  `preview.hosts: ["127.0.0.1"]` (not in the plugin manual; see the ADR's risks). The editor (`app.js`) runs in the
  frame unchanged, with `?host=cindy`.
- **Only the plugin's pages.** The worker starts the engine with `MONTCLIP_HOST=cindy` and a fresh random
  `MONTCLIP_EMBED_TOKEN`. The frame's first load carries the token once (`/?host=cindy&token=…`); the engine answers
  with an HttpOnly cookie and sends the frame on without the token. The worker's own calls send
  `X-MontClip-Session`. Everything else gets 403. The token never goes into a tool result.
- **The phone editor (#125, ADR-006).** Cindy's phone app shows `mobile/panel.html` (`ghost.json` `mobile.panel`) from the
  plugin's row on the phone; the computer must be on with Cindy running. The page is not the editor: it lists the tasks
  that have a project, draws the timeline as blocks (no clip, file or caption names), moves a playhead by touch, plays a
  quick sample (up to 30 s from the playhead, made by the engine's preview export and stored with Cindy through
  `cindy.media: ["deposit"]` — off until 「允许把预览小样送到手机」 is turned on in the plugin's settings at the computer,
  `settings.html`; turning it off releases the stored samples), cuts IN–OUT out of the
  timeline (the engine's `extract`; a version is saved first, and undo restores it — never the editor's own undo stack) and
  starts a 1080p / 720p MP4 export on the computer, whose progress it shows again after the phone app or the client
  changes. It talks only on its own channel, `montclip-mobile`, with a fixed list of requests (`MOBILE_REQUESTS` in
  `main.js`); it is never given the editor's address, its token, a path or a tool. With Cindy running elevated on
  Windows and the editor tab closed, the sample and the export are refused (`EXPORT_ELEVATED_CINDY`).
- **The panel.** 文稿 lists the timeline's captions (else its titles) by time, marks the one being shown and moves
  the editor to a line on click (or Enter: each line is a button). 属性 shows the selected clip, read-only. The panel
  and the editor are pages of the same engine origin in Cindy's plugin partition and talk over
  `BroadcastChannel("montclip-editor")` (playhead, selection, seek); with no editor tab, a click falls back to
  `POST /api/ui/command` (NO_EDITOR).
- **Undo.** One stack, in the editor page. The chat's `montclip_undo` / `montclip_redo` ask that page
  (`POST /api/ui/command`). Cindy reloads a task's tab when the task comes back; the engine keeps the stack per
  project (`/api/ui/undo-stack`), so it comes back too.
- **Data.** `~/MontClip-Cindy` (projects, media, exports). One engine per data folder: if the Windows app has the
  same folder open, the worker refuses to start and says so.
- **Environment.** Cindy 0.1.122 gives the worker a trimmed environment without `PROGRAMFILES`; the worker puts
  back the usual Windows folders that exist, so headless export finds Chrome or Edge.
- **ffmpeg.** Only the pinned LGPL build of `desktop/ffmpeg-manifest.json` (the one the Windows app bundles), in
  `~/MontClip-Cindy/ffmpeg/<platform>-<arch>/`, never one from PATH. On first use the editor tab shows a banner
  (export and noise reduction need it, about 160 MB from GitHub); its button — or the chat's
  `montclip_install_ffmpeg`, when the user agreed — downloads it with `cindy.downloads` (given the SHA-256
  and the exact size; progress shows in the banner), and the worker measures both again (size first) and installs it with `desktop/fetch-ffmpeg.cjs`'s
  staged install and LGPL check (no `--enable-gpl` / `--enable-nonfree`, `-L` says LGPL). The engine then restarts
  to use it; the editor tab follows and keeps its undo history. The plugin's own `montclip_status` (called directly) reports `downloaded`, `changed`
  (the files differ from what was installed) or `missing`. Windows x64 is offered; Linux x64 is offered once the
  pinned engine has the Linux byte count (MontClip #150). The Linux build has no H.264 encoder that runs without a
  GPU, so H.264 export there needs more.

- **Export.** The plugin's own `montclip_export {preset?, range?, folder?}` (called directly) asks for a folder in the system dialog (`cindy.pick`, the
  user's own choice; `folder:"default"` skips it), starts the engine's export (the open editor tab, else headless),
  shows the progress on its chat card (`card`, HTML only) and copies the files into that folder — to a private `.part`
  first, then published with a no-replace hard link, retrying names (`clip (2).mp4`).
  After 14 minutes the card offers Retry to check the same job and finish delivery to the original folder;
  it does not start another render. Tool results contain file names only. The engine's own copy stays in `exports/`.

- **Two names, two layers (MontClip #383).** `montclip_status` and `montclip_export` each exist twice: the plugin's own
  tools, called directly (the status card; an export into a folder the user picks), and the engine's operations of the
  same names, called through `call_tool({name, args})` (a text summary of the project; an export written straight into
  the data folder, which also takes `start` / `end` / `preview` for a part of the timeline or a quick sample). Called
  directly with `start`, `end` or `preview`, the plugin's own export refuses (`EXPORT_PART_VIA_CALL_TOOL`) before any dialog and
  names the other path. Tool descriptions and the skill say which one is meant every time.
- **Ways in.** In a task: the chat calls `montclip_open_task_view` (the task the chat is in — Cindy hands every
  tool call its task through `sessionContext`), or the user clicks 「在这个任务里打开剪辑器」 on the status card
  the plugin's own `montclip_status` (called directly) draws. Every tool call first binds the chat's own task's project. The main view (`mainView`,
  a page of its own) is only an overview across tasks — projects with their task, exported files — whose 「在任务中打开」
  opens that task's editor tab and goes to the task (`cindy.taskView({sessionId, focus:true})`, which Cindy allows
  right after a real click). It also asks the user to pin MontClip to the left navigation (「更多」→「自定义」): from
  the 「更多」 menu Cindy 0.1.122 always opens a plugin's main view as a full page.

## In-Cindy acceptance checklist (Cindy 真机验收清单)

What only a real Cindy window can show. Each was checked in a headless browser or by a test; none of these yet in
Cindy itself (installs go through Deja first).

- [ ] The task view loads the editor (not 403 / blank): the frame keeps its `montclip_embed` cookie inside Cindy's page
      (headless cross-site frame: works — `test-tools/cross-site-frame.cjs`).
- [ ] Undo after switching tasks: the tab reloads and gets its undo steps and playhead back (#111 / #119).
- [ ] The side panel's highlight with the editor tab in the background for more than 3 s: it stays on the last line
      (VV, #114; headless: `test-tools/panel-play-e2e.cjs`, step 3).
- [ ] The side panel follows the playing line, and Cindy's light / dark theme, in Cindy's right sidebar.
- [ ] The light theme inside Cindy: no text under 3:1 (headless: `test/cindy-embed-contrast.test.js`).
- [ ] The ffmpeg banner: download with progress, installed, export works (spike: 14 s, sha256 matched).
- [ ] The plugin's own `montclip_export` (called directly): the system folder dialog, progress on the chat card, the file in the folder.
- [ ] The status card's 「在这个任务里打开剪辑器」 and the main view's 「在任务中打开」 (`focus:true` after a real click).
- [ ] The phone editor on a paired phone: MontClip is listed, the project opens, a sample plays, a cut and its undo show
      on the computer too, an export finishes and its progress is still there after switching apps (#125; headless:
      `test/mobile-page-chromium.test.cjs`).
- [ ] The Windows app already open: the editor tab says 「MontClip 桌面版正在用这些项目…」 with 重试.

## Develop

The engine commit is pinned in `engine-lock.json` and written into the packed `SOURCE.json` at build
time; don't restate it here or in `ghost.json` (it goes stale). Version 0.5.1's engine includes first-use
import progress/selection and overlay closing fixes. Build from this branch before packing;
`node/app/` is generated and must not be reused from an older build. Desktop-only assistant
providers remain in the desktop shell; this plugin uses Cindy's assistant. Export recovery
review fixes and the live Cindy checklist above remain outstanding.

```
npm run build                              # build dist/montclip/ from the pinned engine
npm test                                   # build, package parity, worker, views, task isolation
```

Then pack `dist/montclip/` with `ghost_forge_pack({dir})`. When installation is requested, use
`ghost_forge_install({dir})`. The smoke test starts the built worker without a `MONTCLIP_CINDY_APP`
override, using a throwaway `MONTCLIP_CINDY_DATA` and `MONTCLIP_CINDY_PORT=0`. It does not claim
full export or live Cindy UI validation.
