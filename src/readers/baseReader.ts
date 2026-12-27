import Papa from 'papaparse';
import { executeSql } from '../utils/sqlEngine';
import {
  collectColumnValues,
  computeColumnProfile,
  computeDescribeTable,
  createEmptyRow,
  filterRows,
  parseEditInput,
  queryDocumentPage,
  serializeValueForCsv,
  sortDisplayRows,
  updateAllColumnStats,
  updateColumnStats,
  valuesEqual,
} from '../utils/tableEngine';
import type {
  CellValue,
  ColumnProfile,
  ColumnSchema,
  ColumnValuesResponse,
  DescribeTableResponse,
  EditCellResult,
  FileFormat,
  PageRequest,
  PageResponse,
  SerializedCell,
  TableDocument,
  TableReader,
  TableRow,
} from './types';

export abstract class BaseTableReader implements TableReader {
  protected document?: TableDocument;
  private modifiedCells = new WeakMap<TableRow, Set<string>>();
  private originalValues = new WeakMap<TableRow, Map<string, CellValue>>();
  private addedRows = new WeakSet<TableRow>();
  private modifiedCellCount = 0;
  private addedRowCount = 0;
  private deletedRowCount = 0;

  protected abstract loadDocument(): Promise<TableDocument>;
  protected abstract isStrictTypes(): boolean;
  protected abstract serializeDocument(doc: TableDocument, formatOverride?: FileFormat): Uint8Array;

  async ensureReady(): Promise<void> {
    if (!this.document) {
      this.document = await this.loadDocument();
    }
  }

  protected async getDocument(): Promise<TableDocument> {
    if (!this.document) {
      this.document = await this.loadDocument();
    }
    return this.document;
  }

  isEditable(): boolean {
    if (!this.document) return false;
    return !this.document.readonly && this.document.rows.length === this.document.totalRows;
  }

  getDirtyCount(): number {
    return this.modifiedCellCount + this.addedRowCount + this.deletedRowCount;
  }

  private assertEditable(doc: TableDocument): void {
    if (doc.readonly) {
      throw new Error('This document is read-only and cannot be edited.');
    }
    if (doc.rows.length < doc.totalRows) {
      throw new Error(
        `Editing is disabled because only ${doc.rows.length} of ${doc.totalRows} rows are loaded. Increase "parquetCsvViewer.maxParquetPreviewRows" to load the full file.`,
      );
    }
  }

  private markCellModified(row: TableRow, column: string, previousValue: CellValue, nextValue: CellValue): void {
    if (this.addedRows.has(row)) {
      return;
    }
    let originals = this.originalValues.get(row);
    if (!originals) {
      originals = new Map();
      this.originalValues.set(row, originals);
    }
    if (!originals.has(column)) {
      originals.set(column, previousValue);
    }
    const orig = originals.get(column);
    let modSet = this.modifiedCells.get(row);
    if (valuesEqual(nextValue, orig)) {
      if (modSet?.delete(column)) {
        this.modifiedCellCount = Math.max(0, this.modifiedCellCount - 1);
      }
      originals.delete(column);
    } else {
      if (!modSet) {
        modSet = new Set();
        this.modifiedCells.set(row, modSet);
      }
      if (!modSet.has(column)) {
        modSet.add(column);
        this.modifiedCellCount++;
      }
    }
  }

  async readPage(req: PageRequest): Promise<PageResponse> {
    const doc = await this.getDocument();
    const page = queryDocumentPage(doc, req);
    const dirtyCount = this.getDirtyCount();
    page.editable = this.isEditable();
    page.dirty = dirtyCount > 0;
    page.dirtyCount = dirtyCount;

    for (const rowPayload of page.rows) {
      const rowObj = doc.rows[rowPayload.sourceIndex];
      if (!rowObj) continue;
      if (this.addedRows.has(rowObj)) {
        rowPayload.dirtyCols = doc.columns.map((_, idx) => idx);
        continue;
      }
      const modSet = this.modifiedCells.get(rowObj);
      if (modSet && modSet.size > 0) {
        const idxs: number[] = [];
        doc.columns.forEach((col, idx) => {
          if (modSet.has(col.name)) idxs.push(idx);
        });
        if (idxs.length > 0) {
          rowPayload.dirtyCols = idxs;
        }
      }
    }
    return page;
  }

  async getColumnValues(column: string, search = '', limit = 200): Promise<ColumnValuesResponse> {
    const doc = await this.getDocument();
    return collectColumnValues(doc.rows, doc.columns, column, search, limit);
  }

  async getColumnProfile(column: string): Promise<ColumnProfile> {
    const doc = await this.getDocument();
    return computeColumnProfile(doc.rows, doc.columns, column);
  }

  async getDescribeTable(): Promise<DescribeTableResponse> {
    const doc = await this.getDocument();
    return computeDescribeTable(doc.rows, doc.columns);
  }

