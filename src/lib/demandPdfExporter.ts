import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import {
  DEMAND_EVENT_META,
  DEMAND_STATUS_META,
  formatDemandDateOnly,
  formatDemandDateTime,
  formatFileSize,
} from './demands';
import { fetchDemandAttachmentBlob, type AnonymousCredentials } from './demandsService';
import type { DemandAttachment, DemandSubmission } from '../types/domain';

const PAGE_W = 595.28; // A4 retrato
const PAGE_H = 841.89;
const MARGIN = 44;
const CONTENT_W = PAGE_W - MARGIN * 2;

export function computeRetentionExpiryIso(closedAt?: string | null): string | null {
  if (!closedAt) return null;
  const d = new Date(closedAt);
  if (Number.isNaN(d.getTime())) return null;
  d.setDate(d.getDate() + 30);
  return d.toISOString();
}

function toWinAnsiSafe(raw: string): string {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/[•·]/g, '-')
    .replace(/[—–]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/…/g, '...')
    // Remove caracteres fora do intervalo Latin-1/WinAnsi incompatíveis com StandardFonts
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '?');
}

function wrapTextLines(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const safe = toWinAnsiSafe(text);
  const paragraphs = safe.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        // Quebra tokens individuais excessivamente longos
        if (font.widthOfTextAtSize(word, size) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, size) <= maxWidth) {
              chunk += ch;
            } else {
              if (chunk) lines.push(chunk);
              chunk = ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

async function convertWebpBlobToPngBytes(blob: Blob): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D indisponível para converter imagem WEBP.');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((out) => (out ? resolve(out) : reject(new Error('Falha ao converter WEBP.'))), 'image/png');
  });
  return new Uint8Array(await pngBlob.arrayBuffer());
}

