/*
 * FumiTec - Servicio GATT por BLE (estilo UART)
 *
 * Permite controlar la ESP32 desde la PWA mediante Web Bluetooth:
 *   - Service 6E400001-B5A3-F393-E0A9-E50E24DCCA9E
 *   - RX (write)   -> JSON igual al protocolo del WebSocket
 *   - TX (notify)  -> broadcast de estado/schedules igual que el WS
 */

#include <string.h>
#include <stdint.h>

#include "esp_log.h"
#include "esp_timer.h"
#include "nimble/ble.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "host/ble_hs.h"
#include "host/ble_att.h"
#include "host/ble_gap.h"
#include "host/util/util.h"
#include "os/os_mbuf.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"

#include "ble_gatt.h"

#define BLE_TAG        "BLE"
#define BLE_BUF_MAX    1024
#define BLE_MAX_CLIENTS 3

extern void cmd_process_json(const char *json);

/* ------------------------------------------------------------------ */
/* Base64: react-native-ble-plx SIEMPRE envia/recibe base64            */
/* ------------------------------------------------------------------ */

static const char B64_TBL[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static int b64_val(char c)
{
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

/* Decodifica base64 a texto plano. Devuelve longitud, o -1 si es invalido. */
static int b64_decode(const char *in, char *out, int out_max)
{
    /* uint32_t es clave: con un int con signo, `acc << 6` desborda a partir
     * del 6.o caracter (UB en C) y el resultado depende del compilador. */
    uint32_t acc = 0;
    int nbits = 0, n = 0;
    for (const char *p = in; *p; p++) {
        if (*p == '=') break;
        int v = b64_val(*p);
        if (v < 0) continue; /* salta espacios/nuevas lineas */
        acc = (acc << 6) | (uint32_t)v;
        nbits += 6;
        if (nbits >= 8) {
            nbits -= 8;
            if (n >= out_max) return -1;
            out[n++] = (char)((acc >> nbits) & 0xFF);
        }
    }
    return n;
}

/* Codifica texto plano a base64. Devuelve longitud escrita. */
static int b64_encode(const char *in, int in_len, char *out, int out_max)
{
    int n = 0;
    for (int i = 0; i < in_len; i += 3) {
        uint32_t b0 = (uint8_t)in[i];
        uint32_t b1 = (i + 1 < in_len) ? (uint8_t)in[i + 1] : 0;
        uint32_t b2 = (i + 2 < in_len) ? (uint8_t)in[i + 2] : 0;
        if (n + 4 > out_max) break;
        out[n++] = B64_TBL[(b0 >> 2) & 0x3F];
        out[n++] = B64_TBL[((b0 & 0x03) << 4) | ((b1 >> 4) & 0x0F)];
        out[n++] = (i + 1 < in_len) ? B64_TBL[((b1 & 0x0F) << 2) | ((b2 >> 6) & 0x03)] : '=';
        out[n++] = (i + 2 < in_len) ? B64_TBL[b2 & 0x3F] : '=';
    }
    if (n < out_max) out[n] = '\0';
    return n;
}

/* UUIDs 128-bit estilo Nordic UART (orden little-endian) */
static const ble_uuid128_t s_service_uuid =
    BLE_UUID128_INIT(0x9E, 0xCA, 0xDC, 0x24, 0x0E, 0xE5, 0xA9, 0xE0,
                     0x93, 0xF3, 0xA3, 0xB5, 0x01, 0x00, 0x40, 0x6E);
static const ble_uuid128_t s_rx_uuid =
    BLE_UUID128_INIT(0x9E, 0xCA, 0xDC, 0x24, 0x0E, 0xE5, 0xA9, 0xE0,
                     0x93, 0xF3, 0xA3, 0xB5, 0x02, 0x00, 0x40, 0x6E);
static const ble_uuid128_t s_tx_uuid =
    BLE_UUID128_INIT(0x9E, 0xCA, 0xDC, 0x24, 0x0E, 0xE5, 0xA9, 0xE0,
                     0x93, 0xF3, 0xA3, 0xB5, 0x03, 0x00, 0x40, 0x6E);

static uint16_t s_tx_val_handle;
static uint8_t  s_tx_cache[BLE_BUF_MAX];
static uint16_t s_tx_cache_len;
static uint8_t  s_own_addr_type;

static struct {
    uint16_t conn_handle;
    bool     active;
    bool     subscribed;
} s_clients[BLE_MAX_CLIENTS];

static void ble_broadcast_nowait(const char *json)
{
    /* react-native-ble-plx espera base64 en cada notificacion */
    static char b64[BLE_BUF_MAX * 2];
    int b64_len = b64_encode(json, (int)strlen(json), b64, (int)sizeof(b64));
    if (b64_len <= 0) return;
    b64[b64_len] = '\0';

    size_t total = (size_t)b64_len;

    for (int i = 0; i < BLE_MAX_CLIENTS; i++) {
        if (!s_clients[i].active || !s_clients[i].subscribed) continue;

        /* Usa el MTU real negociado: la app pide 256, pero si la negociacion
         * falla puede quedar en 23, y un chunk fijo de 240 bytes se perderia.
         * NimBLE no fragmenta; partimos en trozos de (MTU - 3) bytes. */
        uint16_t mtu = ble_att_mtu(s_clients[i].conn_handle);
        size_t chunk_max = (mtu > 3) ? (size_t)(mtu - 3) : 20;

        size_t off = 0;
        while (off < total) {
            size_t chunk = total - off;
            if (chunk > chunk_max) chunk = chunk_max;

            struct os_mbuf *om = ble_hs_mbuf_from_flat(b64 + off, (uint16_t)chunk);
            if (om == NULL) {
                ESP_LOGE(BLE_TAG, "sin memoria para fragmento en off=%u", (unsigned)off);
                break;
            }
            int rc = ble_gatts_notify_custom(s_clients[i].conn_handle, s_tx_val_handle, om);
            if (rc != 0) {
                ESP_LOGW(BLE_TAG, "notify fallo rc=%d off=%u/%u", rc, (unsigned)off, (unsigned)total);
                /* El callee libera om en todas las rutas de error EXCEPTO el
                 * early-return por notificaciones deshabilitadas (ENOTSUP).
                 * Ahi hay que liberarlo a mano para no fugarlo. */
                if (rc == BLE_HS_ENOTSUP) {
                    os_mbuf_free_chain(om);
                }
                break;
            }
            off += chunk;
        }
    }
}

int ble_gatt_send(const char *json)
{
    /* Cache para la lectura directa de TX (truncado al buffer) */
    uint16_t len = (uint16_t)strlen(json);
    if (len >= BLE_BUF_MAX) len = BLE_BUF_MAX - 1;
    memcpy(s_tx_cache, json, len);
    s_tx_cache[len] = '\0';
    s_tx_cache_len = len;

    ble_broadcast_nowait(json);
    return 0;
}

static int gatt_chr_access(uint16_t conn_handle, uint16_t attr_handle,
                           struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    (void)attr_handle;
    (void)arg;

    if (ctxt->op == BLE_ATT_OP_WRITE_REQ || ctxt->op == BLE_ATT_OP_WRITE_CMD) {
        static char rx_buf[BLE_BUF_MAX];
        static char plain[BLE_BUF_MAX];
        if (ctxt->om != NULL) {
            uint16_t olen = OS_MBUF_PKTLEN(ctxt->om);
            if (olen >= BLE_BUF_MAX) olen = BLE_BUF_MAX - 1;
            ble_hs_mbuf_to_flat(ctxt->om, rx_buf, olen, &olen);
            rx_buf[olen] = '\0';
            /* react-native-ble-plx envia base64: el JSON va codificado */
            int plen = b64_decode(rx_buf, plain, (int)sizeof(plain) - 1);
            if (plen > 0) {
                plain[plen] = '\0';
                cmd_process_json(plain);
            } else {
                /* por si llegara texto plano (PWA Web Bluetooth) */
                cmd_process_json(rx_buf);
            }
        }
        return 0;
    }

    if (ctxt->op == BLE_ATT_OP_READ_REQ) {
        int rc = os_mbuf_append(ctxt->om, s_tx_cache, s_tx_cache_len);
        return rc == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
    }

    return BLE_ATT_ERR_UNLIKELY;
}

static const struct ble_gatt_chr_def gatt_chrs[] = {
    {
        .uuid = &s_rx_uuid.u,
        .access_cb = gatt_chr_access,
        .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP,
    },
    {
        .uuid = &s_tx_uuid.u,
        .access_cb = gatt_chr_access,
        .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_NOTIFY,
        .val_handle = &s_tx_val_handle,
    },
    {0},
};

static const struct ble_gatt_svc_def gatt_svcs[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = &s_service_uuid.u,
        .characteristics = gatt_chrs,
    },
    {0},
};

static void set_adv_data(void)
{
    struct ble_hs_adv_fields fields = {0};
    fields.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
    fields.uuids128 = &s_service_uuid;
    fields.num_uuids128 = 1;
    fields.uuids128_is_complete = 1;
    fields.name = (const uint8_t *)"FumiTec";
    fields.name_len = 7;
    fields.name_is_complete = 1;
    ble_gap_adv_set_fields(&fields);
}

static int ble_gap_event_handler(struct ble_gap_event *event, void *arg);
static void start_advertising(void);

static esp_timer_handle_t s_adv_timer;

static void adv_timer_cb(void *arg)
{
    (void)arg;
    start_advertising();
}

static void schedule_adv_restart(void)
{
    esp_timer_start_once(s_adv_timer, 30 * 1000);
}

static void start_advertising(void)
{
    struct ble_gap_adv_params adv_params = {0};
    adv_params.conn_mode = BLE_GAP_CONN_MODE_UND;
    adv_params.disc_mode = BLE_GAP_DISC_MODE_GEN;
    adv_params.itvl_min = BLE_GAP_ADV_ITVL_MS(250);
    adv_params.itvl_max = BLE_GAP_ADV_ITVL_MS(400);
    int rc = ble_gap_adv_start(s_own_addr_type, NULL, BLE_HS_FOREVER, &adv_params, ble_gap_event_handler, NULL);
    if (rc != 0) {
        schedule_adv_restart();
    }
}

static int ble_gap_event_handler(struct ble_gap_event *event, void *arg)
{
    (void)arg;

    switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
        if (event->connect.status == 0) {
            for (int i = 0; i < BLE_MAX_CLIENTS; i++) {
                if (!s_clients[i].active) {
                    s_clients[i].conn_handle = event->connect.conn_handle;
                    s_clients[i].active = true;
                    s_clients[i].subscribed = false;
                    break;
                }
            }
            ESP_LOGI(BLE_TAG, "Cliente BLE conectado");
        } else {
            ESP_LOGI(BLE_TAG, "Fallo de conexion BLE");
            start_advertising();
        }
        break;

    case BLE_GAP_EVENT_DISCONNECT:
        for (int i = 0; i < BLE_MAX_CLIENTS; i++) {
            if (s_clients[i].active && s_clients[i].conn_handle == event->disconnect.conn.conn_handle) {
                s_clients[i].active = false;
                s_clients[i].subscribed = false;
            }
        }
        ESP_LOGI(BLE_TAG, "Cliente BLE desconectado");
        start_advertising();
        break;

    case BLE_GAP_EVENT_SUBSCRIBE:
        if (event->subscribe.attr_handle == s_tx_val_handle) {
            for (int i = 0; i < BLE_MAX_CLIENTS; i++) {
                if (s_clients[i].active && s_clients[i].conn_handle == event->subscribe.conn_handle) {
                    s_clients[i].subscribed = event->subscribe.cur_notify != 0;
                    break;
                }
            }
        }
        break;

    case BLE_GAP_EVENT_ADV_COMPLETE:
        ESP_LOGW(BLE_TAG, "ADV_COMPLETE reason=%d", event->adv_complete.reason);
        schedule_adv_restart();
        break;

    default:
        break;
    }

    return 0;
}

