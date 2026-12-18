import { tokenize, type Program, type ReturnStatement } from "luau-parser";
import { createUniqueNameGenerator } from "./names";

export interface JunkResult {
  code: string;
  insertedBlocks: number;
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

function offsetAt(
  line: number,
  column: number,
  offsets: number[]
): number {
  const base = offsets[line - 1];

  if (base === undefined || column < 1) {
    throw new Error("Invalid return-statement source position.");
  }

  return base + column - 1;
}

function chooseMemeStrings(
  random: () => number,
  count: number
): string[] {
  const available = [...MEME_STRINGS];
  const selected: string[] = [];

  for (let index = 0; index < count; index += 1) {
    const selectedIndex = random() % available.length;
    selected.push(available.splice(selectedIndex, 1)[0]);
  }

  return selected;
}

function makeMemeBlock(
  phrase: string,
  value: number,
  nextName: () => string
): string {
  const lengthName = nextName();
  const tableName = nextName();

  // Each troll phrase occurs once. Its length is reused through a local,
  // so the text stays inside junk and is not repeated in its own expression.
  return (
    "do local " +
    lengthName +
    " = #(" +
    JSON.stringify(phrase) +
    "); local " +
    tableName +
    " = { [" +
    lengthName +
    "] = ((" +
    value +
    " + " +
    lengthName +
    ") - " +
    lengthName +
    ") } end"
  );
}

function makeArithmeticBlock(
  random: () => number,
  nextName: () => string
): string {
  const name = nextName();
  const value = 1000 + (random() % 1_000_000);
  const offset = 3 + (random() % 997);
  const shape = random() % 4;

  if (shape === 0) {
    return "do local " + name + " = ((" + value + " + " + offset + ") - " + offset + ") end";
  }

  if (shape === 1) {
    return "do local " + name + " = ((" + value + " - " + offset + ") + " + offset + ") end";
  }

  if (shape === 2) {
    const key = 1 + (random() % 31);
    return (
      "do local " +
      name +
      " = { [" +
      key +
      "] = ((" +
      value +
      " + " +
      offset +
      ") - " +
      offset +
      ") } end"
    );
  }

  return "do local " + name + " = ((" + value + " * 2) / 2) end";
}

export function insertHarmlessJunk(
  source: string,
  program: Program,
  seed: number,
  requestedBlocks: number,
  memeDecoys = true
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

  // Add one phrase to short scripts and two to substantial scripts.
  // The limit is based on source size/token count, not literal count.
  const longSource = source.length >= 12_000 || tokens.length >= 1_500;
  const memeCount = memeDecoys ? (longSource ? 2 : 1) : 0;
  const count = Math.max(requestedBlocks, memeCount);

  if (count === 0) {
    return { code: source, insertedBlocks: 0, memeExpressions: 0 };
  }

  const selectedMemes = chooseMemeStrings(random, memeCount);
  const blocks: string[] = [];

  for (let index = 0; index < memeCount; index += 1) {
    const value = 1000 + (random() % 1_000_000);
    blocks.push(makeMemeBlock(selectedMemes[index], value, nextName));
  }

  while (blocks.length < count) {
    blocks.push(makeArithmeticBlock(random, nextName));
  }

  const lastStatement =
    program.body.statements[program.body.statements.length - 1];

  if (lastStatement?.type === "ReturnStatement") {
    const offsets = [0];

    for (let index = 0; index < source.length; index += 1) {
      if (source[index] === "\n") offsets.push(index + 1);
    }

    const position = offsetAt(
      (lastStatement as ReturnStatement).line.start,
      (lastStatement as ReturnStatement).column.start,
      offsets
    );

    if (position < 0 || position > source.length) {
      throw new Error("Return-statement position is outside the input.");
    }

    const insertion = blocks.join("\n") + "\n";

    return {
      code: source.slice(0, position) + insertion + source.slice(position),
      insertedBlocks: count,
      memeExpressions: memeCount
    };
  }

  const prefix = source.length === 0 || source.endsWith("\n") ? "" : "\n";
  return {
    code: source + prefix + blocks.join("\n") + "\n",
    insertedBlocks: count,
    memeExpressions: memeCount
  };
}
