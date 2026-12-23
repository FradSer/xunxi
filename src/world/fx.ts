import * as THREE from 'three';
import { clamp, rng } from '../math';
import { U, material } from '../shared';
import { groundAt } from './height';

const randoms = (count: number, seed: number) => {
  const r = rng(seed);
  return Float32Array.from({ length: count * 4 }, () => r());
};
/** Pixels per metre at one metre, for sizing point sprites. */
export const PX = { value: 800 };

/** Plankton in the sea, slow marine snow in the dark. */
export function makeMotes(count: number) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  g.setAttribute('aR', new THREE.BufferAttribute(randoms(count, 91), 4));
  const m = new THREE.Points(g, material({
    blend: 'add',
    uniforms: { uPx: PX },
    vertex: /* glsl */ `
attribute vec4 aR; uniform float uPx; varying float vA; varying float vH;
void main() {
  vec3 box = vec3(58., 36., 58.);
  float t = uTime;
  vec3 p = aR.xyz * box + vec3(sin(t * .21 + aR.w * 20.) * 1.6, t * mix(.12 + aR.w * .3, -.35 - aR.w * .3, uDark), cos(t * .17 + aR.w * 30.) * 1.6);
  p = mod(p - cameraPosition, box) - box * .5 + cameraPosition;
  float k = max(seaK(p), uDark * .75);
  vec3 e = abs(p - cameraPosition) / (box * .5);
  float d = distance(p, cameraPosition);
  vA = k * smoothstep(1., .7, max(e.x, max(e.y, e.z))) * smoothstep(.6, 2.5, d) * (.35 + .65 * sin(t * (.6 + aR.w) + aR.x * 40.) * sin(t * .4 + aR.y * 30.));
  vA *= step(terrainH(p.xz), p.y);
  vH = aR.w;
  float s = .035 + .09 * pow(aR.w, 6.);
  gl_PointSize = vA > .004 ? clamp(s * uPx / d, 1.5, 34.) : 0.;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`,
    fragment: /* glsl */ `
varying float vA; varying float vH;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float a = pow(sat(1. - d), 1.8);
  vec3 c = mix(vec3(.45, .95, 1.), vec3(1., .85, .6), step(.8, vH));
  gl_FragColor = vec4(c * a * vA * 1.1, 1.);
}`,
  }));
  m.frustumCulled = false;
  m.renderOrder = 40;
  return m;
}

