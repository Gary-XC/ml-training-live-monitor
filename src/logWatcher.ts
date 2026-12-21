import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

const INITIAL_TAIL_BYTES = 32 * 1024; // 32 KB on initial panel open
const MAX_CHUNK_BYTES = 256 * 1024; // 256 KB max read per tick to avoid OOM/UI stalls
const MAX_TRACKED_FILES = 16; // LRU cap for polled files
const SKIP_DIRS = new Set([
    'node_modules',
    '.git',
    'venv',
    '.venv',
    '__pycache__',
    'dist',
    'build',
    'out',
    'chunks',
    'steps'
]);

export interface MetricPoint {
    step: number;
    epoch?: number;
    loss?: number;
    valLoss?: number;
    acc?: number;
    lr?: number;
}

export interface LogChunkEvent {
    filePath: string;
    fileName: string;
    lines: string[];
    metrics: MetricPoint[];
}

export class TrainingLogWatcher implements vscode.Disposable {
    private disposables: vscode.Disposable[] = [];
    private pollTimer: NodeJS.Timeout | undefined;
    private fileOffsets = new Map<string, number>();
    private stepCounter = 0;
    private started = false;
    private disposed = false;
    private scanInFlight = false;

    private readonly onLogChunkEmitter = new vscode.EventEmitter<LogChunkEvent>();
    public readonly onLogChunk = this.onLogChunkEmitter.event;

    constructor(private readonly logDir: string, private readonly glob: string) { }

    public start(): void {
        if (this.started || this.disposed) {
            return;
        }
        this.started = true;

        const baseUri = vscode.Uri.file(this.logDir);
        const pattern = new vscode.RelativePattern(baseUri, this.glob);

        const watcher = vscode.workspace.createFileSystemWatcher(pattern, false, false, true);
        this.disposables.push(
            watcher,
            watcher.onDidCreate((uri) => this.readNewBytes(uri.fsPath)),
            watcher.onDidChange((uri) => this.readNewBytes(uri.fsPath))
        );

        // Seed asynchronously with the most recently modified existing log file if present
        void this.discoverLatestLog(INITIAL_TAIL_BYTES);

        // Fallback poll (some OS/filesystems coalesce append events on background processes)
        let pollTicks = 0;
        this.pollTimer = setInterval(() => {
            if (this.disposed) {
                return;
            }
            pollTicks += 1;
            if (pollTicks % 5 === 0 && !this.scanInFlight) {
                void this.discoverLatestLog();
            }
            for (const filePath of [...this.fileOffsets.keys()]) {
                this.readNewBytes(filePath);
            }
        }, 1000);
    }

    public static getDefaultLogDir(): string {
        return path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    }

    private async discoverLatestLog(maxInitialTailBytes?: number): Promise<void> {
        if (this.scanInFlight || this.disposed) {
            return;
        }
        this.scanInFlight = true;
        try {
            const newest = await this.findLatestLog(this.logDir);
            if (!this.disposed && newest && !this.fileOffsets.has(newest)) {
                this.readNewBytes(newest, maxInitialTailBytes);
            }
        } finally {
            this.scanInFlight = false;
        }
    }

    private trackOffset(filePath: string, offset: number): void {
        // Refresh insertion order for LRU eviction
        this.fileOffsets.delete(filePath);
        this.fileOffsets.set(filePath, offset);
        while (this.fileOffsets.size > MAX_TRACKED_FILES) {
            const oldestKey = this.fileOffsets.keys().next().value;
            if (oldestKey !== undefined) {
                this.fileOffsets.delete(oldestKey);
            } else {
                break;
            }
        }
    }

    private readNewBytes(filePath: string, maxInitialTailBytes?: number): void {
        if (this.disposed) {
            return;
        }

        let stat: fs.Stats;
        try {
            stat = fs.statSync(filePath);
        } catch {
            // File was deleted or became inaccessible; stop polling it
            this.fileOffsets.delete(filePath);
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
        if (stat.size - start > MAX_CHUNK_BYTES) {
            // Cap single read to prevent large buffer allocations and UI freezes
            start = stat.size - MAX_CHUNK_BYTES;
        }
        if (stat.size === start) {
            if (prevOffset === undefined) {
                this.trackOffset(filePath, stat.size);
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

        this.trackOffset(filePath, stat.size);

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
            lr: lrMatch ? Number(lrMatch[1]) : undefined
        };
    }

    private async findLatestLog(rootDir: string): Promise<string | undefined> {
        let latestPath: string | undefined;
        let latestMtime = 0;
        const requireSystemGenerated = this.glob.includes('.system_generated');

        const walk = async (dir: string, depth: number): Promise<void> => {
            if (depth > 4 || this.disposed) {
                return;
            }
            let entries: fs.Dirent[];
            try {
                entries = await fs.promises.readdir(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                if (this.disposed) {
                    return;
                }
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (SKIP_DIRS.has(entry.name)) {
                        continue;
                    }
                    await walk(full, depth + 1);
                } else if (
                    entry.isFile() &&
                    entry.name.endsWith('.log') &&
                    (!requireSystemGenerated || full.includes('.system_generated'))
                ) {
                    try {
                        const stat = await fs.promises.stat(full);
                        if (stat.mtimeMs > latestMtime) {
                            latestMtime = stat.mtimeMs;
                            latestPath = full;
                        }
                    } catch {
                        // ignore unreadable files
                    }
                }
            }
        };

        await walk(rootDir, 0);
        return latestPath;
    }

    public dispose(): void {
        this.disposed = true;
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = undefined;
        }
        for (const d of this.disposables) {
            d.dispose();
        }
        this.disposables.length = 0;
        this.fileOffsets.clear();
        this.onLogChunkEmitter.dispose();
    }
}
