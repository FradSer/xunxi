import * as THREE from 'three';
import { clamp, lerp, rng } from '../math';
import { BOWL_S, corridorCenter, corridorHalf, groundAt, normalAt } from './height';
import { propMaterial } from './propmat';
import * as shape from './shapes';
import type { Solids } from './solids';

interface Item { m: THREE.Matrix4; c: THREE.Color; s: number }

/** Collects instances and splits them into stretches of the journey, so far ones are culled. */
class Batch {
  private items: Item[] = [];
  constructor(private geo: THREE.BufferGeometry, private mat: THREE.Material, private shadow = true) {}
  put(x: number, y: number, s: number, scale: number | [number, number, number], rotY = 0, tiltX = 0, tiltZ = 0, tint = 0.5, hue = 0, extra = 0) {
    const [a, b, c] = typeof scale === 'number' ? [scale, scale, scale] : scale;
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, -s),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(tiltX, rotY, tiltZ, 'YXZ')),
      new THREE.Vector3(a, b, c),
    );
    this.items.push({ m, c: new THREE.Color(tint, hue, extra), s });
    return m;
  }
  flush(into: THREE.Group) {
    const cells = new Map<number, Item[]>();
    for (const it of this.items) {
      const k = Math.floor(it.s / 180);
      const list = cells.get(k);
      if (list) list.push(it);
      else cells.set(k, [it]);
    }
    for (const list of cells.values()) {
      const mesh = new THREE.InstancedMesh(this.geo, this.mat, list.length);
      list.forEach((it, i) => {
        mesh.setMatrixAt(i, it.m);
        mesh.setColorAt(i, it.c);
      });
      mesh.castShadow = this.shadow;
      mesh.computeBoundingSphere();
      into.add(mesh);
    }
  }
}

/** Sleeping bell-shells: where the traveler sings the sea back into memory. */
export interface ShellSite { x: number; s: number; y: number; r: number; yaw: number }
export interface LampSite { x: number; y: number; z: number; h: number }

export const TABLES = [
  { x: -22, s: 986, h: 9, r: 8 },
  { x: 2, s: 1012, h: 15, r: 7.5 },
  { x: 30, s: 1044, h: 21, r: 12 },
  { x: 0, s: 1092, h: 24, r: 8.5 },
  { x: -42, s: 1136, h: 27, r: 8.5 },
  { x: -84, s: 1186, h: 31, r: 13 },
];

