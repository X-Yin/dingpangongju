// 训练营模式筛选（2026-12-06 用户要求）
// 与开盘实战页「切换模式」完全一致的四个模式 + 多选模式，但使用**独立存储**：
//   前端：localStorage（tc_strategy_mode / tc_strategy_modes）+ CustomEvent 广播
//   后端：data/training_camp_strategy_mode.json（/training_camp/strategy_mode(s)）
// 训练营切换模式只影响回放页的买卖点卡片提醒，不会改变线上诊断/飞书所使用的策略模式。
import { useEffect, useState } from 'react';
import axios from 'axios';

export const MODE_TECH_ATTACK = 'tech_attack';
export const MODE_EXTREME_WIN = 'hot_money_extreme_win';
export const MODE_WASH_FUSION = 'wash_fusion_extreme_odds';
export const MODE_ICE_REBOUND = 'ice_rebound';
export const MODE_MULTI = 'multi_mode';

export const CAMP_MODE_OPTIONS = [
  { value: MODE_TECH_ATTACK, label: '科技进攻' },
  { value: MODE_EXTREME_WIN, label: '情绪游资-极致胜率' },
  { value: MODE_WASH_FUSION, label: '情绪游资-极致赔率' },
  { value: MODE_ICE_REBOUND, label: '冰点反弹' },
  { value: MODE_MULTI, label: '多选模式' },
];

// 多选弹窗可勾选的模式（排除 multi_mode 标记自身）
export const CAMP_MULTI_CHECKABLE_OPTIONS = CAMP_MODE_OPTIONS.filter((o) => o.value !== MODE_MULTI);

export const getCampModeLabel = (mode) => CAMP_MODE_OPTIONS.find((o) => o.value === mode)?.label || mode;

const STORAGE_KEY = 'tc_strategy_mode';
const MODES_STORAGE_KEY = 'tc_strategy_modes';
const EVENT_NAME = 'tc-strategy-mode-change';
const MODES_EVENT_NAME = 'tc-strategy-modes-change';

const normalize = (value) => (CAMP_MULTI_CHECKABLE_OPTIONS.some((o) => o.value === value) ? value : MODE_TECH_ATTACK);

export const normalizeCampModeList = (list) => {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  list.forEach((m) => {
    const next = normalize(m);
    if (next !== MODE_MULTI && !seen.has(next)) {
      seen.add(next);
      out.push(next);
    }
  });
  return out;
};

const readStored = () => {
  try {
    return normalize(localStorage.getItem(STORAGE_KEY));
  } catch {
    return MODE_TECH_ATTACK;
  }
};

let current = readStored();

export const getCampMode = () => current;

// 多选列表（非空时生效模式集合 = 列表内全部模式）
let currentModes = (() => {
  try {
    return normalizeCampModeList(JSON.parse(localStorage.getItem(MODES_STORAGE_KEY) || '[]'));
  } catch {
    return [];
  }
})();

export const getCampModes = () => [...currentModes];

// 当前生效的模式集合（与后端 getTrainingCampModes 口径一致）
export const getActiveCampModes = () => (currentModes.length > 0 ? [...currentModes] : [current]);

export const setCampMode = (mode) => {
  const next = normalize(mode);
  current = next;
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* 忽略存储失败 */ }
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  axios.post('/training_camp/strategy_mode', { mode: next }).catch(() => {});
  return next;
};

export const setCampModes = (list) => {
  currentModes = normalizeCampModeList(list);
  if (currentModes.length > 0) current = currentModes[0];
  try { localStorage.setItem(MODES_STORAGE_KEY, JSON.stringify(currentModes)); } catch { /* 忽略存储失败 */ }
  window.dispatchEvent(new CustomEvent(MODES_EVENT_NAME, { detail: [...currentModes] }));
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: current }));
  axios.post('/training_camp/strategy_modes', { modes: currentModes }).catch(() => {});
  return [...currentModes];
};

// 与后端对账（页面展示的模式 = 后端实际诊断的模式）
export const loadCampModesFromBackend = async () => {
  try {
    const r = await axios.get('/training_camp/strategy_mode');
    const data = r.data?.data || {};
    current = normalize(data.mode);
    currentModes = normalizeCampModeList(data.modes);
    try {
      localStorage.setItem(STORAGE_KEY, current);
      localStorage.setItem(MODES_STORAGE_KEY, JSON.stringify(currentModes));
    } catch { /* 忽略存储失败 */ }
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: current }));
    window.dispatchEvent(new CustomEvent(MODES_EVENT_NAME, { detail: [...currentModes] }));
  } catch {
    /* 后端不可用时继续使用本地缓存 */
  }
};

export const useCampMode = () => {
  const [mode, setModeState] = useState(getCampMode);
  useEffect(() => {
    const handler = (e) => setModeState(e?.detail ? normalize(e.detail) : getCampMode());
    window.addEventListener(EVENT_NAME, handler);
    return () => window.removeEventListener(EVENT_NAME, handler);
  }, []);
  return mode;
};

export const useCampModes = () => {
  const [modes, setModesState] = useState(getCampModes);
  useEffect(() => {
    const handler = (e) => setModesState(Array.isArray(e?.detail) ? normalizeCampModeList(e.detail) : getCampModes());
    window.addEventListener(MODES_EVENT_NAME, handler);
    return () => window.removeEventListener(MODES_EVENT_NAME, handler);
  }, []);
  return modes;
};
