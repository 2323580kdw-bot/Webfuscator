import {
  analyzeScopes,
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
  memeExpressions: number;
}

const MEME_STRINGS = [
  "free bobux no virus",
  "free bobux no scam",
  "free deobfuscator real and legit 2022 no virus",
  "totally legit obfuscator",
  "free robux generator",
  "no virus trust me bro"
] as const;

function lineOffsetsFor(source: string): number[] {
  const offsets = [0];

  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === "\n") offsets.push(i + 1);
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

export function transformLiterals(
  source: string,
  program: Program,
  seed: number,
  options: {
    strings?: boolean;
    numbers?: boolean;
    memeDecoys?: boolean;
  } = {}
): LiteralTransformResult {
  const literals = collectLiterals(program);
  const offsets = lineOffsetsFor(source);
  const analysis = analyzeScopes(program);

  // Do not synthesize string.char calls if the input shadows the string library.
  const stringLibraryIsShadowed = [...analysis.bindings.values()].some(
    (binding) =>
      binding.name === "string" &&
      (binding.kind !== "global" || binding.declarationNode !== undefined)
  );

  const random = makeRandom(seed);
  const edits: Edit[] = [];
  let protectedStrings = 0;
  let obfuscatedNumbers = 0;
  let memeExpressions = 0;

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
      const replacement = "string.char(" + bytes.join(",") + ")";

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
      let replacement: string;

      if (options.memeDecoys !== false) {
        const first = MEME_STRINGS[0];
        const second =
          MEME_STRINGS[1 + (random() % (MEME_STRINGS.length - 1))];

        // #("text") evaluates to its byte length in Luau. The paired
        // additions/subtractions cancel, leaving the original integer intact.
        replacement =
          "((" +
          raw +
          " + #(" +
          JSON.stringify(first) +
          ") - #(" +
          JSON.stringify(second) +
          ")) + (#(" +
          JSON.stringify(second) +
          ") - #(" +
          JSON.stringify(first) +
          ")))";

        memeExpressions += 1;
      } else {
        const offset = 3 + (random() % 29);
        replacement = "((" + raw + "+" + offset + ")-" + offset + ")";
      }

      edits.push({
        start,
        end: start + raw.length,
        replacement
      });
      obfuscatedNumbers += 1;
    }
  }

  return {
    code: applyEdits(source, edits),
    protectedStrings,
    obfuscatedNumbers,
    memeExpressions
  };
}