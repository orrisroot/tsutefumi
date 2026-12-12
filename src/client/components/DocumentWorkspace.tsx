import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  FileUp,
  Info,
  Loader2,
  MessageSquareText,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS, MAX_TRANSLATED_TEXT_CHARS } from "../../shared/constants.ts";
import { interpolate, useI18n } from "../i18n";
import {
  DOCUMENT_ACCEPT_ATTRIBUTE,
  type DocumentFormat,
  type DocumentTranslationOutput,
  type DocumentTranslationProgress,
  formatFileSize,
  MAX_DOCUMENT_FILE_BYTES,
  type ParsedDocument,
  triggerDocumentDownload,
} from "../utils/documents";
import { formatStaleSettingItems, type StaleSettingKey } from "../utils/translationSettings";
import { ConfirmDeleteBox } from "./ui/ConfirmDeleteBox";
import { buttonClass, iconButtonClass } from "./ui/styles";

export interface DocumentWorkspaceProps {
  doc: ParsedDocument | null;
  isParsing: boolean;
  parseError: string | null;
  isTranslating: boolean;
  progress: DocumentTranslationProgress | null;
  output: DocumentTranslationOutput | null;
  resumableChunks?: number;
  staleSettings: StaleSettingKey[];
  translateError: string | null;
  onSelectFile: (file: File) => void;
  onClearDocument: () => void;
  onTranslateDocument: () => void;
  /** Starting over waits for the user to confirm discarding the saved progress. */
  restartPending?: boolean;
  onConfirmRestart?: () => void;
  onCancelRestart?: () => void;
  onResumeDocument?: () => void;
  onDiscardCheckpoint?: () => void;
  onStopDocumentTranslate: () => void;
  onSendToTextWorkspace: () => void;
}

const FORMAT_BADGES = [
  ".md",
  ".txt",
  ".docx",
  ".pdf",
  ".srt",
  ".vtt",
  ".pptx",
  ".xlsx",
  ".html",
  ".po",
  ".xliff",
] as const;

