import * as THREE from 'three';
import { COMMON, U, material } from '../shared';
import { MAP_L, MAP_W, heights } from './height';

/** Fixed compass direction of the light, so terrain shadows can be baked once for any light height. */
export const LIGHT_AZ = 0.52;
const lightXZ = new THREE.Vector2(-Math.sin(LIGHT_AZ), -Math.cos(LIGHT_AZ));

const quad = new THREE.PlaneGeometry(2, 2);
const flatCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

/** Uploads the height map and derives normals, light horizon and occlusion on the GPU. */
export function bakeSurface(renderer: THREE.WebGLRenderer) {
  const h = new THREE.DataTexture(heights, MAP_W, MAP_L, THREE.RedFormat, THREE.FloatType);
  h.minFilter = h.magFilter = THREE.NearestFilter;
  h.needsUpdate = true;
  U.uHeight.value = h;

  const rt = new THREE.WebGLRenderTarget(MAP_W, MAP_L, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    anisotropy: 8,
    depthBuffer: false,
  });
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, uDir: { value: lightXZ } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: COMMON + /* glsl */ `
uniform vec2 uDir;
void main() {
  vec2 xz = MAP0 + floor(gl_FragCoord.xy);
  float h = terrainH(xz);
  vec3 n = normalize(vec3(terrainH(xz - vec2(1., 0.)) - terrainH(xz + vec2(1., 0.)), 2.,
    terrainH(xz - vec2(0., 1.)) - terrainH(xz + vec2(0., 1.))));
  float hz = -2., t = 1.6;
  for (int i = 0; i < 46; i++) {
    hz = max(hz, (terrainH(xz + uDir * t) - h - .12) / t);
    t = t * 1.1 + .7;
  }
  float occ = 0.;
  for (int i = 0; i < 10; i++) {
    float a = float(i) * .62832 + .3;
    vec2 d = vec2(cos(a), sin(a));
    occ += max(0., (terrainH(xz + d * 3.) - h) / 3.) * .5;
    occ += max(0., (terrainH(xz + d * 11.) - h) / 11.) * .9;
    occ += max(0., (terrainH(xz + d * 34.) - h) / 34.) * 1.1;
  }
  gl_FragColor = vec4(n.x, n.z, hz, exp(-occ * .16));
}`,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(quad, mat);
  mesh.frustumCulled = false;
  renderer.setRenderTarget(rt);
  renderer.render(mesh, flatCam);
  renderer.setRenderTarget(null);
  mat.dispose();
  U.uSurf.value = rt.texture;
}

/** World-anchored, wrap-around map of footprints and slide grooves near the traveler. */
export class TrailMap {
  static readonly SIZE = 64;
  readonly target: THREE.WebGLRenderTarget;
  private cam = new THREE.OrthographicCamera(0, TrailMap.SIZE, TrailMap.SIZE, 0, -1, 1);
  private fade: THREE.Mesh;
  private seam: THREE.Mesh;
  private seamZ: THREE.Mesh;
  private stamps: THREE.InstancedMesh;
  private kinds: THREE.InstancedBufferAttribute;
  private count = 0;
  private fadeClock = 0;
  private m = new THREE.Matrix4();
  private cleared = false;

