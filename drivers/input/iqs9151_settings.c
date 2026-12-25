/*
 * DYA Studio / zmk-feature-custom-settings integration for Azoteq IQS9151.
 *
 * Exposes pointer/scroll transform, inertia (basic + advanced), and 1F/2F/3F
 * gesture parameters under the "shininet__iqs9151" custom subsystem.
 * Works on both split central (direct RPC) and split peripheral (via split relay).
 */

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/spinlock.h>
#include <zephyr/sys/byteorder.h>
#include <zephyr/sys/util.h>

#include <cormoran/zmk/custom_settings.h>
#include <zmk/event_manager.h>
#include <zmk/iqs9151_config.h>
#include <zmk/workqueue.h>
#if IS_ENABLED(CONFIG_ZMK_SPLIT_RELAY_EVENT) && IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL)
#include <zmk/split/central.h>
#endif

LOG_MODULE_DECLARE(iqs9151, CONFIG_INPUT_IQS9151_LOG_LEVEL);

#define IQS9151_SETTINGS_SUBSYSTEM_ID "shininet__iqs9151"

/*
 * Compact binary snapshot protocol on the shininet__iqs9151 custom RPC subsystem.
 *
 * Request payload (min 5 bytes):
 *   [0] magic = 0x51 ('Q')
 *   [1] version = 0x01
 *   [2] opcode = 0x01 (GET_SNAPSHOT)
 *   [3] flags  (bit0: INCLUDE_DEFAULTS)
 *   [4] target_source (0 = central, 1..254 = specific peripheral, 0xFF = all nodes)
 *
 * Response payload:
 *   [0] magic = 0x51 ('Q')
 *   [1] version = 0x01
 *   [2] opcode = 0x01
 *   [3] status (0 = OK)
 *   [4] bool_count (20)
 *   [5] int_count (39)
 *   [6] node_count
 *   [7] reserved (0)
 *   Repeated node_count times:
 *     [0] source (0 = central, 1.. = peripheral)
 *     [1] entry_flags (bit0: HAS_DEFAULTS)
 *     [2..82]   values: bool_bits[3] + int16_le[39] (81 bytes)
 *     [83..90]  unsaved_bits[8] (bits 0..19 = bools, bits 20..58 = ints)
 *     [91..171] optional defaults: bool_bits[3] + int16_le[39] (81 bytes, if HAS_DEFAULTS)
 */
#define IQS9151_SNAP_MAGIC 0x51U
#define IQS9151_SNAP_VERSION 0x01U
#define IQS9151_SNAP_OP_GET_SNAPSHOT 0x01U

#define IQS9151_SNAP_FLAG_INCLUDE_DEFAULTS BIT(0)
#define IQS9151_SNAP_SOURCE_CENTRAL 0x00U
#define IQS9151_SNAP_SOURCE_ALL 0xFFU

#define IQS9151_SNAP_STATUS_OK 0x00U
#define IQS9151_SNAP_STATUS_BAD_REQ 0x01U

#define IQS9151_SNAP_BOOL_COUNT 20U
#define IQS9151_SNAP_INT_COUNT 39U
#define IQS9151_SNAP_TOTAL_COUNT (IQS9151_SNAP_BOOL_COUNT + IQS9151_SNAP_INT_COUNT)
#define IQS9151_SNAP_BOOL_BYTES ((IQS9151_SNAP_BOOL_COUNT + 7U) / 8U)
#define IQS9151_SNAP_VALUES_SIZE (IQS9151_SNAP_BOOL_BYTES + (IQS9151_SNAP_INT_COUNT * 2U))
#define IQS9151_SNAP_UNSAVED_BYTES ((IQS9151_SNAP_TOTAL_COUNT + 7U) / 8U)
#define IQS9151_SNAP_HEADER_SIZE 8U
#define IQS9151_SNAP_ENTRY_BASE_SIZE (2U + IQS9151_SNAP_VALUES_SIZE + IQS9151_SNAP_UNSAVED_BYTES)
#define IQS9151_SNAP_ENTRY_FULL_SIZE (IQS9151_SNAP_ENTRY_BASE_SIZE + IQS9151_SNAP_VALUES_SIZE)

#define IQS9151_SNAP_RELAY_BASE_WIRE_SIZE (2U + IQS9151_SNAP_VALUES_SIZE + IQS9151_SNAP_UNSAVED_BYTES)
#define IQS9151_SNAP_RELAY_FULL_WIRE_SIZE                                                          \
    (IQS9151_SNAP_RELAY_BASE_WIRE_SIZE + IQS9151_SNAP_VALUES_SIZE)
#define IQS9151_SNAP_PERIPHERAL_TIMEOUT_MS 450U

#ifdef CONFIG_ZMK_SPLIT_BLE_CENTRAL_PERIPHERALS
#define IQS9151_SNAP_MAX_PERIPHERALS CONFIG_ZMK_SPLIT_BLE_CENTRAL_PERIPHERALS
#else
#define IQS9151_SNAP_MAX_PERIPHERALS 1
#endif

#if IS_ENABLED(CONFIG_ZMK_STUDIO_RPC)
#include <pb_encode.h>
#include <zmk/studio/custom.h>

static struct zmk_rpc_custom_subsystem_meta iqs9151_custom_settings_meta = {
    ZMK_RPC_CUSTOM_SUBSYSTEM_UI_URLS("https://shininet.github.io/zmk-driver-iqs9151/"),
    .security = ZMK_STUDIO_RPC_HANDLER_UNSECURED,
};

static bool iqs9151_custom_settings_handle_request(const zmk_custom_CallRequest *req,
                                                   pb_callback_t *res);

ZMK_RPC_CUSTOM_SUBSYSTEM(shininet__iqs9151, &iqs9151_custom_settings_meta,
                         iqs9151_custom_settings_handle_request);
#endif /* IS_ENABLED(CONFIG_ZMK_STUDIO_RPC) */

#define IQS9151_DEFINE_BOOL_SETTING(_sym, _key, _default_val)                                      \
    ZMK_CUSTOM_SETTING_DEFINE(_sym, IQS9151_SETTINGS_SUBSYSTEM_ID, _key,                           \
                              ZMK_CUSTOM_SETTING_VALUE_TYPE_BOOL,                                  \
                              ZMK_CUSTOM_SETTING_VALUE_BOOL(_default_val),                         \
                              ZMK_CUSTOM_SETTING_CONFIDENTIALITY_RPC_PUBLIC,                       \
                              ZMK_CUSTOM_SETTING_PERMISSION_UNSECURE,                              \
                              ZMK_CUSTOM_SETTING_PERMISSION_SECURE,                                \
                              ZMK_CUSTOM_SETTING_NO_CONSTRAINT)

