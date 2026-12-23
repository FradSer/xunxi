import * as THREE from 'three';
import { U } from './shared';
import { SKY_U } from './world/sky';
import { LIGHT_AZ } from './world/terrain';
import { clamp, lerp } from './math';

/** One key of the colour script. Colours are sRGB hex; `*K` values are linear intensities. */
interface Mood {
  zenith: number; mid: number; horizon: number; skyK: number;
  glow: number; glowK: number;
  light: number; lightK: number; elev: number;
  ambSky: number; ambSkyK: number; ambGround: number; ambGroundK: number;
  sandA: number; sandB: number;
  fog: number; fogFall: number; fogFlat: number;
  moon: number; moonK: number;
  stars: number; ceil: number; cloud: number;
  dark: number;
  seaDeep: number; seaLit: number;
  /** grading: exposure, saturation, shadow tint, highlight tint */
  exposure: number; sat: number; lift: number; gain: number;
}

const SHOALS: Mood = {
  zenith: 0x3b6a9c, mid: 0xa79bcf, horizon: 0xffc7a6, skyK: 0.8,
  glow: 0xffb27c, glowK: 0.5,
  light: 0xffd9ae, lightK: 1.75, elev: 0.4,
  ambSky: 0x8f93dc, ambSkyK: 0.42, ambGround: 0x8a6c8c, ambGroundK: 0.2,
  sandA: 0xdcc2b4, sandB: 0xa88fa8,
  fog: 0.0009, fogFall: 0.022, fogFlat: 0.00036,
  moon: 0xfff4e6, moonK: 1.15, stars: 0, ceil: 0.6, cloud: 0.7, dark: 0,
  seaDeep: 0x0b5a78, seaLit: 0x62d6d0,
  exposure: 1.0, sat: 1.12, lift: 0x6a78cc, gain: 0xfff1e2,
};

const CORAL: Mood = {
  zenith: 0x215d80, mid: 0x68aab4, horizon: 0xdaebc4, skyK: 0.74,
  glow: 0xeeffc8, glowK: 0.36,
  light: 0xf3ffd6, lightK: 1.6, elev: 0.55,
  ambSky: 0x62acc0, ambSkyK: 0.42, ambGround: 0x4c7074, ambGroundK: 0.22,
  sandA: 0xdcd6be, sandB: 0x8c9fae,
  fog: 0.0017, fogFall: 0.02, fogFlat: 0.0004,
  moon: 0xf6ffe6, moonK: 1.1, stars: 0, ceil: 0.8, cloud: 0.35, dark: 0,
  seaDeep: 0x083f74, seaLit: 0x5ad2d4,
  exposure: 1.0, sat: 1.12, lift: 0x4a86c0, gain: 0xfafff0,
};

const FALL: Mood = {
  zenith: 0x26305f, mid: 0x7f5b96, horizon: 0xffa685, skyK: 0.82,
  glow: 0xff9a78, glowK: 0.66,
  light: 0xffb08c, lightK: 1.95, elev: 0.33,
  ambSky: 0x6c74c4, ambSkyK: 0.42, ambGround: 0x5e4672, ambGroundK: 0.22,
  sandA: 0xdfb9a8, sandB: 0x937c9c,
  fog: 0.0011, fogFall: 0.018, fogFlat: 0.00036,
  moon: 0xffe0d0, moonK: 1.35, stars: 0.5, ceil: 0.5, cloud: 0.9, dark: 0,
  seaDeep: 0x24407e, seaLit: 0x7fd2e6,
  exposure: 1.0, sat: 0.98, lift: 0x5a62c4, gain: 0xffeee2,
};

const PLAZA: Mood = {
  ...FALL,
  zenith: 0x141a4a, mid: 0x46488a, horizon: 0x8a72b0, skyK: 0.6,
  glow: 0xc88ac0, glowK: 0.5, light: 0xd4b2ea, lightK: 1.35, elev: 0.58,
  ambSky: 0x5f6cc4, ambSkyK: 0.4, ambGround: 0x403a68, ambGroundK: 0.22,
  sandA: 0xb8a4c4, sandB: 0x766fa2,
  fog: 0.0018, moon: 0xf2e6ff, stars: 0.9, cloud: 0.6, ceil: 0.4, exposure: 1.05, sat: 0.96, gain: 0xf6ecff,
};

const TRENCH: Mood = {
  zenith: 0x061224, mid: 0x0a2034, horizon: 0x123f54, skyK: 0.5,
  glow: 0x1a4a66, glowK: 0.1,
  light: 0x4f86b0, lightK: 0.1, elev: 0.9,
  ambSky: 0x24506e, ambSkyK: 0.3, ambGround: 0x12243a, ambGroundK: 0.2,
  sandA: 0x8fa3b4, sandB: 0x58708c,
  fog: 0.0062, fogFall: 0.012, fogFlat: 0.0012,
  moon: 0x9fd0e6, moonK: 0.12, stars: 0, ceil: 0, cloud: 0, dark: 1,
  seaDeep: 0x043048, seaLit: 0x3fc4d8,
  exposure: 1.12, sat: 1.1, lift: 0x3a6ec0, gain: 0xeafaff,
};

