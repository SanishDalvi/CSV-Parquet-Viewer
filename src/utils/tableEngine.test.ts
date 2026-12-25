import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { CsvTableReader, exportRowsToCsv, parseCsvToDocument } from '../readers/csvReader';
import {
  ParquetTableReader,
  exportDocumentToParquet,
  parseParquetToDocument,
} from '../readers/parquetReader';
import type { ColumnSchema, TableRow } from '../readers/types';
import {
  NULL_FILTER_TOKEN,
  collectColumnValues,
  computeColumnStats,
  filterRows,
  formatBytes,
  formatCellValue,
  matchesColumnFilter,
  paginateRows,
  parseEditInput,
  queryDocumentPage,
  serializeCellForTransport,
  sortDisplayRows,
} from './tableEngine';

const sampleColumns: ColumnSchema[] = [
  { name: 'id', type: 'INT64', nullable: false, nullCount: 0, distinctCount: 4 },
  { name: 'name', type: 'UTF8', nullable: false, nullCount: 0, distinctCount: 4 },
  { name: 'score', type: 'FLOAT64', nullable: true, nullCount: 1, distinctCount: 3 },
  { name: 'active', type: 'BOOLEAN', nullable: false, nullCount: 0, distinctCount: 2 },
];

const sampleRows: TableRow[] = [
  { id: 1, name: 'Alpha', score: 0.92, active: true },
  { id: 2, name: 'Beta', score: null, active: false },
  { id: 3, name: 'Gamma', score: 0.45, active: true },
  { id: 4, name: 'Delta', score: 0.78, active: false },
];

test('formatBytes formats units clearly', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(1024 * 1024 * 2.5), '2.5 MB');
});

test('matchesColumnFilter handles numeric operators and null keywords', () => {
  assert.equal(matchesColumnFilter(0.92, '>0.8'), true);
  assert.equal(matchesColumnFilter(0.45, '>0.8'), false);
  assert.equal(matchesColumnFilter(0.45, '<=0.45'), true);
  assert.equal(matchesColumnFilter(null, 'null'), true);
  assert.equal(matchesColumnFilter(0.5, 'notnull'), true);
  assert.equal(matchesColumnFilter('Alpha', 'alp'), true);
  assert.equal(matchesColumnFilter(null, '>0'), false);
});

test('filterRows applies global query and per-column filter together', () => {
  const globalMatch = filterRows(sampleRows, sampleColumns, 'a', {});
  assert.equal(globalMatch.length, 4);

  const combined = filterRows(sampleRows, sampleColumns, '', {
    score: '>=0.7',
    active: 'true',
  });
  assert.equal(combined.length, 1);
  assert.equal(combined[0].data.name, 'Alpha');
});

test('sortDisplayRows keeps nulls at the bottom for both asc and desc', () => {
  const base = filterRows(sampleRows, sampleColumns, '', {});
  const asc = sortDisplayRows(base, { column: 'score', direction: 'asc' }, sampleColumns);
  assert.deepEqual(
    asc.map((r) => r.data.name),
    ['Gamma', 'Delta', 'Alpha', 'Beta'],
  );

  const desc = sortDisplayRows(base, { column: 'score', direction: 'desc' }, sampleColumns);
  assert.deepEqual(
    desc.map((r) => r.data.name),
    ['Alpha', 'Delta', 'Gamma', 'Beta'],
  );
});

test('paginateRows clamps out-of-range pages and computes indices', () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({
    sourceIndex: i,
    data: { id: i + 1 },
  }));
  const p2 = paginateRows(rows, 2, 100);
  assert.equal(p2.totalPages, 3);
  assert.equal(p2.startIndex, 100);
  assert.equal(p2.endIndex, 200);
  assert.equal(p2.items.length, 100);

  const clamped = paginateRows(rows, 99, 100);
  assert.equal(clamped.page, 3);
  assert.equal(clamped.items.length, 50);
});

test('parseCsvToDocument infers column types and handles quoted commas', () => {
  const csv = [
    'id,note,price,ok',
    '1,"Priority, dock B",19.5,true',
    '2,"Standard",42.0,false',
    '3,,10.25,true',
  ].join('\n');

  const doc = parseCsvToDocument(csv, {
    id: 'test-csv',
    name: 'test.csv',
    path: 'test.csv',
  });

  assert.equal(doc.format, 'csv');
  assert.equal(doc.totalRows, 3);
  assert.equal(doc.columns[0].type, 'INT64');
  assert.equal(doc.columns[1].type, 'UTF8');
  assert.equal(doc.columns[2].type, 'FLOAT64');
  assert.equal(doc.columns[3].type, 'BOOLEAN');
  assert.equal(doc.rows[0].note, 'Priority, dock B');
  assert.equal(doc.rows[2].note, null);

  const exported = exportRowsToCsv(doc.rows, doc.columns);
  assert.ok(exported.includes('"Priority, dock B"'));
});

