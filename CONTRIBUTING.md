# Contributing

Thank you for considering contributing to **Parquet & CSV Viewer**!

## Development Setup

1. Fork the repository and clone your fork.
2. Ensure you have **Node.js 20+** and **VS Code 1.85+** installed.
3. Install dependencies and verify the build:

```bash
npm install
npm run check-types
npm test
npm run compile
```

4. Press **`F5`** in VS Code to launch an Extension Development Host with the extension loaded.

## Making Changes

- Keep extension host code (`src/extension.ts`, `src/tableProvider.ts`, `src/readers/*`, `src/utils/*`) strictly free of DOM-only APIs other than standard Node globals like `TextDecoder`.
- Keep webview code (`src/webview/*`) lightweight, dependency-free, CSP-safe (no inline scripts or `innerHTML` with untrusted file data), and styled using `--vscode-*` CSS variables.
- Add or update unit tests in `src/utils/tableEngine.test.ts` when changing parsing, sorting, filtering, or pagination logic.
- Run `npm run check-types && npm test && npm run build` before opening a pull request.

## Submitting a Pull Request

1. Create a descriptive branch name (for example, `feat/tsv-delimiter-setting` or `fix/filter-focus`).
2. Commit your changes with clear, focused commit messages.
3. Open a pull request describing what changed, why, and how you tested it.

