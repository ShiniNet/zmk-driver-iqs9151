#include <zephyr/input/input.h>
#include <zephyr/ztest.h>

#include <zmk/iqs9151_config.h>

#include "iqs9151_regs.h"
#include "iqs9151_test.h"

#include <string.h>

#define IQS9151_TEST_CTX_BUF_SIZE 1536
#define IQS9151_TEST_MAX_EVENTS 32

struct event_log {
    struct iqs9151_test_event events[IQS9151_TEST_MAX_EVENTS];
    size_t count;
    size_t touch_count;
    bool touching;
};

struct iqs9151_work_cb_fixture {
    uint8_t ctx[IQS9151_TEST_CTX_BUF_SIZE];
    struct event_log log;
};

int input_report(const struct device *dev,
                 uint8_t type, uint16_t code, int32_t value, bool sync,
                 k_timeout_t timeout) {
    ARG_UNUSED(dev);
    ARG_UNUSED(type);
    ARG_UNUSED(code);
    ARG_UNUSED(value);
    ARG_UNUSED(sync);
    ARG_UNUSED(timeout);
    return 0;
}

static void record_event(const struct iqs9151_test_event *event, void *user_data) {
    struct event_log *log = (struct event_log *)user_data;

    if (event->type == IQS9151_TEST_EVENT_KEY && event->code == INPUT_BTN_TOUCH) {
        zassert_true(event->sync);
        zassert_not_equal(log->touching, event->value);
        log->touching = event->value;
        log->touch_count++;
        return;
    }

    if (log->count >= IQS9151_TEST_MAX_EVENTS) {
        return;
    }

    log->events[log->count++] = *event;
}

static struct iqs9151_test_frame make_frame(uint8_t finger_count,
                                            uint16_t trackpad_flags,
                                            int16_t rel_x, int16_t rel_y,
                                            uint16_t info_flags,
                                            uint16_t finger1_x, uint16_t finger1_y,
                                            uint16_t finger2_x, uint16_t finger2_y) {
    return (struct iqs9151_test_frame){
        .rel_x = rel_x,
        .rel_y = rel_y,
        .info_flags = info_flags,
        .trackpad_flags = trackpad_flags,
        .finger_count = finger_count,
        .finger1_x = finger1_x,
        .finger1_y = finger1_y,
        .finger2_x = finger2_x,
        .finger2_y = finger2_y,
    };
}

static void *iqs9151_work_cb_setup(void) {
    static struct iqs9151_work_cb_fixture fixture;
    const size_t ctx_size = iqs9151_test_context_size();

    zassert_true(ctx_size <= sizeof(fixture.ctx),
                 "Context buffer too small: %u > %u",
                 (unsigned int)ctx_size,
                 (unsigned int)sizeof(fixture.ctx));
    memset(&fixture, 0, sizeof(fixture));
    iqs9151_test_context_init(fixture.ctx, NULL);
    iqs9151_test_set_event_hook(record_event, &fixture.log);
    return &fixture;
}

static void iqs9151_work_cb_before(void *fixture_ptr) {
    struct iqs9151_work_cb_fixture *fixture =
        (struct iqs9151_work_cb_fixture *)fixture_ptr;

    memset(&fixture->log, 0, sizeof(fixture->log));
    iqs9151_reset_runtime_config();
    iqs9151_test_cancel_pending_work(fixture->ctx);
    iqs9151_test_context_init(fixture->ctx, NULL);
    iqs9151_test_set_event_hook(record_event, &fixture->log);
}

ZTEST(iqs9151_work_cb, test_event_mode_preserves_settings_and_enables_touch_if_requested) {
    uint8_t settings[] = {0x0e, 0x06};
    iqs9151_test_apply_event_mode(settings);
    zassert_equal(settings[0], 0x0e);
    zassert_equal(settings[1], IS_ENABLED(CONFIG_INPUT_IQS9151_REPORT_TOUCH) ? 0x27 : 0x07);
}

ZTEST_F(iqs9151_work_cb, test_touch_tracks_first_and_last_finger) {
    const bool enabled = IS_ENABLED(CONFIG_INPUT_IQS9151_REPORT_TOUCH);
    const uint8_t counts[] = {0, 1, 1, 2, 3, 1, 0, 0, 2};
    for (size_t i = 0; i < ARRAY_SIZE(counts); i++) {
        struct iqs9151_test_frame frame = {.finger_count = counts[i]};
        iqs9151_test_process_frame(fixture->ctx, &frame, i * 500);
        zassert_equal(fixture->log.touching, enabled && counts[i] > 0);
    }
    zassert_equal(fixture->log.touch_count, enabled ? 3 : 0);

    struct iqs9151_test_frame reset = {.info_flags = IQS9151_INFO_SHOW_RESET, .finger_count = 2};
    iqs9151_test_process_frame(fixture->ctx, &reset, 4500);
    zassert_false(fixture->log.touching);
    zassert_equal(fixture->log.touch_count, enabled ? 4 : 0);

    const struct iqs9151_test_frame contact = {.finger_count = 2};
    iqs9151_test_process_frame(fixture->ctx, &contact, 5000);
    zassert_equal(fixture->log.touching, enabled);
    zassert_equal(fixture->log.touch_count, enabled ? 5 : 0);
}

ZTEST_F(iqs9151_work_cb, test_show_reset_releases_pinch_and_clears_state) {
    const struct iqs9151_test_frame show_reset_frame =
        make_frame(2U, 2U, 0, 0, IQS9151_INFO_SHOW_RESET, 0, 0, 0, 0);

    iqs9151_test_force_pinch_session(fixture->ctx, true);
    iqs9151_test_process_frame(fixture->ctx, &show_reset_frame, 10);

    zassert_equal(fixture->log.count, 1U, "Unexpected event count");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Not a key event");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_7, "Unexpected key code");
    zassert_equal(fixture->log.events[0].value, 0, "Expected pinch release");
    zassert_false(iqs9151_test_scroll_inertia_active(fixture->ctx),
                  "Scroll inertia should be inactive");
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Cursor inertia should be inactive");
    zassert_equal(iqs9151_test_prev_finger_count(fixture->ctx), 0U,
                  "Previous frame should be reset");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared");
}

ZTEST_F(iqs9151_work_cb, test_one_finger_release_starts_cursor_inertia) {
    const struct iqs9151_test_frame one_start =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   24, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame one_move =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   20, 0, 0, 140, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &one_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &one_move, 10);
    iqs9151_test_process_frame(fixture->ctx, &release, 20);

    zassert_true(iqs9151_test_cursor_inertia_active(fixture->ctx),
                 "Cursor inertia should start on release");
    zassert_equal(iqs9151_test_prev_finger_count(fixture->ctx), 0U,
                  "Previous frame should track release");
    zassert_equal(fixture->log.count, 4U,
                  "Only REL events from movement frames are expected");
    for (size_t i = 0; i < fixture->log.count; i++) {
        zassert_equal(fixture->log.events[i].type, IQS9151_TEST_EVENT_REL,
                      "Unexpected non-REL event at idx %u", (unsigned int)i);
    }
}

ZTEST_F(iqs9151_work_cb, test_one_finger_release_after_stale_gap_does_not_start_cursor_inertia) {
    const struct iqs9151_test_frame one_start =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   24, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame one_move =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   20, 0, 0, 140, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &one_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &one_move, 10);
    iqs9151_test_process_frame(fixture->ctx, &release, 80);

    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Cursor inertia should stay off after a stale release");
    zassert_equal(fixture->log.count, 4U,
                  "Only REL events from active movement frames are expected");
}

ZTEST_F(iqs9151_work_cb, test_one_finger_release_after_slowdown_does_not_start_cursor_inertia) {
    const struct iqs9151_test_frame fast_start =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   14, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame fast_move =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   12, 0, 0, 112, 100, 0, 0);
    const struct iqs9151_test_frame slow_1 =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   1, 0, 0, 113, 100, 0, 0);
    const struct iqs9151_test_frame slow_2 =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   1, 0, 0, 114, 100, 0, 0);
    const struct iqs9151_test_frame slow_3 =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   1, 0, 0, 115, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &fast_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &fast_move, 10);
    iqs9151_test_process_frame(fixture->ctx, &slow_1, 20);
    iqs9151_test_process_frame(fixture->ctx, &slow_2, 30);
    iqs9151_test_process_frame(fixture->ctx, &slow_3, 40);
    iqs9151_test_process_frame(fixture->ctx, &release, 50);

    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Cursor inertia should stay off after slowing down before release");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_scroll_reports_and_starts_scroll_inertia) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame two_scroll =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 160, 100, 260, 100);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &two_scroll, 10);
    iqs9151_test_process_frame(fixture->ctx, &release, 20);

    zassert_true(iqs9151_test_scroll_inertia_active(fixture->ctx),
                 "Scroll inertia should start on 2F scroll release");
    zassert_equal(iqs9151_test_prev_finger_count(fixture->ctx), 0U,
                  "Previous frame should track release");
    zassert_equal(fixture->log.count, 1U,
                  "Expected a single horizontal wheel event during scroll");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_REL, "Not a REL event");
    zassert_equal(fixture->log.events[0].code, INPUT_REL_HWHEEL, "Unexpected REL code");
    zassert_equal(fixture->log.events[0].value, -60, "Unexpected HWHEEL delta");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_scroll_release_after_stale_gap_does_not_start_inertia) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame two_scroll =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 160, 100, 260, 100);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &two_scroll, 10);
    iqs9151_test_process_frame(fixture->ctx, &release, 80);

    zassert_false(iqs9151_test_scroll_inertia_active(fixture->ctx),
                  "Scroll inertia should stay off after a stale release");
}