test('parseCsvToDocument supports TSV delimiter', () => {
  const tsv = ['id\tname\tactive', '1\tAlice\ttrue', '2\tBob\tfalse'].join('\n');
  const doc = parseCsvToDocument(tsv, {
    id: 'test-tsv',
    name: 'test.tsv',
    path: 'test.tsv',
  });

  assert.equal(doc.format, 'tsv');
  assert.equal(doc.totalRows, 2);
  assert.equal(doc.rows[0].name, 'Alice');
  assert.equal(doc.columns[2].type, 'BOOLEAN');
});

test('parseParquetToDocument reads real binary Parquet buffer with row groups', async () => {
  const buf = parquetWriteBuffer({
    columnData: [
      { name: 'id', data: [1n, 2n, 3n, 4n] },
      { name: 'label', data: ['x', 'y', 'z', 'w'] },
      { name: 'value', data: [1.5, null, 3.25, 4.75] },
      { name: 'flag', data: [true, false, true, false] },
    ],
    rowGroupSize: 2,
  });

  const doc = await parseParquetToDocument(buf, {
    id: 'test-pq',
    name: 'sample.parquet',
    path: 'sample.parquet',
  });

  assert.equal(doc.format, 'parquet');
  assert.equal(doc.readonly, false);
  assert.equal(doc.totalRows, 4);
  assert.equal(doc.parquetMeta?.numRowGroups, 2);
  assert.equal(doc.columns.find((c) => c.name === 'id')?.type, 'INT64');
  assert.equal(doc.columns.find((c) => c.name === 'label')?.type, 'UTF8');
  assert.equal(doc.columns.find((c) => c.name === 'value')?.nullCount, 1);
  assert.equal(formatCellValue(doc.rows[0].id, 'INT64'), '1');

  const page = queryDocumentPage(doc, {
    offset: 0,
    limit: 2,
    sort: { column: 'value', direction: 'desc' },
  });
  assert.equal(page.totalFiltered, 4);
  assert.equal(page.rows.length, 2);
  assert.equal(page.rows[0].cells[1], 'w');
});

test('computeColumnStats and serializeCellForTransport behave accurately', () => {
  const stats = computeColumnStats(sampleRows, 'score', 'FLOAT64');
  assert.equal(stats.nullCount, 1);
  assert.equal(stats.distinctCount, 3);
  assert.equal(stats.min, '0.45');
  assert.equal(stats.max, '0.92');

  assert.equal(serializeCellForTransport(42n), '42');
  assert.equal(serializeCellForTransport(new Date('2026-01-02T03:04:05.000Z')), '2026-01-02 03:04:05Z');
  assert.equal(serializeCellForTransport(null), null);
  assert.equal(serializeCellForTransport(true), true);
  assert.equal(serializeCellForTransport(3.14), 3.14);
});

test('parseEditInput validates strict Parquet types cleanly', () => {
  assert.equal(parseEditInput('42', 'INT64', true), 42n);
  assert.equal(parseEditInput('', 'INT64', true), null);
  assert.equal(parseEditInput('null', 'UTF8', true), null);
  assert.equal(parseEditInput('true', 'BOOLEAN', true), true);
  assert.equal(parseEditInput('3.5', 'FLOAT64', true), 3.5);
  assert.throws(() => parseEditInput('abc', 'INT64', true));
  assert.throws(() => parseEditInput('maybe', 'BOOLEAN', true));
  assert.equal(parseEditInput('abc', 'INT64', false), 'abc');
});

