/*
 * File:   IQS9151.c
 * Author: ShiniNet
 */
#include <zephyr/device.h>
#include <zephyr/devicetree.h>
#include <zephyr/drivers/gpio.h>
#include <zephyr/drivers/i2c.h>
#include <zephyr/input/input.h>
#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/spinlock.h>
#include <zephyr/sys/byteorder.h>
#include <zephyr/sys/util.h>

#include <zmk/iqs9151_config.h>

#include "iqs9151_init.h"
#include "iqs9151_regs.h"
#include "iqs9151_test.h"

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

LOG_MODULE_REGISTER(iqs9151, CONFIG_INPUT_IQS9151_LOG_LEVEL);

#define DT_DRV_COMPAT azoteq_iqs9151

#define IQS9151_I2C_CHUNK_SIZE 30
#define IQS9151_RSTD_DELAY_MS 100
#define IQS9151_ATI_TIMEOUT_MS 1000
#define IQS9151_ATI_POLL_INTERVAL_MS 10
#define INERTIA_FP_SHIFT 8
#define EMA_FP_SHIFT INERTIA_FP_SHIFT
#define EMA_ALPHA_DEN (1 << EMA_FP_SHIFT)
#define IQS9151_FRAME_READ_SIZE 28
#define IQS9151_INERTIA_MOTION_HISTORY_SIZE 12

#define SCROLL_INERTIA_INTERVAL_MS 10
#define SCROLL_INERTIA_MAX_DURATION_MS 3000
#define SCROLL_INERTIA_DECAY_NUM CONFIG_INPUT_IQS9151_SCROLL_INERTIA_DECAY
#define SCROLL_INERTIA_DECAY_DEN 1000
#define SCROLL_INERTIA_START_THRESHOLD 1
#define SCROLL_INERTIA_MIN_VELOCITY 1
#define SCROLL_EMA_ALPHA 10
#define SCROLL_INERTIA_RECENT_WINDOW_MS CONFIG_INPUT_IQS9151_SCROLL_INERTIA_RECENT_WINDOW_MS
#define SCROLL_INERTIA_STALE_GAP_MS CONFIG_INPUT_IQS9151_SCROLL_INERTIA_STALE_GAP_MS
#define SCROLL_INERTIA_MIN_SAMPLES CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_SAMPLES
#define SCROLL_INERTIA_MIN_AVG_SPEED CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_AVG_SPEED

#define CURSOR_INERTIA_INTERVAL_MS 10
#define CURSOR_INERTIA_MAX_DURATION_MS 3000
#define CURSOR_INERTIA_DECAY_NUM CONFIG_INPUT_IQS9151_CURSOR_INERTIA_DECAY
#define CURSOR_INERTIA_DECAY_DEN 1000
#define CURSOR_INERTIA_START_THRESHOLD 2
#define CURSOR_INERTIA_MIN_VELOCITY 2
#define CURSOR_EMA_ALPHA 30
#define CURSOR_INERTIA_RECENT_WINDOW_MS CONFIG_INPUT_IQS9151_CURSOR_INERTIA_RECENT_WINDOW_MS
#define CURSOR_INERTIA_STALE_GAP_MS CONFIG_INPUT_IQS9151_CURSOR_INERTIA_STALE_GAP_MS
#define CURSOR_INERTIA_MIN_SAMPLES CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_SAMPLES
#define CURSOR_INERTIA_MIN_AVG_SPEED CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_AVG_SPEED
#define IQS9151_TAP_REENTRY_WINDOW_MS 30
#define TWO_FINGER_RELEASE_PENDING_MAX_MS 150
#define THREE_FINGER_RELEASE_PENDING_MAX_MS 150
#define TWO_FINGER_ONE_LEAD_MAX_MS 120
#define THREE_FINGER_ONE_LEAD_MAX_MS 120
#define THREE_FINGER_TWO_LEAD_MAX_MS 120
#define IQS9151_FINGER_HISTORY_SIZE 5
#define TWO_FINGER_PINCH_WHEEL_DIV 12
#define TWO_FINGER_PINCH_WHEEL_GAIN_DEN 10
#define IQS9151_1F_STRENGTH_RELEASE_NUM 3U
#define IQS9151_1F_STRENGTH_RELEASE_DEN 4U
#define IQS9151_1F_LIFTOFF_MAX_PRE_SPEED 30U

static const struct iqs9151_runtime_config iqs9151_default_rt_cfg = {
    .cursor_speed_pct = CONFIG_INPUT_IQS9151_CURSOR_SPEED_PCT,
    .scroll_speed_pct = CONFIG_INPUT_IQS9151_SCROLL_SPEED_PCT,
    .rotation_deg = CONFIG_INPUT_IQS9151_ROTATION_DEG,
    .cursor_invert_x = IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_INVERT_X),
    .cursor_invert_y = IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_INVERT_Y),
    .scroll_invert_x = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_INVERT_X),
    .scroll_invert_y = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_INVERT_Y),
    .cursor_accel_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_ACCEL_ENABLE),
    .cursor_accel_min_pct = CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MIN_PCT,
    .cursor_accel_max_pct = CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MAX_PCT,
    .cursor_accel_min_speed = CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MIN_SPEED,
    .cursor_accel_max_speed = CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MAX_SPEED,
    .cursor_inertia_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_INERTIA_ENABLE),
    .cursor_inertia_decay = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_DECAY,
    .cursor_inertia_recent_window_ms = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_RECENT_WINDOW_MS,
    .cursor_inertia_stale_gap_ms = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_STALE_GAP_MS,
    .cursor_inertia_min_samples = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_SAMPLES,
    .cursor_inertia_min_avg_speed = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_AVG_SPEED,
    .scroll_inertia_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_INERTIA_ENABLE),
    .scroll_inertia_decay = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_DECAY,
    .scroll_inertia_recent_window_ms = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_RECENT_WINDOW_MS,
    .scroll_inertia_stale_gap_ms = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_STALE_GAP_MS,
    .scroll_inertia_min_samples = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_SAMPLES,
    .scroll_inertia_min_avg_speed = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_AVG_SPEED,
    .tap_1f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_1F_TAP_ENABLE),
    .tap_1f_max_ms = CONFIG_INPUT_IQS9151_1F_TAP_MAX_MS,
    .tap_1f_move = CONFIG_INPUT_IQS9151_1F_TAP_MOVE,
    .touch_1f_strength_min = CONFIG_INPUT_IQS9151_1F_TOUCH_STRENGTH_MIN,
    .liftoff_1f_drop_pct = CONFIG_INPUT_IQS9151_1F_LIFTOFF_DROP_PCT,
    .tap_drag_1f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_1F_PRESSHOLD_ENABLE),
    .tap_drag_1f_gap_ms = CONFIG_INPUT_IQS9151_1F_TAPDRAG_GAP_MAX_MS,
    .tap_drag_1f_lock_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_ENABLE),
    .tap_drag_1f_lock_ms = CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_MS,
    .tap_drag_1f_lock_timeout_ms = CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_TIMEOUT_MS,
    .tap_2f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_TAP_ENABLE),
    .tap_2f_max_ms = CONFIG_INPUT_IQS9151_2F_TAP_MAX_MS,
    .tap_2f_move = CONFIG_INPUT_IQS9151_2F_TAP_MOVE,
    .tap_drag_2f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_PRESSHOLD_ENABLE),
    .tap_drag_2f_gap_ms = CONFIG_INPUT_IQS9151_2F_TAPDRAG_GAP_MAX_MS,
    .tap_drag_2f_lock_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_ENABLE),
    .tap_drag_2f_lock_ms = CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_MS,
    .tap_drag_2f_lock_timeout_ms = CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_TIMEOUT_MS,
    .scroll_v_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_Y_ENABLE),
    .scroll_h_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_X_ENABLE),
    .scroll_start_move = CONFIG_INPUT_IQS9151_2F_SCROLL_START_MOVE,
    .scroll_snap_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_SCROLL_SNAP_ENABLE),
    .scroll_snap_angle_deg = CONFIG_INPUT_IQS9151_2F_SCROLL_SNAP_ANGLE,
    .pinch_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_PINCH_ENABLE),
    .pinch_start_dist = CONFIG_INPUT_IQS9151_2F_PINCH_START_DISTANCE,
    .pinch_wheel_gain_x10 = CONFIG_INPUT_IQS9151_2F_PINCH_WHEEL_GAIN_X10,
    .tap_3f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_3F_TAP_ENABLE),
    .tap_3f_max_ms = CONFIG_INPUT_IQS9151_3F_TAP_MAX_MS,
    .tap_3f_move = CONFIG_INPUT_IQS9151_3F_TAP_MOVE,
    .tap_drag_3f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_3F_PRESSHOLD_ENABLE),
    .tap_drag_3f_gap_ms = CONFIG_INPUT_IQS9151_3F_TAPDRAG_GAP_MAX_MS,
    .tap_drag_3f_lock_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_ENABLE),
    .tap_drag_3f_lock_ms = CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_MS,
    .tap_drag_3f_lock_timeout_ms = CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_TIMEOUT_MS,
    .swipe_3f_threshold = CONFIG_INPUT_IQS9151_3F_SWIPE_THRESHOLD,
};

static struct iqs9151_runtime_config iqs9151_rt_cfg = {
    .cursor_speed_pct = CONFIG_INPUT_IQS9151_CURSOR_SPEED_PCT,
    .scroll_speed_pct = CONFIG_INPUT_IQS9151_SCROLL_SPEED_PCT,
    .rotation_deg = CONFIG_INPUT_IQS9151_ROTATION_DEG,
    .cursor_invert_x = IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_INVERT_X),
    .cursor_invert_y = IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_INVERT_Y),
    .scroll_invert_x = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_INVERT_X),
    .scroll_invert_y = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_INVERT_Y),
    .cursor_accel_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_ACCEL_ENABLE),
    .cursor_accel_min_pct = CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MIN_PCT,
    .cursor_accel_max_pct = CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MAX_PCT,
    .cursor_accel_min_speed = CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MIN_SPEED,
    .cursor_accel_max_speed = CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MAX_SPEED,
    .cursor_inertia_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_CURSOR_INERTIA_ENABLE),
    .cursor_inertia_decay = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_DECAY,
    .cursor_inertia_recent_window_ms = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_RECENT_WINDOW_MS,
    .cursor_inertia_stale_gap_ms = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_STALE_GAP_MS,
    .cursor_inertia_min_samples = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_SAMPLES,
    .cursor_inertia_min_avg_speed = CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_AVG_SPEED,
    .scroll_inertia_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_INERTIA_ENABLE),
    .scroll_inertia_decay = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_DECAY,
    .scroll_inertia_recent_window_ms = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_RECENT_WINDOW_MS,
    .scroll_inertia_stale_gap_ms = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_STALE_GAP_MS,
    .scroll_inertia_min_samples = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_SAMPLES,
    .scroll_inertia_min_avg_speed = CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_AVG_SPEED,
    .tap_1f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_1F_TAP_ENABLE),
    .tap_1f_max_ms = CONFIG_INPUT_IQS9151_1F_TAP_MAX_MS,
    .tap_1f_move = CONFIG_INPUT_IQS9151_1F_TAP_MOVE,
    .touch_1f_strength_min = CONFIG_INPUT_IQS9151_1F_TOUCH_STRENGTH_MIN,
    .liftoff_1f_drop_pct = CONFIG_INPUT_IQS9151_1F_LIFTOFF_DROP_PCT,
    .tap_drag_1f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_1F_PRESSHOLD_ENABLE),
    .tap_drag_1f_gap_ms = CONFIG_INPUT_IQS9151_1F_TAPDRAG_GAP_MAX_MS,
    .tap_drag_1f_lock_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_ENABLE),
    .tap_drag_1f_lock_ms = CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_MS,
    .tap_drag_1f_lock_timeout_ms = CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_TIMEOUT_MS,
    .tap_2f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_TAP_ENABLE),
    .tap_2f_max_ms = CONFIG_INPUT_IQS9151_2F_TAP_MAX_MS,
    .tap_2f_move = CONFIG_INPUT_IQS9151_2F_TAP_MOVE,
    .tap_drag_2f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_PRESSHOLD_ENABLE),
    .tap_drag_2f_gap_ms = CONFIG_INPUT_IQS9151_2F_TAPDRAG_GAP_MAX_MS,
    .tap_drag_2f_lock_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_ENABLE),
    .tap_drag_2f_lock_ms = CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_MS,
    .tap_drag_2f_lock_timeout_ms = CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_TIMEOUT_MS,
    .scroll_v_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_Y_ENABLE),
    .scroll_h_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_SCROLL_X_ENABLE),
    .scroll_start_move = CONFIG_INPUT_IQS9151_2F_SCROLL_START_MOVE,
    .scroll_snap_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_SCROLL_SNAP_ENABLE),
    .scroll_snap_angle_deg = CONFIG_INPUT_IQS9151_2F_SCROLL_SNAP_ANGLE,
    .pinch_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_2F_PINCH_ENABLE),
    .pinch_start_dist = CONFIG_INPUT_IQS9151_2F_PINCH_START_DISTANCE,
    .pinch_wheel_gain_x10 = CONFIG_INPUT_IQS9151_2F_PINCH_WHEEL_GAIN_X10,
    .tap_3f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_3F_TAP_ENABLE),
    .tap_3f_max_ms = CONFIG_INPUT_IQS9151_3F_TAP_MAX_MS,
    .tap_3f_move = CONFIG_INPUT_IQS9151_3F_TAP_MOVE,
    .tap_drag_3f_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_3F_PRESSHOLD_ENABLE),
    .tap_drag_3f_gap_ms = CONFIG_INPUT_IQS9151_3F_TAPDRAG_GAP_MAX_MS,
    .tap_drag_3f_lock_enable = IS_ENABLED(CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_ENABLE),
    .tap_drag_3f_lock_ms = CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_MS,
    .tap_drag_3f_lock_timeout_ms = CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_TIMEOUT_MS,
    .swipe_3f_threshold = CONFIG_INPUT_IQS9151_3F_SWIPE_THRESHOLD,
};

static struct k_spinlock iqs9151_rt_cfg_lock;

void iqs9151_get_runtime_config(struct iqs9151_runtime_config *out) {
    if (out == NULL) {
        return;
    }
    k_spinlock_key_t key = k_spin_lock(&iqs9151_rt_cfg_lock);
    *out = iqs9151_rt_cfg;
    k_spin_unlock(&iqs9151_rt_cfg_lock, key);
}

void iqs9151_set_runtime_config(const struct iqs9151_runtime_config *cfg) {
    if (cfg == NULL) {
        return;
    }
    k_spinlock_key_t key = k_spin_lock(&iqs9151_rt_cfg_lock);
    iqs9151_rt_cfg = *cfg;
    k_spin_unlock(&iqs9151_rt_cfg_lock, key);
}

void iqs9151_reset_runtime_config(void) {
    k_spinlock_key_t key = k_spin_lock(&iqs9151_rt_cfg_lock);
    iqs9151_rt_cfg = iqs9151_default_rt_cfg;
    k_spin_unlock(&iqs9151_rt_cfg_lock, key);
}

struct iqs9151_config {
    struct i2c_dt_spec i2c;
    struct gpio_dt_spec irq_gpio;
    uint8_t total_rxs;
    uint8_t total_txs;
    const uint8_t *rxtx_map;
    size_t rxtx_map_len;
    const uint8_t *channel_disable;
    size_t channel_disable_len;
};
struct iqs9151_frame {
    int16_t rel_x;
    int16_t rel_y;
    uint16_t info_flags;
    uint16_t trackpad_flags;
    uint8_t finger_count;
    uint16_t finger1_x;
    uint16_t finger1_y;
    uint16_t finger1_strength;
    uint16_t finger1_area;
    uint16_t finger2_x;
    uint16_t finger2_y;
};
enum iqs9151_two_finger_mode {
    IQS9151_2F_MODE_NONE = 0,
    IQS9151_2F_MODE_SCROLL,
    IQS9151_2F_MODE_PINCH,
};
enum iqs9151_scroll_snap_axis {
    IQS9151_SCROLL_SNAP_NONE = 0,
    IQS9151_SCROLL_SNAP_X,
    IQS9151_SCROLL_SNAP_Y,
};
struct iqs9151_one_finger_state {
    bool active;
    bool hold_sent;
    bool tap_candidate;
    bool hold_candidate;
    bool tapdrag_second_touch;
    int64_t down_ms;
    int32_t dx;
    int32_t dy;
    uint16_t last_x;
    uint16_t last_y;
};
struct iqs9151_two_finger_state {
    bool active;
    bool hold_sent;
    bool tap_candidate;
    bool hold_candidate;
    bool tapdrag_second_touch;
    bool release_pending;
    int64_t down_ms;
    int64_t release_pending_ms;
    int32_t centroid_dx;
    int32_t centroid_dy;
    int32_t distance_delta;
    int32_t centroid_last_x;
    int32_t centroid_last_y;
    int32_t distance_last;
    int32_t pinch_wheel_remainder;
    enum iqs9151_two_finger_mode mode;
    enum iqs9151_scroll_snap_axis scroll_snap_axis;
};
struct iqs9151_two_finger_result {
    bool scroll_active;
    bool scroll_started;
    bool scroll_ended;
    bool pinch_active;
    bool pinch_started;
    bool pinch_ended;
    int16_t scroll_x;
    int16_t scroll_y;
    int16_t pinch_wheel;
};
struct iqs9151_inertia_params {
    uint16_t interval_ms;
    uint16_t max_duration_ms;
    uint16_t decay_num;
    uint16_t decay_den;
    uint8_t fp_shift;
    int16_t start_threshold;
    int16_t min_velocity;
    uint16_t ema_alpha;
};
struct iqs9151_inertia_gate_params {
    uint16_t recent_window_ms;
    uint16_t stale_gap_ms;
    uint8_t min_samples;
    int16_t min_avg_speed;
};
struct iqs9151_inertia_state {
    bool active;
    int32_t vx_fp;
    int32_t vy_fp;
    int32_t accum_x_fp;
    int32_t accum_y_fp;
    int64_t last_ms;
    uint32_t elapsed_ms;
};

struct iqs9151_finger_history_entry {
    int64_t ms;
    uint8_t finger_count;
};
struct iqs9151_motion_sample {
    int64_t ms;
    int16_t x;
    int16_t y;
};
struct iqs9151_motion_history {
    struct iqs9151_motion_sample samples[IQS9151_INERTIA_MOTION_HISTORY_SIZE];
    uint8_t head;
    uint8_t count;
};

struct iqs9151_data {
    const struct device *dev;
    struct gpio_callback gpio_cb;
    struct k_work work;
    struct k_work_delayable one_finger_click_work;
    struct k_work_delayable drag_lock_timeout_work;
    struct k_work_delayable two_finger_click_work;
    struct k_work_delayable three_finger_click_work;
    struct k_work_delayable inertia_scroll_work;
    struct k_work_delayable inertia_cursor_work;
    struct iqs9151_inertia_state inertia_scroll;
    struct iqs9151_inertia_state inertia_cursor;
    int32_t scroll_ema_x_fp;
    int32_t scroll_ema_y_fp;
    int32_t cursor_ema_x_fp;
    int32_t cursor_ema_y_fp;
    struct iqs9151_motion_history scroll_motion_history;
    struct iqs9151_motion_history cursor_motion_history;
    struct iqs9151_one_finger_state one_finger;
    struct iqs9151_two_finger_state two_finger;
    bool one_finger_click_pending;
    int64_t one_finger_click_pending_ms;
    uint16_t drag_lock_button;
    bool two_finger_click_pending;
    int64_t two_finger_click_pending_ms;
    bool three_finger_click_pending;
    int64_t three_finger_click_pending_ms;
    bool two_finger_one_lead_valid;
    bool two_finger_tail_suppresses_cursor;
    bool three_finger_one_lead_valid;
    bool three_finger_two_lead_valid;
    struct iqs9151_frame prev_frame;
    bool three_active;
    bool three_hold_sent;
    bool three_swipe_sent;
    bool three_tap_candidate;
    bool three_hold_candidate;
    bool three_tapdrag_second_touch;
    bool three_release_pending;
    bool three_have_last;
    int64_t three_down_ms;
    int64_t three_release_pending_ms;
    int32_t three_dx;
    int32_t three_dy;
    uint16_t three_last_x;
    uint16_t three_last_y;
    uint16_t hold_button;
    struct iqs9151_finger_history_entry finger_history[IQS9151_FINGER_HISTORY_SIZE];
    uint8_t finger_history_head;
    uint8_t finger_history_count;
    int32_t cursor_scale_rem_x;
    int32_t cursor_scale_rem_y;
    int32_t scroll_scale_rem_x;
    int32_t scroll_scale_rem_y;
    int32_t scroll_rot_rem_x;
    int32_t scroll_rot_rem_y;
    bool cursor_accel_has_last;
    int64_t cursor_accel_last_ms;
    int32_t cursor_accel_rem_x;
    int32_t cursor_accel_rem_y;
    bool one_finger_strength_active;
    bool one_finger_liftoff_suppress;
    bool one_finger_liftoff_bypass;
    uint16_t one_finger_prev_strength;
    uint16_t one_finger_prev_speed;
};

#ifdef CONFIG_INPUT_IQS9151_TEST
static struct {
    iqs9151_test_event_hook_t hook;
    void *user_data;
} iqs9151_test_hook;
#endif

