import * as vscode from 'vscode';
import { TrainingLogWatcher } from './logWatcher';
import { getWebviewHtml } from './webview';

let currentPanel: vscode.WebviewPanel | undefined;
let currentWatcher: TrainingLogWatcher | undefined;
let panelDisposables: vscode.Disposable[] = [];

function disposePanelResources(): void {
    currentWatcher?.dispose();
    currentWatcher = undefined;
    for (const d of panelDisposables) {
        d.dispose();
    }
    panelDisposables = [];
    currentPanel = undefined;
}

export function activate(context: vscode.ExtensionContext): void {
    const disposable = vscode.commands.registerCommand('mlTrainingMonitor.open', () => {
        if (currentPanel) {
            currentPanel.reveal(vscode.ViewColumn.Beside);
            return;
        }

        const config = vscode.workspace.getConfiguration('mlTrainingMonitor');
        const logDir =
            config.get<string>('logDir')?.trim() || TrainingLogWatcher.getDefaultLogDir();
        const glob = config.get<string>('glob') || '**/.system_generated/tasks/*.log';

        currentPanel = vscode.window.createWebviewPanel(
            'mlTrainingLiveMonitor',
            'ML Training Live Monitor',
            vscode.ViewColumn.Beside,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        currentWatcher = new TrainingLogWatcher(logDir, glob);
        panelDisposables.push(
            currentWatcher.onLogChunk((chunk) => {
                currentPanel?.webview.postMessage({
                    type: 'logChunk',
                    ...chunk
                });
            })
        );

        let started = false;
        panelDisposables.push(
            currentPanel.webview.onDidReceiveMessage((message) => {
                if (message?.type === 'ready' && !started) {
                    started = true;
                    currentWatcher?.start();
                }
            })
        );

        panelDisposables.push(
            currentPanel.onDidDispose(() => {
                disposePanelResources();
            })
        );

        currentPanel.webview.html = getWebviewHtml(logDir);
    });

    context.subscriptions.push(disposable);
}

export function deactivate(): void {
    disposePanelResources();
}
