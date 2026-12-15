"use strict";
// The phone editor's pure parts (#125): what the worker lets a phone request do (node/mobile.cjs) and the page's
// own arithmetic (mobile/panel-model.js). No engine, no browser, no media.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const ROOT = path.resolve(__dirname, "..");
const mobile = require(path.join(ROOT, "node", "mobile.cjs"));
const M = require(path.join(ROOT, "mobile", "panel-model.js"));

const doc = (clips, extra) => Object.assign({ name: "演示", revision: 7, width: 1280, height: 720, fps: 30, tracks: [{}, {}],
  clips: clips || [{ id: "c1", track: "V1", start: 0, duration: 8, kind: "video", name: "a.mp4" }, { id: "c2", track: "A1", start: 8, duration: 4, kind: "audio", name: "b.wav" }] }, extra);
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("timelineView gives the phone the timeline's shape and stable project code, never a project name, clip name, caption, path or media source", () => {
  const d = doc([{ id: "c1", track: "V1", start: 0, duration: 8, kind: "video", name: "a.mp4", src: "C:\\Users\\someone\\a.mp4", path: "C:\\Users\\someone\\a.mp4", mediaId: "m1" }],
    { name: "观众昵称甲的直播片段", media: [{ id: "m1", path: "C:\\Users\\someone\\a.mp4" }] });
  const v = mobile.timelineView(d, "proj_alpha"), text = JSON.stringify(v);
  assert.equal(v.duration, 8); assert.equal(v.revision, 7); assert.equal(v.clips.length, 1);
  assert.match(v.code, /^MC-[0-9A-F]{6}$/);
  assert.equal("name" in v, false, "real project name must never be sent to mobile");
  assert.deepEqual(Object.keys(v.clips[0]).sort(), ["duration", "id", "index", "kind", "start", "track"]);
  assert.equal(v.clips[0].index, 1);
  assert.doesNotMatch(text, /Users|someone|\\\\|media"|a\.mp4|观众昵称|proj_alpha/);
  // Two same-length projects with mock nicknames get distinct, stable codes derived from project id only
  assert.notEqual(mobile.projectCode("proj_alpha"), mobile.projectCode("proj_beta"));
  assert.equal(mobile.projectCode("proj_alpha"), v.code);
});

test("timelineView stays under the phone bridge's message size for a very long timeline", () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({ id: "clip-" + i, track: "V" + (1 + i % 3), start: i * 2, duration: 2, kind: "video", name: "一段很长很长的素材名字 " + i + ".mp4" }));
  const v = mobile.timelineView(doc(many));
  assert.ok(Buffer.byteLength(JSON.stringify(v)) <= mobile.MAX_VIEW_BYTES);
  assert.ok(v.clips.length <= mobile.MAX_CLIPS);
  assert.equal(v.clipsTotal, 5000);
  assert.equal(v.duration, 10000);
});

test("checkCut accepts a range inside the timeline at the revision the phone read, and nothing else", () => {
  const d = doc();
  assert.deepEqual(mobile.checkCut(d, 2, 4, 7), { from: 2, to: 4 });
  assert.equal(code(() => mobile.checkCut(d, 2, 4, 6)), "STALE");
  assert.equal(code(() => mobile.checkCut(d, 4, 2, 7)), "BAD_RANGE");
  assert.equal(code(() => mobile.checkCut(d, 2, 2.01, 7)), "BAD_RANGE");
  assert.equal(code(() => mobile.checkCut(d, -1, 4, 7)), "BAD_RANGE");
  assert.equal(code(() => mobile.checkCut(d, 2, 99, 7)), "BAD_RANGE");
  assert.equal(code(() => mobile.checkCut(d, "2", NaN, 7)), "BAD_RANGE");
  assert.equal(code(() => mobile.checkCut(d, 2, 4, undefined)), "BAD_REQUEST");
});

test("previewWindow is at most 30 s from the playhead and inside the timeline", () => {
  assert.deepEqual(mobile.previewWindow(doc(), 0), { start: 0, end: 12 });
  const long = doc([{ id: "c", track: "V1", start: 0, duration: 100, kind: "video", name: "x" }]);
  const w = mobile.previewWindow(long, 50);
  assert.equal(w.start, 50); assert.equal(w.end - w.start, mobile.PREVIEW_SEC);
  const tail = mobile.previewWindow(long, 99.9);
  assert.ok(tail.end <= 100 && tail.end - tail.start > 1, "near the end it still has something to play");
  assert.equal(code(() => mobile.previewWindow(doc([]), 0)), "EMPTY_TIMELINE");
});

