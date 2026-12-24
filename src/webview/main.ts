import type {
  ColumnFilters,
  ColumnSchema,
  LogicalColumnType,
  PageResponse,
  SerializedCell,
  SortConfig,
} from '../readers/types';

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

type ExtensionMessage =
  | {
      type: 'init';
      fileName: string;
      pageSize: number;
      stickyFirstColumn: boolean;
    }
  | {
      type: 'pageData';
      requestId: number;
      data: PageResponse;
    }
  | {
      type: 'documentChanged';
      toast?: string;
    }
  | {
      type: 'rowAdded';
      sourceIndex: number;
    }
  | {
      type: 'saved';
    }
  | {
      type: 'editError';
      message: string;
    }
  | {
      type: 'error';
      message: string;
    };

const vscode = acquireVsCodeApi();

const DEFAULT_COL_WIDTH = 156;
const MIN_COL_WIDTH = 80;
const ROW_NUM_WIDTH = 56;

const searchInput = document.getElementById('search') as HTMLInputElement;
const toggleFiltersBtn = document.getElementById('toggleFilters') as HTMLButtonElement;
const clearFiltersBtn = document.getElementById('clearFilters') as HTMLButtonElement;
const toggleStickyBtn = document.getElementById('toggleSticky') as HTMLButtonElement;
const addRowBtn = document.getElementById('addRowBtn') as HTMLButtonElement;
const deleteRowBtn = document.getElementById('deleteRowBtn') as HTMLButtonElement;
const saveBtn = document.getElementById('saveBtn') as HTMLButtonElement;
const refreshBtn = document.getElementById('refreshBtn') as HTMLButtonElement;
const schemaBtn = document.getElementById('schemaBtn') as HTMLButtonElement;
const exportBtn = document.getElementById('exportBtn') as HTMLButtonElement;
const openTextBtn = document.getElementById('openTextBtn') as HTMLButtonElement;
const noticeBar = document.getElementById('noticeBar') as HTMLElement;
const loadingState = document.getElementById('loadingState') as HTMLElement;
const errorState = document.getElementById('errorState') as HTMLElement;
const gridWrap = document.getElementById('gridWrap') as HTMLElement;
const grid = document.getElementById('grid') as HTMLTableElement;
const pagerBar = document.getElementById('pagerBar') as HTMLElement;
const rangeInfo = document.getElementById('rangeInfo') as HTMLElement;
const pageSizeSelect = document.getElementById('pageSizeSelect') as HTMLSelectElement;
const prevBtn = document.getElementById('prevBtn') as HTMLButtonElement;
const nextBtn = document.getElementById('nextBtn') as HTMLButtonElement;
const pageInput = document.getElementById('pageInput') as HTMLInputElement;
const totalPagesEl = document.getElementById('totalPages') as HTMLElement;
const schemaDrawer = document.getElementById('schemaDrawer') as HTMLElement;
const closeSchemaBtn = document.getElementById('closeSchemaBtn') as HTMLButtonElement;
const drawerSummary = document.getElementById('drawerSummary') as HTMLElement;
const drawerTabs = document.getElementById('drawerTabs') as HTMLElement;
const tabColumns = document.getElementById('tabColumns') as HTMLButtonElement;
const tabRowGroups = document.getElementById('tabRowGroups') as HTMLButtonElement;
const drawerBody = document.getElementById('drawerBody') as HTMLElement;
const statusLeft = document.getElementById('statusLeft') as HTMLElement;
const statusRight = document.getElementById('statusRight') as HTMLElement;
const toast = document.getElementById('toast') as HTMLElement;

let latestRequestId = 0;
let currentData: PageResponse | null = null;
let offset = 0;
let pageSize = 100;
let search = '';
let showColumnFilters = false;
let columnFilters: ColumnFilters = {};
let sort: SortConfig | null = null;
let stickyFirstColumn = true;
let schemaOpen = false;
let schemaTab: 'columns' | 'rowgroups' = 'columns';
let selectedRowIdx: number | null = null;
let selectedColIdx: number | null = null;
let editingCell: { rIdx: number; cIdx: number } | null = null;
const columnWidths = new Map<string, number>();
let searchTimer: number | null = null;
let toastTimer: number | null = null;

