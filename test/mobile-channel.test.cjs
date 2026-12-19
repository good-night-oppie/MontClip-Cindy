"use strict";
// The phone editor's channel (#125): main.js against a fake Cindy host. What a phone page can ask, what it is told,
// and what it is never told. Not a check on a real phone or a real Cindy window.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const ROOT = path.resolve(__dirname, "..");
const MAIN = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "ghost.json"), "utf8"));
const PAGE = ["panel.html", "panel.css", "panel.js", "panel-model.js"].map((f) => [f, fs.readFileSync(path.join(ROOT, "mobile", f), "utf8")]);

function host(methods, opts = {}) {
  const calls = [], sent = [], channels = new Map(), timers = [], intervals = [];
  const defaultSend = async (m) => { sent.push(m); return m.kind === "deposit_media" ? { ok: true, hash: "abcdef0123456789", ext: ".mp4", bytes: 6, url: "cindy-media://blobs/abcdef0123456789.mp4" } : { ok: true, released: true }; };
  const cindy = {
    onHostMessage() {},
    send: opts.onSend ? async (m) => { sent.push(m); return opts.onSend(m); } : defaultSend,
    node: { async request(r) {
      calls.push({ method: r.method, params: r.params });
      const fn = methods[r.method];
      if (!fn) return { ok: false, errorCode: "NO_SUCH_METHOD", message: r.method };
      try { return { ok: true, result: await fn(r.params) }; }
      catch (e) { return { ok: false, errorCode: e.code || "FAILED", message: e.message }; }
    } },
  };
  class BC { constructor(name) { this.name = name; this.out = []; channels.set(name, this); } postMessage(m) { this.out.push(m); } }
  const fakeSetTimeout = (fn, ms, ...a) => {
    if (ms === 1000 || (opts.captureTimers && ms >= 0)) {
      const entry = { fn: () => fn(...a), ms, cleared: false };
      timers.push(entry);
      return { unref() {}, _entry: entry };
    }
    return setTimeout(fn, Math.min(ms, 2), ...a);
  };
  const fakeClearTimeout = (t) => { if (t && t._entry) t._entry.cleared = true; else clearTimeout(t); };
  const fakeSetInterval = (fn, ms, ...a) => { intervals.push({ fn: () => fn(...a), ms }); return { unref() {} }; };
  const FakeDate = opts.getNow ? Object.assign(function (...a) { return new Date(...a); }, Date, { now: () => opts.getNow() }) : Date;
  vm.runInNewContext(MAIN, { cindy, BroadcastChannel: BC, console: { warn() {}, log() {}, error() {} },
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, setInterval: fakeSetInterval, clearInterval, Date: FakeDate, Promise, JSON, Math, URL, Object, Map, Number, String });
  const phone = channels.get("montclip-mobile");
  let n = 0;
  const ask = async (type, body, id) => {
    const requestId = id || "req-" + String(++n).padStart(8, "0");
    const before = phone.out.length;
    await phone.onmessage({ data: Object.assign({ requestId, type }, body) });
    return phone.out.slice(before);
  };
  const flush = () => new Promise((r) => setImmediate(r));
  return { ask, calls, sent, channels, phone, timers, intervals, flush };
}

test("the manifest gives the phone one channel of its own and a page that exists", () => {
  assert.deepEqual(manifest.mobile, { channels: ["montclip-mobile"], panel: "mobile/panel.html" });
  assert.ok(manifest.panel && manifest.panel.html, "Cindy's phone app opens a plugin's panel only when the desktop panel is declared too");
  assert.deepEqual(manifest.cindy, { media: ["deposit"] });
  assert.equal(manifest.settingsHtml, "settings.html"); assert.ok(fs.existsSync(path.join(ROOT, "settings.html")));
  assert.match(fs.readFileSync(path.join(ROOT, "settings.js"), "utf8"), /new BroadcastChannel\('montclip'\)/, "the switch speaks on the desktop channel, which the phone is not given");
  assert.ok(fs.existsSync(path.join(ROOT, manifest.mobile.panel)));
  const build = fs.readFileSync(path.join(ROOT, "build.cjs"), "utf8");
  assert.match(build, /"mobile"\]/); assert.match(build, /"mobile\.cjs"/);
});

test("the phone page uses only its own channel, the page bridge's fetch and files beside it", () => {
  const all = PAGE.map(([, s]) => s).join("\n");
  assert.deepEqual([...all.matchAll(/new BroadcastChannel\(([^)]*)\)/g)].map((m) => m[1]), ['"montclip-mobile"']);
  assert.doesNotMatch(all, /https?:\/\/|wss?:\/\/|127\.0\.0\.1|localhost|localStorage|indexedDB|XMLHttpRequest|WebSocket|document\.cookie|\beval\(/);
  const js = PAGE.find(([f]) => f === "panel.js")[1];
  // the two things it fetches: the app's own wake call, and the media address the computer answered with
  assert.deepEqual([...js.matchAll(/\bfetch\(([^)]*)\)/g)].map((m) => m[1].split(",")[0]), ["p.src", '"/wake"']);
  const html = PAGE.find(([f]) => f === "panel.html")[1];
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.ok(fs.existsSync(path.join(ROOT, "mobile", m[1])), m[1]);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/, "no inline script");
});

