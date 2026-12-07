import { BAND_HEX, DEVIATION_BANDS, DEVIATION_RANGE_MS, METRICS, SEGMENT_COLUMNS, buildRowCells, clampDeviation, deviationBand, headlineText, histogramBins, metricDomainMax, metricSpec, rampRgb, rgbCss, summarizeDeviations, textRgbOn } from "/logic.js";

const hexRgb = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });
const bandStyle = (band) => `background:${BAND_HEX[band]};color:${rgbCss(textRgbOn(hexRgb(BAND_HEX[band])))}`;

const view = document.getElementById("view");
const COLORS = { aud: "#f0a53a", hap: "#b48cf2", text: "#e6e9ee", muted: "#98a1ae", line: "#2f3641", panel: "#1a1e25", lead: "#6b7380", roll: "#9fb4cc", hit: "#e0705f", tilt: "#7fd6c8" };
const CUE_NAME = { aud: "sound", hap: "vibration" };
const GLYPH = { complete: "✓", incomplete: "!", missing: "×" };

const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined) e.append(kid.nodeType ? kid : document.createTextNode(kid));
  return e;
};
const api = async (path) => {
  const r = await fetch(path);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};
const fmt = (x, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? "n/a" : x.toFixed(d));
const signed = (x, d = 0) => (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(d);
const orderText = (g) => (g === "aud_first" ? "sound first" : g === "hap_first" ? "vibration first" : "order unknown");

/* ------------------------------------------------------------------ router */
let teardown = null;
function route() {
  if (teardown) teardown();
  teardown = null;
  const hash = location.hash.slice(1) || "/";
  const [pathPart, query = ""] = hash.split("?");
  const params = new URLSearchParams(query);
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", (pathPart === "/compare") === (a.dataset.nav === "compare") && !pathPart.startsWith("/p/")));
  view.replaceChildren();
  const run = pathPart.startsWith("/p/") ? participantView(decodeURIComponent(pathPart.slice(3)), params.get("seg")) : pathPart === "/compare" ? compareView() : matrixView();
  run.then((t) => (teardown = t || null)).catch((e) => view.replaceChildren(el("div", { class: "empty", text: `Could not load this view: ${e.message}` })));
}
window.addEventListener("hashchange", route);
route();

/* ------------------------------------------------------------------ matrix */
async function matrixView() {
  const people = await api("/api/participants");
  if (people.length === 0) {
    view.append(el("h2", { text: "Participants" }), el("div", { class: "empty", text: "No participant folders found in data/. Record a session with the rig, then reload this page." }));
    return;
  }
  let metric = sessionStorage.getItem("metric2") || "typical_miss_ms";
  const rows = new Map(); // folder -> summaries
  const select = el("select", { id: "metric", onchange: () => { metric = select.value; sessionStorage.setItem("metric2", metric); render(); } }, METRICS.map((m) => el("option", { value: m.key, text: m.label + (m.unit ? ` (${m.unit})` : "") })));
  select.value = metric;
  const legend = el("div", { class: "legend" });
  const status = el("span", { class: "loading" });
  const tableHost = el("div");
  view.append(
    el("h2", { text: "Participants by segment" }),
    el("div", { class: "controls" }, el("div", {}, el("label", { for: "metric", text: "Number and color show: " }), select), legend, status),
    el("div", { class: "keys" },
      el("span", {}, `${GLYPH.complete} complete (last complete attempt)`), el("span", {}, `${GLYPH.incomplete} incomplete or aborted`), el("span", {}, `${GLYPH.missing} missing`), el("span", {}, "n/a metric does not apply to this segment"),
      el("span", {}, el("span", { class: "dot aud" }), "cue is sound"), el("span", {}, el("span", { class: "dot hap" }), "cue is vibration")),
    tableHost,
    el("p", { class: "note", text: "Click a participant or a cell to open it. Numbers come from the raw logs and recordings (clap detector, event log, head-roll stream); the validator verdict is read from each session's derived/validation.json." }),
  );

  function render() {
    const spec = metricSpec(metric);
    const all = [...rows.values()].flat();
    const max = metricDomainMax(all, metric);
    if (spec.colorBy === "band") {
      const sw = (band, label) => el("span", { class: "bandkey", style: bandStyle(band), text: label });
      legend.replaceChildren(
        sw("good", `within ${DEVIATION_BANDS.greenMs} ms`), sw("fair", `${DEVIATION_BANDS.greenMs} to ${DEVIATION_BANDS.amberMs} ms`), sw("poor", `over ${DEVIATION_BANDS.amberMs} ms`),
        el("span", { text: `${spec.explain}. Display guide, not a pass mark.` }),
      );
    } else {
      const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => rgbCss(rampRgb(t))).join(", ");
      legend.replaceChildren(
        el("span", { text: "0" }), el("div", { class: "bar", style: `background: linear-gradient(90deg, ${stops})`, title: `starts at zero, ends at ${fmt(max, spec.decimals)}` }), el("span", { text: `${fmt(max, spec.decimals)}${spec.unit ? " " + spec.unit : ""}` }),
        el("span", { text: `${spec.explain}.${spec.fixedMax === null ? " Scale runs from 0 to the largest value shown." : ` Fixed 0 to ${spec.fixedMax} scale.`}` }),
      );
    }
    const head1 = el("tr", {}, el("th"), el("th", { colspan: 2, class: "grp", text: "Practice" }), el("th", { colspan: 2, class: "grp", text: "Cue only (no clap)" }), el("th", { colspan: 5, class: "grp", text: "Blocks" }));
    const head2 = el("tr", {}, el("th", { text: "Participant" }), SEGMENT_COLUMNS.map((s) => el("th", { text: s })));
    const body = people.map((p) => {
      const sums = rows.get(p.folder);
      const v = p.verdict;
      const rowhead = el("td", { class: "rowhead" },
        el("a", { href: `#/p/${encodeURIComponent(p.folder)}`, text: p.id }),
        v ? el("span", { class: `pill ${v.ok ? "pass" : "fail"}`, title: `${v.problems} problem(s), ${v.warnings} warning(s); source: ${v.source === "file" ? "derived/validation.json" : "validator run in memory"}`, text: v.ok ? "PASS" : "FAIL" }) : el("span", { class: "pill unknown", text: "?" }),
        el("span", { class: "order", text: orderText(p.orderGroup) }),
      );
      if (!sums) return el("tr", {}, rowhead, el("td", { colspan: SEGMENT_COLUMNS.length }, el("span", { class: "loading", text: "computing from the recordings..." })));
      const cells = buildRowCells(sums, metric, max);
      return el("tr", {}, rowhead, cells.map((c) => cellEl(c, p.folder)));
    });
    tableHost.replaceChildren(el("table", { class: "matrix" }, el("thead", {}, head1, head2), el("tbody", {}, body)));
  }

  function cellEl(c, folder) {
    const cls = ["cell", c.status];
    let style = "";
    if (c.status === "complete" && c.applies && c.band) style = bandStyle(c.band);
    else if (c.status === "complete" && c.applies && c.t !== null) {
      const bg = rampRgb(c.t);
      style = `background:${rgbCss(bg)};color:${rgbCss(textRgbOn(bg))}`;
    } else if (c.status === "complete") cls.push(c.applies ? "novalue" : "na");
    const btn = el("button", { class: cls.join(" "), style, title: c.title, "aria-label": c.title, disabled: c.status === "missing" ? true : null, onclick: () => (location.hash = `#/p/${encodeURIComponent(folder)}?seg=${c.segment}`) },
      el("span", { class: "glyph", text: GLYPH[c.status] }), c.text, c.modality === "aud" || c.modality === "hap" ? el("span", { class: `cue ${c.modality}`, title: `cue is ${CUE_NAME[c.modality]}` }) : null);
    return el("td", {}, btn);
  }

  render();
  let alive = true;
  let done = 0;
  for (const p of people) {
    if (!alive) break;
    status.textContent = `loading ${done + 1} of ${people.length}...`;
    try {
      rows.set(p.folder, (await api(`/api/row?folder=${encodeURIComponent(p.folder)}`)).summaries);
    } catch (e) {
      rows.set(p.folder, []);
    }
    done++;
    render();
  }
  status.textContent = "";
  return () => { alive = false; };
}

