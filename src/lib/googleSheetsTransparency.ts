import type { TransparencyEntry, TransparencyType } from '../types/domain';
import { API_BASE_URL, getAuthHeaders } from './firebase';
import { logInfo, logWarn } from './logger';

export interface ParsedSheetTab {
  name: string;
  gid: string;
}

export interface SheetSyncResult {
  spreadsheetId: string;
  entries: TransparencyEntry[];
  currentBalanceCents: number;
  projectedBalanceCents: number;
  hasCurrentBalance: boolean;
  hasProjectedBalance: boolean;
  savedCategories: string[];
  tabCount: number;
  lastSyncedAt: string;
}

interface ColumnGroup {
  dateCol: number;
  typeCol: number;
  descCol: number;
  valCol: number;
  sectionLabel?: string;
}

/**
 * Extrai o ID do documento do Google Planilhas a partir de uma URL completa.
 */
export function extractGoogleSheetId(url: string): string | null {
  const match = url.trim().match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

/**
 * Converte uma string CSV no padrão RFC-4180 em uma matriz 2D de células.
 */
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }

  return rows;
}

/**
 * Converte valores monetários em formato brasileiro (ex.: "R$ 2.000,00" ou "4425,48") para centavos inteiros.
 */
export function parseBrlValueToCents(raw: string): number | null {
  const cleaned = raw
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
    .replace(/[^\d.,-]/g, '');
  if (!cleaned) return null;

  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    normalized = cleaned.replace(',', '.');
  }

  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed * 100);
}

/**
 * Converte uma data DD/MM/YYYY ou YYYY-MM-DD para o formato ISO YYYY-MM-DD.
 */
export function parseBrDateToIso(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const br = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!br) return null;
  const day = br[1].padStart(2, '0');
  const month = br[2].padStart(2, '0');
  const year = br[3].length === 2 ? `20${br[3]}` : br[3];
  return `${year}-${month}-${day}`;
}

