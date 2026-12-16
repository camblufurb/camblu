interface AnimatedClimateTitleProps {
  /** Título de destaque em Climate Crisis animado com a transição YEAR 2050 -> 1979. */
  children: string;
  /** Texto acessível do título H1 para leitores de tela; usa `children` por padrão. */
  accessibleHeading?: string;
  /** Mantém o tamanho desktop compacto em 'split' quando combinado com mídia lateral larga (ex.: mosaico da Lojinha). */
  scale?: 'default' | 'split';
  /** Papel cromático adequado a banners escuros ('light') ou superfícies claras ('primary'). */
  tone?: 'light' | 'primary';
  /** Alinhamento do texto dentro do contêiner do destaque principal. */
  align?: 'start' | 'center';
}

function resolveFitVariant(text: string, scale: 'default' | 'split'): string {
  if (scale === 'split') return 'split';
  const trimmed = text.trim();
  const words = trimmed.split(/\s+/);
  const longestWord = Math.max(...words.map((w) => w.length));
  const hasLowercase = /[a-záàâãéêíóôõúç]/.test(trimmed);

  if (words.length === 1 && longestWord >= 12 && !hasLowercase) return 'xlword';
  if (words.length === 1 && longestWord >= 11) return 'lword';
  if (longestWord >= 10) return 'phrase';
  return 'word';
}

/**
 * Título reutilizável com eixo variável Climate Crisis alinhado à animação da SECIMED
 * e padronizado na proporção desktop do Clube CAMBLU com alta legibilidade no mobile.
 */
export function AnimatedClimateTitle({
  children,
  accessibleHeading,
  scale = 'default',
  tone = 'light',
  align = 'start',
}: AnimatedClimateTitleProps) {
  const variant = resolveFitVariant(children, scale);

  return (
    <>
      <h1 className="visually-hidden">{accessibleHeading ?? children}</h1>
      <div
        aria-hidden="true"
        className={`climate-hero-title climate-hero-title--${variant} climate-hero-title--${tone}${
          align === 'center' ? ' climate-hero-title--center' : ''
        }`}
      >
        {children}
      </div>
    </>
  );
}
