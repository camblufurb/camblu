import { useState } from 'react';
import { Icon } from '../../Icon';
import { M3Dialog } from '../../M3Dialog';
import { M3Switch } from '../../M3Switch';
import { useToast } from '../../ToastProvider';
import { useAuth } from '../../../context/AuthContext';
import {
  backfillCpfIndexAdmin,
  removeBoardDirector,
  saveBoardDirector,
} from '../../../lib/directorsService';
import { isFirebaseConfigured } from '../../../lib/firebase';
import { isValidEmailStrict } from '../../../lib/validators';
import type { BoardDirector } from '../../../types/domain';

interface GestaoPermissionsSectionProps {
  primaryEmail: string;
  directors: BoardDirector[];
  loadingDirectors: boolean;
  busyEmail: string | null;
  matchedTermEmails: Set<string>;
  onRefresh: () => Promise<void>;
  onDirectorSaved: (saved: BoardDirector) => void;
  onTogglePermission: (director: BoardDirector, field: 'active' | 'cambluMulherAccess') => Promise<void>;
  onDirectorRemoved: (email: string) => void;
}

export function GestaoPermissionsSection({
  primaryEmail,
  directors,
  loadingDirectors,
  busyEmail,
  matchedTermEmails,
  onRefresh,
  onDirectorSaved,
  onTogglePermission,
  onDirectorRemoved,
}: GestaoPermissionsSectionProps) {
  const { profile, isPrimaryAdmin, canAccessCambluMulher } = useAuth();
  const { notify } = useToast();

  const [emailInput, setEmailInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [cargoInput, setCargoInput] = useState('');
  const [mulherInput, setMulherInput] = useState(false);
  const [savingNew, setSavingNew] = useState(false);

  const [confirmRemove, setConfirmRemove] = useState<BoardDirector | null>(null);
  const [removing, setRemoving] = useState(false);

  const [backfillingCpf, setBackfillingCpf] = useState(false);
  const [cpfBackfillCount, setCpfBackfillCount] = useState<number | null>(null);

  const extraDirectors = directors.filter(
    (d) => !matchedTermEmails.has(d.email.trim().toLowerCase()),
  );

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
      onDirectorSaved(saved);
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

  const handleConfirmRemove = async () => {
    if (!confirmRemove) return;
    setRemoving(true);
    try {
      await removeBoardDirector(confirmRemove.email);
      onDirectorRemoved(confirmRemove.email);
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
    <div style={{ display: 'grid', gap: '1.25rem' }}>
      {/* Sessão Atual + Resumo de Permissões */}
      <article
        className="m3-card m3-card--tonal"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.85rem',
        }}
      >
        <div style={{ display: 'grid', gap: '0.25rem' }}>
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
            <Icon name="verified_user" size={19} />
            <span>Sessão atual: {profile?.email}</span>
          </strong>
          <span className="text-muted" style={{ fontSize: '0.86rem' }}>
            {isPrimaryAdmin
              ? 'Conta institucional principal com autonomia total para liberar o /back, o CAMBLU Mulher e gerenciar gestões.'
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
            Por segurança, apenas a conta institucional principal (<strong>{primaryEmail}</strong>) pode alterar switches
            de acesso ao <strong>/back</strong> e ao canal <strong>CAMBLU Mulher</strong>.
          </p>
        </article>
      )}

      {/* Conta Institucional Principal + Acessos Avulsos/Históricos */}
      <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.65rem' }}>
          <div>
            <h2 style={{ margin: 0 }}>Permissões de Acesso &amp; Conta Principal</h2>
            <p className="text-muted" style={{ margin: '0.2rem 0 0', fontSize: '0.85rem' }}>
              Cada membro da gestão selecionada possui switches individuais nos cards acima. Contas extras ou de gestões anteriores aparecem abaixo.
            </p>
          </div>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            style={{ minBlockSize: '36px' }}
            disabled={loadingDirectors}
            onClick={() => void onRefresh()}
          >
            <Icon name="refresh" size={17} />
            <span>{loadingDirectors ? 'Atualizando...' : 'Atualizar Permissões'}</span>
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

        {/* Formulário avulso para conta extra (opcional) */}
        {isPrimaryAdmin && (
          <form onSubmit={handleAddDirector} className="m3-card m3-card--tonal" style={{ display: 'grid', gap: '0.9rem', padding: '1rem 1.1rem' }}>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.94rem' }}>
              <Icon name="person_add" size={18} />
              <span>Liberar acesso avulso por e-mail Google</span>
            </strong>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(12rem, 1fr))', gap: '0.65rem', alignItems: 'end' }}>
              <div className="m3-field" style={{ margin: 0 }}>
                <label htmlFor="dir-email">E-mail Google *</label>
                <input
                  id="dir-email"
                  type="email"
                  className="m3-input"
                  required
                  placeholder="ex.: diretora@gmail.com"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                />
              </div>
              <div className="m3-field" style={{ margin: 0 }}>
                <label htmlFor="dir-name">Nome completo *</label>
                <input
                  id="dir-name"
                  type="text"
                  className="m3-input"
                  required
                  minLength={2}
                  maxLength={140}
                  placeholder="Nome completo"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                />
              </div>
              <div className="m3-field" style={{ margin: 0 }}>
                <label htmlFor="dir-cargo">Cargo (opcional)</label>
                <input
                  id="dir-cargo"
                  type="text"
                  className="m3-input"
                  maxLength={100}
                  placeholder="Ex.: Tesouraria"
                  value={cargoInput}
                  onChange={(e) => setCargoInput(e.target.value)}
                />
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6rem' }}>
                <M3Switch
                  id="dir-mulher-switch"
                  checked={mulherInput}
                  tone="rose"
                  ariaLabel="Conceder acesso ao canal CAMBLU Mulher"
                  onChange={setMulherInput}
                />
                <label htmlFor="dir-mulher-switch" style={{ fontSize: '0.88rem', fontWeight: 620, cursor: 'pointer' }}>
                  Liberar canal sigiloso <strong>CAMBLU Mulher</strong>
                </label>
              </div>

              <button type="submit" className="minutes-btn-blue-25d" style={{ minBlockSize: '40px' }} disabled={savingNew}>
                <Icon name="save" size={18} />
                <span>{savingNew ? 'Salvando...' : 'Liberar Acesso'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Contas fora da gestão selecionada (ex: acessos avulsos ou gestões anteriores revogadas) */}
        {extraDirectors.length > 0 && (
          <div style={{ display: 'grid', gap: '0.65rem' }}>
            <h3 style={{ margin: 0, fontSize: '0.96rem' }}>
              Outras Contas Cadastradas ({extraDirectors.length})
            </h3>
            {extraDirectors.map((dir) => {
              const isBusy = busyEmail === dir.email;
              return (
                <div key={dir.email} className="m3-card m3-card--tonal admin-director-row">
                  <div style={{ display: 'grid', gap: '0.2rem' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center' }}>
                      <strong>{dir.name}</strong>
                      {dir.cargo && <span className="m3-chip">{dir.cargo}</span>}
                      <span className={`m3-badge ${dir.active ? 'm3-badge--success' : 'm3-badge--error'}`}>
                        {dir.active ? 'Ativo no /back' : 'Revogado / Pausado'}
                      </span>
                      <span
                        className={`m3-badge ${
                          dir.active && dir.cambluMulherAccess ? 'eproc-badge--mulher' : 'm3-badge--gold'
                        }`}
                      >
                        {dir.active && dir.cambluMulherAccess ? 'CAMBLU Mulher: Liberado' : 'Sem Mulher'}
                      </span>
                    </div>
                    <span className="text-muted" style={{ fontSize: '0.84rem' }}>
                      {dir.email}
                    </span>
                  </div>

                  {isPrimaryAdmin && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.85rem', alignItems: 'center' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.82rem', fontWeight: 600 }}>
                        <span>/back</span>
                        <M3Switch
                          checked={dir.active}
                          disabled={isBusy}
                          ariaLabel={`Acesso ao /back para ${dir.name}`}
                          onChange={() => void onTogglePermission(dir, 'active')}
                        />
                      </label>

                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.82rem', fontWeight: 600 }}>
                        <span>CAMBLU Mulher</span>
                        <M3Switch
                          checked={dir.active && dir.cambluMulherAccess}
                          disabled={isBusy}
                          tone="rose"
                          ariaLabel={`Acesso ao CAMBLU Mulher para ${dir.name}`}
                          onChange={() => void onTogglePermission(dir, 'cambluMulherAccess')}
                        />
                      </label>

                      <button
                        type="button"
                        className="m3-icon-btn"
                        title="Remover conta da lista de diretoria"
                        aria-label={`Remover ${dir.name}`}
                        style={{
                          minInlineSize: '36px',
                          minBlockSize: '36px',
                          color: 'var(--md-sys-color-error)',
                        }}
                        disabled={isBusy}
                        onClick={() => setConfirmRemove(dir)}
                      >
                        <Icon name="delete" size={18} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </article>

      {/* Manutenção de integridade CPF */}
      {isPrimaryAdmin && isFirebaseConfigured && (
        <article
          className="m3-card"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.9rem' }}
        >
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
              Deseja revogar e excluir <strong>{confirmRemove.name}</strong> ({confirmRemove.email}) da lista de acessos
              ao painel administrativo e ao CAMBLU Mulher?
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
