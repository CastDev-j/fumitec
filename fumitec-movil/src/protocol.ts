export interface EspState {
  type: 'state';
  ch1: boolean;
  ch2: boolean;
  timer1_rem: number;
  timer2_rem: number;
  timer1_total: number;
  timer2_total: number;
  timed1: boolean;
  timed2: boolean;
  emergency: boolean;
  mode: string;
  ssid: string;
  ap_ip: string;
  sta_ip: string;
  rssi: number;
  station_count: number;
  uptime_s: number;
  heap: number;
  synced: boolean;
  /** Día local: 1 = lunes … 7 = domingo. 0 si el reloj aún no está sincronizado. */
  weekday: number;
  /** Minutos transcurridos desde la medianoche local (0..1439), -1 si el reloj
   *  no está sincronizado. En el cable el firmware lo envía como `hhmm`, que es
   *  un nombre engañoso: son minutos del día, no dígitos HHMM. */
  minuteOfDay: number;
  sta_ssid?: string;
  sta_connected?: boolean;
}

export interface SchedSlot {
  slot: number;
  enable: boolean;
  weekdays: number;
  hour: number;
  minute: number;
  duration: number;
  channel: number;
}

export interface ScheduleList {
  type: 'schedules';
  slots: SchedSlot[];
}

export interface WifiNet {
  ssid: string;
  rssi: number;
  secured: boolean;
}

export interface WifiList {
  type: 'wifis';
  nets: WifiNet[];
}

export type RelayMessage = EspState | ScheduleList | WifiList;

export function isState(m: RelayMessage): m is EspState {
  return m.type === 'state';
}

export function isSchedules(m: RelayMessage): m is ScheduleList {
  return m.type === 'schedules';
}

export function isWifis(m: RelayMessage): m is WifiList {
  return m.type === 'wifis';
}

/** Traduce el `state` del cable al modelo con unidades explícitas. */
function normalizeState(o: any): EspState {
  const { hhmm, ...rest } = o;
  return {
    ...rest,
    type: 'state',
    minuteOfDay: typeof hhmm === 'number' ? hhmm : -1,
  } as EspState;
}

export function parseMessage(raw: string): RelayMessage | null {
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    if (obj.type === 'state') return normalizeState(obj);
    if (obj.type === 'schedules') return obj as ScheduleList;
    if (obj.type === 'wifis') return obj as WifiList;
  } catch {
    /* noop */
  }
  return null;
}

export function command(channel: number, action: 'on' | 'off'): string {
  return JSON.stringify({ type: 'command', channel, action });
}

export function timer(channel: number, duration: number): string {
  return JSON.stringify({ type: 'timer', channel, duration });
}

export function emergency(): string {
  return JSON.stringify({ type: 'stop' });
}

export function syncTime(): string {
  return JSON.stringify({
    type: 'sync',
    epoch: Math.floor(Date.now() / 1000),
    tz_offset: -new Date().getTimezoneOffset(),
  });
}

export function wifiSet(ssid: string, password: string): string {
  return JSON.stringify({ type: 'wifi-set', ssid, password });
}

export function wifiScan(): string {
  return JSON.stringify({ type: 'wifi-scan' });
}

export function scheduleSet(slot: SchedSlot): string {
  return JSON.stringify({
    type: 'schedule-set',
    slot: slot.slot,
    enable: slot.enable,
    weekdays: slot.weekdays,
    hour: slot.hour,
    minute: slot.minute,
    duration: slot.duration,
    channel: slot.channel,
  });
}

export function scheduleDel(slot: number): string {
  return JSON.stringify({ type: 'schedule-del', slot });
}

export function scheduleList(): string {
  return JSON.stringify({ type: 'schedule-list' });
}

export const WD_FULL = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
export const WD_ABBR = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];
export const DUR_PRESETS = [15, 30, 60, 120, 300];

export function fmtTotal(rem: number): string {
  const m = Math.floor(Math.max(0, rem) / 60);
  const s = Math.floor(Math.max(0, rem) % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function fmtDur(s: number): string {
  if (s % 60 === 0) return `${s / 60} min`;
  if (s >= 60) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${s} s`;
}

/** Hora local a partir de minutos desde medianoche. -1 = reloj sin sincronizar. */
export function fmtMinOfDay(min: number): string {
  if (!Number.isFinite(min) || min < 0) return '--:--';
  const h = Math.floor(min / 60) % 24;
  const m = Math.floor(min % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Minutos desde medianoche -> "HHMM" (formato que ya usa el redondeo de 15 min). */
export function hhmmFromMin(min: number): number {
  return Math.floor(min / 60) * 100 + (min % 60);
}

/** Segundos de encendido -> "2 d 3 h 05 min". */
export function fmtUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${String(m).padStart(2, '0')} min`;
  if (m > 0) return `${m} min`;
  return `${Math.floor(seconds)} s`;
}

/** Bytes de memoria libre -> "142 kB". */
export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${bytes} B`;
}

/** RSSI -> "buena señal" / "débil" … para no mostrar solo un número crudo. */
export function fmtRssi(rssi: number): string {
  if (!Number.isFinite(rssi) || rssi <= -127) return 'sin datos';
  if (rssi >= -55) return 'excelente';
  if (rssi >= -67) return 'buena';
  if (rssi >= -75) return 'regular';
  return 'débil';
}