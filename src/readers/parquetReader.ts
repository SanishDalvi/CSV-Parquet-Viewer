import * as fs from 'fs';
import * as path from 'path';
import {
  parquetMetadata,
  parquetMetadataAsync,
  parquetReadObjects,
  type AsyncBuffer,
  type Compressors,
  type FileMetaData,
} from 'hyparquet';
import {
  decompressBrotli,
  decompressGzip,
  decompressLz4,
  decompressLz4Raw,
  decompressZstd,
} from 'hyparquet-compressors';
import { parquetWriteBuffer, type BasicType, type ColumnSource } from 'hyparquet-writer';
import { executeSql } from '../utils/sqlEngine';
import {
  collectColumnValues,
  computeColumnProfile,
  computeColumnStats,
  computeDescribeTable,
  formatCellValue,
  serializeCellForTransport,
} from '../utils/tableEngine';
import { BaseTableReader } from './baseReader';
import { exportRowsToCsv } from './csvReader';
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
  ParquetFileMeta,
  RowGroupColumnInfo,
  RowGroupInfo,
  SerializedCell,
  TableDocument,
  TableRow,
} from './types';

/**
 * Pure-JS decompressors for all common Parquet compression codecs.
 * SNAPPY falls back to hyparquet's built-in pure-JS snappyUncompress
 * (avoiding hysnappy WASM bundling issues in VS Code extensions).
 */
export const parquetCompressors: Compressors = {
  GZIP: (input, outputLength) => decompressGzip(input, outputLength),
  BROTLI: (input, outputLength) => decompressBrotli(input, outputLength),
  ZSTD: (input) => decompressZstd(input),
  LZ4: (input, outputLength) => decompressLz4(input, outputLength),
  LZ4_RAW: (input, outputLength) => decompressLz4Raw(input, outputLength),
};

const MAX_CACHED_CHUNKS = 12;

/**
 * Byte-range AsyncBuffer backed by Node read streams so multi-GB Parquet
 * files only read their footer and requested row-group byte slices.
 */
export async function createFileAsyncBuffer(filePath: string): Promise<AsyncBuffer> {
  const { size } = await fs.promises.stat(filePath);
  return {
    byteLength: size,
    slice(start: number, end?: number): Promise<ArrayBuffer> {
      const safeStart = Math.max(0, start);
      const safeEnd = end === undefined ? size : Math.min(size, end);
      if (safeStart >= safeEnd) {
        return Promise.resolve(new ArrayBuffer(0));
      }
      return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        const stream = fs.createReadStream(filePath, {
          start: safeStart,
          end: safeEnd - 1, // Node createReadStream end is inclusive
        });
        stream.on('data', (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        stream.on('error', reject);
        stream.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength) {
            resolve(buf.buffer as ArrayBuffer);
          } else {
            resolve(
              buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
            );
          }
        });
      });
    },
  };
}

function mapParquetType(
  physicalType?: string,
  convertedType?: string,
  logicalType?: { type?: string },
): LogicalColumnType {
  const logical = logicalType?.type;
  if (
    logical === 'TIMESTAMP' ||
    convertedType === 'TIMESTAMP_MILLIS' ||
    convertedType === 'TIMESTAMP_MICROS' ||
    convertedType === 'DATE'
  ) {
    return 'TIMESTAMP';
  }
  if (logical === 'STRING' || convertedType === 'UTF8') {
    return 'UTF8';
  }
  if (logical === 'JSON' || convertedType === 'JSON') {
    return 'JSON';
  }
  switch (physicalType) {
    case 'INT64':
      return 'INT64';
    case 'INT32':
      return 'INT32';
    case 'FLOAT':
    case 'DOUBLE':
      return 'FLOAT64';
    case 'BOOLEAN':
      return 'BOOLEAN';
    case 'BYTE_ARRAY':
    case 'FIXED_LEN_BYTE_ARRAY':
      return convertedType === 'UTF8' ? 'UTF8' : 'BINARY';
    default:
      return 'UTF8';
  }
}

