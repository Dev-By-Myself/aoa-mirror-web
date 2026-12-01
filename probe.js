import {T, Decoder, encode, equal, selectInterface} from './protocol.js';
import {HidInput} from './hid.js';
import {createEditor, KeymapRuntime, eventPoint, imageBox} from './keymap.js?v=joystick-2';

const $ = id => document.getElementById(id);
const canvas = $('video');
const cursor = $('touch-cursor');
const context = canvas.getContext('2d');
const filters = [0x2d00, 0x2d01, 0x2d04, 0x2d05].map(productId => ({vendorId: 0x18d1, productId}));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const empty = new Uint8Array();
const actions = {back: [0x0224, 'Back'], home: [0x0223, 'Home'], recent: [0x029f, 'Recent apps']};
let active = null;
let pointerId = null;
const orientation = () => canvas.width >= canvas.height ? 'landscape' : 'portrait';
const editor = createEditor(canvas, releaseInputs, updateControls);
const keymap = new KeymapRuntime(() => canControl() && {
  input: active.input, rotation: active.video.config.rotation, width: canvas.width, height: canvas.height,
}, () => editor.bindings(orientation()));

function log(message) {
  const item = document.createElement('li');
  item.textContent = message;
  $('events').append(item);
  while ($('events').children.length > 30) $('events').firstChild.remove();
}

function status(message) {
  $('status').textContent = message;
  log(message);
}

function canControl() {
  return active?.ready && active.video?.shown && active.video.config.control === true &&
    !document.hidden && !editor.editing && !active.navigating;
}

function updateControls() {
  const enabled = canControl();
  $('placeholder').hidden = Boolean(active?.video?.shown);
  $('edit-map').disabled = !enabled && !editor.editing;
  $('edit-map').setAttribute('aria-expanded', String(editor.editing));
  for (const id of Object.keys(actions)) $(id).disabled = !enabled;
  if (!enabled) hideCursor();
}

function hideCursor() {
  cursor.hidden = true;
  canvas.classList.toggle('touch-cursor', false);
}

function showCursor(event, point) {
  if (event.pointerType !== 'mouse' || !point) {
    hideCursor();
    return;
  }
  const box = imageBox(canvas);
  const container = canvas.parentElement.getBoundingClientRect();
  cursor.style.left = `${box.left - container.left + point[0] * box.width}px`;
  cursor.style.top = `${box.top - container.top + point[1] * box.height}px`;
  cursor.hidden = false;
  cursor.classList.toggle('pressed', pointerId !== null);
  canvas.classList.toggle('touch-cursor', true);
}

function releaseInputs() {
  const oldPointer = pointerId;
  pointerId = null;
  if (oldPointer !== null && canvas.hasPointerCapture(oldPointer)) canvas.releasePointerCapture(oldPointer);
  keymap.clear();
  active?.input.releaseAll();
  hideCursor();
  updateControls();
}

function streamStatus(s) {
  if (!s.ready) return;
  const video = s.video;
  const message = video?.shown ? `เชื่อมต่อแล้ว · ${video.config.width} × ${video.config.height}` :
    'เชื่อมต่อ USB แล้ว · กด Start บนมือถือเพื่อแชร์จอ';
  $('status').textContent = message;
}

function clearVideo(s) {
  if (s.video?.decoder?.state !== 'closed') s.video?.decoder?.close();
  s.video = null;
  canvas.width = canvas.height = 1;
  if (editor.editing) editor.close();
  releaseInputs();
  if (active === s) streamStatus(s);
}

function configure(s, payload) {
  clearVideo(s);
  if (payload.length > 24576) throw new Error('Invalid video configuration size');
  const config = JSON.parse(new TextDecoder().decode(payload));
  const {width, height, rotation = 0} = config;
  if (config.codec !== 'h264' || ![width, height, config.stream_id].every(n => Number.isInteger(n) && n > 0) ||
      width > 4096 || height > 4096 || width * height > 4096 * 2160 || ![0, 1, 2, 3].includes(rotation)) {
    throw new Error('Invalid H.264 configuration');
  }
  config.rotation = rotation;
  log(`รับข้อมูลภาพ H.264: ${width} × ${height} · มุม ${rotation * 90}°`);
  if (!globalThis.VideoDecoder) return log('เบราว์เซอร์นี้ไม่มี WebCodecs');
  const csd = Uint8Array.from(atob(config.csd), char => char.charCodeAt(0));
  let sps = -1;
  for (let i = 0; i + 6 < csd.length; i++) {
    if (csd[i] === 0 && csd[i + 1] === 0 && csd[i + 2] === 1 && (csd[i + 3] & 31) === 7) {
      sps = i + 3;
      break;
    }
  }
  if (sps < 0 || csd.length > 16384) return log('ไม่พบข้อมูล SPS แบบ Annex B');
  const profile = Array.from(csd.subarray(sps + 1, sps + 4), n => n.toString(16).padStart(2, '0')).join('');
  const decoderConfig = {codec: 'avc1.' + profile, optimizeForLatency: true};
  const video = {config, csd, decoderConfig, shown: false, needKey: true, part: null, lastFrame: null};
  s.video = video;
  VideoDecoder.isConfigSupported(decoderConfig).then(({supported}) => {
    if (active !== s || s.video !== video) return;
    if (!supported) return log(`WebCodecs ไม่รองรับ ${decoderConfig.codec} ในเครื่องนี้`);
    video.decoder = new VideoDecoder({
      output(frame) {
        try {
          if (active !== s || s.video !== video) return;
          if (!video.shown) {
            canvas.width = frame.displayWidth;
            canvas.height = frame.displayHeight;
            context.drawImage(frame, 0, 0);
            video.shown = true;
            log('ถอดรหัสและแสดงภาพสดได้แล้ว');
            updateControls();
            streamStatus(s);
          } else context.drawImage(frame, 0, 0, canvas.width, canvas.height);
        } finally { frame.close(); }
      },
      error(error) { if (s.video === video) { log(`ถอดรหัส H.264 ไม่สำเร็จ: ${error.message}`); clearVideo(s); } },
    });
    video.decoder.configure(decoderConfig);
  }).catch(error => { if (s.video === video) log(error.message); });
}

