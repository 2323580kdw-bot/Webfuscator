import assert from "node:assert/strict";
import test from "node:test";
import { obfuscateLuau } from "../.tmp/engine.mjs";

function countOccurrences(source, value) {
  return source.split(value).length - 1;
}

function wrapped(source) {
  return "return(function(...)\n" + source + (source.endsWith("\n") ? "" : "\n") + "end)(...)";
}

test("renames a local while preserving comments and CRLF line endings", () => {
  const source =
    "--!strict\r\n" +
    "-- keep this comment\r\n" +
    "local score = 10\r\n" +
    "print(score)\r\n";

  const result = obfuscateLuau(source, { seed: 12345, stringEncryption: false });

  assert.equal(result.renamedBindings, 1);
  assert.ok(result.code.startsWith("return(function(...)\n"));
  assert.equal(result.hookDetectionApplied, false);
  assert.equal(result.debugDetectionApplied, false);
  assert.ok(result.code.indexOf("return(function(...)") < result.code.indexOf("VM: runtime integrity check failed"));
  assert.ok(result.code.includes("return(function(...)\n--!strict\r\n-- keep this comment\r\n"));
  assert.ok(result.code.includes("\r\n"));
  assert.ok(!result.code.includes("local score"));
  assert.ok(!result.code.includes("print(score)"));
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

  const result = obfuscateLuau(source, {
    seed: 98765,
    antiTamper: false,
    hookDetection: false,
    stringEncryption: false,
    memeDecoys: false
  });
  const junkStart = result.code.indexOf("\ndo local ");
  const transformedProgram =
    junkStart >= 0 ? result.code.slice(0, junkStart) : result.code;
  const names = [
    ...transformedProgram.matchAll(/local\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/g)
  ].map((match) => match[1]);

  assert.ok(result.renamedBindings >= 2);
  assert.equal(names.length, 2);
  assert.notEqual(names[0], names[1]);
  assert.ok(names.every((name) => !name.startsWith("__wf_")));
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

test("preserves Roblox APIs and standard Luau library globals", () => {
  const source = [
    "local function useRoblox(player)",
    "  local part = Instance.new('Part')",
    "  part.Position = Vector3.new(1, 2, 3)",
    "  part.CFrame = CFrame.new(part.Position)",
    "  part.Size = Vector3.one",
    "  local size = UDim2.fromScale(1, 1)",
    "  local color = Color3.fromRGB(255, 0, 0)",
    "  local material = Enum.Material.Plastic",
    "  local count = bit32.band(7, 3)",
    "  local bytes = buffer.create(4)",
    "  local letter = utf8.char(65)",
    "  local rounded = math.floor(1.5)",
    "  local joined = table.concat({'a', 'b'})",
    "  task.wait()",
    "  return part, size, color, material, count, bytes, letter, rounded, joined, game, workspace, script",
    "end"
  ].join("\n");

  const result = obfuscateLuau(source, { seed: 777 });

  for (const fragment of [
    "Instance.new",
    "Vector3.new",
    "CFrame.new",
    "UDim2.fromScale",
    "Color3.fromRGB",
    "Enum.Material",
    "bit32.band",
    "buffer.create",
    "utf8.char",
    "math.floor",
    "table.concat",
    "task.wait",
    "game",
    "workspace",
    "script"
  ]) {
    assert.ok(result.code.includes(fragment), "missing runtime API: " + fragment);
  }

  assert.ok(!result.code.includes("local part ="));
  assert.ok(!result.code.includes("local rounded ="));
});

test("encrypts supported ASCII string literals with a runtime decoder", () => {
  const result = obfuscateLuau('local greeting = "hello"; print(greeting)', {
    seed: 12,
    renameLocals: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false
  });

  assert.equal(result.protectedStrings, 1);
  assert.equal(result.encryptedStrings, 1);
  assert.ok(result.code.includes("string.char,table.concat"));
  assert.ok(result.code.includes("%256"));
  assert.ok(!result.code.includes('"hello"'));
  assert.ok(!result.code.includes("string.char(104,101,108,108,111)"));
});

test("encrypts empty and Unicode string literals as UTF-8 bytes", () => {
  const source = 'local greeting = "こんにちは 🌙"; local empty = ""';
  const result = obfuscateLuau(source, {
    seed: 128,
    renameLocals: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    hookDetection: false,
    stringEncryption: true
  });

  assert.equal(result.protectedStrings, 2);
  assert.equal(result.encryptedStrings, 2);
  assert.ok(result.code.includes("string.char,table.concat"));
  assert.ok(!result.code.includes("こんにちは"));
  assert.ok(!result.code.includes("🌙"));
  assert.ok(!result.code.includes('= ""'));
});


test("protects strings safely inside print calls and Lua call-sugar syntax", () => {
  const source = [
    "local old_rawget = rawget",
    "rawget = function(t, k)",
    '  print("[RAWGET]", tostring(t), tostring(k))',
    '  warn "[RAWGET]"',
    "  return old_rawget(t, k)",
    "end"
  ].join("\n");

  const result = obfuscateLuau(source, {
    seed: 818,
    renameLocals: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false
  });

  assert.equal(result.protectedStrings, 2);
  assert.equal(result.encryptedStrings, 2);
  assert.ok(result.code.includes("print(("));
  assert.ok(result.code.includes("warn ("));
  assert.ok(result.code.includes("string.char,table.concat"));
  assert.ok(!result.code.includes('print("[RAWGET]"'));
  assert.ok(!result.code.includes('warn "[RAWGET]"'));
});

test("CFG flattening converts simple top-level call-only branches", () => {
  const result = obfuscateLuau([
    "if ready then",
    "  startRound()",
    "else",
    "  stopRound()",
    "end"
  ].join("\n"), {
    seed: 1919,
    renameLocals: false,
    stringProtection: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    cfgFlattening: true
  });

  assert.equal(result.flattenedIfStatements, 1);
  assert.ok(result.code.includes("repeat"));
  assert.ok(result.code.includes("startRound()"));
  assert.ok(result.code.includes("stopRound()"));
  assert.ok(result.code.includes("if ready then"));
});

test("CFG flattening supports branch-local declarations and compound assignments", () => {
  const source = [
    "local total = 1",
    "if ready then",
    "  local factor = 2",
    "  total += factor",
    "else",
    '  local marker = "-- this is a string, not a comment"',
    "  total = total + 3",
    "end",
    "return total"
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 1923,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    cfgFlattening: true
  });

  assert.equal(result.flattenedIfStatements, 1);
  assert.ok(result.code.includes("local factor = 2"));
  assert.ok(result.code.includes("total += factor"));
  assert.ok(result.code.includes("local marker ="));
  assert.ok(result.code.includes("return total"));
  assert.ok(result.code.includes("repeat "));
  assert.ok(result.code.includes("until "));
});

test("CFG flattening supports branch-local declarations and final returns", () => {
  const source = "if ready then local value = 1 else return end";
  const result = obfuscateLuau(source, {
    seed: 1920,
    renameLocals: false,
    stringProtection: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    cfgFlattening: true
  });

  assert.equal(result.flattenedIfStatements, 1);
  assert.ok(result.code.includes("local value = 1"));
  assert.ok(result.code.includes("return"));
  assert.ok(result.code.includes("repeat "));
  assert.ok(result.code.includes("until "));
});

test("CFG flattening leaves commented branches untouched", () => {
  const source = "if ready then -- keep this comment\n startRound() else stopRound() end";
  const result = obfuscateLuau(source, {
    seed: 1921,
    renameLocals: false,
    stringProtection: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    cfgFlattening: true
  });

  assert.equal(result.flattenedIfStatements, 0);
  assert.equal(result.code, wrapped(source));
});

test("random junk emits varied local-only expressions without throwaway tables", () => {
  const result = obfuscateLuau("print('ok')", {
    seed: 1922,
    renameLocals: false,
    stringProtection: false,
    numericObfuscation: false,
    memeDecoys: true,
    antiTamper: false,
    hookDetection: false
  });

  assert.equal(result.insertedJunkBlocks, 3);
  assert.equal(result.memeExpressions, 0);
  assert.ok(result.code.includes("do local "));
  assert.ok(!result.code.includes("free bobux"));
  assert.ok(!result.code.includes("= { ["));
});

test("bytecode VM virtualizes simple direct calls and encrypts their string arguments", () => {
  const result = obfuscateLuau('print("hello world")', {
    seed: 1817,
    renameLocals: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    stringEncryption: true,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.ok(result.code.includes("table.unpack or unpack"));
  assert.ok(result.code.includes("(bit32 and bit32.bxor) or (bit and bit.bxor)"));
  assert.ok(result.code.includes("bit32.bxor"));

  assert.match(result.code, /[A-Za-z_][A-Za-z0-9_]*\(\{[0-9,]+\},\{/);
  assert.ok(result.code.includes("string.char,table.concat"));
  assert.ok(result.encryptedStrings >= 1);
  assert.ok(!result.code.includes("hello world"));
  assert.ok(!result.code.includes('print("hello world")'));
});

test("string encryption can be disabled independently", () => {
  const result = obfuscateLuau('print("hello world")', {
    seed: 1816,
    renameLocals: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    stringEncryption: false
  });

  assert.equal(result.encryptedStrings, 0);
  assert.ok(result.code.includes('"hello world"'));
  assert.ok(!result.code.includes("string.char,table.concat"));
});

test("VM validates bytecode structure even when the integrity checksum is disabled", () => {
  const result = obfuscateLuau("local total = (10 + 2) * 3", {
    seed: 1818,
    renameLocals: false,
    stringProtection: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    hookDetection: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.ok(result.code.includes("VM bytecode operand missing"));
  assert.ok(result.code.includes("VM constant index invalid"));
  assert.ok(result.code.includes("VM external index invalid"));
  assert.ok(result.code.includes("VM jump target invalid"));
  assert.ok(result.code.includes("VM call argument count invalid"));
});

test("VM virtualization compiles supported pure expressions into bytecode", () => {
  const result = obfuscateLuau("local total = (10 + 2) * 3\nreturn total", {
    seed: 1818,
    renameLocals: false,
    stringProtection: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.ok(result.code.includes("Invalid VM opcode"));
  assert.ok(result.code.includes("return total"));
  assert.match(result.code, /[A-Za-z_][A-Za-z0-9_]*\(\{[0-9,]+\},\{/);
});

test("VM virtualizes eligible inner calls inside otherwise unsupported expressions", () => {
  const source = "local result = math.floor(3.5) + 1";
  const result = obfuscateLuau(source, {
    seed: 1819,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.ok(result.code.includes("math"));
  assert.ok(result.code.includes('"floor"'));
  assert.ok(result.code.includes("Invalid VM opcode"));
  assert.notEqual(result.code, source);
});

test("VM virtualization selects the largest nested expression once", () => {
  const result = obfuscateLuau("return ((2 + 3) * 4)", {
    seed: 1820,
    renameLocals: false,
    stringProtection: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
});

test("string encryption still works when user code shadows the string library", () => {
  const source = 'local string = {}; local greeting = "hello"; print(greeting)';
  const result = obfuscateLuau(source, {
    seed: 13,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    renameLocals: false
  });

  assert.equal(result.encryptedStrings, 1);
  assert.ok(!result.code.includes('"hello"'));
});

test("string encryption captures its decoder dependency before string.char is reassigned", () => {
  const source = 'string.char = function(...) return "" end; local greeting = "hello"';
  const result = obfuscateLuau(source, {
    seed: 131,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    renameLocals: false
  });

  assert.equal(result.encryptedStrings, 2);
  assert.ok(!result.code.includes('"hello"'));
  assert.ok(!result.code.includes('""'));
  assert.ok(result.code.indexOf("string.char,table.concat") < result.code.indexOf("string.char ="));
});

test("obfuscates safe integers without adding recognizable meme text", () => {
  const result = obfuscateLuau("-- keep 42 here\nlocal count = 42", {
    seed: 14,
    stringProtection: false
  });

  assert.equal(result.obfuscatedNumbers, 1);
  assert.equal(result.memeExpressions, 0);
  assert.equal(result.insertedJunkBlocks, 3);
  assert.ok(!result.code.includes("free bobux"));
  assert.ok(!result.code.includes("totally legit obfuscator"));
  assert.ok(result.code.includes("-- keep 42 here"));
  assert.ok(!result.code.includes("#(" + "42"));
});

test("random junk can be disabled without disabling numeric obfuscation", () => {
  const result = obfuscateLuau("local amount = 17", {
    seed: 33,
    memeDecoys: false,
    stringProtection: false,
    renameLocals: false
  });

  assert.equal(result.obfuscatedNumbers, 1);
  assert.equal(result.memeExpressions, 0);
  assert.equal(result.insertedJunkBlocks, 0);
  assert.ok(!result.code.includes("free bobux"));
  assert.ok(result.code.includes("local amount ="));
});

test("inserts a randomized filler block into a short script", () => {
  const result = obfuscateLuau("local answer = 42\nreturn answer", {
    seed: 15,
    stringProtection: false,
    numericObfuscation: false,
    renameLocals: false
  });

  assert.equal(result.memeExpressions, 0);
  assert.equal(result.insertedJunkBlocks, 3);
  assert.ok(result.code.includes("do local "));
  assert.ok(!result.code.includes("free bobux"));
  assert.ok(result.code.indexOf("do local ") < result.code.lastIndexOf("return answer"));
  assert.ok(!result.code.includes("__wf_junk"));
});

test("uses two varied filler blocks for a long script", () => {
  const source = "-- " + "x".repeat(13_000) + "\nreturn true";
  const result = obfuscateLuau(source, {
    seed: 151,
    stringProtection: false,
    numericObfuscation: false,
    renameLocals: false
  });

  assert.equal(result.memeExpressions, 0);
  assert.equal(result.insertedJunkBlocks, 5);
  assert.ok(!result.code.includes("free bobux"));
  assert.ok(!result.code.includes("totally legit obfuscator"));
});

test("requested junk filler count is preserved without meme strings", () => {
  const result = obfuscateLuau("local value = 7\nreturn value", {
    seed: 16,
    junkBlocks: 4,
    memeDecoys: true,
    stringProtection: false,
    numericObfuscation: false,
    renameLocals: false
  });

  assert.equal(result.insertedJunkBlocks, 4);
  assert.equal(result.memeExpressions, 0);
  assert.ok(result.code.includes("return value"));
  assert.ok(!result.code.includes("free bobux"));
});

test("still inserts ordinary junk when meme decoys are disabled", () => {
  const result = obfuscateLuau("print('done')", {
    seed: 17,
    junkBlocks: 2,
    memeDecoys: false,
    stringProtection: false,
    numericObfuscation: false,
    renameLocals: false,
    antiTamper: false,
    hookDetection: false
  });

  assert.equal(result.insertedJunkBlocks, 2);
  assert.equal(result.memeExpressions, 0);
  assert.ok(result.code.includes("print('done')"));
  assert.ok(result.code.includes("do local "));
  assert.ok(!result.code.includes("free bobux"));
});

test("disabled transformations preserve source inside the immediately invoked wrapper", () => {
  const source = "--!strict\r\nlocal untouched = 1\r\nprint(untouched)\r\n";
  const result = obfuscateLuau(source, {
    renameLocals: false,
    stringProtection: false,
    numericObfuscation: false,
    memeDecoys: false,
    antiTamper: false,
    hookDetection: false,
    seed: 1
  });

  assert.equal(result.code, wrapped(source));
  assert.equal(result.renamedBindings, 0);
  assert.equal(result.protectedStrings, 0);
  assert.equal(result.obfuscatedNumbers, 0);
});

test("generates randomized local-name lengths", () => {
  const source = Array.from({ length: 14 }, (_, index) =>
    "local value" + index + " = " + index
  ).join("\n");
  const result = obfuscateLuau(source, {
    seed: 481516,
    stringEncryption: false,
    randomJunk: false,
    antiTamper: false,
    hookDetection: false
  });
  const names = [...result.code.matchAll(/local\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/g)]
    .map(match => match[1]);
  assert.ok(names.length >= 14);
  assert.ok(new Set(names.map(name => name.length)).size > 1);
});

test("Anti-Tamper adds a dual checksum guard to generated VM bytecode", () => {
  const result = obfuscateLuau('print("integrity")', {
    seed: 4141,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: true,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.ok(result.code.includes("VM bytecode integrity check failed"));
  assert.ok(result.code.includes("%65521"));
  assert.ok(result.code.includes("%65519"));
});

test("VM bytecode checksum can be disabled with Anti-Tamper", () => {
  const result = obfuscateLuau('print("integrity")', {
    seed: 4142,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.ok(!result.code.includes("VM bytecode integrity check failed"));
});

test("CFG flattening accepts safe assignments and randomizes branch dispatch", () => {
  const source = [
    "local total = 0",
    "if ready then",
    "  total = 10",
    "else",
    "  total = 20",
    "end",
    "return total"
  ].join("\n");
  const options = {
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    cfgFlattening: true
  };

  const first = obfuscateLuau(source, { ...options, seed: 501 });
  const second = obfuscateLuau(source, { ...options, seed: 502 });

  assert.equal(first.flattenedIfStatements, 1);
  assert.equal(second.flattenedIfStatements, 1);
  assert.match(first.code, /total\s*=\s*10/);
  assert.match(first.code, /total\s*=\s*20/);
  assert.ok(first.code.includes("return total"));
  assert.notEqual(first.code, second.code);
});

test("VM bytecode and dispatch layout vary with the output seed", () => {
  const source = 'print("seeded vm")';
  const options = {
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    hookDetection: false,
    vmVirtualization: true
  };
  const first = obfuscateLuau(source, { ...options, seed: 101 });
  const second = obfuscateLuau(source, { ...options, seed: 202 });
  assert.equal(first.virtualizedExpressions, 1);
  assert.equal(second.virtualizedExpressions, 1);
  assert.notEqual(first.code, second.code);
  const dispatchIds = [...first.code.matchAll(/==([0-9]{3,5})/g)]
    .map((match) => Number(match[1]));
  assert.ok(dispatchIds.length >= 25, "expected randomized VM dispatch identifiers");
  assert.ok(dispatchIds.every((value) => value > 255),
    "VM opcodes should use sparse 16-bit identifiers");
  assert.ok(first.code.includes("local _wobf=(function()"),
    "VM helper should use the compact IIFE-style header");
  assert.ok(!first.code.toLowerCase().includes("moonsec"),
    "generated output must not carry another obfuscator's brand");
  assert.ok(!first.code.includes("_msec"),
    "generated output must use the WOBF identity");
});

test("uses Rust-generated junk blocks supplied by the browser WASM backend", () => {
  const rustBlock = "do local RustNoise_7=(0x2a+13)-13 end";
  const result = obfuscateLuau("print('rust junk')", {
    seed: 9191,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    junkBlocks: 1,
    rustJunkBlocks: [rustBlock],
    antiTamper: false
  });

  assert.equal(result.insertedJunkBlocks, 1);
  assert.ok(result.code.includes(rustBlock));
});

test("rejects invalid Luau instead of returning changed output", () => {
  assert.throws(() => obfuscateLuau("local ="));
});

test("rejects junk counts outside the supported range", () => {
  assert.throws(() => obfuscateLuau("print('ok')", { junkBlocks: 51 }));
});


test("CFG flattening reaches safe branches inside functions and loops", () => {
  const source = [
    "local function tick()",
    "  if ready then startRound() else stopRound() end",
    "  while active do",
    "    if paused then waitRound() else resumeRound() end",
    "  end",
    "end"
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 606,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    cfgFlattening: true
  });

  assert.equal(result.flattenedIfStatements, 2);
  assert.ok(result.code.includes("startRound()"));
  assert.ok(result.code.includes("resumeRound()"));
  assert.equal(countOccurrences(result.code, "repeat "), 2);
  assert.equal(countOccurrences(result.code, "until "), 2);
});

test("VM loads lexical values and preserves nil argument positions", () => {
  const source = [
    "local left = 10",
    "local right = 20",
    "local function sink(...) end",
    "sink(left + right, nil, left)"
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 707,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  const externalPool = result.code.match(/,\{([^}]*)\}\)/)?.[1].split(",").sort();
  assert.deepEqual(externalPool, ["left", "left", "right", "sink"]);
  assert.match(result.code, /\[[A-Za-z_][A-Za-z0-9_]*\]=nil;/);
  assert.ok(result.code.includes("table.unpack or unpack"));
});

test("VM can virtualize nil-based unary expressions", () => {
  const result = obfuscateLuau("return not nil", {
    seed: 708,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.ok(result.code.includes("Invalid VM opcode"));
});


test("VM virtualizes an inner direct call without lifting the outer call", () => {
  const source = "print(tostring(value))";
  const result = obfuscateLuau(source, {
    seed: 709,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.match(result.code, /print\([A-Za-z_][A-Za-z0-9_]*\(\{/);
  assert.ok(result.code.includes("tostring"));
});


test("VM call helper propagates multiple return values", () => {
  const source = [
    "local function getPair() return 1, 2 end",
    "local first, second = getPair()"
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 710,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.match(result.code, /local first, second = [A-Za-z_][A-Za-z0-9_]*\(\{/);
  assert.ok(result.code.includes("getPair"));
});

test("VM virtualizes bit32 XOR calls and length expressions", () => {
  const source = [
    "local mask = 7",
    "local value = 3",
    'return bit32.bxor(mask, value), #"abc"'
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 711,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 2);
  assert.ok(result.code.includes("bit32.bxor"));
  assert.ok(result.code.includes("]=#"));
  assert.ok(result.code.includes("Invalid VM opcode"));
});


test("VM uses a different XOR key for each bytecode chunk", () => {
  const result = obfuscateLuau([
    "local left = 1",
    "local right = 2",
    "sink(left)",
    "sink(right)"
  ].join("\n"), {
    seed: 712,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    vmVirtualization: true
  });

  const keys = [...result.code.matchAll(/_wobf\(\{[^}]*\},\{[^}]*\},([0-9]+),[0-9]+,[0-9]+,[0-9]+,\{[^}]*\}\)/g)]
    .map((match) => Number(match[1]));
  assert.equal(result.virtualizedExpressions, 2);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});


test("wraps every generated chunk in an immediately invoked vararg function", () => {
  const source = [
    "local function relay(...)",
    "  return ...",
    "end",
    "return relay(1, 2, 3)"
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 713,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    vmVirtualization: false,
    cfgFlattening: false
  });

  assert.ok(result.code.startsWith("return(function(...)\n"));
  assert.ok(result.code.includes("local function relay(...)"));
  assert.ok(result.code.includes("return relay(1, 2, 3)"));
  assert.ok(result.code.endsWith("\nend)(...)"));
});


test("supports a custom WebfuscatorV2 wrapper start and end", () => {
  const wrapperStart = "local WebfuscatorV2 = (function(...)\n";
  const wrapperEnd = "end)\nreturn WebfuscatorV2";
  const result = obfuscateLuau("return ...", {
    seed: 8181,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    hookDetection: false,
    wrapperStart,
    wrapperEnd
  });

  assert.ok(result.code.startsWith(wrapperStart));
  assert.ok(result.code.endsWith(wrapperEnd));
  assert.ok(result.code.includes("return ..."));
  assert.throws(() => obfuscateLuau("print('x')", {
    antiTamper: false,
    wrapperStart
  }), /must be supplied together/);
});


test("CFG flattening preserves returns in flattened branches", () => {
  const source = [
    "local function choose(value)",
    "  if value then",
    "    return 1",
    "  else",
    "    return 2",
    "  end",
    "end",
    "return choose(true)"
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 9917,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    cfgFlattening: true
  });

  assert.equal(result.flattenedIfStatements, 1);
  assert.ok(result.code.includes("return 1"));
  assert.ok(result.code.includes("return 2"));
  assert.ok(result.code.includes("repeat "));
  assert.ok(result.code.includes("until "));
});


test("VM compiles table constructors, member and index reads, and if-expressions", () => {
  const source = [
    "local profile = {name = 'user', stats = {score = 4}}",
    "local choice = if profile.stats.score > 2 then profile.name else 'none'",
    "return {chosen = choice, value = profile['stats']['score']}"
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 2828,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    hookDetection: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 3);
  assert.ok(result.code.includes("Invalid VM opcode"));
  assert.ok(result.code.includes("Invalid VM opcode"));
  assert.ok(result.code.includes("local profile"));
  assert.ok(result.code.includes("return"));
});

test("VM call opcode preserves multiple return values from a direct call", () => {
  const source = [
    "local function pair() return 1, 2 end",
    "local first, second = pair()",
    "return first, second"
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 2829,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    hookDetection: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.ok(result.code.includes("table.unpack or unpack"));
  assert.ok(result.code.includes("local first, second"));
});


test("shared parser rejects oversized UTF-8 Luau before transformation", () => {
  const oversizedAscii = "x".repeat(2 * 1024 * 1024 + 1);
  assert.throws(() => obfuscateLuau(oversizedAscii), /2 MiB parser limit/);

  const oversizedUtf8 = "é".repeat(1_048_577);
  assert.throws(() => obfuscateLuau(oversizedUtf8), /2 MiB parser limit/);
});


test("VM preserves Luau short-circuit values for and/or", () => {
  const source = [
    'local first = false and "skip"',
    'local second = "left" or "right"',
    'local third = nil or "fallback"',
    'local fourth = true and "take"',
    "return first, second, third, fourth"
  ].join("\n");
  const result = obfuscateLuau(source, {
    seed: 3838,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    hookDetection: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 4);
  assert.ok(!result.code.includes('false and "skip"'));
  assert.ok(!result.code.includes('"left" or "right"'));
  assert.ok(!result.code.includes('nil or "fallback"'));
});

test("VM compiles colon method calls with the receiver as self", () => {
  const result = obfuscateLuau('return ("abcdef"):sub(2, 4)', {
    seed: 3839,
    renameLocals: false,
    stringEncryption: false,
    numericObfuscation: false,
    randomJunk: false,
    antiTamper: false,
    hookDetection: false,
    vmVirtualization: true
  });

  assert.equal(result.virtualizedExpressions, 1);
  assert.ok(result.code.includes("Invalid VM opcode"));
  assert.ok(!result.code.includes(":sub("));
  assert.ok(result.code.includes("table.unpack or unpack"));
});
