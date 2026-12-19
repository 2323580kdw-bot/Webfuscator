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

const OPCODE_NAMES = [
  "PUSH_CONSTANT", "PUSH_NIL", "LOAD_STRING", "LOAD_EXTERNAL",
  "ADD", "SUBTRACT", "MULTIPLY", "DIVIDE", "FLOOR_DIVIDE", "MODULO",
  "POWER", "EQUAL", "NOT_EQUAL", "LESS_THAN", "LESS_OR_EQUAL",
  "GREATER_THAN", "GREATER_OR_EQUAL", "NEGATE", "NOT",
  "LENGTH", "CALL", "CONCAT", "NEW_TABLE", "GET_TABLE", "SET_TABLE",
  "JUMP", "JUMP_IF_FALSE", "JUMP_IF_FALSE_KEEP", "JUMP_IF_TRUE_KEEP",
  "DUP", "SWAP"
] as const;

type OpcodeName = typeof OPCODE_NAMES[number];
type OpcodeMap = Record<OpcodeName, number>;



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

function createOpcodeMap(seed: number): OpcodeMap {
  const random = makeRandom(seed);
  const map = {} as OpcodeMap;
  const assigned = new Set<number>();
  // Per-build sparse 16-bit opcodes avoid the recognizable 1..N range.
  for (const name of OPCODE_NAMES) {
    let value = 0;
    do { value = 257 + (random() % 65279); } while (assigned.has(value));
    assigned.add(value);
    map[name] = value;
  }
  return map;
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
    case "NilLiteral":
    case "Identifier":
      return { supported: true, hasOperator: false };

    case "ParenthesizedExpression":
      return inspectExpression(expression.expression);

    case "TypeAssertionExpression":
      return inspectExpression(expression.expression);

    case "UnaryExpression": {
      if (!["-", "not", "#"].includes(expression.operator)) {
        return { supported: false, hasOperator: false };
      }
      const argument = inspectExpression(expression.argument);
      return { supported: argument.supported, hasOperator: argument.supported };
    }

    case "BinaryExpression": {
      const supportedOperators = new Set([
        "+", "-", "*", "/", "//", "%", "^", "..",
        "==", "~=", "<", "<=", ">", ">=", "and", "or"
      ]);
      if (!supportedOperators.has(expression.operator)) {
        return { supported: false, hasOperator: false };
      }
      const left = inspectExpression(expression.left);
      const right = inspectExpression(expression.right);
      const supported = left.supported && right.supported;
      return { supported, hasOperator: supported };
    }

    case "MemberExpression": {
      const object = inspectExpression(expression.object);
      return { supported: object.supported, hasOperator: object.supported };
    }

    case "IndexExpression": {
      const object = inspectExpression(expression.object);
      const index = inspectExpression(expression.index);
      const supported = object.supported && index.supported;
      return { supported, hasOperator: supported };
    }

    case "MethodCallExpression": {
      const methodCall = expression as unknown as {
        object: Expression;
        arguments: Expression[];
      };
      const supported = inspectExpression(methodCall.object).supported &&
        methodCall.arguments.every((argument) => inspectExpression(argument).supported);
      return { supported, hasOperator: supported };
    }

    case "TableExpression": {
      const supported = expression.fields.every((field) => {
        if (field.type === "TableFieldPositional" || field.type === "TableFieldNamed") {
          return inspectExpression(field.value).supported;
        }
        return inspectExpression(field.key).supported &&
          inspectExpression(field.value).supported;
      });
      return { supported, hasOperator: supported };
    }

    case "IfElseExpression": {
      const supported = expression.clauses.every((clause) =>
        inspectExpression(clause.condition).supported &&
        inspectExpression(clause.body).supported
      ) && inspectExpression(expression.alternate).supported;
      return { supported, hasOperator: supported };
    }

    // Calls are compiled only as whole candidates to preserve multi-return rules.
    default:
      return { supported: false, hasOperator: false };
  }
}
function isExpressionRecord(value: Record<string, unknown>): boolean {
  return typeof value.type === "string" && EXPRESSION_TYPES.has(value.type);
}