function formatNumber(n: number): string {
  return new Intl.NumberFormat('en-US').format(n);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function isNumericType(type: LogicalColumnType): boolean {
  return type === 'INT64' || type === 'INT32' || type === 'FLOAT64';
}

function formatCellDisplay(value: SerializedCell, type: LogicalColumnType): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    if (type === 'FLOAT64') {
      if (Math.abs(value) > 0 && Math.abs(value) < 0.001) {
        return value.toExponential(2);
      }
      return Number.isInteger(value) ? value.toFixed(1) : Number(value.toFixed(4)).toString();
    }
    return String(value);
  }
  return value;
}

function serializeForClipboard(value: SerializedCell): string {
  if (value === null) return '';
  return String(value);
}

function showToast(message: string): void {
  toast.textContent = message;
  toast.hidden = false;
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2200);
}

function hasActiveFilters(): boolean {
  return (
    search.trim().length > 0 ||
    Object.values(columnFilters).some((v) => v.trim().length > 0)
  );
}

function updateToolbarState(): void {
  toggleFiltersBtn.classList.toggle('active', showColumnFilters);
  toggleStickyBtn.classList.toggle('active', stickyFirstColumn);
  schemaBtn.classList.toggle('active', schemaOpen);
  clearFiltersBtn.hidden = !hasActiveFilters();

  const editable = Boolean(currentData?.editable);
  const dirty = Boolean(currentData?.dirty);
  addRowBtn.disabled = !editable;
  deleteRowBtn.disabled = !editable || selectedRowIdx === null || !currentData?.rows[selectedRowIdx];
  saveBtn.disabled = !editable || !dirty;
  saveBtn.classList.toggle('primary', editable && dirty);
}

function getColumnWidth(name: string): number {
  return columnWidths.get(name) ?? DEFAULT_COL_WIDTH;
}

function requestPage(kind: 'requestPage' | 'refresh' = 'requestPage'): void {
  const requestId = ++latestRequestId;
  vscode.postMessage({
    type: kind,
    requestId,
    offset,
    limit: pageSize,
    search,
    columnFilters,
    sort,
  });
}

function toggleSort(column: string): void {
  if (!sort || sort.column !== column) {
    sort = { column, direction: 'asc' };
  } else if (sort.direction === 'asc') {
    sort = { column, direction: 'desc' };
  } else {
    sort = null;
  }
  offset = 0;
  editingCell = null;
  requestPage();
}

function startColumnResize(event: MouseEvent, colName: string): void {
  event.preventDefault();
  event.stopPropagation();
  const startX = event.clientX;
  const startWidth = getColumnWidth(colName);

  const onMove = (moveEvent: MouseEvent) => {
    const nextWidth = Math.max(MIN_COL_WIDTH, startWidth + (moveEvent.clientX - startX));
    columnWidths.set(colName, nextWidth);
    const colIdx = currentData?.columns.findIndex((c) => c.name === colName) ?? -1;
    if (colIdx >= 0) {
      const colEl = grid.querySelectorAll('colgroup col')[colIdx + 1] as HTMLElement | undefined;
      if (colEl) colEl.style.width = `${nextWidth}px`;
      const thEl = grid.querySelectorAll('thead tr:first-child th')[colIdx + 1] as HTMLElement | undefined;
      if (thEl) {
        thEl.style.width = `${nextWidth}px`;
        thEl.style.minWidth = `${nextWidth}px`;
        thEl.style.maxWidth = `${nextWidth}px`;
      }
    }
  };

  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

function copyText(text: string, label: string): void {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text).then(
      () => showToast(`Copied ${label}`),
      () => showToast('Clipboard unavailable'),
    );
  }
}

function startEditing(rIdx: number, cIdx: number): void {
  if (!currentData || !currentData.editable) return;
  if (!currentData.rows[rIdx] || !currentData.columns[cIdx]) return;
  selectedRowIdx = rIdx;
  selectedColIdx = cIdx;
  editingCell = { rIdx, cIdx };
  renderGrid(currentData);
  renderStatus(currentData);
}

