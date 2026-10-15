import { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable } from 'react-native';
import { useBleSignal } from '../ble';
import { C, W } from '../ui/theme';
import SprayLogo from '../ui/SprayLogo';
import { Btn } from '../ui/controls';

const STEPS: [string, string][] = [
  ['01', 'Activa el Bluetooth del teléfono'],
  ['02', 'Mantén la ESP32 encendida — anuncia «FumiTec» por BLE'],
  ['03', 'Listo: la conexión se hace sola'],
];

export default function ConnectView() {
  const b = useBleSignal();
  const [cooldownUntil, setCooldownUntil] = useState(0);

  /* auto-scan mientras no haya conexion */
  useEffect(() => {
    if (b.status !== 'idle') return;
    if (Date.now() < cooldownUntil) return;
    const t = setTimeout(() => b.startScan(), 600);
    return () => clearTimeout(t);
  }, [b.status, cooldownUntil, b]);

  /* auto-conexion al mejor dispositivo detectado */
  useEffect(() => {
    if (b.status !== 'scanning' || b.devices.length === 0) return;
    const best = b.devices.reduce((a, d) => ((d.rssi ?? -127) > (a.rssi ?? -127) ? d : a));
    const t = setTimeout(() => {
      if (b.status !== 'scanning') return;
      b.connect(best.id).catch(() => {
        setCooldownUntil(Date.now() + 4000);
      });
    }, 1200);
    return () => clearTimeout(t);
  }, [b.devices, b.status, b]);

  const manualConnect = (id: string) => {
    b.stopScan();
    b.connect(id).catch(() => setCooldownUntil(Date.now() + 4000));
  };

  const busy = b.status === 'scanning' || b.status === 'connecting';

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.wrap} overScrollMode="never">
        <View style={styles.center}>
          <View style={styles.logoWrap}>
            <SprayLogo size={64} />
            {b.status === 'connected' ? null : <View style={styles.pulseDot} />}
          </View>

          <Text style={styles.title}>
            {b.status === 'connecting' ? 'Conectando…' : 'Buscando ESP32…'}
          </Text>
          <Text style={styles.sub}>
            Asegúrate de que el dispositivo FumiTec esté encendido y cerca.
          </Text>

          <View style={styles.steps}>
            {STEPS.map(([i, t]) => (
              <View key={i} style={styles.step}>
                <Text style={styles.stepIndex}>{i}</Text>
                <Text style={styles.stepText}>{t}</Text>
              </View>
            ))}
          </View>

          {b.error ? (
            <View style={styles.errorBlock}>
              <Text style={styles.error}>{b.error}</Text>
              <Btn label="Reintentar" onPress={() => { setCooldownUntil(0); b.startScan(); }} />
            </View>
          ) : (
            <View style={styles.retrying}>
              <View style={[styles.dot, busy ? styles.dotDim : null]} />
              <Text style={styles.retryingText}>
                {b.status === 'connecting' ? 'Conectando al dispositivo…' : 'Reintentando automáticamente…'}
              </Text>
            </View>
          )}

          {b.devices.length > 0 ? (
            <View style={styles.list}>
              {b.devices.map((d) => (
                <Pressable
                  key={d.id}
                  onPress={() => manualConnect(d.id)}
                  style={({ pressed }) => [styles.devRow, pressed && styles.devPressed]}
                >
                  <View style={styles.flex1}>
                    <Text style={styles.devName}>{d.name}</Text>
                    <Text style={styles.muted}>{d.id}</Text>
                  </View>
                  <Text style={styles.muted}>{d.rssi ?? '—'} dBm</Text>
                  <Text style={styles.connect}>Conectar</Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          {/* Sin placa a mano: estado generado por el dispositivo simulado */}
          <Pressable
            onPress={() => b.startDemo()}
            style={({ pressed }) => [styles.demoBtn, pressed && styles.devPressed]}
            accessibilityRole="button"
          >
            <Text style={styles.demoLabel}>Probar sin la placa</Text>
            <Text style={styles.demoSub}>
              Abre la app con un dispositivo simulado que responde a los mismos comandos.
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: C.bg,
  },
  wrap: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 48,
  },
  center: {
    alignItems: 'center',
  },
  logoWrap: {
    position: 'relative',
  },
  pulseDot: {
    position: 'absolute',
    top: 0,
    right: -4,
    width: 12,
    height: 12,
    borderRadius: 2,
    backgroundColor: C.emerald,
  },
  title: {
    color: C.white,
    fontSize: 24,
    fontWeight: '600',
    letterSpacing: -0.5,
    marginTop: 28,
    textAlign: 'center',
  },
  sub: {
    color: W.w62,
    fontSize: 14,
    marginTop: 8,
    maxWidth: 380,
    textAlign: 'center',
  },
  steps: {
    marginTop: 32,
    gap: 12,
    alignSelf: 'stretch',
    maxWidth: 380,
  },
  step: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  stepIndex: {
    color: W.w46,
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  stepText: {
    color: W.w76,
    fontSize: 14,
    flex: 1,
  },
  retrying: {
    marginTop: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  retryingText: {
    color: W.w46,
    fontSize: 12,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: C.emerald,
  },
  dotDim: {
    backgroundColor: W.w30,
  },
  errorBlock: {
    marginTop: 24,
    alignItems: 'center',
    gap: 14,
    maxWidth: 340,
  },
  error: {
    color: '#f87171',
    fontSize: 13,
    textAlign: 'center',
  },
  list: {
    marginTop: 24,
    alignSelf: 'stretch',
    maxWidth: 380,
    borderTopWidth: 1,
    borderTopColor: W.w8,
  },
  devRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: W.w8,
  },
  devPressed: {
    backgroundColor: W.w10,
  },
  devName: {
    color: C.white,
    fontSize: 15,
    fontWeight: '600',
  },
  muted: {
    color: W.w46,
    fontSize: 12,
  },
  flex1: {
    flex: 1,
  },
  connect: {
    color: C.emerald,
    fontSize: 13,
    fontWeight: '600',
  },
  demoBtn: {
    marginTop: 28,
    alignSelf: 'stretch',
    maxWidth: 380,
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 8,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  demoLabel: {
    color: C.emeraldL,
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'center',
  },
  demoSub: {
    color: W.w46,
    fontSize: 12,
    marginTop: 4,
    textAlign: 'center',
  },
});