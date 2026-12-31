import { PDFDocument } from 'pdf-lib';
import QRCode from 'qrcode';
import type {
  CertificateFieldPosition,
  CertificateRecord,
  CertificateTemplateConfig,
  UserProfile,
} from '../types/domain';
import { digitsOnly, formatCpf, getCanonicalSiteOrigin } from './validators';

export const DEFAULT_CERTIFICATE_TEMPLATE: CertificateTemplateConfig = {
  templateImageUrl: '',
  templateWidthPx: 1754,
  templateHeightPx: 1240,
  fields: {
    name: { xPercent: 50, yPercent: 45, fontSizePt: 44, widthPercent: 78, colorHex: '#3f474d', align: 'center' },
    cpf: { xPercent: 50, yPercent: 56, fontSizePt: 22, widthPercent: 74, colorHex: '#1f2937', align: 'center' },
    hours: { xPercent: 50, yPercent: 66, fontSizePt: 22, widthPercent: 74, colorHex: '#174936', align: 'center' },
    code: { xPercent: 86, yPercent: 92, fontSizePt: 13, widthPercent: 28, colorHex: '#376246', align: 'center' },
    qr: { xPercent: 88, yPercent: 81, sizePercent: 8.5 },
  },
};

const MONTHS_UPPER_PT_BR = [
  'JANEIRO',
  'FEVEREIRO',
  'MARÇO',
  'ABRIL',
  'MAIO',
  'JUNHO',
  'JULHO',
  'AGOSTO',
  'SETEMBRO',
  'OUTUBRO',
  'NOVEMBRO',
  'DEZEMBRO',
];

/**
 * Determina estritamente se um certificado pertence ao perfil autenticado,
 * evitando vazamento entre usuários tanto no modo demo quanto no Firestore.
 */
export function doesCertificateBelongToProfile(
  cert: Pick<CertificateRecord, 'ownerUid' | 'ownerCpf' | 'ownerEmail' | 'certificateKind'>,
  profile: Pick<UserProfile, 'uid' | 'cpf' | 'email'>,
): boolean {
  const certEmail = (cert.ownerEmail || '').trim().toLowerCase();
  const profEmail = (profile.email || '').trim().toLowerCase();
  const certUid = (cert.ownerUid || '').trim();
  const profUid = (profile.uid || '').trim();

  if (cert.certificateKind === 'gestao' || certEmail) {
    if (certEmail && profEmail) {
      return certEmail === profEmail;
    }
    if (certUid && profUid && !certUid.startsWith('pending-email:')) {
      return certUid === profUid;
    }
    return false;
  }

  if (certUid && profUid && certUid === profUid) {
    return true;
  }

  const certCpf = digitsOnly(cert.ownerCpf);
  const profCpf = digitsOnly(profile.cpf);
  if (certCpf.length === 11 && profCpf.length === 11 && certCpf === profCpf) {
    return (
      !certUid ||
      certUid.startsWith('pending-email:') ||
      certUid.startsWith('pending-cpf:') ||
      certUid === profUid
    );
  }

  return false;
}

function formatIssuedDatePtBr(iso?: string): string {
  const parsed = iso ? new Date(iso) : new Date();
  const d = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const day = String(d.getDate()).padStart(2, '0');
  const month = MONTHS_UPPER_PT_BR[d.getMonth()] || 'JANEIRO';
  const year = d.getFullYear();
  return `${day} DE ${month} DE ${year}`;
}

function drawSpacedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  letterSpacingPx: number,
  align: CanvasTextAlign = 'left',
) {
  const chars = Array.from(text);
  if (chars.length === 0) return;

  const charWidths = chars.map((ch) => ctx.measureText(ch).width);
  const totalWidth =
    charWidths.reduce((sum, w) => sum + w, 0) + letterSpacingPx * Math.max(0, chars.length - 1);

  let cursorX = x;
  if (align === 'center') {
    cursorX = x - totalWidth / 2;
  } else if (align === 'right') {
    cursorX = x - totalWidth;
  }

  ctx.textAlign = 'left';
  for (let i = 0; i < chars.length; i += 1) {
    ctx.fillText(chars[i], cursorX, y);
    cursorX += charWidths[i] + letterSpacingPx;
  }
}

interface RichWord {
  text: string;
  bold: boolean;
}

function buildRichWords(segments: Array<{ text: string; bold?: boolean }>): RichWord[] {
  const words: RichWord[] = [];
  for (const seg of segments) {
    const parts = seg.text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    for (const part of parts) {
      words.push({ text: part, bold: Boolean(seg.bold) });
    }
  }
  return words;
}