/* ------------------------------------------------------------------ compare */
async function compareView() {
  view.append(el("h2", { text: "Sound vs vibration" }));
  const data = await api("/api/compare");
  if (data.length === 0) {
    view.append(el("div", { class: "empty", text: "No participant folders found in data/." }));
    return;
  }
  const panels = el("div", { class: "panels" });
  view.append(panels,
    el("p", { class: "note", text: "One line per participant. Each dot is that participant's number in the block with that cue; \"1st\" and \"2nd\" show which cue they had first. Axes start at zero. Only participants with a complete block for both cues are drawn." }));
  panels.append(
    slopePanel("Clap offset SD (ms)", "SD of clap-to-nearest-beat offsets, clap-alone blocks B2 and B3. Lower is steadier. Dot color is the display guide, not a pass mark.", data, (d) => d.offsetSd, "ms", true),
    slopePanel("Tilts per minute", "Head tilts per minute, combined blocks B4 and B5.", data, (d) => d.tiltsPerMin, "/min"),
  );
}

function slopePanel(title, sub, data, pick, unit, bandDots = false) {
  const usable = data.filter((d) => Number.isFinite(pick(d).aud) && Number.isFinite(pick(d).hap));
  const W = 440, H = 300, L = 70, R = 120, T = 16, B = 40;
  const ns = "http://www.w3.org/2000/svg";
  const s = (tag, attrs = {}, text) => { const n = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); if (text !== undefined) n.textContent = text; return n; };
  const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": title });
  const top = Math.max(1e-9, ...usable.flatMap((d) => [pick(d).aud, pick(d).hap]));
  const step = niceStep(top / 4);
  const ymax = Math.ceil(top / step) * step || 1;
  const y = (v) => T + (H - T - B) * (1 - v / ymax);
  const xs = { aud: L + 60, hap: W - R - 20 };
  for (let v = 0; v <= ymax + 1e-9; v += step) {
    svg.append(s("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: v === 0 ? "#6b7380" : "#2a2f38", "stroke-width": v === 0 ? 1.5 : 1 }));
    svg.append(s("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end", class: "m", "font-size": 11 }, String(+v.toFixed(2))));
  }
  svg.append(s("text", { x: 12, y: T + (H - T - B) / 2, class: "m", "font-size": 11, transform: `rotate(-90 12 ${T + (H - T - B) / 2})`, "text-anchor": "middle" }, unit));
  for (const k of ["aud", "hap"]) svg.append(s("text", { x: xs[k], y: H - B + 20, "text-anchor": "middle", "font-size": 13, fill: COLORS[k], style: `fill:${COLORS[k]}` }, k === "aud" ? "Sound" : "Vibration"));
  if (bandDots) {
    for (const v of [DEVIATION_BANDS.greenMs, DEVIATION_BANDS.amberMs]) {
      if (v > ymax) continue;
      svg.append(s("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: "#566070", "stroke-dasharray": "2 4" }));
      svg.append(s("text", { x: W - R + 4, y: y(v) + 4, class: "m", "font-size": 10 }, `${v} guide`));
    }
  }
  const labels = { aud: [], hap: [] };
  for (const d of usable) {
    const a = pick(d).aud, h = pick(d).hap;
    svg.append(s("line", { x1: xs.aud, y1: y(a), x2: xs.hap, y2: y(h), stroke: "#8e97a5", "stroke-width": 1.5 }));
    for (const k of ["aud", "hap"]) {
      const v = pick(d)[k];
      svg.append(s("circle", { cx: xs[k], cy: y(v), r: 5.5, fill: bandDots ? BAND_HEX[deviationBand(v)] : COLORS[k], stroke: "#0c0e12" }));
      const first = (d.orderGroup === "aud_first") === (k === "aud");
      labels[k].push({ y: y(v) + 4, text: `${first ? "1st" : "2nd"} ${v.toFixed(1)}${k === "aud" ? "" : "  " + d.id}` });
    }
  }
  for (const k of ["aud", "hap"]) {
    labels[k].sort((p, q) => p.y - q.y);
    for (let i = 1; i < labels[k].length; i++) labels[k][i].y = Math.max(labels[k][i].y, labels[k][i - 1].y + 13);
    for (const l of labels[k]) svg.append(s("text", { x: xs[k] + (k === "aud" ? -10 : 10), y: l.y, "text-anchor": k === "aud" ? "end" : "start", class: "m", "font-size": 11 }, l.text));
  }
  svg.append(s("text", { x: W - R, y: T + 2, "text-anchor": "end", "font-size": 13, "font-weight": 600 }, `n = ${usable.length}`));
  const panel = el("div", { class: "panel" }, el("h3", { text: title }), el("div", { class: "sub", text: sub }), svg);
  if (usable.length === 0) panel.append(el("div", { class: "note", text: `No participant has complete blocks for both cues yet (${data.length} folder${data.length === 1 ? "" : "s"} found).` }));
  return panel;
}

function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

/* ------------------------------------------------------------------ participant view */
async function participantView(folder, wantSeg) {
  const info = await api(`/api/session?folder=${encodeURIComponent(folder)}`);
  const verdict = info.verdict;
  const when = info.startedIso ? new Date(info.startedIso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" }) : "unknown date";
  const formsLine = info.forms.length === 0 ? "no post-block forms" : info.forms.map((f) => {
        const shown = [["follow", f.follow], ["intuitive", f.intuitive], ["claps matched", f.clapsMatch], ["concentration", f.concentration], ["distraction", f.distraction], ["attention to beat", f.attentionSplit], ["steering affected", f.steering]].filter(([, v]) => v !== null && v !== undefined);
        const tlx = f.tlxMean === null || f.tlxMean === undefined ? "" : `TLX mean ${f.tlxMean.toFixed(1)}`;
        return `${f.segment}${f.modality ? ` (${CUE_NAME[f.modality]})` : ""}: ${[...shown.map(([k, v]) => `${k} ${v}`), tlx].filter(Boolean).join(", ")}`;
      }).join("  |  ") + (info.preferred ? `  |  prefers ${info.preferred === "aud" ? "sound" : info.preferred === "hap" ? "vibration" : info.preferred}` : "");
  const cal = info.calibration;
  const calText = !cal ? "no calibration.json" : `pre-advance ${cal.preAdvanceMs ?? "?"} ms, ${cal.runs ?? "?"} calibration run(s), test-retest ${cal.testRetestPass === null ? "not run" : cal.testRetestPass ? "pass" : "fail"}, cue-only peaks sound ${cal.cueOnlyPeaks?.aud ?? "?"} / vibration ${cal.cueOnlyPeaks?.hap ?? "?"} (0 is clean)`;

  const picker = el("div", { class: "picker" });
  const chips = el("div", { class: "chips" });
  const stage = el("div");
  const issues = [...info.problems.map((p) => ({ ...p, level: "problem" })), ...info.warnings.map((p) => ({ ...p, level: "warning" }))];
  const headline = el("div", { class: "headline" });
  const detailsBody = el("div");
  const blockNotes = el("div");
  detailsBody.append(
    el("div", { class: "facts" }, el("b", { text: "Validator: " }), verdict ? `${verdict.ok ? "PASS" : "FAIL"} with ${verdict.problems} problem(s) and ${verdict.warnings} warning(s) (${verdict.source === "file" ? "from derived/validation.json" : "run in memory, no file written"})` : "not available"),
    el("div", { class: "facts" }, el("b", { text: "Calibration: " }), calText),
    issues.length ? el("ul", {}, issues.map((i) => el("li", { text: `${i.level} ${i.code} at ${i.where}: ${i.message}` }))) : null,
    blockNotes,
  );
  view.append(
    el("div", { class: "phead" }, el("h2", { text: info.participantId }),
      verdict ? el("span", { class: `pill ${verdict.ok ? "pass" : "fail"}`, title: verdict.source === "file" ? "from derived/validation.json" : "validator run in memory", text: verdict.ok ? "PASS" : "FAIL" }) : el("span", { class: "pill unknown", text: "no verdict" }),
      el("span", { class: "muted", text: `${orderText(info.orderGroup)}  |  ${when}  |  ${info.folder}` })),
    el("div", { class: "facts" }, el("b", { text: "Forms (1 to 7): " }), formsLine),
    picker, headline, chips,
    el("details", { class: "details" }, el("summary", { text: "Details" }), detailsBody),
    stage,
  );

  const first = wantSeg && info.segments.find((s) => s.segment === wantSeg && s.status !== "missing") ? wantSeg
    : (info.segments.find((s) => s.status === "complete" && ["B4", "B5", "B2", "B3"].includes(s.segment)) || info.segments.find((s) => s.status !== "missing"))?.segment;
  let current = null;
  let viewer = null;

  for (const s of info.segments) {
    picker.append(el("button", { "data-seg": s.segment, disabled: s.status === "missing" ? true : null, title: `${s.segment}: ${s.status}${s.attempt ? ", attempt " + s.attempt : ""}`, onclick: () => select(s.segment) },
      `${GLYPH[s.status]} ${s.segment} `, s.modality === "aud" || s.modality === "hap" ? el("span", { class: `dot ${s.modality}` }) : null));
  }
  if (!first) {
    stage.append(el("div", { class: "empty", text: "This session has no recorded segments yet." }));
    return;
  }

  async function select(seg) {
    if (seg === current) return;
    current = seg;
    history.replaceState(null, "", `#/p/${encodeURIComponent(folder)}?seg=${seg}`);
    picker.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.seg === seg));
    if (viewer) viewer.destroy();
    viewer = null;
    stage.replaceChildren(el("div", { class: "loading", text: `Reading ${seg} (detecting claps in the recording)...` }));
    chips.replaceChildren();
    headline.replaceChildren();
    blockNotes.replaceChildren();
    try {
      const block = await api(`/api/block?folder=${encodeURIComponent(folder)}&seg=${seg}`);
      if (current !== seg) return;
      stage.replaceChildren();
      renderChips(block, chips, blockNotes);
      renderHeadline(block, headline);
      viewer = new LaneViewer(folder, block, stage);
    } catch (e) {
      stage.replaceChildren(el("div", { class: "empty", text: `${seg}: ${e.message}` }));
    }
  }
  await select(first);
  return () => { if (viewer) viewer.destroy(); };
}

function renderHeadline(b, host) {
  if (!b.hasClaps) {
    host.append(el("span", { class: "hl-none", text: b.hasGame ? "No clapping in this segment. Head roll below." : "No clapping in this segment." }));
    return;
  }
  const dev = summarizeDeviations(b.claps.filter((c) => c.inAnalysis).map((c) => c.offsetMs));
  const t = headlineText(dev);
  const chip = (text, band, title) => host.append(el("span", { class: `hl${band ? "" : " neutral"}`, style: band ? bandStyle(band) : "", title: title || null, text }));
  if (dev.n === 0) return chip(t.bias, null);
  // A median is only a meaningful "typical" when the claps are reasonably steady. When the spread is in the red
  // band the median can land near zero by chance, so the bias chip stays neutral instead of showing a green label.
  const scattered = dev.sdMs !== null && deviationBand(dev.sdMs) === "poor";
  chip(t.bias, scattered ? null : deviationBand(dev.medianMs), scattered ? "median of the signed deviations; not colored because the spread is too wide for a typical value to mean much" : "median of the signed deviations; colored by the display guide");
  if (dev.sdMs !== null) chip(t.spread, deviationBand(dev.sdMs), "sample SD of the deviations; colored with the same display guide");
  chip(t.within, null);
  host.append(el("span", { class: "hl-note", text: `Colors: green within ${DEVIATION_BANDS.greenMs} ms, amber to ${DEVIATION_BANDS.amberMs} ms, red beyond. A display guide, not a pass mark.` }));
}

function renderChips(b, chips, notes) {
  const q = b.quality;
  const add = (text, warn, title) => chips.append(el("span", { class: `chip${warn ? " warn" : ""}`, text, title: title || null }));
  add(`${b.segment} attempt ${b.attempt}${b.status === "incomplete" ? " (INCOMPLETE, no complete attempt)" : ""}`, b.status === "incomplete");
  if (b.modality === "aud" || b.modality === "hap") chips.append(el("span", { class: "chip" }, el("span", { class: `dot ${b.modality}` }), `cue is ${CUE_NAME[b.modality]}`));
  add(q.pcmGaps.length === 0 ? "PCM gaps: none" : `PCM gaps: ${q.pcmGaps.length}, lost ${q.pcmGaps.reduce((a, g) => a + g.lostMs, 0).toFixed(1)} ms`, q.pcmGaps.length > 0, "from the server's chunk index");
  if (q.wavFrames !== null && q.expectedFrames !== null) {
    const dMs = ((q.wavFrames - q.expectedFrames) / b.sampleRate) * 1000;
    add(`WAV ${q.wavFrames.toLocaleString("en-US")} of ${q.expectedFrames.toLocaleString("en-US")} frames (${signed(dMs, 0)} ms)`, Math.abs(dMs) > q.wavToleranceMs, `validator tolerance ${q.wavToleranceMs} ms`);
  }
  if (b.hasGame) {
    add(`face lost ${q.faceLostShare === null ? "n/a" : (q.faceLostShare * 100).toFixed(1) + "%"}`, q.faceLostShare !== null && q.faceLostShare > 0.2);
    add(`head stream ${fmt(q.headRateHz, 1)} Hz`, q.headRateHz !== null && q.headRateHz < 25);
    const m = b.game?.mapping;
    if (m) add(`audio clock vs T0 mapping: ${signed(m.t0DifferenceMs, 1)} ms`, Math.abs(m.t0DifferenceMs) > 10, "master-to-audio offset from the logged clock_audio samples minus the offset implied by the block's T0 and ctxT0_frame");
  }
  if (q.notes.length) notes.append(el("div", { class: "facts" }, el("b", { text: `Validator notes for ${b.segment}: ` })), el("ul", {}, q.notes.map((n) => el("li", { text: `${n.level} ${n.code}: ${n.message}` }))));
}

/* ------------------------------------------------------------------ lanes */
// Hidden by default, kept for later: full-height beat lines and tilt triangles.
const OPTIONS = { beatLines: false, tiltMarkers: false };
const HIST_W = 170;

class LaneViewer {
  constructor(folder, block, host) {
    this.folder = folder;
    this.b = block;
    this.dur = block.durationSec;
    this.v0 = 0;
    this.v1 = this.dur;
    this.env = null;
    this.envReq = 0;
    this.hoverX = null;
    this.showHead = true;
    const g = block.game;
    this.headOk = !!(block.hasGame && g && g.available);
    this.analysed = block.claps.filter((c) => c.inAnalysis);
    this.toolbar = el("div", { class: "toolbar" },
      el("button", { text: "Zoom in", onclick: () => this.zoom(0.5) }), el("button", { text: "Zoom out", onclick: () => this.zoom(2) }), el("button", { text: "Fit", onclick: () => this.setView(0, this.dur) }),
      el("span", { text: "wheel zooms, drag pans" }),
      block.hasGame ? el("label", { class: "toggle" }, el("input", { type: "checkbox", checked: true, onchange: (e) => { this.showHead = e.target.checked; this.resize(); } }), " Show head tilt and hits") : null,
      (this.readout = el("span", { class: "readout" })));
    this.legend = block.hasClaps ? this.makeLegend() : null;
    this.canvas = el("canvas");
    this.note = el("div", { class: "note" });
    host.append(this.toolbar, this.legend, el("div", { class: "lanes" }, this.canvas), this.note);
    this.updateNote();
    this.bind();
    this.resize();
  }

  makeLegend() {
    const sw = (c, t) => el("span", {}, el("span", { class: "sw", style: `background:${c}` }), t);
    const out = this.analysed.filter((c) => clampDeviation(c.offsetMs).outside).length;
    return el("div", { class: "keys chartkey" },
      sw(BAND_HEX.good, `within ${DEVIATION_BANDS.greenMs} ms`), sw(BAND_HEX.fair, `${DEVIATION_BANDS.greenMs} to ${DEVIATION_BANDS.amberMs} ms`), sw(BAND_HEX.poor, `over ${DEVIATION_BANDS.amberMs} ms`),
      el("span", { class: "muted", text: "display guide, not a pass mark" }),
      el("span", {}, el("span", { class: "tickkey" }), "no clap on that beat"),
      el("span", { class: "muted", text: `fixed range ±${DEVIATION_RANGE_MS} ms; ${out} clap${out === 1 ? "" : "s"} beyond it drawn at the edge as triangles` }));
  }

  updateNote() {
    const b = this.b, g = b.game;
    const parts = [];
    if (b.hasGame && g && !g.available) parts.push(`Head lane left out: ${g.reason}. Nothing was guessed.`);
    else if (g?.mapping) parts.push(`Head roll is placed on the audio timeline with the logged clock_audio samples (spread ${g.mapping.spreadMs.toFixed(2)} ms over ${g.mapping.samples} samples).`);
    if (b.hasClaps) parts.push("Deviation is the clap onset minus the nearest beat, so no clap can be farther than half a beat from one.");
    parts.push("Time is seconds of AudioContext time since the first recorded sample.");
    this.note.textContent = parts.join(" ");
  }

  destroy() {
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("mouseup", this.onUp);
    window.removeEventListener("mousemove", this.onMove);
    clearTimeout(this.timer);
    this.dead = true;
  }

  layout() {
    const b = this.b;
    const gutter = 128, right = 14, titleH = 18, gap = 6, axis = 48;
    const x1 = this.cssW - right - (b.hasClaps ? HIST_W : 0);
    const out = { x0: gutter, x1, histX0: x1 + 26, histX1: this.cssW - right };
    let y = 4;
    const add = (id, h) => { out[id] = { y: y + titleH, h }; y += titleH + h + gap; };
    if (b.hasClaps) add("m", 270);
    add("w", 70);
    if (this.headOk && this.showHead) add("g", 80);
    out.axisY = y;
    out.total = y + axis;
    return out;
  }

  resize() {
    this.onResize = this.onResize || (() => this.resize());
    window.addEventListener("resize", this.onResize);
    this.cssW = this.canvas.parentElement.clientWidth || 900;
    const lay = this.layout();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.cssW * dpr);
    this.canvas.height = Math.round(lay.total * dpr);
    this.canvas.style.height = `${lay.total}px`;
    this.dpr = dpr;
    this.fetchEnv();
    this.draw();
  }

  xOf(t) { const l = this.lay; return l.x0 + ((t - this.v0) / (this.v1 - this.v0)) * (l.x1 - l.x0); }
  tOf(x) { const l = this.lay; return this.v0 + ((x - l.x0) / (l.x1 - l.x0)) * (this.v1 - this.v0); }

  setView(a, b) {
    const span = Math.max(0.01, Math.min(this.dur, b - a));
    let s = a;
    if (s < 0) s = 0;
    if (s + span > this.dur) s = this.dur - span;
    this.v0 = s;
    this.v1 = s + span;
    this.draw();
    this.scheduleEnv();
  }

  zoom(factor, anchorT) {
    const c = anchorT ?? (this.v0 + this.v1) / 2;
    const span = (this.v1 - this.v0) * factor;
    const k = (c - this.v0) / (this.v1 - this.v0);
    this.setView(c - k * span, c - k * span + span);
  }

  bind() {
    const cv = this.canvas;
    cv.addEventListener("wheel", (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      this.zoom(Math.exp(e.deltaY * 0.0015), this.tOf(e.clientX - r.left));
    }, { passive: false });
    let drag = null;
    cv.addEventListener("mousedown", (e) => { drag = { x: e.clientX, v0: this.v0, v1: this.v1 }; cv.classList.add("drag"); });
    this.onMove = (e) => {
      const r = cv.getBoundingClientRect();
      if (drag) {
        const dt = ((e.clientX - drag.x) / (this.lay.x1 - this.lay.x0)) * (drag.v1 - drag.v0);
        this.setView(drag.v0 - dt, drag.v1 - dt);
      }
      const x = e.clientX - r.left;
      this.hoverX = x >= this.lay.x0 && x <= this.lay.x1 && e.clientY >= r.top && e.clientY <= r.bottom ? x : null;
      this.updateReadout();
      if (!drag) this.draw();
    };
    this.onUp = () => { drag = null; cv.classList.remove("drag"); };
    cv.addEventListener("mouseleave", () => { this.hoverX = null; this.updateReadout(); this.draw(); });
    window.addEventListener("mousemove", this.onMove);
    window.addEventListener("mouseup", this.onUp);
  }

  updateReadout() {
    if (this.hoverX === null) { this.readout.textContent = `view ${this.v0.toFixed(2)} to ${this.v1.toFixed(2)} s of ${this.dur.toFixed(1)} s`; return; }
    const t = this.tOf(this.hoverX);
    const tolT = (6 / (this.lay.x1 - this.lay.x0)) * (this.v1 - this.v0);
    const nearest = (list) => list.reduce((best, c) => (Math.abs(c.t - t) < Math.abs((best?.t ?? 1e9) - t) ? c : best), null);
    const clap = nearest(this.b.claps);
    let s = `t = ${t.toFixed(3)} s`;
    if (clap && Math.abs(clap.t - t) <= tolT) s += `  |  clap ${signed(clap.offsetMs, 0)} ms from beat ${clap.beatK}${clap.inAnalysis ? "" : " (lead-in, not counted)"}`;
    else {
      const beat = nearest(this.b.beats);
      if (beat && Math.abs(beat.t - t) <= tolT) s += `  |  beat ${beat.k}${beat.inAnalysis ? "" : " (lead-in)"}`;
    }
    this.readout.textContent = s;
  }

  scheduleEnv() { clearTimeout(this.timer); this.timer = setTimeout(() => this.fetchEnv(), 70); }

  async fetchEnv() {
    if (this.dead || !this.cssW) return;
    const lay = this.layout();
    const cols = Math.max(50, Math.round(lay.x1 - lay.x0));
    const req = ++this.envReq;
    const { v0, v1 } = this;
    try {
      const j = await api(`/api/envelope?folder=${encodeURIComponent(this.folder)}&seg=${this.b.segment}&t0=${v0}&t1=${v1}&cols=${cols}`);
      if (this.dead || req !== this.envReq) return;
      this.env = j;
      this.draw();
    } catch (e) { /* keep the previous envelope */ }
  }

  draw() {
    if (this.dead) return;
    const lay = (this.lay = this.layout());
    const ctx = this.canvas.getContext("2d");
    const b = this.b;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, lay.total);
    ctx.font = "11px ui-sans-serif, -apple-system, Helvetica, Arial, sans-serif";
    const text = (s, x, y, color = COLORS.muted, align = "left", back = false) => {
      ctx.textAlign = align;
      if (back) { const w = ctx.measureText(s).width; ctx.fillStyle = "rgba(23,27,33,0.88)"; ctx.fillRect(align === "right" ? x - w - 3 : x - 3, y - 11, w + 6, 15); }
      ctx.fillStyle = color;
      ctx.fillText(s, x, y);
    };
    const { x0, x1 } = lay;
    const inView = (t) => t >= this.v0 && t <= this.v1;
    const title = (r, s, color = COLORS.text) => text(s, x0 - 120, r.y - 6, color);
    for (const id of ["m", "w", "g"]) if (lay[id]) { ctx.fillStyle = "#171b21"; ctx.fillRect(x0, lay[id].y, x1 - x0, lay[id].h); }
    const clip = (r, fn) => { ctx.save(); ctx.beginPath(); ctx.rect(x0, r.y - 1, x1 - x0, r.h + 2); ctx.clip(); fn(); ctx.restore(); };
    const bandOf = (c) => BAND_HEX[deviationBand(c.offsetMs)];
    const firstAnalysed = b.beats.find((x) => x.inAnalysis);

    /* main chart: how far from the beat */
    if (lay.m) {
      const r = lay.m;
      const R = DEVIATION_RANGE_MS;
      const yD = (ms) => r.y + r.h / 2 - (ms / R) * (r.h / 2 - 10);
      title(r, "How far from the beat");
      text("ms, late up, early down", x0 + 10, r.y - 6, COLORS.muted);
      clip(r, () => {
        // zero +/- green limit zone
        ctx.fillStyle = "rgba(63,181,106,0.16)";
        ctx.fillRect(x0, yD(DEVIATION_BANDS.greenMs), x1 - x0, yD(-DEVIATION_BANDS.greenMs) - yD(DEVIATION_BANDS.greenMs));
        // lead-in
        if (firstAnalysed) {
          const xe = Math.min(x1, this.xOf(firstAnalysed.t - b.ioiMs / 2000));
          if (xe > x0) {
            ctx.fillStyle = "rgba(160,170,185,0.14)";
            ctx.fillRect(x0, r.y, xe - x0, r.h);
            text("lead-in, not counted", x0 + 6, r.y + 14, "#c9ced6");
          }
        }
        // amber limit guides
        ctx.setLineDash([2, 4]); ctx.strokeStyle = "#566070"; ctx.lineWidth = 1;
        for (const s of [1, -1]) { const y = Math.round(yD(s * DEVIATION_BANDS.amberMs)) + 0.5; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke(); }
        ctx.setLineDash([]);
        ctx.strokeStyle = "#aab2be"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x0, Math.round(yD(0)) + 0.5); ctx.lineTo(x1, Math.round(yD(0)) + 0.5); ctx.stroke();
        // beats without a clap
        const hit = new Set(this.analysed.map((c) => c.beatK));
        ctx.strokeStyle = "#8d96a3"; ctx.lineWidth = 1.5; ctx.beginPath();
        for (const beat of b.beats) {
          if (!beat.inAnalysis || hit.has(beat.k) || !inView(beat.t)) continue;
          const x = Math.round(this.xOf(beat.t)) + 0.5;
          ctx.moveTo(x, yD(0) - 6); ctx.lineTo(x, yD(0) + 6);
        }
        ctx.stroke();
        // median line
        const med = b.metrics.median_offset_ms;
        if (typeof med === "number") {
          const cm = clampDeviation(med);
          ctx.setLineDash([6, 4]); ctx.strokeStyle = "#ffffff"; ctx.globalAlpha = 0.85; ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.moveTo(x0, yD(cm.value)); ctx.lineTo(x1, yD(cm.value)); ctx.stroke();
          ctx.setLineDash([]); ctx.globalAlpha = 1;
        }
        // claps
        for (const c of this.analysed) {
          if (!inView(c.t)) continue;
          const cl = clampDeviation(c.offsetMs);
          const x = this.xOf(c.t), y = yD(cl.value);
          ctx.fillStyle = bandOf(c); ctx.strokeStyle = "#0c0e12"; ctx.lineWidth = 1;
          ctx.beginPath();
          if (cl.outside) {
            const up = cl.outside === "late"; // the triangle points out of the chart
            ctx.moveTo(x, y + (up ? -3 : 3));
            ctx.lineTo(x - 5, y + (up ? 6 : -6)); ctx.lineTo(x + 5, y + (up ? 6 : -6));
            ctx.closePath();
          } else ctx.arc(x, y, 4.2, 0, Math.PI * 2);
          ctx.fill(); ctx.stroke();
        }
        if (typeof b.metrics.median_offset_ms === "number") {
          const med = b.metrics.median_offset_ms;
          text(`typical ${signed(med, 0)} ms`, x1 - 6, yD(clampDeviation(med).value) - 6, "#ffffff", "right", true);
        }
        // faint time labels
        const step = niceStep((this.v1 - this.v0) / 10);
        for (let t = Math.ceil(this.v0 / step) * step; t <= this.v1 + 1e-9; t += step) if (this.xOf(t) > x0 + 16) text(`${+t.toFixed(3)} s`, this.xOf(t), r.y + r.h - 3, "#6f7885", "center");
      });
      // y labels
      const yl = (ms, label, color = COLORS.muted) => text(label, x0 - 6, yD(ms) + 4, color, "right");
      yl(R, `+${R} late`); yl(DEVIATION_BANDS.amberMs, `+${DEVIATION_BANDS.amberMs}`); yl(DEVIATION_BANDS.greenMs, `+${DEVIATION_BANDS.greenMs}`);
      yl(0, "0 on the beat", COLORS.text);
      yl(-DEVIATION_BANDS.greenMs, `−${DEVIATION_BANDS.greenMs}`); yl(-DEVIATION_BANDS.amberMs, `−${DEVIATION_BANDS.amberMs}`); yl(-R, `−${R} early`);

      // histogram on the shared y axis
      const h = histogramBins(this.analysed.map((c) => c.offsetMs));
      const mx = Math.max(1, ...h.bins.map((x) => x.count), h.early, h.late);
      const bw = lay.histX1 - lay.histX0 - 26;
      text("claps per 25 ms", lay.histX0, r.y - 6, COLORS.text);
      ctx.strokeStyle = "#566070"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(lay.histX0 + 0.5, r.y); ctx.lineTo(lay.histX0 + 0.5, r.y + r.h); ctx.stroke();
      for (const bin of h.bins) {
        if (bin.count === 0) continue;
        const top = yD(bin.hi), bot = yD(bin.lo);
        const len = (bin.count / mx) * bw;
        ctx.fillStyle = BAND_HEX[deviationBand((bin.lo + bin.hi) / 2)];
        ctx.fillRect(lay.histX0 + 1, top + 1, len, Math.max(1, bot - top - 2));
        text(String(bin.count), lay.histX0 + 1 + len + 4, (top + bot) / 2 + 4, "#c9ced6");
      }
      if (h.late) text(`${h.late} beyond +${R}`, lay.histX1, r.y + 12, "#ff8a80", "right", true);
      if (h.early) text(`${h.early} beyond −${R}`, lay.histX0 + 4, r.y + r.h - 4, BAND_HEX.poor);
    }

    /* waveform strip */
    {
      const r = lay.w;
      const amp = Math.max(0.01, Math.ceil(b.peak * 1.05 * 100) / 100);
      const yMid = r.y + r.h / 2;
      const yA = (v) => yMid - (v / amp) * (r.h / 2 - 3);
      title(r, "Mic recording");
      text("linear, full scale = 1.0", x0 + 10, r.y - 6, COLORS.muted);
      ctx.strokeStyle = "#2f3641"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x0, Math.round(yMid) + 0.5); ctx.lineTo(x1, Math.round(yMid) + 0.5); ctx.stroke();
      clip(r, () => {
        if (this.env) {
          ctx.strokeStyle = "#cfd6e0"; ctx.lineWidth = 1; ctx.beginPath();
          const e = this.env;
          for (let c = 0; c < e.cols; c++) {
            const mn = e.min[c], mx = e.max[c];
            if (mn === null || mx === null) continue;
            const x = this.xOf(e.t0 + ((c + 0.5) * (e.t1 - e.t0)) / e.cols);
            const ya = yA(mx), yb = Math.max(yA(mn), ya + 1);
            ctx.moveTo(x, ya); ctx.lineTo(x, yb);
          }
          ctx.stroke();
        }
        for (const c of b.claps) {
          if (!inView(c.t)) continue;
          const x = this.xOf(c.t);
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(x - 4, r.y + 1); ctx.lineTo(x + 4, r.y + 1); ctx.lineTo(x, r.y + 8); ctx.closePath();
          if (c.inAnalysis) { ctx.fillStyle = bandOf(c); ctx.strokeStyle = "#0c0e12"; ctx.fill(); ctx.stroke(); }
          else { ctx.strokeStyle = "#9aa3b0"; ctx.stroke(); }
        }
        if (OPTIONS.beatLines) {
          ctx.strokeStyle = COLORS.lead; ctx.globalAlpha = 0.5;
          ctx.beginPath();
          for (const beat of b.beats) if (inView(beat.t)) { const x = Math.round(this.xOf(beat.t)) + 0.5; ctx.moveTo(x, r.y); ctx.lineTo(x, r.y + r.h); }
          ctx.stroke(); ctx.globalAlpha = 1;
        }
      });
      text(`+${amp.toFixed(2)}`, x0 - 6, r.y + 10, COLORS.muted, "right");
      text(`−${amp.toFixed(2)}`, x0 - 6, r.y + r.h - 2, COLORS.muted, "right");
    }

    /* head roll strip */
    if (lay.g) {
      const r = lay.g;
      const g = b.game;
      title(r, "Head roll");
      text(`degrees from neutral (${g.neutralDeg === null ? "?" : g.neutralDeg.toFixed(1)}°); white line is a hit`, x0 + 10, r.y - 6, COLORS.muted);
      const neutral = g.neutralDeg ?? 0;
      const maxAbs = Math.max(30, ...g.roll.roll.map((v) => Math.abs(v - neutral)));
      const range = Math.ceil(maxAbs / 10) * 10;
      const yR = (v) => r.y + r.h / 2 - ((v - neutral) / range) * (r.h / 2 - 4);
      clip(r, () => {
        ctx.strokeStyle = "#566070"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x0, Math.round(yR(neutral)) + 0.5); ctx.lineTo(x1, Math.round(yR(neutral)) + 0.5); ctx.stroke();
        ctx.strokeStyle = COLORS.roll; ctx.lineWidth = 1.3; ctx.beginPath();
        let started = false;
        for (let i = 0; i < g.roll.t.length; i++) {
          const t = g.roll.t[i];
          if (t < this.v0 - 1 || t > this.v1 + 1) { started = false; continue; }
          const x = this.xOf(t), y = yR(g.roll.roll[i]);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
        if (OPTIONS.tiltMarkers) {
          for (const tl of g.tilts) {
            if (!inView(tl.t)) continue;
            const x = this.xOf(tl.t), y = tl.rollDeg === null ? yR(neutral) : yR(tl.rollDeg), d = tl.dir === "right" ? 1 : -1;
            ctx.fillStyle = COLORS.tilt; ctx.beginPath(); ctx.moveTo(x + 6 * d, y); ctx.lineTo(x - 3 * d, y - 5); ctx.lineTo(x - 3 * d, y + 5); ctx.closePath(); ctx.fill();
          }
        }
        for (const h of g.hits) {
          if (!inView(h.t)) continue;
          const x = this.xOf(h.t);
          ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, r.y); ctx.lineTo(x, r.y + r.h); ctx.stroke();
        }
      });
      text(`+${range}°`, x0 - 6, r.y + 10, COLORS.muted, "right");
      text(`−${range}°`, x0 - 6, r.y + r.h - 2, COLORS.muted, "right");
    }

    /* shared time axis, with the beats as small ticks */
    {
      const y = lay.axisY + 16;
      ctx.strokeStyle = "#4a515c"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x0, y + 0.5); ctx.lineTo(x1, y + 0.5); ctx.stroke();
      for (const beat of b.beats) {
        if (!inView(beat.t)) continue;
        const x = Math.round(this.xOf(beat.t)) + 0.5;
        ctx.strokeStyle = beat.inAnalysis ? "#c9ced6" : "#6b7380";
        ctx.beginPath(); ctx.moveTo(x, y - 6); ctx.lineTo(x, y); ctx.stroke();
      }
      const step = niceStep((this.v1 - this.v0) / 10);
      ctx.strokeStyle = "#4a515c";
      for (let t = Math.ceil(this.v0 / step) * step; t <= this.v1 + 1e-9; t += step) {
        const x = Math.round(this.xOf(t)) + 0.5;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + 5); ctx.stroke();
        text(`${+t.toFixed(3)}`, x, y + 18, COLORS.muted, "center");
      }
      text("beats (grey: lead-in)", x0 - 8, y - 1, COLORS.muted, "right");
      text("time, s", x0 - 8, y + 18, COLORS.muted, "right");
    }

    if (this.hoverX !== null) {
      ctx.strokeStyle = "rgba(255,255,255,0.3)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(this.hoverX) + 0.5, 0); ctx.lineTo(Math.round(this.hoverX) + 0.5, lay.axisY + 16); ctx.stroke();
    }
    if (this.hoverX === null) this.updateReadout();
  }
}
