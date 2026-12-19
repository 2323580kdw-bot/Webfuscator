import { parse } from "luau-parser";
import { renameLocalBindings } from "./transforms/rename-locals";
import { transformLiterals } from "./transforms/literals";
import { insertHarmlessJunk } from "./transforms/junk";
import { injectRuntimeProtectionGuard } from "./transforms/anti-tamper";
import { flattenSimpleIfStatements } from "./transforms/cfg";
import { virtualizeConstantExpressions } from "./transforms/vm";

export interface ObfuscationOptions {
  renameLocals?: boolean;
  stringProtection?: boolean;
  numericObfuscation?: boolean;
  memeDecoys?: boolean;
  junkBlocks?: number;
  antiTamper?: boolean;
  hookDetection?: boolean;
  debugDetection?: boolean;
  vmVirtualization?: boolean;
  cfgFlattening?: boolean;
  seed?: number;
}

export interface ObfuscationResult {
  code: string;
  renamedBindings: number;
  protectedStrings: number;
  obfuscatedNumbers: number;
  memeExpressions: number;
  insertedJunkBlocks: number;
  antiTamperApplied: boolean;
  hookDetectionApplied: boolean;
  debugDetectionApplied: boolean;
  virtualizedExpressions: number;
  flattenedIfStatements: number;
}

function createSeed(): number {
  return Math.floor(Math.random() * 0xffffffff) >>> 0;
}

export function obfuscateLuau(
  source: string,
  options: ObfuscationOptions = {}
): ObfuscationResult {
  if (typeof source !== "string") {
    throw new TypeError("Input source must be a string.");
  }

  const seed = options.seed === undefined ? createSeed() : options.seed;

  if (!Number.isInteger(seed)) {
    throw new TypeError("The random seed must be an integer.");
  }

  const junkBlocks = options.junkBlocks ?? 0;
  if (!Number.isInteger(junkBlocks) || junkBlocks < 0 || junkBlocks > 50) {
    throw new RangeError("Junk block count must be between 0 and 50.");
  }

  let program = parse(source, { syntax: "luau" });
  let code = source;
  let renamedBindings = 0;
  let protectedStrings = 0;
  let obfuscatedNumbers = 0;
  let memeExpressions = 0;
  let insertedJunkBlocks = 0;
  let antiTamperApplied = false;
  let hookDetectionApplied = false;
  let debugDetectionApplied = false;
  let virtualizedExpressions = 0;
  let flattenedIfStatements = 0;

  // Literal rewriting runs against original scopes, before local renaming.
  // Number expressions are independent from meme/junk generation.
  const literals = transformLiterals(code, program, seed, {
    strings: options.stringProtection !== false,
    numbers: options.numericObfuscation !== false
  });

  code = literals.code;
  protectedStrings = literals.protectedStrings;
  obfuscatedNumbers = literals.obfuscatedNumbers;
  program = parse(code, { syntax: "luau" });

  if (options.renameLocals !== false) {
    const renamed = renameLocalBindings(code, program, seed);
    code = renamed.code;
    renamedBindings = renamed.renamedBindings;
    program = parse(code, { syntax: "luau" });
  }

  // Meme phrases are emitted only as part of junk, even when the requested
  // filler count is zero. Short scripts receive one phrase; long scripts two.
  if (options.cfgFlattening === true) {
    const cfg = flattenSimpleIfStatements(code, program, seed);
    code = cfg.code;
    flattenedIfStatements = cfg.flattenedIfStatements;
    program = parse(code, { syntax: "luau" });
  }

  // Experimental AST-to-bytecode pass. Only supported pure expressions are
  // virtualized; global calls and unsupported syntax remain ordinary Luau.
  if (options.vmVirtualization === true) {
    const vm = virtualizeConstantExpressions(code, program, seed);
    code = vm.code;
    virtualizedExpressions = vm.virtualizedExpressions;
    program = parse(code, { syntax: "luau" });
  }

  if (junkBlocks > 0 || options.memeDecoys !== false) {
    const junk = insertHarmlessJunk(
      code,
      program,
      seed,
      junkBlocks,
      options.memeDecoys !== false
    );
    code = junk.code;
    insertedJunkBlocks = junk.insertedBlocks;
    memeExpressions = junk.memeExpressions;
  }

  // Install enabled checks as one shared runtime block.
  const antiTamperEnabled = options.antiTamper !== false;
  const hookDetectionEnabled = options.hookDetection !== false;
  // Debug checks are opt-in because debug libraries differ between runtimes.
  const debugDetectionEnabled = options.debugDetection === true;
  if (antiTamperEnabled || hookDetectionEnabled || debugDetectionEnabled) {
    const guarded = injectRuntimeProtectionGuard(code, seed, {
      antiTamper: antiTamperEnabled,
      hookDetection: hookDetectionEnabled,
      debugDetection: debugDetectionEnabled
    });
    code = guarded.code;
    antiTamperApplied = guarded.antiTamperApplied;
    hookDetectionApplied = guarded.hookDetectionApplied;
    debugDetectionApplied = guarded.debugDetectionApplied;
  }

  // Fail closed: every generated result must remain syntactically valid Luau.
  parse(code, { syntax: "luau" });

  return {
    code,
    renamedBindings,
    protectedStrings,
    obfuscatedNumbers,
    memeExpressions,
    insertedJunkBlocks,
    antiTamperApplied,
    hookDetectionApplied,
    debugDetectionApplied,
    virtualizedExpressions,
    flattenedIfStatements
  };
}