function recover(video) {
  video.part = null;
  video.lastFrame = null;
  video.needKey = true;
  video.shown = false;
  video.decoder.reset();
  video.decoder.configure(video.decoderConfig);
  if (editor.editing) editor.close();
  releaseInputs();
}

function decodeVideo(s, payload) {
  const video = s.video;
  if (!video?.decoder || payload.length <= 24) return;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (view.getUint32(0, true) !== video.config.stream_id) return;
  const id = view.getUint32(4, true);
  const index = view.getUint16(8, true);
  const count = view.getUint16(10, true);
  const timestamp = Number(view.getBigUint64(12, true));
  const flags = view.getUint32(20, true);
  if (count < 1 || count > 33 || index >= count || flags > 1 || !Number.isSafeInteger(timestamp)) return recover(video);
  if (index === 0) {
    if (video.part || (video.lastFrame !== null && ((video.lastFrame + 1) >>> 0) !== id) ||
        video.decoder.decodeQueueSize > 4) recover(video);
    if (video.needKey && flags === 0) return;
    video.part = {id, count, timestamp, flags, chunks: [], size: 0};
  }
  const p = video.part;
  if (!p && video.needKey) return;
  if (!p || p.id !== id || p.count !== count || p.flags !== flags || p.timestamp !== timestamp ||
      index !== p.chunks.length) return recover(video);
  const body = payload.subarray(24);
  p.size += body.length;
  if (p.size > 2 * 1024 * 1024) return recover(video);
  p.chunks.push(body);
  if (p.chunks.length !== count) return;
  const prefix = flags ? video.csd : empty;
  const data = new Uint8Array(prefix.length + p.size);
  data.set(prefix);
  let offset = prefix.length;
  for (const chunk of p.chunks) { data.set(chunk, offset); offset += chunk.length; }
  video.part = null;
  video.lastFrame = id;
  video.needKey = false;
  video.decoder.decode(new EncodedVideoChunk({type: flags ? 'key' : 'delta', timestamp, data}));
}

async function sessionRead(s) {
  while (active === s) {
    const result = await s.device.transferIn(s.link.input, 16384);
    if (active !== s) return;
    if (result.status !== 'ok' || !result.data) throw new Error(`USB bulk IN: ${result.status}`);
    const data = new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
    for (const frame of s.decoder.push(data)) {
      if (frame.type === T.CONFIG) configure(s, frame.payload);
      else if (frame.type === T.VIDEO) decodeVideo(s, frame.payload);
      else if (frame.type === T.END) clearVideo(s);
      else if (frame.type === T.ERROR) throw new Error(new TextDecoder().decode(frame.payload));
      else if (s.pending && frame.seq === s.pending.seq && frame.timestamp === s.pending.timestamp) {
        s.pending.resolve(frame);
      }
    }
  }
}

async function exchange(s, type, expected, payload = empty) {
  const seq = ++s.seq;
  const timestamp = BigInt(Math.round(performance.now() * 1000));
  const encoded = encode(type, seq, timestamp, payload);
  let timer;
  try {
    const response = new Promise((resolve, reject) => {
      s.pending = {seq, timestamp, resolve, reject};
      timer = setTimeout(() => reject(new Error(`หมดเวลารอ URB1 type ${expected}`)), 2300);
    });
    const write = async () => {
      for (let offset = 0; offset < encoded.length;) {
        let size = encoded.length - offset;
        if (size % s.link.packetSize === 0) size--;
        const result = await s.device.transferOut(s.link.output, encoded.subarray(offset, offset + size));
        if (result.status !== 'ok' || result.bytesWritten !== size) throw new Error(`USB bulk OUT: ${result.status}`);
        offset += size;
      }
    };
    const [frame] = await Promise.all([response, write()]);
    if (frame.type !== expected || !equal(frame.payload, payload)) throw new Error('URB1 echo mismatch');
  } finally {
    clearTimeout(timer);
    s.pending = null;
  }
}

