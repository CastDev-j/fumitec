/*
 * Comprobaciones de la logica pura de la app, ejecutables sin telefono ni placa.
 *
 * Uso (desde fumitec-movil):
 *   node node_modules/typescript/bin/tsc src/protocol.ts src/codec.ts \
 *        src/demo.ts src/framing.ts src/schedule.ts --ignoreConfig --outDir .check \
 *        --module commonjs --target es2020 --skipLibCheck
 *   node scripts/check-protocol.js
 *
 * tsc usa `src` como raiz comun, asi que la salida queda en .check/*.js.
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const OUT = path.join(__dirname, '..', '.check');
const { utf8ToBase64, base64ToUtf8 } = require(path.join(OUT, 'codec.js'));
const { parseMessage, fmtMinOfDay, fmtUptime, fmtBytes, fmtRssi } = require(path.join(OUT, 'protocol.js'));
const { JsonFrameAssembler } = require(path.join(OUT, 'framing.js'));
const { DemoDevice } = require(path.join(OUT, 'demo.js'));
const {
  configFromSlots,
  timesFrom,
  slotsFrom,
  slotsOverCap,
  DEFAULT_CFG,
} = require(path.join(OUT, 'schedule.js'));

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('  ok  ' + name);
}

const MESH = 240; /* BLE_NOTIFY_CHUNK del firmware */

/** Parte un JSON como lo hace ble_gatt.c: base64 y trozos de 240 B. */
function firmwareChunks(json) {
  const b64 = utf8ToBase64(json);
  const out = [];
  for (let i = 0; i < b64.length; i += MESH) out.push(b64.slice(i, i + MESH));
  return out;
}

function stateJson(extra = {}) {
  return JSON.stringify({
    type: 'state',
    ch1: false,
    ch2: false,
    timer1_rem: 0,
    timer2_rem: 0,
    timer1_total: 0,
    timer2_total: 0,
    timed1: false,
    timed2: false,
    emergency: false,
    mode: 'AP',
    ssid: 'FumiTec',
    ap_ip: '192.168.4.1',
    sta_ip: '0.0.0.0',
    rssi: -127,
    station_count: 0,
    uptime_s: 12,
    heap: 178000,
    synced: true,
    weekday: 1,
    hhmm: 510,
    sta_ssid: '',
    sta_connected: false,
    ...extra,
  });
}

console.log('codec base64/UTF-8');
check('roundtrip ASCII, acentos y emoji', () => {
  for (const s of ['{"type":"state"}', 'Fumigación', 'Red de José', '🌱 rociado']) {
    assert.equal(base64ToUtf8(utf8ToBase64(s)), s);
  }
});

console.log('base64 del firmware (espejo del algoritmo en ble_gatt.c)');
/* Reproduccion 1:1 de b64_encode()/b64_decode() de ble_gatt.c. El firmware no
 * se puede ejecutar aqui (no hay compilador de host ni QEMU), asi que validamos
 * SU algoritmo contra la implementacion de referencia de Node y contra el codec
 * de la app, que es justo lo que importa en el enlace BLE. */
function cB64Encode(bytes) {
  const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] & 0xff;
    const b1 = i + 1 < bytes.length ? bytes[i + 1] & 0xff : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] & 0xff : 0;
    out += T[(b0 >> 2) & 0x3f];
    out += T[((b0 & 0x03) << 4) | ((b1 >> 4) & 0x0f)];
    out += i + 1 < bytes.length ? T[((b1 & 0x0f) << 2) | ((b2 >> 6) & 0x03)] : '=';
    out += i + 2 < bytes.length ? T[b2 & 0x3f] : '=';
  }
  return out;
}
function cB64Decode(b64, outMax = 1 << 20) {
  const val = (c) => {
    if (c >= 'A' && c <= 'Z') return c.charCodeAt(0) - 65;
    if (c >= 'a' && c <= 'z') return c.charCodeAt(0) - 97 + 26;
    if (c >= '0' && c <= '9') return c.charCodeAt(0) - 48 + 52;
    if (c === '+') return 62;
    if (c === '/') return 63;
    return -1;
  };
  let acc = 0;
  let nbits = 0;
  const out = [];
  for (const ch of b64) {
    if (ch === '=') break;
    const v = val(ch);
    if (v < 0) continue; /* salta espacios/nuevas lineas, como el firmware */
    acc = (acc << 6) | v;
    nbits += 6;
    if (nbits >= 8) {
      nbits -= 8;
      if (out.length >= outMax) return -1;
      out.push((acc >> nbits) & 0xff);
    }
  }
  return out;
}

