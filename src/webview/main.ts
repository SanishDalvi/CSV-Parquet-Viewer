import type {
  ColumnFilters,
  ColumnProfile,
  ColumnSchema,
  ColumnValueFilters,
  ColumnValueOption,
  ColumnValuesResponse,
  DescribeTableResponse,
  LogicalColumnType,
  PageResponse,
  PageRowPayload,
  SerializedCell,
  SortConfig,
} from '../readers/types';

interface SqlResultPayload {
  columns: ColumnSchema[];
  rows: PageRowPayload[];
  rowCount: number;
  elapsedMs: number;
  sql: string;
}

type ViewMode = 'sheet' | 'sql' | 'describe';

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

type ExtensionMessage =
  | {
      type: 'init';
      fileName: string;
      stickyFirstColumn: boolean;
    }
  | {
      type: 'pageData';
      requestId: number;
      data: PageResponse;
    }
  | {
      type: 'columnValues';
      requestId: number;
      data: ColumnValuesResponse;
    }
  | {
      type: 'columnProfile';
      requestId: number;
      data: ColumnProfile;
    }
  | {
      type: 'describeTable';
      requestId: number;
      data: DescribeTableResponse;
    }
  | {
      type: 'sqlResult';
      requestId: number;
      data: SqlResultPayload;
    }
  | {
      type: 'sqlError';
      requestId: number;
      message: string;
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

const DEFAULT_COL_WIDTH = 152;
const MIN_COL_WIDTH = 64;
const MAX_AUTOFIT_WIDTH = 440;
const ROW_NUM_WIDTH = 60;
const MIN_ROW_HEIGHT = 20;
const MAX_ROW_HEIGHT = 240;
const CHUNK_SIZE = 500;
const OVERSCAN_ROWS = 16;
const MAX_VIRTUAL_HEIGHT = 10_000_000;
const COL_VIRT_THRESHOLD = 24;
const OVERSCAN_COLS = 3;

function getScrollMetrics(totalRows: number): {
  virtualRowPx: number;
  rowToPx: (row: number) => number;
  pxToRow: (px: number) => number;
} {
  const realTotal = totalRows * defaultRowHeight;
  if (realTotal <= MAX_VIRTUAL_HEIGHT || totalRows <= 1) {
    return {
      virtualRowPx: defaultRowHeight,
      rowToPx: (r) => r * defaultRowHeight,
      pxToRow: (px) => Math.max(0, Math.min(totalRows - 1, Math.floor(px / defaultRowHeight))),
    };
  }
  const virtualRowPx = MAX_VIRTUAL_HEIGHT / totalRows;
  return {
    virtualRowPx,
    rowToPx: (r) => r * virtualRowPx,
    pxToRow: (px) => Math.max(0, Math.min(totalRows - 1, Math.floor(px / virtualRowPx))),
  };
}

interface ColWindow {
  indices: number[];
  leftSpacerPx: number;
  rightSpacerPx: number;
}

function getVisibleColWindow(cols: ColumnSchema[]): ColWindow {
  if (cols.length <= COL_VIRT_THRESHOLD) {
    return {
      indices: cols.map((_, i) => i),
      leftSpacerPx: 0,
      rightSpacerPx: 0,
    };
  }
  const scrollLeft = gridWrap.scrollLeft;
  const viewW = Math.max(400, gridWrap.clientWidth || 1000);
  const pinnedFirst = stickyFirstColumn ? 1 : 0;
  const firstWidth = pinnedFirst ? getColumnWidth(cols[0].name) : 0;

  let acc = firstWidth;
  let start = pinnedFirst;
  while (start < cols.length && acc + getColumnWidth(cols[start].name) < scrollLeft) {
    acc += getColumnWidth(cols[start].name);
    start++;
  }
  const visStart = Math.max(pinnedFirst, start - OVERSCAN_COLS);

  let leftSpacerPx = 0;
  for (let i = pinnedFirst; i < visStart; i++) {
    leftSpacerPx += getColumnWidth(cols[i].name);
  }

  let end = visStart;
  let shownAcc = firstWidth + leftSpacerPx;
  while (end < cols.length && shownAcc < scrollLeft + viewW) {
    shownAcc += getColumnWidth(cols[end].name);
    end++;
  }
  const visEnd = Math.min(cols.length - 1, end + OVERSCAN_COLS);

  let rightSpacerPx = 0;
  for (let i = visEnd + 1; i < cols.length; i++) {
    rightSpacerPx += getColumnWidth(cols[i].name);
  }

  const indices: number[] = [];
  if (pinnedFirst) indices.push(0);
  for (let i = visStart; i <= visEnd; i++) {
    indices.push(i);
  }
  return { indices, leftSpacerPx, rightSpacerPx };
}

// Header & navigation DOM
const formatBadge = document.getElementById('formatBadge') as HTMLElement;
const fileNameLabel = document.getElementById('fileNameLabel') as HTMLElement;
const dimsPill = document.getElementById('dimsPill') as HTMLElement;
const modeGridBtn = document.getElementById('modeGridBtn') as HTMLButtonElement;
const modeSqlBtn = document.getElementById('modeSqlBtn') as HTMLButtonElement;
const modeDescribeBtn = document.getElementById('modeDescribeBtn') as HTMLButtonElement;
const saveBtn = document.getElementById('saveBtn') as HTMLButtonElement;
const saveBtnLabel = document.getElementById('saveBtnLabel') as HTMLElement;
const exportBtn = document.getElementById('exportBtn') as HTMLButtonElement;
const schemaBtn = document.getElementById('schemaBtn') as HTMLButtonElement;
const openTextBtn = document.getElementById('openTextBtn') as HTMLButtonElement;
const sheetTools = document.getElementById('sheetTools') as HTMLElement;
const searchInput = document.getElementById('search') as HTMLInputElement;
const toggleFiltersBtn = document.getElementById('toggleFilters') as HTMLButtonElement;
const clearFiltersBtn = document.getElementById('clearFilters') as HTMLButtonElement;
const toggleStickyBtn = document.getElementById('toggleSticky') as HTMLButtonElement;
const rowHeightSelect = document.getElementById('rowHeightSelect') as HTMLSelectElement;
const addRowBtn = document.getElementById('addRowBtn') as HTMLButtonElement;
const deleteRowBtn = document.getElementById('deleteRowBtn') as HTMLButtonElement;
const refreshBtn = document.getElementById('refreshBtn') as HTMLButtonElement;
const jumpRowInput = document.getElementById('jumpRowInput') as HTMLInputElement;

// SQL & Formula bar
const sqlPanel = document.getElementById('sqlPanel') as HTMLElement;
const sqlChips = document.getElementById('sqlChips') as HTMLElement;
const sqlMeta = document.getElementById('sqlMeta') as HTMLElement;
const sqlResetBtn = document.getElementById('sqlResetBtn') as HTMLButtonElement;
const sqlRunBtn = document.getElementById('sqlRunBtn') as HTMLButtonElement;
const sqlInput = document.getElementById('sqlInput') as HTMLTextAreaElement;
const sqlError = document.getElementById('sqlError') as HTMLElement;
const formulaBar = document.getElementById('formulaBar') as HTMLElement;
const cellRefBox = document.getElementById('cellRefBox') as HTMLElement;
const formulaInput = document.getElementById('formulaInput') as HTMLInputElement;
const noticeBar = document.getElementById('noticeBar') as HTMLElement;

// Main views
const loadingState = document.getElementById('loadingState') as HTMLElement;
const errorState = document.getElementById('errorState') as HTMLElement;
const gridWrap = document.getElementById('gridWrap') as HTMLElement;
const grid = document.getElementById('grid') as HTMLTableElement;
const describeView = document.getElementById('describeView') as HTMLElement;
const describeMeta = document.getElementById('describeMeta') as HTMLElement;
const describeCards = document.getElementById('describeCards') as HTMLElement;
const describeTable = document.getElementById('describeTable') as HTMLTableElement;
const descCopyMdBtn = document.getElementById('descCopyMdBtn') as HTMLButtonElement;
const descExportBtn = document.getElementById('descExportBtn') as HTMLButtonElement;
const descBackBtn = document.getElementById('descBackBtn') as HTMLButtonElement;

// Schema drawer
const schemaDrawer = document.getElementById('schemaDrawer') as HTMLElement;
const closeSchemaBtn = document.getElementById('closeSchemaBtn') as HTMLButtonElement;
const drawerSummary = document.getElementById('drawerSummary') as HTMLElement;
const drawerTabs = document.getElementById('drawerTabs') as HTMLElement;
const tabColumns = document.getElementById('tabColumns') as HTMLButtonElement;
const tabRowGroups = document.getElementById('tabRowGroups') as HTMLButtonElement;
const drawerBody = document.getElementById('drawerBody') as HTMLElement;

// Footer & toast
const statusLeft = document.getElementById('statusLeft') as HTMLElement;
const statusCenter = document.getElementById('statusCenter') as HTMLElement;
const statusRight = document.getElementById('statusRight') as HTMLElement;
const toast = document.getElementById('toast') as HTMLElement;

// AutoFilter popover
const filterPopover = document.getElementById('filterPopover') as HTMLElement;
const fpTitle = document.getElementById('fpTitle') as HTMLElement;
const fpCloseBtn = document.getElementById('fpCloseBtn') as HTMLButtonElement;
const fpSortAsc = document.getElementById('fpSortAsc') as HTMLButtonElement;
const fpSortDesc = document.getElementById('fpSortDesc') as HTMLButtonElement;
const fpSortClear = document.getElementById('fpSortClear') as HTMLButtonElement;
const fpConditionInput = document.getElementById('fpConditionInput') as HTMLInputElement;
const fpValueSearch = document.getElementById('fpValueSearch') as HTMLInputElement;
const fpSelectAll = document.getElementById('fpSelectAll') as HTMLButtonElement;
const fpSelectNone = document.getElementById('fpSelectNone') as HTMLButtonElement;
const fpValueMeta = document.getElementById('fpValueMeta') as HTMLElement;
const fpValueList = document.getElementById('fpValueList') as HTMLElement;
const fpResetBtn = document.getElementById('fpResetBtn') as HTMLButtonElement;
const fpApplyBtn = document.getElementById('fpApplyBtn') as HTMLButtonElement;

// ---------- State ----------
let viewMode: ViewMode = 'sheet';
let metaData: PageResponse | null = null;
let rowCache = new Map<number, PageRowPayload>(); // global display row index -> payload
let inflightChunks = new Set<number>();
let queryVersion = 0; // increments on filter/sort/edit/refresh to invalidate chunk cache
let reqCounter = 0;
let pendingChunkMeta = new Map<number, number>(); // requestId -> queryVersion

let latestValuesRequestId = 0;
let latestProfileRequestId = 0;
let latestDescribeRequestId = 0;
let latestSqlRequestId = 0;

let activeSqlResult: SqlResultPayload | null = null;
let describeData: DescribeTableResponse | null = null;

let search = '';
let showColumnFilters = false;
let columnFilters: ColumnFilters = {};
let columnValueFilters: ColumnValueFilters = {};
let sort: SortConfig | null = null;
let stickyFirstColumn = true;
let defaultRowHeight = 28;
let schemaOpen = false;
let schemaTab: 'columns' | 'rowgroups' = 'columns';
let expandedProfileCol: string | null = null;
const profileCache = new Map<string, ColumnProfile>();

let selectedDisplayIdx: number | null = null;
let selectedColIdx: number | null = null;
let editingCell: { displayIdx: number; cIdx: number; seed?: string } | null = null;
const columnWidths = new Map<string, number>();
const rowHeights = new Map<number, number>(); // sourceIndex -> px height

let searchTimer: number | null = null;
let fpSearchTimer: number | null = null;
let toastTimer: number | null = null;
let scrollRaf = 0;
let pendingScrollToEnd = false;

// AutoFilter popover state
let activeFilterCol: string | null = null;
let fpOptions: ColumnValueOption[] = [];
let fpSelectedTokens = new Set<string>();
let fpAllMode = true;
let fpTotalUnique = 0;
let fpTruncated = false;

// ---------- Helpers ----------
function indexToExcelCol(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function shortTypeLabel(type: LogicalColumnType): { label: string; cls: string } {
  switch (type) {
    case 'INT64':
    case 'INT32':
      return { label: 'INT', cls: 'num' };
    case 'FLOAT64':
      return { label: 'FLT', cls: 'num' };
    case 'BOOLEAN':
      return { label: 'BOOL', cls: 'bool' };
    case 'TIMESTAMP':
      return { label: 'DATE', cls: 'date' };
    case 'JSON':
      return { label: 'JSON', cls: '' };
    case 'BINARY':
      return { label: 'BIN', cls: '' };
    default:
      return { label: 'STR', cls: '' };
  }
}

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
      if (Math.abs(value) > 0 && Math.abs(value) < 0.001) return value.toExponential(2);
      return Number.isInteger(value) ? value.toFixed(1) : Number(value.toFixed(4)).toString();
    }
    return String(value);
  }
  return value;
}

