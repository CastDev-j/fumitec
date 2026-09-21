import { useEffect, useRef, useState, useCallback } from 'react';
import type { ReactNode } from 'react';
import type { EspState, SchedSlot } from '../lib/protocol';
import {
  command,
  timer,
  emergency,
  syncTime,
  scheduleSet,
  scheduleDel,
  scheduleList,
  parseMessage,
} from '../lib/protocol';
import { FaClock, FaMinus, FaPlay, FaPlus, FaServer, FaStop, FaTriangleExclamation, FaWifi } from 'react-icons/fa6';
import SprayLogo from './SprayLogo';
import { SchedulerPanel } from './SchedulerPanel';

interface Conn {
  relay: 'connected' | 'connecting' | 'disconnected' | 'error';
  esp: 'online' | 'offline';
  espUrl: string;
  error?: string;
}

const EMPTY_ESP: EspState & { lastAt: number } = {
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
  mode: '',
  ssid: '',
  ap_ip: '',
  sta_ip: '',
  rssi: -127,
  station_count: 0,
  uptime_s: 0,
  heap: 0,
  synced: false,
  weekday: 0,
  hhmm: 0,
  lastAt: 0,
};

const WD_FULL = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

function emptySlots(): SchedSlot[] {
  return Array.from({ length: 16 }, (_, i) => ({
    slot: i,
    enable: false,
    weekdays: 0x1f,
    hour: 8,
    minute: 0,
    duration: 120,
    channel: 1,
  }));
}

