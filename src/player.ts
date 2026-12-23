import * as THREE from 'three';
import { REACH, SIDE, stanceShare, stepLength } from './gait';
import { clamp, damp, dampAngle, lerp, smooth } from './math';
import { corridorCenter, corridorHalf, normalAt } from './world/height';
import type { Solids } from './world/solids';

export type Mode = 'ground' | 'air' | 'swim';

export interface Intent { right: number; forward: number; jump: boolean; jumpPressed: boolean }

export interface PlayerEvents {
  jump(): void;
  pulse(): void;
  land(impact: number): void;
  step(left: boolean): void;
  enterSea(): void;
  leaveSea(): void;
}

const GRAVITY = 19;
export const WALK = 6.2;

/** The long slope of chapter three is packed smooth. Everywhere else loose sand holds a foot. */
const packed = (s: number) => smooth(1470, 1570, s) * (1 - smooth(2400, 2520, s));

export class Player {
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly normal = new THREE.Vector3(0, 1, 0);
  yaw = 0;
  mode: Mode = 'ground';
  /** 0..1 blends used by animation, camera and sound */
  slide = 0;
  glide = 0;
  swim = 0;
  carve = 0;
  /** decays from 1 after each bell pulse */
  pulse = 0;
  pearls = 3;
  maxPearls = 3;
  airTime = 0;
  /** current sea influence at the chest */
  sea = 0;
  /** upward current applied while swimming (the returning tide) */
  current = 0;
  /** height of a walkable water surface, or -Infinity */
  waterFloor = -Infinity;
  onLedge = false;
  /** no side walls: the open sea of the ending */
  free = false;
  /** feet have lost their hold; `slide` follows with a short blend */
  private slipping = false;
  /** on foot and under way, not sliding */
  walking = false;
  /** steps taken, driven by distance; the left foot comes down on even counts */
  gait = 0;
  /** where each foot last came down, left first */
  readonly prints = [new THREE.Vector3(), new THREE.Vector3()] as const;
  private cooldown = 0;

  constructor(private solids: Solids, private seaAt: (p: THREE.Vector3) => number, private events: PlayerEvents) {}

  get speed() { return Math.hypot(this.vel.x, this.vel.z); }
  /** distance travelled along the journey */
  get s() { return -this.pos.z; }

  private groundY(x: number, z: number, y: number) {
    const g = this.solids.ground(x, z, y);
    this.onLedge = g.onLedge;
    if (this.waterFloor > g.y && y + 0.4 > this.waterFloor) {
      this.onLedge = true;
      return this.waterFloor;
    }
    return g.y;
  }

  /** Height a foot finds near the traveler. Over an edge it stays level with the body. */
  footing(x: number, z: number) {
    const y = this.pos.y, g = Math.max(this.solids.ground(x, z, y + 0.5).y, this.waterFloor < y + 0.4 ? this.waterFloor : -Infinity);
    return g < y - 0.45 ? y : g;
  }

  /** The spot for a foot `ahead` of the body, on the side of foot `i`. */
  footAt(i: number, ahead: number, out: THREE.Vector3) {
    const { pos, vel } = this, sp = this.walking ? this.speed : 0;
    const fx = sp > 0.1 ? vel.x / sp : -Math.sin(this.yaw), fz = sp > 0.1 ? vel.z / sp : -Math.cos(this.yaw);
    const side = i ? SIDE : -SIDE;
    out.x = pos.x + fx * ahead - fz * side;
    out.z = pos.z + fz * ahead + fx * side;
    out.y = this.footing(out.x, out.z);
    return out;
  }

  teleport(x: number, z: number, yaw = 0) {
    this.pos.set(x, 0, z);
    this.pos.y = this.groundY(x, z, 1e4);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.mode = 'ground';
    this.walking = this.slipping = false;
    this.slide = this.glide = this.swim = this.carve = 0;
  }

  update(dt: number, it: Intent, camYaw: number, camPitch: number) {
    const n = Math.max(1, Math.ceil(dt / 0.0112));
    const h = dt / n;
    if (it.jumpPressed) this.pressJump(camYaw, camPitch);
    for (let i = 0; i < n; i++) this.step(h, it, camYaw, camPitch);
    this.pulse = Math.max(0, this.pulse - dt * 1.7);
    this.cooldown -= dt;
  }