ZTEST_F(iqs9151_work_cb, test_new_one_finger_touch_cancels_scroll_inertia) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame two_scroll =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 160, 100, 260, 100);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame one_start =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   18, 0, 0, 120, 100, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &two_scroll, 10);
    iqs9151_test_process_frame(fixture->ctx, &release, 20);

    zassert_true(iqs9151_test_scroll_inertia_active(fixture->ctx),
                 "Scroll inertia should start on 2F scroll release");

    iqs9151_test_process_frame(fixture->ctx, &one_start, 30);

    zassert_false(iqs9151_test_scroll_inertia_active(fixture->ctx),
                  "A new 1F touch should cancel scroll inertia");
    zassert_equal(fixture->log.count, 3U,
                  "Expected one scroll REL event plus one 1F cursor frame");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_REL, "Event[1] not REL");
    zassert_equal(fixture->log.events[1].code, INPUT_REL_X, "Event[1] should be REL_X");
    zassert_equal(fixture->log.events[1].value, 18, "Event[1] unexpected REL_X value");
    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_REL, "Event[2] not REL");
    zassert_equal(fixture->log.events[2].code, INPUT_REL_Y, "Event[2] should be REL_Y");
    zassert_equal(fixture->log.events[2].value, 0, "Event[2] unexpected REL_Y value");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_scroll_tail_two_to_one_to_zero_suppresses_cursor_path) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame two_scroll =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 160, 100, 260, 100);
    const struct iqs9151_test_frame one_tail_move =
        make_frame(1U,
                   IQS9151_TP_FINGER2_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   11, -9, 0, UINT16_MAX, UINT16_MAX, 260, 140);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &two_scroll, 10);
    iqs9151_test_process_frame(fixture->ctx, &one_tail_move, 20);
    iqs9151_test_process_frame(fixture->ctx, &release, 30);

    zassert_true(iqs9151_test_scroll_inertia_active(fixture->ctx),
                 "Scroll inertia should start on 2F scroll release");
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Cursor inertia must stay off for a 2F scroll tail");
    zassert_equal(fixture->log.count, 1U,
                  "Only the 2F scroll REL event should be reported");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_REL, "Not a REL event");
    zassert_equal(fixture->log.events[0].code, INPUT_REL_HWHEEL, "Unexpected REL code");
    zassert_equal(fixture->log.events[0].value, -60, "Unexpected HWHEEL delta");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_pinch_reports_btn7_and_wheel) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame two_pinch =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 60, 100, 240, 100);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &two_pinch, 10);
    iqs9151_test_process_frame(fixture->ctx, &release, 20);

    zassert_equal(fixture->log.count, 3U, "Expected BTN7 press, wheel, BTN7 release");

    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_7, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN7 press");

    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_REL, "Event[1] not rel");
    zassert_equal(fixture->log.events[1].code, INPUT_REL_WHEEL, "Event[1] unexpected code");
    const int32_t expected_wheel =
        (80 * CONFIG_INPUT_IQS9151_2F_PINCH_WHEEL_GAIN_X10) / (12 * 10);
    zassert_equal(fixture->log.events[1].value, expected_wheel, "Event[1] unexpected wheel value");

    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_KEY, "Event[2] not key");
    zassert_equal(fixture->log.events[2].code, INPUT_BTN_7, "Event[2] unexpected code");
    zassert_equal(fixture->log.events[2].value, 0, "Event[2] should be BTN7 release");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_pinch_tail_two_to_one_to_zero_suppresses_cursor_path) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame two_pinch =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 60, 100, 240, 100);
    const struct iqs9151_test_frame one_tail_move =
        make_frame(1U,
                   IQS9151_TP_FINGER2_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   9, 7, 0, UINT16_MAX, UINT16_MAX, 245, 108);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &two_pinch, 10);
    iqs9151_test_process_frame(fixture->ctx, &one_tail_move, 20);
    iqs9151_test_process_frame(fixture->ctx, &release, 30);

    zassert_false(iqs9151_test_scroll_inertia_active(fixture->ctx),
                  "Scroll inertia should remain off for a pinch tail");
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Cursor inertia must stay off for a 2F pinch tail");
    zassert_equal(fixture->log.count, 3U,
                  "Expected pinch press/wheel/release only");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_7, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN7 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_REL, "Event[1] not rel");
    zassert_equal(fixture->log.events[1].code, INPUT_REL_WHEEL, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value,
                  (80 * CONFIG_INPUT_IQS9151_2F_PINCH_WHEEL_GAIN_X10) / (12 * 10),
                  "Event[1] unexpected wheel value");
    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_KEY, "Event[2] not key");
    zassert_equal(fixture->log.events[2].code, INPUT_BTN_7, "Event[2] unexpected code");
    zassert_equal(fixture->log.events[2].value, 0, "Event[2] should be BTN7 release");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_pinch_to_three_finger_releases_btn7) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame two_pinch =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 60, 100, 240, 100);
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 100, 100, 200, 100);

    iqs9151_test_process_frame(fixture->ctx, &two_start, 0);
    iqs9151_test_process_frame(fixture->ctx, &two_pinch, 10);
    iqs9151_test_process_frame(fixture->ctx, &three_start, 20);

    zassert_equal(fixture->log.count, 3U,
                  "Expected BTN7 press, wheel, BTN7 release on 2F->3F transition");
    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_KEY, "Event[2] not key");
    zassert_equal(fixture->log.events[2].code, INPUT_BTN_7, "Event[2] unexpected code");
    zassert_equal(fixture->log.events[2].value, 0, "Event[2] should be BTN7 release");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_tap_click_emits_btn1) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN1 press on first 2F tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN1 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should remain pressed while waiting second 2F touch");

    k_msleep(CONFIG_INPUT_IQS9151_2F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred BTN1 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_1, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN1 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred BTN1 press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_tap_staggered_release_emits_btn1) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame one_release =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN1 press on first 2F tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN1 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should remain pressed while waiting second 2F touch");

    k_msleep(CONFIG_INPUT_IQS9151_2F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred BTN1 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_1, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN1 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred BTN1 press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_tap_one_lead_finger_emits_btn1) {
    const struct iqs9151_test_frame one_lead =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame one_release =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &one_lead, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN1 press on one-lead 2F tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN1 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should remain pressed while waiting second 2F touch");

    k_msleep(CONFIG_INPUT_IQS9151_2F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred BTN1 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_1, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN1 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred BTN1 press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_tap_moved_one_lead_does_not_click) {
    const struct iqs9151_test_frame one_lead =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame one_lead_move =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 140, 100, 0, 0);
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 140, 100, 240, 100);
    const struct iqs9151_test_frame one_release =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 140, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &one_lead, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_lead_move, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 0U, "Moved one-finger lead should not become 2F tap");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_tap_jitter_no_pinch_emits_btn1) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 2230, 1577, 622, 2198);
    const struct iqs9151_test_frame two_jitter =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 2217, 1580, 630, 2198);
    const struct iqs9151_test_frame one_release =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 2217, 1580, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_jitter, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U,
                  "Expected deferred BTN1 press for jittered 2F tap without pinch");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN1 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should remain pressed while waiting second 2F touch");

    k_msleep(CONFIG_INPUT_IQS9151_2F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred BTN1 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_1, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN1 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred BTN1 press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_tap_releases_latched_hold) {
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_force_hold_button(fixture->ctx, INPUT_BTN_1);

    iqs9151_test_process_frame(fixture->ctx, &two_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U,
                  "Expected BTN1 release by 2F tap when hold is latched");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 0, "Event[0] should be BTN1 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared by 2F tap");
}

ZTEST_F(iqs9151_work_cb, test_one_finger_tap_defers_release_until_timeout) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    zassert_equal(fixture->log.count, 1U, "Expected deferred press on first tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_0, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN0 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_0,
                  "BTN0 should remain pressed while waiting second touch");

    k_msleep(CONFIG_INPUT_IQS9151_1F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_0, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN0 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_one_finger_double_tap_emits_release_then_click) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_touch_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 101, 100, 0, 0);
    const struct iqs9151_test_frame second_touch_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_touch_down, k_uptime_get());
    k_msleep(70);
    iqs9151_test_process_frame(fixture->ctx, &second_touch_up, k_uptime_get());

    zassert_equal(fixture->log.count, 4U,
                  "Expected deferred press release + second click on double-tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_0, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN0 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_0, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should release first click");
    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_KEY, "Event[2] not key");
    zassert_equal(fixture->log.events[2].code, INPUT_BTN_0, "Event[2] unexpected code");
    zassert_equal(fixture->log.events[2].value, 1, "Event[2] should be second click press");
    zassert_equal(fixture->log.events[3].type, IQS9151_TEST_EVENT_KEY, "Event[3] not key");
    zassert_equal(fixture->log.events[3].code, INPUT_BTN_0, "Event[3] unexpected code");
    zassert_equal(fixture->log.events[3].value, 0, "Event[3] should be second click release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after double-tap");
}

ZTEST_F(iqs9151_work_cb, test_one_finger_second_touch_drag_releases_on_finger_up) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_touch_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame second_touch_move_far =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 140, 100, 0, 0);
    const struct iqs9151_test_frame second_touch_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_touch_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_touch_move_far, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_touch_up, k_uptime_get());

    zassert_equal(fixture->log.count, 2U,
                  "Expected press on first tap and release on second-touch finger-up");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_0, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN0 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_0, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN0 release");
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Cursor inertia must not start after drag release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after drag release");
}

