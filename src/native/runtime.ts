import {
  cancelAnimation,
  Easing,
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
import { compileMotion } from '../core/compile.js';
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

/** Where a repeating motion rests once its runs are spent. */
function finalRunEnd(motion: CompiledMotion): number {
  if (motion.repeat === 'infinite') return motion.durationMs;
  return motion.yoyo && motion.repeat % 2 === 1 ? 0 : motion.durationMs;
}

export function useMotion(
  definition: MotionDefinition,
  options: NativeMotionOptions = {},
): NativeMotionHandle {
  const compiled = useMemo(() => compileMotion(definition), [definition]);
  const playheadMs = useSharedValue(0);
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
        { duration: distance / rate, easing: LINEAR },
        (finished) => {
          if (finished) scheduleOnRN(notifyComplete);
        },
      );
      playheadMs.value = waitMs > 0 ? withDelay(waitMs, timing) : timing;
    },
    [compiled.durationMs, notifyComplete, playheadMs, shouldReduceMotion],
  );

  /** Runs a repeating motion from `fromMs` within its first run. */
  const runLoop = useCallback(
    (fromMs: number, waitMs: number) => {
      cancelAnimation(playheadMs);
      directionRef.current = 1;
      const duration = compiled.durationMs;

      if (shouldReduceMotion) {
        playheadMs.value = finalRunEnd(compiled);
        playingRef.current = false;
        if (compiled.repeat !== 'infinite') onCompleteRef.current?.();
        return;
      }

      const rate = playbackRateRef.current;
      const cycle = duration / rate;
      const runs = compiled.repeat === 'infinite' ? -1 : compiled.repeat + 1;
      const onDone = (finished?: boolean) => {
        'worklet';
        if (finished) scheduleOnRN(notifyComplete);
      };
      playingRef.current = true;

      let animation;
      if (fromMs <= 0) {
        playheadMs.value = 0;
        animation = withRepeat(withTiming(duration, { duration: cycle, easing: LINEAR }), runs, compiled.yoyo, onDone);
      } else {
        // Finish the current run, then loop as if from the start.
        playheadMs.value = fromMs;
        const rest = withTiming(duration, { duration: (duration - fromMs) / rate, easing: LINEAR });
        const loop = compiled.yoyo
          ? withRepeat(withTiming(0, { duration: cycle, easing: LINEAR }), -1, true)
          : withRepeat(
              withSequence(
                withTiming(0, { duration: 0 }),
                withTiming(duration, { duration: cycle, easing: LINEAR }),
              ),
              -1,
              false,
            );
        animation = withSequence(rest, loop);
      }
      playheadMs.value = waitMs > 0 ? withDelay(waitMs, animation) : animation;
    },
    [compiled, notifyComplete, playheadMs, shouldReduceMotion],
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
    cancelAnimation(playheadMs);
    playingRef.current = false;
  }, [playheadMs]);

  const resume = useCallback(() => {
    if (repeats) {
      if (compiled.repeat === 'infinite') runLoop(playheadMs.value, 0);
      else runLoop(0, 0);
      return;
    }
    const destination = directionRef.current === 1 ? compiled.durationMs : 0;
    animateTo(destination, directionRef.current);
  }, [animateTo, compiled.durationMs, compiled.repeat, playheadMs, repeats, runLoop]);

  const reverse = useCallback(() => {
    if (playheadMs.value <= 0) playheadMs.value = compiled.durationMs;
    animateTo(0, -1);
  }, [animateTo, compiled.durationMs, playheadMs]);

  const restart = useCallback(() => {
    cancelAnimation(playheadMs);
    playheadMs.value = 0;
    if (repeats) runLoop(0, delayMs);
    else animateTo(compiled.durationMs, 1, delayMs);
  }, [animateTo, compiled.durationMs, delayMs, playheadMs, repeats, runLoop]);

  const seek = useCallback(
    (timeMs: number) => {
      if (!Number.isFinite(timeMs)) throw new RangeError('timeMs must be finite');
      cancelAnimation(playheadMs);
      playingRef.current = false;
      playheadMs.value = Math.min(Math.max(0, timeMs), compiled.durationMs);
    },
    [compiled.durationMs, playheadMs],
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
    cancelAnimation(playheadMs);
    playingRef.current = false;
  }, [playheadMs]);

  useEffect(() => {
    if (!shouldReduceMotion) return;

    const wasPlaying = playingRef.current;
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
  }, [options.pauseOnBackground, playheadMs, resume]);

  useEffect(() => {
    if (options.autoplay) play();
    return () => {
      resumeAfterBackgroundRef.current = false;
      playingRef.current = false;
      cancelAnimation(playheadMs);
    };
  }, [options.autoplay, play, playheadMs]);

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
