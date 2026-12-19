import { parse } from "luau-parser";
import { renameLocalBindings } from "./transforms/rename-locals";
import { transformLiterals } from "./transforms/literals";
import { insertHarmlessJunk } from "./transforms/junk";
import { hasExecutableCode, injectRuntimeProtectionGuard } from "./transforms/anti-tamper";
import { flattenSimpleIfStatements } from "./transforms/cfg";
import { virtualizeConstantExpressions } from "./transforms/vm";

export interface ObfuscationOptions {
  renameLocals?: boolean;
  stringEncryption?: boolean;
  /** @deprecated Use stringEncryption. */
  stringProtection?: boolean;
  numericObfuscation?: boolean;
  randomJunk?: boolean;
  /** @deprecated Use randomJunk. */
  memeDecoys?: boolean;
  junkBlocks?: number;
  antiTamper?: boolean;
  /** Inspect debug API functions for Lua-level wrappers at runtime. */
  hookDetection?: boolean;
  vmVirtualization?: boolean;
  cfgFlattening?: boolean;
  /** Custom outer wrapper start; must be paired with wrapperEnd. */
  wrapperStart?: string;
  /** Custom outer wrapper end; must be paired with wrapperStart. */
  wrapperEnd?: string;
  /** Internal: pre-generated filler returned by the Rust/WASM junk backend. */
  rustJunkBlocks?: string[];
  seed?: number;
}

export interface ObfuscationResult {
  code: string;
  renamedBindings: number;
  protectedStrings: number;
  encryptedStrings: number;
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
  if ((options.wrapperStart === undefined) !== (options.wrapperEnd === undefined)) {
    throw new TypeError("Custom wrapperStart and wrapperEnd must be supplied together.");
  }
  const antiTamperEnabled = options.antiTamper !== false;
  const hookDetectionEnabled = options.hookDetection ?? antiTamperEnabled;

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
  let encryptedStrings = 0;
  let obfuscatedNumbers = 0;
  let memeExpressions = 0;
  let insertedJunkBlocks = 0;
  let antiTamperApplied = false;
  let hookDetectionApplied = false;
  let debugDetectionApplied = false;
  let virtualizedExpressions = 0;
  let flattenedIfStatements = 0;

  // Numeric literal rewriting runs before the VM so bytecode operands remain
  // exact. String literals are encrypted after code generation, including
  // constants embedded in the generated VM and runtime diagnostics.
  const literals = transformLiterals(code, program, seed, {
    strings: false,
    numbers: options.numericObfuscation !== false
  });

  code = literals.code;
  obfuscatedNumbers = literals.obfuscatedNumbers;
  program = parse(code, { syntax: "luau" });

  if (options.renameLocals !== false) {
    const renamed = renameLocalBindings(code, program, seed);
    code = renamed.code;
    renamedBindings = renamed.renamedBindings;
    program = parse(code, { syntax: "luau" });
  }

  if (options.cfgFlattening === true) {
    const cfg = flattenSimpleIfStatements(code, program, seed);
    code = cfg.code;
    flattenedIfStatements = cfg.flattenedIfStatements;
    program = parse(code, { syntax: "luau" });
  }

  // Experimental bytecode VM: supported pure expressions, lexical value
  // loads, and eligible direct calls become stack-machine instructions.
  if (options.vmVirtualization === true) {
    const vm = virtualizeConstantExpressions(code, program, seed, antiTamperEnabled);
    code = vm.code;
    virtualizedExpressions = vm.virtualizedExpressions;
    program = parse(code, { syntax: "luau" });
  }

  const randomJunkEnabled = options.randomJunk ?? (options.memeDecoys !== false);
  if (junkBlocks > 0 || randomJunkEnabled) {
    const junk = insertHarmlessJunk(
      code,
      program,
      seed,
      junkBlocks,
      randomJunkEnabled,
      options.rustJunkBlocks
    );
    code = junk.code;
    insertedJunkBlocks = junk.insertedBlocks;
    memeExpressions = junk.memeExpressions;
  }

  // Encrypt the transformed body first, then wrap it. Runtime protection is
  // injected after wrapping so it executes at chunk load, before the returned
  // function can be handed to a caller.
  const stringEncryptionEnabled =
    options.stringEncryption ?? (options.stringProtection !== false);

  // Starter output shape: expose the transformed chunk as a vararg function.
  // The wrapper body can be replaced by the next VM/runtime architecture phase.
  const bodyHasExecutableCode = hasExecutableCode(code);
  const wrapperStart = options.wrapperStart ?? "return function(...)\n";
  const wrapperEnd = options.wrapperEnd ?? "end";
  code = wrapperStart + code + (code.endsWith("\n") ? "" : "\n") + wrapperEnd;

  if (bodyHasExecutableCode && (antiTamperEnabled || hookDetectionEnabled)) {
    const guarded = injectRuntimeProtectionGuard(code, seed, {
      antiTamper: antiTamperEnabled,
      hookDetection: hookDetectionEnabled
    });
    code = guarded.code;
    antiTamperApplied = guarded.antiTamperApplied;
    hookDetectionApplied = guarded.hookDetectionApplied;
    debugDetectionApplied = guarded.debugDetectionApplied;
  }

  if (stringEncryptionEnabled) {
    const stringResult = transformLiterals(
      code,
      parse(code, { syntax: "luau" }),
      (seed ^ 0x3a71c92d) >>> 0,
      { strings: true, numbers: false }
    );
    code = stringResult.code;
    encryptedStrings = stringResult.encryptedStrings;
    protectedStrings = stringResult.protectedStrings;
  }

  // Fail closed: every generated result must remain syntactically valid Luau.
  parse(code, { syntax: "luau" });

  return {
    code,
    renamedBindings,
    protectedStrings,
    encryptedStrings,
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