ZTEST_F(iqs9151_work_cb, test_one_finger_long_press_without_tapdrag_arm_does_not_emit_hold) {
    const struct iqs9151_test_frame one_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame one_hold_check =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &one_down, k_uptime_get());
    k_msleep(180);
    iqs9151_test_process_frame(fixture->ctx, &one_hold_check, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 0U,
                  "Long press without TapDrag arm must not emit BTN0 hold");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should stay clear without TapDrag arm");
}

ZTEST_F(iqs9151_work_cb, test_one_finger_tap_releases_latched_hold) {
    const struct iqs9151_test_frame tap_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_force_hold_button(fixture->ctx, INPUT_BTN_0);

    iqs9151_test_process_frame(fixture->ctx, &tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U,
                  "Expected BTN0 release by tap when hold is latched");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_0, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 0, "Event[0] should be BTN0 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared by tap");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_double_tap_emits_release_then_click) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_tap_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 102, 100, 202, 100);
    const struct iqs9151_test_frame second_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_tap_up, k_uptime_get());

    zassert_equal(fixture->log.count, 4U,
                  "Expected deferred press release + second click on 2F double-tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN1 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_1, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should release first click");
    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_KEY, "Event[2] not key");
    zassert_equal(fixture->log.events[2].code, INPUT_BTN_1, "Event[2] unexpected code");
    zassert_equal(fixture->log.events[2].value, 1, "Event[2] should be second click press");
    zassert_equal(fixture->log.events[3].type, IQS9151_TEST_EVENT_KEY, "Event[3] not key");
    zassert_equal(fixture->log.events[3].code, INPUT_BTN_1, "Event[3] unexpected code");
    zassert_equal(fixture->log.events[3].value, 0, "Event[3] should be second click release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after 2F double-tap");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_double_tap_one_lead_second_touch_emits_release_then_click) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_one_lead_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 102, 100, 0, 0);
    const struct iqs9151_test_frame second_tap_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 102, 100, 202, 100);
    const struct iqs9151_test_frame second_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN1 press after first 2F tap");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should remain pressed while waiting for second 2F touch");

    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_one_lead_down, k_uptime_get());
    zassert_equal(fixture->log.count, 1U,
                  "Second-touch one-lead should not cancel pending 2F deferred click");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should stay pressed during second-touch one-lead");

    k_msleep(12);
    iqs9151_test_process_frame(fixture->ctx, &second_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_tap_up, k_uptime_get());

    zassert_equal(fixture->log.count, 4U,
                  "Expected deferred press release + second click on one-lead 2F double-tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN1 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_1, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should release first click");
    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_KEY, "Event[2] not key");
    zassert_equal(fixture->log.events[2].code, INPUT_BTN_1, "Event[2] unexpected code");
    zassert_equal(fixture->log.events[2].value, 1, "Event[2] should be second click press");
    zassert_equal(fixture->log.events[3].type, IQS9151_TEST_EVENT_KEY, "Event[3] not key");
    zassert_equal(fixture->log.events[3].code, INPUT_BTN_1, "Event[3] unexpected code");
    zassert_equal(fixture->log.events[3].value, 0, "Event[3] should be second click release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after 2F double-tap");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_second_touch_drag_releases_on_finger_up) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_touch_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame second_touch_move_far =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 150, 100, 250, 100);
    const struct iqs9151_test_frame one_drag_continue =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 150, 100, 0, 0);
    const struct iqs9151_test_frame second_touch_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_touch_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_touch_move_far, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_drag_continue, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should stay pressed while second-touch drag continues");
    iqs9151_test_process_frame(fixture->ctx, &second_touch_up, k_uptime_get());

    zassert_equal(fixture->log.count, 2U,
                  "Expected press on first 2F tap and release on second-touch finger-up");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN1 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_1, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN1 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after second-touch drag release");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_second_touch_drag_one_lead_keeps_hold_until_finger_up) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_one_lead_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 101, 100, 0, 0);
    const struct iqs9151_test_frame second_touch_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 101, 100, 201, 100);
    const struct iqs9151_test_frame second_touch_move_far =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 150, 100, 250, 100);
    const struct iqs9151_test_frame one_drag_continue =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 150, 100, 0, 0);
    const struct iqs9151_test_frame second_touch_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN1 press on first 2F tap");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should remain pressed while waiting second 2F touch");

    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_one_lead_down, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should stay pressed during second-touch one-lead");

    k_msleep(12);
    iqs9151_test_process_frame(fixture->ctx, &second_touch_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_touch_move_far, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_drag_continue, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should stay pressed while one-lead second-touch drag continues");
    iqs9151_test_process_frame(fixture->ctx, &second_touch_up, k_uptime_get());

    zassert_equal(fixture->log.count, 2U,
                  "Expected press on first 2F tap and release on one-lead second-touch drag end");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN1 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_1, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN1 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after second-touch drag release");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_second_touch_drag_two_to_one_reports_cursor_motion) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_touch_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame second_touch_move_far =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 150, 100, 250, 100);
    const struct iqs9151_test_frame one_drag_move =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   13, -8, 0, 190, 120, 0, 0);
    const struct iqs9151_test_frame second_touch_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_touch_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_touch_move_far, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_drag_move, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should stay pressed after 2F->1F transition during TapDrag");
    iqs9151_test_process_frame(fixture->ctx, &second_touch_up, k_uptime_get());

    zassert_equal(fixture->log.count, 4U,
                  "Expected BTN1 press, cursor REL_X/Y on 2->1, and BTN1 release");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN1 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_REL, "Event[1] not rel");
    zassert_equal(fixture->log.events[1].code, INPUT_REL_X, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 13, "Event[1] should report cursor delta X");
    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_REL, "Event[2] not rel");
    zassert_equal(fixture->log.events[2].code, INPUT_REL_Y, "Event[2] unexpected code");
    zassert_equal(fixture->log.events[2].value, -8, "Event[2] should report cursor delta Y");
    zassert_equal(fixture->log.events[3].type, IQS9151_TEST_EVENT_KEY, "Event[3] not key");
    zassert_equal(fixture->log.events[3].code, INPUT_BTN_1, "Event[3] unexpected code");
    zassert_equal(fixture->log.events[3].value, 0, "Event[3] should be BTN1 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after second-touch drag release");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_tap_releases_latched_hold) {
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_force_hold_button(fixture->ctx, INPUT_BTN_2);

    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U,
                  "Expected BTN2 release by 3F tap when hold is latched");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 0, "Event[0] should be BTN2 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared by 3F tap");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_double_tap_emits_release_then_click) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_tap_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 502, 500, 0, 0);
    const struct iqs9151_test_frame second_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_tap_up, k_uptime_get());

    zassert_equal(fixture->log.count, 4U,
                  "Expected deferred press release + second click on 3F double-tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN2 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_2, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should release first click");
    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_KEY, "Event[2] not key");
    zassert_equal(fixture->log.events[2].code, INPUT_BTN_2, "Event[2] unexpected code");
    zassert_equal(fixture->log.events[2].value, 1, "Event[2] should be second click press");
    zassert_equal(fixture->log.events[3].type, IQS9151_TEST_EVENT_KEY, "Event[3] not key");
    zassert_equal(fixture->log.events[3].code, INPUT_BTN_2, "Event[3] unexpected code");
    zassert_equal(fixture->log.events[3].value, 0, "Event[3] should be second click release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after 3F double-tap");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_second_touch_drag_releases_on_finger_up) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_touch_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame second_touch_move_far =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 560, 500, 0, 0);
    const struct iqs9151_test_frame second_touch_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_touch_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_touch_move_far, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should stay pressed while second-touch drag continues");
    iqs9151_test_process_frame(fixture->ctx, &second_touch_up, k_uptime_get());

    zassert_equal(fixture->log.count, 2U,
                  "Expected press on first 3F tap and release on second-touch finger-up");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN2 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_2, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN2 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after second-touch drag release");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_second_touch_drag_staged_entry_keeps_hold_until_finger_up) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_one_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame second_two_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 500, 500, 620, 500);
    const struct iqs9151_test_frame second_three_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 620, 500);
    const struct iqs9151_test_frame second_three_move_far =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 560, 500, 620, 500);
    const struct iqs9151_test_frame second_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN2 press on first 3F tap");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should remain pressed while waiting second 3F touch");

    k_msleep(60);

    iqs9151_test_process_frame(fixture->ctx, &second_one_down, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should stay pressed during staged second-touch 1F entry");
    zassert_equal(fixture->log.count, 1U,
                  "No extra events should be emitted during staged second-touch 1F entry");

    iqs9151_test_process_frame(fixture->ctx, &second_two_down, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should stay pressed during staged second-touch 2F entry");
    zassert_equal(fixture->log.count, 1U,
                  "No extra events should be emitted during staged second-touch 2F entry");

    iqs9151_test_process_frame(fixture->ctx, &second_three_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_three_move_far, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should stay pressed while staged second-touch drag continues");

    iqs9151_test_process_frame(fixture->ctx, &second_up, k_uptime_get());

    zassert_equal(fixture->log.count, 2U,
                  "Expected press on first 3F tap and release on staged second-touch finger-up");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN2 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_2, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN2 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after staged second-touch drag release");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_second_touch_drag_three_to_one_reports_cursor_motion) {
    const struct iqs9151_test_frame first_tap_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame first_tap_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame second_touch_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame second_touch_move_far =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 560, 500, 0, 0);
    const struct iqs9151_test_frame one_drag_move =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   -9, 15, 0, 610, 520, 0, 0);
    const struct iqs9151_test_frame second_touch_up =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &first_tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_touch_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &second_touch_move_far, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_drag_move, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should stay pressed after 3F->1F transition during TapDrag");
    iqs9151_test_process_frame(fixture->ctx, &second_touch_up, k_uptime_get());

    zassert_equal(fixture->log.count, 4U,
                  "Expected BTN2 press, cursor REL_X/Y on 3->1, and BTN2 release");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN2 deferred press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_REL, "Event[1] not rel");
    zassert_equal(fixture->log.events[1].code, INPUT_REL_X, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, -9, "Event[1] should report cursor delta X");
    zassert_equal(fixture->log.events[2].type, IQS9151_TEST_EVENT_REL, "Event[2] not rel");
    zassert_equal(fixture->log.events[2].code, INPUT_REL_Y, "Event[2] unexpected code");
    zassert_equal(fixture->log.events[2].value, 15, "Event[2] should report cursor delta Y");
    zassert_equal(fixture->log.events[3].type, IQS9151_TEST_EVENT_KEY, "Event[3] not key");
    zassert_equal(fixture->log.events[3].code, INPUT_BTN_2, "Event[3] unexpected code");
    zassert_equal(fixture->log.events[3].value, 0, "Event[3] should be BTN2 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Hold button should be cleared after second-touch drag release");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_tap_click_emits_btn2) {
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN2 press on first 3F tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN2 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should remain pressed while waiting second 3F touch");

    k_msleep(CONFIG_INPUT_IQS9151_3F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred BTN2 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_2, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN2 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred BTN2 press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_tap_staggered_release_emits_btn2) {
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame two_release =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 500, 500, 620, 500);
    const struct iqs9151_test_frame one_release =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN2 press on first 3F tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN2 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should remain pressed while waiting second 3F touch");

    k_msleep(CONFIG_INPUT_IQS9151_3F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred BTN2 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_2, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN2 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred BTN2 press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_tap_one_lead_finger_emits_btn2) {
    const struct iqs9151_test_frame one_lead =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame one_release =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &one_lead, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN2 press on one-lead 3F tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN2 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should remain pressed while waiting second 3F touch");

    k_msleep(CONFIG_INPUT_IQS9151_3F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred BTN2 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_2, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN2 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred BTN2 press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_tap_moved_one_lead_does_not_click) {
    const struct iqs9151_test_frame one_lead =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame one_lead_move =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 540, 500, 0, 0);
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 540, 500, 0, 0);
    const struct iqs9151_test_frame one_release =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 540, 500, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &one_lead, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_lead_move, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 0U, "Moved one-finger lead should not become 3F tap");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_tap_two_lead_fingers_emits_btn2) {
    const struct iqs9151_test_frame two_lead =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 500, 500, 620, 500);
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame two_release =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 500, 500, 620, 500);
    const struct iqs9151_test_frame one_release =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_lead, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN2 press on two-lead 3F tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN2 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should remain pressed while waiting second 3F touch");

    k_msleep(CONFIG_INPUT_IQS9151_3F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred BTN2 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_2, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN2 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred BTN2 press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_tap_moved_two_lead_does_not_click) {
    const struct iqs9151_test_frame two_lead =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 500, 500, 620, 500);
    const struct iqs9151_test_frame two_lead_move =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 540, 500, 660, 500);
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 540, 500, 0, 0);
    const struct iqs9151_test_frame two_release =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 540, 500, 660, 500);
    const struct iqs9151_test_frame one_release =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 540, 500, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &two_lead, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_lead_move, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 0U, "Moved two-finger lead should not become 3F tap");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_tap_step_to_two_then_zero_avoids_btn1) {
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 500, 500, 0, 0);
    const struct iqs9151_test_frame two_release =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 500, 500, 620, 500);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 1U, "Expected deferred BTN2 press on 3->2->0 tap");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN2 press");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should remain pressed while waiting second 3F touch");

    k_msleep(CONFIG_INPUT_IQS9151_3F_TAPDRAG_GAP_MAX_MS + 30);

    zassert_equal(fixture->log.count, 2U, "Expected timeout release after deferred BTN2 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_2, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN2 release");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "Deferred BTN2 press should be released on timeout");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_swipe_right_emits_btn3_click) {
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 1000, 1000, 0, 0);
    const struct iqs9151_test_frame three_swipe =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 1400, 1000, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &three_swipe, k_uptime_get());

    zassert_equal(fixture->log.count, 2U, "Expected BTN3 click (press + release)");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_3, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN3 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_3, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN3 release");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_swipe_continuous_touch_emits_once) {
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 1000, 1000, 0, 0);
    const struct iqs9151_test_frame swipe_step_1 =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 1400, 1000, 0, 0);
    const struct iqs9151_test_frame swipe_step_2 =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 1800, 1000, 0, 0);
    const struct iqs9151_test_frame swipe_step_3 =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 2200, 1000, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &swipe_step_1, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &swipe_step_2, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &swipe_step_3, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 2U,
                  "Expected a single BTN3 click while 3 fingers stay on pad");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_3, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN3 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_3, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN3 release");
}

