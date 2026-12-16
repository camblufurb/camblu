import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { M3Dialog } from '../../components/M3Dialog';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/ToastProvider';
import { MagicPenIcon } from '../../components/admin/minutes/MagicPenIcon';
import { MinutesAgendaCard } from '../../components/admin/minutes/MinutesAgendaCard';
import { MinutesAttendanceSection } from '../../components/admin/minutes/MinutesAttendanceSection';
import { MinutesCertificatesDialog } from '../../components/admin/minutes/MinutesCertificatesDialog';
import { MinutesListSidebar } from '../../components/admin/minutes/MinutesListSidebar';
import { useAppData } from '../../context/AppDataContext';
import { useAuth } from '../../context/AuthContext';
import { generateAbntAtaPdfBytes } from '../../lib/abntAtaPdfExporter';
import { triggerBlobDownload } from '../../lib/certificateRenderer';
import { sortGestaoTermsDesc } from '../../lib/gestoes';
import { safeExternalUrl } from '../../lib/validators';
import {
  buildAgendaItemsFromDemands,
  buildPublicMeetingMinute,
  createAgendaItem,
  createBlankMeetingMinute,
  filterUnimportedOpenDemands,
  listOpenImportableDemands,
  MEETING_TYPE_LABELS,
  requestInstitutionalMinutesFormatting,
  syncAttendanceWithGestao,
} from '../../lib/minutesService';
import {
  deletePublishedAtaPdfFromStorage,
  loadMemberSignaturePngBytes,
  persistPublishedAtaPdf,
} from '../../lib/signatureImageUtils';
import type {
  MeetingAgendaItem,
  MeetingAttendanceStatus,
  MeetingMinute,
  MeetingMinuteType,
} from '../../types/domain';

type AutosaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

const AUTOSAVE_DEBOUNCE_MS = 5000;

