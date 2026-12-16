import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { DemandProcessDetail } from '../../components/DemandProcessDetail';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/ToastProvider';
import { AdminDemandsDispatchForm } from '../../components/admin/demands/AdminDemandsDispatchForm';
import { AdminDemandsKpis } from '../../components/admin/demands/AdminDemandsKpis';
import { AdminDemandsMergeDialog } from '../../components/admin/demands/AdminDemandsMergeDialog';
import { AdminDiaryEditorDialog } from '../../components/admin/demands/AdminDiaryEditorDialog';
import { AdminDiaryManagementSection } from '../../components/admin/demands/AdminDiaryManagementSection';
import { AdminManualDemandDialog } from '../../components/admin/demands/AdminManualDemandDialog';
import { AdminMulherLockCard } from '../../components/admin/demands/AdminMulherLockCard';
import { AdminMulherPinDialog } from '../../components/admin/demands/AdminMulherPinDialog';
import type { AdminActionMode } from '../../components/admin/demands/redactedText';
import { useAppData } from '../../context/AppDataContext';
import { useAuth } from '../../context/AuthContext';
import {
  computeDemandsAdminSummary,
  DEMAND_STATUS_META,
  DEMAND_TOPICS,
  formatDemandDateTime,
  MAX_ATTACHMENTS_PER_EVENT,
  MAX_DEMAND_ATTACHMENT_BYTES,
  redactTextForDiary,
  sortDemandsForAdmin,
  validateAttachmentFile,
} from '../../lib/demands';
import {
  adminCreateManualDemand,
  clearMulherUnlockToken,
  dispatchAdminDemandAction,
  fetchConfidentialDemandsAdmin,
  getCambluMulherPinStatus,
  readMulherUnlockToken,
  redactDiaryTextsWithAi,
  requestCambluMulherPinRecovery,
  resetCambluMulherPinWithCode,
  setupCambluMulherPin,
  updateDemandDiaryPublication,
  verifyCambluMulherPin,
} from '../../lib/demandsService';
import { ADMIN_EMAIL, isFirebaseConfigured } from '../../lib/firebase';
import type { DemandStatus, DemandSubmission, DemandTopic, PublicDiaryEvent } from '../../types/domain';

type AdminPageTab = 'processos' | 'diario';
type StatusFilter = 'all' | 'action_needed' | 'aguardando_usuario' | 'em_revisao' | 'finalizada';

