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

export interface RelayInfo {
  type: 'info';
  relay: 'connected' | 'connecting' | 'disconnected' | 'error';
  esp: 'online' | 'offline';
  espUrl: string;
  error?: string;
}

export type RelayMessage = RelayInfo | ({ type: 'state' } & Partial<EspState>) | ScheduleList;

export function isState(m: RelayMessage): m is EspState {
  return m.type === 'state';
}

export function isInfo(m: RelayMessage): m is RelayInfo {
  return m.type === 'info';
}

export function isSchedules(m: RelayMessage): m is ScheduleList {
  return m.type === 'schedules';
}

export function parseMessage(raw: string): RelayMessage | null {
  try {
    const obj = JSON.parse(raw);
    if (
      obj &&
      typeof obj === 'object' &&
      (obj.type === 'state' || obj.type === 'info' || obj.type === 'schedules')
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