#ifndef BLE_GATT_H
#define BLE_GATT_H

#ifdef __cplusplus
extern "C" {
#endif

void ble_gatt_init(void);
int  ble_gatt_send(const char *json);

#ifdef __cplusplus
}
#endif

#endif /* BLE_GATT_H */