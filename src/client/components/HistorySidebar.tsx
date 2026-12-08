import {
  Check,
  DatabaseZap,
  Download,
  EyeOff,
  MessageSquare,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { interpolate, useI18n } from "../i18n";
import type {
  HistorySummaryRecord,
  LanguageOption,
  TonePreset,
  TranslationHistoryRecord,
} from "../types";
import {
  buildHistoryExport,
  type HistoryExportFormat,
  triggerFileDownload,
} from "../utils/historyExport";

export interface HistorySidebarProps {
  open: boolean;
  histories: HistorySummaryRecord[];
  total: number;
  loading: boolean;
  selectedHistoryId: string | null;
  searchQuery: string;
  onlyFavorites: boolean;
  privateMode?: boolean;
  usingMemoryFallback?: boolean;
  languages: LanguageOption[];
  tones: TonePreset[];
  onClose: () => void;
  onSearchChange: (q: string) => void;
  onOnlyFavoritesChange: (val: boolean) => void;
  onSelectHistory: (id: string) => void;
  onNewTranslation: () => void;
  onToggleFavorite: (id: string, nextValue: boolean) => void;
  onDeleteHistory: (id: string) => void;
  onClearHistories: (keepFavorites: boolean) => void;
  onFetchFullHistories: () => Promise<TranslationHistoryRecord[]>;
}

export const HistorySidebar = memo(function HistorySidebar({
  open,
  histories,
  total,
  loading,
  selectedHistoryId,
  searchQuery,
  onlyFavorites,
  privateMode = false,
  usingMemoryFallback = false,
  languages,
  tones,
  onClose,
  onSearchChange,
  onOnlyFavoritesChange,
  onSelectHistory,
  onNewTranslation,
  onToggleFavorite,
  onDeleteHistory,
  onClearHistories,
  onFetchFullHistories,
}: HistorySidebarProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportedLabel, setExportedLabel] = useState<string | null>(null);
  const exportTimerRef = useRef<number | null>(null);
  const { messages, formatNumber, formatRelativeTime, localizeLanguageShort, localizeToneLabel } =
    useI18n();
  const hs = messages.history;

  useEffect(() => {
    return () => {
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
    };
  }, []);

  const handleExport = async (format: HistoryExportFormat) => {
    if (histories.length === 0) return;
    try {
      const fullRecords = await onFetchFullHistories();
      if (fullRecords.length === 0) return;
      const payload = buildHistoryExport(fullRecords, format, { favoritesOnly: onlyFavorites });
      triggerFileDownload(payload);
      setExportMenuOpen(false);
      const label =
        format === "json"
          ? hs.exportFormatJson
          : format === "csv"
            ? hs.exportFormatCsv
            : hs.exportFormatMarkdown;
      setExportedLabel(label);
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
      exportTimerRef.current = window.setTimeout(() => {
        setExportedLabel(null);
        exportTimerRef.current = null;
      }, 2000);
    } catch {
      // Ignore unexpected browser storage errors during export
    }
  };

  const langLabel = (code: string) =>
    localizeLanguageShort(code, languages.find((l) => l.code === code)?.label);

  const toneLabel = (toneId: string) =>
    localizeToneLabel(toneId, tones.find((t) => t.id === toneId)?.label);

  if (!open) return null;

  return (
    <>
      {/* Mobile backdrop */}
      <button
        type="button"
        aria-label={hs.closePanelAria}
        className="fixed inset-0 z-30 bg-slate-900/35 backdrop-blur-[1px] lg:hidden"
        onClick={onClose}
      />

      <aside className="fixed inset-y-0 left-0 z-40 flex w-80 max-w-[85vw] flex-col border-r border-slate-200/70 bg-white/92 shadow-xl backdrop-blur-md lg:sticky lg:top-12 lg:bottom-auto lg:z-20 lg:h-[calc(100dvh-3rem)] lg:w-76 lg:shrink-0 lg:self-start lg:bg-white/72 lg:shadow-none dark:border-slate-800/80 dark:bg-slate-900/92 dark:lg:bg-slate-900/72">
        {/* Top bar */}
        <div className="flex items-center justify-between border-b border-slate-200/80 px-3 py-2.5 dark:border-slate-800">
          <div>
            <h2 className="text-xs font-semibold tracking-wide text-slate-700 dark:text-slate-200">
              {hs.title}
            </h2>
            <p className="text-[11px] text-slate-400 dark:text-slate-500">
              {interpolate(hs.savedInBrowser, { count: formatNumber(total) })}
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onNewTranslation}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-emerald-700"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{hs.newButton}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={hs.closePanelAria}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 lg:hidden dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Search & Filter */}
        <div className="space-y-1.5 border-b border-slate-200/70 p-2.5 dark:border-slate-800">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={hs.searchPlaceholder}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-7 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-emerald-400 focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:bg-slate-900"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-0.5 text-xs dark:bg-slate-800">
            <button
              type="button"
              onClick={() => onOnlyFavoritesChange(false)}
              className={`rounded-md py-1 font-medium transition-colors ${
                !onlyFavorites
                  ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-slate-50"
                  : "text-slate-500 hover:text-slate-700 dark:text-slate-400"
              }`}
            >
              {hs.filterAll}
            </button>
            <button
              type="button"
              onClick={() => onOnlyFavoritesChange(true)}
              className={`inline-flex items-center justify-center gap-1 rounded-md py-1 font-medium transition-colors ${
                onlyFavorites
                  ? "bg-white text-amber-600 shadow-2xs dark:bg-slate-700 dark:text-amber-400"
                  : "text-slate-500 hover:text-slate-700 dark:text-slate-400"
              }`}
            >
              <Star className="h-3 w-3" />
              <span>{hs.filterFavorites}</span>
            </button>
          </div>
        </div>

        {/* Private Mode / Memory Fallback Notices */}
        {(privateMode || usingMemoryFallback) && (
          <div className="space-y-1.5 border-b border-slate-200/70 px-2.5 py-2 dark:border-slate-800">
            {privateMode && (
              <div
                role="status"
                className="flex items-start gap-1.5 rounded-lg border border-amber-200/90 bg-amber-50/85 px-2.5 py-1.5 text-[11px] leading-snug text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200"
              >
                <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{hs.privateModeBanner}</span>
              </div>
            )}
            {usingMemoryFallback && (
              <div
                role="status"
                className="flex items-start gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] leading-snug text-slate-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300"
              >
                <DatabaseZap className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{hs.memoryFallbackNotice}</span>
              </div>
            )}
          </div>
        )}

        {/* History list */}
        <div className="flex-1 overflow-y-auto p-2.5">
          {loading && histories.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">{hs.loading}</div>
          ) : histories.length === 0 ? (
            <div className="px-4 py-12 text-center">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {onlyFavorites ? hs.emptyFavorites : searchQuery ? hs.emptySearch : hs.emptyAll}
              </p>
              <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">{hs.emptyHint}</p>
            </div>
          ) : (
            <ul className="space-y-1.5">
              {histories.map((item) => {
                const isSelected = item.id === selectedHistoryId;
                return (
                  <li key={item.id}>
                    <div
                      className={`group relative rounded-xl border transition-all ${
                        isSelected
                          ? "border-emerald-400 bg-emerald-50/75 shadow-xs dark:border-emerald-500/80 dark:bg-emerald-950/45"
                          : "border-slate-200/80 bg-white/80 hover:border-slate-300 hover:bg-white/95 dark:border-slate-800 dark:bg-slate-900/60 dark:hover:border-slate-700 dark:hover:bg-slate-800/75"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectHistory(item.id)}
                        className="block w-full cursor-pointer rounded-xl p-2.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
                      >
                        <div className="mb-1 flex flex-wrap items-center gap-1 pr-12">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {langLabel(item.source_lang)} → {langLabel(item.target_lang)}
                          </span>
                          {item.tone !== "standard" && (
                            <span className="rounded bg-emerald-100/80 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300">
                              {toneLabel(item.tone)}
                            </span>
                          )}
                          {item.qa_count > 0 && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-teal-100/80 px-1.5 py-0.5 text-[10px] font-medium text-teal-700 dark:bg-teal-900/50 dark:text-teal-300">
                              <MessageSquare className="h-2.5 w-2.5" />
                              {item.qa_count}
                            </span>
                          )}
                        </div>

                        <p className="line-clamp-2 text-xs font-medium text-slate-800 dark:text-slate-100">
                          {item.source_preview}
                        </p>
                        <p className="mt-1 line-clamp-2 text-[11px] text-slate-500 dark:text-slate-400">
                          {item.translated_preview}
                        </p>

                        <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-400 dark:text-slate-500">
                          <span className="max-w-[140px] truncate">
                            {item.model_name || item.provider_name}
                          </span>
                          <span className="shrink-0">{formatRelativeTime(item.updated_at)}</span>
                        </div>
                      </button>

                      <div className="absolute top-2 right-2 flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => onToggleFavorite(item.id, !item.is_favorite)}
                          title={item.is_favorite ? hs.removeFavoriteTitle : hs.addFavoriteTitle}
                          className={`rounded p-1 transition-colors ${
                            item.is_favorite
                              ? "text-amber-500 hover:text-amber-600"
                              : "text-slate-300 hover:text-amber-500 dark:text-slate-600"
                          }`}
                        >
                          <Star
                            className="h-3.5 w-3.5"
                            fill={item.is_favorite ? "currentColor" : "none"}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteHistory(item.id)}
                          title={hs.deleteTitle}
                          className="rounded p-1 text-slate-300 opacity-0 transition-opacity group-hover:opacity-100 hover:text-rose-500 focus:opacity-100 dark:text-slate-600 dark:hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer export & clear actions */}
        {histories.length > 0 && (
          <div className="space-y-2 border-t border-slate-200/80 p-2.5 dark:border-slate-800">
            {exportMenuOpen && (
              <div className="space-y-1.5 rounded-lg border border-slate-200/80 bg-slate-50/90 p-2 dark:border-slate-700/80 dark:bg-slate-800/75">
                <p className="text-center text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  {interpolate(hs.exportTitle, { count: formatNumber(histories.length) })}
                </p>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleExport("json")}
                    className="rounded-md border border-slate-200 bg-white py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50/70 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-emerald-600 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-300"
                  >
                    {hs.exportFormatJson}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExport("csv")}
                    className="rounded-md border border-slate-200 bg-white py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50/70 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-emerald-600 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-300"
                  >
                    {hs.exportFormatCsv}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExport("markdown")}
                    className="rounded-md border border-slate-200 bg-white py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50/70 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-emerald-600 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-300"
                  >
                    {hs.exportFormatMarkdown}
                  </button>
                </div>
              </div>
            )}

            {!confirmClear ? (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClear(false);
                    setExportMenuOpen((prev) => !prev);
                  }}
                  title={interpolate(hs.exportTitle, { count: formatNumber(histories.length) })}
                  className={`flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs transition-colors ${
                    exportedLabel
                      ? "border-teal-200 bg-teal-50/80 text-teal-700 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-300"
                      : exportMenuOpen
                        ? "border-emerald-300 bg-emerald-50/80 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                        : "border-slate-200 text-slate-600 hover:border-emerald-200 hover:bg-emerald-50/60 hover:text-emerald-700 dark:border-slate-800 dark:text-slate-300 dark:hover:border-emerald-800 dark:hover:bg-emerald-950/30 dark:hover:text-emerald-300"
                  }`}
                >
                  {exportedLabel ? (
                    <>
                      <Check className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        {interpolate(hs.exportDone, { format: exportedLabel })}
                      </span>
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5 shrink-0" />
                      <span>{hs.exportButton}</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    setConfirmClear(true);
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 py-1.5 text-xs text-slate-500 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-800 dark:text-slate-400 dark:hover:border-rose-900 dark:hover:bg-rose-950/30 dark:hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{hs.cleanUpButton}</span>
                </button>
              </div>
            ) : (
              <div className="space-y-1.5 rounded-lg bg-rose-50/80 p-2 dark:bg-rose-950/30">
                <p className="text-center text-[11px] font-medium text-rose-700 dark:text-rose-300">
                  {hs.confirmClearMessage}
                </p>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onClearHistories(true);
                      setConfirmClear(false);
                    }}
                    className="flex-1 rounded-md bg-rose-600 py-1 text-[11px] font-medium text-white hover:bg-rose-700"
                  >
                    {hs.confirmDelete}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="flex-1 rounded-md border border-slate-200 bg-white py-1 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  >
                    {hs.cancel}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </aside>
    </>
  );
});
