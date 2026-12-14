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

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(ROOT, ".mobile-test-"));
  const child = spawn(process.execPath, [path.join(ROOT, "node/worker.cjs")], {
    env: { ...process.env, MONTCLIP_CINDY_APP: path.join(ROOT, "engine"), MONTCLIP_CINDY_DATA: dir, MONTCLIP_CINDY_CONFIG: path.join(dir, "config"),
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

test("phone requests on the real worker: two same-length nickname projects, disabled edits, preview switch/release, unknown preset refused", async (t) => {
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
  assert.equal(first.editEnabled, false);
  assert.ok(first.duration > 5, "the sample is on the timeline"); assert.equal(first.editorOpen, false);
  assert.deepEqual(first.steps, { undo: 0, redo: 0 });
  assert.doesNotMatch(JSON.stringify(first), new RegExp("观众昵称|" + path.basename(dir)), "no nickname or data folder in open view");

  const second = await rpc("montclip/mobile-open", { session: S2 });
  assert.equal(second.code, t2.mobileCode);
  assert.notEqual(second.project, first.project);
  assert.doesNotMatch(JSON.stringify(second), /观众昵称/);

  // Cut, undo, redo are disabled at the worker write entry point pending #480 write-side protection
  assert.equal(await refused("montclip/mobile-cut", { session: S1, from: 1, to: 3, baseRevision: first.revision, key: "cut-key-0001", expectedProject: first.project }), "EDIT_DISABLED");
  assert.equal(await refused("montclip/mobile-undo", { session: S1, baseRevision: first.revision, expectedProject: first.project }), "EDIT_DISABLED");
  assert.equal(await refused("montclip/mobile-undo", { session: S1, baseRevision: first.revision, expectedProject: first.project, redo: true }), "EDIT_DISABLED");
  assert.equal(shape(await rpc("montclip/mobile-open", { session: S1 })), shape(first), "disabled edits change nothing");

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
