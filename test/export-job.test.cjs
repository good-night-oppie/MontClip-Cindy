"use strict";
/* P11 (europa, 2026-11-05): Cindy gives a plugin tool call at most 330 s, and an export took longer, so the first
   montclip_export call timed out while the export carried on. Exports now follow JJ's P2 rule: the tool answers at once
   with the job, the same tool reports it, and it is done only when the file is finished and in its folder.
   main.js runs here against a fake host whose engine job moves only when the test says so. */
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const MAIN = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

function host() {
  const calls = [], cards = []; let picks = 0;
  const job = { id: "x_job1", status: "pending", progress: 0 };
  let deliver = null, failDeliver = null;   // the copy into the chosen folder, held until the test lets it finish or fail
  let listener = null;
  const cindy = {
    onHostMessage: (fn) => { listener = fn; },
    send: async () => ({ ok: true }),
    pick: async () => { picks += 1; return { ok: true, path: "/home/someone/Videos", name: "Videos" }; },
    node: {
      async request(r) {
        calls.push({ method: r.method, params: r.params });
        const ok = (result) => ({ ok: true, result });
        switch (r.method) {
          case "montclip/bind": return ok({ project: "p_1", name: "demo" });
          case "montclip/tools": return ok({ tools: [{ name: "montclip_export", inputSchema: {} }, { name: "montclip_status", inputSchema: {} }] });
          case "montclip/call": return ok({ content: [{ type: "text", text: "called" }] });
          case "montclip/export-start": return ok({ id: job.id, status: "pending", progress: 0, via: "headless" });
          case "montclip/export-job": return ok({ ...job });
          case "montclip/export-cancel": job.status = "cancelled"; return ok({ ...job });
          case "montclip/export-deliver": return new Promise((resolve) => {
            deliver = () => resolve(ok({ files: [{ name: "demo.mp4", bytes: 10 }] }));
            failDeliver = () => resolve({ ok: false, errorCode: "ENOSPC", message: "no space left on device" });
          });
          default: return { ok: false, errorCode: "NO", message: r.method };
        }
      },
    },
  };
  class BroadcastChannel { constructor() { this.onmessage = null; } postMessage() {} }
  // sleep() in main.js: 1 ms here, so the follower polls fast
  const fastTimeout = (fn, ms, ...a) => setTimeout(fn, Math.min(ms, 1), ...a);
  vm.runInNewContext(MAIN, { cindy, BroadcastChannel, console: { warn() {}, log() {}, error() {} }, setTimeout: fastTimeout, clearTimeout,
    setInterval, clearInterval, Date, Promise, JSON, Math, URL });
  let n = 0;
  const call = (tool, args, session = "task-1") => new Promise((resolve) => {
    const callId = "c" + (++n);
    cindy.send = async (m) => {
      if (m.type === "card-update") cards.push({ callId: m.callId, state: m.state, html: m.html });
      if (m.type === "tool-result" && m.callId === callId) resolve(m);
      return { ok: true };
    };
    listener({ type: "tool-call", tool, callId, args: { ...args, session_context: { session_id: session } } });
  });
  const until = async (pred, what) => {
    for (let i = 0; i < 400; i++) { if (pred()) return; await new Promise((r) => setTimeout(r, 2)); }
    assert.fail("timed out waiting for " + what);
  };
  return { job, calls, cards, call, until, picked: () => picks, deliver: () => deliver && deliver(), failDeliver: () => failDeliver && failDeliver(), delivering: () => !!deliver };
}
const methods = (h, m) => h.calls.filter((c) => c.method === m);

test("montclip_export answers with the job while the export is still running", { timeout: 10000 }, async (t) => {
  const h = host();
  t.after(() => { if (h.job.status === "running" || h.job.status === "pending") h.job.status = "cancelled"; });
  h.job.status = "running"; h.job.progress = 0.1;
  const r = await h.call("montclip_export", {});
  assert.equal(r.ok, true);
  assert.equal(r.result.job, "x_job1", JSON.stringify(r.result));
  assert.equal(r.result.status, "running");
  assert.match(r.result.hint, /montclip_export \{job:"x_job1"\}/);
  // the owner (MontClip-Cindy#53, 2026-11-09): nothing may promise the export carries on if she switches away — in
  // Cindy it is drawn in this task's editor tab; whether it stops if she switches away is not verified (#53)
  assert.doesNotMatch(r.result.hint, /in the background|switch|other task/i);
  assert.match(r.result.hint, /editor tab/);
  assert.match(r.result.hint, /do not tell the streamer/i);
  // JJ on #55 (issuecomment-6732707938): one plain line the AI can say to her as it is
  assert.ok(r.result.hint.includes("导出要在这个任务的 MontClip 剪辑器页签里做完，请先别关掉它；切走的话我没法保证不会中断。"));
  // the card keeps showing it: still 'working' after the result
  await h.until(() => h.cards.some((c) => c.callId === "c1" && c.state === "working" && /正在导出 10%/.test(c.html)), "a progress card");
});

