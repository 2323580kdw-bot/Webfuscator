# Webfuscator

A browser-based Luau source transformation project.

## Runtime

- The engine is written in TypeScript and bundled into browser JavaScript with esbuild.
- Luau parsing and scope analysis are provided by the pinned luau-parser dependency.
- Source code is processed in the browser; it is not sent to an application API.
- GitHub Actions type-checks, tests, builds, and commits public/app.js.

## Current transformation

The first TypeScript engine version performs scope-aware local-variable renaming. It edits only identifier token positions reported by the parser, then parses the result again. This preserves comments, line endings, and existing whitespace.

This is an initial migration, not a claim that every planned obfuscation feature is implemented yet. More transformations should be added only with Luau syntax and behavior tests.

## Cloudflare Pages

Keep the Pages output directory set to public. The GitHub Actions workflow generates public/app.js and commits it after checks pass. No Rust toolchain or WASM build is required.

## Development

The repository uses npm scripts:

- npm run typecheck
- npm test
- npm run build
