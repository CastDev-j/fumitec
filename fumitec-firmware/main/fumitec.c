/*
 * FumiTec - Firmware ESP-IDF v6.1
 *
 * Prototipo de fumigacion automatizada:
 *   - Punto de acceso WiFi propio (SSID FumiTec)
 *   - Servidor WebSocket en el puerto CONFIG_FUMITEC_WS_PORT
 *   - Control de 2 bombas via modulo rele optoacoplado (logica invertida)
 *   - Temporizacion por canal, paro de emergencia y telemetria (RSSI)
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"

#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_netif_ip_addr.h"
#include "esp_http_server.h"
#include "esp_timer.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_flash.h"
#include "nvs_flash.h"
#include "driver/gpio.h"

#include "cJSON.h"
#include "lwip/ip4_addr.h"

#include "sched.h"
#include "ble_gatt.h"

#include "sdkconfig.h"

#define TAG "FumiTec"

#define WS_MAX_CLIENTS   8
#define WS_FRAME_MAX     1024

#define GPIO_BOMBA_1     CONFIG_FUMITEC_GPIO_BOMBA_1
#define GPIO_BOMBA_2     CONFIG_FUMITEC_GPIO_BOMBA_2
#define GPIO_LED_STATUS  CONFIG_FUMITEC_GPIO_LED_STATUS

#ifdef CONFIG_FUMITEC_RELAY_ACTIVE_HIGH
#define RELAY_ACTIVE_HIGH 1
#else
#define RELAY_ACTIVE_HIGH 0
#endif

/* El LED de estado es un LED normal: no comparte la logica invertida del rele. */
#define LED_ON_LEVEL  1
#define LED_OFF_LEVEL 0

/* Reintentos de conexion al router: 2 s, 4 s, 8 s, 16 s y luego cada 30 s. */
#define STA_RETRY_MIN_MS 2000
#define STA_RETRY_MAX_MS 30000

/* ------------------------------------------------------------------ */
/* Estado global del sistema                                          */
/* ------------------------------------------------------------------ */

typedef struct {
    bool    on;              /* rele fisicamente activo */
    bool    timed;           /* encendido por temporizador */
    int64_t end_us;          /* instante (us) en que debe apagarse */
    int     total_s;         /* duracion programada */
} bomba_t;

static bomba_t s_bomba[2];

static bool      s_emergency = false;
static SemaphoreHandle_t s_cli_mutex = NULL;
static httpd_handle_t s_server = NULL;

/* El estado de las bombas lo tocan tres tareas distintas (httpd, NimBLE y
 * state_task). El mutex es recursivo para que las funciones pequeñas puedan
 * tomar el candado aunque su llamador ya lo tenga. */
static SemaphoreHandle_t s_state_mutex = NULL;

static esp_timer_handle_t s_led_timer = NULL;
static esp_timer_handle_t s_sta_retry_timer = NULL;
static int s_sta_retry = 0;

static void state_lock(void)
{
    if (s_state_mutex) xSemaphoreTakeRecursive(s_state_mutex, portMAX_DELAY);
}

static void state_unlock(void)
{
    if (s_state_mutex) xSemaphoreGiveRecursive(s_state_mutex);
}

static int  s_clients[WS_MAX_CLIENTS];
static int  s_clients_used = 0;

static char s_ap_ip[16]   = "0.0.0.0";
static char s_sta_ip[16]  = "0.0.0.0";
static char s_ap_ssid[32] = "FumiTec";

/* Credenciales STA persistentes en NVS (provisioning por BLE) */
static char s_sta_ssid[32] = "";
static char s_sta_pass[64] = "";
static bool s_sta_enabled  = false;

static bool s_wifi_scan_requested = false;
static bool s_wifi_scanning       = false;

static void sta_config_save(const char *ssid, const char *password);
static void sta_config_load(void);
static bool sta_is_connected(void);
static void sta_retry_schedule(void);

/* ------------------------------------------------------------------ */
/* GPIO                                                                 */
/* ------------------------------------------------------------------ */

static bool pump_off_level(void)
{
    /* Modulos rele optoacoplados de 5V comunes: activarse con LOW. */
    return RELAY_ACTIVE_HIGH ? false : true;
}

static void led_set(bool on)
{
    gpio_set_level(GPIO_LED_STATUS, on ? LED_ON_LEVEL : LED_OFF_LEVEL);
}

static void led_timer_cb(void *arg)
{
    (void)arg;
    led_set(false);
}

/* Destello corto y no bloqueante: se llama desde las tareas de httpd, BLE o
 * estado, ninguna de las cuales puede quedarse esperando el LED. */
static void led_blink(void)
{
    led_set(true);
    if (s_led_timer) {
        esp_timer_stop(s_led_timer); /* reinicia el destello si ya estaba encendido */
        esp_timer_start_once(s_led_timer, 80 * 1000);
    }
}

