/** Exclude even derived sizes. Dialog transport diagnostics use redacted data. */
export function canReportEstimates(method: string): boolean {
  return (
    method !== 'sensitive.read' &&
    method !== 'page.evaluate' &&
    method !== 'page.handle_dialog' &&
    !method.startsWith('webmcp.')
  );
}

export type TokenEstimate = { estimatedTextTokens: number; estimatedImageTokens: number };

/** Old rows store separately rounded transport counts, including a base64
byte estimate under imageApproxTokens. Accept only the new numeric fields. */
export function normalizeTokenEstimate(value: Record<string, unknown>): TokenEstimate | null {
  const { estimatedTextTokens: text, estimatedImageTokens: image } = value;
  if (
    typeof text !== 'number' ||
    !Number.isSafeInteger(text) ||
    text <= 0 ||
    text > 1_048_576 ||
    typeof image !== 'number' ||
    !Number.isSafeInteger(image) ||
    image < 0 ||
    image > 1_048_576
  )
    return null;
  return { estimatedTextTokens: text, estimatedImageTokens: image };
}
