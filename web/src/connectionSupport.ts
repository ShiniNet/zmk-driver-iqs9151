import type { Lang } from "./settingsSchema";
import {
  resolveLocalWsBridgeUrl,
  TransportTimeoutError,
  type TransportKind,
} from "./studioTransport";

export interface BrowserSupportInfo {
  hasBridgeOrTest: boolean;
  hasSerial: boolean;
  hasBluetooth: boolean;
  isAndroid: boolean;
  isIOS: boolean;
  isBluefy: boolean;
}

export function detectBrowserSupport(): BrowserSupportInfo {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      hasBridgeOrTest: false,
      hasSerial: true,
      hasBluetooth: true,
      isAndroid: false,
      isIOS: false,
      isBluefy: false,
    };
  }

  const hasBridgeOrTest = Boolean(
    resolveLocalWsBridgeUrl() || window.__TRACKPAD_STUDIO_TEST_TRANSPORT__,
  );
  const nav = navigator as Navigator & { serial?: unknown; bluetooth?: unknown };
  const hasSerial = Boolean(nav.serial);
  const hasBluetooth = Boolean(nav.bluetooth);
  const ua = navigator.userAgent || "";
  const isAndroid = /Android/i.test(ua);
  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isBluefy = /Bluefy/i.test(ua);

  return {
    hasBridgeOrTest,
    hasSerial,
    hasBluetooth,
    isAndroid,
    isIOS,
    isBluefy,
  };
}

export async function detectIsBrave(): Promise<boolean> {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & {
    brave?: { isBrave?: () => Promise<boolean> };
  };
  if (typeof nav.brave?.isBrave !== "function") return false;
  try {
    return Boolean(await nav.brave.isBrave());
  } catch {
    return false;
  }
}

export type ConnectionErrorCode =
  | "handshake_timeout"
  | "serial_not_supported"
  | "ble_not_supported"
  | "serial_open_timeout"
  | "serial_network_error"
  | "gatt_timeout"
  | "gatt_service_not_found"
  | "gatt_network_error"
  | "ws_bridge_error"
  | "unknown";

export interface ConnectionErrorInfo {
  code: ConnectionErrorCode;
  method: TransportKind;
  rawMessage: string;
  step?: string;
}

export function classifyConnectionError(
  err: unknown,
  method: TransportKind,
  handshakeTimedOut: boolean,
): ConnectionErrorInfo {
  const rawMessage = err instanceof Error ? err.message : String(err);

  if (handshakeTimedOut) {
    return {
      code: "handshake_timeout",
      method,
      rawMessage,
    };
  }

  if (err instanceof TransportTimeoutError) {
    if (err.step === "ws.open") {
      return {
        code: "ws_bridge_error",
        method,
        rawMessage,
        step: err.step,
      };
    }
    if (err.transportKind === "serial") {
      return {
        code: "serial_open_timeout",
        method,
        rawMessage,
        step: err.step,
      };
    }
    return {
      code: "gatt_timeout",
      method,
      rawMessage,
      step: err.step,
    };
  }

  if (/Web Serial API is not supported/i.test(rawMessage)) {
    return {
      code: "serial_not_supported",
      method,
      rawMessage,
    };
  }

  if (/Web Bluetooth API is not supported/i.test(rawMessage)) {
    return {
      code: "ble_not_supported",
      method,
      rawMessage,
    };
  }

  if (/Local WebSocket bridge/i.test(rawMessage)) {
    return {
      code: "ws_bridge_error",
      method,
      rawMessage,
    };
  }

  if (
    method === "serial" &&
    (/Failed to open the serial port/i.test(rawMessage) ||
      (err instanceof DOMException && err.name === "NetworkError"))
  ) {
    return {
      code: "serial_network_error",
      method,
      rawMessage,
    };
  }

  if (method === "gatt") {
    const domName = err instanceof DOMException ? err.name : "";
    if (
      domName === "NotSupportedError" ||
      /No Services matching UUID|service.*not found|characteristic.*not found/i.test(rawMessage)
    ) {
      return {
        code: "gatt_service_not_found",
        method,
        rawMessage,
      };
    }
    if (
      domName === "NetworkError" ||
      /GATT Server is disconnected|Connection failed|GATT operation failed/i.test(rawMessage)
    ) {
      return {
        code: "gatt_network_error",
        method,
        rawMessage,
      };
    }
  }

  return {
    code: "unknown",
    method,
    rawMessage,
  };
}

export interface FormattedConnectionError {
  message: string;
  hint: string;
  showBleReloadButton: boolean;
  technicalDetail?: string;
}

