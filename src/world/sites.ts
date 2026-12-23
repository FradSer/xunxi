import * as THREE from 'three';
import { damp } from '../math';
import { material } from '../shared';
import { BOWL_S, groundAt } from './height';
import { propMaterial } from './propmat';
import type { LampSite, PropSet, ShellSite } from './props';

const glowBall = (warm: number) => material({
  uniforms: { uK: { value: 1 }, uWarm: { value: warm } },
  vertex: /* glsl */ `
varying vec3 vW, vN;
void main() { vN = normalize(mat3(modelMatrix) * normal); vW = (modelMatrix * vec4(position, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
  fragment: /* glsl */ `
varying vec3 vW, vN; uniform float uK, uWarm;
void main() {
  vec3 V = normalize(cameraPosition - vW), N = normalize(vN);
  float nv = sat(dot(N, V));
  vec3 p = .5 + .5 * cos(6.2831 * (vec3(0., .33, .67) + nv * 1.3 + N.y * .4 + uTime * .05));
  vec3 c = mix(vec3(.75, .95, 1.), vec3(1., .86, .66), uWarm);
  gl_FragColor = vec4(applySea(applyFog(c * (.55 + p * .35) * uK + pow(1. - nv, 3.) * uK * .8, vW), vW), 1.);
}`,
});

const beamMat = () => material({
  blend: 'add', side: THREE.DoubleSide,
  uniforms: { uK: { value: 1 } },
  vertex: /* glsl */ `
varying vec3 vW, vN; varying float vY;
void main() {
  vY = position.y;
  vec3 base = modelMatrix[3].xyz;
  float d = distance(cameraPosition, base);
  float r = max(length(modelMatrix[0].xyz), d * .0024);
  vN = vec3(position.x, 0., position.z);
  vW = base + vec3(position.x * r, position.y * modelMatrix[1][1], position.z * r);
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
  fragment: /* glsl */ `
varying vec3 vW, vN; varying float vY; uniform float uK;
void main() {
  vec3 V = normalize(cameraPosition - vW);
  float rim = pow(abs(dot(normalize(vN), normalize(vec3(V.x, 0., V.z)))), 2.);
  float flow = .7 + .3 * sin(vY * 60. - uTime * 2.2);
  float d = distance(cameraPosition, vW);
  gl_FragColor = vec4(mix(vec3(1., .85, .6), vec3(.6, .95, 1.), vY) * rim * flow * pow(sat(1. - vY), 1.6) * uK * .5 * exp(-d * .0012) * smoothstep(0., 9., d), 1.);
}`,
});

/** A giant clam that keeps one pearl of remembered sea. */
export class BellShell {
  readonly group = new THREE.Group();
  readonly center: THREE.Vector3;
  awake = false;
  private openK = 0;
  private lid = new THREE.Group();
  private pearl: THREE.Mesh;
  private beam: THREE.Mesh;
  private glow = { value: 0.25 };
  private pearlK: THREE.IUniform;
  private beamK: THREE.IUniform;
  private rise = 0;

  constructor(readonly site: ShellSite, geo: THREE.BufferGeometry) {
    const g = this.group, S = 2.9;
    g.position.set(site.x, site.y, -site.s);
    g.rotation.y = site.yaw;
    const mat = propMaterial('SHELL', { dead: 0xb98f86, base: 0xe9cdb8, tip: 0xffd9a8, scale: 0.3, dust: 0.25 });
    mat.uniforms.uGlowS = this.glow;
    const bowl = new THREE.Mesh(geo, mat), cover = new THREE.Mesh(geo, mat), hinge = 0.84 * S;
    bowl.position.y = 1.24;
    this.lid.position.set(0, 1.26, hinge);
    cover.position.z = -hinge;
    cover.rotation.z = Math.PI;
    this.lid.add(cover);
    for (const m of [bowl, cover]) {
      m.scale.setScalar(S);
      m.castShadow = true;
    }
    this.pearl = new THREE.Mesh(new THREE.SphereGeometry(0.44, 28, 20), glowBall(0.6));
    this.pearlK = (this.pearl.material as THREE.ShaderMaterial).uniforms.uK;
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 14, 30, true).translate(0, 0.5, 0), beamMat());
    this.beamK = (this.beam.material as THREE.ShaderMaterial).uniforms.uK;
    this.beam.position.y = 1;
    this.beam.scale.set(0.34, 130, 0.34);
    this.beam.frustumCulled = false;
    this.beam.renderOrder = 37;
    g.add(bowl, this.lid, this.pearl, this.beam);
    this.center = new THREE.Vector3(site.x, site.y + 1.2, -site.s);
  }

  update(dt: number, time: number, near: number) {
    this.openK = damp(this.openK, this.awake ? 1 : 0, 0.9, dt);
    const breath = 0.06 + 0.03 * Math.sin(time * 1.1) + 0.08 * near;
    const o = this.openK;
    this.lid.rotation.x = breath + o * 1.02;
    this.glow.value = 0.28 + 0.2 * near + 0.12 * Math.sin(time * 1.1) + o * 0.9;
    this.rise = damp(this.rise, this.awake ? 1 : 0, 0.7, dt);
    const h = 0.7 + this.rise * 2.5 + Math.sin(time * 1.3) * 0.08;
    this.pearl.position.set(0, h, -0.3);
    this.pearlK.value = 0.7 + 1.1 * o;
    this.beamK.value = this.awake ? Math.max(0, 1.6 * (1 - o * 1.15)) : 0.75 + 0.2 * Math.sin(time * 1.5);
    this.beam.visible = this.beamK.value > 0.02;
  }
  /** already woken when a saved chapter is loaded */
  settle() {
    this.awake = true;
    this.openK = this.rise = 1;
  }
}

