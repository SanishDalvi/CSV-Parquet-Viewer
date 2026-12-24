import * as fs from 'fs';
import * as path from 'path';
import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { parquetWriteBuffer, type BasicType, type ColumnSource } from 'hyparquet-writer';
import { computeColumnStats, formatCellValue } from '../utils/tableEngine';
import { BaseTableReader } from './baseReader';
import { exportRowsToCsv } from './csvReader';
import type {
  CellValue,
  ColumnSchema,
  FileFormat,
  LogicalColumnType,
  ParquetFileMeta,
  RowGroupColumnInfo,
  RowGroupInfo,
  TableDocument,
  TableRow,
} from './types';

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

export async function parseParquetToDocument(
  buffer: ArrayBuffer,
  meta: { id: string; name: string; path: string; maxPreviewRows?: number },
): Promise<TableDocument> {
  if (buffer.byteLength < 12) {
    throw new Error('File is too small to be a valid Parquet file.');
  }

  const metadata = parquetMetadata(buffer);
  const schemaElements = metadata.schema.filter(
    (s) => s.name !== 'root' && (s.type !== undefined || s.num_children === undefined),
  );

  const totalRows = toSafeNumber(metadata.num_rows);
  const maxRows = meta.maxPreviewRows ?? 50000;
  const readLimit = maxRows > 0 ? Math.min(totalRows, maxRows) : totalRows;

  const rawObjects =
    readLimit > 0
      ? await parquetReadObjects({
          file: buffer,
          rowStart: 0,
          rowEnd: readLimit,
        })
      : [];

  const decoder = new TextDecoder();
  const rows: TableRow[] = rawObjects.map((obj) => {
    const out: TableRow = {};
    for (const el of schemaElements) {
      const value = obj[el.name];
      if (value === undefined) {
        out[el.name] = null;
      } else if (value instanceof Uint8Array) {
        out[el.name] = decoder.decode(value);
      } else {
        out[el.name] = value as CellValue;
      }
    }
    return out;
  });

  // Extract row group & compression metadata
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

  const columns: ColumnSchema[] = schemaElements.map((el) => {
    const type = mapParquetType(
      el.type,
      el.converted_type,
      el.logical_type as { type?: string } | undefined,
    );
    const stats = computeColumnStats(rows, el.name, type);
    return {
      name: el.name,
      type,
      physicalType: el.type,
      convertedType:
        el.converted_type ?? (el.logical_type as { type?: string } | undefined)?.type,
      nullable: el.repetition_type !== 'REQUIRED',
      nullCount: stats.nullCount,
      distinctCount: stats.distinctCount,
      min: stats.min,
      max: stats.max,
    };
  });

  const parquetMeta: ParquetFileMeta = {
    version: metadata.version,
    createdBy: metadata.created_by ?? 'hyparquet',
    numRowGroups: rowGroups.length,
    compressionSummary: Array.from(codecsSet),
    rowGroups,
  };

  return {
    id: meta.id,
    name: meta.name,
    path: meta.path,
    format: 'parquet',
    fileSize: buffer.byteLength,
    totalRows,
    columns,
    rows,
    readonly: readLimit < totalRows,
    parquetMeta,
  };
}

export class ParquetTableReader extends BaseTableReader {
  constructor(
    private readonly filePath: string,
    private readonly maxPreviewRows = 50000,
  ) {
    super();
  }

  protected isStrictTypes(): boolean {
    return true;
  }

  protected async loadDocument(): Promise<TableDocument> {
    const nodeBuf = await fs.promises.readFile(this.filePath);
    const arrayBuffer = nodeBuf.buffer.slice(
      nodeBuf.byteOffset,
      nodeBuf.byteOffset + nodeBuf.byteLength,
    ) as ArrayBuffer;

    return parseParquetToDocument(arrayBuffer, {
      id: this.filePath,
      name: path.basename(this.filePath),
      path: this.filePath,
      maxPreviewRows: this.maxPreviewRows,
    });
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
}
