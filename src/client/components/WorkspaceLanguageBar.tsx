import { ArrowLeftRight, FileText, Languages } from "lucide-react";
import { useRef } from "react";
import { useLanguageBarLayout } from "../hooks/useLanguageBarLayout";
import { useI18n } from "../i18n";
import { Dropdown } from "./Dropdown";
import type { WorkspaceLanguageProps, WorkspaceMode } from "./TranslatorWorkspace";
import { ModelBadge } from "./ui/ModelBadge";

const QUICK_SOURCE_CODES = ["auto", "ja", "en"];
const QUICK_TARGET_CODES = ["ja", "en"];

export interface WorkspaceLanguageBarProps {
  workspaceMode: WorkspaceMode;
  onWorkspaceModeChange: (mode: WorkspaceMode) => void;
  languages: WorkspaceLanguageProps;
  /** A translation is running: the mode and the language direction stay as they are. */
  busy: boolean;
  /** Model of the shown result, badged in document mode on wide screens. */
  activeModelLabel: string;
}

/**
 * The bar above the workspace: text/document mode, source language, swap, target language.
 * Wide screens show the common languages as buttons; narrow ones a dropdown each.
 */
export function WorkspaceLanguageBar({
  workspaceMode,
  onWorkspaceModeChange,
  languages,
  busy,
  activeModelLabel,
}: WorkspaceLanguageBarProps) {
  const modeSwitcherRef = useRef<HTMLDivElement | null>(null);
  const sourcePickerRef = useRef<HTMLDivElement | null>(null);
  const targetCellRef = useRef<HTMLDivElement | null>(null);
  const { messages } = useI18n();
  const w = messages.workspace;
  const modeLabel = workspaceMode === "document" ? w.modeDocument : w.modeText;
  const barLayout = useLanguageBarLayout(
    modeSwitcherRef,
    sourcePickerRef,
    targetCellRef,
    modeLabel,
  );
  const barStacked = barLayout === "stacked";

  const quickSourceLangs = languages.sourceOptions.filter((l) =>
    QUICK_SOURCE_CODES.includes(l.code),
  );
  const extraSourceLangs = languages.sourceOptions.filter(
    (l) => !QUICK_SOURCE_CODES.includes(l.code),
  );

  const quickTargetLangs = languages.targetOptions.filter((l) =>
    QUICK_TARGET_CODES.includes(l.code),
  );
  const extraTargetLangs = languages.targetOptions.filter(
    (l) => !QUICK_TARGET_CODES.includes(l.code),
  );

  return (
    <div className="@container border-b border-slate-200/70 bg-slate-50/35 dark:border-slate-800/80 dark:bg-slate-900/35">
      {/* "mode + source | ⇄ | target": the source and target cells are equally wide, so ⇄
          stays at the centre (over the pane divider once the panes sit side by side); the
          source starts the row and the target ends it at every width. When narrow, the mode
          switcher is labelled if that fits and an icon otherwise; when even the icon does not
          fit, it moves to a row of its own, labelled (see useLanguageBarLayout). */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-2 px-3 py-2 @[660px]:gap-y-0">
        {/* Left: Mode selector + Source language (when stacked, its children are placed in the
            grid directly) */}
        <div
          className={`${barStacked ? "contents" : "col-start-1 row-start-1 flex min-w-0 items-center gap-x-2"} @[660px]:flex @[660px]:min-w-0 @[660px]:flex-wrap @[660px]:items-center @[660px]:gap-x-2 @[660px]:gap-y-1.5`}
        >
          <div
            ref={modeSwitcherRef}
            className={`flex shrink-0 ${barStacked ? "col-span-full row-start-1 justify-self-start" : ""}`}
          >
            <Dropdown
              options={[
                { value: "text", label: w.modeText, icon: Languages },
                { value: "document", label: w.modeDocument, icon: FileText },
              ]}
              value={workspaceMode}
              onChange={(next) => onWorkspaceModeChange(next as WorkspaceMode)}
              ariaLabel={w.modeSwitcherAria}
              title={modeLabel}
              disabled={busy}
              labelClassName={barLayout === "compactRow" ? "sr-only @[660px]:not-sr-only" : ""}
              chevronClassName={barLayout === "compactRow" ? "hidden @[660px]:inline" : ""}
            />
          </div>

          <span
            aria-hidden="true"
            className={`${barStacked ? "hidden" : "inline-block"} h-4 w-px shrink-0 bg-slate-200/90 @[660px]:inline-block dark:bg-slate-700`}
          />

          <div
            ref={sourcePickerRef}
            className={`flex max-w-[min(160px,100%)] min-w-0 shrink-0 ${barStacked ? "col-start-1 row-start-2 justify-self-start" : ""} @[1056px]:hidden`}
          >
            <Dropdown
              options={languages.sourceOptions.map((lang) => ({
                value: lang.code,
                label: lang.label,
              }))}
              value={languages.sourceLang}
              onChange={languages.onSourceChange}
              ariaLabel={w.sourceLanguageAria}
              className="max-w-full"
            />
          </div>

          <div className="hidden min-w-0 flex-wrap items-center gap-1 @[1056px]:flex">
            {quickSourceLangs.map((lang) => (
              <button
                key={lang.code}
                type="button"
                onClick={() => languages.onSourceChange(lang.code)}
                className={`rounded-lg px-1.5 py-1 text-xs font-medium transition-colors ${
                  languages.sourceLang === lang.code
                    ? "bg-white text-emerald-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-emerald-300 dark:ring-slate-700"
                    : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                }`}
              >
                {lang.label}
              </button>
            ))}
            {extraSourceLangs.length > 0 && (
              <Dropdown
                options={extraSourceLangs.map((lang) => ({
                  value: lang.code,
                  label: lang.label,
                }))}
                value={
                  extraSourceLangs.some((l) => l.code === languages.sourceLang)
                    ? languages.sourceLang
                    : ""
                }
                onChange={languages.onSourceChange}
                ariaLabel={w.moreSourceLanguagesAria}
                placeholder={w.moreOption}
                className="max-w-[160px]"
              />
            )}
          </div>
        </div>

        {/* Center: Swap button */}
        <div
          className={`flex justify-center ${barStacked ? "row-start-2" : ""} @[660px]:row-start-1`}
        >
          <button
            type="button"
            onClick={languages.onSwap}
            disabled={busy}
            title={w.swapLanguagesTitle}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition-all hover:border-emerald-300 hover:text-emerald-600 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-emerald-500 dark:hover:text-emerald-300"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Right: Target language (+ active model badge in document mode on wide screens) */}
        <div
          ref={targetCellRef}
          className={`flex min-w-0 flex-wrap items-center justify-end gap-1 ${barStacked ? "row-start-2" : ""} @[660px]:row-start-1`}
        >
          <Dropdown
            options={languages.targetOptions.map((lang) => ({
              value: lang.code,
              label: lang.label,
            }))}
            value={languages.targetLang}
            onChange={languages.onTargetChange}
            ariaLabel={w.targetLanguageAria}
            align="auto"
            className="max-w-[min(160px,100%)] @[660px]:shrink-0 @[1056px]:hidden"
          />

          <div className="hidden min-w-0 flex-wrap items-center gap-1 @[1056px]:flex">
            {quickTargetLangs.map((lang) => (
              <button
                key={lang.code}
                type="button"
                onClick={() => languages.onTargetChange(lang.code)}
                className={`rounded-lg px-1.5 py-1 text-xs font-medium transition-colors ${
                  languages.targetLang === lang.code
                    ? "bg-white text-emerald-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-emerald-300 dark:ring-slate-700"
                    : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                }`}
              >
                {lang.label}
              </button>
            ))}
            {extraTargetLangs.length > 0 && (
              <Dropdown
                options={extraTargetLangs.map((lang) => ({
                  value: lang.code,
                  label: lang.label,
                }))}
                value={
                  extraTargetLangs.some((l) => l.code === languages.targetLang)
                    ? languages.targetLang
                    : ""
                }
                onChange={languages.onTargetChange}
                ariaLabel={w.moreTargetLanguagesAria}
                placeholder={w.moreOption}
                align="auto"
                className="max-w-[160px]"
              />
            )}
          </div>
          {activeModelLabel && workspaceMode === "document" && (
            <ModelBadge label={activeModelLabel} className="ml-1 @max-6xl:hidden" />
          )}
        </div>
      </div>
    </div>
  );
}
