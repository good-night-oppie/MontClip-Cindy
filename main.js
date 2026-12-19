/* MontClip in Cindy — the plugin's logic page (browser sandbox, no Node).
   Tools from the chat go to the Node worker, which runs the MontClip engine; the task view asks, over
   BroadcastChannel, where the engine's editor page is (with its session token) and which project is its task's. */

/* The montclip_* tools grouped for list_tools(category); anything not listed falls in "other". */
const CATEGORIES = {
  project: ['montclip_status', 'montclip_docs', 'montclip_get_project', 'montclip_patch_project', 'montclip_set_project', 'montclip_import_media', 'montclip_projects', 'montclip_frame', 'montclip_scopes'],
  versions: ['montclip_versions'],
  audio: ['montclip_normalize_audio', 'montclip_auto_duck', 'montclip_silence', 'montclip_denoise', 'montclip_beats', 'montclip_songs'],
  speech: ['montclip_transcribe', 'montclip_captions'],
  export: ['montclip_export', 'montclip_encode_profiles', 'montclip_proxy'],
};
const RULES = {
  project: 'Times are seconds on the timeline. To cut a range out of the edit (e.g. "删掉 1:00–1:30"), call montclip_patch_project with {ops:[{op:"extract", from:60, to:90}]} — extract closes the gap, lift leaves it. Read the timeline with montclip_get_project {compact:true} first and pass its revision as baseRevision. Every edit becomes one step of the open editor\'s undo stack: montclip_undo / montclip_redo take it back or put it back. Import a large local recording with montclip_import_media {path, link:true} (no second copy on disk).',
  versions: 'montclip_versions {action:"list"} lists checkpoints; {action:"save", name} makes one before a big edit; {action:"restore", version} goes back to one — what was there is saved as a version first. Restore only when the user asked.',
  audio: 'These change clip gain / keyframes / cuts in the open project; each is one undo step in the editor.',
  speech: 'Transcription runs on this computer (the speech engine and the Paraformer zh model, after a VAD); the open editor tab or a headless one only relays it. Clips of a long recording are listened to in their windows only; mediaIds (or find over a whole replay) listens to all of it, minutes for hours. The plugin\'s own montclip_status (called directly) says whether the engine and the model are installed here; when they are not, montclip_transcribe says so (ASR_ENGINE_MISSING / ASR_MODEL_MISSING) — tell the user plainly, never fetch them yourself. Captions are text clips timed to the words.',
  export: 'call_tool({name:"montclip_export"}) is the engine\'s export: it renders in the open editor tab and writes the file into the MontClip data folder (exports/; a preview:true sample into previews/) without a dialog, and takes start / end / preview for a part of the timeline. It needs the pinned ffmpeg: the plugin\'s own montclip_status (called directly) says whether it is installed. It answers at once with a job; check it with call_tool({name:"montclip_export", args:{job}}) until it is done (the file is finished only then), stop it with {cancel}. To save the whole edit into a folder the user picks, call the plugin\'s own montclip_export directly instead (same job / cancel); that one refuses start / end / preview.',
};
const categoryOf = (name) => Object.keys(CATEGORIES).find((c) => CATEGORIES[c].includes(name)) || 'other';

let toolsCache = null;
/* Another MontClip has the same projects open (writer-lock.js): the engine refuses to start. Said in plain words, to the
   page and to the chat, by who it is — JJ's final words (2026-11-04); no pid, no port. The plugin's pages are Chinese
   for now; the English is kept with it (messageEn) for when they follow Cindy's language. */