function normalizeHeader(cell: string): string {
  return cell
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function normalizeType(rawType: string, desc: string): { type: TransparencyType; categoryOverride?: string } {
  const norm = normalizeHeader(rawType);
  if (norm === 'receita' || norm === 'entrada') return { type: 'receita' };
  if (norm === 'despesa' || norm === 'saida') return { type: 'despesa' };
  if (norm === 'ativo' || norm.includes('transfer')) return { type: 'ativo' };
  if (norm === 'passivo') return { type: 'passivo' };

  const descLower = normalizeHeader(desc);
  if (descLower.includes('heranca') || descLower.includes('patrocinio')) {
    return { type: 'receita', categoryOverride: 'Herança / Saldo Inicial' };
  }
  return { type: 'despesa' };
}

function detectColumnGroups(rows: string[][]): { headerRowIdx: number; groups: ColumnGroup[] } | null {
  for (let r = 0; r < Math.min(rows.length, 15); r += 1) {
    const row = rows[r];
    const groups: ColumnGroup[] = [];
    for (let c = 0; c < row.length; c += 1) {
      if (normalizeHeader(row[c]) !== 'data') continue;
      let typeCol = -1;
      let descCol = -1;
      let valCol = -1;
      for (let k = c + 1; k < Math.min(row.length, c + 5); k += 1) {
        const h = normalizeHeader(row[k]);
        if (h === 'data') break;
        if ((h === 'categoria' || h === 'status' || h === 'tipo') && typeCol === -1) typeCol = k;
        else if (h.startsWith('descri') && descCol === -1) descCol = k;
        else if ((h === 'valor' || h === 'quantia') && valCol === -1) valCol = k;
      }
      if (descCol !== -1 && valCol !== -1) {
        const prevRowLabel = r > 0 ? rows[r - 1][c] || '' : '';
        groups.push({
          dateCol: c,
          typeCol,
          descCol,
          valCol,
          sectionLabel: prevRowLabel || undefined,
        });
      }
    }
    if (groups.length > 0) {
      return { headerRowIdx: r, groups };
    }
  }
  return null;
}

/**
 * Lê a aba CSV de resumo geral para extrair saldos atual e projetado.
 */
export function parseOverviewCsv(csvText: string): {
  currentBalanceCents?: number;
  projectedBalanceCents?: number;
} {
  const rows = parseCsvRows(csvText);
  let currentBalanceCents: number | undefined;
  let projectedBalanceCents: number | undefined;

  for (const row of rows) {
    const label = normalizeHeader(row[0] || '');
    if (label === 'saldo atual') {
      const val = parseBrlValueToCents(row[1] || '');
      if (val !== null) currentBalanceCents = val;
    } else if (label === 'saldo projetado') {
      const val = parseBrlValueToCents(row[1] || '');
      if (val !== null) projectedBalanceCents = val;
    }
  }

  return { currentBalanceCents, projectedBalanceCents };
}

/**
 * Extrai todas as movimentações financeiras de uma aba CSV mensal ou da SECIMED.
 */
export function parseSheetTransactionsCsv(
  sheetName: string,
  csvText: string,
  spreadsheetId?: string,
): TransparencyEntry[] {
  const rows = parseCsvRows(csvText);
  const detected = detectColumnGroups(rows);
  if (!detected) return [];

  const isSecimed = normalizeHeader(sheetName) === 'secimed';
  const idPrefix = spreadsheetId ? `gs-${spreadsheetId.slice(0, 12)}` : 'gs';
  const results: TransparencyEntry[] = [];

  for (let r = detected.headerRowIdx + 1; r < rows.length; r += 1) {
    const row = rows[r];
    detected.groups.forEach((group, groupIdx) => {
      const isoDate = parseBrDateToIso(row[group.dateCol] || '');
      const desc = (row[group.descCol] || '').trim();
      const cents = parseBrlValueToCents(row[group.valCol] || '');
      if (!isoDate || !desc || cents === null || cents === 0) return;

      const rawType = group.typeCol !== -1 ? row[group.typeCol] || '' : '';
      const resolved = normalizeType(rawType, desc);
      const isSponsorBlock = groupIdx > 0 && normalizeHeader(group.sectionLabel || '').includes('patroc');
      const category = isSponsorBlock
        ? 'Patrocínios SECIMED'
        : resolved.categoryOverride || (isSecimed ? 'SECIMED' : 'Geral');
      const year = Number.parseInt(isoDate.slice(0, 4), 10) || new Date().getFullYear();

      results.push({
        id: `${idPrefix}-${normalizeHeader(sheetName)}-${r}-${groupIdx}-${isoDate}`,
        sheet: sheetName,
        year,
        date: isoDate,
        type: resolved.type,
        category,
        description: desc,
        amountCents: Math.abs(cents),
        ...(spreadsheetId ? { spreadsheetId } : {}),
        createdAt: `${isoDate}T12:00:00.000Z`,
      });
    });
  }

  return results;
}

/**
 * Descobre os nomes das abas e seus GIDs numéricos a partir do HTML público do Google Planilhas.
 */
export function parseGoogleSheetTabs(html: string): ParsedSheetTab[] {
  const seen = new Set<string>();
  const tabs: ParsedSheetTab[] = [];
  const regex = /items\.push\(\{name:\s*"([^"]+)"[^}]*gid:\s*"([0-9]+)"/g;
  let match = regex.exec(html);
  while (match) {
    const [, name, gid] = match;
    if (!seen.has(gid)) {
      seen.add(gid);
      tabs.push({ name, gid });
    }
    match = regex.exec(html);
  }
  return tabs;
}

/**
 * Busca e converte toda a planilha padronizada do Google em registros de transparência do CAMBLU.
 */
export async function syncGoogleSheetTransparency(spreadsheetUrl: string): Promise<SheetSyncResult> {
  const spreadsheetId = extractGoogleSheetId(spreadsheetUrl);
  if (!spreadsheetId) {
    throw new Error('Link inválido. Cole a URL completa de uma planilha do Google Sheets.');
  }

  const base = `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
  logInfo('Sheets', 'Consultando estrutura da planilha Google Sheets', { spreadsheetId });
  const htmlResp = await fetch(`${base}/htmlview`, { cache: 'no-store' });
  if (!htmlResp.ok) {
    logWarn('Sheets', `Falha HTTP ${htmlResp.status} ao carregar /htmlview da planilha`, { spreadsheetId });
    throw new Error(`Não foi possível ler a planilha (HTTP ${htmlResp.status}). Verifique se ela está pública para leitura.`);
  }
  const html = await htmlResp.text();
  const discoveredTabs = parseGoogleSheetTabs(html);
  if (discoveredTabs.length === 0) {
    logWarn('Sheets', 'Nenhuma aba localizada no HTML da planilha', { spreadsheetId });
    throw new Error('Nenhuma aba encontrada na planilha. Confirme se o compartilhamento público está ativo.');
  }

  const csvPairs = await Promise.all(
    discoveredTabs.map(async (tab) => {
      const csvResp = await fetch(`${base}/export?format=csv&gid=${encodeURIComponent(tab.gid)}`, {
        cache: 'no-store',
      });
      if (!csvResp.ok) {
        logWarn('Sheets', `Aba "${tab.name}" retornou HTTP ${csvResp.status}`, { gid: tab.gid });
        return { tab, csv: '' };
      }
      return { tab, csv: await csvResp.text() };
    }),
  );

  let currentBalanceCents = 0;
  let projectedBalanceCents = 0;
  let hasCurrentBalance = false;
  let hasProjectedBalance = false;
  const entries: TransparencyEntry[] = [];

  for (const { tab, csv } of csvPairs) {
    if (!csv) continue;
    const normName = normalizeHeader(tab.name);
    if (normName === 'overview') {
      const ov = parseOverviewCsv(csv);
      if (ov.currentBalanceCents !== undefined) {
        currentBalanceCents = ov.currentBalanceCents;
        hasCurrentBalance = true;
      }
      if (ov.projectedBalanceCents !== undefined) {
        projectedBalanceCents = ov.projectedBalanceCents;
        hasProjectedBalance = true;
      }
      continue;
    }
    entries.push(...parseSheetTransactionsCsv(tab.name, csv, spreadsheetId));
  }

  const savedCategories = Array.from(new Set(entries.map((e) => e.category).filter(Boolean))).sort();
  logInfo('Sheets', 'Planilha processada com sucesso', {
    spreadsheetId,
    tabCount: discoveredTabs.length,
    entriesCount: entries.length,
    categoriesCount: savedCategories.length,
    hasCurrentBalance,
    hasProjectedBalance,
  });

  return {
    spreadsheetId,
    entries,
    currentBalanceCents,
    projectedBalanceCents,
    hasCurrentBalance,
    hasProjectedBalance,
    savedCategories,
    tabCount: discoveredTabs.length,
    lastSyncedAt: new Date().toISOString(),
  };
}

/**
 * Mescla os lançamentos recém-sincronizados da planilha com os registros existentes de transparência.
 * Quando uma nova gestão vincula outra planilha (`previousSpreadsheetId !== targetSpreadsheetId`),
 * preserva os lançamentos de planilhas anteriores para gráficos e histórico.
 */
export function mergeTransparencyEntriesForSync(params: {
  existingEntries: TransparencyEntry[];
  incomingEntries: TransparencyEntry[];
  targetSpreadsheetId: string;
  previousSpreadsheetId: string | null;
}): TransparencyEntry[] {
  const { existingEntries, incomingEntries, targetSpreadsheetId, previousSpreadsheetId } = params;
  const isNewSpreadsheet = Boolean(previousSpreadsheetId && previousSpreadsheetId !== targetSpreadsheetId);
  const byId = new Map<string, TransparencyEntry>();

  for (const existing of existingEntries) {
    if (existing.spreadsheetId === targetSpreadsheetId) {
      continue;
    }
    if (!existing.spreadsheetId) {
      if (!isNewSpreadsheet) {
        continue;
      }
      byId.set(existing.id, { ...existing, spreadsheetId: previousSpreadsheetId! });
      continue;
    }
    byId.set(existing.id, existing);
  }

  for (const incoming of incomingEntries) {
    byId.set(incoming.id, {
      ...incoming,
      spreadsheetId: incoming.spreadsheetId || targetSpreadsheetId,
    });
  }

  return Array.from(byId.values());
}

export interface GeminiCategorizeResponse {
  model: string;
  categories: string[];
  assignments: Record<string, string>;
  entries: TransparencyEntry[];
  persisted: boolean;
  categorizedAt?: string;
}

/**
 * Chama o endpoint administrativo autenticado apoiado pelo serviço de IA
 * para agrupar entradas e saídas da transparência no menor conjunto coerente de categorias.
 */
export async function requestGeminiTransparencyCategorization(
  entries: TransparencyEntry[],
  options?: {
    persist?: boolean;
    meta?: {
      spreadsheetUrl?: string;
      spreadsheetId?: string;
      previousSpreadsheetId?: string;
      previousSpreadsheetUrls?: string[];
      lastSyncedAt?: string;
      driveMinutesUrl?: string;
      currentBalanceCents?: number;
      projectedBalanceCents?: number;
      replaceSyncedSheetEntries?: boolean;
      replaceLegacyGsEntries?: boolean;
    };
  },
): Promise<GeminiCategorizeResponse> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/transparency/categorize`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      entries,
      persist: options?.persist !== false,
      meta: options?.meta,
    }),
  });

  if (!res.ok) {
    const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errPayload.error || `Erro HTTP ${res.status} ao categorizar com Gemini.`);
  }

  return (await res.json()) as GeminiCategorizeResponse;
}

