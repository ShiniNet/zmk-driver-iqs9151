import { MetaError } from "@zmkfirmware/zmk-studio-ts-client";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import { ErrorConditions } from "@zmkfirmware/zmk-studio-ts-client/meta";
import type { Lang } from "../settingsSchema";
import type { StudioLockState } from "./types";

export class SettingWriteRejectedError extends Error {
  readonly isLockError: boolean;
  constructor(message: string, isLockError = false) {
    super(message);
    this.name = "SettingWriteRejectedError";
    this.isLockError = isLockError;
  }
}

export function toStudioLockState(state: LockState | undefined): StudioLockState {
  if (state === LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED) return "locked";
  if (state === LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED) return "unlocked";
  return "unknown";
}

export function isStreamCorruptedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Expected SoF|Unexpected SoF|ReadableStream|locked to a reader|GATT|No response/i.test(
    msg,
  );
}

export function isLockRelatedError(err: unknown): boolean {
  if (err instanceof SettingWriteRejectedError) return err.isLockError;
  if (err instanceof MetaError && err.condition === ErrorConditions.UNLOCK_REQUIRED) {
    return true;
  }
  if (isStreamCorruptedError(err)) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /unlock|locked|permission|denied|unauthoriz|secure/i.test(msg);
}

export function formatLockedMessage(lang: Lang): string {
  return lang === "ja"
    ? "キーボードがロックされているため変更を反映できません。キーボードの Studio Unlock キー（&studio_unlock）を押してから再度お試しください。"
    : "Keyboard is locked so changes cannot be applied. Press your keyboard's Studio Unlock key (&studio_unlock) and try again.";
}

export function formatStreamErrorMessage(lang: Lang): string {
  return lang === "ja"
    ? "通信フレームが乱れたか接続が途切れました（BLE 通信混雑など）。一度「切断」してから再接続してください。"
    : "Communication stream was interrupted (e.g. BLE congestion). Please disconnect and reconnect.";
}

export function formatRpcError(err: unknown, lang: Lang): string {
  if (isStreamCorruptedError(err)) {
    return formatStreamErrorMessage(lang);
  }
  if (isLockRelatedError(err)) {
    return formatLockedMessage(lang);
  }
  return err instanceof Error ? err.message : String(err);
}
