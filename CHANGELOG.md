# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-24

### Added

- Full inline Excel-style cell editing for `.csv`, `.tsv`, and non-truncated `.parquet` files (double-click, `Enter`, or `F2`; `Tab` / `Shift+Tab` / `Enter` navigation; `Esc` cancel)
- Add row (`+ Row`) and delete row (`Delete Row`) actions
- Native VS Code `CustomEditorProvider` integration with dirty tab indicator, Undo (`Ctrl+Z`), Redo (`Ctrl+Y`), Save (`Ctrl+S`), Save As (including Parquet → CSV/TSV), Revert, and hot-exit backup
- Visual highlight on unsaved modified cells and live unsaved change counter in the status bar
- Binary Parquet saving via `hyparquet-writer` with strict type validation (`INT64`, `INT32`, `FLOAT64`, `BOOLEAN`, `TIMESTAMP`, `STRING`)
- Safe read-only fallback when a Parquet file is truncated by `maxParquetPreviewRows`

## [0.1.0] - 2026-12-24

### Added

- Standalone VS Code CustomReadonlyEditor extension for `.csv`, `.tsv`, and `.parquet` files
- Excel-style webview grid using VS Code theme CSS variables (Dark, Light, High Contrast)
- Multi-state column sorting (ascending, descending, clear) with nulls pinned to the bottom
- Global search and per-column filter expressions (`>`, `>=`, `<`, `<=`, `=`, `!=`, `null`, `notnull`, substring)
- Pagination controls (50 / 100 / 250 / 500 rows per page, prev/next, page jump)
- Resizable columns, optional sticky first column, keyboard navigation, and clipboard copy
- Schema & Metadata drawer with column stats and Parquet row-group / compression codec breakdown
- Export filtered/sorted view to CSV and one-click **Open as Text** command
- Extension settings: `defaultPageSize`, `maxParquetPreviewRows`, `stickyFirstColumn`
- Unit tests for table engine, CSV/TSV parsing, and binary Parquet reading
- GitHub Actions CI and tag-based release workflows