function renderStatus(data: PageResponse): void {
  const filtered = data.totalFiltered !== data.loadedRows;
  const parts: string[] = [
    data.format.toUpperCase(),
    filtered
      ? `${formatNumber(data.totalFiltered)} of ${formatNumber(data.loadedRows)} rows`
      : `${formatNumber(data.totalRows)} rows`,
    `${data.columns.length} cols`,
    formatBytes(data.fileSize),
  ];
  if (data.parquetMeta) {
    const codecs = data.parquetMeta.compressionSummary.join(', ') || 'UNCOMPRESSED';
    parts.push(`${data.parquetMeta.numRowGroups} row groups (${codecs})`);
  }
  statusLeft.textContent = parts.join(' · ');

  const statusParts: string[] = [];
  if (selectedRowIdx !== null && selectedColIdx !== null && currentData) {
    const row = currentData.rows[selectedRowIdx];
    const col = currentData.columns[selectedColIdx];
    if (row && col) {
      statusParts.push(`R${row.sourceIndex + 1} · C${selectedColIdx + 1} (${col.name})`);
    }
  }
  if (!data.editable) {
    statusParts.push(
      data.truncated
        ? `Read-only (first ${formatNumber(data.loadedRows)} rows)`
        : 'Read-only · Double-click to copy',
    );
  } else if (data.dirty) {
    statusParts.push(`Editing · ${formatNumber(data.dirtyCount)} unsaved change${data.dirtyCount === 1 ? '' : 's'} (Ctrl+S)`);
  } else {
    statusParts.push('Editable · Double-click or press F2');
  }
  statusRight.textContent = statusParts.join(' · ');
}

function renderPager(data: PageResponse): void {
  const totalPages = Math.max(1, Math.ceil(data.totalFiltered / data.limit));
  const currentPage = Math.floor(data.offset / data.limit) + 1;
  const start = data.totalFiltered === 0 ? 0 : data.offset + 1;
  const end = Math.min(data.offset + data.rows.length, data.totalFiltered);

  rangeInfo.textContent = `${formatNumber(start)}–${formatNumber(end)} of ${formatNumber(data.totalFiltered)}`;
  totalPagesEl.textContent = formatNumber(totalPages);
  pageInput.value = String(currentPage);
  pageInput.max = String(totalPages);
  prevBtn.disabled = currentPage <= 1;
  nextBtn.disabled = currentPage >= totalPages;
  pageSizeSelect.value = String(pageSize);
}

