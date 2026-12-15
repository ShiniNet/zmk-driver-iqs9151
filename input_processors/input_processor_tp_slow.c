/*
 * Momentary trackpad slow-mode input processor (zmk,input-processor-tp-slow).
 *
 * Applies cursor and scroll deceleration on Central while any
 * &tp_slow <cursor_pct> <scroll_pct> binding is held.
 */

#define DT_DRV_COMPAT zmk_input_processor_tp_slow

#include <zephyr/device.h>
#include <zephyr/dt-bindings/input/input-event-codes.h>
#include <zephyr/kernel.h>
#include <zephyr/spinlock.h>
#include <zephyr/sys/util.h>
#include <drivers/input_processor.h>

#include <zmk/tp_slow.h>

#define TP_SLOW_MAX_ACTIVE 4U

struct tp_slow_slot {
    bool in_use;
    uint32_t position;
    int16_t cursor_pct;
    int16_t scroll_pct;
};

static struct k_spinlock tp_slow_lock;
static struct tp_slow_slot tp_slow_slots[TP_SLOW_MAX_ACTIVE];

void zmk_tp_slow_press(uint32_t position, int16_t cursor_pct, int16_t scroll_pct) {
    const int16_t c_pct = (int16_t)CLAMP(cursor_pct, 10, 100);
    const int16_t s_pct = (int16_t)CLAMP(scroll_pct, 10, 100);

    k_spinlock_key_t key = k_spin_lock(&tp_slow_lock);
    int free_idx = -1;
    for (size_t i = 0; i < ARRAY_SIZE(tp_slow_slots); i++) {
        if (tp_slow_slots[i].in_use && tp_slow_slots[i].position == position) {
            tp_slow_slots[i].cursor_pct = c_pct;
            tp_slow_slots[i].scroll_pct = s_pct;
            k_spin_unlock(&tp_slow_lock, key);
            return;
        }
        if (!tp_slow_slots[i].in_use && free_idx < 0) {
            free_idx = (int)i;
        }
    }
    if (free_idx >= 0) {
        tp_slow_slots[free_idx].in_use = true;
        tp_slow_slots[free_idx].position = position;
        tp_slow_slots[free_idx].cursor_pct = c_pct;
        tp_slow_slots[free_idx].scroll_pct = s_pct;
    }
    k_spin_unlock(&tp_slow_lock, key);
}

void zmk_tp_slow_release(uint32_t position) {
    k_spinlock_key_t key = k_spin_lock(&tp_slow_lock);
    for (size_t i = 0; i < ARRAY_SIZE(tp_slow_slots); i++) {
        if (tp_slow_slots[i].in_use && tp_slow_slots[i].position == position) {
            tp_slow_slots[i].in_use = false;
            tp_slow_slots[i].position = 0U;
            tp_slow_slots[i].cursor_pct = 100;
            tp_slow_slots[i].scroll_pct = 100;
        }
    }
    k_spin_unlock(&tp_slow_lock, key);
}

bool zmk_tp_slow_get_active(int16_t *cursor_pct, int16_t *scroll_pct) {
    bool active = false;
    int16_t min_cursor = 100;
    int16_t min_scroll = 100;

    k_spinlock_key_t key = k_spin_lock(&tp_slow_lock);
    for (size_t i = 0; i < ARRAY_SIZE(tp_slow_slots); i++) {
        if (tp_slow_slots[i].in_use) {
            active = true;
            if (tp_slow_slots[i].cursor_pct < min_cursor) {
                min_cursor = tp_slow_slots[i].cursor_pct;
            }
            if (tp_slow_slots[i].scroll_pct < min_scroll) {
                min_scroll = tp_slow_slots[i].scroll_pct;
            }
        }
    }
    k_spin_unlock(&tp_slow_lock, key);

    if (active) {
        if (cursor_pct != NULL) {
            *cursor_pct = min_cursor;
        }
        if (scroll_pct != NULL) {
            *scroll_pct = min_scroll;
        }
    }
    return active;
}

#if DT_HAS_COMPAT_STATUS_OKAY(DT_DRV_COMPAT)

struct tp_slow_data {
    int16_t rem_x;
    int16_t rem_y;
    int16_t rem_wheel;
    int16_t rem_hwheel;
};

static int tp_slow_handle_event(const struct device *dev, struct input_event *event,
                                uint32_t param1, uint32_t param2,
                                struct zmk_input_processor_state *state) {
    ARG_UNUSED(param1);
    ARG_UNUSED(param2);
    ARG_UNUSED(state);

    struct tp_slow_data *data = dev->data;
    int16_t cursor_pct = 100;
    int16_t scroll_pct = 100;

    if (!zmk_tp_slow_get_active(&cursor_pct, &scroll_pct)) {
        data->rem_x = 0;
        data->rem_y = 0;
        data->rem_wheel = 0;
        data->rem_hwheel = 0;
        return ZMK_INPUT_PROC_CONTINUE;
    }

    if (event->type != INPUT_EV_REL) {
        return ZMK_INPUT_PROC_CONTINUE;
    }

    int16_t pct;
    int16_t *rem;
    switch (event->code) {
    case INPUT_REL_X:
        pct = cursor_pct;
        rem = &data->rem_x;
        break;
    case INPUT_REL_Y:
        pct = cursor_pct;
        rem = &data->rem_y;
        break;
    case INPUT_REL_WHEEL:
        pct = scroll_pct;
        rem = &data->rem_wheel;
        break;
    case INPUT_REL_HWHEEL:
        pct = scroll_pct;
        rem = &data->rem_hwheel;
        break;
    default:
        return ZMK_INPUT_PROC_CONTINUE;
    }

    if (pct >= 100) {
        *rem = 0;
        return ZMK_INPUT_PROC_CONTINUE;
    }

    const int32_t num = (int32_t)event->value * (int32_t)pct + (int32_t)(*rem);
    const int32_t scaled = num / 100;
    *rem = (int16_t)(num - (scaled * 100));
    event->value = scaled;
    return ZMK_INPUT_PROC_CONTINUE;
}

static struct zmk_input_processor_driver_api tp_slow_driver_api = {
    .handle_event = tp_slow_handle_event,
};

#define TP_SLOW_IP_INST(n)                                                                         \
    static struct tp_slow_data tp_slow_data_##n;                                                   \
    DEVICE_DT_INST_DEFINE(n, NULL, NULL, &tp_slow_data_##n, NULL, POST_KERNEL,                     \
                          CONFIG_KERNEL_INIT_PRIORITY_DEFAULT, &tp_slow_driver_api);

DT_INST_FOREACH_STATUS_OKAY(TP_SLOW_IP_INST)

#endif /* DT_HAS_COMPAT_STATUS_OKAY(DT_DRV_COMPAT) */