static int iqs9151_report_key_event(const struct device *dev, uint16_t code,
                                    int32_t value, bool sync, k_timeout_t timeout) {
#ifdef CONFIG_INPUT_IQS9151_TEST
    if (iqs9151_test_hook.hook != NULL) {
        const struct iqs9151_test_event event = {
            .type = IQS9151_TEST_EVENT_KEY,
            .dev = dev,
            .code = code,
            .value = !!value,
            .sync = sync,
            .timeout = timeout,
        };
        iqs9151_test_hook.hook(&event, iqs9151_test_hook.user_data);
        return 0;
    }
#endif
    return input_report_key(dev, code, value, sync, timeout);
}

static int iqs9151_report_rel_event(const struct device *dev, uint16_t code,
                                    int32_t value, bool sync, k_timeout_t timeout) {
#ifdef CONFIG_INPUT_IQS9151_TEST
    if (iqs9151_test_hook.hook != NULL) {
        const struct iqs9151_test_event event = {
            .type = IQS9151_TEST_EVENT_REL,
            .dev = dev,
            .code = code,
            .value = value,
            .sync = sync,
            .timeout = timeout,
        };
        iqs9151_test_hook.hook(&event, iqs9151_test_hook.user_data);
        return 0;
    }
#endif
    return input_report_rel(dev, code, value, sync, timeout);
}

static const uint8_t iqs9151_alp_compensation[] = {
    ALP_COMPENSATION_RX0_0,  ALP_COMPENSATION_RX0_1,  ALP_COMPENSATION_RX1_0,
    ALP_COMPENSATION_RX1_1,  ALP_COMPENSATION_RX2_0,  ALP_COMPENSATION_RX2_1,
    ALP_COMPENSATION_RX3_0,  ALP_COMPENSATION_RX3_1,  ALP_COMPENSATION_RX4_0,
    ALP_COMPENSATION_RX4_1,  ALP_COMPENSATION_RX5_0,  ALP_COMPENSATION_RX5_1,
    ALP_COMPENSATION_RX6_0,  ALP_COMPENSATION_RX6_1,  ALP_COMPENSATION_RX7_0,
    ALP_COMPENSATION_RX7_1,  ALP_COMPENSATION_RX8_0,  ALP_COMPENSATION_RX8_1,
    ALP_COMPENSATION_RX9_0,  ALP_COMPENSATION_RX9_1,  ALP_COMPENSATION_RX10_0,
    ALP_COMPENSATION_RX10_1, ALP_COMPENSATION_RX11_0, ALP_COMPENSATION_RX11_1,
    ALP_COMPENSATION_RX12_0, ALP_COMPENSATION_RX12_1,
};
static const uint8_t iqs9151_main_config[] = {
    MINOR_VERSION,
    MAJOR_VERSION,
    TP_ATI_MULTDIV_L,
    TP_ATI_MULTDIV_H,
    ALP_ATI_COARSE_RX0_L,
    ALP_ATI_COARSE_RX0_H,
    ALP_ATI_COARSE_RX1_L,
    ALP_ATI_COARSE_RX1_H,
    ALP_ATI_COARSE_RX2_L,
    ALP_ATI_COARSE_RX2_H,
    ALP_ATI_COARSE_RX3_L,
    ALP_ATI_COARSE_RX3_H,
    ALP_ATI_COARSE_RX4_L,
    ALP_ATI_COARSE_RX4_H,
    ALP_ATI_COARSE_RX5_L,
    ALP_ATI_COARSE_RX5_H,
    ALP_ATI_COARSE_RX6_L,
    ALP_ATI_COARSE_RX6_H,
    ALP_ATI_COARSE_RX7_L,
    ALP_ATI_COARSE_RX7_H,
    ALP_ATI_COARSE_RX8_L,
    ALP_ATI_COARSE_RX8_H,
    ALP_ATI_COARSE_RX9_L,
    ALP_ATI_COARSE_RX9_H,
    ALP_ATI_COARSE_RX10_L,
    ALP_ATI_COARSE_RX10_H,
    ALP_ATI_COARSE_RX11_L,
    ALP_ATI_COARSE_RX11_H,
    ALP_ATI_COARSE_RX12_L,
    ALP_ATI_COARSE_RX12_H,
    TP_ATI_TARGET_0,
    TP_ATI_TARGET_1,
    ALP_ATI_TARGET_0,
    ALP_ATI_TARGET_1,
    ALP_BASE_TARGET_0,
    ALP_BASE_TARGET_1,
    TP_NEG_DELTA_REATI_0,
    TP_NEG_DELTA_REATI_1,
    TP_POS_DELTA_REATI_0,
    TP_POS_DELTA_REATI_1,
    TP_REF_DRIFT_LIMIT,
    ALP_LTA_DRIFT_LIMIT,
    ACTIVE_MODE_SAMPLING_PERIOD_0,
    ACTIVE_MODE_SAMPLING_PERIOD_1,
    IDLE_TOUCH_MODE_SAMPLING_PERIOD_0,
    IDLE_TOUCH_MODE_SAMPLING_PERIOD_1,
    IDLE_MODE_SAMPLING_PERIOD_0,
    IDLE_MODE_SAMPLING_PERIOD_1,
    LP1_MODE_SAMPLING_PERIOD_0,
    LP1_MODE_SAMPLING_PERIOD_1,
    LP2_MODE_SAMPLING_PERIOD_0,
    LP2_MODE_SAMPLING_PERIOD_1,
    STATIONARY_TOUCH_TIMEOUT_0,
    STATIONARY_TOUCH_TIMEOUT_1,
    IDLE_TOUCH_MODE_TIMEOUT_0,
    IDLE_TOUCH_MODE_TIMEOUT_1,
    IDLE_MODE_TIMEOUT_0,
    IDLE_MODE_TIMEOUT_1,
    LP1_MODE_TIMEOUT_0,
    LP1_MODE_TIMEOUT_1,
    ACTIVE_MODE_TIMEOUT_0,
    ACTIVE_MODE_TIMEOUT_1,
    REATI_RETRY_TIME,
    REF_UPDATE_TIME,
    I2C_TIMEOUT_0,
    I2C_TIMEOUT_1,
    SNAP_TIMEOUT,
    OPEN_TIMING,
    SYSTEM_CONTROL_0,
    SYSTEM_CONTROL_1,
    CONFIG_SETTINGS_0,
    CONFIG_SETTINGS_1,
    OTHER_SETTINGS_0,
    OTHER_SETTINGS_1,
    ALP_SETUP_0,
    ALP_SETUP_1,
    ALP_SETUP_2,
    ALP_SETUP_3,
    ALP_TX_ENABLE_0,
    ALP_TX_ENABLE_1,
    ALP_TX_ENABLE_2,
    ALP_TX_ENABLE_3,
    ALP_TX_ENABLE_4,
    ALP_TX_ENABLE_5,
    TRACKPAD_TOUCH_SET_THRESHOLD,
    TRACKPAD_TOUCH_CLEAR_THRESHOLD,
    ALP_THRESHOLD,
    ALP_AUTOPROX_THRESHOLD,
    ALP_SET_DEBOUNCE,
    ALP_CLEAR_DEBOUNCE,
    SNAP_SET_THRESHOLD,
    SNAP_CLEAR_THRESHOLD,
    ALP_COUNT_BETA_LP1,
    ALP_LTA_BETA_LP1,
    ALP_COUNT_BETA_LP2,
    ALP_LTA_BETA_LP2,
    TP_FRAC,
    TP_PERIOD1,
    TP_PERIOD2,
    ALP_FRAC,
    ALP_PERIOD1,
    ALP_PERIOD2,
    TRACKPAD_HARDWARE_SETTINGS_0,
    TRACKPAD_HARDWARE_SETTINGS_1,
    ALP_HARDWARE_SETTINGS_0,
    ALP_HARDWARE_SETTINGS_1,
    TRACKPAD_SETTINGS_0_0,
    TRACKPAD_SETTINGS_0_1,
    TRACKPAD_SETTINGS_1_0,
    TRACKPAD_SETTINGS_1_1,
    X_RESOLUTION_0,
    X_RESOLUTION_1,
    Y_RESOLUTION_0,
    Y_RESOLUTION_1,
    XY_DYNAMIC_FILTER_BOTTOM_SPEED_0,
    XY_DYNAMIC_FILTER_BOTTOM_SPEED_1,
    XY_DYNAMIC_FILTER_TOP_SPEED_0,
    XY_DYNAMIC_FILTER_TOP_SPEED_1,
    XY_DYNAMIC_FILTER_BOTTOM_BETA,
    XY_DYNAMIC_FILTER_STATIC_FILTER_BETA,
    STATIONARY_TOUCH_MOV_THRESHOLD,
    FINGER_SPLIT_FACTOR,
    X_TRIM_VALUE,
    Y_TRIM_VALUE,
    JITTER_FILTER_DELTA,
    FINGER_CONFIDENCE_THRESHOLD,
};
static const uint8_t iqs9151_rxtx_map[] = {
    RX_TX_MAP_0,  RX_TX_MAP_1,  RX_TX_MAP_2,  RX_TX_MAP_3,  RX_TX_MAP_4,
    RX_TX_MAP_5,  RX_TX_MAP_6,  RX_TX_MAP_7,  RX_TX_MAP_8,  RX_TX_MAP_9,
    RX_TX_MAP_10, RX_TX_MAP_11, RX_TX_MAP_12, RX_TX_MAP_13, RX_TX_MAP_14,
    RX_TX_MAP_15, RX_TX_MAP_16, RX_TX_MAP_17, RX_TX_MAP_18, RX_TX_MAP_19,
    RX_TX_MAP_20, RX_TX_MAP_21, RX_TX_MAP_22, RX_TX_MAP_23, RX_TX_MAP_24,
    RX_TX_MAP_25, RX_TX_MAP_26, RX_TX_MAP_27, RX_TX_MAP_28, RX_TX_MAP_29,
    RX_TX_MAP_30, RX_TX_MAP_31, RX_TX_MAP_32, RX_TX_MAP_33, RX_TX_MAP_34,
    RX_TX_MAP_35, RX_TX_MAP_36, RX_TX_MAP_37, RX_TX_MAP_38, RX_TX_MAP_39,
    RX_TX_MAP_40, RX_TX_MAP_41, RX_TX_MAP_42, RX_TX_MAP_43, RX_TX_MAP_44,
    RX_TX_OPEN,
};
static const uint8_t iqs9151_channel_disable[] = {
    TPCHANNELDISABLE_0,  TPCHANNELDISABLE_1,  TPCHANNELDISABLE_2,
    TPCHANNELDISABLE_3,  TPCHANNELDISABLE_4,  TPCHANNELDISABLE_5,
    TPCHANNELDISABLE_6,  TPCHANNELDISABLE_7,  TPCHANNELDISABLE_8,
    TPCHANNELDISABLE_9,  TPCHANNELDISABLE_10, TPCHANNELDISABLE_11,
    TPCHANNELDISABLE_12, TPCHANNELDISABLE_13, TPCHANNELDISABLE_14,
    TPCHANNELDISABLE_15, TPCHANNELDISABLE_16, TPCHANNELDISABLE_17,
    TPCHANNELDISABLE_18, TPCHANNELDISABLE_19, TPCHANNELDISABLE_20,
    TPCHANNELDISABLE_21, TPCHANNELDISABLE_22, TPCHANNELDISABLE_23,
    TPCHANNELDISABLE_24, TPCHANNELDISABLE_25, TPCHANNELDISABLE_26,
    TPCHANNELDISABLE_27, TPCHANNELDISABLE_28, TPCHANNELDISABLE_29,
    TPCHANNELDISABLE_30, TPCHANNELDISABLE_31, TPCHANNELDISABLE_32,
    TPCHANNELDISABLE_33, TPCHANNELDISABLE_34, TPCHANNELDISABLE_35,
    TPCHANNELDISABLE_36, TPCHANNELDISABLE_37, TPCHANNELDISABLE_38,
    TPCHANNELDISABLE_39, TPCHANNELDISABLE_40, TPCHANNELDISABLE_41,
    TPCHANNELDISABLE_42, TPCHANNELDISABLE_43, TPCHANNELDISABLE_44,
    TPCHANNELDISABLE_45, TPCHANNELDISABLE_46, TPCHANNELDISABLE_47,
    TPCHANNELDISABLE_48, TPCHANNELDISABLE_49, TPCHANNELDISABLE_50,
    TPCHANNELDISABLE_51, TPCHANNELDISABLE_52, TPCHANNELDISABLE_53,
    TPCHANNELDISABLE_54, TPCHANNELDISABLE_55, TPCHANNELDISABLE_56,
    TPCHANNELDISABLE_57, TPCHANNELDISABLE_58, TPCHANNELDISABLE_59,
    TPCHANNELDISABLE_60, TPCHANNELDISABLE_61, TPCHANNELDISABLE_62,
    TPCHANNELDISABLE_63, TPCHANNELDISABLE_64, TPCHANNELDISABLE_65,
    TPCHANNELDISABLE_66, TPCHANNELDISABLE_67, TPCHANNELDISABLE_68,
    TPCHANNELDISABLE_69, TPCHANNELDISABLE_70, TPCHANNELDISABLE_71,
    TPCHANNELDISABLE_72, TPCHANNELDISABLE_73, TPCHANNELDISABLE_74,
    TPCHANNELDISABLE_75, TPCHANNELDISABLE_76, TPCHANNELDISABLE_77,
    TPCHANNELDISABLE_78, TPCHANNELDISABLE_79, TPCHANNELDISABLE_80,
    TPCHANNELDISABLE_81, TPCHANNELDISABLE_82, TPCHANNELDISABLE_83,
    TPCHANNELDISABLE_84, TPCHANNELDISABLE_85, TPCHANNELDISABLE_86,
    TPCHANNELDISABLE_87,
};
static const uint8_t iqs9151_snap_enable[] = {
    SNAPCHANNELENABLE_0,  SNAPCHANNELENABLE_1,  SNAPCHANNELENABLE_2,
    SNAPCHANNELENABLE_3,  SNAPCHANNELENABLE_4,  SNAPCHANNELENABLE_5,
    SNAPCHANNELENABLE_6,  SNAPCHANNELENABLE_7,  SNAPCHANNELENABLE_8,
    SNAPCHANNELENABLE_9,  SNAPCHANNELENABLE_10, SNAPCHANNELENABLE_11,
    SNAPCHANNELENABLE_12, SNAPCHANNELENABLE_13, SNAPCHANNELENABLE_14,
    SNAPCHANNELENABLE_15, SNAPCHANNELENABLE_16, SNAPCHANNELENABLE_17,
    SNAPCHANNELENABLE_18, SNAPCHANNELENABLE_19, SNAPCHANNELENABLE_20,
    SNAPCHANNELENABLE_21, SNAPCHANNELENABLE_22, SNAPCHANNELENABLE_23,
    SNAPCHANNELENABLE_24, SNAPCHANNELENABLE_25, SNAPCHANNELENABLE_26,
    SNAPCHANNELENABLE_27, SNAPCHANNELENABLE_28, SNAPCHANNELENABLE_29,
    SNAPCHANNELENABLE_30, SNAPCHANNELENABLE_31, SNAPCHANNELENABLE_32,
    SNAPCHANNELENABLE_33, SNAPCHANNELENABLE_34, SNAPCHANNELENABLE_35,
    SNAPCHANNELENABLE_36, SNAPCHANNELENABLE_37, SNAPCHANNELENABLE_38,
    SNAPCHANNELENABLE_39, SNAPCHANNELENABLE_40, SNAPCHANNELENABLE_41,
    SNAPCHANNELENABLE_42, SNAPCHANNELENABLE_43, SNAPCHANNELENABLE_44,
    SNAPCHANNELENABLE_45, SNAPCHANNELENABLE_46, SNAPCHANNELENABLE_47,
    SNAPCHANNELENABLE_48, SNAPCHANNELENABLE_49, SNAPCHANNELENABLE_50,
    SNAPCHANNELENABLE_51, SNAPCHANNELENABLE_52, SNAPCHANNELENABLE_53,
    SNAPCHANNELENABLE_54, SNAPCHANNELENABLE_55, SNAPCHANNELENABLE_56,
    SNAPCHANNELENABLE_57, SNAPCHANNELENABLE_58, SNAPCHANNELENABLE_59,
    SNAPCHANNELENABLE_60, SNAPCHANNELENABLE_61, SNAPCHANNELENABLE_62,
    SNAPCHANNELENABLE_63, SNAPCHANNELENABLE_64, SNAPCHANNELENABLE_65,
    SNAPCHANNELENABLE_66, SNAPCHANNELENABLE_67, SNAPCHANNELENABLE_68,
    SNAPCHANNELENABLE_69, SNAPCHANNELENABLE_70, SNAPCHANNELENABLE_71,
    SNAPCHANNELENABLE_72, SNAPCHANNELENABLE_73, SNAPCHANNELENABLE_74,
    SNAPCHANNELENABLE_75, SNAPCHANNELENABLE_76, SNAPCHANNELENABLE_77,
    SNAPCHANNELENABLE_78, SNAPCHANNELENABLE_79, SNAPCHANNELENABLE_80,
    SNAPCHANNELENABLE_81, SNAPCHANNELENABLE_82, SNAPCHANNELENABLE_83,
    SNAPCHANNELENABLE_84, SNAPCHANNELENABLE_85, SNAPCHANNELENABLE_86,
    SNAPCHANNELENABLE_87,
};
/* Quarter-wave sine table in Q14 (0..90 deg, 16384 = 1.0) for integer rotation. */
static const int16_t iqs9151_sin_q14[91] = {
    0,     286,   572,   857,   1143,  1428,  1713,  1997,  2280,  2563,
    2845,  3126,  3406,  3686,  3964,  4240,  4516,  4790,  5063,  5334,
    5604,  5872,  6138,  6402,  6664,  6924,  7182,  7438,  7692,  7943,
    8192,  8438,  8682,  8923,  9162,  9397,  9630,  9860,  10087, 10311,
    10531, 10749, 10963, 11174, 11381, 11585, 11786, 11982, 12176, 12365,
    12551, 12733, 12911, 13085, 13255, 13421, 13583, 13741, 13894, 14044,
    14189, 14330, 14466, 14598, 14726, 14849, 14968, 15082, 15191, 15296,
    15396, 15491, 15582, 15668, 15749, 15826, 15897, 15964, 16026, 16083,
    16135, 16182, 16225, 16262, 16294, 16322, 16344, 16362, 16374, 16382,
    16384,
};

static void iqs9151_sincos_q14(int16_t deg, int32_t *sin_out, int32_t *cos_out) {
    int32_t a = deg % 360;
    if (a < 0) {
        a += 360;
    }

    if (a <= 90) {
        *sin_out = iqs9151_sin_q14[a];
        *cos_out = iqs9151_sin_q14[90 - a];
    } else if (a <= 180) {
        *sin_out = iqs9151_sin_q14[180 - a];
        *cos_out = -iqs9151_sin_q14[a - 90];
    } else if (a <= 270) {
        *sin_out = -iqs9151_sin_q14[a - 180];
        *cos_out = -iqs9151_sin_q14[270 - a];
    } else {
        *sin_out = -iqs9151_sin_q14[360 - a];
        *cos_out = iqs9151_sin_q14[a - 270];
    }
}

static int64_t iqs9151_abs64(int64_t value) {
    return (value < 0) ? -value : value;
}

static void iqs9151_rotate_xy_q14(int32_t in_x, int32_t in_y, int16_t rotation_deg,
                                  int32_t *rem_x, int32_t *rem_y,
                                  int16_t *out_x, int16_t *out_y) {
    if (rotation_deg == 0 && *rem_x == 0 && *rem_y == 0) {
        *out_x = (int16_t)CLAMP(in_x, INT16_MIN, INT16_MAX);
        *out_y = (int16_t)CLAMP(in_y, INT16_MIN, INT16_MAX);
        return;
    }

    const int64_t denom = 16384LL;
    int32_t s = 0;
    int32_t c = 16384;
    if (rotation_deg != 0) {
        iqs9151_sincos_q14(rotation_deg, &s, &c);
    }

    int64_t rx = (int64_t)in_x * c - (int64_t)in_y * s + *rem_x;
    int64_t ry = (int64_t)in_x * s + (int64_t)in_y * c + *rem_y;

    int64_t qx = rx / denom;
    int64_t qy = ry / denom;
    *rem_x = (int32_t)(rx - qx * denom);
    *rem_y = (int32_t)(ry - qy * denom);

    *out_x = (int16_t)CLAMP(qx, INT16_MIN, INT16_MAX);
    *out_y = (int16_t)CLAMP(qy, INT16_MIN, INT16_MAX);
}

static enum iqs9151_scroll_snap_axis iqs9151_detect_scroll_snap_axis(
    int32_t raw_dx, int32_t raw_dy,
    const struct iqs9151_runtime_config *rt) {
    if (!rt->scroll_snap_enable || !rt->scroll_h_enable || !rt->scroll_v_enable) {
        return IQS9151_SCROLL_SNAP_NONE;
    }

    int32_t s = 0;
    int32_t c = 16384;
    if (rt->rotation_deg != 0) {
        iqs9151_sincos_q14(rt->rotation_deg, &s, &c);
    }

    const int64_t rot_dx = (int64_t)raw_dx * c - (int64_t)raw_dy * s;
    const int64_t rot_dy = (int64_t)raw_dx * s + (int64_t)raw_dy * c;
    const int64_t abs_rx = iqs9151_abs64(rot_dx);
    const int64_t abs_ry = iqs9151_abs64(rot_dy);

    if (abs_rx == 0 && abs_ry == 0) {
        return IQS9151_SCROLL_SNAP_NONE;
    }

    const uint8_t angle = (uint8_t)CLAMP(rt->scroll_snap_angle_deg, 1U, 45U);
    const int64_t sin_th = iqs9151_sin_q14[angle];
    const int64_t cos_th = iqs9151_sin_q14[90U - angle];

    if (abs_ry >= abs_rx) {
        if (abs_rx * cos_th <= abs_ry * sin_th) {
            return IQS9151_SCROLL_SNAP_Y;
        }
    } else {
        if (abs_ry * cos_th <= abs_rx * sin_th) {
            return IQS9151_SCROLL_SNAP_X;
        }
    }

    return IQS9151_SCROLL_SNAP_NONE;
}

