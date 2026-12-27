# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.0] - 2026-12-27

### Added

- **True lazy byte-offset indexed CSV/TSV streaming** (`CsvTableReader`): builds a tiny sparse index (16 KB per 1M rows) on open with zero full-file parsing or row-object allocation, reading only 500-row chunks on demand with a bounded 12-chunk LRU cache
- **True lazy byte-range Parquet streaming** (`ParquetTableReader`): opens multi-GB Parquet files instantly from footer metadata alone and decodes only visible 500-row slices via `AsyncBuffer` byte-range reads (bounded 12-chunk LRU cache)
- **Horizontal column virtualization** for wide files (24+ columns): renders only visible columns plus pinned `#` / Col 1 with left/right spacers
- **Scaled virtual scroll height** bypassing Chromium's table-height ceiling so **1M–10M+ rows** scroll smoothly end to end

## [0.4.0] - 2026-12-27

### Added

- **Continuous Excel-style virtual scrolling** replacing manual Prev/Next pagination: smoothly scroll through all rows with automatic 500-row chunk caching and instant **Jump to Row**
- **pandas-style `Describe` view (`df.describe(include='all')`)** with KPI cards, `count`, `nulls`, `unique`, `mean`, `std`, `min`, `25%`, `50%`, `75%`, `p95`, `max`, `sum`, `top`, and `freq` across every column, plus **Copy Markdown** and **Export CSV**
- **Rich, modern 2-tier Data Workbench UI**: segmented **`Sheet` | `SQL` | `Describe`** view switcher, format badges, inline SVG icons, zebra striping, Excel active row & column header highlighting, color-coded type pills, sticky shadows, and loading spinner

### Changed

- Removed the 50,000-row default Parquet cap: `parquetCsvViewer.maxParquetPreviewRows` now defaults to **`0`** (load **all** rows)

## [0.3.0] - 2026-12-27

### Fixed

- Added pure-JS decompression for **ZSTD**, **GZIP**, **BROTLI**, **LZ4**, and **LZ4_RAW** Parquet files via `hyparquet-compressors` (fixes `unsupported compression codec: ZSTD`), while keeping `hyparquet`'s built-in pure-JS `SNAPPY` decoder

### Added

- **Zero-dependency client-side SQL query console** (`SQL` toolbar button, `Ctrl+Enter` to run): supports `SELECT [DISTINCT]`, arithmetic, `WHERE` (`LIKE`/`ILIKE`, `IN`, `BETWEEN`, `IS [NOT] NULL`), `GROUP BY`, `HAVING`, `COUNT`/`SUM`/`AVG`/`MIN`/`MAX`, `ORDER BY`, `LIMIT`/`OFFSET`, smart starter query chips, execution time readout, and CSV export of query results
- **One-click Column Statistics & Distribution Profile** (`Stats` button in Schema drawer): computes `Mean`, `Median`, `P95`, `Std Dev`, inline **histogram** bins, and clickable **Top Values** bars
- **Byte-range `AsyncBuffer` streaming** in `ParquetTableReader` using `parquetMetadataAsync` and Node read streams so large Parquet files only read footer and needed row-group slices

## [0.2.1] - 2026-12-25

### Added

- Excel-style **Formula Bar** showing active cell reference (`A1`, `B5`, `fx`) with inline editing
- Excel-style column **AutoFilter dropdown** (`▾`) with sort actions, value search, unique-value checkboxes with counts (including `(Blanks)`), and condition filtering
- Excel-style **Row Height resizing** — drag the bottom edge of any row number (`#`) cell (double-click to reset), tall-row text wrapping, and quick toolbar Row Height preset selector
- **Double-click column divider to auto-fit** column width
- Excel-style **type-to-edit** directly on any selected editable cell

### Changed

- Optimized `package.json` Marketplace metadata (`description`, `keywords`, `categories`) and `README.md` for discoverability and install conversion
- Updated `.vscodeignore` to exclude root screenshot files and sample datasets while keeping `media/` and `assets/demo.gif` eligible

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

