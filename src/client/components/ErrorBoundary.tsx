import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode, useId } from "react";
import { useI18n } from "../i18n";

export interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
  description?: string;
  retryLabel?: string;
  reloadLabel?: string;
  onError?: (error: Error, info: ErrorInfo) => void;
  /** Rendered instead of the full-page error panel when set (null renders nothing). */
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
    if (!this.props.onError) {
      console.error("[ErrorBoundary] Uncaught render error:", error, info.componentStack);
    }
  }

  handleRetry = (): void => {
    this.setState({ hasError: false });
  };

  handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    if (this.props.fallback !== undefined) {
      return this.props.fallback;
    }

    const title = this.props.title ?? "Something went wrong";
    const description =
      this.props.description ??
      "An unexpected display error occurred. Your saved browser history is unaffected.";
    const retryLabel = this.props.retryLabel ?? "Try again";
    const reloadLabel = this.props.reloadLabel ?? "Reload page";

    return (
      <div
        role="alert"
        className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10 text-slate-900 dark:bg-slate-950 dark:text-slate-100"
      >
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-lg dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {title}
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                {description}
              </p>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {retryLabel}
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-indigo-500"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {reloadLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export function AppErrorBoundary({ children }: { children: ReactNode }) {
  const { messages } = useI18n();
  return (
    <ErrorBoundary
      title={messages.errorBoundary.title}
      description={messages.errorBoundary.description}
      retryLabel={messages.errorBoundary.retryButton}
      reloadLabel={messages.errorBoundary.reloadButton}
    >
      {children}
    </ErrorBoundary>
  );
}

/**
 * Boundary for a modal whose code is fetched on demand. A failed chunk fetch shows a
 * dismissible notice in place of the modal instead of replacing the whole app. Closing
 * unmounts the boundary; pass the chunk's `resetAfterError` as `onError` so that
 * reopening the modal fetches again.
 */
export function ModalErrorBoundary({
  children,
  onClose,
  onError,
}: {
  children: ReactNode;
  onClose: () => void;
  onError?: () => void;
}) {
  const { messages } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const fallback = (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400">
            <AlertTriangle className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {messages.errorBoundary.title}
            </h2>
            <p
              id={descriptionId}
              className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400"
            >
              {messages.errorBoundary.chunkLoadDescription}
            </p>
          </div>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {messages.errorBoundary.closeButton}
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm transition-colors hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {messages.errorBoundary.reloadButton}
          </button>
        </div>
      </div>
    </div>
  );
  const handleError = (error: Error) => {
    console.error("[ModalErrorBoundary] Failed to render modal:", error);
    onError?.();
  };
  return (
    <ErrorBoundary fallback={fallback} onError={handleError}>
      {children}
    </ErrorBoundary>
  );
}