function serializeForClipboard(value: SerializedCell): string {
  return value === null ? '' : String(value);
}

function showToast(message: string): void {
  toast.textContent = message;
  toast.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2200);
}

function isColumnFiltered(colName: string): boolean {
  return (
    Boolean(columnFilters[colName]?.trim()) ||
    Object.prototype.hasOwnProperty.call(columnValueFilters, colName)
  );
}

function hasActiveFilters(): boolean {
  return (
    search.trim().length > 0 ||
    Object.values(columnFilters).some((v) => v.trim().length > 0) ||
    Object.keys(columnValueFilters).length > 0
  );
}

function getColumnWidth(name: string): number {
  return columnWidths.get(name) ?? DEFAULT_COL_WIDTH;
}

function getActiveColumns(): ColumnSchema[] {
  if (viewMode === 'sql' && activeSqlResult) return activeSqlResult.columns;
  return metaData?.columns ?? [];
}

function getActiveRowCount(): number {
  if (viewMode === 'sql' && activeSqlResult) return activeSqlResult.rowCount;
  return metaData?.totalFiltered ?? 0;
}

function getActiveRow(displayIdx: number): PageRowPayload | undefined {
  if (viewMode === 'sql' && activeSqlResult) return activeSqlResult.rows[displayIdx];
  return rowCache.get(displayIdx);
}

function isGridEditable(): boolean {
  return viewMode === 'sheet' && Boolean(metaData?.editable);
}

function quoteSqlIdent(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
    ? name
    : `"${name.replace(/"/g, '""')}"`;
}

// ---------- Chunk Fetching (Continuous Virtual Scroll) ----------
function requestChunk(chunkOffset: number, kind: 'requestPage' | 'refresh' = 'requestPage'): void {
  const safeOffset = Math.max(0, chunkOffset);
  if (kind === 'requestPage' && inflightChunks.has(safeOffset)) {
    return;
  }
  inflightChunks.add(safeOffset);
  const requestId = ++reqCounter;
  pendingChunkMeta.set(requestId, queryVersion);
  vscode.postMessage({
    type: kind,
    requestId,
    offset: safeOffset,
    limit: CHUNK_SIZE,
    search,
    columnFilters,
    columnValueFilters,
    sort,
  });
}

function reloadFromStart(resetScroll = false, kind: 'requestPage' | 'refresh' = 'requestPage'): void {
  queryVersion++;
  rowCache.clear();
  inflightChunks.clear();
  profileCache.clear();
  editingCell = null;
  if (resetScroll) {
    gridWrap.scrollTop = 0;
  }
  const targetOffset = resetScroll
    ? 0
    : Math.floor(Math.max(0, Math.floor(gridWrap.scrollTop / defaultRowHeight)) / CHUNK_SIZE) * CHUNK_SIZE;
  requestChunk(targetOffset, kind);
}

function ensureVisibleChunksLoaded(startIdx: number, endIdx: number): void {
  if (viewMode !== 'sheet' || !metaData || metaData.totalFiltered === 0) return;
  const firstChunk = Math.floor(startIdx / CHUNK_SIZE) * CHUNK_SIZE;
  const lastChunk = Math.floor(endIdx / CHUNK_SIZE) * CHUNK_SIZE;
  for (let off = firstChunk; off <= lastChunk; off += CHUNK_SIZE) {
    if (off >= metaData.totalFiltered) break;
    // Check if first row of chunk is missing
    if (!rowCache.has(off) && !inflightChunks.has(off)) {
      requestChunk(off);
    }
  }
}

// ---------- Chrome & View Mode Sync ----------
function updateHeaderAndToolbar(): void {
  modeGridBtn.classList.toggle('active', viewMode === 'sheet');
  modeGridBtn.setAttribute('aria-selected', String(viewMode === 'sheet'));
  modeSqlBtn.classList.toggle('active', viewMode === 'sql');
  modeSqlBtn.setAttribute('aria-selected', String(viewMode === 'sql'));
  modeDescribeBtn.classList.toggle('active', viewMode === 'describe');
  modeDescribeBtn.setAttribute('aria-selected', String(viewMode === 'describe'));

  sqlPanel.hidden = viewMode !== 'sql';
  sqlResetBtn.hidden = !(viewMode === 'sql' && activeSqlResult);
  sheetTools.hidden = viewMode === 'describe';
  formulaBar.hidden = viewMode === 'describe';

  if (metaData) {
    formatBadge.textContent = metaData.format.toUpperCase();
    formatBadge.className = `format-badge ${metaData.format}`;
    fileNameLabel.textContent = metaData.name;
    dimsPill.textContent = `${formatNumber(metaData.totalRows)} × ${metaData.columns.length}`;
  }

  toggleFiltersBtn.classList.toggle('active', showColumnFilters);
  toggleStickyBtn.classList.toggle('active', stickyFirstColumn);
  schemaBtn.classList.toggle('active', schemaOpen);
  clearFiltersBtn.hidden = !hasActiveFilters();
  rowHeightSelect.value = String(defaultRowHeight);

  const editable = isGridEditable();
  const dirty = Boolean(metaData?.dirty);
  addRowBtn.disabled = !editable;
  deleteRowBtn.disabled = !editable || selectedDisplayIdx === null || !getActiveRow(selectedDisplayIdx);
  saveBtn.disabled = !editable || !dirty;
  saveBtn.classList.toggle('dirty', editable && dirty);
  saveBtnLabel.textContent = dirty && metaData ? `Save (${metaData.dirtyCount})` : 'Save';
}