test("a late preview body cannot replace the new sample after pagehide and same-session reopen", async () => {
  const js = PAGE.find(([name]) => name === "panel.js")[1];
  const between = (from, to) => js.slice(js.indexOf(from), js.indexOf(to, js.indexOf(from)));
  const handlers = new Map(), pending = new Map(), released = [];
  let splitCancels = 0;
  const video = { removeAttribute() { delete this.src; }, load() {} };
  const view = { session: "task-1", project: "p_1", revision: 3, previewAllowed: true };
  const S = { active: true, timers: {}, view };
  const context = vm.createContext({
    S, video, AbortController, clearTimeout, draw() {}, drawCover() {}, stopPlaying() {}, stopPolling() {}, cancelSplit() { splitCancels++; },
    refresh() {}, pollPreview() {}, pollExport() {}, sampleAt: () => null,
    releasePreview: (session) => released.push(session),
    window: { addEventListener: (type, fn) => handlers.set(type, fn) },
    URL: { createObjectURL: (blob) => "blob:" + blob.id, revokeObjectURL() {} },
    fetch: async (src, opts) => ({ ok: true, blob: () => new Promise((resolve) => pending.set(src, { resolve, signal: opts.signal })) }),
  });
  vm.runInContext(between("  let previewGeneration", "  function stopPolling") +
    between('  window.addEventListener("pagehide"', '  window.addEventListener("resize"'), context);
  const fetchSample = context.fetchSample;
  const old = fetchSample({ job: "old", src: "/media/old", revision: 3 });
  await new Promise(setImmediate);
  handlers.get("pagehide")();
  assert.equal(splitCancels, 1);
  assert.deepEqual(released, ["task-1"]);
  assert.equal(pending.get("/media/old").signal.aborted, true);
  assert.equal(video.src, undefined);
  S.view = { ...view };
  handlers.get("pageshow")({ persisted: true });
  const current = fetchSample({ job: "new", src: "/media/new", revision: 3 });
  await new Promise(setImmediate);
  pending.get("/media/new").resolve({ id: "new", type: "video/mp4" });
  assert.equal(await current, true);
  pending.get("/media/old").resolve({ id: "old", type: "video/mp4" });
  assert.equal(await old, false);
  assert.equal(video.src, "blob:new");
  assert.equal(S.sample.job, "new");
});

for (const name of ["settings.js", "frame.js"]) {
  test(name + " reconciles a persisted preview setting after its save reply is lost", async () => {
    const toggle = { checked: false, disabled: true, nextElementSibling: { textContent: "Preview" },
      addEventListener(_type, fn) { this.change = fn; } };
    const status = {}, messages = [], timers = [];
    const channel = { addEventListener(_type, fn) { this.reply = fn; }, removeEventListener() {},
      postMessage(message) { messages.push(message); } };
    const context = {
      channel, setInterval() {}, clearInterval() {}, setTimeout(fn) { timers.push(fn); }, clearTimeout() {},
      document: { getElementById: (id) => /phonePreview|mobilePreviewToggle/.test(id) ? toggle : status },
      BroadcastChannel: class { constructor() { return channel; } },
    };
    const source = fs.readFileSync(path.join(ROOT, name), "utf8");
    const js = name === "settings.js" ? source :
      source.slice(source.indexOf("  function ask("), source.indexOf("  /* Cindy's light")) +
      source.slice(source.indexOf("  const mobileBar"), source.indexOf("  async function boot()"));
    const reply = (on) => channel.reply({ data: { reqId: messages.at(-1).reqId, answer: true, on } });
    vm.runInNewContext(js, context);
    reply(false);
    await new Promise(setImmediate);
    toggle.checked = true;
    const save = toggle.change();
    assert.equal(messages.at(-1).on, true);
    const writeId = messages.at(-1).reqId;
    timers.at(-1)();
    await new Promise(setImmediate);
    assert.equal(toggle.indeterminate, true);
    assert.equal(toggle.disabled, true);
    assert.equal(toggle.checked, true);
    assert.notEqual(messages.at(-1).reqId, writeId);
    assert.equal(Object.hasOwn(messages.at(-1), "on"), false);
    reply(true);
    await save;
    assert.equal(toggle.checked, true);
    assert.equal(toggle.indeterminate, false);
    assert.equal(toggle.disabled, false);
  });
}

