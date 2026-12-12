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

#include <zephyr/logging/log.h>
#include <zephyr/sys/util.h>

#include <cormoran/zmk/custom_settings.h>
#include <zmk/event_manager.h>
#include <zmk/iqs9151_config.h>

LOG_MODULE_DECLARE(iqs9151, CONFIG_INPUT_IQS9151_LOG_LEVEL);

#define IQS9151_SETTINGS_SUBSYSTEM_ID "shininet__iqs9151"

#if IS_ENABLED(CONFIG_ZMK_STUDIO_RPC)
#include <zmk/studio/custom.h>

static struct zmk_rpc_custom_subsystem_meta iqs9151_custom_settings_meta = {
    ZMK_RPC_CUSTOM_SUBSYSTEM_UI_URLS("https://shininet.github.io/zmk-driver-iqs9151/"),
    .security = ZMK_STUDIO_RPC_HANDLER_UNSECURED,
};

static bool iqs9151_custom_settings_handle_request(const zmk_custom_CallRequest *req,
                                                   pb_callback_t *res) {
    ARG_UNUSED(req);
    ARG_UNUSED(res);
    return false;
}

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

/* 1-finger gesture settings (8) */
IQS9151_DEFINE_BOOL_SETTING(iqs9151_s_1f_tap_enable, "1f_tap_enable",
                            IS_ENABLED(CONFIG_INPUT_IQS9151_1F_TAP_ENABLE));
IQS9151_DEFINE_INT_SETTING(iqs9151_s_1f_tap_max_ms, "1f_tap_max_ms",
                           CONFIG_INPUT_IQS9151_1F_TAP_MAX_MS, 1, 1000);
IQS9151_DEFINE_INT_SETTING(iqs9151_s_1f_tap_move, "1f_tap_move",
                           CONFIG_INPUT_IQS9151_1F_TAP_MOVE, 1, 1000);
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
