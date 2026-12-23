import * as THREE from 'three';
import type { Sound, Cue } from './audio';
import type { CameraRig } from './camera';
import type { Input } from './input';
import { clamp, damp, dampAngle, lerp, smooth } from './math';
import type { Player } from './player';
import type { Traveler } from './traveler';
import type { UI } from './ui';
import { U } from './shared';
import type { Lumens, SongRings } from './world/fx';
import { Spray } from './world/fx';
import { BOWL_S, CH, SEA_LEVEL, corridorCenter, groundAt } from './world/height';
import type { Jellies } from './world/life';
import { School, Whale } from './world/life';
import { BONE_WAVE } from './world/propmat';
import type { BellShell, Drop, Lamps } from './world/sites';
import { MOON, SKY_U, type Sky } from './world/sky';
import type { Water } from './world/water';
import type { Zones } from './world/zones';

export interface World {
  player: Player; rig: CameraRig; traveler: Traveler; input: Input; sound: Sound; ui: UI;
  zones: Zones; shells: BellShell[]; lamps: Lamps; drop: Drop; sky: Sky; water: Water;
  rings: SongRings; spray: Spray; lumens: Lumens; jellies: Jellies; tide: Jellies;
}

type Stage = 'title' | 'walk' | 'rising' | 'surface' | 'ended';
type ShotFn = (k: number, pos: THREE.Vector3, look: THREE.Vector3) => void;

export const CHAPTERS = ['浅滩', '珊瑚林', '鲸落', '海沟', '归汐'];
const STARTS = [1, 806, 1500, 2578, 3282];
const CUES: Cue[] = ['shoals', 'coral', 'fall', 'trench', 'bowl'];
const V = THREE.Vector3;
const BASIN = { c: new V(0, 84, -1240), r: 252 };
const MOON_HOME = MOON.pos.clone(), MOON_R = MOON.radius;

export class Story {
  stage: Stage = 'title';
  chapter = 0;
  /** 0..1 cross-fade to the night sea */
  surface = 0;
  white = 0;
  timeScale = 1;
  /** true while a guided shot holds the traveler still */
  held = false;
  readonly calf = new Whale();
  readonly mother = new Whale();
  readonly schools: School[];
  onEnd: () => void = () => {};
  onChapter: (c: number) => void = () => {};

  private t = 0;
  private timers: { at: number; fn: () => void }[] = [];
  private tweens: { t: number; dur: number; fn: (k: number) => void }[] = [];
  private shot: { t: number; dur: number; fn: ShotFn; fov: number; hold: boolean; lead: number } | null = null;
  private done = new Set<string>();
  private charge = 0;
  private replyAt = 0;
  private thread = { r: 1.2, k: 1, foot: 0 };
  private plaza = 0;
  private riseT = 0;
  private breachS = 0;
  private motherPath: ((dt: number) => void) | null = null;
  private spot = new V();
  private v = new V();
  private safe = new V(0, 0, 0);
  private callClock = 6;
  private jumps = 0;

  constructor(private w: World) {
    this.schools = [
      new School(150, 13, 0.62, 0.1), new School(170, 15, 0.66, 0.85), new School(150, 14, 0.6, 0.15), new School(190, 16, 0.7, 0.6),
      new School(260, 11, 0.62, 0.75), new School(320, 34, 1.0, 0.1), new School(280, 26, 0.9, 0.9),
    ];
    w.shells.forEach((sh, i) => this.schools[i].center.copy(sh.center).add(new V(0, 11, 0)));
  }

  // Helpers -----------------------------------------------------------------

  private after(sec: number, fn: () => void) { this.timers.push({ at: this.t + sec, fn }); }
  private tween(dur: number, fn: (k: number) => void) { this.tweens.push({ t: 0, dur, fn }); }
  private once(id: string) {
    if (this.done.has(id)) return false;
    this.done.add(id);
    return true;
  }
  /** Hands the camera to `fn` for `dur` seconds, blending in over `lead`. */
  private film(dur: number, fov: number, fn: ShotFn, lead = 1.3) { this.shot = { t: 0, dur, fn, fov, hold: true, lead }; }
  private ring(p: THREE.Vector3, reach: number, strength: number, speed = 26, warm = 1) { this.w.rings.sing(p, reach, strength, speed, warm); }

  private grantPearl() {
    const { player, spray, sound } = this.w;
    player.maxPearls = Math.min(8, player.maxPearls + 1);
    player.pearls = player.maxPearls;
    this.v.copy(player.pos).y += 1.3;
    spray.burst(Spray.Spark, this.v, 26, 2.4, 0.16, 1.3, 0.6, 0.9);
    sound.pick();
  }

  // Lifecycle ---------------------------------------------------------------