test("every request the page sends is one the computer knows, and nothing else is", async () => {
  const js = PAGE.find(([f]) => f === "panel.js")[1];
  const asked = [...new Set([...js.matchAll(/\bask\("([a-z-]+)"/g)].map((m) => m[1]))].sort();
  asked.push(...[...js.matchAll(/change\("([a-z-]+)"/g)].map((m) => m[1]));
  asked.push(...[...js.matchAll(/type:\s*"([a-z-]+)"/g)].map((m) => m[1]));
  const known = ["hello", "open", "cut", "undo", "redo", "seek", "preview-start", "preview-status", "preview-release", "export-start", "export-status", "export-cancel"];
  assert.deepEqual([...new Set(asked)].sort(), [...known].sort());
  const h = host({});
  for (const type of ["editor", "token", "call", "montclip/call", "mobile-preview-setting", "__proto__", "constructor", "toString", ""]) {
    const [a] = await h.ask(type, { session: "task-1" });
    assert.equal(a.ok, false, type); assert.equal(a.code, "BAD_REQUEST", type);
  }
  assert.equal(h.calls.length, 0, "an unknown request reaches no worker method");
  assert.equal((await h.ask("hello", {}, "short")).length, 0, "a request without a proper id is not answered");
});

test("phone edits forward only guarded fields, deduplicate writes and redact stale errors", async () => {
  const h = host({
    "montclip/mobile-cut": async () => ({ revision: 4, editEnabled: true, steps: { undo: 1, redo: 0 } }),
    "montclip/mobile-undo": async (p) => {
      if (p.redo) throw Object.assign(new Error("private-project-name"), { code: "STALE_REVISION" });
      return { revision: 5, editEnabled: true, steps: { undo: 0, redo: 1 } };
    },
  });
  const edit = { session: "task-1", project: "p_1", baseRevision: 3, from: 1, to: 3, cutId: "untrusted" };
  const [cut] = await h.ask("cut", edit, "cut-0000001");
  assert.equal(cut.ok, true);
  assert.equal(cut.requestId, "cut-0000001");
  assert.equal(cut.answer, true);
  assert.equal(cut.steps.undo, 1);
  const [repeat] = await h.ask("cut", edit, "cut-0000001");
  assert.deepEqual(repeat, cut);
  const [undo] = await h.ask("undo", { ...edit, baseRevision: 4 });
  assert.equal(undo.ok, true);
  assert.equal(undo.steps.redo, 1);
  const [redo] = await h.ask("redo", { ...edit, baseRevision: 5 });
  assert.equal(redo.ok, false);
  assert.equal(redo.code, "STALE_REVISION");
  assert.doesNotMatch(JSON.stringify(redo), /private-project-name/);
  assert.deepEqual(h.calls.map(({ method, params }) => [method, { ...params }]), [
    ["montclip/mobile-cut", { session: "task-1", expectedProject: "p_1", baseRevision: 3, from: 1, to: 3 }],
    ["montclip/mobile-undo", { session: "task-1", expectedProject: "p_1", baseRevision: 4 }],
    ["montclip/mobile-undo", { session: "task-1", expectedProject: "p_1", baseRevision: 5, redo: true }],
  ]);
});

test("the preview switch is the computer's: on the desktop channel only, and turning it off lets the stored samples go", async () => {
  let on = false;
  const h = host({
    "montclip/mobile-preview-setting": async (p) => { if (typeof p.on !== "boolean") return { on, release: [] }; on = p.on; return { on, release: on ? [] : ["aaaaaaaa1111", "bbbbbbbb2222", "../not-a-hash"] }; },
    "montclip/mobile-projects": async () => ({ projects: [], ffmpeg: true, preview: on, release: ["cccccccc3333"] }),
    "montclip/mobile-preview-start": async () => { throw Object.assign(new Error("the phone preview is off"), { code: "PREVIEW_OFF" }); },
  });
  const desk = h.channels.get("montclip");
  const deskAsk = async (body) => { const before = desk.out.length; await desk.onmessage({ data: Object.assign({ reqId: "set-" + Math.random().toString(36).slice(2), type: "mobile-preview-setting" }, body) }); return desk.out.slice(before)[0]; };
  assert.equal((await deskAsk({})).on, false);
  assert.equal((await deskAsk({ on: true })).on, true);
  const off = await deskAsk({ on: false });
  assert.equal(off.on, false); assert.equal(off.released, 2);
  assert.deepEqual(h.sent.filter((m) => m.kind === "release_media").map((m) => m.hash), ["aaaaaaaa1111", "bbbbbbbb2222"]);
  const [hello] = await h.ask("hello", {});
  assert.equal(hello.preview, false); assert.equal("release" in hello, false, "the phone is not told what was let go");
  assert.deepEqual(h.sent.filter((m) => m.kind === "release_media").map((m) => m.hash).slice(2), ["cccccccc3333"], "a deleted task's sample is let go");
  const [a] = await h.ask("preview-start", { session: "task-1", project: "p_1", start: 0 });
  assert.equal(a.ok, false); assert.equal(a.code, "PREVIEW_OFF"); assert.match(a.message, /电脑/);
  assert.equal(h.sent.filter((m) => m.kind === "deposit_media").length, 0);
});

test("the phone is never handed the editor's address or its token, whatever it asks", async () => {
  const h = host({
    "montclip/mobile-projects": async () => ({ projects: [{ task: "task-1", name: "演示", active: true }], ffmpeg: true }),
    "montclip/start": async () => ({ url: "http://127.0.0.1:53999/?token=SECRET-TOKEN", token: "SECRET-TOKEN", port: 53999 }),
    "montclip/editor-ticket": async () => ({ ticket: "SECRET-TICKET" }),
  });
  await h.ask("hello", {});
  for (const type of ["editor", "panel", "ticket", "start"]) await h.ask(type, { session: "task-1" });
  const text = JSON.stringify(h.phone.out.map((a) => Object.assign({}, a, { type: undefined })));   // an answer repeats the asked type
  assert.doesNotMatch(text, /SECRET|53999|127\.0\.0\.1|token|ticket/i);
  assert.deepEqual(h.calls.map((c) => c.method), ["montclip/mobile-projects"]);
  // and what the desktop pages are told on their own channel never goes out on the phone's
  const desk = h.channels.get("montclip");
  assert.ok(desk && desk !== h.phone);
});

test("a failure reaches the phone as a code and a plain sentence, not as the error", async () => {
  const h = host({
    "montclip/mobile-open": async () => { throw Object.assign(new Error("ENOENT: C:\\Users\\streamer\\MontClip-Cindy\\projects\\p_9\\project.json"), { code: "NO_SUCH_TASK" }); },
    "montclip/mobile-seek": async () => { throw Object.assign(new Error("at Object.<anonymous> (C:\\x\\worker.cjs:1:1)"), { code: "SOMETHING_NEW" }); },
    "montclip/mobile-export-status": async () => ({ project: "p_1", job: "x_1", status: "failed", progress: 0.4, code: "EXPORT_ELEVATED_CINDY", error: "refused: C:\\Program Files\\Cindy", files: [] }),
  });
  const [a] = await h.ask("open", { session: "task-1" });
  assert.equal(a.ok, false); assert.equal(a.code, "NO_SUCH_TASK"); assert.match(a.message, /项目找不到了/);
  const [b] = await h.ask("seek", { session: "task-1", t: 1 });
  assert.equal(b.code, "SOMETHING_NEW"); assert.match(b.message, /这一步没有做成/);
  const [c] = await h.ask("export-status", { session: "task-1", project: "p_1" });
  assert.equal(c.ok, true); assert.equal(c.status, "failed"); assert.equal(c.code, "EXPORT_ELEVATED_CINDY");
  assert.ok(c.message && /[\u4e00-\u9fff]/.test(c.message));
  assert.doesNotMatch(JSON.stringify([a, b, c]), /C:\\|Users|worker\.cjs|ENOENT|Program Files/);
  const [d] = await h.ask("open", { session: "../../etc" });
  assert.equal(d.code, "NO_SUCH_TASK");
  assert.equal(h.calls.filter((x) => x.method === "montclip/mobile-open").length, 1, "a task id that is not an id reaches no worker method");
});

test("a finished sample is stored with Cindy once and the phone gets its media address", async () => {
  let kept = null, statusCalls = 0;
  const h = host({
    "montclip/mobile-preview-status": async () => { statusCalls++; return kept ? { job: "x_2", start: 0, end: 12, revision: 3, status: "ready", media: kept } : { job: "x_2", start: 0, end: 12, revision: 3, status: "made", bytes: 6 }; },
    "montclip/mobile-preview-chunk": async (p) => (p.offset === 0 ? { data: "QUJD", next: 3, bytes: 6 } : { data: "REVG", next: null, bytes: 6 }),
    "montclip/mobile-preview-kept": async (p) => { kept = { hash: p.hash, ext: p.ext }; return { release: "0ldhash00000000" }; },
  });
  const [a] = await h.ask("preview-status", { session: "task-1" });
  assert.equal(a.ok, true); assert.equal(a.status, "ready"); assert.equal(a.src, "/media/abcdef0123456789.mp4");
  assert.equal(a.start, 0); assert.equal(a.end, 12); assert.equal(a.revision, 3);
  const deposits = h.sent.filter((m) => m.kind === "deposit_media");
  assert.equal(deposits.length, 1); assert.equal(deposits[0].data, "QUJDREVG");
  assert.deepEqual(h.sent.filter((m) => m.kind === "release_media").map((m) => m.hash), ["0ldhash00000000"]);
  assert.equal(JSON.stringify(h.calls.filter((c) => c.method === "montclip/mobile-preview-chunk").map((c) => c.params)), JSON.stringify([{ session: "task-1", offset: 0 }, { session: "task-1", offset: 3 }]));
  const [b] = await h.ask("preview-status", { session: "task-1" });
  assert.equal(b.src, a.src);
  assert.equal(h.sent.filter((m) => m.kind === "deposit_media").length, 1, "asked again, it is not stored again");
});

test("a failed job tells the phone a written sentence, never the engine's own words", async () => {
  const h = host({
    "montclip/mobile-export-status": async () => ({ project: "p_1", job: "x_9", status: "failed", progress: 0.2, code: "EXPORT_AUDIO_FAILED", error: "观众小明的来电.wav 的声音没有混进去" }),
    "montclip/mobile-export-start": async () => { throw Object.assign(new Error("观众小明的来电.wav is still pending"), { code: "EXPORT_AUDIO_FAILED" }); },
  });
  const [a] = await h.ask("export-status", { session: "task-1", project: "p_1" });
  assert.equal(a.status, "failed"); assert.equal(a.code, "EXPORT_AUDIO_FAILED"); assert.ok(a.message);
  const [b] = await h.ask("export-start", { session: "task-1", project: "p_1", preset: "web" });
  assert.equal(b.ok, false); assert.ok(b.message);
  assert.doesNotMatch(JSON.stringify([a, b]), /小明|来电|\.wav/);
});

test("export from the phone: a preset from the list, progress, and a file count only", async () => {
  const h = host({
    "montclip/mobile-export-start": async (p) => ({ project: "p_1", job: "x_3", status: "running", progress: 0, files: [], preset: p.preset }),
    "montclip/mobile-export-status": async () => ({ project: "p_1", job: "x_3", status: "done", progress: 1, files: 1 }),
    "montclip/mobile-export-cancel": async () => ({ project: "p_1", job: "x_3", cancelling: true }),
  });
  const [a] = await h.ask("export-start", { session: "task-1", project: "p_1", preset: "youtube", folder: "C:\\Users\\streamer\\Desktop", args: ["-f"] });
  assert.equal(a.ok, true); assert.equal(a.status, "running"); assert.equal(a.job, "x_3");
  assert.deepEqual(Object.keys(h.calls[0].params).sort(), ["expectedProject", "preset", "session"], "only a task, its project and a preset go to the worker");
  const [b] = await h.ask("export-status", { session: "task-1", project: "p_1" });
  assert.equal(b.status, "done"); assert.equal(b.files, 1);
  const [c] = await h.ask("export-cancel", { session: "task-1", project: "p_1", job: "x_3" });
  assert.equal(c.ok, true);
});

// Exercise the channel, dispatch queue and worker methods without starting an engine.
function exportFixture() {
  const source = fs.readFileSync(path.join(ROOT, "node", "worker.cjs"), "utf8");
  const jobs = new Map(), started = [], stopped = [];
  let project = "A", record;
  const methods = {
    "montclip/export-start": async (p) => {
      started.push(p.project);
      const job = { id: "job-" + started.length, status: "running", progress: 0.3 };
      jobs.set(job.id, job);
      return job;
    },
    "montclip/export-job": async ({ id }) => jobs.get(id),
    "montclip/export-cancel": async ({ id }) => { stopped.push(id); jobs.get(id).status = "cancelled"; },
  };
  const worker = vm.createContext({
    METHODS: methods, mobile: require("../node/mobile.cjs"), start() {}, note() {},
    binder: { map: () => ({ task: project }), bind: async () => ({ project }) },
    api: async () => ({ body: { active: project, projects: [{ id: project }] } }),
    mobileStore: { get: () => record, set: (_, session, value) => { record = value; } },
    exportJob: async id => jobs.get(id),
  });
  const start = source.indexOf('async "montclip/mobile-export-start"');
  const end = source.indexOf("\n};", start);
  const dispatch = source.slice(source.indexOf("function mobileExport(job)"), source.indexOf("/* Leaving (Cindy"));
  vm.runInContext("Object.assign(METHODS, {" + source.slice(start, end) + "});\n" + dispatch, worker);
  const h = host(Object.fromEntries(["start", "status", "cancel"].map(action => {
    const name = "montclip/mobile-export-" + action;
    return [name, params => worker.dispatch(name, params)];
  })));
  const send = async (action, data = {}, id) => {
    const [reply] = await h.ask("export-" + action, { session: "task", project, ...data }, id);
    return reply;
  };
  return { send, started, stopped, jobs, bind: value => { project = value; } };
}

test("first export, lost reply, reopen and duplicate stop affect exactly one job", async () => {
  const h = exportFixture();
  assert.equal((await h.send("status")).status, "none");
  await h.send("start", {}, "first-start"); // Drop this reply and resend the same request.
  const first = await h.send("start", {}, "first-start");
  assert.equal(first.ok, true);
  assert.equal(first.project, "A");
  assert.equal(first.job, "job-1");
  assert.equal(first.status, "running");
  assert.equal((await h.send("start")).already, true);
  assert.deepEqual(h.started, ["A"]);
  const resumed = await h.send("status");
  assert.equal(resumed.job, first.job);
  assert.equal(resumed.progress, 0.3);
  const cancel = () => h.send("cancel", { job: resumed.job }, "first-stop");
  const stopped = await cancel();
  assert.equal(stopped.cancelling, true);
  assert.deepEqual(await cancel(), stopped);
  assert.deepEqual(h.stopped, [first.job]);
});

test("rebind hides the old export and rejects stale projects and job IDs", async () => {
  const h = exportFixture();
  const first = await h.send("start");
  assert.equal(first.job, "job-1");
  h.bind("B");
  assert.equal((await h.send("status")).status, "none");
  assert.equal((await h.send("start")).code, "EXPORT_RUNNING_ELSEWHERE");
  assert.deepEqual(h.started, ["A"]);
  Object.assign(h.jobs.get(first.job), { status: "done", result: { outputs: [{ ok: true, file: "fixture" }] } });
  const hidden = await h.send("status");
  assert.equal(hidden.status, "none");
  assert.equal(hidden.job, undefined);
  assert.equal(hidden.files, undefined);
  h.bind("A");
  assert.equal((await h.send("status")).files, 1);
  h.bind("B");
  const second = await h.send("start");
  assert.equal(second.project, "B");
  assert.equal(second.job, "job-2");
  for (const args of [{ project: "A", job: first.job }, { project: "A", job: second.job }, { job: first.job }, {}]) {
    const reply = await h.send("cancel", args);
    assert.equal(reply.code, "EXPORT_JOB_CHANGED");
    assert.match(reply.message, /没有停止/);
  }
  assert.deepEqual(h.stopped, []);
  assert.equal((await h.send("cancel", { job: second.job })).cancelling, true);
  assert.deepEqual(h.stopped, [second.job]);
});

test("a stale stop after a task rebind never reaches the replacement export", async () => {
  const h = exportFixture();
  h.bind("B");
  await h.send("start");
  assert.deepEqual(h.started, ["B"]);
  const reply = await h.send("cancel", { project: "A", job: "previous-job" });
  assert.deepEqual(h.stopped, []);
  assert.equal(reply.code, "EXPORT_JOB_CHANGED");
});

test("desktop unsaved edits produce the approved phone message without leaking the engine error", async () => {
  const h = host({
    "montclip/mobile-cut": async () => { throw Object.assign(new Error("private draft"), { code: "DESKTOP_UNSAVED_CHANGES" }); },
  });
  const [reply] = await h.ask("cut", { session: "task", project: "A", baseRevision: 7, from: 1, to: 2 });
  assert.equal(reply.code, "DESKTOP_UNSAVED_CHANGES");
  assert.equal(reply.message, "电脑上还有没保存的改动，这次剪切没有写入。请先在电脑上保存，再在手机刷新后重试。");
});

// Run the page's real selection and request handlers with inert controls and a delayed bridge.
function exportPage() {
  const js = PAGE.find(([file]) => file === "panel.js")[1];
  const section = (a, b) => {
    const start = js.indexOf(a), end = js.indexOf(b, start);
    assert.ok(start >= 0 && end > start, a);
    return js.slice(start, end);
  };
  const controls = {}, clicks = {}, requests = [], noop = () => {};
  const $ = id => controls[id] ??= {
    firstElementChild: { style: {} }, classList: { toggle: noop },
    addEventListener: (_, fn) => { clicks[id] = fn; },
  };
  const page = vm.createContext({
    $, M: require("../mobile/panel-model.js"), pageHidden: false,
    TEXT: { exporting: n => String(n), cutDone: noop }, clearTimeout, setTimeout: noop,
    stopPlaying: noop, invalidatePreview: noop, releasePreview: noop, cancelSplit: noop,
    show: noop, say: noop, fail: noop, draw: () => page.drawButtons(), draft: { write: noop },
    loadList: noop, pollPreview: noop, seek: noop, tellComputer: noop,
    ask: (type, args) => new Promise(resolve => requests.push({ type, args, resolve })),
  });
  vm.runInContext(section("const S = {", "const video =") +
    section("function invalidateProject()", "async function openProject(") +
    section("async function refresh()", "function releasePreview(") +
    section("function leave()", "/*") + section("function drawButtons()", "function sampleAt(") +
    section("function stopPolling()", "async function pollPreview(") +
    section("async function change(", "/*") + section("let exportGeneration", '$("back").addEventListener') +
    ";this.state = S;", page);
  const view = (project, revision = 7) => ({ ok: true, session: "task", project, revision, duration: 6, editEnabled: true });
  page.take(view("A"));
  Object.assign(page.state, { inPoint: 1, outPoint: 2 });
  page.drawButtons();
  return { page, $, clicks, requests, view };
}

test("same revision on a different project clears marks and rejects late cut replies in either order", async () => {
  for (const order of ["before", "after", "failed"]) {
    const { page, $, clicks, requests, view } = exportPage();
    const unchanged = page.refresh();
    requests.shift().resolve(view("A"));
    await unchanged;
    assert.equal($("cut").disabled, false);
    clicks.cut();
    const cut = requests.shift();
    assert.equal(cut.type, "cut");
    assert.equal(cut.args.project, "A");
    const refresh = page.refresh();
    const read = requests.shift();
    if (order === "before") { cut.resolve(view("A", 8)); await Promise.resolve(); }
    read.resolve(view("B"));
    await refresh;
    if (order !== "before") cut.resolve(order === "failed" ? { ok: false, code: "PROJECT_CHANGED" } : view("A", 8));
    await Promise.resolve();
    assert.equal(page.state.view.project, "B");
    assert.equal(page.state.inPoint, null);
    assert.equal(page.state.outPoint, null);
    assert.equal($("cut").disabled, true);
    clicks.cut();
    assert.equal(requests.some(r => r.type === "cut"), false);
  }
});

test("a delayed start cannot replace the next project's progress or restore controls after leaving", async () => {
  for (const leave of [false, true]) {
    const { page, $, clicks, requests, view } = exportPage();
    const pending = clicks.export();
    const start = requests.shift();
    assert.equal(start.type, "export-start");
    if (leave) page.leave();
    else {
      page.take(view("B"));
      const status = requests.shift();
      assert.equal(status.type, "export-status");
      assert.equal(status.args.project, "B");
      status.resolve({ ok: true, project: "B", job: "new", status: "running", progress: 0.75 });
      await Promise.resolve();
    }
    start.resolve({ ok: true, job: "old", status: "running", progress: 0.21 });
    await pending;
    assert.equal(page.state.exportPending, false);
    assert.equal(page.state.exportJob?.job, leave ? undefined : "new");
    assert.equal($("exportText").textContent, leave ? "" : "75");
    assert.equal(requests.length, 0, "neither switching nor leaving cancels a background export");
  }
});

test("evicted preview hashes returned by preview-start or preview-kept are released via release_media", async () => {
  const h = host({
    "montclip/mobile-preview-start": async () => ({ job: "x_101", start: 0, end: 12, revision: 3, status: "running", progress: 0, release: ["evicted000001"] }),
    "montclip/mobile-preview-status": async () => ({ job: "x_101", start: 0, end: 12, revision: 3, status: "made", bytes: 6, release: [] }),
    "montclip/mobile-preview-chunk": async () => ({ data: "QUJDREVG", next: null, bytes: 6 }),
    "montclip/mobile-preview-kept": async () => ({ release: ["replaced00001", "evicted000002"] }),
  });
  const [s] = await h.ask("preview-start", { session: "task-101", project: "p_101", start: 0 });
  assert.equal(s.ok, true);
  assert.equal("release" in s, false, "release hashes are never forwarded to the phone");
  const [r] = await h.ask("preview-status", { session: "task-101" });
  assert.equal(r.ok, true);
  assert.equal(r.status, "ready");
  assert.deepEqual(
    h.sent.filter((m) => m.kind === "release_media").map((m) => m.hash),
    ["evicted000001", "replaced00001", "evicted000002"],
  );
});

test("abnormal disconnect + 24h fake clock (no new actions), release failure retry & accurate count, and host restart compensation", async (t) => {
  const os = require("node:os");
  const mobile = require(path.join(ROOT, "node", "mobile.cjs"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "montclip-sweep-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const storeFile = path.join(dir, "cindy-mobile.json");

  // 1) Abnormal disconnect: preview deposited at t=0, phone disappears, zero new requests until t + 24h
  let fakeNow = Date.UTC(2026, 11, 14, 10, 0, 0);
  const store = mobile.createMobileStore({ file: storeFile });
  store.allowPreview(true);
  store.set("previews", "task-idle", {
    job: "j_idle", project: "p_idle", storedAt: fakeNow,
    media: { hash: "idlehash000001", ext: ".mp4", job: "j_idle" },
  });

  // First release attempt fails ({ ok: false }), second succeeds ({ ok: true })
  let releaseAttempts = 0;
  const h1 = host({
    "montclip/mobile-preview-sweep": async () => {
      store.sweepPreviews(["task-idle"], ["p_idle"], fakeNow);
      return { release: store.pendingReleases() };
    },
    "montclip/mobile-preview-released": async (p) => ({ remaining: store.ackReleased(p.hashes).length }),
    "montclip/mobile-preview-release": async () => ({ released: 0, release: store.pendingReleases() }),
  }, {
    onSend: async (m) => {
      if (m.kind !== "release_media") return { ok: true };
      releaseAttempts++;
      if (releaseAttempts === 1) return { ok: false, errorCode: "TEMP_ERROR" }; // fail first time
      return { ok: true, released: true };
    },
  });

  assert.equal(h1.intervals.length, 1, "periodic sweep timer is registered");
  assert.equal(h1.intervals[0].ms, 15 * 60 * 1000, "periodic sweep runs every 15 minutes");

  // Advance 12h: still under 24h, nothing released
  fakeNow += 12 * 60 * 60 * 1000;
  h1.intervals[0].fn();
  await h1.flush(); await h1.flush();
  assert.equal(releaseAttempts, 0, "under 24h, periodic sweep does not release");

  // Advance to 24h with ZERO phone requests: periodic sweep fires, release_media fails -> NOT counted, stays queued
  fakeNow += 12 * 60 * 60 * 1000;
  h1.intervals[0].fn();
  await h1.flush(); await h1.flush();
  assert.equal(releaseAttempts, 1, "at 24h with zero user actions, periodic sweep attempts release_media");
  assert.deepEqual(store.pendingReleases(), ["idlehash000001"], "failed release_media stays in persistent pendingReleases");

  // Even a direct preview-release while failing reports released: 0 (never counts a failed request as released)
  const [failRes] = await host({
    "montclip/mobile-preview-release": async () => ({ released: 1, release: ["failhash000002"] }),
    "montclip/mobile-preview-released": async () => ({ remaining: 1 }),
  }, {
    onSend: async () => { throw new Error("host offline"); },
  }).ask("preview-release", { session: "task-x" });
  assert.equal(failRes.ok, true);
  assert.equal(failRes.released, 0, "a throwing release_media is counted as 0, never as 1");

  // Next periodic tick retries and succeeds -> ackReleased removes hash from disk
  h1.intervals[0].fn();
  await h1.flush(); await h1.flush();
  assert.equal(releaseAttempts, 2);
  assert.deepEqual(store.pendingReleases(), [], "confirmed release_media(ok:true) clears pendingReleases");

  // 2) Host offline & restart compensation: disk has an expired (>24h) preview + a previously failed pending hash
  store.set("previews", "task-offline", {
    job: "j_off", project: "p_off", storedAt: fakeNow,
    media: { hash: "offlinehash001", ext: ".mp4", job: "j_off" },
  });
  store.queueRelease(["failedprev0001"]);
  fakeNow += 30 * 60 * 60 * 1000; // host was offline for 30 hours

  // Fresh simulated host boot (new store instance reading same file, no user/phone action)
  const storeAfterRestart = mobile.createMobileStore({ file: storeFile });
  const h2 = host({
    "montclip/mobile-preview-sweep": async () => {
      storeAfterRestart.sweepPreviews(["task-offline"], ["p_off"], fakeNow);
      return { release: storeAfterRestart.pendingReleases() };
    },
    "montclip/mobile-preview-released": async (p) => ({ remaining: storeAfterRestart.ackReleased(p.hashes).length }),
  });
  assert.equal(h2.timers.length, 1, "startup compensation sweep timer is scheduled on host boot");
  h2.timers[0].fn();
  await h2.flush(); await h2.flush();
  assert.deepEqual(
    h2.sent.filter((m) => m.kind === "release_media").map((m) => m.hash).sort(),
    ["failedprev0001", "offlinehash001"],
    "host restart startup sweep compensates both expired >24h preview and previously failed pending hash",
  );
  assert.deepEqual(storeAfterRestart.pendingReleases(), [], "pendingReleases is empty after restart compensation");
});

test("staggered deposit 1s after a 15-min sweep triggers first release_media at <= 24h with zero new actions", async (t) => {
  const os = require("node:os");
  const mobile = require(path.join(ROOT, "node", "mobile.cjs"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "montclip-stagger-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const storeFile = path.join(dir, "cindy-mobile.json");
  const store = mobile.createMobileStore({ file: storeFile });
  store.allowPreview(true);

  const sweepAt = Date.UTC(2026, 11, 14, 10, 0, 0);
  let fakeNow = sweepAt;

  let made = true;
  const h = host({
    "montclip/mobile-preview-sweep": async () => {
      store.sweepPreviews(["task-s"], ["p_s"], fakeNow);
      return { release: store.pendingReleases(), nextExpiryAt: store.nextExpiryAt() };
    },
    "montclip/mobile-preview-status": async () => {
      store.sweepPreviews(["task-s"], ["p_s"], fakeNow);
      if (made) {
        made = false;
        return { job: "j_s", start: 0, end: 12, revision: 1, status: "made", bytes: 6, release: store.pendingReleases(), nextExpiryAt: store.nextExpiryAt() };
      }
      return { status: "none", release: store.pendingReleases(), nextExpiryAt: store.nextExpiryAt() };
    },
    "montclip/mobile-preview-chunk": async () => ({ data: "QUJDREVG", next: null, bytes: 6 }),
    "montclip/mobile-preview-kept": async (p) => {
      store.set("previews", "task-s", { job: p.job, project: "p_s", storedAt: fakeNow, media: { hash: p.hash, ext: p.ext, job: p.job } });
      return { release: store.pendingReleases(), nextExpiryAt: store.nextExpiryAt() };
    },
    "montclip/mobile-preview-released": async (p) => ({ remaining: store.ackReleased(p.hashes).length }),
  }, { captureTimers: true, getNow: () => fakeNow });

  // A 15-minute sweep happens at t = sweepAt (nothing stored yet)
  h.intervals[0].fn();
  await h.flush(); await h.flush();

  // 1 second AFTER the 15-min sweep, a preview is deposited (next 15-min tick would be 24h + 14m59s later)
  fakeNow = sweepAt + 1000;
  const [st] = await h.ask("preview-status", { session: "task-s" });
  assert.equal(st.ok, true);
  assert.equal(st.status, "ready");
  assert.equal("nextExpiryAt" in st, false, "nextExpiryAt is internal and never sent to the phone");

  // Exact expiry timer must be scheduled for 24h from deposit (not waiting for the next 15-min sweep)
  const expiryTimer = h.timers.filter((x) => !x.cleared && x.ms === mobile.PREVIEW_TTL_MS).pop();
  assert.ok(expiryTimer, "exact expiry timer scheduled for PREVIEW_TTL_MS (24h)");
  const scheduledAt = fakeNow + expiryTimer.ms;
  assert.equal(scheduledAt, sweepAt + 1000 + mobile.PREVIEW_TTL_MS, "scheduled at exact deposit + 24h (<= 24h deadline)");

  // Advance fake clock to exact 24h after deposit with ZERO new user/phone actions; do NOT fire 15-min interval
  fakeNow = scheduledAt;
  expiryTimer.fn();
  await h.flush(); await h.flush();

  const released = h.sent.filter((m) => m.kind === "release_media").map((m) => m.hash);
  assert.deepEqual(released, ["abcdef0123456789"], "first release_media fires at exact 24h despite 1s stagger after sweep");
  assert.deepEqual(store.pendingReleases(), []);
});
