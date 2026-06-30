import { describe, expect, it } from 'vitest';
import { computeScaledDimensions } from './photo';

describe('computeScaledDimensions', () => {
  it('never upscales an image already within bounds', () => {
    expect(computeScaledDimensions(800, 600, 1280)).toEqual({ width: 800, height: 600 });
  });

  it('scales the longest edge down to the max, preserving aspect ratio', () => {
    expect(computeScaledDimensions(2560, 1440, 1280)).toEqual({ width: 1280, height: 720 });
    expect(computeScaledDimensions(1000, 4000, 1000)).toEqual({ width: 250, height: 1000 });
  });

  it('handles a zero-sized image without dividing by zero', () => {
    expect(computeScaledDimensions(0, 0, 1280)).toEqual({ width: 0, height: 0 });
  });
});
