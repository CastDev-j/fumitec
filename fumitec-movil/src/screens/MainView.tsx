import { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useBleSignal } from '../ble';
import {
  SchedSlot,
  EspState,
  WD_FULL,
  WD_ABBR,
  DUR_PRESETS,
  fmtBytes,
  fmtDur,
  fmtMinOfDay,
  fmtRssi,
  fmtTotal,
  fmtUptime,
  command,
  emergency,
  scheduleDel,
  scheduleList,
  scheduleSet,
  timer,
} from '../protocol';
import {
  SchedConfig,
  DEFAULT_CFG,
  configFromSlots,
  timesFrom,
  slotsFrom,
  slotsOverCap,
} from '../schedule';
import { C, W, EM } from '../ui/theme';
import SprayLogo from '../ui/SprayLogo';
import { Btn, Chapter, Chip, Dot, Icon, Pill, Stepper, Toggle } from '../ui/controls';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toast';
import WifiModal from './WifiModal';

const EMPTY: EspState = {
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
  minuteOfDay: -1,
  sta_ssid: '',
  sta_connected: false,
};

/** Fila etiqueta/valor del panel de diagnostico. */
function DataRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <View style={styles.dataRow}>
      <Text style={styles.dataLabel}>{label}</Text>
      <View style={styles.dataRight}>
        <Text style={styles.dataValue}>{value}</Text>
        {hint ? <Text style={styles.dataHint}>{hint}</Text> : null}
      </View>
    </View>
  );
}