function renderSchemaDrawer(data: PageResponse): void {
  schemaDrawer.hidden = !schemaOpen;
  if (!schemaOpen) return;

  drawerSummary.replaceChildren();
  const stats = [
    ['Format', data.format.toUpperCase()],
    ['Rows', formatNumber(data.totalRows)],
    ['Size', formatBytes(data.fileSize)],
  ];
  for (const [label, value] of stats) {
    const cell = document.createElement('div');
    const lbl = document.createElement('div');
    lbl.className = 'summary-label';
    lbl.textContent = label;
    const val = document.createElement('div');
    val.className = 'summary-value';
    val.textContent = value;
    cell.append(lbl, val);
    drawerSummary.appendChild(cell);
  }

  const hasRowGroups = Boolean(data.parquetMeta && data.parquetMeta.rowGroups.length > 0);
  drawerTabs.hidden = !hasRowGroups;
  tabColumns.textContent = `Columns (${data.columns.length})`;
  if (hasRowGroups && data.parquetMeta) {
    tabRowGroups.textContent = `Row Groups (${data.parquetMeta.numRowGroups})`;
  }
  tabColumns.classList.toggle('active', schemaTab === 'columns' || !hasRowGroups);
  tabRowGroups.classList.toggle('active', schemaTab === 'rowgroups' && hasRowGroups);

  drawerBody.replaceChildren();

  if (schemaTab === 'columns' || !hasRowGroups) {
    for (const col of data.columns) {
      const card = document.createElement('div');
      card.className = 'schema-item';

      const head = document.createElement('div');
      head.className = 'schema-item-head';
      const nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'schema-col-name';
      nameBtn.textContent = col.name;
      nameBtn.addEventListener('click', () => toggleSort(col.name));
      const typeTag = document.createElement('span');
      typeTag.className = 'schema-col-type';
      typeTag.textContent = col.type;
      head.append(nameBtn, typeTag);

      const nullPct =
        data.loadedRows > 0 ? Math.round((col.nullCount / data.loadedRows) * 1000) / 10 : 0;

      const meta = document.createElement('div');
      meta.className = 'schema-item-meta';
      const parts = [
        `${formatNumber(col.distinctCount)} distinct`,
        `${formatNumber(col.nullCount)} null (${nullPct}%)`,
      ];
      if (col.physicalType && col.physicalType !== 'TEXT') {
        parts.push(col.physicalType);
      }
      meta.textContent = parts.join(' · ');

      const bar = document.createElement('div');
      bar.className = 'fill-bar';
      const fill = document.createElement('div');
      fill.className = 'fill-bar-inner';
      fill.style.width = `${Math.max(0, 100 - nullPct)}%`;
      bar.appendChild(fill);

      card.append(head, meta, bar);

      if (col.min !== undefined || col.max !== undefined) {
        const bounds = document.createElement('div');
        bounds.className = 'schema-bounds';
        const minEl = document.createElement('span');
        minEl.textContent = `min: ${col.min ?? '—'}`;
        const maxEl = document.createElement('span');
        maxEl.textContent = `max: ${col.max ?? '—'}`;
        bounds.append(minEl, maxEl);
        card.appendChild(bounds);
      }

      drawerBody.appendChild(card);
    }
  } else if (data.parquetMeta) {
    const info = document.createElement('div');
    info.className = 'schema-item';
    const line1 = document.createElement('div');
    line1.className = 'schema-item-meta';
    line1.textContent = `Parquet v${data.parquetMeta.version} · ${data.parquetMeta.numRowGroups} row groups`;
    const line2 = document.createElement('div');
    line2.className = 'schema-item-meta';
    line2.textContent = `Codecs: ${data.parquetMeta.compressionSummary.join(', ') || 'UNCOMPRESSED'}`;
    const line3 = document.createElement('div');
    line3.className = 'schema-item-meta';
    line3.textContent = `Writer: ${data.parquetMeta.createdBy}`;
    info.append(line1, line2, line3);
    drawerBody.appendChild(info);

    for (const rg of data.parquetMeta.rowGroups) {
      const card = document.createElement('div');
      card.className = 'schema-item';

      const head = document.createElement('div');
      head.className = 'schema-item-head';
      const title = document.createElement('span');
      title.className = 'rg-title';
      title.textContent = `Row Group ${rg.index}`;
      const rowsSpan = document.createElement('span');
      rowsSpan.className = 'schema-item-meta';
      rowsSpan.textContent = `${formatNumber(rg.numRows)} rows`;
      head.append(title, rowsSpan);

      const ratio =
        rg.uncompressedByteSize > 0
          ? (rg.uncompressedByteSize / Math.max(1, rg.totalByteSize)).toFixed(2)
          : '1.00';

      const meta = document.createElement('div');
      meta.className = 'schema-item-meta';
      meta.textContent = `${rg.codecs.join(', ')} · ${formatBytes(rg.totalByteSize)} compressed · ${formatBytes(rg.uncompressedByteSize)} raw · ${ratio}x`;

      card.append(head, meta);

      for (const c of rg.columns.slice(0, 8)) {
        const row = document.createElement('div');
        row.className = 'rg-col-row';
        const cName = document.createElement('span');
        cName.textContent = c.name;
        const cStat = document.createElement('span');
        cStat.textContent = `${c.codec} · ${formatBytes(c.compressedBytes)}${c.nullCount !== null ? ` · ${c.nullCount} null` : ''}`;
        row.append(cName, cStat);
        card.appendChild(row);
      }

      if (rg.columns.length > 8) {
        const more = document.createElement('div');
        more.className = 'schema-item-meta';
        more.textContent = `+${rg.columns.length - 8} more columns`;
        card.appendChild(more);
      }

      drawerBody.appendChild(card);
    }
  }
}

