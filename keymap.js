const KEY = 'aoa-mirror-keymap-v1';
const modes = ['Push', 'Toggle', 'Push Time'];
const directions = {KeyW: [0, -1], KeyA: [-1, 0], KeyS: [0, 1], KeyD: [1, 0]};
const JOYSTICK_SETTLE_MS = 120;
const JOYSTICK_RAMP_MS = 100;
const modifiers = {Control: 1, Alt: 2, Shift: 4, Meta: 8};
const mod = e => Number(e.ctrlKey) | (Number(e.altKey) << 1) | (Number(e.shiftKey) << 2) | (Number(e.metaKey) << 3);
const clamp = n => Math.max(0, Math.min(1, n));
const point = (x, y) => [clamp(x), clamp(y)];

export function imageBox(canvas) {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
  const width = canvas.width * scale;
  const height = canvas.height * scale;
  return {left: rect.left + (rect.width-width)/2, top: rect.top + (rect.height-height)/2, width, height};
}

export function eventPoint(event, box, bounded = false) {
  const x = (event.clientX-box.left)/box.width;
  const y = (event.clientY-box.top)/box.height;
  return bounded ? point(x,y) : x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x,y] : null;
}

function readProfiles() {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY));
    if (stored.profiles.some(p => p.name === stored.selected)) return stored;
  } catch {}
  return {selected: 'Default', profiles: [{name: 'Default', portrait: [], landscape: []}]};
}

export class KeymapRuntime {
  constructor(surface, bindings) {
    this.surface = surface;
    this.bindings = bindings;
    this.pressed = new Map();
    this.holds = new Map();
    this.wasd = new Set();
  }

  keydown(event) {
    const s = this.surface();
    if (!s || event.isComposing || !event.code) return;
    const mask = mod(event);
    const bindings = this.bindings();
    const binding = bindings.find(b => b.kind === 'key' && b.code === event.code && b.mask === mask);
    const joystick = !mask && directions[event.code] && bindings.find(b => b.kind === 'wasd');
    if (!binding && !joystick) return;
    event.preventDefault();
    if (event.repeat || this.pressed.has(event.code)) return;
    this.pressed.set(event.code, joystick || binding);
    if (joystick) {
      this.wasd.add(event.code);
      this.updateJoystick(s, joystick);
      return;
    }
    if (this.holds.has(binding)) {
      if (binding.mode === 'Toggle') this.lift(binding);
      return;
    }
    const id = [2, 3, 4].find(slot => ![...this.holds.values()].some(h => h.id === slot));
    if (id === undefined) return;
    const hold = {id, input: s.input};
    this.holds.set(binding, hold);
    s.input.down(id, binding.point, s.rotation).then(sent => {
      if (this.holds.get(binding) !== hold) return;
      if (!sent) this.lift(binding);
      else if (binding.mode === 'Push Time') hold.timer = setTimeout(() => this.lift(binding), binding.duration);
    });
  }

  keyup(event) {
    for (const [code, binding] of this.pressed) {
      const released = code === event.code;
      if (!released && !(binding.mask & modifiers[event.key])) continue;
      if (released) {
        event.preventDefault();
        this.pressed.delete(code);
      }
      if (binding.mode === 'Push') this.lift(binding);
      if (binding.kind === 'wasd') {
        this.wasd.delete(code);
        const s = this.surface();
        if (s) this.updateJoystick(s, binding);
      }
    }
  }

  lift(binding) {
    const hold = this.holds.get(binding);
    if (!hold) return;
    clearTimeout(hold.timer);
    hold.input.up(hold.id);
    this.holds.delete(binding);
  }

