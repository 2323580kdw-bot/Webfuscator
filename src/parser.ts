import { parse, tokenize, type Program } from "luau-parser";

export const MAX_LUAU_SOURCE_BYTES = 2 * 1024 * 1024;

function assertSourceWithinLimit(source: string): void {
  if (typeof source !== "string") {
    throw new TypeError("Luau source must be a string.");
  }
  const byteLength = new TextEncoder().encode(source).byteLength;
  if (byteLength > MAX_LUAU_SOURCE_BYTES) {
    throw new RangeError("Luau source exceeds the 2 MiB parser limit.");
  }
}

/** Parse Luau with a shared source-size limit before allocating the AST. */
export function parseLuau(source: string): Program {
  assertSourceWithinLimit(source);
  return parse(source, { syntax: "luau" });
}

/** Tokenize Luau with the same source-size bound used by the AST parser. */
export function tokenizeLuau(source: string): ReturnType<typeof tokenize> {
  assertSourceWithinLimit(source);
  return tokenize(source);
}