#define IQS9151_DEFINE_INT_SETTING(_sym, _key, _default_val, _min_val, _max_val)                   \
    ZMK_CUSTOM_SETTING_DEFINE(_sym, IQS9151_SETTINGS_SUBSYSTEM_ID, _key,                           \
                              ZMK_CUSTOM_SETTING_VALUE_TYPE_INT32,                                 \
                              ZMK_CUSTOM_SETTING_VALUE_INT32(_default_val),                        \
                              ZMK_CUSTOM_SETTING_CONFIDENTIALITY_RPC_PUBLIC,                       \
                              ZMK_CUSTOM_SETTING_PERMISSION_UNSECURE,                              \
                              ZMK_CUSTOM_SETTING_PERMISSION_SECURE,                                \
                              ZMK_CUSTOM_SETTING_RANGE_INT32(_min_val, _max_val))

/* Pointer & scroll transform settings (7) */
IQS9151_DEFINE_INT_SETTING(iqs9151_s_ptr_cursor_speed, "ptr_cursor_speed",
                           CONFIG_INPUT_IQS9151_CURSOR_SPEED_PCT, 10, 300);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_ptr_scroll_speed, "ptr_scroll_speed",
                           CONFIG_INPUT_IQS9151_SCROLL_SPEED_PCT, 10, 300);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_ptr_rotation_deg, "ptr_rotation_deg",
                           CONFIG_INPUT_IQS9151_ROTATION_DEG, -180, 180);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_ptr_cursor_inv_x, "ptr_cursor_inv_x",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_INVERT_X));
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_ptr_cursor_inv_y, "ptr_cursor_inv_y",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_INVERT_Y));
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_ptr_scroll_inv_x, "ptr_scroll_inv_x",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_INVERT_X));
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_ptr_scroll_inv_y, "ptr_scroll_inv_y",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_INVERT_Y));

/* 1F cursor acceleration settings (5) */
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_ptr_cursor_accel_enable, "ptr_cursor_accel_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_ACCEL_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_ptr_cursor_accel_min_pct, "ptr_cursor_accel_min_pct",
                           CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MIN_PCT, 10, 100);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_ptr_cursor_accel_max_pct, "ptr_cursor_accel_max_pct",
                           CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MAX_PCT, 100, 300);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_ptr_cursor_accel_min_speed, "ptr_cursor_accel_min_speed",
                           CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MIN_SPEED, 1, 500);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_ptr_cursor_accel_max_speed, "ptr_cursor_accel_max_speed",
                           CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MAX_SPEED, 2, 1000);

/* Inertia settings - basic & advanced (12) */
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_in_cursor_enable, "in_cursor_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_INERTIA_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_cursor_decay, "in_cursor_decay",
                           CONFIG_INPUT_IQS9151_CURSOR_INERTIA_DECAY, 0, 1000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_cursor_window_ms, "in_cursor_window_ms",
                           CONFIG_INPUT_IQS9151_CURSOR_INERTIA_RECENT_WINDOW_MS, 1, 500);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_cursor_stale_ms, "in_cursor_stale_ms",
                           CONFIG_INPUT_IQS9151_CURSOR_INERTIA_STALE_GAP_MS, 1, 500);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_cursor_min_samples, "in_cursor_min_samples",
                           CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_SAMPLES, 1, 12);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_cursor_min_speed, "in_cursor_min_speed",
                           CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_AVG_SPEED, 1, 500);

IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_in_scroll_enable, "in_scroll_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_INERTIA_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_scroll_decay, "in_scroll_decay",
                           CONFIG_INPUT_IQS9151_SCROLL_INERTIA_DECAY, 0, 1000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_scroll_window_ms, "in_scroll_window_ms",
                           CONFIG_INPUT_IQS9151_SCROLL_INERTIA_RECENT_WINDOW_MS, 1, 500);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_scroll_stale_ms, "in_scroll_stale_ms",
                           CONFIG_INPUT_IQS9151_SCROLL_INERTIA_STALE_GAP_MS, 1, 500);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_scroll_min_samples, "in_scroll_min_samples",
                           CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_SAMPLES, 1, 12);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_in_scroll_min_speed, "in_scroll_min_speed",
                           CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_AVG_SPEED, 1, 500);

/* 1-finger gesture & touch guard settings (10) */
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_1f_tap_enable, "1f_tap_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_1F_TAP_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_1f_tap_max_ms, "1f_tap_max_ms",
                           CONFIG_INPUT_IQS9151_1F_TAP_MAX_MS, 1, 1000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_1f_tap_move, "1f_tap_move",
                           CONFIG_INPUT_IQS9151_1F_TAP_MOVE, 1, 1000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_1f_touch_strength_min, "1f_touch_strength_min",
                           CONFIG_INPUT_IQS9151_1F_TOUCH_STRENGTH_MIN, 0, 4000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_1f_liftoff_drop_pct, "1f_liftoff_drop_pct",
                           CONFIG_INPUT_IQS9151_1F_LIFTOFF_DROP_PCT, 0, 50);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_1f_tap_drag_enable, "1f_tap_drag_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_1F_PRESSHOLD_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_1f_tap_drag_gap_ms, "1f_tap_drag_gap_ms",
                           CONFIG_INPUT_IQS9151_1F_TAPDRAG_GAP_MAX_MS, 1, 1000);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_1f_drag_lock_enable, "1f_drag_lock_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_1f_drag_lock_ms, "1f_drag_lock_ms",
                           CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_MS, 100, 3000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_1f_drag_lock_timeout_ms, "1f_drag_lock_timeout_ms",
                           CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_TIMEOUT_MS, 0, 30000);

