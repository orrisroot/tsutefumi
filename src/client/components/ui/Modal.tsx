import { X } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { iconButtonClass } from "./styles";
import { useModalDialog } from "./useModalDialog";

interface ModalFrameProps {
  titleId: string;
  describedById?: string;
  /** Accessible name of the backdrop, which closes the dialog when clicked. */
  closeLabel: string;
  onClose: () => void;
  /** md: reading dialogs; lg: dialogs with forms or editors. */
  width?: "md" | "lg";
  children: ReactNode;
}

/**
 * Backdrop and dialog box: full screen on phones, a centered card from 640px up. Also provides
 * the modal behaviour (scroll lock, Escape, focus trap and focus return; see useModalDialog).
 */
export function ModalFrame({
  titleId,
  describedById,
  closeLabel,
  onClose,
  width = "lg",
  children,
}: ModalFrameProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalDialog(dialogRef, onClose);

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center sm:items-center sm:p-4">
      <button
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
        tabIndex={-1}
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedById}
        tabIndex={-1}
        className={`relative z-10 flex outline-none h-dvh max-h-dvh w-full flex-col overflow-hidden bg-white sm:h-auto sm:max-h-[88dvh] sm:rounded-2xl sm:border sm:border-slate-200/90 sm:shadow-2xl dark:bg-slate-900 sm:dark:border-slate-700/80 ${
          width === "md" ? "sm:max-w-2xl" : "sm:max-w-3xl"
        }`}
      >
        {children}
      </div>
    </div>
  );
}

interface ModalHeaderProps {
  titleId: string;
  icon: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  closeLabel: string;
  onClose: () => void;
  /** Shown under the title row, e.g. tabs. */
  children?: ReactNode;
}

export function ModalHeader({
  titleId,
  icon,
  title,
  subtitle,
  closeLabel,
  onClose,
  children,
}: ModalHeaderProps) {
  return (
    <div className="shrink-0 border-b border-slate-200/80 px-4 py-3 sm:px-5 dark:border-slate-800">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id={titleId}
            className="flex items-start gap-2 text-sm font-semibold text-slate-900 sm:text-base dark:text-slate-100"
          >
            <span className="flex h-5 shrink-0 items-center sm:h-6">{icon}</span>
            <span className="min-w-0">{title}</span>
          </h2>
          {subtitle && (
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          className={iconButtonClass("ghost", "md")}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {children}
    </div>
  );
}

/** Scrolling area between the header and the footer. */
export const MODAL_BODY_CLASS = "flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5";

export function ModalFooter({
  className = "",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`shrink-0 border-t border-slate-200/80 bg-slate-50/90 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3 dark:border-slate-800 dark:bg-slate-900/95 ${className}`}
    >
      {children}
    </div>
  );
}
