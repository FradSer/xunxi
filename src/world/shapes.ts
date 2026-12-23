import * as THREE from 'three';
import { clamp, lerp, noise2, rng, smooth } from '../math';

type P3 = readonly [number, number, number];
const V = THREE.Vector3;

/** Collects parts into one geometry. `aT.x` runs base to tip (0..1), `aT.y` is free for each shape. */
class Builder {
  private p: number[] = [];
  private t: number[] = [];
  private i: number[] = [];

  private vert(x: number, y: number, z: number, a: number, b: number) {
    this.p.push(x, y, z);
    this.t.push(a, b);
    return this.p.length / 3 - 1;
  }

  /** Swept tube with a parallel-transported frame. `flat` squashes the section into a blade. */
  tube(path: THREE.Vector3[], radius: (t: number) => number, seg: number, tint: (t: number) => number, extra = 0, flat = 1) {
    const n = path.length;
    const T = new V(), N = new V(), B = new V(), prev = new V(), q = new THREE.Quaternion();
    let base = 0;
    for (let k = 0; k < n; k++) {
      T.subVectors(path[Math.min(n - 1, k + 1)], path[Math.max(0, k - 1)]).normalize();
      if (k === 0) N.set(Math.abs(T.y) > 0.9 ? 1 : 0, Math.abs(T.y) > 0.9 ? 0 : 1, 0).cross(T).normalize();
      else N.applyQuaternion(q.setFromUnitVectors(prev, T)).normalize();
      prev.copy(T);
      B.crossVectors(T, N);
      const t = k / (n - 1), r = radius(t);
      for (let j = 0; j < seg; j++) {
        const a = (j / seg) * Math.PI * 2, c = Math.cos(a) * r, s = Math.sin(a) * r * flat;
        const v = this.vert(path[k].x + N.x * c + B.x * s, path[k].y + N.y * c + B.y * s, path[k].z + N.z * c + B.z * s, tint(t), extra);
        if (k === 0 && j === 0) base = v;
      }
    }
    for (let k = 0; k < n - 1; k++) {
      for (let j = 0; j < seg; j++) {
        const a = base + k * seg + j, b = base + k * seg + ((j + 1) % seg), c = a + seg, d = b + seg;
        this.i.push(a, b, c, b, d, c);
      }
    }
  }