/* 2-finger gesture settings (16) */
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_2f_tap_enable, "2f_tap_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_2F_TAP_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_2f_tap_max_ms, "2f_tap_max_ms",
                           CONFIG_INPUT_IQS9151_2F_TAP_MAX_MS, 1, 1000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_2f_tap_move, "2f_tap_move",
                           CONFIG_INPUT_IQS9151_2F_TAP_MOVE, 1, 1000);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_2f_tap_drag_enable, "2f_tap_drag_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_2F_PRESSHOLD_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_2f_tap_drag_gap_ms, "2f_tap_drag_gap_ms",
                           CONFIG_INPUT_IQS9151_2F_TAPDRAG_GAP_MAX_MS, 1, 1000);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_2f_drag_lock_enable, "2f_drag_lock_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_2f_drag_lock_ms, "2f_drag_lock_ms",
                           CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_MS, 100, 3000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_2f_drag_lock_timeout_ms, "2f_drag_lock_timeout_ms",
                           CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_TIMEOUT_MS, 0, 30000);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_2f_scroll_v_enable, "2f_scroll_v_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_Y_ENABLE));
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_2f_scroll_h_enable, "2f_scroll_h_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_X_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_2f_scroll_start_move, "2f_scroll_start_move",
                           CONFIG_INPUT_IQS9151_2F_SCROLL_START_MOVE, 1, 2000);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_2f_scroll_snap_enable, "2f_scroll_snap_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_2F_SCROLL_SNAP_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_2f_scroll_snap_angle, "2f_scroll_snap_angle",
                           CONFIG_INPUT_IQS9151_2F_SCROLL_SNAP_ANGLE, 1, 45);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_2f_pinch_enable, "2f_pinch_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_2F_PINCH_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_2f_pinch_start_dist, "2f_pinch_start_dist",
                           CONFIG_INPUT_IQS9151_2F_PINCH_START_DISTANCE, 1, 2000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_2f_pinch_wheel_gain, "2f_pinch_wheel_gain",
                           CONFIG_INPUT_IQS9151_2F_PINCH_WHEEL_GAIN_X10, 1, 100);

/* 3-finger gesture settings (9) */
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_3f_tap_enable, "3f_tap_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_3F_TAP_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_3f_tap_max_ms, "3f_tap_max_ms",
                           CONFIG_INPUT_IQS9151_3F_TAP_MAX_MS, 1, 1000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_3f_tap_move, "3f_tap_move",
                           CONFIG_INPUT_IQS9151_3F_TAP_MOVE, 1, 1000);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_3f_tap_drag_enable, "3f_tap_drag_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_3F_PRESSHOLD_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_3f_tap_drag_gap_ms, "3f_tap_drag_gap_ms",
                           CONFIG_INPUT_IQS9151_3F_TAPDRAG_GAP_MAX_MS, 1, 1000);
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_3f_drag_lock_enable, "3f_drag_lock_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_3f_drag_lock_ms, "3f_drag_lock_ms",
                           CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_MS, 100, 3000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_3f_drag_lock_timeout_ms, "3f_drag_lock_timeout_ms",
                           CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_TIMEOUT_MS, 0, 30000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_3f_swipe_threshold, "3f_swipe_threshold",
                           CONFIG_INPUT_IQS9151_3F_SWIPE_THRESHOLD, 0, 1000);

static bool read_bool_or(const struct zmk_custom_setting *setting, bool fallback) {
    bool val = fallback;
    if (zmk_custom_setting_get_bool(setting, &val) == 0) {
        return val;
    }
    return fallback;
}

static int32_t read_int32_or(const struct zmk_custom_setting *setting, int32_t fallback) {
    int32_t val = fallback;
    if (zmk_custom_setting_get_int32(setting, &val) == 0) {
        return val;
    }
    return fallback;
}

