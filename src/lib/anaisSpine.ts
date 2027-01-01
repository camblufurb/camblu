import type { AnaisEdition, AnaisSpinePalette } from '../types/domain';
import {
  getContrastRatio,
  getReadableTextColor,
  hexToHsl,
  hslToHex,
  rgbToHex,
} from './colorHarmony';

const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

const ROMAN_VALUES: Readonly<Record<string, number>> = {
  I: 1,
  V: 5,
  X: 10,
  L: 50,
  C: 100,
  D: 500,
  M: 1000,
};

const VALID_ROMAN_REGEX = /^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;

/** Paletas editoriais rotativas para edições sem capa enviada ou quando CORS impede leitura de pixels. */
const FALLBACK_SPINE_PALETTES: ReadonlyArray<AnaisSpinePalette> = [
  { background: '#0f3325', accent: '#edd16e', text: '#f6f1e4' },
  { background: '#5f2841', accent: '#e5b8b4', text: '#f8f2ef' },
  { background: '#163c4b', accent: '#e8d09e', text: '#f4f1ea' },
  { background: '#1d2d59', accent: '#ebd095', text: '#f5f2eb' },
  { background: '#5b2d21', accent: '#f0d6ae', text: '#f9f2e8' },
  { background: '#284023', accent: '#e6d591', text: '#f5f3ea' },
];

/** Cache em memória (sem persistência em localStorage) para evitar reprocessar a mesma capa. */
const extractedPaletteCache = new Map<string, AnaisSpinePalette>();

export interface AnaisDisplayMeta {
  editionRoman: string;
  editionNumber: number | null;
  spineTitle: string;
  editionLabel: string;
  volumeLabel: string;
  spineVolumeLabel: string;
  yearLabel: string;
}

export function toRoman(value: number): string {
  const n = Math.floor(value);
  if (!Number.isFinite(n) || n < 1 || n > 3999) return '';
  let rem = n;
  let out = '';
  for (const [amount, symbol] of ROMAN_NUMERALS) {
    while (rem >= amount) {
      out += symbol;
      rem -= amount;
    }
  }
  return out;
}

export function fromRoman(input: string): number | null {
  const clean = input.trim().toUpperCase();
  if (!clean || !VALID_ROMAN_REGEX.test(clean)) return null;
  let total = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const curr = ROMAN_VALUES[clean[i]];
    const next = i + 1 < clean.length ? ROMAN_VALUES[clean[i + 1]] : 0;
    total += curr < next ? -curr : curr;
  }
  return total > 0 ? total : null;
}

/**
 * Extrai o algarismo romano da edição a partir do título (ex.: `XXIII Semana Científica`, `XXI SECIMED`)
 * ou deriva pelo ano (referência seed: 2026 = XXIII, 2025 = XXII, 2024 = XXI).
 */
export function extractRomanEdition(title: string, year: number): string {
  const patterns = [
    /\b([MDCLXVI]+)\s*(?:ª|º|a|o)?\s*(?:edi[cç][aã]o\s+da\s+)?(?:semana\s+cient[ií]fica|secimed)\b/i,
    /\banais\s+d[aoe]\s+([MDCLXVI]+)\b/i,
    /\b([MDCLXVI]+)\s*(?:edi[cç][aã]o)\b/i,
  ];
  for (const rx of patterns) {
    const match = title.match(rx);
    if (match?.[1]) {
      const candidate = match[1].toUpperCase();
      if (fromRoman(candidate)) return candidate;
    }
  }
  if (Number.isFinite(year) && year >= 2004 && year <= 2100) {
    return toRoman(year - 2003);
  }
  return '';
}

function extractVolumeFromTitle(title: string): string | null {
  const match = title.match(/\bvol(?:ume)?\.?\s*([0-9]+|[MDCLXVI]+)\b/i);
  if (!match?.[1]) return null;
  return `Vol. ${match[1].toUpperCase()}`;
}

/**
 * Aceita entrada em algarismos romanos (`XXI`) ou número arábico (`21`) e normaliza para romanos (`XXI`).
 */
