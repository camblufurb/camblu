import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useAppData } from '../context/AppDataContext';
import { useToast } from '../components/ToastProvider';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import { M3Dialog } from '../components/M3Dialog';
import { DemandProcessDetail } from '../components/DemandProcessDetail';
import { logError } from '../lib/logger';
import { CAMBLU_MULHER_INFO } from '../data/institutional';
import {
  buildReceiptText,
  DEMAND_STATUS_META,
  DEMAND_TOPICS,
  formatDemandDateTime,
  formatFileSize,
  getAttachmentIcon,
  MAX_ATTACHMENTS_PER_EVENT,
  MAX_DEMAND_ATTACHMENT_BYTES,
  normalizeAccessKey,
  normalizeProtocolNumber,
  validateAttachmentFile,
} from '../lib/demands';
import {
  createDemandProcess,
  lookupDemandByProtocol,
  readSavedAnonymousProtocols,
  removeSavedAnonymousProtocol,
  saveAnonymousProtocolLocally,
  type AnonymousCredentials,
  type CreateDemandResult,
} from '../lib/demandsService';
import type { DemandSubmission, DemandTopic, SavedAnonymousProtocol } from '../types/domain';

type DemandsTab = 'nova' | 'acompanhar' | 'mulher';

const TABS: ReadonlyArray<{ id: DemandsTab; label: string; shortLabel: string; icon: string }> = [
  { id: 'nova', label: 'Nova Demanda', shortLabel: 'Nova', icon: 'edit_document' },
  { id: 'acompanhar', label: 'Acompanhar Processo', shortLabel: 'Acompanhar', icon: 'folder_managed' },
  { id: 'mulher', label: 'CAMBLU Mulher', shortLabel: 'CAMBLU Mulher', icon: 'shield_with_heart' },
];

const VIOLENCE_ICONS: Record<string, string> = {
  Física: 'front_hand',
  Psicológica: 'psychology',
  Sexual: 'gpp_maybe',
  Patrimonial: 'account_balance_wallet',
  Moral: 'record_voice_over',
};

function resolveInitialTab(searchParams: URLSearchParams, routeProtocol?: string): DemandsTab {
  if (routeProtocol) return 'acompanhar';
  const raw = (searchParams.get('aba') || '').toLowerCase();
  if (raw === 'acompanhar' || raw === 'processos' || raw === 'eproc') return 'acompanhar';
  if (raw === 'mulher' || raw === 'camblu-mulher') return 'mulher';
  return 'nova';
}

