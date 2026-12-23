import * as THREE from 'three';
import { Sound } from './audio';
import { CameraRig } from './camera';
import { Input } from './input';
import { clamp, damp, smooth } from './math';
import { applyMood } from './moods';
import { Player } from './player';
import { Post } from './post';
import { U } from './shared';
import { Story } from './story';
import { makeCaustic, makeNoise, makeRipple, makeWhite } from './textures';
import { Traveler } from './traveler';
import { UI, type Settings } from './ui';
import { Lumens, PX, SongRings, Spray, makeDrift, makeMotes, makeRays } from './world/fx';
import { BOWL_S, SEA_LEVEL, bakeHeights, corridorCenter, groundAt } from './world/height';
import { Jellies } from './world/life';
import { TABLES, buildProps } from './world/props';
import { Drop, Lamps, makeShells } from './world/sites';
import { Sky } from './world/sky';
import { Solids } from './world/solids';
import { Terrain, bakeSurface } from './world/terrain';
import { Water } from './world/water';
import { Zones } from './world/zones';

const view = document.getElementById('view') as HTMLCanvasElement;
const input = new Input(view);
const ui = new UI(input);
input.onDevice = (d) => ui.setDevice(d);

const KEY = 'xunxi';
const settings: Settings = { volume: 6, sens: 4, chapter: 1, done: false };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem(KEY) ?? '{}'));
} catch { /* storage may be blocked */ }
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch { /* storage may be blocked */ }
};

/** Lights strung along the way: arcs over the dunes, a line down the slope, a stair out of the wood. */
function lumenPlaces() {
  const out: [number, number, number][] = [];
  const line = (s0: number, s1: number, step: number, x: (s: number) => number, h: (k: number) => number) => {
    for (let s = s0; s <= s1; s += step) {
      const px = x(s);
      out.push([px, groundAt(px, -s) + h((s - s0) / (s1 - s0)), -s]);
    }
  };
  line(150, 178, 7, (s) => corridorCenter(s) - 4, (k) => 1.6 + 5 * Math.sin(k * Math.PI));
  line(300, 340, 8, corridorCenter, (k) => 1.6 + 6 * Math.sin(k * Math.PI));
  line(540, 590, 10, (s) => corridorCenter(s) + 8, (k) => 1.6 + 7 * Math.sin(k * Math.PI));
  line(715, 765, 10, corridorCenter, () => 1.5);
  line(846, 900, 9, (s) => corridorCenter(s) - 10, (k) => 1.5 + 4 * Math.sin(k * Math.PI));
  for (const s0 of [1575, 1735, 1930, 2110, 2300]) line(s0, s0 + 66, 9.5, corridorCenter, (k) => 1.5 + 2.2 * Math.sin(k * Math.PI));
  // Stepping lights between the plates of the wood: each gives back a pearl on the way up.
  for (let i = 1; i < TABLES.length; i++) {
    const a = TABLES[i - 1], b = TABLES[i], L = Math.hypot(b.x - a.x, b.s - a.s);
    const ya = groundAt(a.x, -a.s) + a.h, yb = groundAt(b.x, -b.s) + b.h;
    for (const u of [0.22, 0.5, 0.78]) {
      const k = (a.r + u * (L - a.r - b.r)) / L;
      out.push([a.x + (b.x - a.x) * k, ya + (yb - ya) * u + 2.4 + 1.4 * Math.sin(u * Math.PI), -(a.s + (b.s - a.s) * k)]);
    }
  }
  for (let i = 0; i < 9; i++) {
    const k = i / 8;
    out.push([8 * Math.sin(k * 5), 92 + 66 * k * k * (3 - 2 * k), -(1230 + 214 * k)]);
  }
  return out;
}

