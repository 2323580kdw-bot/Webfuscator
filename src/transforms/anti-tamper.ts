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

/** Returns false for empty or comment-only Luau source. */
export function hasExecutableCode(source: string): boolean {
  const tokens = tokenize(source) as PositionedToken[];
  return findFirstCodeOffset(source, tokens) !== null;
}

/**
 * Builds guarded runtime probes.
 *
 * The optional debug APIs are invoked only inside pcall. When debug.getinfo can
 * inspect a function, a Lua implementation of an API is treated as a possible
 * wrapper. This is a heuristic: legitimate Lua implementations can look the
 * same, and native hook mechanisms may not be visible through debug metadata.
 */
function buildRuntimeDiagnostics(
  nextName: () => string,
  antiTamperEnabled: boolean,
  hookDetectionEnabled: boolean
): string {
  const environmentName = nextName();
  const debugLibraryName = nextName();
  const maskName = nextName();
  const tostringName = nextName();
  const tostringOkName = nextName();
  const tostringValueName = nextName();
  const checkOkName = nextName();
  const detectedMaskName = nextName();
  const probeName = nextName();
  const probeValueName = nextName();
  const getInfoName = nextName();

  const debugApis = [
    "gethook",
    "getinfo",
    "getconstant",
    "getprotos",
    "getconstants",
    "dump"
  ];

  const apiChecks = hookDetectionEnabled
    ? debugApis.map((api, index) => {
        const functionName = nextName();
        const callOkName = nextName();
        const infoOkName = nextName();
        const infoValueName = nextName();
        const args =
          api === "gethook"
            ? ""
            : api === "getinfo"
              ? probeName + ',"S"'
              : api === "getconstant"
                ? probeName + ",1"
                : probeName;

        return (
          "local " + functionName + "=" + debugLibraryName + "." + api + "; " +
          'if type(' + functionName + ')=="function" then ' +
          "local " + callOkName + "=pcall(" + functionName +
          (args ? "," + args : "") + "); " +
          'if type(' + getInfoName + ')=="function" then ' +
          "local " + infoOkName + "," + infoValueName + "=pcall(" +
          getInfoName + "," + functionName + ',"S"); ' +
          "if " + infoOkName + ' and type(' + infoValueName +
          ')=="table" and ' + infoValueName + '.what=="Lua" then ' +
          maskName + "=" + maskName + "+" + (1 << index) + "; end; end; " +
          "end; "
        );
      }).join("")
    : "";

  const globalChecks = hookDetectionEnabled
    ? (() => {
        const getfenvInfoOk = nextName();
        const getfenvInfo = nextName();
        const tostringInfoOk = nextName();
        const tostringInfo = nextName();
        return (
          'if type(' + getInfoName + ')=="function" then ' +
          'if type(getfenv)=="function" then local ' + getfenvInfoOk + "," +
          getfenvInfo + "=pcall(" + getInfoName +
          ',getfenv,"S"); if ' + getfenvInfoOk + ' and type(' + getfenvInfo +
          ')=="table" and ' + getfenvInfo + '.what=="Lua" then ' +
          maskName + "=" + maskName + "+64; end; end; " +
          'if type(' + tostringName + ')=="function" then local ' +
          tostringInfoOk + "," + tostringInfo + "=pcall(" + getInfoName +
          "," + tostringName + ',"S"); if ' + tostringInfoOk + ' and type(' +
          tostringInfo + ')=="table" and ' + tostringInfo +
          '.what=="Lua" then ' + maskName + "=" + maskName + "+128; end; end; end; "
        );
      })()
    : "";

  const environmentProbe =
    "local " + environmentName +
    '=(type(getfenv)=="function" and getfenv()) or _G; ' +
    "local " + debugLibraryName + "=(type(" + environmentName +
    ')=="table" and ' + environmentName + ".debug) or debug; " +
    "local " + maskName + "=0; " +
    "local function " + probeName + "() local " + probeValueName +
    '="runtime-probe"; return ' + probeValueName + " end; " +
    "local " + getInfoName + "=(type(" + debugLibraryName +
    ')=="table" and ' + debugLibraryName + ".getinfo) or nil; ";

  const tostringProbe =
    "local " + tostringName + "=(type(" + environmentName +
    ')=="table" and ' + environmentName + ".tostring) or tostring; " +
    "local " + tostringOkName + "," + tostringValueName +
    "=pcall(" + tostringName + ',{}); ' +
    (antiTamperEnabled
      ? "if not " + tostringOkName + ' or type(' + tostringValueName +
        ')~="string" then ' + maskName + "=" + maskName + "+512; end; "
      : "");

  return (
    "do local " + checkOkName + "," + detectedMaskName + "=pcall(function() " +
    environmentProbe +
    tostringProbe +
    (hookDetectionEnabled ? apiChecks + globalChecks : "") +
    "return " + maskName + " end); " +
    "if not " + checkOkName + ' or type(' + detectedMaskName +
    ')~="number" or ' + detectedMaskName +
    '~=0 then error("VM: runtime integrity check failed",0); end; end;'
  );
}

/**
 * Inserts a runtime guard before the first executable statement.
 * The engine applies this to the final returned-function wrapper, so the guard
 * runs when the generated chunk is loaded rather than when its returned
 * function is later invoked.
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

  const guard = buildRuntimeDiagnostics(
    nextName,
    antiTamperEnabled,
    hookDetectionEnabled
  );

  return {
    code: source.slice(0, insertionOffset) + guard + "\n" + source.slice(insertionOffset),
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
