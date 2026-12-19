import { parse } from "luau-parser";
import { renameLocalBindings } from "./transforms/rename-locals";
import { transformLiterals } from "./transforms/literals";
import { insertHarmlessJunk } from "./transforms/junk";
import { injectAntiTamperGuard, injectHookDetectionGuard } from "./transforms/anti-tamper";
import { virtualizeConstantExpressions } from "./transforms/vm";

export interface ObfuscationOptions {
  renameLocals?: boolean;
  stringProtection?: boolean;
  numericObfuscation?: boolean;
  memeDecoys?: boolean;
  junkBlocks?: number;
  antiTamper?: boolean;
  hookDetection?: boolean;
  vmVirtualization?: boolean;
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
  virtualizedExpressions: number;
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
  let virtualizedExpressions = 0;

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

  // Add the runtime guard last so it stays ahead of all executable source.
  // Leading comments/directives remain untouched by the insertion pass.
  if (options.antiTamper !== false) {
    const guarded = injectAntiTamperGuard(code, seed);
    code = guarded.code;
    antiTamperApplied = guarded.applied;
  }

  if (options.hookDetection !== false) {
    const detected = injectHookDetectionGuard(code, seed);
    code = detected.code;
    hookDetectionApplied = detected.applied;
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
    virtualizedExpressions
  };
}
