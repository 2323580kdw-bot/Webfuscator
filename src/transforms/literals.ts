import { tokenize, type Program } from "luau-parser";
import { createUniqueNameGenerator } from "./names";

type PositionedLiteral = {
  type: string;
  line: { start: number };
  column: { start: number };
  raw?: string;
  value?: string | number;
};

type PositionedToken = {
  type: string;
  line?: { start: number };
  column?: { start: number };
};

type Edit = {
  start: number;
  end: number;
  replacement: string;
};

export interface LiteralTransformResult {
  code: string;
  protectedStrings: number;
  encryptedStrings: number;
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

function findFirstCodeOffset(source: string): number | null {
  const tokens = tokenize(source) as PositionedToken[];
  const first = tokens.find((token) => token.type !== "EOF");
  if (!first) return null;
  if (first.line?.start === undefined || first.column?.start === undefined) {
    throw new Error("Could not locate the first Luau token for string decoder insertion.");
  }
  const offsets = lineOffsetsFor(source);
  const base = offsets[first.line.start - 1];
  if (base === undefined || first.column.start < 1) {
    throw new Error("Invalid source position for string decoder insertion.");
  }
  const offset = base + first.column.start - 1;
  if (offset < 0 || offset > source.length) {
    throw new Error("String decoder insertion position is outside the input.");
  }
  return offset;
}

function collectLiterals(program: Program): PositionedLiteral[] {
  const found: PositionedLiteral[] = [];
  const visited = new Set<object>();

  const walk = (value: unknown): void => {
    if (!value || typeof value !== "object" || visited.has(value)) return;
    visited.add(value);

    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }

    const record = value as Record<string, unknown>;
    if (record.type === "StringLiteral" || record.type === "NumberLiteral") {
      found.push(record as unknown as PositionedLiteral);
    }
    for (const [key, child] of Object.entries(record)) {
      if (key !== "line" && key !== "column") walk(child);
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
    if (edit.start < 0 || edit.end < edit.start || edit.end > previousStart) {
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

function makeIntegerExpression(raw: string, random: () => number): string {
  const offsetA = 11 + (random() % 997);
  const offsetB = 7 + (random() % 991);
  const shape = random() % 4;

  if (shape === 0) return "((" + raw + "+" + offsetA + ")-" + offsetA + ")";
  if (shape === 1) return "((" + raw + "-" + offsetA + ")+" + offsetA + ")";
  if (shape === 2) return "(((" + raw + "+" + offsetA + ")+" + offsetB + ")-" + offsetB + "-" + offsetA + ")";
  return "(((" + raw + "-" + offsetA + ")-" + offsetB + ")+" + offsetB + "+" + offsetA + ")";
}

const MAX_ENCRYPTED_STRING_BYTES = 16 * 1024;

/** Encode JavaScript strings as UTF-8 bytes for Luau string.char decoding. */
function encodeUtf8(value: string): number[] {
  const bytes: number[] = [];

  for (let index = 0; index < value.length; index += 1) {
    let point = value.codePointAt(index);
    if (point === undefined) continue;

    if (point > 0xffff) {
      index += 1;
    } else if (point >= 0xd800 && point <= 0xdfff) {
      // Match TextEncoder behavior for an unpaired UTF-16 surrogate.
      point = 0xfffd;
    }

    if (point <= 0x7f) {
      bytes.push(point);
    } else if (point <= 0x7ff) {
      bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f));
    } else if (point <= 0xffff) {
      bytes.push(
        0xe0 | (point >> 12),
        0x80 | ((point >> 6) & 0x3f),
        0x80 | (point & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (point >> 18),
        0x80 | ((point >> 12) & 0x3f),
        0x80 | ((point >> 6) & 0x3f),
        0x80 | (point & 0x3f)
      );
    }
  }

  return bytes;
}

function makeStringDecoder(seed: number, usedNames: Set<string>): {
  name: string;
  code: string;
} {
  const nextName = createUniqueNameGenerator(makeRandom(seed), usedNames);
  const [
    decoderName, charName, concatName, dataName, keyName,
    stepName, outputName, indexName
  ] = Array.from({ length: 8 }, () => nextName());

  const code =
    "local " + charName + "," + concatName + " = string.char,table.concat; " +
    "local function " + decoderName + "(" + dataName + "," + keyName + "," + stepName + ") " +
    "local " + outputName + "={}; " +
    "for " + indexName + "=1,#" + dataName + " do " +
    outputName + "[" + indexName + "]=" + charName + "((" +
    dataName + "[" + indexName + "]-" + keyName + "-" +
    indexName + "*" + stepName + ")%256); " +
    "end; return " + concatName + "(" + outputName + "); end; ";

  return { name: decoderName, code };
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
  const random = makeRandom(seed);
  const edits: Edit[] = [];
  const usedNames = new Set(
    tokenize(source)
      .filter((token) => token.type === "Identifier")
      .map((token) => token.value)
  );

  let protectedStrings = 0;
  let encryptedStrings = 0;
  let obfuscatedNumbers = 0;
  let decoder: ReturnType<typeof makeStringDecoder> | null = null;

  for (const literal of literals) {
    const start = sourceOffset(literal, offsets, source.length);
    const raw = literal.raw ?? "";

    if (!raw || source.slice(start, start + raw.length) !== raw) {
      throw new Error(
        "Parser literal position check failed at " +
        literal.line.start + ":" + literal.column.start +
        ". No output was generated."
      );
    }

    if (
      options.strings !== false &&
      literal.type === "StringLiteral" &&
      typeof literal.value === "string"
    ) {
      const bytes = encodeUtf8(literal.value);
      if (bytes.length <= MAX_ENCRYPTED_STRING_BYTES) {
        if (!decoder) {
          decoder = makeStringDecoder((seed ^ 0xa5c39e17) >>> 0, usedNames);
          for (const token of tokenize(decoder.code)) {
            if (token.type === "Identifier") usedNames.add(token.value);
          }
        }

        const key = 1 + (random() % 255);
        const step = 1 + (random() % 251);
        const encrypted = bytes.map((byte, index) =>
          (byte + key + ((index + 1) * step)) % 256
        );
        const replacement =
          "(" + decoder.name + "({" + encrypted.join(",") + "}," +
          key + "," + step + "))";

        edits.push({ start, end: start + raw.length, replacement });
        protectedStrings += 1;
        encryptedStrings += 1;
        continue;
      }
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

  let code = applyEdits(source, edits);
  if (decoder && encryptedStrings > 0) {
    const insertionOffset = findFirstCodeOffset(code);
    if (insertionOffset !== null) {
      code = code.slice(0, insertionOffset) +
        decoder.code +
        code.slice(insertionOffset);
    }
  }

  return { code, protectedStrings, encryptedStrings, obfuscatedNumbers };
}