test('CsvTableReader supports edit, add row, delete row, undo, and TSV serialization', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sv-csv-test-'));
  const filePath = path.join(tmpDir, 'data.tsv');
  try {
    await fs.promises.writeFile(filePath, 'id\tname\tactive\n1\tAlice\ttrue\n2\tBob\tfalse\n', 'utf8');
    const reader = new CsvTableReader(filePath);
    const initial = await reader.readPage({ offset: 0, limit: 10 });
    assert.equal(initial.editable, true);
    assert.equal(initial.dirty, false);

    const edit = await reader.editCell(0, 'name', 'Alicia');
    assert.equal(edit.changed, true);
    assert.equal(reader.getDirtyCount(), 1);

    const afterEdit = await reader.readPage({ offset: 0, limit: 10 });
    assert.equal(afterEdit.dirty, true);
    assert.deepEqual(afterEdit.rows[0].dirtyCols, [1]);

    // Add & delete row
    const added = await reader.addRow();
    reader.setCellValue(added.sourceIndex, 'id', 3);
    reader.setCellValue(added.sourceIndex, 'name', 'Carol');
    const bytes = await reader.serialize();
    const savedText = Buffer.from(bytes).toString('utf8');
    assert.ok(savedText.includes('1\tAlicia\ttrue'));
    assert.ok(savedText.includes('3\tCarol\t'));

    const removed = await reader.deleteRow(1);
    assert.equal(removed.name, 'Bob');
    reader.insertRow(1, removed);
    assert.equal(reader.getRow(1)?.name, 'Bob');

    reader.markSaved(bytes.byteLength);
    assert.equal(reader.getDirtyCount(), 0);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('collectColumnValues and columnValueFilters support Excel checkbox filters and blanks', () => {
  const rows: TableRow[] = [
    { id: 1, name: 'Alpha', score: 0.9, active: true },
    { id: 2, name: 'null', score: null, active: false },
    { id: 3, name: null, score: 0.4, active: true },
    { id: 4, name: 'Alpha', score: 0.7, active: true },
  ];
  const cols: ColumnSchema[] = [
    { name: 'id', type: 'INT64', nullable: false, nullCount: 0, distinctCount: 4 },
    { name: 'name', type: 'UTF8', nullable: true, nullCount: 1, distinctCount: 2 },
    { name: 'score', type: 'FLOAT64', nullable: true, nullCount: 1, distinctCount: 3 },
    { name: 'active', type: 'BOOLEAN', nullable: false, nullCount: 0, distinctCount: 2 },
  ];

  const facets = collectColumnValues(rows, cols, 'name');
  assert.equal(facets.totalUnique, 3);
  assert.equal(facets.values[0].label, 'Alpha');
  assert.equal(facets.values[0].count, 2);
  assert.equal(facets.values[1].label, 'null');
  assert.equal(facets.values[1].isNull, false);
  assert.equal(facets.values[2].label, '(Blanks)');
  assert.equal(facets.values[2].token, NULL_FILTER_TOKEN);
  assert.equal(facets.values[2].isNull, true);

  // Selecting only real blanks must NOT match literal string "null"
  const onlyBlanks = filterRows(rows, cols, '', {}, { name: [NULL_FILTER_TOKEN] });
  assert.equal(onlyBlanks.length, 1);
  assert.equal(onlyBlanks[0].data.id, 3);

  const literalNull = filterRows(rows, cols, '', {}, { name: ['null'] });
  assert.equal(literalNull.length, 1);
  assert.equal(literalNull[0].data.id, 2);

  // Empty selection matches zero rows
  const noneSelected = filterRows(rows, cols, '', {}, { name: [] });
  assert.equal(noneSelected.length, 0);
});

test('ParquetTableReader edits and round-trips real binary Parquet files', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sv-pq-test-'));
  const filePath = path.join(tmpDir, 'sample.parquet');
  try {
    const initialBuf = parquetWriteBuffer({
      columnData: [
        { name: 'id', data: [1n, 2n, 3n] },
        { name: 'label', data: ['alpha', 'beta', 'gamma'] },
        { name: 'score', data: [1.5, null, 3.25] },
        { name: 'ok', data: [true, false, true] },
      ],
    });
    await fs.promises.writeFile(filePath, new Uint8Array(initialBuf));

    const reader = new ParquetTableReader(filePath, 100);
    const page = await reader.readPage({ offset: 0, limit: 10 });
    assert.equal(page.editable, true);

    await reader.editCell(1, 'label', 'beta-edited');
    await reader.editCell(1, 'score', '9.5');
    await assert.rejects(() => reader.editCell(0, 'id', 'not-a-number'));

    const savedBytes = await reader.serialize();
    await fs.promises.writeFile(filePath, savedBytes);

    const reloaded = new ParquetTableReader(filePath, 100);
    const check = await reloaded.readPage({ offset: 0, limit: 10 });
    assert.equal(check.totalRows, 3);
    assert.equal(check.rows[1].cells[1], 'beta-edited');
    assert.equal(check.rows[1].cells[2], 9.5);

    // Truncated preview must disable editing and refuse overwrite
    const truncated = new ParquetTableReader(filePath, 2);
    const truncPage = await truncated.readPage({ offset: 0, limit: 10 });
    assert.equal(truncPage.truncated, true);
    assert.equal(truncPage.editable, false);
    await assert.rejects(() => truncated.editCell(0, 'label', 'fail'));

    const doc = await parseParquetToDocument(
      savedBytes.buffer.slice(savedBytes.byteOffset, savedBytes.byteOffset + savedBytes.byteLength) as ArrayBuffer,
      { id: 'x', name: 'x.parquet', path: 'x.parquet', maxPreviewRows: 2 },
    );
    assert.equal(doc.readonly, true);
    assert.throws(() => exportDocumentToParquet(doc));
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});