ZTEST_F(iqs9151_work_cb, test_three_finger_swipe_left_continuous_touch_emits_once) {
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 2200, 1000, 0, 0);
    const struct iqs9151_test_frame swipe_step_1 =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 1800, 1000, 0, 0);
    const struct iqs9151_test_frame swipe_step_2 =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 1400, 1000, 0, 0);
    const struct iqs9151_test_frame swipe_step_3 =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 1000, 1000, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &swipe_step_1, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &swipe_step_2, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &swipe_step_3, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(fixture->log.count, 2U,
                  "Expected a single BTN4 click while 3 fingers stay on pad");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_4, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 1, "Event[0] should be BTN4 press");
    zassert_equal(fixture->log.events[1].type, IQS9151_TEST_EVENT_KEY, "Event[1] not key");
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_4, "Event[1] unexpected code");
    zassert_equal(fixture->log.events[1].value, 0, "Event[1] should be BTN4 release");
}

static void engage_one_finger_drag_lock(struct iqs9151_work_cb_fixture *fixture,
                                        uint16_t lock_ms) {
    const struct iqs9151_test_frame tap_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);
    const struct iqs9151_test_frame drag_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame drag_move =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   20, 0, 0, 160, 100, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &drag_down, k_uptime_get());
    k_msleep(lock_ms + 20);
    iqs9151_test_process_frame(fixture->ctx, &drag_move, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
}

ZTEST_F(iqs9151_work_cb,
        test_one_finger_tapdrag_lock_engages_allows_inertia_and_unlocks_on_1f_tap) {
    struct iqs9151_runtime_config cfg;
    const struct iqs9151_test_frame flick_1 =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   24, 0, 0, 200, 100, 0, 0);
    const struct iqs9151_test_frame flick_2 =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   24, 0, 0, 250, 100, 0, 0);
    const struct iqs9151_test_frame tap_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 300, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.tap_drag_1f_lock_enable = true;
    cfg.tap_drag_1f_lock_ms = 100;
    cfg.tap_drag_1f_lock_timeout_ms = 0;
    iqs9151_set_runtime_config(&cfg);

    engage_one_finger_drag_lock(fixture, 100);

    zassert_true(iqs9151_test_one_finger_drag_locked(fixture->ctx),
                 "1F TapDrag lock should stay active after lifting past threshold");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_0,
                  "BTN0 should remain held while drag-locked");

    memset(&fixture->log, 0, sizeof(fixture->log));
    const int64_t t0 = k_uptime_get();
    iqs9151_test_process_frame(fixture->ctx, &flick_1, t0);
    iqs9151_test_process_frame(fixture->ctx, &flick_2, t0 + 10);
    iqs9151_test_process_frame(fixture->ctx, &release, t0 + 20);

    zassert_true(iqs9151_test_one_finger_drag_locked(fixture->ctx),
                 "1F drag move should keep drag lock active");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_0,
                  "BTN0 should remain held during subsequent drag move");
    zassert_true(iqs9151_test_cursor_inertia_active(fixture->ctx),
                 "Cursor inertia should start on flick release while drag-locked");

    memset(&fixture->log, 0, sizeof(fixture->log));
    iqs9151_test_process_frame(fixture->ctx, &tap_down, k_uptime_get());
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Touching down while drag-locked should stop cursor inertia");
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_false(iqs9151_test_one_finger_drag_locked(fixture->ctx),
                  "1F tap should unlock drag lock");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN0 should be released on unlock tap");
    zassert_equal(fixture->log.count, 1U,
                  "Unlock tap should emit only BTN0 release without extra click");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_0, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 0, "Event[0] should be BTN0 release");
}

ZTEST_F(iqs9151_work_cb,
        test_one_finger_tapdrag_short_drag_before_lock_threshold_releases) {
    struct iqs9151_runtime_config cfg;
    const struct iqs9151_test_frame tap_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame drag_move =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   20, 0, 0, 160, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.tap_drag_1f_lock_enable = true;
    cfg.tap_drag_1f_lock_ms = 250;
    cfg.tap_drag_1f_lock_timeout_ms = 0;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &tap_down, k_uptime_get());
    k_msleep(30);
    iqs9151_test_process_frame(fixture->ctx, &drag_move, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_false(iqs9151_test_one_finger_drag_locked(fixture->ctx),
                  "Short drag below threshold should not engage drag lock");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN0 should be released immediately for short drag");
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Normal TapDrag release should not start cursor inertia");
}

