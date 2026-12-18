# Webfuscator

A browser-based Luau source transformation project.

## Runtime

- The engine is written in TypeScript and bundled into browser JavaScript with esbuild.
- Luau parsing and scope analysis are provided by a pinned parser dependency.
- Source code is processed in the browser; it is not sent to an application API.
- GitHub Actions type-checks, tests, builds, and commits public/app.js.
- No Rust toolchain or WebAssembly build is required.

## Current transformations

- **Local renaming:** scope-aware renaming of declared local bindings, parameters, and loop variables.
- **String protection:** supported non-empty ASCII literals are emitted as string.char calls. This is skipped when the input shadows or assigns the string global.
- **Numeric obfuscation:** safe integer literals up to one billion are wrapped in reversible arithmetic expressions.
- **Meme decoys:** optional phrase strings such as free bobux no virus and free deobfuscator real and legit 2022 no virus are mixed into arithmetic using Luau string-length expressions. The length terms cancel, preserving the original numeric value.
- **Junk blocks:** optional isolated local tables contain harmless key/value arithmetic and meme length expressions. They are inserted before a final top-level return when one exists.

The engine edits source-token positions rather than reprinting the entire AST, preserving comments, whitespace, and line endings. It reparses transformed output and rejects invalid input or output.

## Limitations

This is an incremental source obfuscator, not a full VM-based product yet. String conversion is currently limited to ASCII, and numeric conversion is limited to safe integers. Control-flow transformations, VM compilation, and runtime-integrity checks are not implemented. No client-side protection should be treated as unbreakable.

## Cloudflare Pages

Keep the Pages output directory set to public. GitHub Actions generates public/app.js and commits it after checks pass.

## Development

- npm run typecheck
- npm test
- npm run build
