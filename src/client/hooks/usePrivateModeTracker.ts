import { useCallback, useMemo, useRef } from "react";

export interface PrivateModeTracker {
  /** Private Mode as it is now, for code that runs after the render that scheduled it. */
  isPrivateNow: () => boolean;
  /**
   * Call when work that outlives a render starts, such as a streamed reply. The returned check
   * tells, when the work ends, whether it must stay private: Private Mode was on at the start
   * (so text entered in it is not saved after it is switched off) or is on now.
   */
  startPrivateWork: () => () => boolean;
}

export function usePrivateModeTracker(privateMode: boolean): PrivateModeTracker {
  const privateModeRef = useRef(privateMode);
  privateModeRef.current = privateMode;

  const isPrivateNow = useCallback(() => privateModeRef.current, []);
  const startPrivateWork = useCallback(() => {
    const privateAtStart = privateModeRef.current;
    return () => privateAtStart || privateModeRef.current;
  }, []);

  return useMemo(() => ({ isPrivateNow, startPrivateWork }), [isPrivateNow, startPrivateWork]);
}
