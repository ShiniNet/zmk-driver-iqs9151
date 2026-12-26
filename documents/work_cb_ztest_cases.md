# IQS9151 `work_cb` ZTESTケース一覧（実装同期版）

この文書は `tests/iqs9151_work_cb/src/main.c` の現行ケースを
レビューしやすい一覧にしたものです。

## 前提

- 実行環境: `native_sim/native/64`（Zephyr 4.1）/ `native_sim_64`（Zephyr 3.5。`native_sim` でも実行可能）
- テストフック: `CONFIG_INPUT_IQS9151_TEST=y`
- 観測対象:
  - 出力イベント (`KEY` / `REL`)
  - 内部状態 (`prev_finger_count`, inertia active, hold_button, drag_lock_button)

## 閾値（テスト前提）

- 共通:
  - `IQS9151_TAP_REENTRY_WINDOW_MS = 30`
- 1F:
  - `ONE_FINGER_TAP_MAX_MS = 120`
  - `ONE_FINGER_TAP_MOVE = 25`
  - `ONE_FINGER_TAPDRAG_GAP_MAX_MS = 230`
- 2F:
  - `TWO_FINGER_TAP_MAX_MS = 130`
  - `TWO_FINGER_TAP_MOVE = 30`
  - `TWO_FINGER_TAPDRAG_GAP_MAX_MS = 200`
  - `TWO_FINGER_SCROLL_START_MOVE = 50`
  - `TWO_FINGER_PINCH_START_DISTANCE = 80`
  - `TWO_FINGER_PINCH_WHEEL_DIV = 12`
- 3F:
  - `THREE_FINGER_TAP_MAX_MS = 180`
  - `THREE_FINGER_TAP_MOVE = 30`
  - `THREE_FINGER_TAPDRAG_GAP_MAX_MS = 230`
  - `THREE_FINGER_*_LEAD_MAX_MS = 120`
  - `THREE_FINGER_RELEASE_PENDING_MAX_MS = 150`

## ケース一覧

