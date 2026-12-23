import * as THREE from 'three';
import { rng } from './math';

/** Tileable value noise lattice sampled with a smooth filter. */
function tileNoise(size: number, cells: number, seed: number) {
  const r = rng(seed);
  const g = Float32Array.from({ length: cells * cells }, () => r());
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells, j = Math.floor(fy);
    let v = fy - j;
    v = v * v * (3 - 2 * v);
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, i = Math.floor(fx);
      let u = fx - i;
      u = u * u * (3 - 2 * u);
      const i1 = (i + 1) % cells, j1 = (j + 1) % cells;
      const a = g[j * cells + i], b = g[j * cells + i1], c = g[j1 * cells + i], d = g[j1 * cells + i1];
      out[y * size + x] = (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
    }
  }
  return out;
}

function tileFbm(size: number, cells: number, oct: number, seed: number) {
  const out = new Float32Array(size * size);
  let amp = 1, total = 0;
  for (let o = 0; o < oct; o++) {
    const n = tileNoise(size, cells << o, seed + o * 17);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
    total += amp;
    amp *= 0.5;
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < out.length; i++) {
    out[i] /= total;
    lo = Math.min(lo, out[i]);
    hi = Math.max(hi, out[i]);
  }
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) / (hi - lo);
  return out;
}

/** Tileable distance to the nearest cell border: a bright, irregular web like light under water. */
function tileWeb(size: number, cells: number, seed: number) {
  const r = rng(seed);
  // Points keep clear of the cell border: two that nearly coincide would leave a flat, pale patch.
  const px = Float32Array.from({ length: cells * cells }, () => 0.14 + 0.72 * r());
  const py = Float32Array.from({ length: cells * cells }, () => 0.14 + 0.72 * r());
  const wx = tileFbm(size, 4, 3, seed + 5), wy = tileFbm(size, 4, 3, seed + 9);
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const k = y * size + x;
      const fx = (x / size) * cells + (wx[k] - 0.5) * 1.5, fy = (y / size) * cells + (wy[k] - 0.5) * 1.5;
      const i = Math.floor(fx), j = Math.floor(fy);
      let d1 = 9, d2 = 9;
      for (let b = -1; b <= 1; b++) {
        for (let a = -1; a <= 1; a++) {
          const ci = (((i + a) % cells) + cells) % cells, cj = (((j + b) % cells) + cells) % cells;
          const c = cj * cells + ci;
          const dx = i + a + px[c] - fx, dy = j + b + py[c] - fy;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
        }
      }
      const e = d2 - d1;
      out[k] = Math.min(1, Math.exp(-e * 7.5) * 0.85 + Math.exp(-e * 1.7) * 0.32);
    }
  }
  return out;
}

function pack(size: number, channels: (Float32Array | null)[], opts: { mip?: boolean; aniso?: number } = {}) {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    for (let c = 0; c < 4; c++) {
      const ch = channels[c];
      data[i * 4 + c] = ch ? Math.round(Math.min(1, Math.max(0, ch[i])) * 255) : 255;
    }
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = opts.mip === false ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = opts.mip !== false;
  t.anisotropy = opts.aniso ?? 1;
  t.needsUpdate = true;
  return t;
}

/** Slopes along u and v per repeat, scaled into 0..1. */
function slopes(h: Float32Array, size: number, range: number) {
  const du = new Float32Array(h.length), dv = new Float32Array(h.length), k = size / 2 / (2 * range);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      du[i] = 0.5 + (h[y * size + ((x + 1) % size)] - h[y * size + ((x + size - 1) % size)]) * k;
      dv[i] = 0.5 + (h[((y + 1) % size) * size + x] - h[((y + size - 1) % size) * size + x]) * k;
    }
  }
  return [du, dv];
}

/** Largest slope the texture holds, for the soft noise and for the web. */
export const SLOPE_SOFT = 14, SLOPE_WEB = 40;

/**
 * noise = R: soft fbm, G: finer fbm, B: web, A: large blotches.
 * slope = RG: slope of the soft fbm, BA: slope of the web, so relief needs no screen-space derivatives.
 */
export function makeNoise() {
  const soft = tileFbm(256, 4, 5, 11), web = tileWeb(256, 9, 83);
  return {
    noise: pack(256, [soft, tileFbm(256, 10, 4, 47), web, tileFbm(256, 3, 2, 131)], { aniso: 4 }),
    slope: pack(256, [...slopes(soft, 256, SLOPE_SOFT), ...slopes(web, 256, SLOPE_WEB)], { aniso: 4 }),
  };
}

export const makeWhite = () => {
  const r = rng(5);
  const ch = () => Float32Array.from({ length: 256 * 256 }, () => r());
  return pack(256, [ch(), ch(), ch(), ch()], { mip: false });
};

export const makeCaustic = () => pack(384, [tileWeb(384, 9, 7), null, null, null], { aniso: 4 });

/** Wind ripples with forks: RG tangent normal, B height. */
export function makeRipple() {
  const n = 512;
  const w1 = tileFbm(n, 3, 3, 301), w2 = tileFbm(n, 7, 2, 401), a = tileFbm(n, 5, 2, 501);
  const h = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const k = y * n + x;
      const p = (y / n) * 15 + (w1[k] - 0.5) * 5.2 + (w2[k] - 0.5) * 0.9 + (x / n) * 2;
      const f = p - Math.floor(p);
      const t = f < 0.64 ? f / 0.64 : 1 - (f - 0.64) / 0.36;
      h[k] = t * t * (3 - 2 * t) * (0.45 + 0.55 * a[k]);
    }
  }
  const nx = new Float32Array(n * n), ny = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const k = y * n + x;
      const dx = h[y * n + ((x + 1) % n)] - h[y * n + ((x + n - 1) % n)];
      const dy = h[((y + 1) % n) * n + x] - h[((y + n - 1) % n) * n + x];
      nx[k] = 0.5 - dx * 1.7;
      ny[k] = 0.5 - dy * 1.7;
    }
  }
  return pack(n, [nx, ny, h, null], { aniso: 8 });
}