const DATA_DIR_IN_USE_TEXT = {
  desktop: {
    zh: 'MontClip 桌面版正在用这些项目。两边同时改，会互相盖掉。先把桌面版关掉，再打开这里。找不到桌面版的窗口，就重启电脑再试。',
    en: "The MontClip desktop app is using these projects. If both edit at once, one overwrites the other. Close the MontClip desktop app first, then open this one. If you can't find it, restart the computer and try again.",
  },
  // anything else (a server started by hand, or a holder that cannot be told): the desktop app's own words for it
  other: {
    zh: '另一个 MontClip 窗口正在用这些项目。两边同时改，会互相盖掉。先把那边的 MontClip 关掉，再打开这里。找不到那边的窗口，就重启电脑再试。',
    en: "Another MontClip window is using these projects. If both edit at once, one overwrites the other. Close the other MontClip first, then open this one. If you can't find it, restart the computer and try again.",
  },
};
function engineError(r) {
  const message = String(r.message || 'MontClip engine failed');
  if (/DATA_DIR_IN_USE|Another MontClip \(/.test(message)) {
    const who = /Another MontClip \(([\w-]+),/.exec(message);
    const t = DATA_DIR_IN_USE_TEXT[who && who[1] === 'desktop' ? 'desktop' : 'other'];
    return Object.assign(new Error(t.zh), { code: 'DATA_DIR_IN_USE', messageEn: t.en });
  }
  // a worker's own code (or Node's errno code) comes back in the JSON-RPC error's data (nodeRuntimeBroker.ts L1122)
  return Object.assign(new Error(message), { code: (r.data && typeof r.data.code === 'string' && r.data.code) || r.errorCode || 'NODE_REQUEST_FAILED',
    ...(r.data && Number.isFinite(r.data.need) ? { need: r.data.need } : {}) });
}
async function node(method, params, extra) {
  const r = await cindy.node.request(Object.assign({ method, params: params || {}, timeoutMs: 120000 }, extra || {}));
  if (!r.ok) throw engineError(r);
  return r.result;
}
async function engineTools() {
  if (!toolsCache) toolsCache = (await node('montclip/tools')).tools;
  return toolsCache;
}
/* the engine's answer without the editor's session token (it only goes to the plugin's own pages) */
function publicStart(s) { const o = Object.assign({}, s); delete o.url; return o; }

/* ffmpeg (export, noise reduction): the pinned LGPL build the Windows app bundles, ~160 MB from GitHub, fetched by
   cindy.downloads (given the SHA-256 and exact size) and unpacked by the worker, which measures the size and SHA-256 again and checks it is LGPL.
   One install at a time, whether the chat or the editor tab's banner asked. Progress goes to the plugin's pages. */
let installing = null, lastDownloadPhase = null;
/* Cindy keys its download cache by the download id, and its plugin manual (§4.12) has no call to drop a cached file or
   force a fresh download. So once a downloaded archive fails the worker's check, later attempts ask under a new id
   (ffmpeg-<platform>-r<n>-<time>); a plain download failure keeps the id, so Cindy can resume its partial file. */
const CHECK_FAILED = ["SIZE_MISMATCH", "SHA256_MISMATCH", "BAD_ARCHIVE"];
let checkFailures = 0, retryStamp = "";
const downloadId = (platform) => "ffmpeg-" + platform + (checkFailures ? "-r" + checkFailures + "-" + retryStamp : "");
/* Only fixed codes and fixed sentences reach the agent or an ffmpeg-progress message (MontClip-Cindy#41, JJ's spec
   6717056123): the host's download message, the worker's error and Node's own errors (EPERM, ENOENT … with the full
   path) never do. Any other code is INSTALL_FAILED. JJ's final words, zh and en (#41 6717056123,
   #45 6717292486 and 6718419281). */
const FFMPEG_CHECK_FAILED = {
  zh: '下载下来的文件和预期的不一致，为了安全没有安装。请再下载一次；还不行，点「复制问题信息」发给我们。',
  en: 'The downloaded file doesn\'t match what was expected, so it wasn\'t installed, to be safe. Download it again; if it still doesn\'t work, use "Copy problem details" and send it to us.',
};
const FFMPEG_ERRORS = Object.freeze({
  DOWNLOAD_FAILED: { zh: 'FFmpeg 没有下载成功，请检查网络后再试一次；还不行，点「复制问题信息」发给我们。',
    en: 'FFmpeg couldn\'t be downloaded. Check your network and try again; if it still doesn\'t work, use "Copy problem details" and send it to us.' },
  DISK_FULL: { zh: '磁盘空间不够，清理一些空间后再试一次。',
    en: 'There isn\'t enough disk space. Free up some space and try again.' },
  INSTALL_FAILED: { zh: 'FFmpeg 没有装成功，可能是文件被占用或被杀毒软件拦住了。关掉相关程序后再试一次；还不行，点「复制问题信息」发给我们。',
    en: 'FFmpeg wasn\'t installed. A file may be in use, or antivirus software may have blocked it. Close any related programs and try again; if it still doesn\'t work, use "Copy problem details" and send it to us.' },
  CANCELLED: { zh: '你取消了下载，没有安装。需要的话，可以再点一次下载。',
    en: 'The download was cancelled and nothing was installed. If you need it, you can start the download again.' },
  SIZE_MISMATCH: FFMPEG_CHECK_FAILED,
  SHA256_MISMATCH: FFMPEG_CHECK_FAILED,
  BAD_ARCHIVE: FFMPEG_CHECK_FAILED,
  UNPACK_FAILED: { zh: '下载好了，但解压没成功，没有安装。关掉相关程序后再试一次；还不行，点「复制问题信息」发给我们。',
    en: 'The download finished, but unpacking didn\'t work, so nothing was installed. Close any related programs and try again; if it still doesn\'t work, use "Copy problem details" and send it to us.' },
  UNSUPPORTED_PLATFORM: { zh: '这台电脑的系统暂时没有可以直接下载的 FFmpeg，这里没法帮你装好。点「复制问题信息」发给我们。',
    en: 'This computer\'s system doesn\'t have an FFmpeg we can download directly, so we can\'t install it for you here. Use "Copy problem details" and send it to us.' },
  HOST_TOO_OLD: { zh: '你的 Cindy 版本太旧，装不了 FFmpeg。先把 Cindy 更新到最新，再回来点下载。',
    en: 'Your Cindy is too old to install FFmpeg. Update Cindy to the latest version, then come back and click download.' },
});
const FFMPEG_CODE_ALIASES = { ENOSPC: 'DISK_FULL', EDQUOT: 'DISK_FULL' };
function ffmpegSafeFailure(code, need) {
  const c = typeof code === 'string' && Object.prototype.hasOwnProperty.call(FFMPEG_CODE_ALIASES, code) ? FFMPEG_CODE_ALIASES[code] : code;
  const safe = typeof c === 'string' && Object.prototype.hasOwnProperty.call(FFMPEG_ERRORS, c) ? c : 'INSTALL_FAILED';
  const t = FFMPEG_ERRORS[safe];
  return { error: t.zh, ...(t.en ? { errorEn: t.en } : {}), code: safe, ...(safe === 'DISK_FULL' && Number.isFinite(need) && need > 0 ? { need } : {}) };
}
function installFfmpeg() {
  if (installing) return installing;
  let said = false;
  installing = (async () => {
    const spec = await node('montclip/ffmpeg-spec');
    if (!spec.supported) return ffmpegSafeFailure('UNSUPPORTED_PLATFORM');
    if (spec.state === 'downloaded') return { installed: true, already: true, version: spec.version };
    if (typeof cindy.downloads !== 'object' || typeof cindy.downloads.start !== 'function')
      return ffmpegSafeFailure('HOST_TOO_OLD');
    channel.postMessage({ type: 'ffmpeg-progress', phase: 'queued' });
    said = true;
    lastDownloadPhase = null;
    const d = await cindy.downloads.start({ id: downloadId(spec.platform), url: spec.url, sha256: spec.sha256, bytes: spec.bytes });
    if (!d.ok) {
      // Cindy reports a failed download without a code (downloadSlot.ts L309–316); its progress said whether it was cancelled
      // the host's own message and an unknown host code are not handed on: it is a download that failed
      const f = ffmpegSafeFailure(lastDownloadPhase === 'cancelled' ? 'CANCELLED' : Object.prototype.hasOwnProperty.call(FFMPEG_ERRORS, d.errorCode) ? d.errorCode : 'DOWNLOAD_FAILED');
      channel.postMessage({ type: 'ffmpeg-progress', phase: 'failed', code: f.code, message: f.error });
      return f;
    }
    channel.postMessage({ type: 'ffmpeg-progress', phase: 'installing' });
    try {
      const out = await node('montclip/ffmpeg-install', {}, { downloadTokens: { archive: d.token }, timeoutMs: 120000 });
      channel.postMessage({ type: 'ffmpeg-progress', phase: 'installed', version: out.version });
      return { download: { bytes: d.bytes, sha256: d.sha256, fromCache: d.fromCache }, install: out };
    } catch (e) {
      if (CHECK_FAILED.includes(e.code)) { checkFailures++; retryStamp = Date.now().toString(36); }
      const f = ffmpegSafeFailure(e && e.code, e && e.need);
      channel.postMessage({ type: 'ffmpeg-progress', phase: 'failed', code: f.code, need: f.need, message: f.error });
      return f;
    }
  })().catch((e) => {
    // a throw nobody expected (the spec request, the host's download call): no raw words either
    const f = ffmpegSafeFailure(e && e.code);
    if (said) channel.postMessage({ type: 'ffmpeg-progress', phase: 'failed', code: f.code, message: f.error });
    return f;
  }).finally(() => { installing = null; });
  return installing;
}
/* On-device transcription (P8, Deja 2026-11-05): the speech engine, the VAD and the Paraformer model are downloaded the
   first time, from MontClip's own GitHub release only (node/asr-runtime.json pins url, SHA-256 and bytes), and only
   after the user said yes in the host's own confirm box — where from, how big, under which licences. Nothing is
   fetched before that, and a no is not asked again in other words. The worker measures every file again and puts
   them in place all together or not at all. One install at a time. */
const ASR_DOWNLOAD_ENABLED = /* build:asr-download */ false;
let asrInstalling = null, asrCheckFailures = 0, asrRetryStamp = '';
const asrDownloadId = (name) => ('asr-' + String(name).replace(/[^\w-]+/g, '-') + (asrCheckFailures ? '-r' + asrCheckFailures + '-' + asrRetryStamp : '')).slice(0, 100);
/* The words of the first-use download (JJ's final ones, 2026-11-05): the confirm box and its buttons, the status card's
   button and what the card says after it. The plugin's pages are Chinese for now; the English is kept for when they
   follow the interface language (JJ's English box is longer than the host shows: MontClip-Cindy#8). A button named in
   a sentence comes from its key here, never copied by hand. */
var ASR_TEXT = {   // var: the tests read it from main.js's own scope
  zh: {
    what: { both: '听写程序和中文听写模型', model: '中文听写模型', engine: '听写程序' },
    lead: (what, mb) => '要把说的话转成文字，先要下载' + what + '，共约 ' + mb + ' MB，只下这一次。',
    from: (host) => '从哪下：GitHub 上 MontClip 的发布页（github.com，下载时会转到 ' + host + '）。',
    only: '只下载这些文件，不会发出你的录像、字幕或项目。下载完会逐个核对，对不上就不装。',
    // cindy.confirm shows plain text only (no link, nothing to expand), so the licences are named here, one by one
    licence: { lead: '许可：', sep: '、', end: '。', sherpa: 'sherpa-onnx（Apache-2.0，内含 ONNX Runtime，MIT）', silero: 'silero VAD（MIT）', paraformer: 'Paraformer 中文模型（Apache-2.0）' },
    yes: '下载', no: '先不下',   // JJ, option A: no size on the button, only in the first line
    button: '下载听写程序和模型…',
    installed: '听写程序和模型装好了，现在可以把说的话转成文字。',
    declined: (button) => '没有下载。以后要用，再点〔' + button + '〕就行。',
    tooOld: 'Cindy 版本太旧，没法先问你再下载，所以没有下载。把 Cindy 更新到最新版以后，再点一次。',
    failed: '这次没装上，下了一半的文件已经清掉了。再点一次试试。',
    // shown only once the card has a 〔复制问题信息〕 button (ASR_COPY_BUTTON); it has none yet
    failedMore: '还不行，点〔复制问题信息〕发给我们。',
    dev: '给开发者看（不用管）',
  },
  en: {
    // JJ's shorter English (2026-11-05): within the host's 300 characters; one bracket for the licences (QQ to say if each
    // component needs its own — then "Files are checked first." goes to make room)
    what: { both: 'program + Chinese model', model: 'Chinese model', engine: 'program' },
    lead: (what, mb) => 'Speech-to-text needs a one-time download (' + what + ', about ' + mb + ' MB).',
    from: (host) => 'From: github.com, via ' + host + '.',
    only: 'Your videos, captions and projects are never sent. Files are checked first.',
    licence: { lead: 'Licences: ', sep: ', ', end: ').', open: ' (', sherpa: 'sherpa-onnx, ONNX Runtime', silero: 'silero VAD', paraformer: 'Paraformer',
      of: { sherpa: ['Apache-2.0', 'MIT'], silero: ['MIT'], paraformer: ['Apache-2.0'] } },
    yes: 'Download', no: 'Not now',
    button: 'Download transcription program and model…',
    installed: 'The transcription program and model are installed. You can now turn speech into text.',
    declined: (button) => 'Nothing was downloaded. To use it later, click “' + button + '”.',
    tooOld: 'This version of Cindy is too old to ask you first, so nothing was downloaded. Update Cindy to the latest version, then click again.',
    failed: "It didn't install this time, and the partly downloaded files were removed. Try again.",
    failedMore: 'If it still fails, click “Copy problem details” and send it to us.',
    dev: 'For developers (you can ignore this)',
  },
};
const ASR_COPY_BUTTON = false;   // the status card has no 〔复制问题信息〕 yet: failedMore waits for it
const asrWords = (lang) => ASR_TEXT[lang === 'en' ? 'en' : 'zh'];
/** The confirm box for what this computer still needs: {body, confirmText, cancelText}. N is the worker's spec.mb (the
 *  engine's aboutMb); the file host is the worker's spec.fileHost — the one ghost.json declares besides github.com. */
function asrConsent(spec, lang) {
  const t = asrWords(lang), mb = Math.max(10, +spec.mb || 0), has = (re) => spec.missing.some((i) => re.test(i.name));
  const model = has(/paraformer/i), engine = has(/sherpa|silero/i);
  const parts = [has(/sherpa/i) && 'sherpa', has(/silero/i) && 'silero', model && 'paraformer'].filter(Boolean);
  // zh names each component with its licence; JJ's English names them, then one bracket of their licences
  const licence = t.licence.of
    ? t.licence.lead + parts.map((k) => t.licence[k]).join(t.licence.sep) + t.licence.open +
      ['Apache-2.0', 'MIT'].filter((l) => parts.some((k) => t.licence.of[k].includes(l))).join('/') + t.licence.end
    : t.licence.lead + parts.map((k) => t.licence[k]).join(t.licence.sep) + t.licence.end;
  return {
    body: [t.lead(engine && model ? t.what.both : model ? t.what.model : t.what.engine, mb), t.from(spec.fileHost), t.only, licence].join('\n'),
    confirmText: t.yes, cancelText: t.no,
  };
}
/** What the status card says after its button: installed, declined (ASR_TEXT no), a Cindy too old to ask, or a failure (no code). */
function asrResultText(r, lang) {
  const t = asrWords(lang);
  if (r.code === 'ASR_DOWNLOAD_DISABLED') return lang === 'en' ? 'Transcription download is not available yet.' : '听写下载尚未开放。';
  if (r.installed) return t.installed;
  if (r.declined) return t.declined(t.button);
  if (r.code === 'HOST_TOO_OLD') return t.tooOld;
  return t.failed + (ASR_COPY_BUTTON ? (lang === 'en' ? ' ' : '') + t.failedMore : '');
}
/* The last failure, for the 「给开发者看（不用管）」 line of a copy (the card never shows a code). */
let asrProblem = null;
function asrLastProblem() { return asrProblem; }
// Only fixed codes and fixed sentences may cross the agent/copy boundary. Never retain tar stderr,
// host errors or unknown codes here: those can contain local paths, usernames or service details.
const ASR_ERRORS = Object.freeze({
  ASR_DOWNLOAD_DISABLED: '听写下载尚未开放。',
  UNSUPPORTED_PLATFORM: '这台电脑暂不支持安装听写程序。',
  HOST_TOO_OLD: '请先更新 Cindy，再安装听写程序。',
  NOT_ASKED: '没有完成下载确认，因此没有开始下载。',
  DOWNLOAD_FAILED: '听写文件没有下载完成，请稍后重试。',
  CANCELLED: '听写文件下载已取消。',
  SIZE_MISMATCH: '下载文件的大小不符，没有安装。',
  SHA256_MISMATCH: '下载文件的校验不符，没有安装。',
  BAD_ARCHIVE: '听写程序包无法解压，没有安装。',
  NO_FILE: '安装所需的文件不完整，没有安装。',
  ASR_DIR_REFUSED: '安装目录不符合安全要求，没有安装。',
  INSTALL_FAILED: '听写程序没有安装完成，请稍后重试。',
});
function asrSafeFailure(code) {
  const safe = typeof code === 'string' && Object.prototype.hasOwnProperty.call(ASR_ERRORS, code) ? code : 'INSTALL_FAILED';
  return { code: safe, error: ASR_ERRORS[safe] };
}
function asrCopyText(problem, lang) {
  const t = asrWords(lang), p = asrSafeFailure(problem && problem.code);
  return t.failed + '\n' + t.dev + (lang === 'en' ? ': ' : '：') + p.code + ': ' + p.error;
}
function asrFailed(code) {
  const safe = asrSafeFailure(code);
  asrProblem = { ...safe, at: new Date().toISOString() };
  logProblem(safe.code, safe.error);
  return safe;
}
function installAsr() {
  if (!ASR_DOWNLOAD_ENABLED) return Promise.resolve(asrFailed('ASR_DOWNLOAD_DISABLED'));
  if (asrInstalling) return asrInstalling;
  asrInstalling = (async () => {
    const spec = await node('montclip/asr-spec');
    if (!spec.supported) return asrFailed('UNSUPPORTED_PLATFORM', 'MontClip has no speech engine for ' + spec.platform);
    if (!spec.missing.length) return { installed: true, already: true };
    if (typeof cindy.confirm !== 'function' || typeof cindy.downloads !== 'object' || typeof cindy.downloads.start !== 'function')
      return { error: 'This Cindy cannot ask before downloading, or cannot download files for plugins; update Cindy.', code: 'HOST_TOO_OLD' };
    const asked = await cindy.confirm(asrConsent(spec, 'zh'));
    if (!asked || !asked.ok) return asrFailed('NOT_ASKED', 'Could not ask the user (' + ((asked && asked.errorCode) || 'no answer') + '); nothing was downloaded.');
    if (!asked.confirmed) return { declined: true, note: 'The user chose 〔' + ASR_TEXT.zh.no + '〕: nothing was downloaded. Do not ask again unless she asks for it. ' +
      'She can open the download again herself: the button 〔' + ASR_TEXT.zh.button + '〕 on the 「听写」 line of the status card (the plugin\'s own montclip_status, called directly, shows it), or by asking you to run montclip_install_asr.' };
    channel.postMessage({ type: 'asr-progress', phase: 'queued' });
    const tokens = {};
    for (let k = 0; k < spec.missing.length; k++) {
      const it = spec.missing[k];
      const d = await cindy.downloads.start({ id: asrDownloadId(it.name), url: it.url, sha256: it.sha256, bytes: it.bytes });
      if (!d || !d.ok) {
        const code = (d && d.errorCode) || 'DOWNLOAD_FAILED';
        channel.postMessage({ type: 'asr-progress', phase: 'failed', code: asrSafeFailure(code).code, file: it.name });
        // nothing has reached the data folder: the worker installs only once every file has come
        return { ...asrFailed(code, it.name + ': ' + ((d && (d.message || d.errorCode)) || 'download failed')), file: it.name };
      }
      tokens['f' + k] = d.token;
    }
    channel.postMessage({ type: 'asr-progress', phase: 'installing' });
    try {
      const out = await node('montclip/asr-install', { names: spec.missing.map((i) => i.name) }, { downloadTokens: tokens, timeoutMs: 600000 });
      channel.postMessage({ type: 'asr-progress', phase: 'installed' });
      return { installed: true, files: out.installed, stillMissing: out.missing };
    } catch (e) {
      if (['SIZE_MISMATCH', 'SHA256_MISMATCH', 'BAD_ARCHIVE'].includes(e.code)) { asrCheckFailures++; asrRetryStamp = Date.now().toString(36); }
      channel.postMessage({ type: 'asr-progress', phase: 'failed', code: asrSafeFailure(e.code).code });
      return asrFailed(e.code || 'INSTALL_FAILED', String(e.message || e));
    }
  })().catch((e) => asrFailed(e && e.code)).finally(() => { asrInstalling = null; });
  return asrInstalling;
}
function onDownloadProgress(d) {
  if (d && String(d.id || '').startsWith('asr-')) {
    if (d.phase !== 'failed' && d.phase !== 'cancelled') channel.postMessage({ type: 'asr-progress', phase: d.phase, id: d.id, loaded: d.loaded, total: d.total, speedBps: d.speedBps });
    return;
  }
  if (!d || !String(d.id || '').startsWith('ffmpeg-')) return;
  lastDownloadPhase = d.phase;
  // how it ended is said once, with its code, by installFfmpeg (Cindy's own failed / cancelled carry none)
  if (d.phase === 'failed' || d.phase === 'cancelled') return;
  channel.postMessage({ type: 'ffmpeg-progress', phase: d.phase, loaded: d.loaded, total: d.total, speedBps: d.speedBps });
}

/* The export card in the chat (card capability: HTML + CSS only, no script; progress is a width). */
function esc(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
/* The export card's words (JJ's final words, 2026-11-04). The plugin's pages are Chinese for now; the English is kept
   beside them for when they follow Cindy's language. */
const EXPORT_TEXT = {
  zh: {
    pick: '等你选文件夹…', start: '正在开始导出…', running: (p) => '正在导出 ' + p + '%', copy: (f) => '正在存到「' + f + '」…',
    done: '导出完成', still: '还在导出', failed: '导出没有完成', cancelled: '没有导出',
    savedTo: (f) => '已存到「' + f + '」', savedDefault: '存在 MontClip 自己的导出文件夹里',
    stillNote: '这次等不到它导完。导完以后，文件会在 MontClip 自己的导出文件夹里。',
    noFolder: '没有选文件夹，所以没有导出。',
    copyFailed: (why) => '视频已经导出好了，但没能存进你选的文件夹（' + why + '）。文件还在 MontClip 自己的导出文件夹里，可以换一个文件夹再导出一次。',
    renamed: '同名文件已经有了，这次存成这个名字',
    openFolder: '打开文件夹', openExports: '打开导出文件夹',   // JJ: the folder she chose · MontClip's own export folder
    // waiting for JJ (VV, 2026-11-04): a failed open, and the reasons a copy fails
    openFailed: (why) => '没能打开文件夹（' + why + '）。',
    why: { NO_FOLDER: '选的文件夹找不到了，可能被删了或拔掉了 U 盘', ENOSPC: '空间不够', EACCES: '没有写入权限', EPERM: '没有写入权限',
      FOLDER_NOT_ALLOWED: '只能打开导出用的文件夹', OTHER: '出了点问题' },
    // why an export did not finish: JJ's final words (v2, 2026-11-04) — plain words only, never the raw error. That goes
    // to the log, and to the task page when she clicks 〔复制问题信息〕 (the card itself cannot copy).
    failedWhy: {
      tool: '缺一个处理视频的工具，这次没有做完。点下面的按钮装上（约 160 MB，只装一次），装好以后会接着做。',
      encoder: '这台电脑上找不到 MontClip 能用的视频编码器，所以这次没能导出。可以先更新显卡驱动再试。',
      disk: '电脑空间不够，这次没有做完。空出一些地方以后点〔重试〕。原片没有改动。',
      editor: '这次导出要剪辑器开着才能做，它没开或者还没准备好。打开右侧栏的「MontClip 剪辑器」，等时间线出来，再点〔重试〕。原片没有改动。',
      busy: '上一次导出还没做完，要等它做完才能开始这一个。把 MontClip 剪辑器切到前面，过半分钟再点〔重试〕。',
      noAnswer: 'MontClip 一直没有回应，这次没有做完。关掉剪辑器再打开，再点〔重试〕。原片没有改动。',
      // an export that stopped partway says so, and that exporting again is fine (JJ's final words, 2026-11-07, #19)
      stopped: '导出到一半停了，这次没导完。原片没有改动，可以再导一次：点〔重试〕。',
      projectChanged: '这个任务的项目在等你选文件夹时被换走了，再导一次。',
      other: '这次没有做完，出了个我们没预料到的问题。原片没有改动。再点〔重试〕；还不行，点〔复制问题信息〕发给我们。',
    },
    // opened with 「以管理员身份运行」: JJ's three sentences, word for word as the engine's ui-preferences.js says them
    // (MontClip#247 / #284, QQ review 5900527770: the card says them, not the 没预料到 fallback)
    elevated: {
      EXPORT_ELEVATED_CINDY: 'Cindy 是用「以管理员身份运行」打开的，导出需要的浏览器在这种方式下没法正常工作，这次导出已停下，没有生成文件。请先关掉 Cindy，不要选「以管理员身份运行」，直接双击打开，再导出一次。',
      EXPORT_ELEVATED_MONTCLIP: 'MontClip 是用「以管理员身份运行」打开的，导出需要的浏览器在这种方式下没法正常工作，这次导出已停下，没有生成文件。请先关掉 MontClip，不要选「以管理员身份运行」，直接双击打开，再导出一次。',
      EXPORT_ELEVATED_PROGRAM: '这个程序是用「以管理员身份运行」打开的，导出需要的浏览器在这种方式下没法正常工作，这次导出已停下，没有生成文件。请先关掉这个程序，不要选「以管理员身份运行」，直接双击打开，再导出一次。',
    },
    kept: '你的剪辑都还在，没有丢。',
    retry: '重试', install: '下载并安装', pickAgain: '换个文件夹', copyProblem: '复制问题信息',   // JJ v2 buttons
    copyProblemNote: '会打开 MontClip 任务页，在那里复制。',
    installFailed: '导出工具这次没装上。点〔下载并安装〕再试一次；还不行，点〔复制问题信息〕发给我们。',
  },
  en: {
    pick: 'Waiting for you to choose a folder…', start: 'Starting the export…', running: (p) => 'Exporting ' + p + '%', copy: (f) => 'Saving to “' + f + '”…',
    done: 'Export finished', still: 'Still exporting', failed: "The export didn't finish", cancelled: 'Not exported',
    savedTo: (f) => 'Saved to “' + f + '”', savedDefault: "Saved in MontClip's own export folder",
    stillNote: "This time it can't wait for the export to finish. When it's done, the file will be in MontClip's own export folder.",
    noFolder: 'No folder was chosen, so nothing was exported.',
    copyFailed: (why) => "The video is exported, but it couldn't be saved to the folder you chose (" + why + "). The file is still in MontClip's own export folder; you can export again to another folder.",
    renamed: 'A file with this name was already there, so this one was saved under this name',
    openFolder: 'Open folder', openExports: 'Open the export folder',
    openFailed: (why) => "Couldn't open the folder (" + why + ').',
    why: { NO_FOLDER: "the folder you chose isn't there any more; it may have been deleted, or the USB drive removed", ENOSPC: 'not enough space',
      EACCES: 'no permission to write there', EPERM: 'no permission to write there', FOLDER_NOT_ALLOWED: 'only the export folders can be opened',
      OTHER: 'something went wrong' },
    failedWhy: {
      tool: 'A video tool is missing, so this didn\'t finish. Install it with the button below (about 160 MB, once); MontClip carries on after that.',
      encoder: 'This computer has no video encoder MontClip can use, so it couldn\'t export this time. Update the graphics driver and try again.',
      disk: 'There isn\'t enough space on this computer, so this didn\'t finish. Free up some space, then click Retry. The original is unchanged.',
      editor: 'This export needs the editor open, and it isn\'t open or isn\'t ready yet. Open "MontClip editor" in the right sidebar, wait for the timeline, then click Retry. The original is unchanged.',
      busy: 'The last export hasn\'t finished, so this one can\'t start until it does. Bring the MontClip editor to the front and click Retry in half a minute.',
      noAnswer: 'MontClip didn\'t answer, so this didn\'t finish. Close the editor, open it again, then click Retry. The original is unchanged.',
      stopped: 'The export stopped partway and didn\'t finish. The original is unchanged; you can export again: click Retry.',   // JJ's final words, 2026-11-07 (#19)
      projectChanged: 'The project changed while you were choosing a folder. Export again.',
      other: 'This didn\'t finish because of a problem we didn\'t expect. The original is unchanged. Click Retry; if it still fails, use "Copy problem details" and send it to us.',
    },
    elevated: {
      EXPORT_ELEVATED_CINDY: 'Cindy was opened with "Run as administrator", and the browser it needs for exporting can\'t work properly that way, so this export stopped and no file was made. Close Cindy, open it normally (not "Run as administrator"), and export again.',
      EXPORT_ELEVATED_MONTCLIP: 'MontClip was opened with "Run as administrator", and the browser it needs for exporting can\'t work properly that way, so this export stopped and no file was made. Close MontClip, open it normally (not "Run as administrator"), and export again.',
      EXPORT_ELEVATED_PROGRAM: 'This program was opened with "Run as administrator", and the browser it needs for exporting can\'t work properly that way, so this export stopped and no file was made. Close this program, open it normally (not "Run as administrator"), and export again.',
    },
    kept: 'Your edits are all still there.',
    retry: 'Retry', install: 'Download and install', pickAgain: 'Choose another folder', copyProblem: 'Copy problem details',
    copyProblemNote: 'Opens the MontClip task page, where you can copy it.',
    installFailed: 'The export tool didn\'t install this time. Click "Download and install" to try again; if it still fails, use "Copy problem details" and send it to us.',
  },
};
/** A file size: bytes under 1 KB (字节), then KB, MB, GB — as the main view says it. */
function sizeText(b, lang) {
  b = Math.max(0, Math.round(+b || 0));
  if (b < 1024) return b + (lang === 'en' ? ' bytes' : ' 字节');
  if (Math.round(b / 1024) < 1024) return Math.round(b / 1024) + ' KB';
  if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MB';
  return (b / 1073741824).toFixed(1) + ' GB';
}
/** Why something failed, in words: the reason for a known code, else a plain one (never the raw message). */
function whyText(code, message, lang) {
  const t = EXPORT_TEXT[lang === 'en' ? 'en' : 'zh'];
  return t.why[code] || t.why.OTHER;
}
/* A raw error never leaves this computer (Deja, 2026-11-04): the tool result goes through the AI service, so it carries
   only the plain sentence and the code. The whole error goes to the log; when she clicks 〔复制问题信息〕 on the card, the
   task page shows the sentence and copies it for her (scrubbed there, problem-details.js). */
function logProblem(code, error) {
  if (error == null || !String(error).trim()) return;
  console.warn('[MontClip] ' + new Date().toISOString() + ' ' + (code || 'UNKNOWN') + ': ' + String(error));
}
/** What the tool result says about a failed export: the card's plain sentence and the code — nothing raw. */
function copyFailureText(c, lang) {
  const t = EXPORT_TEXT[lang === 'en' ? 'en' : 'zh'];
  return Object.hasOwn(t.why, c.code || '') ? t.copyFailed(t.why[c.code]) : t.failedWhy.other;
}
/* The export report's checks in the words the streamer reads (MontClip#229 C1, JJ's final sentences): a clip that
   came out silent, and a clip whose source took too long to read back, are said here, not in the engine's English
   check line. {n} counts pieces with a picture; a sound on its own is said by its time only (the -track sentence).
   Times are m:ss on the timeline, as the engine's own exportCheckText formats them. */
function fmtTimeline(t) { const s = Math.max(0, Math.round(Number(t) || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function clipSilentText(c) {
  return c.n != null && c.n !== '' ? '第 ' + c.n + ' 段（时间线 ' + fmtTimeline(c.t) + ' 处）是无声的，请确认是不是你想要的。'
    : '时间线 ' + fmtTimeline(c.t) + ' 处的声音是无声的，请确认是不是你想要的。';
}
function clipUncheckedText(c) {
  return c.n != null && c.n !== '' ? '第 ' + c.n + ' 段（时间线 ' + fmtTimeline(c.t) + ' 处）在成片里没有声音，软件没能确认原片是不是也没有。成片已经导出，请先自己听一下这一段，再决定要不要发。'
    : '时间线 ' + fmtTimeline(c.t) + ' 处的声音在成片里是无声的，软件没能确认原片是不是也没有。成片已经导出，请先自己听一下这一段，再决定要不要发。';
}
function exportReportText(report) {
  if (!report) return '';
  const checks = Array.isArray(report.checks) ? report.checks : [];
  if (!checks.length) return report.line || '';
  const text = (c) => c.code === 'EXPORT_CLIP_SILENT' ? clipSilentText(c) : c.code === 'EXPORT_CLIP_UNCHECKED' ? clipUncheckedText(c) : c.text || '';
  // the summary (size, frames, loudness…) stays one line; each warning is a line of its own (VV, #48; real run 6730067542)
  const all = checks.filter(Boolean);
  const summary = all.filter((c) => c.ok !== false).map(text).filter(Boolean).join(' · ');
  return [summary, ...all.filter((c) => c.ok === false).map(text).filter(Boolean)].filter(Boolean).join('\n');
}
/** EXPORT_ELEVATED_*: JJ's sentence for the program she opened as administrator, or null for any other failure. The
 *  engine's job error is English (it is written where no page knows her language), so the card keeps its own copy of
 *  the engine's words; test/export-elevated.test.cjs checks them against engine/ui-preferences.js. */
function elevatedText(c, lang) {
  const t = EXPORT_TEXT[lang === 'en' ? 'en' : 'zh'];
  return c && Object.hasOwn(t.elevated, String(c.code || '')) ? t.elevated[c.code] : null;
}
function plainFailure(c) {
  const t = EXPORT_TEXT.zh;
  const text = c.code === 'NO_JOB' ? '这次导出的记录已失效，查不到了。请先打开导出文件夹，看成片在不在；不在的话，重新导出一次。你的剪辑都还在，没有丢。' : c.phase === 'copyFailed' ? copyFailureText(c, 'zh')
    /* EXPORT_AUDIO_FAILED: the engine's error is already JJ's sentence in the streamer's language (#231) — say
       that, not the generic fallback (MontClip#229 C2). */
    : c.code === 'EXPORT_AUDIO_FAILED' && c.reason && String(c.reason).trim() ? String(c.reason).trim()
    : elevatedText(c, 'zh') ? elevatedText(c, 'zh')
    : c.code === 'DATA_DIR_IN_USE' ? String(c.reason) : t.failedWhy[failedReason(c)] + t.kept;
  return { error: text, code: c.code || (c.phase === 'copyFailed' ? 'COPY_FAILED' : 'EXPORT_FAILED') };
}
/** Why an export did not finish: tool · encoder · editor · busy · noAnswer · disk · stopped · other. `stage` says where it
 *  failed: starting it (the engine's code) or the job (its English error, and how far it got). */
function failedReason(c) {
  const code = String(c.code || ''), m = String(c.reason || '');
  if (code === 'EXPORT_PROJECT_CHANGED') return 'projectChanged';
  if (/^ffmpeg(Missing|Dev)$|^FFMPEG_MISSING$/i.test(code) || /ffmpeg (is )?(not found|missing)/i.test(m)) return 'tool';
  // a renderer that went away mid-export (its tab closed, the headless browser exited or crashed) stopped halfway; this is
  // asked before the editor reasons, whose words would wrongly say the editor was never open
  if (c.stage === 'job' && /stopped reporting progress|exited before the export finished|crashed/i.test(m)) return 'stopped';
  if (/^(EDITOR_NOT_READY|EDITOR_DID_NOT_ACCEPT|HEADLESS_DISABLED)$/.test(code) ||
    /no editor tab|never picked up|did not accept|headless browser|Chrome \/ Edge/i.test(m)) return 'editor';
  if (/is still (pending|running)/i.test(m)) return 'busy';
  if (/^(TIMEOUT|PROCESS_EXITED|NODE_REQUEST_FAILED|CANCELLED)$/.test(code)) return 'noAnswer';
  if (/^h264None(Win|Other)$/.test(code) || /no H\.264 encoder/i.test(m)) return 'encoder';
  if (/no space left|ENOSPC|disk (is )?full/i.test(code + ' ' + m)) return 'disk';
  if (c.stage === 'job' && (c.progress > 0 || /stopped reporting progress|exited before the export finished|crashed/i.test(m))) return 'stopped';
  return 'other';
}
/** There is a raw error to copy for us (the data folder in use already says it all in JJ's own sentence). */
const hasRaw = (c) => c.code !== 'DATA_DIR_IN_USE' && c.reason != null && String(c.reason).trim() !== '';
/** A row of card buttons: [[actionId, label, primary], …] (Cindy sends the click back as a card-action). */
function buttons(list) {
  return '<div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:8px">' + list.map(([id, label, primary]) =>
    '<button data-ghost-action="' + id + '" style="font:inherit;padding:5px 12px;border-radius:6px;' +
    (primary ? 'border:0;background:var(--accent,#4b3fd6);color:#fff' : 'border:1px solid var(--border-default,#d4d4cf);background:transparent;color:inherit') +
    '">' + label + '</button>').join('') + '</div>';
}
function exportCard(c, lang) {
  const t = EXPORT_TEXT[lang === 'en' ? 'en' : 'zh'];
  const pct = Math.max(0, Math.min(100, Math.round((c.progress || 0) * 100)));
  const small = 'margin:8px 0 0;font-size:12px;color:var(--text-secondary,#6b6b66)';
  // copyFailed has no head of its own: its sentence says it all (the export did finish)
  const head = { pick: t.pick, start: t.start, running: t.running(pct), copy: t.copy(esc(c.folder)),
    done: t.done, still: t.still, failed: t.failed, cancelled: t.cancelled }[c.phase] || '';
  const bar = ['start', 'running', 'copy'].includes(c.phase)
    ? '<div style="height:4px;margin-top:10px;background:var(--border-default,#e4e4e0);border-radius:2px;overflow:hidden"><div style="height:100%;width:' + (c.phase === 'copy' ? 100 : pct) + '%;background:var(--accent,#4b3fd6)"></div></div>' : '';
  const files = (c.files || []).map((f) => '<li style="overflow-wrap:anywhere">' + esc(f.name) + (f.bytes ? ' · ' + sizeText(f.bytes, lang) : '') +
    (f.renamed ? '<div style="' + small + ';margin-top:2px">' + t.renamed + '</div>' : '') + '</li>').join('');
  const where = c.phase === 'done' ? '<p style="margin:8px 0 0">' + (c.folder ? t.savedTo(esc(c.folder)) : t.savedDefault) + '</p>' : '';
  const body = c.code === 'NO_JOB' ? '<p>' + (lang === 'en' ? "This export's record is no longer available. Open the export folder to see if the finished file is there; if it isn't, export again. Your edits are all still there." : plainFailure(c).error) + '</p>' : c.phase === 'still' ? '<p style="' + small + '">' + (c.job ? (lang === 'en' ? 'Still exporting; click Retry to check this export and finish saving to the chosen folder.' : '还在导出，尚未存入所选文件夹。点〔重试〕查看这次导出，完成后继续存入原来选的文件夹。') : t.stillNote) + '</p>'
    : c.phase === 'cancelled' ? '<p style="' + small + '">' + t.noFolder + '</p>'
    : c.phase === 'copyFailed' ? '<p style="margin:0">' + esc(copyFailureText(c, lang)) + '</p>'
    // 导出没有完成: why, in plain words; 你的剪辑都还在，没有丢。 — never the raw error (JJ v2)
    : c.phase === 'failed' ? (c.code === 'DATA_DIR_IN_USE' ? '<p style="margin:8px 0 0">' + esc(c.reason) + '</p>'
      // EXPORT_AUDIO_FAILED: the engine's sentence, as plainFailure gives the agent (MontClip#229 C2)
      : '<p style="margin:8px 0 0">' + (c.code === 'EXPORT_AUDIO_FAILED' && c.reason && String(c.reason).trim()
        ? esc(String(c.reason).trim()) : elevatedText(c, lang) ? esc(elevatedText(c, lang))   // EXPORT_ELEVATED_* (MontClip#247)
        : t.failedWhy[failedReason(c)] + t.kept) + '</p>' +
        (c.installFailed ? '<p style="' + small + '">' + t.installFailed + '</p>' : '') +
        buttons([failedReason(c) === 'tool' ? ['install-ffmpeg', t.install, true] : ['retry', t.retry, true]]
          .concat(hasRaw(c) ? [['copy-problem', t.copyProblem, false]] : [])) +
        (hasRaw(c) ? '<p style="' + small + ';margin-top:4px">' + t.copyProblemNote + '</p>' : '')) : '';
  // 打开文件夹: the folder she chose, when the files went there; else 打开导出文件夹 (a failed copy leaves them in
  // exports), and after a failed copy 换个文件夹 too (JJ v2)
  const picked = c.phase === 'done' && !!c.dir;
  const open = c.code === 'NO_JOB' ? buttons([['open-folder:exports', t.openExports, false]]) : c.phase === 'still' && c.job ? buttons([['retry-delivery', t.retry, false]]) : c.phase === 'done' || c.phase === 'copyFailed'
    ? buttons([['open-folder:' + (picked ? 'picked' : 'exports'), picked ? t.openFolder : t.openExports, false]]
        .concat(c.phase === 'copyFailed' && c.job ? [['pick-again', t.pickAgain, false]] : [])
        .concat(c.phase === 'copyFailed' && hasRaw(c) ? [['copy-problem', t.copyProblem, false]] : [])) +
      (c.phase === 'copyFailed' && hasRaw(c) ? '<p style="' + small + ';margin-top:4px">' + t.copyProblemNote + '</p>' : '') +
      (c.openFailed ? '<p style="' + small + '">' + t.openFailed(esc(whyText(c.openFailed.code, c.openFailed.message, lang))) + '</p>' : '')
    : '';
  // the report's summary on one line, then each warning on a line of its own (VV, #48 issuecomment-6729467270): two
  // warnings joined with 「 · 」 read as one sentence; the summary's own items stay together (real run 6730067542)
  const note = c.note ? String(c.note).split('\n').filter(Boolean).map((s) => '<p style="margin:8px 0 0;color:' +
    (c.phase === 'failed' ? 'var(--text-danger,#b42318)' : 'var(--text-secondary,#6b6b66)') + '">' + esc(s) + '</p>').join('') : '';
  return '<div style="padding:12px 14px;color:var(--text-primary,#1a1a1a);font:13px/1.45 system-ui,sans-serif">' +
    (head ? '<div style="font-weight:600' + (c.phase === 'failed' ? ';color:var(--text-danger,#b42318)' : '') + '">' + head + '</div>' : '') + bar + where + body +
    (files ? '<ul style="margin:8px 0 0;padding-left:18px">' + files + '</ul>' : '') + note + open + '</div>';
}
/** The export card's height for the host's first frame, from what it holds (VV, #48 issuecomment-6729467270: a fixed
 *  210 px cut 〔打开文件夹〕 off a 导出完成 card with two warnings). Laid out at the narrowest chat, 280 px: 252 px of
 *  text, 18 Chinese characters of 13 px a line (17 in the file list, 19 of the 12 px small print), other characters
 *  about 0.6 of one; buttons that don't fit one row wrap. Rounded up: too tall leaves a gap, too short cuts a button. */
function exportCardHeight(c) {
  const html = exportCard(c, 'zh');
  const strip = (s) => s.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, 'x');
  const lines = (s, chars) => Math.max(1, Math.ceil([...strip(s)].reduce((n, ch) => n + (/[\u2e80-\uffef]/.test(ch) ? 1 : 0.6), 0) / chars));
  let h = 24 + 6;                                                   // padding, and a little room
  if (/font-weight:600/.test(html)) h += 19;                        // the head
  if (/height:4px/.test(html)) h += 14;                             // the progress bar
  for (const [, style, inner] of html.matchAll(/<p( style="[^"]*")?>([\s\S]*?)<\/p>/g)) {
    const small = /font-size:12px/.test(style || '');
    h += (style ? 8 : 26) + lines(inner, small ? 19 : 18) * (small ? 18 : 19);   // a bare <p> keeps its 1 em margins
  }
  const ul = /<ul[^>]*>([\s\S]*?)<\/ul>/.exec(html);
  if (ul) {
    h += 8;
    for (const [, li] of ul[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)) {
      const i = li.indexOf('<div');
      h += lines(i < 0 ? li : li.slice(0, i), 17) * 19 + (i < 0 ? 0 : 2 + lines(li.slice(i), 19) * 18);
    }
  }
  for (const [, row] of html.matchAll(/<div style="margin-top:10px;display:flex[^"]*">([\s\S]*?)<\/div>/g)) {
    let rows = 1, w = 0;
    for (const [, label] of row.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)) {
      const bw = [...strip(label)].length * 13 + 26;               // 13 px a character, 12 px padding each side
      if (w && w + 8 + bw > 252) { rows++; w = bw; } else w += (w ? 8 : 0) + bw;
    }
    h += 10 + rows * 30 + (rows - 1) * 8;
  }
  return Math.min(900, Math.max(90, Math.ceil(h)));
}
/* Each export card's last state, by its call: 打开文件夹 knows which folder, and the card is drawn again after the click
   (Cindy holds the clicked button until the next card-update, at most 8 s: GHOST_CARD_ACTION_INFLIGHT_MS). */
const exportCards = new Map();
const pendingProblems = new Map();   // session → {text, problem}: what its task page is to show, from 复制问题信息 on a card
/* Cindy takes one card-update per call a second (the host's GHOST_CARD_MIN_INTERVAL_MS, 1000) and drops a faster one
   without saying so: a failure right after a progress update left 「正在导出 0%」 for good (MontClip#229 C2). So one
   card's updates go out at least CARD_GAP_MS apart; one that comes too soon waits, and only the newest state is sent. */
const CARD_GAP_MS = 1100;
const cardCooling = new Set(), cardHeld = new Map();   // calls inside their gap · the newest state waiting to go
function sendCard(callId, c) {
  exportCards.delete(callId); exportCards.set(callId, c);
  while (exportCards.size > 50) exportCards.delete(exportCards.keys().next().value);
  if (cardCooling.has(callId)) { cardHeld.set(callId, c); return Promise.resolve({ ok: true, held: true }); }
  // the gap is a timer, not a clock reading, so it is the same timer the rest of the follower runs on
  cardCooling.add(callId);
  setTimeout(() => {
    cardCooling.delete(callId);
    if (cardHeld.has(callId)) { const held = cardHeld.get(callId); cardHeld.delete(callId); sendCard(callId, held); }
  }, CARD_GAP_MS);
  const done = ['done', 'failed', 'cancelled', 'still', 'copyFailed'].includes(c.phase);
  return cindy.send({ type: 'card-update', callId, v: 2, state: done ? 'done' : 'working', html: exportCard(c), height: exportCardHeight(c) });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* Each Cindy task edits its own project. Cindy hands every tool call the task it came from (sessionContext); the
   engine has one project open at a time, so a call first makes sure it is this task's (the worker binds one at a time). */
const taskOf = (msg) => (msg && msg.args && msg.args.session_context && msg.args.session_context.session_id) || null;
async function forTask(msg) {
  const session = taskOf(msg);
  return session ? node('montclip/bind', { session }) : null;
}
/* The status card: what is ready, and — when this task has no editor tab — a button that opens it. */
/* The card button could not open the editor: JJ's plain sentence only (JJ v2: never the raw error on the card); the
   whole error goes to the log. */
function openEditorFailed(error, code) {
  logProblem(code || 'TASK_VIEW_FAILED', error);
  return '没能打开剪辑器。再点一次试试。';
}
/* 听写 on the status card (JJ's final words, 2026-11-05): the label and its hover hint, the state, and under an
   unfinished state a small line on what it is for. The plugin's pages are Chinese for now; the English is kept for when
   they follow the interface language. The model's size is the worker's modelMb: the manifest's bytes through the
   engine's own aboutMb (asr-status.js), so nothing here rounds or writes a size. */
var ASR_CARD = {   // var: the tests read it from main.js's own scope
  zh: { label: '听写', hint: '把说的话转成文字', ready: '已装好', model: (mb) => '还没装模型（约 ' + mb + ' MB）', engine: '还没装听写程序',
    modelNoSize: '还没装模型', unknown: '现在查不到', note: '做字幕、按说过的话找位置时要用；剪辑和导出不受影响。' },
  en: { label: 'Transcription', hint: 'Turns speech into text', ready: 'Installed', model: (mb) => 'Model not installed (about ' + mb + ' MB)',
    engine: 'Transcription program not installed', modelNoSize: 'Model not installed', unknown: 'Can\'t check right now',
    note: 'Needed for captions and for finding a moment by what was said. Editing and exporting still work.' },
};
const asrText = (lang) => ASR_CARD[lang === 'en' ? 'en' : 'zh'];
/* No manifest, no size (QQ, review of c97f275b): modelNoSize, its own sentence (JJ, 2026-11-06), never 「约 null MB」;
   a state the worker could not read says so (unknown) instead of a bare dash. */
function asrLine(a, lang) {
  const t = asrText(lang);
  if (!a) return t.unknown;
  if (a.engine && a.model) return t.ready;
  if (!a.engine) return t.engine;
  return typeof a.modelMb === 'number' && Number.isFinite(a.modelMb) ? t.model(a.modelMb) : t.modelNoSize;
}
/** The small line under an unfinished 听写 state, '' once installed (or when the state is not known). */
function asrNote(a, lang) { return a && !(a.engine && a.model) ? asrText(lang).note : ''; }
/* Which FFmpeg encodes an MP4 (H.264) export (node/lib.cjs h264Export). The download has no software H.264 encoder
   (libx264), only graphics-card ones (DD on #46), so without a usable one the user's own FFmpeg encodes every MP4 —
   the 导出工具 line alone hid that (europa, 2026-11-08). JJ's words (#46): only what is known — from PATH the engine
   does not say which program, and none is guessed; the settings file named it, which is not the same as the user
   choosing it. */
function mp4Line(h) {
  if (!h) return '现在查不到是哪个 ffmpeg';
  if (h.from === 'none') return '现在导不了 MP4（没有找到能用的编码工具）';
  if (h.from === 'bundled') return '用 MontClip 下载的 ffmpeg';
  const which = h.from === 'settings' ? (h.program ? '设置文件里指定的 ' + h.program + (h.version ? '（版本 ' + h.version + '）' : '') : '设置文件里指定的 ffmpeg')
    : h.from === 'path' ? '系统里找到的 ffmpeg（具体是哪一个，这里看不出来）' : h.from === 'env' ? '启动时指定的 ffmpeg'
    : '这台电脑自己的 ffmpeg（具体是哪一个，这里看不出来）';
  return '用' + which + '，不是 MontClip 下载的那份';
}
/** The program's file name only, for an agent: the folders it is in (the full path is on the card) stay here (QQ on #46). */
const programName = (p) => String(p).split(/[\\/]/).pop();
/** What an agent reads in montclip_status and when montclip_export starts: the card's facts with the program's name only,
 *  and a program and version only for the one the settings file names (none is guessed for another source). */
function mp4Export(h) {
  const o = Object.assign({}, h, h && h.program ? { program: programName(h.program) } : {}, { note: mp4Note(h) });
  if (!h || h.from !== 'settings') { delete o.program; delete o.version; }
  return o;
}
/* JJ (#46): so an agent tells the streamer in plain words, not the version strings, variable names or folders below.
   It names no source itself, so it can't contradict the fact before it (the old example did, for a bundled FFmpeg). */
const MP4_PLAIN = 'When you tell the streamer, say it in plain words and only as far as the fact above goes; don\'t name any other source for the FFmpeg, and don\'t read out version strings, environment variable names or folder names.';
/** The same in words for an agent. */
function mp4Note(h) { return mp4Fact(h) + ' ' + MP4_PLAIN; }
function mp4Fact(h) {
  if (!h) return 'Which FFmpeg encodes an MP4 (H.264) export could not be checked right now.';
  if (h.from === 'none') return 'MP4 (H.264) export: this computer has no H.264 encoder (the FFmpeg MontClip downloaded has no software H.264 encoder, and no graphics-card encoder or own FFmpeg with libx264 was found).';
  if (h.from === 'bundled') return 'MP4 (H.264) exports are encoded by the FFmpeg MontClip downloaded (' + h.encoder + ').';
  const which = h.from === 'settings' ? (h.program ? programName(h.program) + (h.version ? ' ' + h.version : '') + ', named in the settings file' : 'the FFmpeg named in the settings file')
    : h.from === 'path' ? 'the first FFmpeg with libx264 on PATH' : h.from === 'env' ? 'the FFmpeg named in MONTCLIP_EXTERNAL_FFMPEG' : "this computer's own FFmpeg";
  return 'MP4 (H.264) exports are encoded with libx264 by ' + which + ' — not the FFmpeg MontClip downloaded, which has no software H.264 encoder (libx264) and no usable graphics-card encoder here. ffmpeg:"downloaded" is only about that download (preview, probing, other formats).';
}
/** The status card's values, in order (the card and its height estimate read the same list). */
function statusRows(s, editorOpen) {
  const ff = { downloaded: '已装好', changed: '文件被改过，建议重新安装', missing: '还没装（导出、降噪要用）' }[s.ffmpeg] || s.ffmpeg;
  return [s.project || '—', editorOpen ? '已在这个任务里打开' : '没有打开', ff, mp4Line(s.mp4), asrLine(s.asr)];
}
const NOTE_STYLE = 'font-size:12px;line-height:1.45;color:var(--text-secondary,#6b6b66);margin-top:2px';
/** The card's height for the host's first frame (it then settles on the real one): padding, the title, each row by how
 *  many lines its value takes in the narrowest chat (280 px leaves ~118 px: 9 Chinese characters), and the button. */
function statusCardHeight(s, editorOpen) {
  // laid out the way the browser wraps it, 9 Chinese characters a line. A line may break before each Chinese character
  // or space, but a run of Latin letters, digits and signs (a path, a version) moves as a whole, an opening bracket
  // stays with what follows it and a closing one or a comma with what comes before — on the MP4 line (europa,
  // 2026-11-08) /usr/bin/ffmpeg（ and 5.1.9-0+deb12u1），took a line each where an even spread counted fewer.
  const W = (t) => [...t].reduce((m, c) => m + (/[\u2e80-\uffef]/.test(c) ? 1 : 0.55), 0);
  const lines = (v) => {
    let n = 1, cur = 0;
    for (const unit of String(v).match(/[（《“]*(?:[^\u2e80-\uffef\s]+|[\u2e80-\uffef]|\s)[）》”，。、：；！？]*/g) || []) {
      const w = W(unit);
      if (cur > 0 && cur + w > 9) { n++; cur = 0; if (/^\s+$/.test(unit)) continue; }
      if (w > 9) { const extra = Math.ceil(w / 9) - 1; n += extra; cur = w - 9 * extra; } else cur += w;
    }
    return n;
  };
  const rows = statusRows(s, editorOpen).reduce((n, v) => n + lines(v) * 20, 0);
  const note = asrNote(s.asr) ? Math.ceil(lines(asrNote(s.asr)) * 1.1) * 18 + 2 : 0;   // 12 px text: a few more characters a line
  // 〔下载听写程序和模型〕 under the 听写 value: two lines in the narrowest chat
  const asrButton = ASR_DOWNLOAD_ENABLED && s.asr && !(s.asr.engine && s.asr.model) ? 52 : 0;
  // the sentence under 「没有打开」 (#65), 12 px like the 听写 note
  const closedNote = editorOpen ? 0 : Math.ceil(lines(EDITOR_CLOSED.zh) * 1.1) * 18 + 2;
  return Math.min(900, Math.max(120, 24 + 26 + rows + note + asrButton + closedNote + (editorOpen ? 0 : 42) + 6));
}
function statusCard(s, editorOpen) {
  // one width for every label (DD on #7: 「听写（语音转文字）」 was wider than the old min-width and pushed its value out of
  // the column, and wrapped at 280 px), so the values form one column; a line's small note and its button sit under its
  // value, in that column. A value with no place to break (a Windows path: \ is not one) wraps anywhere instead of
  // pushing the card past a narrow chat (VV on #46)
  const row =(k, v, { hint = '', note = '', extra = '' } = {}) => '<div style="display:flex;gap:10px"><span style="color:var(--text-secondary,#6b6b66);width:9.5em;flex:none;white-space:nowrap"' +
    (hint ? ' title="' + esc(hint) + '"' : '') + '>' + esc(k) + '</span><span style="min-width:0;overflow-wrap:anywhere">' + esc(v) + (note ? '<div style="' + NOTE_STYLE + '">' + esc(note) + '</div>' : '') +
    (extra ? '<div style="margin-top:4px">' + extra + '</div>' : '') + '</span></div>';
  const ff = { downloaded: '已装好', changed: '文件被改过，建议重新安装', missing: '还没装（导出、降噪要用）' }[s.ffmpeg] || s.ffmpeg;
  return '<div style="padding:12px 14px;color:var(--text-primary,#1a1a1a);font:13px/1.5 system-ui,sans-serif">' +
    '<div style="font-weight:600;margin-bottom:6px">MontClip</div>' +
    row('项目', s.project || '—') + row('剪辑器', editorOpen ? '已在这个任务里打开' : '没有打开', editorOpen ? {} : { note: EDITOR_CLOSED.zh }) + row('导出工具（ffmpeg）', ff) + row('MP4 导出', mp4Line(s.mp4)) +
    // the 听写 line, with the way to the download on it while something is missing (also the way back after 〔先不用〕)
    row(asrText().label, asrLine(s.asr), { hint: asrText().hint, note: asrNote(s.asr), extra: ASR_DOWNLOAD_ENABLED && s.asr && !(s.asr.engine && s.asr.model)
      ? '<button data-ghost-action="install-asr" style="font:inherit;padding:1px 10px;border-radius:6px;border:1px solid var(--border,#ccc);background:transparent;color:inherit">' + esc(ASR_TEXT.zh.button) + '</button>' : '' }) +
    (editorOpen ? '' : '<div style="margin-top:10px"><button data-ghost-action="open-editor" style="font:inherit;padding:5px 12px;border-radius:6px;border:0;background:var(--accent,#4b3fd6);color:#fff">在这个任务里打开剪辑器</button></div>') +
    '</div>';
}

/* Exports answer at once and are followed by the card (JJ's P2 rule, MontClip-Cindy#3): Cindy gives a plugin tool call at most 330 s
   (`ghost tool call timed out … totalMs: 330001` in europa's log, 2026-11-05) and an export of a long edit takes longer.
   So montclip_export answers at once with the job, and the same tool reports it ({job}) or stops it ({cancel}).
   A follower here polls the engine, keeps the call's card up to date (a 'working' card stays open across calls), and
   once the engine has finished the file — renamed from .part into place; the engine's job is not done before that —
   copies it into the chosen folder. Only then is the export done. */
const ENDED = ['done', 'failed', 'cancelled', 'copyFailed'];
const exportFollows = new Map();   // job id → follower
const NODE_MISSES = 20;            // the engine not answering for ~30 s in a row
function followExport(job, ctx) {
  const f = { id: job.id, session: ctx.session || null, callId: ctx.callId, folder: ctx.folder || null, dir: ctx.dir || null,
    again: ctx.again || null, phase: 'running', progress: job.progress || 0, files: null, report: null, failure: null };
  exportFollows.set(f.id, f);
  while (exportFollows.size > 50) exportFollows.delete(exportFollows.keys().next().value);
  f.finished = runFollow(f, job).catch((e) => {
    logProblem(e.code, e.message);
    f.phase = 'failed'; f.failure = { phase: 'failed', stage: 'job', code: e.code, reason: e.message, again: f.again };
    sendCard(f.callId, f.failure);
  });
  return f;
}
async function runFollow(f, job) {
  let misses = 0;
  while (job.status === 'pending' || job.status === 'running') {
    await sleep(1500);
    try { job = await node('montclip/export-job', { id: f.id, session: f.session }); misses = 0; }
    catch (e) {
      // the engine has forgotten the job (it restarted): the export is gone with it
      if (e.code === 'NO_JOB' || ++misses >= NODE_MISSES) throw Object.assign(new Error(e.message), { code: e.code === 'NO_JOB' ? 'NO_JOB' : 'NODE_REQUEST_FAILED' });
      continue;
    }
    f.progress = job.progress || 0;
    sendCard(f.callId, { phase: 'running', progress: f.progress, folder: f.folder });
  }
  if (job.status === 'cancelled') { f.phase = 'cancelled'; await sleep(1000); sendCard(f.callId, { phase: 'cancelled' }); return; }
  if (job.status !== 'done') {
    logProblem(job.code || 'EXPORT_FAILED', job.error);
    f.phase = 'failed';
    f.failure = { phase: 'failed', stage: 'job', code: job.code, progress: job.progress, reason: job.error || job.status, again: f.again };
    await sleep(1000); sendCard(f.callId, f.failure);
    return;
  }
  const outs = job.result && Array.isArray(job.result.outputs) ? job.result.outputs : [];
  f.report = outs.map((o) => exportReportText(o.report)).filter(Boolean);
  if (f.dir) {
    f.phase = 'copy';
    sendCard(f.callId, { phase: 'copy', folder: f.folder });
    try { f.files = (await node('montclip/export-deliver', { id: f.id, dir: f.dir, session: f.session }, { timeoutMs: 60000, maxTotalMs: 900000 })).files; }
    catch (e) {
      await sleep(1000); logProblem(e.code, e.message);
      f.phase = 'copyFailed'; f.failure = { phase: 'copyFailed', code: e.code, reason: e.message, job: f.id };
      sendCard(f.callId, f.failure);
      return;
    }
  } else f.files = outs.filter((o) => o.ok).map((o) => ({ name: o.file })).concat(outs.length ? [] : [{ name: String(job.src || '').split('/').pop() }]);
  f.phase = 'done';
  await sleep(1000);
  sendCard(f.callId, { phase: 'done', folder: f.folder, dir: f.dir, job: f.id, files: f.files, note: f.report.join('\n') });
}
/** What montclip_export says about a follower: done only once the file is in its folder. A copy into the folder that
 *  failed is failed (phase copyFailed, copied:false): the engine finished the file, but it is not where the user asked. */
function exportView(f) {
  const status = f.phase === 'copyFailed' ? 'failed' : ENDED.includes(f.phase) ? f.phase : 'running';
  const o = { job: f.id, status, progress: Math.round(f.progress * 100) / 100, phase: f.phase };
  if (f.phase === 'done') return Object.assign(o, { files: (f.files || []).map((x) => String(x.name || x.file || '').split(/[\/]/).pop()), report: f.report || [] });
  if (f.phase === 'failed' || f.phase === 'copyFailed') return Object.assign(o, f.phase === 'copyFailed' ? { copied: false, engineStatus: 'done' } : {}, plainFailure(f.failure));
  if (f.phase === 'cancelled') return o;
  // the owner (MontClip-Cindy#53, 2026-11-09): promise nothing about switching away — in Cindy the export is drawn in
  // this task's editor tab; whether it stops if she switches away is not verified (#53)
  return Object.assign(o, { hint: 'The export has started and its card shows the progress. In Cindy it is drawn in this task\'s ' +
    'MontClip editor tab: keep that tab in this task until the card says it is done, and do not tell the streamer she can ' +
    'leave it or that it will finish anyway. If she asks, say exactly: "导出要在这个任务的 MontClip 剪辑器页签里做完，请先别关掉它；切走的话我没法保证不会中断。" Check it with the plugin\'s own montclip_export {job:"' + f.id +
    '"}, called directly (it answers at once); it is done when status is "done". Stop it with the plugin\'s own montclip_export {cancel:"' + f.id + '"}.' });
}

/* #56: what each reason means, for the agent. Facts only: what the worker saw, not a guess at the cause. */
const EDITOR_WHY = {
  NO_TICKET_REQUESTED: 'No editor page has asked for the ticket of this task since the plugin started: the editor view did not load in this task. Asking Cindy to open it returning ok does not mean it was shown.',
  TICKET_ISSUED_NOT_BOUND: 'An editor page asked for and was given the ticket of this task, but no editor is connected for this task now: it did not finish connecting, or it was closed or is in the background.',
  TICKET_REFUSED_BY_ENGINE: 'An editor page asked for the ticket of this task and the engine refused to register one.',
};

/* The editor is not open in this task (MontClip-Cindy#65): what to do next, in JJ's final wording (issuecomment-6758888810),
   word for word. zh is what the streamer reads on the status card and what the assistant may say to her; en is for the
   assistant to relay. The code NO_EDITOR stays. Not said, on purpose (PG 6758902002): that nothing was lost. tools is for
   the assistant only and is not part of JJ's sentence. */
const EDITOR_CLOSED = {
  zh: '剪辑器现在没打开，撤销、预览、定位这些暂时用不了。请在电脑上的 Cindy 窗口里点开这个任务，剪辑器就会连上。剪的时候先别切到别的任务，切走它会断开。',
  en: "The editor is not open right now, so undo, preview and locate can't run yet. Ask the streamer to open this task in the Cindy window on her computer; the editor connects once it is showing. While editing, she should stay on this task, because switching to another task disconnects it.",
  tools: 'montclip_open_task_view asks Cindy to open the editor in this task. Without the editor, go back to an earlier version with montclip_versions.',
};
/** An editor command's answer, with the sentence added when the reason is that no editor is open. */
function withEditorHint(r) {
  return r && r.code === 'NO_EDITOR' ? { ...r, note: EDITOR_CLOSED.en, sayToStreamer: EDITOR_CLOSED.zh, tools: EDITOR_CLOSED.tools } : r;
}

/* #81 (JJ's wording, issuecomment-6815344277): a switch under a running export is refused unless the streamer said to
   interrupt it. The AI gets the facts in English and must not promise the export carries on; she gets one sentence. */
const EXPORT_RUNNING = {
  zh: '现在正在导出视频，这时候换项目会把导出中断。要等导出完成再换，还是现在中断导出、马上换？',
  en: "A video export is running on this computer, so the project was NOT switched. Do not tell the streamer the export will keep running after a switch. Ask her whether to wait for the export to finish, or to stop it and switch now. Only if she says to stop it, call again with the confirmation option named in this tool's description.",
  tools: 'montclip_projects {action, id, interruptExport: true} switches after she said to interrupt the export. That option is the plugin\'s; never pass it unless she said to stop the export.',
  tool: 'While a video export is running this refuses to switch projects and answers EXPORT_RUNNING (do not claim the export carries on). Only after the streamer says to interrupt it, call again with interruptExport:true in args.',
  // JJ's revision on #82 (06:06Z): at the moment of this receipt the old page's export may still be running, so this
  // says only what is certain. It replaces the sentence in 6815344277.
  switched: '已经换了项目。刚才正在导出的视频可能没有导完，需要的话请重新导出。',
  switchedNote: "The project was switched at the streamer's request. The export that was running may have been stopped by the switch, or may not have stopped yet. Do not tell her it was interrupted, that it finished, or that it is still running. If she needs the video, ask her to export it again.",
};
/* The same rule node/lib.cjs:97 applies before it switches: open always; new unless open:false; duplicate only with
   open:true. State and execution must judge alike (QQ final review, #82). */
function switchesProject(args) {
  const a = args || {};
  return a.action === 'open' || (a.action === 'new' ? a.open !== false : !!a.open);
}
const HANDLERS = {
  async montclip_status(args, msg) {
    const bound = await forTask(msg).catch(() => null);
    const s = await node('montclip/start');
    let editor = null;
    try { editor = await node('montclip/ui', { cmd: 'state', session: taskOf(msg) }); } catch (e) { editor = { error: String(e.message) }; }
    const open = !!(editor && editor.status === 200);
    let why = null;
    if (!open) try { why = await node('montclip/editor-trace', { session: taskOf(msg) }); } catch (e) { why = null; }
    let asr = null;
    try { asr = await node('montclip/asr-status'); } catch (e) { asr = null; }
    const mp4 = await node('montclip/h264', {}, { timeoutMs: 20000 }).catch(() => null);
    const card = { ffmpeg: s.ffmpeg, project: bound && bound.name, asr, mp4 };
    cindy.send({ type: 'card-update', callId: msg.callId, v: 2, html: statusCard(card, open), height: statusCardHeight(card, open) });
    return { engine: publicStart(s), mp4Export: mp4Export(mp4), transcription: asr ? { engine: asr.engine, model: asr.model, punctuation: asr.punct,
      note: asr.engine && asr.model ? 'montclip_transcribe works here.' : 'Not installed here: montclip_transcribe will say so. MontClip never fetches the engine or the model by itself; do not try to.' } : null,
      editorTab: editor && editor.status === 200 ? editor
      : { open: false, ...(why ? { why: { ...why, meaning: EDITOR_WHY[why.code] || null } } : {}),
        note: EDITOR_CLOSED.en, sayToStreamer: EDITOR_CLOSED.zh, tools: EDITOR_CLOSED.tools } };
  },
  async list_tools(args) {
    const tools = await engineTools();
    if (!args.category) {
      const counts = {};
      for (const t of tools) counts[categoryOf(t.name)] = (counts[categoryOf(t.name)] || 0) + 1;
      return { categories: Object.entries(counts).map(([category, count]) => ({ category, count })), hint: 'list_tools({category}) returns each operation with its parameters and the category RULES.' };
    }
    const list = tools.filter((t) => categoryOf(t.name) === args.category);
    for (const t of list) if (t.name === 'montclip_projects') t.note = EXPORT_RUNNING.tool;
    if (!list.length) return { error: 'unknown category', categories: Object.keys(CATEGORIES).concat('other') };
    return { category: args.category, rules: RULES[args.category] || '', tools: list };
  },
  async call_tool(args, msg) {
    // The worker binds and submits atomically; a separate bind would wait behind unrelated work.
    const tools = await engineTools();
    const name = String(args.name || '');
    const tool = tools.find((t) => t.name === name);
    if (!tool) return { error: 'unknown operation ' + name, available: tools.map((t) => t.name), hint: 'list_tools({category}) shows each one with its parameters.' };
    let call = args.args || {};
    // #81: interruptExport is the plugin's own confirmation; it never reaches the engine.
    let interrupted = false;

    if (name === 'montclip_projects' && call.interruptExport !== undefined) {
      if (call.interruptExport === true) interrupted = true;
      const { interruptExport, ...rest } = call; call = rest;
    }
    // the engine's export waits for the file by default, longer than Cindy lets a tool call run (330 s): here it answers
    // with the job at once, and the engine's montclip_export {job} (through call_tool) reports it (P2, as the plugin's own montclip_export does)
    if (name === 'montclip_export' && call.job == null && call.cancel == null) call = Object.assign({}, call, { wait: false });
    try {
      // #81: a project switch stops an export drawn in the editor. Ask before switching; only her confirmation goes on.
      if (name === 'montclip_projects' && switchesProject(call) && !interrupted) {
        let active = null;
        try { active = await node('montclip/export-active', { session: taskOf(msg) }); } catch (e) { active = null; }
        if (active && active.known === true && active.active > 0)
          return { code: 'EXPORT_RUNNING', note: EXPORT_RUNNING.en, sayToStreamer: EXPORT_RUNNING.zh, tools: EXPORT_RUNNING.tools };
      }
      const result = await node('montclip/call', { session: taskOf(msg), name, arguments: call }, { timeoutMs: 60000, maxTotalMs: 900000 });
      if (name === 'montclip_projects' && result.projectSwitched && taskOf(msg)) {
        channel.postMessage({ type: 'task-project-switched', session: taskOf(msg), project: result.projectSwitched, confirmed: interrupted });
      }
      const { projectSwitched, ...answer } = result;
      if (interrupted && projectSwitched) { answer.sayToStreamer = EXPORT_RUNNING.switched; answer.note = EXPORT_RUNNING.switchedNote; }

      return answer;
    } catch (e) {
      return { error: String(e.message), inputSchema: tool.inputSchema, rules: RULES[categoryOf(name)] || '' };
    }
  },
  async montclip_undo(args, msg) { await forTask(msg); return withEditorHint(await node('montclip/ui', { session: taskOf(msg), cmd: 'undo' })); },
  async montclip_redo(args, msg) { await forTask(msg); return withEditorHint(await node('montclip/ui', { session: taskOf(msg), cmd: 'redo' })); },
  async montclip_seek(args, msg) { await forTask(msg); return withEditorHint(await node('montclip/ui', { session: taskOf(msg), cmd: 'seek', t: Number(args.t) })); },
  /* Export, and save the file into a folder the user picks in the system dialog (folder:"default" keeps it in the
     MontClip data folder's exports/). It answers as soon as the export has started, with its job; progress shows on
     this call's card, and montclip_export {job} reports it (see followExport). Asked again while this task's export is
     still running, it answers with that one instead of starting a second. */
  async montclip_export(args, msg) {
    if (args.cancel != null) {
      const id = String(args.cancel), f = exportFollows.get(id);
      await node('montclip/export-cancel', { id, session: taskOf(msg) });
      return f ? Object.assign(exportView(f), { cancelling: true }) : { job: id, cancelling: true };
    }
    if (args.job != null) {
      const id = String(args.job), f = exportFollows.get(id);
      if (f && f.session !== taskOf(msg)) throw Object.assign(new Error('这次导出属于另一个任务，请回到原任务查看。'), {code:'EXPORT_TASK_MISMATCH'});
      if (f) return exportView(f);
      // not followed here (the plugin was reloaded): what the engine knows; a file it finished stays in exports/. Whether
      // it was also copied into a folder the user picked is not known here, so a finished job is "exported", never "done"
      let job;
      try { job = await node('montclip/export-job', {id, session: taskOf(msg)}); }
      catch (e) { if (e.code !== 'NO_JOB') throw e; const c = {phase:'failed',code:'NO_JOB',job:id}; sendCard(msg.callId,c); return {job:id,status:'failed',...plainFailure(c)}; }
      const o = { job: id, status: job.status === 'pending' ? 'running' : job.status, progress: job.progress || 0, phase: job.status };
      if (job.status === 'done') Object.assign(o, { status: 'exported', copied: null, engineStatus: 'done',
        hint: 'The file is finished in the MontClip data folder\'s exports/. MontClip was reloaded while it was exporting, so whether it was also saved into the folder the user picked is not known: ask the user to look in that folder; if it is not there, it is in exports/, or export again.' });
      if (job.status === 'failed') { logProblem(job.code || 'EXPORT_FAILED', job.error); Object.assign(o, plainFailure({ phase: 'failed', stage: 'job', code: job.code, progress: job.progress, reason: job.error })); }
      return o;
    }
    // MontClip#383 (PG, 2026-12-03): the engine's export is also called montclip_export now, reached through call_tool, and
    // only that one cuts a part of the timeline or a quick sample. Called directly with start / end / preview this tool
    // used to ignore them and export the whole edit after a folder dialog: it refuses before anything happens instead.
    if (['start', 'end', 'preview'].some((k) => Object.prototype.hasOwnProperty.call(args, k))) {
      throw Object.assign(new Error('The plugin\'s own montclip_export (called directly) exports the whole timeline or IN–OUT into a folder the user picks; ' +
        'it does not take start / end / preview. Nothing was started and no dialog was shown. For a part of the timeline or a quick sample, ' +
        'use the engine\'s export instead: call_tool({name:"montclip_export", args:{start, end, preview:true}}) — it writes into the MontClip data folder ' +
        '(exports/, a preview:true sample into previews/) without a dialog.'), { code: 'EXPORT_PART_VIA_CALL_TOOL' });
    }
    const callId = msg.callId, session = taskOf(msg);
    const running = [...exportFollows.values()].find((f) => f.session === session && !ENDED.includes(f.phase));
    if (running) return Object.assign(exportView(running), { already: true });
    const bound = await forTask(msg);
    const again = { args, msg: { args: msg.args, session_context: msg.session_context } };   // 重试 runs the same export
    let folder = null, dir = null;
    if (args.folder !== 'default') {
      if (typeof cindy.pick !== 'function') return { error: 'This Cindy cannot show a folder dialog for plugins; update Cindy, or pass folder:"default".', code: 'HOST_TOO_OLD' };
      sendCard(callId, { phase: 'pick' });
      const picked = await cindy.pick({ mode: 'directory', title: '选择 MontClip 导出到哪个文件夹', callId });
      if (!picked || !picked.ok || !picked.path) {
        await sleep(1000);
        sendCard(callId, { phase: 'cancelled' });
        return { cancelled: true, code: (picked && picked.errorCode) || 'CANCELLED' };
      }
      folder = picked.name || 'folder'; dir = picked.path;
    }
    await sleep(1000);
    sendCard(callId, { phase: 'start', folder });
    let job;
    try { job = await node('montclip/export-start', { session, expectedProject: bound && bound.project, dir, range: args.range, preset: args.preset, profile: args.profile, outputs: args.outputs }); }
    catch (e) {
      await sleep(1000); logProblem(e.code, e.message);
      const c = { phase: 'failed', stage: 'start', code: e.code, reason: e.message, again };
      sendCard(callId, c); return plainFailure(c);
    }
    const f = followExport(job, { session, callId, folder, dir, again });
    // which FFmpeg encodes an MP4 here, as the export starts (the engine's job does not say which program it ran)
    const mp4 = await node('montclip/h264', {}, { timeoutMs: 20000 }).catch(() => null);
    return Object.assign(exportView(f), { mp4Export: mp4Export(mp4) });
  },
  /* Only when the user agreed to the download (about 160 MB). */
  async montclip_install_ffmpeg() { return installFfmpeg(); },
  /* Transcription's engine and model: the user is asked in the host's confirm box first; a no downloads nothing. */
  ...(ASR_DOWNLOAD_ENABLED ? { async montclip_install_asr() { return installAsr(); } } : {}),
  /* Open (or focus) the editor as this task's own tab in the task's right sidebar. */
  async montclip_open_task_view(args, msg) {
    if (typeof cindy.taskView !== 'function') return { error: 'This Cindy has no task views; update Cindy.' };
    const session = args.sessionId ? String(args.sessionId) : taskOf(msg);   // the task the chat is in, not whichever is in front
    return cindy.taskView(session ? { sessionId: session } : {});
  },
};

cindy.onHostMessage(async function (msg) {
  if (msg.type === 'event' && msg.name === 'download-progress') { onDownloadProgress(msg.data); return; }
  // the status card's button: a real click in the card, in its own task
  if (msg.type === 'event' && msg.name === 'card-action' && msg.actionId === 'open-editor') {
    const r = typeof cindy.taskView === 'function' ? await cindy.taskView(msg.sessionId ? { sessionId: msg.sessionId } : {}) : { ok: false, errorCode: 'HOST_TOO_OLD' };
    cindy.send({ type: 'card-update', callId: msg.callId, v: 2, height: 90,
      html: '<div style="padding:12px 14px;color:var(--text-primary,#1a1a1a);font:13px/1.5 system-ui,sans-serif">' +
        (r && r.ok ? '剪辑器已在右侧栏打开。' : openEditorFailed(r && (r.message || r.errorCode), r && r.errorCode)) + '</div>' });
    return;
  }
  // 下载听写程序和模型 on the status card: a real click; installAsr still asks in the host's confirm box first
  if (msg.type === 'event' && msg.name === 'card-action' && msg.actionId === 'install-asr') {
    const r = await installAsr();
    const say = esc(asrResultText(r, 'zh'));   // never the code: that is the agent's, and the copy line's
    cindy.send({ type: 'card-update', callId: msg.callId, v: 2, height: 90,
      html: '<div style="padding:12px 14px;color:var(--text-primary,#1a1a1a);font:13px/1.5 system-ui,sans-serif">' + say + '</div>' });
    return;
  }
  // 打开文件夹 on an export card: the worker opens it, and only the exports folder or the folder that export went into
  // 重试 / 下载并安装 / 换个文件夹 on an export card (JJ v2's buttons): real clicks in the card, in its own task
  // 复制问题信息 on an export card: the card cannot copy, so open this task's MontClip page and show it there (JJ v2,
  // Deja 2026-11-04). The raw error goes only from this logic page to that page, on this computer.
  if (msg.type === 'event' && msg.name === 'card-action' && msg.actionId === 'retry-delivery') {
    const c = exportCards.get(msg.callId);
    if (!c || c.phase !== 'still' || !c.job) return;
    sendCard(msg.callId, { phase: 'running', folder: c.folder });
    try {
      const job = await node('montclip/export-job', { id: c.job, session: msg.sessionId || null });
      await followExport(job, { ...c, session: msg.sessionId || null, callId: msg.callId }).finished;
    } catch (e) {
      logProblem(e.code, e.message);
      sendCard(msg.callId, e.code === 'NO_JOB' ? {phase:'failed',code:'NO_JOB',job:c.job} : c);
    }
    return;
  }
  if (msg.type === 'event' && msg.name === 'card-action' && msg.actionId === 'copy-problem') {
    const c = exportCards.get(msg.callId);
    if (!c || !hasRaw(c) || !msg.sessionId) return;
    const shown = { session: String(msg.sessionId), text: plainFailure(c).error, problem: { code: c.code || 'EXPORT_FAILED', error: String(c.reason) } };
    pendingProblems.set(shown.session, shown);
    if (typeof cindy.taskView === 'function') await cindy.taskView({ sessionId: shown.session, focus: true });
    channel.postMessage(Object.assign({ type: 'show-problem' }, shown));   // a page already open shows it now
    sendCard(msg.callId, c);   // draw the card again, so Cindy lets go of the button
    return;
  }
  if (msg.type === 'event' && msg.name === 'card-action' && ['retry', 'install-ffmpeg', 'pick-again'].includes(String(msg.actionId))) {
    const c = exportCards.get(msg.callId);
    if (!c) return;
    try {
      if (msg.actionId === 'install-ffmpeg') {
        const r = await installFfmpeg();
        if (r.error) { sendCard(msg.callId, Object.assign({}, c, { installFailed: true })); return; }   // the log has it
      }
      if ((msg.actionId === 'retry' || msg.actionId === 'install-ffmpeg') && c.again)   // 装好以后会接着做
        await HANDLERS.montclip_export(c.again.args, Object.assign({}, c.again.msg, { callId: msg.callId }));
      if (msg.actionId === 'pick-again' && c.job) {
        const picked = await cindy.pick({ mode: 'directory', title: '选择 MontClip 导出到哪个文件夹', callId: msg.callId });
        if (!picked || !picked.ok || !picked.path) { sendCard(msg.callId, c); return; }   // closed: the card as it was
        const folder = picked.name || 'folder';
        sendCard(msg.callId, { phase: 'copy', folder });
        try {
          const files = (await node('montclip/export-deliver', { id: c.job, dir: picked.path, session: msg.sessionId || null }, { timeoutMs: 60000, maxTotalMs: 900000 })).files;
          await sleep(1000);
          sendCard(msg.callId, { phase: 'done', folder, dir: picked.path, job: c.job, files });
        } catch (e) { logProblem(e.code, e.message); await sleep(1000); sendCard(msg.callId, { phase: 'copyFailed', code: e.code, reason: e.message, job: c.job }); }
      }
    } catch (e) { logProblem(e.code, e.message); sendCard(msg.callId, c); }
    return;
  }
  if (msg.type === 'event' && msg.name === 'card-action' && /^open-folder:(picked|exports)$/.test(String(msg.actionId))) {
    const c = exportCards.get(msg.callId);
    if (!c) return;
    // the worker is told which export (its job id), never a path; it looks up where that export went
    const ask = msg.actionId === 'open-folder:picked' ? (c.phase === 'done' && c.dir && c.job ? { job: c.job, session: msg.sessionId || null } : null) : { folder: 'exports' };
    let openFailed = null;
    try {
      if (!ask) throw Object.assign(new Error('this export was not saved into a folder of its own'), { code: 'NO_FOLDER' });
      await node('montclip/open-folder', ask);
    } catch (e) { openFailed = { code: e.code, message: e.message }; logProblem(e.code, e.message); }
    sendCard(msg.callId, Object.assign({}, c, { openFailed }));
    return;
  }
  if (msg.type !== 'tool-call') return;
  const fn = Object.prototype.hasOwnProperty.call(HANDLERS, msg.tool) ? HANDLERS[msg.tool] : null;
  if (!fn) { await cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: 'TOOL_NOT_FOUND', message: msg.tool }); return; }
  try {
    const result = await fn(msg.args || {}, msg);
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result });
  } catch (e) {
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: e.code || 'FAILED', message: String(e.message || e) });
  }
});

