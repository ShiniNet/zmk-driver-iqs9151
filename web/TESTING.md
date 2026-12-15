# IQS9151 Trackpad Studio — 自動テスト ＆ 実機テストガイド

Web UI のエッジケース検証（仮想キーボード）と、USB 接続した実機 LaLaPadGen2 / ZMK キーボードに対する GUI＆RPC 状態監視を自動化するテスト基盤です。

---

## 1. 仮想キーボードによる Web UI E2E テスト（実機不要）

`tests/mock/virtualKeyboardServer.ts` が ZMK Studio のフレーミング・Protobuf・バイナリスナップショット（`GET_SNAPSHOT`）を喋るローカル WebSocket 仮想キーボードを起動し、Playwright で実際のブラウザ操作を自動検証します。

```powershell
# 全エッジケース E2E テストを実行（約 15〜20 秒）
npm --prefix modules/zmk-driver-iqs9151/web run test:e2e
```

カバーしている主なエッジケース（`tests/e2e/trackpad-studio.spec.ts`・全 9 シナリオ）：
1. 57 項目 `GET_SNAPSHOT` 一括読込、Central / Peripheral ノード切替、全 4 タブ、日英切替、切断→再接続
2. RAM 即時反映 → `Discard` → `Save to Flash` → `All Nodes` 差異バッジ＆一括同期 → `Reset Defaults`
3. Studio ロック状態での閲覧専用ガード → キーボード側 `lockStateChanged` 通知での自動アンロック（余計な再読込なし）→ 未保存 RAM あり再ロック時の通知表示
4. 旧ファーム互換（v1 レガシー 52 項目スナップショット、および `GET_SNAPSHOT` 未対応時のチャンク分割フォールバック）
5. `dependsOn` 依存チェーンと詳細 `<details>` セクション（カーソル加速度）
6. JSON Export ＆ 差分のみの Import、不正 JSON のエラーハンドリング
7. サブシステム未搭載ファーム、ハンドシェイクハング時のキャンセル復帰、Peripheral オフライン動作、GATT 切断時の自動ページ再読込
8. Peripheral 向け 0ms 間隔 8 項目連続バースト編集 → デバウンス中即 `Save to Flash` のキューフラッシュ＆ACK ペーシング検証

---

## 2. 実機 USB ブリッジ ＆ 状態監視 CLI

### 接続中ポートの確認
```powershell
npm --prefix modules/zmk-driver-iqs9151/web run bridge -- --list
```

### 実機の情報・設定の直接監視・操作（CLI）
> 他のアプリ（DYA Studio / ZMK Studio 等）が同じ COM ポートを開いている場合は先に切断してください。

```powershell
# デバイス名・ロック状態・カスタムサブシステム一覧（JSON）
npm --prefix modules/zmk-driver-iqs9151/web run kb -- info

# IQS9151 全 57 項目スナップショット（Central + Peripheral）
npm --prefix modules/zmk-driver-iqs9151/web run kb -- snapshot
npm --prefix modules/zmk-driver-iqs9151/web run kb -- snapshot --diff-only
npm --prefix modules/zmk-driver-iqs9151/web run kb -- snapshot --json

# 単一キー読み書き（RAM のみ / --persist で Flash 永続化）
npm --prefix modules/zmk-driver-iqs9151/web run kb -- get ptr_cursor_speed --source 0
npm --prefix modules/zmk-driver-iqs9151/web run kb -- set ptr_cursor_speed 120 --source 0
npm --prefix modules/zmk-driver-iqs9151/web run kb -- discard --source 0
npm --prefix modules/zmk-driver-iqs9151/web run kb -- save --source all

# ロック状態のリアルタイム監視（&studio_unlock 押下検知など）
npm --prefix modules/zmk-driver-iqs9151/web run kb -- watch-lock --duration 30

# デバッグログ用 USB シリアルのリアルタイム収集（BLE 接続時のファームログ監視向け）
npm --prefix modules/zmk-driver-iqs9151/web run kb -- watch-log --port COM11 --baud 115200 --out debug.log
```

### ローカル USB ↔ WebSocket ブリッジを常駐させて Web UI / CLI から使う
```powershell
# 自動検出した ZMK USB ポートを ws://127.0.0.1:8765 へ中継（GET /health で状態確認可）
npm --prefix modules/zmk-driver-iqs9151/web run bridge -- --auto

# 起動中のブリッジ経由で CLI から監視
npm --prefix modules/zmk-driver-iqs9151/web run kb -- info --bridge ws://127.0.0.1:8765
```

ローカル開発サーバ（`npm run dev`）をブラウザで開く際、URL に `?wsBridge=ws://127.0.0.1:8765` を付けると、OS のシリアルピッカー無しで「USB (Serial) で接続」ボタンから即座に実機へ接続できます（`&autoConnect=serial` を付けるとページ表示と同時に自動接続します）。

> **セキュリティ仕様**: `wsBridge` パラメータは `127.0.0.1` / `localhost` / `::1` のループバックアドレスのみ許可し、それ以外のホストは拒否します。

---

## 3. 実機 Playwright E2E テスト（GUI ＆ RPC 突合せ・全 6 シナリオ）

USB 接続された実機に対して自動ブリッジ起動から GUI 操作・CLI 生 RPC 突合せまでを 1 コマンドで実行します（`tests/e2e/hardware-smoke.spec.ts`）：
1. **Test 1**: CLI 生スナップショットと Web UI DOM の突合せ ＋ Central RAM 編集 → `Discard`
2. **Test 2**: Peripheral 1（BLE Split Relay）個別編集 ＋ カーソル加速度 ＆ 詳細慣性ゲート ＋ `All Nodes` 同期 → 全 `Discard`
3. **Test 3**: 実機 JSON Export → Central & Peripheral 変更 → 差分 JSON Import → `Discard`
4. **Test 4**（`HW_ALLOW_FLASH_TEST=1`）: Central & Peripheral `Save to Flash` → `Reload` 確認 → 元値復元 ＆ `Save to Flash`
5. **Test 5**: 詳細慣性ゲート全 8 項目 × 左右（計 16 パターン）の **0ms 連続バースト編集** → CLI `GET_SNAPSHOT` 全件突合せ → `All Nodes` 差異バッジ確認 → `Discard`
6. **Test 6**（`HW_ALLOW_FLASH_TEST=1`）: Central & Peripheral 非デフォルト値を Flash 保存 → `All Nodes` `Reset Defaults` → CLI で全 57 項目初期値復帰を確認（事前カスタム設定がある場合は自動復元）

```powershell
# Flash を書き換えない安全テスト（Test 1〜3, 5）
npm --prefix modules/zmk-driver-iqs9151/web run test:hw

# 既に起動中のブリッジを使う場合
$env:HW_BRIDGE_URL="ws://127.0.0.1:8765"; npm --prefix modules/zmk-driver-iqs9151/web run test:hw

# Flash 保存＆Reset Defaults まで含めて全 6 シナリオ検証する場合（アンロック状態が必要）
$env:HW_ALLOW_FLASH_TEST="1"; npm --prefix modules/zmk-driver-iqs9151/web run test:hw
```
