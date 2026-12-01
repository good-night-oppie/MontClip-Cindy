"use strict";
/* Pack time only (MontClip-Cindy#109): fetch the files node/audition-pins.json names, check each one, and put them in
   dist/montclip/node/audition/. Any size, SHA-256, npm integrity or native-file mismatch stops the build: nothing is
   shipped that was not checked here. Downloads are kept in a cache folder (checked again on every build); the
   package itself never fetches anything.

     prepareAudition({ root, out, cache, get, tar }) → { files: [{name, bytes, sha256}] } */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const https = require("node:https");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { tarPath } = require("../node/asr-install.cjs");

const digest = (file, algo, enc = "hex") => crypto.createHash(algo).update(fs.readFileSync(file)).digest(enc);
const fail = (msg) => { throw Object.assign(new Error("audition bundle: " + msg), { code: "AUDITION_PIN_MISMATCH" }); };

/** https GET to a file, following up to five https redirects (GitHub release assets redirect once) */
function download(url, to, hops = 0) {
  return new Promise((resolve, reject) => {
    if (!/^https:\/\//.test(url) || hops > 5) return reject(new Error("refused download " + url));
    https.get(url, { headers: { "user-agent": "montclip-cindy-build" } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume(); return resolve(download(new URL(res.headers.location, url).href, to, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(url + ": HTTP " + res.statusCode)); }
      saveResponse(res, to).then(resolve, reject);
    }).on("error", reject);
  });
}

/** a response body into a file; settles only once the file is closed, also when the body fails half way, so a retry
 *  never meets a still-open partial file (depending on the Windows file system it cannot be deleted or recreated) and
 *  no old stream writes into the new one */
async function saveResponse(body, to) {
  const out = fs.createWriteStream(to);
  const closed = () => out.closed ? Promise.resolve() : new Promise((r) => out.once("close", r));
  try { await pipeline(body, out); }
  catch (e) { out.destroy(); await closed(); throw e; }
  await closed();
}

function check(file, pin) {
  const bytes = fs.statSync(file).size;
  if (bytes !== pin.bytes) fail(`${pin.name || path.basename(file)}: ${bytes} bytes, pinned ${pin.bytes}`);
  const sha = digest(file, "sha256");
  if (sha !== pin.sha256) fail(`${pin.name || path.basename(file)}: SHA-256 ${sha}, pinned ${pin.sha256}`);
  if (pin.integrity) {
    const [algo, want] = pin.integrity.split(/-(.*)/s);
    const got = digest(file, algo, "base64");
    if (got !== want) fail(`${pin.name}: npm integrity ${algo}-${got}, pinned ${pin.integrity}`);
  }
}

/** the cached copy when it still matches its pin, otherwise a fresh download, checked before it is kept */
async function fetchPinned(pin, cache, get) {
  const file = path.join(cache, pin.name);
  if (fs.existsSync(file)) {
    try { check(file, pin); return file; } catch { fs.rmSync(file, { force: true }); }
  }
  const part = file + ".part";
  // a failed download (network, or a GitHub release-asset host answering e.g. HTTP 618) is tried again, up to three
  // times; bytes that arrive but differ from the pin are never retried — they stop the build at once
  for (let attempt = 1; ; attempt++) {
    fs.rmSync(part, { force: true });
    try { await get(pin.url, part); break; }
    catch (e) { if (attempt >= 3) throw e; await new Promise((r) => setTimeout(r, attempt * 2000)); }
  }
  try { check(part, pin); } catch (e) { fs.rmSync(part, { force: true }); throw e; }
  fs.renameSync(part, file);
  return file;
}

function untar(tar, args) {
  const r = spawnSync(tar, args, { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) fail("tar " + args[0] + " failed: " + String(r.stderr || r.error || "").slice(0, 300));
}

async function prepareAudition({ root, out, cache, get = download, tar = tarPath() }) {
  const pins = JSON.parse(fs.readFileSync(path.join(root, "node", "audition-pins.json"), "utf8"));
  const runtime = JSON.parse(fs.readFileSync(path.join(root, "node", "asr-runtime.json"), "utf8"));
  const engine = JSON.parse(fs.readFileSync(path.join(root, "engine", "desktop", "asr-manifest.json"), "utf8")).engine.auditionVad;
  // one source of truth each: the npm packages are the speech download's own (asr-runtime.json), the model is the engine's
  for (const p of pins.npm) {
    const r = runtime.items.find((i) => i.name === p.name);
    if (!r || r.sha256 !== p.sha256 || r.bytes !== p.bytes || !r.platforms.includes(pins.platform)) fail(p.name + " differs from node/asr-runtime.json");
  }
  if (!engine || engine.file !== pins.model.name || engine.sha256 !== pins.model.sha256 || engine.size !== pins.model.bytes) fail("the model differs from the engine's engine.auditionVad");
  const license = path.join(root, "engine", pins.model.licenseFile);
  if (!fs.existsSync(license) || digest(license, "sha256") !== pins.model.licenseSha256) fail(pins.model.licenseFile + " is missing or differs");

  fs.mkdirSync(cache, { recursive: true });
  const got = {};
  // the licence and notice texts of what is built into the native files (#109, QQ 7295690663), each at a pinned commit
  for (const pin of [...pins.npm, pins.model, pins.ortBuild, ...pins.texts]) got[pin.name] = await fetchPinned(pin, cache, get);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "montclip-audition-"));
  try {
    // every native file in the npm packages, by name, size and SHA-256 — and no other native file
    for (const p of pins.npm) {
      const dir = path.join(work, p.name);
      fs.mkdirSync(dir);
      untar(tar, ["-xzf", got[p.name], "-C", dir]);
      const found = fs.readdirSync(path.join(dir, "package")).filter((n) => /\.(dll|node|so|dylib|exe)$/i.test(n)).sort();
      const want = Object.keys(p.native).sort();
      if (JSON.stringify(found) !== JSON.stringify(want)) fail(`${p.name}: native files ${found.join(", ") || "none"}, pinned ${want.join(", ") || "none"}`);
      for (const [n, pin] of Object.entries(p.native)) check(path.join(dir, "package", n), { name: n, ...pin });
    }
    // ONNX Runtime: the npm package's DLLs are that build's own bytes; its LICENSE and third-party notices ship as the
    // archive's own files
    const ort = path.join(work, "ort");
    fs.mkdirSync(ort);
    const prefix = pins.ortBuild.notices.path.split("/")[0];
    untar(tar, ["-xjf", got[pins.ortBuild.name], "-C", ort, pins.ortBuild.notices.path, pins.ortBuild.license.path, ...Object.keys(pins.ortBuild.same).map((f) => prefix + "/" + f)]);
    const win = pins.npm.find((p) => Object.keys(p.native).length);
    for (const [inBuild, inNpm] of Object.entries(pins.ortBuild.same)) {
      if (digest(path.join(ort, prefix, inBuild), "sha256") !== win.native[inNpm].sha256) fail(inNpm + " is not the pinned ONNX Runtime build's " + inBuild);
    }
    const notices = path.join(ort, pins.ortBuild.notices.path);
    check(notices, { name: "ThirdPartyNotices.txt", ...pins.ortBuild.notices });
    const ortLicense = path.join(ort, pins.ortBuild.license.path);
    check(ortLicense, { name: "ONNX Runtime LICENSE", ...pins.ortBuild.license });

    fs.mkdirSync(path.join(out, "licenses"), { recursive: true });
    const files = [];
    const put = (from, name) => { fs.copyFileSync(from, path.join(out, name)); files.push({ name, bytes: fs.statSync(from).size, sha256: digest(from, "sha256") }); };
    for (const p of pins.npm) put(got[p.name], p.name);
    put(got[pins.model.name], pins.model.name);
    put(notices, pins.ortBuild.notices.shipAs);
    put(ortLicense, pins.ortBuild.license.shipAs);
    for (const t of pins.texts) put(got[t.name], t.shipAs);
    fs.copyFileSync(path.join(root, "node", "audition-pins.json"), path.join(out, "audition-pins.json"));
    fs.copyFileSync(path.join(root, "node", "audition-NOTICE.md"), path.join(out, "NOTICE.md"));
    return { files };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

module.exports = { prepareAudition, check, fetchPinned, download, saveResponse };