static void gpio_setup(void)
{
    const int pins[3] = { GPIO_BOMBA_1, GPIO_BOMBA_2, GPIO_LED_STATUS };
    for (int i = 0; i < 3; i++) {
        gpio_reset_pin(pins[i]);
        gpio_set_direction(pins[i], GPIO_MODE_OUTPUT);
        gpio_set_level(pins[i], pump_off_level());
    }
    /* El LED de estado es un LED normal (activo en alto): NO comparte la
     * logica invertida de los relevadores, asi que se apaga aparte. */
    led_set(false);

    const esp_timer_create_args_t led_args = {
        .callback = led_timer_cb,
        .name = "led_blink",
    };
    esp_timer_create(&led_args, &s_led_timer);

    ESP_LOGI(TAG, "GPIO listos: B1=%d B2=%d LED=%d", GPIO_BOMBA_1, GPIO_BOMBA_2, GPIO_LED_STATUS);
}

static void pump_set(int ch, bool on)
{
    if (ch < 0 || ch > 1) return;
    state_lock();
    s_bomba[ch].on = on;
    int lvl = RELAY_ACTIVE_HIGH ? (on ? 1 : 0) : (on ? 0 : 1);
    gpio_set_level(ch == 0 ? GPIO_BOMBA_1 : GPIO_BOMBA_2, lvl);
    state_unlock();
}

/* ------------------------------------------------------------------ */
/* Clientes WebSocket                                                 */
/* ------------------------------------------------------------------ */

static void ws_add_client(int fd)
{
    xSemaphoreTake(s_cli_mutex, portMAX_DELAY);
    for (int i = 0; i < WS_MAX_CLIENTS; i++) {
        if (!s_clients[i]) {
            s_clients[i] = fd;
            s_clients_used++;
            ESP_LOGI(TAG, "Cliente WS conectado (fd=%d, total=%d)", fd, s_clients_used);
            break;
        }
    }
    xSemaphoreGive(s_cli_mutex);
}

static void ws_remove_client(int fd)
{
    xSemaphoreTake(s_cli_mutex, portMAX_DELAY);
    for (int i = 0; i < WS_MAX_CLIENTS; i++) {
        if (s_clients[i] == fd) {
            s_clients[i] = 0;
            if (s_clients_used > 0) s_clients_used--;
            ESP_LOGI(TAG, "Cliente WS desconectado (fd=%d, total=%d)", fd, s_clients_used);
            break;
        }
    }
    xSemaphoreGive(s_cli_mutex);
}

static void ws_broadcast(const char *json)
{
    httpd_ws_frame_t frame = {
        .final = true,
        .fragmented = false,
        .type = HTTPD_WS_TYPE_TEXT,
        .payload = (uint8_t *)json,
        .len = strlen(json),
    };

    /* Copia rapida de los fd y suelta el mutex: enviar (y, sobre todo, el
     * broadcast por BLE) puede tardar, y no hay que bloquear a los demas. */
    int fds[WS_MAX_CLIENTS];
    int n = 0;
    xSemaphoreTake(s_cli_mutex, portMAX_DELAY);
    for (int i = 0; i < WS_MAX_CLIENTS; i++) {
        if (s_clients[i]) fds[n++] = s_clients[i];
    }
    xSemaphoreGive(s_cli_mutex);

    for (int i = 0; i < n; i++) {
        esp_err_t err = httpd_ws_send_data_async(s_server, fds[i], &frame, NULL, NULL);
        if (err != ESP_OK) {
            ESP_LOGW(TAG, "Falla al enviar a fd=%d (%s)", fds[i], esp_err_to_name(err));
        }
    }

    /* Replicar el mismo JSON por BLE a los clientes suscritos */
    ble_gatt_send(json);
}

/* ------------------------------------------------------------------ */
/* Telemetria                                                         */
/* ------------------------------------------------------------------ */

static void get_rssi(int *rssi_out, int *stations)
{
    int rssi = -100;
    int st = 0;

    if (s_sta_enabled) {
        wifi_ap_record_t ap_info;
        if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
            rssi = ap_info.rssi;
        }
    }

    wifi_sta_list_t sta_list;
    memset(&sta_list, 0, sizeof(sta_list));
    if (esp_wifi_ap_get_sta_list(&sta_list) == ESP_OK) {
        st = sta_list.num;
        for (int i = 0; i < sta_list.num; i++) {
            if (sta_list.sta[i].rssi > rssi) rssi = sta_list.sta[i].rssi;
        }
    }

    if (st == 0 && rssi == -100) rssi = -127; /* sin clientes conectados */
    *rssi_out = rssi;
    *stations = st;
}

static const char *wifi_mode_str(void)
{
    wifi_mode_t mode;
    if (esp_wifi_get_mode(&mode) == ESP_OK) {
        if (mode == WIFI_MODE_AP)  return "AP";
        if (mode == WIFI_MODE_STA) return "STA";
        if (mode == WIFI_MODE_APSTA) return "AP+STA";
    }
    return "?";
}

