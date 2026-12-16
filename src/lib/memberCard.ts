import { getMembershipTierCode, MEMBERSHIP_TIER_NAME_MAP, type MembershipTierCode } from './clubPricing';
import { digitsOnly, getCanonicalSiteOrigin } from './validators';
import type { MembershipTier, UserAffiliation, UserProfile } from '../types/domain';

export interface CardTilt {
  x: number;
  y: number;
}

export interface MemberCardAppearance {
  background: string;
  foreground: string;
  avatarRing: string;
  avatarFallbackBg: string;
}

const DEFAULT_APPEARANCE: MemberCardAppearance = {
  background: 'linear-gradient(135deg, #2b3530, #141c18)',
  foreground: '#ffffff',
  avatarRing: 'rgb(255 255 255 / 0.5)',
  avatarFallbackBg: 'rgb(255 255 255 / 0.16)',
};

const TIER_APPEARANCE_MAP: Record<Exclude<MembershipTier, 'none'>, MemberCardAppearance> = {
  comum: {
    background: 'linear-gradient(135deg, #1a7a51, #26b879)',
    foreground: '#ffffff',
    avatarRing: 'rgb(255 255 255 / 0.6)',
    avatarFallbackBg: 'rgb(255 255 255 / 0.18)',
  },
  raro: {
    background: 'linear-gradient(135deg, #154399, #3b82f7)',
    foreground: '#ffffff',
    avatarRing: 'rgb(255 255 255 / 0.65)',
    avatarFallbackBg: 'rgb(255 255 255 / 0.18)',
  },
  epico: {
    background: 'linear-gradient(135deg, #4b1d95, #8b5cf6)',
    foreground: '#ffffff',
    avatarRing: 'rgb(255 255 255 / 0.65)',
    avatarFallbackBg: 'rgb(255 255 255 / 0.18)',
  },
  lendario: {
    background: 'linear-gradient(135deg, #735404, #edd16e 55%, #b8890e)',
    foreground: '#1f1600',
    avatarRing: 'rgb(31 22 0 / 0.35)',
    avatarFallbackBg: 'rgb(31 22 0 / 0.14)',
  },
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Resolve a paleta de cores da carteirinha digital conforme o status ativo e o nível da assinatura.
 */
export function getMemberCardAppearance(
  tier: MembershipTier | undefined,
  active: boolean,
): MemberCardAppearance {
  if (!active || !tier || tier === 'none') {
    return DEFAULT_APPEARANCE;
  }
  return TIER_APPEARANCE_MAP[tier] ?? DEFAULT_APPEARANCE;
}

/**
 * Calcula coordenadas limitadas de inclinação a partir dos ângulos do giroscópio do dispositivo.
 * Retorna null quando os eixos de orientação não estão disponíveis (ex.: navegadores desktop sem sensores).
 */
export function tiltFromDeviceOrientation(
  gamma: number | null | undefined,
  beta: number | null | undefined,
): CardTilt | null {
  if (gamma === null || gamma === undefined || beta === null || beta === undefined) {
    return null;
  }
  if (!Number.isFinite(gamma) || !Number.isFinite(beta)) {
    return null;
  }
  return {
    x: clamp(gamma, -18, 18),
    y: clamp(beta - 35, -18, 18),
  };
}

/**
 * Calcula coordenadas normalizadas de inclinação do ponteiro em relação à caixa do cartão.
 */
export function tiltFromPointer(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
): CardTilt {
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0 };
  }
  const rx = ((clientX - rect.left) / rect.width - 0.5) * 26;
  const ry = ((clientY - rect.top) / rect.height - 0.5) * 26;
  return {
    x: clamp(rx, -18, 18),
    y: clamp(ry, -18, 18),
  };
}

/**
 * Retorna a URL da foto da conta Google sem espaços extras quando presente, ou undefined se vazia.
 */
export function resolveMemberPhotoUrl(profile: Pick<UserProfile, 'photoURL'> | null | undefined): string | undefined {
  const url = profile?.photoURL?.trim();
  return url ? url : undefined;
}

