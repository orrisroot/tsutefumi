/**
 * Centralized localStorage key definitions and validated preference helpers.
 *
 * Every client localStorage key uses the `tsutefumi_` prefix.
 */

import {
  MAX_CUSTOM_INSTRUCTION_CHARS,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  TONE_PRESETS,
} from "../../shared/constants.ts";
import type { WorkspaceMode } from "../components/TranslatorWorkspace";
import { safeGetStorageItem, safeRemoveStorageItem, safeSetStorageItem } from "./safeStorage";
import { normalizeTonePreset } from "./translationSettings";

export const STORAGE_KEYS = {
  theme: "tsutefumi_theme",
  locale: "tsutefumi_locale",
  sidebarOpen: "tsutefumi_sidebar_open",
  providerId: "tsutefumi_provider_id",
  modelPrefix: "tsutefumi_model:",
  autoTranslate: "tsutefumi_auto_translate",
  workspaceMode: "tsutefumi_workspace_mode",
  sourceLang: "tsutefumi_source_lang",
  targetLang: "tsutefumi_target_lang",
  tone: "tsutefumi_tone",
  customInstruction: "tsutefumi_custom_instruction",
  privateMode: "tsutefumi_private_mode",
  personalizationEnabled: "tsutefumi_personalization_enabled",
  speechVoice: "tsutefumi_speech_voice",
  browserId: "tsutefumi_browser_id",
} as const;

const DESKTOP_SIDEBAR_BREAKPOINT_PX = 1024;
const VALID_SOURCE_LANG_CODES = new Set(SOURCE_LANGUAGES.map((lang) => lang.code));
const VALID_TARGET_LANG_CODES = new Set(TARGET_LANGUAGES.map((lang) => lang.code));
const PRESET_TONE_IDS = new Set(TONE_PRESETS.map((tone) => tone.id));

export function providerModelStorageKey(providerId: string): string {
  return `${STORAGE_KEYS.modelPrefix}${providerId}`;
}

export function loadThemePreference(): boolean {
  return safeGetStorageItem(STORAGE_KEYS.theme) === "dark";
}

export function saveThemePreference(darkMode: boolean): void {
  safeSetStorageItem(STORAGE_KEYS.theme, darkMode ? "dark" : "light");
}

export function loadSidebarOpenPreference(): boolean {
  const saved = safeGetStorageItem(STORAGE_KEYS.sidebarOpen);
  if (saved === "true") return true;
  if (saved === "false") return false;
  if (typeof window === "undefined") return true;
  return window.innerWidth >= DESKTOP_SIDEBAR_BREAKPOINT_PX;
}

export function saveSidebarOpenPreference(open: boolean): void {
  safeSetStorageItem(STORAGE_KEYS.sidebarOpen, open ? "true" : "false");
}

export function loadSelectedProviderPreference(): string {
  return safeGetStorageItem(STORAGE_KEYS.providerId) || "";
}

export function saveSelectedProviderPreference(providerId: string): void {
  if (providerId) {
    safeSetStorageItem(STORAGE_KEYS.providerId, providerId);
  }
}

export function loadSelectedModelPreference(providerId: string): string {
  if (!providerId) return "";
  return safeGetStorageItem(providerModelStorageKey(providerId)) || "";
}

export function saveSelectedModelPreference(providerId: string, model: string): void {
  if (providerId && model) {
    safeSetStorageItem(providerModelStorageKey(providerId), model);
  }
}

export function loadWorkspaceModePreference(): WorkspaceMode {
  const saved = safeGetStorageItem(STORAGE_KEYS.workspaceMode);
  return saved === "document" ? "document" : "text";
}

export function saveWorkspaceModePreference(mode: WorkspaceMode): void {
  safeSetStorageItem(STORAGE_KEYS.workspaceMode, mode);
}

export function loadSourceLangPreference(): string {
  const saved = safeGetStorageItem(STORAGE_KEYS.sourceLang);
  return saved && VALID_SOURCE_LANG_CODES.has(saved) ? saved : "auto";
}

export function saveSourceLangPreference(lang: string): void {
  if (VALID_SOURCE_LANG_CODES.has(lang)) {
    safeSetStorageItem(STORAGE_KEYS.sourceLang, lang);
  }
}

export function loadTargetLangPreference(): string {
  const saved = safeGetStorageItem(STORAGE_KEYS.targetLang);
  return saved && VALID_TARGET_LANG_CODES.has(saved) ? saved : "en";
}

export function saveTargetLangPreference(lang: string): void {
  if (VALID_TARGET_LANG_CODES.has(lang)) {
    safeSetStorageItem(STORAGE_KEYS.targetLang, lang);
  }
}

export function loadTonePreference(): string {
  return normalizeTonePreset(safeGetStorageItem(STORAGE_KEYS.tone));
}

export function saveTonePreference(tone: string): void {
  if (PRESET_TONE_IDS.has(tone)) {
    safeSetStorageItem(STORAGE_KEYS.tone, tone);
  }
}

export function loadCustomInstructionPreference(): string {
  const saved = safeGetStorageItem(STORAGE_KEYS.customInstruction);
  return saved ? saved.slice(0, MAX_CUSTOM_INSTRUCTION_CHARS) : "";
}

export function saveCustomInstructionPreference(instruction: string): void {
  const bounded = instruction.slice(0, MAX_CUSTOM_INSTRUCTION_CHARS);
  if (!bounded) {
    safeRemoveStorageItem(STORAGE_KEYS.customInstruction);
    return;
  }
  safeSetStorageItem(STORAGE_KEYS.customInstruction, bounded);
}

export function loadPrivateModePreference(): boolean {
  return safeGetStorageItem(STORAGE_KEYS.privateMode) === "true";
}

export function savePrivateModePreference(enabled: boolean): void {
  if (!enabled) {
    safeRemoveStorageItem(STORAGE_KEYS.privateMode);
    return;
  }
  safeSetStorageItem(STORAGE_KEYS.privateMode, "true");
}

/** The ID of the voice chosen for reading aloud; it may no longer be configured. */
export function loadSpeechVoicePreference(): string {
  return safeGetStorageItem(STORAGE_KEYS.speechVoice) || "";
}

export function saveSpeechVoicePreference(voiceId: string): void {
  safeSetStorageItem(STORAGE_KEYS.speechVoice, voiceId);
}

export function loadPersonalizationEnabledPreference(): boolean {
  const saved = safeGetStorageItem(STORAGE_KEYS.personalizationEnabled);
  return saved !== "false";
}

export function savePersonalizationEnabledPreference(enabled: boolean): void {
  if (enabled) {
    safeRemoveStorageItem(STORAGE_KEYS.personalizationEnabled);
    return;
  }
  safeSetStorageItem(STORAGE_KEYS.personalizationEnabled, "false");
}
