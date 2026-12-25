import { Volume2, VolumeX } from "lucide-react";
import { useI18n } from "../i18n";
import type { SpeechVoice } from "../types";
import { Dropdown } from "./Dropdown";
import { buttonClass } from "./ui/styles";

/** idle: ready; speaking: press to stop; noVoice: no on-device voice; error: TTS failed. */
export type SpeakButtonState = "idle" | "speaking" | "noVoice" | "error";

export function speakButtonState(
  key: string,
  speakingKey: string | null,
  voiceUnavailableKey: string | null,
  speechErrorKey: string | null = null,
): SpeakButtonState {
  if (speakingKey === key) return "speaking";
  if (voiceUnavailableKey === key) return "noVoice";
  if (speechErrorKey === key) return "error";
  return "idle";
}

/** The voices to choose from; every read-aloud button shares the choice. */
export interface VoiceMenu {
  voices: SpeechVoice[];
  value: string;
  onChange: (voiceId: string) => void;
}

interface SpeakButtonProps {
  state: SpeakButtonState;
  /** Tooltip and accessible name while idle, such as "Read the translation aloud". */
  idleTitle: string;
  onClick: () => void;
  /** Adds a menu beside the button when there is more than one voice. */
  voiceMenu?: VoiceMenu;
}

/** Read-aloud toggle shared by the source, translation, and back-translation panes. */
export function SpeakButton({ state, idleTitle, onClick, voiceMenu }: SpeakButtonProps) {
  const w = useI18n().messages.workspace;
  const title =
    state === "speaking"
      ? w.stopSpeakingTitle
      : state === "noVoice"
        ? w.noLocalVoiceTitle
        : state === "error"
          ? w.speakErrorTitle
          : idleTitle;
  const label =
    state === "speaking"
      ? w.speaking
      : state === "noVoice"
        ? w.noLocalVoice
        : state === "error"
          ? w.speakError
          : w.speak;
  const Icon = state === "idle" ? Volume2 : VolumeX;
  const menu = voiceMenu && voiceMenu.voices.length > 1 ? voiceMenu : null;
  const voiceName = menu?.voices.find(({ id }) => id === menu.value)?.name ?? "";

  const button = (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className={`${buttonClass(state === "speaking" ? "selected" : "secondary", "xs")} ${menu ? "rounded-r-none" : ""}`}
    >
      <Icon className="h-3 w-3" />
      <span>{label}</span>
    </button>
  );
  if (!menu) return button;
  return (
    <span className="inline-flex items-center">
      {button}
      <Dropdown
        variant="bare"
        size="none"
        options={menu.voices.map(({ id, name }) => ({ value: id, label: name }))}
        value={menu.value}
        onChange={menu.onChange}
        ariaLabel={w.speakVoice}
        title={`${w.speakVoice}: ${voiceName}`}
        labelClassName="sr-only"
        className="h-6 rounded-r-md border border-l-0 border-slate-200 bg-white px-1 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
      />
    </span>
  );
}