static char *build_state_json(void)
{
    int rssi, stations;
    get_rssi(&rssi, &stations);

    int64_t now = esp_timer_get_time();

    /* Foto consistente del estado: se lee bajo el mutex y se serializa fuera. */
    state_lock();
    bool ch1_on = s_bomba[0].on;
    bool ch2_on = s_bomba[1].on;
    bool timed1 = s_bomba[0].timed;
    bool timed2 = s_bomba[1].timed;
    bool emergency = s_emergency;
    int t1_total = s_bomba[0].total_s;
    int t2_total = s_bomba[1].total_s;
    int t1_rem = 0, t2_rem = 0;
    if (timed1) { t1_rem = (int)((s_bomba[0].end_us - now) / 1000000); if (t1_rem < 0) t1_rem = 0; }
    if (timed2) { t2_rem = (int)((s_bomba[1].end_us - now) / 1000000); if (t2_rem < 0) t2_rem = 0; }
    state_unlock();

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "state");
    cJSON_AddBoolToObject(root,  "ch1", ch1_on);
    cJSON_AddBoolToObject(root,  "ch2", ch2_on);
    cJSON_AddNumberToObject(root, "timer1_rem", t1_rem);
    cJSON_AddNumberToObject(root, "timer2_rem", t2_rem);
    cJSON_AddNumberToObject(root, "timer1_total", t1_total);
    cJSON_AddNumberToObject(root, "timer2_total", t2_total);
    cJSON_AddBoolToObject(root, "timed1", timed1);
    cJSON_AddBoolToObject(root, "timed2", timed2);
    cJSON_AddBoolToObject(root, "emergency", emergency);
    cJSON_AddStringToObject(root, "mode", wifi_mode_str());
    cJSON_AddStringToObject(root, "ssid", s_ap_ssid);
    cJSON_AddStringToObject(root, "ap_ip", s_ap_ip);
    cJSON_AddStringToObject(root, "sta_ip", s_sta_ip);
    cJSON_AddNumberToObject(root, "rssi", rssi);
    cJSON_AddNumberToObject(root, "station_count", stations);
    cJSON_AddNumberToObject(root, "uptime_s", esp_timer_get_time() / 1000000);
    cJSON_AddNumberToObject(root, "heap", esp_get_free_heap_size());
    cJSON_AddBoolToObject(root, "synced", sched_time_known());
    cJSON_AddNumberToObject(root, "weekday", sched_weekday());
    /* OJO: `hhmm` son minutos desde medianoche (0..1439), NO digitos HHMM. */
    cJSON_AddNumberToObject(root, "hhmm", sched_hhmm());

    wifi_ap_record_t sta_ap;
    bool sta_up = s_sta_enabled && esp_wifi_sta_get_ap_info(&sta_ap) == ESP_OK;
    cJSON_AddStringToObject(root, "sta_ssid", s_sta_enabled ? s_sta_ssid : "");
    cJSON_AddBoolToObject(root, "sta_connected", sta_up);

    char *out = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    return out; /* liberar con free() */
}

/* ------------------------------------------------------------------ */
/* Comandos                                                           */
/* ------------------------------------------------------------------ */

static void start_timer(int ch, int seconds)
{
    if (ch < 0 || ch > 1 || seconds <= 0) return;
    state_lock();
    s_bomba[ch].end_us = esp_timer_get_time() + (int64_t)seconds * 1000000LL;
    s_bomba[ch].total_s = seconds;
    s_bomba[ch].timed = true;
    pump_set(ch, true);
    state_unlock();
    ESP_LOGI(TAG, "Bomba %d temporizada %d s", ch + 1, seconds);
}

static void stop_channel(int ch)
{
    if (ch < 0 || ch > 1) return;
    state_lock();
    s_bomba[ch].timed = false;
    s_bomba[ch].end_us = 0;
    s_bomba[ch].total_s = 0;
    pump_set(ch, false);
    state_unlock();
    ESP_LOGI(TAG, "Bomba %d apagada", ch + 1);
}

static void emergency_stop(void)
{
    state_lock();
    s_emergency = true;
    for (int ch = 0; ch < 2; ch++) stop_channel(ch);
    state_unlock();
    ESP_LOGW(TAG, "PARO DE EMERGENCIA activado");
}

