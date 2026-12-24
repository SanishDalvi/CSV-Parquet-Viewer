import * as fs from 'fs';
import * as path from 'path';
import Papa from 'papaparse';
import { computeColumnStats, serializeValueForCsv } from '../utils/tableEngine';
import { BaseTableReader } from './baseReader';
import type {
  CellValue,
  ColumnSchema,
  FileFormat,
  LogicalColumnType,
  TableDocument,
  TableRow,
} from './types';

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

export class CsvTableReader extends BaseTableReader {
  constructor(private readonly filePath: string) {
    super();
  }

  protected isStrictTypes(): boolean {
    return false;
  }

  protected async loadDocument(): Promise<TableDocument> {
    const [stat, raw] = await Promise.all([
      fs.promises.stat(this.filePath),
      fs.promises.readFile(this.filePath, 'utf8'),
    ]);
    // Strip UTF-8 BOM if present so first column header stays clean
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    const name = path.basename(this.filePath);
    const format: FileFormat = name.toLowerCase().endsWith('.tsv') ? 'tsv' : 'csv';

    return parseCsvToDocument(text, {
      id: this.filePath,
      name,
      path: this.filePath,
      fileSize: stat.size,
      format,
    });
  }

  protected serializeDocument(doc: TableDocument, formatOverride?: FileFormat): Uint8Array {
    const targetFormat = formatOverride ?? doc.format;
    const delimiter: ',' | '\t' = targetFormat === 'tsv' ? '\t' : ',';
    const text = exportRowsToCsv(doc.rows, doc.columns, delimiter);
    return Buffer.from(text, 'utf8');
  }
}