  updateJoystick(s, binding) {
    if (!this.wasd.size) {
      this.joy = null;
      s.input.up(1);
      return;
    }
    if (!this.joy) {
      const joy = {start: Infinity, lastPoint: binding.point};
      this.joy = joy;
      s.input.down(1, binding.point, s.rotation).then(sent => {
        if (this.joy !== joy) return;
        if (!sent) { this.joy = null; return; }
        joy.start = performance.now();
        const tick = () => {
          if (this.joy !== joy || !this.surface()) return;
          const ratio = this.joystickRatio();
          if (ratio > 0) this.moveJoystick(s, binding, ratio);
          if (ratio < 1) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return;
    }
    const ratio = this.joystickRatio();
    if (ratio > 0) this.moveJoystick(s, binding, ratio);
  }

  joystickRatio() {
    return clamp((performance.now() - this.joy.start - JOYSTICK_SETTLE_MS) / JOYSTICK_RAMP_MS);
  }

  moveJoystick(s, binding, ratio) {
    let x = 0, y = 0;
    for (const code of this.wasd) { x += directions[code][0]; y += directions[code][1]; }
    const radius = binding.radius * Math.min(s.width, s.height) * ratio / (Math.hypot(x,y) || 1);
    const next = point(binding.point[0]+x*radius/s.width, binding.point[1]+y*radius/s.height);
    if (next.every((coordinate, i) => coordinate === this.joy.lastPoint[i])) return;
    this.joy.lastPoint = next;
    s.input.move(1, next);
  }

  clear() {
    for (const hold of this.holds.values()) clearTimeout(hold.timer);
    this.holds.clear();
    this.pressed.clear();
    this.wasd.clear();
    this.joy = null;
  }
}

export function createEditor(canvas, cancelInput, changed) {
  const $ = id => document.getElementById(id);
  const toolbar = $('mapping');
  const layer = $('map-layer');
  const form = $('map-options');
  const profile = $('map-profile');
  const mode = $('map-mode');
  const duration = $('map-duration');
  const key = $('map-key');
  const note = $('map-note');
  let saved = readProfiles(), draft, side, selected, placing, captured;
  let displayBox;
  const current = state => state.profiles.find(p => p.name === state.selected);
  const bindings = () => current(draft)[side];

  function positionLayer() {
    displayBox = imageBox(canvas);
    const outer = canvas.parentElement.getBoundingClientRect();
    Object.assign(layer.style, {left: `${displayBox.left-outer.left}px`, top: `${displayBox.top-outer.top}px`,
      width: `${displayBox.width}px`, height: `${displayBox.height}px`});
  }

  function layout() {
    if (!draft) return;
    positionLayer();
    layer.replaceChildren();
    for (const binding of bindings()) {
      const marker = document.createElement('button');
      marker.className = 'map-marker';
      marker.textContent = binding.kind === 'wasd' ? 'WASD' : binding.label || 'Press a key';
      Object.assign(marker.style, {left: `${binding.point[0]*100}%`, top: `${binding.point[1]*100}%`});
      marker.setAttribute('aria-pressed', String(binding === selected));
      marker.onpointerdown = event => drag(event, binding, false);
      marker.onclick = () => select(binding);
      if (binding.kind === 'wasd') {
        const ring = document.createElement('div');
        ring.className = 'map-ring';
        const diameter = 2 * binding.radius * Math.min(displayBox.width, displayBox.height);
        Object.assign(ring.style, {left: marker.style.left, top: marker.style.top, width: `${diameter}px`, height: `${diameter}px`});
        if (binding === selected) {
          const handle = document.createElement('button');
          handle.className = 'map-handle';
          handle.setAttribute('aria-label', 'Resize joystick');
          handle.onpointerdown = event => drag(event, binding, true);
          ring.append(handle);
        }
        layer.append(ring);
      }
      layer.append(marker);
    }
  }

  function drag(event, binding, resizing) {
    if (event.button !== 0 || !draft) return;
    event.stopPropagation();
    const start = [event.clientX, event.clientY];
    const origin = binding.point;
    layer.setPointerCapture(event.pointerId);
    layer.onpointermove = move => {
      if (resizing) {
        const x = Math.abs(move.clientX - displayBox.left - origin[0]*displayBox.width);
        const y = Math.abs(move.clientY - displayBox.top - origin[1]*displayBox.height);
        binding.radius = Math.min(.45, Math.max(.01, Math.max(x,y)/Math.min(displayBox.width,displayBox.height)));
      } else {
        binding.point = point(origin[0]+(move.clientX-start[0])/displayBox.width,
          origin[1]+(move.clientY-start[1])/displayBox.height);
      }
      layout();
    };
    layer.onlostpointercapture = () => { layer.onpointermove = null; };
    select(binding);
  }

  function select(binding) {
    selected = binding;
    captured = binding?.code ? {code: binding.code, mask: binding.mask, label: binding.label} : null;
    form.hidden = binding?.kind !== 'key';
    $('map-remove').disabled = !binding;
    if (!form.hidden) {
      key.value = binding.label || '';
      mode.value = binding.mode;
      duration.value = binding.duration;
      duration.disabled = mode.value !== 'Push Time';
    }
    layout();
  }

  function add(kind, event) {
    const p = eventPoint(event, displayBox);
    if (!p) return;
    const list = bindings();
    const old = kind === 'wasd' && list.find(b => b.kind === 'wasd');
    if (kind === 'wasd' && list.some(b => b.kind === 'key' && !b.mask && directions[b.code])) {
      note.textContent = 'Reassign existing W, A, S, and D bindings before adding a joystick.';
      return;
    }
    if (!old && list.length >= 24) { note.textContent = 'Each layout supports up to 24 controls.'; return; }
    const binding = old || (kind === 'wasd' ? {kind, radius: .09} : {kind, mode: 'Push', duration: 150});
    binding.point = p;
    if (!old) list.push(binding);
    placing = null;
    note.textContent = kind === 'wasd' ? 'Drag the center to move the joystick or drag a corner to resize it.' : 'Press the key or shortcut you want to assign.';
    select(binding);
    if (kind === 'key') key.focus();
  }

  function refreshProfiles() {
    profile.replaceChildren(...draft.profiles.map(p => new Option(p.name, p.name)));
    profile.value = draft.selected;
    select(null);
  }

  function close() {
    draft = null;
    placing = null;
    toolbar.hidden = layer.hidden = true;
    layer.replaceChildren();
    changed();
  }

  $('map-add-key').onclick = () => { placing = 'key'; note.textContent = 'Click where you want the touch button.'; };
  $('map-add-wasd').onclick = () => { placing = 'wasd'; note.textContent = 'Click where you want the joystick center.'; };
  for (const [id, kind] of [['map-add-key', 'key'], ['map-add-wasd', 'wasd']]) {
    $(id).ondragstart = event => { event.dataTransfer.setData('text/plain', kind); };
  }
  layer.ondragover = event => event.preventDefault();
  layer.ondrop = event => {
    event.preventDefault();
    const kind = event.dataTransfer.getData('text/plain');
    if (kind === 'key' || kind === 'wasd') add(kind, event);
  };
  layer.onclick = event => { if (event.target === layer && placing) add(placing, event); };
  profile.onchange = () => { draft.selected = profile.value; select(null); };
  $('map-new').onclick = () => {
    const field = $('map-name');
    const name = field.value.trim();
    if (!name || draft.profiles.some(p => p.name === name)) return;
    draft.profiles.push({name, portrait: [], landscape: []});
    draft.selected = name;
    field.value = '';
    refreshProfiles();
  };
  key.onkeydown = event => {
    if (modifiers[event.key] || ['Tab', 'Escape', 'Unidentified'].includes(event.key) || !event.code) return;
    event.preventDefault();
    const label = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift',
      event.metaKey && 'Meta', event.key === ' ' ? 'Space' : event.key.toUpperCase()].filter(Boolean).join('+');
    captured = {code: event.code, mask: mod(event), label};
    key.value = label;
  };
  mode.onchange = () => { duration.disabled = mode.value !== 'Push Time'; };
  form.onsubmit = event => {
    event.preventDefault();
    if (!captured || !modes.includes(mode.value)) { note.textContent = 'Press a key before saving.'; return; }
    if (bindings().some(b => b !== selected && b.code === captured.code && b.mask === captured.mask)) {
      note.textContent = 'This key is already assigned to another control.';
      return;
    }
    if (!captured.mask && directions[captured.code] && bindings().some(b => b.kind === 'wasd')) {
      note.textContent = 'This key is assigned to the WASD joystick.';
      return;
    }
    Object.assign(selected, captured, {mode: mode.value, duration: Number(duration.value)});
    note.textContent = 'Key saved.';
    select(null);
  };
  $('map-remove').onclick = () => { bindings().splice(bindings().indexOf(selected), 1); select(null); };
  $('map-cancel').onclick = close;
  $('map-save').onclick = () => {
    if (bindings().some(b => b.kind === 'key' && !b.code)) { note.textContent = 'Assign a key to each touch button before saving.'; return; }
    try { localStorage.setItem(KEY, JSON.stringify(draft)); }
    catch { note.textContent = 'The browser could not save this profile.'; return; }
    saved = draft;
    close();
  };
  new ResizeObserver(layout).observe(canvas);
  return {
    get editing() { return Boolean(draft); },
    bindings: orientation => current(saved)[orientation],
    open(orientation) {
      cancelInput();
      draft = structuredClone(saved);
      side = orientation;
      toolbar.hidden = layer.hidden = false;
      note.textContent = 'Drag a touch button or joystick onto the preview.';
      refreshProfiles();
      changed();
    },
    close,
  };
}
