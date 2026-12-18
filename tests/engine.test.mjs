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
    "    local message = 'Hello, ' .. name",
    "    return message",
    "end",
    "print(greet('Luau'))"
  ].join("\n");

  const result = obfuscateLuau(source, { seed: 42 });

  assert.ok(result.renamedBindings >= 3);
  assert.ok(result.code.includes(" .. "));
});

test("protects supported ASCII string literals", () => {
  const result = obfuscateLuau('local greeting = "hello"; print(greeting)', {
    seed: 12
  });

  assert.equal(result.protectedStrings, 1);
  assert.ok(result.code.includes("string.char(104,101,108,108,111)"));
  assert.ok(!result.code.includes('"hello"'));
});

test("does not rewrite strings when the original source shadows string", () => {
  const source = 'local string = {}; local greeting = "hello"; print(greeting)';
  const result = obfuscateLuau(source, { seed: 13 });

  assert.equal(result.protectedStrings, 0);
  assert.ok(result.code.includes('"hello"'));
});

test("obfuscates safe integers with meme length arithmetic", () => {
  const result = obfuscateLuau("-- keep 42 here\nlocal count = 42", {
    seed: 14,
    stringProtection: false
  });

  assert.equal(result.obfuscatedNumbers, 1);
  assert.equal(result.memeExpressions, 1);
  assert.ok(result.code.includes('#("free bobux no virus")'));
  assert.ok(result.code.includes('#("free bobux no scam")') ||
            result.code.includes('#("free deobfuscator real and legit 2022 no virus")') ||
            result.code.includes('#("totally legit obfuscator")') ||
            result.code.includes('#("free robux generator")') ||
            result.code.includes('#("no virus trust me bro")'));
  assert.ok(result.code.includes("-- keep 42 here"));
});

test("meme decoys can be disabled without disabling numeric obfuscation", () => {
  const result = obfuscateLuau("local amount = 17", {
    seed: 33,
    memeDecoys: false,
    stringProtection: false,
    renameLocals: false
  });

  assert.equal(result.obfuscatedNumbers, 1);
  assert.equal(result.memeExpressions, 0);
  assert.ok(!result.code.includes("free bobux"));
  assert.ok(result.code.includes("local amount ="));
});

test("inserts meme-table junk blocks before a top-level return", () => {
  const source = "local value = 7\nreturn value";
  const result = obfuscateLuau(source, {
    seed: 15,
    junkBlocks: 3,
    stringProtection: false,
    numericObfuscation: false,
    renameLocals: false
  });

  assert.equal(result.insertedJunkBlocks, 3);
  assert.ok(result.code.indexOf("do local __wf_junk_") < result.code.lastIndexOf("return value"));
  assert.ok(result.code.includes("free bobux no virus"));
  assert.ok(result.code.includes("free deobfuscator real and legit 2022 no virus"));
  assert.ok(result.code.includes("return value"));
});

test("appends junk after source that has no return statement", () => {
  const result = obfuscateLuau("print('done')", {
    seed: 16,
    junkBlocks: 2,
    stringProtection: false,
    numericObfuscation: false,
    renameLocals: false
  });

  assert.equal(result.insertedJunkBlocks, 2);
  assert.ok(result.code.startsWith("print('done')"));
  assert.ok(result.code.includes("do local __wf_junk_"));
});

test("disabled transformations preserve the input byte-for-byte", () => {
  const source = "--!strict\r\nlocal untouched = 1\r\nprint(untouched)\r\n";
  const result = obfuscateLuau(source, {
    renameLocals: false,
    stringProtection: false,
    numericObfuscation: false,
    memeDecoys: false,
    seed: 1
  });

  assert.equal(result.code, source);
  assert.equal(result.renamedBindings, 0);
  assert.equal(result.protectedStrings, 0);
  assert.equal(result.obfuscatedNumbers, 0);
});

test("rejects invalid Luau instead of returning changed output", () => {
  assert.throws(() => obfuscateLuau("local ="));
});

test("rejects junk counts outside the supported range", () => {
  assert.throws(() => obfuscateLuau("print('ok')", { junkBlocks: 51 }));
});