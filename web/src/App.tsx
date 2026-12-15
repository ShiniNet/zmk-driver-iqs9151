import { useEffect, useMemo, useRef, useState } from "react";
import {
  TrackpadConnectionContext,
  useTrackpadConnection,
} from "./useTrackpadConnection";
import { resolveLocalWsBridgeUrl } from "./studioTransport";
import {
  IQS9151_SETTINGS_SCHEMA,
  type Lang,
  type SettingSchemaItem,
  type SettingSection,
} from "./settingsSchema";
import {
  SOURCE_ALL,
  SOURCE_CENTRAL,
  useIqs9151Settings,
} from "./useIqs9151Settings";
import { TestPad } from "./components/TestPad";
import "./App.css";

type ActiveTab = "pointer" | "inertia" | "gestures" | "testpad";

const LANG_STORAGE_KEY = "iqs9151-trackpad-studio:lang";

function detectInitialLang(): Lang {
  try {
    const saved = window.sessionStorage.getItem(LANG_STORAGE_KEY);
    if (saved === "ja" || saved === "en") return saved;
  } catch {
    // Ignore storage access failures
  }
  if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("ja")) {
    return "ja";
  }
  return "en";
}

function sourceDisplayName(source: number, lang: Lang): string {
  if (source === SOURCE_ALL) {
    return lang === "ja" ? "全ノード連動 (All)" : "All Nodes (Sync)";
  }
  if (source === SOURCE_CENTRAL) {
    return "Central";
  }
  return `Peripheral ${source}`;
}

function RotationCompass({ deg }: { deg: number }) {
  return (
    <div className="compass-wrap" aria-hidden="true">
      <svg viewBox="0 0 84 84" className="compass-svg">
        <circle cx="42" cy="42" r="36" className="compass-ring" />
        <line x1="42" y1="10" x2="42" y2="74" className="compass-axis" />
        <line x1="10" y1="42" x2="74" y2="42" className="compass-axis" />
        <g transform={`rotate(${deg} 42 42)`}>
          <line x1="42" y1="42" x2="42" y2="14" className="compass-needle" />
          <polygon points="42,9 37,19 47,19" className="compass-arrow" />
        </g>
        <circle cx="42" cy="42" r="3.5" className="compass-hub" />
      </svg>
      <span className="compass-deg">{deg}°</span>
    </div>
  );
}

interface AccelCurveGraphProps {
  enabled: boolean;
  minPct: number;
  maxPct: number;
  minSpeed: number;
  maxSpeed: number;
  lang: Lang;
}

function AccelCurveGraph({
  enabled,
  minPct,
  maxPct,
  minSpeed,
  maxSpeed,
  lang,
}: AccelCurveGraphProps) {
  const width = 200;
  const height = 84;
  const padL = 26;
  const padR = 10;
  const padT = 10;
  const padB = 18;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const xDomainMax = Math.max(200, Math.ceil((maxSpeed * 1.25) / 20) * 20);
  const yDomainMax = Math.max(200, Math.ceil((maxPct * 1.1) / 50) * 50);

  const evalGain = (spd: number): number => {
    if (!enabled) return 100;
    if (spd <= minSpeed) return minPct;
    if (maxSpeed <= minSpeed || spd >= maxSpeed) return maxPct;
    const t = (spd - minSpeed) / (maxSpeed - minSpeed);
    const s = t * t * (3 - 2 * t);
    return minPct + (maxPct - minPct) * s;
  };

  const toX = (spd: number) => padL + (spd / xDomainMax) * plotW;
  const toY = (pct: number) => padT + plotH - (pct / yDomainMax) * plotH;

  const samples = 36;
  const pathPoints: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const spd = (i / samples) * xDomainMax;
    const x = toX(spd).toFixed(1);
    const y = toY(evalGain(spd)).toFixed(1);
    pathPoints.push(`${i === 0 ? "M" : "L"}${x},${y}`);
  }
  const baselineY = toY(100);

  return (
    <div className={`accel-graph-wrap ${enabled ? "" : "is-off"}`} aria-hidden="true">
      <svg viewBox={`0 0 ${width} ${height}`} className="accel-graph-svg">
        <rect
          x={padL}
          y={padT}
          width={plotW}
          height={plotH}
          rx={4}
          className="accel-graph-bg"
        />
        <line
          x1={padL}
          y1={baselineY}
          x2={padL + plotW}
          y2={baselineY}
          className="accel-graph-ref"
        />
        <path d={pathPoints.join(" ")} className="accel-graph-line" />
        {enabled && (
          <>
            <circle cx={toX(minSpeed)} cy={toY(minPct)} r={3} className="accel-graph-dot" />
            <circle cx={toX(maxSpeed)} cy={toY(maxPct)} r={3} className="accel-graph-dot" />
          </>
        )}
        <text x={padL - 4} y={baselineY + 3} textAnchor="end" className="accel-graph-label">
          100%
        </text>
        <text x={padL} y={height - 4} textAnchor="start" className="accel-graph-label">
          {lang === "ja" ? "遅" : "Slow"}
        </text>
        <text x={padL + plotW} y={height - 4} textAnchor="end" className="accel-graph-label">
          {lang === "ja" ? "速" : "Fast"}
        </text>
      </svg>
      <span className="accel-graph-caption">
        {enabled
          ? `${minPct}% → ${maxPct}%`
          : lang === "ja"
            ? "OFF（等倍 100%）"
            : "OFF (Linear 100%)"}
      </span>
    </div>
  );
}