/* Pages ↔ logic page. A page posts {reqId, type}; the answer carries the same reqId. Pages resend until answered,
   so a request that repeats is answered again, not run again. */
// the phone's own channel (the phone editor, at the end of this file); made first, so the desktop pages' channel stays the last one made
let mobileChannel = null;
try { mobileChannel = new BroadcastChannel('montclip-mobile'); } catch (e) { mobileChannel = null; }
const channel = new BroadcastChannel('montclip');
const answered = new Map();
channel.onmessage = async (e) => {
  const m = e.data || {};
  if (!m.reqId || m.answer) return;
  if (answered.has(m.reqId)) { const a = answered.get(m.reqId); if (a) channel.postMessage(a); return; }
  answered.set(m.reqId, null);
  let a;
  try {
    if (m.type === 'editor') { const s = await node('montclip/start'); a = { origin: s.origin, url: s.url }; }
    else if (m.type === 'bind') a = await node('montclip/bind', { session: String(m.session || '') });
    else if (m.type === 'export-active') a = await node('montclip/export-active', { session: String(m.session || ''), takeProof: m.takeProof === true });
    else if (m.type === 'editor-ticket') a = await node('montclip/editor-ticket', { session: String(m.session || '') });
    else if (m.type === 'ffmpeg-state') a = await node('montclip/ffmpeg-spec');
    else if (m.type === 'overview') a = await node('montclip/overview');
    // the settings page's switch for the phone preview (this channel is not given to the phone page)
    else if (m.type === 'mobile-preview-setting') {
      const r = await node('montclip/mobile-preview-setting', typeof m.on === 'boolean' ? { on: m.on } : {});
      scheduleMobileSweep(r && r.nextExpiryAt);
      a = { on: r.on === true, released: await releaseMedia(r.release) };
    }
    // the main view's button: open that task's editor tab and go to the task (Cindy checks it follows a real click)
    else if (m.type === 'open-task') {
      // An invalid explicit project task must never fall back to the foreground task.
      if (typeof m.session !== 'string' || !m.session.trim() || m.session !== m.session.trim()) a = { ok: false, errorCode: 'INVALID_REQUEST' };
      else a = typeof cindy.taskView === 'function' ? await cindy.taskView({ sessionId: m.session, focus: true }) : { ok: false, errorCode: 'HOST_TOO_OLD' };
    }
    else if (m.type === 'ffmpeg-install') a = await installFfmpeg();   // the banner's button: the user's own click
    // the main view's 打开文件夹: always MontClip's exports folder — a page never names a path
    else if (m.type === 'open-folder') a = await node('montclip/open-folder', { folder: 'exports' });
    // the task page opened by 复制问题信息 asks what to show (once: a later load shows nothing)
    else if (m.type === 'problem') { const p = pendingProblems.get(String(m.session || '')); pendingProblems.delete(String(m.session || '')); a = p ? { shown: p } : { shown: null }; }
    else a = { error: 'unknown request ' + m.type };
  } catch (err) { a = { error: String(err.message || err), code: err.code || null, ...(err.messageEn ? { errorEn: err.messageEn } : {}) }; }
  a = Object.assign({ reqId: m.reqId, answer: true }, a);
  answered.set(m.reqId, a);
  if (answered.size > 200) answered.delete(answered.keys().next().value);
  channel.postMessage(a);
};