function fmtTotal(rem: number): string {
  const m = Math.floor(Math.max(0, rem) / 60);
  const s = Math.floor(Math.max(0, rem) % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function rssiPct(rssi: number): number {
  if (rssi <= -100) return 6;
  if (rssi >= -30) return 100;
  return Math.round(((rssi + 100) / 70) * 100);
}

function Chapter({ index, title, children }: { index: string; title: string; children: ReactNode }) {
  return (
    <section className="mt-14">
      <div className="flex items-baseline gap-3 border-b border-white/12 pb-2">
        <span className="text-xs font-medium tabular-nums text-white/46">{index}</span>
        <h2 className="text-lg font-medium text-white">{title}</h2>
      </div>
      <div className="pt-6">{children}</div>
    </section>
  );
}

function Dot({ on, danger }: { on: boolean; danger?: boolean }) {
  return <span className={`h-2 w-2 rounded-[2px] ${danger ? 'bg-red-400' : on ? 'bg-emerald-400' : 'bg-white/25'}`} />;
}

function StatusItem({
  label,
  word,
  tone,
  icon,
}: {
  label: string;
  word: string;
  tone: 'ok' | 'warn' | 'bad' | 'idle';
  icon: ReactNode;
}) {
  const color =
    tone === 'ok' ? 'text-emerald-400' : tone === 'warn' ? 'text-amber-300' : tone === 'bad' ? 'text-red-400' : 'text-white/46';
  const dot =
    tone === 'ok' ? 'bg-emerald-400' : tone === 'warn' ? 'bg-amber-300' : tone === 'bad' ? 'bg-red-400' : 'bg-white/25';
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-white/36">{icon}</span>
      <span className={`h-2 w-2 rounded-[2px] ${dot}`} />
      <span className="text-white/46">{label}</span>
      <span className={`font-medium ${color}`}>{word}</span>
    </div>
  );
}

function SignalBars({ rssi, on }: { rssi: number; on: boolean }) {
  const pct = rssiPct(rssi);
  const color = !on
    ? 'bg-white/15'
    : pct >= 70
      ? 'bg-emerald-400'
      : pct >= 40
        ? 'bg-amber-300'
        : 'bg-red-400';
  const heights = [6, 9, 12, 15];
  return (
    <span className="flex items-end gap-[3px]" aria-hidden="true">
      {heights.map((h, i) => (
        <span
          key={i}
          className={`w-[3px] rounded-[1px] ${pct - 6 > i * 25 ? color : 'bg-white/15'}`}
          style={{ height: `${h}px` }}
        />
      ))}
    </span>
  );
}

interface ZonePanelProps {
  on: boolean;
  timed: boolean;
  rem: number;
  total: number;
  disabled: boolean;
  duration: number;
  setDuration: (v: number) => void;
  onToggle: (on: boolean) => void;
  onStartTimer: () => void;
  onStop: () => void;
}

function ZonePanel({ on, timed, rem, total, disabled, duration, setDuration, onToggle, onStartTimer, onStop }: ZonePanelProps) {
  const pct = total > 0 ? Math.round(((total - Math.max(0, rem)) / total) * 100) : on ? 100 : 0;
  const pctClamped = Math.min(100, Math.max(0, pct));
  const warn = timed && rem <= 5;
  const remaining = timed || on ? fmtTotal(Math.max(0, rem)) : '--:--';

  return (
    <div className="max-w-xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Dot on={on} />
          <div>
            <h3 className="text-xl font-medium text-white">Zona 1</h3>
            <p className="text-xs text-white/46">Bomba A · canal CH-01</p>
          </div>
        </div>
        <button
          className={`toggle ${on ? 'on' : ''}`}
          aria-pressed={on}
          aria-label="Activar Zona 1"
          disabled={disabled}
          onClick={() => onToggle(!on)}
        />
      </div>

      <div className="mt-6 flex items-baseline gap-3">
        <span className="font-mono text-4xl tabular-nums tracking-tight text-white">{remaining}</span>
        <span className="text-xs text-white/46">segundos restantes</span>
      </div>
      <p className="mt-1 text-xs text-white/46">
        {timed ? `Programado por ${total} s` : on ? 'Modo manual' : 'Apagado'}
      </p>

      <div className="mt-5 h-1.5 overflow-hidden rounded-sm bg-white/8">
        <div
          className={`h-full ${warn ? 'bg-amber-400' : on ? 'bg-emerald-400' : 'bg-transparent'}`}
          style={{ width: `${pctClamped}%` }}
        />
      </div>

      <div className="mt-7">
        <p className="mb-2 text-xs font-medium text-white/46">Duración (s)</p>
        <div className="flex items-center gap-2">
          <button
            className="stepper"
            aria-label="Disminuir duración"
            disabled={on || disabled}
            onClick={() => setDuration(Math.max(1, duration - 1))}
          >
            <FaMinus />
          </button>
          <input
            type="number"
            min={1}
            max={3600}
            value={duration}
            disabled={on || disabled}
            onChange={(e) => setDuration(Math.max(1, Number(e.target.value) || 1))}
            className="w-16 bg-transparent text-center text-white focus:outline-none"
            aria-label="Duración"
          />
          <button
            className="stepper"
            aria-label="Aumentar duración"
            disabled={on || disabled}
            onClick={() => setDuration(Math.min(3600, duration + 1))}
          >
            <FaPlus />
          </button>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-3">
        <button className="btn btn-primary" onClick={onStartTimer} disabled={on || disabled}>
          <FaPlay /> Programar
        </button>
        <button className="btn btn-danger" onClick={onStop} disabled={!on && !timed}>
          <FaStop /> Detener
        </button>
      </div>
    </div>
  );
}

export default function ControlPanel() {
  const [conn, setConn] = useState<Conn>({ relay: 'connecting', esp: 'offline', espUrl: '' });
  const [esp, setEsp] = useState(EMPTY_ESP);
  const [dur1, setDur1] = useState(30);
  const [slots, setSlots] = useState<SchedSlot[]>(emptySlots);

  const wsRef = useRef<WebSocket | null>(null);
  const espOnlineRef = useRef(false);

  const send = useCallback((raw: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(raw);
      return true;
    }
    return false;
  }, []);

  const connectRelay = useCallback(() => {
    if (wsRef.current) wsRef.current.close();
    setConn((c) => ({ ...c, relay: 'connecting' }));

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      setConn((c) => ({ ...c, relay: 'connected' }));
      send(syncTime());
      send(scheduleList());
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      const msg = parseMessage(ev.data);
      if (!msg) return;
      if (msg.type === 'info') {
        if (msg.esp !== 'online') espOnlineRef.current = false;
        setConn((c) => ({ ...c, esp: msg.esp, espUrl: msg.espUrl, relay: msg.relay, error: msg.error }));
      } else if (msg.type === 'state') {
        const firstOnline = !espOnlineRef.current;
        espOnlineRef.current = true;
        if (firstOnline) {
          send(syncTime());
          send(scheduleList());
        }
        setEsp((prev) => ({ ...prev, ...msg, lastAt: Date.now() }));
        setConn((c) => ({ ...c, esp: 'online' }));
      } else if (msg.type === 'schedules') {
        setSlots(msg.slots.map((s, i) => ({ ...emptySlots()[i], ...s, slot: i })));
      }
    };
    ws.onerror = () => setConn((c) => ({ ...c, relay: 'error' }));
    ws.onclose = () => {
      setConn((c) => ({ ...c, relay: 'disconnected' }));
      wsRef.current = null;
      setTimeout(connectRelay, 2500);
    };
  }, [send]);

  useEffect(() => {
    connectRelay();
    return () => {
      if (wsRef.current) wsRef.current.close();
    };
  }, [connectRelay]);

  /* Re-sincronizar hora y horarios cada 30 s mientras el ESP esté en línea */
  useEffect(() => {
    const t = setInterval(() => {
      if (espOnlineRef.current) {
        send(syncTime());
        send(scheduleList());
      }
    }, 30000);
    return () => clearInterval(t);
  }, [send]);

  const disabled = conn.esp !== 'online';
  const wifiUp = conn.esp === 'online';

  const patchSlot = useCallback((i: number, patch: Partial<SchedSlot>) => {
    setSlots((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  }, []);
  const addSlot = useCallback(() => {
    setSlots((prev) => {
      const i = prev.findIndex((s) => !s.enable);
      if (i < 0) return prev;
      return prev.map((s, idx) => (idx === i ? { ...s, enable: true } : s));
    });
  }, []);
  const removeSlot = useCallback((i: number) => {
    patchSlot(i, { enable: false });
  }, [patchSlot]);
  const quickWeekdays = useCallback((mask: number) => {
    setSlots((prev) => prev.map((s) => (s.enable ? { ...s, weekdays: mask } : s)));
  }, []);
  const saveSlots = useCallback(() => {
    if (espOnlineRef.current) {
      for (let i = 0; i < 16; i++) send(scheduleDel(i));
      slots.forEach((s) => {
        if (s.enable) send(scheduleSet(s));
      });
      send(scheduleList());
    }
  }, [send, slots]);

  const timeLabel =
    esp.synced && esp.weekday >= 1 && esp.weekday <= 7
      ? `${WD_FULL[esp.weekday - 1]} ${String(Math.floor(esp.hhmm / 60)).padStart(2, '0')}:${String(esp.hhmm % 60).padStart(2, '0')}`
      : '';

  return (
    <div className="mx-auto max-w-5xl px-5 pb-24 pt-10">
      {/* Presentación */}
      <header className="flex flex-wrap items-center justify-between gap-6 border-b border-white/10 pb-8">
        <div className="flex items-center gap-5">
          <SprayLogo className="h-14 w-14 shrink-0" />
          <div>
            <h1 className="text-3xl font-semibold tracking-tight text-white">FumiTec</h1>
            <p className="mt-1 text-sm text-white/62">Panel de control del sistema de fumigación · WebSocket</p>
          </div>
        </div>
        <p className="text-xs tabular-nums text-white/46">FMT-200 · ESP32 · IDF 6.1</p>
      </header>

      <Chapter index="01" title="Conexión">
        <div className="flex flex-wrap items-center gap-x-10 gap-y-4">
          <StatusItem
            label="Servidor"
            word={
              conn.relay === 'connected' ? 'En línea' : conn.relay === 'connecting' ? 'Conectando…' : 'Sin conexión'
            }
            tone={conn.relay === 'connected' ? 'ok' : conn.relay === 'connecting' ? 'idle' : 'bad'}
            icon={<FaServer />}
          />
          <StatusItem
            label="ESP32"
            word={wifiUp ? 'En línea' : 'Sin conexión'}
            tone={wifiUp ? 'ok' : 'bad'}
            icon={<FaWifi />}
          />
          <div className="flex items-center gap-2 text-sm text-white/62">
            <span className="tabular-nums">{esp.mode || '—'}</span>
            <span className="text-white/30">/</span>
            <span>{esp.ssid || '—'}</span>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-white/46">Señal</span>
            <SignalBars rssi={esp.rssi} on={wifiUp} />
            <span className="tabular-nums text-white/46">
              {wifiUp ? esp.rssi : '—'} dBm · {esp.station_count} disp.
            </span>
            <span className="text-white/30">·</span>
            <span className="tabular-nums text-white/46">AP {esp.ap_ip || '—'}</span>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-x-10 gap-y-4 border-t border-white/8 pt-5">
          <StatusItem
            label="Hora del ESP32"
            word={timeLabel || 'sin sincronizar'}
            tone={timeLabel ? 'ok' : 'warn'}
            icon={<FaClock />}
          />
          <span className="tabular-nums text-sm text-white/46">{esp.ap_ip || '—'}</span>
        </div>

        {!wifiUp && (
          <p className="mt-5 flex items-center gap-2 text-sm text-amber-300">
            <FaTriangleExclamation />
            Esperando al ESP32 — conéctate a la red Wi-Fi FumiTec y abre esta página.
          </p>
        )}
      </Chapter>

      <Chapter index="02" title="Zona 1">
        <ZonePanel
          on={esp.ch1}
          timed={esp.timed1}
          rem={esp.timer1_rem}
          total={esp.timer1_total}
          disabled={disabled || esp.emergency}
          duration={dur1}
          setDuration={setDur1}
          onToggle={(on) => send(command(1, on ? 'on' : 'off'))}
          onStartTimer={() => send(timer(1, dur1))}
          onStop={() => send(command(1, 'off'))}
        />
      </Chapter>

      <Chapter index="03" title="Programador">
        <SchedulerPanel
          slots={slots}
          online={!disabled}
          synced={esp.synced}
          timeLabel={timeLabel}
          onPatch={patchSlot}
          onAdd={addSlot}
          onRemove={removeSlot}
          onQuickWeekdays={quickWeekdays}
          onSave={saveSlots}
        />
      </Chapter>

      <Chapter index="04" title="Emergencia">
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div className="flex items-start gap-3">
            <FaTriangleExclamation className="mt-0.5 text-xl text-red-400" />
            <div>
              <h3 className="text-base font-medium text-red-300">Paro de emergencia</h3>
              <p className="mt-1 max-w-md text-sm text-white/62">
                Detiene ambas bombas al instante y cancela los temporizadores activos.
              </p>
            </div>
          </div>
          <button className="btn btn-emergency" onClick={() => send(emergency())}>
            <FaStop /> Detener todo
          </button>
        </div>
        {esp.emergency && (
          <p className="mt-4 text-sm text-amber-300">
            Emergencia activa — envía un comando para rearmar el sistema.
          </p>
        )}
      </Chapter>

      <footer className="mt-16 border-t border-white/10 pt-8 text-sm text-white/46">
        <p>Angel González · Sugey Gutiérrez · Andrés Castillo · Lázaro Ramírez · Owen Hernández</p>
        <p className="mt-1 text-white/30">
          Lenguajes de interfaz · Ing. en Sistemas Computacionales · Instituto Tecnológico de Celaya
        </p>
      </footer>
    </div>
  );
}