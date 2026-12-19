import { tokenize } from "luau-parser";
import { createUniqueNameGenerator } from "./names";

type PositionedToken = {
  type: string;
  value?: string;
  line?: { start: number };
  column?: { start: number };
};

export interface AntiTamperResult {
  code: string;
  applied: boolean;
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

function findFirstCodeOffset(source: string, tokens: PositionedToken[]): number | null {
  const firstToken = tokens.find((token) => token.type !== "EOF");
  if (!firstToken) return null;

  const line = firstToken.line?.start;
  const column = firstToken.column?.start;
  const lineOffsets = buildLineOffsets(source);
  const lineOffset = line === undefined ? undefined : lineOffsets[line - 1];

  if (
    lineOffset === undefined ||
    column === undefined ||
    !Number.isInteger(column) ||
    column < 1
  ) {
    throw new Error("Could not locate the first Luau token for anti-tamper insertion.");
  }

  const offset = lineOffset + column - 1;

  if (offset < 0 || offset > source.length) {
    throw new Error("Anti-tamper insertion position is outside the input.");
  }

  return offset;
}

/**
 * Adds a small Roblox-runtime sanity guard before the user's first statement.
 *
 * This detects missing or replaced core APIs and an invalid Roblox runtime
 * context. It is not cryptographic source integrity and does not attempt to
 * block debuggers or analysis tools.
 */
export function injectAntiTamperGuard(
  source: string,
  seed: number
): AntiTamperResult {
  const tokens = tokenize(source) as PositionedToken[];
  const insertionOffset = findFirstCodeOffset(source, tokens);

  if (insertionOffset === null) {
    return { code: source, applied: false };
  }

  const usedNames = new Set(
    tokens
      .filter((token) => token.type === "Identifier" && typeof token.value === "string")
      .map((token) => token.value as string)
  );

  const random = makeRandom((seed ^ 0xa511e9b3) >>> 0);
  const nextName = createUniqueNameGenerator(random, usedNames);
  const [
    typeName,
    typeofName,
    pcallName,
    printName,
    gameName,
    workspaceName,
    taskName,
    stringName,
    tableName,
    mathName,
    okName,
    validName
  ] = Array.from({ length: 12 }, () => nextName());

  const checks = [
    `${typeName}(${typeName}) == "function"`,
    `${typeName}(${typeofName}) == "function"`,
    `${typeName}(${pcallName}) == "function"`,
    `${typeName}(${printName}) == "function"`,
    `${typeofName}(${gameName}) == "Instance"`,
    `${typeofName}(${workspaceName}) == "Instance"`,
    `${typeName}(${taskName}) == "table"`,
    `${typeName}(${stringName}) == "table"`,
    `${typeName}(${tableName}) == "table"`,
    `${typeName}(${mathName}) == "table"`,
    `${typeName}(${taskName}.wait) == "function"`,
    `${typeName}(${stringName}.char) == "function"`,
    `${typeName}(${tableName}.insert) == "function"`,
    `${typeName}(${mathName}.floor) == "function"`,
    `${typeofName}(${gameName}:GetService("RunService")) == "Instance"`
  ].join(" and ");

  const guard =
    "do local " +
    [
      typeName,
      typeofName,
      pcallName,
      printName,
      gameName,
      workspaceName,
      taskName,
      stringName,
      tableName,
      mathName
    ].join(",") +
    " = type,typeof,pcall,print,game,workspace,task,string,table,math; local " +
    okName +
    "," +
    validName +
    " = " +
    pcallName +
    "(function() return " +
    checks +
    " end); if not " +
    okName +
    " or not " +
    validName +
    " then if " +
    pcallName +
    " then " +
    pcallName +
    "(" +
    printName +
    ',"Nice try.") end; return end end;';

  return {
    code:
      source.slice(0, insertionOffset) +
      guard +
      source.slice(insertionOffset),
    applied: true
  };
}


/**
 * Detects common injected runtime APIs associated with function/metamethod
 * hooking. Presence is only a heuristic: it cannot prove that a hook exists,
 * and it does not identify every possible hook implementation.
 */
export function injectHookDetectionGuard(
  source: string,
  seed: number
): AntiTamperResult {
  const tokens = tokenize(source) as PositionedToken[];
  const insertionOffset = findFirstCodeOffset(source, tokens);

  if (insertionOffset === null) {
    return { code: source, applied: false };
  }

  const usedNames = new Set(
    tokens
      .filter((token) => token.type === "Identifier" && typeof token.value === "string")
      .map((token) => token.value as string)
  );

  const random = makeRandom((seed ^ 0x63d83595) >>> 0);
  const nextName = createUniqueNameGenerator(random, usedNames);
  const [typeName, pcallName, printName, rawgetName, envName, okName, detectedName] =
    Array.from({ length: 7 }, () => nextName());

  // Look up common injected API names in the global environment instead of
  // emitting unresolved identifiers, which would trigger strict Luau analysis.
  // This is a heuristic for modified environments, not proof of a function hook.
  const indicators = [
    "getgenv",
    "hookfunction",
    "hookmetamethod",
    "getrawmetatable",
    "newcclosure",
    "checkcaller"
  ];

  const probe = indicators
    .map((name) => `${rawgetName}(${envName},${JSON.stringify(name)}) ~= nil`)
    .join(" or ");

  const guard =
    "do local " +
    [typeName, pcallName, printName, rawgetName, envName].join(",") +
    " = type,pcall,print,rawget,_G; local " +
    okName +
    "," +
    detectedName +
    " = " +
    pcallName +
    "(function() return " +
    typeName +
    "(" +
    envName +
    ') == "table" and (' +
    probe +
    ") end); if not " +
    okName +
    " then " +
    pcallName +
    "(" +
    printName +
    ',"Nice try."); return end; if ' +
    detectedName +
    " then " +
    pcallName +
    "(" +
    printName +
    ',"Nice try."); return end end;';

  return {
    code:
      source.slice(0, insertionOffset) +
      guard +
      source.slice(insertionOffset),
    applied: true
  };
}
