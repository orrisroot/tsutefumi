import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import type { WorkspaceMode } from "../components/TranslatorWorkspace";
import type { QAMessage, TranslationHistoryRecord } from "../types";
import {
  normalizeTonePreset,
  type TranslationSettingsSnapshot,
} from "../utils/translationSettings";

/**
 * What the workspace shows: the text, its translation, the settings it was made with and the
 * history record it belongs to. Every change goes through `workspaceReducer`, so what an
 * operation such as opening a history record does to the workspace is defined in one place.
 */
export interface WorkspaceState {
  mode: WorkspaceMode;
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  translatedText: string;
  reasoningText: string;
  tone: string;
  customInstruction: string;
  /** The record the translation belongs to; its Q&A is the Q&A the workspace shows. */
  currentHistory: TranslationHistoryRecord | null;
  /** The settings the shown translation was made with, to tell when they no longer match. */
  appliedSettings: TranslationSettingsSnapshot | null;
}

export type WorkspaceAction =
  | { type: "modeChanged"; mode: WorkspaceMode }
  | { type: "sourceLangChanged"; lang: string }
  | { type: "targetLangChanged"; lang: string }
  | { type: "sourceTextChanged"; text: string }
  | { type: "toneChanged"; tone: string }
  | { type: "customInstructionChanged"; instruction: string }
  /** `keepsHistory`: the translation is of the current record's text and may update it. */
  | { type: "translationStarted"; keepsHistory: boolean }
  | { type: "translationProgressed"; translatedText: string; reasoningText: string }
  | {
      type: "translationFinished";
      translatedText: string;
      reasoningText: string;
      appliedSettings: TranslationSettingsSnapshot;
    }
  /** The shown translation was stored: storage's copy, `record`, becomes the current record. */
  | { type: "historyRecorded"; record: TranslationHistoryRecord }
  /**
   * The shown translation was kept in memory only, on a copy of the record taken when it started:
   * Q&A the record gained or lost since then is kept as it is now.
   */
  | { type: "historyKeptInMemory"; record: TranslationHistoryRecord }
  /** Storage's newer copy of the current record; ignored once another record is shown. */
  | { type: "historyUpdated"; record: TranslationHistoryRecord }
  /**
   * The changes to a record that storage did not keep: made to the record shown, which is then
   * the only copy, and ignored once another record is shown.
   */
  | {
      type: "qaExchangeAdded";
      historyId: string;
      question: QAMessage;
      answer: QAMessage;
      updatedAt: string;
    }
  | { type: "qaCleared"; historyId: string }
  | { type: "historyOpened"; record: TranslationHistoryRecord; personalizationSignature?: string }
  | { type: "favoriteChanged"; id: string; isFavorite: boolean }
  /** A document's translation becomes the text workspace's, not yet in any record. */
  | {
      type: "documentSentToText";
      sourceText: string;
      translatedText: string;
      appliedSettings: TranslationSettingsSnapshot;
    }
  | { type: "languagesSwapped" }
  | { type: "cleared" };

export function createWorkspaceState(
  saved: Pick<WorkspaceState, "mode" | "sourceLang" | "targetLang" | "tone" | "customInstruction">,
): WorkspaceState {
  return {
    ...saved,
    sourceText: "",
    translatedText: "",
    reasoningText: "",
    currentHistory: null,
    appliedSettings: null,
  };
}

/** Swapping languages turns an auto-detected source into the other of Japanese and English. */
function swappedLanguages(state: WorkspaceState): { sourceLang: string; targetLang: string } {
  const { sourceLang, targetLang } = state;
  return {
    sourceLang: targetLang,
    targetLang: sourceLang === "auto" ? (targetLang === "ja" ? "en" : "ja") : sourceLang,
  };
}

export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case "modeChanged":
      return { ...state, mode: action.mode };
    case "sourceLangChanged":
      return { ...state, sourceLang: action.lang };
    case "targetLangChanged":
      return { ...state, targetLang: action.lang };
    case "sourceTextChanged":
      return { ...state, sourceText: action.text };
    case "toneChanged":
      return { ...state, tone: normalizeTonePreset(action.tone) };
    case "customInstructionChanged":
      return { ...state, customInstruction: action.instruction };

    case "translationStarted":
      return {
        ...state,
        translatedText: "",
        reasoningText: "",
        appliedSettings: null,
        currentHistory: action.keepsHistory ? state.currentHistory : null,
      };
    case "translationProgressed":
      return {
        ...state,
        translatedText: action.translatedText,
        reasoningText: action.reasoningText,
      };
    case "translationFinished":
      return {
        ...state,
        translatedText: action.translatedText,
        reasoningText: action.reasoningText,
        appliedSettings: action.appliedSettings,
      };

    case "historyRecorded":
      return { ...state, currentHistory: action.record };
    case "historyKeptInMemory": {
      const { record } = action;
      const shown = state.currentHistory;
      return {
        ...state,
        currentHistory:
          shown?.id === record.id ? { ...record, qa_messages: shown.qa_messages } : record,
      };
    }
    case "historyUpdated":
      return state.currentHistory?.id === action.record.id
        ? { ...state, currentHistory: action.record }
        : state;
    case "qaExchangeAdded": {
      const shown = state.currentHistory;
      if (shown?.id !== action.historyId) return state;
      return {
        ...state,
        currentHistory: {
          ...shown,
          qa_messages: [...shown.qa_messages, action.question, action.answer],
          updated_at: action.updatedAt,
        },
      };
    }
    case "qaCleared": {
      const shown = state.currentHistory;
      if (shown?.id !== action.historyId) return state;
      return { ...state, currentHistory: { ...shown, qa_messages: [] } };
    }
    case "historyOpened": {
      const { record, personalizationSignature } = action;
      const tone = normalizeTonePreset(record.tone);
      const customInstruction = record.custom_instruction || "";
      return {
        ...state,
        mode: "text",
        sourceLang: record.source_lang,
        targetLang: record.target_lang,
        sourceText: record.source_text,
        translatedText: record.translated_text,
        reasoningText: record.reasoning_text || "",
        tone,
        customInstruction,
        currentHistory: record,
        appliedSettings: {
          providerId: record.provider_id,
          modelName: record.model_name,
          sourceLang: record.source_lang,
          targetLang: record.target_lang,
          tone,
          customInstruction,
          ...(personalizationSignature !== undefined ? { personalizationSignature } : {}),
        },
      };
    }
    case "favoriteChanged":
      return state.currentHistory?.id === action.id
        ? {
            ...state,
            currentHistory: { ...state.currentHistory, is_favorite: action.isFavorite },
          }
        : state;

    case "documentSentToText":
      return {
        ...state,
        sourceText: action.sourceText,
        translatedText: action.translatedText,
        reasoningText: "",
        currentHistory: null,
        appliedSettings: action.appliedSettings,
      };
    case "languagesSwapped": {
      const languages = swappedLanguages(state);
      // A translation becomes the text to translate back, which no record holds yet
      return state.translatedText.trim()
        ? {
            ...state,
            ...languages,
            sourceText: state.translatedText.slice(0, MAX_SOURCE_TEXT_CHARS),
            translatedText: "",
            reasoningText: "",
            currentHistory: null,
            appliedSettings: null,
          }
        : { ...state, ...languages };
    }
    case "cleared":
      return {
        ...state,
        sourceText: "",
        translatedText: "",
        reasoningText: "",
        tone: "standard",
        customInstruction: "",
        currentHistory: null,
        appliedSettings: null,
      };
  }
}
