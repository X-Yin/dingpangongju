// 「AI 转发」扩展后台（2026-12-19 用户新增）
// 流程：
//   1. 常驻连接盯盘工具后端 WebSocket（默认 ws://127.0.0.1:3000/ws），断线自动重连 + 心跳保活；
//   2. 收到后端广播的 zhusheng_ai_request（reqId / platform / prompt）后，自动定位已打开的豆包或千问标签页
//      （没有则在后台新开，不切换当前盯盘标签页），等待页面加载完成后把任务发给该页面的 content.js；
//   3. content.js 填入提示词、发送、等待 AI 输出完成并提取内容，经 chrome.runtime.sendMessage 回传；
//   4. 后台把结果作为 zhusheng_ai_result（失败为 zhusheng_ai_error）经 WS 发回后端，由后端广播给前端抽屉渲染。
const DEFAULT_WS_URL = 'ws://127.0.0.1:3000/ws';

const PLATFORMS = {
  doubao: { label: '豆包', url: 'https://www.doubao.com/chat/' },
  qwen: { label: '千问', url: 'https://www.qianwen.com/' },
};

// 已打开的豆包 / 千问标签页匹配规则（优先复用已有聊天页，没有才新开）
const PLATFORM_TAB_PATTERNS = {
  doubao: ['https://www.doubao.com/*', 'https://doubao.com/*'],
  qwen: [
    'https://www.qianwen.com/*',
    'https://qianwen.com/*',
    'https://tongyi.aliyun.com/*',
    'https://www.tongyi.com/*',
    'https://tongyi.com/*',
  ],
};

let socket = null;
let reconnectTimer = null;
let reconnectDelay = 1000;
let heartbeatTimer = null;
let connectionStatus = 'disconnected';
let lastRequest = null;
let lastResult = null;

const sendWs = (obj) => {
  if (socket && socket.readyState === WebSocket.OPEN) {
    try {
      socket.send(JSON.stringify(obj));
      return true;
    } catch (e) {
      return false;
    }
  }
  return false;
};

// 结果发送失败时先入队（存 session storage），重连后补发，避免短暂断线丢失结果
const sendResultOrQueue = async (msg) => {
  if (sendWs(msg)) return;
  const { queuedResults = [] } = await chrome.storage.session.get({ queuedResults: [] });
  queuedResults.push(msg);
  await chrome.storage.session.set({ queuedResults: queuedResults.slice(-20) });
};

const flushQueuedResults = async () => {
  const { queuedResults = [] } = await chrome.storage.session.get({ queuedResults: [] });
  if (!queuedResults.length) return;
  const remain = [];
  for (const msg of queuedResults) {
    if (!sendWs(msg)) remain.push(msg);
  }
  await chrome.storage.session.set({ queuedResults: remain });
};

const startHeartbeat = () => {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    if (!sendWs({ type: 'ai_extension_ping', ts: Date.now() })) {
      try { socket?.close(); } catch (e) { /* 忽略 */ }
    }
  }, 25000);
};

const stopHeartbeat = () => {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
};

const scheduleReconnect = () => {
  connectionStatus = 'disconnected';
  if (reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect().catch(() => {});
  }, delay);
};

const connect = async () => {
  if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return;
  const { wsUrl } = await chrome.storage.local.get({ wsUrl: DEFAULT_WS_URL });
  const url = String(wsUrl || DEFAULT_WS_URL).trim() || DEFAULT_WS_URL;
  let ws;
  try {
    ws = new WebSocket(url);
  } catch (e) {
    scheduleReconnect();
    return;
  }
  socket = ws;
  connectionStatus = 'connecting';

  ws.onopen = () => {
    if (socket !== ws) return;
    reconnectDelay = 1000;
    connectionStatus = 'connected';
    sendWs({
      type: 'ai_extension_hello',
      version: chrome.runtime.getManifest().version,
      ts: Date.now(),
    });
    startHeartbeat();
    flushQueuedResults().catch(() => {});
  };

  ws.onmessage = (evt) => {
    if (socket !== ws) return;
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch (e) {
      return;
    }
    if (!msg || !msg.type) return;
    if (msg.type === 'zhusheng_ai_request') {
      handleAiRequest(msg).catch((e) => console.error('[AI 转发] 处理请求异常:', e));
    }
  };

  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    stopHeartbeat();
    scheduleReconnect();
  };

  ws.onerror = () => {
    try { ws.close(); } catch (e) { /* 忽略 */ }
  };
};

const reconnectNow = async () => {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectDelay = 1000;
  stopHeartbeat();
  const old = socket;
  socket = null;
  if (old) {
    try { old.close(); } catch (e) { /* 忽略 */ }
  }
  await connect();
};

