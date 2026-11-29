# Eases, loops and transitions

Three additions that let a design system move its whole motion vocabulary onto
Kinetrell: curves beyond the named eases, motions that repeat, and state
transitions that run from wherever a value is to wherever it is told to go.

## Eases

`MotionTrack.ease` (and `TransitionDefinition.ease`) takes a `MotionEase`:

| Form | Built with | Same as |
| --- | --- | --- |
| a name (`'cubic.out'`, …) | the string | unchanged |
| cubic Bézier | `cubicBezier(x1, y1, x2, y2)` | CSS `cubic-bezier()` |
| cubic Bézier, mirrored | `cubicBezier(x1, y1, x2, y2, { inOut: true })` | React Native `Easing.inOut(Easing.bezier(...))` |
| steps | `steps(count, 'start' \| 'end')` | CSS `steps(n, jump-start \| jump-end)` |
| spring | `spring({ stiffness, damping, mass })` | Reanimated `withSpring`, RN `Animated.spring` |

One implementation, `applyEase` in `src/core/easing.ts`, evaluates every form.
Its functions carry the `'worklet'` directive, so the native runtime runs the
same code on the UI thread, and `toGsapEase` hands GSAP that function for
anything that is not a GSAP name. The three runtimes cannot draw different
curves.

A spring on a timeline is solved from rest (the closed-form damped oscillator)
and normalised over the track, so give the track the spring's rest time:

```ts
import { defineMotion, spring, springDurationMs } from 'kinetrell/core';

const pop = spring({ stiffness: 260, damping: 18 });
export const scaleIn = defineMotion({
  id: 'scale-in',
  initial: { card: { scale: 0.94 } },
  tracks: [{ target: 'card', to: { scale: 1 }, durationMs: springDurationMs(pop), ease: pop }],
});
```

`springDurationMs` is the time after which the spring stays within
`SPRING_REST_DISPLACEMENT` (0.1 %) of its target. `spring()` and
`compileMotion` store it on the ease as `settleMs`, so nothing re-solves the
spring per frame.

## Repeating motions

```ts
defineMotion({ id: 'pulse', repeat: 'infinite', yoyo: false, initial, tracks });
```

`repeat` is a count or `'infinite'`; `yoyo` plays every second run backwards
(CSS `animation-direction: alternate`). `CompiledMotion.durationMs` stays one
run; `cyclePlayhead(compiled, elapsedMs)` gives the playhead within a run.

- Native: a repeating motion runs on a clock (elapsed time across its runs,
  or across one there-and-back cycle when infinite), advanced with
  `withTiming`/`withRepeat` on the UI thread; the playhead is read off it with
  `cyclePlayhead`. `pause()` holds it and `resume()` carries on in the same run
  and direction. `delayMs` waits before the first run only (CSS
  `animation-delay`).
- Web: `createGsapTimeline` sets the timeline's `repeat`, `yoyo` and `delay`
  (GSAP waits the delay when a paused timeline is played);
  `GsapMotionProvider` takes `delayMs`.
- Reduced motion (`'finish'`): a finite repeat rests where its last run ends
  (on web through `totalProgress(1)`); an infinite one rests at the end of a
  run.
- Kinetrell applies the reduced-motion policy itself, so every Reanimated
  animation it starts passes `reduceMotion: ReduceMotion.Never`; otherwise
  Reanimated's default (`System`) would also skip motions whose policy is
  `'never'`.

Keyframes (`keyframesToTracks`) take a per-segment ease, as CSS applies its
timing function between each pair of keyframes, so a CSS `@keyframes` loop
moves over one for one.

## The playhead is linear

`useMotion` now advances its playhead with `Easing.linear`. Before, it used
`withTiming`'s default, `Easing.inOut(Easing.quad)`, which bent the time of
every native motion on top of its tracks' own eases. Native timing now matches
the GSAP timeline sample for sample.

## Transitions

```ts
import { defineTransition } from 'kinetrell/core';
export const thumb = defineTransition({ id: 'thumb', durationMs: 180, ease: cubicBezier(0, 0, 0.58, 1) });
```

A transition moves a target to each new state from where it is now, like a CSS
`transition` or Legend Motion's `animate`.

| Runtime | API |
| --- | --- |
| native | `useMotionTransition(transition, state, { reducedMotion, onComplete })` returns an animated style; `MotionTransitionView` wraps it; `useMotionTransitionValue(transition, target)` returns a shared value for Skia, with `target` a number or a worklet read on the UI thread |
| web | `gsapTransitionTo(element, state, compileTransition(transition), { immediate, onComplete })` |

`onComplete` fires when the view is at rest in its state: once after mount,
then whenever a change finishes moving (an interrupted change does not fire).

On native a spring ease runs as Reanimated spring physics, so retargeting
mid-flight keeps its velocity. On web it runs for its rest time with the
spring curve as its ease.

## Other native additions

- `useMotionValue(motion, target, property, map?)`: one property as a shared
  value, shaped by a worklet `map` (a Skia transform, an opacity).
- `useScrollRetract(motion, { distance, settleDurationMs, settleEase })`: a
  hide-on-scroll scroll handler that moves a motion's playhead by the scroll
  delta and settles it to either end, with the maths in `retractProgress` and
  `retractSettleTarget`.
- `createMotionComponent(component)` lets a third-party host (a keyboard-aware
  scroll view) carry Kinetrell's styles and scroll handlers.
- `useSystemReducedMotion()`: the OS setting as the runtime reads it.
- `valuesToAnimatedStyle` maps `xPercent`/`yPercent` to percentage translates
  and `skewX`/`skewY` to degrees, the names GSAP uses.
- Tracks land exactly on their target value at the end.
