import * as THREE from 'three';
import { SLOPE_SOFT, SLOPE_WEB } from './textures';
import { MAP_L, MAP_W, MAP_X0, MAP_Z0 } from './world/height';

export const MAX_ZONES = 6;
export const MAX_WAVES = 4;
export const MAX_LIGHTS = 8;

const v4s = (n: number) => Array.from({ length: n }, () => new THREE.Vector4());
const color = (hex: number) => ({ value: new THREE.Color(hex) });
const texture = () => ({ value: null as THREE.Texture | null });

/** Uniforms shared by reference between every material: updating one updates the whole world. */
export const U = {
  uTime: { value: 0 },
  uLightDir: { value: new THREE.Vector3(-0.4, 0.45, -0.8).normalize() },
  uLightCol: color(0xffffff),
  uAmbSky: color(0x8899bb),
  uAmbGround: color(0x554455),
  uZenith: color(0x6f8fb8),
  uMid: color(0xc9b6cf),
  uHorizon: color(0xffd9c2),
  uGlow: color(0xffe0c0),
  uMoonDir: { value: new THREE.Vector3(0, 0.2, -1).normalize() },
  uMoonRad: { value: 0.05 },
  /** x: density at base, y: height falloff, z: base height, w: uniform density */
  uFog: { value: new THREE.Vector4(0.0008, 0.02, 0, 0.0004) },
  /** 0 = lit world, 1 = the trench, where only sound and living light reveal shapes. */
  uDark: { value: 0 },
  uSandA: color(0xe6cfc4),
  uSandB: color(0xc8b0c0),
  uHeight: texture(),
  uSurf: texture(),
  uNoise: texture(),
  uSlope: texture(),
  uWhite: texture(),
  uCaustic: texture(),
  uZone: { value: v4s(MAX_ZONES) },
  uZoneN: { value: 0 },
  uWater: { value: -9999 },
  uSeaDeep: color(0x0a4a66),
  uSeaLit: color(0x5fd8d0),
  /** xyz origin, w start time */
  uWave: { value: v4s(MAX_WAVES) },
  /** x reach, y strength, z speed, w hue (0 aqua, 1 warm) */
  uWaveP: { value: v4s(MAX_WAVES) },
  uPL: { value: v4s(MAX_LIGHTS) },
  uPLc: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Color(0)) },
  uShadowMap: texture(),
  uShadowMat: { value: new THREE.Matrix4() },
  uShadowOn: { value: 0 },
  /** xyz: soles of the traveler */
  uFeet: { value: v4s(2) },
};

