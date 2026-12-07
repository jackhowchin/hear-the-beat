/**
 * Low-poly people for the game view: the player (seen from behind) and the egg thrower. Each body part is built
 * from a few primitives merged into one vertex-coloured geometry, so a person costs a handful of draw calls.
 * Everything is flat-shaded and procedural. No textures, no models, no text.
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  Group,
  IcosahedronGeometry,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

type Vec3 = readonly [number, number, number];

interface PartSpec {
  geo: BufferGeometry;
  color: number;
  pos?: Vec3;
  rot?: Vec3;
  scale?: Vec3;
}

const COLORS = {
  skin: 0xf2b68c,
  skinThrower: 0xffc4a0,
  playerShirt: 0x1e88e5,
  playerPants: 0x37474f,
  playerHair: 0x5d3a1a,
  playerPack: 0x00897b,
  shoe: 0x263238,
  throwerShirt: 0xe53935,
  throwerPants: 0x5d4037,
  hat: 0x7b1fa2,
  hatBand: 0xffd600,
  feather: 0x00c853,
  mustache: 0x3e2723,
  nose: 0xff6f61,
  white: 0xffffff,
  pupil: 0x111111,
  belt: 0x212121,
  glove: 0xffffff,
} as const;

/** Merge primitives into one geometry with vertex colours. The inputs are NOT disposed (the caller owns them). */
function merge(parts: PartSpec[]): BufferGeometry {
  const m = new Matrix4();
  const q = new Quaternion();
  const out: BufferGeometry[] = [];
  const c = new Color();
  for (const p of parts) {
    const g = (p.geo.index ? p.geo.toNonIndexed() : p.geo.clone()) as BufferGeometry;
    g.deleteAttribute("uv");
    q.setFromEuler(new Euler(...(p.rot ?? [0, 0, 0])));
    m.compose(new Vector3(...(p.pos ?? [0, 0, 0])), q, new Vector3(...(p.scale ?? [1, 1, 1])));
    g.applyMatrix4(m);
    c.set(p.color);
    const n = g.getAttribute("position").count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute("color", new BufferAttribute(col, 3));
    out.push(g);
  }
  const merged = mergeGeometries(out, false);
  for (const g of out) g.dispose();
  return merged;
}

export interface Person {
  group: Group;
  /** Materials that get the hit flash (emissive). */
  flashMaterials: MeshLambertMaterial[];
  dispose(): void;
}

export interface Player extends Person {
  /** Pivot at the feet. Rotate z to lean. */
  lean: Group;
}

export interface Thrower extends Person {
  /** Pivot at the feet. */
  body: Group;
  head: Group;
  armRight: Group;
  armLeft: Group;
}

