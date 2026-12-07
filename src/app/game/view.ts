/**
 * Three.js view of a `GameSnapshot`: a goofy low-poly person at the far end throws eggs at the player, who is seen
 * from behind and dodges between the lanes. Flat-shaded procedural geometry only: no textures, models, fonts or
 * audio. The view holds no game state of its own: `render(snapshot)` draws what the sim says, and every animation
 * (the throw, the lean, the splat, the flash) is derived from successive snapshots and sim time. Nothing is drawn
 * before its obstacle exists in the snapshot, so the scene gives no early warning.
 *
 * One obstacle is one egg per blocked lane, flying in a straight line at the exact x of its lane. The timing map
 * between the sim's resolution of an obstacle and the drawn egg is in `view-anim.ts`. A hit (`hitLane != null`)
 * splats on the player in the frame the sim resolves it. Presentation sizes below are not study tunables (lane
 * count, lane width, speed, spawn distance and obstacle length come from the config).
 */
import {
  AmbientLight,
  BackSide,
  CircleGeometry,
  DirectionalLight,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PerspectiveCamera,
  Quaternion,
  Scene,
  Shape,
  ShapeGeometry,
  Euler,
  Color,
  Vector3,
  WebGLRenderer,
} from "three";
import type { Config } from "../../shared/config";
import { armAssignment, eggAhead, isFreshResolution, isFreshSpawn, leanTarget, smoothTo, throwPhase, THROW_MS, type Arm } from "./view-anim";
import { createPlayer, createThrower } from "./view-chars";
import { createScenery } from "./view-scenery";
import type { GameSnapshot } from "./sim";

const VIEW = {
  camera: { fovDeg: 50, y: 5.4, behind: 8.4, lookY: 0.2, lookAhead: 12 },
  maxPixelRatio: 2,
  /** Egg: width as a fraction of a lane, centre height (player's torso), long-axis stretch. */
  eggWidthFraction: 0.7,
  eggY: 1.4,
  eggStretch: 1.3,
  eggOutline: 1.12,
  eggColor: 0xfff3c8,
  eggEmissive: 0x4a4228,
  eggOutlineColor: 0x2b1d0e,
  eggCapacity: 32,
  /** Front of the player's chest, ahead of the player's centre. An egg touches it at `eggRadius + this`. */
  chestFront: 0.3,
  /** A passed egg is scaled away between these distances ahead of the player (negative = behind). */
  eggFadeStart: -3.5,
  eggFadeEnd: -5.2,
  /** The thrower stands this far beyond the spawn distance. */
  throwerBeyond: 2.0,
  throwerScale: 1.3,
  leanMaxRad: 0.38,
  leanTauMs: 55,
  yolk: 0xffa000,
  yolkLight: 0xffd400,
  shell: 0xfff8e1,
  splatMs: 950,
  flashMs: 360,
  maxThrowStartAgeMs: 250,
  maxSplatLateMs: 200,
  chipsPerSplat: 14,
  splatSlots: 2,
} as const;

interface ObstacleState {
  hitHandled: boolean;
}

export interface GameView {
  render(s: GameSnapshot): void;
  /** Forget all obstacle state (a new game starts). */
  reset(): void;
  dispose(): void;
}