function updateFormulaBar(): void {
  const cols = getActiveColumns();
  if (selectedDisplayIdx === null || selectedColIdx === null) {
    const r = selectedDisplayIdx !== null ? getActiveRow(selectedDisplayIdx) : undefined;
    cellRefBox.textContent = r ? `Row ${r.sourceIndex + 1}` : '—';
    formulaInput.value = '';
    formulaInput.disabled = true;
    return;
  }
  const row = getActiveRow(selectedDisplayIdx);
  const col = cols[selectedColIdx];
  if (!row || !col) {
    cellRefBox.textContent = '—';
    formulaInput.value = '';
    formulaInput.disabled = true;
    return;
  }
  cellRefBox.textContent = `${indexToExcelCol(selectedColIdx)}${row.sourceIndex + 1}`;
  const val = row.cells[selectedColIdx];
  formulaInput.value = val === null ? '' : String(val);
  formulaInput.disabled = !isGridEditable();
  formulaInput.placeholder = isGridEditable()
    ? `${col.name} (${col.type}) — press Enter to save`
    : 'Read-only value';
}

function setViewMode(next: ViewMode): void {
  viewMode = next;
  editingCell = null;
  closeFilterPopover();
  updateHeaderAndToolbar();

  if (next === 'describe') {
    gridWrap.hidden = true;
    describeView.hidden = false;
    loadingState.hidden = true;
    const requestId = ++latestDescribeRequestId;
    vscode.postMessage({ type: 'getDescribeTable', requestId });
    renderStatus();
    return;
  }

  describeView.hidden = true;
  if (metaData) {
    loadingState.hidden = true;
    gridWrap.hidden = false;
  }
  if (next === 'sql') {
    if (metaData) renderSqlChips(metaData);
    if (!sqlInput.value.trim()) {
      sqlInput.value = 'SELECT * FROM data LIMIT 100';
    }
    sqlInput.focus();
  }
  selectedDisplayIdx = null;
  selectedColIdx = null;
  updateFormulaBar();
  renderGrid();
  renderStatus();
}

// ---------- Virtual-Scrolled Spreadsheet Renderer ----------
function buildTableHead(cols: ColumnSchema[], colWin: ColWindow): HTMLTableSectionElement {
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');

  const cornerTh = document.createElement('th');
  cornerTh.className = 'row-num-col sticky-corner';
  cornerTh.style.width = `${ROW_NUM_WIDTH}px`;
  cornerTh.textContent = '#';
  headerRow.appendChild(cornerTh);

  const appendHeaderSpacer = (row: HTMLTableRowElement, width: number) => {
    if (width <= 0) return;
    const sp = document.createElement('th');
    sp.style.width = `${width}px`;
    sp.style.minWidth = `${width}px`;
    sp.style.maxWidth = `${width}px`;
    sp.style.padding = '0';
    sp.style.border = 'none';
    row.appendChild(sp);
  };

  let insertedLeft = false;
  for (const colIdx of colWin.indices) {
    if (!insertedLeft && colWin.leftSpacerPx > 0 && (!stickyFirstColumn || colIdx > 0)) {
      appendHeaderSpacer(headerRow, colWin.leftSpacerPx);
      insertedLeft = true;
    }
    const col = cols[colIdx];
    const th = document.createElement('th');
    const width = getColumnWidth(col.name);
    th.style.width = `${width}px`;
    th.style.minWidth = `${width}px`;
    th.style.maxWidth = `${width}px`;
    if (stickyFirstColumn && colIdx === 0) {
      th.classList.add('sticky-col');
      th.style.left = `${ROW_NUM_WIDTH}px`;
    }
    if (selectedColIdx === colIdx) {
      th.classList.add('active-col-head');
    }

    const inner = document.createElement('div');
    inner.className = 'th-inner';

    const sortBtn = document.createElement('button');
    sortBtn.type = 'button';
    sortBtn.className = 'th-sort-btn';
    sortBtn.title = `Sort by ${col.name} (${col.type})`;
    sortBtn.addEventListener('click', () => {
      if (viewMode === 'sheet') toggleSort(col.name);
    });

    const letter = document.createElement('span');
    letter.className = 'th-col-letter';
    letter.textContent = indexToExcelCol(colIdx);

    const name = document.createElement('span');
    name.className = 'th-name';
    name.textContent = col.name;

    sortBtn.append(letter, name);
    if (viewMode === 'sheet' && sort?.column === col.name) {
      const arrow = document.createElement('span');
      arrow.className = 'th-sort-icon';
      arrow.textContent = sort.direction === 'asc' ? '▲' : '▼';
      sortBtn.appendChild(arrow);
    }

    const st = shortTypeLabel(col.type);
    const typeTag = document.createElement('span');
    typeTag.className = `th-type ${st.cls}`;
    typeTag.textContent = st.label;

    inner.append(sortBtn, typeTag);

    if (viewMode === 'sheet') {
      const filterBtn = document.createElement('button');
      filterBtn.type = 'button';
      filterBtn.className = 'th-filter-btn';
      filterBtn.textContent = '▾';
      filterBtn.title = `Filter & sort ${col.name}`;
      if (isColumnFiltered(col.name)) filterBtn.classList.add('filtered');
      filterBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openFilterPopover(filterBtn, col);
      });
      inner.appendChild(filterBtn);
    }

    const resizeHandle = document.createElement('span');
    resizeHandle.className = 'resize-handle';
    resizeHandle.title = 'Drag to resize · Double-click to auto-fit';
    resizeHandle.addEventListener('mousedown', (e) => startColumnResize(e, col.name));
    resizeHandle.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      autoFitColumn(colIdx);
    });

    th.append(inner, resizeHandle);
    headerRow.appendChild(th);
  }
  appendHeaderSpacer(headerRow, colWin.rightSpacerPx);

  thead.appendChild(headerRow);

  if (showColumnFilters && viewMode === 'sheet') {
    const filterRow = document.createElement('tr');
    filterRow.className = 'filter-row';
    const emptyTh = document.createElement('th');
    emptyTh.className = 'row-num-col sticky-corner';
    filterRow.appendChild(emptyTh);

    let insertedFilterLeft = false;
    for (const colIdx of colWin.indices) {
      if (!insertedFilterLeft && colWin.leftSpacerPx > 0 && (!stickyFirstColumn || colIdx > 0)) {
        appendHeaderSpacer(filterRow, colWin.leftSpacerPx);
        insertedFilterLeft = true;
      }
      const col = cols[colIdx];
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
      input.placeholder = isNumericType(col.type) ? '>10, null' : 'filter…';
      input.addEventListener('input', () => {
        columnFilters[col.name] = input.value;
        updateHeaderAndToolbar();
        if (searchTimer !== null) window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => reloadFromStart(true), 160);
      });
      th.appendChild(input);
      filterRow.appendChild(th);
    }
    appendHeaderSpacer(filterRow, colWin.rightSpacerPx);
    thead.appendChild(filterRow);
  }

  return thead;
}

