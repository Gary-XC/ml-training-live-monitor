# ML Training Live Monitor

![ML Training Live Monitor Demo](media/demo.gif)

A lightweight Visual Studio Code extension that watches machine learning training log directories, streams new log lines live into a Webview panel, and extracts key training metrics into a live metrics bar and inline SVG sparkline chart.

Designed for ML workflows running background training tasks (including Antigravity task logs out of the box, or any custom log folder via settings).

## Features

- **Live Log Streaming:** Incrementally tails new bytes from active `.log` files with automatic ANSI color stripping, `tqdm` carriage-return (`\r`) handling, new-file detection, and log truncation/rotation recovery.
- **Live Metrics Bar:** Automatically parses and displays the latest values for:
  - `Epoch` (`epoch`)
  - `Loss` (`loss`)
  - `Val Loss` (`val_loss`, `val loss`)
  - `Accuracy` (`accuracy`, `acc`, `val_acc`)
  - `LR` (`lr`, `learning_rate`) with automatic scientific notation formatting for small learning rates
- **Inline SVG Sparkline Chart:** Plots `loss` (blue) and `val_loss` (orange) over a rolling 200-point window on a shared auto-scaled axis—zero external charting dependencies.
- **Configurable Watch Directory:** Defaults to `~/.gemini/antigravity/brain` (`**/.system_generated/tasks/*.log`), and can be pointed at any local training log directory and glob pattern.

## Usage

1. Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`).
2. Run **`ML Training Live Monitor: Open Live Log & ML Metrics`**.
3. Start or continue a training run—new log lines, metrics, and sparkline curves update automatically.

### Example Supported Log Formats

```text
Epoch 1/10 - loss: 0.6523 - val_loss: 0.5912 - accuracy: 0.7812 - lr: 0.001
Epoch 2/10: 100%|██████| loss=0.4100, val_loss=0.3950, acc=0.8650, lr=5e-5
Scheduler: learning_rate=2.5e-5
```

## Extension Settings

| Setting | Default | Description |
| :--- | :--- | :--- |
| `mlTrainingMonitor.logDir` | `""` (`~/.gemini/antigravity/brain`) | Optional override for the root log directory to watch. |
| `mlTrainingMonitor.glob` | `**/.system_generated/tasks/*.log` | Glob pattern inside `logDir` matching training log files. |

## Development & Testing

```bash
npm install
npm test
```

Press **F5** in VS Code to launch an Extension Development Host window.

## Disclaimer

**ML Training Live Monitor** is an independent, unofficial, community-developed extension. It is **not affiliated with, endorsed by, sponsored by, or officially connected with Google, Google DeepMind, or Antigravity**.

All product names, trademarks, and registered trademarks mentioned in this repository or documentation are the property of their respective owners and are used solely to describe compatibility.

## License

This project is licensed under the [MIT License](LICENSE).
