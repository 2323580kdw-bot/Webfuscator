# WebfuscatorV2

A browser-based Luau transformation and experimental bytecode-expression runtime project.

## Architecture

- **Browser UI:** TypeScript bundled to JavaScript with esbuild.
- **Official syntax validation:** Roblox's official Luau C++ parser, compiled to WebAssembly with Emscripten.
- **Source transformations:** TypeScript passes handle scope-aware local renaming, supported strings/numbers, AST-guided junk insertion, conservative CFG flattening, and runtime diagnostics.
- **Rust analysis core:** the experimental `rust-core/` crate uses `full_moon` with its Luau feature to parse source and report lightweight AST metrics and diagnostics. CI runs native Rust tests and checks the `wasm32-unknown-unknown` target. It is an analysis sidecar at this stage; it has not replaced the TypeScript transformation passes or the official Luau validator.
- **Build:** GitHub Actions checks out a pinned Luau source revision, compiles the parser module, runs tests, and generates the static browser assets.
- **Runtime:** Input and output are processed locally in the browser. The WASM bridge parses source only; it does not execute user scripts.

The user does not need Rust, C++, CMake, Emscripten, or wasm-pack installed locally. GitHub Actions builds both the official Luau parser and Rust analyzer WebAssembly assets, then commits the generated browser files under `public/`.

## Current transformations

- **WOBF runtime wrapper:** the default output uses `return(function(...) ... end)(...)`, an immediately invoked vararg wrapper that preserves the chunk's arguments and return values. Optional custom boundaries remain available through paired `wrapperStart` and `wrapperEnd` options. The runtime guard is inserted at the beginning of the wrapped body and runs before transformed code in the default IIFE.
- **Scope-aware local renaming:** renames declared locals, parameters, and loop variables using randomized identifier lengths (5–13 characters). Roblox globals and standard Luau library names are preserved.
- **String encryption:** empty, ASCII, and Unicode string literals up to 16 KiB of UTF-8 data are converted to per-literal byte arrays using a seeded additive stream transform, then decoded at runtime through one randomized helper. The helper captures `string.char` and `table.concat` before user statements execute, so later local shadowing or reassignment does not replace its dependencies. This is obfuscation, not cryptographic protection: the decoder and key material are part of the generated client-side code.
- **Numeric obfuscation:** safe integer literals are wrapped in varied reversible arithmetic expressions.
- **Random junk:** the Rust/WASM core generates seeded local-only filler from 48 arithmetic, boolean, table, nested-scope, local-function, conditional, and literal templates. The TypeScript fallback has 20 templates. The default amount starts at 3 blocks, scales with source size/token count, and is capped at 20; explicit `junkBlocks` is preserved. Names, formatting, operands, and placement vary by seed. Blocks are distributed among top-level statement boundaries. Filler avoids external side effects, environment access, debugger APIs, and loops. This is obfuscation noise, not a security boundary.
- **Junk blocks:** the requested count is preserved, and blocks are distributed among top-level statement boundaries when possible instead of always being appended as a recognizable tail section.
- **Anti-Tamper:** enabled by default; a compact guard validates the `tostring({})` runtime probe at the beginning of the WOBF wrapper body. Debug-wrapper heuristics are separately configurable.
- **Hook wrapper probes:** enabled by default with Anti-Tamper and configurable through `hookDetection`. Available debug functions are invoked inside `pcall`; `debug.getinfo` metadata is used to flag Lua-level wrappers. This is a compatibility heuristic, not universal hook detection. Legitimate Lua implementations may be flagged, and native hooks may not be visible.
- **CFG flattening:** opt-in experimental pass; recursively visits the main chunk, function bodies, and loop bodies. Eligible `if/elseif/else` branches are routed through a short-lived state dispatcher with randomized branch IDs and dispatch order. Simple calls, assignments, compound assignments, branch-local declarations/functions/type aliases, and final branch returns are supported. Direct `break`/`continue`, nested control flow, and commented branches remain unchanged to preserve scope and loop targets.
- **Experimental expression bytecode VM:** an opt-in stack VM for supported literals, arithmetic/comparisons, unary operations, short-circuit `and/or`, table constructors, member/index reads, simple if-expressions, direct calls, and colon method calls with receiver preservation. Lexical identifiers are captured at the original expression location. Opcode numbers and dispatch order are randomized, operands are XOR-encoded, and two lightweight checksums validate instruction streams when Anti-Tamper is enabled. This is still an expression VM, not a whole-script compiler: statement-level branches/loops, closures, and complete function bodies are not virtualized.

Anti-Tamper currently uses a strict environment heuristic: an executor that exposes inspection APIs may be rejected even when no active hook is installed. Test compatibility in the intended runtime before enabling it for every deployment. Bytecode encoding and VM runtime fallbacks remain separate from these environment checks.

## Parser and static analysis

Before transformation and after code generation, the page validates source with the official Luau C++ parser compiled to WASM. Diagnostics include source line and column information. Both the TypeScript AST entrypoint and C++ bridge enforce a 2 MiB source limit before AST allocation. The WASM bridge does not expose or call the Luau VM.

The Rust sidecar uses `full_moon`'s Luau feature for independent syntax analysis and basic AST metrics. CI builds it as a browser-loadable `wasm-bindgen` module under `public/rust-core/`; the page loads it as a non-blocking analysis sidecar and reports AST metrics. The official Luau C++ parser remains authoritative for accepting or rejecting source. Rust does not execute user scripts.

The transformation passes use the TypeScript Luau parser for source edits and scope analysis, with a shared size-bounded parser entrypoint. The official C++ WASM parser remains the final syntax validator; the Rust parser remains an independent analysis sidecar.

## Compatibility and limitations

This project targets **Luau**, not every Lua dialect or custom executor environment. Roblox global names and standard Luau libraries are kept intact, but arbitrary user-defined runtime APIs are not renamed when they are global references.

String encryption currently targets string literals up to 16 KiB of UTF-8 data, including empty and Unicode strings. Numeric conversion remains limited to safe integers. The bytecode VM does not virtualize full scripts, and no client-side protection is unbreakable. The dual bytecode checksums are lightweight integrity checks, not cryptographic signatures; a modified client can alter or remove client-side checks. Server-lock is not implemented yet; a real server-lock design requires a backend to hold and deliver protected payload data per authorized run, rather than embedding a secret in the client.

## Cloudflare Pages

Keep the Pages output directory set to `public`. The workflow generates `app.js`, `luau_core.js`, `luau_core.wasm`, and the `rust-core/` WASM module before publishing.

## Development

- `npm run typecheck`
- `npm test`
- `npm run build`
- `cargo test --manifest-path rust-core/Cargo.toml`
- `cargo check --manifest-path rust-core/Cargo.toml --target wasm32-unknown-unknown --release`

The native parser integration tests are skipped when the generated official Luau WASM assets are absent. GitHub Actions builds the official parser and Rust analysis module before running the full test suite.
