import { tokenize, type Program, type ReturnStatement } from "luau-parser";

export interface JunkResult {
  code: string;
  insertedBlocks: number;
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

    if (memeDecoys) {
      const first = MEME_STRINGS[i % MEME_STRINGS.length];
      const second = MEME_STRINGS[(i + 1) % MEME_STRINGS.length];
      const third = MEME_STRINGS[(i + 2) % MEME_STRINGS.length];

      // This local table is isolated and never read. Its keys and values
      // contain only pure string-length and integer arithmetic expressions.
      blocks.push(
        "do local " +
          name +
          " = { [#(" +
          JSON.stringify(first) +
          ")] = ((" +
          value +
          " + #(" +
          JSON.stringify(second) +
          ")) - #(" +
          JSON.stringify(second) +
          ")), [#(" +
          JSON.stringify(third) +
          ")] = ((" +
          value +
          " + #(" +
          JSON.stringify(first) +
          ") - #(" +
          JSON.stringify(third) +
          ")) + (#(" +
          JSON.stringify(third) +
          ") - #(" +
          JSON.stringify(first) +
          "))) } end"
      );
    } else {
      blocks.push("do local " + name + " = " + value + " end");
    }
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