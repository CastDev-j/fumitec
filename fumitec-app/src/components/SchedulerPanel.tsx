import { useState } from 'react';
import { FaPlus, FaXmark, FaMinus, FaTriangleExclamation } from 'react-icons/fa6';
import type { SchedSlot } from '../lib/protocol';

const WD = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];
const MAX_SLOTS = 16;

interface Props {
  slots: SchedSlot[];
  online: boolean;
  synced: boolean;
  timeLabel: string;
  onPatch: (i: number, patch: Partial<SchedSlot>) => void;
  onAdd: () => void;
  onRemove: (i: number) => void;
  onQuickWeekdays: (mask: number) => void;
  onSave: () => void;
}

function hoursMinutes(hour: number, minute: number): string {
  const h = String(hour).padStart(2, '0');
  const m = String(minute).padStart(2, '0');
  return `${h}:${m}`;
}

export function SchedulerPanel({
  slots,
  online,
  synced,
  timeLabel,
  onPatch,
  onAdd,
  onRemove,
  onQuickWeekdays,
  onSave,
}: Props) {
  const [timeOpen, setTimeOpen] = useState<number | null>(null);
  const enabled = slots.filter((s) => s.enable);
  const left = MAX_SLOTS - enabled.length;

  return (
    <div>
      <p className="mt-4 text-sm text-white/46">
        Base de tiempo: <span className="text-white/76">{timeLabel || 'sin sincronizar'}</span>
        {' · '}
        {MAX_SLOTS} horarios guardados en el ESP32 ({left} libres)
      </p>

      {!synced && (
        <p className="mt-3 flex items-start gap-2 text-sm text-amber-300/90">
          <FaTriangleExclamation className="mt-0.5 h-3.5 w-3.5 flex-none" />
          La hora del ESP aún no está sincronizada. Se sincroniza automáticamente al conectar la
          app; los horarios dispondrán de un reloj interno incluso sin conexión.
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="text-xs text-white/46">Método rápido:</span>
        {[
          { label: 'Todos los días', mask: 0x7f },
          { label: 'Lun a Vie', mask: 0x1f },
          { label: 'Fin de semana', mask: 0x60 },
        ].map((p) => (
          <button
            key={p.label}
            type="button"
            className="chip"
            disabled={enabled.length === 0}
            onClick={() => onQuickWeekdays(p.mask)}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="mt-6">
        {enabled.length === 0 && (
          <p className="border-b border-white/8 py-6 text-center text-sm text-white/46">
            Sin horarios programados. Añade el primero para automatizar la bomba.
          </p>
        )}

        {enabled.map((s) => {
          const timeValue = hoursMinutes(s.hour, s.minute);
          return (
            <div
              key={s.slot}
              className="border-b border-white/8 py-4 last:border-b-0"
            >
              <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                <button
                  type="button"
                  aria-pressed={s.enable}
                  className={'toggle' + (s.enable ? ' on' : '')}
                  onClick={() => onPatch(s.slot, { enable: !s.enable })}
                  aria-label="Activar horario"
                />

                <div className="flex flex-wrap items-center gap-1.5">
                  {WD.map((label, i) => {
                    const on = (s.weekdays & (1 << i)) !== 0;
                    return (
                      <button
                        key={label}
                        type="button"
                        aria-pressed={on}
                        className={'pill' + (on ? ' on' : '')}
                        onClick={() =>
                          onPatch(s.slot, {
                            weekdays: on ? s.weekdays & ~(1 << i) : s.weekdays | (1 << i),
                          })
                        }
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <label className="flex items-center gap-2 text-sm text-white/46">
                  Hora
                  {timeOpen === s.slot ? (
                    <input
                      type="time"
                      className={'field h-[34px] w-[110px]'}
                      value={timeValue}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (!v) return;
                        const [h, m] = v.split(':').map(Number);
                        onPatch(s.slot, { hour: h, minute: m });
                      }}
                      onBlur={() => setTimeOpen(null)}
                      autoFocus
                    />
                  ) : (
                    <button
                      type="button"
                      className={'field h-[34px] w-[110px] text-left font-mono text-white/80'}
                      onFocus={() => setTimeOpen(null)}
                      onClick={() => setTimeOpen(s.slot)}
                      aria-label="Cambiar hora"
                    >
                      {timeValue}
                    </button>
                  )}
                </label>

                <label className="flex items-center gap-2 text-sm text-white/46">
                  Duración (s)
                  <span className="flex items-center gap-1">
                    <button
                      type="button"
                      className="stepper"
                      disabled={s.duration <= 5}
                      onClick={() =>
                        onPatch(s.slot, { duration: Math.max(5, s.duration - 5) })
                      }
                      aria-label="Reducir duración"
                    >
                      <FaMinus className="h-3 w-3" />
                    </button>
                    <span className="w-12 text-center font-mono text-white/80">{s.duration}</span>
                    <button
                      type="button"
                      className="stepper"
                      disabled={s.duration >= 3600}
                      onClick={() =>
                        onPatch(s.slot, { duration: Math.min(3600, s.duration + 5) })
                      }
                      aria-label="Aumentar duración"
                    >
                      <FaPlus className="h-3 w-3" />
                    </button>
                  </span>
                </label>

                <button
                  type="button"
                  className="icon-btn ml-auto"
                  onClick={() => onRemove(s.slot)}
                  aria-label="Quitar horario"
                >
                  <FaXmark className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn"
          disabled={left === 0}
          onClick={onAdd}
        >
          <FaPlus className="h-3.5 w-3.5" />
          Añadir horario
        </button>
        <button type="button" className="btn btn-primary" disabled={!online} onClick={onSave}>
          Guardar cambios
        </button>
        {!online && (
          <span className="text-xs text-white/46">Conecta la app al ESP para guardar.</span>
        )}
      </div>
    </div>
  );
}