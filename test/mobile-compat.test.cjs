"use strict";
/* Offline compatibility matrix checks (#125, PG 7693841589, Deja 7693885928).
   Simulates (1) an older Cindy host (0.1.122) where mobile capabilities/channels are unavailable, and
   (2) official marketplace minCindyVersion selection rules (plugin-manifest.md L79-82).
   Simulation only — not a substitute for real old-host installation or marketplace E2E verification. */
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const ROOT = path.resolve(__dirname, "..");
const MAIN = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
const draftManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "ghost.json"), "utf8"));

function cmpSemver(a, b) {
  const pa = String(a).split("-")[0].split(".").map(Number);
  const pb = String(b).split("-")[0].split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}
function selectMarketplaceRelease(releases, clientVersion) {
  return releases
    .filter((r) => cmpSemver(clientVersion, r.minCindyVersion) >= 0)
    .sort((a, b) => cmpSemver(b.version, a.version))[0] || null;
}

test("simulated old host (0.1.122, no mobile channel): main.js loads cleanly, desktop works, zero media deposits", async () => {
  const sent = [], channels = new Map();
  let toolHandler = null;
  const cindy = {
    onHostMessage(fn) { toolHandler = fn; },
    send: async (m) => { sent.push(m); return { ok: true }; },
    node: { async request(r) {
      if (r.method === "montclip/start") return { ok: true, result: { url: "http://127.0.0.1:51234", port: 51234, ffmpeg: true, dataDir: "C:\\data" } };
      if (r.method === "montclip/bind") return { ok: true, result: { project: "p_1", name: "Demo", revision: 1, clips: 1 } };
      if (r.method === "montclip/ffmpeg-spec") return { ok: true, result: { state: "downloaded", supported: true } };
      return { ok: true, result: {} };
    } },
  };
  // Old host throws on unknown mobile channel, but supports desktop 'montclip' channel
  class OldHostBC {
    constructor(name) {
      if (name === "montclip-mobile") throw new Error("PLUGIN_CHANNEL_UNAVAILABLE");
      this.name = name; this.out = []; channels.set(name, this);
    }
    postMessage(m) { this.out.push(m); }
  }
  vm.runInNewContext(MAIN, {
    cindy, BroadcastChannel: OldHostBC, console: { warn() {}, log() {}, error() {} },
    setTimeout: (fn, ms, ...a) => setTimeout(fn, Math.min(ms, 2), ...a), clearTimeout, setInterval, clearInterval,
    Date, Promise, JSON, Math, URL, Object, Map, Number, String,
  });
  assert.ok(channels.has("montclip"), "desktop channel registers normally");
  assert.equal(channels.has("montclip-mobile"), false, "mobile channel is not registered when unsupported");
  assert.equal(typeof toolHandler, "function", "desktop tool handler is registered");
  // Desktop editor request still works on desktop channel
  const desk = channels.get("montclip");
  await desk.onmessage({ data: { reqId: "desk-1", type: "editor" } });
  assert.equal(desk.out.length, 1);
  assert.match(String(desk.out[0].url || ""), /^http:\/\/127\.0\.0\.1:51234/);
  assert.equal(sent.filter((m) => m.kind === "deposit_media").length, 0, "zero media deposits on old host");
});

test("offline manifest selection matrix: PR A keeps 0.1.122 manifest untouched; 0.1.180 single package does not deliver desktop fixes to 0.1.122 clients", () => {
  assert.equal(draftManifest.minCindyVersion, "0.1.122", "PR A keeps desktop 0.1.122 baseline untouched");
  assert.equal("mobile" in draftManifest, false, "PR A declares no mobile entry in ghost.json");
  assert.equal("cindy" in draftManifest, false, "PR A declares no cindy.media permission in ghost.json");
  // Single-package scenario: only 0.5.5 (0.1.122) and planned PR B 0.6.0 (0.1.180)
  const singleTrack = [
    { version: "0.5.5", minCindyVersion: "0.1.122", desktopFix: false, mobile: false },
    { version: "0.6.0", minCindyVersion: "0.1.180", desktopFix: true, mobile: true },
  ];
  assert.equal(selectMarketplaceRelease(singleTrack, "0.1.122").version, "0.5.5", "0.1.122 stays on 0.5.5 and misses desktopFix in 0.6.0");
  assert.equal(selectMarketplaceRelease(singleTrack, "0.1.179").version, "0.5.5", "0.1.179 stays on 0.5.5 and misses desktopFix in 0.6.0");
  assert.equal(selectMarketplaceRelease(singleTrack, "0.1.180").version, "0.6.0", "0.1.180 receives 0.6.0");

  // Dual-track scenario (Deja path 3): desktop fix ships on 0.1.122 main as 0.5.6, mobile draft merges it into 0.6.0
  const dualTrack = [
    { version: "0.5.5", minCindyVersion: "0.1.122", desktopFix: false, mobile: false },
    { version: "0.5.6", minCindyVersion: "0.1.122", desktopFix: true, mobile: false },
    { version: "0.6.0", minCindyVersion: "0.1.180", desktopFix: true, mobile: true },
  ];
  assert.equal(selectMarketplaceRelease(dualTrack, "0.1.122").version, "0.5.6", "0.1.122 receives desktopFix via 0.5.6");
  assert.equal(selectMarketplaceRelease(dualTrack, "0.1.180").version, "0.6.0", "0.1.180 receives same desktopFix + mobile via 0.6.0");
});
