import { AlertTriangle, ShieldAlert } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { useI18n } from "../i18n";
import { MODAL_BODY_CLASS, ModalFooter, ModalFrame, ModalHeader } from "./ui/Modal";
import { buttonClass } from "./ui/styles";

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
    <ModalFrame
      titleId={titleId}
      describedById={summaryId}
      closeLabel={d.closeAria}
      onClose={onClose}
      width="md"
    >
      <ModalHeader
        titleId={titleId}
        icon={
          <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        }
        title={d.title}
        subtitle={d.subtitle}
        closeLabel={d.closeAria}
        onClose={onClose}
        closeButtonRef={closeButtonRef}
      />

      {/* Scrollable Modal Body */}
      <div className={`${MODAL_BODY_CLASS} space-y-4`}>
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

      <ModalFooter className="flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className={`${buttonClass("secondary", "md")} w-full sm:w-auto`}
        >
          {d.closeButton}
        </button>
      </ModalFooter>
    </ModalFrame>
  );
}
