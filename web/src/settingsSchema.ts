export type Lang = "ja" | "en";

export type SettingSection =
  | "pointer"
  | "pointer_accel"
  | "pointer_touch"
  | "inertia_cursor"
  | "inertia_scroll"
  | "gesture_1f"
  | "gesture_2f_tap"
  | "gesture_2f_scroll"
  | "gesture_2f_pinch"
  | "gesture_3f";

export type SettingValueType = "bool" | "int32";

export interface SettingSchemaItem {
  key: string;
  section: SettingSection;
  type: SettingValueType;
  defaultValue: boolean | number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  advanced?: boolean;
  dependsOn?: string;
  label: { ja: string; en: string };
  description: { ja: string; en: string };
}

export const IQS9151_SUBSYSTEM_ID = "shininet__iqs9151";
export const CUSTOM_SETTINGS_SUBSYSTEM_ID = "cormoran_custom_settings";

export const IQS9151_SETTINGS_SCHEMA: SettingSchemaItem[] = [
  // Pointer & Scroll Transform (7)
  {
    key: "ptr_cursor_speed",
    section: "pointer",
    type: "int32",
    defaultValue: 100,
    min: 10,
    max: 300,
    step: 5,
    unit: "%",
    label: { ja: "カーソル感度", en: "Cursor Speed" },
    description: {
      ja: "1本指カーソル移動の速度倍率（100% が標準）",
      en: "Cursor movement speed multiplier (100% = stock speed).",
    },
  },
  {
    key: "ptr_scroll_speed",
    section: "pointer",
    type: "int32",
    defaultValue: 100,
    min: 10,
    max: 300,
    step: 5,
    unit: "%",
    label: { ja: "スクロール速度", en: "Scroll Speed" },
    description: {
      ja: "2本指スクロールの速度倍率（100% が標準）",
      en: "Two-finger scroll speed multiplier (100% = stock speed).",
    },
  },
  {
    key: "ptr_rotation_deg",
    section: "pointer",
    type: "int32",
    defaultValue: 0,
    min: -180,
    max: 180,
    step: 1,
    unit: "°",
    label: { ja: "座標回転角度", en: "Rotation Angle" },
    description: {
      ja: "親指の動かしやすい角度やテンティングに合わせてカーソル・スクロール軸を回転（-180°〜180°）",
      en: "Rotate cursor & scroll axes to match thumb angle or tenting (-180° to 180°).",
    },
  },
  {
    key: "ptr_cursor_inv_x",
    section: "pointer",
    type: "bool",
    defaultValue: false,
    label: { ja: "カーソル X 軸反転", en: "Invert Cursor X" },
    description: {
      ja: "左右のカーソル移動方向を反転します",
      en: "Reverse horizontal cursor movement.",
    },
  },
  {
    key: "ptr_cursor_inv_y",
    section: "pointer",
    type: "bool",
    defaultValue: false,
    label: { ja: "カーソル Y 軸反転", en: "Invert Cursor Y" },
    description: {
      ja: "上下のカーソル移動方向を反転します",
      en: "Reverse vertical cursor movement.",
    },
  },
  {
    key: "ptr_scroll_inv_y",
    section: "pointer",
    type: "bool",
    defaultValue: false,
    label: { ja: "縦スクロール反転（ナチュラル）", en: "Invert Vertical Scroll (Natural)" },
    description: {
      ja: "2本指の縦スクロール方向を反転します（macOS / Windows 好みに合わせて切替）",
      en: "Reverse vertical two-finger scroll direction.",
    },
  },
  {
    key: "ptr_scroll_inv_x",
    section: "pointer",
    type: "bool",
    defaultValue: false,
    label: { ja: "横スクロール反転", en: "Invert Horizontal Scroll" },
    description: {
      ja: "2本指の横スクロール方向を反転します",
      en: "Reverse horizontal two-finger scroll direction.",
    },
  },

  // 1F Cursor Acceleration (5)
  {
    key: "ptr_cursor_accel_enable",
    section: "pointer_accel",
    type: "bool",
    defaultValue: false,
    label: { ja: "1本指 カーソル加速度", en: "1-Finger Cursor Acceleration" },
    description: {
      ja: "指の速さに応じてカーソル倍率を滑らかに変化させます（OS 側のポインター加速との二重加速を避けるため既定は OFF）",
      en: "Smoothly vary 1F cursor gain based on finger speed (OFF by default to avoid double acceleration with OS pointer acceleration).",
    },
  },
  {
    key: "ptr_cursor_accel_min_pct",
    section: "pointer_accel",
    type: "int32",
    defaultValue: 50,
    min: 10,
    max: 100,
    step: 5,
    unit: "%",
    dependsOn: "ptr_cursor_accel_enable",
    label: { ja: "低速側倍率（精密操作）", en: "Low-Speed Gain (Precision)" },
    description: {
      ja: "ゆっくり動かしたときの倍率（100% 未満にするとキーを押さずに精密操作しやすくなります）",
      en: "Gain applied to slow finger movements (values below 100% improve fine pointing precision without holding a key).",
    },
  },
  {
    key: "ptr_cursor_accel_max_pct",
    section: "pointer_accel",
    type: "int32",
    defaultValue: 160,
    min: 100,
    max: 300,
    step: 5,
    unit: "%",
    dependsOn: "ptr_cursor_accel_enable",
    label: { ja: "高速側倍率（ブースト）", en: "High-Speed Gain (Boost)" },
    description: {
      ja: "素早く弾いたときの最大倍率（100% で高速側のブーストなし）",
      en: "Maximum gain applied to fast finger movements (100% disables high-speed boost).",
    },
  },
  {
    key: "ptr_cursor_accel_min_speed",
    section: "pointer_accel",
    type: "int32",
    defaultValue: 20,
    min: 1,
    max: 500,
    step: 5,
    unit: "cnt/10ms",
    advanced: true,
    dependsOn: "ptr_cursor_accel_enable",
    label: { ja: "加速開始しきい速度", en: "Accel Ramp Start Speed" },
    description: {
      ja: "この指速度以下は低速側倍率で一定になります（標準: 20）",
      en: "Finger speed at or below which Low-Speed Gain stays constant (default: 20).",
    },
  },
  {
    key: "ptr_cursor_accel_max_speed",
    section: "pointer_accel",
    type: "int32",
    defaultValue: 160,
    min: 2,
    max: 1000,
    step: 10,
    unit: "cnt/10ms",
    advanced: true,
    dependsOn: "ptr_cursor_accel_enable",
    label: { ja: "最大加速しきい速度", en: "Accel Saturation Speed" },
    description: {
      ja: "この指速度以上は高速側倍率で一定になります（標準: 160）",
      en: "Finger speed at or above which High-Speed Gain saturates (default: 160).",
    },
  },

  // 1F Touch & Lift-off Guard (2)
  {
    key: "1f_touch_strength_min",
    section: "pointer_touch",
    type: "int32",
    defaultValue: 0,
    min: 0,
    max: 4000,
    step: 50,
    label: { ja: "浮き指除去しきい値（0=無効）", en: "Hover Rejection Threshold (0 = Off)" },
    description: {
      ja: "1本指タッチとみなす最小接触強度。値を上げると指を浮かせた状態での誤反応を抑えられます（解除時は自動で 75% ヒステリシスを適用。0 で無効）",
      en: "Minimum contact strength required to accept a 1F touch (auto 75% release hysteresis). Higher values reject floating-finger hover; set to 0 to disable.",
    },
  },
  {
    key: "1f_liftoff_drop_pct",
    section: "pointer_touch",
    type: "int32",
    defaultValue: 0,
    min: 0,
    max: 50,
    step: 1,
    unit: "%",
    label: { ja: "離脱時ブレ抑制（0=無効）", en: "Lift-off Spike Guard (0 = Off)" },
    description: {
      ja: "位置合わせ後に指を離す瞬間、接触強度が前フレーム比でこの割合以上急落した際の重心ズレ・慣性誤爆を抑止します（高速フリック時は自動バイパス。推奨: 10〜15%、0 で無効）",
      en: "Suppress cursor jump and false inertia when contact strength drops sharply on finger lift-off after aiming (auto-bypassed during fast flicks; recommended: 10–15%, 0 to disable).",
    },
  },

  // Cursor Inertia (6)
  {
    key: "in_cursor_enable",
    section: "inertia_cursor",
    type: "bool",
    defaultValue: true,
    label: { ja: "カーソル慣性", en: "Cursor Inertia" },
    description: {
      ja: "1本指を弾いて離したあとにカーソルが滑らかに減速しながら進みます",
      en: "Continue gliding cursor smoothly after a quick single-finger flick.",
    },
  },
  {
    key: "in_cursor_decay",
    section: "inertia_cursor",
    type: "int32",
    defaultValue: 950,
    min: 0,
    max: 1000,
    step: 5,
    dependsOn: "in_cursor_enable",
    label: { ja: "カーソル慣性の伸び（減衰率）", en: "Cursor Inertia Decay" },
    description: {
      ja: "値が大きいほど長く滑ります（標準: 950 / 最大: 1000）",
      en: "Higher values glide farther before stopping (default: 950).",
    },
  },
  {
    key: "in_cursor_window_ms",
    section: "inertia_cursor",
    type: "int32",
    defaultValue: 60,
    min: 1,
    max: 500,
    step: 5,
    unit: "ms",
    advanced: true,
    dependsOn: "in_cursor_enable",
    label: { ja: "直近速度の計測ウィンドウ", en: "Recent Window" },
    description: {
      ja: "指を離す直前の何 ms 分の動きから初速を計算するか",
      en: "Time window before release used to evaluate flick velocity.",
    },
  },
  {
    key: "in_cursor_stale_ms",
    section: "inertia_cursor",
    type: "int32",
    defaultValue: 35,
    min: 1,
    max: 500,
    step: 5,
    unit: "ms",
    advanced: true,
    dependsOn: "in_cursor_enable",
    label: { ja: "静止許容ギャップ", en: "Stale Gap" },
    description: {
      ja: "最後の移動から指離れまでこの時間以上止まっていたら慣性を発動しません",
      en: "Max idle time between last motion sample and finger release.",
    },
  },
  {
    key: "in_cursor_min_samples",
    section: "inertia_cursor",
    type: "int32",
    defaultValue: 2,
    min: 1,
    max: 12,
    step: 1,
    advanced: true,
    dependsOn: "in_cursor_enable",
    label: { ja: "必要サンプル数", en: "Min Samples" },
    description: {
      ja: "慣性を開始するのに必要な直近フレーム数",
      en: "Minimum recent motion frames required to trigger inertia.",
    },
  },
  {
    key: "in_cursor_min_speed",
    section: "inertia_cursor",
    type: "int32",
    defaultValue: 10,
    min: 1,
    max: 500,
    step: 1,
    advanced: true,
    dependsOn: "in_cursor_enable",
    label: { ja: "発動する最小速度", en: "Min Avg Speed" },
    description: {
      ja: "この平均速度以上で弾いたときだけ慣性を発動します",
      en: "Minimum average speed required to start cursor inertia.",
    },
  },

  // Scroll Inertia (6)
  {
    key: "in_scroll_enable",
    section: "inertia_scroll",
    type: "bool",
    defaultValue: true,
    label: { ja: "スクロール慣性", en: "Scroll Inertia" },
    description: {
      ja: "2本指スクロールを弾いて離したあとに慣性スクロールを継続します",
      en: "Continue smooth inertial scrolling after releasing a 2-finger flick.",
    },
  },
  {
    key: "in_scroll_decay",
    section: "inertia_scroll",
    type: "int32",
    defaultValue: 980,
    min: 0,
    max: 1000,
    step: 5,
    dependsOn: "in_scroll_enable",
    label: { ja: "スクロール慣性の伸び（減衰率）", en: "Scroll Inertia Decay" },
    description: {
      ja: "値が大きいほど長くスクロールします（標準: 980 / 最大: 1000）",
      en: "Higher values coast longer before stopping (default: 980).",
    },
  },
  {
    key: "in_scroll_window_ms",
    section: "inertia_scroll",
    type: "int32",
    defaultValue: 60,
    min: 1,
    max: 500,
    step: 5,
    unit: "ms",
    advanced: true,
    dependsOn: "in_scroll_enable",
    label: { ja: "直近速度の計測ウィンドウ", en: "Recent Window" },
    description: {
      ja: "指を離す直前の何 ms 分のスクロールから初速を計算するか",
      en: "Time window before release used to evaluate scroll flick velocity.",
    },
  },
  {
    key: "in_scroll_stale_ms",
    section: "inertia_scroll",
    type: "int32",
    defaultValue: 35,
    min: 1,
    max: 500,
    step: 5,
    unit: "ms",
    advanced: true,
    dependsOn: "in_scroll_enable",
    label: { ja: "静止許容ギャップ", en: "Stale Gap" },
    description: {
      ja: "最後のスクロール移動から指離れまでの最大許容時間",
      en: "Max idle time between last scroll sample and release.",
    },
  },
  {
    key: "in_scroll_min_samples",
    section: "inertia_scroll",
    type: "int32",
    defaultValue: 1,
    min: 1,
    max: 12,
    step: 1,
    advanced: true,
    dependsOn: "in_scroll_enable",
    label: { ja: "必要サンプル数", en: "Min Samples" },
    description: {
      ja: "慣性スクロールを開始するのに必要な直近サンプル数",
      en: "Minimum recent scroll frames required to trigger inertia.",
    },
  },
  {
    key: "in_scroll_min_speed",
    section: "inertia_scroll",
    type: "int32",
    defaultValue: 4,
    min: 1,
    max: 500,
    step: 1,
    advanced: true,
    dependsOn: "in_scroll_enable",
    label: { ja: "発動する最小速度", en: "Min Avg Speed" },
    description: {
      ja: "この平均速度以上で弾いたときだけスクロール慣性を発動します",
      en: "Minimum average speed required to start scroll inertia.",
    },
  },

  // 1-Finger Gestures (8)
  {
    key: "1f_tap_enable",
    section: "gesture_1f",
    type: "bool",
    defaultValue: true,
    label: { ja: "1本指タップ（MB1: 左クリック）", en: "1-Finger Tap (MB1 / Left Click)" },
    description: {
      ja: "1本指での短いタップをクリックとして出力します",
      en: "Emit MB1 click on a quick single-finger tap.",
    },
  },
  {
    key: "1f_tap_drag_enable",
    section: "gesture_1f",
    type: "bool",
    defaultValue: true,
    dependsOn: "1f_tap_enable",
    label: { ja: "1本指 TapDrag（タップ＆ドラッグ）", en: "1-Finger TapDrag" },
    description: {
      ja: "タップ直後の2回目タッチでボタンを押したままドラッグできるようにします",
      en: "Keep MB1 held when touching down again right after a tap.",
    },
  },
  {
    key: "1f_tap_max_ms",
    section: "gesture_1f",
    type: "int32",
    defaultValue: 250,
    min: 1,
    max: 1000,
    step: 10,
    unit: "ms",
    dependsOn: "1f_tap_enable",
    label: { ja: "タップ判定の最大時間", en: "Max Tap Duration" },
    description: {
      ja: "指が触れてから離れるまでこの時間以内ならタップと判定します",
      en: "Maximum contact time recognized as a 1F tap.",
    },
  },
  {
    key: "1f_tap_move",
    section: "gesture_1f",
    type: "int32",
    defaultValue: 50,
    min: 1,
    max: 1000,
    step: 5,
    dependsOn: "1f_tap_enable",
    label: { ja: "タップ中の許容ブレ量", en: "Tap Move Tolerance" },
    description: {
      ja: "タップ中にこれ以上指が動くとカーソル移動とみなします",
      en: "Max finger movement allowed during a 1F tap.",
    },
  },
  {
    key: "1f_tap_drag_gap_ms",
    section: "gesture_1f",
    type: "int32",
    defaultValue: 160,
    min: 1,
    max: 1000,
    step: 10,
    unit: "ms",
    dependsOn: "1f_tap_drag_enable",
    label: { ja: "TapDrag 受付猶予時間", en: "TapDrag Hold Gap" },
    description: {
      ja: "1回目のタップ後に2回目タッチを待つ最大時間",
      en: "Max wait window after 1F tap to engage drag hold.",
    },
  },
  {
    key: "1f_drag_lock_enable",
    section: "gesture_1f",
    type: "bool",
    defaultValue: false,
    dependsOn: "1f_tap_drag_enable",
    label: { ja: "1本指 TapDrag ロック（ドラッグ保持）", en: "1-Finger TapDrag Lock (Drag Hold)" },
    description: {
      ja: "TapDrag の2回目タッチを一定時間以上続けると指を離してもドラッグ状態を維持します（1〜3本指タップで解除・ロック中も慣性/2Fスクロール可）",
      en: "Keep MB1 latched after lifting if the 2nd TapDrag touch lasts long enough (unlock with any 1F–3F tap; inertia and 2F scroll remain active).",
    },
  },
  {
    key: "1f_drag_lock_ms",
    section: "gesture_1f",
    type: "int32",
    defaultValue: 1000,
    min: 100,
    max: 3000,
    step: 50,
    unit: "ms",
    dependsOn: "1f_drag_lock_enable",
    label: { ja: "ドラッグロック発動時間", en: "Drag Lock Hold Time" },
    description: {
      ja: "2回目タッチ開始からこの時間以上タッチを継続（移動中も可）するとドラッグロックが発動します",
      en: "Minimum duration of the 2nd TapDrag touch (even while moving) to latch drag lock.",
    },
  },
  {
    key: "1f_drag_lock_timeout_ms",
    section: "gesture_1f",
    type: "int32",
    defaultValue: 0,
    min: 0,
    max: 30000,
    step: 500,
    unit: "ms",
    dependsOn: "1f_drag_lock_enable",
    label: { ja: "無操作自動解除タイムアウト（0=無効）", en: "Drag Lock Auto-Release Timeout (0 = Off)" },
    description: {
      ja: "ドラッグロック中に無操作（指離れ・慣性停止）がこの時間続くと自動で解除します。0 で無制限",
      en: "Automatically release drag lock after this idle duration with no touch or inertia. Set to 0 to disable.",
    },
  },

  // 2-Finger Tap (8)
  {
    key: "2f_tap_enable",
    section: "gesture_2f_tap",
    type: "bool",
    defaultValue: true,
    label: { ja: "2本指タップ（MB2: 右クリック）", en: "2-Finger Tap (MB2 / Right Click)" },
    description: {
      ja: "2本指での短いタップを右クリック等として出力します",
      en: "Emit MB2 click on a quick two-finger tap.",
    },
  },
  {
    key: "2f_tap_drag_enable",
    section: "gesture_2f_tap",
    type: "bool",
    defaultValue: true,
    dependsOn: "2f_tap_enable",
    label: { ja: "2本指 TapDrag", en: "2-Finger TapDrag" },
    description: {
      ja: "2本指タップ直後の2回目タッチで右ドラッグ等を保持します",
      en: "Keep MB2 held when touching down again right after a 2F tap.",
    },
  },
  {
    key: "2f_tap_max_ms",
    section: "gesture_2f_tap",
    type: "int32",
    defaultValue: 250,
    min: 1,
    max: 1000,
    step: 10,
    unit: "ms",
    dependsOn: "2f_tap_enable",
    label: { ja: "タップ判定の最大時間", en: "Max Tap Duration" },
    description: {
      ja: "2本指タップと判定する最大接触時間",
      en: "Maximum contact time recognized as a 2F tap.",
    },
  },
  {
    key: "2f_tap_move",
    section: "gesture_2f_tap",
    type: "int32",
    defaultValue: 50,
    min: 1,
    max: 1000,
    step: 5,
    dependsOn: "2f_tap_enable",
    label: { ja: "タップ中の許容ブレ量", en: "Tap Move Tolerance" },
    description: {
      ja: "2本指タップ中に許容する重心・指間距離の変化量",
      en: "Max centroid/distance movement allowed during a 2F tap.",
    },
  },
  {
    key: "2f_tap_drag_gap_ms",
    section: "gesture_2f_tap",
    type: "int32",
    defaultValue: 200,
    min: 1,
    max: 1000,
    step: 10,
    unit: "ms",
    dependsOn: "2f_tap_drag_enable",
    label: { ja: "TapDrag 受付猶予時間", en: "TapDrag Hold Gap" },
    description: {
      ja: "2本指タップ後に2回目タッチを待つ最大時間",
      en: "Max wait window after 2F tap to engage drag hold.",
    },
  },
  {
    key: "2f_drag_lock_enable",
    section: "gesture_2f_tap",
    type: "bool",
    defaultValue: false,
    dependsOn: "2f_tap_drag_enable",
    label: { ja: "2本指 TapDrag ロック（ドラッグ保持）", en: "2-Finger TapDrag Lock (Drag Hold)" },
    description: {
      ja: "2F TapDrag の2回目タッチ（途中の1本指ドラッグ含む）を一定時間以上続けると指を離しても MB2 を保持します（1〜3本指タップで解除・ロック中も慣性/2Fスクロール可）",
      en: "Keep MB2 latched after lifting if the 2nd 2F TapDrag touch (including 2F→1F drag) lasts long enough (unlock with any 1F–3F tap; inertia and 2F scroll remain active).",
    },
  },
  {
    key: "2f_drag_lock_ms",
    section: "gesture_2f_tap",
    type: "int32",
    defaultValue: 1000,
    min: 100,
    max: 3000,
    step: 50,
    unit: "ms",
    dependsOn: "2f_drag_lock_enable",
    label: { ja: "ドラッグロック発動時間", en: "Drag Lock Hold Time" },
    description: {
      ja: "2回目2本指タッチ着地から全指離しまでの通算時間がこの値以上に達するとドラッグロックが発動します",
      en: "Minimum total duration from 2nd 2F touch down (including 2F→1F drag) to latch drag lock.",
    },
  },
  {
    key: "2f_drag_lock_timeout_ms",
    section: "gesture_2f_tap",
    type: "int32",
    defaultValue: 0,
    min: 0,
    max: 30000,
    step: 500,
    unit: "ms",
    dependsOn: "2f_drag_lock_enable",
    label: { ja: "無操作自動解除タイムアウト（0=無効）", en: "Drag Lock Auto-Release Timeout (0 = Off)" },
    description: {
      ja: "2F ドラッグロック中に無操作（指離れ・慣性停止）がこの時間続くと自動で解除します。0 で無制限",
      en: "Automatically release 2F drag lock after this idle duration with no touch or inertia. Set to 0 to disable.",
    },
  },

  // 2-Finger Scroll (5)
  {
    key: "2f_scroll_v_enable",
    section: "gesture_2f_scroll",
    type: "bool",
    defaultValue: true,
    label: { ja: "2本指 縦スクロール", en: "Vertical Scroll" },
    description: {
      ja: "2本指ドラッグによる上下スクロールを有効化します",
      en: "Enable two-finger vertical scrolling.",
    },
  },
  {
    key: "2f_scroll_h_enable",
    section: "gesture_2f_scroll",
    type: "bool",
    defaultValue: true,
    label: { ja: "2本指 横スクロール", en: "Horizontal Scroll" },
    description: {
      ja: "2本指ドラッグによる左右スクロールを有効化します",
      en: "Enable two-finger horizontal scrolling.",
    },
  },
  {
    key: "2f_scroll_start_move",
    section: "gesture_2f_scroll",
    type: "int32",
    defaultValue: 50,
    min: 1,
    max: 2000,
    step: 5,
    label: { ja: "スクロール開始しきい値", en: "Scroll Start Threshold" },
    description: {
      ja: "2本指がこれ以上動くとスクロールモードへ移行します",
      en: "Centroid movement required before entering scroll mode.",
    },
  },
  {
    key: "2f_scroll_snap_enable",
    section: "gesture_2f_scroll",
    type: "bool",
    defaultValue: false,
    label: { ja: "スクロール X/Y 軸スナップ", en: "Scroll X/Y Axis Snap" },
    description: {
      ja: "2本指スクロール開始時の方向が縦・横の閾値角度以内なら、指を離すまでその軸に固定して斜めブレを防ぎます（Excel 等に有効）",
      en: "Lock two-finger scroll to the horizontal or vertical axis when started within the snap angle, preventing unintended cross-axis drift.",
    },
  },
  {
    key: "2f_scroll_snap_angle",
    section: "gesture_2f_scroll",
    type: "int32",
    defaultValue: 20,
    min: 1,
    max: 45,
    step: 1,
    unit: "°",
    dependsOn: "2f_scroll_snap_enable",
    label: { ja: "軸スナップ角度しきい値", en: "Axis Snap Angle Threshold" },
    description: {
      ja: "縦・横それぞれの軸から ±この角度以内の開始方向を軸ロックします（45° にすると斜めを禁止し必ず縦か横にスナップ）",
      en: "Snap to X or Y when scroll starts within ± this angle from an axis (45° disables diagonal scroll completely).",
    },
  },

  // 2-Finger Pinch (3)
  {
    key: "2f_pinch_enable",
    section: "gesture_2f_pinch",
    type: "bool",
    defaultValue: true,
    label: { ja: "2本指ピンチ（ズーム）", en: "2-Finger Pinch (Zoom)" },
    description: {
      ja: "2本指を開閉して ZMOD + ホイール（ズーム等）を出力します",
      en: "Emit ZMOD + wheel events on two-finger pinch in/out.",
    },
  },
  {
    key: "2f_pinch_start_dist",
    section: "gesture_2f_pinch",
    type: "int32",
    defaultValue: 100,
    min: 1,
    max: 2000,
    step: 10,
    dependsOn: "2f_pinch_enable",
    label: { ja: "ピンチ開始しきい値", en: "Pinch Start Distance" },
    description: {
      ja: "2本指の間隔変化がこれ以上に達するとピンチを開始します",
      en: "Finger spacing change required to start pinch mode.",
    },
  },
  {
    key: "2f_pinch_wheel_gain",
    section: "gesture_2f_pinch",
    type: "int32",
    defaultValue: 40,
    min: 1,
    max: 100,
    step: 2,
    unit: "x0.1",
    dependsOn: "2f_pinch_enable",
    label: { ja: "ピンチズーム感度", en: "Pinch Wheel Gain" },
    description: {
      ja: "ピンチ時のホイール出力倍率（10 = 1.0x、40 = 4.0x）",
      en: "Pinch wheel output multiplier (10 = 1.0x, 40 = 4.0x).",
    },
  },

  // 3-Finger Gestures (9)
  {
    key: "3f_tap_enable",
    section: "gesture_3f",
    type: "bool",
    defaultValue: true,
    label: { ja: "3本指タップ（MB3: 中クリック）", en: "3-Finger Tap (MB3 / Middle Click)" },
    description: {
      ja: "3本指での短いタップを中クリック等として出力します",
      en: "Emit MB3 click on a quick three-finger tap.",
    },
  },
  {
    key: "3f_tap_drag_enable",
    section: "gesture_3f",
    type: "bool",
    defaultValue: true,
    dependsOn: "3f_tap_enable",
    label: { ja: "3本指 TapDrag", en: "3-Finger TapDrag" },
    description: {
      ja: "3本指タップ直後の2回目タッチで中ドラッグ等を保持します",
      en: "Keep MB3 held when touching down again right after a 3F tap.",
    },
  },
  {
    key: "3f_tap_max_ms",
    section: "gesture_3f",
    type: "int32",
    defaultValue: 200,
    min: 1,
    max: 1000,
    step: 10,
    unit: "ms",
    dependsOn: "3f_tap_enable",
    label: { ja: "タップ判定の最大時間", en: "Max Tap Duration" },
    description: {
      ja: "3本指タップと判定する最大接触時間",
      en: "Maximum contact time recognized as a 3F tap.",
    },
  },
  {
    key: "3f_tap_move",
    section: "gesture_3f",
    type: "int32",
    defaultValue: 35,
    min: 1,
    max: 1000,
    step: 5,
    dependsOn: "3f_tap_enable",
    label: { ja: "タップ中の許容ブレ量", en: "Tap Move Tolerance" },
    description: {
      ja: "3本指タップ中に許容する移動量",
      en: "Max finger movement allowed during a 3F tap.",
    },
  },
  {
    key: "3f_tap_drag_gap_ms",
    section: "gesture_3f",
    type: "int32",
    defaultValue: 200,
    min: 1,
    max: 1000,
    step: 10,
    unit: "ms",
    dependsOn: "3f_tap_drag_enable",
    label: { ja: "TapDrag 受付猶予時間", en: "TapDrag Hold Gap" },
    description: {
      ja: "3本指タップ後に2回目タッチを待つ最大時間",
      en: "Max wait window after 3F tap to engage drag hold.",
    },
  },
  {
    key: "3f_drag_lock_enable",
    section: "gesture_3f",
    type: "bool",
    defaultValue: false,
    dependsOn: "3f_tap_drag_enable",
    label: { ja: "3本指 TapDrag ロック（ドラッグ保持）", en: "3-Finger TapDrag Lock (Drag Hold)" },
    description: {
      ja: "3F TapDrag の2回目タッチ（途中の2F/1Fドラッグ含む）を一定時間以上続けると指を離しても MB3 を保持します（1〜3本指タップで解除・ロック中も慣性/2Fスクロール可）",
      en: "Keep MB3 latched after lifting if the 2nd 3F TapDrag touch (including 3F→2F/1F drag) lasts long enough (unlock with any 1F–3F tap; inertia and 2F scroll remain active).",
    },
  },
  {
    key: "3f_drag_lock_ms",
    section: "gesture_3f",
    type: "int32",
    defaultValue: 1000,
    min: 100,
    max: 3000,
    step: 50,
    unit: "ms",
    dependsOn: "3f_drag_lock_enable",
    label: { ja: "ドラッグロック発動時間", en: "Drag Lock Hold Time" },
    description: {
      ja: "2回目3本指タッチ着地から全指離しまでの通算時間がこの値以上に達するとドラッグロックが発動します",
      en: "Minimum total duration from 3rd-finger 2nd touch down (including 3F→2F/1F drag) to latch drag lock.",
    },
  },
  {
    key: "3f_drag_lock_timeout_ms",
    section: "gesture_3f",
    type: "int32",
    defaultValue: 0,
    min: 0,
    max: 30000,
    step: 500,
    unit: "ms",
    dependsOn: "3f_drag_lock_enable",
    label: { ja: "無操作自動解除タイムアウト（0=無効）", en: "Drag Lock Auto-Release Timeout (0 = Off)" },
    description: {
      ja: "3F ドラッグロック中に無操作（指離れ・慣性停止）がこの時間続くと自動で解除します。0 で無制限",
      en: "Automatically release 3F drag lock after this idle duration with no touch or inertia. Set to 0 to disable.",
    },
  },
  {
    key: "3f_swipe_threshold",
    section: "gesture_3f",
    type: "int32",
    defaultValue: 200,
    min: 0,
    max: 1000,
    step: 10,
    label: { ja: "3本指スワイプ発動距離（0=無効）", en: "3-Finger Swipe Distance (0 = Off)" },
    description: {
      ja: "上下左右の3本指スワイプ（MB4〜7）が発動する距離。0 にすると無効になります",
      en: "Swipe travel required to trigger MB4-7. Set to 0 to disable 3F swipe.",
    },
  },
];

