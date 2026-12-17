import type { CambluEvent, EditalItem } from '../types/domain';

export type CalendarItemSource = 'portal' | 'google';

export interface GoogleCalendarEventInput {
  id: string;
  date: string; // YYYY-MM-DD
  timeLabel?: string;
  allDay?: boolean;
  title: string;
  location?: string;
  startIso?: string;
}

export interface CalendarMilestone {
  id: string;
  date: string; // YYYY-MM-DD
  displayDate: string; // DD/MM/YYYY
  title: string;
  kind: string;
  source: CalendarItemSource;
  to: string;
  externalUrl?: string;
  timeLabel?: string;
  location?: string;
  daysFromToday: number;
  relativeLabel: string;
}

const MS_PER_DAY = 86_400_000;

function parseIsoDayUtcMs(rawDate: string): number | null {
  const clean = String(rawDate || '').trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  return Number.isFinite(ms) ? ms : null;
}

function getLocalTodayUtcMs(now: Date): number {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

function formatBrDate(isoDay: string): string {
  const [y, m, d] = isoDay.split('-');
  if (!y || !m || !d) return isoDay;
  return `${d}/${m}/${y}`;
}

function normalizeTitleForDedup(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^prazo:\s*/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function formatRelativeDayLabel(daysFromToday: number): string {
  if (daysFromToday === 0) return 'Hoje';
  if (daysFromToday === 1) return 'Amanhã';
  if (daysFromToday === -1) return 'Ontem';
  if (daysFromToday > 1) return `Em ${daysFromToday} dias`;
  return `Há ${Math.abs(daysFromToday)} dias`;
}

function compareUpcomingItems(a: CalendarMilestone, b: CalendarMilestone): number {
  const distDiff = Math.abs(a.daysFromToday) - Math.abs(b.daysFromToday);
  if (distDiff !== 0) return distDiff;
  // Prioriza hoje e datas futuras antes de datas passadas em caso de empate de distância
  if (a.daysFromToday !== b.daysFromToday) return b.daysFromToday - a.daysFromToday;
  // Em empate no mesmo dia, destaca os marcos do portal primeiro
  if (a.source !== b.source) return a.source === 'portal' ? -1 : 1;
  if (a.timeLabel !== b.timeLabel) {
    return (a.timeLabel || '99:99').localeCompare(b.timeLabel || '99:99');
  }
  return a.title.localeCompare(b.title, 'pt-BR');
}

/**
 * Monta os marcos do calendário do portal ordenados do mais próximo de hoje ao mais distante,
 * ocultando itens que já passaram há `maxPastDays` (padrão 3) ou mais dias.
 */
export function buildCalendarMilestones(
  events: ReadonlyArray<Pick<CambluEvent, 'id' | 'slug' | 'title' | 'startAt' | 'published'>>,
  editais: ReadonlyArray<Pick<EditalItem, 'id' | 'title' | 'program' | 'deadline'>>,
  now: Date = new Date(),
  maxPastDays = 3,
): CalendarMilestone[] {
  const todayMs = getLocalTodayUtcMs(now);

  const rawItems = [
    ...events
      .filter((e) => e.published)
      .map((e) => ({
        id: e.id,
        date: e.startAt.slice(0, 10),
        title: e.title,
        kind: 'Evento CAMBLU',
        source: 'portal' as const,
        to: `/eventos/${e.slug}`,
      })),
    ...editais.map((ed) => ({
      id: ed.id,
      date: ed.deadline.slice(0, 10),
      title: `Prazo: ${ed.title}`,
      kind: `Edital ${ed.program}`,
      source: 'portal' as const,
      to: '/editais',
    })),
  ];

  const filtered: CalendarMilestone[] = [];
  for (const item of rawItems) {
    const itemMs = parseIsoDayUtcMs(item.date);
    if (itemMs === null) continue;
    const daysFromToday = Math.round((itemMs - todayMs) / MS_PER_DAY);
    if (daysFromToday <= -maxPastDays) continue;

    filtered.push({
      ...item,
      displayDate: formatBrDate(item.date),
      daysFromToday,
      relativeLabel: formatRelativeDayLabel(daysFromToday),
    });
  }

  return filtered.sort(compareUpcomingItems);
}

/**
 * Combina os marcos oficiais do portal (eventos CAMBLU e editais) com os próximos eventos
 * do Google Agenda, removendo duplicatas idênticas na mesma data (preservando o marco do portal)
 * e ordenando do mais próximo de hoje ao mais distante.
 */
export function buildUpcomingCalendarDates(
  events: ReadonlyArray<Pick<CambluEvent, 'id' | 'slug' | 'title' | 'startAt' | 'published'>>,
  editais: ReadonlyArray<Pick<EditalItem, 'id' | 'title' | 'program' | 'deadline'>>,
  googleEvents: ReadonlyArray<GoogleCalendarEventInput>,
  now: Date = new Date(),
  maxPastDays = 3,
  googleCalendarUrl = 'https://calendar.google.com/calendar/u/0?cid=Y2FtYmx1ZnVyYkBnbWFpbC5jb20',
): CalendarMilestone[] {
  const portalItems = buildCalendarMilestones(events, editais, now, maxPastDays);
  const todayMs = getLocalTodayUtcMs(now);

  const portalDedupKeys = new Set(
    portalItems.map((item) => `${item.date}::${normalizeTitleForDedup(item.title)}`),
  );

  const googleItems: CalendarMilestone[] = [];
  for (const gEv of googleEvents) {
    const cleanDate = String(gEv.date || '').trim().slice(0, 10);
    const itemMs = parseIsoDayUtcMs(cleanDate);
    if (itemMs === null) continue;
    const daysFromToday = Math.round((itemMs - todayMs) / MS_PER_DAY);
    if (daysFromToday <= -maxPastDays) continue;

    const cleanTitle = String(gEv.title || '').trim();
    if (!cleanTitle) continue;
    const dedupKey = `${cleanDate}::${normalizeTitleForDedup(cleanTitle)}`;
    if (portalDedupKeys.has(dedupKey)) continue;

    googleItems.push({
      id: gEv.id,
      date: cleanDate,
      displayDate: formatBrDate(cleanDate),
      title: cleanTitle,
      kind: 'Google Agenda',
      source: 'google',
      to: '',
      externalUrl: googleCalendarUrl,
      ...(gEv.timeLabel ? { timeLabel: gEv.timeLabel } : {}),
      ...(gEv.location ? { location: gEv.location } : {}),
      daysFromToday,
      relativeLabel: formatRelativeDayLabel(daysFromToday),
    });
  }

  return [...portalItems, ...googleItems].sort(compareUpcomingItems);
}