export function normalizeEditionRoman(input: string): string {
  const clean = input.trim().toUpperCase();
  if (!clean) return '';
  if (/^\d+$/.test(clean)) {
    return toRoman(Number(clean));
  }
  if (fromRoman(clean)) return clean;
  return clean;
}

/**
 * Normaliza os rótulos exibidos na lombada, no carrossel e na lista dos Anais,
 * garantindo compatibilidade retroativa com edições já salvas no Firestore.
 */
export function resolveAnaisDisplayMeta(
  edition: Pick<AnaisEdition, 'editionTitle' | 'year' | 'editionRoman' | 'volume'>,
): AnaisDisplayMeta {
  const explicitRoman = normalizeEditionRoman(edition.editionRoman || '');
  const editionRoman =
    explicitRoman && fromRoman(explicitRoman)
      ? explicitRoman
      : explicitRoman || extractRomanEdition(edition.editionTitle, edition.year);
  const editionNumber = fromRoman(editionRoman);

  const rawVolume = (edition.volume || '').trim() || extractVolumeFromTitle(edition.editionTitle);
  const volumeLabel =
    rawVolume ||
    (editionNumber !== null ? `Vol. ${editionNumber}` : `Vol. ${edition.year}`);
  const spineVolumeLabel = volumeLabel.toUpperCase();
  const spineTitle = editionRoman ? `${editionRoman} SECIMED` : 'SECIMED';
  const editionLabel = editionRoman ? `${editionRoman} SECIMED` : edition.editionTitle;

  return {
    editionRoman,
    editionNumber,
    spineTitle,
    editionLabel,
    volumeLabel,
    spineVolumeLabel,
    yearLabel: String(edition.year),
  };
}

/** Determina uma paleta editorial harmoniosa e variada quando não há pixels disponíveis da capa. */
export function getFallbackSpinePalette(year: number, seedKey = ''): AnaisSpinePalette {
  const base = Number.isFinite(year) ? Math.abs(Math.round(year)) : 0;
  let hash = base;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash = (hash * 31 + seedKey.charCodeAt(i)) >>> 0;
  }
  // 2026 -> 0 (forest CAMBLU), 2025 -> 1 (burgundy SECIMED), demais rotacionam determinísticamente.
  const index = Number.isFinite(year) && year >= 2000 ? Math.abs(2026 - Math.round(year)) : hash;
  return FALLBACK_SPINE_PALETTES[index % FALLBACK_SPINE_PALETTES.length];
}

function hueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

function ensureReadableSpinePalette(bgHex: string, accentHex: string): AnaisSpinePalette {
  let bgHsl = hexToHsl(bgHex);
  let background = bgHex;
  const preferredLightInk = '#f6f2e8';
  const preferredDarkInk = '#151916';

  let text =
    getContrastRatio(background, preferredLightInk) >= getContrastRatio(background, preferredDarkInk)
      ? preferredLightInk
      : preferredDarkInk;

  // Garante contraste mínimo confortável (>= 4.5:1) preservando o matiz original da capa.
  let guard = 0;
  while (getContrastRatio(background, text) < 4.5 && guard < 12) {
    bgHsl =
      text === preferredLightInk
        ? { ...bgHsl, l: Math.max(10, bgHsl.l - 4) }
        : { ...bgHsl, l: Math.min(94, bgHsl.l + 4) };
    background = hslToHex(bgHsl.h, bgHsl.s, bgHsl.l);
    text = getReadableTextColor(background) === '#ffffff' ? preferredLightInk : preferredDarkInk;
    guard += 1;
  }

  let accent = accentHex;
  if (getContrastRatio(background, accent) < 2.2) {
    // Cria um filete metálico/luminoso harmonizado com o matiz da capa quando há pouco contraste.
    const shiftedHue = (bgHsl.h + 26) % 360;
    accent =
      text === preferredLightInk
        ? hslToHex(shiftedHue, Math.min(62, Math.max(28, bgHsl.s)), 76)
        : hslToHex(shiftedHue, Math.min(60, Math.max(24, bgHsl.s)), 30);
  }

  return { background, accent, text };
}

