/**
 * Static low-poly scenery for the game view: sky gradient, ground, three clearly marked lanes (checker tiles and
 * white lines), cone trees at the sides, hills far away, a few high clouds. Everything but the clouds is static,
 * so the only motion in the scene is the people and the eggs. All geometry is shared and instanced: the whole
 * scenery is five draw calls. No textures except one 2x256 gradient canvas for the sky.
 */
import {
  BoxGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Fog,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  Quaternion,
  Scene,
  SRGBColorSpace,
  Vector3,
} from "three";

export const SCENE_COLORS = {
  skyTop: 0x2f86e8,
  skyHorizon: 0xcfe9ff,
  grassA: 0x5fbf4a,
  grassB: 0x55b141,
  laneA: 0x5b6a82,
  laneB: 0x38425a,
  line: 0xffffff,
  trunk: 0x6d4c41,
  leafA: 0x2e9b46,
  leafB: 0x23823a,
  hillA: 0x6bc75a,
  hillB: 0x5ab04a,
  hillC: 0x7dcf8a,
  cloud: 0xffffff,
} as const;

export interface Scenery {
  /** Advance the slow cloud drift. Pure function of sim time. */
  update(tSimMs: number): void;
  dispose(): void;
}

export interface SceneryOptions {
  scene: Scene;
  laneCount: number;
  laneWidth: number;
  /** Distance ahead of the player of the far end of the playfield (the spawn distance). */
  spawnAhead: number;
  /** Distance behind the player the lanes extend to (past the camera). */
  behind: number;
}

const tmpM = new Matrix4();
const tmpQ = new Quaternion();
const tmpV = new Vector3();
const tmpS = new Vector3();
const tmpC = new Color();

function place(mesh: InstancedMesh, i: number, pos: readonly [number, number, number], scale: readonly [number, number, number], color: number, rotY = 0): void {
  tmpQ.setFromAxisAngle(tmpV.set(0, 1, 0), rotY);
  tmpM.compose(tmpV.set(pos[0], pos[1], pos[2]), tmpQ, tmpS.set(scale[0], scale[1], scale[2]));
  mesh.setMatrixAt(i, tmpM);
  mesh.setColorAt(i, tmpC.set(color));
}

function skyTexture(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 2;
  c.height = 256;
  const ctx = c.getContext("2d");
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, "#" + SCENE_COLORS.skyTop.toString(16).padStart(6, "0"));
    grad.addColorStop(0.62, "#" + SCENE_COLORS.skyHorizon.toString(16).padStart(6, "0"));
    grad.addColorStop(1, "#" + SCENE_COLORS.skyHorizon.toString(16).padStart(6, "0"));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 2, 256);
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

