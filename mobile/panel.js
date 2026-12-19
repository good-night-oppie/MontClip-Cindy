/* The phone editor's page (MontClip-Cindy#125, ADR-006). It talks to the plugin's logic page on the computer over
   one channel, 'montclip-mobile', and to nothing else: a request is {requestId, type, …} and is sent again with the
   same id until its answer comes (the host delivers by polling and may be late; the computer answers a repeat, it
   does not run it twice). The quick sample it plays is media Cindy stores for this plugin, read through the page's
   own fetch. No address, token or path ever reaches this page. */
(function () {
  "use strict";
  const M = window.MontClipMobile;
  const $ = (id) => document.getElementById(id);
  const mobile = window.cindyMobile || null;
  const channel = new BroadcastChannel("montclip-mobile");

  const TEXT = {
    connecting: "正在连接电脑上的 MontClip…",
    silent: "电脑没有回应。请确认电脑开着 Cindy 并且联网，然后再试。",
    noSample: "这里还没有预览。生成一段 30 秒的预览，就能在手机上播放。",
    previewOff: "手机音画预览默认关闭。请在电脑端 MontClip 面板或 Cindy 插件页 → MontClip → 设置里打开「允许把预览小样送到手机」。时间线查看与导出不受影响。",
    editPaused: "手机剪切、撤销和重做在写入端保护通过前暂时停用；请在电脑剪辑器里操作。",
    staleSample: "时间线改过了。重新生成预览，看改过之后的样子。",
    elsewhere: "预览是另一段的。把播放头拖回去，或者在这里重新生成。",
    making: "电脑正在生成预览…",
    fetching: "正在把预览传到手机…",
    sampleFailed: "预览没有传到手机上。再点一次「生成预览」。",
    hintEditor: "电脑上的剪辑器开着：拖动这里，那边的播放头会跟着走。",
    hintNoEditor: "拖动时间线定位。＋ / − 放大缩小。",
    cutDone: (a, b) => "剪掉了 " + M.clock(a) + " – " + M.clock(b) + "。点「撤销」可以恢复。",
    undone: "撤销了。",
    redone: "重做了。",
    exporting: (p) => "电脑正在导出… " + p + "%。可以离开这个页面，导出不会停。",
    exported: (n) => "导出好了：" + n + " 个文件，在电脑的 MontClip 导出文件夹里。",
    exportStopped: "导出已停止。",
    exportGone: "这次导出的记录找不到了（电脑上的 MontClip 可能重启过）。需要的话再导出一次。",
    already: "这个项目已经在导出，接着显示它的进度。",
    marks: (a, b) => "入点 " + (a == null ? "—" : M.clock(a)) + " · 出点 " + (b == null ? "—" : M.clock(b)),
    marksShort: "入点和出点太近，至少隔开 0.05 秒。",
  };

  /* ── requests ── */
  const waiting = new Map();
  const newId = () => {
    const a = new Uint8Array(12); crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
  };
  channel.onmessage = (e) => {
    const a = e.data || {};
    if (!a.answer || !waiting.has(a.requestId)) return;
    const w = waiting.get(a.requestId);
    waiting.delete(a.requestId); clearInterval(w.again); clearTimeout(w.end);
    w.resolve(a);
  };
  /** Ask the computer; resolves with its answer ({ok, …}) or {ok:false, code:'SILENT'} when none came in time. */
  function ask(type, body, waitMs) {
    return new Promise((resolve) => {
      const msg = Object.assign({}, body || {}, { requestId: newId(), type });
      const send = () => { try { channel.postMessage(msg); } catch (e) { /* the bridge is closing */ } };
      const again = setInterval(send, 3000);
      const end = setTimeout(() => {
        clearInterval(again); waiting.delete(msg.requestId);
        resolve({ ok: false, code: "SILENT", message: TEXT.silent });
      }, waitMs || 30000);
      waiting.set(msg.requestId, { resolve, again, end });
      send();
    });
  }

  /* ── state ── */
  const S = {
    view: null,            // the open project's timeline (mobile-open)
    t: 0, zoom: 1, center: 0,
    inPoint: null, outPoint: null,
    sample: null,          // {job, src, url, start, end, revision}
    preview: null,         // the last preview status
    exportJob: null,
    busy: false, active: true, playing: false, dragging: false,
    timers: { preview: null, export: null },
  };
  const video = $("video");

  function say(text, isError) {
    const el = $("status");
    el.textContent = text || "";
    el.classList.toggle("error", !!isError);
  }
  const fail = (a) => say((a && a.message) || TEXT.silent, true);
  function show(screen) {
    $("list").hidden = screen !== "list";
    $("editor").hidden = screen !== "editor";
    if (mobile) try { mobile.setNavigation(screen === "editor", screen === "editor" && S.view ? S.view.code : "MontClip"); } catch (e) { /* older app */ }
  }
  const draft = {
    read: async () => { try { return mobile ? await mobile.readDraft("last") : null; } catch (e) { return null; } },
    write: (v) => { if (mobile) Promise.resolve().then(() => mobile.writeDraft("last", v)).catch(() => {}); },
  };

  /* ── the project list ── */
  async function loadList(reopen) {
    show("list");
    say(TEXT.connecting);
    const a = await ask("hello");
    if (!a.ok) { fail(a); return; }
    say("");
    const ul = $("projects");
    ul.textContent = "";
    const projects = Array.isArray(a.projects) ? a.projects : [];
    $("listEmpty").hidden = projects.length > 0;
    for (const p of projects) {
      const li = document.createElement("li"), b = document.createElement("button");
      b.type = "button";
      const name = document.createElement("span"); name.className = "name"; name.textContent = p.code || "未编号项目";
      const meta = document.createElement("span"); meta.className = "meta"; meta.textContent = M.projectMeta(p);
      b.append(name, meta);
      if (p.active) { const now = document.createElement("span"); now.className = "now"; now.textContent = "电脑上正开着"; b.append(now); }
      b.addEventListener("click", () => openProject(p.task, 0));
      li.append(b); ul.append(li);
    }
    if (reopen && projects.some((p) => p.task === reopen.session)) openProject(reopen.session, Number(reopen.t) || 0);
  }

  /* ── opening a project ── */
  function take(a) {
    const before = S.view;
    S.view = { session: a.session, project: a.project, code: a.code || "", revision: a.revision || 0, fps: a.fps || 30, duration: a.duration || 0,
      tracks: Array.isArray(a.tracks) ? a.tracks : [], clips: Array.isArray(a.clips) ? a.clips : [], clipsTotal: a.clipsTotal || 0,
      editorOpen: !!a.editorOpen, previewAllowed: a.previewAllowed === true, editEnabled: a.editEnabled === true, steps: a.steps || { undo: 0, redo: 0 } };
    if (!before || before.revision !== S.view.revision) { S.inPoint = S.outPoint = null; }
    if (!S.view.previewAllowed || (before && (before.session !== S.view.session ||
        before.project !== S.view.project || before.revision !== S.view.revision))) {
      stopPlaying(); invalidatePreview();
    }
    S.t = M.clamp(S.t, 0, S.view.duration);
    S.zoom = M.clamp(S.zoom, 1, M.maxZoom(S.view.duration));
    $("title").textContent = S.view.code;
    $("timelineHint").textContent = (S.view.editorOpen ? TEXT.hintEditor : TEXT.hintNoEditor) +
      (S.view.clipsTotal > S.view.clips.length ? " 这里画出了前 " + S.view.clips.length + " 段，共 " + S.view.clipsTotal + " 段。" : "");
    draw();
  }
  async function openProject(session, t) {
    if (S.busy) return;
    S.busy = true; say(TEXT.connecting);
    const a = await ask("open", { session });
    S.busy = false;
    if (!a.ok) { fail(a); return; }
    stopPlaying(); invalidatePreview();
    S.view = null; S.t = t || 0; S.zoom = 1; S.center = 0; S.preview = null; S.exportJob = null;
    take(a);
    show("editor"); say("");
    draft.write({ session, t: S.t });
    showExport(null);
    pollPreview(); pollExport();
  }
  async function refresh() {
    if (!S.view) return;
    const a = await ask("open", { session: S.view.session });
    if (a.ok && S.view && a.session === S.view.session) take(a);
    else if (!a.ok && a.code !== "SILENT") { fail(a); if (a.code === "NO_SUCH_TASK" || a.code === "PROJECT_CHANGED") leave(); }
  }
  function releasePreview(session) {
    if (!session) return;
    try { channel.postMessage({ requestId: newId(), type: "preview-release", session }); } catch (e) { /* closing */ }
  }
  function leave() {
    const session = S.view ? S.view.session : null;
    stopPlaying(); stopPolling(); invalidatePreview();
    releasePreview(session);
    S.view = null; draft.write(null);
    loadList(null);
  }

  /* ── drawing ── */
  const viewNow = () => M.viewport(S.view.duration, S.zoom, S.center);
  function draw() {
    if (!S.view) return;
    const v = S.view, view = viewNow();
    const ruler = $("ruler"); ruler.textContent = "";
    for (const k of M.ticks(view)) {
      const s = document.createElement("span");
      s.style.left = k.left + "%"; s.textContent = M.clock(k.t).replace(/\.0$/, "");
      if (k.left < 92) ruler.append(s);
    }
    const tracks = $("tracks"); tracks.textContent = "";
    const rows = new Map();
    for (const name of (v.tracks.length ? v.tracks : [""]).slice(0, 8)) { const r = document.createElement("div"); r.className = "track"; rows.set(name, r); tracks.append(r); }
    for (const c of v.clips) {
      const at = M.place(c.start, c.duration, view), row = rows.get(c.track);
      if (!at || !row) continue;
      const d = document.createElement("div");
      d.className = "clip" + (c.kind === "audio" ? " audio" : c.kind === "video" || c.kind === "image" ? "" : " other");
      d.style.left = at.left + "%"; d.style.width = at.width + "%";
      row.append(d);
    }
    const band = $("sampleBand"), sm = S.sample, at = sm ? M.place(sm.start, sm.end - sm.start, view) : null;
    band.hidden = !at;
    if (at) { band.style.left = at.left + "%"; band.style.width = at.width + "%"; band.classList.toggle("old", sm.revision !== v.revision); }
    drawMarks(); drawHead(); drawButtons(); drawCover();
  }
  function drawHead() {
    if (!S.view) return;
    const view = viewNow(), span = view.end - view.start, inside = S.t >= view.start - 1e-6 && S.t <= view.end + 1e-6;
    const head = $("playhead");
    head.hidden = !inside;
    head.style.left = ((S.t - view.start) / span) * 100 + "%";
    $("clock").textContent = M.clock(S.t) + " / " + M.clock(S.view.duration);
    const tl = $("timeline");
    tl.setAttribute("aria-valuemax", String(Math.round(S.view.duration * 10) / 10));
    tl.setAttribute("aria-valuenow", String(Math.round(S.t * 10) / 10));
    tl.setAttribute("aria-valuetext", M.clock(S.t));
  }
  function drawMarks() {
    const view = viewNow(), cut = M.cutRange(S.inPoint, S.outPoint, S.view.duration), el = $("range");
    const at = cut ? M.place(cut.from, cut.to - cut.from, view) : null;
    el.hidden = !at;
    if (at) { el.style.left = at.left + "%"; el.style.width = at.width + "%"; }
    $("marks").textContent = !S.view.editEnabled ? TEXT.editPaused :
      S.inPoint == null && S.outPoint == null ? "" :
      TEXT.marks(S.inPoint, S.outPoint) + (S.inPoint != null && S.outPoint != null && !cut ? "。" + TEXT.marksShort : "");
  }
  function drawButtons() {
    const v = S.view, empty = !(v.duration > 0), editable = v.editEnabled === true;
    $("cut").disabled = !editable || S.busy || !M.cutRange(S.inPoint, S.outPoint, v.duration);
    $("markIn").disabled = $("markOut").disabled = !editable || empty;
    $("undo").disabled = !editable || S.busy || !(v.steps.undo > 0);
    $("redo").disabled = !editable || S.busy || !(v.steps.redo > 0);
    $("zoomOut").disabled = S.zoom <= 1;
    $("zoomIn").disabled = S.zoom >= M.maxZoom(v.duration);
    const running = S.exportJob && S.exportJob.status === "running";
    $("export").disabled = empty || !!running;
    $("preset").disabled = !!running;
    $("cancelExport").hidden = !running;
  }
  function sampleAt() { return S.sample && S.sample.url ? M.sampleTime(S.t, S.sample, S.view.revision) : null; }
  function drawCover() {
    if (!S.view) return;
    if (!S.view.previewAllowed) {
      $("cover").hidden = false;
      $("play").disabled = true;
      $("makePreview").hidden = true;
      $("previewMeter").hidden = true;
      $("coverText").textContent = TEXT.previewOff;
      return;
    }
    const p = S.preview, running = p && (p.status === "running" || p.status === "made" || p.status === "fetching");
    const playable = sampleAt() != null;
    $("cover").hidden = playable && !running;
    $("play").disabled = !playable;
    $("makePreview").hidden = !!running || !(S.view.duration > 0);
    $("previewMeter").hidden = !running;
    if (running) {
      $("previewMeter").firstElementChild.style.width = (p.status === "running" ? M.percent(p.progress) : 100) + "%";
      $("coverText").textContent = p.status === "running" ? TEXT.making : TEXT.fetching;
    } else if (!playable) {
      $("coverText").textContent = !(S.view.duration > 0) ? "时间线上还没有片段。" : !S.sample ? TEXT.noSample :
        S.sample.revision !== S.view.revision ? TEXT.staleSample : TEXT.elsewhere;
    }
  }

  /* ── the playhead ── */
  function seek(t, fromVideo) {
    if (!S.view) return;
    S.t = M.clamp(t, 0, S.view.duration);
    const view = viewNow();
    if (S.t < view.start || S.t > view.end) { S.center = S.t; draw(); } else drawHead();
    if (!fromVideo) {
      const at = sampleAt();
      if (at != null) { try { video.currentTime = at; } catch (e) { /* not ready yet */ } }
      else stopPlaying();
      drawCover();
    }
  }
  let seekSent = 0;
  function tellComputer() {
    if (!S.view) return;
    draft.write({ session: S.view.session, t: S.t });
    if (!S.view.editorOpen || Date.now() - seekSent < 400) return;
    seekSent = Date.now();
    ask("seek", { session: S.view.session, t: S.t }, 8000);   // best effort; the phone keeps its own playhead
  }
  const tl = $("timeline");
  function pointerTime(e) {
    const r = tl.getBoundingClientRect();
    return M.timeAt(e.clientX - r.left, r.width, viewNow(), S.view.duration, S.view.fps);
  }
  tl.addEventListener("pointerdown", (e) => {
    if (!S.view || !(S.view.duration > 0)) return;
    S.dragging = true; stopPlaying();
    try { tl.setPointerCapture(e.pointerId); } catch (x) { /* synthetic pointer */ }
    seek(pointerTime(e)); e.preventDefault();
  });
  tl.addEventListener("pointermove", (e) => { if (S.dragging) { seek(pointerTime(e)); e.preventDefault(); } });
  const drop = () => { if (S.dragging) { S.dragging = false; tellComputer(); } };
  tl.addEventListener("pointerup", drop);
  tl.addEventListener("pointercancel", drop);
  tl.addEventListener("keydown", (e) => {
    if (!S.view) return;
    const step = e.shiftKey ? 1 : 1 / S.view.fps;
    if (e.key === "ArrowLeft") seek(S.t - step); else if (e.key === "ArrowRight") seek(S.t + step);
    else if (e.key === "Home") seek(0); else if (e.key === "End") seek(S.view.duration); else return;
    e.preventDefault(); tellComputer();
  });
  function zoomBy(f) {
    if (!S.view) return;
    S.zoom = M.clamp(S.zoom * f, 1, M.maxZoom(S.view.duration)); S.center = S.t; draw();
  }
  $("zoomIn").addEventListener("click", () => zoomBy(2));
  $("zoomOut").addEventListener("click", () => zoomBy(0.5));

  /* ── playing the sample ── */
  let frame = 0;
  function tick() {
    if (!S.playing || !S.sample) return;
    seek(S.sample.start + video.currentTime, true);
    frame = requestAnimationFrame(tick);
  }
  function stopPlaying() {
    if (!video.paused) video.pause();
    S.playing = false; cancelAnimationFrame(frame);
    $("play").textContent = "▶"; $("play").setAttribute("aria-label", "播放");
  }
  $("play").addEventListener("click", async () => {
    if (S.playing) { stopPlaying(); tellComputer(); return; }
    let at = sampleAt();
    if (at == null) { drawCover(); return; }
    if (at >= S.sample.end - S.sample.start - 0.05) { seek(S.sample.start); at = 0; }
    try { video.currentTime = at; await video.play(); }
    catch (e) { say("手机没能播放这段预览。再点一次播放。", true); return; }
    S.playing = true; $("play").textContent = "❚❚"; $("play").setAttribute("aria-label", "暂停");
    tick();
  });
  video.addEventListener("ended", () => { stopPlaying(); if (S.sample) seek(S.sample.end, true); tellComputer(); });
  video.addEventListener("pause", () => { if (S.playing) stopPlaying(); });

  let previewGeneration = 0, previewFetch = null, pageHidden = false;
  function invalidatePreview() {
    previewGeneration++;
    if (previewFetch) previewFetch.abort();
    previewFetch = null;
    clearTimeout(S.timers.preview);
    S.preview = null;
    dropSample();
  }
  function previewIsCurrent(generation, view) {
    return !pageHidden && S.active && generation === previewGeneration && S.view?.previewAllowed &&
      S.view.session === view.session && S.view.project === view.project && S.view.revision === view.revision;
  }
  function dropSample() {
    if (S.sample && S.sample.url) URL.revokeObjectURL(S.sample.url);
    S.sample = null;
    video.removeAttribute("src"); try { video.load(); } catch (e) { /* nothing loaded */ }
  }
  /** The sample is media Cindy keeps for this plugin: read it through the page's own fetch and play it from memory. */
  async function fetchSample(p) {
    const view = S.view, generation = previewGeneration;
    if (!view || !previewIsCurrent(generation, view) || p.revision !== view.revision) return false;
    if (S.sample && S.sample.job === p.job && S.sample.src === p.src) return true;
    if (previewFetch) previewFetch.abort();
    const controller = new AbortController();
    previewFetch = controller;
    S.preview = Object.assign({}, p, { status: "fetching" }); drawCover();
    try {
      const r = await fetch(p.src, { signal: controller.signal });
      if (!r.ok) throw new Error("media " + r.status);
      const blob = await r.blob();
      if (!previewIsCurrent(generation, view) || previewFetch !== controller) return false;
      stopPlaying(); dropSample();
      const url = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: "video/mp4" }));
      S.sample = { job: p.job, src: p.src, url, start: p.start, end: p.end, revision: p.revision };
      video.src = url; video.load();
      S.preview = p;
      const at = sampleAt(); if (at != null) video.addEventListener("loadedmetadata", () => {
        if (S.sample?.url !== url || !previewIsCurrent(generation, view)) return;
        try { video.currentTime = at; } catch (e) { /* later */ }
      }, { once: true });
      draw(); return true;
    } catch (e) {
      if (!previewIsCurrent(generation, view) || previewFetch !== controller) return false;
      S.preview = { status: "failed" }; drawCover(); say(TEXT.sampleFailed, true); return false;
    } finally {
      if (previewFetch === controller) previewFetch = null;
    }
  }
  function stopPolling() { clearTimeout(S.timers.preview); clearTimeout(S.timers.export); S.timers.preview = S.timers.export = null; }
  async function pollPreview() {
    clearTimeout(S.timers.preview);
    const view = S.view, generation = previewGeneration;
    if (!view || !previewIsCurrent(generation, view)) return;
    const a = await ask("preview-status", { session: view.session }, 120000);
    if (!previewIsCurrent(generation, view)) return;
    if (!a.ok) { if (S.preview && S.preview.status === "running") S.timers.preview = setTimeout(pollPreview, 4000); return; }
    if (a.status === "off") { S.view.previewAllowed = false; stopPlaying(); invalidatePreview(); drawCover(); return; }
    if (a.status === "ready" && a.src) { await fetchSample(a); return; }
    S.preview = a;
    if (a.status === "failed") say(a.message || TEXT.sampleFailed, true);
    drawCover();
    if (a.status === "running" || a.status === "made") S.timers.preview = setTimeout(pollPreview, 1500);
  }
  $("makePreview").addEventListener("click", async () => {
    const view = S.view;
    if (!view || !previewIsCurrent(previewGeneration, view)) return;
    stopPlaying(); invalidatePreview();
    const generation = previewGeneration;
    S.preview = { status: "running", progress: 0 }; drawCover(); say("");
    const a = await ask("preview-start", { session: view.session, project: view.project, start: S.t }, 60000);
    if (!previewIsCurrent(generation, view)) return;
    if (!a.ok) { S.preview = null; drawCover(); fail(a); return; }
    S.preview = a; drawCover();
    S.timers.preview = setTimeout(pollPreview, 1200);
  });

  /* ── cutting, undo, redo ── */
  $("markIn").addEventListener("click", () => { S.inPoint = S.t; drawMarks(); drawButtons(); });
  $("markOut").addEventListener("click", () => { S.outPoint = S.t; drawMarks(); drawButtons(); });
  async function change(type, body, done) {
    if (S.busy || !S.view) return;
    S.busy = true; stopPlaying(); drawButtons(); say("");
    const a = await ask(type, Object.assign({ session: S.view.session, project: S.view.project }, body), 60000);
    S.busy = false;
    if (!S.view) return;
    if (!a.ok) {
      fail(a);
      if (a.code === "NO_SUCH_TASK" || a.code === "PROJECT_CHANGED") { leave(); return; }
      drawButtons();
      refresh();   // read what is there now (a request that got no answer may still have landed)
      return;
    }
    take(a); done(a);
  }
  $("cut").addEventListener("click", () => {
    const cut = S.view && M.cutRange(S.inPoint, S.outPoint, S.view.duration);
    if (!cut) return;
    change("cut", { from: cut.from, to: cut.to, baseRevision: S.view.revision }, () => { seek(cut.from); say(TEXT.cutDone(cut.from, cut.to)); tellComputer(); });
  });
  $("undo").addEventListener("click", () => change("undo", { baseRevision: S.view.revision }, () => { seek(S.t); say(TEXT.undone); }));
  $("redo").addEventListener("click", () => change("redo", { baseRevision: S.view.revision }, () => { seek(S.t); say(TEXT.redone); }));

  /* ── export ── */
  function showExport(x) {
    S.exportJob = x && x.status && x.status !== "none" ? x : null;
    const meter = $("exportMeter"), text = $("exportText"), j = S.exportJob;
    meter.hidden = !(j && j.status === "running");
    if (!j) text.textContent = "";
    else if (j.status === "running") { const p = M.percent(j.progress); meter.firstElementChild.style.width = p + "%"; text.textContent = TEXT.exporting(p); }
    else if (j.status === "done") text.textContent = TEXT.exported(Math.max(1, Number(j.files) || 0));
    else if (j.status === "cancelled") text.textContent = TEXT.exportStopped;
    else if (j.status === "gone") text.textContent = TEXT.exportGone;
    else text.textContent = j.message || "";
    text.classList.toggle("error", !!j && j.status === "failed");
    if (S.view) drawButtons();
  }
  async function pollExport() {
    clearTimeout(S.timers.export);
    if (!S.view || !S.active) return;
    const session = S.view.session;
    const a = await ask("export-status", { session }, 20000);
    if (!S.view || S.view.session !== session) return;
    if (a.ok) showExport(a);
    if ((a.ok && a.status === "running") || (!a.ok && S.exportJob && S.exportJob.status === "running")) S.timers.export = setTimeout(pollExport, 2000);
  }
  $("export").addEventListener("click", async () => {
    if (!S.view) return;
    $("export").disabled = true; say("");
    const a = await ask("export-start", { session: S.view.session, project: S.view.project, preset: $("preset").value }, 60000);
    if (!S.view) return;
    if (!a.ok) { fail(a); drawButtons(); return; }
    showExport(a);
    if (a.already) say(TEXT.already);
    S.timers.export = setTimeout(pollExport, 1500);
  });
  $("cancelExport").addEventListener("click", async () => {
    if (!S.view) return;
    const a = await ask("export-cancel", { session: S.view.session }, 20000);
    if (!a.ok) fail(a);
    pollExport();
  });

  /* ── the app around the page ── */
  $("back").addEventListener("click", leave);
  $("reload").addEventListener("click", () => loadList(null));
  if (mobile) {
    try { mobile.onBack(() => { if (S.view) leave(); }); } catch (e) { /* older app */ }
    try {
      mobile.onLifecycle((active) => {
        S.active = active;
        if (!active) { stopPlaying(); stopPolling(); invalidatePreview(); return; }
        if (S.view) { refresh(); pollPreview(); pollExport(); }
      });
    } catch (e) { /* older app */ }
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopPlaying(); });
  window.addEventListener("pagehide", () => {
    pageHidden = true;
    stopPlaying(); stopPolling(); invalidatePreview();
    if (S.view) releasePreview(S.view.session);
  });
  window.addEventListener("pageshow", (event) => {
    pageHidden = false;
    if (event.persisted && S.view) { refresh(); pollPreview(); pollExport(); }
  });
  window.addEventListener("resize", () => { if (S.view) draw(); });

  (async () => {
    try { await fetch("/wake"); } catch (e) { /* not in the phone app */ }
    loadList(await draft.read());
  })();
})();
