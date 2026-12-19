/* What a page says when MontClip could not open (JJ v2, 2026-11-04, section 1, rule 2): what happened and what to do,
   in plain words; never the raw error. When there is one, 〔复制问题信息〕 copies it for us (scrubbed: problem-details.js)
   and the whole of it goes to the log. → {text, problem} */
const COPY = {   // JJ v2, finalised (the same words as the editor's, ui-preferences.js)
  button: '复制问题信息', note: '复制的内容不含你的文件夹路径、密钥和观众信息。',
  done: '已经复制好了，粘贴到发给我们的消息里就行。', failed: '这次没能复制，再点一次按钮试试。',
};
function failureText(head, error, code) {
  const raw = error == null ? '' : String(error).trim();
  if (!raw) return { text: head + '关掉这个页签再打开试试。', problem: null };
  const problem = { code: code || 'UNKNOWN', error: raw };
  console.warn(window.MontClipProblem ? MontClipProblem.logLine(problem) : '[MontClip] ' + raw);   // the whole of it: the log
  // draft, waiting for JJ: #112's sentence, with the copy button in place of the raw line
  return { text: head + '关掉这个页签再打开试试；还不行，点「复制问题信息」发给我们。', problem };
}
/** Put the copy button (and its small print) into `box`: a click copies the scrubbed line, never shown on the page. */
function copyButton(box, problem) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'copy'; b.textContent = COPY.button;
  const note = document.createElement('small');
  note.className = 'note'; note.textContent = COPY.note;
  b.addEventListener('click', async () => {
    const line = MontClipProblem.copyLine(problem);
    let ok = false;
    try { await navigator.clipboard.writeText(line); ok = true; } catch (e) {
      // an older webview: copy through a hidden field, still from this click
      const t = document.createElement('textarea');
      t.value = line; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      t.remove();
    }
    note.textContent = ok ? COPY.done : COPY.failed;
  });
  box.append(b, note);
  return b;
}
/* The task view: wake the logic page, bind this task's project, ask where the MontClip editor is, and frame it.
   The frame talks to the engine itself (same 127.0.0.1 host:port — Cindy allows that for a plugin that declares
   node and preview.hosts 127.0.0.1); this page only places it. The editor URL carries the engine's session token
   once; the engine trades it for a cookie and drops it from the address. */
