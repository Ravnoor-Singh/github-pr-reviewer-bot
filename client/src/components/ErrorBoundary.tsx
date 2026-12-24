import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { AlertOctagon } from 'lucide-react';

interface Props {
  children: ReactNode;
  /** When any of these change (e.g. the route), a caught error is cleared. */
  resetKeys?: unknown[];
  /** Render inside the app shell instead of taking over the full screen. */
  compact?: boolean;
}

interface State {
  error: Error | null;
}

/**
 * A failed lazy-chunk load (usually a stale tab after a new deploy) cannot be
 * recovered by re-rendering: React caches the rejected import. Only a reload
 * fetches the fresh chunk manifest.
 */
function isChunkLoadError(error: Error): boolean {
  return /dynamically imported module|loading chunk|chunkloaderror|importing a module script failed/i.test(
    `${error.name} ${error.message}`,
  );
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('ReviewBot UI error', error, info.componentStack);
  }

  componentDidUpdate(prevProps: Props): void {
    if (!this.state.error) return;
    const prevKeys = prevProps.resetKeys ?? [];
    const nextKeys = this.props.resetKeys ?? [];
    const keysChanged =
      prevKeys.length !== nextKeys.length || prevKeys.some((key, index) => !Object.is(key, nextKeys[index]));
    if (keysChanged) this.setState({ error: null });
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    const chunkError = isChunkLoadError(this.state.error);
    return (
      <div
        className={
          this.props.compact
            ? 'grid min-h-[50vh] place-items-center px-6 text-foreground'
            : 'grid min-h-screen place-items-center bg-background px-6 text-foreground'
        }
      >
        <div className="w-full max-w-md rounded-lg border border-border bg-card p-6 text-left" role="alert">
          <AlertOctagon className="h-5 w-5 text-red-500" />
          <h1 className="mt-3 text-base font-semibold tracking-tight">The review console hit a snag</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {chunkError
              ? 'A new version of ReviewBot was deployed while this tab was open. Reload to pick it up.'
              : this.state.error.message || 'An unexpected error occurred while rendering this page.'}
          </p>
          <div className="mt-5 flex gap-2">
            <button
              type="button"
              onClick={() => (chunkError ? window.location.reload() : this.setState({ error: null }))}
              className="rounded-md bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90"
            >
              {chunkError ? 'Reload page' : 'Try again'}
            </button>
            <button
              type="button"
              onClick={() => window.location.assign('/')}
              className="rounded-md border border-border bg-card px-3.5 py-2 text-sm font-medium transition hover:bg-muted"
            >
              Back to home
            </button>
          </div>
        </div>
      </div>
    );
  }
}
