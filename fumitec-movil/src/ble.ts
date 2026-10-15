import {
  BleManager,
  Device,
  Characteristic,
  Subscription,
  State as AdapterState,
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
import { utf8ToBase64 } from './codec';
import { JsonFrameAssembler } from './framing';
import { DemoDevice } from './demo';

const SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const RX_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const TX_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

/** Corta el escaneo para no dejar la radio encendida indefinidamente. */
const SCAN_TIMEOUT_MS = 20000;
/** Esperas entre reintentos de reconexión antes de volver a escanear. */
const RECONNECT_MS = [1200, 3000, 6000];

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
  /** true cuando el estado proviene del dispositivo simulado, no de la placa. */
  isDemo = false;
  lastState: EspState | null = null;
  lastSchedules: ScheduleList | null = null;
  lastWifis: WifiList | null = null;

  private manager: BleManager = new BleManager();
  private device: Device | null = null;
  private txChar: Characteristic | null = null;
  private rxChar: Characteristic | null = null;
  private monitorSub: Subscription | null = null;
  private disconnectedSub: Subscription | null = null;
  private adapterSub: Subscription | null = null;
  private resyncTimer: ReturnType<typeof setInterval> | null = null;
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private demoTimer: ReturnType<typeof setInterval> | null = null;

  private demo: DemoDevice | null = null;
  private lastDeviceId: string | null = null;
  private reconnectAttempts = 0;
  private userDisconnected = false;

  /** Reensambla las tramas JSON que el firmware fragmenta a 240 B. */
  private frames = new JsonFrameAssembler();
  /** Cola que serializa las escrituras: writeWithResponse no admite solapes. */
  private txQueue: Promise<void> = Promise.resolve();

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

  /* ------------------------------------------------------------------ */
  /* Escaneo y conexion                                                 */
  /* ------------------------------------------------------------------ */

  /** Avisa si el Bluetooth del telefono esta apagado. */
  private watchAdapter() {
    if (this.adapterSub) return;
    this.adapterSub = this.manager.onStateChange((s) => {
      if (s === AdapterState.PoweredOff) {
        this.error = 'El Bluetooth del teléfono está apagado';
        this.emit();
      } else if (s === AdapterState.PoweredOn && this.error?.startsWith('El Bluetooth')) {
        this.error = null;
        this.emit();
      }
    }, true);
  }

  private async requestPermissions() {
    if (Platform.OS !== 'android') return;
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

  async startScan() {
    if (this.status === 'connected' || this.status === 'connecting') return;
    this.watchAdapter();
    this.status = 'scanning';
    this.error = null;
    this.devices = [];
    this.emit();

    await this.requestPermissions();

    this.manager.startDeviceScan(null, { allowDuplicates: false }, (error, device) => {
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
    });

    this.clearScanTimer();
    this.scanTimer = setTimeout(() => this.stopScan(), SCAN_TIMEOUT_MS);
  }

  private clearScanTimer() {
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
  }

  stopScan() {
    this.clearScanTimer();
    this.manager.stopDeviceScan();
    if (this.status === 'scanning') this.status = 'idle';
    this.emit();
  }

  /** Conexion pedida por el usuario: reinicia el contador de reintentos. */
  async connect(id: string) {
    this.reconnectAttempts = 0;
    this.userDisconnected = false;
    await this.connectInternal(id);
  }

  private async connectInternal(id: string) {
    this.clearReconnectTimer();
    this.watchAdapter();
    this.status = 'connecting';
    this.error = null;
    this.emit();
    try {
      await this.manager.stopDeviceScan();
      const device = await this.manager.connectToDevice(id, { autoConnect: false });
      this.device = device;
      this.lastDeviceId = id;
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
        this.acceptChunk(c.value);
      });

      this.disconnectedSub = this.manager.onDeviceDisconnected(id, () => {
        this.handleDisconnect();
      });

      this.deviceName = device.name || device.localName || device.id;
      this.rssi = device.rssi ?? null;
      this.status = 'connected';
      this.reconnectAttempts = 0;
      this.userDisconnected = false;
      this.emit();

      await this.send(syncTime());
      await this.send(scheduleList());

      /* Re-sincronizar hora y horarios cada 30 s (igual que la web) */
      this.clearResyncTimer();
      this.resyncTimer = setInterval(() => {
        if (this.status === 'connected' && !this.isDemo) {
          this.send(syncTime());
          this.send(scheduleList());
        }
      }, 30000);
    } catch (e: any) {
      this.teardown();
      this.status = 'idle';
      this.error = e?.message || 'No se pudo conectar';
      this.emit();
    }
  }

  private clearResyncTimer() {
    if (this.resyncTimer) {
      clearInterval(this.resyncTimer);
      this.resyncTimer = null;
    }
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /** Se perdio la conexion: intenta reconectar antes de volver a escanear. */
  private handleDisconnect() {
    this.teardown();
    if (this.userDisconnected || this.isDemo || !this.lastDeviceId) {
      this.status = 'idle';
      this.emit();
      return;
    }
    if (this.reconnectAttempts >= RECONNECT_MS.length) {
      this.debug('sin reconexion tras varios intentos');
      this.status = 'idle';
      this.emit();
      return;
    }
    const delay = RECONNECT_MS[this.reconnectAttempts++];
    this.status = 'connecting';
    this.emit();
    this.debug(`reconectando en ${delay} ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.userDisconnected || !this.lastDeviceId) return;
      this.connectInternal(this.lastDeviceId).catch(() => undefined);
    }, delay);
  }

  async disconnect() {
    this.userDisconnected = true;
    this.clearReconnectTimer();
    if (this.isDemo) {
      this.stopDemo();
      return;
    }
    try {
      await this.manager.cancelDeviceConnection(this.device?.id ?? '');
    } catch {
      /* ya desconectado */
    }
    this.teardown();
    this.status = 'idle';
    this.emit();
  }

  private teardown() {
    this.clearResyncTimer();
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
    this.frames.reset();
    this.txQueue = Promise.resolve();
  }

  /* ------------------------------------------------------------------ */
  /* Trama entrante                                                     */
  /* ------------------------------------------------------------------ */

  /** Acumula trozos base64 y despacha los mensajes que queden completos. */
  private acceptChunk(b64: string) {
    this.frames.push(b64).forEach((m) => this.dispatch(m));
  }

  private acceptJson(raw: string) {
    const msg = parseMessage(raw);
    if (msg) this.dispatch(msg);
  }

  /* ------------------------------------------------------------------ */
  /* Salida                                                             */
  /* ------------------------------------------------------------------ */

  /** Encola una escritura. Las llamadas concurrentes se serializan solas. */
  async send(json: string): Promise<void> {
    if (this.demo) {
      this.demo.command(json).forEach((raw) => this.acceptJson(raw));
      return;
    }
    const char = this.rxChar;
    if (!char) {
      this.error = 'No conectado';
      this.emit();
      return;
    }
    this.txQueue = this.txQueue
      .then(() => this.writeChar(char, json))
      .catch(() => undefined);
    return this.txQueue;
  }

  /** Envia varios comandos en orden, esperando a que termine cada uno. */
  async sendMany(cmds: string[]): Promise<void> {
    for (const c of cmds) await this.send(c);
  }

  private async writeChar(char: Characteristic, json: string): Promise<void> {
    try {
      await char.writeWithResponse(utf8ToBase64(json));
    } catch (e: any) {
      this.error = 'Fallo al enviar: ' + (e?.message || 'desconocido');
      this.emit();
    }
  }

  requestWifiScan() {
    this.lastWifis = null;
    this.emit();
    if (this.demo) this.demo.command(wifiScan());
    else this.send(wifiScan());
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

  /* ------------------------------------------------------------------ */
  /* Modo demo (sin placa)                                              */
  /* ------------------------------------------------------------------ */

  startDemo() {
    this.stopScan();
    this.teardown();
    this.clearReconnectTimer();
    this.userDisconnected = false;
    this.lastDeviceId = null;

    this.demo = new DemoDevice();
    this.isDemo = true;
    this.deviceName = 'FumiTec (demo)';
    this.rssi = -54;
    this.mtu = 0;
    this.error = null;
    this.status = 'connected';
    this.emit();

    /* Mismo arranque que una conexion real: hora y horarios. */
    this.demo.command(syncTime()).forEach((raw) => this.acceptJson(raw));
    this.demo.command(scheduleList()).forEach((raw) => this.acceptJson(raw));

    if (this.demoTimer) clearInterval(this.demoTimer);
    this.demoTimer = setInterval(() => this.demoTick(), 500);
    this.demoTick();
  }

  stopDemo() {
    if (this.demoTimer) {
      clearInterval(this.demoTimer);
      this.demoTimer = null;
    }
    this.demo = null;
    this.isDemo = false;
    this.lastState = null;
    this.lastSchedules = null;
    this.lastWifis = null;
    this.deviceName = '';
    this.rssi = null;
    this.error = null;
    this.status = 'idle';
    this.emit();
  }

  /** Acelera el reloj simulado (1 = tiempo real, 60 = un minuto por segundo). */
  setDemoSpeed(speed: number) {
    this.demo?.setSpeed(speed);
    this.emit();
  }

  private demoTick() {
    if (!this.demo) return;
    const extra = this.demo.tick();
    this.acceptJson(this.demo.state());
    extra.forEach((raw) => this.acceptJson(raw));
  }
}

export const ble = new BleService();

export function useBleSignal(): BleService {
  const [, tick] = useState(0);
  useEffect(() => ble.subscribe(() => tick((x) => x + 1)), []);
  return ble;
}
