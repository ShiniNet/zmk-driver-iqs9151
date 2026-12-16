import { useEffect, useMemo, useState } from "react";
import type { Lang } from "../settingsSchema";
import type { TransportKind } from "../studioTransport";
import {
  detectBrowserSupport,
  detectIsBrave,
  formatConnectionError,
  type ConnectionErrorInfo,
} from "../connectionSupport";

const HOWTO_USE_URL =
  "https://github.com/ShiniNet/LaLaPadGen2/blob/main/guide/HowtoUse.md#%E3%82%AB%E3%82%B9%E3%82%BF%E3%83%9E%E3%82%A4%E3%82%BA%E8%A8%AD%E5%AE%9A%E3%81%AE%E5%A4%89%E6%9B%B4";
const DRIVER_README_URL = "https://github.com/ShiniNet/zmk-driver-iqs9151";

interface ConnectLandingProps {
  lang: Lang;
  isLoading: boolean;
  connectingMethod: TransportKind | null;
  isDisconnecting: boolean;
  error: string | null;
  errorInfo: ConnectionErrorInfo | null;
  onConnect: (method: TransportKind) => void;
  onCancelConnect: () => void;
  onEnterDemo: () => void;
}

export function ConnectLanding({
  lang,
  isLoading,
  connectingMethod,
  isDisconnecting,
  error,
  errorInfo,
  onConnect,
  onCancelConnect,
  onEnterDemo,
}: ConnectLandingProps) {
  const isJa = lang === "ja";
  const browserSupport = useMemo(() => detectBrowserSupport(), []);
  const [isBrave, setIsBrave] = useState(false);
  const [troubleshootOpen, setTroubleshootOpen] = useState(false);

  useEffect(() => {
    let active = true;
    void detectIsBrave().then((result) => {
      if (active) setIsBrave(result);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (error || errorInfo) {
      setTroubleshootOpen(true);
    }
  }, [error, errorInfo]);

  const formattedError = useMemo(() => {
    if (errorInfo) {
      return formatConnectionError(errorInfo, lang);
    }
    if (error) {
      return {
        message: error,
        hint: isJa
          ? "※ DYA Studio などの他タブ・アプリがキーボードに接続中の場合、ポート競合により接続できません。先に切断またはタブを閉じてから再試行してください。"
          : "* If DYA Studio or another tab/app is connected to the keyboard, a port conflict will prevent connection. Disconnect or close it first, then retry.",
        showBleReloadButton: /getPrimaryService|GATT|Bluetooth/i.test(error),
      };
    }
    return null;
  }, [error, errorInfo, lang, isJa]);

  const canUseSerial = browserSupport.hasBridgeOrTest || browserSupport.hasSerial;
  const canUseBluetooth = browserSupport.hasBridgeOrTest || browserSupport.hasBluetooth;

  const browserNotice = useMemo<{
    severity: "warn" | "info";
    title: string;
    body: string;
  } | null>(() => {
    if (browserSupport.hasBridgeOrTest) return null;

    if (!browserSupport.hasSerial && !browserSupport.hasBluetooth) {
      if (browserSupport.isIOS && !browserSupport.isBluefy) {
        return {
          severity: "warn",
          title: isJa
            ? "このブラウザ（iOS Safari 等）はキーボード接続に非対応です"
            : "This browser (iOS Safari, etc.) cannot connect to keyboards",
          body: isJa
            ? "iOS から無線（BLE）接続するには Bluefy アプリをご利用ください。PC の場合は Google Chrome / Microsoft Edge をご利用ください（デモモードはこのまま試せます）。"
            : "Use the Bluefy app on iOS for Bluetooth (BLE) connection, or Google Chrome / Microsoft Edge on PC (Demo Mode still works here).",
        };
      }
      return {
        severity: "warn",
        title: isJa
          ? "このブラウザは Web Serial / Web Bluetooth に非対応です"
          : "Web Serial and Web Bluetooth are not supported in this browser",
        body: isJa
          ? "キーボードへ接続するには PC 版 Google Chrome または Microsoft Edge をご利用ください（Firefox・Safari は非対応です。デモモードはこのまま試せます）。"
          : "Please use Google Chrome or Microsoft Edge on PC to connect to your keyboard (Firefox and Safari are not supported. Demo Mode still works here).",
      };
    }

    if (!browserSupport.hasSerial && browserSupport.hasBluetooth) {
      if (browserSupport.isAndroid) {
        return {
          severity: "info",
          title: isJa
            ? "Android では Bluetooth (BLE) 接続をご利用ください"
            : "Use Bluetooth (BLE) on Android",
          body: isJa
            ? "Android 版 Chrome は Web Serial 非対応のため USB 接続は利用できません。Bluetooth (BLE) で接続してください。"
            : "Chrome on Android does not support Web Serial (USB). Please connect via Bluetooth (BLE).",
        };
      }
      if (browserSupport.isBluefy) {
        return {
          severity: "info",
          title: isJa
            ? "Bluefy では Bluetooth (BLE) 接続をご利用ください"
            : "Use Bluetooth (BLE) in Bluefy",
          body: isJa
            ? "USB 接続は利用できないため、Bluetooth (BLE) で接続してください。"
            : "USB connection is not available in Bluefy. Please connect via Bluetooth (BLE).",
        };
      }
      return {
        severity: "info",
        title: isJa
          ? "このブラウザは USB (Web Serial) に非対応です"
          : "USB (Web Serial) is unavailable in this browser",
        body: isJa
          ? "Bluetooth (BLE) で接続するか、PC 版 Google Chrome / Microsoft Edge をご利用ください。"
          : "Connect via Bluetooth (BLE), or use Google Chrome / Microsoft Edge on PC.",
      };
    }

    if (browserSupport.hasSerial && !browserSupport.hasBluetooth) {
      return {
        severity: "info",
        title: isJa
          ? "このブラウザでは Bluetooth (BLE) が利用できません"
          : "Bluetooth (BLE) is unavailable in this browser",
        body: isJa
          ? "USB (Serial) で接続するか、Chrome の Bluetooth 設定（chrome://settings/content/bluetoothDevices）をご確認ください。"
          : "Connect via USB (Serial), or check Chrome Bluetooth settings (chrome://settings/content/bluetoothDevices).",
      };
    }

    if (isBrave) {
      return {
        severity: "warn",
        title: isJa
          ? "Brave ブラウザでは BLE 接続が不安定になる場合があります"
          : "BLE connection may be unstable in Brave",
        body: isJa
          ? "BLE 接続がうまくいかない場合は USB 接続、または Google Chrome / Microsoft Edge のご利用をおすすめします。"
          : "If Bluetooth connection fails, we recommend using USB or switching to Google Chrome / Microsoft Edge.",
      };
    }

    return null;
  }, [browserSupport, isBrave, isJa]);

  const busy = isLoading || isDisconnecting;

  return (
    <div className="connect-layout">
      <section className="connect-card card">
        <h2>{isJa ? "キーボードへ接続" : "Connect Your Keyboard"}</h2>
        <p className="muted connect-lead">
          {isJa
            ? "USB または Bluetooth（BLE）で接続し、トラックパッドの感度・回転・慣性・ジェスチャーをリアルタイムに調整できます。"
            : "Connect via USB or Bluetooth (BLE) to tune trackpad sensitivity, rotation, inertia, and gestures in real time."}
        </p>

        {browserNotice && (
          <div
            className={`compat-banner compat-banner-${browserNotice.severity}`}
            role="status"
            data-testid="browser-compat-banner"
          >
            <div className="compat-banner-title">{browserNotice.title}</div>
            <p className="compat-banner-body">{browserNotice.body}</p>
          </div>
        )}

        {formattedError && (
          <div className="alert alert-error connect-error" data-testid="connect-error">
            <div className="connect-error-main">{formattedError.message}</div>
            <div className="alert-hint">{formattedError.hint}</div>
            {formattedError.technicalDetail && (
              <div className="alert-detail">{formattedError.technicalDetail}</div>
            )}
            {formattedError.showBleReloadButton && (
              <div className="connect-error-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  data-testid="btn-ble-reload"
                  onClick={() => window.location.reload()}
                >
                  {isJa ? "ページを再読込して BLE をリセット" : "Reload Page to Reset BLE"}
                </button>
              </div>
            )}
          </div>
        )}

        <div className="connect-buttons">
          <button
            type="button"
            className="btn btn-primary btn-lg"
            data-testid="btn-connect-serial"
            disabled={busy || !canUseSerial}
            title={
              !canUseSerial
                ? isJa
                  ? "このブラウザは Web Serial（USB 接続）に非対応です"
                  : "Web Serial (USB) is not supported in this browser"
                : undefined
            }
            onClick={() => onConnect("serial")}
          >
            {isDisconnecting
              ? isJa
                ? "切断中..."
                : "Disconnecting..."
              : isLoading && connectingMethod === "serial"
                ? isJa
                  ? "USB 接続中..."
                  : "Connecting via USB..."
                : isJa
                  ? "USB (Serial) で接続"
                  : "Connect via USB"}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-lg"
            data-testid="btn-connect-gatt"
            disabled={busy || !canUseBluetooth}
            title={
              !canUseBluetooth
                ? isJa
                  ? "このブラウザは Web Bluetooth（BLE 接続）に非対応です"
                  : "Web Bluetooth (BLE) is not supported in this browser"
                : undefined
            }
            onClick={() => onConnect("gatt")}
          >
            {isLoading && connectingMethod === "gatt"
              ? isJa
                ? "BLE 接続中..."
                : "Connecting via BLE..."
              : isJa
                ? "Bluetooth (BLE) で接続"
                : "Connect via Bluetooth"}
          </button>
        </div>

        <div className="connect-sub-action">
          {isLoading ? (
            <button
              type="button"
              className="btn-link"
              data-testid="btn-cancel-connect"
              onClick={onCancelConnect}
            >
              {isJa ? "接続をキャンセル" : "Cancel connection"}
            </button>
          ) : (
            <button
              type="button"
              className="btn-link"
              data-testid="btn-demo-mode"
              disabled={busy}
              onClick={onEnterDemo}
            >
              {isJa
                ? "実機なしで UI を試す（デモモード）"
                : "Preview without a keyboard (Demo Mode)"}
            </button>
          )}
        </div>
      </section>

      <section className="connect-aux" aria-label={isJa ? "接続ガイドと補足" : "Connection Guide"}>
        <div className="connect-notes">
          <div className="connect-notes-heading">
            {isJa ? "接続のポイント" : "Quick Guide"}
          </div>
          <ul className="connect-notes-list">
            <li>
              {isJa ? (
                <>
                  <strong>USB（推奨）:</strong> <strong>Central（親機）側</strong> を接続し、設定変更前に <code>Studio Unlock</code> を 1 回押して離します（DYA Studio と併用する場合も USB が確実）。
                </>
              ) : (
                <>
                  <strong>USB (Recommended):</strong> Connect the <strong>Central</strong> side, then press &amp; release <code>Studio Unlock</code> once before editing (also best when switching with DYA Studio).
                </>
              )}
            </li>
            <li>
              {isJa ? (
                <>
                  <strong>BLE:</strong> 事前に OS でペアリングし、Central 側の <strong>USB ケーブルを抜いた状態</strong> で、接続ボタンを押す前に <code>Studio Unlock</code> を 1 回押して離します（長押し不要）。
                </>
              ) : (
                <>
                  <strong>BLE:</strong> Pair in OS settings beforehand, <strong>unplug any USB cable</strong> from the Central side, and press &amp; release <code>Studio Unlock</code> once before clicking Connect.
                </>
              )}
            </li>
            <li>
              {isJa ? (
                <>
                  <strong>同時接続不可・対応環境:</strong> DYA Studio・ZMK Studio 等の他タブ／ツールは閉じてから接続してください。PC は <strong>Chrome / Edge</strong> 推奨（iOS は Bluefy）。
                </>
              ) : (
                <>
                  <strong>Port conflict &amp; browsers:</strong> Close DYA Studio / ZMK Studio tabs before connecting. <strong>Chrome / Edge</strong> recommended on PC (Bluefy on iOS).
                </>
              )}
            </li>
          </ul>
          <p className="gen2-note" data-testid="gen2-note">
            {isJa ? (
              <>
                ※ <strong>Studio Unlock とは？:</strong> 設定変更や BLE 接続を許可するロック解除キー（<code>&amp;studio_unlock</code>）です。LaLaPadGen2 既定では{" "}
                <kbd>MO 1</kbd> + <kbd>MO 2</kbd> + <kbd>N</kbd>（Layer 3）に配置されています（Central は既定で右手側／左手親機ファームは左手側）。
              </>
            ) : (
              <>
                * <strong>What is Studio Unlock?:</strong> A key (<code>&amp;studio_unlock</code>) that unlocks the keyboard for editing and BLE discovery. On LaLaPadGen2&apos;s default keymap, it is{" "}
                <kbd>MO 1</kbd> + <kbd>MO 2</kbd> + <kbd>N</kbd> (Layer 3) (Central is the Right half by default, or Left half on Left-Central firmware).
              </>
            )}
          </p>
        </div>

        <details
          className="connect-troubleshoot"
          data-testid="connect-troubleshoot"
          open={troubleshootOpen}
          onToggle={(e) => setTroubleshootOpen(e.currentTarget.open)}
        >
          <summary>
            {isJa
              ? "接続できないとき・困ったときは（よくある原因と対処）"
              : "Troubleshooting (Common Connection Issues & Fixes)"}
          </summary>
          <dl className="troubleshoot-list">
            <div>
              <dt>
                {isJa
                  ? "BLE スキャン一覧にキーボードが表示されない"
                  : "Keyboard does not appear in the BLE device list"}
              </dt>
              <dd>
                {isJa ? (
                  <>
                    ロック中は省電力のため BLE 広告が停止しています。キーボードの <code>Studio Unlock</code>（LaLaPadGen2 既定: <kbd>MO 1</kbd> + <kbd>MO 2</kbd> + <kbd>N</kbd>）を <strong>1 回押して離してから</strong> 再スキャンしてください。改善しない場合は DYA Studio 等の他タブを閉じるか、Central 側を再起動してください。
                  </>
                ) : (
                  <>
                    BLE advertising pauses while locked. Press and release <code>Studio Unlock</code> (LaLaPadGen2 default: <kbd>MO 1</kbd> + <kbd>MO 2</kbd> + <kbd>N</kbd>) once, then scan again. If it still does not appear, close other Studio tabs or reset the Central half.
                  </>
                )}
              </dd>
            </div>

            <div>
              <dt>
                {isJa
                  ? "BLE ボタンを押してもデバイス選択ポップアップが出ない"
                  : "No Bluetooth device picker popup appears"}
              </dt>
              <dd>
                {isJa ? (
                  <>
                    Chrome のアドレスバーに <code>chrome://settings/content/bluetoothDevices</code> を入力して開き、「サイトから Bluetooth デバイスへの接続リクエストを許可する」を ON にして Chrome を再起動してください。
                  </>
                ) : (
                  <>
                    Open <code>chrome://settings/content/bluetoothDevices</code> in Chrome, enable &ldquo;Sites can ask to connect to Bluetooth devices&rdquo;, and restart Chrome.
                  </>
                )}
              </dd>
            </div>

            <div>
              <dt>
                {isJa
                  ? "BLE 接続が「接続中」のまま固まる／タイムアウトする"
                  : "BLE connection hangs or times out"}
              </dt>
              <dd>
                {isJa ? (
                  <>
                    Central 側の <strong>USB ケーブルを抜いた状態</strong> で、DYA Studio 等の他タブをすべて閉じ、<strong>ページを再読込（F5）</strong> してから <code>Studio Unlock</code> → 再接続をお試しください。
                  </>
                ) : (
                  <>
                    Unplug the USB cable from the Central side, close all other tabs (such as DYA Studio), <strong>reload this page (F5)</strong>, press <code>Studio Unlock</code>, and reconnect.
                  </>
                )}
              </dd>
            </div>

            <div>
              <dt>
                {isJa
                  ? "USB で接続できない／ポートが開けない"
                  : "Cannot connect via USB / failed to open port"}
              </dt>
              <dd>
                {isJa ? (
                  <>
                    <strong>Central（親機）側</strong> を接続しているか確認してください（Peripheral 側では接続できません）。また、DYA Studio・ZMK Studio・シリアルモニタ等がポートを使用していないか確認してください。
                  </>
                ) : (
                  <>
                    Verify that the <strong>Central</strong> half is connected (Peripheral cannot connect directly), and ensure DYA Studio, ZMK Studio, or a serial monitor is not holding the port.
                  </>
                )}
              </dd>
            </div>

            <div>
              <dt>
                {isJa
                  ? "接続後にスプリットの子機（Peripheral）が表示されない"
                  : "Split Peripheral half does not appear after connecting"}
              </dt>
              <dd>
                {isJa ? (
                  <>
                    接続時に Peripheral 側が電源 OFF またはスリープ中だと Central のみ表示されます。Peripheral 側を起動・操作して起こした状態で、画面上部の <strong>「再読込」</strong> を押してください。
                  </>
                ) : (
                  <>
                    If the Peripheral half was powered off or asleep during connection, only Central appears. Wake the Peripheral half and click <strong>Reload</strong> in the top toolbar.
                  </>
                )}
              </dd>
            </div>
          </dl>
        </details>

        <div className="connect-doc-links" data-testid="connect-doc-links">
          <span className="connect-doc-label">
            {isJa ? "ドキュメント:" : "Docs:"}
          </span>
          <a
            href={HOWTO_USE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="doc-link"
          >
            {isJa ? "LaLaPadGen2 使い方・接続ガイド ↗" : "LaLaPadGen2 How-to-Use Guide ↗"}
          </a>
          <span className="doc-link-sep" aria-hidden="true">·</span>
          <a
            href={DRIVER_README_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="doc-link"
          >
            {isJa ? "IQS9151 ドライバ README ↗" : "IQS9151 Driver README ↗"}
          </a>
        </div>
      </section>
    </div>
  );
}
