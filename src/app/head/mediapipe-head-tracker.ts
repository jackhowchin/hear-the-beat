/**
 * Browser half of the head tracker: opens the webcam, runs MediaPipe Face Landmarker on every video frame,
 * computes roll from the outer eye corners in pixel coordinates and hands one sample per frame to
 * `HeadTrackerCore`. Implements `HeadTrackerPort` by delegating to the core.
 *
 * Self-hosted: the model and the wasm runtime load from `<assetBase>/` (default `/mediapipe`, served from
 * `public/mediapipe/`, filled by `node tools/setup-mediapipe.mjs`). Nothing is fetched from a CDN, so the
 * tracker works with Wi-Fi off. The JS API comes from the version-pinned `@mediapipe/tasks-vision` package.
 *
 * Mirroring: landmarks are computed on the raw camera frame. The preview may be CSS-mirrored for the
 * participant; that does not touch the data. See `roll.ts`.
 *
 * Call `init()` (preflight) to load the model and open the camera. Frames are then processed continuously
 * so the frame rate and calibration work before a block. Events, roll rows and keys flow only between
 * `start()` and `stop()`.
 */
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import type { RunId } from "../../shared/ids";
import type { EventSink, HeadTrackerPort, HeadTrackerStart, LinkStatus, Unsubscribe } from "../../shared/ports";
import type { HeadRollRow } from "../../shared/protocols/logger";
import { masterMs, type MasterMs } from "../../shared/time";
import { HeadTrackerCore, type FrameReport } from "./head-tracker-core";
import { OUTER_EYE_CORNER_LEFT, OUTER_EYE_CORNER_RIGHT, rollFromEyeCorners, toPixels } from "./roll";

type ArrowKey = "ArrowLeft" | "ArrowRight";

export interface MediaPipeHeadTrackerOptions {
  cfg?: Config;
  run?: RunId;
  /** Where the model and wasm are served from. */
  assetBase?: string;
  /** Video element to use as the camera sink. Created (not attached to the page) when omitted. */
  video?: HTMLVideoElement;
  /** Where the real `keydown` events are dispatched. `document` reaches document and window listeners. */
  keyTarget?: EventTarget;
  /** True only when the camera source is already mirrored before MediaPipe sees it (some virtual cameras). */
  sourceMirrored?: boolean;
  /** Master clock. Defaults to `performance.now()`. */
  now?: () => number;
  /** Debug overlay canvas (eye corners and roll line). Null or omitted: nothing is drawn. Off by default. */
  debugOverlay?: HTMLCanvasElement | null;
}

/** Dispatch a genuine `keydown` so the game and a later IMU fallback share one input path. */
export function dispatchArrowKeydown(target: EventTarget, key: ArrowKey): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true, repeat: false }));
}

function describeError(e: unknown): string {
  const name = e instanceof DOMException || e instanceof Error ? e.name : "";
  const msg = e instanceof Error ? e.message : String(e);
  switch (name) {
    case "NotAllowedError":
      return "camera permission denied (allow the camera for this page in Chrome)";
    case "NotFoundError":
      return "no camera found";
    case "NotReadableError":
      return "camera is in use by another app or tab";
    case "OverconstrainedError":
      return "camera cannot supply the requested format";
    default:
      return msg;
  }
}

export class MediaPipeHeadTracker implements HeadTrackerPort {
  readonly video: HTMLVideoElement;
  debugOverlay: HTMLCanvasElement | null;

  private readonly core: HeadTrackerCore;
  private readonly cfg: Config;
  private readonly assetBase: string;
  private readonly sourceMirrored: boolean;
  private readonly now: () => number;

  private landmarker: FaceLandmarker | null = null;
  private stream: MediaStream | null = null;
  private initPromise: Promise<void> | null = null;
  /** The calibration in flight, so a second press joins it (see `calibrateNeutral`). */
  private calibrating: Promise<{ neutral_deg: number }> | null = null;
  private loopStop: (() => void) | null = null;
  private lastDetectTs = 0;
  private lastVideoTime = -1;
  private disposed = false;

