import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { useAuth } from '../context/AuthContext';
import { useAppData } from '../context/AppDataContext';
import { useToast } from '../components/ToastProvider';
import { CLUB_PLANS, getMembershipTierCode, resolveClubPlans } from '../lib/clubPricing';
import {
  buildMemberCardValidationUrl,
  getMemberCardAppearance,
  isEnrollmentRenewalNeeded,
  isEnrollmentVerifiedActive,
  resolveMemberPhotoUrl,
  tiltFromDeviceOrientation,
  tiltFromPointer,
  type CardTilt,
} from '../lib/memberCard';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import {
  formatConfirmationTime,
  PaymentConfirmationDialog,
  type PaymentConfirmationPhase,
} from '../components/PaymentConfirmationDialog';
import { logError, logInfo } from '../lib/logger';

interface DeviceOrientationConstructorWithPermission {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

function normalizeTier(tier: string | undefined | null): string {
  return String(tier ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function parseValidUntilMs(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === 'object' && value !== null) {
    if ('toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
      const ms = (value as { toDate: () => Date }).toDate().getTime();
      return Number.isFinite(ms) ? ms : null;
    }
    const seconds =
      'seconds' in value && typeof (value as { seconds: unknown }).seconds === 'number'
        ? (value as { seconds: number }).seconds
        : '_seconds' in value && typeof (value as { _seconds: unknown })._seconds === 'number'
          ? (value as { _seconds: number })._seconds
          : null;
    if (seconds !== null) {
      return seconds * 1000;
    }
  }
  const ms = new Date(value as string | number).getTime();
  return Number.isFinite(ms) ? ms : null;
}

const NEUTRAL_TILT: CardTilt = { x: 0, y: 0 };

/**
 * Carteirinha digital interativa do Clube CAMBLU com avatar Google, QR Code de validação
 * e brilho holográfico contínuo controlado por movimento do dispositivo ou ponteiro.
 */
export function MemberCardPage() {
  const { profile, signInWithGoogle, isDemoMode } = useAuth();
  const { clubConfig } = useAppData();
  const { notify } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [stripePopupOpen, setStripePopupOpen] = useState(false);
  const [stripePopupPhase, setStripePopupPhase] = useState<PaymentConfirmationPhase>('waiting');
  const [confirmedAt, setConfirmedAt] = useState('');
  const stripeWaitStartRef = useRef<number>(0);

  useEffect(() => {
    const subState = searchParams.get('assinatura');
    if (subState === 'sucesso') {
      stripeWaitStartRef.current = Date.now();
      setConfirmedAt('');
      setStripePopupPhase('waiting');
      setStripePopupOpen(true);
      setSearchParams({}, { replace: true });
    } else if (subState === 'cancelada') {
      notify('Checkout da assinatura cancelado.', 'info');
      setSearchParams({}, { replace: true });
    }
  }, [notify, searchParams, setSearchParams]);
  const [tilt, setTilt] = useState<CardTilt>(NEUTRAL_TILT);
  const [qrUrl, setQrUrl] = useState('');
  const [photoLoadError, setPhotoLoadError] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  const rafRef = useRef<number | null>(null);
  const pendingTiltRef = useRef<CardTilt>(NEUTRAL_TILT);

  const photoUrl = resolveMemberPhotoUrl(profile);

  useEffect(() => {
    setPhotoLoadError(false);
  }, [photoUrl]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncPreference = () => {
      setPrefersReducedMotion(mediaQuery.matches);
      if (mediaQuery.matches) {
        setTilt(NEUTRAL_TILT);
      }
    };
    syncPreference();
    mediaQuery.addEventListener('change', syncPreference);
    return () => mediaQuery.removeEventListener('change', syncPreference);
  }, []);

  const normalizedTier = normalizeTier(profile?.membershipTier);
  const validUntilMs = parseValidUntilMs(profile?.membershipValidUntil);
  const isCardActive = Boolean(
    profile && getMembershipTierCode(normalizedTier, profile.membershipActive) >= 1,
  );
  const hasValidatedEnrollment = isEnrollmentVerifiedActive(profile);
  const enrollmentExpired = isEnrollmentRenewalNeeded(profile);

  // Pulsa a onda de distorção até a assinatura ativa refletir no Firestore (ou grace timeout)
  useEffect(() => {
    if (!stripePopupOpen || stripePopupPhase !== 'waiting') return;
    const elapsed = Date.now() - stripeWaitStartRef.current;
    const minPulseMs = 1250;

    if (isCardActive) {
      const remaining = Math.max(0, minPulseMs - elapsed);
      const timer = window.setTimeout(() => {
        setConfirmedAt(formatConfirmationTime());
        setStripePopupPhase('confirmed');
      }, remaining);
      return () => window.clearTimeout(timer);
    }

    const fallbackTimer = window.setTimeout(() => {
      setConfirmedAt(formatConfirmationTime());
      setStripePopupPhase('confirmed');
    }, 5200);
    return () => window.clearTimeout(fallbackTimer);
  }, [isCardActive, stripePopupOpen, stripePopupPhase]);

  useEffect(() => {
    if (!profile || !isCardActive || !hasValidatedEnrollment) {
      setQrUrl('');
      return;
    }
    const verifyUrl = buildMemberCardValidationUrl(profile.uid);
    logInfo('Cartao', 'Gerando QR Code de validação da carteirinha', {
      uid: profile.uid,
      verifyUrl,
    });
    QRCode.toDataURL(verifyUrl, { width: 220, margin: 1, color: { dark: '#0f3325', light: '#ffffff' } })
      .then(setQrUrl)
      .catch((err) => logError('Cartao', 'MemberCardPage -> QRCode.toDataURL', err));
  }, [hasValidatedEnrollment, isCardActive, profile]);

  const scheduleTilt = useCallback(
    (next: CardTilt) => {
      if (prefersReducedMotion) return;
      pendingTiltRef.current = next;
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        setTilt(pendingTiltRef.current);
      });
    },
    [prefersReducedMotion],
  );

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || prefersReducedMotion) return;

    const handleOrientation = (event: DeviceOrientationEvent) => {
      const next = tiltFromDeviceOrientation(event.gamma, event.beta);
      if (next) {
        scheduleTilt(next);
      }
    };

    const attachOrientation = () => {
      window.removeEventListener('deviceorientation', handleOrientation);
      window.addEventListener('deviceorientation', handleOrientation, { passive: true });
    };

    attachOrientation();

    // O Safari no iOS 13+ libera DeviceOrientationEvent apenas após um gesto do usuário.
    // Desbloqueia silenciosamente na primeira interação sem exibir um botão de alternância.
    const devOriCtor = (
      typeof DeviceOrientationEvent !== 'undefined' ? DeviceOrientationEvent : undefined
    ) as DeviceOrientationConstructorWithPermission | undefined;

    let unlockedOnIos = false;
    const unlockIosSensor = async () => {
      if (unlockedOnIos || typeof devOriCtor?.requestPermission !== 'function') return;
      unlockedOnIos = true;
      window.removeEventListener('pointerdown', unlockIosSensor, true);
      window.removeEventListener('touchend', unlockIosSensor, true);
      try {
        const permission = await devOriCtor.requestPermission();
        if (permission === 'granted') {
          attachOrientation();
        }
      } catch {
        // Permite nova tentativa em toque/clique subsequente se o navegador rejeitar um evento sem gesto
        unlockedOnIos = false;
      }
    };

    if (typeof devOriCtor?.requestPermission === 'function') {
      window.addEventListener('pointerdown', unlockIosSensor, { capture: true, passive: true });
      window.addEventListener('touchend', unlockIosSensor, { capture: true, passive: true });
    }

    return () => {
      window.removeEventListener('deviceorientation', handleOrientation);
      window.removeEventListener('pointerdown', unlockIosSensor, true);
      window.removeEventListener('touchend', unlockIosSensor, true);
    };
  }, [prefersReducedMotion, scheduleTilt]);

  if (!profile) {
    return (
      <section className="page-section container m3-reveal">
        <div className="m3-card page-hero-card" style={{ maxInlineSize: '42rem', marginInline: 'auto', textAlign: 'center', display: 'grid', gap: '1.1rem', justifyItems: 'center' }}>
          <AnimatedClimateTitle tone="primary" align="center" accessibleHeading="Carteirinha Digital — Clube CAMBLU">
            CARTEIRINHA
          </AnimatedClimateTitle>
          <p className="page-hero-desc page-hero-desc--on-light" style={{ marginInline: 'auto' }}>
            Entre com sua conta Google para exibir seu cartão interativo na cor do seu plano.
          </p>
          <button
            type="button"
            className="m3-btn m3-btn--blue"
            onClick={() => signInWithGoogle(isDemoMode ? 'student' : undefined)}
          >
            <Icon name="login" size={18} />
            <span>Entrar com Google</span>
          </button>
        </div>
      </section>
    );
  }

  const plan =
    resolveClubPlans(clubConfig).find((p) => p.tier === normalizedTier) ??
    CLUB_PLANS.find((p) => p.tier === normalizedTier);
  const validUntilLabel = validUntilMs !== null ? new Date(validUntilMs).toLocaleDateString('pt-BR') : null;
  const appearance = getMemberCardAppearance(plan?.tier, profile.membershipActive);
  const avatarInitial = profile.name.trim().charAt(0).toUpperCase() || 'C';
  const validationPath = `/clube/cartao/validar/${encodeURIComponent(profile.uid)}`;
  const missingAcademicFields =
    profile.affiliation === 'FURB' && (!profile.cpf?.trim() || !profile.turma?.trim());

  return (
    <section className="page-section container m3-reveal" style={{ display: 'grid', gap: '1.75rem', placeItems: 'center' }}>
      <div style={{ textAlign: 'center', maxInlineSize: '46rem', inlineSize: '100%' }}>
        <AnimatedClimateTitle tone="primary" align="center" accessibleHeading="Carteirinha de Estudante Digital — Clube CAMBLU">
          CARTEIRINHA
        </AnimatedClimateTitle>
      </div>

      {isCardActive && plan ? (
        <>
          <article
            className="member-card"
            onPointerMove={(e) => {
              if (prefersReducedMotion || e.pointerType === 'touch') return;
              scheduleTilt(tiltFromPointer(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()));
            }}
            onPointerLeave={(e) => {
              if (prefersReducedMotion || e.pointerType === 'touch') return;
              scheduleTilt(NEUTRAL_TILT);
            }}
            style={{
              background: appearance.background,
              color: appearance.foreground,
              transform: prefersReducedMotion
                ? 'none'
                : `perspective(900px) rotateY(${tilt.x * 0.45}deg) rotateX(${-tilt.y * 0.45}deg)`,
            }}
          >
            <div
              aria-hidden="true"
              className="member-card__shimmer"
              style={{
                transform: prefersReducedMotion
                  ? 'none'
                  : `translate3d(${tilt.x * 1.15}%, ${tilt.y * 1.15}%, 0)`,
              }}
            />

            <div className="member-card__top">
              <div>
                <span style={{ fontSize: '0.72rem', fontWeight: 750, letterSpacing: '0.08em', textTransform: 'uppercase', display: 'block' }}>
                  {profile.affiliation === 'FURB'
                    ? 'Carteirinha de Estudante · Medicina FURB'
                    : 'Cartão de membro externo'}
                </span>
                <strong style={{ fontSize: 'clamp(1.05rem, 3.2vw, 1.25rem)' }}>
                  {`Membro ${plan.name}`}
                </strong>
              </div>
              {hasValidatedEnrollment ? (
                <Icon
                  name="verified"
                  variant="outlined"
                  size={24}
                  className="member-card__verified-icon"
                  label="Matrícula verificada"
                />
              ) : null}
            </div>

            <div className="member-card__footer">
              <div className="member-card__identity">
                <div
                  className="member-card__avatar"
                  style={{
                    border: `2px solid ${appearance.avatarRing}`,
                    background: appearance.avatarFallbackBg,
                    color: appearance.foreground,
                  }}
                >
                  {photoUrl && !photoLoadError ? (
                    <img
                      className="member-card__avatar-img"
                      src={photoUrl}
                      alt={`Foto da conta Google de ${profile.name}`}
                      referrerPolicy="no-referrer"
                      onError={() => setPhotoLoadError(true)}
                    />
                  ) : (
                    <span aria-hidden="true">{avatarInitial}</span>
                  )}
                </div>

                <div className="member-card__identity-meta">
                  <strong
                    style={{
                      display: 'block',
                      fontSize: 'clamp(0.96rem, 2.8vw, 1.08rem)',
                      lineHeight: 1.2,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {profile.name}
                  </strong>
                  <span style={{ fontSize: '0.82rem', opacity: 0.92, display: 'block' }}>
                    {profile.affiliation === 'FURB' ? `FURB · Medicina · Turma ${profile.turma || '—'}` : 'Externo'}
                  </span>
                  <span style={{ fontSize: '0.75rem', opacity: 0.85 }}>
                    {validUntilLabel
                      ? `Válido até ${validUntilLabel}`
                      : `Plano ${plan.name} ativo`}
                  </span>
                </div>
              </div>

              {qrUrl && hasValidatedEnrollment && (
                <Link
                  to={validationPath}
                  aria-label="Abrir página de validação pública da carteirinha de estudante"
                  title="Abrir página de validação do QR Code"
                  style={{ display: 'inline-flex', borderRadius: '0.65rem' }}
                >
                  <img
                    className="member-card__qr"
                    src={qrUrl}
                    alt="QR Code de validação da Carteirinha de Estudante CAMBLU"
                    width={72}
                    height={72}
                  />
                </Link>
              )}
            </div>
          </article>

          {!hasValidatedEnrollment && (
            <div
              className="m3-card m3-card--tonal"
              style={{ maxInlineSize: '34rem', inlineSize: '100%', display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}
            >
              <span className="m3-badge m3-badge--blue" aria-hidden="true">
                <Icon name="qr_code_2" size={18} />
              </span>
              <div style={{ display: 'grid', gap: '0.45rem' }}>
                <p className="text-muted" style={{ margin: 0, fontSize: '0.9rem' }}>
                  {profile.affiliation === 'externo'
                    ? 'O QR Code de validação estudantil é exclusivo para acadêmicos de Medicina da FURB com matrícula validada.'
                    : enrollmentExpired
                      ? 'O prazo da sua verificação de matrícula expirou neste semestre. Envie um novo resumo de matrícula em PDF para liberar novamente o QR Code da carteirinha.'
                      : 'Apenas carteirinhas com resumo de matrícula em Medicina (FURB) validado neste semestre exibem o QR Code de validação.'}
                </p>
                {profile.affiliation === 'FURB' && (
                  <div>
                    <Link to="/perfil" className="m3-btn m3-btn--blue" style={{ minBlockSize: '36px', paddingBlock: '0.35rem' }}>
                      <Icon name="upload_file" size={17} />
                      <span>{enrollmentExpired ? 'Enviar novo resumo de matrícula' : 'Validar resumo de matrícula'}</span>
                    </Link>
                  </div>
                )}
              </div>
            </div>
          )}

          {missingAcademicFields && (
            <div
              className="m3-card m3-card--tonal"
              style={{ maxInlineSize: '34rem', inlineSize: '100%', display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}
            >
              <span className="m3-badge m3-badge--gold" aria-hidden="true">
                <Icon name="warning" size={18} />
              </span>
              <p className="text-muted" style={{ margin: 0, fontSize: '0.9rem' }}>
                Complete seu <strong>CPF e número da turma</strong> em{' '}
                <Link to="/perfil" style={{ fontWeight: 700, color: 'var(--camblu-action-blue)' }}>
                  Meu Perfil
                </Link>{' '}
                para que a validação da carteirinha exiba todos os seus dados completos.
              </p>
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', justifyContent: 'center' }}>
            <Link to="/clube" className="m3-btn m3-btn--filled">
              <Icon name="upgrade" size={18} />
              <span>Gerenciar / Fazer Upgrade do Plano</span>
            </Link>
            {hasValidatedEnrollment && (
              <Link to={validationPath} className="m3-btn m3-btn--outlined">
                <Icon name="qr_code_scanner" size={18} />
                <span>Validar Carteirinha (Link do QR)</span>
              </Link>
            )}
          </div>
        </>
      ) : (
        <Link
          to="/clube"
          className="member-card-empty-link"
          aria-label="Assinar o Clube CAMBLU para liberar sua Carteirinha de Estudante Digital"
        >
          <article className="member-card member-card--empty">
            <span className="member-card__plus" aria-hidden="true">
              <Icon name="add" size={34} />
            </span>
            <span className="member-card__empty-label">Assinar Clube CAMBLU</span>
            <span className="member-card__empty-hint">
              Libere sua Carteirinha de Estudante a partir do Plano Comum
            </span>
          </article>
        </Link>
      )}

      <PaymentConfirmationDialog
        open={stripePopupOpen}
        phase={stripePopupPhase}
        avatarIcon={plan?.icon || 'workspace_premium'}
        avatarAccent={plan?.themeColor}
        preLabel="Confirmando"
        confirmedPreLabel="Assinatura confirmada:"
        subject={plan ? `Clube CAMBLU · ${plan.name}` : 'Clube CAMBLU'}
        amountCents={profile.membershipPriceCents ?? 0}
        rows={[
          { label: 'Plano', value: plan?.name || 'Clube CAMBLU' },
          { label: 'Status', value: 'Aguardando Stripe' },
          {
            label: 'Ciclo',
            value:
              profile.membershipCycle === 'semestral'
                ? 'Semestral'
                : profile.membershipCycle === 'mensal'
                  ? 'Mensal'
                  : 'Assinatura ativa',
          },
          {
            label: 'Validade',
            value: validUntilLabel || 'Renovação automática',
          },
        ]}
        confirmedRow={{
          label: 'Confirmado',
          value: confirmedAt || formatConfirmationTime(),
        }}
        statusLabel="Aguardando confirmação do Stripe..."
        doneLabel="Ver minha carteirinha"
        onDone={() => setStripePopupOpen(false)}
        onClose={() => setStripePopupOpen(false)}
      />
    </section>
  );
}
