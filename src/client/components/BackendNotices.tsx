import { AlertCircle, Server } from "lucide-react";
import { useI18n } from "../i18n";

export interface BackendNoticesProps {
  /** The backend could not be reached or answered with an error. */
  backendError: string | null;
  /** The provider list has loaded at least once. */
  initialized: boolean;
  providerCount: number;
  /** The selected provider's model list could not be refreshed. */
  modelNotice: string | null;
  /** The provider discovers its models, so asking again may help. */
  canRetryModels: boolean;
  onRetryModels: () => void;
}

/** Notices above the workspace about the backend: unreachable, no providers, or no model list. */
export function BackendNotices({
  backendError,
  initialized,
  providerCount,
  modelNotice,
  canRetryModels,
  onRetryModels,
}: BackendNoticesProps) {
  const { messages } = useI18n();
  return (
    <>
      {/* Backend connection error banner */}
      {backendError && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">{messages.app.backendErrorTitle}</p>
            <p className="mt-0.5">{backendError}</p>
          </div>
        </div>
      )}

      {/* Empty providers notice (managed on backend) */}
      {initialized && !backendError && providerCount === 0 && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-200/80 bg-amber-50/80 px-4 py-3.5 dark:border-amber-900/60 dark:bg-amber-950/30">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white">
            <Server className="h-4 w-4" />
          </div>
          <div>
            <p className="text-sm font-semibold text-amber-950 dark:text-amber-200">
              {messages.app.noProvidersTitle}
            </p>
            <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300/90">
              {messages.app.noProvidersBodyBeforeFile}
              <code className="rounded bg-amber-200/60 px-1 py-0.5 dark:bg-amber-900/60">
                providers.json
              </code>
              {messages.app.noProvidersBodyBetween}
              <code className="rounded bg-amber-200/60 px-1 py-0.5 dark:bg-amber-900/60">
                LLM_PROVIDERS_JSON
              </code>
              {messages.app.noProvidersBodyAfterEnv}
            </p>
          </div>
        </div>
      )}

      {/* Subtle warning when model discovery fails for selected provider */}
      {modelNotice && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{modelNotice}</span>
          </span>
          {canRetryModels && (
            <button
              type="button"
              onClick={onRetryModels}
              className="shrink-0 font-semibold underline-offset-2 hover:underline"
            >
              {messages.app.retry}
            </button>
          )}
        </div>
      )}
    </>
  );
}
