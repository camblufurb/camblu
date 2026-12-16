import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { M3LoadingIndicator } from '../../components/M3LoadingIndicator';

describe('Renderização de componentes React críticos', () => {
  it('ErrorBoundary renderiza o conteúdo filho normalmente quando não há exceção', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ErrorBoundary,
        null,
        React.createElement('main', null, 'Portal CAMBLU'),
      ),
    );
    expect(html).toContain('<main>Portal CAMBLU</main>');
  });

  it('M3LoadingIndicator renderiza atributos de acessibilidade e elemento customizado esperado', () => {
    const decorativeHtml = renderToStaticMarkup(
      React.createElement(M3LoadingIndicator, { decorative: true, contained: true }),
    );
    expect(decorativeHtml).toContain('<m3-loading-indicator');
    expect(decorativeHtml).toContain('aria-hidden="true"');

    const statusHtml = renderToStaticMarkup(
      React.createElement(M3LoadingIndicator, { label: 'Carregando dados', decorative: false }),
    );
    expect(statusHtml).toContain('<m3-loading-indicator');
    expect(statusHtml).toContain('aria-label="Carregando dados"');
  });
});
