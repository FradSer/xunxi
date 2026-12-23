import * as THREE from 'three';
import { U, material } from '../shared';
import { BOWL_S, groundAt } from './height';

/** Stars and moon, reused by the dome and by the sea's reflections. */
export const SKY_LIB = /* glsl */ `
uniform float uStars, uMoonFull, uCeil, uCloud;
uniform vec3 uMoonTint;

float starLayer(vec3 d, float scale, float density) {
  vec3 p = d * scale, i = floor(p), f = fract(p) - .5;
  vec3 r = fract(sin(vec3(dot(i, vec3(127.1, 311.7, 74.7)), dot(i, vec3(269.5, 183.3, 246.1)), dot(i, vec3(113.5, 271.9, 124.6)))) * 43758.5453);
  if (r.x > density) return 0.;
  float m = length(f - (r - .5) * .7);
  float tw = .65 + .35 * sin(uTime * (1. + r.y * 3.) + r.z * 40.);
  return smoothstep(.13, 0., m) * tw * (.25 + r.y * r.y * 1.4);
}
vec3 stars(vec3 d) {
  float s = starLayer(d, 95., .1) + starLayer(d, 170., .07) * .6;
  vec4 band = texture2D(uNoise, d.xy * .8 + d.z * .4);
  float milky = pow(sat(1. - abs(dot(d, normalize(vec3(.62, .5, .35)))) * 2.4), 2.) * (band.r * .7 + band.g * .5);
  return vec3(.85, .93, 1.) * s * 2.2 + vec3(.22, .36, .55) * milky * .32;
}

/** The moon that keeps the sea: a globe of slow currents. Returns premultiplied colour and coverage. */
vec4 moonDisc(vec3 d) {
  float c = dot(d, uMoonDir);
  if (c < .8) return vec4(0.);
  vec3 R = normalize(cross(uMoonDir, vec3(0., 1., .001))), T = cross(R, uMoonDir);
  vec2 p = vec2(dot(d, R), dot(d, T)) / sin(uMoonRad);
  float r = length(p);
  float aa = fwidth(r);
  float cover = smoothstep(1. + aa, 1. - aa, r);
  if (cover <= 0.) return vec4(0.);
  float z = sqrt(max(1. - r * r, 0.));
  vec2 uv = p / (1. + z * .75);
  float t = uTime * .006;
  vec4 w = texture2D(uNoise, uv * .33 + vec2(t, 0.));
  vec4 q = texture2D(uNoise, uv * .46 + (w.rg - .5) * .75 + vec2(t * 2., .3));
  vec4 k = texture2D(uNoise, uv * 1.3 + (q.rg - .5) * .6 - t);
  float cur = smoothstep(.32, .74, q.r * .7 + k.g * .35);
  float limb = .55 + .45 * z;
  vec3 sea = mix(vec3(.18, .52, .62), vec3(.93, 1., .98), cur);
  vec3 dry = mix(vec3(.55, .61, .74), vec3(1.), smoothstep(.22, .84, q.r * .6 + k.r * .5));
  vec3 col = mix(dry, sea, uMoonFull) * limb;
  col += uMoonFull * vec3(.3, .7, .75) * pow(1. - z, 3.) * .5;
  return vec4(col * uMoonTint, 1.) * cover;
}`;

/** Extra sky uniforms, also shared with the water surface. */
export const SKY_U = {
  uStars: { value: 0 },
  uMoonFull: { value: 1 },
  uCeil: { value: 0.5 },
  uCloud: { value: 0.5 },
  uMoonTint: { value: new THREE.Color(1.4, 1.4, 1.4) },
};

/** The moon hangs over the deepest place on the sea floor, a real object that rises as you approach. */
export const MOON = { pos: new THREE.Vector3(0, 800, -BOWL_S), radius: 236 };

export class Sky {
  readonly mesh: THREE.Mesh;
  readonly thread: THREE.Mesh;
  /** radius, foot (0 tapers into the drop, 1 pours over the floor), height of the lower end, brightness */
  private uThread = { value: new THREE.Vector4(1.2, 0, 0, 1) };