static void iqs9151_apply_custom_settings(void) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);

    /* Pointer & scroll transform */
    cfg.cursor_speed_pct = (int16_t)read_int32_or(&iqs9151_s_ptr_cursor_speed, cfg.cursor_speed_pct);
    cfg.scroll_speed_pct = (int16_t)read_int32_or(&iqs9151_s_ptr_scroll_speed, cfg.scroll_speed_pct);
    cfg.rotation_deg = (int16_t)read_int32_or(&iqs9151_s_ptr_rotation_deg, cfg.rotation_deg);
    cfg.cursor_invert_x = read_bool_or(&iqs9151_s_ptr_cursor_inv_x, cfg.cursor_invert_x);
    cfg.cursor_invert_y = read_bool_or(&iqs9151_s_ptr_cursor_inv_y, cfg.cursor_invert_y);
    cfg.scroll_invert_x = read_bool_or(&iqs9151_s_ptr_scroll_inv_x, cfg.scroll_invert_x);
    cfg.scroll_invert_y = read_bool_or(&iqs9151_s_ptr_scroll_inv_y, cfg.scroll_invert_y);

    /* 1F cursor acceleration */
    cfg.cursor_accel_enable =
        read_bool_or(&iqs9151_s_ptr_cursor_accel_enable, cfg.cursor_accel_enable);
    cfg.cursor_accel_min_pct =
        (int16_t)read_int32_or(&iqs9151_s_ptr_cursor_accel_min_pct, cfg.cursor_accel_min_pct);
    cfg.cursor_accel_max_pct =
        (int16_t)read_int32_or(&iqs9151_s_ptr_cursor_accel_max_pct, cfg.cursor_accel_max_pct);
    cfg.cursor_accel_min_speed =
        (uint16_t)read_int32_or(&iqs9151_s_ptr_cursor_accel_min_speed, cfg.cursor_accel_min_speed);
    cfg.cursor_accel_max_speed =
        (uint16_t)read_int32_or(&iqs9151_s_ptr_cursor_accel_max_speed, cfg.cursor_accel_max_speed);

    /* Inertia */
    cfg.cursor_inertia_enable =
        read_bool_or(&iqs9151_s_in_cursor_enable, cfg.cursor_inertia_enable);
    cfg.cursor_inertia_decay =
        (uint16_t)read_int32_or(&iqs9151_s_in_cursor_decay, cfg.cursor_inertia_decay);
    cfg.cursor_inertia_recent_window_ms =
        (uint16_t)read_int32_or(&iqs9151_s_in_cursor_window_ms, cfg.cursor_inertia_recent_window_ms);
    cfg.cursor_inertia_stale_gap_ms =
        (uint16_t)read_int32_or(&iqs9151_s_in_cursor_stale_ms, cfg.cursor_inertia_stale_gap_ms);
    cfg.cursor_inertia_min_samples =
        (uint8_t)read_int32_or(&iqs9151_s_in_cursor_min_samples, cfg.cursor_inertia_min_samples);
    cfg.cursor_inertia_min_avg_speed =
        (int16_t)read_int32_or(&iqs9151_s_in_cursor_min_speed, cfg.cursor_inertia_min_avg_speed);

    cfg.scroll_inertia_enable =
        read_bool_or(&iqs9151_s_in_scroll_enable, cfg.scroll_inertia_enable);
    cfg.scroll_inertia_decay =
        (uint16_t)read_int32_or(&iqs9151_s_in_scroll_decay, cfg.scroll_inertia_decay);
    cfg.scroll_inertia_recent_window_ms =
        (uint16_t)read_int32_or(&iqs9151_s_in_scroll_window_ms, cfg.scroll_inertia_recent_window_ms);
    cfg.scroll_inertia_stale_gap_ms =
        (uint16_t)read_int32_or(&iqs9151_s_in_scroll_stale_ms, cfg.scroll_inertia_stale_gap_ms);
    cfg.scroll_inertia_min_samples =
        (uint8_t)read_int32_or(&iqs9151_s_in_scroll_min_samples, cfg.scroll_inertia_min_samples);
    cfg.scroll_inertia_min_avg_speed =
        (int16_t)read_int32_or(&iqs9151_s_in_scroll_min_speed, cfg.scroll_inertia_min_avg_speed);

    /* 1F */
    cfg.tap_1f_enable = read_bool_or(&iqs9151_s_1f_tap_enable, cfg.tap_1f_enable);
    cfg.tap_1f_max_ms = (uint16_t)read_int32_or(&iqs9151_s_1f_tap_max_ms, cfg.tap_1f_max_ms);
    cfg.tap_1f_move = read_int32_or(&iqs9151_s_1f_tap_move, cfg.tap_1f_move);
    cfg.touch_1f_strength_min =
        (uint16_t)read_int32_or(&iqs9151_s_1f_touch_strength_min, cfg.touch_1f_strength_min);
    cfg.liftoff_1f_drop_pct =
        (uint8_t)read_int32_or(&iqs9151_s_1f_liftoff_drop_pct, cfg.liftoff_1f_drop_pct);
    cfg.tap_drag_1f_enable = read_bool_or(&iqs9151_s_1f_tap_drag_enable, cfg.tap_drag_1f_enable);
    cfg.tap_drag_1f_gap_ms =
        (uint16_t)read_int32_or(&iqs9151_s_1f_tap_drag_gap_ms, cfg.tap_drag_1f_gap_ms);
    cfg.tap_drag_1f_lock_enable =
        read_bool_or(&iqs9151_s_1f_drag_lock_enable, cfg.tap_drag_1f_lock_enable);
    cfg.tap_drag_1f_lock_ms =
        (uint16_t)read_int32_or(&iqs9151_s_1f_drag_lock_ms, cfg.tap_drag_1f_lock_ms);
    cfg.tap_drag_1f_lock_timeout_ms =
        (uint16_t)read_int32_or(&iqs9151_s_1f_drag_lock_timeout_ms, cfg.tap_drag_1f_lock_timeout_ms);

    /* 2F */
    cfg.tap_2f_enable = read_bool_or(&iqs9151_s_2f_tap_enable, cfg.tap_2f_enable);
    cfg.tap_2f_max_ms = (uint16_t)read_int32_or(&iqs9151_s_2f_tap_max_ms, cfg.tap_2f_max_ms);
    cfg.tap_2f_move = read_int32_or(&iqs9151_s_2f_tap_move, cfg.tap_2f_move);
    cfg.tap_drag_2f_enable = read_bool_or(&iqs9151_s_2f_tap_drag_enable, cfg.tap_drag_2f_enable);
    cfg.tap_drag_2f_gap_ms =
        (uint16_t)read_int32_or(&iqs9151_s_2f_tap_drag_gap_ms, cfg.tap_drag_2f_gap_ms);
    cfg.tap_drag_2f_lock_enable =
        read_bool_or(&iqs9151_s_2f_drag_lock_enable, cfg.tap_drag_2f_lock_enable);
    cfg.tap_drag_2f_lock_ms =
        (uint16_t)read_int32_or(&iqs9151_s_2f_drag_lock_ms, cfg.tap_drag_2f_lock_ms);
    cfg.tap_drag_2f_lock_timeout_ms =
        (uint16_t)read_int32_or(&iqs9151_s_2f_drag_lock_timeout_ms, cfg.tap_drag_2f_lock_timeout_ms);
    cfg.scroll_v_enable = read_bool_or(&iqs9151_s_2f_scroll_v_enable, cfg.scroll_v_enable);
    cfg.scroll_h_enable = read_bool_or(&iqs9151_s_2f_scroll_h_enable, cfg.scroll_h_enable);
    cfg.scroll_start_move = read_int32_or(&iqs9151_s_2f_scroll_start_move, cfg.scroll_start_move);
    cfg.scroll_snap_enable =
        read_bool_or(&iqs9151_s_2f_scroll_snap_enable, cfg.scroll_snap_enable);
    cfg.scroll_snap_angle_deg =
        (uint8_t)read_int32_or(&iqs9151_s_2f_scroll_snap_angle, cfg.scroll_snap_angle_deg);
    cfg.pinch_enable = read_bool_or(&iqs9151_s_2f_pinch_enable, cfg.pinch_enable);
    cfg.pinch_start_dist = read_int32_or(&iqs9151_s_2f_pinch_start_dist, cfg.pinch_start_dist);
    cfg.pinch_wheel_gain_x10 =
        read_int32_or(&iqs9151_s_2f_pinch_wheel_gain, cfg.pinch_wheel_gain_x10);

    /* 3F */
    cfg.tap_3f_enable = read_bool_or(&iqs9151_s_3f_tap_enable, cfg.tap_3f_enable);
    cfg.tap_3f_max_ms = (uint16_t)read_int32_or(&iqs9151_s_3f_tap_max_ms, cfg.tap_3f_max_ms);
    cfg.tap_3f_move = read_int32_or(&iqs9151_s_3f_tap_move, cfg.tap_3f_move);
    cfg.tap_drag_3f_enable = read_bool_or(&iqs9151_s_3f_tap_drag_enable, cfg.tap_drag_3f_enable);
    cfg.tap_drag_3f_gap_ms =
        (uint16_t)read_int32_or(&iqs9151_s_3f_tap_drag_gap_ms, cfg.tap_drag_3f_gap_ms);
    cfg.tap_drag_3f_lock_enable =
        read_bool_or(&iqs9151_s_3f_drag_lock_enable, cfg.tap_drag_3f_lock_enable);
    cfg.tap_drag_3f_lock_ms =
        (uint16_t)read_int32_or(&iqs9151_s_3f_drag_lock_ms, cfg.tap_drag_3f_lock_ms);
    cfg.tap_drag_3f_lock_timeout_ms =
        (uint16_t)read_int32_or(&iqs9151_s_3f_drag_lock_timeout_ms, cfg.tap_drag_3f_lock_timeout_ms);
    cfg.swipe_3f_threshold =
        read_int32_or(&iqs9151_s_3f_swipe_threshold, cfg.swipe_3f_threshold);

    iqs9151_set_runtime_config(&cfg);
    LOG_DBG("Applied IQS9151 custom settings");
}

