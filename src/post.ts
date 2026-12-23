import * as THREE from 'three';
import { GRADE } from './moods';
import { U } from './shared';

const VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const LEVELS = 6;

/** HDR scene target, wide soft bloom, light shafts from the moon, and the final grade. */
export class Post {
  readonly scene: THREE.WebGLRenderTarget;
  private mips: THREE.WebGLRenderTarget[] = [];
  private ups: THREE.WebGLRenderTarget[] = [];
  private shaft: THREE.WebGLRenderTarget;
  private shaft2: THREE.WebGLRenderTarget;
  private mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private pre: THREE.ShaderMaterial;
  private down: THREE.ShaderMaterial;
  private up: THREE.ShaderMaterial;
  private shaftPre: THREE.ShaderMaterial;
  private shaftBlur: THREE.ShaderMaterial;
  readonly final: THREE.ShaderMaterial;
  private v = new THREE.Vector3();
  bloom = 1;

  constructor(samples: number) {
    const half = { type: THREE.HalfFloatType, depthBuffer: false } as const;
    this.scene = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples });
    this.scene.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
    for (let i = 0; i < LEVELS; i++) {
      this.mips.push(new THREE.WebGLRenderTarget(4, 4, half));
      this.ups.push(new THREE.WebGLRenderTarget(4, 4, half));
    }
    this.shaft = new THREE.WebGLRenderTarget(4, 4, half);
    this.shaft2 = new THREE.WebGLRenderTarget(4, 4, half);
    const mat = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false });

    const DOWN = /* glsl */ `
varying vec2 vUv; uniform sampler2D tex; uniform vec2 px;
vec3 S(vec2 o) { return min(texture2D(tex, vUv + o * px).rgb, vec3(24.)); }
vec3 down() {
  return S(vec2(0.)) * .125
    + (S(vec2(-1., -1.)) + S(vec2(1., -1.)) + S(vec2(-1., 1.)) + S(vec2(1., 1.))) * .125
    + (S(vec2(-2., 0.)) + S(vec2(2., 0.)) + S(vec2(0., -2.)) + S(vec2(0., 2.))) * .0625
    + (S(vec2(-2., -2.)) + S(vec2(2., -2.)) + S(vec2(-2., 2.)) + S(vec2(2., 2.))) * .03125;
}`;
    this.pre = mat(DOWN + /* glsl */ `
void main() {
  vec3 c = down();
  float l = max(c.r, max(c.g, c.b));
  gl_FragColor = vec4(c * (smoothstep(.72, 2., l) * .95 + .05), 1.);
}`, { tex: { value: null }, px: { value: new THREE.Vector2() } });
    this.down = mat(DOWN + 'void main() { gl_FragColor = vec4(down(), 1.); }', { tex: { value: null }, px: { value: new THREE.Vector2() } });
    this.up = mat(/* glsl */ `
varying vec2 vUv; uniform sampler2D tex, base; uniform vec2 px; uniform float k;
void main() {
  vec3 c = texture2D(tex, vUv).rgb * 4.;
  for (int i = 0; i < 4; i++) {
    float a = float(i) * 1.5708;
    vec2 d = vec2(cos(a), sin(a));
    c += texture2D(tex, vUv + d * px).rgb * 2. + texture2D(tex, vUv + (d + vec2(-d.y, d.x)) * px).rgb;
  }
  gl_FragColor = vec4(texture2D(base, vUv).rgb + c / 16. * k, 1.);
}`, { tex: { value: null }, base: { value: null }, px: { value: new THREE.Vector2() }, k: { value: 0.9 } });
    this.shaftPre = mat(/* glsl */ `
varying vec2 vUv; uniform sampler2D tex, depth; uniform vec2 sun; uniform float aspect;
void main() {
  float sky = step(.99999, texture2D(depth, vUv).r);
  vec3 c = min(texture2D(tex, vUv).rgb, vec3(3.));
  vec2 d = (vUv - sun) * vec2(aspect, 1.);
  gl_FragColor = vec4(c * sky * smoothstep(.75, .05, length(d)), 1.);
}`, { tex: { value: null }, depth: { value: null }, sun: { value: new THREE.Vector2() }, aspect: { value: 1 } });
    this.shaftBlur = mat(/* glsl */ `
varying vec2 vUv; uniform sampler2D tex; uniform vec2 sun; uniform float len;
void main() {
  vec2 d = (sun - vUv) * len / 10.;
  vec3 c = vec3(0.); vec2 u = vUv; float w = 1., t = 0.;
  for (int i = 0; i < 10; i++) { c += texture2D(tex, u).rgb * w; t += w; w *= .92; u += d; }
  gl_FragColor = vec4(c / t, 1.);
}`, { tex: { value: null }, sun: { value: new THREE.Vector2() }, len: { value: 0.5 } });

    this.final = mat(/* glsl */ `
varying vec2 vUv;
uniform sampler2D tex, bloomT, shaftT;
uniform float bloomK, shaftK, time, exposure, sat, wet, white, black, speed;
uniform vec3 lift, gain;
vec3 curve(vec3 x) {
  // Filmic shoulder with a gentle toe.
  x = max(x, 0.);
  return (x * (2.43 * x + .04)) / (x * (2.36 * x + .62) + .12);
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 uv = vUv, c = uv - .5;
  uv += wet * vec2(sin(uv.y * 17. + time * 1.6), cos(uv.x * 13. + time * 1.3)) * .0016;
  float r2 = dot(c, c);
  vec2 ab = c * r2 * (.0045 + .012 * speed);
  vec3 col = vec3(texture2D(tex, uv - ab).r, texture2D(tex, uv).g, texture2D(tex, uv + ab).b);
  // A flash spreads from whatever is bright before it covers the picture.
  col += texture2D(bloomT, uv).rgb * bloomK * (1. + white * 26.);
  col += texture2D(shaftT, uv).rgb * shaftK;
  col *= exposure * (1. + white * 2.);
  float l = dot(col, vec3(.2126, .7152, .0722));
  col = mix(vec3(l), col, sat);
  // Split tone: cool, coloured shadows against warm or pale lights.
  float t = smoothstep(0., .55, l);
  col *= mix(mix(vec3(1.), lift * 1.75, .3), gain, t);
  col = curve(col * .82);
  col *= 1. - r2 * .62;
  col = mix(col, vec3(1., .995, .985), smoothstep(.7, 1., white));
  col *= 1. - black;
  col = mix(col * 12.92, 1.055 * pow(max(col, 1e-5), vec3(1. / 2.4)) - .055, step(.0031308, col));
  col += (hash(gl_FragCoord.xy + fract(time) * 61.) - .5) * (1.6 / 255. + .012 * (1. - white));
  gl_FragColor = vec4(col, 1.);
}`, {
      tex: { value: null }, bloomT: { value: null }, shaftT: { value: null },
      bloomK: { value: 0.09 }, shaftK: { value: 0 }, time: U.uTime,
      exposure: GRADE.exposure, sat: GRADE.sat, lift: GRADE.lift, gain: GRADE.gain,
      wet: { value: 0 }, white: { value: 0 }, black: { value: 0 }, speed: { value: 0 },
    });
    this.mesh.frustumCulled = false;
  }

  setSize(w: number, h: number) {
    this.scene.setSize(w, h);
    let a = w, b = h;
    for (let i = 0; i < LEVELS; i++) {
      a = Math.max(2, Math.ceil(a / 2));
      b = Math.max(2, Math.ceil(b / 2));
      this.mips[i].setSize(a, b);
      this.ups[i].setSize(a, b);
    }
    this.shaft.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
    this.shaft2.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
  }

  private pass(r: THREE.WebGLRenderer, m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) {
    this.mesh.material = m;
    r.setRenderTarget(to);
    r.render(this.mesh, this.cam);
  }

  render(r: THREE.WebGLRenderer, cam: THREE.PerspectiveCamera) {
    let src: THREE.WebGLRenderTarget = this.scene;
    for (let i = 0; i < LEVELS; i++) {
      const m = i ? this.down : this.pre;
      m.uniforms.tex.value = src.texture;
      m.uniforms.px.value.set(1 / src.width, 1 / src.height);
      this.pass(r, m, this.mips[i]);
      src = this.mips[i];
    }
    let low = this.mips[LEVELS - 1];
    for (let i = LEVELS - 2; i >= 0; i--) {
      this.up.uniforms.tex.value = low.texture;
      this.up.uniforms.base.value = this.mips[i].texture;
      this.up.uniforms.px.value.set(1 / low.width, 1 / low.height);
      this.pass(r, this.up, this.ups[i]);
      low = this.ups[i];
    }
    // Shafts fade out as the moon leaves the frame.
    this.v.copy(U.uMoonDir.value).transformDirection(cam.matrixWorldInverse);
    const facing = Math.max(0, Math.min(1, (-this.v.z - 0.35) / 0.4));
    const k = facing * (1 - U.uDark.value * 0.7);
    if (k > 0.01) {
      this.v.copy(U.uMoonDir.value).multiplyScalar(1000).add(cam.position).project(cam);
      const sun = this.shaftPre.uniforms.sun.value.set(this.v.x * 0.5 + 0.5, this.v.y * 0.5 + 0.5);
      this.shaftPre.uniforms.tex.value = this.mips[0].texture;
      this.shaftPre.uniforms.depth.value = this.scene.depthTexture;
      this.shaftPre.uniforms.aspect.value = this.scene.width / this.scene.height;
      this.pass(r, this.shaftPre, this.shaft);
      this.shaftBlur.uniforms.sun.value.copy(sun);
      this.shaftBlur.uniforms.tex.value = this.shaft.texture;
      this.shaftBlur.uniforms.len.value = 0.62;
      this.pass(r, this.shaftBlur, this.shaft2);
      this.shaftBlur.uniforms.tex.value = this.shaft2.texture;
      this.shaftBlur.uniforms.len.value = 0.1;
      this.pass(r, this.shaftBlur, this.shaft);
    }
    const f = this.final.uniforms;
    f.tex.value = this.scene.texture;
    f.bloomT.value = low.texture;
    f.shaftT.value = this.shaft.texture;
    f.shaftK.value = k * 0.34;
    f.bloomK.value = 0.085 * this.bloom;
    this.pass(r, this.final, null);
  }
}