static void handle_command(const cJSON *root)
{
    const cJSON *t = cJSON_GetObjectItem(root, "type");
    if (!cJSON_IsString(t)) return;
    const char *type = t->valuestring;

    if (strcmp(type, "ping") == 0) {
        return; /* el broadcast de estado ya responde */
    }

    if (strcmp(type, "stop") == 0) {
        emergency_stop();
        return;
    }

    if (strcmp(type, "command") == 0) {
        const cJSON *c = cJSON_GetObjectItem(root, "channel");
        const cJSON *a = cJSON_GetObjectItem(root, "action");
        if (!cJSON_IsNumber(c)) return;
        int ch = (int)c->valueint - 1;
        if (ch != 0 && ch != 1) return;

        state_lock();
        s_emergency = false;
        state_unlock();

        if (cJSON_IsString(a) && strcmp(a->valuestring, "on") == 0) {
            stop_channel(ch);
            pump_set(ch, true); /* encendido manual */
            ESP_LOGI(TAG, "Bomba %d ENCENDIDA manual", ch + 1);
        } else if (cJSON_IsString(a) && strcmp(a->valuestring, "off") == 0) {
            stop_channel(ch);
        }
        return;
    }

    if (strcmp(type, "timer") == 0) {
        const cJSON *c = cJSON_GetObjectItem(root, "channel");
        const cJSON *d = cJSON_GetObjectItem(root, "duration");
        if (!cJSON_IsNumber(c) || !cJSON_IsNumber(d)) return;
        int ch = (int)c->valueint - 1;
        if (ch != 0 && ch != 1) return;

        state_lock();
        s_emergency = false;
        state_unlock();
        start_timer(ch, (int)d->valueint);
        return;
    }

    if (strcmp(type, "sync") == 0) {
        const cJSON *e = cJSON_GetObjectItem(root, "epoch");
        const cJSON *tz = cJSON_GetObjectItem(root, "tz_offset");
        if (!cJSON_IsNumber(e)) return;
        int16_t tzoff = cJSON_IsNumber(tz) ? (int16_t)tz->valueint : 0;
        sched_set_time((uint32_t)e->valueint, tzoff);
        return;
    }

    if (strcmp(type, "schedule-list") == 0) {
        char *sched_json = sched_export_json();
        if (sched_json) {
            ws_broadcast(sched_json);
            free(sched_json);
        }
        return;
    }

    if (strcmp(type, "schedule-set") == 0 || strcmp(type, "schedule-del") == 0) {
        const cJSON *si = cJSON_GetObjectItem(root, "slot");
        if (!cJSON_IsNumber(si)) return;
        int idx = (int)si->valueint;

        if (strcmp(type, "schedule-del") == 0) {
            sched_clear_slot(idx);
        } else {
            sched_slot_t s = {0};
            const cJSON *en = cJSON_GetObjectItem(root, "enable");
            const cJSON *wd = cJSON_GetObjectItem(root, "weekdays");
            const cJSON *hr = cJSON_GetObjectItem(root, "hour");
            const cJSON *mn = cJSON_GetObjectItem(root, "minute");
            const cJSON *du = cJSON_GetObjectItem(root, "duration");
            const cJSON *ch = cJSON_GetObjectItem(root, "channel");
            if (!cJSON_IsNumber(wd) || !cJSON_IsNumber(hr) || !cJSON_IsNumber(mn) || !cJSON_IsNumber(du)) return;
            s.active       = cJSON_IsBool(en) ? cJSON_IsTrue(en) : true;
            s.weekday_mask = (uint8_t)(int)wd->valueint;
            s.hour         = (uint8_t)(int)hr->valueint;
            s.minute       = (uint8_t)(int)mn->valueint;
            s.duration     = (uint16_t)(int)du->valueint;
            s.channel      = cJSON_IsNumber(ch) ? (uint8_t)((int)ch->valueint - 1) : 0;
            sched_set_slot(idx, &s);
        }

        char *sched_json = sched_export_json();
        if (sched_json) {
            ws_broadcast(sched_json);
            free(sched_json);
        }
        return;
    }

    if (strcmp(type, "wifi-scan") == 0) {
        s_wifi_scan_requested = true;
        return;
    }

    if (strcmp(type, "wifi-set") == 0) {
        const cJSON *sw = cJSON_GetObjectItem(root, "ssid");
        if (!cJSON_IsString(sw) || strlen(sw->valuestring) == 0) return;
        const cJSON *pw = cJSON_GetObjectItem(root, "password");
        const char *pass = cJSON_IsString(pw) ? pw->valuestring : "";

        sta_config_save(sw->valuestring, pass);
        strncpy(s_sta_ssid, sw->valuestring, sizeof(s_sta_ssid) - 1);
        snprintf(s_sta_pass, sizeof(s_sta_pass), "%s", pass);
        s_sta_enabled = true;

        /* Corta cualquier reintento pendiente para no pisar este intento. */
        s_sta_retry = 0;
        if (s_sta_retry_timer) esp_timer_stop(s_sta_retry_timer);

        wifi_mode_t mode;
        if (esp_wifi_get_mode(&mode) == ESP_OK && mode == WIFI_MODE_AP) {
            ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_APSTA));
        }

        wifi_config_t cfg = {0};
        strncpy((char *)cfg.sta.ssid, s_sta_ssid, sizeof(cfg.sta.ssid) - 1);
        strncpy((char *)cfg.sta.password, s_sta_pass, sizeof(cfg.sta.password) - 1);
        cfg.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;
        cfg.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
        cfg.sta.bssid_set = false;
        cfg.sta.channel = 0;
        cfg.sta.sort_method = WIFI_CONNECT_AP_BY_SECURITY;
        ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &cfg));

        /* Si ya estaba asociado a otra red hay que soltarla antes. El evento de
         * desconexion reprogramara un reintento, pero este connect inmediato
         * suele ganar la carrera y sta_retry_cb no hace nada si ya conecto. */
        if (sta_is_connected()) {
            esp_wifi_disconnect();
        }
        esp_err_t rc = esp_wifi_connect();
        if (rc != ESP_OK) {
            ESP_LOGW(TAG, "wifi_connect: %s (se reintentara)", esp_err_to_name(rc));
            sta_retry_schedule();
        }

        ESP_LOGI(TAG, "WiFi STA configurado por BLE: '%s'", s_sta_ssid);
        return;
    }
}

