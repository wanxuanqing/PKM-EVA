import { Component, type ErrorInfo, type ReactNode } from 'react';

type Props = {
  children: ReactNode;
  title?: string;
};

type State = {
  error: Error | null;
};

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[PKM-EVA] Uncaught UI error:', error, info.componentStack);
  }

  private reset = () => {
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      return (
        <section className="error-boundary" role="alert">
          <span className="eyebrow">PKM—EVA</span>
          <h2>{this.props.title ?? 'Something went wrong.'}</h2>
          <p>{this.state.error.message || 'An unexpected error occurred while rendering.'}</p>
          <div className="error-boundary-actions">
            <button type="button" onClick={this.reset}>
              Try again
            </button>
            <button type="button" className="secondary" onClick={() => location.reload()}>
              Reload page
            </button>
          </div>
        </section>
      );
    }
    return this.props.children;
  }
}
