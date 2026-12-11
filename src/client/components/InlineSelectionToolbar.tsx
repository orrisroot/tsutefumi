import { BookmarkPlus, BookOpen, MessageSquarePlus, Sparkles } from "lucide-react";
import { type RefObject, useCallback, useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { buildSelectionPrompt, normalizeSelectedExcerpt } from "../utils/inlineSelection";

interface SelectionToolbarState {
  text: string;
  top: number;
  left: number;
  placement: "above" | "below";
}

export interface InlineSelectionToolbarProps {
  areaRef: RefObject<HTMLDivElement | null>;
  textRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  onAskSelection: (question: string) => void;
  onPrefillSelectionQA: (prefix: string) => void;
  onRememberSelection?: (excerpt: string) => void;
}

export function InlineSelectionToolbar({
  areaRef,
  textRef,
  enabled,
  onAskSelection,
  onPrefillSelectionQA,
  onRememberSelection,
}: InlineSelectionToolbarProps) {
  const [selectionToolbar, setSelectionToolbar] = useState<SelectionToolbarState | null>(null);
  const { messages } = useI18n();
  const w = messages.workspace;

  const updateSelectionToolbar = useCallback(() => {
    if (!enabled) {
      setSelectionToolbar(null);
      return;
    }

    const areaEl = areaRef.current;
    const textEl = textRef.current;
    if (!areaEl || !textEl) {
      setSelectionToolbar(null);
      return;
    }

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelectionToolbar(null);
      return;
    }

    const { anchorNode, focusNode } = selection;
    if (!anchorNode || !focusNode || !textEl.contains(anchorNode) || !textEl.contains(focusNode)) {
      setSelectionToolbar(null);
      return;
    }

    const normalized = normalizeSelectedExcerpt(selection.toString());
    if (!normalized) {
      setSelectionToolbar(null);
      return;
    }

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionToolbar(null);
      return;
    }

    const areaRect = areaEl.getBoundingClientRect();
    const relTop = rect.top - areaRect.top;
    const relBottom = rect.bottom - areaRect.top;
    const centerX = rect.left - areaRect.left + rect.width / 2;
    const halfMargin = Math.min(130, areaRect.width / 2);
    const clampedLeft = Math.max(halfMargin, Math.min(areaRect.width - halfMargin, centerX));
    const placement: "above" | "below" = relTop >= 44 ? "above" : "below";

    setSelectionToolbar({
      text: normalized,
      top: placement === "above" ? relTop - 8 : relBottom + 8,
      left: clampedLeft,
      placement,
    });
  }, [areaRef, textRef, enabled]);

  useEffect(() => {
    if (!enabled) {
      setSelectionToolbar(null);
      return;
    }

    let selectionTimer: number | null = null;

    const handleSelectionChange = () => {
      if (selectionTimer !== null) {
        window.clearTimeout(selectionTimer);
      }
      const textEl = textRef.current;
      const selection = window.getSelection();
      if (
        !selection ||
        selection.isCollapsed ||
        !textEl ||
        !selection.anchorNode ||
        !textEl.contains(selection.anchorNode)
      ) {
        setSelectionToolbar(null);
        return;
      }
      selectionTimer = window.setTimeout(() => {
        updateSelectionToolbar();
      }, 120);
    };

    const handlePointerOrKeyUp = () => {
      if (selectionTimer !== null) {
        window.clearTimeout(selectionTimer);
        selectionTimer = null;
      }
      updateSelectionToolbar();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectionToolbar(null);
      }
    };

    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("mouseup", handlePointerOrKeyUp);
    document.addEventListener("keyup", handlePointerOrKeyUp);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      if (selectionTimer !== null) {
        window.clearTimeout(selectionTimer);
      }
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("mouseup", handlePointerOrKeyUp);
      document.removeEventListener("keyup", handlePointerOrKeyUp);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [enabled, textRef, updateSelectionToolbar]);

  const clearTextSelection = () => {
    setSelectionToolbar(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Ignore selection cleanup errors
    }
  };

  const handleSelectionAction = (kind: "alternatives" | "explain" | "ask" | "remember") => {
    if (!selectionToolbar) return;
    const selected = selectionToolbar.text;
    clearTextSelection();

    if (kind === "alternatives") {
      const prompt = buildSelectionPrompt(w.selectionAlternativesPrompt, selected);
      if (prompt) onAskSelection(prompt);
    } else if (kind === "explain") {
      const prompt = buildSelectionPrompt(w.selectionExplainPrompt, selected);
      if (prompt) onAskSelection(prompt);
    } else if (kind === "remember") {
      onRememberSelection?.(selected);
    } else {
      const prefix = buildSelectionPrompt(w.selectionAskPrefix, selected);
      if (prefix) onPrefillSelectionQA(prefix);
    }
  };

  if (!selectionToolbar) {
    return null;
  }

  return (
    <div
      role="toolbar"
      aria-label={w.selectionToolbarAria}
      style={{
        top: `${selectionToolbar.top}px`,
        left: `${selectionToolbar.left}px`,
      }}
      onMouseDown={(e) => e.preventDefault()}
      className={`absolute z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-emerald-200/90 bg-white/95 p-1 text-xs shadow-lg backdrop-blur-md dark:border-emerald-800/80 dark:bg-slate-900/95 ${
        selectionToolbar.placement === "above" ? "-translate-y-full" : ""
      }`}
    >
      <button
        type="button"
        onClick={() => handleSelectionAction("alternatives")}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium whitespace-nowrap text-emerald-700 transition-colors hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950/60"
      >
        <Sparkles className="h-3 w-3 shrink-0" />
        <span>{w.selectionAlternatives}</span>
      </button>
      <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" />
      <button
        type="button"
        onClick={() => handleSelectionAction("explain")}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium whitespace-nowrap text-teal-700 transition-colors hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/60"
      >
        <BookOpen className="h-3 w-3 shrink-0" />
        <span>{w.selectionExplain}</span>
      </button>
      <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" />
      <button
        type="button"
        onClick={() => handleSelectionAction("ask")}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium whitespace-nowrap text-slate-700 transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <MessageSquarePlus className="h-3 w-3 shrink-0" />
        <span>{w.selectionAsk}</span>
      </button>
      {onRememberSelection && (
        <>
          <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" />
          <button
            type="button"
            onClick={() => handleSelectionAction("remember")}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium whitespace-nowrap text-indigo-700 transition-colors hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-950/60"
          >
            <BookmarkPlus className="h-3 w-3 shrink-0" />
            <span>{w.selectionRemember}</span>
          </button>
        </>
      )}
    </div>
  );
}
