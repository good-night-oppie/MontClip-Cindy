# 〔试听到下一句说完〕: the files in this folder (Windows x64 only)

MontClip-Cindy#109. The package carries these files so that 〔试听到下一句说完〕 works with no network. On Windows x64
the plugin copies them, once, into its data folder `asr/` (the same place and the same checks as the speech
download). Nothing here is downloaded at run time. On other systems they are not used.

| File | Bytes | SHA-256 | From | Licence |
|---|---|---|---|---|
| `sherpa-onnx-node-2.0.1.tgz` | 12709 | `06ef8dfb9ea0f3cc77c1866620cbe05bf11b7dd70a973a454b77ce4a66cbcee1` | registry.npmjs.org, npm integrity `sha512-1PSACfQg…6efXg==` | Apache-2.0 |
| `sherpa-onnx-win-x64-2.0.1.tgz` | 8779375 | `217cec234c6026dbfd2b9c06523507180796fe4227c7cc9d11cfe218260a2519` | registry.npmjs.org, npm integrity `sha512-7vwdAw9P…u7hBEw==` | Apache-2.0; contains ONNX Runtime (MIT) |
| `silero-audition-v5.1.2.onnx` | 2327524 | `2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f` | github.com/snakers4/silero-vad, commit `6478567951ae5c9979ad7b234185b5515f4be7a1`, `src/silero_vad/data/silero_vad.onnx` | MIT |
| `licenses/` | | | the licence and notice texts below, each checked by size and SHA-256 when the package is made (`audition-pins.json`) | |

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
- Silero VAD v5.1.2 (MIT, Copyright (c) 2020-present Silero Team): `app/licenses/asr/silero-audition-v5.1.2-MIT.txt`
- ONNX Runtime, the two files of the build above, as they are in its archive (CRLF):
  - `licenses/onnxruntime-1.28.2-LICENSE.txt` (MIT, Copyright (c) Microsoft Corporation), 1094 bytes, `c250d627…b674`
  - `licenses/onnxruntime-1.28.2-ThirdPartyNotices.txt`, 331175 bytes, `fb0af774…8866`

## What is built into the native files

sherpa-onnx v2.0.1 (tag `af2d8d81dbfa61c4cea4c568da78f3982edca005`, Apache-2.0) links these in, as its CMake files
pin them. Each licence file below is the project's own, taken at the commit that version tag points to; none of these
projects has a NOTICE file there.

| Component | Version (commit) | Licence | File in `licenses/` |
|---|---|---|---|
| kaldi-native-fbank | v1.22.4 (`95032e22`) | Apache-2.0 | `kaldi-native-fbank-1.22.4-LICENSE.txt` |
| kissfft (through kaldi-native-fbank, `KISSFFT_STATIC`) | `febd4cae` | BSD-3-Clause, Copyright (c) 2003-2010 Mark Borgerding | `kissfft-febd4cae-COPYING.txt`, `kissfft-febd4cae-BSD-3-Clause.txt` |
| kaldi-decoder | v0.3.0 (`62fda2d7`) | Apache-2.0 | `kaldi-decoder-0.3.0-LICENSE.txt` |
| kaldifst (through kaldi-decoder) | v1.8.0 (`ab5bdd01`) | Apache-2.0, with the Kaldi "Legal Notices" on copyright | `kaldifst-1.8.0-LICENSE.txt` |
| OpenFst (csukuangfj/openfst) | v1.8.5-2026-07-09 (`f702a631`) | Apache-2.0, Copyright 2005-2026 Google LLC | `openfst-1.8.5-2026-07-09-COPYING.txt`, `openfst-1.8.5-2026-07-09-AUTHORS.txt` |
| simple-sentencepiece | v0.7 (`62dd423d`) | Apache-2.0 | `simple-sentencepiece-0.7-LICENSE.txt` |
| utf8proc | v2.12.0 (`79cdd5ab`) | MIT (current maintainers), MIT (original, Public Software Group e. V.), Unicode data licence | `utf8proc-2.12.0-LICENSE.md` |
| nlohmann/json | v3.12.0 (`55f93686`) | MIT, Copyright (c) 2013-2025 Niels Lohmann | `nlohmann-json-3.12.0-LICENSE.MIT.txt` |
| hclust-cpp (fastcluster) | 2026-02-25 (`db760391`) | BSD-2-Clause, (c) 2011 Daniel Müllner, (c) 2018 Christoph Dalitz | `hclust-cpp-2026-02-25-LICENSE.txt` |

Speaker diarization is compiled into `sherpa-onnx-c-api.dll` (its `SherpaOnnxCreateOfflineSpeakerDiarization` entry
points are there), so hclust-cpp is in it.

`sherpa-onnx.node` is built with node-addon-api 8.x (`scripts/node-addon-api/package.json`: `^8.3.0`), whose C++
header templates are compiled into it: MIT, Copyright (c) 2017 Node.js API collaborators,
`node-addon-api-8-LICENSE.md` (taken at v8.3.0 `398eec6b`; the file is the same in every 8.x release up to v8.9.2).

