import { parse } from "luau-parser";
import { renameLocalBindings } from "./transforms/rename-locals";

export interface ObfuscationOptions {
  renameLocals?: boolean;
  seed?: number;
}

export interface ObfuscationResult {
  code: string;
  renamedBindings: number;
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

  // Parse before changing anything. Invalid or unsupported syntax is reported
  // instead of being passed through a potentially unsafe text replacement.
  const program = parse(source, { syntax: "luau" });

  if (options.renameLocals === false) {
    return { code: source, renamedBindings: 0 };
  }

  const seed = options.seed === undefined ? createSeed() : options.seed;

  if (!Number.isInteger(seed)) {
    throw new TypeError("The random seed must be an integer.");
  }

  const result = renameLocalBindings(source, program, seed);

  // Verify the transformed result before returning it to the user.
  parse(result.code, { syntax: "luau" });

  return result;
}