export function createScenery(o: SceneryOptions): Scenery {
  const { scene, laneCount, laneWidth, spawnAhead, behind } = o;
  const trackWidth = laneCount * laneWidth;
  const half = trackWidth / 2;
  const laneX = (lane: number) => (lane - (laneCount - 1) / 2) * laneWidth;
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => {
    disposables.push(x);
    return x;
  };
  const added: Mesh[] = [];
  const add = <T extends Mesh>(m: T): T => {
    scene.add(m);
    added.push(m);
    return m;
  };

  const sky = own(skyTexture());
  scene.background = sky;
  scene.fog = new Fog(SCENE_COLORS.skyHorizon, 90, 330);

  const lambert = own(new MeshLambertMaterial({ color: 0xffffff, flatShading: true }));
  const unlit = own(new MeshBasicMaterial({ color: 0xffffff, fog: false }));

  // Ground: one big plane. Grass bands, lane tiles and lines are one instanced mesh of unit boxes.
  const groundGeo = own(new PlaneGeometry(900, 900));
  const groundMat = own(new MeshLambertMaterial({ color: SCENE_COLORS.grassB }));
  const ground = add(new Mesh(groundGeo, groundMat));
  ground.rotation.x = -Math.PI / 2;

  const unit = own(new BoxGeometry(1, 1, 1));
  const tileLen = 3;
  const zFar = spawnAhead + 6;
  const tileCount = Math.ceil((zFar + behind) / tileLen);
  const bandLen = 6;
  const bandCount = Math.ceil((zFar + behind) / bandLen);
  const lineCount = laneCount + 1;
  const total = laneCount * tileCount + 2 * bandCount + lineCount;
  const floor = new InstancedMesh(unit, lambert, total);
  own(floor);
  scene.add(floor);
  let i = 0;
  const zMid = (zFar - behind) / 2;
  const length = zFar + behind;
  // lane tiles: checker pattern across lanes and along z, so the lane of a far egg reads from the ground pattern
  for (let lane = 0; lane < laneCount; lane++) {
    for (let k = 0; k < tileCount; k++) {
      const d = -behind + (k + 0.5) * tileLen;
      place(floor, i++, [laneX(lane), 0.04, -d], [laneWidth, 0.16, tileLen], (lane + k) % 2 === 0 ? SCENE_COLORS.laneA : SCENE_COLORS.laneB);
    }
  }
  // grass bands on both sides
  for (const side of [-1, 1]) {
    for (let k = 0; k < bandCount; k++) {
      const d = -behind + (k + 0.5) * bandLen;
      place(floor, i++, [side * (half + 30), 0.01, -d], [60, 0.08, bandLen], k % 2 === 0 ? SCENE_COLORS.grassA : SCENE_COLORS.grassB);
    }
  }
  // white lines: lane boundaries and track edges, a little raised
  for (let b = 0; b <= laneCount; b++) {
    place(floor, i++, [-half + b * laneWidth, 0.13, -zMid], [0.14, 0.06, length], SCENE_COLORS.line);
  }
  floor.count = i;
  floor.instanceMatrix.needsUpdate = true;
  if (floor.instanceColor) floor.instanceColor.needsUpdate = true;

  // trees: cone on a trunk, beside the track (clear of the lanes and of the camera view of them)
  const trunkGeo = own(new CylinderGeometry(0.25, 0.3, 1, 5));
  const coneGeo = own(new ConeGeometry(1, 1, 6));
  const treeSpots: [number, number, number][] = [
    [-7, 6, 1.0], [8, 3, 1.2], [-11, -4, 1.3], [12, -8, 1.0], [-8, -14, 1.1], [9, -19, 1.3],
    [-13, -24, 1.2], [14, -28, 1.0], [-7.5, -31, 1.0], [7.5, -34, 1.1], [-17, 4, 1.4], [18, 8, 1.3],
    [-20, -12, 1.5], [21, -16, 1.4],
  ];
  const trunks = new InstancedMesh(trunkGeo, lambert, treeSpots.length);
  const crowns = new InstancedMesh(coneGeo, lambert, treeSpots.length * 2);
  own(trunks);
  own(crowns);
  scene.add(trunks, crowns);
  treeSpots.forEach(([x, d, s], t) => {
    place(trunks, t, [x, 0.5 * s, -d], [s, s, s], SCENE_COLORS.trunk);
    place(crowns, t * 2, [x, 1.0 * s + 1.1 * s, -d], [1.3 * s, 2.6 * s, 1.3 * s], t % 2 === 0 ? SCENE_COLORS.leafA : SCENE_COLORS.leafB, t * 0.7);
    place(crowns, t * 2 + 1, [x, 1.0 * s + 2.5 * s, -d], [0.95 * s, 2.0 * s, 0.95 * s], t % 2 === 0 ? SCENE_COLORS.leafA : SCENE_COLORS.leafB, t * 0.7);
  });
  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;

  // hills: flat-shaded blobs far behind the thrower and to the sides
  const blobGeo = own(new IcosahedronGeometry(1, 1));
  const hillSpecs: [number, number, number, number, number, number][] = [
    // x, d, rx, ry, rz, colour
    [-70, 80, 34, 12, 20, SCENE_COLORS.hillA],
    [-20, 120, 40, 14, 22, SCENE_COLORS.hillC],
    [40, 95, 36, 11, 20, SCENE_COLORS.hillB],
    [95, 70, 30, 12, 20, SCENE_COLORS.hillA],
    [-120, 40, 34, 14, 22, SCENE_COLORS.hillB],
    [125, 30, 36, 13, 22, SCENE_COLORS.hillC],
    [10, 150, 55, 18, 26, SCENE_COLORS.hillB],
    [-45, 65, 20, 8, 14, SCENE_COLORS.hillC],
    [60, 60, 18, 7, 12, SCENE_COLORS.hillA],
  ];
  const hills = new InstancedMesh(blobGeo, lambert, hillSpecs.length);
  own(hills);
  scene.add(hills);
  hillSpecs.forEach(([x, d, rx, ry, rz, col], h) => place(hills, h, [x, ry * 0.15, -d], [rx, ry, rz], col, h * 0.9));
  hills.instanceMatrix.needsUpdate = true;

  // clouds: unlit puffs, high and far, above the horizon band where eggs are drawn
  const cloudSpecs: [number, number, number][] = [
    [-60, 24, 120], [-15, 30, 135], [35, 26, 115], [80, 32, 130], [-95, 34, 140], [10, 20, 160],
  ];
  const puffsPerCloud = 3;
  const clouds = new InstancedMesh(blobGeo, unlit, cloudSpecs.length * puffsPerCloud);
  own(clouds);
  scene.add(clouds);
  const cloudBase: { x: number; y: number; d: number; s: number; dx: number; dy: number }[] = [];
  cloudSpecs.forEach(([x, y, d], c) => {
    for (let p = 0; p < puffsPerCloud; p++) {
      const s = p === 1 ? 9 : 6.5;
      cloudBase.push({ x, y, d, s, dx: (p - 1) * 8, dy: p === 1 ? 1.5 : 0 });
    }
    void c;
  });
  const cloudPos = new Vector3();
  function placeClouds(tSimMs: number): void {
    const drift = (tSimMs / 1000) * 0.4; // 0.4 units per second, slow
    cloudBase.forEach((b, n) => {
      const x = ((b.x + b.dx + drift + 200) % 400) - 200;
      tmpM.compose(cloudPos.set(x, b.y + b.dy, -b.d), tmpQ.identity(), tmpS.set(b.s * 1.5, b.s * 0.7, b.s * 0.9));
      clouds.setMatrixAt(n, tmpM);
    });
    clouds.instanceMatrix.needsUpdate = true;
  }
  cloudBase.forEach((_, n) => clouds.setColorAt(n, tmpC.set(SCENE_COLORS.cloud)));
  placeClouds(0);

  return {
    update: placeClouds,
    dispose() {
      for (const m of added) scene.remove(m);
      scene.remove(floor, trunks, crowns, hills, clouds);
      for (const d of disposables) d.dispose();
      scene.background = null;
      scene.fog = null;
    },
  };
}