  private pressJump(camYaw: number, camPitch: number) {
    if (this.mode === 'ground') {
      this.mode = this.sea > 0.5 ? 'swim' : 'air';
      this.vel.y = Math.max(this.vel.y, 0) * 0.6 + (this.sea > 0.5 ? 5 : 8.4);
      this.airTime = 0;
      this.events.jump();
    } else if (this.mode === 'air' && this.pearls >= 1) {
      this.pearls -= 1;
      this.vel.y = Math.max(this.vel.y * 0.35, 0) + 9;
      this.vel.x -= Math.sin(this.yaw) * 2.4;
      this.vel.z -= Math.cos(this.yaw) * 2.4;
      this.pulse = 1;
      this.events.pulse();
    } else if (this.mode === 'swim' && this.cooldown <= 0) {
      const p = camPitch + 0.45, c = Math.cos(p);
      this.vel.x -= Math.sin(camYaw) * c * 4.5;
      this.vel.z -= Math.cos(camYaw) * c * 4.5;
      this.vel.y += Math.sin(p) * 4.5 + 2.2;
      this.pulse = 1;
      this.cooldown = 0.55;
      this.events.pulse();
    }
  }

  private step(dt: number, it: Intent, camYaw: number, camPitch: number) {
    const { pos, vel, normal } = this;
    const sy = Math.sin(camYaw), cy = Math.cos(camYaw);
    // Camera forward is (-sin, -cos); right is (cos, -sin).
    const wx = cy * it.right - sy * it.forward;
    const wz = -sy * it.right - cy * it.forward;
    const wish = Math.min(1, Math.hypot(wx, wz));

    const wasSea = this.sea > 0.5;
    this.sea = this.seaAt(pos);
    const inSea = this.sea > 0.5;
    if (inSea && !wasSea) this.events.enterSea();
    if (!inSea && wasSea) this.events.leaveSea();
    if (inSea && this.mode === 'air') this.mode = 'swim';
    if (!inSea && this.mode === 'swim') {
      this.mode = 'air';
      this.airTime = 0;
      if (vel.y > 1) vel.y += 2.5;
    }

    const g0 = this.groundY(pos.x, pos.z, pos.y + 0.6);
    if (this.onLedge) normal.set(0, 1, 0);
    else normalAt(pos.x, pos.z, normal);

    if (this.mode === 'ground') this.stepGround(dt, wx, wz, wish, g0);
    else if (this.mode === 'air') this.stepAir(dt, wx, wz, wish, it.jump);
    else this.stepSwim(dt, it, camYaw, camPitch, wish);

    this.solids.resolve(pos, 0.32, (nx, nz) => {
      const into = vel.x * nx + vel.z * nz;
      if (into < 0) {
        vel.x -= nx * into * 1.05;
        vel.z -= nz * into * 1.05;
      }
    });
    this.keepInside(dt);

    // Facing follows motion; while gliding or sliding slowly it follows intent.
    const sp = this.speed;
    if (sp > 0.6) this.yaw = dampAngle(this.yaw, Math.atan2(-vel.x, -vel.z), this.mode === 'swim' ? 4 : 9, dt);
    this.glide = damp(this.glide, this.mode === 'air' && it.jump && vel.y < 3 ? 1 : 0, this.mode === 'air' ? 5 : 9, dt);
    this.swim = damp(this.swim, this.mode === 'swim' ? 1 : 0, 4, dt);
    if (this.mode === 'ground') this.tread(dt);
    else this.walking = false;
    if (this.mode !== 'ground') this.slide = damp(this.slide, 0, this.mode === 'air' ? 1.2 : 5, dt);
  }

