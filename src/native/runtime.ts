import {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { AppState } from 'react-native';
import { scheduleOnRN } from 'react-native-worklets';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { compileMotion, cyclePlayhead } from '../core/compile.js';
import type {
  CompiledMotion,
  MotionDefinition,
  MotionValue,
} from '../core/types.js';
import { createNativeTargetPlan } from './plan.js';
import { reducedMotionDestination, type ReducedMotionBehavior } from './lifecycle.js';
import {
  evaluateNativePlan,
  valuesToAnimatedStyle,
} from './worklet.js';

export type ReducedMotionPolicy = 'system' | 'always' | 'never';

export type NativeMotionOptions = Readonly<{
  autoplay?: boolean;
  playbackRate?: number;
  /** Wait before `play()` and `restart()` start the playhead (CSS `animation-delay`). */
  delayMs?: number;
  reducedMotion?: ReducedMotionPolicy;
  reducedMotionBehavior?: ReducedMotionBehavior;
  pauseOnBackground?: boolean;
  onComplete?: () => void;
}>;

export type NativeMotionHandle = Readonly<{
  compiled: CompiledMotion;
  playheadMs: SharedValue<number>;
  progress: SharedValue<number>;
  play: () => void;
  pause: () => void;
  resume: () => void;
  reverse: () => void;
  restart: () => void;
  seek: (timeMs: number) => void;
  setProgress: (progress: number) => void;
  setPlaybackRate: (rate: number) => void;
  cancel: () => void;
}>;

// The playhead is time: it must advance linearly, and every track applies its
// own ease. (withTiming's default easing is inOut(quad).)
const LINEAR = Easing.linear;
// Kinetrell applies the reduced-motion policy itself before it animates, so
// Reanimated must not apply the OS setting a second time (its default is
// ReduceMotion.System, which would skip a motion whose policy is 'never').
const NEVER = ReduceMotion.Never;

/** Where a repeating motion rests once its runs are spent. */
function finalRunEnd(motion: CompiledMotion): number {
  if (motion.repeat === 'infinite') return motion.durationMs;
  return motion.yoyo && motion.repeat % 2 === 1 ? 0 : motion.durationMs;
}

/**
 * The clock a repeating motion runs on: elapsed time across all its runs
 * (finite), or across one there-and-back cycle (infinite). The playhead is
 * read off it, so pausing and resuming keeps the run and its direction.
 */
function repeatSpan(motion: CompiledMotion): number {
  if (motion.repeat === 'infinite') return motion.durationMs * (motion.yoyo ? 2 : 1);
  return motion.durationMs * (motion.repeat + 1);
}

export function useMotion(
  definition: MotionDefinition,
  options: NativeMotionOptions = {},
): NativeMotionHandle {
  const compiled = useMemo(() => compileMotion(definition), [definition]);
  const playheadMs = useSharedValue(0);
  const clockMs = useSharedValue(0);
  const systemReducedMotion = useReducedMotion();
  const playbackRateRef = useRef(options.playbackRate ?? 1);
  const directionRef = useRef<1 | -1>(1);
  const playingRef = useRef(false);
  const onCompleteRef = useRef(options.onComplete);
  const resumeAfterBackgroundRef = useRef(false);
  const delayMs = Math.max(0, options.delayMs ?? 0);
  const repeats = compiled.repeat !== 0;

  onCompleteRef.current = options.onComplete;

  const shouldReduceMotion =
    options.reducedMotion === 'always' ||
    (options.reducedMotion !== 'never' && systemReducedMotion);

  const progress = useDerivedValue(() => {
    if (compiled.durationMs === 0) return 1;
    return Math.min(1, Math.max(0, playheadMs.value / compiled.durationMs));
  });

  // A repeating motion's playhead follows its clock on the UI thread.
  useAnimatedReaction(
    () => clockMs.value,
    (clock, previous) => {
      if (!repeats || previous === null || clock === previous) return;
      playheadMs.value = cyclePlayhead(compiled, clock);
    },
    [compiled, repeats],
  );

  const notifyComplete = useCallback(() => {
    playingRef.current = false;
    onCompleteRef.current?.();
  }, []);

  const animateTo = useCallback(
    (destination: number, direction: 1 | -1, waitMs = 0) => {
      cancelAnimation(playheadMs);
      directionRef.current = direction;

      if (shouldReduceMotion || compiled.durationMs === 0) {
        playheadMs.value = destination;
        playingRef.current = false;
        onCompleteRef.current?.();
        return;
      }

      const current = playheadMs.value;
      const distance = Math.abs(destination - current);
      const rate = playbackRateRef.current;

      if (distance === 0) {
        playingRef.current = false;
        onCompleteRef.current?.();
        return;
      }

      playingRef.current = true;
      const timing = withTiming(
        destination,
        { duration: distance / rate, easing: LINEAR, reduceMotion: NEVER },
        (finished) => {
          if (finished) scheduleOnRN(notifyComplete);
        },
      );
      playheadMs.value = waitMs > 0 ? withDelay(waitMs, timing, NEVER) : timing;
    },
    [compiled.durationMs, notifyComplete, playheadMs, shouldReduceMotion],
  );

  /** Runs a repeating motion's clock from `fromClockMs`. */
  const runLoop = useCallback(
    (fromClockMs: number, waitMs: number) => {
      cancelAnimation(clockMs);
      cancelAnimation(playheadMs);
      directionRef.current = 1;
      const span = repeatSpan(compiled);

      if (shouldReduceMotion) {
        clockMs.value = compiled.repeat === 'infinite' ? compiled.durationMs : span;
        playheadMs.value = finalRunEnd(compiled);
        playingRef.current = false;
        if (compiled.repeat !== 'infinite') onCompleteRef.current?.();
        return;
      }

      const from = Math.min(Math.max(0, fromClockMs), span);
      if (compiled.repeat !== 'infinite' && from >= span) {
        playingRef.current = false;
        return;
      }

      const rate = playbackRateRef.current;
      playingRef.current = true;
      clockMs.value = from;
      let animation: number;
      if (compiled.repeat !== 'infinite') {
        animation = withTiming(
          span,
          { duration: (span - from) / rate, easing: LINEAR, reduceMotion: NEVER },
          (finished) => {
            if (finished) scheduleOnRN(notifyComplete);
          },
        );
      } else {
        const cycle = withTiming(span, { duration: span / rate, easing: LINEAR, reduceMotion: NEVER });
        const forever = withRepeat(
          withSequence(NEVER, withTiming(0, { duration: 0, reduceMotion: NEVER }), cycle),
          -1,
          false,
          undefined,
          NEVER,
        );
        animation =
          from === 0
            ? forever
            : withSequence(NEVER, withTiming(span, { duration: (span - from) / rate, easing: LINEAR, reduceMotion: NEVER }), forever);
      }
      clockMs.value = waitMs > 0 ? withDelay(waitMs, animation, NEVER) : animation;
    },
    [clockMs, compiled, notifyComplete, playheadMs, shouldReduceMotion],
  );

  const play = useCallback(() => {
    if (repeats) {
      runLoop(0, delayMs);
      return;
    }
    if (playheadMs.value >= compiled.durationMs) playheadMs.value = 0;
    animateTo(compiled.durationMs, 1, delayMs);
  }, [animateTo, compiled.durationMs, delayMs, playheadMs, repeats, runLoop]);

  const pause = useCallback(() => {
    cancelAnimation(clockMs);
    cancelAnimation(playheadMs);
    playingRef.current = false;
  }, [clockMs, playheadMs]);

  const resume = useCallback(() => {
    if (repeats) {
      runLoop(clockMs.value, 0);
      return;
    }
    const destination = directionRef.current === 1 ? compiled.durationMs : 0;
    animateTo(destination, directionRef.current);
  }, [animateTo, clockMs, compiled.durationMs, repeats, runLoop]);

  const reverse = useCallback(() => {
    cancelAnimation(clockMs);
    if (playheadMs.value <= 0) playheadMs.value = compiled.durationMs;
    animateTo(0, -1);
  }, [animateTo, clockMs, compiled.durationMs, playheadMs]);

  const restart = useCallback(() => {
    cancelAnimation(clockMs);
    cancelAnimation(playheadMs);
    playheadMs.value = 0;
    if (repeats) runLoop(0, delayMs);
    else animateTo(compiled.durationMs, 1, delayMs);
  }, [animateTo, clockMs, compiled.durationMs, delayMs, playheadMs, repeats, runLoop]);

  const seek = useCallback(
    (timeMs: number) => {
      if (!Number.isFinite(timeMs)) throw new RangeError('timeMs must be finite');
      cancelAnimation(clockMs);
      cancelAnimation(playheadMs);
      playingRef.current = false;
      const time = Math.min(Math.max(0, timeMs), compiled.durationMs);
      clockMs.value = time;
      playheadMs.value = time;
    },
    [clockMs, compiled.durationMs, playheadMs],
  );

  const setProgress = useCallback(
    (nextProgress: number) => {
      if (!Number.isFinite(nextProgress)) {
        throw new RangeError('progress must be finite');
      }
      seek(Math.min(1, Math.max(0, nextProgress)) * compiled.durationMs);
    },
    [compiled.durationMs, seek],
  );

  const setPlaybackRate = useCallback(
    (rate: number) => {
      if (!Number.isFinite(rate) || rate <= 0) {
        throw new RangeError('playbackRate must be > 0');
      }

      playbackRateRef.current = rate;

      if (playingRef.current) resume();
    },
    [resume],
  );

  const cancel = useCallback(() => {
    cancelAnimation(clockMs);
    cancelAnimation(playheadMs);
    playingRef.current = false;
  }, [clockMs, playheadMs]);

  useEffect(() => {
    if (!shouldReduceMotion) return;

    const wasPlaying = playingRef.current;
    cancelAnimation(clockMs);
    cancelAnimation(playheadMs);
    playingRef.current = false;

    const behavior = options.reducedMotionBehavior ?? 'finish';
    const destination =
      repeats && behavior === 'finish'
        ? finalRunEnd(compiled)
        : reducedMotionDestination(
            playheadMs.value,
            compiled.durationMs,
            directionRef.current,
            behavior,
          );
    playheadMs.value = destination;

    if (wasPlaying && behavior === 'finish' && compiled.repeat !== 'infinite') {
      onCompleteRef.current?.();
    }
  }, [
    clockMs,
    compiled,
    options.reducedMotionBehavior,
    playheadMs,
    repeats,
    shouldReduceMotion,
  ]);

  useEffect(() => {
    if (options.pauseOnBackground === false) return;

    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        resumeAfterBackgroundRef.current = playingRef.current;
        if (playingRef.current) {
          cancelAnimation(clockMs);
          cancelAnimation(playheadMs);
          playingRef.current = false;
        }
        return;
      }

      if (resumeAfterBackgroundRef.current) {
        resumeAfterBackgroundRef.current = false;
        resume();
      }
    });

    return () => subscription.remove();
  }, [clockMs, options.pauseOnBackground, playheadMs, resume]);

  useEffect(() => {
    if (options.autoplay) play();
    return () => {
      resumeAfterBackgroundRef.current = false;
      playingRef.current = false;
      cancelAnimation(clockMs);
      cancelAnimation(playheadMs);
    };
  }, [clockMs, options.autoplay, play, playheadMs]);

  return useMemo(
    () => ({
      compiled,
      playheadMs,
      progress,
      play,
      pause,
      resume,
      reverse,
      restart,
      seek,
      setProgress,
      setPlaybackRate,
      cancel,
    }),
    [
      cancel,
      compiled,
      pause,
      play,
      playheadMs,
      progress,
      restart,
      resume,
      reverse,
      seek,
      setPlaybackRate,
      setProgress,
    ],
  );
}