  constructor(opts: MediaPipeHeadTrackerOptions = {}) {
    this.cfg = opts.cfg ?? DEFAULT_CONFIG;
    this.assetBase = (opts.assetBase ?? "/mediapipe").replace(/\/$/, "");
    this.sourceMirrored = opts.sourceMirrored ?? false;
    this.now = opts.now ?? (() => performance.now());
    this.video = opts.video ?? document.createElement("video");
    this.debugOverlay = opts.debugOverlay ?? null;
    const target = opts.keyTarget ?? document;
    this.core = new HeadTrackerCore({
      cfg: this.cfg,
      run: opts.run,
      now: () => masterMs(this.now()),
      dispatchKey: (k) => dispatchArrowKeydown(target, k),
    });
  }

  /* ---------- HeadTrackerPort ---------- */

  start(args: HeadTrackerStart): void {
    this.core.start(args);
    if (!this.initPromise) void this.init();
  }

  stop(): void {
    this.core.stop();
  }

  /**
   * Opens the camera and loads the model first if nothing has yet. The session shell calls this in setup, long
   * before the first game block's `start()`, so without it no frame would ever arrive and the wait for a face would
   * just time out. The core's face window starts only once the camera is open, so a permission prompt or a slow
   * model load does not eat into it. A camera that cannot open fails with the reason (permission denied, no camera,
   * in use by another app) instead of "too few frames with a face".
   */
  calibrateNeutral(): Promise<{ neutral_deg: number }> {
    // One calibration at a time: if the shell timed out and the operator presses Calibrate again while the camera is
    // still opening, the retry joins the one in flight instead of being rejected as "already running".
    if (!this.calibrating) {
      this.calibrating = (async () => {
        try {
          await this.init();
        } catch (e) {
          throw new Error(describeError(e));
        }
        return this.core.calibrateNeutral();
      })().finally(() => {
        this.calibrating = null;
      });
    }
    return this.calibrating;
  }

  onEvent(l: EventSink): Unsubscribe {
    return this.core.onEvent(l);
  }
  onRoll(l: (row: HeadRollRow) => void): Unsubscribe {
    return this.core.onRoll(l);
  }
  onKey(l: (key: ArrowKey) => void): Unsubscribe {
    return this.core.onKey(l);
  }
  /** Not part of the port: every frame with detector state, for the debug page. */
  onFrame(l: (r: FrameReport) => void): Unsubscribe {
    return this.core.onFrame(l);
  }

  status(): LinkStatus {
    return this.core.status();
  }

  dispose(): void {
    this.disposed = true;
    this.loopStop?.();
    this.loopStop = null;
    this.core.dispose();
    this.releaseCamera();
  }

  /** Stops the camera stream and closes the model, whatever has been opened so far. Safe to call twice. */
  private releaseCamera(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.landmarker?.close();
    this.landmarker = null;
  }

  /* ---------- camera and model ---------- */

