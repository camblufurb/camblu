import type { LigaAcademica } from '../types/domain';

/**
 * Cores de destaque (`[primária, secundária]`) extraídas das logos oficiais em `public/ligas/*.webp`.
 * Usadas para compor o gradiente blur atrás dos brasões dentro das molduras M3 Expressive.
 */
export const LIGA_LOGO_ACCENT_COLORS: Record<string, [string, string]> = {
  laacv: ['#262a6f', '#df1b2c'],
  lacad: ['#f6b898', '#ca826c'],
  lacc: ['#9b260b', '#9e5839'],
  laciderm: ['#af84b9', '#7c4097'],
  lacipe: ['#036b34', '#408964'],
  lacm: ['#3f7c39', '#6b9e67'],
  lacp: ['#277280', '#56586f'],
  lactp: ['#2281b1', '#205b81'],
  ladi: ['#094024', '#1e3e6b'],
  lafam: ['#021225', '#273443'],
  lageh: ['#a0252b', '#c94e51'],
  lagma: ['#044bad', '#396fb3'],
  lahcm: ['#271e52', '#535071'],
  laio: ['#3f847f', '#f9ab53'],
  lamurgem: ['#73080d', '#af1f24'],
  lan: ['#0782a0', '#5794a0'],
  lasco: ['#138c9d', '#d04544'],
  lasem: ['#213c4c', '#b39c4f'],
  liare: ['#049e98', '#3bb1ac'],
  liem: ['#f77171', '#d1b5ee'],
  ligami: ['#f86c03', '#82b153'],
  lihem: ['#b31314', '#bb5253'],
  limac: ['#8a0509', '#993a3c'],
  lindes: ['#eb0606', '#f69c1d'],
  linut: ['#1f5a02', '#02d175'],
  liof: ['#80b9b8', '#acd3d2'],
  lion: ['#510855', '#6d396f'],
  liorte: ['#0c5103', '#429f34'],
  lipat: ['#966faf', '#56237d'],
  liped: ['#9de8fc', '#b66753'],
  liplas: ['#723f9b', '#82673a'],
  lirad: ['#f2eab0', '#cfc997'],
  liren: ['#7b0e0b', '#973c26'],
  lisam: ['#9c0c28', '#b43b53'],
  lismen: ['#2a53a4', '#4d85c4'],
};

const AREA_FALLBACK_COLORS: Record<LigaAcademica['area'], [string, string]> = {
  Clínica: ['#166547', '#3b82f7'],
  Cirúrgica: ['#9b260b', '#c29b22'],
  'Saúde Coletiva & Mental': ['#138c9d', '#2a53a4'],
  'Pediatria & GO': ['#af84b9', '#82b153'],
  'Diagnóstico & Básicas': ['#044bad', '#1f6047'],
};

/**
 * Retorna o par de cores de destaque da logo da liga para o gradiente blur da moldura.
 */
export function resolveLigaAccentColors(
  liga: Pick<LigaAcademica, 'id' | 'area'>,
): [string, string] {
  const key = String(liga.id || '').trim().toLowerCase();
  return LIGA_LOGO_ACCENT_COLORS[key] ?? AREA_FALLBACK_COLORS[liga.area] ?? ['#166547', '#c29b22'];
}
