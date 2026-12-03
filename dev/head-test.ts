// Test page for lane M3: live webcam, live roll, counters for 40 tilts and 40 bobs. Not part of the real app.
import { DEFAULT_CONFIG } from "../src/shared/config";
import type { SegmentId } from "../src/shared/ids";
import type { HeadRollRow } from "../src/shared/protocols/logger";
import { MediaPipeHeadTracker } from "../src/app/head/mediapipe-head-tracker";

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

const cfg = DEFAULT_CONFIG;
const overlay = $<HTMLCanvasElement>("overlay");
const tracker = new MediaPipeHeadTracker({ cfg, video: $<HTMLVideoElement>("video"), debugOverlay: null });

type Mode = "tilt" | "bob";
const tally: Record<Mode, { left: number; right: number }> = { tilt: { left: 0, right: 0 }, bob: { left: 0, right: 0 } };
let running: Mode | null = null;
let keyLeft = 0;
let keyRight = 0;
const rows: HeadRollRow[] = [];

// The real input path: count genuine keydown events at the window, as the game will.
window.addEventListener("keydown", (e) => {
  if (e.key !== cfg.tilt.leftKey && e.key !== cfg.tilt.rightKey) return;
  const left = e.key === cfg.tilt.leftKey;
  if (left) keyLeft++;
  else keyRight++;
  $("kl").textContent = String(keyLeft);
  $("kr").textContent = String(keyRight);
  if (running) tally[running][left ? "left" : "right"]++;
  renderTally();
});

function renderTally(): void {
  for (const m of ["tilt", "bob"] as const) {
    const t = tally[m];
    $(`${m}-res`).textContent = `left ${t.left}, right ${t.right}, total ${t.left + t.right}${running === m ? "  (running)" : ""}`;
  }
}

tracker.onRoll((r) => {
  rows.push(r);
  if (rows.length % 30 === 0) $("rows").textContent = `${rows.length} rows`;
});

let lastPaint = 0;
tracker.onFrame((f) => {
  const now = performance.now();
  if (now - lastPaint < 50) return; // repaint about 20 times a second, the tracker itself is not throttled
  lastPaint = now;
  $("roll").textContent = f.roll_deg === null ? "--" : f.roll_deg.toFixed(1);
  $("dev").textContent = f.roll_deg === null ? "--" : (f.roll_deg - f.neutral_deg).toFixed(1);
  $("neutral").textContent = f.neutral_deg.toFixed(1);
  const face = $("face");
  face.textContent = f.face_found ? "yes" : "NO FACE";
  face.className = f.face_found ? "ok" : "fail";
  $("fps").textContent = f.fps === null ? "-" : `${f.fps.toFixed(1)} fps (floor ${cfg.validation.headStreamMinRateHz})`;
  const st = $("state");
  if (!f.face_found) st.textContent = "face lost (state held for up to " + cfg.tilt.dropoutHoldMs + " ms)";
  else st.textContent = f.armed ? "armed" : "waiting to re-arm (return below " + cfg.tilt.offDeg + " deg)";
});

tracker.onEvent((e) => {
  if (e.src === "head" && (e.ev === "face_lost" || e.ev === "face_found")) console.log("head event", e.ev, e.d);
});

setInterval(() => {
  const s = tracker.status();
  const el = $("link");
  el.textContent = `${s.state}: ${s.detail}`;
  el.className = s.state;
}, 500);

$("start").addEventListener("click", async () => {
  $<HTMLButtonElement>("start").disabled = true;
  try {
    await tracker.init();
    // PR1 is only a label here: the page is a stand-in for the session shell.
    tracker.start({ segment: "PR1" as SegmentId, attempt: 1 });
    $<HTMLButtonElement>("neutral-btn").disabled = false;
    $<HTMLButtonElement>("run").disabled = false;
    $<HTMLButtonElement>("csv").disabled = false;
  } catch (e) {
    console.error(e);
    $<HTMLButtonElement>("start").disabled = false;
  }
});

$("neutral-btn").addEventListener("click", async () => {
  const b = $<HTMLButtonElement>("neutral-btn");
  b.disabled = true;
  b.textContent = "Hold still...";
  try {
    const { neutral_deg } = await tracker.calibrateNeutral();
    b.textContent = `Neutral set: ${neutral_deg.toFixed(1)} deg (press to redo)`;
  } catch (e) {
    b.textContent = `Failed: ${(e as Error).message}`;
  }
  b.disabled = false;
});

$("overlay-on").addEventListener("change", (ev) => {
  tracker.debugOverlay = (ev.target as HTMLInputElement).checked ? overlay : null;
  if (!tracker.debugOverlay) overlay.getContext("2d")?.clearRect(0, 0, overlay.width, overlay.height);
});

$("run").addEventListener("click", () => {
  const btn = $<HTMLButtonElement>("run");
  if (running) {
    running = null;
    btn.textContent = "Start run";
  } else {
    running = $<HTMLSelectElement>("mode").value as Mode;
    tally[running] = { left: 0, right: 0 };
    btn.textContent = "Stop run";
  }
  renderTally();
});

$("reset-counts").addEventListener("click", () => {
  tally.tilt = { left: 0, right: 0 };
  tally.bob = { left: 0, right: 0 };
  keyLeft = 0;
  keyRight = 0;
  $("kl").textContent = "0";
  $("kr").textContent = "0";
  renderTally();
});

$("csv").addEventListener("click", () => {
  const lines = ["run_id,t_ms,roll_deg,face_found,frame_t_ms"];
  for (const r of rows) lines.push(`${r.run_id},${r.t_ms},${r.roll_deg ?? ""},${r.face_found},${r.frame_t_ms}`);
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "head_roll_test.csv";
  a.click();
  URL.revokeObjectURL(url);
});

renderTally();
