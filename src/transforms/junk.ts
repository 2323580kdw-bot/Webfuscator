import { tokenize, type Program, type Statement } from "luau-parser";
import { createUniqueNameGenerator } from "./names";

export interface JunkResult {
  code: string;
  insertedBlocks: number;
  /** Legacy result field; randomized junk no longer inserts meme phrases. */
  memeExpressions: number;
}

type PositionedStatement = Statement & {
  line: { start: number };
  column: { start: number };
};

function randomGenerator(seed: number): () => number {
  let state = seed >>> 0;
  if (state === 0) state = 0x85ebca6b;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function buildLineOffsets(source: string): number[] {
  const offsets = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") offsets.push(index + 1);
  }
  return offsets;
}

function offsetAt(
  statement: PositionedStatement,
  offsets: number[],
  sourceLength: number
): number {
  const base = offsets[statement.line.start - 1];
  if (base === undefined || statement.column.start < 1) {
    throw new Error("Invalid statement position during junk insertion.");
  }
  const offset = base + statement.column.start - 1;
  if (offset < 0 || offset > sourceLength) {
    throw new Error("Statement position is outside the source.");
  }
  return offset;
}

function formatInteger(value: number, random: () => number): string {
  const style = random() % 3;
  if (style === 0) return "0x" + value.toString(16);
  if (style === 1) return "(" + value + ".0)";
  return String(value);
}

/**
 * Generates harmless local-only filler. Blocks contain no global calls,
 * environment access, debugger checks, loops, or externally visible writes.
 * Multiple arithmetic and boolean shapes avoid a single recognizable template.
 */
function makeArithmeticBlock(
  random: () => number,
  nextName: () => string
): string {
  const first = nextName();
  const second = nextName();
  const a = 5 + (random() % 4090);
  const b = 2 + (random() % 125);
  const c = 17 + (random() % 997);
  const valueA = formatInteger(a, random);
  const valueB = formatInteger(b, random);
  const valueC = formatInteger(c, random);

  switch (random() % 8) {
    case 0:
      return "do local " + first + "=(" + valueA + "+" + valueB + ")-" + valueB + " end";
    case 1:
      return "do local " + first + "=(" + valueA + "*" + valueB + ")/" + valueB + " end";
    case 2:
      return "do local " + first + "=(" + valueA + "^2)%" + valueC + " end";
    case 3:
      return "do local " + first + "=not (" + valueA + "<" + valueB + ") end";
    case 4:
      return "do local " + first + "=" + valueA + "; " + first + "=(" + first + "+" + valueB + ")-" + valueB + " end";
    case 5:
      return "do local " + first + "," + second + "=" + valueA + "," + valueB +
        "; " + first + "=" + first + "+" + second +
        "; " + second + "=" + first + "-" + second + " end";
    case 6:
      return "do local " + first + "=" + valueA + "; do local " + second +
        "=(" + first + "*" + valueB + ")/" + valueB + "; " + first + "=" + second + " end end";
    default:
      return "do local " + first + "=(" + valueA + "-" + valueB + ")+(" +
        valueB + "-" + valueA + ") end";
  }
}

function shuffle<T>(items: T[], random: () => number): T[] {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = random() % (index + 1);
    [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
  }
  return items;
}

export function calculateJunkBlockCount(
  source: string,
  requestedBlocks: number,
  randomJunk = true
): number {
  if (!Number.isInteger(requestedBlocks) || requestedBlocks < 0 || requestedBlocks > 50) {
    throw new RangeError("Junk block count must be between 0 and 50.");
  }
  const tokens = tokenize(source);
  const longSource = source.length >= 12_000 || tokens.length >= 1_500;
  const defaultCount = randomJunk ? (longSource ? 2 : 1) : 0;
  return Math.max(requestedBlocks, defaultCount);
}

export function insertHarmlessJunk(
  source: string,
  program: Program,
  seed: number,
  requestedBlocks: number,
  randomJunk = true,
  rustGeneratedBlocks?: string[]
): JunkResult {
  if (!Number.isInteger(requestedBlocks) || requestedBlocks < 0) {
    throw new TypeError("Junk block count must be a non-negative integer.");
  }
  if (requestedBlocks > 50) {
    throw new RangeError("Junk block count must not exceed 50.");
  }

  const tokens = tokenize(source);
  const usedNames = new Set(
    tokens
      .filter((token) => token.type === "Identifier")
      .map((token) => token.value)
  );
  const random = randomGenerator(seed);
  const nextName = createUniqueNameGenerator(random, usedNames);

  const longSource = source.length >= 12_000 || tokens.length >= 1_500;
  const defaultCount = randomJunk ? (longSource ? 2 : 1) : 0;
  const count = rustGeneratedBlocks !== undefined
    ? rustGeneratedBlocks.length
    : Math.max(requestedBlocks, defaultCount);
  if (count < requestedBlocks || count > 50) {
    throw new Error("Rust junk generator returned an unexpected block count.");
  }
  if (count === 0) {
    return { code: source, insertedBlocks: 0, memeExpressions: 0 };
  }

  const blocks = rustGeneratedBlocks !== undefined
    ? [...rustGeneratedBlocks]
    : Array.from({ length: count }, () => makeArithmeticBlock(random, nextName));
  if (blocks.length !== count || blocks.some(block => typeof block !== "string" || !block.startsWith("do local ") || !block.endsWith(" end"))) {
    throw new Error("Rust junk generator returned an invalid block list.");
  }
  shuffle(blocks, random);

  const offsets = buildLineOffsets(source);
  const statements = program.body.statements as PositionedStatement[];
  const insertionPoints = statements.map(statement =>
    offsetAt(statement, offsets, source.length)
  );

  // Appending is safe only when the program does not end with a return.
  const lastStatement = statements[statements.length - 1];
  if (lastStatement?.type !== "ReturnStatement") insertionPoints.push(source.length);
  if (insertionPoints.length === 0) insertionPoints.push(source.length);

  const insertions = new Map<number, string[]>();
  for (const block of blocks) {
    const offset = insertionPoints[random() % insertionPoints.length];
    const group = insertions.get(offset) ?? [];
    group.push(block);
    insertions.set(offset, group);
  }

  let code = source;
  const orderedOffsets = [...insertions.keys()].sort((left, right) => right - left);
  for (const offset of orderedOffsets) {
    const before = code.slice(0, offset);
    const after = code.slice(offset);
    const prefix = before.length > 0 && before[before.length - 1] !== "\n" ? "\n" : "";
    code = before + prefix + insertions.get(offset)!.join("\n") + "\n" + after;
  }

  return { code, insertedBlocks: count, memeExpressions: 0 };
}