/** The player, facing -z (away from the camera, toward the thrower), about 2.3 units tall. */
export function createPlayer(): Player {
  const box = new BoxGeometry(1, 1, 1);
  const ico = new IcosahedronGeometry(1, 1);
  const own: BufferGeometry[] = [box, ico];

  const bodyGeo = merge([
    // legs and shoes
    { geo: box, color: COLORS.playerPants, pos: [-0.2, 0.45, 0], scale: [0.34, 0.9, 0.36] },
    { geo: box, color: COLORS.playerPants, pos: [0.2, 0.45, 0], scale: [0.34, 0.9, 0.36] },
    { geo: box, color: COLORS.shoe, pos: [-0.2, 0.08, -0.07], scale: [0.38, 0.16, 0.56] },
    { geo: box, color: COLORS.shoe, pos: [0.2, 0.08, -0.07], scale: [0.38, 0.16, 0.56] },
    // torso, arms, hands
    { geo: box, color: COLORS.playerShirt, pos: [0, 1.38, 0], scale: [0.86, 0.96, 0.48] },
    { geo: box, color: COLORS.playerShirt, pos: [-0.56, 1.5, 0], scale: [0.24, 0.72, 0.28] },
    { geo: box, color: COLORS.playerShirt, pos: [0.56, 1.5, 0], scale: [0.24, 0.72, 0.28] },
    { geo: ico, color: COLORS.skin, pos: [-0.56, 1.05, 0], scale: [0.14, 0.14, 0.14] },
    { geo: ico, color: COLORS.skin, pos: [0.56, 1.05, 0], scale: [0.14, 0.14, 0.14] },
    // backpack (the only thing the camera sees of the torso)
    { geo: box, color: COLORS.playerPack, pos: [0, 1.42, 0.38], scale: [0.62, 0.74, 0.3] },
    { geo: box, color: 0x00695c, pos: [0, 1.2, 0.55], scale: [0.5, 0.26, 0.06] },
  ]);
  const headGeo = merge([
    { geo: ico, color: COLORS.skin, pos: [0, 0, 0], scale: [0.4, 0.42, 0.4] },
    { geo: ico, color: COLORS.playerHair, pos: [0, 0.06, 0.07], scale: [0.45, 0.43, 0.43] },
    { geo: box, color: COLORS.skin, pos: [-0.42, -0.02, 0], scale: [0.08, 0.16, 0.1] },
    { geo: box, color: COLORS.skin, pos: [0.42, -0.02, 0], scale: [0.08, 0.16, 0.1] },
    { geo: box, color: COLORS.skin, pos: [0, -0.38, 0], scale: [0.2, 0.18, 0.2] },
  ]);

  const mat = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const group = new Group();
  const lean = new Group();
  group.add(lean);
  lean.add(new Mesh(bodyGeo, mat));
  const head = new Mesh(headGeo, mat);
  head.position.set(0, 2.0, 0);
  lean.add(head);

  return {
    group,
    lean,
    flashMaterials: [mat],
    dispose() {
      for (const g of own) g.dispose();
      bodyGeo.dispose();
      headGeo.dispose();
      mat.dispose();
    },
  };
}

