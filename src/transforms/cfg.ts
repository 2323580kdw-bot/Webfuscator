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

type TokenRange = { start: number; end: number };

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

// A dispatcher adds a loop around the original branch bodies. Statements
// with loop-control or function/chunk returns are deliberately excluded so
// break/continue/return keep their original target and control-flow meaning.
const SAFE_BRANCH_STATEMENTS = new Set([
  "CallStatement",
  "AssignmentStatement",
  "CompoundAssignmentStatement",
  "LocalStatement",
  "LocalFunctionStatement",
  "FunctionDeclarationStatement",
  "TypeAliasStatement",
  "ExportTypeAliasStatement",
  "ReturnStatement"
]);

function isFlattenableBlock(block: Block): boolean {
  return block.statements.every((statement) =>
    SAFE_BRANCH_STATEMENTS.has(statement.type)
  );
}

function printBranchStatements(statements: Statement[]): string {
  return statements
    .map((statement) => print(statement, { compact: true }))
    .join("; ");
}

function hasCommentOutsideTokens(
  source: string,
  start: number,
  end: number,
  tokenRanges: TokenRange[]
): boolean {
  let tokenIndex = 0;
  for (let index = start; index + 1 < end; index += 1) {
    if (source[index] !== "-" || source[index + 1] !== "-") continue;

    while (tokenIndex < tokenRanges.length && tokenRanges[tokenIndex].end <= index) {
      tokenIndex += 1;
    }
    const token = tokenRanges[tokenIndex];
    if (!token || index < token.start || index >= token.end) return true;
  }
  return false;
}

function flattenIf(
  statement: IfStatement,
  nextName: () => string,
  random: () => number
): string {
  const stateName = nextName();
  const branchCount = statement.clauses.length + (statement.alternate ? 1 : 0);
  const branchIds: number[] = [];
  const usedIds = new Set<number>();

  while (branchIds.length < branchCount) {
    const id = 1000 + (random() % 900000);
    if (!usedIds.has(id)) {
      usedIds.add(id);
      branchIds.push(id);
    }
  }

  const selectParts = statement.clauses.map((clause, index) => {
    const keyword = index === 0 ? "if " : "elseif ";
    return keyword + print(clause.condition, { compact: true }) +
      " then " + stateName + "=" + branchIds[index] + " ";
  });

  selectParts.push(
    statement.alternate
      ? "else " + stateName + "=" + branchIds[branchIds.length - 1] + " "
      : "else " + stateName + "=0 "
  );

  const dispatchEntries = statement.clauses.map((clause, index) => ({
    id: branchIds[index],
    statements: clause.body.statements
  }));

  if (statement.alternate) {
    dispatchEntries.push({
      id: branchIds[branchIds.length - 1],
      statements: statement.alternate.statements
    });
  }

  for (let index = dispatchEntries.length - 1; index > 0; index -= 1) {
    const swapIndex = random() % (index + 1);
    [dispatchEntries[index], dispatchEntries[swapIndex]] =
      [dispatchEntries[swapIndex], dispatchEntries[index]];
  }

  const dispatchParts = dispatchEntries.map((entry, index) => {
    const body = printBranchStatements(entry.statements);
    const keyword = index === 0 ? "if " : "elseif ";
    const returnsFromBranch = entry.statements[entry.statements.length - 1]?.type === "ReturnStatement";
    return keyword + stateName + "==" + entry.id + " then " +
      body + (returnsFromBranch ? " " : "; " + stateName + "=0 ");
  });

  return (
    "do local " + stateName + "; " +
    selectParts.join("") + "end; " +
    "repeat " + dispatchParts.join("") +
    "else " + stateName + "=0 end until " + stateName + "==0 end"
  );
}

/**
 * Conservative CFG flattening for if/elseif/else statements throughout
 * function and loop bodies. Branches may contain ordinary calls, assignments,
 * compound assignments, and branch-local declarations/functions/type aliases.
 * Return, break, continue, nested control-flow and do-blocks are skipped to
 * preserve scope and loop-control semantics. Unsupported parents are traversed
 * so safe nested branches can still be transformed.
 */
export function flattenSimpleIfStatements(
  source: string,
  program: Program,
  seed: number
): CfgFlattenResult {
  const offsets = lineOffsets(source);
  const tokens = tokenize(source);
  const tokenRanges: TokenRange[] = tokens
    .filter((token) => token.type !== "EOF")
    .map((token) => ({
      start: toOffset(token as PositionedNode, "start", offsets, source.length),
      end: toOffset(token as PositionedNode, "end", offsets, source.length)
    }))
    .sort((left, right) => left.start - right.start);

  const usedNames = new Set(
    tokens
      .filter((token) => token.type === "Identifier")
      .map((token) => token.value)
  );
  const nextName = createUniqueNameGenerator(makeRandom(seed ^ 0xa17f33), usedNames);
  const random = makeRandom(seed ^ 0x5e2d58);
  const edits: Edit[] = [];
  const visited = new Set<object>();
  const skippedKeys = new Set([
    "line", "column", "definition", "parent", "scope",
    "typeAnnotation", "returnType", "attributes", "generics", "typeArguments"
  ]);

  // Walk function and loop bodies as well as the chunk body. Once an if is
  // selected, stop below it so nested source edits cannot overlap the printed
  // replacement. Unsupported parents are traversed, allowing safe inner ifs
  // to be flattened independently.
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || visited.has(value)) return;
    visited.add(value);

    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    const record = value as Record<string, unknown>;
    if (record.type === "IfStatement") {
      const candidate = value as IfStatement;
      const safeClauses = candidate.clauses.every((clause) =>
        isFlattenableBlock(clause.body)
      );
      const safeAlternate = !candidate.alternate ||
        isFlattenableBlock(candidate.alternate);

      if (safeClauses && safeAlternate) {
        const start = toOffset(candidate, "start", offsets, source.length);
        const end = toOffset(candidate, "end", offsets, source.length);

        if (
          end > start &&
          !hasCommentOutsideTokens(source, start, end, tokenRanges)
        ) {
          edits.push({
            start,
            end,
            replacement: flattenIf(candidate, nextName, random)
          });
          return;
        }
      }
    }

    for (const [key, child] of Object.entries(record)) {
      if (!skippedKeys.has(key)) visit(child);
    }
  };

  visit(program.body);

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