check('cB64Encode coincide con Node en longitudes limite', () => {
  for (let len = 0; len <= 20; len++) {
    const bytes = [];
    for (let i = 0; i < len; i++) bytes.push((i * 37 + len * 11) & 0xff);
    assert.equal(cB64Encode(bytes), Buffer.from(bytes).toString('base64'), `len=${len}`);
  }
});

check('cB64Encode/Decode roundtrip sobre JSON reales', () => {
  const samples = [
    '{"type":"command","channel":1,"action":"on"}',
    '{"type":"state","ssid":"Red de José","ch1":true}',
    'Fumigación automática 🌱',
    JSON.stringify({ type: 'schedule-set', slot: 15, weekdays: 127, hour: 23, minute: 59, duration: 3600, channel: 3 }),
  ];
  for (const s of samples) {
    const bytes = Array.from(Buffer.from(s, 'utf8'));
    const enc = cB64Encode(bytes);
    assert.equal(enc, Buffer.from(s, 'utf8').toString('base64'), `encode: ${s}`);
    assert.deepEqual(cB64Decode(enc), bytes, `decode: ${s}`);
  }
});

check('cB64Decode tolera saltos de linea y se detiene en =', () => {
  const bytes = Array.from(Buffer.from('hola mundo', 'utf8'));
  const b64 = cB64Encode(bytes);
  assert.deepEqual(cB64Decode(b64.split('').join('\n')), bytes);
  assert.deepEqual(cB64Decode('   ' + b64 + '  '), bytes);
});

check('el codec del firmware y el de la app son interoperables', () => {
  const msg = '{"type":"timer","channel":2,"duration":120}';
  /* la app codifica, el firmware decodifica */
  assert.deepEqual(
    cB64Decode(utf8ToBase64(msg)),
    Array.from(Buffer.from(msg, 'utf8'))
  );
  /* el firmware codifica, la app decodifica */
  assert.equal(base64ToUtf8(cB64Encode(Array.from(Buffer.from(msg, 'utf8')))), msg);
});

console.log('reensamblado de tramas BLE');
check('una trama fragmentada se entrega una sola vez, al final', () => {
  const chunks = firmwareChunks(stateJson());
  assert.ok(chunks.length > 1, 'la trama debe ocupar varios trozos');

  const asm = new JsonFrameAssembler();
  for (let i = 0; i < chunks.length - 1; i++) {
    assert.equal(asm.push(chunks[i]).length, 0, 'no debe emitir antes de tiempo');
  }
  const got = asm.push(chunks[chunks.length - 1]);
  assert.equal(got.length, 1);
  assert.equal(got[0].type, 'state');
});

check('tramas consecutivas no se mezclan', () => {
  const a = firmwareChunks(stateJson({ ch1: true }));
  const b = firmwareChunks(JSON.stringify({ type: 'schedules', slots: [] }));
  const asm = new JsonFrameAssembler();
  const got = [...a, ...b].flatMap((c) => asm.push(c));
  assert.equal(got.length, 2);
  assert.equal(got[0].type, 'state');
  assert.equal(got[0].ch1, true);
  assert.equal(got[1].type, 'schedules');
});

check('una trama a medias se descarta por inactividad', () => {
  const chunks = firmwareChunks(stateJson());
  const asm = new JsonFrameAssembler(16384, 100);
  assert.equal(asm.push(chunks[0], 1000).length, 0);
  /* El ultimo trozo llega tarde: el buffer ya se reinicio, asi que no cierra. */
  assert.equal(asm.push(chunks[chunks.length - 1], 5000).length, 0);
});

check('basura que no es JSON no se despacha', () => {
  const asm = new JsonFrameAssembler();
  assert.equal(asm.push(utf8ToBase64('{"type":"otro"}')).length, 0);
});

