import assert from "node:assert/strict";
import test from "node:test";
import { obfuscateLuau } from "../.tmp/engine.mjs";

const minimalOptions = {
  seed: 123456,
  renameLocals: false,
  stringProtection: false,
  numericObfuscation: false,
  memeDecoys: false
};

test("anti-tamper guard is enabled by default and inserted before user code", () => {
  const result = obfuscateLuau("--!strict\nprint('hello')", minimalOptions);

  assert.equal(result.antiTamperApplied, true);
  assert.equal(result.debugDetectionApplied, false);
  assert.ok(result.code.startsWith("--!strict\n"));
  assert.ok(result.code.includes("Nice try."));
  assert.ok(result.code.includes('GetService("RunService")'));
  assert.ok(result.code.indexOf("do local ") > result.code.indexOf("--!strict"));
  assert.ok(result.code.indexOf("print('hello')") > result.code.indexOf("Nice try."));
});

test("anti-tamper can be disabled without changing other output", () => {
  const source = "--!strict\nprint('hello')";
  const result = obfuscateLuau(source, {
    ...minimalOptions,
    antiTamper: false,
    hookDetection: false,
    debugDetection: false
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

test("hook environment detection is enabled by default", () => {
  const result = obfuscateLuau("print('hello')", minimalOptions);

  assert.equal(result.hookDetectionApplied, true);
  assert.ok(result.code.includes("getgenv"));
  assert.ok(result.code.includes("hookfunction"));
  assert.ok(result.code.includes("hookmetamethod"));
  assert.ok(result.code.includes('["hookfunction"]'));
  assert.ok(result.code.includes("getfenv"));
  assert.ok(result.code.includes(",0)"));
  assert.ok(result.code.includes(",1)"));
  assert.ok(!result.code.includes("rawget"));
  assert.ok(result.code.includes("Nice try."));
  assert.ok(result.code.indexOf("Nice try.") < result.code.indexOf("print('hello')"));
  assert.equal((result.code.match(/do local /g) ?? []).length, 1);
});

test("hook environment detection can be disabled independently", () => {
  const result = obfuscateLuau("print('hello')", {
    ...minimalOptions,
    hookDetection: false
  });

  assert.equal(result.hookDetectionApplied, false);
  assert.ok(result.code.includes("Nice try."));
  assert.ok(result.code.includes("GetService(\"RunService\")"));
  assert.ok(!result.code.includes("getgenv"));
  assert.ok(!result.code.includes("hookfunction"));
});

test("debug environment detection includes the requested runtime probes", () => {
  const result = obfuscateLuau("print('hello')", {
    ...minimalOptions,
    debugDetection: true
  });

  assert.equal(result.debugDetectionApplied, true);
  assert.ok(result.code.includes(".gethook"));
  assert.ok(result.code.includes(".getinfo"));
  assert.ok(result.code.includes(".getconstant"));
  assert.ok(result.code.includes(".getprotos"));
  assert.ok(result.code.includes(".getconstants"));
  assert.ok(result.code.includes(".dump"));
  assert.ok(result.code.includes("tostring"));
  assert.ok(result.code.includes("Nice try."));
});

test("debug environment detection can be disabled independently", () => {
  const result = obfuscateLuau("print('hello')", {
    ...minimalOptions,
    debugDetection: false,
    antiTamper: false,
    hookDetection: false
  });

  assert.equal(result.debugDetectionApplied, false);
  assert.equal(result.code, "print('hello')");
});

test("debug detection can run without the other guard checks", () => {
  const result = obfuscateLuau("print('hello')", {
    ...minimalOptions,
    antiTamper: false,
    hookDetection: false,
    debugDetection: true
  });

  assert.equal(result.antiTamperApplied, false);
  assert.equal(result.hookDetectionApplied, false);
  assert.equal(result.debugDetectionApplied, true);
  assert.ok(result.code.includes(".gethook"));
  assert.ok(result.code.includes("tostring"));
});
