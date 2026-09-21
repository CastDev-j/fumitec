import { WebSocketServer, WebSocket } from 'ws';
import { readFile } from 'node:fs/promises';

const CONFIG_FILE = new URL('../data/config.json', import.meta.url);

/**
 * FumiTec WebSocket Relay
 * - Navegadores se conectan a /ws (mismo origen que la app Astro).
 * - El relé mantiene UNA sola conexion hacia el ESP32 y la replica a todos
 *   los navegadores, y reenvia los comandos de cualquier navegador al ESP32.
 */
export function attachRelay(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const browsers = new Set();

  let esp = null;
  let espUrl = process.env.ESP32_WS || '';

  async function loadConfig() {
    try {
      const raw = await readFile(CONFIG_FILE, 'utf-8');
      const cfg = JSON.parse(raw);
      if (cfg && typeof cfg.espUrl === 'string' && cfg.espUrl) {
        espUrl = cfg.espUrl;
      }
    } catch {
      /* usa el valor actual */
    }
  }

  function sendEspState() {
    const info = {
      type: 'info',
      relay: 'connected',
      esp: esp && esp.readyState === esp.OPEN ? 'online' : 'offline',
      espUrl,
    };
    const raw = JSON.stringify(info);
    for (const c of browsers) {
      if (c.readyState === c.OPEN) c.send(raw);
    }
  }

  function broadcastRaw(data) {
    for (const c of browsers) {
      if (c.readyState === c.OPEN) c.send(data);
    }
  }

  function connectToEsp(url) {
    if (esp) {
      const old = esp;
      esp = null;
      old.removeAllListeners();
      old.on('error', () => {});
      try {
        old.close();
      } catch {
        /* noop */
      }
    }

    const target = url || espUrl;
    if (!target) {
      sendEspState();
      return;
    }
    espUrl = target;

    const pending = new WebSocket(target);
    esp = pending;
    esp.on('open', () => sendEspState());
    esp.on('message', (data) => broadcastRaw(data));
    esp.on('close', () => {
      if (esp === pending) esp = null;
      sendEspState();
    });
    esp.on('error', () => {
      if (esp === pending) esp = null;
      sendEspState();
    });
  }

  const FORWARD = new Set(['command', 'timer', 'stop', 'ping', 'sync', 'schedule-set', 'schedule-del', 'schedule-list']);

  wss.on('connection', (socket) => {
    browsers.add(socket);
    loadConfig().finally(() => sendEspState());

    socket.on('message', (raw) => {
      let msg = null;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (FORWARD.has(msg.type)) {
        if (esp && esp.readyState === esp.OPEN) {
          esp.send(raw);
        } else {
          sendEspState();
        }
        return;
      }
    });

    socket.on('close', () => {
      browsers.delete(socket);
    });
    socket.on('error', () => {
      browsers.delete(socket);
    });
  });

  /* Conexión automática: conectar al iniciar y reintentar cada 5 s */
  loadConfig().finally(() => connectToEsp(espUrl));
  const retryTimer = setInterval(() => {
    if (!esp || esp.readyState === esp.CLOSED || esp.readyState === esp.CLOSING) {
      connectToEsp(espUrl);
    }
  }, 5000);
  retryTimer.unref?.();

  return wss;
}