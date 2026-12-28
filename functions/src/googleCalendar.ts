export interface GoogleCalendarEventDto {
  id: string;
  date: string; // YYYY-MM-DD (America/Sao_Paulo)
  timeLabel?: string; // HH:mm (America/Sao_Paulo)
  allDay: boolean;
  title: string;
  location?: string;
  startIso: string;
}

export const CAMBLU_GOOGLE_CALENDAR_ICS_URL =
  'https://calendar.google.com/calendar/ical/camblufurb%40gmail.com/public/basic.ics';

const SAO_PAULO_TIMEZONE = 'America/Sao_Paulo';
const MS_PER_DAY = 86_400_000;
const CACHE_TTL_MS = 5 * 60 * 1000;

interface CachedCalendarData {
  fetchedAtMs: number;
  rawIcs: string;
}

let icsCache: CachedCalendarData | null = null;

function unescapeIcsText(raw: string): string {
  return raw
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .replace(/\s+/g, ' ')
    .trim();
}

function unfoldIcsLines(rawIcs: string): string[] {
  const unfolded = rawIcs.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  return unfolded.split(/\r?\n/);
}

function formatDateInSaoPaulo(date: Date): { isoDay: string; timeLabel: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SAO_PAULO_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value || '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return {
    isoDay: `${get('year')}-${get('month')}-${get('day')}`,
    timeLabel: `${hour}:${get('minute')}`,
  };
}

interface ParsedDtStart {
  dateObj: Date;
  isoDay: string;
  timeLabel?: string;
  allDay: boolean;
}

function parseIcsDateValue(rawValue: string, params: string): ParsedDtStart | null {
  const clean = rawValue.trim();
  const isDateOnly = /VALUE=DATE\b/i.test(params) || /^\d{8}$/.test(clean);

  if (isDateOnly) {
    const m = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const dateObj = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    return {
      dateObj,
      isoDay: `${m[1]}-${m[2]}-${m[3]}`,
      allDay: true,
    };
  }

  const m = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const isUtc = Boolean(m[7]);

  if (isUtc) {
    const dateObj = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    const sp = formatDateInSaoPaulo(dateObj);
    return {
      dateObj,
      isoDay: sp.isoDay,
      timeLabel: sp.timeLabel,
      allDay: false,
    };
  }

  // Sem sufixo Z (ex.: TZID=America/Sao_Paulo ou floating local): interpreta como horário de São Paulo (UTC-3)
  const dateObj = new Date(Date.UTC(year, month - 1, day, hour + 3, minute, second));
  return {
    dateObj,
    isoDay: `${m[1]}-${m[2]}-${m[3]}`,
    timeLabel: `${m[4]}:${m[5]}`,
    allDay: false,
  };
}

function parseRruleParts(rrule: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const seg of rrule.split(';')) {
    const [k, v] = seg.split('=');
    if (k && v) out[k.trim().toUpperCase()] = v.trim().toUpperCase();
  }
  return out;
}

function expandSimpleOccurrences(
  base: ParsedDtStart,
  rruleRaw: string | undefined,
  exdateDays: Set<string>,
  windowStartMs: number,
  windowEndMs: number,
): ParsedDtStart[] {
  if (!rruleRaw) {
    const t = base.dateObj.getTime();
    if (t < windowStartMs || t > windowEndMs) return [];
    if (exdateDays.has(base.isoDay)) return [];
    return [base];
  }

  const parts = parseRruleParts(rruleRaw);
  const freq = parts.FREQ;
  if (!freq || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) {
    const t = base.dateObj.getTime();
    return t >= windowStartMs && t <= windowEndMs && !exdateDays.has(base.isoDay) ? [base] : [];
  }

  const interval = Math.max(1, Number.parseInt(parts.INTERVAL || '1', 10) || 1);
  const maxCount = parts.COUNT ? Math.max(1, Number.parseInt(parts.COUNT, 10) || 1) : 400;
  let untilMs = windowEndMs;
  if (parts.UNTIL) {
    const parsedUntil = parseIcsDateValue(parts.UNTIL, '');
    if (parsedUntil) {
      untilMs = Math.min(untilMs, parsedUntil.dateObj.getTime());
    }
  }

  const results: ParsedDtStart[] = [];
  const cursor = new Date(base.dateObj.getTime());

  for (let i = 0; i < maxCount && i < 600; i += 1) {
    const curMs = cursor.getTime();
    if (curMs > untilMs || curMs > windowEndMs) break;

    if (curMs >= windowStartMs) {
      const sp = base.allDay
        ? {
            isoDay: cursor.toISOString().slice(0, 10),
            timeLabel: undefined,
          }
        : formatDateInSaoPaulo(cursor);

      if (!exdateDays.has(sp.isoDay)) {
        results.push({
          dateObj: new Date(curMs),
          isoDay: sp.isoDay,
          timeLabel: base.allDay ? undefined : base.timeLabel || sp.timeLabel,
          allDay: base.allDay,
        });
      }
    }

    if (freq === 'DAILY') cursor.setUTCDate(cursor.getUTCDate() + interval);
    else if (freq === 'WEEKLY') cursor.setUTCDate(cursor.getUTCDate() + 7 * interval);
    else if (freq === 'MONTHLY') cursor.setUTCMonth(cursor.getUTCMonth() + interval);
    else if (freq === 'YEARLY') cursor.setUTCFullYear(cursor.getUTCFullYear() + interval);
  }

  return results;
}

