"use strict";
/* The phone editor's page (#125) in headless Chromium/Edge, 320 px and 390 px wide: the real mobile/panel.html, css
   and scripts; the computer's answers, Cindy's phone bridge (channel, drafts, navigation) and the media are fixtures,
   the video is the engine's synthetic sample. The browser runs muted with its own profile folder. This is not a
   check on a phone, on Cindy's phone app, or on a real export. */
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), http = require("node:http"), os = require("node:os");
const { spawn, spawnSync } = require("node:child_process");
const ROOT = path.resolve(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, "mobile", f), "utf8");
const SAMPLE = path.join(ROOT, "engine", "examples", "sample", "montclip-sample-synthetic-live-room.mp4");
const browser = [process.env.CHROME_BIN, "/usr/bin/google-chrome", "/usr/bin/chromium",
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
  process.env["PROGRAMFILES(X86)"] && path.join(process.env["PROGRAMFILES(X86)"], "Microsoft/Edge/Application/msedge.exe")]
  .find((p) => p && fs.existsSync(p));

/* What stands in for the computer and for Cindy's phone app. */
const FIXTURE = (mode) => `
  const MODE = ${JSON.stringify(mode)};
  addEventListener("error", (e) => navigator.sendBeacon("/log", "page error: " + e.message + " @" + e.lineno));
  addEventListener("unhandledrejection", (e) => navigator.sendBeacon("/log", "page rejection: " + (e.reason && e.reason.message)));
  const C = { rev: 3, dur: 12, nextEdit: null, edits: [], exportAt: MODE === "resume" ? 0.6 : null, exportAsked: 0, preview: null, released: 0, ids: [], dropped: 0, seeks: [], nav: [] };
  window.__computer = C;
  if (MODE === "retry") {
    Object.assign(C, { rev: 7, dirty: true, dropped: 1, sent: [], reads: [] });
    // Drive the page's actual timeout callback without waiting 30 seconds.
    const timer = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => {
      if (ms === 30000) C.expire = fn;
      return timer(fn, ms, ...args);
    };
  }
  const view = () => ({ session: "task-1", project: "p_1", code: "MC-1A2B3C", revision: C.rev, fps: 30, duration: C.dur, tracks: ["V1", "A1"],
    clips: [{ id: "c1", index: 1, track: "V1", start: 0, duration: C.dur, kind: "video" }, { id: "c2", index: 2, track: "A1", start: 0, duration: C.dur, kind: "audio" }],
    clipsTotal: 2, editorOpen: MODE === "resume", previewAllowed: MODE !== "resume", editEnabled: MODE !== "resume",
    steps: { undo: Number(C.nextEdit === "undo"), redo: Number(C.nextEdit === "redo") } });
  const edit = (action, m) => {
    if (C.dirty) return { ok: false, code: "DESKTOP_UNSAVED_CHANGES",
      message: "电脑上还有没保存的改动，这次剪切没有写入。请先在电脑上保存，再在手机刷新后重试。" };
    if (m.project !== "p_1" || m.session !== "task-1" || m.baseRevision !== C.rev ||
        (action === "cut" ? !(m.to > m.from) : C.nextEdit !== action)) return { ok: false, code: "STALE_REVISION" };
    C.edits.push({ action, revision: m.baseRevision });
    C.rev++;
    C.nextEdit = action === "undo" ? "redo" : "undo";
    return view();
  };
  const answers = {
    hello: () => ({ projects: [{ task: "task-1", code: "MC-1A2B3C", active: true, modified: "2026-12-14T08:23:11.000Z", duration: C.dur, clips: 2 }] }),
    open: () => view(),
    cut: (m) => edit("cut", m),
    undo: (m) => edit("undo", m),
    redo: (m) => edit("redo", m),
    seek: (m) => { C.seeks.push(m.t); return { synced: true }; },
    "preview-start": (m) => { C.preview = { job: "x_p", start: m.start > C.dur - 1 ? 0 : m.start, end: C.dur, revision: C.rev, polls: 0 }; return { job: "x_p", start: C.preview.start, end: C.preview.end, revision: C.rev, status: "running", progress: 0 }; },
    "preview-status": () => {
      if (MODE === "resume") return { status: "off" };
      const p = C.preview; if (!p) return { status: "none" };
      const base = { job: p.job, start: p.start, end: p.end, revision: p.revision };
      return ++p.polls < 2 ? Object.assign(base, { status: "running", progress: 0.5 }) : Object.assign(base, { status: "ready", progress: 1, src: "/media/abcdef0123456789.mp4" });
    },
    "preview-release": () => { C.released++; C.preview = null; return { released: 1 }; },
    "export-start": (m) => { C.exportAsked++; C.preset = m.preset; if (C.exportAt != null && C.exportAt < 1) return { job: "x_e", status: "running", progress: C.exportAt, files: [], already: true }; C.exportAt = 0; return { job: "x_e", status: "running", progress: 0, files: [], already: false }; },
    "export-status": () => {
      if (C.exportAt == null) return { status: "none" };
      if (C.cancelled) return { job: "x_e", status: "cancelled", progress: C.exportAt, files: [] };
      if (!C.hold) C.exportAt = Math.min(1, C.exportAt + 0.5);
      return C.exportAt >= 1 ? { job: "x_e", status: "done", progress: 1, files: 1 } : { job: "x_e", status: "running", progress: C.exportAt, files: [] };
    },
    "export-cancel": () => { C.cancelled = true; return { job: "x_e", cancelling: true }; },
  };
  window.BroadcastChannel = class {
    constructor(name) { if (name !== "montclip-mobile") throw new Error("PLUGIN_CHANNEL_UNAVAILABLE"); this.onmessage = null; }
    postMessage(m) {
      C.ids.push(m.requestId);
      if (MODE === "retry") {
        C.sent.push(m.type);
        if (m.type === "open" && C.defer) {
          const snapshot = view();
          C.reads.push((overrides) => this.onmessage({ data: Object.assign(snapshot, {
            ok: true, answer: true, requestId: m.requestId, type: m.type }, overrides) }));
          return;
        }
      }
      if (m.type === "hello" && !C.dropped) { C.dropped = 1; return; }       // the first delivery is lost: the page must ask again
      const fn = answers[m.type], r = fn ? fn(m) : { ok: false, code: "BAD_REQUEST", message: "?" };
      setTimeout(() => this.onmessage && this.onmessage({ data: Object.assign({ ok: true }, r, { requestId: m.requestId, answer: true, type: m.type }) }), 30);
    }
  };
  let life = null;
  window.__life = (active) => life && life(active);
  window.cindyMobile = { version: 1, setNavigation: (back, title) => C.nav.push([back, title]), onBack: () => {}, onLifecycle: (fn) => { life = fn; }, onUnread: () => {}, contentRendered: () => {},
    readDraft: async () => (MODE === "resume" ? { session: "task-1", t: 4 } : null), writeDraft: async (k, v) => { C.draft = v; } };
  if (MODE === "resume") { C.hold = true; document.documentElement.classList.add("dark"); document.documentElement.dataset.theme = "dark"; document.documentElement.style.colorScheme = "dark"; }
`;
const SCENARIO = (mode) => `
  const $ = (id) => document.getElementById(id), C = window.__computer, o = { mode: ${JSON.stringify(mode)}, steps: [] };
  const wait = async (fn, what, ms) => { for (let i = 0; i < (ms || 8000) / 25; i++) { try { if (fn()) return true; } catch (e) {} await new Promise((r) => setTimeout(r, 25)); } o.steps.push("timed out: " + what); return false; };
  const touch = (frac) => { const tl = $("timeline"), r = tl.getBoundingClientRect(), init = { bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", clientX: r.left + r.width * frac, clientY: r.top + r.height / 2 };
    tl.dispatchEvent(new PointerEvent("pointerdown", init)); tl.dispatchEvent(new PointerEvent("pointermove", init)); tl.dispatchEvent(new PointerEvent("pointerup", init)); };
  const clock = () => $("clock").textContent;
  const layout = () => ({ inner: innerWidth, scroll: document.documentElement.scrollWidth,
    small: [...document.querySelectorAll("button:not([hidden]),select")].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 43.5).map((b) => b.id || b.textContent),
    cut: [...document.querySelectorAll("#editor button, #editor select, #list button")].filter((b) => b.offsetParent && (b.getBoundingClientRect().right > innerWidth + 0.5 || b.getBoundingClientRect().left < -0.5)).map((b) => b.id) });
  const done = () => fetch("/done", { method: "POST", body: JSON.stringify(o) });
  addEventListener("load", () => setTimeout(async () => {
    try {
      if (o.mode === "resume") {
        // opened again on another client while the computer is still exporting
        await wait(() => !$("editor").hidden, "the last project opens again");
        await wait(() => /导出… 60%/.test($("exportText").textContent), "the running export shows");
        o.clock = clock(); o.exportText = $("exportText").textContent; o.cancelShown = !$("cancelExport").hidden; o.exportDisabled = $("export").disabled;
        o.hint = $("timelineHint").textContent; o.nav = C.nav[C.nav.length - 1];
        o.bg = getComputedStyle(document.body).backgroundColor; o.fg = getComputedStyle(document.body).color; o.layout = layout();
        touch(0.5); await wait(() => C.seeks.length > 0, "the open editor is told where the playhead is"); o.seeks = C.seeks.slice();
        window.__life(false); C.hold = false; C.exportAt = 1; await new Promise((r) => setTimeout(r, 300));
        o.whileAway = $("exportText").textContent;
        window.__life(true); await wait(() => /导出好了/.test($("exportText").textContent), "coming back shows the finished export");
        o.afterBack = $("exportText").textContent;
        return done();
      }
      await wait(() => document.querySelector("#projects button"), "the project list");
      o.helloIds = C.ids.slice(0, 2); o.list = [...document.querySelectorAll("#projects button")].map((b) => b.textContent); o.listLayout = layout();
      document.querySelector("#projects button").click();
      await wait(() => !$("editor").hidden, "the editor"); o.clock0 = clock(); o.title = $("title").textContent; o.clips = document.querySelectorAll(".clip").length;
      o.cover0 = $("coverText").textContent; o.playDisabled0 = $("play").disabled; o.layout = layout(); o.bg = getComputedStyle(document.body).backgroundColor;
      if (o.mode === "retry") {
        const check = (ok, why) => { if (!ok) throw Error(why); };
        const visible = () => $("reloadEditor") && $("reloadEditor").offsetHeight > 0;
        const mark = () => { touch(.2); $("markIn").click(); touch(.6); $("markOut").click(); };
        const read = () => {
          const b = $("reloadEditor");
          check(visible() && b.textContent === "重新读取" && !b.disabled, "missing retry");
          b.scrollIntoView({ block: "center" });
          const r = b.getBoundingClientRect(), s = $("status").getBoundingClientRect();
          check(r.width >= 44 && r.height >= 44 && s.top >= 0 && s.bottom <= r.top &&
            document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b, "blocked prompt or retry");
          const start = C.sent.length;
          b.click();
          check(C.sent.length === start + 1 && C.sent[start] === "open", "retry must only read");
          check(C.reads.length === 1, "one open per click");
          return C.reads.shift();
        };
        const settle = async (reply, data) => { reply(data); await Promise.resolve(); };
        check(!visible(), "no permanent row");
        C.defer = true;
        mark(); $("cut").click();
        await wait(() => C.reads.length, "automatic read after refusal");
        await settle(C.reads.shift());
        o.refusal = $("status").textContent;
        C.sent.length = 0;
        for (const key of ["Home", "End"]) {
          $("splitter").dispatchEvent(new KeyboardEvent("keydown", { key }));
          await settle(read());
          check(visible() && $("status").textContent === o.refusal && C.rev === 7, "same revision");
        }
        await settle(read(), { ok: false, code: "FAILED", message: "read failed" });
        check($("status").textContent === "read failed", "failure reported");
        const late = read();
        C.expire(); await Promise.resolve();
        check($("status").textContent.includes("没有回应"), "timeout reported");
        await settle(late, { revision: 99 });
        for (const event of ["orientationchange", "pagehide", "background"]) {
          const deliver = read();
          if (event === "background") window.__life(false);
          else window.dispatchEvent(new Event(event));
          await settle(deliver, { revision: 99 });
          check(visible() && !$("cut").disabled, "late read after " + event);
          if (event === "pagehide") window.dispatchEvent(new Event("pageshow"));
          if (event === "background") {
            window.__life(true);
            await settle(C.reads.shift());
          }
        }
        C.dirty = false; C.rev = 8;
        await settle(read());
        check(!visible() && $("cut").disabled && !$("marks").textContent, "old marks cleared");
        o.reads = C.sent.filter(type => !["preview-status", "export-status"].includes(type));
        mark();
        for (const [action, revision] of [["cut", 9], ["undo", 10], ["redo", 11]]) {
          $(action).click();
          await wait(() => C.rev === revision && !$(action === "undo" ? "redo" : "undo").disabled, action);
          if (action === "cut") check($("status").textContent.length > 80 &&
            getComputedStyle($("status")).position === "static", "long cut notice");
        }
        o.edits = C.edits;
        C.dirty = true;
        mark(); $("cut").click();
        await wait(() => C.reads.length, "second refusal");
        await settle(C.reads.shift());
        const old = read(), newer = read();
        await settle(newer, { project: "Q", code: "Q" });
        await settle(old);
        check($("title").textContent === "Q" && !visible() && $("cut").disabled, "late previous project");
        window.__life(true); await settle(C.reads.shift());
        mark(); $("cut").click();
        await wait(() => C.reads.length, "refusal before leaving");
        await settle(C.reads.shift());
        const abandoned = read();
        $("back").click(); await settle(abandoned, { code: "late" });
        check($("editor").hidden && $("title").textContent !== "late" && C.rev === 11, "late after leaving");
        o.height = innerHeight;
        return done();
      }
      touch(0.5); o.clockTouch = clock();
      $("makePreview").click();
      await wait(() => $("cover").hidden && $("video").readyState >= 1, "the sample is on the phone");
      o.videoSrc = ($("video").getAttribute("src") || "").slice(0, 5); o.playDisabled1 = $("play").disabled;
      $("play").click();
      await wait(() => $("video").currentTime > 0.4 && /^0:0(6\.[4-9]|[7-9])/.test(clock()), "the sample plays from the playhead"); o.playingClock = clock(); o.paused = $("video").paused;
      $("play").click(); await wait(() => $("video").paused, "pause"); o.pausedOk = $("video").paused;
      o.editInitiallyReady = !$("markIn").disabled && !$("markOut").disabled &&
        $("cut").disabled && $("undo").disabled && $("redo").disabled;
      touch(0.2); $("markIn").click();
      touch(0.4); $("markOut").click();
      await wait(() => !$("cut").disabled, "the marked cut is enabled");
      $("cut").click();
      await wait(() => !$("undo").disabled && $("redo").disabled, "the cut enables undo");
      $("undo").click();
      await wait(() => !$("redo").disabled && $("undo").disabled, "undo enables redo");
      $("redo").click();
      await wait(() => !$("undo").disabled && $("redo").disabled, "redo enables undo again");
      o.edits = C.edits;
      $("zoomIn").click(); o.zoomedTicks = $("ruler").textContent; $("zoomOut").click();
      $("preset").value = "web"; C.hold = true; $("export").click();
      await wait(() => /导出… 0%/.test($("exportText").textContent), "export starts"); o.exportStart = $("exportText").textContent; o.preset = C.preset; o.cancelShown = !$("cancelExport").hidden;
      $("export").click(); o.exportAsked = C.exportAsked;
      C.hold = false; await wait(() => /导出好了/.test($("exportText").textContent), "export ends"); o.exportDone = $("exportText").textContent; o.layoutEnd = layout();
      o.ids = C.ids.length; o.uniqueIds = new Set(C.ids).size; o.idShape = C.ids.every((x) => /^[A-Za-z0-9_-]{8,64}$/.test(x));
      $("back").click(); await wait(() => !$("list").hidden && C.released > 0, "back to the list releases preview"); o.backToList = !$("list").hidden; o.draftAfterBack = C.draft; o.released = C.released;
    } catch (e) { o.error = String(e && e.stack || e); }
    done();
  }, 0));
`;
function page(mode) {
  return read("panel.html").replace(/<link[^>]*>/, "<style>" + read("panel.css") + "</style>")
    .replace('<script src="panel-model.js"></script>', "<script>(() => {" + FIXTURE(mode) + "})();</script><script>" + read("panel-model.js") + "</script>")
    .replace('<script src="panel.js"></script>', "<script>(() => {" + SCENARIO(mode) + "})();</script><script>" + read("panel.js") + "</script>");
}

