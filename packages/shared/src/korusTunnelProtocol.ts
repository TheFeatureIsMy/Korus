export const KORUS_TUNNEL_CONNECT_PATH = "/_korus_tunnel/connect";
export const KORUS_TUNNEL_MAX_FRAME_PAYLOAD_BYTES = 4 * 1024 * 1024;
export const KORUS_TUNNEL_MAX_CONCURRENT_STREAMS = 256;

export const TunnelFrameType = {
  HTTP_REQ_HEAD: 0x01,
  HTTP_REQ_BODY: 0x02,
  HTTP_REQ_END: 0x03,
  HTTP_RES_HEAD: 0x04,
  HTTP_RES_BODY: 0x05,
  HTTP_RES_END: 0x06,
  STREAM_ABORT: 0x07,
  WS_UPGRADE_REQ: 0x08,
  WS_UPGRADE_RES: 0x09,
  WS_DATA: 0x0a,
  WS_CLOSE: 0x0b,
  PING: 0x0c,
  PONG: 0x0d,
} as const;

export type TunnelFrameTypeValue = (typeof TunnelFrameType)[keyof typeof TunnelFrameType];

export interface TunnelFrame {
  readonly type: TunnelFrameTypeValue;
  readonly streamId: number;
  readonly payload: Uint8Array;
}

export interface TunnelHttpRequestHead {
  readonly method: string;
  readonly path: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly hasBody: boolean;
}

export interface TunnelHttpResponseHead {
  readonly statusCode: number;
  readonly statusMessage: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
}

export interface TunnelWsUpgradeRequest {
  readonly path: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
}

export interface TunnelWsUpgradeResponse {
  readonly statusCode: number;
  readonly statusMessage: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
}

const HEADER_BYTES = 5;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const VALID_FRAME_TYPES = new Set<number>(Object.values(TunnelFrameType));

export function encodeTunnelFrame(
  type: TunnelFrameTypeValue,
  streamId: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  if (payload.byteLength > KORUS_TUNNEL_MAX_FRAME_PAYLOAD_BYTES) {
    throw new RangeError(
      `Tunnel frame payload (${payload.byteLength} bytes) exceeds maximum (${KORUS_TUNNEL_MAX_FRAME_PAYLOAD_BYTES}).`,
    );
  }
  const out = new Uint8Array(HEADER_BYTES + payload.byteLength);
  out[0] = type;
  const view = new DataView(out.buffer, out.byteOffset, HEADER_BYTES);
  view.setUint32(1, streamId >>> 0, false);
  if (payload.byteLength > 0) {
    out.set(payload, HEADER_BYTES);
  }
  return out;
}

export function encodeTunnelJsonFrame(
  type: TunnelFrameTypeValue,
  streamId: number,
  value: unknown,
): Uint8Array {
  return encodeTunnelFrame(type, streamId, textEncoder.encode(JSON.stringify(value)));
}

export function encodeTunnelTextFrame(
  type: TunnelFrameTypeValue,
  streamId: number,
  text: string,
): Uint8Array {
  return encodeTunnelFrame(type, streamId, textEncoder.encode(text));
}

export function decodeTunnelFrame(raw: Uint8Array): TunnelFrame | null {
  if (raw.byteLength < HEADER_BYTES) return null;
  const type = raw[0]!;
  if (!VALID_FRAME_TYPES.has(type)) return null;
  const view = new DataView(raw.buffer, raw.byteOffset, HEADER_BYTES);
  const streamId = view.getUint32(1, false);
  const payload = raw.subarray(HEADER_BYTES);
  if (payload.byteLength > KORUS_TUNNEL_MAX_FRAME_PAYLOAD_BYTES) return null;
  return {
    type: type as TunnelFrameTypeValue,
    streamId,
    payload,
  };
}

export function decodeTunnelJson<T>(payload: Uint8Array): T | null {
  try {
    return JSON.parse(textDecoder.decode(payload)) as T;
  } catch {
    return null;
  }
}

export function decodeTunnelText(payload: Uint8Array): string {
  return textDecoder.decode(payload);
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
]);

export function serializeRawHeaders(
  rawHeaders: ReadonlyArray<string>,
  options?: { readonly preserveUpgrade?: boolean },
): Array<readonly [string, string]> {
  const result: Array<readonly [string, string]> = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = rawHeaders[i]!;
    const value = rawHeaders[i + 1]!;
    const lower = name.toLowerCase();
    if (lower === "upgrade" && options?.preserveUpgrade) {
      result.push([name, value]);
      continue;
    }
    if (lower === "connection" && options?.preserveUpgrade) {
      result.push([name, value]);
      continue;
    }
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === "upgrade") {
      continue;
    }
    result.push([name, value]);
  }
  return result;
}
