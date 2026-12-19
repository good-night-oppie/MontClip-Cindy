/* The phone editor's page model (pure; tested in Node): times, the visible part of the timeline, where a touch
   lands, what the in / out marks allow, and how the playhead maps into the quick sample. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MontClipMobile = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const MIN_CUT = 0.05;          // the worker's own floor (node/mobile.cjs)
  const MIN_SPAN = 2;            // the closest zoom: two seconds across the screen

  /** 1:05.3 — minutes, seconds and tenths; hours when there are any. */
  function clock(t) {
    const s = Math.max(0, Number(t) || 0), whole = Math.floor(s + 1e-6), tenth = Math.floor((s - whole + 1e-6) * 10);
    const h = Math.floor(whole / 3600), m = Math.floor((whole % 3600) / 60), sec = whole % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(sec).padStart(2, "0") + "." + tenth;
  }
  /** A project row's small print: 3 段 · 0:12 · 12-14 08:23 */
  function projectMeta(p) {
    const dur = p.duration == null ? "" : clock(p.duration).replace(/\.\d$/, "");
    const day = p.modified ? String(p.modified).slice(5, 16).replace("T", " ") : "";
    return [p.clips != null ? p.clips + " 段" : "", dur, day].filter(Boolean).join(" · ");
  }
  /** The part of the timeline on screen: {start, end}. `zoom` 1 shows all of it; each step halves the span, kept
   *  around `center` and inside the timeline. */
  function viewport(duration, zoom, center) {
    const d = Math.max(0, Number(duration) || 0);
    if (!(d > 0)) return { start: 0, end: 1 };
    const span = clamp(d / Math.max(1, Number(zoom) || 1), Math.min(MIN_SPAN, d), d);
    const start = clamp((Number(center) || 0) - span / 2, 0, d - span);
    return { start, end: start + span };
  }
  const maxZoom = (duration) => Math.max(1, Math.pow(2, Math.ceil(Math.log2(Math.max(1, (Number(duration) || 0) / MIN_SPAN)))));
  /** Where a touch at `x` px (of `width`) is on the timeline, in seconds, snapped to a frame. */
  function timeAt(x, width, view, duration, fps) {
    const w = Math.max(1, Number(width) || 1);
    const t = view.start + clamp(x / w, 0, 1) * (view.end - view.start);
    const f = Number(fps) > 0 ? Number(fps) : 30;
    return clamp(Math.round(t * f) / f, 0, Math.max(0, Number(duration) || 0));
  }
  /** A clip (or any span) as left / width in percent of the view, or null when it is off screen. */
  function place(start, duration, view) {
    const span = view.end - view.start, a = Math.max(start, view.start), b = Math.min(start + duration, view.end);
    if (!(b > a) || !(span > 0)) return null;
    return { left: ((a - view.start) / span) * 100, width: Math.max(0.4, ((b - a) / span) * 100) };
  }
  /** The marks as a cut: {from, to} when they make one, else null. */
  function cutRange(inPoint, outPoint, duration) {
    if (inPoint == null || outPoint == null) return null;
    const from = clamp(Math.min(inPoint, outPoint), 0, duration), to = clamp(Math.max(inPoint, outPoint), 0, duration);
    return to - from >= MIN_CUT ? { from, to } : null;
  }
  /** The playhead inside the quick sample: seconds into the sample's file, or null when it is outside it or the
   *  sample was made from an older revision of the timeline. */
  function sampleTime(t, sample, revision) {
    if (!sample || !sample.src || sample.revision !== revision) return null;
    return t >= sample.start - 1e-3 && t <= sample.end + 1e-3 ? clamp(t - sample.start, 0, sample.end - sample.start) : null;
  }
  /** Ticks for the ruler: a step that gives about five labels across the view. */
  function ticks(view) {
    const span = view.end - view.start, steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
    const step = steps.find((s) => span / s <= 6) || 7200, out = [];
    for (let t = Math.ceil(view.start / step) * step; t <= view.end + 1e-6; t += step) out.push({ t, left: ((t - view.start) / span) * 100 });
    return out;
  }
  /** Export percent for the bar and the words: 0–100, whole. */
  const percent = (p) => clamp(Math.round((Number(p) || 0) * 100), 0, 100);
  return { MIN_CUT, clamp, clock, projectMeta, viewport, maxZoom, timeAt, place, cutRange, sampleTime, ticks, percent };
});