static int iqs9151_custom_settings_event_handler(const zmk_event_t *eh) {
    const struct zmk_custom_settings_initialized *init_ev =
        as_zmk_custom_settings_initialized(eh);
    if (init_ev != NULL) {
        iqs9151_apply_custom_settings();
        return ZMK_EV_EVENT_BUBBLE;
    }

    const struct zmk_custom_setting_changed *changed_ev = as_zmk_custom_setting_changed(eh);
    if (changed_ev != NULL && changed_ev->source == ZMK_CUSTOM_SETTING_SOURCE_LOCAL) {
        if (changed_ev->setting == NULL ||
            (changed_ev->setting->custom_subsystem_id != NULL &&
             strcmp(changed_ev->setting->custom_subsystem_id, IQS9151_SETTINGS_SUBSYSTEM_ID) ==
                 0)) {
            iqs9151_apply_custom_settings();
        }
    }

    return ZMK_EV_EVENT_BUBBLE;
}

ZMK_LISTENER(iqs9151_custom_settings_listener, iqs9151_custom_settings_event_handler);
ZMK_SUBSCRIPTION(iqs9151_custom_settings_listener, zmk_custom_settings_initialized);
ZMK_SUBSCRIPTION(iqs9151_custom_settings_listener, zmk_custom_setting_changed);

#if IS_ENABLED(CONFIG_ZMK_STUDIO_RPC) || IS_ENABLED(CONFIG_ZMK_SPLIT_RELAY_EVENT)

static const struct zmk_custom_setting *const iqs9151_snap_bool_settings[] = {
    &iqs9151_s_ptr_cursor_inv_x,
    &iqs9151_s_ptr_cursor_inv_y,
    &iqs9151_s_ptr_scroll_inv_x,
    &iqs9151_s_ptr_scroll_inv_y,
    &iqs9151_s_in_cursor_enable,
    &iqs9151_s_in_scroll_enable,
    &iqs9151_s_1f_tap_enable,
    &iqs9151_s_1f_tap_drag_enable,
    &iqs9151_s_1f_drag_lock_enable,
    &iqs9151_s_2f_tap_enable,
    &iqs9151_s_2f_tap_drag_enable,
    &iqs9151_s_2f_drag_lock_enable,
    &iqs9151_s_2f_scroll_v_enable,
    &iqs9151_s_2f_scroll_h_enable,
    &iqs9151_s_2f_scroll_snap_enable,
    &iqs9151_s_2f_pinch_enable,
    &iqs9151_s_3f_tap_enable,
    &iqs9151_s_3f_tap_drag_enable,
    &iqs9151_s_3f_drag_lock_enable,
    &iqs9151_s_ptr_cursor_accel_enable,
};

static const struct zmk_custom_setting *const iqs9151_snap_int_settings[] = {
    &iqs9151_s_ptr_cursor_speed,
    &iqs9151_s_ptr_scroll_speed,
    &iqs9151_s_ptr_rotation_deg,
    &iqs9151_s_in_cursor_decay,
    &iqs9151_s_in_cursor_window_ms,
    &iqs9151_s_in_cursor_stale_ms,
    &iqs9151_s_in_cursor_min_samples,
    &iqs9151_s_in_cursor_min_speed,
    &iqs9151_s_in_scroll_decay,
    &iqs9151_s_in_scroll_window_ms,
    &iqs9151_s_in_scroll_stale_ms,
    &iqs9151_s_in_scroll_min_samples,
    &iqs9151_s_in_scroll_min_speed,
    &iqs9151_s_1f_tap_max_ms,
    &iqs9151_s_1f_tap_move,
    &iqs9151_s_1f_tap_drag_gap_ms,
    &iqs9151_s_1f_drag_lock_ms,
    &iqs9151_s_1f_drag_lock_timeout_ms,
    &iqs9151_s_2f_tap_max_ms,
    &iqs9151_s_2f_tap_move,
    &iqs9151_s_2f_tap_drag_gap_ms,
    &iqs9151_s_2f_drag_lock_ms,
    &iqs9151_s_2f_drag_lock_timeout_ms,
    &iqs9151_s_2f_scroll_start_move,
    &iqs9151_s_2f_scroll_snap_angle,
    &iqs9151_s_2f_pinch_start_dist,
    &iqs9151_s_2f_pinch_wheel_gain,
    &iqs9151_s_3f_tap_max_ms,
    &iqs9151_s_3f_tap_move,
    &iqs9151_s_3f_tap_drag_gap_ms,
    &iqs9151_s_3f_drag_lock_ms,
    &iqs9151_s_3f_drag_lock_timeout_ms,
    &iqs9151_s_3f_swipe_threshold,
    &iqs9151_s_ptr_cursor_accel_min_pct,
    &iqs9151_s_ptr_cursor_accel_max_pct,
    &iqs9151_s_ptr_cursor_accel_min_speed,
    &iqs9151_s_ptr_cursor_accel_max_speed,
    &iqs9151_s_1f_touch_strength_min,
    &iqs9151_s_1f_liftoff_drop_pct,
};

BUILD_ASSERT(ARRAY_SIZE(iqs9151_snap_bool_settings) == IQS9151_SNAP_BOOL_COUNT,
             "IQS9151 snapshot bool count mismatch");
BUILD_ASSERT(ARRAY_SIZE(iqs9151_snap_int_settings) == IQS9151_SNAP_INT_COUNT,
             "IQS9151 snapshot int count mismatch");

struct iqs9151_snap_node {
    uint8_t source;
    uint8_t entry_flags;
    uint8_t values[IQS9151_SNAP_VALUES_SIZE];
    uint8_t unsaved[IQS9151_SNAP_UNSAVED_BYTES];
    uint8_t defaults[IQS9151_SNAP_VALUES_SIZE];
};

static inline void snap_set_bit(uint8_t *buf, size_t bit_index) {
    buf[bit_index / 8U] |= (uint8_t)(1U << (bit_index % 8U));
}

