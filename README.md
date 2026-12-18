# Webfuscator

A browser-based Luau source transformation project.

## Runtime

- The engine is written in TypeScript and bundled into browser JavaScript with esbuild.
- Luau parsing and scope analysis are provided by a pinned Luau parser.
- Source code is processed in the browser; it is not sent to an application API.
- GitHub Actions type-checks, tests, builds, and commits `public/app.js`.
- No local Rust toolchain or WebAssembly build is required.

## Current transformations

- **Scope-aware local renaming:** renames declared locals, parameters, and loop variables. Roblox services, globals, and standard Luau library names are not renamed or used as generated local names.
- **String protection:** supported non-empty ASCII literals are emitted as `string.char` calls. This is skipped when the `string` library is shadowed or `string.char` is reassigned.
- **Numeric obfuscation:** supported safe integer literals are wrapped in varied reversible arithmetic expressions. Meme phrases are not mixed into number expressions.
- **Meme decoys:** one unique phrase is placed inside junk for ordinary scripts, and two for larger scripts (12 KB or 1,500+ tokens). The phrases occur only in junk blocks.
- **Junk blocks:** isolated local table/arithmetic expressions are inserted before a final top-level return when possible. Additional filler blocks are deterministic for a given seed and do not call Roblox services or mutate program state.

The engine edits source-token positions rather than reprinting the entire AST, preserving comments, whitespace, and line endings. It reparses transformed output and rejects invalid input or output.

## Roblox and Luau compatibility

The parser is configured for Luau syntax. The renamer keeps global references such as `game`, `workspace`, `script`, `Instance`, `Enum`, `Vector3`, `CFrame`, `UDim2`, `Color3`, `task`, `bit32`, `buffer`, `utf8`, and the standard `string`, `table`, `math`, `os`, `coroutine`, and `debug` libraries intact.

This is Luau support, not a promise of compatibility with every Lua dialect or every custom executor library. Custom globals remain untouched because they are not lexically declared locals.

## Limitations

This is an incremental source obfuscator, not a full VM-based product yet. String conversion is currently limited to ASCII, numeric conversion is limited to safe integers, and transformations are deliberately conservative around ambiguous library usage. Control-flow transformations and VM compilation are not implemented. No client-side protection should be treated as unbreakable.

## Cloudflare Pages

Keep the Pages output directory set to `public`. GitHub Actions generates `public/app.js` and commits it after checks pass.

## Development

- `npm run typecheck`
- `npm test`
- `npm run build`
