import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { formatShortDatePtBr, toWinAnsiSafeAbnt } from './abntAtaPdfExporter';
import { MEETING_TYPE_LABELS, type MemberTermAttendanceReport } from './minutesService';
import type { GestaoTerm, MeetingMinute } from '../types/domain';

export interface GestaoAttendanceExportParams {
  gestao: GestaoTerm;
  relevantMinutes: MeetingMinute[];
  rows: MemberTermAttendanceReport[];
  hoursPerMeeting: number;
  countJustifiedHours: boolean;
  minAttendancePercent: number;
  monochromeLogoPngBytes?: Uint8Array | null;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[;"\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Gera um relatório CSV com BOM UTF-8 separado por ponto e vírgula (pronto para Excel em PT-BR)
 * com os totais consolidados de presença da gestão e colunas por reunião para cada integrante.
 */
export function buildGestaoAttendanceCsv(params: GestaoAttendanceExportParams): string {
  const {
    gestao,
    relevantMinutes,
    rows,
    hoursPerMeeting,
    countJustifiedHours,
    minAttendancePercent,
  } = params;

  const sortedMinutes = [...relevantMinutes].sort((a, b) => {
    const byDate = (a.meetingDate || '').localeCompare(b.meetingDate || '');
    if (byDate !== 0) return byDate;
    return (a.ataNumber || 0) - (b.ataNumber || 0);
  });

  const meetingHeaders = sortedMinutes.map(
    (m) => `Ata #${m.ataNumber} (${formatShortDatePtBr(m.meetingDate)})`,
  );

  const lines: string[] = [
    [
      'Gestão',
      `${gestao.chapaName} (${gestao.year})`,
      'Horas por reunião',
      String(hoursPerMeeting).replace('.', ','),
      'Justificadas somam horas',
      countJustifiedHours ? 'Sim' : 'Não',
      'Frequência mínima (%)',
      `${minAttendancePercent}%`,
    ]
      .map(escapeCsvCell)
      .join(';'),
    '',
    [
      'Integrante',
      'Cargo',
      'E-mail Vinculado',
      'Presenças (P)',
      'Abonadas (Ab)',
      'Justificadas (J)',
      'Ausências (F)',
      'Total Reuniões',
      'Frequência Efetiva (%)',
      'Total de Horas (h)',
      'Elegível p/ Certificado',
      ...meetingHeaders,
    ]
      .map(escapeCsvCell)
      .join(';'),
  ];

  for (const row of rows) {
    const perMeetingCells = sortedMinutes.map((m) => {
      const att = m.attendance.find((a) => a.memberId === row.memberId);
      if (!att || att.status === 'ausente') return 'Ausente';
      if (att.status === 'abonada') return 'Abonada';
      if (att.status === 'justificado') return 'Justificado';
      return 'Presente';
    });

    lines.push(
      [
        row.name,
        row.cargo,
        row.email || '(não vinculado)',
        row.presentCount,
        row.abonadaCount,
        row.justifiedCount,
        row.absentCount,
        row.totalMeetings,
        `${row.effectivePercent}%`,
        String(row.totalHours).replace('.', ','),
        row.eligible ? 'Sim' : 'Não',
        ...perMeetingCells,
      ]
        .map(escapeCsvCell)
        .join(';'),
    );
  }

  return `\uFEFF${lines.join('\r\n')}`;
}

async function fetchBrowserMonochromeLogo(): Promise<Uint8Array | null> {
  if (typeof fetch !== 'function' || typeof window === 'undefined') return null;
  try {
    const res = await fetch('/logo-camblu-mono.png');
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
  } catch {
    // Ignora falha ao carregar a logo
  }
  return null;
}

function fitTextToWidth(text: string, font: PDFFont, size: number, maxWidth: number): string {
  const safe = toWinAnsiSafeAbnt(text).replace(/\s+/g, ' ').trim();
  if (!safe) return '';
  if (font.widthOfTextAtSize(safe, size) <= maxWidth) return safe;
  let out = safe;
  while (out.length > 3 && font.widthOfTextAtSize(`${out}...`, size) > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}...`;
}

/**
 * Gera o relatório oficial consolidado de presença em PDF A4 paisagem (Times New Roman + brasão
 * monocromático do CAMBLU) para acompanhar a emissão dos certificados de fim de gestão.
 */
export async function generateGestaoAttendancePdfBytes(
  params: GestaoAttendanceExportParams,
): Promise<Uint8Array> {
  const {
    gestao,
    relevantMinutes,
    rows,
    hoursPerMeeting,
    countJustifiedHours,
    minAttendancePercent,
  } = params;

  const PAGE_W = 841.89; // A4 paisagem
  const PAGE_H = 595.28;
  const MARGIN = 44;
  const CONTENT_W = PAGE_W - MARGIN * 2;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Relatório Consolidado de Frequência — ${gestao.chapaName} (${gestao.year})`);
  pdfDoc.setAuthor('CAMBLU — Centro Acadêmico de Medicina de Blumenau (FURB)');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const fontBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const black = rgb(0.08, 0.1, 0.09);
  const muted = rgb(0.32, 0.37, 0.34);
  const forest = rgb(0.06, 0.2, 0.145);
  const headerBg = rgb(0.92, 0.95, 0.93);
  const zebraBg = rgb(0.97, 0.98, 0.975);
  const border = rgb(0.75, 0.8, 0.77);

  const logoBytes =
    params.monochromeLogoPngBytes !== undefined
      ? params.monochromeLogoPngBytes
      : await fetchBrowserMonochromeLogo();
  let embeddedLogo: PDFImage | null = null;
  if (logoBytes && logoBytes.length > 0) {
    try {
      embeddedLogo = await pdfDoc.embedPng(logoBytes);
    } catch {
      embeddedLogo = null;
    }
  }

  const pages: PDFPage[] = [];
  let page = pdfDoc.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  let y = PAGE_H - MARGIN;

  const ensureSpace = (needed: number, redrawTableHeader?: () => void) => {
    if (y - needed < MARGIN + 20) {
      page = pdfDoc.addPage([PAGE_W, PAGE_H]);
      pages.push(page);
      y = PAGE_H - MARGIN;
      if (redrawTableHeader) redrawTableHeader();
    }
  };

  // Cabeçalho com brasão monocromático do CAMBLU
  if (embeddedLogo) {
    const aspect = embeddedLogo.height / Math.max(1, embeddedLogo.width);
    const drawW = 46;
    const drawH = Math.min(48, drawW * aspect);
    page.drawImage(embeddedLogo, {
      x: MARGIN,
      y: y - drawH,
      width: drawW,
      height: drawH,
    });
  }

  const titleX = embeddedLogo ? MARGIN + 58 : MARGIN;
  page.drawText(
    toWinAnsiSafeAbnt('UNIVERSIDADE REGIONAL DE BLUMENAU (FURB) - CENTRO ACADÊMICO DE MEDICINA (CAMBLU)'),
    { x: titleX, y: y - 13, size: 10, font: fontBold, color: forest },
  );
  page.drawText(
    toWinAnsiSafeAbnt(`RELATÓRIO CONSOLIDADO DE FREQUÊNCIA DA GESTÃO — ${gestao.chapaName.toUpperCase()} (${gestao.year})`),
    { x: titleX, y: y - 28, size: 13, font: fontBold, color: black },
  );
  page.drawText(
    toWinAnsiSafeAbnt(
      `Reuniões contabilizadas: ${relevantMinutes.length} | Carga horária/reunião: ${hoursPerMeeting}h | Frequência mínima: ${minAttendancePercent}% | Justificadas somam horas: ${countJustifiedHours ? 'Sim' : 'Não'}`,
    ),
    { x: titleX, y: y - 42, size: 9.5, font: fontRegular, color: muted },
  );

  y -= 56;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE_W - MARGIN, y },
    thickness: 0.9,
    color: forest,
  });
  y -= 16;

  // Faixa de resumo
  const eligibleCount = rows.filter((r) => r.eligible).length;
  const totalCertHours = rows.filter((r) => r.eligible).reduce((sum, r) => sum + r.totalHours, 0);
  page.drawText(
    toWinAnsiSafeAbnt(
      `Resumo: ${rows.length} integrante(s) na gestão · ${eligibleCount} elegível(eis) ao certificado · ${Math.round(totalCertHours * 100) / 100}h totais computadas · Emitido em ${new Date().toLocaleString('pt-BR')}`,
    ),
    { x: MARGIN, y, size: 9.5, font: fontBold, color: black },
  );
  y -= 16;

  // Colunas da tabela (largura total = 753,89 pt)
  const cols = [
    { key: 'name', label: 'Integrante', w: 154, align: 'left' as const },
    { key: 'cargo', label: 'Cargo na Gestão', w: 144, align: 'left' as const },
    { key: 'email', label: 'E-mail Vinculado', w: 158, align: 'left' as const },
    { key: 'counts', label: 'P / Ab / J / F', w: 82, align: 'center' as const },
    { key: 'freq', label: 'Freq.', w: 46, align: 'center' as const },
    { key: 'hours', label: 'Horas', w: 54, align: 'right' as const },
    { key: 'status', label: 'Situação', w: CONTENT_W - (154 + 144 + 158 + 82 + 46 + 54), align: 'center' as const },
  ];

  const drawMemberTableHeader = () => {
    const rowH = 22;
    page.drawRectangle({
      x: MARGIN,
      y: y - rowH,
      width: CONTENT_W,
      height: rowH,
      color: headerBg,
      borderColor: border,
      borderWidth: 0.7,
    });
    let cx = MARGIN;
    for (const col of cols) {
      const txt = toWinAnsiSafeAbnt(col.label);
      const tw = fontBold.widthOfTextAtSize(txt, 9);
      const tx =
        col.align === 'center'
          ? cx + (col.w - tw) / 2
          : col.align === 'right'
            ? cx + col.w - tw - 6
            : cx + 6;
      page.drawText(txt, { x: tx, y: y - 14.5, size: 9, font: fontBold, color: forest });
      cx += col.w;
    }
    y -= rowH;
  };

  drawMemberTableHeader();

  rows.forEach((row, idx) => {
    const rowH = 20;
    ensureSpace(rowH + 6, drawMemberTableHeader);
    page.drawRectangle({
      x: MARGIN,
      y: y - rowH,
      width: CONTENT_W,
      height: rowH,
      color: idx % 2 === 1 ? zebraBg : rgb(1, 1, 1),
      borderColor: border,
      borderWidth: 0.5,
    });

    const cellValues: Record<string, string> = {
      name: row.name,
      cargo: row.cargo,
      email: row.email || '(não vinculado)',
      counts: `${row.presentCount} / ${row.abonadaCount} / ${row.justifiedCount} / ${row.absentCount}`,
      freq: `${row.effectivePercent}%`,
      hours: `${row.totalHours}h`,
      status: row.eligible ? 'Elegível' : row.hasEmail ? 'Abaixo mín.' : 'Sem e-mail',
    };

    let cx = MARGIN;
    for (const col of cols) {
      const rawVal = cellValues[col.key] || '';
      const font = col.key === 'name' || col.key === 'hours' ? fontBold : fontRegular;
      const fitted = fitTextToWidth(rawVal, font, 8.8, col.w - 10);
      const tw = font.widthOfTextAtSize(fitted, 8.8);
      const tx =
        col.align === 'center'
          ? cx + Math.max(4, (col.w - tw) / 2)
          : col.align === 'right'
            ? cx + col.w - tw - 6
            : cx + 6;
      page.drawText(fitted, { x: tx, y: y - 13.5, size: 8.8, font, color: black });
      cx += col.w;
    }
    y -= rowH;
  });

  // Resumo do índice de reuniões
  const sortedMinutes = [...relevantMinutes].sort((a, b) => {
    const byDate = (a.meetingDate || '').localeCompare(b.meetingDate || '');
    if (byDate !== 0) return byDate;
    return (a.ataNumber || 0) - (b.ataNumber || 0);
  });

  if (sortedMinutes.length > 0) {
    y -= 18;
    ensureSpace(48);
    page.drawText(toWinAnsiSafeAbnt('REUNIÕES CONTABILIZADAS NESTE RELATÓRIO'), {
      x: MARGIN,
      y,
      size: 10.5,
      font: fontBold,
      color: forest,
    });
    y -= 14;

    for (const m of sortedMinutes) {
      ensureSpace(16);
      const pres = m.attendance.filter((a) => a.status === 'presente').length;
      const abon = m.attendance.filter((a) => a.status === 'abonada').length;
      const just = m.attendance.filter((a) => a.status === 'justificado').length;
      const abs = m.attendance.filter((a) => a.status === 'ausente').length;
      const line = fitTextToWidth(
        `Ata nº ${m.ataNumber} (${formatShortDatePtBr(m.meetingDate)} · ${MEETING_TYPE_LABELS[m.meetingType]}) — ${m.title} | Presentes: ${pres}, Abonadas: ${abon}, Justificados: ${just}, Ausentes: ${abs}`,
        fontRegular,
        9,
        CONTENT_W,
      );
      page.drawText(line, { x: MARGIN, y, size: 9, font: fontRegular, color: black });
      y -= 13.5;
    }
  }

  // Numeração de páginas no rodapé
  pages.forEach((p, idx) => {
    const label = toWinAnsiSafeAbnt(`CAMBLU · Medicina FURB — Página ${idx + 1} de ${pages.length}`);
    const w = fontRegular.widthOfTextAtSize(label, 8.5);
    p.drawText(label, {
      x: PAGE_W - MARGIN - w,
      y: 22,
      size: 8.5,
      font: fontRegular,
      color: muted,
    });
  });

  return pdfDoc.save();
}
