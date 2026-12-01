// node test-tools/audition-e2e.cjs <unpacked .cindy package> <talk.wav> <out.json> [<installed pinned ffmpeg folder>]   (Windows x64; Chrome or Edge)
// The editor reads sound windows through the plugin's FFmpeg (/api/audio-window), installed separately as for export:
// pass the folder montclip_install_ffmpeg made (data/ffmpeg/win32-x64); it is copied into the fresh data folder, not changed.
// #109, PG's minimum check: a fresh data folder (no speech download, no models), no network for the plugin, the
// sentence dialog's 〔试听选段〕 and 〔试听到下一句说完〕 on one fixture; then the model missing, the model damaged and the
// voice track unreadable each play the original range; none of them changes the project, undo history, IN/OUT or the
// export range. The worker runs with a preload that refuses (and records) every connection that is not to this computer.
// The browser runs with --mute-audio: nothing is heard on the speakers; the stops are read from the playhead (state.time).
// Temp data and browser profile, removed afterwards.
"use strict";
const { spawn, spawnSync } = require("child_process"), fs = require("fs"), os = require("os"), path = require("path"), crypto = require("crypto");
const [PKG, WAV, OUT, FFDIR] = process.argv.slice(2);
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const data = fs.mkdtempSync(path.join(os.tmpdir(), "mc-audition-"));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mc-audition-edge-"));
const netLog = path.join(data, "..", path.basename(data) + "-net.json");
fs.mkdirSync(path.join(data, "media"));
if (FFDIR) fs.cpSync(FFDIR, path.join(data, "ffmpeg", "win32-x64"), { recursive: true });
fs.copyFileSync(WAV, path.join(data, "media", "talk.wav"));
// captions: B ends at 7.5 s while its sentence is spoken until about 7.9 s (the tail 〔试听选段〕 cuts)
const cap = (id, s, d, x) => ({ id, kind: "text", mediaId: null, track: "V2", start: s, in: 0, duration: d, props: { text: x, caption: true } });
fs.writeFileSync(path.join(data, "project.json"), JSON.stringify({ name: "audition e2e", width: 640, height: 360, fps: 30, revision: 1, panSchema: 1,
  media: [{ id: "m1", name: "talk.wav", kind: "audio", src: "/media/talk.wav", duration: 12.5 }],
  clips: [{ id: "a1", mediaId: "m1", kind: "audio", track: "A1", start: 0, in: 0, duration: 12.5, props: { volume: 1 } },
    cap("ca", 0.1, 2.7, "Hello everyone, welcome back to the stream."), cap("cb", 4.0, 3.5, "Today we will try the new clip editor together,"),
    cap("cc", 10.0, 1.3, "Let us get started.")] }));
