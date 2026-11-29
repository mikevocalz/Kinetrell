import Animated, { useReducedMotion } from 'react-native-reanimated';
import type { ComponentType } from 'react';

export type { SharedValue } from 'react-native-reanimated';

/**
 * Makes a host component accept Kinetrell's animated styles and scroll
 * handlers (Reanimated's createAnimatedComponent), for views Kinetrell does
 * not wrap itself, such as a third-party scroll view.
 */
export function createMotionComponent<P extends object>(component: ComponentType<P>) {
  return Animated.createAnimatedComponent(component);
}

/** The OS reduce-motion setting as Kinetrell's native runtime reads it, synchronously on first render. */
export function useSystemReducedMotion(): boolean {
  return useReducedMotion();
}
