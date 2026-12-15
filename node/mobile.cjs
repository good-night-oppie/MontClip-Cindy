/* The phone editor's worker side (MontClip-Cindy#125, ADR-006): the testable parts.
   The phone page runs in Cindy's isolated mobile WebView and reaches this computer only through the logic page's
   'montclip-mobile' BroadcastChannel (48 KiB a message). Nothing here takes a path from a request: a request names a
   task (an id that is already bound to a project), a time on the timeline, or nothing. */
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_CLIPS = 200;                 // what one message carries; a longer timeline says how many it left out
const MAX_VIEW_BYTES = 36 * 1024;      // well under the host's 48 KiB a message
const MIN_CUT = 0.05;                  // seconds: a cut shorter than a frame or two is a slip of the finger
const PREVIEW_SEC = 30;                // the engine's own limit for a quick sample (server.js PREVIEW_MAX_SEC)
const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000; // 24 h max retention for deposited mobile previews
const CHUNK_BYTES = 384 * 1024;        // a multiple of 3, so base64 pieces join; one stdout line stays under 1 MB
const MAX_PREVIEW_BYTES = 48 * 1024 * 1024;   // under the host's 50 MB a deposit
const STACK = 30;                      // undo / redo checkpoints kept per project
const EXPORT_PRESETS = ["youtube", "web"];   // the engine's delivery presets the phone may ask for (1080p, 720p MP4)

const fail = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});
const r3 = (n) => Math.round(n * 1000) / 1000;

/** Stable, non-reversible project code shown on both desktop and phone so the streamer can distinguish same-length
 *  projects without sending any part of the real project name (PG #125, QQ #125). */
function projectCode(projectId) {
  const hex = crypto.createHash("sha256").update("montclip-mobile-project:" + String(projectId || "")).digest("hex");
  return "MC-" + hex.slice(0, 6).toUpperCase();
}

/** The end of the timeline: where the last clip ends. */
function durationOf(doc) {
  let end = 0;
  for (const c of Array.isArray(doc && doc.clips) ? doc.clips : []) {
    const e = (+c.start || 0) + (+c.duration || 0);
    if (Number.isFinite(e) && e > end) end = e;
  }
  return r3(end);
}

/** What the phone draws: the timeline's clips as blocks (id, index, track, start, duration, kind) — no project name,
 *  no media paths, no clip names, no caption/transcript text (any of those may carry a viewer's nickname). Kept under
 *  one message by dropping clips from the end. */
function timelineView(doc, projectId) {
  const all = (Array.isArray(doc && doc.clips) ? doc.clips : [])
    .filter((c) => c && Number.isFinite(+c.start) && +c.duration > 0)
    .map((c) => ({ id: String(c.id), track: String(c.track || ""), start: r3(+c.start), duration: r3(+c.duration),
      kind: String(c.kind || "") }))
    .sort((a, b) => a.start - b.start || a.track.localeCompare(b.track))
    .map((c, i) => ({ ...c, index: i + 1 }));
  const order = (t) => (/^V/i.test(t) ? 0 : /^A/i.test(t) ? 2 : 1);
  const tracks = [...new Set(all.map((c) => c.track))].sort((a, b) => order(a) - order(b) ||
    (order(a) === 0 ? b.localeCompare(a, undefined, { numeric: true }) : a.localeCompare(b, undefined, { numeric: true })));
  const view = {
    code: projectCode(projectId), revision: Number.isFinite(doc && doc.revision) ? doc.revision : 0,
    width: +(doc && doc.width) || null, height: +(doc && doc.height) || null, fps: +(doc && doc.fps) || null,
    duration: durationOf(doc), tracks, clips: all.slice(0, MAX_CLIPS), clipsTotal: all.length,
  };
  const size = () => Buffer.byteLength(JSON.stringify(view));
  while (size() > MAX_VIEW_BYTES && view.clips.length > 20) view.clips.length = Math.floor(view.clips.length * 0.8);
  return view;
}

/** A cut asked from the phone, checked against the timeline as it is now → {from, to} in seconds. */
function checkCut(doc, from, to, baseRevision) {
  const revision = Number.isFinite(doc && doc.revision) ? doc.revision : 0;
  if (!Number.isInteger(baseRevision)) throw fail("BAD_REQUEST", "baseRevision must be the revision the phone last read");
  if (baseRevision !== revision) throw fail("STALE", "the project changed since the phone read it", { currentRevision: revision });
  const a = +from, b = +to, end = durationOf(doc);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b <= a) throw fail("BAD_RANGE", "from and to must be seconds on the timeline, from before to");
  if (b > end + 0.001) throw fail("BAD_RANGE", "the cut ends after the end of the timeline");
  if (b - a < MIN_CUT) throw fail("BAD_RANGE", "the cut is too short");
  return { from: r3(a), to: r3(Math.min(b, end)) };
}