export interface MemberCardVerificationResult {
  found: boolean;
  valid: boolean;
  active: boolean;
  tier: MembershipTier;
  tierCode: MembershipTierCode;
  tierName: string;
  validUntil: string | null;
  uid: string;
  name: string;
  cpf: string;
  photoURL?: string;
  affiliation: UserAffiliation;
  institution: string;
  course: string;
  turma?: string;
  enrollmentSummaryUrl?: string;
  enrollmentVerified?: boolean;
  enrollmentVerifiedUntil?: string | null;
  enrollmentVerificationSemester?: string;
  profileCompleted: boolean;
  reason?: string;
  verifiedAt: string;
}

export interface SemesterWindow {
  year: number;
  semester: 1 | 2;
  semesterLabel: string;
  validUntilIso: string;
}

/**
 * Calcula o semestre acadêmico brasileiro atual (1 ou 2) em UTC-3
 * e o timestamp ISO de fim do último dia do último mês desse semestre.
 */
export function resolveSemesterWindow(nowMs = Date.now()): SemesterWindow {
  const brtOffsetMs = -3 * 60 * 60 * 1000;
  const brtDate = new Date(nowMs + brtOffsetMs);
  const year = brtDate.getUTCFullYear();
  const month = brtDate.getUTCMonth() + 1;
  const semester: 1 | 2 = month <= 6 ? 1 : 2;
  const lastMonth = semester === 1 ? '06' : '12';
  const lastDay = semester === 1 ? '30' : '31';
  const validUntilIso = new Date(`${year}-${lastMonth}-${lastDay}T23:59:59.999-03:00`).toISOString();

  return {
    year,
    semester,
    semesterLabel: `${year}/${semester}`,
    validUntilIso,
  };
}

/**
 * Retorna true somente quando o estudante de Medicina FURB possui resumo de matrícula enviado
 * e verificado para o semestre atual (válido até o último dia do último mês do semestre).
 */
export function isEnrollmentVerifiedActive(
  user:
    | Pick<
        UserProfile,
        'affiliation' | 'enrollmentSummaryUrl' | 'enrollmentVerified' | 'enrollmentVerifiedUntil'
      >
    | null
    | undefined,
  nowMs = Date.now(),
): boolean {
  if (!user || user.affiliation !== 'FURB') return false;
  if (!user.enrollmentSummaryUrl?.trim()) return false;
  if (user.enrollmentVerified !== true) return false;
  if (!user.enrollmentVerifiedUntil) return false;
  const untilMs = new Date(user.enrollmentVerifiedUntil).getTime();
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

/**
 * Retorna true quando a verificação semestral anterior de um estudante da FURB expirou
 * e é necessário solicitar um novo resumo de matrícula.
 */
export function isEnrollmentRenewalNeeded(
  user:
    | Pick<
        UserProfile,
        'affiliation' | 'profileCompleted' | 'enrollmentVerifiedUntil'
      >
    | null
    | undefined,
  nowMs = Date.now(),
): boolean {
  if (!user || user.affiliation !== 'FURB' || !user.profileCompleted) return false;
  if (!user.enrollmentVerifiedUntil) return false;
  const untilMs = new Date(user.enrollmentVerifiedUntil).getTime();
  return Number.isFinite(untilMs) && untilMs <= nowMs;
}

/**
 * Monta a URL canônica codificada no QR Code da carteirinha estudantil digital.
 */
export function buildMemberCardValidationUrl(uid: string, origin?: string): string {
  const normalizedUid = uid.trim();
  const baseOrigin =
    origin !== undefined
      ? origin.replace(/\/+$/, '')
      : typeof window !== 'undefined'
        ? getCanonicalSiteOrigin()
        : '';
  const path = normalizedUid
    ? `/clube/cartao/validar/${encodeURIComponent(normalizedUid)}`
    : '/clube/cartao/validar';
  return baseOrigin ? `${baseOrigin}${path}` : path;
}

/**
 * Resolve os rótulos de instituição e curso a partir do vínculo do usuário.
 */
export function resolveStudentAcademicMetadata(affiliation: UserAffiliation | string | undefined): {
  affiliation: UserAffiliation;
  institution: string;
  course: string;
  isFurbStudent: boolean;
} {
  if (affiliation === 'externo') {
    return {
      affiliation: 'externo',
      institution: 'Externo (sem vínculo FURB)',
      course: 'Visitante / Externo',
      isFurbStudent: false,
    };
  }
  return {
    affiliation: 'FURB',
    institution: 'FURB',
    course: 'Medicina',
    isFurbStudent: true,
  };
}

function resolveSafeEnrollmentSummaryUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.length > 1500) return undefined;
  if (
    /^https:\/\/firebasestorage\.googleapis\.com\//i.test(trimmed) ||
    /^data:application\/pdf;base64,/i.test(trimmed)
  ) {
    return trimmed;
  }
  return undefined;
}