function toSafeNumber(v: number | bigint | undefined | null): number {
  if (v === undefined || v === null) return 0;
  return typeof v === 'bigint' ? Number(v) : v;
}

function normalizeParquetStatValue(val: unknown, type: LogicalColumnType): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (val instanceof Date) return formatCellValue(val, type);
  if (typeof val === 'bigint') return val.toString();
  if (val instanceof Uint8Array) {
    try {
      return new TextDecoder().decode(val);
    } catch {
      return `<${val.byteLength} bytes>`;
    }
  }
  return formatCellValue(val as CellValue, type);
}

function toWriterColumnType(col: ColumnSchema): BasicType {
  switch (col.type) {
    case 'INT64':
      return 'INT64';
    case 'INT32':
      return 'INT32';
    case 'FLOAT64':
      return col.physicalType === 'FLOAT' ? 'FLOAT' : 'DOUBLE';
    case 'BOOLEAN':
      return 'BOOLEAN';
    case 'TIMESTAMP':
      return 'TIMESTAMP';
    case 'JSON':
      return 'JSON';
    case 'BINARY':
      return 'BYTE_ARRAY';
    default:
      return 'STRING';
  }
}

function coerceParquetColumnValues(
  rows: TableRow[],
  col: ColumnSchema,
  writerType: BasicType,
): unknown[] {
  const encoder = new TextEncoder();
  return rows.map((row) => {
    const val = row[col.name];
    if (val === null || val === undefined || val === '') {
      return null;
    }
    switch (writerType) {
      case 'INT64':
        if (typeof val === 'bigint') return val;
        if (typeof val === 'number') return BigInt(Math.trunc(val));
        return BigInt(String(val).trim());
      case 'INT32':
        return typeof val === 'bigint' ? Number(val) : Math.trunc(Number(val));
      case 'FLOAT':
      case 'DOUBLE':
        return typeof val === 'bigint' ? Number(val) : Number(val);
      case 'BOOLEAN':
        return Boolean(val);
      case 'TIMESTAMP':
        return val instanceof Date ? val : new Date(String(val));
      case 'BYTE_ARRAY':
        return encoder.encode(String(val));
      case 'JSON':
        return typeof val === 'object' ? val : String(val);
      default:
        return typeof val === 'object' ? JSON.stringify(val) : String(val);
    }
  });
}

export function exportDocumentToParquet(doc: TableDocument): Uint8Array {
  if (doc.rows.length < doc.totalRows) {
    throw new Error(
      `Cannot save truncated Parquet preview (${doc.rows.length} of ${doc.totalRows} rows loaded).`,
    );
  }
  const hasUncompressed = doc.parquetMeta?.compressionSummary.every(
    (c) => c === 'UNCOMPRESSED',
  );
  const codec = hasUncompressed ? 'UNCOMPRESSED' : 'SNAPPY';

  const columnData: ColumnSource[] = doc.columns.map((col) => {
    const writerType = toWriterColumnType(col);
    const data = coerceParquetColumnValues(doc.rows, col, writerType);
    const hasNulls = data.some((v) => v === null);
    return {
      name: col.name,
      type: writerType,
      nullable: col.nullable || hasNulls,
      data: data as ColumnSource['data'],
    };
  });

  const buffer = parquetWriteBuffer({
    columnData,
    codec,
    createdBy: 'parquet-csv-viewer',
  });
  return new Uint8Array(buffer);
}

