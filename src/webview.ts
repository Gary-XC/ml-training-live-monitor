import * as crypto from 'crypto';

export function getWebviewHtml(logDir: string): string {
    const escapedDir = logDir.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const nonce = crypto.randomBytes(16).toString('base64');
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ML Training Live Monitor</title>
  <style>
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      margin: 0;
      padding: 12px;
      display: flex;
      flex-direction: column;
      height: 100vh;
      box-sizing: border-box;
      gap: 10px;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      opacity: 0.85;
    }
    .cards {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      gap: 8px;
    }
    .card {
      background: var(--vscode-editorWidget-background);
      border: 1px solid var(--vscode-editorWidget-border, #333);
      border-radius: 6px;
      padding: 8px 10px;
    }
    .card .label {
      font-size: 11px;
      opacity: 0.7;
      text-transform: uppercase;
    }
    .card .value {
      font-size: 18px;
      font-weight: 600;
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }
    .chart-box {
      background: var(--vscode-editorWidget-background);
      border: 1px solid var(--vscode-editorWidget-border, #333);
      border-radius: 6px;
      padding: 8px;
      height: 130px;
    }
    svg {
      width: 100%;
      height: 100%;
    }
    #logs {
      flex: 1;
      overflow-y: auto;
      background: #0d1117;
      color: #e6edf3;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      line-height: 1.45;
      padding: 10px;
      border-radius: 6px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .log-file {
      color: #79c0ff;
      font-weight: 600;
      margin-top: 6px;
    }
    .controls button {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none;
      border-radius: 4px;
      padding: 4px 10px;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="header">
    <div>Watching: <code>${escapedDir}</code> <span id="activeFile"></span></div>
    <div class="controls">
      <button id="clearBtn">Clear</button>
    </div>
  </div>

  <div class="cards">
    <div class="card"><div class="label">Epoch</div><div class="value" id="mEpoch">—</div></div>
    <div class="card"><div class="label">Loss</div><div class="value" id="mLoss">—</div></div>
    <div class="card"><div class="label">Val Loss</div><div class="value" id="mValLoss">—</div></div>
    <div class="card"><div class="label">Accuracy</div><div class="value" id="mAcc">—</div></div>
    <div class="card"><div class="label">LR</div><div class="value" id="mLr">—</div></div>
  </div>

  <div class="chart-box">
    <svg id="chart" viewBox="0 0 600 110" preserveAspectRatio="none">
      <polyline id="lossLine" fill="none" stroke="#58a6ff" stroke-width="2" points="" />
      <polyline id="valLossLine" fill="none" stroke="#f78166" stroke-width="2" points="" />
    </svg>
  </div>

  <div id="logs">Waiting for training log output...</div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const logsEl = document.getElementById('logs');
    const activeFileEl = document.getElementById('activeFile');
    const lossLine = document.getElementById('lossLine');
    const valLossLine = document.getElementById('valLossLine');

    const MAX_LOG_LINES = 2000;
    const lossPoints = [];
    const valLossPoints = [];
    let lastFile = '';
    let initialized = false;

    function updateSparkline(el, values, min, max) {
      if (values.length < 2) { el.setAttribute('points', ''); return; }
      const range = max - min || 1;
      const w = 600, h = 100, pad = 5;
      const pts = values.map((v, i) => {
        const x = (i / (values.length - 1)) * w;
        const y = h + pad - ((v - min) / range) * h;
        return x.toFixed(1) + ',' + y.toFixed(1);
      }).join(' ');
      el.setAttribute('points', pts);
    }

    function formatLr(lr) {
      if (lr === 0) return '0';
      return lr < 0.001 ? lr.toExponential(2) : Number(lr.toPrecision(4)).toString();
    }

    document.getElementById('clearBtn').addEventListener('click', () => {
      logsEl.textContent = '';
      lossPoints.length = 0;
      valLossPoints.length = 0;
      lossLine.setAttribute('points', '');
      valLossLine.setAttribute('points', '');
      for (const id of ['mEpoch', 'mLoss', 'mValLoss', 'mAcc', 'mLr']) {
        document.getElementById(id).textContent = '—';
      }
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type !== 'logChunk') return;

      if (!initialized) {
        logsEl.textContent = '';
        initialized = true;
      }

      if (msg.fileName !== lastFile) {
        lastFile = msg.fileName;
        activeFileEl.textContent = '• ' + msg.fileName;
        const hdr = document.createElement('div');
        hdr.className = 'log-file';
        hdr.textContent = '--- ' + msg.fileName + ' ---';
        logsEl.appendChild(hdr);
      }

      const linesToRender =
        msg.lines.length > MAX_LOG_LINES ? msg.lines.slice(-MAX_LOG_LINES) : msg.lines;
      const frag = document.createDocumentFragment();
      for (const line of linesToRender) {
        const div = document.createElement('div');
        div.textContent = line;
        frag.appendChild(div);
      }
      logsEl.appendChild(frag);
      while (logsEl.children.length > MAX_LOG_LINES && logsEl.firstChild) {
        logsEl.removeChild(logsEl.firstChild);
      }
      logsEl.scrollTop = logsEl.scrollHeight;

      for (const m of msg.metrics) {
        if (m.epoch !== undefined) document.getElementById('mEpoch').textContent = m.epoch;
        if (m.loss !== undefined) {
          document.getElementById('mLoss').textContent = m.loss.toFixed(4);
          lossPoints.push(m.loss);
          if (lossPoints.length > 200) lossPoints.shift();
        }
        if (m.valLoss !== undefined) {
          document.getElementById('mValLoss').textContent = m.valLoss.toFixed(4);
          valLossPoints.push(m.valLoss);
          if (valLossPoints.length > 200) valLossPoints.shift();
        }
        if (m.acc !== undefined) document.getElementById('mAcc').textContent = m.acc.toFixed(4);
        if (m.lr !== undefined) document.getElementById('mLr').textContent = formatLr(m.lr);
      }

      const all = lossPoints.concat(valLossPoints);
      if (all.length >= 2) {
        const min = Math.min(...all);
        const max = Math.max(...all);
        updateSparkline(lossLine, lossPoints, min, max);
        updateSparkline(valLossLine, valLossPoints, min, max);
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}