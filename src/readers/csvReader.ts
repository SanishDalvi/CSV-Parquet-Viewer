import * as fs from 'fs';
import * as path from 'path';
import Papa from 'papaparse';
import { executeSql } from '../utils/sqlEngine';
import {
  collectColumnValues,
  computeColumnProfile,
  computeColumnStats,
  computeDescribeTable,
  serializeCellForTransport,
  serializeValueForCsv,
} from '../utils/tableEngine';
import { BaseTableReader } from './baseReader';
import type {
  CellValue,
  ColumnProfile,
  ColumnSchema,
  ColumnValuesResponse,
  DescribeTableResponse,
  FileFormat,
  LogicalColumnType,
  PageRequest,
  PageResponse,
  SerializedCell,
  TableDocument,
  TableRow,
} from './types';

const INDEX_STRIDE = 500;
const MAX_CACHED_CHUNKS = 12;

function inferColumnType(rows: TableRow[], colName: string): LogicalColumnType {
  let nonNull = 0;
  let ints = 0;
  let floats = 0;
  let bools = 0;
  let dates = 0;

  const sampleLimit = Math.min(rows.length, 300);
  for (let i = 0; i < sampleLimit; i++) {
    const raw = rows[i][colName];
    if (raw === null || raw === undefined || raw === '') continue;
    nonNull++;
    const str = String(raw).trim();
    const lower = str.toLowerCase();
    if (lower === 'true' || lower === 'false') {
      bools++;
      continue;
    }
    if (/^-?\d+$/.test(str)) {
      ints++;
      continue;
    }
    if (/^-?\d+\.\d+$/.test(str) || /^-?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(str)) {
      floats++;
      continue;
    }
    if (/^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?$/.test(str)) {
      if (!Number.isNaN(Date.parse(str))) {
        dates++;
        continue;
      }
    }
  }

  if (nonNull === 0) return 'UTF8';
  if (bools === nonNull) return 'BOOLEAN';
  if (ints === nonNull) return 'INT64';
  if (ints + floats === nonNull) return 'FLOAT64';
  if (dates === nonNull) return 'TIMESTAMP';
  return 'UTF8';
}

function coerceValue(raw: string | undefined | null, type: LogicalColumnType): CellValue {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'null') return null;

  if (type === 'INT64' || type === 'INT32' || type === 'FLOAT64') {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : trimmed;
  }
  if (type === 'BOOLEAN') {
    const lower = trimmed.toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return String(raw);
}

export function parseCsvToDocument(
  csvText: string,
  meta: { id: string; name: string; path: string; fileSize?: number; format?: FileFormat },
): TableDocument {
  const format: FileFormat =
    meta.format ?? (meta.name.toLowerCase().endsWith('.tsv') ? 'tsv' : 'csv');

  const parsed = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    delimiter: format === 'tsv' ? '\t' : '',
    skipEmptyLines: 'greedy',
    dynamicTyping: false,
  });

  if (parsed.errors.length > 0 && (!parsed.data || parsed.data.length === 0)) {
    throw new Error(`Failed to parse ${format.toUpperCase()}: ${parsed.errors[0].message}`);
  }

  const headers = (parsed.meta.fields ?? []).filter((h) => h.length > 0);
  if (headers.length === 0) {
    throw new Error(`${format.toUpperCase()} file contains no header columns.`);
  }

  const rawRows: TableRow[] = parsed.data.map((row) => {
    const normalized: TableRow = {};
    for (const h of headers) {
      normalized[h] = row[h] ?? null;
    }
    return normalized;
  });

  const inferredTypes = new Map<string, LogicalColumnType>();
  for (const h of headers) {
    inferredTypes.set(h, inferColumnType(rawRows, h));
  }

  const typedRows: TableRow[] = rawRows.map((row) => {
    const out: TableRow = {};
    for (const h of headers) {
      const t = inferredTypes.get(h) ?? 'UTF8';
      out[h] = coerceValue(row[h] as string | null, t);
    }
    return out;
  });

  const columns: ColumnSchema[] = headers.map((name) => {
    const type = inferredTypes.get(name) ?? 'UTF8';
    const stats = computeColumnStats(typedRows, name, type);
    return {
      name,
      type,
      physicalType: 'TEXT',
      nullable: stats.nullCount > 0,
      nullCount: stats.nullCount,
      distinctCount: stats.distinctCount,
      min: stats.min,
      max: stats.max,
    };
  });

  const byteSize = meta.fileSize ?? Buffer.byteLength(csvText, 'utf8');

  return {
    id: meta.id,
    name: meta.name,
    path: meta.path,
    format,
    fileSize: byteSize,
    totalRows: typedRows.length,
    columns,
    rows: typedRows,
    readonly: false,
  };
}

