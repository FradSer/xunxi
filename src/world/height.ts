import { clamp, curve, fbm2, lerp, noise2, smooth } from '../math';

/**
 * The whole journey is one strip of sea floor. `s` is the distance travelled along it (s = -z).
 * Heights are baked once on the CPU at 1 m resolution; physics and shaders read the same array.
 */
export const MAP_W = 1024;
export const MAP_L = 4096;
export const MAP_X0 = -512;
export const MAP_Z0 = -3968;

/** Where each chapter begins, in `s`. */
export const CH = { shoals: 0, coral: 790, slope: 1476, plaza: 2392, trench: 2575, bowl: 3270, end: 3640 } as const;
export const BOWL_S = 3425;
/** Level of the returned sea. */
export const SEA_LEVEL = 34;

const baseProfile = curve([
  [-128, 176], [-60, 156], [-14, 147], [8, 146], [70, 124], [170, 118], [420, 109], [700, 103], [790, 99],
  [900, 82], [1000, 78], [1320, 79], [1385, 90], [1442, 133], [1476, 139], [1512, 138],
  [1620, 111], [1900, 32], [2180, -46], [2350, -92], [2400, -102], [2540, -106], [2620, -112],
  [2690, -116], [2706, -141], [2860, -147], [2876, -179], [3060, -186], [3074, -212], [3250, -222],
  [3330, -240], [3425, -248], [3520, -240], [3620, -205], [3760, -80], [3968, -60],
]);

/** Lateral centre of the walkable corridor. */
export const corridorCenter = (s: number) =>
  34 * Math.sin(s / 210) * smooth(40, 260, s) * (1 - smooth(640, 760, s))
  + 58 * Math.sin((s - 1540) / 118) * smooth(1580, 1720, s) * (1 - smooth(2230, 2370, s))
  + 62 * Math.sin((s - 2600) / 84) * smooth(2600, 2690, s) * (1 - smooth(3170, 3260, s));

/** Half width of the walkable corridor. */
export const corridorHalf = curve([
  [-128, 120], [0, 150], [260, 230], [640, 190], [772, 46], [812, 46], [910, 205], [1330, 205], [1442, 130],
  [1520, 70], [1720, 78], [2260, 74], [2400, 128], [2530, 118], [2592, 34], [2700, 30], [3170, 30], [3290, 120],
  [3425, 168], [3540, 140], [3640, 80], [3968, 80],
]);
const wallHeight = curve([
  [-128, 40], [600, 44], [760, 92], [830, 92], [1330, 104], [1442, 62], [1540, 46], [2300, 52], [2500, 92],
  [2600, 150], [3200, 158], [3425, 140], [3700, 60], [3968, 20],
]);
const wallRun = curve([
  [-128, 160], [600, 130], [770, 34], [830, 40], [1330, 90], [1476, 90], [1560, 130], [2300, 130], [2520, 80],
  [2600, 44], [3200, 48], [3425, 110], [3968, 200],
]);
const duneAmp = curve([
  [-128, 0], [20, 0], [110, 9], [300, 12.5], [620, 10], [760, 2.5], [900, 2.2], [1330, 2.6], [1476, 1],
  [2400, 1.2], [2600, 0.8], [3300, 1.4], [3968, 2],
]);
const rockiness = curve([
  [-128, 0.1], [640, 0.2], [760, 1], [1360, 1], [1500, 0.35], [2350, 0.3], [2560, 1], [3968, 1],
]);

/**
 * Asymmetric dune: long windward side, sharp brink, steep slip face going forward.
 * A `kick` dune is long and low, and keeps rising up to its brink instead of rounding off.
 */
function dune(x: number, s: number, wavelength: number, warp: number, skew: number, kick = false): number {
  const w = noise2(x / 190 + 3.1, s / 260) * warp + noise2(x / 63 + 9.7, s / 88) * warp * 0.22;
  const p = (s + w + x * skew) / wavelength;
  const k = Math.floor(p), f = p - k, a = kick ? 0.8 : 0.68, size = noise2(x / 150 + k * 13.7, k * 7.13);
  let h: number;
  if (f < a) {
    const t = f / a;
    h = kick ? Math.pow(t, 1.8) : t * t * (3 - 2 * t);
  } else {
    h = Math.pow(1 - (f - a) / (1 - a), 1.5);
  }
  return h * (kick ? clamp(0.88 + 0.35 * size, 0.6, 1.15) : clamp(0.62 + 0.62 * size, 0.12, 1.1));
}

