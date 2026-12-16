import { describe, expect, it } from 'vitest';
import {
  buildSafeInstagramUrl,
  isSafeCheckoutRedirectUrl,
  safeExternalUrl,
} from '../validators';
import { M3_SHAPES, scaleSvgPathToUnitBox } from '../m3Shapes';
import { registerM3LoadingIndicator, springEase, STATIC_REDUCED_MOTION_PATH } from '../m3LoadingIndicator';
import { resolveSafeM3Shape } from '../../components/ExpressiveShapeFrame';
import { validateBulkGestaoExtractionWithAi } from '../../../functions/src/gestaoBulkValidator';

describe('URL & redirect security guards', () => {
  it('blocks javascript: and data: URLs in safeExternalUrl and buildSafeInstagramUrl', () => {
    expect(safeExternalUrl('javascript:alert(1)')).toBe('#');
    expect(safeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe('#');
    expect(buildSafeInstagramUrl('javascript:alert(1)')).toBe('#');
    expect(buildSafeInstagramUrl('data:text/html,evil')).toBe('#');
    expect(buildSafeInstagramUrl('http://instagram.com/camblufurb')).toBe('http://instagram.com/camblufurb');
    expect(buildSafeInstagramUrl('@camblu.furb/../../evil')).toBe('https://www.instagram.com/camblu.furb.evil/');
    expect(buildSafeInstagramUrl('@camblufurb')).toBe('https://www.instagram.com/camblufurb/');
  });

  it('validates Stripe checkout redirect URLs strictly over HTTPS', () => {
    expect(isSafeCheckoutRedirectUrl('https://checkout.stripe.com/c/pay/cs_live_123')).toBe(true);
    expect(isSafeCheckoutRedirectUrl('http://checkout.stripe.com/c/pay/cs_live_123')).toBe(false);
    expect(isSafeCheckoutRedirectUrl('https://evil.com/checkout.stripe.com')).toBe(false);
    expect(isSafeCheckoutRedirectUrl('javascript:alert(1)')).toBe(false);
  });
});

describe('M3 Expressive shapes & loading indicator runtime safety', () => {
  it('safely imports and no-ops registerM3LoadingIndicator in Node environment without HTMLElement', () => {
    expect(() => registerM3LoadingIndicator()).not.toThrow();
    expect(STATIC_REDUCED_MOTION_PATH.startsWith('M')).toBe(true);
    expect(springEase(0)).toBe(0);
    expect(springEase(1)).toBe(1);
    expect(springEase(0.45)).toBeGreaterThan(1); // damped spring overshoot
  });

  it('normalizes unknown or legacy Firestore shape variants to circle and pre-scales all 35 AOSP paths', () => {
    expect(resolveSafeM3Shape('cookie-9')).toBe('cookie-9');
    expect(resolveSafeM3Shape('unknown-legacy-shape')).toBe('circle');
    expect(resolveSafeM3Shape(undefined)).toBe('circle');

    for (const def of Object.values(M3_SHAPES)) {
      const unitPath = scaleSvgPathToUnitBox(def.path);
      expect(unitPath.startsWith('M')).toBe(true);
      expect(unitPath.endsWith('Z')).toBe(true);
    }
  });
});

describe('Bulk management AI validator index alignment', () => {
  it('preserves matchedMemberId alignment even when AI output contains empty placeholder entries', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      entries: [
                        { name: '', cpf: '', email: '', matchedMemberId: 'm-president' },
                        {
                          name: 'Ana Beatriz Silva',
                          cpf: '52998224725',
                          email: 'ana.silva@furb.br',
                          matchedMemberId: 'm-treasurer',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const res = await validateBulkGestaoExtractionWithAi({
      rawText: 'Ana Beatriz Silva, 52998224725, ana.silva@furb.br',
      draftEntries: [],
      existingMembers: [
        { id: 'm-president', name: 'Carlos Eduardo', cargo: 'Presidente' },
        { id: 'm-treasurer', name: 'Ana B. S.', cargo: 'Tesoureira' },
      ],
      auth: { mode: 'api-key', apiKey: 'test-key' },
      fetchImpl: fakeFetch,
    });

    expect(res.usedAi).toBe(true);
    expect(res.entries).toHaveLength(1);
    expect(res.entries[0].matchedMemberId).toBe('m-treasurer');
    expect(res.entries[0].action).toBe('update');
  });
});
