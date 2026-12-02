import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { M3Dialog } from '../../components/M3Dialog';
import { useToast } from '../../components/ToastProvider';
import { useAuth } from '../../context/AuthContext';
import {
  backfillCpfIndexAdmin,
  listBoardDirectors,
  removeBoardDirector,
  saveBoardDirector,
  updateBoardDirectorPermissions,
} from '../../lib/directorsService';
import { ADMIN_EMAIL, isFirebaseConfigured } from '../../lib/firebase';
import { isValidEmailStrict } from '../../lib/validators';
import type { BoardDirector } from '../../types/domain';

export function AdminDirectorsPage() {
  const { profile, isPrimaryAdmin, canAccessCambluMulher } = useAuth();
  const { notify } = useToast();

  const [primaryEmail, setPrimaryEmail] = useState(ADMIN_EMAIL);
  const [directors, setDirectors] = useState<BoardDirector[]>([]);
  const [loading, setLoading] = useState(true);

  const [emailInput, setEmailInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [cargoInput, setCargoInput] = useState('');
  const [mulherInput, setMulherInput] = useState(false);
  const [savingNew, setSavingNew] = useState(false);

  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<BoardDirector | null>(null);
  const [removing, setRemoving] = useState(false);

  const [backfillingCpf, setBackfillingCpf] = useState(false);
  const [cpfBackfillCount, setCpfBackfillCount] = useState<number | null>(null);

  const loadDirectors = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listBoardDirectors();
      setPrimaryEmail(res.primaryAdminEmail);
      setDirectors(res.directors);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao carregar lista da diretoria.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadDirectors();
  }, [loadDirectors]);

  const handleAddDirector = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = emailInput.trim().toLowerCase();
    const cleanName = nameInput.trim();

    if (!isValidEmailStrict(cleanEmail)) {
      notify('Informe um e-mail Google válido para o diretor ou diretora.', 'error');
      return;
    }
    if (cleanEmail === primaryEmail.toLowerCase()) {
      notify(`A conta ${primaryEmail} já possui acesso total permanente.`, 'info');
      return;
    }
    if (cleanName.length < 2) {
      notify('Informe o nome completo (mínimo 2 caracteres).', 'error');
      return;
    }

    setSavingNew(true);
    try {
      const saved = await saveBoardDirector({
        email: cleanEmail,
        name: cleanName,
        cargo: cargoInput.trim(),
        active: true,
        cambluMulherAccess: mulherInput,
      });
      setDirectors((prev) => {
        const exists = prev.some((d) => d.email === saved.email);
        const next = exists ? prev.map((d) => (d.email === saved.email ? saved : d)) : [...prev, saved];
        return next.sort((a, b) => a.email.localeCompare(b.email));
      });
      setEmailInput('');
      setNameInput('');
      setCargoInput('');
      setMulherInput(false);
      notify(
        saved.cambluMulherAccess
          ? `${saved.name} adicionado(a) à diretoria com acesso ao CAMBLU Mulher!`
          : `${saved.name} adicionado(a) à diretoria (/back).`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível salvar o diretor.', 'error');
    } finally {
      setSavingNew(false);
    }
  };

  const handleTogglePermission = async (
    director: BoardDirector,
    field: 'active' | 'cambluMulherAccess',
  ) => {
    setBusyEmail(director.email);
    try {
      const updated = await updateBoardDirectorPermissions(director.email, {
        [field]: !director[field],
      });
      setDirectors((prev) => prev.map((d) => (d.email === updated.email ? updated : d)));
      if (field === 'active') {
        notify(
          updated.active
            ? `Acesso ao painel /back reativado para ${updated.name}.`
            : `Acesso ao painel /back pausado para ${updated.name}.`,
          'info',
        );
      } else {
        notify(
          updated.cambluMulherAccess
            ? `Acesso ao CAMBLU Mulher concedido para ${updated.name}.`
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

  const handleConfirmRemove = async () => {
    if (!confirmRemove) return;
    setRemoving(true);
    try {
      await removeBoardDirector(confirmRemove.email);
      setDirectors((prev) => prev.filter((d) => d.email !== confirmRemove.email));
      notify(`Acesso de ${confirmRemove.name} removido da diretoria.`);
      setConfirmRemove(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao remover diretor.', 'error');
    } finally {
      setRemoving(false);
    }
  };

  const handleBackfillCpf = async () => {
    setBackfillingCpf(true);
    try {
      const res = await backfillCpfIndexAdmin();
      setCpfBackfillCount(res.indexedCount);
      notify(`Índice global de CPFs sincronizado (${res.indexedCount} cadastros indexados).`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao sincronizar índice de CPFs.', 'error');
    } finally {
      setBackfillingCpf(false);
    }
  };

  return (
    <div className="m3-motion-panel" style={{ display: 'grid', gap: '1.5rem' }}>
      <header style={{ display: 'grid', gap: '0.35rem' }}>
        <h1 style={{ margin: 0 }}>Diretoria & Permissões (/back)</h1>
        <p className="text-muted" style={{ margin: 0 }}>
          Gerencie quais contas Google da diretoria têm acesso ao painel administrativo e defina individualmente quem
          pode abrir os relatos sigilosos do <strong>CAMBLU Mulher</strong>.
        </p>
      </header>

      {/* Suas permissões atuais */}
      <article className="m3-card m3-card--tonal" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.85rem' }}>
        <div style={{ display: 'grid', gap: '0.25rem' }}>
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
            <Icon name="verified_user" size={19} />
            <span>Sessão atual: {profile?.email}</span>
          </strong>
          <span className="text-muted" style={{ fontSize: '0.86rem' }}>
            {isPrimaryAdmin
              ? 'Conta institucional principal com autonomia total para gerenciar diretores e permissões.'
              : 'Conta da diretoria autorizada.'}
          </span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
          <span className="m3-badge m3-badge--blue">Painel /back: Liberado</span>
          <span className={`m3-badge ${canAccessCambluMulher ? 'eproc-badge--mulher' : 'm3-badge--gold'}`}>
            CAMBLU Mulher: {canAccessCambluMulher ? 'Autorizado (+ PIN)' : 'Restrito'}
          </span>
        </div>
      </article>

      {!isPrimaryAdmin && (
        <article className="m3-card" style={{ borderColor: 'var(--md-sys-color-outline)', display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Icon name="info" size={22} className="m3-badge--blue" />
          <p className="text-muted" style={{ margin: 0, fontSize: '0.9rem' }}>
            Por segurança, apenas a conta institucional principal (<strong>{primaryEmail}</strong>) pode adicionar,
            remover ou conceder acesso ao canal <strong>CAMBLU Mulher</strong>. Você pode visualizar abaixo quem integra a diretoria ativa.
          </p>
        </article>
      )}

      {/* Formulário para adicionar diretora/diretor */}
      {isPrimaryAdmin && (
        <form onSubmit={handleAddDirector} className="m3-card" style={{ display: 'grid', gap: '1.1rem' }}>
          <div style={{ display: 'grid', gap: '0.2rem' }}>
            <h2 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
              <Icon name="person_add" size={22} />
              <span>Adicionar ou Atualizar Diretor(a)</span>
            </h2>
            <p className="text-muted" style={{ margin: 0, fontSize: '0.86rem' }}>
              O acesso passa a valer automaticamente no próximo login com Google (sem necessidade de senha extra para o painel).
            </p>
          </div>

          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="dir-email">E-mail Google / FURB *</label>
              <input
                id="dir-email"
                type="email"
                className="m3-input"
                required
                placeholder="ex.: diretora@furb.br"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
              />
            </div>

            <div className="m3-field">
              <label htmlFor="dir-name">Nome completo *</label>
              <input
                id="dir-name"
                type="text"
                className="m3-input"
                required
                minLength={2}
                maxLength={140}
                placeholder="Nome do(a) membro da diretoria"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
              />
            </div>
          </div>

          <div className="grid-two" style={{ alignItems: 'end' }}>
            <div className="m3-field" style={{ margin: 0 }}>
              <label htmlFor="dir-cargo">Cargo / Pasta (opcional)</label>
              <input
                id="dir-cargo"
                type="text"
                className="m3-input"
                maxLength={100}
                placeholder="Ex.: Diretoria de Assuntos Acadêmicos"
                value={cargoInput}
                onChange={(e) => setCargoInput(e.target.value)}
              />
            </div>

            <label
              htmlFor="dir-mulher-access"
              className="m3-card m3-card--tonal"
              style={{
                padding: '0.75rem 0.95rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.6rem',
                cursor: 'pointer',
              }}
            >
              <input
                id="dir-mulher-access"
                type="checkbox"
                checked={mulherInput}
                onChange={(e) => setMulherInput(e.target.checked)}
                style={{ accentColor: '#3b82f7', inlineSize: '1.1rem', blockSize: '1.1rem' }}
              />
              <span style={{ fontSize: '0.9rem', fontWeight: 620 }}>
                Conceder acesso ao canal sigiloso <strong>CAMBLU Mulher</strong>
              </span>
            </label>
          </div>

          <div>
            <button type="submit" className="m3-btn m3-btn--blue btn-primary-25d" disabled={savingNew}>
              <Icon name="save" size={18} />
              <span>{savingNew ? 'Salvando permissões...' : 'Salvar Diretor(a)'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Lista de Diretores Cadastrados */}
      <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.65rem' }}>
          <h2 style={{ margin: 0 }}>Integrantes com Acesso ao /back ({directors.length + 1})</h2>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            style={{ minBlockSize: '36px' }}
            disabled={loading}
            onClick={() => void loadDirectors()}
          >
            <Icon name="refresh" size={17} />
            <span>{loading ? 'Atualizando...' : 'Atualizar'}</span>
          </button>
        </div>

        {/* Conta Institucional Principal */}
        <div
          className="m3-card m3-card--forest"
          style={{
            padding: '0.95rem 1.1rem',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
          }}
        >
          <div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBlockEnd: '0.25rem' }}>
              <span className="m3-badge m3-badge--gold">Admin Principal</span>
              <span className="m3-badge" style={{ background: 'rgb(255 255 255 / 0.16)', color: '#fff' }}>
                Acesso Integral Permanente
              </span>
            </div>
            <strong style={{ display: 'block', color: '#fff' }}>Conta Oficial CAMBLU</strong>
            <span style={{ fontSize: '0.84rem', color: '#dceddf' }}>{primaryEmail}</span>
          </div>
          <span className="m3-badge" style={{ background: 'rgb(255 255 255 / 0.16)', color: '#fff' }}>
            Gerencia Diretoria + CAMBLU Mulher
          </span>
        </div>

        {loading && directors.length === 0 ? (
          <p className="text-muted">Carregando lista de diretores...</p>
        ) : directors.length === 0 ? (
          <div className="m3-card m3-card--tonal" style={{ textAlign: 'center', padding: '1.5rem' }}>
            <Icon name="groups" size={34} className="text-muted" />
            <p className="text-muted" style={{ margin: '0.45rem 0 0' }}>
              Nenhum diretor individual adicionado ainda. Adicione acima os e-mails das diretoras e diretores autorizados.
            </p>
          </div>
        ) : (
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {directors.map((dir) => {
              const isBusy = busyEmail === dir.email;
              return (
                <div
                  key={dir.email}
                  className="m3-card m3-card--tonal admin-director-row"
                >
                  <div style={{ display: 'grid', gap: '0.2rem' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center' }}>
                      <strong>{dir.name}</strong>
                      {dir.cargo && <span className="m3-chip">{dir.cargo}</span>}
                      <span className={`m3-badge ${dir.active ? 'm3-badge--success' : 'm3-badge--error'}`}>
                        {dir.active ? 'Ativo no /back' : 'Pausado'}
                      </span>
                      <span
                        className={`m3-badge ${
                          dir.active && dir.cambluMulherAccess ? 'eproc-badge--mulher' : 'm3-badge--gold'
                        }`}
                      >
                        {dir.active && dir.cambluMulherAccess ? 'CAMBLU Mulher: Permitido' : 'Sem acesso Mulher'}
                      </span>
                    </div>
                    <span className="text-muted" style={{ fontSize: '0.84rem' }}>
                      {dir.email}
                    </span>
                  </div>

                  {isPrimaryAdmin && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                      <button
                        type="button"
                        className={`m3-btn ${dir.cambluMulherAccess ? 'm3-btn--tonal' : 'm3-btn--outlined'}`}
                        style={{ minBlockSize: '36px', paddingInline: '0.8rem', fontSize: '0.82rem' }}
                        disabled={isBusy}
                        aria-pressed={dir.cambluMulherAccess}
                        onClick={() => void handleTogglePermission(dir, 'cambluMulherAccess')}
                      >
                        <Icon name={dir.cambluMulherAccess ? 'shield_with_heart' : 'lock'} size={16} />
                        <span>{dir.cambluMulherAccess ? 'Revogar Mulher' : 'Liberar Mulher'}</span>
                      </button>

                      <button
                        type="button"
                        className="m3-btn m3-btn--outlined"
                        style={{ minBlockSize: '36px', paddingInline: '0.8rem', fontSize: '0.82rem' }}
                        disabled={isBusy}
                        onClick={() => void handleTogglePermission(dir, 'active')}
                      >
                        <Icon name={dir.active ? 'pause_circle' : 'play_circle'} size={16} />
                        <span>{dir.active ? 'Pausar /back' : 'Reativar'}</span>
                      </button>

                      <button
                        type="button"
                        className="m3-btn m3-btn--outlined"
                        style={{
                          minBlockSize: '36px',
                          paddingInline: '0.75rem',
                          fontSize: '0.82rem',
                          color: 'var(--md-sys-color-error)',
                          borderColor: 'color-mix(in srgb, var(--md-sys-color-error) 40%, transparent)',
                        }}
                        disabled={isBusy}
                        onClick={() => setConfirmRemove(dir)}
                      >
                        <Icon name="delete" size={16} />
                        <span>Remover</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </article>

      {/* Manutenção de integridade CPF (apenas Admin Principal em produção) */}
      {isPrimaryAdmin && isFirebaseConfigured && (
        <article className="m3-card" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.9rem' }}>
          <div style={{ display: 'grid', gap: '0.2rem', maxInlineSize: '42rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem', display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
              <Icon name="fingerprint" size={20} />
              <span>Índice de Unicidade de CPF (`cpfIndex`)</span>
            </h2>
            <p className="text-muted" style={{ margin: 0, fontSize: '0.85rem' }}>
              Novos salvamentos em <code>/perfil</code> já reservam o CPF atomicamente no servidor. Clique ao lado uma
              vez para indexar também os perfis antigos já salvos no banco.
              {cpfBackfillCount !== null ? ` (${cpfBackfillCount} CPFs sincronizados)` : ''}
            </p>
          </div>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            disabled={backfillingCpf}
            onClick={() => void handleBackfillCpf()}
          >
            <Icon name="sync" size={18} />
            <span>{backfillingCpf ? 'Sincronizando...' : 'Sincronizar CPFs'}</span>
          </button>
        </article>
      )}

      <M3Dialog
        open={Boolean(confirmRemove)}
        onClose={() => !removing && setConfirmRemove(null)}
        title="Remover acesso da diretoria"
      >
        {confirmRemove && (
          <div style={{ display: 'grid', gap: '1rem' }}>
            <p style={{ margin: 0, lineHeight: 1.55 }}>
              Deseja revogar imediatamente o acesso de <strong>{confirmRemove.name}</strong> ({confirmRemove.email}) ao
              painel administrativo e ao CAMBLU Mulher?
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                disabled={removing}
                onClick={() => setConfirmRemove(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="m3-btn m3-btn--filled"
                style={{ backgroundColor: 'var(--md-sys-color-error)', color: 'var(--md-sys-color-on-error, #fff)' }}
                disabled={removing}
                onClick={() => void handleConfirmRemove()}
              >
                <Icon name="delete" size={18} />
                <span>{removing ? 'Removendo...' : 'Confirmar remoção'}</span>
              </button>
            </div>
          </div>
        )}
      </M3Dialog>
    </div>
  );
}
