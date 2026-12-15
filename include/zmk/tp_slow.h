/*
 * Shared runtime state for momentary trackpad slow-mode (&tp_slow <cursor%> <scroll%>).
 */

#ifndef ZMK_TP_SLOW_H_
#define ZMK_TP_SLOW_H_

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void zmk_tp_slow_press(uint32_t position, int16_t cursor_pct, int16_t scroll_pct);
void zmk_tp_slow_release(uint32_t position);
bool zmk_tp_slow_get_active(int16_t *cursor_pct, int16_t *scroll_pct);

#ifdef __cplusplus
}
#endif

#endif /* ZMK_TP_SLOW_H_ */
