/*
 * FumiTec - Programador de horarios persistente (NVS) y reloj de referencia.
 *
 * El ESP32 no tiene reloj en tiempo real con bateria, por lo que la hora se
 * sincroniza desde la app/navegador (epoch + offset de zona). A partir de ahi
 * cada slot puede disparar la bomba los dias y horas configurados.
 */

#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <stdbool.h>

#include "esp_log.h"
#include "esp_timer.h"
#include "nvs_flash.h"

#include "cJSON.h"

#include "sched.h"

#define TAG          "Sched"
#define NVS_NS       "fumitec"
#define KEY_SLOTS    "slots"
#define KEY_EPOCH    "epoch"
#define KEY_TZ       "tz"

typedef struct {
    sched_slot_t slots[SCHED_MAX_SLOTS];
} sched_blob_t;

static sched_blob_t s_blob;

/* Reloj local virtual: epoch (seg) + tz (minutos) + base de esp_timer */
static uint32_t s_epoch = 0;
static int16_t  s_tz    = 0;
static int64_t  s_epoch_t0 = 0;   /* esp_timer_get_time() al sincronizar */
static bool     s_synced = false;
static int64_t  s_last_persist = 0;

static void slot_default(sched_slot_t *s);
static void boot_defaults(void);
static void slots_persist(void);

static void slots_persist(void)
{
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READWRITE, &h) != ESP_OK) return;
    nvs_set_blob(h, KEY_SLOTS, &s_blob, sizeof(s_blob));
    nvs_commit(h);
    nvs_close(h);
}

static void time_persist(void)
{
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READWRITE, &h) != ESP_OK) return;
    nvs_set_u32(h, KEY_EPOCH, s_epoch);
    nvs_set_i16(h, KEY_TZ, s_tz);
    nvs_commit(h);
    nvs_close(h);
}

void sched_init(void)
{
    memset(&s_blob, 0, sizeof(s_blob));
    boot_defaults();

    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READONLY, &h) == ESP_OK) {
        size_t sz = sizeof(s_blob);
        if (nvs_get_blob(h, KEY_SLOTS, &s_blob, &sz) == ESP_OK && sz == sizeof(s_blob)) {
            /* horarios del usuario cargados */
        } else {
            memset(&s_blob, 0, sizeof(s_blob));
            boot_defaults();
            slots_persist();
            ESP_LOGI(TAG, "Horarios por defecto creados (sin datos previos en NVS)");
        }
        nvs_get_u32(h, KEY_EPOCH, &s_epoch);
        nvs_get_i16(h, KEY_TZ, &s_tz);
        nvs_close(h);
    }

    s_epoch_t0 = esp_timer_get_time();
    if (s_epoch != 0) s_synced = true; /* reanuda con la hora persistida */

    ESP_LOGI(TAG, "Programador init: %d slots, reloj %s",
             SCHED_MAX_SLOTS, s_synced ? "hora persistida" : "por sincronizar");
}

void sched_set_time(uint32_t epoch, int16_t tz_offset_min)
{
    s_epoch = epoch;
    s_tz = tz_offset_min;
    s_epoch_t0 = esp_timer_get_time();
    s_synced = true;
    time_persist();
    ESP_LOGI(TAG, "Reloj sincronizado: epoch=%u tz=%d min", epoch, tz_offset_min);
}

bool sched_time_known(void)
{
    return s_synced;
}

static uint32_t local_epoch(void)
{
    if (!s_synced) return 0;
    int64_t delta = (esp_timer_get_time() - s_epoch_t0) / 1000000;
    return s_epoch + (uint32_t)delta + (uint32_t)(s_tz * 60);
}

int sched_weekday(void)
{
    if (!s_synced) return 0;
    uint32_t day = local_epoch() / 86400u;
    uint32_t dow = (day + 4u) % 7u; /* 0 = Domingo */
    if (dow == 0u) return 7;
    return (int)dow;
}