/* ── The phone editor (MontClip-Cindy#125, ADR-006) ──
   Cindy's phone app shows mobile/panel.html in an isolated WebView and bridges one BroadcastChannel to this page:
   'montclip-mobile' (ghost.json mobile.channels). It is a channel of its own on purpose — the 'montclip' channel
   above hands the editor's address with its session token to the plugin's desktop pages, and no phone page may ask
   for that. A phone request is {requestId, type, …}; only the types in MOBILE_REQUESTS exist. It can name a task that
   already has a project, times on the timeline, and one of two export presets — never a path, a project it picks, a
   tool or its arguments. The answer carries the same requestId; a request that repeats is answered again, not run
   again (the page resends until it hears back, and the host may deliver late).
   The sentences below are drafts (zh), waiting for JJ. A raw error never goes to the phone: its code and one of
   these sentences do; the log gets the code and the request type only. */
const MOBILE_TEXT = {
  NO_SUCH_TASK: '这个任务的项目找不到了，可能已经删掉。回到项目列表再选一次。',
  EXPORT_RUNNING_ELSEWHERE: '电脑正在导出另一个项目，现在换过来会打断它。等它导完再打开这个项目。',
  EXPORT_JOB_CHANGED: '导出任务已变更，这次没有停止任何导出。请核对最新进度后再操作。',
  DESKTOP_UNSAVED_CHANGES: '电脑上还有没保存的改动，这次剪切没有写入。请先在电脑上保存，再在手机刷新后重试。',
  PROJECT_CHANGED: '这个任务换了项目。回到项目列表重新打开。',
  STALE: '电脑上刚改过这个项目，手机上看到的已经不是最新的。已经重新读取，请再剪一次。',
  STALE_REVISION: '项目刚有改动。手机正在重新读取，请确认当前时间线后再操作。',
  CUT_MISMATCH: '这次手机剪切已不能撤销或重做，请查看当前时间线。',
  BAD_RANGE: '入点和出点要在时间线里面，而且出点要在入点后面。',
  NO_CHECKPOINT: '没能先存下一个版本，所以没有剪。再试一次。',
  CUT_REFUSED: '这一段没有剪掉，项目没有改动。可能是轨道锁住了；在电脑上看一下再试。',
  NOTHING_TO_UNDO: '没有可以撤销的手机剪切。',
  NOTHING_TO_REDO: '没有可以重做的手机剪切。',
  CHANGED_SINCE: '这次剪切之后项目又改过，手机上撤销不了。在电脑的剪辑器里撤销，或者让 AI 用版本记录恢复。',
  RESTORE_FAILED: '没能恢复到剪之前的版本，项目没有改动。再试一次。',
  EMPTY_TIMELINE: '时间线上还没有片段，没有可以预览的。',
  PREVIEW_TOO_LARGE: '这段预览太大，传不到手机上。把播放头移到别处再试。',
  PREVIEW_OFF: '手机音画预览默认关闭。请在电脑端 MontClip 面板或 Cindy 插件页 → MontClip → 设置里打开「允许把预览小样送到手机」。',
  EDIT_DISABLED: '手机剪切、撤销和重做在写入端保护通过前暂时停用；请在电脑剪辑器里操作。',
  NOT_A_PREVIEW: '这段预览已经不在了。再点一次「生成预览」。',
  DEPOSIT_FAILED: '预览做好了，但没能交给 Cindy 传到手机。再点一次「生成预览」。',
  DATA_DIR_IN_USE: null,   // the engine's own sentence (DATA_DIR_IN_USE_TEXT)
  OTHER: '这一步没有做成，项目没有改动。再试一次；还不行，在电脑上打开 MontClip 看一下。',
};
const MOBILE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const mobileTask = (m) => { if (typeof m.session !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(m.session)) throw Object.assign(new Error('a task is required'), { code: 'NO_SUCH_TASK' }); return m.session; };
/** A job that ended without its file, in the export card's own plain words. */
function mobileFailure(code, reason, stage, progress) {
  logProblem(code || 'EXPORT_FAILED', 'phone request'); // the code only: the engine's own words may name a file
  return plainFailure({ phase: 'failed', stage, code, reason: mobileReason(code, reason), progress }).error;
}
/* plainFailure reads the engine's words only to tell which written sentence fits — except for EXPORT_AUDIO_FAILED,
   where it would say them: the phone gets the written sentence there too. */
