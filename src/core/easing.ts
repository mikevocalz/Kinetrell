import type {
  CubicBezierEase,
  EaseName,
  MotionEase,
  SpringEase,
  StepsEase,
} from './types.js';

// Every function here is a worklet as well as plain JS: the native runtime
// evaluates eases on the UI thread with the same code the core and the web
// adapter use, so the three cannot disagree about a curve.

function clamp01(value: number) {
  'worklet';
  return Math.min(1, Math.max(0, value));
}

function applyNamedEase(name: EaseName, t: number): number {
  'worklet';
  switch (name) {
    case 'linear':
      return t;
    case 'quad.in':
      return t * t;
    case 'quad.out':
      return 1 - (1 - t) * (1 - t);
    case 'quad.inOut':
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    case 'cubic.in':
    case 'power2.in':
      return t * t * t;
    case 'cubic.out':
    case 'power2.out':
      return 1 - Math.pow(1 - t, 3);
    case 'cubic.inOut':
    case 'power2.inOut':
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }
}

function bezierAt(t: number, p1: number, p2: number): number {
  'worklet';
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

function bezierSlope(t: number, p1: number, p2: number): number {
  'worklet';
  const u = 1 - t;
  return 3 * u * u * p1 + 6 * u * t * (p2 - p1) + 3 * t * t * (1 - p2);
}

/** y for a given x on `cubic-bezier(x1, y1, x2, y2)`: Newton first, bisection if it strays. */
export function solveCubicBezier(
  x: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  'worklet';
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x1 === y1 && x2 === y2) return x;

  let t = x;
  for (let index = 0; index < 8; index += 1) {
    const error = bezierAt(t, x1, x2) - x;
    if (Math.abs(error) < 1e-7) return bezierAt(t, y1, y2);
    const slope = bezierSlope(t, x1, x2);
    if (Math.abs(slope) < 1e-6) break;
    t -= error / slope;
    if (t < 0 || t > 1) break;
  }

  let low = 0;
  let high = 1;
  t = x;
  for (let index = 0; index < 48; index += 1) {
    const value = bezierAt(t, x1, x2);
    if (Math.abs(value - x) < 1e-7) break;
    if (value < x) low = t;
    else high = t;
    t = (low + high) / 2;
  }
  return bezierAt(t, y1, y2);
}

function applyBezier(ease: CubicBezierEase, t: number): number {
  'worklet';
  if (!ease.inOut) return solveCubicBezier(t, ease.x1, ease.y1, ease.x2, ease.y2);
  if (t < 0.5) return solveCubicBezier(t * 2, ease.x1, ease.y1, ease.x2, ease.y2) / 2;
  return 1 - solveCubicBezier((1 - t) * 2, ease.x1, ease.y1, ease.x2, ease.y2) / 2;
}

function applySteps(ease: StepsEase, t: number): number {
  'worklet';
  const count = ease.count;
  let step = Math.floor(t * count);
  if (ease.position === 'start') step += 1;
  return Math.min(count, Math.max(0, step)) / count;
}

/**
 * Normalised displacement of a spring released from rest at 0 towards 1,
 * `seconds` after release: the closed form of the damped oscillator React
 * Native's Animated.spring and Reanimated's withSpring integrate.
 */
export function springPosition(spring: SpringEase, seconds: number): number {
  'worklet';
  if (seconds <= 0) return 0;
  const mass = spring.mass ?? 1;
  const omega = Math.sqrt(spring.stiffness / mass);
  const zeta = spring.damping / (2 * Math.sqrt(spring.stiffness * mass));
  if (zeta < 1) {
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    const envelope = Math.exp(-zeta * omega * seconds);
    return 1 - envelope * (Math.cos(damped * seconds) + ((zeta * omega) / damped) * Math.sin(damped * seconds));
  }
  if (zeta === 1) {
    return 1 - Math.exp(-omega * seconds) * (1 + omega * seconds);
  }
  const root = Math.sqrt(zeta * zeta - 1);
  const r1 = -omega * (zeta - root);
  const r2 = -omega * (zeta + root);
  return 1 - (r2 * Math.exp(r1 * seconds) - r1 * Math.exp(r2 * seconds)) / (r2 - r1);
}

/** A spring counts as at rest once it stays within this share of its travel. */
export const SPRING_REST_DISPLACEMENT = 0.001;

const SPRING_HORIZON_MS = 10_000;

function assertSpring(spring: SpringEase) {
  if (!(spring.stiffness > 0) || !(spring.damping > 0) || !((spring.mass ?? 1) > 0)) {
    throw new RangeError('spring stiffness, damping and mass must be > 0');
  }
}

