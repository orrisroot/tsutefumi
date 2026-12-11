/** Accumulates streamed content and reasoning deltas (used by runLlmStream in api/llmStream.ts). */

export type StreamDeltaEvent =
  | { type: "reasoning"; delta: string }
  | { type: "promote_to_reasoning"; delta: string }
  | { type: "content"; delta: string };

export interface StreamAccumulatorState {
  content: string;
  reasoning: string;
}

export interface StreamAccumulator {
  applyDelta: (event: StreamDeltaEvent) => StreamAccumulatorState;
}

export function createStreamAccumulator(): StreamAccumulator {
  let content = "";
  let reasoning = "";

  return {
    applyDelta(event) {
      switch (event.type) {
        case "reasoning":
          reasoning += event.delta;
          break;
        case "promote_to_reasoning":
          reasoning += content + event.delta;
          content = "";
          break;
        case "content":
          content += event.delta;
          break;
      }
      return { content, reasoning };
    },
  };
}
