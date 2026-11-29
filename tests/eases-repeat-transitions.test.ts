import { describe, expect, it } from 'vitest';
import {
  applyEase,
  compileMotion,
  compileTransition,
  cubicBezier,
  cyclePlayhead,
  defineMotion,
  defineTransition,
  evaluateMotion,
  keyframesToTracks,
  solveCubicBezier,
  spring,
  springDurationMs,
  springPosition,
  SPRING_REST_DISPLACEMENT,
  steps,
} from '../src/core/index.js';
import { retractProgress, retractSettleTarget } from '../src/native/scroll-math.js';
import { createGsapTimeline, settleReducedMotion, toGsapEase } from '../src/web/gsap.js';

describe('cubic-bezier eases', () => {
  it('matches the CSS `ease` curve at its midpoint', () => {
    // cubic-bezier(0.25, 0.1, 0.25, 1) at x = 0.5, the value browsers draw.
    expect(applyEase(cubicBezier(0.25, 0.1, 0.25, 1), 0.5)).toBeCloseTo(0.8024034, 5);
  });

  it('pins the ends and is monotonic for a monotonic curve', () => {
    const ease = cubicBezier(0.23, 1, 0.32, 1);
    expect(applyEase(ease, 0)).toBe(0);
    expect(applyEase(ease, 1)).toBe(1);
    let previous = 0;
    for (let x = 0.01; x < 1; x += 0.01) {
      const y = applyEase(ease, x);
      expect(y).toBeGreaterThanOrEqual(previous);
      previous = y;
    }
  });

  it("equals React Native's Easing.out(Easing.ease) as cubic-bezier(0, 0, 0.58, 1)", () => {
    // RN Easing.ease is bezier(0.42, 0, 1, 1); out(f)(t) = 1 - f(1 - t).
    for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      const rnOut = 1 - solveCubicBezier(1 - t, 0.42, 0, 1, 1);
      expect(applyEase(cubicBezier(0, 0, 0.58, 1), t)).toBeCloseTo(rnOut, 6);
    }
  });

  it("runs inOut as React Native's Easing.inOut composes a curve", () => {
    const inOut = cubicBezier(0.42, 0, 1, 1, { inOut: true });
    expect(applyEase(inOut, 0.5)).toBeCloseTo(0.5, 9);
    for (const t of [0.1, 0.3, 0.45]) {
      expect(applyEase(inOut, t)).toBeCloseTo(solveCubicBezier(t * 2, 0.42, 0, 1, 1) / 2, 9);
      expect(applyEase(inOut, 1 - t)).toBeCloseTo(1 - applyEase(inOut, t), 9);
    }
  });

  it('rejects x control points outside [0, 1]', () => {
    expect(() => cubicBezier(1.2, 0, 0.5, 1)).toThrow(RangeError);
  });
});

describe('steps eases', () => {
  it('jumps at the end of each step by default (CSS jump-end)', () => {
    const ease = steps(4);
    expect(applyEase(ease, 0)).toBe(0);
    expect(applyEase(ease, 0.3)).toBe(0.25);
    expect(applyEase(ease, 0.99)).toBe(0.75);
    expect(applyEase(ease, 1)).toBe(1);
  });

  it('jumps at the start of each step with position start (CSS jump-start)', () => {
    const ease = steps(4, 'start');
    expect(applyEase(ease, 0)).toBe(0.25);
    expect(applyEase(ease, 0.3)).toBe(0.5);
    expect(applyEase(ease, 1)).toBe(1);
  });

  it('holds each keyframe segment when used per segment, like CSS steps(1)', () => {
    const tracks = keyframesToTracks(
      'layer',
      [
        { offset: 0, value: { x: -2 } },
        { offset: 0.5, value: { x: 3 } },
        { offset: 1, value: { x: -2 } },
      ],
      { durationMs: 1000, ease: steps(1) },
    );
    const motion = compileMotion(defineMotion({ id: 'hold', initial: { layer: { x: -2 } }, tracks }));
    expect(evaluateMotion(motion, 250).layer.x).toBe(-2);
    expect(evaluateMotion(motion, 499).layer.x).toBe(-2);
    expect(evaluateMotion(motion, 500).layer.x).toBe(3);
    expect(evaluateMotion(motion, 999).layer.x).toBe(3);
  });
});

