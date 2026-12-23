/**
 * One gait for the legs, the footprints and their sound. It is counted in steps and driven by distance,
 * so a planted foot stays where it came down at any speed.
 */

/** Ground the body covers over one planted foot, in metres. */
const STANCE = 0.6;
/** A foot comes down this far ahead of the body, and this far to its side. */
export const REACH = STANCE / 2;
export const SIDE = 0.095;
/** Metres per step: short when strolling, longer at a run. */
export const stepLength = (speed: number) => 0.42 + 0.125 * speed;
/** Share of a foot's own cycle, two steps long, that it spends on the ground. */
export const stanceShare = (speed: number) => Math.min(0.62, STANCE / (2 * stepLength(speed)));