function renderGrid(): void {
  if (viewMode === 'describe') return;
  const cols = getActiveColumns();
  const totalRows = getActiveRowCount();
  if (cols.length === 0) {
    grid.replaceChildren();
    return;
  }

  const activeEl = document.activeElement as HTMLInputElement | null;
  const focusedFilterCol =
    activeEl && activeEl.classList.contains('col-filter-input')
      ? activeEl.dataset.col ?? null
      : null;
  const focusedSelStart = focusedFilterCol ? activeEl?.selectionStart ?? null : null;
  const focusedSelEnd = focusedFilterCol ? activeEl?.selectionEnd ?? null : null;

  const colWin = getVisibleColWindow(cols);
  const totalRenderedCols =
    1 +
    colWin.indices.length +
    (colWin.leftSpacerPx > 0 ? 1 : 0) +
    (colWin.rightSpacerPx > 0 ? 1 : 0);

  const colgroup = document.createElement('colgroup');
  const numCol = document.createElement('col');
  numCol.style.width = `${ROW_NUM_WIDTH}px`;
  colgroup.appendChild(numCol);
  let insertedCgLeft = false;
  for (const colIdx of colWin.indices) {
    if (!insertedCgLeft && colWin.leftSpacerPx > 0 && (!stickyFirstColumn || colIdx > 0)) {
      const sp = document.createElement('col');
      sp.style.width = `${colWin.leftSpacerPx}px`;
      colgroup.appendChild(sp);
      insertedCgLeft = true;
    }
    const c = document.createElement('col');
    c.style.width = `${getColumnWidth(cols[colIdx].name)}px`;
    colgroup.appendChild(c);
  }
  if (colWin.rightSpacerPx > 0) {
    const sp = document.createElement('col');
    sp.style.width = `${colWin.rightSpacerPx}px`;
    colgroup.appendChild(sp);
  }

  const thead = buildTableHead(cols, colWin);
  const tbody = document.createElement('tbody');
  let inputToFocus: HTMLInputElement | null = null;
  let shouldSelectAll = true;

  if (totalRows === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = totalRenderedCols;
    td.className = 'empty-cell';
    td.textContent =
      viewMode === 'sql'
        ? 'Query returned 0 rows.'
        : hasActiveFilters()
          ? 'No rows match the current search or filters.'
          : 'This file is empty. Click "+ Row" to add data.';
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    const metrics = getScrollMetrics(totalRows);
    const viewportH = Math.max(240, gridWrap.clientHeight || 600);
    const rawStart = metrics.pxToRow(gridWrap.scrollTop);
    const visibleCount = Math.ceil(viewportH / defaultRowHeight);
    const startIdx = Math.max(0, rawStart - OVERSCAN_ROWS);
    const endIdx = Math.min(totalRows - 1, rawStart + visibleCount + OVERSCAN_ROWS);

    if (viewMode === 'sheet') {
      ensureVisibleChunksLoaded(startIdx, endIdx);
    }

    // Top virtual spacer (scaled safely for 1M–10M+ rows)
    if (startIdx > 0) {
      const topSpacer = document.createElement('tr');
      topSpacer.className = 'spacer-row';
      const td = document.createElement('td');
      td.colSpan = totalRenderedCols;
      td.style.height = `${Math.round(metrics.rowToPx(startIdx))}px`;
      topSpacer.appendChild(td);
      tbody.appendChild(topSpacer);
    }

    const editable = isGridEditable();

    for (let dIdx = startIdx; dIdx <= endIdx; dIdx++) {
      const row = getActiveRow(dIdx);
      const tr = document.createElement('tr');
      const rHeight = row ? rowHeights.get(row.sourceIndex) ?? defaultRowHeight : defaultRowHeight;
      tr.style.height = `${rHeight}px`;
      if (rHeight > 34) tr.classList.add('row-tall');
      if (dIdx % 2 === 1) tr.classList.add('zebra');
      if (selectedDisplayIdx === dIdx) tr.classList.add('row-selected');

      const numTd = document.createElement('td');
      numTd.className = 'row-num-col';
      numTd.textContent = row ? String(row.sourceIndex + 1) : String(dIdx + 1);

      if (row) {
        numTd.addEventListener('click', () => {
          editingCell = null;
          selectedDisplayIdx = dIdx;
          selectedColIdx = null;
          updateHeaderAndToolbar();
          updateFormulaBar();
          renderGrid();
          renderStatus();
        });
        numTd.addEventListener('dblclick', () => {
          copyText(row.cells.map(serializeForClipboard).join('\t'), `row ${row.sourceIndex + 1}`);
        });

        const rh = document.createElement('span');
        rh.className = 'row-resize-handle';
        rh.title = 'Drag to resize row height · Double-click to reset';
        rh.addEventListener('mousedown', (e) => startRowResize(e, row.sourceIndex, tr));
        rh.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          rowHeights.delete(row.sourceIndex);
          tr.style.height = `${defaultRowHeight}px`;
          tr.classList.toggle('row-tall', defaultRowHeight > 34);
        });
        numTd.appendChild(rh);
      }
      tr.appendChild(numTd);

      const dirtySet = new Set(row?.dirtyCols ?? []);
      let insertedTdLeft = false;

      for (const cIdx of colWin.indices) {
        if (!insertedTdLeft && colWin.leftSpacerPx > 0 && (!stickyFirstColumn || cIdx > 0)) {
          const sp = document.createElement('td');
          sp.style.padding = '0';
          sp.style.border = 'none';
          tr.appendChild(sp);
          insertedTdLeft = true;
        }
        const col = cols[cIdx];
        const td = document.createElement('td');
        if (stickyFirstColumn && cIdx === 0) {
          td.classList.add('sticky-col');
          td.style.left = `${ROW_NUM_WIDTH}px`;
        }

        if (!row) {
          td.className = `${td.className} cell-null`.trim();
          td.textContent = '…';
          tr.appendChild(td);
          continue;
        }

        const val = row.cells[cIdx];
        const isEditing = editingCell?.displayIdx === dIdx && editingCell?.cIdx === cIdx;
        if (dirtySet.has(cIdx)) td.classList.add('cell-dirty');
        if (selectedDisplayIdx === dIdx && selectedColIdx === cIdx) td.classList.add('cell-selected');

        if (isEditing) {
          td.classList.add('cell-editing');
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'cell-editor-input';
          const seeded = editingCell?.seed !== undefined;
          input.value = seeded ? editingCell!.seed! : val === null ? '' : String(val);
          shouldSelectAll = !seeded;

          let finished = false;
          const finish = (commit: boolean, move?: 'down' | 'right' | 'left') => {
            if (finished) return;
            finished = true;
            const nextVal = input.value;
            editingCell = null;

            if (move === 'down') {
              selectedDisplayIdx = Math.min(totalRows - 1, dIdx + 1);
              selectedColIdx = cIdx;
            } else if (move === 'right') {
              selectedDisplayIdx = dIdx;
              selectedColIdx = Math.min(cols.length - 1, cIdx + 1);
            } else if (move === 'left') {
              selectedDisplayIdx = dIdx;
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
            updateFormulaBar();
            renderGrid();
            renderStatus();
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
          td.title = editable
            ? `${val === null ? 'null' : String(val)} (type, F2, or double-click)`
            : val === null
              ? 'null'
              : String(val);

          if (val === null) td.classList.add('cell-null');
          else if (typeof val === 'boolean') td.classList.add(val ? 'cell-bool-true' : 'cell-bool-false');
          else if (isNumericType(col.type) && typeof val === 'number') td.classList.add('cell-num');
          else if (col.type === 'TIMESTAMP') td.classList.add('cell-date');

          td.addEventListener('click', () => {
            if (editingCell && (editingCell.displayIdx !== dIdx || editingCell.cIdx !== cIdx)) return;
            selectedDisplayIdx = dIdx;
            selectedColIdx = cIdx;
            updateHeaderAndToolbar();
            updateFormulaBar();
            renderGrid();
            renderStatus();
          });
          td.addEventListener('dblclick', () => {
            if (editable) startEditing(dIdx, cIdx);
            else copyText(serializeForClipboard(val), col.name);
          });
        }

        tr.appendChild(td);
      }

      if (colWin.rightSpacerPx > 0) {
        const sp = document.createElement('td');
        sp.style.padding = '0';
        sp.style.border = 'none';
        tr.appendChild(sp);
      }

      tbody.appendChild(tr);
    }

    // Bottom virtual spacer (scaled safely for 1M–10M+ rows)
    const remaining = totalRows - 1 - endIdx;
    if (remaining > 0) {
      const botSpacer = document.createElement('tr');
      botSpacer.className = 'spacer-row';
      const td = document.createElement('td');
      td.colSpan = totalRenderedCols;
      td.style.height = `${Math.round(metrics.rowToPx(remaining))}px`;
      botSpacer.appendChild(td);
      tbody.appendChild(botSpacer);
    }
  }

  grid.replaceChildren(colgroup, thead, tbody);

  if (inputToFocus) {
    const inp = inputToFocus as HTMLInputElement;
    inp.focus();
    if (shouldSelectAll) inp.select();
    else inp.setSelectionRange(inp.value.length, inp.value.length);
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

function renderStatus(): void {
  if (!metaData) return;

  const leftParts = [metaData.format.toUpperCase(), formatBytes(metaData.fileSize)];
  if (metaData.parquetMeta) {
    leftParts.push(
      `${metaData.parquetMeta.numRowGroups} RG (${metaData.parquetMeta.compressionSummary.join(', ') || 'RAW'})`,
    );
  }
  statusLeft.textContent = leftParts.join(' · ');

  const total = getActiveRowCount();
  if (viewMode === 'describe') {
    statusCenter.textContent = describeData ? `Describe computed in ${describeData.elapsedMs} ms` : '';
  } else if (total > 0) {
    const metrics = getScrollMetrics(total);
    const start = Math.min(total, metrics.pxToRow(gridWrap.scrollTop) + 1);
    const vis = Math.ceil((gridWrap.clientHeight || 500) / defaultRowHeight);
    const end = Math.min(total, start + vis);
    const filteredNote =
      viewMode === 'sheet' && metaData.totalFiltered !== metaData.totalRows
        ? ` (filtered from ${formatNumber(metaData.totalRows)})`
        : '';
    statusCenter.textContent = `Rows ${formatNumber(start)}–${formatNumber(end)} of ${formatNumber(total)}${filteredNote}`;
  } else {
    statusCenter.textContent = '0 rows';
  }

  if (viewMode === 'sql' && activeSqlResult) {
    statusRight.textContent = `SQL · ${activeSqlResult.elapsedMs} ms`;
  } else if (viewMode === 'describe') {
    statusRight.textContent = 'Summary view';
  } else if (!metaData.editable) {
    statusRight.textContent = metaData.truncated
      ? `Read-only (cap: ${formatNumber(metaData.loadedRows)} rows)`
      : 'Read-only · Double-click to copy';
  } else if (metaData.dirty) {
    statusRight.textContent = `${formatNumber(metaData.dirtyCount)} unsaved · Ctrl+S`;
  } else {
    statusRight.textContent = 'Editable · Scroll continuously';
  }
}

// ---------- pandas df.describe() Renderer ----------
function renderDescribeView(data: DescribeTableResponse): void {
  describeMeta.textContent = `${formatNumber(data.totalRows)} rows × ${data.totalColumns} columns · computed in ${data.elapsedMs} ms`;

  describeCards.replaceChildren();
  const kpis: Array<[string, string]> = [
    ['Total Rows', formatNumber(data.totalRows)],
    ['Columns', formatNumber(data.totalColumns)],
    ['Numeric / Other', `${data.numericColumns} / ${data.categoricalColumns}`],
    ['Total Nulls', formatNumber(data.totalNulls)],
  ];
  for (const [label, value] of kpis) {
    const card = document.createElement('div');
    card.className = 'desc-kpi';
    const l = document.createElement('div');
    l.className = 'desc-kpi-label';
    l.textContent = label;
    const v = document.createElement('div');
    v.className = 'desc-kpi-val';
    v.textContent = value;
    card.append(l, v);
    describeCards.appendChild(card);
  }

  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  const mTh = document.createElement('th');
  mTh.className = 'metric-col';
  mTh.textContent = 'metric';
  hr.appendChild(mTh);

  for (const col of data.columns) {
    const th = document.createElement('th');
    th.textContent = col.name;
    const typeSpan = document.createElement('span');
    typeSpan.className = 'desc-col-type';
    typeSpan.textContent = col.type;
    th.appendChild(typeSpan);
    hr.appendChild(th);
  }
  thead.appendChild(hr);

  const metricRows: Array<{ label: string; get: (c: DescribeTableResponse['columns'][number]) => string | undefined }> = [
    { label: 'count', get: (c) => formatNumber(c.count) },
    { label: 'nulls', get: (c) => `${formatNumber(c.nulls)} (${c.nullPct}%)` },
    { label: 'unique', get: (c) => formatNumber(c.unique) },
    { label: 'mean', get: (c) => c.mean },
    { label: 'std', get: (c) => c.std },
    { label: 'min', get: (c) => c.min },
    { label: '25%', get: (c) => c.p25 },
    { label: '50% (median)', get: (c) => c.p50 },
    { label: '75%', get: (c) => c.p75 },
    { label: 'p95', get: (c) => c.p95 },
    { label: 'max', get: (c) => c.max },
    { label: 'sum', get: (c) => c.sum },
    { label: 'top', get: (c) => c.top },
    { label: 'freq', get: (c) => (c.freq !== undefined ? formatNumber(c.freq) : undefined) },
  ];

  const tbody = document.createElement('tbody');
  for (const m of metricRows) {
    const tr = document.createElement('tr');
    const lblTd = document.createElement('td');
    lblTd.className = 'metric-col';
    lblTd.textContent = m.label;
    tr.appendChild(lblTd);
    for (const col of data.columns) {
      const td = document.createElement('td');
      const val = m.get(col);
      if (val === undefined) {
        td.textContent = '—';
        td.className = 'desc-na';
      } else {
        td.textContent = val;
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }

  describeTable.replaceChildren(thead, tbody);
}

// ---------- Schema Drawer ----------
function renderSchemaDrawer(): void {
  schemaDrawer.hidden = !schemaOpen;
  if (!schemaOpen || !metaData) return;

  const data = viewMode === 'sql' && activeSqlResult
    ? {
        ...metaData,
        columns: activeSqlResult.columns,
        totalRows: activeSqlResult.rowCount,
        loadedRows: activeSqlResult.rowCount,
        parquetMeta: undefined,
      }
    : metaData;

  drawerSummary.replaceChildren();
  for (const [label, value] of [
    ['Format', data.format.toUpperCase()],
    ['Rows', formatNumber(data.totalRows)],
    ['Size', formatBytes(data.fileSize)],
  ]) {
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
      nameBtn.addEventListener('click', () => {
        if (viewMode === 'sheet') toggleSort(col.name);
      });

      const headRight = document.createElement('div');
      headRight.className = 'schema-col-actions';
      const typeTag = document.createElement('span');
      typeTag.className = 'schema-col-type';
      typeTag.textContent = col.type;
      headRight.appendChild(typeTag);

      if (viewMode === 'sheet') {
        const statsBtn = document.createElement('button');
        statsBtn.type = 'button';
        statsBtn.className = 'mini-action-btn';
        statsBtn.textContent = expandedProfileCol === col.name ? 'Hide' : 'Stats';
        statsBtn.addEventListener('click', () => {
          if (expandedProfileCol === col.name) {
            expandedProfileCol = null;
            renderSchemaDrawer();
          } else {
            expandedProfileCol = col.name;
            renderSchemaDrawer();
            if (!profileCache.has(col.name)) {
              const requestId = ++latestProfileRequestId;
              vscode.postMessage({ type: 'getColumnProfile', requestId, column: col.name });
            }
          }
        });
        headRight.appendChild(statsBtn);

        const colSqlBtn = document.createElement('button');
        colSqlBtn.type = 'button';
        colSqlBtn.className = 'mini-action-btn';
        colSqlBtn.textContent = 'SQL';
        colSqlBtn.addEventListener('click', () => {
          const qc = quoteSqlIdent(col.name);
          sqlInput.value = isNumericType(col.type)
            ? `SELECT COUNT(*) AS count, MIN(${qc}) AS min_val, AVG(${qc}) AS mean, MAX(${qc}) AS max_val FROM data`
            : `SELECT ${qc}, COUNT(*) AS count FROM data GROUP BY ${qc} ORDER BY count DESC LIMIT 25`;
          setViewMode('sql');
          runSqlQuery();
        });
        headRight.appendChild(colSqlBtn);
      }

      head.append(nameBtn, headRight);

      const nullPct =
        data.loadedRows > 0 ? Math.round((col.nullCount / data.loadedRows) * 1000) / 10 : 0;

      const meta = document.createElement('div');
      meta.className = 'schema-item-meta';
      meta.textContent = [
        `${formatNumber(col.distinctCount)} distinct`,
        `${formatNumber(col.nullCount)} null (${nullPct}%)`,
      ].join(' · ');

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

      if (expandedProfileCol === col.name && viewMode === 'sheet') {
        const profBox = document.createElement('div');
        profBox.className = 'profile-box';
        const prof = profileCache.get(col.name);
        if (!prof) {
          profBox.textContent = 'Computing distribution…';
        } else {
          if (prof.numeric) {
            const numGrid = document.createElement('div');
            numGrid.className = 'profile-metrics';
            for (const [k, v] of [
              ['Mean', formatNumber(prof.numeric.mean)],
              ['Median', formatNumber(prof.numeric.median)],
              ['P95', formatNumber(prof.numeric.p95)],
              ['Std Dev', formatNumber(prof.numeric.stdDev)],
            ]) {
              const cell = document.createElement('div');
              const lbl = document.createElement('div');
              lbl.className = 'pm-label';
              lbl.textContent = k;
              const valEl = document.createElement('div');
              valEl.className = 'pm-val';
              valEl.textContent = v;
              cell.append(lbl, valEl);
              numGrid.appendChild(cell);
            }
            profBox.appendChild(numGrid);
          }

          if (prof.histogram && prof.histogram.length > 0) {
            const title = document.createElement('div');
            title.className = 'profile-subtitle';
            title.textContent = 'Distribution';
            profBox.appendChild(title);

            const maxBin = Math.max(1, ...prof.histogram.map((b) => b.count));
            const hist = document.createElement('div');
            hist.className = 'profile-histogram';
            for (const bin of prof.histogram) {
              const wrap = document.createElement('div');
              wrap.className = 'hist-bar-wrap';
              wrap.title = `${bin.label}: ${formatNumber(bin.count)} (${bin.pct}%)`;
              const barEl = document.createElement('div');
              barEl.className = 'hist-bar';
              barEl.style.height = `${Math.max(4, Math.round((bin.count / maxBin) * 100))}%`;
              wrap.appendChild(barEl);
              hist.appendChild(wrap);
            }
            profBox.appendChild(hist);
            const labels = document.createElement('div');
            labels.className = 'hist-labels';
            const lo = document.createElement('span');
            lo.textContent = prof.histogram[0].label.split('–')[0];
            const hi = document.createElement('span');
            hi.textContent = prof.histogram[prof.histogram.length - 1].label.split('–').pop() ?? '';
            labels.append(lo, hi);
            profBox.appendChild(labels);
          }

          if (prof.topValues.length > 0) {
            const title = document.createElement('div');
            title.className = 'profile-subtitle';
            title.textContent = 'Top Values';
            profBox.appendChild(title);

            for (const tv of prof.topValues.slice(0, 6)) {
              const row = document.createElement('button');
              row.type = 'button';
              row.className = 'top-val-row';
              row.title = `Filter ${col.name} = ${tv.label}`;
              row.addEventListener('click', () => {
                columnValueFilters[col.name] = [tv.isNull ? '\0__NULL__\0' : tv.label];
                updateHeaderAndToolbar();
                reloadFromStart(true);
              });
              const lbl = document.createElement('span');
              lbl.className = tv.isNull ? 'tv-label cell-null' : 'tv-label';
              lbl.textContent = tv.label;
              const bw = document.createElement('span');
              bw.className = 'tv-bar-wrap';
              const bf = document.createElement('span');
              bf.className = 'tv-bar-fill';
              bf.style.width = `${Math.max(2, tv.pct)}%`;
              bw.appendChild(bf);
              const pct = document.createElement('span');
              pct.className = 'tv-pct';
              pct.textContent = `${tv.pct}%`;
              row.append(lbl, bw, pct);
              profBox.appendChild(row);
            }
          }
        }
        card.appendChild(profBox);
      }

      drawerBody.appendChild(card);
    }
  } else if (data.parquetMeta) {
    const info = document.createElement('div');
    info.className = 'schema-item';
    for (const text of [
      `Parquet v${data.parquetMeta.version} · ${data.parquetMeta.numRowGroups} row groups`,
      `Codecs: ${data.parquetMeta.compressionSummary.join(', ') || 'UNCOMPRESSED'}`,
      `Writer: ${data.parquetMeta.createdBy}`,
    ]) {
      const line = document.createElement('div');
      line.className = 'schema-item-meta';
      line.textContent = text;
      info.appendChild(line);
    }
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
      meta.textContent = `${rg.codecs.join(', ')} · ${formatBytes(rg.totalByteSize)} / ${formatBytes(rg.uncompressedByteSize)} (${ratio}x)`;
      card.append(head, meta);
      for (const c of rg.columns.slice(0, 8)) {
        const row = document.createElement('div');
        row.className = 'rg-col-row';
        const cn = document.createElement('span');
        cn.textContent = c.name;
        const cs = document.createElement('span');
        cs.textContent = `${c.codec} · ${formatBytes(c.compressedBytes)}${c.nullCount !== null ? ` · ${c.nullCount} null` : ''}`;
        row.append(cn, cs);
        card.appendChild(row);
      }
      drawerBody.appendChild(card);
    }
  }
}

// ---------- SQL Chips & Execution ----------
function renderSqlChips(data: PageResponse): void {
  sqlChips.replaceChildren();
  const numCol = data.columns.find((c) => isNumericType(c.type));
  const catCol = data.columns.find((c) => c.type === 'UTF8' || c.type === 'BOOLEAN');
  const nullCol = data.columns.find((c) => c.nullCount > 0);
  const presets: Array<{ label: string; sql: string }> = [
    { label: 'All (100)', sql: 'SELECT * FROM data LIMIT 100' },
  ];
  if (numCol) {
    const qn = quoteSqlIdent(numCol.name);
    presets.push({ label: `Top 20 ${numCol.name}`, sql: `SELECT * FROM data ORDER BY ${qn} DESC LIMIT 20` });
    presets.push({ label: 'Summary', sql: `SELECT COUNT(*) AS rows, MIN(${qn}) AS min_val, AVG(${qn}) AS avg_val, MAX(${qn}) AS max_val FROM data` });
  }
  if (catCol) {
    const qc = quoteSqlIdent(catCol.name);
    presets.push({ label: `Count by ${catCol.name}`, sql: `SELECT ${qc}, COUNT(*) AS count FROM data GROUP BY ${qc} ORDER BY count DESC LIMIT 25` });
  }
  if (nullCol) {
    const q0 = quoteSqlIdent(nullCol.name);
    presets.push({ label: `Nulls in ${nullCol.name}`, sql: `SELECT * FROM data WHERE ${q0} IS NULL LIMIT 50` });
  }
  for (const preset of presets) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sql-chip';
    btn.textContent = preset.label;
    btn.title = preset.sql;
    btn.addEventListener('click', () => {
      sqlInput.value = preset.sql;
      runSqlQuery();
    });
    sqlChips.appendChild(btn);
  }
}

function runSqlQuery(): void {
  const query = sqlInput.value.trim();
  if (!query) {
    sqlError.hidden = false;
    sqlError.textContent = 'Enter a SQL SELECT query.';
    return;
  }
  sqlError.hidden = true;
  sqlMeta.textContent = 'Running…';
  const requestId = ++latestSqlRequestId;
  vscode.postMessage({ type: 'runSql', requestId, sql: query });
}

// ---------- Editing, Sorting, Resizing, Copy ----------
function toggleSort(column: string): void {
  if (!sort || sort.column !== column) sort = { column, direction: 'asc' };
  else if (sort.direction === 'asc') sort = { column, direction: 'desc' };
  else sort = null;
  reloadFromStart(true);
}

function startEditing(displayIdx: number, cIdx: number, seed?: string): void {
  if (!isGridEditable()) return;
  if (!getActiveRow(displayIdx) || !getActiveColumns()[cIdx]) return;
  selectedDisplayIdx = displayIdx;
  selectedColIdx = cIdx;
  editingCell = { displayIdx, cIdx, seed };
  renderGrid();
  updateFormulaBar();
}

function autoFitColumn(colIdx: number): void {
  const cols = getActiveColumns();
  const col = cols[colIdx];
  if (!col) return;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const measure = (text: string, bold = false): number => {
    if (!ctx) return text.length * 7.5;
    ctx.font = `${bold ? '600 ' : ''}12px ${getComputedStyle(document.body).fontFamily}`;
    return ctx.measureText(text).width;
  };
  let maxPx = Math.max(MIN_COL_WIDTH, measure(col.name, true) + 74);
  const start = Math.max(0, Math.floor(gridWrap.scrollTop / defaultRowHeight) - 20);
  for (let i = start; i < start + 120; i++) {
    const r = getActiveRow(i);
    if (!r) continue;
    maxPx = Math.max(maxPx, measure(formatCellDisplay(r.cells[colIdx], col.type)) + 24);
  }
  const fitted = Math.round(Math.min(MAX_AUTOFIT_WIDTH, maxPx));
  columnWidths.set(col.name, fitted);
  renderGrid();
  showToast(`Auto-fitted "${col.name}" to ${fitted}px`);
}

function startColumnResize(event: MouseEvent, colName: string): void {
  event.preventDefault();
  event.stopPropagation();
  const startX = event.clientX;
  const startWidth = getColumnWidth(colName);
  const onMove = (moveEvent: MouseEvent) => {
    const nextWidth = Math.max(MIN_COL_WIDTH, startWidth + (moveEvent.clientX - startX));
    columnWidths.set(colName, nextWidth);
    const cols = getActiveColumns();
    if (cols.length > COL_VIRT_THRESHOLD) {
      renderGrid();
      return;
    }
    const colIdx = cols.findIndex((c) => c.name === colName);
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

function startRowResize(event: MouseEvent, sourceIndex: number, tr: HTMLTableRowElement): void {
  event.preventDefault();
  event.stopPropagation();
  const startY = event.clientY;
  const startHeight = rowHeights.get(sourceIndex) ?? defaultRowHeight;
  const onMove = (moveEvent: MouseEvent) => {
    const nextHeight = Math.round(
      Math.max(MIN_ROW_HEIGHT, Math.min(MAX_ROW_HEIGHT, startHeight + (moveEvent.clientY - startY))),
    );
    rowHeights.set(sourceIndex, nextHeight);
    tr.style.height = `${nextHeight}px`;
    tr.classList.toggle('row-tall', nextHeight > 34);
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

// ---------- AutoFilter Popover ----------
function closeFilterPopover(): void {
  activeFilterCol = null;
  filterPopover.hidden = true;
}

function renderFilterValueList(): void {
  fpValueList.replaceChildren();
  const shown = fpOptions.length;
  const selectedCount = fpAllMode ? shown : fpOptions.filter((o) => fpSelectedTokens.has(o.token)).length;
  fpValueMeta.textContent = fpTruncated
    ? `${selectedCount}/${shown} (of ${formatNumber(fpTotalUnique)})`
    : `${selectedCount}/${shown} selected`;

  if (fpOptions.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'fp-empty';
    empty.textContent = 'No matching values';
    fpValueList.appendChild(empty);
    return;
  }

  for (const opt of fpOptions) {
    const label = document.createElement('label');
    label.className = 'fp-value-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = fpAllMode || fpSelectedTokens.has(opt.token);
    cb.addEventListener('change', () => {
      if (fpAllMode) {
        fpAllMode = false;
        fpSelectedTokens = new Set(fpOptions.map((o) => o.token));
      }
      if (cb.checked) fpSelectedTokens.add(opt.token);
      else fpSelectedTokens.delete(opt.token);
      renderFilterValueList();
    });
    const text = document.createElement('span');
    text.className = opt.isNull ? 'fp-val-text cell-null' : 'fp-val-text';
    text.textContent = opt.label;
    const count = document.createElement('span');
    count.className = 'fp-val-count';
    count.textContent = formatNumber(opt.count);
    label.append(cb, text, count);
    fpValueList.appendChild(label);
  }
}

function requestColumnValues(colName: string, query: string): void {
  const requestId = ++latestValuesRequestId;
  fpValueList.replaceChildren(
    Object.assign(document.createElement('div'), {
      className: 'fp-empty',
      textContent: 'Loading values…',
    }),
  );
  vscode.postMessage({ type: 'getColumnValues', requestId, column: colName, search: query });
}

function openFilterPopover(anchor: HTMLElement, col: ColumnSchema): void {
  if (activeFilterCol === col.name && !filterPopover.hidden) {
    closeFilterPopover();
    return;
  }
  activeFilterCol = col.name;
  fpTitle.textContent = `${col.name} (${col.type})`;
  fpConditionInput.value = columnFilters[col.name] ?? '';
  fpValueSearch.value = '';
  const existing = columnValueFilters[col.name];
  if (existing) {
    fpAllMode = false;
    fpSelectedTokens = new Set(existing);
  } else {
    fpAllMode = true;
    fpSelectedTokens = new Set();
  }
  fpSortAsc.classList.toggle('active', sort?.column === col.name && sort.direction === 'asc');
  fpSortDesc.classList.toggle('active', sort?.column === col.name && sort.direction === 'desc');
  filterPopover.hidden = false;
  const rect = anchor.getBoundingClientRect();
  filterPopover.style.left = `${Math.max(8, Math.min(rect.right - 272, window.innerWidth - 280))}px`;
  filterPopover.style.top = `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 400))}px`;
  requestColumnValues(col.name, '');
}

// ---------- Event Listeners ----------
gridWrap.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = window.requestAnimationFrame(() => {
    scrollRaf = 0;
    if (!editingCell) {
      renderGrid();
      renderStatus();
    }
  });
});

modeGridBtn.addEventListener('click', () => setViewMode('sheet'));
modeSqlBtn.addEventListener('click', () => setViewMode('sql'));
modeDescribeBtn.addEventListener('click', () => setViewMode('describe'));
descBackBtn.addEventListener('click', () => setViewMode('sheet'));

descCopyMdBtn.addEventListener('click', () => {
  if (!describeData) return;
  const cols = describeData.columns;
  const header = `| metric | ${cols.map((c) => c.name).join(' | ')} |`;
  const sep = `| --- | ${cols.map(() => '---:').join(' | ')} |`;
  const rows: Array<[string, (c: DescribeTableResponse['columns'][number]) => string]> = [
    ['count', (c) => String(c.count)],
    ['nulls', (c) => `${c.nulls} (${c.nullPct}%)`],
    ['unique', (c) => String(c.unique)],
    ['mean', (c) => c.mean ?? '—'],
    ['std', (c) => c.std ?? '—'],
    ['min', (c) => c.min ?? '—'],
    ['25%', (c) => c.p25 ?? '—'],
    ['50%', (c) => c.p50 ?? '—'],
    ['75%', (c) => c.p75 ?? '—'],
    ['p95', (c) => c.p95 ?? '—'],
    ['max', (c) => c.max ?? '—'],
    ['sum', (c) => c.sum ?? '—'],
    ['top', (c) => c.top ?? '—'],
    ['freq', (c) => (c.freq !== undefined ? String(c.freq) : '—')],
  ];
  const md = [header, sep, ...rows.map(([m, fn]) => `| ${m} | ${cols.map(fn).join(' | ')} |`)].join('\n');
  copyText(md, 'Markdown summary');
});

descExportBtn.addEventListener('click', () => {
  if (!describeData) return;
  const cols = describeData.columns;
  const metricFns: Array<[string, (c: DescribeTableResponse['columns'][number]) => string | number | null]> = [
    ['count', (c) => c.count],
    ['nulls', (c) => c.nulls],
    ['null_pct', (c) => c.nullPct],
    ['unique', (c) => c.unique],
    ['mean', (c) => c.mean ?? null],
    ['std', (c) => c.std ?? null],
    ['min', (c) => c.min ?? null],
    ['25%', (c) => c.p25 ?? null],
    ['50%', (c) => c.p50 ?? null],
    ['75%', (c) => c.p75 ?? null],
    ['p95', (c) => c.p95 ?? null],
    ['max', (c) => c.max ?? null],
    ['sum', (c) => c.sum ?? null],
    ['top', (c) => c.top ?? null],
    ['freq', (c) => c.freq ?? null],
  ];
  vscode.postMessage({
    type: 'exportSqlCsv',
    columns: ['metric', ...cols.map((c) => c.name)],
    rows: metricFns.map(([m, fn]) => [m, ...cols.map(fn)]),
    suggestedSuffix: 'describe',
  });
});

searchInput.addEventListener('input', () => {
  search = searchInput.value;
  updateHeaderAndToolbar();
  if (searchTimer !== null) window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => reloadFromStart(true), 150);
});

toggleFiltersBtn.addEventListener('click', () => {
  showColumnFilters = !showColumnFilters;
  updateHeaderAndToolbar();
  renderGrid();
});

clearFiltersBtn.addEventListener('click', () => {
  search = '';
  searchInput.value = '';
  columnFilters = {};
  columnValueFilters = {};
  closeFilterPopover();
  updateHeaderAndToolbar();
  reloadFromStart(true);
});

toggleStickyBtn.addEventListener('click', () => {
  stickyFirstColumn = !stickyFirstColumn;
  updateHeaderAndToolbar();
  renderGrid();
});

rowHeightSelect.addEventListener('change', () => {
  defaultRowHeight = Number(rowHeightSelect.value) || 28;
  rowHeights.clear();
  renderGrid();
  renderStatus();
});

jumpRowInput.addEventListener('change', () => {
  const total = getActiveRowCount();
  if (total === 0) return;
  const targetRow = Math.min(Math.max(1, Number(jumpRowInput.value) || 1), total);
  const idx = targetRow - 1;
  gridWrap.scrollTop = getScrollMetrics(total).rowToPx(idx);
  selectedDisplayIdx = idx;
  selectedColIdx = selectedColIdx ?? 0;
  renderGrid();
  renderStatus();
  updateFormulaBar();
});

formulaInput.addEventListener('keydown', (e) => {
  if (!isGridEditable() || selectedDisplayIdx === null || selectedColIdx === null) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    const row = getActiveRow(selectedDisplayIdx);
    const col = getActiveColumns()[selectedColIdx];
    if (row && col) {
      vscode.postMessage({
        type: 'editCell',
        sourceIndex: row.sourceIndex,
        column: col.name,
        value: formulaInput.value,
      });
    }
    formulaInput.blur();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    updateFormulaBar();
    formulaInput.blur();
  }
});

addRowBtn.addEventListener('click', () => {
  if (!isGridEditable()) return;
  vscode.postMessage({ type: 'addRow' });
});

deleteRowBtn.addEventListener('click', () => {
  if (!isGridEditable() || selectedDisplayIdx === null) return;
  const row = getActiveRow(selectedDisplayIdx);
  if (row) vscode.postMessage({ type: 'deleteRow', sourceIndex: row.sourceIndex });
});

saveBtn.addEventListener('click', () => {
  if (isGridEditable() && metaData?.dirty) vscode.postMessage({ type: 'save' });
});

refreshBtn.addEventListener('click', () => {
  selectedDisplayIdx = null;
  selectedColIdx = null;
  closeFilterPopover();
  reloadFromStart(false, 'refresh');
});

schemaBtn.addEventListener('click', () => {
  schemaOpen = !schemaOpen;
  updateHeaderAndToolbar();
  renderSchemaDrawer();
});

closeSchemaBtn.addEventListener('click', () => {
  schemaOpen = false;
  updateHeaderAndToolbar();
  schemaDrawer.hidden = true;
});

tabColumns.addEventListener('click', () => {
  schemaTab = 'columns';
  renderSchemaDrawer();
});

tabRowGroups.addEventListener('click', () => {
  schemaTab = 'rowgroups';
  renderSchemaDrawer();
});

sqlRunBtn.addEventListener('click', runSqlQuery);
sqlResetBtn.addEventListener('click', () => {
  activeSqlResult = null;
  sqlMeta.textContent = '';
  setViewMode('sheet');
});

sqlInput.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    runSqlQuery();
  }
});

