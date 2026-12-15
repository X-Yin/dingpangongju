const DEFAULT_API_BASE = 'http://127.0.0.1:3000';
const REQUEST_TIMEOUT = 15000;

const getApiBase = async () => {
  const stored = await chrome.storage.local.get({ apiBase: DEFAULT_API_BASE });
  return String(stored.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
};

const apiRequest = async (path, options = {}) => {
  const base = await getApiBase();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

  try {
    const response = await fetch(`${base}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      throw new Error(data?.message || data?.error || `本地服务返回 HTTP ${response.status}`);
    }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error('连接本地研报服务超时，请确认盯盘工具后端已启动（端口 3000）。');
    }
    if (error instanceof TypeError) {
      throw new Error('无法连接本地研报服务。请先启动 server（端口 3000），并在扩展弹窗中检查服务地址；也可以先下载 Markdown。');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
};

const todayFolderName = () => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}${values.month}${values.day}`;
};

const findTodayFolder = (items, folderName) => {
  for (const item of items || []) {
    if (item?.type !== 'folder') continue;
    if (item.name === folderName || item.name === `${folderName.slice(0, 4)}-${folderName.slice(4, 6)}-${folderName.slice(6)}`) {
      return item;
    }
    const nested = findTodayFolder(item.children, folderName);
    if (nested) return nested;
  }
  return null;
};

const findTodayFolderThroughPages = async (folderName) => {
  const pageSize = 10;
  let offset = 0;
  let total = Infinity;

  while (offset < total) {
    const data = await apiRequest(`/get_research_reports?offset=${offset}&limit=${pageSize}`);
    if (Array.isArray(data)) return findTodayFolder(data, folderName);

    const items = Array.isArray(data?.items) ? data.items : [];
    const folder = findTodayFolder(items, folderName);
    if (folder) return folder;

    total = Number.isFinite(data?.total) ? data.total : offset + items.length;
    if (!items.length) break;
    offset += items.length;
  }
  return null;
};

const saveThroughExistingApi = async ({ title, markdown, folderName }) => {
  let folder = await findTodayFolderThroughPages(folderName);

  if (!folder) {
    const created = await apiRequest('/create_research_report', {
      method: 'POST',
      body: JSON.stringify({ parentId: null, name: folderName, type: 'folder', content: '' }),
    });
    folder = created.data;
  }

  const createdReport = await apiRequest('/create_research_report', {
    method: 'POST',
    body: JSON.stringify({
      parentId: folder.id,
      name: title,
      type: 'report',
      content: markdown,
    }),
  });

  return {
    report: createdReport.data,
    folderName: folder.name,
    folderId: folder.id,
    fallback: true,
  };
};

const saveResearch = async ({ title, markdown, sourceUrl, topicId }) => {
  const folderName = todayFolderName();
  const payload = { title, name: title, content: markdown, markdown, folderName, sourceUrl, topicId };

  try {
    const result = await apiRequest('/import_zsxq_research', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (result?.success === false) throw new Error(result.message || '保存失败');
    return {
      ok: true,
      data: result.data || { report: result.data, folderName },
    };
  } catch (error) {
    // 新接口不存在时，兼容尚未重启的旧后端；网络连接错误不重复请求。
    if (!/HTTP 404/.test(error.message)) throw error;
    const data = await saveThroughExistingApi({ title, markdown, folderName });
    return { ok: true, data };
  }
};

const sanitizeFilename = (title) => String(title || '知识星球研报')
  .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 100) || '知识星球研报';

const downloadMarkdown = async ({ title, markdown }) => {
  // Service Worker 中使用 data URL，避免 blob URL 在扩展后台上下文不可用。
  const url = `data:text/markdown;charset=utf-8,${encodeURIComponent(markdown)}`;
  const downloadId = await chrome.downloads.download({
    url,
    filename: `研报收藏/${todayFolderName()}-${sanitizeFilename(title)}.md`,
    saveAs: true,
    conflictAction: 'uniquify',
  });
  return { ok: true, data: { downloadId } };
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'SAVE_RESEARCH') {
    saveResearch(message)
      .then((data) => sendResponse(data))
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'DOWNLOAD_MARKDOWN') {
    downloadMarkdown(message)
      .then((data) => sendResponse(data))
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'GET_ADDED_TOPICS') {
    apiRequest('/get_zsxq_added_topics')
      .then((data) => sendResponse({ ok: true, topicIds: data?.data?.topicIds || [] }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === 'TEST_CONNECTION') {
    apiRequest('/get_research_reports?limit=1')
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});
