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
    antiTamper: false
  });

  assert.equal(result.antiTamperApplied, false);
  assert.equal(result.code, source);
});

test("empty and comment-only files do not receive a runtime guard", () => {
  for (const source of ["", "-- only a comment", "--!strict\n-- no statements"]) {
    const result = obfuscateLuau(source, minimalOptions);
    assert.equal(result.antiTamperApplied, false);
    assert.equal(result.code, source);
  }
});