  /** Parametric sheet; `loop` welds the v seam and turns the closed surface to face outwards. */
  sheet(nu: number, nv: number, f: (u: number, v: number) => P3, tint: (u: number, v: number) => number, loop = false, extra = 0) {
    const base = this.p.length / 3, row = loop ? nv : nv + 1;
    for (let i = 0; i <= nu; i++) {
      for (let j = 0; j < row; j++) {
        const u = i / nu, v = j / nv, [x, y, z] = f(u, v);
        this.vert(x, y, z, tint(u, v), extra);
      }
    }
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const a = base + i * row + j, b = base + i * row + ((j + 1) % row), c = a + row, d = b + row;
        this.i.push(a, b, c, b, d, c);
      }
    }
    if (loop) this.faceOut(base, this.i.length - nu * nv * 6);
  }

  /** Flips the triangles added since `from` if they enclose a negative volume. */
  private faceOut(base: number, from: number) {
    const { p, i } = this, o = new V(), a = new V(), b = new V(), c = new V();
    const n = p.length / 3 - base;
    for (let k = base * 3; k < p.length; k += 3) o.add(a.fromArray(p, k));
    o.divideScalar(n);
    let volume = 0;
    for (let k = from; k < i.length; k += 3) {
      a.fromArray(p, i[k] * 3).sub(o);
      b.fromArray(p, i[k + 1] * 3).sub(o);
      c.fromArray(p, i[k + 2] * 3).sub(o);
      volume += a.dot(b.cross(c));
    }
    if (volume < 0) for (let k = from; k < i.length; k += 3) [i[k + 1], i[k + 2]] = [i[k + 2], i[k + 1]];
  }

  add(g: THREE.BufferGeometry, m: THREE.Matrix4, tint: number, extra = 0) {
    const base = this.p.length / 3, a = g.getAttribute('position'), v = new V();
    for (let k = 0; k < a.count; k++) {
      v.fromBufferAttribute(a, k).applyMatrix4(m);
      this.vert(v.x, v.y, v.z, tint, extra);
    }
    if (g.index) for (let k = 0; k < g.index.count; k++) this.i.push(base + g.index.getX(k));
    else for (let k = 0; k < a.count; k++) this.i.push(base + k);
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('aT', new THREE.Float32BufferAttribute(this.t, 2));
    g.setIndex(this.i);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

const bezier = (a: P3, b: P3, c: P3, d: P3, n: number) =>
  new THREE.CubicBezierCurve3(new V(...a), new V(...b), new V(...c), new V(...d)).getPoints(n);

/** Branching coral the size of a tree, about 30 m tall. */
export function coralTree(seed: number) {
  const r = rng(seed), b = new Builder();
  const grow = (p: THREE.Vector3, dir: THREE.Vector3, len: number, rad: number, lvl: number) => {
    const d = dir.clone(), q = p.clone(), path = [p.clone()];
    const n = lvl === 0 ? 7 : 5;
    for (let k = 0; k < n; k++) {
      d.x += (r() - 0.5) * 0.34;
      d.z += (r() - 0.5) * 0.34;
      d.y += 0.13;
      d.normalize();
      q.addScaledVector(d, len / n);
      path.push(q.clone());
    }
    const last = lvl === 4;
    const t0 = lvl / 5, t1 = (lvl + 1) / 5;
    b.tube(path, (t) => lerp(rad, rad * 0.66, t) * (lvl === 0 ? 1 + 1.15 * Math.pow(1 - t, 5) : 1) * (last ? Math.sqrt(Math.max(0.02, 1 - Math.pow(t, 5))) : 1),
      lvl < 2 ? 10 : 6, (t) => lerp(t0, t1, t));
    if (last) return;
    const kids = lvl === 0 ? 4 : lvl < 3 ? 2 + (r() < 0.45 ? 1 : 0) : 2;
    const spin = r() * 6.28;
    for (let k = 0; k < kids; k++) {
      const a = spin + (k / kids) * 6.28 + (r() - 0.5) * 0.7;
      const spread = lvl === 0 ? 0.95 : 0.72 + r() * 0.35;
      const nd = d.clone().multiplyScalar(0.8).add(new V(Math.cos(a) * spread, 0.1, Math.sin(a) * spread)).normalize();
      const at = lvl < 3 && k === kids - 1 && r() < 0.6 ? path[path.length - 3] : path[path.length - 1];
      grow(at, nd, len * (0.68 + r() * 0.2), rad * (k === 0 ? 0.64 : 0.54), lvl + 1);
    }
  };
  grow(new V(0, -1.5, 0), new V((r() - 0.5) * 0.3, 1, (r() - 0.5) * 0.3).normalize(), 11, 1.5, 0);
  return b.build();
}

/** Outline of a table top, as a share of its radius, by angle from +x to +z. */
export function tableRim(seed: number) {
  const o = rng(seed)() * 50;
  return (a: number) => 1 + 0.13 * noise2(Math.cos(a) * 1.6 + o, Math.sin(a) * 1.6) + 0.035 * Math.sin(a * 13 + o);
}

/** Table coral: a flared stem carrying a broad plate at y = 1, plate radius 1 (scaled by placement). */
export function tableCoral(seed: number) {
  const o = rng(seed)() * 50, b = new Builder(), rim = tableRim(seed);
  const prof: [number, number][] = [
    [0.3, -0.12], [0.2, 0.02], [0.13, 0.25], [0.11, 0.5], [0.16, 0.72], [0.42, 0.87], [0.8, 0.935], [1.0, 0.965],
    // The top is level: travelers stand on it.
    [1.012, 0.985], [0.97, 1.0], [0.7, 1.0], [0.35, 1.0], [0.001, 1.0],
  ];
  const n = prof.length - 1;
  b.sheet(n * 2, 40, (u, v) => {
    const f = u * n, i = Math.min(n - 1, Math.floor(f)), t = f - i;
    const R = lerp(prof[i][0], prof[i + 1][0], t), y = lerp(prof[i][1], prof[i + 1][1], t);
    const k = smooth(0.25, 1, R) , a = v * 6.2832;
    const q = R * lerp(1 + 0.12 * Math.sin(a * 3 + o), rim(a), k);
    return [Math.cos(a) * q, y, Math.sin(a) * q];
  }, (u) => smooth(0.3, 0.75, u), true);
  return b.build();
}

/** Flat lace of branches, 14 m tall, facing z. */
export function seaFan(seed: number) {
  const r = rng(seed), b = new Builder();
  const grow = (x: number, y: number, a: number, len: number, rad: number, lvl: number) => {
    const path = [new V(x, y, (r() - 0.5) * 0.1)];
    let c = a;
    for (let k = 0; k < 3; k++) {
      c += (r() - 0.5) * 0.24 - c * 0.04;
      x += Math.sin(c) * len / 3;
      y += Math.cos(c) * len / 3;
      path.push(new V(x, y, Math.sin(x * 0.4) * 0.35 + x * x * 0.055 + (r() - 0.5) * 0.14));
    }
    b.tube(path, (t) => rad * lerp(1, 0.7, t), 4, (t) => (lvl + t) / 7);
    if (lvl >= 6) return;
    const spread = 0.3 + r() * 0.22;
    grow(x, y, c - spread, len * (0.8 + r() * 0.14), rad * 0.68, lvl + 1);
    grow(x, y, c + spread, len * (0.8 + r() * 0.14), rad * 0.68, lvl + 1);
    if (lvl > 0 && lvl < 4 && r() < 0.5) grow(x, y, c, len * 0.8, rad * 0.6, lvl + 1);
  };
  grow(0, -0.4, 0, 3.4, 0.26, 0);
  return b.build();
}

/** Cluster of hollow tube sponges, about 9 m tall. */
export function sponge(seed: number) {
  const r = rng(seed), b = new Builder();
  const n = 8;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * 6.28 + r() * 0.6, d = k ? 0.7 + r() * 1.3 : 0, h = (k ? 3.6 + r() * 4 : 9), R = 0.42 + r() * 0.35;
    const lx = Math.cos(a) * 0.17, lz = Math.sin(a) * 0.17, o = r() * 30;
    b.sheet(16, 14, (u, v) => {
      const an = v * 6.2832, out = u < 0.72, t = out ? u / 0.72 : 1 - (u - 0.72) / 0.28 * 0.55;
      const rad = R * (0.55 + 0.62 * Math.pow(t, 1.4)) * (1 + 0.09 * Math.sin(t * 17 + o)) * (out ? 1 : 0.72) * (1 + 0.07 * Math.sin(an * 3 + o));
      const y = t * h + (out ? 0 : 0) - 0.3;
      return [Math.cos(a) * d + lx * y + Math.cos(an) * rad, y, Math.sin(a) * d + lz * y + Math.sin(an) * rad];
    }, (u) => (u < 0.72 ? u / 0.72 : 1), true, 0.3);
  }
  return b.build();
}

