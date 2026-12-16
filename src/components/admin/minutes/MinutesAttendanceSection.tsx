import { Link } from 'react-router-dom';
import { Icon } from '../../Icon';
import { getMemberInitials } from '../../../lib/gestoes';
import type {
  GestaoPrivateMeta,
  MeetingAttendanceEntry,
  MeetingAttendanceStatus,
} from '../../../types/domain';

interface MinutesAttendanceSectionProps {
  gestaoName: string;
  gestaoYear: number;
  attendance: MeetingAttendanceEntry[];
  privateMeta?: GestaoPrivateMeta;
  onChangeStatus: (memberId: string, status: MeetingAttendanceStatus) => void;
  onChangeJustification: (memberId: string, justification: string) => void;
  onMarkAllPresent: () => void;
  onSyncRosterFromGestao: () => void;
}

export function MinutesAttendanceSection({
  gestaoName,
  gestaoYear,
  attendance,
  privateMeta,
  onChangeStatus,
  onChangeJustification,
  onMarkAllPresent,
  onSyncRosterFromGestao,
}: MinutesAttendanceSectionProps) {
  const presentCount = attendance.filter((a) => a.status === 'presente').length;
  const abonadaCount = attendance.filter((a) => a.status === 'abonada').length;
  const justifiedCount = attendance.filter((a) => a.status === 'justificado').length;
  const absentCount = attendance.filter((a) => a.status === 'ausente').length;

  const presentMissingSignatures = attendance.filter((a) => {
    if (a.status !== 'presente') return false;
    const priv = privateMeta?.membersMeta?.[a.memberId];
    return !priv?.signatureUrl && !priv?.signatureStoragePath;
  });

  return (
    <article className="m3-card" style={{ display: 'grid', gap: '1.1rem' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
        }}
      >
        <div style={{ display: 'grid', gap: '0.2rem' }}>
          <h2 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <Icon name="how_to_reg" size={22} />
            <span>Lista de Presença — {gestaoName} ({gestaoYear})</span>
          </h2>
          <p className="text-muted" style={{ margin: 0, fontSize: '0.85rem' }}>
            Importada do cadastro da gestão mais recente. Apenas membros marcados como <strong>Presente</strong> assinam o PDF da ata; <strong>Abonada</strong> contabiliza horas no certificado sem assinatura na ata.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            style={{ minBlockSize: '38px', paddingInline: '0.9rem', fontSize: '0.84rem' }}
            onClick={onSyncRosterFromGestao}
            title="Atualizar lista com eventuais novos integrantes cadastrados em /back/gestoes"
          >
            <Icon name="sync" size={17} />
            <span>Sincronizar Gestão</span>
          </button>
          <button
            type="button"
            className="minutes-btn-blue-25d"
            style={{ minBlockSize: '38px', paddingInline: '0.95rem', fontSize: '0.84rem' }}
            onClick={onMarkAllPresent}
          >
            <Icon name="done_all" size={17} />
            <span>Todos Presentes</span>
          </button>
        </div>
      </div>

      {/* Contadores rápidos da chamada */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
        <span className="m3-badge m3-badge--success">
          <Icon name="check_circle" size={15} />
          Presentes: {presentCount}
        </span>
        <span className="m3-badge m3-badge--gold">
          <Icon name="verified" size={15} />
          Abonadas: {abonadaCount}
        </span>
        <span className="m3-badge m3-badge--blue">
          <Icon name="event_busy" size={15} />
          Justificados: {justifiedCount}
        </span>
        <span className="m3-badge m3-badge--error">
          <Icon name="cancel" size={15} />
          Ausentes: {absentCount}
        </span>
        <span className="m3-badge">Total na gestão: {attendance.length}</span>
      </div>

      {presentMissingSignatures.length > 0 && (
        <div
          className="m3-card m3-card--tonal"
          style={{
            padding: '0.75rem 1rem',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.65rem',
            fontSize: '0.84rem',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <Icon name="draw" size={18} />
            <span>
              <strong>{presentMissingSignatures.length}</strong> integrante(s) presente(s) ainda não possuem imagem de assinatura cadastrada (o PDF incluirá a linha nominal para assinatura).
            </span>
          </span>
          <Link to="/back/gestoes" className="m3-btn m3-btn--outlined" style={{ minBlockSize: '34px', paddingInline: '0.85rem', fontSize: '0.8rem' }}>
            <Icon name="open_in_new" size={15} />
            <span>Cadastrar em Gestões</span>
          </Link>
        </div>
      )}

      {attendance.length === 0 ? (
        <p className="text-muted" style={{ margin: 0 }}>
          Nenhum membro encontrado na gestão selecionada. Cadastre integrantes em{' '}
          <Link to="/back/gestoes">/back/gestoes</Link> e clique em &ldquo;Sincronizar Gestão&rdquo;.
        </p>
      ) : (
        <div style={{ display: 'grid', gap: '0.55rem' }}>
          {attendance.map((member) => {
            const priv = privateMeta?.membersMeta?.[member.memberId];
            const hasSig = Boolean(priv?.signatureUrl || priv?.signatureStoragePath);
            const hasEmail = Boolean(priv?.email);

            return (
              <div
                key={member.memberId}
                className="minutes-member-row"
                data-status={member.status}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minInlineSize: '14rem', flex: '1 1 15rem' }}>
                  {member.photoUrl ? (
                    <img
                      src={member.photoUrl}
                      alt={member.name}
                      style={{
                        inlineSize: '2.5rem',
                        blockSize: '2.5rem',
                        borderRadius: '9999px',
                        objectFit: 'cover',
                        border: '1.5px solid var(--md-sys-color-outline-variant)',
                        flexShrink: 0,
                      }}
                    />
                  ) : (
                    <span
                      style={{
                        inlineSize: '2.5rem',
                        blockSize: '2.5rem',
                        borderRadius: '9999px',
                        background: 'var(--md-sys-color-primary)',
                        color: '#ffffff',
                        display: 'grid',
                        placeItems: 'center',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                        flexShrink: 0,
                      }}
                    >
                      {getMemberInitials(member.name)}
                    </span>
                  )}

                  <div style={{ display: 'grid', gap: '0.12rem', minInlineSize: 0 }}>
                    <strong style={{ fontSize: '0.92rem', lineHeight: 1.2 }}>{member.name}</strong>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.35rem' }}>
                      <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                        {member.cargo}
                      </span>
                      {hasSig && (
                        <span
                          className="m3-badge m3-badge--blue"
                          style={{ fontSize: '0.66rem', padding: '0.1rem 0.45rem' }}
                          title="Assinatura pronta para o PDF da ata"
                        >
                          <Icon name="draw" size={12} />
                          <span>Assinatura</span>
                        </span>
                      )}
                      {hasEmail && (
                        <span
                          className="m3-badge"
                          style={{ fontSize: '0.66rem', padding: '0.1rem 0.45rem' }}
                          title={`E-mail vinculado: ${priv?.email}`}
                        >
                          <Icon name="mail" size={12} />
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.55rem' }}>
                  {(member.status === 'justificado' || member.status === 'abonada') && (
                    <input
                      type="text"
                      className="m3-input"
                      placeholder={
                        member.status === 'abonada'
                          ? 'Motivo do abono (opcional)'
                          : 'Motivo da justificativa (opcional)'
                      }
                      aria-label={
                        member.status === 'abonada'
                          ? `Motivo do abono de ${member.name}`
                          : `Justificativa de ${member.name}`
                      }
                      value={member.justification || ''}
                      onChange={(e) => onChangeJustification(member.memberId, e.target.value)}
                      style={{ minBlockSize: '36px', inlineSize: '14rem', paddingBlock: '0.35rem', fontSize: '0.82rem' }}
                    />
                  )}

                  <div
                    className="minutes-attendance-group"
                    role="group"
                    aria-label={`Presença de ${member.name}`}
                  >
                    <button
                      type="button"
                      className="minutes-attendance-btn"
                      data-variant="presente"
                      aria-pressed={member.status === 'presente'}
                      onClick={() => onChangeStatus(member.memberId, 'presente')}
                    >
                      <Icon name="check" size={15} />
                      <span>Presente</span>
                    </button>
                    <button
                      type="button"
                      className="minutes-attendance-btn"
                      data-variant="abonada"
                      aria-pressed={member.status === 'abonada'}
                      onClick={() => onChangeStatus(member.memberId, 'abonada')}
                    >
                      <Icon name="verified" size={15} />
                      <span>Abonada</span>
                    </button>
                    <button
                      type="button"
                      className="minutes-attendance-btn"
                      data-variant="justificado"
                      aria-pressed={member.status === 'justificado'}
                      onClick={() => onChangeStatus(member.memberId, 'justificado')}
                    >
                      <Icon name="schedule" size={15} />
                      <span>Justificado</span>
                    </button>
                    <button
                      type="button"
                      className="minutes-attendance-btn"
                      data-variant="ausente"
                      aria-pressed={member.status === 'ausente'}
                      onClick={() => onChangeStatus(member.memberId, 'ausente')}
                    >
                      <Icon name="close" size={15} />
                      <span>Ausente</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}