static uint32_t iqs9151_isqrt64(uint64_t n) {
    uint64_t res = 0ULL;
    uint64_t bit = 1ULL << 62;

    while (bit > n) {
        bit >>= 2;
    }
    while (bit != 0ULL) {
        if (n >= res + bit) {
            n -= res + bit;
            res = (res >> 1) + bit;
        } else {
            res >>= 1;
        }
        bit >>= 2;
    }
    return (uint32_t)res;
}

static void iqs9151_cursor_accel_reset(struct iqs9151_data *data) {
    data->cursor_accel_has_last = false;
    data->cursor_accel_last_ms = 0;
    data->cursor_accel_rem_x = 0;
    data->cursor_accel_rem_y = 0;
}

static uint32_t iqs9151_eval_cursor_accel_gain_pct(int32_t dx, int32_t dy, uint32_t dt_ms,
                                                   const struct iqs9151_runtime_config *rt) {
    const uint64_t sq_q8 =
        ((uint64_t)((int64_t)dx * (int64_t)dx + (int64_t)dy * (int64_t)dy)) << 8;
    const uint32_t dist_q4 = iqs9151_isqrt64(sq_q8);
    const uint32_t speed_q4 = (uint32_t)(((uint64_t)dist_q4 * 10ULL) / (uint64_t)dt_ms);
    const uint32_t min_q4 = (uint32_t)rt->cursor_accel_min_speed << 4;
    const uint32_t max_q4 = (uint32_t)rt->cursor_accel_max_speed << 4;

    if (speed_q4 <= min_q4) {
        return (uint32_t)CLAMP(rt->cursor_accel_min_pct, 10, 300);
    }
    if (max_q4 <= min_q4 || speed_q4 >= max_q4) {
        return (uint32_t)CLAMP(rt->cursor_accel_max_pct, 10, 300);
    }

    /* Smoothstep s(t) = t^2 * (3 - 2t) in Q12 fixed point [0..4096] for C1 continuity. */
    const uint32_t t = (uint32_t)(((uint64_t)(speed_q4 - min_q4) << 12) / (uint64_t)(max_q4 - min_q4));
    const uint64_t t2 = ((uint64_t)t * (uint64_t)t) >> 12;
    const uint32_t s = (uint32_t)((t2 * (uint64_t)(3U * 4096U - 2U * t)) >> 12);
    const int32_t min_pct = CLAMP(rt->cursor_accel_min_pct, 10, 300);
    const int32_t max_pct = CLAMP(rt->cursor_accel_max_pct, 10, 300);
    const int32_t delta_pct = max_pct - min_pct;
    const int32_t gain = min_pct + (int32_t)(((int64_t)delta_pct * (int64_t)s + 2048LL) >> 12);
    return (uint32_t)CLAMP(gain, 10, 300);
}

static void iqs9151_apply_cursor_accel(struct iqs9151_data *data, int32_t dx, int32_t dy,
                                       int64_t now_ms, int32_t *out_dx, int32_t *out_dy) {
    struct iqs9151_runtime_config rt;
    iqs9151_get_runtime_config(&rt);

    if (!rt.cursor_accel_enable) {
        *out_dx = dx;
        *out_dy = dy;
        return;
    }

    uint32_t dt_ms = 10U;
    if (data->cursor_accel_has_last) {
        int64_t diff = now_ms - data->cursor_accel_last_ms;
        if (diff > 0) {
            dt_ms = (uint32_t)CLAMP(diff, 5LL, 50LL);
        }
    }
    data->cursor_accel_has_last = true;
    data->cursor_accel_last_ms = now_ms;

    if (dx == 0 && dy == 0) {
        *out_dx = 0;
        *out_dy = 0;
        return;
    }

    const uint32_t gain_pct = iqs9151_eval_cursor_accel_gain_pct(dx, dy, dt_ms, &rt);
    const int64_t num_x = (int64_t)dx * (int64_t)gain_pct + (int64_t)data->cursor_accel_rem_x;
    const int64_t num_y = (int64_t)dy * (int64_t)gain_pct + (int64_t)data->cursor_accel_rem_y;
    const int64_t qx = num_x / 100LL;
    const int64_t qy = num_y / 100LL;

    data->cursor_accel_rem_x = (int32_t)(num_x - qx * 100LL);
    data->cursor_accel_rem_y = (int32_t)(num_y - qy * 100LL);

    *out_dx = (int32_t)CLAMP(qx, INT16_MIN, INT16_MAX);
    *out_dy = (int32_t)CLAMP(qy, INT16_MIN, INT16_MAX);
}

static void iqs9151_transform_xy(int32_t in_x, int32_t in_y, int16_t rotation_deg,
                                 int16_t speed_pct, bool inv_x, bool inv_y,
                                 int32_t *rem_x, int32_t *rem_y,
                                 int16_t *out_x, int16_t *out_y) {
    if (rotation_deg == 0 && speed_pct == 100 && *rem_x == 0 && *rem_y == 0) {
        int32_t x = inv_x ? -in_x : in_x;
        int32_t y = inv_y ? -in_y : in_y;
        *out_x = (int16_t)CLAMP(x, INT16_MIN, INT16_MAX);
        *out_y = (int16_t)CLAMP(y, INT16_MIN, INT16_MAX);
        return;
    }

    const int64_t denom = 16384LL * 100LL;
    int32_t s = 0;
    int32_t c = 16384;
    if (rotation_deg != 0) {
        iqs9151_sincos_q14(rotation_deg, &s, &c);
    }

    int64_t rx = ((int64_t)in_x * c - (int64_t)in_y * s) * (int64_t)speed_pct;
    int64_t ry = ((int64_t)in_x * s + (int64_t)in_y * c) * (int64_t)speed_pct;

    if (inv_x) {
        rx = -rx;
    }
    if (inv_y) {
        ry = -ry;
    }

    rx += *rem_x;
    ry += *rem_y;

    int64_t qx = rx / denom;
    int64_t qy = ry / denom;
    *rem_x = (int32_t)(rx - qx * denom);
    *rem_y = (int32_t)(ry - qy * denom);

    *out_x = (int16_t)CLAMP(qx, INT16_MIN, INT16_MAX);
    *out_y = (int16_t)CLAMP(qy, INT16_MIN, INT16_MAX);
}

static void iqs9151_build_scroll_inertia_params(const struct iqs9151_runtime_config *rt,
                                                struct iqs9151_inertia_params *params,
                                                struct iqs9151_inertia_gate_params *gate) {
    if (params != NULL) {
        *params = (struct iqs9151_inertia_params){
            .interval_ms = SCROLL_INERTIA_INTERVAL_MS,
            .max_duration_ms = SCROLL_INERTIA_MAX_DURATION_MS,
            .decay_num = rt->scroll_inertia_decay,
            .decay_den = SCROLL_INERTIA_DECAY_DEN,
            .fp_shift = INERTIA_FP_SHIFT,
            .start_threshold = SCROLL_INERTIA_START_THRESHOLD,
            .min_velocity = SCROLL_INERTIA_MIN_VELOCITY,
            .ema_alpha = SCROLL_EMA_ALPHA,
        };
    }
    if (gate != NULL) {
        *gate = (struct iqs9151_inertia_gate_params){
            .recent_window_ms = rt->scroll_inertia_recent_window_ms,
            .stale_gap_ms = rt->scroll_inertia_stale_gap_ms,
            .min_samples = rt->scroll_inertia_min_samples,
            .min_avg_speed = rt->scroll_inertia_min_avg_speed,
        };
    }
}

static void iqs9151_build_cursor_inertia_params(const struct iqs9151_runtime_config *rt,
                                                struct iqs9151_inertia_params *params,
                                                struct iqs9151_inertia_gate_params *gate) {
    if (params != NULL) {
        *params = (struct iqs9151_inertia_params){
            .interval_ms = CURSOR_INERTIA_INTERVAL_MS,
            .max_duration_ms = CURSOR_INERTIA_MAX_DURATION_MS,
            .decay_num = rt->cursor_inertia_decay,
            .decay_den = CURSOR_INERTIA_DECAY_DEN,
            .fp_shift = INERTIA_FP_SHIFT,
            .start_threshold = CURSOR_INERTIA_START_THRESHOLD,
            .min_velocity = CURSOR_INERTIA_MIN_VELOCITY,
            .ema_alpha = CURSOR_EMA_ALPHA,
        };
    }
    if (gate != NULL) {
        *gate = (struct iqs9151_inertia_gate_params){
            .recent_window_ms = rt->cursor_inertia_recent_window_ms,
            .stale_gap_ms = rt->cursor_inertia_stale_gap_ms,
            .min_samples = rt->cursor_inertia_min_samples,
            .min_avg_speed = rt->cursor_inertia_min_avg_speed,
        };
    }
}

static void iqs9151_emit_cursor_rel(struct iqs9151_data *data, const struct device *dev,
                                    int32_t dx, int32_t dy, bool emit_zero_pair) {
    struct iqs9151_runtime_config rt;
    iqs9151_get_runtime_config(&rt);

    int16_t out_x = 0;
    int16_t out_y = 0;
    iqs9151_transform_xy(dx, dy, rt.rotation_deg, rt.cursor_speed_pct,
                         rt.cursor_invert_x, rt.cursor_invert_y,
                         &data->cursor_scale_rem_x, &data->cursor_scale_rem_y,
                         &out_x, &out_y);

    if (emit_zero_pair) {
        iqs9151_report_rel_event(dev, INPUT_REL_X, out_x, false, K_NO_WAIT);
        iqs9151_report_rel_event(dev, INPUT_REL_Y, out_y, true, K_NO_WAIT);
        return;
    }

    const bool have_x = out_x != 0;
    const bool have_y = out_y != 0;
    if (have_x) {
        iqs9151_report_rel_event(dev, INPUT_REL_X, out_x, !have_y, K_NO_WAIT);
    }
    if (have_y) {
        iqs9151_report_rel_event(dev, INPUT_REL_Y, out_y, true, K_NO_WAIT);
    }
}

static void iqs9151_emit_scroll_rel(struct iqs9151_data *data, const struct device *dev,
                                    int32_t dx, int32_t dy) {
    struct iqs9151_runtime_config rt;
    iqs9151_get_runtime_config(&rt);

    int16_t out_x = 0;
    int16_t out_y = 0;
    /* Scroll deltas are already rotated & axis-snapped in iqs9151_two_finger_update(). */
    iqs9151_transform_xy(dx, dy, 0, rt.scroll_speed_pct,
                         rt.scroll_invert_x, rt.scroll_invert_y,
                         &data->scroll_scale_rem_x, &data->scroll_scale_rem_y,
                         &out_x, &out_y);

    const bool have_x = out_x != 0;
    const bool have_y = out_y != 0;
    if (have_x) {
        iqs9151_report_rel_event(dev, INPUT_REL_HWHEEL, (int16_t)(-out_x), !have_y, K_NO_WAIT);
    }
    if (have_y) {
        iqs9151_report_rel_event(dev, INPUT_REL_WHEEL, out_y, true, K_NO_WAIT);
    }
}

static int iqs9151_i2c_write(const struct iqs9151_config *cfg, uint16_t reg, const uint8_t *buf, size_t len) {
    uint8_t tx[2 + IQS9151_I2C_CHUNK_SIZE];

    if (len > (sizeof(tx) - 2)) {
        return -EINVAL;
    }

    sys_put_le16(reg, tx);
    memcpy(&tx[2], buf, len);
    return i2c_write_dt(&cfg->i2c, tx, len + 2);
}

static int iqs9151_i2c_read(const struct iqs9151_config *cfg, uint16_t reg, uint8_t *buf, size_t len) {
    uint8_t addr_buf[2];

    sys_put_le16(reg, addr_buf);
    return i2c_write_read_dt(&cfg->i2c, addr_buf, sizeof(addr_buf), buf, len);
}

static int iqs9151_write_u16(const struct iqs9151_config *cfg, uint16_t reg, uint16_t value) {
    uint8_t buf[2];

    sys_put_le16(value, buf);
    return iqs9151_i2c_write(cfg, reg, buf, sizeof(buf));
}

static int iqs9151_read_u16(const struct iqs9151_config *cfg, uint16_t reg, uint16_t *value) {
    uint8_t buf[2];
    int ret = iqs9151_i2c_read(cfg, reg, buf, sizeof(buf));

    if (ret != 0) {
        return ret;
    }

    *value = sys_get_le16(buf);
    return 0;
}

static int iqs9151_update_bits_u16(const struct iqs9151_config *cfg, uint16_t reg,
                                   uint16_t mask, uint16_t value) {
    uint16_t current;
    int ret = iqs9151_read_u16(cfg, reg, &current);

    if (ret != 0) {
        return ret;
    }

    current = (uint16_t)((current & ~mask) | (value & mask));
    return iqs9151_write_u16(cfg, reg, current);
}

static void iqs9151_wait_for_ready(const struct device *dev, uint16_t timeout_ms) {
    const struct iqs9151_config *cfg = dev->config;
    uint16_t elapsed = 0;

    while (!gpio_pin_get_dt(&cfg->irq_gpio) && elapsed < timeout_ms) {
        k_sleep(K_MSEC(1));
        elapsed++;
    }

    if (elapsed >= timeout_ms) {
        LOG_WRN("RDY timeout after %dms", timeout_ms);
    }
    LOG_DBG("IRQGPIO=%d,TIME=%dms", gpio_pin_get_dt(&cfg->irq_gpio), elapsed);
}

static int iqs9151_write_chunks(const struct device *dev, const struct iqs9151_config *cfg
                                    , uint16_t start_reg, const uint8_t *buf, size_t len) {
    size_t offset = 0U;

    while (offset < len) {
        const size_t chunk_len = MIN(IQS9151_I2C_CHUNK_SIZE, len - offset);
        
        iqs9151_wait_for_ready(dev, 200);

        const int ret = iqs9151_i2c_write(cfg, start_reg + offset, buf + offset, chunk_len);
        if (ret != 0) {
            return ret;
        }
        offset += chunk_len;
    }
    return 0;
}

static int iqs9151_check_product_number(const struct device *dev) {
    const struct iqs9151_config *cfg = dev->config;
    uint8_t product[2];
    int ret;
    
    ret = iqs9151_i2c_read(cfg, IQS9151_ADDR_PRODUCT_NUMBER, product, sizeof(product));
    if (ret != 0) {
        return ret;
    }

    uint16_t product_num = sys_get_le16(product);
    if (ret == 0 && product_num != IQS9151_PRODUCT_NUMBER) {
        LOG_ERR("unexpected product number 0x%04x", product_num);
        return -ENODEV;
    }

    LOG_DBG("product number 0x%04x", product_num);
    return ret;
}

static void iqs9151_parse_frame(const uint8_t *raw, struct iqs9151_frame *frame) {
    frame->rel_x = (int16_t)sys_get_le16(&raw[0]);
    frame->rel_y = (int16_t)sys_get_le16(&raw[2]);
    frame->info_flags = sys_get_le16(&raw[12]);
    frame->trackpad_flags = sys_get_le16(&raw[14]);
    frame->finger_count =
        (uint8_t)(frame->trackpad_flags & IQS9151_TP_FINGER_COUNT_MASK);
    frame->finger1_x = sys_get_le16(&raw[16]);
    frame->finger1_y = sys_get_le16(&raw[18]);
    frame->finger1_strength = sys_get_le16(&raw[20]);
    frame->finger1_area = sys_get_le16(&raw[22]);
    frame->finger2_x = sys_get_le16(&raw[24]);
    frame->finger2_y = sys_get_le16(&raw[26]);
}

static bool iqs9151_finger1_valid(const struct iqs9151_frame *frame) {
    const bool finger1_confident =
        (frame->trackpad_flags & IQS9151_TP_FINGER1_CONFIDENCE) != 0U;
    const bool finger1_coord_valid =
        (frame->finger1_x != UINT16_MAX) && (frame->finger1_y != UINT16_MAX);

    return finger1_confident && finger1_coord_valid;
}

static bool iqs9151_finger2_valid(const struct iqs9151_frame *frame) {
    const bool finger2_confident =
        (frame->trackpad_flags & IQS9151_TP_FINGER2_CONFIDENCE) != 0U;
    const bool finger2_coord_valid =
        (frame->finger2_x != UINT16_MAX) && (frame->finger2_y != UINT16_MAX);

    return finger2_confident && finger2_coord_valid;
}

static void iqs9151_update_prev_frame(struct iqs9151_data *data,
                                      const struct iqs9151_frame *frame,
                                      const struct iqs9151_frame *prev_frame) {
    data->prev_frame = *frame;

    if (frame->finger_count == 0U) {
        data->prev_frame.finger1_x = 0;
        data->prev_frame.finger1_y = 0;
        data->prev_frame.finger2_x = 0;
        data->prev_frame.finger2_y = 0;
        return;
    }

    if (!iqs9151_finger1_valid(frame)) {
        data->prev_frame.finger1_x = prev_frame->finger1_x;
        data->prev_frame.finger1_y = prev_frame->finger1_y;
    }

    if (frame->finger_count < 2U) {
        data->prev_frame.finger2_x = 0;
        data->prev_frame.finger2_y = 0;
        return;
    }

    if (!iqs9151_finger2_valid(frame)) {
        data->prev_frame.finger2_x = prev_frame->finger2_x;
        data->prev_frame.finger2_y = prev_frame->finger2_y;
    }
}

static int32_t iqs9151_abs32(int32_t value) {
    return (value < 0) ? -value : value;
}

static void iqs9151_ema_reset(int32_t *ema_x_fp, int32_t *ema_y_fp) {
    *ema_x_fp = 0;
    *ema_y_fp = 0;
}

static void iqs9151_ema_update(int32_t *ema_x_fp, int32_t *ema_y_fp,
                               int16_t sample_x, int16_t sample_y, uint16_t alpha) {
    const int32_t sample_x_fp = ((int32_t)sample_x) << EMA_FP_SHIFT;
    const int32_t sample_y_fp = ((int32_t)sample_y) << EMA_FP_SHIFT;
    const int32_t inv_alpha = (int32_t)(EMA_ALPHA_DEN - alpha);

    *ema_x_fp =
        ((*ema_x_fp * (int32_t)alpha) + (sample_x_fp * inv_alpha)) >> EMA_FP_SHIFT;
    *ema_y_fp =
        ((*ema_y_fp * (int32_t)alpha) + (sample_y_fp * inv_alpha)) >> EMA_FP_SHIFT;
}

static void iqs9151_motion_history_reset(struct iqs9151_motion_history *history) {
    memset(history, 0, sizeof(*history));
}

static void iqs9151_motion_history_push(struct iqs9151_motion_history *history,
                                        int16_t sample_x, int16_t sample_y,
                                        int64_t now_ms) {
    struct iqs9151_motion_sample *entry;

    if (sample_x == 0 && sample_y == 0) {
        return;
    }

    entry = &history->samples[history->head];
    entry->ms = now_ms;
    entry->x = sample_x;
    entry->y = sample_y;

    history->head =
        (uint8_t)((history->head + 1U) % IQS9151_INERTIA_MOTION_HISTORY_SIZE);
    if (history->count < IQS9151_INERTIA_MOTION_HISTORY_SIZE) {
        history->count++;
    }
}

static bool iqs9151_inertia_seed_from_history(
    const struct iqs9151_motion_history *history,
    const struct iqs9151_inertia_params *params,
    const struct iqs9151_inertia_gate_params *gate,
    int64_t now_ms,
    int32_t *seed_vx_fp,
    int32_t *seed_vy_fp) {
    struct iqs9151_motion_sample recent[IQS9151_INERTIA_MOTION_HISTORY_SIZE];
    uint8_t recent_count = 0U;
    int32_t total_x = 0;
    int32_t total_y = 0;
    int64_t latest_ms;
    int64_t earliest_ms;
    int64_t span_ms;
    int32_t avg_speed;
    int32_t dominant_total;
    uint8_t consistent_count = 0U;

    for (uint8_t i = 0U; i < history->count; i++) {
        const uint8_t idx =
            (uint8_t)((history->head + IQS9151_INERTIA_MOTION_HISTORY_SIZE - 1U - i) %
                      IQS9151_INERTIA_MOTION_HISTORY_SIZE);
        const struct iqs9151_motion_sample *entry = &history->samples[idx];
        const int64_t elapsed_ms = now_ms - entry->ms;

        if (elapsed_ms > gate->recent_window_ms) {
            break;
        }

        recent[recent_count++] = *entry;
    }

    if (recent_count < gate->min_samples) {
        return false;
    }

    latest_ms = recent[0].ms;
    if ((now_ms - latest_ms) > gate->stale_gap_ms) {
        return false;
    }

    earliest_ms = recent[recent_count - 1U].ms;
    for (uint8_t i = 0U; i < recent_count; i++) {
        total_x += recent[i].x;
        total_y += recent[i].y;
    }

    if (total_x == 0 && total_y == 0) {
        return false;
    }

    if (iqs9151_abs32(total_x) >= iqs9151_abs32(total_y)) {
        dominant_total = total_x;
        for (uint8_t i = 0U; i < recent_count; i++) {
            if ((recent[i].x > 0 && dominant_total > 0) ||
                (recent[i].x < 0 && dominant_total < 0)) {
                consistent_count++;
            }
        }
    } else {
        dominant_total = total_y;
        for (uint8_t i = 0U; i < recent_count; i++) {
            if ((recent[i].y > 0 && dominant_total > 0) ||
                (recent[i].y < 0 && dominant_total < 0)) {
                consistent_count++;
            }
        }
    }

    if (consistent_count < gate->min_samples) {
        return false;
    }

    span_ms = latest_ms - earliest_ms;
    if (span_ms < params->interval_ms) {
        span_ms = params->interval_ms;
    }

    avg_speed = (int32_t)(((int64_t)(iqs9151_abs32(total_x) + iqs9151_abs32(total_y)) *
                           params->interval_ms) /
                          span_ms);
    if (avg_speed < gate->min_avg_speed) {
        return false;
    }

    *seed_vx_fp = (int32_t)((((int64_t)total_x * params->interval_ms) << params->fp_shift) /
                            span_ms);
    *seed_vy_fp = (int32_t)((((int64_t)total_y * params->interval_ms) << params->fp_shift) /
                            span_ms);
    return true;
}

