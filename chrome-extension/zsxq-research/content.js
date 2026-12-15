(() => {
  'use strict';

  if (globalThis.__zsxqResearchContentLoaded) return;
  globalThis.__zsxqResearchContentLoaded = true;

  const Markdown = globalThis.ZsxqResearchMarkdown;
  const BUTTON_HOST_CLASS = 'zsxq-research-button-host';
  let scanTimer = null;
  let activeDialog = null;

  const isGroupTopicPage = () => /^\/group\/\d+/.test(location.pathname);

  // 清理旧版本遗留在 chrome.storage 的「已添加」记录（现改由后端文件记录）。
  try {
    chrome.storage.local.remove('addedResearchKeys');
  } catch {
    // 忽略清理失败。
  }

  const sendMessage = (message) => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response || { ok: false, error: '扩展后台没有响应' });
      });
    } catch (error) {
      resolve({ ok: false, error: error.message });
    }
  });

  const downloadMarkdown = async (title, markdown) => {
    const response = await sendMessage({ type: 'DOWNLOAD_MARKDOWN', title, markdown });
    if (!response.ok) throw new Error(response.error || '下载失败');
  };

  // 「已添加」状态由后端记录（记录文件随服务启动清除），页面内存缓存 60 秒刷新一次。
  const ADDED_TOPICS_TTL = 60 * 1000;
  let addedTopicsCache = { keys: new Set(), fetchedAt: 0 };

  const ensureAddedTopics = () => {
    if (Date.now() - addedTopicsCache.fetchedAt < ADDED_TOPICS_TTL) return Promise.resolve();
    return sendMessage({ type: 'GET_ADDED_TOPICS' })
      .then((response) => {
        if (response.ok) {
          addedTopicsCache = {
            keys: new Set(response.topicIds || []),
            fetchedAt: Date.now(),
          };
        }
      })
      .catch(() => {
        // 后端未启动时静默失败，按钮保持默认文案。
      });
  };

  const rememberAddedTopic = (key) => {
    addedTopicsCache.keys.add(key);
    addedTopicsCache.fetchedAt = Date.now();
  };

  const hashString = (value) => {
    let hash = 5381;
    for (let i = 0; i < value.length; i += 1) {
      hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0;
    }
    return (hash >>> 0).toString(36);
  };

  // 用正文前 50 个字生成唯一 key：站点 DOM 里的 data-id 对所有主题可能相同，不可靠。
  const getTopicKey = (topic) => {
    const bodySelector = 'app-talk-content .talk-content-container, .talk-content-container, '
      + 'app-answer-content .answer-content-container, .answer-content-container, '
      + '.question-content-container, .article-content, .topic-text, .content';
    const candidates = Array.from(topic.querySelectorAll(bodySelector));
    const body = candidates.sort((a, b) => (b.textContent || '').length - (a.textContent || '').length)[0];
    const head = String(body?.textContent || '')
      .replace(/\s+/g, '')
      .slice(0, 50);
    if (head) return `content:${hashString(head)}`;
    // 没有正文的极端情况：退化为标题哈希。
    return `title:${hashString(Markdown.suggestTitle(topic, '') || '')}`;
  };

  const showToast = (message, isError = false) => {
    const host = document.createElement('div');
    host.setAttribute('data-zsxq-research-ui', 'true');
    Object.assign(host.style, {
      position: 'fixed',
      right: '24px',
      bottom: '24px',
      zIndex: '2147483647',
    });
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      .toast {
        max-width: 380px;
        padding: 12px 16px;
        border-radius: 8px;
        color: #fff;
        background: ${isError ? '#b42318' : '#157f67'};
        box-shadow: 0 8px 28px rgba(0,0,0,.2);
        font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
      }
    `;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    shadow.append(style, toast);
    document.documentElement.appendChild(host);
    setTimeout(() => host.remove(), 3600);
  };

  const closeActiveDialog = () => {
    if (!activeDialog) return;
    activeDialog.host.remove();
    activeDialog = null;
  };

  const openDialog = (topic, button) => {
    closeActiveDialog();

    const body = Markdown.extractBody(topic);
    const suggestedTitle = Markdown.suggestTitle(topic, body);
    const dialog = { host: null };
    const host = document.createElement('div');
    dialog.host = host;
    host.setAttribute('data-zsxq-research-ui', 'true');
    Object.assign(host.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483646',
    });

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        * { box-sizing: border-box; }
        .mask {
          position: absolute; inset: 0;
          display: flex; align-items: center; justify-content: center;
          padding: 20px;
          background: rgba(15, 23, 42, .46);
        }
        .dialog {
          width: min(520px, 100%);
          padding: 22px;
          border-radius: 14px;
          background: #fff;
          color: #1f2937;
          box-shadow: 0 24px 70px rgba(15, 23, 42, .28);
          font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
        }
        .header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
        h2 { margin: 0; font-size: 18px; line-height: 1.4; }
        .close { border: 0; background: transparent; color: #6b7280; font-size: 24px; line-height: 1; cursor: pointer; padding: 2px 6px; }
        label { display: block; margin-bottom: 7px; font-weight: 600; }
        input {
          width: 100%; height: 42px; padding: 0 12px;
          border: 1px solid #d1d5db; border-radius: 8px; outline: none;
          color: #111827; background: #fff; font: inherit;
        }
        input:focus { border-color: #7c3aed; box-shadow: 0 0 0 3px rgba(124,58,237,.12); }
        .meta { margin: 8px 0 14px; color: #6b7280; font-size: 12px; }
        details { margin: 0 0 16px; }
        summary { color: #4b5563; cursor: pointer; user-select: none; }
        textarea {
          width: 100%; height: 190px; margin-top: 8px; padding: 10px;
          resize: vertical; border: 1px solid #e5e7eb; border-radius: 8px;
          color: #374151; background: #f9fafb; font: 12px/1.65 ui-monospace, SFMono-Regular, Menlo, monospace;
        }
        .error { display: none; margin: 0 0 12px; padding: 9px 11px; border-radius: 7px; color: #b42318; background: #fef3f2; font-size: 13px; white-space: pre-wrap; }
        .error.visible { display: block; }
        .actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
        .right-actions { display: flex; gap: 9px; }
        button {
          min-height: 38px; padding: 0 15px; border-radius: 8px; border: 1px solid transparent;
          font: inherit; font-weight: 600; cursor: pointer;
        }
        button:disabled { cursor: wait; opacity: .65; }
        .primary { color: #fff; background: #7c3aed; }
        .primary:hover:not(:disabled) { background: #6d28d9; }
        .secondary { color: #374151; background: #fff; border-color: #d1d5db; }
        .download { color: #7c3aed; background: transparent; padding-left: 0; padding-right: 4px; }
        .hint { margin: 13px 0 0; color: #9ca3af; font-size: 12px; }
      </style>
      <div class="mask">
        <section class="dialog" role="dialog" aria-modal="true" aria-labelledby="zsxq-research-title">
          <div class="header">
            <h2 id="zsxq-research-title">添加研报</h2>
            <button class="close" type="button" aria-label="关闭">×</button>
          </div>
          <label for="zsxq-report-name">研报标题</label>
          <input id="zsxq-report-name" type="text" maxlength="160" autocomplete="off" />
          <div class="meta"></div>
          <details>
            <summary>查看转换后的 Markdown</summary>
            <textarea readonly></textarea>
          </details>
          <p class="error"></p>
          <div class="actions">
            <button class="download" type="button">仅下载 Markdown</button>
            <div class="right-actions">
              <button class="secondary cancel" type="button">取消</button>
              <button class="primary save" type="button">保存到今天</button>
            </div>
          </div>
          <p class="hint">保存到本地研报服务的 YYYYMMDD 日期文件夹；按 Enter 可直接保存。</p>
        </section>
      </div>
    `;

    const input = shadow.querySelector('input');
    const meta = shadow.querySelector('.meta');
    const preview = shadow.querySelector('textarea');
    const errorBox = shadow.querySelector('.error');
    const saveButton = shadow.querySelector('.save');
    const downloadButton = shadow.querySelector('.download');
    const cancelButton = shadow.querySelector('.cancel');
    const closeButton = shadow.querySelector('.close');
    const fullMarkdown = () => Markdown.withTitle(input.value, body, suggestedTitle);

    input.value = suggestedTitle;
    preview.value = fullMarkdown();
    meta.textContent = `正文 ${body.length} 个字符；已自动清除图标、头像、评论与操作区。`;

    let busy = false;
    const setError = (message) => {
      errorBox.textContent = message || '';
      errorBox.classList.toggle('visible', !!message);
    };

    const save = async () => {
      if (busy) return;
      const title = input.value.trim();
      if (!title) {
        setError('请输入研报标题。');
        input.focus();
        return;
      }
      if (!body) {
        setError('没有提取到正文，请展开帖子全文后重试，或使用“仅下载 Markdown”。');
        return;
      }

      busy = true;
      setError('');
      saveButton.disabled = true;
      saveButton.textContent = '保存中…';
      input.readOnly = true;

      const response = await sendMessage({
        type: 'SAVE_RESEARCH',
        title,
        markdown: fullMarkdown(),
        sourceUrl: location.href,
        topicId: getTopicKey(topic),
      });

      if (response.ok) {
        rememberAddedTopic(getTopicKey(topic));
        saveButton.textContent = '已添加';
        button.textContent = '已添加';
        button.disabled = true;
        showToast(`已添加到「${response.data?.folderName || '今天'}」：${title}。刷新近期研报页面即可查看。`);
        setTimeout(() => {
          if (activeDialog === dialog) closeActiveDialog();
          button.textContent = '已添加';
          button.disabled = false;
        }, 900);
      } else {
        busy = false;
        saveButton.disabled = false;
        saveButton.textContent = '重试保存';
        input.readOnly = false;
        setError(response.error || '保存失败。');
      }
    };

    input.addEventListener('input', () => {
      preview.value = fullMarkdown();
      setError('');
    });
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        save();
      }
      if (event.key === 'Escape') closeActiveDialog();
    });
    saveButton.addEventListener('click', save);
    cancelButton.addEventListener('click', closeActiveDialog);
    closeButton.addEventListener('click', closeActiveDialog);
    downloadButton.addEventListener('click', async () => {
      const title = input.value.trim() || suggestedTitle;
      if (!title) {
        setError('请先填写标题。');
        return;
      }
      try {
        await downloadMarkdown(title, fullMarkdown());
        showToast('Markdown 已开始下载。');
      } catch (error) {
        setError(error.message || '下载失败。');
      }
    });
    shadow.querySelector('.mask').addEventListener('click', (event) => {
      if (event.target.classList.contains('mask')) closeActiveDialog();
    });

    activeDialog = dialog;
    document.documentElement.appendChild(host);
    setTimeout(() => {
      input.focus();
      input.select();
    }, 30);
  };

  const placeButton = (topic, host) => {
    const header = topic.querySelector('app-topic-header .header-container, .header-container');
    const operationTop = header?.querySelector('.operation-top')
      || topic.querySelector('.operation-top');

    if (operationTop) {
      const summaryButton = Array.from(operationTop.children).find((element) => (
        element.classList.contains('ai-enter') || element.textContent.includes('为我总结')
      ));
      const moreButton = operationTop.querySelector(':scope > .icon');
      const reference = summaryButton || moreButton;

      if (reference) {
        if (host.nextElementSibling !== reference) operationTop.insertBefore(host, reference);
      } else if (host.parentNode !== operationTop) {
        operationTop.appendChild(host);
      }
      return true;
    }

    const operation = header?.querySelector('.operation');
    if (operation) {
      operation.insertBefore(host, operation.firstChild);
      return true;
    }

    if (header) {
      header.appendChild(host);
      return true;
    }

    // 头部结构变化时兜底：放在帖子底部，保证按钮始终可用。
    topic.appendChild(host);
    return true;
  };

  const addButton = (topic) => {
    if (topic.hidden || topic.closest('[hidden]')) return;
    // 列表外层偶尔也使用 topic-container；只给真正包含正文的最内层帖子卡片加按钮。
    if (topic.querySelector('div.topic-container')) return;

    let host = topic.querySelector(`.${BUTTON_HOST_CLASS}`);
    if (host) {
      placeButton(topic, host);
      return;
    }

    host = document.createElement('div');
    host.className = BUTTON_HOST_CLASS;
    host.setAttribute('data-zsxq-research-ui', 'true');
    Object.assign(host.style, {
      display: 'inline-flex',
      alignItems: 'center',
      flex: 'none',
      height: '23px',
      marginRight: '8px',
    });

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 23px;
        padding: 0 8px;
        border: 1px solid #7c3aed;
        border-radius: 4px;
        color: #fff;
        background: #7c3aed;
        box-shadow: 0 1px 2px rgba(124, 58, 237, .18);
        font: 500 10px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
        white-space: nowrap;
        cursor: pointer;
        transition: background-color .15s ease, border-color .15s ease;
      }
      button:hover { border-color: #6d28d9; background: #6d28d9; }
      button:active { background: #5b21b6; }
      button:focus-visible { outline: 2px solid #c4b5fd; outline-offset: 2px; }
      button:disabled { opacity: .65; cursor: default; }
    `;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '添加研报';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      openDialog(topic, button);
    }, true);
    button.addEventListener('mousedown', (event) => event.stopPropagation(), true);
    shadow.append(style, button);

    if (!placeButton(topic, host)) {
      host.remove();
      return;
    }

    // 展示文案前查询后端「已添加」记录；接口失败时保持默认文案。
    const topicKey = getTopicKey(topic);
    ensureAddedTopics().then(() => {
      if (button.isConnected && addedTopicsCache.keys.has(topicKey)) {
        button.textContent = '已添加';
      }
    });
  };

  const scanTopics = () => {
    if (!isGroupTopicPage()) return;
    document.querySelectorAll('div.topic-container').forEach(addButton);
  };

  const scheduleScan = () => {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanTopics();
    }, 120);
  };

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('popstate', scheduleScan);
  window.setInterval(scheduleScan, 2500);
  scanTopics();
})();
