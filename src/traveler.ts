import * as THREE from 'three';
import { stanceShare } from './gait';
import { Legs } from './legs';
import { clamp, damp, lerp, smooth, wrapAngle } from './math';
import { WALK, type Player } from './player';
import { U, material } from './shared';
import { groundAt } from './world/height';

const TAU = Math.PI * 2;
const MAX_PEARLS = 8;

/** Grid of (u, angle) pairs; the vertex shader turns it into cloth or jelly. */
function polarGrid(nu: number, nt: number) {
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nt; j++) pos.push(i / nu, (j / nt) * TAU, 0);
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nt; j++) {
      const a = i * (nt + 1) + j, b = a + nt + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

const LIT = /* glsl */ `
varying vec3 vW; varying vec3 vN; varying vec2 vU;
vec3 litSoft(vec3 alb, vec3 N) {
  vec3 V = normalize(cameraPosition - vW);
  float sh = terrainShadow(surfAt(vW.xz).z, vW.y - terrainH(vW.xz)) * (1. - uDark);
  sh *= mix(.3, 1., castShadow(vW + uLightDir * .2, N));
  float ndl = dot(N, uLightDir);
  vec3 c = alb * (uLightCol * sat(ndl * .75 + .25) * sh + mix(uAmbGround, uAmbSky, N.y * .5 + .5) * 1.25 + pointLights(vW, N));
  float rim = pow(1. - sat(abs(dot(N, V))), 3.);
  return c + (uLightCol * sh * sat(dot(-V, uLightDir) * .6 + .55) + uAmbSky * .7) * rim * .6;
}
vec3 finish(vec3 c) { return applySea(applyFog(c, vW), vW); }
`;

const BELL = /* glsl */ `
uniform float uOpen, uPulse;
uniform vec3 uLag;
varying vec3 vW; varying vec3 vN; varying vec2 vU;
vec3 bell(float u, float th) {
  float R = mix(.41, .78, uOpen) * (1. - .34 * uPulse), H = mix(.37, .27, uOpen) * (1. + .4 * uPulse);
  float a = u * mix(1.86, 1.52, uOpen);
  float r = sin(a) * R, y = cos(a) * H, w = smoothstep(.7, 1., u);
  r *= 1. + .035 * sin(uTime * 2.3 - u * 4.) * u;
  r += w * .02 * cos(th * 8.);
  y -= w * (.02 * (1. + cos(th * 8.)) + .022 * sin(uTime * 1.9 + th * 2.));
  return vec3(cos(th) * r, y, sin(th) * r) - uLag * u * u * .5;
}`;

const CLOTH = /* glsl */ `
uniform vec3 uLag;
uniform float uWind, uShort;
uniform vec4 uLeg[2];
varying vec3 vW; varying vec3 vN; varying vec2 vU;
/** Front of a leg at height y; below a bent knee the robe hangs straight down. */
float legFront(vec4 l, float y) {
  float z = y > l.x ? mix(0., l.y, sat((.56 - y) / max(.56 - l.x, .03))) : mix(l.y, min(l.y, l.w), sat((l.x - y) / max(l.x - l.z, .03)));
  return z - .065;
}
vec3 cloth(float v, float th) {
  float r, y;
  if (uShort > .5) {
    r = mix(.072, .235, pow(v, .62)) + .014 * v * cos(th * 6. + .6);
    y = 1.055 - .33 * v - .025 * v * cos(th * 6. + .6);
  } else {
    r = mix(.066, .15, smoothstep(0., .22, v)) + .135 * smoothstep(.3, 1., v) + .02 * v * v * cos(th * 7.);
    y = 1.03 - .66 * v;
  }
  float w = v * v;
  float f = sin(th * 3. + uTime * (4. + uWind * 5.) - v * 5.) * w * (.01 + .035 * uWind);
  r += f;
  vec3 p = vec3(cos(th) * r, y, sin(th) * r);
  // The wind of the run presses the front of the robe against the legs and lifts only the back.
  float front = uShort > .5 ? 0. : smoothstep(.1, -.5, sin(th));
  p -= uLag * w * (uShort > .5 ? .32 : .62) * (1. - .9 * front);
  p.y += f * .5 + length(uLag.xz) * w * .1 * (1. - front);
  if (front > 0.) {
    for (int i = 0; i < 2; i++) {
      float x = (p.x + (i == 0 ? .075 : -.075)) / .15;
      p.z = mix(p.z, min(p.z, legFront(uLeg[i], p.y - .07)), front * exp(-x * x));
    }
  }
  return p;
}`;

const surfaceMain = (fn: string) => /* glsl */ `
void main() {
  float u = position.x, t = position.y;
  vU = vec2(u, t);
  vec3 p = ${fn}(u, t);
  float e = .012, u0 = max(u - e, .002);
  vec3 du = ${fn}(u0 + e * 2., t) - ${fn}(u0, t), dt = ${fn}(max(u, .03), t + e * 4.) - ${fn}(max(u, .03), t - e * 4.);
  vN = normalize(mat3(modelMatrix) * cross(dt, du));
  vW = (modelMatrix * vec4(p, 1.)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`;

/** A chain of points that floats as if the water had never left. */
class Ribbon {
  readonly p: Float32Array;
  private q: Float32Array;
  constructor(readonly n: number, readonly seg: number, readonly width: number, readonly angle: number, readonly broad: number) {
    this.p = new Float32Array(n * 3);
    this.q = new Float32Array(n * 3);
  }
  reset(x: number, y: number, z: number) {
    for (let i = 0; i < this.n; i++) {
      this.p.set([x, y - i * this.seg * 0.6, z + i * this.seg * 0.7], i * 3);
      this.q.set(this.p.subarray(i * 3, i * 3 + 3), i * 3);
    }
  }
  update(dt: number, rx: number, ry: number, rz: number, t: number, wind: THREE.Vector3, buoy: number, cx: number, cz: number, cy: number) {
    const { p, q, n, seg } = this;
    if ((p[0] - rx) ** 2 + (p[1] - ry) ** 2 + (p[2] - rz) ** 2 > 16) this.reset(rx, ry, rz);
    const dt2 = dt * dt, keep = Math.exp(-2.6 * dt);
    for (let i = 1; i < n; i++) {
      const k = i * 3, a = i * 0.5 + this.angle * 3;
      const ax = wind.x * 5 + Math.sin(t * 1.3 + a) * 2.4;
      const ay = buoy + Math.sin(t * 1.7 + a * 1.3) * 1.5;
      const az = wind.z * 5 + Math.cos(t * 1.1 + a * 0.9) * 2.4;
      for (const [o, acc] of [[0, ax], [1, ay], [2, az]] as const) {
        const v = p[k + o] - q[k + o];
        q[k + o] = p[k + o];
        p[k + o] += v * keep + acc * dt2;
      }
    }
    p[0] = rx; p[1] = ry; p[2] = rz;
    for (let it = 0; it < 5; it++) {
      for (let i = 1; i < n; i++) {
        const k = i * 3, j = k - 3;
        const dx = p[k] - p[j], dy = p[k + 1] - p[j + 1], dz = p[k + 2] - p[j + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-5;
        const c = (d - seg) / d, m = i === 1 ? 1 : 0.5;
        p[k] -= dx * c * m; p[k + 1] -= dy * c * m; p[k + 2] -= dz * c * m;
        if (i > 1) { p[j] += dx * c * 0.5; p[j + 1] += dy * c * 0.5; p[j + 2] += dz * c * 0.5; }
      }
    }
    for (let i = 1; i < n; i++) {
      const k = i * 3;
      // Keep clear of the body and the ground.
      const dx = p[k] - cx, dz = p[k + 2] - cz, d = Math.hypot(dx, dz), R = 0.2 + 0.05 * this.broad;
      if (d < R && p[k + 1] < cy + 1 && p[k + 1] > cy) {
        p[k] = cx + (dx / (d || 1)) * R;
        p[k + 2] = cz + (dz / (d || 1)) * R;
      }
      const g = groundAt(p[k], p[k + 2]) + 0.05;
      if (p[k + 1] < g) {
        p[k + 1] = g;
        q[k] = lerp(q[k], p[k], 0.35);
        q[k + 2] = lerp(q[k + 2], p[k + 2], 0.35);
      }
    }
  }
}

export class Traveler {
  readonly root = new THREE.Group();
  readonly ribbons: THREE.Mesh;
  /** world position of the bell, where the light comes from */
  readonly light = new THREE.Vector3();
  /** 0..1 while singing */
  singing = 0;
  sit = 0;
  private tilt = new THREE.Group();
  private hips = new THREE.Group();
  private head = new THREE.Group();
  private bellG = new THREE.Group();
  private legs: Legs;
  private arms: THREE.Group[] = [];
  private chains: Ribbon[] = [];
  private uOpen = { value: 0 };
  private uPulse = { value: 0 };
  private uLagBell = { value: new THREE.Vector3() };
  private uLagCloth = { value: new THREE.Vector3() };
  private uWind = { value: 0 };
  private uGlowB = { value: 0.3 };
  private uPearls = { value: 3 };
  private uMax = { value: 3 };
  private walk = 0;
  private crouch = 0;
  private lastPos = new THREE.Vector3();
  private smoothVel = new THREE.Vector3();
  private lastYaw = 0;
  private turnRate = 0;
  private v = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private ribbonPos: THREE.BufferAttribute;
  private wind = new THREE.Vector3();
  private bent = new Float32Array(18 * 3);

  constructor() {
    const { tilt, hips, head, bellG } = this;
    this.root.add(tilt);
    tilt.add(hips);

    const solid = (hex: number, glow = 0) => material({
      uniforms: { uCol: { value: new THREE.Color(hex) }, uGl: { value: glow } },
      vertex: /* glsl */ `
varying vec3 vW; varying vec3 vN; varying vec2 vU;
void main() { vU = uv; vN = normalize(mat3(modelMatrix) * normal); vW = (modelMatrix * vec4(position, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
      fragment: LIT + /* glsl */ `
uniform vec3 uCol; uniform float uGl;
void main() { gl_FragColor = vec4(finish(litSoft(uCol, normalize(vN)) + uCol * uGl), 1.); }`,
    });
    const dark = solid(0x1b2f4a);
    this.legs = new Legs(hips, dark);

    const cloth = (short: number, frag: string) => {
      const m = new THREE.Mesh(polarGrid(14, 40), material({
        side: THREE.DoubleSide,
        uniforms: { uLag: this.uLagCloth, uWind: this.uWind, uShort: { value: short }, uLeg: { value: this.legs.bones } },
        vertex: CLOTH + surfaceMain('cloth'),
        fragment: LIT + frag,
      }));
      m.frustumCulled = false;
      return m;
    };
    hips.add(cloth(0, /* glsl */ `
void main() {
  vec3 N = normalize(vN) * (gl_FrontFacing ? -1. : 1.);
  float v = vU.x, a = vU.y;
  vec3 alb = mix(vec3(.86, .8, .72), vec3(.42, .68, .7), smoothstep(.35, 1., v));
  float weave = texture2D(uNoise, vec2(a * 1.2, v * 3.)).g;
  alb *= .86 + .22 * weave;
  // A band of small waves above the hem.
  float w = smoothstep(.022, .006, abs(v - .87 - .018 * sin(a * 16.)));
  alb = mix(alb, vec3(.95, .42, .3), w * .9);
  alb = mix(alb, vec3(.95, .42, .3), smoothstep(.965, .98, v));
  if (!gl_FrontFacing) alb *= .55;
  vec3 c = litSoft(alb, N);
  c += vec3(1., .55, .35) * .05 * smoothstep(.4, 0., v);
  gl_FragColor = vec4(finish(c), 1.);
}`));
    hips.add(cloth(1, /* glsl */ `
void main() {
  vec3 N = normalize(vN) * (gl_FrontFacing ? -1. : 1.);
  float v = vU.x, a = vU.y;
  vec3 alb = vec3(.055, .13, .22);
  // Overlapping fish scales, traced in pale gold.
  vec2 g = vec2(a / 6.2831 * 22., v * 6.5);
  g.x += .5 * mod(floor(g.y), 2.);
  vec2 f = fract(g) - vec2(.5, 0.);
  float r = length(f * vec2(1., .95));
  float line = smoothstep(.1, .02, abs(r - .52)) * smoothstep(.08, .25, v);
  alb = mix(alb, vec3(.72, .58, .36), line * .55);
  alb = mix(alb, vec3(.85, .72, .5), smoothstep(.93, .97, v));
  if (!gl_FrontFacing) alb *= .5;
  gl_FragColor = vec4(finish(litSoft(alb, N)), 1.);
}`));

    const skin = solid(0xf1e2d2, 0.06), sleeve = solid(0xd9cfc0), ink = solid(0x141a26);

    const armG = new THREE.CapsuleGeometry(0.026, 0.3, 4, 8).translate(0, -0.17, 0);
    const handG = new THREE.SphereGeometry(0.032, 10, 8).translate(0, -0.36, 0);
    for (const side of [-1, 1]) {
      const arm = new THREE.Group();
      arm.position.set(side * 0.13, 0.95, 0);
      arm.add(new THREE.Mesh(armG, sleeve), new THREE.Mesh(handG, skin));
      hips.add(arm);
      this.arms.push(arm);
    }

    head.position.y = 1.04;
    hips.add(head);
    head.add(new THREE.Mesh(new THREE.SphereGeometry(0.155, 24, 18).scale(1, 0.96, 0.98).translate(0, 0.13, 0), skin));
    const eye = new THREE.SphereGeometry(0.017, 10, 10).scale(1, 1.55, 0.6);
    for (const side of [-1, 1]) {
      const e = new THREE.Mesh(eye, ink);
      e.position.set(side * 0.052, 0.12, -0.146);
      head.add(e);
    }
    bellG.position.y = 0.17;
    head.add(bellG);

    const bellU = { uOpen: this.uOpen, uPulse: this.uPulse, uLag: this.uLagBell, uGlowB: this.uGlowB };
    const bellGeo = polarGrid(26, 72);
    const jelly = (inside: boolean) => {
      const m = new THREE.Mesh(bellGeo, material({
        side: inside ? THREE.FrontSide : THREE.BackSide,
        blend: 'alpha',
        depthWrite: !inside,
        uniforms: bellU,
        vertex: BELL + surfaceMain('bell'),
        fragment: LIT + /* glsl */ `
uniform float uGlowB, uOpen;
void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(cameraPosition - vW);
  if (dot(N, V) < 0.) N = -N;
  float u = vU.x, a = vU.y;
  vec2 p = u * vec2(cos(a), sin(a));
  // Radial canals and the four-leaf mark of a moon jelly.
  float c = abs(fract(a / 6.2831 * 24.) - .5) * 2.;
  float canal = smoothstep(1. - .07 / (u + .15), 1., c) * smoothstep(.34, .7, u);
  vec2 q = abs(p) - .235;
  float leaf = smoothstep(.034, .012, abs(length(q) - .125)) * smoothstep(-.12, -.03, q.x + q.y + .05);
  float rim = smoothstep(.9, .985, u);
  float fr = pow(1. - sat(dot(N, V)), 2.);
  vec3 warm = mix(vec3(1., .66, .42), vec3(1., .36, .3), smoothstep(.1, 1., u));
  vec3 base = mix(warm, vec3(1., .8, .66), fr * .5);
  float sh = terrainShadow(surfAt(vW.xz).z, 1.5) * (1. - uDark);
  float through = pow(sat(dot(-V, uLightDir) * .5 + .5), 2.);
  vec3 col = base * (uLightCol * sh * (.24 + .5 * sat(dot(N, uLightDir)) + .5 * through) + uAmbSky * .8 + pointLights(vW, N) * .4);
  col += base * uGlowB * (.32 + .5 * (1. - u));
  col += vec3(1., .9, .74) * (leaf * (.55 + 1.2 * uGlowB) + rim * (.35 + .5 * uGlowB) + canal * .16);
  col += (uLightCol * sh * .8 + uAmbSky) * fr * .5;
  vec3 H = normalize(uLightDir + V);
  col += uLightCol * sh * pow(sat(dot(N, H)), 90.) * 1.6;
  float alpha = ${inside ? '.42' : '.5'} + fr * .42 + leaf * .3 + rim * .4 + canal * .15;
  gl_FragColor = vec4(finish(col), sat(alpha));
}`,
      }));
      m.frustumCulled = false;
      m.renderOrder = inside ? 21 : 22;
      return m;
    };
    bellG.add(jelly(true), jelly(false));

    // Pearls along the rim are the traveler's strength; no other gauge is shown.
    const pg = new THREE.InstancedBufferGeometry().copy(new THREE.IcosahedronGeometry(0.034, 2) as unknown as THREE.InstancedBufferGeometry);
    pg.instanceCount = MAX_PEARLS;
    pg.setAttribute('aI', new THREE.InstancedBufferAttribute(Float32Array.from({ length: MAX_PEARLS }, (_, i) => i), 1));
    const pearls = new THREE.Mesh(pg, material({
      uniforms: { ...bellU, uPearls: this.uPearls, uMax: this.uMax },
      vertex: BELL + /* glsl */ `
attribute float aI; uniform float uPearls, uMax; varying float vOn;
void main() {
  // Fan out around the back, where the camera is.
  float th = 1.5708 + (aI - (uMax - 1.) * .5) * min(.62, 6.2831 / uMax);
  float show = step(aI + .5, uMax);
  vOn = sat(uPearls - aI);
  vec3 c = bell(.985, th);
  c.xz *= 1.04;
  vN = normalize(mat3(modelMatrix) * normal);
  vW = (modelMatrix * vec4(c + position * show * (.72 + .45 * vOn), 1.)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
      fragment: LIT + /* glsl */ `
varying float vOn;
void main() {
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
  float fr = pow(1. - sat(dot(N, V)), 2.);
  vec3 col = litSoft(vec3(.42, .4, .45), N) * (1. - vOn * .5);
  col += vOn * vOn * mix(vec3(1.9, 1.62, 1.2), vec3(1.5, .8, .6), fr);
  gl_FragColor = vec4(finish(col), 1.);
}`,
    }));
    pearls.frustumCulled = false;
    pearls.renderOrder = 20;
    bellG.add(pearls);

    // Simple hidden shapes cast the shadow for the shader-shaped cloth.
    const ghost = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    const cape = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.26, 0.66, 14).translate(0, 0.7, 0), ghost);
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 8, 0, TAU, 0, Math.PI / 2), ghost);
    for (const m of [cape, this.dome]) m.castShadow = true;
    hips.add(cape);
    bellG.add(this.dome);
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh && (o.material === dark || o.material === skin)) o.castShadow = true;
    });

    for (let i = 0; i < 9; i++) this.chains.push(new Ribbon(14, 0.1 + 0.03 * ((i * 7) % 3), 0.016, (i / 9) * TAU + 0.2, 0));
    // The broad ones part around the middle, so the legs stay in view from behind.
    this.chains.push(new Ribbon(18, 0.115, 0.085, Math.PI / 2 - 1.15, 1), new Ribbon(18, 0.135, 0.095, Math.PI / 2 + 1.1, 1), new Ribbon(18, 0.09, 0.04, Math.PI / 2, 1));
    const total = this.chains.reduce((a, c) => a + c.n * 2, 0);
    const uv: number[] = [], idx: number[] = [];
    let base = 0;
    this.chains.forEach((c, ci) => {
      for (let i = 0; i < c.n; i++) {
        uv.push(i / (c.n - 1), -1, c.broad, ci, i / (c.n - 1), 1, c.broad, ci);
        if (i) idx.push(base - 2, base - 1, base, base - 1, base + 1, base);
        base += 2;
      }
    });
    const rg = new THREE.BufferGeometry();
    this.ribbonPos = new THREE.BufferAttribute(new Float32Array(total * 3), 3).setUsage(THREE.DynamicDrawUsage);
    rg.setAttribute('position', this.ribbonPos);
    rg.setAttribute('aR', new THREE.Float32BufferAttribute(uv, 4));
    rg.setIndex(idx);
    this.ribbons = new THREE.Mesh(rg, material({
      blend: 'alpha', side: THREE.DoubleSide, depthWrite: false,
      uniforms: { uGlowB: this.uGlowB },
      vertex: /* glsl */ `
attribute vec4 aR; varying vec4 vR; varying vec3 vW;
void main() { vR = aR; vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }`,
      fragment: /* glsl */ `
varying vec4 vR; varying vec3 vW; uniform float uGlowB;
void main() {
  float t = vR.x, e = abs(vR.y);
  vec3 V = normalize(cameraPosition - vW);
  float sh = terrainShadow(surfAt(vW.xz).z, 1.) * (1. - uDark);
  vec3 base = mix(vec3(1., .5, .38), mix(vec3(1., .74, .56), vec3(.55, .86, .88), vR.z), smoothstep(0., .9, t));
  float frill = .5 + .5 * sin(t * 46. + vR.y * 5. + vR.w);
  float back = pow(sat(dot(-V, uLightDir) * .5 + .5), 2.);
  vec3 col = base * (uLightCol * sh * (.45 + .6 * back) + uAmbSky + pointLights(vW, vec3(0., 1., 0.)) * .6 + uGlowB * .3);
  col += base * smoothstep(.6, 1., e) * vR.z * .35 * (.5 + frill);
  float a = mix(.75, .42 + .2 * frill, vR.z) * smoothstep(1., .55, t) * mix(1., .55 + .45 * smoothstep(.45, .95, e), vR.z);
  gl_FragColor = vec4(applySea(applyFog(col, vW), vW), a);
}`,
    }));
    this.ribbons.frustumCulled = false;
    this.ribbons.renderOrder = 19;
  }
  private dome: THREE.Mesh;

  reset(p: Player) {
    this.lastPos.copy(p.pos);
    this.smoothVel.set(0, 0, 0);
    this.lastYaw = p.yaw;
    this.legs.reset();
    this.pose(0.016, p, 0);
    for (const c of this.chains) c.reset(p.pos.x, p.pos.y + 1.2, p.pos.z);
  }

  update(dt: number, p: Player, time: number, camera: THREE.Camera) {
    this.pose(dt, p, time);
    this.updateRibbons(dt, p, time, camera);
  }

  private pose(dt: number, p: Player, time: number) {
    const k = (r: number) => 1 - Math.exp(-r * dt);
    this.root.position.copy(p.pos);
    this.root.rotation.y = p.yaw;
    const rate = clamp(wrapAngle(p.yaw - this.lastYaw) / Math.max(dt, 1e-3), -5, 5);
    this.lastYaw = p.yaw;
    this.turnRate = damp(this.turnRate, rate, 7, dt);
    this.smoothVel.lerp(p.vel, k(9));
    const sp = p.speed, run = clamp(sp / WALK), ground = p.mode === 'ground' ? 1 : 0;
    const sl = p.slide * ground, air = (1 - ground) * (1 - p.swim), swimK = p.swim;

    // The body sinks onto the foot that carries it and rises as it pushes off.
    this.walk = damp(this.walk, p.walking ? 1 : 0, 12, dt);
    const walk = this.walk, share = stanceShare(sp), kick = time * 3.4;
    const bob = -Math.cos(TAU * (p.gait - share)) * lerp(0.01, 0.03, run) * walk;
    const breathe = Math.sin(time * 1.7) * 0.008;
    /** 1 when the left foot is in front or carries the body, -1 for the right one. */
    const front = Math.cos(Math.PI * p.gait) * walk, over = Math.cos(Math.PI * (p.gait - share)) * walk;

    const slopePitch = Math.asin(clamp(-(p.normal.x * -Math.sin(p.yaw) + p.normal.z * -Math.cos(p.yaw)), -0.7, 0.7));
    const grade = Math.tan(slopePitch) * ground;
    const swimLean = swimK * (0.12 + 1.05 * clamp(sp / 8) - clamp(p.vel.y / 10, -0.6, 0.5) * clamp(sp / 5));
    const lean = (0.17 * run + 0.45 * Math.max(slopePitch, 0) + 0.2 * Math.min(slopePitch, 0)) * walk - (0.16 - slopePitch * 0.3) * sl + air * (0.1 + 0.42 * p.glide * clamp(sp / 10)) + swimLean;
    this.tilt.rotation.x = damp(this.tilt.rotation.x, -lean, 7, dt);
    this.tilt.rotation.z = damp(this.tilt.rotation.z, clamp(this.turnRate * 0.09, -0.35, 0.35) * (0.3 + run) + over * 0.05 - p.carve * 0.34, 7, dt);
    // Bent knees at a run, and more on a slope, where one foot has to reach further down.
    this.crouch = damp(this.crouch, 0.2 * sl + 0.36 * this.sit + (0.045 * run + 0.2 * Math.abs(grade)) * walk, 12, dt);
    this.hips.position.set(-0.016 * over, bob + breathe - this.crouch, 0);
    this.hips.rotation.y = -0.1 * run * front;
    this.legs.pose(dt, p, this.sit, grade, -this.tilt.rotation.x, (i) => ({
      hip: air * (i ? -0.55 : -0.15) + swimK * Math.sin(kick + i * Math.PI) * 0.35,
      knee: -air * (i ? 0.75 : 0.25) - swimK * 0.3,
    }));
    this.arms.forEach((arm, i) => {
      const s = i ? 1 : -1;
      // Each arm swings with the opposite leg.
      const swing = s * front * lerp(0.25, 0.6, run);
      const up = Math.max(p.glide * air, this.singing * 0.55);
      arm.rotation.x = damp(arm.rotation.x, swing + sl * 0.2 + up * 0.5 - swimK * 0.5 * Math.sin(time * 2.2), 20, dt);
      const out = 0.14 + 0.95 * sl + 1.9 * up + 0.5 * air * (1 - p.glide) + swimK * (0.7 + 0.3 * Math.sin(time * 2.2));
      arm.rotation.z = damp(arm.rotation.z, s * out, 8, dt);
    });
    this.head.rotation.x = damp(this.head.rotation.x, lean * 0.62 + 0.32 * this.singing + 0.14 * this.sit, 8, dt);
    this.head.rotation.y = damp(this.head.rotation.y, clamp(this.turnRate * 0.12, -0.5, 0.5) - this.hips.rotation.y + Math.sin(time * 0.37) * 0.16 * (1 - run) * ground, 5, dt);

    // Jelly and cloth lag behind the motion, measured in the body's own frame.
    this.tilt.getWorldQuaternion(this.q).invert();
    this.v.copy(this.smoothVel).multiplyScalar(0.045).applyQuaternion(this.q).clampLength(0, 0.62);
    this.uLagCloth.value.lerp(this.v, k(9));
    this.v.multiplyScalar(0.34);
    this.v.y *= 0.4;
    this.uLagBell.value.lerp(this.v, k(8));
    const beat = swimK * Math.pow(0.5 + 0.5 * Math.sin(time * 3.1), 3) * 0.55;
    this.uPulse.value = Math.max(p.pulse * p.pulse * (p.pulse > 0.72 ? (1 - p.pulse) / 0.28 : 1) * 1.25, beat);
    const open = Math.max(p.glide * (p.mode === 'air' ? 1 : 0), p.swim * 0.45, this.singing * 0.5, sl * 0.18);
    this.uOpen.value = damp(this.uOpen.value, open, 6, dt);
    this.uWind.value = damp(this.uWind.value, clamp(sp / 16 + p.glide * 0.35 + 0.06), 5, dt);
    this.uGlowB.value = damp(this.uGlowB.value, 0.26 + 0.14 * clamp(p.pearls / p.maxPearls) + 1.15 * this.singing + 0.7 * p.pulse + 0.25 * U.uDark.value, 8, dt);
    this.uPearls.value = p.pearls;
    this.uMax.value = p.maxPearls;
    const o = this.uOpen.value;
    this.dome.scale.set(lerp(0.41, 0.78, o), lerp(0.37, 0.27, o), lerp(0.41, 0.78, o));
    this.root.updateMatrixWorld(true);
    this.light.setFromMatrixPosition(this.bellG.matrixWorld);
  }

  private updateRibbons(dt: number, p: Player, time: number, camera: THREE.Camera) {
    const o = this.uOpen.value, pu = this.uPulse.value;
    const R = lerp(0.41, 0.78, o) * (1 - 0.34 * pu), H = lerp(0.37, 0.27, o) * (1 + 0.4 * pu), A = lerp(1.86, 1.52, o);
    const h = Math.min(dt, 0.033), lag = this.uLagBell.value;
    const inAir = p.mode !== 'ground';
    this.wind.set(-0.1, 0, 0.55).multiplyScalar(p.sea > 0.5 ? 0.1 : 0.55 + 0.25 * Math.sin(time * 0.7));
    const cam = camera.position, arr = this.ribbonPos.array as Float32Array;
    // At speed the drag pulls the chains straight, so the flutter is added when they are drawn.
    const sp = p.vel.length(), flap = smooth(3, 22, sp), fx = p.vel.z / (sp || 1), fz = -p.vel.x / (sp || 1);
    let w = 0;
    for (const c of this.chains) {
      const u = c.broad ? 0.32 : 0.96;
      const r = Math.sin(u * A) * R, y = c.broad ? -0.02 : Math.cos(u * A) * H;
      this.v.set(Math.cos(c.angle) * r - lag.x * u * 0.5, y, Math.sin(c.angle) * r - lag.z * u * 0.5);
      this.bellG.localToWorld(this.v);
      const buoy = p.sea > 0.5 ? 0.6 : inAir ? -1.4 : -4.2;
      c.update(h, this.v.x, this.v.y, this.v.z, time, this.wind, buoy, p.pos.x, p.pos.z, p.pos.y);
      const { p: chain, n } = c, q = this.bent;
      for (let i = 0; i < n; i++) {
        const k = i * 3, t = i / (n - 1), ph = time * (7 + 5 * flap) - i * 0.72 + c.angle * 2.3;
        const side = Math.sin(ph) * 0.17 * flap * t, up = Math.sin(ph * 0.83 + 1.1) * 0.13 * flap * t;
        q[k] = chain[k] + fx * side;
        q[k + 1] = chain[k + 1] + up;
        q[k + 2] = chain[k + 2] + fz * side;
      }
      for (let i = 0; i < n; i++) {
        const k = i * 3, a = Math.max(0, i - 1) * 3, b = Math.min(n - 1, i + 1) * 3;
        const tx = q[b] - q[a], ty = q[b + 1] - q[a + 1], tz = q[b + 2] - q[a + 2];
        const vx = cam.x - q[k], vy = cam.y - q[k + 1], vz = cam.z - q[k + 2];
        let sx = ty * vz - tz * vy, sy = tz * vx - tx * vz, sz = tx * vy - ty * vx;
        const t = i / (n - 1);
        const wid = c.width * (c.broad ? 0.35 + Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.8) * 0.9 + 0.12 * Math.sin(t * 19 - time * 3) : 1 - 0.65 * t);
        const l = wid / (Math.hypot(sx, sy, sz) || 1);
        sx *= l; sy *= l; sz *= l;
        arr[w++] = q[k] - sx; arr[w++] = q[k + 1] - sy; arr[w++] = q[k + 2] - sz;
        arr[w++] = q[k] + sx; arr[w++] = q[k + 1] + sy; arr[w++] = q[k + 2] + sz;
      }
    }
    this.ribbonPos.needsUpdate = true;
    this.lastPos.copy(p.pos);
  }
}