  constructor(texels: number) {
    this.target = new THREE.WebGLRenderTarget(texels, texels, { depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
    const S = TrailMap.SIZE;
    const plain = (frag: string, blend: Partial<THREE.ShaderMaterialParameters>) =>
      new THREE.ShaderMaterial({
        vertexShader: 'void main() { gl_Position = projectionMatrix * modelMatrix * vec4(position, 1.); }',
        fragmentShader: `void main() { gl_FragColor = ${frag}; }`,
        depthTest: false, depthWrite: false, transparent: true, ...blend,
      });
    const unit = new THREE.PlaneGeometry(1, 1);
    this.fade = new THREE.Mesh(unit, plain('vec4(1.01 / 255.)', {
      blending: THREE.CustomBlending, blendEquation: THREE.ReverseSubtractEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    }));
    this.fade.scale.set(S, S, 1);
    this.fade.position.set(S / 2, S / 2, 0);
    const black = plain('vec4(0.)', { blending: THREE.NoBlending });
    this.seam = new THREE.Mesh(unit, black);
    this.seamZ = new THREE.Mesh(unit, black);
    const g = new THREE.PlaneGeometry(2, 2);
    this.kinds = new THREE.InstancedBufferAttribute(new Float32Array(96), 1);
    this.kinds.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aKind', this.kinds);
    this.stamps = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
attribute float aKind; varying vec2 vP; varying float vK;
void main() { vP = position.xy; vK = aKind; gl_Position = projectionMatrix * instanceMatrix * vec4(position, 1.); }`,
      fragmentShader: /* glsl */ `
#define sat(x) clamp(x, 0., 1.)
varying vec2 vP; varying float vK;
void main() {
  float d = abs(vP.x);
  float along = smoothstep(1., .6, abs(vP.y));
  float slide = floor(vK), k = fract(vK) * 1.02;
  // A sole: heel towards +y, the wider ball in front, sand heaped up around it.
  float t = sat((vP.y + .42) / .92), r = length(vec2(vP.x * .55, vP.y - mix(-.42, .5, t))) / mix(.36, .27, t);
  float a = (d - .74) / .13, b = (r - 1.2) / .17;
  vec2 g = vec2(smoothstep(.62, .22, d), exp(-a * a) * .8) * along;
  vec2 f = vec2(smoothstep(1.08, .3, r), exp(-b * b) * .3);
  gl_FragColor = vec4(mix(f, g, slide) * k, 0., 1.);
}`,
      depthTest: false, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    }), 96);
    for (const o of [this.fade, this.seam, this.seamZ, this.stamps]) o.frustumCulled = false;
  }

  /** `slide` stamps a groove, otherwise a footprint. `k` is the depth in 0..1. */
  stamp(x: number, z: number, angle: number, halfW: number, halfL: number, k: number, slide: boolean) {
    const S = TrailMap.SIZE;
    const u = x - Math.floor(x / S) * S, v = z - Math.floor(z / S) * S;
    const r = Math.max(halfW, halfL);
    for (const ox of [0, u < r ? S : u > S - r ? -S : NaN]) {
      for (const oz of [0, v < r ? S : v > S - r ? -S : NaN]) {
        if (Number.isNaN(ox) || Number.isNaN(oz) || this.count >= 96) continue;
        this.m.makeRotationZ(angle).scale(new THREE.Vector3(halfW, halfL, 1));
        this.m.setPosition(u + ox, v + oz, 0);
        this.stamps.setMatrixAt(this.count, this.m);
        this.kinds.setX(this.count, (slide ? 1 : 0) + Math.min(k, 0.98));
        this.count++;
      }
    }
  }

  update(renderer: THREE.WebGLRenderer, dt: number, x: number, z: number) {
    const S = TrailMap.SIZE;
    const auto = renderer.autoClear;
    renderer.setRenderTarget(this.target);
    if (!this.cleared) {
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      this.cleared = true;
    }
    renderer.autoClear = false;
    this.fadeClock += dt;
    if (this.fadeClock > 0.13) {
      this.fadeClock = 0;
      renderer.render(this.fade, this.cam);
    }
    // Erase the strip that is about to wrap into view on the far side.
    const wrap = (p: number) => p - Math.floor(p / S) * S;
    this.seam.scale.set(4, S, 1);
    this.seam.position.set(wrap(x + S / 2), S / 2, 0);
    this.seamZ.scale.set(S, 4, 1);
    this.seamZ.position.set(S / 2, wrap(z + S / 2), 0);
    for (const o of [this.seam, this.seamZ]) {
      o.updateMatrixWorld();
      renderer.render(o, this.cam);
    }
    if (this.count) {
      this.stamps.count = this.count;
      this.stamps.instanceMatrix.needsUpdate = true;
      this.kinds.needsUpdate = true;
      renderer.render(this.stamps, this.cam);
      this.count = 0;
    }
    renderer.autoClear = auto;
    renderer.setRenderTarget(null);
  }
}

const LEVELS = 6;
const N = 128;

function gridGeometry(hole: number) {
  const pos: number[] = [], idx: number[] = [];
  const half = N / 2, row = N + 1;
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) pos.push(i - half, 0, j - half);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const x = i - half, z = j - half;
      if (hole && x >= -hole && x < hole && z >= -hole && z < hole) continue;
      const a = j * row + i, b = a + 1, c = a + row, d = c + 1;
      // Uniform diagonal, so a fully morphed cell matches the coarser ring exactly.
      idx.push(a, d, b, a, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

export class Terrain {
  readonly group = new THREE.Group();
  readonly trail: TrailMap;
  private uFocus = { value: new THREE.Vector2() };
  private uTrailP = { value: new THREE.Vector2() };

  constructor(ripple: THREE.Texture, trailTexels: number) {
    this.trail = new TrailMap(trailTexels);
    const mat = material({
      uniforms: {
        uRipple: { value: ripple },
        uTrail: { value: this.trail.target.texture },
        uTrailP: this.uTrailP,
        uFocus: this.uFocus,
      },
      vertex: /* glsl */ `
varying vec3 vW;
varying float vOut;
uniform vec2 uFocus;
void main() {
  // The mesh transform carries the ring: x scale is the cell size, translation its snapped centre.
  float cell = modelMatrix[0][0];
  vec2 w = modelMatrix[3].xz + position.xz * cell;
  vec2 dc = abs(w - uFocus) / cell;
  float m = cell < ${(2 ** (LEVELS - 1) - 0.5).toFixed(1)} ? sat((max(dc.x, dc.y) - 43.) / 12.) : 0.;
  w -= mod(position.xz, 2.) * cell * m;
  vW = vec3(w.x, terrainH(w), w.y);
  // Beyond the baked map, rolling hills hide the edge.
  vec2 o = max(vec2(0.), max(MAP0 - w, w - MAP0 - MAPS));
  vOut = sat((o.x + o.y) / 90.);
  if (vOut > 0.) {
    vec4 n = textureLod(uNoise, w * .00052, 0.);
    vW.y += vOut * ((n.r - .42) * 150. + (textureLod(uNoise, w * .0021, 0.).g - .5) * 34.);
  }
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
      fragment: /* glsl */ `
varying vec3 vW;
varying float vOut;
uniform sampler2D uRipple, uTrail;
uniform vec2 uTrailP;

vec4 surfCubic(vec2 xz) {
  vec2 st = xz - MAP0, i = floor(st), f = st - i, o = 1. - f;
  vec2 w0 = o * o * o / 6., w1 = (4. - 6. * f * f + 3. * f * f * f) / 6.;
  vec2 w3 = f * f * f / 6., w2 = 1. - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 p0 = (i - 1. + w1 / g0 + .5) / MAPS, p1 = (i + 1. + w3 / g1 + .5) / MAPS;
  vec2 dx = dFdx(xz) / MAPS, dy = dFdy(xz) / MAPS;
  return (textureGrad(uSurf, p0, dx, dy) * g0.x + textureGrad(uSurf, vec2(p1.x, p0.y), dx, dy) * g1.x) * g0.y
    + (textureGrad(uSurf, vec2(p0.x, p1.y), dx, dy) * g0.x + textureGrad(uSurf, p1, dx, dy) * g1.x) * g1.y;
}
float trailH(vec2 uv) { vec2 t = texture2D(uTrail, uv).rg; return t.g * .55 - t.r; }

void main() {
  vec3 toC = cameraPosition - vW;
  float dist = length(toC);
  vec3 V = toC / dist, L = uLightDir;
  vec2 xz = vW.xz;
  vec4 sf = surfCubic(xz);
  vec3 N0 = normalize(vec3(sf.x, sqrt(max(1. - dot(sf.xy, sf.xy), .01)), sf.y));
  if (vOut > .001) {
    vec3 fn = normalize(cross(dFdy(vW), dFdx(vW)));
    N0 = normalize(mix(N0, fn * sign(fn.y), vOut));
    sf.z = mix(sf.z, 0., vOut);
  }
  float steep = 1. - N0.y;
  vec4 nA = texture2D(uNoise, xz * .0031), nB = texture2D(uNoise, xz * .019 + .3), nC = texture2D(uNoise, xz * .11);
  // The flanks of the long slope are packed sand; only its cliffs show rock.
  float packed = .22 * smoothstep(1470., 1570., -vW.z) * smoothstep(2520., 2400., -vW.z);
  float rock = smoothstep(.2 + packed, .33 + packed, steep + (nB.g - .5) * .16 + (nC.r - .5) * .06);

  // Wind ripples: strong on flat sand, gone on slip faces.
  float near = 1. - smoothstep(24., 170., dist);
  float calm = (1. - smoothstep(.035, .12, steep)) * (1. - rock);
  vec3 r1 = texture2D(uRipple, xz * .155).rgb;
  vec3 r2 = texture2D(uRipple, rot(.42) * xz * .038 + .17).rgb;
  float patchy = smoothstep(.3, .72, nB.r);
  vec2 rn = (r1.rg - .5) * near * mix(.12, .78, patchy) + (r2.rg - .5) * .26 * (1. - smoothstep(120., 420., dist));
  // Loose grain, only where the eye is close enough to see it.
  rn += (texture2D(uWhite, xz * 1.9).rg - .5) * .3 * (1. - smoothstep(3., 16., dist));
  vec3 N = normalize(N0 + vec3(rn.x, 0., rn.y) * mix(.12, 1., calm) * (1. - rock));

  // Grooves and footprints.
  vec2 td = abs(xz - uTrailP);
  float tk = smoothstep(30., 23., max(td.x, td.y));
  float groove = 0.;
  if (tk > 0.) {
    vec2 uv = xz / ${TrailMap.SIZE}.;
    float e = 1.5 / float(textureSize(uTrail, 0).x);
    vec2 g = vec2(trailH(uv + vec2(e, 0.)) - trailH(uv - vec2(e, 0.)), trailH(uv + vec2(0., e)) - trailH(uv - vec2(0., e)));
    N = normalize(N - vec3(g.x, 0., g.y) * .0014 / e * tk);
    groove = texture2D(uTrail, uv).r * tk;
  }

  // Rock faces: layered sediment, seen from the side.
  float strata = 0.;
  if (rock > .001) {
    vec3 b = abs(N0);
    vec4 tx = texture2D(uNoise, vW.zy * vec2(.03, .055)), tz = texture2D(uNoise, vW.xy * vec2(.03, .055));
    vec4 t = mix(tz, tx, sat(b.x / (b.x + b.z + 1e-3)));
    vec4 t2 = mix(texture2D(uNoise, vW.xy * .17), texture2D(uNoise, vW.zy * .17), sat(b.x / (b.x + b.z + 1e-3)));
    float ph = vW.y * .85 + t.r * 7. + nA.r * 5.;
    strata = .5 + .5 * sin(ph);
    vec3 w = b * b, soft, web, soft2, web2;
    w /= w.x + w.y + w.z;
    triSlope(vW * .042, w, soft, web);
    triSlope(vW * .17, w, soft2, web2);
    float fine = 1. - smoothstep(50., 240., dist);
    vec3 relief = soft * .07 + soft2 * .06 * fine + cos(ph) * .17 * (vec3(0., .85, 0.) + .3 * soft);
    N = normalize(mix(N, tilt(N0, relief * (1. - smoothstep(160., 620., dist))), rock));
    strata = strata * .55 + mix(.5, t2.r, .35 + .65 * fine) * .45;
  }

  float macro = sat(nA.r * .75 + nB.r * .35 - .05);
  vec3 alb = mix(uSandB, uSandA, macro);
  alb *= .93 + .14 * r1.b * near * calm;
  vec3 rockCol = mix(uSandB * vec3(.42, .43, .52), uSandA * vec3(.72, .66, .68), strata);
  alb = mix(alb, rockCol, rock);
  alb *= 1. - .4 * groove;

  float sea = seaK(vW);
  float lit = 1. - uDark;
  float sh = terrainShadow(sf.z, 0.) * lit;
  // The ground casts nothing into the shadow map, so shadows may start right at the feet of things.
  if (sh > .01) sh *= shadowAt(vW, .02);
  float ndl = dot(N, L);
  float back = pow(sat(dot(-V, L)), 4.) * .3;
  vec3 direct = uLightCol * (sat(ndl * .95 + .05) + back * sat(ndl * 2. + .6)) * sh;
  float under = underfoot(vW);
  direct *= mix(1., under, .5);
  float ao = mix(.22, 1., sf.w) * under;
  vec3 amb = mix(uAmbGround, uAmbSky, N.y * .5 + .5) * ao;
  amb += uAmbSky * (.35 + .3 * rock) * sat(dot(N, normalize(vec3(uMoonDir.x, .25, uMoonDir.z)))) * ao * lit;
  vec3 col = alb * (direct + amb + pointLights(vW, N));

  // Mother-of-pearl sheen: the floor remembers what it was made of.
  float nv = sat(dot(N, V));
  vec3 H = normalize(L + V);
  float fres = pow(1. - nv, 4.);
  vec3 pearl = .5 + .5 * cos(6.2831 * (vec3(0., .33, .67) + nv * 1.5 + nB.r * .8 + dot(N, H) * .6));
  col += (uLightCol * sh * .5 + uAmbSky * .3) * (.3 + .7 * pearl) * (fres * .34 + pow(sat(dot(N, H)), 26.) * .16) * (1. - rock * .8);

  // Glitter: random facets, rescaled with distance so each stays about a pixel wide.
  if (dist < 260. && rock < .9) {
    float lod = max(log2(dist * .42), 0.), l0 = floor(lod), lf = lod - l0;
    vec3 g0 = textureLod(uWhite, xz * .66 / exp2(l0), 0.).rgb - .5, g1 = textureLod(uWhite, xz * .66 / exp2(l0 + 1.), 0.).rgb - .5;
    float a = smoothstep(.991, .999, dot(normalize(N + g0 * 1.7), H)), b = smoothstep(.991, .999, dot(normalize(N + g1 * 1.7), H));
    float lobe = pow(sat(dot(N0, H)), 9.);
    col += (uLightCol * sh * 2.6 + uAmbSky * .5 * lit) * mix(a, b, lf) * lobe * (1. - rock) * (1. - sea) * (1. - smoothstep(120., 260., dist));
  }

  if (sea > .001) {
    float c = caustics(xz * .085 + L.xz / L.y * vW.y * .085);
    col = mix(col, col * vec3(.62, 1.02, 1.06), sea);
    col += alb * (uSeaLit * .3 + uLightCol * .32) * c * sea * sat(N.y * 1.2) * mix(1., .55, uDark) * (.1 + .9 * max(sh, uDark));
  }
  // Shoreline where a remembered sphere touches the ground.
  for (int i = 0; i < NZONE; i++) {
    if (i >= uZoneN) break;
    float r = uZone[i].w, d = distance(vW, uZone[i].xyz) - r + (nC.r - .5) * 1.4 + sin(uTime * .9 + nB.r * 20.) * .25;
    col += uSeaLit * (smoothstep(.55, 0., abs(d)) * .9 + smoothstep(3.2, 0., abs(d + 2.)) * .16) * smoothstep(0., 4., r);
  }

  col += waveGlow(vW, nB.r) * (.55 + .45 * alb);
  col = applySea(applyFog(col, vW), vW);
  gl_FragColor = vec4(col, 1.);
}`,
    });
    const full = gridGeometry(0), ring = gridGeometry(N / 4 - 2);
    for (let l = 0; l < LEVELS; l++) {
      const m = new THREE.Mesh(l ? ring : full, mat);
      m.frustumCulled = false;
      m.scale.set(2 ** l, 1, 2 ** l);
      m.matrixAutoUpdate = false;
      this.group.add(m);
    }
  }

  update(cam: THREE.Vector3, player: THREE.Vector3) {
    this.uFocus.value.set(cam.x, cam.z);
    this.uTrailP.value.set(player.x, player.z);
    this.group.children.forEach((m, l) => {
      const step = 2 ** (l + 1);
      m.position.set(Math.round(cam.x / step) * step, 0, Math.round(cam.z / step) * step);
      m.updateMatrix();
    });
  }
}