function extractParquetMetadataSummary(metadata: FileMetaData): {
  schemaElements: FileMetaData['schema'];
  columns: ColumnSchema[];
  parquetMeta: ParquetFileMeta;
  totalRows: number;
} {
  const schemaElements = metadata.schema.filter(
    (s) => s.name !== 'root' && (s.type !== undefined || s.num_children === undefined),
  );
  const totalRows = toSafeNumber(metadata.num_rows);

  const codecsSet = new Set<string>();
  const rowGroups: RowGroupInfo[] = metadata.row_groups.map((rg, index) => {
    const rgCodecs = new Set<string>();
    const rgColumns: RowGroupColumnInfo[] = rg.columns.map((chunk) => {
      const md = chunk.meta_data;
      const colName = md?.path_in_schema?.join('.') ?? 'unknown';
      const codec = md?.codec ?? 'UNCOMPRESSED';
      codecsSet.add(codec);
      rgCodecs.add(codec);
      const schemaEl = schemaElements.find((s) => s.name === colName);
      const logicalType = mapParquetType(
        schemaEl?.type,
        schemaEl?.converted_type,
        schemaEl?.logical_type as { type?: string } | undefined,
      );
      return {
        name: colName,
        codec,
        numValues: toSafeNumber(md?.num_values),
        nullCount:
          md?.statistics?.null_count !== undefined
            ? toSafeNumber(md.statistics.null_count)
            : null,
        compressedBytes: toSafeNumber(md?.total_compressed_size),
        uncompressedBytes: toSafeNumber(md?.total_uncompressed_size),
        min: normalizeParquetStatValue(md?.statistics?.min_value ?? md?.statistics?.min, logicalType),
        max: normalizeParquetStatValue(md?.statistics?.max_value ?? md?.statistics?.max, logicalType),
      };
    });

    return {
      index,
      numRows: toSafeNumber(rg.num_rows),
      totalByteSize: toSafeNumber(rg.total_byte_size),
      uncompressedByteSize: rgColumns.reduce((acc, c) => acc + c.uncompressedBytes, 0),
      codecs: Array.from(rgCodecs),
      columns: rgColumns,
    };
  });

  // Compute instant zero-scan column stats directly from Parquet row-group footer statistics!
  const columns: ColumnSchema[] = schemaElements.map((el) => {
    const type = mapParquetType(
      el.type,
      el.converted_type,
      el.logical_type as { type?: string } | undefined,
    );
    let nullCount = 0;
    let hasNullStat = false;
    let min: string | undefined;
    let max: string | undefined;
    for (const rg of rowGroups) {
      const c = rg.columns.find((col) => col.name === el.name);
      if (!c) continue;
      if (c.nullCount !== null) {
        hasNullStat = true;
        nullCount += c.nullCount;
      }
      if (c.min !== undefined && (min === undefined || c.min < min)) min = c.min;
      if (c.max !== undefined && (max === undefined || c.max > max)) max = c.max;
    }
    return {
      name: el.name,
      type,
      physicalType: el.type,
      convertedType:
        el.converted_type ?? (el.logical_type as { type?: string } | undefined)?.type,
      nullable: el.repetition_type !== 'REQUIRED',
      nullCount: hasNullStat ? nullCount : 0,
      distinctCount: 0,
      min,
      max,
    };
  });

  const parquetMeta: ParquetFileMeta = {
    version: metadata.version,
    createdBy: metadata.created_by ?? 'hyparquet',
    numRowGroups: rowGroups.length,
    compressionSummary: Array.from(codecsSet),
    rowGroups,
  };

  return { schemaElements, columns, parquetMeta, totalRows };
}

function normalizeDecodedRows(
  rawObjects: Record<string, unknown>[],
  schemaElements: FileMetaData['schema'],
): TableRow[] {
  const decoder = new TextDecoder();
  return rawObjects.map((obj) => {
    const out: TableRow = {};
    for (const el of schemaElements) {
      const value = obj[el.name];
      if (value === undefined) out[el.name] = null;
      else if (value instanceof Uint8Array) out[el.name] = decoder.decode(value);
      else out[el.name] = value as CellValue;
    }
    return out;
  });
}