/** Flattened spots: level ground for landmarks. `y` is an offset from the natural height. */
export interface Pad { x: number; s: number; r: number; soft: number; y: number }
export const PADS: Pad[] = [
  { x: 0, s: 2, r: 9, soft: 16, y: 0 },
  { x: -18, s: 418, r: 11, soft: 34, y: -3.5 },
  { x: -58, s: 945, r: 9, soft: 20, y: -1.5 },
  { x: 0, s: 1500, r: 16, soft: 26, y: 0 },
  { x: 0, s: 2470, r: 58, soft: 46, y: 0 },
  { x: 0, s: BOWL_S, r: 14, soft: 40, y: -1 },
];
let padY: number[] | null = null;

function natural(x: number, s: number): number {
  const c = corridorCenter(s), half = corridorHalf(s);
  const off = x - c, d = Math.abs(off);
  const rock = rockiness(s);
  const run = wallRun(s);
  const ragged = noise2(x / 74 + 40, s / 74) * 16 * rock + noise2(x / 23, s / 23 + 11) * 4 * rock;
  const e = clamp((d + ragged - half) / run);
  const edge = e * e * (3 - 2 * e);
  let h = baseProfile(s);

  const amp = duneAmp(s);
  if (amp > 0.05) {
    h += amp * dune(x, s, 118, 58, 0.2) * (1 - 0.55 * edge);
    h += amp * 0.17 * dune(x + 400, s, 37, 26, -0.42) * (1 - edge);
  }

  // The long slope: a winding half-pipe crossed by dunes whose brinks throw a fast slide into the air.
  const slope = smooth(1505, 1600, s) * (1 - smooth(2300, 2385, s));
  if (slope > 0) {
    const u = clamp(d / (half * 1.2), 0, 1.4);
    h += slope * (u * u * 20 + 7 * dune(x, s, 108, 30, 0.14, true) * (1 - 0.6 * clamp(u)));
  }

  if (edge > 0) {
    let wall = edge * wallHeight(s) * (0.82 + 0.42 * noise2(x / 96 + 7, s / 118));
    if (rock > 0.4) {
      // Terraced strata on the rocky walls.
      const step = 11;
      const q = wall / step, qi = Math.floor(q), qf = q - qi;
      const terr = (qi + smooth(0.45, 1, qf)) * step;
      wall = lerp(wall, terr, 0.62 * (rock - 0.4) / 0.6);
      wall += edge * rock * (fbm2(x / 31, s / 31, 3) * 9);
    } else {
      wall += edge * fbm2(x / 70, s / 70, 2) * 12;
    }
    h += wall;
  }
  h += noise2(x / 44 + 5, s / 44) * 0.7 * (1 - edge) * (1 - 0.4 * slope);
  return h;
}

export function rawHeight(x: number, s: number): number {
  if (!padY) padY = PADS.map((p) => natural(p.x, p.s) + p.y);
  let h = natural(x, s);
  for (let i = 0; i < PADS.length; i++) {
    const p = PADS[i];
    const ds = s - p.s, dx = x - p.x, lim = p.r + p.soft;
    if (ds > lim || ds < -lim || dx > lim || dx < -lim) continue;
    const k = 1 - smooth(p.r, lim, Math.hypot(dx, ds));
    if (k > 0) h = lerp(h, padY[i], k);
  }
  return h;
}

export const heights = new Float32Array(MAP_W * MAP_L);

/** Fills the height array in slices so the loading screen can breathe. */
export async function bakeHeights(onProgress: (p: number) => void) {
  let t = performance.now();
  for (let j = 0; j < MAP_L; j++) {
    const s = -(MAP_Z0 + j);
    const row = j * MAP_W;
    for (let i = 0; i < MAP_W; i++) heights[row + i] = rawHeight(MAP_X0 + i, s);
    if (performance.now() - t > 40) {
      onProgress((j + 1) / MAP_L);
      await new Promise((r) => setTimeout(r));
      t = performance.now();
    }
  }
}

/** Bilinear terrain height at a world position. */
export function groundAt(x: number, z: number): number {
  const px = clamp(x - MAP_X0, 0, MAP_W - 1.001), pz = clamp(z - MAP_Z0, 0, MAP_L - 1.001);
  const i = Math.floor(px), j = Math.floor(pz);
  const fx = px - i, fz = pz - j, k = j * MAP_W + i;
  const a = heights[k], b = heights[k + 1], c = heights[k + MAP_W], d = heights[k + MAP_W + 1];
  return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
}

/** Terrain normal, written into `out` as [nx, ny, nz]. */
export function normalAt(x: number, z: number, out: { x: number; y: number; z: number }, e = 0.7) {
  const nx = groundAt(x - e, z) - groundAt(x + e, z);
  const nz = groundAt(x, z - e) - groundAt(x, z + e);
  const l = 1 / Math.hypot(nx, 2 * e, nz);
  out.x = nx * l;
  out.y = 2 * e * l;
  out.z = nz * l;
  return out;
}