function drawCenteredRichParagraph(
  ctx: CanvasRenderingContext2D,
  segments: Array<{ text: string; bold?: boolean }>,
  centerX: number,
  startY: number,
  maxWidth: number,
  fontSizePx: number,
  lineHeightPx: number,
  colorHex = '#1f2937',
): number {
  const words = buildRichWords(segments);
  const regularFont = `500 ${fontSizePx}px "Roboto Flex", system-ui, sans-serif`;
  const boldFont = `800 ${fontSizePx}px "Roboto Flex", system-ui, sans-serif`;

  const measureWord = (w: RichWord) => {
    ctx.font = w.bold ? boldFont : regularFont;
    return ctx.measureText(w.text).width;
  };

  ctx.font = regularFont;
  const spaceW = ctx.measureText(' ').width + 1.2;

  const lines: Array<{ words: Array<RichWord & { width: number }>; totalWidth: number }> = [];
  let current: Array<RichWord & { width: number }> = [];
  let currentWidth = 0;

  for (const word of words) {
    const wWidth = measureWord(word);
    const nextWidth = current.length === 0 ? wWidth : currentWidth + spaceW + wWidth;
    if (current.length > 0 && nextWidth > maxWidth) {
      lines.push({ words: current, totalWidth: currentWidth });
      current = [{ ...word, width: wWidth }];
      currentWidth = wWidth;
    } else {
      current.push({ ...word, width: wWidth });
      currentWidth = nextWidth;
    }
  }
  if (current.length > 0) {
    lines.push({ words: current, totalWidth: currentWidth });
  }

  ctx.fillStyle = colorHex;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  let y = startY;
  for (const line of lines) {
    let cursorX = centerX - line.totalWidth / 2;
    for (let i = 0; i < line.words.length; i += 1) {
      const w = line.words[i];
      ctx.font = w.bold ? boldFont : regularFont;
      ctx.fillText(w.text, cursorX, y);
      cursorX += w.width + spaceW;
    }
    y += lineHeightPx;
  }

  return y;
}

function drawFurbVectorEmblem(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.save();
  ctx.translate(x, y);

  // Motivo de livro azul e raios solares inspirado no rodapé institucional da FURB
  const blue = '#144e8c';
  const gold = '#cf941c';

  ctx.fillStyle = blue;
  const rays = [
    [-22, 8, 22, 46],
    [-46, 20, 18, 42],
    [10, 8, 22, 46],
    [34, 20, 18, 42],
  ];
  for (const [rx, ry, rw, rh] of rays) {
    ctx.beginPath();
    ctx.roundRect(rx, ry, rw, rh, 3);
    ctx.fill();
  }

  // Asas estilizadas de livro aberto em azul e dourado
  ctx.strokeStyle = gold;
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-66, 62);
  ctx.quadraticCurveTo(-24, 48, -2, 62);
  ctx.moveTo(66, 62);
  ctx.quadraticCurveTo(24, 48, 2, 62);
  ctx.stroke();

  ctx.strokeStyle = blue;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-62, 74);
  ctx.quadraticCurveTo(-22, 62, -2, 74);
  ctx.moveTo(62, 74);
  ctx.quadraticCurveTo(22, 62, 2, 74);
  ctx.stroke();

  ctx.fillStyle = blue;
  ctx.font = '800 44px "Roboto Flex", system-ui, sans-serif';
  drawSpacedText(ctx, 'FURB', 0, 114, 14, 'center');

  ctx.font = '700 15px "Roboto Flex", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('UNIVERSIDADE DE BLUMENAU', 0, 144);

  ctx.restore();
}

