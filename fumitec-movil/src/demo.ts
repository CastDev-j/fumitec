/**
 * Dispositivo FumiTec simulado.
 *
 * Reproduce la semántica del firmware —temporizadores por canal, paro de
 * emergencia, programador de 16 slots y escaneo WiFi— pero sin la placa, para
 * poder desarrollar y probar la app completa. Habla exactamente el mismo JSON
 * que el WebSocket/BLE real, así que la UI no distingue entre ambos.
 *
 * El reloj simulado se puede acelerar (`speed`): a 60× un minuto simulado pasa
 * en un segundo real, lo que permite ver dispararse un horario sin esperar.
 */
import { SchedSlot, WifiNet } from './protocol';

/** Redes que "ve" la ESP32 simulada. */
const DEMO_NETS: WifiNet[] = [
  { ssid: 'Casa_Gonzalez', rssi: -48, secured: true },
  { ssid: 'INFINITUM7B2C', rssi: -57, secured: true },
  { ssid: 'TecCelaya_Alumnos', rssi: -66, secured: false },
  { ssid: 'IZZI-4410', rssi: -72, secured: true },
  { ssid: 'Sugey_Hotspot', rssi: -81, secured: true },
];

const AP_IP = '192.168.4.1';
const STA_IP = '192.168.1.87';

interface WireMessage {
  type?: string;
  [k: string]: unknown;
}

function safeParse(json: string): WireMessage | null {
  try {
    const o = JSON.parse(json);
    if (o && typeof o === 'object' && typeof o.type === 'string') return o as WireMessage;
  } catch {
    /* comando inválido */
  }
  return null;
}

function asInt(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : fallback;
}

export class DemoDevice {
  /** Multiplicador del reloj simulado (1 = tiempo real). */
  private speed: number;

  private readonly t0 = Date.now();

  /* Estado de las bombas */
  private ch = [false, false];
  private timed = [false, false];
  private endsAtSimMs = [0, 0];
  private totalS = [0, 0];
  private emergency = false;

  /* Programador */
  private slots: SchedSlot[] = [];
  private firedFor = new Map<number, number>();

  /* Reloj virtual (epoch + zona), igual que sched.c */
  private epoch: number | null = null;
  private syncAtSimMs = 0;
  private tzMin = 0;

  /* WiFi */
  private staSsid = '';
  private staConnected = false;
  private staSinceMs = 0;
  private scanningUntilMs = 0;

  constructor(opts: { speed?: number } = {}) {
    this.speed = opts.speed && opts.speed > 0 ? opts.speed : 1;
  }

  /* ------------------------------------------------------------------ */
  /* Reloj                                                              */
  /* ------------------------------------------------------------------ */

  get clockSpeed(): number {
    return this.speed;
  }

  setSpeed(speed: number) {
    this.speed = speed > 0 ? speed : 1;
  }

  /** Milisegundos transcurridos en el reloj simulado (acelera con `speed`). */
  private simElapsedMs(): number {
    return (Date.now() - this.t0) * this.speed;
  }

  /** Segundos de tiempo local simulados, o -1 si el reloj no está sincronizado. */
  private localSec(): number {
    if (this.epoch === null) return -1;
    const sinceSync = this.simElapsedMs() - this.syncAtSimMs;
    return Math.floor(this.epoch + this.tzMin * 60 + sinceSync / 1000);
  }

  /** Segundos que le quedan a un temporizador en marcha (0 si no hay). */
  private remainingS(ch: number): number {
    if (!this.timed[ch]) return 0;
    const ms = this.endsAtSimMs[ch] - this.simElapsedMs();
    return ms <= 0 ? 0 : Math.ceil(ms / 1000);
  }

  /* ------------------------------------------------------------------ */
  /* Bombas                                                             */
  /* ------------------------------------------------------------------ */

  private pumpSet(ch: number, on: boolean) {
    if (ch < 0 || ch > 1) return;
    this.ch[ch] = on;
    if (!on) {
      this.timed[ch] = false;
      this.totalS[ch] = 0;
      this.endsAtSimMs[ch] = 0;
    }
  }

  private startTimer(ch: number, seconds: number) {
    if (ch < 0 || ch > 1 || seconds <= 0) return;
    this.timed[ch] = true;
    this.totalS[ch] = seconds;
    this.endsAtSimMs[ch] = this.simElapsedMs() + seconds * 1000;
    this.ch[ch] = true;
  }

  private emergencyStop() {
    this.emergency = true;
    this.pumpSet(0, false);
    this.pumpSet(1, false);
  }

  /* ------------------------------------------------------------------ */
  /* Comandos (mismo contrato que handle_command() del firmware)         */
  /* ------------------------------------------------------------------ */

