import { EyeOff, Globe, History, Moon, SlidersHorizontal, Sun } from "lucide-react";
import { memo } from "react";
import { interpolate, type Locale, SUPPORTED_LOCALES, useI18n } from "../i18n";
import type { LLMProvider, ModelInfo } from "../types";
import { Dropdown } from "./Dropdown";
import { ProviderModelSelector } from "./ProviderModelSelector";

export interface HeaderProps {
  providers: LLMProvider[];
  activeProvider: LLMProvider | null;
  selectedModel: string;
  availableModels: ModelInfo[];
  loadingModels: boolean;
  sidebarOpen: boolean;
  darkMode: boolean;
  privateMode: boolean;
  personalizationEnabled?: boolean;
  personalizationActiveCount?: number;
  onToggleSidebar: () => void;
  onToggleDarkMode: () => void;
  onTogglePrivateMode: () => void;
  onOpenPersonalization?: () => void;
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (model: string) => void;
  onRefreshModels: () => void;
}

export const Header = memo(function Header({
  providers,
  activeProvider,
  selectedModel,
  availableModels,
  loadingModels,
  sidebarOpen,
  darkMode,
  privateMode,
  personalizationEnabled = true,
  personalizationActiveCount = 0,
  onToggleSidebar,
  onToggleDarkMode,
  onTogglePrivateMode,
  onOpenPersonalization,
  onSelectProvider,
  onSelectModel,
  onRefreshModels,
}: HeaderProps) {
  const { locale, setLocale, messages } = useI18n();
  const h = messages.header;

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/75 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-900/75">
      <div className="flex h-12 w-full items-center justify-between gap-2 px-4 sm:gap-3 sm:px-6 lg:px-8 2xl:px-10">
        {/* Left: Sidebar toggle & brand */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarOpen ? h.closeHistory : h.openHistory}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
              sidebarOpen
                ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
            }`}
          >
            <History className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-2">
            <img
              src={`${import.meta.env.BASE_URL}favicon.svg`}
              alt=""
              aria-hidden="true"
              width={28}
              height={28}
              className="h-7 w-7 shrink-0 rounded-[6px] shadow-xs"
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

        {/* Right: Provider & model selector + private mode + language + theme */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          <ProviderModelSelector
            variant="desktop"
            providers={providers}
            activeProvider={activeProvider}
            selectedModel={selectedModel}
            availableModels={availableModels}
            loadingModels={loadingModels}
            onSelectProvider={onSelectProvider}
            onSelectModel={onSelectModel}
            onRefreshModels={onRefreshModels}
          />

          {onOpenPersonalization && (
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={onOpenPersonalization}
              aria-label={
                privateMode
                  ? h.personalizationTitlePrivate
                  : personalizationEnabled
                    ? interpolate(h.personalizationTitle, {
                        count: personalizationActiveCount,
                      })
                    : h.personalizationTitleOff
              }
              title={
                privateMode
                  ? h.personalizationTitlePrivate
                  : personalizationEnabled
                    ? interpolate(h.personalizationTitle, {
                        count: personalizationActiveCount,
                      })
                    : h.personalizationTitleOff
              }
              className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors ${
                !privateMode && personalizationEnabled && personalizationActiveCount > 0
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/70 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              {!privateMode && personalizationEnabled && personalizationActiveCount > 0 && (
                <span className="rounded-full bg-emerald-600/15 px-1.5 py-0.25 text-[10px] font-semibold tabular-nums dark:bg-emerald-400/20">
                  {personalizationActiveCount}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onTogglePrivateMode}
            aria-pressed={privateMode}
            aria-label={privateMode ? h.privateModeDisable : h.privateModeEnable}
            title={privateMode ? h.privateModeDisable : h.privateModeEnable}
            className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors ${
              privateMode
                ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100/80 dark:border-amber-700/80 dark:bg-amber-950/60 dark:text-amber-200 dark:hover:bg-amber-900/50"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
            }`}
          >
            <EyeOff className="h-3.5 w-3.5 shrink-0" />
            {privateMode && <span className="hidden sm:inline">{h.privateModeBadge}</span>}
          </button>

          <Dropdown
            variant="boxed"
            size="sm"
            options={SUPPORTED_LOCALES.map((item) => ({
              value: item.code,
              label: item.label,
            }))}
            value={locale}
            onChange={(next) => setLocale(next as Locale)}
            ariaLabel={h.languageSwitcherAria}
            leadingIcon={Globe}
            align="end"
            labelClassName="hidden min-[370px]:inline"
          />

          <button
            type="button"
            onClick={onToggleDarkMode}
            title={darkMode ? h.switchToLightMode : h.switchToDarkMode}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </header>
  );
});