/** Boulder with soft lumps, unit radius. */
export function boulder(seed: number, flat = 0.72, rough = 0.3) {
  const g = new THREE.IcosahedronGeometry(1, 5), a = g.getAttribute('position'), v = new V();
  const b = new Builder();
  for (let k = 0; k < a.count; k++) {
    v.fromBufferAttribute(a, k);
    const n = noise2(v.x * 1.3 + seed, v.z * 1.3 + v.y) + 0.5 * noise2(v.y * 2.7 + seed * 2, v.x * 2.7 - v.z) + 0.25 * noise2(v.z * 5.6 + seed, v.y * 5.6 + v.x * 2);
    v.multiplyScalar(1 + n * rough);
    a.setXYZ(k, v.x, v.y * flat, v.z);
  }
  // Weld so normals come out smooth.
  const seen = new Map<string, number>(), p: number[] = [], idx: number[] = [];
  for (let k = 0; k < a.count; k++) {
    const key = `${a.getX(k).toFixed(4)},${a.getY(k).toFixed(4)},${a.getZ(k).toFixed(4)}`;
    let i = seen.get(key);
    if (i === undefined) {
      i = p.length / 3;
      p.push(a.getX(k), a.getY(k), a.getZ(k));
      seen.set(key, i);
    }
    idx.push(i);
  }
  const w = new THREE.BufferGeometry();
  w.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  w.setIndex(idx);
  b.add(w, new THREE.Matrix4(), 0.5);
  return b.build();
}

