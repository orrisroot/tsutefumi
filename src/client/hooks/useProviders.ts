import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_APP_META } from "../../shared/constants.ts";
import { api } from "../api/client";
import { interpolate, useI18n } from "../i18n";
import { type ApiMessage, localizeApiMessage } from "../i18n/apiErrors";
import type { AppMeta, LLMProvider, ModelInfo } from "../types";
import {
  loadSelectedModelPreference,
  loadSelectedProviderPreference,
  saveSelectedModelPreference,
  saveSelectedProviderPreference,
} from "../utils/preferences";

/**
 * What a notice reports, kept as received so its text follows the display language: an API
 * message, or "unknown" for a failure that was not an Error.
 */
type NoticeCause = ApiMessage | "unknown";

export function useProviders() {
  const { messages } = useI18n();

  const [meta, setMeta] = useState<AppMeta>(DEFAULT_APP_META);
  const [backendErrorCause, setBackendErrorCause] = useState<NoticeCause | null>(null);
  const [initialized, setInitialized] = useState(false);

  const [providers, setProviders] = useState<LLMProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [availableModels, setAvailableModels] = useState<ModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelNoticeCause, setModelNoticeCause] = useState<NoticeCause | null>(null);

  const modelFetchSeqRef = useRef(0);
  const modelAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      modelAbortRef.current?.abort();
      modelAbortRef.current = null;
    };
  }, []);

  const backendError = useMemo(() => {
    if (!backendErrorCause) return null;
    if (backendErrorCause === "unknown") return messages.app.backendErrorFallback;
    return interpolate(messages.app.backendErrorWithDetail, {
      detail: localizeApiMessage(backendErrorCause, messages.apiErrors),
    });
  }, [backendErrorCause, messages]);

  const modelNotice = useMemo(() => {
    if (!modelNoticeCause) return null;
    if (modelNoticeCause === "unknown") return messages.app.modelFetchFailed;
    return localizeApiMessage(modelNoticeCause, messages.apiErrors);
  }, [modelNoticeCause, messages]);

  const activeProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) || providers[0] || null,
    [providers, selectedProviderId],
  );

  const loadModelsForProvider = useCallback(
    async (provider: LLMProvider | null, options?: { refresh?: boolean }) => {
      const seq = ++modelFetchSeqRef.current;
      modelAbortRef.current?.abort();
      modelAbortRef.current = null;
      setModelNoticeCause(null);

      if (!provider) {
        setAvailableModels([]);
        setSelectedModel("");
        setLoadingModels(false);
        return;
      }

      const saved = loadSelectedModelPreference(provider.id);
      const staticModels = provider.models || [];
      setAvailableModels(staticModels);

      const pickModel = (candidates: ModelInfo[]) => {
        const candidateIds = new Set(candidates.map((m) => m.id));
        if (saved && candidateIds.has(saved)) {
          return saved;
        }
        if (provider.default_model && candidateIds.has(provider.default_model)) {
          return provider.default_model;
        }
        return candidates[0]?.id || "";
      };

      setSelectedModel(pickModel(staticModels));

      if (!provider.discover_models) {
        setLoadingModels(false);
        return;
      }

      const controller = new AbortController();
      modelAbortRef.current = controller;
      setLoadingModels(true);
      try {
        const res = await api.getProviderModels(provider.id, controller.signal, options);
        if (seq !== modelFetchSeqRef.current || controller.signal.aborted) return;
        setAvailableModels(res.models);
        const chosen = pickModel(res.models);
        setSelectedModel(chosen);
        if (chosen) {
          saveSelectedModelPreference(provider.id, chosen);
        }
        if (res.warning) {
          setModelNoticeCause({
            message: res.warning,
            code: res.warning_code,
            retryAfterSeconds: res.retry_after_seconds,
          });
        }
      } catch (err) {
        if (
          seq !== modelFetchSeqRef.current ||
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setModelNoticeCause(err instanceof Error ? err : "unknown");
      } finally {
        if (seq === modelFetchSeqRef.current) {
          if (modelAbortRef.current === controller) {
            modelAbortRef.current = null;
          }
          setLoadingModels(false);
        }
      }
    },
    [],
  );

  const loadProviders = useCallback(async () => {
    const list = await api.listProviders();
    setProviders(list);

    const savedProviderId = loadSelectedProviderPreference();
    const chosen =
      (savedProviderId ? list.find((p) => p.id === savedProviderId) : null) ||
      list.find((p) => p.is_default) ||
      list[0] ||
      null;

    setSelectedProviderId(chosen?.id || "");
    void loadModelsForProvider(chosen);
  }, [loadModelsForProvider]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [metaRes] = await Promise.all([api.getMeta(), loadProviders()]);
        if (active) {
          setMeta(metaRes);
          setBackendErrorCause(null);
        }
      } catch (err) {
        if (active) {
          setBackendErrorCause(err instanceof Error ? err : "unknown");
        }
      } finally {
        if (active) {
          setInitialized(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [loadProviders]);

  const selectProvider = useCallback(
    (providerId: string) => {
      const chosen = providers.find((p) => p.id === providerId) || null;
      setSelectedProviderId(providerId);
      saveSelectedProviderPreference(providerId);
      void loadModelsForProvider(chosen);
    },
    [providers, loadModelsForProvider],
  );

  const selectModel = useCallback(
    (model: string) => {
      setSelectedModel(model);
      if (activeProvider) {
        saveSelectedModelPreference(activeProvider.id, model);
      }
    },
    [activeProvider],
  );

  const refreshModels = useCallback(() => {
    void loadModelsForProvider(activeProvider, { refresh: true });
  }, [loadModelsForProvider, activeProvider]);

  return {
    meta,
    backendError,
    initialized,
    providers,
    activeProvider,
    selectedModel,
    availableModels,
    loadingModels,
    modelNotice,
    selectProvider,
    selectModel,
    refreshModels,
  };
}
