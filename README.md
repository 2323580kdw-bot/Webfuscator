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

- **Returned function wrapper:** generated output is currently emitted as `return function(...)`, with the transformed source placed inside the returned vararg function. This is an intentionally small starter wrapper; the inner runtime/VM structure can evolve independently in later passes.
- **Scope-aware local renaming:** renames declared locals, parameters, and loop variables using randomized identifier lengths (5–13 characters). Roblox globals and standard Luau library names are preserved.
- **String encryption:** supported non-empty ASCII literals are converted to per-literal byte arrays using a seeded additive stream transform, then decoded at runtime through one randomized helper. The helper captures `string.char` and `table.concat` before user statements execute, so later local shadowing or reassignment does not replace its dependencies. This is obfuscation, not cryptographic protection: the decoder and key material are part of the generated client-side code.
- **Numeric obfuscation:** safe integer literals are wrapped in varied reversible arithmetic expressions.
- **Random junk:** the browser calls the Rust/WASM core to generate seeded local-only filler from 30 arithmetic, boolean, nested-scope, and literal templates. Names, literal formatting, operands, and template selection vary per seed; the TypeScript fallback remains available for offline/development builds. Blocks are inserted at randomized top-level statement boundaries and later string encryption also transforms any generated string literals. Filler avoids global calls, environment access, debugger APIs, loops, and externally visible writes. One block is generated for ordinary scripts and two for larger scripts (12 KB or 1,500+ tokens), unless random junk is disabled. This is obfuscation noise, not a security boundary.
- **Junk blocks:** the requested count is preserved, and blocks are distributed among top-level statement boundaries when possible instead of always being appended as a recognizable tail section.
- **Anti-Tamper:** enabled by default; the runtime guard is injected before the generated `return function(...)` wrapper, so it runs when the generated chunk is loaded. It validates the protected `tostring({})` probe and fails closed on an invalid base probe.
- **Hook wrapper probes:** enabled by default with Anti-Tamper, and can be controlled through the TypeScript `hookDetection` option. The guard safely invokes available `debug.gethook`, `debug.getinfo`, `debug.getconstant`, `debug.getprotos`, `debug.getconstants`, and `debug.dump` functions inside `pcall`. Where `debug.getinfo` exposes function metadata, Lua-level replacements of those APIs, `getfenv`, or `tostring` are treated as suspicious and stop execution. This is a heuristic, not universal hook detection: legitimate Lua implementations can produce the same metadata, and native executor hooks may not be visible. Test compatibility in the intended runtime. VM bytecode checksums remain separate from runtime API probes.
- **CFG flattening:** opt-in experimental pass; recursively finds safe `if/elseif/else` statements in the main chunk, function bodies, and loop bodies. Eligible branches are routed through a short-lived state dispatcher whose branch IDs and dispatch order vary by seed. Simple calls, assignments, compound assignments, and branch-local declarations/functions/type aliases are supported. Branches containing `return`, `break`, `continue`, nested control-flow statements, or comments remain unchanged so their scope and loop targets are preserved. Unsupported outer branches are traversed, allowing safe inner branches to be transformed independently.
- **Experimental bytecode VM:** opt-in stack VM for supported arithmetic, concatenation, comparisons, unary operations, literals, and `nil`. Identifier values are captured at the original expression location and loaded into the VM, so local and global references do not need to be resolved inside its runtime. Direct calls with supported scalar arguments can be virtualized in statement or expression position; when an outer call is unsupported, eligible inner calls can still be transformed independently. Opcode numbers and dispatch order are randomized, instruction operands are XOR-encoded with portable runtime fallback, and two lightweight checksums validate the encoded stream when Anti-Tamper is enabled. These are obfuscation/integrity layers, not cryptographic protection; method calls, indexing, general control flow, and complete function bodies are not yet virtualized.

Anti-Tamper currently uses a strict environment heuristic: an executor that exposes inspection APIs may be rejected even when no active hook is installed. Test compatibility in the intended runtime before enabling it for every deployment. Bytecode encoding and VM runtime fallbacks remain separate from these environment checks.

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
