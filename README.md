# Webfuscator

A browser-based Luau source transformation project.

## Architecture

- **Browser UI:** TypeScript bundled to JavaScript with esbuild.
- **Official syntax validation:** Roblox's official Luau C++ parser, compiled to WebAssembly with Emscripten.
- **Source transformations:** TypeScript passes handle scope-aware local renaming, supported strings/numbers, junk generation, and optional runtime checks.
- **Build:** GitHub Actions checks out a pinned Luau source revision, compiles the parser module, runs tests, and generates the static browser assets.
- **Runtime:** Input and output are processed locally in the browser. The WASM bridge parses source only; it does not execute user scripts.

The user does not need Rust, C++, CMake, or Emscripten installed locally. The hosted GitHub Actions runner builds the WebAssembly files and commits them under `public/`.

## Current transformations

- **Scope-aware local renaming:** renames declared locals, parameters, and loop variables. Roblox globals and standard Luau library names are preserved.
- **String protection:** supported non-empty ASCII literals are emitted as `string.char` calls. This is skipped when the `string` library is shadowed or `string.char` is reassigned.
- **Numeric obfuscation:** safe integer literals are wrapped in varied reversible arithmetic expressions.
- **Meme decoys:** one unique phrase is placed inside junk for ordinary scripts, and two for larger scripts (12 KB or 1,500+ tokens). The phrases occur only in junk blocks.
- **Junk blocks:** compact, isolated single-local arithmetic/decoy expressions are inserted before a final top-level return when possible. The generator avoids throwaway table allocations.
- **Anti-tamper:** enabled by default; inserts a randomized-name guard before the first executable statement. It validates core Luau/Roblox runtime APIs and checks that `RunService` can be obtained. If validation fails, it prints `Nice try.` and exits the protected script. The UI includes an opt-out toggle.
- **Hook detection:** enabled by default; scans `_G` and, when available, `getfenv(0)` and `getfenv(1)` for common executor API indicators. It is a heuristic and can miss hooks that do not expose those indicators.
- **Debug environment detection:** enabled by default and separately configurable. It checks for an active result from `debug.gethook()`, validates the result type from a `debug.getinfo()` function query when that API exists, checks for the presence of `debug.getconstant`, `debug.getprotos`, `debug.getconstants`, and `debug.dump`, and verifies that `tostring({})` returns a string. These are environment heuristics, not proof of tampering; runtime differences can cause false positives. The check does not disable or modify debugging APIs.
- **CFG flattening:** opt-in experimental pass; only simple top-level `if/elseif/else` blocks with call-only branches are flattened into a state dispatcher. Branches containing local declarations, returns, loop control, nested statements, or comments are deliberately skipped.
- **Experimental expression VM:** opt-in; translates supported side-effect-free numeric/boolean expression trees into a small bytecode stream executed by a generated Luau interpreter. The first version supports arithmetic, comparisons, unary minus and boolean negation only. It does not virtualize full scripts, calls, identifiers, closures, tables or control flow.
- **Unified runtime guard:** enabled runtime checks are inserted as one shared block. No debugger, inspection tool, or runtime API is disabled or modified.

## Parser validation

Before transformation and after code generation, the page validates source with the official Luau C++ parser compiled to WASM. Diagnostics include source line and column information. The WASM bridge does not expose or call the Luau VM.

The transformation passes still use the current TypeScript parser for their source edits and scope analysis. Moving those passes onto the official Luau AST is the next architectural step; the official WASM parser is now available as the validation foundation.

## Compatibility and limitations

This project targets **Luau**, not every Lua dialect or custom executor environment. Roblox global names and standard Luau libraries are kept intact, but arbitrary user-defined runtime APIs are not renamed when they are global references.

String conversion remains limited to ASCII. Numeric conversion remains limited to safe integers. This is not a full VM-based obfuscator yet, and no client-side protection is unbreakable. These runtime checks are not cryptographic signatures. A modified client can alter or remove client-side checks. Roblox Luau does not provide a trusted API that proves whether Studio's debugger is attached, so the debug checks only inspect APIs exposed to the script and cannot guarantee debugger detection.

## Cloudflare Pages

Keep the Pages output directory set to `public`. The build workflow generates `app.js`, `luau_core.js`, and `luau_core.wasm` before publishing.

## Development

- `npm run typecheck`
- `npm test`
- `npm run build`

The native parser integration tests are skipped when the generated WASM assets are absent. GitHub Actions builds them before running the full test suite.
