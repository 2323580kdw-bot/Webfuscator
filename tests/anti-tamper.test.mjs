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

test("Anti-Tamper validates required Roblox runtime APIs without probing debug APIs", () => {
  const result = obfuscateLuau("--!strict\nprint('hello')", minimalOptions);

  assert.equal(result.antiTamperApplied, true);
  assert.equal(result.debugDetectionApplied, false);
  assert.equal(result.hookDetectionApplied, false);
  assert.ok(result.code.startsWith("--!strict\n"));
  assert.ok(result.code.includes('GetService("RunService")'));
  assert.ok(result.code.includes("typeof"));
  assert.ok(!result.code.includes(".gethook"));
  assert.ok(!result.code.includes(".getinfo"));
  assert.ok(!result.code.includes(".getconstant"));
  assert.ok(!result.code.includes(".getprotos"));
  assert.ok(!result.code.includes(".getconstants"));
  assert.ok(!result.code.includes("getgenv"));
  assert.ok(!result.code.includes("hookfunction"));
  assert.ok(result.code.indexOf("do local ") > result.code.indexOf("--!strict"));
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
  assert.equal(result.code, source);
});

test("empty and comment-only files do not receive a runtime guard", () => {
  for (const source of ["", "-- only a comment", "--!strict\n-- no statements"]) {
    const result = obfuscateLuau(source, minimalOptions);
    assert.equal(result.antiTamperApplied, false);
    assert.equal(result.hookDetectionApplied, false);
    assert.equal(result.debugDetectionApplied, false);
    assert.equal(result.code, source);
  }
});

test("legacy Hook Detection option does not reject executor environments", () => {
  const source = "print('executor-compatible')";
  const result = obfuscateLuau(source, {
    ...minimalOptions,
    antiTamper: false,
    hookDetection: true
  });

  assert.equal(result.hookDetectionApplied, false);
  assert.equal(result.debugDetectionApplied, false);
  assert.equal(result.code, source);
  assert.ok(!result.code.includes("hookfunction"));
  assert.ok(!result.code.includes("getgenv"));
});