exportBtn.addEventListener('click', () => {
  if (viewMode === 'sql' && activeSqlResult) {
    vscode.postMessage({
      type: 'exportSqlCsv',
      columns: activeSqlResult.columns.map((c) => c.name),
      rows: activeSqlResult.rows.map((r) => r.cells),
      suggestedSuffix: 'query',
    });
    return;
  }
  vscode.postMessage({
    type: 'exportCsv',
    search,
    columnFilters,
    columnValueFilters,
    sort,
  });
});

openTextBtn.addEventListener('click', () => {
  vscode.postMessage({ type: 'openAsText' });
});

// AutoFilter popover actions
fpCloseBtn.addEventListener('click', closeFilterPopover);
fpSortAsc.addEventListener('click', () => {
  if (!activeFilterCol) return;
  sort = { column: activeFilterCol, direction: 'asc' };
  closeFilterPopover();
  reloadFromStart(true);
});
fpSortDesc.addEventListener('click', () => {
  if (!activeFilterCol) return;
  sort = { column: activeFilterCol, direction: 'desc' };
  closeFilterPopover();
  reloadFromStart(true);
});
fpSortClear.addEventListener('click', () => {
  if (sort?.column === activeFilterCol) {
    sort = null;
    reloadFromStart(true);
  }
  closeFilterPopover();
});
fpValueSearch.addEventListener('input', () => {
  if (!activeFilterCol) return;
  const colName = activeFilterCol;
  if (fpSearchTimer !== null) window.clearTimeout(fpSearchTimer);
  fpSearchTimer = window.setTimeout(() => requestColumnValues(colName, fpValueSearch.value), 140);
});
fpSelectAll.addEventListener('click', () => {
  fpAllMode = true;
  fpSelectedTokens.clear();
  renderFilterValueList();
});
fpSelectNone.addEventListener('click', () => {
  fpAllMode = false;
  fpSelectedTokens.clear();
  renderFilterValueList();
});
fpResetBtn.addEventListener('click', () => {
  if (!activeFilterCol) return;
  delete columnFilters[activeFilterCol];
  delete columnValueFilters[activeFilterCol];
  closeFilterPopover();
  updateHeaderAndToolbar();
  reloadFromStart(true);
});
fpApplyBtn.addEventListener('click', () => {
  if (!activeFilterCol) return;
  const cond = fpConditionInput.value.trim();
  if (cond) columnFilters[activeFilterCol] = cond;
  else delete columnFilters[activeFilterCol];
  if (fpAllMode) delete columnValueFilters[activeFilterCol];
  else columnValueFilters[activeFilterCol] = Array.from(fpSelectedTokens);
  closeFilterPopover();
  updateHeaderAndToolbar();
  reloadFromStart(true);
});