static void iqs9151_fill_local_snapshot(struct iqs9151_snap_node *out, uint8_t source,
                                        bool include_defaults) {
    memset(out, 0, sizeof(*out));
    out->source = source;
    out->entry_flags = include_defaults ? IQS9151_SNAP_FLAG_INCLUDE_DEFAULTS : 0U;

    for (size_t i = 0; i < IQS9151_SNAP_BOOL_COUNT; i++) {
        const struct zmk_custom_setting *s = iqs9151_snap_bool_settings[i];
        bool cur = false;
        (void)zmk_custom_setting_get_bool(s, &cur);
        if (cur) {
            snap_set_bit(out->values, i);
        }
        if (zmk_custom_setting_has_unsaved_value(s)) {
            snap_set_bit(out->unsaved, i);
        }
        if (include_defaults) {
            struct zmk_custom_setting_value def_val = {0};
            bool def_b = cur;
            if (zmk_custom_setting_read_default(s, &def_val) == 0 &&
                def_val.type == ZMK_CUSTOM_SETTING_VALUE_TYPE_BOOL) {
                def_b = def_val.bool_value;
            }
            if (def_b) {
                snap_set_bit(out->defaults, i);
            }
        }
    }

    for (size_t i = 0; i < IQS9151_SNAP_INT_COUNT; i++) {
        const struct zmk_custom_setting *s = iqs9151_snap_int_settings[i];
        int32_t cur = 0;
        (void)zmk_custom_setting_get_int32(s, &cur);
        int32_t clamped = CLAMP(cur, INT16_MIN, INT16_MAX);
        sys_put_le16((uint16_t)(int16_t)clamped,
                     &out->values[IQS9151_SNAP_BOOL_BYTES + (i * 2U)]);

        if (zmk_custom_setting_has_unsaved_value(s)) {
            snap_set_bit(out->unsaved, IQS9151_SNAP_BOOL_COUNT + i);
        }
        if (include_defaults) {
            struct zmk_custom_setting_value def_val = {0};
            int32_t def_i = cur;
            if (zmk_custom_setting_read_default(s, &def_val) == 0 &&
                def_val.type == ZMK_CUSTOM_SETTING_VALUE_TYPE_INT32) {
                def_i = def_val.int32_value;
            }
            int32_t def_clamped = CLAMP(def_i, INT16_MIN, INT16_MAX);
            sys_put_le16((uint16_t)(int16_t)def_clamped,
                         &out->defaults[IQS9151_SNAP_BOOL_BYTES + (i * 2U)]);
        }
    }
}

#if IS_ENABLED(CONFIG_ZMK_SPLIT_RELAY_EVENT)

struct iqs9151_snap_req {
    uint8_t source;
    uint8_t req_id;
    uint8_t target_source;
    uint8_t flags;
};

struct iqs9151_snap_resp {
    uint8_t source;
    uint8_t req_id;
    uint8_t entry_flags;
    uint8_t values[IQS9151_SNAP_VALUES_SIZE];
    uint8_t unsaved[IQS9151_SNAP_UNSAVED_BYTES];
    uint8_t defaults[IQS9151_SNAP_VALUES_SIZE];
};

ZMK_EVENT_DECLARE(iqs9151_snap_req);
ZMK_EVENT_DECLARE(iqs9151_snap_resp);
ZMK_EVENT_IMPL(iqs9151_snap_req);
ZMK_EVENT_IMPL(iqs9151_snap_resp);

#if !IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL)
static int iqs9151_snap_resp_serialize(const struct iqs9151_snap_resp *ev, uint8_t *out,
                                       size_t max_size) {
    bool has_defaults = (ev->entry_flags & IQS9151_SNAP_FLAG_INCLUDE_DEFAULTS) != 0U;
    if (has_defaults && max_size < IQS9151_SNAP_RELAY_FULL_WIRE_SIZE) {
        has_defaults = false;
    }
    const size_t needed =
        has_defaults ? IQS9151_SNAP_RELAY_FULL_WIRE_SIZE : IQS9151_SNAP_RELAY_BASE_WIRE_SIZE;
    if (max_size < needed) {
        return -EMSGSIZE;
    }

    size_t pos = 0;
    out[pos++] = ev->req_id;
    out[pos++] = has_defaults ? IQS9151_SNAP_FLAG_INCLUDE_DEFAULTS : 0U;
    memcpy(&out[pos], ev->values, IQS9151_SNAP_VALUES_SIZE);
    pos += IQS9151_SNAP_VALUES_SIZE;
    memcpy(&out[pos], ev->unsaved, IQS9151_SNAP_UNSAVED_BYTES);
    pos += IQS9151_SNAP_UNSAVED_BYTES;
    if (has_defaults) {
        memcpy(&out[pos], ev->defaults, IQS9151_SNAP_VALUES_SIZE);
        pos += IQS9151_SNAP_VALUES_SIZE;
    }
    return (int)pos;
}
#endif /* !IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL) */

static int iqs9151_snap_resp_deserialize(struct iqs9151_snap_resp *ev, const uint8_t *in,
                                         size_t len) {
    if (len < IQS9151_SNAP_RELAY_BASE_WIRE_SIZE) {
        return -EINVAL;
    }

    size_t pos = 0;
    ev->req_id = in[pos++];
    ev->entry_flags = in[pos++];
    memcpy(ev->values, &in[pos], IQS9151_SNAP_VALUES_SIZE);
    pos += IQS9151_SNAP_VALUES_SIZE;
    memcpy(ev->unsaved, &in[pos], IQS9151_SNAP_UNSAVED_BYTES);
    pos += IQS9151_SNAP_UNSAVED_BYTES;

    if ((ev->entry_flags & IQS9151_SNAP_FLAG_INCLUDE_DEFAULTS) != 0U) {
        if (len < IQS9151_SNAP_RELAY_FULL_WIRE_SIZE) {
            return -EINVAL;
        }
        memcpy(ev->defaults, &in[pos], IQS9151_SNAP_VALUES_SIZE);
    }
    return 0;
}

ZMK_RELAY_EVENT_CENTRAL_TO_PERIPHERAL(iqs9151_snap_req, IQq, source)
ZMK_RELAY_EVENT_HANDLE(iqs9151_snap_req, IQq, source)
#if !IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL)
ZMK_RELAY_EVENT_PERIPHERAL_TO_CENTRAL_SERIALIZE(iqs9151_snap_resp, IQr, source,
                                                iqs9151_snap_resp_serialize)
#endif
ZMK_RELAY_EVENT_HANDLE_DESERIALIZE(iqs9151_snap_resp, IQr, source, iqs9151_snap_resp_deserialize)

#if !IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL)

