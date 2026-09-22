import {
  BleManager,
  Device,
  Characteristic,
  Subscription,
} from 'react-native-ble-plx';
import { useState, useEffect } from 'react';
import { PermissionsAndroid, Platform } from 'react-native';
import {
  EspState,
  RelayMessage,
  ScheduleList,
  WifiList,
  isState,
  isSchedules,
  isWifis,
  parseMessage,
  syncTime,
  scheduleList,
  wifiScan,
} from './protocol';
import { utf8ToBase64, base64ToUtf8 } from './codec';

const SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const RX_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const TX_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

export type BleStatus = 'idle' | 'scanning' | 'connecting' | 'connected' | 'error';

export interface ScannedDevice {
  id: string;
  name: string;
  rssi: number | null;
  isConnectable: boolean | null;
}

type Watch = () => void;

class BleService {
  status: BleStatus = 'idle';
  error: string | null = null;
  devices: ScannedDevice[] = [];
  deviceName = '';
  rssi: number | null = null;
  mtu = 0;
  lastState: EspState | null = null;
  lastSchedules: ScheduleList | null = null;
  lastWifis: WifiList | null = null;

  private manager: BleManager = new BleManager();
  private device: Device | null = null;
  private txChar: Characteristic | null = null;
  private rxChar: Characteristic | null = null;
  private monitorSub: Subscription | null = null;
  private disconnectedSub: Subscription | null = null;
  private resyncTimer: ReturnType<typeof setInterval> | null = null;
  private watchers = new Set<Watch>();

  subscribe(w: Watch): () => void {
    this.watchers.add(w);
    return () => this.watchers.delete(w);
  }

  private emit() {
    this.watchers.forEach((w) => w());
  }

  private debug(msg: string) {
    console.log('[BLE]', msg);
  }

  async startScan() {
    this.status = 'scanning';
    this.error = null;
    this.devices = [];
    this.emit();
    if (Platform.OS === 'android') {
      const perms: any[] = [];
      if (Platform.Version >= 31) {
        perms.push(
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT
        );
      } else {
        perms.push(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
      }
      try {
        await PermissionsAndroid.requestMultiple(perms);
      } catch {
        /* continua sin permisos; el escaneo fallara y se reporta */
      }
    }
    this.manager.startDeviceScan(
      null,
      { allowDuplicates: false },
      (error, device) => {
        if (error) {
          this.status = 'idle';
          this.error = error.message || 'Error al escanear';
          this.emit();
          return;
        }
        if (!device) return;
        const name = device.name || device.localName || '';
        if (!name.toUpperCase().startsWith('FUMITEC')) return;
        const id = device.id;
        const idx = this.devices.findIndex((d) => d.id === id);
        const entry: ScannedDevice = {
          id,
          name,
          rssi: device.rssi ?? null,
          isConnectable: device.isConnectable ?? null,
        };
        if (idx >= 0) this.devices[idx] = entry;
        else this.devices.push(entry);
        this.emit();
      }
    );
  }

  stopScan() {
    this.manager.stopDeviceScan();
    if (this.status === 'scanning') this.status = 'idle';
    this.emit();
  }

  async connect(id: string) {
    this.status = 'connecting';
    this.error = null;
    this.emit();
    try {
      await this.manager.stopDeviceScan();
      const device = await this.manager.connectToDevice(id, { autoConnect: false });
      this.device = device;
      try {
        await device.requestMTU(256);
        this.mtu = 256;
      } catch {
        this.mtu = 0;
      }
      await device.discoverAllServicesAndCharacteristics();
      const service = await device.services().then((sv) =>
        sv.find((s) => s.uuid.toLowerCase() === SERVICE_UUID)
      );
      if (!service) throw new Error('Servicio GATT no encontrado');

      const chars = await service.characteristics();
      this.rxChar = chars.find((c) => c.uuid.toLowerCase() === RX_UUID) ?? null;
      this.txChar = chars.find((c) => c.uuid.toLowerCase() === TX_UUID) ?? null;
      if (!this.rxChar || !this.txChar) throw new Error('Caracteristicas RX/TX no encontradas');

      this.monitorSub = this.txChar.monitor((err, c) => {
        if (err) {
          this.debug('monitor error: ' + err.message);
          return;
        }
        if (!c || !c.value) return;
        const json = base64ToUtf8(c.value);
        const msg = parseMessage(json);
        if (msg) this.dispatch(msg);
      });

      this.disconnectedSub = this.manager.onDeviceDisconnected(id, () => {
        this.teardown();
        this.debug('dispositivo desconectado');
      });

      this.deviceName = device.name || device.localName || device.id;
      this.rssi = device.rssi ?? null;
      this.status = 'connected';
      this.emit();

      this.send(syncTime());
      this.send(scheduleList());

      /* Re-sincronizar hora y horarios cada 30 s (igual que la web) */
      this.resyncTimer = setInterval(() => {
        if (this.status === 'connected') {
          this.send(syncTime());
          this.send(scheduleList());
        }
      }, 30000);
    } catch (e: any) {
      this.status = 'idle';
      this.error = e?.message || 'No se pudo conectar';
      this.emit();
    }
  }

  async disconnect() {
    try {
      await this.manager.cancelDeviceConnection(this.device?.id ?? '');
    } catch {
      /* ya desconectado */
    }
    this.teardown();
  }

  private teardown() {
    if (this.resyncTimer) {
      clearInterval(this.resyncTimer);
      this.resyncTimer = null;
    }
    this.monitorSub?.remove();
    this.monitorSub = null;
    this.disconnectedSub?.remove();
    this.disconnectedSub = null;
    this.rxChar = null;
    this.txChar = null;
    this.device = null;
    this.deviceName = '';
    this.rssi = null;
    this.mtu = 0;
    if (this.status !== 'error') this.status = 'idle';
    this.emit();
  }

  async send(json: string) {
    if (!this.rxChar) {
      this.error = 'No conectado';
      this.emit();
      return;
    }
    try {
      await this.rxChar.writeWithResponse(utf8ToBase64(json));
    } catch (e: any) {
      this.error = 'Fallo al enviar: ' + (e?.message || 'desconocido');
      this.emit();
    }
  }

  requestWifiScan() {
    this.lastWifis = null;
    this.emit();
    this.send(wifiScan());
  }

  private dispatch(msg: RelayMessage) {
    if (isState(msg)) {
      this.lastState = msg;
    } else if (isSchedules(msg)) {
      this.lastSchedules = msg;
    } else if (isWifis(msg)) {
      this.lastWifis = msg;
    }
    this.emit();
  }
}

export const ble = new BleService();

export function useBleSignal(): BleService {
  const [, tick] = useState(0);
  useEffect(() => ble.subscribe(() => tick((x) => x + 1)), []);
  return ble;
}