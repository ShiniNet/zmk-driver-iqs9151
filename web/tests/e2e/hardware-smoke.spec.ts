import { expect, test, type Page } from "@playwright/test";
import { openCliClient } from "../../tools/keyboard-cli";
import {
  resolveAutoSerialPort,
  startSerialWsBridge,
} from "../../tools/serial-ws-bridge";
import { SOURCE_ALL } from "../../src/settings/types";

const EXPLICIT_BRIDGE_URL = process.env.HW_BRIDGE_URL || "";
const HW_PORT = process.env.HW_PORT || "";
const HW_AUTO_BRIDGE = process.env.HW_AUTO_BRIDGE === "1";
const ALLOW_FLASH_TEST = process.env.HW_ALLOW_FLASH_TEST === "1";
const ENABLED = Boolean(EXPLICIT_BRIDGE_URL || HW_PORT || HW_AUTO_BRIDGE);

function settingRow(page: Page, key: string) {
  return page.locator(`[data-setting-key="${key}"]`);
}

function numberInput(page: Page, key: string) {
  return settingRow(page, key).locator('input[type="number"]');
}

async function connectWebUi(page: Page, bridgeUrl: string): Promise<void> {
  const params = new URLSearchParams({ wsBridge: bridgeUrl });
  await page.goto(`/?${params.toString()}`);
  await page.getByTestId("btn-connect-serial").click();
  await expect(page.getByTestId("tab-pointer")).toBeVisible({ timeout: 15_000 });
}