static struct k_spinlock iqs9151_periph_snap_lock;
static uint8_t iqs9151_periph_req_id;
static uint8_t iqs9151_periph_req_flags;
static struct iqs9151_snap_node iqs9151_periph_snap_node;
static struct iqs9151_snap_resp iqs9151_periph_snap_resp;

static void iqs9151_periph_snap_work_handler(struct k_work *work) {
    ARG_UNUSED(work);

    k_spinlock_key_t key = k_spin_lock(&iqs9151_periph_snap_lock);
    uint8_t req_id = iqs9151_periph_req_id;
    uint8_t flags = iqs9151_periph_req_flags;
    k_spin_unlock(&iqs9151_periph_snap_lock, key);

    bool include_defaults = (flags & IQS9151_SNAP_FLAG_INCLUDE_DEFAULTS) != 0U;
    iqs9151_fill_local_snapshot(&iqs9151_periph_snap_node, ZMK_RELAY_EVENT_SOURCE_SELF,
                                include_defaults);

    memset(&iqs9151_periph_snap_resp, 0, sizeof(iqs9151_periph_snap_resp));
    iqs9151_periph_snap_resp.source = ZMK_RELAY_EVENT_SOURCE_SELF;
    iqs9151_periph_snap_resp.req_id = req_id;
    iqs9151_periph_snap_resp.entry_flags = iqs9151_periph_snap_node.entry_flags;
    memcpy(iqs9151_periph_snap_resp.values, iqs9151_periph_snap_node.values,
           sizeof(iqs9151_periph_snap_resp.values));
    memcpy(iqs9151_periph_snap_resp.unsaved, iqs9151_periph_snap_node.unsaved,
           sizeof(iqs9151_periph_snap_resp.unsaved));
    if (include_defaults) {
        memcpy(iqs9151_periph_snap_resp.defaults, iqs9151_periph_snap_node.defaults,
               sizeof(iqs9151_periph_snap_resp.defaults));
    }

    raise_iqs9151_snap_resp(iqs9151_periph_snap_resp);
}

static K_WORK_DEFINE(iqs9151_periph_snap_work, iqs9151_periph_snap_work_handler);

static int iqs9151_periph_snap_req_listener(const zmk_event_t *eh) {
    const struct iqs9151_snap_req *ev = as_iqs9151_snap_req(eh);
    if (!ev || ev->source == ZMK_RELAY_EVENT_SOURCE_SELF) {
        return ZMK_EV_EVENT_BUBBLE;
    }

    k_spinlock_key_t key = k_spin_lock(&iqs9151_periph_snap_lock);
    iqs9151_periph_req_id = ev->req_id;
    iqs9151_periph_req_flags = ev->flags;
    k_spin_unlock(&iqs9151_periph_snap_lock, key);

    k_work_submit_to_queue(zmk_workqueue_lowprio_work_q(), &iqs9151_periph_snap_work);
    return ZMK_EV_EVENT_HANDLED;
}

ZMK_LISTENER(iqs9151_periph_snap_req, iqs9151_periph_snap_req_listener);
ZMK_SUBSCRIPTION(iqs9151_periph_snap_req, iqs9151_snap_req);

#else /* IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL) */

static struct k_spinlock iqs9151_central_snap_lock;
static K_SEM_DEFINE(iqs9151_central_snap_sem, 0, 1);
static uint8_t iqs9151_central_req_seq;
static uint8_t iqs9151_central_active_req_id;
static uint8_t iqs9151_central_target_source;
static uint8_t iqs9151_central_expected_peripherals;
static uint8_t iqs9151_central_received_count;
static struct iqs9151_snap_node iqs9151_central_periph_nodes[IQS9151_SNAP_MAX_PERIPHERALS];

static int iqs9151_central_snap_resp_listener(const zmk_event_t *eh) {
    const struct iqs9151_snap_resp *ev = as_iqs9151_snap_resp(eh);
    if (!ev || ev->source == ZMK_RELAY_EVENT_SOURCE_SELF) {
        return ZMK_EV_EVENT_BUBBLE;
    }

    bool done = false;
    k_spinlock_key_t key = k_spin_lock(&iqs9151_central_snap_lock);
    if (iqs9151_central_active_req_id != 0U && ev->req_id == iqs9151_central_active_req_id &&
        (iqs9151_central_target_source == IQS9151_SNAP_SOURCE_ALL ||
         ev->source == iqs9151_central_target_source)) {
        int slot = -1;
        for (uint8_t i = 0; i < iqs9151_central_received_count; i++) {
            if (iqs9151_central_periph_nodes[i].source == ev->source) {
                slot = (int)i;
                break;
            }
        }
        if (slot < 0 && iqs9151_central_received_count < IQS9151_SNAP_MAX_PERIPHERALS) {
            slot = (int)iqs9151_central_received_count++;
        }
        if (slot >= 0) {
            struct iqs9151_snap_node *dst = &iqs9151_central_periph_nodes[slot];
            dst->source = ev->source;
            dst->entry_flags = ev->entry_flags;
            memcpy(dst->values, ev->values, sizeof(dst->values));
            memcpy(dst->unsaved, ev->unsaved, sizeof(dst->unsaved));
            if ((ev->entry_flags & IQS9151_SNAP_FLAG_INCLUDE_DEFAULTS) != 0U) {
                memcpy(dst->defaults, ev->defaults, sizeof(dst->defaults));
            }
        }
        if (iqs9151_central_received_count >= iqs9151_central_expected_peripherals) {
            done = true;
        }
    }
    k_spin_unlock(&iqs9151_central_snap_lock, key);

    if (done) {
        k_sem_give(&iqs9151_central_snap_sem);
    }
    return ZMK_EV_EVENT_HANDLED;
}

ZMK_LISTENER(iqs9151_central_snap_resp, iqs9151_central_snap_resp_listener);
ZMK_SUBSCRIPTION(iqs9151_central_snap_resp, iqs9151_snap_resp);

#endif /* !IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL) */
#endif /* IS_ENABLED(CONFIG_ZMK_SPLIT_RELAY_EVENT) */

#if IS_ENABLED(CONFIG_ZMK_STUDIO_RPC)

struct iqs9151_rpc_resp_buf {
    uint8_t data[IQS9151_SNAP_HEADER_SIZE +
                 IQS9151_SNAP_ENTRY_FULL_SIZE * (1U + IQS9151_SNAP_MAX_PERIPHERALS)];
    size_t len;
};

static struct iqs9151_rpc_resp_buf iqs9151_rpc_resp;

