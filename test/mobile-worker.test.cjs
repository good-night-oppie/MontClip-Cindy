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

test("phone requests on the real worker: open, cut, undo and redo with the editor closed", async (t) => {
  const { rpc, refused, dir } = fixture(t);
  const S = "phone-task-1";
  const call = async (name, args) => (await rpc("montclip/call", { session: S, name, arguments: args || {} })).text;

  assert.deepEqual((await rpc("montclip/mobile-projects", {})).projects, [], "no task, no project to show");
  assert.equal(await refused("montclip/mobile-open", { session: S }), "NO_SUCH_TASK", "a phone request never makes a task's project");
  assert.equal(await refused("montclip/mobile-open", { session: "../x" }), "NO_SUCH_TASK");

  await rpc("montclip/bind", { session: S });
  let imported;
  try { imported = await call("montclip_import_media", { path: SAMPLE }); }
  catch (e) { t.skip("the synthetic sample could not be imported on this machine (FFmpeg?): " + String(e.message).slice(0, 120)); return; }
  let doc = JSON.parse(await call("montclip_get_project"));
  if (!doc.media || !doc.media.length) { t.skip("the import left no media: " + String(imported).slice(0, 120)); return; }
  if (!doc.clips.length) await call("montclip_patch_project", { ops: [{ op: "insert", mediaId: doc.media[0].id, at: 0, duration: 12 }], baseRevision: doc.revision });

  const list = (await rpc("montclip/mobile-projects", {})).projects;
  assert.equal(list.length, 1); assert.equal(list[0].task, S);
  assert.doesNotMatch(JSON.stringify(list), /p_[0-9a-f]{6,}|[A-Za-z]:\\\\|\/home\//, "the list names tasks, not project ids or paths");

  const first = await rpc("montclip/mobile-open", { session: S });
  assert.ok(first.duration > 5, "the sample is on the timeline"); assert.equal(first.editorOpen, false);
  assert.deepEqual(first.steps, { undo: 0, redo: 0 });
  assert.doesNotMatch(JSON.stringify(first), new RegExp(path.basename(dir)), "nothing of the data folder goes to the phone");

  const key = "cut-key-0001";
  assert.equal(await refused("montclip/mobile-cut", { session: S, from: 1, to: 3, baseRevision: first.revision - 1, key }), "STALE");
  assert.equal(await refused("montclip/mobile-cut", { session: S, from: 3, to: 1, baseRevision: first.revision, key }), "BAD_RANGE");
  assert.equal(await refused("montclip/mobile-cut", { session: S, from: 1, to: 3, baseRevision: first.revision, key, expectedProject: "p_other" }), "PROJECT_CHANGED");
  assert.equal(shape(await rpc("montclip/mobile-open", { session: S })), shape(first), "a refused cut changes nothing");

  const cut = await rpc("montclip/mobile-cut", { session: S, from: 1, to: 3, baseRevision: first.revision, key, expectedProject: first.project });
  assert.ok(Math.abs(cut.duration - (first.duration - 2)) < 0.01, "two seconds are gone and the gap is closed");
  assert.ok(cut.revision > first.revision); assert.deepEqual(cut.steps, { undo: 1, redo: 0 });
  // the same request again (the phone resends until it hears back): not cut twice
  const again = await refused("montclip/mobile-cut", { session: S, from: 1, to: 3, baseRevision: first.revision, key, expectedProject: first.project });
  const now = await rpc("montclip/mobile-open", { session: S });
  assert.ok(Math.abs(now.duration - cut.duration) < 0.01, "a repeated cut request does not cut again (" + again + ")");

  const undone = await rpc("montclip/mobile-undo", { session: S });
  assert.equal(undone.via, "version"); assert.equal(shape(undone), shape(first), "undo brings the timeline back exactly");
  assert.deepEqual(undone.steps, { undo: 0, redo: 1 });
  const redone = await rpc("montclip/mobile-undo", { session: S, redo: true });
  assert.equal(shape(redone), shape(cut)); assert.deepEqual(redone.steps, { undo: 1, redo: 0 });
  assert.equal(shape(await rpc("montclip/mobile-undo", { session: S })), shape(first));
  assert.equal(await refused("montclip/mobile-undo", { session: S }), "NOTHING_TO_UNDO");

  // changed on the computer after a phone cut: the phone's checkpoint no longer describes the project
  const base = await rpc("montclip/mobile-open", { session: S });
  await rpc("montclip/mobile-cut", { session: S, from: 0.5, to: 1.5, baseRevision: base.revision, key: "cut-key-0002" });
  doc = JSON.parse(await call("montclip_get_project"));
  await call("montclip_patch_project", { ops: [{ op: "extract", from: 0, to: 0.5 }], baseRevision: doc.revision });
  assert.equal(await refused("montclip/mobile-undo", { session: S }), "CHANGED_SINCE");

  assert.deepEqual(await rpc("montclip/mobile-seek", { session: S, t: 2 }), { synced: false });
  assert.equal((await rpc("montclip/mobile-preview-status", { session: S })).status, "none");
  assert.equal((await rpc("montclip/mobile-export-status", { session: S })).status, "none");
  assert.equal(await refused("montclip/mobile-preview-chunk", { session: S, offset: 0 }), "NOT_A_PREVIEW");

  // the phone preview is off until the switch at the computer is turned on: no sample is made, nothing is stored
  assert.equal((await rpc("montclip/mobile-projects", {})).preview, false);
  assert.deepEqual(await rpc("montclip/mobile-preview-setting", {}), { on: false, release: [] });
  assert.equal(await refused("montclip/mobile-preview-start", { session: S, start: 0 }), "PREVIEW_OFF");
  assert.deepEqual(await rpc("montclip/mobile-preview-setting", { on: true }), { on: true, release: [] });
  assert.equal((await rpc("montclip/mobile-projects", {})).preview, true);
  assert.deepEqual(await rpc("montclip/mobile-preview-setting", { on: false }), { on: false, release: [] });
  assert.equal(await refused("montclip/mobile-preview-start", { session: S, start: 0 }), "PREVIEW_OFF");
});