  private stepGround(dt: number, wx: number, wz: number, wish: number, g0: number) {
    const { pos, vel, normal } = this;
    const sin = Math.hypot(normal.x, normal.z);
    const dx = sin > 1e-4 ? normal.x / sin : 0, dz = sin > 1e-4 ? normal.z / sin : 0;
    let sp = this.speed;
    const down = vel.x * dx + vel.z * dz;

    const uphill = -(wx * dx + wz * dz) * sin;

    // Either the feet hold or they slip, nothing in between. Loose sand gives way on steep faces only,
    // later under a traveler who stands or climbs; packed sand lets go on any run downhill.
    const slick = packed(this.s);
    const steep = sin > lerp(uphill > 0.1 ? 0.62 : wish > 0.1 || sp > 3 ? 0.37 : 0.46, uphill > 0.1 ? 0.62 : 0.32, slick);
    if (!this.slipping) this.slipping = steep || sp > 10.5 || (slick > 0.5 && sin > 0.18 && down > 5);
    else if (!steep) this.slipping = sp > (sin > lerp(0.26, 0.12, slick) ? 2.5 : 8.5);
    this.slide = damp(this.slide, this.slipping ? (this.sea > 0.5 ? 0.35 : 1) : 0, this.slipping ? 8 : 6, dt);
    const sl = this.slide;

    const walk = WALK * clamp(1 - Math.max(0, uphill) * 1.5, 0.3, 1.05);
    const k = (1 - Math.exp(-(wish > 0.1 ? 9.5 : 13) * dt)) * (1 - sl);
    vel.x += (wx * walk - vel.x) * k;
    vel.z += (wz * walk - vel.z) * k;

    if (sl > 0.01) {
      const acc = GRAVITY * sin * normal.y * sl * dt;
      vel.x += dx * acc;
      vel.z += dz * acc;
      sp = this.speed;
      let turn = 0;
      if (wish > 0.1 && sp > 1.5) {
        const a = Math.atan2(vel.x * wz - vel.z * wx, vel.x * wx + vel.z * wz);
        turn = clamp(a * 1.3, -1, 1);
        if (Math.abs(a) > 2.2) {
          // Leaning back against the slope: brake.
          const b = Math.max(0, 1 - (9 * dt * sl) / sp);
          vel.x *= b;
          vel.z *= b;
        } else {
          const r = turn * 2 * sl * dt * wish, c = Math.cos(r), s = Math.sin(r);
          const vx = vel.x * c - vel.z * s;
          vel.z = (vel.x * s + vel.z * c) * (1 - Math.abs(r) * 0.22);
          vel.x = vx * (1 - Math.abs(r) * 0.22);
        }
      }
      this.carve = damp(this.carve, turn * sl, 6, dt);
      // Where the slope no longer feeds a slide, loose sand soon stops it.
      const grip = (1 - slick) * smooth(0.3, 0.1, sin) * (wish > 0.1 ? 4 : 8);
      const drag = (0.9 + 0.0078 * sp * sp + grip) * dt * sl;
      const f = Math.max(0, 1 - drag / Math.max(sp, 0.01));
      vel.x *= f;
      vel.z *= f;
    } else this.carve = damp(this.carve, 0, 6, dt);

    vel.y = -(normal.x * vel.x + normal.z * vel.z) / Math.max(normal.y, 0.2);
    sp = this.speed;
    const ballistic = g0 + (vel.y - GRAVITY * dt * 0.5) * dt;
    pos.x += vel.x * dt;
    pos.z += vel.z * dt;
    const g1 = this.groundY(pos.x, pos.z, g0 + 0.6);
    // Walking hugs the ground; a fast slide leaves it at sharp crests.
    const stick = 26 + 900 * (1 - smooth(9, 14, sp));
    if (g1 < ballistic - 0.5 * stick * dt * dt - 0.004 && (sp > 9 || g0 - g1 > 0.5)) {
      pos.y = ballistic;
      this.mode = this.sea > 0.5 ? 'swim' : 'air';
      this.airTime = 0;
      return;
    }
    pos.y = g1;
  }

