#ifndef FUMITEC_SCHED_H
#define FUMITEC_SCHED_H

#include <stdint.h>
#include <stdbool.h>

#define SCHED_MAX_SLOTS 16

/* weekday_mask: bit0 = Lunes, ... bit6 = Domingo */
typedef struct {
    uint8_t  active;
    uint8_t  weekday_mask;
    uint8_t  hour;
    uint8_t  minute;
    uint16_t duration;   /* segundos de rociado */
    uint8_t  channel;    /* 0 = bomba 1, 1 = bomba 2, 2 = ambas */
    uint32_t last_day;   /* dia local del ultimo disparo (interno) */
} sched_slot_t;

void sched_init(void);

void   sched_set_time(uint32_t epoch, int16_t tz_offset_min);
bool   sched_time_known(void);
int    sched_weekday(void); /* 1 = Lunes .. 7 = Domingo, 0 si desconocida */
int    sched_hhmm(void);    /* minutos 0..1439, -1 si desconocida */

void sched_set_slot(int idx, const sched_slot_t *s);
void sched_clear_slot(int idx);
char *sched_export_json(void);            /* {"type":"schedules","slots":[...]} */

/* Evalua y dispara via callback. El callback se llama solo cuando un slot
 * coincide con el dia/hora locales. */
void sched_evaluate(void (*fire)(int channel, int seconds));

#endif