static void iqs9151_inertia_state_reset(struct iqs9151_inertia_state *state) {
    state->active = false;
    state->vx_fp = 0;
    state->vy_fp = 0;
    state->accum_x_fp = 0;
    state->accum_y_fp = 0;
    state->last_ms = 0;
    state->elapsed_ms = 0U;
}

static void iqs9151_inertia_cancel(struct iqs9151_inertia_state *state,
                                   struct k_work_delayable *work) {
    iqs9151_inertia_state_reset(state);
    k_work_cancel_delayable(work);
}

static bool iqs9151_is_drag_locked(const struct iqs9151_data *data) {
    return data->drag_lock_button != 0U;
}

static uint16_t iqs9151_drag_lock_timeout_ms(const struct iqs9151_data *data,
                                             const struct iqs9151_runtime_config *rt) {
    switch (data->drag_lock_button) {
    case INPUT_BTN_0:
        return rt->tap_drag_1f_lock_timeout_ms;
    case INPUT_BTN_1:
        return rt->tap_drag_2f_lock_timeout_ms;
    case INPUT_BTN_2:
        return rt->tap_drag_3f_lock_timeout_ms;
    default:
        return 0U;
    }
}

static void iqs9151_clear_drag_lock(struct iqs9151_data *data) {
    data->drag_lock_button = 0U;
    (void)k_work_cancel_delayable(&data->drag_lock_timeout_work);
}

static void iqs9151_release_hold(struct iqs9151_data *data, const struct device *dev) {
    iqs9151_clear_drag_lock(data);
    if (data->hold_button == 0U) {
        return;
    }

    iqs9151_report_key_event(dev, data->hold_button, false, true, K_NO_WAIT);
    data->hold_button = 0U;
}

static void iqs9151_release_drag_lock(struct iqs9151_data *data, const struct device *dev) {
    iqs9151_inertia_cancel(&data->inertia_cursor, &data->inertia_cursor_work);
    iqs9151_release_hold(data, dev);
}

static void iqs9151_update_drag_lock_timeout(struct iqs9151_data *data,
                                             uint8_t finger_count) {
    if (!iqs9151_is_drag_locked(data)) {
        (void)k_work_cancel_delayable(&data->drag_lock_timeout_work);
        return;
    }

    struct iqs9151_runtime_config rt;
    iqs9151_get_runtime_config(&rt);
    const uint16_t timeout_ms = iqs9151_drag_lock_timeout_ms(data, &rt);
    if (finger_count > 0U || data->inertia_cursor.active ||
        data->inertia_scroll.active || timeout_ms == 0U) {
        (void)k_work_cancel_delayable(&data->drag_lock_timeout_work);
        return;
    }

    k_work_reschedule(&data->drag_lock_timeout_work, K_MSEC(timeout_ms));
}

static void iqs9151_clear_one_finger_click_pending(struct iqs9151_data *data) {
    data->one_finger_click_pending = false;
    data->one_finger_click_pending_ms = 0;
}

static void iqs9151_clear_two_finger_click_pending(struct iqs9151_data *data) {
    data->two_finger_click_pending = false;
    data->two_finger_click_pending_ms = 0;
}

static void iqs9151_clear_three_finger_click_pending(struct iqs9151_data *data) {
    data->three_finger_click_pending = false;
    data->three_finger_click_pending_ms = 0;
}

static void iqs9151_reset_finger_history(struct iqs9151_data *data) {
    memset(data->finger_history, 0, sizeof(data->finger_history));
    data->finger_history_head = 0U;
    data->finger_history_count = 0U;
}

static void iqs9151_push_finger_history(struct iqs9151_data *data,
                                        uint8_t finger_count,
                                        int64_t now_ms) {
    struct iqs9151_finger_history_entry *entry =
        &data->finger_history[data->finger_history_head];

    entry->ms = now_ms;
    entry->finger_count = finger_count;

    data->finger_history_head =
        (uint8_t)((data->finger_history_head + 1U) % IQS9151_FINGER_HISTORY_SIZE);
    if (data->finger_history_count < IQS9151_FINGER_HISTORY_SIZE) {
        data->finger_history_count++;
    }
}

static bool iqs9151_has_recent_finger_count(const struct iqs9151_data *data,
                                            uint8_t finger_count,
                                            int64_t now_ms,
                                            int32_t window_ms) {
    for (uint8_t i = 0U; i < data->finger_history_count; i++) {
        const uint8_t idx =
            (uint8_t)((data->finger_history_head + IQS9151_FINGER_HISTORY_SIZE - 1U - i) %
                      IQS9151_FINGER_HISTORY_SIZE);
        const struct iqs9151_finger_history_entry *entry = &data->finger_history[idx];
        const int64_t elapsed_ms = now_ms - entry->ms;

        if (elapsed_ms > window_ms) {
            break;
        }
        if (entry->finger_count == finger_count) {
            return true;
        }
    }

    return false;
}

static bool iqs9151_try_tap_hold_emit(struct iqs9151_data *data,
                                      const struct device *dev) {
    if (data->hold_button == 0U) {
        return true;
    }

    /*
     * Hold is latched until another Tap/Hold condition is recognized.
     * In that case, release the current hold and suppress the new event.
     */
    iqs9151_release_hold(data, dev);
    return false;
}

static bool iqs9151_emit_click(struct iqs9151_data *data,
                               const struct device *dev,
                               uint16_t button) {
    if (!iqs9151_try_tap_hold_emit(data, dev)) {
        return false;
    }

    iqs9151_report_key_event(dev, button, true, true, K_FOREVER);
    iqs9151_report_key_event(dev, button, false, true, K_FOREVER);
    return true;
}

static bool iqs9151_emit_hold_press(struct iqs9151_data *data,
                                    const struct device *dev,
                                    uint16_t button) {
    if (!iqs9151_try_tap_hold_emit(data, dev)) {
        return false;
    }

    iqs9151_report_key_event(dev, button, true, true, K_FOREVER);
    data->hold_button = button;
    return true;
}

static bool iqs9151_get_finger1_xy(const struct iqs9151_frame *frame,
                                   const struct iqs9151_frame *prev_frame,
                                   uint16_t *x, uint16_t *y) {
    if (iqs9151_finger1_valid(frame)) {
        *x = frame->finger1_x;
        *y = frame->finger1_y;
        return true;
    }

    if (iqs9151_finger1_valid(prev_frame)) {
        *x = prev_frame->finger1_x;
        *y = prev_frame->finger1_y;
        return true;
    }

    return false;
}

static bool iqs9151_get_finger2_xy(const struct iqs9151_frame *frame,
                                   const struct iqs9151_frame *prev_frame,
                                   uint16_t *x, uint16_t *y) {
    if (iqs9151_finger2_valid(frame)) {
        *x = frame->finger2_x;
        *y = frame->finger2_y;
        return true;
    }

    if (iqs9151_finger2_valid(prev_frame)) {
        *x = prev_frame->finger2_x;
        *y = prev_frame->finger2_y;
        return true;
    }

    return false;
}

static int32_t iqs9151_two_finger_distance(uint16_t x1, uint16_t y1,
                                           uint16_t x2, uint16_t y2) {
    const int32_t dx = (int32_t)x1 - (int32_t)x2;
    const int32_t dy = (int32_t)y1 - (int32_t)y2;

    return iqs9151_abs32(dx) + iqs9151_abs32(dy);
}

static void iqs9151_one_finger_reset(struct iqs9151_one_finger_state *state) {
    state->active = false;
    state->hold_sent = false;
    state->tap_candidate = false;
    state->hold_candidate = false;
    state->tapdrag_second_touch = false;
    state->down_ms = 0;
    state->dx = 0;
    state->dy = 0;
    state->last_x = 0;
    state->last_y = 0;
}

static void iqs9151_two_finger_reset(struct iqs9151_two_finger_state *state) {
    state->active = false;
    state->hold_sent = false;
    state->tap_candidate = false;
    state->hold_candidate = false;
    state->tapdrag_second_touch = false;
    state->release_pending = false;
    state->down_ms = 0;
    state->release_pending_ms = 0;
    state->centroid_dx = 0;
    state->centroid_dy = 0;
    state->distance_delta = 0;
    state->centroid_last_x = 0;
    state->centroid_last_y = 0;
    state->distance_last = 0;
    state->pinch_wheel_remainder = 0;
    state->mode = IQS9151_2F_MODE_NONE;
    state->scroll_snap_axis = IQS9151_SCROLL_SNAP_NONE;
}

static void iqs9151_two_finger_result_reset(struct iqs9151_two_finger_result *result) {
    memset(result, 0, sizeof(*result));
}

static bool iqs9151_one_finger_update(struct iqs9151_data *data,
                                      const struct iqs9151_frame *frame,
                                      const struct iqs9151_frame *prev_frame,
                                      const struct device *dev) {
    struct iqs9151_runtime_config rt;
    iqs9151_get_runtime_config(&rt);
    struct iqs9151_one_finger_state *state = &data->one_finger;
    const bool one_now = frame->finger_count == 1U;
    const int64_t now_ms = k_uptime_get();
    uint16_t x = 0U;
    uint16_t y = 0U;
    const bool have_xy = one_now && iqs9151_get_finger1_xy(frame, prev_frame, &x, &y);
    bool released_from_hold = false;
    bool tap_detected = false;
    bool tap_emitted = false;

    if (!state->active && one_now) {
        bool tapdrag_second_touch = false;

        if (!have_xy) {
            return false;
        }
        if (data->one_finger_click_pending) {
            const int64_t armed_elapsed_ms =
                now_ms - data->one_finger_click_pending_ms;

            tapdrag_second_touch = (armed_elapsed_ms >= 0) &&
                                   (armed_elapsed_ms <= rt.tap_drag_1f_gap_ms);
            if (!tapdrag_second_touch && data->hold_button == INPUT_BTN_0) {
                iqs9151_release_hold(data, dev);
            }
            iqs9151_clear_one_finger_click_pending(data);
            (void)k_work_cancel_delayable(&data->one_finger_click_work);
        }
        state->active = true;
        state->hold_sent = tapdrag_second_touch;
        state->tap_candidate = !tapdrag_second_touch &&
            ((prev_frame->finger_count == 0U) ||
             iqs9151_has_recent_finger_count(data, 0U, now_ms, IQS9151_TAP_REENTRY_WINDOW_MS));
        state->hold_candidate = tapdrag_second_touch;
        state->tapdrag_second_touch = tapdrag_second_touch;
        state->down_ms = now_ms;
        state->dx = 0;
        state->dy = 0;
        state->last_x = x;
        state->last_y = y;
    }

    if (!state->active) {
        return false;
    }

    if (one_now) {
        const int64_t elapsed_ms = now_ms - state->down_ms;

        if (have_xy) {
            const int32_t step_x = (int32_t)x - (int32_t)state->last_x;
            const int32_t step_y = (int32_t)y - (int32_t)state->last_y;
            state->dx += step_x;
            state->dy += step_y;
            state->last_x = x;
            state->last_y = y;
        }

        if (state->tap_candidate &&
            (elapsed_ms > rt.tap_1f_max_ms ||
             iqs9151_abs32(state->dx) > rt.tap_1f_move ||
             iqs9151_abs32(state->dy) > rt.tap_1f_move)) {
            state->tap_candidate = false;
        }
        if (state->tapdrag_second_touch && state->hold_candidate &&
            (elapsed_ms > rt.tap_1f_max_ms ||
             iqs9151_abs32(state->dx) > rt.tap_1f_move ||
             iqs9151_abs32(state->dy) > rt.tap_1f_move)) {
            state->hold_candidate = false;
        }
        if (rt.tap_drag_1f_lock_enable && state->tapdrag_second_touch &&
            state->hold_sent && data->hold_button == INPUT_BTN_0 &&
            data->drag_lock_button == 0U &&
            elapsed_ms >= rt.tap_drag_1f_lock_ms) {
            data->drag_lock_button = INPUT_BTN_0;
        }
        return false;
    }

    if (state->tapdrag_second_touch) {
        const int64_t elapsed_ms = now_ms - state->down_ms;
        const bool lock_triggered =
            (data->drag_lock_button == INPUT_BTN_0) ||
            (rt.tap_drag_1f_lock_enable && state->hold_sent &&
             elapsed_ms >= rt.tap_drag_1f_lock_ms);
        const bool second_tap_detected =
            !lock_triggered &&
            (frame->finger_count == 0U) &&
            state->hold_candidate &&
            elapsed_ms <= rt.tap_1f_max_ms &&
            iqs9151_abs32(state->dx) <= rt.tap_1f_move &&
            iqs9151_abs32(state->dy) <= rt.tap_1f_move;

        if (lock_triggered && state->hold_sent && data->hold_button == INPUT_BTN_0) {
            data->drag_lock_button = INPUT_BTN_0;
            iqs9151_one_finger_reset(state);
            return false;
        }

        released_from_hold = state->hold_sent;
        if (state->hold_sent) {
            iqs9151_release_hold(data, dev);
        }
        if (second_tap_detected && rt.tap_1f_enable) {
            (void)iqs9151_emit_click(data, dev, INPUT_BTN_0);
        }
        iqs9151_one_finger_reset(state);
        return released_from_hold;
    }

    if (frame->finger_count == 0U && state->tap_candidate &&
        (rt.tap_1f_enable || iqs9151_is_drag_locked(data))) {
        const int64_t elapsed_ms = now_ms - state->down_ms;

        if (elapsed_ms <= rt.tap_1f_max_ms &&
            iqs9151_abs32(state->dx) <= rt.tap_1f_move &&
            iqs9151_abs32(state->dy) <= rt.tap_1f_move) {
            tap_detected = true;
            if (iqs9151_is_drag_locked(data)) {
                iqs9151_release_drag_lock(data, dev);
                released_from_hold = true;
                tap_emitted = false;
            } else if (rt.tap_drag_1f_enable) {
                tap_emitted = iqs9151_emit_hold_press(data, dev, INPUT_BTN_0);
            } else {
                tap_emitted = iqs9151_emit_click(data, dev, INPUT_BTN_0);
            }
        }
    }

    if (tap_detected && tap_emitted && rt.tap_drag_1f_enable) {
        data->one_finger_click_pending = true;
        data->one_finger_click_pending_ms = now_ms;
        k_work_reschedule(&data->one_finger_click_work,
                          K_MSEC(rt.tap_drag_1f_gap_ms));
    } else if (frame->finger_count != 0U) {
        iqs9151_clear_one_finger_click_pending(data);
        (void)k_work_cancel_delayable(&data->one_finger_click_work);
    }

    iqs9151_one_finger_reset(state);
    return released_from_hold;
}

