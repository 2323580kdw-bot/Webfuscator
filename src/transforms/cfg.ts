import {
  print,
  tokenize,
  type Block,
  type IfStatement,
  type Program,
  type Statement
} from "luau-parser";
import { createUniqueNameGenerator } from "./names";

type PositionedNode = {
  line: { start: number; end: number };
  column: { start: number; end: number };
};

type Edit = {
  start: number;
  end: number;
  replacement: string;
};

export interface CfgFlattenResult {
  code: string;
  flattenedIfStatements: number;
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

function lineOffsets(source: string): number[] {
  const offsets = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") offsets.push(index + 1);
  }
  return offsets;
}

function toOffset(
  position: PositionedNode,
  edge: "start" | "end",
  offsets: number[],
  sourceLength: number
): number {
  const line = position.line[edge];
  const column = position.column[edge];
  const base = offsets[line - 1];
  if (base === undefined || column < 1) {
    throw new Error("Invalid AST location during CFG flattening.");
  }
  const offset = base + column - 1;
  if (offset < 0 || offset > sourceLength) {
    throw new Error("AST location is outside the source during CFG flattening.");
  }
  return offset;
}

function isCallOnly(block: Block): boolean {
  return block.statements.every((statement) => statement.type === "CallStatement");
}

function printCalls(statements: Statement[]): string {
  return statements
    .map((statement) => print(statement, { compact: true }))
    .join("; ");
}

function flattenIf(statement: IfStatement, nextName: () => string): string {
  const stateName = nextName();
  const branchCount = statement.clauses.length + (statement.alternate ? 1 : 0);

  const selectParts = statement.clauses.map((clause, index) => {
    const keyword = index === 0 ? "if " : "elseif ";
    return keyword + print(clause.condition, { compact: true }) +
      " then " + stateName + "=" + (index + 1) + " ";
  });

  selectParts.push(
    statement.alternate
      ? "else " + stateName + "=" + branchCount + " "
      : "else " + stateName + "=0 "
  );

  const dispatchParts: string[] = [];
  statement.clauses.forEach((clause, index) => {
    const body = printCalls(clause.body.statements);
    const keyword = index === 0 ? "if " : "elseif ";
    dispatchParts.push(
      keyword + stateName + "==" + (index + 1) + " then " +
      body + "; " + stateName + "=0 "
    );
  });

  if (statement.alternate) {
    const body = printCalls(statement.alternate.statements);
    const keyword = dispatchParts.length === 0 ? "if " : "elseif ";
    dispatchParts.push(
      keyword + stateName + "==" + branchCount + " then " +
      body + "; " + stateName + "=0 "
    );
  }

  return (
    "do local " + stateName + "; " +
    selectParts.join("") + "end; " +
    "repeat " + dispatchParts.join("") +
    "else " + stateName + "=0 end until " + stateName + "==0 end"
  );
}

/**
 * Conservative first CFG pass: only top-level if/elseif/else blocks whose
 * branches contain call statements exclusively are transformed. Blocks with
 * local declarations, returns, loop control, nested statements, or comments
 * remain untouched to preserve lexical scope and source annotations.
 */
export function flattenSimpleIfStatements(
  source: string,
  program: Program,
  seed: number
): CfgFlattenResult {
  const offsets = lineOffsets(source);
  const tokens = tokenize(source);
  const usedNames = new Set(
    tokens
      .filter((token) => token.type === "Identifier")
      .map((token) => token.value)
  );
  const nextName = createUniqueNameGenerator(makeRandom(seed ^ 0xa17f33), usedNames);
  const edits: Edit[] = [];

  for (const statement of program.body.statements) {
    if (statement.type !== "IfStatement") continue;
    const candidate = statement as IfStatement;

    if (!candidate.clauses.every((clause) => isCallOnly(clause.body))) continue;
    if (candidate.alternate && !isCallOnly(candidate.alternate)) continue;

    const start = toOffset(candidate, "start", offsets, source.length);
    const end = toOffset(candidate, "end", offsets, source.length);
    if (end <= start) continue;

    // Conservative comment detection: '--' in a literal also causes a skip.
    if (source.slice(start, end).includes("--")) continue;

    edits.push({
      start,
      end,
      replacement: flattenIf(candidate, nextName)
    });
  }

  if (edits.length === 0) {
    return { code: source, flattenedIfStatements: 0 };
  }

  edits.sort((left, right) => right.start - left.start);
  let code = source;
  let previousStart = source.length + 1;

  for (const edit of edits) {
    if (edit.start < 0 || edit.end < edit.start || edit.end > previousStart) {
      throw new Error("Overlapping or invalid CFG edits were detected.");
    }
    code = code.slice(0, edit.start) + edit.replacement + code.slice(edit.end);
    previousStart = edit.start;
  }

  return { code, flattenedIfStatements: edits.length };
}