ZTEST_F(iqs9151_work_cb,
        test_one_finger_tapdrag_lock_keeps_2f_scroll_and_unlocks_on_2f_and_3f_tap) {
    struct iqs9151_runtime_config cfg;
    const struct iqs9151_test_frame two_start =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame two_scroll =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 160, 100, 260, 100);
    const struct iqs9151_test_frame three_start =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 200, 200, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.tap_drag_1f_lock_enable = true;
    cfg.tap_drag_1f_lock_ms = 100;
    cfg.tap_drag_1f_lock_timeout_ms = 0;
    cfg.tap_2f_enable = false;
    cfg.tap_3f_enable = false;
    iqs9151_set_runtime_config(&cfg);

    engage_one_finger_drag_lock(fixture, 100);

    memset(&fixture->log, 0, sizeof(fixture->log));
    iqs9151_test_process_frame(fixture->ctx, &two_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_scroll, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_true(iqs9151_test_one_finger_drag_locked(fixture->ctx),
                 "2F scroll should preserve 1F drag lock");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_0,
                  "BTN0 should remain held during and after 2F scroll");
    zassert_equal(fixture->log.count, 1U, "Expected 2F scroll REL_HWHEEL event");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_REL, "Event[0] not REL");
    zassert_equal(fixture->log.events[0].code, INPUT_REL_HWHEEL, "Event[0] not HWHEEL");

    memset(&fixture->log, 0, sizeof(fixture->log));
    iqs9151_test_process_frame(fixture->ctx, &two_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_false(iqs9151_test_one_finger_drag_locked(fixture->ctx),
                  "2F tap should unlock drag lock even when 2F tap is disabled");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN0 should be released on 2F unlock tap");
    zassert_equal(fixture->log.count, 1U,
                  "2F unlock tap should emit only BTN0 release");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_0, "Unexpected unlock key code");
    zassert_equal(fixture->log.events[0].value, 0, "Expected BTN0 release");

    engage_one_finger_drag_lock(fixture, 100);
    memset(&fixture->log, 0, sizeof(fixture->log));
    iqs9151_test_process_frame(fixture->ctx, &three_start, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_false(iqs9151_test_one_finger_drag_locked(fixture->ctx),
                  "3F tap should unlock drag lock even when 3F tap is disabled");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN0 should be released on 3F unlock tap");
    zassert_equal(fixture->log.count, 1U,
                  "3F unlock tap should emit only BTN0 release");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_0, "Unexpected unlock key code");
    zassert_equal(fixture->log.events[0].value, 0, "Expected BTN0 release");
}

ZTEST_F(iqs9151_work_cb,
        test_one_finger_tapdrag_lock_auto_releases_on_inactivity_timeout) {
    struct iqs9151_runtime_config cfg;
    const struct iqs9151_test_frame tap_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 100, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.tap_drag_1f_lock_enable = true;
    cfg.tap_drag_1f_lock_ms = 100;
    cfg.tap_drag_1f_lock_timeout_ms = 120;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &tap_down, k_uptime_get());
    k_msleep(120);
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_true(iqs9151_test_one_finger_drag_locked(fixture->ctx),
                 "Stationary hold past lock threshold should engage drag lock");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_0,
                  "BTN0 should remain held immediately after release");

    memset(&fixture->log, 0, sizeof(fixture->log));
    k_msleep(160);

    zassert_false(iqs9151_test_one_finger_drag_locked(fixture->ctx),
                  "Drag lock should auto-release after inactivity timeout");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN0 should be cleared on inactivity timeout");
    zassert_equal(fixture->log.count, 1U,
                  "Inactivity timeout should emit BTN0 release");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY, "Event[0] not key");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_0, "Event[0] unexpected code");
    zassert_equal(fixture->log.events[0].value, 0, "Event[0] should be BTN0 release");
}

ZTEST_F(iqs9151_work_cb,
        test_two_finger_scroll_snap_locks_horizontal_and_inertia_suppresses_vertical) {
    struct iqs9151_runtime_config cfg;
    const uint16_t two_flags =
        IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U;
    const struct iqs9151_test_frame start =
        make_frame(2U, two_flags, 0, 0, 0, 100, 100, 200, 100);
    /* Centroid delta (+60, +15): ~14 deg from X axis <= 30 deg -> lock X */
    const struct iqs9151_test_frame move1 =
        make_frame(2U, two_flags, 0, 0, 0, 160, 115, 260, 115);
    /* Subsequent large vertical drift (+20, +80) must still emit only HWHEEL */
    const struct iqs9151_test_frame move2 =
        make_frame(2U, two_flags, 0, 0, 0, 180, 195, 280, 195);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.scroll_snap_enable = true;
    cfg.scroll_snap_angle_deg = 30;
    iqs9151_set_runtime_config(&cfg);

    const int64_t t0 = k_uptime_get();
    iqs9151_test_process_frame(fixture->ctx, &start, t0);
    iqs9151_test_process_frame(fixture->ctx, &move1, t0 + 10);
    iqs9151_test_process_frame(fixture->ctx, &move2, t0 + 20);
    iqs9151_test_process_frame(fixture->ctx, &release, t0 + 30);

    zassert_true(iqs9151_test_scroll_inertia_active(fixture->ctx),
                 "Scroll inertia should start on snapped horizontal flick");
    zassert_equal(fixture->log.count, 2U,
                  "Expected only 2 HWHEEL events during snapped horizontal scroll");
    for (size_t i = 0; i < fixture->log.count; i++) {
        zassert_equal(fixture->log.events[i].type, IQS9151_TEST_EVENT_REL,
                      "Expected REL event at idx %u", (unsigned int)i);
        zassert_equal(fixture->log.events[i].code, INPUT_REL_HWHEEL,
                      "Vertical WHEEL leaked at idx %u", (unsigned int)i);
    }

    /* Let scroll inertia run a few ticks and ensure no vertical WHEEL leaks */
    memset(&fixture->log, 0, sizeof(fixture->log));
    k_msleep(40);
    zassert_true(fixture->log.count > 0U, "Expected inertia scroll events");
    for (size_t i = 0; i < fixture->log.count; i++) {
        zassert_equal(fixture->log.events[i].code, INPUT_REL_HWHEEL,
                      "Vertical WHEEL leaked during scroll inertia at idx %u",
                      (unsigned int)i);
    }
}

ZTEST_F(iqs9151_work_cb, test_two_finger_scroll_snap_locks_vertical_axis) {
    struct iqs9151_runtime_config cfg;
    const uint16_t two_flags =
        IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U;
    const struct iqs9151_test_frame start =
        make_frame(2U, two_flags, 0, 0, 0, 100, 100, 200, 100);
    /* Centroid delta (+15, +60): ~14 deg from Y axis <= 30 deg -> lock Y */
    const struct iqs9151_test_frame move1 =
        make_frame(2U, two_flags, 0, 0, 0, 115, 160, 215, 160);
    /* Subsequent large horizontal drift (+80, +20) must still emit only WHEEL */
    const struct iqs9151_test_frame move2 =
        make_frame(2U, two_flags, 0, 0, 0, 195, 180, 295, 180);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.scroll_snap_enable = true;
    cfg.scroll_snap_angle_deg = 30;
    cfg.scroll_inertia_enable = false;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &start, 0);
    iqs9151_test_process_frame(fixture->ctx, &move1, 10);
    iqs9151_test_process_frame(fixture->ctx, &move2, 20);
    iqs9151_test_process_frame(fixture->ctx, &release, 30);

    zassert_equal(fixture->log.count, 2U, "Expected only 2 vertical WHEEL events");
    zassert_equal(fixture->log.events[0].code, INPUT_REL_WHEEL, "Expected WHEEL[0]");
    zassert_equal(fixture->log.events[0].value, 60, "Unexpected WHEEL[0] value");
    zassert_equal(fixture->log.events[1].code, INPUT_REL_WHEEL, "Expected WHEEL[1]");
    zassert_equal(fixture->log.events[1].value, 20, "Unexpected WHEEL[1] value");
}

ZTEST_F(iqs9151_work_cb,
        test_two_finger_scroll_snap_diagonal_free_vs_45_deg_forced_lock) {
    struct iqs9151_runtime_config cfg;
    const uint16_t two_flags =
        IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U;
    const struct iqs9151_test_frame start =
        make_frame(2U, two_flags, 0, 0, 0, 100, 100, 200, 100);
    /* Pure 45 deg diagonal (+60, +60) */
    const struct iqs9151_test_frame diag =
        make_frame(2U, two_flags, 0, 0, 0, 160, 160, 260, 160);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    /* At 30 deg threshold, 45 deg start remains unlocked (both axes emitted) */
    iqs9151_get_runtime_config(&cfg);
    cfg.scroll_snap_enable = true;
    cfg.scroll_snap_angle_deg = 30;
    cfg.scroll_inertia_enable = false;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &start, 0);
    iqs9151_test_process_frame(fixture->ctx, &diag, 10);
    iqs9151_test_process_frame(fixture->ctx, &release, 20);

    zassert_equal(fixture->log.count, 2U, "Expected both HWHEEL and WHEEL for 45 deg start at 30 deg threshold");
    zassert_equal(fixture->log.events[0].code, INPUT_REL_HWHEEL, "Expected HWHEEL");
    zassert_equal(fixture->log.events[1].code, INPUT_REL_WHEEL, "Expected WHEEL");

    /* At 45 deg threshold, diagonal is completely disabled (only 1 axis emitted) */
    memset(&fixture->log, 0, sizeof(fixture->log));
    cfg.scroll_snap_angle_deg = 45;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &start, 100);
    iqs9151_test_process_frame(fixture->ctx, &diag, 110);
    iqs9151_test_process_frame(fixture->ctx, &release, 120);

    zassert_equal(fixture->log.count, 1U, "Expected single axis event at 45 deg snap angle");
    zassert_equal(fixture->log.events[0].code, INPUT_REL_WHEEL, "Expected Y snap at exact 45 deg");
}