const BOWL: Mood = {
  ...TRENCH,
  zenith: 0x071a30, mid: 0x0d2f48, horizon: 0x1c4f66, skyK: 0.7,
  glow: 0x7fd0e6, glowK: 0.4, light: 0xbfeaff, lightK: 0.95, elev: 1.15,
  ambSky: 0x3c7c9c, ambSkyK: 0.4, ambGround: 0x1c3a52, ambGroundK: 0.25,
  fog: 0.0032, fogFlat: 0.0006, moon: 0xe6fbff, moonK: 1.5, stars: 0.6, dark: 0.35, exposure: 1.1,
};

/** The returned sea at night, seen from its surface. */
export const SURFACE: Mood = {
  zenith: 0x0a1a48, mid: 0x27508c, horizon: 0x9cc8e2, skyK: 0.7,
  glow: 0xcfeaff, glowK: 0.55,
  light: 0xdcefff, lightK: 1.5, elev: 0.5,
  ambSky: 0x5f8fd0, ambSkyK: 0.6, ambGround: 0x2f4f7c, ambGroundK: 0.4,
  sandA: 0xd6dcec, sandB: 0x8fa0c4,
  fog: 0.0006, fogFall: 0.02, fogFlat: 0.00022,
  moon: 0xf6fbff, moonK: 1.0, stars: 1, ceil: 0, cloud: 0.4, dark: 0,
  seaDeep: 0x063a5e, seaLit: 0x4fd0e0,
  exposure: 1.06, sat: 1.1, lift: 0x3a62c0, gain: 0xf6fbff,
};

const KEYS: [number, Mood][] = [
  [0, SHOALS], [700, SHOALS], [850, CORAL], [1435, CORAL], [1500, FALL], [2240, FALL],
  [2410, PLAZA], [2560, PLAZA], [2660, TRENCH], [3215, TRENCH], [3330, BOWL], [9999, BOWL],
];

/** Live grading values read by the post pass. */
export const GRADE = {
  exposure: { value: 1 },
  sat: { value: 1 },
  lift: { value: new THREE.Color() },
  gain: { value: new THREE.Color() },
};

const ca = new THREE.Color(), cb = new THREE.Color();

function moodAt(s: number): [Mood, Mood, number] {
  let i = 0;
  while (i < KEYS.length - 2 && s > KEYS[i + 1][0]) i++;
  const t = clamp((s - KEYS[i][0]) / (KEYS[i + 1][0] - KEYS[i][0]));
  return [KEYS[i][1], KEYS[i + 1][1], t * t * (3 - 2 * t)];
}

/**
 * Applies the colour script at `s`. `surface` cross-fades to the night sea of the ending,
 * `fogBase` keeps ground mist near the current sea floor.
 */
export function applyMood(s: number, surface: number, fogBase: number) {
  let [a, b, t] = moodAt(s);
  if (surface > 0) {
    if (t > 0.5) a = b;
    b = SURFACE;
    t = surface;
  }
  const n = (k: keyof Mood) => lerp(a[k], b[k], t);
  const c = (k: keyof Mood, out: THREE.Color, kk?: keyof Mood) => {
    ca.setHex(a[k]);
    cb.setHex(b[k]);
    if (kk) {
      ca.multiplyScalar(a[kk]);
      cb.multiplyScalar(b[kk]);
    }
    out.lerpColors(ca, cb, t);
  };
  c('zenith', U.uZenith.value, 'skyK');
  c('mid', U.uMid.value, 'skyK');
  c('horizon', U.uHorizon.value, 'skyK');
  c('glow', U.uGlow.value, 'glowK');
  c('light', U.uLightCol.value, 'lightK');
  c('ambSky', U.uAmbSky.value, 'ambSkyK');
  c('ambGround', U.uAmbGround.value, 'ambGroundK');
  c('sandA', U.uSandA.value);
  c('sandB', U.uSandB.value);
  c('seaDeep', U.uSeaDeep.value);
  c('seaLit', U.uSeaLit.value);
  c('moon', SKY_U.uMoonTint.value, 'moonK');
  U.uFog.value.set(n('fog'), n('fogFall'), fogBase, n('fogFlat'));
  U.uDark.value = n('dark');
  SKY_U.uStars.value = n('stars');
  SKY_U.uCeil.value = n('ceil');
  SKY_U.uCloud.value = n('cloud');
  const e = n('elev');
  U.uLightDir.value.set(-Math.sin(LIGHT_AZ) * Math.cos(e), Math.sin(e), -Math.cos(LIGHT_AZ) * Math.cos(e));
  GRADE.exposure.value = n('exposure');
  GRADE.sat.value = n('sat');
  c('lift', GRADE.lift.value);
  c('gain', GRADE.gain.value);
}