/** The window of a quick sample that starts at `start`: at most PREVIEW_SEC, inside the timeline. */
function previewWindow(doc, start) {
  const end = durationOf(doc);
  if (!(end > 0)) throw fail("EMPTY_TIMELINE", "the timeline is empty");
  let a = Number.isFinite(+start) && +start >= 0 ? +start : 0;
  if (a > end - 1) a = Math.max(0, end - PREVIEW_SEC);
  return { start: r3(a), end: r3(Math.min(end, a + PREVIEW_SEC)) };
}

/** The sample an export job made, as a file in previews/ — by the job's own answer and by name only. A job that is
 *  not a sample, a name with a folder in it, or a file that is not a plain file inside previews/ is refused. */
function previewFile(job, previewsDir) {
  const src = String((job && job.src) || "");
  if (!job || job.status !== "done" || job.preview !== true || !src.startsWith("/previews/")) throw fail("NOT_A_PREVIEW", "this job made no quick sample");
  let name;
  try { name = decodeURIComponent(src.slice("/previews/".length).split("?")[0]); } catch { throw fail("NOT_A_PREVIEW", "the sample's name cannot be read"); }
  if (!name || name !== path.basename(name) || name.startsWith(".") || /[\\/:]/.test(name)) throw fail("NOT_A_PREVIEW", "the sample's name is not a file name");
  const dir = fs.realpathSync.native(previewsDir), file = path.join(dir, name);
  let st = null;
  try { st = fs.lstatSync(file); } catch { /* gone */ }
  if (!st || !st.isFile() || path.dirname(fs.realpathSync.native(file)) !== dir) throw fail("NOT_A_PREVIEW", "the sample is not a file in previews/");
  if (st.size > MAX_PREVIEW_BYTES) throw fail("PREVIEW_TOO_LARGE", "the sample is too large to send to the phone");
  return { file, bytes: st.size };
}

/** One piece of a file, as base64: {data, next (the next offset, or null at the end), bytes (the whole file)}. */
function readChunk(file, bytes, offset) {
  const at = Number(offset) || 0;
  if (!Number.isInteger(at) || at < 0 || at > bytes || at % 3 !== 0) throw fail("BAD_REQUEST", "offset must be a piece boundary");
  const length = Math.min(CHUNK_BYTES, bytes - at), buf = Buffer.alloc(length);
  const fd = fs.openSync(file, "r");
  try { let got = 0; while (got < length) { const n = fs.readSync(fd, buf, got, length - got, at + got); if (!n) throw fail("PREVIEW_CHANGED", "the sample changed while it was read"); got += n; } }
  finally { fs.closeSync(fd); }
  return { data: buf.toString("base64"), next: at + length < bytes ? at + length : null, bytes };
}

/** What the phone editor remembers on this computer between pages, clients and plugin reloads
 *  (<data>/cindy-mobile.json): per project the versions a phone cut can go back to, per task its export and its
 *  preview. Names and numbers only. Written whole, to a temp file first. */