/* Puente de comandos para otras vias de entrada (BLE, etc.) */
void cmd_process_json(const char *json)
{
    cJSON *root = cJSON_Parse(json);
    if (root != NULL) {
        handle_command(root);
        cJSON_Delete(root);
        led_blink();
    }
}

/* ------------------------------------------------------------------ */
/* Handler WebSocket                                                  */
/* ------------------------------------------------------------------ */

static esp_err_t ws_handler(httpd_req_t *req)
{
    if (req->method == HTTP_GET) {
        int fd = httpd_req_to_sockfd(req);
        if (fd >= 0) ws_add_client(fd);
        return ESP_OK; /* handshake completado */
    }

    httpd_ws_frame_t ws_pkt = {0};
    uint8_t *buf = calloc(1, WS_FRAME_MAX);
    if (!buf) return ESP_ERR_NO_MEM;

    ws_pkt.payload = buf;
    ws_pkt.type = HTTPD_WS_TYPE_BINARY;
    ws_pkt.len = WS_FRAME_MAX;

    esp_err_t ret = httpd_ws_recv_frame(req, &ws_pkt, WS_FRAME_MAX);
    if (ret != ESP_OK) {
        ESP_LOGI(TAG, "recv error %s; cerrando", esp_err_to_name(ret));
        ws_remove_client(httpd_req_to_sockfd(req));
        free(buf);
        return ret;
    }
    if (ws_pkt.len == 0) {
        free(buf);
        return ESP_OK;
    }

    /* Recibir posibles tramas fragmentadas */
    while (ws_pkt.fragmented) {
        httpd_ws_frame_t extra = {0};
        extra.type = HTTPD_WS_TYPE_CONTINUE;
        extra.payload = (uint8_t *)calloc(1, WS_FRAME_MAX);
        if (!extra.payload) { free(buf); return ESP_ERR_NO_MEM; }
        extra.len = WS_FRAME_MAX;
        ret = httpd_ws_recv_frame(req, &extra, WS_FRAME_MAX);
        if (ret != ESP_OK) {
            free(extra.payload); free(buf);
            return ret;
        }
        if ((extra.len) && ((extra.len) + ws_pkt.len) > WS_FRAME_MAX) {
            /* comando demasiado grande, ignorar */
            free(buf);
            free(extra.payload);
            return ESP_ERR_INVALID_ARG;
        }
        if ((extra.len) > 0) {
            memcpy(buf + ws_pkt.len, extra.payload, extra.len);
            ws_pkt.len += extra.len;
        }
        free(extra.payload);
    }

    if (ws_pkt.type == HTTPD_WS_TYPE_TEXT) {
        buf[ws_pkt.len < WS_FRAME_MAX ? ws_pkt.len : WS_FRAME_MAX - 1] = '\0';
        ESP_LOGD(TAG, "WS RX: %.*s", (int)ws_pkt.len, buf);

        cJSON *root = cJSON_Parse((const char *)buf);
        if (root) {
            handle_command(root);
            cJSON_Delete(root);

            char *state = build_state_json();
            if (state) {
                ws_broadcast(state);
                free(state);
            }
        } else {
            ESP_LOGW(TAG, "JSON invalido");
        }
        led_blink();
    } else if (ws_pkt.type == HTTPD_WS_TYPE_PING) {
        httpd_ws_frame_t pong = {
            .final = true,
            .fragmented = false,
            .type = HTTPD_WS_TYPE_PONG,
        };
        httpd_ws_send_frame(req, &pong);
    } else if (ws_pkt.type == HTTPD_WS_TYPE_CLOSE) {
        ESP_LOGI(TAG, "Cliente cerro conexion");
        ws_remove_client(httpd_req_to_sockfd(req));
    }

    free(buf);
    return ESP_OK;
}

