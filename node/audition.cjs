"use strict";
/* 〔试听到下一句说完〕 with no network (MontClip-Cindy#109). The engine's /api/sentence-tail reads the Silero v5.1.2
   model and sherpa-onnx from data/asr (MONTCLIP_ASR_DIR). The package carries both in node/audition/ (build.cjs, checked
   against audition-pins.json); on Windows x64 this puts what is missing in place through asr-install.cjs — the same
   size and SHA-256 checks, staging and markers as the speech download, so the two never disagree about a file. It
   never replaces a file that is already right and never downloads. When it cannot, the engine answers 503 and the
   dialog plays the original range (〔试听选段〕), as before.

     auditionRuntime(pins, asrRuntime) → a runtime for installAsr: the two npm items exactly as asr-runtime.json pins
       them, plus the model (into asr/silero-audition-v5.1.2.onnx)
     installAudition({ dir, data, platform, asrRuntime, install }) → { installed: [name…] } | { skipped: why } */
const fs = require("node:fs");
const path = require("node:path");
const { installAsr } = require("./asr-install.cjs");

function auditionRuntime(pins, asrRuntime) {
  const items = pins.npm.map((p) => {
    const it = asrRuntime.items.find((i) => i.name === p.name);
    if (!it || it.sha256 !== p.sha256 || it.bytes !== p.bytes || !it.platforms.includes(pins.platform))
      throw Object.assign(new Error(p.name + " differs from asr-runtime.json"), { code: "AUDITION_PIN_MISMATCH" });
    return { ...it, platforms: [pins.platform] };
  });
  const m = pins.model;
  items.push({ name: m.name, kind: "file", into: m.into, platforms: [pins.platform], bytes: m.bytes, sha256: m.sha256, license: "MIT" });
  return { release: asrRuntime.release, items };
}

function installAudition({ dir, data, platform, asrRuntime, install = installAsr }) {
  const pinsFile = path.join(dir, "audition-pins.json");
  if (!fs.existsSync(pinsFile)) return { skipped: "not in this package" };
  const pins = JSON.parse(fs.readFileSync(pinsFile, "utf8"));
  if (platform !== pins.platform) return { skipped: "only " + pins.platform };
  const runtime = auditionRuntime(pins, asrRuntime);
  const files = Object.fromEntries(runtime.items.map((i) => [i.name, path.join(dir, i.name)]));
  return install({ runtime, platform, data, files, tmpDir: data });
}

module.exports = { auditionRuntime, installAudition };