function run(t, mode, width, height = 760) {
  return new Promise((resolve, reject) => {
    let obs = null, child = null;
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "montclip-mobile-page-"));
    const server = http.createServer((req, res) => {
      if (process.env.MOBILE_PAGE_DEBUG) console.error(req.method, req.url);
      if (req.method === "POST" && req.url === "/log") { let body = ""; req.on("data", (d) => { body += d; }); req.on("end", () => { if (process.env.MOBILE_PAGE_DEBUG) console.error(body); res.end("ok"); }); return; }
      if (req.method === "POST" && req.url === "/done") { let body = ""; req.on("data", (d) => { body += d; }); req.on("end", () => { obs = JSON.parse(body); res.end("ok"); }); return; }
      if (req.url === "/wake") { res.setHeader("Content-Type", "application/json"); res.end('{"ok":true}'); return; }
      if (req.url === "/media/abcdef0123456789.mp4") { res.setHeader("Content-Type", "video/mp4"); res.end(fs.readFileSync(SAMPLE)); return; }
      if (req.url.startsWith("/page")) { res.setHeader("Content-Type", "text/html;charset=utf-8"); res.end(page(mode)); return; }
      if (req.url === "/") { res.setHeader("Content-Type", "text/html;charset=utf-8"); res.end('<!doctype html><body style="margin:0"><iframe src="/page" style="border:0;width:' + width + 'px;height:' + height + 'px"></iframe>'); return; }
      res.statusCode = 404; res.end();
    });
    const stop = () => {
      // on Windows the process that was started hands over to others and exits: stop every browser of this profile folder
      if (process.platform === "win32") spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
        "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'chrome|msedge' -and $_.CommandLine -like '*" + path.basename(profile) + "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { stdio: "ignore", windowsHide: true });
      else if (child && child.exitCode === null) child.kill();
      server.close();
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { /* the browser is still letting go of it */ }
    };
    server.listen(0, "127.0.0.1", () => {
      child = spawn(browser, ["--headless=new", "--mute-audio", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--hide-scrollbars",
        "--autoplay-policy=no-user-gesture-required", "--user-data-dir=" + profile, "--window-size=900,800", "http://127.0.0.1:" + server.address().port + "/"], { stdio: "ignore" });
      const timer = setTimeout(() => { clearInterval(poll); stop(); reject(new Error("headless browser timed out: " + mode)); }, 50000);
      const poll = setInterval(() => { if (!obs) return; clearInterval(poll); clearTimeout(timer); stop(); resolve(obs); }, 50);
      t.after(() => { clearInterval(poll); clearTimeout(timer); stop(); });
    });
  });
}
const fits = (l, width, what) => {
  assert.equal(l.inner, width, what); assert.ok(l.scroll <= width, what + ": the page scrolls sideways " + JSON.stringify(l));
  assert.deepEqual(l.small, [], what + ": a touch target under 44 px"); assert.deepEqual(l.cut, [], what + ": a control is off the screen");
};

