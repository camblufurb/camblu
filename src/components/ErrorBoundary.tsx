import React from 'react';
import { Icon } from './Icon';
import { logError } from '../lib/logger';

interface ErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
}

/**
 * Top-level React ErrorBoundary preventing single-route exceptions or stale lazy-chunk
 * loads after deploy from crashing the entire SPA to a blank white screen.
 */
export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, isChunkError: false };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error || '');
    const isChunkError =
      /Loading chunk|dynamically imported module|Failed to fetch dynamically imported/i.test(message);
    return { hasError: true, isChunkError };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    logError('ErrorBoundary', 'React.componentDidCatch', error, {
      componentStack: info.componentStack?.slice(0, 600),
    });
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleGoHome = () => {
    this.setState({ hasError: false, isChunkError: false });
    window.location.assign('/');
  };

  render() {
    if (this.state.hasError) {
      return (
        <section className="page-section container" style={{ paddingBlock: '3rem' }}>
          <div
            className="m3-card"
            role="alert"
            style={{
              maxInlineSize: '36rem',
              marginInline: 'auto',
              textAlign: 'center',
              display: 'grid',
              gap: '1rem',
              justifyItems: 'center',
            }}
          >
            <span className="m3-badge m3-badge--blue">
              <Icon name="warning" size={20} />
              <span>{this.state.isChunkError ? 'Nova versão disponível' : 'Algo deu errado'}</span>
            </span>
            <h1 style={{ margin: 0 }}>
              {this.state.isChunkError
                ? 'O portal foi atualizado'
                : 'Não foi possível carregar esta página'}
            </h1>
            <p className="text-muted" style={{ margin: 0 }}>
              {this.state.isChunkError
                ? 'Recarregue a página para baixar os arquivos mais recentes com segurança.'
                : 'Ocorreu um erro inesperado ao renderizar este módulo. Tente recarregar ou voltar ao início.'}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', justifyContent: 'center' }}>
              <button type="button" className="m3-btn m3-btn--filled" onClick={this.handleReload}>
                <Icon name="refresh" size={18} />
                <span>Recarregar Página</span>
              </button>
              <button type="button" className="m3-btn m3-btn--outlined" onClick={this.handleGoHome}>
                <Icon name="home" size={18} />
                <span>Ir para Início</span>
              </button>
            </div>
          </div>
        </section>
      );
    }
    return this.props.children;
  }
}
