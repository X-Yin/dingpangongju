import { isValidElement } from 'react';

// 不同类型 toast 的默认停留时长（0 表示不自动关闭）
const DEFAULT_DURATION = {
  success: 2600,
  info: 2800,
  warning: 3200,
  error: 3800,
  loading: 0,
};

const MAX_VISIBLE = 5;
const EXIT_DURATION = 340;

let toasts = [];
let seed = 0;
const listeners = new Set();

const emit = () => listeners.forEach((listener) => listener());

export const subscribe = (listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getSnapshot = () => toasts;

export const closeToast = (id) => {
  const target = toasts.find((item) => item.id === id);
  if (!target || target.leaving) return;
  toasts = toasts.map((item) => (item.id === id ? { ...item, leaving: true } : item));
  emit();
  window.setTimeout(() => {
    toasts = toasts.filter((item) => item.id !== id);
    emit();
  }, EXIT_DURATION);
};

const destroy = (key) => {
  const targets = key === undefined ? toasts : toasts.filter((item) => item.key === key);
  targets.forEach((item) => closeToast(item.id));
};

// 兼容 antd message 的多种入参写法：
// toast.success('文案') / toast.success('文案', 3) / toast.success({ content, key, duration })
const normalizeArgs = (content, options) => {
  if (content && typeof content === 'object' && !isValidElement(content) && 'content' in content) {
    return { payload: content.content, options: { ...content, ...(options || {}) } };
  }
  return {
    payload: content,
    options: typeof options === 'number' ? { duration: options } : { ...(options || {}) },
  };
};

const show = (type, content, options) => {
  const normalized = normalizeArgs(content, options);
  const extra = normalized.options || {};
  const payload = normalized.payload;
  const duration = extra.duration === undefined ? DEFAULT_DURATION[type] ?? 2800 : extra.duration;

  // 同一个 key 复用同一条 toast，平滑替换内容与状态（如 loading -> success）
  if (extra.key) {
    const existing = toasts.find((item) => item.key === extra.key && !item.leaving);
    if (existing) {
      toasts = toasts.map((item) =>
        item.id === existing.id
          ? { ...item, type, content: payload, duration, version: item.version + 1, leaving: false }
          : item
      );
      emit();
      return () => closeToast(existing.id);
    }
  }

  const alive = toasts.filter((item) => !item.leaving);
  if (alive.length >= MAX_VISIBLE) {
    closeToast(alive[0].id);
  }

  const item = {
    id: `gt-toast-${(seed += 1)}`,
    key: extra.key,
    type,
    content: payload,
    duration,
    version: 0,
    leaving: false,
  };
  toasts = [...toasts, item];
  emit();

  return () => closeToast(item.id);
};

const toast = {
  success: (content, options) => show('success', content, options),
  error: (content, options) => show('error', content, options),
  warning: (content, options) => show('warning', content, options),
  warn: (content, options) => show('warning', content, options),
  info: (content, options) => show('info', content, options),
  loading: (content, options) => show('loading', content, options),
  open: (config = {}) => show(config.type || 'info', config.content, config),
  destroy,
};

export default toast;