|No.|テスト名|主な確認点|
| - | - | - |
|1|`test_show_reset_releases_pinch_and_clears_state`|`SHOW_RESET` で BTN7 release と内部状態クリア|
|2|`test_one_finger_release_starts_cursor_inertia`|1Fリリースで cursor inertia 開始|
|3|`test_one_finger_release_after_stale_gap_does_not_start_cursor_inertia`|1F release が stale gap 超過なら cursor inertia 不発|
|4|`test_one_finger_release_after_slowdown_does_not_start_cursor_inertia`|release 直前に減速した 1F では cursor inertia 不発|
|5|`test_two_finger_scroll_reports_and_starts_scroll_inertia`|2Fスクロール出力 (`INPUT_REL_HWHEEL=-60`) と scroll inertia|
|6|`test_two_finger_scroll_release_after_stale_gap_does_not_start_inertia`|2F scroll release が stale gap 超過なら scroll inertia 不発|
|7|`test_new_one_finger_touch_cancels_scroll_inertia`|scroll inertia 動作中に新規 1F 接触 (`0->1`) で inertia 停止|
|8|`test_two_finger_scroll_tail_two_to_one_to_zero_suppresses_cursor_path`|2F Scroll終端の `2->1->0` では cursor `REL_X/Y` / inertia を抑止し、scroll inertia のみ開始|
|9|`test_two_finger_pinch_reports_btn7_and_wheel`|2Fピンチで BTN7 press/wheel/release (`wheel=6`)|
|10|`test_two_finger_pinch_tail_two_to_one_to_zero_suppresses_cursor_path`|2F Pinch終端の `2->1->0` では cursor `REL_X/Y` / inertia を抑止し、BTN7 release のみ行う|
|11|`test_two_finger_pinch_to_three_finger_releases_btn7`|2F pinch中 `2->3` 遷移で BTN7 release|
|12|`test_two_finger_tap_click_emits_btn1`|2Fタップで BTN1 click|
|13|`test_two_finger_tap_staggered_release_emits_btn1`|`2->1->0` 段階リリースで BTN1 click|
|14|`test_two_finger_tap_one_lead_finger_emits_btn1`|`1->2` one-lead で BTN1 click|
|15|`test_two_finger_tap_moved_one_lead_does_not_click`|移動済み one-lead は2Fタップ不成立|
|16|`test_two_finger_tap_jitter_no_pinch_emits_btn1`|軽微ジッターで2Fタップ成立（Pinch誤判定なし）|
|17|`test_two_finger_tap_releases_latched_hold`|2Fタップ時に既存 hold を解放|
|18|`test_one_finger_tap_defers_release_until_timeout`|1F TapでBTN0をpress保持し、timeoutでrelease|
|19|`test_one_finger_double_tap_emits_release_then_click`|1Fダブルタップで「1回目release + 2回目click」を出力|
|20|`test_one_finger_second_touch_drag_releases_on_finger_up`|2回目タッチ継続時はBTN0を保持し、UPでrelease|
|21|`test_one_finger_long_press_without_tapdrag_arm_does_not_emit_hold`|1回目タップ不成立の長押しはBTN0イベントなし|
|22|`test_one_finger_tap_releases_latched_hold`|1Fタップ時に既存 hold を解放|
|23|`test_two_finger_double_tap_emits_release_then_click`|2Fダブルタップで「1回目release + 2回目click」を出力|
|24|`test_two_finger_double_tap_one_lead_second_touch_emits_release_then_click`|2Fダブルタップの2回目 `0->1->2` one-lead でも「1回目release + 2回目click」|
|25|`test_two_finger_second_touch_drag_releases_on_finger_up`|2Fの2回目タッチ継続時はBTN1を保持し、全指UPでrelease|
|26|`test_two_finger_second_touch_drag_one_lead_keeps_hold_until_finger_up`|2F TapDragの2回目 `0->1->2` one-lead でも保持継続し、全指UPでrelease|
|27|`test_two_finger_second_touch_drag_two_to_one_reports_cursor_motion`|2F TapDragの `2->1` 遷移中も BTN1保持しつつ `REL_X/Y` を出力|
|28|`test_three_finger_tap_releases_latched_hold`|3Fタップ時に既存 hold を解放|
|29|`test_three_finger_double_tap_emits_release_then_click`|3Fダブルタップで「1回目release + 2回目click」を出力|
|30|`test_three_finger_second_touch_drag_releases_on_finger_up`|3Fの2回目タッチ継続時はBTN2を保持し、全指UPでrelease|
|31|`test_three_finger_second_touch_drag_staged_entry_keeps_hold_until_finger_up`|3F TapDragの2回目 `0->2->3` two-lead でも保持継続し、全指UPでrelease|
|32|`test_three_finger_second_touch_drag_three_to_one_reports_cursor_motion`|3F TapDragの `3->1` 遷移中も BTN2保持しつつ `REL_X/Y` を出力|
|33|`test_three_finger_tap_click_emits_btn2`|3Fタップで deferred press後にtimeout release|
|34|`test_three_finger_tap_staggered_release_emits_btn2`|`3->2->1->0` の3Fタップでも deferred press後にtimeout release|
|35|`test_three_finger_tap_one_lead_finger_emits_btn2`|`1->3` one-lead で deferred press後にtimeout release|
|36|`test_three_finger_tap_moved_one_lead_does_not_click`|移動済み one-lead は3Fタップ不成立|
|37|`test_three_finger_tap_two_lead_fingers_emits_btn2`|`2->3` two-lead で deferred press後にtimeout release|
|38|`test_three_finger_tap_moved_two_lead_does_not_click`|移動済み two-lead は3Fタップ不成立|
|39|`test_three_finger_tap_step_to_two_then_zero_avoids_btn1`|`3->2->0` で BTN2成立し BTN1誤発火なし|
|40|`test_three_finger_swipe_right_emits_btn3_click`|3F右スワイプで BTN3 click|
|41|`test_three_finger_swipe_continuous_touch_emits_once`|3F連続接触中のスワイプが1ショットのみ|
|42|`test_three_finger_swipe_left_continuous_touch_emits_once`|3F左スワイプでも連続接触中は1ショットのみ|
|43|`test_one_finger_tapdrag_lock_engages_allows_inertia_and_unlocks_on_1f_tap`|1F TapDrag ロック発動→送りドラッグ＆カーソル慣性維持→1Fタップでクリックなし解除|
|44|`test_one_finger_tapdrag_short_drag_before_lock_threshold_releases`|1F TapDrag でロック閾値未満の短ドラッグは即 BTN0 解放|
|45|`test_one_finger_tapdrag_lock_keeps_2f_scroll_and_unlocks_on_2f_and_3f_tap`|1F ロック中に 2F スクロール維持、2F/3F タップ（無効設定時含む）で BTN0 解除|
|46|`test_one_finger_tapdrag_lock_auto_releases_on_inactivity_timeout`|1F ロック発動後、無操作タイムアウトで BTN0 自動解放|
|47|`test_two_finger_scroll_snap_locks_horizontal_and_inertia_suppresses_vertical`|2F スクロール X 軸スナップ時に縦成分および慣性時の縦漏れを抑止|
|48|`test_two_finger_scroll_snap_locks_vertical_axis`|2F スクロール Y 軸スナップ時に横成分を抑止|
|49|`test_two_finger_scroll_snap_diagonal_free_vs_45_deg_forced_lock`|45° 斜め開始時に閾値 30° ではフリー、閾値 45° では単軸強制ロック|
|50|`test_two_finger_scroll_snap_uses_rotated_coordinates`|`rotation_deg` 回転後の論理座標で 2F スクロール軸スナップが判定される|
|51|`test_two_finger_tapdrag_lock_engages_across_two_to_one_allows_inertia_and_unlocks`|2F TapDrag ロックが `2->1` 通算時間で発動・慣性維持・1Fタップで解除|
|52|`test_two_finger_tapdrag_lock_auto_releases_on_inactivity_timeout`|2F ロック発動後、無操作タイムアウトで BTN1 自動解放|
|53|`test_three_finger_tapdrag_lock_engages_across_three_to_one_unlocks_and_times_out`|3F TapDrag ロックが `3->1` 通算時間で発動・タップ解除・無操作タイムアウト解除|
|54|`test_two_and_three_finger_short_tapdrag_below_lock_threshold_releases`|2F/3F TapDrag でロック閾値未満の短ドラッグは即 BTN1/BTN2 解放|
|55|`test_cursor_accel_disabled_is_linear`|1F カーソル加速度 OFF 時は低速・高速とも 1:1 の線形出力|
|56|`test_cursor_accel_curve_slow_mid_fast`|1F カーソル加速度 ON 時の低速・中速・高速の倍率カーブ適用|
|57|`test_cursor_accel_preserves_subpixel_remainder`|1F カーソル加速度の端数（サブピクセル）累積による微小移動の保持|
|58|`test_cursor_accel_seeds_inertia_with_accelerated_delta`|1F カーソル加速度適用後の移動量でカーソル慣性が滑らかに開始|
|59|`test_touch_tracks_first_and_last_finger`|最初の接触と最後の指の離脱で `BTN_TOUCH` の押下/解放、`SHOW_RESET` 時の解放と再接触、無効時は出力なし|
|60|`test_event_mode_preserves_settings_and_enables_touch_if_requested`|既存の設定を保ち、タッチ出力が有効なときだけ `TP_TOUCH_EVENT_EN` をセット|
|61|`test_1f_strength_gate_rejects_hover_and_uses_75pct_hysteresis`|1F ソフトタッチ強度ゲートでホバー除去・仮想着地フレームの `rel` 抑止・75% ヒステリシス解除|
|62|`test_1f_strength_gate_rescues_tap_from_hover_approach_drift`|ホバー接近中のドリフトを除去し、実接触後の軽タップが `1F_TAP_MOVE` 内でクリック成立|
|63|`test_1f_liftoff_drop_guard_suppresses_spike_and_false_inertia`|離脱時の強度急落フレームでの重心跳ね出力と慣性カーソル誤爆を抑止|
|64|`test_1f_liftoff_drop_guard_preserves_intentional_fast_flick_inertia`|意図的な高速フリック時はリフトオフ抑止をバイパスし、3フレーム以上の強度低下を跨いでもカーソル慣性が正常発動|
|65|`test_1f_liftoff_drop_guard_recovers_when_strength_rises`|強度急落抑止後に再度押し込んだ（強度上昇）場合、即座に通常カーソル出力へ復帰|
|66|`test_two_finger_tapdrag_two_to_one_empty_finger1_slot_keeps_hold_with_strength_gate`|1F強度ゲート有効時の 2F TapDrag `2->1` で指1スロットが空 (`0xFFFF`/`str=0`) になっても BTN1 保持と指2による `REL_X/Y` ドラッグを継続|
|67|`test_three_finger_tapdrag_three_to_one_empty_finger1_slot_keeps_hold_with_strength_gate`|1F強度ゲート有効時の 3F TapDrag `3->2->1` で指1/2スロットが空 (`0xFFFF`/`str=0`) になっても BTN2 保持と指3による `REL_X/Y` ドラッグを継続|