function isVirtualizableCall(expression: Expression): boolean {
  if (expression.type === "CallExpression") {
    if (!inspectExpression(expression.callee).supported) return false;
    return expression.arguments.every((argument) => inspectExpression(argument).supported);
  }
  if (expression.type === "MethodCallExpression") {
    const methodCall = expression as unknown as {
      object: Expression;
      arguments: Expression[];
    };
    return inspectExpression(methodCall.object).supported &&
      methodCall.arguments.every((argument) => inspectExpression(argument).supported);
  }
  return false;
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

    // Prefer virtualizing a whole direct call when all of its arguments
    // are safe scalar expressions. If not, descend so eligible inner calls
    // can still be compiled independently without overlapping source edits.
    if (record.type === "CallStatement") {
      const call = record.expression as Expression | undefined;
      if (call && isVirtualizableCall(call)) {
        candidates.push(call as ExpressionNode);
      } else if (call) {
        visit(call);
      }
      return;
    }

    if (record.type === "CallExpression" || record.type === "MethodCallExpression") {
      const call = value as Expression;
      if (isVirtualizableCall(call)) {
        candidates.push(call as ExpressionNode);
        return;
      }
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

function luaStringLiteral(value: string): string {
  return '"' + value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t") + '"';
}

function compileExpression(
  expression: Expression,
  instructions: number[],
  constants: string[],
  externalValues: string[],
  opcode: OpcodeMap
): void {
  switch (expression.type) {
    case "NumberLiteral": {
      const index = constants.push(expression.raw);
      instructions.push(opcode.PUSH_CONSTANT, index);
      return;
    }
    case "BooleanLiteral": {
      const index = constants.push(expression.value ? "true" : "false");
      instructions.push(opcode.PUSH_CONSTANT, index);
      return;
    }
    case "NilLiteral":
      instructions.push(opcode.PUSH_NIL);
      return;
    case "Identifier": {
      const index = externalValues.push(expression.name);
      instructions.push(opcode.LOAD_EXTERNAL, index);
      return;
    }
    case "StringLiteral": {
      const index = constants.push(expression.raw);
      instructions.push(opcode.LOAD_STRING, index);
      return;
    }
    case "ParenthesizedExpression":
      compileExpression(expression.expression, instructions, constants, externalValues, opcode);
      return;
    case "TypeAssertionExpression":
      compileExpression(expression.expression, instructions, constants, externalValues, opcode);
      return;
    case "UnaryExpression": {
      compileExpression(expression.argument, instructions, constants, externalValues, opcode);
      const unaryOpcode: Record<string, number> = {
        "-": opcode.NEGATE,
        "not": opcode.NOT,
        "#": opcode.LENGTH
      };
      const operationCode = unaryOpcode[expression.operator];
      if (operationCode === undefined) throw new Error("Unsupported unary operator reached the VM compiler.");
      instructions.push(operationCode);
      return;
    }
    case "BinaryExpression": {
      if (expression.operator === "and" || expression.operator === "or") {
        compileExpression(expression.left, instructions, constants, externalValues, opcode);
        instructions.push(
          expression.operator === "and" ? opcode.JUMP_IF_FALSE_KEEP : opcode.JUMP_IF_TRUE_KEEP,
          0
        );
        const jumpTargetOperand = instructions.length - 1;
        compileExpression(expression.right, instructions, constants, externalValues, opcode);
        instructions[jumpTargetOperand] = instructions.length + 1;
        return;
      }

      compileExpression(expression.left, instructions, constants, externalValues, opcode);
      compileExpression(expression.right, instructions, constants, externalValues, opcode);
      const opcodeByOperator: Record<string, number> = {
        "+": opcode.ADD, "-": opcode.SUBTRACT, "*": opcode.MULTIPLY,
        "/": opcode.DIVIDE, "//": opcode.FLOOR_DIVIDE, "%": opcode.MODULO,
        "^": opcode.POWER, "..": opcode.CONCAT, "==": opcode.EQUAL,
        "~=": opcode.NOT_EQUAL, "<": opcode.LESS_THAN, "<=": opcode.LESS_OR_EQUAL,
        ">": opcode.GREATER_THAN, ">=": opcode.GREATER_OR_EQUAL
      };
      const operationCode = opcodeByOperator[expression.operator];
      if (operationCode === undefined) throw new Error("Unsupported operator reached the VM compiler.");
      instructions.push(operationCode);
      return;
    }
    case "MemberExpression": {
      compileExpression(expression.object, instructions, constants, externalValues, opcode);
      const key = constants.push(luaStringLiteral(expression.property.name));
      instructions.push(opcode.PUSH_CONSTANT, key, opcode.GET_TABLE);
      return;
    }
    case "IndexExpression":
      compileExpression(expression.object, instructions, constants, externalValues, opcode);
      compileExpression(expression.index, instructions, constants, externalValues, opcode);
      instructions.push(opcode.GET_TABLE);
      return;
    case "TableExpression": {
      instructions.push(opcode.NEW_TABLE);
      let positionalIndex = 1;
      for (const field of expression.fields) {
        if (field.type === "TableFieldPositional") {
          const key = constants.push(String(positionalIndex));
          instructions.push(opcode.PUSH_CONSTANT, key);
          positionalIndex += 1;
          compileExpression(field.value, instructions, constants, externalValues, opcode);
        } else if (field.type === "TableFieldNamed") {
          const key = constants.push(luaStringLiteral(field.name.name));
          instructions.push(opcode.PUSH_CONSTANT, key);
          compileExpression(field.value, instructions, constants, externalValues, opcode);
        } else {
          compileExpression(field.key, instructions, constants, externalValues, opcode);
          compileExpression(field.value, instructions, constants, externalValues, opcode);
        }
        instructions.push(opcode.SET_TABLE);
      }
      return;
    }
    case "IfElseExpression": {
      const endJumps: number[] = [];
      for (const clause of expression.clauses) {
        compileExpression(clause.condition, instructions, constants, externalValues, opcode);
        instructions.push(opcode.JUMP_IF_FALSE, 0);
        const falseTargetOperand = instructions.length - 1;
        compileExpression(clause.body, instructions, constants, externalValues, opcode);
        instructions.push(opcode.JUMP, 0);
        endJumps.push(instructions.length - 1);
        instructions[falseTargetOperand] = instructions.length + 1;
      }
      compileExpression(expression.alternate, instructions, constants, externalValues, opcode);
      const endTarget = instructions.length + 1;
      for (const operandIndex of endJumps) instructions[operandIndex] = endTarget;
      return;
    }
    case "CallExpression": {
      compileExpression(expression.callee, instructions, constants, externalValues, opcode);
      for (const argument of expression.arguments) {
        compileExpression(argument, instructions, constants, externalValues, opcode);
      }
      instructions.push(opcode.CALL, expression.arguments.length);
      return;
    }
    case "MethodCallExpression": {
      const methodCall = expression as unknown as {
        object: Expression;
        method: { name: string } | string;
        arguments: Expression[];
      };
      const methodName = typeof methodCall.method === "string"
        ? methodCall.method
        : methodCall.method.name;
      compileExpression(methodCall.object, instructions, constants, externalValues, opcode);
      instructions.push(opcode.DUP);
      const key = constants.push(luaStringLiteral(methodName));
      instructions.push(opcode.PUSH_CONSTANT, key, opcode.GET_TABLE, opcode.SWAP);
      for (const argument of methodCall.arguments) {
        compileExpression(argument, instructions, constants, externalValues, opcode);
      }
      instructions.push(opcode.CALL, methodCall.arguments.length + 1);
      return;
    }
    default:
      throw new Error("Unsupported expression reached the VM compiler.");
  }
}
function checksumBytecode(instructions: number[]): [number, number] {
  let first = 17;
  let second = 29;
  for (const value of instructions) {
    first = (first * 131 + value + 1) % 65521;
    second = (second * 257 + value + 1) % 65519;
  }
  return [first, second];
}

function shufflePool(values: string[], random: () => number): number[] {
  const order = Array.from({ length: values.length }, (_, index) => index);
  for (let index = order.length - 1; index > 0; index -= 1) {
    const swapIndex = random() % (index + 1);
    [order[index], order[swapIndex]] = [order[swapIndex], order[index]];
  }

  const remap = new Array<number>(values.length + 1);
  const shuffled = new Array<string>(values.length);
  for (let index = 0; index < order.length; index += 1) {
    const oldIndex = order[index] + 1;
    remap[oldIndex] = index + 1;
    shuffled[index] = values[oldIndex - 1];
  }
  values.splice(0, values.length, ...shuffled);
  return remap;
}

function shuffleOperandPools(
  instructions: number[],
  constants: string[],
  externalValues: string[],
  opcode: OpcodeMap,
  random: () => number
): void {
  const constantMap = shufflePool(constants, random);
  const externalMap = shufflePool(externalValues, random);
  const operandOpcodes = new Set([
    opcode.JUMP, opcode.JUMP_IF_FALSE, opcode.JUMP_IF_FALSE_KEEP,
    opcode.JUMP_IF_TRUE_KEEP, opcode.CALL
  ]);

  let cursor = 0;
  while (cursor < instructions.length) {
    const operation = instructions[cursor];
    cursor += 1;

    if (operation === opcode.PUSH_CONSTANT || operation === opcode.LOAD_STRING) {
      const oldIndex = instructions[cursor];
      instructions[cursor] = constantMap[oldIndex];
      cursor += 1;
    } else if (operation === opcode.LOAD_EXTERNAL) {
      const oldIndex = instructions[cursor];
      instructions[cursor] = externalMap[oldIndex];
      cursor += 1;
    } else if (operandOpcodes.has(operation)) {
      cursor += 1;
    }
  }
}

function makeVmHelper(
  helperName: string,
  seed: number,
  usedNames: Set<string>,
  opcode: OpcodeMap,
  integrityEnabled: boolean
): string {
  const random = makeRandom(seed);
  const nextName = createUniqueNameGenerator(random, usedNames);
  const [
    codeName, constantsName, externalValuesName, stackName, topName, pcName,
    opcodeName, rightName, unpackName, argumentCountName, argumentsName,
    argumentIndexName, integrityHash1Name, integrityHash2Name,
    integrityIndexName, integrityValueName, expectedHash1Name, expectedHash2Name,
    xorName, xorLeftName, xorRightName, xorResultName, xorPlaceName,
    xorLeftBitName, xorRightBitName, keyName, saltName, decodeName,
    decodedInputName, validationCursorName, validationOpcodeName,
    validationOperandName, validationStartsName, validationTargetsName,
    validationTargetIndexName
  ] = Array.from({ length: 35 }, () => nextName());

  const handlers: string[] = [
    "(" + opcodeName + "==" + opcode.PUSH_CONSTANT + " or " +
      opcodeName + "==" + opcode.LOAD_STRING + ") then local " +
      rightName + "=" + decodeName + "(" + codeName + "[" + pcName + "]); " +
      pcName + "=" + pcName + "+1; " + topName + "=" + topName + "+1; " +
      stackName + "[" + topName + "]=" + constantsName + "[" + rightName + "]; ",
    opcodeName + "==" + opcode.PUSH_NIL + " then " +
      topName + "=" + topName + "+1; " + stackName + "[" + topName + "]=nil; ",
    opcodeName + "==" + opcode.LOAD_EXTERNAL + " then local " +
      rightName + "=" + decodeName + "(" + codeName + "[" + pcName + "]); " +
      pcName + "=" + pcName + "+1; " + topName + "=" + topName + "+1; " +
      stackName + "[" + topName + "]=" + externalValuesName + "[" + rightName + "]; ",
    opcodeName + "==" + opcode.NEW_TABLE + " then " +
      topName + "=" + topName + "+1; " + stackName + "[" + topName + "]={}; ",
    opcodeName + "==" + opcode.DUP + " then " +
      topName + "=" + topName + "+1; " + stackName + "[" + topName + "]=" +
      stackName + "[" + topName + "-1]; ",
    opcodeName + "==" + opcode.SWAP + " then local " + rightName + "=" +
      stackName + "[" + topName + "]; " + stackName + "[" + topName + "]=" +
      stackName + "[" + topName + "-1]; " + stackName + "[" + topName + "-1]=" +
      rightName + "; ",
    opcodeName + "==" + opcode.GET_TABLE + " then local " +
      rightName + "=" + stackName + "[" + topName + "]; " +
      topName + "=" + topName + "-1; " +
      stackName + "[" + topName + "]=" + stackName + "[" + topName + "][" + rightName + "]; ",
    opcodeName + "==" + opcode.SET_TABLE + " then " +
      stackName + "[" + (topName) + "-2][" + stackName + "[" + topName + "-1]]=" +
      stackName + "[" + topName + "]; " +
      stackName + "[" + topName + "]=nil; " +
      stackName + "[" + topName + "-1]=nil; " +
      topName + "=" + topName + "-2; ",
    opcodeName + "==" + opcode.JUMP + " then " +
      pcName + "=" + decodeName + "(" + codeName + "[" + pcName + "]); ",
    opcodeName + "==" + opcode.JUMP_IF_FALSE + " then local " +
      rightName + "=" + decodeName + "(" + codeName + "[" + pcName + "]); " +
      pcName + "=" + pcName + "+1; local " + argumentIndexName + "=" +
      stackName + "[" + topName + "]; " + stackName + "[" + topName + "]=nil; " +
      topName + "=" + topName + "-1; if not " + argumentIndexName + " then " +
      pcName + "=" + rightName + "; end; ",
    opcodeName + "==" + opcode.JUMP_IF_FALSE_KEEP + " then local " +
      rightName + "=" + decodeName + "(" + codeName + "[" + pcName + "]); " +
      pcName + "=" + pcName + "+1; if not " + stackName + "[" + topName + "] then " +
      pcName + "=" + rightName + "; else " + stackName + "[" + topName + "]=nil; " +
      topName + "=" + topName + "-1; end; ",
    opcodeName + "==" + opcode.JUMP_IF_TRUE_KEEP + " then local " +
      rightName + "=" + decodeName + "(" + codeName + "[" + pcName + "]); " +
      pcName + "=" + pcName + "+1; if " + stackName + "[" + topName + "] then " +
      pcName + "=" + rightName + "; else " + stackName + "[" + topName + "]=nil; " +
      topName + "=" + topName + "-1; end; "
  ];

  const binaryOperations: Array<[number, string]> = [
    [opcode.ADD, "+"], [opcode.SUBTRACT, "-"], [opcode.MULTIPLY, "*"],
    [opcode.DIVIDE, "/"], [opcode.FLOOR_DIVIDE, "//"], [opcode.MODULO, "%"],
    [opcode.POWER, "^"], [opcode.EQUAL, "=="], [opcode.NOT_EQUAL, "~="],
    [opcode.LESS_THAN, "<"], [opcode.LESS_OR_EQUAL, "<="],
    [opcode.GREATER_THAN, ">"], [opcode.GREATER_OR_EQUAL, ">"],
    [opcode.CONCAT, ".."]
  ];

  for (const [operationCode, operator] of binaryOperations) {
    handlers.push(
      opcodeName + "==" + operationCode + " then local " +
      rightName + "=" + stackName + "[" + topName + "]; " +
      topName + "=" + topName + "-1; " +
      stackName + "[" + topName + "]=" + stackName + "[" + topName + "]" +
      operator + rightName + "; "
    );
  }

  handlers.push(
    opcodeName + "==" + opcode.NEGATE + " then " +
    stackName + "[" + topName + "]=-" + stackName + "[" + topName + "]; "
  );
  handlers.push(
    opcodeName + "==" + opcode.NOT + " then " +
    stackName + "[" + topName + "]=not " + stackName + "[" + topName + "]; "
  );
  handlers.push(
    opcodeName + "==" + opcode.LENGTH + " then " +
    stackName + "[" + topName + "]=#" + stackName + "[" + topName + "]; "
  );
  handlers.push(
    opcodeName + "==" + opcode.CALL + " then " +
    "local " + argumentCountName + "=" + decodeName + "(" + codeName + "[" + pcName + "]); " +
    pcName + "=" + pcName + "+1; local " + argumentsName + "={}; " +
    "for " + argumentIndexName + "=" + argumentCountName + ",1,-1 do " +
    argumentsName + "[" + argumentIndexName + "]=" + stackName + "[" + topName + "]; " +
    stackName + "[" + topName + "]=nil; " + topName + "=" + topName + "-1; end; " +
    "local " + rightName + "=" + stackName + "[" + topName + "]; " +
    stackName + "[" + topName + "]=nil; " + topName + "=" + topName + "-1; " +
    "if " + pcName + ">#" + codeName + " then return " + rightName + "(" +
    unpackName + "(" + argumentsName + ",1," + argumentCountName + ")); end; " +
    topName + "=" + topName + "+1; " + stackName + "[" + topName + "]=" +
    rightName + "(" + unpackName + "(" + argumentsName + ",1," + argumentCountName + ")); "
  );

  for (let index = handlers.length - 1; index > 0; index -= 1) {
    const swapIndex = random() % (index + 1);
    [handlers[index], handlers[swapIndex]] = [handlers[swapIndex], handlers[index]];
  }

  const dispatch = handlers.map((handler, index) =>
    (index === 0 ? "if " : "elseif ") + handler
  ).join("");

  const xorFallback =
    "local " + xorName + "=(bit32 and bit32.bxor) or (bit and bit.bxor) or function(" +
    xorLeftName + "," + xorRightName + ") local " + xorResultName + "=0; local " +
    xorPlaceName + "=1; while " + xorLeftName + ">0 or " + xorRightName + ">0 do " +
    "local " + xorLeftBitName + "=" + xorLeftName + "%2; local " + xorRightBitName +
    "=" + xorRightName + "%2; if " + xorLeftBitName + "~=" + xorRightBitName +
    " then " + xorResultName + "=" + xorResultName + "+" + xorPlaceName + " end; " +
    xorLeftName + "=(" + xorLeftName + "-" + xorLeftBitName + ")/2; " +
    xorRightName + "=(" + xorRightName + "-" + xorRightBitName + ")/2; " +
    xorPlaceName + "=" + xorPlaceName + "*2; end; return " + xorResultName + " end; ";

  const integrityGuard = integrityEnabled
    ? "local " + integrityHash1Name + "=17; local " + integrityHash2Name + "=29; " +
      "for " + integrityIndexName + "=1,#" + codeName + " do local " +
      integrityValueName + "=" + codeName + "[" + integrityIndexName + "]; " +
      integrityHash1Name + "=(" + integrityHash1Name + "*131+" + integrityValueName + "+1)%65521; " +
      integrityHash2Name + "=(" + integrityHash2Name + "*257+" + integrityValueName + "+1)%65519; end; " +
      "if " + integrityHash1Name + "~=" + expectedHash1Name + " or " +
      integrityHash2Name + "~=" + expectedHash2Name +
      " then error('VM bytecode integrity check failed',0); end; "
    : "";

  // Validate bytecode layout before execution. This is a correctness and
  // corruption guard: it checks opcode arity, pool indexes, and jump boundaries.
  const bytecodeValidationGuard =
    "local " + validationStartsName + "={}; local " + validationTargetsName + "={}; " +
    "local " + validationCursorName + "=1; while " + validationCursorName + "<=#" + codeName + " do " +
    validationStartsName + "[" + validationCursorName + "]=true; " +
    "local " + validationOpcodeName + "=" + decodeName + "(" + codeName + "[" + validationCursorName + "]); " +
    validationCursorName + "=" + validationCursorName + "+1; " +
    "if " + validationOpcodeName + "==" + opcode.PUSH_CONSTANT + " or " +
      validationOpcodeName + "==" + opcode.LOAD_STRING + " then " +
      "if " + validationCursorName + ">#" + codeName + " then error('VM bytecode operand missing',0); end; " +
      "local " + validationOperandName + "=" + decodeName + "(" + codeName + "[" + validationCursorName + "]); " +
      "if type(" + validationOperandName + ")~='number' or " + validationOperandName + "%1~=0 or " +
        validationOperandName + "<1 or " + validationOperandName + ">#" + constantsName +
        " then error('VM constant index invalid',0); end; " +
      validationCursorName + "=" + validationCursorName + "+1; " +
    "elseif " + validationOpcodeName + "==" + opcode.LOAD_EXTERNAL + " then " +
      "if " + validationCursorName + ">#" + codeName + " then error('VM bytecode operand missing',0); end; " +
      "local " + validationOperandName + "=" + decodeName + "(" + codeName + "[" + validationCursorName + "]); " +
      "if type(" + validationOperandName + ")~='number' or " + validationOperandName + "%1~=0 or " +
        validationOperandName + "<1 or " + validationOperandName + ">#" + externalValuesName +
        " then error('VM external index invalid',0); end; " +
      validationCursorName + "=" + validationCursorName + "+1; " +
    "elseif " + validationOpcodeName + "==" + opcode.JUMP + " or " +
      validationOpcodeName + "==" + opcode.JUMP_IF_FALSE + " or " +
      validationOpcodeName + "==" + opcode.JUMP_IF_FALSE_KEEP + " or " +
      validationOpcodeName + "==" + opcode.JUMP_IF_TRUE_KEEP + " then " +
      "if " + validationCursorName + ">#" + codeName + " then error('VM bytecode operand missing',0); end; " +
      "local " + validationOperandName + "=" + decodeName + "(" + codeName + "[" + validationCursorName + "]); " +
      "if type(" + validationOperandName + ")~='number' or " + validationOperandName + "%1~=0 or " +
        validationOperandName + "<1 or " + validationOperandName + ">#" + codeName + "+1 " +
        "then error('VM jump target invalid',0); end; " +
      validationTargetsName + "[#" + validationTargetsName + "+1]=" + validationOperandName + "; " +
      validationCursorName + "=" + validationCursorName + "+1; " +
    "elseif " + validationOpcodeName + "==" + opcode.CALL + " then " +
      "if " + validationCursorName + ">#" + codeName + " then error('VM bytecode operand missing',0); end; " +
      "local " + validationOperandName + "=" + decodeName + "(" + codeName + "[" + validationCursorName + "]); " +
      "if type(" + validationOperandName + ")~='number' or " + validationOperandName + "%1~=0 or " +
        validationOperandName + "<0 or " + validationOperandName + ">#" + codeName +
        " then error('VM call argument count invalid',0); end; " +
      validationCursorName + "=" + validationCursorName + "+1; " +
    "elseif " + validationOpcodeName + "~=" + opcode.PUSH_NIL + " and " +
      validationOpcodeName + "~=" + opcode.ADD + " and " +
      validationOpcodeName + "~=" + opcode.SUBTRACT + " and " +
      validationOpcodeName + "~=" + opcode.MULTIPLY + " and " +
      validationOpcodeName + "~=" + opcode.DIVIDE + " and " +
      validationOpcodeName + "~=" + opcode.FLOOR_DIVIDE + " and " +
      validationOpcodeName + "~=" + opcode.MODULO + " and " +
      validationOpcodeName + "~=" + opcode.POWER + " and " +
      validationOpcodeName + "~=" + opcode.EQUAL + " and " +
      validationOpcodeName + "~=" + opcode.NOT_EQUAL + " and " +
      validationOpcodeName + "~=" + opcode.LESS_THAN + " and " +
      validationOpcodeName + "~=" + opcode.LESS_OR_EQUAL + " and " +
      validationOpcodeName + "~=" + opcode.GREATER_THAN + " and " +
      validationOpcodeName + "~=" + opcode.GREATER_OR_EQUAL + " and " +
      validationOpcodeName + "~=" + opcode.NEGATE + " and " +
      validationOpcodeName + "~=" + opcode.NOT + " and " +
      validationOpcodeName + "~=" + opcode.LENGTH + " and " +
      validationOpcodeName + "~=" + opcode.CONCAT + " and " +
      validationOpcodeName + "~=" + opcode.NEW_TABLE + " and " +
      validationOpcodeName + "~=" + opcode.GET_TABLE + " and " +
      validationOpcodeName + "~=" + opcode.SET_TABLE + " and " +
      validationOpcodeName + "~=" + opcode.DUP + " and " +
      validationOpcodeName + "~=" + opcode.SWAP +
      " then error('Invalid VM opcode',0); end; end; " +
    "for " + validationTargetIndexName + "=1,#" + validationTargetsName + " do local " +
      validationOperandName + "=" + validationTargetsName + "[" + validationTargetIndexName + "]; " +
      "if " + validationOperandName + "~=#" + codeName + "+1 and not " +
        validationStartsName + "[" + validationOperandName + "] then " +
        "error('VM jump target invalid',0); end; end; ";

  return (
    "local " + helperName + "=(function() " +
    "local " + unpackName + "=table.unpack or unpack; " +
    xorFallback +
    "return function(" + codeName + "," + constantsName + "," +
    keyName + "," + saltName + "," + expectedHash1Name + "," + expectedHash2Name + "," +
    externalValuesName + ") " +
    "local function " + decodeName + "(" + decodedInputName + ") return " +
    xorName + "(" + decodedInputName + "," + keyName + ")-" + saltName + "; end; " +
    integrityGuard +
    bytecodeValidationGuard +
    "local " + stackName + "={}; local " + topName + "=0; local " + pcName + "=1; " +
    "while " + pcName + "<=#" + codeName + " do " +
    "local " + opcodeName + "=" + decodeName + "(" + codeName + "[" + pcName + "]); " +
    pcName + "=" + pcName + "+1; " +
    dispatch +
    "else error('Invalid VM opcode',0); end; end; " +
    "return " + stackName + "[" + topName + "]; end; end)(); "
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
 * Experimental expression bytecode compiler. Supported expression trees
 * include scalar operators, table constructors, member/index reads,
 * if-expressions and eligible direct calls. Lexical identifier values are
 * captured at their original source location. Statement bodies, methods,
 * closures and general function control flow remain ordinary Luau.
 */
export function virtualizeConstantExpressions(
  source: string,
  program: Program,
  seed: number,
  integrityEnabled = true
): VmTransformResult {
  const candidates = collectVirtualizableExpressions(program);
  if (candidates.length === 0) {
    return { code: source, virtualizedExpressions: 0 };
  }

  const opcode = createOpcodeMap((seed ^ 0x6c8e9cf5) >>> 0);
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
  const helperName = usedNames.has("_wobf") ? nextName() : "_wobf";
  usedNames.add(helperName);
  const nextXorRandom = makeRandom((seed ^ 0x51f15e) >>> 0);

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
    const externalValues: string[] = [];
    compileExpression(expression, instructions, constants, externalValues, opcode);
    shuffleOperandPools(instructions, constants, externalValues, opcode, nextXorRandom);
    const xorKey = 1 + (nextXorRandom() % 255);
    const additiveKey = 1 + (nextXorRandom() % 4095);
    const encodedInstructions = instructions.map((value) => (value + additiveKey) ^ xorKey);
    const [expectedHash1, expectedHash2] = integrityEnabled
      ? checksumBytecode(encodedInstructions)
      : [0, 0];
    const helperCall =
      helperName + "({" + encodedInstructions.join(",") + "},{" +
      constants.join(",") + "}," + xorKey + "," + additiveKey + "," +
      expectedHash1 + "," + expectedHash2 + ",{" + externalValues.join(",") + "})";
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
    usedNames,
    opcode,
    integrityEnabled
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