export function exportRowsToCsv(
  rows: TableRow[],
  columns: ColumnSchema[],
  delimiter: ',' | '\t' = ',',
): string {
  const headerNames = columns.map((c) => c.name);
  const data = rows.map((row) => headerNames.map((name) => serializeValueForCsv(row[name])));
  return Papa.unparse(
    {
      fields: headerNames,
      data,
    },
    {
      delimiter,
      newline: '\n',
    },
  );
}

interface CsvByteIndex {
  fileSize: number;
  format: FileFormat;
  delimiter: ',' | '\t';
  headerBytesEnd: number;
  headers: string[];
  columns: ColumnSchema[];
  rowOffsets: number[]; // byte offset of row 0, INDEX_STRIDE, 2*INDEX_STRIDE, ...
  totalRows: number;
}

/**
 * Scans raw bytes in 1MB chunks to build a tiny sparse line-offset index
 * (every 500 rows) WITHOUT parsing row objects or loading the file into RAM.
 * Handles quoted multiline cells accurately.
 */
async function buildCsvByteIndex(filePath: string): Promise<CsvByteIndex> {
  const stat = await fs.promises.stat(filePath);
  const name = path.basename(filePath);
  const format: FileFormat = name.toLowerCase().endsWith('.tsv') ? 'tsv' : 'csv';
  const delimiter: ',' | '\t' = format === 'tsv' ? '\t' : ',';

  let bytePos = 0;
  let inQuotes = false;
  let sawHeader = false;
  let headerBytesEnd = 0;
  let headerBufs: Buffer[] = [];
  let rowOffsets: number[] = [];
  let dataRowCount = 0;
  let lineHasNonWhitespace = false;
  let pendingRowStart = 0;

  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (rawChunk) => {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      let chunkHeaderEnd = -1;

      for (let i = 0; i < chunk.length; i++) {
        const byte = chunk[i];
        if (byte === 0x22 /* " */) {
          inQuotes = !inQuotes;
          lineHasNonWhitespace = true;
        } else if (!inQuotes && byte === 0x0a /* \n */) {
          const nextPos = bytePos + i + 1;
          if (!sawHeader) {
            sawHeader = true;
            headerBytesEnd = nextPos;
            chunkHeaderEnd = i + 1;
            pendingRowStart = nextPos;
            lineHasNonWhitespace = false;
          } else {
            if (lineHasNonWhitespace) {
              if (dataRowCount % INDEX_STRIDE === 0) {
                rowOffsets.push(pendingRowStart);
              }
              dataRowCount++;
            }
            pendingRowStart = nextPos;
            lineHasNonWhitespace = false;
          }
        } else if (byte !== 0x0d && byte !== 0x20 && byte !== 0x09) {
          lineHasNonWhitespace = true;
        }
      }

      if (!sawHeader) {
        headerBufs.push(chunk);
      } else if (chunkHeaderEnd > 0) {
        headerBufs.push(chunk.subarray(0, chunkHeaderEnd));
      }

      bytePos += chunk.length;
    });

    stream.on('error', reject);
    stream.on('end', () => {
      if (sawHeader && lineHasNonWhitespace) {
        if (dataRowCount % INDEX_STRIDE === 0) {
          rowOffsets.push(pendingRowStart);
        }
        dataRowCount++;
      } else if (!sawHeader) {
        headerBytesEnd = bytePos;
      }
      resolve();
    });
  });

  let headerText = Buffer.concat(headerBufs).toString('utf8');
  if (headerText.charCodeAt(0) === 0xfeff) {
    headerText = headerText.slice(1);
  }
  const parsedHeader = Papa.parse<string[]>(headerText, {
    header: false,
    delimiter,
    skipEmptyLines: 'greedy',
  });
  const headers = (parsedHeader.data[0] ?? []).map((h) => String(h ?? '')).filter((h) => h.length > 0);
  if (headers.length === 0) {
    throw new Error(`${format.toUpperCase()} file contains no header columns.`);
  }

  // Infer column types from only the first 200 rows (instant!)
  const sampleRows =
    dataRowCount > 0
      ? await readCsvRange(filePath, rowOffsets[0] ?? headerBytesEnd, headers, delimiter, 200)
      : [];

  const columns: ColumnSchema[] = headers.map((colName) => {
    const type = inferColumnType(sampleRows, colName);
    const stats = computeColumnStats(sampleRows, colName, type);
    return {
      name: colName,
      type,
      physicalType: 'TEXT',
      nullable: stats.nullCount > 0,
      nullCount: stats.nullCount,
      distinctCount: stats.distinctCount,
      min: stats.min,
      max: stats.max,
    };
  });

  return {
    fileSize: stat.size,
    format,
    delimiter,
    headerBytesEnd,
    headers,
    columns,
    rowOffsets,
    totalRows: dataRowCount,
  };
}