export const COMMON = /* glsl */ `
#define PI 3.14159265
#define sat(x) clamp(x, 0., 1.)
#define NZONE ${MAX_ZONES}
#define NWAVE ${MAX_WAVES}
#define NLIGHT ${MAX_LIGHTS}
const vec2 MAP0 = vec2(${MAP_X0.toFixed(1)}, ${MAP_Z0.toFixed(1)});
const vec2 MAPS = vec2(${MAP_W.toFixed(1)}, ${MAP_L.toFixed(1)});
uniform float uTime;
uniform vec3 uLightDir, uLightCol, uAmbSky, uAmbGround;
uniform vec3 uZenith, uMid, uHorizon, uGlow, uMoonDir;
uniform float uMoonRad;
uniform vec4 uFog;
uniform float uDark;
uniform vec3 uSandA, uSandB;
uniform sampler2D uHeight, uSurf, uNoise, uWhite, uCaustic;
uniform vec4 uZone[NZONE];
uniform int uZoneN;
uniform float uWater;
uniform vec3 uSeaDeep, uSeaLit;
uniform vec4 uWave[NWAVE], uWaveP[NWAVE];
uniform vec4 uPL[NLIGHT];
uniform vec3 uPLc[NLIGHT];

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

float terrainH(vec2 xz) {
  vec2 p = clamp(xz - MAP0, vec2(0.), MAPS - 1.001);
  ivec2 i = ivec2(p);
  vec2 f = p - vec2(i);
  float a = texelFetch(uHeight, i, 0).r, b = texelFetch(uHeight, i + ivec2(1, 0), 0).r;
  float c = texelFetch(uHeight, i + ivec2(0, 1), 0).r, d = texelFetch(uHeight, i + ivec2(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
/** Normal xz, tan of the horizon angle towards the light, ambient occlusion. */
vec4 surfAt(vec2 xz) { return textureLod(uSurf, (xz - MAP0 + .5) / MAPS, 0.); }

/** How much a point lies inside the remembered (or returned) sea, 0..1. */
float seaK(vec3 p) {
  float k = smoothstep(uWater + .4, uWater - .4, p.y);
  for (int i = 0; i < NZONE; i++) {
    if (i >= uZoneN) break;
    float r = uZone[i].w;
    k = max(k, smoothstep(r, r - 1.2 - r * .04, distance(p, uZone[i].xyz)));
  }
  return k;
}

vec3 skyGrad(vec3 d) {
  float y = max(d.y, 0.);
  vec3 c = mix(uHorizon, uMid, smoothstep(0., .3, y));
  c = mix(c, uZenith, smoothstep(.16, .8, y));
  float m = max(dot(d, uMoonDir), 0.);
  c += uGlow * (pow(m, 5.) * .16 + pow(m, 28.) * .22 + pow(m, 220.) * .3);
  return c;
}

vec3 applyFog(vec3 col, vec3 wp) {
  vec3 v = wp - cameraPosition;
  float L = length(v);
  vec3 d = v / max(L, 1e-3);
  float a = uFog.x * exp(clamp(-uFog.y * (cameraPosition.y - uFog.z), -6., 3.));
  float k = d.y * uFog.y;
  float t = abs(k * L) < 1e-3 ? L : (1. - exp(clamp(-k * L, -30., 6.))) / k;
  float f = 1. - exp(-(a * t + uFog.w * L));
  vec3 fc = skyGrad(normalize(vec3(d.x, max(d.y, 0.) * .5 + .012, d.z)));
  return mix(col, fc, f);
}

float caustics(vec2 p) {
  float a = texture2D(uCaustic, p + uTime * vec2(.021, .013)).r;
  float b = texture2D(uCaustic, p * .83 + vec2(.37, .71) - uTime * vec2(.017, .023)).r;
  float m = min(a, b);
  return m * m * 2.6;
}

vec3 seaScatter(vec3 d) {
  vec3 c = mix(uSeaDeep, uSeaLit, smoothstep(-.3, 1., d.y));
  return c + uSeaLit * pow(max(dot(d, uLightDir), 0.), 7.) * .55;
}

/** Analytic volumes of water: remembered spheres and the global sea. */
vec3 applySea(vec3 col, vec3 wp) {
  vec3 ro = cameraPosition, v = wp - ro;
  float L = length(v);
  vec3 rd = v / max(L, 1e-3);
  float od = 0.;
  for (int i = 0; i < NZONE; i++) {
    if (i >= uZoneN) break;
    vec3 oc = ro - uZone[i].xyz;
    float r = uZone[i].w, b = dot(oc, rd), h = b * b - dot(oc, oc) + r * r;
    if (h <= 0.) continue;
    h = sqrt(h);
    od += max(min(-b + h, L) - max(-b - h, 0.), 0.) * (.42 / r);
  }
  if (uWater > -9000.) {
    float y0 = ro.y - uWater, y1 = wp.y - uWater;
    float inside = y0 < 0. && y1 < 0. ? L : (y0 >= 0. && y1 >= 0. ? 0. : L * (y0 < 0. ? y0 : y1) / ((y0 < 0. ? y0 : y1) - (y0 < 0. ? y1 : y0)));
    od += inside * .0105;
  }
  if (od <= 0.) return col;
  vec3 sc = seaScatter(rd);
  float depth = max(uWater - ro.y, 0.);
  if (uWater > -9000.) sc *= .35 + .75 * exp(-depth * .012);
  return mix(col * exp(-od * vec3(1.5, .35, .25)), sc, 1. - exp(-od));
}

vec3 pointLights(vec3 wp, vec3 N) {
  vec3 s = vec3(0.);
  for (int i = 0; i < NLIGHT; i++) {
    float r = uPL[i].w;
    vec3 L = uPL[i].xyz - wp;
    float d = length(L);
    if (d >= r) continue;
    float a = 1. - d / r;
    s += uPLc[i] * a * a * a * (max(dot(N, L / max(d, .01)), 0.) * .7 + .3);
  }
  return s;
}

/** Terrain shadow from the baked horizon angle; "above" lifts a point out of the shadow. */
float terrainShadow(float horizonTan, float above) {
  float t = uLightDir.y / max(length(uLightDir.xz), .05);
  return smoothstep(horizonTan - .06, horizonTan + .05, t + above * .035);
}
`;

