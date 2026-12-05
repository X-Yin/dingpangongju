(() => {
  'use strict';

  const EMOJI_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/gu;
  const EMOJI_VARIATION_RE = /[\uFE0E\uFE0F\u200D\u20E3]/g;

  const cleanText = (value) => String(value || '')
    .replace(EMOJI_RE, '')
    .replace(EMOJI_VARIATION_RE, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const isIgnored = (element) => {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
    if (element.hasAttribute('data-zsxq-research-ui')) return true;

    const tag = element.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'svg', 'button', 'input', 'textarea', 'select', 'app-topic-header', 'app-topic-footer', 'app-comment-box'].includes(tag)) {
      return true;
    }

    const className = String(element.className || '').toLowerCase();
    const ignoredClassParts = [
      'avatar',
      'emoji',
      'icon',
      'operation',
      'comment-box',
      'morecomment',
      'like-user',
      'author-info',
      'topic-header',
      'text-title',
      'topic-title',
      'showall',
      'ellipsis',
      'share-wrapper',
      'referenced-topic',
      'audio-player',
      'video-gallery',
      'vote-pk',
      'question-status',
      'answer-question',
      'join-time',
      'topic-time',
    ];
    return ignoredClassParts.some((part) => className.includes(part));
  };

  const getImageUrl = (image) => {
    const url = image.getAttribute('data-src')
      || image.getAttribute('data-original')
      || image.currentSrc
      || image.getAttribute('src')
      || '';
    if (!/^https?:\/\//i.test(url)) return '';
    if (/avatar|emoji|icon|logo|sprite/i.test(url)) return '';
    return url;
  };

  const renderInline = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue.replace(EMOJI_RE, '').replace(EMOJI_VARIATION_RE, '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE || isIgnored(node)) return '';

    const element = node;
    const tag = element.tagName.toLowerCase();

    if (tag === 'br') return '\n';
    if (tag === 'img') {
      const url = getImageUrl(element);
      return url ? `\n\n![研报图片](${url})\n\n` : '';
    }

    let content = Array.from(element.childNodes).map(renderInline).join('');

    if (tag === 'a') {
      const href = element.getAttribute('href') || '';
      const text = cleanText(content);
      if (!text) return '';
      return /^https?:\/\//i.test(href) ? `[${text}](${href})` : text;
    }
    if (tag === 'strong' || tag === 'b') return content.trim() ? `**${content.trim()}**` : '';
    if (tag === 'em' || tag === 'i') return content.trim() ? `*${content.trim()}*` : '';
    if (tag === 'del' || tag === 's') return content.trim() ? `~~${content.trim()}~~` : '';
    if (tag === 'code' && element.parentElement?.tagName.toLowerCase() !== 'pre') {
      return content.trim() ? `\`${content.trim()}\`` : '';
    }
    return content;
  };

  const getCellText = (cell) => cleanText(
    Array.from(cell.childNodes).map(renderInline).join('')
      .replace(/\|/g, '\\|')
      .replace(/\n+/g, ' ')
  );

  const renderTable = (table) => {
    const rows = Array.from(table.querySelectorAll('tr'))
      .map((row) => Array.from(row.querySelectorAll('th, td')).map(getCellText))
      .filter((cells) => cells.some(Boolean));
    if (!rows.length) return '';

    const columnCount = Math.max(...rows.map((row) => row.length));
    const normalized = rows.map((row) => Array.from({ length: columnCount }, (_, i) => row[i] || ''));
    const header = normalized[0];
    const separator = Array.from({ length: columnCount }, () => '---');
    const lines = [
      `| ${header.join(' | ')} |`,
      `| ${separator.join(' | ')} |`,
      ...normalized.slice(1).map((row) => `| ${row.join(' | ')} |`),
    ];
    return `\n\n${lines.join('\n')}\n\n`;
  };

  const renderNode = (node, listContext = null) => {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue.replace(EMOJI_RE, '').replace(EMOJI_VARIATION_RE, '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE || isIgnored(node)) return '';

    const element = node;
    const tag = element.tagName.toLowerCase();

    if (tag === 'table') return renderTable(element);
    if (tag === 'hr') return '\n\n---\n\n';
    if (tag === 'br') return '\n';
    if (tag === 'img') {
      const url = getImageUrl(element);
      return url ? `\n\n![研报图片](${url})\n\n` : '';
    }
    if (tag === 'pre') {
      const code = element.innerText || element.textContent || '';
      const language = element.querySelector('code')?.className.match(/language-([\w-]+)/)?.[1] || '';
      return `\n\n\`\`\`${language}\n${code.trim()}\n\`\`\`\n\n`;
    }
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      return `\n\n${'#'.repeat(level)} ${cleanText(renderInline(element))}\n\n`;
    }
    if (tag === 'li') {
      const prefix = listContext?.ordered ? `${listContext.index}. ` : '- ';
      const value = cleanText(Array.from(element.childNodes).map((child) => renderNode(child)).join(''));
      return `\n${prefix}${value}\n`;
    }
    if (tag === 'ul' || tag === 'ol') {
      return `\n\n${Array.from(element.children).map((child, index) => {
        if (child.tagName.toLowerCase() !== 'li') return renderNode(child);
        return renderNode(child, { ordered: tag === 'ol', index: index + 1 }).trim();
      }).join('\n')}\n\n`;
    }
    if (tag === 'blockquote') {
      const value = cleanText(Array.from(element.childNodes).map(renderNode).join(''));
      const quoted = value.split('\n').map((line) => `> ${line}`).join('\n');
      return `\n\n${quoted}\n\n`;
    }

    const inlineTags = ['a', 'strong', 'b', 'em', 'i', 'del', 's', 'code', 'span', 'e'];
    if (inlineTags.includes(tag)) return renderInline(element);

    const content = Array.from(element.childNodes).map((child) => renderNode(child)).join('');
    if (['p', 'div', 'section', 'article', 'tr', 'header'].includes(tag)) {
      const value = content.trim();
      return value ? `\n\n${value}\n\n` : '';
    }
    return content;
  };

  const extractBody = (topic) => {
    const selectors = [
      'app-talk-content .talk-content-container',
      '.talk-content-container',
      'app-answer-content .answer-content-container',
      '.answer-content-container',
      'app-question-content .question-content-container',
      '.question-content-container',
      '.article-content',
      '.topic-text',
      '.content',
    ];

    let target = null;
    for (const selector of selectors) {
      const candidates = Array.from(topic.querySelectorAll(selector))
        .filter((element) => !element.closest('[data-zsxq-research-ui]'));
      if (candidates.length) {
        target = candidates.sort((a, b) => (b.innerText || '').length - (a.innerText || '').length)[0];
        break;
      }
    }
    target ||= topic;

    const clone = target.cloneNode(true);
    clone.querySelectorAll('*').forEach((element) => {
      if (isIgnored(element)) element.remove();
    });

    const markdown = cleanText(Array.from(clone.childNodes).map((child) => renderNode(child)).join(''))
      .replace(/^---\n{2,}/, '')
      .replace(/\n{3,}/g, '\n\n');

    if (markdown) return markdown;

    // 某些主题把正文放在自定义元素或特殊 class 中；兜底只取直接可见文本。
    return cleanText(target.innerText || target.textContent || '');
  };

  const suggestTitle = (topic, body) => {
    const titleSelectors = ['.text-title', '.topic-title', 'h1', 'h2', 'h3'];
    for (const selector of titleSelectors) {
      const element = topic.querySelector(selector);
      const title = cleanText(element?.innerText || element?.textContent || '');
      if (title && title.length <= 120 && !/知识星球/.test(title)) return title;
    }

    const firstLine = String(body || '')
      .split('\n')
      .map((line) => line.replace(/^#{1,6}\s*/, '').replace(/[*_`>]/g, '').trim())
      .find(Boolean) || '知识星球研报';
    return firstLine.slice(0, 60);
  };

  const withTitle = (title, body, originalTitle = '') => {
    const cleanTitle = cleanText(title).replace(/\s+/g, ' ');
    let cleanBody = String(body || '').trim();
    const firstLine = cleanBody.split('\n')[0] || '';
    const firstLineTitle = firstLine.replace(/^#{1,6}\s*/, '').trim();
    const duplicatedTitles = new Set([cleanTitle, cleanText(originalTitle)].filter(Boolean));
    if (duplicatedTitles.has(firstLineTitle)) {
      cleanBody = cleanBody.split('\n').slice(1).join('\n').replace(/^\s+/, '');
    }
    return [`# ${cleanTitle}`, cleanBody].filter(Boolean).join('\n\n').trim() + '\n';
  };

  globalThis.ZsxqResearchMarkdown = {
    extractBody,
    suggestTitle,
    withTitle,
    cleanText,
  };
})();