function buildHeaderCell(col: ColumnSchema, colIdx: number): HTMLTableCellElement {
  const th = document.createElement('th');
  const width = getColumnWidth(col.name);
  th.style.width = `${width}px`;
  th.style.minWidth = `${width}px`;
  th.style.maxWidth = `${width}px`;

  if (stickyFirstColumn && colIdx === 0) {
    th.classList.add('sticky-col');
    th.style.left = `${ROW_NUM_WIDTH}px`;
  }

  const inner = document.createElement('div');
  inner.className = 'th-inner';

  const labelWrap = document.createElement('button');
  labelWrap.type = 'button';
  labelWrap.className = 'th-sort-btn';
  labelWrap.title = `Sort by ${col.name} (${col.type})`;
  labelWrap.addEventListener('click', () => toggleSort(col.name));

  const nameSpan = document.createElement('span');
  nameSpan.className = 'th-name';
  nameSpan.textContent = col.name;

  const typeSpan = document.createElement('span');
  typeSpan.className = 'th-type';
  typeSpan.textContent = col.type;

  const sortIndicator = document.createElement('span');
  sortIndicator.className = 'th-sort-icon';
  if (sort?.column === col.name) {
    sortIndicator.textContent = sort.direction === 'asc' ? '▲' : '▼';
    sortIndicator.classList.add('sorted');
  } else {
    sortIndicator.textContent = '⇅';
  }

  labelWrap.append(nameSpan, sortIndicator);
  inner.append(labelWrap, typeSpan);

  const resizeHandle = document.createElement('span');
  resizeHandle.className = 'resize-handle';
  resizeHandle.title = 'Drag to resize column';
  resizeHandle.addEventListener('mousedown', (e) => startColumnResize(e, col.name));

  th.append(inner, resizeHandle);
  return th;
}

