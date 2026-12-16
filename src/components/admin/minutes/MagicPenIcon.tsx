interface MagicPenIconProps {
  size?: number;
  className?: string;
  label?: string;
}

/**
 * Vetor SVG semântico que reproduz o ícone de caneta mágica com brilhos ("Ajude-me a escrever")
 * para transformar anotações brutas de reunião em redação institucional de ata.
 */
export function MagicPenIcon({ size = 19, className = '', label }: MagicPenIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden={label ? undefined : true}
      role={label ? 'img' : undefined}
      aria-label={label}
      style={{ flexShrink: 0 }}
    >
      {/* Brilho principal de 4 pontas (canto superior esquerdo) */}
      <path
        d="M7.5 2.4L8.55 5.2L11.35 6.25L8.55 7.3L7.5 10.1L6.45 7.3L3.65 6.25L6.45 5.2L7.5 2.4Z"
        fill="currentColor"
      />
      {/* Brilho secundário menor (esquerda central) */}
      <path
        d="M3.7 10.6L4.25 12.05L5.7 12.6L4.25 13.15L3.7 14.6L3.15 13.15L1.7 12.6L3.15 12.05L3.7 10.6Z"
        fill="currentColor"
      />
      {/* Corpo inclinado arredondado da caneta e ponta */}
      <path
        d="M18.42 5.58a2.1 2.1 0 0 1 2.97 2.97l-8.88 8.88a1.8 1.8 0 0 1-.82.46l-3.48.92a.65.65 0 0 1-.79-.79l.92-3.48c.09-.31.25-.6.46-.82l8.88-8.88 .74-.26ZM19.98 7.14a.6.6 0 0 0-.85 0l-1.15 1.15.85.85 1.15-1.15a.6.6 0 0 0 0-.85Zm-2.21 2.21-6.51 6.51-.44 1.66 1.66-.44 6.51-6.51-1.22-1.22Z"
        fill="currentColor"
      />
    </svg>
  );
}
