import assert from "node:assert/strict";
import test from "node:test";
import { obfuscateLuau } from "../.tmp/engine.mjs";

const minimalOptions = {
  seed: 123456,
  renameLocals: false,
  stringProtection: false,
  numericObfuscation: false,
  randomJunk: false
};

function wrapped(source) {
  return "return function(...)\n" + source + (source.endsWith("\n") ? "" : "\n") + "end";
}

test("Anti-Tamper guard runs before the returned function is created", () => {
  const source = "--!strict\nprint('hello')";
  const result = obfuscateLuau(source, minimalOptions);

  assert.equal(result.antiTamperApplied, true);
  assert.equal(result.debugDetectionApplied, true);
  assert.equal(result.hookDetectionApplied, true);
  assert.ok(result.code.startsWith("do local "));
  assert.ok(
    result.code.indexOf("VM: runtime integrity check failed") <
      result.code.indexOf("return function(...)")
  );
  assert.ok(result.code.includes("return function(...)\n--!strict\n"));

  for (const api of [
    ".gethook",
    ".getinfo",
    ".getconstant",
    ".getprotos",
    ".getconstants",
    ".dump"
  ]) {
    assert.ok(result.code.includes(api), "missing runtime probe for " + api);
  }

  assert.ok(result.code.includes("getfenv"));
  assert.ok(result.code.includes("_G"));
  assert.ok(result.code.includes("tostring"));
  assert.ok(result.code.includes("pcall("));
  assert.ok(result.code.includes('.what=="Lua"'));
  assert.ok(result.code.includes("runtime-probe"));
  assert.ok(result.code.includes("error("));
  assert.ok(result.code.includes("if not "));
  assert.ok(!result.code.includes('GetService("RunService")'));
  assert.ok(!result.code.includes("getgenv"));
  assert.ok(!result.code.includes("hookfunction"));
  assert.ok(!/\.gethook\s*\(/.test(result.code));
  assert.ok(result.code.length - wrapped(source).length < 4000, "runtime diagnostic grew unexpectedly");
});

test("debug API probes call optional functions safely and inspect Lua wrappers", () => {
  const result = obfuscateLuau("print('probe')", minimalOptions);
  const code = result.code;

  assert.ok((code.match(/pcall\(/g) ?? []).length >= 10);
  assert.ok(code.includes(".gethook;"));
  assert.ok(code.includes(".getinfo;"));
  assert.ok(code.includes(".getconstant;"));
  assert.ok(code.includes(".getprotos;"));
  assert.ok(code.includes(".getconstants;"));
  assert.ok(code.includes(".dump;"));
  assert.ok(code.includes('.what=="Lua"'));
});

test("getfenv falls back to _G and failed base probes reach the integrity decision", () => {
  const result = obfuscateLuau("print('executor-compatible')", minimalOptions);

  assert.equal(result.antiTamperApplied, true);
  assert.equal(result.hookDetectionApplied, true);
  assert.match(result.code, /type\(getfenv\)=="function" and getfenv\(\)\) or _G/);
  assert.ok(!result.code.includes("return end"));
  assert.ok(result.code.includes("VM: runtime integrity check failed"));
  assert.ok(result.code.includes("error("));
});

test("Anti-Tamper can be disabled without changing otherwise untouched source", () => {
  const source = "--!strict\nprint('hello')";
  const result = obfuscateLuau(source, {
    ...minimalOptions,
    antiTamper: false,
    hookDetection: false
  });

  assert.equal(result.antiTamperApplied, false);
  assert.equal(result.hookDetectionApplied, false);
  assert.equal(result.debugDetectionApplied, false);
  assert.equal(result.code, wrapped(source));
});

test("empty and comment-only files do not receive a runtime guard", () => {
  for (const source of ["", "-- only a comment", "--!strict\n-- no statements"]) {
    const result = obfuscateLuau(source, minimalOptions);
    assert.equal(result.antiTamperApplied, false);
    assert.equal(result.hookDetectionApplied, false);
    assert.equal(result.debugDetectionApplied, false);
    assert.equal(result.code, wrapped(source));
  }
});

test("Hook Detection can be enabled independently from Anti-Tamper", () => {
  const source = "print('executor-compatible')";
  const result = obfuscateLuau(source, {
    ...minimalOptions,
    antiTamper: false,
    hookDetection: true
  });

  assert.equal(result.antiTamperApplied, false);
  assert.equal(result.hookDetectionApplied, true);
  assert.equal(result.debugDetectionApplied, false);
  assert.ok(result.code.startsWith("do local "));
  assert.ok(result.code.includes(".gethook;"));
  assert.ok(result.code.includes('.what=="Lua"'));
  assert.ok(result.code.indexOf("return function(...)") > 0);
});

test("hook probes can be disabled while base Anti-Tamper remains enabled", () => {
  const result = obfuscateLuau("print('base guard')", {
    ...minimalOptions,
    antiTamper: true,
    hookDetection: false
  });

  assert.equal(result.antiTamperApplied, true);
  assert.equal(result.hookDetectionApplied, false);
  assert.equal(result.debugDetectionApplied, true);
  assert.ok(result.code.includes("tostring"));
  assert.ok(!result.code.includes(".gethook;"));
  assert.ok(result.code.indexOf("return function(...)") > 0);
});