  /** Resets the world to the beginning of a chapter (1-based). */
  load(chapter: number, title = false) {
    const { player, rig, traveler, zones, shells, lamps, drop, water, sound, tide } = this.w;
    this.timers.length = this.tweens.length = 0;
    this.shot = null;
    this.done.clear();
    this.held = false;
    this.white = this.surface = this.riseT = this.plaza = this.jumps = 0;
    this.timeScale = 1;
    this.motherPath = null;
    this.mother.show = 0;
    zones.clear();
    U.uWater.value = -9999;
    water.chop.value = 0.3;
    BONE_WAVE.value.set(-1e4, 0);
    MOON.pos.copy(MOON_HOME);
    MOON.radius = MOON_R;
    SKY_U.uMoonFull.value = 1;
    this.thread = { r: 1.2, k: 1, foot: 0 };
    drop.size = 1;
    drop.stir = 0;
    tide.show = 0;
    lamps.lit.fill(0);
    U.uWaveP.value.forEach((p) => p.set(0, 0, 1, 0));
    const past = chapter <= 1 ? 0 : chapter === 2 ? 1 : 4;
    shells.forEach((s, i) => {
      s.awake = false;
      if (i < past) s.settle();
    });
    this.schools.forEach((s) => { s.target = 0; s.show = 0; });
    player.free = false;
    player.waterFloor = -Infinity;
    player.current = 0;
    player.maxPearls = 3 + past + (chapter >= 4 ? 1 : 0);
    player.pearls = player.maxPearls;
    const s = STARTS[chapter - 1];
    player.teleport(corridorCenter(s), -s);
    this.safe.copy(player.pos);
    rig.snap(player, chapter === 1 ? 0 : player.yaw);
    traveler.sit = title ? 1 : 0;
    traveler.reset(player);
    this.calf.size = [1.6, 1.6, 4.6, 9, 9][chapter - 1];
    this.calf.show = chapter > 1 ? 1 : 0;
    this.calf.place(this.v.copy(player.pos).add(new V(5, 5, -8)), 0);
    if (chapter >= 3) this.done.add('basin');
    if (chapter >= 4) this.done.add('plaza');
    this.chapter = title ? 0 : chapter;
    this.stage = title ? 'title' : 'walk';
    this.charge = 0;
    sound.intensity = 0;
    if (title) {
      sound.play('title');
      this.film(1e9, 44, (_, pos, look) => {
        // On an upright screen the traveler stands under the moon instead of beside the boat.
        const a = this.t * 0.02, p = player.pos, tall = 1 - smooth(0.62, 1.25, rig.cam.aspect);
        pos.set(p.x + lerp(2.7, 0.9, tall) + Math.sin(a) * 0.8, p.y + 1.35 + Math.sin(a * 1.7) * 0.12, p.z + 7 + Math.cos(a) * 0.5);
        look.set(p.x + lerp(4.5, 1.3, tall) + Math.sin(a) * 0.8 * tall, p.y + lerp(3.7, 5.2, tall), p.z - 16);
        rig.shot.fov = lerp(44, 49, tall);
      }, 1e-3);
    } else {
      sound.play(CUES[chapter - 1]);
      rig.shot.weight = 0;
    }
  }

  /** From the title into the first steps. */
  begin() {
    const { ui, sound } = this.w;
    this.stage = 'walk';
    this.chapter = 1;
    this.onChapter(1);
    if (this.shot) {
      const from = this.shot.fn;
      this.film(6.4, 48, (k, pos, look) => {
        from(0, pos, look);
        const e = smooth(0, 1, k);
        pos.z += e * 1.6;
        pos.y += e * 0.5;
      }, 1e-3);
    }
    this.tween(3.4, (k) => { this.w.traveler.sit = 1 - smooth(0.25, 1, k); });
    if (U.uWater.value > -9000) {
      const from = U.uWater.value;
      this.tween(6, (k) => { U.uWater.value = k >= 1 ? -9999 : from - 60 * k * k; });
    }
    ui.lines(['从前，这里是海。', '后来，海去了月亮上。'], 2.9);
    this.after(6.6, () => ui.chapter(1));
    this.after(7.2, () => sound.play('shoals'));
  }

  /** Returns to the last safe light. */
  recall() {
    const { player, rig, traveler } = this.w;
    if (this.stage !== 'walk') return;
    player.teleport(this.safe.x, this.safe.z, 0);
    rig.snap(player, 0);
    traveler.reset(player);
    this.calf.place(this.v.copy(player.pos).add(new V(4, 4, -6)), 0);
  }

  // Song --------------------------------------------------------------------

  private song(dt: number) {
    const { input, traveler, sound } = this.w;
    const can = !this.held && (this.stage === 'walk' || this.stage === 'surface' || this.stage === 'rising');
    if (input.singPressed && can) {
      sound.singStart();
      this.charge = 0.001;
      this.release(16, 0.9);
    }
    if (this.charge > 0) {
      if (input.sing && can && this.charge < 1.5) this.charge += dt;
      else {
        if (this.charge > 0.32) this.release(20 + 42 * clamp(this.charge / 1.3), 0.9 + 0.9 * clamp(this.charge));
        this.charge = 0;
        sound.singStop();
      }
    }
    traveler.singing = damp(traveler.singing, this.charge > 0 ? 0.55 + 0.45 * clamp(this.charge) : 0, this.charge > 0 ? 12 : 4, dt);
  }

