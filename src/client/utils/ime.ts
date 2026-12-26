/** The parts of a keyboard event that tell whether an input method is using the key. */
interface ImeKeyEvent {
  isComposing: boolean;
  keyCode: number;
}

/**
 * Whether the key belongs to an input method, such as the Enter that confirms a Japanese
 * conversion. Safari ends the composition before it sends that key, so `isComposing` is already
 * false there and only the key code 229 tells.
 */
export function isImeKeyEvent(event: ImeKeyEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
