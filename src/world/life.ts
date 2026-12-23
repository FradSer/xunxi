import * as THREE from 'three';
import { clamp, curve, damp, dampAngle, lerp, rng, smooth, wrapAngle } from '../math';
import { material } from '../shared';
import { groundAt } from './height';

function sheet(nu: number, nv: number, f: (u: number, v: number) => [number, number, number, number, number], out: { p: number[]; t: number[]; i: number[] }) {
  const base = out.p.length / 3;
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const [x, y, z, a, b] = f(i / nu, j / nv);
      out.p.push(x, y, z);
      out.t.push(a, b);
    }
  }
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = base + i * (nv + 1) + j, c = a + nv + 1;
      out.i.push(a, a + 1, c, a + 1, c + 1, c);
    }
  }
}
function finishGeo(out: { p: number[]; t: number[]; i: number[] }) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out.p, 3));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(out.t, 2));
  g.setIndex(out.i);
  g.computeVertexNormals();
  return g;
}

/** Small fish, unit length, head towards -z. */
function fishGeo() {
  const out = { p: [] as number[], t: [] as number[], i: [] as number[] };
  sheet(9, 8, (u, v) => {
    const a = v * 6.2832, k = Math.sin(Math.pow(u, 0.62) * Math.PI) * (1 - 0.25 * u);
    return [Math.cos(a) * 0.055 * k, Math.sin(a) * 0.125 * k + 0.01, u * 0.8 - 0.5, u, 0];
  }, out);
  sheet(3, 4, (u, v) => {
    const s = (v - 0.5) * 2;
    return [0, s * (0.02 + 0.17 * u), 0.26 + 0.24 * u * (0.55 + 0.45 * Math.abs(s)), 0.85 + u * 0.15, 1];
  }, out);
  sheet(2, 3, (u, v) => [0, 0.1 + 0.07 * u * Math.sin(v * 3.1), -0.16 + v * 0.3 + u * 0.07, 0.5, 1], out);
  return finishGeo(out);
}

/** A school steered as one body; each fish finds its own place on the GPU. */
export class School {
  readonly mesh: THREE.Mesh;
  readonly center = new THREE.Vector3();
  readonly heading = new THREE.Vector3(0, 0, -1);
  /** 0 = circling, 1 = streaming along the heading */
  stream = 0;
  show = 0;
  target = 0;
  radius: number;
  private u;
  private static geo: THREE.BufferGeometry | null = null;