  private release(reach: number, strength: number) {
    const { player, shells, lamps, sound, drop, spray } = this.w;
    const p = this.v.copy(player.pos);
    p.y += 1.2;
    const dark = U.uDark.value;
    this.ring(p, reach * (1 + 0.55 * dark), strength, 24 + 10 * dark, 0.75 - 0.5 * dark);
    spray.burst(Spray.Spark, p, 6, 2.6, 0.1, 0.8, 0.5, 0.95);
    shells.forEach((s, i) => {
      if (!s.awake && s.center.distanceTo(p) < Math.max(11, Math.min(reach, 15))) this.wake(i);
    });
    lamps.heads.forEach((h, i) => {
      const d = h.distanceTo(p);
      if (!lamps.lit[i] && d < reach * 1.15) {
        this.after(d / 34, () => {
          if (lamps.lit[i]) return;
          lamps.light(i);
          sound.lamp();
          spray.burst(Spray.Spark, h, 16, 1.6, 0.12, 1.6, 0.4, 0.9);
          if (player.pos.distanceTo(h) < 40) this.safe.set(h.x, 0, h.z + 3);
        });
      }
    });
    if (this.calf.show > 0.5 && this.t > this.replyAt && this.calf.pos.distanceTo(p) < 90) {
      this.replyAt = this.t + 3.2;
      this.after(0.85, () => this.answer(this.calf));
    }
    const s = player.s;
    if (this.chapter === 3 && s > 2425 && s < 2575) this.reunion();
    if (this.chapter === 5 && this.stage === 'walk' && drop.pos.distanceTo(p) < 17) this.flood();
  }

  private answer(who: Whale, v = 0.13) {
    this.w.sound.whale(who.size, v);
    who.glow = 1.2;
    this.ring(who.pos, 14 + who.size * 3, 0.8, 22, 0);
  }

  // Set pieces --------------------------------------------------------------

  private wake(i: number) {
    const { shells, sound, spray, rig, zones, player } = this.w;
    const sh = shells[i], c = sh.center;
    sh.awake = true;
    sound.wake();
    rig.rumble(1);
    this.safe.copy(player.pos);
    this.ring(c, sh.site.r + 14, 1.8, 17, 0.35);
    spray.burst(Spray.Spark, c, 60, 5, 0.2, 2.2, 1.6, 0.8);
    this.after(1.0, () => {
      zones.open(new V(c.x, c.y + sh.site.r * 0.32, c.z), sh.site.r, 4);
      this.schools[i].target = 1;
      for (let k = 0; k < 40; k++) {
        const a = Math.random() * 6.28, d = Math.random() * 9;
        spray.emit(Spray.Bubble, c.x + Math.cos(a) * d, c.y - 1, c.z + Math.sin(a) * d, 0, 1 + Math.random() * 3, 0, 0.1 + Math.random() * 0.18, 3);
      }
    });
    this.after(2.2, () => this.grantPearl());

    const side = this.v.subVectors(rig.cam.position, c).setY(0).normalize().clone();
    // The wood opens with its own three shells; the first one, in the shoals, may have been passed by.
    const next = shells.find((s, k) => k > 0 && !s.awake);
    const last = i > 0 && !next;
    const dur = i === 0 ? 7.5 : last ? 4.4 : 6.6;
    this.film(dur, 50, (k, pos, look) => {
      const e = smooth(0, 1, k);
      pos.copy(c).addScaledVector(side, lerp(10, i === 0 ? 24 : 19, e));
      pos.y += lerp(3.2, 9, e);
      look.copy(c);
      look.y += lerp(1, 6, e);
      if (next && i > 0) {
        const n = smooth(0.48, 0.85, k);
        look.lerp(next.center, n);
        pos.y += n * 6;
      }
    });

    if (i === 0) {
      // The first memory to come back is alive.
      this.after(2.4, () => {
        this.calf.place(new V(c.x, c.y + 3, c.z), 0.8);
        this.calf.size = 1.6;
        this.tween(1.8, (k) => { this.calf.show = k; });
        this.answer(this.calf, 0.2);
      });
      this.after(6.2, () => this.answer(this.calf, 0.14));
    } else {
      this.calf.size = [1.6, 2.3, 3.1, 4.6][i];
      this.calf.glow = 2;
    }
    if (last) this.after(4.3, () => this.fillBasin());
  }

  /** All shells of the wood are awake: the whole basin remembers. */
  private fillBasin() {
    if (!this.once('basin')) return;
    const { zones, sound, rig } = this.w;
    sound.wake();
    this.ring(BASIN.c, 420, 2, 70, 0);
    this.after(0.6, () => zones.open(BASIN.c, BASIN.r, 8));
    this.after(9, () => { for (const z of zones.list) if (z.full < 100) z.closing = true; });
    this.calf.size = 4.6;
    this.after(2, () => this.answer(this.calf, 0.2));
    this.film(8.2, 56, (k, pos, look) => {
      const e = smooth(0, 1, k);
      pos.set(lerp(70, 96, e), 158 + 26 * e, lerp(-905, -930, e));
      look.set(0, lerp(92, 122, e), lerp(-1190, -1400, e));
    });
    rig.rumble(1.2);
  }

