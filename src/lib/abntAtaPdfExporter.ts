import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { MEETING_TYPE_LABELS, resolveAgendaEffectiveText } from './minutesService';
import type { MeetingMinute } from '../types/domain';

// ============================================================================
// Normas ABNT NBR 14724 — Papel A4 Retrato (210mm x 297mm)
// 1 cm = 28.3464567 pt
// Margem Superior: 3,0 cm (85.04 pt) | Margem Esquerda: 3,0 cm (85.04 pt)
// Margem Inferior: 2,0 cm (56.69 pt) | Margem Direita:  2,0 cm (56.69 pt)
// Fonte: Times New Roman 12 pt (corpo, entrelinha 1,5 = 18 pt, recuo 1,25 cm = 35.43 pt, justificado)
// Fonte menor (10 pt, entrelinha simples): cabeçalho secundário, paginação e legendas de assinatura
// ============================================================================

export const ABNT_PAGE_WIDTH = 595.28;
export const ABNT_PAGE_HEIGHT = 841.89;
export const ABNT_MARGIN_TOP = 85.04; // 3.0 cm
export const ABNT_MARGIN_LEFT = 85.04; // 3.0 cm
export const ABNT_MARGIN_BOTTOM = 56.69; // 2.0 cm
export const ABNT_MARGIN_RIGHT = 56.69; // 2.0 cm
export const ABNT_CONTENT_WIDTH = ABNT_PAGE_WIDTH - ABNT_MARGIN_LEFT - ABNT_MARGIN_RIGHT; // 453.55 pt (16.0 cm)
export const ABNT_FIRST_LINE_INDENT = 35.43; // 1.25 cm
export const ABNT_BODY_FONT_SIZE = 12;
export const ABNT_BODY_LINE_HEIGHT = 18; // Entrelinha 1,5x para fonte 12 pt
export const ABNT_SMALL_FONT_SIZE = 10;

const MONTHS_PT_BR = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

