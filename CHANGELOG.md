# Changelog

## [0.1.0] - 2026-12-21

### Added
- Live tailing of ML training task logs via `FileSystemWatcher` with fallback polling and log rotation handling.
- Webview panel with live log stream (ANSI escape stripping and `tqdm` carriage-return splitting).
- Live metrics bar extracting `epoch`, `loss`, `val_loss`, `accuracy`/`acc`, and `lr`/`learning_rate`.
- Inline SVG sparkline chart plotting `loss` and `val_loss`.
- Configurable `mlTrainingMonitor.logDir` and `mlTrainingMonitor.glob` settings.
- End-to-end demonstration test suite (`npm test`).
