import { tokenize, type Program, type ReturnStatement } from "luau-parser";

export interface JunkResult {
  code: string;
  insertedBlocks: number;
}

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

export function insertHarmlessJunk(
  source: string,
  program: Program,
  seed: number,
  requestedBlocks: number
): JunkResult {
  if (!Number.isInteger(requestedBlocks) || requestedBlocks < 0) {
    throw new TypeError("Junk block count must be a non-negative integer.");
  }

  const count = Math.min(requestedBlocks, 50);
  if (count === 0) return { code: source, insertedBlocks: 0 };

  const tokens = tokenize(source);
  const usedNames = new Set(
    tokens
      .filter((token) => token.type === "Identifier")
      .map((token) => token.value)
  );
  const random = randomGenerator(seed);
  const blocks: string[] = [];

  for (let i = 0; i < count; i += 1) {
    let name = "";

    do {
      name = "__wf_junk_" + random().toString(36);
    } while (usedNames.has(name));

    usedNames.add(name);

    const value = 1000 + (random() % 1_000_000);
    // A scoped, unused local initializer has no observable side effects.
    blocks.push("do local " + name + " = " + value + " end");
  }

  const lastStatement =
    program.body.statements[program.body.statements.length - 1];

  if (lastStatement?.type === "ReturnStatement") {
    const offsets = [0];

    for (let i = 0; i < source.length; i += 1) {
      if (source[i] === "\n") offsets.push(i + 1);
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
      insertedBlocks: count
    };
  }

  const prefix = source.length === 0 || source.endsWith("\n") ? "" : "\n";
  return {
    code: source + prefix + blocks.join("\n") + "\n",
    insertedBlocks: count
  };
}