import type { TransparencyEntry } from '../types/domain';

export interface MonthlyPeriodStat {
  key: string;
  label: string;
  sheet: string;
  year: number;
  monthNumber: number;
  receitas: number;
  despesas: number;
  count: number;
  entries: TransparencyEntry[];
}

export interface SecimedEditionStat {
  key: string;
  label: string;
  year: number;
  receitas: number;
  despesas: number;
  netCents: number;
  count: number;
  entries: TransparencyEntry[];
}

export interface TransparencyPeriodSummary {
  monthlyStats: MonthlyPeriodStat[];
  regularEntries: TransparencyEntry[];
  secimedEditions: SecimedEditionStat[];
  secimedEntries: TransparencyEntry[];
}

const MONTH_NAME_TO_NUMBER: Record<string, { num: number; label: string }> = {
  janeiro: { num: 1, label: 'Janeiro' },
  fevereiro: { num: 2, label: 'Fevereiro' },
  marco: { num: 3, label: 'Março' },
  abril: { num: 4, label: 'Abril' },
  maio: { num: 5, label: 'Maio' },
  junho: { num: 6, label: 'Junho' },
  julho: { num: 7, label: 'Julho' },
  agosto: { num: 8, label: 'Agosto' },
  setembro: { num: 9, label: 'Setembro' },
  outubro: { num: 10, label: 'Outubro' },
  novembro: { num: 11, label: 'Novembro' },
  dezembro: { num: 12, label: 'Dezembro' },
};

function normalizeSheetKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function parseMonthInfo(sheetName: string): { monthNumber: number; baseLabel: string; explicitYear?: number } {
  const norm = normalizeSheetKey(sheetName);
  const yearMatch = norm.match(/\b(20\d{2})\b/);
  const explicitYear = yearMatch ? Number.parseInt(yearMatch[1], 10) : undefined;

  for (const [key, info] of Object.entries(MONTH_NAME_TO_NUMBER)) {
    if (norm === key || norm.startsWith(`${key} `) || norm.startsWith(`${key}/`) || norm.startsWith(`${key}-`)) {
      return { monthNumber: info.num, baseLabel: info.label, explicitYear };
    }
  }

  return { monthNumber: 0, baseLabel: sheetName.trim(), explicitYear };
}

function resolveCanonicalTabYear(entries: TransparencyEntry[], explicitYear?: number): number {
  if (explicitYear) return explicitYear;

  const counts = new Map<number, number>();
  for (const e of entries) {
    const y = e.year || Number.parseInt(e.date.slice(0, 4), 10) || new Date().getFullYear();
    counts.set(y, (counts.get(y) || 0) + 1);
  }

  let bestYear = new Date().getFullYear();
  let bestCount = -1;
  for (const [year, count] of counts.entries()) {
    if (count > bestCount || (count === bestCount && year > bestYear)) {
      bestYear = year;
      bestCount = count;
    }
  }
  return bestYear;
}

/**
 * Builds monthly stats ordered from most recent to oldest (capped at `maxMonths`, default 12)
 * with explicit year labels, and separates SECIMED editions into their own stats list so
 * SECIMED totals do not distort regular monthly charts.
 */
export function buildTransparencyPeriodSummary(
  entries: TransparencyEntry[],
  maxMonths = 12,
): TransparencyPeriodSummary {
  const bySourceTab = new Map<string, TransparencyEntry[]>();
  for (const entry of entries) {
    const tabKey = `${entry.spreadsheetId || 'default'}|${normalizeSheetKey(entry.sheet)}`;
    const list = bySourceTab.get(tabKey);
    if (list) list.push(entry);
    else bySourceTab.set(tabKey, [entry]);
  }

  const regularByPeriod = new Map<string, MonthlyPeriodStat>();
  const secimedByYear = new Map<number, SecimedEditionStat>();

  for (const tabEntries of bySourceTab.values()) {
    const rawSheet = tabEntries[0]?.sheet || 'Geral';
    const normSheet = normalizeSheetKey(rawSheet);
    const { monthNumber, baseLabel, explicitYear } = parseMonthInfo(rawSheet);
    const year = resolveCanonicalTabYear(tabEntries, explicitYear);

    const receitas = tabEntries
      .filter((e) => e.type === 'receita')
      .reduce((sum, e) => sum + e.amountCents, 0);
    const despesas = tabEntries
      .filter((e) => e.type === 'despesa')
      .reduce((sum, e) => sum + e.amountCents, 0);

    if (normSheet.includes('secimed')) {
      const existing = secimedByYear.get(year);
      if (existing) {
        existing.receitas += receitas;
        existing.despesas += despesas;
        existing.netCents = existing.receitas - existing.despesas;
        existing.count += tabEntries.length;
        existing.entries.push(...tabEntries);
      } else {
        secimedByYear.set(year, {
          key: `secimed-${year}`,
          label: `SECIMED ${year}`,
          year,
          receitas,
          despesas,
          netCents: receitas - despesas,
          count: tabEntries.length,
          entries: [...tabEntries],
        });
      }
      continue;
    }

    if (receitas <= 0 && despesas <= 0) continue;

    const periodKey = monthNumber > 0 ? `${year}-${String(monthNumber).padStart(2, '0')}` : `${year}-${normSheet}`;
    const label = `${baseLabel} ${year}`;
    const existing = regularByPeriod.get(periodKey);
    if (existing) {
      existing.receitas += receitas;
      existing.despesas += despesas;
      existing.count += tabEntries.length;
      existing.entries.push(...tabEntries);
    } else {
      regularByPeriod.set(periodKey, {
        key: periodKey,
        label,
        sheet: rawSheet,
        year,
        monthNumber,
        receitas,
        despesas,
        count: tabEntries.length,
        entries: [...tabEntries],
      });
    }
  }

  const monthlyStats = Array.from(regularByPeriod.values())
    .sort((a, b) => {
      const scoreA = a.year * 100 + a.monthNumber;
      const scoreB = b.year * 100 + b.monthNumber;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return b.label.localeCompare(a.label, 'pt-BR');
    })
    .slice(0, maxMonths);

  const regularEntries = monthlyStats.flatMap((m) => m.entries);

  const secimedEditions = Array.from(secimedByYear.values())
    .filter((s) => s.receitas > 0 || s.despesas > 0)
    .sort((a, b) => b.year - a.year);

  const secimedEntries = secimedEditions.flatMap((s) => s.entries);

  return {
    monthlyStats,
    regularEntries,
    secimedEditions,
    secimedEntries,
  };
}
