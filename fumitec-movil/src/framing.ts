/**
 * Reensamblado de las tramas JSON que llegan por BLE.
 *
 * NimBLE no fragmenta: el firmware parte a mano el JSON ya codificado en base64
 * en trozos de 240 B (limite del MTU negociado), y react-native-ble-plx entrega
 * cada notificacion como un base64 independiente. El transporte, por tanto, ve
 * una secuencia de trozos que hay que volver a unir antes de parsear.
 *
 * La logica vive aqui, aislada de react-native, para poder probarla con node
 * (ver scripts/check-protocol.js).
 */
import { RelayMessage, parseMessage } from './protocol';
import { base64ToUtf8 } from './codec';

export class JsonFrameAssembler {
  private buf = '';
  private at = 0;

  constructor(
    /** Base64 acumulado maximo antes de dar la trama por corrupta. */
    private readonly maxChars = 16384,
    /** Si una trama se queda a medias mas de esto, se descarta. */
    private readonly staleMs = 2500
  ) {}

  reset() {
    this.buf = '';
    this.at = 0;
  }

  /** Acumula un trozo y devuelve los mensajes que hayan quedado completos. */
  push(chunk: string, now = Date.now()): RelayMessage[] {
    if (this.at !== 0 && now - this.at > this.staleMs) this.reset();
    this.at = now;

    this.buf += chunk;
    if (this.buf.length > this.maxChars) {
      this.reset();
      return [];
    }

    /* Hay que decidir sobre el texto DECODIFICADO: el alfabeto base64 no
     * incluye '}', asi que comprobarlo sobre el buffer crudo nunca acierta. */
    const text = base64ToUtf8(this.buf).trim();
    if (!text.endsWith('}')) return [];

    this.reset();
    const msg = parseMessage(text);
    return msg ? [msg] : [];
  }
}
