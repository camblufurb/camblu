import { Icon } from './Icon';

interface M3SwitchProps {
  id?: string;
  checked: boolean;
  disabled?: boolean;
  tone?: 'blue' | 'rose';
  ariaLabel?: string;
  ariaLabelledBy?: string;
  onChange: (nextChecked: boolean) => void;
}

/**
 * Componente Switch Material Design 3 (trilho 52x32dp e pino expansível de 16dp->24dp->28dp com ícone de confirmação).
 */
export function M3Switch({
  id,
  checked,
  disabled = false,
  tone = 'blue',
  ariaLabel,
  ariaLabelledBy,
  onChange,
}: M3SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      disabled={disabled}
      data-tone={tone}
      className="m3-switch"
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
    >
      <span className="m3-switch-thumb" aria-hidden="true">
        <span className="m3-switch-icon">
          <Icon name="check" size={16} />
        </span>
      </span>
    </button>
  );
}
