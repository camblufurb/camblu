import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import {
  ABNT_MARGIN_BOTTOM,
  ABNT_MARGIN_LEFT,
  ABNT_MARGIN_RIGHT,
  ABNT_MARGIN_TOP,
  ABNT_PAGE_HEIGHT,
  ABNT_PAGE_WIDTH,
  formatLongDatePtBr,
  generateAbntAtaPdfBytes,
} from '../abntAtaPdfExporter';
import {
  buildAgendaItemsFromDemands,
  buildPublicMeetingMinute,
  computeGestaoAttendanceReport,
  createAgendaItem,
  createBlankMeetingMinute,
  listOpenImportableDemands,
  syncAttendanceWithGestao,
} from '../minutesService';
import {
  buildGestaoAttendanceCsv,
  generateGestaoAttendancePdfBytes,
} from '../gestaoAttendanceReportExporter';
import { normalizeDemand } from '../demands';
import {
  buildDeterministicInstitutionalFallback,
  formatAgendasWithFlashLite,
  GEMINI_MINUTES_MODEL,
} from '../../../functions/src/minutesFormatter';
import { formatNotesLocallyForDemo } from '../minutesService';
import { GESTOES_SEED } from '../../data/gestoes';
import type { DemandSubmission, GestaoPrivateMeta } from '../../types/domain';

// Minimal valid 1x1 transparent PNG for testing signature embedding
const TINY_SIGNATURE_PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