document.addEventListener('mousedown', (e) => {
  if (filterPopover.hidden) return;
  const target = e.target as Node;
  if (!filterPopover.contains(target) && !(target as Element).closest?.('.th-filter-btn')) {
    closeFilterPopover();
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !filterPopover.hidden) {
    closeFilterPopover();
    return;
  }
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (viewMode === 'describe') return;

  const total = getActiveRowCount();
  const cols = getActiveColumns();
  if (total === 0 || cols.length === 0) return;

  if ((e.key === 'Enter' || e.key === 'F2') && isGridEditable()) {
    if (selectedDisplayIdx !== null && selectedColIdx !== null) {
      e.preventDefault();
      startEditing(selectedDisplayIdx, selectedColIdx);
    }
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedDisplayIdx !== null) {
    const row = getActiveRow(selectedDisplayIdx);
    if (!row) return;
    if (selectedColIdx !== null) {
      copyText(serializeForClipboard(row.cells[selectedColIdx]), cols[selectedColIdx]?.name ?? 'cell');
    } else {
      copyText(row.cells.map(serializeForClipboard).join('\t'), `row ${row.sourceIndex + 1}`);
    }
    e.preventDefault();
    return;
  }

  if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    let r = selectedDisplayIdx ?? 0;
    let c = selectedColIdx ?? 0;
    if (e.key === 'ArrowDown') r = Math.min(total - 1, r + 1);
    if (e.key === 'ArrowUp') r = Math.max(0, r - 1);
    if (e.key === 'ArrowRight') c = Math.min(cols.length - 1, c + 1);
    if (e.key === 'ArrowLeft') c = Math.max(0, c - 1);
    selectedDisplayIdx = r;
    selectedColIdx = c;

    // Auto-scroll active cell into view
    const metrics = getScrollMetrics(total);
    const rowTop = metrics.rowToPx(r);
    const headerH = showColumnFilters && viewMode === 'sheet' ? 64 : 36;
    if (rowTop < gridWrap.scrollTop) {
      gridWrap.scrollTop = rowTop;
    } else if (rowTop + defaultRowHeight > gridWrap.scrollTop + gridWrap.clientHeight - headerH) {
      gridWrap.scrollTop = rowTop + defaultRowHeight - gridWrap.clientHeight + headerH;
    }

    updateHeaderAndToolbar();
    updateFormulaBar();
    renderGrid();
    renderStatus();
    return;
  }

  if (
    isGridEditable() &&
    selectedDisplayIdx !== null &&
    selectedColIdx !== null &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    e.key.length === 1
  ) {
    e.preventDefault();
    startEditing(selectedDisplayIdx, selectedColIdx, e.key);
  }
});

