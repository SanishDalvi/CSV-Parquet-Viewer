# Parquet & CSV Viewer

**Open Parquet, CSV, and TSV files directly as editable, Excel-like tables in VS Code—no Python environment, pandas, DuckDB, or Jupyter required.**

![Parquet & CSV Viewer Demo](assets/demo.gif)

## Why Developers Use It

- **Instant & lightweight** — powered by pure JavaScript (`hyparquet`, `hyparquet-writer`, and `papaparse`) with zero external runtimes, Python setup, or network calls.
- **Excel-like workflow** — edit cells directly, drag to resize both columns and rows, filter by checkbox values, and save straight back to disk with `Ctrl+S`.
- **Native VS Code look** — styled with VS Code theme variables for Dark, Light, and High Contrast themes.

## Features

- **Inline Excel-style Editing**
  - Edit any cell by **typing directly**, **double-clicking**, or pressing **`F2` / `Enter`**
  - Edit long values in the **Formula Bar** (`A1`, `B5`, `fx`) above the grid
  - Press **`Enter`** to commit & move down, **`Tab` / `Shift+Tab`** to move right/left, **`Esc`** to cancel
  - Add rows (**`+ Row`**) and delete selected rows (**`Delete Row`**)
  - Full VS Code **Undo (`Ctrl+Z`)**, **Redo (`Ctrl+Y`)**, dirty tab indicator, highlighted modified cells, **Save (`Ctrl+S`)**, **Save As** (including Parquet → CSV/TSV), **Revert File**, and hot-exit backup
  - Preserves TSV delimiters on `.tsv` files and writes real binary Parquet via `hyparquet-writer` with strict type validation (`INT64`, `INT32`, `FLOAT64`, `BOOLEAN`, `TIMESTAMP`, `STRING`)
  - Large Parquet files exceeding `maxParquetPreviewRows` stay safely read-only so partial previews can never overwrite full files
- **Excel-style AutoFilter & Sorting**
  - Click the **`▾`** dropdown inside any column header to sort ascending/descending, search unique values, select/clear values with **checkboxes and counts** (including `(Blanks)`), or apply a condition filter
  - Toggle the inline **Filters** row for fast per-column filtering (`>`, `>=`, `<`, `<=`, `=`, `!=`, `null`, `notnull`, or substring match)
  - Global search across all columns
  - Null values stay pinned to the bottom when sorting
- **Column Width & Row Height Resizing**
  - Drag column dividers to resize widths, or **double-click a column divider to auto-fit**
  - Drag the bottom edge of any row number (`#`) cell to resize individual row heights (`20px–240px`, with text wrapping for tall rows) or **double-click to reset**
  - Quick toolbar **Row Height** selector (`Compact 22px`, `Default 26px`, `Medium 34px`, `Tall 48px`)
  - Toggle **Freeze Col 1** to pin the first column while scrolling horizontally
- **Schema & Parquet Metadata Inspector**
  - View column types, distinct counts, null counts with fill bars, and min/max bounds
  - Inspect Parquet version, writer, row groups, compression codecs, and compression ratios
- **Navigation, Copy & Export**
  - Pagination (`50`, `100`, `250`, or `500` rows per page) with direct page jump
  - Arrow-key cell navigation and `Ctrl/Cmd+C` (or double-click row `#`) to copy cells or TSV rows
  - **Export CSV** saves the full or filtered/sorted view to a new `.csv` file
  - **Open as Text** switches back to VS Code's standard text editor in one click

## Usage

1. Click any **`.parquet`**, **`.csv`**, or **`.tsv`** file in VS Code — it opens directly as an interactive table.
2. If a file opens as plain text, right-click it → **Open With…** → **Sheet Viewer (Excel Format)** (or run **`Parquet & CSV Viewer: Open in Sheet Viewer (Excel Format)`** from the Command Palette).
3. Click **`▾`** on any column header for Excel-style checkbox filters and sorting, or click a cell and type / press **`F2`** to edit.
4. Press **`Ctrl+S`** (`Cmd+S` on macOS) to save your changes.

## Extension Settings

| Setting | Default | Description |
| --- | --- | --- |
| `parquetCsvViewer.defaultPageSize` | `100` | Default rows per page (`50`, `100`, `250`, or `500`). |
| `parquetCsvViewer.maxParquetPreviewRows` | `50000` | Maximum Parquet rows loaded into memory for instant sorting, filtering, and editing. |
| `parquetCsvViewer.stickyFirstColumn` | `true` | Freeze the first data column while scrolling horizontally. |

## Contributing & Issues

Contributions, bug reports, and feature requests are welcome!

- **Source code:** [github.com/SanishDalvi/CSV-Parquet-Viewer](https://github.com/SanishDalvi/CSV-Parquet-Viewer)
- **Report a bug or request a feature:** [GitHub Issues](https://github.com/SanishDalvi/CSV-Parquet-Viewer/issues)
- **Enjoying this extension?** Please consider leaving a rating or review on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=SanishDalvi.parquet-csv-viewer) — it helps other developers discover the project!

## License

[MIT](LICENSE)
