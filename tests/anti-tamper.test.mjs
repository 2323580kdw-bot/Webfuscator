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

test("Anti-Tamper sanity guard runs at the start of the WOBF wrapper", () => {
  const source = "--!strict\nprint('hello')";
  const result = obfuscateLuau(source, minimalOptions);

  assert.equal(result.antiTamperApplied, true);
  assert.equal(result.debugDetectionApplied, false);
  assert.equal(result.hookDetectionApplied, false);
  assert.ok(result.code.startsWith("return(function(...)\n"));
  assert.ok(result.code.indexOf("return(function(...)") <
    result.code.indexOf("VM: runtime integrity check failed"));
  assert.ok(result.code.includes("return(function(...)\n--!strict\n"));
  assert.ok(result.code.includes("pcall(tostring,{})"));
  assert.ok(result.code.includes('error("VM: runtime integrity check failed",0)'));
  assert.ok(!result.code.includes("gethook"));
  assert.ok(!result.code.includes("getconstants"));
  assert.ok(!result.code.includes('.what=="Lua"'));
  assert.ok(!result.code.includes('print("Nice try!")'));
  assert.ok(result.code.length - wrapped(source).length < 700,
    "runtime sanity guard grew unexpectedly");
});

test("runtime sanity probe uses pcall result and preserves error() failure behavior", () => {
  const result = obfuscateLuau("print('probe')", minimalOptions);
  const code = result.code;

  assert.ok(code.includes("pcall(tostring,{})"));
  assert.match(code, /if not [A-Za-z_][A-Za-z0-9_]* or type\([A-Za-z_][A-Za-z0-9_]*\)~="string" then error\("VM: runtime integrity check failed",0\); end/);
  assert.ok(!code.includes("pcall(gethook"));
  assert.ok(!code.includes("debug.getinfo"));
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

test("legacy hookDetection option does not inject unreliable debug metadata probes", () => {
  const source = "print('executor-compatible')";
  const result = obfuscateLuau(source, {
    ...minimalOptions,
    antiTamper: false,
    hookDetection: true
  });

  assert.equal(result.antiTamperApplied, false);
  assert.equal(result.hookDetectionApplied, false);
  assert.equal(result.debugDetectionApplied, false);
  assert.equal(result.code, wrapped(source));
  assert.ok(!result.code.includes('"gethook"'));
  assert.ok(!result.code.includes('.what=="Lua"'));
});

test("base Anti-Tamper remains enabled without debug API probes", () => {
  const result = obfuscateLuau("print('base guard')", {
    ...minimalOptions,
    antiTamper: true,
    hookDetection: false
  });

  assert.equal(result.antiTamperApplied, true);
  assert.equal(result.hookDetectionApplied, false);
  assert.equal(result.debugDetectionApplied, false);
  assert.ok(result.code.includes("pcall(tostring,{})"));
  assert.ok(result.code.includes("VM: runtime integrity check failed"));
  assert.ok(!result.code.includes('"gethook"'));
});