ZTEST_F(iqs9151_work_cb, test_two_finger_scroll_snap_uses_rotated_coordinates) {
    struct iqs9151_runtime_config cfg;
    const uint16_t two_flags =
        IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U;
    const struct iqs9151_test_frame start =
        make_frame(2U, two_flags, 0, 0, 0, 200, 200, 300, 200);
    /* Raw (+60, -60) rotated by +45 deg becomes (+84, 0): pure logical X -> lock X */
    const struct iqs9151_test_frame move1 =
        make_frame(2U, two_flags, 0, 0, 0, 260, 140, 360, 140);
    /* Subsequent off-axis raw move (+30, +10) still emits only logical HWHEEL */
    const struct iqs9151_test_frame move2 =
        make_frame(2U, two_flags, 0, 0, 0, 290, 150, 390, 150);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.rotation_deg = 45;
    cfg.scroll_snap_enable = true;
    cfg.scroll_snap_angle_deg = 20;
    cfg.scroll_inertia_enable = false;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &start, 0);
    iqs9151_test_process_frame(fixture->ctx, &move1, 10);
    iqs9151_test_process_frame(fixture->ctx, &move2, 20);
    iqs9151_test_process_frame(fixture->ctx, &release, 30);

    zassert_equal(fixture->log.count, 2U, "Expected only logical HWHEEL events with rotation");
    zassert_equal(fixture->log.events[0].code, INPUT_REL_HWHEEL, "Expected HWHEEL[0]");
    zassert_equal(fixture->log.events[1].code, INPUT_REL_HWHEEL, "Expected HWHEEL[1]");
}

ZTEST_F(iqs9151_work_cb,
        test_two_finger_tapdrag_lock_engages_across_two_to_one_allows_inertia_and_unlocks) {
    struct iqs9151_runtime_config cfg;
    const struct iqs9151_test_frame two_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame one_drag =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   20, 0, 0, 160, 100, 0, 0);
    const struct iqs9151_test_frame flick_1 =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   24, 0, 0, 200, 100, 0, 0);
    const struct iqs9151_test_frame flick_2 =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   24, 0, 0, 250, 100, 0, 0);
    const struct iqs9151_test_frame tap_down =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | 1U, 0, 0, 0, 300, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.tap_drag_2f_lock_enable = true;
    cfg.tap_drag_2f_lock_ms = 120;
    cfg.tap_drag_2f_lock_timeout_ms = 0;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &two_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_down, k_uptime_get());
    k_msleep(40);
    iqs9151_test_process_frame(fixture->ctx, &one_drag, k_uptime_get());
    k_msleep(100);
    iqs9151_test_process_frame(fixture->ctx, &one_drag, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), INPUT_BTN_1,
                  "2F TapDrag lock should engage across 2->1 drag duration");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 should remain held after lifting");

    memset(&fixture->log, 0, sizeof(fixture->log));
    const int64_t t0 = k_uptime_get();
    iqs9151_test_process_frame(fixture->ctx, &flick_1, t0);
    iqs9151_test_process_frame(fixture->ctx, &flick_2, t0 + 10);
    iqs9151_test_process_frame(fixture->ctx, &release, t0 + 20);

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), INPUT_BTN_1,
                  "1F flick should keep 2F drag lock active");
    zassert_true(iqs9151_test_cursor_inertia_active(fixture->ctx),
                 "Cursor inertia should start while 2F drag-locked");

    memset(&fixture->log, 0, sizeof(fixture->log));
    iqs9151_test_process_frame(fixture->ctx, &tap_down, k_uptime_get());
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Touching down while 2F drag-locked should stop cursor inertia");
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), 0U,
                  "1F tap should unlock 2F drag lock");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN1 should be released on unlock tap");
    zassert_equal(fixture->log.count, 1U,
                  "Unlock tap should emit only BTN1 release");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Expected BTN1 release");
    zassert_equal(fixture->log.events[0].value, 0, "Expected key release");
}

ZTEST_F(iqs9151_work_cb,
        test_two_finger_tapdrag_lock_auto_releases_on_inactivity_timeout) {
    struct iqs9151_runtime_config cfg;
    const struct iqs9151_test_frame two_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.tap_drag_2f_lock_enable = true;
    cfg.tap_drag_2f_lock_ms = 100;
    cfg.tap_drag_2f_lock_timeout_ms = 120;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &two_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_down, k_uptime_get());
    k_msleep(120);
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), INPUT_BTN_1,
                  "2F drag lock should be active");

    memset(&fixture->log, 0, sizeof(fixture->log));
    k_msleep(160);

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), 0U,
                  "2F drag lock should auto-release on inactivity timeout");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN1 should be released on timeout");
    zassert_equal(fixture->log.count, 1U, "Expected BTN1 release event");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1, "Expected BTN1 code");
    zassert_equal(fixture->log.events[0].value, 0, "Expected release value");
}

ZTEST_F(iqs9151_work_cb,
        test_three_finger_tapdrag_lock_engages_across_three_to_one_unlocks_and_times_out) {
    struct iqs9151_runtime_config cfg;
    const struct iqs9151_test_frame three_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 200, 200, 0, 0);
    const struct iqs9151_test_frame two_mid =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 200, 200, 300, 200);
    const struct iqs9151_test_frame one_drag =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   20, 0, 0, 260, 200, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.tap_drag_3f_lock_enable = true;
    cfg.tap_drag_3f_lock_ms = 120;
    cfg.tap_drag_3f_lock_timeout_ms = 0;
    cfg.tap_2f_enable = false;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &three_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &three_down, k_uptime_get());
    k_msleep(40);
    iqs9151_test_process_frame(fixture->ctx, &two_mid, k_uptime_get());
    k_msleep(40);
    iqs9151_test_process_frame(fixture->ctx, &one_drag, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &one_drag, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), INPUT_BTN_2,
                  "3F TapDrag lock should engage across 3->2->1 drag duration");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 should remain held after lifting");

    memset(&fixture->log, 0, sizeof(fixture->log));
    iqs9151_test_process_frame(fixture->ctx, &two_mid, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), 0U,
                  "2F tap should unlock 3F drag lock even when 2F tap is disabled");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN2 should be released on 2F unlock tap");
    zassert_equal(fixture->log.count, 1U, "Expected only BTN2 release");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Expected BTN2 code");
    zassert_equal(fixture->log.events[0].value, 0, "Expected release value");

    cfg.tap_drag_3f_lock_ms = 100;
    cfg.tap_drag_3f_lock_timeout_ms = 120;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &three_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &three_down, k_uptime_get());
    k_msleep(120);
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), INPUT_BTN_2,
                  "3F drag lock should engage on stationary hold");

    memset(&fixture->log, 0, sizeof(fixture->log));
    k_msleep(160);

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), 0U,
                  "3F drag lock should auto-release on inactivity timeout");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN2 should be cleared on timeout");
    zassert_equal(fixture->log.count, 1U, "Expected BTN2 release event");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2, "Expected BTN2 code");
    zassert_equal(fixture->log.events[0].value, 0, "Expected release value");
}

ZTEST_F(iqs9151_work_cb,
        test_two_and_three_finger_short_tapdrag_below_lock_threshold_releases) {
    struct iqs9151_runtime_config cfg;
    const struct iqs9151_test_frame two_down =
        make_frame(2U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U,
                   0, 0, 0, 100, 100, 200, 100);
    const struct iqs9151_test_frame three_down =
        make_frame(3U, IQS9151_TP_FINGER1_CONFIDENCE | 3U, 0, 0, 0, 200, 200, 0, 0);
    const struct iqs9151_test_frame one_drag =
        make_frame(1U,
                   IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   24, 0, 0, 260, 200, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_get_runtime_config(&cfg);
    cfg.tap_drag_2f_lock_enable = true;
    cfg.tap_drag_2f_lock_ms = 250;
    cfg.tap_drag_3f_lock_enable = true;
    cfg.tap_drag_3f_lock_ms = 250;
    iqs9151_set_runtime_config(&cfg);

    iqs9151_test_process_frame(fixture->ctx, &two_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_down, k_uptime_get());
    k_msleep(30);
    iqs9151_test_process_frame(fixture->ctx, &one_drag, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), 0U,
                  "Short 2F TapDrag should not lock");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN1 should release immediately");
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Short unlocked 2F TapDrag should not start cursor inertia");

    iqs9151_test_process_frame(fixture->ctx, &three_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &three_down, k_uptime_get());
    k_msleep(30);
    iqs9151_test_process_frame(fixture->ctx, &one_drag, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &release, k_uptime_get());

    zassert_equal(iqs9151_test_drag_lock_button(fixture->ctx), 0U,
                  "Short 3F TapDrag should not lock");
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U,
                  "BTN2 should release immediately");
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "Short unlocked 3F TapDrag should not start cursor inertia");
}

ZTEST_F(iqs9151_work_cb, test_cursor_accel_disabled_is_linear) {
    const struct iqs9151_test_frame slow =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   10, 0, 0, 110, 100, 0, 0);
    const struct iqs9151_test_frame fast =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   200, 0, 0, 310, 100, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &slow, 0);
    iqs9151_test_process_frame(fixture->ctx, &fast, 10);

    zassert_equal(fixture->log.count, 4U, "Expected 2 XY pairs");
    zassert_equal(fixture->log.events[0].code, INPUT_REL_X, "Expected REL_X");
    zassert_equal(fixture->log.events[0].value, 10, "Slow move should stay 1:1 when accel OFF");
    zassert_equal(fixture->log.events[2].code, INPUT_REL_X, "Expected REL_X");
    zassert_equal(fixture->log.events[2].value, 200, "Fast move should stay 1:1 when accel OFF");
}

