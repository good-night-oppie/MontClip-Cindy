"use strict";
// The phone editor's worker methods (#125) against the real worker and the pinned engine, in a throwaway data folder
// with the engine's own synthetic sample. No installed plugin, Cindy host, browser or phone: the editor is closed
// here, so undo and redo go through saved versions. Export and the quick sample need a browser and FFmpeg and are
// not run here.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { spawn } = require("node:child_process");
const ROOT = path.resolve(__dirname, "..");
const SAMPLE = path.join(ROOT, "engine", "examples", "sample", "montclip-sample-synthetic-live-room.mp4");

function fixture(t, opts) {
  const dir = fs.mkdtempSync(path.join(ROOT, ".mobile-test-"));
  const appDir = (opts && opts.appDir) || path.join(ROOT, "engine");
  if (opts && typeof opts.seed === "function") opts.seed(dir);
  const child = spawn(process.execPath, [path.join(ROOT, "node/worker.cjs")], {
    env: { ...process.env, MONTCLIP_CINDY_APP: appDir, MONTCLIP_CINDY_DATA: dir, MONTCLIP_CINDY_CONFIG: path.join(dir, "config"),
      MONTCLIP_CINDY_PORT: "0", MONTCLIP_NO_FS_WATCH: "1" },
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  let seq = 0, buffer = "", stderr = "";
  const pending = new Map();
  child.stderr.on("data", (x) => { stderr = (stderr + x).slice(-8000); });
  child.stdout.on("data", (x) => {
    buffer += x; let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      if (line) { const msg = JSON.parse(line); pending.get(msg.id)?.(msg); }
    }
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 5000);
      await exited; clearTimeout(timer);
    }
    assert.equal(path.dirname(dir), ROOT); assert.ok(path.basename(dir).startsWith(".mobile-test-"));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("local worker timed out: " + stderr)); }, 60000);
    pending.set(id, (msg) => {
      clearTimeout(timer); pending.delete(id);
      msg.error ? reject(Object.assign(new Error(msg.error.message), { code: msg.error.data && msg.error.data.code })) : resolve(msg.result);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const refused = async (method, params) => { try { await rpc(method, params); } catch (e) { return e.code || e.message; } return null; };
  return { rpc, refused, dir };
}
const shape = (v) => JSON.stringify(v.clips.map((c) => [c.track, c.start, c.duration]));

test("phone requests on the real worker: project isolation, guarded edits, preview switch/release and export validation", async (t) => {
  const { rpc, refused, dir } = fixture(t);
  const S1 = "phone-task-1", S2 = "phone-task-2";
  const NICK1 = "观众昵称甲的直播片段", NICK2 = "观众昵称乙的直播片段";
  const call = async (session, name, args) => (await rpc("montclip/call", { session, name, arguments: args || {} })).text;

  assert.deepEqual((await rpc("montclip/mobile-projects", {})).projects, [], "no task, no project to show");
  assert.equal(await refused("montclip/mobile-open", { session: S1 }), "NO_SUCH_TASK", "a phone request never makes a task's project");
  assert.equal(await refused("montclip/mobile-open", { session: "../x" }), "NO_SUCH_TASK");

  // Create two same-length projects with mock nicknames (PG #125 minimal verification)
  const b1 = await rpc("montclip/bind", { session: S1 });
  let imported;
  try { imported = await call(S1, "montclip_import_media", { path: SAMPLE }); }
  catch (e) { t.skip("the synthetic sample could not be imported on this machine (FFmpeg?): " + String(e.message).slice(0, 120)); return; }
  let doc1 = JSON.parse(await call(S1, "montclip_get_project"));
  if (!doc1.media || !doc1.media.length) { t.skip("the import left no media: " + String(imported).slice(0, 120)); return; }
  await call(S1, "montclip_patch_project", { ops: [
    { op: "setProject", name: NICK1 },
    ...(doc1.clips.length ? [] : [{ op: "insert", mediaId: doc1.media[0].id, at: 0, duration: 12 }]),
  ], baseRevision: doc1.revision });
  const t1 = await rpc("montclip/editor-ticket", { session: S1 });

  const b2 = await rpc("montclip/bind", { session: S2 });
  await call(S2, "montclip_import_media", { path: SAMPLE });
  let doc2 = JSON.parse(await call(S2, "montclip_get_project"));
  await call(S2, "montclip_patch_project", { ops: [
    { op: "setProject", name: NICK2 },
    ...(doc2.clips.length ? [] : [{ op: "insert", mediaId: doc2.media[0].id, at: 0, duration: 12 }]),
  ], baseRevision: doc2.revision });
  const t2 = await rpc("montclip/editor-ticket", { session: S2 });

  assert.match(t1.mobileCode, /^MC-[0-9A-F]{6}$/);
  assert.match(t2.mobileCode, /^MC-[0-9A-F]{6}$/);
  assert.notEqual(t1.mobileCode, t2.mobileCode, "two same-length projects get distinct stable codes");
  assert.equal(b1.mobileCode, t1.mobileCode);
  assert.equal(b2.mobileCode, t2.mobileCode);

  const listRes = await rpc("montclip/mobile-projects", {});
  const list = listRes.projects;
  assert.equal(list.length, 2);
  const byTask = Object.fromEntries(list.map((x) => [x.task, x]));
  assert.equal(byTask[S1].code, t1.mobileCode);
  assert.equal(byTask[S2].code, t2.mobileCode);
  assert.equal("name" in byTask[S1], false);
  assert.equal("name" in byTask[S2], false);
  assert.doesNotMatch(JSON.stringify(list), /观众昵称|p_[0-9a-f]{6,}|[A-Za-z]:\\\\|\/home\//, "no real project name, nickname, project id or path in list");

  const first = await rpc("montclip/mobile-open", { session: S1 });
  assert.equal(first.code, t1.mobileCode);
  assert.equal("name" in first, false);
  assert.equal(first.previewAllowed, false);
  assert.equal(first.editEnabled, true);
  assert.ok(first.duration > 5, "the sample is on the timeline"); assert.equal(first.editorOpen, false);
  assert.deepEqual(first.steps, { undo: 0, redo: 0 });
  assert.doesNotMatch(JSON.stringify(first), new RegExp("观众昵称|" + path.basename(dir)), "no nickname or data folder in open view");

  const second = await rpc("montclip/mobile-open", { session: S2 });
  assert.equal(second.code, t2.mobileCode);
  assert.notEqual(second.project, first.project);
  assert.doesNotMatch(JSON.stringify(second), /观众昵称/);

  const edit = { session: S1, expectedProject: first.project };
  const editView = await rpc("montclip/mobile-open", { session: S1 });
  const cut = await rpc("montclip/mobile-cut", { ...edit, from: 1, to: 3, baseRevision: editView.revision });
  assert.equal(cut.revision, editView.revision + 1);
  assert.notEqual(shape(cut), shape(first));
  assert.deepEqual(cut.steps, { undo: 1, redo: 0 });
  assert.equal("next" in cut, false, "the phone never receives the engine receipt");
  const undo = await rpc("montclip/mobile-undo", { ...edit, baseRevision: cut.revision });
  assert.equal(undo.revision, cut.revision + 1);
  assert.equal(shape(undo), shape(first));
  assert.deepEqual(undo.steps, { undo: 0, redo: 1 });
  const redo = await rpc("montclip/mobile-undo", { ...edit, baseRevision: undo.revision, redo: true });
  assert.equal(redo.revision, undo.revision + 1);
  assert.equal(shape(redo), shape(cut));
  assert.deepEqual(redo.steps, { undo: 1, redo: 0 });

  doc1 = JSON.parse(await call(S1, "montclip_get_project"));
  await call(S1, "montclip_patch_project", { baseRevision: doc1.revision, ops: [
    { op: "insert", mediaId: doc1.media[0].id, at: redo.duration, duration: 1 },
  ] });
  const saved = JSON.parse(await call(S1, "montclip_get_project"));
  assert.ok(saved.revision > redo.revision, "the intervening writer advanced the revision");
  assert.ok(saved.clips.some((clip) => !doc1.clips.some((previous) => previous.id === clip.id)),
    "the intervening save inserted media");
  assert.equal(await refused("montclip/mobile-undo", { ...edit, baseRevision: redo.revision }), "STALE_REVISION");
  assert.deepEqual(JSON.parse(await call(S1, "montclip_get_project")), saved);
  const refreshed = await rpc("montclip/mobile-open", { session: S1 });
  assert.equal(refreshed.revision, saved.revision);
  assert.deepEqual(refreshed.steps, { undo: 0, redo: 0 });

  // Unknown export preset must be rejected with BAD_REQUEST (QQ #125)
  assert.equal(await refused("montclip/mobile-export-start", { session: S1, expectedProject: first.project, preset: "unknown-preset" }), "BAD_REQUEST");

  assert.deepEqual(await rpc("montclip/mobile-seek", { session: S1, t: 2 }), { synced: false });
  assert.equal((await rpc("montclip/mobile-preview-status", { session: S1 })).status, "off");
  assert.equal((await rpc("montclip/mobile-export-status", { session: S1 })).status, "none");
  assert.equal(await refused("montclip/mobile-preview-chunk", { session: S1, offset: 0 }), "NOT_A_PREVIEW");

  // Preview switch: off by default, late deposit refused when off or released
  assert.equal(listRes.preview, false);
  assert.deepEqual(await rpc("montclip/mobile-preview-setting", {}), { on: false, release: [] });
  assert.equal(await refused("montclip/mobile-preview-start", { session: S1, start: 0 }), "PREVIEW_OFF");
  assert.deepEqual(await rpc("montclip/mobile-preview-setting", { on: true }), { on: true, release: [], nextExpiryAt: null });
  assert.equal((await rpc("montclip/mobile-projects", {})).preview, true);
  assert.equal((await rpc("montclip/mobile-preview-status", { session: S1 })).status, "none");
  // Simulate release on leaving page
  assert.deepEqual(await rpc("montclip/mobile-preview-release", { session: S1 }), { released: 0, release: [], nextExpiryAt: null });
  assert.deepEqual(await rpc("montclip/mobile-preview-setting", { on: false }), { on: false, release: [], nextExpiryAt: null });
  assert.equal((await rpc("montclip/mobile-preview-status", { session: S1 })).status, "off");
  assert.equal(await refused("montclip/mobile-preview-start", { session: S1, start: 0 }), "PREVIEW_OFF");
  assert.equal(await refused("montclip/mobile-preview-kept", { session: S1, job: "x_late", hash: "abcdef0123456789", ext: ".mp4" }), "BAD_REQUEST");
});

test("session-less mobile-preview-sweep and mobile-preview-released run on real worker without starting engine or throwing NO_SUCH_TASK", async (t) => {
  const DAY = 24 * 60 * 60 * 1000;
  const T0 = 1_700_000_000_000;
  // Point MONTCLIP_CINDY_APP at an empty dir (no server/server.js) so any accidental start() would fail immediately.
  const emptyApp = fs.mkdtempSync(path.join(ROOT, ".mobile-noapp-"));
  t.after(() => fs.rmSync(emptyApp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const { rpc, dir } = fixture(t, {
    appDir: emptyApp,
    seed(dataDir) {
      fs.writeFileSync(path.join(dataDir, "sessions.json"), JSON.stringify({ "phone-task-live": "p_live01" }));
      fs.writeFileSync(path.join(dataDir, "cindy-mobile.json"), JSON.stringify({
        allowPreview: true,
        undo: {},
        redo: {},
        exports: {},
        previews: {
          "phone-task-live": { job: "j_live", project: "p_live01", storedAt: T0, media: { hash: "deadbeef01", ext: ".mp4", job: "j_live" } },
          "phone-task-gone": { job: "j_gone", project: "p_gone01", storedAt: T0, media: { hash: "deadbeef02", ext: ".mp4", job: "j_gone" } },
        },
        pendingReleases: ["cafebabe01"],
      }));
    },
  });

  // 1. Sweep without session before 24h: sweeps orphan task preview, keeps live preview, does not boot engine.
  const s1 = await rpc("montclip/mobile-preview-sweep", { now: T0 + 1000 });
  assert.deepEqual([...s1.release].sort(), ["cafebabe01", "deadbeef02"]);
  assert.equal(s1.nextExpiryAt, T0 + DAY);

  // 2. Partial ack without session: only confirmed hash is removed; failed hash stays queued for retry.
  const r1 = await rpc("montclip/mobile-preview-released", { hashes: ["cafebabe01"] });
  assert.equal(r1.remaining, 1);

  // 3. Sweep without session at exact 24h boundary: expires the live preview too, still without booting engine.
  const s2 = await rpc("montclip/mobile-preview-sweep", { now: T0 + DAY });
  assert.deepEqual([...s2.release].sort(), ["deadbeef01", "deadbeef02"]);
  assert.equal(s2.nextExpiryAt, null);

  // 4. Ack all released hashes without session: pendingReleases becomes empty on disk.
  const r2 = await rpc("montclip/mobile-preview-released", { hashes: ["deadbeef01", "deadbeef02"] });
  assert.equal(r2.remaining, 0);

  const saved = JSON.parse(fs.readFileSync(path.join(dir, "cindy-mobile.json"), "utf8"));
  assert.deepEqual(saved.pendingReleases, []);
  assert.deepEqual(saved.previews, {});

  const s3 = await rpc("montclip/mobile-preview-sweep", { now: T0 + DAY + 1000 });
  assert.deepEqual(s3, { release: [], nextExpiryAt: null });
});