export function AdminMinutesPage() {
  const {
    gestoes,
    gestaoPrivateMeta,
    meetingMinutes,
    demands,
    transparencyMeta,
    updateTransparencyMeta,
    saveMeetingMinute,
    publishMeetingMinute,
    deleteMeetingMinute,
  } = useAppData();
  const { profile } = useAuth();
  const { notify } = useToast();

  const sortedGestoes = useMemo(() => sortGestaoTermsDesc(gestoes), [gestoes]);
  const latestGestao = sortedGestoes[0];
  const openDemands = useMemo(() => listOpenImportableDemands(demands), [demands]);

  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<MeetingMinute | null>(null);
  const [autosaveState, setAutosaveState] = useState<AutosaveState>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<string>('');
  const [forcingSave, setForcingSave] = useState(false);
  const [driveUrl, setDriveUrl] = useState(transparencyMeta.driveMinutesUrl);
  const [savingDriveUrl, setSavingDriveUrl] = useState(false);
  const [generatingIds, setGeneratingIds] = useState<Record<string, boolean>>({});
  const [publishing, setPublishing] = useState(false);
  const [previewingPdf, setPreviewingPdf] = useState(false);
  const [certModalOpen, setCertModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MeetingMinute | null>(null);
  const [deleting, setDeleting] = useState(false);

  const debounceTimerRef = useRef<number | null>(null);
  const latestPendingRef = useRef<MeetingMinute | null>(null);
  const initializedRef = useRef(false);

  useEffect(() => {
    setDriveUrl(transparencyMeta.driveMinutesUrl || '');
  }, [transparencyMeta.driveMinutesUrl]);

  // Grava imediatamente qualquer salvamento automático pendente
  const flushPendingAutosave = useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const pending = latestPendingRef.current;
    if (!pending) return;
    latestPendingRef.current = null;
    setAutosaveState('saving');
    try {
      await saveMeetingMinute(pending);
      setAutosaveState('saved');
      setLastSavedAt(
        new Date().toLocaleTimeString('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      );
    } catch {
      latestPendingRef.current = pending;
      setAutosaveState('error');
    }
  }, [saveMeetingMinute]);

  const scheduleAutosave = useCallback(
    (nextDraft: MeetingMinute) => {
      const stamped: MeetingMinute = {
        ...nextDraft,
        updatedAt: new Date().toISOString(),
        ...(profile?.email ? { updatedByEmail: profile.email } : {}),
      };
      setDraft(stamped);
      latestPendingRef.current = stamped;
      setAutosaveState('pending');

      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        void flushPendingAutosave();
      }, AUTOSAVE_DEBOUNCE_MS);
    },
    [flushPendingAutosave, profile?.email],
  );

  const handleForceSaveDraft = async () => {
    if (!draft || forcingSave) return;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const stamped: MeetingMinute = {
      ...draft,
      updatedAt: new Date().toISOString(),
      ...(profile?.email ? { updatedByEmail: profile.email } : {}),
    };
    latestPendingRef.current = null;
    setDraft(stamped);
    setForcingSave(true);
    setAutosaveState('saving');
    try {
      await saveMeetingMinute(stamped);
      setAutosaveState('saved');
      setLastSavedAt(
        new Date().toLocaleTimeString('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      );
      notify('Rascunho da ata salvo!');
    } catch (err) {
      latestPendingRef.current = stamped;
      setAutosaveState('error');
      notify(err instanceof Error ? err.message : 'Erro ao salvar rascunho da ata.', 'error');
    } finally {
      setForcingSave(false);
    }
  };

  const saveMeetingMinuteRef = useRef(saveMeetingMinute);
  saveMeetingMinuteRef.current = saveMeetingMinute;

  // Grava o salvamento automático pendente ao sair/desmontar usando referência estável para evitar disparos em cascata
  useEffect(() => {
    const handlePageHide = () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (latestPendingRef.current) {
        const pending = latestPendingRef.current;
        latestPendingRef.current = null;
        void saveMeetingMinuteRef.current(pending).catch(() => undefined);
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      handlePageHide();
    };
  }, []);

  // Seleciona a primeira ata existente ao carregar ou permanece pronto para criar uma nova
  useEffect(() => {
    if (initializedRef.current) return;
    if (meetingMinutes.length > 0) {
      initializedRef.current = true;
      setSelectedId(meetingMinutes[0].id);
      setDraft(meetingMinutes[0]);
      setAutosaveState('saved');
    }
  }, [meetingMinutes]);

  const handleSelectMinute = async (id: string) => {
    await flushPendingAutosave();
    const target = meetingMinutes.find((m) => m.id === id);
    if (!target) return;
    setSelectedId(target.id);
    setDraft(target);
    setAutosaveState('saved');
  };

  const handleCreateNewMinute = async (withOpenDemands = false) => {
    await flushPendingAutosave();
    const created = createBlankMeetingMinute({
      latestGestao,
      existingMinutes: meetingMinutes,
      creatorEmail: profile?.email,
      importOpenDemands: withOpenDemands ? openDemands : undefined,
    });
    initializedRef.current = true;
    setSelectedId(created.id);
    setDraft(created);
    setAutosaveState('saving');
    try {
      await saveMeetingMinute(created);
      setAutosaveState('saved');
      setLastSavedAt(
        new Date().toLocaleTimeString('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      );
      notify(
        withOpenDemands && openDemands.length > 0
          ? `Nova ata criada com ${openDemands.length} demanda(s) aberta(s) importada(s) como pautas!`
          : `Nova ata criada com lista de presença importada da ${created.gestaoName}!`,
      );
    } catch (err) {
      setAutosaveState('error');
      notify(err instanceof Error ? err.message : 'Erro ao iniciar nova ata.', 'error');
    }
  };

  const unimportedOpenDemands = useMemo(
    () => (draft ? filterUnimportedOpenDemands(openDemands, draft.agendas) : openDemands),
    [draft, openDemands],
  );

  const handleImportOpenDemandsIntoDraft = () => {
    if (!draft || unimportedOpenDemands.length === 0) return;
    const nextAgendas = buildAgendaItemsFromDemands(unimportedOpenDemands, draft.agendas);
    scheduleAutosave({ ...draft, agendas: nextAgendas });
    notify(`${unimportedOpenDemands.length} demanda(s) aberta(s) de /back/demandas importada(s) como pautas!`);
  };

  const activeGestaoObj = useMemo(
    () =>
      (draft ? sortedGestoes.find((g) => g.id === draft.gestaoId) : undefined) || latestGestao,
    [draft, latestGestao, sortedGestoes],
  );
  const activePrivateMeta = draft ? gestaoPrivateMeta[draft.gestaoId] : undefined;

  const handleSwitchGestaoForDraft = (newGestaoId: string) => {
    if (!draft) return;
    const targetGestao = sortedGestoes.find((g) => g.id === newGestaoId);
    if (!targetGestao) return;
    scheduleAutosave({
      ...draft,
      gestaoId: targetGestao.id,
      gestaoName: targetGestao.chapaName,
      gestaoYear: targetGestao.year,
      attendance: syncAttendanceWithGestao([], targetGestao),
    });
    notify(`Lista de presença atualizada para ${targetGestao.chapaName} (${targetGestao.year}).`);
  };

  const handleSyncRoster = () => {
    if (!draft || !activeGestaoObj) return;
    scheduleAutosave({
      ...draft,
      gestaoName: activeGestaoObj.chapaName,
      gestaoYear: activeGestaoObj.year,
      attendance: syncAttendanceWithGestao(draft.attendance, activeGestaoObj),
    });
    notify('Lista de presença sincronizada com o cadastro da gestão!');
  };

  const handleChangeMemberStatus = (memberId: string, status: MeetingAttendanceStatus) => {
    if (!draft) return;
    scheduleAutosave({
      ...draft,
      attendance: draft.attendance.map((a) =>
        a.memberId === memberId ? { ...a, status } : a,
      ),
    });
  };

  const handleChangeMemberJustification = (memberId: string, justification: string) => {
    if (!draft) return;
    scheduleAutosave({
      ...draft,
      attendance: draft.attendance.map((a) =>
        a.memberId === memberId ? { ...a, justification } : a,
      ),
    });
  };

  const handleMarkAllPresent = () => {
    if (!draft) return;
    scheduleAutosave({
      ...draft,
      attendance: draft.attendance.map((a) => ({ ...a, status: 'presente' })),
    });
  };

  const handleAddAgenda = () => {
    if (!draft) return;
    const nextOrder = draft.agendas.length + 1;
    scheduleAutosave({
      ...draft,
      agendas: [...draft.agendas, createAgendaItem(nextOrder)],
    });
  };

  const handleUpdateAgenda = (agendaId: string, patch: Partial<MeetingAgendaItem>) => {
    if (!draft) return;
    scheduleAutosave({
      ...draft,
      agendas: draft.agendas.map((ag) => (ag.id === agendaId ? { ...ag, ...patch } : ag)),
    });
  };

  const handleMoveAgenda = (index: number, direction: -1 | 1) => {
    if (!draft) return;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= draft.agendas.length) return;
    const copy = [...draft.agendas];
    [copy[index], copy[targetIdx]] = [copy[targetIdx], copy[index]];
    const reindexed = copy.map((ag, idx) => ({ ...ag, order: idx + 1 }));
    scheduleAutosave({ ...draft, agendas: reindexed });
  };

  const handleRemoveAgenda = (agendaId: string) => {
    if (!draft || draft.agendas.length <= 1) return;
    const filtered = draft.agendas
      .filter((ag) => ag.id !== agendaId)
      .map((ag, idx) => ({ ...ag, order: idx + 1 }));
    scheduleAutosave({ ...draft, agendas: filtered });
  };

  // Formata uma única pauta utilizando IA
  const handleFormatSingleAgenda = async (agendaId: string) => {
    if (!draft) return;
    const target = draft.agendas.find((a) => a.id === agendaId);
    if (!target || (!target.notes.trim() && !target.title.trim())) {
      notify('Escreva anotações na pauta antes de arrumar o texto.', 'info');
      return;
    }

    setGeneratingIds((prev) => ({ ...prev, [agendaId]: true }));
    try {
      const results = await requestInstitutionalMinutesFormatting({
        meetingTitle: draft.title,
        gestaoName: `${draft.gestaoName} (${draft.gestaoYear})`,
        meetingDate: draft.meetingDate,
        items: [{ id: target.id, title: target.title, notes: target.notes }],
      });
      const formatted = results.find((r) => r.id === agendaId)?.formattedText;
      if (formatted) {
        const nowIso = new Date().toISOString();
        setDraft((prev) => {
          if (!prev) return prev;
          const next: MeetingMinute = {
            ...prev,
            updatedAt: nowIso,
            agendas: prev.agendas.map((ag) =>
              ag.id === agendaId
                ? {
                    ...ag,
                    formattedText: formatted,
                    activeTab: 'final',
                    formattedAt: nowIso,
                  }
                : ag,
            ),
          };
          latestPendingRef.current = next;
          return next;
        });
        await flushPendingAutosave();
        notify('Anotações convertidas para redação formal de ata!');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao formatar pauta.', 'error');
    } finally {
      setGeneratingIds((prev) => ({ ...prev, [agendaId]: false }));
    }
  };

  // "Arrumar todas" — transforma simultaneamente todas as pautas com anotações
  const handleFormatAllAgendas = async () => {
    if (!draft) return;
    const eligible = draft.agendas.filter((ag) => Boolean(ag.notes.trim() || ag.title.trim()));
    if (eligible.length === 0) {
      notify('Escreva anotações em ao menos uma pauta antes de usar "Arrumar todas".', 'info');
      return;
    }

    const busyMap: Record<string, boolean> = {};
    for (const item of eligible) {
      busyMap[item.id] = true;
    }
    setGeneratingIds((prev) => ({ ...prev, ...busyMap }));

    try {
      const results = await requestInstitutionalMinutesFormatting({
        meetingTitle: draft.title,
        gestaoName: `${draft.gestaoName} (${draft.gestaoYear})`,
        meetingDate: draft.meetingDate,
        items: eligible.map((ag) => ({ id: ag.id, title: ag.title, notes: ag.notes })),
      });

      const byId = new Map(results.map((r) => [r.id, r.formattedText]));
      const nowIso = new Date().toISOString();

      setDraft((prev) => {
        if (!prev) return prev;
        const next: MeetingMinute = {
          ...prev,
          updatedAt: nowIso,
          agendas: prev.agendas.map((ag) => {
            const generated = byId.get(ag.id);
            if (!generated) return ag;
            return {
              ...ag,
              formattedText: generated,
              activeTab: 'final',
              formattedAt: nowIso,
            };
          }),
        };
        latestPendingRef.current = next;
        return next;
      });

      await flushPendingAutosave();
      notify(`${results.length} pauta(s) formatada(s) para padrão institucional de ata!`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao formatar todas as pautas.', 'error');
    } finally {
      setGeneratingIds((prev) => {
        const next = { ...prev };
        for (const item of eligible) {
          next[item.id] = false;
        }
        return next;
      });
    }
  };

  const buildPdfWithMemberSignatures = async (targetMinute: MeetingMinute): Promise<Uint8Array> => {
    const presentMembers = targetMinute.attendance.filter((a) => a.status === 'presente');
    const membersMeta = gestaoPrivateMeta[targetMinute.gestaoId]?.membersMeta || {};
    const signaturePngByMemberId: Record<string, Uint8Array | null> = {};

    await Promise.all(
      presentMembers.map(async (m) => {
        const info = membersMeta[m.memberId];
        if (!info) return;
        const bytes = await loadMemberSignaturePngBytes(info);
        if (bytes) {
          signaturePngByMemberId[m.memberId] = bytes;
        }
      }),
    );

    return generateAbntAtaPdfBytes({
      minute: targetMinute,
      signaturePngByMemberId,
    });
  };

  const handleDownloadPreviewPdf = async () => {
    if (!draft || previewingPdf) return;
    setPreviewingPdf(true);
    try {
      await flushPendingAutosave();
      const pdfBytes = await buildPdfWithMemberSignatures(draft);
      const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
      const fileSlug = `ata-${draft.ataNumber}-${draft.meetingDate || 'camblu'}`;
      triggerBlobDownload(blob, `${fileSlug}.pdf`);
      notify('PDF da ata (ABNT + Times New Roman) baixado!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao gerar prévia do PDF da ata.', 'error');
    } finally {
      setPreviewingPdf(false);
    }
  };

  const handlePublishAta = async () => {
    if (!draft || publishing) return;
    const hasContent = draft.agendas.some((a) =>
      Boolean(a.title.trim() || a.formattedText.trim() || a.notes.trim()),
    );
    if (!hasContent) {
      notify('Preencha ao menos uma pauta antes de publicar a ata na Transparência.', 'error');
      return;
    }

    setPublishing(true);
    try {
      await flushPendingAutosave();
      const pdfBytes = await buildPdfWithMemberSignatures(draft);
      const fileSlug = `ata-${String(draft.ataNumber).padStart(2, '0')}-${draft.meetingDate || draft.gestaoYear}`;

      const uploaded = await persistPublishedAtaPdf(
        pdfBytes,
        draft.id,
        fileSlug,
        draft.publishedPdfStoragePath,
      );

      const nowIso = new Date().toISOString();
      const publishedMinute: MeetingMinute = {
        ...draft,
        status: 'published',
        publishedAt: draft.publishedAt || nowIso,
        publishedPdfUrl: uploaded.pdfUrl,
        ...(uploaded.storagePath ? { publishedPdfStoragePath: uploaded.storagePath } : {}),
        publishedSnapshotUpdatedAt: nowIso,
        updatedAt: nowIso,
        ...(profile?.email ? { updatedByEmail: profile.email } : {}),
      };

      const publicAta = buildPublicMeetingMinute(publishedMinute, uploaded.pdfUrl, nowIso);
      await publishMeetingMinute(publishedMinute, publicAta);

      setDraft(publishedMinute);
      setAutosaveState('saved');
      setLastSavedAt(
        new Date().toLocaleTimeString('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      );

      // Dispara também o download automático da cópia oficial em PDF ABNT
      const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
      triggerBlobDownload(blob, `${fileSlug}.pdf`);

      notify('Ata publicada na Transparência e PDF oficial ABNT gerado com assinaturas!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível publicar a ata.', 'error');
    } finally {
      setPublishing(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      if (latestPendingRef.current?.id === deleteTarget.id) {
        latestPendingRef.current = null;
        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
      }

      if (deleteTarget.publishedPdfStoragePath) {
        await deletePublishedAtaPdfFromStorage(deleteTarget.publishedPdfStoragePath);
      }

      await deleteMeetingMinute(deleteTarget.id);

      const remaining = meetingMinutes.filter((m) => m.id !== deleteTarget.id);
      if (selectedId === deleteTarget.id) {
        const next = remaining[0] || null;
        setSelectedId(next?.id || '');
        setDraft(next);
      }

      setDeleteTarget(null);
      notify('Ata removida da plataforma e da página de Transparência.', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao excluir ata.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const anyGenerating = Object.values(generatingIds).some(Boolean);
  const isPublished = draft?.status === 'published';
  const hasUnpublishedEdits = Boolean(
    draft &&
      isPublished &&
      draft.publishedSnapshotUpdatedAt &&
      draft.updatedAt > draft.publishedSnapshotUpdatedAt,
  );

  return (
    <div className="m3-motion-panel" style={{ display: 'grid', gap: '1.5rem' }}>
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'start',
          gap: '0.85rem',
        }}
      >
        <div style={{ display: 'grid', gap: '0.3rem' }}>
          <h1>Atas de Reunião &amp; Sistema de Chamadas</h1>
          <p className="text-muted" style={{ margin: 0 }}>
            Gerencie o acervo e os rascunhos das atas, registre chamadas, organize textos em padrão institucional, gere PDFs nas normas da ABNT com assinaturas e publique na Transparência.
          </p>
        </div>

        {draft && (
          <button
            type="button"
            className="minutes-autosave-pill"
            data-status={autosaveState}
            aria-live="polite"
            onClick={() => void handleForceSaveDraft()}
            title="Clique para salvar o rascunho imediatamente"
            style={{ cursor: 'pointer' }}
          >
            <Icon
              name={
                autosaveState === 'saving'
                  ? 'sync'
                  : autosaveState === 'pending'
                    ? 'schedule'
                    : autosaveState === 'error'
                      ? 'error'
                      : 'cloud_done'
              }
              size={16}
            />
            <span>
              {autosaveState === 'saving'
                ? 'Salvando alterações...'
                : autosaveState === 'pending'
                  ? 'Alterações pendentes — salva em 5s'
                  : autosaveState === 'error'
                    ? 'Erro no autosave — clique para reenviar'
                    : lastSavedAt
                      ? `Salvo automaticamente às ${lastSavedAt}`
                      : 'Autosave ativo (5s)'}
            </span>
          </button>
        )}
      </header>

      {/* Lista de Atas (Rascunhos + Publicadas) + Acervo Histórico Drive + Botão de Certificados */}
      <MinutesListSidebar
        minutes={meetingMinutes}
        selectedId={selectedId}
        openDemandsCount={openDemands.length}
        driveUrl={driveUrl}
        savingDriveUrl={savingDriveUrl}
        onChangeDriveUrl={setDriveUrl}
        onSaveDriveUrl={() => {
          void (async () => {
            setSavingDriveUrl(true);
            try {
              await updateTransparencyMeta({
                ...transparencyMeta,
                driveMinutesUrl: driveUrl.trim(),
                updatedAt: new Date().toISOString(),
              });
              notify('Link do acervo de atas atualizado no portal!');
            } finally {
              setSavingDriveUrl(false);
            }
          })();
        }}
        onSelect={(id) => void handleSelectMinute(id)}
        onCreateNew={() => void handleCreateNewMinute(false)}
        onCreateNewWithOpenDemands={() => void handleCreateNewMinute(true)}
        onOpenCertificatesModal={() => setCertModalOpen(true)}
        onRequestDelete={(item) => setDeleteTarget(item)}
      />

      {!draft ? (
        <article
          className="m3-card"
          style={{
            padding: '2.4rem 1.5rem',
            textAlign: 'center',
            display: 'grid',
            gap: '0.85rem',
            justifyItems: 'center',
          }}
        >
          <Icon name="history_edu" size={44} />
          <h2 style={{ margin: 0 }}>Inicie a primeira ata da gestão</h2>
          <p className="text-muted" style={{ margin: 0, maxInlineSize: '36rem' }}>
            Ao criar uma nova ata, todos os membros da gestão mais recente ({latestGestao?.chapaName || 'Gestão Atual'}) são importados automaticamente para a chamada.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '0.65rem' }}>
            <button type="button" className="minutes-btn-blue-25d" onClick={() => void handleCreateNewMinute(false)}>
              <Icon name="add_circle" size={19} />
              <span>Criar Nova Ata &amp; Chamada</span>
            </button>
            {openDemands.length > 0 && (
              <button
                type="button"
                className="m3-btn m3-btn--tonal"
                onClick={() => void handleCreateNewMinute(true)}
              >
                <Icon name="playlist_add" size={19} />
                <span>Criar com Demandas Abertas ({openDemands.length})</span>
              </button>
            )}
          </div>
        </article>
      ) : (
        <>
          {/* Cabeçalho e Metadados da Reunião */}
          <article className="m3-card" style={{ display: 'grid', gap: '1.1rem' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.65rem' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
                <h2 style={{ margin: 0 }}>Dados da Reunião</h2>
                <span className={`m3-badge ${isPublished ? 'm3-badge--success' : 'm3-badge--gold'}`}>
                  <Icon name={isPublished ? 'public' : 'edit_document'} size={14} />
                  <span>{isPublished ? 'Ata Publicada na Transparência' : 'Rascunho Interno'}</span>
                </span>
                {hasUnpublishedEdits && (
                  <span className="m3-badge m3-badge--blue">
                    Alterações salvas no /back — clique em &ldquo;Atualizar Publicação&rdquo; para regenerar o PDF público
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                {draft.publishedPdfUrl && (
                  <a
                    href={safeExternalUrl(draft.publishedPdfUrl)}
                    target="_blank"
                    rel="noreferrer"
                    download={`ata-${draft.ataNumber}-${draft.meetingDate}.pdf`}
                    className="m3-btn m3-btn--outlined"
                    style={{ minBlockSize: '36px', paddingInline: '0.85rem', fontSize: '0.82rem' }}
                  >
                    <Icon name="picture_as_pdf" size={16} />
                    <span>Ver PDF Publicado</span>
                  </a>
                )}
                <button
                  type="button"
                  className="m3-btn m3-btn--outlined"
                  style={{
                    minBlockSize: '36px',
                    paddingInline: '0.85rem',
                    fontSize: '0.82rem',
                    color: 'var(--md-sys-color-error)',
                    borderColor: 'var(--md-sys-color-error)',
                  }}
                  onClick={() => setDeleteTarget(draft)}
                >
                  <Icon name="delete" size={16} />
                  <span>Excluir Ata</span>
                </button>
              </div>
            </div>

            <div className="grid-two">
              <div className="m3-field">
                <label htmlFor="ata-title">Título identificador da reunião</label>
                <input
                  id="ata-title"
                  type="text"
                  className="m3-input"
                  value={draft.title}
                  onChange={(e) => scheduleAutosave({ ...draft, title: e.target.value })}
                  placeholder="Ex.: 1ª Reunião Ordinária — Gestão Resolução"
                />
              </div>

              <div className="grid-two">
                <div className="m3-field">
                  <label htmlFor="ata-num">Nº da Ata</label>
                  <input
                    id="ata-num"
                    type="number"
                    min={1}
                    className="m3-input"
                    value={draft.ataNumber}
                    onChange={(e) =>
                      scheduleAutosave({
                        ...draft,
                        ataNumber: Math.max(1, Math.floor(Number(e.target.value) || 1)),
                      })
                    }
                  />
                </div>

                <div className="m3-field">
                  <label htmlFor="ata-type">Natureza</label>
                  <select
                    id="ata-type"
                    className="m3-select"
                    value={draft.meetingType}
                    onChange={(e) =>
                      scheduleAutosave({
                        ...draft,
                        meetingType: e.target.value as MeetingMinuteType,
                      })
                    }
                  >
                    {(Object.keys(MEETING_TYPE_LABELS) as MeetingMinuteType[]).map((k) => (
                      <option key={k} value={k}>
                        {MEETING_TYPE_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="grid-two">
              <div className="grid-two">
                <div className="m3-field">
                  <label htmlFor="ata-date">Data da reunião</label>
                  <input
                    id="ata-date"
                    type="date"
                    className="m3-input"
                    value={draft.meetingDate}
                    onChange={(e) => scheduleAutosave({ ...draft, meetingDate: e.target.value })}
                  />
                </div>

                <div className="m3-field">
                  <label htmlFor="ata-gestao">Gestão convocada</label>
                  <select
                    id="ata-gestao"
                    className="m3-select"
                    value={draft.gestaoId}
                    onChange={(e) => handleSwitchGestaoForDraft(e.target.value)}
                  >
                    {sortedGestoes.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.year} — {g.chapaName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid-two">
                <div className="m3-field">
                  <label htmlFor="ata-start">Início</label>
                  <input
                    id="ata-start"
                    type="time"
                    className="m3-input"
                    value={draft.startTime}
                    onChange={(e) => scheduleAutosave({ ...draft, startTime: e.target.value })}
                  />
                </div>

                <div className="m3-field">
                  <label htmlFor="ata-end">Encerramento</label>
                  <input
                    id="ata-end"
                    type="time"
                    className="m3-input"
                    value={draft.endTime}
                    onChange={(e) => scheduleAutosave({ ...draft, endTime: e.target.value })}
                  />
                </div>
              </div>
            </div>

            <div className="m3-field">
              <label htmlFor="ata-location">Local ou plataforma da reunião</label>
              <input
                id="ata-location"
                type="text"
                className="m3-input"
                value={draft.location}
                onChange={(e) => scheduleAutosave({ ...draft, location: e.target.value })}
                placeholder="Ex.: Sala do CAMBLU — Campus I FURB / Reunião Remota via Google Meet"
              />
            </div>
          </article>

          {/* Lista de Presença (Sistema de Chamadas) */}
          <MinutesAttendanceSection
            gestaoName={draft.gestaoName}
            gestaoYear={draft.gestaoYear}
            attendance={draft.attendance}
            privateMeta={activePrivateMeta}
            onChangeStatus={handleChangeMemberStatus}
            onChangeJustification={handleChangeMemberJustification}
            onMarkAllPresent={handleMarkAllPresent}
            onSyncRosterFromGestao={handleSyncRoster}
          />

          {/* Pautas da Reunião */}
          <section style={{ display: 'grid', gap: '1rem' }} aria-label="Pautas da Reunião">
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.65rem' }}>
              <div>
                <h2 style={{ margin: 0 }}>Pautas da Reunião ({draft.agendas.length})</h2>
                <p className="text-muted" style={{ margin: 0, fontSize: '0.85rem' }}>
                  Escreva as anotações em cada pauta e use o botão da caneta mágica para converter em linguagem formal de ata. Alterne livremente entre <strong>Anotações</strong> e <strong>Texto Final</strong>.
                </p>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                {unimportedOpenDemands.length > 0 && (
                  <button
                    type="button"
                    className="m3-btn m3-btn--tonal"
                    style={{ minBlockSize: '40px', paddingInline: '1rem' }}
                    onClick={handleImportOpenDemandsIntoDraft}
                    title="Importar demandas em aberto de /back/demandas como pautas desta ata"
                  >
                    <Icon name="playlist_add" size={19} />
                    <span>Importar Demandas Abertas ({unimportedOpenDemands.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  className="minutes-btn-blue-25d"
                  style={{ minBlockSize: '40px', paddingInline: '1.05rem' }}
                  onClick={handleAddAgenda}
                >
                  <Icon name="add" size={19} />
                  <span>Adicionar Pauta</span>
                </button>
              </div>
            </div>

            {draft.agendas.map((ag, idx) => (
              <MinutesAgendaCard
                key={ag.id}
                index={idx}
                totalCount={draft.agendas.length}
                item={ag}
                isGenerating={Boolean(generatingIds[ag.id])}
                onUpdate={(patch) => handleUpdateAgenda(ag.id, patch)}
                onFormatWithAi={() => void handleFormatSingleAgenda(ag.id)}
                onMoveUp={() => handleMoveAgenda(idx, -1)}
                onMoveDown={() => handleMoveAgenda(idx, 1)}
                onRemove={() => handleRemoveAgenda(ag.id)}
              />
            ))}

            <button
              type="button"
              className="m3-card m3-card--interactive"
              onClick={handleAddAgenda}
              style={{
                borderStyle: 'dashed',
                borderWidth: '2px',
                borderColor: '#3b82f7',
                background: '#f5f9ff',
                color: '#1d4ed8',
                padding: '0.95rem 1.25rem',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.5rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <Icon name="add_circle" size={20} />
              <span>Adicionar Nova Pauta à Reunião</span>
            </button>
          </section>

          {/* Barra Inferior Fixa: Arrumar todas + Salvar Rascunho + Salvar como PDF + Publicar */}
          <div className="minutes-bottom-bar">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.6rem' }}>
              <button
                type="button"
                className="minutes-btn-ai-25d"
                disabled={anyGenerating || publishing}
                onClick={() => void handleFormatAllAgendas()}
              >
                <MagicPenIcon size={19} />
                <span>{anyGenerating ? 'Arrumando pautas...' : 'Arrumar todas'}</span>
              </button>

              <button
                type="button"
                className="m3-btn m3-btn--tonal"
                style={{ minBlockSize: '42px', paddingInline: '1rem' }}
                disabled={forcingSave || publishing || anyGenerating}
                onClick={() => void handleForceSaveDraft()}
              >
                <Icon name="cloud_sync" size={18} />
                <span>{forcingSave ? 'Salvando...' : 'Salvar Rascunho'}</span>
              </button>

              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                style={{ minBlockSize: '42px', paddingInline: '1rem' }}
                disabled={previewingPdf || publishing || anyGenerating}
                onClick={() => void handleDownloadPreviewPdf()}
              >
                <Icon name="download" size={18} />
                <span>{previewingPdf ? 'Gerando PDF...' : 'Salvar como PDF'}</span>
              </button>
            </div>

            <button
              type="button"
              className="minutes-btn-blue-25d"
              disabled={publishing || anyGenerating}
              onClick={() => void handlePublishAta()}
            >
              <Icon name="publish" size={19} />
              <span>
                {publishing
                  ? 'Gerando PDF ABNT e publicando...'
                  : isPublished
                    ? 'Atualizar Publicação na Transparência'
                    : 'Publicar'}
              </span>
            </button>
          </div>
        </>
      )}

      {/* Modal de Certificados de Final de Gestão */}
      <MinutesCertificatesDialog
        open={certModalOpen}
        onClose={() => setCertModalOpen(false)}
        gestoes={sortedGestoes}
        initialGestaoId={draft?.gestaoId || latestGestao?.id}
      />

      {/* Modal Customizado Sem Blur para Confirmação de Exclusão */}
      <M3Dialog
        open={Boolean(deleteTarget)}
        onClose={() => !deleting && setDeleteTarget(null)}
        title="Excluir Ata de Reunião"
      >
        <div style={{ display: 'grid', gap: '1rem' }}>
          <p style={{ margin: 0 }}>
            Tem certeza de que deseja excluir permanentemente{' '}
            <strong>{deleteTarget?.title || `a Ata nº ${deleteTarget?.ataNumber}`}</strong>?
          </p>
          {deleteTarget?.status === 'published' && (
            <div className="m3-card m3-card--tonal" style={{ padding: '0.8rem 1rem', fontSize: '0.85rem' }}>
              Esta ata já está publicada. Ao confirmar, ela e seu PDF serão removidos imediatamente da página pública de <strong>Transparência</strong>.
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem' }}>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="m3-btn m3-btn--filled"
              style={{ background: 'var(--md-sys-color-error)', color: 'var(--md-sys-color-on-error)' }}
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              <Icon name="delete_forever" size={18} />
              <span>{deleting ? 'Excluindo...' : 'Confirmar Exclusão'}</span>
            </button>
          </div>
        </div>
      </M3Dialog>
    </div>
  );
}
