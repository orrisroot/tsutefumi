import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_APP_META } from "../../shared/constants.ts";
import { api } from "../api/client";
import { interpolate, useI18n } from "../i18n";
import { localizeApiError } from "../i18n/apiErrors";
import type { AppMeta, LLMProvider, ModelInfo } from "../types";
import {
  loadSelectedModelPreference,
  loadSelectedProviderPreference,
  saveSelectedModelPreference,
  saveSelectedProviderPreference,
} from "../utils/preferences";

export function useProviders() {
  const { messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const [meta, setMeta] = useState<AppMeta>(DEFAULT_APP_META);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);

  const [providers, setProviders] = useState<LLMProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [availableModels, setAvailableModels] = useState<ModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelNotice, setModelNotice] = useState<string | null>(null);

  const modelFetchSeqRef = useRef(0);
  const modelAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      modelAbortRef.current?.abort();
      modelAbortRef.current = null;
    };
  }, []);

  const activeProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) || providers[0] || null,
    [providers, selectedProviderId],
  );

  const loadModelsForProvider = useCallback(
    async (provider: LLMProvider | null, options?: { refresh?: boolean }) => {
      const seq = ++modelFetchSeqRef.current;
      modelAbortRef.current?.abort();
      modelAbortRef.current = null;
      setModelNotice(null);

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
          setModelNotice(res.warning);
        }
      } catch (err) {
        if (
          seq !== modelFetchSeqRef.current ||
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setModelNotice(
          err instanceof Error
            ? localizeApiError(err, messagesRef.current.apiErrors).message
            : messagesRef.current.app.modelFetchFailed,
        );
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
          setBackendError(null);
        }
      } catch (err) {
        if (active) {
          setBackendError(
            err instanceof Error
              ? interpolate(messagesRef.current.app.backendErrorWithDetail, {
                  detail: localizeApiError(err, messagesRef.current.apiErrors).message,
                })
              : messagesRef.current.app.backendErrorFallback,
          );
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
