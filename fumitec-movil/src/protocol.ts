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
  weekday: number;
  hhmm: number;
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

export function parseMessage(raw: string): RelayMessage | null {
  try {
    const obj = JSON.parse(raw);
    if (
      obj &&
      typeof obj === 'object' &&
      (obj.type === 'state' || obj.type === 'schedules' || obj.type === 'wifis')
    ) {
      return obj;
    }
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

export function fmtHhmm(hhmm: number): string {
  if (hhmm <= 0) return '--:--';
  const h = Math.floor(hhmm / 100);
  const m = hhmm % 100;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}