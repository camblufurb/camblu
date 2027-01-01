import { describe, expect, it } from 'vitest';
import {
  extractRomanEdition,
  extractSpineColorsFromPixels,
  fromRoman,
  getFallbackSpinePalette,
  isValidSpinePalette,
  normalizeEditionRoman,
  resolveAnaisDisplayMeta,
  toRoman,
} from '../anaisSpine';
import { getContrastRatio } from '../colorHarmony';

function makeSolidImage(
  width: number,
  height: number,
  colorAt: (x: number, y: number) => [number, number, number, number],
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = colorAt(x, y);
      const idx = (y * width + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = a;
    }
  }
  return buf;
}

describe('anaisSpine helpers', () => {
  it('converts between arabic numbers and valid roman numerals', () => {
    expect(toRoman(21)).toBe('XXI');
    expect(toRoman(22)).toBe('XXII');
    expect(toRoman(23)).toBe('XXIII');
    expect(toRoman(0)).toBe('');
    expect(fromRoman('XXI')).toBe(21);
    expect(fromRoman('xxiii')).toBe(23);
    expect(fromRoman('INVALID')).toBeNull();
  });

  it('extracts roman edition from title or derives from year', () => {
    expect(
      extractRomanEdition('Anais da XXIII Semana Científica de Medicina (SECIMED 2026)', 2026),
    ).toBe('XXIII');
    expect(extractRomanEdition('XXI SECIMED', 2024)).toBe('XXI');
    expect(extractRomanEdition('Edição Especial de Medicina', 2025)).toBe('XXII');
  });

  it('resolves display meta with explicit overrides and automatic fallbacks', () => {
    const derived = resolveAnaisDisplayMeta({
      editionTitle: 'Anais da XXIII Semana Científica de Medicina (SECIMED 2026)',
      year: 2026,
    });
    expect(derived.editionRoman).toBe('XXIII');
    expect(derived.spineTitle).toBe('XXIII SECIMED');
    expect(derived.volumeLabel).toBe('Vol. 23');
    expect(derived.spineVolumeLabel).toBe('VOL. 23');
    expect(derived.yearLabel).toBe('2026');

    const overridden = resolveAnaisDisplayMeta({
      editionTitle: 'Edição Comemorativa',
      year: 2024,
      editionRoman: 'xxi',
      volume: 'Vol. 19',
    });
    expect(overridden.editionRoman).toBe('XXI');
    expect(overridden.spineTitle).toBe('XXI SECIMED');
    expect(overridden.volumeLabel).toBe('Vol. 19');
    expect(overridden.spineVolumeLabel).toBe('VOL. 19');

    const numericOverride = resolveAnaisDisplayMeta({
      editionTitle: 'Edição Comemorativa',
      year: 2024,
      editionRoman: '21',
    });
    expect(normalizeEditionRoman('21')).toBe('XXI');
    expect(numericOverride.editionRoman).toBe('XXI');
    expect(numericOverride.spineTitle).toBe('XXI SECIMED');
    expect(numericOverride.volumeLabel).toBe('Vol. 21');
  });

  it('returns distinct deterministic fallback palettes across years', () => {
    const p2026 = getFallbackSpinePalette(2026, 'anais-2026');
    const p2025 = getFallbackSpinePalette(2025, 'anais-2025');
    expect(isValidSpinePalette(p2026)).toBe(true);
    expect(isValidSpinePalette(p2025)).toBe(true);
    expect(p2026.background).not.toBe(p2025.background);
  });

  it('extracts vibrant dominant and accent colors while ignoring white margins', () => {
    const fallback = getFallbackSpinePalette(2026);
    const width = 40;
    const height = 40;
    const data = makeSolidImage(width, height, (x, y) => {
      // Margem branca ao redor
      if (x < 6 || x >= width - 6 || y < 6 || y >= height - 6) {
        return [252, 252, 252, 255];
      }
      // Bloco principal azul-petróleo e detalhe dourado
      if (y >= 26) {
        return [230, 185, 70, 255];
      }
      return [18, 72, 92, 255];
    });

    const palette = extractSpineColorsFromPixels(data, width, height, fallback);
    expect(isValidSpinePalette(palette)).toBe(true);
    expect(palette.background.toLowerCase()).not.toBe('#fcfcfc');
    expect(getContrastRatio(palette.background, palette.text)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(palette.background, palette.accent)).toBeGreaterThanOrEqual(2.2);
  });

  it('handles monochrome covers with accessible contrast', () => {
    const fallback = getFallbackSpinePalette(2025);
    const data = makeSolidImage(20, 20, () => [235, 235, 235, 255]);
    const palette = extractSpineColorsFromPixels(data, 20, 20, fallback);
    expect(isValidSpinePalette(palette)).toBe(true);
    expect(getContrastRatio(palette.background, palette.text)).toBeGreaterThanOrEqual(4.5);
  });
});