  async runSql(sql: string): Promise<{
    columns: ColumnSchema[];
    rows: Array<{ sourceIndex: number; cells: SerializedCell[] }>;
    rowCount: number;
    elapsedMs: number;
    sql: string;
  }> {
    const doc = await this.getDocument();
    return executeSql(sql, doc.rows, doc.columns);
  }

  async editCell(sourceIndex: number, column: string, rawValue: string): Promise<EditCellResult> {
    const doc = await this.getDocument();
    this.assertEditable(doc);
    const row = doc.rows[sourceIndex];
    if (!row) {
      throw new Error(`Row ${sourceIndex + 1} does not exist.`);
    }
    const col = doc.columns.find((c) => c.name === column);
    if (!col) {
      throw new Error(`Column "${column}" does not exist.`);
    }

    const previousValue = row[column];
    const newValue = parseEditInput(rawValue, col.type, this.isStrictTypes());
    if (valuesEqual(previousValue, newValue)) {
      return { previousValue, newValue, changed: false };
    }

    row[column] = newValue;
    this.markCellModified(row, column, previousValue, newValue);
    updateColumnStats(doc, column);
    return { previousValue, newValue, changed: true };
  }

  setCellValue(sourceIndex: number, column: string, value: CellValue): void {
    const doc = this.document;
    if (!doc) return;
    const row = doc.rows[sourceIndex];
    if (!row) return;
    const previousValue = row[column];
    if (valuesEqual(previousValue, value)) return;
    row[column] = value;
    this.markCellModified(row, column, previousValue, value);
    updateColumnStats(doc, column);
  }

  async addRow(row?: TableRow): Promise<{ sourceIndex: number; row: TableRow }> {
    const doc = await this.getDocument();
    this.assertEditable(doc);
    const nextRow = row ?? createEmptyRow(doc.columns);
    const sourceIndex = doc.rows.length;
    doc.rows.push(nextRow);
    doc.totalRows = doc.rows.length;
    this.addedRows.add(nextRow);
    this.addedRowCount++;
    updateAllColumnStats(doc);
    return { sourceIndex, row: nextRow };
  }

  insertRow(sourceIndex: number, row: TableRow): void {
    const doc = this.document;
    if (!doc) return;
    const clamped = Math.max(0, Math.min(sourceIndex, doc.rows.length));
    doc.rows.splice(clamped, 0, row);
    doc.totalRows = doc.rows.length;
    if (this.addedRows.has(row)) {
      this.addedRowCount++;
    } else if (this.deletedRowCount > 0) {
      this.deletedRowCount--;
    }
    updateAllColumnStats(doc);
  }

  async deleteRow(sourceIndex: number): Promise<TableRow> {
    const doc = await this.getDocument();
    this.assertEditable(doc);
    const row = doc.rows[sourceIndex];
    if (!row) {
      throw new Error(`Row ${sourceIndex + 1} does not exist.`);
    }
    doc.rows.splice(sourceIndex, 1);
    doc.totalRows = doc.rows.length;
    if (this.addedRows.has(row)) {
      this.addedRowCount = Math.max(0, this.addedRowCount - 1);
    } else {
      this.deletedRowCount++;
    }
    updateAllColumnStats(doc);
    return row;
  }

  getRow(sourceIndex: number): TableRow | undefined {
    return this.document?.rows[sourceIndex];
  }

  async serialize(formatOverride?: FileFormat): Promise<Uint8Array> {
    const doc = await this.getDocument();
    return this.serializeDocument(doc, formatOverride);
  }

  async exportCsv(req: Omit<PageRequest, 'offset' | 'limit'>): Promise<string> {
    const doc = await this.getDocument();
    const filtered = filterRows(
      doc.rows,
      doc.columns,
      req.search ?? '',
      req.columnFilters ?? {},
      req.columnValueFilters,
    );
    const sorted = sortDisplayRows(filtered, req.sort ?? null, doc.columns);
    const headerNames = doc.columns.map((c) => c.name);
    const data = sorted.map((item) =>
      headerNames.map((name) => serializeValueForCsv(item.data[name])),
    );
    return Papa.unparse({ fields: headerNames, data }, { delimiter: ',', newline: '\n' });
  }

  markSaved(newByteLength?: number): void {
    this.modifiedCells = new WeakMap();
    this.originalValues = new WeakMap();
    this.addedRows = new WeakSet();
    this.modifiedCellCount = 0;
    this.addedRowCount = 0;
    this.deletedRowCount = 0;
    if (this.document && newByteLength !== undefined) {
      this.document.fileSize = newByteLength;
    }
  }

  dispose(): void {
    this.document = undefined;
    this.modifiedCells = new WeakMap();
    this.originalValues = new WeakMap();
    this.addedRows = new WeakSet();
    this.modifiedCellCount = 0;
    this.addedRowCount = 0;
    this.deletedRowCount = 0;
  }
}
