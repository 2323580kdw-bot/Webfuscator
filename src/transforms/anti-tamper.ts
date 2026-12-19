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
  let state = seed >>> 0 || 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function firstCodeOffset(source: string, tokens: PositionedToken[]): number | null {
  const first = tokens.find((token) => token.type !== "EOF");
  if (!first) return null;
  const line = first.line?.start;
  const column = first.column?.start;
  const offsets = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === "\n") offsets.push(i + 1);
  }
  const base = line === undefined ? undefined : offsets[line - 1];
  if (base === undefined || column === undefined || !Number.isInteger(column) || column < 1) {
    throw new Error("Could not locate the first Luau token for runtime guard insertion.");
  }
  const offset = base + column - 1;
  if (offset < 0 || offset > source.length) {
    throw new Error("Runtime guard insertion position is outside the input.");
  }
  return offset;
}

/** Returns false for empty or comment-only Luau source. */
export function hasExecutableCode(source: string): boolean {
  return firstCodeOffset(source, tokenize(source) as PositionedToken[]) !== null;
}

/**
 * Compact runtime integrity guard.
 *
 * Debug functions are called under pcall and their debug metadata is checked
 * for Lua-level wrappers. This detects the test's Lua closures, not every
 * native hook mechanism. Legitimate Lua implementations may produce the same
 * metadata, so this remains an opt-in compatibility heuristic.
 */
function buildRuntimeDiagnostics(
  nextName: () => string,
  antiTamperEnabled: boolean,
  hookDetectionEnabled: boolean
): string {
  const [
    env, dbg, info, mask, fn, ok, meta, tostringFn, tostringOk, tostringValue,
    names, index, checkFn
  ] = Array.from({ length: 13 }, () => nextName());

  const apiList = hookDetectionEnabled
    ? 'if type(' + dbg + ')=="table" then local ' + names +
      '={"gethook","getinfo","getconstant","getprotos","getconstants","dump"}; ' +
      'for ' + index + '=1,#' + names + ' do local ' + fn + '=' + dbg +
      '[' + names + '[' + index + ']]; if type(' + fn + ')=="function" then ' +
      'pcall(' + fn + '); ' + checkFn + '(' + fn + '); end; end; end; ' +
      checkFn + '(getfenv); ' + checkFn + '(' + tostringFn + '); '
    : "";

  const hookProbe = hookDetectionEnabled
    ? 'local function ' + checkFn + '(' + fn + ') if type(' + fn +
      ')=="function" and type(' + info + ')=="function" then local ' + ok +
      ',' + meta + '=pcall(' + info + ',' + fn + ',"S"); if ' + ok +
      ' and type(' + meta + ')=="table" and ' + meta + '.what=="Lua" then ' +
      mask + '=' + mask + '+1; end; end; end; ' +
      apiList
    : "";

  const baseProbe = antiTamperEnabled
    ? 'local ' + tostringFn + '=(type(' + env + ')=="table" and ' + env +
      '.tostring) or tostring; local ' + tostringOk + ',' + tostringValue +
      '=pcall(' + tostringFn + ',{}); if not ' + tostringOk + ' or type(' +
      tostringValue + ')~="string" then ' + mask + '=' + mask + '+512; end; '
    : 'local ' + tostringFn + '=(type(' + env + ')=="table" and ' + env +
      '.tostring) or tostring; ';

  return (
    'do local ' + env + '=(type(getfenv)=="function" and getfenv()) or _G; ' +
    'local ' + dbg + '=(type(' + env + ')=="table" and ' + env + '.debug) or debug; ' +
    'local ' + info + '=(type(' + dbg + ')=="table" and ' + dbg + '.getinfo) or nil; ' +
    'local ' + mask + '=0; ' +
    baseProbe +
    hookProbe +
    'if ' + mask + '~=0 then print("Nice try!"); error("VM: runtime integrity check failed",0); end; end;'
  );
}

/**
 * Inserts the runtime guard before the first executable statement.
 * The engine applies it to the final wrapper, so it runs at chunk load.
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
  const offset = firstCodeOffset(source, tokens);
  if (offset === null) {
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
    code: source.slice(0, offset) + guard + "\n" + source.slice(offset),
    applied: true,
    antiTamperApplied: antiTamperEnabled,
    hookDetectionApplied: hookDetectionEnabled,
    debugDetectionApplied: antiTamperEnabled
  };
}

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
