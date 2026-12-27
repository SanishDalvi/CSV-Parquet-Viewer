import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { CsvTableReader } from './readers/csvReader';
import { ParquetTableReader } from './readers/parquetReader';
import type {
  ColumnFilters,
  ColumnValueFilters,
  FileFormat,
  PageRequest,
  SortConfig,
  TableReader,
} from './readers/types';

type WebviewMessage =
  | { type: 'ready' }
  | {
      type: 'requestPage';
      requestId: number;
      offset: number;
      limit: number;
      search?: string;
      columnFilters?: ColumnFilters;
      columnValueFilters?: ColumnValueFilters;
      sort?: SortConfig | null;
    }
  | {
      type: 'refresh';
      requestId: number;
      offset: number;
      limit: number;
      search?: string;
      columnFilters?: ColumnFilters;
      columnValueFilters?: ColumnValueFilters;
      sort?: SortConfig | null;
    }
  | {
      type: 'getColumnValues';
      requestId: number;
      column: string;
      search?: string;
    }
  | {
      type: 'getColumnProfile';
      requestId: number;
      column: string;
    }
  | {
      type: 'getDescribeTable';
      requestId: number;
    }
  | {
      type: 'runSql';
      requestId: number;
      sql: string;
    }
  | {
      type: 'exportSqlCsv';
      columns: string[];
      rows: Array<Array<string | number | boolean | null>>;
      suggestedSuffix?: string;
    }
  | {
      type: 'editCell';
      sourceIndex: number;
      column: string;
      value: string;
    }
  | { type: 'addRow' }
  | {
      type: 'deleteRow';
      sourceIndex: number;
    }
  | { type: 'save' }
  | {
      type: 'exportCsv';
      search?: string;
      columnFilters?: ColumnFilters;
      columnValueFilters?: ColumnValueFilters;
      sort?: SortConfig | null;
    }
  | { type: 'openAsText' };

class TableDocument implements vscode.CustomDocument {
  constructor(
    public readonly uri: vscode.Uri,
    public readonly reader: TableReader,
  ) {}

  dispose(): void {
    this.reader.dispose();
  }
}

export class TableEditorProvider implements vscode.CustomEditorProvider<TableDocument> {
  public static readonly viewType = 'parquetCsvViewer.tableEditor';

  private readonly _onDidChangeCustomDocument = new vscode.EventEmitter<
    vscode.CustomDocumentEditEvent<TableDocument>
  >();
  public readonly onDidChangeCustomDocument = this._onDidChangeCustomDocument.event;

