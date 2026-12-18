import assert from "node:assert/strict";
import test from "node:test";
import { obfuscateLuau } from "../.tmp/engine.mjs";

test("renames a local while preserving comments and CRLF line endings", () => {
  const source =
    "--!strict\r\n" +
    "-- keep this comment\r\n" +
    "local score = 10\r\n" +
    "print(score)\r\n";

  const result = obfuscateLuau(source, { seed: 12345 });

  assert.equal(result.renamedBindings, 1);
  assert.ok(result.code.startsWith("--!strict\r\n-- keep this comment\r\n"));
  assert.ok(result.code.includes("\r\n"));
  assert.ok(!result.code.includes("local score"));
  assert.ok(!result.code.includes("print(score)"));
  assert.equal(result.code.split("\n").length, source.split("\n").length);
});

test("renames shadowed locals to different identifiers", () => {
  const source = [
    "local value = 1",
    "do",
    "    local value = 2",
    "    print(value)",
    "end",
    "print(value)"
  ].join("\n");

  const result = obfuscateLuau(source, { seed: 98765 });
  const names = [...result.code.matchAll(/local\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/g)]
    .map((match) => match[1]);

  assert.equal(result.renamedBindings, 2);
  assert.equal(names.length, 2);
  assert.notEqual(names[0], names[1]);
});

test("handles typed parameters and Luau-specific syntax", () => {
  const source = [
    "local function greet(name: string): string",
    "    local message = \"Hello, \" .. name",
    "    return message",
    "end",
    "print(greet(\"Luau\"))"
  ].join("\n");

  const result = obfuscateLuau(source, { seed: 42 });

  assert.ok(result.renamedBindings >= 3);
  assert.ok(result.code.includes(" .. "));
});

test("disabled local renaming leaves the original input byte-for-byte unchanged", () => {
  const source = "--!strict\r\nlocal untouched = 1\r\nprint(untouched)\r\n";
  const result = obfuscateLuau(source, {
    renameLocals: false,
    seed: 1
  });

  assert.equal(result.code, source);
  assert.equal(result.renamedBindings, 0);
});

test("rejects invalid Luau instead of returning changed output", () => {
  assert.throws(() => obfuscateLuau("local ="));
});