export function DemandsPage() {
  const { profile, isAdmin, isDemoMode, signInWithGoogle } = useAuth();
  const { myDemands, demands, upsertDemandLocal } = useAppData();
  const { notify } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const { protocolo: routeProtocol } = useParams<{ protocolo?: string }>();

  const formHeadingId = useId();
  const lookupHeadingId = useId();
  const createFileInputRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const formTopRef = useRef<HTMLFormElement>(null);

  const [activeTab, setActiveTab] = useState<DemandsTab>(() => resolveInitialTab(searchParams, routeProtocol));

  // New demand form state
  const [topic, setTopic] = useState<DemandTopic>(() =>
    searchParams.get('topico') === 'CAMBLU Mulher' ? 'CAMBLU Mulher' : 'Demanda de turma',
  );
  const [trackingMode, setTrackingMode] = useState<'account' | 'anonymous'>(() =>
    searchParams.get('topico') === 'CAMBLU Mulher' ? 'anonymous' : profile ? 'account' : 'anonymous',
  );
  const [subject, setSubject] = useState('');
  const [senderName, setSenderName] = useState(profile?.name || '');
  const [senderEmail, setSenderEmail] = useState(profile?.email || '');
  const [turma, setTurma] = useState(profile?.turma || '');
  const [message, setMessage] = useState('');
  const [userAllowsPublic, setUserAllowsPublic] = useState(true);
  const [initialFiles, setInitialFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);

  // Demo login dialog (when not in Firebase mode)
  const [demoAuthOpen, setDemoAuthOpen] = useState(false);

  // Post-submission receipt dialog
  const [receipt, setReceipt] = useState<CreateDemandResult | null>(null);
  const [saveReceiptLocally, setSaveReceiptLocally] = useState(true);

  // Tracking & lookup state
  const [lookupProto, setLookupProto] = useState(() =>
    normalizeProtocolNumber(routeProtocol || searchParams.get('protocolo') || ''),
  );
  const [lookupKey, setLookupKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [savedProtocols, setSavedProtocols] = useState<SavedAnonymousProtocol[]>(() => readSavedAnonymousProtocols());

  // Opened dossier
  const [activeProcess, setActiveProcess] = useState<DemandSubmission | null>(null);
  const [activeAnonCreds, setActiveAnonCreds] = useState<AnonymousCredentials | undefined>(undefined);

  // Keep tab synced with query string changes (e.g. clicking "Minhas Demandas" or /camblu-mulher redirect)
  useEffect(() => {
    const nextTab = resolveInitialTab(searchParams, routeProtocol);
    setActiveTab(nextTab);
    const paramProto = normalizeProtocolNumber(routeProtocol || searchParams.get('protocolo') || '');
    if (paramProto) {
      setLookupProto(paramProto);
    }
  }, [searchParams, routeProtocol]);

  // Pre-fill profile fields once user logs in (without overwriting custom edits)
  useEffect(() => {
    if (!profile) return;
    setSenderName((prev) => prev || profile.name || '');
    setSenderEmail((prev) => prev || profile.email || '');
    setTurma((prev) => prev || profile.turma || '');
    if (topic !== 'CAMBLU Mulher') {
      setTrackingMode('account');
    }
  }, [profile, topic]);

  // Keep currently opened account-linked process live-synced with Firestore/AppDataContext updates
  useEffect(() => {
    if (!activeProcess) return;
    const synced =
      myDemands.find((d) => d.id === activeProcess.id) ||
      demands.find((d) => d.id === activeProcess.id);
    if (synced && synced.updatedAt > activeProcess.updatedAt) {
      setActiveProcess(synced);
    }
  }, [myDemands, demands, activeProcess]);

  // Auto-open protocol from URL when user already owns it
  useEffect(() => {
    const targetProto = normalizeProtocolNumber(routeProtocol || searchParams.get('protocolo') || '');
    if (!targetProto || activeProcess?.protocolNumber === targetProto) return;
    const owned = myDemands.find((d) => normalizeProtocolNumber(d.protocolNumber) === targetProto);
    if (owned) {
      setActiveProcess(owned);
      setActiveAnonCreds(undefined);
    }
  }, [routeProtocol, searchParams, myDemands, activeProcess?.protocolNumber]);

  const userActionCount = useMemo(
    () => myDemands.filter((d) => d.status === 'aguardando_usuario').length,
    [myDemands],
  );

  const selectTab = (next: DemandsTab) => {
    setActiveTab(next);
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'nova') nextParams.delete('aba');
    else nextParams.set('aba', next);
    setSearchParams(nextParams, { replace: true });
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let targetIdx: number | null = null;
    if (e.key === 'ArrowRight') targetIdx = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') targetIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') targetIdx = 0;
    else if (e.key === 'End') targetIdx = TABS.length - 1;
    if (targetIdx !== null) {
      e.preventDefault();
      selectTab(TABS[targetIdx].id);
      tabRefs.current[targetIdx]?.focus();
    }
  };

  const handleTopicChange = (next: DemandTopic) => {
    setTopic(next);
    if (next === 'CAMBLU Mulher') {
      setTrackingMode('anonymous');
    }
  };

  const handleStartCambluMulherReport = () => {
    setTopic('CAMBLU Mulher');
    setTrackingMode('anonymous');
    selectTab('nova');
    window.setTimeout(() => {
      formTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  const handleInlineGoogleLogin = async () => {
    if (isDemoMode) {
      setDemoAuthOpen(true);
      return;
    }
    try {
      await signInWithGoogle('student');
      setTrackingMode('account');
      notify('Login realizado! Agora você pode acompanhar o processo direto pela sua conta.');
    } catch (err) {
      logError('Auth', 'DemandsPage.handleInlineGoogleLogin', err);
      notify('Não foi possível concluir o login com Google.', 'error');
    }
  };

  const handleDemoLogin = async (role: 'student' | 'admin') => {
    try {
      await signInWithGoogle(role);
      setDemoAuthOpen(false);
      setTrackingMode('account');
      notify(role === 'admin' ? 'Conectado como Gestão CAMBLU (Demo).' : 'Conectado como Estudante Demo.');
    } catch {
      notify('Erro ao entrar no perfil selecionado.', 'error');
    }
  };

  const handleAddInitialFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length === 0) return;

    const next = [...initialFiles];
    for (const file of picked) {
      if (next.length >= MAX_ATTACHMENTS_PER_EVENT) {
        notify(`Limite de ${MAX_ATTACHMENTS_PER_EVENT} arquivos por movimentação.`, 'info');
        break;
      }
      const check = validateAttachmentFile(file, MAX_DEMAND_ATTACHMENT_BYTES);
      if (!check.ok) {
        notify(check.error, 'error');
        continue;
      }
      next.push(file);
    }
    setInitialFiles(next);
  };

  const handleRemoveInitialFile = (idx: number) => {
    setInitialFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (message.trim().length < 5) {
      notify('Escreva a descrição da demanda com pelo menos 5 caracteres.', 'error');
      return;
    }
    if (trackingMode === 'account' && !profile) {
      notify('Faça login com sua Conta Google ou altere para "Envio Anônimo com Protocolo".', 'error');
      return;
    }

    setSending(true);
    try {
      const result = await createDemandProcess({
        topic,
        subject: subject.trim() || undefined,
        trackingMode,
        userAllowsPublic,
        senderName: trackingMode === 'account' ? senderName : undefined,
        senderEmail: trackingMode === 'account' ? senderEmail : undefined,
        turma: turma.trim() || undefined,
        message: message.trim(),
        files: initialFiles,
        currentUser: profile,
      });

      upsertDemandLocal(result.demand);

      if (result.accessKey) {
        setSaveReceiptLocally(true);
        const updatedSaved = saveAnonymousProtocolLocally({
          protocolNumber: result.protocolNumber,
          accessKey: result.accessKey,
          topic: result.demand.topic,
          subject: result.demand.subject,
          savedAt: result.demand.createdAt,
        });
        setSavedProtocols(updatedSaved);
      }

      setReceipt(result);
      setSubject('');
      setMessage('');
      setUserAllowsPublic(true);
      setInitialFiles([]);
      notify(`Processo ${result.protocolNumber} autuado com sucesso!`);
    } catch (err) {
      logError('Demandas', 'DemandsPage.handleSubmit', err, { topic, trackingMode });
      notify(err instanceof Error ? err.message : 'Falha ao protocolar demanda.', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleCopyReceipt = async () => {
    if (!receipt) return;
    const text = receipt.accessKey
      ? `Protocolo: ${receipt.protocolNumber}\nChave de Acesso: ${receipt.accessKey}`
      : `Protocolo: ${receipt.protocolNumber}`;
    try {
      await navigator.clipboard.writeText(text);
      notify(receipt.accessKey ? 'Protocolo e Chave de Acesso copiados!' : 'Número de protocolo copiado!');
    } catch {
      notify('Não foi possível copiar automaticamente.', 'error');
    }
  };

  const handleDownloadReceipt = () => {
    if (!receipt) return;
    const content = buildReceiptText({
      protocolNumber: receipt.protocolNumber,
      accessKey: receipt.accessKey,
      topic: receipt.demand.topic,
      subject: receipt.demand.subject,
      createdAt: receipt.demand.createdAt,
      trackingMode: receipt.demand.trackingMode,
    });
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `comprovante-${receipt.protocolNumber}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const handleToggleSaveReceipt = (checked: boolean) => {
    setSaveReceiptLocally(checked);
    if (!receipt || !receipt.accessKey) return;
    if (checked) {
      setSavedProtocols(
        saveAnonymousProtocolLocally({
          protocolNumber: receipt.protocolNumber,
          accessKey: receipt.accessKey,
          topic: receipt.demand.topic,
          subject: receipt.demand.subject,
          savedAt: receipt.demand.createdAt,
        }),
      );
    } else {
      setSavedProtocols(removeSavedAnonymousProtocol(receipt.protocolNumber));
    }
  };

  const handleOpenCreatedProcess = () => {
    if (!receipt) return;
    setActiveProcess(receipt.demand);
    setActiveAnonCreds(
      receipt.accessKey
        ? { protocolNumber: receipt.protocolNumber, accessKey: receipt.accessKey }
        : undefined,
    );
    setLookupProto(receipt.protocolNumber);
    setLookupKey(receipt.accessKey || '');
    setReceipt(null);
    selectTab('acompanhar');
  };

  const executeLookup = async (proto: string, key: string) => {
    const cleanProto = normalizeProtocolNumber(proto);
    const cleanKey = key ? normalizeAccessKey(key) : '';
    if (!cleanProto) {
      notify('Informe o número do protocolo para consultar.', 'error');
      return;
    }

    setLookingUp(true);
    try {
      const found = await lookupDemandByProtocol({
        protocolNumber: cleanProto,
        accessKey: cleanKey || undefined,
        currentUser: profile,
        isAdmin,
        knownDemands: [...myDemands, ...demands],
      });
      setActiveProcess(found);
      setActiveAnonCreds(
        found.trackingMode === 'anonymous' && cleanKey
          ? { protocolNumber: found.protocolNumber, accessKey: cleanKey }
          : undefined,
      );
      if (found.trackingMode === 'anonymous' && cleanKey) {
        setSavedProtocols(
          saveAnonymousProtocolLocally({
            protocolNumber: found.protocolNumber,
            accessKey: cleanKey,
            topic: found.topic,
            subject: found.subject,
            savedAt: new Date().toISOString(),
          }),
        );
      }
      notify(`Processo ${found.protocolNumber} carregado.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Protocolo não encontrado.', 'error');
    } finally {
      setLookingUp(false);
    }
  };

  const handleLookupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeLookup(lookupProto, lookupKey);
  };

  const handleOpenSavedProtocol = (saved: SavedAnonymousProtocol) => {
    setLookupProto(saved.protocolNumber);
    setLookupKey(saved.accessKey);
    void executeLookup(saved.protocolNumber, saved.accessKey);
  };

  const handleRemoveSavedProtocol = (protocolNumber: string) => {
    setSavedProtocols(removeSavedAnonymousProtocol(protocolNumber));
    notify(`Protocolo ${protocolNumber} removido deste navegador.`, 'info');
  };

  const handleProcessUpdated = (updated: DemandSubmission) => {
    setActiveProcess(updated);
    upsertDemandLocal(updated);
  };

  const activeTabIndex = TABS.findIndex((t) => t.id === activeTab);
  const isAnonymousMode = trackingMode === 'anonymous';

  return (
    <section className="page-section container m3-reveal" style={{ display: 'grid', gap: '1.75rem' }}>
      {/* Hero Unificado: Ouvidoria eProc + CAMBLU Mulher */}
      <div className="m3-card m3-card--forest page-hero-card">
        <div className="page-hero-inner">
          <span className="m3-label-large" style={{ color: '#f1de97', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
            <Icon name="gavel" size={18} />
            <span>Sistema eProc Discente & Acolhimento Sigiloso</span>
          </span>
          <AnimatedClimateTitle tone="light" accessibleHeading="Demandas, Ouvidoria eProc e CAMBLU Mulher">
            DEMANDAS & AJUDA
          </AnimatedClimateTitle>
          <p className="page-hero-desc">
            Canal unificado de demandas acadêmicas, ouvidoria estudantil e acolhimento <strong>CAMBLU Mulher</strong>.
            Entre com sua Conta Google para acompanhar seus processos automaticamente ou envie de forma{' '}
            <strong>anônima</strong> com Nº de Protocolo e Chave de Acesso.
          </p>

          <div className="page-hero-actions" style={{ flexWrap: 'wrap' }}>
            {profile ? (
              <button
                type="button"
                className="m3-btn m3-btn--gold btn-primary-25d"
                onClick={() => selectTab('acompanhar')}
              >
                <Icon name="folder_managed" size={19} />
                <span>
                  Meus Processos ({myDemands.length})
                  {userActionCount > 0 ? ` · ${userActionCount} aguardando você` : ''}
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="m3-btn m3-btn--gold btn-primary-25d"
                onClick={handleInlineGoogleLogin}
              >
                <Icon name="login" size={19} />
                <span>Entrar com Google para Acompanhar</span>
              </button>
            )}

            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.34)' }}
              onClick={() => selectTab('mulher')}
            >
              <Icon name="shield_with_heart" size={19} />
              <span>CAMBLU Mulher & Rede de Apoio</span>
            </button>
            <Link
              to="/diario-oficial"
              className="m3-btn m3-btn--outlined"
              style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.34)' }}
            >
              <Icon name="newspaper" size={19} />
              <span>Diário Oficial</span>
            </Link>
          </div>
        </div>
      </div>

      {/* M3 Sliding Segmented Pill Tabs */}
      <div className="eproc-tabs-shell">
        <div
          className="m3-segmented-track eproc-segmented-track"
          role="tablist"
          aria-label="Seções da Central de Demandas e CAMBLU Mulher"
          style={
            {
              '--seg-count': TABS.length,
              '--seg-index': activeTabIndex,
            } as React.CSSProperties
          }
        >
          <span className="m3-segmented-pill" aria-hidden="true" />
          {TABS.map((tab, idx) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`demands-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className="m3-segmented-tab"
                onClick={() => selectTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                <Icon name={tab.icon} size={19} />
                <span className="eproc-tab-label-full">{tab.label}</span>
                <span className="eproc-tab-label-short">{tab.shortLabel}</span>
                {tab.id === 'acompanhar' && userActionCount > 0 && (
                  <span className="eproc-tab-counter" aria-label={`${userActionCount} pendências`}>
                    {userActionCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1 — NOVA DEMANDA (AUTUAÇÃO) */}
      {activeTab === 'nova' && (
        <div role="tabpanel" aria-labelledby="demands-tab-nova" className="m3-motion-panel">
          <form
            ref={formTopRef}
            onSubmit={handleSubmit}
            className="m3-card"
            aria-labelledby={formHeadingId}
            style={{ display: 'grid', gap: '1.5rem' }}
          >
            <div style={{ display: 'grid', gap: '0.25rem' }}>
              <h2 id={formHeadingId} style={{ margin: 0 }}>
                Autuar Nova Demanda
              </h2>
              <p className="text-muted" style={{ margin: 0, fontSize: '0.92rem' }}>
                Cada solicitação gera um protocolo eletrônico único para acompanhamento de despachos, envio de
                documentos e avaliação final.
              </p>
            </div>

            {/* Passo 1 — Modalidade de Acompanhamento */}
            <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.7rem' }}>
              <legend className="m3-title-large" style={{ marginBlockEnd: '0.25rem' }}>
                1. Como deseja acompanhar o processo?
              </legend>

              <div className="eproc-mode-grid" role="radiogroup" aria-label="Modalidade de acompanhamento">
                <div
                  className={`m3-card eproc-mode-card ${trackingMode === 'account' ? 'is-selected' : 'm3-card--tonal'}`}
                  role="radio"
                  aria-checked={trackingMode === 'account'}
                  tabIndex={0}
                  onClick={() => setTrackingMode('account')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setTrackingMode('account');
                    }
                  }}
                >
                  <div className="eproc-mode-head">
                    <span className="eproc-mode-icon">
                      <Icon name="account_circle" size={22} />
                    </span>
                    <div>
                      <strong>Pela minha Conta Google</strong>
                      <span className="m3-badge m3-badge--blue" style={{ marginInlineStart: '0.45rem', fontSize: '0.72rem' }}>
                        Automático
                      </span>
                    </div>
                  </div>
                  <p className="text-muted" style={{ margin: 0, fontSize: '0.86rem' }}>
                    Acompanhe tudo em <strong>Meus Processos</strong> sem precisar guardar chave e receba avisos no seu
                    e-mail quando a diretoria responder.
                  </p>

                  {trackingMode === 'account' && (
                    <div className="eproc-mode-auth-box" onClick={(e) => e.stopPropagation()}>
                      {profile ? (
                        <div className="eproc-signed-pill">
                          <Icon name="verified_user" size={18} />
                          <span>
                            Conectado como <strong>{profile.name}</strong> ({profile.email})
                          </span>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.65rem' }}>
                          <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                            Entre com Google antes de enviar para vincular à sua conta:
                          </span>
                          <button
                            type="button"
                            className="m3-btn m3-btn--filled btn-primary-25d"
                            style={{ minBlockSize: '38px', padding: '0.4rem 1rem', fontSize: '0.86rem' }}
                            onClick={handleInlineGoogleLogin}
                          >
                            <Icon name="login" size={17} />
                            <span>Entrar com Google</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div
                  className={`m3-card eproc-mode-card ${trackingMode === 'anonymous' ? 'is-selected' : 'm3-card--tonal'}`}
                  role="radio"
                  aria-checked={trackingMode === 'anonymous'}
                  tabIndex={0}
                  onClick={() => setTrackingMode('anonymous')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setTrackingMode('anonymous');
                    }
                  }}
                >
                  <div className="eproc-mode-head">
                    <span className="eproc-mode-icon eproc-mode-icon--gold">
                      <Icon name="visibility_off" size={22} />
                    </span>
                    <div>
                      <strong>Anônimo com Protocolo e Chave</strong>
                      <span className="m3-badge m3-badge--gold" style={{ marginInlineStart: '0.45rem', fontSize: '0.72rem' }}>
                        Sigilo Total
                      </span>
                    </div>
                  </div>
                  <p className="text-muted" style={{ margin: 0, fontSize: '0.86rem' }}>
                    Não vincula sua conta, nome nem e-mail. Você recebe um <strong>Nº de Protocolo</strong> e uma{' '}
                    <strong>Chave de Acesso</strong> para acompanhar, enviar documentos e avaliar anonimamente.
                  </p>
                </div>
              </div>
            </fieldset>

            {/* Passo 2 — Tópico */}
            <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.65rem' }}>
              <legend className="m3-title-large" style={{ marginBlockEnd: '0.25rem' }}>
                2. Selecione o tópico da demanda
              </legend>
              <div className="demand-topics-grid">
                {DEMAND_TOPICS.map((item) => {
                  const selected = topic === item.topic;
                  return (
                    <button
                      key={item.topic}
                      type="button"
                      className={`m3-card demand-topic-btn ${
                        selected
                          ? item.confidential
                            ? 'eproc-topic-btn--mulher-active'
                            : 'm3-card--gold'
                          : 'm3-card--tonal'
                      }`}
                      aria-pressed={selected}
                      onClick={() => handleTopicChange(item.topic)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                        <Icon name={item.icon} size={20} />
                        <strong>{item.topic}</strong>
                      </div>
                      <span style={{ fontSize: '0.82rem', opacity: 0.88 }}>{item.hint}</span>
                    </button>
                  );
                })}
              </div>

              {topic === 'CAMBLU Mulher' && (
                <div className="eproc-mulher-callout m3-reveal" role="note">
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <Icon name="shield_with_heart" size={24} />
                    <div style={{ display: 'grid', gap: '0.3rem', flex: 1, minInlineSize: '15rem' }}>
                      <strong>Acolhimento Sigiloso — CAMBLU Mulher</strong>
                      <p style={{ margin: 0, fontSize: '0.88rem' }}>
                        {CAMBLU_MULHER_INFO.confidentiality} Selecionamos o modo anônimo automaticamente para sua
                        segurança, mas você pode optar por vincular sua conta caso deseje retorno direto.
                      </p>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBlockStart: '0.25rem' }}>
                        <a href="tel:180" className="m3-btn m3-btn--outlined" style={{ minBlockSize: '34px', padding: '0.25rem 0.85rem', fontSize: '0.82rem' }}>
                          <Icon name="call" size={15} />
                          <span>Ligue 180 (24h gratuito)</span>
                        </a>
                        <button
                          type="button"
                          className="m3-btn m3-btn--text"
                          style={{ minBlockSize: '34px', padding: '0.25rem 0.75rem', fontSize: '0.82rem' }}
                          onClick={() => selectTab('mulher')}
                        >
                          <Icon name="info" size={16} />
                          <span>Ver todos os canais de apoio e tipos de violência</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </fieldset>

            {/* Passo 3 — Detalhes e Identificação */}
            <div style={{ display: 'grid', gap: '1rem' }}>
              <span className="m3-title-large">3. Detalhes da demanda e anexos</span>

              {!isAnonymousMode && (
                <div className="grid-two">
                  <div className="m3-field">
                    <label htmlFor="dem-name">Seu nome</label>
                    <input
                      id="dem-name"
                      name="senderName"
                      type="text"
                      className="m3-input"
                      autoComplete="name"
                      maxLength={140}
                      value={senderName}
                      onChange={(e) => setSenderName(e.target.value)}
                    />
                  </div>
                  <div className="m3-field">
                    <label htmlFor="dem-email">Seu e-mail para notificações</label>
                    <input
                      id="dem-email"
                      name="senderEmail"
                      type="email"
                      className="m3-input"
                      autoComplete="email"
                      maxLength={160}
                      value={senderEmail}
                      onChange={(e) => setSenderEmail(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div className="grid-two">
                <div className="m3-field">
                  <label htmlFor="dem-subject">Título / resumo curto (opcional)</label>
                  <input
                    id="dem-subject"
                    name="subject"
                    type="text"
                    className="m3-input"
                    maxLength={140}
                    placeholder="Ex.: Ajuste de cronograma de ambulatório da Turma 63"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                  />
                </div>
                <div className="m3-field">
                  <label htmlFor="dem-turma">Turma (opcional, apenas números)</label>
                  <input
                    id="dem-turma"
                    name="turma"
                    type="text"
                    inputMode="numeric"
                    className="m3-input"
                    maxLength={12}
                    placeholder="Ex.: 63"
                    value={turma}
                    onChange={(e) => setTurma(e.target.value.replace(/\D+/g, ''))}
                  />
                </div>
              </div>

              <div className="m3-field">
                <label htmlFor="dem-msg">
                  Descrição completa ({topic}) <span aria-hidden="true">*</span>
                </label>
                <textarea
                  id="dem-msg"
                  name="message"
                  className="m3-textarea"
                  required
                  minLength={5}
                  maxLength={4000}
                  placeholder="Descreva sua demanda, dúvida ou relato com o máximo de detalhes..."
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <span className="text-muted" style={{ fontSize: '0.78rem', justifySelf: 'end' }}>
                  {message.length}/4000 caracteres
                </span>
              </div>

              {/* Upload de anexos iniciais */}
              <div className="eproc-upload-zone">
                <input
                  ref={createFileInputRef}
                  type="file"
                  accept="application/pdf,image/jpeg,image/png,image/webp"
                  multiple
                  className="visually-hidden"
                  onChange={handleAddInitialFiles}
                />
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem' }}>
                  <button
                    type="button"
                    className="m3-btn m3-btn--outlined"
                    disabled={initialFiles.length >= MAX_ATTACHMENTS_PER_EVENT}
                    onClick={() => createFileInputRef.current?.click()}
                  >
                    <Icon name="upload_file" size={18} />
                    <span>
                      Anexar Documentos ou Prints ({initialFiles.length}/{MAX_ATTACHMENTS_PER_EVENT})
                    </span>
                  </button>
                  <span className="text-muted" style={{ fontSize: '0.8rem' }}>
                    Opcional · PDF, JPG, PNG ou WEBP até 10 MB por arquivo (privado)
                  </span>
                </div>

                {initialFiles.length > 0 && (
                  <div className="eproc-pending-files">
                    {initialFiles.map((file, idx) => (
                      <span key={`${file.name}-${idx}`} className="eproc-pending-file-chip">
                        <Icon name={getAttachmentIcon(file.type)} size={16} />
                        <span>{file.name}</span>
                        <small>({formatFileSize(file.size)})</small>
                        <button
                          type="button"
                          className="eproc-chip-remove"
                          aria-label={`Remover ${file.name}`}
                          onClick={() => handleRemoveInitialFile(idx)}
                        >
                          <Icon name="close" size={14} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="m3-card m3-card--tonal" style={{ padding: '0.95rem 1.1rem', display: 'grid', gap: '0.35rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontWeight: 650, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={userAllowsPublic}
                  onChange={(e) => setUserAllowsPublic(e.target.checked)}
                />
                <span>Permitir publicação no Diário Oficial do CAMBLU (com anonimidade)</span>
              </label>
              <p className="text-muted" style={{ margin: 0, fontSize: '0.84rem', paddingInlineStart: '1.65rem' }}>
                Ao marcar esta opção, sua demanda e sua futura resolução poderão ser listadas no{' '}
                <Link to="/diario-oficial">Diário Oficial</Link> pela gestão — sempre com{' '}
                <strong>anonimidade total</strong> (seu nome, e-mail e dados pessoais são ocultados com{' '}
                <code>[REDACTED]</code>).
              </p>
            </div>

            <div className="demand-submit-row">
              <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={sending}>
                <Icon name="send" size={18} />
                <span>
                  {sending
                    ? 'Protocolando demanda...'
                    : isAnonymousMode
                      ? 'Protocolar Demanda Anônima'
                      : 'Protocolar na Minha Conta'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 2 — ACOMPANHAR PROCESSO (eProc) */}
      {activeTab === 'acompanhar' && (
        <div role="tabpanel" aria-labelledby="demands-tab-acompanhar" className="m3-motion-panel" style={{ display: 'grid', gap: '1.5rem' }}>
          {activeProcess ? (
            <DemandProcessDetail
              demand={activeProcess}
              viewerRole="requester"
              anonymousCreds={activeAnonCreds}
              includeAuth={Boolean(profile && activeProcess.trackingMode === 'account')}
              onDemandUpdated={handleProcessUpdated}
              onClose={() => {
                setActiveProcess(null);
                setActiveAnonCreds(undefined);
              }}
            />
          ) : (
            <div className="eproc-track-layout">
              {/* Coluna 1 — Meus Processos (Conta Google) */}
              <section className="m3-card" aria-label="Processos vinculados à sua conta" style={{ display: 'grid', gap: '1rem', alignContent: 'start' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <h2 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                    <Icon name="account_circle" size={22} />
                    <span>Meus Processos (Conta)</span>
                  </h2>
                  {profile && (
                    <span className="m3-badge m3-badge--blue">{myDemands.length}</span>
                  )}
                </div>

                {!profile ? (
                  <div className="m3-card m3-card--tonal" style={{ display: 'grid', gap: '0.85rem', padding: '1.2rem' }}>
                    <p className="text-muted" style={{ margin: 0 }}>
                      Entre com sua Conta Google para visualizar automaticamente todas as demandas abertas por você,
                      responder solicitações da diretoria e avaliar atendimentos concluídos.
                    </p>
                    <div>
                      <button type="button" className="m3-btn m3-btn--filled btn-primary-25d" onClick={handleInlineGoogleLogin}>
                        <Icon name="login" size={18} />
                        <span>Entrar com Google</span>
                      </button>
                    </div>
                  </div>
                ) : myDemands.length === 0 ? (
                  <div className="m3-card m3-card--tonal" style={{ display: 'grid', gap: '0.75rem', padding: '1.2rem' }}>
                    <p className="text-muted" style={{ margin: 0 }}>
                      Nenhum processo vinculado à conta <strong>{profile.email}</strong> até o momento.
                    </p>
                    <div>
                      <button type="button" className="m3-btn m3-btn--outlined" onClick={() => selectTab('nova')}>
                        <Icon name="add_circle" size={18} />
                        <span>Protocolar primeira demanda</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="eproc-process-list">
                    {myDemands.map((d) => {
                      const meta = DEMAND_STATUS_META[d.status];
                      return (
                        <button
                          key={d.id}
                          type="button"
                          className={`eproc-process-row ${d.status === 'aguardando_usuario' ? 'is-action-needed' : ''}`}
                          onClick={() => {
                            setActiveProcess(d);
                            setActiveAnonCreds(undefined);
                          }}
                        >
                          <div className="eproc-process-row-top">
                            <code className="eproc-proto-inline">{d.protocolNumber}</code>
                            <span className={`m3-badge m3-badge--${meta.badgeTone}`} style={{ fontSize: '0.74rem' }}>
                              <Icon name={meta.icon} size={14} />
                              <span>{meta.shortLabel}</span>
                            </span>
                            <span className={`m3-badge ${d.confidential ? 'eproc-badge--mulher' : 'm3-badge--blue'}`} style={{ fontSize: '0.72rem' }}>
                              {d.topic}
                            </span>
                          </div>
                          <strong className="eproc-process-row-title">
                            {d.subject || d.message.slice(0, 90)}
                          </strong>
                          <div className="eproc-process-row-foot">
                            <span>
                              {d.events.length} {d.events.length === 1 ? 'movimentação' : 'movimentações'}
                            </span>
                            <span>Atualizado em {formatDemandDateTime(d.updatedAt)}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Coluna 2 — Consulta por Protocolo + Chave (Anônimo / eProc) */}
              <section className="m3-card" aria-labelledby={lookupHeadingId} style={{ display: 'grid', gap: '1rem', alignContent: 'start' }}>
                <div style={{ display: 'grid', gap: '0.25rem' }}>
                  <h2 id={lookupHeadingId} style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                    <Icon name="vpn_key" size={22} />
                    <span>Consultar por Protocolo e Chave</span>
                  </h2>
                  <p className="text-muted" style={{ margin: 0, fontSize: '0.88rem' }}>
                    Para processos abertos no modo <strong>anônimo</strong> (ou consulta direta), informe o Nº do
                    Protocolo e a Chave de Acesso do comprovante.
                  </p>
                </div>

                <search>
                  <form onSubmit={handleLookupSubmit} style={{ display: 'grid', gap: '0.9rem' }}>
                    <div className="m3-field">
                      <label htmlFor="lookup-proto">Nº do Protocolo</label>
                      <input
                        id="lookup-proto"
                        name="protocolNumber"
                        type="text"
                        className="m3-input"
                        placeholder="Ex.: CAMBLU-2026-0001"
                        autoCorrect="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        required
                        value={lookupProto}
                        onChange={(e) => setLookupProto(e.target.value.toUpperCase())}
                      />
                    </div>

                    <div className="m3-field">
                      <label htmlFor="lookup-key">Chave de Acesso (processo anônimo)</label>
                      <div className="eproc-key-input-wrap">
                        <input
                          id="lookup-key"
                          name="accessKey"
                          type={showKey ? 'text' : 'password'}
                          className="m3-input"
                          placeholder="Ex.: 7K3M-9P2Q"
                          autoCorrect="off"
                          autoCapitalize="characters"
                          spellCheck={false}
                          value={lookupKey}
                          onChange={(e) => setLookupKey(e.target.value.toUpperCase())}
                        />
                        <button
                          type="button"
                          className="m3-icon-btn"
                          aria-pressed={showKey}
                          aria-label={showKey ? 'Ocultar chave de acesso' : 'Mostrar chave de acesso'}
                          onClick={() => setShowKey((prev) => !prev)}
                        >
                          <Icon name={showKey ? 'visibility_off' : 'visibility'} size={19} />
                        </button>
                      </div>
                    </div>

                    <div>
                      <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={lookingUp}>
                        <Icon name="search" size={18} />
                        <span>{lookingUp ? 'Consultando...' : 'Abrir Autos do Processo'}</span>
                      </button>
                    </div>
                  </form>
                </search>

                {savedProtocols.length > 0 && (
                  <div style={{ display: 'grid', gap: '0.55rem', paddingBlockStart: '0.5rem', borderBlockStart: '1px solid var(--md-sys-color-outline-variant)' }}>
                    <span className="m3-label-large" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                      <Icon name="bookmark" size={16} />
                      <span>Protocolos anônimos salvos neste navegador</span>
                    </span>
                    <div className="eproc-saved-chips">
                      {savedProtocols.map((item) => (
                        <div key={item.protocolNumber} className="eproc-saved-chip">
                          <button
                            type="button"
                            className="eproc-saved-chip-main"
                            onClick={() => handleOpenSavedProtocol(item)}
                          >
                            <code>{item.protocolNumber}</code>
                            <span>{item.topic}</span>
                          </button>
                          <button
                            type="button"
                            className="eproc-chip-remove"
                            aria-label={`Remover protocolo ${item.protocolNumber} deste dispositivo`}
                            onClick={() => handleRemoveSavedProtocol(item.protocolNumber)}
                          >
                            <Icon name="close" size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {/* TAB 3 — CAMBLU MULHER (UNIFICADO) */}
      {activeTab === 'mulher' && (
        <div role="tabpanel" aria-labelledby="demands-tab-mulher" className="m3-motion-panel" style={{ display: 'grid', gap: '1.5rem' }}>
          <div className="m3-card eproc-mulher-hero" style={{ display: 'grid', gap: '0.9rem' }}>
            <span className="m3-label-large" style={{ color: '#f1de97', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
              <Icon name="shield_with_heart" size={19} />
              <span>Acolhimento, Escuta e Sigilo Absoluto</span>
            </span>
            <h2 style={{ margin: 0, color: '#ffffff' }}>CAMBLU Mulher</h2>
            <p style={{ margin: 0, color: '#e6f2ec', lineHeight: 1.65 }}>
              {CAMBLU_MULHER_INFO.intro}
            </p>
            <p style={{ margin: 0, color: '#f1de97', fontWeight: 650 }}>
              {CAMBLU_MULHER_INFO.confidentiality}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', marginBlockStart: '0.25rem' }}>
              <button
                type="button"
                className="m3-btn m3-btn--gold btn-primary-25d"
                onClick={handleStartCambluMulherReport}
              >
                <Icon name="lock" size={18} />
                <span>Enviar Relato Sigiloso / Anônimo</span>
              </button>
              <a
                href="tel:180"
                className="m3-btn m3-btn--outlined"
                style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.36)' }}
              >
                <Icon name="call" size={18} />
                <span>Emergência — Ligue 180</span>
              </a>
            </div>
          </div>

          <div className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
            <div style={{ display: 'grid', gap: '0.2rem' }}>
              <h2 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                <Icon name="support" size={22} />
                <span>Canais de Atendimento e Rede de Apoio</span>
              </h2>
              <p className="text-muted" style={{ margin: 0 }}>
                Além do acompanhamento interno e sigiloso pelo portal, você pode acionar diretamente serviços públicos e
                coletivos especializados em Blumenau.
              </p>
            </div>
            <div className="grid-two">
              {CAMBLU_MULHER_INFO.emergencyNumbers.map((item) => (
                <div key={item.label} className="m3-card m3-card--tonal" style={{ padding: '1.05rem', display: 'grid', gap: '0.35rem' }}>
                  <span className="m3-label-small" style={{ color: 'var(--camblu-action-blue)', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <Icon name="local_phone" size={15} />
                    <span>{item.label}</span>
                  </span>
                  <strong>{item.value}</strong>
                </div>
              ))}
            </div>
          </div>

          <div className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
            <div>
              <h2 style={{ margin: 0 }}>Tipos de Violência (Lei Maria da Penha — Lei nº 11.340)</h2>
              <p className="text-muted" style={{ margin: '0.25rem 0 0' }}>
                Informação para reconhecer situações que violam direitos humanos e exigem acolhimento, denúncia e proteção.
              </p>
            </div>
            <div className="grid-cards">
              {CAMBLU_MULHER_INFO.violenceTypes.map((v) => (
                <article key={v.title} className="m3-card m3-card--tonal" style={{ padding: '1.15rem', display: 'grid', gap: '0.45rem', alignContent: 'start' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span className="eproc-violence-icon" aria-hidden="true">
                      <Icon name={VIOLENCE_ICONS[v.title] || 'shield'} size={19} />
                    </span>
                    <h3 style={{ margin: 0 }}>Violência {v.title}</h3>
                  </div>
                  <p className="text-muted" style={{ margin: 0, fontSize: '0.92rem' }}>
                    {v.summary}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Diálogo Comprovante de Protocolo (eProc Receipt) */}
      <M3Dialog
        open={Boolean(receipt)}
        onClose={() => setReceipt(null)}
        title="Comprovante de Protocolo Eletrônico"
      >
        {receipt && (
          <div style={{ display: 'grid', gap: '1.1rem' }}>
            <div className="eproc-receipt-box">
              <span className="m3-badge m3-badge--success" style={{ inlineSize: 'fit-content' }}>
                <Icon name="verified" size={15} />
                <span>Processo Autuado</span>
              </span>

              <div className="eproc-receipt-codes">
                <div>
                  <span className="eproc-receipt-label">Nº do Protocolo</span>
                  <strong className="eproc-receipt-value">{receipt.protocolNumber}</strong>
                </div>
                {receipt.accessKey && (
                  <div>
                    <span className="eproc-receipt-label">Chave de Acesso (Anônima)</span>
                    <strong className="eproc-receipt-value eproc-receipt-value--key">{receipt.accessKey}</strong>
                  </div>
                )}
              </div>

              {receipt.accessKey ? (
                <p className="eproc-receipt-warn">
                  <Icon name="warning" size={18} />
                  <span>
                    <strong>Guarde sua Chave de Acesso!</strong> Por sigilo, ela é exibida somente agora e não pode ser
                    recuperada depois.
                  </span>
                </p>
              ) : (
                <p className="text-muted" style={{ margin: 0, fontSize: '0.88rem' }}>
                  Este processo foi vinculado à sua Conta Google. Você pode acompanhá-lo a qualquer momento na aba{' '}
                  <strong>Acompanhar Processo</strong>.
                </p>
              )}
            </div>

            {receipt.accessKey && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontSize: '0.88rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={saveReceiptLocally}
                  onChange={(e) => handleToggleSaveReceipt(e.target.checked)}
                />
                <span>Salvar acesso rápido neste navegador (desmarque se estiver em computador compartilhado)</span>
              </label>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
              <button type="button" className="m3-btn m3-btn--filled btn-primary-25d" onClick={handleOpenCreatedProcess}>
                <Icon name="folder_open" size={18} />
                <span>Abrir Processo Agora</span>
              </button>
              <button type="button" className="m3-btn m3-btn--tonal" onClick={handleCopyReceipt}>
                <Icon name="content_copy" size={17} />
                <span>{receipt.accessKey ? 'Copiar Protocolo e Chave' : 'Copiar Protocolo'}</span>
              </button>
              <button type="button" className="m3-btn m3-btn--outlined" onClick={handleDownloadReceipt}>
                <Icon name="download" size={17} />
                <span>Baixar Comprovante (.txt)</span>
              </button>
            </div>
          </div>
        )}
      </M3Dialog>

      {/* Diálogo de Login Demo (quando sem Firebase .env) */}
      <M3Dialog
        open={demoAuthOpen}
        onClose={() => setDemoAuthOpen(false)}
        title="Entrar no Portal CAMBLU (Demo)"
      >
        <p className="text-muted" style={{ marginBlockEnd: '1rem' }}>
          Escolha um perfil de demonstração para acompanhar processos pela conta:
        </p>
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          <button
            type="button"
            className="m3-btn m3-btn--filled btn-primary-25d"
            onClick={() => handleDemoLogin('student')}
          >
            <Icon name="school" />
            <span>Entrar como Estudante (Marina · Turma 63)</span>
          </button>
          <button
            type="button"
            className="m3-btn m3-btn--gold btn-primary-25d"
            onClick={() => handleDemoLogin('admin')}
          >
            <Icon name="admin_panel_settings" />
            <span>Entrar como Gestão CAMBLU (/back)</span>
          </button>
        </div>
      </M3Dialog>
    </section>
  );
}
