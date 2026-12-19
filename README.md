# Webfuscator

A browser-based Luau source transformation project.

## Architecture

- **Browser UI:** TypeScript bundled to JavaScript with esbuild.
- **Official syntax validation:** Roblox's official Luau C++ parser, compiled to WebAssembly with Emscripten.
- **Source transformations:** TypeScript passes currently handle scope-aware local renaming, supported strings/numbers, randomized harmless junk, and optional runtime checks.
- **Rust analysis core:** the experimental `rust-core/` crate uses `full_moon` with its Luau feature to parse source and report lightweight AST metrics and diagnostics. CI runs native Rust tests and checks the `wasm32-unknown-unknown` target. It is an analysis sidecar at this stage; it has not replaced the TypeScript transformation passes or the official Luau validator.
- **Build:** GitHub Actions checks out a pinned Luau source revision, compiles the parser module, runs tests, and generates the static browser assets.
- **Runtime:** Input and output are processed locally in the browser. The WASM bridge parses source only; it does not execute user scripts.

The user does not need Rust, C++, CMake, or Emscripten installed locally. The hosted GitHub Actions runner builds the official Luau parser assets, tests the Rust analysis crate, and checks that the Rust crate compiles for WebAssembly. The generated browser assets are committed under `public/`.

## Current transformations

- **Scope-aware local renaming:** renames declared locals, parameters, and loop variables using randomized identifier lengths (5–13 characters). Roblox globals and standard Luau library names are preserved.
- **String encryption:** supported non-empty ASCII literals are converted to per-literal byte arrays using a seeded additive stream transform, then decoded at runtime through one randomized helper. The helper captures `string.char` and `table.concat` before user statements execute, so later local shadowing or reassignment does not replace its dependencies. This is obfuscation, not cryptographic protection: the decoder and key material are part of the generated client-side code.
- **Numeric obfuscation:** safe integer literals are wrapped in varied reversible arithmetic expressions.
- **Random junk:** generates harmless local-only arithmetic/boolean blocks from multiple templates. Block order, expression shape, identifier lengths, and insertion positions vary by seed. Filler contains no meme phrases, global calls, environment access, debugger checks, loops, or externally visible writes. One block is generated for ordinary scripts and two for larger scripts (12 KB or 1,500+ tokens), unless random junk is disabled.
- **Junk blocks:** the requested count is preserved, and blocks are distributed among top-level statement boundaries when possible instead of always being appended as a recognizable tail section.
- **Anti-tamper:** enabled by default; inserts a randomized-name guard before the first executable statement. It validates core Luau/Roblox runtime APIs, checks that `RunService` can be obtained, and includes debug-environment probes. The debug probes check `debug.gethook()`, the result type from a `debug.getinfo()` function query, the presence of `debug.getconstant`, `debug.getprotos`, `debug.getconstants`, and `debug.dump`, plus whether `tostring({})` returns a string. These probes are part of Anti-Tamper and share its default-on/opt-out setting. Runtime differences can cause false positives; the checks do not disable or modify debugging APIs.
- **Hook detection:** enabled by default; scans `_G` and, when available, `getfenv(0)` and `getfenv(1)` for common executor API indicators. It is a heuristic and can miss hooks that do not expose those indicators.
- **CFG flattening:** opt-in experimental pass; only simple top-level `if/elseif/else` blocks with call-only branches are flattened into a state dispatcher. Branches containing local declarations, returns, loop control, nested statements, or comments are deliberately skipped.
- **Experimental bytecode VM:** opt-in; translates supported constant arithmetic/boolean expressions and simple direct call statements with constant arguments into a stack-based bytecode stream. Opcode numbers are shuffled per output and runtime dispatch handlers are emitted in randomized order. The VM supports arithmetic, comparisons, string concatenation, unary minus, boolean negation, and a call opcode. Calls using methods, nested calls, local-variable arguments, closures, tables, loops, or general control flow remain ordinary Luau. This is an initial VM subset, not a full-script Luau VM.
- **Unified runtime guard:** Anti-Tamper (including debug-environment probes) and Hook Detection are inserted as one shared block. No debugger, inspection tool, or runtime API is disabled or modified.

## Parser and static analysis

Before transformation and after code generation, the page validates source with the official Luau C++ parser compiled to WASM. Diagnostics include source line and column information. The WASM bridge does not expose or call the Luau VM.

The Rust sidecar uses `full_moon`'s Luau feature for independent syntax analysis and basic AST metrics. Full Moon is lossless: its syntax tree is designed to preserve comments, whitespace, and source style when nodes are edited and printed. The current Rust crate reports parser diagnostics, input size, line count, and top-level statement count; it does not yet generate the obfuscated output. Keeping both parsers during migration makes parser compatibility measurable before the Rust AST becomes the main transformation backend.

The transformation passes still use the current TypeScript parser for their source edits and scope analysis. Moving those passes onto the official Luau AST is the next architectural step; the official WASM parser is now available as the validation foundation.

## Compatibility and limitations

This project targets **Luau**, not every Lua dialect or custom executor environment. Roblox global names and standard Luau libraries are kept intact, but arbitrary user-defined runtime APIs are not renamed when they are global references.

String encryption currently targets ASCII literals of up to 4,096 characters. Numeric conversion remains limited to safe integers. The bytecode VM does not virtualize full scripts, and no client-side protection is unbreakable. These runtime checks are not cryptographic signatures. A modified client can alter or remove client-side checks. Roblox Luau does not provide a trusted API that proves whether Studio's debugger is attached, so the debug checks only inspect APIs exposed to the script and cannot guarantee debugger detection.

## Cloudflare Pages

Keep the Pages output directory set to `public`. The build workflow generates `app.js`, `luau_core.js`, and `luau_core.wasm` before publishing.

## Development

- `npm run typecheck`
- `npm test`
- `npm run build`
- `cargo test --manifest-path rust-core/Cargo.toml`
- `cargo check --manifest-path rust-core/Cargo.toml --target wasm32-unknown-unknown --release`

The native parser integration tests are skipped when the generated WASM assets are absent. GitHub Actions builds them before running the full test suite and also checks the Rust/WASM analysis sidecar.