static void start_ws_server(void)
{
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.server_port = CONFIG_FUMITEC_WS_PORT;
    config.stack_size = 16384;
    config.max_uri_handlers = 8;
    config.lru_purge_enable = true;

    if (httpd_start(&s_server, &config) != ESP_OK) {
        ESP_LOGE(TAG, "Error iniciando servidor HTTP/WS");
        return;
    }

    httpd_uri_t ws = {
        .uri = "/ws",
        .method = HTTP_GET,
        .handler = ws_handler,
        .is_websocket = true,
        .handle_ws_control_frames = true,
        .user_ctx = NULL,
    };
    httpd_register_uri_handler(s_server, &ws);
    ESP_LOGI(TAG, "Servidor WebSocket en ws://%s:%d/ws", s_ap_ip, CONFIG_FUMITEC_WS_PORT);
}

/* ------------------------------------------------------------------ */
/* Tarea de estado y temporizadores                                   */
/* ------------------------------------------------------------------ */

static void state_task(void *arg)
{
    int64_t last_broadcast = 0;
    int64_t last_sched_check = 0;

    while (1) {
        int64_t now = esp_timer_get_time();

        /* apagar bombas cuyos temporizadores vencieron */
        state_lock();
        for (int ch = 0; ch < 2; ch++) {
            if (s_bomba[ch].timed && now >= s_bomba[ch].end_us) {
                ESP_LOGI(TAG, "Bomba %d: tiempo cumplido, apagando", ch + 1);
                s_bomba[ch].timed = false;
                s_bomba[ch].total_s = 0;
                pump_set(ch, false);
            }
        }
        state_unlock();

        /* programador: evaluar una vez por segundo */
        if (now - last_sched_check >= 1000000) {
            last_sched_check = now;
            state_lock();
            bool emergency = s_emergency;
            state_unlock();
            if (!emergency) {
                sched_evaluate(start_timer);
            }
        }

        /* escaneo wifi solicitado por la app (por BLE/WS) */
        if (s_wifi_scan_requested && !s_wifi_scanning) {
            s_wifi_scan_requested = false;
            wifi_scan_config_t cfg = {0};
            cfg.scan_type = WIFI_SCAN_TYPE_ACTIVE;
            cfg.show_hidden = false;
            cfg.scan_time.active.min = 120;
            cfg.scan_time.active.max = 400;
            esp_err_t rc = esp_wifi_scan_start(&cfg, false);
            if (rc == ESP_OK) {
                s_wifi_scanning = true;
                ESP_LOGI(TAG, "Escaneo WiFi iniciado");
            } else if (rc == ESP_ERR_WIFI_STATE) {
                s_wifi_scan_requested = true; /* reintentar cuando haya radio libre */
            } else {
                ESP_LOGW(TAG, "scan_start: %s", esp_err_to_name(rc));
            }
        }

        if (now - last_broadcast >= 500000) { /* cada 500 ms */
            last_broadcast = now;
            char *state = build_state_json();
            if (state) {
                ws_broadcast(state);
                free(state);
            }
        }

        vTaskDelay(pdMS_TO_TICKS(100));
    }
}

/* ------------------------------------------------------------------ */
/* WiFi                                                                */
/* ------------------------------------------------------------------ */

#define WIFI_SCAN_MAX 32

/* Publica la lista de redes detectadas en el mismo formato JSON que el resto */
static void wifi_scan_publish(void)
{
    uint16_t num = 0;
    if (esp_wifi_scan_get_ap_num(&num) != ESP_OK) return;
    if (num > WIFI_SCAN_MAX) num = WIFI_SCAN_MAX;

    wifi_ap_record_t *recs = calloc(num, sizeof(wifi_ap_record_t));
    if (!recs) return;
    uint16_t got = num;
    if (esp_wifi_scan_get_ap_records(&got, recs) != ESP_OK) {
        free(recs);
        return;
    }
    num = got;

    /* Arrays static: se publican desde la tarea de eventos, de una en una
     * (s_wifi_scanning evita solapes), asi que no hay reentrada. static evita
     * mas de 1 KB en la pila del manejador de eventos (2304 B por defecto). */
    static char best_ssid[WIFI_SCAN_MAX][33];
    static int  best_rssi[WIFI_SCAN_MAX];
    static bool best_sec[WIFI_SCAN_MAX];
    int n = 0;

    for (uint16_t i = 0; i < num; i++) {
        const char *ssid = (const char *)recs[i].ssid;
        if (ssid[0] == '\0') continue;

        int j = 0;
        for (; j < n; j++) {
            if (strcmp(best_ssid[j], ssid) == 0) break;
        }
        if (j == n) {
            if (n >= WIFI_SCAN_MAX) continue;
            strncpy(best_ssid[n], ssid, 32);
            best_ssid[n][32] = '\0';
            best_rssi[n] = recs[i].rssi;
            best_sec[n] = recs[i].authmode != WIFI_AUTH_OPEN;
            n++;
        } else if (recs[i].rssi > best_rssi[j]) {
            best_rssi[j] = recs[i].rssi;
            best_sec[j] = recs[i].authmode != WIFI_AUTH_OPEN;
        }
    }

    cJSON *root = cJSON_CreateObject();
    cJSON *nets = cJSON_AddArrayToObject(root, "nets");
    for (int j = 0; j < n; j++) {
        cJSON *o = cJSON_CreateObject();
        cJSON_AddStringToObject(o, "ssid", best_ssid[j]);
        cJSON_AddNumberToObject(o, "rssi", best_rssi[j]);
        cJSON_AddBoolToObject(o, "secured", best_sec[j]);
        cJSON_AddItemToArray(nets, o);
    }
    cJSON_AddStringToObject(root, "type", "wifis");
    char *out = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    free(recs);

    if (out) {
        ws_broadcast(out);
        ESP_LOGI(TAG, "Escaneo WiFi: %d redes detectadas", n);
        free(out);
    }
}