/**
 * Reads up to `rowCount` logical CSV rows starting at byte offset `startOffset`.
 */
function readCsvRange(
  filePath: string,
  startOffset: number,
  headers: string[],
  delimiter: ',' | '\t',
  rowCount: number,
  columnTypes?: LogicalColumnType[],
): Promise<TableRow[]> {
  if (rowCount <= 0) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let inQuotes = false;
    let linesCollected = 0;
    let lineHasNonWhitespace = false;
    let done = false;

    const stream = fs.createReadStream(filePath, {
      start: startOffset,
      highWaterMark: 256 * 1024,
    });

    const finalize = () => {
      if (done) return;
      done = true;
      stream.destroy();
      const text = Buffer.concat(chunks).toString('utf8');
      const parsed = Papa.parse<string[]>(text, {
        header: false,
        delimiter,
        skipEmptyLines: 'greedy',
      });
      const rows: TableRow[] = [];
      const limit = Math.min(rowCount, parsed.data.length);
      for (let i = 0; i < limit; i++) {
        const arr = parsed.data[i];
        const row: TableRow = {};
        for (let c = 0; c < headers.length; c++) {
          const rawVal = arr[c] ?? null;
          row[headers[c]] = columnTypes ? coerceValue(rawVal, columnTypes[c]) : rawVal;
        }
        rows.push(row);
      }
      resolve(rows);
    };

    stream.on('data', (rawChunk) => {
      if (done) return;
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      for (let i = 0; i < chunk.length; i++) {
        const byte = chunk[i];
        if (byte === 0x22) {
          inQuotes = !inQuotes;
          lineHasNonWhitespace = true;
        } else if (!inQuotes && byte === 0x0a) {
          if (lineHasNonWhitespace) {
            linesCollected++;
            if (linesCollected >= rowCount) {
              chunks.push(chunk.subarray(0, i + 1));
              finalize();
              return;
            }
          }
          lineHasNonWhitespace = false;
        } else if (byte !== 0x0d && byte !== 0x20 && byte !== 0x09) {
          lineHasNonWhitespace = true;
        }
      }
      chunks.push(chunk);
    });

    stream.on('error', (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
    stream.on('end', finalize);
  });
}

/**
 * True lazy byte-offset indexed CSV/TSV reader:
 * - On open: builds a tiny sparse byte-offset index (16 KB per 1M rows) — ZERO row objects allocated!
 * - On scroll: reads and parses ONLY the requested 500-row slice with a bounded LRU cache.
 * - On edit/sort/filter/SQL/Describe: hydrates full document lazily on demand.
 */
export class CsvTableReader extends BaseTableReader {
  private index?: CsvByteIndex;
  private chunkCache = new Map<string, TableRow[]>();
  private hydrated = false;

  constructor(private readonly filePath: string) {
    super();
  }

  protected isStrictTypes(): boolean {
    return false;
  }

  private async ensureIndex(): Promise<CsvByteIndex> {
    if (!this.index) {
      this.index = await buildCsvByteIndex(this.filePath);
    }
    return this.index;
  }

  protected async loadDocument(): Promise<TableDocument> {
    const idx = await this.ensureIndex();
    const raw = await fs.promises.readFile(this.filePath, 'utf8');
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    const doc = parseCsvToDocument(text, {
      id: this.filePath,
      name: path.basename(this.filePath),
      path: this.filePath,
      fileSize: idx.fileSize,
      format: idx.format,
    });
    this.hydrated = true;
    this.chunkCache.clear();
    return doc;
  }

  override async ensureReady(): Promise<void> {
    await this.ensureIndex();
  }

  override isEditable(): boolean {
    if (!this.hydrated) return true;
    return super.isEditable();
  }

