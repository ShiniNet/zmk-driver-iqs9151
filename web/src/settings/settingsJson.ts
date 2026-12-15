import {
  IQS9151_SUBSYSTEM_ID,
  SCHEMA_BY_KEY,
  type Lang,
} from "../settingsSchema";
import type { ImportTask, SourceValuesMap } from "./types";

export interface ParsedImportDiff {
  tasks: ImportTask[];
}

export function parseAndDiffImportJson(
  jsonText: string,
  currentValues: SourceValuesMap,
  lang: Lang,
): ParsedImportDiff {
  const parsed = JSON.parse(jsonText) as {
    subsystem?: string;
    sides?: Record<string, Record<string, unknown>>;
  };
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !parsed.sides ||
    typeof parsed.sides !== "object"
  ) {
    throw new Error(
      lang === "ja"
        ? "IQS9151 設定 JSON の形式が正しくありません。"
        : "Invalid IQS9151 settings JSON format.",
    );
  }
  if (parsed.subsystem && parsed.subsystem !== IQS9151_SUBSYSTEM_ID) {
    throw new Error(
      lang === "ja"
        ? `対象外のサブシステム JSON です（${parsed.subsystem}）。`
        : `Unsupported subsystem in JSON (${parsed.subsystem}).`,
    );
  }

  const tasks: ImportTask[] = [];
  let matchedAnySide = false;

  for (const [srcStr, map] of Object.entries(parsed.sides)) {
    const src = Number(srcStr);
    if (!Number.isInteger(src) || !currentValues[src] || !map || typeof map !== "object") {
      continue;
    }
    matchedAnySide = true;
    for (const [key, rawVal] of Object.entries(map)) {
      const schema = SCHEMA_BY_KEY[key];
      if (!schema) continue;

      let normalized: boolean | number;
      if (schema.type === "bool") {
        if (typeof rawVal !== "boolean") continue;
        normalized = rawVal;
      } else {
        if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) continue;
        const rounded = Math.round(rawVal);
        normalized = Math.min(schema.max ?? rounded, Math.max(schema.min ?? rounded, rounded));
      }

      const currentVal = currentValues[src]?.[key]?.value;
      if (currentVal === normalized) {
        continue;
      }
      tasks.push({ src, key, value: normalized });
    }
  }

  if (!matchedAnySide) {
    throw new Error(
      lang === "ja"
        ? "接続中のノードに対応する設定が JSON 内に見つかりませんでした。"
        : "No settings in the JSON matched the currently connected nodes.",
    );
  }

  tasks.sort((a, b) => a.src - b.src);
  return { tasks };
}

export function serializeExportJson(valuesBySource: SourceValuesMap): string {
  const sides: Record<string, Record<string, boolean | number>> = {};
  for (const [srcStr, entries] of Object.entries(valuesBySource)) {
    sides[srcStr] = {};
    for (const [key, entry] of Object.entries(entries)) {
      sides[srcStr][key] = entry.value;
    }
  }
  return JSON.stringify(
    {
      subsystem: IQS9151_SUBSYSTEM_ID,
      exportedAt: new Date().toISOString(),
      sides,
    },
    null,
    2,
  );
}