  /** Counts steps by the distance covered and puts the feet down. */
  private tread(dt: number) {
    const sp = this.speed, set = !this.walking;
    this.walking = this.slide < 0.5 && sp > 0.5;
    if (!this.walking) return;
    if (set) {
      // Set off with one foot under the body and the other already on its way.
      this.gait = Math.floor(this.gait) + stanceShare(sp);
      this.prints.forEach((p, i) => this.footAt(i, 0, p));
    }
    const n = Math.floor(this.gait);
    this.gait += (sp * dt) / stepLength(sp);
    if (Math.floor(this.gait) === n) return;
    const i = (n + 1) % 2;
    this.footAt(i, REACH, this.prints[i]);
    this.events.step(i === 0);
  }

  private stepAir(dt: number, wx: number, wz: number, wish: number, held: boolean) {
    const { pos, vel, normal } = this;
    this.airTime += dt;
    const gl = this.glide;
    vel.y -= GRAVITY * (1 - 0.66 * gl) * dt;
    if (!held && vel.y > 4.5) vel.y -= GRAVITY * 0.7 * dt;
    const fall = -2.3;
    if (held && vel.y < fall) vel.y = damp(vel.y, fall, 5.5, dt);
    vel.y = Math.max(vel.y, -46);
    if (wish > 0.05) {
      const top = Math.max(9 + 4.2 * gl, Math.min(this.speed, 30));
      const k = 1 - Math.exp(-(1.1 + 1.2 * gl) * dt);
      vel.x += (wx * top - vel.x) * k;
      vel.z += (wz * top - vel.z) * k;
    } else {
      const f = Math.exp(-0.25 * dt);
      vel.x *= f;
      vel.z *= f;
    }
    pos.addScaledVector(vel, dt);
    const g = this.groundY(pos.x, pos.z, pos.y + Math.max(0.6, -vel.y * dt + 0.1));
    if (pos.y <= g && vel.y <= 6) {
      const impact = -vel.y;
      pos.y = g;
      if (this.onLedge) normal.set(0, 1, 0);
      else normalAt(pos.x, pos.z, normal);
      // Keep the motion along the slope, so landing on a downhill feeds the slide.
      const into = vel.dot(normal);
      if (into < 0) vel.addScaledVector(normal, -into);
      this.mode = 'ground';
      this.slide = Math.max(this.slide, smooth(9, 12, this.speed));
      this.events.land(impact);
    } else if (pos.y < g) pos.y = g;
  }

  private stepSwim(dt: number, it: Intent, camYaw: number, camPitch: number, wish: number) {
    const { pos, vel } = this;
    const p = clamp(camPitch + 0.2, -1.2, 1.2), c = Math.cos(p);
    const f = it.forward, r = it.right;
    const tx = (-Math.sin(camYaw) * c * f + Math.cos(camYaw) * r) * 8.6;
    const tz = (-Math.cos(camYaw) * c * f - Math.sin(camYaw) * r) * 8.6;
    let ty = Math.sin(p) * f * 8.6 - 0.35 + (it.jump ? 6.4 : 0) + this.current;
    if (this.current > 0) ty = Math.min(ty, 9.4);
    else if (wish < 0.05 && !it.jump) ty = -0.5;
    const k = 1 - Math.exp(-2.1 * dt);
    vel.x += (tx - vel.x) * k;
    vel.y += (ty - vel.y) * k;
    vel.z += (tz - vel.z) * k;
    pos.addScaledVector(vel, dt);
    this.airTime += dt;
    const g = this.groundY(pos.x, pos.z, pos.y + 0.6);
    if (pos.y <= g + 0.04) {
      pos.y = g;
      if (vel.y < 0) vel.y = 0;
      if (!it.jump && this.current <= 0) this.mode = 'ground';
    }
  }

  /** A soft wind keeps the traveler between the walls. */
  private keepInside(dt: number) {
    if (this.free) return;
    const { pos, vel } = this;
    const s = this.s;
    const off = pos.x - corridorCenter(s), lim = corridorHalf(s) + 46;
    const over = Math.abs(off) - lim;
    if (over > 0) {
      vel.x -= Math.sign(off) * over * 1.6 * dt;
      if (over > 14) pos.x -= Math.sign(off) * (over - 14) * Math.min(1, 3 * dt);
    }
    if (s < -34) {
      vel.z -= (-34 - s) * 3 * dt;
      if (s < -44) pos.z = 44;
    }
  }
}