interface ColorBucket {
  weight: number;
  rSum: number;
  gSum: number;
  bSum: number;
  sSum: number;
  lSum: number;
  hueSin: number;
  hueCos: number;
}

/**
 * Extrai a cor principal e uma cor de destaque da imagem (em pixels RGBA) para compor a lombada
 * com aparência de encadernação editorial, priorizando regiões cromáticas sobre margens brancas.
 */
export function extractSpineColorsFromPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  fallback: AnaisSpinePalette,
): AnaisSpinePalette {
  const totalPixels = Math.min(Math.floor(data.length / 4), Math.max(0, width * height));
  if (totalPixels === 0) return fallback;

  const stride = Math.max(1, Math.floor(totalPixels / 4096));
  const chromaticBuckets = new Map<string, ColorBucket>();
  const neutralBuckets = new Map<string, ColorBucket>();

  const accumulate = (map: Map<string, ColorBucket>, key: string, r: number, g: number, b: number, h: number, s: number, l: number, weight: number) => {
    const rad = (h * Math.PI) / 180;
    const prev = map.get(key);
    if (prev) {
      prev.weight += weight;
      prev.rSum += r * weight;
      prev.gSum += g * weight;
      prev.bSum += b * weight;
      prev.sSum += s * weight;
      prev.lSum += l * weight;
      prev.hueSin += Math.sin(rad) * weight;
      prev.hueCos += Math.cos(rad) * weight;
    } else {
      map.set(key, {
        weight,
        rSum: r * weight,
        gSum: g * weight,
        bSum: b * weight,
        sSum: s * weight,
        lSum: l * weight,
        hueSin: Math.sin(rad) * weight,
        hueCos: Math.cos(rad) * weight,
      });
    }
  };

  for (let i = 0; i < totalPixels; i += stride) {
    const offset = i * 4;
    const a = data[offset + 3];
    if (a < 180) continue;

    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    const { h, s, l } = hexToHsl(rgbToHex(r, g, b));

    // Ignora quase-brancos e quase-pretos absolutos na lista cromática para evitar lombadas lavadas.
    if (s >= 14 && l >= 10 && l <= 90) {
      const hBin = Math.floor(h / 18); // 20 faixas de matiz
      const lBin = Math.floor(l / 25); // escuro / médio / claro
      const richness = 1 + (s / 100) * 1.9 + (l >= 16 && l <= 64 ? 0.65 : 0);
      accumulate(chromaticBuckets, `${hBin}:${lBin}`, r, g, b, h, s, l, richness);
    } else {
      const lBin = Math.floor(l / 20);
      accumulate(neutralBuckets, `n:${lBin}`, r, g, b, h, s, l, 1);
    }
  }

  const rankedChromatic = [...chromaticBuckets.values()].sort((a, b) => b.weight - a.weight);
  const rankedNeutral = [...neutralBuckets.values()].sort((a, b) => b.weight - a.weight);

  const toColor = (bucket: ColorBucket) => {
    const r = bucket.rSum / bucket.weight;
    const g = bucket.gSum / bucket.weight;
    const b = bucket.bSum / bucket.weight;
    const h = ((Math.atan2(bucket.hueSin, bucket.hueCos) * 180) / Math.PI + 360) % 360;
    const s = bucket.sSum / bucket.weight;
    const l = bucket.lSum / bucket.weight;
    return { hex: rgbToHex(r, g, b), h, s, l };
  };

  if (rankedChromatic.length === 0) {
    if (rankedNeutral.length === 0) return fallback;
    const base = toColor(rankedNeutral[0]);
    const bgLight = base.l >= 72 ? 86 : Math.max(15, Math.min(34, base.l));
    const bgHex = hslToHex(base.h, Math.min(12, base.s), bgLight);
    const accentHex = bgLight > 55 ? '#6d5809' : '#e6d39c';
    return ensureReadableSpinePalette(bgHex, accentHex);
  }

  const primary = toColor(rankedChromatic[0]);
  // Ajusta luminosidade para um tom de capa dura rico e natural (sem neon nem branco lavado).
  const bgSat = Math.min(72, Math.max(24, primary.s));
  const bgLight = Math.min(44, Math.max(16, primary.l <= 52 ? primary.l : 42));
  const bgHex = hslToHex(primary.h, bgSat, bgLight);

  let accentHex = '';
  for (let i = 1; i < rankedChromatic.length; i += 1) {
    const candidate = toColor(rankedChromatic[i]);
    if (hueDistance(primary.h, candidate.h) >= 32 || Math.abs(primary.l - candidate.l) >= 26) {
      const accSat = Math.min(76, Math.max(30, candidate.s));
      const accLight = Math.min(82, Math.max(62, candidate.l < 54 ? candidate.l + 24 : candidate.l));
      accentHex = hslToHex(candidate.h, accSat, accLight);
      break;
    }
  }

  if (!accentHex) {
    // Sem segundo matiz distinto na capa: usa destaque luminoso análogo para filetes da lombada.
    accentHex = hslToHex((primary.h + 28) % 360, Math.min(68, Math.max(34, bgSat)), 76);
  }

  return ensureReadableSpinePalette(bgHex, accentHex);
}