test("phone page at 320 px: list by code, play the sample, guarded cut/undo/redo, export and release on back", { skip: !browser && "Chrome/Edge unavailable", timeout: 70000 }, async (t) => {
  const o = await run(t, "flow", 320);
  assert.equal(o.error, undefined, o.error); assert.deepEqual(o.steps, [], JSON.stringify(o));
  assert.equal(o.helloIds[0], o.helloIds[1], "a request that got no answer is sent again with the same id");
  assert.equal(o.list.length, 1); assert.match(o.list[0], /MC-1A2B3C/); assert.match(o.list[0], /2 段 · 0:12/);
  fits(o.listLayout, 320, "list"); fits(o.layout, 320, "editor"); fits(o.layoutEnd, 320, "editor after export");
  assert.equal(o.title, "MC-1A2B3C"); assert.equal(o.clock0, "0:00.0 / 0:12.0"); assert.equal(o.clips, 2);
  assert.match(o.cover0, /还没有预览/); assert.equal(o.playDisabled0, true);
  assert.equal(o.clockTouch, "0:06.0 / 0:12.0", "a touch in the middle of the timeline puts the playhead there");
  assert.equal(o.videoSrc, "blob:", "the sample plays from memory, as the phone app's page rules need"); assert.equal(o.playDisabled1, false);
  assert.match(o.playingClock, /^0:06\.[4-9]|^0:0[7-9]/, "the clock follows the video: " + o.playingClock); assert.equal(o.paused, false); assert.equal(o.pausedOk, true);
  assert.equal(o.editInitiallyReady, true);
  assert.deepEqual(o.edits, [{ action: "cut", revision: 3 }, { action: "undo", revision: 4 }, { action: "redo", revision: 5 }]);
  assert.match(o.exportStart, /电脑正在导出… 0%/); assert.equal(o.preset, "web"); assert.equal(o.cancelShown, true);
  assert.equal(o.exportAsked, 1, "a second tap while it runs does not start another export");
  assert.match(o.exportDone, /导出好了：1 个文件/);
  assert.equal(o.idShape, true); assert.equal(o.uniqueIds, o.ids - 1, "only the lost request was repeated");
  assert.equal(o.backToList, true); assert.equal(o.draftAfterBack, null); assert.ok(o.released >= 1, "returning to list releases preview");
});