/* ¿El modo STA esta asociado a un router ahora mismo? */
static bool sta_is_connected(void)
{
    wifi_ap_record_t ap;
    return s_sta_enabled && esp_wifi_sta_get_ap_info(&ap) == ESP_OK;
}

static void sta_retry_cb(void *arg)
{
    (void)arg;
    if (!s_sta_enabled) return;
    if (sta_is_connected()) {
        s_sta_retry = 0;
        return;
    }
    esp_err_t rc = esp_wifi_connect();
    if (rc != ESP_OK) {
        ESP_LOGW(TAG, "reintento STA: %s", esp_err_to_name(rc));
    }
}

/* 2 s, 4 s, 8 s, 16 s y a partir de ahi cada 30 s. */
static void sta_retry_schedule(void)
{
    if (!s_sta_retry_timer || !s_sta_enabled) return;
    int delay_ms = STA_RETRY_MIN_MS << (s_sta_retry < 4 ? s_sta_retry : 4);
    if (delay_ms > STA_RETRY_MAX_MS) delay_ms = STA_RETRY_MAX_MS;
    s_sta_retry++;
    esp_timer_stop(s_sta_retry_timer);
    esp_timer_start_once(s_sta_retry_timer, (uint64_t)delay_ms * 1000);
    ESP_LOGI(TAG, "Reintento de WiFi en %d s", delay_ms / 1000);
}

static void wifi_event_handler(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;

    if (base == WIFI_EVENT && id == WIFI_EVENT_SCAN_DONE) {
        s_wifi_scanning = false;
        wifi_scan_publish();
        return;
    }

    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        wifi_event_sta_disconnected_t *e = (wifi_event_sta_disconnected_t *)data;
        strncpy(s_sta_ip, "0.0.0.0", sizeof(s_sta_ip) - 1);
        ESP_LOGW(TAG, "STA desconectado (razon %d), se reintentara", e->reason);
        sta_retry_schedule();
        return;
    }

    if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *e = (ip_event_got_ip_t *)data;
        strncpy(s_sta_ip, esp_ip4addr_ntoa(&e->ip_info.ip, s_sta_ip, sizeof(s_sta_ip)), 15);
        s_sta_retry = 0;
        if (s_sta_retry_timer) esp_timer_stop(s_sta_retry_timer);
        ESP_LOGI(TAG, "AP+STA OK: IP STA = %s", s_sta_ip);
    }
}

