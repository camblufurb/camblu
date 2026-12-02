import { Icon } from '../../Icon';
import { M3Dialog } from '../../M3Dialog';

interface AdminMulherPinDialogProps {
  open: boolean;
  onClose: () => void;
  mulherPinConfigured: boolean | null;
  recoveryMode: boolean;
  recoverySentTo: string;
  demoRecoveryHint: string | null;
  currentPinInput: string;
  pinInput: string;
  pinConfirmInput: string;
  recoveryCodeInput: string;
  recoveryNewPin: string;
  pinBusy: boolean;
  onSetRecoveryMode: (v: boolean) => void;
  onChangeCurrentPin: (v: string) => void;
  onChangePin: (v: string) => void;
  onChangePinConfirm: (v: string) => void;
  onChangeRecoveryCode: (v: string) => void;
  onChangeRecoveryNewPin: (v: string) => void;
  onSetupPin: (e: React.FormEvent) => void;
  onRequestRecovery: () => void;
  onResetPinWithCode: (e: React.FormEvent) => void;
}

export function AdminMulherPinDialog({
  open,
  onClose,
  mulherPinConfigured,
  recoveryMode,
  recoverySentTo,
  demoRecoveryHint,
  currentPinInput,
  pinInput,
  pinConfirmInput,
  recoveryCodeInput,
  recoveryNewPin,
  pinBusy,
  onSetRecoveryMode,
  onChangeCurrentPin,
  onChangePin,
  onChangePinConfirm,
  onChangeRecoveryCode,
  onChangeRecoveryNewPin,
  onSetupPin,
  onRequestRecovery,
  onResetPinWithCode,
}: AdminMulherPinDialogProps) {
  return (
    <M3Dialog open={open} onClose={onClose} title="PIN de Segurança — CAMBLU Mulher">
      {recoveryMode ? (
        <form onSubmit={onResetPinWithCode} style={{ display: 'grid', gap: '0.9rem' }}>
          <p className="text-muted" style={{ margin: 0, fontSize: '0.88rem' }}>
            Digite o código de 6 dígitos enviado para <strong>{recoverySentTo}</strong> e defina um novo PIN.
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
              onChange={(e) => onChangeRecoveryCode(e.target.value.replace(/\D+/g, '').slice(0, 6))}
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
              onChange={(e) => onChangeRecoveryNewPin(e.target.value.replace(/\D+/g, '').slice(0, 6))}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem', justifyContent: 'flex-end' }}>
            <button type="button" className="m3-btn m3-btn--outlined" onClick={() => onSetRecoveryMode(false)}>
              Voltar
            </button>
            <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={pinBusy}>
              <Icon name="lock_reset" size={18} />
              <span>{pinBusy ? 'Salvando...' : 'Redefinir PIN'}</span>
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={onSetupPin} style={{ display: 'grid', gap: '0.9rem' }}>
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
                onChange={(e) => onChangeCurrentPin(e.target.value.replace(/\D+/g, '').slice(0, 6))}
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
              onChange={(e) => onChangePin(e.target.value.replace(/\D+/g, '').slice(0, 6))}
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
              onChange={(e) => onChangePinConfirm(e.target.value.replace(/\D+/g, '').slice(0, 6))}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem', justifyContent: 'space-between', alignItems: 'center' }}>
            {mulherPinConfigured ? (
              <button
                type="button"
                className="m3-btn m3-btn--text"
                disabled={pinBusy}
                onClick={onRequestRecovery}
              >
                <Icon name="mail" size={17} />
                <span>Esqueci o PIN (recuperar por e-mail)</span>
              </button>
            ) : (
              <span />
            )}
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button type="button" className="m3-btn m3-btn--outlined" onClick={onClose}>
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
  );
}
