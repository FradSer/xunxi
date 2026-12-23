import * as THREE from 'three';
import { lerp } from '../math';
import { U, material } from '../shared';
import { SKY_LIB, SKY_U } from './sky';

/** Long swell as [kx, kz, speed, height]; the shader and the walker on the water share it. */
const SWELL = [[0.052, 0.031, 0.7, 0.52], [-0.043, 0.074, 0.9, 0.3], [0.13, -0.09, 1.3, 0.14], [0.21, 0.19, -1.7, 0.07]];
const CALM = 0.16, STORM = 1.4;

/** The sea's surface, seen from above and from below. Centred on the camera, waves fixed in the world. */
export class Water {
  readonly mesh: THREE.Mesh;
  /** 0 calm .. 1 storming upwards */
  readonly chop = { value: 0.3 };

  constructor() {
    const rings = 150, segs = 144, p: number[] = [], idx: number[] = [];
    for (let i = 0; i <= rings; i++) {
      const r = i === 0 ? 0 : 0.6 * i + Math.pow(i / rings, 5.2) * 6200;
      for (let j = 0; j < segs; j++) {
        const a = ((j + (i % 2) * 0.5) / segs) * Math.PI * 2;
        p.push(Math.cos(a) * r, 0, Math.sin(a) * r);
      }
    }
    for (let i = 0; i < rings; i++) {
      for (let j = 0; j < segs; j++) {
        const a = i * segs + j, b = i * segs + ((j + 1) % segs), c = a + segs, d = b + segs;
        idx.push(a, b, c, b, d, c);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setIndex(idx);
    const f = (n: number) => n.toFixed(3);
    this.mesh = new THREE.Mesh(g, material({
      blend: 'alpha',
      depthWrite: true,
      side: THREE.DoubleSide,
      uniforms: { ...SKY_U, uChop: this.chop },
      vertex: /* glsl */ `
varying vec3 vW; varying float vR; uniform float uChop;
void main() {
  vec2 w = position.xz + cameraPosition.xz;
  vR = length(position.xz);
  float h = ${SWELL.map(([x, z, s, a]) => `sin(dot(w, vec2(${f(x)}, ${f(z)})) + uTime * ${f(s)}) * ${f(a)}`).join(' + ')};
  vW = vec3(w.x, uWater + h * mix(${f(CALM)}, ${f(STORM)}, uChop) * exp(-vR * .0012), w.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
      fragment: SKY_LIB + /* glsl */ `
varying vec3 vW; varying float vR; uniform float uChop;
/** Slope of crossing wave trains; each train fades out before it would alias. */
vec2 slope(vec2 p, float t, float d) {
  vec2 g = vec2(0.);
  float k = .36, a = .1, ang = 1.2;
  p += (texture2D(uNoise, p * .006 + t * .002).rg - .5) * 9.;
  for (int i = 0; i < 8; i++) {
    vec2 dir = vec2(cos(ang), sin(ang));
    float bend = sin(dot(p, vec2(-dir.y, dir.x)) * k * .37 + float(i) * 1.7 + t * .3) * 1.2;
    g += dir * cos(dot(p, dir) * k + t * 1.75 * sqrt(k) + bend) * a * exp(-d * k * .0065);
    k *= 1.58;
    ang += 2.13;
    a *= .9;
  }
  return g;
}
void main() {
  vec3 V = normalize(cameraPosition - vW);
  float d = distance(cameraPosition, vW), t = uTime;
  vec2 p = vW.xz;
  vec2 n = slope(p, t, d) * mix(.55, 1.7, uChop);
  // Rings spreading from footsteps, splashes and songs.
  for (int i = 0; i < NWAVE; i++) {
    float age = t - uWave[i].w;
    if (uWaveP[i].y <= 0. || age < 0. || age > 5.) continue;
    vec2 o = p - uWave[i].xz;
    float r = length(o), x = r - age * min(uWaveP[i].z, 9.) * .62;
    n -= o / max(r, .1) * sin(x * 6.) * exp(-abs(x) * 1.1 - age * 1.1) * smoothstep(uWaveP[i].x, 0., r) * .5 * min(uWaveP[i].y, 1.);
  }
  vec3 N = normalize(vec3(-n.x, 1., -n.y));
  vec3 col; float a = 1.;
  if (cameraPosition.y > vW.y) {
    float nv = sat(dot(N, V));
    float F = .02 + .98 * pow(1. - nv, 5.);
    vec3 R = reflect(-V, N);
    R.y = abs(R.y);
    vec3 refl = skyGrad(R) + stars(R) * uStars * .8 * smoothstep(0., .2, R.y);
    vec4 m = moonDisc(R);
    refl = mix(refl, m.rgb, m.a);
    // The moon's road: facets that happen to face it, near ones resolved, far ones averaged.
    vec3 H = normalize(V + uMoonDir);
    vec2 face = -H.xz / max(H.y, .05);
    vec2 off = face - n;
    float near = exp(-dot(off, off) * 900.), wide = exp(-dot(face, face) * mix(42., 14., uChop));
    float glint = smoothstep(.42, .8, texture2D(uNoise, p * .33 + t * .05).g * texture2D(uNoise, p * .21 - t * .04).r * 1.9);
    vec3 deep = mix(uSeaDeep * .45, uSeaLit * .3, pow(nv, 1.5) * .6 + n.x * .7);
    col = mix(deep, refl, F);
    col += uGlow * (near * .9 * exp(-d * .02) + wide * (.06 + 1.1 * glint) * smoothstep(5., 60., d)) * (.35 + F);
    col += waveGlow(vW, n.x) * .6;
    col += pointLights(vW, N) * uSeaLit * .6;
    a = mix(.8, 1., sat(F * 2.) + (1. - exp(-d * .02)) * .5);
    // Foam where the land still stands.
    float shore = vW.y - terrainH(p);
    col += uSeaLit * .7 * smoothstep(1.6, 0., shore + sin(t * .8 + p.x * .3) * .4) * step(-1., shore);
    col = applyFog(col, vW);
  } else {
    // From below: a bright window of sky overhead, mirror-dark water around it.
    float up = sat(dot(-V, N));
    vec3 T = refract(-V, -N, 1.33);
    if (dot(T, T) < .5) T = normalize(vec3(-V.x, .02, -V.z));
    vec3 sky = skyGrad(T) * 1.5 + uLightCol * pow(sat(dot(T, uMoonDir)), 24.) * 1.6 + uSeaLit * .4;
    float web = caustics(p * .03) + caustics(p * .011 + 4.) * .8;
    col = mix(uSeaDeep * .6 + uSeaLit * (.12 + .5 * sat(n.x * 1.5)), sky, smoothstep(.56, .84, up)) + uSeaLit * web * .5;
    col = applySea(col, vW);
  }
  gl_FragColor = vec4(col, a);
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 14;
  }

  /** Height of the surface at a point, for walking on it. */
  level(x: number, z: number) {
    const t = U.uTime.value;
    return U.uWater.value + SWELL.reduce((h, [kx, kz, s, a]) => h + Math.sin(x * kx + z * kz + t * s) * a, 0) * lerp(CALM, STORM, this.chop.value);
  }
  update() { this.mesh.visible = U.uWater.value > -9000; }
}