## 補足

- 2F/3F Tap は `release_pending` により段階リリース (`2->1->0`, `3->2->1->0`, `3->2->0`) を許容。
- 3F Tap は `1->3` / `2->3` の lead 遷移を許容。
- 3F Swipe は `three_swipe_sent` ラッチで1ショット化し、
  3本指接触が続く間は再送しない。
- 各ケース開始前に `iqs9151_test_cancel_pending_work()` を呼び、
  前ケース由来の `k_work_delayable` をキャンセルして順序依存を防止する。
- 1Fは deferred-click 方式: 1回目TapでBTN0 press保持、2回目Touch判定またはtimeoutでrelease。
- 2F/3Fも deferred-click 方式: 1回目TapでBTN1/BTN2 press保持、2回目Touch判定またはtimeoutでrelease。

## 実行コマンド

```bash
# Zephyr 4.1 環境（例: cormoran/zmk 等）
west build -p always -b native_sim/native/64 zmk-driver-iqs9151/tests/iqs9151_work_cb -d build/iqs9151_work_cb_test
./build/iqs9151_work_cb_test/zephyr/zephyr.exe

# Zephyr 3.5 環境（ZMK v0.3.0 等）
cd zmk
west build -p -b native_sim_64 ../ShiniNet/zmk-driver-iqs9151/tests/iqs9151_work_cb -d ../artifacts/iqs9151_work_cb_test
west build -d ../artifacts/iqs9151_work_cb_test -t run
```

タッチ出力を無効にして検証する場合は、ビルドコマンドの末尾に `-- -DTEST_REPORT_TOUCH=OFF` を追加します。

```bash
# Zephyr 4.1 環境
west build -p always -b native_sim/native/64 zmk-driver-iqs9151/tests/iqs9151_work_cb -d build/iqs9151_work_cb_test -- -DTEST_REPORT_TOUCH=OFF
./build/iqs9151_work_cb_test/zephyr/zephyr.exe

# Zephyr 3.5 環境
cd zmk
west build -p -b native_sim_64 ../ShiniNet/zmk-driver-iqs9151/tests/iqs9151_work_cb -d ../artifacts/iqs9151_work_cb_test -- -DTEST_REPORT_TOUCH=OFF
west build -d ../artifacts/iqs9151_work_cb_test -t run
```
