import { Icon } from '../../Icon';

interface AdminMulherLockCardProps {
  protocolNumber?: string;
  mulherPinConfigured: boolean | null;
  recoveryMode: boolean;
  recoverySentTo: string;
  demoRecoveryHint: string | null;
  recoveryCodeInput: string;
  recoveryNewPin: string;
  pinInput: string;
  pinConfirmInput: string;
  pinBusy: boolean;
  onChangeRecoveryCode: (v: string) => void;
  onChangeRecoveryNewPin: (v: string) => void;
  onChangePinInput: (v: string) => void;
  onChangePinConfirmInput: (v: string) => void;
  onSetRecoveryMode: (v: boolean) => void;
  onVerifyPin: (e: React.FormEvent) => void;
  onSetupPin: (e: React.FormEvent) => void;
  onRequestRecovery: () => void;
  onResetPinWithCode: (e: React.FormEvent) => void;
}

export function AdminMulherLockCard({
  protocolNumber,
  mulherPinConfigured,
  recoveryMode,
  recoverySentTo,
  demoRecoveryHint,
  recoveryCodeInput,
  recoveryNewPin,
  pinInput,
  pinConfirmInput,
  pinBusy,
  onChangeRecoveryCode,
  onChangeRecoveryNewPin,
  onChangePinInput,
  onChangePinConfirmInput,
  onSetRecoveryMode,
  onVerifyPin,
  onSetupPin,
  onRequestRecovery,
  onResetPinWithCode,
}: AdminMulherLockCardProps) {
  return (
    <div className="m3-card" style={{ display: 'grid', gap: '1.15rem', alignContent: 'start' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
        <span className="eproc-violence-icon" aria-hidden="true">
          <Icon name="lock" size={22} />
        </span>
        <div>
          <h2 style={{ margin: 0 }}>
            Acesso Restrito — CAMBLU Mulher{protocolNumber ? ` (${protocolNumber})` : ''}
          </h2>
          <p className="text-muted" style={{ margin: '0.2rem 0 0', fontSize: '0.88rem' }}>
            {mulherPinConfigured
              ? 'Informe o PIN de 6 dígitos numéricos cadastrado pelas diretoras autorizadas para carregar e abrir os relatos sigilosos.'
              : 'Nenhum PIN de 6 dígitos foi cadastrado ainda. Cadastre o PIN do CAMBLU Mulher para proteger e acessar este canal.'}
          </p>
        </div>
      </div>

      {recoveryMode ? (
        <form onSubmit={onResetPinWithCode} style={{ display: 'grid', gap: '0.9rem', maxInlineSize: '28rem' }}>
          <p style={{ margin: 0, fontSize: '0.88rem' }}>
            Um código de recuperação de 6 dígitos foi enviado para <strong>{recoverySentTo}</strong>.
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
              onChange={(e) => onChangeRecoveryCode(e.target.value.replace(/\D+/g, '').slice(0, 6))}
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
              onChange={(e) => onChangeRecoveryNewPin(e.target.value.replace(/\D+/g, '').slice(0, 6))}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
            <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={pinBusy}>
              <Icon name="lock_reset" size={18} />
              <span>{pinBusy ? 'Redefinindo...' : 'Redefinir PIN e Abrir'}</span>
            </button>
            <button type="button" className="m3-btn m3-btn--text" onClick={() => onSetRecoveryMode(false)}>
              Voltar
            </button>
          </div>
        </form>
      ) : mulherPinConfigured ? (
        <form onSubmit={onVerifyPin} style={{ display: 'grid', gap: '0.9rem', maxInlineSize: '26rem' }}>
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
              onChange={(e) => onChangePinInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem', alignItems: 'center' }}>
            <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={pinBusy}>
              <Icon name="lock_open" size={18} />
              <span>{pinBusy ? 'Verificando...' : 'Desbloquear CAMBLU Mulher'}</span>
            </button>
            <button
              type="button"
              className="m3-btn m3-btn--text"
              disabled={pinBusy}
              onClick={onRequestRecovery}
            >
              <Icon name="mail" size={17} />
              <span>Esqueci o PIN (recuperar no meu e-mail)</span>
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={onSetupPin} style={{ display: 'grid', gap: '0.9rem', maxInlineSize: '26rem' }}>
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
              onChange={(e) => onChangePinInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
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
              onChange={(e) => onChangePinConfirmInput(e.target.value.replace(/\D+/g, '').slice(0, 6))}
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
  );
}
