# 〔试听到下一句说完〕: the files in this folder (Windows x64 only)

MontClip-Cindy#109. The package carries these files so that 〔试听到下一句说完〕 works with no network. On Windows x64
the plugin copies them, once, into its data folder `asr/` (the same place and the same checks as the speech
download). Nothing here is downloaded at run time. On other systems they are not used.

| File | Bytes | SHA-256 | From | Licence |
|---|---|---|---|---|
| `sherpa-onnx-node-2.0.1.tgz` | 12709 | `06ef8dfb9ea0f3cc77c1866620cbe05bf11b7dd70a973a454b77ce4a66cbcee1` | registry.npmjs.org, npm integrity `sha512-1PSACfQg…6efXg==` | Apache-2.0 |
| `sherpa-onnx-win-x64-2.0.1.tgz` | 8779375 | `217cec234c6026dbfd2b9c06523507180796fe4227c7cc9d11cfe218260a2519` | registry.npmjs.org, npm integrity `sha512-7vwdAw9P…u7hBEw==` | Apache-2.0; contains ONNX Runtime (MIT) |
| `silero-audition-v5.1.2.onnx` | 2327524 | `2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f` | github.com/snakers4/silero-vad, commit `6478567951ae5c9979ad7b234185b5515f4be7a1`, `src/silero_vad/data/silero_vad.onnx` | MIT |
| `onnxruntime-1.28.2-ThirdPartyNotices.txt` | 331175 | `fb0af774b4d7cffc5b9d046f2aaeade2f37df2f80abf8033c95dfffcc77a8866` | `ThirdPartyNotices.txt` in the ONNX Runtime build below | the notices themselves |

Native files inside `sherpa-onnx-win-x64-2.0.1.tgz`, each checked when the package is made:
`onnxruntime.dll` `7f66f939…8a25`, `onnxruntime_providers_shared.dll` `551d0e1f…7b4d`, `sherpa-onnx-c-api.dll`
`97dab91a…15cb`, `sherpa-onnx-cxx-api.dll` `869d7c22…402b`, `sherpa-onnx.node` `62fdf07d…1f7` (full values in
`audition-pins.json`).

**ONNX Runtime.** `onnxruntime.dll` and `onnxruntime_providers_shared.dll` are byte for byte those in
`onnxruntime-win-x64-MT-Release-1.28.2.tar.bz2` (SHA-256 `cd7f757f…b02e`), which **csukuangfj** built and published
at github.com/csukuangfj/onnxruntime-libs, release v1.28.2, from csukuangfj/onnxruntime commit
`33ca9628233dc8f002435e868d4c2e9f82766ca1` ("ORT 1.28.2 Cherry Pick"). It is the build sherpa-onnx v2.0.1 pins. The
DLLs carry no Authenticode signature, and nothing shows Microsoft issued this build. The hashes show these are the
same bytes as that build; they do not show the build is safe.

## Licence texts

- sherpa-onnx (Apache-2.0): `app/licenses/asr/sherpa-onnx-Apache-2.0.txt`
- ONNX Runtime (MIT, Copyright (c) Microsoft Corporation): `app/licenses/asr/onnxruntime-MIT.txt`, and its third-party
  notices in full: `onnxruntime-1.28.2-ThirdPartyNotices.txt` (this folder)
- Silero VAD v5.1.2 (MIT, Copyright (c) 2020-present Silero Team): `app/licenses/asr/silero-audition-v5.1.2-MIT.txt`

## What is built into the native files

sherpa-onnx v2.0.1 (tag `af2d8d81dbfa61c4cea4c568da78f3982edca005`, Apache-2.0) links these in, as its CMake files
pin them:

| Component | Version | Licence |
|---|---|---|
| kaldi-native-fbank | v1.22.4 | Apache-2.0 |
| kaldi-decoder (with kaldifst) | v0.3.0 | Apache-2.0 |
| OpenFst (csukuangfj/openfst) | v1.8.5-2026-07-09 | Apache-2.0 |
| simple-sentencepiece | v0.7 | Apache-2.0 |
| utf8proc | v2.12.0 | MIT-style, with the Unicode data licence |
| nlohmann/json | v3.12.0 | MIT |
| hclust-cpp (fastcluster) | 2026-02-25 | BSD-2-Clause |

ONNX Runtime at `33ca9628` (`cmake/deps.txt`) builds in, among others: abseil-cpp 20250814.0 (Apache-2.0), protobuf
v21.12 (BSD-3-Clause), onnx v1.22.0 (Apache-2.0), flatbuffers v23.5.26 (Apache-2.0), re2 2024-07-02 (BSD-3-Clause),
Eigen (MPL-2.0), date v3.0.1 (MIT), SafeInt 3.0.28 (MIT), Microsoft GSL v4.2.1 (MIT), Microsoft WIL v1.0.250325.1
(MIT), nlohmann/json v3.11.3 (MIT), Boost.MP11 1.82.0 (BSL-1.0), cpuinfo (BSD-2-Clause). Their notices are in
`onnxruntime-1.28.2-ThirdPartyNotices.txt`.

**Eigen source (MPL-2.0 §3.2).** Eigen's source code is available at
https://github.com/eigen-mirror/eigen/tree/1d8b82b0740839c0de7f1242a3585e3390ff5f33 (the commit ONNX Runtime pins)
and at https://gitlab.com/libeigen/eigen. MontClip does not change it.

espeak-ng (GPL-3.0) is not in these files: sherpa-onnx dropped it in 2.0. The only mention left is a deprecation
warning string.