export default function MainView() {
  const b = useBleSignal();
  const st = b.lastState ?? EMPTY;
  const [duration, setDuration] = useState(30);
  const [demoSpeed, setDemoSpeed] = useState(1);
  const [slots, setSlots] = useState<SchedSlot[]>(b.lastSchedules?.slots ?? []);
  const [sched, setSched] = useState<SchedConfig>(() => {
    if (!b.lastSchedules?.slots) return DEFAULT_CFG;
    return configFromSlots(b.lastSchedules.slots) ?? DEFAULT_CFG;
  });
  const [confirmEmergency, setConfirmEmergency] = useState(false);
  const [wifiOpen, setWifiOpen] = useState(false);

  const slotsRef = useRef(slots);

  useEffect(() => {
    const unsub = b.subscribe(() => {
      const next = b.lastSchedules;
      if (next && next.slots !== slotsRef.current) {
        slotsRef.current = next.slots;
        setSlots(next.slots);
        const cfg = configFromSlots(next.slots);
        if (cfg) setSched(cfg);
      }
    });
    return unsub;
  }, [b]);

  const online = b.status === 'connected';
  const disabled = !online || st.emergency;

  const timeLabel =
    st.synced && st.weekday >= 1 && st.weekday <= 7
      ? `${WD_FULL[st.weekday - 1]} ${fmtMinOfDay(st.minuteOfDay)}`
      : '';

  const activeDays = [0, 1, 2, 3, 4, 5, 6].filter((d) => sched.weekdays & (1 << d)).length;
  const overCap = slotsOverCap(sched);
  const previewTimes = timesFrom(sched).map(fmtMinOfDay).join(' · ');

  const saveSlots = async () => {
    if (!online) {
      toast('ESP32 sin conexión', { kind: 'error' });
      return;
    }
    /* Se borran los 16 slots y se reescriben en orden: la cola de escritura
     * del transporte garantiza que ningun comando se adelante. */
    const cmds: string[] = [];
    for (let i = 0; i < 16; i++) cmds.push(scheduleDel(i));

    if (sched.weekdays === 0) {
      cmds.push(scheduleList());
      await b.sendMany(cmds);
      toast('Programación desactivada');
      return;
    }

    slotsFrom(sched).forEach((s) => cmds.push(scheduleSet(s)));
    cmds.push(scheduleList());
    await b.sendMany(cmds);
    toast('Programación guardada', {
      desc: `${activeDays} día(s) × ${sched.times} veces · ${fmtDur(sched.duration)} c/u`,
      kind: 'success',
    });
  };

  const triggerEmergency = () => {
    setConfirmEmergency(false);
    b.send(emergency());
    toast('Paro de emergencia activado', {
      desc: 'La bomba se detuvo al instante.',
    });
  };

  const toggleZone = (on: boolean) => {
    if (disabled) {
      toast(!online ? 'ESP32 sin conexión' : 'Paro de emergencia activo', { kind: 'error' });
      return;
    }
    b.send(command(1, on ? 'on' : 'off'));
    b.send(command(2, on ? 'on' : 'off'));
    toast(on ? 'Bomba encendida' : 'Bomba apagada');
  };

  const startTimer = () => {
    if (disabled) {
      toast(!online ? 'ESP32 sin conexión' : 'Paro de emergencia activo', { kind: 'error' });
      return;
    }
    b.send(timer(1, duration));
    b.send(timer(2, duration));
    toast('Bomba programada', { desc: `Se encenderá por ${fmtDur(duration)}.`, kind: 'success' });
  };

  const stopZone = () => {
    if (!online) {
      toast('ESP32 sin conexión', { kind: 'error' });
      return;
    }
    b.send(command(1, 'off'));
    b.send(command(2, 'off'));
    toast('Bomba detenida');
  };

  const wifiLabel = st.sta_connected
    ? st.sta_ssid || 'conectada'
    : st.sta_ssid
      ? st.sta_ssid
      : 'sin configurar';
  const wifiSub = st.sta_connected
    ? `IP ${st.sta_ip}`
    : st.sta_ssid
      ? 'sin conexión a un router'
      : 'Elige la red a la que se conectará la ESP32';

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.wrap} overScrollMode="never">
        {/* Cabecera */}
        <View style={styles.header}>
          <View style={styles.headerBrand}>
            <SprayLogo size={44} />
            <View style={{ flexShrink: 1 }}>
              <Text style={styles.h1}>FumiTec</Text>
              <Text style={styles.h1sub}>Fumigación automática</Text>
            </View>
          </View>
          <View style={styles.headerRight}>
            <View style={styles.statusPill}>
              <Dot on={online} />
              <Text style={styles.statusText}>
                {b.isDemo ? 'Demo' : online ? 'En línea' : 'Sin conexión'}
              </Text>
            </View>
            <Btn
              small
              label={b.isDemo ? 'Salir del demo' : 'Desconectar'}
              onPress={() => b.disconnect()}
            />
          </View>
        </View>

        {/* 01 Conexión */}
        <Chapter index="01" title="Conexión">
          <View style={styles.infoRow}>
            <Icon name="wifi" size={16} color={W.w36} />
            <View style={styles.flex1}>
              <Text style={styles.infoLabel}>Red WiFi</Text>
              <Text style={[styles.infoValue, !st.sta_connected && st.sta_ssid ? styles.infoWarn : null]}>
                {wifiLabel}
              </Text>
              <Text style={styles.infoSub}>{wifiSub}</Text>
            </View>
            <Btn small label="Cambiar" onPress={() => setWifiOpen(true)} />
          </View>
          <View style={styles.divider} />
          <View style={styles.infoRow}>
            <Icon name="clock" size={16} color={W.w36} />
            <View style={styles.flex1}>
              <Text style={styles.infoLabel}>Hora del ESP32</Text>
              <Text style={styles.infoValue}>{timeLabel || 'sincronizando…'}</Text>
            </View>
          </View>
        </Chapter>

        {/* 02 Bomba */}
        <Chapter index="02" title="Bomba">
          <View style={styles.pumpRow}>
            <Dot on={st.ch1} danger={st.emergency} />
            <View style={styles.flex1}>
              <Text style={styles.pumpName}>Bomba de fumigación</Text>
              <Text style={styles.pumpSub}>
                {st.emergency
                  ? 'paro de emergencia activo'
                  : st.timed1
                    ? `encendida por ${fmtDur(st.timer1_total)}`
                    : st.ch1
                      ? 'encendida (manual)'
                      : 'apagada'}
              </Text>
            </View>
            <Toggle on={st.ch1} disabled={disabled} onPress={() => toggleZone(!st.ch1)} />
          </View>

          <View style={styles.timerRow}>
            <Text style={styles.timerValue}>{fmtTotal(st.timer1_rem)}</Text>
            <Text style={styles.timerLabel}>restante en el programador</Text>
          </View>

          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${
                    st.timer1_total > 0
                      ? Math.min(
                          100,
                          Math.max(0, Math.round(((st.timer1_total - Math.max(0, st.timer1_rem)) / st.timer1_total) * 100))
                        )
                      : st.ch1
                        ? 100
                        : 0
                  }%`,
                },
                st.timed1 && st.timer1_rem <= 5 ? styles.progressWarn : st.ch1 ? styles.progressOn : styles.progressOff,
              ]}
            />
          </View>

          <View style={styles.durationBlock}>
            <Text style={styles.infoLabel}>Duración del temporizador</Text>
            <View style={styles.stepperRow}>
              <Stepper
                name="minus"
                disabled={st.ch1 || disabled}
                onPress={() => setDuration(Math.max(15, duration - 5))}
              />
              <TextInput
                style={styles.durInput}
                value={String(duration)}
                onChangeText={(t) => {
                  const n = parseInt(t, 10);
                  setDuration(Number.isFinite(n) ? Math.max(1, Math.min(3600, n)) : 1);
                }}
                keyboardType="number-pad"
                maxLength={4}
                editable={!st.ch1 && !disabled}
                placeholderTextColor={W.w30}
              />
              <Stepper
                name="plus"
                disabled={st.ch1 || disabled}
                onPress={() => setDuration(Math.min(3600, duration + 5))}
              />
            </View>
            <View style={styles.chipRow}>
              {DUR_PRESETS.map((p) => (
                <Chip
                  key={p}
                  label={fmtDur(p)}
                  active={duration === p}
                  disabled={st.ch1 || disabled}
                  onPress={() => setDuration(p)}
                />
              ))}
            </View>
          </View>

          <View style={styles.pumpActions}>
            <Btn
              icon="play"
              label={st.timed1 ? 'Reprogramar' : 'Programar'}
              variant="primary"
              disabled={st.ch1 || disabled}
              onPress={startTimer}
            />
            <Btn icon="stop" label="Detener" variant="danger" disabled={!st.ch1 && !st.timed1} onPress={stopZone} />
          </View>
        </Chapter>

        {/* 03 Programador */}
        <Chapter index="03" title="Programador">
          <Text style={styles.schedHint}>
            La bomba se enciende sola: elige los días, cuántas veces al día y por cuánto tiempo.
          </Text>

          <View style={styles.fieldBlock}>
            <Text style={styles.infoLabel}>Días</Text>
            <View style={styles.pillRow}>
              {WD_ABBR.map((label, i) => (
                <Pill
                  key={label}
                  label={label}
                  on={(sched.weekdays & (1 << i)) !== 0}
                  onPress={() =>
                    setSched((p) => ({
                      ...p,
                      weekdays: (p.weekdays & (1 << i)) !== 0 ? p.weekdays & ~(1 << i) : p.weekdays | (1 << i),
                    }))
                  }
                />
              ))}
            </View>
          </View>

          <View style={styles.fieldBlock}>
            <Text style={styles.infoLabel}>Primera fumigación</Text>
            <View style={styles.stepperRow}>
              <Stepper
                name="minus"
                disabled={sched.startMin <= 0}
                onPress={() => setSched((p) => ({ ...p, startMin: Math.max(0, p.startMin - 15) }))}
              />
              <Text style={styles.durMono}>{fmtMinOfDay(sched.startMin)}</Text>
              <Stepper
                name="plus"
                disabled={sched.startMin >= 1439}
                onPress={() => setSched((p) => ({ ...p, startMin: Math.min(1439, p.startMin + 15) }))}
              />
              <Text style={styles.schedHint}>Cada 15 min</Text>
            </View>
          </View>

          <View style={styles.fieldBlock}>
            <Text style={styles.infoLabel}>Veces por día</Text>
            <View style={styles.stepperRow}>
              <Stepper
                name="minus"
                disabled={sched.times <= 1}
                onPress={() => setSched((p) => ({ ...p, times: p.times - 1 }))}
              />
              <Text style={styles.valueBig}>{sched.times}</Text>
              <Stepper
                name="plus"
                disabled={sched.times >= 8}
                onPress={() => setSched((p) => ({ ...p, times: p.times + 1 }))}
              />
              <Text style={styles.schedHint}>
                {sched.times === 1 ? '1 vez al día' : `${sched.times} veces al día`}
              </Text>
            </View>
          </View>

          <View style={styles.fieldBlock}>
            <Text style={styles.infoLabel}>Tiempo encendido</Text>
            <View style={styles.stepperRow}>
              <Stepper
                name="minus"
                disabled={sched.duration <= 5}
                onPress={() => setSched((p) => ({ ...p, duration: Math.max(5, p.duration - 5) }))}
              />
              <Text style={styles.durMono}>{fmtDur(sched.duration)}</Text>
              <Stepper
                name="plus"
                disabled={sched.duration >= 3600}
                onPress={() => setSched((p) => ({ ...p, duration: Math.min(3600, p.duration + 5) }))}
              />
            </View>
            <View style={styles.chipRow}>
              {DUR_PRESETS.map((p) => (
                <Chip
                  key={p}
                  label={fmtDur(p)}
                  active={sched.duration === p}
                  onPress={() => setSched((q) => ({ ...q, duration: p }))}
                />
              ))}
            </View>
          </View>

          <View style={styles.previewBox}>
            <Text style={styles.previewLine}>
              {activeDays === 0
                ? 'Programación desactivada'
                : `${activeDays} día(s) × ${sched.times} · ${fmtDur(sched.duration)}`}
            </Text>
            {activeDays > 0 ? <Text style={styles.previewSub}>{previewTimes}</Text> : null}
            {overCap ? (
              <Text style={styles.previewWarn}>
                Son {activeDays * sched.times} enciendes: el ESP32 guarda hasta 16, se limitará.
              </Text>
            ) : null}
            <View style={styles.schedFooter}>
              <Btn icon="check" label="Guardar" variant="primary" disabled={!online} onPress={saveSlots} />
              <Btn
                label="Desactivar"
                disabled={!online || sched.weekdays === 0}
                onPress={() => setSched((p) => ({ ...p, weekdays: 0 }))}
              />
            </View>
            {!online ? <Text style={styles.schedOffline}>Conecta la app al ESP32 para guardar.</Text> : null}
          </View>
        </Chapter>

        {/* 04 Emergencia */}
        <Chapter index="04" title="Emergencia">
          <View style={styles.emergencyRow}>
            <View style={styles.emergencyText}>
              <Icon name="triangle-exclamation" size={20} color="#f87171" />
              <View style={styles.flex1}>
                <Text style={styles.emergencyTitle}>Paro de emergencia</Text>
                <Text style={styles.emergencyBody}>Detiene la bomba al instante.</Text>
              </View>
            </View>
            <Btn icon="stop" label="Detener todo" variant="emergency" onPress={() => setConfirmEmergency(true)} />
          </View>
          {st.emergency ? (
            <Text style={styles.emergencyActive}>
              Emergencia activa — enciende una bomba o inicia un temporizador para rearmar el sistema.
            </Text>
          ) : null}
        </Chapter>

        {/* 05 Dispositivo */}
        <Chapter index="05" title="Dispositivo">
          <DataRow
            label="Modo de radio"
            value={st.mode || '—'}
            hint={b.isDemo ? 'simulado' : undefined}
          />
          <DataRow label="IP del punto de acceso" value={st.ap_ip || '—'} />
          <DataRow
            label="IP en el router"
            value={st.sta_ip && st.sta_ip !== '0.0.0.0' ? st.sta_ip : 'sin conexión'}
          />
          <DataRow
            label="Señal"
            value={st.rssi <= -127 ? 'sin datos' : `${st.rssi} dBm`}
            hint={st.rssi <= -127 ? undefined : fmtRssi(st.rssi)}
          />
          <DataRow label="Equipos en el punto de acceso" value={String(st.station_count)} />
          <DataRow label="Encendido" value={fmtUptime(st.uptime_s)} />
          <DataRow label="Memoria libre" value={fmtBytes(st.heap)} />

          {b.isDemo ? (
            <View style={styles.demoBox}>
              <Text style={styles.demoTitle}>Modo demo</Text>
              <Text style={styles.demoBody}>
                No hay placa conectada: el estado lo genera un dispositivo simulado que responde
                a los mismos comandos. Acelera el reloj para ver dispararse un horario sin esperar.
              </Text>
              <View style={styles.chipRow}>
                <Chip
                  label="Tiempo real"
                  active={demoSpeed === 1}
                  onPress={() => {
                    b.setDemoSpeed(1);
                    setDemoSpeed(1);
                  }}
                />
                <Chip
                  label="60× (1 min por segundo)"
                  active={demoSpeed === 60}
                  onPress={() => {
                    b.setDemoSpeed(60);
                    setDemoSpeed(60);
                  }}
                />
              </View>
            </View>
          ) : null}
        </Chapter>

        {/* Footer */}
        <View style={styles.footer}>
          <Text style={styles.footerAuthors}>
            Angel González · Sugey Gutiérrez · Andrés Castillo · Lázaro Ramírez · Owen Hernández
          </Text>
          <Text style={styles.footerSub}>Lenguajes de interfaz · Instituto Tecnológico de Celaya</Text>
        </View>
      </ScrollView>

      <Modal
        open={confirmEmergency}
        onOpenChange={setConfirmEmergency}
        title="Confirmar paro de emergencia"
        description="Se detendrá la bomba y se cancelarán los temporizadores y horarios en curso. ¿Continuar?"
      >
        <View style={styles.modalFooter}>
          <Btn label="Cancelar" onPress={() => setConfirmEmergency(false)} />
          <Btn label="Detener todo" variant="emergency" icon="stop" onPress={triggerEmergency} />
        </View>
      </Modal>

      <WifiModal open={wifiOpen} onClose={() => setWifiOpen(false)} />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: C.bg,
  },
  wrap: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 64,
    maxWidth: 1024,
    alignSelf: 'center',
    width: '100%',
  },
  /* header */
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  headerBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  h1: {
    color: C.white,
    fontSize: 26,
    fontWeight: '600',
    letterSpacing: -0.5,
  },
  h1sub: {
    color: W.w62,
    fontSize: 13,
    marginTop: 2,
  },
  headerRight: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 34,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 9999,
  },
  statusText: {
    color: W.w86,
    fontSize: 13,
    fontWeight: '500',
  },
  flex1: {
    flex: 1,
  },
  /* filas de informacion (sin tarjetas) */
  infoRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 4,
  },
  infoLabel: {
    color: W.w46,
    fontSize: 12,
    fontWeight: '500',
    marginBottom: 2,
  },
  infoValue: {
    color: C.white,
    fontSize: 15,
    fontWeight: '500',
  },
  infoWarn: {
    color: C.amber,
  },
  infoSub: {
    color: W.w46,
    fontSize: 12,
    marginTop: 2,
  },
  divider: {
    height: 1,
    backgroundColor: W.w8,
    marginVertical: 14,
  },
  /* bomba */
  pumpRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
  },
  pumpName: {
    color: C.white,
    fontSize: 17,
    fontWeight: '500',
  },
  pumpSub: {
    color: W.w46,
    fontSize: 12,
    marginTop: 2,
  },
  timerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    gap: 10,
    marginTop: 20,
  },
  timerValue: {
    color: C.white,
    fontFamily: C.mono,
    fontSize: 32,
    letterSpacing: -0.5,
    fontVariant: ['tabular-nums'],
  },
  timerLabel: {
    color: W.w46,
    fontSize: 12,
  },
  progressTrack: {
    marginTop: 16,
    height: 6,
    borderRadius: 2,
    overflow: 'hidden',
    backgroundColor: W.w8,
  },
  progressFill: {
    height: '100%',
  },
  progressOn: {
    backgroundColor: C.emerald,
  },
  progressWarn: {
    backgroundColor: C.amber400,
  },
  progressOff: {
    backgroundColor: 'transparent',
  },
  durationBlock: {
    marginTop: 24,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  durInput: {
    width: 64,
    textAlign: 'center',
    color: C.white,
    backgroundColor: 'transparent',
    fontVariant: ['tabular-nums'],
    fontSize: 16,
  },
  durMono: {
    minWidth: 76,
    textAlign: 'center',
    fontFamily: C.mono,
    color: W.w86,
    fontSize: 15,
  },
  valueBig: {
    minWidth: 36,
    textAlign: 'center',
    color: C.white,
    fontSize: 18,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 12,
  },
  pumpActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 22,
    borderTopWidth: 1,
    borderTopColor: W.w8,
    paddingTop: 20,
  },
  /* programador */
  schedHint: {
    color: W.w46,
    fontSize: 12,
  },
  fieldBlock: {
    marginTop: 20,
    paddingTop: 18,
    borderTopWidth: 1,
    borderTopColor: W.w8,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 8,
  },
  previewBox: {
    marginTop: 20,
    borderTopWidth: 1,
    borderTopColor: W.w8,
    paddingTop: 16,
  },
  previewLine: {
    color: C.white,
    fontSize: 14,
    fontWeight: '500',
  },
  previewSub: {
    color: W.w62,
    fontSize: 13,
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  previewWarn: {
    color: C.amber,
    fontSize: 12,
    marginTop: 6,
  },
  schedFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
    marginTop: 14,
  },
  schedOffline: {
    color: W.w46,
    fontSize: 12,
    marginTop: 8,
  },
  /* emergencia */
  emergencyRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  emergencyText: {
    flexDirection: 'row',
    gap: 12,
    flex: 1,
    minWidth: 220,
  },
  emergencyTitle: {
    color: C.redText,
    fontSize: 16,
    fontWeight: '500',
  },
  emergencyBody: {
    color: W.w62,
    fontSize: 14,
    marginTop: 2,
  },
  emergencyActive: {
    color: C.amber,
    fontSize: 14,
    marginTop: 14,
  },
  modalFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 22,
    borderTopWidth: 1,
    borderTopColor: W.w10,
    paddingTop: 20,
  },
  /* dispositivo */
  dataRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: W.w8,
  },
  dataLabel: {
    color: W.w46,
    fontSize: 13,
  },
  dataRight: {
    alignItems: 'flex-end',
  },
  dataValue: {
    color: C.white,
    fontSize: 14,
    fontFamily: C.mono,
  },
  dataHint: {
    color: W.w36,
    fontSize: 11,
    marginTop: 2,
  },
  demoBox: {
    marginTop: 20,
    borderWidth: 1,
    borderColor: EM.border,
    backgroundColor: EM.bg,
    borderRadius: 8,
    padding: 14,
  },
  demoTitle: {
    color: C.emeraldL,
    fontSize: 14,
    fontWeight: '600',
  },
  demoBody: {
    color: W.w62,
    fontSize: 12,
    marginTop: 4,
    lineHeight: 18,
  },
  /* footer */
  footer: {
    marginTop: 48,
    borderTopWidth: 1,
    borderTopColor: W.w10,
    paddingTop: 24,
  },
  footerAuthors: {
    color: W.w46,
    fontSize: 13,
  },
  footerSub: {
    color: W.w30,
    fontSize: 13,
    marginTop: 4,
  },
});