export interface GeminiMonthAuditProposal {
  errorLocation: string;
  explanation: string;
  proposedSolution: string;
  dataSourceChanges: string[];
  formulaChanges: {
    inflowsFormula: string;
    outflowsFormula: string;
    netResultFormula: string;
    notes: string;
  };
  proposedEntries: Array<{
    id: string;
    sheet: string;
    date: string;
    type: TransparencyType;
    category: string;
    description: string;
    amountCents: number;
  }>;
  proposedTotals: {
    totalInCents: number;
    totalOutCents: number;
    netResultCents: number;
  };
}

export interface GeminiMonthAuditResult {
  status: 'ok' | 'discrepancy_found';
  monthSheet: string;
  auditModel: string;
  fixerModel: string | null;
  checkedAt: string;
  currentSnapshot: {
    totalInCents: number;
    totalOutCents: number;
    netResultCents: number;
    ativoCents: number;
    passivoCents: number;
    entriesCount: number;
  };
  audit: {
    isAccurate: boolean;
    severity: 'ok' | 'warning' | 'error';
    summary: string;
    discrepancies: string[];
  };
  proposal: GeminiMonthAuditProposal | null;
}

/**
 * Busca diretamente da planilha pública do Google o CSV bruto da aba `overview` e da aba mensal
 * para que o auditor de IA no backend inspecione células e fórmulas originais sem sobrecarga extra.
 */
