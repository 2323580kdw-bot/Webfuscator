import {
  analyzeScopes,
  tokenize,
  type Program
} from "luau-parser";

type PositionedLiteral = {
  type: string;
  line: { start: number };
  column: { start: number };
  raw?: string;
  value?: string | number;
};

type Edit = {
  start: number;
  end: number;
  replacement: string;
};

export interface LiteralTransformResult {
  code: string;
  protectedStrings: number;
  obfuscatedNumbers: number;
}

function lineOffsetsFor(source: string): number[] {
  const offsets = [0];

  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") offsets.push(index + 1);
  }

  return offsets;
}

function sourceOffset(
  node: PositionedLiteral,
  offsets: number[],
  sourceLength: number
): number {
  const base = offsets[node.line.start - 1];

  if (base === undefined || node.column.start < 1) {
    throw new Error("Invalid parser source position.");
  }

  const offset = base + node.column.start - 1;

  if (offset < 0 || offset >= sourceLength) {
    throw new Error("Parser source position is outside the input.");
  }

  return offset;
}

function collectLiterals(program: Program): PositionedLiteral[] {
  const found: PositionedLiteral[] = [];
  const visited = new Set<object>();

  const walk = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (visited.has(value)) return;
    visited.add(value);

    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }

    const record = value as Record<string, unknown>;

    if (
      record.type === "StringLiteral" ||
      record.type === "NumberLiteral"
    ) {
      found.push(record as unknown as PositionedLiteral);
    }

    for (const [key, child] of Object.entries(record)) {
      if (key === "line" || key === "column") continue;
      walk(child);
    }
  };

  walk(program);
  return found;
}

function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  if (state === 0) state = 0x9e3779b9;

  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function applyEdits(source: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let previousStart = source.length + 1;
  let result = source;

  for (const edit of sorted) {
    if (
      edit.start < 0 ||
      edit.end < edit.start ||
      edit.end > previousStart
    ) {
      throw new Error("Overlapping or invalid source edits were detected.");
    }

    result =
      result.slice(0, edit.start) +
      edit.replacement +
      result.slice(edit.end);

    previousStart = edit.start;
  }

  return result;
}

function hasDirectStringLibraryWrite(source: string): boolean {
  const tokens = tokenize(source);
  const writeOperators = new Set([
    "=", "+=", "-=", "*=", "/=", "//=", "%=", "^=", "..="
  ]);

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as { type: string; value?: string };
    if (token.type !== "Identifier" || token.value !== "string") continue;

    const next = tokens[index + 1] as { type: string; value?: string } | undefined;
    const afterNext = tokens[index + 2] as { type: string; value?: string } | undefined;
    const afterAfterNext = tokens[index + 3] as { type: string; value?: string } | undefined;

    if (typeof next?.value === "string" && writeOperators.has(next.value)) {
      return true;
    }

    if (
      next?.value === "." &&
      afterNext?.value === "char" &&
      typeof afterAfterNext?.value === "string" &&
      writeOperators.has(afterAfterNext.value)
    ) {
      return true;
    }
  }

  return false;
}

function makeIntegerExpression(
  raw: string,
  random: () => number
): string {
  const firstOffset = 11 + (random() % 997);
  const secondOffset = 7 + (random() % 991);
  const shape = random() % 4;

  if (shape === 0) {
    return "((" + raw + " + " + firstOffset + ") - " + firstOffset + ")";
  }

  if (shape === 1) {
    return "((" + raw + " - " + firstOffset + ") + " + firstOffset + ")";
  }

  if (shape === 2) {
    return (
      "(((" +
      raw +
      " + " +
      firstOffset +
      ") + " +
      secondOffset +
      ") - " +
      secondOffset +
      " - " +
      firstOffset +
      ")"
    );
  }

  return (
    "(((" +
    raw +
    " - " +
    firstOffset +
    ") - " +
    secondOffset +
    ") + " +
    secondOffset +
    " + " +
    firstOffset +
    ")"
  );
}

export function transformLiterals(
  source: string,
  program: Program,
  seed: number,
  options: {
    strings?: boolean;
    numbers?: boolean;
  } = {}
): LiteralTransformResult {
  const literals = collectLiterals(program);
  const offsets = lineOffsetsFor(source);
  const analysis = analyzeScopes(program);

  // Do not synthesize string.char calls if the built-in library is shadowed
  // or directly reassigned by the source.
  const stringLibraryIsShadowed =
    hasDirectStringLibraryWrite(source) ||
    [...analysis.bindings.values()].some(
      (binding) =>
        binding.name === "string" &&
        (binding.kind !== "global" || binding.declarationNode !== undefined)
    );

  const random = makeRandom(seed);
  const edits: Edit[] = [];
  let protectedStrings = 0;
  let obfuscatedNumbers = 0;

  for (const literal of literals) {
    const start = sourceOffset(literal, offsets, source.length);
    const raw = literal.raw ?? "";

    if (!raw || source.slice(start, start + raw.length) !== raw) {
      throw new Error(
        "Parser literal position check failed at " +
          literal.line.start +
          ":" +
          literal.column.start +
          ". No output was generated."
      );
    }

    if (
      options.strings !== false &&
      literal.type === "StringLiteral" &&
      !stringLibraryIsShadowed &&
      typeof literal.value === "string" &&
      literal.value.length > 0 &&
      literal.value.length <= 128 &&
      [...literal.value].every((character) => character.charCodeAt(0) <= 127)
    ) {
      const bytes = Array.from(literal.value, (character) =>
        character.charCodeAt(0)
      );
      const replacement = "(string.char(" + bytes.join(",") + "))";

      edits.push({
        start,
        end: start + raw.length,
        replacement
      });
      protectedStrings += 1;
      continue;
    }

    if (
      options.numbers !== false &&
      literal.type === "NumberLiteral" &&
      typeof literal.value === "number" &&
      Number.isSafeInteger(literal.value) &&
      Math.abs(literal.value) <= 1_000_000_000
    ) {
      edits.push({
        start,
        end: start + raw.length,
        replacement: makeIntegerExpression(raw, random)
      });
      obfuscatedNumbers += 1;
    }
  }

  return {
    code: applyEdits(source, edits),
    protectedStrings,
    obfuscatedNumbers
  };
}
