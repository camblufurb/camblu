import { describe, expect, it } from 'vitest';
import { buildCalendarMilestones, buildUpcomingCalendarDates } from '../calendarMilestones';
import { parseGoogleCalendarIcs } from '../../../functions/src/googleCalendar';

describe('calendarMilestones', () => {
  it('hides milestones older than or equal to 3 days and sorts remaining from closest to farthest', () => {
    const now = new Date(2026, 10, 18, 12, 0, 0); // 2026-11-18 local

    const events = [
      { id: 'old-4', slug: 'old-4', title: 'Evento 4 dias atras', startAt: '2026-11-14T18:00:00-03:00', published: true },
      { id: 'old-3', slug: 'old-3', title: 'Evento exatamente 3 dias atras', startAt: '2026-11-15T18:00:00-03:00', published: true },
      { id: 'old-2', slug: 'old-2', title: 'Evento 2 dias atras', startAt: '2026-11-16T18:00:00-03:00', published: true },
      { id: 'today', slug: 'today', title: 'Evento hoje', startAt: '2026-11-18T19:00:00-03:00', published: true },
      { id: 'far', slug: 'far', title: 'Evento distante', startAt: '2026-12-05T19:00:00-03:00', published: true },
      { id: 'draft', slug: 'draft', title: 'Rascunho', startAt: '2026-11-19T19:00:00-03:00', published: false },
    ];

    const editais = [
      { id: 'ed-old', title: 'Edital antigo', program: 'Eleições', deadline: '2026-11-06' },
      { id: 'ed-tomorrow', title: 'Edital amanhã', program: 'E-PAF', deadline: '2026-11-19' },
      { id: 'ed-yesterday', title: 'Edital ontem', program: 'E-PAATC', deadline: '2026-11-17' },
    ];

    const items = buildCalendarMilestones(events, editais, now, 3);

    expect(items.map((i) => i.id)).toEqual([
      'today',        // 0 dias
      'ed-tomorrow',  // +1 dia (empate com -1, futuro antes)
      'ed-yesterday', // -1 dia
      'old-2',        // -2 dias
      'far',          // +17 dias
    ]);
    expect(items[0].relativeLabel).toBe('Hoje');
    expect(items[1].relativeLabel).toBe('Amanhã');
    expect(items[2].relativeLabel).toBe('Ontem');
    expect(items[3].relativeLabel).toBe('Há 2 dias');
    expect(items[4].relativeLabel).toBe('Em 17 dias');
  });

  it('merges Google Calendar events with portal milestones, prioritizes portal milestones on ties and deduplicates same-day identical titles', () => {
    const now = new Date(2026, 11, 17, 12, 0, 0); // 2026-12-17 local

    const events = [
      { id: 'evt-portal', slug: 'secimed', title: 'Simpósio CAMBLU', startAt: '2026-12-18T19:00:00-03:00', published: true },
    ];
    const editais = [
      { id: 'ed-1', title: 'Edital Monitoria', program: 'Acadêmico', deadline: '2026-12-20' },
    ];
    const googleEvents = [
      { id: 'gcal-today', date: '2026-12-17', timeLabel: '12:30', title: 'Lançamento camblu.org' },
      { id: 'gcal-dup', date: '2026-12-18', timeLabel: '19:00', title: 'Simposio CAMBLU' }, // duplicata do portal
      { id: 'gcal-dermato', date: '2026-12-18', timeLabel: '16:00', title: 'Liga de dermato', location: 'Bloco J' },
      { id: 'gcal-old', date: '2026-12-10', timeLabel: '10:00', title: 'Evento passado' },
    ];

    const merged = buildUpcomingCalendarDates(events, editais, googleEvents, now, 3);
    expect(merged.map((i) => ({ id: i.id, source: i.source }))).toEqual([
      { id: 'gcal-today', source: 'google' },   // Hoje (0d)
      { id: 'evt-portal', source: 'portal' },   // Amanhã (+1d) — marco do portal primeiro
      { id: 'gcal-dermato', source: 'google' }, // Amanhã (+1d) — Google Agenda depois
      { id: 'ed-1', source: 'portal' },         // Em 3 dias (+3d)
    ]);
    expect(merged[2].location).toBe('Bloco J');
  });

  it('parses Google Calendar ICS feed with UTC timestamps, all-day dates, folded lines and ignores cancelled events', () => {
    const sampleIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:launch@google.com',
      'DTSTART:20261217T153000Z',
      'STATUS:CONFIRMED',
      'SUMMARY:Lançamento camblu.org\\, versão',
      '  oficial',
      'LOCATION:Bloco J\\, Sala 101',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:allday@google.com',
      'DTSTART;VALUE=DATE:20261219',
      'STATUS:CONFIRMED',
      'SUMMARY:Recesso Acadêmico',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:cancelled@google.com',
      'DTSTART:20261218T190000Z',
      'STATUS:CANCELLED',
      'SUMMARY:Evento Cancelado',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const now = new Date('2026-12-17T15:00:00Z');
    const parsed = parseGoogleCalendarIcs(sampleIcs, now, 3, 30);

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      date: '2026-12-17',
      timeLabel: '12:30',
      allDay: false,
      title: 'Lançamento camblu.org, versão oficial',
      location: 'Bloco J, Sala 101',
    });
    expect(parsed[1]).toMatchObject({
      date: '2026-12-19',
      allDay: true,
      title: 'Recesso Acadêmico',
    });
  });
});