function createMobileStore({ file }) {
  const HASH_RE = /^[A-Za-z0-9]{8,128}$/;
  const read = () => {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8"));
      if (j && typeof j === "object" && !Array.isArray(j)) {
        const pendingReleases = Array.isArray(j.pendingReleases) ? [...new Set(j.pendingReleases.filter((h) => HASH_RE.test(String(h))))] : [];
        return { undo: {}, redo: {}, exports: {}, previews: {}, ...j, pendingReleases };
      }
    } catch (e) { if (e.code !== "ENOENT") { /* an unreadable file is an empty one: history is lost, nothing else */ } }
    return { undo: {}, redo: {}, exports: {}, previews: {}, pendingReleases: [] };
  };
  const write = (j) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify(j)); fs.renameSync(tmp, file); }
    finally { fs.rmSync(tmp, { force: true }); }
  };
  const list = (j, kind, project) => (Array.isArray(j[kind][project]) ? j[kind][project] : []);
  const addPending = (j, hashes) => {
    const cur = new Set(Array.isArray(j.pendingReleases) ? j.pendingReleases : []);
    for (const h of Array.isArray(hashes) ? hashes : []) {
      if (HASH_RE.test(String(h))) cur.add(String(h));
    }
    j.pendingReleases = [...cur];
  };
  return {
    counts(project) { const j = read(); return { undo: list(j, "undo", project).length, redo: list(j, "redo", project).length }; },
    top(kind, project) { const a = list(read(), kind, project); return a.length ? a[a.length - 1] : null; },
    /** A phone cut happened: `step` {version, revision} is how to take it back; what was undone before is gone. */
    cut(project, step) {
      const j = read();
      j.undo[project] = [...list(j, "undo", project), step].slice(-STACK);
      delete j.redo[project];
      write(j);
    },
    /** Move the top of one stack to the other (`step` is how to go back again). */
    move(from, to, project, step) {
      const j = read();
      j[from][project] = list(j, from, project).slice(0, -1);
      j[to][project] = [...list(j, to, project), step].slice(-STACK);
      write(j);
    },
    /** The editor's own undo ran, or the project moved on: these checkpoints no longer describe it. */
    forget(project) { const j = read(); delete j.undo[project]; delete j.redo[project]; write(j); },
    /** Whether a sample may be stored with Cindy for the phone. Off until the user turns it on at the computer. */
    previewAllowed() { return read().allowPreview === true; },
    /** Turn it on or off. Off forgets every stored sample → the media hashes to let go (persisted until acked). */
    allowPreview(on) {
      const j = read(), gone = on === true ? [] : Object.values(j.previews).map((v) => v && v.media && v.media.hash).filter(Boolean);
      if (on !== true) {
        addPending(j, gone);
        j.previews = {};
      }
      j.allowPreview = on === true;
      write(j);
      return [...new Set(gone)];
    },
    /** All current preview records [{session, job}] so turning off preview can cancel in-flight jobs. */
    previewJobs() {
      const j = read();
      return Object.entries(j.previews).map(([session, v]) => ({ session, job: v && v.job })).filter((x) => x.job);
    },
    /** Forget one session's preview (e.g. leaving mobile page or returning to project list) → media hashes to release. */
    clearPreview(session) {
      const j = read(), v = j.previews[session];
      if (!v) return [];
      const hash = v && v.media && v.media.hash ? [v.media.hash] : [];
      addPending(j, hash);
      delete j.previews[session];
      write(j);
      return hash;
    },
    /** Samples of gone tasks, gone projects, or older than 24 h are forgotten → media hashes to release. */
    sweepPreviews(aliveSessions, aliveProjects, now) {
      const j = read(), gone = [], t = Number.isFinite(now) ? now : Date.now();
      let dirty = false;
      for (const [session, v] of Object.entries(j.previews)) {
        const taskGone = Array.isArray(aliveSessions) && !aliveSessions.includes(session);
        const projGone = Array.isArray(aliveProjects) && v && v.project && !aliveProjects.includes(v.project);
        const ageBase = v && (Number.isFinite(v.storedAt) ? v.storedAt : v.createdAt);
        const expired = Number.isFinite(ageBase) && (t - ageBase >= PREVIEW_TTL_MS);
        if (!taskGone && !projGone && !expired) continue;
        if (v && v.media && v.media.hash) gone.push(v.media.hash);
        delete j.previews[session];
        dirty = true;
      }
      if (dirty) {
        addPending(j, gone);
        write(j);
      }
      return [...new Set(gone)];
    },
    /** Earliest expiry timestamp (ms) among currently stored previews, or null when none exist. */
    nextExpiryAt() {
      const j = read();
      let earliest = null;
      for (const v of Object.values(j.previews)) {
        const ageBase = v && (Number.isFinite(v.storedAt) ? v.storedAt : v.createdAt);
        if (!Number.isFinite(ageBase)) continue;
        const exp = ageBase + PREVIEW_TTL_MS;
        if (earliest === null || exp < earliest) earliest = exp;
      }
      return earliest;
    },
    /** Persistent retry queue of deposited media hashes awaiting confirmed release_media(ok:true). */
    pendingReleases() { return read().pendingReleases; },
    /** Record media hashes that still need release_media (e.g. replaced hash or rejected late deposit). */
    queueRelease(hashes) {
      const j = read(), before = j.pendingReleases.length;
      addPending(j, hashes);
      if (j.pendingReleases.length !== before) write(j);
      return j.pendingReleases;
    },
    /** Remove only hashes whose release_media actually succeeded (ok: true). */
    ackReleased(hashes) {
      const ok = new Set((Array.isArray(hashes) ? hashes : []).map(String));
      if (!ok.size) return read().pendingReleases;
      const j = read(), before = j.pendingReleases.length;
      j.pendingReleases = j.pendingReleases.filter((h) => !ok.has(h));
      if (j.pendingReleases.length !== before) write(j);
      return j.pendingReleases;
    },
    get(kind, session) { const v = read()[kind][session]; return v && typeof v === "object" ? v : null; },
    set(kind, session, value) {
      const j = read(), evicted = [];
      if (value == null) delete j[kind][session]; else j[kind][session] = value;
      for (const k of Object.keys(j[kind]).slice(0, -100)) {
        if (kind === "previews") {
          const v = j[kind][k];
          if (v && v.media && v.media.hash) evicted.push(v.media.hash);
        }
        delete j[kind][k];
      }
      if (kind === "previews" && evicted.length) addPending(j, evicted);
      write(j);
      return [...new Set(evicted)];
    },
  };
}

module.exports = { EXPORT_PRESETS, SESSION_RE, MAX_CLIPS, MAX_VIEW_BYTES, MIN_CUT, PREVIEW_SEC, PREVIEW_TTL_MS, CHUNK_BYTES, MAX_PREVIEW_BYTES,
  projectCode, durationOf, timelineView, checkCut, previewWindow, previewFile, readChunk, createMobileStore };