test("the montclip_export description promises nothing about the background (MontClip-Cindy#53)", () => {
  const g = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "ghost.json"), "utf8"));
  const d = g.tools.find((x) => x.name === "montclip_export").description;
  assert.doesNotMatch(d, /后台|background/i);
  assert.match(d, /不要跟主播说切走也不会断/);
});

test("{job} is not done until the engine has finished the file and it is copied into the folder", { timeout: 10000 }, async (t) => {
  const h = host();
  t.after(() => { if (h.job.status === "running" || h.job.status === "pending") h.job.status = "cancelled"; });
  h.job.status = "running"; h.job.progress = 0.99;
  await h.call("montclip_export", {});
  let s = (await h.call("montclip_export", { job: "x_job1" })).result;
  assert.equal(s.status, "running");
  // the engine says done only after the .part file is renamed into place (server.js /api/export/end); the copy follows
  Object.assign(h.job, { status: "done", progress: 1, src: "/exports/demo.mp4", result: { outputs: [{ file: "demo.mp4", ok: true, report: { line: "ok" } }] } });
  await h.until(() => h.delivering(), "the copy to start");
  s = (await h.call("montclip_export", { job: "x_job1" })).result;
  assert.equal(s.status, "running", "copying into the folder is not done yet");
  assert.equal(s.phase, "copy");
  h.deliver();
  await h.until(() => h.cards.some((c) => c.state === "done" && /导出完成/.test(c.html)), "the done card");
  s = (await h.call("montclip_export", { job: "x_job1" })).result;
  assert.equal(s.status, "done");
  assert.deepEqual(s.files, ["demo.mp4"]);
});

test("asked again while this task's export runs, it answers with the same job and starts no second one", { timeout: 10000 }, async (t) => {
  const h = host();
  t.after(() => { if (h.job.status === "running" || h.job.status === "pending") h.job.status = "cancelled"; });
  h.job.status = "running";
  await h.call("montclip_export", {});
  const again = (await h.call("montclip_export", {})).result;
  assert.equal(again.job, "x_job1");
  assert.equal(again.already, true);
  assert.equal(methods(h, "montclip/export-start").length, 1);
});

test("an export whose renderer was killed halfway reports failed, in plain words", { timeout: 10000 }, async (t) => {
  const h = host();
  t.after(() => { if (h.job.status === "running" || h.job.status === "pending") h.job.status = "cancelled"; });
  h.job.status = "running"; h.job.progress = 0.4;
  await h.call("montclip_export", {});
  Object.assign(h.job, { status: "failed", error: "the headless browser exited before the export finished" });
  await h.until(() => h.cards.some((c) => c.state === "done" && /导出没有完成/.test(c.html)), "the failed card");
  const s = (await h.call("montclip_export", { job: "x_job1" })).result;
  assert.equal(s.status, "failed");
  assert.match(s.error, /导出到一半停了.*可以再导一次/);
  assert.doesNotMatch(s.error, /headless|browser/i, "never the raw error");
});

test("{cancel} stops the export in the engine", { timeout: 10000 }, async (t) => {
  const h = host();
  t.after(() => { if (h.job.status === "running" || h.job.status === "pending") h.job.status = "cancelled"; });
  h.job.status = "running";
  await h.call("montclip_export", {});
  const r = (await h.call("montclip_export", { cancel: "x_job1" })).result;
  assert.equal(r.cancelling, true);
  assert.deepEqual(methods(h, "montclip/export-cancel").map((c) => c.params.id), ["x_job1"]);
  await h.until(() => h.cards.some((c) => c.state === "done" && /没有导出/.test(c.html)), "the cancelled card");
});

test("call_tool montclip_export answers at once (wait:false); a {job} check passes through as asked", { timeout: 10000 }, async (t) => {
  const h = host();
  t.after(() => { if (h.job.status === "running" || h.job.status === "pending") h.job.status = "cancelled"; });
  await h.call("call_tool", { name: "montclip_export", args: { preset: "youtube" } });
  await h.call("call_tool", { name: "montclip_export", args: { job: "x_9" } });
  const sent = methods(h, "montclip/call").map((c) => JSON.stringify(c.params.arguments));
  assert.deepEqual(sent, [JSON.stringify({ preset: "youtube", wait: false }), JSON.stringify({ job: "x_9" })]);
});