export function createGameView(opts: { container: HTMLElement; cfg: Config; hud: boolean }): GameView {
  const { container, cfg, hud } = opts;
  const g = cfg.game;
  const laneCenter = (g.laneCount - 1) / 2;
  const laneX = (lane: number) => (lane - laneCenter) * g.laneWidthUnits;
  const eggRadius = (g.laneWidthUnits * VIEW.eggWidthFraction) / 2;
  const contactAhead = eggRadius + VIEW.chestFront;
  const throwerAhead = g.obstacleSpawnAheadUnits + VIEW.throwerBeyond;

  if (getComputedStyle(container).position === "static") container.style.position = "relative";

  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, VIEW.maxPixelRatio));
  renderer.domElement.style.display = "block";
  container.appendChild(renderer.domElement);

  const scene = new Scene();
  scene.add(new AmbientLight(0xffffff, 1.7));
  const sun = new DirectionalLight(0xfff4e0, 1.5);
  sun.position.set(-6, 12, 8);
  scene.add(sun);

  const camera = new PerspectiveCamera(VIEW.camera.fovDeg, 1, 0.5, 500);
  camera.position.set(0, VIEW.camera.y, VIEW.camera.behind);
  camera.lookAt(0, VIEW.camera.lookY, -VIEW.camera.lookAhead);

  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => {
    disposables.push(x);
    return x;
  };

  const scenery = createScenery({
    scene,
    laneCount: g.laneCount,
    laneWidth: g.laneWidthUnits,
    spawnAhead: g.obstacleSpawnAheadUnits,
    behind: VIEW.camera.behind + 2,
  });

  // People
  const player = createPlayer();
  scene.add(player.group);
  const thrower = createThrower();
  thrower.group.position.set(0, 0, -throwerAhead);
  thrower.group.scale.setScalar(VIEW.throwerScale);
  scene.add(thrower.group);
  const shadowGeo = own(new CircleGeometry(1, 10));
  const shadowMat = own(new MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25, depthWrite: false }));
  const playerShadow = new Mesh(shadowGeo, shadowMat);
  playerShadow.rotation.x = -Math.PI / 2;
  playerShadow.scale.set(0.75, 0.5, 1);
  playerShadow.position.y = 0.17;
  scene.add(playerShadow);
  const throwerShadow = new Mesh(shadowGeo, shadowMat);
  throwerShadow.rotation.x = -Math.PI / 2;
  throwerShadow.scale.set(1.9, 1.4, 1);
  throwerShadow.position.set(0, 0.17, -throwerAhead);
  scene.add(throwerShadow);

  // Eggs: one instanced mesh for the eggs, one for their dark outlines (back faces), so each egg is a drawn shape
  // with a clear edge against both the grass and the lane tiles.
  const eggGeo = own(new IcosahedronGeometry(1, 1));
  const eggMat = own(new MeshLambertMaterial({ color: VIEW.eggColor, emissive: VIEW.eggEmissive, flatShading: true, fog: false }));
  const outlineMat = own(new MeshBasicMaterial({ color: VIEW.eggOutlineColor, side: BackSide, fog: false }));
  const eggs = own(new InstancedMesh(eggGeo, eggMat, VIEW.eggCapacity));
  const outlines = own(new InstancedMesh(eggGeo, outlineMat, VIEW.eggCapacity));
  eggs.frustumCulled = false;
  outlines.frustumCulled = false;
  scene.add(outlines, eggs);

  // Splat: a yellow-orange star (two layers) on the player's back, plus flying yolk and shell chips.
  const starShape = new Shape();
  const points = 14;
  for (let p = 0; p < points * 2; p++) {
    const a = (p / (points * 2)) * Math.PI * 2;
    const r = p % 2 === 0 ? 1 + 0.18 * Math.sin(p * 2.3) : 0.55 + 0.08 * Math.cos(p * 1.7);
    if (p === 0) starShape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else starShape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  starShape.closePath();
  const starGeo = own(new ShapeGeometry(starShape));
  const starOuterMat = own(new MeshBasicMaterial({ color: VIEW.yolk, side: DoubleSide, fog: false }));
  const starInnerMat = own(new MeshBasicMaterial({ color: VIEW.yolkLight, side: DoubleSide, fog: false }));
  interface SplatSlot {
    group: Group;
    start: number; // sim ms, or -1 when idle
    x: number;
  }
  const splats: SplatSlot[] = [];
  for (let k = 0; k < VIEW.splatSlots; k++) {
    const group = new Group();
    const outer = new Mesh(starGeo, starOuterMat);
    const inner = new Mesh(starGeo, starInnerMat);
    inner.scale.setScalar(0.62);
    inner.position.z = 0.01;
    inner.rotation.z = 0.3;
    group.add(outer, inner);
    group.visible = false;
    scene.add(group);
    splats.push({ group, start: -1, x: 0 });
  }
  let nextSplat = 0;
  const chipGeo = own(new IcosahedronGeometry(1, 0));
  const chipMat = own(new MeshBasicMaterial({ color: 0xffffff, fog: false }));
  const chips = own(new InstancedMesh(chipGeo, chipMat, VIEW.splatSlots * VIEW.chipsPerSplat));
  chips.frustumCulled = false;
  scene.add(chips);
  const chipDir: { vx: number; vy: number; vz: number; size: number }[] = [];
  for (let c = 0; c < VIEW.chipsPerSplat; c++) {
    const a = c * 2.399 + 0.4;
    const sp = 2.2 + ((c * 37) % 10) * 0.45;
    chipDir.push({ vx: Math.cos(a) * sp, vy: 3 + ((c * 53) % 7) * 0.55, vz: 1.2 + Math.sin(a) * sp * 0.6, size: 0.12 + ((c * 29) % 5) * 0.035 });
  }
  const zeroM = new Matrix4().makeScale(0, 0, 0);
  for (let k = 0; k < chips.count; k++) {
    chips.setMatrixAt(k, zeroM);
    chips.setColorAt(k, new Color(k % 2 === 0 ? VIEW.yolk : VIEW.shell));
  }
  if (chips.instanceColor) chips.instanceColor.needsUpdate = true;

  // HUD: the hit count only.
  let hudEl: HTMLDivElement | null = null;
  let hudHits = -1;
  if (hud) {
    hudEl = document.createElement("div");
    hudEl.style.cssText =
      "position:absolute;top:10px;left:14px;font:600 20px/1.2 ui-monospace,Menlo,Consolas,monospace;" +
      "color:#fff;text-shadow:0 1px 2px #000;pointer-events:none;user-select:none";
    container.appendChild(hudEl);
  }

  function resize(): void {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => resize()) : null;
  ro?.observe(container);

  // Derived animation state. All times are sim ms (snapshot.tSimMs), never the wall clock.
  const obstacleState = new Map<number, ObstacleState>();
  const armStart: Record<Arm, number> = { right: -1, left: -1 };
  const armYaw: Record<Arm, number> = { right: 0, left: 0 };
  let flashStart = -1;
  let hopStart = -1;
  let lean = 0;
  let lastT = -1;

  const euler = new Euler();
  const qTmp = new Quaternion();
  const mTmp = new Matrix4();
  const vTmp = new Vector3();
  const sTmp = new Vector3();
  const flashColor = new Color();

  function resetAnimation(): void {
    obstacleState.clear();
    armStart.right = armStart.left = -1;
    flashStart = -1;
    hopStart = -1;
    lean = 0;
    lastT = -1;
    for (const sp of splats) {
      sp.start = -1;
      sp.group.visible = false;
    }
    for (let k = 0; k < chips.count; k++) chips.setMatrixAt(k, zeroM);
    chips.instanceMatrix.needsUpdate = true;
  }

  function startSplat(t: number, x: number): void {
    const sp = splats[nextSplat]!;
    nextSplat = (nextSplat + 1) % splats.length;
    sp.start = t;
    sp.x = x;
    flashStart = t;
    hopStart = t;
  }

  function render(s: GameSnapshot): void {
    const t = s.tSimMs;
    if (t < lastT) resetAnimation();
    const dt = lastT < 0 ? 0 : t - lastT;
    lastT = t;
    const px = laneX(0) + s.ballX * g.laneWidthUnits;

    // Obstacles: new ids start a throw, hits start a splat, eggs are placed from the snapshot's z.
    let eggCount = 0;
    const seen = new Set<number>();
    for (const o of s.obstacles) {
      seen.add(o.id);
      let st = obstacleState.get(o.id);
      if (!st) {
        st = { hitHandled: false };
        obstacleState.set(o.id, st);
        if (isFreshSpawn(o.z, g.obstacleSpawnAheadUnits, g.speedUnitsPerSecond, VIEW.maxThrowStartAgeMs)) {
          for (const { lane, arm } of armAssignment(o.blockedLanes, g.laneCount, o.id)) {
            armStart[arm] = t;
            const shoulderX = (arm === "right" ? -1.3 : 1.3) * VIEW.throwerScale;
            armYaw[arm] = Math.max(-0.6, Math.min(0.6, Math.atan2(laneX(lane) - shoulderX, 2.4)));
          }
        }
      }
      if (o.hitLane !== null && !st.hitHandled) {
        st.hitHandled = true;
        if (isFreshResolution(o.z, g.obstacleLengthUnits, g.speedUnitsPerSecond, VIEW.maxSplatLateMs)) startSplat(t, px);
      }
      const d = eggAhead(o.z, g.obstacleLengthUnits, contactAhead);
      if (d < VIEW.eggFadeEnd) continue;
      const fade = d >= VIEW.eggFadeStart ? 1 : (d - VIEW.eggFadeEnd) / (VIEW.eggFadeStart - VIEW.eggFadeEnd);
      for (const lane of o.blockedLanes) {
        if (lane === o.hitLane) continue; // this egg is the splat now
        if (eggCount >= VIEW.eggCapacity) break;
        // straight line at the exact x of the lane; only the tumble depends on distance
        euler.set(-d * 0.9, 0, 0.25 * Math.sin(d * 0.7));
        qTmp.setFromEuler(euler);
        const r = eggRadius * fade;
        mTmp.compose(vTmp.set(laneX(lane), VIEW.eggY, -d), qTmp, sTmp.set(r, r * VIEW.eggStretch, r));
        eggs.setMatrixAt(eggCount, mTmp);
        const ro2 = VIEW.eggOutline;
        mTmp.compose(vTmp.set(laneX(lane), VIEW.eggY, -d), qTmp, sTmp.set(r * ro2, r * VIEW.eggStretch * ro2, r * ro2));
        outlines.setMatrixAt(eggCount, mTmp);
        eggCount++;
      }
    }
    for (const id of obstacleState.keys()) if (!seen.has(id)) obstacleState.delete(id);
    eggs.count = eggCount;
    outlines.count = eggCount;
    eggs.instanceMatrix.needsUpdate = true;
    outlines.instanceMatrix.needsUpdate = true;

    // Player: lean toward the lane being moved to, idle bob.
    lean = smoothTo(lean, leanTarget(s.ballX, s.targetLane, VIEW.leanMaxRad), dt, VIEW.leanTauMs);
    player.group.position.set(px, 0.04 * Math.sin(t / 240) + 0.04, 0);
    player.lean.rotation.z = -lean;
    playerShadow.position.x = px;

    // Flash: white pulse on the player right after a hit.
    const fAge = flashStart < 0 ? -1 : t - flashStart;
    let flash = 0;
    if (fAge >= 0 && fAge < VIEW.flashMs) flash = fAge < 120 ? 1 : 1 - (fAge - 120) / (VIEW.flashMs - 120);
    for (const m of player.flashMaterials) {
      m.emissive.copy(flashColor.setRGB(1, 1 - 0.25 * (1 - flash), 1 - 0.8 * (1 - flash)));
      m.emissiveIntensity = flash;
    }

    // Splats and chips.
    for (let k = 0; k < splats.length; k++) {
      const sp = splats[k]!;
      if (sp.start < 0) continue;
      const age = t - sp.start;
      if (age >= VIEW.splatMs) {
        sp.start = -1;
        sp.group.visible = false;
        for (let c = 0; c < VIEW.chipsPerSplat; c++) chips.setMatrixAt(k * VIEW.chipsPerSplat + c, zeroM);
        continue;
      }
      const pop = age < 90 ? (age / 90) * 1.25 : age < 170 ? 1.25 - ((age - 90) / 80) * 0.25 : 1;
      const out = age > VIEW.splatMs - 250 ? (VIEW.splatMs - age) / 250 : 1;
      const size = 0.95 * pop * out;
      sp.group.visible = true;
      sp.group.position.set(sp.x, 1.75 - 0.25 * Math.min(1, age / 600), 0.75);
      sp.group.rotation.set(-0.45, 0, age * 0.0004);
      sp.group.scale.setScalar(Math.max(0.001, size));
      const ts = age / 1000;
      for (let c = 0; c < VIEW.chipsPerSplat; c++) {
        const cd = chipDir[c]!;
        const cs = cd.size * out;
        mTmp.compose(vTmp.set(sp.x + cd.vx * ts, 1.6 + cd.vy * ts - 7 * ts * ts, 0.3 + cd.vz * ts), qTmp.identity(), sTmp.set(cs, cs, cs));
        chips.setMatrixAt(k * VIEW.chipsPerSplat + c, mTmp);
      }
    }
    chips.instanceMatrix.needsUpdate = true;

    // Thrower: wobble, arm swing, a hop when he scores a hit.
    const body = thrower.body;
    body.rotation.z = 0.035 * Math.sin(t / 380);
    thrower.head.rotation.z = 0.09 * Math.sin(t / 270 + 1);
    thrower.head.rotation.x = 0.04 * Math.sin(t / 310);
    let hop = 0;
    if (hopStart >= 0) {
      const hAge = t - hopStart;
      if (hAge >= 0 && hAge < 420) hop = 0.7 * Math.sin((Math.PI * hAge) / 420);
    }
    body.position.y = hop + 0.05 * Math.sin(t / 300 + 2);
    for (const arm of ["right", "left"] as const) {
      const node = arm === "right" ? thrower.armRight : thrower.armLeft;
      const age = armStart[arm] < 0 ? -1 : t - armStart[arm];
      const ph = age >= 0 && age < THROW_MS ? throwPhase(age) : 0;
      const side = arm === "right" ? -1 : 1;
      node.rotation.order = "YXZ";
      node.rotation.x = -(0.25 + ph * 2.0) + 0.05 * Math.sin(t / 330 + side);
      node.rotation.y = side * 0.12 + ph * (armYaw[arm] - side * 0.12);
      node.rotation.z = 0;
    }

    scenery.update(t);

    if (hudEl && s.hits !== hudHits) {
      hudHits = s.hits;
      hudEl.textContent = `Hits: ${s.hits}`;
    }
    renderer.render(scene, camera);
  }

  return {
    render,
    reset() {
      resetAnimation();
      eggs.count = 0;
      outlines.count = 0;
      hudHits = -1;
    },
    dispose() {
      ro?.disconnect();
      scenery.dispose();
      scene.remove(player.group, thrower.group, playerShadow, throwerShadow, eggs, outlines, chips, ...splats.map((sp) => sp.group));
      player.dispose();
      thrower.dispose();
      for (const d of disposables) d.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      hudEl?.remove();
      obstacleState.clear();
    },
  };
}
