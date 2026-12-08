import { Cpu, RefreshCw, Server } from "lucide-react";
import { useI18n } from "../i18n";
import type { LLMProvider, ModelInfo } from "../types";
import { Dropdown } from "./Dropdown";

export interface ProviderModelSelectorProps {
  variant: "desktop" | "mobile";
  providers: LLMProvider[];
  activeProvider: LLMProvider | null;
  selectedModel: string;
  availableModels: ModelInfo[];
  loadingModels: boolean;
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (model: string) => void;
  onRefreshModels: () => void;
}

export function ProviderModelSelector({
  variant,
  providers,
  activeProvider,
  selectedModel,
  availableModels,
  loadingModels,
  onSelectProvider,
  onSelectModel,
  onRefreshModels,
}: ProviderModelSelectorProps) {
  const { messages } = useI18n();
  const h = messages.header;

  if (providers.length === 0 || !activeProvider) {
    return null;
  }

  const modelOptions = availableModels.some((m) => m.id === selectedModel)
    ? availableModels
    : selectedModel
      ? [{ id: selectedModel, name: selectedModel, owned_by: "" }, ...availableModels]
      : availableModels;

  const providerOptions = providers.map((provider) => ({
    value: provider.id,
    label: provider.name,
  }));
  const modelItems = modelOptions.map((model) => ({
    value: model.id,
    label: model.name || model.id,
  }));

  if (variant === "mobile") {
    return (
      <div className="flex flex-col gap-1.5 rounded-xl border border-slate-200/75 bg-white/65 p-2.5 text-xs backdrop-blur-xs sm:flex-row sm:items-center sm:gap-2 md:hidden dark:border-slate-800/80 dark:bg-slate-900/65">
        <div className="sm:min-w-0 sm:flex-1">
          <Dropdown
            variant="boxed"
            size="sm"
            options={providerOptions}
            value={activeProvider.id}
            onChange={onSelectProvider}
            ariaLabel={messages.app.mobileSelectProviderAria}
            leadingIcon={Server}
            iconClassName="text-teal-600 dark:text-teal-400"
            menuWidth="trigger"
            className="w-full"
          />
        </div>

        <div className="flex items-center gap-2 sm:min-w-0 sm:flex-1">
          <div className="min-w-0 flex-1">
            {modelOptions.length > 0 ? (
              <Dropdown
                variant="boxed"
                size="sm"
                options={modelItems}
                value={selectedModel}
                onChange={onSelectModel}
                ariaLabel={messages.app.mobileSelectModelAria}
                leadingIcon={Cpu}
                iconClassName="text-emerald-600 dark:text-emerald-400"
                placeholder={h.selectModelPlaceholder}
                menuWidth="trigger"
                className="w-full"
              />
            ) : (
              <span className="text-slate-400">
                {loadingModels ? h.loadingModels : messages.app.noAvailableModels}
              </span>
            )}
          </div>

          {activeProvider.discover_models && (
            <button
              type="button"
              onClick={onRefreshModels}
              disabled={loadingModels}
              title={h.refreshModelsTitle}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingModels ? "animate-spin" : ""}`} />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="hidden items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50/90 px-2 py-1 md:flex dark:border-slate-700 dark:bg-slate-800/80">
      <Dropdown
        variant="ghost"
        options={providerOptions}
        value={activeProvider.id}
        onChange={onSelectProvider}
        ariaLabel={h.selectProviderAria}
        leadingIcon={Server}
        iconClassName="text-teal-600 dark:text-teal-400"
        title={activeProvider.description || activeProvider.name}
        className="max-w-[180px]"
      />

      <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" />

      <div className="flex items-center gap-1">
        {modelOptions.length > 0 ? (
          <Dropdown
            variant="ghost"
            options={modelItems}
            value={selectedModel}
            onChange={onSelectModel}
            ariaLabel={h.selectModelAria}
            leadingIcon={Cpu}
            iconClassName="text-emerald-600 dark:text-emerald-400"
            placeholder={h.selectModelPlaceholder}
            className="max-w-[230px]"
          />
        ) : (
          <span className="px-1 text-xs text-slate-400">
            {loadingModels ? h.loadingModels : h.noModels}
          </span>
        )}

        {activeProvider.discover_models && (
          <button
            type="button"
            onClick={onRefreshModels}
            disabled={loadingModels}
            title={h.refreshModelsTitle}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingModels ? "animate-spin" : ""}`} />
          </button>
        )}
      </div>
    </div>
  );
}