console.log('protocolo');
check('hhmm del cable se normaliza a minuteOfDay', () => {
  const m = parseMessage(stateJson({ hhmm: 510 }));
  assert.equal(m.minuteOfDay, 510);
  assert.equal(m.hhmm, undefined);
});

check('formato de hora local', () => {
  assert.equal(fmtMinOfDay(510), '08:30');
  assert.equal(fmtMinOfDay(0), '00:00');
  assert.equal(fmtMinOfDay(1439), '23:59');
  assert.equal(fmtMinOfDay(-1), '--:--');
});

check('formato de diagnostico', () => {
  assert.equal(fmtUptime(45), '45 s');
  assert.equal(fmtUptime(600), '10 min');
  assert.equal(fmtUptime(3600 + 300), '1 h 05 min');
  assert.equal(fmtBytes(178000), '174 kB');
  assert.equal(fmtRssi(-50), 'excelente');
  assert.equal(fmtRssi(-127), 'sin datos');
});

console.log('programador (dias × veces → 16 slots)');
check('slotsFrom/configFromSlots redondean sin perderse', () => {
  const cfg = { weekdays: 0x1f, startMin: 8 * 60, times: 3, duration: 90 };
  const slots = slotsFrom(cfg);
  assert.equal(slots.length, 5 * 3);
  assert.ok(slots.every((s) => s.channel === 3));
  assert.ok(slots.every((s) => s.enable === true));

  const back = configFromSlots(slots);
  assert.deepEqual(back, cfg);
});

check('slotsFrom nunca pasa de 16 (limite del firmware)', () => {
  const cfg = { weekdays: 0x7f, startMin: 0, times: 8, duration: 60 };
  assert.ok(slotsOverCap(cfg));
  const slots = slotsFrom(cfg);
  assert.ok(slots.length <= 16);
  assert.equal(slots[15].slot, 15);
});

check('slotsOverCap detecta el exceso', () => {
  /* 0x1f = 5 días */
  assert.equal(slotsOverCap({ weekdays: 0x1f, startMin: 0, times: 3, duration: 60 }), false);
  assert.equal(slotsOverCap({ weekdays: 0x1f, startMin: 0, times: 4, duration: 60 }), true);
  assert.equal(slotsOverCap(DEFAULT_CFG), false);
});

check('timesFrom reparte uniformemente sin pasarse de medianoche', () => {
  const t = timesFrom({ weekdays: 0, startMin: 6 * 60, times: 2, duration: 120 });
  assert.equal(t.length, 2);
  assert.equal(t[0], 360);
  assert.ok(t[1] >= t[0] && t[1] <= 1439);

  const last = timesFrom({ weekdays: 0, startMin: 23 * 60 + 30, times: 3, duration: 120 });
  assert.ok(last.every((m) => m >= 0 && m <= 1439));
});

console.log('dispositivo simulado');
check('sync pone el reloj en hora', () => {
  const d = new DemoDevice();
  assert.equal(parseMessage(d.state()).synced, false);
  d.command(JSON.stringify({ type: 'sync', epoch: Math.floor(Date.now() / 1000), tz_offset: 0 }));
  const st = parseMessage(d.state());
  assert.equal(st.synced, true);
  assert.ok(st.minuteOfDay >= 0 && st.minuteOfDay <= 1439);
  assert.ok(st.weekday >= 1 && st.weekday <= 7);
});

check('temporizador por canal y apagado al vencer', () => {
  const d = new DemoDevice();
  d.command(JSON.stringify({ type: 'sync', epoch: Math.floor(Date.now() / 1000), tz_offset: 0 }));
  /* A 600x, un minuto simulado son 100 ms reales. */
  d.setSpeed(600);
  d.command(JSON.stringify({ type: 'timer', channel: 1, duration: 60 }));
  let st = parseMessage(d.state());
  assert.equal(st.ch1, true);
  assert.equal(st.timed1, true);
  assert.equal(st.timer1_total, 60);
  assert.ok(st.timer1_rem > 0 && st.timer1_rem <= 60);
  assert.equal(st.ch2, false);

  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  d.tick();
  st = parseMessage(d.state());
  assert.equal(st.ch1, false);
  assert.equal(st.timed1, false);
});