static bool iqs9151_two_finger_update(struct iqs9151_data *data,
                                      const struct iqs9151_frame *frame,
                                      const struct iqs9151_frame *prev_frame,
                                      const struct device *dev,
                                      struct iqs9151_two_finger_result *result) {
    struct iqs9151_runtime_config rt;
    iqs9151_get_runtime_config(&rt);
    struct iqs9151_two_finger_state *state = &data->two_finger;
    const bool two_now = frame->finger_count == 2U;
    const bool one_lead_tap_candidate = data->two_finger_one_lead_valid;
    const int64_t now_ms = k_uptime_get();
    uint16_t f1x = 0U;
    uint16_t f1y = 0U;
    uint16_t f2x = 0U;
    uint16_t f2y = 0U;
    const bool have_xy = two_now &&
        iqs9151_get_finger1_xy(frame, prev_frame, &f1x, &f1y) &&
        iqs9151_get_finger2_xy(frame, prev_frame, &f2x, &f2y);
    bool released_from_hold = false;
    bool tap_detected = false;
    bool tap_emitted = false;

    iqs9151_two_finger_result_reset(result);

    if (!state->active && two_now) {
        bool tapdrag_second_touch = false;

        if (!have_xy) {
            return false;
        }
        if (data->two_finger_click_pending) {
            const int64_t armed_elapsed_ms =
                now_ms - data->two_finger_click_pending_ms;

            tapdrag_second_touch = (armed_elapsed_ms >= 0) &&
                                   (armed_elapsed_ms <= rt.tap_drag_2f_gap_ms);
            if (!tapdrag_second_touch && data->hold_button == INPUT_BTN_1) {
                iqs9151_release_hold(data, dev);
            }
            iqs9151_clear_two_finger_click_pending(data);
            (void)k_work_cancel_delayable(&data->two_finger_click_work);
        }
        state->active = true;
        state->hold_sent = tapdrag_second_touch;
        state->tap_candidate = !tapdrag_second_touch &&
            ((prev_frame->finger_count == 0U) ||
             iqs9151_has_recent_finger_count(data, 0U, now_ms, IQS9151_TAP_REENTRY_WINDOW_MS) ||
             one_lead_tap_candidate);
        state->hold_candidate = tapdrag_second_touch;
        state->tapdrag_second_touch = tapdrag_second_touch;
        state->release_pending = false;
        state->down_ms = now_ms;
        state->release_pending_ms = 0;
        state->centroid_dx = 0;
        state->centroid_dy = 0;
        state->distance_delta = 0;
        state->pinch_wheel_remainder = 0;
        state->mode = IQS9151_2F_MODE_NONE;
        state->scroll_snap_axis = IQS9151_SCROLL_SNAP_NONE;
        if (have_xy) {
            state->centroid_last_x = ((int32_t)f1x + (int32_t)f2x) / 2;
            state->centroid_last_y = ((int32_t)f1y + (int32_t)f2y) / 2;
            state->distance_last = iqs9151_two_finger_distance(f1x, f1y, f2x, f2y);
        }
    }

    if (!state->active) {
        data->two_finger_one_lead_valid = false;
        return false;
    }

    data->two_finger_one_lead_valid = false;

    if (two_now) {
        const int64_t elapsed_ms = now_ms - state->down_ms;
        int32_t step_x = 0;
        int32_t step_y = 0;
        int32_t step_dist = 0;

        if (state->release_pending) {
            state->release_pending = false;
            state->release_pending_ms = 0;
        }

        if (have_xy) {
            const int32_t center_x = ((int32_t)f1x + (int32_t)f2x) / 2;
            const int32_t center_y = ((int32_t)f1y + (int32_t)f2y) / 2;
            const int32_t distance = iqs9151_two_finger_distance(f1x, f1y, f2x, f2y);

            step_x = center_x - state->centroid_last_x;
            step_y = center_y - state->centroid_last_y;
            step_dist = distance - state->distance_last;

            state->centroid_last_x = center_x;
            state->centroid_last_y = center_y;
            state->distance_last = distance;
            state->centroid_dx += step_x;
            state->centroid_dy += step_y;
            state->distance_delta += step_dist;
        }

        if (state->tap_candidate &&
            (elapsed_ms > rt.tap_2f_max_ms ||
             iqs9151_abs32(state->centroid_dx) > rt.tap_2f_move ||
             iqs9151_abs32(state->centroid_dy) > rt.tap_2f_move ||
             iqs9151_abs32(state->distance_delta) > rt.tap_2f_move)) {
            state->tap_candidate = false;
        }
        if (state->tapdrag_second_touch && state->hold_candidate &&
            (elapsed_ms > rt.tap_2f_max_ms ||
             iqs9151_abs32(state->centroid_dx) > rt.tap_2f_move ||
             iqs9151_abs32(state->centroid_dy) > rt.tap_2f_move ||
             iqs9151_abs32(state->distance_delta) > rt.tap_2f_move)) {
            state->hold_candidate = false;
        }
        if (state->tapdrag_second_touch) {
            if (rt.tap_drag_2f_lock_enable && state->hold_sent &&
                data->hold_button == INPUT_BTN_1 &&
                data->drag_lock_button == 0U &&
                elapsed_ms >= rt.tap_drag_2f_lock_ms) {
                data->drag_lock_button = INPUT_BTN_1;
            }
            return false;
        }

        if (state->mode == IQS9151_2F_MODE_NONE) {
            const int32_t abs_center =
                MAX(iqs9151_abs32(state->centroid_dx), iqs9151_abs32(state->centroid_dy));
            const int32_t abs_dist = iqs9151_abs32(state->distance_delta);
            const bool scroll_enabled = rt.scroll_h_enable || rt.scroll_v_enable;

            if (scroll_enabled && abs_center >= rt.scroll_start_move) {
                state->mode = IQS9151_2F_MODE_SCROLL;
                state->scroll_snap_axis = iqs9151_detect_scroll_snap_axis(
                    state->centroid_dx, state->centroid_dy, &rt);
                data->scroll_rot_rem_x = 0;
                data->scroll_rot_rem_y = 0;
                data->scroll_scale_rem_x = 0;
                data->scroll_scale_rem_y = 0;
                result->scroll_started = true;
                state->tap_candidate = false;
            } else if (rt.pinch_enable &&
                       abs_dist >= rt.pinch_start_dist &&
                       abs_dist > abs_center) {
                state->mode = IQS9151_2F_MODE_PINCH;
                result->pinch_started = true;
                state->tap_candidate = false;
            }
        }

        if (state->mode == IQS9151_2F_MODE_SCROLL) {
            int16_t rot_x = 0;
            int16_t rot_y = 0;

            iqs9151_rotate_xy_q14(step_x, step_y, rt.rotation_deg,
                                  &data->scroll_rot_rem_x, &data->scroll_rot_rem_y,
                                  &rot_x, &rot_y);
            result->scroll_active = true;
            if (rt.scroll_h_enable && state->scroll_snap_axis != IQS9151_SCROLL_SNAP_Y) {
                result->scroll_x = rot_x;
            }
            if (rt.scroll_v_enable && state->scroll_snap_axis != IQS9151_SCROLL_SNAP_X) {
                result->scroll_y = rot_y;
            }
        } else if (state->mode == IQS9151_2F_MODE_PINCH) {
            const int32_t wheel_div =
                TWO_FINGER_PINCH_WHEEL_DIV * TWO_FINGER_PINCH_WHEEL_GAIN_DEN;
            const int32_t wheel_acc =
                state->pinch_wheel_remainder +
                (step_dist * rt.pinch_wheel_gain_x10);
            const int32_t wheel = wheel_acc / wheel_div;

            state->pinch_wheel_remainder =
                wheel_acc - (wheel * wheel_div);
            result->pinch_active = true;
            result->pinch_wheel = (int16_t)CLAMP(wheel, INT16_MIN, INT16_MAX);
        }
        return false;
    }

    if (state->mode == IQS9151_2F_MODE_SCROLL) {
        result->scroll_ended = true;
    } else if (state->mode == IQS9151_2F_MODE_PINCH) {
        result->pinch_ended = true;
    }

    if (state->tapdrag_second_touch) {
        const int64_t elapsed_ms = now_ms - state->down_ms;
        const bool lock_triggered =
            (data->drag_lock_button == INPUT_BTN_1) ||
            (rt.tap_drag_2f_lock_enable && state->hold_sent &&
             elapsed_ms >= rt.tap_drag_2f_lock_ms);
        const bool second_tap_detected =
            !lock_triggered &&
            (frame->finger_count == 0U) &&
            state->hold_candidate &&
            elapsed_ms <= rt.tap_2f_max_ms &&
            iqs9151_abs32(state->centroid_dx) <= rt.tap_2f_move &&
            iqs9151_abs32(state->centroid_dy) <= rt.tap_2f_move &&
            iqs9151_abs32(state->distance_delta) <= rt.tap_2f_move;

        if (frame->finger_count > 0U) {
            if (lock_triggered && state->hold_sent && data->hold_button == INPUT_BTN_1) {
                data->drag_lock_button = INPUT_BTN_1;
            }
            state->hold_candidate = false;
            return false;
        }

        if (lock_triggered && state->hold_sent && data->hold_button == INPUT_BTN_1) {
            data->drag_lock_button = INPUT_BTN_1;
            iqs9151_two_finger_reset(state);
            return false;
        }

        released_from_hold = state->hold_sent;
        if (state->hold_sent) {
            iqs9151_release_hold(data, dev);
        }
        if (second_tap_detected && rt.tap_2f_enable) {
            (void)iqs9151_emit_click(data, dev, INPUT_BTN_1);
        }

        iqs9151_two_finger_reset(state);
        return released_from_hold;
    }

    if (state->release_pending) {
        const int64_t pending_ms = now_ms - state->release_pending_ms;

        if (frame->finger_count == 1U &&
            pending_ms <= TWO_FINGER_RELEASE_PENDING_MAX_MS) {
            return false;
        }

        if (frame->finger_count == 0U &&
            pending_ms <= TWO_FINGER_RELEASE_PENDING_MAX_MS &&
            !state->hold_sent &&
            state->mode == IQS9151_2F_MODE_NONE &&
            state->tap_candidate) {
            tap_detected = true;
        }

        if (tap_detected) {
            if (iqs9151_is_drag_locked(data)) {
                iqs9151_release_drag_lock(data, dev);
                released_from_hold = true;
                tap_emitted = false;
            } else if (rt.tap_drag_2f_enable) {
                tap_emitted = iqs9151_emit_hold_press(data, dev, INPUT_BTN_1);
            } else if (rt.tap_2f_enable) {
                tap_emitted = iqs9151_emit_click(data, dev, INPUT_BTN_1);
            } else {
                tap_emitted = true;
            }
        }
        if (tap_detected && tap_emitted && rt.tap_drag_2f_enable) {
            data->two_finger_click_pending = true;
            data->two_finger_click_pending_ms = now_ms;
            k_work_reschedule(&data->two_finger_click_work,
                              K_MSEC(rt.tap_drag_2f_gap_ms));
        }

        iqs9151_two_finger_reset(state);
        return released_from_hold;
    }

    if (!state->hold_sent &&
        state->mode == IQS9151_2F_MODE_NONE && state->tap_candidate &&
        (rt.tap_2f_enable || iqs9151_is_drag_locked(data))) {
        const int64_t elapsed_ms = now_ms - state->down_ms;

        if (frame->finger_count == 1U &&
            elapsed_ms <= rt.tap_2f_max_ms &&
            iqs9151_abs32(state->centroid_dx) <= rt.tap_2f_move &&
            iqs9151_abs32(state->centroid_dy) <= rt.tap_2f_move &&
            iqs9151_abs32(state->distance_delta) <= rt.tap_2f_move) {
            state->release_pending = true;
            state->release_pending_ms = now_ms;
            return false;
        }

        if (frame->finger_count == 0U &&
            elapsed_ms <= rt.tap_2f_max_ms &&
            iqs9151_abs32(state->centroid_dx) <= rt.tap_2f_move &&
            iqs9151_abs32(state->centroid_dy) <= rt.tap_2f_move &&
            iqs9151_abs32(state->distance_delta) <= rt.tap_2f_move) {
            tap_detected = true;
        }
    }

    if (tap_detected) {
        if (iqs9151_is_drag_locked(data)) {
            iqs9151_release_drag_lock(data, dev);
            released_from_hold = true;
            tap_emitted = false;
        } else if (rt.tap_drag_2f_enable) {
            tap_emitted = iqs9151_emit_hold_press(data, dev, INPUT_BTN_1);
        } else if (rt.tap_2f_enable) {
            tap_emitted = iqs9151_emit_click(data, dev, INPUT_BTN_1);
        } else {
            tap_emitted = true;
        }
    }
    if (tap_detected && tap_emitted && rt.tap_drag_2f_enable) {
        data->two_finger_click_pending = true;
        data->two_finger_click_pending_ms = now_ms;
        k_work_reschedule(&data->two_finger_click_work,
                          K_MSEC(rt.tap_drag_2f_gap_ms));
    }

    iqs9151_two_finger_reset(state);
    return released_from_hold;
}

static void iqs9151_three_finger_reset(struct iqs9151_data *data) {
    data->three_active = false;
    data->three_hold_sent = false;
    data->three_swipe_sent = false;
    data->three_tap_candidate = false;
    data->three_hold_candidate = false;
    data->three_tapdrag_second_touch = false;
    data->three_release_pending = false;
    data->three_have_last = false;
    data->three_down_ms = 0;
    data->three_release_pending_ms = 0;
    data->three_dx = 0;
    data->three_dy = 0;
    data->three_last_x = 0;
    data->three_last_y = 0;
}

static bool iqs9151_three_finger_update(struct iqs9151_data *data,
                                        const struct iqs9151_frame *frame,
                                        const struct iqs9151_frame *prev_frame,
                                        const struct device *dev) {
    struct iqs9151_runtime_config rt;
    iqs9151_get_runtime_config(&rt);
    const bool finger1_valid = iqs9151_finger1_valid(frame);
    const bool one_lead_tap_candidate = data->three_finger_one_lead_valid;
    const bool two_lead_tap_candidate = data->three_finger_two_lead_valid;
    const int64_t now_ms = k_uptime_get();
    bool released_from_hold = false;
    bool tap_detected = false;
    bool tap_emitted = false;

    if (!data->three_active && frame->finger_count == 3U) {
        bool tapdrag_second_touch = false;

        if (data->three_finger_click_pending) {
            const int64_t armed_elapsed_ms =
                now_ms - data->three_finger_click_pending_ms;

            tapdrag_second_touch = (armed_elapsed_ms >= 0) &&
                                   (armed_elapsed_ms <= rt.tap_drag_3f_gap_ms);
            if (!tapdrag_second_touch && data->hold_button == INPUT_BTN_2) {
                iqs9151_release_hold(data, dev);
            }
            iqs9151_clear_three_finger_click_pending(data);
            (void)k_work_cancel_delayable(&data->three_finger_click_work);
        }
        data->three_active = true;
        data->three_hold_sent = tapdrag_second_touch;
        data->three_swipe_sent = false;
        data->three_tap_candidate = !tapdrag_second_touch &&
            ((prev_frame->finger_count == 0U) ||
             iqs9151_has_recent_finger_count(data, 0U, now_ms,
                                             IQS9151_TAP_REENTRY_WINDOW_MS) ||
             one_lead_tap_candidate ||
             two_lead_tap_candidate);
        data->three_hold_candidate = tapdrag_second_touch;
        data->three_tapdrag_second_touch = tapdrag_second_touch;
        data->three_release_pending = false;
        data->three_have_last = false;
        data->three_down_ms = now_ms;
        data->three_release_pending_ms = 0;
        data->three_dx = 0;
        data->three_dy = 0;
        if (finger1_valid) {
            data->three_last_x = frame->finger1_x;
            data->three_last_y = frame->finger1_y;
            data->three_have_last = true;
        } else if (iqs9151_finger1_valid(prev_frame)) {
            data->three_last_x = prev_frame->finger1_x;
            data->three_last_y = prev_frame->finger1_y;
            data->three_have_last = true;
        }
    }

    if (!data->three_active) {
        data->three_finger_one_lead_valid = false;
        data->three_finger_two_lead_valid = false;
        return false;
    }

    data->three_finger_one_lead_valid = false;
    data->three_finger_two_lead_valid = false;

    if (frame->finger_count == 3U) {
        const int64_t elapsed = now_ms - data->three_down_ms;

        if (data->three_release_pending) {
            data->three_release_pending = false;
            data->three_release_pending_ms = 0;
        }

        if (finger1_valid) {
            if (data->three_have_last) {
                const int32_t dx = (int32_t)frame->finger1_x - (int32_t)data->three_last_x;
                const int32_t dy = (int32_t)frame->finger1_y - (int32_t)data->three_last_y;
                data->three_dx += dx;
                data->three_dy += dy;
            }
            data->three_last_x = frame->finger1_x;
            data->three_last_y = frame->finger1_y;
            data->three_have_last = true;
        }

        if (data->three_tap_candidate &&
            (elapsed > rt.tap_3f_max_ms ||
             iqs9151_abs32(data->three_dx) > rt.tap_3f_move ||
             iqs9151_abs32(data->three_dy) > rt.tap_3f_move)) {
            data->three_tap_candidate = false;
        }
        if (data->three_tapdrag_second_touch && data->three_hold_candidate &&
            (elapsed > rt.tap_3f_max_ms ||
             iqs9151_abs32(data->three_dx) > rt.tap_3f_move ||
             iqs9151_abs32(data->three_dy) > rt.tap_3f_move)) {
            data->three_hold_candidate = false;
        }
        if (data->three_tapdrag_second_touch) {
            if (rt.tap_drag_3f_lock_enable && data->three_hold_sent &&
                data->hold_button == INPUT_BTN_2 &&
                data->drag_lock_button == 0U &&
                elapsed >= rt.tap_drag_3f_lock_ms) {
                data->drag_lock_button = INPUT_BTN_2;
            }
            return false;
        }

        if (!data->three_swipe_sent && !data->three_hold_sent && rt.swipe_3f_threshold > 0) {
            if (iqs9151_abs32(data->three_dx) >= rt.swipe_3f_threshold &&
                iqs9151_abs32(data->three_dx) >= iqs9151_abs32(data->three_dy)) {
                const uint16_t key = (data->three_dx < 0) ? INPUT_BTN_4 : INPUT_BTN_3;
                iqs9151_report_key_event(dev, key, true, true, K_FOREVER);
                iqs9151_report_key_event(dev, key, false, true, K_FOREVER);
                data->three_swipe_sent = true;
                return false;
            } else if (iqs9151_abs32(data->three_dy) >= rt.swipe_3f_threshold &&
                       iqs9151_abs32(data->three_dy) > iqs9151_abs32(data->three_dx)) {
                const uint16_t key = (data->three_dy < 0) ? INPUT_BTN_5 : INPUT_BTN_6;
                iqs9151_report_key_event(dev, key, true, true, K_FOREVER);
                iqs9151_report_key_event(dev, key, false, true, K_FOREVER);
                data->three_swipe_sent = true;
                return false;
            }
        }
        return false;
    }

    if (data->three_tapdrag_second_touch) {
        const int64_t elapsed = now_ms - data->three_down_ms;
        const bool lock_triggered =
            (data->drag_lock_button == INPUT_BTN_2) ||
            (rt.tap_drag_3f_lock_enable && data->three_hold_sent &&
             elapsed >= rt.tap_drag_3f_lock_ms);
        const bool second_tap_detected =
            !lock_triggered &&
            (frame->finger_count == 0U) &&
            data->three_hold_candidate &&
            elapsed <= rt.tap_3f_max_ms &&
            iqs9151_abs32(data->three_dx) <= rt.tap_3f_move &&
            iqs9151_abs32(data->three_dy) <= rt.tap_3f_move;

        if (frame->finger_count > 0U) {
            if (lock_triggered && data->three_hold_sent && data->hold_button == INPUT_BTN_2) {
                data->drag_lock_button = INPUT_BTN_2;
            }
            data->three_hold_candidate = false;
            return false;
        }

        if (lock_triggered && data->three_hold_sent && data->hold_button == INPUT_BTN_2) {
            data->drag_lock_button = INPUT_BTN_2;
            iqs9151_three_finger_reset(data);
            return false;
        }

        released_from_hold = data->three_hold_sent;
        if (data->three_hold_sent) {
            iqs9151_release_hold(data, dev);
        }
        if (second_tap_detected && rt.tap_3f_enable) {
            (void)iqs9151_emit_click(data, dev, INPUT_BTN_2);
        }

        iqs9151_three_finger_reset(data);
        return released_from_hold;
    }

    if (data->three_release_pending) {
        const int64_t pending_ms = now_ms - data->three_release_pending_ms;

        if (frame->finger_count > 0U && frame->finger_count < 3U &&
            pending_ms <= THREE_FINGER_RELEASE_PENDING_MAX_MS) {
            return false;
        }

        if (frame->finger_count == 0U &&
            pending_ms <= THREE_FINGER_RELEASE_PENDING_MAX_MS &&
            !data->three_hold_sent && !data->three_swipe_sent &&
            data->three_tap_candidate) {
            const int64_t elapsed = now_ms - data->three_down_ms;
            if (elapsed <= rt.tap_3f_max_ms &&
                iqs9151_abs32(data->three_dx) <= rt.tap_3f_move &&
                iqs9151_abs32(data->three_dy) <= rt.tap_3f_move) {
                tap_detected = true;
            }
        }

        if (tap_detected) {
            if (iqs9151_is_drag_locked(data)) {
                iqs9151_release_drag_lock(data, dev);
                released_from_hold = true;
                tap_emitted = false;
            } else if (rt.tap_drag_3f_enable) {
                tap_emitted = iqs9151_emit_hold_press(data, dev, INPUT_BTN_2);
            } else if (rt.tap_3f_enable) {
                tap_emitted = iqs9151_emit_click(data, dev, INPUT_BTN_2);
            } else {
                tap_emitted = true;
            }
        }
        if (tap_detected && tap_emitted && rt.tap_drag_3f_enable) {
            data->three_finger_click_pending = true;
            data->three_finger_click_pending_ms = now_ms;
            k_work_reschedule(&data->three_finger_click_work,
                              K_MSEC(rt.tap_drag_3f_gap_ms));
        }

        iqs9151_three_finger_reset(data);
        return released_from_hold;
    }

    if ((rt.tap_3f_enable || iqs9151_is_drag_locked(data)) &&
        !data->three_hold_sent && !data->three_swipe_sent &&
        data->three_tap_candidate) {
        const int64_t elapsed = now_ms - data->three_down_ms;

        if (frame->finger_count > 0U && frame->finger_count < 3U &&
            elapsed <= rt.tap_3f_max_ms &&
            iqs9151_abs32(data->three_dx) <= rt.tap_3f_move &&
            iqs9151_abs32(data->three_dy) <= rt.tap_3f_move) {
            data->three_release_pending = true;
            data->three_release_pending_ms = now_ms;
            return false;
        }

        if (frame->finger_count == 0U &&
            elapsed <= rt.tap_3f_max_ms &&
            iqs9151_abs32(data->three_dx) <= rt.tap_3f_move &&
            iqs9151_abs32(data->three_dy) <= rt.tap_3f_move) {
            tap_detected = true;
        }
    }

    if (tap_detected) {
        if (iqs9151_is_drag_locked(data)) {
            iqs9151_release_drag_lock(data, dev);
            released_from_hold = true;
            tap_emitted = false;
        } else if (rt.tap_drag_3f_enable) {
            tap_emitted = iqs9151_emit_hold_press(data, dev, INPUT_BTN_2);
        } else if (rt.tap_3f_enable) {
            tap_emitted = iqs9151_emit_click(data, dev, INPUT_BTN_2);
        } else {
            tap_emitted = true;
        }
    }
    if (tap_detected && tap_emitted && rt.tap_drag_3f_enable) {
        data->three_finger_click_pending = true;
        data->three_finger_click_pending_ms = now_ms;
        k_work_reschedule(&data->three_finger_click_work,
                          K_MSEC(rt.tap_drag_3f_gap_ms));
    }

    iqs9151_three_finger_reset(data);
    return released_from_hold;
}

static void iqs9151_reset_gesture_states(struct iqs9151_data *data,
                                         const struct device *dev,
                                         bool release_hold) {
    if (data->two_finger.active && data->two_finger.mode == IQS9151_2F_MODE_PINCH) {
        iqs9151_report_key_event(dev, INPUT_BTN_7, false, true, K_FOREVER);
    }
    if (release_hold) {
        iqs9151_release_hold(data, dev);
    }

    iqs9151_one_finger_reset(&data->one_finger);
    iqs9151_two_finger_reset(&data->two_finger);
    iqs9151_clear_drag_lock(data);
    iqs9151_clear_one_finger_click_pending(data);
    iqs9151_clear_two_finger_click_pending(data);
    iqs9151_clear_three_finger_click_pending(data);
    (void)k_work_cancel_delayable(&data->one_finger_click_work);
    (void)k_work_cancel_delayable(&data->drag_lock_timeout_work);
    (void)k_work_cancel_delayable(&data->two_finger_click_work);
    (void)k_work_cancel_delayable(&data->three_finger_click_work);
    data->two_finger_one_lead_valid = false;
    data->two_finger_tail_suppresses_cursor = false;
    data->three_finger_one_lead_valid = false;
    data->three_finger_two_lead_valid = false;
    iqs9151_three_finger_reset(data);
    iqs9151_reset_finger_history(data);
}

static void iqs9151_inertia_start(struct iqs9151_inertia_state *state,
                                  struct k_work_delayable *work,
                                  const struct iqs9151_inertia_params *params,
                                  int32_t ema_vx_fp, int32_t ema_vy_fp) {
    const int32_t threshold_fp =
        (int32_t)params->start_threshold << params->fp_shift;
    const int32_t start_vx_fp =
        (iqs9151_abs32(ema_vx_fp) >= threshold_fp) ? ema_vx_fp : 0;
    const int32_t start_vy_fp =
        (iqs9151_abs32(ema_vy_fp) >= threshold_fp) ? ema_vy_fp : 0;

    if (start_vx_fp == 0 && start_vy_fp == 0) {
        return;
    }

    state->vx_fp = start_vx_fp;
    state->vy_fp = start_vy_fp;
    state->accum_x_fp = 0;
    state->accum_y_fp = 0;
    state->elapsed_ms = 0U;
    state->last_ms = k_uptime_get();
    state->active = true;
    k_work_schedule(work, K_MSEC(params->interval_ms));
}

static bool iqs9151_inertia_step(struct iqs9151_inertia_state *state,
                                 const struct iqs9151_inertia_params *params,
                                 int32_t *out_x, int32_t *out_y) {
    int64_t now;
    int64_t dt_ms;
    uint32_t steps;

    if (!state->active) {
        *out_x = 0;
        *out_y = 0;
        return false;
    }

    now = k_uptime_get();
    dt_ms = now - state->last_ms;
    if (dt_ms <= 0) {
        dt_ms = params->interval_ms;
    }
    steps = (uint32_t)((dt_ms + params->interval_ms - 1) / params->interval_ms);
    if (steps == 0U) {
        steps = 1U;
    }

    for (uint32_t i = 0U; i < steps; i++) {
        state->accum_x_fp += state->vx_fp;
        state->accum_y_fp += state->vy_fp;
        state->vx_fp = (state->vx_fp * params->decay_num) / params->decay_den;
        state->vy_fp = (state->vy_fp * params->decay_num) / params->decay_den;
    }

    state->last_ms = now;
    state->elapsed_ms += steps * params->interval_ms;

    *out_x = state->accum_x_fp >> params->fp_shift;
    *out_y = state->accum_y_fp >> params->fp_shift;
    state->accum_x_fp -= (*out_x) << params->fp_shift;
    state->accum_y_fp -= (*out_y) << params->fp_shift;

    const int32_t min_v_fp = (int32_t)(params->min_velocity << params->fp_shift);
    if (state->elapsed_ms >= params->max_duration_ms ||
        (iqs9151_abs32(state->vx_fp) < min_v_fp &&
         iqs9151_abs32(state->vy_fp) < min_v_fp)) {
        state->active = false;
        return false;
    }

    return true;
}

