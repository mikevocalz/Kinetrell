import {
  cancelAnimation,
  ReduceMotion,
  useAnimatedScrollHandler,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import type { MotionEase } from '../core/types.js';
import { toReanimatedEasing } from './easing.js';
import type { NativeMotionHandle } from './runtime.js';
import { retractProgress, retractSettleTarget } from './scroll-math.js';

export type ScrollRetractOptions = Readonly<{
  /** How far the content scrolls to retract the surface fully (its height, usually). */
  distance: number | SharedValue<number>;
  /** How long the settle to shown or retracted takes. */
  settleDurationMs: number;
  /** Ease of the settle. Default `quad.inOut`. */
  settleEase?: MotionEase;
  /** Within this many points of the top, the surface always settles shown. Default 8. */
  nearStart?: number;
}>;

/**
 * Hide-on-scroll for a header or toolbar: the scroll handler moves `motion`'s
 * playhead with each scroll delta (down retracts, up reveals) and settles it
 * to either end when the drag or the momentum ends. `motion` runs from the
 * shown state (0) to the retracted state (its end). Everything runs on the UI
 * thread; attach the handler to an Animated scroll view.
 */
export function useScrollRetract(
  motion: NativeMotionHandle,
  options: ScrollRetractOptions,
) {
  const lastOffset = useSharedValue(0);
  const nearStart = options.nearStart ?? 8;
  const settleDurationMs = options.settleDurationMs;
  const distance = options.distance;
  const settleEasing = toReanimatedEasing(options.settleEase ?? 'quad.inOut');

  const settle = (scrollOffset: number) => {
    'worklet';
    const duration = motion.compiled.durationMs;
    const current = duration === 0 ? 0 : motion.playheadMs.value / duration;
    const target = retractSettleTarget(current, scrollOffset, nearStart);
    // Scroll-linked: the settle finishes the finger's motion, so it runs
    // whatever the OS motion setting, as the scroll itself does.
    motion.playheadMs.value = withTiming(target * duration, {
      duration: settleDurationMs,
      easing: settleEasing,
      reduceMotion: ReduceMotion.Never,
    });
  };

  return useAnimatedScrollHandler({
    onScroll: (event) => {
      const offset = event.contentOffset.y;
      const delta = offset - lastOffset.value;
      lastOffset.value = offset;
      // A bounce past the top reads as an upward drag; ignore it.
      if (offset < 0) return;
      const duration = motion.compiled.durationMs;
      if (duration === 0) return;
      cancelAnimation(motion.playheadMs);
      const span = typeof distance === 'number' ? distance : distance.value;
      const next = retractProgress(motion.playheadMs.value / duration, delta, span);
      motion.playheadMs.value = next * duration;
    },
    onEndDrag: (event) => {
      settle(event.contentOffset.y);
    },
    onMomentumEnd: (event) => {
      settle(event.contentOffset.y);
    },
  }, [distance, nearStart, settleDurationMs, settleEasing, motion]);
}