/** The thrower, facing +z (toward the player and the camera). Oversized head, tall hat, big mustache, wobbles. */
export function createThrower(): Thrower {
  const box = new BoxGeometry(1, 1, 1);
  const ico = new IcosahedronGeometry(1, 1);
  const cyl = new CylinderGeometry(1, 1, 1, 8);
  const cone = new ConeGeometry(1, 1, 6);
  const own: BufferGeometry[] = [box, ico, cyl, cone];

  const bodyGeo = merge([
    { geo: box, color: COLORS.throwerPants, pos: [-0.5, 0.5, 0], scale: [0.62, 1.0, 0.66] },
    { geo: box, color: COLORS.throwerPants, pos: [0.5, 0.5, 0], scale: [0.62, 1.0, 0.66] },
    { geo: box, color: COLORS.shoe, pos: [-0.5, 0.12, 0.18], scale: [0.7, 0.26, 1.0] },
    { geo: box, color: COLORS.shoe, pos: [0.5, 0.12, 0.18], scale: [0.7, 0.26, 1.0] },
    { geo: ico, color: COLORS.throwerShirt, pos: [0, 1.95, 0], scale: [1.35, 1.15, 1.15] },
    { geo: box, color: COLORS.belt, pos: [0, 1.15, 0.05], scale: [1.9, 0.18, 1.5] },
    { geo: box, color: COLORS.hatBand, pos: [0, 1.15, 1.0], scale: [0.4, 0.22, 0.1] },
  ]);
  const headGeo = merge([
    { geo: ico, color: COLORS.skinThrower, pos: [0, 1.0, 0], scale: [1.15, 1.05, 1.05] },
    // eyes: big whites, small pupils, raised brows
    { geo: ico, color: COLORS.white, pos: [-0.42, 1.25, 0.86], scale: [0.3, 0.34, 0.2] },
    { geo: ico, color: COLORS.white, pos: [0.42, 1.25, 0.86], scale: [0.3, 0.34, 0.2] },
    { geo: ico, color: COLORS.pupil, pos: [-0.38, 1.22, 1.02], scale: [0.1, 0.12, 0.08] },
    { geo: ico, color: COLORS.pupil, pos: [0.46, 1.3, 1.02], scale: [0.1, 0.12, 0.08] },
    { geo: box, color: COLORS.mustache, pos: [-0.44, 1.68, 0.9], rot: [0, 0, 0.35], scale: [0.55, 0.12, 0.14] },
    { geo: box, color: COLORS.mustache, pos: [0.44, 1.78, 0.9], rot: [0, 0, -0.1], scale: [0.55, 0.12, 0.14] },
    // nose and mustache
    { geo: ico, color: COLORS.nose, pos: [0, 0.92, 1.05], scale: [0.3, 0.3, 0.3] },
    { geo: box, color: COLORS.mustache, pos: [-0.55, 0.62, 0.95], rot: [0, 0.2, 0.3], scale: [0.95, 0.2, 0.25] },
    { geo: box, color: COLORS.mustache, pos: [0.55, 0.62, 0.95], rot: [0, -0.2, -0.3], scale: [0.95, 0.2, 0.25] },
    { geo: cone, color: COLORS.mustache, pos: [-1.15, 0.82, 0.9], rot: [0, 0, -0.6], scale: [0.14, 0.45, 0.14] },
    { geo: cone, color: COLORS.mustache, pos: [1.15, 0.82, 0.9], rot: [0, 0, 0.6], scale: [0.14, 0.45, 0.14] },
    { geo: box, color: 0x7f1d1d, pos: [0, 0.38, 0.95], scale: [0.5, 0.2, 0.12] },
    // ears
    { geo: ico, color: COLORS.skinThrower, pos: [-1.18, 1.0, 0], scale: [0.2, 0.3, 0.16] },
    { geo: ico, color: COLORS.skinThrower, pos: [1.18, 1.0, 0], scale: [0.2, 0.3, 0.16] },
    // silly hat: tall, crooked, with a band and a feather
    { geo: cyl, color: COLORS.hat, pos: [0.1, 2.5, 0], rot: [0, 0, -0.12], scale: [0.78, 1.5, 0.78] },
    { geo: cyl, color: COLORS.hat, pos: [0, 1.82, 0], scale: [1.3, 0.12, 1.3] },
    { geo: cyl, color: COLORS.hatBand, pos: [0.02, 1.98, 0], rot: [0, 0, -0.12], scale: [0.82, 0.28, 0.82] },
    { geo: cone, color: COLORS.feather, pos: [-0.6, 3.1, 0.2], rot: [0, 0, 0.9], scale: [0.14, 1.1, 0.14] },
  ]);

  const armGeo = merge([
    { geo: box, color: COLORS.throwerShirt, pos: [0, -0.5, 0], scale: [0.5, 1.0, 0.5] },
    { geo: ico, color: COLORS.glove, pos: [0, -1.15, 0], scale: [0.34, 0.34, 0.34] },
  ]);

  const mat = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const group = new Group();
  const body = new Group();
  group.add(body);
  body.add(new Mesh(bodyGeo, mat));
  const head = new Group();
  head.position.set(0, 2.9, 0);
  head.add(new Mesh(headGeo, mat));
  body.add(head);
  const armRight = new Group();
  armRight.position.set(-1.3, 2.55, 0);
  armRight.add(new Mesh(armGeo, mat));
  body.add(armRight);
  const armLeft = new Group();
  armLeft.position.set(1.3, 2.55, 0);
  armLeft.add(new Mesh(armGeo, mat));
  body.add(armLeft);

  return {
    group,
    body,
    head,
    armRight,
    armLeft,
    flashMaterials: [mat],
    dispose() {
      for (const g of own) g.dispose();
      bodyGeo.dispose();
      headGeo.dispose();
      armGeo.dispose();
      mat.dispose();
    },
  };
}