static void iqs9151_inertia_scroll_work_cb(struct k_work *work) {
    struct k_work_delayable *dwork = k_work_delayable_from_work(work);
    struct iqs9151_data *data =
        CONTAINER_OF(dwork, struct iqs9151_data, inertia_scroll_work);
    const struct device *dev = data->dev;
    struct iqs9151_runtime_config rt;
    struct iqs9151_inertia_params scroll_params;
    int32_t out_x;
    int32_t out_y;

    iqs9151_get_runtime_config(&rt);
    if (!rt.scroll_inertia_enable) {
        iqs9151_inertia_state_reset(&data->inertia_scroll);
        iqs9151_update_drag_lock_timeout(data, data->prev_frame.finger_count);
        return;
    }
    iqs9151_build_scroll_inertia_params(&rt, &scroll_params, NULL);

    const bool active =
        iqs9151_inertia_step(&data->inertia_scroll, &scroll_params, &out_x, &out_y);

    if (out_x > INT16_MAX) {
        out_x = INT16_MAX;
    } else if (out_x < INT16_MIN) {
        out_x = INT16_MIN;
    }
    if (out_y > INT16_MAX) {
        out_y = INT16_MAX;
    } else if (out_y < INT16_MIN) {
        out_y = INT16_MIN;
    }

    iqs9151_emit_scroll_rel(data, dev, out_x, out_y);

    if (active) {
        k_work_schedule(&data->inertia_scroll_work,
                        K_MSEC(scroll_params.interval_ms));
    } else {
        iqs9151_update_drag_lock_timeout(data, data->prev_frame.finger_count);
    }
}

static bool iqs9151_should_suppress_cursor_for_two_finger_tail(
    struct iqs9151_data *data,
    const struct iqs9151_frame *frame,
    const struct iqs9151_frame *prev_frame,
    const struct iqs9151_two_finger_result *two_result) {
    bool suppress = data->two_finger_tail_suppresses_cursor;

    if (prev_frame->finger_count == 2U && frame->finger_count == 1U &&
        (two_result->scroll_ended || two_result->pinch_ended)) {
        suppress = true;
        data->two_finger_tail_suppresses_cursor = true;
    }

    if (frame->finger_count == 0U || frame->finger_count >= 2U) {
        data->two_finger_tail_suppresses_cursor = false;
    }

    return suppress;
}

static void iqs9151_inertia_cursor_work_cb(struct k_work *work) {
    struct k_work_delayable *dwork = k_work_delayable_from_work(work);
    struct iqs9151_data *data =
        CONTAINER_OF(dwork, struct iqs9151_data, inertia_cursor_work);
    const struct device *dev = data->dev;
    struct iqs9151_runtime_config rt;
    struct iqs9151_inertia_params cursor_params;
    int32_t out_x;
    int32_t out_y;

    iqs9151_get_runtime_config(&rt);
    if (!rt.cursor_inertia_enable) {
        iqs9151_inertia_state_reset(&data->inertia_cursor);
        iqs9151_update_drag_lock_timeout(data, data->prev_frame.finger_count);
        return;
    }
    iqs9151_build_cursor_inertia_params(&rt, &cursor_params, NULL);

    const bool active =
        iqs9151_inertia_step(&data->inertia_cursor, &cursor_params, &out_x, &out_y);

    if (out_x > INT16_MAX) {
        out_x = INT16_MAX;
    } else if (out_x < INT16_MIN) {
        out_x = INT16_MIN;
    }
    if (out_y > INT16_MAX) {
        out_y = INT16_MAX;
    } else if (out_y < INT16_MIN) {
        out_y = INT16_MIN;
    }

    iqs9151_emit_cursor_rel(data, dev, out_x, out_y, false);

    if (active) {
        k_work_schedule(&data->inertia_cursor_work,
                        K_MSEC(cursor_params.interval_ms));
    } else {
        iqs9151_update_drag_lock_timeout(data, data->prev_frame.finger_count);
    }
}

static void iqs9151_one_finger_click_work_cb(struct k_work *work) {
    struct k_work_delayable *dwork = k_work_delayable_from_work(work);
    struct iqs9151_data *data =
        CONTAINER_OF(dwork, struct iqs9151_data, one_finger_click_work);

    if (!data->one_finger_click_pending) {
        return;
    }

    iqs9151_clear_one_finger_click_pending(data);
    if (data->hold_button == INPUT_BTN_0) {
        iqs9151_release_hold(data, data->dev);
    }
}

static void iqs9151_drag_lock_timeout_work_cb(struct k_work *work) {
    struct k_work_delayable *dwork = k_work_delayable_from_work(work);
    struct iqs9151_data *data =
        CONTAINER_OF(dwork, struct iqs9151_data, drag_lock_timeout_work);

    if (!iqs9151_is_drag_locked(data)) {
        return;
    }

    iqs9151_release_drag_lock(data, data->dev);
}

static void iqs9151_two_finger_click_work_cb(struct k_work *work) {
    struct k_work_delayable *dwork = k_work_delayable_from_work(work);
    struct iqs9151_data *data =
        CONTAINER_OF(dwork, struct iqs9151_data, two_finger_click_work);

    if (!data->two_finger_click_pending) {
        return;
    }

    iqs9151_clear_two_finger_click_pending(data);
    if (data->hold_button == INPUT_BTN_1) {
        iqs9151_release_hold(data, data->dev);
    }
}

static void iqs9151_three_finger_click_work_cb(struct k_work *work) {
    struct k_work_delayable *dwork = k_work_delayable_from_work(work);
    struct iqs9151_data *data =
        CONTAINER_OF(dwork, struct iqs9151_data, three_finger_click_work);

    if (!data->three_finger_click_pending) {
        return;
    }

    iqs9151_clear_three_finger_click_pending(data);
    if (data->hold_button == INPUT_BTN_2) {
        iqs9151_release_hold(data, data->dev);
    }
}

static int iqs9151_read_frame(const struct iqs9151_config *cfg,
                              struct iqs9151_frame *frame) {
    uint8_t raw_frame[IQS9151_FRAME_READ_SIZE];
    int ret;

    /* Read RelativeX(0x1014) .. Finger2Y(0x102E) in one transaction. */
    ret = iqs9151_i2c_read(cfg, IQS9151_ADDR_RELATIVE_X, raw_frame, sizeof(raw_frame));
    if (ret != 0) {
        return ret;
    }

    iqs9151_parse_frame(raw_frame, frame);
    return 0;
}

static void iqs9151_reset_1f_strength_state(struct iqs9151_data *data) {
    data->one_finger_strength_active = false;
    data->one_finger_liftoff_suppress = false;
    data->one_finger_liftoff_bypass = false;
    data->one_finger_prev_strength = 0U;
    data->one_finger_prev_speed = 0U;
}

static uint16_t iqs9151_frame_rel_speed(const struct iqs9151_frame *frame) {
    if ((frame->trackpad_flags & IQS9151_TP_MOVEMENT_DETECTED) == 0U) {
        return 0U;
    }
    const int32_t spd = iqs9151_abs32(frame->rel_x) + iqs9151_abs32(frame->rel_y);
    return (uint16_t)CLAMP(spd, 0, UINT16_MAX);
}

static void iqs9151_apply_1f_strength_filters(struct iqs9151_data *data,
                                              const struct iqs9151_frame *raw,
                                              struct iqs9151_frame *out) {
    struct iqs9151_runtime_config rt;
    iqs9151_get_runtime_config(&rt);

    *out = *raw;

    if (raw->finger_count == 0U) {
        iqs9151_reset_1f_strength_state(data);
        return;
    }

    if (raw->finger_count >= 2U) {
        data->one_finger_strength_active = true;
        data->one_finger_liftoff_suppress = false;
        data->one_finger_liftoff_bypass = false;
        data->one_finger_prev_strength = 0U;
        data->one_finger_prev_speed = 0U;
        return;
    }

    /* Single-finger (finger_count == 1) software hover gate & lift-off drop guard. */
    const bool finger1_slot_empty =
        (raw->finger1_x == UINT16_MAX) && (raw->finger1_y == UINT16_MAX);
    if (finger1_slot_empty && data->one_finger_strength_active) {
        /*
         * IQS9151 keeps persistent per-finger tracking slots: after 2->1 or 3->1
         * when Finger 1 is lifted while Finger 2/3 remains pressed, Slot 1 reports
         * 0xFFFF and strength=0 even though the remaining finger continues streaming
         * Relative X/Y. Keep the touch active instead of gating on the empty slot.
         */
        data->one_finger_liftoff_suppress = false;
        data->one_finger_liftoff_bypass = false;
        data->one_finger_prev_strength = 0U;
        data->one_finger_prev_speed = 0U;
        return;
    }

    const uint16_t min_str = rt.touch_1f_strength_min;
    const uint8_t drop_pct = (uint8_t)MIN(rt.liftoff_1f_drop_pct, 50U);

    if (min_str == 0U && drop_pct == 0U) {
        data->one_finger_strength_active = true;
        data->one_finger_liftoff_suppress = false;
        data->one_finger_liftoff_bypass = false;
        data->one_finger_prev_strength = raw->finger1_strength;
        data->one_finger_prev_speed = iqs9151_frame_rel_speed(raw);
        return;
    }

    if (min_str > 0U) {
        if (!data->one_finger_strength_active) {
            if (raw->finger1_strength < min_str) {
                out->finger_count = 0U;
                out->rel_x = 0;
                out->rel_y = 0;
                out->trackpad_flags &=
                    (uint16_t)~(IQS9151_TP_FINGER_COUNT_MASK | IQS9151_TP_MOVEMENT_DETECTED);
                out->finger1_x = UINT16_MAX;
                out->finger1_y = UINT16_MAX;
                data->one_finger_liftoff_suppress = false;
                data->one_finger_liftoff_bypass = false;
                data->one_finger_prev_strength = 0U;
                data->one_finger_prev_speed = 0U;
                return;
            }
            data->one_finger_strength_active = true;
            data->one_finger_liftoff_suppress = false;
            data->one_finger_liftoff_bypass = false;
            data->one_finger_prev_strength = raw->finger1_strength;
            data->one_finger_prev_speed = 0U;
            /* Virtual 0->1 touchdown: suppress stale rel delta on the first accepted frame. */
            out->rel_x = 0;
            out->rel_y = 0;
            out->trackpad_flags &= (uint16_t)~IQS9151_TP_MOVEMENT_DETECTED;
            return;
        }

        const uint32_t release_thr =
            ((uint32_t)min_str * IQS9151_1F_STRENGTH_RELEASE_NUM) /
            IQS9151_1F_STRENGTH_RELEASE_DEN;
        if (raw->finger1_strength < release_thr) {
            out->finger_count = 0U;
            out->rel_x = 0;
            out->rel_y = 0;
            out->trackpad_flags &=
                (uint16_t)~(IQS9151_TP_FINGER_COUNT_MASK | IQS9151_TP_MOVEMENT_DETECTED);
            out->finger1_x = UINT16_MAX;
            out->finger1_y = UINT16_MAX;
            iqs9151_reset_1f_strength_state(data);
            return;
        }
    } else if (!data->one_finger_strength_active) {
        data->one_finger_strength_active = true;
        data->one_finger_liftoff_suppress = false;
        data->one_finger_liftoff_bypass = false;
        data->one_finger_prev_strength = raw->finger1_strength;
        data->one_finger_prev_speed = iqs9151_frame_rel_speed(raw);
        return;
    }

    if (drop_pct > 0U) {
        if (data->one_finger_prev_strength > 0U) {
            if (((uint32_t)raw->finger1_strength * 100U) <=
                ((uint32_t)data->one_finger_prev_strength * (100U - (uint32_t)drop_pct))) {
                if (!data->one_finger_liftoff_suppress && !data->one_finger_liftoff_bypass) {
                    if (data->one_finger_prev_speed > IQS9151_1F_LIFTOFF_MAX_PRE_SPEED) {
                        /* Fast flick in progress: bypass lift-off suppression so inertia stays crisp. */
                        data->one_finger_liftoff_bypass = true;
                    } else {
                        data->one_finger_liftoff_suppress = true;
                    }
                }
            } else if (raw->finger1_strength > data->one_finger_prev_strength) {
                data->one_finger_liftoff_suppress = false;
                data->one_finger_liftoff_bypass = false;
            }
        }
        data->one_finger_prev_strength = raw->finger1_strength;

        if (data->one_finger_liftoff_suppress) {
            out->rel_x = 0;
            out->rel_y = 0;
            out->trackpad_flags &= (uint16_t)~IQS9151_TP_MOVEMENT_DETECTED;
            if (iqs9151_finger1_valid(&data->prev_frame)) {
                out->finger1_x = data->prev_frame.finger1_x;
                out->finger1_y = data->prev_frame.finger1_y;
            }
        } else {
            data->one_finger_prev_speed = iqs9151_frame_rel_speed(raw);
        }
    } else {
        data->one_finger_liftoff_suppress = false;
        data->one_finger_liftoff_bypass = false;
        data->one_finger_prev_strength = raw->finger1_strength;
        data->one_finger_prev_speed = iqs9151_frame_rel_speed(raw);
    }
}

static bool iqs9151_handle_show_reset(struct iqs9151_data *data,
                                      const struct iqs9151_frame *frame) {
    const struct device *dev = data->dev;

    if ((frame->info_flags & IQS9151_INFO_SHOW_RESET) == 0U) {
        return false;
    }

    LOG_WRN("SHOW_RESET detected: info=0x%04x", frame->info_flags);
    iqs9151_reset_gesture_states(data, dev, true);
    iqs9151_inertia_cancel(&data->inertia_scroll, &data->inertia_scroll_work);
    iqs9151_inertia_cancel(&data->inertia_cursor, &data->inertia_cursor_work);
    iqs9151_ema_reset(&data->scroll_ema_x_fp, &data->scroll_ema_y_fp);
    iqs9151_ema_reset(&data->cursor_ema_x_fp, &data->cursor_ema_y_fp);
    iqs9151_motion_history_reset(&data->scroll_motion_history);
    iqs9151_motion_history_reset(&data->cursor_motion_history);
    data->scroll_rot_rem_x = 0;
    data->scroll_rot_rem_y = 0;
    data->scroll_scale_rem_x = 0;
    data->scroll_scale_rem_y = 0;
    iqs9151_cursor_accel_reset(data);
    iqs9151_reset_1f_strength_state(data);
    memset(&data->prev_frame, 0, sizeof(data->prev_frame));
    return true;
}

static bool iqs9151_update_gesture_sessions(struct iqs9151_data *data,
                                            const struct iqs9151_frame *frame,
                                            const struct iqs9151_frame *prev_frame,
                                            struct iqs9151_two_finger_result *two_result) {
    struct iqs9151_runtime_config rt;
    iqs9151_get_runtime_config(&rt);
    const struct device *dev = data->dev;
    bool released_from_hold = false;

    if (frame->finger_count > 1U && data->one_finger_click_pending) {
        if (data->hold_button == INPUT_BTN_0) {
            iqs9151_release_hold(data, dev);
            released_from_hold = true;
        }
        iqs9151_clear_one_finger_click_pending(data);
        (void)k_work_cancel_delayable(&data->one_finger_click_work);
    }
    if (frame->finger_count > 2U && data->two_finger_click_pending) {
        if (data->hold_button == INPUT_BTN_1) {
            iqs9151_release_hold(data, dev);
            released_from_hold = true;
        }
        iqs9151_clear_two_finger_click_pending(data);
        (void)k_work_cancel_delayable(&data->two_finger_click_work);
    }
    if (frame->finger_count != 0U &&
        frame->finger_count != 3U &&
        data->three_finger_click_pending) {
        const int64_t armed_elapsed_ms =
            k_uptime_get() - data->three_finger_click_pending_ms;

        if (armed_elapsed_ms > rt.tap_drag_3f_gap_ms) {
            if (data->hold_button == INPUT_BTN_2) {
                iqs9151_release_hold(data, dev);
                released_from_hold = true;
            }
            iqs9151_clear_three_finger_click_pending(data);
            (void)k_work_cancel_delayable(&data->three_finger_click_work);
        } else {
            /* Keep 3F deferred-click armed during staged 0->1->2->3 re-entry. */
            return released_from_hold;
        }
    }
    if (frame->finger_count == 3U && data->one_finger.active) {
        const int64_t elapsed_ms = k_uptime_get() - data->one_finger.down_ms;

        data->three_finger_one_lead_valid =
            !data->one_finger.hold_sent &&
            data->one_finger.tap_candidate &&
            elapsed_ms <= THREE_FINGER_ONE_LEAD_MAX_MS &&
            iqs9151_abs32(data->one_finger.dx) <= rt.tap_1f_move &&
            iqs9151_abs32(data->one_finger.dy) <= rt.tap_1f_move;
        if (data->one_finger.hold_sent) {
            const bool lock_triggered =
                (data->drag_lock_button == INPUT_BTN_0) ||
                (rt.tap_drag_1f_lock_enable && elapsed_ms >= rt.tap_drag_1f_lock_ms);
            if (lock_triggered && data->hold_button == INPUT_BTN_0) {
                data->drag_lock_button = INPUT_BTN_0;
            } else {
                iqs9151_release_hold(data, dev);
                released_from_hold = true;
            }
        }
        iqs9151_one_finger_reset(&data->one_finger);
    } else {
        data->three_finger_one_lead_valid = false;
    }

    if (frame->finger_count == 3U && data->two_finger.active) {
        const int64_t elapsed_ms = k_uptime_get() - data->two_finger.down_ms;

        data->three_finger_two_lead_valid =
            !data->two_finger.hold_sent &&
            data->two_finger.mode == IQS9151_2F_MODE_NONE &&
            data->two_finger.tap_candidate &&
            elapsed_ms <= THREE_FINGER_TWO_LEAD_MAX_MS &&
            iqs9151_abs32(data->two_finger.centroid_dx) <= rt.tap_2f_move &&
            iqs9151_abs32(data->two_finger.centroid_dy) <= rt.tap_2f_move &&
            iqs9151_abs32(data->two_finger.distance_delta) <= rt.tap_2f_move;

        if (data->two_finger.mode == IQS9151_2F_MODE_SCROLL) {
            two_result->scroll_ended = true;
        } else if (data->two_finger.mode == IQS9151_2F_MODE_PINCH) {
            two_result->pinch_ended = true;
        }
        if (data->two_finger.hold_sent) {
            const bool lock_triggered =
                (data->drag_lock_button == INPUT_BTN_1) ||
                (rt.tap_drag_2f_lock_enable && elapsed_ms >= rt.tap_drag_2f_lock_ms);
            if (lock_triggered && data->hold_button == INPUT_BTN_1) {
                data->drag_lock_button = INPUT_BTN_1;
            } else {
                iqs9151_release_hold(data, dev);
                released_from_hold = true;
            }
        }

        iqs9151_two_finger_reset(&data->two_finger);
        data->two_finger_one_lead_valid = false;
    } else {
        data->three_finger_two_lead_valid = false;
    }

    if (frame->finger_count == 2U && data->one_finger.active) {
        const int64_t elapsed_ms = k_uptime_get() - data->one_finger.down_ms;

        data->two_finger_one_lead_valid =
            !data->one_finger.hold_sent &&
            data->one_finger.tap_candidate &&
            elapsed_ms <= TWO_FINGER_ONE_LEAD_MAX_MS &&
            iqs9151_abs32(data->one_finger.dx) <= rt.tap_1f_move &&
            iqs9151_abs32(data->one_finger.dy) <= rt.tap_1f_move;
        if (data->one_finger.hold_sent) {
            const bool lock_triggered =
                (data->drag_lock_button == INPUT_BTN_0) ||
                (rt.tap_drag_1f_lock_enable && elapsed_ms >= rt.tap_drag_1f_lock_ms);
            if (lock_triggered && data->hold_button == INPUT_BTN_0) {
                data->drag_lock_button = INPUT_BTN_0;
            } else {
                iqs9151_release_hold(data, dev);
                released_from_hold = true;
            }
        }
        iqs9151_one_finger_reset(&data->one_finger);
    } else {
        data->two_finger_one_lead_valid = false;
    }

    if (frame->finger_count != 1U && data->one_finger.active) {
        released_from_hold |= iqs9151_one_finger_update(data, frame, prev_frame, dev);
    }
    if (frame->finger_count != 2U && data->two_finger.active) {
        released_from_hold |= iqs9151_two_finger_update(data, frame, prev_frame, dev, two_result);
    }
    if (frame->finger_count != 3U && data->three_active) {
        released_from_hold |= iqs9151_three_finger_update(data, frame, prev_frame, dev);
    }

    switch (frame->finger_count) {
    case 1U:
        if (!(data->two_finger.active &&
              (data->two_finger.release_pending || data->two_finger.tapdrag_second_touch))) {
            if (!(data->three_active &&
                  (data->three_release_pending || data->three_tapdrag_second_touch))) {
                released_from_hold |= iqs9151_one_finger_update(data, frame, prev_frame, dev);
            }
        }
        break;
    case 2U:
        if (!(data->three_active &&
              (data->three_release_pending || data->three_tapdrag_second_touch))) {
            released_from_hold |= iqs9151_two_finger_update(data, frame, prev_frame, dev, two_result);
        }
        break;
    case 3U:
        released_from_hold |= iqs9151_three_finger_update(data, frame, prev_frame, dev);
        break;
    default:
        break;
    }

    return released_from_hold;
}

