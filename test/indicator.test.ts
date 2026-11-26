import { describe, expect, it } from 'vitest';
import { ema, kasicaLast, kasicaSeries, sma } from '../src/tools/indicator.js';

describe('Pine-style primitives', () => {
  it('sma is null until the window is full', () => {
    expect(sma([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
    expect(sma([null, 2, 3], 2)).toEqual([null, null, 2.5]);
  });

  it('ema = ta.ema: SMA seed, then alpha = 2/(len+1)', () => {
    // len 3 → alpha 0.5; seed at index 2 = (1+2+3)/3 = 2; then 0.5·4+0.5·2 = 3; 0.5·5+0.5·3 = 4
    expect(ema([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  });
});

describe('Kasica indicator — hand-computed fixture (fast=2, slow=3, signal=2)', () => {
  // close = [10, 11, 12, 11, 10, 9]
  // fast EMA2 (α=2/3): –, 10.5, 11.5, 11.16667, 10.38889, 9.46296
  // slow EMA3 (α=1/2): –, –, 11, 11, 10.5, 9.75
  // macd:              –, –, 0.5, 0.16667, −0.11111, −0.28704
  // SMA2(macd):        –, –, –, 0.33333, 0.02778, −0.19907
  // sig1:              –, –, –, 11.5, 10.41667, 9.26389  → falling → red, 3 valid bars
  const close = [10, 11, 12, 11, 10, 9];
  const L = { fast: 2, slow: 3, signal: 2 };

  it('series match the hand computation', () => {
    const s = kasicaSeries(close, L);
    const r = (xs: (number | null)[]) => xs.map((x) => (x === null ? null : Math.round(x * 1e5) / 1e5));
    expect(r(s.fast)).toEqual([null, 10.5, 11.5, 11.16667, 10.38889, 9.46296]);
    expect(r(s.slow)).toEqual([null, null, 11, 11, 10.5, 9.75]);
    expect(r(s.macd)).toEqual([null, null, 0.5, 0.16667, -0.11111, -0.28704]);
    expect(r(s.sig1)).toEqual([null, null, null, 11.5, 10.41667, 9.26389]);
  });

  it('last-bar signal is red (sig1 falling) with 3 valid bars', () => {
    const k = kasicaLast(close, L)!;
    expect(k.signal).toBe('red');
    expect(k.validBars).toBe(3);
    expect(k.sig1).toBeCloseTo(9.26389, 4);
    expect(k.sig1Prev).toBeCloseTo(10.41667, 4);
  });

  it('turns green when sig1 rises (and on a tie, like Pine: red only if sig1[1] > sig1)', () => {
    expect(kasicaLast([10, 11, 12, 11, 10, 14], L)!.signal).toBe('green');
    expect(kasicaLast([5, 5, 5, 5, 5, 5], L)!.signal).toBe('green');
  });
});

describe('Kasica indicator — real lengths 55/76 on 100 bars', () => {
  // For a linear ramp close[i] = i, an SMA-seeded EMA has exactly the steady-state lag (len−1)/2:
  // fast = i − 27, slow = i − 37.5, macd = 10.5, sig1 = i − 16.5 (rising → green).
  const ramp = Array.from({ length: 100 }, (_, i) => i);

  it('matches the closed form and reports 24 valid bars', () => {
    const k = kasicaLast(ramp)!;
    expect(k.fast).toBeCloseTo(99 - 27, 9);
    expect(k.slow).toBeCloseTo(99 - 37.5, 9);
    expect(k.macd).toBeCloseTo(10.5, 9);
    expect(k.sig1).toBeCloseTo(99 - 16.5, 9);
    expect(k.signal).toBe('green');
    expect(k.validBars).toBe(24); // EMA76 valid from bar 76 (index 75), sig1 from index 76 → 24 bars
  });

  it('first valid sig1 is at index 76; null before', () => {
    const s = kasicaSeries(ramp);
    expect(s.slow[74]).toBeNull();
    expect(s.slow[75]).toBeCloseTo(75 - 37.5, 9);
    expect(s.sig1[75]).toBeNull();
    expect(s.sig1[76]).toBeCloseTo(76 - 16.5, 9);
  });

  it('falling ramp is red; too short a series gives null', () => {
    expect(kasicaLast(ramp.map((x) => 200 - x))!.signal).toBe('red');
    expect(kasicaLast(ramp.slice(0, 76))).toBeNull();
  });
});
