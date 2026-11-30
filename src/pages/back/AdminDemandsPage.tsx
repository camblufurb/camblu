import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAppData } from '../../context/AppDataContext';
import { useToast } from '../../components/ToastProvider';
import { Icon } from '../../components/Icon';
import { M3Dialog } from '../../components/M3Dialog';
import { DemandProcessDetail } from '../../components/DemandProcessDetail';
import {
  computeDemandsAdminSummary,
  DEMAND_STATUS_META,
  DEMAND_TOPICS,
  formatDemandDateTime,
  formatFileSize,
  getAttachmentIcon,
  MAX_ATTACHMENTS_PER_EVENT,
  MAX_DEMAND_ATTACHMENT_BYTES,
  redactTextForDiary,
  sortDemandsForAdmin,
  validateAttachmentFile,
} from '../../lib/demands';
import {
  adminCreateManualDemand,
  dispatchAdminDemandAction,
  getCambluMulherPinStatus,
  redactDiaryTextsWithAi,
  requestCambluMulherPinRecovery,
  resetCambluMulherPinWithCode,
  setupCambluMulherPin,
  updateDemandDiaryPublication,
  verifyCambluMulherPin,
} from '../../lib/demandsService';
import type { DemandStatus, DemandSubmission, DemandTopic } from '../../types/domain';

type AdminActionMode = 'event' | 'finalize';
type AdminPageTab = 'processos' | 'diario';
type StatusFilter = 'all' | 'action_needed' | 'aguardando_usuario' | 'em_revisao' | 'finalizada';

