import * as THREE from 'three';
import { material } from '../shared';

export type Kind = 'CORAL' | 'BONE' | 'ROCK' | 'WOOD' | 'SHELL' | 'KELP';

interface PropLook {
  /** colour while the sea is gone */
  dead: number;
  /** living colours, base to tip */
  base?: number;
  tip?: number;
  scale?: number;
  bump?: number;
  dust?: number;
  sway?: number;
}

/** Wave of light that runs through the great skeleton: x = front (in s), y = strength. */
export const BONE_WAVE = { value: new THREE.Vector2(-1e4, 0) };

const col = (h: number) => ({ value: new THREE.Color(h) });

export function propMaterial(kind: Kind, look: PropLook) {
  return material({
    side: kind === 'ROCK' || kind === 'BONE' ? THREE.FrontSide : THREE.DoubleSide,
    defines: { [kind]: 1 },
    uniforms: {
      uDead: col(look.dead), uBase: col(look.base ?? look.dead), uTip: col(look.tip ?? look.base ?? look.dead),
      uLook: { value: new THREE.Vector4(look.scale ?? 0.12, look.bump ?? 0.6, look.dust ?? 0.5, look.sway ?? 0) },
      uBone: BONE_WAVE,
      uGlowS: { value: 0 },
    },
    vertex: /* glsl */ `
attribute vec2 aT;
uniform vec4 uLook;
varying vec3 vW, vN, vI; varying vec2 vT;
void main() {
  mat4 m = modelMatrix;
  vI = vec3(.5, .5, 0.);
#ifdef USE_INSTANCING
  m = modelMatrix * instanceMatrix;
#endif
#ifdef USE_INSTANCING_COLOR
  vI = instanceColor;
#endif
  vec3 S2 = vec3(dot(m[0].xyz, m[0].xyz), dot(m[1].xyz, m[1].xyz), dot(m[2].xyz, m[2].xyz));
  vec3 w = (m * vec4(position, 1.)).xyz;
  vec3 N = mat3(m) * (normal / S2);
  vec3 root = m[3].xyz;
#ifdef KELP
  // Kelp lies along the sand like a dry strand until the sea remembers it, then stands and sways.
  float k = seaK(root + vec3(0., 1., 0.)), h = position.y, tall = length(m[1].xyz);
  float bow = smoothstep(2.5, 8., distance(cameraPosition.xz, root.xz));  // keeps low in front of the camera
  vec3 off = w - root, dry = root;
  vec2 lie = vec2(sin(vI.x * 57.), cos(vI.x * 57.));
  dry.xz += off.xz * .34 + (lie * h + vec2(-lie.y, lie.x) * .13 * sin(h * 8. + vI.x * 30.)) * tall * .4;
  dry.y = terrainH(dry.xz) + .03 + .05 * fract(h * 9.);
  float ph = uTime * .9 + root.x * .13 + root.z * .11;
  off.y *= mix(.12, 1., bow) * (1. + .08 * sin(uTime * .6 + vI.x * 40.));
  off.xz += vec2(sin(ph - h * 3.2) + .4 * sin(ph * 2.3 - h * 6.), cos(ph * .8 - h * 2.7)) * h * h * tall * .15;
  w = mix(dry, root + off, k);
#else
  if (uLook.w > 0.) {
    // Soft ones fold away in front of the camera.
    w = root + (w - root) * mix(.16, 1., smoothstep(2., 6.5, distance(cameraPosition.xz, root.xz)));
    float h = max(w.y - root.y, 0.);
    float ph = uTime * .8 + root.x * .2 + root.z * .17;
    float k = .25 + .75 * seaK(w);
    w.xz += vec2(sin(ph + h * .2), cos(ph * .83 + h * .16)) * h * uLook.w * k;
  }
#endif
  vW = w;
  vN = normalize(N);
  vT = aT;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.);
}`,
    fragment: /* glsl */ `
uniform vec3 uDead, uBase, uTip;
uniform vec4 uLook;
uniform vec2 uBone;
uniform float uGlowS;
varying vec3 vW, vN, vI; varying vec2 vT;
/** Slope along the surface of a value carried by the vertices. */
vec3 along(vec3 N, float t) {
  vec3 dx = dFdx(vW), dy = dFdy(vW), r1 = cross(dy, N), r2 = cross(N, dx);
  return (dFdx(t) * r1 + dFdy(t) * r2) / dot(dx, r1);
}
void main() {
  vec3 N = normalize(vN) * (gl_FrontFacing ? 1. : -1.);
  float level = N.y;
  vec3 V = cameraPosition - vW;
  float dist = length(V);
  V /= dist;
  vec3 b = pow(abs(N), vec3(4.));
  b /= b.x + b.y + b.z;
  vec3 q = vW * uLook.x + vI.x * 7.;
  vec4 n = texture2D(uNoise, q.zy) * b.x + texture2D(uNoise, q.xz) * b.y + texture2D(uNoise, q.xy) * b.z;
  float near = 1. - smoothstep(50., 240., dist), k = uLook.x * uLook.y * near;
  vec3 soft, web, soft2, web2;
  triSlope(q, b, soft, web);
  float life = seaK(vW);
  float gy = vW.y - terrainH(vW.xz);
  float ao = mix(.5, 1., smoothstep(-.2, 3., gy));
  vec3 alb = uDead, glow = vec3(0.);
  float gloss = 0., thru = 0.;

#ifdef CORAL
  vec4 f = texture2D(uNoise, q.zy * 5.) * b.x + texture2D(uNoise, q.xz * 5.) * b.y + texture2D(uNoise, q.xy * 5.) * b.z;
  float polyp = f.b;
  triSlope(q * 5., b, soft2, web2);
  N = tilt(N, soft * k * .42 + web2 * k * .34);
  vec3 dead = uDead * (.62 + .4 * n.r + .18 * vT.x) * (.88 + .2 * polyp);
  // Every colony has its own hue once it is alive.
  vec3 hue = mix(uBase, uTip, sat(vT.x * 1.15 - .1));
  hue = mix(hue, hue.gbr, vI.y * .42);
  vec3 live = hue * (.8 + .5 * n.r + .35 * polyp);
  live = max(mix(vec3(dot(live, vec3(.3, .6, .1))), live, 1.3), 0.);
  alb = mix(dead, live, life);
  // Living tips shine a little by themselves, or the water would drink all their colour.
  glow = life * (mix(uTip, uTip.gbr, vI.y * .42) * (pow(sat(vT.x), 3.) * .8 + polyp * polyp * .2 * vT.x) + hue * .16);
  thru = .25 + .35 * life;
#endif
#ifdef BONE
  triSlope(q * 3.7, b, soft2, web2);
  N = tilt(N, (soft * .7 + soft2 * .6) * k);
  alb = uDead * (.6 + .5 * n.r) * mix(1., .9, smoothstep(.6, .85, n.b));
  thru = .12;
  float s = -vW.z;
  float on = smoothstep(uBone.x, uBone.x - 5., s), edge = exp(-abs(s - uBone.x) * .16);
  glow = vec3(.45, .85, 1.) * uBone.y * (on * (.2 + .3 * n.b) + edge * 1.3) * (.4 + .6 * n.r);
#endif
#ifdef ROCK
  vec4 f = texture2D(uNoise, q.zy * vec2(3.4)) * b.x + texture2D(uNoise, q.xz * 3.4) * b.y + texture2D(uNoise, q.xy * 3.4) * b.z;
  float ph = vW.y * .9 + n.r * 7. + vI.x * 20., st = .5 + .5 * sin(ph);
  triSlope(q * 3.4, b, soft2, web2);
  // Layers of sediment stand out as ledges.
  vec3 ledge = .5 * cos(ph) * (vec3(0., .9, 0.) + 7. * uLook.x * soft);
  N = tilt(N, (soft * 1.3 + soft2 * 1.1) * k + ledge * .3 * uLook.y * near);
  alb = mix(uSandB * vec3(.38, .4, .5), uSandA * vec3(.68, .62, .66), st * .5 + f.r * .5) * uDead * 1.6;
  alb = mix(alb, vec3(.16, .42, .42) * (.6 + f.r), life * smoothstep(.45, .7, n.g) * .6);
#endif
#ifdef WOOD
  float grain = n.r;
  vec3 fibre = vec3(0.);
  if (vT.y > .5) {
    // Planks, with gaps where the hull has given way.
    float rot_ = texture2D(uNoise, vec2(vT.x * .5 + vI.x * 9., vW.x * .035 + vW.z * .035)).r;
    if (rot_ > .69 - .16 * smoothstep(.25, 1., vT.x) + vI.z) discard;
    float pl = vT.x * mix(11., 24., vI.y), e = abs(fract(pl) - .5);
    alb *= mix(.45, 1., smoothstep(.5, .44, e)) * (.8 + .35 * fract(sin(floor(pl) * 12.9) * 43.7));
    vec2 g = vec2(vW.y * 1.3, dot(vW.xz, vec2(.11, .13)));
    grain = texture2D(uNoise, g).g;
    fibre = (texture2D(uSlope, g).r - .5) * vec3(0., 1., 0.);
  }
  alb *= .62 + .7 * grain;
  N = tilt(N, soft * k * .2 + fibre * .5 * near);
#endif
#ifdef SHELL
  float ridge = .5 + .5 * sin(vT.x * 58. + n.r * 3.);
  float nv = sat(dot(N, V));
  vec3 pearl = .5 + .5 * cos(6.2831 * (vec3(0., .33, .67) + nv * 1.7 + vT.x * 1.4 + n.r * .5));
  if (!gl_FrontFacing) {
    alb = mix(vec3(.93, .87, .84), pearl, .3);
    glow = pearl * .07 + uTip * uGlowS * smoothstep(1., .1, vT.x) * 1.3;
    gloss = .9;
  } else {
    alb = mix(uDead, uBase, ridge * .5 + .4 * vT.x) * (.6 + .5 * n.r);
    N = tilt(N, along(N, vT.x) * cos(vT.x * 58. + n.r * 3.) * 58. * .0175 * near);
    gloss = .2;
  }
#endif
#ifdef KELP
  alb = mix(uDead, mix(uBase, uTip, vT.x), life) * (.7 + .5 * n.r);
  glow = uTip * life * vT.x * vT.x * .16;
  thru = .9;
  ao = mix(ao, 1., .5);
#endif

  // Drifted sand at the foot, dust on whatever faces up.
  float drift = smoothstep(.85, 0., gy + (n.r - .5) * 1.5);
#ifdef KELP
  drift = 0.;
#endif
  // Sand banks up against whatever stands in it, so nothing ends in a cut edge.
  N = normalize(mix(N, vec3(0., 1., 0.), drift * .75));
  drift = max(drift, smoothstep(.6, .95, N.y) * uLook.z * (1. - life));
  alb = mix(alb, mix(uSandB, uSandA, n.r), drift);
  glow *= 1. - drift;

  float sh = terrainShadow(surfAt(vW.xz).z, gy) * (1. - uDark);
  // Where one can stand, shadows start close to the feet.
  if (sh > .01) sh *= level > .8 ? shadowAt(vW + N * .09, .06) : castShadow(vW, N);
  float under = underfoot(vW);
  sh *= mix(1., under, .5);
  ao *= under;
  float ndl = dot(N, uLightDir), against = pow(sat(dot(-V, uLightDir)), 3.);
  vec3 light = uLightCol * sh * (sat(ndl * .92 + .08) + thru * (sat(-ndl) * .5 + against * .5));
  light += mix(uAmbGround, uAmbSky, N.y * .5 + .5) * ao + pointLights(vW, N);
  vec3 c = alb * light + glow;
  float fr = pow(1. - sat(dot(N, V)), 4.);
  c += (uLightCol * sh * (.25 + against) + uAmbSky * .45) * fr * .35 * ao;
  if (gloss > 0.) c += uLightCol * sh * pow(sat(dot(N, normalize(uLightDir + V))), 48.) * gloss;
  if (life > .001) {
    float light_ = caustics(vW.xz * .085 + uLightDir.xz / uLightDir.y * vW.y * .085) * sat(N.y * .7 + .4);
    c += alb * (uSeaLit * .3 + uLightCol * .35) * light_ * life * (.25 + .75 * sh);
  }
  c += waveGlow(vW, n.g) * (.5 + .5 * alb);
  gl_FragColor = vec4(applySea(applyFog(c, vW), vW), 1.);
}`,
  });
}
