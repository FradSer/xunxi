import { clamp } from './math';

const DEAD = 0.18;
const stick = (v: number) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));

/** Keyboard + mouse, gamepad and touch merged into one intent. */
export class Input {
  /** right / forward, length <= 1 */
  moveX = 0;
  moveY = 0;
  /** look delta in radians, consumed by the camera each frame */
  lookX = 0;
  lookY = 0;
  jump = false;
  jumpPressed = false;
  sing = false;
  singPressed = false;
  /** seconds since the player last steered the camera */
  lookIdle = 99;
  device: 'keys' | 'pad' | 'touch' = 'keys';
  onDevice: (d: Input['device']) => void = () => {};
  /** Esc, P or Start: opens the pause screen and closes it again */
  onPause: () => void = () => {};
  /** gamepad on a screen with buttons: move along them, press one */
  onStep: (d: number) => void = () => {};
  onPress: () => void = () => {};
  enabled = false;
  sensitivity = 1;

  private keys = new Set<string>();
  private mouseSing = false;
  private dragging = false;
  private wasJump = false;
  private wasSing = false;
  private padStart = false;
  private padPress = false;
  private padStep = 0;
  private stickTouch: { id: number; x: number; y: number; dx: number; dy: number } | null = null;
  private lookTouch: { id: number; x: number; y: number } | null = null;
  touchJump = false;
  touchSing = false;

  constructor(private view: HTMLElement) {
    addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code) && this.enabled) e.preventDefault();
      if (e.repeat) return;
      this.setDevice('keys');
      this.keys.add(e.code);
      if (e.code === 'Escape' || e.code === 'KeyP') this.onPause();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.release());

    view.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      this.setDevice('keys');
      if (document.pointerLockElement === view) {
        this.mouseSing = true;
        return;
      }
      this.dragging = true;
      if (e.button === 0) this.lock();
    });
    addEventListener('mouseup', () => {
      this.dragging = false;
      this.mouseSing = false;
    });
    addEventListener('mousemove', (e) => {
      if (!this.enabled || (document.pointerLockElement !== view && !this.dragging)) return;
      this.look(e.movementX * 0.0024, e.movementY * 0.0024);
    });
    view.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement !== view) this.mouseSing = false;
    });

    view.addEventListener('touchstart', (e) => {
      this.setDevice('touch');
      if (!this.enabled) return;
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.clientX < innerWidth * 0.42 && !this.stickTouch) this.stickTouch = { id: t.identifier, x: t.clientX, y: t.clientY, dx: 0, dy: 0 };
        else if (!this.lookTouch) this.lookTouch = { id: t.identifier, x: t.clientX, y: t.clientY };
      }
    }, { passive: false });
    view.addEventListener('touchmove', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.identifier === this.stickTouch?.id) {
          this.stickTouch.dx = clamp((t.clientX - this.stickTouch.x) / 56, -1, 1);
          this.stickTouch.dy = clamp((t.clientY - this.stickTouch.y) / 56, -1, 1);
        } else if (t.identifier === this.lookTouch?.id) {
          this.look((t.clientX - this.lookTouch.x) * 0.0055, (t.clientY - this.lookTouch.y) * 0.0045);
          this.lookTouch.x = t.clientX;
          this.lookTouch.y = t.clientY;
        }
      }
    }, { passive: false });
    const end = (e: TouchEvent) => {
      for (const t of e.changedTouches) {
        if (t.identifier === this.stickTouch?.id) this.stickTouch = null;
        if (t.identifier === this.lookTouch?.id) this.lookTouch = null;
      }
    };
    view.addEventListener('touchend', end);
    view.addEventListener('touchcancel', end);
  }

  /** Pointer lock may be refused (embedded frames); dragging still works then. */
  lock() {
    if (this.device !== 'keys' || document.pointerLockElement === this.view) return;
    try {
      Promise.resolve(this.view.requestPointerLock()).catch(() => {});
    } catch { /* unsupported */ }
  }

  release() {
    this.keys.clear();
    this.dragging = this.mouseSing = this.touchJump = this.touchSing = false;
    this.stickTouch = this.lookTouch = null;
  }

  private setDevice(d: Input['device']) {
    if (d === this.device) return;
    this.device = d;
    this.onDevice(d);
  }

  private look(x: number, y: number) {
    this.lookX += x * this.sensitivity;
    this.lookY += y * this.sensitivity;
    this.lookIdle = 0;
  }

  update(dt: number) {
    // A press that closes a menu must not also count as a jump.
    const k = this.keys, live = this.enabled;
    let x = +(k.has('KeyD') || k.has('ArrowRight')) - +(k.has('KeyA') || k.has('ArrowLeft'));
    let y = +(k.has('KeyW') || k.has('ArrowUp')) - +(k.has('KeyS') || k.has('ArrowDown'));
    let jump = k.has('Space') || this.touchJump;
    let sing = k.has('KeyE') || k.has('KeyF') || this.mouseSing || this.touchSing;
    if (this.stickTouch) {
      x += this.stickTouch.dx;
      y -= this.stickTouch.dy;
    }
    const pad = navigator.getGamepads?.().find((p) => p?.connected && p.mapping === 'standard');
    if (pad) {
      const [lx, ly, rx, ry] = pad.axes.map(stick);
      const b = (i: number) => !!pad.buttons[i]?.pressed;
      if (lx || ly || rx || ry || pad.buttons.some((q) => q.pressed)) this.setDevice('pad');
      x += lx;
      y -= ly;
      if (live && (rx || ry)) this.look(rx * Math.abs(rx) * 2.6 * dt, ry * Math.abs(ry) * 1.9 * dt);
      jump ||= b(0);
      sing ||= b(1) || b(2) || b(3);
      const step = +(b(13) || b(15) || ly > 0.5) - +(b(12) || b(14) || ly < -0.5);
      if (b(9) && !this.padStart) this.onPause();
      else if (!live && b(0) && !this.padPress) this.onPress();
      else if (!live && step && step !== this.padStep) this.onStep(step);
      this.padStart = b(9);
      this.padPress = b(0);
      this.padStep = step;
    }
    const l = Math.hypot(x, y);
    if (l > 1) {
      x /= l;
      y /= l;
    }
    if (!live) x = y = 0;
    this.moveX = x;
    this.moveY = y;
    this.jump = live && jump;
    this.sing = live && sing;
    this.jumpPressed = this.jump && !this.wasJump;
    this.singPressed = this.sing && !this.wasSing;
    this.wasJump = jump;
    this.wasSing = sing;
    this.lookIdle += dt;
  }
}
