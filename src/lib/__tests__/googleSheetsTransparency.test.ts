import { describe, expect, it, vi } from 'vitest';
import {
  extractGoogleSheetId,
  mergeTransparencyEntriesForSync,
  parseBrDateToIso,
  parseBrlValueToCents,
  parseGoogleSheetTabs,
  parseOverviewCsv,
  parseSheetTransactionsCsv,
  syncGoogleSheetTransparency,
} from '../googleSheetsTransparency';
import { aggregateDirectionCategories, aggregateForPie } from '../transparencyPosterGenerator';
import type { TransparencyEntry } from '../../types/domain';

describe('googleSheetsTransparency parser', () => {
  it('extracts spreadsheet ID from standard Google Sheets URLs', () => {
    expect(
      extractGoogleSheetId(
        'https://docs.google.com/spreadsheets/d/19qvxJcjL53aXeStZgXk22HiEvTycHi_meJAl3etNsXQ/edit?usp=sharing',
      ),
    ).toBe('19qvxJcjL53aXeStZgXk22HiEvTycHi_meJAl3etNsXQ');
    expect(extractGoogleSheetId('https://example.com')).toBeNull();
  });

  it('parses Brazilian currency strings and dates cleanly', () => {
    expect(parseBrlValueToCents('"R$ 2.000,00"')).toBe(200000);
    expect(parseBrlValueToCents('4425,48')).toBe(442548);
    expect(parseBrlValueToCents('-256,71')).toBe(-25671);
    expect(parseBrDateToIso('15/12/2025')).toBe('2025-12-15');
    expect(parseBrDateToIso('2026-08-10')).toBe('2026-08-10');
  });

  it('parses overview balance, parallel SECIMED sponsors table, and monthly rows without category', () => {
    const overviewCsv = [
      'Saldo atual,"4425,48"',
      'Saldo projetado,"4425,48"',
      'x,Receitas,Despesas',
    ].join('\n');
    expect(parseOverviewCsv(overviewCsv)).toEqual({
      currentBalanceCents: 442548,
      projectedBalanceCents: 442548,
    });

    const secimedCsv = [
      ',,,,,Patrocínios,,,',
      'Data,Categoria,Descrição,Valor,,Data,Status,Descrição,Valor',
      '10/08/2026,despesa,Reembolso ,"R$ 44,00",,18/02/2026,receita,Unimed ,"R$ 2.000,00"',
    ].join('\n');
    const secimedEntries = parseSheetTransactionsCsv('SECIMED', secimedCsv);
    expect(secimedEntries).toHaveLength(2);
    expect(secimedEntries[0]).toMatchObject({
      sheet: 'SECIMED',
      type: 'despesa',
      category: 'SECIMED',
      amountCents: 4400,
    });
    expect(secimedEntries[1]).toMatchObject({
      sheet: 'SECIMED',
      type: 'receita',
      category: 'Patrocínios SECIMED',
      description: 'Unimed',
      amountCents: 200000,
    });

    const decCsv = [
      'Data,Categoria,Descrição,Valor',
      '15/12/2025,,Herança da gestão anterior ,"R$ 7.249,24"',
    ].join('\n');
    const decEntries = parseSheetTransactionsCsv('Dezembro', decCsv);
    expect(decEntries).toHaveLength(1);
    expect(decEntries[0].type).toBe('receita');
    expect(decEntries[0].amountCents).toBe(724924);
  });

  it('discovers tabs and gids from Google Sheets htmlview script snippet', () => {
    const sampleHtml = `
      items.push({name: "overview", pageUrl: "...", gid: "0"});
      items.push({name: "SECIMED", pageUrl: "...", gid: "2013397646"});
    `;
    expect(parseGoogleSheetTabs(sampleHtml)).toEqual([
      { name: 'overview', gid: '0' },
      { name: 'SECIMED', gid: '2013397646' },
    ]);
  });

  it('treats transferência as ativo and aggregates category slices cleanly for charts and posters', () => {
    const sepCsv = [
      'Data,Categoria,Descrição,Valor',
      '24/09/2026,transferência ,Cotas Viacredi ,"R$ 5.230,00"',
      '30/09/2026,receita,Lojinha no pix,"R$ 363,00"',
    ].join('\n');
    const parsed = parseSheetTransactionsCsv('Setembro', sepCsv);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].type).toBe('ativo');
    expect(parsed[1].type).toBe('receita');

    const sampleEntries: TransparencyEntry[] = [
      { id: '1', sheet: 'Março', year: 2026, date: '2026-03-01', type: 'receita', category: 'Lojinha & Produtos', description: 'Venda 1', amountCents: 30000, createdAt: '' },
      { id: '2', sheet: 'Março', year: 2026, date: '2026-03-02', type: 'receita', category: 'Clube CAMBLU', description: 'Clube', amountCents: 10000, createdAt: '' },
      { id: '3', sheet: 'Março', year: 2026, date: '2026-03-03', type: 'despesa', category: 'Lojinha & Produtos', description: 'Estoque', amountCents: 40000, createdAt: '' },
      { id: '4', sheet: 'Março', year: 2026, date: '2026-03-04', type: 'despesa', category: 'Espaços & Patrimônio', description: 'Microondas', amountCents: 20000, createdAt: '' },
    ];

    const incomes = aggregateDirectionCategories(sampleEntries, 'receita');
    expect(incomes.map((s) => [s.label, s.cents, s.percent])).toEqual([
      ['Lojinha & Produtos', 30000, 75],
      ['Clube CAMBLU', 10000, 25],
    ]);

    const pie = aggregateForPie(sampleEntries.filter((e) => e.type === 'despesa'));
    expect(pie.map((s) => s.label)).toEqual(['Lojinha & Produtos', 'Espaços & Patrimônio']);
  });

  it('preserves old spreadsheet entries when a new gestão links a new spreadsheet and replaces only same-sheet entries on resync', () => {
    const oldSheetId = 'sheetOld1234567890';
    const newSheetId = 'sheetNew9876543210';

    const legacyOldEntries: TransparencyEntry[] = [
      {
        id: 'gs-outubro-2-0-2026-10-10',
        sheet: 'Outubro',
        year: 2026,
        date: '2026-10-10',
        type: 'receita',
        category: 'Lojinha & Produtos',
        description: 'Venda gestão anterior',
        amountCents: 15000,
        createdAt: '2026-10-10T12:00:00.000Z',
      },
    ];

    const newSheetEntriesV1: TransparencyEntry[] = [
      {
        id: `gs-${newSheetId.slice(0, 12)}-dezembro-2-0-2026-12-05`,
        sheet: 'Dezembro',
        year: 2026,
        date: '2026-12-05',
        type: 'despesa',
        category: 'Administrativo & Taxas',
        description: 'Cartório nova gestão',
        amountCents: 20000,
        spreadsheetId: newSheetId,
        createdAt: '2026-12-05T12:00:00.000Z',
      },
    ];

    // 1. Switch from oldSheetId to newSheetId: old entries are preserved and stamped with oldSheetId
    const afterSwitch = mergeTransparencyEntriesForSync({
      existingEntries: legacyOldEntries,
      incomingEntries: newSheetEntriesV1,
      targetSpreadsheetId: newSheetId,
      previousSpreadsheetId: oldSheetId,
    });
    expect(afterSwitch).toHaveLength(2);
    expect(afterSwitch.find((e) => e.id === 'gs-outubro-2-0-2026-10-10')?.spreadsheetId).toBe(oldSheetId);
    expect(afterSwitch.find((e) => e.spreadsheetId === newSheetId)?.description).toBe('Cartório nova gestão');

    // 2. Re-sync newSheetId with updated rows: oldSheetId entries stay intact, newSheetId entries are replaced
    const newSheetEntriesV2: TransparencyEntry[] = [
      {
        id: `gs-${newSheetId.slice(0, 12)}-janeiro-2-0-2027-01-10`,
        sheet: 'Janeiro',
        year: 2027,
        date: '2027-01-10',
        type: 'receita',
        category: 'Clube CAMBLU',
        description: 'Assinaturas janeiro',
        amountCents: 50000,
        spreadsheetId: newSheetId,
        createdAt: '2027-01-10T12:00:00.000Z',
      },
    ];
    const afterResyncNew = mergeTransparencyEntriesForSync({
      existingEntries: afterSwitch,
      incomingEntries: newSheetEntriesV2,
      targetSpreadsheetId: newSheetId,
      previousSpreadsheetId: newSheetId,
    });
    expect(afterResyncNew).toHaveLength(2);
    expect(afterResyncNew.some((e) => e.spreadsheetId === oldSheetId)).toBe(true);
    expect(afterResyncNew.some((e) => e.description === 'Cartório nova gestão')).toBe(false);
    expect(afterResyncNew.some((e) => e.description === 'Assinaturas janeiro')).toBe(true);
  });

  it('reports hasCurrentBalance and hasProjectedBalance even when overview balance is zero or negative', async () => {
    const html = `
      items.push({name: "overview", pageUrl: "...", gid: "0"});
      items.push({name: "Dezembro", pageUrl: "...", gid: "11"});
    `;
    const overviewCsv = ['Saldo atual,"0,00"', 'Saldo projetado,"-150,50"'].join('\n');
    const decCsv = ['Data,Categoria,Descrição,Valor', '02/12/2026,despesa,Taxa bancária,"R$ 15,00"'].join('\n');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/htmlview')) return new Response(html, { status: 200 });
      if (url.includes('gid=0')) return new Response(overviewCsv, { status: 200 });
      return new Response(decCsv, { status: 200 });
    });

    try {
      const result = await syncGoogleSheetTransparency(
        'https://docs.google.com/spreadsheets/d/sheetNew9876543210/edit?usp=sharing',
      );
      expect(result.hasCurrentBalance).toBe(true);
      expect(result.currentBalanceCents).toBe(0);
      expect(result.hasProjectedBalance).toBe(true);
      expect(result.projectedBalanceCents).toBe(-15050);
      expect(result.entries).toHaveLength(1);
      expect(result.entries[0].spreadsheetId).toBe('sheetNew9876543210');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
