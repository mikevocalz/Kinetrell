import { useEffect, useMemo, useRef } from 'react';
import {
  cancelAnimation,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { compileTransition } from '../core/compile.js';
import type {
  CompiledTransition,
  MotionState,
  TransitionDefinition,
} from '../core/types.js';
import { toReanimatedEasing } from './easing.js';
import type { ReducedMotionPolicy } from './runtime.js';
import { valuesToAnimatedStyle } from './worklet.js';

export type NativeTransitionOptions = Readonly<{
  reducedMotion?: ReducedMotionPolicy;
  /**
   * Called when the view comes to rest in its state: once after mount (the
   * first state applies without motion), then each time a change finishes
   * moving. Not called for a change that is interrupted.
   */
  onComplete?: () => void;
}>;

type Animatable = number | string | Readonly<Record<string, number | string>>;

/**
 * The animation that carries a value to `to` under a transition. Spring eases
 * run as Reanimated spring physics, so a retarget keeps its velocity; every
 * other ease is a timing curve evaluated by the core easing.
 */
export function buildTransitionAnimation<T extends Animatable>(
  transition: CompiledTransition,
  to: T,
  callback?: (finished?: boolean) => void,
): T {
  'worklet';
  const ease = transition.ease;
  const animation =
    typeof ease !== 'string' && ease.type === 'spring'
      ? withSpring(to as never, { stiffness: ease.stiffness, damping: ease.damping, mass: ease.mass ?? 1 }, callback)
      : withTiming(to as never, { duration: transition.durationMs, easing: toReanimatedEasing(ease) }, callback);
  return (transition.delayMs > 0 ? withDelay(transition.delayMs, animation) : animation) as unknown as T;
}

function stateKey(state: MotionState): string {
  return JSON.stringify(state);
}

function useShouldReduce(policy: ReducedMotionPolicy | undefined) {
  const system = useReducedMotion();
  return policy === 'always' || (policy !== 'never' && system);
}

/**
 * Moves a view to each new `state` under `transition`, from wherever it is
 * when the state changes (a CSS transition). The keys of `state` must stay
 * the same between renders. Returns an animated style.
 */
export function useMotionTransition(
  definition: TransitionDefinition,
  state: MotionState,
  options: NativeTransitionOptions = {},
) {
  const transition = useMemo(() => compileTransition(definition), [definition]);
  const values = useSharedValue<Record<string, number | string>>(state as Record<string, number | string>);
  const reduce = useShouldReduce(options.reducedMotion);
  const onCompleteRef = useRef(options.onComplete);
  onCompleteRef.current = options.onComplete;
  const key = stateKey(state);
  const mounted = useRef(false);

  useEffect(() => {
    if (!mounted.current) {
      // The first state is applied without motion, and the view is at rest in it.
      mounted.current = true;
      onCompleteRef.current?.();
      return;
    }
    const next = JSON.parse(key) as Record<string, number | string>;
    const done = () => onCompleteRef.current?.();
    cancelAnimation(values);
    if (reduce || transition.durationMs === 0) {
      values.value = next;
      done();
      return;
    }
    values.value = buildTransitionAnimation(transition, next, (finished) => {
      'worklet';
      if (finished) scheduleOnRN(done);
    });
  }, [key, reduce, transition, values]);

  return useAnimatedStyle(() => valuesToAnimatedStyle(values.value), [values]);
}

/**
 * A single number moved by a transition, for shared-value consumers (Skia).
 * `target` is a number from React, or a worklet read on the UI thread whenever
 * the values it reads change (for example a gesture's `isActive`).
 */
export function useMotionTransitionValue(
  definition: TransitionDefinition,
  target: number | (() => number),
  options: Pick<NativeTransitionOptions, 'reducedMotion'> = {},
): SharedValue<number> {
  const transition = useMemo(() => compileTransition(definition), [definition]);
  const read = typeof target === 'function' ? target : null;
  const value = useSharedValue(read ? 0 : (target as number));
  const reduce = useShouldReduce(options.reducedMotion);
  const fromReact = read ? null : (target as number);

  useEffect(() => {
    if (fromReact === null) return;
    cancelAnimation(value);
    value.value = reduce || transition.durationMs === 0 ? fromReact : buildTransitionAnimation(transition, fromReact);
  }, [fromReact, reduce, transition, value]);

  useAnimatedReaction(
    () => (read ? read() : null),
    (next, previous) => {
      if (next === null || next === previous) return;
      value.value = reduce || transition.durationMs === 0 ? next : buildTransitionAnimation(transition, next);
    },
    [read, reduce, transition],
  );

  return value;
}
