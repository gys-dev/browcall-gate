export interface StreamDeltaResult {
  delta: string;
  emitted: string;
  prefixDiverged: boolean;
}

/**
 * Computes a strictly append-only streaming delta.
 *
 * When a browser HTML decoder re-parses growing DOM and revises an earlier prefix
 * (e.g. closing emphasis or normalizing a list/heading), naively slicing at
 * `prevEmitted.length` produces garbled mid-word fragments in terminal clients
 * like Claude Code. Holding back diverging deltas keeps the emitted stream coherent.
 */
export function computeSafeStreamDelta(
  prevEmitted: string,
  nextFullText: string
): StreamDeltaResult {
  if (!nextFullText) {
    return { delta: '', emitted: prevEmitted, prefixDiverged: false };
  }
  if (!prevEmitted) {
    return { delta: nextFullText, emitted: nextFullText, prefixDiverged: false };
  }
  if (nextFullText.startsWith(prevEmitted)) {
    return {
      delta: nextFullText.slice(prevEmitted.length),
      emitted: nextFullText,
      prefixDiverged: false,
    };
  }
  return {
    delta: '',
    emitted: prevEmitted,
    prefixDiverged: true,
  };
}
