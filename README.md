# Webfuscator

A browser-based Luau source transformation project.

## Architecture

- **Browser UI:** TypeScript bundled to JavaScript with esbuild.
- **Official syntax validation:** Roblox's official Luau C++ parser, compiled to WebAssembly with Emscripten.
- **Source transformations:** TypeScript passes currently handle scope-aware local renaming, supported strings/numbers, randomized harmless junk, and optional runtime diagnostics.
- **Rust analysis core:** the experimental `rust-core/` crate uses `full_moon` with its Luau feature to parse source and report lightweight AST metrics and diagnostics. CI runs native Rust tests and checks the `wasm32-unknown-unknown` target. It is an analysis sidecar at this stage; it has not replaced the TypeScript transformation passes or the official Luau validator.
- **Build:** GitHub Actions checks out a pinned Luau source revision, compiles the parser module, runs tests, and generates the static browser assets.
- **Runtime:** Input and output are processed locally in the browser. The WASM bridge parses source only; it does not execute user scripts.

The user does not need Rust, C++, CMake, Emscripten, or wasm-pack installed locally. GitHub Actions builds both the official Luau parser and Rust analyzer WebAssembly assets, then commits the generated browser files under `public/`.

## Current transformations

- **Scope-aware local renaming:** renames declared locals, parameters, and loop variables using randomized identifier lengths (5–13 characters). Roblox globals and standard Luau library names are preserved.
- **String encryption:** supported non-empty ASCII literals are converted to per-literal byte arrays using a seeded additive stream transform, then decoded at runtime through one randomized helper. The helper captures `string.char` and `table.concat` before user statements execute, so later local shadowing or reassignment does not replace its dependencies. This is obfuscation, not cryptographic protection: the decoder and key material are part of the generated client-side code.
- **Numeric obfuscation:** safe integer literals are wrapped in varied reversible arithmetic expressions.
- **Random junk:** generates harmless local-only arithmetic/boolean blocks from multiple templates. Block order, expression shape, identifier lengths, and insertion positions vary by seed. Filler contains no meme phrases, global calls, environment access, debugger checks, loops, or externally visible writes. One block is generated for ordinary scripts and two for larger scripts (12 KB or 1,500+ tokens), unless random junk is disabled.
- **Junk blocks:** the requested count is preserved, and blocks are distributed among top-level statement boundaries when possible instead of always being appended as a recognizable tail section.
- **Anti-Tamper (finalized compatibility layer):** enabled by default; inserts a compact randomized-name, fail-open capability snapshot before the first executable statement. It resolves the current environment with `getfenv()` and falls back to `_G`. It records availability of `debug.gethook`, `debug.getinfo`, `debug.getconstant`, `debug.getprotos`, `debug.getconstants`, and `debug.dump`, and checks `tostring({})` inside protected calls. The presence or absence of optional APIs is diagnostic only and never blocks execution. An unusual environment or failed diagnostic also fails open. It does not call hook/debug inspection functions or disable inspection tools. VM bytecode integrity is handled separately by the VM helper.
- **Hook detection:** active-hook enforcement is not part of the current pipeline. The legacy TypeScript option remains accepted for API compatibility; optional API availability is not treated as proof of tampering.
- **CFG flattening:** opt-in experimental pass; safe top-level `if/elseif/else` blocks with call or assignment statements are flattened into a state dispatcher. Branch identifiers and dispatch order vary by seed. Blocks containing local declarations, returns, loop control, nested statements, or comments are skipped.
- **Experimental bytecode VM:** opt-in; translates supported constant arithmetic/boolean expressions and simple direct call statements with constant arguments into a stack-based bytecode stream. Opcode numbers and dispatch handler order are randomized per output. When Anti-Tamper is enabled, the emitted opcode/operand stream is checked with two lightweight runtime checksums before execution. This detects ordinary instruction edits but is not cryptographic protection; constants and general script control flow are not yet fully virtualized.

The Anti-Tamper compatibility layer is considered complete for this milestone. Future XOR string/bytecode encoding and runtime fallback helpers belong to the string/runtime/VM transforms, not to Anti-Tamper.

## Parser and static analysis

Before transformation and after code generation, the page validates source with the official Luau C++ parser compiled to WASM. Diagnostics include source line and column information. The WASM bridge does not expose or call the Luau VM.

The Rust sidecar uses `full_moon`'s Luau feature for independent syntax analysis and basic AST metrics. CI builds it as a browser-loadable `wasm-bindgen` module under `public/rust-core/`; the page loads it as a non-blocking analysis sidecar and reports AST metrics. The official Luau C++ parser remains authoritative for accepting or rejecting source. Rust does not execute user scripts.

The transformation passes still use the current TypeScript parser for their source edits and scope analysis. Moving those passes onto the official Luau AST is the next architectural step; the official WASM parser is now available as the validation foundation.

## Compatibility and limitations

This project targets **Luau**, not every Lua dialect or custom executor environment. Roblox global names and standard Luau libraries are kept intact, but arbitrary user-defined runtime APIs are not renamed when they are global references.

String encryption currently targets ASCII literals of up to 4,096 characters. Numeric conversion remains limited to safe integers. The bytecode VM does not virtualize full scripts, and no client-side protection is unbreakable. The dual bytecode checksums are lightweight integrity checks, not cryptographic signatures; a modified client can alter or remove client-side checks. Server-lock is not implemented yet; a real server-lock design requires a backend to hold and deliver protected payload data per authorized run, rather than embedding a secret in the client.

## Cloudflare Pages

Keep the Pages output directory set to `public`. The workflow generates `app.js`, `luau_core.js`, `luau_core.wasm`, and the `rust-core/` WASM module before publishing.

## Development

- `npm run typecheck`
- `npm test`
- `npm run build`
- `cargo test --manifest-path rust-core/Cargo.toml`
- `cargo check --manifest-path rust-core/Cargo.toml --target wasm32-unknown-unknown --release`

The native parser integration tests are skipped when the generated official Luau WASM assets are absent. GitHub Actions builds the official parser and Rust analysis module before running the full test suite.