async function buildParquetDocument(
  file: ArrayBuffer | AsyncBuffer,
  metadata: FileMetaData,
  meta: { id: string; name: string; path: string; maxPreviewRows?: number },
): Promise<TableDocument> {
  const { schemaElements, columns, parquetMeta, totalRows } =
    extractParquetMetadataSummary(metadata);
  const maxRows = meta.maxPreviewRows ?? 0;
  const readLimit = maxRows > 0 ? Math.min(totalRows, maxRows) : totalRows;

  const rawObjects =
    readLimit > 0
      ? await parquetReadObjects({
          file,
          metadata,
          rowStart: 0,
          rowEnd: readLimit,
          compressors: parquetCompressors,
        })
      : [];

  const rows = normalizeDecodedRows(rawObjects, schemaElements);
  for (const col of columns) {
    const stats = computeColumnStats(rows, col.name, col.type);
    col.nullCount = stats.nullCount;
    col.distinctCount = stats.distinctCount;
    col.min = stats.min;
    col.max = stats.max;
  }

  return {
    id: meta.id,
    name: meta.name,
    path: meta.path,
    format: 'parquet',
    fileSize: file.byteLength,
    totalRows,
    columns,
    rows,
    readonly: readLimit < totalRows,
    parquetMeta,
  };
}

export async function parseParquetToDocument(
  buffer: ArrayBuffer,
  meta: { id: string; name: string; path: string; maxPreviewRows?: number },
): Promise<TableDocument> {
  if (buffer.byteLength < 12) {
    throw new Error('File is too small to be a valid Parquet file.');
  }
  const metadata = parquetMetadata(buffer);
  return buildParquetDocument(buffer, metadata, meta);
}

/**
 * True lazy/streaming Parquet reader:
 * - On open: reads ONLY the footer metadata (instant even on multi-GB files!).
 * - On scroll: decodes ONLY the requested row slice via AsyncBuffer byte-range reads
 *   with a bounded LRU cache so memory stays tiny for 1M–10M+ rows.
 * - On edit/filter/sort/SQL/Describe: hydrates full rows lazily on demand.
 */
export class ParquetTableReader extends BaseTableReader {
  private asyncBuf?: AsyncBuffer;
  private metadata?: FileMetaData;
  private schemaElements: FileMetaData['schema'] = [];
  private metaColumns: ColumnSchema[] = [];
  private parquetMeta?: ParquetFileMeta;
  private metaTotalRows = 0;
  private chunkCache = new Map<string, TableRow[]>();
  private hydrated = false;

  constructor(
    private readonly filePath: string,
    private readonly maxPreviewRows = 0,
  ) {
    super();
  }

  protected isStrictTypes(): boolean {
    return true;
  }

  private async ensureMetadata(): Promise<void> {
    if (this.metadata && this.asyncBuf) return;
    const asyncBuf = await createFileAsyncBuffer(this.filePath);
    if (asyncBuf.byteLength < 12) {
      throw new Error('File is too small to be a valid Parquet file.');
    }
    const metadata = await parquetMetadataAsync(asyncBuf);
    const summary = extractParquetMetadataSummary(metadata);
    this.asyncBuf = asyncBuf;
    this.metadata = metadata;
    this.schemaElements = summary.schemaElements;
    this.metaColumns = summary.columns;
    this.parquetMeta = summary.parquetMeta;
    this.metaTotalRows = summary.totalRows;
  }

  protected async loadDocument(): Promise<TableDocument> {
    await this.ensureMetadata();
    const doc = await buildParquetDocument(this.asyncBuf!, this.metadata!, {
      id: this.filePath,
      name: path.basename(this.filePath),
      path: this.filePath,
      maxPreviewRows: this.maxPreviewRows,
    });
    this.hydrated = true;
    this.chunkCache.clear();
    return doc;
  }

  override async ensureReady(): Promise<void> {
    await this.ensureMetadata();
  }

  override isEditable(): boolean {
    if (!this.hydrated) {
      return this.maxPreviewRows === 0 || this.metaTotalRows <= this.maxPreviewRows;
    }
    return super.isEditable();
  }