test("previewFile reads only a finished preview job's own file in the previews folder", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "montclip-mobile-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const previews = path.join(dir, "previews"); fs.mkdirSync(previews);
  fs.writeFileSync(path.join(previews, "p1.mp4"), Buffer.alloc(1000, 7));
  fs.writeFileSync(path.join(dir, "secret.txt"), "no");
  const ok = mobile.previewFile({ status: "done", preview: true, src: "/previews/p1.mp4?v=1" }, previews);
  assert.equal(ok.bytes, 1000); assert.equal(path.dirname(ok.file), fs.realpathSync.native(previews));
  for (const job of [
    { status: "done", preview: false, src: "/previews/p1.mp4" },
    { status: "running", preview: true, src: "/previews/p1.mp4" },
    { status: "done", preview: true, src: "/exports/p1.mp4" },
    { status: "done", preview: true, src: "/previews/../secret.txt" },
    { status: "done", preview: true, src: "/previews/..%2Fsecret.txt" },
    { status: "done", preview: true, src: "/previews/missing.mp4" },
  ]) assert.equal(code(() => mobile.previewFile(job, previews)), "NOT_A_PREVIEW", JSON.stringify(job));
  // pieces: base64 that joins cleanly, a next offset, and no reading past the end
  const a = mobile.readChunk(ok.file, ok.bytes, 0);
  assert.equal(Buffer.from(a.data, "base64").length, 1000); assert.equal(a.next, null);
  assert.equal(mobile.CHUNK_BYTES % 3, 0);
  assert.equal(code(() => mobile.readChunk(ok.file, ok.bytes, 1000)), "BAD_REQUEST");
  assert.equal(code(() => mobile.readChunk(ok.file, ok.bytes, -1)), "BAD_REQUEST");
});

test("the phone's undo steps are kept per project, survive a restart and are dropped when told", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "montclip-mobile-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "cindy-mobile.json");
  let s = mobile.createMobileStore({ file });
  s.cut("p1", { version: 3, revision: 8 }); s.cut("p1", { version: 4, revision: 9 }); s.cut("p2", { version: 1, revision: 2 });
  assert.deepEqual(s.counts("p1"), { undo: 2, redo: 0 });
  assert.deepEqual(s.top("undo", "p1"), { version: 4, revision: 9 });
  s.move("undo", "redo", "p1", { version: 5, revision: 10 });
  assert.deepEqual(s.counts("p1"), { undo: 1, redo: 1 });
  s = mobile.createMobileStore({ file });
  assert.deepEqual(s.counts("p1"), { undo: 1, redo: 1 });
  assert.deepEqual(s.top("redo", "p1"), { version: 5, revision: 10 });
  s.cut("p1", { version: 6, revision: 11 });
  assert.deepEqual(s.counts("p1"), { undo: 2, redo: 0 }, "a new cut ends what could be redone");
  s.forget("p1");
  assert.deepEqual(s.counts("p1"), { undo: 0, redo: 0 });
  assert.deepEqual(s.counts("p2"), { undo: 1, redo: 0 });
  s.set("exports", "task-1", { job: "j1" });
  assert.deepEqual(mobile.createMobileStore({ file }).get("exports", "task-1"), { job: "j1" });
});