export function useMotionStyle(
  motion: NativeMotionHandle,
  target: string,
) {
  const plan = useMemo(
    () => createNativeTargetPlan(motion.compiled, target),
    [motion.compiled, target],
  );

  return useAnimatedStyle(() => {
    const values = evaluateNativePlan(plan, motion.playheadMs.value);
    return valuesToAnimatedStyle(values);
  }, [plan, motion.playheadMs]);
}

/**
 * One property of a motion target as a shared value, for consumers that take
 * shared values rather than styles (Skia props, shader uniforms). `map`, a
 * worklet, shapes it on the UI thread (for example into a Skia transform).
 */
export function useMotionValue<T = number>(
  motion: NativeMotionHandle,
  target: string,
  property: string,
  map?: (value: number) => T,
): SharedValue<T> {
  const plan = useMemo(
    () => createNativeTargetPlan(motion.compiled, target),
    [motion.compiled, target],
  );
  if (!plan.properties.includes(property)) {
    throw new Error(`Motion "${motion.compiled.id}" has no ${target}.${property}`);
  }

  return useDerivedValue(() => {
    const values = evaluateNativePlan(plan, motion.playheadMs.value) as Record<string, MotionValue>;
    const raw = values[property];
    const value = typeof raw === 'number' ? raw : 0;
    return (map ? map(value) : value) as T;
  }, [plan, motion.playheadMs, property, map]);
}
