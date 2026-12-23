import * as THREE from 'three';
import { REACH, stanceShare, stepLength } from './gait';
import { clamp, damp, lerp, smooth } from './math';
import { WALK, type Player } from './player';
import { U } from './shared';

const THIGH = 0.27, SHIN = 0.27, HIP = 0.56;
/** Height of the ankle over the sole, and distance from the ankle to the ball of the foot. */
const ANKLE = 0.03, BALL = 0.085;
/** How far a foot presses into the sand. */
const SINK = 0.028;

interface Leg {
  hip: THREE.Group;
  knee: THREE.Group;
  ankle: THREE.Group;
  /** where the sole is, in the world */
  sole: THREE.Vector3;
  /** what is left of the way from the last pose to the present one */
  rest: THREE.Vector3;
}
/** Joint angles for the times when the feet do not touch anything. */
export type Loose = (i: number) => { hip: number; knee: number };

const enum On { Air, Walk, Slide, Stand, Sit }

/** Two legs that reach for the ground: a planted foot stays where it is while the body passes over it. */
export class Legs {
  /** height and depth of knee and ankle in the frame of the hips, so the robe can drape over them */
  readonly bones = [new THREE.Vector4(HIP - THIGH, 0, ANKLE, 0), new THREE.Vector4(HIP - THIGH, 0, ANKLE, 0)];
  private legs: Leg[] = [];
  private on = On.Air;
  /** which foot is settling while standing, -1 for none */
  private turn = -1;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();

  constructor(private hips: THREE.Group, mat: THREE.Material) {
    const thigh = new THREE.CylinderGeometry(0.05, 0.039, THIGH + 0.01, 10).translate(0, -THIGH / 2, 0);
    const shin = new THREE.CylinderGeometry(0.039, 0.027, SHIN, 10).translate(0, -SHIN / 2, 0);
    const ball = new THREE.SphereGeometry(0.05, 10, 8), cap = new THREE.SphereGeometry(0.039, 10, 8);
    const foot = new THREE.SphereGeometry(0.05, 12, 9).scale(0.86, 0.62, 1.7).translate(0, ANKLE * 0.03, -0.027);
    for (const side of [-1, 1]) {
      const hip = new THREE.Group(), knee = new THREE.Group(), ankle = new THREE.Group();
      hip.position.set(side * 0.075, HIP, 0);
      // Swing first, then sideways: the leg bends in its own plane.
      hip.rotation.order = 'ZXY';
      knee.position.y = -THIGH;
      ankle.position.y = -SHIN;
      hip.add(new THREE.Mesh(ball, mat), new THREE.Mesh(thigh, mat), knee);
      knee.add(new THREE.Mesh(cap, mat), new THREE.Mesh(shin, mat), ankle);
      ankle.add(new THREE.Mesh(foot, mat));
      hips.add(hip);
      this.legs.push({ hip, knee, ankle, sole: new THREE.Vector3(), rest: new THREE.Vector3() });
    }
  }

  reset() { this.on = On.Air; }

  /** `grade` is the slope of the ground along the heading, `lean` the forward lean of the body. */
  pose(dt: number, p: Player, sit: number, grade: number, lean: number, loose: Loose) {
    const on = p.mode !== 'ground' ? On.Air : sit > 0.5 ? On.Sit : p.walking ? On.Walk : p.slide > 0.5 ? On.Slide : On.Stand;
    const fresh = on !== this.on;
    this.on = on;
    this.hips.updateWorldMatrix(true, false);
    this.legs.forEach((leg, i) => {
      if (on === On.Air) this.dangle(leg, dt, loose(i));
      else {
        const goal = this.a, heel = this.goal(p, on, i, goal);
        if (fresh) leg.rest.subVectors(leg.sole, goal).clampLength(0, 0.6);
        this.settle(leg, i, on, dt);
        leg.sole.copy(goal).add(leg.rest);
        this.reach(leg, p.yaw, Math.atan(grade), heel, lean);
      }
      U.uFeet.value[i].set(leg.sole.x, leg.sole.y, leg.sole.z, 0);
      const a = leg.hip.rotation.x, b = a + leg.knee.rotation.x, ky = HIP - THIGH * Math.cos(a), kz = -THIGH * Math.sin(a);
      this.bones[i].set(ky, kz, ky - SHIN * Math.cos(b), kz - SHIN * Math.sin(b));
    });
  }

