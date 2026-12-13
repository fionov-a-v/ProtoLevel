// Минимальный WebSocket-сервер (RFC 6455) без зависимостей: текстовые сообщения, фрагменты, ping/pong, закрытие.
// Нужен только для связи MCP-сервера с вкладкой редактора на этом же компьютере.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Значение Sec-WebSocket-Accept для ключа клиента. */
export const acceptKey = (key) => createHash('sha1').update(key + GUID).digest('base64');

/** Ответ 101 на запрос апгрейда (заголовки уже проверены вызывающим). */
export function handshake(socket, key) {
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
}

/** Соединение поверх сокета после рукопожатия. События: 'message' (строка), 'close'. */
export class WsConnection extends EventEmitter {
  constructor(socket, { maxMessage = 64 * 1024 * 1024, pingMs = 25000 } = {}) {
    super();
    this.socket = socket;
    this.max = maxMessage;
    this.buf = Buffer.alloc(0);
    this.frags = null;
    this.fragOp = 0;
    this.fragLen = 0;
    this.closed = false;
    this.alive = true;
    socket.setNoDelay(true);
    socket.on('data', (d) => this._onData(d));
    socket.on('close', () => this._closed());
    socket.on('error', () => this._closed());
    // соединение молчит дольше двух периодов — считаем его оборванным (вкладку закрыли, ноутбук уснул)
    this.pinger = setInterval(() => {
      if (!this.alive) { this.socket.destroy(); return; }
      this.alive = false;
      this._frame(0x9, Buffer.alloc(0));
    }, pingMs);
    this.pinger.unref?.();
  }

  send(text) {
    if (!this.closed) this._frame(0x1, Buffer.from(String(text), 'utf8'));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const r = Buffer.from(String(reason).slice(0, 120), 'utf8');
    const p = Buffer.alloc(2 + r.length);
    p.writeUInt16BE(code, 0);
    r.copy(p, 2);
    this._frame(0x8, p);
    this.socket.end();
    this._closed();
  }

  _frame(op, payload) {
    if (this.socket.destroyed) return;
    const n = payload.length;
    let head;
    if (n < 126) head = Buffer.from([0x80 | op, n]);
    else if (n < 65536) head = Buffer.from([0x80 | op, 126, n >> 8, n & 255]);
    else {
      head = Buffer.alloc(10);
      head[0] = 0x80 | op;
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(n), 2);
    }
    this.socket.write(Buffer.concat([head, payload]));
  }

  _onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if (this.closed || this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(this.max)) { this.close(1009, 'message too big'); return; }
        len = Number(big); off = 10;
      }
      if (!masked) { this.close(1002, 'client frames must be masked'); return; }
      if (len > this.max) { this.close(1009, 'message too big'); return; }
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(off + 4 + len);
      this.alive = true;

      if (op === 0x8) { this.close(); return; }
      if (op === 0x9) { this._frame(0xa, payload); continue; }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x2) {
        if (this.frags) { this.close(1002, 'unexpected new message'); return; }
        this.frags = [payload]; this.fragOp = op; this.fragLen = len;
      } else if (op === 0x0 && this.frags) {
        this.frags.push(payload); this.fragLen += len;
      } else { this.close(1002, 'bad opcode'); return; }
      if (this.fragLen > this.max) { this.close(1009, 'message too big'); return; }
      if (fin) {
        const msg = Buffer.concat(this.frags);
        const isText = this.fragOp === 0x1;
        this.frags = null;
        if (isText) this.emit('message', msg.toString('utf8'));
      }
    }
  }

  _closed() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pinger);
    this.emit('close');
  }
}
