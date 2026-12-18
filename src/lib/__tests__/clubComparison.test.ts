import { describe, expect, it, vi } from 'vitest';
import { buildDefaultClubConfig } from '../clubPricing';
import { buildDeterministicComparisonRows } from '../clubComparison';
import { verifyClubComparisonWithGemini } from '../../../functions/src/clubComparisonVerifier';

describe('clubComparison (herança determinística + verificação IA)', () => {
  it('gera linhas determinísticas a partir de benefitsConfig e perks com Próximos', () => {
    const config = buildDefaultClubConfig();
    config.plans.comum.benefitsConfig = {
      shopDiscountPercent: 15,
      regularEventDiscountPercent: 20,
      secimedDiscountPercent: 0,
    };
    config.plans.comum.perks = [
      { text: 'Carteirinha Digital', icon: 'badge', isNewAtTier: true, cascadeToHigherTiers: true },
    ];
    config.plans.raro.perks = [
      { text: 'Parceria Spaiq', icon: 'auto_stories', isNewAtTier: true, cascadeToHigherTiers: true },
    ];
    config.plans.epico.perks = [
      { text: '1 item grátis', icon: 'restaurant', isNewAtTier: true },
    ];
    config.plans.lendario.perks = [
      { text: 'Prioridade VIP', icon: 'workspace_premium', isNewAtTier: true },
    ];

    const rows = buildDeterministicComparisonRows(config.plans);

    expect(rows[0]).toEqual({
      feature: 'Desconto automático na Lojinha Oficial',
      comum: '15% off',
      raro: '10% off',
      epico: '10% off',
      lendario: '10% off',
    });
    expect(rows[1]).toEqual({
      feature: 'Eventos CAMBLU (com ou sem Coffee)',
      comum: '20% off',
      raro: '100% Grátis',
      epico: '100% Grátis',
      lendario: '100% Grátis',
    });
    expect(rows[2]).toEqual({
      feature: 'Inscrição na SECIMED',
      comum: false,
      raro: '10% off',
      epico: '100% Grátis',
      lendario: '100% Grátis',
    });

    const carteirinha = rows.find((r) => r.feature === 'Carteirinha Digital');
    expect(carteirinha).toEqual({
      feature: 'Carteirinha Digital',
      comum: true,
      raro: true,
      epico: true,
      lendario: true,
    });

    const spaiq = rows.find((r) => r.feature === 'Parceria Spaiq');
    expect(spaiq).toEqual({
      feature: 'Parceria Spaiq',
      comum: false,
      raro: true,
      epico: true,
      lendario: true,
    });
  });

  it('consolida linhas semanticamente equivalentes via verifyClubComparisonWithGemini com fallback seguro', async () => {
    const config = buildDefaultClubConfig();
    const deterministicRows = buildDeterministicComparisonRows(config.plans);

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    summary: 'Descontos e benefícios equivalentes consolidados.',
                    rows: [
                      {
                        feature: 'Desconto automático na Lojinha Oficial',
                        comum: '10% off',
                        raro: '10% off',
                        epico: '10% off',
                        lendario: '10% off',
                      },
                      {
                        feature: 'Eventos CAMBLU (com ou sem Coffee)',
                        comum: '10% off',
                        raro: '100% Grátis',
                        epico: '100% Grátis',
                        lendario: '100% Grátis',
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    });

    vi.stubGlobal('fetch', fetchMock);
    try {
      const result = await verifyClubComparisonWithGemini({
        plans: config.plans,
        deterministicRows,
        apiKey: 'test-key',
      });
      expect(result.verifiedByAi).toBe(true);
      expect(result.rows).toHaveLength(2);
      expect(result.summary).toContain('consolidados');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