/**
 * How long a spring takes to come to rest from 0 to 1, in whole ms: one past
 * the last millisecond its displacement is outside `SPRING_REST_DISPLACEMENT`.
 * Use it as the duration of a timeline track whose ease is that spring.
 */
export function springDurationMs(spring: SpringEase): number {
  if (spring.settleMs !== undefined) return spring.settleMs;
  assertSpring(spring);
  const mass = spring.mass ?? 1;
  const omega = Math.sqrt(spring.stiffness / mass);
  const zeta = spring.damping / (2 * Math.sqrt(spring.stiffness * mass));
  let last = 0;
  for (let ms = 1; ms <= SPRING_HORIZON_MS; ms += 1) {
    const seconds = ms / 1000;
    if (Math.abs(1 - springPosition(spring, seconds)) >= SPRING_REST_DISPLACEMENT) {
      last = ms;
      continue;
    }
    // Inside the band: stop once nothing later can leave it. An underdamped
    // spring stays under its envelope; a critically or overdamped one never
    // turns back once it is closing in.
    if (zeta >= 1) break;
    const envelope = Math.exp(-zeta * omega * seconds) / Math.sqrt(1 - zeta * zeta);
    if (envelope < SPRING_REST_DISPLACEMENT) break;
  }
  return last + 1;
}

function applySpring(ease: SpringEase, t: number): number {
  'worklet';
  if (t >= 1) return 1;
  // compileMotion and spring() fill settleMs, so nothing re-solves per frame.
  const settleMs = ease.settleMs ?? 1000;
  return springPosition(ease, (t * settleMs) / 1000);
}

export function applyEase(ease: MotionEase, progress: number): number {
  'worklet';
  const t = clamp01(progress);
  if (typeof ease === 'string') return applyNamedEase(ease, t);
  switch (ease.type) {
    case 'cubicBezier':
      return applyBezier(ease, t);
    case 'steps':
      return applySteps(ease, t);
    case 'spring':
      return applySpring(ease, t);
  }
}

function assertFinite(value: number, field: string) {
  if (!Number.isFinite(value)) throw new RangeError(`${field} must be finite`);
}

/** `cubic-bezier(x1, y1, x2, y2)`; x1 and x2 stay in [0, 1] as CSS requires. */
export function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  options: Readonly<{ inOut?: boolean }> = {},
): CubicBezierEase {
  assertFinite(x1, 'x1');
  assertFinite(y1, 'y1');
  assertFinite(x2, 'x2');
  assertFinite(y2, 'y2');
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) throw new RangeError('cubic-bezier x1 and x2 must be in [0, 1]');
  return Object.freeze(
    options.inOut
      ? { type: 'cubicBezier' as const, x1, y1, x2, y2, inOut: true }
      : { type: 'cubicBezier' as const, x1, y1, x2, y2 },
  );
}

/** `steps(count, jump-start | jump-end)`. */
export function steps(count: number, position: 'start' | 'end' = 'end'): StepsEase {
  if (!Number.isInteger(count) || count < 1) throw new RangeError('steps count must be an integer >= 1');
  return Object.freeze({ type: 'steps' as const, count, position });
}

/**
 * A spring ease. The result carries its rest time, so a timeline evaluating
 * it every frame (on the UI thread too) never re-solves it.
 */
export function spring(config: Readonly<{ stiffness: number; damping: number; mass?: number }>): SpringEase {
  const base: SpringEase = {
    type: 'spring',
    stiffness: config.stiffness,
    damping: config.damping,
    mass: config.mass ?? 1,
  };
  return Object.freeze({ ...base, settleMs: springDurationMs(base) });
}

const EASE_NAMES = new Set<string>([
  'linear', 'quad.in', 'quad.out', 'quad.inOut', 'cubic.in', 'cubic.out', 'cubic.inOut',
  'power2.in', 'power2.out', 'power2.inOut',
]);

/** Validates an ease and fills in a spring's rest time. */
export function normalizeEase(ease: MotionEase, field = 'ease'): MotionEase {
  if (typeof ease === 'string') {
    if (!EASE_NAMES.has(ease)) throw new RangeError(`${field}: unknown ease "${ease}"`);
    return ease;
  }
  switch (ease.type) {
    case 'cubicBezier':
      return cubicBezier(ease.x1, ease.y1, ease.x2, ease.y2, { inOut: ease.inOut });
    case 'steps':
      return steps(ease.count, ease.position);
    case 'spring':
      return ease.settleMs !== undefined ? ease : spring(ease);
    default:
      throw new RangeError(`${field} is not a Kinetrell ease`);
  }
}