ZTEST_F(iqs9151_work_cb, test_cursor_accel_curve_slow_mid_fast) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.cursor_accel_enable = true;
    cfg.cursor_accel_min_pct = 50;
    cfg.cursor_accel_max_pct = 150;
    cfg.cursor_accel_min_speed = 20;
    cfg.cursor_accel_max_speed = 100;
    iqs9151_set_runtime_config(&cfg);

    const struct iqs9151_test_frame slow =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   10, 0, 0, 110, 100, 0, 0);
    const struct iqs9151_test_frame mid =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   60, 0, 0, 170, 100, 0, 0);
    const struct iqs9151_test_frame fast =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   120, 0, 0, 290, 100, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &slow, 0);
    iqs9151_test_process_frame(fixture->ctx, &mid, 10);
    iqs9151_test_process_frame(fixture->ctx, &fast, 20);

    zassert_equal(fixture->log.count, 6U, "Expected 3 XY pairs");
    zassert_equal(fixture->log.events[0].value, 5, "Slow move (10) at 50%% should emit 5");
    zassert_equal(fixture->log.events[2].value, 60, "Midpoint (60) at 100%% should emit 60");
    zassert_equal(fixture->log.events[4].value, 180, "Fast move (120) at 150%% should emit 180");
}

ZTEST_F(iqs9151_work_cb, test_cursor_accel_preserves_subpixel_remainder) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.cursor_accel_enable = true;
    cfg.cursor_accel_min_pct = 50;
    cfg.cursor_accel_max_pct = 150;
    cfg.cursor_accel_min_speed = 20;
    cfg.cursor_accel_max_speed = 100;
    iqs9151_set_runtime_config(&cfg);

    const struct iqs9151_test_frame step1 =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   1, 0, 0, 101, 100, 0, 0);
    const struct iqs9151_test_frame step2 =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   1, 0, 0, 102, 100, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &step1, 0);
    iqs9151_test_process_frame(fixture->ctx, &step2, 10);

    zassert_equal(fixture->log.count, 4U, "Expected 2 XY pairs");
    zassert_equal(fixture->log.events[0].value, 0, "First 1-count move at 50%% accumulates rem");
    zassert_equal(fixture->log.events[2].value, 1, "Second 1-count move at 50%% flushes 1 count");
}

ZTEST_F(iqs9151_work_cb, test_cursor_accel_seeds_inertia_with_accelerated_delta) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.cursor_accel_enable = true;
    cfg.cursor_accel_min_pct = 50;
    cfg.cursor_accel_max_pct = 200;
    cfg.cursor_accel_min_speed = 20;
    cfg.cursor_accel_max_speed = 80;
    cfg.cursor_inertia_enable = true;
    cfg.cursor_inertia_min_samples = 2;
    cfg.cursor_inertia_min_avg_speed = 10;
    iqs9151_set_runtime_config(&cfg);

    const struct iqs9151_test_frame f1 =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   100, 0, 0, 200, 100, 0, 0);
    const struct iqs9151_test_frame f2 =
        make_frame(1U, IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U,
                   100, 0, 0, 300, 100, 0, 0);
    const struct iqs9151_test_frame release =
        make_frame(0U, 0U, 0, 0, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &f1, 0);
    iqs9151_test_process_frame(fixture->ctx, &f2, 10);
    iqs9151_test_process_frame(fixture->ctx, &release, 20);

    zassert_equal(fixture->log.events[0].value, 200, "Fast flick frame 1 should be accelerated 2x");
    zassert_equal(fixture->log.events[2].value, 200, "Fast flick frame 2 should be accelerated 2x");
    zassert_true(iqs9151_test_cursor_inertia_active(fixture->ctx),
                 "Cursor inertia should start smoothly after accelerated flick");
}

static struct iqs9151_test_frame make_frame_str(uint8_t finger_count,
                                                uint16_t trackpad_flags,
                                                int16_t rel_x, int16_t rel_y,
                                                uint16_t finger1_x, uint16_t finger1_y,
                                                uint16_t strength) {
    struct iqs9151_test_frame f =
        make_frame(finger_count, trackpad_flags, rel_x, rel_y, 0, finger1_x, finger1_y, 0, 0);
    f.finger1_strength = strength;
    return f;
}

ZTEST_F(iqs9151_work_cb, test_1f_strength_gate_rejects_hover_and_uses_75pct_hysteresis) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.touch_1f_strength_min = 600;
    cfg.liftoff_1f_drop_pct = 0;
    cfg.tap_1f_enable = false;
    iqs9151_set_runtime_config(&cfg);

    const uint16_t mov = IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U;
    const struct iqs9151_test_frame hover1 = make_frame_str(1U, mov, 10, -5, 500, 500, 300);
    const struct iqs9151_test_frame hover2 = make_frame_str(1U, mov, 12, -4, 512, 496, 599);
    const struct iqs9151_test_frame land = make_frame_str(1U, mov, 15, 3, 527, 499, 600);
    const struct iqs9151_test_frame hold_mid = make_frame_str(1U, mov, 8, 2, 535, 501, 450);
    const struct iqs9151_test_frame release_low = make_frame_str(1U, mov, 20, -10, 555, 491, 449);

    iqs9151_test_process_frame(fixture->ctx, &hover1, 0);
    iqs9151_test_process_frame(fixture->ctx, &hover2, 10);
    zassert_equal(fixture->log.count, 0U, "Hover frames below 600 must not emit cursor moves");
    zassert_equal(iqs9151_test_prev_finger_count(fixture->ctx), 0U);

    iqs9151_test_process_frame(fixture->ctx, &land, 20);
    zassert_equal(fixture->log.count, 0U, "Virtual 0->1 frame must suppress stale rel delta");
    zassert_equal(iqs9151_test_prev_finger_count(fixture->ctx), 1U);

    iqs9151_test_process_frame(fixture->ctx, &hold_mid, 30);
    zassert_equal(fixture->log.count, 2U, "Strength at 75%% hysteresis (450) should remain active");
    zassert_equal(fixture->log.events[0].value, 8);
    zassert_equal(fixture->log.events[1].value, 2);

    iqs9151_test_process_frame(fixture->ctx, &release_low, 40);
    zassert_equal(fixture->log.count, 2U, "Strength below 450 should virtually release");
    zassert_equal(iqs9151_test_prev_finger_count(fixture->ctx), 0U);
}

ZTEST_F(iqs9151_work_cb, test_1f_strength_gate_rescues_tap_from_hover_approach_drift) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.touch_1f_strength_min = 600;
    cfg.tap_1f_enable = true;
    cfg.tap_drag_1f_enable = false;
    cfg.tap_1f_move = 50;
    cfg.tap_1f_max_ms = 250;
    iqs9151_set_runtime_config(&cfg);

    const uint16_t still = IQS9151_TP_FINGER1_CONFIDENCE | 1U;
    /* Hover approach drifts +60 counts (> tap_1f_move=50) before real contact. */
    const struct iqs9151_test_frame h1 = make_frame_str(1U, still, 0, 0, 1000, 1000, 250);
    const struct iqs9151_test_frame h2 = make_frame_str(1U, still, 0, 0, 1060, 1000, 495);
    /* Solid touch moves only +6 counts, then releases cleanly. */
    const struct iqs9151_test_frame t1 = make_frame_str(1U, still, 0, 0, 1062, 1000, 750);
    const struct iqs9151_test_frame t2 = make_frame_str(1U, still, 0, 0, 1068, 1002, 1500);
    const struct iqs9151_test_frame rel = make_frame_str(0U, 0U, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &h1, 0);
    iqs9151_test_process_frame(fixture->ctx, &h2, 10);
    iqs9151_test_process_frame(fixture->ctx, &t1, 20);
    iqs9151_test_process_frame(fixture->ctx, &t2, 40);
    iqs9151_test_process_frame(fixture->ctx, &rel, 60);

    zassert_equal(fixture->log.count, 2U, "Expected click press+release");
    zassert_equal(fixture->log.events[0].type, IQS9151_TEST_EVENT_KEY);
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_0);
    zassert_equal(fixture->log.events[0].value, 1);
    zassert_equal(fixture->log.events[1].code, INPUT_BTN_0);
    zassert_equal(fixture->log.events[1].value, 0);
}

ZTEST_F(iqs9151_work_cb, test_1f_liftoff_drop_guard_suppresses_spike_and_false_inertia) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.touch_1f_strength_min = 600;
    cfg.liftoff_1f_drop_pct = 12;
    cfg.tap_1f_enable = false;
    cfg.cursor_inertia_enable = true;
    cfg.cursor_inertia_min_samples = 2;
    cfg.cursor_inertia_min_avg_speed = 10;
    iqs9151_set_runtime_config(&cfg);

    const uint16_t mov = IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U;
    const struct iqs9151_test_frame land = make_frame_str(1U, mov, 0, 0, 500, 500, 2400);
    const struct iqs9151_test_frame aim1 = make_frame_str(1U, mov, 3, 0, 503, 500, 2450);
    const struct iqs9151_test_frame aim2 = make_frame_str(1U, mov, 2, 0, 505, 500, 2420);
    /* Peel-off strength drops -25% then -40% with large fake centroid spikes. */
    const struct iqs9151_test_frame peel1 = make_frame_str(1U, mov, 18, -4, 523, 496, 1800);
    const struct iqs9151_test_frame peel2 = make_frame_str(1U, mov, 19, 23, 542, 519, 1080);
    const struct iqs9151_test_frame rel = make_frame_str(0U, 0U, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &land, 0);
    iqs9151_test_process_frame(fixture->ctx, &aim1, 10);
    iqs9151_test_process_frame(fixture->ctx, &aim2, 20);
    iqs9151_test_process_frame(fixture->ctx, &peel1, 30);
    iqs9151_test_process_frame(fixture->ctx, &peel2, 40);
    iqs9151_test_process_frame(fixture->ctx, &rel, 50);

    /* Only aim1 and aim2 (2 XY pairs = 4 events) should be emitted. */
    zassert_equal(fixture->log.count, 4U, "Lift-off peel spikes must be suppressed");
    zassert_equal(fixture->log.events[0].value, 3);
    zassert_equal(fixture->log.events[2].value, 2);
    zassert_false(iqs9151_test_cursor_inertia_active(fixture->ctx),
                  "False cursor inertia must not trigger from suppressed peel-off spikes");
}