const guard = path.join(path.dirname(netLog), path.basename(data) + "-guard.cjs");
fs.writeFileSync(guard, `const net=require("net"),fs=require("fs"),seen=[];const local=(h)=>!h||h==="localhost"||/^127\\./.test(h)||h==="::1"||h==="::ffff:127.0.0.1";
const orig=net.Socket.prototype.connect;net.Socket.prototype.connect=function(...a){const o=typeof a[0]==="object"?a[0]:{port:a[0],host:typeof a[1]==="string"?a[1]:"localhost"};
if(o.path||local(o.host)){return orig.apply(this,a);}seen.push(String(o.host)+":"+o.port);fs.writeFileSync(${JSON.stringify(netLog)},JSON.stringify(seen));process.nextTick(()=>this.destroy(Object.assign(new Error("offline (audition e2e)"),{code:"ENETUNREACH"})));return this;};
fs.writeFileSync(${JSON.stringify(netLog)},"[]");`);
const w = spawn(process.execPath, ["--require", guard, path.join(PKG, "node", "worker.cjs")], { env: { ...process.env, MONTCLIP_CINDY_APP: path.join(PKG, "node", "app"), MONTCLIP_CINDY_DATA: data, MONTCLIP_CINDY_PORT: "0" }, stdio: ["pipe", "pipe", "pipe"] });
let stderr = ""; w.stderr.on("data", (c) => { stderr += c; });
let id = 0; const pend = new Map(); let buf = "";
w.stdout.on("data", (c) => { buf += c; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); pend.get(m.id)?.(m); } });
const rpc = (method, params = {}) => new Promise((r) => { const n = ++id; pend.set(n, r); w.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl); await new Promise((r) => ws.addEventListener("open", r));
  let n = 0; const p = new Map();
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); p.get(m.id)?.(m); });
  return { eval: (expression) => new Promise((r) => { const k = ++n; p.set(k, (m) => r(m.result?.result?.value ?? (m.result?.exceptionDetails ? { error: m.result.exceptionDetails.exception?.description } : undefined))); ws.send(JSON.stringify({ id: k, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } })); }), close: () => ws.close() };
}
(async () => {
  const out = { package: PKG, data: "<temp>" };
  const before0 = { asr: fs.existsSync(path.join(data, "asr")), models: fs.existsSync(path.join(data, "asr-models")) };
  const s = (await rpc("montclip/start")).result;
  out.fresh = { beforeStart: before0, ffmpeg: s.ffmpeg ?? null, asrAfterStart: fs.readdirSync(path.join(data, "asr")).sort(), asrModels: fs.existsSync(path.join(data, "asr-models")) ? fs.readdirSync(path.join(data, "asr-models")) : [] };
  const model = path.join(data, "asr", "silero-audition-v5.1.2.onnx"), shipped = path.join(PKG, "node", "audition", "silero-audition-v5.1.2.onnx");
  const nat = path.join(data, "asr", "engine", "node_modules", "sherpa-onnx-win-x64");
  out.hashes = { packageModel: sha(shipped), installedModel: sha(model), installedNative: Object.fromEntries(fs.readdirSync(nat).filter((n) => /\.(dll|node)$/.test(n)).map((n) => [n, sha(path.join(nat, n))])),
    license: sha(path.join(PKG, "node", "app", "licenses", "asr", "silero-audition-v5.1.2-MIT.txt")), notices: sha(path.join(PKG, "node", "audition", "licenses", "onnxruntime-1.28.2-ThirdPartyNotices.txt")) };
  out.asrStatus = (await rpc("montclip/asr-status")).result;
  await rpc("montclip/bind", { session: "audition-e2e" });
  const ticket = (await rpc("montclip/editor-ticket", { session: "audition-e2e" })).result.ticket;
  const port = 9500 + Math.floor(Math.random() * 400);
  const b = spawn(require(path.join(PKG, "node", "app", "server", "export-jobs.js")).findBrowser(), ["--headless=new", "--no-first-run", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", `--user-data-dir=${prof}`, `--remote-debugging-port=${port}`, "--window-size=1300,900", s.url + "&ticket=" + ticket], { stdio: "ignore" });
  try {
    await sleep(6000);
    const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page" && t.url.includes("host=cindy"));
    const ed = await cdp(tab.webSocketDebuggerUrl);
    await ed.eval(`(async()=>{const until=Date.now()+15000;while(!state.connected&&Date.now()<until)await new Promise(r=>setTimeout(r,50));})()`);
    await ed.eval(`project.inPoint=0.1;project.outPoint=11.5;scheduleSave();flushSave()`); await sleep(400);
    out.loadedMedia = await ed.eval(`project.clips.map(c=>c.id).join(",")`);
    const snap = `JSON.stringify({project:projectJSON(),inOut:[project.inPoint,project.outPoint],exportRange:exportRange(),timeline:projDur(),undo:runtime.undo.length,redo:runtime.redo.length})`;
    const open = async () => { await ed.eval(`document.querySelector("dialog.sentence-dialog[open]")?.close();showSentenceSelection();true`); await sleep(500);
      await ed.eval(`document.querySelectorAll("dialog.sentence-dialog[open] [data-sentences] input")[0].click();true`); await sleep(200); };
    const listen = async (button) => {
      // the playhead is left where the last audition stopped, and the extended one reads its sound before it moves the
      // playhead: start from 0 and count only what is played, or the previous stop is read as this one
      await ed.eval(`setTime(0);true`); await sleep(150);
      await ed.eval(`document.querySelector("dialog.sentence-dialog[open] [data-${button}]").click();true`);
      let far = 0, startedAt = Date.now(), started = null;
      for (let k = 0; k < 120; k++) { await sleep(100); const [t, p] = await ed.eval(`[state.time, state.playing]`); if (p && started === null) started = Date.now() - startedAt; if (started !== null) far = Math.max(far, t); if (k > 20 && !p && started !== null) break; }
      await ed.eval(`document.querySelector("dialog.sentence-dialog[open] [data-stop]").click();true`); await sleep(200);
      return Math.round(far * 1000) / 1000;
    };
    const tail = async () => ed.eval(`(async()=>{const m=await renderAudioMix(5.3,8.3,{raw:true,strict:true});const l=m.getChannelData(0),r=m.getChannelData(1);const pcm=new Float32Array(Math.floor(l.length/3));for(let i=0;i<pcm.length;i++){let s=0;for(let j=0;j<3;j++)s+=l[i*3+j]+r[i*3+j];pcm[i]=s/6;}const res=await fetch("/api/sentence-tail",{method:"POST",body:pcm});return [res.status, await res.json()];})()`);
    await open();
    const before = await ed.eval(snap);
    out.stops = { preview: await listen("preview"), next1: await listen("next"), next2: await listen("next") };
    out.sentenceTail = await tail();
    // the model missing, then damaged: the engine answers 503, the dialog plays the original range
    fs.renameSync(model, model + ".away");
    out.missing = { tail: await tail(), stop: await listen("next") };
    fs.renameSync(model + ".away", model);
    fs.writeFileSync(model, Buffer.alloc(fs.statSync(shipped).size, 7));
    out.damaged = { tail: await tail(), stop: await listen("next") };
    fs.copyFileSync(shipped, model);
    out.restored = { stop: await listen("next") };
    // the voice track cannot be read: offline, then a decode failure
    await ed.eval(`mediaOffline.add("m1");true`);
    out.trackOffline = { stop: await listen("next") };
    await ed.eval(`mediaOffline.clear();window.__real=exportAudioSource;exportAudioSource=(m,c,...r)=>c.id==="a1"?Promise.reject(Error("synthetic decode failure")):window.__real(m,c,...r);true`);
    out.trackUnreadable = { stop: await listen("next") };
    await ed.eval(`exportAudioSource=window.__real;true`);
    const after = await ed.eval(snap);
    out.unchanged = before === after;
    out.before = JSON.parse(before); delete out.before.project; out.after = JSON.parse(after); delete out.after.project;
    await ed.eval(`document.querySelector("dialog.sentence-dialog[open]")?.close();true`);
    // the DLLs the worker process actually loaded (path and hash)
    const mods = spawnSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${w.pid}).Modules | ? { $_.FileName -match 'onnx|sherpa' } | % { $_.FileName }`], { encoding: "utf8" }).stdout.split(/\r?\n/).filter(Boolean);
    out.loadedModules = mods.map((m) => ({ file: path.relative(data, m), sha256: sha(m) }));
    ed.close();
  } finally {
    b.kill(); w.kill();
    out.network = JSON.parse(fs.readFileSync(netLog, "utf8"));
    out.workerLog = stderr.split(/\n/).filter((l) => /audition|engine-started/.test(l)).map((l) => l.replace(/"origin":"[^"]*"/, '"origin":"<local>"'));
    await sleep(1500);
    for (const p of [data, prof]) fs.rmSync(p, { recursive: true, force: true });
    for (const p of [netLog, guard]) fs.rmSync(p, { force: true });
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 2));
  }
})().catch((e) => { console.error(e); w.kill(); process.exit(1); });
