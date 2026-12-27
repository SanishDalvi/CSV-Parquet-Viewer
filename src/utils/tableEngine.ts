import type {
  CellValue,
  ColumnFilters,
  ColumnProfile,
  ColumnSchema,
  ColumnValueFilters,
  ColumnValueOption,
  ColumnValuesResponse,
  DescribeColumnSummary,
  DescribeTableResponse,
  DisplayRow,
  HistogramBin,
  LogicalColumnType,
  PageRequest,
  PageResponse,
  PageResult,
  SerializedCell,
  SortConfig,
  TableDocument,
  TableRow,
} from '../readers/types';

export const NULL_FILTER_TOKEN = '\0__NULL__\0';

export function getCellFilterToken(value: CellValue, type?: LogicalColumnType): string {
  if (isNullish(value)) {
    return NULL_FILTER_TOKEN;
  }
  return formatCellValue(value, type);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIdx]}`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat('en-US').format(n);
}

export function isNullish(value: CellValue): boolean {
  return value === null || value === undefined || value === '';
}

export function formatCellValue(value: CellValue, type?: LogicalColumnType): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return 'Invalid Date';
    return value.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
  }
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
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function serializeCellForTransport(value: CellValue): SerializedCell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return 'Invalid Date';
    return value.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function serializeValueForCsv(value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function matchesColumnFilter(value: CellValue, rawFilter: string): boolean {
  const filter = rawFilter.trim();
  if (!filter) return true;
  const lowerFilter = filter.toLowerCase();

  if (lowerFilter === 'null' || lowerFilter === 'is:null') {
    return isNullish(value);
  }
  if (lowerFilter === 'notnull' || lowerFilter === '!null' || lowerFilter === 'is:notnull') {
    return !isNullish(value);
  }

  // Numeric comparison operators: >=, <=, !=, >, <, =
  const opMatch = filter.match(/^(>=|<=|!=|>|<|=)\s*(-?\d+(?:\.\d+)?)$/);
  if (opMatch) {
    const [, op, numStr] = opMatch;
    if (isNullish(value)) return false;
    const target = Number(numStr);
    const numeric = typeof value === 'bigint' ? Number(value) : Number(value);
    if (!Number.isFinite(numeric)) return false;
    switch (op) {
      case '>':
        return numeric > target;
      case '>=':
        return numeric >= target;
      case '<':
        return numeric < target;
      case '<=':
        return numeric <= target;
      case '=':
        return numeric === target;
      case '!=':
        return numeric !== target;
    }
  }

  if (isNullish(value)) return false;
  const text = formatCellValue(value).toLowerCase();
  return text.includes(lowerFilter);
}

export function filterRows(
  rows: TableRow[],
  columns: ColumnSchema[],
  globalQuery: string,
  columnFilters: ColumnFilters,
  columnValueFilters?: ColumnValueFilters,
): DisplayRow[] {
  const query = globalQuery.trim().toLowerCase();
  const activeColFilters = Object.entries(columnFilters).filter(([, v]) => v.trim().length > 0);
  const activeValueFilters = Object.entries(columnValueFilters ?? {}).map(
    ([colName, tokens]) =>
      [colName, new Set(tokens), columns.find((c) => c.name === colName)?.type] as const,
  );
  const colNames = columns.map((c) => c.name);

  const result: DisplayRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];

    if (query) {
      let matched = false;
      for (let c = 0; c < colNames.length; c++) {
        const val = row[colNames[c]];
        if (val !== null && val !== undefined) {
          if (formatCellValue(val).toLowerCase().includes(query)) {
            matched = true;
            break;
          }
        }
      }
      if (!matched) continue;
    }

    let colOk = true;
    for (let f = 0; f < activeColFilters.length; f++) {
      const [colName, expr] = activeColFilters[f];
      if (!matchesColumnFilter(row[colName], expr)) {
        colOk = false;
        break;
      }
    }
    if (!colOk) continue;

    for (let vf = 0; vf < activeValueFilters.length; vf++) {
      const [colName, allowedSet, colType] = activeValueFilters[vf];
      if (!allowedSet.has(getCellFilterToken(row[colName], colType))) {
        colOk = false;
        break;
      }
    }
    if (!colOk) continue;

    result.push({ sourceIndex: i, data: row });
  }
  return result;
}

export function collectColumnValues(
  rows: TableRow[],
  columns: ColumnSchema[],
  colName: string,
  search = '',
  limit = 200,
): ColumnValuesResponse {
  const col = columns.find((c) => c.name === colName);
  const counts = new Map<string, { label: string; count: number; isNull: boolean }>();

  for (let i = 0; i < rows.length; i++) {
    const val = rows[i][colName];
    const isNull = isNullish(val);
    const token = isNull ? NULL_FILTER_TOKEN : formatCellValue(val, col?.type);
    const existing = counts.get(token);
    if (existing) {
      existing.count++;
    } else {
      counts.set(token, {
        label: isNull ? '(Blanks)' : token,
        count: 1,
        isNull,
      });
    }
  }

  const query = search.trim().toLowerCase();
  const entries: ColumnValueOption[] = [];
  for (const [token, info] of counts.entries()) {
    if (query && !info.label.toLowerCase().includes(query)) {
      continue;
    }
    entries.push({
      token,
      label: info.label,
      count: info.count,
      isNull: info.isNull,
    });
  }

  entries.sort((a, b) => {
    if (a.isNull && !b.isNull) return 1;
    if (!a.isNull && b.isNull) return -1;
    return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' });
  });

  const safeLimit = Math.max(1, limit);
  const truncated = entries.length > safeLimit;
  return {
    column: colName,
    values: truncated ? entries.slice(0, safeLimit) : entries,
    totalUnique: counts.size,
    truncated,
  };
}

function compareValues(a: CellValue, b: CellValue, type?: LogicalColumnType): number {
  const aNull = isNullish(a);
  const bNull = isNullish(b);
  if (aNull && bNull) return 0;
  if (aNull) return 1; // Always push nulls to the end
  if (bNull) return -1;

  if (type === 'INT64' || type === 'INT32' || type === 'FLOAT64') {
    const na = typeof a === 'bigint' ? Number(a) : Number(a);
    const nb = typeof b === 'bigint' ? Number(b) : Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) {
      return na - nb;
    }
  }

  if (type === 'TIMESTAMP' || a instanceof Date || b instanceof Date) {
    const ta = a instanceof Date ? a.getTime() : Date.parse(String(a));
    const tb = b instanceof Date ? b.getTime() : Date.parse(String(b));
    if (Number.isFinite(ta) && Number.isFinite(tb)) {
      return ta - tb;
    }
  }

  if (type === 'BOOLEAN' || (typeof a === 'boolean' && typeof b === 'boolean')) {
    const ba = a === true || String(a).toLowerCase() === 'true' ? 1 : 0;
    const bb = b === true || String(b).toLowerCase() === 'true' ? 1 : 0;
    return ba - bb;
  }

  return formatCellValue(a, type).localeCompare(formatCellValue(b, type), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function sortDisplayRows(
  rows: DisplayRow[],
  sort: SortConfig | null,
  columns: ColumnSchema[],
): DisplayRow[] {
  if (!sort) return rows;
  const col = columns.find((c) => c.name === sort.column);
  const dir = sort.direction === 'asc' ? 1 : -1;

  return [...rows].sort((ra, rb) => {
    const va = ra.data[sort.column];
    const vb = rb.data[sort.column];
    const aNull = isNullish(va);
    const bNull = isNullish(vb);
    // Keep nulls at bottom regardless of sort direction
    if (aNull && bNull) return ra.sourceIndex - rb.sourceIndex;
    if (aNull) return 1;
    if (bNull) return -1;
    const cmp = compareValues(va, vb, col?.type);
    if (cmp !== 0) return cmp * dir;
    return ra.sourceIndex - rb.sourceIndex;
  });
}

export function paginateRows(
  rows: DisplayRow[],
  page: number,
  pageSize: number,
): PageResult {
  const safePageSize = Math.max(1, pageSize);
  const totalFiltered = rows.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / safePageSize));
  const clampedPage = Math.min(Math.max(1, page), totalPages);
  const startIndex = (clampedPage - 1) * safePageSize;
  const endIndex = Math.min(startIndex + safePageSize, totalFiltered);
  return {
    items: rows.slice(startIndex, endIndex),
    totalFiltered,
    totalPages,
    page: clampedPage,
    pageSize: safePageSize,
    startIndex,
    endIndex,
  };
}

export function queryDocumentPage(doc: TableDocument, req: PageRequest): PageResponse {
  const filtered = filterRows(
    doc.rows,
    doc.columns,
    req.search ?? '',
    req.columnFilters ?? {},
    req.columnValueFilters,
  );
  const sorted = sortDisplayRows(filtered, req.sort ?? null, doc.columns);
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(req.limit) || 100));
  const maxOffset = Math.max(0, Math.floor((Math.max(1, sorted.length) - 1) / safeLimit) * safeLimit);
  const safeOffset = Math.max(0, Math.min(Math.floor(req.offset) || 0, maxOffset));
  const slice = sorted.slice(safeOffset, safeOffset + safeLimit);

  return {
    name: doc.name,
    format: doc.format,
    fileSize: doc.fileSize,
    totalRows: doc.totalRows,
    loadedRows: doc.rows.length,
    truncated: doc.rows.length < doc.totalRows,
    editable: !doc.readonly && doc.rows.length === doc.totalRows,
    dirty: false,
    dirtyCount: 0,
    totalFiltered: sorted.length,
    offset: safeOffset,
    limit: safeLimit,
    columns: doc.columns,
    rows: slice.map((item) => ({
      sourceIndex: item.sourceIndex,
      cells: doc.columns.map((col) => serializeCellForTransport(item.data[col.name])),
    })),
    parquetMeta: doc.parquetMeta,
  };
}

export function isNumericType(type: LogicalColumnType): boolean {
  return type === 'INT64' || type === 'INT32' || type === 'FLOAT64';
}

export function computeColumnStats(
  rows: TableRow[],
  colName: string,
  type: LogicalColumnType,
): { nullCount: number; distinctCount: number; min?: string; max?: string } {
  let nullCount = 0;
  const distinct = new Set<string>();
  let minVal: CellValue = null;
  let maxVal: CellValue = null;

  for (let i = 0; i < rows.length; i++) {
    const val = rows[i][colName];
    if (isNullish(val)) {
      nullCount++;
      continue;
    }
    const str = formatCellValue(val, type);
    if (distinct.size < 10000) {
      distinct.add(str);
    }
    if (minVal === null || compareValues(val, minVal, type) < 0) {
      minVal = val;
    }
    if (maxVal === null || compareValues(val, maxVal, type) > 0) {
      maxVal = val;
    }
  }

  return {
    nullCount,
    distinctCount: distinct.size,
    min: minVal !== null ? formatCellValue(minVal, type) : undefined,
    max: maxVal !== null ? formatCellValue(maxVal, type) : undefined,
  };
}

function formatCompactNum(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return Number.isInteger(n) ? String(n) : Number(n.toFixed(2)).toString();
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function computeColumnProfile(
  rows: TableRow[],
  columns: ColumnSchema[],
  colName: string,
): ColumnProfile {
  const col = columns.find((c) => c.name === colName);
  if (!col) {
    throw new Error(`Unknown column "${colName}".`);
  }

  const totalRows = rows.length;
  let nullCount = 0;
  const valueCounts = new Map<string, { label: string; count: number; isNull: boolean }>();
  const nums: number[] = [];
  let minVal: CellValue = null;
  let maxVal: CellValue = null;

  for (let i = 0; i < totalRows; i++) {
    const val = rows[i][colName];
    if (isNullish(val)) {
      nullCount++;
      const entry = valueCounts.get(NULL_FILTER_TOKEN);
      if (entry) entry.count++;
      else valueCounts.set(NULL_FILTER_TOKEN, { label: '(Blanks)', count: 1, isNull: true });
      continue;
    }

    const label = formatCellValue(val, col.type);
    const entry = valueCounts.get(label);
    if (entry) entry.count++;
    else valueCounts.set(label, { label, count: 1, isNull: false });

    if (minVal === null || compareValues(val, minVal, col.type) < 0) minVal = val;
    if (maxVal === null || compareValues(val, maxVal, col.type) > 0) maxVal = val;

    if (isNumericType(col.type)) {
      const n = typeof val === 'bigint' ? Number(val) : Number(val);
      if (Number.isFinite(n)) nums.push(n);
    }
  }

  const nonNullCount = totalRows - nullCount;
  const nullPct = totalRows > 0 ? Math.round((nullCount / totalRows) * 1000) / 10 : 0;
  const distinctCount = Array.from(valueCounts.values()).filter((v) => !v.isNull).length;

  const topValues = Array.from(valueCounts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((v) => ({
      ...v,
      pct: totalRows > 0 ? Math.round((v.count / totalRows) * 1000) / 10 : 0,
    }));

  let numeric: ColumnProfile['numeric'];
  let histogram: HistogramBin[] | undefined;

  if (nums.length > 0) {
    nums.sort((a, b) => a - b);
    const sum = nums.reduce((acc, v) => acc + v, 0);
    const mean = sum / nums.length;
    const variance = nums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / nums.length;
    numeric = {
      sum: Number(sum.toFixed(4)),
      mean: Number(mean.toFixed(4)),
      median: Number(percentile(nums, 0.5).toFixed(4)),
      p95: Number(percentile(nums, 0.95).toFixed(4)),
      stdDev: Number(Math.sqrt(variance).toFixed(4)),
    };

    const minNum = nums[0];
    const maxNum = nums[nums.length - 1];
    if (maxNum > minNum) {
      const binCount = Math.min(10, Math.max(4, Math.ceil(Math.sqrt(nums.length))));
      const step = (maxNum - minNum) / binCount;
      const counts = new Array<number>(binCount).fill(0);
      for (const n of nums) {
        const b = Math.min(binCount - 1, Math.floor((n - minNum) / step));
        counts[b]++;
      }
      histogram = counts.map((count, i) => ({
        label: `${formatCompactNum(minNum + i * step)}–${formatCompactNum(minNum + (i + 1) * step)}`,
        count,
        pct: Math.round((count / nums.length) * 1000) / 10,
      }));
    } else {
      histogram = [{ label: formatCompactNum(minNum), count: nums.length, pct: 100 }];
    }
  }

  return {
    column: col.name,
    type: col.type,
    totalRows,
    nonNullCount,
    nullCount,
    nullPct,
    distinctCount,
    min: minVal !== null ? formatCellValue(minVal, col.type) : undefined,
    max: maxVal !== null ? formatCellValue(maxVal, col.type) : undefined,
    numeric,
    histogram,
    topValues,
  };
}

function fmtStat(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1_000_000_000) return n.toExponential(3);
  if (Number.isInteger(n)) return new Intl.NumberFormat('en-US').format(n);
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(n);
}

/**
 * Generates a full pandas-style `df.describe(include='all')` summary table
 * across every column in the dataset.
 */
export function computeDescribeTable(
  rows: TableRow[],
  columns: ColumnSchema[],
): DescribeTableResponse {
  const startedAt = performance.now();
  const totalRows = rows.length;
  let numericColumns = 0;
  let categoricalColumns = 0;
  let totalNulls = 0;

  const summaries: DescribeColumnSummary[] = columns.map((col) => {
    const isNum = isNumericType(col.type);
    if (isNum) numericColumns++;
    else categoricalColumns++;

    let nulls = 0;
    const freqMap = new Map<string, number>();
    const nums: number[] = [];
    let minVal: CellValue = null;
    let maxVal: CellValue = null;

    for (let i = 0; i < totalRows; i++) {
      const val = rows[i][col.name];
      if (isNullish(val)) {
        nulls++;
        continue;
      }
      const str = formatCellValue(val, col.type);
      freqMap.set(str, (freqMap.get(str) ?? 0) + 1);

      if (minVal === null || compareValues(val, minVal, col.type) < 0) minVal = val;
      if (maxVal === null || compareValues(val, maxVal, col.type) > 0) maxVal = val;

      if (isNum) {
        const n = typeof val === 'bigint' ? Number(val) : Number(val);
        if (Number.isFinite(n)) nums.push(n);
      }
    }

    totalNulls += nulls;
    const count = totalRows - nulls;
    const nullPct = totalRows > 0 ? Math.round((nulls / totalRows) * 1000) / 10 : 0;

    let top: string | undefined;
    let freq: number | undefined;
    for (const [label, cnt] of freqMap.entries()) {
      if (freq === undefined || cnt > freq) {
        top = label;
        freq = cnt;
      }
    }

    const base: DescribeColumnSummary = {
      name: col.name,
      type: col.type,
      isNumeric: isNum,
      count,
      nulls,
      nullPct,
      unique: freqMap.size,
      min: minVal !== null ? formatCellValue(minVal, col.type) : undefined,
      max: maxVal !== null ? formatCellValue(maxVal, col.type) : undefined,
      top,
      freq,
    };

    if (isNum && nums.length > 0) {
      nums.sort((a, b) => a - b);
      const sum = nums.reduce((acc, v) => acc + v, 0);
      const mean = sum / nums.length;
      const variance = nums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / nums.length;
      base.mean = fmtStat(mean);
      base.std = fmtStat(Math.sqrt(variance));
      base.min = fmtStat(nums[0]);
      base.p25 = fmtStat(percentile(nums, 0.25));
      base.p50 = fmtStat(percentile(nums, 0.5));
      base.p75 = fmtStat(percentile(nums, 0.75));
      base.p95 = fmtStat(percentile(nums, 0.95));
      base.max = fmtStat(nums[nums.length - 1]);
      base.sum = fmtStat(sum);
    }

    return base;
  });

  const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;
  return {
    totalRows,
    totalColumns: columns.length,
    numericColumns,
    categoricalColumns,
    totalNulls,
    metrics: [
      'count',
      'nulls',
      'unique',
      'mean',
      'std',
      'min',
      '25%',
      '50%',
      '75%',
      'p95',
      'max',
      'sum',
      'top',
      'freq',
    ],
    columns: summaries,
    elapsedMs,
  };
}

export function updateColumnStats(doc: TableDocument, colName: string): void {
  const col = doc.columns.find((c) => c.name === colName);
  if (!col) return;
  const stats = computeColumnStats(doc.rows, col.name, col.type);
  col.nullCount = stats.nullCount;
  col.distinctCount = stats.distinctCount;
  col.min = stats.min;
  col.max = stats.max;
  if (doc.format !== 'parquet') {
    col.nullable = stats.nullCount > 0;
  }
}

export function updateAllColumnStats(doc: TableDocument): void {
  for (const col of doc.columns) {
    updateColumnStats(doc, col.name);
  }
}

export function createEmptyRow(columns: ColumnSchema[]): TableRow {
  const row: TableRow = {};
  for (const col of columns) {
    row[col.name] = null;
  }
  return row;
}

export function parseEditInput(
  raw: string,
  type: LogicalColumnType,
  strict = false,
): CellValue {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'null') {
    return null;
  }

  switch (type) {
    case 'INT64': {
      if (/^-?\d+$/.test(trimmed)) {
        return strict ? BigInt(trimmed) : Number.isSafeInteger(Number(trimmed)) ? Number(trimmed) : trimmed;
      }
      if (strict) {
        throw new Error(`Invalid INT64 value "${raw}". Enter an integer or leave blank for null.`);
      }
      return raw;
    }
    case 'INT32': {
      if (/^-?\d+$/.test(trimmed)) {
        const n = Number(trimmed);
        if (strict && (n < -2147483648 || n > 2147483647)) {
          throw new Error(`INT32 value "${raw}" is out of range (-2147483648 to 2147483647).`);
        }
        return n;
      }
      if (strict) {
        throw new Error(`Invalid INT32 value "${raw}". Enter an integer or leave blank for null.`);
      }
      return raw;
    }
    case 'FLOAT64': {
      const n = Number(trimmed);
      if (Number.isFinite(n)) {
        return n;
      }
      if (strict) {
        throw new Error(`Invalid number "${raw}". Enter a numeric value or leave blank for null.`);
      }
      return raw;
    }
    case 'BOOLEAN': {
      const lower = trimmed.toLowerCase();
      if (lower === 'true' || lower === '1' || lower === 'yes') return true;
      if (lower === 'false' || lower === '0' || lower === 'no') return false;
      if (strict) {
        throw new Error(`Invalid boolean "${raw}". Enter true/false or leave blank for null.`);
      }
      return raw;
    }
    case 'TIMESTAMP': {
      if (strict) {
        const ms = Date.parse(trimmed);
        if (Number.isNaN(ms)) {
          throw new Error(`Invalid timestamp "${raw}". Use ISO format like 2026-01-02 03:04:05Z.`);
        }
        return new Date(ms);
      }
      return raw;
    }
    default:
      return raw;
  }
}

export function valuesEqual(a: CellValue, b: CellValue): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return false;
}