async function disconnect(s, message) {
  if (active !== s) return;
  active = null;
  clearTimeout(s.next);
  s.pending?.reject(new Error(message));
  clearVideo(s);
  $('disconnect').disabled = true;
  $('disconnect').hidden = true;
  $('connect').hidden = false;
  status(message);
  await Promise.race([s.input.close(), wait(1200)]);
  if (s.device.opened) await s.device.close().catch(() => {});
  $('connect').disabled = false;
}

function heartbeat(s) {
  s.next = setTimeout(async () => {
    if (active !== s) return;
    try {
      if (s.video?.decoder && s.video.needKey) await exchange(s, T.KEYFRAME, T.ACK);
      else await exchange(s, T.PING, T.PONG);
      if (active === s) heartbeat(s);
    } catch (error) { await disconnect(s, error.message); }
  }, 700);
}

async function connect() {
  $('connect').disabled = true;
  let device;
  try {
    const granted = (await navigator.usb.getDevices()).filter(item =>
      filters.some(filter => item.vendorId === filter.vendorId && item.productId === filter.productId));
    device = granted.length === 1 ? granted[0] : await navigator.usb.requestDevice({filters});
  } catch (error) {
    status(error.name === 'NotFoundError' ? 'ยังไม่ได้เลือกมือถือในโหมด AOA' : error.message);
    $('connect').disabled = false;
    return;
  }
  const s = {device, decoder: new Decoder(), seq: 0, input: new HidInput(device, error => {
    if (active?.device !== device) return;
    keymap.clear();
    pointerId = null;
    hideCursor();
    status(error.message);
  })};
  active = s;
  try {
    await device.open();
    s.link = selectInterface(device.configuration);
    await device.claimInterface(s.link.interfaceNumber);
    log(`เปิด AOA interface ${s.link.interfaceNumber} สำเร็จ`);
    $('disconnect').disabled = false;
    $('disconnect').hidden = false;
    $('connect').hidden = true;
    sessionRead(s).catch(error => disconnect(s, error.message));
    await exchange(s, T.HELLO, T.WELCOME, crypto.getRandomValues(new Uint8Array(16)));
    await exchange(s, T.DATA, T.ECHO, crypto.getRandomValues(new Uint8Array(37)));
    s.ready = true;
    log('ส่งและรับ USB bulk ผ่าน');
    streamStatus(s);
    updateControls();
    heartbeat(s);
  } catch (error) { await disconnect(s, error.message); }
}

$('connect').onclick = connect;
$('disconnect').onclick = () => active && disconnect(active, 'ตัดการเชื่อมต่อแล้ว');
$('edit-map').onclick = () => {
  if (editor.editing) editor.close();
  else if (canControl()) editor.open(orientation());
};
for (const [id, [usage, label]] of Object.entries(actions)) {
  $(id).onclick = async () => {
    if (!canControl()) return;
    const s = active;
    releaseInputs();
    s.navigating = true;
    updateControls();
    if (await s.input.navigation(usage)) log(`USB รับคำสั่ง ${label} และรายงานปล่อยแล้ว`);
    s.navigating = false;
    updateControls();
  };
}
canvas.onpointerdown = event => {
  if (event.button !== 0 || pointerId !== null || !canControl()) return;
  const p = eventPoint(event, imageBox(canvas));
  if (!p) return;
  event.preventDefault();
  pointerId = event.pointerId;
  canvas.setPointerCapture(pointerId);
  showCursor(event, p);
  active.input.down(0, p, active.video.config.rotation);
};
canvas.onpointermove = event => {
  if (!canControl()) return;
  const held = event.pointerId === pointerId;
  if (pointerId !== null && !held) return;
  const point = eventPoint(event, imageBox(canvas), held);
  showCursor(event, point);
  if (held) active.input.move(0, point);
};
canvas.onpointerenter = canvas.onpointermove;
canvas.onpointerleave = () => { if (pointerId === null) hideCursor(); };
function finishPointer(event) {
  if (event.pointerId !== pointerId) return;
  pointerId = null;
  active?.input.up(0);
  if (event.type === 'pointerup' && canControl()) showCursor(event, eventPoint(event, imageBox(canvas)));
  else hideCursor();
}
canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = finishPointer;
document.addEventListener('keydown', event => {
  if (editor.editing || event.target?.closest?.('input, textarea, select, [contenteditable]')) return;
  if (event.code === 'Escape') releaseInputs();
  else keymap.keydown(event);
});
document.addEventListener('keyup', event => keymap.keyup(event));
document.addEventListener('visibilitychange', releaseInputs);
window.addEventListener('blur', releaseInputs);
window.addEventListener('pagehide', () => active && disconnect(active, 'ตัดการเชื่อมต่อแล้ว'));
if (navigator.usb) {
  navigator.usb.addEventListener('disconnect', ({device}) => {
    if (active?.device === device) disconnect(active, 'มือถือหลุดจาก USB');
  });
} else {
  $('connect').disabled = true;
  status('WebUSB ใช้ไม่ได้ในหน้านี้ · เปิดผ่าน localhost หรือ HTTPS ใน Chrome/Edge');
}