  constructor() {
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), material({
      uniforms: SKY_U,
      side: THREE.BackSide,
      depthWrite: false,
      vertex: /* glsl */ `
varying vec3 vD;
void main() {
  vD = position;
  vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.);
  gl_Position = p.xyww;
}`,
      fragment: SKY_LIB + /* glsl */ `
varying vec3 vD;
void main() {
  vec3 d = normalize(vD);
  vec3 col = skyGrad(d);
  float up = max(d.y, 0.);
  if (uStars > .01) col += stars(d) * uStars * smoothstep(.02, .3, d.y);

  vec4 m = moonDisc(d);
  float halo = max(dot(d, uMoonDir), 0.);
  col = mix(col, col * .25 + m.rgb, m.a);

  // Low, wind-drawn cloud bands, lit from the moon side.
  if (uCloud > .01 && d.y > -.02) {
    // Whole repeats around the horizon, so the bands close behind the traveler.
    vec2 p = vec2(atan(d.x, -d.z) / 6.283185, d.y * 5.2);
    vec4 a = textureLod(uNoise, p * vec2(2., .55) + vec2(uTime * .0011, 0.), 0.);
    vec4 b = textureLod(uNoise, p * vec2(6., 2.1) + a.rg * .25 + vec2(uTime * .002, .4), 0.);
    float c = smoothstep(.5, .92, a.r * .62 + b.g * .5) * smoothstep(-.02, .07, d.y) * smoothstep(.62, .16, d.y);
    vec3 cc = mix(uMid, uHorizon * 1.15 + uGlow * .5 * pow(halo, 6.), sat(.35 + b.r * .8));
    col = mix(col, cc, c * uCloud * (1. - m.a * .55));
  }
  // Far overhead, the ghost of a surface: light still ripples where the waves used to be.
  if (uCeil > .01 && d.y > .05) {
    vec2 p = d.xz / (d.y + .22);
    float c = caustics(p * .34) * .65 + caustics(p * .15 + 3.) * .5;
    col += (uGlow * .5 + uMid * .4) * c * smoothstep(.08, .55, d.y) * uCeil * .42 * (1. - m.a);
  }
  vec3 far = cameraPosition + d * 6000.;
  col = applySea(col, far);
  gl_FragColor = vec4(col, 1.);
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;

    // A thread of water still ties the moon to the sea floor. It is the way home.
    const g = new THREE.CylinderGeometry(1, 1, 1, 20, 24, true);
    this.thread = new THREE.Mesh(g, material({
      blend: 'add',
      side: THREE.DoubleSide,
      uniforms: { uThread: this.uThread },
      vertex: /* glsl */ `
varying vec3 vW; varying vec3 vN; varying float vY; varying float vIn;
uniform vec4 uThread;
void main() {
  vY = position.y + .5;
  vec3 base = (modelMatrix * vec4(0., position.y, 0., 1.)).xyz;
  float dist = distance(cameraPosition, base);
  float r = max(uThread.x * (1. + .14 * sin(vY * 40. - uTime * 3.)) * mix(1., mix(.12, 1.9, uThread.y), pow(1. - vY, 7.)), dist * .0011);
  vIn = smoothstep(1., 1.8, distance(cameraPosition.xz, base.xz) / r);
  vN = vec3(position.x, 0., position.z);
  vW = base + vN * r;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
      fragment: /* glsl */ `
varying vec3 vW; varying vec3 vN; varying float vY; varying float vIn;
uniform vec4 uThread;
void main() {
  vec3 V = normalize(cameraPosition - vW);
  float rim = abs(dot(normalize(vN), normalize(vec3(V.x, 0., V.z))));
  float a = atan(vN.x, vN.z) / 6.2831;
  float d = distance(cameraPosition, vW), close = sat(uThread.x * 34. / d);
  float lod = max(log2(.26 * d / uThread.x), 0.);
  float fall = textureLod(uNoise, vec2(a * 3., vW.y * .006 + uTime * .32), max(lod - 1.6, 0.)).r * .55 + textureLod(uNoise, vec2(a * 9., vW.y * .012 + uTime * .7), lod).g * .55;
  float strand = smoothstep(.34, .86, fall);
  float body = pow(rim, 1.6) * mix(.8, .12 + strand * .95, close);
  vec3 col = mix(vec3(.4, .8, .95), vec3(1.), strand) * body * uThread.w * vIn;
  col *= smoothstep(uThread.z - .2, uThread.z + 1.6, vW.y);
  gl_FragColor = vec4(col * (1. - .7 * smoothstep(900., 3600., d)), 1.);
}`,
    }));
    this.thread.frustumCulled = false;
    this.thread.renderOrder = 6;
    const y0 = groundAt(0, -BOWL_S) - 2, y1 = MOON.pos.y - MOON.radius;
    this.thread.position.set(0, (y0 + y1) / 2, -BOWL_S);
    this.thread.scale.set(1, y1 - y0, 1);
  }

  /** radius in metres and brightness of the falling water, its spread at the foot, and where it ends */
  setThread(radius: number, power: number, foot: number, end: number) {
    this.uThread.value.set(radius, foot, end, power);
    this.thread.visible = power > 0.005;
  }

  update(cam: THREE.Vector3) {
    const d = U.uMoonDir.value.copy(MOON.pos).sub(cam);
    U.uMoonRad.value = Math.asin(Math.min(0.9, MOON.radius / d.length()));
    d.normalize();
  }
}
