import { type KeyboardEvent, useEffect, useRef } from "react";
import { isImeKeyEvent } from "../../utils/ime";
import { buttonClass, DANGER_BOX_CLASS } from "./styles";

export interface ConfirmDeleteBoxProps {
  /** The question, naming what goes. */
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  className?: string;
}

/**
 * The inline question asked before one item is deleted. Focus moves to Cancel, so a stray Enter
 * keeps the item; cancelling, by the button or Escape, hands focus back to the control that had it,
 * usually the item's delete button. Escape is consumed here, so it does not also close a dialog.
 */
export function ConfirmDeleteBox({
  message,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  className = "",
}: ConfirmDeleteBoxProps) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const active = document.activeElement;
    returnFocusRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null;
    cancelRef.current?.focus();
  }, []);

  const cancel = () => {
    onCancel();
    const target = returnFocusRef.current;
    if (target?.isConnected) target.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Escape" || isImeKeyEvent(event.nativeEvent)) return;
    event.preventDefault();
    cancel();
  };

  return (
    <div role="alert" className={`${DANGER_BOX_CLASS} ${className}`}>
      <span className="min-w-0 wrap-anywhere">{message}</span>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onConfirm}
          onKeyDown={handleKeyDown}
          className={buttonClass("danger", "sm")}
        >
          {confirmLabel}
        </button>
        <button
          ref={cancelRef}
          type="button"
          onClick={cancel}
          onKeyDown={handleKeyDown}
          className={buttonClass("secondary", "sm")}
        >
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}
