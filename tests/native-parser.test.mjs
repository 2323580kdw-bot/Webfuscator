import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const jsUrl = new URL("../public/luau_core.js", import.meta.url);
const wasmUrl = new URL("../public/luau_core.wasm", import.meta.url);
const built = existsSync(fileURLToPath(jsUrl)) && existsSync(fileURLToPath(wasmUrl));

test(
  "official Luau parser accepts current Luau syntax",
  { skip: !built && "Native WASM parser is built by the GitHub Actions workflow" },
  async () => {
    const loaded = await import(jsUrl.href);
    assert.equal(typeof loaded.default, "function");

    const parser = await loaded.default({
      locateFile: (path) => new URL("../public/" + path, import.meta.url).href
    });

    const source = [
      "--!strict",
      "type Pair<T> = { first: T, second: T }",
      "local function combine<T>(left: T, right: T): Pair<T>",
      "  local result: Pair<T> = { first = left, second = right }",
      "  return result",
      "end",
      "local total = 0",
      "for index = 1, 4 do",
      "  if index % 2 == 0 then continue end",
      "  total += index",
      "end",
      "print(" + String.fromCharCode(96) + "total={total}" + String.fromCharCode(96) + ")"
    ].join("\n");

    const diagnostics = parser.ccall("parse_luau", "string", ["string"], [source]);
    assert.ok(diagnostics === null || diagnostics === "");
  }
);

test(
  "official Luau parser reports syntax errors with line and column",
  { skip: !built && "Native WASM parser is built by the GitHub Actions workflow" },
  async () => {
    const loaded = await import(jsUrl.href);
    const parser = await loaded.default({
      locateFile: (path) => new URL("../public/" + path, import.meta.url).href
    });

    const diagnostics = parser.ccall(
      "parse_luau",
      "string",
      ["string"],
      ["local ="]
    );

    assert.equal(typeof diagnostics, "string");
    assert.match(diagnostics, /Line 1, column/);
  }
);