export const SCHEMA_BY_KEY: Record<string, SettingSchemaItem> = Object.fromEntries(
  IQS9151_SETTINGS_SCHEMA.map((item) => [item.key, item]),
);

/**
 * Fixed binary snapshot field orders (schema version 1).
 * Must match iqs9151_snap_bool_settings[] and iqs9151_snap_int_settings[] in
 * drivers/input/iqs9151_settings.c.
 */
export const SNAPSHOT_V1_LEGACY_BOOL_KEYS = [
  "ptr_cursor_inv_x",
  "ptr_cursor_inv_y",
  "ptr_scroll_inv_x",
  "ptr_scroll_inv_y",
  "in_cursor_enable",
  "in_scroll_enable",
  "1f_tap_enable",
  "1f_tap_drag_enable",
  "1f_drag_lock_enable",
  "2f_tap_enable",
  "2f_tap_drag_enable",
  "2f_drag_lock_enable",
  "2f_scroll_v_enable",
  "2f_scroll_h_enable",
  "2f_scroll_snap_enable",
  "2f_pinch_enable",
  "3f_tap_enable",
  "3f_tap_drag_enable",
  "3f_drag_lock_enable",
] as const;

export const SNAPSHOT_V1_LEGACY_INT_KEYS = [
  "ptr_cursor_speed",
  "ptr_scroll_speed",
  "ptr_rotation_deg",
  "in_cursor_decay",
  "in_cursor_window_ms",
  "in_cursor_stale_ms",
  "in_cursor_min_samples",
  "in_cursor_min_speed",
  "in_scroll_decay",
  "in_scroll_window_ms",
  "in_scroll_stale_ms",
  "in_scroll_min_samples",
  "in_scroll_min_speed",
  "1f_tap_max_ms",
  "1f_tap_move",
  "1f_tap_drag_gap_ms",
  "1f_drag_lock_ms",
  "1f_drag_lock_timeout_ms",
  "2f_tap_max_ms",
  "2f_tap_move",
  "2f_tap_drag_gap_ms",
  "2f_drag_lock_ms",
  "2f_drag_lock_timeout_ms",
  "2f_scroll_start_move",
  "2f_scroll_snap_angle",
  "2f_pinch_start_dist",
  "2f_pinch_wheel_gain",
  "3f_tap_max_ms",
  "3f_tap_move",
  "3f_tap_drag_gap_ms",
  "3f_drag_lock_ms",
  "3f_drag_lock_timeout_ms",
  "3f_swipe_threshold",
] as const;