function renderGrid(data: PageResponse): void {
  const activeEl = document.activeElement as HTMLInputElement | null;
  const focusedFilterCol =
    activeEl && activeEl.classList.contains('col-filter-input')
      ? activeEl.dataset.col ?? null
      : null;
  const focusedSelStart = focusedFilterCol ? activeEl?.selectionStart ?? null : null;
  const focusedSelEnd = focusedFilterCol ? activeEl?.selectionEnd ?? null : null;

  const colgroup = document.createElement('colgroup');
  const numCol = document.createElement('col');
  numCol.style.width = `${ROW_NUM_WIDTH}px`;
  colgroup.appendChild(numCol);
  for (const col of data.columns) {
    const c = document.createElement('col');
    c.style.width = `${getColumnWidth(col.name)}px`;
    colgroup.appendChild(c);
  }

  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');

  const cornerTh = document.createElement('th');
  cornerTh.className = 'row-num-col sticky-corner';
  cornerTh.style.width = `${ROW_NUM_WIDTH}px`;
  cornerTh.style.minWidth = `${ROW_NUM_WIDTH}px`;
  cornerTh.textContent = '#';
  headerRow.appendChild(cornerTh);

  data.columns.forEach((col, colIdx) => {
    headerRow.appendChild(buildHeaderCell(col, colIdx));
  });
  thead.appendChild(headerRow);

  if (showColumnFilters) {
    const filterRow = document.createElement('tr');
    filterRow.className = 'filter-row';

    const emptyTh = document.createElement('th');
    emptyTh.className = 'row-num-col sticky-corner';
    filterRow.appendChild(emptyTh);

    data.columns.forEach((col, colIdx) => {
      const th = document.createElement('th');
      if (stickyFirstColumn && colIdx === 0) {
        th.classList.add('sticky-col');
        th.style.left = `${ROW_NUM_WIDTH}px`;
      }
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'col-filter-input';
      input.dataset.col = col.name;
      input.value = columnFilters[col.name] ?? '';
      input.placeholder = isNumericType(col.type) ? '>10, null...' : 'filter...';
      input.setAttribute('aria-label', `Filter ${col.name}`);
      input.addEventListener('input', () => {
        columnFilters[col.name] = input.value;
        offset = 0;
        editingCell = null;
        updateToolbarState();
        if (searchTimer !== null) {
          window.clearTimeout(searchTimer);
        }
        searchTimer = window.setTimeout(() => requestPage(), 180);
      });
      th.appendChild(input);
      filterRow.appendChild(th);
    });
    thead.appendChild(filterRow);
  }

  let inputToFocus: HTMLInputElement | null = null;
  const tbody = document.createElement('tbody');

  if (data.rows.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = data.columns.length + 1;
    td.className = 'empty-cell';
    td.textContent = hasActiveFilters()
      ? 'No rows match the current search or column filters.'
      : 'This file contains no rows. Click "+ Row" to add one.';
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    data.rows.forEach((row, rIdx) => {
      const tr = document.createElement('tr');
      if (selectedRowIdx === rIdx) {
        tr.classList.add('row-selected');
      }
      const dirtySet = new Set(row.dirtyCols ?? []);

      const numTd = document.createElement('td');
      numTd.className = 'row-num-col';
      numTd.textContent = String(row.sourceIndex + 1);
      numTd.title = 'Click to select row · Double-click to copy row (TSV)';
      numTd.addEventListener('click', () => {
        editingCell = null;
        selectedRowIdx = rIdx;
        selectedColIdx = null;
        updateToolbarState();
        renderGrid(data);
        renderStatus(data);
      });
      numTd.addEventListener('dblclick', () => {
        const tsv = row.cells.map(serializeForClipboard).join('\t');
        copyText(tsv, `row ${row.sourceIndex + 1}`);
      });
      tr.appendChild(numTd);

      data.columns.forEach((col, cIdx) => {
        const val = row.cells[cIdx];
        const td = document.createElement('td');
        const isEditing = editingCell?.rIdx === rIdx && editingCell?.cIdx === cIdx;

        if (stickyFirstColumn && cIdx === 0) {
          td.classList.add('sticky-col');
          td.style.left = `${ROW_NUM_WIDTH}px`;
        }
        if (dirtySet.has(cIdx)) {
          td.classList.add('cell-dirty');
        }
        if (selectedRowIdx === rIdx && selectedColIdx === cIdx) {
          td.classList.add('cell-selected');
        }

        if (isEditing) {
          td.classList.add('cell-editing');
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'cell-editor-input';
          input.value = val === null ? '' : String(val);
          input.setAttribute('aria-label', `Edit ${col.name} row ${row.sourceIndex + 1}`);

          let finished = false;
          const finish = (commit: boolean, move?: 'down' | 'right' | 'left') => {
            if (finished) return;
            finished = true;
            const nextVal = input.value;
            editingCell = null;

            if (move === 'down') {
              selectedRowIdx = Math.min(data.rows.length - 1, rIdx + 1);
              selectedColIdx = cIdx;
            } else if (move === 'right') {
              selectedRowIdx = rIdx;
              selectedColIdx = Math.min(data.columns.length - 1, cIdx + 1);
            } else if (move === 'left') {
              selectedRowIdx = rIdx;
              selectedColIdx = Math.max(0, cIdx - 1);
            }

            if (commit) {
              vscode.postMessage({
                type: 'editCell',
                sourceIndex: row.sourceIndex,
                column: col.name,
                value: nextVal,
              });
            }
            renderGrid(data);
            renderStatus(data);
          };

          input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              finish(true, 'down');
            } else if (e.key === 'Tab') {
              e.preventDefault();
              e.stopPropagation();
              finish(true, e.shiftKey ? 'left' : 'right');
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              finish(false);
            }
          });
          input.addEventListener('blur', () => finish(true));

          td.appendChild(input);
          inputToFocus = input;
        } else {
          td.textContent = formatCellDisplay(val, col.type);
          td.title = data.editable
            ? `${val === null ? 'null' : String(val)} (double-click or F2 to edit)`
            : val === null
              ? 'null'
              : String(val);

          if (val === null) {
            td.classList.add('cell-null');
          } else if (typeof val === 'boolean') {
            td.classList.add(val ? 'cell-bool-true' : 'cell-bool-false');
          } else if (isNumericType(col.type) && typeof val === 'number') {
            td.classList.add('cell-num');
          } else if (col.type === 'TIMESTAMP') {
            td.classList.add('cell-date');
          }

          td.addEventListener('click', () => {
            if (editingCell && (editingCell.rIdx !== rIdx || editingCell.cIdx !== cIdx)) {
              return;
            }
            selectedRowIdx = rIdx;
            selectedColIdx = cIdx;
            updateToolbarState();
            renderGrid(data);
            renderStatus(data);
          });
          td.addEventListener('dblclick', () => {
            if (data.editable) {
              startEditing(rIdx, cIdx);
            } else {
              copyText(serializeForClipboard(val), col.name);
            }
          });
        }

        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });
  }

  grid.replaceChildren(colgroup, thead, tbody);

  if (inputToFocus) {
    (inputToFocus as HTMLInputElement).focus();
    (inputToFocus as HTMLInputElement).select();
    return;
  }

  if (focusedFilterCol) {
    const nextInput = Array.from(
      grid.querySelectorAll<HTMLInputElement>('input.col-filter-input'),
    ).find((el) => el.dataset.col === focusedFilterCol);
    if (nextInput) {
      nextInput.focus();
      if (focusedSelStart !== null && focusedSelEnd !== null) {
        nextInput.setSelectionRange(focusedSelStart, focusedSelEnd);
      }
    }
  }
}