int sched_hhmm(void)
{
    if (!s_synced) return -1;
    uint32_t sod = local_epoch() % 86400u;
    return (int)(sod / 60u);
}

static void slot_default(sched_slot_t *s)
{
    s->active       = false;
    s->weekday_mask = 0x1F;        /* L a V por defecto */
    s->hour         = 8;
    s->minute       = 0;
    s->duration     = 120;
    s->channel      = 0;
    s->last_day     = 0;
}

static void boot_defaults(void)
{
    for (int i = 0; i < SCHED_MAX_SLOTS; i++) {
        slot_default(&s_blob.slots[i]);
    }
}

void sched_set_slot(int idx, const sched_slot_t *s)
{
    if (idx < 0 || idx >= SCHED_MAX_SLOTS || !s) return;
    if (s->duration > 3600) return; /* tope de 1 hora por disparo */
    if (s->hour > 23 || s->minute > 59) return;
    if (s->channel > 2) return;
    s_blob.slots[idx] = *s;
    slots_persist();
    ESP_LOGI(TAG, "Slot %d %s: dias=%02X %02d:%02d dur=%ds ch=%d",
             idx, s->active ? "activo" : "inactivo", s->weekday_mask,
             s->hour, s->minute, s->duration, s->channel + 1);
}

void sched_clear_slot(int idx)
{
    if (idx < 0 || idx >= SCHED_MAX_SLOTS) return;
    slot_default(&s_blob.slots[idx]);
    slots_persist();
    ESP_LOGI(TAG, "Slot %d borrado", idx);
}

static void add_slot_json(cJSON *arr, int idx, const sched_slot_t *s)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddNumberToObject(o, "slot", idx);
    cJSON_AddBoolToObject(o,  "enable", s->active);
    cJSON_AddNumberToObject(o, "weekdays", s->weekday_mask);
    cJSON_AddNumberToObject(o, "hour", s->hour);
    cJSON_AddNumberToObject(o, "minute", s->minute);
    cJSON_AddNumberToObject(o, "duration", s->duration);
    cJSON_AddNumberToObject(o, "channel", s->channel + 1);
    cJSON_AddItemToArray(arr, o);
}

char *sched_export_json(void)
{
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "schedules");
    cJSON *slots = cJSON_AddArrayToObject(root, "slots");
    for (int i = 0; i < SCHED_MAX_SLOTS; i++) {
        add_slot_json(slots, i, &s_blob.slots[i]);
    }
    char *out = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    return out;
}

void sched_evaluate(void (*fire)(int channel, int seconds))
{
    if (!s_synced || !fire) return;

    uint32_t local = local_epoch();
    uint32_t day = local / 86400u;
    uint32_t sod = local % 86400u;
    uint32_t dow = (day + 4u) % 7u;          /* 0 = Domingo */
    uint8_t  maskbit = (uint8_t)(1u << (dow == 0u ? 6u : dow - 1u));

    for (int i = 0; i < SCHED_MAX_SLOTS; i++) {
        const sched_slot_t *s = &s_blob.slots[i];
        if (!s->active || s->channel > 2) continue;
        if (!(s->weekday_mask & maskbit)) continue;

        uint32_t start = (uint32_t)s->hour * 3600u + (uint32_t)s->minute * 60u;
        if (sod >= start && sod < start + 61u && s->last_day != day) {
            s_blob.slots[i].last_day = day;
            ESP_LOGI(TAG, "Disparo slot %d: %02d:%02d dur=%ds ch=%s",
                     i, s->hour, s->minute, s->duration,
                     s->channel == 2 ? "ambas" : (s->channel == 1 ? "B2" : "B1"));
            if (s->channel == 2) {
                fire(0, s->duration);
                fire(1, s->duration);
            } else {
                fire(s->channel, s->duration);
            }
        }
    }

    /* Persistir la hora recuperada cada 10 minutos */
    int64_t now = esp_timer_get_time();
    if (now - s_last_persist >= 600000000LL) {
        s_last_persist = now;
        time_persist();
    }
}