  private readonly panels = new Map<string, Set<vscode.WebviewPanel>>();

  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    return vscode.window.registerCustomEditorProvider(
      TableEditorProvider.viewType,
      new TableEditorProvider(context),
      {
        webviewOptions: {
          retainContextWhenHidden: true,
        },
        supportsMultipleEditorsPerDocument: false,
      },
    );
  }

  constructor(private readonly context: vscode.ExtensionContext) {}

  private notifyPanels(uri: vscode.Uri, message: unknown): void {
    const set = this.panels.get(uri.toString());
    if (!set) return;
    for (const panel of set) {
      void panel.webview.postMessage(message);
    }
  }

  async openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
  ): Promise<TableDocument> {
    if (uri.scheme !== 'file') {
      throw new Error(
        `Unsupported URI scheme "${uri.scheme}". Only local files are currently supported.`,
      );
    }

    const config = vscode.workspace.getConfiguration('parquetCsvViewer');
    // Default 0 = load ALL rows (no artificial 50k cap)
    const maxPreviewRows = config.get<number>('maxParquetPreviewRows', 0);
    const ext = path.extname(uri.fsPath).toLowerCase();

    const reader: TableReader =
      ext === '.parquet'
        ? new ParquetTableReader(uri.fsPath, maxPreviewRows)
        : new CsvTableReader(uri.fsPath);

    return new TableDocument(uri, reader);
  }

  async saveCustomDocument(
    document: TableDocument,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    if (cancellation.isCancellationRequested) return;
    const bytes = await document.reader.serialize();
    await vscode.workspace.fs.writeFile(document.uri, bytes);
    document.reader.markSaved(bytes.byteLength);
    this.notifyPanels(document.uri, { type: 'saved' });
  }

  async saveCustomDocumentAs(
    document: TableDocument,
    destination: vscode.Uri,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    if (cancellation.isCancellationRequested) return;
    const ext = path.extname(destination.fsPath).toLowerCase();
    const formatOverride: FileFormat | undefined =
      ext === '.csv' ? 'csv' : ext === '.tsv' ? 'tsv' : ext === '.parquet' ? 'parquet' : undefined;
    const bytes = await document.reader.serialize(formatOverride);
    await vscode.workspace.fs.writeFile(destination, bytes);
    if (destination.toString() === document.uri.toString()) {
      document.reader.markSaved(bytes.byteLength);
      this.notifyPanels(document.uri, { type: 'saved' });
    }
  }

  async revertCustomDocument(
    document: TableDocument,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    if (cancellation.isCancellationRequested) return;
    document.reader.dispose();
    await document.reader.ensureReady();
    this.notifyPanels(document.uri, { type: 'documentChanged', toast: 'Reverted to saved file' });
  }

  async backupCustomDocument(
    document: TableDocument,
    context: vscode.CustomDocumentBackupContext,
    cancellation: vscode.CancellationToken,
  ): Promise<vscode.CustomDocumentBackup> {
    if (!cancellation.isCancellationRequested && document.reader.isEditable()) {
      const bytes = await document.reader.serialize();
      await vscode.workspace.fs.writeFile(context.destination, bytes);
    }
    return {
      id: context.destination.toString(),
      delete: async () => {
        try {
          await vscode.workspace.fs.delete(context.destination);
        } catch {
          // Ignore missing backup file
        }
      },
    };
  }

  async resolveCustomEditor(
    document: TableDocument,
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    const key = document.uri.toString();
    let set = this.panels.get(key);
    if (!set) {
      set = new Set();
      this.panels.set(key, set);
    }
    set.add(panel);

    const webview = panel.webview;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview')],
    };

    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview', 'main.js'),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview', 'styles.css'),
    );
    const nonce = crypto.randomBytes(16).toString('hex');

    webview.html = this.getHtml(
      webview.cspSource,
      scriptUri,
      styleUri,
      nonce,
      path.basename(document.uri.fsPath),
    );

    const sendPage = async (msg: {
      requestId: number;
      offset: number;
      limit: number;
      search?: string;
      columnFilters?: ColumnFilters;
      columnValueFilters?: ColumnValueFilters;
      sort?: SortConfig | null;
    }) => {
      try {
        const req: PageRequest = {
          offset: msg.offset,
          limit: msg.limit,
          search: msg.search,
          columnFilters: msg.columnFilters,
          columnValueFilters: msg.columnValueFilters,
          sort: msg.sort,
        };
        const data = await document.reader.readPage(req);
        await webview.postMessage({
          type: 'pageData',
          requestId: msg.requestId,
          data,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await webview.postMessage({
          type: 'error',
          message,
        });
      }
    };

    const subscription = webview.onDidReceiveMessage(async (raw: WebviewMessage) => {
      switch (raw.type) {
        case 'ready': {
          const config = vscode.workspace.getConfiguration('parquetCsvViewer');
          await webview.postMessage({
            type: 'init',
            fileName: path.basename(document.uri.fsPath),
            stickyFirstColumn: config.get<boolean>('stickyFirstColumn', true),
          });
          break;
        }
        case 'requestPage': {
          await sendPage(raw);
          break;
        }
        case 'getColumnValues': {
          try {
            const payload = await document.reader.getColumnValues(raw.column, raw.search ?? '', 250);
            await webview.postMessage({
              type: 'columnValues',
              requestId: raw.requestId,
              data: payload,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await webview.postMessage({ type: 'editError', message });
          }
          break;
        }
        case 'getColumnProfile': {
          try {
            const profile = await document.reader.getColumnProfile(raw.column);
            await webview.postMessage({
              type: 'columnProfile',
              requestId: raw.requestId,
              data: profile,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await webview.postMessage({ type: 'editError', message });
          }
          break;
        }
        case 'getDescribeTable': {
          try {
            const summary = await document.reader.getDescribeTable();
            await webview.postMessage({
              type: 'describeTable',
              requestId: raw.requestId,
              data: summary,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await webview.postMessage({ type: 'editError', message });
          }
          break;
        }
        case 'runSql': {
          try {
            const result = await document.reader.runSql(raw.sql);
            await webview.postMessage({
              type: 'sqlResult',
              requestId: raw.requestId,
              data: result,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await webview.postMessage({
              type: 'sqlError',
              requestId: raw.requestId,
              message,
            });
          }
          break;
        }
        case 'exportSqlCsv': {
          try {
            const baseName = path.basename(document.uri.fsPath, path.extname(document.uri.fsPath));
            const suffix = raw.suggestedSuffix ?? 'query';
            const defaultUri = vscode.Uri.file(
              path.join(path.dirname(document.uri.fsPath), `${baseName}-${suffix}.csv`),
            );
            const target = await vscode.window.showSaveDialog({
              defaultUri,
              filters: { 'CSV files': ['csv'] },
              saveLabel: 'Export CSV',
            });
            if (!target) return;
            const esc = (v: string | number | boolean | null): string => {
              if (v === null || v === undefined) return '';
              const s = String(v);
              return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
            };
            const csv = [
              raw.columns.map(esc).join(','),
              ...raw.rows.map((r) => r.map(esc).join(',')),
            ].join('\n');
            await vscode.workspace.fs.writeFile(target, Buffer.from(csv, 'utf8'));
            vscode.window.showInformationMessage(`Exported CSV to ${path.basename(target.fsPath)}.`);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            vscode.window.showErrorMessage(`Failed to export CSV: ${message}`);
          }
          break;
        }
        case 'refresh': {
          if (document.reader.getDirtyCount() > 0) {
            const answer = await vscode.window.showWarningMessage(
              'You have unsaved edits. Reload from disk and discard them?',
              { modal: true },
              'Discard & Reload',
            );
            if (answer !== 'Discard & Reload') {
              return;
            }
          }
          document.reader.dispose();
          await sendPage(raw);
          break;
        }
        case 'editCell': {
          try {
            const result = await document.reader.editCell(
              raw.sourceIndex,
              raw.column,
              raw.value,
            );
            if (!result.changed) {
              return;
            }
            this._onDidChangeCustomDocument.fire({
              document,
              label: `Edit ${raw.column}`,
              undo: async () => {
                document.reader.setCellValue(raw.sourceIndex, raw.column, result.previousValue);
                this.notifyPanels(document.uri, { type: 'documentChanged' });
              },
              redo: async () => {
                document.reader.setCellValue(raw.sourceIndex, raw.column, result.newValue);
                this.notifyPanels(document.uri, { type: 'documentChanged' });
              },
            });
            this.notifyPanels(document.uri, { type: 'documentChanged' });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await webview.postMessage({ type: 'editError', message });
          }
          break;
        }
        case 'addRow': {
          try {
            const { sourceIndex, row } = await document.reader.addRow();
            this._onDidChangeCustomDocument.fire({
              document,
              label: 'Add Row',
              undo: async () => {
                await document.reader.deleteRow(sourceIndex);
                this.notifyPanels(document.uri, { type: 'documentChanged' });
              },
              redo: async () => {
                document.reader.insertRow(sourceIndex, row);
                this.notifyPanels(document.uri, { type: 'documentChanged' });
              },
            });
            this.notifyPanels(document.uri, {
              type: 'rowAdded',
              sourceIndex,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await webview.postMessage({ type: 'editError', message });
          }
          break;
        }
        case 'deleteRow': {
          try {
            const removed = await document.reader.deleteRow(raw.sourceIndex);
            this._onDidChangeCustomDocument.fire({
              document,
              label: 'Delete Row',
              undo: async () => {
                document.reader.insertRow(raw.sourceIndex, removed);
                this.notifyPanels(document.uri, { type: 'documentChanged' });
              },
              redo: async () => {
                await document.reader.deleteRow(raw.sourceIndex);
                this.notifyPanels(document.uri, { type: 'documentChanged' });
              },
            });
            this.notifyPanels(document.uri, {
              type: 'documentChanged',
              toast: `Deleted row ${raw.sourceIndex + 1} (Ctrl+Z to undo)`,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await webview.postMessage({ type: 'editError', message });
          }
          break;
        }
        case 'save': {
          try {
            await vscode.commands.executeCommand('workbench.action.files.save');
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            vscode.window.showErrorMessage(`Failed to save file: ${message}`);
          }
          break;
        }
        case 'exportCsv': {
          try {
            const hasFilter =
              Boolean(raw.search?.trim()) ||
              Object.values(raw.columnFilters ?? {}).some((v) => v.trim().length > 0) ||
              Object.keys(raw.columnValueFilters ?? {}).length > 0;
            const baseName = path.basename(document.uri.fsPath, path.extname(document.uri.fsPath));
            const suggestedName = hasFilter ? `${baseName}-filtered.csv` : `${baseName}.csv`;
            const defaultUri = vscode.Uri.file(
              path.join(path.dirname(document.uri.fsPath), suggestedName),
            );
            const target = await vscode.window.showSaveDialog({
              defaultUri,
              filters: { 'CSV files': ['csv'] },
              saveLabel: 'Export CSV',
            });
            if (!target) {
              return;
            }
            const csv = await document.reader.exportCsv({
              search: raw.search,
              columnFilters: raw.columnFilters,
              columnValueFilters: raw.columnValueFilters,
              sort: raw.sort,
            });
            await vscode.workspace.fs.writeFile(target, Buffer.from(csv, 'utf8'));
            vscode.window.showInformationMessage(`Exported CSV to ${path.basename(target.fsPath)}.`);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            vscode.window.showErrorMessage(`Failed to export CSV: ${message}`);
          }
          break;
        }
        case 'openAsText': {
          await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
          break;
        }
      }
    });

    panel.onDidDispose(() => {
      subscription.dispose();
      const panelsForDoc = this.panels.get(key);
      if (panelsForDoc) {
        panelsForDoc.delete(panel);
        if (panelsForDoc.size === 0) {
          this.panels.delete(key);
        }
      }
    });
  }

  private getHtml(
    cspSource: string,
    scriptUri: vscode.Uri,
    styleUri: vscode.Uri,
    nonce: string,
    title: string,
  ): string {
    const safeTitle = title
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';"
    />
    <link href="${styleUri}" rel="stylesheet" />
    <title>${safeTitle}</title>
  </head>
  <body>
    <header id="appHeader">
      <!-- Primary Ribbon -->
      <div class="header-top">
        <div class="file-identity">
          <span id="formatBadge" class="format-badge">DATA</span>
          <span id="fileNameLabel" class="file-name">${safeTitle}</span>
          <span id="dimsPill" class="dims-pill">Loading…</span>
        </div>

        <nav class="mode-switch" role="tablist" aria-label="Workspace view">
          <button id="modeGridBtn" type="button" class="mode-tab active" role="tab" aria-selected="true">
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3zm1 3h3V3H3v3zm4 0h6V3H7v3zM3 7v3h3V7H3zm4 0v3h6V7H7zm-4 4v2h3v-2H3zm4 0v2h6v-2H7z"/></svg>
            <span>Sheet</span>
          </button>
          <button id="modeSqlBtn" type="button" class="mode-tab" role="tab" aria-selected="false">
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M8 2C4.7 2 2 3.1 2 4.5v7C2 12.9 4.7 14 8 14s6-1.1 6-2.5v-7C14 3.1 11.3 2 8 2zm0 1.2c2.7 0 4.8.8 4.8 1.3S10.7 5.8 8 5.8 3.2 5 3.2 4.5 5.3 3.2 8 3.2zm4.8 8.3c0 .5-2.1 1.3-4.8 1.3s-4.8-.8-4.8-1.3v-2c1.2.6 3 .9 4.8.9s3.6-.3 4.8-.9v2zm0-3.5c0 .5-2.1 1.3-4.8 1.3S3.2 8.5 3.2 8V6c1.2.6 3 .9 4.8.9s3.6-.3 4.8-.9v2z"/></svg>
            <span>SQL</span>
          </button>
          <button id="modeDescribeBtn" type="button" class="mode-tab" role="tab" aria-selected="false">
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M2 13h12v1H2v-1zm1-4h2v3H3V9zm4-4h2v7H7V5zm4-2h2v9h-2V3z"/></svg>
            <span>Describe</span>
          </button>
        </nav>

        <div class="header-actions">
          <button id="saveBtn" type="button" class="btn-save" title="Save changes to disk (Ctrl+S)" disabled>
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M13.3 4.3l-1.6-1.6A1 1 0 0 0 11 2.4H3.4A1 1 0 0 0 2.4 3.4v9.2a1 1 0 0 0 1 1h9.2a1 1 0 0 0 1-1V5a1 1 0 0 0-.3-.7zM5 3.6h4.8v2.6H5V3.6zm6.4 8.8H4.6V8.8h6.8v3.6z"/></svg>
            <span id="saveBtnLabel">Save</span>
          </button>
          <button id="exportBtn" type="button" class="btn-ghost" title="Export current view to CSV">
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M8.5 2v6.6l2.1-2.1.8.8L8 10.7 4.6 7.3l.8-.8 2.1 2.1V2h1zM3 12.2h10v1.2H3v-1.2z"/></svg>
            <span>Export</span>
          </button>
          <button id="schemaBtn" type="button" class="btn-ghost" title="Toggle Schema &amp; Parquet Metadata drawer">
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M2 3h12v10H2V3zm1 1v8h6V4H3zm7 0v8h3V4h-3z"/></svg>
            <span>Schema</span>
          </button>
          <button id="openTextBtn" type="button" class="btn-ghost" title="Open file in standard text editor">
            <span>Raw</span>
          </button>
        </div>
      </div>

      <!-- Secondary Tool Strip -->
      <div class="header-tools" id="sheetTools">
        <div class="search-wrap">
          <svg class="search-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M10.7 9.8a5 5 0 1 0-.9.9l3.1 3.1.9-.9-3.1-3.1zM6.5 10.3a3.8 3.8 0 1 1 0-7.6 3.8 3.8 0 0 1 0 7.6z"/></svg>
          <input id="search" type="search" placeholder="Search all rows &amp; columns…" aria-label="Search all rows and columns" />
        </div>

        <div class="tool-divider"></div>

        <button id="toggleFilters" type="button" class="tool-btn" title="Toggle inline per-column filter row">
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M1.5 2.5h13l-5 5.6v4.6l-3-1.5V8.1l-5-5.6z"/></svg>
          <span>Filter Row</span>
        </button>
        <button id="clearFilters" type="button" class="tool-btn btn-accent-text" title="Clear all active search and column filters" hidden>
          <span>Clear Filters</span>
        </button>
        <button id="toggleSticky" type="button" class="tool-btn" title="Freeze first column while scrolling horizontally">
          <span>Freeze Col 1</span>
        </button>

        <label class="tool-select-wrap" title="Default row height">
          <span>Height</span>
          <select id="rowHeightSelect" aria-label="Row height">
            <option value="22">22px</option>
            <option value="28" selected>28px</option>
            <option value="36">36px</option>
            <option value="50">50px</option>
          </select>
        </label>

        <div class="tool-divider"></div>

        <button id="addRowBtn" type="button" class="tool-btn" title="Append a new empty row">
          <span>+ Row</span>
        </button>
        <button id="deleteRowBtn" type="button" class="tool-btn btn-danger-hover" title="Delete selected row" disabled>
          <span>Delete Row</span>
        </button>
        <button id="refreshBtn" type="button" class="tool-btn" title="Reload file from disk">
          <span>Refresh</span>
        </button>

        <div class="jump-wrap" title="Jump directly to any row number">
          <span>Row</span>
          <input id="jumpRowInput" type="number" min="1" placeholder="1" aria-label="Jump to row number" />
        </div>
      </div>
    </header>

    <!-- SQL Query Console -->
    <div id="sqlPanel" hidden aria-label="Client-side SQL query console">
      <div class="sql-bar-top">
        <div class="sql-chips" id="sqlChips"></div>
        <div class="sql-actions">
          <span id="sqlMeta" class="sql-meta"></span>
          <button id="sqlResetBtn" type="button" class="tool-btn" hidden title="Return to full editable sheet">Back to Sheet</button>
          <button id="sqlRunBtn" type="button" class="btn-primary" title="Run SQL query (Ctrl+Enter)">Run Query</button>
        </div>
      </div>
      <textarea id="sqlInput" rows="2" spellcheck="false" placeholder="SELECT * FROM data WHERE … (Ctrl+Enter to run)"></textarea>
      <div id="sqlError" class="sql-error" hidden></div>
    </div>

    <!-- Excel Formula Bar -->
    <div id="formulaBar" aria-label="Active cell formula bar">
      <div id="cellRefBox" title="Active cell reference">—</div>
      <div class="fx-badge" aria-hidden="true">fx</div>
      <input id="formulaInput" type="text" placeholder="Select a cell to view or edit its value…" aria-label="Active cell value" disabled />
    </div>

    <div id="noticeBar" class="notice-bar" hidden></div>

    <main id="workspace">
      <section id="gridRegion">
        <div id="loadingState" class="state-banner">
          <div class="spinner" aria-hidden="true"></div>
          <div>Loading dataset…</div>
        </div>
        <div id="errorState" class="state-banner error-banner" hidden></div>

        <!-- Continuous Virtual-Scrolled Spreadsheet -->
        <div id="gridWrap" hidden>
          <table id="grid"></table>
        </div>

        <!-- pandas-style df.describe() Dashboard -->
        <div id="describeView" hidden>
          <div class="desc-header">
            <div>
              <h2 class="desc-title">Dataset Summary <span class="desc-code">df.describe(include='all')</span></h2>
              <p class="desc-sub" id="describeMeta">Summary statistics across every column</p>
            </div>
            <div class="desc-actions">
              <button id="descCopyMdBtn" type="button" class="tool-btn">Copy Markdown</button>
              <button id="descExportBtn" type="button" class="tool-btn">Export CSV</button>
              <button id="descBackBtn" type="button" class="btn-primary">Back to Sheet</button>
            </div>
          </div>
          <div id="describeCards" class="desc-cards"></div>
          <div class="desc-table-wrap">
            <table id="describeTable"></table>
          </div>
        </div>
      </section>

      <aside id="schemaDrawer" aria-label="Schema and metadata" hidden>
        <div class="drawer-header">
          <span>Schema &amp; Metadata</span>
          <button id="closeSchemaBtn" type="button" class="icon-close-btn" aria-label="Close schema drawer">×</button>
        </div>
        <div id="drawerSummary" class="drawer-summary"></div>
        <div id="drawerTabs" class="drawer-tabs" hidden>
          <button id="tabColumns" type="button" class="tab-btn active">Columns</button>
          <button id="tabRowGroups" type="button" class="tab-btn">Row Groups</button>
        </div>
        <div id="drawerBody" class="drawer-body"></div>
      </aside>
    </main>

    <footer id="statusBar">
      <div id="statusLeft">Ready</div>
      <div id="statusCenter"></div>
      <div id="statusRight"></div>
    </footer>

    <!-- Excel AutoFilter Popover -->
    <div id="filterPopover" role="dialog" aria-label="Column filter" hidden>
      <div class="fp-header">
        <span id="fpTitle">Filter column</span>
        <button id="fpCloseBtn" type="button" class="icon-close-btn" aria-label="Close filter">×</button>
      </div>
      <div class="fp-sort-actions">
        <button id="fpSortAsc" type="button">▲ Asc</button>
        <button id="fpSortDesc" type="button">▼ Desc</button>
        <button id="fpSortClear" type="button">Clear</button>
      </div>
      <div class="fp-section">
        <label class="fp-label" for="fpConditionInput">Condition (e.g. &gt;100, null, text)</label>
        <input id="fpConditionInput" type="text" placeholder="Filter by condition or text…" />
      </div>
      <div class="fp-section fp-values-section">
        <input id="fpValueSearch" type="search" placeholder="Search values…" aria-label="Search unique values" />
        <div class="fp-select-actions">
          <button id="fpSelectAll" type="button">Select All</button>
          <button id="fpSelectNone" type="button">Clear All</button>
          <span id="fpValueMeta" class="fp-meta"></span>
        </div>
        <div id="fpValueList" class="fp-value-list"></div>
      </div>
      <div class="fp-footer">
        <button id="fpResetBtn" type="button">Clear Filter</button>
        <button id="fpApplyBtn" type="button" class="btn-primary">Apply</button>
      </div>
    </div>

    <div id="toast" role="status" aria-live="polite" hidden></div>

    <script nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
  }
}
