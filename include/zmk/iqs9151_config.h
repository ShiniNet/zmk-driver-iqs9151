/*
 * Runtime configuration API for Azoteq IQS9151 trackpad driver.
 */

#ifndef ZMK_IQS9151_CONFIG_H_
#define ZMK_IQS9151_CONFIG_H_

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

struct iqs9151_runtime_config {
    /* Pointer & scroll scaling / orientation */
    int16_t cursor_speed_pct; /* 10..300 (100 = 1.0x) */
    int16_t scroll_speed_pct; /* 10..300 (100 = 1.0x) */
    int16_t rotation_deg;     /* -180..180 degrees */
    bool cursor_invert_x;
    bool cursor_invert_y;
    bool scroll_invert_x;
    bool scroll_invert_y;

    /* 1F cursor acceleration (speed-adaptive gain curve) */
    bool cursor_accel_enable;
    int16_t cursor_accel_min_pct;    /* 10..100 (low-speed precision gain) */
    int16_t cursor_accel_max_pct;    /* 100..300 (high-speed boost gain) */
    uint16_t cursor_accel_min_speed; /* 1..500 (counts per 10ms) */
    uint16_t cursor_accel_max_speed; /* 2..1000 (counts per 10ms) */

    /* Cursor inertia (1F) */
    bool cursor_inertia_enable;
    uint16_t cursor_inertia_decay;
    uint16_t cursor_inertia_recent_window_ms;
    uint16_t cursor_inertia_stale_gap_ms;
    uint8_t cursor_inertia_min_samples;
    int16_t cursor_inertia_min_avg_speed;

    /* Scroll inertia (2F) */
    bool scroll_inertia_enable;
    uint16_t scroll_inertia_decay;
    uint16_t scroll_inertia_recent_window_ms;
    uint16_t scroll_inertia_stale_gap_ms;
    uint8_t scroll_inertia_min_samples;
    int16_t scroll_inertia_min_avg_speed;

    /* 1-finger gestures */
    bool tap_1f_enable;
    uint16_t tap_1f_max_ms;
    int32_t tap_1f_move;
    uint16_t touch_1f_strength_min; /* 0 = disabled, release hysteresis = 75% */
    uint8_t liftoff_1f_drop_pct;    /* 0 = disabled, 1..50% per-frame drop */
    bool tap_drag_1f_enable;
    uint16_t tap_drag_1f_gap_ms;
    bool tap_drag_1f_lock_enable;
    uint16_t tap_drag_1f_lock_ms;
    uint16_t tap_drag_1f_lock_timeout_ms;

    /* 2-finger gestures */
    bool tap_2f_enable;
    uint16_t tap_2f_max_ms;
    int32_t tap_2f_move;
    bool tap_drag_2f_enable;
    uint16_t tap_drag_2f_gap_ms;
    bool tap_drag_2f_lock_enable;
    uint16_t tap_drag_2f_lock_ms;
    uint16_t tap_drag_2f_lock_timeout_ms;
    bool scroll_v_enable;
    bool scroll_h_enable;
    int32_t scroll_start_move;
    bool scroll_snap_enable;
    uint8_t scroll_snap_angle_deg; /* 1..45 degrees */
    bool pinch_enable;
    int32_t pinch_start_dist;
    int32_t pinch_wheel_gain_x10;

    /* 3-finger gestures */
    bool tap_3f_enable;
    uint16_t tap_3f_max_ms;
    int32_t tap_3f_move;
    bool tap_drag_3f_enable;
    uint16_t tap_drag_3f_gap_ms;
    bool tap_drag_3f_lock_enable;
    uint16_t tap_drag_3f_lock_ms;
    uint16_t tap_drag_3f_lock_timeout_ms;
    int32_t swipe_3f_threshold;
};

void iqs9151_get_runtime_config(struct iqs9151_runtime_config *out);
void iqs9151_set_runtime_config(const struct iqs9151_runtime_config *cfg);
void iqs9151_reset_runtime_config(void);

#ifdef __cplusplus
}
#endif

#endif /* ZMK_IQS9151_CONFIG_H_ */