(function () {
  const status = document.getElementById('status');
  const view = document.body.dataset.view || 'task';              // task (the editor) · panel (文稿 / 属性)
  const enginePath = document.body.dataset.enginePath || '/';     // the engine page this view frames
  const at = (u) => { const x = new URL(u); x.pathname = enginePath; return x.href; };
  const session = new URLSearchParams(location.search).get('session') || '';   // the task this page belongs to
  const channel = new BroadcastChannel('montclip');
  const show = (text, error, retry, problem) => {
    status.textContent = text; status.className = error ? 'error' : ''; status.hidden = false;
    if (problem) copyButton(status, problem);   // never the raw error itself
    if (retry) {   // e.g. the Windows app has these projects open: once it is closed, try again here
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = '重试';
      b.addEventListener('click', () => location.reload());
      status.appendChild(b);
    }
  };
  const inUse = (m) => m && m.code === 'DATA_DIR_IN_USE';

  function ask(type, extra) {
    const reqId = type + '-' + Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      let timer = null, deadline = null;
      const onMsg = (e) => {
        const m = e.data || {};
        if (m.reqId !== reqId || !m.answer) return;
        channel.removeEventListener('message', onMsg);
        clearInterval(timer);
        clearTimeout(deadline);
        resolve(m);
      };
      channel.addEventListener('message', onMsg);
      const send = () => channel.postMessage(Object.assign({ reqId, type }, extra || {}));
      send();
      timer = setInterval(send, 700);   // the logic page may still be waking: repeat until it answers
      if (type === 'editor-ticket') deadline = setTimeout(() => {
        channel.removeEventListener('message', onMsg); clearInterval(timer);
        resolve({ error: 'Ticket request timed out.', code: 'TASK_TICKET_TIMEOUT' });
      }, 15000);
      if (type === 'mobile-preview-setting') deadline = setTimeout(() => {
        channel.removeEventListener('message', onMsg); clearInterval(timer);
        resolve({ error: 'Preview setting request timed out.' });
      }, 30000);
    });
  }

  /* Cindy's light / dark theme: the host declares color-scheme on this page (and keeps it in step with its theme).
     The editor gets it in its URL, then a message whenever it changes (host-embed.js listens). */
  function scheme() {
    const cs = String(getComputedStyle(document.documentElement).colorScheme || '').trim().split(/\s+/)[0];
    if (cs === 'light' || cs === 'dark') return cs;
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  let sent = null;
  function sendTheme() {
    const now = scheme();
    if (!frame || !placedUrl || now === sent) return;
    sent = now;
    try { frame.contentWindow.postMessage({ type: 'montclip-host-theme', scheme: now }, new URL(placedUrl).origin); } catch (e) { }
  }
  setInterval(sendTheme, 1500);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', sendTheme);

  let url = null, placedUrl = null, frame = null, placing = 0;
  let project = null, placedProject = null, pendingProject = null, binding = 0;
  let suspended = false, deferredTicket = null;
  function suspendFrame() {
    ++placing; // invalidate replies without destroying a document that may still be saving
    clearExportHold();
    suspended = true;
    if (frame) frame.inert = true;
  }
  /* #81 B: a reload (a project switch or a new engine address) stops an export drawn in this page. Ask the worker's
     count first; when it can't be read (engine down) the page loads as before — PG: fail-open, and never say "no export".
     JJ's words, unchanged. Nothing reloads by itself once the export ends: she clicks 现在切换. */
  const GUARD = {
    prompt: '正在导出视频，这时候切换会把导出中断。',
    wait: '等导出结束', interrupt: '中断导出并切换',
    waiting: '正在等导出结束…', ended: '导出已经结束。', now: '现在切换',
  };
  let exportHold = null, restartNote = false;
  /* QQ final review: a hold must never outlive the navigation it belonged to — no stale timer may rewrite a new page. */
  function clearExportHold() {
    if (!exportHold) return;
    if (exportHold.timer) clearInterval(exportHold.timer);
    exportHold = null;
    status.className = ''; status.hidden = true; status.textContent = '';
    if (frame) frame.inert = false;
  }
  function guardButton(label, fn) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }
  function showExportHold() {
    status.className = 'guard'; status.hidden = false; status.textContent = GUARD.prompt;
    if (frame) frame.inert = true;   // the old editor must not take keyboard focus under the notice
    status.appendChild(guardButton(GUARD.wait, waitForExportEnd));
    status.appendChild(guardButton(GUARD.interrupt, () => resumePlace()));
  }
  function waitForExportEnd() {
    if (!exportHold || exportHold.waiting) return;
    exportHold.waiting = true;
    status.textContent = GUARD.waiting;
    // #81 DD review: keep the way out while waiting — a stuck count must not trap her.
    status.appendChild(guardButton(GUARD.interrupt, () => resumePlace()));
    exportHold.timer = setInterval(async () => {
      let a = null;
      try { a = await ask('export-active', { session }); } catch (e) { a = null; }
      if (!exportHold || !exportHold.waiting) return;
      if (a && a.known === false) { resumePlace(); return; }
      if (a && a.known === true && a.active === 0) {
        clearInterval(exportHold.timer); exportHold.timer = null; exportHold.waiting = false; exportHold.ended = true;
        status.textContent = GUARD.ended;
        status.appendChild(guardButton(GUARD.now, () => resumePlace()));
      }
    }, 1500);
  }
  function resumePlace() {
    if (!exportHold) return;
    clearExportHold();
    place(url, true);
  }
  /* #81 C: one plain sentence after the only restart this code can prove had an export running (ffmpeg install). */
  const RESTART_NOTE = '刚才 MontClip 重新启动了一下，正在导出的视频没有导完。需要的话请再点一次导出。';
  const restartBox = document.getElementById('exportNote'), restartClose = document.getElementById('exportNoteClose');
  if (restartClose) restartClose.addEventListener('click', () => { if (restartBox) restartBox.hidden = true; });
  function showRestartNote() {
    const text = document.getElementById('exportNoteText');
    // close 已在初始化时绑定一次（QQ final review）
    if (!restartBox || !text) return;
    text.textContent = RESTART_NOTE; restartBox.hidden = false;
  }
  async function place(next, skipGuard = false) {
    const seq = ++placing;
    pendingProject = project;
    url = next;
    if (view === 'task' && frame && !skipGuard) {
      let look = null;
      try { look = await ask('export-active', { session, takeProof: true }); } catch (e) { look = null; }
      if (look && look.restartedWithExport) restartNote = true;   // lock it before any seq check
      if (seq !== placing) return;
      if (look && look.known === true && look.active > 0) {
        clearExportHold();
        exportHold = { seq, waiting: false, timer: null };
        showExportHold(); return;
      }
    }
    if (exportHold) clearExportHold();

    /* A fresh one-time ticket for every placement (MontClip#251 items 2-3, #260 item 4): the editor trades it
       for its task binding, the side panel for its channel suffix. The session id itself never goes in the
       address any more, and a ticket is never reused across placements. */
    let ticket = '';
    if (session) {
      const t = await ask('editor-ticket', { session });
      if (seq !== placing) return;
      if (!t || !t.ticket) {
        // JJ's confirmed head only: closing a page with pending edits is not verified safe.
        const head = 'MontClip 没能连接这个任务的剪辑器。';
        const f = failureText(head, t && t.error, t && t.code);
        suspendFrame();
        show(head, true, false, f.problem);
        status.tabIndex = -1; status.focus();
        return; // retain pendingProject: no automatic retry loop for this target
      }
      ticket = t.ticket;
      project = t.project;
      if (t.mobileCode && typeof showMobileCode === 'function') showMobileCode(t.mobileCode);
    }
    if (seq !== placing) return;
    if (!frame) {
      frame = document.createElement('iframe');
      frame.className = 'engine';
      frame.title = 'MontClip';
      frame.allow = 'autoplay; fullscreen; clipboard-write';
      const placedFrame = frame;
      frame.addEventListener('load', () => { if (frame !== placedFrame || pendingProject || suspended) return; status.hidden = true; sent = null; sendTheme(); });
      document.body.appendChild(frame);
    }
    suspended = false; deferredTicket = null; frame.inert = false;
    frame.src = url + (url.includes('?') ? '&' : '?') + 'theme=' + scheme() + (ticket ? '&ticket=' + encodeURIComponent(ticket) : '');
    placedUrl = url; placedProject = project; pendingProject = null;
    if (restartNote) { restartNote = false; showRestartNote(); }
  }
  /* The framed page asks its parent for a new ticket when its event stream reconnects (the engine's
     host-embed.js sends montclip-need-ticket). Only the framed window itself, at the engine's own origin,
     gets an answer; the ticket goes back to that window only. */
  async function reconnectFrame(e) {
    if (!frame || !placedUrl || placedUrl !== url || !session || e.source !== frame.contentWindow || !e.data || e.data.type !== 'montclip-need-ticket') return;
    let origin = null;
    try { origin = new URL(placedUrl).origin; } catch (err) { return; }
    if (e.origin !== origin) return;
    if (!placedProject || pendingProject || !status.hidden || suspended) { deferredTicket = e; return; }
    const seq = placing; deferredTicket = e;
    const t = await ask('editor-ticket', { session });
    if (seq !== placing || !frame || placedUrl !== url || e.source !== frame.contentWindow || pendingProject || !status.hidden) return;
    if (deferredTicket === e) deferredTicket = null;
    if (t && t.ticket && t.project === placedProject) { try { frame.contentWindow.postMessage({ type: 'montclip-host-ticket', ticket: t.ticket }, origin); } catch (err) { } }
  }
  window.addEventListener('message', reconnectFrame);
  /* A task view shows its own task's project: bind it when the page opens and whenever the task comes back to the
     front (another task's view may have opened a different project meanwhile). The worker runs binds one at a time. */
  async function bind(replace = false, skipGuard = false) {
    if (view !== 'task' || !session) return true;
    const seq = ++binding;
    const b = await ask('bind', { session });
    if (seq !== binding) return false;
    if (b.error) {
      suspendFrame();
      if (inUse(b)) show(b.error, true, !frame);
      else { const head = 'MontClip 没能打开这个任务的项目。'; const f = failureText(head, b.error, b.code); show(frame ? head : f.text, true, false, f.problem); }
      status.tabIndex = -1; status.focus();
      return false;
    }
    project = b.project;
    if (replace && pendingProject && pendingProject !== project) { ++placing; pendingProject = null; }
    if (replace && suspended && frame && project === placedProject && url === placedUrl) {
      suspended = false; pendingProject = null; frame.inert = false; status.hidden = true;
      const request = deferredTicket; deferredTicket = null;
      if (request) reconnectFrame(request); // the retained editor may be waiting for its same-project SSE ticket
    }
    if (replace && url && ((project !== placedProject && project !== pendingProject) || (suspended && url !== placedUrl))) place(url, skipGuard);
    return true;
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && url) bind(true); });
  channel.addEventListener('message', (e) => {
    const m = e.data || {};
    if (m.type !== 'task-project-switched' || view !== 'task' || !session || m.session !== session || !url ||
        !m.project || m.project === pendingProject || (m.project === placedProject && !pendingProject && !suspended)) return;
    ++placing; pendingProject = null; // an older in-flight ticket cannot place over the new project
    // #81 DD review: the chat already asked her and she said to interrupt; do not ask again on this reload.
    const confirmedSwitch = m.confirmed === true;
    bind(true, confirmedSwitch); // read the authoritative map, including if notifications arrived out of order
  });

  /* First use: export and noise reduction need ffmpeg. The banner asks once (以后再说 is remembered); the download
     starts only from its button — the user's own click — or when the user asks the chat (montclip_install_ffmpeg). */
  const banner = document.getElementById('ffmpeg');
  const LATER = 'montclip.ffmpeg.later';
  function bannerText(text, error, note, problem) {
    document.getElementById('ffmpegText').textContent = text;
    const d = document.getElementById('ffmpegDetail');
    d.textContent = note || ''; d.hidden = !note;          // the first banner's small print (never a raw error)
    const box = document.getElementById('ffmpegCopy');
    box.textContent = ''; box.hidden = !problem;
    if (problem) copyButton(box, problem);
    if (banner) banner.classList.toggle('error', !!error);
  }
  function progress(m) {
    if (!banner) return;
    const B = window.MontClipFfmpegBanner, W = B.TEXT.zh;
    const bar = document.getElementById('ffmpegBar'), get = document.getElementById('ffmpegGet'), later = document.getElementById('ffmpegLater');
    banner.hidden = false;
    const busy = !['installed', 'failed', 'cancelled'].includes(m.phase);
    get.hidden = busy || m.phase === 'installed'; later.hidden = busy;
    bar.hidden = !busy;
    bar.firstElementChild.style.width = (m.total ? Math.floor((m.loaded / m.total) * 100) : 0) + '%';
    if (busy) bannerText(B.progressText(m));
    else if (m.phase === 'installed') {
      bannerText(B.progressText(m));
      later.hidden = true;
      setTimeout(() => { banner.hidden = true; }, 4000);
      // the engine restarts to use it: follow it to its new address soon, not at the next minute
      setTimeout(async () => { const b = await ask('editor'); if (b.url && at(b.url) !== placedUrl) place(at(b.url)); }, 1500);
    } else {
      // why, in plain words; the raw error small below where the sentence points to it; 重试 where trying again can help
      const f = B.describe(m.code || (m.phase === 'cancelled' ? 'CANCELLED' : ''), m.message, { need: m.need });
      if (m.message) console.warn(MontClipProblem.logLine({ code: m.code || 'INSTALL_FAILED', error: m.message }));   // the log
      bannerText(f.text, f.reason !== 'cancelled', '', f.copy ? { code: m.code || 'INSTALL_FAILED', error: m.message } : null);
      get.hidden = !f.button; get.textContent = f.button === 'install' ? W.install : W.retry;
      later.hidden = f.reason === 'cancelled';   // 下载取消了: only 下载并安装
    }
  }
  if (banner) {
    channel.addEventListener('message', (e) => { const m = e.data || {}; if (m.type === 'ffmpeg-progress') progress(m); });
    document.getElementById('ffmpegGet').addEventListener('click', async () => {
      progress({ phase: 'queued' });
      const r = await ask('ffmpeg-install');
      if (r.error) progress({ phase: 'failed', code: r.code, need: r.need, message: r.error });
      else if (r.already || r.install) progress({ phase: 'installed' });
    });
    document.getElementById('ffmpegLater').addEventListener('click', () => {
      banner.hidden = true;
      try { localStorage.setItem(LATER, '1'); } catch (e) { }
    });
  }
  async function offerFfmpeg() {
    if (!banner) return;
    let later = false;
    try { later = localStorage.getItem(LATER) === '1'; } catch (e) { }
    const s = await ask('ffmpeg-state');
    if (!s.supported || s.state === 'downloaded' || later) return;
    // the files were changed since they were installed: say so, and offer 重新安装
    if (s.state === 'changed') { bannerText(window.MontClipFfmpegBanner.TEXT.zh.changed, false, window.MontClipFfmpegBanner.TEXT.zh.firstNote); document.getElementById('ffmpegGet').textContent = window.MontClipFfmpegBanner.TEXT.zh.reinstall; }
    banner.hidden = false;
  }

  /* 复制问题信息 from an export card (Deja, 2026-11-04): the card cannot copy, so this page shows the card's plain
     sentence with the button, and puts the focus on it. The raw error is never shown, only copied (scrubbed). */
  const problemBox = document.getElementById('problem');
  function showProblem(p) {
    if (!problemBox || !p || p.session !== session || !p.problem) return;
    document.getElementById('problemText').textContent = p.text;
    const box = document.getElementById('problemCopy');
    box.textContent = '';
    const b = copyButton(box, p.problem);
    console.warn(MontClipProblem.logLine(p.problem));
    problemBox.hidden = false;
    b.focus();
  }
  if (problemBox) {
    channel.addEventListener('message', (e) => { const m = e.data || {}; if (m.type === 'show-problem') showProblem(m); });
    document.getElementById('problemClose').addEventListener('click', () => { problemBox.hidden = true; });
    ask('problem', { session }).then((r) => { if (r && r.shown) showProblem(r.shown); });
  }

  const mobileBar = document.getElementById('mobileBar');
  const mobileCodeEl = document.getElementById('mobileCode');
  const mobilePreviewToggle = document.getElementById('mobilePreviewToggle');
  function showMobileCode(code) {
    if (!mobileBar || !mobileCodeEl || !code) return;
    mobileCodeEl.textContent = '手机代号：' + code;
    mobileBar.hidden = false;
  }
  if (mobileBar && mobilePreviewToggle) {
    const label = mobilePreviewToggle.nextElementSibling;
    const labelText = label.textContent;
    const unknown = (message) => {
      mobilePreviewToggle.indeterminate = true;
      mobilePreviewToggle.disabled = true;
      label.textContent = labelText + ' · ' + message;
    };
    const showSetting = (r) => {
      if (!r || r.error || typeof r.on !== 'boolean') {
        unknown('状态未知，重新打开面板后再试');
        return false;
      }
      mobilePreviewToggle.checked = r.on;
      mobilePreviewToggle.indeterminate = false;
      mobilePreviewToggle.disabled = false;
      label.textContent = labelText;
      mobileBar.hidden = false;
      return true;
    };
    unknown('正在读取…');
    ask('mobile-preview-setting').then(showSetting);
    mobilePreviewToggle.addEventListener('change', async () => {
      const want = mobilePreviewToggle.checked;
      mobilePreviewToggle.disabled = true;
      if (showSetting(await ask('mobile-preview-setting', { on: want }))) return;
      unknown('保存结果未知，正在重新读取…');
      showSetting(await ask('mobile-preview-setting'));
    });
  }

  async function boot() {
    try { await fetch('/wake'); } catch (e) { /* a page of a stopped plugin: the asks below simply wait */ }
    if (!(await bind())) return;
    const a = await ask('editor');
    if (a.error || !a.url) {
      if (inUse(a)) show(a.error, true, true);
      else { const f = failureText('MontClip 没能启动。', a.error, a.code); show(f.text, true, false, f.problem); }
      return;
    }
    place(at(a.url));
    offerFfmpeg();
    /* While the page is open the engine must stay up: asking keeps the worker from going idle, and when it was
       restarted (another port or a new token) the frame follows it — the editor keeps its undo history on the
       engine, so the reload loses nothing. */
    setInterval(async () => {
      try { await fetch('/wake'); } catch (e) { }
      const b = await ask('editor');
      if (b.url && exportHold) url = at(b.url);   // the engine restarted: 现在切换 must not load a dead address
      else if (b.url && at(b.url) !== placedUrl) place(at(b.url));
    }, 60000);
  }
  boot();
})();
