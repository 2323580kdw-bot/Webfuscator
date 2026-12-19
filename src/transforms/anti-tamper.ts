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
  /**
   * @deprecated The previous debug-metadata heuristic was unreliable and has
   * been removed. Kept only for source/API compatibility.
   */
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
 * Compact runtime sanity guard.
 *
 * The former debug.getinfo metadata heuristic was removed because ordinary
 * Lua closures can report what == "Lua", causing false positives. This guard
 * checks only that the runtime's basic tostring/pcall path behaves as expected.
 * VM bytecode integrity checks are handled separately by the VM transform.
 */
function buildRuntimeDiagnostics(nextName: () => string): string {
  const [ok, value] = Array.from({ length: 2 }, () => nextName());
  return (
    "do local " + ok + "," + value + "=pcall(tostring,{}); " +
    "if not " + ok + " or type(" + value + ')~="string" then ' +
    'error("VM: runtime integrity check failed",0); end; end;'
  );
}

/**
 * Inserts the runtime guard before the first executable statement.
 * The engine applies it to the final wrapper, so it runs at chunk load.
 *
 * Legacy hookDetection options are accepted but intentionally do not emit
 * debug API probes. Their old metadata heuristic was unreliable.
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
    hookDetectionApplied: false,
    debugDetectionApplied: false
  };
}

export function injectAntiTamperGuard(source: string, seed: number): AntiTamperResult {
  const result = injectRuntimeProtectionGuard(source, seed, { antiTamper: true });
  return { code: result.code, applied: result.antiTamperApplied };
}

/**
 * @deprecated The former debug-metadata probe was removed due to false
 * positives. This compatibility export no longer inserts runtime code.
 */
export function injectHookDetectionGuard(source: string, _seed: number): AntiTamperResult {
  return { code: source, applied: false };
}
