import * as THREE from 'three';
import type { Input } from './input';
import { clamp, damp, dampAngle, lerp, smooth } from './math';
import type { Player } from './player';
import { groundAt } from './world/height';

/** A guided shot that borrows the camera from the player for a moment. */
interface Shot { pos: THREE.Vector3; look: THREE.Vector3; fov: number; weight: number }

export class CameraRig {
  yaw = 0;
  pitch = -0.12;
  private dist = 6;
  private fov = 56;
  private focus = new THREE.Vector3();
  private floor = -1e9;
  private dip = 0;
  private shake = 0;
  readonly shot: Shot = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 50, weight: 0 };
  private q = new THREE.Quaternion();
  private m = new THREE.Matrix4();
  private p = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  constructor(readonly cam: THREE.PerspectiveCamera) {}

  snap(player: Player, yaw = player.yaw) {
    this.yaw = yaw;
    this.pitch = -0.12;
    this.focus.copy(player.pos);
    this.floor = -1e9;
  }
  bump(k: number) { this.dip = Math.min(0.9, this.dip + k); }
  rumble(k: number) { this.shake = Math.max(this.shake, k); }

  update(dt: number, player: Player, input: Input, time: number) {
    const sp = player.speed;
    this.yaw -= input.lookX;
    this.pitch = clamp(this.pitch - input.lookY, -1.15, 0.85);
    input.lookX = input.lookY = 0;

    // Drift behind the traveler when the player is not steering the view.
    const auto = smooth(1.1, 2.6, input.lookIdle) * smooth(2, 7, sp);
    if (auto > 0) {
      const behind = Math.atan2(-player.vel.x, -player.vel.z);
      const off = Math.abs(Math.atan2(Math.sin(behind - this.yaw), Math.cos(behind - this.yaw)));
      const rate = (0.55 + 1.5 * player.slide + 0.5 * player.glide) * auto * (1 - smooth(2.1, 2.9, off));
      this.yaw = dampAngle(this.yaw, behind, rate, dt);
      const slope = Math.atan2(player.vel.y, Math.max(sp, 4));
      const rest = -0.13 + clamp(slope, -0.6, 0.35) * (player.mode === 'ground' ? 0.55 : 0.22);
      this.pitch = damp(this.pitch, rest, 0.9 * auto, dt);
    }

    const fast = smooth(9, 25, sp);
    const wantDist = 5.6 + 2.2 * player.slide * fast + 2.6 * player.glide + 1.7 * player.swim + 1.2 * fast;
    this.dist = damp(this.dist, wantDist, 2, dt);
    this.fov = damp(this.fov, 56 + 13 * fast + 3 * player.glide, 2.4, dt);
    this.dip = damp(this.dip, 0, 7, dt);
    this.shake = damp(this.shake, 0, 2.2, dt);

    const f = this.focus;
    f.x = damp(f.x, player.pos.x, 16, dt);
    f.z = damp(f.z, player.pos.z, 16, dt);
    f.y = damp(f.y, player.pos.y - this.dip, player.mode === 'ground' ? 11 : 14, dt);
    // At speed, exponential smoothing would lag metres behind; pull the focus along.
    f.x += (player.pos.x - f.x) * fast * 0.6;
    f.z += (player.pos.z - f.z) * fast * 0.6;

    const cp = Math.cos(this.pitch);
    const dir = this.p.set(Math.sin(this.yaw) * cp, -Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    const eye = 1.45;
    // Shorten the boom where the ground rises between the eye and the traveler.
    let d = this.dist;
    for (let i = 1; i <= 6; i++) {
      const t = (this.dist * i) / 6;
      const y = f.y + eye + dir.y * t, g = groundAt(f.x + dir.x * t, f.z + dir.z * t) + 0.35;
      if (y < g - 1.4) {
        d = Math.max(1.8, t - this.dist / 6);
        break;
      }
    }
    const c = this.cam;
    c.position.set(f.x + dir.x * d, f.y + eye + dir.y * d, f.z + dir.z * d);
    const g = groundAt(c.position.x, c.position.z) + 0.5;
    this.floor = this.floor < -1e8 ? g : damp(this.floor, g, 14, dt);
    c.position.y = Math.max(c.position.y, this.floor, g - 0.15, player.waterFloor + 0.6);
    const side = 0.35 * player.carve;
    this.m.lookAt(c.position, this.p.set(f.x, f.y + eye + 0.25, f.z), this.up);
    c.quaternion.setFromRotationMatrix(this.m);
    c.rotateZ(-side * 0.16 * fast);
    const j = this.shake * 0.018 + fast * player.slide * 0.0022;
    if (j > 1e-4) {
      c.rotateX(j * Math.sin(time * 41));
      c.rotateY(j * Math.sin(time * 33 + 2));
    }

    let fov = this.fov;
    const w = this.shot.weight;
    if (w > 0.0005) {
      const k = w * w * (3 - 2 * w);
      this.m.lookAt(this.shot.pos, this.shot.look, this.up);
      this.q.setFromRotationMatrix(this.m);
      c.position.lerp(this.shot.pos, k);
      c.quaternion.slerp(this.q, k);
      c.position.y = Math.max(c.position.y, groundAt(c.position.x, c.position.z) + 0.5);
      fov = lerp(fov, this.shot.fov, k);
    }
    // Keep the composition on tall screens.
    if (c.aspect < 1) fov = (2 * Math.atan(Math.tan((fov * Math.PI) / 360) * lerp(1.35, 1, c.aspect)) * 180) / Math.PI;
    c.fov = fov;
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
  }
}
