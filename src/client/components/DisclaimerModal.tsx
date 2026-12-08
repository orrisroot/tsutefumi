import { AlertTriangle, ShieldAlert, X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { useI18n } from "../i18n";

interface DisclaimerModalProps {
  onClose: () => void;
}

const SECTION_KEYS = ["noWarranty", "liability", "dataPrivacy", "usageRights"] as const;

export function DisclaimerModal({ onClose }: DisclaimerModalProps) {
  const titleId = useId();
  const summaryId = useId();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const { messages } = useI18n();
  const d = messages.disclaimerModal;

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      prevFocused?.focus();
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      {/* Accessible backdrop dismiss layer */}
      <button
        type="button"
        aria-label={d.closeAria}
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs"
      />

      {/* Responsive Modal Container: Bottom-sheet on mobile, centered dialog on desktop */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={summaryId}
        className="relative z-10 flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-slate-200/90 bg-white shadow-2xl sm:max-h-[85dvh] sm:max-w-2xl sm:rounded-2xl sm:border dark:border-slate-700/80 dark:bg-slate-900"
      >
        {/* Mobile grab handle */}
        <div className="flex justify-center pt-2 pb-0.5 sm:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Sticky Modal Header */}
        <div className="shrink-0 border-b border-slate-200/80 px-4 pt-2.5 pb-3 sm:px-5 sm:pt-3.5 dark:border-slate-800">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                id={titleId}
                className="flex items-center gap-2 text-sm font-semibold text-slate-900 sm:text-base dark:text-slate-100"
              >
                <ShieldAlert
                  className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                  aria-hidden="true"
                />
                <span className="truncate">{d.title}</span>
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{d.subtitle}</p>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              aria-label={d.closeAria}
              className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Scrollable Modal Body */}
        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5 sm:py-5">
          <div
            id={summaryId}
            className="flex items-start gap-2.5 rounded-xl border border-amber-200/85 bg-amber-50/80 px-3.5 py-3 text-xs leading-relaxed text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-100"
          >
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden="true"
            />
            <p>{d.summaryBanner}</p>
          </div>

          <div className="space-y-4">
            {SECTION_KEYS.map((sectionKey) => {
              const section = d.sections[sectionKey];
              return (
                <section
                  key={sectionKey}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-3.5 py-3 dark:border-slate-800 dark:bg-slate-950/35"
                >
                  <h3 className="text-xs font-semibold text-slate-900 sm:text-sm dark:text-slate-100">
                    {section.title}
                  </h3>
                  <div className="mt-1.5 space-y-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                    {section.paragraphs.map((paragraph) => (
                      <p key={`${sectionKey}-${paragraph}`}>{paragraph}</p>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </div>

        {/* Sticky Modal Footer */}
        <div className="flex shrink-0 justify-end border-t border-slate-200/80 bg-slate-50/90 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3 dark:border-slate-800 dark:bg-slate-900/95">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-full cursor-pointer items-center justify-center rounded-xl border border-slate-200 bg-white px-5 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500 sm:h-9 sm:w-auto dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {d.closeButton}
          </button>
        </div>
      </div>
    </div>
  );
}
