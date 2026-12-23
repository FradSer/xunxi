import { clamp, damp, lerp, rng } from './math';

const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);

export type Cue = 'title' | 'shoals' | 'coral' | 'fall' | 'plaza' | 'trench' | 'bowl' | 'rise' | 'surface' | 'silence';

/** bass note, sustained voicing, and the notes free for figures (all MIDI) */
interface Chord { b: number; pad: number[]; pool: number[] }
const ch = (b: number, pad: number[], pool: number[]): Chord => ({ b, pad, pool });

const D9 = ch(38, [57, 62, 64, 66], [62, 64, 66, 69, 74, 76, 78]);
const Bm = ch(35, [54, 59, 61, 66], [59, 62, 66, 69, 73, 74, 78]);
const G7 = ch(43, [55, 59, 62, 66], [59, 62, 66, 67, 71, 74, 78]);
const As = ch(33, [57, 61, 62, 64], [57, 61, 64, 69, 71, 73, 76]);
const Em = ch(40, [55, 59, 62, 66], [59, 64, 66, 67, 71, 74, 78]);
const Cs = ch(37, [57, 61, 64, 69], [57, 61, 64, 69, 73, 76, 81]);
const C7 = ch(36, [55, 59, 64, 66], [60, 64, 66, 67, 71, 72, 76]);
const A6 = ch(45, [57, 61, 64, 66], [61, 64, 66, 69, 73, 76, 78]);
const Fs = ch(42, [57, 61, 64, 66], [57, 61, 66, 69, 73, 76, 78]);
const DF = ch(42, [57, 62, 64, 69], [62, 66, 69, 74, 76, 78, 81]);

/** The tide theme, as [MIDI, beats]. It only sounds whole once the sea is back. */
const THEME: [number, number][] = [
  [69, 1.5], [71, 0.5], [74, 2], [73, 1], [69, 1], [66, 2], [67, 1.5], [69, 0.5], [71, 1], [74, 1], [69, 4],
  [71, 1.5], [74, 0.5], [76, 2], [78, 1], [76, 1], [73, 2], [74, 1.5], [71, 0.5], [69, 1], [66, 1], [64, 2], [62, 2],
];
const LAMENT: [number, number][] = [
  [66, 2], [74, 2], [73, 1], [71, 3], [67, 1], [69, 1], [74, 2], [73, 4],
  [66, 2], [78, 2], [76, 1], [74, 3], [73, 1], [71, 1], [69, 2], [71, 4],
];

interface Score { bpm: number; steps: number; chords: Chord[]; barsPer: number; pad: number; bright: number }
const SCORES: Record<Exclude<Cue, 'silence'>, Score> = {
  title: { bpm: 56, steps: 8, chords: [D9, G7, D9, Bm], barsPer: 2, pad: 0.85, bright: 900 },
  shoals: { bpm: 64, steps: 8, chords: [D9, Bm, G7, As], barsPer: 2, pad: 0.75, bright: 1100 },
  coral: { bpm: 70, steps: 12, chords: [Em, Cs, C7, D9], barsPer: 2, pad: 0.8, bright: 1000 },
  fall: { bpm: 94, steps: 12, chords: [Bm, G7, D9, A6], barsPer: 2, pad: 0.7, bright: 1700 },
  plaza: { bpm: 52, steps: 8, chords: [Bm, Fs, G7, Em], barsPer: 2, pad: 0.85, bright: 800 },
  trench: { bpm: 46, steps: 8, chords: [ch(38, [38, 45, 50], [62, 63, 68, 74, 75]), ch(39, [39, 45, 51], [63, 69, 70, 75, 81])], barsPer: 4, pad: 0.8, bright: 320 },
  bowl: { bpm: 50, steps: 8, chords: [ch(38, [50, 57, 62], [69, 74, 76, 81]), ch(31, [50, 55, 59], [67, 71, 74, 79])], barsPer: 3, pad: 0.8, bright: 700 },
  rise: { bpm: 84, steps: 8, chords: [D9, Cs, Bm, G7, DF, G7, As, A6], barsPer: 2, pad: 0.9, bright: 1800 },
  surface: { bpm: 58, steps: 8, chords: [D9, G7, DF, As], barsPer: 2, pad: 0.85, bright: 1300 },
};

