import { useEffect, useRef } from 'react';
import type { DependencyList } from 'react';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { applyEase, springDurationMs } from '../core/easing.js';
import type {
  CompiledMotion,
  CompiledTransition,
  MotionEase,
  MotionState,
} from '../core/types.js';

export type GsapTargetMap = Readonly<Record<string, gsap.TweenTarget>>;

export type GsapTimelineOptions = Readonly<{
  paused?: boolean;
  /** Wait before the first run (CSS `animation-delay`); repeats do not wait again. */
  delayMs?: number;
}>;

/**
 * Where a timeline rests when reduced motion is in effect. `finish` jumps to
 * the final state (the default, for entrances). `pause` holds the current
 * playhead, which for a fresh timeline is its start: use it for scroll-linked
 * scenes, whose resting state is the top of the scroll range.
 */
export type WebReducedMotionBehavior = 'finish' | 'pause';

/** Stop playback for reduced motion and leave the timeline at its resting state. */
export function settleReducedMotion(
  timeline: gsap.core.Timeline,
  behavior: WebReducedMotionBehavior = 'finish',
) {
  // A finite repeat rests where its last run ends (a yoyo with an odd repeat
  // count ends back at the start); an infinite one at the end of a run.
  if (behavior === 'finish') {
    if (timeline.repeat() > 0) timeline.totalProgress(1);
    else timeline.progress(1);
  }
  timeline.pause();
  return timeline;
}

let scrollTriggerRegistered = false;

/**
 * The GSAP ease for a Kinetrell ease: GSAP's own name for the named eases,
 * and the core easing as an ease function for curves, steps and springs, so
 * the browser draws the curve native draws.
 */
export function toGsapEase(ease: MotionEase): string | ((progress: number) => number) {
  if (typeof ease !== 'string') return (progress: number) => applyEase(ease, progress);
  switch (ease) {
    case 'linear':
      return 'none';
    case 'quad.in':
      return 'power1.in';
    case 'quad.out':
      return 'power1.out';
    case 'quad.inOut':
      return 'power1.inOut';
    case 'cubic.in':
    case 'power2.in':
      return 'power2.in';
    case 'cubic.out':
    case 'power2.out':
      return 'power2.out';
    case 'cubic.inOut':
    case 'power2.inOut':
      return 'power2.inOut';
  }
}

function seconds(milliseconds: number): number {
  return milliseconds / 1000;
}

export function ensureScrollTrigger(): boolean {
  if (typeof window === 'undefined') return false;
  if (!scrollTriggerRegistered) {
    gsap.registerPlugin(ScrollTrigger);
    scrollTriggerRegistered = true;
  }
  return true;
}

export function createGsapTimeline(
  motion: CompiledMotion,
  targets: GsapTargetMap,
  options: GsapTimelineOptions = {},
) {
  const timeline = gsap.timeline({
    paused: options.paused ?? true,
    repeat: motion.repeat === 'infinite' ? -1 : motion.repeat,
    yoyo: motion.yoyo,
    delay: seconds(options.delayMs ?? 0),
  });

  for (const [targetId, initial] of Object.entries(motion.initial)) {
    const target = targets[targetId];
    if (!target) throw new Error(`Missing GSAP target: ${targetId}`);
    // The initial state holds from the moment the timeline exists, through any
    // delay, not from its first tick: a delayed entrance must not show its end
    // state and then jump back.
    timeline.set(target, { ...(initial as gsap.TweenVars), immediateRender: true }, 0);
  }

  for (const track of motion.tracks) {
    const target = targets[track.target];
    if (!target) throw new Error(`Missing GSAP target: ${track.target}`);

    const vars: gsap.TweenVars = {
      ...(track.to as gsap.TweenVars),
      duration: seconds(track.durationMs),
      delay: seconds(track.delayMs ?? 0),
      ease: toGsapEase(track.ease),
      repeat: track.repeat ?? 0,
      repeatDelay: seconds(track.repeatDelayMs ?? 0),
      yoyo: track.yoyo ?? false,
    };

    const position = seconds(track.atMs);

    if (track.from) {
      timeline.fromTo(
        target,
        track.from as gsap.TweenVars,
        vars,
        position,
      );
    } else {
      timeline.to(target, vars, position);
    }
  }

  return timeline;
}

export type GsapTransitionOptions = Readonly<{
  /** Jump to the state with no tween (reduced motion, or the first frame). */
  immediate?: boolean;
  onComplete?: () => void;
}>;

/**
 * Moves `target` to `state` under a compiled transition, from wherever it is
 * now: a running tween on the same properties is replaced, not queued. A
 * spring runs for its rest time with the spring as its ease.
 */
export function gsapTransitionTo(
  target: gsap.TweenTarget,
  state: MotionState,
  transition: CompiledTransition,
  options: GsapTransitionOptions = {},
) {
  const ease = transition.ease;
  const durationMs =
    typeof ease !== 'string' && ease.type === 'spring' ? springDurationMs(ease) : transition.durationMs;
  if (options.immediate || durationMs === 0) {
    gsap.killTweensOf(target, Object.keys(state).join(','));
    gsap.set(target, state as gsap.TweenVars);
    options.onComplete?.();
    return null;
  }
  return gsap.to(target, {
    ...(state as gsap.TweenVars),
    duration: seconds(durationMs),
    delay: seconds(transition.delayMs),
    ease: toGsapEase(ease),
    overwrite: 'auto',
    onComplete: options.onComplete,
  });
}

export type ScrollTriggerConfig = Parameters<typeof ScrollTrigger.create>[0];

export function attachScrollTrigger(
  timeline: gsap.core.Timeline,
  config: Omit<ScrollTriggerConfig, 'animation'>,
) {
  if (!ensureScrollTrigger()) {
    throw new Error('ScrollTrigger requires a browser runtime');
  }

  return ScrollTrigger.create({
    ...config,
    animation: timeline,
  });
}

export function useGsapMotion(
  motion: CompiledMotion,
  targets: GsapTargetMap,
  options: Readonly<{
    autoplay?: boolean;
    dependencies?: DependencyList;
  }> = {},
) {
  const timelineRef = useRef<gsap.core.Timeline | null>(null);

  useGSAP(
    () => {
      const timeline = createGsapTimeline(motion, targets, { paused: true });
      timelineRef.current = timeline;

      if (options.autoplay) timeline.play();
      // @gsap/react records the timeline in its GSAP context and reverts that
      // context on dependency changes/unmount. Do not layer a second cleanup
      // contract inside the callback.
    },
    {
      dependencies: [
        motion,
        targets,
        options.autoplay,
        ...(options.dependencies ?? []),
      ],
      revertOnUpdate: true,
    },
  );

  useEffect(
    () => () => {
      timelineRef.current = null;
    },
    [],
  );

  return timelineRef;
}