export const DocumentWorkspace = memo(function DocumentWorkspace({
  doc,
  isParsing,
  parseError,
  isTranslating,
  progress,
  output,
  resumableChunks = 0,
  staleSettings,
  translateError,
  onSelectFile,
  onClearDocument,
  onTranslateDocument,
  restartPending = false,
  onConfirmRestart,
  onCancelRestart,
  onResumeDocument,
  onDiscardCheckpoint,
  onStopDocumentTranslate,
  onSendToTextWorkspace,
}: DocumentWorkspaceProps) {
  const { messages, formatNumber } = useI18n();
  const d = messages.document;
  const w = messages.workspace;
  const hasStaleSettings = Boolean(output) && !isTranslating && staleSettings.length > 0;
  const staleSettingItems = hasStaleSettings
    ? formatStaleSettingItems(
        staleSettings,
        {
          model: w.staleSettingModel,
          sourceLang: w.staleSettingSourceLang,
          targetLang: w.staleSettingTargetLang,
          tone: w.staleSettingTone,
          customInstruction: w.staleSettingCustomInstruction,
          personalization: w.staleSettingPersonalization,
        },
        w.staleSettingsSeparator,
      )
    : "";
  const outputNoteByFormat: Partial<Record<DocumentFormat, string>> = {
    pdf: d.pdfOutputNote,
    docx: d.docxOutputNote,
    pptx: d.pptxOutputNote,
    xlsx: d.xlsxOutputNote,
    html: d.htmlOutputNote,
    po: d.localizationOutputNote,
    xliff: d.localizationOutputNote,
  };
  const outputNote = doc ? outputNoteByFormat[doc.format] : undefined;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  /** The document whose saved progress the user asked to discard, until they confirm. */
  const [confirmDiscardDoc, setConfirmDiscardDoc] = useState<ParsedDocument | null>(null);
  const showResumeBanner = resumableChunks > 0 && !isTranslating && !output;
  const confirmingDiscard =
    showResumeBanner && doc !== null && confirmDiscardDoc === doc && !restartPending;
  const confirmingRestart = showResumeBanner && restartPending;

  // The question lapses with the banner, so it is not asked again when the banner comes back
  useEffect(() => {
    if (!showResumeBanner) setConfirmDiscardDoc(null);
  }, [showResumeBanner]);

  // Only one question about the saved progress at a time: starting over replaces discarding
  useEffect(() => {
    if (restartPending) setConfirmDiscardDoc(null);
  }, [restartPending]);

  const openFilePicker = () => {
    if (isParsing || isTranslating) return;
    fileInputRef.current?.click();
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      onSelectFile(file);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (isParsing || isTranslating) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onSelectFile(file);
    }
  };

  const handleCopyPreview = async () => {
    const textToCopy = output?.previewText || progress?.partialPreview || "";
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard errors
    }
  };

  const progressPercent =
    progress && progress.totalChunks > 0
      ? Math.min(100, Math.round((progress.completedChunks / progress.totalChunks) * 100))
      : 0;

  const activeTranslatedPreview = output?.previewText ?? progress?.partialPreview ?? "";
  const canOpenInTextWorkspace =
    Boolean(doc && output) &&
    (doc?.sourcePreview.length ?? 0) <= MAX_SOURCE_TEXT_CHARS &&
    (output?.previewText.trim().length ?? 0) > 0 &&
    (output?.previewText.length ?? 0) <= MAX_TRANSLATED_TEXT_CHARS;

  return (
    <div className="p-3.5">
      <input
        ref={fileInputRef}
        type="file"
        accept={DOCUMENT_ACCEPT_ATTRIBUTE}
        onChange={handleFileInputChange}
        className="hidden"
      />

      {!doc ? (
        <div className="space-y-3">
          <section
            aria-label={d.dropTitle}
            onDragOver={(e) => {
              e.preventDefault();
              if (!isParsing) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`flex min-h-[clamp(220px,42dvh,300px)] flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-6 text-center transition-colors ${
              isDragging
                ? "border-emerald-400 bg-emerald-50/70 dark:border-emerald-500 dark:bg-emerald-950/35"
                : "border-slate-200/80 bg-slate-50/30 hover:border-emerald-300 dark:border-slate-700/80 dark:bg-slate-950/20 dark:hover:border-emerald-700"
            }`}
          >
            {isParsing ? (
              <div className="flex flex-col items-center gap-2.5">
                <Loader2 className="h-8 w-8 animate-spin text-emerald-500" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {d.parsing}
                </p>
              </div>
            ) : (
              <>
                <div className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-400 dark:ring-emerald-800/60">
                  <FileUp className="h-5 w-5" />
                </div>
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {d.dropTitle}
                </p>
                <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
                  {interpolate(d.dropSubtitle, {
                    maxSize: formatFileSize(MAX_DOCUMENT_FILE_BYTES),
                  })}
                </p>

                <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                  {FORMAT_BADGES.map((ext) => (
                    <span
                      key={ext}
                      className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 font-mono text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    >
                      {ext}
                    </span>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={openFilePicker}
                  className={`${buttonClass("primary", "lg")} mt-4`}
                >
                  <FileUp className="h-3.5 w-3.5" />
                  <span>{d.selectFile}</span>
                </button>
              </>
            )}
          </section>

          {parseError && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{parseError}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {/* Loaded document header & actions */}
          <div className="flex flex-col gap-2.5 rounded-xl border border-slate-200/75 bg-slate-50/40 p-3 md:flex-row md:items-center md:justify-between dark:border-slate-800 dark:bg-slate-950/25">
            <div className="flex min-w-0 items-start gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-400 dark:ring-emerald-800/70">
                <FileText className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {doc.filename}
                  </span>
                  <span className="rounded-md bg-emerald-100/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                    .{doc.format}
                  </span>
                  <span className="text-[11px] text-slate-400 tabular-nums dark:text-slate-500">
                    {formatFileSize(doc.fileSizeBytes)}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="tabular-nums">
                    {interpolate(d.statsChars, { count: formatNumber(doc.stats.sourceChars) })}
                  </span>
                  <span>·</span>
                  <span className="tabular-nums">
                    {interpolate(d.statsChunks, { count: formatNumber(doc.stats.chunkCount) })}
                  </span>
                  {doc.stats.pageCount ? (
                    <>
                      <span>·</span>
                      <span className="tabular-nums">
                        {interpolate(d.statsPages, { count: formatNumber(doc.stats.pageCount) })}
                      </span>
                    </>
                  ) : null}
                  {doc.stats.preservedBlocks ? (
                    <>
                      <span>·</span>
                      <span className="tabular-nums">
                        {interpolate(d.statsPreserved, {
                          count: formatNumber(doc.stats.preservedBlocks),
                        })}
                      </span>
                    </>
                  ) : null}
                </div>
                {outputNote && (
                  <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                    {outputNote}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {!isTranslating && (
                <>
                  <button
                    type="button"
                    onClick={openFilePicker}
                    className={buttonClass("secondary", "md")}
                  >
                    <FileUp className="h-3.5 w-3.5" />
                    <span>{d.changeFile}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onClearDocument}
                    title={d.clearFile}
                    className={iconButtonClass("outline", "md")}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </>
              )}

              {isTranslating ? (
                <button
                  type="button"
                  onClick={onStopDocumentTranslate}
                  className={buttonClass("danger", "lg")}
                >
                  <Square className="h-4 w-4 fill-current" />
                  <span>{d.stopButton}</span>
                </button>
              ) : output ? (
                <>
                  <button
                    type="button"
                    onClick={onTranslateDocument}
                    className={buttonClass(hasStaleSettings ? "warning" : "secondary", "md")}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>{d.retranslateButton}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerDocumentDownload(output)}
                    className={buttonClass("primary", "lg")}
                  >
                    <Download className="h-4 w-4" />
                    <span>{interpolate(d.downloadButton, { ext: output.outputExtension })}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={onTranslateDocument}
                  className={buttonClass("primary", "lg")}
                >
                  <Sparkles className="h-4 w-4" />
                  <span>{d.translateButton}</span>
                </button>
              )}
            </div>
          </div>

          {/* Resumable checkpoint banner */}
          {showResumeBanner && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200/90 bg-teal-50/80 px-3 py-2 text-xs text-teal-900 dark:border-teal-800/70 dark:bg-teal-950/40 dark:text-teal-200"
            >
              <span className="flex min-w-0 items-center gap-1.5 font-medium">
                <Info className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                <span>
                  {interpolate(d.resumeBanner, {
                    completed: formatNumber(resumableChunks),
                    total: formatNumber(doc.stats.chunkCount),
                  })}
                </span>
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {onDiscardCheckpoint && (
                  <button
                    type="button"
                    onClick={() => {
                      onCancelRestart?.();
                      setConfirmDiscardDoc(doc);
                    }}
                    className={buttonClass("secondary", "sm")}
                  >
                    {d.discardCheckpointButton}
                  </button>
                )}
                {onResumeDocument && (
                  <button
                    type="button"
                    onClick={onResumeDocument}
                    className={buttonClass("primary", "sm")}
                  >
                    <Play className="h-3 w-3 fill-current" />
                    <span>{d.resumeButton}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {confirmingRestart && onConfirmRestart && onCancelRestart && (
            <ConfirmDeleteBox
              message={interpolate(d.restartConfirmMessage, {
                completed: formatNumber(resumableChunks),
                total: formatNumber(doc.stats.chunkCount),
              })}
              confirmLabel={d.restartConfirmButton}
              cancelLabel={d.cancelButton}
              onConfirm={onConfirmRestart}
              onCancel={onCancelRestart}
            />
          )}

          {confirmingDiscard && onDiscardCheckpoint && (
            <ConfirmDeleteBox
              message={interpolate(d.discardCheckpointConfirmMessage, {
                completed: formatNumber(resumableChunks),
                total: formatNumber(doc.stats.chunkCount),
              })}
              confirmLabel={d.discardCheckpointConfirmButton}
              cancelLabel={d.cancelButton}
              onConfirm={() => {
                setConfirmDiscardDoc(null);
                onDiscardCheckpoint();
              }}
              onCancel={() => setConfirmDiscardDoc(null)}
            />
          )}

          {/* Chunk progress bar */}
          {(isTranslating || output) && progress && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                  {isTranslating ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-500" />
                      <span>
                        {interpolate(d.progressLabel, {
                          current: Math.min(progress.completedChunks + 1, progress.totalChunks),
                          total: progress.totalChunks,
                        })}
                      </span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                      <span>{d.completedBadge}</span>
                    </>
                  )}
                </span>
                <span className="text-[11px] font-medium text-slate-500 tabular-nums dark:text-slate-400">
                  {progress.completedChunks} / {progress.totalChunks} ({progressPercent}%)
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${output ? 100 : progressPercent}%` }}
                />
              </div>
            </div>
          )}

          {/* Unapplied setting changes notice */}
          {hasStaleSettings && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-1.5 rounded-xl border border-amber-200/90 bg-amber-50/80 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <Info className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                {interpolate(w.staleSettingsNotice, {
                  items: staleSettingItems,
                })}
              </span>
            </div>
          )}

          {/* Error banner */}
          {(parseError || translateError) && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{translateError || parseError}</span>
            </div>
          )}

          {/* Side-by-side Source & Translated Previews */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200/75 bg-white/50 dark:border-slate-800 dark:bg-slate-900/45">
              <div className="flex items-center justify-between border-b border-slate-200/70 bg-slate-50/45 px-3 py-2 text-[11px] font-semibold text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
                <span>{d.sourcePreviewTitle}</span>
                <span className="font-normal text-slate-400 tabular-nums">
                  {interpolate(d.statsChars, { count: formatNumber(doc.sourcePreview.length) })}
                </span>
              </div>
              <pre className="max-h-[clamp(220px,42dvh,340px)] flex-1 overflow-auto p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap text-slate-700 dark:text-slate-200">
                {doc.sourcePreview}
              </pre>
            </div>

            <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200/75 bg-slate-50/30 dark:border-slate-800 dark:bg-slate-950/25">
              <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 bg-slate-50/45 px-3 py-2 text-[11px] font-semibold text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
                <span>{d.translatedPreviewTitle}</span>
                <div className="flex items-center gap-1.5">
                  {canOpenInTextWorkspace && !isTranslating && (
                    <button
                      type="button"
                      onClick={onSendToTextWorkspace}
                      className={buttonClass("ai", "xs")}
                    >
                      <MessageSquareText className="h-3 w-3" />
                      <span>{d.sendToWorkspace}</span>
                    </button>
                  )}
                  {activeTranslatedPreview && (
                    <button
                      type="button"
                      onClick={handleCopyPreview}
                      className={buttonClass("secondary", "xs")}
                    >
                      {copied ? (
                        <>
                          <Check className="h-3 w-3 text-teal-500" />
                          <span className="text-teal-600 dark:text-teal-400">{d.copied}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>{d.copyPreview}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
              {activeTranslatedPreview ? (
                <pre className="max-h-[clamp(220px,42dvh,340px)] flex-1 overflow-auto p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap text-slate-900 dark:text-slate-100">
                  {activeTranslatedPreview}
                  {isTranslating && (
                    <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-emerald-500 align-middle" />
                  )}
                </pre>
              ) : (
                <div className="flex min-h-[180px] flex-1 items-center justify-center p-4 text-center">
                  <p className="max-w-xs text-xs text-slate-400 dark:text-slate-500">
                    {d.emptyOutputHint}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