/** Thin veils of sand running before the wind, close to the ground. */
export function makeDrift(count: number) {
  const g = new THREE.InstancedBufferGeometry();
  const q = new THREE.PlaneGeometry(1, 1, 3, 1);
  g.index = q.index;
  g.setAttribute('position', q.getAttribute('position'));
  g.setAttribute('aR', new THREE.InstancedBufferAttribute(randoms(count, 17), 4));
  g.instanceCount = count;
  const m = new THREE.Mesh(g, material({
    blend: 'alpha',
    side: THREE.DoubleSide,
    vertex: /* glsl */ `
attribute vec4 aR; varying vec2 vP; varying float vA; varying vec3 vW;
void main() {
  vec2 box = vec2(84.);
  vec2 wind = normalize(vec2(-.16, -1.)) * (5. + 5. * aR.w);
  vec2 q = aR.xy * box + wind * uTime;
  q = mod(q - cameraPosition.xz, box) - box * .5 + cameraPosition.xz;
  float gust = smoothstep(.42, .75, textureLod(uNoise, q * .009 - uTime * vec2(-.006, -.045), 0.).r);
  float lift = .05 + aR.z * aR.z * (.5 + 1.8 * gust);
  float h = terrainH(q), h2 = terrainH(q + normalize(wind) * 1.2);
  vec3 c = vec3(q.x, h + lift, q.y);
  vec3 f = normalize(vec3(normalize(wind).x, (h2 - h) / 1.2, normalize(wind).y));
  vec3 V = normalize(cameraPosition - c), s = normalize(cross(f, V));
  float d = distance(cameraPosition, c);
  vec2 e = abs(q - cameraPosition.xz) / (box * .5);
  vA = gust * smoothstep(1., .75, max(e.x, e.y)) * smoothstep(1.5, 5., d) * (1. - uDark) * (1. - seaK(c)) * (.35 + .65 * aR.w);
  vW = c + (f * position.x * (1.6 + 3.2 * aR.w) + s * position.y * (.035 + .16 * aR.z * gust)) * step(.004, vA);
  vP = position.xy * 2.;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
    fragment: /* glsl */ `
varying vec2 vP; varying float vA; varying vec3 vW;
void main() {
  float a = (1. - vP.x * vP.x) * (1. - abs(vP.y)) * vA * .34;
  float against = pow(sat(dot(normalize(vW - cameraPosition), uLightDir)), 3.);
  vec3 c = uSandA * (uLightCol * (.55 + .8 * against) + uAmbSky);
  gl_FragColor = vec4(applyFog(c, vW), a);
}`,
  }));
  m.frustumCulled = false;
  m.renderOrder = 38;
  return m;
}

/** Slanting beams under water. They exist only inside it, so the remembered spheres cut them off. */
export function makeRays(count: number) {
  const g = new THREE.InstancedBufferGeometry();
  const q = new THREE.PlaneGeometry(2, 1, 2, 10);
  g.index = q.index;
  g.setAttribute('position', q.getAttribute('position'));
  g.setAttribute('aR', new THREE.InstancedBufferAttribute(randoms(count, 63), 4));
  g.instanceCount = count;
  const m = new THREE.Mesh(g, material({
    blend: 'add',
    side: THREE.DoubleSide,
    vertex: /* glsl */ `
attribute vec4 aR; varying vec2 vP; varying float vA; varying vec3 vW;
void main() {
  vec2 box = vec2(76.);
  vec2 q = mod(aR.xy * box + uTime * (aR.zw - .5) * .6 - cameraPosition.xz, box) - box * .5 + cameraPosition.xz;
  vec3 L = normalize(uLightDir + vec3(0., .9, 0.)), c = vec3(q.x, cameraPosition.y + 5., q.y);
  vec3 s = normalize(cross(L, cameraPosition - c));
  float d = distance(cameraPosition.xz, q);
  vP = vec2(position.x, position.y * 2.);
  vW = c + L * position.y * 54. + s * position.x * (.7 + 2.8 * aR.z);
  vA = (.5 + .5 * sin(uTime * (.25 + .35 * aR.w) + aR.z * 40.) * sin(uTime * .17 + aR.w * 30.)) * smoothstep(4., 14., d) * smoothstep(38., 24., d);
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
    fragment: /* glsl */ `
varying vec2 vP; varying float vA; varying vec3 vW;
void main() {
  float e = 1. - vP.x * vP.x;
  float a = e * e * (1. - vP.y * vP.y) * vA * seaK(vW) * smoothstep(-.5, 5., vW.y - terrainH(vW.xz));
  if (a < .003) discard;
  gl_FragColor = vec4((uSeaLit * .6 + uLightCol * .4) * a * .13 * (1. - .6 * uDark), 1.);
}`,
  }));
  m.frustumCulled = false;
  m.renderOrder = 17;
  return m;
}

const enum K { Sand = 0, Bubble = 1, Spark = 2, Drop = 3 }

/** Vertical pull on each kind. */
const PULL = [-2.4, 3.4, 0.2, -9.8];

/** Short-lived puffs, bubbles, sparks and flying water, simulated on the CPU. */
export class Spray {
  static readonly Sand = K.Sand;
  static readonly Bubble = K.Bubble;
  static readonly Spark = K.Spark;
  static readonly Drop = K.Drop;
  readonly points: THREE.Points;
  private n = 700;
  private pos = new Float32Array(this.n * 3);
  private vel = new Float32Array(this.n * 3);
  /** size, remaining life 0..1, kind, seed */
  private s = new Float32Array(this.n * 4);
  private rate = new Float32Array(this.n);
  private head = 0;
  private live = 0;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aS', new THREE.BufferAttribute(this.s, 4).setUsage(THREE.DynamicDrawUsage));
    const mat = material({
      blend: 'alpha',
      uniforms: { uPx: PX },
      vertex: /* glsl */ `
attribute vec4 aS; uniform float uPx; varying vec4 vS; varying vec3 vW;
void main() {
  vS = aS; vW = position;
  float d = max(distance(cameraPosition, position), .4);
  float grow = aS.z < .5 ? 1. + 2.6 * (1. - aS.y) : 1.;
  gl_PointSize = aS.y > 0. ? min(aS.x * grow * uPx / d, 260.) : 0.;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.);
}`,
      fragment: /* glsl */ `
varying vec4 vS; varying vec3 vW;
void main() {
  vec2 p = gl_PointCoord - .5;
  float d = length(p) * 2.;
  if (d > 1.) discard;
  float life = vS.y;
  if (vS.z < .5) {
    float n = texture2D(uNoise, p * .5 + vS.w).r;
    vec3 V = vW - cameraPosition;
    float a = smoothstep(1., .2, d + (n - .5) * .7) * smoothstep(1., .6, d) * life * smoothstep(1., .85, life) * smoothstep(.8, 3., length(V)) * mix(.14, .42, smoothstep(.12, .36, vS.x));
    if (a < .003) discard;
    float against = pow(sat(dot(normalize(V), uLightDir)), 2.);
    float lit = castShadow(vW, vec3(0., 1., 0.)) * terrainShadow(surfAt(vW.xz).z, 0.) * (1. - uDark);
    vec3 c = uSandA * (uLightCol * (.75 + .9 * against) * lit + uAmbSky + pointLights(vW, vec3(0., 1., 0.)));
    gl_FragColor = vec4(applyFog(c, vW) * a, a);
  } else if (vS.z < 1.5) {
    float ring = smoothstep(.55, .92, d) * smoothstep(1., .94, d) + smoothstep(.3, .0, length(p * 2. - vec2(-.35, -.35))) * .8;
    gl_FragColor = vec4(vec3(.75, .97, 1.) * ring * life * .8, 0.);
  } else if (vS.z > 2.5) {
    float a = smoothstep(1., .15, d) * smoothstep(0., .4, life);
    vec3 c = (uLightCol * .5 + uAmbSky * .9 + .12) * a;
    gl_FragColor = vec4(applyFog(c, vW), a * .55) * step(.004, a);
  } else {
    float a = pow(1. - d, 2.2) * life;
    vec3 c = mix(vec3(.45, .9, 1.), vec3(1., .78, .5), vS.w);
    gl_FragColor = vec4(c * a * 2.2, 0.);
  }
}`,
    });
    mat.blending = THREE.CustomBlending;
    mat.blendSrc = THREE.OneFactor;
    mat.blendDst = THREE.OneMinusSrcAlphaFactor;
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 41;
  }

  emit(kind: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, seed = Math.random()) {
    const i = this.head;
    this.head = (i + 1) % this.n;
    this.pos.set([x, y, z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.s.set([size, 1, kind, seed], i * 4);
    this.rate[i] = 1 / life;
    this.live = Math.max(this.live, life);
  }

  burst(kind: number, c: THREE.Vector3, count: number, speed: number, size: number, life: number, up = 0, warm = Math.random()) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * 6.283, h = Math.random() * 2 - 1, r = Math.sqrt(1 - h * h), v = speed * (0.4 + 0.6 * Math.random());
      this.emit(kind, c.x, c.y, c.z, Math.cos(a) * r * v, h * v + up, Math.sin(a) * r * v, size * (0.5 + Math.random()), life * (0.6 + 0.6 * Math.random()), kind === K.Spark ? warm : Math.random());
    }
  }

  update(dt: number, time: number) {
    this.live -= dt;
    this.points.visible = this.live > 0;
    if (!this.points.visible) return;
    for (let i = 0; i < this.n; i++) {
      const k = i * 4, j = i * 3;
      if (this.s[k + 1] <= 0) continue;
      this.s[k + 1] -= dt * this.rate[i];
      const kind = this.s[k + 2];
      const drag = Math.exp(-(kind === K.Sand ? 2.2 : kind === K.Drop ? 0.35 : 1.5) * dt);
      this.vel[j] *= drag;
      this.vel[j + 1] = this.vel[j + 1] * drag + PULL[kind] * dt;
      this.vel[j + 2] *= drag;
      const wob = kind === K.Bubble ? Math.sin(time * 7 + i) * 0.4 : 0;
      this.pos[j] += (this.vel[j] + wob) * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      if (kind === K.Sand) this.pos[j + 1] = Math.max(this.pos[j + 1], groundAt(this.pos[j], this.pos[j + 2]) + 0.05);
    }
    this.points.geometry.getAttribute('position').needsUpdate = true;
    this.points.geometry.getAttribute('aS').needsUpdate = true;
  }
}

