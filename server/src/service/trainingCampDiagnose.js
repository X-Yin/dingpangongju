// 训练营回放买卖点诊断（与线上同一套逻辑，2026-12-06 用户要求）
//   买点：
//     tech_attack              → buySellBacktest/diagnose/buyPoint.runBuyPointDiagnosis（线上科技进攻同口径镜像）
//     hot_money_extreme_win    → hotMoneyExtremeWin.scanExtremeWinDaySignals（复用线上逐桶打分/买点条件）
//     wash_fusion_extreme_odds → washFusionLive.scanWashFusionDaySignals（复用线上候选池/逐分钟扫描/买点条件）
//     ice_rebound              → getIceReboundBuySignal 的当日买点事件（线上常驻服务同一函数）
//   卖点：
//     hot_money_extreme_win    → checkExtremeWinSellPointDetailed（回放日期 + 分钟）
//     首板/二板起爆            → checkFirst/SecondBoardWashSellPointDetailed（回放日期 + 分钟）
//     科技进攻 / 冰点反弹      → 前端回放镜像 utils/sellPointChecks.js（科技进攻口径，冰点反弹传 costLinePct=0）
// 训练营能命中的时点，线上同数据在同一分钟也必然命中。
const { loadTrainingCampData } = require('./trainingCamp');
const { runBuyPointDiagnosis } = require('./buySellBacktest/diagnose/buyPoint');
const { scanExtremeWinDaySignals, checkExtremeWinSellPointDetailed } = require('./hotMoneyExtremeWin');
const { scanWashFusionDaySignals } = require('./washFusionLive');
const { getIceReboundBuySignal } = require('./buySellBacktest/engine/iceReboundFirstHitBacktest');
const { checkFirstBoardWashSellPointDetailed, checkSecondBoardWashSellPointDetailed } = require('./firstBoardWashSell');

const MODE_TECH_ATTACK = 'tech_attack';
const MODE_EXTREME_WIN = 'hot_money_extreme_win';
const MODE_WASH_FUSION = 'wash_fusion_extreme_odds';
const MODE_ICE_REBOUND = 'ice_rebound';

const MODE_LABELS = {
  [MODE_TECH_ATTACK]: '科技进攻',
  [MODE_EXTREME_WIN]: '情绪游资-极致胜率',
  [MODE_WASH_FUSION]: '情绪游资-极致赔率',
  [MODE_ICE_REBOUND]: '冰点反弹',
};

// 各模式买点命中后，模拟持仓应使用的卖点策略（与线上 resolveSellStrategy 一致）
const MODE_DEFAULT_SELL_STRATEGY = {
  [MODE_TECH_ATTACK]: 'tech_attack',
  [MODE_EXTREME_WIN]: 'extreme_win_pro',
  [MODE_WASH_FUSION]: 'first_board_wash',
  [MODE_ICE_REBOUND]: 'ice_rebound',
};

const minuteToTimeKey = (minute) => {
  const m = Number(minute);
  if (!Number.isFinite(m) || m <= 0) return '';
  const hh = String(Math.floor(m / 100)).padStart(2, '0');
  const mm = String(m % 100).padStart(2, '0');
  return `${hh}${mm}00`;
};

const fmtMinute = (minute) => {
  const m = Number(minute);
  if (!Number.isFinite(m) || m <= 0) return '--:--';
  return `${String(Math.floor(m / 100)).padStart(2, '0')}:${String(m % 100).padStart(2, '0')}`;
};

const wrapSignal = (mode, signal) => ({
  mode,
  modeLabel: MODE_LABELS[mode] || mode,
  minute: signal.minute,
  timeKey: minuteToTimeKey(signal.minute),
  displayTime: fmtMinute(signal.minute),
  checks: signal.checks || [],
  allPassed: true,
  passedCount: signal.passedCount != null ? signal.passedCount : (signal.checks || []).filter((c) => c.passed).length,
  totalCheckCount: signal.totalCheckCount != null ? signal.totalCheckCount : (signal.checks || []).length,
  conclusion: signal.conclusion || '',
  stocks: signal.stocks || [],
  sellStrategy: signal.sellStrategy || MODE_DEFAULT_SELL_STRATEGY[mode] || 'tech_attack',
});