  /** The skeleton lights up and, for a moment, the mother swims again. */
  private reunion() {
    if (!this.once('plaza')) return;
    const { sound, player } = this.w;
    const y = groundAt(0, -2470), m = this.mother;
    this.plaza = 0.001;
    sound.whale(3, 0.2);
    this.tween(7, (k) => { BONE_WAVE.value.set(lerp(2360, 2580, k), Math.min(1, k * 4)); });
    const side = player.pos.x > 0 ? 1 : -1;
    // She rises out of her own bones, in their exact size.
    m.size = 128;
    m.update(12);
    m.place(new V(0, y + 11, -2456), 0);
    const bones = new V(0, y + 9, -2470), goal = new V();
    this.after(0.5, () => this.film(16, 58, (k, pos, look) => {
      const e = smooth(0, 1, k);
      pos.set(side * lerp(74, 90, e), y + lerp(7, 13, e), lerp(-2496, -2556, e));
      look.copy(bones).lerp(m.pos, 0.85 * smooth(0.24, 0.5, k));
    }));
    this.after(3.4, () => {
      this.answer(m, 0.3);
      this.tween(3.2, (k) => { m.show = k * 0.95; });
      let u = 0;
      this.motherPath = (dt) => {
        u += dt;
        goal.set(side * -24, y + 74, m.pos.z - 90);
        m.swimTo(dt, goal, 13 * smooth(1, 5, u), 0.11 * smooth(1, 4, u), false);
      };
    });
    this.after(6.6, () => this.answer(this.calf, 0.24));
    this.after(9.2, () => this.answer(m, 0.28));
    this.after(11.4, () => {
      for (let i = 0; i < 420; i++) {
        const u = Math.random() - 0.5, p = this.v.set((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 15, u * 96).add(m.pos);
        const d = new V().subVectors(this.calf.pos, p).multiplyScalar(0.42);
        this.w.spray.emit(Spray.Spark, p.x, p.y, p.z, d.x + Math.random() * 3, d.y + 2, d.z, 0.9, 3.4, 0.05);
      }
      this.tween(3.6, (k) => { m.show = 0.95 * (1 - k); });
      this.calf.size = 9;
      this.calf.glow = 3;
      sound.wake();
    });
    this.after(15.4, () => {
      this.motherPath = null;
      this.grantPearl();
      this.answer(this.calf, 0.2);
      this.plaza = 2;
      this.tween(6, (k) => { BONE_WAVE.value.y = lerp(1, 0.4, k); });
    });
  }

  /** The last drop hears the song. The moon lets the sea go. */
  private flood() {
    if (!this.once('flood')) return;
    const { sound, drop, rig, spray, player, tide } = this.w;
    this.stage = 'rising';
    sound.play('silence');
    drop.stir = 0.6;
    const d = drop.pos, y0 = groundAt(0, d.z);
    const away = this.v.subVectors(player.pos, d).setY(0).normalize().clone();
    this.film(7.4, 62, (k, pos, look) => {
      const e = smooth(0, 1, k);
      pos.copy(d).addScaledVector(away, lerp(9, 13, e));
      pos.y = y0 + 1.1;
      look.copy(d);
      look.y += lerp(1.5, 26, smooth(0.35, 0.85, k));
    });
    this.after(2.4, () => { this.answer(this.calf, 0.22); drop.stir = 1.4; });
    this.after(4.2, () => {
      this.calf.show = 0;
      spray.burst(Spray.Spark, d, 120, 9, 0.4, 2.6, 2, 0.1);
      this.ring(d, 700, 1.6, 46, 0);
      sound.wake();
      this.after(2.4, () => sound.whale(40, 0.3));
      rig.rumble(2.4);
      this.tween(0.9, (k) => { this.white = 0.75 * Math.sin(k * Math.PI); });
      this.tween(1.1, (k) => { drop.size = 1 + 1.4 * k * (1 - k) * 4 - k * k; });
      this.tween(9, (k) => { this.thread.r = lerp(1.2, 11, k * k * (3 - 2 * k)); this.thread.foot = Math.min(1, k * 5); });
      this.after(1.2, () => {
        U.uWater.value = y0 - 1;
        this.riseT = 0.001;
        tide.show = 1;
      });
    });
    this.after(6.4, () => sound.play('rise'));
  }

  private rising(dt: number) {
    const { player, sound, spray, rig, input } = this.w;
    this.riseT += dt;
    const T = this.riseT, y0 = groundAt(0, -BOWL_S);
    const lead = player.pos.y + 44;
    const want = T < 5 ? y0 + T * T * 1.1 : Math.max(y0 + 27, lead);
    U.uWater.value = Math.min(SEA_LEVEL, Math.max(U.uWater.value, damp(U.uWater.value, want, 1.1, dt)));
    const climb = clamp((player.pos.y - y0) / (SEA_LEVEL - y0));
    player.current = smooth(3, 10, T) * (input.jump ? 2.6 : 5.2);
    sound.intensity = clamp(0.12 + climb * 1.05);

    // The whale returns as large as the sea is deep.
    const m = this.mother;
    if (T > 6 && this.once('giant')) {
      m.size = 62;
      m.update(12);
      this.tween(4, (k) => { m.show = k; });
      this.after(2.5, () => this.answer(m, 0.34));
      // It winds upwards around the traveler, coming into view from below.
      let a = -Math.PI / 2 - rig.yaw - 0.9, pitch = 0.6, y = player.pos.y - 60;
      this.motherPath = (d) => {
        const w = 0.21, R = lerp(72, 52, smooth(6, 16, this.riseT)), y1 = player.pos.y + lerp(-52, 2, smooth(6, 16, this.riseT)) + 5 * Math.sin(this.riseT * 0.35);
        a += w * d;
        pitch = damp(pitch, clamp(Math.atan2((y1 - y) / Math.max(d, 1e-3), R * w), -0.3, 0.95), 1.6, d);
        y = y1;
        m.pos.set(player.pos.x + Math.cos(a) * R, y, player.pos.z + Math.sin(a) * R);
        m.pose(Math.atan2(Math.sin(a), -Math.cos(a)), pitch, 0.35, d);
      };
    }
    if (this.done.has('giant') && input.lookIdle > 1.2) {
      const e = m.pos;
      // Aims a little ahead, because the easing trails behind her turn.
      rig.yaw = dampAngle(rig.yaw, Math.atan2(player.pos.x - e.x, player.pos.z - e.z) - 0.24, 0.7, dt);
      rig.pitch = damp(rig.pitch, 0.16, 0.6, dt);
    }
    [4, 5, 6].forEach((i, k) => {
      const sc = this.schools[i], a = T * 0.1 * (k % 2 ? -1 : 1) + k * 2.1;
      sc.target = T > 4 + k * 3 ? 1 : 0;
      sc.stream = 0;
      sc.center.set(Math.cos(a) * 14, player.pos.y + [6, 18, -8][k], -BOWL_S + Math.sin(a) * 14);
    });
    if (Math.random() < dt * 26) {
      const a = Math.random() * 6.28, r = Math.random() * 16;
      spray.emit(Spray.Bubble, player.pos.x + Math.cos(a) * r, player.pos.y - 9, player.pos.z + Math.sin(a) * r, 0, 5 + Math.random() * 5, 0, 0.1 + Math.random() * 0.34, 3.4);
    }
    if (T > 14 && T < 15) rig.rumble(0.4);
    if (player.pos.y > SEA_LEVEL - 1.2 && T > 6) this.breach();
  }

  /** Through the surface, into the open night. */
  private breach() {
    if (!this.once('breach')) return;
    const { player, sound, spray, water, rig, tide, zones, traveler } = this.w;
    this.stage = 'surface';
    this.breachS = player.s;
    player.current = 0;
    player.free = true;
    player.mode = 'air';
    player.vel.set(0, 17, -7);
    player.pos.y = SEA_LEVEL + 0.6;
    U.uWater.value = SEA_LEVEL;
    zones.clear();
    MOON.pos.set(0, SEA_LEVEL + 560, -BOWL_S - 3100);
    MOON.radius = 520;
    SKY_U.uMoonFull.value = 0;
    this.thread = { r: 1, k: 0, foot: 0 };
    this.surface = 1;
    tide.show = 0;
    for (const q of this.schools) q.show = q.target = 0;
    this.motherPath = null;
    this.mother.show = 0;
    this.tween(2.6, (k) => { this.white = (1 - k) * (1 - k); });
    this.tween(4.2, (k) => { this.timeScale = k < 1 ? lerp(0.3, 1, smooth(0.45, 1, k)) : 1; });
    sound.splash(false);
    sound.play('surface');
    sound.intensity = 0.2;
    water.chop.value = 0.5;
    this.tween(12, (k) => { water.chop.value = lerp(0.5, 0.12, k); });
    for (let i = 0; i < 220; i++) {
      const a = Math.random() * 6.28, r = 0.4 + Math.random() * 1.4, up = Math.random();
      spray.emit(Spray.Drop, player.pos.x + Math.cos(a) * r, SEA_LEVEL + 0.2, player.pos.z + Math.sin(a) * r, Math.cos(a) * (4 - 2 * up), 5 + 14 * up, Math.sin(a) * (4 - 2 * up) - 5 * up, 0.03 + 0.06 * Math.random(), 1.8 + up);
    }
    rig.yaw = 0;
    rig.pitch = -0.02;
    rig.snap(player, 0);
    traveler.reset(player);
    const m = this.mother;
    // The whale leaps ahead, against the moon.
    this.after(3.2, () => {
      const z = player.pos.z - 118, x = player.pos.x + 26;
      sound.whale(60, 0.36);
      m.show = 1;
      m.place(new V(x, SEA_LEVEL - 44, z), 0.9);
      let u = 0;
      this.motherPath = (d) => {
        u += d / 7.2;
        const px = x - u * 74 + 10, py = SEA_LEVEL - 44 + Math.sin(Math.min(1, u) * Math.PI) * 74;
        const vy = Math.cos(Math.min(1, u) * Math.PI) * 74 * Math.PI, vx = -74;
        m.pos.set(px, py, z - u * 16);
        m.pose(Math.atan2(-vx, 16), Math.atan2(vy, 76) * 0.8, 0.55 * Math.sin(u * 3), d);
        if (u > 0.2 && this.once('up')) this.splashAt(px, z, 1);
        if (u > 0.8 && this.once('down')) {
          this.splashAt(px, z, 1.6);
          sound.splash(true);
          sound.land(20);
          rig.rumble(1.4);
          water.chop.value = Math.max(water.chop.value, 0.42);
        }
        if (u >= 1.05) {
          m.place(new V(player.pos.x - 24, SEA_LEVEL - 21, player.pos.z - 24), 0);
          this.tween(2, (k) => { m.show = k; });
          let breath = 5, deep = 21;
          this.motherPath = (dt) => {
            // Afterwards it keeps pace below, and comes up to breathe.
            breath -= dt;
            deep = damp(deep, breath < 4.5 || breath > 13.4 ? 2 : 13, 1, dt);
            m.glide(dt, this.spot.set(player.pos.x - 24, SEA_LEVEL - deep, player.pos.z - 40), 0.8);
            if (breath < 0) {
              breath = 15;
              this.blow(m);
            }
          };
        }
      };
    });
    this.after(5.5, () => this.w.ui.hint('go'));
  }

  /** A breath at the surface. */
  private blow(m: Whale) {
    const x = m.pos.x, z = m.pos.z - m.length * 0.27, y = Math.max(SEA_LEVEL, m.pos.y + m.length * 0.06);
    this.w.sound.land(9);
    for (let i = 0; i < 150; i++) {
      const u = Math.random(), a = Math.random() * 6.28, r = 1.5 * u * Math.random();
      this.w.spray.emit(Spray.Drop, x, y, z, Math.cos(a) * r, 3 + 9.5 * u, Math.sin(a) * r + m.vel.z * 0.6, 0.3 + 1.3 * u, 1.1 + 0.7 * u);
    }
    this.answer(m, 0.16);
  }

  private splashAt(x: number, z: number, k: number) {
    const { spray } = this.w;
    for (let i = 0; i < 130; i++) {
      const a = Math.random() * 6.28, r = 3 + Math.random() * 9;
      spray.emit(Spray.Drop, x + Math.cos(a) * r, SEA_LEVEL, z + Math.sin(a) * r, Math.cos(a) * 5 * k, (8 + Math.random() * 17) * k, Math.sin(a) * 5 * k, 0.4 + Math.random() * 1.1, 3);
    }
    this.v.set(x, SEA_LEVEL, z);
    this.ring(this.v, 170, 1.4, 24, 0);
  }

  private finish() {
    if (!this.once('end')) return;
    this.stage = 'ended';
    const { sound, input } = this.w;
    input.release();
    this.tween(7, (k) => { this.white = Math.max(this.white, smooth(0, 1, k)); });
    this.after(6.2, () => this.onEnd());
    sound.intensity = 0;
  }

  // Per frame ---------------------------------------------------------------

  private hints() {
    const { player, input, ui, shells } = this.w;
    if (this.held || this.stage !== 'walk') return;
    const s = player.s, first = this.chapter === 1;
    if (input.jumpPressed) this.jumps++;
    if (first && this.done.has('named')) {
      if (!this.done.has('moved')) {
        ui.hint('move');
        if (s > 6 || player.speed > 5) { this.done.add('moved'); ui.hint(null); this.after(1.4, () => { if (input.lookIdle > 8) ui.hint('look', 5); }); }
      } else if (s > 34 && this.jumps < 1 && this.once('h-jump')) ui.hint('jump', 9);
      else if (s > 130 && this.jumps < 5 && this.once('h-pulse')) ui.hint('pulse', 8);
    }
    const near = shells.find((h) => !h.awake && h.center.distanceTo(player.pos) < 15);
    if (near && (shells.indexOf(near) < 2 || this.t % 40 > 24)) ui.hint('sing');
    else ui.unhint('sing');
    if (player.mode === 'swim' && this.chapter <= 2 && this.once('h-swim')) ui.hint('swim', 8);
    if (this.chapter === 4 && s > 2596 && this.once('h-dark')) ui.hint('echo', 8);
  }

  update(dt: number) {
    const { player, rig, sound, zones, lamps, sky, shells, drop, water } = this.w;
    this.t += dt;
    for (let i = this.timers.length - 1; i >= 0; i--) if (this.timers[i].at <= this.t) this.timers.splice(i, 1)[0].fn();
    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const w = this.tweens[i];
      w.t += dt;
      w.fn(Math.min(1, w.t / w.dur));
      if (w.t >= w.dur) this.tweens.splice(i, 1);
    }

    // Guided camera
    this.held = false;
    if (this.shot) {
      const q = this.shot;
      q.t += dt;
      const k = clamp(q.t / q.dur);
      rig.shot.fov = q.fov;
      rig.shot.weight = Math.min(1, Math.max(rig.shot.weight - dt * 3, q.t / q.lead)) * smooth(0, 1.4, q.dur - q.t);
      q.fn(k, rig.shot.pos, rig.shot.look);
      this.held = q.hold && q.dur - q.t > 0.7;
      if (q.t >= q.dur) {
        this.shot = null;
        rig.shot.weight = 0;
      }
    }

    this.song(dt);
    const s = player.s;
    if (this.stage === 'walk') {
      const c = s < CH.coral ? 1 : s < CH.slope + 8 ? 2 : s < CH.trench - 6 ? 3 : s < CH.bowl ? 4 : 5;
      if (c > this.chapter) this.enter(c);
      if (this.chapter === 1 && this.t > 0 && !this.done.has('named') && !this.shot) this.done.add('named');
      this.hints();
      zones.release(s);
      if (player.mode === 'ground' && player.slide < 0.3 && s > 10 && this.chapter !== 4 && Math.abs(player.pos.z + STARTS[this.chapter - 1]) > 120 && Math.floor(this.t) % 12 === 0) this.safe.copy(player.pos);
    }
    if (this.riseT > 0 && this.stage === 'rising') this.rising(dt);
    if (this.stage === 'surface') {
      player.waterFloor = water.level(player.pos.x, player.pos.z);
      const far = s - this.breachS;
      sound.intensity = 0.2 + 0.8 * smooth(40, 200, far);
      if (far > 210) this.finish();
    }

    this.music(s);
    this.company(dt, s);
    this.refill(dt);

    shells.forEach((sh) => {
      const d = sh.center.distanceTo(player.pos);
      if (d < 700) sh.update(dt, this.t, smooth(24, 6, d));
      sh.group.visible = d < 900;
    });
    lamps.update(dt);
    lamps.mesh.visible = s > 2300;
    drop.update(dt, this.t);
    if (s < 3000) drop.mesh.visible = false;
    for (const q of this.schools) q.update(dt);
    this.motherPath?.(dt);
    this.mother.update(dt);
    this.calf.update(dt);
    this.w.jellies.show = this.chapter >= 4 || s > 2450 ? 1 : 0;
    this.w.jellies.update(dt);
    this.w.tide.update(dt);
    const hidden = lerp(1, 0.05, smooth(2560, 2660, s) * (1 - smooth(3225, 3300, s)));
    const { r, k, foot } = this.thread, sea = U.uWater.value;
    sky.setThread(r, k * hidden, foot, sea > -9000 ? sea : foot > 0 ? -1e4 : drop.pos.y + 1.7);
    this.lights(s);
  }

