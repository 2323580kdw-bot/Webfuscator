import {
  tokenize,
  type Expression,
  type Program
} from "luau-parser";
import { createUniqueNameGenerator } from "./names";

type PositionedToken = {
  type: string;
  line?: { start: number };
  column?: { start: number };
};

type ExpressionNode = Expression & {
  line: { start: number; end: number };
  column: { start: number; end: number };
};

type SourceEdit = {
  start: number;
  end: number;
  replacement: string;
};

type ExpressionInfo = {
  supported: boolean;
  hasOperator: boolean;
};

export interface VmTransformResult {
  code: string;
  virtualizedExpressions: number;
}

const EXPRESSION_TYPES = new Set([
  "Identifier", "NilLiteral", "BooleanLiteral", "NumberLiteral", "StringLiteral",
  "InterpolatedStringExpression", "VarargExpression", "FunctionExpression",
  "TableExpression", "BinaryExpression", "UnaryExpression", "MemberExpression",
  "IndexExpression", "CallExpression", "MethodCallExpression",
  "ParenthesizedExpression", "TypeAssertionExpression", "IfElseExpression"
]);

const SKIP_AST_KEYS = new Set([
  "line", "column", "type", "typeAnnotation", "returnType",
  "varargTypeAnnotation", "varargType", "typeArguments", "generics",
  "definition", "attributes", "isConst"
]);

const OPCODE = {
  PUSH_CONSTANT: 1,
  ADD: 2,
  SUBTRACT: 3,
  MULTIPLY: 4,
  DIVIDE: 5,
  FLOOR_DIVIDE: 6,
  MODULO: 7,
  POWER: 8,
  EQUAL: 9,
  NOT_EQUAL: 10,
  LESS_THAN: 11,
  LESS_OR_EQUAL: 12,
  GREATER_THAN: 13,
  GREATER_OR_EQUAL: 14,
  NEGATE: 15,
  NOT: 16,
  CALL: 17,
  CONCAT: 18
} as const;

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

function positionToOffset(
  line: number,
  column: number,
  offsets: number[],
  sourceLength: number
): number {
  const base = offsets[line - 1];
  if (base === undefined || column < 1 || !Number.isInteger(column)) {
    throw new Error("Invalid AST source position during VM virtualization.");
  }
  const offset = base + column - 1;
  if (offset < 0 || offset > sourceLength) {
    throw new Error("AST source position is outside the input.");
  }
  return offset;
}

function findFirstCodeOffset(source: string): number | null {
  const tokens = tokenize(source) as PositionedToken[];
  const firstToken = tokens.find((token) => token.type !== "EOF");
  if (!firstToken) return null;
  if (firstToken.line?.start === undefined || firstToken.column?.start === undefined) {
    throw new Error("Could not locate the first Luau token for VM insertion.");
  }
  return positionToOffset(
    firstToken.line.start,
    firstToken.column.start,
    buildLineOffsets(source),
    source.length
  );
}

function inspectExpression(expression: Expression): ExpressionInfo {
  switch (expression.type) {
    case "NumberLiteral":
    case "BooleanLiteral":
    case "StringLiteral":
      return { supported: true, hasOperator: false };

    case "ParenthesizedExpression":
      return inspectExpression(expression.expression);

    case "UnaryExpression": {
      if (expression.operator !== "-" && expression.operator !== "not") {
        return { supported: false, hasOperator: false };
      }
      const argument = inspectExpression(expression.argument);
      return {
        supported: argument.supported,
        hasOperator: argument.supported
      };
    }

    case "BinaryExpression": {
      const supportedOperators = new Set([
        "+", "-", "*", "/", "//", "%", "^", "..",
        "==", "~=", "<", "<=", ">", ">="
      ]);
      if (!supportedOperators.has(expression.operator)) {
        return { supported: false, hasOperator: false };
      }
      const left = inspectExpression(expression.left);
      const right = inspectExpression(expression.right);
      return {
        supported: left.supported && right.supported,
        hasOperator: left.supported && right.supported
      };
    }

    default:
      return { supported: false, hasOperator: false };
  }
}

function isExpressionRecord(value: Record<string, unknown>): boolean {
  return typeof value.type === "string" && EXPRESSION_TYPES.has(value.type);
}

function isSimpleCallable(expression: Expression): boolean {
  if (expression.type === "Identifier") return true;
  return expression.type === "MemberExpression" &&
    expression.object.type === "Identifier" &&
    expression.property.type === "Identifier";
}

function renderCallable(expression: Expression): string {
  if (expression.type === "Identifier") return expression.name;
  if (
    expression.type === "MemberExpression" &&
    expression.object.type === "Identifier" &&
    expression.property.type === "Identifier"
  ) {
    return expression.object.name + "." + expression.property.name;
  }
  throw new Error("Unsupported VM call target reached the renderer.");
}