describe('spring eases', () => {
  const bouncy = { type: 'spring' as const, stiffness: 400, damping: 10, mass: 1 };
  const firm = { type: 'spring' as const, stiffness: 260, damping: 18, mass: 1 };

  it('starts at rest and settles on its target', () => {
    expect(springPosition(firm, 0)).toBe(0);
    const settle = springDurationMs(firm);
    expect(Math.abs(1 - springPosition(firm, settle / 1000))).toBeLessThan(SPRING_REST_DISPLACEMENT);
    expect(Math.abs(1 - springPosition(firm, (settle - 2) / 1000))).toBeGreaterThanOrEqual(SPRING_REST_DISPLACEMENT);
  });

  it('finds the same rest time as a full scan of the first ten seconds', () => {
    const springs = [bouncy, firm, { type: 'spring' as const, stiffness: 140, damping: 32, mass: 1.1 }, { type: 'spring' as const, stiffness: 100, damping: 40 }];
    for (const s of springs) {
      let last = 0;
      for (let ms = 1; ms <= 10_000; ms += 1) {
        if (Math.abs(1 - springPosition(s, ms / 1000)) >= SPRING_REST_DISPLACEMENT) last = ms;
      }
      expect(springDurationMs(s)).toBe(last + 1);
    }
  });

  it('overshoots when underdamped and not when overdamped', () => {
    const peak = Math.max(...Array.from({ length: 400 }, (_, ms) => springPosition(bouncy, ms / 1000)));
    expect(peak).toBeGreaterThan(1.3);
    const over = { type: 'spring' as const, stiffness: 100, damping: 40 };
    const overPeak = Math.max(...Array.from({ length: 2000 }, (_, ms) => springPosition(over, ms / 1000)));
    expect(overPeak).toBeLessThanOrEqual(1);
  });

  it('solves the critically damped case', () => {
    const critical = { type: 'spring' as const, stiffness: 100, damping: 20 };
    expect(springPosition(critical, 0.1)).toBeCloseTo(1 - Math.exp(-1) * 2, 9);
  });

  it('carries its rest time so timelines do not re-solve it', () => {
    const ease = spring(firm);
    expect(ease.settleMs).toBe(springDurationMs(firm));
    expect(applyEase(ease, 1)).toBe(1);
    expect(applyEase(ease, 0.5)).toBeCloseTo(springPosition(firm, (ease.settleMs! * 0.5) / 1000), 12);
  });

  it('is filled in by compileMotion when written as a literal', () => {
    const compiled = compileMotion(
      defineMotion({
        id: 'pop',
        initial: { card: { scale: 0.94 } },
        tracks: [{ target: 'card', to: { scale: 1 }, durationMs: springDurationMs(firm), ease: firm }],
      }),
    );
    const ease = compiled.tracks[0]!.ease;
    expect(typeof ease === 'object' && ease.type === 'spring' ? ease.settleMs : null).toBe(springDurationMs(firm));
  });

  it('rejects a spring with no stiffness', () => {
    expect(() => spring({ stiffness: 0, damping: 10 })).toThrow(RangeError);
  });
});

describe('repeating motions', () => {
  const pulse = defineMotion({
    id: 'pulse',
    repeat: 'infinite',
    initial: { dot: { opacity: 0.35 } },
    tracks: [{ target: 'dot', to: { opacity: 1 }, durationMs: 400 }],
  });

  it('keeps one run as the duration and records the repeat', () => {
    const compiled = compileMotion(pulse);
    expect(compiled.durationMs).toBe(400);
    expect(compiled.repeat).toBe('infinite');
    expect(compiled.yoyo).toBe(false);
  });

  it('wraps the playhead every run, and folds it back on yoyo runs', () => {
    const loop = compileMotion(pulse);
    expect(cyclePlayhead(loop, 100)).toBe(100);
    expect(cyclePlayhead(loop, 500)).toBe(100);
    const alternate = compileMotion({ ...pulse, yoyo: true });
    expect(cyclePlayhead(alternate, 500)).toBe(300);
    expect(cyclePlayhead(alternate, 900)).toBe(100);
  });

  it('rests on the end its last run finished on', () => {
    const twice = compileMotion({ ...pulse, repeat: 1, yoyo: true });
    expect(cyclePlayhead(twice, 5000)).toBe(0);
    const once = compileMotion({ ...pulse, repeat: 0 });
    expect(cyclePlayhead(once, 5000)).toBe(400);
  });

  it('rejects malformed repeats', () => {
    expect(() => compileMotion({ ...pulse, repeat: -1 })).toThrow(RangeError);
    expect(() => compileMotion({ ...pulse, repeat: 1.5 })).toThrow(RangeError);
    expect(() =>
      compileMotion({ id: 'empty', repeat: 'infinite', initial: { a: { x: 0 } }, tracks: [] }),
    ).toThrow(RangeError);
  });
});