export class Sound {
  private ctx: AudioContext | OfflineAudioContext | null = null;
  private master!: GainNode;
  private music!: GainNode;
  private sfx!: GainNode;
  private wetIn!: GainNode;
  private echoIn!: GainNode;
  private muffle!: BiquadFilterNode;
  private noise!: AudioBuffer;
  private noiseEnd = 0;
  private loops!: Record<'wind' | 'air' | 'slide' | 'deep', { g: GainNode; f: BiquadFilterNode }>;
  private voice: { g: GainNode; o: OscillatorNode[]; at: number } | null = null;
  private cue: Cue = 'silence';
  private next = 0;
  private step = 0;
  private r = rng(9);
  private pickN = 0;
  private pickT = 0;
  private songN = 2;
  volume = 0.8;
  /** 0..1, driven by speed, height and events */
  intensity = 0;
  private heat = 0;
  private env = { sea: 0, dark: 0 };

  get running() { return !!this.ctx; }

  /** Must be called from a user gesture. A context can be injected for offline rendering. */
  start(ctx?: OfflineAudioContext) {
    if (this.ctx) {
      if ('resume' in this.ctx && this.ctx.state === 'suspended') void (this.ctx as AudioContext).resume().catch(() => {});
      return;
    }
    try {
      this.ctx = ctx ?? new AudioContext({ latencyHint: 'playback' });
    } catch {
      return;
    }
    const c = this.ctx, r = rng(3);
    const n = c.sampleRate * 4;
    this.noise = c.createBuffer(1, n, c.sampleRate);
    const d = this.noise.getChannelData(0);
    // Pinkish noise, cross-faded so that it loops without a seam.
    let a = 0, b = 0, e = 0;
    for (let i = 0; i < n; i++) {
      const w = r() * 2 - 1;
      a = 0.997 * a + 0.03 * w;
      b = 0.96 * b + 0.12 * w;
      e = 0.7 * e + 0.25 * w;
      d[i] = (a + b + e) * 0.62;
    }
    const x = Math.floor(c.sampleRate * 0.2);
    // The head now continues the sample at n - x, so that is where the loop has to end.
    this.noiseEnd = (n - x) / c.sampleRate;
    for (let i = 0; i < x; i++) {
      const k = i / x;
      d[i] = d[i] * k + d[n - x + i] * (1 - k);
    }

    this.master = c.createGain();
    this.master.gain.value = 0;
    this.master.gain.linearRampToValueAtTime(this.volume, c.currentTime + 2.5);
    const lim = c.createDynamicsCompressor();
    lim.threshold.value = -12;
    lim.ratio.value = 7;
    lim.attack.value = 0.006;
    lim.release.value = 0.28;
    this.master.connect(lim).connect(c.destination);

    this.muffle = c.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 16000;
    this.muffle.Q.value = 0.3;
    this.muffle.connect(this.master);
    this.music = c.createGain();
    this.music.gain.value = 1.15;
    this.music.connect(this.muffle);
    this.sfx = c.createGain();
    this.sfx.connect(this.master);

    const len = Math.floor(c.sampleRate * 5.2), ir = c.createBuffer(2, len, c.sampleRate);
    for (let k = 0; k < 2; k++) {
      const q = ir.getChannelData(k);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / c.sampleRate;
        // The tail darkens as it decays, like a large soft space.
        lp += ((r() * 2 - 1) - lp) * lerp(0.62, 0.07, Math.min(1, t / 3.2));
        q[i] = lp * Math.exp(-t * 1.25) * Math.min(1, t / 0.025);
      }
    }
    const rev = c.createConvolver();
    rev.buffer = ir;
    this.wetIn = c.createGain();
    const wet = c.createGain();
    wet.gain.value = 0.85;
    this.wetIn.connect(rev).connect(wet).connect(this.muffle);
    this.echoIn = c.createGain();
    const dl = c.createDelay(1.5), fb = c.createGain(), lp = c.createBiquadFilter();
    dl.delayTime.value = 0.47;
    fb.gain.value = 0.42;
    lp.type = 'lowpass';
    lp.frequency.value = 1900;
    this.echoIn.connect(dl).connect(lp).connect(fb).connect(dl);
    lp.connect(this.wetIn);
    lp.connect(this.music);

