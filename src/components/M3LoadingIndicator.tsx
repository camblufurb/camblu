import React, { useEffect } from 'react';
import { registerM3LoadingIndicator } from '../lib/m3LoadingIndicator';

registerM3LoadingIndicator();

export interface M3LoadingIndicatorProps {
  size?: string;
  contained?: boolean;
  ai?: boolean;
  label?: string;
  decorative?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Wrapper React para o indicador de carregamento oficial Material Design 3 Expressive <m3-loading-indicator>.
 */
export function M3LoadingIndicator({
  size = '48px',
  contained = false,
  ai = false,
  label = 'Carregando...',
  decorative = false,
  className,
  style,
}: M3LoadingIndicatorProps) {
  useEffect(() => {
    registerM3LoadingIndicator();
  }, []);

  const mergedStyle: React.CSSProperties = {
    ...(ai
      ? ({
          '--m3-loading-indicator-color': '#9333ea',
          '--m3-loading-indicator-container-color': '#f3e8ff',
        } as React.CSSProperties)
      : {}),
    ...style,
  };

  return React.createElement('m3-loading-indicator', {
    size,
    ...(contained ? { contained: '' } : {}),
    ...(decorative ? { 'aria-hidden': 'true' } : { 'aria-label': label }),
    ...(className ? { class: className } : {}),
    style: mergedStyle,
  });
}
