import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 1024 * 1024;

export class WsLiteClient extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.closed = false;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._markClosed());
    socket.on('error', () => this._markClosed());
  }

  _markClosed() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }

  sendJson(obj) {
    this.sendText(JSON.stringify(obj));
  }

  sendText(text) {
    if (this.closed || this.socket.destroyed) return;
    const payload = Buffer.from(String(text), 'utf8');
    let header;
    if (payload.length < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x81;
      header[1] = payload.length;
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch {
      this._markClosed();
    }
  }

  close() {
    if (this.closed) return;
    try {
      this.socket.write(Buffer.from([0x88, 0x00]));
      this.socket.end();
    } catch {
      // Ignore
    }
    this._markClosed();
  }

  _onData(chunk) {
    if (this.buf.length + chunk.length > MAX_FRAME_BYTES + 64) {
      this.close();
      this.socket.destroy();
      return;
    }
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      const masked = Boolean(b1 & 0x80);
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (!masked) {
        this.close();
        this.socket.destroy();
        return;
      }

      if (payloadLen === 126) {
        if (this.buf.length < 4) return;
        payloadLen = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buf.length < 10) return;
        payloadLen = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES || payloadLen < 0 || !Number.isFinite(payloadLen)) {
        this.close();
        this.socket.destroy();
        return;
      }

      const maskLen = 4;
      if (this.buf.length < offset + maskLen + payloadLen) return;

      const mask = this.buf.subarray(offset, offset + 4);
      const payload = Buffer.from(this.buf.subarray(offset + maskLen, offset + maskLen + payloadLen));
      this.buf = this.buf.subarray(offset + maskLen + payloadLen);

      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];

      if (opcode === 0x08) {
        this.close();
        return;
      }
      if (opcode === 0x09) {
        // Ping -> Pong (RFC 6455 control frames must be <= 125 bytes)
        if (payload.length > 125) {
          this.close();
          this.socket.destroy();
          return;
        }
        try { this.socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); } catch {}
        continue;
      }
      if (opcode === 0x01) {
        this.emit('message', payload.toString('utf8'));
      }
    }
  }
}

export function attachWsServer(httpServer, { path = '/ws', onConnection, verify }) {
  const clients = new Set();

  httpServer.on('upgrade', (req, socket) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== path) {
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key || (typeof verify === 'function' && !verify(req))) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(`${key}${WS_MAGIC}`).digest('base64');
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n'));

    const client = new WsLiteClient(socket);
    clients.add(client);
    client.on('close', () => clients.delete(client));
    if (typeof onConnection === 'function') onConnection(client);
  });

  return {
    clients,
    broadcast(obj) {
      if (!clients.size) return;
      const text = JSON.stringify(obj);
      for (const c of clients) c.sendText(text);
    },
    closeAll() {
      for (const c of clients) c.close();
      clients.clear();
    },
  };
}