  constructor(readonly count: number, radius: number, size: number, warm: number) {
    this.radius = radius;
    const base = (School.geo ??= fishGeo());
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index;
    for (const k of ['position', 'normal', 'aT']) g.setAttribute(k, base.getAttribute(k));
    const r = rng(count * 7 + Math.round(size * 100));
    g.setAttribute('aR', new THREE.InstancedBufferAttribute(Float32Array.from({ length: count * 4 }, () => r()), 4));
    g.instanceCount = count;
    this.u = {
      uC: { value: new THREE.Vector4() }, uH: { value: this.heading }, uS: { value: new THREE.Vector4(0, 0, size, warm) },
    };
    this.mesh = new THREE.Mesh(g, material({
      side: THREE.DoubleSide,
      uniforms: this.u,
      vertex: /* glsl */ `
attribute vec4 aR; attribute vec2 aT;
uniform vec4 uC, uS; uniform vec3 uH;
varying vec3 vW, vN; varying vec2 vT; varying float vR, vL;
vec3 place(float t) {
  float R = uC.w;
  float dir = 1.;
  float a = aR.x * 6.2831 + t * (.32 + .22 * aR.y) * dir;
  float rad = R * (.42 + .58 * sqrt(aR.z));
  vec3 o = vec3(cos(a) * rad, (aR.w - .5) * R * .8 + sin(t * .6 + aR.x * 20.) * R * .08, sin(a) * rad);
  vec3 f = normalize(uH), r = normalize(cross(f, vec3(0., 1., 0.))), u = cross(r, f);
  float w = t * (.9 + aR.y);
  vec3 s = f * ((aR.x - .5) * R * 3.4 + sin(w * .4 + aR.w * 30.) * R * .2)
    + r * ((aR.y - .5) * R * 1.5 + sin(w * .7 + aR.z * 20.) * R * .16)
    + u * ((aR.z - .5) * R * .8 + cos(w * .8 + aR.x * 20.) * R * .12);
  return mix(o, s, uS.y);
}
void main() {
  float t = uTime;
  vec3 a = place(t), b = place(t + .06);
  vec3 f = normalize((b - a) + uH * uS.y * .9 * length(b - a) + uH * uS.y * .35);
  vec3 r = normalize(cross(f, vec3(0., 1., 0.))), u = cross(r, f);
  vec3 p = position;
  float beat = t * (9. + aR.y * 5.) + aR.x * 30.;
  p.x += sin(beat - p.z * 5.) * .085 * sat(p.z + .45);
  // None grows large enough on screen to hide the way.
  float sz = uS.z * (.65 + .7 * aR.w) * smoothstep(aR.x * .7, aR.x * .7 + .3, uS.x) * smoothstep(1.2, 5.5, distance(cameraPosition, uC.xyz + a));
  vW = uC.xyz + a + (r * p.x + u * p.y - f * p.z) * sz;
  vN = normalize(r * normal.x + u * normal.y - f * normal.z);
  vT = aT; vR = aR.y; vL = position.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
      fragment: /* glsl */ `
varying vec3 vW, vN; varying vec2 vT; varying float vR, vL; uniform vec4 uS;
void main() {
  vec3 V = normalize(cameraPosition - vW), N = normalize(vN);
  float fr = pow(1. - sat(abs(dot(N, V))), 2.);
  float back = smoothstep(-.03, .07, vL) * (1. - vT.y);
  vec3 cool = mix(mix(vec3(.3, .85, 1.), vec3(.7, 1., .92), vR), vec3(.03, .16, .34), back);
  vec3 warm = mix(mix(vec3(1., .52, .3), vec3(1., .84, .42), vR), vec3(.42, .1, .16), back);
  vec3 base = mix(cool, warm, uS.w);
  float flash = pow(sat(dot(N, normalize(uLightDir + V))), 18.);
  vec3 c = base * (uAmbSky * .6 + uLightCol * .2 * sat(dot(N, uLightDir) * .5 + .5) * (1. - uDark)) + base * (.14 + .3 * fr + .2 * vT.y);
  c += uLightCol * flash * .6 * (1. - uDark);
  c += mix(vec3(.5, 1., 1.), vec3(1., .85, .5), uS.w) * smoothstep(.014, .004, abs(vL - .018)) * (1. - vT.y) * .7;
  gl_FragColor = vec4(applySea(applyFog(c, vW), vW), 1.);
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  update(dt: number) {
    this.show = damp(this.show, this.target, 1.1, dt);
    if (Math.abs(this.show - this.target) < 0.01) this.show = this.target;
    this.mesh.visible = this.show > 0.01;
    this.u.uC.value.set(this.center.x, this.center.y, this.center.z, this.radius);
    this.u.uS.value.x = this.show;
    this.u.uS.value.y = this.stream;
  }
}

/** Whale of unit length, head towards -z. aT = (spine position, part). */
function whaleGeo() {
  const out = { p: [] as number[], t: [] as number[], i: [] as number[] };
  const W = curve([[0, 0.012], [0.04, 0.05], [0.14, 0.088], [0.32, 0.104], [0.5, 0.09], [0.7, 0.05], [0.86, 0.021], [1, 0.01]]);
  const top = curve([[0, 0.012], [0.05, 0.035], [0.16, 0.06], [0.34, 0.085], [0.5, 0.082], [0.66, 0.062], [0.7, 0.07], [0.74, 0.05], [0.88, 0.022], [1, 0.012]]);
  const bot = curve([[0, 0.014], [0.05, 0.05], [0.16, 0.088], [0.32, 0.1], [0.5, 0.078], [0.7, 0.045], [0.88, 0.02], [1, 0.011]]);
  const mid = curve([[0, 0.004], [0.2, -0.004], [0.5, 0], [1, 0.012]]);
  sheet(56, 32, (u, v) => {
    const a = v * 6.2832 - Math.PI / 2, s = Math.sin(a), c = Math.cos(a);
    return [Math.sign(c) * Math.pow(Math.abs(c), 0.92) * W(u), mid(u) + (s > 0 ? top(u) : bot(u)) * s, u * 0.88 - 0.44, u, 0];
  }, out);
  for (const k of [-1, 1]) {
    // Long flippers and broad flukes.
    sheet(14, 6, (u, v) => {
      const chord = 0.052 * Math.pow(Math.sin(Math.min(1, 0.16 + u * 0.86) * Math.PI), 0.55) * (1 - 0.35 * u), e = v - 0.42;
      const knob = v < 0.1 ? 0.003 * Math.sin(u * 40) : 0;
      return [k * (0.082 + u * 0.27), -0.045 - u * 0.05 - u * u * 0.03 + 0.006 * Math.sin(v * 3.14) * (1 - u), -0.17 + u * u * 0.12 + e * chord * 2 + knob, 0.3 + u * 0.01, 1 + u * 0.9];
    }, out);
    sheet(20, 6, (u, v) => {
      // Broad at the root and swept back to a fine point, with a notch where the two lobes meet.
      const lead = 0.37 + 0.03 * u + 0.108 * Math.pow(u, 1.9), trail = 0.432 + 0.016 * smooth(0, 0.16, u) + 0.06 * Math.pow(u, 2.6);
      const thick = 0.008 * Math.sin(v * Math.PI) * (1 - u);
      const z = lerp(lead, trail, v);
      return [k * u * 0.168, 0.012 + thick - 0.016 * u * u, z, 0.5 + z / 0.88 + 0.07 * u * u, 0.5];
    }, out);
  }
  return finishGeo(out);
}

/** The young whale of light that follows the traveler and grows with every memory woken. */
export class Whale {
  readonly mesh: THREE.Mesh;
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3(0, 0, -1);
  size = 1.6;
  /** 0 = unseen, 1 = present */
  show = 0;
  glow = 0;
  private yaw = 0;
  private pitch = 0;
  private roll = 0;
  private phase = 0;
  private shownSize = 1.6;
  private turn = 0;
  private lift = 0;
  private d = new THREE.Vector3();
  private u = { uW: { value: new THREE.Vector4() }, uX: { value: new THREE.Vector4() } };
  private static geo: THREE.BufferGeometry | null = null;

  constructor() {
    this.mesh = new THREE.Mesh((Whale.geo ??= whaleGeo()), material({
      blend: 'alpha',
      depthWrite: true,
      side: THREE.DoubleSide,
      uniforms: this.u,
      vertex: /* glsl */ `
attribute vec2 aT;
uniform vec4 uW; // phase, turn, lift, size
varying vec3 vW, vN, vO; varying vec2 vT;
vec3 bend(vec3 p) {
  float t = aT.x;
  float amp = .012 + .085 * t * t;
  float c = uW.x - t * 2.5;
  p.y += sin(c) * amp + uW.z * (t - .32) * (t - .32) * .5;
  p.x += uW.y * (t - .28) * (t - .28) * .55;
  if (aT.y >= 1.) {
    float s = aT.y - 1.;
    p.y += sin(uW.x * .5 + .6) * s * s * .13 + s * .02;
  }
  return p;
}
void main() {
  vO = position; vT = aT;
  vec3 p = bend(position);
  vec3 q = bend(position + normal * .004);
  vN = normalize(mat3(modelMatrix) * (q - p));
  vW = (modelMatrix * vec4(p, 1.)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
      fragment: /* glsl */ `
uniform vec4 uW, uX; // uX: show, glow, -, -
varying vec3 vW, vN, vO; varying vec2 vT;
void main() {
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
  if (dot(N, V) < 0.) N = -N;
  float fr = pow(1. - sat(dot(N, V)), 2.2);
  float under = smoothstep(.015, -.055, vO.y) * step(vT.y, .4) * smoothstep(.72, .5, vT.x);
  vec4 n = texture2D(uNoise, vO.zy * 2.2 + vO.x), m = texture2D(uNoise, vO.zx * 5. + .3);
  // A body made of the night the sea used to mirror.
  vec3 deep = mix(vec3(.018, .06, .17), vec3(.05, .2, .38), n.r);
  vec3 pale = vec3(.38, .7, .84);
  vec3 c = mix(deep, pale * .55, under * .75);
  float groove = smoothstep(.72, .98, sin(atan(vO.x, -vO.y) * 26.)) * under * smoothstep(.02, .1, vT.x) * smoothstep(.56, .42, vT.x);
  float px = max(uW.w, 1.);
  vec3 cell = vO * 34.;
  vec3 id = floor(cell), f = fract(cell) - .5;
  vec3 h = fract(sin(vec3(dot(id, vec3(127.1, 311.7, 74.7)), dot(id, vec3(269.5, 183.3, 246.1)), dot(id, vec3(113.5, 271.9, 124.6)))) * 43758.5453);
  float star = step(.62, h.x) * smoothstep(.2, .02, length(f - (h - .5) * .5)) * (.5 + .5 * sin(uTime * (1. + h.y * 2.) + h.z * 30.));
  c += vec3(.75, .95, 1.) * star * 1.5 * (1. - under * .8);
  c += vec3(.3, .75, .95) * smoothstep(.55, .85, n.g * .6 + m.r * .5) * .22;
  c += vec3(.5, .86, 1.) * (fr * .85 + groove * .42);
  c += vec3(.5, .85, 1.) * uX.y * (.25 + .8 * fr);
  c += uLightCol * (1. - uDark) * sat(dot(N, uLightDir)) * vec3(.12, .16, .2);
  // Eye
  vec2 e = (vO.zy - vec2(-.295, -.012)) * vec2(1., 1.25);
  float eye = smoothstep(.0085, .0065, length(e)) * step(vT.y, .4);
  c = mix(c, vec3(.01, .015, .03), eye);
  c += eye * smoothstep(.003, .0015, length(e - vec2(-.002, .003))) * 1.6;
  float a = (.84 + .16 * fr + star * .3) * uX.x;
  float melt = smoothstep(0., .25, uX.x * 1.25 - n.r);
  gl_FragColor = vec4(applySea(applyFog(c, vW), vW), sat(a * melt));
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 15;
    this.mesh.visible = false;
  }

  place(p: THREE.Vector3, yaw: number) {
    this.pos.copy(p);
    this.yaw = yaw;
    this.pitch = this.roll = 0;
    this.vel.set(-Math.sin(yaw), 0, -Math.cos(yaw));
  }

  /** Swims towards a point with an inertia that grows with the body. */
  swimTo(dt: number, target: THREE.Vector3, speed: number, agility: number, clear = true) {
    const d = this.d.subVectors(target, this.pos), dist = d.length();
    const wantYaw = dist > 0.2 ? Math.atan2(-d.x, -d.z) : this.yaw;
    const wantPitch = clamp(Math.atan2(d.y, Math.hypot(d.x, d.z) + 0.5), -1.1, 1.1);
    const dy = wrapAngle(wantYaw - this.yaw);
    const rate = clamp(dy * 2.2, -agility, agility);
    this.turn = damp(this.turn, rate, 3, dt);
    this.yaw += this.turn * dt;
    const dp = clamp((wantPitch - this.pitch) * 2, -agility, agility);
    this.lift = damp(this.lift, dp, 3, dt);
    this.pitch += this.lift * dt;
    this.roll = damp(this.roll, clamp(this.turn * 0.55, -0.7, 0.7), 2, dt);
    const go = speed * clamp(dist / 3, 0.18, 1) * (0.55 + 0.45 * Math.cos(clamp(dy, -1.5, 1.5)));
    const sp = damp(this.vel.length(), go, 1.6, dt);
    const cp = Math.cos(this.pitch);
    this.vel.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp).multiplyScalar(sp);
    this.pos.addScaledVector(this.vel, dt);
    if (clear) {
      const g = groundAt(this.pos.x, this.pos.z) + this.shownSize * 0.28 + 0.3;
      if (this.pos.y < g) this.pos.y = damp(this.pos.y, g, 6, dt);
    }
    this.phase += dt * lerp(3.4, 1.1, clamp((this.shownSize - 2) / 40)) * (0.55 + clamp(sp / Math.max(4, this.shownSize)) * 0.9);
  }

  /** Keeps a place beside something that moves, level and unhurried. */
  glide(dt: number, to: THREE.Vector3, rate: number) {
    const from = this.d.copy(this.pos);
    this.pos.lerp(to, 1 - Math.exp(-rate * dt));
    this.vel.subVectors(this.pos, from).divideScalar(Math.max(dt, 1e-4));
    const flat = Math.hypot(this.vel.x, this.vel.z);
    if (flat > 1.5) this.yaw = dampAngle(this.yaw, Math.atan2(-this.vel.x, -this.vel.z), 0.7, dt);
    this.pitch = damp(this.pitch, Math.atan2(this.vel.y, Math.max(flat, 9)), 1.5, dt);
    this.roll = damp(this.roll, 0, 1, dt);
    this.turn = damp(this.turn, 0, 2, dt);
    this.lift = damp(this.lift, 0, 2, dt);
    this.phase += dt * 1.1;
  }

  /** Directly sets the attitude, for the scripted leap. */
  pose(yaw: number, pitch: number, roll: number, dt: number) {
    this.yaw = yaw;
    this.pitch = pitch;
    this.roll = roll;
    this.turn = this.lift = 0;
    this.phase += dt * 1.6;
  }

  update(dt: number) {
    this.shownSize = damp(this.shownSize, this.size, 0.9, dt);
    this.glow = damp(this.glow, 0, 1.1, dt);
    const m = this.mesh;
    m.visible = this.show > 0.004;
    m.position.copy(this.pos);
    m.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');
    m.scale.setScalar(this.shownSize);
    this.u.uW.value.set(this.phase, clamp(-this.turn * 0.8, -1, 1), clamp(this.lift * 0.7, -1, 1), this.shownSize);
    this.u.uX.value.set(this.show, this.glow, 0, 0);
  }
  get length() { return this.shownSize; }
}

/** Drifting jellies, each a slow pulse of light. */
export class Jellies {
  readonly mesh: THREE.Mesh;
  private u = { uShow: { value: 0 } };
  show = 1;

  constructor(places: [number, number, number, number][]) {
    const out = { p: [] as number[], t: [] as number[], i: [] as number[] };
    sheet(10, 22, (u, v) => [u, v * 6.2832, 0, u, 0], out);
    for (let k = 0; k < 7; k++) sheet(10, 1, (u, v) => [u, (k / 7) * 6.2832, v - 0.5, u, 1], out);
    const base = finishGeo(out);
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index;
    g.setAttribute('position', base.getAttribute('position'));
    g.setAttribute('aT', base.getAttribute('aT'));
    g.setAttribute('aP', new THREE.InstancedBufferAttribute(new Float32Array(places.flat()), 4));
    g.instanceCount = places.length;
    this.mesh = new THREE.Mesh(g, material({
      blend: 'add',
      side: THREE.DoubleSide,
      uniforms: this.u,
      vertex: /* glsl */ `
attribute vec4 aP; attribute vec2 aT; uniform float uShow;
varying vec3 vW, vN; varying vec3 vT;
void main() {
  float id = fract(aP.x * .137 + aP.z * .071);
  float t = uTime * (.8 + id * .5) + id * 40.;
  float beat = pow(.5 + .5 * sin(t), 2.);
  float u = position.x, th = position.y, S = aP.w * uShow;
  vec3 p; vec3 n;
  if (aT.y < .5) {
    float a = u * 1.62, R = 1. - .24 * beat;
    p = vec3(cos(th) * sin(a) * R, cos(a) * (.74 + .24 * beat), sin(th) * sin(a) * R);
    p.y -= smoothstep(.8, 1., u) * .06 * (1. + cos(th * 8.));
    n = normalize(p + vec3(0., .1, 0.));
  } else {
    float w = position.z * .07 * (1. - u * .8);
    float r = .62 * (1. - .24 * beat) * (1. - .45 * u);
    p = vec3(cos(th) * r - sin(th) * w, .1 - u * 3.2, sin(th) * r + cos(th) * w);
    p.x += sin(t * .8 - u * 5. + th) * .22 * u;
    p.z += cos(t * .7 - u * 4. + th * 2.) * .22 * u;
    n = vec3(cos(th), 0., sin(th));
  }
  vec3 c = aP.xyz + vec3(sin(t * .21 + id * 9.) * 3., sin(t * .33) * 1.6 + .5 * beat, cos(t * .18 + id * 5.) * 3.);
  vW = c + p * S;
  vN = n; vT = vec3(aT, id);
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
      fragment: /* glsl */ `
varying vec3 vW, vN, vT; uniform float uShow;
void main() {
  vec3 V = normalize(cameraPosition - vW);
  float fr = pow(1. - sat(abs(dot(normalize(vN), V))), 2.);
  vec3 tint = mix(vec3(.3, .8, 1.), vec3(1., .5, .75), smoothstep(.45, .95, vT.z));
  float k = vT.y < .5 ? .1 + .75 * fr + smoothstep(.88, 1., vT.x) * .5 + .3 * smoothstep(.35, 0., vT.x) : .28 * (1. - vT.x);
  float d = distance(cameraPosition, vW);
  gl_FragColor = vec4(tint * k * .8 * exp(-d * .006) * uShow, 1.);
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 16;
  }
  update(dt: number) {
    this.u.uShow.value = damp(this.u.uShow.value, this.show, 1.5, dt);
    this.mesh.visible = this.u.uShow.value > 0.01;
  }
}
