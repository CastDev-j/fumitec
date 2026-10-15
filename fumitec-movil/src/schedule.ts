/**
 * Matemática del programador de fumigación.
 *
 * La UI muestra un editor de alto nivel (días de la semana × veces por día ×
 * duración) y lo traduce a los 16 slots individuales que el firmware almacena
 * en NVS. Este módulo contiene SOLO esa lógica, aislada de React Native, para
 * poder probarla con node (ver scripts/check-protocol.js).
 */
import { SchedSlot } from './protocol';

export interface SchedConfig {
  /** Máscara de días: bit0 = lunes … bit6 = domingo. */
  weekdays: number;
  /** Minutos desde medianoche del primer encendido. */
  startMin: number;
  /** Veces por día, 1..8. */
  times: number;
  /** Segundos encendido por vez. */
  duration: number;
}

export const DEFAULT_CFG: SchedConfig = {
  weekdays: 0x1f,
  startMin: 6 * 60,
  times: 2,
  duration: 120,
};

/** Máximo de slots que acepta el firmware. */
export const MAX_SLOTS = 16;

/** Reconstruye el config de alto nivel a partir de los slots del dispositivo. */
export function configFromSlots(slots: SchedSlot[]): SchedConfig | null {
  const en = slots.filter((s) => s.enable);
  if (en.length === 0) return null;
  let weekdays = 0;
  const byDay = new Array<number>(7).fill(0);
  let startMin = 1440;
  let duration = en[0].duration || 120;
  en.forEach((s) => {
    weekdays |= s.weekdays;
    for (let d = 0; d < 7; d++) if (s.weekdays & (1 << d)) byDay[d]++;
    const m = s.hour * 60 + s.minute;
    if (m < startMin) startMin = m;
    duration = s.duration;
  });
  const times = Math.min(8, Math.max(1, Math.max(...byDay)));
  return { weekdays, startMin, times, duration };
}

/** Reparte `times` encendidos uniformemente desde startMin hasta el final del día. */
export function timesFrom(cfg: SchedConfig): number[] {
  const n = Math.max(1, Math.min(8, cfg.times));
  const window = 1440 - cfg.startMin;
  const step = Math.max(1, Math.floor(window / n));
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Math.min(1439, cfg.startMin + i * step));
  return out;
}

/** Expande el config en los slots reales (un slot por día × hora). */
export function slotsFrom(cfg: SchedConfig): SchedSlot[] {
  const out: SchedSlot[] = [];
  let idx = 0;
  const t = timesFrom(cfg);
  for (let d = 0; d < 7 && idx < MAX_SLOTS; d++) {
    if (!(cfg.weekdays & (1 << d))) continue;
    for (const minute of t) {
      if (idx >= MAX_SLOTS) break;
      out.push({
        slot: idx++,
        enable: true,
        weekdays: 1 << d,
        hour: Math.floor(minute / 60),
        minute: minute % 60,
        duration: cfg.duration,
        channel: 3, // ambas salidas (firmware: ch=2 → ambas)
      });
    }
  }
  return out;
}

/** ¿El config excede los 16 slots? días activos × veces. */
export function slotsOverCap(cfg: SchedConfig): boolean {
  const days = [0, 1, 2, 3, 4, 5, 6].filter((d) => cfg.weekdays & (1 << d)).length;
  return days * cfg.times > MAX_SLOTS;
}
