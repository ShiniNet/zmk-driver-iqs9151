import { expect, test, type Page } from "@playwright/test";
import { VirtualIqs9151Keyboard } from "../mock/virtualKeyboardServer";

function settingRow(page: Page, key: string) {
  return page.locator(`[data-setting-key="${key}"]`);
}

function numberInput(page: Page, key: string) {
  return settingRow(page, key).locator('input[type="number"]');
}

function checkboxInput(page: Page, key: string) {
  return settingRow(page, key).locator('input[type="checkbox"]');
}

async function openWithBridge(
  page: Page,
  wsUrl: string,
  extraParams?: Record<string, string>,
): Promise<void> {
  const params = new URLSearchParams({ wsBridge: wsUrl, ...extraParams });
  await page.goto(`/?${params.toString()}`);
}

async function connectViaSerial(page: Page, wsUrl: string): Promise<void> {
  await openWithBridge(page, wsUrl);
  await page.getByTestId("btn-connect-serial").click();
  await expect(page.getByTestId("tab-pointer")).toBeVisible();
  await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled();
}

test.describe("IQS9151 Trackpad Studio - Virtual Keyboard Edge Cases", () => {
  test("1. Snapshot v2 (57 keys) load, split node switcher, tabs, language toggle & reconnect", async ({
    page,
  }) => {
    const kb = new VirtualIqs9151Keyboard({
      deviceName: "LaLaPadGen2-Right",
      sources: [0, 1],
      initialOverrides: {
        0: { ptr_cursor_speed: { ram: 135, flash: 135 } },
        1: { ptr_cursor_speed: { ram: 85, flash: 85 } },
      },
    });
    const url = await kb.start();
    try {
      await connectViaSerial(page, url);

      await expect(page.locator(".device-pill strong")).toHaveText("LaLaPadGen2-Right");
      await expect(page.getByTestId("source-btn-all")).toBeVisible();
      await expect(page.getByTestId("source-btn-0")).toBeVisible();
      await expect(page.getByTestId("source-btn-1")).toBeVisible();

      // Central value
      await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue("135");

      // Switch to Peripheral 1
      await page.getByTestId("source-btn-1").click();
      await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue("85");

      // Visit all tabs
      await page.getByTestId("tab-inertia").click();
      await expect(settingRow(page, "in_cursor_decay")).toBeVisible();
      await page.getByTestId("tab-gestures").click();
      await expect(settingRow(page, "3f_swipe_threshold")).toBeVisible();
      await page.getByTestId("tab-testpad").click();
      await expect(page.locator(".testpad-grid .scroll-arena")).toBeVisible();
      await expect(page.locator(".testpad-grid .click-zone")).toBeVisible();

      // Toggle language JA -> EN -> JA
      await page.locator(".header-controls button").click();
      await expect(page.getByTestId("btn-save")).toHaveText("Save to Flash");
      await page.locator(".header-controls button").click();
      await expect(page.getByTestId("btn-save")).toContainText("Flash へ保存");

      // Disconnect & reconnect cleanly
      await page.getByTestId("btn-disconnect").click();
      await expect(page.getByTestId("btn-connect-serial")).toBeVisible();
      await page.getByTestId("btn-connect-serial").click();
      await expect(page.getByTestId("tab-pointer")).toBeVisible();
      await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue("135");
    } finally {
      await kb.stop();
    }
  });

  test("2. RAM live edit -> Discard -> Save to Flash -> All Nodes sync diff -> Reset Defaults", async ({
    page,
  }) => {
    const kb = new VirtualIqs9151Keyboard({
      sources: [0, 1],
    });
    const url = await kb.start();
    try {
      await connectViaSerial(page, url);

      // Edit Central RAM value
      await numberInput(page, "ptr_cursor_speed").fill("140");
      await expect
        .poll(() => kb.getNodeSetting(0, "ptr_cursor_speed")?.ram)
        .toBe(140);
      expect(kb.getNodeSetting(0, "ptr_cursor_speed")?.flash).toBe(100);
      await expect(settingRow(page, "ptr_cursor_speed").locator(".badge-unsaved")).toBeVisible();
      await expect(page.getByTestId("btn-discard")).toBeEnabled();

      // Discard Central change
      await page.getByTestId("btn-discard").click();
      await expect
        .poll(() => kb.getNodeSetting(0, "ptr_cursor_speed")?.ram)
        .toBe(100);
      await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue("100");
      await expect(settingRow(page, "ptr_cursor_speed").locator(".badge-unsaved")).toHaveCount(0);

      // Edit Peripheral 1 and Save to Flash
      await page.getByTestId("source-btn-1").click();
      await numberInput(page, "ptr_scroll_speed").fill("160");
      await expect
        .poll(() => kb.getNodeSetting(1, "ptr_scroll_speed")?.ram)
        .toBe(160);
      await page.getByTestId("btn-save").click();
      await expect
        .poll(() => kb.getNodeSetting(1, "ptr_scroll_speed")?.flash)
        .toBe(160);
      await expect(settingRow(page, "ptr_scroll_speed").locator(".badge-unsaved")).toHaveCount(0);

      // Switch to All Nodes: ptr_scroll_speed differs between Central (100) and Peripheral 1 (160)
      await page.getByTestId("source-btn-all").click();
      await expect(settingRow(page, "ptr_scroll_speed").locator(".badge-diff")).toBeVisible();

      // Use +90° rotation preset on All Nodes -> both sides updated together
      await page.locator(".preset-pills button", { hasText: "+90°" }).click();
      await expect.poll(() => kb.getNodeSetting(0, "ptr_rotation_deg")?.ram).toBe(90);
      await expect.poll(() => kb.getNodeSetting(1, "ptr_rotation_deg")?.ram).toBe(90);
      await expect(settingRow(page, "ptr_rotation_deg").locator(".badge-diff")).toHaveCount(0);

      // Reset Defaults on All Nodes (accept window.confirm)
      page.once("dialog", (dialog) => dialog.accept());
      await page.getByTestId("btn-reset").click();
      await expect.poll(() => kb.getNodeSetting(0, "ptr_rotation_deg")?.ram).toBe(0);
      await expect.poll(() => kb.getNodeSetting(1, "ptr_rotation_deg")?.ram).toBe(0);
      await expect.poll(() => kb.getNodeSetting(1, "ptr_scroll_speed")?.flash).toBe(100);
      await expect(settingRow(page, "ptr_scroll_speed").locator(".badge-diff")).toHaveCount(0);
    } finally {
      await kb.stop();
    }
  });

  test("3. Studio Lock guard -> live unlock notification -> re-lock with unsaved RAM notice", async ({
    page,
  }) => {
    const kb = new VirtualIqs9151Keyboard({
      sources: [0, 1],
      initialLockState: "locked",
      initialOverrides: {
        0: { ptr_cursor_speed: { ram: 120, flash: 120 } },
      },
    });
    const url = await kb.start();
    try {
      await openWithBridge(page, url);
      await page.getByTestId("btn-connect-serial").click();

      // Locked banner visible, values readable, inputs & mutation buttons disabled
      await expect(page.getByTestId("lock-banner")).toBeVisible();
      await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue("120");
      await expect(numberInput(page, "ptr_cursor_speed")).toBeDisabled();
      await expect(page.getByTestId("btn-save")).toBeDisabled();
      await expect(page.getByTestId("btn-reset")).toBeDisabled();
      await expect(page.getByTestId("btn-import")).toBeDisabled();

      // Clear RPC log before unlocking to verify no redundant full reload runs when already loaded
      kb.clearRpcLog();
      kb.setLockState("unlocked", true);

      await expect(page.getByTestId("lock-banner")).toHaveCount(0);
      await expect(page.getByTestId("workspace-status")).toContainText("ロックが解除されました");
      await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled();
      await expect(page.getByTestId("btn-save")).toBeEnabled();

      // Guard check: already loaded settings must not trigger redundant snapshot reload on unlock
      await page.waitForTimeout(200);
      const snapshotCallsAfterUnlock = kb
        .getRpcLog()
        .filter((e) => e.kind === "iqsSnapshot" || e.kind === "listSettings");
      expect(snapshotCallsAfterUnlock).toHaveLength(0);

      // Edit a value (unsaved in RAM), then re-lock from keyboard side
      await numberInput(page, "ptr_cursor_speed").fill("155");
      await expect.poll(() => kb.getNodeSetting(0, "ptr_cursor_speed")?.ram).toBe(155);

      kb.setLockState("locked", true);
      await expect(page.getByTestId("lock-banner")).toBeVisible();
      await expect(page.locator(".lock-banner-sub")).toBeVisible();
      await expect(numberInput(page, "ptr_cursor_speed")).toBeDisabled();
    } finally {
      await kb.stop();
    }
  });

  test("4. Legacy v1 snapshot (52 keys, no accel) shows legacy note and still edits cleanly", async ({
    page,
  }) => {
    const kb = new VirtualIqs9151Keyboard({
      sources: [0, 1],
      snapshotMode: "v1_legacy",
    });
    const url = await kb.start();
    try {
      await connectViaSerial(page, url);

      await expect(page.getByTestId("legacy-note-accel")).toBeVisible();
      await expect(page.getByTestId("legacy-note-touch-guard")).toBeVisible();
      await expect(checkboxInput(page, "ptr_cursor_accel_enable")).toBeDisabled();
      await expect(numberInput(page, "1f_touch_strength_min")).toBeDisabled();
      await expect(numberInput(page, "1f_liftoff_drop_pct")).toBeDisabled();
      await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled();

      await numberInput(page, "ptr_cursor_speed").fill("125");
      await expect.poll(() => kb.getNodeSetting(0, "ptr_cursor_speed")?.ram).toBe(125);
    } finally {
      await kb.stop();
    }
  });

  test("4b. Legacy v2 snapshot (57 keys, no touch guard) keeps accel enabled and disables touch guard", async ({
    page,
  }) => {
    const kb = new VirtualIqs9151Keyboard({
      sources: [0, 1],
      snapshotMode: "v2_legacy",
    });
    const url = await kb.start();
    try {
      await connectViaSerial(page, url);

      await expect(page.getByTestId("legacy-note-accel")).toHaveCount(0);
      await expect(page.getByTestId("legacy-note-touch-guard")).toBeVisible();
      await expect(checkboxInput(page, "ptr_cursor_accel_enable")).toBeEnabled();
      await expect(numberInput(page, "1f_touch_strength_min")).toBeDisabled();
      await expect(numberInput(page, "1f_liftoff_drop_pct")).toBeDisabled();
    } finally {
      await kb.stop();
    }
  });

  test("4c. Current snapshot (59 keys) edits and saves 1F hover rejection & lift-off guard", async ({
    page,
  }) => {
    const kb = new VirtualIqs9151Keyboard({
      sources: [0, 1],
      snapshotMode: "v3",
      initialOverrides: {
        0: {
          "1f_touch_strength_min": { ram: 600, flash: 600, defaultValue: 600 },
          "1f_liftoff_drop_pct": { ram: 12, flash: 12, defaultValue: 12 },
        },
        1: {
          "1f_touch_strength_min": { ram: 600, flash: 600, defaultValue: 600 },
          "1f_liftoff_drop_pct": { ram: 12, flash: 12, defaultValue: 12 },
        },
      },
    });
    const url = await kb.start();
    try {
      await connectViaSerial(page, url);

      await expect(page.getByTestId("legacy-note-touch-guard")).toHaveCount(0);
      await expect(numberInput(page, "1f_touch_strength_min")).toHaveValue("600");
      await expect(numberInput(page, "1f_liftoff_drop_pct")).toHaveValue("12");

      await numberInput(page, "1f_touch_strength_min").fill("750");
      await numberInput(page, "1f_liftoff_drop_pct").fill("15");
      await expect.poll(() => kb.getNodeSetting(0, "1f_touch_strength_min")?.ram).toBe(750);
      await expect.poll(() => kb.getNodeSetting(0, "1f_liftoff_drop_pct")?.ram).toBe(15);

      await page.getByTestId("btn-save").click();
      await expect.poll(() => kb.getNodeSetting(0, "1f_touch_strength_min")?.flash).toBe(750);
      await expect.poll(() => kb.getNodeSetting(0, "1f_liftoff_drop_pct")?.flash).toBe(15);
    } finally {
      await kb.stop();
    }
  });

  test("5. Legacy firmware without GET_SNAPSHOT falls back to chunked custom_settings loading", async ({
    page,
  }) => {
    const kb = new VirtualIqs9151Keyboard({
      sources: [0, 1],
      snapshotMode: "unsupported",
      peripheralDelayMs: 5,
      initialOverrides: {
        0: { ptr_cursor_speed: { ram: 115, flash: 115 } },
        1: { ptr_cursor_speed: { ram: 95, flash: 95 } },
      },
    });
    const url = await kb.start();
    try {
      await connectViaSerial(page, url);

      // Wait for both sides to finish chunked fallback loading
      await expect(page.getByTestId("source-btn-1")).toBeVisible({ timeout: 15_000 });
      await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue("115");

      await page.getByTestId("source-btn-1").click();
      await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue("95");

      // Verify fallback actually invoked listSettings after iqsSnapshot failed
      expect(kb.getRpcLog().some((e) => e.kind === "iqsSnapshot")).toBe(true);
      expect(kb.getRpcLog().some((e) => e.kind === "listSettings")).toBe(true);
    } finally {
      await kb.stop();
    }
  });

  test("6. Dependency chain (dependsOn) and advanced details toggle for Cursor Acceleration", async ({
    page,
  }) => {
    const kb = new VirtualIqs9151Keyboard({ sources: [0] });
    const url = await kb.start();
    try {
      await connectViaSerial(page, url);

      // Initially OFF -> dependent sliders disabled
      await expect(checkboxInput(page, "ptr_cursor_accel_enable")).not.toBeChecked();
      await expect(numberInput(page, "ptr_cursor_accel_min_pct")).toBeDisabled();
      await expect(numberInput(page, "ptr_cursor_accel_max_pct")).toBeDisabled();

      // Turn ON -> children become enabled
      await settingRow(page, "ptr_cursor_accel_enable").locator(".toggle-switch").click();
      await expect.poll(() => kb.getNodeSetting(0, "ptr_cursor_accel_enable")?.ram).toBe(true);
      await expect(numberInput(page, "ptr_cursor_accel_min_pct")).toBeEnabled();
      await expect(numberInput(page, "ptr_cursor_accel_max_pct")).toBeEnabled();

      // Open advanced speed thresholds details and edit min_speed
      await page.locator(".advanced-details summary").first().click();
      await expect(numberInput(page, "ptr_cursor_accel_min_speed")).toBeEnabled();
      await numberInput(page, "ptr_cursor_accel_min_speed").fill("35");
      await expect.poll(() => kb.getNodeSetting(0, "ptr_cursor_accel_min_speed")?.ram).toBe(35);
    } finally {
      await kb.stop();
    }
  });

  test("7. JSON Export & diff-only Import + malformed JSON error handling", async ({ page }) => {
    const kb = new VirtualIqs9151Keyboard({
      sources: [0, 1],
      initialOverrides: {
        0: { ptr_cursor_speed: { ram: 145, flash: 145 } },
        1: { ptr_rotation_deg: { ram: -15, flash: -15 } },
      },
    });
    const url = await kb.start();
    try {
      await connectViaSerial(page, url);

      // Export JSON via download event
      const downloadPromise = page.waitForEvent("download");
      await page.getByTestId("btn-export").click();
      const download = await downloadPromise;
      const exportPath = await download.path();
      expect(exportPath).toBeTruthy();

      // Mutate values away from exported snapshot
      await numberInput(page, "ptr_cursor_speed").fill("100");
      await expect.poll(() => kb.getNodeSetting(0, "ptr_cursor_speed")?.ram).toBe(100);
      await page.getByTestId("source-btn-1").click();
      await numberInput(page, "ptr_rotation_deg").fill("0");
      await expect.poll(() => kb.getNodeSetting(1, "ptr_rotation_deg")?.ram).toBe(0);

      // Import exported JSON -> only the 2 changed keys should be written
      kb.clearRpcLog();
      await page.getByTestId("input-import-file").setInputFiles(exportPath!);

      await expect.poll(() => kb.getNodeSetting(0, "ptr_cursor_speed")?.ram).toBe(145);
      await expect.poll(() => kb.getNodeSetting(1, "ptr_rotation_deg")?.ram).toBe(-15);

      const writes = kb.getRpcLog().filter((e) => e.kind === "writeSetting");
      expect(writes).toHaveLength(2);
      expect(writes.map((w) => `${w.source}:${w.key}`).sort()).toEqual([
        "0:ptr_cursor_speed",
        "1:ptr_rotation_deg",
      ]);

      // Malformed JSON triggers alert without crashing workspace
      let alertMessage = "";
      page.once("dialog", async (dialog) => {
        alertMessage = dialog.message();
        await dialog.accept();
      });
      await page.getByTestId("input-import-file").setInputFiles({
        name: "broken.json",
        mimeType: "application/json",
        buffer: Buffer.from("{ not valid json", "utf-8"),
      });
      await expect.poll(() => alertMessage.length).toBeGreaterThan(0);
      await expect(page.getByTestId("tab-pointer")).toBeVisible();
    } finally {
      await kb.stop();
    }
  });

  test("8. Missing subsystem card, handshake cancel, offline peripheral & GATT disconnect reload", async ({
    page,
  }) => {
    // 8a. Missing shininet__iqs9151 subsystem
    const kbNoSub = new VirtualIqs9151Keyboard({ includeIqsSubsystem: false });
    const urlNoSub = await kbNoSub.start();
    try {
      await openWithBridge(page, urlNoSub);
      await page.getByTestId("btn-connect-serial").click();
      await expect(page.locator(".error-card")).toBeVisible();
      await expect(page.locator(".error-card")).toContainText("サブシステムが見つかりません");
    } finally {
      await kbNoSub.stop();
    }

    // 8b. Handshake hang + Cancel button recovers cleanly
    const kbHang = new VirtualIqs9151Keyboard({ handshakeHang: true });
    const urlHang = await kbHang.start();
    try {
      await openWithBridge(page, urlHang);
      await page.getByTestId("btn-connect-serial").click();
      await expect(page.getByTestId("btn-cancel-connect")).toBeVisible();
      await page.getByTestId("btn-cancel-connect").click();
      await expect(page.getByTestId("btn-connect-serial")).toBeEnabled();
      await expect(page.getByTestId("btn-cancel-connect")).toHaveCount(0);
    } finally {
      await kbHang.stop();
    }

    // 8c. Peripheral 1 offline -> Central-only mode works without switcher
    const kbOfflinePeriph = new VirtualIqs9151Keyboard({ sources: [0, 1] });
    kbOfflinePeriph.setPeripheralOnline(1, false);
    const urlOffline = await kbOfflinePeriph.start();
    try {
      await connectViaSerial(page, urlOffline);
      await expect(page.getByTestId("source-btn-all")).toHaveCount(0);
      await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled();
    } finally {
      await kbOfflinePeriph.stop();
    }

    // 8d. GATT disconnect triggers automatic page reload (WinRT GATT hang mitigation)
    const kbGatt = new VirtualIqs9151Keyboard({ sources: [0] });
    const urlGatt = await kbGatt.start();
    try {
      await openWithBridge(page, urlGatt);
      await page.getByTestId("btn-connect-gatt").click();
      await expect(page.getByTestId("tab-pointer")).toBeVisible();
      await page.evaluate(() => {
        (window as unknown as { __beforeReloadMarker?: boolean }).__beforeReloadMarker = true;
      });
      await Promise.all([
        page.waitForEvent("load"),
        page.getByTestId("btn-disconnect").click(),
      ]);
      const markerAfterReload = await page.evaluate(
        () => (window as unknown as { __beforeReloadMarker?: boolean }).__beforeReloadMarker,
      );
      expect(markerAfterReload).toBeUndefined();
      await expect(page.getByTestId("btn-connect-gatt")).toBeVisible();
    } finally {
      await kbGatt.stop();
    }
  });

  test("9. Burst 8-key Peripheral edits + immediate Save flushes debounced & ACK-paced queue cleanly", async ({
    page,
  }) => {
    const kb = new VirtualIqs9151Keyboard({
      sources: [0, 1],
      peripheralDelayMs: 30,
    });
    const url = await kb.start();
    try {
      await connectViaSerial(page, url);
      await page.getByTestId("source-btn-1").click();
      await page.getByTestId("tab-inertia").click();

      const details = page.locator(".advanced-details");
      for (let i = 0; i < 2; i++) {
        await details.nth(i).locator("summary").click();
      }

      const targets: Array<[string, number]> = [
        ["in_cursor_window_ms", 85],
        ["in_cursor_stale_ms", 50],
        ["in_cursor_min_samples", 4],
        ["in_cursor_min_speed", 18],
        ["in_scroll_window_ms", 90],
        ["in_scroll_stale_ms", 55],
        ["in_scroll_min_samples", 3],
        ["in_scroll_min_speed", 12],
      ];

      // 0ms burst edits across all 8 advanced inertia gates, then immediately click Save
      for (const [key, val] of targets) {
        await numberInput(page, key).fill(String(val));
      }
      await page.getByTestId("btn-save").click();
      await expect(page.getByTestId("btn-discard")).toBeDisabled({ timeout: 15_000 });

      for (const [key, val] of targets) {
        expect(kb.getNodeSetting(1, key)?.ram, `RAM ${key}`).toBe(val);
        expect(kb.getNodeSetting(1, key)?.flash, `Flash ${key}`).toBe(val);
      }
    } finally {
      await kb.stop();
    }
  });

  test("10. Landing guidance, browser compatibility banner & localized BLE error handling", async ({
    page,
  }) => {
    // 10a. Unsupported browser (no Web Serial / no Web Bluetooth) shows compat banner and disables connect buttons
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "serial", { value: undefined, configurable: true });
      Object.defineProperty(navigator, "bluetooth", { value: undefined, configurable: true });
    });
    await page.goto("/");

    await expect(page.getByTestId("browser-compat-banner")).toBeVisible();
    await expect(page.getByTestId("browser-compat-banner")).toContainText("非対応");
    await expect(page.getByTestId("btn-connect-serial")).toBeDisabled();
    await expect(page.getByTestId("btn-connect-gatt")).toBeDisabled();
    await expect(page.getByTestId("btn-demo-mode")).toBeEnabled();

    // Check LaLaPadGen2 footnote, troubleshooting accordion, and doc links
    await expect(page.getByTestId("gen2-note")).toContainText("MO 1");
    await expect(page.getByTestId("connect-doc-links")).toContainText("LaLaPadGen2");
    await expect(page.getByTestId("connect-troubleshoot")).not.toHaveAttribute("open", "");

    // Language toggle switches landing copy & compat banner to English
    await page.locator(".header-controls button").click();
    await expect(page.getByTestId("browser-compat-banner")).toContainText("not supported");
    await expect(page.getByTestId("connect-doc-links")).toContainText("How-to-Use Guide");

    // 10b. Localized BLE error shows BLE reload button and auto-opens troubleshooting
    await page.addInitScript(() => {
      (window as unknown as { __TRACKPAD_STUDIO_TEST_TRANSPORT__?: unknown })
        .__TRACKPAD_STUDIO_TEST_TRANSPORT__ = async () => {
        throw new DOMException("GATT Server is disconnected.", "NetworkError");
      };
    });
    await page.goto("/");
    // Switch back to Japanese if sessionStorage retained EN
    const langBtn = page.locator(".header-controls button");
    if ((await langBtn.textContent())?.trim() === "日本語") {
      await langBtn.click();
    }
    await page.getByTestId("btn-connect-gatt").click();

    await expect(page.getByTestId("connect-error")).toBeVisible();
    await expect(page.getByTestId("connect-error")).toContainText("Bluetooth 接続に失敗しました");
    await expect(page.getByTestId("btn-ble-reload")).toBeVisible();
    await expect(page.getByTestId("connect-troubleshoot")).toHaveAttribute("open", "");

    // Switching language updates error message live
    await langBtn.click();
    await expect(page.getByTestId("connect-error")).toContainText("Bluetooth connection failed");
  });
});