export const SNAPSHOT_V2_LEGACY_BOOL_KEYS = [
  ...SNAPSHOT_V1_LEGACY_BOOL_KEYS,
  "ptr_cursor_accel_enable",
] as const;

export const SNAPSHOT_V2_LEGACY_INT_KEYS = [
  ...SNAPSHOT_V1_LEGACY_INT_KEYS,
  "ptr_cursor_accel_min_pct",
  "ptr_cursor_accel_max_pct",
  "ptr_cursor_accel_min_speed",
  "ptr_cursor_accel_max_speed",
] as const;

export const SNAPSHOT_BOOL_KEYS = SNAPSHOT_V2_LEGACY_BOOL_KEYS;

export const SNAPSHOT_INT_KEYS = [
  ...SNAPSHOT_V2_LEGACY_INT_KEYS,
  "1f_touch_strength_min",
  "1f_liftoff_drop_pct",
] as const;

export const SNAPSHOT_LAYOUTS: readonly {
  readonly boolKeys: readonly string[];
  readonly intKeys: readonly string[];
}[] = [
  { boolKeys: SNAPSHOT_BOOL_KEYS, intKeys: SNAPSHOT_INT_KEYS },
  { boolKeys: SNAPSHOT_V2_LEGACY_BOOL_KEYS, intKeys: SNAPSHOT_V2_LEGACY_INT_KEYS },
  { boolKeys: SNAPSHOT_V1_LEGACY_BOOL_KEYS, intKeys: SNAPSHOT_V1_LEGACY_INT_KEYS },
];
