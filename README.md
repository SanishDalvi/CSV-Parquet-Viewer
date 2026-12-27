# Parquet, CSV & Excel Viewer & Editor

Edit binary **Parquet**, **CSV**, and **TSV** files directly inside VS Code like Excel—with zero Python, Jupyter, or native binary setup.

[![Version](https://img.shields.io/visual-studio-marketplace/v/SanishDalvi.parquet-csv-viewer?style=flat-square&color=0078d4&label=version)](https://marketplace.visualstudio.com/items?itemName=SanishDalvi.parquet-csv-viewer)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/SanishDalvi.parquet-csv-viewer?style=flat-square&color=2ea043)](https://marketplace.visualstudio.com/items?itemName=SanishDalvi.parquet-csv-viewer)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/SanishDalvi.parquet-csv-viewer?style=flat-square&color=f59e0b)](https://marketplace.visualstudio.com/items?itemName=SanishDalvi.parquet-csv-viewer)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](https://github.com/SanishDalvi/CSV-Parquet-Viewer/blob/HEAD/LICENSE)

![Parquet, CSV & Excel Viewer & Editor Demo](https://github.com/SanishDalvi/CSV-Parquet-Viewer/raw/HEAD/assets/demo.gif)

## Why Switch?

Most VS Code table extensions only let you **look** at your data—or force you to spin up Python, pandas, or Jupyter just to inspect one Parquet file. This extension lets you **open, filter, query, profile, and edit** in place in milliseconds.

| Capability | Parquet, CSV & Excel Viewer & Editor | Typical Read-Only Viewers | Python / Jupyter Notebook |
| --- | :---: | :---: | :---: |
| **Zero setup (no Python / DuckDB / binaries)** | Yes | Often | No |
| **Reads & writes binary Parquet in place** | Yes | Read-only | Requires code |
| **Excel-style AutoFilter checkboxes & Formula Bar** | Yes | Limited | No |
| **Schema, Parquet row groups & `df.describe()` stats** | Yes | Partial | Requires code |
| **Built-in SQL console (client-side)** | Yes | Rarely | Requires extra libs |
| **All compression codecs (ZSTD, Brotli, GZIP, LZ4, Snappy)** | Yes | Often Snappy-only | Depends on env |

## Feature Highlights

### Edit & Save
- **True in-place editing** for `.csv`, `.tsv`, and `.parquet`—type directly on any selected cell, double-click, press `F2` / `Enter`, or edit long values in the **Formula Bar** (`A1`, `fx`).
- **Add & delete rows** with `+ Row` and `Delete Row`, plus highlighted unsaved cells and live dirty count.
- **Native VS Code lifecycle**: `Ctrl+Z` / `Ctrl+Y` Undo & Redo, `Ctrl+S` Save, **Save As** (including Parquet → CSV/TSV), **Revert File**, and hot-exit backup.
- **Binary Parquet round-trip saving** with strict type validation (`INT64`, `INT32`, `FLOAT64`, `BOOLEAN`, `TIMESTAMP`, `STRING`), while preserving tab delimiters on `.tsv` files.

### Filter, Query & Sort
- **Excel-style AutoFilter (`▾`)** in every column header: sort ascending/descending, search unique values, toggle **checkboxes with counts** (including `(Blanks)`), or apply condition filters.
- **Inline Filter Row** supporting `>`, `>=`, `<`, `<=`, `=`, `!=`, `null`, `notnull`, and substring search—plus global search across all columns.
- **Built-in SQL Console (`SQL`)**: run `SELECT [DISTINCT]`, arithmetic, `WHERE` (`LIKE`/`ILIKE`, `IN`, `BETWEEN`, `IS [NOT] NULL`), `GROUP BY`, `HAVING`, `COUNT`/`SUM`/`AVG`/`MIN`/`MAX`, `ORDER BY`, and `LIMIT`/`OFFSET` with one-click starter chips and CSV export.
- **Excel-like resizing**: drag column dividers (double-click to auto-fit), drag row number bottom edges for custom row heights (`20px–240px` with wrapping on tall rows), and pin the first column with **Freeze Col 1**.

### Inspect Schema & Statistics
- **`Describe` View (`df.describe(include='all')`)**: one-click KPI cards and a full summary matrix (`count`, `nulls %`, `unique`, `mean`, `std`, `min`, `25%`, `50%`, `75%`, `p95`, `max`, `sum`, `top`, `freq`) with **Copy Markdown** and **Export CSV**.
- **Schema & Row Group Drawer**: inspect column types, null fill bars, min/max bounds, Parquet version, codecs, and compression ratios.
- **Per-Column `Stats` Profiles**: inline numeric distribution histograms, percentiles, and clickable **Top Values** bars that filter the grid instantly.

### Handle Large Files Safely
- **No pagination buttons or 50k cap**: continuous virtual scrolling through **lakhs / millions of rows** with scaled virtual scroll height.
- **True lazy streaming**: Parquet reads footer metadata + 500-row slices via byte-range `AsyncBuffer`; CSV/TSV builds a sparse byte-offset index (~16 KB per 1M rows) and parses only visible chunks into a bounded 12-chunk LRU cache.
- **Horizontal column virtualization** for wide datasets (24+ columns) keeps DOM rendering fast.
- **All major Parquet codecs supported** in pure JS: **ZSTD**, **GZIP**, **BROTLI**, **LZ4**, **LZ4_RAW**, **SNAPPY**, and **UNCOMPRESSED**.
- **Read-only safeguard**: if you configure a custom `maxParquetPreviewRows` cap below the file's total row count, editing is safely disabled so partial data can never overwrite the full file.

## Quick Start

1. **Install** **Parquet, CSV & Excel Viewer & Editor** from the VS Code Marketplace (zero extra dependencies).
2. **Click any `.parquet`, `.csv`, or `.tsv` file** in Explorer—it opens immediately as an interactive, editable table. *(To switch back to plain text anytime, click **Raw** in the top bar or right-click → **Open With…**.)*
3. **Explore & edit**: click `▾` to filter like Excel, switch to **SQL** or **Describe** in the top bar, or edit cells and press **`Ctrl+S`** to save.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Arrow Keys` | Navigate cells |
| `Type` / `F2` / `Enter` / Double-click | Edit selected cell |
| `Enter` (while editing) | Commit and move down |
| `Tab` / `Shift+Tab` (while editing) | Commit and move right / left |
| `Esc` | Cancel edit or close filter popover |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo edit |
| `Ctrl+S` | Save changes to disk |
| `Ctrl+C` | Copy selected cell or row (TSV) |
| `Ctrl+Enter` (in SQL box) | Run SQL query |

## Extension Settings

| Setting | Default | Description |
| --- | --- | --- |
| `parquetCsvViewer.maxParquetPreviewRows` | `0` | Maximum Parquet rows hydrated for editing (`0` = load all rows). |
| `parquetCsvViewer.stickyFirstColumn` | `true` | Freeze the first data column while scrolling horizontally. |

## Feedback, Issues & Reviews

- **Found a bug or want a feature?** Open an issue on [GitHub Issues](https://github.com/SanishDalvi/CSV-Parquet-Viewer/issues).
- **Source code & contributions:** [github.com/SanishDalvi/CSV-Parquet-Viewer](https://github.com/SanishDalvi/CSV-Parquet-Viewer)
- **Loving the extension?** A quick **5-star rating & review** on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=SanishDalvi.parquet-csv-viewer&ssr=false#review-details) helps other data engineers and developers discover it—thank you!

## License

[MIT](https://github.com/SanishDalvi/CSV-Parquet-Viewer/blob/HEAD/LICENSE)
