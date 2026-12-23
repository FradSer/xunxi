import * as THREE from 'three';
import { clamp, smooth } from '../math';
import { MAX_ZONES, U, material } from '../shared';

interface Zone { c: THREE.Vector3; r: number; full: number; age: number; time: number; closing: boolean; mesh: THREE.Mesh }

/** Spheres where the sea remembers itself. Everything inside swims, blooms and glows. */
export class Zones {
  readonly group = new THREE.Group();
  readonly list: Zone[] = [];
  private geo = new THREE.IcosahedronGeometry(1, 24);
  private mat = material({
    blend: 'add',
    side: THREE.DoubleSide,
    vertex: /* glsl */ `
varying vec3 vW, vN;
void main() {
  float r = modelMatrix[0][0];
  vec3 n = normalize(position);
  float w = sin(n.x * 9. + uTime * .9) * sin(n.y * 8. - uTime * .7) * sin(n.z * 9. + uTime * .6);
  vW = modelMatrix[3].xyz + n * (r + w * min(.7, r * .02));
  vN = n;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.);
}`,
    fragment: /* glsl */ `
varying vec3 vW, vN;
void main() {
  vec3 V = normalize(cameraPosition - vW), N = normalize(vN);
  float nv = sat(abs(dot(N, V)));
  float fr = pow(1. - nv, 3.);
  // Projected from the lower pole, which lies underground: no seam in sight.
  vec2 uv = N.xz / (1.08 + N.y) * 2.;
  float c = caustics(uv * .9) * .6 + caustics(uv * .37 + 2.) * .5;
  float gy = vW.y - terrainH(vW.xz);
  float shore = exp(-abs(gy) * .9) * .5;
  float top = smoothstep(-.1, .9, N.y);
  vec3 H = normalize(uLightDir + V);
  float sp = pow(abs(dot(N, H)), 160.) * 2.2;
  vec3 col = uSeaLit * (fr * .5 + c * (.05 + .2 * top + .3 * fr) + shore) + uLightCol * sp;
  float far = exp(-distance(cameraPosition, vW) * .0011);
  gl_FragColor = vec4(col * far * .8, 1.);
}`,
  });

  /** Opens a sphere that grows to `radius` in about `time` seconds. */
  open(c: THREE.Vector3, radius: number, time = 3.2) {
    if (this.list.length >= MAX_ZONES) this.list.splice(0, 1)[0].mesh.removeFromParent();
    const mesh = new THREE.Mesh(this.geo, this.mat);
    mesh.position.copy(c);
    mesh.scale.setScalar(0.01);
    mesh.renderOrder = 30;
    this.group.add(mesh);
    this.list.push({ c: c.clone(), r: 0.01, full: radius, age: 0, time, closing: false, mesh });
  }
  clear() {
    this.list.length = 0;
    this.group.clear();
    U.uZoneN.value = 0;
  }
  /** Lets go of spheres left far behind. */
  release(s: number) {
    for (const z of this.list) if (s > -z.c.z + z.full + 260) z.closing = true;
  }

  update(dt: number) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const z = this.list[i];
      z.age += dt;
      if (z.closing) {
        z.r -= z.full * dt * 0.4;
        if (z.r <= 0.1) {
          z.mesh.removeFromParent();
          this.list.splice(i, 1);
          continue;
        }
      } else {
        const t = clamp(z.age / z.time);
        z.r = z.full * (1 - Math.pow(1 - t, 3)) + Math.sin(z.age * 0.7) * 0.35 * t;
      }
      z.mesh.scale.setScalar(Math.max(0.01, z.r));
    }
    U.uZoneN.value = this.list.length;
    this.list.forEach((z, i) => U.uZone.value[i].set(z.c.x, z.c.y, z.c.z, z.r));
  }

  /** Same falloff as seaK() in the shaders. */
  at(p: THREE.Vector3) {
    let k = p.y < U.uWater.value ? 1 : 0;
    for (const z of this.list) k = Math.max(k, 1 - smooth(z.r - 1.2 - z.r * 0.04, z.r, z.c.distanceTo(p)));
    return k;
  }
}
