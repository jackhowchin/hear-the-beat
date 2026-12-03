/**
 * Thin three.js view of a `GameSnapshot`. Gray-box only: flat colours, no textures, no models, no audio, no menus.
 * It holds no game state of its own: `render(snapshot)` draws what the sim says. Presentation sizes below are not
 * study tunables (lane count, lane width, speed and obstacle length come from the config).
 */
import {
  AmbientLight,
  BoxGeometry,
  BufferAttribute,
  Color,
  DirectionalLight,
  Fog,
  Group,
  InstancedMesh,
  Material,
  Mesh,
  MeshLambertMaterial,
  Object3D,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  WebGLRenderer,
} from "three";
import type { Config } from "../../shared/config";
import type { GameSnapshot } from "./sim";

const VIEW = {
  background: 0x1b1f26,
  track: 0x353b44,
  divider: 0x8c94a0,
  box: 0x9ba1a8,
  boxHit: 0xd63a3a,
  ballA: 0xf4f4f4,
  ballB: 0x4a6fa5,
  ballRadius: 0.5,
  boxHeight: 1.1,
  boxWidthFraction: 0.86,
  trackLengthUnits: 140,
  dashLengthUnits: 2.4,
  dashPitchUnits: 6,
  dashCount: 24,
  camera: { fovDeg: 58, y: 5.2, behind: 8.5, lookY: 0.6, lookAhead: 14 },
  fogNear: 25,
  fogFar: 80,
  maxPixelRatio: 2,
} as const;

interface ObstacleMeshes {
  group: Group;
  /** One box per blocked lane. */
  boxes: { lane: number; mesh: Mesh }[];
  hitLane: number | null;
}

export interface GameView {
  render(s: GameSnapshot): void;
  /** Forget all obstacle meshes (a new game starts). */
  reset(): void;
  dispose(): void;
}