export function formatConnectionError(
  info: ConnectionErrorInfo,
  lang: Lang,
): FormattedConnectionError {
  const isJa = lang === "ja";
  const isBle = info.method === "gatt";

  const defaultHint = isBle
    ? isJa
      ? "※ DYA Studio 等の他タブを閉じ、Central 側の USB ケーブルを抜いた状態で、接続前に Studio Unlock（&studio_unlock / LaLaPadGen2 既定: MO 1 + MO 2 + N）を 1 回押して離してから再試行してください。"
      : "* Close other tabs (e.g. DYA Studio), unplug any USB cable from the Central side, and press & release Studio Unlock (&studio_unlock; LaLaPadGen2 default: MO 1 + MO 2 + N) before retrying."
    : isJa
      ? "※ DYA Studio などの他タブ・アプリが接続中の場合、ポート競合により接続できません。先に切断またはタブを閉じ、Central（親機）側に USB 接続されているか確認してから再試行してください。"
      : "* If DYA Studio or another tab/app is connected, a port conflict will prevent connection. Disconnect or close it first, and make sure the Central half is connected via USB.";

  switch (info.code) {
    case "handshake_timeout":
      return {
        message: isBle
          ? isJa
            ? "BLE 接続がタイムアウトしました（キーボードからの応答がありません）。"
            : "Bluetooth connection timed out (no response from keyboard)."
          : isJa
            ? "USB 接続がタイムアウトしました（キーボードからの応答がありません）。"
            : "USB connection timed out (no response from keyboard).",
        hint: defaultHint,
        showBleReloadButton: isBle,
      };

    case "serial_not_supported":
      return {
        message: isJa
          ? "このブラウザは Web Serial API（USB 接続）に対応していません。"
          : "This browser does not support Web Serial (USB connection).",
        hint: isJa
          ? "※ PC 版 Google Chrome / Microsoft Edge をご利用ください（Android 版 Chrome は USB 非対応のため Bluetooth 接続をご利用ください）。"
          : "* Use Google Chrome or Microsoft Edge on PC (Android Chrome does not support USB; use Bluetooth instead).",
        showBleReloadButton: false,
      };

    case "ble_not_supported":
      return {
        message: isJa
          ? "このブラウザは Web Bluetooth API（BLE 接続）に対応していません。"
          : "This browser does not support Web Bluetooth (BLE connection).",
        hint: isJa
          ? "※ Google Chrome / Microsoft Edge（iOS では Bluefy アプリ）をご利用いただくか、PC から USB 接続をお試しください。"
          : "* Use Google Chrome or Microsoft Edge (or the Bluefy app on iOS), or connect via USB on PC.",
        showBleReloadButton: false,
      };

    case "serial_open_timeout":
      return {
        message: isJa
          ? "USB シリアルポートのオープンがタイムアウトしました。"
          : "Timed out opening the USB serial port.",
        hint: defaultHint,
        showBleReloadButton: false,
      };

    case "serial_network_error":
      return {
        message: isJa
          ? "USB シリアルポートを開けませんでした（ポート競合または権限エラー）。"
          : "Failed to open the USB serial port (port in use or permission error).",
        hint: defaultHint,
        showBleReloadButton: false,
      };

    case "gatt_timeout": {
      let message: string;
      if (info.step === "gatt.connect") {
        message = isJa
          ? "Bluetooth（GATT）サーバーへの接続がタイムアウトしました。"
          : "Timed out connecting to the Bluetooth GATT server.";
      } else if (info.step === "getPrimaryService") {
        message = isJa
          ? "ZMK Studio BLE サービスの検出がタイムアウトしました。"
          : "Timed out discovering the ZMK Studio BLE service.";
      } else if (info.step === "startNotifications") {
        message = isJa
          ? "BLE 通知の開始がタイムアウトしました。"
          : "Timed out starting BLE notifications.";
      } else {
        message = isJa
          ? "Bluetooth 接続処理がタイムアウトしました。"
          : "Bluetooth connection timed out.";
      }
      return {
        message,
        hint: isJa
          ? "※ ページを再読込して BLE をリセットし、USB ケーブルを抜いた状態で Studio Unlock（&studio_unlock）を押してから再接続してください。DYA Studio 等の他タブも閉じてください。"
          : "* Reload the page to reset BLE, make sure any USB cable is unplugged, press Studio Unlock (&studio_unlock), and reconnect. Close other tabs such as DYA Studio.",
        showBleReloadButton: true,
        technicalDetail: info.step ? `step: ${info.step}` : undefined,
      };
    }

    case "gatt_service_not_found":
      return {
        message: isJa
          ? "ZMK Studio BLE サービスが見つかりませんでした。"
          : "ZMK Studio BLE service was not found on the selected device.",
        hint: isJa
          ? "※ 接続ボタンを押す前に Studio Unlock（&studio_unlock）を 1 回押して離したか、対象キーボードのファームウェアが DYA / ZMK Studio に対応しているか確認してください。"
          : "* Ensure you pressed and released Studio Unlock (&studio_unlock) before connecting, and that your keyboard firmware supports DYA / ZMK Studio.",
        showBleReloadButton: true,
        technicalDetail: info.rawMessage,
      };

    case "gatt_network_error":
      return {
        message: isJa
          ? "Bluetooth 接続に失敗しました（GATT 切断または応答エラー）。"
          : "Bluetooth connection failed (GATT disconnected or communication error).",
        hint: defaultHint,
        showBleReloadButton: true,
        technicalDetail: info.rawMessage,
      };

    case "ws_bridge_error":
      return {
        message: info.rawMessage,
        hint: defaultHint,
        showBleReloadButton: false,
      };

    case "unknown":
    default:
      return {
        message: info.rawMessage,
        hint: defaultHint,
        showBleReloadButton: isBle,
      };
  }
}
