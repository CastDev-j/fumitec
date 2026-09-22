import { useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
} from 'react-native';
import { useBleSignal } from '../ble';
import { WifiNet, wifiSet } from '../protocol';
import { C, W } from '../ui/theme';
import { Modal } from '../ui/Modal';
import { Btn, Field, Icon, Spinner } from '../ui/controls';
import { toast } from '../ui/toast';

export default function WifiModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const b = useBleSignal();
  const st = b.lastState;
  const [scratch, setScratch] = useState<WifiNet[] | null>(b.lastWifis?.nets ?? null);
  const [selected, setSelected] = useState<string | null>(null);
  const [pass, setPass] = useState('');
  const [scanning, setScanning] = useState(false);

  /* adopta el resultado de un escaneo en cuanto llega por el hilo BLE */
  useEffect(() => {
    if (!open) return;
    const unsub = b.subscribe(() => {
      setScratch((prev) => {
        const cur = b.lastWifis;
        if (cur && cur.nets !== prev) return cur.nets;
        return prev;
      });
      if (b.lastWifis) setScanning(false);
    });
    return unsub;
  }, [open, b]);

  /* corta el indicador de escaneo si el dispositivo no responde */
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => setScanning(false), 12000);
    return () => clearTimeout(t);
  }, [open, scanning]);

  const onShow = () => {
    setSelected(null);
    setPass('');
    setScratch(b.lastWifis?.nets ?? null);
    setScanning(true);
    b.requestWifiScan();
  };

  const nets = useMemo(() => {
    const list = scratch ? [...scratch].sort((a, a2) => a2.rssi - a.rssi) : [];
    return list.slice(0, 24);
  }, [scratch]);

  const net = selected ? nets.find((n) => n.ssid === selected) ?? null : null;
  const netSecured = selected ? (net?.secured ?? true) : false;

  const rescan = () => {
    setScratch(null);
    setSelected(null);
    setPass('');
    setScanning(true);
    b.requestWifiScan();
  };

  const save = () => {
    if (!selected) return;
    if (netSecured && !pass.trim()) {
      toast('Contraseña necesaria', { desc: 'Esta red está protegida.', kind: 'error' });
      return;
    }
    b.send(wifiSet(selected, pass.trim()));
    toast('Red enviada', {
      desc: 'La ESP32 intentará conectarse y recordará la red.',
      kind: 'success',
    });
    onClose();
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      onShow={onShow}
      title="Red WiFi"
      description="Elige la red de 2.4 GHz a la que se conectará la ESP32."
    >
      <View style={styles.card}>
        {/* Una sola zona: red actual, escaneo, lista, contraseña y acciones */}
        <View style={styles.zoneHead}>
          <View style={styles.flex1}>
            <Text style={styles.zoneLabel}>Red de la ESP32</Text>
            <Text style={styles.zoneValue} numberOfLines={1}>
              {st?.sta_ssid || 'sin configurar'}
            </Text>
            <Text style={styles.zoneSub}>
              {st?.sta_connected ? `conectada · IP ${st.sta_ip}` : 'no conectada a ningún router'}
            </Text>
          </View>
          <Pressable
            onPress={rescan}
            disabled={scanning}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.scanBtn,
              scanning && styles.scanBtnBusy,
              pressed && styles.pressed,
            ]}
          >
            {scanning ? <Spinner size={13} color={C.white} /> : <Icon name="rotate" size={13} color={C.white} />}
            <Text style={styles.scanBtnText}>{scanning ? 'Buscando' : 'Escanear'}</Text>
          </Pressable>
        </View>

        {scanning && nets.length === 0 ? (
          <View style={styles.scanRow}>
            <Spinner size={13} color={C.emerald} />
            <Text style={styles.scanText}>Escaneando redes disponibles…</Text>
          </View>
        ) : null}

        {nets.length > 0 ? (
          <ScrollView style={styles.list} bounces={false} keyboardShouldPersistTaps="handled">
            {nets.map((n) => {
              const sel = selected === n.ssid;
              return (
                <Pressable
                  key={n.ssid}
                  onPress={() => {
                    setSelected(n.ssid);
                    setPass('');
                  }}
                  style={({ pressed }) => [
                    styles.netRow,
                    sel && styles.netRowSel,
                    pressed && styles.netPressed,
                  ]}
                >
                  <View style={styles.flex1}>
                    <Text style={[styles.netName, sel && styles.netNameSel]} numberOfLines={1}>
                      {n.ssid}
                    </Text>
                    <Text style={styles.mutedSmall}>
                      {n.secured ? 'red protegida' : 'red abierta'} · {n.rssi} dBm
                    </Text>
                  </View>
                  {n.secured && !sel ? <Icon name="lock" size={12} color={W.w36} /> : null}
                  {sel ? <Icon name="check" size={13} color={C.emerald} /> : null}
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {!scanning && nets.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>
              No se encontraron redes. Verifica que el acceso sea de 2.4 GHz y vuelve a intentarlo.
            </Text>
            <Btn small icon="rotate" label="Escanear de nuevo" onPress={rescan} />
          </View>
        ) : null}

        {selected ? (
          <View style={styles.passBlock}>
            <Text style={styles.zoneLabel}>Contraseña{netSecured ? '' : ' (opcional)'}</Text>
            {!netSecured ? (
              <Text style={styles.mutedSmall}>Red abierta: puedes dejar el campo vacío.</Text>
            ) : null}
            <Field
              style={styles.passField}
              value={pass}
              onChangeText={setPass}
              secureTextEntry={netSecured}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Contraseña"
            />
          </View>
        ) : null}

        <View style={styles.footer}>
          <Btn label="Cancelar" onPress={onClose} />
          <Btn
            icon="wifi"
            label="Guardar y conectar"
            variant="primary"
            disabled={!selected || (netSecured && !pass.trim())}
            onPress={save}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 8,
    backgroundColor: C.surface,
    padding: 14,
  },
  zoneHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 12,
  },
  zoneLabel: {
    color: W.w46,
    fontSize: 12,
    fontWeight: '500',
    marginBottom: 2,
  },
  zoneValue: {
    color: C.white,
    fontSize: 14,
    fontWeight: '500',
  },
  zoneSub: {
    color: W.w46,
    fontSize: 12,
    marginTop: 2,
  },
  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 34,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: W.w12,
    borderRadius: 6,
    backgroundColor: 'transparent',
  },
  scanBtnBusy: {
    opacity: 0.9,
  },
  scanBtnText: {
    color: C.white,
    fontSize: 13,
    fontWeight: '500',
  },
  pressed: {
    backgroundColor: W.w10,
  },
  scanRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  scanText: {
    color: W.w62,
    fontSize: 13,
  },
  list: {
    maxHeight: 250,
    borderTopWidth: 1,
    borderTopColor: W.w8,
  },
  netRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 2,
    borderBottomWidth: 1,
    borderBottomColor: W.w10,
  },
  netRowSel: {
    borderBottomColor: 'rgba(52,211,153,0.35)',
    backgroundColor: 'transparent',
  },
  netPressed: {
    backgroundColor: W.w10,
  },
  netName: {
    color: C.white,
    fontSize: 14,
    fontWeight: '500',
  },
  netNameSel: {
    color: C.emeraldL,
  },
  mutedSmall: {
    color: W.w46,
    fontSize: 11,
    marginTop: 2,
  },
  emptyBox: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 18,
  },
  emptyText: {
    color: W.w46,
    fontSize: 13,
    textAlign: 'center',
  },
  passBlock: {
    marginTop: 14,
  },
  passField: {
    marginTop: 6,
  },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 16,
    borderTopWidth: 1,
    borderTopColor: W.w10,
    paddingTop: 16,
  },
  flex1: {
    flex: 1,
  },
});