  private async readRowSlice(rowStart: number, rowEnd: number): Promise<TableRow[]> {
    const idx = await this.ensureIndex();
    const safeStart = Math.max(0, rowStart);
    const safeEnd = Math.min(idx.totalRows, rowEnd);
    if (safeStart >= safeEnd) return [];

    const key = `${safeStart}:${safeEnd}`;
    const cached = this.chunkCache.get(key);
    if (cached) {
      this.chunkCache.delete(key);
      this.chunkCache.set(key, cached);
      return cached;
    }

    const bucketIdx = Math.floor(safeStart / INDEX_STRIDE);
    const bucketStartRow = bucketIdx * INDEX_STRIDE;
    const startByte = idx.rowOffsets[bucketIdx] ?? idx.headerBytesEnd;
    const skipRows = safeStart - bucketStartRow;
    const totalToRead = skipRows + (safeEnd - safeStart);
    const colTypes = idx.columns.map((c) => c.type);

    const parsed = await readCsvRange(
      this.filePath,
      startByte,
      idx.headers,
      idx.delimiter,
      totalToRead,
      colTypes,
    );
    const rows = parsed.slice(skipRows);

    this.chunkCache.set(key, rows);
    if (this.chunkCache.size > MAX_CACHED_CHUNKS) {
      const oldestKey = this.chunkCache.keys().next().value;
      if (oldestKey !== undefined) this.chunkCache.delete(oldestKey);
    }
    return rows;
  }

  override async readPage(req: PageRequest): Promise<PageResponse> {
    const idx = await this.ensureIndex();
    const needsFullData =
      this.hydrated ||
      Boolean(req.search?.trim()) ||
      Boolean(req.sort) ||
      Object.values(req.columnFilters ?? {}).some((v) => v.trim().length > 0) ||
      Object.keys(req.columnValueFilters ?? {}).length > 0;

    if (needsFullData) {
      return super.readPage(req);
    }

    const safeLimit = Math.max(1, Math.min(1000, Math.floor(req.limit) || 500));
    const maxOffset = Math.max(
      0,
      Math.floor((Math.max(1, idx.totalRows) - 1) / safeLimit) * safeLimit,
    );
    const safeOffset = Math.max(0, Math.min(Math.floor(req.offset) || 0, maxOffset));
    const slice = await this.readRowSlice(safeOffset, safeOffset + safeLimit);

    return {
      name: path.basename(this.filePath),
      format: idx.format,
      fileSize: idx.fileSize,
      totalRows: idx.totalRows,
      loadedRows: slice.length,
      truncated: false,
      editable: true,
      dirty: false,
      dirtyCount: 0,
      totalFiltered: idx.totalRows,
      offset: safeOffset,
      limit: safeLimit,
      columns: idx.columns,
      rows: slice.map((row, i) => ({
        sourceIndex: safeOffset + i,
        cells: idx.columns.map((col) => serializeCellForTransport(row[col.name])),
      })),
    };
  }

  override async getColumnValues(
    column: string,
    search = '',
    limit = 250,
  ): Promise<ColumnValuesResponse> {
    if (!this.hydrated) {
      const idx = await this.ensureIndex();
      const sampleRows = await this.readRowSlice(0, Math.min(idx.totalRows, 50000));
      return collectColumnValues(sampleRows, idx.columns, column, search, limit);
    }
    return super.getColumnValues(column, search, limit);
  }

  override async getColumnProfile(column: string): Promise<ColumnProfile> {
    if (!this.hydrated) {
      const idx = await this.ensureIndex();
      const sampleRows = await this.readRowSlice(0, Math.min(idx.totalRows, 100000));
      return computeColumnProfile(sampleRows, idx.columns, column);
    }
    return super.getColumnProfile(column);
  }

  override async getDescribeTable(): Promise<DescribeTableResponse> {
    await this.getDocument();
    return computeDescribeTable(this.document!.rows, this.document!.columns);
  }

  override async runSql(sql: string): Promise<{
    columns: ColumnSchema[];
    rows: Array<{ sourceIndex: number; cells: SerializedCell[] }>;
    rowCount: number;
    elapsedMs: number;
    sql: string;
  }> {
    await this.getDocument();
    return executeSql(sql, this.document!.rows, this.document!.columns);
  }

  protected serializeDocument(doc: TableDocument, formatOverride?: FileFormat): Uint8Array {
    const targetFormat = formatOverride ?? doc.format;
    const delimiter: ',' | '\t' = targetFormat === 'tsv' ? '\t' : ',';
    const text = exportRowsToCsv(doc.rows, doc.columns, delimiter);
    return Buffer.from(text, 'utf8');
  }

  override dispose(): void {
    super.dispose();
    this.index = undefined;
    this.chunkCache.clear();
    this.hydrated = false;
  }
}
