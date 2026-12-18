import { getCostClass } from './defaults.js';

const textEncoder = new TextEncoder();

export type PayloadCost = {
  bytes: number;
  approxTokens: number;
  costClass: 'cheap' | 'moderate' | 'heavy' | 'extreme';
};

/** Measure UTF-8 byte length in both Node and extension runtimes. */
export function getUtf8ByteLength(value: string): number {
  if (!value) {
    return 0;
  }
  return typeof Buffer !== 'undefined'
    ? Buffer.byteLength(value, 'utf8')
    : textEncoder.encode(value).length;
}

/** Transport budgets use the whole response, rounded once. Delivered text
is tokenized separately by the native formatter. */
export function transportTokens(bytes: number): number {
  return Math.ceil(bytes / 4);
}

/** Estimate transport cost for an already-serialized payload. */
export function estimateSerializedPayloadCost(serialized: string): PayloadCost {
  const bytes = getUtf8ByteLength(serialized);
  const approxTokens = transportTokens(bytes);
  return {
    bytes,
    approxTokens,
    costClass: getCostClass(approxTokens),
  };
}

/** Serialize a JSON payload for transport-oriented cost estimation. */
export function serializeJsonPayload(value: unknown): string {
  if (typeof value === 'undefined') {
    return '';
  }
  return JSON.stringify(value) ?? '';
}

/** Estimate cost for a JSON-serializable payload. */
export function estimateJsonPayloadCost(
  value: unknown,
  serialized: string = serializeJsonPayload(value)
): PayloadCost {
  return estimateSerializedPayloadCost(serialized);
}