  private enter(c: number) {
    const { ui, sound, player } = this.w;
    this.chapter = c;
    ui.chapter(c);
    sound.play(CUES[c - 1]);
    this.onChapter(c);
    this.safe.copy(player.pos);
    if (c >= 2 && this.calf.show < 0.5) {
      this.calf.place(this.v.copy(player.pos).add(new V(6, 6, -10)), 0);
      this.tween(2, (k) => { this.calf.show = k; });
    }
    if (c === 3) this.calf.size = Math.max(this.calf.size, 4.6);
    if (c === 4) this.calf.size = 9;
  }

  private music(s: number) {
    const { sound, player } = this.w;
    if (this.stage !== 'walk') return;
    const sp = smooth(7, 24, player.speed);
    if (this.chapter === 3) {
      if (s > 2385) sound.play('plaza');
      sound.intensity = s > 2385 ? 0.3 : 0.25 + 0.75 * sp;
    } else sound.intensity = clamp(0.12 + 0.5 * sp + 0.4 * player.swim + 0.25 * player.glide);
  }

  /** Where the calf and the slope's fish want to be. */
  private company(dt: number, s: number) {
    const { player, shells, sound, drop } = this.w;
    const c = this.calf, p = player.pos, T = this.t;
    const fish = this.schools[4];
    if (this.stage === 'walk' || this.stage === 'title') {
      const ride = this.chapter === 3 && s > 1560 && s < 2370;
      fish.target = ride ? 1 : 0;
      if (ride) {
        fish.stream = 1;
        fish.heading.lerp(this.v.copy(player.vel).setY(player.vel.y * 0.8).normalize(), 1 - Math.exp(-2.5 * dt)).normalize();
        this.v.copy(p).addScaledVector(fish.heading, 7);
        this.v.y += 4.6 + Math.sin(T * 0.9) * 0.8;
        this.v.x += 5 * Math.sin(T * 0.5);
        fish.center.lerp(this.v, 1 - Math.exp(-5 * dt));
        if (fish.show < 0.02) fish.center.copy(this.v);
      }
    }
    this.schools.slice(0, 4).forEach((q, i) => {
      if (this.stage === 'walk' && s > shells[i].site.s + 520) q.target = 0;
    });
    if (c.show < 0.01 || this.stage === 'surface') return;

    const goal = this.spot, L = c.length;
    let speed = Math.max(6, player.speed * 1.25 + 2);
    const orbit = (x: number, y: number, z: number, R: number, w: number) => goal.set(x + Math.cos(T * w) * R, y + Math.sin(T * w * 1.7) * R * 0.18, z + Math.sin(T * w) * R);
    if (this.stage === 'rising') goal.copy(drop.pos);
    else if (this.plaza > 0 && this.plaza < 2) {
      const m = this.mother;
      goal.copy(m.pos).add(this.v.set((p.x > 0 ? 22 : -22) + 5 * Math.cos(T * 0.6), -4, -34 + 8 * Math.sin(T * 0.6)));
      speed = 16;
    } else if (this.chapter === 3 && s > 2392 && !this.done.has('plaza')) orbit(0, groundAt(0, -2512) + 13, -2512, 13, 0.32);
    else if (this.chapter === 4) {
      // In the dark it swims ahead, and waits.
      const a = s + 24;
      goal.set(corridorCenter(a) + 3 * Math.sin(T * 0.5), Math.max(groundAt(corridorCenter(a), -a) + 7, p.y - 4) + Math.sin(T * 0.7) * 1.2, -a);
    } else if (this.chapter === 5) orbit(drop.pos.x, drop.pos.y + 5, drop.pos.z, 13, 0.35);
    else if (this.chapter === 2 && this.done.has('basin') && s < 1440) {
      const k = clamp((s - 1000) / 440);
      goal.set(16 * Math.sin(T * 0.4), Math.max(p.y + 5, lerp(110, 156, k)), Math.min(p.z - 26, -1190));
    } else {
      const next = shells.find((h) => !h.awake && Math.abs(h.site.s - s) < 210);
      const lead = next && player.speed < 3 && this.t % 22 > 13;
      if (lead) orbit(next.center.x, next.center.y + 6, next.center.z, 7, 0.6);
      else {
        const f = Math.atan2(-player.vel.x, -player.vel.z), go = player.speed > 3;
        const a = go ? f - 0.9 + 0.5 * Math.sin(T * 0.4) : T * 0.42;
        const R = 4.4 + L * 0.9;
        goal.set(p.x - Math.sin(a) * R, p.y + 2.6 + L * 0.35 + Math.sin(T * 0.8) * 0.9, p.z - Math.cos(a) * R);
        if (go) goal.addScaledVector(player.vel, 0.35);
      }
    }
    const far = c.pos.distanceTo(goal);
    if (far > 40) speed = Math.max(speed, far * 0.7);
    if (far > 260) c.place(goal, 0);
    c.swimTo(dt, goal, speed, L > 6 ? 1.3 : 2.2);

    this.callClock -= dt;
    if (this.callClock < 0 && this.stage === 'walk' && !this.held) {
      this.callClock = 14 + Math.random() * 16;
      if (c.pos.distanceTo(p) < 70) sound.whale(c.size, 0.05);
    }
  }