/**
 * Faz o parse de um feed iCalendar (.ics) do Google Agenda e devolve os eventos
 * dentro da janela de `-maxPastDays` até `+maxFutureDays`.
 */
export function parseGoogleCalendarIcs(
  rawIcs: string,
  now: Date = new Date(),
  maxPastDays = 3,
  maxFutureDays = 180,
): GoogleCalendarEventDto[] {
  const lines = unfoldIcsLines(rawIcs);
  const windowStartMs = now.getTime() - maxPastDays * MS_PER_DAY;
  const windowEndMs = now.getTime() + maxFutureDays * MS_PER_DAY;

  const events: GoogleCalendarEventDto[] = [];
  let inEvent = false;
  let uid = '';
  let summary = '';
  let status = '';
  let location = '';
  let dtStart: ParsedDtStart | null = null;
  let rrule: string | undefined;
  let exdateDays = new Set<string>();

  const flushEvent = () => {
    if (!dtStart || !summary || status === 'CANCELLED') return;
    const occurrences = expandSimpleOccurrences(dtStart, rrule, exdateDays, windowStartMs, windowEndMs);
    for (const occ of occurrences) {
      const cleanUid = (uid || summary).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'evt';
      events.push({
        id: `gcal-${cleanUid}-${occ.isoDay}`,
        date: occ.isoDay,
        ...(occ.timeLabel ? { timeLabel: occ.timeLabel } : {}),
        allDay: occ.allDay,
        title: summary.slice(0, 180),
        ...(location ? { location: location.slice(0, 160) } : {}),
        startIso: occ.dateObj.toISOString(),
      });
    }
  };

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      inEvent = true;
      uid = '';
      summary = '';
      status = '';
      location = '';
      dtStart = null;
      rrule = undefined;
      exdateDays = new Set<string>();
      continue;
    }
    if (line === 'END:VEVENT') {
      if (inEvent) flushEvent();
      inEvent = false;
      continue;
    }
    if (!inEvent) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const propHead = line.slice(0, colonIdx);
    const propVal = line.slice(colonIdx + 1);
    const semiIdx = propHead.indexOf(';');
    const propName = (semiIdx >= 0 ? propHead.slice(0, semiIdx) : propHead).toUpperCase();
    const propParams = semiIdx >= 0 ? propHead.slice(semiIdx + 1) : '';

    if (propName === 'UID') uid = propVal.trim();
    else if (propName === 'SUMMARY') summary = unescapeIcsText(propVal);
    else if (propName === 'STATUS') status = propVal.trim().toUpperCase();
    else if (propName === 'LOCATION') location = unescapeIcsText(propVal);
    else if (propName === 'DTSTART') dtStart = parseIcsDateValue(propVal, propParams);
    else if (propName === 'RRULE') rrule = propVal.trim();
    else if (propName === 'EXDATE') {
      for (const piece of propVal.split(',')) {
        const parsedEx = parseIcsDateValue(piece, propParams);
        if (parsedEx) exdateDays.add(parsedEx.isoDay);
      }
    }
  }

  // Remove duplicatas por id e ordena cronologicamente
  const seen = new Set<string>();
  return events
    .filter((ev) => {
      if (seen.has(ev.id)) return false;
      seen.add(ev.id);
      return true;
    })
    .sort((a, b) => a.startIso.localeCompare(b.startIso) || a.title.localeCompare(b.title, 'pt-BR'));
}

export async function fetchCambluGoogleCalendarEvents(now: Date = new Date()): Promise<GoogleCalendarEventDto[]> {
  const nowMs = now.getTime();
  if (icsCache && nowMs - icsCache.fetchedAtMs < CACHE_TTL_MS) {
    return parseGoogleCalendarIcs(icsCache.rawIcs, now);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 9000);
  try {
    const resp = await fetch(CAMBLU_GOOGLE_CALENDAR_ICS_URL, {
      signal: controller.signal,
      redirect: 'error',
      headers: { Accept: 'text/calendar, text/plain;q=0.9' },
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ao consultar Google Agenda público.`);
    }
    const rawIcs = await resp.text();
    if (rawIcs.length > 5_000_000) {
      throw new Error('Feed ICS excede o tamanho máximo permitido (5 MB).');
    }
    icsCache = { fetchedAtMs: nowMs, rawIcs };
    return parseGoogleCalendarIcs(rawIcs, now);
  } finally {
    clearTimeout(timeoutId);
  }
}