interface SettingControlRowProps {
  item: SettingSchemaItem;
  lang: Lang;
  value: boolean | number;
  defaultValue: boolean | number;
  hasUnsaved: boolean;
  sidesDiffer: boolean;
  disabled: boolean;
  onChange: (val: boolean | number, immediate?: boolean) => void;
}

function SettingControlRow({
  item,
  lang,
  value,
  defaultValue,
  hasUnsaved,
  sidesDiffer,
  disabled,
  onChange,
}: SettingControlRowProps) {
  const isModifiedFromDefault = value !== defaultValue;

  return (
    <div
      className={`setting-row ${disabled ? "is-disabled" : ""}`}
      data-setting-key={item.key}
    >
      <div className="setting-info">
        <div className="setting-title-line">
          <span className="setting-label">{item.label[lang]}</span>
          {hasUnsaved && (
            <span className="badge badge-unsaved">
              {lang === "ja" ? "未保存 (RAM)" : "Unsaved"}
            </span>
          )}
          {sidesDiffer && (
            <span className="badge badge-diff">
              {lang === "ja" ? "ノード間で差異あり" : "Values differ"}
            </span>
          )}
          {isModifiedFromDefault && (
            <button
              type="button"
              className="btn-reset-single"
              disabled={disabled}
              onClick={() => onChange(defaultValue, true)}
              title={lang === "ja" ? "初期値へ戻す" : "Restore default"}
            >
              {lang === "ja" ? `初期値: ${String(defaultValue)}` : `Default: ${String(defaultValue)}`}
            </button>
          )}
        </div>
        <p className="setting-desc">{item.description[lang]}</p>
        <code className="setting-key">{item.key}</code>
      </div>

      <div className="setting-control">
        {item.type === "bool" ? (
          <label className="toggle-switch">
            <input
              type="checkbox"
              checked={Boolean(value)}
              disabled={disabled}
              onChange={(e) => onChange(e.target.checked, true)}
            />
            <span className="toggle-track" />
          </label>
        ) : (
          <div className="range-control">
            <input
              type="range"
              min={item.min ?? 0}
              max={item.max ?? 1000}
              step={item.step ?? 1}
              value={Number(value)}
              disabled={disabled}
              onChange={(e) => onChange(Number(e.target.value), false)}
            />
            <div className="number-unit">
              <input
                type="number"
                min={item.min}
                max={item.max}
                step={item.step ?? 1}
                value={Number(value)}
                disabled={disabled}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (!Number.isNaN(n)) {
                    const clamped = Math.min(
                      item.max ?? n,
                      Math.max(item.min ?? n, Math.round(n)),
                    );
                    onChange(clamped, false);
                  }
                }}
              />
              {item.unit && <span className="unit">{item.unit}</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface StudioWorkspaceProps {
  demoMode: boolean;
  lang: Lang;
  deviceName?: string;
  onDisconnect: () => void;
}

function StudioWorkspace({ demoMode, lang, deviceName, onDisconnect }: StudioWorkspaceProps) {
  const {
    isSupported,
    lockState,
    isLocked,
    canEdit,
    isCheckingLock,
    isLoading,
    loadProgress,
    isMutating,
    error,
    statusMessage,
    sources,
    valuesBySource,
    pendingCount,
    hasUnsavedForSource,
    refreshLockState,
    loadSettings,
    updateSetting,
    saveAll,
    discardAll,
    resetAll,
    exportJson,
    importJson,
  } = useIqs9151Settings(demoMode, lang);

  const [activeTab, setActiveTab] = useState<ActiveTab>("pointer");
  const [selectedSource, setSelectedSource] = useState<number>(SOURCE_CENTRAL);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const hasMultipleSides = sources.length > 1;
  const effectiveTarget =
    selectedSource === SOURCE_ALL
      ? hasMultipleSides
        ? SOURCE_ALL
        : (sources[0] ?? SOURCE_CENTRAL)
      : sources.includes(selectedSource)
        ? selectedSource
        : (sources[0] ?? SOURCE_CENTRAL);
  const readSource =
    effectiveTarget === SOURCE_ALL ? (sources[0] ?? SOURCE_CENTRAL) : effectiveTarget;
  const currentEntries = valuesBySource[readSource] ?? {};

  const getValue = (item: SettingSchemaItem): boolean | number =>
    currentEntries[item.key]?.value ?? item.defaultValue;

  const getDefault = (item: SettingSchemaItem): boolean | number =>
    currentEntries[item.key]?.defaultValue ?? item.defaultValue;

  const isRowUnsaved = (key: string): boolean => {
    if (effectiveTarget === SOURCE_ALL) {
      return sources.some((src) => Boolean(valuesBySource[src]?.[key]?.hasUnsavedValue));
    }
    return Boolean(valuesBySource[effectiveTarget]?.[key]?.hasUnsavedValue);
  };

  const doesRowDifferAcrossSides = (key: string): boolean => {
    if (effectiveTarget !== SOURCE_ALL || sources.length < 2) return false;
    const base = valuesBySource[sources[0]]?.[key]?.value;
    return sources.slice(1).some((src) => valuesBySource[src]?.[key]?.value !== base);
  };

  const isDependencyDisabled = (item: SettingSchemaItem): boolean => {
    if (!item.dependsOn) return false;
    const depSchema = IQS9151_SETTINGS_SCHEMA.find((s) => s.key === item.dependsOn);
    if (!depSchema) return false;
    if (isDependencyDisabled(depSchema)) return true;
    return !Boolean(getValue(depSchema));
  };

  const sectionsMap = useMemo(() => {
    const grouped: Record<SettingSection, SettingSchemaItem[]> = {
      pointer: [],
      pointer_accel: [],
      inertia_cursor: [],
      inertia_scroll: [],
      gesture_1f: [],
      gesture_2f_tap: [],
      gesture_2f_scroll: [],
      gesture_2f_pinch: [],
      gesture_3f: [],
    };
    for (const item of IQS9151_SETTINGS_SCHEMA) {
      grouped[item.section].push(item);
    }
    return grouped;
  }, []);

  const editDisabled = isMutating || !canEdit;

  const renderSectionItems = (items: SettingSchemaItem[]) =>
    items.map((item) => {
      const isEntryLoaded = demoMode || Boolean(currentEntries[item.key]);
      return (
        <SettingControlRow
          key={item.key}
          item={item}
          lang={lang}
          value={getValue(item)}
          defaultValue={getDefault(item)}
          hasUnsaved={isRowUnsaved(item.key)}
          sidesDiffer={doesRowDifferAcrossSides(item.key)}
          disabled={editDisabled || !isEntryLoaded || isDependencyDisabled(item)}
          onChange={(val, immediate) => updateSetting(item.key, val, effectiveTarget, immediate)}
        />
      );
    });

  const unsavedAny = hasUnsavedForSource(effectiveTarget);
  const unsavedAnyNode = hasUnsavedForSource(SOURCE_ALL);

  const handleExport = () => {
    const blob = new Blob([exportJson()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `iqs9151-trackpad-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      await importJson(text);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  if (!isSupported) {
    return (
      <section className="card error-card">
        <h2>
          {lang === "ja"
            ? "IQS9151 カスタム設定サブシステムが見つかりません"
            : "IQS9151 Custom Settings Subsystem Not Found"}
        </h2>
        <p className="muted">
          {lang === "ja"
            ? "キーボードのファームウェアで CONFIG_ZMK_CUSTOM_SETTINGS_STUDIO_RPC=y および CONFIG_INPUT_IQS9151_CUSTOM_SETTINGS=y が有効になっているか確認してください。"
            : "Make sure CONFIG_ZMK_CUSTOM_SETTINGS_STUDIO_RPC=y and CONFIG_INPUT_IQS9151_CUSTOM_SETTINGS=y are enabled in your firmware."}
        </p>
        <button type="button" className="btn btn-secondary" onClick={onDisconnect}>
          {lang === "ja" ? "切断する" : "Disconnect"}
        </button>
      </section>
    );
  }

  const rotationValue = Number(
    getValue(IQS9151_SETTINGS_SCHEMA.find((i) => i.key === "ptr_rotation_deg")!),
  );
  const accelEnabled = Boolean(
    getValue(IQS9151_SETTINGS_SCHEMA.find((i) => i.key === "ptr_cursor_accel_enable")!),
  );
  const accelMinPct = Number(
    getValue(IQS9151_SETTINGS_SCHEMA.find((i) => i.key === "ptr_cursor_accel_min_pct")!),
  );
  const accelMaxPct = Number(
    getValue(IQS9151_SETTINGS_SCHEMA.find((i) => i.key === "ptr_cursor_accel_max_pct")!),
  );
  const accelMinSpeed = Number(
    getValue(IQS9151_SETTINGS_SCHEMA.find((i) => i.key === "ptr_cursor_accel_min_speed")!),
  );
  const accelMaxSpeed = Number(
    getValue(IQS9151_SETTINGS_SCHEMA.find((i) => i.key === "ptr_cursor_accel_max_speed")!),
  );
  const hasAccelSupport =
    demoMode || Boolean(currentEntries["ptr_cursor_accel_enable"]);

  return (
    <div className="workspace">
      <section className="toolbar card">
        <div className="toolbar-top">
          <div className="device-pill">
            <span
              className={`dot ${
                demoMode ? "dot-demo" : isLocked ? "dot-locked" : "dot-live"
              }`}
            />
            <strong>{deviceName || (demoMode ? "IQS9151 Keyboard (Demo)" : "Connected Device")}</strong>
            {!demoMode && lockState === "locked" && (
              <span className="lock-pill lock-pill-locked">
                {lang === "ja" ? "🔒 ロック中（閲覧専用）" : "🔒 Locked (Read-Only)"}
              </span>
            )}
            {!demoMode && lockState === "unlocked" && (
              <span className="lock-pill lock-pill-unlocked">
                {lang === "ja" ? "🔓 編集可能" : "🔓 Unlocked"}
              </span>
            )}
            {!demoMode && lockState === "unknown" && (
              <span className="lock-pill lock-pill-checking">
                {lang === "ja" ? "ロック状態を確認中..." : "Checking lock state..."}
              </span>
            )}
            {!hasMultipleSides && sources.length === 1 && sources[0] !== SOURCE_CENTRAL && (
              <span className="sync-tag">{sourceDisplayName(sources[0], lang)}</span>
            )}
            {pendingCount > 0 && (
              <span className="sync-tag">{lang === "ja" ? "送信中..." : "Syncing..."}</span>
            )}
          </div>

          {hasMultipleSides && (
            <div className="side-switcher" role="group" aria-label="Target node">
              <button
                type="button"
                className={`side-btn ${effectiveTarget === SOURCE_ALL ? "active" : ""}`}
                data-testid="source-btn-all"
                onClick={() => setSelectedSource(SOURCE_ALL)}
              >
                {sourceDisplayName(SOURCE_ALL, lang)}
              </button>
              {sources.map((src) => (
                <button
                  key={src}
                  type="button"
                  className={`side-btn ${effectiveTarget === src ? "active" : ""}`}
                  data-testid={`source-btn-${src}`}
                  onClick={() => setSelectedSource(src)}
                >
                  {sourceDisplayName(src, lang)}
                  {hasUnsavedForSource(src) && <span className="unsaved-dot" />}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="toolbar-actions">
          <button
            type="button"
            className={`btn ${unsavedAny && canEdit ? "btn-primary pulse" : "btn-primary"}`}
            data-testid="btn-save"
            disabled={isLoading || isMutating || !canEdit}
            onClick={() => void saveAll(effectiveTarget)}
          >
            {lang === "ja" ? "Flash へ保存 (Save)" : "Save to Flash"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            data-testid="btn-discard"
            disabled={isLoading || isMutating || !canEdit || !unsavedAny}
            onClick={() => void discardAll(effectiveTarget)}
          >
            {lang === "ja" ? "変更を破棄" : "Discard"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            data-testid="btn-reload"
            disabled={isLoading || isMutating}
            onClick={() => void loadSettings({ discoverNodes: true })}
          >
            {lang === "ja" ? "再読込" : "Reload"}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid="btn-reset"
            disabled={isLoading || isMutating || !canEdit}
            onClick={() => {
              const targetLabel = sourceDisplayName(effectiveTarget, lang);
              const ok = window.confirm(
                lang === "ja"
                  ? `${targetLabel} のトラックパッド設定をすべて初期値に戻しますか？`
                  : `Reset all trackpad settings on ${targetLabel} to firmware defaults?`,
              );
              if (ok) void resetAll(effectiveTarget);
            }}
          >
            {lang === "ja" ? "初期化 (Reset)" : "Reset Defaults"}
          </button>
          <div className="toolbar-spacer" />
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="btn-export"
            onClick={handleExport}
          >
            {lang === "ja" ? "JSON 出力" : "Export JSON"}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="btn-import"
            disabled={isLoading || isMutating || !canEdit}
            onClick={() => fileInputRef.current?.click()}
          >
            {lang === "ja" ? "JSON 読込" : "Import JSON"}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            data-testid="input-import-file"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportFile(f);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="btn-disconnect"
            onClick={onDisconnect}
          >
            {lang === "ja" ? "切断" : "Disconnect"}
          </button>
        </div>

        {!isLocked && (
          <p className="ram-hint">
            {lang === "ja"
              ? "スライダーやスイッチを動かすと即座に RAM へ反映され実機で試せます。設定を電源オフ後も保持するには「Flash へ保存」を押してください。"
              : "Changes apply immediately to RAM for live testing. Click Save to Flash to persist across reboots."}
          </p>
        )}

        {error && <div className="alert alert-error" data-testid="workspace-error">{error}</div>}
        {statusMessage && !error && (
          <div className="alert alert-ok" data-testid="workspace-status">{statusMessage}</div>
        )}
        {(isLoading || isMutating) && loadProgress && loadProgress.total > 0 && (
          <div className="load-progress" role="status" aria-live="polite">
            <div className="load-progress-meta">
              <span>
                {lang === "ja"
                  ? "キーボードから設定を読み込み中..."
                  : "Loading settings from keyboard..."}
              </span>
              <span>
                {Math.min(loadProgress.received, loadProgress.total)} / {loadProgress.total}
              </span>
            </div>
            <div className="load-progress-track">
              <div
                className="load-progress-fill"
                style={{
                  width: `${Math.min(100, Math.round((loadProgress.received / loadProgress.total) * 100))}%`,
                }}
              />
            </div>
          </div>
        )}
      </section>

      {isLocked && (
        <section className="lock-banner" role="alert" aria-live="polite" data-testid="lock-banner">
          <div className="lock-banner-body">
            <div className="lock-banner-title">
              {lang === "ja"
                ? "🔒 キーボードがロックされています（閲覧専用）"
                : "🔒 Keyboard is Locked (Read-Only)"}
            </div>
            <p className="lock-banner-text">
              {lang === "ja"
                ? "現在の設定値を確認できますが、変更・保存するにはキーボードの Studio Unlock キー（&studio_unlock）を押してください。解除されると自動的に編集可能になります。"
                : "You can inspect current values, but editing and saving are disabled while locked. Press your keyboard's Studio Unlock key (&studio_unlock) to unlock automatically."}
            </p>
            {unsavedAnyNode && (
              <p className="lock-banner-sub">
                {lang === "ja"
                  ? "※ 未保存の変更はキーボードの RAM に保持されています。再度 Studio Unlock キーを押すと編集・Flash への保存を再開できます。"
                  : "* Unsaved changes are still held in keyboard RAM. Press Studio Unlock again to resume editing or save to Flash."}
              </p>
            )}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm lock-banner-action"
            disabled={isCheckingLock}
            onClick={() => void refreshLockState()}
          >
            {isCheckingLock
              ? lang === "ja"
                ? "確認中..."
                : "Checking..."
              : lang === "ja"
                ? "状態を再確認"
                : "Check Status"}
          </button>
        </section>
      )}

      <nav className="tab-bar" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "pointer"}
          className={`tab-btn ${activeTab === "pointer" ? "active" : ""}`}
          data-testid="tab-pointer"
          onClick={() => setActiveTab("pointer")}
        >
          {lang === "ja" ? "ポインター・回転" : "Pointer & Rotation"}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "inertia"}
          className={`tab-btn ${activeTab === "inertia" ? "active" : ""}`}
          data-testid="tab-inertia"
          onClick={() => setActiveTab("inertia")}
        >
          {lang === "ja" ? "慣性 (Inertia)" : "Inertia"}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "gestures"}
          className={`tab-btn ${activeTab === "gestures" ? "active" : ""}`}
          data-testid="tab-gestures"
          onClick={() => setActiveTab("gestures")}
        >
          {lang === "ja" ? "ジェスチャー (1F/2F/3F)" : "Gestures (1F/2F/3F)"}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "testpad"}
          className={`tab-btn ${activeTab === "testpad" ? "active" : ""}`}
          data-testid="tab-testpad"
          onClick={() => setActiveTab("testpad")}
        >
          {lang === "ja" ? "テストパッド" : "Test Pad"}
        </button>
      </nav>

      {isLoading && Object.keys(valuesBySource).length === 0 ? (
        <section className="card loading-card">
          <p>{lang === "ja" ? "キーボードからトラックパッド設定を読み込んでいます..." : "Loading trackpad settings from keyboard..."}</p>
        </section>
      ) : (
        <>
          {activeTab === "pointer" && (
            <div className="stack-cards">
              <section className="card">
                <div className="pointer-hero">
                  <div>
                    <h2>{lang === "ja" ? "カーソル・スクロール・回転設定" : "Pointer, Scroll & Orientation"}</h2>
                    <p className="muted">
                      {lang === "ja"
                        ? "左右それぞれのトラックパッドの感度、傾き補正、スクロール方向を調整します。"
                        : "Tune sensitivity, rotation angle, and axis inversion independently or together."}
                    </p>
                    <div className="preset-pills">
                      {[0, 90, 180, -90, 15, -15].map((angle) => (
                        <button
                          key={angle}
                          type="button"
                          className={`pill-btn ${rotationValue === angle ? "active" : ""}`}
                          disabled={editDisabled}
                          onClick={() =>
                            updateSetting("ptr_rotation_deg", angle, effectiveTarget, true)
                          }
                        >
                          {angle > 0 ? `+${angle}°` : `${angle}°`}
                        </button>
                      ))}
                    </div>
                  </div>
                  <RotationCompass deg={rotationValue} />
                </div>

                <div className="settings-list">
                  {renderSectionItems(sectionsMap.pointer)}
                </div>
              </section>

              <section className="card">
                <div className="pointer-hero">
                  <div>
                    <h2>{lang === "ja" ? "1本指 カーソル加速度（ポインター加速）" : "Single-Finger Cursor Acceleration"}</h2>
                    <p className="muted">
                      {lang === "ja"
                        ? "指の速さに応じて倍率を滑らかに変化させ、ゆっくり動かしたときの精密操作と素早い長距離移動を両立します。"
                        : "Smoothly scale 1F cursor gain by finger speed for both slow precision and rapid screen traversal."}
                    </p>
                    {!hasAccelSupport && (
                      <p className="legacy-note">
                        {lang === "ja"
                          ? "※ 接続中のファームウェアはカーソル加速度に未対応です（最新版へ更新すると有効になります）。"
                          : "* Connected firmware does not support cursor acceleration (update firmware to enable)."}
                      </p>
                    )}
                  </div>
                  <AccelCurveGraph
                    enabled={accelEnabled && hasAccelSupport}
                    minPct={accelMinPct}
                    maxPct={accelMaxPct}
                    minSpeed={accelMinSpeed}
                    maxSpeed={accelMaxSpeed}
                    lang={lang}
                  />
                </div>

                <div className="settings-list">
                  {renderSectionItems(
                    sectionsMap.pointer_accel.filter((item) => !item.advanced),
                  )}
                </div>
                <details className="advanced-details">
                  <summary>
                    {lang === "ja"
                      ? "詳細しきい速度設定（カーソル加速度・2項目）"
                      : "Advanced Speed Thresholds (Cursor Acceleration — 2 items)"}
                  </summary>
                  <div className="settings-list">
                    {renderSectionItems(
                      sectionsMap.pointer_accel.filter((item) => item.advanced),
                    )}
                  </div>
                </details>
              </section>
            </div>
          )}

          {activeTab === "inertia" && (
            <div className="stack-cards">
              <section className="card">
                <h2>{lang === "ja" ? "1本指 カーソル慣性" : "Single-Finger Cursor Inertia"}</h2>
                <div className="settings-list">
                  {renderSectionItems(
                    sectionsMap.inertia_cursor.filter((item) => !item.advanced),
                  )}
                </div>
                <details className="advanced-details">
                  <summary>
                    {lang === "ja"
                      ? "詳細ゲート設定（カーソル慣性・4項目）"
                      : "Advanced Gate Tuning (Cursor Inertia — 4 items)"}
                  </summary>
                  <div className="settings-list">
                    {renderSectionItems(
                      sectionsMap.inertia_cursor.filter((item) => item.advanced),
                    )}
                  </div>
                </details>
              </section>

              <section className="card">
                <h2>{lang === "ja" ? "2本指 スクロール慣性" : "Two-Finger Scroll Inertia"}</h2>
                <div className="settings-list">
                  {renderSectionItems(
                    sectionsMap.inertia_scroll.filter((item) => !item.advanced),
                  )}
                </div>
                <details className="advanced-details">
                  <summary>
                    {lang === "ja"
                      ? "詳細ゲート設定（スクロール慣性・4項目）"
                      : "Advanced Gate Tuning (Scroll Inertia — 4 items)"}
                  </summary>
                  <div className="settings-list">
                    {renderSectionItems(
                      sectionsMap.inertia_scroll.filter((item) => item.advanced),
                    )}
                  </div>
                </details>
              </section>
            </div>
          )}

          {activeTab === "gestures" && (
            <div className="stack-cards">
              <section className="card">
                <h2>{lang === "ja" ? "1本指ジェスチャー（MB1: 左クリック / TapDrag）" : "1-Finger Gestures (MB1 / TapDrag)"}</h2>
                <div className="settings-list">
                  {renderSectionItems(sectionsMap.gesture_1f)}
                </div>
              </section>

              <section className="card">
                <h2>{lang === "ja" ? "2本指タップ（MB2: 右クリック / TapDrag）" : "2-Finger Tap (MB2 / TapDrag)"}</h2>
                <div className="settings-list">
                  {renderSectionItems(sectionsMap.gesture_2f_tap)}
                </div>
              </section>

              <section className="card">
                <h2>{lang === "ja" ? "2本指スクロール" : "2-Finger Scroll"}</h2>
                <div className="settings-list">
                  {renderSectionItems(sectionsMap.gesture_2f_scroll)}
                </div>
              </section>

              <section className="card">
                <h2>{lang === "ja" ? "2本指ピンチ（ZMOD + ホイール）" : "2-Finger Pinch (ZMOD + Wheel)"}</h2>
                <div className="settings-list">
                  {renderSectionItems(sectionsMap.gesture_2f_pinch)}
                </div>
              </section>

              <section className="card">
                <h2>{lang === "ja" ? "3本指ジェスチャー（MB3: 中クリック / スワイプ MB4〜7）" : "3-Finger Gestures (MB3 / Swipe MB4-7)"}</h2>
                <div className="settings-list">
                  {renderSectionItems(sectionsMap.gesture_3f)}
                </div>
              </section>
            </div>
          )}

          {activeTab === "testpad" && <TestPad lang={lang} />}
        </>
      )}
    </div>
  );
}

interface AppHeaderProps {
  lang: Lang;
  isLiveConnected: boolean;
  onDisconnect?: () => void;
  onToggleLang: () => void;
}

function AppHeader({ lang, isLiveConnected, onDisconnect, onToggleLang }: AppHeaderProps) {
  const handleDyaStudioClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isLiveConnected) return;
    const ok = window.confirm(
      lang === "ja"
        ? "現在キーボードに接続中です。DYA Studio とは同時使用できないため、切断してから DYA Studio を開きますか？"
        : "A keyboard is currently connected. Since this tool cannot be used simultaneously with DYA Studio, disconnect first and open DYA Studio?",
    );
    if (!ok) {
      e.preventDefault();
      return;
    }
    onDisconnect?.();
  };

  return (
    <header className="app-header">
      <div className="brand">
        <div className="brand-badge">IQS9151</div>
        <div>
          <h1>IQS9151 Trackpad Studio</h1>
          <p className="brand-sub">
            {lang === "ja"
              ? "IQS9151 / ZMK トラックパッド専用コンフィグ Web UI"
              : "Dedicated Trackpad Configuration Studio for IQS9151 & ZMK"}
          </p>
        </div>
      </div>
      <div className="header-controls">
        <a
          className="btn btn-ghost btn-sm"
          href="https://studio.dya.cormoran.works/"
          target="_blank"
          rel="noopener noreferrer"
          title={
            lang === "ja"
              ? "DYA Studio とは同時接続できません（使用前に切断してください）"
              : "Cannot be connected simultaneously with DYA Studio (disconnect before use)"
          }
          onClick={handleDyaStudioClick}
        >
          DYA Studio ↗
        </a>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onToggleLang}
        >
          {lang === "ja" ? "EN" : "日本語"}
        </button>
      </div>
    </header>
  );
}

export function App() {
  const [lang, setLang] = useState<Lang>(detectInitialLang);
  const [demoMode, setDemoMode] = useState(false);
  const connectionCtx = useTrackpadConnection();
  const { state, isConnected, connect, cancelConnect, disconnect } = connectionCtx;
  const { isLoading, connectingMethod, isDisconnecting, error, deviceInfo } = state;

  // Optional auto-connect when launched with a local WebSocket bridge (`?wsBridge=...&autoConnect=serial|gatt`).
  const autoConnectRanRef = useRef(false);
  useEffect(() => {
    if (autoConnectRanRef.current) return;
    if (!resolveLocalWsBridgeUrl()) return;
    const params = new URLSearchParams(window.location.search);
    const auto = params.get("autoConnect");
    if (auto === "serial" || auto === "gatt") {
      autoConnectRanRef.current = true;
      void connect(auto);
    }
  }, [connect]);

  const toggleLang = () =>
    setLang((prev) => {
      const next: Lang = prev === "ja" ? "en" : "ja";
      try {
        window.sessionStorage.setItem(LANG_STORAGE_KEY, next);
      } catch {
        // Ignore storage access failures
      }
      return next;
    });

  const handleDisconnect = async () => {
    const disconnectedKind = await disconnect();
    // On Chromium/Windows (WinRT), BluetoothDeviceWinrt::DisconnectGatt() clears
    // discovered GATT services without resetting gatt_session_, causing subsequent
    // getPrimaryService() calls in the same tab to hang forever until the frame's
    // WebBluetoothServiceImpl releases the adapter on reload.
    if (disconnectedKind === "gatt") {
      try {
        window.sessionStorage.setItem(LANG_STORAGE_KEY, lang);
      } catch {
        // Ignore storage access failures
      }
      window.location.reload();
    }
  };

  if (demoMode) {
    return (
      <div className="app-shell">
        <AppHeader lang={lang} isLiveConnected={false} onToggleLang={toggleLang} />
        <main className="app-main">
          <StudioWorkspace
            demoMode
            lang={lang}
            deviceName="IQS9151 Keyboard (Demo)"
            onDisconnect={() => setDemoMode(false)}
          />
        </main>
      </div>
    );
  }

  const busy = isLoading || isDisconnecting;

  return (
    <TrackpadConnectionContext.Provider value={connectionCtx}>
      {!isConnected ? (
        <div className="app-shell">
          <AppHeader lang={lang} isLiveConnected={false} onToggleLang={toggleLang} />
          <main className="app-main">
            <section className="connect-card card">
              <h2>
                {lang === "ja" ? "キーボードへ接続" : "Connect Your Keyboard"}
              </h2>
              <p className="muted">
                {lang === "ja"
                  ? "USB または Bluetooth（BLE）でキーボードへ接続し、トラックパッドの感度・回転・慣性・ジェスチャーをリアルタイムに調整できます（スプリット構成では複数ノードの個別／連動設定に対応）。"
                  : "Connect via USB or Bluetooth (BLE) to tune trackpad sensitivity, rotation, inertia, and multi-finger gestures in real time (supports individual and synced configuration across split nodes)."}
              </p>

              {error && (
                <div className="alert alert-error connect-error">
                  <div>{error}</div>
                  <div className="alert-hint">
                    {lang === "ja"
                      ? "※ DYA Studio などの他タブ・アプリがキーボードに接続中の場合、ポート競合により接続できません。先に切断またはタブを閉じてから再試行してください。"
                      : "* If DYA Studio or another tab/app is connected to the keyboard, a port conflict will prevent connection. Disconnect or close it first, then retry."}
                  </div>
                  {error.includes("getPrimaryService") && (
                    <div style={{ marginTop: "8px" }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => window.location.reload()}
                      >
                        {lang === "ja"
                          ? "ページを再読込して BLE をリセット"
                          : "Reload Page to Reset BLE"}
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
                  disabled={busy}
                  onClick={() => void connect("serial")}
                >
                  {isDisconnecting
                    ? lang === "ja"
                      ? "切断中..."
                      : "Disconnecting..."
                    : isLoading && connectingMethod === "serial"
                      ? lang === "ja"
                        ? "USB 接続中..."
                        : "Connecting via USB..."
                      : lang === "ja"
                        ? "USB (Serial) で接続"
                        : "Connect via USB"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-lg"
                  data-testid="btn-connect-gatt"
                  disabled={busy}
                  onClick={() => void connect("gatt")}
                >
                  {isLoading && connectingMethod === "gatt"
                    ? lang === "ja"
                      ? "BLE 接続中..."
                      : "Connecting via BLE..."
                    : lang === "ja"
                      ? "Bluetooth (BLE) で接続"
                      : "Connect via Bluetooth"}
                </button>
                {isLoading ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-lg"
                    data-testid="btn-cancel-connect"
                    onClick={cancelConnect}
                  >
                    {lang === "ja" ? "キャンセル" : "Cancel"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost btn-lg"
                    data-testid="btn-demo-mode"
                    disabled={busy}
                    onClick={() => setDemoMode(true)}
                  >
                    {lang === "ja" ? "デモモードで試す" : "Try Demo Mode"}
                  </button>
                )}
              </div>

              <div className="connect-tip">
                <div className="connect-tip-title">
                  <strong>{lang === "ja" ? "ヒント:" : "Tips:"}</strong>
                </div>
                <ul className="connect-tip-list">
                  <li>
                    {lang === "ja"
                      ? "BLE 経由で接続する場合は接続前に、USB 経由で接続する場合は設定を変更する前に、キーボードの Studio Unlock キー（&studio_unlock）を押してください。Chrome / Edge 推奨。"
                      : "Press your keyboard's Studio Unlock key (&studio_unlock) before connecting via BLE, or before editing settings over USB. Chrome or Edge is recommended."}
                  </li>
                  <li>
                    {lang === "ja"
                      ? "DYA Studio（および ZMK Studio・シリアルモニタ等の他ツール）とはポートが競合するため同時使用できません。接続前に DYA Studio 側で切断するか、タブを閉じてから接続してください。"
                      : "This tool cannot be used simultaneously with DYA Studio (or other tools such as ZMK Studio or serial monitors) due to port conflicts. Disconnect in DYA Studio or close its tab before connecting."}
                  </li>
                </ul>
              </div>
            </section>
          </main>
        </div>
      ) : (
        <div className="app-shell">
          <AppHeader
            lang={lang}
            isLiveConnected
            onDisconnect={() => void handleDisconnect()}
            onToggleLang={toggleLang}
          />
          <main className="app-main">
            <StudioWorkspace
              demoMode={false}
              lang={lang}
              deviceName={deviceInfo?.name}
              onDisconnect={() => void handleDisconnect()}
            />
          </main>
        </div>
      )}
    </TrackpadConnectionContext.Provider>
  );
}

export default App;
