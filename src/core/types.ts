export type MotionPrimitive = number | string;

export type GradientStop = { color: string; position?: number };
export type LinearGradientValue = {
  type: 'linear-gradient';
  angle?: number;
  stops: readonly GradientStop[];
};
export type RadialGradientValue = {
  type: 'radial-gradient';
  stops: readonly GradientStop[];
};
export type GradientValue = LinearGradientValue | RadialGradientValue;

export type MotionValue = MotionPrimitive | GradientValue;
export type MotionState = Readonly<Record<string, MotionValue>>;
export type MotionInitial = Readonly<Record<string, MotionState>>;

export type EaseName =
  | 'linear'
  | 'quad.in'
  | 'quad.out'
  | 'quad.inOut'
  | 'cubic.in'
  | 'cubic.out'
  | 'cubic.inOut'
  | 'power2.in'
  | 'power2.out'
  | 'power2.inOut';

/**
 * A CSS-style cubic Bézier curve (the same four numbers as
 * `cubic-bezier(x1, y1, x2, y2)`). `inOut` runs the curve as an ease-in over
 * the first half and mirrors it over the second, which is how React Native's
 * `Easing.inOut(curve)` composes; plain curves leave it off.
 */
export type CubicBezierEase = Readonly<{
  type: 'cubicBezier';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  inOut?: boolean;
}>;

/**
 * Hold-and-jump steps, as CSS `steps(count, jump-start | jump-end)`.
 * `start` jumps at the beginning of each step, `end` (the CSS default) at its
 * end.
 */
export type StepsEase = Readonly<{
  type: 'steps';
  count: number;
  position?: 'start' | 'end';
}>;

/**
 * A damped spring (mass, stiffness, damping, the parameters React Native's
 * `Animated.spring` and Reanimated's `withSpring` take). On a timeline the
 * spring is solved from rest and normalised over the track's duration, so
 * the track should last `springDurationMs(spring)`. State transitions on
 * native run it as real spring physics and carry velocity when retargeted.
 */
export type SpringEase = Readonly<{
  type: 'spring';
  stiffness: number;
  damping: number;
  mass?: number;
  /** Rest time in ms; `spring()` and `compileMotion` fill it in. */
  settleMs?: number;
}>;

export type MotionEase = EaseName | CubicBezierEase | StepsEase | SpringEase;

export type MotionTrack = Readonly<{
  target: string;
  from?: MotionState;
  to: MotionState;
  atMs?: number;
  durationMs: number;
  delayMs?: number;
  ease?: MotionEase;
  repeat?: number;
  repeatDelayMs?: number;
  yoyo?: boolean;
}>;

/** How many times a whole motion plays after its first run. */
export type MotionRepeat = number | 'infinite';

export type MotionDefinition = Readonly<{
  schemaVersion?: 1;
  id: string;
  initial: MotionInitial;
  tracks: readonly MotionTrack[];
  labels?: Readonly<Record<string, number>>;
  /**
   * Replays the whole motion after it ends: a count, or `'infinite'` for a
   * loop (spinners, pulses, marquees). Default 0.
   */
  repeat?: MotionRepeat;
  /** With `repeat`, every second run plays backwards (CSS `alternate`). */
  yoyo?: boolean;
}>;

export type CompiledTrack = Readonly<MotionTrack & {
  atMs: number;
  endMs: number;
  ease: MotionEase;
}>;

export type CompiledMotion = Readonly<{
  schemaVersion: 1;
  id: string;
  initial: MotionInitial;
  tracks: readonly CompiledTrack[];
  labels: Readonly<Record<string, number>>;
  /** One run of the motion; repeats are not included. */
  durationMs: number;
  repeat: MotionRepeat;
  yoyo: boolean;
}>;

/**
 * A state transition: how a target moves to whatever state it is given next,
 * from wherever it is (CSS `transition`, Legend Motion's `animate`). Defined
 * once like a motion; the states arrive at run time.
 */
export type TransitionDefinition = Readonly<{
  id: string;
  durationMs: number;
  ease?: MotionEase;
  delayMs?: number;
}>;

export type CompiledTransition = Readonly<{
  id: string;
  durationMs: number;
  ease: MotionEase;
  delayMs: number;
}>;
