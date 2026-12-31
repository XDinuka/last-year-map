import { describe, expect, it } from 'vitest';
import { cutMusic, matchingLength } from '../src/engine/music';

describe('music', () => {
  const ramp = Float32Array.from({ length: 1000 }, (_, i) => i + 1);
  it('starts where asked, repeats short clips and fades out', () => {
    const { data } = cutMusic([ramp], 100, 4, 20), n = 2000;
    expect(data).toHaveLength(n * 2);
    expect(data[100]).toBe(501);
    expect(data[600 + 100]).toBe(501);
    expect(data.slice(0, n)).toEqual(data.slice(n));
    expect(data[n - 1]).toBeLessThan(20);
  });
  it('suggests the length of the rest of the song', () => {
    expect(matchingLength(42.37, 0)).toBe(42.3);
    expect(matchingLength(200, 0)).toBeNull();
    expect(matchingLength(200, 40)).toBe(160);
    expect(matchingLength(20, 10)).toBeNull();
  });
});
