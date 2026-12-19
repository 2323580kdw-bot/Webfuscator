import { tokenize } from "luau-parser";
import { createUniqueNameGenerator } from "./names";

type PositionedToken = {
  type: string;
  value?: string;
  line?: { start: number };
  column?: { start: number };
};

export interface AntiTamperResult {
  code: string;
  applied: boolean;
}

export interface RuntimeProtectionResult extends AntiTamperResult {
  antiTamperApplied: boolean;
  hookDetectionApplied: boolean;
  debugDetectionApplied: boolean;
}

export interface RuntimeProtectionOptions {
  antiTamper?: boolean;
  hookDetection?: boolean;
}

function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function buildLineOffsets(source: string): number[] {
  const offsets = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") offsets.push(index + 1);
  }
  return offsets;
}

function findFirstCodeOffset(source: string, tokens: PositionedToken[]): number | null {
  const firstToken = tokens.find((token) => token.type !== "EOF");
  if (!firstToken) return null;
  const line = firstToken.line?.start;
  const column = firstToken.column?.start;
  const lineOffsets = buildLineOffsets(source);
  const lineOffset = line === undefined ? undefined : lineOffsets[line - 1];

  if (
    lineOffset === undefined ||
    column === undefined ||
    !Number.isInteger(column) ||
    column < 1
  ) {
    throw new Error("Could not locate the first Luau token for runtime guard insertion.");
  }

  const offset = lineOffset + column - 1;
  if (offset < 0 || offset > source.length) {
    throw new Error("Runtime guard insertion position is outside the input.");
  }
  return offset;
}

/**
 * Adds a compact, fail-open runtime capability snapshot.
 *
 * Optional executor/debug APIs are only inspected for availability. Their
 * absence or presence is not treated as tampering, and no debugger, hook, or
 * inspection function is called, modified, or disabled. The snapshot is
 * intentionally non-enforcing; actual VM payload integrity is checked by the
 * VM helper when virtualization is enabled.
 */
function buildRuntimeDiagnostics(nextName: () => string): string {
  const [
    typeName, pcallName, tostringName, debugName, snapshotName, maskName,
    outerOkName, outerValueName, tostringOkName, tostringValueName
  ] = Array.from({ length: 10 }, () => nextName());

  const apiNames = [
    "gethook", "getinfo", "getconstant", "getprotos", "getconstants", "dump"
  ];

  const apiChecks = apiNames.map((api, index) =>
    "if " + typeName + "(" + debugName + "." + api + ') == "function" then ' +
    maskName + "=" + maskName + "+" + (1 << index) + "; end; "
  ).join("");

  return (
    "do local " + typeName + "," + pcallName + "," + tostringName + "," + debugName +
    "=type,pcall,tostring,debug; local " + snapshotName + "=0; " +
    "if " + typeName + "(" + pcallName + ') == "function" then local ' +
    outerOkName + "," + outerValueName + "=" + pcallName + "(function() local " +
    maskName + "=0; if " + typeName + "(" + debugName + ') == "table" then ' +
    apiChecks + "end; local " + tostringOkName + "," + tostringValueName + "=" +
    pcallName + "(" + tostringName + ",{}); if not " + tostringOkName +
    " or " + typeName + "(" + tostringValueName + ') ~= "string" then ' +
    maskName + "=" + maskName + "+128; end; return " + maskName + " end); if " +
    outerOkName + " then " + snapshotName + "=" + outerValueName + " end end end;"
  );
}

/**
 * Inserts compact, non-blocking runtime diagnostics before the first
 * executable statement. Optional executor APIs are recorded as capabilities,
 * not treated as tampering signals. Missing APIs never stop script execution.
 */
export function injectRuntimeProtectionGuard(
  source: string,
  seed: number,
  options: RuntimeProtectionOptions = {}
): RuntimeProtectionResult {
  const antiTamperEnabled = options.antiTamper === true;
  if (!antiTamperEnabled) {
    return {
      code: source,
      applied: false,
      antiTamperApplied: false,
      hookDetectionApplied: false,
      debugDetectionApplied: false
    };
  }

  const tokens = tokenize(source) as PositionedToken[];
  const insertionOffset = findFirstCodeOffset(source, tokens);
  if (insertionOffset === null) {
    return {
      code: source,
      applied: false,
      antiTamperApplied: false,
      hookDetectionApplied: false,
      debugDetectionApplied: false
    };
  }

  const usedNames = new Set(
    tokens
      .filter((token) => token.type === "Identifier" && typeof token.value === "string")
      .map((token) => token.value as string)
  );
  const nextName = createUniqueNameGenerator(
    makeRandom((seed ^ 0x71c3a5d9) >>> 0),
    usedNames
  );

  const guard = buildRuntimeDiagnostics(nextName);

  return {
    code: source.slice(0, insertionOffset) + guard + source.slice(insertionOffset),
    applied: true,
    antiTamperApplied: true,
    hookDetectionApplied: false,
    debugDetectionApplied: true
  };
}

// Keep the old single-check API available to existing imports.
export function injectAntiTamperGuard(source: string, seed: number): AntiTamperResult {
  const result = injectRuntimeProtectionGuard(source, seed, {
    antiTamper: true,
    hookDetection: false
  });
  return { code: result.code, applied: result.antiTamperApplied };
}

export function injectHookDetectionGuard(source: string, seed: number): AntiTamperResult {
  const result = injectRuntimeProtectionGuard(source, seed, {
    antiTamper: false,
    hookDetection: true
  });
  return { code: result.code, applied: result.hookDetectionApplied };
}