static void sta_config_save(const char *ssid, const char *password)
{
    nvs_handle_t h;
    if (nvs_open("fumitec", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_str(h, "sta_ssid", ssid);
        nvs_set_str(h, "sta_pass", password ? password : "");
        nvs_commit(h);
        nvs_close(h);
        ESP_LOGI(TAG, "STA guardado en NVS: '%s'", ssid);
    }
}

static void sta_config_load(void)
{
    nvs_handle_t h;
    s_sta_ssid[0] = '\0';
    s_sta_pass[0] = '\0';
    if (nvs_open("fumitec", NVS_READONLY, &h) == ESP_OK) {
        size_t len = sizeof(s_sta_ssid);
        if (nvs_get_str(h, "sta_ssid", s_sta_ssid, &len) != ESP_OK || s_sta_ssid[0] == '\0') {
            s_sta_ssid[0] = '\0';
        }
        len = sizeof(s_sta_pass);
        if (nvs_get_str(h, "sta_pass", s_sta_pass, &len) != ESP_OK) {
            s_sta_pass[0] = '\0';
        }
        nvs_close(h);
    }
    s_sta_enabled = s_sta_ssid[0] != '\0';
}

static void wifi_setup(void)
{
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());

    esp_netif_t *ap_netif = esp_netif_create_default_wifi_ap();
    esp_netif_create_default_wifi_sta();

    sta_config_load();

    wifi_init_config_t wifi_cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&wifi_cfg));

    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, wifi_event_handler, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event_handler, NULL));

    const esp_timer_create_args_t sta_args = {
        .callback = sta_retry_cb,
        .name = "sta_retry",
    };
    ESP_ERROR_CHECK(esp_timer_create(&sta_args, &s_sta_retry_timer));

    /* ATENCION: wifi_config_t es una union. AP y STA comparten la MISMA
     * memoria, asi que una unica variable que se rellena dos veces termina
     * enviando el config STA como si fuera el del AP. Se usan dos. */
    wifi_config_t ap_cfg = {0};
    wifi_config_t sta_cfg = {0};

    bool open = strlen(CONFIG_FUMITEC_AP_PASSWORD) < 8;
    strncpy((char *)ap_cfg.ap.ssid, CONFIG_FUMITEC_AP_SSID, sizeof(ap_cfg.ap.ssid) - 1);
    if (!open) strncpy((char *)ap_cfg.ap.password, CONFIG_FUMITEC_AP_PASSWORD, sizeof(ap_cfg.ap.password) - 1);
    ap_cfg.ap.ssid_len = strlen(CONFIG_FUMITEC_AP_SSID);
    ap_cfg.ap.channel = CONFIG_FUMITEC_AP_CHANNEL;
    ap_cfg.ap.authmode = open ? WIFI_AUTH_OPEN : WIFI_AUTH_WPA2_PSK;
    ap_cfg.ap.max_connection = CONFIG_FUMITEC_AP_MAX_CONN;

    if (s_sta_enabled) {
        strncpy((char *)sta_cfg.sta.ssid, s_sta_ssid, sizeof(sta_cfg.sta.ssid) - 1);
        strncpy((char *)sta_cfg.sta.password, s_sta_pass, sizeof(sta_cfg.sta.password) - 1);
        sta_cfg.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;
        sta_cfg.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
        sta_cfg.sta.bssid_set = false;
        sta_cfg.sta.channel = 0;
        sta_cfg.sta.sort_method = WIFI_CONNECT_AP_BY_SECURITY;
    }

    ESP_ERROR_CHECK(esp_wifi_set_mode(s_sta_enabled ? WIFI_MODE_APSTA : WIFI_MODE_AP));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &ap_cfg));
    if (s_sta_enabled) {
        ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &sta_cfg));
    }
    ESP_ERROR_CHECK(esp_wifi_start());

    /* Las credenciales STA guardadas en NVS no se aplican solas: hay que
     * llamar a esp_wifi_connect(). Antes esto no se hacia y tras un reinicio
     * la ESP32 nunca volvia a asociarse al router. */
    if (s_sta_enabled) {
        esp_err_t rc = esp_wifi_connect();
        if (rc != ESP_OK) {
            ESP_LOGW(TAG, "wifi_connect inicial: %s (se reintentara)", esp_err_to_name(rc));
            sta_retry_schedule();
        }
    }

    /* Obtener IP del AP */
    esp_netif_ip_info_t ip_info;
    if (esp_netif_get_ip_info(ap_netif, &ip_info) == ESP_OK) {
        strncpy(s_ap_ip, esp_ip4addr_ntoa(&ip_info.ip, s_ap_ip, sizeof(s_ap_ip)), 15);
    }
    strncpy(s_ap_ssid, CONFIG_FUMITEC_AP_SSID, 31);

    ESP_LOGI(TAG, "WiFi lista: AP '%s' en %s (modo %s)", s_ap_ssid, s_ap_ip, wifi_mode_str());
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

void app_main(void)
{
    ESP_LOGI(TAG, "FumiTec v1.0 - Prototipo de fumigacion automatizada");
    ESP_LOGI(TAG, "Integrantes: Angel G., Sugey G., Andres C., Lazaro R., Owen H.");

    /* NVS (necesario para WiFi) */
    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        ret = nvs_flash_init();
    }
    ESP_ERROR_CHECK(ret);

    s_state_mutex = xSemaphoreCreateRecursiveMutex();
    if (!s_state_mutex) {
        ESP_LOGE(TAG, "No se pudo crear mutex de estado");
        return;
    }

    s_cli_mutex = xSemaphoreCreateMutex();
    if (!s_cli_mutex) {
        ESP_LOGE(TAG, "No se pudo crear mutex de clientes");
        return;
    }

    gpio_setup();

    sched_init();

    wifi_setup();
    start_ws_server();
    ble_gatt_init();

    xTaskCreatePinnedToCore(state_task, "state", 8192, NULL, 5, NULL, 1);
    ESP_LOGI(TAG, "Sistema iniciado. Conectate a la red '%s' y abre ws://%s:%d/ws",
             s_ap_ssid, s_ap_ip, CONFIG_FUMITEC_WS_PORT);
}