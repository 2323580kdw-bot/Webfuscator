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
 * Detects executor-style debug inspection extensions. getfenv is validated
 * separately because it is also part of the Luau environment in some hosts.
 */
function buildRuntimeDiagnostics(nextName: () => string): string {
  const [apiPresent, envOk, env] = Array.from({ length: 3 }, () => nextName());
  const debugApis = [
    "getinfo",
    "gethook",
    "getconstant",
    "getconstants",
    "getupvalue",
    "getupvalues",
    "getproto",
    "getprotos",
    "getstack",
    "getregistry",
    "getlocal",
    "getlocals"
  ];
  const probes = debugApis
    .map((name) => 'type(debug.' + name + ')=="function"')
    .join(" or ");

  return (
    "do local " + apiPresent + '=type(debug)=="table" and (' + probes + "); " +
    "if " + apiPresent + ' then print("Nice try!"); return; end; ' +
    "local " + envOk + "," + env + "=pcall(getfenv,0); " +
    "if not " + envOk + " or type(" + env + ')~="table" then ' +
    'error("VM: runtime integrity check failed",0); end; ' +
    "local ok,value=pcall(tostring,{}); " +
    'if not ok or type(value)~="string" then ' +
    'error("VM: runtime integrity check failed",0); end; end;'
  );
}

/** Inserts runtime protection before the first executable statement. */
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
  const guard = buildRuntimeDiagnostics(nextName);

  return {
    code: source.slice(0, offset) + guard + "\n" + source.slice(offset),
    applied: true,
    antiTamperApplied: true,
    hookDetectionApplied: true,
    debugDetectionApplied: true
  };
}

export function injectAntiTamperGuard(source: string, seed: number): AntiTamperResult {
  const result = injectRuntimeProtectionGuard(source, seed, { antiTamper: true });
  return { code: result.code, applied: result.antiTamperApplied };
}

export function injectHookDetectionGuard(source: string, seed: number): AntiTamperResult {
  const result = injectRuntimeProtectionGuard(source, seed, { antiTamper: true });
  return { code: result.code, applied: result.hookDetectionApplied };
}
