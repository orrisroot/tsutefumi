import { BROWSER_ID_PATTERN } from "../../shared/constants.ts";
import { generateClientId } from "../storage/tsutefumiDb";
import { STORAGE_KEYS } from "./preferences";
import { safeGetStorageItem, safeSetStorageItem } from "./safeStorage";

/** Used while the browser refuses storage, so that a page still counts as one browser. */
let pageId: string | undefined;

/** The random ID of this browser, shared by its tabs. It is not derived from the user or device. */
export function getBrowserId(): string {
  const saved = safeGetStorageItem(STORAGE_KEYS.browserId);
  if (saved && BROWSER_ID_PATTERN.test(saved)) return saved;
  pageId ??= generateClientId();
  safeSetStorageItem(STORAGE_KEYS.browserId, pageId);
  return pageId;
}
