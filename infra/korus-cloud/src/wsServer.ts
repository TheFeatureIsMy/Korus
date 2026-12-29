// @effect-diagnostics nodeBuiltinImport:off -- Standalone zero-dependency Node 24 service.
// Minimal RFC 6455 WebSocket server over Node's raw http upgrade socket (zero external deps).
import * as NodeCrypto from "node:crypto";
import type * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import type * as NodeStream from "node:stream";

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_MESSAGE_BYTES = 8 * 1024 * 1024;

export interface RawWsConnection {
  readonly sendBinary: (data: Uint8Array) => void;
  readonly sendPing: (payload?: Uint8Array) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly isOpen: () => boolean;
  onBinary: (handler: (data: Uint8Array) => void) => void;
  onClose: (handler: () => void) => void;
}

function encodeWsFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.byteLength;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return len === 0 ? header : Buffer.concat([header, payload]);
}

export function acceptWebSocketUpgrade(
  request: NodeHttp.IncomingMessage,
  socket: NodeStream.Duplex,
  head: Buffer,
): RawWsConnection | null {
  const key = request.headers["sec-websocket-key"];
  const upgrade = request.headers.upgrade?.toLowerCase();
  if (typeof key !== "string" || key.trim() === "" || upgrade !== "websocket") {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return null;
  }

  const accept = NodeCrypto.createHash("sha1")
    .update(key.trim() + WS_MAGIC_GUID)
    .digest("base64");

  if ("setNoDelay" in socket && typeof (socket as NodeNet.Socket).setNoDelay === "function") {
    (socket as NodeNet.Socket).setNoDelay(true);
  }
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );

  let open = true;
  let binaryHandler: ((data: Uint8Array) => void) | undefined;
  let closeHandler: (() => void) | undefined;
  let buffer: Buffer = Buffer.alloc(0);
  let fragmentedOpcode: number | null = null;
  let fragmentedChunks: Buffer[] = [];
  let fragmentedBytes = 0;

  const markClosed = () => {
    if (!open) return;
    open = false;
    closeHandler?.();
  };

  const sendRaw = (frame: Buffer) => {
    if (!open || socket.destroyed) return;
    socket.write(frame);
  };

  const failProtocol = (code = 1002) => {
    if (open && !socket.destroyed) {
      const payload = Buffer.allocUnsafe(2);
      payload.writeUInt16BE(code, 0);
      sendRaw(encodeWsFrame(0x8, payload));
    }
    socket.destroy();
    markClosed();
  };

  const handleCompleteMessage = (opcode: number, payload: Buffer) => {
    if (opcode === 0x2 || opcode === 0x1) {
      binaryHandler?.(payload);
    } else if (opcode === 0x8) {
      sendRaw(encodeWsFrame(0x8, payload.subarray(0, 2)));
      socket.end();
      markClosed();
    } else if (opcode === 0x9) {
      sendRaw(encodeWsFrame(0xa, payload));
    }
  };

  const processBuffer = () => {
    while (buffer.length >= 2) {
      if (!open) return;
      const first = buffer[0]!;
      const second = buffer[1]!;
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let payloadLen = second & 0x7f;
      let offset = 2;

      if (!masked) {
        failProtocol(1002);
        return;
      }

      if (payloadLen === 126) {
        if (buffer.length < offset + 2) return;
        payloadLen = buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (buffer.length < offset + 8) return;
        const bigLen = buffer.readBigUInt64BE(offset);
        if (bigLen > BigInt(MAX_WS_MESSAGE_BYTES)) {
          failProtocol(1009);
          return;
        }
        payloadLen = Number(bigLen);
        offset += 8;
      }

      if (payloadLen > MAX_WS_MESSAGE_BYTES) {
        failProtocol(1009);
        return;
      }

      const frameSize = offset + 4 + payloadLen;
      if (buffer.length < frameSize) return;

      const maskKey = buffer.subarray(offset, offset + 4);
      offset += 4;
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buffer[offset + i]! ^ maskKey[i & 3]!;
      }
      buffer = buffer.subarray(frameSize);

      // Control frames (close/ping/pong) may be injected between fragments.
      if ((opcode & 0x08) !== 0) {
        handleCompleteMessage(opcode, payload);
        continue;
      }

      if (opcode !== 0x0) {
        if (fin) {
          handleCompleteMessage(opcode, payload);
        } else {
          fragmentedOpcode = opcode;
          fragmentedChunks = [payload];
          fragmentedBytes = payload.length;
        }
      } else {
        if (fragmentedOpcode === null) {
          failProtocol(1002);
          return;
        }
        fragmentedBytes += payload.length;
        if (fragmentedBytes > MAX_WS_MESSAGE_BYTES) {
          failProtocol(1009);
          return;
        }
        fragmentedChunks.push(payload);
        if (fin) {
          const combined = Buffer.concat(fragmentedChunks, fragmentedBytes);
          const messageOpcode = fragmentedOpcode;
          fragmentedOpcode = null;
          fragmentedChunks = [];
          fragmentedBytes = 0;
          handleCompleteMessage(messageOpcode, combined);
        }
      }
    }
  };

  socket.on("data", (chunk: Buffer) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    processBuffer();
  });
  socket.on("close", markClosed);
  socket.on("end", markClosed);
  socket.on("error", markClosed);

  if (head.length > 0) {
    buffer = head;
    processBuffer();
  }

  return {
    sendBinary: (data) => sendRaw(encodeWsFrame(0x2, data)),
    sendPing: (payload = new Uint8Array(0)) => sendRaw(encodeWsFrame(0x9, payload)),
    close: (code = 1000, reason = "") => {
      if (!open) return;
      const reasonBytes = Buffer.from(reason, "utf8");
      const payload = Buffer.allocUnsafe(2 + reasonBytes.length);
      payload.writeUInt16BE(code, 0);
      reasonBytes.copy(payload, 2);
      sendRaw(encodeWsFrame(0x8, payload));
      socket.end();
      markClosed();
    },
    isOpen: () => open && !socket.destroyed,
    onBinary: (handler) => {
      binaryHandler = handler;
    },
    onClose: (handler) => {
      closeHandler = handler;
    },
  };
}