searchInput.addEventListener('input', () => {
  search = searchInput.value;
  offset = 0;
  editingCell = null;
  updateToolbarState();
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
  }
  searchTimer = window.setTimeout(() => requestPage(), 150);
});

toggleFiltersBtn.addEventListener('click', () => {
  showColumnFilters = !showColumnFilters;
  updateToolbarState();
  if (currentData) {
    renderGrid(currentData);
  }
});

clearFiltersBtn.addEventListener('click', () => {
  search = '';
  searchInput.value = '';
  columnFilters = {};
  offset = 0;
  editingCell = null;
  updateToolbarState();
  requestPage();
});

toggleStickyBtn.addEventListener('click', () => {
  stickyFirstColumn = !stickyFirstColumn;
  updateToolbarState();
  if (currentData) {
    renderGrid(currentData);
  }
});

addRowBtn.addEventListener('click', () => {
  if (!currentData?.editable) return;
  editingCell = null;
  vscode.postMessage({ type: 'addRow' });
});

deleteRowBtn.addEventListener('click', () => {
  if (!currentData?.editable || selectedRowIdx === null) return;
  const row = currentData.rows[selectedRowIdx];
  if (!row) return;
  editingCell = null;
  vscode.postMessage({ type: 'deleteRow', sourceIndex: row.sourceIndex });
});

saveBtn.addEventListener('click', () => {
  if (!currentData?.editable || !currentData.dirty) return;
  vscode.postMessage({ type: 'save' });
});

refreshBtn.addEventListener('click', () => {
  selectedRowIdx = null;
  selectedColIdx = null;
  editingCell = null;
  requestPage('refresh');
});

schemaBtn.addEventListener('click', () => {
  schemaOpen = !schemaOpen;
  updateToolbarState();
  if (currentData) {
    renderSchemaDrawer(currentData);
  }
});

closeSchemaBtn.addEventListener('click', () => {
  schemaOpen = false;
  updateToolbarState();
  schemaDrawer.hidden = true;
});

tabColumns.addEventListener('click', () => {
  schemaTab = 'columns';
  if (currentData) renderSchemaDrawer(currentData);
});

tabRowGroups.addEventListener('click', () => {
  schemaTab = 'rowgroups';
  if (currentData) renderSchemaDrawer(currentData);
});

exportBtn.addEventListener('click', () => {
  vscode.postMessage({
    type: 'exportCsv',
    search,
    columnFilters,
    sort,
  });
});

openTextBtn.addEventListener('click', () => {
  vscode.postMessage({ type: 'openAsText' });
});

pageSizeSelect.addEventListener('change', () => {
  pageSize = Number(pageSizeSelect.value) || 100;
  offset = 0;
  editingCell = null;
  requestPage();
});

prevBtn.addEventListener('click', () => {
  offset = Math.max(0, offset - pageSize);
  selectedRowIdx = null;
  editingCell = null;
  requestPage();
});

nextBtn.addEventListener('click', () => {
  if (!currentData) return;
  if (offset + pageSize < currentData.totalFiltered) {
    offset += pageSize;
    selectedRowIdx = null;
    editingCell = null;
    requestPage();
  }
});