/**
 * Monta um payload determinístico de validação da carteirinha a partir de um UserProfile local/demo.
 */
export function buildMemberCardVerificationFromProfile(
  user: UserProfile | null | undefined,
  nowMs = Date.now(),
): MemberCardVerificationResult {
  const verifiedAt = new Date(nowMs).toISOString();
  if (!user) {
    return {
      found: false,
      valid: false,
      active: false,
      tier: 'none',
      tierCode: 0,
      tierName: MEMBERSHIP_TIER_NAME_MAP.none,
      validUntil: null,
      uid: '',
      name: '',
      cpf: '',
      affiliation: 'FURB',
      institution: 'FURB',
      course: 'Medicina',
      turma: '',
      profileCompleted: false,
      reason: 'Carteirinha de estudante não encontrada.',
      verifiedAt,
    };
  }

  const validUntil = user.membershipValidUntil || null;
  const stillValid = Boolean(
    user.membershipActive && (!validUntil || new Date(validUntil).getTime() > nowMs),
  );
  const tierCode = getMembershipTierCode(user.membershipTier, stillValid);
  const active = tierCode > 0;
  const activeTier: MembershipTier = active ? user.membershipTier : 'none';
  const tierName = MEMBERSHIP_TIER_NAME_MAP[activeTier] || MEMBERSHIP_TIER_NAME_MAP.none;
  const academic = resolveStudentAcademicMetadata(user.affiliation);

  if (!active) {
    return {
      found: true,
      valid: false,
      active: false,
      tier: 'none',
      tierCode: 0,
      tierName: MEMBERSHIP_TIER_NAME_MAP.none,
      validUntil,
      uid: user.uid,
      name: '',
      cpf: '',
      affiliation: academic.affiliation,
      institution: academic.institution,
      course: academic.course,
      turma: '',
      profileCompleted: Boolean(user.profileCompleted),
      reason:
        'Assinatura do Clube CAMBLU inativa ou expirada. A Carteirinha de Estudante é liberada a partir do Plano Comum.',
      verifiedAt,
    };
  }

  const safePdfUrl = academic.isFurbStudent
    ? resolveSafeEnrollmentSummaryUrl(user.enrollmentSummaryUrl)
    : undefined;
  const enrollmentVerified =
    academic.isFurbStudent &&
    Boolean(safePdfUrl) &&
    isEnrollmentVerifiedActive(user, nowMs);

  const unverifiedFurbReason =
    academic.isFurbStudent && !enrollmentVerified
      ? user.enrollmentVerifiedUntil && new Date(user.enrollmentVerifiedUntil).getTime() <= nowMs
        ? 'Verificação do resumo de matrícula expirada para este semestre. Envie um novo resumo em Meu Perfil.'
        : 'Resumo de matrícula em Medicina (FURB) ainda não validado para o semestre atual.'
      : undefined;

  return {
    found: true,
    valid: academic.isFurbStudent && enrollmentVerified,
    active: true,
    tier: activeTier,
    tierCode,
    tierName,
    validUntil,
    uid: user.uid,
    name: user.name,
    cpf: digitsOnly(user.cpf),
    photoURL: resolveMemberPhotoUrl(user),
    affiliation: academic.affiliation,
    institution: academic.institution,
    course: academic.course,
    turma: academic.isFurbStudent && user.turma ? user.turma.trim() : '',
    enrollmentSummaryUrl: enrollmentVerified ? safePdfUrl : undefined,
    enrollmentVerified,
    enrollmentVerifiedUntil: user.enrollmentVerifiedUntil ?? null,
    enrollmentVerificationSemester: user.enrollmentVerificationSemester,
    profileCompleted: Boolean(user.profileCompleted),
    reason: academic.isFurbStudent
      ? unverifiedFurbReason
      : 'Cartão de membro externo ativo no Clube CAMBLU (não vinculado ao curso de Medicina FURB).',
    verifiedAt,
  };
}