test("the phone preview is off until it is turned on, and releases on switch-off, task/project deletion, page leave, or 24h expiry", (t) => {
  const dir = fs.mkdtempSync(path.join(ROOT, ".mobile-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "cindy-mobile.json");
  const s = mobile.createMobileStore({ file });
  assert.equal(s.previewAllowed(), false);
  assert.deepEqual(s.allowPreview(true), []);
  assert.equal(mobile.createMobileStore({ file }).previewAllowed(), true, "it is kept across restarts");
  const t0 = 1_700_000_000_000;
  s.set("previews", "task-1", { job: "j1", project: "p1", storedAt: t0, media: { hash: "aaaaaaaa1111", ext: ".mp4", job: "j1" } });
  s.set("previews", "task-2", { job: "j2", project: "p2", storedAt: t0, media: { hash: "bbbbbbbb2222", ext: ".mp4", job: "j2" } });
  s.set("previews", "task-3", { job: "j3", project: "p3", storedAt: t0, media: { hash: "cccccccc3333", ext: ".mp4", job: "j3" } });
  s.set("previews", "task-4", { job: "j4", project: "p4", storedAt: t0, media: { hash: "dddddddd4444", ext: ".mp4", job: "j4" } });
  assert.deepEqual(s.sweepPreviews(["task-2", "task-3", "task-4"], ["p1", "p2", "p3", "p4"], t0 + 1000), ["aaaaaaaa1111"], "a task that is gone leaves no sample");
  assert.equal(s.get("previews", "task-1"), null);
  assert.deepEqual(s.sweepPreviews(["task-2", "task-3", "task-4"], ["p2", "p4"], t0 + 2000), ["cccccccc3333"], "a deleted project leaves no sample");
  assert.equal(s.get("previews", "task-3"), null);
  assert.deepEqual(s.clearPreview("task-4"), ["dddddddd4444"], "leaving the mobile page releases its sample");
  assert.equal(s.get("previews", "task-4"), null);
  assert.deepEqual(s.sweepPreviews(["task-2"], ["p2"], t0 + mobile.PREVIEW_TTL_MS), ["bbbbbbbb2222"], "24h TTL releases expired samples");
  assert.equal(s.get("previews", "task-2"), null);
  s.set("previews", "task-2", { job: "j5", project: "p2", storedAt: t0, media: { hash: "eeeeeeee5555", ext: ".mp4", job: "j5" } });
  assert.deepEqual(s.allowPreview(false), ["eeeeeeee5555"]);
  assert.equal(s.previewAllowed(), false);
  assert.equal(s.get("previews", "task-2"), null);
});

test("page model: clock, zoom, touch position, marks and the sample", () => {
  assert.equal(M.clock(0), "0:00.0"); assert.equal(M.clock(65.34), "1:05.3"); assert.equal(M.clock(3725), "1:02:05.0");
  assert.deepEqual(M.viewport(120, 1, 60), { start: 0, end: 120 });
  assert.deepEqual(M.viewport(120, 4, 0), { start: 0, end: 30 });
  assert.deepEqual(M.viewport(120, 4, 119), { start: 90, end: 120 });
  assert.deepEqual(M.viewport(0, 1, 0), { start: 0, end: 1 });
  assert.equal(M.maxZoom(1), 1); assert.ok(M.maxZoom(120) >= 32);
  const view = M.viewport(120, 4, 60);          // 45–75
  assert.equal(M.timeAt(160, 320, view, 120, 30), 60);
  assert.equal(M.timeAt(-50, 320, view, 120, 30), 45);
  assert.equal(M.timeAt(999, 320, view, 120, 30), 75);
  { const f = M.timeAt(1, 320, { start: 0, end: 1 }, 1, 30) * 30; assert.ok(Math.abs(f - Math.round(f)) < 1e-9, "snaps to a frame"); }
  assert.equal(M.place(0, 10, view), null);
  assert.deepEqual(M.place(50, 10, view), { left: (5 / 30) * 100, width: (10 / 30) * 100 });
  assert.deepEqual(M.cutRange(4, 2, 12), { from: 2, to: 4 });
  assert.equal(M.cutRange(2, 2.01, 12), null); assert.equal(M.cutRange(null, 2, 12), null);
  const sample = { src: "/media/x.mp4", start: 10, end: 40, revision: 7 };
  assert.equal(M.sampleTime(12.5, sample, 7), 2.5);
  assert.equal(M.sampleTime(45, sample, 7), null);
  assert.equal(M.sampleTime(12.5, sample, 8), null, "a sample of an older timeline is not played as the current one");
  assert.equal(M.percent(0.426), 43); assert.equal(M.percent(7), 100);
  assert.ok(M.ticks(view).length >= 3 && M.ticks(view).length <= 8);
  assert.equal(M.projectMeta({ clips: 3, duration: 12, modified: "2026-12-14T08:23:11.000Z" }), "3 段 · 0:12 · 12-14 08:23");
});

test("createMobileStore.set returns evicted preview hashes when exceeding 100 entries (no silent leak)", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "montclip-mobile-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = mobile.createMobileStore({ file: path.join(dir, "mobile-100.json") });
  for (let i = 1; i <= 100; i++) {
    const ev = store.set("previews", `task-${i}`, {
      job: `j_${i}`, project: `p_${i}`,
      media: { hash: `hash${String(i).padStart(8, "0")}`, ext: ".mp4", job: `j_${i}` },
    });
    assert.deepEqual(ev, []);
  }
  const ev101 = store.set("previews", "task-101", {
    job: "j_101", project: "p_101",
    media: { hash: "hash00000101", ext: ".mp4", job: "j_101" },
  });
  assert.deepEqual(ev101, ["hash00000001"], "101st preview evicts task-1 and returns its deposited hash for release_media");
  const ev102 = store.set("previews", "task-102", {
    job: "j_102", project: "p_102",
    media: { hash: "hash00000102", ext: ".mp4", job: "j_102" },
  });
  assert.deepEqual(ev102, ["hash00000002"], "102nd preview evicts task-2 and returns its deposited hash for release_media");
  assert.equal(store.get("previews", "task-1"), null);
  assert.equal(store.get("previews", "task-2"), null);
  assert.equal(store.get("previews", "task-102").media.hash, "hash00000102");
});

test("engine reserveExportPaths never overwrites an existing export and produces _1 / _2 suffixes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "montclip-mobile-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = fs.readFileSync(path.join(__dirname, "..", "engine", "server", "server.js"), "utf8");
  const m = src.match(/function reserveExportPaths\([\s\S]*?\n\}/);
  assert.ok(m, "reserveExportPaths exists in engine/server/server.js");
  const reserveExportPaths = new Function("fs", "path", `${m[0]}; return reserveExportPaths;`)(fs, path);

  const r0 = reserveExportPaths(dir, "demo_export", ".mp4");
  assert.equal(path.basename(r0.outPath), "demo_export.mp4");
  fs.writeFileSync(r0.outPath, "first-export-bytes");
  fs.rmSync(r0.partPath, { force: true });

  const r1 = reserveExportPaths(dir, "demo_export", ".mp4");
  assert.equal(path.basename(r1.outPath), "demo_export_1.mp4", "second export of same name gets _1 suffix");
  fs.writeFileSync(r1.outPath, "second-export-bytes");
  fs.rmSync(r1.partPath, { force: true });

  const r2 = reserveExportPaths(dir, "demo_export", ".mp4");
  assert.equal(path.basename(r2.outPath), "demo_export_2.mp4", "third export of same name gets _2 suffix");
  fs.rmSync(r2.partPath, { force: true });

  assert.equal(fs.readFileSync(r0.outPath, "utf8"), "first-export-bytes", "first export file is untouched");
  assert.equal(fs.readFileSync(r1.outPath, "utf8"), "second-export-bytes", "second export file is untouched");
});

