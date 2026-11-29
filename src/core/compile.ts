import { normalizeEase } from './easing.js';
import type {
  CompiledMotion,
  CompiledTrack,
  CompiledTransition,
  MotionDefinition,
  MotionRepeat,
  TransitionDefinition,
} from './types.js';

function finiteNonNegative(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${field} must be a finite number >= 0`);
  return value;
}

function motionRepeat(value: MotionRepeat | undefined): MotionRepeat {
  if (value === undefined) return 0;
  if (value === 'infinite') return value;
  if (!Number.isInteger(value) || value < 0) throw new RangeError('repeat must be an integer >= 0 or "infinite"');
  return value;
}

export function compileMotion(definition: MotionDefinition): CompiledMotion {
  if (!definition.id.trim()) throw new Error('Motion id is required');
  const labels = Object.freeze({ ...(definition.labels ?? {}) });
  for (const [name, value] of Object.entries(labels)) finiteNonNegative(value, `label:${name}`);

  let durationMs = 0;
  const tracks: CompiledTrack[] = definition.tracks.map((track, index) => {
    if (!definition.initial[track.target]) throw new Error(`Unknown target "${track.target}" at track ${index}`);
    const atMs = finiteNonNegative(track.atMs ?? 0, `tracks[${index}].atMs`);
    const duration = finiteNonNegative(track.durationMs, `tracks[${index}].durationMs`);
    const delay = finiteNonNegative(track.delayMs ?? 0, `tracks[${index}].delayMs`);
    const repeatDelay = finiteNonNegative(track.repeatDelayMs ?? 0, `tracks[${index}].repeatDelayMs`);
    const repeat = track.repeat ?? 0;
    if (!Number.isInteger(repeat) || repeat < 0) throw new RangeError(`tracks[${index}].repeat must be an integer >= 0`);
    const endMs = atMs + delay + duration * (repeat + 1) + repeatDelay * repeat;
    durationMs = Math.max(durationMs, endMs);
    const ease = normalizeEase(track.ease ?? 'linear', `tracks[${index}].ease`);
    return Object.freeze({ ...track, atMs, endMs, ease });
  });

  const repeat = motionRepeat(definition.repeat);
  if (repeat !== 0 && durationMs === 0) throw new RangeError('A repeating motion needs a duration > 0');

  return Object.freeze({
    schemaVersion: 1 as const,
    id: definition.id,
    initial: definition.initial,
    tracks: Object.freeze(tracks),
    labels,
    durationMs,
    repeat,
    yoyo: definition.yoyo ?? false,
  });
}

/** Freezes a transition definition, as `defineMotion` does for motions. */
export function defineTransition<const T extends TransitionDefinition>(definition: T): T {
  return Object.freeze(definition);
}

export function compileTransition(definition: TransitionDefinition): CompiledTransition {
  if (!definition.id.trim()) throw new Error('Transition id is required');
  return Object.freeze({
    id: definition.id,
    durationMs: finiteNonNegative(definition.durationMs, `${definition.id}.durationMs`),
    ease: normalizeEase(definition.ease ?? 'linear', `${definition.id}.ease`),
    delayMs: finiteNonNegative(definition.delayMs ?? 0, `${definition.id}.delayMs`),
  });
}

/**
 * Playhead within one run of a motion, `elapsedMs` after it started. Odd runs
 * of a yoyo motion play backwards; past its last run a motion rests on the
 * end it finished on.
 */
export function cyclePlayhead(motion: CompiledMotion, elapsedMs: number): number {
  'worklet';
  const duration = motion.durationMs;
  if (elapsedMs <= 0 || duration === 0) return 0;
  const runs = motion.repeat === 'infinite' ? Infinity : motion.repeat + 1;
  const run = Math.floor(elapsedMs / duration);
  if (run >= runs) {
    const lastRun = runs - 1;
    return motion.yoyo && lastRun % 2 === 1 ? 0 : duration;
  }
  const within = elapsedMs - run * duration;
  return motion.yoyo && run % 2 === 1 ? duration - within : within;
}
