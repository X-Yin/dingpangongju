const DEFAULT_WS_URL = 'ws://127.0.0.1:3000/ws';

const wsInput = document.getElementById('ws-url');
const saveButton = document.getElementById('save');
const reconnectButton = document.getElementById('reconnect');
const statusEl = document.getElementById('status');
const dotEl = document.getElementById('dot');
const connTextEl = document.getElementById('conn-text');
const taskTextEl = document.getElementById('task-text');
const resultTextEl = document.getElementById('result-text');

const PLATFORM_LABEL = { doubao: '豆包', qwen: '千问' };

const setStatus = (message, type = '') => {
  statusEl.textContent = message;
  statusEl.className = `status ${type}`;
};

const formatTime = (ts) => {
  if (!ts) return '--';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const sendMessage = (message) => new Promise((resolve) => {
  try {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response || { ok: false, error: '后台无响应' });
    });
  } catch (e) {
    resolve({ ok: false, error: e.message || String(e) });
  }
});

const renderStatus = (s) => {
  if (!s || !s.ok) {
    dotEl.className = 'dot disconnected';
    connTextEl.textContent = '无法获取后台状态';
    return;
  }
  const cls = s.readyState === 1 ? 'connected' : s.readyState === 0 ? 'connecting' : 'disconnected';
  dotEl.className = `dot ${cls}`;
  connTextEl.textContent = `本地服务：${s.label}（${s.wsUrl}）`;

  if (s.lastRequest) {
    const r = s.lastRequest;
    const label = PLATFORM_LABEL[r.platform] || r.platform;
    const statusMap = { opening: '打开窗口', loading: '页面加载中', running: '分析进行中', failed: '发起失败' };
    taskTextEl.textContent = `${label} · ${statusMap[r.status] || r.status} · ${formatTime(r.ts)}`;
  } else {
    taskTextEl.textContent = '暂无';
  }

  if (s.lastResult) {
    const r = s.lastResult;
    const label = PLATFORM_LABEL[r.platform] || r.platform;
    resultTextEl.textContent = r.ok
      ? `${label} · 已回传 ${r.length} 字 · ${formatTime(r.ts)}`
      : `${label} · 失败：${r.error || '未知错误'} · ${formatTime(r.ts)}`;
  } else {
    resultTextEl.textContent = '暂无';
  }
};

const refreshStatus = async () => {
  const s = await sendMessage({ type: 'GET_STATUS' });
  renderStatus(s);
  if (s?.ok && s.wsUrl && document.activeElement !== wsInput) {
    wsInput.value = s.wsUrl;
  }
  return s;
};

// 状态轮询
const poll = async () => {
  try {
    if (document.activeElement !== wsInput) {
      const s = await refreshStatus();
      if (s?.ok && !wsInput.value) wsInput.value = s.wsUrl || DEFAULT_WS_URL;
    }
  } catch (e) {
    // 忽略轮询失败
  }
};

saveButton.addEventListener('click', async () => {
  saveButton.disabled = true;
  setStatus('正在保存并重连…');
  try {
    const res = await sendMessage({ type: 'SAVE_WS_URL', wsUrl: wsInput.value.trim() || DEFAULT_WS_URL });
    if (!res.ok) throw new Error(res.error || '保存失败');
    setStatus('已保存，正在连接本地服务…', 'ok');
    await refreshStatus();
  } catch (e) {
    setStatus(e.message || '保存失败', 'error');
  } finally {
    saveButton.disabled = false;
  }
});

reconnectButton.addEventListener('click', async () => {
  reconnectButton.disabled = true;
  setStatus('正在重新连接…');
  try {
    const res = await sendMessage({ type: 'RECONNECT' });
    if (!res.ok) throw new Error(res.error || '重连失败');
    setStatus('已发起重连', 'ok');
    setTimeout(refreshStatus, 600);
  } catch (e) {
    setStatus(e.message || '重连失败', 'error');
  } finally {
    reconnectButton.disabled = false;
  }
});

refreshStatus();
setInterval(poll, 1500);