static void iqs9151_update_inertia_ema(struct iqs9151_data *data,
                                       const struct iqs9151_frame *frame,
                                       const struct iqs9151_frame *prev_frame,
                                       const struct iqs9151_two_finger_result *two_result,
                                       int64_t now_ms,
                                       bool released_from_hold,
                                       bool cursor_moving,
                                       bool suppress_cursor_tail,
                                       int32_t cursor_dx,
                                       int32_t cursor_dy) {
    struct iqs9151_runtime_config rt;
    struct iqs9151_inertia_params scroll_params;
    struct iqs9151_inertia_gate_params scroll_gate_params;
    struct iqs9151_inertia_params cursor_params;
    struct iqs9151_inertia_gate_params cursor_gate_params;
    const bool finger1_started =
        (prev_frame->finger_count == 0U) && (frame->finger_count == 1U);
    const bool cursor_released =
        (prev_frame->finger_count == 1U) && (frame->finger_count == 0U);
    int32_t seed_vx_fp;
    int32_t seed_vy_fp;

    iqs9151_get_runtime_config(&rt);
    iqs9151_build_scroll_inertia_params(&rt, &scroll_params, &scroll_gate_params);
    iqs9151_build_cursor_inertia_params(&rt, &cursor_params, &cursor_gate_params);

    /* Cancel Inertial */
    if (two_result->scroll_started || frame->finger_count == 2U || finger1_started) {
        iqs9151_ema_reset(&data->scroll_ema_x_fp, &data->scroll_ema_y_fp);
        iqs9151_inertia_cancel(&data->inertia_scroll, &data->inertia_scroll_work);
    }
    if (two_result->scroll_active) {
        iqs9151_ema_update(&data->scroll_ema_x_fp, &data->scroll_ema_y_fp,
                           two_result->scroll_x, two_result->scroll_y,
                           scroll_params.ema_alpha);
        iqs9151_motion_history_push(&data->scroll_motion_history, two_result->scroll_x,
                                    two_result->scroll_y, now_ms);
    }

    if (suppress_cursor_tail) {
        iqs9151_inertia_cancel(&data->inertia_cursor, &data->inertia_cursor_work);
        iqs9151_ema_reset(&data->cursor_ema_x_fp, &data->cursor_ema_y_fp);
        iqs9151_motion_history_reset(&data->cursor_motion_history);
    } else {
        if (finger1_started) {
            if (iqs9151_is_drag_locked(data)) {
                iqs9151_inertia_cancel(&data->inertia_cursor, &data->inertia_cursor_work);
            }
            iqs9151_ema_reset(&data->cursor_ema_x_fp, &data->cursor_ema_y_fp);
            iqs9151_motion_history_reset(&data->cursor_motion_history);
        }
        if (frame->finger_count == 1U && cursor_moving) {
            iqs9151_inertia_cancel(&data->inertia_cursor, &data->inertia_cursor_work);
            iqs9151_ema_update(&data->cursor_ema_x_fp, &data->cursor_ema_y_fp,
                               cursor_dx, cursor_dy, cursor_params.ema_alpha);
            iqs9151_motion_history_push(&data->cursor_motion_history,
                                        (int16_t)CLAMP(cursor_dx, INT16_MIN, INT16_MAX),
                                        (int16_t)CLAMP(cursor_dy, INT16_MIN, INT16_MAX),
                                        now_ms);
        }
    }

    /* Inertial Cursolling */
    if (cursor_released && !released_from_hold && !suppress_cursor_tail) {
        if (rt.cursor_inertia_enable &&
            iqs9151_inertia_seed_from_history(&data->cursor_motion_history,
                                              &cursor_params,
                                              &cursor_gate_params, now_ms,
                                              &seed_vx_fp, &seed_vy_fp)) {
            iqs9151_inertia_start(&data->inertia_cursor, &data->inertia_cursor_work,
                                  &cursor_params, seed_vx_fp, seed_vy_fp);
        }
        iqs9151_ema_reset(&data->cursor_ema_x_fp, &data->cursor_ema_y_fp);
        iqs9151_motion_history_reset(&data->cursor_motion_history);
    }

    /* Inertial Scrolling */
    if (two_result->scroll_ended) {
        if (rt.scroll_inertia_enable &&
            iqs9151_inertia_seed_from_history(&data->scroll_motion_history,
                                              &scroll_params,
                                              &scroll_gate_params, now_ms,
                                              &seed_vx_fp, &seed_vy_fp)) {
            iqs9151_inertia_start(&data->inertia_scroll, &data->inertia_scroll_work,
                                  &scroll_params, seed_vx_fp, seed_vy_fp);
        }
        iqs9151_ema_reset(&data->scroll_ema_x_fp, &data->scroll_ema_y_fp);
        iqs9151_motion_history_reset(&data->scroll_motion_history);
    }
    if (two_result->pinch_active) {
        iqs9151_inertia_cancel(&data->inertia_scroll, &data->inertia_scroll_work);
        iqs9151_ema_reset(&data->scroll_ema_x_fp, &data->scroll_ema_y_fp);
        iqs9151_motion_history_reset(&data->scroll_motion_history);
    }
}

static void iqs9151_report_frame_events(struct iqs9151_data *data,
                                        const struct device *dev,
                                        const struct iqs9151_frame *frame,
                                        const struct iqs9151_two_finger_result *two_result,
                                        bool cursor_moving,
                                        bool suppress_cursor_tail,
                                        int32_t cursor_dx,
                                        int32_t cursor_dy) {
    if (two_result->pinch_started) {
        iqs9151_report_key_event(dev, INPUT_BTN_7, true, true, K_FOREVER);
    }
    if (two_result->pinch_ended) {
        iqs9151_report_key_event(dev, INPUT_BTN_7, false, true, K_FOREVER);
    }

    if (two_result->pinch_active) {
        if (two_result->pinch_wheel != 0) {
            iqs9151_report_rel_event(dev, INPUT_REL_WHEEL, two_result->pinch_wheel, true, K_NO_WAIT);
        }
    } else if (two_result->scroll_active) {
        iqs9151_emit_scroll_rel(data, dev, two_result->scroll_x, two_result->scroll_y);
    } else if (frame->finger_count == 1U && cursor_moving && !suppress_cursor_tail) {
        iqs9151_emit_cursor_rel(data, dev, cursor_dx, cursor_dy, true);
    }
}

static void iqs9151_process_frame(struct iqs9151_data *data,
                                  const struct iqs9151_frame *raw_frame,
                                  int64_t now_ms) {
    const struct device *dev = data->dev;
    const struct iqs9151_frame prev_frame = data->prev_frame;
    struct iqs9151_frame eff_frame;
    struct iqs9151_two_finger_result two_result;
    bool released_from_hold;
    bool suppress_cursor_tail;

    iqs9151_two_finger_result_reset(&two_result);

    const bool reset = iqs9151_handle_show_reset(data, raw_frame);
    if (reset) {
        if (IS_ENABLED(CONFIG_INPUT_IQS9151_REPORT_TOUCH) && prev_frame.finger_count > 0U) {
            iqs9151_report_key_event(dev, INPUT_BTN_TOUCH, false, true, K_FOREVER);
        }
        return;
    }

    iqs9151_apply_1f_strength_filters(data, raw_frame, &eff_frame);
    const struct iqs9151_frame *frame = &eff_frame;
    const bool cursor_moving =
        (frame->trackpad_flags & IQS9151_TP_MOVEMENT_DETECTED) != 0U;
    const bool touching = frame->finger_count > 0U;
    if (IS_ENABLED(CONFIG_INPUT_IQS9151_REPORT_TOUCH) &&
        touching != (prev_frame.finger_count > 0U)) {
        iqs9151_report_key_event(dev, INPUT_BTN_TOUCH, touching, true, K_FOREVER);
    }

    released_from_hold =
        iqs9151_update_gesture_sessions(data, frame, &prev_frame, &two_result);
    suppress_cursor_tail =
        iqs9151_should_suppress_cursor_for_two_finger_tail(data, frame, &prev_frame,
                                                           &two_result);

    if (frame->finger_count == 3U || data->three_active) {
        iqs9151_inertia_cancel(&data->inertia_scroll, &data->inertia_scroll_work);
        iqs9151_ema_reset(&data->scroll_ema_x_fp, &data->scroll_ema_y_fp);
        iqs9151_motion_history_reset(&data->scroll_motion_history);
        if (frame->finger_count == 3U || !iqs9151_is_drag_locked(data)) {
            iqs9151_inertia_cancel(&data->inertia_cursor, &data->inertia_cursor_work);
            iqs9151_ema_reset(&data->cursor_ema_x_fp, &data->cursor_ema_y_fp);
            iqs9151_motion_history_reset(&data->cursor_motion_history);
        }
    }

    if (!iqs9151_is_drag_locked(data) &&
        ((data->one_finger.active && data->one_finger.hold_sent) ||
         (data->two_finger.active && data->two_finger.hold_sent) ||
         (data->three_active && data->three_hold_sent))) {
        iqs9151_inertia_cancel(&data->inertia_cursor, &data->inertia_cursor_work);
        iqs9151_motion_history_reset(&data->cursor_motion_history);
    }

    int32_t cursor_dx = frame->rel_x;
    int32_t cursor_dy = frame->rel_y;
    if (frame->finger_count != 1U || suppress_cursor_tail || two_result.pinch_active ||
        two_result.scroll_active) {
        iqs9151_cursor_accel_reset(data);
    } else {
        if (prev_frame.finger_count != 1U) {
            iqs9151_cursor_accel_reset(data);
        }
        if (cursor_moving) {
            iqs9151_apply_cursor_accel(data, frame->rel_x, frame->rel_y, now_ms,
                                       &cursor_dx, &cursor_dy);
        }
    }

    iqs9151_report_frame_events(data, dev, frame, &two_result, cursor_moving,
                                suppress_cursor_tail, cursor_dx, cursor_dy);

    LOG_DBG("rel x=%d y=%d info=0x%04x tp=0x%04x finger=%d f1x=%u f1y=%u f2x=%u f2y=%u str=%u area=%u",
            raw_frame->rel_x, raw_frame->rel_y, raw_frame->info_flags, raw_frame->trackpad_flags,
            raw_frame->finger_count, raw_frame->finger1_x, raw_frame->finger1_y,
            raw_frame->finger2_x, raw_frame->finger2_y,
            raw_frame->finger1_strength, raw_frame->finger1_area);
    LOG_DBG("gesture_state: hold_button=0x%04x 2f_mode=%d gate=%d lo=%d",
            data->hold_button,
            data->two_finger.mode,
            data->one_finger_strength_active ? 1 : 0,
            data->one_finger_liftoff_suppress ? 1 : 0);

    iqs9151_update_inertia_ema(data, frame, &prev_frame, &two_result, now_ms,
                               released_from_hold, cursor_moving,
                               suppress_cursor_tail, cursor_dx, cursor_dy);
    iqs9151_update_drag_lock_timeout(data, frame->finger_count);
    iqs9151_update_prev_frame(data, frame, &prev_frame);
    iqs9151_push_finger_history(data, frame->finger_count, now_ms);
}

static void iqs9151_work_cb(struct k_work *work) {
    struct iqs9151_data *data = CONTAINER_OF(work, struct iqs9151_data, work);
    const struct device *dev = data->dev;
    const struct iqs9151_config *cfg = dev->config;
    struct iqs9151_frame frame;
    int ret;
    const int64_t now_ms = k_uptime_get();

    ret = iqs9151_read_frame(cfg, &frame);
    if (ret != 0) {
        LOG_ERR("frame read failed (%d)", ret);
        return;
    }

    iqs9151_process_frame(data, &frame, now_ms);
}

static void iqs9151_gpio_cb(const struct device *port, struct gpio_callback *cb, uint32_t pins) {
    struct iqs9151_data *data = CONTAINER_OF(cb, struct iqs9151_data, gpio_cb);
    k_work_submit(&data->work);
}

static int iqs9151_set_interrupt(const struct device *dev, const bool en) {
    const struct iqs9151_config *config = dev->config;
    int ret = gpio_pin_interrupt_configure_dt( &config->irq_gpio, en ? GPIO_INT_EDGE_TO_ACTIVE : GPIO_INT_DISABLE);
    if (ret < 0) {
        LOG_ERR("can't set interrupt");
    }
    return ret;
}

static int iqs9151_run_ati(const struct iqs9151_config *config) {
    return iqs9151_write_u16(config, IQS9151_ADDR_SYSTEM_CONTROL,
                             IQS9151_SYS_CTRL_ALP_RE_ATI | IQS9151_SYS_CTRL_TP_RE_ATI);
}

static int iqs9151_wait_for_ati(const struct device *dev, uint16_t timeout_ms) {
    const struct iqs9151_config *cfg = dev->config;
    int64_t start_ms = k_uptime_get();

    while ((k_uptime_get() - start_ms) < timeout_ms) {
        uint8_t ctrl[2];
        int ret;

        iqs9151_wait_for_ready(dev, 500);
        ret = iqs9151_i2c_read(cfg, IQS9151_ADDR_SYSTEM_CONTROL, ctrl, sizeof(ctrl));
        if (ret != 0) {
            return ret;
        }

        /* ALP calibration stays queued until LP1 or LP2 (datasheet 5.7.2). */
        if ((sys_get_le16(ctrl) & IQS9151_SYS_CTRL_TP_RE_ATI) == 0U) {
            return 0;
        }

        k_sleep(K_MSEC(IQS9151_ATI_POLL_INTERVAL_MS));
    }

    LOG_ERR("ATI timeout after %dms", timeout_ms);
    return -EIO;
}

static int iqs9151_ack_reset(const struct device *dev) {
    const struct iqs9151_config *cfg = dev->config;
    uint8_t ctrl[2];
    int ret;

    ret = iqs9151_i2c_read(cfg, IQS9151_ADDR_SYSTEM_CONTROL, ctrl, sizeof(ctrl));
    if (ret != 0) {
        LOG_ERR("Read SYSTEM CONTROL(ACK_RESET) failed (%d)", ret);
        return ret;
    }

    uint16_t config = sys_get_le16(ctrl);
    config |= IQS9151_SYS_CTRL_ACK_RESET;
    sys_put_le16(config, ctrl);

    iqs9151_wait_for_ready(dev, 500);

    ret = iqs9151_i2c_write(cfg, IQS9151_ADDR_SYSTEM_CONTROL, ctrl, sizeof(ctrl));
    if (ret != 0) {
        LOG_ERR("Wrte SYSTEM CONTROL(ACK_RESET) failed (%d)", ret);
        return ret;
    }

    k_msleep(IQS9151_RSTD_DELAY_MS);
    return ret;
}

static int iqs9151_wait_for_show_reset(const struct device *dev, uint16_t timeout_ms) {
    const struct iqs9151_config *cfg = dev->config;
    int64_t start_ms = k_uptime_get();

    while ((k_uptime_get() - start_ms) < timeout_ms) {
        uint8_t info[2];
        int ret;

        iqs9151_wait_for_ready(dev, 100);
        ret = iqs9151_i2c_read(cfg, IQS9151_ADDR_INFO_FLAGS, info, sizeof(info));
        if (ret != 0) {
            return ret;
        }

        if ((sys_get_le16(info) & IQS9151_INFO_SHOW_RESET) != 0U) {
            return 0;
        }

        k_sleep(K_MSEC(IQS9151_ATI_POLL_INTERVAL_MS));
    }

    LOG_ERR("Show Reset timeout after %dms", timeout_ms);
    return -EIO;
}

static int iqs9151_sw_reset(const struct device *dev) {
    const struct iqs9151_config *cfg = dev->config;
    uint8_t ctrl[2];
    int ret;

    ret = iqs9151_i2c_read(cfg, IQS9151_ADDR_SYSTEM_CONTROL, ctrl, sizeof(ctrl));
    if (ret != 0) {
        LOG_ERR("Read SYSTEM CONTROL(SW_RESET) failed (%d)", ret);
        return ret;
    }

    uint16_t config = sys_get_le16(ctrl);
    config |= IQS9151_SYS_CTRL_SW_RESET;
    sys_put_le16(config, ctrl);

    iqs9151_wait_for_ready(dev, 500);

    ret = iqs9151_i2c_write(cfg, IQS9151_ADDR_SYSTEM_CONTROL, ctrl, sizeof(ctrl));
    if (ret != 0) {
        LOG_ERR("Wrte SYSTEM CONTROL(SW_RESET) failed (%d)", ret);
        return ret;
    }

    ret = iqs9151_wait_for_show_reset(dev, 3000);
    if (ret != 0) {
        return ret;
    }

    return ret;
}

static void iqs9151_apply_event_mode(uint8_t config_settings[2]) {
    uint16_t settings = sys_get_le16(config_settings);
    settings |= IQS9151_CFG_EVENT_MODE;
    if (IS_ENABLED(CONFIG_INPUT_IQS9151_REPORT_TOUCH)) {
        settings |= IQS9151_CFG_TP_TOUCH_EVENT_EN;
    }
    sys_put_le16(settings, config_settings);
}

static int iqs9151_set_event_mode(const struct device *dev) {
    const struct iqs9151_config *cfg = dev->config;
    uint8_t config_settings[2];

    int ret = iqs9151_i2c_read(cfg, IQS9151_ADDR_CONFIG_SETTINGS, config_settings, sizeof(config_settings));
    if (ret != 0) {
        return ret;
    }

    iqs9151_apply_event_mode(config_settings);
    iqs9151_wait_for_ready(dev, 500);

    return iqs9151_i2c_write(cfg, IQS9151_ADDR_CONFIG_SETTINGS, config_settings, sizeof(config_settings));
}

static int iqs9151_configure(const struct device *dev) {
    const struct iqs9151_config *cfg = dev->config;
    int ret;

    iqs9151_wait_for_ready(dev, 500);

    ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_ALP_COMPENSATION,
                                    iqs9151_alp_compensation,
                                    ARRAY_SIZE(iqs9151_alp_compensation));
    if (ret) {
        return ret;
    }
    ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_SETTINGS_MINOR,
                                    iqs9151_main_config,
                                    ARRAY_SIZE(iqs9151_main_config));
    if (ret) {
        return ret;
    }

    if (cfg->total_rxs > 0U || cfg->total_txs > 0U) {
        /*
         * Write Trackpad Settings block (0x11E2..0x11E5) as an even-aligned
         * 4-byte (2-word) transfer. Writing directly to odd address 0x11E3
         * can be misaligned/ignored by IQS9151, leaving Total Rxs at default.
         */
        uint8_t tp_settings[4] = {
            TRACKPAD_SETTINGS_0_0,
            (cfg->total_rxs > 0U) ? cfg->total_rxs : TRACKPAD_SETTINGS_0_1,
            (cfg->total_txs > 0U) ? cfg->total_txs : TRACKPAD_SETTINGS_1_0,
            TRACKPAD_SETTINGS_1_1,
        };
        ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_TRACKPAD_SETTINGS,
                                   tp_settings, sizeof(tp_settings));
        if (ret) {
            return ret;
        }
    }

    if (cfg->rxtx_map != NULL) {
        uint8_t map_buf[ARRAY_SIZE(iqs9151_rxtx_map)] = {0};
        size_t copy_len = MIN(cfg->rxtx_map_len, sizeof(map_buf));

        memcpy(map_buf, cfg->rxtx_map, copy_len);
        ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_RX_TX_MAPPING,
                                   map_buf, sizeof(map_buf));
        if (ret) {
            return ret;
        }

        /* Keep ALP Rx/Tx enable masks consistent with custom electrode mapping. */
        uint8_t rx_count = (cfg->total_rxs > 0U) ? cfg->total_rxs : TRACKPAD_SETTINGS_0_1;
        uint8_t tx_count = (cfg->total_txs > 0U) ? cfg->total_txs : TRACKPAD_SETTINGS_1_0;
        if ((size_t)rx_count + (size_t)tx_count <= copy_len) {
            uint32_t alp_rx_mask = 0U;
            uint8_t alp_setup[4] = {0, 0, 0, (uint8_t)(ALP_SETUP_3 & 0xF0U)};
            uint8_t alp_tx_enable[6] = {0};

            for (uint8_t i = 0U; i < rx_count; i++) {
                uint8_t ch = map_buf[i];
                if (ch < 24U) {
                    alp_rx_mask |= BIT(ch);
                }
            }
            alp_setup[0] = (uint8_t)(alp_rx_mask & 0xFFU);
            alp_setup[1] = (uint8_t)((alp_rx_mask >> 8) & 0xFFU);
            alp_setup[2] = (uint8_t)((alp_rx_mask >> 16) & 0xFFU);

            for (uint8_t i = 0U; i < tx_count; i++) {
                uint8_t ch = map_buf[rx_count + i];
                if (ch < 44U || ch == 45U) {
                    alp_tx_enable[ch / 8U] |= (uint8_t)BIT(ch % 8U);
                }
            }

            ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_ALP_SETUP,
                                       alp_setup, sizeof(alp_setup));
            if (ret) {
                return ret;
            }
            ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_ALP_TX_ENABLE,
                                       alp_tx_enable, sizeof(alp_tx_enable));
            if (ret) {
                return ret;
            }
        }
    } else {
        ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_RX_TX_MAPPING,
                                   iqs9151_rxtx_map,
                                   ARRAY_SIZE(iqs9151_rxtx_map));
        if (ret) {
            return ret;
        }
    }

    if (cfg->channel_disable != NULL) {
        uint8_t dis_buf[ARRAY_SIZE(iqs9151_channel_disable)] = {0};
        size_t copy_len = MIN(cfg->channel_disable_len, sizeof(dis_buf));

        memcpy(dis_buf, cfg->channel_disable, copy_len);
        ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_CHANNEL_DISABLE,
                                   dis_buf, sizeof(dis_buf));
        if (ret) {
            return ret;
        }
    } else if (cfg->rxtx_map != NULL) {
        uint8_t dis_buf[ARRAY_SIZE(iqs9151_channel_disable)] = {0};

        ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_CHANNEL_DISABLE,
                                   dis_buf, sizeof(dis_buf));
        if (ret) {
            return ret;
        }
    } else {
        ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_CHANNEL_DISABLE,
                                   iqs9151_channel_disable,
                                   ARRAY_SIZE(iqs9151_channel_disable));
        if (ret) {
            return ret;
        }
    }
    ret = iqs9151_write_chunks(dev, cfg, IQS9151_ADDR_SNAP_ENABLE,
                                    iqs9151_snap_enable,
                                    ARRAY_SIZE(iqs9151_snap_enable));
    if (ret) {
        return ret;
    }
    return ret;
}