**Node.js headers in `sherpa-onnx.node`.** napi.h includes `node_api.h`, which includes `js_native_api.h`,
`js_native_api_types.h` and `node_api_types.h`. The last three hold only function declarations, types and constants
(no inline functions, no code-generating macros). `node_api.h`'s `NAPI_MODULE` / `NAPI_MODULE_INIT` macros, used through
node-addon-api's `NODE_API_MODULE`, expand to two functions compiled into the addon (`node_api_module_get_api_version_v1`
and `napi_register_module_v1`), so Node.js's own licence ships as `nodejs-24.22.1-LICENSE.txt` (MIT, Copyright Node.js
contributors; Node.js v24.22.1, commit `ce7aaf1c`, the Node 24 release current when the addon was built with
`node-version: '24'`; these four headers are identical from v24.22.1 to v24.23.0, and the macro is unchanged since v24.0.0).

**Second Eigen, in `sherpa-onnx-c-api.dll` (MPL-2.0 §3.2).** kaldi-decoder compiles `eigen.cc` against Eigen. In this
build the Eigen comes from sherpa-onnx's own `cmake/eigen.cmake` (it is found before kaldi-decoder's): Eigen 5.0.1,
not modified, source at https://gitlab.com/libeigen/eigen/-/tree/5.0.1, archive
https://gitlab.com/libeigen/eigen/-/archive/5.0.1/eigen-5.0.1.tar.gz (SHA-256
`e9c326dc8c05cd1e044c71f30f1b2e34a6161a3b6ecf445d56b53ff1669e3dec`, the hash sherpa-onnx pins).

**Eigen's other licence files.** Eigen is primarily MPL-2.0; some of its files contain third-party code under
BSD-3-Clause, the MINPACK notice or Apache-2.0 (`COPYING.README`). Both Eigens ship these files, each taken at its own
commit and checked by size and SHA-256: `eigen-1d8b82b0-COPYING.BSD.txt`, `eigen-1d8b82b0-COPYING.MINPACK.txt`,
`eigen-1d8b82b0-COPYING.APACHE.txt`, `eigen-1d8b82b0-COPYING.README.txt` (ONNX Runtime's Eigen) and
`eigen-5.0.1-COPYING.BSD.txt`, `eigen-5.0.1-COPYING.MINPACK.txt`, `eigen-5.0.1-COPYING.APACHE.txt`,
`eigen-5.0.1-COPYING.README.txt` (kaldi-decoder's Eigen); the two sets are byte for byte the same. The MPL-2.0 text
itself is the "Eigen" section of `licenses/onnxruntime-1.28.2-ThirdPartyNotices.txt` (its lines 417-800), which applies
to both.

ONNX Runtime at `33ca9628` (`cmake/deps.txt`) builds in, among others: abseil-cpp 20250814.0 (Apache-2.0), protobuf
v21.12 (BSD-3-Clause), onnx v1.22.0 (Apache-2.0), flatbuffers v23.5.26 (Apache-2.0), re2 2024-07-02 (BSD-3-Clause),
Eigen (MPL-2.0), date v3.0.1 (MIT), SafeInt 3.0.28 (MIT), Microsoft GSL v4.2.1 (MIT), Microsoft WIL v1.0.250325.1
(MIT), nlohmann/json v3.11.3 (MIT), Boost.MP11 1.82.0 (BSL-1.0), cpuinfo (BSD-2-Clause). Their notices are in
`licenses/onnxruntime-1.28.2-ThirdPartyNotices.txt`.

**Eigen source (MPL-2.0 §3.2).** ONNX Runtime `33ca9628` takes Eigen at
https://github.com/eigen-mirror/eigen/tree/1d8b82b0740839c0de7f1242a3585e3390ff5f33 and, on every platform
(`cmake/external/eigen.cmake`), applies two patches before building. The Eigen in `onnxruntime.dll` is that source
with these modifications. Both patches ship in `licenses/`
(`eigen-onnxruntime-33ca9628-s390x-build.patch`, `eigen-onnxruntime-33ca9628-s390x-build-werror.patch`) and are
also at:

- https://github.com/csukuangfj/onnxruntime/blob/33ca9628233dc8f002435e868d4c2e9f82766ca1/cmake/patches/eigen/s390x-build.patch
  (17794 bytes, `6d41f450…c849`; changes `Eigen/src/Core/RandomImpl.h` and three `Eigen/src/Core/arch/ZVector/` files)
- https://github.com/csukuangfj/onnxruntime/blob/33ca9628233dc8f002435e868d4c2e9f82766ca1/cmake/patches/eigen/s390x-build-werror.patch
  (610 bytes, `a1a7b0ca…ef0b`; changes `Eigen/src/Core/arch/ZVector/PacketMath.h`)

Eigen's upstream is https://gitlab.com/libeigen/eigen. MontClip itself does not change Eigen.

espeak-ng (GPL-3.0) is not in these files: sherpa-onnx dropped it in 2.0. The only mention left is a deprecation
warning string.