// ---------- Messages from Extension Host ----------
window.addEventListener('message', (event: MessageEvent<ExtensionMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init': {
      stickyFirstColumn = msg.stickyFirstColumn;
      updateHeaderAndToolbar();
      reloadFromStart(true);
      break;
    }
    case 'pageData': {
      const version = pendingChunkMeta.get(msg.requestId);
      pendingChunkMeta.delete(msg.requestId);
      inflightChunks.delete(msg.data.offset);
      if (version !== undefined && version !== queryVersion) {
        return;
      }

      metaData = msg.data;
      msg.data.rows.forEach((row, i) => {
        rowCache.set(msg.data.offset + i, row);
      });

      loadingState.hidden = true;
      errorState.hidden = true;
      if (viewMode !== 'describe') {
        gridWrap.hidden = false;
      }

      if (msg.data.truncated) {
        noticeBar.hidden = false;
        noticeBar.textContent = `Read-only preview: loaded ${formatNumber(msg.data.loadedRows)} of ${formatNumber(msg.data.totalRows)} rows. Set "parquetCsvViewer.maxParquetPreviewRows" to 0 to load all rows.`;
      } else {
        noticeBar.hidden = true;
      }

      if (pendingScrollToEnd && viewMode === 'sheet') {
        pendingScrollToEnd = false;
        const lastIdx = Math.max(0, msg.data.totalFiltered - 1);
        gridWrap.scrollTop = getScrollMetrics(msg.data.totalFiltered).rowToPx(lastIdx);
        selectedDisplayIdx = lastIdx;
        selectedColIdx = 0;
      }

      renderSqlChips(msg.data);
      updateHeaderAndToolbar();
      updateFormulaBar();
      renderGrid();
      renderStatus();
      renderSchemaDrawer();
      break;
    }
    case 'columnValues': {
      if (msg.requestId < latestValuesRequestId || msg.data.column !== activeFilterCol) return;
      fpOptions = msg.data.values;
      fpTotalUnique = msg.data.totalUnique;
      fpTruncated = msg.data.truncated;
      renderFilterValueList();
      break;
    }
    case 'columnProfile': {
      profileCache.set(msg.data.column, msg.data);
      if (schemaOpen) renderSchemaDrawer();
      break;
    }
    case 'describeTable': {
      if (msg.requestId < latestDescribeRequestId) return;
      describeData = msg.data;
      renderDescribeView(msg.data);
      renderStatus();
      break;
    }
    case 'sqlResult': {
      if (msg.requestId < latestSqlRequestId) return;
      sqlError.hidden = true;
      activeSqlResult = msg.data;
      sqlMeta.textContent = `${formatNumber(msg.data.rowCount)} row${msg.data.rowCount === 1 ? '' : 's'} · ${msg.data.elapsedMs} ms`;
      gridWrap.scrollTop = 0;
      selectedDisplayIdx = null;
      selectedColIdx = null;
      updateHeaderAndToolbar();
      updateFormulaBar();
      renderGrid();
      renderStatus();
      renderSchemaDrawer();
      break;
    }
    case 'sqlError': {
      if (msg.requestId < latestSqlRequestId) return;
      sqlMeta.textContent = '';
      sqlError.hidden = false;
      sqlError.textContent = msg.message;
      break;
    }
    case 'documentChanged': {
      if (msg.toast) showToast(msg.toast);
      reloadFromStart(false);
      break;
    }
    case 'rowAdded': {
      if (!hasActiveFilters() && !sort) {
        pendingScrollToEnd = true;
      }
      showToast('Added new row (Ctrl+Z to undo)');
      reloadFromStart(false);
      break;
    }
    case 'saved': {
      showToast('Saved changes');
      reloadFromStart(false);
      break;
    }
    case 'editError': {
      showToast(msg.message);
      updateFormulaBar();
      renderGrid();
      renderStatus();
      break;
    }
    case 'error': {
      loadingState.hidden = true;
      gridWrap.hidden = true;
      describeView.hidden = true;
      errorState.hidden = false;
      errorState.textContent = `Failed to load file: ${msg.message}`;
      statusLeft.textContent = 'Error';
      break;
    }
  }
});

updateHeaderAndToolbar();
updateFormulaBar();
vscode.postMessage({ type: 'ready' });
