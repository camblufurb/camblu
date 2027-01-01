import { describe, expect, it } from 'vitest';
import {
  ANAIS_COVER_ASPECT,
  clampCropOffset,
  computeCoverBaseScale,
  computeSourceCropRect,
} from '../anaisCoverCrop';

describe('anaisCoverCrop math', () => {
  it('uses exact ISO 216 A4 portrait aspect ratio', () => {
    expect(ANAIS_COVER_ASPECT).toBeCloseTo(210 / 297, 6);
  });

  it('computes cover base scale that always fills the A4 frame', () => {
    const cw = 210;
    const ch = 297;
    // Paisagem 1600×900 deve escalar pela altura
    const landscape = computeCoverBaseScale(1600, 900, cw, ch);
    expect(1600 * landscape).toBeGreaterThanOrEqual(cw);
    expect(900 * landscape).toBeCloseTo(ch, 4);

    // Retrato bem alto 800×2000 deve escalar pela largura
    const tall = computeCoverBaseScale(800, 2000, cw, ch);
    expect(800 * tall).toBeCloseTo(cw, 4);
    expect(2000 * tall).toBeGreaterThanOrEqual(ch);
  });

  it('clamps pan offsets so image edges never pull inside the frame', () => {
    const cw = 210;
    const ch = 297;
    const scale = computeCoverBaseScale(1200, 1200, cw, ch);
    const clamped = clampCropOffset(500, -500, 1200, 1200, scale, cw, ch);
    // Altura preenche exatamente (sem folga vertical)
    expect(clamped.y).toBeCloseTo(0, 4);
    // Largura excede 297 - 210 = 87px, permitindo deslocar ±43.5px
    expect(clamped.x).toBeCloseTo(43.5, 4);
  });

  it('maps crop viewport and zoom back to exact A4 source coordinates', () => {
    const rect = computeSourceCropRect(1600, 1200, 210, 297, 1, 0, 0);
    expect(rect.sh).toBeCloseTo(1200, 2);
    expect(rect.sw / rect.sh).toBeCloseTo(ANAIS_COVER_ASPECT, 4);
    expect(rect.sx).toBeGreaterThan(0);

    const zoomed = computeSourceCropRect(1600, 1200, 210, 297, 2, 0, 0);
    expect(zoomed.sw).toBeCloseTo(rect.sw / 2, 2);
    expect(zoomed.sh).toBeCloseTo(rect.sh / 2, 2);
    expect(zoomed.sw / zoomed.sh).toBeCloseTo(ANAIS_COVER_ASPECT, 4);
  });
});