describe('transitions', () => {
  it('compiles with defaults and validates', () => {
    const compiled = compileTransition(defineTransition({ id: 'thumb', durationMs: 180 }));
    expect(compiled).toEqual({ id: 'thumb', durationMs: 180, ease: 'linear', delayMs: 0 });
    expect(() => compileTransition({ id: 'bad', durationMs: -1 })).toThrow(RangeError);
    expect(() => compileTransition({ id: ' ', durationMs: 1 })).toThrow();
  });

  it('fills a spring ease rest time', () => {
    const compiled = compileTransition({ id: 'press', durationMs: 0, ease: { type: 'spring', stiffness: 500, damping: 22 } });
    const ease = compiled.ease;
    expect(typeof ease === 'object' && ease.type === 'spring' ? ease.settleMs : 0).toBeGreaterThan(0);
  });
});

describe('scroll retract maths', () => {
  it('follows the delta and clamps', () => {
    expect(retractProgress(0, 30, 60)).toBe(0.5);
    expect(retractProgress(0.5, -15, 60)).toBe(0.25);
    expect(retractProgress(0.9, 60, 60)).toBe(1);
    expect(retractProgress(0.1, -60, 60)).toBe(0);
    expect(retractProgress(0.5, 10, 0)).toBe(0);
  });

  it('settles to either end, and always shown near the top', () => {
    expect(retractSettleTarget(0.6, 400, 8)).toBe(1);
    expect(retractSettleTarget(0.4, 400, 8)).toBe(0);
    expect(retractSettleTarget(0.9, 4, 8)).toBe(0);
  });
});

describe('GSAP eases', () => {
  it("keeps GSAP's own names for named eases", () => {
    expect(toGsapEase('cubic.out')).toBe('power2.out');
    expect(toGsapEase('linear')).toBe('none');
  });

  it('draws curves, steps and springs with the core easing', () => {
    for (const ease of [cubicBezier(0, 0, 0.58, 1), steps(3, 'start'), spring({ stiffness: 260, damping: 18 })]) {
      const gsapEase = toGsapEase(ease);
      expect(typeof gsapEase).toBe('function');
      for (const t of [0, 0.2, 0.5, 0.8, 1]) {
        expect((gsapEase as (p: number) => number)(t)).toBe(applyEase(ease, t));
      }
    }
  });
});

describe('track endpoints', () => {
  it('lands exactly on the target value', () => {
    const motion = compileMotion(
      defineMotion({
        id: 'slosh',
        initial: { water: { scaleY: 0.85 } },
        tracks: [{ target: 'water', to: { scaleY: 0.3 }, durationMs: 100 }],
      }),
    );
    expect(evaluateMotion(motion, 100).water.scaleY).toBe(0.3);
  });
});

describe('GSAP timelines', () => {
  it('apply the initial state when built, before any delay has passed', () => {
    const box = { y: 0 };
    const motion = compileMotion(
      defineMotion({
        id: 'slide-up',
        initial: { box: { y: 24 } },
        tracks: [{ target: 'box', to: { y: 0 }, durationMs: 300 }],
      }),
    );
    const timeline = createGsapTimeline(motion, { box }, { paused: true, delayMs: 160 });
    expect(box.y).toBe(24);
    expect(timeline.delay()).toBeCloseTo(0.16, 9);
    timeline.kill();
  });

  it('repeat and yoyo the whole timeline', () => {
    const box = { opacity: 0 };
    const motion = compileMotion(
      defineMotion({
        id: 'glow',
        repeat: 'infinite',
        yoyo: true,
        initial: { box: { opacity: 0.35 } },
        tracks: [{ target: 'box', to: { opacity: 1 }, durationMs: 1600 }],
      }),
    );
    const timeline = createGsapTimeline(motion, { box }, { paused: true });
    expect(timeline.repeat()).toBe(-1);
    expect(timeline.yoyo()).toBe(true);
    timeline.kill();
  });

  it('settle a finite repeat where its last run ends, as native does', () => {
    const box = { x: 0 };
    const motion = compileMotion(
      defineMotion({
        id: 'there-and-back',
        repeat: 1,
        yoyo: true,
        initial: { box: { x: 0 } },
        tracks: [{ target: 'box', to: { x: 100 }, durationMs: 200 }],
      }),
    );
    const timeline = createGsapTimeline(motion, { box }, { paused: true });
    settleReducedMotion(timeline, 'finish');
    expect(box.x).toBe(0);
    expect(cyclePlayhead(motion, 400)).toBe(0);
    timeline.kill();
  });
});