export async function exportDemandProcessPdf(params: {
  demand: DemandSubmission;
  creds?: AnonymousCredentials;
  includeAuth: boolean;
}): Promise<{ blob: Blob; fileName: string; attachedCount: number; failedAttachments: string[] }> {
  const { demand } = params;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Processo ${demand.protocolNumber} — Ouvidoria CAMBLU`);
  pdfDoc.setAuthor('Centro Acadêmico de Medicina de Blumenau (CAMBLU)');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const forest = rgb(0.06, 0.2, 0.145);
  const muted = rgb(0.32, 0.38, 0.35);
  const ink = rgb(0.09, 0.12, 0.11);
  const border = rgb(0.78, 0.84, 0.8);
  const lightBg = rgb(0.95, 0.97, 0.96);

  let page: PDFPage = pdfDoc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN + 18) {
      page = pdfDoc.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - MARGIN;
    }
  };

  const drawTextLines = (
    lines: string[],
    opts: { font?: PDFFont; size?: number; color?: ReturnType<typeof rgb>; lineHeight?: number; indent?: number },
  ) => {
    const font = opts.font || fontRegular;
    const size = opts.size || 10;
    const color = opts.color || ink;
    const lineHeight = opts.lineHeight || size * 1.42;
    const indent = opts.indent || 0;
    for (const line of lines) {
      ensureSpace(lineHeight + 2);
      if (line) {
        page.drawText(line, { x: MARGIN + indent, y, size, font, color });
      }
      y -= lineHeight;
    }
  };

  // Faixa de cabeçalho
  page.drawRectangle({
    x: MARGIN,
    y: y - 62,
    width: CONTENT_W,
    height: 62,
    color: forest,
  });
  page.drawText(toWinAnsiSafe('CAMBLU - CENTRO ACADEMICO DE MEDICINA DE BLUMENAU'), {
    x: MARGIN + 14,
    y: y - 22,
    size: 9,
    font: fontBold,
    color: rgb(0.93, 0.82, 0.43),
  });
  page.drawText(toWinAnsiSafe(`AUTOS DO PROCESSO ELETRONICO: ${demand.protocolNumber}`), {
    x: MARGIN + 14,
    y: y - 42,
    size: 13.5,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(toWinAnsiSafe(`Exportado em ${formatDemandDateTime(new Date().toISOString())}`), {
    x: MARGIN + 14,
    y: y - 55,
    size: 8.5,
    font: fontRegular,
    color: rgb(0.84, 0.92, 0.88),
  });
  y -= 78;

  // Quadro de metadados
  const statusMeta = DEMAND_STATUS_META[demand.status];
  const requesterLabel = demand.anonymous
    ? 'Identidade protegida (Anonimo)'
    : [demand.senderName, demand.senderEmail].filter(Boolean).join(' - ') || 'Identificado';

  const metaLines = [
    `Topico: ${demand.topic}${demand.confidential ? ' (Sigiloso - CAMBLU Mulher)' : ''}`,
    demand.subject ? `Assunto: ${demand.subject}` : null,
    `Situacao atual: ${statusMeta.label}`,
    `Modalidade: ${demand.anonymous ? 'Anonimo (Protocolo + Chave)' : 'Conta Google vinculada'}`,
    `Solicitante: ${requesterLabel}${demand.turma ? ` | Turma ${demand.turma}` : ''}`,
    `Autuacao: ${formatDemandDateTime(demand.createdAt)} | Ultima movimentacao: ${formatDemandDateTime(demand.updatedAt)}`,
    demand.closedAt ? `Concluido em: ${formatDemandDateTime(demand.closedAt)}` : null,
  ].filter(Boolean) as string[];

  for (const ml of metaLines) {
    const wrapped = wrapTextLines(ml, fontRegular, 9.5, CONTENT_W - 12);
    drawTextLines(wrapped, { size: 9.5, color: ink, lineHeight: 13.5, indent: 6 });
  }

  y -= 6;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE_W - MARGIN, y },
    thickness: 1,
    color: border,
  });
  y -= 18;

  // Título da linha do tempo
  drawTextLines(['HISTORICO DE MOVIMENTACOES (LINHA DO TEMPO)'], {
    font: fontBold,
    size: 11.5,
    color: forest,
    lineHeight: 18,
  });
  y -= 4;

  const attachmentsToEmbed: Array<{ eventSeq: number; eventTitle: string; attachment: DemandAttachment }> = [];

  for (const ev of demand.events) {
    const evMeta = DEMAND_EVENT_META[ev.type] || DEMAND_EVENT_META.atualizacao;
    ensureSpace(58);

    page.drawRectangle({
      x: MARGIN,
      y: y - 18,
      width: CONTENT_W,
      height: 20,
      color: lightBg,
      borderColor: border,
      borderWidth: 0.75,
    });
    page.drawText(
      toWinAnsiSafe(`#${ev.sequence} - ${ev.title} (${evMeta.label})`).slice(0, 88),
      { x: MARGIN + 8, y: y - 12, size: 9.5, font: fontBold, color: forest },
    );
    y -= 28;

    drawTextLines([`Por: ${ev.authorLabel} em ${formatDemandDateTime(ev.createdAt)}`], {
      size: 8.5,
      color: muted,
      lineHeight: 12,
      indent: 6,
    });

    const bodyLines = wrapTextLines(ev.message || '', fontRegular, 9.5, CONTENT_W - 16);
    drawTextLines(bodyLines, { size: 9.5, color: ink, lineHeight: 13.5, indent: 8 });

    if (ev.requestedItems && ev.requestedItems.length > 0) {
      drawTextLines(['Itens solicitados:'], { font: fontBold, size: 9, color: forest, lineHeight: 13, indent: 8 });
      for (const item of ev.requestedItems) {
        const itemLines = wrapTextLines(`- ${item}`, fontRegular, 9, CONTENT_W - 22);
        drawTextLines(itemLines, { size: 9, color: ink, lineHeight: 12.5, indent: 14 });
      }
      if (ev.dueDate) {
        drawTextLines([`Prazo sugerido: ${formatDemandDateOnly(ev.dueDate)}`], {
          size: 8.5,
          color: muted,
          lineHeight: 12,
          indent: 14,
        });
      }
    }

    if (ev.attachments && ev.attachments.length > 0) {
      const attNames = ev.attachments.map((a) => `${a.fileName} (${formatFileSize(a.sizeBytes)})`).join(', ');
      const attLines = wrapTextLines(`Anexos incluidos ao final deste PDF: ${attNames}`, fontBold, 8.5, CONTENT_W - 16);
      drawTextLines(attLines, { font: fontBold, size: 8.5, color: forest, lineHeight: 12, indent: 8 });
      for (const att of ev.attachments) {
        attachmentsToEmbed.push({ eventSeq: ev.sequence, eventTitle: ev.title, attachment: att });
      }
    }

    y -= 10;
  }

  if (demand.evaluation) {
    ensureSpace(45);
    drawTextLines(
      [
        `AVALIACAO DO ATENDIMENTO: ${demand.evaluation.rating}/5 estrelas (${formatDemandDateTime(demand.evaluation.submittedAt)})`,
      ],
      { font: fontBold, size: 10, color: forest, lineHeight: 15 },
    );
    if (demand.evaluation.comment) {
      const evalLines = wrapTextLines(`"${demand.evaluation.comment}"`, fontRegular, 9.5, CONTENT_W - 12);
      drawTextLines(evalLines, { size: 9.5, color: ink, lineHeight: 13.5, indent: 6 });
    }
  }

  // Incorpora todos os anexos (imagens e PDFs)
  let attachedCount = 0;
  const failedAttachments: string[] = [];

  for (const item of attachmentsToEmbed) {
    const { attachment } = item;
    try {
      const blob = await fetchDemandAttachmentBlob({
        demandId: demand.id,
        attachment,
        creds: params.creds,
        includeAuth: params.includeAuth,
      });

      if (attachment.contentType === 'application/pdf') {
        const srcBytes = new Uint8Array(await blob.arrayBuffer());
        const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
        const copiedPages = await pdfDoc.copyPages(srcDoc, srcDoc.getPageIndices());

        // Página divisória de cabeçalho para anexo em PDF
        const sepPage = pdfDoc.addPage([PAGE_W, PAGE_H]);
        sepPage.drawText(toWinAnsiSafe(`ANEXO DO EVENTO #${item.eventSeq}: ${item.eventTitle}`), {
          x: MARGIN,
          y: PAGE_H - MARGIN - 20,
          size: 11,
          font: fontBold,
          color: forest,
        });
        sepPage.drawText(
          toWinAnsiSafe(`Arquivo: ${attachment.fileName} (${copiedPages.length} pagina(s) anexadas a seguir)`),
          {
            x: MARGIN,
            y: PAGE_H - MARGIN - 40,
            size: 10,
            font: fontRegular,
            color: muted,
          },
        );

        for (const cp of copiedPages) {
          pdfDoc.addPage(cp);
        }
        attachedCount += 1;
      } else if (attachment.contentType.startsWith('image/')) {
        let imgEmbed;
        if (attachment.contentType === 'image/jpeg') {
          imgEmbed = await pdfDoc.embedJpg(new Uint8Array(await blob.arrayBuffer()));
        } else if (attachment.contentType === 'image/png') {
          imgEmbed = await pdfDoc.embedPng(new Uint8Array(await blob.arrayBuffer()));
        } else {
          const pngBytes = await convertWebpBlobToPngBytes(blob);
          imgEmbed = await pdfDoc.embedPng(pngBytes);
        }

        const imgPage = pdfDoc.addPage([PAGE_W, PAGE_H]);
        imgPage.drawText(toWinAnsiSafe(`ANEXO DO EVENTO #${item.eventSeq}: ${attachment.fileName}`), {
          x: MARGIN,
          y: PAGE_H - MARGIN - 10,
          size: 10.5,
          font: fontBold,
          color: forest,
        });

        const maxImgW = CONTENT_W;
        const maxImgH = PAGE_H - MARGIN * 2 - 40;
        const scale = Math.min(maxImgW / imgEmbed.width, maxImgH / imgEmbed.height, 1);
        const drawW = imgEmbed.width * scale;
        const drawH = imgEmbed.height * scale;

        imgPage.drawImage(imgEmbed, {
          x: MARGIN + (maxImgW - drawW) / 2,
          y: PAGE_H - MARGIN - 30 - drawH,
          width: drawW,
          height: drawH,
        });
        attachedCount += 1;
      }
    } catch {
      failedAttachments.push(attachment.fileName);
    }
  }

  const pdfBytes = await pdfDoc.save();
  const outBlob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
  const fileName = `processo-${demand.protocolNumber}.pdf`;
  return { blob: outBlob, fileName, attachedCount, failedAttachments };
}
