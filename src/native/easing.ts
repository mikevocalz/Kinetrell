import { applyEase } from '../core/easing.js';
import type { MotionEase } from '../core/types.js';

/**
 * A Reanimated easing (a worklet from progress to eased progress) for any
 * Kinetrell ease, evaluated by the same code the core and GSAP use.
 */
export function toReanimatedEasing(ease: MotionEase) {
  'worklet';
  return (progress: number) => {
    'worklet';
    return applyEase(ease, progress);
  };
}