function renderWithRedactedPills(text: string) {
  const parts = text.split(/(\[REDACTED\])/g);
  return parts.map((part, idx) =>
    part === '[REDACTED]' ? (
      <span key={idx} className="camblu-redacted-pill">
        [REDACTED]
      </span>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

const ACTION_MODES: ReadonlyArray<{ id: AdminActionMode; label: string; icon: string }> = [
  { id: 'event', label: 'Novo Evento', icon: 'post_add' },
  { id: 'finalize', label: 'Finalizar Protocolo', icon: 'task_alt' },
];

const QUICK_EVENT_PRESETS: ReadonlyArray<{
  title: string;
  message: string;
  status: DemandStatus;
  requestResponse?: boolean;
}> = [
  {
    title: 'Confirmar recebimento',
    message:
      'Sua demanda foi recebida e lida pela gestão do CAMBLU. Ela já está na fila de atendimento e receberá novas atualizações em breve.',
    status: 'recebida',
  },
  {
    title: 'Em análise pela diretoria',
    message:
      'As informações e manifestações registradas nos eventos anteriores deste processo estão em debate interno pela Diretoria de Assuntos Acadêmicos do CAMBLU para definição dos próximos encaminhamentos.',
    status: 'em_analise',
  },
  {
    title: 'Pautado na reunião semanal do CAMBLU',
    message:
      'Sua demanda foi incluída na pauta da próxima reunião semanal da diretoria do CAMBLU para deliberação conjunta e definição das providências necessárias.',
    status: 'em_analise',
  },
  {
    title: 'Encaminhado à coordenação do curso',
    message:
      'O assunto foi formalmente encaminhado à Coordenação do Curso / Departamento de Medicina da FURB. Aguardamos o retorno oficial para dar sequência ao atendimento.',
    status: 'em_analise',
  },
  {
    title: 'Encaminhado à instâncias superiores',
    message:
      'Sua demanda foi encaminhada para a instância imediatamente superior às debatidas anteriormente e mais adequada ao seu caso (CITAR INSTITUIÇÃO). Estamos no aguardo de respostas.',
    status: 'em_analise',
  },
  {
    title: 'Retorno recebido',
    message:
      'Recebemos o retorno do (INSTITUIÇÃO) sobre esta demanda:\n\nRESPOSTA RECEBIDA\n\nEstamos avaliando os próximos passos para concluir o atendimento.',
    status: 'em_analise',
  },
  {
    title: 'Solicitar mais informações',
    message:
      'Para darmos continuidade ao atendimento desta demanda, precisamos de algumas informações ou documentos complementares. Por favor, responda a este protocolo anexando ou detalhando os itens solicitados.',
    status: 'aguardando_usuario',
    requestResponse: true,
  },
];

export function AdminDemandsPage() {
  const { demands, upsertDemandLocal } = useAppData();
  const { notify } = useToast();
  const actionHeadingId = useId();
  const adminFileInputRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<AdminPageTab>('processos');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [topicFilter, setTopicFilter] = useState<DemandTopic | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Admin dispatch form state
  const [actionMode, setActionMode] = useState<AdminActionMode>('event');
  const [requestResponse, setRequestResponse] = useState(false);
  const [dispatchTitle, setDispatchTitle] = useState('');
  const [dispatchMessage, setDispatchMessage] = useState('');
  const [nextStatus, setNextStatus] = useState<DemandStatus>('em_analise');
  const [reqItemDraft, setReqItemDraft] = useState('');
  const [requestedItems, setRequestedItems] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState('');
  const [notifyEmail, setNotifyEmail] = useState(true);
  const [dispatchFiles, setDispatchFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Publicar no Diário Oficial ao finalizar
  const [publishOnFinalize, setPublishOnFinalize] = useState(false);
  const [finalPubDemandText, setFinalPubDemandText] = useState('');
  const [finalPubResText, setFinalPubResText] = useState('');
  const [redactingAi, setRedactingAi] = useState(false);
  const finalPubDemandRef = useRef<HTMLTextAreaElement>(null);
  const finalPubResRef = useRef<HTMLTextAreaElement>(null);

  // Diálogo de edição de publicação no Diário Oficial (para qualquer processo)
  const [diaryDialogOpen, setDiaryDialogOpen] = useState(false);
  const [diaryTargetDemand, setDiaryTargetDemand] = useState<DemandSubmission | null>(null);
  const [diaryIsPublic, setDiaryIsPublic] = useState(true);
  const [diaryDemandText, setDiaryDemandText] = useState('');
  const [diaryResText, setDiaryResText] = useState('');
  const [savingDiary, setSavingDiary] = useState(false);
  const [confirmDeleteDiaryDemand, setConfirmDeleteDiaryDemand] = useState<DemandSubmission | null>(null);
  const [deletingDiary, setDeletingDiary] = useState(false);
  const diaryDemandRef = useRef<HTMLTextAreaElement>(null);
  const diaryResRef = useRef<HTMLTextAreaElement>(null);

  // Diálogo de cadastro manual de demanda
  const [manualOpen, setManualOpen] = useState(false);
  const [manualTopic, setManualTopic] = useState<DemandTopic>('Demanda de turma');
  const [manualSubject, setManualSubject] = useState('');
  const [manualTurma, setManualTurma] = useState('');
  const [manualSenderName, setManualSenderName] = useState('');
  const [manualSenderEmail, setManualSenderEmail] = useState('');
  const [manualAnon, setManualAnon] = useState(true);
  const [manualStatus, setManualStatus] = useState<DemandStatus>('recebida');
  const [manualMessage, setManualMessage] = useState('');
  const [manualResolution, setManualResolution] = useState('');
  const [manualIsPublic, setManualIsPublic] = useState(false);
  const [manualPubDemand, setManualPubDemand] = useState('');
  const [manualPubRes, setManualPubRes] = useState('');
  const [creatingManual, setCreatingManual] = useState(false);
  const manualPubDemandRef = useRef<HTMLTextAreaElement>(null);
  const manualPubResRef = useRef<HTMLTextAreaElement>(null);

  // PIN de 6 dígitos do CAMBLU Mulher
  const [mulherPinConfigured, setMulherPinConfigured] = useState<boolean | null>(null);
  const [mulherUnlocked, setMulherUnlocked] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('camblu.eproc.mulherUnlocked') === '1';
    } catch {
      return false;
    }
  });
  const [pinInput, setPinInput] = useState('');
  const [pinConfirmInput, setPinConfirmInput] = useState('');
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [recoveryNewPin, setRecoveryNewPin] = useState('');
  const [demoRecoveryHint, setDemoRecoveryHint] = useState<string | null>(null);

  const summary = useMemo(() => computeDemandsAdminSummary(demands), [demands]);
  const sortedDemands = useMemo(() => sortDemandsForAdmin(demands), [demands]);

  useEffect(() => {
    let active = true;
    void getCambluMulherPinStatus()
      .then((res) => {
        if (active) setMulherPinConfigured(res.configured);
      })
      .catch(() => {
        if (active) setMulherPinConfigured(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const unlockMulherSession = () => {
    setMulherUnlocked(true);
    try {
      sessionStorage.setItem('camblu.eproc.mulherUnlocked', '1');
    } catch {
      // ignore
    }
  };

  const lockMulherSession = () => {
    setMulherUnlocked(false);
    try {
      sessionStorage.removeItem('camblu.eproc.mulherUnlocked');
    } catch {
      // ignore
    }
    notify('Acesso ao CAMBLU Mulher bloqueado.', 'info');
  };

  const handleVerifyMulherPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(pinInput)) {
      notify('Digite os 6 dígitos numéricos do PIN.', 'error');
      return;
    }
    setPinBusy(true);
    try {
      await verifyCambluMulherPin(pinInput);
      unlockMulherSession();
      setPinInput('');
      notify('Acesso aos relatos do CAMBLU Mulher desbloqueado.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'PIN incorreto.', 'error');
    } finally {
      setPinBusy(false);
    }
  };

  const handleSetupMulherPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(pinInput)) {
      notify('O PIN deve ter exatamente 6 dígitos numéricos.', 'error');
      return;
    }
    if (pinInput !== pinConfirmInput) {
      notify('A confirmação do PIN não confere.', 'error');
      return;
    }
    setPinBusy(true);
    try {
      await setupCambluMulherPin({
        pin: pinInput,
        currentPin: mulherPinConfigured ? currentPinInput : undefined,
      });
      setMulherPinConfigured(true);
      unlockMulherSession();
      setPinInput('');
      setPinConfirmInput('');
      setCurrentPinInput('');
      setPinDialogOpen(false);
      notify('PIN de 6 dígitos do CAMBLU Mulher salvo com sucesso!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível salvar o PIN.', 'error');
    } finally {
      setPinBusy(false);
    }
  };

  const handleRequestPinRecovery = async () => {
    setPinBusy(true);
    try {
      const res = await requestCambluMulherPinRecovery();
      setRecoveryMode(true);
      if (res.demoRecoveryCode) {
        setDemoRecoveryHint(res.demoRecoveryCode);
        notify(`Modo Demo: código de recuperação gerado (${res.demoRecoveryCode}).`, 'info');
      } else {
        setDemoRecoveryHint(null);
        notify(`Código de recuperação enviado para ${res.sentTo}!`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao enviar código de recuperação.', 'error');
    } finally {
      setPinBusy(false);
    }
  };

  const handleResetPinWithCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(recoveryCodeInput) || !/^\d{6}$/.test(recoveryNewPin)) {
      notify('Informe o código de 6 dígitos e o novo PIN de 6 dígitos.', 'error');
      return;
    }
    setPinBusy(true);
    try {
      await resetCambluMulherPinWithCode({
        recoveryCode: recoveryCodeInput,
        newPin: recoveryNewPin,
      });
      setMulherPinConfigured(true);
      unlockMulherSession();
      setRecoveryMode(false);
      setRecoveryCodeInput('');
      setRecoveryNewPin('');
      setDemoRecoveryHint(null);
      setPinDialogOpen(false);
      notify('PIN do CAMBLU Mulher redefinido e desbloqueado!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível redefinir o PIN.', 'error');
    } finally {
      setPinBusy(false);
    }
  };

  const filteredDemands = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedDemands.filter((d) => {
      if (statusFilter === 'action_needed' && !DEMAND_STATUS_META[d.status].needsAdminAction) return false;
      if (statusFilter === 'aguardando_usuario' && d.status !== 'aguardando_usuario') return false;
      if (statusFilter === 'em_revisao' && d.status !== 'em_revisao') return false;
      if (statusFilter === 'finalizada' && d.status !== 'finalizada') return false;
      if (topicFilter !== 'all' && d.topic !== topicFilter) return false;
      if (!q) return true;
      const haystack = [
        d.protocolNumber,
        d.topic,
        d.subject || '',
        d.message,
        d.senderName || '',
        d.senderEmail || '',
        d.turma || '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [sortedDemands, searchQuery, statusFilter, topicFilter]);

  const selectedDemand = useMemo<DemandSubmission | null>(() => {
    if (selectedId) {
      const exact = demands.find((d) => d.id === selectedId);
      if (exact) return exact;
    }
    return filteredDemands[0] || null;
  }, [demands, filteredDemands, selectedId]);

  useEffect(() => {
    if (!selectedDemand) return;
    setNotifyEmail(!selectedDemand.anonymous && Boolean(selectedDemand.senderEmail));
    const shouldPrecheck = Boolean(
      selectedDemand.isPublic || (selectedDemand.userAllowsPublic && !selectedDemand.confidential),
    );
    setPublishOnFinalize(shouldPrecheck);
    setFinalPubDemandText(
      selectedDemand.publicDemandText ||
        redactTextForDiary(selectedDemand.message, [selectedDemand.senderName, selectedDemand.senderEmail]),
    );
    setFinalPubResText(selectedDemand.publicResolutionText || '');
  }, [
    selectedDemand?.id,
    selectedDemand?.anonymous,
    selectedDemand?.senderEmail,
    selectedDemand?.senderName,
    selectedDemand?.isPublic,
    selectedDemand?.userAllowsPublic,
    selectedDemand?.confidential,
    selectedDemand?.message,
    selectedDemand?.publicDemandText,
    selectedDemand?.publicResolutionText,
  ]);

  const handleAiRedact = async (params: {
    subject?: string;
    demandText: string;
    resolutionText: string;
    events?: DemandSubmission['events'];
    knownNames?: Array<string | null | undefined>;
    onApplied: (redactedDemand: string, redactedResolution: string) => void;
  }) => {
    setRedactingAi(true);
    try {
      const res = await redactDiaryTextsWithAi({
        subject: params.subject,
        demandText: params.demandText,
        resolutionText: params.resolutionText,
        events: params.events,
        knownNames: params.knownNames,
      });
      params.onApplied(res.redactedDemandText, res.redactedResolutionText);
      notify(
        res.usedAi
          ? 'Publicação gerada com síntese do processo, dos autos e [REDACTED] aplicados!'
          : 'Síntese gerada e dados identificáveis ocultados com [REDACTED].',
        'info',
      );
    } catch {
      notify('Não foi possível gerar a publicação automática.', 'error');
    } finally {
      setRedactingAi(false);
    }
  };

  const applyRedactedToSelectedText = (
    targets: Array<{
      ref: React.RefObject<HTMLTextAreaElement | null>;
      value: string;
      setter: (next: string) => void;
    }>,
  ) => {
    const matched = targets.find((t) => {
      const el = t.ref.current;
      return Boolean(el && (el.selectionStart ?? 0) !== (el.selectionEnd ?? 0));
    });
    if (!matched || !matched.ref.current) {
      notify('Selecione um nome ou trecho em um dos campos de texto para aplicar [REDACTED].', 'info');
      return;
    }
    const el = matched.ref.current;
    const start = el.selectionStart ?? matched.value.length;
    const end = el.selectionEnd ?? matched.value.length;
    const next = `${matched.value.slice(0, start)}[REDACTED]${matched.value.slice(end)}`;
    matched.setter(next);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + '[REDACTED]'.length, start + '[REDACTED]'.length);
    });
  };

  const handleAddReqItem = () => {
    const clean = reqItemDraft.trim();
    if (!clean) return;
    if (requestedItems.length >= 10) {
      notify('Máximo de 10 itens por solicitação.', 'info');
      return;
    }
    setRequestedItems((prev) => [...prev, clean]);
    setReqItemDraft('');
  };

  const handleRemoveReqItem = (idx: number) => {
    setRequestedItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleAddAdminFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length === 0) return;

    const next = [...dispatchFiles];
    for (const file of picked) {
      if (next.length >= MAX_ATTACHMENTS_PER_EVENT) {
        notify(`Máximo de ${MAX_ATTACHMENTS_PER_EVENT} anexos por despacho.`, 'info');
        break;
      }
      const check = validateAttachmentFile(file, MAX_DEMAND_ATTACHMENT_BYTES);
      if (!check.ok) {
        notify(check.error, 'error');
        continue;
      }
      next.push(file);
    }
    setDispatchFiles(next);
  };

  const handleRemoveAdminFile = (idx: number) => {
    setDispatchFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleDispatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDemand) return;
    if (dispatchMessage.trim().length < 3) {
      notify('Escreva o texto do despacho antes de registrar.', 'error');
      return;
    }

    const isRequest = actionMode === 'event' && requestResponse;
    const resolvedAction =
      actionMode === 'finalize' ? 'finalize' : isRequest ? 'request' : 'update';

    const finalItems = isRequest
      ? [...requestedItems, ...(reqItemDraft.trim() ? [reqItemDraft.trim()] : [])]
      : undefined;

    setSubmitting(true);
    try {
      const result = await dispatchAdminDemandAction(selectedDemand, {
        action: resolvedAction,
        title: dispatchTitle.trim() || undefined,
        message: dispatchMessage.trim(),
        nextStatus: resolvedAction === 'update' ? nextStatus : undefined,
        requestedItems: finalItems,
        dueDate: isRequest && dueDate ? dueDate : undefined,
        notifyEmail: !selectedDemand.anonymous && Boolean(selectedDemand.senderEmail) && notifyEmail,
        ...(resolvedAction === 'finalize'
          ? {
              publishToDiary: publishOnFinalize,
              publicDemandText: publishOnFinalize
                ? finalPubDemandText.trim() ||
                  redactTextForDiary(selectedDemand.message, [selectedDemand.senderName, selectedDemand.senderEmail])
                : undefined,
              publicResolutionText: publishOnFinalize
                ? finalPubResText.trim() ||
                  redactTextForDiary(dispatchMessage.trim(), [selectedDemand.senderName, selectedDemand.senderEmail])
                : undefined,
            }
          : {}),
        files: dispatchFiles,
      });

      upsertDemandLocal(result.demand);
      setDispatchTitle('');
      setDispatchMessage('');
      setRequestResponse(false);
      setNextStatus('em_analise');
      setRequestedItems([]);
      setReqItemDraft('');
      setDueDate('');
      setDispatchFiles([]);

      const label =
        resolvedAction === 'request'
          ? 'Novo evento com solicitação enviado! O processo aguarda retorno do solicitante.'
          : resolvedAction === 'finalize'
            ? 'Protocolo finalizado! O solicitante já pode avaliar ou solicitar revisão.'
            : 'Novo evento registrado na linha do tempo do processo.';
      notify(result.notifiedByEmail ? `${label} (E-mail enviado)` : label);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao registrar despacho.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const openDiaryEditor = (target?: DemandSubmission) => {
    const demandTarget = target || selectedDemand;
    if (!demandTarget) return;
    const latestFinal = [...demandTarget.events].reverse().find((ev) => ev.type === 'finalizacao');
    setDiaryTargetDemand(demandTarget);
    setDiaryIsPublic(Boolean(demandTarget.isPublic));
    setDiaryDemandText(
      demandTarget.publicDemandText ||
        redactTextForDiary(demandTarget.message, [demandTarget.senderName, demandTarget.senderEmail]),
    );
    setDiaryResText(
      demandTarget.publicResolutionText ||
        (latestFinal
          ? redactTextForDiary(latestFinal.message, [demandTarget.senderName, demandTarget.senderEmail])
          : ''),
    );
    setDiaryDialogOpen(true);
  };

  const handleSaveDiaryDialog = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = diaryTargetDemand || selectedDemand;
    if (!target) return;
    setSavingDiary(true);
    try {
      const updated = await updateDemandDiaryPublication({
        demand: target,
        isPublic: diaryIsPublic,
        publicDemandText: diaryDemandText,
        publicResolutionText: diaryResText.trim() ? diaryResText.trim() : null,
      });
      upsertDemandLocal(updated);
      setDiaryDialogOpen(false);
      setDiaryTargetDemand(null);
      notify(
        diaryIsPublic
          ? 'Publicação no Diário Oficial salva!'
          : 'Processo removido do Diário Oficial.',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao salvar publicação no Diário.', 'error');
    } finally {
      setSavingDiary(false);
    }
  };

  const handleConfirmDeleteDiary = async () => {
    if (!confirmDeleteDiaryDemand) return;
    setDeletingDiary(true);
    try {
      const updated = await updateDemandDiaryPublication({
        demand: confirmDeleteDiaryDemand,
        isPublic: false,
      });
      upsertDemandLocal(updated);
      setConfirmDeleteDiaryDemand(null);
      notify('Publicação removida do Diário Oficial.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao remover publicação do Diário.', 'error');
    } finally {
      setDeletingDiary(false);
    }
  };

  const handleManualCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (manualMessage.trim().length < 5) {
      notify('Descreva a demanda com pelo menos 5 caracteres.', 'error');
      return;
    }
    setCreatingManual(true);
    try {
      const created = await adminCreateManualDemand({
        topic: manualTopic,
        subject: manualSubject.trim() || undefined,
        turma: manualTurma.trim() || undefined,
        senderName: manualAnon ? undefined : manualSenderName.trim() || undefined,
        senderEmail: manualAnon ? undefined : manualSenderEmail.trim() || undefined,
        anonymous: manualAnon,
        status: manualStatus,
        message: manualMessage.trim(),
        resolutionMessage: manualStatus === 'finalizada' ? manualResolution.trim() || undefined : undefined,
        isPublic: manualIsPublic,
        publicDemandText: manualIsPublic
          ? manualPubDemand.trim() || redactTextForDiary(manualMessage, [manualSenderName, manualSenderEmail])
          : undefined,
        publicResolutionText:
          manualIsPublic && manualStatus === 'finalizada'
            ? manualPubRes.trim() || redactTextForDiary(manualResolution, [manualSenderName, manualSenderEmail])
            : undefined,
      });
      upsertDemandLocal(created);
      setSelectedId(created.id);
      setManualOpen(false);
      setManualSubject('');
      setManualTurma('');
      setManualSenderName('');
      setManualSenderEmail('');
      setManualAnon(true);
      setManualStatus('recebida');
      setManualMessage('');
      setManualResolution('');
      setManualIsPublic(false);
      setManualPubDemand('');
      setManualPubRes('');
      notify(`Demanda ${created.protocolNumber} cadastrada manualmente!`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao cadastrar demanda manual.', 'error');
    } finally {
      setCreatingManual(false);
    }
  };

  const publishedDemands = useMemo(
    () =>
      [...demands]
        .filter((d) => d.isPublic)
        .sort((a, b) => (b.publishedAt || b.updatedAt).localeCompare(a.publishedAt || a.updatedAt)),
    [demands],
  );

  const actionModeIdx = ACTION_MODES.findIndex((m) => m.id === actionMode);
  const canEmailRequester = Boolean(selectedDemand && !selectedDemand.anonymous && selectedDemand.senderEmail);
  const activeDiaryTarget = diaryTargetDemand || selectedDemand;

  return (
    <div className="m3-motion-panel" style={{ display: 'grid', gap: '1.5rem' }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.85rem' }}>
        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <h1 style={{ margin: 0 }}>Demandas, Ouvidoria eProc & CAMBLU Mulher</h1>
          <p className="text-muted" style={{ margin: 0 }}>
            Gerencie processos autuados em <code>/demandas</code>, cadastre demandas manuais e publique resoluções
            anonimizadas no Diário Oficial.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
          <button
            type="button"
            className="m3-btn m3-btn--filled btn-primary-25d"
            onClick={() => setManualOpen(true)}
          >
            <Icon name="add_circle" size={18} />
            <span>Nova Demanda Manual</span>
          </button>
          <button
            type="button"
            className={`m3-btn ${activeTab === 'diario' ? 'm3-btn--tonal' : 'm3-btn--outlined'}`}
            aria-pressed={activeTab === 'diario'}
            onClick={() => setActiveTab((prev) => (prev === 'diario' ? 'processos' : 'diario'))}
          >
            <Icon name="newspaper" size={18} />
            <span>Diário Oficial ({publishedDemands.length})</span>
          </button>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            onClick={() => {
              setRecoveryMode(false);
              setPinDialogOpen(true);
            }}
          >
            <Icon name={mulherUnlocked ? 'lock_open' : 'lock'} size={18} />
            <span>PIN CAMBLU Mulher</span>
          </button>
          {mulherUnlocked && (
            <button
              type="button"
              className="m3-btn m3-btn--text"
              onClick={lockMulherSession}
              title="Bloquear visualização de relatos CAMBLU Mulher"
            >
              <Icon name="lock" size={18} />
              <span>Bloquear Mulher</span>
            </button>
          )}
        </div>
      </header>

      {/* KPIs eProc */}
      <section className="admin-eproc-kpis" aria-label="Indicadores de Demandas">
        <div className="m3-card admin-eproc-kpi">
          <span className="m3-label-small text-muted">Total de Processos</span>
          <strong className="admin-eproc-kpi-val">{summary.total}</strong>
          <span className="text-muted" style={{ fontSize: '0.78rem' }}>
            {summary.cambluMulher} CAMBLU Mulher
          </span>
        </div>

        <div className="m3-card admin-eproc-kpi" style={{ borderColor: summary.needsAdminAction > 0 ? 'var(--camblu-action-blue)' : undefined }}>
          <span className="m3-label-small text-muted">Ação da Diretoria</span>
          <strong className="admin-eproc-kpi-val" style={{ color: 'var(--camblu-action-blue)' }}>
            {summary.needsAdminAction}
          </strong>
          <span className="text-muted" style={{ fontSize: '0.78rem' }}>
            {summary.recebida} novas · {summary.emAndamento} em fluxo
          </span>
        </div>

        <div className="m3-card admin-eproc-kpi">
          <span className="m3-label-small text-muted">Aguardando Aluno</span>
          <strong className="admin-eproc-kpi-val">{summary.aguardandoUsuario}</strong>
          <span className="text-muted" style={{ fontSize: '0.78rem' }}>Docs / respostas pendentes</span>
        </div>

        <div className="m3-card admin-eproc-kpi" style={{ borderColor: summary.emRevisao > 0 ? 'var(--md-sys-color-error)' : undefined }}>
          <span className="m3-label-small text-muted">Em Revisão</span>
          <strong className="admin-eproc-kpi-val" style={{ color: summary.emRevisao > 0 ? 'var(--md-sys-color-error)' : undefined }}>
            {summary.emRevisao}
          </strong>
          <span className="text-muted" style={{ fontSize: '0.78rem' }}>Reabertas com comentário</span>
        </div>

        <div className="m3-card admin-eproc-kpi">
          <span className="m3-label-small text-muted">Finalizadas</span>
          <strong className="admin-eproc-kpi-val" style={{ color: 'var(--md-sys-color-success)' }}>
            {summary.finalizada}
          </strong>
          <span className="text-muted" style={{ fontSize: '0.78rem' }}>
            {summary.averageRating !== null
              ? `Nota média ${summary.averageRating}/5 (${summary.evaluatedCount})`
              : 'Sem avaliações ainda'}
          </span>
        </div>
      </section>

      {activeTab === 'diario' ? (
        <section className="m3-motion-panel" aria-label="Gerenciar publicações do Diário Oficial" style={{ display: 'grid', gap: '1rem' }}>
          <div className="m3-card" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.85rem', padding: '1rem 1.2rem' }}>
            <div style={{ display: 'grid', gap: '0.2rem' }}>
              <h2 style={{ margin: 0, fontSize: '1.15rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <Icon name="newspaper" size={20} />
                <span>Publicações do Diário Oficial ({publishedDemands.length})</span>
              </h2>
              <p className="text-muted" style={{ margin: 0, fontSize: '0.86rem' }}>
                Edite o texto anonimizado ou remova publicações exibidas em <code>/diario-oficial</code>.
              </p>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                onClick={() => setActiveTab('processos')}
              >
                <Icon name="arrow_back" size={18} />
                <span>Voltar aos Processos</span>
              </button>
              <Link to="/diario-oficial" className="m3-btn m3-btn--tonal">
                <Icon name="open_in_new" size={18} />
                <span>Abrir Página Pública</span>
              </Link>
            </div>
          </div>

          {publishedDemands.length === 0 ? (
            <article className="m3-card" style={{ textAlign: 'center', padding: '2.2rem 1.5rem' }}>
              <Icon name="newspaper" size={40} className="text-muted" />
              <h3 style={{ marginBlockStart: '0.6rem', marginBlockEnd: '0.35rem' }}>Nenhuma publicação no Diário Oficial</h3>
              <p className="text-muted" style={{ margin: 0 }}>
                Finalize um protocolo com publicação habilitada ou clique em &ldquo;Diário Oficial&rdquo; dentro de um processo para publicar.
              </p>
            </article>
          ) : (
            <div style={{ display: 'grid', gap: '1rem' }}>
              {publishedDemands.map((entry) => {
                const statusMeta = DEMAND_STATUS_META[entry.status];
                return (
                  <article key={entry.id} className="m3-card" style={{ display: 'grid', gap: '0.85rem', padding: '1.15rem 1.25rem' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.75rem' }}>
                      <div style={{ display: 'grid', gap: '0.35rem' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                          <span className="camblu-diary-protocol">{entry.protocolNumber}</span>
                          <span className="m3-chip">{entry.topic}</span>
                          <span className={`eproc-badge eproc-badge--${statusMeta.badgeTone}`}>
                            {statusMeta.shortLabel}
                          </span>
                          {entry.turma && <span className="m3-chip">{entry.turma}</span>}
                        </div>
                        <h3 style={{ margin: 0, fontSize: '1.05rem' }}>{entry.subject || entry.topic}</h3>
                        <span className="text-muted" style={{ fontSize: '0.8rem' }}>
                          Publicado em {formatDemandDateTime(entry.publishedAt || entry.updatedAt)}
                        </span>
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <button
                          type="button"
                          className="m3-btn m3-btn--outlined"
                          onClick={() => openDiaryEditor(entry)}
                        >
                          <Icon name="edit" size={18} />
                          <span>Editar</span>
                        </button>
                        <button
                          type="button"
                          className="m3-btn m3-btn--outlined"
                          style={{ color: 'var(--md-sys-color-error)', borderColor: 'color-mix(in srgb, var(--md-sys-color-error) 45%, transparent)' }}
                          onClick={() => setConfirmDeleteDiaryDemand(entry)}
                        >
                          <Icon name="delete" size={18} />
                          <span>Apagar</span>
                        </button>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gap: '0.75rem' }}>
                      <div className="camblu-diary-box">
                        <span className="m3-label-small text-muted">Síntese do processo e dos autos</span>
                        <p style={{ margin: '0.3rem 0 0', whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>
                          {renderWithRedactedPills(entry.publicDemandText || entry.message)}
                        </p>
                      </div>

                      {entry.publicResolutionText && (
                        <div className="camblu-diary-box camblu-diary-box--resolution">
                          <span className="m3-label-small text-muted">Resolução / Encaminhamento</span>
                          <p style={{ margin: '0.3rem 0 0', whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>
                            {renderWithRedactedPills(entry.publicResolutionText)}
                          </p>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <>
          {/* Busca e Filtros */}
          <search>
        <div className="m3-card" style={{ display: 'grid', gap: '0.85rem', padding: '1rem 1.15rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
            <div style={{ flex: '1 1 16rem', position: 'relative' }}>
              <label htmlFor="admin-demands-search" className="visually-hidden">
                Buscar protocolo, assunto, turma ou remetente
              </label>
              <input
                id="admin-demands-search"
                type="search"
                className="m3-input"
                placeholder="Buscar por protocolo, assunto, turma, nome ou texto..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div style={{ minInlineSize: '12rem' }}>
              <label htmlFor="admin-demands-topic" className="visually-hidden">
                Filtrar por tópico
              </label>
              <select
                id="admin-demands-topic"
                className="m3-select"
                value={topicFilter}
                onChange={(e) => setTopicFilter(e.target.value as DemandTopic | 'all')}
              >
                <option value="all">Todos os tópicos</option>
                {DEMAND_TOPICS.map((t) => (
                  <option key={t.topic} value={t.topic}>
                    {t.topic}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="admin-eproc-filters" role="group" aria-label="Filtrar por situação">
            {(
              [
                { id: 'all', label: `Todos (${summary.total})` },
                { id: 'action_needed', label: `Ação da Gestão (${summary.needsAdminAction})` },
                { id: 'aguardando_usuario', label: `Aguardando Solicitante (${summary.aguardandoUsuario})` },
                { id: 'em_revisao', label: `Em Revisão (${summary.emRevisao})` },
                { id: 'finalizada', label: `Finalizadas (${summary.finalizada})` },
              ] as Array<{ id: StatusFilter; label: string }>
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                className="admin-eproc-filter-chip"
                aria-pressed={statusFilter === pill.id}
                onClick={() => setStatusFilter(pill.id)}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>
      </search>

      {/* Workspace Master-Detail */}
      {filteredDemands.length === 0 ? (
        <article className="m3-card" style={{ textAlign: 'center', padding: '2rem' }}>
          <Icon name="inbox" size={38} className="text-muted" />
          <p className="text-muted" style={{ marginBlockStart: '0.5rem' }}>
            Nenhum processo encontrado com os filtros selecionados.
          </p>
        </article>
      ) : (
        <div className="admin-eproc-layout">
          {/* Coluna Esquerda — Fila Prioritária */}
          <aside className="admin-eproc-list-col" aria-label="Lista de protocolos">
            {filteredDemands.map((d) => {
              const meta = DEMAND_STATUS_META[d.status];
              const isSelected = selectedDemand?.id === d.id;
              return (
                <button
                  key={d.id}
                  type="button"
                  className={`eproc-process-row ${isSelected ? 'is-selected' : ''} ${
                    d.status === 'em_revisao' || d.status === 'respondida_usuario' ? 'is-action-needed' : ''
                  }`}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => setSelectedId(d.id)}
                >
                  <div className="eproc-process-row-top">
                    <code className="eproc-proto-inline">{d.protocolNumber}</code>
                    <span className={`m3-badge m3-badge--${meta.badgeTone}`} style={{ fontSize: '0.72rem' }}>
                      <Icon name={meta.icon} size={13} />
                      <span>{meta.shortLabel}</span>
                    </span>
                    <span
                      className={`m3-badge ${d.confidential ? 'eproc-badge--mulher' : 'm3-badge--blue'}`}
                      style={{ fontSize: '0.7rem' }}
                    >
                      {d.topic}
                    </span>
                    {d.isPublic && (
                      <span className="m3-badge m3-badge--success" style={{ fontSize: '0.68rem' }}>
                        Diário
                      </span>
                    )}
                  </div>

                  <strong className="eproc-process-row-title">
                    {d.confidential && !mulherUnlocked
                      ? 'Relato sigiloso CAMBLU Mulher (protegido por PIN)'
                      : d.subject || d.message.slice(0, 80)}
                  </strong>

                  <div className="eproc-process-row-foot">
                    <span>
                      {d.anonymous ? 'Anônimo' : d.senderName || d.senderEmail || 'Identificado'}
                      {d.turma ? ` · T${d.turma}` : ''}
                    </span>
                    <span>
                      {d.evaluation ? `★ ${d.evaluation.rating}/5 · ` : ''}
                      {formatDemandDateTime(d.updatedAt).slice(0, 10)}
                    </span>
                  </div>
                </button>
              );
            })}
          </aside>

          {/* Coluna Direita — Painel de Despacho + Autos do Processo */}
          {selectedDemand && selectedDemand.confidential && !mulherUnlocked ? (
            <div className="m3-card" style={{ display: 'grid', gap: '1.15rem', alignContent: 'start' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <span className="eproc-violence-icon" aria-hidden="true">
                  <Icon name="lock" size={22} />
                </span>
                <div>
                  <h2 style={{ margin: 0 }}>Acesso Restrito — CAMBLU Mulher ({selectedDemand.protocolNumber})</h2>
                  <p className="text-muted" style={{ margin: '0.2rem 0 0', fontSize: '0.88rem' }}>
                    {mulherPinConfigured
                      ? 'Informe o PIN de 6 dígitos numéricos cadastrado pelas responsáveis do CAMBLU Mulher para abrir este relato.'
                      : 'Nenhum PIN de 6 dígitos foi cadastrado ainda. Cadastre o PIN do CAMBLU Mulher para proteger e acessar este canal.'}
                  </p>
                </div>
              </div>

              {recoveryMode ? (
                <form onSubmit={handleResetPinWithCode} style={{ display: 'grid', gap: '0.9rem', maxInlineSize: '28rem' }}>
                  <p style={{ margin: 0, fontSize: '0.88rem' }}>
                    Um código de recuperação de 6 dígitos foi enviado para <strong>camblufurb@gmail.com</strong>.
                  </p>
                  {demoRecoveryHint && (
                    <div className="m3-card m3-card--gold" style={{ padding: '0.7rem 0.9rem', fontSize: '0.86rem' }}>
                      <strong>Modo Demo:</strong> código gerado: <code>{demoRecoveryHint}</code>
                    </div>
                  )}
                  <div className="m3-field">
                    <label htmlFor="mulher-rec-code">Código recebido por e-mail (6 dígitos)</label>
                    <input
                      id="mulher-rec-code"
                      type="text"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      className="m3-input"
                      required
                      value={recoveryCodeInput}
                      onChange={(e) => setRecoveryCodeInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                    />
                  </div>
                  <div className="m3-field">
                    <label htmlFor="mulher-rec-newpin">Novo PIN (6 dígitos numéricos)</label>
                    <input
                      id="mulher-rec-newpin"
                      type="password"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      className="m3-input"
                      required
                      value={recoveryNewPin}
                      onChange={(e) => setRecoveryNewPin(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                    />
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
                    <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={pinBusy}>
                      <Icon name="lock_reset" size={18} />
                      <span>{pinBusy ? 'Redefinindo...' : 'Redefinir PIN e Abrir'}</span>
                    </button>
                    <button
                      type="button"
                      className="m3-btn m3-btn--text"
                      onClick={() => setRecoveryMode(false)}
                    >
                      Voltar
                    </button>
                  </div>
                </form>
              ) : mulherPinConfigured ? (
                <form onSubmit={handleVerifyMulherPin} style={{ display: 'grid', gap: '0.9rem', maxInlineSize: '26rem' }}>
                  <div className="m3-field">
                    <label htmlFor="mulher-gate-pin">PIN CAMBLU Mulher (6 dígitos)</label>
                    <input
                      id="mulher-gate-pin"
                      type="password"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      className="m3-input"
                      placeholder="••••••"
                      required
                      value={pinInput}
                      onChange={(e) => setPinInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                    />
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem', alignItems: 'center' }}>
                    <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={pinBusy}>
                      <Icon name="lock_open" size={18} />
                      <span>{pinBusy ? 'Verificando...' : 'Desbloquear Relato'}</span>
                    </button>
                    <button
                      type="button"
                      className="m3-btn m3-btn--text"
                      disabled={pinBusy}
                      onClick={handleRequestPinRecovery}
                    >
                      <Icon name="mail" size={17} />
                      <span>Esqueci o PIN (recuperar via camblufurb@gmail.com)</span>
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleSetupMulherPin} style={{ display: 'grid', gap: '0.9rem', maxInlineSize: '26rem' }}>
                  <div className="m3-field">
                    <label htmlFor="mulher-setup-pin">Cadastrar PIN (6 dígitos numéricos)</label>
                    <input
                      id="mulher-setup-pin"
                      type="password"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      className="m3-input"
                      placeholder="••••••"
                      required
                      value={pinInput}
                      onChange={(e) => setPinInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                    />
                  </div>
                  <div className="m3-field">
                    <label htmlFor="mulher-setup-confirm">Confirmar PIN (6 dígitos)</label>
                    <input
                      id="mulher-setup-confirm"
                      type="password"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      className="m3-input"
                      placeholder="••••••"
                      required
                      value={pinConfirmInput}
                      onChange={(e) => setPinConfirmInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                    />
                  </div>
                  <div>
                    <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={pinBusy}>
                      <Icon name="shield_with_heart" size={18} />
                      <span>{pinBusy ? 'Salvando PIN...' : 'Cadastrar PIN e Abrir'}</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : selectedDemand && (
            <div style={{ display: 'grid', gap: '1.25rem', minInlineSize: 0 }}>
              {/* Painel de Despacho e Interação da Diretoria */}
              <form
                onSubmit={handleDispatchSubmit}
                className="m3-card"
                aria-labelledby={actionHeadingId}
                style={{ display: 'grid', gap: '1.1rem' }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.65rem' }}>
                  <div>
                    <h2 id={actionHeadingId} style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                      <Icon name="gavel" size={22} />
                      <span>Despachar no Processo {selectedDemand.protocolNumber}</span>
                    </h2>
                    <p className="text-muted" style={{ margin: '0.2rem 0 0', fontSize: '0.86rem' }}>
                      Registre novos eventos, finalize o protocolo ou gerencie a publicação no Diário Oficial.
                    </p>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                    {selectedDemand.userAllowsPublic && !selectedDemand.isPublic && (
                      <span className="m3-badge m3-badge--gold" style={{ fontSize: '0.75rem' }}>
                        <Icon name="visibility" size={14} />
                        <span>Aluno autorizou Diário</span>
                      </span>
                    )}
                    <button
                      type="button"
                      className={`m3-btn ${selectedDemand.isPublic ? 'm3-btn--tonal' : 'm3-btn--outlined'}`}
                      style={{ minBlockSize: '36px', padding: '0.35rem 0.9rem', fontSize: '0.84rem' }}
                      onClick={() => openDiaryEditor()}
                    >
                      <Icon name="newspaper" size={17} />
                      <span>{selectedDemand.isPublic ? 'No Diário Oficial (Editar)' : 'Publicar no Diário'}</span>
                    </button>
                  </div>
                </div>

                {/* Sliding Segmented Tabs para Ação Administrativa */}
                <div
                  className="m3-segmented-track"
                  role="tablist"
                  aria-label="Tipo de despacho"
                  style={
                    {
                      '--seg-count': ACTION_MODES.length,
                      '--seg-index': actionModeIdx,
                      inlineSize: '100%',
                    } as React.CSSProperties
                  }
                >
                  <span className="m3-segmented-pill" aria-hidden="true" />
                  {ACTION_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      role="tab"
                      aria-selected={actionMode === m.id}
                      className="m3-segmented-tab"
                      onClick={() => {
                        setActionMode(m.id);
                        if (m.id === 'finalize') {
                          setDispatchTitle('Demanda resolvida');
                          setDispatchMessage('');
                        } else if (dispatchTitle === 'Demanda resolvida') {
                          setDispatchTitle('');
                        }
                      }}
                    >
                      <Icon name={m.icon} size={18} />
                      <span>{m.label}</span>
                    </button>
                  ))}
                </div>

                {actionMode === 'event' && (
                  <div style={{ display: 'grid', gap: '0.45rem' }}>
                    <span className="m3-label-large" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
                      Respostas padrão
                    </span>
                    <div className="admin-eproc-quick-chips" aria-label="Respostas padrão">
                      {QUICK_EVENT_PRESETS.map((preset) => (
                        <button
                          key={preset.title}
                          type="button"
                          className="admin-eproc-quick-chip"
                          onClick={() => {
                            setDispatchTitle(preset.title);
                            setDispatchMessage(preset.message);
                            setNextStatus(preset.status);
                            setRequestResponse(Boolean(preset.requestResponse));
                          }}
                        >
                          {preset.title}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid-two">
                  <div className="m3-field">
                    <label htmlFor="admin-dispatch-title">Título do evento</label>
                    <input
                      id="admin-dispatch-title"
                      type="text"
                      className="m3-input"
                      maxLength={140}
                      placeholder={
                        actionMode === 'finalize'
                          ? 'Ex.: Parecer Final e Resolução da Demanda'
                          : requestResponse
                            ? 'Ex.: Solicitação de documentos complementares'
                            : 'Ex.: Encaminhado à coordenação do curso'
                      }
                      value={dispatchTitle}
                      onChange={(e) => setDispatchTitle(e.target.value)}
                    />
                  </div>

                  {actionMode === 'event' && (
                    <div className="m3-field">
                      <label htmlFor="admin-dispatch-status">Situação após envio</label>
                      <select
                        id="admin-dispatch-status"
                        className="m3-select"
                        value={nextStatus}
                        onChange={(e) => {
                          const val = e.target.value as DemandStatus;
                          setNextStatus(val);
                          setRequestResponse(val === 'aguardando_usuario');
                        }}
                      >
                        <option value="em_analise">Em Tramitação / Análise</option>
                        <option value="recebida">Protocolada (Triagem)</option>
                        <option value="aguardando_usuario">Aguardando Solicitante (Doc / Resposta)</option>
                      </select>
                    </div>
                  )}
                </div>

                {actionMode === 'event' && (
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.55rem',
                      fontWeight: 650,
                      fontSize: '0.9rem',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={requestResponse}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setRequestResponse(checked);
                        setNextStatus(checked ? 'aguardando_usuario' : 'em_analise');
                      }}
                    />
                    <span>Solicitar documentos ou resposta do solicitante neste evento</span>
                  </label>
                )}

                <div className="m3-field">
                  <label htmlFor="admin-dispatch-msg">
                    {actionMode === 'finalize'
                      ? 'Parecer final / resposta conclusiva'
                      : requestResponse
                        ? 'Descrição do evento e orientações sobre o que o solicitante deve responder ou anexar'
                        : 'Descrição do evento / atualização de andamento'}{' '}
                    <span aria-hidden="true">*</span>
                  </label>
                  <textarea
                    id="admin-dispatch-msg"
                    className="m3-textarea"
                    required
                    minLength={3}
                    maxLength={4000}
                    placeholder={
                      actionMode === 'finalize'
                        ? 'Descreva a resolução alcançada. Após finalizar, o solicitante poderá avaliar ou pedir revisão...'
                        : requestResponse
                          ? 'Explique o andamento e quais informações ou documentos o solicitante precisa enviar...'
                          : 'Registre o andamento atual para manter o solicitante informado na linha do tempo...'
                    }
                    value={dispatchMessage}
                    onChange={(e) => setDispatchMessage(e.target.value)}
                  />
                </div>

                {actionMode === 'event' && requestResponse && (
                  <div className="m3-card m3-card--tonal" style={{ padding: '0.9rem 1rem', display: 'grid', gap: '0.75rem' }}>
                    <div className="grid-two">
                      <div className="m3-field" style={{ gridColumn: '1 / -1' }}>
                        <label htmlFor="admin-req-item" className="m3-label-large">
                          Lista de documentos / itens solicitados (opcional)
                        </label>
                        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <input
                            id="admin-req-item"
                            type="text"
                            className="m3-input"
                            style={{ flex: '1 1 14rem' }}
                            maxLength={180}
                            placeholder="Ex.: PDF da grade horária, print do e-mail ou data do ocorrido"
                            value={reqItemDraft}
                            onChange={(e) => setReqItemDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                handleAddReqItem();
                              }
                            }}
                          />
                          <button type="button" className="m3-btn m3-btn--outlined" onClick={handleAddReqItem}>
                            <Icon name="add" size={18} />
                            <span>Adicionar item</span>
                          </button>
                        </div>
                      </div>

                      <div className="m3-field">
                        <label htmlFor="admin-dispatch-due">Prazo sugerido (opcional)</label>
                        <input
                          id="admin-dispatch-due"
                          type="date"
                          className="m3-input"
                          value={dueDate}
                          onChange={(e) => setDueDate(e.target.value)}
                        />
                      </div>
                    </div>

                    {requestedItems.length > 0 && (
                      <div className="eproc-pending-files">
                        {requestedItems.map((item, idx) => (
                          <span key={`${item}-${idx}`} className="eproc-pending-file-chip">
                            <Icon name="check_box_outline_blank" size={15} />
                            <span>{item}</span>
                            <button
                              type="button"
                              className="eproc-chip-remove"
                              aria-label={`Remover item ${item}`}
                              onClick={() => handleRemoveReqItem(idx)}
                            >
                              <Icon name="close" size={14} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Upload de anexos da diretoria */}
                <div className="eproc-upload-zone">
                  <input
                    ref={adminFileInputRef}
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,image/webp"
                    multiple
                    className="visually-hidden"
                    onChange={handleAddAdminFiles}
                  />
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.55rem' }}>
                    <button
                      type="button"
                      className="m3-btn m3-btn--outlined"
                      disabled={dispatchFiles.length >= MAX_ATTACHMENTS_PER_EVENT}
                      onClick={() => adminFileInputRef.current?.click()}
                    >
                      <Icon name="attach_file" size={18} />
                      <span>
                        Anexar Ofício / PDF / Imagem ({dispatchFiles.length}/{MAX_ATTACHMENTS_PER_EVENT})
                      </span>
                    </button>
                    <span className="text-muted" style={{ fontSize: '0.8rem' }}>
                      PDF, JPG, PNG ou WEBP até 10 MB
                    </span>
                  </div>

                  {dispatchFiles.length > 0 && (
                    <div className="eproc-pending-files">
                      {dispatchFiles.map((file, idx) => (
                        <span key={`${file.name}-${idx}`} className="eproc-pending-file-chip">
                          <Icon name={getAttachmentIcon(file.type)} size={16} />
                          <span>{file.name}</span>
                          <small>({formatFileSize(file.size)})</small>
                          <button
                            type="button"
                            className="eproc-chip-remove"
                            aria-label={`Remover ${file.name}`}
                            onClick={() => handleRemoveAdminFile(idx)}
                          >
                            <Icon name="close" size={14} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {actionMode === 'finalize' && (
                  <div className="m3-card m3-card--tonal" style={{ padding: '0.95rem 1.05rem', display: 'grid', gap: '0.75rem' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 650, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={publishOnFinalize}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setPublishOnFinalize(checked);
                            if (checked && !finalPubResText.trim() && dispatchMessage.trim()) {
                              setFinalPubResText(
                                redactTextForDiary(dispatchMessage, [
                                  selectedDemand.senderName,
                                  selectedDemand.senderEmail,
                                ]),
                              );
                            }
                          }}
                        />
                        <span>Publicar resolução no Diário Oficial (anonimizado)</span>
                      </label>

                      {selectedDemand.userAllowsPublic && (
                        <span className="m3-badge m3-badge--success" style={{ fontSize: '0.74rem' }}>
                          Solicitante autorizou publicação anônima
                        </span>
                      )}
                    </div>

                    {selectedDemand.confidential && publishOnFinalize && (
                      <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--md-sys-color-error)', fontWeight: 600 }}>
                        Atenção: este é um processo CAMBLU Mulher. Certifique-se de aplicar [REDACTED] em qualquer nome
                        ou detalhe identificável antes de publicar.
                      </p>
                    )}

                    {publishOnFinalize && (
                      <div style={{ display: 'grid', gap: '0.75rem' }}>
                        <div className="admin-eproc-quick-chips">
                          <button
                            type="button"
                            className="admin-eproc-ai-chip"
                            disabled={redactingAi}
                            onClick={() =>
                              void handleAiRedact({
                                subject: selectedDemand.subject,
                                demandText: selectedDemand.message || finalPubDemandText,
                                resolutionText: dispatchMessage || finalPubResText,
                                events: selectedDemand.events,
                                knownNames: [selectedDemand.senderName, selectedDemand.senderEmail],
                                onApplied: (dText, rText) => {
                                  setFinalPubDemandText(dText);
                                  setFinalPubResText(rText);
                                },
                              })
                            }
                          >
                            <Icon name="auto_awesome" size={16} />
                            <span>{redactingAi ? 'Gerando publicação...' : 'Gerar publicação'}</span>
                          </button>
                          <button
                            type="button"
                            className="admin-eproc-quick-chip"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() =>
                              applyRedactedToSelectedText([
                                { ref: finalPubDemandRef, value: finalPubDemandText, setter: setFinalPubDemandText },
                                { ref: finalPubResRef, value: finalPubResText, setter: setFinalPubResText },
                              ])
                            }
                          >
                            Aplicar [REDACTED] no texto selecionado
                          </button>
                        </div>

                        <div className="m3-field">
                          <label htmlFor="final-pub-demand">Texto público da demanda (anonimizado)</label>
                          <textarea
                            ref={finalPubDemandRef}
                            id="final-pub-demand"
                            className="m3-textarea"
                            style={{ minBlockSize: '4.5rem' }}
                            value={finalPubDemandText}
                            onChange={(e) => setFinalPubDemandText(e.target.value)}
                          />
                        </div>

                        <div className="m3-field">
                          <label htmlFor="final-pub-res">Resolução publicada no Diário (opcional — usa o parecer final se vazio)</label>
                          <textarea
                            ref={finalPubResRef}
                            id="final-pub-res"
                            className="m3-textarea"
                            style={{ minBlockSize: '4.5rem' }}
                            placeholder="Deixe vazio para usar automaticamente o parecer final acima com [REDACTED], ou edite aqui..."
                            value={finalPubResText}
                            onChange={(e) => setFinalPubResText(e.target.value)}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.55rem',
                    fontSize: '0.88rem',
                    opacity: canEmailRequester ? 1 : 0.65,
                    cursor: canEmailRequester ? 'pointer' : 'not-allowed',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={canEmailRequester && notifyEmail}
                    disabled={!canEmailRequester}
                    onChange={(e) => setNotifyEmail(e.target.checked)}
                  />
                  <span>
                    {canEmailRequester
                      ? `Notificar solicitante por e-mail (${selectedDemand.senderEmail})`
                      : 'Processo anônimo — acompanhamento feito apenas pelo portal com protocolo e chave'}
                  </span>
                </label>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', alignItems: 'center' }}>
                  <button
                    type="submit"
                    className={`m3-btn btn-primary-25d ${
                      actionMode === 'finalize'
                        ? 'm3-btn--blue'
                        : requestResponse
                          ? 'm3-btn--gold'
                          : 'm3-btn--filled'
                    }`}
                    disabled={submitting}
                  >
                    <Icon
                      name={
                        actionMode === 'finalize'
                          ? 'task_alt'
                          : requestResponse
                            ? 'assignment_late'
                            : 'send'
                      }
                      size={18}
                    />
                    <span>
                      {submitting
                        ? 'Registrando nos autos...'
                        : actionMode === 'finalize'
                          ? 'Finalizar Protocolo'
                          : requestResponse
                            ? 'Registrar Evento e Solicitar Retorno'
                            : 'Registrar Novo Evento'}
                    </span>
                  </button>
                </div>
              </form>

              {/* Autos completos do processo */}
              <DemandProcessDetail
                demand={selectedDemand}
                viewerRole="admin"
                includeAuth={true}
                onDemandUpdated={(updated) => upsertDemandLocal(updated)}
              />
            </div>
          )}
        </div>
          )}
        </>
      )}

      {/* Diálogo: Cadastrar Nova Demanda Manualmente */}
      <M3Dialog
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        title="Cadastrar Nova Demanda Manual"
        wide
      >
        <form onSubmit={handleManualCreateSubmit} style={{ display: 'grid', gap: '1rem' }}>
          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="manual-topic">Tópico</label>
              <select
                id="manual-topic"
                className="m3-select"
                value={manualTopic}
                onChange={(e) => setManualTopic(e.target.value as DemandTopic)}
              >
                {DEMAND_TOPICS.map((t) => (
                  <option key={t.topic} value={t.topic}>
                    {t.topic}
                  </option>
                ))}
              </select>
            </div>

            <div className="m3-field">
              <label htmlFor="manual-status">Situação inicial</label>
              <select
                id="manual-status"
                className="m3-select"
                value={manualStatus}
                onChange={(e) => setManualStatus(e.target.value as DemandStatus)}
              >
                <option value="recebida">Protocolada</option>
                <option value="em_analise">Em Tramitação</option>
                <option value="finalizada">Finalizada (já resolvida)</option>
              </select>
            </div>
          </div>

          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="manual-subject">Assunto / Título curto (opcional)</label>
              <input
                id="manual-subject"
                type="text"
                className="m3-input"
                maxLength={140}
                placeholder="Ex.: Demanda recebida presencialmente na reunião semanal"
                value={manualSubject}
                onChange={(e) => setManualSubject(e.target.value)}
              />
            </div>
            <div className="m3-field">
              <label htmlFor="manual-turma">Turma (opcional)</label>
              <input
                id="manual-turma"
                type="text"
                inputMode="numeric"
                className="m3-input"
                maxLength={12}
                placeholder="Ex.: 63"
                value={manualTurma}
                onChange={(e) => setManualTurma(e.target.value.replace(/\D+/g, ''))}
              />
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 600, cursor: 'pointer' }}>
            <input type="checkbox" checked={manualAnon} onChange={(e) => setManualAnon(e.target.checked)} />
            <span>Registrar sem identificação nominal do solicitante (Anônimo)</span>
          </label>

          {!manualAnon && (
            <div className="grid-two">
              <div className="m3-field">
                <label htmlFor="manual-sender-name">Nome do solicitante (uso interno)</label>
                <input
                  id="manual-sender-name"
                  type="text"
                  className="m3-input"
                  maxLength={140}
                  value={manualSenderName}
                  onChange={(e) => setManualSenderName(e.target.value)}
                />
              </div>
              <div className="m3-field">
                <label htmlFor="manual-sender-email">E-mail do solicitante (uso interno)</label>
                <input
                  id="manual-sender-email"
                  type="email"
                  className="m3-input"
                  maxLength={160}
                  value={manualSenderEmail}
                  onChange={(e) => setManualSenderEmail(e.target.value)}
                />
              </div>
            </div>
          )}

          <div className="m3-field">
            <label htmlFor="manual-message">
              Descrição da demanda <span aria-hidden="true">*</span>
            </label>
            <textarea
              id="manual-message"
              className="m3-textarea"
              required
              minLength={5}
              maxLength={4000}
              placeholder="Descreva a demanda apresentada..."
              value={manualMessage}
              onChange={(e) => setManualMessage(e.target.value)}
            />
          </div>

          {manualStatus === 'finalizada' && (
            <div className="m3-field">
              <label htmlFor="manual-resolution">Resolução / parecer final</label>
              <textarea
                id="manual-resolution"
                className="m3-textarea"
                style={{ minBlockSize: '5rem' }}
                maxLength={4000}
                placeholder="Descreva a solução adotada..."
                value={manualResolution}
                onChange={(e) => setManualResolution(e.target.value)}
              />
            </div>
          )}

          <div className="m3-card m3-card--tonal" style={{ padding: '0.95rem 1.05rem', display: 'grid', gap: '0.7rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 650, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={manualIsPublic}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setManualIsPublic(checked);
                  if (checked) {
                    if (!manualPubDemand.trim() && manualMessage.trim()) {
                      setManualPubDemand(redactTextForDiary(manualMessage, [manualSenderName, manualSenderEmail]));
                    }
                    if (!manualPubRes.trim() && manualResolution.trim()) {
                      setManualPubRes(redactTextForDiary(manualResolution, [manualSenderName, manualSenderEmail]));
                    }
                  }
                }}
              />
              <span>Publicar no Diário Oficial (visível no front com anonimidade)</span>
            </label>

            {manualIsPublic && (
              <div style={{ display: 'grid', gap: '0.65rem' }}>
                <div className="admin-eproc-quick-chips">
                  <button
                    type="button"
                    className="admin-eproc-ai-chip"
                    disabled={redactingAi}
                    onClick={() =>
                      void handleAiRedact({
                        subject: manualSubject,
                        demandText: manualMessage || manualPubDemand,
                        resolutionText: manualResolution || manualPubRes,
                        knownNames: [manualSenderName, manualSenderEmail],
                        onApplied: (dText, rText) => {
                          setManualPubDemand(dText);
                          setManualPubRes(rText);
                        },
                      })
                    }
                  >
                    <Icon name="auto_awesome" size={16} />
                    <span>{redactingAi ? 'Gerando publicação...' : 'Gerar publicação'}</span>
                  </button>
                  <button
                    type="button"
                    className="admin-eproc-quick-chip"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      applyRedactedToSelectedText([
                        { ref: manualPubDemandRef, value: manualPubDemand, setter: setManualPubDemand },
                        { ref: manualPubResRef, value: manualPubRes, setter: setManualPubRes },
                      ])
                    }
                  >
                    Aplicar [REDACTED] no texto selecionado
                  </button>
                </div>

                <div className="m3-field">
                  <label htmlFor="manual-pub-demand">Texto público no Diário Oficial</label>
                  <textarea
                    ref={manualPubDemandRef}
                    id="manual-pub-demand"
                    className="m3-textarea"
                    style={{ minBlockSize: '4.5rem' }}
                    value={manualPubDemand}
                    onChange={(e) => setManualPubDemand(e.target.value)}
                  />
                </div>

                {manualStatus === 'finalizada' && (
                  <div className="m3-field">
                    <label htmlFor="manual-pub-res">Resolução pública no Diário Oficial</label>
                    <textarea
                      ref={manualPubResRef}
                      id="manual-pub-res"
                      className="m3-textarea"
                      style={{ minBlockSize: '4.5rem' }}
                      value={manualPubRes}
                      onChange={(e) => setManualPubRes(e.target.value)}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'flex-end' }}>
            <button type="button" className="m3-btn m3-btn--outlined" onClick={() => setManualOpen(false)}>
              Cancelar
            </button>
            <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={creatingManual}>
              <Icon name="save" size={18} />
              <span>{creatingManual ? 'Salvando...' : 'Cadastrar Demanda'}</span>
            </button>
          </div>
        </form>
      </M3Dialog>

      {/* Diálogo: Editar Publicação no Diário Oficial */}
      <M3Dialog
        open={diaryDialogOpen}
        onClose={() => {
          setDiaryDialogOpen(false);
          setDiaryTargetDemand(null);
        }}
        title={`Diário Oficial · ${activeDiaryTarget?.protocolNumber || ''}`}
        wide
      >
        {activeDiaryTarget && (
          <form onSubmit={handleSaveDiaryDialog} style={{ display: 'grid', gap: '1rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 650, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={diaryIsPublic}
                onChange={(e) => setDiaryIsPublic(e.target.checked)}
              />
              <span>Manter este processo publicado no Diário Oficial (/diario-oficial)</span>
            </label>

            {diaryIsPublic && (
              <>
                <div className="admin-eproc-quick-chips">
                  <button
                    type="button"
                    className="admin-eproc-ai-chip"
                    disabled={redactingAi}
                    onClick={() =>
                      void handleAiRedact({
                        subject: activeDiaryTarget.subject,
                        demandText: activeDiaryTarget.message || diaryDemandText,
                        resolutionText: diaryResText,
                        events: activeDiaryTarget.events,
                        knownNames: [activeDiaryTarget.senderName, activeDiaryTarget.senderEmail],
                        onApplied: (dText, rText) => {
                          setDiaryDemandText(dText);
                          setDiaryResText(rText);
                        },
                      })
                    }
                  >
                    <Icon name="auto_awesome" size={16} />
                    <span>{redactingAi ? 'Gerando publicação...' : 'Gerar publicação'}</span>
                  </button>
                  <button
                    type="button"
                    className="admin-eproc-quick-chip"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      applyRedactedToSelectedText([
                        { ref: diaryDemandRef, value: diaryDemandText, setter: setDiaryDemandText },
                        { ref: diaryResRef, value: diaryResText, setter: setDiaryResText },
                      ])
                    }
                  >
                    Aplicar [REDACTED] no texto selecionado
                  </button>
                </div>

                <div className="m3-field">
                  <label htmlFor="diary-edit-demand">Síntese pública da demanda</label>
                  <textarea
                    ref={diaryDemandRef}
                    id="diary-edit-demand"
                    className="m3-textarea"
                    style={{ minBlockSize: '5rem' }}
                    required={diaryIsPublic}
                    value={diaryDemandText}
                    onChange={(e) => setDiaryDemandText(e.target.value)}
                  />
                </div>

                <div className="m3-field">
                  <label htmlFor="diary-edit-res">Resolução / encaminhamento público (opcional)</label>
                  <textarea
                    ref={diaryResRef}
                    id="diary-edit-res"
                    className="m3-textarea"
                    style={{ minBlockSize: '5rem' }}
                    value={diaryResText}
                    onChange={(e) => setDiaryResText(e.target.value)}
                  />
                </div>
              </>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                onClick={() => {
                  setDiaryDialogOpen(false);
                  setDiaryTargetDemand(null);
                }}
              >
                Cancelar
              </button>
              <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={savingDiary}>
                <Icon name="save" size={18} />
                <span>{savingDiary ? 'Salvando...' : diaryIsPublic ? 'Salvar no Diário Oficial' : 'Remover do Diário'}</span>
              </button>
            </div>
          </form>
        )}
      </M3Dialog>

      {/* Diálogo: Confirmar remoção de publicação do Diário Oficial */}
      <M3Dialog
        open={Boolean(confirmDeleteDiaryDemand)}
        onClose={() => !deletingDiary && setConfirmDeleteDiaryDemand(null)}
        title="Apagar publicação do Diário Oficial"
      >
        {confirmDeleteDiaryDemand && (
          <div style={{ display: 'grid', gap: '1rem' }}>
            <p style={{ margin: 0, lineHeight: 1.55 }}>
              Deseja remover a publicação do protocolo <strong>{confirmDeleteDiaryDemand.protocolNumber}</strong> do
              Diário Oficial (<code>/diario-oficial</code>)? O processo interno e seus autos continuarão preservados no
              painel.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                disabled={deletingDiary}
                onClick={() => setConfirmDeleteDiaryDemand(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="m3-btn m3-btn--filled"
                style={{ backgroundColor: 'var(--md-sys-color-error)', color: 'var(--md-sys-color-on-error, #fff)' }}
                disabled={deletingDiary}
                onClick={() => void handleConfirmDeleteDiary()}
              >
                <Icon name="delete" size={18} />
                <span>{deletingDiary ? 'Removendo...' : 'Apagar publicação'}</span>
              </button>
            </div>
          </div>
        )}
      </M3Dialog>

      {/* Diálogo: Configurar / Alterar / Recuperar PIN CAMBLU Mulher */}
      <M3Dialog
        open={pinDialogOpen}
        onClose={() => setPinDialogOpen(false)}
        title="PIN de Segurança — CAMBLU Mulher"
      >
        {recoveryMode ? (
          <form onSubmit={handleResetPinWithCode} style={{ display: 'grid', gap: '0.9rem' }}>
            <p className="text-muted" style={{ margin: 0, fontSize: '0.88rem' }}>
              Digite o código de 6 dígitos enviado para <strong>camblufurb@gmail.com</strong> e defina um novo PIN.
            </p>
            {demoRecoveryHint && (
              <div className="m3-card m3-card--gold" style={{ padding: '0.7rem 0.9rem', fontSize: '0.86rem' }}>
                <strong>Modo Demo:</strong> código gerado: <code>{demoRecoveryHint}</code>
              </div>
            )}
            <div className="m3-field">
              <label htmlFor="dlg-rec-code">Código de recuperação (6 dígitos)</label>
              <input
                id="dlg-rec-code"
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                className="m3-input"
                required
                value={recoveryCodeInput}
                onChange={(e) => setRecoveryCodeInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
              />
            </div>
            <div className="m3-field">
              <label htmlFor="dlg-rec-newpin">Novo PIN (6 dígitos numéricos)</label>
              <input
                id="dlg-rec-newpin"
                type="password"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                className="m3-input"
                required
                value={recoveryNewPin}
                onChange={(e) => setRecoveryNewPin(e.target.value.replace(/\D+/g, '').slice(0, 6))}
              />
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem', justifyContent: 'flex-end' }}>
              <button type="button" className="m3-btn m3-btn--outlined" onClick={() => setRecoveryMode(false)}>
                Voltar
              </button>
              <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={pinBusy}>
                <Icon name="lock_reset" size={18} />
                <span>{pinBusy ? 'Salvando...' : 'Redefinir PIN'}</span>
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSetupMulherPin} style={{ display: 'grid', gap: '0.9rem' }}>
            <p className="text-muted" style={{ margin: 0, fontSize: '0.88rem' }}>
              {mulherPinConfigured
                ? 'Altere o PIN de 6 dígitos que protege a abertura dos relatos sigilosos do CAMBLU Mulher no /back.'
                : 'Cadastre um PIN de 6 dígitos numéricos para proteger os relatos sigilosos do CAMBLU Mulher no /back.'}
            </p>
            {mulherPinConfigured && (
              <div className="m3-field">
                <label htmlFor="dlg-cur-pin">PIN atual (6 dígitos)</label>
                <input
                  id="dlg-cur-pin"
                  type="password"
                  inputMode="numeric"
                  pattern="\d{6}"
                  maxLength={6}
                  className="m3-input"
                  required
                  value={currentPinInput}
                  onChange={(e) => setCurrentPinInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                />
              </div>
            )}
            <div className="m3-field">
              <label htmlFor="dlg-new-pin">Novo PIN (6 dígitos numéricos)</label>
              <input
                id="dlg-new-pin"
                type="password"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                className="m3-input"
                required
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
              />
            </div>
            <div className="m3-field">
              <label htmlFor="dlg-conf-pin">Confirmar novo PIN (6 dígitos)</label>
              <input
                id="dlg-conf-pin"
                type="password"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                className="m3-input"
                required
                value={pinConfirmInput}
                onChange={(e) => setPinConfirmInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
              />
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem', justifyContent: 'space-between', alignItems: 'center' }}>
              {mulherPinConfigured ? (
                <button
                  type="button"
                  className="m3-btn m3-btn--text"
                  disabled={pinBusy}
                  onClick={handleRequestPinRecovery}
                >
                  <Icon name="mail" size={17} />
                  <span>Esqueci o PIN (camblufurb@gmail.com)</span>
                </button>
              ) : (
                <span />
              )}
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button type="button" className="m3-btn m3-btn--outlined" onClick={() => setPinDialogOpen(false)}>
                  Cancelar
                </button>
                <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={pinBusy}>
                  <Icon name="save" size={18} />
                  <span>{pinBusy ? 'Salvando...' : 'Salvar PIN'}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </M3Dialog>
    </div>
  );
}
