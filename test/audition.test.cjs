"use strict";
// #109: 〔试听到下一句说完〕 offline on Windows x64 — the package carries the pinned speech engine packages and the Silero
// v5.1.2 model; build.cjs refuses any byte that differs from node/audition-pins.json; the worker installs them into
// data/asr through asr-install.cjs, only what is missing.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), crypto = require("node:crypto");
const { prepareAudition, fetchPinned } = require("../tools/audition-build.cjs");
const { auditionRuntime, installAudition } = require("../node/audition.cjs");
const ROOT = path.resolve(__dirname, "..");
const BUNDLE = path.join(ROOT, "dist", "montclip", "node", "audition");
const pins = require("../node/audition-pins.json"), asrRuntime = require("../node/asr-runtime.json");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test("the pins are the speech download's npm packages and the engine's model, Windows x64 only", () => {
  assert.equal(pins.platform, "win32-x64");
  for (const p of pins.npm) {
    const it = asrRuntime.items.find((i) => i.name === p.name);
    assert.ok(it, p.name);
    assert.equal(it.sha256, p.sha256); assert.equal(it.bytes, p.bytes);
  }
  const engine = JSON.parse(fs.readFileSync(path.join(ROOT, "engine", "desktop", "asr-manifest.json"), "utf8")).engine.auditionVad;
  assert.deepEqual([engine.file, engine.size, engine.sha256], [pins.model.name, pins.model.bytes, pins.model.sha256]);
  assert.equal(sha(path.join(ROOT, "engine", pins.model.licenseFile)), pins.model.licenseSha256);
  assert.equal(Object.keys(pins.npm.find((p) => p.name.includes("win-x64")).native).length, 5, "five native files pinned");
});

test("a download that differs from its pin stops the build and is not kept", async () => {
  const cache = tmp("audition-cache-"), out = tmp("audition-out-");
  try {
    const get = async (url, to) => fs.writeFileSync(to, "not the pinned bytes");
    await assert.rejects(prepareAudition({ root: ROOT, out, cache, get }), (e) => e.code === "AUDITION_PIN_MISMATCH" && /bytes, pinned/.test(e.message));
    assert.deepEqual(fs.readdirSync(cache), [], "nothing unchecked stays in the cache");
    assert.deepEqual(fs.readdirSync(out), [], "nothing is shipped");
  } finally { fs.rmSync(cache, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); }
});

test("a failed download is tried again; a wrong download is not", async () => {
  const cache = tmp("audition-retry-"), pin = pins.model;
  try {
    let calls = 0;
    const flaky = async (url, to) => { if (++calls === 1) throw new Error(url + ": HTTP 618"); fs.writeFileSync(to, "not the pinned bytes"); };
    await assert.rejects(fetchPinned(pin, cache, flaky), (e) => e.code === "AUDITION_PIN_MISMATCH");
    assert.equal(calls, 2, "one retry after the failed download, none after the wrong bytes");
    calls = 0;
    const down = async () => { calls++; throw new Error("HTTP 503"); };
    await assert.rejects(fetchPinned(pin, cache, down), /HTTP 503/);
    assert.equal(calls, 3, "three attempts, then the build stops");
    assert.deepEqual(fs.readdirSync(cache), []);
  } finally { fs.rmSync(cache, { recursive: true, force: true }); }
});

test("the built package carries exactly the pinned bytes and the full ONNX Runtime notices", (t) => {
  if (!fs.existsSync(BUNDLE)) return t.skip("build.cjs has not run");
  const want = [...pins.npm, pins.model, { name: pins.ortBuild.notices.shipAs, ...pins.ortBuild.notices }];
  for (const p of want) {
    const f = path.join(BUNDLE, p.name);
    assert.equal(fs.statSync(f).size, p.bytes, p.name);
    assert.equal(sha(f), p.sha256, p.name);
  }
  assert.deepEqual(fs.readdirSync(BUNDLE).sort(), [...want.map((p) => p.name), "NOTICE.md", "audition-pins.json"].sort());
  const notice = fs.readFileSync(path.join(BUNDLE, "NOTICE.md"), "utf8");
  assert.match(notice, /csukuangfj/); assert.match(notice, /not show the build is safe/); assert.doesNotMatch(notice, /signed by Microsoft|issued by Microsoft\b(?! this)/i);
  assert.match(notice, /eigen-mirror\/eigen\/tree\/1d8b82b0740839c0de7f1242a3585e3390ff5f33/);
});

test("the worker installs only on win32-x64, through installAsr, with the speech download's own pins", () => {
  const data = tmp("audition-data-");
  try {
    assert.deepEqual(installAudition({ dir: path.join(data, "none"), data, platform: "win32-x64", asrRuntime }), { skipped: "not in this package" });
    const dir = path.join(data, "bundle"); fs.mkdirSync(dir);
    fs.copyFileSync(path.join(ROOT, "node", "audition-pins.json"), path.join(dir, "audition-pins.json"));
    let called = null;
    assert.deepEqual(installAudition({ dir, data, platform: "linux-x64", asrRuntime, install: () => { called = 1; } }), { skipped: "only win32-x64" });
    assert.equal(called, null);
    installAudition({ dir, data, platform: "win32-x64", asrRuntime, install: (a) => { called = a; return { installed: [] }; } });
    assert.deepEqual(called.runtime.items.map((i) => i.into), ["asr/engine/node_modules/sherpa-onnx-node", "asr/engine/node_modules/sherpa-onnx-win-x64", "asr/silero-audition-v5.1.2.onnx"]);
    assert.equal(called.runtime.release, asrRuntime.release, "the same marker as the speech download");
    assert.equal(called.files["silero-audition-v5.1.2.onnx"], path.join(dir, "silero-audition-v5.1.2.onnx"));
    assert.throws(() => auditionRuntime({ ...pins, npm: [{ ...pins.npm[0], sha256: "0".repeat(64) }] }, asrRuntime), /differs from asr-runtime.json/);
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
});

test("from the built package: installs once, repairs a damaged model, refuses a damaged package file", (t) => {
  if (!fs.existsSync(BUNDLE)) return t.skip("build.cjs has not run");
  const data = tmp("audition-real-");
  try {
    const run = (dir = BUNDLE) => installAudition({ dir, data, platform: "win32-x64", asrRuntime });
    assert.deepEqual(run().installed, ["sherpa-onnx-node-2.0.1.tgz", "sherpa-onnx-win-x64-2.0.1.tgz", "silero-audition-v5.1.2.onnx"]);
    const model = path.join(data, "asr", "silero-audition-v5.1.2.onnx");
    assert.equal(sha(model), pins.model.sha256);
    const nativeFile = path.join(data, "asr", "engine", "node_modules", "sherpa-onnx-win-x64", "onnxruntime.dll");
    assert.equal(sha(nativeFile), pins.npm[1].native["onnxruntime.dll"].sha256);
    assert.deepEqual(run().installed, [], "nothing again when all is in place");
    fs.writeFileSync(model, "damaged");
    assert.deepEqual(run().installed, ["silero-audition-v5.1.2.onnx"], "a damaged model is put back from the package");
    assert.equal(sha(model), pins.model.sha256);
    // a package whose model was altered: refused before anything is put in place
    const bad = path.join(data, "bad-bundle"); fs.cpSync(BUNDLE, bad, { recursive: true });
    fs.appendFileSync(path.join(bad, "silero-audition-v5.1.2.onnx"), "x");
    fs.rmSync(model);
    assert.throws(() => run(bad), (e) => e.code === "SIZE_MISMATCH");
    assert.equal(fs.existsSync(model), false, "nothing put in place");
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
});
