# IQS9151 Driver Kconfig Reference

この文書は `drivers/input/Kconfig` の内容を、ドライバ全体の設定一覧として整理したものです。
通常 ZMK 環境では `.conf` の静的設定だけで全機能を設定でき、`CONFIG_INPUT_IQS9151_CUSTOM_SETTINGS=y`（DYA Studio / 専用 Web UI 連携）を有効化した場合は、各 Kconfig 値がそのまま Web UI 側のデフォルト値（Reset 時の復帰値）になります。

## 1. Driver Core & DYA Studio Integration

|Symbol|Type|Default|役割|
| - | - | - | - |
|`CONFIG_INPUT_IQS9151`|bool|`y`|IQS9151ドライバ有効化|
|`CONFIG_INPUT_IQS9151_REPORT_TOUCH`|bool|`n`|最初の指が触れたときに `INPUT_BTN_TOUCH` の押下、最後の指が離れたときに解放を出力|
|`CONFIG_INPUT_IQS9151_CUSTOM_SETTINGS`|bool|`n` (`depends on ZMK_CUSTOM_SETTINGS`)|`zmk-feature-custom-settings` へ `shininet__iqs9151` サブシステム（全 59 項目：ポインター/回転・1F カーソル加速度・1F 浮き指/離脱補正・慣性・1F/2F/3F ジェスチャー）と専用 Web UI URL を登録し、実行時変更・NVS 永続化・Split Relay 同期を有効化|
|`CONFIG_INPUT_IQS9151_LOG_LEVEL`|int|`INPUT_LOG_LEVEL` (LOG有効時), それ以外 `0`|ドライバログレベル|
|`CONFIG_INPUT_IQS9151_INIT_PRIORITY`|int|`80`|ドライバ初期化優先度|