/** Sea stack: a weathered pillar with ledges, unit height, radius about 0.2. */
export function stack(seed: number) {
  const b = new Builder();
  b.sheet(44, 30, (u, v) => {
    const a = v * 6.2832, y = Math.min(u / 0.86, 1);
    const cap = u > 0.86 ? 1 - (u - 0.86) / 0.14 : 1;
    const cx = Math.cos(a), cz = Math.sin(a);
    const waist = 0.21 * (1 - 0.34 * Math.sin(y * 2.7 + 0.4)) + 0.1 * Math.pow(1 - y, 5);
    const led = 0.022 * (Math.floor(y * 9 + noise2(cx * 1.4 + seed, cz * 1.4) * 1.2) % 2);
    const n = 1 + 0.32 * noise2(cx * 1.2 + seed, cz * 1.2 + y * 1.7) + 0.13 * noise2(cx * 3.4 + seed, cz * 3.4 + y * 6);
    const r = (waist + led) * n * (cap < 1 ? Math.sqrt(cap) : 1);
    return [cx * r, y - 0.06 + (cap < 1 ? 0.035 * (1 - cap) : 0), cz * r];
  }, (u) => u, true);
  return b.build();
}

/** Natural arch spanning 1 unit to each side, about 1.25 units high. */
export function arch(seed: number) {
  const b = new Builder(), path: THREE.Vector3[] = [];
  const n = 40;
  for (let k = 0; k <= n; k++) {
    const a = Math.PI * (k / n);
    path.push(new V(-Math.cos(a) * (1.02 + 0.05 * Math.sin(k * 0.9 + seed)), Math.pow(Math.sin(a), 0.72) * 1.12 - 0.14, 0.08 * Math.sin(k * 0.35 + seed)));
  }
  b.sheet(n, 22, (u, v) => {
    const f = u * n, i = Math.min(n - 1, Math.floor(f)), p = path[i].clone().lerp(path[i + 1], f - i);
    const T = path[Math.min(n, i + 1)].clone().sub(path[Math.max(0, i - 1)]).normalize();
    const N = new V(-T.y, T.x, 0), a = v * 6.2832;
    const foot = Math.pow(Math.abs(u - 0.5) * 2, 5);
    const w = 0.2 + 0.22 * foot + 0.06 * noise2(u * 6 + seed, Math.cos(a) * 1.3) + 0.045 * noise2(u * 17 + seed, Math.sin(a) * 3);
    return [p.x + N.x * Math.cos(a) * w, p.y + N.y * Math.cos(a) * w, p.z + Math.sin(a) * w * 1.55];
  }, (u) => 1 - Math.abs(u - 0.5) * 2, true);
  return b.build();
}

