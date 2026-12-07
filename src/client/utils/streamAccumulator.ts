/** Shared SSE content/reasoning accumulator for streaming translation, Q&A, and formatting. */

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
  setFinal: (content: string, reasoning: string) => StreamAccumulatorState;
  snapshot: () => StreamAccumulatorState;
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
    setFinal(nextContent, nextReasoning) {
      content = nextContent;
      reasoning = nextReasoning;
      return { content, reasoning };
    },
    snapshot() {
      return { content, reasoning };
    },
  };
}
