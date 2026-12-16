import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, getDocs } from 'firebase/firestore';
import { ImageCropper1x1 } from '../../components/admin/ImageCropper1x1';
import { SignatureInputField } from '../../components/admin/SignatureInputField';
import {
  GestaoBulkUpdateDialog,
  type BulkGestaoApplyRow,
} from '../../components/admin/gestoes/GestaoBulkUpdateDialog';
import { GestaoPermissionsSection } from '../../components/admin/gestoes/GestaoPermissionsSection';
import { M3_SHAPE_ROTATION } from '../../components/ExpressiveShapeFrame';
import { M3Dialog } from '../../components/M3Dialog';
import { M3Switch } from '../../components/M3Switch';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/ToastProvider';
import { useAppData } from '../../context/AppDataContext';
import { useAuth } from '../../context/AuthContext';
import { GESTAO_CARGO_OPTIONS, GESTOES_SEED } from '../../data/gestoes';
import {
  listBoardDirectors,
  revokePreviousGestaoDirectors,
  saveBoardDirector,
  updateBoardDirectorPermissions,
} from '../../lib/directorsService';
import { ADMIN_EMAIL, db, isFirebaseConfigured } from '../../lib/firebase';
import { sortGestaoTermsDesc } from '../../lib/gestoes';
import { logError, logInfo } from '../../lib/logger';
import { persistAdminSignatureDataUrl } from '../../lib/signatureImageUtils';
import { persistPublicImageDataUrl } from '../../lib/storageUpload';
import { digitsOnly, formatCpf, isValidCpf, isValidEmailStrict } from '../../lib/validators';
import type {
  BoardDirector,
  GestaoCargo,
  GestaoMember,
  GestaoMemberPrivateInfo,
  GestaoPrivateMeta,
  GestaoTerm,
  M3ShapeVariant,
} from '../../types/domain';

