import { Cpu, Globe, History, Moon, RefreshCw, Server, Sun } from "lucide-react";
import { type Locale, SUPPORTED_LOCALES, useI18n } from "../i18n";
import type { LLMProvider, ModelInfo } from "../types";

interface HeaderProps {
  providers: LLMProvider[];
  activeProvider: LLMProvider | null;
  selectedModel: string;
  availableModels: ModelInfo[];
  loadingModels: boolean;
  sidebarOpen: boolean;
  darkMode: boolean;
  onToggleSidebar: () => void;
  onToggleDarkMode: () => void;
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (model: string) => void;
  onRefreshModels: () => void;
}

export function Header({
  providers,
  activeProvider,
  selectedModel,
  availableModels,
  loadingModels,
  sidebarOpen,
  darkMode,
  onToggleSidebar,
  onToggleDarkMode,
  onSelectProvider,
  onSelectModel,
  onRefreshModels,
}: HeaderProps) {
  const { locale, setLocale, messages } = useI18n();
  const h = messages.header;

  const modelOptions = availableModels.some((m) => m.id === selectedModel)
    ? availableModels
    : selectedModel
      ? [{ id: selectedModel, owned_by: "" }, ...availableModels]
      : availableModels;

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/75 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-900/75">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-3 px-4">
        {/* Left: Sidebar toggle & brand */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarOpen ? h.closeHistory : h.openHistory}
            className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border transition-colors ${
              sidebarOpen
                ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
            }`}
          >
            <History className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-2">
            <img
              src="/favicon.svg"
              alt=""
              aria-hidden="true"
              width={32}
              height={32}
              className="h-8 w-8 shrink-0 rounded-[7px] shadow-xs"
            />
            <div className="leading-tight">
              <h1 className="text-sm font-bold tracking-tight text-slate-900 dark:text-slate-50">
                TsuteFumi
              </h1>
              <p className="hidden text-[10px] font-medium text-slate-500 sm:block dark:text-slate-400">
                {h.tagline}
              </p>
            </div>
          </div>
        </div>

        {/* Right: Provider & model selector (backend-configured) + language + theme */}
        <div className="flex items-center gap-2">
          {providers.length > 0 && activeProvider ? (
            <div className="hidden items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50/90 px-2 py-1 md:flex dark:border-slate-700 dark:bg-slate-800/80">
              <div
                className="flex items-center gap-1.5"
                title={activeProvider.description || activeProvider.name}
              >
                <Server className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                <select
                  aria-label={h.selectProviderAria}
                  value={activeProvider.id}
                  onChange={(e) => onSelectProvider(e.target.value)}
                  className="max-w-[180px] cursor-pointer bg-transparent text-xs font-semibold text-slate-800 focus:outline-none dark:text-slate-100"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id} className="bg-white dark:bg-slate-800">
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" />

              <div className="flex items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                {modelOptions.length > 0 ? (
                  <select
                    aria-label={h.selectModelAria}
                    value={selectedModel}
                    onChange={(e) => onSelectModel(e.target.value)}
                    className="max-w-[230px] cursor-pointer bg-transparent text-xs text-slate-700 focus:outline-none dark:text-slate-200"
                  >
                    {!selectedModel && (
                      <option value="" className="bg-white dark:bg-slate-800">
                        {h.selectModelPlaceholder}
                      </option>
                    )}
                    {modelOptions.map((m) => (
                      <option key={m.id} value={m.id} className="bg-white dark:bg-slate-800">
                        {m.id}
                      </option>
                    ))}
                  </select>
                ) : activeProvider.allow_custom_model ? (
                  <input
                    type="text"
                    value={selectedModel}
                    onChange={(e) => onSelectModel(e.target.value)}
                    placeholder={h.customModelPlaceholder}
                    className="w-40 bg-transparent px-1 text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none dark:text-slate-200"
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
          ) : null}

          <div className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700">
            <Globe className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
            <select
              aria-label={h.languageSwitcherAria}
              value={locale}
              onChange={(e) => setLocale(e.target.value as Locale)}
              className="cursor-pointer bg-transparent text-xs font-medium text-slate-700 focus:outline-none dark:text-slate-200"
            >
              {SUPPORTED_LOCALES.map((item) => (
                <option key={item.code} value={item.code} className="bg-white dark:bg-slate-800">
                  {item.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={onToggleDarkMode}
            title={darkMode ? h.switchToLightMode : h.switchToDarkMode}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </header>
  );
}
