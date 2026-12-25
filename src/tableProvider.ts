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
    const maxPreviewRows = config.get<number>('maxParquetPreviewRows', 50000);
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
            pageSize: config.get<number>('defaultPageSize', 100),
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
            const payload = await document.reader.getColumnValues(raw.column, raw.search ?? '', 200);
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
    <header id="toolbar">
      <div class="toolbar-group">
        <input id="search" type="search" placeholder="Search all columns..." aria-label="Search all columns" />
        <button id="toggleFilters" type="button" title="Toggle per-column filter row">Filters</button>
        <button id="clearFilters" type="button" title="Clear search and column filters" hidden>Clear</button>
        <button id="toggleSticky" type="button" title="Freeze first column while scrolling">Freeze Col 1</button>
        <select id="rowHeightSelect" aria-label="Row height" title="Default row height">
          <option value="22">Compact (22px)</option>
          <option value="26" selected>Default (26px)</option>
          <option value="34">Medium (34px)</option>
          <option value="48">Tall (48px)</option>
        </select>
      </div>
      <div class="toolbar-group">
        <button id="addRowBtn" type="button" title="Append a new empty row">+ Row</button>
        <button id="deleteRowBtn" type="button" title="Delete the selected row" disabled>Delete Row</button>
        <button id="saveBtn" type="button" title="Save changes to disk (Ctrl+S)" disabled>Save</button>
        <button id="refreshBtn" type="button" title="Reload file from disk">Refresh</button>
        <button id="schemaBtn" type="button" title="Toggle schema and Parquet metadata drawer">Schema</button>
        <button id="exportBtn" type="button" title="Export current view to CSV">Export CSV</button>
        <button id="openTextBtn" type="button" title="Open file in standard text editor">Open as Text</button>
      </div>
    </header>

    <div id="formulaBar" aria-label="Active cell formula bar">
      <div id="cellRefBox" title="Active cell reference">—</div>
      <div class="fx-badge" aria-hidden="true">fx</div>
      <input id="formulaInput" type="text" placeholder="Select a cell to view or edit its value..." aria-label="Active cell value" disabled />
    </div>

    <div id="noticeBar" class="notice-bar" hidden></div>

    <main id="workspace">
      <section id="gridRegion">
        <div id="loadingState" class="state-banner">Loading dataset…</div>
        <div id="errorState" class="state-banner error-banner" hidden></div>
        <div id="gridWrap" hidden>
          <table id="grid"></table>
        </div>
        <div id="pagerBar" hidden>
          <div class="pager-group">
            <span id="rangeInfo">0–0 of 0</span>
          </div>
          <div class="pager-group">
            <label for="pageSizeSelect" class="sr-only">Rows per page</label>
            <select id="pageSizeSelect" aria-label="Rows per page">
              <option value="50">50 rows</option>
              <option value="100" selected>100 rows</option>
              <option value="250">250 rows</option>
              <option value="500">500 rows</option>
            </select>
            <button id="prevBtn" type="button">Prev</button>
            <span class="page-jump">
              Page
              <input id="pageInput" type="number" min="1" value="1" aria-label="Current page" />
              / <span id="totalPages">1</span>
            </span>
            <button id="nextBtn" type="button">Next</button>
          </div>
        </div>
      </section>

      <aside id="schemaDrawer" aria-label="Schema and metadata" hidden>
        <div class="drawer-header">
          <span>Schema &amp; Metadata</span>
          <button id="closeSchemaBtn" type="button" aria-label="Close schema drawer">×</button>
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
      <div id="statusRight"></div>
    </footer>

    <div id="filterPopover" role="dialog" aria-label="Column filter" hidden>
      <div class="fp-header">
        <span id="fpTitle">Filter column</span>
        <button id="fpCloseBtn" type="button" aria-label="Close filter">×</button>
      </div>
      <div class="fp-sort-actions">
        <button id="fpSortAsc" type="button">▲ Sort Ascending</button>
        <button id="fpSortDesc" type="button">▼ Sort Descending</button>
        <button id="fpSortClear" type="button">Clear Sort</button>
      </div>
      <div class="fp-section">
        <label class="fp-label" for="fpConditionInput">Condition (e.g. &gt;100, null, text)</label>
        <input id="fpConditionInput" type="text" placeholder="Filter by condition or text..." />
      </div>
      <div class="fp-section fp-values-section">
        <input id="fpValueSearch" type="search" placeholder="Search values..." aria-label="Search unique values" />
        <div class="fp-select-actions">
          <button id="fpSelectAll" type="button">Select All</button>
          <button id="fpSelectNone" type="button">Clear All</button>
          <span id="fpValueMeta" class="fp-meta"></span>
        </div>
        <div id="fpValueList" class="fp-value-list"></div>
      </div>
      <div class="fp-footer">
        <button id="fpResetBtn" type="button">Clear Filter</button>
        <button id="fpApplyBtn" type="button" class="primary">Apply</button>
      </div>
    </div>

    <div id="toast" role="status" aria-live="polite" hidden></div>

    <script nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
  }
}