// QQ's review of f3312d9f (MontClip-Cindy#9): a finished export that could not be copied into the folder is not done
test("the engine finished but the copy into the folder failed: failed (copyFailed, copied:false), never done", { timeout: 10000 }, async (t) => {
  const h = host();
  t.after(() => { if (h.job.status === "running" || h.job.status === "pending") h.job.status = "cancelled"; });
  h.job.status = "running"; h.job.progress = 0.99;
  await h.call("montclip_export", {});
  Object.assign(h.job, { status: "done", progress: 1, src: "/exports/demo.mp4", result: { outputs: [{ file: "demo.mp4", ok: true, report: { line: "ok" } }] } });
  await h.until(() => h.delivering(), "the copy to start");
  h.failDeliver();
  await h.until(() => h.cards.some((c) => c.state === "done" && c.callId === "c1" && !/导出完成/.test(c.html)), "the copy-failed card");
  const s = (await h.call("montclip_export", { job: "x_job1" })).result;
  assert.notEqual(s.status, "done");
  assert.equal(s.status, "failed");
  assert.equal(s.phase, "copyFailed");
  assert.equal(s.copied, false);
  assert.equal(s.engineStatus, "done");
  assert.equal(s.files, undefined, "no file list that reads like it was saved");
});

test("after a plugin reload (no follower) a job the engine finished is exported, never done: the copy is not known", { timeout: 10000 }, async () => {
  const h = host();
  Object.assign(h.job, { status: "done", progress: 1 });
  const s = (await h.call("montclip_export", { job: "x_job1" })).result;
  assert.notEqual(s.status, "done");
  assert.equal(s.status, "exported");
  assert.equal(s.copied, null);
  assert.equal(s.engineStatus, "done");
  assert.match(s.hint, /exports\//);
  assert.match(s.hint, /not known/);
  // still running and failed jobs read as before
  Object.assign(h.job, { status: "pending", progress: 0.2 });
  assert.equal((await h.call("montclip_export", { job: "x_job1" })).result.status, "running");
});

test("an in-memory export follower cannot be queried from another task", async t => {
  const h=host(); t.after(()=>{h.job.status="cancelled";});
  await h.call("montclip_export", {});
  const denied=await h.call("montclip_export", {job:"x_job1"}, "task-2");
  assert.equal(denied.ok,false); assert.equal(denied.errorCode,"EXPORT_TASK_MISMATCH");
});

// MontClip#383 (PG, 2026-12-03): the engine's export is also called montclip_export now, reached through call_tool, and
// only that one cuts a part of the timeline or a quick sample. Called directly with start / end / preview, the plugin's
// own export used to ignore them: a folder dialog, then the whole edit. It refuses before anything happens and names
// the other path.
test("the plugin's own montclip_export refuses start / end / preview and names call_tool: no dialog, no export", async () => {
  for (const args of [{ start: 60, end: 70, preview: true }, { preview: true }, { start: 0, end: 5 }, { end: 5, folder: "default" }, { start: 0 }, { start: null }, { end: null }, { preview: null }]) {
    const h = host();
    const r = await h.call("montclip_export", args);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.errorCode, "EXPORT_PART_VIA_CALL_TOOL");
    assert.ok(r.message.includes('call_tool({name:"montclip_export", args:{start, end, preview:true}})'), r.message);
    assert.match(r.message, /Nothing was started and no dialog was shown/);
    assert.equal(h.picked(), 0, "the folder dialog was not shown");
    assert.equal(methods(h, "montclip/export-start").length, 0, "no export was started");
    assert.equal(h.cards.length, 0, "no card was drawn");
  }
  // {job} and {cancel} are answered as before even with such a parameter beside them, and a plain call still exports
  const h = host();
  h.job.status = "running";
  const started = await h.call("montclip_export", {});
  assert.equal(started.result.job, "x_job1", JSON.stringify(started));
  assert.equal(h.picked(), 1);
  assert.equal(methods(h, "montclip/export-start").length, 1);
  assert.equal((await h.call("montclip_export", { job: "x_job1", preview: true })).result.job, "x_job1");
  h.job.status = "cancelled";
});

test("the descriptions say which montclip_export and montclip_status they are (MontClip#383)", () => {
  const g = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "ghost.json"), "utf8"));
  const d = (name) => g.tools.find((x) => x.name === name).description;
  assert.match(d("montclip_export"), /^插件自己的导出，直接调/);
  assert.ok(d("montclip_export").includes('call_tool({name:"montclip_export", args:{start, end, preview:true}})'));
  assert.match(d("montclip_export"), /不接受 start \/ end \/ preview/);
  assert.match(d("montclip_status"), /插件自己的状态工具，直接调/);
  assert.ok(d("montclip_status").includes('call_tool({name:"montclip_status"})'));
  assert.match(d("list_tools"), /经 call_tool 调的是引擎的/);
  assert.match(MAIN, /call_tool\(\{name:"montclip_export"\}\) is the engine/);
});