function sampleImageToPalette(img: HTMLImageElement, fallback: AnaisSpinePalette): AnaisSpinePalette {
  const targetWidth = 64;
  const ratio = img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalHeight / img.naturalWidth : 1.45;
  const targetHeight = Math.max(32, Math.min(128, Math.round(targetWidth * ratio)));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return fallback;

  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
  const { data } = ctx.getImageData(0, 0, targetWidth, targetHeight);
  return extractSpineColorsFromPixels(data, targetWidth, targetHeight, fallback);
}

function loadAndExtract(src: string, fallback: AnaisSpinePalette, anonymousCors: boolean): Promise<AnaisSpinePalette> {
  return new Promise((resolve) => {
    const img = new Image();
    if (anonymousCors) {
      img.crossOrigin = 'anonymous';
    }
    img.decoding = 'async';
    img.onload = () => {
      try {
        resolve(sampleImageToPalette(img, fallback));
      } catch {
        resolve(fallback);
      }
    };
    img.onerror = () => resolve(fallback);
    img.src = src;
  });
}

/**
 * Extrai cores de destaque de uma URL de capa (com cache em memória e fallback seguro se houver bloqueio de CORS).
 */
export async function extractSpineColorsFromSource(
  src: string,
  fallback: AnaisSpinePalette,
): Promise<AnaisSpinePalette> {
  const clean = src.trim();
  if (!clean || typeof document === 'undefined') return fallback;

  const cached = extractedPaletteCache.get(clean);
  if (cached) return cached;

  const isDataOrBlob = clean.startsWith('data:') || clean.startsWith('blob:');
  const result = await loadAndExtract(clean, fallback, !isDataOrBlob);
  extractedPaletteCache.set(clean, result);
  return result;
}

/**
 * Extrai cores diretamente de um arquivo local selecionado no `/back`, garantindo leitura sem CORS.
 */
export async function extractSpineColorsFromFile(
  file: File,
  fallback: AnaisSpinePalette,
): Promise<AnaisSpinePalette> {
  if (typeof URL === 'undefined' || typeof document === 'undefined') return fallback;
  const objectUrl = URL.createObjectURL(file);
  try {
    return await loadAndExtract(objectUrl, fallback, false);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** Verifica se a paleta persistida no documento possui três cores hexadecimais válidas. */
export function isValidSpinePalette(palette: AnaisSpinePalette | undefined): palette is AnaisSpinePalette {
  if (!palette) return false;
  const hexRx = /^#[0-9a-fA-F]{6}$/;
  return hexRx.test(palette.background) && hexRx.test(palette.accent) && hexRx.test(palette.text);
}