function buildInitialAvatarSvg(name: string): string {
  const initial = name.trim()[0]?.toUpperCase() || 'C';
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#0f3325"/><text x="100" y="114" text-anchor="middle" font-family="sans-serif" font-size="68" font-weight="800" fill="#edd16e">${initial}</text></svg>`,
  )}`;
}

function pickRandomShape(): M3ShapeVariant {
  return M3_SHAPE_ROTATION[Math.floor(Math.random() * M3_SHAPE_ROTATION.length)];
}

/**
 * Gestão unificada de diretorias estudantis e permissões (`/back/gestoes`):
 * criação de gestões (revogando automaticamente o acesso da gestão anterior), atualização em massa,
 * edição por integrante em popup (foto, e-mail, CPF, assinatura) e chaves M3 para `/back` e CAMBLU Mulher.
 */
export function AdminGestoesPage() {
  const { gestoes, gestaoPrivateMeta, saveGestao, saveGestaoPrivateMeta } = useAppData();
  const { isAdmin, isPrimaryAdmin } = useAuth();
  const { notify } = useToast();
  const seededOnceRef = useRef(false);

  const sortedGestoes = useMemo(() => sortGestaoTermsDesc(gestoes), [gestoes]);
  const [selectedGestaoId, setSelectedGestaoId] = useState('');

  const [newTermYear, setNewTermYear] = useState(2027);
  const [newTermChapa, setNewTermChapa] = useState('');
  const [creatingTerm, setCreatingTerm] = useState(false);

  // Estado unificado da diretoria e permissões
  const [primaryEmail, setPrimaryEmail] = useState(ADMIN_EMAIL);
  const [directors, setDirectors] = useState<BoardDirector[]>([]);
  const [loadingDirectors, setLoadingDirectors] = useState(true);
  const [busyEmail, setBusyEmail] = useState<string | null>(null);

  const loadDirectors = useCallback(async () => {
    setLoadingDirectors(true);
    try {
      const res = await listBoardDirectors();
      setPrimaryEmail(res.primaryAdminEmail);
      setDirectors(res.directors);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao carregar permissões da diretoria.', 'error');
    } finally {
      setLoadingDirectors(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadDirectors();
  }, [loadDirectors]);

  // Garante no Firestore a presença das gestões oficiais 2024 e 2026 mesmo após criação de novas chapas
  useEffect(() => {
    if (!isFirebaseConfigured || !db || !isAdmin || seededOnceRef.current) return;
    seededOnceRef.current = true;
    void (async () => {
      try {
        const snap = await getDocs(collection(db, 'gestoes'));
        const existingIds = new Set(snap.docs.map((d) => d.id));
        const missing = GESTOES_SEED.filter((seed) => !existingIds.has(seed.id));
        if (missing.length > 0) {
          logInfo('AdminGestoes', 'Backfill de gestões oficiais faltantes no Firestore', {
            missingIds: missing.map((m) => m.id),
          });
        }
        for (const term of missing) {
          await saveGestao(term);
        }
      } catch (err) {
        logError('AdminGestoes', 'AdminGestoesPage.useEffect -> backfill gestoes', err);
      }
    })();
  }, [isAdmin, saveGestao]);

  // Estado do diálogo de atualização em massa
  const [bulkDialogOpen, setBulkDialogOpen] = useState(false);

  // Estado do modal para adicionar ou editar integrante
  const [modalOpen, setModalOpen] = useState(false);
  const [savingMember, setSavingMember] = useState(false);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [memberName, setMemberName] = useState('');
  const [memberCargo, setMemberCargo] = useState<GestaoCargo>('Diretoria de Eventos');
  const [memberInsta, setMemberInsta] = useState('');
  const [memberShape, setMemberShape] = useState<M3ShapeVariant>(() => pickRandomShape());
  const [memberPhoto, setMemberPhoto] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberCpf, setMemberCpf] = useState('');
  const [memberSignature, setMemberSignature] = useState('');

  const activeGestao =
    (selectedGestaoId ? sortedGestoes.find((g) => g.id === selectedGestaoId) : undefined) || sortedGestoes[0];
  const latestGestao = sortedGestoes[0];
  const activePrivateMeta = activeGestao ? gestaoPrivateMeta[activeGestao.id] : undefined;
  const latestPrivateMeta = latestGestao ? gestaoPrivateMeta[latestGestao.id] : undefined;
  const autoProvisionedEmailsRef = useRef<Set<string>>(new Set());

  const directorsByEmail = useMemo(() => {
    const map = new Map<string, BoardDirector>();
    for (const d of directors) {
      map.set(d.email.trim().toLowerCase(), d);
    }
    return map;
  }, [directors]);

  const matchedTermEmails = useMemo(() => {
    const set = new Set<string>();
    if (!activeGestao) return set;
    for (const member of activeGestao.members) {
      const em = (activePrivateMeta?.membersMeta?.[member.id]?.email || '').trim().toLowerCase();
      if (em) set.add(em);
    }
    return set;
  }, [activeGestao, activePrivateMeta]);

  const upsertDirectorLocal = useCallback((saved: BoardDirector) => {
    setDirectors((prev) => {
      const exists = prev.some((d) => d.email === saved.email);
      const next = exists ? prev.map((d) => (d.email === saved.email ? saved : d)) : [...prev, saved];
      return next.sort((a, b) => a.email.localeCompare(b.email));
    });
  }, []);

  /**
   * Garante acesso padrão ao `/back` para integrantes da última gestão cadastrada
   * que possuam e-mail Google válido e ainda não tenham registro explícito (ativo ou revogado) em `boardDirectors`.
   */
  const ensureDefaultBackAccessForMembers = useCallback(
    async (
      gestaoId: string,
      entries: Array<{ email?: string; name: string; cargo?: string }>,
    ): Promise<number> => {
      if (!isPrimaryAdmin || !latestGestao || gestaoId !== latestGestao.id) return 0;
      const primaryLower = primaryEmail.trim().toLowerCase();
      let grantedCount = 0;

      for (const entry of entries) {
        const emailLower = (entry.email || '').trim().toLowerCase();
        if (
          !isValidEmailStrict(emailLower) ||
          emailLower === primaryLower ||
          directorsByEmail.has(emailLower) ||
          autoProvisionedEmailsRef.current.has(emailLower)
        ) {
          continue;
        }
        autoProvisionedEmailsRef.current.add(emailLower);
        try {
          const saved = await saveBoardDirector({
            email: emailLower,
            name: entry.name,
            cargo: entry.cargo || '',
            active: true,
            cambluMulherAccess: false,
          });
          upsertDirectorLocal(saved);
          grantedCount += 1;
        } catch (err) {
          autoProvisionedEmailsRef.current.delete(emailLower);
          logError('AdminGestoes', 'ensureDefaultBackAccessForMembers -> saveBoardDirector', err, { emailLower });
        }
      }
      return grantedCount;
    },
    [directorsByEmail, isPrimaryAdmin, latestGestao, primaryEmail, upsertDirectorLocal],
  );

  // Liga por padrão o acesso ao /back para integrantes já cadastrados na última gestão sem registro em boardDirectors
  useEffect(() => {
    if (loadingDirectors || !isPrimaryAdmin || !latestGestao) return;
    const membersMeta = latestPrivateMeta?.membersMeta || {};
    const candidates = latestGestao.members
      .map((m) => ({
        email: membersMeta[m.id]?.email || '',
        name: m.name,
        cargo: m.cargo,
      }))
      .filter((c) => Boolean(c.email));
    if (candidates.length === 0) return;
    void ensureDefaultBackAccessForMembers(latestGestao.id, candidates);
  }, [ensureDefaultBackAccessForMembers, isPrimaryAdmin, latestGestao, latestPrivateMeta, loadingDirectors]);

  const handleToggleDirectorField = async (
    director: BoardDirector,
    field: 'active' | 'cambluMulherAccess',
  ) => {
    setBusyEmail(director.email);
    try {
      const patch =
        field === 'cambluMulherAccess' && !director.active
          ? { active: true, cambluMulherAccess: true }
          : { [field]: !director[field] };
      const updated = await updateBoardDirectorPermissions(director.email, patch);
      upsertDirectorLocal(updated);
      if (field === 'active') {
        notify(
          updated.active
            ? `Acesso ao painel /back liberado para ${updated.name}.`
            : `Acesso ao painel /back revogado para ${updated.name}.`,
          'info',
        );
      } else {
        notify(
          updated.cambluMulherAccess
            ? `Acesso ao CAMBLU Mulher liberado para ${updated.name}.`
            : `Acesso ao CAMBLU Mulher revogado para ${updated.name}.`,
          'info',
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao atualizar permissões.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleToggleMemberAccessSwitch = async (
    member: GestaoMember,
    emailLower: string,
    field: 'active' | 'cambluMulherAccess',
  ) => {
    if (!isPrimaryAdmin) return;
    if (!isValidEmailStrict(emailLower)) {
      notify('Vincule um e-mail Google válido no cadastro do integrante antes de liberar acesso.', 'info');
      return;
    }
    if (emailLower === primaryEmail.toLowerCase()) {
      notify(`A conta ${primaryEmail} já possui acesso total permanente.`, 'info');
      return;
    }

    const existing = directorsByEmail.get(emailLower);
    if (existing) {
      await handleToggleDirectorField(existing, field);
      return;
    }

    setBusyEmail(emailLower);
    try {
      const saved = await saveBoardDirector({
        email: emailLower,
        name: member.name,
        cargo: member.cargo,
        active: true,
        cambluMulherAccess: field === 'cambluMulherAccess',
      });
      upsertDirectorLocal(saved);
      notify(
        saved.cambluMulherAccess
          ? `Acesso ao /back e CAMBLU Mulher liberado para ${member.name}!`
          : `Acesso ao /back liberado para ${member.name}!`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível liberar o acesso.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const openAddPopup = () => {
    setEditingMemberId(null);
    setMemberName('');
    setMemberCargo('Diretoria de Eventos');
    setMemberInsta('');
    setMemberShape(pickRandomShape());
    setMemberPhoto('');
    setMemberEmail('');
    setMemberCpf('');
    setMemberSignature('');
    setModalOpen(true);
  };

  const openEditPopup = (member: GestaoMember) => {
    const priv = activePrivateMeta?.membersMeta?.[member.id];
    setEditingMemberId(member.id);
    setMemberName(member.name);
    setMemberCargo(member.cargo);
    setMemberInsta(member.instagram || '');
    setMemberShape(member.shape);
    setMemberPhoto(member.photoUrl);
    setMemberEmail(priv?.email || '');
    setMemberCpf(priv?.cpf ? formatCpf(priv.cpf) : '');
    setMemberSignature(priv?.signatureUrl || '');
    setModalOpen(true);
  };

  const handleSaveMemberPopup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeGestao || !memberName.trim() || savingMember) return;

    const cleanEmail = memberEmail.trim().toLowerCase();
    if (cleanEmail && !isValidEmailStrict(cleanEmail)) {
      notify('Informe um endereço de e-mail válido para vincular certificados e permissões.', 'error');
      return;
    }

    const cleanCpf = digitsOnly(memberCpf);
    if (cleanCpf && !isValidCpf(cleanCpf)) {
      notify('O CPF informado é inválido. Verifique os 11 dígitos ou deixe em branco.', 'error');
      return;
    }

    const cleanInsta = memberInsta.trim();
    const resolvedMemberId = editingMemberId || `gm-${Date.now().toString(36)}`;
    const resolvedMember: GestaoMember = {
      id: resolvedMemberId,
      name: memberName.trim(),
      cargo: memberCargo,
      ...(cleanInsta ? { instagram: cleanInsta } : {}),
      photoUrl: memberPhoto || buildInitialAvatarSvg(memberName),
      shape: memberShape,
    };

    setSavingMember(true);
    try {
      const rawPhoto = memberPhoto || buildInitialAvatarSvg(memberName);
      const persistedPhoto = await persistPublicImageDataUrl(rawPhoto, 'gestoes', activeGestao.id);
      const nextMember = { ...resolvedMember, photoUrl: persistedPhoto };
      const finalMembers = editingMemberId
        ? activeGestao.members.map((m) => (m.id === editingMemberId ? nextMember : m))
        : [...activeGestao.members, nextMember];

      const prevMemberMeta = activePrivateMeta?.membersMeta?.[resolvedMemberId];
      const persistedSig = await persistAdminSignatureDataUrl(
        memberSignature,
        activeGestao.id,
        resolvedMemberId,
        prevMemberMeta?.signatureStoragePath,
      );

      const nowIso = new Date().toISOString();
      const nextMembersMeta: Record<string, GestaoMemberPrivateInfo> = {
        ...(activePrivateMeta?.membersMeta || {}),
      };

      if (cleanEmail || cleanCpf || persistedSig.signatureUrl) {
        nextMembersMeta[resolvedMemberId] = {
          memberId: resolvedMemberId,
          ...(cleanEmail ? { email: cleanEmail } : {}),
          ...(cleanCpf ? { cpf: cleanCpf } : {}),
          ...(persistedSig.signatureUrl ? { signatureUrl: persistedSig.signatureUrl } : {}),
          ...(persistedSig.signatureStoragePath
            ? { signatureStoragePath: persistedSig.signatureStoragePath }
            : {}),
          updatedAt: nowIso,
        };
      } else {
        delete nextMembersMeta[resolvedMemberId];
      }

      const nextPrivateDoc: GestaoPrivateMeta = {
        id: activeGestao.id,
        gestaoId: activeGestao.id,
        hoursPerMeeting: activePrivateMeta?.hoursPerMeeting ?? 2,
        countJustifiedHours: activePrivateMeta?.countJustifiedHours ?? false,
        minAttendancePercent: activePrivateMeta?.minAttendancePercent ?? 75,
        membersMeta: nextMembersMeta,
        ...(activePrivateMeta?.certificatesIssuedAt
          ? { certificatesIssuedAt: activePrivateMeta.certificatesIssuedAt }
          : {}),
        updatedAt: nowIso,
      };

      await Promise.all([
        saveGestao({ ...activeGestao, members: finalMembers }),
        saveGestaoPrivateMeta(nextPrivateDoc),
      ]);

      if (cleanEmail) {
        await ensureDefaultBackAccessForMembers(activeGestao.id, [
          { email: cleanEmail, name: nextMember.name, cargo: nextMember.cargo },
        ]);
      }

      setModalOpen(false);
      notify(
        editingMemberId
          ? 'Integrante, e-mail, CPF e assinatura atualizados na gestão!'
          : 'Integrante adicionado à gestão!',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível salvar o integrante no Firestore.', 'error');
    } finally {
      setSavingMember(false);
    }
  };

  const handleApplyBulkUpdate = async (rows: BulkGestaoApplyRow[]) => {
    if (!activeGestao) return;
    const nowIso = new Date().toISOString();
    const nextMembers = [...activeGestao.members];
    const nextMembersMeta: Record<string, GestaoMemberPrivateInfo> = {
      ...(activePrivateMeta?.membersMeta || {}),
    };

    let addedCount = 0;
    let updatedCount = 0;

    rows.forEach((row, idx) => {
      const cleanName = row.name.trim();
      const cleanEmail = row.email.trim().toLowerCase();
      const cleanCpf = digitsOnly(row.cpf).slice(0, 11);
      if (!cleanName) return;

      if (row.matchedMemberId) {
        const targetIdx = nextMembers.findIndex((m) => m.id === row.matchedMemberId);
        if (targetIdx !== -1) {
          const prev = nextMembers[targetIdx];
          nextMembers[targetIdx] = {
            ...prev,
            name: cleanName,
            cargo: row.cargo || prev.cargo,
          };
          const prevPriv = nextMembersMeta[prev.id];
          nextMembersMeta[prev.id] = {
            ...(prevPriv || {}),
            memberId: prev.id,
            ...(cleanEmail ? { email: cleanEmail } : prevPriv?.email ? { email: prevPriv.email } : {}),
            ...(cleanCpf ? { cpf: cleanCpf } : prevPriv?.cpf ? { cpf: prevPriv.cpf } : {}),
            updatedAt: nowIso,
          };
          updatedCount += 1;
          return;
        }
      }

      const newId = `gm-${Date.now().toString(36)}-${idx.toString(36)}`;
      nextMembers.push({
        id: newId,
        name: cleanName,
        cargo: row.cargo || 'Diretoria de Eventos',
        photoUrl: buildInitialAvatarSvg(cleanName),
        shape: pickRandomShape(),
      });
      if (cleanEmail || cleanCpf) {
        nextMembersMeta[newId] = {
          memberId: newId,
          ...(cleanEmail ? { email: cleanEmail } : {}),
          ...(cleanCpf ? { cpf: cleanCpf } : {}),
          updatedAt: nowIso,
        };
      }
      addedCount += 1;
    });

    const nextPrivateDoc: GestaoPrivateMeta = {
      id: activeGestao.id,
      gestaoId: activeGestao.id,
      hoursPerMeeting: activePrivateMeta?.hoursPerMeeting ?? 2,
      countJustifiedHours: activePrivateMeta?.countJustifiedHours ?? false,
      minAttendancePercent: activePrivateMeta?.minAttendancePercent ?? 75,
      membersMeta: nextMembersMeta,
      ...(activePrivateMeta?.certificatesIssuedAt
        ? { certificatesIssuedAt: activePrivateMeta.certificatesIssuedAt }
        : {}),
      updatedAt: nowIso,
    };

    await Promise.all([
      saveGestao({ ...activeGestao, members: nextMembers }),
      saveGestaoPrivateMeta(nextPrivateDoc),
    ]);

    const bulkCandidates = rows
      .filter((r) => r.name.trim())
      .map((r) => {
        const matched = r.matchedMemberId ? nextMembers.find((m) => m.id === r.matchedMemberId) : undefined;
        const privEmail = matched ? nextMembersMeta[matched.id]?.email : undefined;
        return {
          email: r.email.trim().toLowerCase() || privEmail || '',
          name: r.name.trim(),
          cargo: r.cargo || matched?.cargo || 'Diretoria de Eventos',
        };
      });
    const autoGranted = await ensureDefaultBackAccessForMembers(activeGestao.id, bulkCandidates);

    notify(
      autoGranted > 0
        ? `Atualização em massa concluída: ${addedCount} adicionado(s), ${updatedCount} atualizado(s) e ${autoGranted} acesso(s) padrão ao /back ativado(s)!`
        : `Atualização em massa concluída: ${addedCount} adicionado(s) e ${updatedCount} atualizado(s)!`,
    );
  };

  const handleRemoveMember = async (memberId: string) => {
    if (!activeGestao || savingMember) return;
    setSavingMember(true);
    try {
      const prevMemberMeta = activePrivateMeta?.membersMeta?.[memberId];
      if (prevMemberMeta?.signatureStoragePath) {
        await persistAdminSignatureDataUrl('', activeGestao.id, memberId, prevMemberMeta.signatureStoragePath);
      }

      const nextMembersMeta = { ...(activePrivateMeta?.membersMeta || {}) };
      delete nextMembersMeta[memberId];

      const tasks: Promise<void>[] = [
        saveGestao({
          ...activeGestao,
          members: activeGestao.members.filter((m) => m.id !== memberId),
        }),
      ];

      if (activePrivateMeta) {
        tasks.push(
          saveGestaoPrivateMeta({
            ...activePrivateMeta,
            membersMeta: nextMembersMeta,
            updatedAt: new Date().toISOString(),
          }),
        );
      }

      await Promise.all(tasks);
      setModalOpen(false);
      notify('Integrante removido da gestão.', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao remover integrante.', 'error');
    } finally {
      setSavingMember(false);
    }
  };

  const handleCreateTerm = async () => {
    if (!newTermChapa.trim() || creatingTerm) return;
    setCreatingTerm(true);
    const term: GestaoTerm = {
      id: `gestao-${newTermYear}-${Date.now().toString(36)}`,
      year: newTermYear,
      chapaName: newTermChapa.trim(),
      members: [],
      createdAt: new Date().toISOString(),
    };
    try {
      await saveGestao(term);
      setSelectedGestaoId(term.id);
      setNewTermChapa('');

      if (isPrimaryAdmin) {
        try {
          const revokeRes = await revokePreviousGestaoDirectors(term.id);
          if (revokeRes.revokedCount > 0) {
            const revokedSet = new Set(revokeRes.revokedEmails.map((e) => e.toLowerCase()));
            setDirectors((prev) =>
              prev.map((d) =>
                revokedSet.has(d.email.toLowerCase())
                  ? { ...d, active: false, cambluMulherAccess: false }
                  : d,
              ),
            );
            notify(
              `Gestão ${term.chapaName} (${newTermYear}) criada! Acesso de ${revokeRes.revokedCount} integrante(s) da gestão passada revogado automaticamente.`,
            );
          } else {
            notify(`Gestão ${term.chapaName} (${newTermYear}) criada!`);
          }
        } catch (revokeErr) {
          notify(
            `Gestão criada, mas não foi possível revogar automaticamente os acessos antigos: ${
              revokeErr instanceof Error ? revokeErr.message : 'erro inesperado'
            }`,
            'info',
          );
        }
      } else {
        notify(`Gestão ${term.chapaName} (${newTermYear}) criada!`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao criar gestão.', 'error');
    } finally {
      setCreatingTerm(false);
    }
  };

  return (
    <div className="m3-motion-panel" style={{ display: 'grid', gap: '1.5rem' }}>
      <header style={{ display: 'grid', gap: '0.35rem' }}>
        <h1>Gestões, Membros &amp; Permissões (/back)</h1>
        <p className="text-muted">
          Cadastre novas chapas (revogando automaticamente o acesso da gestão anterior), atualize integrantes em massa e controle individualmente o acesso ao <strong>/back</strong> e ao <strong>CAMBLU Mulher</strong>.
        </p>
      </header>

      <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
        <div style={{ display: 'grid', gap: '0.2rem' }}>
          <h2 style={{ margin: 0 }}>Adicionar Nova Gestão</h2>
          <p className="text-muted" style={{ margin: 0, fontSize: '0.84rem' }}>
            Ao cadastrar uma nova gestão, todos os acessos individuais da gestão passada ao <code>/back</code> e ao <strong>CAMBLU Mulher</strong> são revogados automaticamente.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'end' }}>
          <div className="m3-field">
            <label htmlFor="term-yr">Novo ano</label>
            <input
              id="term-yr"
              type="number"
              className="m3-input"
              style={{ inlineSize: '7rem' }}
              value={newTermYear}
              onChange={(e) => setNewTermYear(Number(e.target.value))}
            />
          </div>
          <div className="m3-field" style={{ flex: '1 1 14rem' }}>
            <label htmlFor="term-name">Nome da nova Chapa/Gestão</label>
            <input
              id="term-name"
              className="m3-input"
              placeholder="Ex.: Gestão Inovação"
              value={newTermChapa}
              onChange={(e) => setNewTermChapa(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="minutes-btn-blue-25d"
            disabled={creatingTerm || !newTermChapa.trim()}
            onClick={() => void handleCreateTerm()}
          >
            <Icon name="add_circle" size={18} />
            <span>{creatingTerm ? 'Criando gestão...' : 'Criar Gestão'}</span>
          </button>
        </div>
      </article>

      <article className="m3-card" style={{ display: 'grid', gap: '1.25rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
          <h2>Gestão Selecionada</h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem', alignItems: 'center' }}>
            <select
              className="m3-select"
              style={{ inlineSize: 'auto', minInlineSize: 'min(100%, 16rem)' }}
              value={activeGestao?.id || ''}
              onChange={(e) => setSelectedGestaoId(e.target.value)}
              aria-label="Selecionar gestão"
            >
              {sortedGestoes.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.year} — {g.chapaName} ({g.members.length} membros)
                </option>
              ))}
            </select>

            {activeGestao && (
              <button
                type="button"
                className="minutes-btn-blue-25d"
                style={{ minBlockSize: '40px', paddingInline: '1rem' }}
                onClick={() => setBulkDialogOpen(true)}
              >
                <Icon name="group_add" size={18} />
                <span>Atualizar em Massa</span>
              </button>
            )}
          </div>
        </div>

        {/* Grade de edição em massa: primeiro item = círculo pontilhado com + */}
        {activeGestao && (
          <div className="grid-cards">
            <button
              type="button"
              onClick={openAddPopup}
              className="m3-card m3-card--interactive"
              style={{
                borderStyle: 'dashed',
                borderWidth: '2px',
                borderColor: 'var(--camblu-action-blue)',
                background: 'var(--md-sys-color-surface-container-low)',
                display: 'grid',
                placeItems: 'center',
                gap: '0.6rem',
                padding: '1.5rem 1rem',
                cursor: 'pointer',
                textAlign: 'center',
              }}
            >
              <span
                style={{
                  inlineSize: '4.5rem',
                  blockSize: '4.5rem',
                  borderRadius: '9999px',
                  border: '2.5px dashed var(--camblu-action-blue)',
                  color: 'var(--camblu-action-blue)',
                  display: 'grid',
                  placeItems: 'center',
                  background: '#ffffff',
                }}
              >
                <Icon name="add" size={32} />
              </span>
              <strong style={{ color: 'var(--camblu-action-blue)' }}>Adicionar Integrante</strong>
            </button>

            {activeGestao.members.map((member) => {
              const priv = activePrivateMeta?.membersMeta?.[member.id];
              const cleanEmail = (priv?.email || '').trim().toLowerCase();
              const hasEmail = Boolean(cleanEmail);
              const hasCpf = Boolean(priv?.cpf);
              const hasSignature = Boolean(priv?.signatureUrl || priv?.signatureStoragePath);
              const director = cleanEmail ? directorsByEmail.get(cleanEmail) : undefined;
              const isBackActive = Boolean(director?.active);
              const isMulherActive = Boolean(director?.active && director?.cambluMulherAccess);
              const isBusy = Boolean(cleanEmail && busyEmail === cleanEmail);

              return (
                <div
                  key={member.id}
                  className="m3-card"
                  style={{
                    display: 'grid',
                    gap: '0.75rem',
                    padding: '1.05rem 0.95rem',
                    alignContent: 'space-between',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => openEditPopup(member)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      display: 'grid',
                      placeItems: 'center',
                      gap: '0.5rem',
                      cursor: 'pointer',
                      textAlign: 'center',
                    }}
                    title="Clique para editar dados, CPF, foto e assinatura"
                  >
                    <img
                      src={member.photoUrl}
                      alt={member.name}
                      style={{
                        inlineSize: '4.5rem',
                        blockSize: '4.5rem',
                        borderRadius: '9999px',
                        objectFit: 'cover',
                        border: '2px solid var(--md-sys-color-outline-variant)',
                      }}
                    />
                    <div style={{ display: 'grid', gap: '0.25rem' }}>
                      <strong style={{ fontSize: '0.96rem', color: 'var(--md-sys-color-on-surface)' }}>
                        {member.name}
                      </strong>
                      <span className="m3-badge" style={{ justifySelf: 'center' }}>{member.cargo}</span>
                      <div
                        style={{
                          display: 'inline-flex',
                          flexWrap: 'wrap',
                          justifyContent: 'center',
                          gap: '0.28rem',
                          marginBlockStart: '0.15rem',
                        }}
                      >
                        <span
                          className={`m3-badge ${hasEmail ? 'm3-badge--success' : ''}`}
                          title={hasEmail ? `E-mail: ${cleanEmail}` : 'Sem e-mail vinculado'}
                          style={{ fontSize: '0.68rem', padding: '0.15rem 0.45rem', opacity: hasEmail ? 1 : 0.65 }}
                        >
                          <Icon name="mail" size={12} />
                          <span>{hasEmail ? 'E-mail' : 'Sem e-mail'}</span>
                        </span>
                        <span
                          className={`m3-badge ${hasCpf ? 'm3-badge--success' : ''}`}
                          title={hasCpf ? `CPF: ${formatCpf(priv?.cpf || '')}` : 'CPF não cadastrado'}
                          style={{ fontSize: '0.68rem', padding: '0.15rem 0.45rem', opacity: hasCpf ? 1 : 0.65 }}
                        >
                          <Icon name="badge" size={12} />
                          <span>{hasCpf ? 'CPF' : 'Sem CPF'}</span>
                        </span>
                        <span
                          className={`m3-badge ${hasSignature ? 'm3-badge--blue' : ''}`}
                          title={hasSignature ? 'Assinatura cadastrada para atas' : 'Sem assinatura cadastrada'}
                          style={{ fontSize: '0.68rem', padding: '0.15rem 0.45rem', opacity: hasSignature ? 1 : 0.65 }}
                        >
                          <Icon name="draw" size={12} />
                          <span>{hasSignature ? 'Assinatura' : 'Sem ass.'}</span>
                        </span>
                      </div>
                    </div>
                  </button>

                  {/* Switches M3 para acesso ao /back e CAMBLU Mulher */}
                  <div
                    className="m3-card m3-card--tonal"
                    style={{
                      padding: '0.65rem 0.75rem',
                      display: 'grid',
                      gap: '0.5rem',
                      fontSize: '0.8rem',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                      <span style={{ fontWeight: 650, display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                        <Icon name="admin_panel_settings" size={15} />
                        <span>Acesso /back</span>
                      </span>
                      <M3Switch
                        checked={isBackActive}
                        disabled={!isPrimaryAdmin || !hasEmail || isBusy}
                        ariaLabel={`Liberar acesso ao /back para ${member.name}`}
                        onChange={() => void handleToggleMemberAccessSwitch(member, cleanEmail, 'active')}
                      />
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                      <span style={{ fontWeight: 650, display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                        <Icon name="shield_with_heart" size={15} />
                        <span>CAMBLU Mulher</span>
                      </span>
                      <M3Switch
                        checked={isMulherActive}
                        disabled={!isPrimaryAdmin || !hasEmail || isBusy}
                        tone="rose"
                        ariaLabel={`Liberar acesso ao CAMBLU Mulher para ${member.name}`}
                        onChange={() => void handleToggleMemberAccessSwitch(member, cleanEmail, 'cambluMulherAccess')}
                      />
                    </div>

                    {!hasEmail && (
                      <span className="text-muted" style={{ fontSize: '0.72rem', textAlign: 'center' }}>
                        Vincule um e-mail Google para liberar acessos
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </article>

      {/* Seção Unificada de Permissões da Diretoria, Contas Extras e Índice de CPF */}
      <GestaoPermissionsSection
        primaryEmail={primaryEmail}
        directors={directors}
        loadingDirectors={loadingDirectors}
        busyEmail={busyEmail}
        matchedTermEmails={matchedTermEmails}
        onRefresh={loadDirectors}
        onDirectorSaved={upsertDirectorLocal}
        onTogglePermission={handleToggleDirectorField}
        onDirectorRemoved={(removedEmail) =>
          setDirectors((prev) => prev.filter((d) => d.email !== removedEmail))
        }
      />

      {/* Popup Atualizar em Massa */}
      <GestaoBulkUpdateDialog
        open={bulkDialogOpen}
        onClose={() => setBulkDialogOpen(false)}
        activeGestao={activeGestao}
        activePrivateMeta={activePrivateMeta}
        onApplyBulk={handleApplyBulkUpdate}
      />

      {/* Popup Adicionar / Editar Membro */}
      <M3Dialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingMemberId ? `Editar ${memberName || 'Integrante'}` : `Adicionar na ${activeGestao?.chapaName || 'Gestão'}`}
        wide
      >
        <form onSubmit={handleSaveMemberPopup} style={{ display: 'grid', gap: '1rem' }}>
          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="gm-name">Nome do integrante</label>
              <input id="gm-name" className="m3-input" required value={memberName} onChange={(e) => setMemberName(e.target.value)} />
            </div>
            <div className="m3-field">
              <label htmlFor="gm-cargo">Cargo</label>
              <select
                id="gm-cargo"
                className="m3-select"
                value={memberCargo}
                onChange={(e) => setMemberCargo(e.target.value as GestaoCargo)}
              >
                {GESTAO_CARGO_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="m3-field">
              <label htmlFor="gm-insta">Instagram (opcional)</label>
              <input id="gm-insta" className="m3-input" placeholder="@usuario" value={memberInsta} onChange={(e) => setMemberInsta(e.target.value)} />
            </div>
            <div className="m3-field">
              <label htmlFor="gm-shape">Moldura M3 Expressive</label>
              <select
                id="gm-shape"
                className="m3-select"
                value={memberShape}
                onChange={(e) => setMemberShape(e.target.value as M3ShapeVariant)}
              >
                {M3_SHAPE_ROTATION.map((sh) => (
                  <option key={sh} value={sh}>
                    {sh}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="gm-email">E-mail Google vinculado (certificados e /back)</label>
              <input
                id="gm-email"
                type="email"
                className="m3-input"
                placeholder="Ex.: nome@gmail.com"
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
              />
            </div>

            <div className="m3-field">
              <label htmlFor="gm-cpf">CPF (opcional — uso interno / certificados)</label>
              <input
                id="gm-cpf"
                type="text"
                inputMode="numeric"
                className="m3-input"
                placeholder="000.000.000-00"
                value={memberCpf}
                onChange={(e) => setMemberCpf(formatCpf(e.target.value))}
              />
            </div>
          </div>

          <SignatureInputField
            key={`sig-${editingMemberId || (modalOpen ? 'add' : 'closed')}`}
            memberName={memberName}
            memberCargo={memberCargo}
            value={memberSignature}
            onChange={setMemberSignature}
          />

          <ImageCropper1x1 key={editingMemberId || (modalOpen ? 'add' : 'closed')} onCropped={setMemberPhoto} />
          {memberPhoto && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <img
                src={memberPhoto}
                alt="Prévia da foto"
                style={{ inlineSize: '3.25rem', blockSize: '3.25rem', borderRadius: '9999px', objectFit: 'cover' }}
              />
              <span className="m3-badge m3-badge--success">
                <Icon name="check_circle" size={16} />
                Foto 1:1 selecionada
              </span>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
            {editingMemberId ? (
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                style={{ color: 'var(--md-sys-color-error)', borderColor: 'var(--md-sys-color-error)' }}
                onClick={() => handleRemoveMember(editingMemberId)}
              >
                <Icon name="delete" size={18} />
                <span>Remover Membro</span>
              </button>
            ) : (
              <span />
            )}

            <div style={{ display: 'flex', gap: '0.55rem' }}>
              <button type="button" className="m3-btn m3-btn--outlined" onClick={() => setModalOpen(false)} disabled={savingMember}>
                Cancelar
              </button>
              <button type="submit" className="m3-btn m3-btn--filled" disabled={savingMember}>
                <Icon name="save" size={18} />
                <span>{savingMember ? 'Salvando...' : editingMemberId ? 'Salvar Alterações' : 'Adicionar Integrante'}</span>
              </button>
            </div>
          </div>
        </form>
      </M3Dialog>
    </div>
  );
}