function parseGestaoTitleParts(eventTitle: string, memberCargo?: string): {
  gestaoLabel: string;
  cargoLabel: string;
} {
  const parts = String(eventTitle || '').split('—');
  const gestaoLabel = parts[0]?.trim() || 'GESTÃO CAMBLU';
  const cargoLabel = (memberCargo || parts.slice(1).join('—') || 'INTEGRANTE DA GESTÃO').trim();
  return { gestaoLabel, cargoLabel };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function tryLoadPublicImage(path: string): Promise<HTMLImageElement | null> {
  if (typeof window === 'undefined') return null;
  try {
    return await loadImage(path);
  } catch {
    return null;
  }
}

async function drawOfficialCamblu25Layout(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cert: CertificateRecord,
  qrImg: HTMLImageElement,
) {
  const borderSage = '#587f62';
  const accentGreen = '#355f43';
  const darkInk = '#1f2937';
  const nameInk = '#484f56';
  const mutedInk = '#4b5563';

  // Folha institucional em branco puro
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const [crestImg, furbLogoImg, medfurbSealImg] = await Promise.all([
    tryLoadPublicImage('/logo-camblu.png'),
    tryLoadPublicImage('/logo-furb.png'),
    tryLoadPublicImage('/logo-medfurb-seal.png'),
  ]);

  // Marca d'água sutil do brasão da Medicina FURB à direita (recortada na moldura)
  const watermarkImg = medfurbSealImg || crestImg;
  ctx.save();
  ctx.beginPath();
  ctx.rect(38, 38, width - 76, height - 76);
  ctx.clip();

  if (watermarkImg) {
    ctx.save();
    ctx.globalAlpha = medfurbSealImg ? 0.11 : 0.065;
    const wmSize = Math.round(height * 0.84);
    ctx.drawImage(watermarkImg, width * 0.48, height * 0.12, wmSize, wmSize);
    ctx.restore();
  }
  ctx.restore();

  // Moldura retangular externa verde-sálvia no padrão do Certificado CAMBLU 25.pdf
  ctx.strokeStyle = borderSage;
  ctx.lineWidth = 14;
  ctx.strokeRect(33, 33, width - 66, height - 66);

  // Brasão colorido do CAMBLU no canto superior esquerdo
  if (crestImg) {
    ctx.drawImage(crestImg, 108, 76, 212, 212);
  } else {
    ctx.fillStyle = '#0f3325';
    ctx.beginPath();
    ctx.arc(214, 182, 98, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#edd16e';
    ctx.font = '800 36px "Roboto Flex", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('CAMBLU', 214, 182);
  }

  // Linhas de cabeçalho alinhadas à esquerda ao lado do brasão
  ctx.fillStyle = darkInk;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = '500 31px "Roboto Flex", system-ui, sans-serif';
  ctx.fillText('UNIVERSIDADE REGIONAL DE BLUMENAU - FURB', 362, 114);

  ctx.font = '500 29px "Roboto Flex", system-ui, sans-serif';
  ctx.fillText('CENTRO DE CIÊNCIAS DA SAÚDE - CCS', 362, 166);

  ctx.fillStyle = '#111827';
  ctx.font = '400 72px "Roboto Flex", system-ui, sans-serif';
  drawSpacedText(ctx, 'CERTIFICADO', 362, 248, 22, 'left');

  // Faixa verde centralizada com subtítulo
  ctx.fillStyle = accentGreen;
  ctx.font = '600 27px "Roboto Flex", system-ui, sans-serif';
  drawSpacedText(
    ctx,
    'CENTRO ACADÊMICO DE MEDICINA DE BLUMENAU',
    width / 2,
    356,
    9.5,
    'center',
  );

  // Introdução centralizada do corpo do certificado
  ctx.fillStyle = darkInk;
  ctx.font = '500 27px "Roboto Flex", system-ui, sans-serif';
  drawSpacedText(ctx, 'CERTIFICAMOS QUE', width / 2, 466, 3.5, 'center');

  // Nome do participante (caixa alta em negrito com espaçamento entre letras)
  ctx.fillStyle = nameInk;
  ctx.font = '700 48px "Roboto Flex", system-ui, sans-serif';
  drawSpacedText(
    ctx,
    (cert.ownerName || 'PARTICIPANTE').trim().toUpperCase(),
    width / 2,
    546,
    6,
    'center',
  );

  // Parágrafo descritivo com destaques semânticos em negrito
  const isGestaoCert = cert.certificateKind === 'gestao' || Boolean(cert.memberCargo);
  const cleanCpfDigits = digitsOnly(cert.ownerCpf);
  const hasCpf = cleanCpfDigits.length === 11;

  const statementSegments: Array<{ text: string; bold?: boolean }> = [];
  if (hasCpf) {
    statementSegments.push({ text: `SOB O CPF ${formatCpf(cleanCpfDigits)}, ` });
  }

  if (isGestaoCert) {
    const { gestaoLabel, cargoLabel } = parseGestaoTitleParts(cert.eventTitle, cert.memberCargo);
    statementSegments.push({ text: 'ATUOU COMO ' });
    statementSegments.push({ text: cargoLabel.toUpperCase(), bold: true });
    statementSegments.push({
      text: ' DO CENTRO ACADÊMICO DE MEDICINA DE BLUMENAU (CAMBLU), NA UNIVERSIDADE REGIONAL DE BLUMENAU (FURB), NA ',
    });
    statementSegments.push({ text: gestaoLabel.toUpperCase(), bold: true });
    if (typeof cert.meetingsPresentCount === 'number' && typeof cert.meetingsTotalCount === 'number') {
      statementSegments.push({
        text: `, COM PRESENÇA EM ${cert.meetingsPresentCount} DE ${cert.meetingsTotalCount} REUNIÕES OFICIAIS`,
      });
    }
    statementSegments.push({ text: ', PERFAZENDO UM TOTAL DE ' });
    statementSegments.push({
      text: `${cert.totalHours} ${cert.totalHours === 1 ? 'HORA' : 'HORAS'}`,
      bold: true,
    });
    statementSegments.push({ text: '.' });
  } else {
    statementSegments.push({ text: 'PARTICIPOU DO EVENTO ' });
    statementSegments.push({ text: cert.eventTitle.toUpperCase(), bold: true });
    statementSegments.push({
      text: ', PROMOVIDO PELO CENTRO ACADÊMICO DE MEDICINA DE BLUMENAU (CAMBLU), NA UNIVERSIDADE REGIONAL DE BLUMENAU (FURB)',
    });
    if (cert.eventDateLabel) {
      statementSegments.push({ text: `, REFERENTE A ${cert.eventDateLabel.toUpperCase()}` });
    }
    statementSegments.push({ text: ', PERFAZENDO UM TOTAL DE ' });
    statementSegments.push({
      text: `${cert.totalHours} ${cert.totalHours === 1 ? 'HORA' : 'HORAS'}`,
      bold: true,
    });
    statementSegments.push({ text: '.' });
  }

  const afterStatementY = drawCenteredRichParagraph(
    ctx,
    statementSegments,
    width / 2,
    638,
    width - 390,
    25,
    44,
    darkInk,
  );

  // Cidade e data de emissão
  const dateY = Math.max(888, Math.min(935, afterStatementY + 34));
  ctx.fillStyle = darkInk;
  ctx.font = '500 25px "Roboto Flex", system-ui, sans-serif';
  drawSpacedText(
    ctx,
    `BLUMENAU, ${formatIssuedDatePtBr(cert.issuedAt)}`,
    width / 2,
    dateY,
    2.5,
    'center',
  );

  // Logo oficial da FURB no canto inferior esquerdo (com fallback vetorial se a imagem falhar)
  if (furbLogoImg) {
    const drawW = 290;
    const drawH = Math.round(drawW * (furbLogoImg.naturalHeight / Math.max(1, furbLogoImg.naturalWidth)));
    ctx.drawImage(furbLogoImg, 100, height - 66 - drawH, drawW, drawH);
  } else {
    drawFurbVectorEmblem(ctx, 232, 998);
  }

  // Dois blocos institucionais de assinatura na parte inferior central
  const sigY = 1072;
  const sigColumns = [
    {
      centerX: 695,
      title: 'PRESIDÊNCIA DO CAMBLU',
      subtitle1: 'Centro Acadêmico de Medicina de Blumenau',
      subtitle2: 'Universidade Regional de Blumenau (FURB)',
    },
    {
      centerX: 1125,
      title: 'SECRETARIA GERAL DO CAMBLU',
      subtitle1: 'Registro Institucional e Controle Acadêmico',
      subtitle2: 'Universidade Regional de Blumenau (FURB)',
    },
  ];

  ctx.strokeStyle = '#6b7280';
  ctx.lineWidth = 1.6;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';

  for (const col of sigColumns) {
    ctx.beginPath();
    ctx.moveTo(col.centerX - 165, sigY);
    ctx.lineTo(col.centerX + 165, sigY);
    ctx.stroke();

    ctx.fillStyle = mutedInk;
    ctx.font = '600 18px "Roboto Flex", system-ui, sans-serif';
    drawSpacedText(ctx, col.title, col.centerX, sigY + 24, 1.5, 'center');

    ctx.fillStyle = darkInk;
    ctx.textAlign = 'center';
    ctx.font = '500 15px "Roboto Flex", system-ui, sans-serif';
    ctx.fillText(col.subtitle1, col.centerX, sigY + 49);
    ctx.fillText(col.subtitle2, col.centerX, sigY + 70);
  }

  // QR Code e código de verificação no canto inferior direito
  const qrSide = 128;
  const qrX = width - 196;
  const qrY = 994;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#c8d6cc';
  ctx.lineWidth = 2;
  ctx.fillRect(qrX - 6, qrY - 6, qrSide + 12, qrSide + 12);
  ctx.strokeRect(qrX - 6, qrY - 6, qrSide + 12, qrSide + 12);
  ctx.drawImage(qrImg, qrX, qrY, qrSide, qrSide);

  ctx.fillStyle = accentGreen;
  ctx.font = '700 12px "Roboto Flex", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(cert.code, qrX + qrSide / 2, qrY + qrSide + 20, 200);
}

function drawTextField(
  ctx: CanvasRenderingContext2D,
  text: string,
  pos: CertificateFieldPosition,
  width: number,
  height: number,
  bold = false,
) {
  const scaledPx = Math.round((pos.fontSizePt / 1240) * height * 1.15);
  const maxWidthPx = pos.widthPercent ? (pos.widthPercent / 100) * width : width * 0.82;
  ctx.fillStyle = pos.colorHex;
  ctx.font = `${bold ? '800' : '600'} ${Math.max(12, scaledPx)}px "Roboto Flex", system-ui, sans-serif`;
  ctx.textAlign = pos.align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, (pos.xPercent / 100) * width, (pos.yPercent / 100) * height, maxWidthPx);
}

export async function renderCertificateToCanvas(
  cert: CertificateRecord,
  customTemplate?: CertificateTemplateConfig,
): Promise<HTMLCanvasElement> {
  const tpl = customTemplate || cert.templateConfig || DEFAULT_CERTIFICATE_TEMPLATE;
  const width = tpl.templateWidthPx || 1754;
  const height = tpl.templateHeightPx || 1240;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D indisponível neste navegador.');

  const verifyUrl = `${getCanonicalSiteOrigin()}/certificados/validar/${encodeURIComponent(cert.code)}`;
  const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
    margin: 1,
    width: 240,
    color: { dark: '#0f3325', light: '#ffffff' },
  });
  const qrImg = await loadImage(qrDataUrl);

  // Se houver arte personalizada configurada no evento, preserva as coordenadas exatas do editor visual
  if (tpl.templateImageUrl) {
    try {
      const bg = await loadImage(tpl.templateImageUrl);
      canvas.width = bg.naturalWidth || width;
      canvas.height = bg.naturalHeight || height;
      ctx.drawImage(bg, 0, 0, canvas.width, canvas.height);

      const w = canvas.width;
      const h = canvas.height;
      const hasValidCpf = digitsOnly(cert.ownerCpf).length === 11;
      const cpfOrCargo = hasValidCpf ? `CPF: ${formatCpf(cert.ownerCpf)}` : cert.eventTitle;

      drawTextField(ctx, cert.ownerName, tpl.fields.name, w, h, true);
      drawTextField(ctx, cpfOrCargo, tpl.fields.cpf, w, h);
      drawTextField(ctx, `Carga horária válida: ${cert.totalHours} horas`, tpl.fields.hours, w, h, true);
      drawTextField(ctx, `Código: ${cert.code}`, tpl.fields.code, w, h);

      const qrConfig = tpl.fields.qr || { xPercent: 86, yPercent: 77, sizePercent: 11 };
      const qrSide = Math.round((qrConfig.sizePercent / 100) * w);
      const qrX = (qrConfig.xPercent / 100) * w - qrSide / 2;
      const qrY = (qrConfig.yPercent / 100) * h - qrSide / 2;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(qrX - 6, qrY - 6, qrSide + 12, qrSide + 12);
      ctx.drawImage(qrImg, qrX, qrY, qrSide, qrSide);

      return canvas;
    } catch {
      // Usa o layout oficial do certificado CAMBLU 25 caso a imagem de fundo não carregue
    }
  }

  await drawOfficialCamblu25Layout(ctx, canvas.width, canvas.height, cert, qrImg);
  return canvas;
}

export async function exportCertificatePng(
  cert: CertificateRecord,
  customTemplate?: CertificateTemplateConfig,
): Promise<Blob> {
  const canvas = await renderCertificateToCanvas(cert, customTemplate);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Falha ao gerar imagem PNG do certificado.'));
    }, 'image/png');
  });
}

export async function exportCertificatePdf(
  cert: CertificateRecord,
  customTemplate?: CertificateTemplateConfig,
): Promise<Uint8Array> {
  const canvas = await renderCertificateToCanvas(cert, customTemplate);
  const pngUrl = canvas.toDataURL('image/png');
  const pngBytes = await fetch(pngUrl).then((r) => r.arrayBuffer());

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Certificado — ${cert.eventTitle}`);
  pdfDoc.setAuthor('CAMBLU — Centro Acadêmico de Medicina de Blumenau');
  const embedded = await pdfDoc.embedPng(pngBytes);

  // A4 paisagem em pontos (841,89 x 595,28)
  const page = pdfDoc.addPage([841.89, 595.28]);
  page.drawImage(embedded, {
    x: 0,
    y: 0,
    width: 841.89,
    height: 595.28,
  });

  return pdfDoc.save();
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
