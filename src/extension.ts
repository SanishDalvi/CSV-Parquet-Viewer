import * as vscode from 'vscode';
import { TableEditorProvider } from './tableProvider';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(TableEditorProvider.register(context));

  context.subscriptions.push(
    vscode.commands.registerCommand('parquetCsvViewer.openWith', async (uri?: vscode.Uri) => {
      const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!targetUri) {
        vscode.window.showInformationMessage('Select a CSV, TSV, or Parquet file to open in Sheet Viewer.');
        return;
      }
      await vscode.commands.executeCommand(
        'vscode.openWith',
        targetUri,
        TableEditorProvider.viewType,
      );
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('parquetCsvViewer.openAsText', async (uri?: vscode.Uri) => {
      const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!targetUri) {
        vscode.window.showInformationMessage('No active file to open as text.');
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', targetUri, 'default');
    }),
  );
}

export function deactivate(): void {}