/** One rib of a great whale; spine at (0, 20), foot sunk near (9 * side, -2). */
export function rib(side: 1 | -1) {
  const b = new Builder();
  const path = bezier([0.5 * side, 20.6, 0], [9.5 * side, 24, 0.6], [17 * side, 11, -1.2], [8.6 * side, -3, 0.4], 26);
  // Deep enough for uneven ground.
  path.push(new V(7.7 * side, -5, 0.6), new V(6.6 * side, -7.4, 0.8));
  b.tube(path, (t) => 0.34 + 0.34 * Math.sin(Math.min(1, t * 1.15) * Math.PI) + 0.1 * (1 - t), 9, (t) => t, 0, 1.55);
  return b.build();
}

export function vertebra() {
  const b = new Builder();
  b.sheet(8, 16, (u, v) => {
    const a = v * 6.2832, x = (u - 0.5) * 2;
    const r = 1.12 + 0.3 * Math.pow(Math.abs(x), 3) - (u === 0 || u === 1 ? 0.55 : 0);
    return [Math.cos(a) * r, Math.sin(a) * r, x * 1.55];
  }, () => 0.5, true);
  b.tube([new V(0, 0.7, 0), new V(0, 2.4, 0.35), new V(0, 4.6, 1)], (t) => 0.62 - 0.32 * t, 8, (t) => 0.5 + t * 0.5, 0, 0.4);
  for (const s of [-1, 1]) b.tube([new V(s * 0.8, 0.2, 0), new V(s * 2, 0.1, 0.1), new V(s * 3.1, -0.4, 0.3)], (t) => 0.52 - 0.2 * t, 8, (t) => 0.5 + t * 0.5, 0, 0.45);
  return b.build();
}

/** Skull lying on the sand, 34 m long, rostrum towards -z. */
export function skull() {
  const b = new Builder();
  const half = (u: number) => 6 * Math.pow(1 - u, 0.8) * (0.8 + 0.4 * Math.sin(u * 3)) + 0.9 * (1 - u * 0.5);
  b.sheet(36, 24, (u, v) => {
    const a = v * Math.PI * 2, w = half(u);
    const h = 3.9 * Math.pow(1 - u, 1.5) + 0.85;
    const lift = 3.2 + 2.9 * Math.sin(u * Math.PI * 0.86) - 3.6 * u * u;
    const groove = 1 - 0.34 * Math.exp(-Math.pow(Math.cos(a) * 5, 2)) * smooth(0.08, 0.3, u) * (Math.sin(a) > 0 ? 1 : 0.4);
    const close = Math.sqrt(clamp(u * 9)) * Math.sqrt(clamp((1 - u) * 16));
    return [Math.cos(a) * w * close, lift + Math.sin(a) * h * groove * close, 9 - u * 34];
  }, (u) => u, true);
  for (const s of [-1, 1]) {
    // Cheek arch and the great bow of the lower jaw.
    b.tube(bezier([s * 4.6, 4.8, 6.5], [s * 9.2, 5.6, 6], [s * 9, 3.4, -1], [s * 5.4, 3.8, -3.6], 14), (t) => 0.75 - 0.25 * Math.sin(t * Math.PI), 8, () => 0.4);
    b.tube(bezier([s * 8, 1.4, 8.5], [s * 15.5, 1.8, -3], [s * 11, 0.4, -20], [s * 1.6, -0.4, -28], 28), (t) => 1.25 - 0.62 * t, 10, (t) => t, 0, 0.8);
  }
  return b.build();
}

