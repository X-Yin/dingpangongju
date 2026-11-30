import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { closeToast, getSnapshot, subscribe } from './store';
import './index.scss';

const ICONS = {
  success: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        className="gt-toast__check"
        d="M4.8 12.6l4.4 4.4L19.2 7.2"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  error: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M7 7l10 10M17 7L7 17" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  ),
  warning: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 5.6v7.6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="12" cy="17.6" r="1.35" fill="currentColor" />
    </svg>
  ),
  info: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 10.8v6.4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="12" cy="6.9" r="1.35" fill="currentColor" />
    </svg>
  ),
  loading: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.4" stroke="currentColor" strokeWidth="2.6" opacity="0.2" />
      <path d="M20.4 12A8.4 8.4 0 0 0 12 3.6" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  ),
};

const ToastSlot = ({ item }) => {
  const innerRef = useRef(null);
  const remainingRef = useRef(item.duration);
  const [height, setHeight] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    remainingRef.current = item.duration;
  }, [item.version, item.duration]);

  useEffect(() => {
    if (!item.duration || item.leaving || paused) return undefined;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => closeToast(item.id), remainingRef.current);
    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAt));
    };
  }, [item.id, item.version, item.duration, item.leaving, paused]);

  useEffect(() => {
    const node = innerRef.current;
    if (!node) return undefined;
    const sync = () => setHeight(node.offsetHeight);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, [item.content, item.type]);

  return (
    <div
      className="gt-toast-slot"
      style={{
        height: item.leaving ? 0 : height || 'auto',
        paddingBottom: item.leaving ? 0 : 12,
      }}
    >
      <div
        ref={innerRef}
        className={`gt-toast gt-toast--${item.type}${item.leaving ? ' is-leaving' : ''}`}
        role="status"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        <span className="gt-toast__icon">{ICONS[item.type] || ICONS.info}</span>
        <div className="gt-toast__content">{item.content}</div>
        {item.type !== 'loading' && (
          <button type="button" className="gt-toast__close" onClick={() => closeToast(item.id)} aria-label="关闭提示">
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M7.5 7.5l9 9M16.5 7.5l-9 9" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
};

const ToastHost = () => {
  const items = useSyncExternalStore(subscribe, getSnapshot);

  return (
    <div className="gt-toast-host" aria-live="polite">
      {items.map((item) => (
        <ToastSlot key={item.id} item={item} />
      ))}
    </div>
  );
};

export default ToastHost;