  /** Load the model and open the camera. Safe to call twice; failure is reported by `status()` and rethrown. */
  init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.doInit().catch((e: unknown) => {
        // Release what a failed attempt had already opened, so a retry does not leave a second camera stream or a
        // second model running beside the first.
        this.releaseCamera();
        this.core.setFailure(describeError(e));
        this.initPromise = null;
        throw e;
      });
    }
    return this.initPromise;
  }

  private async assertAssets(): Promise<void> {
    // A dev server answers a missing file with its index page, so check the type as well as the status.
    const url = `${this.assetBase}/face_landmarker.task`;
    let res: Response;
    try {
      res = await fetch(url, { method: "HEAD" });
    } catch {
      throw new Error(`cannot reach ${url}`);
    }
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || type.includes("text/html")) {
      throw new Error(`${url} is missing: run "node tools/setup-mediapipe.mjs" once`);
    }
  }

  private async createLandmarker(): Promise<FaceLandmarker> {
    const fileset = await FilesetResolver.forVisionTasks(`${this.assetBase}/wasm`);
    const make = (delegate: "GPU" | "CPU") =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${this.assetBase}/face_landmarker.task`, delegate },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false,
      });
    try {
      return await make("GPU");
    } catch {
      return await make("CPU");
    }
  }

  private async doInit(): Promise<void> {
    await this.assertAssets();
    this.landmarker = await this.createLandmarker();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        width: { ideal: this.cfg.tilt.cameraWidthPx },
        height: { ideal: this.cfg.tilt.cameraHeightPx },
        frameRate: { ideal: this.cfg.tilt.nominalFrameRateHz },
      },
    });
    const v = this.video;
    v.muted = true;
    v.playsInline = true;
    v.srcObject = this.stream;
    await v.play();
    if (v.videoWidth === 0) await new Promise<void>((r) => v.addEventListener("loadeddata", () => r(), { once: true }));
    if (this.disposed) return;
    this.core.setReady(true);
    this.startLoop();
  }

  /* ---------- the frame loop ---------- */

  private startLoop(): void {
    const v = this.video;
    let stopped = false;
    this.loopStop = () => {
      stopped = true;
    };
    const hasRvfc = typeof (v as { requestVideoFrameCallback?: unknown }).requestVideoFrameCallback === "function";
    if (hasRvfc) {
      const tick = (_now: number, meta: VideoFrameCallbackMetadata) => {
        if (stopped) return;
        this.onFrame_(meta.mediaTime * 1000);
        v.requestVideoFrameCallback(tick);
      };
      v.requestVideoFrameCallback(tick);
    } else {
      // Fallback: one rAF per display frame, skipping repeats of the same video frame.
      const tick = () => {
        if (stopped) return;
        if (v.currentTime !== this.lastVideoTime) {
          this.lastVideoTime = v.currentTime;
          this.onFrame_(v.currentTime * 1000);
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }

  private onFrame_(frame_t_ms: number): void {
    const lm = this.landmarker;
    if (!lm) return;
    const v = this.video;
    const w = v.videoWidth;
    const h = v.videoHeight;
    let roll: number | null = null;
    let eyes: { a: { x: number; y: number }; b: { x: number; y: number } } | null = null;
    // detectForVideo needs a strictly increasing timestamp.
    const ts = Math.max(this.now(), this.lastDetectTs + 1);
    this.lastDetectTs = ts;
    try {
      const points = lm.detectForVideo(v, ts).faceLandmarks[0];
      const pa = points?.[OUTER_EYE_CORNER_RIGHT];
      const pb = points?.[OUTER_EYE_CORNER_LEFT];
      if (pa && pb) {
        // pixel coordinates, not normalized ones: the aspect ratio would skew the angle
        const a = toPixels(pa, w, h);
        const b = toPixels(pb, w, h);
        roll = rollFromEyeCorners(a, b, this.sourceMirrored);
        eyes = { a, b };
      }
    } catch {
      roll = null; // a failed inference counts as no face for that frame
    }
    const t: MasterMs = masterMs(this.now()); // stamped after inference: when the sample was processed
    this.core.processFrame({ t_ms: t, frame_t_ms, roll_deg: roll });
    this.drawOverlay(w, h, eyes);
  }

  private drawOverlay(w: number, h: number, eyes: { a: { x: number; y: number }; b: { x: number; y: number } } | null): void {
    const c = this.debugOverlay;
    if (!c) return;
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    if (!eyes) return;
    ctx.strokeStyle = "#00e676";
    ctx.fillStyle = "#00e676";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(eyes.a.x, eyes.a.y);
    ctx.lineTo(eyes.b.x, eyes.b.y);
    ctx.stroke();
    for (const p of [eyes.a, eyes.b]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
