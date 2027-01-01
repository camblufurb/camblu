import { describe, expect, it } from 'vitest';
import {
  buildPortalSearchEntries,
  filterPortalSearchEntries,
  normalizeSearchText,
  STATIC_DIRECTORY,
} from '../portalSearch';
import type { CambluEvent, LigaAcademica, ShopProduct } from '../../types/domain';

describe('portalSearch helpers', () => {
  it('normaliza acentos, caixa alta e espaços extras', () => {
    expect(normalizeSearchText('  Ação Científica & Órgãos  ')).toBe('acao cientifica & orgaos');
  });

  it('inclui apenas eventos publicados, produtos ativos e ligas no índice', () => {
    const events: CambluEvent[] = [
      {
        id: 'ev-pub',
        slug: 'simposio-publico',
        title: 'Simpósio Publicado',
        description: '',
        imageUrl: '',
        maxCapacity: 100,
        mode: 'presencial',
        locationShort: 'Auditório J',
        category: 'academico',
        isSecimed: false,
        hasCoffee: false,
        startAt: '2027-05-01T18:00:00Z',
        endAt: '2027-05-01T21:00:00Z',
        lots: [],
        published: true,
        createdAt: '2027-01-01T00:00:00Z',
      },
      {
        id: 'ev-draft',
        slug: 'evento-rascunho',
        title: 'Evento Rascunho',
        description: '',
        imageUrl: '',
        maxCapacity: 50,
        mode: 'presencial',
        locationShort: 'Sala 1',
        category: 'academico',
        isSecimed: false,
        hasCoffee: false,
        startAt: '2027-05-02T18:00:00Z',
        endAt: '2027-05-02T20:00:00Z',
        lots: [],
        published: false,
        createdAt: '2027-01-01T00:00:00Z',
      },
    ];

    const products: ShopProduct[] = [
      {
        id: 'prod-on',
        name: 'Moletom CAMBLU',
        category: 'Vestuário',
        description: 'Verde floresta bordado',
        priceCents: 18000,
        active: true,
        images: [],
        sizes: [{ size: 'M', stock: 5 }],
      },
      {
        id: 'prod-off',
        name: 'Produto Arquivado',
        category: 'Acessórios',
        description: 'Indisponível',
        priceCents: 5000,
        active: false,
        images: [],
        sizes: [{ size: 'Único', stock: 0 }],
      },
    ];

    const ligas: LigaAcademica[] = [
      {
        id: 'liga-1',
        acronym: 'LACC',
        name: 'Liga Acadêmica de Cirurgia Cardiovascular',
        area: 'Cirúrgica',
        instagramUrl: 'https://instagram.com/laccfurb',
        instagramHandle: '@laccfurb',
        shape: 'squircle',
      },
    ];

    const entries = buildPortalSearchEntries({ events, products, ligas });
    expect(entries.length).toBe(STATIC_DIRECTORY.length + 3);
    expect(entries.some((e) => e.id === 'ev-ev-pub')).toBe(true);
    expect(entries.some((e) => e.id === 'ev-ev-draft')).toBe(false);
    expect(entries.some((e) => e.id === 'prod-prod-on')).toBe(true);
    expect(entries.some((e) => e.id === 'prod-prod-off')).toBe(false);
    expect(entries.some((e) => e.id === 'liga-liga-1')).toBe(true);
  });

  it('retorna acesso rápido quando busca vazia e filtra sem acento quando há consulta', () => {
    const quick = filterPortalSearchEntries(STATIC_DIRECTORY, '   ');
    expect(quick).toHaveLength(8);
    expect(quick[0]?.id).toBe('home');

    const matches = filterPortalSearchEntries(STATIC_DIRECTORY, 'transparencia');
    expect(matches.some((item) => item.id === 'transparencia')).toBe(true);

    const noMatches = filterPortalSearchEntries(STATIC_DIRECTORY, 'termo-inexistente-xyz');
    expect(noMatches).toHaveLength(0);
  });
});
