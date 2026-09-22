idf_component_register(SRCS "fumitec.c" "sched.c" "ble_gatt.c"
                       INCLUDE_DIRS "."
                       REQUIRES cjson esp_wifi esp_event esp_netif esp_http_server
                                esp_timer nvs_flash esp_driver_gpio lwip driver spi_flash bt)