export async function fetchGoogleSheetAuditCsvs(
  spreadsheetUrl: string,
  targetSheetName: string,
): Promise<{ overviewCsv?: string; monthCsv?: string }> {
  const spreadsheetId = extractGoogleSheetId(spreadsheetUrl);
  if (!spreadsheetId) return {};
  const base = `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
  const htmlResp = await fetch(`${base}/htmlview`, { cache: 'no-store' });
  if (!htmlResp.ok) return {};
  const html = await htmlResp.text();
  const tabs = parseGoogleSheetTabs(html);
  const overviewTab = tabs.find((t) => normalizeHeader(t.name) === 'overview');
  const targetTab = tabs.find((t) => normalizeHeader(t.name) === normalizeHeader(targetSheetName));

  const [overviewCsv, monthCsv] = await Promise.all([
    overviewTab
      ? fetch(`${base}/export?format=csv&gid=${encodeURIComponent(overviewTab.gid)}`, { cache: 'no-store' })
          .then((r) => (r.ok ? r.text() : undefined))
          .catch(() => undefined)
      : Promise.resolve(undefined),
    targetTab
      ? fetch(`${base}/export?format=csv&gid=${encodeURIComponent(targetTab.gid)}`, { cache: 'no-store' })
          .then((r) => (r.ok ? r.text() : undefined))
          .catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  return { overviewCsv, monthCsv };
}

/**
 * Audita os dados importados e cálculos de um mês da transparência via serviço de IA,
 * escalando para análise aprofundada quando divergências exigirem ajustes na fonte de dados ou fórmulas.
 */
export async function requestMonthAuditWithGemini(payload: {
  monthSheet: string;
  entries: TransparencyEntry[];
  spreadsheetUrl?: string;
  overviewCsv?: string;
  monthCsv?: string;
}): Promise<GeminiMonthAuditResult> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/transparency/audit-month`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errPayload.error || `Erro HTTP ${res.status} na auditoria da transparência.`);
  }

  return (await res.json()) as GeminiMonthAuditResult;
}
