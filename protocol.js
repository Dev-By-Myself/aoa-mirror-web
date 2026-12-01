export const T = Object.freeze({
  HELLO: 1, WELCOME: 2, DATA: 3, ECHO: 4, PING: 5, PONG: 6, ERROR: 8,
  CONFIG: 9, VIDEO: 10, END: 11, KEYFRAME: 12, ACK: 13,
});
const HEADER = 32;
const MAGIC = 0x31425255;
const crcTable = Uint32Array.from({length: 256}, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});
function crc(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
  return (value ^ 0xffffffff) >>> 0;
}
export const equal = (a, b) => a.length === b.length && a.every((byte, index) => byte === b[index]);

export function encode(type, seq, timestamp, payload) {
  if (payload.length > 65536) throw new Error('Oversized URB1 payload');
  const bytes = new Uint8Array(HEADER + payload.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint8(4, 1);
  view.setUint8(5, type);
  view.setUint32(8, seq, true);
  view.setUint32(12, payload.length, true);
  view.setBigUint64(16, timestamp, true);
  view.setUint32(24, crc(payload), true);
  view.setUint32(28, crc(bytes.subarray(0, 28)), true);
  bytes.set(payload, HEADER);
  return bytes;
}

export class Decoder {
  #tail = new Uint8Array();

  push(chunk) {
    if (chunk.length > 16384) throw new Error('Oversized USB read');
    const bytes = new Uint8Array(this.#tail.length + chunk.length);
    bytes.set(this.#tail);
    bytes.set(chunk, this.#tail.length);
    const view = new DataView(bytes.buffer);
    const frames = [];
    let cursor = 0;
    while (bytes.length - cursor >= HEADER) {
      const type = view.getUint8(cursor + 5);
      const length = view.getUint32(cursor + 12, true);
      if (view.getUint32(cursor, true) !== MAGIC || view.getUint8(cursor + 4) !== 1 ||
          view.getUint16(cursor + 6, true) || type < 1 || type > 13 || length > 65536 ||
          crc(bytes.subarray(cursor, cursor + 28)) !== view.getUint32(cursor + 28, true)) {
        cursor++;
        continue;
      }
      const end = cursor + HEADER + length;
      if (end > bytes.length) break;
      const payload = bytes.slice(cursor + HEADER, end);
      if (crc(payload) !== view.getUint32(cursor + 24, true)) throw new Error('URB1 payload CRC mismatch');
      frames.push({type, payload, seq: view.getUint32(cursor + 8, true),
        timestamp: view.getBigUint64(cursor + 16, true)});
      cursor = end;
    }
    this.#tail = bytes.slice(cursor);
    return frames;
  }
}

export function selectInterface(configuration) {
  const interfaces = configuration?.interfaces.filter(({alternate: a}) => a && a.alternateSetting === 0 &&
    a.interfaceClass === 255 && a.interfaceSubclass === 255 && a.interfaceProtocol === 0);
  if (interfaces?.length !== 1) throw new Error('Expected exactly one usable AOA interface');
  const [{interfaceNumber, alternate: {endpoints}}] = interfaces;
  const input = endpoints.filter(e => e.type === 'bulk' && e.direction === 'in');
  const output = endpoints.filter(e => e.type === 'bulk' && e.direction === 'out');
  if (input.length !== 1 || output.length !== 1 || !Number.isInteger(output[0].packetSize) ||
      output[0].packetSize < 8) throw new Error('No AOA USB bulk IN and OUT endpoints found');
  return {interfaceNumber, input: input[0].endpointNumber, output: output[0].endpointNumber,
    packetSize: output[0].packetSize};
}

export function touchReport(x, y, rotation, down) {
  const [dx, dy] = [[x,y], [65535-y,x], [65535-x,65535-y], [y,65535-x]][rotation];
  const bytes = new Uint8Array(31);
  const view = new DataView(bytes.buffer);
  bytes[0] = Number(down);
  view.setUint16(2, dx >> 1, true);
  view.setUint16(4, dy >> 1, true);
  bytes[30] = 1;
  return bytes;
}