export function toWinAnsiSafeAbnt(raw: string): string {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/[•·]/g, '-')
    .replace(/[—–]/g, ' - ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/…/g, '...')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

export function formatLongDatePtBr(isoDate: string): string {
  const match = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return isoDate || 'Data não informada';
  const year = Number(match[1]);
  const monthIdx = Math.max(0, Math.min(11, Number(match[2]) - 1));
  const day = Number(match[3]);
  return `${day} de ${MONTHS_PT_BR[monthIdx]} de ${year}`;
}

export function formatShortDatePtBr(isoDate: string): string {
  const match = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return isoDate || '';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

interface WrappedParagraphLine {
  words: string[];
  isLastInParagraph: boolean;
}

function wrapParagraphWords(
  paragraph: string,
  font: PDFFont,
  fontSize: number,
  firstLineMaxWidth: number,
  otherLinesMaxWidth: number,
): WrappedParagraphLine[] {
  const clean = toWinAnsiSafeAbnt(paragraph).replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const tokens = clean.split(' ').filter(Boolean);
  const lines: WrappedParagraphLine[] = [];
  let currentWords: string[] = [];
  let isFirstLine = true;

  const getMaxW = () => (isFirstLine ? firstLineMaxWidth : otherLinesMaxWidth);

  for (const rawWord of tokens) {
    const maxW = getMaxW();

    // Quebra com segurança tokens contínuos muito longos (ex.: URLs)
    if (font.widthOfTextAtSize(rawWord, fontSize) > maxW) {
      if (currentWords.length > 0) {
        lines.push({ words: currentWords, isLastInParagraph: false });
        currentWords = [];
        isFirstLine = false;
      }
      let chunk = '';
      for (const ch of rawWord) {
        if (font.widthOfTextAtSize(chunk + ch, fontSize) <= getMaxW()) {
          chunk += ch;
        } else {
          if (chunk) {
            lines.push({ words: [chunk], isLastInParagraph: false });
            isFirstLine = false;
          }
          chunk = ch;
        }
      }
      if (chunk) {
        currentWords = [chunk];
      }
      continue;
    }

    const candidate = currentWords.length > 0 ? `${currentWords.join(' ')} ${rawWord}` : rawWord;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxW) {
      currentWords.push(rawWord);
    } else {
      if (currentWords.length > 0) {
        lines.push({ words: currentWords, isLastInParagraph: false });
        isFirstLine = false;
      }
      currentWords = [rawWord];
    }
  }

  if (currentWords.length > 0) {
    lines.push({ words: currentWords, isLastInParagraph: true });
  } else if (lines.length > 0) {
    lines[lines.length - 1].isLastInParagraph = true;
  }

  return lines;
}

async function fetchBrowserMonochromeLogoBytes(): Promise<Uint8Array | null> {
  if (typeof fetch !== 'function' || typeof window === 'undefined') {
    return null;
  }
  try {
    const res = await fetch('/logo-camblu-mono.png');
    if (res.ok) {
      return new Uint8Array(await res.arrayBuffer());
    }
  } catch {
    // Fallback abaixo
  }
  return null;
}

export interface ExportAbntAtaPdfParams {
  minute: MeetingMinute;
  /** Mapa de `memberId -> bytes PNG brutos` para assinaturas dos membros registrados na gestão */
  signaturePngByMemberId?: Record<string, Uint8Array | null | undefined>;
  /** Bytes PNG opcionais da logo monocromática do CAMBLU (usados em testes ou substituições personalizadas) */
  monochromeLogoPngBytes?: Uint8Array | null;
}

/**
 * Gera o PDF oficial de Ata institucional no padrão ABNT NBR 14724 com fonte Times New Roman,
 * margens de 3 cm (superior/esquerda) e 2 cm (inferior/direita), entrelinha 1,5, recuo de
 * parágrafo de 1,25 cm, alinhamento justificado, brasão monocromático do CAMBLU no canto
 * superior esquerdo e assinaturas manuscritas incorporadas de todos os membros PRESENTES ao final.
 */
export async function generateAbntAtaPdfBytes(params: ExportAbntAtaPdfParams): Promise<Uint8Array> {
  const { minute, signaturePngByMemberId = {} } = params;

  const pdfDoc = await PDFDocument.create();
  const docTitle =
    minute.title.trim() ||
    `Ata da ${minute.ataNumber}ª Reunião ${MEETING_TYPE_LABELS[minute.meetingType]} — ${minute.gestaoName}`;
  pdfDoc.setTitle(docTitle);
  pdfDoc.setAuthor('CAMBLU — Centro Acadêmico de Medicina de Blumenau (FURB)');
  pdfDoc.setSubject(`Ata Institucional ABNT — ${minute.gestaoName} (${minute.gestaoYear})`);
  pdfDoc.setCreator('Portal Oficial CAMBLU — Editor Institucional de Atas');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const fontBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const fontItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanItalic);
  const black = rgb(0, 0, 0);
  const subtleGray = rgb(0.22, 0.22, 0.22);

  // Incorpora a logo monocromática do CAMBLU no canto superior esquerdo
  const logoBytes =
    params.monochromeLogoPngBytes !== undefined
      ? params.monochromeLogoPngBytes
      : await fetchBrowserMonochromeLogoBytes();

  let embeddedLogo: PDFImage | null = null;
  if (logoBytes && logoBytes.length > 0) {
    try {
      embeddedLogo = await pdfDoc.embedPng(logoBytes);
    } catch {
      embeddedLogo = null;
    }
  }

  const pages: PDFPage[] = [];
  let page = pdfDoc.addPage([ABNT_PAGE_WIDTH, ABNT_PAGE_HEIGHT]);
  pages.push(page);
  let y = ABNT_PAGE_HEIGHT - ABNT_MARGIN_TOP;

  const ensureSpace = (neededPt: number) => {
    if (y - neededPt < ABNT_MARGIN_BOTTOM) {
      page = pdfDoc.addPage([ABNT_PAGE_WIDTH, ABNT_PAGE_HEIGHT]);
      pages.push(page);
      y = ABNT_PAGE_HEIGHT - ABNT_MARGIN_TOP;
    }
  };

  const drawCenteredLines = (
    text: string,
    font: PDFFont,
    fontSize: number,
    lineHeight: number,
    maxWidth = ABNT_CONTENT_WIDTH,
  ) => {
    const wrapped = wrapParagraphWords(text, font, fontSize, maxWidth, maxWidth);
    for (const ln of wrapped) {
      const lineStr = ln.words.join(' ');
      ensureSpace(lineHeight);
      const w = font.widthOfTextAtSize(lineStr, fontSize);
      page.drawText(lineStr, {
        x: ABNT_MARGIN_LEFT + Math.max(0, (ABNT_CONTENT_WIDTH - w) / 2),
        y: y - fontSize,
        size: fontSize,
        font,
        color: black,
      });
      y -= lineHeight;
    }
  };

  const drawSectionHeading = (headingText: string) => {
    y -= 6;
    const wrapped = wrapParagraphWords(
      headingText.toUpperCase(),
      fontBold,
      ABNT_BODY_FONT_SIZE,
      ABNT_CONTENT_WIDTH,
      ABNT_CONTENT_WIDTH,
    );
    // Mantém o título junto com pelo menos 2 linhas do parágrafo seguinte
    ensureSpace(wrapped.length * ABNT_BODY_LINE_HEIGHT + ABNT_BODY_LINE_HEIGHT * 2);
    for (const ln of wrapped) {
      const lineStr = ln.words.join(' ');
      page.drawText(lineStr, {
        x: ABNT_MARGIN_LEFT,
        y: y - ABNT_BODY_FONT_SIZE,
        size: ABNT_BODY_FONT_SIZE,
        font: fontBold,
        color: black,
      });
      y -= ABNT_BODY_LINE_HEIGHT;
    }
    y -= 4;
  };

  const drawSubsectionHeading = (subText: string) => {
    y -= 4;
    const wrapped = wrapParagraphWords(
      subText,
      fontBold,
      ABNT_BODY_FONT_SIZE,
      ABNT_CONTENT_WIDTH,
      ABNT_CONTENT_WIDTH,
    );
    ensureSpace(wrapped.length * ABNT_BODY_LINE_HEIGHT + ABNT_BODY_LINE_HEIGHT);
    for (const ln of wrapped) {
      const lineStr = ln.words.join(' ');
      page.drawText(lineStr, {
        x: ABNT_MARGIN_LEFT,
        y: y - ABNT_BODY_FONT_SIZE,
        size: ABNT_BODY_FONT_SIZE,
        font: fontBold,
        color: black,
      });
      y -= ABNT_BODY_LINE_HEIGHT;
    }
  };

  const drawJustifiedBodyText = (
    multiParagraphText: string,
    opts: { indentFirstLine?: boolean; font?: PDFFont } = {},
  ) => {
    const useIndent = opts.indentFirstLine !== false;
    const activeFont = opts.font || fontRegular;
    const firstIndent = useIndent ? ABNT_FIRST_LINE_INDENT : 0;
    const paragraphs = toWinAnsiSafeAbnt(multiParagraphText)
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean);

    const stdSpaceW = activeFont.widthOfTextAtSize(' ', ABNT_BODY_FONT_SIZE);

    for (const para of paragraphs) {
      const lines = wrapParagraphWords(
        para,
        activeFont,
        ABNT_BODY_FONT_SIZE,
        ABNT_CONTENT_WIDTH - firstIndent,
        ABNT_CONTENT_WIDTH,
      );

      lines.forEach((ln, idx) => {
        ensureSpace(ABNT_BODY_LINE_HEIGHT);
        const indentX = idx === 0 ? firstIndent : 0;
        const availW = ABNT_CONTENT_WIDTH - indentX;
        const drawY = y - ABNT_BODY_FONT_SIZE;

        if (ln.isLastInParagraph || ln.words.length <= 1) {
          page.drawText(ln.words.join(' '), {
            x: ABNT_MARGIN_LEFT + indentX,
            y: drawY,
            size: ABNT_BODY_FONT_SIZE,
            font: activeFont,
            color: black,
          });
        } else {
          const wordsWidthSum = ln.words.reduce(
            (acc, w) => acc + activeFont.widthOfTextAtSize(w, ABNT_BODY_FONT_SIZE),
            0,
          );
          const gaps = ln.words.length - 1;
          const rawSpace = (availW - wordsWidthSum) / gaps;
          // Evita espaçamento excessivo entre palavras quando a linha quebra antes de uma palavra muito longa
          const effectiveSpace = rawSpace > stdSpaceW * 3.4 ? stdSpaceW : rawSpace;

          let cursorX = ABNT_MARGIN_LEFT + indentX;
          for (let wIdx = 0; wIdx < ln.words.length; wIdx += 1) {
            const word = ln.words[wIdx];
            page.drawText(word, {
              x: cursorX,
              y: drawY,
              size: ABNT_BODY_FONT_SIZE,
              font: activeFont,
              color: black,
            });
            cursorX += activeFont.widthOfTextAtSize(word, ABNT_BODY_FONT_SIZE) + effectiveSpace;
          }
        }

        y -= ABNT_BODY_LINE_HEIGHT;
      });
    }
  };

  // ==========================================================================
  // 1. Cabeçalho Institucional com Logo Monocromática do CAMBLU no canto
  // ==========================================================================
  const logoBoxSize = 54;
  if (embeddedLogo) {
    const aspect = embeddedLogo.height / Math.max(1, embeddedLogo.width);
    const drawW = logoBoxSize;
    const drawH = Math.min(58, logoBoxSize * aspect);
    page.drawImage(embeddedLogo, {
      x: ABNT_MARGIN_LEFT,
      y: y - drawH,
      width: drawW,
      height: drawH,
    });
  }

  const headerTextX = embeddedLogo ? ABNT_MARGIN_LEFT + logoBoxSize + 12 : ABNT_MARGIN_LEFT;
  const headerLines = [
    {
      text: 'UNIVERSIDADE REGIONAL DE BLUMENAU - FURB',
      font: fontBold,
      size: 11,
    },
    {
      text: 'CENTRO ACADÊMICO DE MEDICINA DE BLUMENAU - CAMBLU',
      font: fontBold,
      size: 10.5,
    },
    {
      text: `${minute.gestaoName} (Gestão ${minute.gestaoYear}) - Fundado em 1990`,
      font: fontRegular,
      size: ABNT_SMALL_FONT_SIZE,
    },
  ];

  let headerCursorY = y - 12;
  for (const hl of headerLines) {
    page.drawText(toWinAnsiSafeAbnt(hl.text), {
      x: headerTextX,
      y: headerCursorY,
      size: hl.size,
      font: hl.font,
      color: black,
    });
    headerCursorY -= 14.5;
  }

  y -= Math.max(logoBoxSize, 52) + 8;
  page.drawLine({
    start: { x: ABNT_MARGIN_LEFT, y },
    end: { x: ABNT_PAGE_WIDTH - ABNT_MARGIN_RIGHT, y },
    thickness: 0.75,
    color: black,
  });
  y -= 20;

  // ==========================================================================
  // 2. Título Centralizado da Ata (ABNT Caixa Alta Negrito 12pt)
  // ==========================================================================
  const typeLabelUpper = (MEETING_TYPE_LABELS[minute.meetingType] || 'ORDINÁRIA').toUpperCase();
  const formalTitle =
    minute.meetingType === 'assembleia'
      ? `ATA DA ${minute.ataNumber}ª ASSEMBLEIA GERAL DO CENTRO ACADÊMICO DE MEDICINA DE BLUMENAU - CAMBLU`
      : `ATA DA ${minute.ataNumber}ª REUNIÃO ${typeLabelUpper} DO CENTRO ACADÊMICO DE MEDICINA DE BLUMENAU - CAMBLU`;

  drawCenteredLines(formalTitle, fontBold, ABNT_BODY_FONT_SIZE, ABNT_BODY_LINE_HEIGHT);
  if (
    minute.title.trim() &&
    toWinAnsiSafeAbnt(minute.title.trim().toUpperCase()) !== toWinAnsiSafeAbnt(formalTitle)
  ) {
    drawCenteredLines(minute.title.trim(), fontItalic, 11, 16);
  }
  y -= 8;

  // ==========================================================================
  // 3. Parágrafo Formal de Abertura
  // ==========================================================================
  const longDate = formatLongDatePtBr(minute.meetingDate);
  const shortDate = formatShortDatePtBr(minute.meetingDate);
  const startLabel = minute.startTime ? `com início às ${minute.startTime.replace(':', 'h')}` : 'em horário regimental';
  const locationLabel = minute.location.trim() || 'Blumenau/SC';
  const meetingKindPhrase =
    minute.meetingType === 'assembleia'
      ? 'assembleia geral estudantil'
      : `reunião ${MEETING_TYPE_LABELS[minute.meetingType].toLowerCase()}`;

  const defaultOpening = `Em ${longDate}${shortDate ? ` (${shortDate})` : ''}, ${startLabel}, tendo por local ${locationLabel}, reuniram-se os integrantes da ${minute.gestaoName} (Gestão ${minute.gestaoYear}) do Centro Acadêmico de Medicina de Blumenau (CAMBLU), entidade representativa dos discentes do Curso de Medicina da Universidade Regional de Blumenau (FURB), para a realização de ${meetingKindPhrase}, regularmente convocada para deliberar sobre a ordem do dia abaixo consignada.`;

  drawJustifiedBodyText(defaultOpening);
  if (minute.openingNotes?.trim()) {
    drawJustifiedBodyText(minute.openingNotes.trim());
  }

  // ==========================================================================
  // 4. Lista de Presença (Presentes, Abonadas, Justificados e Ausentes)
  // ==========================================================================
  const presentMembers = minute.attendance.filter((a) => a.status === 'presente');
  const abonadaMembers = minute.attendance.filter((a) => a.status === 'abonada');
  const justifiedMembers = minute.attendance.filter((a) => a.status === 'justificado');
  const absentMembers = minute.attendance.filter((a) => a.status === 'ausente');

  drawSectionHeading('1 LISTA DE PRESENÇA E REGISTRO DE CHAMADA');

  if (presentMembers.length > 0) {
    const formattedPresent = presentMembers.map((m) => `${m.name} (${m.cargo})`).join('; ');
    drawJustifiedBodyText(`Membros presentes (${presentMembers.length}): ${formattedPresent}.`);
  } else {
    drawJustifiedBodyText('Membros presentes: nenhum membro registrado como presente nesta sessão.');
  }

  if (abonadaMembers.length > 0) {
    const formattedAbonadas = abonadaMembers
      .map((m) =>
        m.justification?.trim()
          ? `${m.name} (${m.cargo} - abono: ${m.justification.trim()})`
          : `${m.name} (${m.cargo})`,
      )
      .join('; ');
    drawJustifiedBodyText(`Faltas abonadas (${abonadaMembers.length}): ${formattedAbonadas}.`);
  }

  if (justifiedMembers.length > 0) {
    const formattedJustified = justifiedMembers
      .map((m) =>
        m.justification?.trim()
          ? `${m.name} (${m.cargo} - justificativa: ${m.justification.trim()})`
          : `${m.name} (${m.cargo})`,
      )
      .join('; ');
    drawJustifiedBodyText(`Ausências justificadas (${justifiedMembers.length}): ${formattedJustified}.`);
  }

  if (absentMembers.length > 0) {
    const formattedAbsent = absentMembers.map((m) => `${m.name} (${m.cargo})`).join('; ');
    drawJustifiedBodyText(`Ausências não justificadas (${absentMembers.length}): ${formattedAbsent}.`);
  }

  // ==========================================================================
  // 5. Ordem do Dia — Pautas e Deliberações
  // ==========================================================================
  drawSectionHeading('2 ORDEM DO DIA E DELIBERAÇÕES');

  const populatedAgendas = minute.agendas.filter((ag) =>
    Boolean(ag.title.trim() || ag.formattedText.trim() || ag.notes.trim()),
  );

  if (populatedAgendas.length === 0) {
    drawJustifiedBodyText('Não houve pautas específicas registradas na ordem do dia desta sessão.');
  } else {
    populatedAgendas.forEach((ag, index) => {
      const seq = index + 1;
      const cleanTitle = ag.title.trim() || `Pauta ${seq}`;
      drawSubsectionHeading(`2.${seq} ${cleanTitle}`);
      const effectiveBody =
        resolveAgendaEffectiveText(ag) ||
        'Pauta submetida à apreciação dos membros presentes, sem apontamentos adicionais.';
      drawJustifiedBodyText(effectiveBody);
    });
  }

  // ==========================================================================
  // 6. Encerramento Formal + Local e Data
  // ==========================================================================
  drawSectionHeading('3 ENCERRAMENTO');

  const endPhrase = minute.endTime ? ` às ${minute.endTime.replace(':', 'h')}` : '';
  const closingText =
    minute.closingNotes?.trim() ||
    `Nada mais havendo a tratar na ordem do dia, foi encerrada a sessão${endPhrase}, da qual, para constar, lavrou-se a presente ata que, após lida e aprovada, segue assinada pelos membros da gestão presentes.`;

  drawJustifiedBodyText(closingText);

  y -= 10;
  ensureSpace(ABNT_BODY_LINE_HEIGHT * 2);
  const localityLine = toWinAnsiSafeAbnt(`Blumenau/SC, ${longDate}.`);
  const locWidth = fontRegular.widthOfTextAtSize(localityLine, ABNT_BODY_FONT_SIZE);
  page.drawText(localityLine, {
    x: ABNT_PAGE_WIDTH - ABNT_MARGIN_RIGHT - locWidth,
    y: y - ABNT_BODY_FONT_SIZE,
    size: ABNT_BODY_FONT_SIZE,
    font: fontRegular,
    color: black,
  });
  y -= ABNT_BODY_LINE_HEIGHT * 1.5;

  // ==========================================================================
  // 7. Bloco de Assinaturas dos Membros Presentes
  // ==========================================================================
  if (presentMembers.length > 0) {
    y -= 4;
    ensureSpace(112);
    drawCenteredLines(
      'ASSINATURAS DOS MEMBROS DA GESTÃO PRESENTES',
      fontBold,
      ABNT_SMALL_FONT_SIZE,
      15,
    );
    y -= 6;

    // Pré-incorpora todas as assinaturas PNG disponíveis neste PDFDocument
    const embeddedSigByMember = new Map<string, PDFImage>();
    for (const member of presentMembers) {
      const rawBytes = signaturePngByMemberId[member.memberId];
      if (!rawBytes || rawBytes.length === 0) continue;
      try {
        const img = await pdfDoc.embedPng(rawBytes);
        embeddedSigByMember.set(member.memberId, img);
      } catch {
        try {
          const jpgImg = await pdfDoc.embedJpg(rawBytes);
          embeddedSigByMember.set(member.memberId, jpgImg);
        } catch {
          // Ignora imagem malformada e renderiza linha de assinatura limpa com nome e cargo
        }
      }
    }

    const colGap = 28;
    const colWidth = (ABNT_CONTENT_WIDTH - colGap) / 2;
    const sigBlockHeight = 86;
    const sigImageMaxH = 40;
    const sigImageMaxW = Math.min(155, colWidth - 20);

    for (let i = 0; i < presentMembers.length; i += 2) {
      ensureSpace(sigBlockHeight + 8);
      const rowMembers = presentMembers.slice(i, i + 2);
      const isSingleCentered = rowMembers.length === 1 && presentMembers.length % 2 === 1 && i === presentMembers.length - 1;

      rowMembers.forEach((member, colIdx) => {
        const colX = isSingleCentered
          ? ABNT_MARGIN_LEFT + (ABNT_CONTENT_WIDTH - colWidth) / 2
          : ABNT_MARGIN_LEFT + colIdx * (colWidth + colGap);

        const lineY = y - 48;
        const sigImg = embeddedSigByMember.get(member.memberId);

        if (sigImg) {
          const scale = Math.min(sigImageMaxW / Math.max(1, sigImg.width), sigImageMaxH / Math.max(1, sigImg.height), 1);
          const drawW = sigImg.width * scale;
          const drawH = sigImg.height * scale;
          page.drawImage(sigImg, {
            x: colX + (colWidth - drawW) / 2,
            y: lineY + 2,
            width: drawW,
            height: drawH,
          });
        }

        // Linha de assinatura
        page.drawLine({
          start: { x: colX + 8, y: lineY },
          end: { x: colX + colWidth - 8, y: lineY },
          thickness: 0.75,
          color: black,
        });

        // Nome completo do membro (Times New Roman Negrito 10 pt)
        const safeName = toWinAnsiSafeAbnt(member.name).slice(0, 46);
        const nameW = fontBold.widthOfTextAtSize(safeName, ABNT_SMALL_FONT_SIZE);
        page.drawText(safeName, {
          x: colX + Math.max(0, (colWidth - nameW) / 2),
          y: lineY - 12,
          size: ABNT_SMALL_FONT_SIZE,
          font: fontBold,
          color: black,
        });

        // Cargo do membro (Times New Roman 9 pt)
        const safeCargo = toWinAnsiSafeAbnt(String(member.cargo || '')).slice(0, 52);
        const cargoSize = 9;
        const cargoW = fontRegular.widthOfTextAtSize(safeCargo, cargoSize);
        page.drawText(safeCargo, {
          x: colX + Math.max(0, (colWidth - cargoW) / 2),
          y: lineY - 23,
          size: cargoSize,
          font: fontRegular,
          color: subtleGray,
        });
      });

      y -= sigBlockHeight;
    }
  }

  // ==========================================================================
  // 8. Paginação ABNT NBR 14724 (Canto superior direito, 2cm da borda superior e direita, 10pt)
  // ==========================================================================
  pages.forEach((p, idx) => {
    const pageNumStr = String(idx + 1);
    const numW = fontRegular.widthOfTextAtSize(pageNumStr, ABNT_SMALL_FONT_SIZE);
    p.drawText(pageNumStr, {
      x: ABNT_PAGE_WIDTH - ABNT_MARGIN_RIGHT - numW,
      y: ABNT_PAGE_HEIGHT - 56.69, // 2,0 cm da borda superior conforme ABNT NBR 14724
      size: ABNT_SMALL_FONT_SIZE,
      font: fontRegular,
      color: black,
    });
  });

  return pdfDoc.save();
}