/** Fragment-only half of the library: needs screen-space derivatives. */
export const FRAG = /* glsl */ `
/** Expanding rings of song. In the dark they leave the relief drawn in light for a while. */
vec3 waveGlow(vec3 wp, float n) {
  vec3 sum = vec3(0.);
  for (int i = 0; i < NWAVE; i++) {
    vec4 o = uWave[i], p = uWaveP[i];
    float age = uTime - o.w;
    if (p.y <= 0. || age < 0. || age > 14.) continue;
    float d = distance(wp, o.xyz);
    float since = age - d / p.z;
    float ahead = smoothstep(-.05, 0., since);
    if (ahead <= 0.) continue;
    since = max(since, 0.);
    // Short rings are ripples on water: they bend the surface but carry no light.
    float reach = smoothstep(p.x, p.x * .5, d) * p.y * smoothstep(6., 12., p.x);
    vec3 tint = mix(vec3(.25, .85, 1.), vec3(1., .72, .42), p.w);
    float front = exp(-since * 11.) * .32;
    float h = wp.y * .55 + n * .7;
    float fw = max(fwidth(h), 1e-4);
    float line = smoothstep(fw * 1.6, 0., abs(fract(h) - .5)) * sat(.35 / fw);
    float tail = exp(-since * .62);
    sum += tint * reach * ahead * (front * (.45 + 1.7 * uDark) + uDark * tail * (line * .5 + .035 + .11 * n * n));
  }
  return sum;
}

uniform sampler2D uSlope;
/** World-space slope of the noise mapped from three sides: soft relief and web. b = blend weights. */
void triSlope(vec3 q, vec3 b, out vec3 soft, out vec3 web) {
  vec4 x = texture2D(uSlope, q.zy) - .5, y = texture2D(uSlope, q.xz) - .5, z = texture2D(uSlope, q.xy) - .5;
  soft = (vec3(0., x.g, x.r) * b.x + vec3(y.r, 0., y.g) * b.y + vec3(z.r, z.g, 0.) * b.z) * ${(SLOPE_SOFT * 2).toFixed(1)};
  web = (vec3(0., x.a, x.b) * b.x + vec3(y.b, 0., y.a) * b.y + vec3(z.b, z.a, 0.) * b.z) * ${(SLOPE_WEB * 2).toFixed(1)};
}
/** Tilts a normal by the slope of the relief on it. */
vec3 tilt(vec3 N, vec3 g) { return normalize(N - g + N * dot(g, N)); }

uniform highp sampler2DShadow uShadowMap;
uniform mat4 uShadowMat;
uniform float uShadowOn;
/** slack: metres along the light that a surface may lie behind the caster and still count as lit. */
float shadowAt(vec3 wp, float slack) {
  if (uShadowOn < .5) return 1.;
  vec3 p = (uShadowMat * vec4(wp, 1.)).xyz;
  vec2 e = abs(p.xy - .5);
  float fade = smoothstep(.5, .41, max(e.x, e.y));
  if (fade <= 0. || p.z >= 1.) return 1.;
  p.z -= slack / 639.;
  float a = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) * 6.2831;
  vec2 r = vec2(cos(a), sin(a)) * (1.35 / vec2(textureSize(uShadowMap, 0)));
  float s = texture(uShadowMap, vec3(p.xy + r, p.z)) + texture(uShadowMap, vec3(p.xy - r, p.z))
    + texture(uShadowMap, vec3(p.xy + vec2(-r.y, r.x) * .6, p.z)) + texture(uShadowMap, vec3(p.xy + vec2(r.y, -r.x) * .6, p.z));
  return mix(1., s * .25, fade);
}
/** For things that cast shadows themselves: the slack keeps thin ones from darkening their own backs. */
float castShadow(vec3 wp, vec3 N) { return shadowAt(wp + N * .09, .45); }

uniform vec4 uFeet[2];
/** Sky hidden from the ground by the traveler: tight around the soles, soft below the robe. */
float underfoot(vec3 wp) {
  vec3 a = wp - uFeet[0].xyz, b = wp - uFeet[1].xyz, m = (a + b) * .5;
  if (dot(m, m) > 4.) return 1.;
  float k = 1. - .5 * exp(-dot(m.xz, m.xz) * 7.) * exp(-m.y * m.y * 6.);
  return k * (1. - .6 * exp(-dot(a, a) * 110.)) * (1. - .6 * exp(-dot(b, b) * 110.));
}
`;

type Uniforms = Record<string, THREE.IUniform>;

export interface MatOptions {
  vertex: string;
  fragment: string;
  uniforms?: Uniforms;
  defines?: Record<string, string | number>;
  side?: THREE.Side;
  /** 'add' for light, 'alpha' for translucent, omitted for opaque. */
  blend?: 'add' | 'alpha';
  depthWrite?: boolean;
  depthTest?: boolean;
}

export function material(o: MatOptions) {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, ...o.uniforms },
    ...(o.defines && { defines: o.defines }),
    vertexShader: COMMON + o.vertex,
    fragmentShader: COMMON + FRAG + o.fragment,
    side: o.side ?? THREE.FrontSide,
    transparent: !!o.blend,
    blending: o.blend === 'add' ? THREE.AdditiveBlending : THREE.NormalBlending,
    depthWrite: o.depthWrite ?? !o.blend,
    depthTest: o.depthTest ?? true,
  });
}