  /** Where the sole belongs. Returns how far the heel is raised, in radians. */
  private goal(p: Player, on: On, i: number, out: THREE.Vector3) {
    const press = p.waterFloor > -1e8 || p.onLedge ? 0 : SINK;
    if (on === On.Walk) {
      const sp = p.speed, run = clamp(sp / WALK), share = stanceShare(sp);
      const c = (p.gait - i) / 2, u = c - Math.floor(c);
      if (u < share) {
        const t = u / share;
        out.copy(p.prints[i]).y -= press * smooth(0, 0.3, t);
        return 0.95 * run * smooth(0.55, 1, t);
      }
      const t = (u - share) / (1 - share);
      p.footAt(i, REACH + (1 - u) * 2 * stepLength(sp), this.b);
      out.copy(p.prints[i]).y -= press * (1 - smooth(0, 0.2, t));
      out.lerp(this.b, lerp(t, smooth(0, 1, t), 0.6));
      // Kicked up behind, carried low to the front.
      out.y += lerp(0.05, 0.17, run) * Math.sin(Math.PI * t) * (1 + 0.5 * Math.cos(Math.PI * t));
      return run * (t < 0.2 ? lerp(0.95, 1.25, t / 0.2) : lerp(1.25, -0.2, smooth(0.2, 0.85, t)));
    }
    if (on === On.Slide) p.footAt(i, i ? 0.3 : -0.04, out).y -= press * 1.4;
    else if (on === On.Sit) p.footAt(i, i ? 0.47 : 0.42, out);
    else p.footAt(i, i ? 0.02 : -0.02, out).y -= press * 0.7;
    return on === On.Slide && !i ? 0.35 : 0;
  }

  /** Eases a foot from the pose before a change into the new one. Standing, one foot moves at a time. */
  private settle(leg: Leg, i: number, on: On, dt: number) {
    const r = leg.rest;
    if (on !== On.Stand) {
      r.multiplyScalar(Math.exp(-15 * dt));
      return;
    }
    const far = this.legs.map((l) => Math.hypot(l.rest.x, l.rest.z));
    if (this.turn < 0 || far[this.turn] < 0.015) this.turn = Math.max(...far) < 0.03 ? -1 : far[0] > far[1] ? 0 : 1;
    r.y *= Math.exp(-20 * dt);
    if (this.turn !== i) return;
    const k = Math.exp(-13 * dt);
    r.x *= k;
    r.z *= k;
    r.y = Math.max(r.y, Math.min(0.05, far[i] * 0.3));
  }

  /** Bends hip and knee so that the foot stands on `leg.sole`. */
  private reach(leg: Leg, yaw: number, slope: number, heel: number, lean: number) {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw), cs = Math.cos(slope), ss = Math.sin(slope), ch = Math.cos(heel), sh = Math.sin(heel);
    // The foot turns on its ball, so a raised heel carries the ankle up and forward.
    const along = BALL * (1 - ch) + ANKLE * sh, up = BALL * sh + ANKLE * ch;
    const f = along * cs - up * ss;
    const v = this.b.set(leg.sole.x + fx * f, leg.sole.y + along * ss + up * cs, leg.sole.z + fz * f);
    this.hips.worldToLocal(v).sub(leg.hip.position);
    const down = Math.hypot(v.x, v.y), d = clamp(Math.hypot(down, v.z), 0.12, (THIGH + SHIN) * 0.998);
    const bend = Math.PI - Math.acos(clamp((THIGH ** 2 + SHIN ** 2 - d * d) / (2 * THIGH * SHIN), -1, 1));
    const swing = Math.atan2(-v.z, down) + Math.acos(clamp((THIGH ** 2 + d * d - SHIN ** 2) / (2 * THIGH * d), -1, 1));
    leg.hip.rotation.set(swing, 0, Math.atan2(v.x, -v.y));
    leg.knee.rotation.x = -bend;
    leg.ankle.rotation.x = slope - heel - (swing - bend - lean);
  }

  private dangle(leg: Leg, dt: number, a: { hip: number; knee: number }) {
    leg.hip.rotation.x = damp(leg.hip.rotation.x, a.hip, 14, dt);
    leg.hip.rotation.z = damp(leg.hip.rotation.z, 0, 14, dt);
    leg.knee.rotation.x = damp(leg.knee.rotation.x, a.knee, 14, dt);
    leg.ankle.rotation.x = damp(leg.ankle.rotation.x, -0.5, 10, dt);
    leg.ankle.updateWorldMatrix(true, false);
    leg.ankle.localToWorld(leg.sole.set(0, -ANKLE, 0));
  }
}
