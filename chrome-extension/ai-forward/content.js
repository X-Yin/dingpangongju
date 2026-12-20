// 「AI 转发」页面脚本（豆包 / 千问）
// 接收后台下发的任务：把提示词写入当前新对话输入框 → 发送 → 轮询等待 AI 输出稳定 → 提取正文 → 回传后台。
(() => {
  'use strict';

  if (window.__aiForwardContentLoaded) return;
  window.__aiForwardContentLoaded = true;

  const REPORTED_TASKS = new Set();
  const MAX_RESPONSE_WAIT_MS = 10 * 60 * 1000;
  const INPUT_WAIT_MS = 45000;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const compact = (value) => String(value || '').replace(/\s+/g, '');

  // 平台在等待回答时展示的临时占位文案（例如豆包的「正在处理」「正在思考」），不能当最终回答回传
  const isPlaceholderText = (text) => {
    const t = String(text || '').trim();
    if (!t) return true;
    if (t.length <= 40 && /^(正在|思考中|生成中|分析中|处理中|加载中|搜索中|请稍等|请稍候)/.test(t)) return true;
    if (t.length <= 40 && /^(thinking|analyzing|generating|processing|loading|searching)\b/i.test(t)) return true;
    if (/^[.。…\s]+$/.test(t)) return true;
    return false;
  };

  // 平台 UI 固定文案（侧边栏「新对话」、按钮、标题等），不能当 AI 回答
  const UI_NOISE_TEXTS = new Set([
    '新对话', '新建对话', '新聊天', '新会话', '历史记录', '搜索', '设置', '登录', '注册',
    '发送', '停止', '停止生成', '复制', '重新生成', '分享', '编辑', '删除', '更多', '收起', '展开',
    'New chat', 'Send', 'Stop', 'Copy', 'Regenerate', 'Share', 'Edit', 'Delete', 'More',
  ]);
  const isUiNoiseText = (text) => {
    const t = String(text || '').trim();
    if (!t) return true;
    if (UI_NOISE_TEXTS.has(t)) return true;
    return false;
  };

  // 是否为可用于提交的最终回答文本：排除占位文案 / UI 文案 / 过短碎片
  const isLikelyFinalText = (text) => {
    const t = String(text || '').trim();
    if (!t) return false;
    if (isPlaceholderText(t) || isUiNoiseText(t)) return false;
    if (t.length < 12 && !/[{}[\]]/.test(t)) return false;
    return true;
  };

  // 检查正文是否像未输出完的 JSON（括号/引号未闭合）→ 继续等待，避免流式输出中途提前回传
  const looksIncompleteJson = (text) => {
    const t = String(text || '').trim();
    if (!t) return true;
    const stripped = t.replace(/^```(?:json)?\s*/i, '').trim();
    if (!/^[{[]/.test(stripped)) return false;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (const ch of stripped) {
      if (inString) {
        if (escape) { escape = false; continue; }
        if (ch === '\\') { escape = true; continue; }
        if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') depth -= 1;
    }
    return depth > 0 || inString;
  };

  // 判断前缀中是否存在未闭合的 JSON 结构（说明当前位置处于流式输出的外层 JSON 内部）
  const isInsideUnclosedStructure = (prefix) => {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = 0; i < prefix.length; i += 1) {
      const ch = prefix[i];
      if (inString) {
        if (escape) { escape = false; continue; }
        if (ch === '\\') { escape = true; continue; }
        if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') depth -= 1;
    }
    return depth > 0 || inString;
  };

  // 从文本中提取完整且可解析的 JSON 对象（兼容前后带解释文字/代码块/工具栏噪声）
  // 注意：候选 JSON 前面若有未闭合外层结构，说明外层 JSON 仍在流式输出，不能把内层子对象当完整回答
  const tryExtractCompleteJson = (text) => {
    const raw = String(text || '').trim();
    if (!raw) return '';
    const stripped = raw.replace(/^```(?:json)?\s*/i, '').trim();
    for (let start = stripped.indexOf('{'); start !== -1; start = stripped.indexOf('{', start + 1)) {
      const prefix = stripped.slice(0, start);
      if (isInsideUnclosedStructure(prefix)) continue;
      let depth = 0;
      let inString = false;
      let escape = false;
      for (let i = start; i < stripped.length; i += 1) {
        const ch = stripped[i];
        if (inString) {
          if (escape) { escape = false; continue; }
          if (ch === '\\') { escape = true; continue; }
          if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') { inString = true; continue; }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            const candidate = stripped.slice(start, i + 1);
            try {
              JSON.parse(candidate);
              return candidate;
            } catch (e) {
              break;
            }
          }
        }
      }
    }
    return '';
  };

  const detectPlatform = () => (location.hostname.includes('doubao.com') ? 'doubao' : 'qwen');

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const getText = (el) => {
    if (!el) return '';
    const raw = typeof el.innerText === 'string' && el.innerText ? el.innerText : (el.textContent || '');
    return String(raw).replace(/\u00a0/g, ' ').trim();
  };

  // ==================== 输入框定位 / 写入 / 发送 ====================
  const INPUT_SELECTORS = [
    'textarea[data-testid="chat_input_input"]',
    'textarea[placeholder*="发消息"]',
    'textarea[placeholder*="输入"]',
    'textarea[placeholder*="问题"]',
    '[contenteditable="true"][data-testid="chat_input_input"]',
    '[contenteditable="true"][data-placeholder]',
    '[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"]',
    'textarea',
  ];

  const isEditableCandidate = (el) => {
    if (!el || !isVisible(el)) return false;
    if (el.disabled || el.readOnly) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 18) return false;
    return true;
  };

  const findInput = () => {
    for (const selector of INPUT_SELECTORS) {
      let nodes;
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch (e) {
        continue;
      }
      const candidates = nodes.filter(isEditableCandidate);
      if (!candidates.length) continue;
      // 取最靠近页面底部的输入框，避开顶部搜索框
      candidates.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
      if (selector.includes('editable') || selector === 'textarea') {
        const wide = candidates.find((el) => el.getBoundingClientRect().width >= 200);
        return wide || candidates[0];
      }
      return candidates[0];
    }
    return null;
  };

  const getInputText = (el) => {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return String(el.value || '');
    try {
      // 千问 Slate 编辑器内部包含 contenteditable=false 的 placeholder 节点，需排除后再判断是否为空
      const clone = el.cloneNode(true);
      clone.querySelectorAll('[data-slate-placeholder="true"]').forEach((node) => node.remove());
      return String(clone.textContent || '').replace(/[\u200B\u200C\u200D\uFEFF]/g, '');
    } catch (e) {
      return String(el.innerText || el.textContent || '').replace(/[\u200B\u200C\u200D\uFEFF]/g, '');
    }
  };

  const nativeSetValue = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    el.focus();
    if (descriptor && descriptor.set) descriptor.set.call(el, value);
    else el.value = value;
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    } catch (e) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // 判断是否为 Slate 富文本编辑器（千问输入框）：直接 execCommand/改 textContent 不会同步其内部状态，
  // 会导致发送按钮一直禁用，必须通过 paste / beforeinput 事件让编辑器走自己的输入状态更新
  const isSlateEditor = (el) => {
    try {
      if (el.getAttribute('data-slate-editor') === 'true') return true;
      if (el.querySelector && el.querySelector('[data-slate-node]')) return true;
      if (el.closest && el.closest('[data-slate-editor="true"]')) return true;
    } catch (e) { /* 忽略 */ }
    return false;
  };

  const selectAllEditable = (el) => {
    try {
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } catch (e) { /* 忽略 */ }
  };

  const waitSendEnabled = async (input, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const button = findSendButton(input);
      if (!button || !isDisabledControl(button)) return true;
      await sleep(120);
    }
    const finalButton = findSendButton(input);
    return !finalButton || !isDisabledControl(finalButton);
  };

  const fillSlateEditor = async (el, value) => {
    const expectedHead = compact(value).slice(0, 30);
    const hasExpected = () => !expectedHead || compact(getInputText(el)).includes(expectedHead);
    // 1) 优先用 paste 事件：Slate 会把剪贴板文本写入自身文档模型并启用发送按钮
    selectAllEditable(el);
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', value);
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    } catch (e) { /* 继续兜底 */ }
    await sleep(350);
    if (hasExpected() && await waitSendEnabled(el, 1500)) return true;
    // 2) paste 未生效时用 beforeinput 事件
    if (!hasExpected()) {
      selectAllEditable(el);
      try {
        el.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: value,
        }));
      } catch (e) { /* 继续兜底 */ }
      await sleep(350);
      if (hasExpected() && await waitSendEnabled(el, 1500)) return true;
    }
    return false;
  };

  const fillContentEditable = (el, value) => {
    el.focus();
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand('delete', false);
      document.execCommand('insertText', false, value);
    } catch (e) {
      // 继续走下方兜底
    }
    const expectedHead = compact(value).slice(0, 30);
    if (expectedHead && compact(getInputText(el)).includes(expectedHead)) return;

    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', value);
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    } catch (e) {
      // 继续走下方兜底
    }
    if (expectedHead && compact(getInputText(el)).includes(expectedHead)) return;

    el.focus();
    el.textContent = value;
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    } catch (e) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };

  const fillInput = async (input, value) => {
    const expectedHead = compact(value).slice(0, 30);
    const isTextareaLike = input.tagName === 'TEXTAREA' || input.tagName === 'INPUT';
    if (!isTextareaLike && isSlateEditor(input)) {
      const ok = await fillSlateEditor(input, value);
      if (ok && (!expectedHead || compact(getInputText(input)).includes(expectedHead))) {
        return;
      }
    }
    const doFill = () => {
      if (isTextareaLike) nativeSetValue(input, value);
      else fillContentEditable(input, value);
    };
    doFill();
    await sleep(250);
    if (!expectedHead || !compact(getInputText(input)).includes(expectedHead)) {
      doFill();
      await sleep(250);
    }
    const after = compact(getInputText(input));
    if (expectedHead && !after.includes(expectedHead)) {
      throw new Error('提示词写入输入框失败，可能是页面改版或输入框不可编辑');
    }
  };

  const SEND_BUTTON_SELECTORS = [
    '[data-session-switch-target="send-query"]',
    'button[data-testid="chat_input_send_button"]',
    '[data-testid="chat_input_send_button"]',
    'button[data-testid*="send"]',
    '[data-testid*="send_button"]',
    'button[aria-label*="发送"]',
    'button[aria-label*="Send" i]',
    '[role="button"][aria-label*="发送"]',
    '[role="button"][aria-label*="Send" i]',
    'button[class*="send"]',
    '[class*="send-btn"]',
    '[class*="sendBtn"]',
    '[class*="send-button"]',
    '[class*="sendButton"]',
  ];

  const isDisabledControl = (el) => {
    if (!el) return true;
    if (el.disabled) return true;
    if (el.getAttribute('aria-disabled') === 'true') return true;
    const cls = String(el.className || '');
    return /(^|[\s_-])(disabled|is-disabled)([\s_-]|$)/i.test(cls);
  };

  const findSendButton = (input) => {
    const inputRect = input?.getBoundingClientRect?.();
    for (const selector of SEND_BUTTON_SELECTORS) {
      let nodes;
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch (e) {
        continue;
      }
      const visible = nodes.filter(isVisible);
      if (!visible.length) continue;
      visible.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const da = inputRect ? Math.abs(ra.bottom - inputRect.bottom) + Math.abs(ra.right - inputRect.right) : 0;
        const db = inputRect ? Math.abs(rb.bottom - inputRect.bottom) + Math.abs(rb.right - inputRect.right) : 0;
        return da - db;
      });
      return visible[0];
    }
    // 兜底：在输入框附近找发送按钮
    const container = input?.closest('form') || input?.parentElement?.parentElement?.parentElement;
    if (container) {
      const buttons = Array.from(container.querySelectorAll('button, [role="button"]')).filter(isVisible);
      const hit = buttons.reverse().find((el) => {
        const probe = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.textContent || ''}`;
        return /发送|send|提交|submit/i.test(probe);
      });
      if (hit) return hit;
      if (buttons[0]) return buttons[0];
    }
    return null;
  };

  const waitForEnabledSendButton = async (input, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const button = findSendButton(input);
      if (button && !isDisabledControl(button)) return button;
      await sleep(200);
    }
    return null;
  };

  const getConversationSignature = () => {
    const selectors = [
      '[data-testid="receive_message"]',
      '[data-testid="message_text_content"]',
      '.flow-markdown-body',
      '.markdown-body',
      '[data-testid*="message"]',
    ];
    let count = 0;
    selectors.forEach((selector) => {
      try {
        count += document.querySelectorAll(selector).length;
      } catch (e) { /* 忽略 */ }
    });
    return count;
  };

  const pressEnter = (input) => {
    input.focus();
    const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    try {
      input.dispatchEvent(new KeyboardEvent('keydown', opts));
      input.dispatchEvent(new KeyboardEvent('keypress', opts));
      input.dispatchEvent(new KeyboardEvent('keyup', opts));
    } catch (e) { /* 忽略 */ }
  };

  const waitSent = async (input, beforeSignature, timeoutMs, beforeUrl) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      // 发送后页面可能重建输入框（如千问跳转到 /chat/<id>），用最新输入框判断是否已清空
      const currentInput = findInput() || input;
      if (!currentInput || !getInputText(currentInput).trim()) return true;
      if (getConversationSignature() > beforeSignature) return true;
      if (beforeUrl && location.href !== beforeUrl) return true;
      await sleep(150);
    }
    return false;
  };

  const sendPrompt = async (input) => {
    const beforeSignature = getConversationSignature();
    const beforeUrl = location.href;
    const button = await waitForEnabledSendButton(input, 8000);
    if (button) {
      try { button.click(); } catch (e) { /* 忽略 */ }
    }
    if (await waitSent(input, beforeSignature, 1800, beforeUrl)) return;

    pressEnter(input);
    if (await waitSent(input, beforeSignature, 2000, beforeUrl)) return;

    const retryButton = findSendButton(input);
    if (retryButton && !isDisabledControl(retryButton)) {
      try { retryButton.click(); } catch (e) { /* 忽略 */ }
    }
    if (await waitSent(input, beforeSignature, 2200, beforeUrl)) return;
    throw new Error('消息发送失败：输入框未清空，请检查平台页面状态');
  };

  // ==================== 回答内容提取 / 完成判定 ====================
  // 豆包消息节点：消息外层 [data-message-id]，消息区滚动容器 [data-testid="scroll_view"]（含 [data-testid="chat_list_wrapper"]）
  const RESPONSE_SELECTOR_GROUPS = [
    { selectors: ['[data-message-id]'], minLength: 1, messageLevel: true },
    { selectors: ['[data-message-annotation-block-id]'], minLength: 1 },
    { selectors: ['[class*="message-select-wrapper-answer"]'], minLength: 1, messageLevel: true },
    { selectors: ['[class*="answer-common-card"]', '[class*="chat-answers-card-wrap"]'], minLength: 1, messageLevel: true },
    { selectors: ['[data-testid="receive_message"]'], minLength: 1 },
    { selectors: ['[data-testid="message_text_content"]'], minLength: 1 },
    { selectors: ['.flow-markdown-body', '.markdown-body', '[class*="markdown-body"]', '[class*="markdownBody"]', '[class*="markdown-content"]', '[class*="qk-markdown"]'], minLength: 1 },
    { selectors: ['[data-role="assistant"]', '[data-testid*="assistant"]'], minLength: 5 },
    { selectors: ['[class*="answer-content"]', '[class*="response-content"]', '[class*="message-content"]'], minLength: 5 },
  ];

  const BLOCK_TAGS = new Set(['DIV', 'P', 'SECTION', 'ARTICLE', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'TABLE', 'TR', 'TD', 'TH', 'BR']);
  // 思考过程/推理块：豆包 thinking_progress + 千问 thinking-content / thinking-step / status_thinking 等
  const THINKING_SELECTORS = [
    '[data-message-selection-module="thinking_progress"]',
    '[data-testid*="thinking" i]',
    '[data-testid*="reasoning" i]',
    '[class*="thinking-"]',
    '[class*="thinking_"]',
    '[class*="reasoning-"]',
    '[class*="reasoning_"]',
    '[class*="deepThink"]',
    '[class*="deep-think"]',
    '[class*="deep_think"]',
  ];
  const THINKING_SELECTOR = THINKING_SELECTORS.join(', ');

  // 提取消息正文文本：跳过思考过程、按钮（复制/重新生成等）与隐藏节点，保留换行
  const getMessageText = (root) => {
    const out = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const t = node.nodeValue || '';
        if (t) out.push(t);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'SVG' || tag === 'BUTTON') return;
      if (node.getAttribute('role') === 'button') return;
      if (node.getAttribute('aria-hidden') === 'true' || node.hidden) return;
      if (node.style && node.style.display === 'none') return;
      if (node.matches && node.matches(THINKING_SELECTOR)) return;
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock) out.push('\n');
      for (const child of node.childNodes) walk(child);
      if (isBlock) out.push('\n');
    };
    walk(root);
    return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
  };

  const getCandidateText = (el, group) => {
    if (group.messageLevel) {
      // 消息级只返回排除思考过程/按钮后的正文；若当前只有思考过程则返回空串，不能回退 innerText 把思考内容带出来
      return getMessageText(el);
    }
    return getText(el);
  };

  const collectCandidates = (selectors, root, group) => {
    const scope = root || document;
    const seen = new Set();
    const out = [];
    selectors.forEach((selector) => {
      let nodes;
      try {
        nodes = Array.from(scope.querySelectorAll(selector));
      } catch (e) {
        return;
      }
      nodes.forEach((el) => {
        if (seen.has(el)) return;
        seen.add(el);
        if (!isVisible(el)) return;
        if (el.closest && el.closest(THINKING_SELECTOR)) return;
        const text = getCandidateText(el, group || {}).trim();
        if (!text) return;
        out.push({ el, text });
      });
    });
    out.sort((a, b) => {
      const pos = a.el.compareDocumentPosition(b.el);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    return out;
  };

  // 兜底：聊天消息列表容器（用于按「发送后新增 DOM」提取回答，兼容平台改版后 class/testid 变化）
  // 注意：只在消息列表容器内查询，避免把侧边栏「新对话」、顶部标题等 UI 文案当成回答
  const CHAT_CONTAINER_SELECTORS = [
    '[data-testid="chat_list_wrapper"]',
    '[data-testid="scroll_view"]',
    '[class*="chat_list"]',
    '[class*="chat-list"]',
    '[class*="message-list"]',
    '[class*="messageList"]',
    '[class*="chat-content"]',
    '[class*="conversation"]',
    'main',
  ];

  const findChatContainer = () => {
    for (const selector of CHAT_CONTAINER_SELECTORS) {
      let nodes;
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch (e) {
        continue;
      }
      const visible = nodes.filter((el) => {
        if (!isVisible(el)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 240 && rect.height > 120;
      });
      if (visible.length) {
        visible.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height);
        return visible[0];
      }
    }
    return null;
  };

  // 用于直接 hunt JSON 回答的节点选择器（豆包 / 千问常见消息与正文容器）
  const JSON_HUNT_SELECTORS = [
    '[data-message-id]',
    '[data-message-annotation-block-id]',
    '[class*="message-select-wrapper-answer"]',
    '[class*="answer-common-card"]',
    '[class*="chat-answers-card-wrap"]',
    '.flow-markdown-body',
    '.markdown-body',
    '[class*="markdown-body"]',
    '[class*="markdownBody"]',
    '[class*="markdown-content"]',
    '[class*="qk-markdown"]',
    '[data-testid="receive_message"]',
    '[data-testid="message_text_content"]',
    '[class*="message-content"]',
    '[class*="answer-content"]',
    '[class*="response-content"]',
    'pre',
    'code',
  ];

  const collectBaseline = () => {
    const container = findChatContainer();
    const texts = new Set();
    RESPONSE_SELECTOR_GROUPS.forEach((group) => {
      collectCandidates(group.selectors, container, group).forEach(({ text }) => texts.add(text.trim()));
    });
    const scope = container || document;
    JSON_HUNT_SELECTORS.forEach((selector) => {
      try {
        scope.querySelectorAll(selector).forEach((el) => {
          const text = getText(el).trim();
          if (text) texts.add(text);
        });
      } catch (e) { /* 忽略 */ }
    });
    const elements = new Set(container ? Array.from(container.querySelectorAll('*')) : []);
    return { texts, container, elements };
  };

  const isPromptLike = (text, prompt) => {
    const t = String(text || '').trim();
    if (!t) return false;
    if (/^#?\s*主升诊断数据/.test(t)) return true;
    const p = String(prompt || '').trim();
    if (!p) return false;
    if (p.slice(0, 60) && t.includes(p.slice(0, 60))) return true;
    const pc = compact(p);
    const tc = compact(t);
    if (tc.length >= 20 && pc.includes(tc)) return true;
    return false;
  };

  // 在指定范围内直接搜索完整的 JSON 回答（返回纯 JSON 字符串，排除提示词、思考过程与历史消息）
  const extractJsonAnswer = (scope, prompt, baseline) => {
    if (!scope) return '';
    const nodes = [];
    const seen = new Set();
    JSON_HUNT_SELECTORS.forEach((selector) => {
      let list;
      try {
        list = scope.querySelectorAll(selector);
      } catch (e) {
        return;
      }
      list.forEach((el) => {
        if (seen.has(el)) return;
        seen.add(el);
        nodes.push(el);
      });
    });
    const visibleNodes = nodes.filter((el) => {
      if (!isVisible(el)) return false;
      if (el.closest && el.closest(THINKING_SELECTOR)) return false;
      return true;
    });
    const fresh = baseline?.texts
      ? visibleNodes.filter((el) => !baseline.texts.has(getText(el).trim()))
      : visibleNodes;
    const pool = fresh.length ? fresh : visibleNodes;
    if (!pool.length) return '';
    pool.sort((a, b) => {
      const pos = a.compareDocumentPosition(b);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    // 从最新（DOM 靠后）节点往前找
    for (let i = pool.length - 1; i >= 0; i -= 1) {
      const text = getMessageText(pool[i]);
      if (!text || isPromptLike(text, prompt)) continue;
      const json = tryExtractCompleteJson(text);
      if (json) return json;
    }
    return '';
  };

  const extractTextFromScope = (scope, prompt, baseline, allowDomDiff) => {
    if (!scope) return '';
    for (const group of RESPONSE_SELECTOR_GROUPS) {
      const candidates = collectCandidates(group.selectors, scope, group)
        .map((item) => ({ ...item, text: item.text.trim() }))
        .filter((item) => item.text.length >= group.minLength
          && !isPromptLike(item.text, prompt)
          && isLikelyFinalText(item.text));
      if (!candidates.length) continue;
      const fresh = candidates.filter((item) => !baseline.texts.has(item.text));
      const pool = fresh.length ? fresh : candidates;
      if (!pool.length) continue;
      // 取 DOM 顺序最后一个（最新一条消息）
      return pool[pool.length - 1].text;
    }
    // 兜底：在聊天消息容器内找「发送后新增且非提示词」的最长文本块
    if (allowDomDiff && scope && baseline?.elements) {
      let best = '';
      const all = scope.querySelectorAll('*');
      for (const el of all) {
        if (baseline.elements.has(el)) continue;
        if (!isVisible(el)) continue;
        if (el.closest && el.closest(THINKING_SELECTOR)) continue;
        // 包含思考过程块的容器不整块取文本，避免把思考内容混进回答
        if (el.querySelector && el.querySelector(THINKING_SELECTOR)) continue;
        const tag = el.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG' || tag === 'PATH' || tag === 'BUTTON') continue;
        const text = getMessageText(el) || getText(el);
        if (!text || !isLikelyFinalText(text)) continue;
        if (isPromptLike(text, prompt)) continue;
        if (text.length > best.length) best = text.trim();
      }
      if (best) return best;
    }
    return '';
  };

  const extractResponseText = (prompt, baseline) => {
    const container = baseline?.container?.isConnected ? baseline.container : findChatContainer();
    const scopes = [];
    if (container) scopes.push(container);
    scopes.push(document);

    // 1) 先直接 hunt 完整 JSON（返回纯 JSON，忽略外层工具栏/思考过程/页面噪声）
    for (const scope of scopes) {
      const json = extractJsonAnswer(scope, prompt, baseline);
      if (json) return json;
    }
    // 2) 再按选择器提取正文文本（流式中间态 / 非 JSON 回答）
    for (let i = 0; i < scopes.length; i += 1) {
      const scope = scopes[i];
      const text = extractTextFromScope(scope, prompt, baseline, scope === container);
      if (text) return text;
    }
    return '';
  };

  const isGeneratingUi = () => {
    // 豆包生成中显示「中断发送」按钮（data-testid="chat_input_local_break_button"）
    const breakButtons = document.querySelectorAll('[data-testid="chat_input_local_break_button"], [data-testid*="break"]');
    for (const el of breakButtons) {
      if (isVisible(el)) return true;
    }
    const controls = document.querySelectorAll('button, [role="button"], [data-testid*="stop"]');
    for (const el of controls) {
      if (!isVisible(el)) continue;
      const text = (el.textContent || '').trim();
      const aria = (el.getAttribute('aria-label') || '').trim();
      const testId = el.getAttribute('data-testid') || '';
      const probe = `${text} ${aria}`.trim();
      if (probe.length > 0 && probe.length <= 30 && /停止(生成|回答|输出|思考|响应|任务)?/.test(probe)) {
        return true;
      }
      if (/stop/i.test(testId)) return true;
      if (/^stop/i.test(aria) && /生成|回答|输出|think|generat/i.test(aria)) return true;
    }
    return false;
  };

  const waitUntilIdle = async (timeoutMs = 120000) => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (!isGeneratingUi()) return true;
      await sleep(500);
    }
    return false;
  };

  // 判断完整 JSON 是否为主升诊断结果（含已知顶层字段，避免把思考过程里的示例 JSON 当最终回答）
  const KNOWN_RESULT_KEYS = [
    'ismainuprise', 'allowbuy', 'verdict', 'checks', 'operation', 'confidence', 'highlights', 'risks',
    'phase', 'tactic', 'phasename', 'focusblocks', 'positionplan', 'watchsignals',
  ];
  const looksLikeExpectedResultJson = (jsonText) => {
    try {
      const obj = JSON.parse(jsonText);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
      const keys = Object.keys(obj).map((k) => String(k).toLowerCase());
      return keys.some((key) => KNOWN_RESULT_KEYS.some((target) => key === target || key.includes(target)));
    } catch (e) {
      return false;
    }
  };

  const waitForResponse = async ({ prompt, baseline }) => {
    const startedAt = Date.now();
    let lastText = '';
    let lastJson = '';
    let lastJsonAt = 0;
    let lastLogAt = 0;
    while (Date.now() - startedAt < MAX_RESPONSE_WAIT_MS) {
      await sleep(400);
      const rawText = extractResponseText(prompt, baseline);
      const now = Date.now();
      // extractResponseText 优先返回纯 JSON；再兜底提取一次，确保拿到干净且可解析的 JSON 对象
      const json = tryExtractCompleteJson(rawText);
      const text = json || rawText;
      if (text) lastText = text;
      if (json) {
        const expected = looksLikeExpectedResultJson(json);
        if (json !== lastJson) {
          lastJson = json;
          lastJsonAt = now;
        }
        const stableJsonMs = now - lastJsonAt;
        // 主升诊断结果 JSON 完整且稳定 0.8 秒即返回（不受“停止生成”按钮识别异常影响）
        if (expected && stableJsonMs >= 800) {
          console.info(`[AI 转发] 检测到完整主升诊断 JSON 回答，长度=${json.length}`);
          return json;
        }
        // 通用 JSON 兜底：需确认页面已不在生成中且稳定 5 秒，避免把思考内容里的 JSON 示例当回答
        if (!expected && stableJsonMs >= 5000) {
          let generating = false;
          try { generating = isGeneratingUi(); } catch (e) { /* 忽略 */ }
          if (!generating) {
            console.info(`[AI 转发] 检测到完整 JSON 回答，长度=${json.length}`);
            return json;
          }
        }
      }
      if (now - lastLogAt >= 5000) {
        lastLogAt = now;
        const sample = String(lastText || '').replace(/\s+/g, ' ').slice(0, 60);
        let generating = false;
        try { generating = isGeneratingUi(); } catch (e) { /* 忽略 */ }
        console.info(`[AI 转发] 等待回答中 elapsed=${Math.round((now - startedAt) / 1000)}s 已提取=${(lastText || '').length} 生成中=${generating} 样本=${sample}`);
      }
      // 非 JSON 文本（如千问的思考过程）绝不作为最终回答回传，继续等待真正的 JSON 输出完成
    }
    throw new Error('等待 AI 返回完整 JSON 超时，未提取到有效结果');
  };

  const waitForInput = async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const input = findInput();
      if (input) return input;
      await sleep(400);
    }
    return null;
  };

  // ==================== 任务执行与回传 ====================
  const reportResult = (payload) => {
    const taskId = String(payload?.taskId || '');
    if (taskId && REPORTED_TASKS.has(taskId)) return;
    if (taskId) REPORTED_TASKS.add(taskId);
    try {
      const result = chrome.runtime.sendMessage({
        type: 'AI_FORWARD_TASK_RESULT',
        ...payload,
        ts: Date.now(),
      });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (e) {
      console.error('[AI 转发] 回传结果失败:', e);
    }
  };

  // ==================== 新建对话（点击左侧「新对话」） ====================
  const NEW_CHAT_LABELS = ['新对话', '新建对话', '新聊天', '新会话', '新的对话', '开启新对话', 'New chat'];
  const NEW_CHAT_LABELS_LC = NEW_CHAT_LABELS.map((label) => label.toLowerCase());
  const isNewChatLabel = (value) => {
    const v = String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!v) return false;
    return NEW_CHAT_LABELS_LC.some((label) => v === label || (v.length <= 16 && v.includes(label)));
  };
  const NEW_CHAT_HINT_SELECTORS = [
    // 豆包实际 DOM：<div data-testid="create_conversation_button"><div role="button">...新对话...</div></div>
    '[data-testid="create_conversation_button"]',
    '[data-testid*="new_chat"]',
    '[data-testid*="new-chat"]',
    '[data-testid*="newChat"]',
    '[data-testid*="conversation_button"]',
    '[aria-label*="新对话"]',
    '[aria-label*="新建对话"]',
    '[aria-label*="新聊天"]',
    '[title="新对话"]',
    '[title*="新对话"]',
    '[title*="新建对话"]',
    'button[class*="new-chat"]',
    'button[class*="newChat"]',
    '[class*="new-chat-btn"]',
    '[class*="newChatBtn"]',
  ];

  const findSidebarRoot = () => {
    const selectors = ['aside', 'nav', '[class*="sidebar"]', '[class*="sider"]', '[class*="side-bar"]', '[class*="sideBar"]'];
    const viewportH = window.innerHeight || 800;
    for (const selector of selectors) {
      let nodes;
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch (e) {
        continue;
      }
      const matched = nodes.filter((el) => {
        if (!isVisible(el)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width >= 120 && rect.width <= 480 && rect.left < 120 && rect.height > viewportH * 0.45;
      });
      if (matched.length) return matched[0];
    }
    return null;
  };

  // 判断是否属于「临时对话」控件或其容器，避免千问点成临时对话
  const isTemporaryControl = (node) => {
    if (!node) return false;
    try {
      const targetAttr = (node.getAttribute && node.getAttribute('data-session-switch-target')) || '';
      if (/temp|temporary|incognito/i.test(targetAttr)) return true;
      const probe = [
        node.getAttribute && node.getAttribute('aria-label'),
        node.getAttribute && node.getAttribute('title'),
        (node.textContent || '').length <= 60 ? node.textContent : '',
      ].filter(Boolean).join(' ');
      if (/临时对话|临时会话|临时聊天|temporary\s*chat/i.test(probe)) return true;
      const iconTypes = node.querySelectorAll ? node.querySelectorAll('[data-icon-type]') : [];
      for (const icon of iconTypes) {
        const type = icon.getAttribute('data-icon-type') || '';
        if (/temporary|temp[-_]?chat/i.test(type)) return true;
      }
      const uses = node.querySelectorAll ? node.querySelectorAll('use') : [];
      for (const use of uses) {
        const href = use.getAttribute('href') || use.getAttribute('xlink:href') || '';
        if (/temporary|temp[-_]?chat/i.test(href)) return true;
      }
    } catch (e) { /* 忽略 */ }
    return false;
  };

  // 已知平台的精确「新对话」入口（优先级最高，避免命中临时对话等同排控件）
  const findExplicitNewChatButton = () => {
    const explicitSelectors = [
      '[data-session-switch-target="new-chat"]',
      '[data-testid="create_conversation_button"]',
    ];
    for (const selector of explicitSelectors) {
      let nodes;
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch (e) {
        continue;
      }
      const visible = nodes.find((node) => isVisible(node));
      if (!visible) continue;
      if (selector.includes('create_conversation_button')) {
        const inner = visible.querySelector('button, a, [role="button"]');
        if (inner && isVisible(inner)) return inner;
      }
      return visible;
    }
    return null;
  };

  const findNewChatButton = () => {
    const explicit = findExplicitNewChatButton();
    if (explicit) return explicit;
    const viewportW = window.innerWidth || 1280;
    const viewportH = window.innerHeight || 800;
    const sidebarRoot = findSidebarRoot();
    const clickableOf = (el) => {
      const isClickable = (node) => Boolean(node) && (
        node.tagName === 'BUTTON'
        || node.tagName === 'A'
        || node.getAttribute('role') === 'button'
      );
      if (isClickable(el) && !isTemporaryControl(el)) return el;
      // 包裹层（如豆包 data-testid="create_conversation_button" 外层 div）内部有 role=button，优先点它；
      // 但内部按钮自身也需匹配「新对话」标签，避免像千问工具栏那样误点到旁边的临时对话按钮
      try {
        const innerButtons = Array.from(el.querySelectorAll('button, a, [role="button"]'));
        const inner = innerButtons.find((node) => {
          if (!isVisible(node) || isTemporaryControl(node)) return false;
          const probe = [
            node.textContent || '',
            node.getAttribute('aria-label') || '',
            node.getAttribute('title') || '',
          ].join(' ');
          return isNewChatLabel(probe);
        });
        if (inner) return inner;
      } catch (e) { /* 忽略 */ }
      let cur = el.parentElement;
      while (cur && cur !== document.body) {
        if (isClickable(cur) && !isTemporaryControl(cur)) return cur;
        cur = cur.parentElement;
      }
      return el;
    };
    const candidates = [];
    const seen = new Set();
    const push = (el, enforceLeftFilter) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      if (!isVisible(el)) return;
      if (isTemporaryControl(el)) return;
      const rect = el.getBoundingClientRect();
      // 没定位到侧边栏容器时，按左侧区域过滤，避免误点主内容区同名文案
      if (enforceLeftFilter && rect.left > Math.min(360, viewportW * 0.3)) return;
      if (rect.top > viewportH * 0.7) return;
      const target = clickableOf(el);
      if (isTemporaryControl(target)) return;
      const isButtonLike = target.tagName === 'BUTTON' || target.tagName === 'A' || target.getAttribute('role') === 'button';
      const visibleText = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const aria = (el.getAttribute('aria-label') || '').trim();
      const title = (el.getAttribute('title') || '').trim();
      const visibleTextMatch = isNewChatLabel(visibleText);
      const ariaTitleMatch = isNewChatLabel(aria) || isNewChatLabel(title);
      const score = (isButtonLike ? 6 : 0) + (visibleTextMatch ? 6 : 0) + (ariaTitleMatch ? 1 : 0);
      candidates.push({
        el: target,
        isButtonLike,
        visibleTextMatch,
        score,
        top: rect.top,
        left: rect.left,
      });
    };

    const collectFromScope = (scope, enforceLeftFilter) => {
      // 1) 常见属性/类名提示
      NEW_CHAT_HINT_SELECTORS.forEach((selector) => {
        let nodes;
        try {
          nodes = Array.from(scope.querySelectorAll(selector));
        } catch (e) {
          return;
        }
        nodes.forEach((el) => {
          const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
          const aria = (el.getAttribute('aria-label') || '').trim();
          const title = (el.getAttribute('title') || '').trim();
          if (isNewChatLabel(text) || isNewChatLabel(aria) || isNewChatLabel(title)) push(el, enforceLeftFilter);
        });
      });

      // 2) 文本/aria-label/title 匹配（兼容平台无 testid 的 DOM）
      let nodes = [];
      try {
        nodes = Array.from(scope.querySelectorAll('button, a, [role="button"], [data-testid], div, span'));
      } catch (e) {
        nodes = [];
      }
      for (const el of nodes) {
        if (el.children && el.children.length > 6) continue;
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const aria = (el.getAttribute('aria-label') || '').trim();
        const title = (el.getAttribute('title') || '').trim();
        if (isNewChatLabel(text) || isNewChatLabel(aria) || isNewChatLabel(title)) push(el, enforceLeftFilter);
      }
    };

    if (sidebarRoot) collectFromScope(sidebarRoot, false);
    // 侧边栏容器识别偏差时（或未识别到侧边栏），再从整页左侧区域兜底扫描
    if (!candidates.length) collectFromScope(document, true);

    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      // 优先「按钮形态 + 可见文字就是新对话」的菜单项；其次分数；最后取更靠上（菜单顶部按钮）
      const aPrimary = a.isButtonLike && a.visibleTextMatch ? 1 : 0;
      const bPrimary = b.isButtonLike && b.visibleTextMatch ? 1 : 0;
      if (bPrimary !== aPrimary) return bPrimary - aPrimary;
      if (b.score !== a.score) return b.score - a.score;
      return (a.top - b.top) || (a.left - b.left);
    });
    return candidates[0].el;
  };

  const countVisibleMessages = () => Array.from(document.querySelectorAll(
    '[data-message-id], [data-testid="receive_message"], .flow-markdown-body, .markdown-body'
  )).filter((el) => isVisible(el) && getText(el).trim().length > 1).length;

  const hasVisibleMessages = () => countVisibleMessages() > 0;

  const startNewChat = async () => {
    const beforeCount = countVisibleMessages();
    const button = findNewChatButton();
    if (!button) {
      console.warn('[AI 转发] 未找到左侧「新对话」按钮');
      return beforeCount === 0;
    }
    const beforeUrl = location.href;
    console.info('[AI 转发] 点击左侧「新对话」按钮', button.getAttribute('data-testid') || button.tagName);
    try {
      button.click();
    } catch (e) {
      try {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      } catch (e2) { /* 忽略 */ }
    }
    const clickedAt = Date.now();
    await sleep(700);
    const deadline = clickedAt + 6000;
    while (Date.now() < deadline) {
      const count = countVisibleMessages();
      if (count === 0) {
        await sleep(300);
        return true;
      }
      if (location.href !== beforeUrl && Date.now() - clickedAt > 1200) {
        await sleep(400);
        return true;
      }
      await sleep(250);
    }
    // 已找到并点击了有效的新对话按钮（如豆包 create_conversation_button），即使旧消息节点因缓存/路由暂未清空也继续
    console.warn('[AI 转发] 点击「新对话」后未检测到消息清空/路由变化，继续写入输入框');
    await sleep(300);
    return true;
  };

  // 点击「新对话」若触发整页刷新，用 sessionStorage 暂存任务，新页面加载后自动续跑
  const PENDING_TASK_KEY = '__aiForwardPendingTaskV1';
  const savePendingTask = (task) => {
    try {
      sessionStorage.setItem(PENDING_TASK_KEY, JSON.stringify({ ...task, savedAt: Date.now() }));
    } catch (e) { /* 忽略 */ }
  };
  const clearPendingTask = () => {
    try {
      sessionStorage.removeItem(PENDING_TASK_KEY);
    } catch (e) { /* 忽略 */ }
  };
  const tryResumePendingTask = () => {
    try {
      const raw = sessionStorage.getItem(PENDING_TASK_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      clearPendingTask();
      if (!saved || !saved.taskId || !saved.prompt) return;
      if (Date.now() - (saved.savedAt || 0) > 120000) return;
      if (window.__aiForwardRunningTaskId) return;
      window.__aiForwardRunningTaskId = saved.taskId;
      console.info('[AI 转发] 检测到新对话刷新后的待执行任务，自动继续');
      runTask({
        taskId: saved.taskId,
        reqId: saved.reqId,
        platform: saved.platform || detectPlatform(),
        prompt: saved.prompt,
        skipNewChat: true,
      });
    } catch (e) {
      clearPendingTask();
    }
  };

  const runTask = async ({ taskId, reqId, platform, prompt, skipNewChat = false }) => {
    const label = platform === 'doubao' ? '豆包' : '千问';
    try {
      const firstInput = await waitForInput(INPUT_WAIT_MS);
      if (!firstInput) {
        throw new Error(`未找到${label}输入框，请确认已登录${label}且页面已正常加载`);
      }
      if (!skipNewChat) {
        savePendingTask({ taskId, reqId, platform, prompt });
        let clicked = false;
        try {
          clicked = await startNewChat();
        } finally {
          // 未发生整页刷新时立即清除；若发生刷新，旧脚本被销毁，新脚本会从 sessionStorage 恢复任务
          clearPendingTask();
        }
        if (!clicked && hasVisibleMessages()) {
          throw new Error(`未找到${label}左侧「新对话」按钮，无法新建对话，请展开左侧菜单并刷新页面后重试`);
        }
      } else {
        clearPendingTask();
      }
      // 点击新对话后输入框可能被重新渲染，重新获取
      const input = (await waitForInput(10000)) || findInput();
      if (!input) throw new Error(`点击「新对话」后未找到${label}输入框，请刷新页面后重试`);
      // 复用的已有标签页可能正在生成上一条回答，先等它结束再发送，避免按钮/输入框状态冲突
      const idle = await waitUntilIdle();
      if (!idle) throw new Error(`${label}当前仍在生成上一条回答，请等待结束后重试`);
      const baseline = collectBaseline();
      await fillInput(input, prompt);
      console.info(`[AI 转发] 已写入提示词，准备发送（${label}）`);
      await sendPrompt(input);
      console.info(`[AI 转发] 已发送，等待回答（${label}）`);
      const content = await waitForResponse({ prompt, baseline });
      if (!content || !isLikelyFinalText(content)) {
        const preview = String(content || '').trim().slice(0, 30);
        throw new Error(`未提取到有效的 AI 回答内容${preview ? `（最后提取到：${preview}）` : ''}，请刷新${label}页面后重试`);
      }
      reportResult({ taskId, reqId, platform, ok: true, content });
    } catch (e) {
      reportResult({
        taskId,
        reqId,
        platform,
        ok: false,
        error: e?.message || String(e),
      });
    } finally {
      if (window.__aiForwardRunningTaskId === taskId) {
        window.__aiForwardRunningTaskId = null;
      }
    }
  };

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.type !== 'AI_FORWARD_RUN') return false;
    const { taskId, reqId, platform, prompt } = message;
    if (!taskId || !prompt) {
      sendResponse({ accepted: false, error: '缺少任务参数' });
      return false;
    }
    if (window.__aiForwardRunningTaskId) {
      sendResponse({ accepted: false, error: '当前页面已有分析任务进行中' });
      return false;
    }
    window.__aiForwardRunningTaskId = taskId;
    sendResponse({ accepted: true, taskId });
    runTask({
      taskId,
      reqId,
      platform: platform || detectPlatform(),
      prompt,
    });
    return false;
  });

  tryResumePendingTask();
})();
