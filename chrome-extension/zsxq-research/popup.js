const DEFAULT_API_BASE = 'http://127.0.0.1:3000';

const input = document.getElementById('api-base');
const status = document.getElementById('status');
const saveButton = document.getElementById('save');
const testButton = document.getElementById('test');

const setStatus = (message, type = '') => {
  status.textContent = message;
  status.className = `status ${type}`;
};

const normalizeBase = (value) => {
  const url = new URL(String(value || DEFAULT_API_BASE).trim());
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('仅支持 http 或 https 地址');
  return url.origin;
};

const sendMessage = (message) => new Promise((resolve) => {
  chrome.runtime.sendMessage(message, (response) => {
    if (chrome.runtime.lastError) {
      resolve({ ok: false, error: chrome.runtime.lastError.message });
      return;
    }
    resolve(response || { ok: false, error: '后台无响应' });
  });
});

const load = async () => {
  const values = await chrome.storage.local.get({ apiBase: DEFAULT_API_BASE });
  input.value = values.apiBase;
};

saveButton.addEventListener('click', async () => {
  try {
    const apiBase = normalizeBase(input.value);
    await chrome.storage.local.set({ apiBase });
    input.value = apiBase;
    setStatus('设置已保存。', 'ok');
  } catch (error) {
    setStatus(error.message, 'error');
  }
});

testButton.addEventListener('click', async () => {
  testButton.disabled = true;
  setStatus('正在连接…');
  try {
    const apiBase = normalizeBase(input.value);
    await chrome.storage.local.set({ apiBase });
    const response = await sendMessage({ type: 'TEST_CONNECTION' });
    if (response.ok) {
      setStatus(`连接成功，研报库共有 ${response.data?.total ?? response.data?.length ?? 0} 个顶层菜单。`, 'ok');
    } else {
      setStatus(response.error, 'error');
    }
  } catch (error) {
    setStatus(error.message, 'error');
  } finally {
    testButton.disabled = false;
  }
});

document.getElementById('open-reports').addEventListener('click', async () => {
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((tab) => /\/shichangdiaoyan(?:\?|$)/.test(tab.url || ''));
  if (existing?.id) {
    await chrome.tabs.update(existing.id, { active: true });
    if (existing.windowId) await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: 'http://localhost:5173/shichangdiaoyan' });
});

load();