/** Flower-like lamps of the trench. Song opens them, and they stay lit. */
export class Lamps {
  readonly mesh: THREE.Mesh;
  readonly lit: Uint8Array;
  readonly heads: THREE.Vector3[];
  private open: Float32Array;
  constructor(readonly sites: LampSite[]) {
    const p: number[] = [], t: number[] = [], idx: number[] = [];
    const sheet = (nu: number, nv: number, k: number, part: number) => {
      const b = p.length / 3;
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) { p.push(i / nu, j / nv, k); t.push(part, k); }
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const a = b + i * (nv + 1) + j, c = a + nv + 1;
        idx.push(a, a + 1, c, a + 1, c + 1, c);
      }
    };
    sheet(12, 8, 0, 0);
    for (let k = 0; k < 8; k++) sheet(9, 4, k / 8, 1);
    sheet(8, 12, 0, 2);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('aT', new THREE.Float32BufferAttribute(t, 2));
    g.setAttribute('aL', new THREE.InstancedBufferAttribute(new Float32Array(sites.flatMap((s) => [s.x, s.y, s.z, s.h])), 4));
    this.open = new Float32Array(sites.length);
    g.setAttribute('aOpen', new THREE.InstancedBufferAttribute(this.open, 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(idx);
    g.instanceCount = sites.length;
    this.lit = new Uint8Array(sites.length);
    this.heads = sites.map((s) => new THREE.Vector3(s.x, s.y + s.h, s.z));
    this.mesh = new THREE.Mesh(g, material({
      side: THREE.DoubleSide,
      vertex: /* glsl */ `
attribute vec2 aT; attribute vec4 aL; attribute float aOpen;
varying vec3 vW, vN; varying vec4 vK;
vec3 stem(float u) {
  float id = aL.x * .7 + aL.z;
  vec2 b = vec2(sin(id), cos(id)) * .5;
  return vec3(b.x * u * u + sin(uTime * .7 + id) * .12 * u * u, u * aL.w, b.y * u * u + cos(uTime * .6 + id) * .12 * u * u);
}
vec3 form(float u, float v) {
  float o = aOpen;
  if (aT.x < .5) {
    float r = mix(.2, .075, sqrt(u)) + .1 * pow(u, 12.);
    return stem(u) + vec3(cos(v * 6.2831) * r, 0., sin(v * 6.2831) * r);
  }
  vec3 h = stem(1.);
  if (aT.x > 1.5) {
    float a = u * 3.14159, b = v * 6.2831, r = .17 + .11 * o + .015 * sin(uTime * 3.);
    return h + vec3(sin(a) * cos(b) * r, .3 + cos(a) * r, sin(a) * sin(b) * r);
  }
  float th = position.z * 6.2831 + .2, w = (v - .5) * sin(pow(u, .75) * 3.0) * mix(.42, .5, o);
  float a = u * 2.85;
  vec2 shut = vec2(sin(a) * .36, .3 - cos(a) * .42);
  float wave = .05 * sin(uTime * 1.6 + th * 2. - u * 3.);
  vec2 wide = vec2(.12 + u * 1.02, .05 + u * .62 - u * u * .62 + wave);
  vec2 q = mix(shut, wide, o);
  vec3 d = vec3(cos(th), 0., sin(th)), s = vec3(-sin(th), 0., cos(th));
  return h + d * q.x + vec3(0., q.y - .06, 0.) + s * w - d * w * w * .5;
}
void main() {
  float u = position.x, v = position.y;
  vec3 p = form(u, v), du = form(min(u + .02, 1.), v) - form(max(u - .02, 0.), v), dv = form(u, v + .02) - form(u, v - .02);
  vN = normalize(cross(dv, du) + vec3(0., 1e-5, 0.));
  vW = aL.xyz + p;
  vK = vec4(aT.x, u, v, aOpen);
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
      fragment: /* glsl */ `
varying vec3 vW, vN; varying vec4 vK;
void main() {
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
  if (dot(N, V) < 0.) N = -N;
  float o = vK.w, fr = pow(1. - sat(dot(N, V)), 2.);
  vec3 light = uLightCol * sat(dot(N, uLightDir)) * (1. - uDark) + mix(uAmbGround, uAmbSky, N.y * .5 + .5) + pointLights(vW, N) * .8;
  vec3 c;
  float idle = .5 + .5 * sin(uTime * 1.2 + vW.x);
  if (vK.x < .5) c = vec3(.1, .2, .28) * light + vec3(.1, .5, .6) * pow(sat(vK.y), 5.) * (.15 + .7 * o);
  else if (vK.x < 1.5) {
    float vein = smoothstep(.2, .0, abs(vK.z - .5)) + .5 * smoothstep(.1, .0, abs(fract(vK.y * 7. - abs(vK.z - .5) * 5.) - .5));
    vec3 tint = mix(vec3(1., .42, .3), vec3(1., .8, .45), vK.y);
    c = mix(vec3(.12, .2, .32), tint * .4, o) * light + tint * o * (.35 + .5 * vein * (1. - vK.y) + fr * .5) + vec3(.2, .7, .9) * (1. - o) * (fr * .3 + vein * .1) * (.4 + .6 * idle);
  } else c = mix(vec3(.1, .4, .5) * (.3 + .4 * idle), vec3(2.6, 1.7, .9), o);
  c += waveGlow(vW, 0.);
  gl_FragColor = vec4(applySea(applyFog(c, vW), vW), 1.);
}`,
    }));
    this.mesh.frustumCulled = false;
  }
  light(i: number) { this.lit[i] = 1; }
  level(i: number) { return this.open[i]; }
  update(dt: number) {
    let dirty = false;
    for (let i = 0; i < this.open.length; i++) {
      if (this.open[i] === this.lit[i]) continue;
      this.open[i] = damp(this.open[i], this.lit[i], 1.7, dt);
      if (Math.abs(this.open[i] - this.lit[i]) < 0.003) this.open[i] = this.lit[i];
      dirty = true;
    }
    if (dirty) this.mesh.geometry.getAttribute('aOpen').needsUpdate = true;
  }
}

/** The last drop of the sea, waiting in the deepest place. */
export class Drop {
  readonly mesh: THREE.Mesh;
  readonly pos = new THREE.Vector3(0, groundAt(0, -BOWL_S) + 3.4, -BOWL_S);
  size = 1;
  stir = 0;
  private u = { uStir: { value: 0 } };
  constructor() {
    this.mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1.7, 20), material({
      blend: 'alpha', depthWrite: true,
      uniforms: this.u,
      vertex: /* glsl */ `
varying vec3 vW, vN; uniform float uStir;
vec3 f(vec3 n) {
  float w = sin(n.x * 3. + uTime * 1.4) * sin(n.y * 3.4 - uTime * 1.1) + sin(n.z * 4. + uTime * 1.7) * .6;
  float w2 = sin(n.y * 13. - uTime * 9.) * uStir * .5;
  return n * (1. + (w + w2) * (.035 + .05 * uStir)) * vec3(1., 1.08, 1.) + vec3(0., pow(max(n.y, 0.), 6.) * .32, 0.);
}
void main() {
  vec3 n = normalize(position), t = normalize(cross(n, vec3(.3, 1., .2))), b = cross(n, t);
  vec3 p = f(n), e = f(normalize(n + t * .03)) - p, g = f(normalize(n + b * .03)) - p;
  vN = normalize(cross(e, g));
  if (dot(vN, n) < 0.) vN = -vN;
  vW = (modelMatrix * vec4(p * 1.7, 1.)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
      fragment: /* glsl */ `
varying vec3 vW, vN; uniform float uStir;
void main() {
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
  float nv = sat(dot(N, V)), fr = pow(1. - nv, 3.);
  vec3 R = refract(-V, N, .72);
  float web = caustics(R.xy * .55 + N.xz * .25) + caustics(R.zy * .4 + 1.);
  vec3 c = mix(uSeaDeep * .8, uSeaLit * .8, sat(R.y * .5 + .6)) + vec3(.6, 1., 1.) * web * .5;
  c += skyGrad(reflect(-V, N)) * fr + vec3(.8, 1., 1.) * fr * 1.2;
  c += vec3(1.) * pow(sat(dot(reflect(-V, N), normalize(uMoonDir + vec3(0., .001, 0.)))), 60.) * 3.;
  c += vec3(.7, 1., 1.) * uStir * 1.4;
  gl_FragColor = vec4(applyFog(c, vW), .86 + .14 * fr);
}`,
    }));
    this.mesh.renderOrder = 18;
  }
  update(dt: number, time: number) {
    this.u.uStir.value = damp(this.u.uStir.value, this.stir, 2.5, dt);
    this.mesh.position.copy(this.pos);
    this.mesh.position.y += Math.sin(time * 0.9) * 0.18;
    this.mesh.scale.setScalar(Math.max(this.size, 0.001));
    this.mesh.visible = this.size > 0.01;
  }
}

export function makeShells(set: PropSet) {
  return set.shells.map((s) => new BellShell(s, set.shellGeo));
}