// ===== 科技进攻：按回放时间桶逐桶诊断（与前端原口径一致，allPassed 即命中）=====
const scanTechAttackDaySignals = async (dateStr) => {
  const campData = await loadTrainingCampData(dateStr);
  if (!campData || campData.success === false) return [];
  const buckets = campData.timeBuckets || [];
  const signals = [];
  let prevHit = false;
  for (let i = 1; i < buckets.length; i += 1) {
    const result = runBuyPointDiagnosis(buckets, i, campData);
    const hit = result && result.data && result.data.allPassed === true;
    if (hit && !prevHit) {
      signals.push({
        minute: buckets[i].minute,
        checks: result.data.checks || [],
        passedCount: result.data.passedCount,
        totalCheckCount: result.data.totalCheckCount,
        conclusion: result.data.conclusion || '前置买点条件全部通过，可以出手',
        stocks: [],
      });
    }
    prevHit = hit;
  }
  return signals;
};

// ===== 冰点反弹：线上 getIceReboundBuySignal 的当日买点事件（全天仅一次）=====
const scanIceReboundDaySignals = async (dateStr) => {
  const signal = await getIceReboundBuySignal({ dateStr, excludeCodes: [], strict: false });
  if (!signal || signal.success === false || !signal.dayEvent || !signal.dayEvent.event) return [];
  const { dayEvent } = signal;
  return [{
    minute: dayEvent.event.minute,
    checks: signal.checks || [],
    passedCount: (signal.checks || []).filter((c) => c.passed).length,
    totalCheckCount: (signal.checks || []).length,
    conclusion: `${dayEvent.name}（${dayEvent.code}）${fmtMinute(dayEvent.event.minute)} 率先盘中涨幅达到 +${Number(dayEvent.event.pct).toFixed(2)}%，按 1 分钟回溯价 ${Number(dayEvent.event.px).toFixed(2)} 全仓买入`,
    stocks: [{
      code: dayEvent.code,
      name: dayEvent.name,
      price: Number(dayEvent.event.px),
      change: Number(dayEvent.event.pct),
    }],
  }];
};

const MODE_SCANNERS = {
  [MODE_TECH_ATTACK]: scanTechAttackDaySignals,
  [MODE_EXTREME_WIN]: (dateStr) => scanExtremeWinDaySignals(dateStr),
  [MODE_WASH_FUSION]: (dateStr) => scanWashFusionDaySignals(dateStr),
  [MODE_ICE_REBOUND]: scanIceReboundDaySignals,
};

// 当日买点信号缓存（历史日期不可变；同一日期+模式组合只算一次，避免回放拖动进度条反复重算）
const signalCache = new Map();
const SIGNAL_CACHE_TTL_MS = 30 * 60 * 1000;

const getTrainingCampBuySignals = async (dateStr, modes) => {
  const list = Array.isArray(modes) && modes.length > 0 ? modes : [MODE_TECH_ATTACK];
  const cacheKey = `${dateStr}|${[...list].sort().join(',')}`;
  const hit = signalCache.get(cacheKey);
  if (hit && Date.now() - hit.at < SIGNAL_CACHE_TTL_MS) return hit.signals;
  const groups = await Promise.all(list.map(async (mode) => {
    const scanner = MODE_SCANNERS[mode];
    if (!scanner) return [];
    try {
      const signals = await scanner(dateStr);
      return (signals || []).map((s) => wrapSignal(mode, s));
    } catch (e) {
      console.error(`训练营买点诊断失败 ${dateStr} ${mode}:`, e.message);
      return [];
    }
  }));
  const signals = groups.flat().sort((a, b) => (a.minute - b.minute) || a.mode.localeCompare(b.mode));
  signalCache.set(cacheKey, { at: Date.now(), signals });
  return signals;
};

// 当前时点各模式买点诊断（手动诊断按钮）：命中取「不晚于当前分钟的最后一次信号」
const DIAG_MODE_ORDER = [MODE_TECH_ATTACK, MODE_EXTREME_WIN, MODE_WASH_FUSION, MODE_ICE_REBOUND];

