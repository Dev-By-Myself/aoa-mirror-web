const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const bytes = hex => Uint8Array.from(hex.split(/\s+/), byte => parseInt(byte, 16));
const empty = new Uint8Array();
const finger = '05 0d 09 22 a1 02 09 42 15 00 25 01 75 01 95 01 81 02 75 07 95 01 81 03 ' +
  '09 51 15 00 25 7f 75 08 95 01 81 02 05 01 09 30 09 31 16 00 00 26 ff 7f 75 10 95 02 81 02 c0';
const touch = {id: 0x4d01, length: 31, descriptor: bytes(
  '05 0d 09 04 a1 01 ' + (finger + ' ').repeat(5) + '05 0d 09 54 15 00 25 05 75 08 95 01 81 02 c0')};
const nav = {id: 0x4d02, length: 2, descriptor: bytes(
  '05 0c 09 01 a1 01 15 00 26 ff 02 19 00 2a ff 02 75 10 95 01 81 00 c0')};
const LIMIT = 32;
const coordinate = value => Math.round(Math.max(0, Math.min(1, value)) * 65535) >> 1;

export function contactReport(contacts) {
  const report = new Uint8Array(touch.length);
  const view = new DataView(report.buffer);
  contacts.forEach(({id, point: [x, y], rotation, down}, i) => {
    const [dx, dy] = [[x,y], [1-y,x], [1-x,1-y], [y,1-x]][rotation];
    report[6*i] = Number(down);
    report[6*i+1] = id;
    view.setUint16(6*i+2, coordinate(dx), true);
    view.setUint16(6*i+4, coordinate(dy), true);
  });
  report[30] = contacts.length;
  return report;
}

export class HidInput {
  constructor(device, onError) {
    this.device = device;
    this.onError = onError;
    this.contacts = new Map();
    this.registered = new Set();
    this.sent = [];
    this.downAt = new Map();
    this.queue = [];
    this.epoch = 0;
    this.busy = false;
    this.closed = false;
  }

  async control(hid, request, index = 0, data = empty) {
    let result;
    try {
      result = await this.device.controlTransferOut(
        {requestType: 'vendor', recipient: 'device', request, value: hid.id, index}, data);
    } catch (cause) {
      const error = new Error(`HID ${request}: ${cause.message}`, {cause});
      error.status = cause.name;
      throw error;
    }
    if (result.status !== 'ok' || result.bytesWritten !== data.length) {
      const error = new Error(`HID ${request}: ${result.status} (${result.bytesWritten}/${data.length})`);
      error.status = result.status;
      throw error;
    }
  }

  async register(hid) {
    if (this.registered.has(hid)) return;
    try {
      await this.control(hid, 54, hid.descriptor.length);
    } catch (error) {
      if (!['stall', 'NetworkError'].includes(error.status) || this.closed) throw error;
      // Remove only this console's stale registration after an interrupted tab.
      try { await this.control(hid, 55); } catch { throw error; }
      await this.control(hid, 54, hid.descriptor.length);
    }
    this.registered.add(hid);
    for (let i = 0; i < hid.descriptor.length; i += 64) {
      await this.control(hid, 56, i, hid.descriptor.subarray(i, i + 64));
    }
    for (const delay of [20, 50, 100, 150, 300, 0]) {
      try {
        await this.control(hid, 57, 0, new Uint8Array(hid.length));
        break;
      } catch (error) {
        if (!delay || !['stall', 'NetworkError'].includes(error.status)) throw error;
        await wait(delay);
      }
    }
    await wait(80);
  }

  async unregister() {
    for (const hid of [...this.registered]) {
      try {
        await this.control(hid, 55);
        this.registered.delete(hid);
      } catch (error) { if (this.device.opened) this.onError(error); }
    }
  }

  enqueue(kind, send) {
    return new Promise(resolve => {
      const last = this.queue.at(-1);
      if (kind === 'move' && last?.kind === 'move') this.queue.pop().resolve(false);
      if (this.queue.length >= LIMIT && kind !== 'release') {
        resolve(false);
        this.releaseAll();
        this.onError(new Error('USB input queue full. Released all touch points.'));
        return;
      }
      this.queue.push({kind, send, resolve});
      this.drain();
    });
  }

  async drain() {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length) {
      const job = this.queue.shift();
      try { job.resolve(await job.send()); }
      catch (error) {
        this.onError(error);
        job.resolve(false);
        this.contacts.clear();
        this.sent = [];
        this.downAt.clear();
        this.epoch++;
        for (const waiting of this.queue.splice(0)) waiting.resolve(false);
        await this.unregister();
        // Never replay a press after an ambiguous transfer failure.
        this.registered.clear();
      }
    }
    this.busy = false;
  }

  frame(kind, contacts) {
    const epoch = this.epoch;
    return this.enqueue(kind, async () => {
      if (this.closed || epoch !== this.epoch) return false;
      await this.register(touch);
      if (this.closed || epoch !== this.epoch) return false;
      if (kind === 'up') {
        const id = contacts.find(contact => !contact.down).id;
        const remaining = 25 - (performance.now() - (this.downAt.get(id) ?? -Infinity));
        if (remaining > 0) await wait(remaining);
        if (this.closed || epoch !== this.epoch) return false;
      }
      await this.control(touch, 57, 0, contactReport(contacts));
      this.sent = contacts.filter(contact => contact.down);
      const ids = new Set(this.sent.map(contact => contact.id));
      for (const id of this.downAt.keys()) if (!ids.has(id)) this.downAt.delete(id);
      for (const id of ids) if (!this.downAt.has(id)) this.downAt.set(id, performance.now());
      return true;
    });
  }

  down(id, point, rotation) {
    if (this.closed || this.contacts.has(id)) return Promise.resolve(false);
    this.contacts.set(id, {id, point, rotation, down: true});
    return this.frame('down', [...this.contacts.values()]);
  }

  move(id, point) {
    const old = this.contacts.get(id);
    if (!old || this.closed) return;
    this.contacts.set(id, {...old, point});
    this.frame('move', [...this.contacts.values()]);
  }

  up(id) {
    const contact = this.contacts.get(id);
    if (!contact) return;
    this.contacts.delete(id);
    return this.frame('up', [...this.contacts.values(), {...contact, down: false}]);
  }

  navigation(usage) {
    const epoch = this.epoch;
    return this.enqueue('navigation', async () => {
      if (this.closed || epoch !== this.epoch) return false;
      await this.register(nav);
      if (this.closed || epoch !== this.epoch) return false;
      try {
        await this.control(nav, 57, 0, Uint8Array.of(usage & 255, usage >> 8));
        await wait(70);
      } finally {
        await this.control(nav, 57, 0, new Uint8Array(2));
      }
      return true;
    });
  }

  releaseAll() {
    this.contacts.clear();
    this.epoch++;
    for (const job of this.queue.splice(0)) job.resolve(false);
    return this.enqueue('release', async () => {
      if (this.sent.length) {
        await this.control(touch, 57, 0, contactReport(this.sent.map(c => ({...c, down: false}))));
        this.sent = [];
      }
      this.downAt.clear();
      if (this.closed) await this.unregister();
      return true;
    });
  }

  close() {
    this.closed = true;
    return this.releaseAll();
  }
}
