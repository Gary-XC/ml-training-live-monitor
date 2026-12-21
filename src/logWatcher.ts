import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

export interface MetricPoint {
    step: number;
    epoch?: number;
    loss?: number;
    valLoss?: number;
    acc?: number;
    lr?: number;
    raw: string;
}

export interface LogChunkEvent {
    filePath: string;
    fileName: string;
    lines: string[];
    metrics: MetricPoint[];
}

export class TrainingLogWatcher implements vscode.Disposable {
    private watcher: vscode.FileSystemWatcher | undefined;
    private pollTimer: NodeJS.Timeout | undefined;
    private fileOffsets = new Map<string, number>();
    private stepCounter = 0;

    private readonly onLogChunkEmitter = new vscode.EventEmitter<LogChunkEvent>();
    public readonly onLogChunk = this.onLogChunkEmitter.event;

    constructor(private readonly logDir: string, private readonly glob: string) { }

    public start(): void {
        const baseUri = vscode.Uri.file(this.logDir);
        const pattern = new vscode.RelativePattern(baseUri, this.glob);

        this.watcher = vscode.workspace.createFileSystemWatcher(pattern, false, false, true);
        this.watcher.onDidCreate((uri) => this.readNewBytes(uri.fsPath));
        this.watcher.onDidChange((uri) => this.readNewBytes(uri.fsPath));

        // Seed with the most recently modified existing log file if present
        const latest = this.findLatestLog(this.logDir);
        if (latest) {
            this.readNewBytes(latest, 32 * 1024); // read last 32KB on initial open
        }

        // Fallback poll (some OS/filesystems coalesce append events on background processes)
        let pollTicks = 0;
        this.pollTimer = setInterval(() => {
            pollTicks += 1;
            if (pollTicks % 3 === 0) {
                const newest = this.findLatestLog(this.logDir);
                if (newest && !this.fileOffsets.has(newest)) {
                    this.readNewBytes(newest);
                }
            }
            for (const filePath of this.fileOffsets.keys()) {
                this.readNewBytes(filePath);
            }
        }, 1000);
    }

    public static getDefaultLogDir(): string {
        return path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    }

    private readNewBytes(filePath: string, maxInitialTailBytes?: number): void {
        let stat: fs.Stats;
        try {
            stat = fs.statSync(filePath);
        } catch {
            return;
        }

        const prevOffset = this.fileOffsets.get(filePath);
        let start =
            prevOffset !== undefined
                ? prevOffset
                : maxInitialTailBytes !== undefined
                    ? Math.max(0, stat.size - maxInitialTailBytes)
                    : 0;
        if (stat.size < start) {
            // File was truncated/rotated
            start = 0;
        }
        if (stat.size === start) {
            if (prevOffset === undefined) {
                this.fileOffsets.set(filePath, stat.size);
            }
            return;
        }

        const length = stat.size - start;
        const buffer = Buffer.alloc(length);
        let fd: number | undefined;
        try {
            fd = fs.openSync(filePath, 'r');
            fs.readSync(fd, buffer, 0, length, start);
        } catch {
            return;
        } finally {
            if (fd !== undefined) {
                fs.closeSync(fd);
            }
        }

        this.fileOffsets.set(filePath, stat.size);

        const text = buffer.toString('utf8');
        // Split on \n or \r so tqdm progress bars update cleanly
        const lines = text
            .split(/\r?\n|\r/)
            .map((l) => l.replace(/\x1b\[[0-9;]*m/g, '')) // strip ANSI colors
            .filter((l) => l.trim().length > 0);

        if (lines.length === 0) {
            return;
        }

        const metrics: MetricPoint[] = [];
        for (const line of lines) {
            const m = this.parseMetrics(line);
            if (m) {
                metrics.push(m);
            }
        }

        this.onLogChunkEmitter.fire({
            filePath,
            fileName: path.basename(filePath),
            lines,
            metrics
        });
    }

    private parseMetrics(line: string): MetricPoint | null {
        const epochMatch = line.match(/epoch[\s:=]+(\d+)(?:\s*\/\s*\d+)?/i);
        const valLossMatch = line.match(/val[_ ]?loss[\s:=]+([0-9]*\.?[0-9]+(?:e[-+]?\d+)?)/i);
        const lossMatch = line.match(/(?<!val[_ ]?)loss[\s:=]+([0-9]*\.?[0-9]+(?:e[-+]?\d+)?)/i);
        const accMatch = line.match(/(?:val[_ ]?)?acc(?:uracy)?[\s:=]+([0-9]*\.?[0-9]+)/i);
        const lrMatch = line.match(/(?<![a-z])(?:lr|learning[_ ]rate)[\s:=]+([0-9]*\.?[0-9]+(?:e[-+]?\d+)?)/i);

        if (!epochMatch && !lossMatch && !valLossMatch && !accMatch && !lrMatch) {
            return null;
        }

        this.stepCounter += 1;
        return {
            step: this.stepCounter,
            epoch: epochMatch ? Number(epochMatch[1]) : undefined,
            loss: lossMatch ? Number(lossMatch[1]) : undefined,
            valLoss: valLossMatch ? Number(valLossMatch[1]) : undefined,
            acc: accMatch ? Number(accMatch[1]) : undefined,
            lr: lrMatch ? Number(lrMatch[1]) : undefined,
            raw: line
        };
    }

    private findLatestLog(rootDir: string): string | undefined {
        if (!fs.existsSync(rootDir)) {
            return undefined;
        }
        let latestPath: string | undefined;
        let latestMtime = 0;

        const walk = (dir: string, depth: number) => {
            if (depth > 4) {
                return;
            }
            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(full, depth + 1);
                } else if (
                    entry.isFile() &&
                    entry.name.endsWith('.log') &&
                    (!this.glob.includes('.system_generated') || full.includes('.system_generated'))
                ) {
                    try {
                        const mtime = fs.statSync(full).mtimeMs;
                        if (mtime > latestMtime) {
                            latestMtime = mtime;
                            latestPath = full;
                        }
                    } catch {
                        // ignore unreadable files
                    }
                }
            }
        };

        walk(rootDir, 0);
        return latestPath;
    }

    public dispose(): void {
        this.watcher?.dispose();
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
        }
        this.onLogChunkEmitter.dispose();
    }
}