/** Small lights left along the way. Touching one restores a pearl. */
export class Lumens {
  readonly points: THREE.Points;
  private at: Float32Array;
  private on: Float32Array;
  private rest: Float32Array;
  constructor(places: [number, number, number][]) {
    this.at = new Float32Array(places.flat());
    this.on = new Float32Array(places.length).fill(1);
    this.rest = new Float32Array(places.length);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.at, 3));
    g.setAttribute('aOn', new THREE.BufferAttribute(this.on, 1).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(g, material({
      blend: 'add',
      uniforms: { uPx: PX },
      vertex: /* glsl */ `
attribute float aOn; uniform float uPx; varying float vA; varying float vT;
void main() {
  vec3 p = position;
  float id = fract(p.x * .37 + p.z * .11);
  p.y += sin(uTime * 1.6 + id * 30.) * .16;
  float d = distance(p, cameraPosition);
  vA = aOn * smoothstep(420., 220., d) * (.8 + .2 * sin(uTime * 3. + id * 20.));
  vT = uTime + id * 9.;
  gl_PointSize = vA > .01 ? clamp(1.5 * uPx / d, 5., 220.) : 0.;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`,
      fragment: /* glsl */ `
varying float vA; varying float vT;
void main() {
  vec2 p = (gl_PointCoord - .5) * 2.;
  float d = length(p);
  float core = smoothstep(.17, .1, d), halo = pow(sat(1. - d), 3.);
  float ring = smoothstep(.035, 0., abs(d - .32 - .05 * sin(vT * 2.))) * .5;
  vec3 c = vec3(1., .93, .78) * core * 2. + vec3(1., .72, .45) * halo * .8 + vec3(.6, .95, 1.) * ring;
  gl_FragColor = vec4(c * vA, 1.);
}`,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 39;
  }
  update(dt: number, p: THREE.Vector3, take: (x: number, y: number, z: number) => void) {
    let dirty = false;
    for (let i = 0; i < this.on.length; i++) {
      if (this.rest[i] > 0) {
        this.rest[i] -= dt;
        if (this.rest[i] <= 0) {
          this.on[i] = 1;
          dirty = true;
        }
        continue;
      }
      const j = i * 3, dx = this.at[j] - p.x, dz = this.at[j + 2] - p.z;
      if (Math.abs(dz) > 3 || Math.abs(dx) > 3) continue;
      const dy = this.at[j + 1] - (p.y + 0.8);
      if (dx * dx + dy * dy + dz * dz < 5.3) {
        this.on[i] = 0;
        this.rest[i] = 24;
        dirty = true;
        take(this.at[j], this.at[j + 1], this.at[j + 2]);
      }
    }
    if (dirty) this.points.geometry.getAttribute('aOn').needsUpdate = true;
  }
}

/** The voice made visible: keeps the few song rings the shaders can draw. */
export class SongRings {
  private next = 0;
  sing(p: THREE.Vector3, reach: number, strength: number, speed: number, warm: number) {
    const i = this.next;
    this.next = (i + 1) % U.uWave.value.length;
    U.uWave.value[i].set(p.x, p.y, p.z, U.uTime.value);
    U.uWaveP.value[i].set(reach, clamp(strength, 0, 3), speed, warm);
  }
}