ZTEST_F(iqs9151_work_cb, test_1f_liftoff_drop_guard_preserves_intentional_fast_flick_inertia) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.touch_1f_strength_min = 600;
    cfg.liftoff_1f_drop_pct = 12;
    cfg.cursor_inertia_enable = true;
    cfg.cursor_inertia_min_samples = 2;
    cfg.cursor_inertia_min_avg_speed = 10;
    cfg.cursor_inertia_stale_gap_ms = 35;
    iqs9151_set_runtime_config(&cfg);

    const uint16_t mov = IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U;
    const struct iqs9151_test_frame land = make_frame_str(1U, mov, 0, 0, 500, 500, 2400);
    const struct iqs9151_test_frame flick1 = make_frame_str(1U, mov, 60, 0, 560, 500, 2400);
    const struct iqs9151_test_frame flick2 = make_frame_str(1U, mov, 75, 0, 635, 500, 2380);
    /* 3 consecutive falling-strength frames (40ms > stale_gap_ms=35ms) during pad->tip pull flick. */
    const struct iqs9151_test_frame peel1 = make_frame_str(1U, mov, 60, 0, 695, 500, 1950);
    const struct iqs9151_test_frame peel2 = make_frame_str(1U, mov, 45, 0, 740, 500, 1450);
    const struct iqs9151_test_frame peel3 = make_frame_str(1U, mov, 30, 0, 770, 500, 950);
    const struct iqs9151_test_frame rel = make_frame_str(0U, 0U, 0, 0, 0, 0, 0);

    iqs9151_test_process_frame(fixture->ctx, &land, 0);
    iqs9151_test_process_frame(fixture->ctx, &flick1, 10);
    iqs9151_test_process_frame(fixture->ctx, &flick2, 20);
    iqs9151_test_process_frame(fixture->ctx, &peel1, 30);
    iqs9151_test_process_frame(fixture->ctx, &peel2, 40);
    iqs9151_test_process_frame(fixture->ctx, &peel3, 50);
    iqs9151_test_process_frame(fixture->ctx, &rel, 60);

    zassert_equal(fixture->log.count, 10U, "Fast flick bypasses lift-off suppression seamlessly");
    zassert_true(iqs9151_test_cursor_inertia_active(fixture->ctx),
                 "Intentional fast flick must trigger cursor inertia even across 3 peel frames");
}

ZTEST_F(iqs9151_work_cb, test_1f_liftoff_drop_guard_recovers_when_strength_rises) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.touch_1f_strength_min = 600;
    cfg.liftoff_1f_drop_pct = 12;
    iqs9151_set_runtime_config(&cfg);

    const uint16_t mov = IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_MOVEMENT_DETECTED | 1U;
    const struct iqs9151_test_frame land = make_frame_str(1U, mov, 0, 0, 500, 500, 2000);
    const struct iqs9151_test_frame drop = make_frame_str(1U, mov, 15, 0, 515, 500, 1600);
    const struct iqs9151_test_frame recover = make_frame_str(1U, mov, 6, 1, 521, 501, 1850);

    iqs9151_test_process_frame(fixture->ctx, &land, 0);
    iqs9151_test_process_frame(fixture->ctx, &drop, 10);
    zassert_equal(fixture->log.count, 0U, "Drop frame should be suppressed");

    iqs9151_test_process_frame(fixture->ctx, &recover, 20);
    zassert_equal(fixture->log.count, 2U, "Rising strength should immediately resume cursor output");
    zassert_equal(fixture->log.events[0].value, 6);
    zassert_equal(fixture->log.events[1].value, 1);
}

ZTEST_F(iqs9151_work_cb,
        test_two_finger_tapdrag_two_to_one_empty_finger1_slot_keeps_hold_with_strength_gate) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.touch_1f_strength_min = 850;
    cfg.liftoff_1f_drop_pct = 12;
    iqs9151_set_runtime_config(&cfg);

    const uint16_t two_flags =
        IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U;
    const uint16_t one_mov_flags =
        IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE |
        IQS9151_TP_MOVEMENT_DETECTED | 1U;
    struct iqs9151_test_frame first_tap_down =
        make_frame(2U, two_flags, 0, 0, 0, 1760, 1233, 609, 2314);
    first_tap_down.finger1_strength = 2000;
    const struct iqs9151_test_frame tap_up =
        make_frame(0U, 0U, 0, 0, 0, UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX);
    struct iqs9151_test_frame second_down =
        make_frame(2U, two_flags, 0, 0, 0, 1785, 1302, 687, 2323);
    second_down.finger1_strength = 1800;
    /* Finger 1 lifted: Slot 1 becomes 0xFFFF / strength=0 while Finger 2 drags with rel X/Y. */
    const struct iqs9151_test_frame one_f2_still =
        make_frame(1U, one_mov_flags, 0, 0, 0, UINT16_MAX, UINT16_MAX, 617, 2129);
    const struct iqs9151_test_frame one_f2_move =
        make_frame(1U, one_mov_flags, 37, -66, 0, UINT16_MAX, UINT16_MAX, 654, 2063);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_f2_still, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 must stay held when Finger 1 is lifted and Finger 2 remains");

    iqs9151_test_process_frame(fixture->ctx, &one_f2_move, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_1,
                  "BTN1 must stay held while dragging with remaining Finger 2");

    iqs9151_test_process_frame(fixture->ctx, &tap_up, k_uptime_get());

    zassert_equal(fixture->log.count, 6U,
                  "Expected BTN1 press, two REL_X/Y pairs, and BTN1 release");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_1);
    zassert_equal(fixture->log.events[0].value, 1);
    zassert_equal(fixture->log.events[3].code, INPUT_REL_X);
    zassert_equal(fixture->log.events[3].value, 37);
    zassert_equal(fixture->log.events[4].code, INPUT_REL_Y);
    zassert_equal(fixture->log.events[4].value, -66);
    zassert_equal(fixture->log.events[5].code, INPUT_BTN_1);
    zassert_equal(fixture->log.events[5].value, 0);
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U);
}

ZTEST_F(iqs9151_work_cb,
        test_three_finger_tapdrag_three_to_one_empty_finger1_slot_keeps_hold_with_strength_gate) {
    struct iqs9151_runtime_config cfg;
    iqs9151_get_runtime_config(&cfg);
    cfg.touch_1f_strength_min = 850;
    cfg.liftoff_1f_drop_pct = 12;
    iqs9151_set_runtime_config(&cfg);

    const uint16_t three_flags =
        IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 3U;
    const uint16_t two_flags =
        IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE | 2U;
    const uint16_t one_mov_flags =
        IQS9151_TP_FINGER1_CONFIDENCE | IQS9151_TP_FINGER2_CONFIDENCE |
        IQS9151_TP_MOVEMENT_DETECTED | 1U;
    struct iqs9151_test_frame first_tap_down =
        make_frame(3U, three_flags, 0, 0, 0, 2076, 974, 1099, 1338);
    first_tap_down.finger1_strength = 1200;
    const struct iqs9151_test_frame tap_up =
        make_frame(0U, 0U, 0, 0, 0, UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX);
    struct iqs9151_test_frame second_down =
        make_frame(3U, three_flags, 0, 0, 0, 2056, 1049, 986, 1452);
    second_down.finger1_strength = 1200;
    struct iqs9151_test_frame two_mid =
        make_frame(2U, two_flags, 0, 0, 0, 2049, 855, 773, 1599);
    two_mid.finger1_strength = 1500;
    /* Both Slot 1 & Slot 2 empty (only Slot 3 remains): rel X/Y still streams. */
    const struct iqs9151_test_frame one_f3_move =
        make_frame(1U, one_mov_flags, -10, 14, 0,
                   UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX);

    iqs9151_test_process_frame(fixture->ctx, &first_tap_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &tap_up, k_uptime_get());
    k_msleep(60);
    iqs9151_test_process_frame(fixture->ctx, &second_down, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &two_mid, k_uptime_get());
    iqs9151_test_process_frame(fixture->ctx, &one_f3_move, k_uptime_get());
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), INPUT_BTN_2,
                  "BTN2 must stay held when only Slot 3 remains after 3->2->1");

    iqs9151_test_process_frame(fixture->ctx, &tap_up, k_uptime_get());

    zassert_equal(fixture->log.count, 4U,
                  "Expected BTN2 press, Slot 3 REL_X/Y, and BTN2 release");
    zassert_equal(fixture->log.events[0].code, INPUT_BTN_2);
    zassert_equal(fixture->log.events[0].value, 1);
    zassert_equal(fixture->log.events[1].code, INPUT_REL_X);
    zassert_equal(fixture->log.events[1].value, -10);
    zassert_equal(fixture->log.events[2].code, INPUT_REL_Y);
    zassert_equal(fixture->log.events[2].value, 14);
    zassert_equal(fixture->log.events[3].code, INPUT_BTN_2);
    zassert_equal(fixture->log.events[3].value, 0);
    zassert_equal(iqs9151_test_hold_button(fixture->ctx), 0U);
}

ZTEST_SUITE(iqs9151_work_cb, NULL, iqs9151_work_cb_setup, iqs9151_work_cb_before, NULL, NULL);