const mobileReason = (code, reason) => (code === 'EXPORT_AUDIO_FAILED' ? '' : reason);
function mobileExportArgs(m) {
  const session = mobileTask(m);
  if (typeof m.project !== 'string' || !m.project.trim()) {
    throw Object.assign(new Error('project required'), { code: 'PROJECT_CHANGED' });
  }
  return { session, expectedProject: m.project };
}
function mobileExportView(x, expectedProject) {
  // A task can be rebound while the previous project's export is still on disk.
  if (x.status === 'none' || x.project !== expectedProject) return { status: 'none' };
  const o = { job: x.job || null, status: x.status, progress: Math.round((x.progress || 0) * 100) / 100, files: Number(x.files) || 0, already: x.already === true };
  o.project = expectedProject;
  if (x.status === 'failed') Object.assign(o, { code: x.code || 'EXPORT_FAILED', message: mobileFailure(x.code, x.error, 'job', x.progress) });
  if (x.status === 'gone') Object.assign(o, { code: 'NO_JOB', message: plainFailure({ phase: 'failed', code: 'NO_JOB' }).error });
  return o;
}
/* The quick sample the engine made goes to the phone as media in the plugin's own name: read here piece by piece
   (a worker line carries under 1 MB), stored with Cindy once (deposit_media), and the one before it let go. One at a
   time per task. The phone then reads /media/<hash><ext> through Cindy's own page bridge. */