  private async readRowSlice(rowStart: number, rowEnd: number): Promise<TableRow[]> {
    await this.ensureMetadata();
    const safeStart = Math.max(0, rowStart);
    const safeEnd = Math.min(this.metaTotalRows, rowEnd);
    if (safeStart >= safeEnd) return [];

    const key = `${safeStart}:${safeEnd}`;
    const cached = this.chunkCache.get(key);
    if (cached) {
      // Refresh LRU position
      this.chunkCache.delete(key);
      this.chunkCache.set(key, cached);
      return cached;
    }

    const rawObjects = await parquetReadObjects({
      file: this.asyncBuf!,
      metadata: this.metadata!,
      rowStart: safeStart,
      rowEnd: safeEnd,
      compressors: parquetCompressors,
    });
    const rows = normalizeDecodedRows(rawObjects, this.schemaElements);

    this.chunkCache.set(key, rows);
    if (this.chunkCache.size > MAX_CACHED_CHUNKS) {
      const oldestKey = this.chunkCache.keys().next().value;
      if (oldestKey !== undefined) this.chunkCache.delete(oldestKey);
    }
    return rows;
  }

  override async readPage(req: PageRequest): Promise<PageResponse> {
    await this.ensureMetadata();
    const needsFullData =
      this.hydrated ||
      Boolean(req.search?.trim()) ||
      Boolean(req.sort) ||
      Object.values(req.columnFilters ?? {}).some((v) => v.trim().length > 0) ||
      Object.keys(req.columnValueFilters ?? {}).length > 0;

    if (needsFullData) {
      return super.readPage(req);
    }

    // Pure lazy byte-range slice — zero full-file read!
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(req.limit) || 500));
    const maxOffset = Math.max(
      0,
      Math.floor((Math.max(1, this.metaTotalRows) - 1) / safeLimit) * safeLimit,
    );
    const safeOffset = Math.max(0, Math.min(Math.floor(req.offset) || 0, maxOffset));
    const slice = await this.readRowSlice(safeOffset, safeOffset + safeLimit);

    return {
      name: path.basename(this.filePath),
      format: 'parquet',
      fileSize: this.asyncBuf!.byteLength,
      totalRows: this.metaTotalRows,
      loadedRows: slice.length,
      truncated: false,
      editable: this.isEditable(),
      dirty: false,
      dirtyCount: 0,
      totalFiltered: this.metaTotalRows,
      offset: safeOffset,
      limit: safeLimit,
      columns: this.metaColumns,
      rows: slice.map((row, i) => ({
        sourceIndex: safeOffset + i,
        cells: this.metaColumns.map((col) => serializeCellForTransport(row[col.name])),
      })),
      parquetMeta: this.parquetMeta,
    };
  }

  override async getColumnValues(
    column: string,
    search = '',
    limit = 250,
  ): Promise<ColumnValuesResponse> {
    if (!this.hydrated) {
      const sampleRows = await this.readRowSlice(0, Math.min(this.metaTotalRows, 50000));
      return collectColumnValues(sampleRows, this.metaColumns, column, search, limit);
    }
    return super.getColumnValues(column, search, limit);
  }

  override async getColumnProfile(column: string): Promise<ColumnProfile> {
    if (!this.hydrated) {
      const sampleRows = await this.readRowSlice(0, Math.min(this.metaTotalRows, 100000));
      return computeColumnProfile(sampleRows, this.metaColumns, column);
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
    if (formatOverride === 'csv' || formatOverride === 'tsv') {
      const text = exportRowsToCsv(
        doc.rows,
        doc.columns,
        formatOverride === 'tsv' ? '\t' : ',',
      );
      return Buffer.from(text, 'utf8');
    }
    return exportDocumentToParquet(doc);
  }

  override dispose(): void {
    super.dispose();
    this.asyncBuf = undefined;
    this.metadata = undefined;
    this.schemaElements = [];
    this.metaColumns = [];
    this.parquetMeta = undefined;
    this.metaTotalRows = 0;
    this.chunkCache.clear();
    this.hydrated = false;
  }
}
