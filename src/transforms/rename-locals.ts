import { analyzeScopes, tokenize, type Program } from "luau-parser";

type NamedNode = {
  name: string;
  line: { start: number };
  column: { start: number };
};

type Edit = {
  start: number;
  oldName: string;
  newName: string;
};

export interface RenameResult {
  code: string;
  renamedBindings: number;
}

function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  if (state === 0) state = 0x6d2b79f5;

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

function getSourceOffset(
  node: NamedNode,
  lineOffsets: number[],
  sourceLength: number
): number {
  const lineIndex = node.line.start - 1;
  const lineOffset = lineOffsets[lineIndex];

  if (
    lineOffset === undefined ||
    node.column.start < 1 ||
    !Number.isInteger(node.column.start)
  ) {
    throw new Error(
      "Invalid Luau source position at " +
        node.line.start +
        ":" +
        node.column.start
    );
  }

  const offset = lineOffset + node.column.start - 1;

  if (offset < 0 || offset >= sourceLength) {
    throw new Error(
      "Luau source position is outside the input at " +
        node.line.start +
        ":" +
        node.column.start
    );
  }

  return offset;
}

export function renameLocalBindings(
  source: string,
  program: Program,
  seed: number
): RenameResult {
  const analysis = analyzeScopes(program);
  const lineOffsets = buildLineOffsets(source);
  const usedNames = new Set(
    tokenize(source)
      .filter((token) => token.type === "Identifier")
      .map((token) => token.value)
  );
  const random = makeRandom(seed);
  const edits = new Map<number, Edit>();
  let renamedBindings = 0;

  const createName = (): string => {
    let candidate = "";

    do {
      candidate = "__wf_" + random().toString(36);
    } while (usedNames.has(candidate));

    usedNames.add(candidate);
    return candidate;
  };

  for (const binding of analysis.bindings.values()) {
    // Globals and the implicit method receiver are intentionally untouched.
    // Only lexically declared variables are eligible for renaming.
    if (
      binding.kind === "global" ||
      binding.kind === "self" ||
      !binding.declarationNode
    ) {
      continue;
    }

    const newName = createName();
    const nodes: NamedNode[] = [
      binding.declarationNode,
      ...binding.references
    ];

    for (const node of nodes) {
      if (node.name !== binding.name) {
        throw new Error(
          "Scope analysis returned an inconsistent binding at " +
            node.line.start +
            ":" +
            node.column.start
        );
      }

      const start = getSourceOffset(node, lineOffsets, source.length);
      const actual = source.slice(start, start + node.name.length);

      // Fail closed: never guess at a source edit if parser locations do not
      // point to the exact identifier token.
      if (actual !== node.name) {
        throw new Error(
          "Luau parser position check failed at " +
            node.line.start +
            ":" +
            node.column.start +
            ". No output was generated."
        );
      }

      const previous = edits.get(start);
      if (
        previous &&
        (previous.oldName !== node.name || previous.newName !== newName)
      ) {
        throw new Error("Overlapping identifier edits were detected.");
      }

      edits.set(start, {
        start,
        oldName: node.name,
        newName
      });
    }

    renamedBindings += 1;
  }

  const orderedEdits = [...edits.values()].sort(
    (left, right) => right.start - left.start
  );

  let code = source;

  for (const edit of orderedEdits) {
    code =
      code.slice(0, edit.start) +
      edit.newName +
      code.slice(edit.start + edit.oldName.length);
  }

  return { code, renamedBindings };
}