static bool iqs9151_encode_raw_response(pb_ostream_t *stream, const pb_field_t *field,
                                        void *const *arg) {
    const struct iqs9151_rpc_resp_buf *buf = (const struct iqs9151_rpc_resp_buf *)*arg;
    if (!buf) {
        return false;
    }
    if (!pb_encode_tag_for_field(stream, field)) {
        return false;
    }
    if (!pb_encode_varint(stream, buf->len)) {
        return false;
    }
    return pb_write(stream, buf->data, buf->len);
}

static void iqs9151_append_snap_node(struct iqs9151_rpc_resp_buf *out,
                                     const struct iqs9151_snap_node *node) {
    bool has_defaults = (node->entry_flags & IQS9151_SNAP_FLAG_INCLUDE_DEFAULTS) != 0U;
    size_t needed = has_defaults ? IQS9151_SNAP_ENTRY_FULL_SIZE : IQS9151_SNAP_ENTRY_BASE_SIZE;
    if (out->len + needed > sizeof(out->data)) {
        return;
    }
    out->data[out->len++] = node->source;
    out->data[out->len++] = node->entry_flags;
    memcpy(&out->data[out->len], node->values, sizeof(node->values));
    out->len += sizeof(node->values);
    memcpy(&out->data[out->len], node->unsaved, sizeof(node->unsaved));
    out->len += sizeof(node->unsaved);
    if (has_defaults) {
        memcpy(&out->data[out->len], node->defaults, sizeof(node->defaults));
        out->len += sizeof(node->defaults);
    }
}

static bool iqs9151_custom_settings_handle_request(const zmk_custom_CallRequest *req,
                                                   pb_callback_t *res) {
    if (!req || !res || req->payload.size < 5U) {
        return false;
    }
    const uint8_t *in = req->payload.bytes;
    if (in[0] != IQS9151_SNAP_MAGIC || in[1] != IQS9151_SNAP_VERSION ||
        in[2] != IQS9151_SNAP_OP_GET_SNAPSHOT) {
        return false;
    }

    const uint8_t flags = in[3];
    const uint8_t target_source = in[4];
    const bool include_defaults = (flags & IQS9151_SNAP_FLAG_INCLUDE_DEFAULTS) != 0U;

    static struct iqs9151_snap_node collected[1U + IQS9151_SNAP_MAX_PERIPHERALS];
    uint8_t node_count = 0U;

#if IS_ENABLED(CONFIG_ZMK_SPLIT_RELAY_EVENT) && IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL)
    const bool need_peripherals = (target_source != IQS9151_SNAP_SOURCE_CENTRAL);
    uint8_t req_id = 0U;
    if (need_peripherals) {
        k_spinlock_key_t key = k_spin_lock(&iqs9151_central_snap_lock);
        iqs9151_central_req_seq++;
        if (iqs9151_central_req_seq == 0U) {
            iqs9151_central_req_seq = 1U;
        }
        req_id = iqs9151_central_req_seq;
        iqs9151_central_active_req_id = req_id;
        iqs9151_central_target_source = target_source;
        iqs9151_central_expected_peripherals =
            (target_source == IQS9151_SNAP_SOURCE_ALL) ? IQS9151_SNAP_MAX_PERIPHERALS : 1U;
        iqs9151_central_received_count = 0U;
        k_spin_unlock(&iqs9151_central_snap_lock, key);

        k_sem_reset(&iqs9151_central_snap_sem);

        struct iqs9151_snap_req relay_req = {
            .source = ZMK_RELAY_EVENT_SOURCE_SELF,
            .req_id = req_id,
            .target_source = target_source,
            .flags = flags,
        };
        raise_iqs9151_snap_req(relay_req);
    }
#endif

    if (target_source == IQS9151_SNAP_SOURCE_CENTRAL || target_source == IQS9151_SNAP_SOURCE_ALL) {
        iqs9151_fill_local_snapshot(&collected[node_count++], IQS9151_SNAP_SOURCE_CENTRAL,
                                    include_defaults);
    }

#if IS_ENABLED(CONFIG_ZMK_SPLIT_RELAY_EVENT) && IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL)
    if (need_peripherals) {
        (void)k_sem_take(&iqs9151_central_snap_sem, K_MSEC(IQS9151_SNAP_PERIPHERAL_TIMEOUT_MS));

        k_spinlock_key_t key = k_spin_lock(&iqs9151_central_snap_lock);
        iqs9151_central_active_req_id = 0U;
        uint8_t periph_count = iqs9151_central_received_count;
        for (uint8_t i = 0; i < periph_count && node_count < ARRAY_SIZE(collected); i++) {
            collected[node_count++] = iqs9151_central_periph_nodes[i];
        }
        k_spin_unlock(&iqs9151_central_snap_lock, key);
    }
#endif

    /* Sort collected nodes by ascending source ID for deterministic client ordering. */
    for (uint8_t i = 1; i < node_count; i++) {
        struct iqs9151_snap_node tmp = collected[i];
        uint8_t j = i;
        while (j > 0U && collected[j - 1U].source > tmp.source) {
            collected[j] = collected[j - 1U];
            j--;
        }
        collected[j] = tmp;
    }

    iqs9151_rpc_resp.len = IQS9151_SNAP_HEADER_SIZE;
    iqs9151_rpc_resp.data[0] = IQS9151_SNAP_MAGIC;
    iqs9151_rpc_resp.data[1] = IQS9151_SNAP_VERSION;
    iqs9151_rpc_resp.data[2] = IQS9151_SNAP_OP_GET_SNAPSHOT;
    iqs9151_rpc_resp.data[3] = IQS9151_SNAP_STATUS_OK;
    iqs9151_rpc_resp.data[4] = IQS9151_SNAP_BOOL_COUNT;
    iqs9151_rpc_resp.data[5] = IQS9151_SNAP_INT_COUNT;
    iqs9151_rpc_resp.data[6] = node_count;
    iqs9151_rpc_resp.data[7] = 0U;

    for (uint8_t i = 0; i < node_count; i++) {
        iqs9151_append_snap_node(&iqs9151_rpc_resp, &collected[i]);
    }

    res->funcs.encode = iqs9151_encode_raw_response;
    res->arg = &iqs9151_rpc_resp;
    return true;
}

#endif /* IS_ENABLED(CONFIG_ZMK_STUDIO_RPC) */

#endif /* IS_ENABLED(CONFIG_ZMK_STUDIO_RPC) || IS_ENABLED(CONFIG_ZMK_SPLIT_RELAY_EVENT) */
