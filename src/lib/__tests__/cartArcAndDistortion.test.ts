import { describe, expect, it } from 'vitest';
import { computeArcKeyframes, resolveProductIsolatedImage } from '../../components/CartArcOverlay';
import { formatConfirmationTime } from '../../components/PaymentConfirmationDialog';
import { cutoutSolidBorderPixels, detectUniformBorderColor } from '../isolatedProductCutout';

describe('Arc-path add-to-cart & isolated PNG helpers', () => {
  it('computes parabolic arc keyframes rising above start and end points', () => {
    const start = { x: 120, y: 520 };
    const end = { x: 960, y: 36 };
    const frames = computeArcKeyframes(start, end, 800, 10);

    expect(frames).toHaveLength(11);
    expect(frames[0].offset).toBe(0);
    expect(frames[frames.length - 1].offset).toBe(1);
    expect(frames[frames.length - 1].opacity).toBe(0);
    expect(String(frames[0].transform)).toContain('translate3d(120.0px, 520.0px, 0)');
    expect(String(frames[frames.length - 1].transform)).toContain('translate3d(960.0px, 36.0px, 0)');
  });

  it('prefers isolatedImageUrl over studio_gradient and images[0]', () => {
    expect(
      resolveProductIsolatedImage({
        isolatedImageUrl: '/products/isolated/hoodie.png',
        imageBlocks: { studio_gradient: ['https://example.com/studio.png'] },
        images: ['https://example.com/photo.jpg'],
      }),
    ).toBe('/products/isolated/hoodie.png');

    expect(
      resolveProductIsolatedImage({
        imageBlocks: { studio_gradient: ['https://example.com/studio.png'] },
        images: ['https://example.com/photo.jpg'],
      }),
    ).toBe('https://example.com/studio.png');
  });

  it('detects solid white studio border and removes connected background pixels only', () => {
    const w = 5;
    const h = 5;
    const pixels = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      pixels[i * 4] = 255;
      pixels[i * 4 + 1] = 255;
      pixels[i * 4 + 2] = 255;
      pixels[i * 4 + 3] = 255;
    }
    // Centro escuro representando o produto
    const centerIdx = (2 * w + 2) * 4;
    pixels[centerIdx] = 15;
    pixels[centerIdx + 1] = 51;
    pixels[centerIdx + 2] = 37;

    const bg = detectUniformBorderColor(pixels, w, h);
    expect(bg).not.toBeNull();

    const cut = cutoutSolidBorderPixels(pixels, w, h, bg!);
    expect(cut[3]).toBe(0); // canto transparente
    expect(cut[centerIdx + 3]).toBe(255); // produto preservado
  });

  it('handles subtle studio gradient borders without eating into dark product core', () => {
    const w = 7;
    const h = 7;
    const pixels = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4;
        // Gradiente suave marfim -> areia nas bordas
        pixels[idx] = 248 - x * 3;
        pixels[idx + 1] = 244 - y * 3;
        pixels[idx + 2] = 232 - x * 2;
        pixels[idx + 3] = 255;
      }
    }
    // Produto escuro 3x3 no centro
    for (let y = 2; y <= 4; y += 1) {
      for (let x = 2; x <= 4; x += 1) {
        const idx = (y * w + x) * 4;
        pixels[idx] = 15;
        pixels[idx + 1] = 51;
        pixels[idx + 2] = 37;
      }
    }

    const bg = detectUniformBorderColor(pixels, w, h);
    expect(bg).not.toBeNull();
    const cut = cutoutSolidBorderPixels(pixels, w, h, bg!);
    expect(cut[3]).toBe(0);
    expect(cut[(3 * w + 3) * 4 + 3]).toBe(255);
  });

  it('formats confirmation timestamp as HH:MM in pt-BR', () => {
    const date = new Date(2027, 0, 1, 15, 7);
    expect(formatConfirmationTime(date)).toMatch(/15:07/);
  });
});