const waitForTabComplete = (tabId, timeoutMs) => new Promise((resolve, reject) => {
  let done = false;
  const finish = (err) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    chrome.tabs.onUpdated.removeListener(onUpdated);
    if (err) reject(err);
    else resolve();
  };
  const onUpdated = (id, info) => {
    if (id === tabId && info.status === 'complete') finish();
  };
  const timer = setTimeout(() => finish(new Error('打开页面超时')), timeoutMs);
  chrome.tabs.onUpdated.addListener(onUpdated);
  chrome.tabs.get(tabId)
    .then((tab) => { if (tab?.status === 'complete') finish(); })
    .catch(() => {});
});

// 复用已有标签页时，如果该页在扩展安装/重载之前就已打开，content script 可能还未注入，
// 用 chrome.scripting 动态补注入一次（content.js 自带防重复注入保护）
const injectContentScript = async (tabId) => {
  try {
    // 扩展重载后旧 content script 可能已失效，先重置标记再注入新脚本
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        try {
          window.__aiForwardContentLoaded = false;
          window.__aiForwardRunningTaskId = null;
        } catch (e) { /* 忽略 */ }
      },
    });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return true;
  } catch (e) {
    return false;
  }
};

// 页面加载完成后 content script 可能尚未注入完毕，自动重试 + 动态补注入
const sendMessageToTabWithRetry = async (tabId, message, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  let injected = false;
  while (Date.now() < deadline) {
    try {
      const resp = await chrome.tabs.sendMessage(tabId, message);
      if (resp && resp.accepted === false) throw new Error(resp.error || '页面拒绝执行任务');
      return resp || { accepted: true };
    } catch (e) {
      lastError = e;
      const text = String(e?.message || e || '');
      if (!/Receiving end does not exist|Could not establish connection|The message port closed/i.test(text)) {
        throw e;
      }
      if (!injected) {
        injected = true;
        const ok = await injectContentScript(tabId);
        if (ok) continue;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastError || new Error('无法连接页面脚本，请刷新豆包/千问页面后重试');
};

// 查找当前 Chrome 中已打开的对应平台标签页（优先当前激活、聊天页，其次最近访问）
const findExistingPlatformTab = async (platform) => {
  const patterns = PLATFORM_TAB_PATTERNS[platform];
  if (!patterns) return null;
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: patterns });
  } catch (e) {
    return null;
  }
  if (!tabs.length) return null;
  const scored = tabs.slice().sort((a, b) => {
    const score = (tab) => {
      let s = 0;
      if (/\/chat\b|\/chat\/|\/c\//.test(tab.url || '')) s += 3;
      if (tab.active) s += 2;
      return s;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return (b.lastAccessed || 0) - (a.lastAccessed || 0);
  });
  return scored[0];
};

const handleAiRequest = async (msg) => {
  const reqId = String(msg.reqId || '');
  const platform = String(msg.platform || '').toLowerCase();
  const prompt = String(msg.prompt || '');
  const cfg = PLATFORMS[platform];
  if (!reqId || !prompt.trim()) return;

  lastRequest = {
    reqId,
    platform,
    ts: Date.now(),
    promptLength: prompt.length,
    status: 'opening',
  };
  if (!cfg) {
    lastRequest.status = 'failed';
    await sendResultOrQueue({
      type: 'zhusheng_ai_error',
      reqId,
      platform,
      error: `不支持的平台：${platform}`,
      ts: Date.now(),
    });
    return;
  }

  const taskId = `task_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    let tab = await findExistingPlatformTab(platform);
    if (tab?.id) {
      // 已有打开的豆包 / 千问标签页：在后台直接复用，不切换/激活当前盯盘标签页
      lastRequest.reusedTab = true;
      lastRequest.background = true;
      if (tab.discarded || tab.status === 'unloaded') {
        try { await chrome.tabs.reload(tab.id); } catch (e) { /* 忽略 */ }
      }
    } else {
      lastRequest.reusedTab = false;
      lastRequest.background = true;
      // 新标签页在后台打开，保持当前盯盘标签页处于前台
      tab = await chrome.tabs.create({ url: cfg.url, active: false });
    }
    lastRequest.tabId = tab.id;
    lastRequest.status = 'loading';
    await waitForTabComplete(tab.id, 60000);
    // 等待 SPA 首屏完成重定向/渲染，再投递任务（content.js 内部仍会轮询等待输入框）
    await new Promise((r) => setTimeout(r, 600));

    const { tasks = {} } = await chrome.storage.session.get({ tasks: {} });
    tasks[taskId] = {
      taskId,
      reqId,
      platform,
      promptLength: prompt.length,
      tabId: tab.id,
      createdAt: Date.now(),
      status: 'running',
    };
    await chrome.storage.session.set({ tasks });

    lastRequest.status = 'running';
    await sendMessageToTabWithRetry(tab.id, {
      type: 'AI_FORWARD_RUN',
      taskId,
      reqId,
      platform,
      prompt,
    }, 20000);
  } catch (e) {
    lastRequest.status = 'failed';
    const error = e?.message || String(e);
    const { tasks = {} } = await chrome.storage.session.get({ tasks: {} });
    delete tasks[taskId];
    await chrome.storage.session.set({ tasks });
    await sendResultOrQueue({
      type: 'zhusheng_ai_error',
      reqId,
      platform,
      error,
      ts: Date.now(),
    });
  }
};

const handleTaskResult = async (msg) => {
  const taskId = String(msg?.taskId || '');
  const reqId = String(msg?.reqId || '');
  const platform = String(msg?.platform || '');
  const { tasks = {} } = await chrome.storage.session.get({ tasks: {} });
  let task = taskId ? tasks[taskId] : null;
  if (!task && reqId) {
    task = Object.values(tasks).find(
      (t) => t && t.reqId === reqId && (!platform || t.platform === platform)
    ) || null;
  }
  const finalReqId = reqId || task?.reqId || '';
  const finalPlatform = platform || task?.platform || '';
  if (taskId && tasks[taskId]) {
    delete tasks[taskId];
    await chrome.storage.session.set({ tasks });
  }

  if (msg?.ok && String(msg.content || '').trim()) {
    const content = String(msg.content);
    lastResult = {
      reqId: finalReqId,
      platform: finalPlatform,
      ok: true,
      length: content.length,
      ts: Date.now(),
    };
    await sendResultOrQueue({
      type: 'zhusheng_ai_result',
      reqId: finalReqId,
      platform: finalPlatform,
      content,
      ts: Date.now(),
    });
  } else {
    const error = msg?.error || 'AI 未返回内容';
    lastResult = {
      reqId: finalReqId,
      platform: finalPlatform,
      ok: false,
      error,
      ts: Date.now(),
    };
    await sendResultOrQueue({
      type: 'zhusheng_ai_error',
      reqId: finalReqId,
      platform: finalPlatform,
      error,
      ts: Date.now(),
    });
  }
};

const getStatus = async () => {
  const { wsUrl } = await chrome.storage.local.get({ wsUrl: DEFAULT_WS_URL });
  const { tasks = {} } = await chrome.storage.session.get({ tasks: {} });
  const readyState = socket ? socket.readyState : WebSocket.CLOSED;
  let label = '未连接';
  if (readyState === WebSocket.OPEN) label = '已连接';
  else if (readyState === WebSocket.CONNECTING) label = '连接中…';
  return {
    ok: true,
    connectionStatus,
    readyState,
    label,
    wsUrl: String(wsUrl || DEFAULT_WS_URL),
    runningTasks: Object.keys(tasks).length,
    lastRequest,
    lastResult,
  };
};

const normalizeWsUrl = (value) => {
  const raw = String(value || '').trim();
  const url = new URL(raw);
  if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error('仅支持 ws:// 或 wss:// 地址');
  return url.toString();
};

const saveWsUrl = async (value) => {
  const wsUrl = normalizeWsUrl(value || DEFAULT_WS_URL);
  await chrome.storage.local.set({ wsUrl });
  await reconnectNow();
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'AI_FORWARD_TASK_RESULT') {
    handleTaskResult(message)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (message.type === 'GET_STATUS') {
    getStatus()
      .then((status) => sendResponse(status))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (message.type === 'SAVE_WS_URL') {
    saveWsUrl(message.wsUrl)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (message.type === 'RECONNECT') {
    reconnectNow()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  return false;
});

// 定时保活：即使 Service Worker 被浏览器回收，也能尽快唤醒并重连 WS
const ensureKeepaliveAlarm = async () => {
  try {
    const existing = await chrome.alarms.get('ai-forward-keepalive');
    if (!existing) {
      chrome.alarms.create('ai-forward-keepalive', { periodInMinutes: 1 });
    }
  } catch (e) { /* 忽略 */ }
};
ensureKeepaliveAlarm();
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'ai-forward-keepalive') {
    connect().catch(() => {});
  }
});

chrome.runtime.onInstalled.addListener(() => { connect().catch(() => {}); });
chrome.runtime.onStartup.addListener(() => { connect().catch(() => {}); });

connect().catch(() => {});
