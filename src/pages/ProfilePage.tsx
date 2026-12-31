import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useAppData } from '../context/AppDataContext';
import { useToast } from '../components/ToastProvider';
import { ClubTierWaveChip } from '../components/ClubTierWaveChip';
import { Icon } from '../components/Icon';
import { M3Dialog } from '../components/M3Dialog';
import { resolveClubPlans } from '../lib/clubPricing';
import { isEnrollmentRenewalNeeded, isEnrollmentVerifiedActive } from '../lib/memberCard';
import { digitsOnly, formatBrlFromCents, formatCpf, formatPhoneBr, isDigitsOnlyString, isValidCpf, safeExternalUrl } from '../lib/validators';
import { logError, logInfo } from '../lib/logger';
import type { TShirtSize, UserAffiliation } from '../types/domain';

const TSHIRT_SIZES: TShirtSize[] = [
  'PP',
  'P',
  'M',
  'G',
  'GG',
  'XG',
  'XXG',
  'Baby Look P',
  'Baby Look M',
  'Baby Look G',
];

export function ProfilePage() {
  const {
    profile,
    saveProfile,
    uploadEnrollmentSummaryPdf,
    verifyEnrollmentSummary,
    removeEnrollmentSummaryPdf,
    cancelClubMembership,
    signInWithGoogle,
    isDemoMode,
  } = useAuth();
  const { clubConfig } = useAppData();
  const { notify } = useToast();
  const lowestMonthlyCents = Math.min(...resolveClubPlans(clubConfig).map((p) => p.monthlyCents));

  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [cpf, setCpf] = useState('');
  const [phone, setPhone] = useState('');
  const [affiliation, setAffiliation] = useState<UserAffiliation>('FURB');
  const [turma, setTurma] = useState('');
  const [isCalouro, setIsCalouro] = useState(false);
  const [tshirtSize, setTshirtSize] = useState<TShirtSize>('M');
  const [enrollmentUrl, setEnrollmentUrl] = useState<string | undefined>(undefined);
  const [enrollmentFileName, setEnrollmentFileName] = useState<string | undefined>(undefined);
  const [enrollmentUploadedAt, setEnrollmentUploadedAt] = useState<string | undefined>(undefined);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [verifyingPdf, setVerifyingPdf] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelingClub, setCancelingClub] = useState(false);
  const [cpfError, setCpfError] = useState('');
  const [phoneError, setPhoneError] = useState('');
  const [turmaError, setTurmaError] = useState('');
  const [saving, setSaving] = useState(false);
  const hydratedUidRef = useRef<string | null>(null);

  // Sincroniza campos digitáveis apenas ao trocar de conta para não apagar edições não salvas durante upload de PDF
  useEffect(() => {
    if (!profile) {
      hydratedUidRef.current = null;
      return;
    }
    if (hydratedUidRef.current === profile.uid) return;
    hydratedUidRef.current = profile.uid;
    setName(profile.name || '');
    setCpf(profile.cpf ? formatCpf(profile.cpf) : '');
    setPhone(profile.phone ? formatPhoneBr(profile.phone) : '');
    setAffiliation(profile.affiliation || 'FURB');
    setTurma(profile.turma || '');
    setIsCalouro(Boolean(profile.isCalouro));
    setTshirtSize(profile.tshirtSize || 'M');
  }, [profile]);

  useEffect(() => {
    if (!profile) return;
    setEnrollmentUrl(profile.enrollmentSummaryUrl);
    setEnrollmentFileName(profile.enrollmentSummaryFileName);
    setEnrollmentUploadedAt(profile.enrollmentSummaryUploadedAt);
  }, [profile?.enrollmentSummaryUrl, profile?.enrollmentSummaryFileName, profile?.enrollmentSummaryUploadedAt, profile]);

  if (!profile) {
    return (
      <section className="page-section container m3-reveal">
        <div className="m3-card" style={{ maxInlineSize: '36rem', marginInline: 'auto', textAlign: 'center' }}>
          <Icon name="account_circle" size={48} className="m3-badge--blue" />
          <h1 style={{ marginBlock: '0.75rem 0.5rem' }}>
            Acesse sua conta CAMBLU
          </h1>
          <p className="text-muted" style={{ marginInline: 'auto', marginBlockEnd: '1.25rem' }}>
            A autenticação no portal é feita exclusivamente com sua conta Google para manter seus ingressos,
            certificados, assinatura do Clube e pedidos sincronizados.
          </p>
          <button
            type="button"
            className="m3-btn m3-btn--blue"
            onClick={() => signInWithGoogle(isDemoMode ? 'student' : undefined)}
          >
            <Icon name="login" />
            <span>Entrar com Google</span>
          </button>
        </div>
      </section>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCpfError('');
    setPhoneError('');
    setTurmaError('');

    const trimmedName = name.trim();
    if (trimmedName.length > 0 && trimmedName.length < 2) {
      notify('Informe seu nome completo (mínimo 2 caracteres).', 'error');
      return;
    }

    const cpfDigits = digitsOnly(cpf);
    if (cpfDigits.length > 0 && !isValidCpf(cpfDigits)) {
      setCpfError('Informe um CPF válido com 11 dígitos ou deixe em branco por enquanto.');
      return;
    }

    const phoneDigits = digitsOnly(phone);
    if (phoneDigits.length > 0 && (phoneDigits.length < 10 || phoneDigits.length > 15)) {
      setPhoneError('Informe um WhatsApp válido com DDD ou deixe em branco por enquanto.');
      return;
    }

    if (affiliation === 'FURB' && turma.trim().length > 0 && !isDigitsOnlyString(turma)) {
      setTurmaError('Informe o número da turma usando apenas números (ex.: 63).');
      return;
    }

    setSaving(true);
    try {
      logInfo('Perfil', 'Salvando cadastro acadêmico do usuário');
      const result = await saveProfile({
        name: trimmedName,
        cpf: cpfDigits,
        phone: phoneDigits,
        affiliation,
        turma: affiliation === 'FURB' ? turma : undefined,
        isCalouro,
        tshirtSize: isCalouro ? tshirtSize : undefined,
        enrollmentSummaryUrl: affiliation === 'FURB' ? enrollmentUrl ?? null : null,
        enrollmentSummaryFileName: affiliation === 'FURB' ? enrollmentFileName ?? null : null,
        enrollmentSummaryUploadedAt: affiliation === 'FURB' ? enrollmentUploadedAt ?? null : null,
      });
      const claimedCount = result?.claimedCertificatesCount || 0;
      const isComplete = Boolean(result?.profileCompleted);
      const missing = result?.missingFields || [];
      if (claimedCount > 0 && !isComplete) {
        notify(
          `Salvo! ${claimedCount} certificado(s) vinculado(s) ao seu CPF! Complete o restante quando quiser para compras e ingressos.`,
        );
      } else if (claimedCount > 0) {
        notify(
          `Cadastro atualizado! ${claimedCount} certificado(s) encontrado(s) e vinculado(s) ao seu CPF!`,
        );
      } else if (!isComplete && missing.length > 0) {
        notify(
          `Progresso salvo! Faltam ${missing.join(', ')} para concluir seu cadastro (compras e ingressos).`,
        );
      } else {
        notify('Cadastro acadêmico atualizado com sucesso!');
      }
    } catch (err) {
      logError('Perfil', 'ProfilePage.handleSubmit -> saveProfile', err, { affiliation, isCalouro });
      const msg = err instanceof Error ? err.message : 'Erro ao salvar seu perfil.';
      if (/cpf/i.test(msg)) {
        setCpfError(msg);
      } else if (/telefone|whatsapp/i.test(msg)) {
        setPhoneError(msg);
      }
      notify(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="page-section container m3-reveal" style={{ display: 'grid', gap: '1.5rem' }}>
      <div style={{ display: 'grid', gap: '1rem' }}>
        <div style={{ display: 'grid', gap: '0.4rem' }}>
          <h1>Meu Perfil & Cadastro Acadêmico</h1>
          <p className="text-muted">
            Seus dados garantem emissão correta de certificados, transferência de ingressos via CPF e entrega na Lojinha.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <Link to="/meus-ingressos" className="m3-btn m3-btn--tonal">
            <Icon name="confirmation_number" size={18} />
            <span>Meus Ingressos</span>
          </Link>
          <Link to="/meus-pedidos" className="m3-btn m3-btn--outlined">
            <Icon name="receipt_long" size={18} />
            <span>Compras na Lojinha</span>
          </Link>
          <Link to="/certificados" className="m3-btn m3-btn--outlined">
            <Icon name="workspace_premium" size={18} />
            <span>Certificados</span>
          </Link>
        </div>
      </div>

      <div className="grid-two">
        <form onSubmit={handleSubmit} className="m3-card" style={{ display: 'grid', gap: '1.25rem' }} noValidate>
          <div style={{ display: 'grid', gap: '0.35rem' }}>
            <h2>Dados Pessoais & Vínculo</h2>
            <p className="text-muted" style={{ margin: 0, fontSize: '0.9rem' }}>
              Você pode preencher e salvar aos poucos em sessões separadas. Salvar apenas o <strong>CPF</strong> já libera seus certificados; WhatsApp e turma são exigidos apenas em compras e ingressos.
            </p>
          </div>

          <div className="m3-field">
            <label htmlFor="profile-name">Nome completo</label>
            <input
              id="profile-name"
              type="text"
              className="m3-input"
              required
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="m3-field">
            <label htmlFor="profile-email">E-mail (Google)</label>
            <input
              id="profile-email"
              type="email"
              className="m3-input"
              value={profile.email}
              readOnly
              disabled
            />
          </div>

          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="profile-cpf">CPF (usado para certificados e transferências)</label>
              <input
                id="profile-cpf"
                type="text"
                inputMode="numeric"
                className="m3-input"
                aria-invalid={cpfError ? 'true' : 'false'}
                aria-describedby={cpfError ? 'profile-cpf-error' : undefined}
                placeholder="000.000.000-00"
                value={cpf}
                onChange={(e) => {
                  setCpf(formatCpf(e.target.value));
                  setCpfError('');
                }}
              />
              <span id="profile-cpf-error" className="m3-error-msg" data-visible={Boolean(cpfError)}>
                <Icon name="error" size={16} />
                {cpfError || 'CPF inválido.'}
              </span>
            </div>

            <div className="m3-field">
              <label htmlFor="profile-phone">Celular / WhatsApp</label>
              <input
                id="profile-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                className="m3-input"
                aria-invalid={phoneError ? 'true' : 'false'}
                aria-describedby={phoneError ? 'profile-phone-error' : undefined}
                placeholder="(47) 99999-9999"
                value={phone}
                onChange={(e) => {
                  setPhone(formatPhoneBr(e.target.value));
                  setPhoneError('');
                }}
              />
              <span id="profile-phone-error" className="m3-error-msg" data-visible={Boolean(phoneError)}>
                <Icon name="error" size={16} />
                {phoneError || 'WhatsApp inválido.'}
              </span>
            </div>
          </div>

          <fieldset
            style={{
              border: '1px solid var(--md-sys-color-outline-variant)',
              borderRadius: 'var(--md-sys-shape-corner-md)',
              padding: '0.9rem 1rem',
              display: 'grid',
              gap: '0.75rem',
            }}
          >
            <legend className="m3-label-large" style={{ paddingInline: '0.35rem' }}>
              Vínculo Acadêmico
            </legend>
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
              <label className="m3-chip" style={{ borderColor: affiliation === 'FURB' ? 'var(--md-sys-color-primary)' : undefined }}>
                <input
                  type="radio"
                  name="affiliation"
                  value="FURB"
                  checked={affiliation === 'FURB'}
                  onChange={() => setAffiliation('FURB')}
                />
                <span>Acadêmico FURB</span>
              </label>
              <label className="m3-chip" style={{ borderColor: affiliation === 'externo' ? 'var(--md-sys-color-primary)' : undefined }}>
                <input
                  type="radio"
                  name="affiliation"
                  value="externo"
                  checked={affiliation === 'externo'}
                  onChange={() => setAffiliation('externo')}
                />
                <span>Externo (outra instituição / comunidade)</span>
              </label>
            </div>

            {affiliation === 'FURB' && (
              <>
                <div className="m3-field">
                  <label htmlFor="profile-turma">Qual turma? (apenas números)</label>
                  <span className="m3-field-hint">Exemplo: 63 para Turma LXIII, 62 para LXII.</span>
                  <input
                    id="profile-turma"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    className="m3-input"
                    aria-invalid={turmaError ? 'true' : 'false'}
                    aria-describedby={turmaError ? 'profile-turma-error' : undefined}
                    value={turma}
                    onChange={(e) => {
                      setTurma(e.target.value.replace(/\D+/g, ''));
                      setTurmaError('');
                    }}
                  />
                  <span id="profile-turma-error" className="m3-error-msg" data-visible={Boolean(turmaError)}>
                    <Icon name="error" size={16} />
                    {turmaError}
                  </span>
                </div>

                <div
                  style={{
                    padding: '0.85rem 0.95rem',
                    borderRadius: 'var(--md-sys-shape-corner-md)',
                    background: 'var(--md-sys-color-surface-container-low)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                    display: 'grid',
                    gap: '0.55rem',
                  }}
                >
                  <label htmlFor="profile-enrollment-pdf" style={{ fontSize: '0.9rem', fontWeight: 700 }}>
                    Resumo de matrícula da FURB (PDF)
                  </label>
                  <span className="m3-field-hint" style={{ margin: 0 }}>
                    Envie o PDF do seu resumo de matrícula em Medicina na FURB para validar o semestre atual ou futuro e liberar o QR Code da carteirinha.
                  </span>

                  <input
                    ref={pdfInputRef}
                    id="profile-enrollment-pdf"
                    type="file"
                    accept="application/pdf,.pdf"
                    style={{ position: 'absolute', width: '1px', height: '1px', opacity: 0, overflow: 'hidden' }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setUploadingPdf(true);
                      try {
                        const uploaded = await uploadEnrollmentSummaryPdf(file);
                        setEnrollmentUrl(uploaded.url);
                        setEnrollmentFileName(uploaded.fileName);
                        setEnrollmentUploadedAt(uploaded.uploadedAt);
                        setUploadingPdf(false);
                        setVerifyingPdf(true);
                        const verification = await verifyEnrollmentSummary();
                        if (verification.verified) {
                          const untilText = verification.validUntil
                            ? new Date(verification.validUntil).toLocaleDateString('pt-BR')
                            : 'o fim do semestre';
                          notify(`Matrícula em Medicina FURB validada até ${untilText}!`);
                        } else {
                          notify(verification.reason || 'Resumo de matrícula não aprovado na verificação.', 'error');
                        }
                      } catch (err) {
                        logError('Perfil', 'ProfilePage -> upload/verify enrollmentSummaryPdf', err);
                        notify(
                          err instanceof Error ? err.message : 'Erro ao enviar ou verificar resumo de matrícula.',
                          'error',
                        );
                      } finally {
                        setUploadingPdf(false);
                        setVerifyingPdf(false);
                      }
                    }}
                  />

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="m3-btn m3-btn--outlined"
                      style={{ minBlockSize: '38px' }}
                      disabled={uploadingPdf || verifyingPdf}
                      onClick={() => pdfInputRef.current?.click()}
                    >
                      <Icon name="upload_file" size={18} />
                      <span>
                        {uploadingPdf
                          ? 'Enviando PDF...'
                          : verifyingPdf
                            ? 'Verificando matrícula...'
                            : enrollmentUrl
                              ? 'Substituir PDF'
                              : 'Anexar Resumo em PDF'}
                      </span>
                    </button>

                    {enrollmentUrl && !isEnrollmentVerifiedActive(profile) && !verifyingPdf && (
                      <button
                        type="button"
                        className="m3-btn m3-btn--blue"
                        style={{ minBlockSize: '38px' }}
                        disabled={uploadingPdf || verifyingPdf}
                        onClick={async () => {
                          setVerifyingPdf(true);
                          try {
                            const verification = await verifyEnrollmentSummary();
                            if (verification.verified) {
                              const untilText = verification.validUntil
                                ? new Date(verification.validUntil).toLocaleDateString('pt-BR')
                                : 'o fim do semestre';
                              notify(`Matrícula em Medicina FURB validada até ${untilText}!`);
                            } else {
                              notify(verification.reason || 'Resumo de matrícula não aprovado na verificação.', 'error');
                            }
                          } catch (err) {
                            logError('Perfil', 'ProfilePage -> verifyEnrollmentSummary', err);
                            notify(
                              err instanceof Error ? err.message : 'Não foi possível verificar a matrícula.',
                              'error',
                            );
                          } finally {
                            setVerifyingPdf(false);
                          }
                        }}
                      >
                        <Icon name="verified_user" size={18} />
                        <span>Validar matrícula agora</span>
                      </button>
                    )}

                    {enrollmentUrl && (
                      <>
                        <a
                          href={safeExternalUrl(enrollmentUrl)}
                          target="_blank"
                          rel="noreferrer"
                          className="m3-btn m3-btn--text"
                          style={{ minBlockSize: '36px' }}
                        >
                          <Icon name="picture_as_pdf" size={18} />
                          <span>{enrollmentFileName || 'Ver PDF'}</span>
                        </a>
                        <button
                          type="button"
                          className="m3-btn m3-btn--text"
                          style={{ minBlockSize: '36px', color: 'var(--md-sys-color-error)' }}
                          disabled={uploadingPdf || verifyingPdf}
                          onClick={async () => {
                            setUploadingPdf(true);
                            try {
                              await removeEnrollmentSummaryPdf();
                              setEnrollmentUrl(undefined);
                              setEnrollmentFileName(undefined);
                              setEnrollmentUploadedAt(undefined);
                              notify('Resumo de matrícula removido.');
                            } catch (err) {
                              logError('Perfil', 'ProfilePage -> removeEnrollmentSummaryPdf', err);
                              notify('Não foi possível remover o PDF.', 'error');
                            } finally {
                              setUploadingPdf(false);
                            }
                          }}
                        >
                          <Icon name="delete" size={18} />
                          <span>Remover</span>
                        </button>
                      </>
                    )}
                  </div>

                  {verifyingPdf && (
                    <span className="m3-badge m3-badge--blue" style={{ justifySelf: 'start' }}>
                      <Icon name="sync" size={16} />
                      Validando instituição, curso de Medicina e vigência do semestre...
                    </span>
                  )}

                  {!verifyingPdf && isEnrollmentVerifiedActive(profile) && (
                    <span className="m3-badge m3-badge--success" style={{ justifySelf: 'start' }}>
                      <Icon name="verified" filled size={16} />
                      {`Matrícula validada (${profile.enrollmentVerificationSemester || 'semestre atual'}) até ${new Date(profile.enrollmentVerifiedUntil!).toLocaleDateString('pt-BR')}`}
                    </span>
                  )}

                  {!verifyingPdf && isEnrollmentRenewalNeeded(profile) && (
                    <span className="m3-badge m3-badge--error" style={{ justifySelf: 'start' }}>
                      <Icon name="schedule" size={16} />
                      Prazo da verificação semestral expirado — envie um novo resumo de matrícula.
                    </span>
                  )}

                  {!verifyingPdf &&
                    !isEnrollmentVerifiedActive(profile) &&
                    !isEnrollmentRenewalNeeded(profile) &&
                    profile.enrollmentVerified === false &&
                    profile.enrollmentVerificationReason && (
                      <span className="m3-badge m3-badge--error" style={{ justifySelf: 'start' }}>
                        <Icon name="gpp_bad" size={16} />
                        {profile.enrollmentVerificationReason}
                      </span>
                    )}
                </div>
              </>
            )}
          </fieldset>

          <div
            style={{
              padding: '0.9rem 1rem',
              borderRadius: 'var(--md-sys-shape-corner-md)',
              background: 'var(--md-sys-color-surface-container-low)',
              display: 'grid',
              gap: '0.75rem',
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontWeight: 650, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={isCalouro}
                onChange={(e) => setIsCalouro(e.target.checked)}
              />
              <span>Sou calouro(a) nesta entrada de curso</span>
            </label>

            {isCalouro && (
              <div className="m3-field">
                <label htmlFor="profile-tshirt">Tamanho da camiseta de calouro</label>
                <select
                  id="profile-tshirt"
                  className="m3-select"
                  value={tshirtSize}
                  onChange={(e) => setTshirtSize(e.target.value as TShirtSize)}
                >
                  {TSHIRT_SIZES.map((sz) => (
                    <option key={sz} value={sz}>
                      {sz}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={saving}>
            <Icon name="save" size={19} />
            <span>{saving ? 'Salvando...' : 'Salvar Cadastro'}</span>
          </button>
        </form>

        <aside style={{ display: 'grid', gap: '1rem', alignContent: 'start' }}>
          <div className="m3-card m3-card--forest">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                flexWrap: 'wrap',
                marginBlockEnd: '0.35rem',
              }}
            >
              <span className="m3-label-small" style={{ color: '#f1de97' }}>
                Clube CAMBLU
              </span>
              {profile.membershipActive && profile.membershipTier !== 'none' && (
                <ClubTierWaveChip tier={profile.membershipTier} />
              )}
            </div>
            <h2 style={{ marginBlockEnd: '0.4rem' }}>
              {profile.membershipActive
                ? `Plano ${profile.membershipTier.toUpperCase()} Ativo`
                : 'Ainda sem assinatura ativa'}
            </h2>
            <p style={{ color: '#d7ece0', marginBlockEnd: '1rem' }}>
              {profile.membershipActive
                ? `Seus descontos na Lojinha e benefícios em eventos são aplicados automaticamente.`
                : `Assine a partir de ${formatBrlFromCents(lowestMonthlyCents)}/mês para apoiar o CAMBLU e desbloquear descontos e eventos gratuitos.`}
            </p>
            <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <Link to={profile.membershipActive ? '/clube/cartao' : '/clube'} className="m3-btn m3-btn--gold btn-primary-25d">
                <Icon name="badge" size={18} />
                <span>{profile.membershipActive ? 'Carteirinha' : 'Ver Planos do Clube'}</span>
              </Link>
              {profile.membershipActive && (
                <button
                  type="button"
                  className="m3-btn m3-btn--outlined"
                  style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.4)' }}
                  disabled={cancelingClub}
                  onClick={() => setCancelDialogOpen(true)}
                >
                  <Icon name="cancel" size={18} />
                  <span>Cancelar Clube CAMBLU</span>
                </button>
              )}
            </div>
          </div>

          <M3Dialog
            open={cancelDialogOpen}
            onClose={() => !cancelingClub && setCancelDialogOpen(false)}
            title="Cancelar assinatura do Clube CAMBLU?"
          >
            <div className="m3-motion-panel" style={{ display: 'grid', gap: '1rem' }}>
              <p style={{ margin: 0 }}>
                Ao confirmar, sua assinatura do plano <strong>{profile.membershipTier.toUpperCase()}</strong> será encerrada
                imediatamente, interrompendo eventuais cobranças recorrentes no Stripe e desativando o cartão digital e
                os descontos do Clube.
              </p>
              <div style={{ display: 'flex', gap: '0.65rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="m3-btn m3-btn--outlined"
                  disabled={cancelingClub}
                  onClick={() => setCancelDialogOpen(false)}
                >
                  Manter assinatura
                </button>
                <button
                  type="button"
                  className="m3-btn m3-btn--filled"
                  style={{ background: 'var(--md-sys-color-error)', color: '#ffffff' }}
                  disabled={cancelingClub}
                  onClick={async () => {
                    setCancelingClub(true);
                    try {
                      await cancelClubMembership();
                      setCancelDialogOpen(false);
                      notify('Assinatura do Clube CAMBLU cancelada.');
                    } catch (err) {
                      notify(
                        err instanceof Error ? err.message : 'Erro ao cancelar assinatura do Clube CAMBLU.',
                        'error',
                      );
                    } finally {
                      setCancelingClub(false);
                    }
                  }}
                >
                  <Icon name="cancel" size={18} />
                  <span>{cancelingClub ? 'Cancelando...' : 'Confirmar Cancelamento'}</span>
                </button>
              </div>
            </div>
          </M3Dialog>

          <div className="m3-card m3-card--tonal">
            <h3 style={{ marginBlockEnd: '0.5rem' }}>
              Para que usamos cada dado?
            </h3>
            <ul style={{ margin: 0, paddingInlineStart: '1.2rem', display: 'grid', gap: '0.35rem' }} className="m3-body-medium">
              <li>
                <strong>CPF:</strong> obrigatório nos certificados de horas complementares (AACCs) e transferência de ingressos.
              </li>
              <li>
                <strong>WhatsApp:</strong> contato direto no checklist de entrega da Lojinha.
              </li>
              <li>
                <strong>Calouro + Camiseta:</strong> organização da recepção e benefício de camiseta do Clube CAMBLU.
              </li>
            </ul>
          </div>
        </aside>
      </div>
    </section>
  );
}
