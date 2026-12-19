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
  return "return(function(...)\n" + source + (source.endsWith("\n") ? "" : "\n") + "end)(...)";
}

test("Anti-Tamper checks executor debug APIs before user code", () => {
  const result = obfuscateLuau("--!strict\nprint('hello')", minimalOptions);

  assert.equal(result.antiTamperApplied, true);
  assert.equal(result.debugDetectionApplied, true);
  assert.equal(result.hookDetectionApplied, true);
  assert.ok(result.code.includes('type(debug.getinfo)=="function"'));
  assert.ok(result.code.includes('type(debug.gethook)=="function"'));
  assert.ok(result.code.includes('type(debug.getconstant)=="function"'));
  assert.ok(result.code.includes('type(debug.getconstants)=="function"'));
  assert.ok(result.code.includes("pcall(getfenv,0)"));
  assert.ok(result.code.includes('print("Nice try!")'));
  assert.ok(result.code.includes("pcall(tostring,{})"));
  assert.ok(result.code.indexOf("Nice try!") < result.code.indexOf("print('hello')"));
  assert.ok(result.code.startsWith("return(function(...)\n--!strict\n"));
});

test("debug inspection API family is included in the guard", () => {
  const code = obfuscateLuau("print('probe')", minimalOptions).code;
  for (const name of [
    "getinfo", "gethook", "getconstant", "getconstants",
    "getupvalue", "getupvalues", "getproto", "getprotos",
    "getstack", "getregistry", "getlocal", "getlocals"
  ]) {
    assert.ok(code.includes("debug." + name), "missing debug." + name);
  }
});

test("Anti-Tamper remains opt-in and disabled output is untouched", () => {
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