pageInput.addEventListener('change', () => {
  if (!currentData) return;
  const totalPages = Math.max(1, Math.ceil(currentData.totalFiltered / pageSize));
  const target = Math.min(Math.max(1, Number(pageInput.value) || 1), totalPages);
  offset = (target - 1) * pageSize;
  selectedRowIdx = null;
  editingCell = null;
  requestPage();
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
    return;
  }
  if (!currentData || currentData.rows.length === 0) return;

  if ((e.key === 'Enter' || e.key === 'F2') && currentData.editable) {
    if (selectedRowIdx !== null && selectedColIdx !== null) {
      e.preventDefault();
      startEditing(selectedRowIdx, selectedColIdx);
    }
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
    if (selectedRowIdx !== null) {
      const row = currentData.rows[selectedRowIdx];
      if (!row) return;
      if (selectedColIdx !== null) {
        const col = currentData.columns[selectedColIdx];
        copyText(serializeForClipboard(row.cells[selectedColIdx]), col?.name ?? 'cell');
      } else {
        copyText(row.cells.map(serializeForClipboard).join('\t'), `row ${row.sourceIndex + 1}`);
      }
      e.preventDefault();
    }
    return;
  }

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    let r = selectedRowIdx ?? 0;
    let c = selectedColIdx ?? 0;
    if (e.key === 'ArrowDown') r = Math.min(currentData.rows.length - 1, r + 1);
    if (e.key === 'ArrowUp') r = Math.max(0, r - 1);
    if (e.key === 'ArrowRight') c = Math.min(currentData.columns.length - 1, c + 1);
    if (e.key === 'ArrowLeft') c = Math.max(0, c - 1);
    selectedRowIdx = r;
    selectedColIdx = c;
    updateToolbarState();
    renderGrid(currentData);
    renderStatus(currentData);
  }
});

let pendingSelectLastRow = false;

window.addEventListener('message', (event: MessageEvent<ExtensionMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init': {
      pageSize = [50, 100, 250, 500].includes(msg.pageSize) ? msg.pageSize : 100;
      stickyFirstColumn = msg.stickyFirstColumn;
      pageSizeSelect.value = String(pageSize);
      updateToolbarState();
      requestPage();
      break;
    }
    case 'pageData': {
      if (msg.requestId < latestRequestId) {
        return;
      }
      currentData = msg.data;
      offset = msg.data.offset;
      loadingState.hidden = true;
      errorState.hidden = true;
      gridWrap.hidden = false;
      pagerBar.hidden = false;

      if (pendingSelectLastRow && msg.data.rows.length > 0) {
        pendingSelectLastRow = false;
        selectedRowIdx = msg.data.rows.length - 1;
        selectedColIdx = 0;
      } else if (selectedRowIdx !== null && selectedRowIdx >= msg.data.rows.length) {
        selectedRowIdx = msg.data.rows.length > 0 ? msg.data.rows.length - 1 : null;
      }

      if (msg.data.truncated) {
        noticeBar.hidden = false;
        noticeBar.textContent = `Read-only preview: showing first ${formatNumber(msg.data.loadedRows)} of ${formatNumber(msg.data.totalRows)} rows. Increase "parquetCsvViewer.maxParquetPreviewRows" to load and edit the full file.`;
      } else {
        noticeBar.hidden = true;
      }

      updateToolbarState();
      renderGrid(msg.data);
      renderPager(msg.data);
      renderStatus(msg.data);
      renderSchemaDrawer(msg.data);
      break;
    }
    case 'documentChanged': {
      if (msg.toast) {
        showToast(msg.toast);
      }
      requestPage();
      break;
    }
    case 'rowAdded': {
      if (currentData) {
        const nextTotal = currentData.totalRows + 1;
        const lastOffset = Math.max(0, Math.floor((nextTotal - 1) / pageSize) * pageSize);
        if (!hasActiveFilters() && !sort) {
          offset = lastOffset;
        }
        pendingSelectLastRow = !hasActiveFilters() && !sort;
      }
      showToast('Added new row (Ctrl+Z to undo)');
      requestPage();
      break;
    }
    case 'saved': {
      showToast('Saved changes');
      requestPage();
      break;
    }
    case 'editError': {
      showToast(msg.message);
      if (currentData) {
        renderGrid(currentData);
        renderStatus(currentData);
      }
      break;
    }
    case 'error': {
      loadingState.hidden = true;
      gridWrap.hidden = true;
      pagerBar.hidden = true;
      errorState.hidden = false;
      errorState.textContent = `Failed to load file: ${msg.message}`;
      statusLeft.textContent = 'Error';
      break;
    }
  }
});

updateToolbarState();
vscode.postMessage({ type: 'ready' });