export function buildProps(solids: Solids) {
  const group = new THREE.Group();
  const r = rng(77);
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
  const span = (a: number, b: number) => a + r() * (b - a);
  const ground = (x: number, s: number) => groundAt(x, -s);
  const n = { x: 0, y: 1, z: 0 };

  const coralMats = [
    propMaterial('CORAL', { dead: 0xd9d2cb, base: 0xa8324a, tip: 0xffa27a, bump: 0.8 }),
    propMaterial('CORAL', { dead: 0xd2d3cc, base: 0x5a3fa0, tip: 0xf09ae0, bump: 0.8 }),
    propMaterial('CORAL', { dead: 0xdcd6ca, base: 0xc06a1e, tip: 0xffe08a, bump: 0.8 }),
  ];
  const tableMat = propMaterial('CORAL', { dead: 0xcfc9c2, base: 0x1f7f8a, tip: 0x9ff0c8, scale: 0.26, bump: 0.35, dust: 0.65 });
  const fanMat = propMaterial('CORAL', { dead: 0xd6cfcc, base: 0x8c2f7e, tip: 0xff9ac0, scale: 0.3, bump: 0.2, sway: 0.03 });
  const spongeMat = propMaterial('CORAL', { dead: 0xcfc8bb, base: 0xc2561a, tip: 0xffd070, scale: 0.3, bump: 0.2 });
  const rockMat = propMaterial('ROCK', { dead: 0xa8a4ac, bump: 0.8, scale: 0.07 });
  const boneMat = propMaterial('BONE', { dead: 0xe9e0d2, bump: 0.35, scale: 0.09, dust: 0.35 });
  const woodMat = propMaterial('WOOD', { dead: 0xa08a7c, scale: 0.16, bump: 0.7, dust: 0.3 });
  const shellMat = propMaterial('SHELL', { dead: 0xb98f86, base: 0xe9cdb8, tip: 0xffd9a8, scale: 0.3, dust: 0.2 });
  const kelpMat = propMaterial('KELP', { dead: 0x7a6a58, base: 0x2c5a34, tip: 0xc2d862, scale: 0.5 });

  const trees = [1, 2, 3].map((k) => new Batch(shape.coralTree(k * 31 + 4), coralMats[k - 1]));
  const tables = [4, 9].map((k) => ({ batch: new Batch(shape.tableCoral(k), tableMat), rim: shape.tableRim(k) }));
  const fans = [3, 8].map((k) => new Batch(shape.seaFan(k), fanMat, false));
  const sponges = [5, 6].map((k) => new Batch(shape.sponge(k), spongeMat));
  const brains = new Batch(shape.boulder(21, 0.78, 0.12), propMaterial('CORAL', { dead: 0xcac6bb, base: 0x3f7a4a, tip: 0xc8e070, scale: 0.17, bump: 1.6, dust: 0.3 }));
  const rocks = [1.3, 5.1, 9.7].map((k) => new Batch(shape.boulder(k), rockMat));
  const stacks = [2.2, 7.4, 11.9].map((k) => new Batch(shape.stack(k), rockMat));
  const arches = new Batch(shape.arch(1.7), rockMat);
  const ribs = { [-1]: new Batch(shape.rib(-1), boneMat), 1: new Batch(shape.rib(1), boneMat) };
  const spine = new Batch(shape.vertebra(), boneMat);
  const kelps = [1, 2].map((k) => new Batch(shape.kelp(k), kelpMat, false));
  const wreck = new Batch(shape.hull(3, 17, true), woodMat);
  const boats = new Batch(shape.hull(8, 9, false), woodMat);
  const posts = new Batch(shape.post(), woodMat);
  const whorls = new Batch(shape.whorl(), shellMat, false);
  const stars = new Batch(shape.starfish(), propMaterial('CORAL', { dead: 0xc98a72, base: 0xd0502e, tip: 0xffb070, scale: 0.9, bump: 0.1, dust: 0.1 }), false);

  const rock = (x: number, s: number, size: number, sink = 0.35) => {
    const y = ground(x, s);
    pick(rocks).put(x, y - size * sink * 0.7, s, [size * span(0.85, 1.25), size * span(0.7, 1.1), size], span(0, 6), 0, 0, r());
    if (size > 0.9) solids.pillar(x, -s, size * 0.86, y - 9, y + size * 0.45);
  };
  const tree = (x: number, s: number, k: number, hue = r()) => {
    const y = ground(x, s);
    pick(trees).put(x, y - 0.4 * k, s, k, span(0, 6.28), 0, 0, r(), hue);
    solids.pillar(x, -s, 1.9 * k + 0.2, y - 4, y + 11 * k);
  };
  const table = (x: number, s: number, h: number, rad: number, solid = true) => {
    const y = ground(x, s);
    const kind = pick(tables), turn = span(0, 6.28);
    kind.batch.put(x, y, s, [rad, h, rad], turn, 0, 0, r(), span(0, 0.5));
    if (solid) {
      solids.pillar(x, -s, rad * 0.17, y - 4, y + h * 0.8);
      solids.ledge({ x, z: -s, r: rad * 1.15, y: y + h, edge: (a) => rad * 0.97 * kind.rim(a + turn) });
    }
    return y + h;
  };
  const kelpBed = (x: number, s: number, rad: number, count: number, tall: number) => {
    for (let i = 0; i < count; i++) {
      const a = r() * 6.28, d = rad * Math.sqrt(r());
      const px = x + Math.cos(a) * d, ps = s + Math.sin(a) * d;
      if (d < 6) continue;
      pick(kelps).put(px, ground(px, ps) - 0.2, ps, [tall * 1.1, tall * span(0.5, 1.15), tall * 1.1], r() * 6.28, 0, 0, r());
    }
  };
  /** A small reef that fades or blooms with the sphere around it. */
  const garden = (x: number, s: number, rad: number, count: number, k: number) => {
    for (let i = 0; i < count; i++) {
      const a = r() * 6.28, d = rad * (0.32 + 0.62 * r());
      const px = x + Math.cos(a) * d, ps = s + Math.sin(a) * d, y = ground(px, ps), t = r();
      if (t < 0.3) tree(px, ps, k * span(0.12, 0.3));
      else if (t < 0.5) pick(fans).put(px, y, ps, k * span(0.22, 0.5), r() * 6.28, 0, 0, r(), r());
      else if (t < 0.72) pick(sponges).put(px, y, ps, k * span(0.25, 0.6), r() * 6.28, 0, 0, r(), r());
      else brains.put(px, y - 0.2, ps, k * span(0.6, 1.9), r() * 6.28, 0, 0, r(), r());
    }
  };
  /** Litter of the old tide line, thickest near the walked path. */
  const litter = (s0: number, s1: number, count: number, wide: number) => {
    for (let i = 0; i < count; i++) {
      const s = span(s0, s1), x = corridorCenter(s) + (r() + r() - 1) * wide, y = ground(x, s);
      normalAt(x, -s, n);
      if (n.y < 0.93) continue;
      const t = r();
      if (t < 0.5) whorls.put(x, y - 0.02, s, span(0.12, 0.42), r() * 6.28, span(-0.5, 0.3), span(-0.4, 0.4), r());
      else if (t < 0.72) stars.put(x, y - 0.01, s, span(0.14, 0.34), r() * 6.28, n.z * -0.8, n.x * -0.8, r(), r() * 0.6);
      else pick(rocks).put(x, y - 0.04, s, span(0.08, 0.32), r() * 6, 0, 0, r());
    }
  };

  // I. The Shoals: what the tide left behind.
  boats.put(4.6, ground(4.6, 3) + 0.42, 3, [7, 5.4, 6.2], 0.9, 0.04, 0.24, 0.1, 0, 0.12);
  for (const k of [-1.8, 0, 1.8]) solids.pillar(4.6 + Math.sin(0.9) * k, -3 + Math.cos(0.9) * k, 1, 0, 1e4);
  const lh = new THREE.Mesh(shape.lighthouse(), propMaterial('BONE', { dead: 0xe4d8cc, bump: 0.3, scale: 0.05, dust: 0.1 }));
  lh.position.set(-52, ground(-52, -58) - 1, 58);
  lh.rotation.set(0.03, 0.4, 0.05);
  lh.castShadow = true;
  group.add(lh);
  solids.pillar(-52, 58, 4.8, 0, 1e4);
  for (let i = 0; i < 12; i++) {
    const s = 14 + i * 9.5, x = -15 + Math.sin(i * 0.7) * 0.6, gap = i === 4 || i === 7 || i === 9;
    for (const o of [-1.7, 1.7]) {
      if (r() < 0.14) continue;
      const y = ground(x + o, s), h = 5 + (147 - y) * 0.42 * (1 - i / 26);
      posts.put(x + o, y - 1.4, s, [1.25, Math.min(h, 10) * (r() < 0.25 ? 0.5 : 1), 1.25], r() * 6, span(-0.05, 0.05), span(-0.06, 0.06), r());
      solids.pillar(x + o, -s, 0.24, y - 2, y + 8);
    }
    if (!gap) posts.put(x - 2.3, ground(x, s) + 3.2 + r() * 0.5, s, [0.7, 4.6, 0.7], 0, 0, -Math.PI / 2 + span(-0.12, 0.12), r());
  }
  const ship = (x: number, s: number, L: number, yaw: number, pitch: number, roll: number, sink: number) => {
    const y = ground(x, s);
    wreck.put(x, y + L * 0.13 - sink, s, L, yaw, pitch, roll, r(), 1, 0);
    for (let k = -2; k <= 2; k++) solids.pillar(x + Math.sin(yaw) * k * L * 0.15, -s + Math.cos(yaw) * k * L * 0.15, L * 0.1, y - 5, y + L * 0.1);
  };
  ship(66, 262, 54, 0.85, 0.1, 0.36, 3.2);
  ship(-92, 612, 44, -0.6, -0.08, -0.42, 2.6);
  ship(128, 520, 32, 2.3, 0.12, 0.5, 2.2);
  for (const [x, s, a] of [[-46, 168, 0.4], [38, 372, 2.1], [-74, 330, 1.2], [20, 566, -0.7], [-30, 690, 0.2]]) {
    boats.put(x, ground(x, s) + 0.35, s, [6.4, 5, 5.6], a, span(-0.12, 0.12), span(-0.5, 0.5), r(), 0, 0.2);
  }
  garden(-18, 418, 34, 34, 1);
  kelpBed(-18, 418, 34, 90, 9);
  for (let i = 0; i < 46; i++) {
    const s = span(90, 760), side = r() < 0.5 ? -1 : 1, x = corridorCenter(s) + side * corridorHalf(s) * span(0.5, 1.15);
    rock(x, s, span(1, 5.2));
  }
  litter(-10, 780, 520, 26);
  // The reef gate.
  arches.put(corridorCenter(776), ground(corridorCenter(776), 776) - 2, 776, [33, 33, 24], 0.1, 0, 0, 0.3);
  for (const o of [-33, 33]) solids.pillar(o, -776, 11, 0, 200);
  stacks[0].put(-58, ground(-58, 748) - 3, 748, [70, 52, 70], 1, 0, 0, 0.4);
  stacks[1].put(56, ground(56, 742) - 3, 742, [64, 44, 64], 2, 0, 0, 0.7);

  // II. The Coral Wood.
  for (const t of TABLES) table(t.x, t.s, t.h, t.r);
  const clearOf = (x: number, s: number, pad: number) =>
    TABLES.every((t) => Math.hypot(x - t.x, s - t.s) > t.r + pad) && Math.hypot(x + 58, s - 945) > 15 + pad * 0.6 && Math.abs(x - corridorCenter(s)) > pad * 0.5;
  for (let i = 0, k = 0; i < 400 && k < 44; i++) {
    const s = span(870, 1385), x = span(-1, 1) * corridorHalf(s) * 0.98;
    if (!clearOf(x, s, 13)) continue;
    k++;
    tree(x, s, span(0.6, 1.5));
  }
  for (let i = 0, k = 0; i < 200 && k < 16; i++) {
    const s = span(880, 1380), x = span(-1, 1) * corridorHalf(s) * 0.95;
    if (!clearOf(x, s, 12)) continue;
    k++;
    table(x, s, span(4, 13), span(4, 9));
  }
  // Plates growing out of the reef walls.
  for (let i = 0; i < 30; i++) {
    const s = span(850, 1400), side = r() < 0.5 ? -1 : 1, x = side * (corridorHalf(s) + span(12, 40));
    const y = ground(x, s), h = span(3, 8), R = span(6, 13);
    const m = pick(tables).batch.put(x, y - h * 0.6, s, [R, h, R], r() * 6.28, 0, side * span(0, 0.16), r(), r() * 0.6);
    const top = new THREE.Vector3(0, 1, 0).applyMatrix4(m), up = new THREE.Vector3(0, 1, 0).transformDirection(m);
    solids.ledge({ x: top.x, z: top.z, r: R * 0.8, y: top.y, gx: -up.x / up.y, gz: -up.z / up.y });
  }
  for (let i = 0; i < 64; i++) {
    const s = span(840, 1410), x = span(-1, 1) * corridorHalf(s), y = ground(x, s);
    if (!clearOf(x, s, 4)) continue;
    const t = r();
    if (t < 0.35) pick(sponges).put(x, y - 0.2, s, span(0.6, 1.5), r() * 6.28, 0, 0, r(), r());
    else if (t < 0.62) pick(fans).put(x, y - 0.2, s, span(0.6, 1.5), r() * 6.28, 0, 0, r(), r());
    else brains.put(x, y - 0.5, s, span(1.6, 4.6), r() * 6.28, 0, 0, r(), r());
  }
  garden(-58, 945, 40, 26, 1.1);
  kelpBed(-58, 945, 42, 90, 12);
  kelpBed(30, 1050, 40, 70, 14);
  kelpBed(-80, 1190, 46, 90, 15);
  kelpBed(20, 1270, 90, 130, 17);
  for (let i = 0; i < 20; i++) rock(span(-1, 1) * 200, span(830, 1400), span(1.5, 6));
  litter(800, 1430, 420, 60);

  // III. Whalefall: ribs along the slope, then the great skeleton.
  const ribPair = (x: number, s: number, k: number, yaw: number, y = ground(x, s), miss = 0.12, lean = 0) => {
    for (const side of [-1, 1] as const) {
      if (r() < miss) continue;
      const broken = r() < miss ? 0.62 : 1;
      ribs[side].put(x, y - 0.4, s, [k, k * broken, k], yaw + span(-0.05, 0.05), lean + span(-0.05, 0.05), 0, r());
      const fx = side * 8.6 * k * 0.98, bx = Math.cos(yaw) * fx, bz = -Math.sin(yaw) * fx;
      solids.pillar(x + bx, -s + bz, 0.6 * k, y - 4, y + 8 * k);
    }
  };
  const heading = (s: number) => Math.atan2(corridorCenter(s + 6) - corridorCenter(s - 6), 12);
  for (const [s0, count, k] of [[1660, 7, 0.86], [1842, 9, 1.0], [2036, 8, 0.92], [2206, 10, 1.1]] as const) {
    for (let i = 0; i < count; i++) {
      const s = s0 + i * 6.4 * k, x = corridorCenter(s), y = ground(x, s);
      const kk = k * (0.72 + 0.28 * Math.sin(((i + 0.8) / (count + 0.6)) * Math.PI));
      const slope = Math.atan2(ground(x, s + 5) - ground(x, s - 5), 10);
      ribPair(x, s, kk, -heading(s), y, 0.1, slope);
      if (r() < 0.86) spine.put(x, y + 20.4 * kk, s, 0.82 * kk, -heading(s), slope + span(-0.05, 0.05), span(-0.06, 0.06), r());
    }
  }
  for (let i = 0; i < 40; i++) {
    const s = span(1540, 2370), side = r() < 0.5 ? -1 : 1, x = corridorCenter(s) + side * corridorHalf(s) * span(0.85, 1.6);
    const y = ground(x, s);
    if (r() < 0.45) pick(stacks).put(x, y - 4, s, [span(24, 46), span(24, 62), span(24, 46)], r() * 6.28, 0, span(-0.08, 0.08), r());
    else rock(x, s, span(2, 8));
    if (r() < 0.3) spine.put(x * 0.72 + corridorCenter(s) * 0.28, ground(x * 0.72 + corridorCenter(s) * 0.28, s) + 0.3, s, span(0.5, 1), r() * 6.28, span(-1, 1), span(-1, 1), r());
  }
  litter(1480, 2390, 240, 40);
  // Great skeleton: tail at 2404, skull towards the trench.
  const deck = ground(0, 2470);
  for (let i = 0; i < 15; i++) {
    const s = 2414 + i * 5, t = i / 14, k = 0.62 + 0.5 * Math.sin((0.12 + t * 0.8) * Math.PI);
    ribPair(0, s, k, 0, lerp(ground(0, s), deck, 0.7), 0.03);
  }
  for (let i = 0; i < 30; i++) {
    const s = 2368 + i * 4.05, t = i / 29;
    const k = 0.62 + 0.5 * Math.sin((0.12 + clamp((s - 2414) / 70) * 0.8) * Math.PI);
    const h = s < 2414 ? lerp(0.6, 20.4 * 0.8, Math.pow(clamp((s - 2368) / 46), 0.8)) : 20.4 * k;
    spine.put(0, lerp(ground(0, s), deck, 0.7) + h, s, lerp(0.45, 1.06, Math.min(1, t * 1.6)), 0, span(-0.05, 0.05), span(-0.04, 0.04), r());
  }
  const sk = new THREE.Mesh(shape.skull(), boneMat);
  sk.position.set(0, deck - 0.3, -2504);
  sk.castShadow = true;
  group.add(sk);
  for (const s of [2500, 2506, 2513, 2520]) solids.pillar(0, -s, lerp(5.2, 1.6, (s - 2500) / 22), deck - 5, deck + 5);

  // IV. The Trench.
  for (let i = 0; i < 46; i++) {
    const s = span(2590, 3240), side = r() < 0.5 ? -1 : 1, x = corridorCenter(s) + side * (corridorHalf(s) + span(-7, 8));
    const y = ground(x, s);
    if (r() < 0.62) {
      const w = span(9, 22);
      pick(stacks).put(x, y - 2, s, [w, span(8, 30), w], r() * 6.28, 0, 0, r());
      solids.pillar(x, -s, w * 0.24, y - 5, y + 20);
    } else rock(x, s, span(1.4, 4.5));
  }
  for (let i = 0; i < 40; i++) {
    const s = span(2600, 3250), side = r() < 0.5 ? -1 : 1, x = corridorCenter(s) + side * corridorHalf(s) * span(0.5, 0.95), y = ground(x, s);
    if (r() < 0.5) pick(sponges).put(x, y - 0.2, s, span(0.3, 0.8), r() * 6.28, 0, 0, r(), r());
    else pick(fans).put(x, y - 0.2, s, span(0.3, 0.7), r() * 6.28, 0, 0, r(), r());
  }
  for (const s of [2650, 2820, 3010, 3160]) {
    const x = corridorCenter(s);
    arches.put(x, ground(x, s) - 1.5, s, [corridorHalf(s) * 0.94, span(20, 30), 13], -heading(s), 0, 0, r());
  }
  litter(2560, 3260, 160, 18);

  // V. The bowl.
  for (let i = 0; i < 13; i++) {
    const a = (i / 13) * 6.28 + 0.2, d = span(92, 128), x = Math.cos(a) * d, s = BOWL_S + Math.sin(a) * d * 0.9;
    if (Math.abs(x) < 34 && s < BOWL_S) continue;
    pick(stacks).put(x, ground(x, s) - 4, s, [span(40, 62), span(60, 120), span(40, 62)], r() * 6.28, 0, 0, r());
    solids.pillar(x, -s, 13, -400, 100);
  }
  for (let i = 0; i < 26; i++) {
    const a = r() * 6.28, d = span(24, 100), x = Math.cos(a) * d, s = BOWL_S + Math.sin(a) * d, y = ground(x, s);
    if (r() < 0.4) tree(x, s, span(0.25, 0.7));
    else if (r() < 0.6) pick(sponges).put(x, y - 0.2, s, span(0.5, 1.2), r() * 6.28, 0, 0, r(), r());
    else brains.put(x, y - 0.4, s, span(1.2, 3), r() * 6.28, 0, 0, r(), r());
  }
  kelpBed(0, BOWL_S, 90, 160, 16);

  for (const b of [...trees, ...tables.map((t) => t.batch), ...fans, ...sponges, ...rocks, ...stacks, ...kelps, brains, arches, ribs[-1], ribs[1], spine, wreck, boats, posts, whorls, stars]) b.flush(group);

  const top = (i: number) => ground(TABLES[i].x, TABLES[i].s) + TABLES[i].h;
  const shells: ShellSite[] = [
    { x: -18, s: 418, y: ground(-18, 418), r: 42, yaw: 2.6 },
    { x: -58, s: 945, y: ground(-58, 945), r: 48, yaw: 2.2 },
    { x: 30, s: 1044, y: top(2), r: 46, yaw: 2.4 },
    { x: -84, s: 1186, y: top(5), r: 48, yaw: 3.6 },
  ];
  for (const c of shells) solids.pillar(c.x, -c.s, 2.4, c.y - 1, c.y + 2.4);
  const lamps: LampSite[] = [];
  const lampAt = (x: number, s: number, h: number) => lamps.push({ x, y: ground(x, s), z: -s, h });
  for (const [s, o] of [[2604, 9], [2664, -10], [2722, 11], [2788, -9], [2846, 8], [2900, -11], [2968, 10], [3036, -9], [3096, 10], [3158, -10], [3222, 9]]) {
    lampAt(corridorCenter(s) + o, s, 2.6 + r() * 1.4);
  }
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * 6.28 + 0.5;
    lampAt(Math.cos(a) * 26, BOWL_S + Math.sin(a) * 26, 3);
  }
  return { group, shells, lamps, shellGeo: shape.valve() };
}

export type PropSet = ReturnType<typeof buildProps>;
