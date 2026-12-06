// 训练营回放 → 全局诊断弹窗桥接（2026-12-06 用户要求）
// 训练营回放在命中买点/卖点时，不再使用训练营自带的弹窗，而是把结果注入 App 根组件挂载的
// GlobalDiagnosisAlert（全局买点/卖点诊断卡片），保证「回放看到的卡片」与「线上看到的卡片」是同一个组件。
//   - pushReplayDiagnosis：训练营 → 全局卡片（buy / sell）
//   - registerReplaySimPositionHandler：训练营挂载时注册「模拟持仓」读写能力，供全局买点卡片里的
//     「增加模拟持仓」模块调用（持仓数据仍由训练营页面持有并持久化）
const EVENT_NAME = 'gda-replay-diagnosis';

export const pushReplayDiagnosis = (alert) => {
  if (!alert) return;
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: alert }));
};

export const subscribeReplayDiagnosis = (handler) => {
  const listener = (e) => handler(e?.detail || null);
  window.addEventListener(EVENT_NAME, listener);
  return () => window.removeEventListener(EVENT_NAME, listener);
};

// 模拟持仓桥：训练营页面挂载时注册，卸载时注销
let simPositionHandler = null;

export const registerReplaySimPositionHandler = (handler) => {
  simPositionHandler = handler;
  return () => {
    if (simPositionHandler === handler) simPositionHandler = null;
  };
};

export const getReplaySimPositionHandler = () => simPositionHandler;
