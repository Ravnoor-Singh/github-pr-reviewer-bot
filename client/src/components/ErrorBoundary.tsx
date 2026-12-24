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
        <div className="max-w-md text-center" role="alert">
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-red-500/10 text-red-500">
            <AlertOctagon className="h-7 w-7" />
          </span>
          <h1 className="mt-5 text-xl font-bold">The review console hit a snag</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {chunkError
              ? 'A new version of ReviewBot was deployed while this tab was open. Reload to pick it up.'
              : this.state.error.message || 'An unexpected error occurred while rendering this page.'}
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <button
              type="button"
              onClick={() => (chunkError ? window.location.reload() : this.setState({ error: null }))}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:brightness-110"
            >
              {chunkError ? 'Reload page' : 'Try again'}
            </button>
            <button
              type="button"
              onClick={() => window.location.assign('/')}
              className="rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold transition hover:bg-muted"
            >
              Back to home
            </button>
          </div>
        </div>
      </div>
    );
  }
}