export function AdminDemandsPage() {
  const { profile, canAccessCambluMulher } = useAuth();
  const { demands, upsertDemandLocal } = useAppData();
  const { notify } = useToast();

  const [activeTab, setActiveTab] = useState<AdminPageTab>('processos');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [topicFilter, setTopicFilter] = useState<DemandTopic | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [confidentialDemands, setConfidentialDemands] = useState<DemandSubmission[]>([]);
  const [loadingConfidential, setLoadingConfidential] = useState(false);

  // Estado do formulário de despacho administrativo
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
  const [finalPubSubject, setFinalPubSubject] = useState<string | null>(null);
  const [finalPubDemandText, setFinalPubDemandText] = useState('');
  const [finalPubResText, setFinalPubResText] = useState('');
  const [finalPubEvents, setFinalPubEvents] = useState<PublicDiaryEvent[] | undefined>(undefined);
  const [redactingAi, setRedactingAi] = useState(false);

  // Diálogo de edição de publicação no Diário Oficial
  const [diaryDialogOpen, setDiaryDialogOpen] = useState(false);
  const [diaryTargetDemand, setDiaryTargetDemand] = useState<DemandSubmission | null>(null);
  const [diaryIsPublic, setDiaryIsPublic] = useState(true);
  const [diaryPublicSubject, setDiaryPublicSubject] = useState<string | null>(null);
  const [diaryDemandText, setDiaryDemandText] = useState('');
  const [diaryResText, setDiaryResText] = useState('');
  const [diaryPublicEvents, setDiaryPublicEvents] = useState<PublicDiaryEvent[] | undefined>(undefined);
  const [savingDiary, setSavingDiary] = useState(false);
  const [confirmDeleteDiaryDemand, setConfirmDeleteDiaryDemand] = useState<DemandSubmission | null>(null);
  const [deletingDiary, setDeletingDiary] = useState(false);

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
  const [mergeOpen, setMergeOpen] = useState(false);

  // PIN de 6 dígitos do CAMBLU Mulher
  const [mulherPinConfigured, setMulherPinConfigured] = useState<boolean | null>(null);
  const [mulherUnlocked, setMulherUnlocked] = useState<boolean>(() => {
    try {
      const flag = sessionStorage.getItem('camblu.eproc.mulherUnlocked') === '1';
      return flag && (!isFirebaseConfigured || Boolean(readMulherUnlockToken()));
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
  const [recoverySentTo, setRecoverySentTo] = useState<string>(profile?.email || ADMIN_EMAIL);
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [recoveryNewPin, setRecoveryNewPin] = useState('');
  const [demoRecoveryHint, setDemoRecoveryHint] = useState<string | null>(null);

  const lockMulherSession = useCallback(
    (silent = false) => {
      setMulherUnlocked(false);
      setConfidentialDemands([]);
      clearMulherUnlockToken();
      try {
        sessionStorage.removeItem('camblu.eproc.mulherUnlocked');
      } catch {
        // Ignora erros de armazenamento
      }
      if (!silent) {
        notify('Acesso ao CAMBLU Mulher bloqueado.', 'info');
      }
    },
    [notify],
  );

  const loadConfidentialList = useCallback(async () => {
    if (!canAccessCambluMulher) {
      setConfidentialDemands([]);
      return;
    }
    setLoadingConfidential(true);
    try {
      const list = await fetchConfidentialDemandsAdmin();
      setConfidentialDemands(list);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/desbloqueie|pin|restrit/i.test(msg)) {
        lockMulherSession(true);
      } else if (msg) {
        notify(msg, 'error');
      }
    } finally {
      setLoadingConfidential(false);
    }
  }, [canAccessCambluMulher, lockMulherSession, notify]);

  useEffect(() => {
    if (!canAccessCambluMulher) {
      setMulherPinConfigured(null);
      lockMulherSession(true);
      return;
    }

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
  }, [canAccessCambluMulher, lockMulherSession]);

  useEffect(() => {
    if (canAccessCambluMulher && mulherUnlocked) {
      void loadConfidentialList();
    }
  }, [canAccessCambluMulher, mulherUnlocked, loadConfidentialList]);

  const handleDemandUpdated = useCallback(
    (updated: DemandSubmission) => {
      if (updated.confidential) {
        setConfidentialDemands((prev) => {
          const idx = prev.findIndex((d) => d.id === updated.id);
          return idx === -1 ? [updated, ...prev] : prev.map((d) => (d.id === updated.id ? updated : d));
        });
        if (!isFirebaseConfigured) {
          upsertDemandLocal(updated);
        }
        return;
      }
      upsertDemandLocal(updated);
    },
    [upsertDemandLocal],
  );

  const visibleDemands = useMemo(() => {
    const map = new Map<string, DemandSubmission>();
    for (const d of demands) {
      if (d.mergedIntoId) continue;
      if (!d.confidential || (canAccessCambluMulher && !isFirebaseConfigured)) {
        map.set(d.id, d);
      }
    }
    if (canAccessCambluMulher && mulherUnlocked) {
      for (const cd of confidentialDemands) {
        if (cd.mergedIntoId) continue;
        map.set(cd.id, cd);
      }
    }
    return sortDemandsForAdmin(Array.from(map.values()));
  }, [demands, confidentialDemands, canAccessCambluMulher, mulherUnlocked]);

  const handleMergedDemands = useCallback(
    (unifiedDemand: DemandSubmission, mergedSourceIds: string[], notifiedCount: number) => {
      handleDemandUpdated(unifiedDemand);
      const sourceIdSet = new Set(mergedSourceIds);
      const patchSource = (item: DemandSubmission) =>
        sourceIdSet.has(item.id)
          ? {
              ...item,
              mergedIntoId: unifiedDemand.id,
              mergedIntoProtocol: unifiedDemand.protocolNumber,
              status: 'finalizada' as const,
            }
          : item;
      if (unifiedDemand.confidential) {
        setConfidentialDemands((prev) => prev.map(patchSource));
      } else {
        for (const src of demands.filter((d) => sourceIdSet.has(d.id))) {
          upsertDemandLocal(patchSource(src));
        }
      }
      setSelectedId(unifiedDemand.id);
      notify(
        notifiedCount > 0
          ? `Demandas unificadas sob ${unifiedDemand.protocolNumber} (${notifiedCount} participante(s) notificado(s))!`
          : `Demandas unificadas sob o protocolo ${unifiedDemand.protocolNumber}!`,
      );
    },
    [demands, handleDemandUpdated, notify, upsertDemandLocal],
  );

  const summary = useMemo(() => computeDemandsAdminSummary(visibleDemands), [visibleDemands]);

  const unlockMulherSession = () => {
    setMulherUnlocked(true);
    try {
      sessionStorage.setItem('camblu.eproc.mulherUnlocked', '1');
    } catch {
      // Ignora erros de armazenamento
    }
  };

  const handleVerifyMulherPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAccessCambluMulher) {
      notify('Sua conta não possui autorização para o canal CAMBLU Mulher.', 'error');
      return;
    }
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
    if (!canAccessCambluMulher) return;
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
    if (!canAccessCambluMulher) return;
    setPinBusy(true);
    try {
      const res = await requestCambluMulherPinRecovery();
      setRecoverySentTo(res.sentTo || profile?.email || ADMIN_EMAIL);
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
    if (!canAccessCambluMulher) return;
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
    return visibleDemands.filter((d) => {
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
  }, [visibleDemands, searchQuery, statusFilter, topicFilter]);

  const selectedDemand = useMemo<DemandSubmission | null>(() => {
    if (selectedId) {
      const exact = visibleDemands.find((d) => d.id === selectedId);
      if (exact) return exact;
    }
    return filteredDemands[0] || null;
  }, [visibleDemands, filteredDemands, selectedId]);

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
    onApplied: (result: {
      redactedSubject: string | null;
      redactedDemandText: string;
      redactedResolutionText: string;
      redactedEvents: PublicDiaryEvent[];
    }) => void;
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
      params.onApplied({
        redactedSubject: res.redactedSubject,
        redactedDemandText: res.redactedDemandText,
        redactedResolutionText: res.redactedResolutionText,
        redactedEvents: res.redactedEvents,
      });
      notify(
        res.usedAi
          ? 'Todo o processo (assunto, síntese, autos e resolução) foi anonimizado com [REDACTED] via IA!'
          : 'IA indisponível: apenas dados básicos foram ocultados com [REDACTED]. Revise nomes de terceiros manualmente antes de publicar.',
        'info',
      );
    } catch {
      notify('Não foi possível gerar a publicação automática.', 'error');
    } finally {
      setRedactingAi(false);
    }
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
    const canPublishNow =
      resolvedAction === 'finalize' &&
      !selectedDemand.confidential &&
      Boolean(selectedDemand.userAllowsPublic) &&
      publishOnFinalize;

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
        ...(resolvedAction === 'finalize' && !selectedDemand.confidential
          ? {
              publishToDiary: canPublishNow,
              publicSubject: canPublishNow ? finalPubSubject : undefined,
              publicDemandText: canPublishNow
                ? finalPubDemandText.trim() ||
                  redactTextForDiary(selectedDemand.message, [selectedDemand.senderName, selectedDemand.senderEmail])
                : undefined,
              publicResolutionText: canPublishNow
                ? finalPubResText.trim() ||
                  redactTextForDiary(dispatchMessage.trim(), [selectedDemand.senderName, selectedDemand.senderEmail])
                : undefined,
              publicEvents: canPublishNow ? finalPubEvents : undefined,
            }
          : {}),
        files: dispatchFiles,
      });

      handleDemandUpdated(result.demand);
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
    if (demandTarget.confidential) {
      notify('Relatos sigilosos do CAMBLU Mulher nunca podem ser publicados no Diário Oficial.', 'error');
      return;
    }
    const latestFinal = [...demandTarget.events].reverse().find((ev) => ev.type === 'finalizacao');
    setDiaryTargetDemand(demandTarget);
    setDiaryIsPublic(Boolean(demandTarget.isPublic));
    setDiaryPublicSubject(demandTarget.publicSubject ?? null);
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
    setDiaryPublicEvents(demandTarget.publicEvents);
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
        publicSubject: diaryPublicSubject,
        publicDemandText: diaryDemandText,
        publicResolutionText: diaryResText.trim() ? diaryResText.trim() : null,
        publicEvents: diaryPublicEvents,
      });
      handleDemandUpdated(updated);
      setDiaryDialogOpen(false);
      setDiaryTargetDemand(null);
      notify(diaryIsPublic ? 'Publicação no Diário Oficial salva!' : 'Processo removido do Diário Oficial.');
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
      handleDemandUpdated(updated);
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
    if (manualTopic === 'CAMBLU Mulher' && (!canAccessCambluMulher || !mulherUnlocked)) {
      notify('Desbloqueie o canal CAMBLU Mulher com o PIN para criar registros sigilosos.', 'error');
      return;
    }

    setCreatingManual(true);
    try {
      const publish = manualTopic !== 'CAMBLU Mulher' && manualIsPublic;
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
        isPublic: publish,
        publicDemandText: publish
          ? manualPubDemand.trim() || redactTextForDiary(manualMessage, [manualSenderName, manualSenderEmail])
          : undefined,
        publicResolutionText:
          publish && manualStatus === 'finalizada'
            ? manualPubRes.trim() || redactTextForDiary(manualResolution, [manualSenderName, manualSenderEmail])
            : undefined,
      });
      handleDemandUpdated(created);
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
      [...visibleDemands]
        .filter((d) => d.isPublic)
        .sort((a, b) => (b.publishedAt || b.updatedAt).localeCompare(a.publishedAt || a.updatedAt)),
    [visibleDemands],
  );

  const activeDiaryTarget = diaryTargetDemand || selectedDemand;
  const availableTopicsForFilter = DEMAND_TOPICS.filter(
    (t) => t.topic !== 'CAMBLU Mulher' || canAccessCambluMulher,
  );

  return (
    <div className="m3-motion-panel" style={{ display: 'grid', gap: '1.5rem' }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.85rem' }}>
        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <h1 style={{ margin: 0 }}>Demandas, Ouvidoria & CAMBLU Mulher</h1>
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
            className="m3-btn m3-btn--outlined"
            disabled={visibleDemands.length < 2}
            onClick={() => setMergeOpen(true)}
          >
            <Icon name="merge" size={18} />
            <span>Unificar Demandas</span>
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
          {canAccessCambluMulher && (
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
          )}
          {canAccessCambluMulher && mulherUnlocked && (
            <button
              type="button"
              className="m3-btn m3-btn--text"
              onClick={() => lockMulherSession(false)}
              title="Bloquear visualização de relatos CAMBLU Mulher"
            >
              <Icon name="lock" size={18} />
              <span>Bloquear Mulher</span>
            </button>
          )}
        </div>
      </header>

      {!canAccessCambluMulher && (
        <div className="m3-card m3-card--tonal" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', padding: '0.85rem 1.05rem' }}>
          <span className="text-muted" style={{ fontSize: '0.86rem', display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <Icon name="shield" size={18} />
            Relatos sigilosos do <strong>CAMBLU Mulher</strong> estão isolados e acessíveis apenas às diretoras autorizadas.
          </span>
          <Link to="/back/gestoes" className="m3-btn m3-btn--outlined" style={{ minBlockSize: '34px', fontSize: '0.82rem' }}>
            Ver Permissões
          </Link>
        </div>
      )}

      <AdminDemandsKpis summary={summary} />

      {activeTab === 'diario' ? (
        <AdminDiaryManagementSection
          publishedDemands={publishedDemands}
          onBackToProcesses={() => setActiveTab('processos')}
          onEditEntry={(entry) => openDiaryEditor(entry)}
          onRequestDeleteEntry={(entry) => setConfirmDeleteDiaryDemand(entry)}
        />
      ) : (
        <>
          {canAccessCambluMulher && !mulherUnlocked && (
            <AdminMulherLockCard
              mulherPinConfigured={mulherPinConfigured}
              recoveryMode={recoveryMode}
              recoverySentTo={recoverySentTo}
              demoRecoveryHint={demoRecoveryHint}
              recoveryCodeInput={recoveryCodeInput}
              recoveryNewPin={recoveryNewPin}
              pinInput={pinInput}
              pinConfirmInput={pinConfirmInput}
              pinBusy={pinBusy}
              onChangeRecoveryCode={setRecoveryCodeInput}
              onChangeRecoveryNewPin={setRecoveryNewPin}
              onChangePinInput={setPinInput}
              onChangePinConfirmInput={setPinConfirmInput}
              onSetRecoveryMode={setRecoveryMode}
              onVerifyPin={handleVerifyMulherPin}
              onSetupPin={handleSetupMulherPin}
              onRequestRecovery={handleRequestPinRecovery}
              onResetPinWithCode={handleResetPinWithCode}
            />
          )}

          {canAccessCambluMulher && mulherUnlocked && loadingConfidential && (
            <div className="m3-card m3-card--tonal" style={{ padding: '0.75rem 1rem', fontSize: '0.86rem' }}>
              Carregando relatos sigilosos do CAMBLU Mulher...
            </div>
          )}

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
                    {availableTopicsForFilter.map((t) => (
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

          {filteredDemands.length === 0 ? (
            <article className="m3-card" style={{ textAlign: 'center', padding: '2rem' }}>
              <Icon name="inbox" size={38} className="text-muted" />
              <p className="text-muted" style={{ marginBlockStart: '0.5rem' }}>
                Nenhum processo encontrado com os filtros selecionados.
              </p>
            </article>
          ) : (
            <div className="admin-eproc-layout">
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
                        {d.mergedProtocols && d.mergedProtocols.length > 0 && (
                          <span className="m3-badge m3-badge--gold" style={{ fontSize: '0.68rem' }}>
                            Unificado (+{d.mergedProtocols.length})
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
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                          {d.evaluation ? (
                            <>
                              <Icon name="star" size={14} />
                              <span>{d.evaluation.rating}/5 ·</span>
                            </>
                          ) : null}
                          {formatDemandDateTime(d.updatedAt).slice(0, 10)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </aside>

              {selectedDemand && selectedDemand.confidential && !mulherUnlocked ? (
                <AdminMulherLockCard
                  protocolNumber={selectedDemand.protocolNumber}
                  mulherPinConfigured={mulherPinConfigured}
                  recoveryMode={recoveryMode}
                  recoverySentTo={recoverySentTo}
                  demoRecoveryHint={demoRecoveryHint}
                  recoveryCodeInput={recoveryCodeInput}
                  recoveryNewPin={recoveryNewPin}
                  pinInput={pinInput}
                  pinConfirmInput={pinConfirmInput}
                  pinBusy={pinBusy}
                  onChangeRecoveryCode={setRecoveryCodeInput}
                  onChangeRecoveryNewPin={setRecoveryNewPin}
                  onChangePinInput={setPinInput}
                  onChangePinConfirmInput={setPinConfirmInput}
                  onSetRecoveryMode={setRecoveryMode}
                  onVerifyPin={handleVerifyMulherPin}
                  onSetupPin={handleSetupMulherPin}
                  onRequestRecovery={handleRequestPinRecovery}
                  onResetPinWithCode={handleResetPinWithCode}
                />
              ) : (
                selectedDemand && (
                  <div style={{ display: 'grid', gap: '1.25rem', minInlineSize: 0 }}>
                    <AdminDemandsDispatchForm
                      selectedDemand={selectedDemand}
                      actionMode={actionMode}
                      requestResponse={requestResponse}
                      dispatchTitle={dispatchTitle}
                      dispatchMessage={dispatchMessage}
                      nextStatus={nextStatus}
                      reqItemDraft={reqItemDraft}
                      requestedItems={requestedItems}
                      dueDate={dueDate}
                      notifyEmail={notifyEmail}
                      dispatchFiles={dispatchFiles}
                      submitting={submitting}
                      publishOnFinalize={publishOnFinalize}
                      finalPubDemandText={finalPubDemandText}
                      finalPubResText={finalPubResText}
                      redactingAi={redactingAi}
                      onChangeActionMode={setActionMode}
                      onChangeRequestResponse={setRequestResponse}
                      onChangeDispatchTitle={setDispatchTitle}
                      onChangeDispatchMessage={setDispatchMessage}
                      onChangeNextStatus={setNextStatus}
                      onChangeReqItemDraft={setReqItemDraft}
                      onAddReqItem={handleAddReqItem}
                      onRemoveReqItem={handleRemoveReqItem}
                      onChangeDueDate={setDueDate}
                      onChangeNotifyEmail={setNotifyEmail}
                      onAddAdminFiles={handleAddAdminFiles}
                      onRemoveAdminFile={handleRemoveAdminFile}
                      onChangePublishOnFinalize={setPublishOnFinalize}
                      onChangeFinalPubDemandText={setFinalPubDemandText}
                      onChangeFinalPubResText={setFinalPubResText}
                      onOpenDiaryEditor={() => openDiaryEditor()}
                      onAiRedactFinalize={() =>
                        void handleAiRedact({
                          subject: selectedDemand.subject,
                          demandText: selectedDemand.message || finalPubDemandText,
                          resolutionText: dispatchMessage || finalPubResText,
                          events: selectedDemand.events,
                          knownNames: [selectedDemand.senderName, selectedDemand.senderEmail],
                          onApplied: (res) => {
                            setFinalPubSubject(res.redactedSubject);
                            setFinalPubDemandText(res.redactedDemandText);
                            setFinalPubResText(res.redactedResolutionText);
                            setFinalPubEvents(res.redactedEvents);
                          },
                        })
                      }
                      onSubmit={handleDispatchSubmit}
                      onNotify={notify}
                    />

                    <DemandProcessDetail
                      demand={selectedDemand}
                      viewerRole="admin"
                      includeAuth={true}
                      onDemandUpdated={handleDemandUpdated}
                    />
                  </div>
                )
              )}
            </div>
          )}
        </>
      )}

      <AdminDemandsMergeDialog
        open={mergeOpen}
        onClose={() => setMergeOpen(false)}
        demands={visibleDemands}
        initialDemand={selectedDemand}
        mulherUnlocked={mulherUnlocked}
        onMerged={handleMergedDemands}
        onNotify={notify}
      />

      <AdminManualDemandDialog
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        canCreateMulher={Boolean(canAccessCambluMulher && mulherUnlocked)}
        manualTopic={manualTopic}
        manualSubject={manualSubject}
        manualTurma={manualTurma}
        manualSenderName={manualSenderName}
        manualSenderEmail={manualSenderEmail}
        manualAnon={manualAnon}
        manualStatus={manualStatus}
        manualMessage={manualMessage}
        manualResolution={manualResolution}
        manualIsPublic={manualIsPublic}
        manualPubDemand={manualPubDemand}
        manualPubRes={manualPubRes}
        creatingManual={creatingManual}
        redactingAi={redactingAi}
        onChangeTopic={setManualTopic}
        onChangeSubject={setManualSubject}
        onChangeTurma={setManualTurma}
        onChangeSenderName={setManualSenderName}
        onChangeSenderEmail={setManualSenderEmail}
        onChangeAnon={setManualAnon}
        onChangeStatus={setManualStatus}
        onChangeMessage={setManualMessage}
        onChangeResolution={setManualResolution}
        onChangeIsPublic={setManualIsPublic}
        onChangePubDemand={setManualPubDemand}
        onChangePubRes={setManualPubRes}
        onAiRedact={() =>
          void handleAiRedact({
            subject: manualSubject,
            demandText: manualMessage || manualPubDemand,
            resolutionText: manualResolution || manualPubRes,
            knownNames: [manualSenderName, manualSenderEmail],
            onApplied: (res) => {
              setManualPubDemand(res.redactedDemandText);
              setManualPubRes(res.redactedResolutionText);
            },
          })
        }
        onSubmit={handleManualCreateSubmit}
        onNotify={notify}
      />

      <AdminDiaryEditorDialog
        open={diaryDialogOpen}
        target={activeDiaryTarget}
        diaryIsPublic={diaryIsPublic}
        diaryDemandText={diaryDemandText}
        diaryResText={diaryResText}
        savingDiary={savingDiary}
        redactingAi={redactingAi}
        confirmDeleteTarget={confirmDeleteDiaryDemand}
        deletingDiary={deletingDiary}
        onCloseEdit={() => {
          setDiaryDialogOpen(false);
          setDiaryTargetDemand(null);
        }}
        onChangeIsPublic={setDiaryIsPublic}
        onChangeDemandText={setDiaryDemandText}
        onChangeResText={setDiaryResText}
        onAiRedact={() => {
          if (!activeDiaryTarget) return;
          void handleAiRedact({
            subject: activeDiaryTarget.subject,
            demandText: activeDiaryTarget.message || diaryDemandText,
            resolutionText: diaryResText,
            events: activeDiaryTarget.events,
            knownNames: [activeDiaryTarget.senderName, activeDiaryTarget.senderEmail],
            onApplied: (res) => {
              setDiaryPublicSubject(res.redactedSubject);
              setDiaryDemandText(res.redactedDemandText);
              setDiaryResText(res.redactedResolutionText);
              setDiaryPublicEvents(res.redactedEvents);
            },
          });
        }}
        onSaveEdit={handleSaveDiaryDialog}
        onCloseDelete={() => setConfirmDeleteDiaryDemand(null)}
        onConfirmDelete={() => void handleConfirmDeleteDiary()}
        onNotify={notify}
      />

      {canAccessCambluMulher && (
        <AdminMulherPinDialog
          open={pinDialogOpen}
          onClose={() => setPinDialogOpen(false)}
          mulherPinConfigured={mulherPinConfigured}
          recoveryMode={recoveryMode}
          recoverySentTo={recoverySentTo}
          demoRecoveryHint={demoRecoveryHint}
          currentPinInput={currentPinInput}
          pinInput={pinInput}
          pinConfirmInput={pinConfirmInput}
          recoveryCodeInput={recoveryCodeInput}
          recoveryNewPin={recoveryNewPin}
          pinBusy={pinBusy}
          onSetRecoveryMode={setRecoveryMode}
          onChangeCurrentPin={setCurrentPinInput}
          onChangePin={setPinInput}
          onChangePinConfirm={setPinConfirmInput}
          onChangeRecoveryCode={setRecoveryCodeInput}
          onChangeRecoveryNewPin={setRecoveryNewPin}
          onSetupPin={handleSetupMulherPin}
          onRequestRecovery={handleRequestPinRecovery}
          onResetPinWithCode={handleResetPinWithCode}
        />
      )}
    </div>
  );
}