/** Wooden hull, unit length along z (bow towards -z), with frames and beams. aT = (height, plank coordinate). */
export function hull(seed: number, frames: number, masts: boolean) {
  const b = new Builder(), r = rng(seed);
  const beam = (u: number) => 0.15 * (u > 0.45 ? Math.pow(Math.max(0, 1 - Math.pow((u - 0.45) / 0.55, 2.7)), 0.8) : 1 - 0.4 * Math.pow((0.45 - u) / 0.45, 2));
  const sheer = (u: number) => 0.09 * Math.pow((u - 0.42) * 1.75, 2);
  const point = (u: number, v: number, inset: number): P3 => {
    const a = (v * 2 - 1) * Math.PI * 0.5, s = Math.sin(a), c = Math.cos(a), B = Math.max(0.002, beam(u) - inset);
    const keel = 0.15 * (1 - 0.45 * Math.pow(Math.max(0, (u - 0.6) / 0.4), 2)) - inset;
    return [Math.sign(s) * Math.pow(Math.abs(s), 0.72) * B, 0.02 + sheer(u) - Math.pow(c, 0.62) * keel, 0.5 - u];
  };
  b.sheet(34, 26, (u, v) => point(u, v, 0), (_, v) => Math.abs(v * 2 - 1), false, 1);
  for (let k = 0; k < frames; k++) {
    const u = 0.05 + (k / (frames - 1)) * 0.86, path: THREE.Vector3[] = [];
    const top = r() < 0.3 ? 0.2 : 0;
    for (let j = 0; j <= 12; j++) {
      const v = top * r() + (j / 12) * (1 - top * r());
      path.push(new V(...point(u, clamp(v, 0, 1), 0.005)));
    }
    b.tube(path, () => 0.0042, 5, () => 0.4);
    if (k % 2) {
      const p = point(u, 0.03, 0.004), q = point(u, 0.97, 0.004);
      if (r() < 0.75) b.tube([new V(...p), new V(0, (p[1] + q[1]) / 2 + 0.008, p[2]), new V(...q)], () => 0.0044, 5, () => 0.5);
    }
  }
  // Transom
  b.sheet(3, 26, (u, v) => {
    const p = point(0, v, 0);
    return [p[0] * u, lerp(-0.03, p[1], u), 0.5];
  }, (u, v) => u * Math.abs(v * 2 - 1), false, 1);
  b.tube([new V(0, 0.03 + sheer(1), -0.51), new V(0, -0.03, -0.47), new V(0, -0.125, -0.2), new V(0, -0.132, 0.2), new V(0, -0.13, 0.5), new V(0, 0.06, 0.51)], () => 0.0062, 6, () => 0.3);
  if (masts) {
    b.tube([new V(0, -0.12, 0.08), new V(0.012, 0.2, 0.09), new V(0.02, 0.62, 0.12)], (t) => 0.0098 - 0.005 * t, 8, () => 0.5);
    b.tube([new V(-0.15, 0.41, 0.1), new V(0.02, 0.44, 0.105), new V(0.17, 0.4, 0.12)], () => 0.0042, 6, () => 0.5);
    b.tube([new V(0, -0.12, -0.2), new V(-0.01, 0.12, -0.21), new V(0.0, 0.3, -0.24)], (t) => 0.0088 - 0.003 * t, 8, () => 0.5);
    b.tube([new V(0, 0.05, -0.47), new V(0, 0.1, -0.6), new V(0.004, 0.15, -0.72)], (t) => 0.007 - 0.004 * t, 7, () => 0.5);
  } else {
    for (const z of [0.18, -0.02, -0.2]) b.add(new THREE.BoxGeometry(beam(0.5 - z) * 1.9, 0.012, 0.055), new THREE.Matrix4().makeTranslation(0, -0.022, z), 0.7);
  }
  return b.build();
}

/**
 * One valve of a giant clam, about 1 unit in radius: belly down, rim near y = 0, hinge towards +z.
 * Turned over about z it becomes the lid, and the folds of both lips interlock.
 */
export function valve() {
  const b = new Builder();
  b.sheet(24, 132, (u, v) => {
    const a = v * Math.PI * 2, front = smooth(-0.3, 0.6, Math.cos(a)), fold = Math.sin(a * 5) * front;
    const R = u * lerp(0.86, 1.06, front) * (1 + 0.05 * Math.abs(fold) * u);
    return [Math.sin(a) * R * 1.14, -0.52 * (1 - Math.pow(u, 2.3)) + fold * 0.19 * Math.pow(u, 2.2), -Math.cos(a) * R];
  }, (u) => u, true);
  return b.build();
}