function isVirtualizableCall(expression: Expression): boolean {
  if (expression.type !== "CallExpression" || !isSimpleCallable(expression.callee)) {
    return false;
  }
  return expression.arguments.every((argument) => {
    const info = inspectExpression(argument);
    return info.supported;
  });
}

function collectVirtualizableExpressions(program: Program): ExpressionNode[] {
  const candidates: ExpressionNode[] = [];
  const visited = new Set<object>();

  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || visited.has(value)) return;
    visited.add(value);

    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    const record = value as Record<string, unknown>;

    // First VM call backend: direct calls in call-statement position only.
    // Method calls, nested calls and calls with side-effecting arguments are skipped.
    if (record.type === "CallStatement") {
      const call = record.expression as Expression | undefined;
      if (call && isVirtualizableCall(call)) candidates.push(call as ExpressionNode);
      return;
    }

    // A call found under another expression is deliberately not lifted.
    if (record.type === "CallExpression" || record.type === "MethodCallExpression") {
      return;
    }

    if (isExpressionRecord(record)) {
      const info = inspectExpression(value as Expression);
      if (info.supported && info.hasOperator) {
        candidates.push(value as ExpressionNode);
        return;
      }
    }

    for (const [key, child] of Object.entries(record)) {
      if (!SKIP_AST_KEYS.has(key)) visit(child);
    }
  };

  visit(program.body);
  return candidates;
}

function compileExpression(
  expression: Expression,
  instructions: number[],
  constants: string[]
): void {
  switch (expression.type) {
    case "NumberLiteral": {
      const index = constants.push(expression.raw);
      instructions.push(OPCODE.PUSH_CONSTANT, index);
      return;
    }
    case "BooleanLiteral": {
      const index = constants.push(expression.value ? "true" : "false");
      instructions.push(OPCODE.PUSH_CONSTANT, index);
      return;
    }
    case "StringLiteral": {
      const index = constants.push(expression.raw);
      instructions.push(OPCODE.PUSH_CONSTANT, index);
      return;
    }
    case "ParenthesizedExpression":
      compileExpression(expression.expression, instructions, constants);
      return;
    case "UnaryExpression":
      compileExpression(expression.argument, instructions, constants);
      instructions.push(expression.operator === "-" ? OPCODE.NEGATE : OPCODE.NOT);
      return;
    case "BinaryExpression": {
      compileExpression(expression.left, instructions, constants);
      compileExpression(expression.right, instructions, constants);
      const opcodeByOperator: Record<string, number> = {
        "+": OPCODE.ADD, "-": OPCODE.SUBTRACT, "*": OPCODE.MULTIPLY,
        "/": OPCODE.DIVIDE, "//": OPCODE.FLOOR_DIVIDE, "%": OPCODE.MODULO,
        "^": OPCODE.POWER, "..": OPCODE.CONCAT, "==": OPCODE.EQUAL, "~=": OPCODE.NOT_EQUAL,
        "<": OPCODE.LESS_THAN, "<=": OPCODE.LESS_OR_EQUAL,
        ">": OPCODE.GREATER_THAN, ">=": OPCODE.GREATER_OR_EQUAL
      };
      const opcode = opcodeByOperator[expression.operator];
      if (opcode === undefined) throw new Error("Unsupported operator reached the VM compiler.");
      instructions.push(opcode);
      return;
    }
    case "CallExpression": {
      for (const argument of expression.arguments) {
        compileExpression(argument, instructions, constants);
      }
      instructions.push(OPCODE.CALL, expression.arguments.length);
      return;
    }
    default:
      throw new Error("Unsupported expression reached the VM compiler.");
  }
}

