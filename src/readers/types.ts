export type FileFormat = 'csv' | 'tsv' | 'parquet';

export type LogicalColumnType =
  | 'INT64'
  | 'INT32'
  | 'FLOAT64'
  | 'BOOLEAN'
  | 'TIMESTAMP'
  | 'UTF8'
  | 'BINARY'
  | 'JSON';

export type SortDirection = 'asc' | 'desc';

export interface SortConfig {
  column: string;
  direction: SortDirection;
}

export type CellValue = string | number | bigint | boolean | Date | null | undefined;

export type SerializedCell = string | number | boolean | null;

export type TableRow = Record<string, CellValue>;

export interface ColumnSchema {
  name: string;
  type: LogicalColumnType;
  physicalType?: string;
  convertedType?: string;
  nullable: boolean;
  nullCount: number;
  distinctCount: number;
  min?: string;
  max?: string;
}

export interface RowGroupColumnInfo {
  name: string;
  codec: string;
  numValues: number;
  nullCount: number | null;
  compressedBytes: number;
  uncompressedBytes: number;
  min?: string;
  max?: string;
}

export interface RowGroupInfo {
  index: number;
  numRows: number;
  totalByteSize: number;
  uncompressedByteSize: number;
  codecs: string[];
  columns: RowGroupColumnInfo[];
}

export interface ParquetFileMeta {
  version: number;
  createdBy: string;
  numRowGroups: number;
  compressionSummary: string[];
  rowGroups: RowGroupInfo[];
}

export interface TableDocument {
  id: string;
  name: string;
  path: string;
  format: FileFormat;
  fileSize: number;
  totalRows: number;
  columns: ColumnSchema[];
  rows: TableRow[];
  readonly: boolean;
  parquetMeta?: ParquetFileMeta;
}

export interface DisplayRow {
  /** Zero-based index inside the loaded document.rows array */
  sourceIndex: number;
  data: TableRow;
}

export type ColumnFilters = Record<string, string>;

export type ColumnValueFilters = Record<string, string[]>;

export interface ColumnValueOption {
  token: string;
  label: string;
  count: number;
  isNull: boolean;
}

export interface ColumnValuesResponse {
  column: string;
  values: ColumnValueOption[];
  totalUnique: number;
  truncated: boolean;
}

export interface HistogramBin {
  label: string;
  count: number;
  pct: number;
}

export interface ColumnProfile {
  column: string;
  type: LogicalColumnType;
  totalRows: number;
  nonNullCount: number;
  nullCount: number;
  nullPct: number;
  distinctCount: number;
  min?: string;
  max?: string;
  numeric?: {
    sum: number;
    mean: number;
    median: number;
    p95: number;
    stdDev: number;
  };
  histogram?: HistogramBin[];
  topValues: Array<{ label: string; count: number; pct: number; isNull: boolean }>;
}

export interface DescribeColumnSummary {
  name: string;
  type: LogicalColumnType;
  isNumeric: boolean;
  count: number;
  nulls: number;
  nullPct: number;
  unique: number;
  mean?: string;
  std?: string;
  min?: string;
  p25?: string;
  p50?: string;
  p75?: string;
  p95?: string;
  max?: string;
  sum?: string;
  top?: string;
  freq?: number;
}

export interface DescribeTableResponse {
  totalRows: number;
  totalColumns: number;
  numericColumns: number;
  categoricalColumns: number;
  totalNulls: number;
  metrics: string[];
  columns: DescribeColumnSummary[];
  elapsedMs: number;
}

export interface PageRequest {
  offset: number;
  limit: number;
  search?: string;
  columnFilters?: ColumnFilters;
  columnValueFilters?: ColumnValueFilters;
  sort?: SortConfig | null;
}

export interface PageResult {
  items: DisplayRow[];
  totalFiltered: number;
  totalPages: number;
  page: number;
  pageSize: number;
  startIndex: number;
  endIndex: number;
}

export interface PageRowPayload {
  sourceIndex: number;
  cells: SerializedCell[];
  dirtyCols?: number[];
}

export interface PageResponse {
  name: string;
  format: FileFormat;
  fileSize: number;
  totalRows: number;
  loadedRows: number;
  truncated: boolean;
  editable: boolean;
  dirty: boolean;
  dirtyCount: number;
  totalFiltered: number;
  offset: number;
  limit: number;
  columns: ColumnSchema[];
  rows: PageRowPayload[];
  parquetMeta?: ParquetFileMeta;
}

export interface EditCellResult {
  previousValue: CellValue;
  newValue: CellValue;
  changed: boolean;
}

export interface TableReader {
  ensureReady(): Promise<void>;
  isEditable(): boolean;
  readPage(req: PageRequest): Promise<PageResponse>;
  getColumnValues(column: string, search?: string, limit?: number): Promise<ColumnValuesResponse>;
  getColumnProfile(column: string): Promise<ColumnProfile>;
  getDescribeTable(): Promise<DescribeTableResponse>;
  runSql(sql: string): Promise<{
    columns: ColumnSchema[];
    rows: Array<{ sourceIndex: number; cells: SerializedCell[] }>;
    rowCount: number;
    elapsedMs: number;
    sql: string;
  }>;
  editCell(sourceIndex: number, column: string, rawValue: string): Promise<EditCellResult>;
  setCellValue(sourceIndex: number, column: string, value: CellValue): void;
  addRow(row?: TableRow): Promise<{ sourceIndex: number; row: TableRow }>;
  insertRow(sourceIndex: number, row: TableRow): void;
  deleteRow(sourceIndex: number): Promise<TableRow>;
  getRow(sourceIndex: number): TableRow | undefined;
  serialize(formatOverride?: FileFormat): Promise<Uint8Array>;
  exportCsv(req: Omit<PageRequest, 'offset' | 'limit'>): Promise<string>;
  getDirtyCount(): number;
  markSaved(newByteLength?: number): void;
  dispose(): void;
}