const mobileDeposits = new Map();
/** Let go of samples stored with Cindy → how many actually succeeded (ok: true). Failed ones stay queued for retry. */
async function releaseMedia(hashes) {
  const ok = [];
  for (const hash of Array.isArray(hashes) ? hashes : []) {
    if (!/^[A-Za-z0-9]{8,128}$/.test(String(hash))) continue;
    try {
      const r = await cindy.send({ type: 'cindy-request', kind: 'release_media', hash });
      if (r && r.ok === true) ok.push(String(hash));
      else logProblem('RELEASE_FAILED', 'phone preview');
    } catch (e) { logProblem('RELEASE_FAILED', 'phone preview'); }
  }
  if (ok.length) {
    try { await node('montclip/mobile-preview-released', { hashes: ok }); } catch (e) { /* re-acked on next sweep */ }
  }
  return ok.length;
}
const MOBILE_SWEEP_MS = 15 * 60 * 1000;
const MOBILE_MAX_DELAY_MS = 24 * 60 * 60 * 1000;
let mobileSweeping = false;
let mobileExpiryTimer = null;
/** Schedule an exact timer at the earliest preview expiry so first release_media fires at <= 24h while online. */
function scheduleMobileSweep(nextExpiryAt) {
  if (!mobileChannel) return;
  if (mobileExpiryTimer) { clearTimeout(mobileExpiryTimer); mobileExpiryTimer = null; }
  if (!Number.isFinite(nextExpiryAt)) return;
  const delay = Math.min(MOBILE_MAX_DELAY_MS, Math.max(0, nextExpiryAt - Date.now()));
  const t = setTimeout(() => { mobileExpiryTimer = null; sweepMobilePreviews(); }, delay);
  if (t && typeof t.unref === 'function') t.unref();
  mobileExpiryTimer = t;
}
/** Periodic & startup sweep: expires >24h previews and retries failed release_media even without new phone activity. */
async function sweepMobilePreviews() {
  if (mobileSweeping) return 0;
  mobileSweeping = true;
  try {
    const r = await node('montclip/mobile-preview-sweep');
    scheduleMobileSweep(r && r.nextExpiryAt);
    return await releaseMedia(r && r.release);
  } catch (e) { return 0; }
  finally { mobileSweeping = false; }
}
if (mobileChannel) {
  const boot = setTimeout(() => { sweepMobilePreviews(); }, 1000);
  if (boot && typeof boot.unref === 'function') boot.unref();
  const loop = setInterval(() => { sweepMobilePreviews(); }, MOBILE_SWEEP_MS);
  if (loop && typeof loop.unref === 'function') loop.unref();
}
function depositPreview(session, st) {
  if (mobileDeposits.has(session)) return mobileDeposits.get(session);
  const run = (async () => {
    const parts = [];
    for (let offset = 0; offset != null;) {
      const c = await node('montclip/mobile-preview-chunk', { session, offset }, { timeoutMs: 30000 });
      parts.push(c.data); offset = c.next;
    }
    const r = await cindy.send({ type: 'cindy-request', kind: 'deposit_media', data: parts.join(''), label: 'MontClip mobile preview' });
    if (!r || !r.ok || !r.hash) { logProblem('DEPOSIT_FAILED', String((r && r.errorCode) || 'no answer').slice(0, 40)); return { ...st, status: 'failed', code: 'DEPOSIT_FAILED' }; }
    const ext = /^\.?[a-z0-9]{1,8}$/i.test(String(r.ext || '')) ? '.' + String(r.ext).replace(/^\./, '').toLowerCase() : '.mp4';
    let kept;
    // switched off, or the task moved on, while it was being stored: it is not kept
    try { kept = await node('montclip/mobile-preview-kept', { session, job: st.job, hash: String(r.hash), ext }); }
    catch (e) { await releaseMedia([String(r.hash)]); throw e; }
    const rel = Array.isArray(kept.release) ? kept.release : (kept.release ? [kept.release] : []);
    scheduleMobileSweep(kept.nextExpiryAt);
    await releaseMedia(rel);
    return { ...st, status: 'ready', media: { hash: String(r.hash), ext } };
  })().finally(() => mobileDeposits.delete(session));
  mobileDeposits.set(session, run);
  return run;
}
function mobilePreviewView(st) {
  const o = { job: st.job || null, status: st.status, start: st.start, end: st.end, revision: st.revision, progress: Math.round((st.progress || 0) * 100) / 100 };
  if (st.status === 'ready' && st.media) o.src = '/media/' + st.media.hash + st.media.ext;
  if (st.status === 'failed') Object.assign(o, { code: st.code || 'EXPORT_FAILED',
    message: Object.hasOwn(MOBILE_TEXT, st.code || '') && MOBILE_TEXT[st.code] ? MOBILE_TEXT[st.code] : mobileFailure(st.code, st.error, 'job', st.progress) });
  return o;
}
function mobileEditArgs(m) {
  return { session: mobileTask(m), expectedProject: typeof m.project === 'string' ? m.project : '', baseRevision: m.baseRevision };
}
const MOBILE_REQUESTS = {
  hello: async () => { const { release, nextExpiryAt, ...list } = await node('montclip/mobile-projects'); scheduleMobileSweep(nextExpiryAt); await releaseMedia(release); return list; },
  open: async (m) => { const { release, nextExpiryAt, ...view } = await node('montclip/mobile-open', { session: mobileTask(m) }); scheduleMobileSweep(nextExpiryAt); await releaseMedia(release); return view; },
  cut: (m) => node('montclip/mobile-cut', { ...mobileEditArgs(m), from: m.from, to: m.to }),
  undo: (m) => node('montclip/mobile-undo', mobileEditArgs(m)),
  redo: (m) => node('montclip/mobile-undo', { ...mobileEditArgs(m), redo: true }),
  seek: (m) => node('montclip/mobile-seek', { session: mobileTask(m), t: Number(m.t) }),
  'preview-start': async (m) => {
    const { release, nextExpiryAt, ...st } = await node('montclip/mobile-preview-start', { session: mobileTask(m), expectedProject: String(m.project || ''), start: Number(m.start) });
    scheduleMobileSweep(nextExpiryAt);
    await releaseMedia(release);
    return mobilePreviewView(st);
  },
  'preview-status': async (m) => {
    const session = mobileTask(m);
    const { release, nextExpiryAt, ...st0 } = await node('montclip/mobile-preview-status', { session });
    scheduleMobileSweep(nextExpiryAt);
    await releaseMedia(release);
    let st = st0;
    if (st.status === 'made') st = await depositPreview(session, st);
    return mobilePreviewView(st);
  },
  'preview-release': async (m) => {
    const r = await node('montclip/mobile-preview-release', { session: mobileTask(m) });
    scheduleMobileSweep(r && r.nextExpiryAt);
    return { released: await releaseMedia(r.release) };
  },
  'export-start': async (m) => {
    const args = mobileExportArgs(m);
    const result = await node('montclip/mobile-export-start', { ...args, preset: m.preset == null ? '' : String(m.preset) });
    if (result.project !== args.expectedProject) {
      throw Object.assign(new Error('export belongs to another project'), { code: 'EXPORT_RUNNING_ELSEWHERE' });
    }
    return mobileExportView(result, args.expectedProject);
  },
  'export-status': async (m) => {
    const args = mobileExportArgs(m);
    return mobileExportView(await node('montclip/mobile-export-status', args), args.expectedProject);
  },
  'export-cancel': async (m) => {
    const args = mobileExportArgs(m);
    if (typeof m.job !== 'string' || !m.job.trim()) {
      throw Object.assign(new Error('export job required'), { code: 'EXPORT_JOB_CHANGED' });
    }
    const result = await node('montclip/mobile-export-cancel', { ...args, job: m.job });
    return { job: result.job, cancelling: result.cancelling === true };
  },
};
/** What a failed phone request says: a code and a plain sentence. */
function mobileError(type, err) {
  const code = (err && typeof err.code === 'string' && err.code) || 'FAILED';
  logProblem(code, 'phone request ' + String(type).slice(0, 20)); // never the error's own words: they may name a file
  if (code === 'DATA_DIR_IN_USE') return { ok: false, code, message: String(err.message) };
  if (Object.hasOwn(MOBILE_TEXT, code) && MOBILE_TEXT[code]) return { ok: false, code, message: MOBILE_TEXT[code] };
  if (type === 'export-start' || type === 'preview-start') return { ok: false, code, message: plainFailure({ phase: 'failed', stage: 'start', code, reason: mobileReason(code, err && err.message) }).error };
  return { ok: false, code, message: MOBILE_TEXT.OTHER };
}
const mobileAnswered = new Map();
if (mobileChannel) mobileChannel.onmessage = async (e) => {
  const m = e.data || {};
  if (m.answer || typeof m.requestId !== 'string' || !MOBILE_ID.test(m.requestId)) return;
  if (mobileAnswered.has(m.requestId)) { const a = mobileAnswered.get(m.requestId); if (a) mobileChannel.postMessage(a); return; }
  mobileAnswered.set(m.requestId, null);
  let a;
  try {
    if (!Object.hasOwn(MOBILE_REQUESTS, m.type)) throw Object.assign(new Error('unknown phone request'), { code: 'BAD_REQUEST' });
    a = Object.assign({ ok: true }, await MOBILE_REQUESTS[m.type](m));
  } catch (err) { a = mobileError(m.type, err); }
  a = Object.assign(a, { requestId: m.requestId, answer: true, type: m.type });
  mobileAnswered.set(m.requestId, a);
  while (mobileAnswered.size > 300) mobileAnswered.delete(mobileAnswered.keys().next().value);
  mobileChannel.postMessage(a);
};
