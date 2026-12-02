// 周期思考提醒弹窗的共享配置：弹出时间存 localStorage，默认 14:30
// 组件（PeriodThinkingReminder）与 Debug 面板（DebugPanel）共用，避免两处硬编码键名

// localStorage 键：弹窗时间（HH:mm）
export const PERIOD_THINKING_TIME_KEY = 'period_thinking_reminder_time';
// 默认弹出时间：下午两点半
export const PERIOD_THINKING_DEFAULT_TIME = '14:30';
// Debug 面板修改时间后广播的事件
export const PERIOD_THINKING_TIME_CHANGED = 'period-thinking-time-changed';
// Debug 面板「立即弹出」事件
export const PERIOD_THINKING_TEST = 'period-thinking-test';

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// 读取已配置的弹出时间，非法值回退默认 14:30
export const readPeriodThinkingTime = () => {
  try {
    const raw = localStorage.getItem(PERIOD_THINKING_TIME_KEY);
    if (raw && TIME_PATTERN.test(raw)) return raw;
  } catch {
    // localStorage 不可用时用默认值
  }
  return PERIOD_THINKING_DEFAULT_TIME;
};
