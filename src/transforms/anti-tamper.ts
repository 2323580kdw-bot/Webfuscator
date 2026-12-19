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
 * Inserts one shared runtime guard. These checks are heuristics, not trusted
 * attestation. Debug API checks are grouped with Anti-Tamper because their
 * availability varies by Luau environment. No debugger, inspection tool, or
 * runtime API is disabled or modified.
 */
export function injectRuntimeProtectionGuard(
  source: string,
  seed: number,
  options: RuntimeProtectionOptions = {}
): RuntimeProtectionResult {
  const antiTamperEnabled = options.antiTamper === true;
  const hookDetectionEnabled = options.hookDetection === true;

  if (!antiTamperEnabled && !hookDetectionEnabled) {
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

  const [
    typeName, typeofName, pcallName, printName, gameName, workspaceName,
    taskName, stringName, tableName, mathName, getfenvName, globalName,
    hasIndicatorName, foundName, probeOkName, probeEnvName,
    secondProbeOkName, secondProbeEnvName, coreOkName, coreValidName,
    debugLibName, tostringName, debugDetectedName, debugTableName,
    getHookName, hookOkName, hookValueName, getInfoName,
    infoOkName, infoValueName, infoProbeName, tostringOkName,
    tostringValueName
  ] = Array.from({ length: 33 }, () => nextName());

  const capturedNames = [
    typeName, typeofName, pcallName, printName, gameName, workspaceName,
    taskName, stringName, tableName, mathName, getfenvName, globalName
  ];
  const capturedValues = [
    "type", "typeof", "pcall", "print", "game", "workspace",
    "task", "string", "table", "math", "getfenv", "_G"
  ];

  if (antiTamperEnabled) {
    capturedNames.push(debugLibName, tostringName);
    capturedValues.push("debug", "tostring");
  }

  const parts: string[] = [
    "do local " + capturedNames.join(",") + " = " + capturedValues.join(",") + "; "
  ];

  if (antiTamperEnabled) {
    const checks = [
      typeName + "(" + typeName + ') == "function"',
      typeName + "(" + typeofName + ') == "function"',
      typeName + "(" + pcallName + ') == "function"',
      typeName + "(" + printName + ') == "function"',
      typeofName + "(" + gameName + ') == "Instance"',
      typeofName + "(" + workspaceName + ') == "Instance"',
      typeName + "(" + taskName + ') == "table"',
      typeName + "(" + stringName + ') == "table"',
      typeName + "(" + tableName + ') == "table"',
      typeName + "(" + mathName + ') == "table"',
      typeName + "(" + taskName + '.wait) == "function"',
      typeName + "(" + stringName + '.char) == "function"',
      typeName + "(" + tableName + '.insert) == "function"',
      typeName + "(" + mathName + '.floor) == "function"',
      typeofName + "(" + gameName + ':GetService("RunService")) == "Instance"'
    ].join(" and ");

    parts.push(
      "local " + coreOkName + "," + coreValidName + " = " +
      pcallName + "(function() return " + checks + " end); " +
      "if not " + coreOkName + " or not " + coreValidName + " then " +
      pcallName + "(" + printName + ',"Nice try."); return end; '
    );
  }

  if (hookDetectionEnabled) {
    const indicators = [
      "getgenv", "hookfunction", "hookmetamethod",
      "getrawmetatable", "newcclosure", "checkcaller"
    ];
    const probe = indicators
      .map((name) => probeEnvName + "[" + JSON.stringify(name) + "] ~= nil")
      .join(" or ");

    parts.push(
      "local function " + hasIndicatorName + "(" + probeEnvName + ") " +
      "if " + typeName + "(" + probeEnvName + ') ~= "table" then return false end; ' +
      "return " + probe + " end; " +
      "local " + foundName + " = " + hasIndicatorName + "(" + globalName + "); " +
      "if " + typeName + "(" + getfenvName + ') == "function" then ' +
      "local " + probeOkName + "," + probeEnvName + " = " +
      pcallName + "(" + getfenvName + ",0); " +
      "if " + probeOkName + " and " + hasIndicatorName + "(" + probeEnvName + ") then " +
      foundName + " = true end; " +
      "local " + secondProbeOkName + "," + secondProbeEnvName + " = " +
      pcallName + "(" + getfenvName + ",1); " +
      "if " + secondProbeOkName + " and " + hasIndicatorName + "(" + secondProbeEnvName + ") then " +
      foundName + " = true end; end; " +
      "if " + foundName + " then " + pcallName + "(" + printName +
      ',"Nice try."); return end; '
    );
  }

  if (antiTamperEnabled) {
    const analysisApiChecks = [
      "getconstant", "getprotos", "getconstants", "dump"
    ]
      .map((name) => typeName + "(" + debugTableName + "." + name + ') == "function"')
      .join(" or ");

    parts.push(
      "local " + debugDetectedName + " = false; " +
      "local " + debugTableName + " = " + debugLibName + "; " +
      "if " + typeName + "(" + debugTableName + ') == "table" then ' +
      "local " + getHookName + " = " + debugTableName + ".gethook; " +
      "if " + typeName + "(" + getHookName + ') == "function" then ' +
      "local " + hookOkName + "," + hookValueName + " = " + pcallName + "(" + getHookName + "); " +
      "if " + hookOkName + " and " + hookValueName + " then " + debugDetectedName + " = true end; end; " +
      "local " + getInfoName + " = " + debugTableName + ".getinfo; " +
      "if " + typeName + "(" + getInfoName + ') == "function" then ' +
      "local function " + infoProbeName + "() end; " +
      "local " + infoOkName + "," + infoValueName + " = " +
      pcallName + "(" + getInfoName + "," + infoProbeName + ',"s"); ' +
      "if " + infoOkName + " and " + typeName + "(" + infoValueName + ') ~= "table" then ' +
      debugDetectedName + " = true end; end; " +
      "if " + analysisApiChecks + " then " + debugDetectedName + " = true end; end; " +
      "local " + tostringOkName + "," + tostringValueName + " = " +
      pcallName + "(" + tostringName + ",{}); " +
      "if not " + tostringOkName + " or " + typeName + "(" + tostringValueName +
      ') ~= "string" then ' + debugDetectedName + " = true end; " +
      "if " + debugDetectedName + " then " + pcallName + "(" + printName +
      ',"Nice try."); return end; '
    );
  }

  parts.push("end;");
  const guard = parts.join("");

  return {
    code: source.slice(0, insertionOffset) + guard + source.slice(insertionOffset),
    applied: true,
    antiTamperApplied: antiTamperEnabled,
    hookDetectionApplied: hookDetectionEnabled,
    debugDetectionApplied: antiTamperEnabled
  };
}

// Keep the old single-check API available to existing imports.
export function injectAntiTamperGuard(source: string, seed: number): AntiTamperResult {
  const result = injectRuntimeProtectionGuard(source, seed, {
    antiTamper: true,
    hookDetection: false,
  });
  return { code: result.code, applied: result.antiTamperApplied };
}

export function injectHookDetectionGuard(source: string, seed: number): AntiTamperResult {
  const result = injectRuntimeProtectionGuard(source, seed, {
    antiTamper: false,
    hookDetection: true,
  });
  return { code: result.code, applied: result.hookDetectionApplied };
}