export function createGameView(opts: { container: HTMLElement; cfg: Config; hud: boolean }): GameView {
  const { container, cfg, hud } = opts;
  const g = cfg.game;
  const laneCenter = (g.laneCount - 1) / 2;
  const laneX = (lane: number) => (lane - laneCenter) * g.laneWidthUnits;
  const trackWidth = g.laneCount * g.laneWidthUnits;

  if (getComputedStyle(container).position === "static") container.style.position = "relative";

  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, VIEW.maxPixelRatio));
  renderer.domElement.style.display = "block";
  container.appendChild(renderer.domElement);

  const scene = new Scene();
  scene.background = new Color(VIEW.background);
  scene.fog = new Fog(VIEW.background, VIEW.fogNear, VIEW.fogFar);
  scene.add(new AmbientLight(0xffffff, 1.6));
  const sun = new DirectionalLight(0xffffff, 1.4);
  sun.position.set(-4, 10, 6);
  scene.add(sun);

  const camera = new PerspectiveCamera(VIEW.camera.fovDeg, 1, 0.1, 200);
  camera.position.set(0, VIEW.camera.y, VIEW.camera.behind);
  camera.lookAt(0, VIEW.camera.lookY, -VIEW.camera.lookAhead);

  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => {
    disposables.push(x);
    return x;
  };

  // Track: one flat slab.
  const trackMat = own(new MeshLambertMaterial({ color: VIEW.track }));
  const trackGeo = own(new BoxGeometry(trackWidth, 0.2, VIEW.trackLengthUnits));
  const track = new Mesh(trackGeo, trackMat);
  track.position.set(0, -0.1, -VIEW.trackLengthUnits / 2 + VIEW.camera.behind);
  scene.add(track);

  // Lane dividers: dashes that scroll with the distance travelled, so forward motion is visible.
  const dividerCount = g.laneCount - 1;
  const dashGeo = own(new BoxGeometry(0.12, 0.02, VIEW.dashLengthUnits));
  const dashMat = own(new MeshLambertMaterial({ color: VIEW.divider }));
  const dashes = new InstancedMesh(dashGeo, dashMat, dividerCount * VIEW.dashCount);
  scene.add(dashes);
  const dummy = new Object3D();

  // Ball: octant-coloured sphere (vertex colours, no texture) so the roll is visible.
  const ballGeo = own(new SphereGeometry(VIEW.ballRadius, 24, 16));
  const pos = ballGeo.getAttribute("position");
  const colors = new Float32Array(pos.count * 3);
  const ca = new Color(VIEW.ballA);
  const cb = new Color(VIEW.ballB);
  for (let i = 0; i < pos.count; i++) {
    const odd = (pos.getX(i) >= 0 ? 1 : 0) ^ (pos.getY(i) >= 0 ? 1 : 0) ^ (pos.getZ(i) >= 0 ? 1 : 0);
    const c = odd ? cb : ca;
    colors.set([c.r, c.g, c.b], i * 3);
  }
  ballGeo.setAttribute("color", new BufferAttribute(colors, 3));
  const ballMat = own(new MeshLambertMaterial({ vertexColors: true }));
  const ball = new Mesh(ballGeo, ballMat);
  scene.add(ball);

  // Obstacles: unit box scaled per lane, two shared materials.
  const boxGeo = own(new BoxGeometry(1, 1, 1));
  const boxMat: Material = own(new MeshLambertMaterial({ color: VIEW.box }));
  const boxHitMat: Material = own(new MeshLambertMaterial({ color: VIEW.boxHit }));
  const obstacles = new Map<number, ObstacleMeshes>();

  function makeObstacle(blocked: readonly number[]): ObstacleMeshes {
    const group = new Group();
    const boxes = blocked.map((lane) => {
      const mesh = new Mesh(boxGeo, boxMat);
      mesh.scale.set(g.laneWidthUnits * VIEW.boxWidthFraction, VIEW.boxHeight, g.obstacleLengthUnits);
      mesh.position.set(laneX(lane), VIEW.boxHeight / 2, 0);
      group.add(mesh);
      return { lane, mesh };
    });
    scene.add(group);
    return { group, boxes, hitLane: null };
  }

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

  let last: GameSnapshot | null = null;

  function render(s: GameSnapshot): void {
    last = s;
    ball.position.set(laneX(0) + s.ballX * g.laneWidthUnits, VIEW.ballRadius, 0);
    ball.rotation.x = -s.distanceUnits / VIEW.ballRadius;

    const offset = s.distanceUnits % VIEW.dashPitchUnits;
    let i = 0;
    for (let d = 0; d < dividerCount; d++) {
      const x = (laneX(d) + laneX(d + 1)) / 2;
      for (let k = 0; k < VIEW.dashCount; k++) {
        dummy.position.set(x, 0.01, VIEW.camera.behind - k * VIEW.dashPitchUnits + offset);
        dummy.updateMatrix();
        dashes.setMatrixAt(i++, dummy.matrix);
      }
    }
    dashes.instanceMatrix.needsUpdate = true;

    const seen = new Set<number>();
    for (const o of s.obstacles) {
      seen.add(o.id);
      let m = obstacles.get(o.id);
      if (!m) {
        m = makeObstacle(o.blockedLanes);
        obstacles.set(o.id, m);
      }
      m.group.position.z = -o.z;
      if (m.hitLane !== o.hitLane) {
        m.hitLane = o.hitLane;
        for (const b of m.boxes) b.mesh.material = b.lane === o.hitLane ? boxHitMat : boxMat;
      }
    }
    for (const [id, m] of obstacles) {
      if (seen.has(id)) continue;
      scene.remove(m.group);
      obstacles.delete(id);
    }

    if (hudEl && s.hits !== hudHits) {
      hudHits = s.hits;
      hudEl.textContent = `Hits: ${s.hits}`;
    }
    renderer.render(scene, camera);
  }

  return {
    render,
    reset() {
      for (const m of obstacles.values()) scene.remove(m.group);
      obstacles.clear();
      hudHits = -1;
      last = null;
    },
    dispose() {
      ro?.disconnect();
      for (const m of obstacles.values()) scene.remove(m.group);
      obstacles.clear();
      dashes.dispose();
      for (const d of disposables) d.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      hudEl?.remove();
      last = null;
    },
  };
}
