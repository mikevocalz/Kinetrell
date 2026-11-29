import type { ComponentProps } from 'react';
import Animated from 'react-native-reanimated';
import type { MotionState, TransitionDefinition } from '../core/types.js';
import type { NativeMotionHandle } from './runtime.js';
import { useMotionStyle } from './runtime.js';
import { useMotionTransition, type NativeTransitionOptions } from './transition.js';

type MotionBinding = {
  motion: NativeMotionHandle;
  target: string;
};

type MotionViewProps = ComponentProps<typeof Animated.View> & MotionBinding;
type MotionTextProps = ComponentProps<typeof Animated.Text> & MotionBinding;
type MotionImageProps = ComponentProps<typeof Animated.Image> & MotionBinding;

export function MotionView({
  motion,
  target,
  style,
  ...props
}: MotionViewProps) {
  const motionStyle = useMotionStyle(motion, target);
  return <Animated.View {...props} style={[style, motionStyle]} />;
}

export function MotionText({
  motion,
  target,
  style,
  ...props
}: MotionTextProps) {
  const motionStyle = useMotionStyle(motion, target);
  return <Animated.Text {...props} style={[style, motionStyle]} />;
}

export function MotionImage({
  motion,
  target,
  style,
  ...props
}: MotionImageProps) {
  const motionStyle = useMotionStyle(motion, target);
  return <Animated.Image {...props} style={[style, motionStyle]} />;
}

type MotionTransitionViewProps = ComponentProps<typeof Animated.View> &
  NativeTransitionOptions & {
    transition: TransitionDefinition;
    state: MotionState;
  };

/** A view that moves to each new `state` under `transition` (see useMotionTransition). */
export function MotionTransitionView({
  transition,
  state,
  reducedMotion,
  onComplete,
  style,
  ...props
}: MotionTransitionViewProps) {
  const transitionStyle = useMotionTransition(transition, state, { reducedMotion, onComplete });
  return <Animated.View {...props} style={[style, transitionStyle]} />;
}

export const Motion = Object.freeze({
  View: MotionView,
  Text: MotionText,
  Image: MotionImage,
});
