import { describe, expect, it } from 'vitest';
import { buildTransparencyPeriodSummary } from '../transparencyStats';
import type { TransparencyEntry } from '../../types/domain';

function makeEntry(overrides: Partial<TransparencyEntry> & Pick<TransparencyEntry, 'id' | 'sheet' | 'year' | 'date'>): TransparencyEntry {
  return {
    type: 'receita',
    category: 'Geral',
    description: 'Item teste',
    amountCents: 10000,
    createdAt: `${overrides.date}T12:00:00.000Z`,
    ...overrides,
  };
}

describe('transparencyStats (buildTransparencyPeriodSummary)', () => {
  it('orders regular months from most recent to oldest, caps at 12 months, and includes year labels', () => {
    const entries: TransparencyEntry[] = [
      makeEntry({ id: '1', sheet: 'Outubro', year: 2025, date: '2025-10-10', spreadsheetId: 's1' }),
      makeEntry({ id: '2', sheet: 'Novembro', year: 2025, date: '2025-11-10', spreadsheetId: 's1' }),
      makeEntry({ id: '3', sheet: 'Dezembro', year: 2025, date: '2025-12-10', spreadsheetId: 's1' }),
      makeEntry({ id: '4', sheet: 'Janeiro', year: 2026, date: '2026-01-10', spreadsheetId: 's1' }),
      makeEntry({ id: '5', sheet: 'Fevereiro', year: 2026, date: '2026-02-10', spreadsheetId: 's1' }),
      makeEntry({ id: '6', sheet: 'Março', year: 2026, date: '2026-03-10', spreadsheetId: 's1' }),
      makeEntry({ id: '7', sheet: 'Abril', year: 2026, date: '2026-04-10', spreadsheetId: 's1' }),
      makeEntry({ id: '8', sheet: 'Maio', year: 2026, date: '2026-05-10', spreadsheetId: 's1' }),
      makeEntry({ id: '9', sheet: 'Junho', year: 2026, date: '2026-06-10', spreadsheetId: 's1' }),
      makeEntry({ id: '10', sheet: 'Julho', year: 2026, date: '2026-07-10', spreadsheetId: 's1' }),
      makeEntry({ id: '11', sheet: 'Agosto', year: 2026, date: '2026-08-10', spreadsheetId: 's1' }),
      makeEntry({ id: '12', sheet: 'Setembro', year: 2026, date: '2026-09-10', spreadsheetId: 's1' }),
      makeEntry({ id: '13', sheet: 'Outubro', year: 2026, date: '2026-10-10', spreadsheetId: 's2' }),
      makeEntry({ id: '14', sheet: 'Novembro', year: 2026, date: '2026-11-10', spreadsheetId: 's2' }),
    ];

    const summary = buildTransparencyPeriodSummary(entries, 12);
    expect(summary.monthlyStats).toHaveLength(12);
    expect(summary.monthlyStats[0].label).toBe('Novembro 2026');
    expect(summary.monthlyStats[1].label).toBe('Outubro 2026');
    expect(summary.monthlyStats[11].label).toBe('Dezembro 2025');
    // Outubro 2025 and Novembro 2025 drop off after 12 months
    expect(summary.monthlyStats.some((m) => m.label === 'Novembro 2025')).toBe(false);
    expect(summary.monthlyStats.some((m) => m.label === 'Outubro 2025')).toBe(false);
  });

  it('separates SECIMED editions by year so SECIMED totals do not distort regular monthly charts', () => {
    const entries: TransparencyEntry[] = [
      makeEntry({ id: 'm1', sheet: 'Outubro', year: 2026, date: '2026-10-10', amountCents: 50000 }),
      makeEntry({ id: 's1', sheet: 'SECIMED', year: 2025, date: '2025-08-20', amountCents: 1200000 }),
      makeEntry({ id: 's2', sheet: 'SECIMED', year: 2026, date: '2026-08-22', amountCents: 2500000, spreadsheetId: 's2' }),
      makeEntry({ id: 's3', sheet: 'SECIMED', year: 2026, date: '2026-08-23', type: 'despesa', amountCents: 1400000, spreadsheetId: 's2' }),
    ];

    const summary = buildTransparencyPeriodSummary(entries, 12);
    expect(summary.monthlyStats.map((m) => m.label)).toEqual(['Outubro 2026']);
    expect(summary.regularEntries).toHaveLength(1);
    expect(summary.secimedEditions.map((s) => s.label)).toEqual(['SECIMED 2026', 'SECIMED 2025']);
    expect(summary.secimedEditions[0]).toMatchObject({
      receitas: 2500000,
      despesas: 1400000,
      netCents: 1100000,
      count: 2,
    });
  });

  it('resolves canonical tab year using modal/latest year when a single row has a date typo', () => {
    const entries: TransparencyEntry[] = [
      makeEntry({ id: 'a1', sheet: 'Agosto', year: 2025, date: '2025-08-01', amountCents: 1000 }),
      makeEntry({ id: 'a2', sheet: 'Agosto', year: 2026, date: '2026-08-10', amountCents: 2000 }),
      makeEntry({ id: 'a3', sheet: 'Agosto', year: 2026, date: '2026-08-15', amountCents: 3000 }),
    ];

    const summary = buildTransparencyPeriodSummary(entries, 12);
    expect(summary.monthlyStats).toHaveLength(1);
    expect(summary.monthlyStats[0].label).toBe('Agosto 2026');
    expect(summary.monthlyStats[0].receitas).toBe(6000);
  });
});