static int iqs9151_apply_kconfig_overrides(const struct device *dev) {
    BUILD_ASSERT(CONFIG_INPUT_IQS9151_TOUCH_CLEAR_THRESHOLD <=
                     CONFIG_INPUT_IQS9151_TOUCH_SET_THRESHOLD,
                 "IQS9151 touch clear threshold must not exceed set threshold");

    const struct iqs9151_config *cfg = dev->config;
    uint16_t rotate_bits = 0U;
    int ret;

    /* 90/270 are counterclockwise. */
    if (IS_ENABLED(CONFIG_INPUT_IQS9151_ROTATE_90)) {
        rotate_bits = IQS9151_TRACKPAD_SETTING_SWITCH_XY |
                      IQS9151_TRACKPAD_SETTING_FLIP_Y;
    } else if (IS_ENABLED(CONFIG_INPUT_IQS9151_ROTATE_180)) {
        rotate_bits = IQS9151_TRACKPAD_SETTING_FLIP_X |
                      IQS9151_TRACKPAD_SETTING_FLIP_Y;
    } else if (IS_ENABLED(CONFIG_INPUT_IQS9151_ROTATE_270)) {
        rotate_bits = IQS9151_TRACKPAD_SETTING_SWITCH_XY |
                      IQS9151_TRACKPAD_SETTING_FLIP_X;
    }

    uint16_t tp_settings_mask = IQS9151_TRACKPAD_SETTING_FLIP_X |
                                IQS9151_TRACKPAD_SETTING_FLIP_Y |
                                IQS9151_TRACKPAD_SETTING_SWITCH_XY |
                                IQS9151_TRACKPAD_SETTING_IIR_FILTER |
                                IQS9151_TRACKPAD_SETTING_IIR_STATIC |
                                IQS9151_TRACKPAD_SETTING_JITTER_FILTER;
    uint16_t tp_settings_val = rotate_bits;

    if (IS_ENABLED(CONFIG_INPUT_IQS9151_IIR_FILTER_ENABLE)) {
        tp_settings_val |= IQS9151_TRACKPAD_SETTING_IIR_FILTER;
    }
    if (IS_ENABLED(CONFIG_INPUT_IQS9151_IIR_STATIC_FILTER)) {
        tp_settings_val |= IQS9151_TRACKPAD_SETTING_IIR_STATIC;
    }
    if (IS_ENABLED(CONFIG_INPUT_IQS9151_JITTER_FILTER_ENABLE)) {
        tp_settings_val |= IQS9151_TRACKPAD_SETTING_JITTER_FILTER;
    }

    ret = iqs9151_update_bits_u16(cfg, IQS9151_ADDR_TRACKPAD_SETTINGS,
                                  tp_settings_mask, tp_settings_val);
    if (ret != 0) {
        LOG_ERR("Failed to apply trackpad settings (%d)", ret);
        return ret;
    }

    {
        uint8_t touch_thr[2] = {
            (uint8_t)CONFIG_INPUT_IQS9151_TOUCH_SET_THRESHOLD,
            (uint8_t)CONFIG_INPUT_IQS9151_TOUCH_CLEAR_THRESHOLD,
        };
        ret = iqs9151_i2c_write(cfg, IQS9151_ADDR_TOUCH_SET_THRESHOLD,
                                touch_thr, sizeof(touch_thr));
        if (ret != 0) {
            LOG_ERR("Failed to apply touch thresholds (%d)", ret);
            return ret;
        }
    }

    ret = iqs9151_write_u16(cfg, IQS9151_ADDR_X_RESOLUTION,
                            (uint16_t)CONFIG_INPUT_IQS9151_RESOLUTION_X);
    if (ret != 0) {
        LOG_ERR("Failed to apply X resolution (%d)", ret);
        return ret;
    }

    ret = iqs9151_write_u16(cfg, IQS9151_ADDR_Y_RESOLUTION,
                            (uint16_t)CONFIG_INPUT_IQS9151_RESOLUTION_Y);
    if (ret != 0) {
        LOG_ERR("Failed to apply Y resolution (%d)", ret);
        return ret;
    }

    ret = iqs9151_write_u16(cfg, IQS9151_ADDR_TRACKPAD_ATI_TARGET,
                            (uint16_t)CONFIG_INPUT_IQS9151_ATI_TARGETCOUNT);
    if (ret != 0) {
        LOG_ERR("Failed to apply ATI target (%d)", ret);
        return ret;
    }

    ret = iqs9151_write_u16(cfg, IQS9151_ADDR_XY_DYNAMIC_FILTER_BOTTOM_SPEED,
                            (uint16_t)CONFIG_INPUT_IQS9151_DYNAMIC_FILTER_BOTTOM_SPEED);
    if (ret != 0) {
        LOG_ERR("Failed to apply dynamic filter bottom speed (%d)", ret);
        return ret;
    }

    ret = iqs9151_write_u16(cfg, IQS9151_ADDR_XY_DYNAMIC_FILTER_TOP_SPEED,
                            (uint16_t)CONFIG_INPUT_IQS9151_DYNAMIC_FILTER_TOP_SPEED);
    if (ret != 0) {
        LOG_ERR("Failed to apply dynamic filter top speed (%d)", ret);
        return ret;
    }

    {
        uint8_t filter_betas[2] = {
            (uint8_t)CONFIG_INPUT_IQS9151_DYNAMIC_FILTER_BOTTOM_BETA,
            (uint8_t)CONFIG_INPUT_IQS9151_STATIC_FILTER_BETA,
        };
        ret = iqs9151_i2c_write(cfg, IQS9151_ADDR_XY_DYNAMIC_FILTER_BOTTOM_BETA,
                                filter_betas, sizeof(filter_betas));
        if (ret != 0) {
            LOG_ERR("Failed to apply filter betas (%d)", ret);
            return ret;
        }
    }

    ret = iqs9151_update_bits_u16(
        cfg, IQS9151_ADDR_JITTER_FILTER_DELTA, 0x00FFU,
        (uint16_t)(uint8_t)CONFIG_INPUT_IQS9151_JITTER_FILTER_DELTA);
    if (ret != 0) {
        LOG_ERR("Failed to apply jitter filter delta (%d)", ret);
        return ret;
    }

    return 0;
}

static int iqs9151_init(const struct device *dev) {
    const struct iqs9151_config *cfg = dev->config;
    struct iqs9151_data *data = dev->data;
    int ret;
    data->dev = dev;

    LOG_DBG("Initialization Start");

    if (!device_is_ready(cfg->i2c.bus)) {
        LOG_ERR("I2C bus not ready");
        return -ENODEV;
    }

    if (!cfg->irq_gpio.port) {
        LOG_ERR("IRQ GPIO not defined");
        return -ENODEV;
    }
    if (!device_is_ready(cfg->irq_gpio.port)) {
        LOG_ERR("IRQ GPIO not ready");
        return -ENODEV;
    }
    ret = gpio_pin_configure_dt(&cfg->irq_gpio, GPIO_INPUT);
    if (ret) {
        return ret;
    }

    iqs9151_wait_for_ready(dev, 500);
    
    // Check Product Number
    ret = iqs9151_check_product_number(dev);
    if (ret != 0) {
        return ret;
    }

    iqs9151_wait_for_ready(dev, 500);

    // SW Reset (Show Reset wait + ACK)
    ret = iqs9151_sw_reset(dev);
    if (ret) {
        LOG_ERR("SW Reset failed (%d)", ret);
        return ret;
    }
    LOG_DBG("SW Reset complete");

    iqs9151_wait_for_ready(dev, 500);

    // ACK Reset
    ret = iqs9151_ack_reset(dev);
    if (ret) {
        LOG_ERR("Reset flag clear failed (%d)", ret);
        return ret;
    }
    LOG_DBG("ACK Reset complete");

    iqs9151_wait_for_ready(dev, 500);

    // Setup Initial Config
    ret = iqs9151_configure(dev);
    if (ret != 0) {
        LOG_ERR("Device configuration failed: %d", ret);
        return ret;
    }
    LOG_DBG("Setup Initial Config complete");

    iqs9151_wait_for_ready(dev, 100);

    ret = iqs9151_apply_kconfig_overrides(dev);
    if (ret != 0) {
        LOG_ERR("Kconfig override apply failed: %d", ret);
        return ret;
    }
    LOG_DBG("Kconfig overrides applied");

    iqs9151_wait_for_ready(dev, 100);

    // ATI
    ret = iqs9151_run_ati(cfg);
    if (ret) {
        LOG_ERR("ATI request failed (%d)", ret);
        return ret;
    }
    LOG_DBG("ATI requested");

    ret = iqs9151_wait_for_ati(dev, IQS9151_ATI_TIMEOUT_MS);
    if (ret != 0) {
        LOG_ERR("ATI failed (%d)", ret);
        return ret;
    }
    LOG_DBG("TP ATI complete");

    // Setup IRQ Call Back
    k_work_init(&data->work, iqs9151_work_cb);
    k_work_init_delayable(&data->one_finger_click_work, iqs9151_one_finger_click_work_cb);
    k_work_init_delayable(&data->drag_lock_timeout_work,
                          iqs9151_drag_lock_timeout_work_cb);
    k_work_init_delayable(&data->two_finger_click_work, iqs9151_two_finger_click_work_cb);
    k_work_init_delayable(&data->three_finger_click_work, iqs9151_three_finger_click_work_cb);
    k_work_init_delayable(&data->inertia_scroll_work, iqs9151_inertia_scroll_work_cb);
    k_work_init_delayable(&data->inertia_cursor_work, iqs9151_inertia_cursor_work_cb);
    iqs9151_inertia_state_reset(&data->inertia_scroll);
    iqs9151_inertia_state_reset(&data->inertia_cursor);
    iqs9151_ema_reset(&data->scroll_ema_x_fp, &data->scroll_ema_y_fp);
    iqs9151_ema_reset(&data->cursor_ema_x_fp, &data->cursor_ema_y_fp);
    iqs9151_motion_history_reset(&data->scroll_motion_history);
    iqs9151_motion_history_reset(&data->cursor_motion_history);
    iqs9151_one_finger_reset(&data->one_finger);
    iqs9151_two_finger_reset(&data->two_finger);
    iqs9151_clear_drag_lock(data);
    iqs9151_clear_one_finger_click_pending(data);
    iqs9151_clear_two_finger_click_pending(data);
    iqs9151_clear_three_finger_click_pending(data);
    data->two_finger_one_lead_valid = false;
    data->two_finger_tail_suppresses_cursor = false;
    data->three_finger_one_lead_valid = false;
    data->three_finger_two_lead_valid = false;
    iqs9151_three_finger_reset(data);
    data->hold_button = 0U;
    iqs9151_reset_finger_history(data);
    iqs9151_reset_1f_strength_state(data);
    gpio_init_callback(&data->gpio_cb, iqs9151_gpio_cb,
                        BIT(cfg->irq_gpio.pin));
    ret = gpio_add_callback(cfg->irq_gpio.port, &data->gpio_cb);
    if (ret < 0) {
        LOG_ERR("Failed to set DR callback: %d", ret);
        return -EIO;
    }

    iqs9151_wait_for_ready(dev, 100);

    // Set Event Mode
    ret = iqs9151_set_event_mode(dev);
    if (ret) {
        LOG_ERR("Set Event Mode failed (%d)", ret);
        return ret;
    }
    LOG_DBG("Set Event Mode complete complete");

    // start IRQ
    iqs9151_set_interrupt(dev, true);
    LOG_DBG("Initialization complete");
    return 0;
}

#ifdef CONFIG_INPUT_IQS9151_TEST
void iqs9151_test_apply_event_mode(uint8_t config_settings[2]) {
    iqs9151_apply_event_mode(config_settings);
}

size_t iqs9151_test_context_size(void) {
    return sizeof(struct iqs9151_data);
}

void iqs9151_test_context_init(void *ctx, const struct device *dev) {
    struct iqs9151_data *data = (struct iqs9151_data *)ctx;

    memset(data, 0, sizeof(*data));
    data->dev = dev;
    k_work_init(&data->work, iqs9151_work_cb);
    k_work_init_delayable(&data->one_finger_click_work, iqs9151_one_finger_click_work_cb);
    k_work_init_delayable(&data->drag_lock_timeout_work,
                          iqs9151_drag_lock_timeout_work_cb);
    k_work_init_delayable(&data->two_finger_click_work, iqs9151_two_finger_click_work_cb);
    k_work_init_delayable(&data->three_finger_click_work, iqs9151_three_finger_click_work_cb);
    k_work_init_delayable(&data->inertia_scroll_work, iqs9151_inertia_scroll_work_cb);
    k_work_init_delayable(&data->inertia_cursor_work, iqs9151_inertia_cursor_work_cb);
    iqs9151_inertia_state_reset(&data->inertia_scroll);
    iqs9151_inertia_state_reset(&data->inertia_cursor);
    iqs9151_ema_reset(&data->scroll_ema_x_fp, &data->scroll_ema_y_fp);
    iqs9151_ema_reset(&data->cursor_ema_x_fp, &data->cursor_ema_y_fp);
    iqs9151_motion_history_reset(&data->scroll_motion_history);
    iqs9151_motion_history_reset(&data->cursor_motion_history);
    iqs9151_one_finger_reset(&data->one_finger);
    iqs9151_two_finger_reset(&data->two_finger);
    iqs9151_clear_drag_lock(data);
    iqs9151_clear_one_finger_click_pending(data);
    iqs9151_clear_two_finger_click_pending(data);
    iqs9151_clear_three_finger_click_pending(data);
    data->two_finger_one_lead_valid = false;
    data->two_finger_tail_suppresses_cursor = false;
    data->three_finger_one_lead_valid = false;
    data->three_finger_two_lead_valid = false;
    iqs9151_three_finger_reset(data);
    data->hold_button = 0U;
    iqs9151_reset_finger_history(data);
    iqs9151_reset_1f_strength_state(data);
}

void iqs9151_test_cancel_pending_work(void *ctx) {
    struct iqs9151_data *data = (struct iqs9151_data *)ctx;

    (void)k_work_cancel_delayable(&data->one_finger_click_work);
    (void)k_work_cancel_delayable(&data->drag_lock_timeout_work);
    (void)k_work_cancel_delayable(&data->two_finger_click_work);
    (void)k_work_cancel_delayable(&data->three_finger_click_work);
    (void)k_work_cancel_delayable(&data->inertia_scroll_work);
    (void)k_work_cancel_delayable(&data->inertia_cursor_work);
    (void)k_work_cancel(&data->work);
}

void iqs9151_test_process_frame(void *ctx,
                                const struct iqs9151_test_frame *frame,
                                int64_t now_ms) {
    struct iqs9151_data *data = (struct iqs9151_data *)ctx;
    const struct iqs9151_frame internal_frame = {
        .rel_x = frame->rel_x,
        .rel_y = frame->rel_y,
        .info_flags = frame->info_flags,
        .trackpad_flags = frame->trackpad_flags,
        .finger_count = frame->finger_count,
        .finger1_x = frame->finger1_x,
        .finger1_y = frame->finger1_y,
        .finger1_strength = frame->finger1_strength,
        .finger1_area = frame->finger1_area,
        .finger2_x = frame->finger2_x,
        .finger2_y = frame->finger2_y,
    };

    iqs9151_process_frame(data, &internal_frame, now_ms);
}

void iqs9151_test_set_event_hook(iqs9151_test_event_hook_t hook, void *user_data) {
    iqs9151_test_hook.hook = hook;
    iqs9151_test_hook.user_data = user_data;
}

uint16_t iqs9151_test_hold_button(const void *ctx) {
    const struct iqs9151_data *data = (const struct iqs9151_data *)ctx;

    return data->hold_button;
}

uint16_t iqs9151_test_drag_lock_button(const void *ctx) {
    const struct iqs9151_data *data = (const struct iqs9151_data *)ctx;

    return data->drag_lock_button;
}

bool iqs9151_test_one_finger_drag_locked(const void *ctx) {
    const struct iqs9151_data *data = (const struct iqs9151_data *)ctx;

    return data->drag_lock_button == INPUT_BTN_0;
}

void iqs9151_test_force_hold_button(void *ctx, uint16_t button) {
    struct iqs9151_data *data = (struct iqs9151_data *)ctx;

    data->hold_button = button;
}

uint8_t iqs9151_test_prev_finger_count(const void *ctx) {
    const struct iqs9151_data *data = (const struct iqs9151_data *)ctx;

    return data->prev_frame.finger_count;
}

bool iqs9151_test_cursor_inertia_active(const void *ctx) {
    const struct iqs9151_data *data = (const struct iqs9151_data *)ctx;

    return data->inertia_cursor.active;
}

bool iqs9151_test_scroll_inertia_active(const void *ctx) {
    const struct iqs9151_data *data = (const struct iqs9151_data *)ctx;

    return data->inertia_scroll.active;
}

void iqs9151_test_force_pinch_session(void *ctx, bool active) {
    struct iqs9151_data *data = (struct iqs9151_data *)ctx;

    data->two_finger.active = active;
    data->two_finger.mode = active ? IQS9151_2F_MODE_PINCH : IQS9151_2F_MODE_NONE;
}
#endif

#define IQS9151_RXTX_MAP_DEFINE(inst)                                                \
    COND_CODE_1(DT_INST_NODE_HAS_PROP(inst, rx_tx_mapping),                          \
                (static const uint8_t iqs9151_dt_rxtx_map_##inst[] =                 \
                     DT_INST_PROP(inst, rx_tx_mapping);                              \
                 BUILD_ASSERT(ARRAY_SIZE(iqs9151_dt_rxtx_map_##inst) <=              \
                                  ARRAY_SIZE(iqs9151_rxtx_map),                      \
                              "iqs9151 rx-tx-mapping exceeds 46 bytes");),           \
                ())

#define IQS9151_CH_DISABLE_DEFINE(inst)                                              \
    COND_CODE_1(DT_INST_NODE_HAS_PROP(inst, channel_disable),                        \
                (static const uint8_t iqs9151_dt_ch_disable_##inst[] =               \
                     DT_INST_PROP(inst, channel_disable);                            \
                 BUILD_ASSERT(ARRAY_SIZE(iqs9151_dt_ch_disable_##inst) <=            \
                                  ARRAY_SIZE(iqs9151_channel_disable),               \
                              "iqs9151 channel-disable exceeds 88 bytes");),         \
                ())

#define IQS9151_INIT(inst)                                                           \
    IQS9151_RXTX_MAP_DEFINE(inst)                                                    \
    IQS9151_CH_DISABLE_DEFINE(inst)                                                  \
    static const struct iqs9151_config iqs9151_config_##inst = {                     \
        .i2c = I2C_DT_SPEC_INST_GET(inst),                                           \
        .irq_gpio = GPIO_DT_SPEC_INST_GET(inst, irq_gpios),                          \
        .total_rxs = DT_INST_PROP_OR(inst, total_rxs, 0),                            \
        .total_txs = DT_INST_PROP_OR(inst, total_txs, 0),                            \
        .rxtx_map = COND_CODE_1(DT_INST_NODE_HAS_PROP(inst, rx_tx_mapping),          \
                                (iqs9151_dt_rxtx_map_##inst), (NULL)),               \
        .rxtx_map_len = COND_CODE_1(DT_INST_NODE_HAS_PROP(inst, rx_tx_mapping),      \
                                    (ARRAY_SIZE(iqs9151_dt_rxtx_map_##inst)), (0)),  \
        .channel_disable = COND_CODE_1(DT_INST_NODE_HAS_PROP(inst, channel_disable), \
                                       (iqs9151_dt_ch_disable_##inst), (NULL)),      \
        .channel_disable_len =                                                       \
            COND_CODE_1(DT_INST_NODE_HAS_PROP(inst, channel_disable),                \
                        (ARRAY_SIZE(iqs9151_dt_ch_disable_##inst)), (0)),            \
    };                                                                               \
    static struct iqs9151_data iqs9151_data_##inst;                                  \
    DEVICE_DT_INST_DEFINE(inst, iqs9151_init, NULL,                                  \
                          &iqs9151_data_##inst,                                      \
                          &iqs9151_config_##inst, POST_KERNEL,                       \
                          CONFIG_INPUT_IQS9151_INIT_PRIORITY, NULL);

DT_INST_FOREACH_STATUS_OKAY(IQS9151_INIT);