const getTrainingCampBuyDiagnosis = async (dateStr, minute, modes) => {
  const signals = await getTrainingCampBuySignals(dateStr, modes);
  const list = Array.isArray(modes) && modes.length > 0 ? modes : [MODE_TECH_ATTACK];
  const ordered = DIAG_MODE_ORDER.filter((m) => list.includes(m));
  const out = [];
  for (const mode of ordered) {
    const before = signals.filter((s) => s.mode === mode && Number(s.minute) <= Number(minute));
    const latest = before.length > 0 ? before[before.length - 1] : null;
    out.push(latest || {
      mode,
      modeLabel: MODE_LABELS[mode] || mode,
      minute: Number(minute),
      timeKey: minuteToTimeKey(minute),
      displayTime: fmtMinute(minute),
      checks: [],
      allPassed: false,
      passedCount: 0,
      totalCheckCount: 0,
      conclusion: `${MODE_LABELS[mode] || mode}：当前时点未命中买点`,
      stocks: [],
      sellStrategy: MODE_DEFAULT_SELL_STRATEGY[mode],
    });
  }
  return out;
};

// ===== 卖点：极致胜率 / 首板·二板起爆（复用线上卖点函数，带回放日期 + 分钟）=====
const planSell = async (position, dateStr, minute) => {
  const code = position.code;
  const costPrice = position.buyPrice != null ? Number(position.buyPrice) : (position.costPrice != null ? Number(position.costPrice) : null);
  const buyDate = position.buyDate ? String(position.buyDate).replace(/-/g, '') : null;
  const strategy = position.sellStrategy || MODE_DEFAULT_SELL_STRATEGY[position.buyMode] || 'tech_attack';
  const opts = { replayDate: dateStr, replayMinute: minute };
  if (strategy === 'extreme_win_pro' || strategy === 'extreme_win_reverse') {
    return checkExtremeWinSellPointDetailed(code, costPrice, buyDate, {
      enableOpenGapReboundSell: strategy !== 'extreme_win_reverse',
      openGapLossOrSecondDayOnly: strategy !== 'extreme_win_reverse',
      ...(strategy === 'extreme_win_reverse' ? { disableMinutePlummet: true, costLineSustainMinutes: 5 } : {}),
      ...opts,
    });
  }
  if (strategy === 'second_board_wash') {
    return checkSecondBoardWashSellPointDetailed(code, costPrice, buyDate, opts);
  }
  if (strategy === 'first_board_wash') {
    return checkFirstBoardWashSellPointDetailed(code, costPrice, buyDate, opts);
  }
  return null; // tech_attack / ice_rebound 由前端回放镜像诊断
};

const needsBackendSell = (position) => {
  const strategy = position.sellStrategy || MODE_DEFAULT_SELL_STRATEGY[position.buyMode] || 'tech_attack';
  return strategy === 'extreme_win_pro' || strategy === 'extreme_win_reverse'
    || strategy === 'first_board_wash' || strategy === 'second_board_wash';
};

const diagnoseTrainingCampSell = async (dateStr, minute, positions) => {
  const list = Array.isArray(positions) ? positions : [];
  const targets = list.filter((p) => p && p.code && needsBackendSell(p));
  const results = await Promise.all(targets.map(async (p) => {
    const costPrice = p.buyPrice != null ? Number(p.buyPrice) : (p.costPrice != null ? Number(p.costPrice) : null);
    const plan = await planSell(p, dateStr, minute).catch(() => null);
    if (!plan) return null;
    const closePrice = plan.detail && plan.detail.closePrice != null ? Number(plan.detail.closePrice) : null;
    const change = plan.detail && plan.detail.change != null ? Number(plan.detail.change) : null;
    const returnRate = closePrice != null && costPrice != null && costPrice > 0
      ? parseFloat((((closePrice - costPrice) / costPrice) * 100).toFixed(2))
      : null;
    return {
      positionId: p.id,
      code: p.code,
      stockName: p.stockName || p.name || p.code,
      buyMode: p.buyMode || null,
      sellStrategy: plan.sellStrategy || null,
      isSell: plan.isSell === true,
      closePrice,
      change,
      returnRate,
      conditions: plan.conditions || [],
      conclusion: plan.conclusion || '',
      displayTime: fmtMinute(minute),
    };
  }));
  return results.filter(Boolean);
};

module.exports = {
  MODE_LABELS,
  MODE_DEFAULT_SELL_STRATEGY,
  getTrainingCampBuySignals,
  getTrainingCampBuyDiagnosis,
  diagnoseTrainingCampSell,
  needsBackendSell,
};
