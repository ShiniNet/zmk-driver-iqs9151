# zmk-driver-iqs9151

私が自作したIQS9151トラックパッドモジュールをZMKで使用するための専用ドライバです。  
トラックパッドによるカーソル移動/タップ/スクロール/ピンチインアウトや複数指ジェスチャなどの操作を扱えるようになります。  
また、ZMKからトラックパッドの動作設定を行いやすくする為の拡張機能がいくつか追加されます。

トラックパッドモジュール本体は[Booth（準備中）](https://shininet.booth.pm/)より入手可能です。  

<img width="600"  alt="image" src="https://github.com/user-attachments/assets/76c1e221-bab2-4d7d-9250-408a9b767e39" />

## ドライバの特徴

- IQS9151トラックパッドの入力をZMKへ統合
- 1本指カーソル移動、タップ＆タップドラッグ（ドラッグロック対応）
- 2本指スクロール（縦/横・X/Y軸スナップ対応）、タップ＆タップドラッグ（ドラッグロック対応）、ピンチインアウト
- 3本指タップ＆タップドラッグ（ドラッグロック対応）、スワイプ系ジェスチャ（設定に応じて有効化）
- 滑らかな慣性カーソル/スクロール対応
- ドライバ内での速度倍率・1F カーソル加速度カーブ・任意角度回転（`-180°〜180°`）・軸反転に対応
- 押下中のみ減速する明示的低速モード Behavior（`&tp_slow <cursor%> <scroll%>` / `zmk,input-processor-tp-slow`）を同梱
- ZMKのキーマップ連携（レイヤーごとに動作の割り当て可能）
- **通常 ZMK（DYA 不要）で Kconfig だけで全機能を設定可能**（同梱の `zip_dynamic_scaler` によるキー操作での動的倍率変更も利用可能）
- **任意オプション**：DYA Studio 導入環境では専用 Web UI（[IQS9151 Trackpad Studio](https://shininet.github.io/zmk-driver-iqs9151/)）から全 57 項目をリアルタイム調整・Flash 保存可能


## クイックスタート

ここでは最小構成での導入手順を示します。  
前提となるZMKの基本構成・ビルド手順は本ドキュメントでは取り扱いません。

### 1. `west.yml` にモジュールを追加

```yaml
manifest:
  remotes:
    - name: zmkfirmware
      url-base: https://github.com/zmkfirmware
    - name: ShiniNet                                #<---add this
      url-base: https://github.com/ShiniNet         #<---add this

  projects:
    - name: zmk
      remote: zmkfirmware
      revision: v0.3.0
      import: app/west.yml

    - name: zmk-driver-iqs9151                      #<---add this
      remote: ShiniNet                              #<---add this
      revision: main                                #<---add this

  self:
    path: config
```

### 2. `.conf` に必要設定を追加

```conf
CONFIG_I2C=y
CONFIG_ZMK_POINTING=y
CONFIG_ZMK_POINTING_SMOOTH_SCROLLING=y
CONFIG_INPUT_IQS9151=y
```

必要に応じてトラックパッドの調整やジェスチャーON/OFFや閾値の設定を追加してください（[IQS9151 Driver Kconfig Reference](https://github.com/ShiniNet/zmk-driver-iqs9151/blob/main/documents/iqs9151_kconfig_reference.md)参照）。

### 3. DTS(overlay) にIQS9151ノードを追加（Xiao BLE且つセントラル側の例）

```dts
&xiao_i2c {
    status = "okay";

    iqs9151: iqs9151@56 {
        compatible = "azoteq,iqs9151";
        reg = <0x56>;
        status = "okay";
        irq-gpios = <&gpio1 11 (GPIO_ACTIVE_LOW)>;
    };
};

/ {
    trackpad_listener {
        compatible = "zmk,input-listener";
        device = <&iqs9151>;
        status = "okay";
    };
};
```
必要に応じてトラックパッドの速度調整や仮想キー連携を行う場合は、Behavior / Input Processor を追加してください（[Behavior / Input Processor Reference](https://github.com/ShiniNet/zmk-driver-iqs9151/blob/main/documents/behavior_input_processor_reference.md)参照）。

### 4. 物理配線

- `SDA` -> MCUのI2C SDA（Xiao BLEの場合D4）
- `SCL` -> MCUのI2C SCL（Xiao BLEの場合D5）
- `DR` -> DTSの`irq-gpios`で指定したGPIO入力（今回の例ではGPIO1.11=D6）
- `RST` -> MCUのRESETピン（省略可能）
- `3.3V` -> 3.3V電源
- `GND` -> GND

※SDA/SCL/DRのプルアップ抵抗はトラックパッド側に4.7KΩ実装済みなので不要。  

<img width="1816" height="1334" alt="2026-03-27_16h37_57" src="https://github.com/user-attachments/assets/95b96d59-c3e7-432c-b41d-6f99093fd536" />

> [!WARNING]
> - 以下の画像の例はDTSの`irq-gpios`へGPIO0.02=D0に設定したときの配線例です。
> - （DRに接続した白ワイヤーをXiaoBLEのD0に接続しています。）

<img width="1083" height="600" alt="2026-03-27_15h43_31" src="https://github.com/user-attachments/assets/ba32499c-6387-4ba4-9f93-6c0c47308d7e" />

### 5. トラックパッドの接続と組立て

- FFCにトラックパッドを接続します。
- トラックパッドに厚さ1mm程度の任意のオーバーレイを貼り付けます。（アクリル板、プラ版、PLA、PETGなど。）

> [!WARNING]
> - FFCは青い面が手前側に見える向きに差し込んでください。
> - 付属のブレークアウトボードを使用する場合、FFCは6PINの接点が反転しているタイプを使用してください。
> - トラックパッドにオーバーレイを取り付けない裸の状態で使用すると、センサー飽和を起こして正しく動作しません。

<img width="1144" height="586" alt="2026-03-27_16h09_46" src="https://github.com/user-attachments/assets/63f06b36-9f48-481c-8e7e-c03caf2363a6" />

### 6. 動作確認（デフォルト機能）

- ビルド/書き込み後、1～2本指スワイプによるポインタ移動とスクロールを確認
- 1～3本指タップによる左右中クリック、タップドラッグを確認
- 3本指左右スワイプによるマウスボタン4-5(進む戻る)の出力を確認

※更なる動作をキーマップから設定できるようにするにはコンフィグ及びDTSの設定が必要です。  
  
  
## 段階導入ガイド（通常 ZMK → DYA Studio / 専用 Web UI）

本ドライバは **DYA 非依存** で設計されており、まずは通常の ZMK 環境に Kconfig のみで導入し、必要になった段階で DYA Studio / 専用 Web UI 連携を有効化できます。

### Step 1：通常の ZMK で使う（DYA 不要・Kconfig のみで完結）

上記の「クイックスタート」の構成だけでそのまま動作します（`CONFIG_INPUT_IQS9151_CUSTOM_SETTINGS` は既定 `n` のため、DYA 関連コードはコンパイル対象から除外されます）。

- 速度倍率・1F カーソル加速度・任意角度回転（`-180°〜180°`）・軸反転・慣性・1F/2F/3F ジェスチャー・TapDrag ロック・2F スクロール軸スナップの **全 57 項目** を `.conf`（Kconfig）から静的に設定できます（詳細は [IQS9151 Driver Kconfig Reference](documents/iqs9151_kconfig_reference.md)）。
- キー操作によるカーソル／スクロール速度の動的変更（NVS 保存込み）を使いたい場合は、同梱の `zip_dynamic_scaler` も DYA なしで利用できます（[Behavior / Input Processor Reference](documents/behavior_input_processor_reference.md)）。

### Step 2：DYA Studio ＋ 専用 Web UI を追加する（任意オプション）

すでに DYA Studio 対応構成（`cormoran/zmk` ＋ `cormoran/zmk-feature-custom-settings`）を導入しているキーボードでは、以下の設定を追加するだけで専用 Web UI（[IQS9151 Trackpad Studio](https://shininet.github.io/zmk-driver-iqs9151/)）から全 57 項目をリアルタイム調整（RAM 即時反映）・Flash 保存できるようになります（DYA Studio の `Subsystems` タブからもリンクが開けます）。

```conf
# DYA Custom Settings + IQS9151 専用 Web UI 連携（Central 側 / 単体キーボード）
CONFIG_SETTINGS=y
CONFIG_SETTINGS_NVS=y
CONFIG_ZMK_CUSTOM_SETTINGS=y
CONFIG_INPUT_IQS9151_CUSTOM_SETTINGS=y
```

スプリットキーボードで **Peripheral 側のトラックパッドも Web UI から調整したい場合** は、Central / Peripheral 双方に以下も追加します：

```conf
CONFIG_ZMK_SPLIT_RELAY_EVENT=y
CONFIG_ZMK_SPLIT_RELAY_EVENT_DATA_LEN=240
CONFIG_ZMK_CUSTOM_SETTINGS_SPLIT_RPC_RELAY=y
CONFIG_ZMK_CUSTOM_SETTINGS_LARGE_VALUE_MAX_SIZE=256
CONFIG_SYSTEM_WORKQUEUE_STACK_SIZE=4096
CONFIG_ZMK_LOW_PRIORITY_THREAD_STACK_SIZE=4096
```

> [!TIP]
> Step 1 で `.conf` に指定した各 `CONFIG_INPUT_IQS9151_*` の値は、Step 2 有効化後もそのまま **Web UI 側のデフォルト値（Reset 時の復帰値）** として引き継がれます。

---

## 応用編（ドキュメント整備中...）

- ZMKキーマップと連携しKeymap EditorやZMK Studioからトラックパッドの動作を変更する
- キー入力によってトラックパッドのカーソル(スクロール)速度を動的に変更する
- スプリットキーボード構成への組み込み。ダブルトラックパッド化

> [!TIP]
> - 具体的な実装例は[ LaLapad Gen2のファームウェアリポジトリ](https://github.com/ShiniNet/zmk-config-LalaPadGen2)を参照してください。
> - トラックパッドの機能や使い方については[LaLapag Gen2の使い方](https://github.com/ShiniNet/LaLaPadGen2/blob/main/guide/HowtoUse.md#%E3%83%88%E3%83%A9%E3%83%83%E3%82%AF%E3%83%91%E3%83%83%E3%83%89%E3%81%AE%E6%A9%9F%E8%83%BD)を参考にしてください。


## 対応環境

- 通常 ZMK 構成（Kconfig 静的設定）：ZMK Firmware `v0.3.0` 以上（DYA 不要）
- 専用 Web UI 連携（任意オプション）：`cormoran/zmk`（DYA Studio 対応）＋ `cormoran/zmk-feature-custom-settings`
- 確認済みMCU/ボード: `Seeed XIAO BLE` / `Seeed XIAO BLE Plus`
- 他のnRF52840系ボードでも動作する可能性はありますが、未検証です（利用は自己責任）。
- 最低でも `SDA/SCL/DR` 用GPIO + `3.3V/GND` が利用可能であること。
- 1 MCU につき IQS9151 を 1 個接続する構成を前提としています（スプリットキーボードでは左右それぞれの MCU で独立設定可能）。

## 注意事項

- `TPS65` など同社の汎用トラックパッド等では動作しません。


## 免責事項・その他

- 本ドライバは継続開発中のため、意図しない動作の変更や不具合が発生する可能性があります。
- 意図しない更新を避けたい場合、ユーザー側でフォークしたバージョンを使用するなど対策してください。
- 本ソフトウェアは現状有姿（as is）で提供され、利用・導入・運用は利用者の自己責任です。
- ドライバ自体の不具合やその他の問題を見つけた場合、ISSUEを起こしてください。