    const loop = (type: BiquadFilterType, f: number, Q: number) => {
      const s = this.hiss(), fl = c.createBiquadFilter(), g = c.createGain();
      fl.type = type;
      fl.frequency.value = f;
      fl.Q.value = Q;
      g.gain.value = 0;
      s.connect(fl).connect(g).connect(this.sfx);
      s.start(0, r() * 3);
      return { g, f: fl };
    };
    this.loops = { wind: loop('bandpass', 420, 0.7), air: loop('bandpass', 1500, 0.5), slide: loop('bandpass', 900, 0.6), deep: loop('lowpass', 190, 0.6) };
    this.next = c.currentTime + 0.15;
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.08);
  }
  pause(on: boolean) {
    const c = this.ctx;
    if (!c || !('suspend' in c)) return;
    void (on ? (c as AudioContext).suspend() : (c as AudioContext).resume()).catch(() => {});
  }

  play(cue: Cue) {
    if (cue === this.cue) return;
    this.cue = cue;
    this.step = 0;
    if (this.ctx) this.next = Math.max(this.next, this.ctx.currentTime + 0.1);
  }

  update(dt: number, e: { speed: number; slide: number; air: number; glide: number; sea: number; dark: number; height: number }) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    this.heat = damp(this.heat, this.intensity, 0.9, dt);
    this.env.sea = e.sea;
    this.env.dark = e.dark;
    const set = (p: AudioParam, v: number, k = 0.12) => p.setTargetAtTime(v, t, k);
    const sp = clamp(e.speed / 26);
    const gust = 0.6 + 0.4 * Math.sin(t * 0.31) * Math.sin(t * 0.17 + 1);
    const dry = 1 - e.sea;
    set(this.loops.wind.g.gain, (0.12 * gust + 0.3 * sp * sp + 0.1 * clamp(e.height / 40)) * dry * (1 - 0.55 * e.dark));
    set(this.loops.wind.f.frequency, 300 + 260 * gust + 700 * sp);
    set(this.loops.air.g.gain, (0.12 * e.glide + 0.18 * e.air * sp) * dry);
    set(this.loops.air.f.frequency, 1100 + 1500 * sp);
    set(this.loops.slide.g.gain, e.slide * (0.06 + 0.34 * sp) * dry, 0.05);
    set(this.loops.slide.f.frequency, 620 + 1900 * sp, 0.06);
    set(this.loops.deep.g.gain, 0.32 * e.sea + 0.2 * e.dark, 0.3);
    set(this.muffle.frequency, lerp(16000, 1250, e.sea * 0.92), 0.25);
    this.compose(t + 0.3);
  }

  /** Schedules every step that starts before `until`. */
  compose(until: number) {
    if (this.cue === 'silence' || !this.ctx) {
      this.next = Math.max(this.next, until - 0.25);
      return;
    }
    const sc = SCORES[this.cue];
    if (this.next < until - 2) this.next = until - 0.2;
    const beat = 60 / sc.bpm, dur = (beat * 4) / sc.steps;
    while (this.next < until) {
      this.bar(this.cue, sc, this.step, this.next, beat, dur);
      this.step++;
      this.next += dur;
    }
  }

  private bar(cue: Cue, sc: Score, step: number, t: number, beat: number, dur: number) {
    const bar = Math.floor(step / sc.steps), i = step % sc.steps;
    const c = sc.chords[Math.floor(bar / sc.barsPer) % sc.chords.length];
    const cycle = sc.chords.length * sc.barsPer, inCycle = bar % cycle, lap = Math.floor(bar / cycle);
    const h = this.heat, r = this.r;
    const long = beat * 4 * sc.barsPer;
    if (i === 0 && bar % sc.barsPer === 0) {
      this.pad(c.pad, t, long + 2.4, 0.05 * sc.pad * (0.8 + 0.4 * h), sc.bright * (0.8 + 0.7 * h));
      this.sub(hz(c.b), t, long + 0.6, cue === 'trench' || cue === 'bowl' ? 0.075 : 0.055);
    }
    const pool = c.pool;
    const fig = (pattern: number[], prob: number, v: number, oct = 0) => {
      const k = pattern[(i + sc.steps * (bar % Math.max(1, pattern.length / sc.steps))) % pattern.length];
      if (k >= 0 && r() < prob) this.tine(hz(pool[k % pool.length] + oct), t + r() * 0.012, v * (0.75 + 0.4 * r()), (r() - 0.5) * 1.2);
    };
    const lead = (tune: [number, number][], v: number, oct = 0) => {
      // Walks a melody in beats; it always starts with the cycle.
      const pos = (inCycle * sc.steps + i) * (4 / sc.steps);
      let at = 0;
      for (const [m, len] of tune) {
        if (Math.abs(at - pos) < 1e-3) this.flute(hz(m + oct), t, len * beat, v);
        at += len;
        if (at > pos + 0.01) break;
      }
    };

    if (cue === 'title') {
      fig([0, -1, 3, -1, -1, 4, -1, -1, 2, -1, -1, 5, -1, -1, 3, -1], 0.8, 0.09);
    } else if (cue === 'shoals') {
      fig([0, -1, 3, -1, 2, -1, 4, -1, 1, -1, 3, 5, -1, 4, -1, 2], 0.62 + 0.38 * h, 0.085 + 0.06 * h);
      if (h > 0.45) fig([5, 3, 6, 4, 5, 3, 6, 4], 0.5 * h, 0.04, 12);
      if (lap % 3 === 1) lead(THEME.slice(0, 11), 0.075);
    } else if (cue === 'coral') {
      fig([0, 2, 4, 3, 2, 5, 4, 2, 3, 1, 2, -1], 0.66 + 0.3 * h, 0.06 + 0.04 * h);
      if (i === 0 && r() < 0.6) this.glass(hz(pool[4 + (bar % 3)]), t, beat * 5, 0.03);
      if (lap % 3 === 2) lead(LAMENT.slice(0, 8), 0.05, 12);
    } else if (cue === 'fall') {
      fig([0, 3, 5, 4, 3, 5, 2, 4, 6, 5, 4, 3], 0.95, 0.06 + 0.05 * h);
      if (i === 0) this.drum(t, 0.2 + 0.24 * h, 62);
      if (i === 6) this.drum(t, 0.1 + 0.15 * h, 74);
      if ((i === 3 || i === 9 || i === 11) && h > 0.25) this.shaker(t, 0.03 + 0.035 * h);
      if (h > 0.35 && i % 3 === 0) this.pulseBass(hz(c.b + 12), t, dur * 2.4, 0.07 * h);
      if (lap % 2 === 1) lead(THEME.slice(11), 0.055 + 0.03 * h);
    } else if (cue === 'plaza') {
      fig([0, -1, -1, 2, -1, -1, 4, -1], 0.6, 0.06);
      lead(LAMENT, 0.075);
    } else if (cue === 'trench') {
      if (i === 0 && r() < 0.5) this.glass(hz(pool[Math.floor(r() * pool.length)]), t, 7, 0.022);
      if (i === 0 || (i === 1 && r() < 0.7)) this.drum(t, i ? 0.09 : 0.15, 41);
      if (r() < 0.05) this.tine(hz(pool[Math.floor(r() * pool.length)] + 12), t, 0.035, r() * 2 - 1);
    } else if (cue === 'bowl') {
      fig([-1, -1, 3, -1, -1, -1, 2, -1, -1, -1, -1, 1, -1, -1, 0, -1], 0.7, 0.06, 12);
    } else if (cue === 'rise') {
      fig([0, 2, 4, 5, 6, 5, 4, 2], 0.95, 0.05 + 0.05 * h);
      if (h > 0.2) fig([4, 5, 6, 4, 5, 6, 4, 5], 0.8 * h, 0.035 * h, 12);
      if (i === 0) this.drum(t, 0.12 + 0.3 * h, 52);
      if (i === 4 && h > 0.3) this.drum(t, 0.18 * h, 66);
      if (i % 2 === 1 && h > 0.45) this.shaker(t, 0.03 * h);
      if (i === 0 && bar % sc.barsPer === 0 && h > 0.4) this.choir(c.pad.map((m) => m + 12), t, long + 1, 0.028 * h);
      lead(THEME, 0.05 + 0.05 * h);
      if (h > 0.7) lead(THEME, 0.03 * h, 12);
    } else if (cue === 'surface') {
      fig([0, -1, 3, -1, 5, -1, 4, -1, 2, -1, 4, -1, 6, -1, 5, 3], 0.9, 0.075);
      if (i === 0 && bar % sc.barsPer === 0) this.choir(c.pad, t, long + 1.5, 0.02);
      if (lap % 2 === 0 || h > 0.5) lead(THEME, 0.085);
    }
  }

  // Instruments -------------------------------------------------------------

  private out(wet: number, echo = 0, pan = 0, bus = this.music) {
    const c = this.ctx!, g = c.createGain();
    let tail: AudioNode = g;
    if (pan) {
      const p = c.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      g.connect(p);
      tail = p;
    }
    tail.connect(bus);
    const w = c.createGain();
    w.gain.value = wet;
    tail.connect(w).connect(this.wetIn);
    if (echo) {
      const e = c.createGain();
      e.gain.value = echo;
      tail.connect(e).connect(this.echoIn);
    }
    return g;
  }
  private osc(type: OscillatorType, f: number, t: number, end: number, to: AudioNode, gain = 1, detune = 0) {
    const c = this.ctx!, o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.value = f;
    o.detune.value = detune;
    g.gain.value = gain;
    o.connect(g).connect(to);
    o.start(t);
    o.stop(end);
    return { o, g };
  }
  private hiss() {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.loopEnd = this.noiseEnd;
    return s;
  }
  private burst(t: number, dur: number, to: AudioNode, rate = 1) {
    const s = this.hiss(), g = this.ctx!.createGain();
    s.playbackRate.value = rate;
    // Noise rarely starts or stops at zero; without these ramps every burst would click.
    // The plain value counts too: the first sample can fall just before the event at t.
    g.gain.value = 0;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(1, t + 0.005);
    g.gain.setValueAtTime(1, t + dur);
    g.gain.linearRampToValueAtTime(0, t + dur + 0.04);
    s.connect(g).connect(to);
    s.start(t, Math.random() * 3);
    s.stop(t + dur + 0.05);
  }

  private pad(notes: number[], t: number, dur: number, v: number, bright: number) {
    const c = this.ctx!, g = this.out(0.65), f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 0.4;
    f.frequency.setValueAtTime(bright * 0.35, t);
    f.frequency.linearRampToValueAtTime(bright, t + dur * 0.45);
    f.frequency.linearRampToValueAtTime(bright * 0.4, t + dur);
    f.connect(g);
    const a = Math.min(2.6, dur * 0.35);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + a);
    g.gain.setValueAtTime(v, t + dur - a);
    g.gain.linearRampToValueAtTime(0, t + dur);
    notes.forEach((m, k) => {
      const q = hz(m);
      this.osc('sawtooth', q, t, t + dur, f, 0.5, -6 - k);
      this.osc('sawtooth', q, t, t + dur, f, 0.5, 6 + k);
      this.osc('triangle', q * 2, t, t + dur, f, 0.35, k * 3 - 4);
    });
  }
  private sub(f: number, t: number, dur: number, v: number) {
    const g = this.out(0.1);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + 1.4);
    g.gain.setTargetAtTime(0, t + dur - 1.4, 0.5);
    this.osc('sine', f, t, t + dur + 1.5, g);
    // An octave above carries the bass on small speakers.
    this.osc('triangle', f * 2, t, t + dur + 1.5, g, 0.42);
  }
  /** Kalimba heard through water. */
  private tine(f: number, t: number, v: number, pan = 0) {
    const g = this.out(0.55, 0.3, pan * 0.7);
    const d = clamp(2.6 - f / 900, 0.9, 2.4);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + 0.006);
    g.gain.exponentialRampToValueAtTime(v * 0.0008, t + d);
    this.osc('sine', f, t, t + d, g);
    this.osc('sine', f * 2.004, t, t + d, g, 0.22);
    const k = this.osc('sine', f * 5.43, t, t + 0.2, g, 0.2).g.gain;
    k.setValueAtTime(0.2, t);
    k.exponentialRampToValueAtTime(0.001, t + 0.16);
  }
  /** Breathy end-blown flute. */
  private flute(f: number, t: number, dur: number, v: number) {
    const c = this.ctx!, g = this.out(0.7, 0.12), end = t + dur + 0.5;
    const a = Math.min(0.22, dur * 0.3);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + a);
    g.gain.linearRampToValueAtTime(v * 0.82, t + dur * 0.8);
    g.gain.setTargetAtTime(0, t + dur * 0.92, 0.13);
    const vib = c.createOscillator(), vg = c.createGain();
    vib.frequency.value = 4.7;
    vg.gain.setValueAtTime(0, t);
    vg.gain.linearRampToValueAtTime(f * 0.006, t + Math.min(dur, 0.9));
    vib.connect(vg);
    vib.start(t);
    vib.stop(end);
    for (const [type, mul, k] of [['sine', 1, 0.8], ['triangle', 1, 0.32], ['sine', 2, 0.11], ['sine', 3, 0.04]] as const) {
      const { o } = this.osc(type, f * mul, t, end, g, k);
      o.frequency.setValueAtTime(f * mul * 0.985, t);
      o.frequency.linearRampToValueAtTime(f * mul, t + 0.09);
      vg.connect(o.frequency);
    }
    const b = c.createBiquadFilter(), bg = c.createGain();
    b.type = 'bandpass';
    b.frequency.value = f * 2;
    b.Q.value = 3;
    bg.gain.setValueAtTime(1.3, t);
    bg.gain.linearRampToValueAtTime(0.35, t + 0.25);
    b.connect(bg).connect(g);
    this.burst(t, Math.min(dur + 0.4, 3.5), b);
  }
  private glass(f: number, t: number, dur: number, v: number) {
    const g = this.out(0.95, 0.1, Math.random() * 1.4 - 0.7);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + dur * 0.4);
    g.gain.linearRampToValueAtTime(0, t + dur);
    this.osc('sine', f, t, t + dur, g, 1, -5);
    this.osc('sine', f, t, t + dur, g, 0.9, 6);
    this.osc('sine', f * 2.76, t, t + dur, g, 0.08);
  }
  private choir(notes: number[], t: number, dur: number, v: number) {
    const c = this.ctx!, g = this.out(0.9);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + dur * 0.35);
    g.gain.setValueAtTime(v, t + dur * 0.7);
    g.gain.linearRampToValueAtTime(0, t + dur);
    const mix = c.createGain();
    for (const [f, q, k] of [[640, 5, 1], [1080, 7, 0.6], [2600, 9, 0.2]]) {
      const b = c.createBiquadFilter(), bg = c.createGain();
      b.type = 'bandpass';
      b.frequency.value = f;
      b.Q.value = q;
      bg.gain.value = k * 2.4;
      mix.connect(b).connect(bg).connect(g);
    }
    for (const m of notes) for (const d of [-9, 1, 10]) this.osc('sawtooth', hz(m), t, t + dur, mix, 0.33, d + Math.random() * 3);
  }
  private drum(t: number, v: number, note: number) {
    const g = this.out(0.35), f = hz(note);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + 0.005);
    g.gain.exponentialRampToValueAtTime(v * 0.001, t + 0.75);
    const { o } = this.osc('sine', f, t, t + 0.8, g);
    o.frequency.setValueAtTime(f * 1.9, t);
    o.frequency.exponentialRampToValueAtTime(f * 0.55, t + 0.22);
  }
  private shaker(t: number, v: number) {
    const c = this.ctx!, g = this.out(0.2, 0, 0.3), f = c.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 5200;
    f.connect(g);
    g.gain.setValueAtTime(v * 3.2, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.09);
    this.burst(t, 0.1, f, 1.6);
  }
  private pulseBass(f: number, t: number, dur: number, v: number) {
    const c = this.ctx!, g = this.out(0.08), l = c.createBiquadFilter();
    l.type = 'lowpass';
    l.frequency.value = 420;
    l.connect(g);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    this.osc('sawtooth', f, t, t + dur, l, 0.8);
    this.osc('sine', f, t, t + dur, l, 0.9);
  }

  // Events ------------------------------------------------------------------

  private get now() { return this.ctx!.currentTime + 0.005; }
  /** notes that fit whatever harmony is sounding */
  private pool() {
    if (this.cue === 'silence') return D9.pool;
    const sc = SCORES[this.cue], bar = Math.floor(this.step / sc.steps);
    return sc.chords[Math.floor(bar / sc.barsPer) % sc.chords.length].pool;
  }

  /** `sand` is how much loose sand lies underfoot: 1 on the dunes, 0 on water. */
  footstep(left: boolean, sand: number) {
    if (!this.ctx) return;
    const c = this.ctx, t = this.now, g = this.out(0.03, 0, left ? -0.15 : 0.15, this.sfx);
    g.gain.value = (1 - 0.6 * this.env.sea) * (0.8 + 0.4 * Math.random());
    const layer = (freq: number, v: number, dur: number) => {
      const f = c.createBiquadFilter(), e = c.createGain();
      f.type = 'bandpass';
      f.frequency.value = freq;
      f.Q.value = 0.8;
      f.connect(e).connect(g);
      e.gain.setValueAtTime(0, t);
      e.gain.linearRampToValueAtTime(v, t + 0.012);
      e.gain.exponentialRampToValueAtTime(0.0005, t + dur);
      this.burst(t, dur + 0.02, f, 0.8 + Math.random() * 0.4);
    };
    // The weight of the body, dull and low, and the grains that give way under it.
    layer(230, 0.65, 0.09);
    if (sand) layer(900 + Math.random() * 900, 0.56 * sand, 0.12);
  }
  private whoosh(f0: number, f1: number, dur: number, v: number, wet = 0.2) {
    const c = this.ctx!, t = this.now, g = this.out(wet, 0, 0, this.sfx), f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 0.9;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    f.connect(g);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    this.burst(t, dur, f);
  }
  jump() {
    if (this.ctx) this.whoosh(500, 1300, 0.28, 0.34);
  }
  pulse() {
    if (!this.ctx) return;
    this.whoosh(350, 2200, 0.5, 0.42, 0.4);
    const t = this.now, g = this.out(0.5, 0.2, 0, this.sfx);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.17, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.55);
    const { o } = this.osc('sine', 260, t, t + 0.6, g);
    o.frequency.setValueAtTime(230, t);
    o.frequency.exponentialRampToValueAtTime(590, t + 0.3);
  }
  land(k: number) {
    if (!this.ctx || k < 2) return;
    const v = clamp(k / 22), t = this.now;
    this.whoosh(900, 260, 0.2 + 0.2 * v, 0.2 + 0.42 * v, 0.1);
    const g = this.out(0.1, 0, 0, this.sfx);
    g.gain.setValueAtTime(0.3 * v, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.25);
    this.osc('sine', 70, t, t + 0.3, g).o.frequency.exponentialRampToValueAtTime(38, t + 0.2);
  }
  splash(into: boolean) {
    if (!this.ctx) return;
    this.whoosh(into ? 2600 : 500, into ? 260 : 3000, 0.9, 0.34, 0.5);
    for (let i = 0; i < 7; i++) this.bubble(this.now + 0.1 + Math.random() * 0.7);
  }
  private bubble(t: number) {
    const g = this.out(0.3, 0, Math.random() - 0.5, this.sfx), f = 380 + Math.random() * 800;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.045, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0004, t + 0.11);
    this.osc('sine', f, t, t + 0.12, g).o.frequency.exponentialRampToValueAtTime(f * 1.9, t + 0.1);
  }
  /** Lights gathered in a row climb the scale. */
  pick() {
    if (!this.ctx) return;
    const t = this.now;
    this.pickN = t - this.pickT < 2.2 ? this.pickN + 1 : 0;
    this.pickT = t;
    const p = this.pool();
    this.tine(hz(p[this.pickN % p.length] + 12 * (1 + Math.floor((this.pickN % 14) / p.length))), t, 0.16);
  }
  lamp() {
    if (!this.ctx) return;
    const p = this.pool(), t = this.now;
    this.bell(hz(p[2]), t, 0.12);
    this.tine(hz(p[3] + 12), t + 0.14, 0.12);
  }
  private bell(f: number, t: number, v: number) {
    for (const [m, k, d] of [[1, 1, 6], [2.01, 0.5, 4.2], [2.76, 0.34, 3], [5.4, 0.16, 1.5], [8.9, 0.07, 0.7]]) {
      const g = this.out(0.7, 0.1);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(v * k, t + 0.008);
      g.gain.exponentialRampToValueAtTime(v * k * 0.001, t + d);
      this.osc('sine', f * m, t, t + d, g);
    }
  }
  /** A shell remembers the sea. */
  wake() {
    if (!this.ctx) return;
    const t = this.now, c = this.ctx;
    [50, 57, 62, 66, 69, 74, 78, 81].forEach((m, i) => this.bell(hz(m), t + 0.35 + i * 0.15, 0.13 - i * 0.008));
    this.choir([62, 66, 69, 74], t + 0.6, 7, 0.035);
    const g = this.out(0.5, 0, 0, this.sfx), f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(160, t);
    f.frequency.exponentialRampToValueAtTime(3600, t + 2);
    f.frequency.exponentialRampToValueAtTime(200, t + 5);
    f.connect(g);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.42, t + 1.6);
    g.gain.linearRampToValueAtTime(0, t + 5);
    this.burst(t, 3.4, f);
    this.burst(t + 2.2, 2.8, f, 0.8);
    this.sub(hz(38), t + 0.3, 5, 0.26);
  }
  /** Low, bending call; larger bodies sing deeper. */
  whale(size: number, v = 0.16) {
    if (!this.ctx) return;
    const t = this.now, big = clamp((size - 1.5) / 40), base = lerp(430, 88, Math.pow(big, 0.55));
    const g = this.out(0.9, 0.3), dur = lerp(1.3, 3.6, big);
    const c = this.ctx, k = 1 + Math.random() * 0.25;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + dur * 0.25);
    g.gain.linearRampToValueAtTime(v * 0.7, t + dur * 0.6);
    g.gain.linearRampToValueAtTime(0, t + dur);
    const lfo = c.createOscillator(), lg = c.createGain();
    lfo.frequency.value = 5.5;
    lg.gain.value = base * 0.02;
    lfo.connect(lg);
    lfo.start(t);
    lfo.stop(t + dur);
    for (const [m, a] of [[1, 0.8], [2, 0.3], [3, 0.12]]) {
      const { o } = this.osc(m === 1 ? 'sine' : 'triangle', base * m, t, t + dur, g, a);
      const q = o.frequency;
      q.setValueAtTime(base * m * 0.8, t);
      q.exponentialRampToValueAtTime(base * m * 1.35 * k, t + dur * 0.4);
      q.exponentialRampToValueAtTime(base * m * 0.95, t + dur * 0.72);
      q.exponentialRampToValueAtTime(base * m * 1.12, t + dur);
      lg.connect(q);
    }
  }

  singStart() {
    if (!this.ctx) return;
    this.singStop();
    const c = this.ctx, t = this.now, p = this.pool();
    this.songN = clamp(this.songN + (Math.random() < 0.5 ? -1 : 1) * (Math.random() < 0.3 ? 2 : 1), 1, p.length - 1);
    const f = hz(p[this.songN]);
    const g = this.out(0.75, 0.3, 0, this.sfx);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.16, t + 0.05);
    g.gain.linearRampToValueAtTime(0.105, t + 0.4);
    const mix = c.createGain();
    // Two soft formants give the tone a mouth.
    for (const [q, w, k] of [[f * 1.02, 2, 1], [1150, 4, 0.55], [2500, 6, 0.16]]) {
      const b = c.createBiquadFilter(), bg = c.createGain();
      b.type = 'bandpass';
      b.frequency.value = q;
      b.Q.value = w;
      bg.gain.value = k;
      mix.connect(b).connect(bg).connect(g);
    }
    const vib = c.createOscillator(), vg = c.createGain();
    vib.frequency.value = 5.4;
    vg.gain.setValueAtTime(0, t);
    vg.gain.linearRampToValueAtTime(f * 0.009, t + 0.6);
    vib.connect(vg);
    vib.start(t);
    const o = (['triangle', 'sawtooth', 'sine'] as const).map((type, i) => {
      const n = c.createOscillator(), ng = c.createGain();
      n.type = type;
      n.frequency.setValueAtTime(f * 0.86, t);
      n.frequency.exponentialRampToValueAtTime(f, t + 0.09);
      n.detune.value = i * 4 - 4;
      ng.gain.value = [0.9, 0.22, 0.7][i];
      vg.connect(n.frequency);
      n.connect(ng).connect(mix);
      n.start(t);
      return n;
    });
    this.voice = { g, o: [...o, vib], at: t };
  }
  singStop() {
    const v = this.voice;
    if (!v || !this.ctx) return;
    this.voice = null;
    const t = Math.max(this.now, v.at + 0.24);
    v.g.gain.cancelScheduledValues(t);
    v.g.gain.setTargetAtTime(0, t, 0.11);
    for (const o of v.o) o.stop(t + 0.9);
  }
}