test.describe("Real Hardware E2E Test Suite (via serial-ws-bridge)", () => {
  test.skip(
    !ENABLED,
    "Run via `npm run test:hw` (or set HW_BRIDGE_URL / HW_PORT / HW_AUTO_BRIDGE=1) to execute real-hardware tests.",
  );

  let bridgeUrl = EXPLICIT_BRIDGE_URL;
  let stopManagedBridge: (() => Promise<void>) | null = null;
  let detectedInfo: {
    deviceName: string;
    lockState: "locked" | "unlocked" | "unsupported";
    sources: number[];
    snapshotMode: string;
  } = {
    deviceName: "",
    lockState: "locked",
    sources: [0],
    snapshotMode: "unknown",
  };

  test.beforeAll(async () => {
    if (!ENABLED) return;
    if (!bridgeUrl) {
      const portPath = HW_PORT || (await resolveAutoSerialPort()).path;
      const bridge = await startSerialWsBridge({
        portPath,
        wsPort: 0,
        quiet: true,
      });
      bridgeUrl = bridge.wsUrl;
      stopManagedBridge = bridge.stop;
    }

    const cli = await openCliClient({ bridgeUrl });
    try {
      const info = await cli.getInfo();
      const snap = await cli.fetchSnapshot(SOURCE_ALL);
      detectedInfo = {
        deviceName: info.deviceName,
        lockState: info.lockState,
        sources: snap.sources,
        snapshotMode: snap.mode,
      };
    } finally {
      await cli.close();
    }
  });

  test.afterAll(async () => {
    if (stopManagedBridge) {
      await stopManagedBridge();
      stopManagedBridge = null;
    }
  });

  test("1. CLI cross-check + Central RAM edit & Discard (Flash untouched)", async ({ page }) => {
    const cli = await openCliClient({ bridgeUrl });
    let snap: Awaited<ReturnType<typeof cli.fetchSnapshot>>;
    try {
      snap = await cli.fetchSnapshot(SOURCE_ALL);
    } finally {
      await cli.close();
    }

    expect(detectedInfo.deviceName.length).toBeGreaterThan(0);
    expect(snap.sources.length).toBeGreaterThan(0);
    const centralSrc = snap.sources[0];
    const origCursorSpeed = Number(
      snap.valuesBySource[centralSrc]?.["ptr_cursor_speed"]?.value ?? 100,
    );

    await connectWebUi(page, bridgeUrl);
    await expect(page.locator(".device-pill strong")).toHaveText(detectedInfo.deviceName);
    await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue(String(origCursorSpeed), {
      timeout: 15_000,
    });

    if (snap.sources.length > 1) {
      await expect(page.getByTestId("source-btn-all")).toBeVisible();
      for (const src of snap.sources) {
        await expect(page.getByTestId(`source-btn-${src}`)).toBeVisible();
      }
    }

    if (detectedInfo.lockState === "locked") {
      await expect(page.getByTestId("lock-banner")).toBeVisible();
      await expect(numberInput(page, "ptr_cursor_speed")).toBeDisabled();
      await page.getByTestId("btn-disconnect").click();
      return;
    }

    const testVal = origCursorSpeed >= 290 ? origCursorSpeed - 10 : origCursorSpeed + 10;
    await numberInput(page, "ptr_cursor_speed").fill(String(testVal));
    await expect(settingRow(page, "ptr_cursor_speed").locator(".badge-unsaved")).toBeVisible();

    await page.getByTestId("btn-discard").click();
    await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue(String(origCursorSpeed));
    await expect(settingRow(page, "ptr_cursor_speed").locator(".badge-unsaved")).toHaveCount(0);

    await page.getByTestId("btn-disconnect").click();
    await expect(page.getByTestId("btn-connect-serial")).toBeVisible();

    const verifyCli = await openCliClient({ bridgeUrl });
    try {
      const afterSnap = await verifyCli.fetchSnapshot(centralSrc);
      expect(afterSnap.valuesBySource[centralSrc]?.["ptr_cursor_speed"]?.value).toBe(
        origCursorSpeed,
      );
      expect(afterSnap.valuesBySource[centralSrc]?.["ptr_cursor_speed"]?.hasUnsavedValue).toBe(
        false,
      );
    } finally {
      await verifyCli.close();
    }
  });

  test("2. Peripheral Split Relay + All Nodes sync/diff + Advanced inertia & accel gates -> Discard all", async ({
    page,
  }) => {
    test.skip(
      detectedInfo.lockState === "locked",
      "Requires unlocked keyboard (&studio_unlock).",
    );
    test.setTimeout(45_000);

    const hasPeripheral = detectedInfo.sources.includes(1);
    await connectWebUi(page, bridgeUrl);
    await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled({ timeout: 15_000 });

    try {
      // Test Cursor Acceleration + Advanced speed threshold on Central
      const accelToggle = settingRow(page, "ptr_cursor_accel_enable").locator(".toggle-switch");
      const origAccel = await settingRow(page, "ptr_cursor_accel_enable")
        .locator('input[type="checkbox"]')
        .isChecked();
      if (!origAccel) {
        await accelToggle.click();
      }
      await expect(numberInput(page, "ptr_cursor_accel_min_pct")).toBeEnabled();
      await page.locator(".advanced-details summary").first().click();
      await expect(numberInput(page, "ptr_cursor_accel_min_speed")).toBeEnabled();
      const origMinSpeed = Number(
        await numberInput(page, "ptr_cursor_accel_min_speed").inputValue(),
      );
      const nextMinSpeed = origMinSpeed >= 480 ? origMinSpeed - 10 : origMinSpeed + 10;
      await numberInput(page, "ptr_cursor_accel_min_speed").fill(String(nextMinSpeed));
      await expect(
        settingRow(page, "ptr_cursor_accel_min_speed").locator(".badge-unsaved"),
      ).toBeVisible();

      // Test Advanced Inertia Gate items (cursor & scroll)
      await page.getByTestId("tab-inertia").click();
      const inertiaDetails = page.locator(".advanced-details summary");
      await inertiaDetails.nth(0).click();
      await inertiaDetails.nth(1).click();
      await expect(numberInput(page, "in_cursor_window_ms")).toBeEnabled();
      await expect(numberInput(page, "in_scroll_min_samples")).toBeEnabled();

      const origCursorWin = Number(await numberInput(page, "in_cursor_window_ms").inputValue());
      const nextCursorWin = origCursorWin >= 190 ? origCursorWin - 10 : origCursorWin + 10;
      await numberInput(page, "in_cursor_window_ms").fill(String(nextCursorWin));
      await expect(
        settingRow(page, "in_cursor_window_ms").locator(".badge-unsaved"),
      ).toBeVisible();

      if (hasPeripheral) {
        // Edit Peripheral 1 via BLE Split Relay
        await page.getByTestId("source-btn-1").click();
        await page.getByTestId("tab-pointer").click();
        const origPeriphScroll = Number(await numberInput(page, "ptr_scroll_speed").inputValue());
        const nextPeriphScroll =
          origPeriphScroll >= 280 ? origPeriphScroll - 15 : origPeriphScroll + 15;
        await numberInput(page, "ptr_scroll_speed").fill(String(nextPeriphScroll));
        await expect(
          settingRow(page, "ptr_scroll_speed").locator(".badge-unsaved"),
        ).toBeVisible();

        // Switch to All Nodes -> verify diff badge appears and +90° syncs both sides
        await page.getByTestId("source-btn-all").click();
        await expect(settingRow(page, "ptr_scroll_speed").locator(".badge-diff")).toBeVisible();

        await page.locator(".preset-pills button", { hasText: "+90°" }).click();
        await expect(numberInput(page, "ptr_rotation_deg")).toHaveValue("90");
        await expect(settingRow(page, "ptr_rotation_deg").locator(".badge-diff")).toHaveCount(0);
      }

      // Discard all RAM modifications across target nodes
      await page.getByTestId("btn-discard").click();
      await expect(page.getByTestId("btn-discard")).toBeDisabled({ timeout: 15_000 });

      await page.getByTestId("btn-disconnect").click();
      await expect(page.getByTestId("btn-connect-serial")).toBeVisible();

      // Verify on real keyboard via CLI that zero unsaved entries remain
      const cli = await openCliClient({ bridgeUrl });
      try {
        const afterSnap = await cli.fetchSnapshot(SOURCE_ALL);
        for (const src of afterSnap.sources) {
          const unsaved = Object.values(afterSnap.valuesBySource[src] ?? []).filter(
            (e) => e.hasUnsavedValue,
          );
          expect(unsaved).toHaveLength(0);
        }
      } finally {
        await cli.close();
      }
    } finally {
      // Safety net: ensure no stray RAM changes are left behind if test fails mid-way
      const safetyCli = await openCliClient({ bridgeUrl });
      try {
        await safetyCli.mutateScope("discard", SOURCE_ALL);
      } catch {
        // Ignore
      } finally {
        await safetyCli.close();
      }
    }
  });

  test("3. Real hardware JSON Export -> mutate Central & Peripheral -> diff Import -> Discard", async ({
    page,
  }) => {
    test.skip(
      detectedInfo.lockState === "locked",
      "Requires unlocked keyboard (&studio_unlock).",
    );
    test.setTimeout(45_000);

    const hasPeripheral = detectedInfo.sources.includes(1);
    await connectWebUi(page, bridgeUrl);
    await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled({ timeout: 15_000 });

    try {
      const origCentralSpeed = Number(await numberInput(page, "ptr_cursor_speed").inputValue());
      let origPeriphRot = 0;

      // Export current real-hardware snapshot
      const downloadPromise = page.waitForEvent("download");
      await page.getByTestId("btn-export").click();
      const download = await downloadPromise;
      const exportPath = await download.path();
      expect(exportPath).toBeTruthy();

      // Mutate Central & Peripheral RAM values
      const tmpCentralSpeed =
        origCentralSpeed >= 280 ? origCentralSpeed - 20 : origCentralSpeed + 20;
      await numberInput(page, "ptr_cursor_speed").fill(String(tmpCentralSpeed));
      await expect(
        settingRow(page, "ptr_cursor_speed").locator(".badge-unsaved"),
      ).toBeVisible();

      if (hasPeripheral) {
        await page.getByTestId("source-btn-1").click();
        origPeriphRot = Number(await numberInput(page, "ptr_rotation_deg").inputValue());
        const tmpRot = origPeriphRot === 15 ? -15 : 15;
        await numberInput(page, "ptr_rotation_deg").fill(String(tmpRot));
        await expect(
          settingRow(page, "ptr_rotation_deg").locator(".badge-unsaved"),
        ).toBeVisible();
      }

      // Import exported JSON back onto real hardware
      await page.getByTestId("input-import-file").setInputFiles(exportPath!);
      await expect(page.getByTestId("workspace-status")).toBeVisible({ timeout: 20_000 });

      // Verify values restored in UI
      if (hasPeripheral) {
        await expect(numberInput(page, "ptr_rotation_deg")).toHaveValue(String(origPeriphRot));
        await page.getByTestId("source-btn-0").click();
      }
      await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue(String(origCentralSpeed));

      // Clear any unsaved markers cleanly
      if (hasPeripheral) {
        await page.getByTestId("source-btn-all").click();
      }
      if (await page.getByTestId("btn-discard").isEnabled()) {
        await page.getByTestId("btn-discard").click();
        await expect(page.getByTestId("btn-discard")).toBeDisabled({ timeout: 15_000 });
      }

      await page.getByTestId("btn-disconnect").click();
    } finally {
      const safetyCli = await openCliClient({ bridgeUrl });
      try {
        await safetyCli.mutateScope("discard", SOURCE_ALL);
      } catch {
        // Ignore
      } finally {
        await safetyCli.close();
      }
    }
  });

  test("4. Save to Flash & restore original values (opt-in via HW_ALLOW_FLASH_TEST=1)", async ({
    page,
  }) => {
    test.skip(
      !ALLOW_FLASH_TEST || detectedInfo.lockState === "locked",
      "Set HW_ALLOW_FLASH_TEST=1 with unlocked keyboard to run Flash persistence test.",
    );
    test.setTimeout(60_000);

    const cliBefore = await openCliClient({ bridgeUrl });
    let origCentralSpeed = 100;
    let origPeriphSpeed = 100;
    const hasPeripheral = detectedInfo.sources.includes(1);
    try {
      const snap = await cliBefore.fetchSnapshot(SOURCE_ALL);
      origCentralSpeed = Number(snap.valuesBySource[0]?.["ptr_cursor_speed"]?.value ?? 100);
      if (hasPeripheral) {
        origPeriphSpeed = Number(snap.valuesBySource[1]?.["ptr_cursor_speed"]?.value ?? 100);
      }
    } finally {
      await cliBefore.close();
    }

    const tmpCentral = origCentralSpeed >= 285 ? origCentralSpeed - 15 : origCentralSpeed + 15;
    const tmpPeriph = origPeriphSpeed >= 285 ? origPeriphSpeed - 15 : origPeriphSpeed + 15;

    await connectWebUi(page, bridgeUrl);
    await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled({ timeout: 15_000 });

    try {
      // Edit Central & Peripheral, then Save to Flash across All Nodes
      await numberInput(page, "ptr_cursor_speed").fill(String(tmpCentral));
      if (hasPeripheral) {
        await page.getByTestId("source-btn-1").click();
        await numberInput(page, "ptr_cursor_speed").fill(String(tmpPeriph));
        await page.getByTestId("source-btn-all").click();
      }

      await page.getByTestId("btn-save").click();
      await expect(page.getByTestId("btn-discard")).toBeDisabled({ timeout: 15_000 });

      // Reload from keyboard and verify Flash persisted values
      await page.getByTestId("btn-reload").click();
      await expect(page.getByTestId("btn-reload")).toBeEnabled({ timeout: 15_000 });
      if (hasPeripheral) {
        await page.getByTestId("source-btn-0").click();
      }
      await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue(String(tmpCentral));
      if (hasPeripheral) {
        await page.getByTestId("source-btn-1").click();
        await expect(numberInput(page, "ptr_cursor_speed")).toHaveValue(String(tmpPeriph));
      }

      // Restore original values and Save to Flash
      if (hasPeripheral) {
        await page.getByTestId("source-btn-0").click();
      }
      await numberInput(page, "ptr_cursor_speed").fill(String(origCentralSpeed));
      if (hasPeripheral) {
        await page.getByTestId("source-btn-1").click();
        await numberInput(page, "ptr_cursor_speed").fill(String(origPeriphSpeed));
        await page.getByTestId("source-btn-all").click();
      }
      await page.getByTestId("btn-save").click();
      await expect(page.getByTestId("btn-discard")).toBeDisabled({ timeout: 15_000 });
      await page.getByTestId("btn-disconnect").click();
    } finally {
      // Guarantee Flash restoration even on mid-test failure
      const restoreCli = await openCliClient({ bridgeUrl });
      try {
        await restoreCli.setSetting("ptr_cursor_speed", String(origCentralSpeed), 0, true);
        if (hasPeripheral) {
          await restoreCli.setSetting("ptr_cursor_speed", String(origPeriphSpeed), 1, true);
        }
      } catch {
        // Ignore
      } finally {
        await restoreCli.close();
      }
    }
  });

  test("5. All 8 advanced inertia gates x Central & Peripheral (16 patterns) -> CLI verify -> diff badges -> Discard", async ({
    page,
  }) => {
    test.skip(
      detectedInfo.lockState === "locked",
      "Requires unlocked keyboard (&studio_unlock).",
    );
    test.setTimeout(60_000);

    const hasPeripheral = detectedInfo.sources.includes(1);
    const gateSpecs: Array<{
      key: string;
      centralTarget: number;
      periphTarget: number;
    }> = [
      { key: "in_cursor_window_ms", centralTarget: 85, periphTarget: 110 },
      { key: "in_cursor_stale_ms", centralTarget: 50, periphTarget: 75 },
      { key: "in_cursor_min_samples", centralTarget: 4, periphTarget: 6 },
      { key: "in_cursor_min_speed", centralTarget: 18, periphTarget: 28 },
      { key: "in_scroll_window_ms", centralTarget: 90, periphTarget: 120 },
      { key: "in_scroll_stale_ms", centralTarget: 55, periphTarget: 80 },
      { key: "in_scroll_min_samples", centralTarget: 3, periphTarget: 5 },
      { key: "in_scroll_min_speed", centralTarget: 12, periphTarget: 22 },
    ];

    const cliBefore = await openCliClient({ bridgeUrl });
    let beforeSnap: Awaited<ReturnType<typeof cliBefore.fetchSnapshot>>;
    try {
      beforeSnap = await cliBefore.fetchSnapshot(SOURCE_ALL);
    } finally {
      await cliBefore.close();
    }

    const expectedBySource: Record<number, Record<string, number>> = { 0: {} };
    if (hasPeripheral) expectedBySource[1] = {};

    for (const spec of gateSpecs) {
      const orig0 = Number(beforeSnap.valuesBySource[0]?.[spec.key]?.value ?? 0);
      expectedBySource[0][spec.key] =
        orig0 === spec.centralTarget ? spec.centralTarget + 1 : spec.centralTarget;

      if (hasPeripheral) {
        const orig1 = Number(beforeSnap.valuesBySource[1]?.[spec.key]?.value ?? 0);
        let target1 = orig1 === spec.periphTarget ? spec.periphTarget + 1 : spec.periphTarget;
        if (target1 === expectedBySource[0][spec.key]) {
          target1 += 1;
        }
        expectedBySource[1][spec.key] = target1;
      }
    }

    const openInertiaAdvanced = async () => {
      await page.getByTestId("tab-inertia").click();
      const details = page.locator(".advanced-details");
      for (let i = 0; i < 2; i++) {
        const isOpen = await details.nth(i).evaluate((el) => (el as HTMLDetailsElement).open);
        if (!isOpen) {
          await details.nth(i).locator("summary").click();
        }
      }
    };

    try {
      await connectWebUi(page, bridgeUrl);
      await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled({ timeout: 15_000 });
      await openInertiaAdvanced();

      // Burst-write all 8 advanced inertia gates on Central (source 0) with 0ms gap
      for (const spec of gateSpecs) {
        const target = expectedBySource[0][spec.key];
        await numberInput(page, spec.key).fill(String(target));
        await expect(settingRow(page, spec.key).locator(".badge-unsaved")).toBeVisible();
      }
      await expect(page.locator(".device-pill .sync-tag")).toHaveCount(0, { timeout: 10_000 });

      // Burst-write all 8 advanced inertia gates on Peripheral 1 (source 1) with 0ms gap
      // (Web UI serial ACK-paced write queue must prevent BLE Split Relay congestion)
      if (hasPeripheral) {
        await page.getByTestId("source-btn-1").click();
        for (const spec of gateSpecs) {
          const target = expectedBySource[1][spec.key];
          await numberInput(page, spec.key).fill(String(target));
          await expect(settingRow(page, spec.key).locator(".badge-unsaved")).toBeVisible();
        }
        await expect(page.locator(".device-pill .sync-tag")).toHaveCount(0, { timeout: 20_000 });
      }

      // Disconnect Web UI and strictly cross-verify all 16 values via raw CLI GET_SNAPSHOT
      await page.getByTestId("btn-disconnect").click();
      await expect(page.getByTestId("btn-connect-serial")).toBeVisible();

      const cliMid = await openCliClient({ bridgeUrl });
      try {
        const midSnap = await cliMid.fetchSnapshot(SOURCE_ALL);
        expect(midSnap.mode).toBe("snapshot");
        for (const spec of gateSpecs) {
          const e0 = midSnap.valuesBySource[0]?.[spec.key];
          expect(e0?.value, `Central ${spec.key}`).toBe(expectedBySource[0][spec.key]);
          expect(e0?.hasUnsavedValue, `Central ${spec.key} unsaved`).toBe(true);

          if (hasPeripheral) {
            const e1 = midSnap.valuesBySource[1]?.[spec.key];
            expect(e1?.value, `Peripheral 1 ${spec.key}`).toBe(expectedBySource[1][spec.key]);
            expect(e1?.hasUnsavedValue, `Peripheral 1 ${spec.key} unsaved`).toBe(true);
          }
        }
      } finally {
        await cliMid.close();
      }

      // Reconnect Web UI, verify All Nodes diff badges on all 8 gates, then Discard all
      await connectWebUi(page, bridgeUrl);
      await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled({ timeout: 15_000 });
      if (hasPeripheral) {
        await page.getByTestId("source-btn-all").click();
      }
      await openInertiaAdvanced();

      if (hasPeripheral) {
        for (const spec of gateSpecs) {
          await expect(
            settingRow(page, spec.key).locator(".badge-diff"),
            `All Nodes diff badge for ${spec.key}`,
          ).toBeVisible();
        }
      }

      await page.getByTestId("btn-discard").click();
      await expect(page.getByTestId("btn-discard")).toBeDisabled({ timeout: 20_000 });

      for (const spec of gateSpecs) {
        await expect(settingRow(page, spec.key).locator(".badge-unsaved")).toHaveCount(0);
      }

      await page.getByTestId("btn-disconnect").click();
      await expect(page.getByTestId("btn-connect-serial")).toBeVisible();

      // Cross-verify via CLI that all 16 patterns returned cleanly to original values
      const cliAfter = await openCliClient({ bridgeUrl });
      try {
        const afterSnap = await cliAfter.fetchSnapshot(SOURCE_ALL);
        for (const src of hasPeripheral ? [0, 1] : [0]) {
          for (const spec of gateSpecs) {
            const beforeVal = beforeSnap.valuesBySource[src]?.[spec.key]?.value;
            const afterEntry = afterSnap.valuesBySource[src]?.[spec.key];
            expect(afterEntry?.value, `Restored source ${src} ${spec.key}`).toBe(beforeVal);
            expect(afterEntry?.hasUnsavedValue, `Clean source ${src} ${spec.key}`).toBe(false);
          }
        }
      } finally {
        await cliAfter.close();
      }
    } finally {
      const safetyCli = await openCliClient({ bridgeUrl });
      try {
        await safetyCli.mutateScope("discard", SOURCE_ALL);
      } catch {
        // Ignore
      } finally {
        await safetyCli.close();
      }
    }
  });

  test("6. Real hardware Reset Defaults (Central & Peripheral Flash save -> Reset -> CLI verify all 57 keys)", async ({
    page,
  }) => {
    test.skip(
      !ALLOW_FLASH_TEST || detectedInfo.lockState === "locked",
      "Set HW_ALLOW_FLASH_TEST=1 with unlocked keyboard to run Flash Reset Defaults test.",
    );
    test.setTimeout(60_000);

    const hasPeripheral = detectedInfo.sources.includes(1);
    const cliBefore = await openCliClient({ bridgeUrl });
    let beforeSnap: Awaited<ReturnType<typeof cliBefore.fetchSnapshot>>;
    try {
      beforeSnap = await cliBefore.fetchSnapshot(SOURCE_ALL);
    } finally {
      await cliBefore.close();
    }

    // Record any pre-existing non-default settings so we never destroy user customizations
    const nonDefaultBackup: Array<{ src: number; key: string; value: boolean | number }> = [];
    for (const src of beforeSnap.sources) {
      for (const [key, entry] of Object.entries(beforeSnap.valuesBySource[src] ?? {})) {
        if (entry.value !== entry.defaultValue) {
          nonDefaultBackup.push({ src, key, value: entry.value });
        }
      }
    }

    try {
      await connectWebUi(page, bridgeUrl);
      await expect(numberInput(page, "ptr_cursor_speed")).toBeEnabled({ timeout: 15_000 });

      // Write non-default values to Central & Peripheral (including an advanced inertia gate) and Save to Flash
      await page.getByTestId("tab-inertia").click();
      const details = page.locator(".advanced-details");
      for (let i = 0; i < 2; i++) {
        const isOpen = await details.nth(i).evaluate((el) => (el as HTMLDetailsElement).open);
        if (!isOpen) await details.nth(i).locator("summary").click();
      }

      await numberInput(page, "in_cursor_window_ms").fill("125");
      await numberInput(page, "in_scroll_min_speed").fill("30");
      if (hasPeripheral) {
        await page.getByTestId("source-btn-1").click();
        await numberInput(page, "in_cursor_stale_ms").fill("95");
        await numberInput(page, "in_scroll_min_samples").fill("7");
        await page.getByTestId("source-btn-all").click();
      }

      await page.getByTestId("btn-save").click();
      await expect(page.getByTestId("btn-discard")).toBeDisabled({ timeout: 20_000 });

      // Trigger Reset Defaults on All Nodes and confirm dialog
      page.once("dialog", (dialog) => dialog.accept());
      await page.getByTestId("btn-reset").click();
      await expect(page.getByTestId("workspace-status")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId("btn-reset")).toBeEnabled({ timeout: 20_000 });

      // Verify UI reflects defaults on both nodes
      if (hasPeripheral) {
        await page.getByTestId("source-btn-0").click();
      }
      await expect(numberInput(page, "in_cursor_window_ms")).toHaveValue("60");
      await expect(numberInput(page, "in_scroll_min_speed")).toHaveValue("4");
      if (hasPeripheral) {
        await page.getByTestId("source-btn-1").click();
        await expect(numberInput(page, "in_cursor_stale_ms")).toHaveValue("35");
        await expect(numberInput(page, "in_scroll_min_samples")).toHaveValue("1");
      }

      await page.getByTestId("btn-disconnect").click();
      await expect(page.getByTestId("btn-connect-serial")).toBeVisible();

      // Strictly verify via CLI GET_SNAPSHOT that all 57 keys on every node match firmware defaults
      const cliAfter = await openCliClient({ bridgeUrl });
      try {
        const afterSnap = await cliAfter.fetchSnapshot(SOURCE_ALL);
        for (const src of afterSnap.sources) {
          const entries = Object.values(afterSnap.valuesBySource[src] ?? {});
          expect(entries.length).toBeGreaterThanOrEqual(52);
          for (const e of entries) {
            expect(e.value, `Reset default source ${src} ${e.key}`).toBe(e.defaultValue);
            expect(e.hasUnsavedValue, `Reset clean source ${src} ${e.key}`).toBe(false);
          }
        }
      } finally {
        await cliAfter.close();
      }
    } finally {
      if (nonDefaultBackup.length > 0) {
        const restoreCli = await openCliClient({ bridgeUrl });
        try {
          for (const item of nonDefaultBackup) {
            await restoreCli.setSetting(item.key, String(item.value), item.src, true);
          }
        } catch {
          // Ignore
        } finally {
          await restoreCli.close();
        }
      }
    }
  });
});