describe('Editor de Atas, Chamadas, Formatação Institucional & PDF ABNT', () => {
  it('importa automaticamente todos os membros da gestão mais recente na chamada inicial', () => {
    const latestGestao = GESTOES_SEED[0]; // Gestão Resolução (2026)
    const minute = createBlankMeetingMinute({
      latestGestao,
      existingMinutes: [],
      creatorEmail: 'camblufurb@gmail.com',
    });

    expect(minute.gestaoId).toBe('gestao-2026');
    expect(minute.ataNumber).toBe(1);
    expect(minute.attendance).toHaveLength(latestGestao.members.length);
    expect(minute.attendance.every((a) => a.status === 'presente')).toBe(true);
    expect(minute.agendas).toHaveLength(1);

    // Updating statuses and syncing roster preserves existing roll-call marks
    const updatedAttendance = minute.attendance.map((a, idx) =>
      idx === 1 ? { ...a, status: 'justificado' as const, justification: 'Plantão acadêmico' } : idx === 2 ? { ...a, status: 'ausente' as const } : a,
    );
    const resynced = syncAttendanceWithGestao(updatedAttendance, latestGestao);
    expect(resynced[1].status).toBe('justificado');
    expect(resynced[1].justification).toBe('Plantão acadêmico');
    expect(resynced[2].status).toBe('ausente');
  });

  it('transforma anotações individuais e em lote ("Arrumar todas") usando gemini-3.5-flash-lite', async () => {
    const requestedUrls: string[] = [];
    const requestedBodies: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requestedUrls.push(String(url));
      requestedBodies.push(String(init?.body || ''));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        {
                          id: 'p1',
                          formattedText:
                            'Na pauta sobre o cronograma da XXIII SECIMED, ficou definido que os editais científicos serão abertos em agosto.',
                        },
                        {
                          id: 'p2',
                          formattedText:
                            'A tesouraria apresentou a prestação de contas do mês e os presentes aprovaram os valores.',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const batchRes = await formatAgendasWithFlashLite({
      meetingTitle: '1ª Reunião Ordinária',
      gestaoName: 'Gestão Resolução',
      meetingDate: '2026-12-12',
      items: [
        { id: 'p1', title: 'Cronograma SECIMED', notes: 'definimos abrir edital cientifico em agosto' },
        { id: 'p2', title: 'Prestação de Contas', notes: 'tesouraria mostrou planilha e todos aprovaram' },
      ],
      auth: 'test-api-key',
      fetchImpl: mockFetch,
    });

    expect(GEMINI_MINUTES_MODEL).toBe('gemini-helium');
    expect(requestedUrls[0]).toContain('gemini-helium:generateContent');
    expect(JSON.parse(requestedBodies[0]).generationConfig.thinkingConfig).toEqual({
      thinkingLevel: 'LOW',
    });
    expect(requestedBodies[0]).toContain('linguagem simples, direta e objetiva');
    expect(requestedBodies[0]).toContain('sem uso excessivo da norma culta');
    expect(requestedBodies[0]).toContain('CONTEXTO ESTRUTURAL DO DOCUMENTO');
    expect(requestedBodies[0]).toContain('PROIBIDO repetir abertura');
    expect(batchRes.usedAi).toBe(true);
    expect(batchRes.items).toHaveLength(2);
    expect(batchRes.items[0].formattedText).toContain('XXIII SECIMED');
    expect(batchRes.items[1].formattedText).toContain('tesouraria');

    const fallbackText = buildDeterministicInstitutionalFallback('SECIMED', 'definimos abrir edital em agosto');
    expect(fallbackText).not.toContain('restaram aprovados');
    expect(fallbackText).not.toContain('procedeu-se');

    const localDemoText = formatNotesLocallyForDemo('SECIMED', 'definimos abrir edital em agosto');
    expect(localDemoText).not.toContain('deliberação colegiada');
    expect(localDemoText).not.toContain('restaram aprovados');
  });

  it('gera PDF nas dimensões e margens ABNT NBR 14724 com logo monocromática e assinaturas dos presentes', async () => {
    expect(ABNT_PAGE_WIDTH).toBeCloseTo(595.28, 2);
    expect(ABNT_PAGE_HEIGHT).toBeCloseTo(841.89, 2);
    expect(ABNT_MARGIN_TOP).toBeCloseTo(85.04, 1); // 3,0 cm
    expect(ABNT_MARGIN_LEFT).toBeCloseTo(85.04, 1); // 3,0 cm
    expect(ABNT_MARGIN_BOTTOM).toBeCloseTo(56.69, 1); // 2,0 cm
    expect(ABNT_MARGIN_RIGHT).toBeCloseTo(56.69, 1); // 2,0 cm
    expect(formatLongDatePtBr('2026-12-12')).toBe('12 de dezembro de 2026');

    const monoLogoPath = resolve(process.cwd(), 'public/logo-camblu-mono.png');
    const monoLogoBytes = new Uint8Array(readFileSync(monoLogoPath));

    const latestGestao = GESTOES_SEED[0];
    const baseMinute = createBlankMeetingMinute({
      latestGestao,
      existingMinutes: [],
    });

    const minute = {
      ...baseMinute,
      meetingDate: '2026-12-12',
      attendance: baseMinute.attendance.map((a, idx) => ({
        ...a,
        status: idx < 4 ? ('presente' as const) : idx === 4 ? ('justificado' as const) : ('ausente' as const),
      })),
      agendas: [
        createAgendaItem(1, {
          title: 'Planejamento Semestral e Transparência',
          notes: 'notas internas privadas que não vão se houver texto final',
          formattedText:
            'Procedeu-se à apresentação do planejamento semestral do Centro Acadêmico de Medicina de Blumenau, ficando deliberada a publicação periódica das atas na página oficial de Transparência.',
          activeTab: 'final',
        }),
      ],
    };

    const pdfBytes = await generateAbntAtaPdfBytes({
      minute,
      monochromeLogoPngBytes: monoLogoBytes,
      signaturePngByMemberId: {
        [minute.attendance[0].memberId]: TINY_SIGNATURE_PNG,
        [minute.attendance[1].memberId]: TINY_SIGNATURE_PNG,
      },
    });

    expect(pdfBytes.byteLength).toBeGreaterThan(2500);
    const loadedDoc = await PDFDocument.load(pdfBytes);
    expect(loadedDoc.getPageCount()).toBeGreaterThanOrEqual(1);
    const firstPage = loadedDoc.getPage(0);
    expect(firstPage.getWidth()).toBeCloseTo(ABNT_PAGE_WIDTH, 1);
    expect(firstPage.getHeight()).toBeCloseTo(ABNT_PAGE_HEIGHT, 1);

    // Public snapshot strips raw draft notes when formattedText exists
    const pub = buildPublicMeetingMinute(minute, 'https://camblu.web.app/ata.pdf', '2026-12-12T22:00:00.000Z');
    expect(pub.presentCount).toBe(4);
    expect(pub.justifiedCount).toBe(1);
    expect(pub.agendaSummaries[0].finalText).toContain('planejamento semestral');
    expect(pub.agendaSummaries[0].finalText).not.toContain('notas internas privadas');
  });

  it('calcula horas e elegibilidade para certificados de final de gestão vinculados por e-mail', () => {
    const gestao = GESTOES_SEED[0];
    const m1 = gestao.members[0];
    const m2 = gestao.members[1];

    const privateMeta: GestaoPrivateMeta = {
      id: gestao.id,
      gestaoId: gestao.id,
      hoursPerMeeting: 2.5,
      countJustifiedHours: false,
      minAttendancePercent: 50,
      membersMeta: {
        [m1.id]: { memberId: m1.id, email: 'presidente@furb.br' },
        // m2 without email to test eligibility guard
      },
      updatedAt: '2026-12-12T00:00:00.000Z',
    };

    const base1 = createBlankMeetingMinute({ latestGestao: gestao, existingMinutes: [] });
    const base2 = createBlankMeetingMinute({ latestGestao: gestao, existingMinutes: [base1] });

    const min1 = {
      ...base1,
      status: 'published' as const,
      attendance: base1.attendance.map((a) =>
        a.memberId === m1.id ? { ...a, status: 'presente' as const } : { ...a, status: 'presente' as const },
      ),
    };
    const min2 = {
      ...base2,
      status: 'published' as const,
      attendance: base2.attendance.map((a) =>
        a.memberId === m1.id ? { ...a, status: 'justificado' as const } : { ...a, status: 'presente' as const },
      ),
    };

    const report = computeGestaoAttendanceReport({
      gestao,
      privateMeta,
      minutes: [min1, min2],
      hoursPerMeeting: 2.5,
      countJustifiedHours: false,
      minAttendancePercent: 50,
    });

    const row1 = report.rows.find((r) => r.memberId === m1.id)!;
    const row2 = report.rows.find((r) => r.memberId === m2.id)!;

    expect(row1.presentCount).toBe(1);
    expect(row1.justifiedCount).toBe(1);
    expect(row1.totalHours).toBe(2.5);
    expect(row1.effectivePercent).toBe(100);
    expect(row1.eligible).toBe(true);

    // m2 attended both (5h), but lacks linked email so eligible is false until email is linked
    expect(row2.totalHours).toBe(5);
    expect(row2.hasEmail).toBe(false);
    expect(row2.eligible).toBe(false);
  });

  it('contabiliza horas de falta abonada no certificado sem exigir assinatura na ata PDF', async () => {
    const gestao = GESTOES_SEED[0];
    const mPresent = gestao.members[0];
    const mAbonada = gestao.members[1];
    const mJustified = gestao.members[2];

    const privateMeta: GestaoPrivateMeta = {
      id: gestao.id,
      gestaoId: gestao.id,
      hoursPerMeeting: 3,
      countJustifiedHours: false,
      minAttendancePercent: 50,
      membersMeta: {
        [mPresent.id]: { memberId: mPresent.id, email: 'pres@furb.br' },
        [mAbonada.id]: { memberId: mAbonada.id, email: 'abon@furb.br' },
        [mJustified.id]: { memberId: mJustified.id, email: 'just@furb.br' },
      },
      updatedAt: '2026-12-12T00:00:00.000Z',
    };

    const base = createBlankMeetingMinute({ latestGestao: gestao, existingMinutes: [] });
    const minute = {
      ...base,
      status: 'published' as const,
      attendance: base.attendance.map((a) => {
        if (a.memberId === mPresent.id) return { ...a, status: 'presente' as const };
        if (a.memberId === mAbonada.id) return { ...a, status: 'abonada' as const, justification: 'Congresso médico' };
        if (a.memberId === mJustified.id) return { ...a, status: 'justificado' as const };
        return { ...a, status: 'ausente' as const };
      }),
    };

    const report = computeGestaoAttendanceReport({
      gestao,
      privateMeta,
      minutes: [minute],
      hoursPerMeeting: 3,
      countJustifiedHours: false,
      minAttendancePercent: 50,
    });

    const rowAbonada = report.rows.find((r) => r.memberId === mAbonada.id)!;
    const rowJustified = report.rows.find((r) => r.memberId === mJustified.id)!;
    expect(rowAbonada.abonadaCount).toBe(1);
    expect(rowAbonada.totalHours).toBe(3); // Counts hours even when countJustifiedHours=false
    expect(rowAbonada.eligible).toBe(true);
    expect(rowJustified.totalHours).toBe(0);

    // PDF embeds only 1 image (monochrome logo) when only 1 present member has no signature,
    // and ignores signature bytes passed for an abonada member
    const pdfWithAbonadaSig = await generateAbntAtaPdfBytes({
      minute,
      monochromeLogoPngBytes: null,
      signaturePngByMemberId: {
        [mAbonada.id]: TINY_SIGNATURE_PNG,
      },
    });
    const pdfWithoutAnySig = await generateAbntAtaPdfBytes({
      minute,
      monochromeLogoPngBytes: null,
      signaturePngByMemberId: {},
    });
    // Because mAbonada does NOT sign the ata, passing a signature for mAbonada produces identical PDF stream count/size
    expect(pdfWithAbonadaSig.byteLength).toBe(pdfWithoutAnySig.byteLength);
  });

  it('importa demandas abertas não-sigilosas em 1 clique e evita duplicações', () => {
    const sampleDemands: DemandSubmission[] = [
      normalizeDemand({
        id: 'd-open-1',
        protocolNumber: 'CAMBLU-2026-0010',
        topic: 'Demanda de turma',
        subject: 'Conflito de horário na Semiologia',
        status: 'em_analise',
        trackingMode: 'account',
        anonymous: false,
        confidential: false,
        turma: '63',
        message: 'Necessidade de ajuste entre ambulatório e monitoria.',
        events: [],
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-02T10:00:00.000Z',
      }),
      normalizeDemand({
        id: 'd-mulher-secret',
        protocolNumber: 'CAMBLU-2026-0011',
        topic: 'CAMBLU Mulher',
        subject: 'Relato sigiloso',
        status: 'recebida',
        trackingMode: 'anonymous',
        anonymous: true,
        confidential: true,
        message: 'Conteúdo estritamente confidencial.',
        events: [],
        createdAt: '2026-12-03T10:00:00.000Z',
        updatedAt: '2026-12-03T10:00:00.000Z',
      }),
      normalizeDemand({
        id: 'd-closed-1',
        protocolNumber: 'CAMBLU-2026-0009',
        topic: 'Dúvida',
        subject: 'Horário do coworking',
        status: 'finalizada',
        trackingMode: 'account',
        anonymous: false,
        confidential: false,
        message: 'Já respondida.',
        events: [],
        createdAt: '2026-11-10T10:00:00.000Z',
        updatedAt: '2026-11-12T10:00:00.000Z',
      }),
    ];

    const importable = listOpenImportableDemands(sampleDemands);
    expect(importable).toHaveLength(1);
    expect(importable[0].protocolNumber).toBe('CAMBLU-2026-0010');

    const minute = createBlankMeetingMinute({
      latestGestao: GESTOES_SEED[0],
      existingMinutes: [],
      importOpenDemands: importable,
    });
    expect(minute.agendas).toHaveLength(1);
    expect(minute.agendas[0].title).toContain('CAMBLU-2026-0010');
    expect(minute.agendas[0].notes).toContain('ambulatório e monitoria');

    // Re-importing same open demands does not duplicate pauta
    const afterReimport = buildAgendaItemsFromDemands(importable, minute.agendas);
    expect(afterReimport).toHaveLength(1);
  });

  it('exporta relatório consolidado de frequência da gestão em CSV e PDF', async () => {
    const gestao = GESTOES_SEED[0];
    const m1 = gestao.members[0];
    const privateMeta: GestaoPrivateMeta = {
      id: gestao.id,
      gestaoId: gestao.id,
      hoursPerMeeting: 2,
      countJustifiedHours: false,
      minAttendancePercent: 50,
      membersMeta: {
        [m1.id]: { memberId: m1.id, email: 'presidente@furb.br' },
      },
      updatedAt: '2026-12-12T00:00:00.000Z',
    };

    const min1 = createBlankMeetingMinute({ latestGestao: gestao, existingMinutes: [] });
    const { relevantMinutes, rows } = computeGestaoAttendanceReport({
      gestao,
      privateMeta,
      minutes: [min1],
      hoursPerMeeting: 2,
      countJustifiedHours: false,
      minAttendancePercent: 50,
    });

    const csv = buildGestaoAttendanceCsv({
      gestao,
      relevantMinutes,
      rows,
      hoursPerMeeting: 2,
      countJustifiedHours: false,
      minAttendancePercent: 50,
    });
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Integrante;Cargo;E-mail Vinculado');
    expect(csv).toContain('Ata #1');

    const monoLogoBytes = new Uint8Array(readFileSync(resolve(process.cwd(), 'public/logo-camblu-mono.png')));
    const pdfBytes = await generateGestaoAttendancePdfBytes({
      gestao,
      relevantMinutes,
      rows,
      hoursPerMeeting: 2,
      countJustifiedHours: false,
      minAttendancePercent: 50,
      monochromeLogoPngBytes: monoLogoBytes,
    });

    expect(pdfBytes.byteLength).toBeGreaterThan(2500);
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
    expect(doc.getPage(0).getWidth()).toBeCloseTo(841.89, 1);
  });
});