/** Lighthouse, 26 m tall. aT.y = 1 marks the lamp glass. */
export function lighthouse() {
  const b = new Builder();
  const prof: [number, number][] = [[5.4, -3], [4.6, 0], [3.5, 8], [2.9, 16], [2.7, 19], [3.7, 19.6], [3.7, 20.2], [2.2, 20.3]];
  b.sheet(prof.length * 3 - 3, 28, (u, v) => {
    const f = u * (prof.length - 1), i = Math.min(prof.length - 2, Math.floor(f)), t = f - i, a = v * 6.2832;
    const R = lerp(prof[i][0], prof[i + 1][0], t);
    return [Math.cos(a) * R, lerp(prof[i][1], prof[i + 1][1], t), Math.sin(a) * R];
  }, (u) => u, true);
  b.sheet(2, 16, (u, v) => [Math.cos(v * 6.2832) * 1.9, 20.2 + u * 3.2, Math.sin(v * 6.2832) * 1.9], () => 0.5, true, 1);
  b.sheet(4, 20, (u, v) => [Math.cos(v * 6.2832) * 2.6 * (1 - u), 23.3 + 2.3 * Math.pow(u, 0.7), Math.sin(v * 6.2832) * 2.6 * (1 - u)], () => 0.9, true);
  return b.build();
}

/** Mooring post, unit height. */
export function post() {
  const b = new Builder();
  b.add(new THREE.CylinderGeometry(0.17, 0.22, 1, 9, 6).translate(0, 0.5, 0), new THREE.Matrix4(), 0);
  return b.build();
}

/** Little spiral shell, about 1 unit long. */
export function whorl() {
  const b = new Builder(), path: THREE.Vector3[] = [];
  for (let k = 0; k <= 60; k++) {
    const t = k / 60, a = t * 6.28 * 4.2, r = 0.34 * Math.pow(1 - t, 1.25);
    path.push(new V(Math.cos(a) * r, Math.sin(a) * r + 0.12, t * 0.95 - 0.4));
  }
  b.tube(path, (t) => 0.21 * Math.pow(1 - t, 1.1) + 0.006, 8, (t) => t);
  return b.build();
}

export function starfish() {
  const b = new Builder();
  b.sheet(8, 50, (u, v) => {
    const a = v * 6.2832, arm = 0.42 + 0.58 * Math.pow(0.5 + 0.5 * Math.cos(a * 5), 1.7);
    return [Math.cos(a) * u * arm, 0.17 * (1 - u * u) * (0.6 + 0.4 * arm), Math.sin(a) * u * arm];
  }, (u) => u, true);
  return b.build();
}

/** Kelp of unit height with blades winding up the stem. aT = (height, side). */
export function kelp(seed: number) {
  const b = new Builder(), r = rng(seed);
  for (const [x, z] of [[1, 0], [0, 1]]) b.sheet(20, 1, (u, v) => [(v - 0.5) * 0.009 * (1 - u * 0.5) * x, u, (v - 0.5) * 0.009 * (1 - u * 0.5) * z], (u) => u);
  for (let k = 1; k < 24; k++) {
    const y = k / 24.5 + r() * 0.015, L = 0.17 * (1 - 0.5 * y) * (0.7 + r() * 0.6), a = k * 2.4 + r() * 0.5;
    const c = Math.cos(a), s = Math.sin(a), droop = 0.05 + r() * 0.05;
    b.sheet(7, 2, (u, v) => {
      const w = Math.pow(Math.sin(Math.pow(u, 0.62) * Math.PI), 0.8) * 0.0125 * (v - 0.5) * 2, d = u * L;
      return [c * d + s * w, y + d * 0.55 - u * u * droop + 0.004 * Math.sin(u * 9 + v * 2), s * d - c * w];
    }, () => y);
  }
  return b.build();
}