  /** Pearls come back on open ground, and at once in water, among fish or by a lamp. */
  private refill(dt: number) {
    const { player, lamps } = this.w;
    let rate = 0;
    if (player.sea > 0.5) rate = 2.4;
    else if (player.mode === 'ground') rate = this.chapter === 4 ? 0.12 : 0.5;
    if (this.chapter === 4 && lamps.heads.some((h, i) => lamps.lit[i] && h.distanceTo(player.pos) < 13)) rate = 2.4;
    player.pearls = Math.min(player.maxPearls, player.pearls + rate * dt);
  }

  /** The few lights that matter near the camera go to the shaders. */
  private lights(s: number) {
    const { traveler, lamps, player } = this.w;
    const P = U.uPL.value, C = U.uPLc.value, dark = U.uDark.value;
    let n = 0;
    const put = (x: number, y: number, z: number, r: number, hex: number, k: number) => {
      if (n >= P.length || k <= 0.01) return;
      P[n].set(x, y, z, r);
      C[n].set(hex).multiplyScalar(k);
      n++;
    };
    const l = traveler.light, sing = traveler.singing;
    put(l.x, l.y, l.z, 8 + 5 * dark + 6 * sing, 0xffd0a6, (0.5 + 1.5 * dark) * (1 + 0.8 * sing + 0.5 * player.pulse) * (this.white > 0.9 ? 0 : 1));
    const c = this.calf;
    if (c.show > 0.05) put(c.pos.x, c.pos.y, c.pos.z, 9 + c.length * 1.6 + 6 * dark, 0x7fd8ff, (0.35 + 1.5 * dark + 0.8 * c.glow) * c.show);
    for (const sh of this.w.shells) {
      if (Math.abs(sh.site.s - s) < 60) put(sh.center.x, sh.center.y + (sh.awake ? 2.2 : 0), sh.center.z, sh.awake ? 18 : 9, 0xffd2a0, sh.awake ? 1.3 : 0.7);
    }
    if (s > 2500) {
      const order = lamps.heads.map((h, i) => [h.distanceToSquared(player.pos), i] as const).filter(([, i]) => lamps.level(i) > 0.02).sort((a, b) => a[0] - b[0]);
      for (const [d, i] of order) {
        if (d > 130 * 130) break;
        const h = lamps.heads[i];
        put(h.x, h.y + 0.4, h.z, 24, 0xffc078, 1.9 * lamps.level(i));
      }
      if (s > 3200 && this.w.drop.size > 0.02) put(this.w.drop.pos.x, this.w.drop.pos.y, this.w.drop.pos.z, 34, 0x8fe8ff, 1.5 * this.w.drop.size);
    }
    for (; n < P.length; n++) P[n].w = 0;
  }
}