  /** Aplica un comando y devuelve los JSON extra que hay que emitir. */
  command(json: string): string[] {
    const msg = safeParse(json);
    if (!msg) return [];

    switch (msg.type) {
      case 'ping':
        return [];

      case 'stop':
        this.emergencyStop();
        return [];

      case 'command': {
        const ch = asInt(msg.channel) - 1;
        if (ch !== 0 && ch !== 1) return [];
        this.emergency = false;
        if (msg.action === 'on') {
          this.pumpSet(ch, false);
          this.pumpSet(ch, true);
        } else if (msg.action === 'off') {
          this.pumpSet(ch, false);
        }
        return [];
      }

      case 'timer': {
        const ch = asInt(msg.channel) - 1;
        const dur = asInt(msg.duration);
        if (ch !== 0 && ch !== 1) return [];
        this.emergency = false;
        this.startTimer(ch, dur);
        return [];
      }

      case 'sync':
        this.epoch = asInt(msg.epoch, Math.floor(Date.now() / 1000));
        this.tzMin = asInt(msg.tz_offset);
        this.syncAtSimMs = this.simElapsedMs();
        return [];

      case 'schedule-list':
        return [this.schedulesJson()];

      case 'schedule-set': {
        const idx = asInt(msg.slot, -1);
        if (idx < 0 || idx >= 16) return [];
        this.slots[idx] = {
          slot: idx,
          enable: msg.enable !== false,
          weekdays: asInt(msg.weekdays) & 0x7f,
          hour: Math.min(23, Math.max(0, asInt(msg.hour))),
          minute: Math.min(59, Math.max(0, asInt(msg.minute))),
          duration: Math.min(3600, Math.max(1, asInt(msg.duration, 60))),
          channel: Math.min(3, Math.max(1, asInt(msg.channel, 1))),
        };
        return [this.schedulesJson()];
      }

      case 'schedule-del': {
        const idx = asInt(msg.slot, -1);
        if (idx < 0 || idx >= 16) return [];
        this.slots[idx] = {
          slot: idx,
          enable: false,
          weekdays: 0x1f,
          hour: 8,
          minute: 0,
          duration: 120,
          channel: 1,
        };
        return [this.schedulesJson()];
      }

      case 'wifi-scan':
        this.scanningUntilMs = Date.now() + 900;
        return [];

      case 'wifi-set': {
        if (typeof msg.ssid !== 'string' || msg.ssid.length === 0) return [];
        this.staSsid = msg.ssid;
        this.staConnected = false;
        this.staSinceMs = Date.now() + 1500;
        return [];
      }

      default:
        return [];
    }
  }

  /* ------------------------------------------------------------------ */
  /* Avance del tiempo                                                  */
  /* ------------------------------------------------------------------ */

  /** Avanza temporizadores y programador. Devuelve JSON extra a emitir. */
  tick(): string[] {
    const out: string[] = [];
    const now = Date.now();

    /* Fin de temporizadores (reloj simulado) */
    for (let ch = 0; ch < 2; ch++) {
      if (this.timed[ch] && this.simElapsedMs() >= this.endsAtSimMs[ch]) {
        this.pumpSet(ch, false);
      }
    }

    /* Conexión al router simulada */
    if (this.staSinceMs > 0 && !this.staConnected && now >= this.staSinceMs) {
      this.staConnected = true;
      this.staSinceMs = 0;
    }

    /* Resultado del escaneo */
    if (this.scanningUntilMs > 0 && now >= this.scanningUntilMs) {
      this.scanningUntilMs = 0;
      out.push(this.wifiJson());
    }

    this.evaluateSchedule();
    return out;
  }

  /** Misma ventana de disparo que sched_evaluate(): un solo disparo por día. */
  private evaluateSchedule() {
    const local = this.localSec();
    if (local < 0) return;
    const day = Math.floor(local / 86400);
    const sod = local % 86400;
    const dow = (day + 4) % 7; /* 0 = domingo */
    const maskbit = 1 << (dow === 0 ? 6 : dow - 1);

    for (const s of this.slots) {
      if (!s || !s.enable) continue;
      if (!(s.weekdays & maskbit)) continue;
      const start = s.hour * 60 + s.minute;
      const startSec = start * 60;
      if (sod < startSec || sod >= startSec + 61) continue;
      if (this.firedFor.get(s.slot) === day) continue;
      this.firedFor.set(s.slot, day);

      if (s.channel === 3) {
        this.startTimer(0, s.duration);
        this.startTimer(1, s.duration);
      } else {
        this.startTimer(s.channel - 1, s.duration);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Salidas JSON                                                       */
  /* ------------------------------------------------------------------ */

  private schedulesJson(): string {
    const slots: SchedSlot[] = [];
    for (let i = 0; i < 16; i++) {
      slots.push(
        this.slots[i] ?? {
          slot: i,
          enable: false,
          weekdays: 0x1f,
          hour: 8,
          minute: 0,
          duration: 120,
          channel: 1,
        }
      );
    }
    return JSON.stringify({ type: 'schedules', slots });
  }

  private wifiJson(): string {
    const nets = [...DEMO_NETS].sort((a, b) => b.rssi - a.rssi);
    return JSON.stringify({ type: 'wifis', nets });
  }

  /** Igual que build_state_json() del firmware (incluye `hhmm` en minutos). */
  state(): string {
    const local = this.localSec();
    const weekday = local < 0 ? 0 : (((Math.floor(local / 86400) + 4) % 7) || 7);
    const hhmm = local < 0 ? -1 : Math.floor((local % 86400) / 60);

    const uptime = Math.floor(this.simElapsedMs() / 1000);
    const heap = 178000 + Math.round(Math.sin(Date.now() / 9000) * 6000);

    return JSON.stringify({
      type: 'state',
      ch1: this.ch[0],
      ch2: this.ch[1],
      timer1_rem: this.remainingS(0),
      timer2_rem: this.remainingS(1),
      timer1_total: this.totalS[0],
      timer2_total: this.totalS[1],
      timed1: this.timed[0],
      timed2: this.timed[1],
      emergency: this.emergency,
      mode: this.staSsid ? 'AP+STA' : 'AP',
      ssid: 'FumiTec (demo)',
      ap_ip: AP_IP,
      sta_ip: this.staConnected ? STA_IP : '0.0.0.0',
      rssi: this.staConnected ? -54 : -127,
      station_count: 1,
      uptime_s: uptime,
      heap,
      synced: this.epoch !== null,
      weekday,
      hhmm,
      sta_ssid: this.staSsid,
      sta_connected: this.staConnected,
    });
  }
}
