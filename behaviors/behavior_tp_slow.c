/*
 * Momentary trackpad slow-mode behavior (&tp_slow <cursor_pct> <scroll_pct>).
 *
 * Holding a key or combo bound to &tp_slow activates Central-side cursor and
 * scroll deceleration via zmk,input-processor-tp-slow using the percentages
 * specified directly in the keymap binding (10..100%; 100 = no slowdown).
 */

#define DT_DRV_COMPAT zmk_behavior_tp_slow

#include <zephyr/device.h>
#include <drivers/behavior.h>
#include <zmk/behavior.h>
#include <zmk/tp_slow.h>

#if DT_HAS_COMPAT_STATUS_OKAY(DT_DRV_COMPAT)

static int behavior_tp_slow_binding_pressed(struct zmk_behavior_binding *binding,
                                            struct zmk_behavior_binding_event event) {
    zmk_tp_slow_press(event.position, (int16_t)binding->param1, (int16_t)binding->param2);
    return ZMK_BEHAVIOR_OPAQUE;
}

static int behavior_tp_slow_binding_released(struct zmk_behavior_binding *binding,
                                             struct zmk_behavior_binding_event event) {
    ARG_UNUSED(binding);

    zmk_tp_slow_release(event.position);
    return ZMK_BEHAVIOR_OPAQUE;
}

#if IS_ENABLED(CONFIG_ZMK_BEHAVIOR_METADATA)
static const struct behavior_parameter_value_metadata tp_slow_cursor_param[] = {
    {
        .display_name = "Cursor %",
        .type = BEHAVIOR_PARAMETER_VALUE_TYPE_RANGE,
        .range = {.min = 10, .max = 100},
    },
};

static const struct behavior_parameter_value_metadata tp_slow_scroll_param[] = {
    {
        .display_name = "Scroll %",
        .type = BEHAVIOR_PARAMETER_VALUE_TYPE_RANGE,
        .range = {.min = 10, .max = 100},
    },
};

static const struct behavior_parameter_metadata_set tp_slow_metadata_sets[] = {
    {
        .param1_values = tp_slow_cursor_param,
        .param1_values_len = ARRAY_SIZE(tp_slow_cursor_param),
        .param2_values = tp_slow_scroll_param,
        .param2_values_len = ARRAY_SIZE(tp_slow_scroll_param),
    },
};

static const struct behavior_parameter_metadata tp_slow_metadata = {
    .sets_len = ARRAY_SIZE(tp_slow_metadata_sets),
    .sets = tp_slow_metadata_sets,
};
#endif

static const struct behavior_driver_api behavior_tp_slow_driver_api = {
    .binding_pressed = behavior_tp_slow_binding_pressed,
    .binding_released = behavior_tp_slow_binding_released,
#if IS_ENABLED(CONFIG_ZMK_BEHAVIOR_METADATA)
    .parameter_metadata = &tp_slow_metadata,
#endif
};

#define TP_SLOW_BEHAVIOR_INST(n)                                                                   \
    BEHAVIOR_DT_INST_DEFINE(n, NULL, NULL, NULL, NULL, POST_KERNEL,                                \
                            CONFIG_KERNEL_INIT_PRIORITY_DEFAULT, &behavior_tp_slow_driver_api);

DT_INST_FOREACH_STATUS_OKAY(TP_SLOW_BEHAVIOR_INST)

#endif /* DT_HAS_COMPAT_STATUS_OKAY(DT_DRV_COMPAT) */