static void on_sync(void)
{
    int rc = ble_hs_id_infer_auto(0, &s_own_addr_type);
    if (rc != 0) {
        ESP_LOGE(BLE_TAG, "ble_hs_id_infer_auto: %d", rc);
        return;
    }
    ble_svc_gap_device_name_set("FumiTec");
    ble_att_set_preferred_mtu(256);
    set_adv_data();
    start_advertising();
    ESP_LOGI(BLE_TAG, "BLE listo, anunciando FumiTec");
}

static void on_reset(int reason)
{
    (void)reason;
    ESP_LOGI(BLE_TAG, "BLE reset");
}

static void host_task(void *param)
{
    (void)param;
    nimble_port_run();
    nimble_port_freertos_deinit();
}

void ble_gatt_init(void)
{
    if (nimble_port_init() != ESP_OK) {
        ESP_LOGE(BLE_TAG, "Fallo nimble_port_init");
        return;
    }

    ble_hs_cfg.sync_cb = on_sync;
    ble_hs_cfg.reset_cb = on_reset;
    ble_hs_cfg.gatts_register_cb = NULL;

    ble_svc_gap_init();
    ble_svc_gatt_init();

    ble_gatts_count_cfg(gatt_svcs);
    ble_gatts_add_svcs(gatt_svcs);

    esp_timer_create_args_t adv_args = {
        .callback = adv_timer_cb,
        .arg = NULL,
        .name = "ble_adv_restart",
    };
    esp_timer_create(&adv_args, &s_adv_timer);

    nimble_port_freertos_init(host_task);
}