> [!CAUTION]
> [ZMK v0.4](https://github.com/zmkfirmware/zmk/blob/603bc3c75759ae59ead26d7e772f91157833a2e8/app/src/pointing/input_listener.c#L126-L150) では、標準の入力リスナーが `INPUT_BTN_TOUCH` を左クリックとして扱います。
> `CONFIG_INPUT_IQS9151_REPORT_TOUCH=y` でタッチをレイヤー切り替えなどに使う場合は、入力プロセッサで `INPUT_BTN_TOUCH` を消費するか、標準の入力リスナーが無視するコードに変換してください。標準の処理にそのまま渡すと、指が触れている間は左クリックを押し続けた状態になります。

## 2. Rotation (IC Hardware)

`CONFIG_INPUT_IQS9151_ROTATE` choice により以下のいずれか1つを選択します（既定: `ROTATE_0`）。IC レジスタ側の 90° 単位回転です。

|Symbol|Type|Default|役割|
| - | - | - | - |
|`CONFIG_INPUT_IQS9151_ROTATE_0`|bool|`y` (choice既定)|回転なし|
|`CONFIG_INPUT_IQS9151_ROTATE_90`|bool|`n`|90度回転|
|`CONFIG_INPUT_IQS9151_ROTATE_180`|bool|`n`|180度回転|
|`CONFIG_INPUT_IQS9151_ROTATE_270`|bool|`n`|270度回転|

## 3. IC Parameter Overrides

|Symbol|Type|Default|役割|
| - | - | - | - |
|`CONFIG_INPUT_IQS9151_RESOLUTION_X`|int|`2457`|X解像度設定（有効域 `0..4095`）|
|`CONFIG_INPUT_IQS9151_RESOLUTION_Y`|int|`3072`|Y解像度設定（有効域 `0..4095`）|
|`CONFIG_INPUT_IQS9151_ATI_TARGETCOUNT`|int|`400`|Trackpad ATIターゲット|
|`CONFIG_INPUT_IQS9151_DYNAMIC_FILTER_BOTTOM_SPEED`|int|`30`|Dynamic Filter Bottom Speed（有効域 `0..2047`）|
|`CONFIG_INPUT_IQS9151_DYNAMIC_FILTER_TOP_SPEED`|int|`511`|Dynamic Filter Top Speed（有効域 `0..2047`）|
|`CONFIG_INPUT_IQS9151_DYNAMIC_FILTER_BOTTOM_BETA`|int|`20`|Dynamic Filter Bottom Beta（大きいほど低速時の平滑化が強い、`0..255`）|
|`CONFIG_INPUT_IQS9151_TOUCH_SET_THRESHOLD`|int|`30`|Trackpad Touch Set Threshold Multiplier（`0x11CC`、`1..255`、既定値は `iqs9151_init.h` と同一）|
|`CONFIG_INPUT_IQS9151_TOUCH_CLEAR_THRESHOLD`|int|`26`|Trackpad Touch Clear Threshold Multiplier（`0x11CD`、`1..255`、`SET` 以下であること）|
|`CONFIG_INPUT_IQS9151_IIR_FILTER_ENABLE`|bool|`y`|XY IIR 座標フィルタ有効/無効（`0x11E2` bit 3）|
|`CONFIG_INPUT_IQS9151_IIR_STATIC_FILTER`|bool|`n`|IIR フィルタを動的から固定ダンピングへ切替（`0x11E2` bit 4）|
|`CONFIG_INPUT_IQS9151_STATIC_FILTER_BETA`|int|`20`|XY Static Filter Beta（`0x11EF`、`0..255`）|
|`CONFIG_INPUT_IQS9151_JITTER_FILTER_ENABLE`|bool|`y`|Jitter フィルタ有効/無効（`0x11E2` bit 5）|
|`CONFIG_INPUT_IQS9151_JITTER_FILTER_DELTA`|int|`2`|Jitter Filter Delta Threshold（`0x11F4`、`0..255`）|

## 4. Pointer & Scroll Transform (Driver-side)

DYA Studio / 専用 Web UI を導入しない ZMK 環境でも静的に設定でき、`CONFIG_INPUT_IQS9151_CUSTOM_SETTINGS=y` 有効時は Web UI のデフォルト値（Reset 時の復帰値）にもなります。

|Symbol|Type|Default|役割|
| - | - | - | - |
|`CONFIG_INPUT_IQS9151_CURSOR_SPEED_PCT`|int|`100`|1F カーソル速度倍率（`10..300`、`100` = 1.0x）|
|`CONFIG_INPUT_IQS9151_SCROLL_SPEED_PCT`|int|`100`|2F スクロール速度倍率（`10..300`、`100` = 1.0x）|
|`CONFIG_INPUT_IQS9151_ROTATION_DEG`|int|`0`|ドライバ側ソフトウェア任意角度回転（`-180..180°`、`INPUT_IQS9151_ROTATE_*` による IC 側 90° 回転に重畳）|
|`CONFIG_INPUT_IQS9151_CURSOR_INVERT_X`|bool|`n`|1F カーソル X 軸反転|
|`CONFIG_INPUT_IQS9151_CURSOR_INVERT_Y`|bool|`n`|1F カーソル Y 軸反転|
|`CONFIG_INPUT_IQS9151_SCROLL_INVERT_X`|bool|`n`|2F 横スクロール反転|
|`CONFIG_INPUT_IQS9151_SCROLL_INVERT_Y`|bool|`n`|2F 縦スクロール反転（ナチュラルスクロール等）|
|`CONFIG_INPUT_IQS9151_CURSOR_ACCEL_ENABLE`|bool|`n`|1F カーソル加速度カーブ（速度感応ゲイン）有効/無効（OS 加速との二重加速回避のため既定 `n`）|
|`CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MIN_PCT`|int|`50`|低速側倍率（`10..100`%、`CURSOR_ACCEL_MIN_SPEED` 以下で適用）|
|`CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MAX_PCT`|int|`160`|高速側倍率（`100..300`%、`CURSOR_ACCEL_MAX_SPEED` 以上で適用）|
|`CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MIN_SPEED`|int|`20`|加速開始しきい速度（`1..500` counts/10ms）|
|`CONFIG_INPUT_IQS9151_CURSOR_ACCEL_MAX_SPEED`|int|`160`|最大加速しきい速度（`2..1000` counts/10ms）|

## 5. Gesture Detection and Thresholds

|Symbol|Type|Default|役割|
| - | - | - | - |
|`CONFIG_INPUT_IQS9151_1F_TAP_ENABLE`|bool|`y`|1F Tap 有効/無効|
|`CONFIG_INPUT_IQS9151_1F_TAP_MAX_MS`|int|`250`|1F Tap/2回目Tap 判定の最大時間|
|`CONFIG_INPUT_IQS9151_1F_TAP_MOVE`|int|`50`|1F Tap 移動しきい値|
|`CONFIG_INPUT_IQS9151_1F_TOUCH_STRENGTH_MIN`|int|`0`|1F ソフトタッチ強度しきい値（`0..4000`、`0`=無効）。浮き指（ホバー）除去用。解除時は 75% ヒステリシスを自動適用|
|`CONFIG_INPUT_IQS9151_1F_LIFTOFF_DROP_PCT`|int|`0`|1F リフトオフ強度急落ガード（`0..50`%、`0`=無効）。前フレーム比で強度が指定割合以上急落した際、離脱時の重心跳ね出力・慣性履歴登録・タップ移動加算を抑制|
|`CONFIG_INPUT_IQS9151_1F_PRESSHOLD_ENABLE`|bool|`y`|1F deferred-click/drag 有効/無効|
|`CONFIG_INPUT_IQS9151_1F_TAPDRAG_GAP_MAX_MS`|int|`160`|1F Tap後にBTN0を保持して2回目タッチを待つ最大時間|
|`CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_ENABLE`|bool|`n`|1F TapDrag ロック（ドラッグ保持）有効/無効|
|`CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_MS`|int|`1000`|1F TapDrag ロック発動に必要な2回目タッチ継続時間（ms、`100..3000`）|
|`CONFIG_INPUT_IQS9151_1F_TAPDRAG_LOCK_TIMEOUT_MS`|int|`0`|1F TapDrag ロック中の無操作自動解除タイムアウト（ms、`0..30000`、`0`=無効）|
|`CONFIG_INPUT_IQS9151_2F_TAP_ENABLE`|bool|`y`|2F Tap 有効/無効|
|`CONFIG_INPUT_IQS9151_2F_TAP_MAX_MS`|int|`250`|2F Tap 最大時間|
|`CONFIG_INPUT_IQS9151_2F_TAP_MOVE`|int|`50`|2F Tap 移動しきい値（重心/距離）|
|`CONFIG_INPUT_IQS9151_2F_PRESSHOLD_ENABLE`|bool|`y`|2F deferred-click/drag 有効/無効|
|`CONFIG_INPUT_IQS9151_2F_TAPDRAG_GAP_MAX_MS`|int|`200`|2F Tap後にBTN1を保持して2回目2Fタッチを待つ最大時間|
|`CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_ENABLE`|bool|`n`|2F TapDrag ロック（ドラッグ保持）有効/無効|
|`CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_MS`|int|`1000`|2F TapDrag ロック発動に必要な2回目タッチ通算継続時間（ms、`100..3000`）|
|`CONFIG_INPUT_IQS9151_2F_TAPDRAG_LOCK_TIMEOUT_MS`|int|`0`|2F TapDrag ロック中の無操作自動解除タイムアウト（ms、`0..30000`、`0`=無効）|
|`CONFIG_INPUT_IQS9151_SCROLL_X_ENABLE`|bool|`y`|2F 横スクロール有効/無効|
|`CONFIG_INPUT_IQS9151_SCROLL_Y_ENABLE`|bool|`y`|2F 縦スクロール有効/無効|
|`CONFIG_INPUT_IQS9151_2F_SCROLL_START_MOVE`|int|`50`|2F Scroll 開始しきい値|
|`CONFIG_INPUT_IQS9151_2F_SCROLL_SNAP_ENABLE`|bool|`n`|2F Scroll X/Y 軸スナップ（開始時軸ロック）有効/無効|
|`CONFIG_INPUT_IQS9151_2F_SCROLL_SNAP_ANGLE`|int|`20`|2F Scroll 軸スナップ角度しきい値（`1..45°`、`45` で斜め完全禁止）|
|`CONFIG_INPUT_IQS9151_2F_PINCH_ENABLE`|bool|`y`|2F Pinch 有効/無効|
|`CONFIG_INPUT_IQS9151_2F_PINCH_START_DISTANCE`|int|`100`|2F Pinch 開始しきい値|
|`CONFIG_INPUT_IQS9151_2F_PINCH_WHEEL_GAIN_X10`|int|`40`|2F Pinch `REL_WHEEL` ゲイン（x10）|
|`CONFIG_INPUT_IQS9151_3F_TAP_ENABLE`|bool|`y`|3F Tap 有効/無効|
|`CONFIG_INPUT_IQS9151_3F_TAP_MAX_MS`|int|`200`|3F Tap 最大時間|
|`CONFIG_INPUT_IQS9151_3F_TAP_MOVE`|int|`35`|3F Tap 移動しきい値|
|`CONFIG_INPUT_IQS9151_3F_PRESSHOLD_ENABLE`|bool|`y`|3F deferred-click/drag 有効/無効|
|`CONFIG_INPUT_IQS9151_3F_TAPDRAG_GAP_MAX_MS`|int|`200`|3F Tap後にBTN2を保持して2回目3Fタッチを待つ最大時間|
|`CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_ENABLE`|bool|`n`|3F TapDrag ロック（ドラッグ保持）有効/無効|
|`CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_MS`|int|`1000`|3F TapDrag ロック発動に必要な2回目タッチ通算継続時間（ms、`100..3000`）|
|`CONFIG_INPUT_IQS9151_3F_TAPDRAG_LOCK_TIMEOUT_MS`|int|`0`|3F TapDrag ロック中の無操作自動解除タイムアウト（ms、`0..30000`、`0`=無効）|
|`CONFIG_INPUT_IQS9151_3F_SWIPE_THRESHOLD`|int|`200`|3F Swipe しきい値（`0` で無効化）|

## 6. Inertia

|Symbol|Type|Default|役割|
| - | - | - | - |
|`CONFIG_INPUT_IQS9151_CURSOR_INERTIA_ENABLE`|bool|`y`|1Fカーソル慣性 有効/無効|
|`CONFIG_INPUT_IQS9151_CURSOR_INERTIA_DECAY`|int|`950`|1Fカーソル慣性 減衰率|
|`CONFIG_INPUT_IQS9151_CURSOR_INERTIA_RECENT_WINDOW_MS`|int|`60`|1Fカーソル慣性の recent-window 判定時間|
|`CONFIG_INPUT_IQS9151_CURSOR_INERTIA_STALE_GAP_MS`|int|`35`|最終1F移動から release までの最大許容時間|
|`CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_SAMPLES`|int|`2`|1Fカーソル慣性に必要な直近移動サンプル数|
|`CONFIG_INPUT_IQS9151_CURSOR_INERTIA_MIN_AVG_SPEED`|int|`10`|1Fカーソル慣性に必要な平均速度|
|`CONFIG_INPUT_IQS9151_SCROLL_INERTIA_ENABLE`|bool|`y`|2Fスクロール慣性 有効/無効|
|`CONFIG_INPUT_IQS9151_SCROLL_INERTIA_DECAY`|int|`980`|2Fスクロール慣性 減衰率|
|`CONFIG_INPUT_IQS9151_SCROLL_INERTIA_RECENT_WINDOW_MS`|int|`60`|2Fスクロール慣性の recent-window 判定時間|
|`CONFIG_INPUT_IQS9151_SCROLL_INERTIA_STALE_GAP_MS`|int|`35`|最終2Fスクロールから release までの最大許容時間|
|`CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_SAMPLES`|int|`1`|2Fスクロール慣性に必要な直近スクロールサンプル数|
|`CONFIG_INPUT_IQS9151_SCROLL_INERTIA_MIN_AVG_SPEED`|int|`4`|2Fスクロール慣性に必要な平均速度|

## 7. DYA Studio / IQS9151 Trackpad Studio Custom Settings マッピング（任意オプション）

`CONFIG_INPUT_IQS9151_CUSTOM_SETTINGS=y` を有効にすると、サブシステム ID `shininet__iqs9151`（外部 UI URL: `https://shininet.github.io/zmk-driver-iqs9151/`）として以下の全 59 項目が登録されます（上記セクション 4〜6 の全 Kconfig に対応）。

- **Pointer / Scroll / Rotation（7 項目）**: `ptr_cursor_speed`, `ptr_scroll_speed`, `ptr_rotation_deg`, `ptr_cursor_inv_x`, `ptr_cursor_inv_y`, `ptr_scroll_inv_x`, `ptr_scroll_inv_y`
- **1F Cursor Acceleration（5 項目）**: `ptr_cursor_accel_enable`, `ptr_cursor_accel_min_pct`, `ptr_cursor_accel_max_pct`, `ptr_cursor_accel_min_speed`, `ptr_cursor_accel_max_speed`
- **1F Touch & Lift-off Guard（2 項目）**: `1f_touch_strength_min`, `1f_liftoff_drop_pct`
- **Inertia（12 項目）**: `in_cursor_enable`, `in_cursor_decay`, `in_cursor_window_ms`, `in_cursor_stale_ms`, `in_cursor_min_samples`, `in_cursor_min_speed`, `in_scroll_enable`, `in_scroll_decay`, `in_scroll_window_ms`, `in_scroll_stale_ms`, `in_scroll_min_samples`, `in_scroll_min_speed`
- **1F（8 項目）**: `1f_tap_enable`, `1f_tap_max_ms`, `1f_tap_move`, `1f_tap_drag_enable`, `1f_tap_drag_gap_ms`, `1f_drag_lock_enable`, `1f_drag_lock_ms`, `1f_drag_lock_timeout_ms`
- **2F（16 項目）**: `2f_tap_enable`, `2f_tap_max_ms`, `2f_tap_move`, `2f_tap_drag_enable`, `2f_tap_drag_gap_ms`, `2f_drag_lock_enable`, `2f_drag_lock_ms`, `2f_drag_lock_timeout_ms`, `2f_scroll_v_enable`, `2f_scroll_h_enable`, `2f_scroll_start_move`, `2f_scroll_snap_enable`, `2f_scroll_snap_angle`, `2f_pinch_enable`, `2f_pinch_start_dist`, `2f_pinch_wheel_gain`
- **3F（9 項目）**: `3f_tap_enable`, `3f_tap_max_ms`, `3f_tap_move`, `3f_tap_drag_enable`, `3f_tap_drag_gap_ms`, `3f_drag_lock_enable`, `3f_drag_lock_ms`, `3f_drag_lock_timeout_ms`, `3f_swipe_threshold`

## 8. Test

|Symbol|Type|Default|役割|
| - | - | - | - |
|`CONFIG_INPUT_IQS9151_TEST`|bool|`n`|ZTEST用の内部テストフック有効化（`depends on ZTEST`）|
