import { describe, expect, it, vi } from 'vitest';
import {
  buildDynamicProductShotPlans,
  chooseHighContrastStudioGradient,
  pickRandomFurbReferences,
  requestNanoBananaProductImages,
  type FurbReferenceAsset,
} from '../productAiStudio';
import {
  GEMINI_IMAGE_MODEL,
  generateProductImagesWithNanoBanana,
} from '../../../functions/src/productImageGenerator';

describe('productAiStudio & gemini-nano-banana-3 generator', () => {
  const sampleRefs: FurbReferenceAsset[] = [
    { id: 'r1', path: 'admin/ai-ref/bloco-j.jpg', storagePath: 'admin/ai-ref/bloco-j.jpg', label: 'bloco j' },
    { id: 'r2', path: 'admin/ai-ref/biblioteca.jpg', storagePath: 'admin/ai-ref/biblioteca.jpg', label: 'biblioteca' },
    { id: 'r3', path: 'admin/ai-ref/campus-verde.jpg', storagePath: 'admin/ai-ref/campus-verde.jpg', label: 'campus verde' },
  ];

  it('draws unique random FURB campus references across shots when enough references exist', () => {
    const seq = [0.2, 0.7, 0.4];
    let i = 0;
    const picked = pickRandomFurbReferences(sampleRefs, 2, () => seq[i++ % seq.length]);
    expect(picked).toHaveLength(2);
    expect(picked[0]?.id).not.toBe(picked[1]?.id);
  });

  it('picks high-contrast studio gradients opposite to product brightness', () => {
    const forDark = chooseHighContrastStudioGradient(0.18, 'Moletom Verde Botânico', 'Moletom escuro', () => 0.1);
    expect(forDark.tone).toBe('light_bg');
    expect(forDark.description).toMatch(/tons claros/i);

    const forLight = chooseHighContrastStudioGradient(0.82, 'Camiseta Off-White', 'Malha branca', () => 0.1);
    expect(forLight.tone).toBe('dark_bg');
    expect(forLight.description).toMatch(/tons profundos/i);
  });

  it('builds dynamic randomized individual, group, and studio shot plans', () => {
    const plans = buildDynamicProductShotPlans({
      productName: 'Moletom MEDFURB',
      productDescription: 'Verde botânico com bordado dourado',
      productCategory: 'Vestuário',
      avgLuminance: 0.22,
      selectedShots: ['furb_individual', 'furb_group', 'studio_gradient'],
      customNotes: 'Destacar capuz',
      furbRefs: sampleRefs,
      rng: () => 0.5,
    });

    expect(plans).toHaveLength(3);
    expect(plans[0].shotType).toBe('furb_individual');
    expect(plans[0].referenceLabel).toBeTruthy();
    expect(plans[0].prompt).toContain('Destacar capuz');
    expect(plans[0].prompt).toMatch(/design do produto não pode ser alterado sob hipótese alguma/i);
    expect(plans[0].prompt).toMatch(/não adicione novos móveis/i);

    expect(plans[1].shotType).toBe('furb_group');
    expect(plans[1].prompt).toContain('Pessoa 1:');
    expect(plans[1].prompt).toContain('Pessoa 2:');
    expect(plans[1].prompt).toMatch(/sutil, orgânica e cotidiana/i);
    expect(plans[1].prompt).toMatch(/não adicione novos móveis/i);

    expect(plans[2].shotType).toBe('studio_gradient');
    expect(plans[2].referenceAsset).toBeUndefined();
    expect(plans[2].prompt).toMatch(/gradiente/i);
    expect(plans[2].prompt).toMatch(/design do produto não pode ser alterado sob hipótese alguma/i);

    const studio3 = buildDynamicProductShotPlans({
      productName: 'Garrafa Térmica',
      productDescription: 'Verde fosco 500ml',
      productCategory: 'Acessórios',
      avgLuminance: 0.2,
      selectedShots: ['studio_gradient', 'studio_gradient', 'studio_gradient'],
      furbRefs: sampleRefs,
      rng: () => 0.1,
    });
    expect(studio3).toHaveLength(3);
    expect(new Set(studio3.map((s) => s.prompt)).size).toBe(3);
  });

  it('calls gemini-nano-banana-3 with product and FURB reference inlineData and parses returned image', async () => {
    const requests: Array<{ url: string; body: string }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), body: String(init?.body || '') });
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'image/png',
                      data: 'AQIDBA==',
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const result = await generateProductImagesWithNanoBanana({
      productName: 'Moletom MEDFURB',
      productImages: [{ mimeType: 'image/jpeg', data: 'QUJD' }],
      shots: [
        {
          id: 's1',
          shotType: 'furb_individual',
          label: 'Individual na FURB',
          prompt: 'Foto editorial no campus FURB',
          aspectRatio: '1:1',
          referenceLabel: 'bloco j',
          referenceImage: { mimeType: 'image/jpeg', data: 'REVG' },
        },
        {
          id: 's2',
          shotType: 'studio_gradient',
          label: 'Estúdio',
          prompt: 'Produto isolado em gradiente claro',
          aspectRatio: '1:1',
        },
      ],
      apiKey: 'secret-key',
      fetchImpl: mockFetch,
    });

    expect(requests).toHaveLength(2);
    expect(requests[0].url).toContain(`${GEMINI_IMAGE_MODEL}:generateContent`);
    const firstParts = JSON.parse(requests[0].body).contents[0].parts as Array<{ text?: string }>;
    expect(firstParts).toHaveLength(3);
    expect(firstParts[2].text).toContain('Nome do produto: Moletom MEDFURB.');
    expect(firstParts[2].text).toContain('Foto editorial no campus FURB');
    const secondParts = JSON.parse(requests[1].body).contents[0].parts as Array<{ text?: string }>;
    expect(secondParts).toHaveLength(2);
    expect(secondParts[1].text).toContain('Nome do produto: Moletom MEDFURB.');
    expect(result.model).toBe('gemini-nano-banana-3');
    expect(result.images[0].dataUrl).toBe('data:image/png;base64,AQIDBA==');
    expect(result.images[0].referenceLabel).toBe('bloco j');
    expect(result.images[0].promptUsed).toContain('Nome do produto: Moletom MEDFURB.');
  });

  it('forwards Storage referenceStoragePath instead of uploading campus images from client', async () => {
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ model: 'gemini-nano-banana-3', images: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchSpy as unknown as typeof fetch);

    const plans = buildDynamicProductShotPlans({
      productName: 'Jaleco CAMBLU',
      productDescription: 'Branco',
      productCategory: 'Vestuário',
      avgLuminance: 0.85,
      selectedShots: ['furb_individual'],
      furbRefs: sampleRefs,
      rng: () => 0,
    });

    await requestNanoBananaProductImages({
      productName: 'Jaleco CAMBLU',
      productImages: [{ mimeType: 'image/jpeg', data: 'QUJD' }],
      plans,
    });

    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body || '{}')) as {
      productName?: string;
      shots: Array<{ referenceStoragePath?: string; referenceImage?: unknown }>;
    };
    expect(sentBody.productName).toBe('Jaleco CAMBLU');
    expect(sentBody.shots[0].referenceStoragePath).toMatch(/^admin\/ai-ref\//);
    expect(sentBody.shots[0].referenceImage).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
