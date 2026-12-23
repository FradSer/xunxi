import { groundAt } from './height';

/** Vertical cylinder the traveler cannot walk through. */
interface Pillar { x: number; z: number; r: number; y0: number; y1: number }
/** Plate that can be stood on from above: no wider than `r`, sloping by `gx` and `gz`, with an outline by angle if it is not round. */
interface Ledge { x: number; z: number; r: number; y: number; gx: number; gz: number; edge?: (angle: number) => number }

const CELL = 24;
const key = (i: number, j: number) => i * 100003 + j;

/** Static colliders in a coarse spatial hash. */
export class Solids {
  private pillars = new Map<number, Pillar[]>();
  private ledges = new Map<number, Ledge[]>();

  private put<T extends { x: number; z: number; r: number }>(map: Map<number, T[]>, o: T) {
    const pad = o.r + 1;
    for (let i = Math.floor((o.x - pad) / CELL); i <= Math.floor((o.x + pad) / CELL); i++) {
      for (let j = Math.floor((o.z - pad) / CELL); j <= Math.floor((o.z + pad) / CELL); j++) {
        const k = key(i, j);
        const list = map.get(k);
        if (list) list.push(o);
        else map.set(k, [o]);
      }
    }
  }
  pillar(x: number, z: number, r: number, y0: number, y1: number) { this.put(this.pillars, { x, z, r, y0, y1 }); }
  ledge(l: Pick<Ledge, 'x' | 'z' | 'r' | 'y'> & Partial<Ledge>) { this.put(this.ledges, { gx: 0, gz: 0, ...l }); }

  /** Highest standing surface under `y`. `onLedge` tells whether it is a built surface. */
  ground(x: number, z: number, y: number): { y: number; onLedge: boolean } {
    let best = groundAt(x, z), onLedge = false;
    for (const l of this.ledges.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      const dx = x - l.x, dz = z - l.z, d = Math.hypot(dx, dz), top = l.y + dx * l.gx + dz * l.gz;
      if (top > best && top <= y && d < l.r && (!l.edge || d < l.edge(Math.atan2(dz, dx)))) {
        best = top;
        onLedge = true;
      }
    }
    return { y: best, onLedge };
  }

  /** Pushes a body of radius `r` out of pillars; returns the contact normal through `hit`. */
  resolve(p: { x: number; y: number; z: number }, r: number, hit: (nx: number, nz: number) => void) {
    for (const c of this.pillars.get(key(Math.floor(p.x / CELL), Math.floor(p.z / CELL))) ?? []) {
      if (p.y > c.y1 || p.y + 1.2 < c.y0) continue;
      const dx = p.x - c.x, dz = p.z - c.z, R = c.r + r;
      const d2 = dx * dx + dz * dz;
      if (d2 >= R * R || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      p.x = c.x + (dx / d) * R;
      p.z = c.z + (dz / d) * R;
      hit(dx / d, dz / d);
    }
  }
}
