# Parquet & CSV Viewer for VS Code

A lightweight, theme-native VS Code extension that opens `.csv`, `.tsv`, and binary `.parquet` files in a fast Excel-style spreadsheet view—with sorting, filtering, column statistics, Parquet row-group inspection, and CSV export.

## Features

- **Excel-style grid** for `.csv`, `.tsv`, and `.parquet` files directly inside VS Code
- **Theme-native UI** built with VS Code CSS theme variables (works across Dark, Light, and High Contrast themes)
- **Sorting** — click any column header to cycle ascending → descending → unsorted (nulls stay at the bottom)
- **Global search & per-column filters** — supports substring matching, `null` / `notnull`, and numeric comparisons (`>`, `>=`, `<`, `<=`, `=`, `!=`)
- **Pagination** — 50, 100, 250, or 500 rows per page with direct page jump
- **Resizable & sticky columns** — drag column dividers to resize; optionally freeze the first column while scrolling
- **Schema & Metadata drawer** — inferred/Parquet types, null counts & fill bars, distinct counts, min/max values, plus Parquet row-group & codec breakdowns
- **Clipboard & keyboard navigation** — arrow keys move cell selection; `Ctrl/Cmd+C` or double-click copies cells or rows (TSV)
- **Export CSV** — save the full or filtered/sorted view to a CSV file
- **Inline spreadsheet editing** — double-click any cell (or press `F2` / `Enter`) to edit, add (`+ Row`) or delete rows, highlight unsaved changes, and save with `Ctrl+S` / `Cmd+S`
- **Full VS Code Undo / Redo / Save As / Revert** — powered by `CustomEditorProvider` (preserves TSV delimiters and round-trips binary Parquet via `hyparquet-writer`)
- **Truncated Parquet safety** — huge Parquet files exceeding `maxParquetPreviewRows` stay safely read-only so partial previews can never overwrite full files
- **One-click raw text view** — switch back to VS Code's standard text editor via **Open as Text**
- **Security & reliability** — nonce-based CSP, zero network requests, safe DOM rendering, and hot-exit backup support

## Extension Settings

| Setting | Default | Description |
| --- | --- | --- |
| `parquetCsvViewer.defaultPageSize` | `100` | Default rows per page (`50`, `100`, `250`, or `500`). |
| `parquetCsvViewer.maxParquetPreviewRows` | `50000` | Maximum number of Parquet rows loaded into memory for instant sorting and filtering. |
| `parquetCsvViewer.stickyFirstColumn` | `true` | Freeze the first data column while scrolling horizontally. |

## Project Structure

```text
.
├── .github/
│   ├── ISSUE_TEMPLATE/
│   ├── PULL_REQUEST_TEMPLATE.md
│   └── workflows/
│       ├── ci.yml
│       └── release.yml
├── .vscode/
│   ├── launch.json
│   └── tasks.json
├── media/
│   └── icon.png
├── src/
│   ├── readers/
│   │   ├── csvReader.ts
│   │   ├── parquetReader.ts
│   │   └── types.ts
│   ├── utils/
│   │   ├── tableEngine.ts
│   │   └── tableEngine.test.ts
│   ├── webview/
│   │   ├── main.ts
│   │   └── styles.css
│   ├── extension.ts
│   └── tableProvider.ts
├── esbuild.js
├── package.json
├── tsconfig.json
└── tsconfig.webview.json
```

## Local Development

**Prerequisites:** Node.js 20+ and npm (or VS Code 1.85+)

```bash
npm install
npm run check-types
npm test
npm run compile
```

Then open this folder in VS Code and press **`F5`** to launch the Extension Development Host. Open any `.csv`, `.tsv`, or `.parquet` file to view it in spreadsheet format.

## Packaging & Publishing

Before publishing publicly, update the placeholder metadata in `package.json`:

- `publisher` — your VS Code Marketplace / Open VSX publisher ID
- `repository.url`, `homepage`, and `bugs.url` — your GitHub repository URL

### Build a local `.vsix` package

```bash
npm run build
npm run package
```

Install the generated `.vsix` file locally in VS Code:

```bash
code --install-extension parquet-csv-viewer-0.1.0.vsix
```

### Publish to VS Code Marketplace & Open VSX

```bash
# VS Code Marketplace
npx @vscode/vsce login <your-publisher-id>
npm run publish:marketplace

# Open VSX Registry (VSCodium, etc.)
npx ovsx publish -p <your-openvsx-token>
```

### Automated CI/CD Releases

This repository includes GitHub Actions workflows:

- **`CI`** (`.github/workflows/ci.yml`) runs type-checking, unit tests, production build, and `.vsix` packaging on every push and pull request.
- **`Release`** (`.github/workflows/release.yml`) runs on version tags (`v*`), attaches the `.vsix` to a GitHub Release, and publishes to VS Code Marketplace / Open VSX when `VSCE_PAT` / `OVSX_PAT` repository secrets are configured.

## Contributing

Contributions are welcome! Please read `CONTRIBUTING.md` and `CODE_OF_CONDUCT.md` before opening a pull request.

## License

MIT License — see `LICENSE` for details.
