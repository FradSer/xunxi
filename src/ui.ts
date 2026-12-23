import type { Input } from './input';
import { clamp } from './math';
import { CHAPTERS } from './story';

const NUM = ['一', '二', '三', '四', '五'];

type Device = Input['device'];
type HintId = 'move' | 'look' | 'jump' | 'pulse' | 'sing' | 'swim' | 'echo' | 'go';
type Tip = [keys: string[], text: string];

const HINTS: Record<HintId, Record<Device, Tip>> = {
  move: { keys: [['W', 'A', 'S', 'D'], '行走'], pad: [['左摇杆'], '行走'], touch: [[], '在左侧按住拖动，行走'] },
  look: { keys: [[], '移动鼠标，看看四周'], pad: [['右摇杆'], '看看四周'], touch: [[], '在右侧拖动，看看四周'] },
  jump: { keys: [['空格'], '跃起，按住就能滑翔'], pad: [['A'], '跃起，按住就能滑翔'], touch: [['跃'], '跃起，按住就能滑翔'] },
  pulse: { keys: [['空格'], '在空中再按，用一颗珠子腾起'], pad: [['A'], '在空中再按，用一颗珠子腾起'], touch: [['跃'], '在空中再按，用一颗珠子腾起'] },
  sing: { keys: [['E'], '唱歌，长按传得更远'], pad: [['X'], '唱歌，长按传得更远'], touch: [['唱'], '唱歌，长按传得更远'] },
  swim: { keys: [['空格'], '按住上浮，朝着看的方向游'], pad: [['A'], '按住上浮，朝着看的方向游'], touch: [['跃'], '按住上浮，朝着看的方向游'] },
  echo: { keys: [['E'], '长按，用歌声照亮路'], pad: [['X'], '长按，用歌声照亮路'], touch: [['唱'], '长按，用歌声照亮路'] },
  go: { keys: [['W'], '踏着水面，往月亮走'], pad: [['左摇杆'], '踏着水面，往月亮走'], touch: [[], '踏着水面，往月亮走'] },
};
const KEYS: Record<Device, [string, string][]> = {
  keys: [['W A S D', '行走'], ['鼠标', '环顾'], ['空格', '跃起、滑翔、上浮'], ['E 或鼠标左键', '唱歌'], ['Esc', '暂停']],
  pad: [['左摇杆', '行走'], ['右摇杆', '环顾'], ['A', '跃起、滑翔、上浮'], ['X', '唱歌'], ['Start', '暂停']],
  touch: [['左侧拖动', '行走'], ['右侧拖动', '环顾'], ['跃', '跃起、滑翔、上浮'], ['唱', '唱歌']],
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export interface Settings { volume: number; sens: number; chapter: number; done: boolean }

export class UI {
  readonly root = $('ui');
  readonly start = $<HTMLButtonElement>('start');
  readonly resume = $<HTMLButtonElement>('resume');
  readonly again = $<HTMLButtonElement>('again');
  readonly menu = $<HTMLButtonElement>('menu');
  readonly go = $<HTMLButtonElement>('go');
  readonly recall = $<HTMLButtonElement>('recall');
  readonly full = $<HTMLButtonElement>('full');
  readonly vol = $<HTMLInputElement>('vol');
  readonly sens = $<HTMLInputElement>('sens');
  onPick: (chapter: number) => void = () => {};
  private device: Device = 'keys';
  private current: HintId | null = null;
  private hintTimer = 0;
  private cardTimer = 0;
  private lineTimers: number[] = [];
  private pearls: HTMLElement[] = [];

  constructor(input: Input) {
    const box = document.querySelector('#load .pearls')!;
    for (let i = 0; i < 8; i++) this.pearls.push(box.appendChild(document.createElement('i')));
    CHAPTERS.forEach((name, i) => {
      const b = document.createElement('button');
      b.textContent = name;
      b.onclick = () => this.onPick(i + 1);
      $('chapters').append(b);
    });
    this.setDevice(matchMedia('(pointer: coarse)').matches ? 'touch' : 'keys');
    document.addEventListener('pointerlockchange', () => { if (this.current) this.draw(this.current); });
    for (const [id, key] of [['t-jump', 'touchJump'], ['t-sing', 'touchSing']] as const) {
      const b = $(id);
      const set = (on: boolean) => (e: Event) => {
        e.preventDefault();
        input[key] = on;
        b.classList.toggle('on', on);
      };
      b.addEventListener('touchstart', set(true), { passive: false });
      b.addEventListener('touchend', set(false));
      b.addEventListener('touchcancel', set(false));
    }
  }

  state(s: 'loading' | 'title' | 'play' | 'paused' | 'ending') { this.root.dataset.state = s; }
  progress(p: number) { this.pearls.forEach((e, i) => e.classList.toggle('on', p * 8 > i + 0.2)); }
  fail() {
    $('load').hidden = true;
    $('load').style.display = 'none';
    $('fail').hidden = false;
  }

  /** The buttons of the open screen, for a gamepad to walk along. */
  private choices() {
    return [...this.root.querySelectorAll<HTMLButtonElement>('.screen button')].filter((b) => b.checkVisibility({ visibilityProperty: true }));
  }
  step(d: number) {
    const all = this.choices(), i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[i < 0 ? 0 : clamp(i + d, 0, all.length - 1)]?.focus();
  }
  press() {
    const all = this.choices();
    (all.find((b) => b === document.activeElement) ?? all[0])?.click();
  }

  setDevice(d: Device) {
    this.device = d;
    this.root.dataset.device = d;
    $('keys').replaceChildren(...KEYS[d].flatMap(([k, v]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = k;
      dd.textContent = v;
      return [dt, dd];
    }));
    if (this.current) this.draw(this.current);
  }

  offerResume(chapter: number) {
    this.resume.hidden = chapter < 2;
    if (chapter >= 2) this.resume.textContent = `从「${CHAPTERS[chapter - 1]}」继续`;
  }
  markChapter(c: number) { [...$('chapters').children].forEach((b, i) => b.classList.toggle('here', i === c - 1)); }

  private draw(id: HintId) {
    const [keys, text] = HINTS[id][this.device], span = document.createElement('span');
    // Without pointer lock, as in an embedded frame, the view turns by dragging.
    span.textContent = id === 'look' && this.device === 'keys' && !document.pointerLockElement ? '按住鼠标拖动，看看四周' : text;
    $('hint').replaceChildren(...keys.map((k) => Object.assign(document.createElement('kbd'), { textContent: k })), span);
  }
  /** Shows a control hint until told otherwise, or for `sec` seconds. */
  hint(id: HintId | null, sec = 0) {
    if (id === this.current) return;
    clearTimeout(this.hintTimer);
    this.current = id;
    $('hint').classList.toggle('on', !!id);
    if (!id) return;
    this.draw(id);
    if (sec) this.hintTimer = window.setTimeout(() => this.unhint(id), sec * 1000);
    else if (id === 'go') this.hintTimer = window.setTimeout(() => this.unhint(id), 9000);
  }
  unhint(id: HintId) { if (this.current === id) this.hint(null); }

  chapter(c: number) {
    this.lines([]);
    const e = $('chapter');
    e.querySelector('i')!.textContent = NUM[c - 1];
    e.querySelector('b')!.textContent = CHAPTERS[c - 1];
    e.classList.add('on');
    clearTimeout(this.cardTimer);
    this.cardTimer = window.setTimeout(() => e.classList.remove('on'), 5200);
    this.markChapter(c);
  }

  /** Narration, one vertical line after another. */
  lines(text: string[], gap = 3) {
    this.lineTimers.forEach(clearTimeout);
    this.lineTimers = [];
    const box = $('lines');
    if (!text.length) {
      box.classList.remove('on');
      return;
    }
    const spans = text.map((t) => Object.assign(document.createElement('span'), { textContent: t }));
    box.replaceChildren(...spans);
    box.classList.add('on');
    spans.forEach((s, i) => this.lineTimers.push(window.setTimeout(() => s.classList.add('on'), 500 + i * gap * 1000)));
    this.lineTimers.push(window.setTimeout(() => box.classList.remove('on'), 500 + (text.length + 0.35) * gap * 1000));
  }
  clear() {
    this.hint(null);
    this.lines([]);
    $('chapter').classList.remove('on');
  }
}