check('acelerar el reloj tambien acorta un temporizador ya lanzado', () => {
  const d = new DemoDevice();
  d.command(JSON.stringify({ type: 'timer', channel: 1, duration: 120 }));
  const before = parseMessage(d.state()).timer1_rem;
  assert.equal(before, 120);

  d.setSpeed(600);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  d.tick();
  assert.equal(parseMessage(d.state()).ch1, false);
});

check('paro de emergencia apaga todo', () => {
  const d = new DemoDevice();
  d.command(JSON.stringify({ type: 'timer', channel: 1, duration: 60 }));
  d.command(JSON.stringify({ type: 'timer', channel: 2, duration: 60 }));
  d.command(JSON.stringify({ type: 'stop' }));
  const st = parseMessage(d.state());
  assert.equal(st.emergency, true);
  assert.equal(st.ch1, false);
  assert.equal(st.ch2, false);
});

check('un comando rearma el sistema tras la emergencia', () => {
  const d = new DemoDevice();
  d.command(JSON.stringify({ type: 'stop' }));
  d.command(JSON.stringify({ type: 'command', channel: 1, action: 'on' }));
  const st = parseMessage(d.state());
  assert.equal(st.emergency, false);
  assert.equal(st.ch1, true);
  assert.equal(st.timed1, false, 'encendido manual no lleva temporizador');
});

check('el programador dispara el slot de esta misma hora', () => {
  const d = new DemoDevice();
  const nowSec = Math.floor(Date.now() / 1000);
  d.command(JSON.stringify({ type: 'sync', epoch: nowSec, tz_offset: 0 }));

  const sod = nowSec % 86400;
  const dow = (Math.floor(nowSec / 86400) + 4) % 7;
  const bit = 1 << (dow === 0 ? 6 : dow - 1);

  d.command(
    JSON.stringify({
      type: 'schedule-set',
      slot: 0,
      enable: true,
      weekdays: bit,
      hour: Math.floor(sod / 3600),
      minute: Math.floor((sod % 3600) / 60),
      duration: 45,
      channel: 3,
    })
  );
  d.tick();
  const st = parseMessage(d.state());
  assert.equal(st.timed1, true);
  assert.equal(st.timed2, true, 'channel 3 enciende las dos bombas');
  assert.equal(st.timer1_total, 45);

  /* Un segundo disparo el mismo dia no debe repetirse. */
  d.command(JSON.stringify({ type: 'stop' }));
  d.tick();
  const st2 = parseMessage(d.state());
  assert.equal(st2.ch1, false);
});

check('schedule-list devuelve los 16 slots', () => {
  const d = new DemoDevice();
  const out = d.command(JSON.stringify({ type: 'schedule-list' }));
  assert.equal(out.length, 1);
  const payload = JSON.parse(out[0]);
  assert.equal(payload.type, 'schedules');
  assert.equal(payload.slots.length, 16);
  assert.equal(payload.slots[0].slot, 0);
});

check('wifi-scan entrega redes tras el retardo', () => {
  const d = new DemoDevice();
  d.command(JSON.stringify({ type: 'wifi-scan' }));
  assert.equal(d.tick().length, 0, 'todavia no hay resultado');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  const out = d.tick();
  assert.equal(out.length, 1);
  const payload = JSON.parse(out[0]);
  assert.equal(payload.type, 'wifis');
  assert.ok(payload.nets.length > 0);
  assert.ok(payload.nets[0].rssi >= payload.nets[1].rssi, 'ordenadas por senal');
});

check('wifi-set deja la ESP32 conectada al router', () => {
  const d = new DemoDevice();
  d.command(JSON.stringify({ type: 'wifi-set', ssid: 'Casa_Gonzalez', password: 'secreto' }));
  let st = parseMessage(d.state());
  assert.equal(st.sta_ssid, 'Casa_Gonzalez');
  assert.equal(st.sta_connected, false);
  assert.equal(st.mode, 'AP+STA');

  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1600);
  d.tick();
  st = parseMessage(d.state());
  assert.equal(st.sta_connected, true);
  assert.equal(st.sta_ip, '192.168.1.87');
});

console.log('\n' + passed + ' comprobaciones correctas');
