import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { M3Dialog } from '../../M3Dialog';
import { Icon } from '../../Icon';
import { useToast } from '../../ToastProvider';
import { useAppData } from '../../../context/AppDataContext';
import { useAuth } from '../../../context/AuthContext';
import {
  computeGestaoAttendanceReport,
  issueGestaoTermCertificates,
} from '../../../lib/minutesService';
import { triggerBlobDownload } from '../../../lib/certificateRenderer';
import {
  buildGestaoAttendanceCsv,
  generateGestaoAttendancePdfBytes,
} from '../../../lib/gestaoAttendanceReportExporter';
import type { GestaoTerm } from '../../../types/domain';

interface MinutesCertificatesDialogProps {
  open: boolean;
  onClose: () => void;
  gestoes: GestaoTerm[];
  initialGestaoId?: string;
}

export function MinutesCertificatesDialog({
  open,
  onClose,
  gestoes,
  initialGestaoId,
}: MinutesCertificatesDialogProps) {
  const {
    meetingMinutes,
    gestaoPrivateMeta,
    saveGestaoPrivateMeta,
    upsertCertificate,
    adminMembers,
  } = useAppData();
  const { allDemoUsers } = useAuth();
  const { notify } = useToast();

  const [selectedGestaoId, setSelectedGestaoId] = useState(initialGestaoId || gestoes[0]?.id || '');
  const activeGestao = useMemo(
    () => gestoes.find((g) => g.id === selectedGestaoId) || gestoes[0],
    [gestoes, selectedGestaoId],
  );
  const activeMeta = activeGestao ? gestaoPrivateMeta[activeGestao.id] : undefined;

  const [hoursPerMeeting, setHoursPerMeeting] = useState<number>(activeMeta?.hoursPerMeeting ?? 2);
  const [countJustifiedHours, setCountJustifiedHours] = useState<boolean>(
    activeMeta?.countJustifiedHours ?? false,
  );
  const [minAttendancePercent, setMinAttendancePercent] = useState<number>(
    activeMeta?.minAttendancePercent ?? 75,
  );
  const [onlyPublished, setOnlyPublished] = useState<boolean>(false);
  const [notifyByEmail, setNotifyByEmail] = useState<boolean>(true);
  const [downloadReportOnIssue, setDownloadReportOnIssue] = useState<boolean>(true);
  const [selectedMemberIds, setSelectedMemberIds] = useState<Record<string, boolean>>({});
  const [issuing, setIssuing] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'pdf' | 'csv' | null>(null);

  useEffect(() => {
    if (initialGestaoId && gestoes.some((g) => g.id === initialGestaoId)) {
      setSelectedGestaoId(initialGestaoId);
    }
  }, [gestoes, initialGestaoId]);

  useEffect(() => {
    if (!activeMeta) return;
    setHoursPerMeeting(activeMeta.hoursPerMeeting ?? 2);
    setCountJustifiedHours(Boolean(activeMeta.countJustifiedHours));
    setMinAttendancePercent(activeMeta.minAttendancePercent ?? 75);
  }, [activeMeta]);

  const report = useMemo(() => {
    if (!activeGestao) {
      return { relevantMinutes: [], rows: [] };
    }
    return computeGestaoAttendanceReport({
      gestao: activeGestao,
      privateMeta: activeMeta,
      minutes: meetingMinutes,
      hoursPerMeeting,
      countJustifiedHours,
      minAttendancePercent,
      onlyPublished,
    });
  }, [
    activeGestao,
    activeMeta,
    meetingMinutes,
    hoursPerMeeting,
    countJustifiedHours,
    minAttendancePercent,
    onlyPublished,
  ]);

  useEffect(() => {
    const nextSel: Record<string, boolean> = {};
    for (const row of report.rows) {
      if (row.eligible) {
        nextSel[row.memberId] = true;
      }
    }
    setSelectedMemberIds(nextSel);
  }, [report.rows]);

  const handlePersistHoursRule = async (nextHours: number) => {
    setHoursPerMeeting(nextHours);
    if (!activeGestao || !Number.isFinite(nextHours) || nextHours <= 0) return;
    const nowIso = new Date().toISOString();
    await saveGestaoPrivateMeta({
      id: activeGestao.id,
      gestaoId: activeGestao.id,
      hoursPerMeeting: nextHours,
      countJustifiedHours,
      minAttendancePercent,
      membersMeta: activeMeta?.membersMeta || {},
      ...(activeMeta?.certificatesIssuedAt ? { certificatesIssuedAt: activeMeta.certificatesIssuedAt } : {}),
      updatedAt: nowIso,
    }).catch(() => undefined);
  };

  const chosenRows = report.rows.filter(
    (r) => selectedMemberIds[r.memberId] && r.hasEmail && r.totalHours > 0,
  );

  const handleExportPdfReport = async () => {
    if (!activeGestao || exportingFormat) return;
    setExportingFormat('pdf');
    try {
      const pdfBytes = await generateGestaoAttendancePdfBytes({
        gestao: activeGestao,
        relevantMinutes: report.relevantMinutes,
        rows: report.rows,
        hoursPerMeeting,
        countJustifiedHours,
        minAttendancePercent,
      });
      const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
      triggerBlobDownload(blob, `frequencia-${activeGestao.year}-${activeGestao.id}.pdf`);
      notify('Relatório consolidado de frequência exportado em PDF!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao exportar relatório PDF.', 'error');
    } finally {
      setExportingFormat(null);
    }
  };

  const handleExportCsvReport = () => {
    if (!activeGestao || exportingFormat) return;
    setExportingFormat('csv');
    try {
      const csv = buildGestaoAttendanceCsv({
        gestao: activeGestao,
        relevantMinutes: report.relevantMinutes,
        rows: report.rows,
        hoursPerMeeting,
        countJustifiedHours,
        minAttendancePercent,
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      triggerBlobDownload(blob, `frequencia-${activeGestao.year}-${activeGestao.id}.csv`);
      notify('Planilha consolidada de frequência exportada em CSV!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao exportar CSV.', 'error');
    } finally {
      setExportingFormat(null);
    }
  };

  const handleIssueCertificates = async () => {
    if (!activeGestao || chosenRows.length === 0 || issuing) return;
    setIssuing(true);
    try {
      const nowIso = new Date().toISOString();
      const res = await issueGestaoTermCertificates({
        gestao: activeGestao,
        hoursPerMeeting,
        countJustifiedHours,
        minAttendancePercent,
        notifyByEmail,
        selectedRows: chosenRows,
        demoUsers: adminMembers.length > 0 ? adminMembers : allDemoUsers,
        upsertCertificateLocal: upsertCertificate,
      });

      await saveGestaoPrivateMeta({
        id: activeGestao.id,
        gestaoId: activeGestao.id,
        hoursPerMeeting,
        countJustifiedHours,
        minAttendancePercent,
        membersMeta: activeMeta?.membersMeta || {},
        certificatesIssuedAt: nowIso,
        updatedAt: nowIso,
      });

      if (downloadReportOnIssue && report.relevantMinutes.length > 0) {
        const pdfBytes = await generateGestaoAttendancePdfBytes({
          gestao: activeGestao,
          relevantMinutes: report.relevantMinutes,
          rows: report.rows,
          hoursPerMeeting,
          countJustifiedHours,
          minAttendancePercent,
        });
        const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
        triggerBlobDownload(blob, `frequencia-${activeGestao.year}-${activeGestao.id}.pdf`);
      }

      notify(
        `${res.issuedCount} certificado(s) da ${activeGestao.chapaName} emitido(s) e vinculado(s) aos e-mails na plataforma!`,
      );
      onClose();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao emitir certificados da gestão.', 'error');
    } finally {
      setIssuing(false);
    }
  };

  return (
    <M3Dialog
      open={open}
      onClose={onClose}
      title="Certificados de Final de Gestão (Presença em Reuniões)"
      wide
    >
      <div style={{ display: 'grid', gap: '1.15rem' }}>
        <p className="text-muted" style={{ margin: 0, fontSize: '0.88rem' }}>
          Defina quantas horas cada reunião contabiliza. Os certificados gerados são disponibilizados automaticamente em{' '}
          <code>/certificados</code> para a conta Google correspondente ao e-mail vinculado no cadastro de cada membro.
        </p>

        {/* Configuração de Gestão, Horas por Reunião e Critérios */}
        <div
          className="m3-card m3-card--tonal"
          style={{ padding: '1rem 1.1rem', display: 'grid', gap: '0.9rem' }}
        >
          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="cert-gestao-sel">Gestão avaliada</label>
              <select
                id="cert-gestao-sel"
                className="m3-select"
                value={activeGestao?.id || ''}
                onChange={(e) => setSelectedGestaoId(e.target.value)}
              >
                {gestoes.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.year} — {g.chapaName} ({g.members.length} membros)
                  </option>
                ))}
              </select>
            </div>

            <div className="grid-two">
              <div className="m3-field">
                <label htmlFor="cert-hours-per-meeting">Horas por reunião</label>
                <input
                  id="cert-hours-per-meeting"
                  type="number"
                  step="0.25"
                  min="0.25"
                  max="40"
                  className="m3-input"
                  value={hoursPerMeeting}
                  onChange={(e) => void handlePersistHoursRule(Number(e.target.value))}
                />
              </div>

              <div className="m3-field">
                <label htmlFor="cert-min-freq">Frequência mínima (%)</label>
                <input
                  id="cert-min-freq"
                  type="number"
                  min="0"
                  max="100"
                  className="m3-input"
                  value={minAttendancePercent}
                  onChange={(e) => setMinAttendancePercent(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                />
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', fontSize: '0.84rem' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={countJustifiedHours}
                onChange={(e) => setCountJustifiedHours(e.target.checked)}
              />
              <span>Somar faltas justificadas na carga horária</span>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={onlyPublished}
                onChange={(e) => setOnlyPublished(e.target.checked)}
              />
              <span>Contabilizar apenas atas já publicadas</span>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={notifyByEmail}
                onChange={(e) => setNotifyByEmail(e.target.checked)}
              />
              <span>Enviar aviso por e-mail aos integrantes</span>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={downloadReportOnIssue}
                onChange={(e) => setDownloadReportOnIssue(e.target.checked)}
              />
              <span>Baixar relatório consolidado (PDF) ao emitir</span>
            </label>
          </div>
        </div>

        {/* Resumo de reuniões apuradas */}
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
            <span className="m3-badge m3-badge--blue">
              <Icon name="event_note" size={14} />
              {report.relevantMinutes.length} reunião(ões) contabilizada(s)
            </span>
            <span className="m3-badge m3-badge--success">
              <Icon name="verified" size={14} />
              {chosenRows.length} selecionado(s) para emissão
            </span>
            {activeMeta?.certificatesIssuedAt && (
              <span className="m3-badge">
                Última emissão: {new Date(activeMeta.certificatesIssuedAt).toLocaleDateString('pt-BR')}
              </span>
            )}
          </div>

          <Link
            to="/back/gestoes"
            onClick={onClose}
            className="m3-btn m3-btn--text"
            style={{ minBlockSize: '34px', fontSize: '0.82rem' }}
          >
            <Icon name="mail" size={16} />
            <span>Vincular e-mails em /back/gestoes</span>
          </Link>
        </div>

        {/* Tabela de Apuração por Integrante */}
        {report.relevantMinutes.length === 0 ? (
          <div className="m3-card" style={{ textAlign: 'center', padding: '1.5rem' }}>
            <Icon name="info" size={32} />
            <p className="text-muted" style={{ margin: '0.4rem 0 0' }}>
              Nenhuma ata {onlyPublished ? 'publicada ' : ''}registrada para a {activeGestao?.chapaName || 'gestão'} ainda. Crie e salve chamadas no editor de atas primeiro.
            </p>
          </div>
        ) : (
          <div className="table-wrapper" style={{ maxBlockSize: '340px' }}>
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Emitir</th>
                  <th scope="col">Integrante / Cargo</th>
                  <th scope="col">E-mail Vinculado</th>
                  <th scope="col" style={{ textAlign: 'center' }}>Presenças</th>
                  <th scope="col" style={{ textAlign: 'center' }}>Frequência</th>
                  <th scope="col" style={{ textAlign: 'end' }}>Horas</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row) => {
                  const canSelect = row.hasEmail && row.totalHours > 0;
                  const checked = Boolean(selectedMemberIds[row.memberId] && canSelect);

                  return (
                    <tr key={row.memberId}>
                      <td>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!canSelect}
                          aria-label={`Selecionar ${row.name}`}
                          onChange={(e) =>
                            setSelectedMemberIds((prev) => ({
                              ...prev,
                              [row.memberId]: e.target.checked,
                            }))
                          }
                        />
                      </td>
                      <td>
                        <strong style={{ display: 'block' }}>{row.name}</strong>
                        <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                          {row.cargo}
                        </span>
                      </td>
                      <td>
                        {row.hasEmail ? (
                          <span style={{ fontSize: '0.82rem' }}>{row.email}</span>
                        ) : (
                          <span className="m3-badge m3-badge--error" style={{ fontSize: '0.7rem' }}>
                            Sem e-mail em Gestões
                          </span>
                        )}
                      </td>
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        {row.presentCount}P · {row.abonadaCount}Ab · {row.justifiedCount}J · {row.absentCount}F
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <span
                          className={`m3-badge ${
                            row.effectivePercent >= minAttendancePercent ? 'm3-badge--success' : 'm3-badge--gold'
                          }`}
                        >
                          {row.effectivePercent}%
                        </span>
                      </td>
                      <td style={{ textAlign: 'end', fontWeight: 700, whiteSpace: 'nowrap' }}>
                        {row.totalHours}h
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              disabled={Boolean(exportingFormat) || !activeGestao || report.relevantMinutes.length === 0}
              onClick={() => void handleExportPdfReport()}
            >
              <Icon name="picture_as_pdf" size={18} />
              <span>{exportingFormat === 'pdf' ? 'Gerando PDF...' : 'Relatório PDF'}</span>
            </button>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              disabled={Boolean(exportingFormat) || !activeGestao || report.relevantMinutes.length === 0}
              onClick={handleExportCsvReport}
            >
              <Icon name="table_view" size={18} />
              <span>{exportingFormat === 'csv' ? 'Exportando...' : 'Relatório CSV'}</span>
            </button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
            <button type="button" className="m3-btn m3-btn--outlined" onClick={onClose} disabled={issuing}>
              Cancelar
            </button>
            <button
              type="button"
              className="minutes-btn-blue-25d"
              disabled={issuing || chosenRows.length === 0}
              onClick={() => void handleIssueCertificates()}
            >
              <Icon name="workspace_premium" size={18} />
              <span>
                {issuing
                  ? 'Emitindo certificados...'
                  : `Gerar ${chosenRows.length} Certificado(s) na Plataforma`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </M3Dialog>
  );
}