function makeVmHelper(
  helperName: string,
  seed: number,
  usedNames: Set<string>
): string {
  const nextName = createUniqueNameGenerator(makeRandom(seed), usedNames);
  const [
    codeName, constantsName, functionName, stackName, topName, pcName,
    opcodeName, rightName, unpackName, argumentCountName, argumentsName,
    argumentIndexName
  ] = Array.from({ length: 12 }, () => nextName());

  const binaryOperations: Array<[number, string]> = [
    [OPCODE.ADD, "+"], [OPCODE.SUBTRACT, "-"], [OPCODE.MULTIPLY, "*"],
    [OPCODE.DIVIDE, "/"], [OPCODE.FLOOR_DIVIDE, "//"], [OPCODE.MODULO, "%"],
    [OPCODE.POWER, "^"], [OPCODE.EQUAL, "=="], [OPCODE.NOT_EQUAL, "~="],
    [OPCODE.LESS_THAN, "<"], [OPCODE.LESS_OR_EQUAL, "<="],
    [OPCODE.GREATER_THAN, ">"], [OPCODE.GREATER_OR_EQUAL, ">="],
    [OPCODE.CONCAT, ".."]
  ];

  const branches = binaryOperations.map(([opcode, operator]) =>
    "elseif " + opcodeName + "==" + opcode + " then local " +
    rightName + "=" + stackName + "[" + topName + "]; " +
    topName + "=" + topName + "-1; " +
    stackName + "[" + topName + "]=" + stackName + "[" + topName + "]" +
    operator + rightName + "; "
  ).join("");

  return (
    "local " + unpackName + "=table.unpack; " +
    "local function " + helperName + "(" + codeName + "," + constantsName + "," + functionName + ") " +
    "local " + stackName + "={}; local " + topName + "=0; local " + pcName + "=1; " +
    "while " + pcName + "<=#" + codeName + " do " +
    "local " + opcodeName + "=" + codeName + "[" + pcName + "]; " +
    pcName + "=" + pcName + "+1; " +
    "if " + opcodeName + "==" + OPCODE.PUSH_CONSTANT + " then " +
    "local " + rightName + "=" + codeName + "[" + pcName + "]; " +
    pcName + "=" + pcName + "+1; " +
    topName + "=" + topName + "+1; " +
    stackName + "[" + topName + "]=" + constantsName + "[" + rightName + "]; " +
    branches +
    "elseif " + opcodeName + "==" + OPCODE.NEGATE + " then " +
    stackName + "[" + topName + "]=-" + stackName + "[" + topName + "]; " +
    "elseif " + opcodeName + "==" + OPCODE.NOT + " then " +
    stackName + "[" + topName + "]=not " + stackName + "[" + topName + "]; " +
    "elseif " + opcodeName + "==" + OPCODE.CALL + " then " +
    "local " + argumentCountName + "=" + codeName + "[" + pcName + "]; " +
    pcName + "=" + pcName + "+1; local " + argumentsName + "={}; " +
    "for " + argumentIndexName + "=" + argumentCountName + ",1,-1 do " +
    argumentsName + "[" + argumentIndexName + "]=" + stackName + "[" + topName + "]; " +
    topName + "=" + topName + "-1; end; " +
    "return " + functionName + "(" + unpackName + "(" + argumentsName + ",1," + argumentCountName + ")); " +
    "else error('Invalid VM opcode',0); end; end; " +
    "return " + stackName + "[" + topName + "]; end; "
  );
}
function applyEdits(source: string, edits: SourceEdit[]): string {
  const sorted = [...edits].sort((left, right) => right.start - left.start);
  let result = source;
  let previousStart = source.length + 1;
  for (const edit of sorted) {
    if (edit.start < 0 || edit.end < edit.start || edit.end > previousStart) {
      throw new Error("Overlapping or invalid VM source edits were detected.");
    }
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    previousStart = edit.start;
  }
  return result;
}

/**
 * Virtualizes supported constant expression trees and direct call statements
 * whose arguments are themselves constant/pure expressions. Callee references
 * are passed in from the original lexical scope. Method calls, nested calls,
 * local-variable reads inside arguments, closures, tables and general control
 * flow remain ordinary Luau.
 */
export function virtualizeConstantExpressions(
  source: string,
  program: Program,
  seed: number
): VmTransformResult {
  const candidates = collectVirtualizableExpressions(program);
  if (candidates.length === 0) {
    return { code: source, virtualizedExpressions: 0 };
  }

  const offsets = buildLineOffsets(source);
  const edits: SourceEdit[] = [];
  const usedNames = new Set(
    tokenize(source)
      .filter((token) => token.type === "Identifier")
      .map((token) => token.value)
  );
  const nextName = createUniqueNameGenerator(
    makeRandom((seed ^ 0x4f1bbcdc) >>> 0),
    usedNames
  );
  const helperName = nextName();
  usedNames.add(helperName);

  for (const expression of candidates) {
    const start = positionToOffset(
      expression.line.start, expression.column.start, offsets, source.length
    );
    const end = positionToOffset(
      expression.line.end, expression.column.end, offsets, source.length
    );
    if (end <= start) throw new Error("VM expression has an invalid or empty source range.");

    const instructions: number[] = [];
    const constants: string[] = [];
    compileExpression(expression, instructions, constants);
    let callableArgument = ",nil";
    if (expression.type === "CallExpression") {
      callableArgument = "," + renderCallable(expression.callee);
    }
    const helperCall =
      helperName + "({" + instructions.join(",") + "},{" +
      constants.join(",") + "}" + callableArgument + ")";
    const replacement = expression.type === "CallExpression"
      ? helperCall
      : "(" + helperCall + ")";
    edits.push({ start, end, replacement });
  }

  const firstCodeOffset = findFirstCodeOffset(source);
  if (firstCodeOffset === null) {
    return { code: source, virtualizedExpressions: 0 };
  }

  const helper = makeVmHelper(
    helperName,
    (seed ^ 0x91e10da5) >>> 0,
    usedNames
  );
  const transformed = applyEdits(source, edits);

  return {
    code:
      transformed.slice(0, firstCodeOffset) +
      helper +
      transformed.slice(firstCodeOffset),
    virtualizedExpressions: candidates.length
  };
}