test("createMobileStore pendingReleases persists across reload and clears only acknowledged hashes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "montclip-mobile-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "mobile-pending.json");
  const s1 = mobile.createMobileStore({ file });
  const t0 = Date.UTC(2026, 11, 14, 10, 0, 0);
  s1.allowPreview(true);
  s1.set("previews", "t1", { job: "j1", project: "p1", storedAt: t0, media: { hash: "aaaa1111bbbb", ext: ".mp4", job: "j1" } });
  s1.set("previews", "t2", { job: "j2", project: "p2", storedAt: t0, media: { hash: "cccc2222dddd", ext: ".mp4", job: "j2" } });
  s1.sweepPreviews(["t1", "t2"], ["p1", "p2"], t0 + mobile.PREVIEW_TTL_MS);
  assert.deepEqual(s1.pendingReleases().sort(), ["aaaa1111bbbb", "cccc2222dddd"]);

  // Simulate restart: reload from disk; ack only one hash, the failed one must remain
  const s2 = mobile.createMobileStore({ file });
  assert.deepEqual(s2.pendingReleases().sort(), ["aaaa1111bbbb", "cccc2222dddd"]);
  s2.ackReleased(["aaaa1111bbbb"]);
  assert.deepEqual(s2.pendingReleases(), ["cccc2222dddd"]);
  s2.ackReleased(["cccc2222dddd"]);
  assert.deepEqual(s2.pendingReleases(), []);
});