test("phone page at 390 px, dark: preview off shows reason and switch location, running export resumes", { skip: !browser && "Chrome/Edge unavailable", timeout: 70000 }, async (t) => {
  const o = await run(t, "resume", 390);
  assert.equal(o.error, undefined, o.error); assert.deepEqual(o.steps, [], JSON.stringify(o));
  assert.equal(o.clock, "0:04.0 / 0:12.0", "the playhead is where it was left");
  assert.match(o.exportText, /电脑正在导出… 60%/); assert.equal(o.cancelShown, true); assert.equal(o.exportDisabled, true);
  assert.match(o.hint, /电脑上的剪辑器开着/); assert.deepEqual(o.nav, [true, "MC-1A2B3C"]);
  assert.equal(o.bg, "rgb(28, 28, 30)"); assert.equal(o.fg, "rgb(242, 242, 240)");
  fits(o.layout, 390, "editor");
  assert.deepEqual(o.seeks, [6], "with the editor open on the computer a seek is passed on");
  assert.match(o.whileAway, /60%/, "nothing is asked while the page is in the background");
  assert.match(o.afterBack, /导出好了/);
});

for (const [width, height] of [[320, 568], [844, 390]]) {
  test("phone read-only retry after refusal at " + width + "x" + height, { skip: !browser && "Chrome/Edge unavailable", timeout: 70000 }, async (t) => {
    const o = await run(t, "retry", width, height);
    assert.equal(o.error, undefined, o.error);
    assert.deepEqual(o.steps, []);
    fits(o.layout, width, "editor"); assert.equal(o.height, height);
    assert.equal(o.refusal, "电脑上还有没保存的改动，这次剪切没有写入。请先在电脑上保存，再在手机刷新后重试。");
    // pagehide releases the preview once. Resuming the phone also reads the current project.
    assert.deepEqual(o.reads, [...Array(6).fill("open"), "preview-release", ...Array(3).fill("open")]);
    assert.deepEqual(o.edits, [{ action: "cut", revision: 8 }, { action: "undo", revision: 9 }, { action: "redo", revision: 10 }]);
  });
}
