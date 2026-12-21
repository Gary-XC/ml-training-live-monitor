import * as vscode from 'vscode';
import { TrainingLogWatcher } from './logWatcher';
import { getWebviewHtml } from './webview';

let currentPanel: vscode.WebviewPanel | undefined;
let currentWatcher: TrainingLogWatcher | undefined;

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
        currentWatcher.onLogChunk((chunk) => {
            currentPanel?.webview.postMessage({
                type: 'logChunk',
                ...chunk
            });
        });

        let started = false;
        currentPanel.webview.onDidReceiveMessage(
            (message) => {
                if (message?.type === 'ready' && !started) {
                    started = true;
                    currentWatcher?.start();
                }
            },
            null,
            context.subscriptions
        );

        currentPanel.webview.html = getWebviewHtml(logDir);

        currentPanel.onDidDispose(
            () => {
                currentWatcher?.dispose();
                currentWatcher = undefined;
                currentPanel = undefined;
            },
            null,
            context.subscriptions
        );
    });

    context.subscriptions.push(disposable);
}

export function deactivate(): void {
    currentWatcher?.dispose();
}