import { Volume2, VolumeX } from "lucide-react";
import { useI18n } from "../i18n";
import { buttonClass } from "./ui/styles";

/** idle: ready to read aloud; speaking: press to stop; noVoice: no on-device voice fits. */
export type SpeakButtonState = "idle" | "speaking" | "noVoice";

export function speakButtonState(
  key: string,
  speakingKey: string | null,
  voiceUnavailableKey: string | null,
): SpeakButtonState {
  if (speakingKey === key) return "speaking";
  if (voiceUnavailableKey === key) return "noVoice";
  return "idle";
}

interface SpeakButtonProps {
  state: SpeakButtonState;
  /** Tooltip and accessible name while idle, such as "Read the translation aloud". */
  idleTitle: string;
  onClick: () => void;
}

/** Read-aloud toggle shared by the source, translation, and back-translation panes. */
export function SpeakButton({ state, idleTitle, onClick }: SpeakButtonProps) {
  const w = useI18n().messages.workspace;
  const title =
    state === "speaking"
      ? w.stopSpeakingTitle
      : state === "noVoice"
        ? w.noLocalVoiceTitle
        : idleTitle;
  const label = state === "speaking" ? w.speaking : state === "noVoice" ? w.noLocalVoice : w.speak;
  const Icon = state === "idle" ? Volume2 : VolumeX;

  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className={buttonClass(state === "speaking" ? "selected" : "secondary", "xs")}
    >
      <Icon className="h-3 w-3" />
      <span>{label}</span>
    </button>
  );
}