async function boot() {
  const renderer = new THREE.WebGLRenderer({ canvas: view, antialias: false, powerPreference: 'high-performance' });
  // The post pass writes display-ready sRGB itself.
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.shadowMap.enabled = true;

  await bakeHeights((p) => ui.progress(p * 0.8));
  const { noise, slope } = makeNoise();
  U.uNoise.value = noise;
  U.uSlope.value = slope;
  U.uWhite.value = makeWhite();
  U.uCaustic.value = makeCaustic();
  bakeSurface(renderer);
  ui.progress(0.88);
  await new Promise((r) => setTimeout(r));

  const coarse = matchMedia('(pointer: coarse)').matches;
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(56, 1, 0.12, 9000);
  const post = new Post(coarse ? 2 : 4);
  const terrain = new Terrain(makeRipple(), coarse ? 1024 : 2048);
  const sky = new Sky();
  const water = new Water();
  const solids = new Solids();
  const props = buildProps(solids);
  const zones = new Zones();
  const shells = makeShells(props);
  const lamps = new Lamps(props.lamps);
  const drop = new Drop();
  const spray = new Spray();
  const lumens = new Lumens(lumenPlaces());
  const rings = new SongRings();
  const sound = new Sound();
  const traveler = new Traveler();
  const drift = makeDrift(coarse ? 700 : 1500);
  const motes = makeMotes(coarse ? 500 : 1300);
  const rays = makeRays(coarse ? 16 : 40);

  const deep: [number, number, number, number][] = [], tide: [number, number, number, number][] = [];
  for (let i = 0; i < 30; i++) {
    const s = 2610 + i * 21, x = corridorCenter(s) + Math.sin(i * 2.4) * 15;
    deep.push([x, groundAt(corridorCenter(s), -s) + 15 + 9 * Math.sin(i * 1.7) + (i % 5) * 3, -s, 0.9 + (i % 4) * 0.55]);
  }
  const floor = groundAt(0, -BOWL_S);
  for (let i = 0; i < 120; i++) {
    const a = i * 2.399, r = 11 + ((i * 7) % 11) * 4;
    tide.push([Math.cos(a) * r, floor + 18 + (i / 120) * (SEA_LEVEL - floor - 34), -BOWL_S + Math.sin(a) * r, 1 + (i % 5) * 0.6]);
  }
  const jellies = new Jellies(deep), tideJellies = new Jellies(tide);
  tideJellies.show = 0;

  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(coarse ? 2048 : 4096);
  const R = 92;
  Object.assign(sun.shadow.camera, { left: -R, right: R, top: R, bottom: -R, near: 1, far: 640 });
  scene.add(sun, sun.target);

  const player = new Player(solids, (p) => zones.at(p), {
    jump: () => sound.jump(),
    pulse: () => {
      sound.pulse();
      tmp.copy(player.pos).y += 1.2;
      spray.burst(player.sea > 0.5 ? Spray.Bubble : Spray.Spark, tmp, 14, 3, 0.12, 0.9, -1.4, 0.95);
    },
    land: (k) => {
      sound.land(k);
      rig.bump(clamp(k / 34) * 0.6);
      if (player.waterFloor > -1e8) rings.sing(player.pos, 9 + k, 0.7, 9, 0);
      else if (k > 4) puff(Math.min(26, k * 1.6), 2.2);
    },
    step: (left) => {
      const f = player.prints[left ? 0 : 1], fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw);
      const water = player.waterFloor > -1e8;
      sound.footstep(left, water ? 0 : player.onLedge ? 0.4 : 1);
      if (water) {
        rings.sing(f, 5.5, 0.75, 5, 0);
        return;
      }
      if (player.onLedge) return;
      terrain.trail.stamp(f.x + fx * 0.03, f.z + fz * 0.03, -player.yaw, 0.11, 0.2, 0.95, false);
      // A little sand kicked back from under the sole.
      for (let i = 0; i < 5; i++) {
        const back = Math.random() * 1.4, out = (Math.random() - 0.5) * 1.4;
        spray.emit(Spray.Sand, f.x - fx * back * 0.1, f.y + 0.03, f.z - fz * back * 0.1, -fx * back - fz * out, 0.4 + Math.random() * 0.6, -fz * back + fx * out, 0.1 + Math.random() * 0.2, 0.7);
      }
    },
    enterSea: () => splash(true),
    leaveSea: () => splash(false),
  });
  const rig = new CameraRig(cam);
  const tmp = new THREE.Vector3(), last = new THREE.Vector3();
  const puff = (n: number, v: number) => {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28;
      spray.emit(Spray.Sand, player.pos.x + Math.cos(a) * 0.3, player.pos.y + 0.1, player.pos.z + Math.sin(a) * 0.3, Math.cos(a) * v + player.vel.x * 0.25, 0.6 + Math.random(), Math.sin(a) * v + player.vel.z * 0.25, 0.5, 1.1);
    }
  };
  const splash = (into: boolean) => {
    if (story.stage !== 'walk') return;
    sound.splash(into);
    tmp.copy(player.pos).y += 0.8;
    if (into) spray.burst(Spray.Bubble, tmp, 34, 4.5, 0.14, 1.6, 0.5);
    else spray.burst(Spray.Drop, tmp, 46, 5.5, 0.07, 1.1, 2.4);
    rings.sing(tmp, 14, 0.8, 16, 0);
  };

  scene.add(terrain.group, sky.mesh, sky.thread, water.mesh, props.group, zones.group, lamps.mesh, drop.mesh, spray.points,
    lumens.points, traveler.root, traveler.ribbons, drift, motes, rays, jellies.mesh, tideJellies.mesh, ...shells.map((s) => s.group));
  const story = new Story({ player, rig, traveler, input, sound, ui, zones, shells, lamps, drop, sky, water, rings, spray, lumens, jellies, tide: tideJellies });
  scene.add(story.calf.mesh, story.mother.mesh, ...story.schools.map((s) => s.mesh));

  // Sizing ------------------------------------------------------------------
  let scale = 1, cap = 1;
  const resize = () => {
    const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
    const budget = Math.sqrt((coarse ? 1.3e6 : 3.2e6) / (w * h));
    const dpr = Math.min(devicePixelRatio || 1, 2, budget) * scale;
    const pw = Math.max(2, Math.round(w * dpr)), ph = Math.max(2, Math.round(h * dpr));
    renderer.setSize(pw, ph, false);
    post.setSize(pw, ph);
    cam.aspect = w / h;
  };
  addEventListener('resize', resize);
  resize();

  // Frame -------------------------------------------------------------------
  let time = 0, base = groundAt(0, 0), slideSpray = 0;
  const tick = (real: number, draw = true) => {
    const dt = real * story.timeScale;
    time += dt;
    U.uTime.value = time;
    input.update(real);
    const still = story.held || story.stage === 'title' || story.stage === 'ended';
    player.update(dt, {
      right: still ? 0 : input.moveX, forward: still ? 0 : input.moveY,
      jump: !still && input.jump, jumpPressed: !still && input.jumpPressed,
    }, rig.yaw, rig.pitch);

    // Grooves and spray behind a slide.
    if (player.mode === 'ground' && player.slide > 0.35 && player.waterFloor < -1e8 && !player.onLedge) {
      const dx = player.pos.x - last.x, dz = player.pos.z - last.z, d = Math.hypot(dx, dz);
      const a = Math.atan2(-dx, -dz);
      if (d < 6) for (let k = 0; k < d; k += 0.22) terrain.trail.stamp(last.x + (dx * k) / d, last.z + (dz * k) / d, -a, 0.44, 0.3, player.slide * 0.9, true);
      slideSpray += dt * player.speed * (3 + 3 * Math.abs(player.carve));
      while (slideSpray > 1) {
        slideSpray -= 1;
        const s = Math.random() < 0.5 ? -1 : 1, sx = Math.cos(player.yaw) * s, sz = -Math.sin(player.yaw) * s;
        const k = 0.6 + 1.6 * Math.max(0, -s * player.carve);
        spray.emit(Spray.Sand, player.pos.x + sx * 0.3, player.pos.y + 0.08, player.pos.z + sz * 0.3, sx * (1 + 2.4 * k) + player.vel.x * 0.42, 0.7 + Math.random() * 1.6 * k, sz * (1 + 2.4 * k) + player.vel.z * 0.42, 0.34 + Math.random() * 0.4 * k, 0.9);
      }
    }
    last.copy(player.pos);

    zones.update(dt);
    story.update(dt);
    lumens.update(dt, player.pos, (x, y, z) => {
      player.pearls = Math.min(player.maxPearls, player.pearls + 1);
      sound.pick();
      spray.burst(Spray.Spark, tmp.set(x, y, z), 12, 2.6, 0.13, 0.9, 0.6, 0.9);
    });
    rig.update(real, player, input, time);
    traveler.update(dt, player, time, cam);
    spray.update(dt, time);

    base = Math.abs(base - player.pos.y) > 120 ? groundAt(player.pos.x, player.pos.z) : damp(base, Math.min(player.pos.y, groundAt(player.pos.x, player.pos.z) + 6), 0.9, dt);
    applyMood(Math.max(0, player.s), story.surface, story.surface > 0 ? SEA_LEVEL : base);
    sky.update(cam.position);
    terrain.update(cam.position, player.pos);
    water.update();
    rays.visible = U.uZoneN.value > 0 || U.uWater.value > cam.position.y;
    drift.visible = U.uDark.value < 0.95 && U.uWater.value < player.pos.y - 3 && story.surface === 0;

    const camSea = zones.at(cam.position), fast = smooth(11, 26, player.speed);
    const f = post.final.uniforms;
    f.wet.value = damp(f.wet.value, camSea, 6, real);
    f.speed.value = damp(f.speed.value, fast, 3, real);
    f.white.value = story.white;
    sound.update(real, {
      speed: player.speed, slide: player.mode === 'ground' && player.waterFloor < -1e8 ? player.slide : 0, air: player.mode === 'air' ? 1 : 0, glide: player.glide,
      sea: camSea, dark: U.uDark.value, height: player.pos.y - groundAt(player.pos.x, player.pos.z),
    });
    if (!draw) return;

    // Snap the shadow frustum to its own texels so shadows hold still while walking.
    const texel = (2 * R) / sun.shadow.mapSize.x * 8;
    sun.target.position.set(Math.round(player.pos.x / texel) * texel, Math.round(player.pos.y / texel) * texel, Math.round(player.pos.z / texel) * texel);
    sun.position.copy(sun.target.position).addScaledVector(U.uLightDir.value, 320);
    sun.castShadow = U.uDark.value < 0.97;
    PX.value = renderer.domElement.height / (2 * Math.tan((cam.fov * Math.PI) / 360));

    terrain.trail.update(renderer, dt, player.pos.x, player.pos.z);
    renderer.setRenderTarget(post.scene);
    renderer.render(scene, cam);
    if (!U.uShadowMap.value && sun.shadow.map) {
      U.uShadowMap.value = sun.shadow.map.depthTexture;
      U.uShadowMat.value = sun.shadow.matrix;
      U.uShadowOn.value = 1;
    }
    post.render(renderer, cam);
  };

  // Flow --------------------------------------------------------------------
  let state: 'title' | 'play' | 'paused' | 'ending' = 'title', pausedAt = 0;
  const go = (s: typeof state) => {
    state = s;
    ui.state(s);
    input.enabled = s === 'play';
    if (s !== 'play') {
      input.release();
      if (document.pointerLockElement) document.exitPointerLock();
    } else view.focus();
  };
  const toTitle = () => {
    story.load(1, true);
    if (settings.done) U.uWater.value = groundAt(0, 0) - 14;
    ui.clear();
    ui.offerResume(settings.done ? 0 : settings.chapter);
    go('title');
  };
  const play = (chapter: number) => {
    sound.start();
    ui.clear();
    if (chapter === 1 && state === 'title') story.begin();
    else {
      story.load(chapter);
      ui.chapter(chapter);
      settings.chapter = chapter;
      save();
    }
    go('play');
    input.lock();
  };
  const pause = () => {
    if (state !== 'play' || story.stage === 'ended') return;
    go('paused');
    pausedAt = performance.now();
    ui.markChapter(story.chapter);
    sound.pause(true);
    ui.go.focus();
  };
  const unpause = () => {
    sound.pause(false);
    go('play');
    input.lock();
    // After Esc the browser keeps the mouse until the next click; say how to look around meanwhile.
    setTimeout(() => { if (state === 'play' && input.device === 'keys' && !document.pointerLockElement) ui.hint('look', 4); }, 600);
  };
  ui.start.onclick = () => play(1);
  ui.resume.onclick = () => play(settings.chapter);
  ui.menu.onclick = pause;
  ui.go.onclick = unpause;
  ui.recall.onclick = () => { unpause(); story.recall(); };
  ui.again.onclick = () => { sound.pause(false); toTitle(); };
  ui.onPick = (c) => { sound.pause(false); play(c); };
  if (!document.fullscreenEnabled) ui.full.hidden = true;
  ui.full.onclick = () => {
    const done = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    done.catch(() => {});
  };
  ui.vol.valueAsNumber = settings.volume;
  ui.sens.valueAsNumber = settings.sens;
  const applySettings = () => {
    settings.volume = ui.vol.valueAsNumber;
    settings.sens = ui.sens.valueAsNumber;
    sound.setVolume((settings.volume / 8) ** 1.5 * 1.2);
    input.sensitivity = settings.sens / 4;
  };
  applySettings();
  ui.vol.oninput = ui.sens.oninput = () => { applySettings(); save(); };
  input.onPause = () => {
    if (state !== 'paused') pause();
    // One Esc can arrive twice, as a lost pointer lock and as a key.
    else if (performance.now() - pausedAt > 250) unpause();
  };
  input.onStep = (d) => ui.step(d);
  input.onPress = () => ui.press();
  let locked = false;
  document.addEventListener('pointerlockchange', () => {
    const now = document.pointerLockElement === view;
    // Escape leaves pointer lock before the page sees the key, so treat that as a pause.
    if (locked && !now && state === 'play') pause();
    locked = now;
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  story.onChapter = (c) => { settings.chapter = c; save(); };
  story.onEnd = () => {
    settings.done = true;
    settings.chapter = 1;
    save();
    go('ending');
  };

  toTitle();
  // Compile every program and draw one frame before the curtain lifts.
  ui.state('loading');
  ui.progress(0.95);
  await renderer.compileAsync(scene, cam);
  tick(1 / 60);
  tick(1 / 60);
  ui.progress(1);
  go('title');

  if (import.meta.env.DEV) {
    // Lets a test look inside, and with ?step drive the game frame by frame.
    Object.assign(window, { G: { tick, player, traveler, input, rig, story, zones, shells, lamps, cam, U, play, renderer, scene, sound, ui, settings, center: corridorCenter, ground: groundAt }, ready: true });
    if (location.search.includes('step')) return;
  }

  let prev = performance.now(), slow = 0, steady = 0;
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const raw = (now - prev) / 1000;
    prev = now;
    if (state === 'paused' || state === 'ending') {
      // The world holds still, but a gamepad still has to reach the buttons.
      input.update(raw);
      return;
    }
    tick(Math.min(raw, 1 / 20));
    // Trade resolution for smoothness, and try to win it back once.
    if (raw < 0.25) {
      slow = damp(slow, raw > 0.0205 ? 1 : 0, 1.2, raw);
      steady = slow < 0.1 ? steady + raw : 0;
      if (slow > 0.6 && scale > 0.5) {
        cap = Math.min(cap, scale - 0.02);
        scale = Math.max(0.5, scale * 0.86);
        slow = 0;
        resize();
      } else if (steady > 20 && scale < cap) {
        scale = Math.min(cap, scale * 1.08);
        steady = 0;
        resize();
      }
    }
  };
  requestAnimationFrame(frame);
}

ui.state('loading');
boot().catch((e: unknown) => {
  console.error(e);
  ui.fail();
});
