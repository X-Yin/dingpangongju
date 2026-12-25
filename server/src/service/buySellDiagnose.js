/**
 * 买卖点诊断服务 - 基于情绪冰点与量价关系的交易策略
 *
 * 核心逻辑：在情绪冰点后的次日寻找强势个股的买入机会，并通过技术指标和量价关系判断卖出时机
 *
 * ============================================
 * 情绪冰点判断（满足任一条件即可）：
 *   条件1：前一日科技情绪指数 < -30（极度恐慌，归一化后）
 *   条件2：前两日科技情绪指数连续为负数（持续低迷）
 *   条件3：前三天科技情绪指数平均值 < 0（整体弱势）
 *
 * ============================================
 * 买点触发条件（需全部满足）：
 *   1. 前一日为情绪冰点（市场恐慌后的反弹窗口）
 *   2. 所跟踪的指数当日上涨超过 1%（sh688 开头跟踪科创板 sh000688，其他跟踪创业板 sz399006）
 *   3. 当天科技情绪指数不能小于 -40（市场整体情绪不能极度低迷，未到退潮期）
 *   4. 当前 10 日线斜率不能为负（MA10 不能呈下降趋势，趋势走弱不买）
 *   5. 该股票当日抗分歧指数 > 8
 *   买入价格：(当日收盘价 + 当日开盘价) / 2（取日内均价，降低滑点影响）
 *
 * ============================================
 * 卖点触发条件（满足任一即可）：
 *   1. 收盘价跌破 10 日线（收盘价 < MA10，趋势破位）
 *   2. 高位阴线（收盘跌幅超过 -5%，主力出货信号）
 *   3. 科技板块情绪退潮 < -30（市场整体情绪极度低迷，避险卖出）
 *   4. 抗分歧指数 < 6 且 涨幅 ≤ -5%（14:50后生效，个股抗跌性弱且正在下跌）
 *   5. 连续三天（含当日）抗分歧指数均 < 10（个股连续弱势，资金持续分歧），仅 9:40 后生效；
 *      且上一交易日距「最近5个交易日（不含当日）收盘价最高点」需 >= 2 个交易日（收盘价仍创新高说明趋势未破，不算卖点）
 *   6. 现价跌破最迟一天买入（最近一次加仓）当日的最低点，且持续 ≥5 分钟（买入成本线告破）
 *   7. 现价跌破持仓成本线的 -2%（现价 < 成本价 × 0.98 即触发，成本价取用户在持仓管理中自定义的成本价）
 */
const fs = require('fs');
const path = require('path');
const dayjs = require('dayjs');
const axios = require('axios');
const { isTradingDay, getPrevTradingDay, resolveAnalysisDate } = require('../utils/tradingDay');
const { getSingleStockData, getSingleStockTlineDataByDate, getSingleStockTlineData, getAllStockData, getRealtimeQuotes } = require('./stock');
const { getAllTechIndexData, updateCurrentTechIndexData, getCurrentTechEmotion, getTechEmotionIntraday } = require('./emotion');
const { calculateResilience, getLimitTypeByCode } = require('./stockDiagnose');
const { getMonitorStocks } = require('./monitorStock');
const { ensureWatchlistValuation, getValuationBlockReason } = require('./watchlistValuation');
const { getStockPositions } = require('./stockPosition');
const { loadReportIndex, sumReportCount, queryLiveIndexGate, CYB_INDEX_CODE, STAR_INDEX_CODE, codeToGateIndex, gateIndexName, GLOBAL_RESILIENCE_MIN, BUY_TIME_MAX_MINUTE, getTechEmotionEmaMap, getTechEmotionRawMap } = require('./buySellBacktest');
const { getAmountHistory, parseAmountToYi } = require('./amount');
const { getDaPanData } = require('./dapan');
const { getClsReqStockTlineUrl, batchParallel, sleep } = require('../utils');
const { useCLS } = require('../config');
const { locateCrashSellPoint, describeCrashSell } = require('./buySellBacktest/engine/crashSellWindow');
// 快进快出「资金净流入阈值动态调节」线上同步（2026-10-21 用户新增）：阈值由启动回测/持仓增删重跑
// 回测的成交序列计算（连续 2 笔折算收益率未超 3% → 20 → 30 亿，任一笔超 3% → 回落 20 亿），
// 状态落盘 emo_quick_fund_gate.json，科技进攻与攻防兼备（tech 腿）买点诊断共用
const { getLiveFundInflowThreshold, getTechHalfPositionState } = require('./emoQuickFundGateLive');
const { EMO_QUICK_FUND_INFLOW_BASE } = require('./buySellBacktest/constants');
const stockDataPath = path.resolve(__dirname, '../data/stockData.json');
const monitorAlarmsPath = path.resolve(__dirname, '../data/monitor_alarms.json');
const dapanDataPath = path.resolve(__dirname, '../data/dapanData.json');
const quickOutForceSellPath = path.resolve(__dirname, '../data/quick_out_force_sell.json');

// ========== 情绪快进快出「10:00 强制卖出」当日记录（缓存文件） ==========
// 卖点诊断条件8（上上个交易日科技情绪 3 日 EMA < -30 且买入在上一交易日 → 今日 10:00 强制卖出）
// 触发时写入一条当日记录；买点前置诊断（getBuyPointChecks）读取该缓存：当日已有强卖记录则买点诊断
// 不命中（与回测 emoquick 策略「强卖当日禁止二次买入」规则对齐）。文件结构：
// { "YYYYMMDD": [{ code, name, time, ema }], ... }，读取时自动清理 7 天前的历史记录
const readQuickOutForceSellCache = () => {
  try {
    if (!fs.existsSync(quickOutForceSellPath)) return {};
    const raw = JSON.parse(fs.readFileSync(quickOutForceSellPath, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (e) {
    console.error('读取快进快出强卖记录缓存失败:', e.message);
    return {};
  }
};

// 记录一次强卖（幂等：同日同股只记一次）；返回是否为新记录。extra 为附加字段（trigger/prevRaw 等）
const recordQuickOutForceSell = (code, name, ema, extra = null) => {
  const todayStr = dayjs().format('YYYYMMDD');
  const cache = readQuickOutForceSellCache();
  const todayRecords = Array.isArray(cache[todayStr]) ? cache[todayStr] : [];
  if (todayRecords.some((r) => r && String(r.code) === String(code))) return false;
  // 清理 7 天前的历史记录，避免文件无限增长
  const cutoff = dayjs().subtract(7, 'day').format('YYYYMMDD');
  const pruned = {};
  for (const [dateKey, records] of Object.entries(cache)) {
    if (/^\d{8}$/.test(dateKey) && dateKey >= cutoff && Array.isArray(records) && records.length > 0) {
      pruned[dateKey] = records;
    }
  }
  pruned[todayStr] = [...todayRecords, {
    code: String(code),
    name: name != null ? String(name) : null,
    time: dayjs().format('HH:mm'),
    ema: ema != null ? Number(ema.toFixed(2)) : null,
    ...(extra && typeof extra === 'object' ? extra : {}),
  }];
  fs.writeFileSync(quickOutForceSellPath, JSON.stringify(pruned, null, 2));
  return true;
};

// 查询某日（YYYYMMDD，缺省今日）是否已有强卖记录，返回记录数组（空数组表示无）
const getQuickOutForceSoldRecords = (dateStr = null) => {
  const key = dateStr != null ? String(dateStr) : dayjs().format('YYYYMMDD');
  const cache = readQuickOutForceSellCache();
  return Array.isArray(cache[key]) ? cache[key] : [];
};

// ========== 买点诊断命中记录（2026-10-09 新增，供快进快出强卖豁免①使用） ==========
// getBuyPointChecks 诊断目标日为今日且全部前置条件通过（allPassed）时记录一条命中；
// 快进快出强卖豁免①据此判断「今日 10:00 前（含）买点诊断是否再次触发」。文件结构：
// { "YYYYMMDD": [{ time: "HH:mm" }, ...] }，读取/写入时自动清理 7 天前的历史记录。
// 注意：命中记录依赖前端轮询（买点卡片/浮窗每 5 分钟自动诊断一次），页面未打开时无记录，豁免①按不命中处理
const buyPointHitRecordsPath = path.resolve(__dirname, '../data/buy_point_hit_records.json');

const readBuyPointHitCache = () => {
  try {
    if (!fs.existsSync(buyPointHitRecordsPath)) return {};
    const raw = JSON.parse(fs.readFileSync(buyPointHitRecordsPath, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (e) {
    console.error('读取买点命中记录缓存失败:', e.message);
    return {};
  }
};

// 记录一次买点命中（幂等：同日同分钟只记一条）
const recordBuyPointHit = (dateStr) => {
  const key = String(dateStr);
  if (!/^\d{8}$/.test(key)) return false;
  const cache = readBuyPointHitCache();
  const dayRecords = Array.isArray(cache[key]) ? cache[key] : [];
  const timeStr = dayjs().format('HH:mm');
  if (dayRecords.some((r) => r && r.time === timeStr)) return false;
  // 清理 7 天前的历史记录，避免文件无限增长
  const cutoff = dayjs().subtract(7, 'day').format('YYYYMMDD');
  const pruned = {};
  for (const [dateKey, records] of Object.entries(cache)) {
    if (/^\d{8}$/.test(dateKey) && dateKey >= cutoff && Array.isArray(records) && records.length > 0) {
      pruned[dateKey] = records;
    }
  }
  pruned[key] = [...dayRecords, { time: timeStr }];
  try {
    fs.writeFileSync(buyPointHitRecordsPath, JSON.stringify(pruned, null, 2));
  } catch (e) {
    console.error('写入买点命中记录缓存失败:', e.message);
    return false;
  }
  return true;
};

// 查询某日（YYYYMMDD，缺省今日）的买点命中记录数组
const getBuyPointHitRecords = (dateStr = null) => {
  const key = dateStr != null ? String(dateStr) : dayjs().format('YYYYMMDD');
  const cache = readBuyPointHitCache();
  return Array.isArray(cache[key]) ? cache[key] : [];
};

// ========== 情绪快进快出「10:00 强卖豁免」当日记录（缓存文件，2026-10-09 新增） ==========
// 快进快出口径命中（条件8A/8B 任一）且已过 10:00 时评估两种「次日强势」判断（evaluateQuickOutExempt），
// 命中任一则本次不强卖、持仓继续持有（通用条件 1-7 仍正常生效，等命中其他卖点再卖）。文件结构：
// { "YYYYMMDD": [{ code, name, time, via, detail }, ...] }，读取/写入时自动清理 7 天前的历史记录。
// 豁免按「日+股」幂等锁定：一旦豁免，当日 8A/8B 不再判 satisfied；未豁免则写强卖记录（quick_out_force_sell.json），
// 次轮诊断凭强卖记录跳过重复评估，避免 10:00 后数据变化导致豁免结论反复翻转
const quickOutExemptPath = path.resolve(__dirname, '../data/quick_out_exempt_records.json');

const readQuickOutExemptCache = () => {
  try {
    if (!fs.existsSync(quickOutExemptPath)) return {};
    const raw = JSON.parse(fs.readFileSync(quickOutExemptPath, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (e) {
    console.error('读取快进快出强卖豁免记录缓存失败:', e.message);
    return {};
  }
};

// 查询今日某持仓的强卖豁免记录，返回 { time, via, detail } 或 null
const getQuickOutExemptRecord = (code) => {
  const key = dayjs().format('YYYYMMDD');
  const cache = readQuickOutExemptCache();
  const records = Array.isArray(cache[key]) ? cache[key] : [];
  const hit = records.find((r) => r && String(r.code) === String(code));
  return hit || null;
};

// 记录今日某持仓的强卖豁免（幂等：同日同股只记一条）
const recordQuickOutExempt = (code, name, info) => {
  const key = dayjs().format('YYYYMMDD');
  const cache = readQuickOutExemptCache();
  const records = Array.isArray(cache[key]) ? cache[key] : [];
  if (records.some((r) => r && String(r.code) === String(code))) return false;
  // 清理 7 天前的历史记录，避免文件无限增长
  const cutoff = dayjs().subtract(7, 'day').format('YYYYMMDD');
  const pruned = {};
  for (const [dateKey, dayRecords] of Object.entries(cache)) {
    if (/^\d{8}$/.test(dateKey) && dateKey >= cutoff && Array.isArray(dayRecords) && dayRecords.length > 0) {
      pruned[dateKey] = dayRecords;
    }
  }
  pruned[key] = [...records, {
    code: String(code),
    name: name != null ? String(name) : null,
    time: dayjs().format('HH:mm'),
    via: info?.via || null,
    detail: info?.detail || null,
  }];
  try {
    fs.writeFileSync(quickOutExemptPath, JSON.stringify(pruned, null, 2));
  } catch (e) {
    console.error('写入快进快出强卖豁免记录缓存失败:', e.message);
    return false;
  }
  return true;
};

// 快进快出强卖豁免评估（与回测 buildQuickOutExemptInfo 口径一致，2026-10-09 新增）：
//   豁免① 今日 10:00 前（含）买点诊断再次 allPassed（读 buy_point_hit_records，命中记录 time <= 10:00）；
//   豁免② 评估时点（卖点诊断每 10 秒一跑，首次评估通常即 10:00 整点后数秒）三条件同时满足：
//          科技情绪 emoValue > 0 且 自选科技股现价低于开盘价个股数 < 30（复用 fetchOpeningBelowCount，
//          仅统计科技股、非科技股不参与；注意：此处固定 30 只，独立于买点检查4 的 25% 比例口径，
//          与回测 buildQuickOutExemptInfo 保持一致）且 大盘主力资金净流入（amount_history 最新 mainMoney 累计值）> 0。
// 任一条件数据缺失按不满足处理（不豁免，照常强卖）。返回 { via, detail } 或 null
const evaluateQuickOutExempt = async (emoValue) => {
  // 豁免①：10:00 前（含）买点诊断再次触发
  const hitRecords = getBuyPointHitRecords();
  const retriggerHits = hitRecords.filter((r) => r && /^\d{2}:\d{2}$/.test(r.time) && r.time <= '10:00');
  if (retriggerHits.length > 0) {
    return { via: 'buy_retrigger', detail: `今日 ${retriggerHits[retriggerHits.length - 1].time}（10:00 前）买点诊断再次触发` };
  }
  // 豁免②：评估时点「科技情绪>0 + 低于开盘价<30只 + 资金净流入>0」三条件同时满足
  const emo = Number(emoValue);
  const emoOk = Number.isFinite(emo) && emo > 0;
  let belowCount = null;
  let belowOk = false;
  try {
    const openingStats = await fetchOpeningBelowCount();
    if (openingStats && !openingStats.error) {
      belowCount = Number(openingStats.belowCount);
      belowOk = Number.isFinite(belowCount) && belowCount < 30;
    }
  } catch (e) {
    // 数据缺失按不满足处理
  }
  let fundValue = null;
  let fundOk = false;
  try {
    const history = getAmountHistory();
    const sorted = [...(history || [])].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const latest = sorted[sorted.length - 1];
    if (latest) {
      fundValue = parseAmountValue(latest[1]?.mainMoney);
      fundOk = Number.isFinite(fundValue) && fundValue > 0;
    }
  } catch (e) {
    // 数据缺失按不满足处理
  }
  if (emoOk && belowOk && fundOk) {
    return {
      via: 'strong_at_10',
      detail: `${dayjs().format('HH:mm')} 时点科技情绪 ${emo.toFixed(2)} > 0、自选科技股低于开盘价 ${belowCount} 只 < 30、主力资金净流入 ${fundValue.toFixed(2)} 亿 > 0`,
    };
  }
  return null;
};

// ========== 情绪快进快出买入日判定（与回测 emoquick 策略口径一致，2026-10-03 新增条件②） ==========
// 判定某买入日（YYYYMMDD 字符串）是否为「快进快出日」，满足任一即为真：
//   ① 买入日上一交易日科技情绪 3 日 EMA < -30（与情绪页「三日均值」同源同算法，2026-10-19 用户改：-60 → -30）
//   ② 买入日上两个交易日的当日科技情绪原始分（tech_index.json 每日收盘情绪分，非 3 日 EMA）
//      均处 (-30, -10) 开区间且上个交易日 > 上上个交易日（情绪温和回升，2026-10-19 用户改：(-30, 20) → (-30, -10)）
// 供卖点诊断条件8（买入次日 10:00 强卖）与买点前置诊断的「快进快出买入提示」共用。
// 交易日历不足或数据缺失的判定值记 null，该条件不触发（按普通持仓处理）。
// 返回 { quickOut, trigger, ema, prevDateStr, prev2DateStr, prevRaw, prev2Raw }
const EMO_QUICK_OUT_EMA = -30;
const EMO_QUICK_RANGE_LOW = -30;
const EMO_QUICK_RANGE_HIGH = -10;
// 快进快出系列「盘中大跌强卖」阈值（条件9，2026-10-16 实盘新增，口径与回测 EMO_QUICK_CRASH_PCT 一致）
const EMO_QUICK_CRASH_PCT = -7;
const checkEmoQuickOutDay = (buyDateStr) => {
  const str = String(buyDateStr || '');
  const out = { quickOut: false, trigger: null, ema: null, prevDateStr: null, prev2DateStr: null, prevRaw: null, prev2Raw: null };
  if (!/^\d{8}$/.test(str)) return out;
  const prevD = getPrevTradingDay(dayjs(`${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`).toDate());
  if (!prevD) return out;
  const prevStr = dayjs(prevD).format('YYYYMMDD');
  const prev2D = getPrevTradingDay(prevD);
  const prev2Str = prev2D ? dayjs(prev2D).format('YYYYMMDD') : null;
  const ema = getTechEmotionEmaMap().get(prevStr);
  const rawMap = getTechEmotionRawMap();
  const prevRaw = rawMap.get(prevStr);
  const prev2Raw = prev2Str != null ? rawMap.get(prev2Str) : null;
  const quickByEma = ema != null && !Number.isNaN(ema) && ema < EMO_QUICK_OUT_EMA;
  const quickByRange = prev2Raw != null && prevRaw != null
    && prev2Raw > EMO_QUICK_RANGE_LOW && prev2Raw < EMO_QUICK_RANGE_HIGH
    && prevRaw > EMO_QUICK_RANGE_LOW && prevRaw < EMO_QUICK_RANGE_HIGH
    && prevRaw > prev2Raw;
  return {
    quickOut: quickByEma || quickByRange,
    trigger: quickByEma ? 'ema_below' : (quickByRange ? 'range_rising' : null),
    quickByEma,
    quickByRange,
    ema: ema != null && !Number.isNaN(ema) ? Number(ema.toFixed(2)) : null,
    prevDateStr: prevStr,
    prev2DateStr: prev2Str,
    prevRaw: prevRaw != null ? Number(prevRaw.toFixed(2)) : null,
    prev2Raw: prev2Raw != null ? Number(prev2Raw.toFixed(2)) : null,
  };
};

// ========== 工具函数 ==========

const formatDateStr = (dateNum) => {
  const str = String(dateNum);
  return `${str.substring(0, 4)}-${str.substring(4, 6)}-${str.substring(6, 8)}`;
};

// ========== 卖点条件持续时间追踪（内存缓存，仅当日实盘生效） ==========
// 记录条件1（均线破位）、条件2（高位放量大阴线）和条件3（科技板块情绪退潮）首次满足的时间戳，
// 需持续满足 ≥5 分钟才标记 satisfied=true，避免瞬时波动误触。
// 历史回测（非当日）不受影响，直接按当前值判定。
const SELL_CONDITION_PERSIST_MIN = 5; // 分钟
const sellConditionFirstTrueMap = {}; // { [code]: { date, condition1: timestamp|null, condition2: timestamp|null, condition3: timestamp|null, condition6: timestamp|null } }

// 获取或初始化某股票的条件追踪记录（自动按日期重置）
const getOrInitSellConditionTrack = (code, date) => {
  const existing = sellConditionFirstTrueMap[code];
  if (!existing || existing.date !== date) {
    sellConditionFirstTrueMap[code] = { date, condition1: null, condition2: null, condition3: null, condition6: null };
  }
  return sellConditionFirstTrueMap[code];
};

// 判断条件是否已持续满足足够时间，返回 { satisfied, pending, pendingMinutes }
const evaluateSellConditionPersist = (code, date, conditionKey, isCurrentlyTrue) => {
  const track = getOrInitSellConditionTrack(code, date);
  const now = Date.now();
  if (isCurrentlyTrue) {
    if (track[conditionKey] === null) {
      // 首次满足，记录时间戳
      track[conditionKey] = now;
      return { satisfied: false, pending: true, pendingMinutes: 0 };
    }
    const elapsedMin = Math.floor((now - track[conditionKey]) / 60000);
    if (elapsedMin >= SELL_CONDITION_PERSIST_MIN) {
      return { satisfied: true, pending: false, pendingMinutes: elapsedMin };
    }
    return { satisfied: false, pending: true, pendingMinutes: elapsedMin };
  } else {
    // 当前不满足，清除时间戳
    track[conditionKey] = null;
    return { satisfied: false, pending: false, pendingMinutes: 0 };
  }
};

const parseDateNum = (dateNum) => {
  const str = String(dateNum);
  return new Date(
    parseInt(str.substring(0, 4)),
    parseInt(str.substring(4, 6)) - 1,
    parseInt(str.substring(6, 8))
  );
};

// 读取持仓收益操作记录与持仓管理记录，返回该股票最近一次加仓（买入或推进仓位）的日期（YYYYMMDD），无记录返回 null
const getLastBuyDay = (code) => {
  let lastDate = null;
  try {
    const returnsPath = path.resolve(__dirname, '../data/stock_position_returns.json');
    const returns = JSON.parse(fs.readFileSync(returnsPath, 'utf8'));
    for (const r of returns) {
      const ops = Array.isArray(r.operations) ? r.operations : [];
      const hasBuy = ops.some(op => op && String(op.stockCode || '') === code && (op.action === 'buy' || op.action === 'pipeline'));
      if (hasBuy) {
        const d = String(r.date || '').replace(/-/g, '');
        if (d && (!lastDate || d > lastDate)) lastDate = d;
      }
    }
  } catch (e) { /* 文件不存在或解析失败时忽略 */ }
  try {
    const recordsPath = path.resolve(__dirname, '../data/stock_position_records.json');
    const records = JSON.parse(fs.readFileSync(recordsPath, 'utf8'));
    for (const rec of records) {
      if (rec && String(rec.code || '') === code && (rec.type === 'buy' || rec.type === 'pipeline')) {
        const d = String(rec.date || '').replace(/-/g, '');
        if (d && (!lastDate || d > lastDate)) lastDate = d;
      }
    }
  } catch (e) { /* 文件不存在或解析失败时忽略 */ }
  return lastDate;
};

const calcHoldingDays = (buyDate, sellDate) => {
  const start = parseDateNum(buyDate);
  const end = parseDateNum(sellDate);
  return Math.max(1, Math.round((end - start) / (1000 * 60 * 60 * 24)));
};

// ========== 情绪冰点判断 ==========
// 判断情绪冰点：前一日情绪 < -40 或当日 hasIce:true / 前两日连续为负 / 前三天均值为负
// 前提：前一日情绪大于 45 一定不是情绪冰点（但 hasIce 和 < -40 优先判断，不受此前提限制）
const isEmotionFreezing = (techIndexData, targetDate) => {
  if (!Array.isArray(techIndexData) || techIndexData.length === 0) return false;

  const target = parseInt(targetDate);
  const sorted = [...techIndexData].sort((a, b) => a.date - b.date);

  // 取出所有 < targetDate 的数据，按日期升序
  const before = sorted.filter(item => parseInt(item.date) < target);
  if (before.length === 0) return false;

  const prev1 = before[before.length - 1];
  const prev2 = before.length >= 2 ? before[before.length - 2] : null;
  const prev3 = before.length >= 3 ? before[before.length - 3] : null;

  // 找当日数据，检查 hasIce（盘中分时触及冰点）
  const todayData = sorted.find(item => parseInt(item.date) === target);
  const todayHasIce = todayData && todayData.hasIce === true;

  // 条件1：当日 hasIce 或 前一日情绪 < -40
  if (todayHasIce) {
    return {
      isFreezing: true,
      reason: `当日(${formatDateStr(target)})盘中有分时触及冰点（hasIce）`,
      prev1, prev2, prev3,
    };
  }
  if (prev1 && typeof prev1.changeSumResult === 'number' && prev1.changeSumResult < -40) {
    return {
      isFreezing: true,
      reason: `前一日(${formatDateStr(prev1.date)})科技情绪指数 ${prev1.changeSumResult} < -40`,
      prev1, prev2, prev3,
    };
  }

  // 前提：前一日情绪大于 45 一定不是情绪冰点（hasIce 和 < -40 已在上方优先判断）
  if (Number(prev1.changeSumResult) > 45) {
    return {
      isFreezing: false,
      reason: '前一日/前两日/前三日未触发情绪冰点',
      prev1, prev2, prev3,
    };
  }

  // 条件2：前两日连续为负
  if (
    prev1 && prev2 &&
    typeof prev1.changeSumResult === 'number' &&
    typeof prev2.changeSumResult === 'number' &&
    prev1.changeSumResult < 0 && prev2.changeSumResult < 0
  ) {
    return {
      isFreezing: true,
      reason: `前两日科技情绪指数连续为负：${formatDateStr(prev2.date)}=${prev2.changeSumResult}，${formatDateStr(prev1.date)}=${prev1.changeSumResult}`,
      prev1, prev2, prev3,
    };
  }

  // 条件3：前三天平均值是负数
  if (
    prev1 && prev2 && prev3 &&
    typeof prev1.changeSumResult === 'number' &&
    typeof prev2.changeSumResult === 'number' &&
    typeof prev3.changeSumResult === 'number'
  ) {
    const avg3 = (prev1.changeSumResult + prev2.changeSumResult + prev3.changeSumResult) / 3;
    if (avg3 < 0) {
      return {
        isFreezing: true,
        reason: `前三天科技情绪指数平均值 ${avg3.toFixed(2)} < 0（${formatDateStr(prev3.date)}=${prev3.changeSumResult}，${formatDateStr(prev2.date)}=${prev2.changeSumResult}，${formatDateStr(prev1.date)}=${prev1.changeSumResult}）`,
        prev1, prev2, prev3,
        avg3: parseFloat(avg3.toFixed(2)),
      };
    }
  }

  return {
    isFreezing: false,
    reason: '前一日/前两日/前三日未触发情绪冰点',
    prev1, prev2, prev3,
  };
};

// ========== 当日分时情绪冰点判断 ==========
// 检查当日分时数据中是否有情绪低于阈值（默认 -40）的情况
// 用于买点诊断：今天上午情绪砸到冰点（<-40）然后下午弱转强拉起来也算买点
// 不再严格以天为单位判断情绪冰点
const hasTodayIntradayEmotionBelow = (threshold = -40) => {
  try {
    const { data: intradayData } = getTechEmotionIntraday();
    const today = dayjs().format('YYYYMMDD');
    const todayRecords = intradayData[today] || [];
    if (!Array.isArray(todayRecords) || todayRecords.length === 0) {
      return { hasBelow: false, min: null, belowRecords: [], records: [] };
    }
    const sorted = [...todayRecords].sort((a, b) => a.time.localeCompare(b.time));
    const belowRecords = sorted.filter(r =>
      r.value !== null && r.value !== undefined && !isNaN(r.value) && r.value < threshold
    );
    const values = sorted
      .map(r => r.value)
      .filter(v => v !== null && v !== undefined && !isNaN(v));
    const min = values.length > 0 ? Math.min(...values) : null;
    return {
      hasBelow: belowRecords.length > 0,
      min: min !== null ? parseFloat(min.toFixed(2)) : null,
      belowRecords,
      records: sorted,
    };
  } catch (e) {
    return { hasBelow: false, min: null, belowRecords: [], records: [], error: e.message };
  }
};

// ========== 容灾前置检查辅助函数 ==========
function parseAmountValue(str) {
  if (!str) return 0;
  const isPositive = str.startsWith('+');
  const isNegative = str.startsWith('-');
  const valueStr = (isPositive || isNegative) ? str.slice(1) : str;
  const num = parseFloat(valueStr.replace(/亿|万/g, '')) || 0;
  if (valueStr.indexOf('万') !== -1) {
    return (isNegative ? -1 : 1) * (num / 10000);
  }
  return (isNegative ? -1 : 1) * num;
}

function readDapanDataFromFile() {
  try {
    if (!fs.existsSync(dapanDataPath)) return null;
    return JSON.parse(fs.readFileSync(dapanDataPath, 'utf-8'));
  } catch (e) {
    return null;
  }
}

function timeStrToSeconds(timeStr) {
  const h = parseInt(timeStr.substring(0, 2));
  const m = parseInt(timeStr.substring(2, 4));
  const s = parseInt(timeStr.substring(4, 6));
  return h * 3600 + m * 60 + s;
}

function getRecent5MinInflow() {
  try {
    const history = getAmountHistory();
    if (!history || history.length < 2) {
      return { hasData: false, diff: 0, currentValue: 0, pastValue: 0, currentTime: null, pastTime: null };
    }

    const sorted = [...history].sort((a, b) => a[0].localeCompare(b[0]));
    const latest = sorted[sorted.length - 1];
    const latestTime = latest[0];
    const latestValue = parseAmountValue(latest[1]?.mainMoney);
    const latestTotalSec = timeStrToSeconds(latestTime);

    // 开盘初期（9:30:00-9:34:59，开盘不满 5 分钟）：不足 5 分钟找不到"5min 前"基准，
    // 回退计算 9:30 开盘至当前的累计净流入，同样参与 20 亿阈值判定（sinceOpen 标记）
    if (latestTotalSec >= 9 * 3600 + 30 * 60 && latestTotalSec < 9 * 3600 + 35 * 60) {
      const openEntry = sorted.find(e => e[0] >= '093000') || sorted[0];
      if (openEntry !== latest) {
        const openValue = parseAmountValue(openEntry[1]?.mainMoney);
        const openDiff = latestValue - openValue;
        return {
          hasData: true,
          sinceOpen: true,
          diff: parseFloat(openDiff.toFixed(2)),
          currentValue: parseFloat(latestValue.toFixed(2)),
          pastValue: parseFloat(openValue.toFixed(2)),
          currentTime: `${latestTime.substring(0, 2)}:${latestTime.substring(2, 4)}:${latestTime.substring(4, 6)}`,
          pastTime: `${openEntry[0].substring(0, 2)}:${openEntry[0].substring(2, 4)}:${openEntry[0].substring(4, 6)}`,
        };
      }
    }

    let targetEntry = null;
    let minDelta = Infinity;

    for (let i = sorted.length - 2; i >= 0; i--) {
      const t = sorted[i][0];
      const totalSec = timeStrToSeconds(t);
      const diff = latestTotalSec - totalSec;

      if (diff >= 240 && diff <= 360) {
        // 取与「5 分钟前」(300s) 最接近的锚点，而不是最旧允许锚点：
        // 取 diff 最小值会拿到 ~4 分钟前的记录，窗口实际只有 4 分钟，资金净流入被低估
        // （2026-11-17 排查深圳华强买点漏报时发现，与回测 11:00→11:05 分钟桶口径对齐）
        const delta = Math.abs(diff - 300);
        if (delta < minDelta) {
          minDelta = delta;
          targetEntry = sorted[i];
        }
      } else if (diff > 360) {
        break;
      }
    }

    if (!targetEntry) {
      for (let i = sorted.length - 2; i >= 0; i--) {
        const t = sorted[i][0];
        const totalSec = timeStrToSeconds(t);
        const diff = latestTotalSec - totalSec;
        if (diff >= 240) {
          targetEntry = sorted[i];
          break;
        }
      }
    }

    if (!targetEntry) {
      return { hasData: false, diff: 0, currentValue: latestValue, pastValue: 0, currentTime: latestTime, pastTime: null };
    }

    const pastValue = parseAmountValue(targetEntry[1]?.mainMoney);
    const diff = latestValue - pastValue;

    return {
      hasData: true,
      diff: parseFloat(diff.toFixed(2)),
      currentValue: parseFloat(latestValue.toFixed(2)),
      pastValue: parseFloat(pastValue.toFixed(2)),
      currentTime: `${latestTime.substring(0, 2)}:${latestTime.substring(2, 4)}:${latestTime.substring(4, 6)}`,
      pastTime: `${targetEntry[0].substring(0, 2)}:${targetEntry[0].substring(2, 4)}:${targetEntry[0].substring(4, 6)}`,
    };
  } catch (e) {
    return { hasData: false, diff: 0, currentValue: 0, pastValue: 0, currentTime: null, pastTime: null, error: e.message };
  }
}

// 量能数据：当前 amountChangeDiff 及相较 5 分钟前的变化
// amountChangeDiff = 今日累计成交额 − 昨日全天成交额（单位亿，带正负号）
// 买点诊断仅需当前 amountChangeDiff 为正；diff（现在 − 5min前）仅作展示参考
function getRecent5MinVolumeChange() {
  try {
    const history = getAmountHistory();
    if (!history || history.length < 1) {
      return { hasData: false, diff: 0, last5minVol: 0, prev5minVol: 0, currentTime: null, pastTime: null };
    }

    const sorted = [...history].sort((a, b) => a[0].localeCompare(b[0]));
    const fmt = (t) => `${t.substring(0, 2)}:${t.substring(2, 4)}:${t.substring(4, 6)}`;

    // 在 sorted 中从 startIdx 向前找距离 baseSec 约 4~6 分钟（240~360 秒）最近的条目；
    // 找不到则回退取第一条 >=240 秒的条目。返回 { entry, idx } 或 null
    const findEntryBefore = (baseSec, startIdx) => {
      let hit = null;
      let hitIdx = -1;
      let minDelta = Infinity;
      for (let i = startIdx; i >= 0; i--) {
        const t = sorted[i][0];
        const totalSec = timeStrToSeconds(t);
        const diff = baseSec - totalSec;
        if (diff >= 240 && diff <= 360) {
          if (diff < minDelta) { minDelta = diff; hit = sorted[i]; hitIdx = i; }
        } else if (diff > 360) break;
      }
      if (!hit) {
        for (let i = startIdx; i >= 0; i--) {
          const t = sorted[i][0];
          const totalSec = timeStrToSeconds(t);
          if (baseSec - totalSec >= 240) { hit = sorted[i]; hitIdx = i; break; }
        }
      }
      return hit ? { entry: hit, idx: hitIdx } : null;
    };

    const latest = sorted[sorted.length - 1];
    const latestTime = latest[0];
    const last5minVol = parseAmountToYi(latest[1]?.amountChangeDiff); // 当前 amountChangeDiff
    const latestTotalSec = timeStrToSeconds(latestTime);

    // 5 分钟前的条目（仅作展示参考）
    const pastHit = findEntryBefore(latestTotalSec, sorted.length - 2);
    if (!pastHit) {
      return { hasData: true, diff: 0, last5minVol: parseFloat(last5minVol.toFixed(2)), prev5minVol: 0, currentTime: fmt(latestTime), pastTime: null };
    }
    const pastTime = pastHit.entry[0];
    const prev5minVol = parseAmountToYi(pastHit.entry[1]?.amountChangeDiff); // 5min 前 amountChangeDiff
    const diff = last5minVol - prev5minVol; // 正=放量，负=缩量

    return {
      hasData: true,
      diff: parseFloat(diff.toFixed(2)),
      last5minVol: parseFloat(last5minVol.toFixed(2)),
      prev5minVol: parseFloat(prev5minVol.toFixed(2)),
      currentTime: fmt(latestTime),
      pastTime: fmt(pastTime),
    };
  } catch (e) {
    return { hasData: false, diff: 0, last5minVol: 0, prev5minVol: 0, currentTime: null, pastTime: null, error: e.message };
  }
}

async function fetchMonitorStocksChange() {
  try {
    const monitorStocks = getMonitorStocks();
    const stockCodes = monitorStocks.map(s => s.code);
    if (stockCodes.length === 0) {
      return { upCount: 0, downCount: 0, flatCount: 0, total: 0, list: [] };
    }

    const fetchChange = async (stockCode) => {
      try {
        // 2026-11-15：涨跌家数统计不再全部打财联社，走按 code 分流的日K
        const rows = await getSingleStockData(stockCode, 1);
        if (rows && rows.length > 0) return rows[0].change;
      } catch (error) {
        // ignore single stock error
      }
      return null;
    };

    const changeArr = await batchParallel(stockCodes, fetchChange, useCLS() ? 5 : 20);
    let upCount = 0, downCount = 0, flatCount = 0;
    const list = [];
    monitorStocks.forEach((stock, idx) => {
      const chg = changeArr[idx];
      if (chg === null || chg === undefined) {
        list.push({ code: stock.code, name: stock.name, change: null });
        return;
      }
      list.push({ code: stock.code, name: stock.name, change: parseFloat(chg.toFixed(2)) });
      if (chg > 0) upCount++;
      else if (chg < 0) downCount++;
      else flatCount++;
    });

    return { upCount, downCount, flatCount, total: stockCodes.length, list };
  } catch (e) {
    console.error('拉取自选股涨跌幅失败:', e.message);
    return { upCount: 0, downCount: 0, flatCount: 0, total: 0, list: [], error: e.message };
  }
}

function getMonitorStocksChangeFromCache() {
  try {
    const stockDataPathLocal = path.resolve(__dirname, '../data/stockData.json');
    if (!fs.existsSync(stockDataPathLocal)) return null;
    const stockData = JSON.parse(fs.readFileSync(stockDataPathLocal, 'utf-8'));
    const monitorStocks = getMonitorStocks();
    let upCount = 0, downCount = 0, flatCount = 0;
    monitorStocks.forEach(stock => {
      const data = stockData[stock.code];
      if (data && data.kline && data.kline.length > 0) {
        const chg = data.kline[0].change;
        if (chg > 0) upCount++;
        else if (chg < 0) downCount++;
        else flatCount++;
      }
    });
    return { upCount, downCount, flatCount, total: monitorStocks.length };
  } catch (e) {
    return null;
  }
}

function isInOpeningCheckWindow() {
  const now = dayjs();
  // 非交易日（周末/节假日，以交易日历为准）不处于开盘检查窗口
  if (!isTradingDay(now.toDate())) return false;
  const hour = now.hour();
  const minute = now.minute();
  const minutesSinceMidnight = hour * 60 + minute;
  return minutesSinceMidnight >= 9 * 60 + 30 && minutesSinceMidnight <= 10 * 60;
}

// fetchOpeningBelowCount 结果缓存：开盘时段多个前端每10秒轮询均触发全量分时爬取，
// 30 秒内复用结果（计数型检查，30 秒新鲜度足够）
let _openingBelowCache = { ts: 0, data: null };
const OPENING_BELOW_CACHE_INTERVAL = 30 * 1000;

async function fetchOpeningBelowCount() {
  if (_openingBelowCache.data && Date.now() - _openingBelowCache.ts < OPENING_BELOW_CACHE_INTERVAL) {
    return _openingBelowCache.data;
  }
  try {
    // 2026-10-16 用户要求：只在科技股（isTech !== false）内部筛选，非科技股不参与「低于开盘价 30 只」判断
    //（口径与全站「自选股科技股」一致，线上实盘与所有回测策略统一）
    const monitorStocks = getMonitorStocks().filter(s => s && s.code && s.isTech !== false);
    const stockCodes = monitorStocks.map(s => s.code);
    if (stockCodes.length === 0) {
      return { belowCount: 0, total: 0, openingPrice: null, currentPrice: null };
    }

    const fetchTline = async (stockCode) => {
      try {
        const response = await axios.get(getClsReqStockTlineUrl(stockCode));
        const data = response.data?.data;
        const line = data?.line || [];
        if (!Array.isArray(line) || line.length === 0) {
          return { code: stockCode, openingPrice: null, currentPrice: null };
        }
        const openingPoint = line.find(item => item.minute === 930);
        const openingPrice = openingPoint ? openingPoint.last_px : line[0].last_px;
        const currentPrice = line[line.length - 1].last_px;
        return { code: stockCode, openingPrice, currentPrice };
      } catch (error) {
        return { code: stockCode, openingPrice: null, currentPrice: null };
      }
    };

    const results = await batchParallel(stockCodes, fetchTline, useCLS() ? 3 : 10);
    let belowCount = 0;
    let validCount = 0;
    results.forEach(r => {
      if (r.openingPrice !== null && r.currentPrice !== null) {
        validCount++;
        if (r.currentPrice < r.openingPrice) belowCount++;
      }
    });

    const result = {
      belowCount,
      total: stockCodes.length,
      validCount,
      list: results.filter(r => r.openingPrice !== null && r.currentPrice !== null && r.currentPrice < r.openingPrice),
    };
    _openingBelowCache = { ts: Date.now(), data: result };
    return result;
  } catch (e) {
    console.error('获取分时数据失败:', e.message);
    return { belowCount: 0, total: 0, validCount: 0, list: [], error: e.message };
  }
}

// ========== 买点诊断 ==========
// 买点触发条件（需全部满足）：
//   1. 前一日为情绪冰点（前一日科技情绪指数 < -30，或前两日连续为负，或前三天平均值为负）
//   2. 所跟踪的指数当日上涨超过 1%（sh688 开头跟踪科创板 sh000688，其他跟踪创业板 sz399006）
//   3. 当天科技情绪指数不能小于 -40（市场整体情绪未到退潮期）
//   4. 该股票当日抗分歧指数 > 8
// 买入价格：(当日收盘价 + 当日开盘价) / 2
const checkBuyPoint = async (code, tradeDate, klineData, prefetchedStockTline = null, prefetchedIndexTline = null) => {
  const date = parseInt(tradeDate);
  const sortedKline = [...klineData].sort((a, b) => a.trade_date - b.trade_date);

  const targetIdx = sortedKline.findIndex(k => k.trade_date === date);
  if (targetIdx < 0) {
    return { isBuy: false, reason: `${formatDateStr(date)} 无K线数据` };
  }

  const targetKline = sortedKline[targetIdx];
  const openPrice = parseFloat(targetKline.open_px);
  const closePrice = parseFloat(targetKline.close_px);
  const change = parseFloat(targetKline.change || 0);
  const prevClose = targetIdx > 0 ? parseFloat(sortedKline[targetIdx - 1].close_px) : closePrice;
  const openChange = prevClose > 0 ? parseFloat(((openPrice - prevClose) / prevClose * 100).toFixed(2)) : 0;
  if (!(openPrice > 0) || !(closePrice > 0)) {
    return { isBuy: false, reason: 'K线价格异常' };
  }

  // 买入价格：(收盘价 + 开盘价) / 2
  const buyPrice = parseFloat(((closePrice + openPrice) / 2).toFixed(2));

  // ========== 判断买点：情绪冰点次日 + 指数涨幅 > 1% + 当天科技情绪指数 >= -40 + 10日线斜率非负 + 抗分歧指数 > 8 ==========
  const isSh688 = code.startsWith('sh688');
  const indexCode = isSh688 ? 'sh000688' : 'sz399006';
  const indexName = isSh688 ? '科创板' : '创业板';

  // 提前拦截：上一交易日一字板（开盘/收盘/全天最低价涨幅均不低于阈值，主板 8%、创业/科创 16%）→ 次日不买；
  // 数据不足（targetIdx < 2）无法判定时不拦截
  if (targetIdx >= 2
    && isPrevDayOneWordBoardBars(code, sortedKline[targetIdx - 1], sortedKline[targetIdx - 2]) === true) {
    return {
      isBuy: false,
      openPrice,
      closePrice,
      buyPrice,
      change,
      prevClose,
      openChange,
      reason: '上一交易日为一字板（全天贴板，次日难以上车且追高风险大），不买',
      indexCode,
      indexName,
    };
  }

  try {
    // 条件1：前一日必须是情绪冰点（前提条件）
    const techIndexData = getAllTechIndexData();
    const freezing = isEmotionFreezing(techIndexData, date);
    if (!freezing.isFreezing) {
      return {
        isBuy: false,
        openPrice,
        closePrice,
        buyPrice,
        change,
        prevClose,
        openChange,
        reason: `前一日未触发情绪冰点（${freezing.reason}），不具备买点前提`,
        indexCode,
        indexName,
        isFreezingDay: false,
      };
    }

    const indexTline = prefetchedIndexTline || await getSingleStockTlineDataByDate(indexCode, date);
    const indexLine = indexTline?.line || [];
    if (indexLine.length === 0) {
      return { isBuy: false, openPrice, closePrice, buyPrice, change, prevClose, openChange, reason: `${indexName}指数无分时数据`, isFreezingDay: true };
    }

    const lastIndexPoint = indexLine[indexLine.length - 1];
    const indexChange = parseFloat(lastIndexPoint.change || 0);

    // 条件2：跟踪指数当日上涨超过 1%
    if (indexChange <= 1) {
      return {
        isBuy: false,
        openPrice,
        closePrice,
        buyPrice,
        change,
        prevClose,
        openChange,
        reason: `${indexName}指数涨幅 ${indexChange.toFixed(2)}% 未超过 1%`,
        indexCode,
        indexName,
        indexChange: parseFloat(indexChange.toFixed(2)),
        isFreezingDay: true,
      };
    }

    // 条件3：当天科技情绪指数不能小于 -40（未到退潮期才可入场）
    if (Array.isArray(techIndexData) && techIndexData.length > 0) {
      const sortedTech = [...techIndexData].sort((a, b) => a.date - b.date);
      const targetTechIdx = sortedTech.findIndex(t => parseInt(t.date) === date);
      if (targetTechIdx >= 0) {
        const techIndex = sortedTech[targetTechIdx];
        const techChange = parseFloat(techIndex.changeSumResult || 0);
        if (techChange < -40) {
          return {
            isBuy: false,
            openPrice,
            closePrice,
            buyPrice,
            change,
            prevClose,
            openChange,
            reason: `当天科技情绪指数 ${techChange.toFixed(2)} < -40，市场处于退潮期，情绪极度低迷`,
            indexCode,
            indexName,
            indexChange: parseFloat(indexChange.toFixed(2)),
            techEmotion: parseFloat(techChange.toFixed(2)),
            isFreezingDay: true,
          };
        }
      }
    }

    // 条件4：10日线斜率不能为负
    let ma10 = targetKline.ma10_px;
    if (ma10 === undefined || ma10 === null) {
      if (targetIdx >= 9) {
        const last10 = sortedKline.slice(targetIdx - 9, targetIdx + 1);
        ma10 = last10.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 10;
      }
    }
    ma10 = ma10 !== undefined && ma10 !== null ? parseFloat(ma10) : null;

    let ma10Slope = null;
    if (ma10 !== null && targetIdx >= 14) {
      const prev5Idx = targetIdx - 5;
      let prevMa10 = sortedKline[prev5Idx].ma10_px;
      if (prevMa10 === undefined || prevMa10 === null) {
        const prev10 = sortedKline.slice(prev5Idx - 9, prev5Idx + 1);
        prevMa10 = prev10.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 10;
      }
      prevMa10 = parseFloat(prevMa10);
      ma10Slope = ma10 - prevMa10;
    }

    if (ma10Slope !== null && ma10Slope < 0) {
      return {
        isBuy: false,
        openPrice,
        closePrice,
        buyPrice,
        change,
        prevClose,
        openChange,
        reason: `10日线斜率 ${ma10Slope.toFixed(2)} 为负，MA10呈下降趋势，不满足买点条件`,
        indexCode,
        indexName,
        indexChange: parseFloat(indexChange.toFixed(2)),
        isFreezingDay: true,
        ma10Slope: parseFloat(ma10Slope.toFixed(2)),
      };
    }

    // 条件5：价格不能低于10日线
    if (ma10 !== null && closePrice < ma10) {
      return {
        isBuy: false,
        openPrice,
        closePrice,
        buyPrice,
        change,
        prevClose,
        openChange,
        reason: `收盘价 ${closePrice.toFixed(2)} 低于10日线 ${ma10.toFixed(2)}，不满足买点条件`,
        indexCode,
        indexName,
        indexChange: parseFloat(indexChange.toFixed(2)),
        isFreezingDay: true,
        ma10: parseFloat(ma10.toFixed(2)),
      };
    }

    // 条件6：该股票当日抗分歧指数 > 8
    const stockTline = prefetchedStockTline || await getSingleStockTlineDataByDate(code, date);
    const stockLine = stockTline?.line || [];
    if (stockLine.length === 0) {
      return { isBuy: false, openPrice, closePrice, buyPrice, change, prevClose, openChange, reason: '股票无分时数据', indexCode, indexName, indexChange: parseFloat(indexChange.toFixed(2)), isFreezingDay: true };
    }

    const limitType = getLimitTypeByCode(code);
    const resilienceScore = calculateResilience(indexLine, stockLine, limitType);
    if (resilienceScore <= 8) {
      return {
        isBuy: false,
        openPrice,
        closePrice,
        buyPrice,
        change,
        prevClose,
        openChange,
        reason: `抗分歧指数 ${resilienceScore.toFixed(2)} 未超过 8`,
        indexCode,
        indexName,
        indexChange: parseFloat(indexChange.toFixed(2)),
        resilienceScore: parseFloat(resilienceScore.toFixed(2)),
        isFreezingDay: true,
      };
    }

    return {
      isBuy: true,
      buyType: '综合买点',
      openPrice,
      isFreezingDay: true,
      closePrice,
      buyPrice,
      change,
      prevClose,
      openChange,
      reason: `${indexName}指数上涨 ${indexChange.toFixed(2)}%，抗分歧指数 ${resilienceScore.toFixed(2)} > 8`,
      indexCode,
      indexName,
      indexChange: parseFloat(indexChange.toFixed(2)),
      resilienceScore: parseFloat(resilienceScore.toFixed(2)),
    };

  } catch (e) {
    return { isBuy: false, openPrice, closePrice, buyPrice, change, prevClose, openChange, reason: `获取分时数据失败: ${e.message}` };
  }
};

// ========== 卖点诊断 ==========
// 卖点触发条件（满足任一即可）：
//   1. 收盘价跌破 10 日线（根据 MA10 斜率判断）：
//      - MA10 斜率为正（上升趋势）：收盘价 < MA10 即卖点
//      - MA10 斜率为负（下降趋势）：收盘价未站上 5 日线（收盘价 < MA5）即卖点
//   2. 高位大阴线（当日最高最低振幅超过 5 个点，且为阴线：最新价低于开盘价）
//   3. 科技板块情绪退潮 < -30 且自选股中跌幅 <-9% 的个股 >= 5 个（市场整体情绪极度低迷，避险卖出）
//   4. 抗分歧指数 < 6（个股抗跌性弱，资金分歧大）

// 统计自选股中当前跌幅低于 threshold（如 -9，表示跌幅超过 9%）的个股数量
const countWatchlistStocksBelow = (threshold) => {
  try {
    const allStockData = getAllStockData();
    if (!Array.isArray(allStockData)) return 0;
    return allStockData.filter((stock) => {
      const change = parseFloat(stock.change);
      return !isNaN(change) && change < threshold;
    }).length;
  } catch (error) {
    console.error('统计自选股跌幅失败:', error.message);
    return 0;
  }
};
const checkSellPoint = async (code, tradeDate, klineData, prefetchedStockTline = null, prefetchedIndexTline = null) => {
  const date = parseInt(tradeDate);
  const sortedKline = [...klineData].sort((a, b) => a.trade_date - b.trade_date);
  const targetIdx = sortedKline.findIndex(k => k.trade_date === date);
  if (targetIdx < 0) {
    return { isSell: false, reason: `${formatDateStr(date)} 无K线数据` };
  }

  const targetKline = sortedKline[targetIdx];
  const closePrice = parseFloat(targetKline.close_px);

  let ma5 = targetKline.ma5_px;
  if (ma5 === undefined || ma5 === null) {
    if (targetIdx >= 4) {
      const last5 = sortedKline.slice(targetIdx - 4, targetIdx + 1);
      ma5 = last5.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 5;
    }
  }
  ma5 = ma5 !== undefined && ma5 !== null ? parseFloat(ma5) : null;

  let ma10 = targetKline.ma10_px;
  if (ma10 === undefined || ma10 === null) {
    if (targetIdx >= 9) {
      const last10 = sortedKline.slice(targetIdx - 9, targetIdx + 1);
      ma10 = last10.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 10;
    }
  }
  ma10 = ma10 !== undefined && ma10 !== null ? parseFloat(ma10) : null;

  // 计算 MA5 斜率（当前 MA5 - 5 天前的 MA5）
  let ma5Slope = null;
  if (ma5 !== null && targetIdx >= 9) {
    const prev5Idx = targetIdx - 5;
    let prevMa5 = sortedKline[prev5Idx].ma5_px;
    if (prevMa5 === undefined || prevMa5 === null) {
      const prev5 = sortedKline.slice(prev5Idx - 4, prev5Idx + 1);
      prevMa5 = prev5.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 5;
    }
    prevMa5 = parseFloat(prevMa5);
    ma5Slope = ma5 - prevMa5;
  }

  // 计算 MA10 斜率（用过去5天的MA10变化来判断）
  let ma10Slope = null;
  if (ma10 !== null && targetIdx >= 14) {
    const prev5Idx = targetIdx - 5;
    let prevMa10 = sortedKline[prev5Idx].ma10_px;
    if (prevMa10 === undefined || prevMa10 === null) {
      const prev10 = sortedKline.slice(prev5Idx - 9, prev5Idx + 1);
      prevMa10 = prev10.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 10;
    }
    prevMa10 = parseFloat(prevMa10);
    ma10Slope = ma10 - prevMa10;
  }

  // 条件1：均线破位（根据 MA5/MA10 斜率 + 开盘价位置，四种情况判断）
  // 历史回测：跌破即触发；当日实盘：跌破需持续 ≥5 分钟才触发
  // ① MA10斜率<0, MA5斜率>0, 开盘价>MA10 → 跌破MA10为卖点
  // ② MA10斜率<0, MA5斜率≤0 → 跌破前一日最低价为卖点
  // ③ MA10斜率<0, MA5斜率>0, 开盘价≤MA10 → 跌破MA5为卖点
  // ④ MA10斜率≥0（含数据不足）→ 跌破MA10为卖点
  if (ma10 !== null) {
    const openPriceForC1 = parseFloat(targetKline.open_px);
    let prevDayLow = null;
    if (targetIdx >= 1) {
      const prevLowRaw = parseFloat(sortedKline[targetIdx - 1].low_px);
      if (Number.isFinite(prevLowRaw) && prevLowRaw > 0) prevDayLow = prevLowRaw;
    }

    let ruleType = 4;
    if (ma10Slope !== null && ma10Slope < 0) {
      if (ma5Slope !== null && ma5Slope > 0) {
        ruleType = openPriceForC1 > ma10 ? 1 : 3;
      } else {
        ruleType = 2;
      }
    }

    let cond1Result = null;
    if (ruleType === 1) {
      // 规则①：MA10↓ MA5↑ 开盘>MA10 → 跌破MA10
      if (closePrice < ma10) {
        cond1Result = {
          isSell: true, sellPrice: closePrice, ma5, ma10, ma5Slope: ma5Slope !== null ? parseFloat(ma5Slope.toFixed(2)) : null,
          ma10Slope: ma10Slope !== null ? parseFloat(ma10Slope.toFixed(2)) : null,
          reason: `规则①：MA10↓(${ma10Slope?.toFixed(2) ?? '--'}) MA5↑(${ma5Slope?.toFixed(2) ?? '--'}) 开盘价${openPriceForC1.toFixed(2)}>MA10 → 现价 ${closePrice.toFixed(2)} 跌破 10 日线 ${ma10.toFixed(2)}`,
        };
      }
    } else if (ruleType === 2) {
      // 规则②：MA10↓ MA5↓ → 跌破前一日最低价
      if (prevDayLow !== null && closePrice < prevDayLow) {
        cond1Result = {
          isSell: true, sellPrice: closePrice, ma5, ma10, ma5Slope: ma5Slope !== null ? parseFloat(ma5Slope.toFixed(2)) : null,
          ma10Slope: ma10Slope !== null ? parseFloat(ma10Slope.toFixed(2)) : null,
          reason: `规则②：MA10↓(${ma10Slope?.toFixed(2) ?? '--'}) MA5↓ → 现价 ${closePrice.toFixed(2)} 跌破前一交易日最低价 ${prevDayLow.toFixed(2)}`,
        };
      }
    } else if (ruleType === 3) {
      // 规则③：MA10↓ MA5↑ 开盘≤MA10 → 跌破MA5
      if (ma5 !== null && closePrice < ma5) {
        cond1Result = {
          isSell: true, sellPrice: closePrice, ma5, ma10, ma5Slope: ma5Slope !== null ? parseFloat(ma5Slope.toFixed(2)) : null,
          ma10Slope: ma10Slope !== null ? parseFloat(ma10Slope.toFixed(2)) : null,
          reason: `规则③：MA10↓(${ma10Slope?.toFixed(2) ?? '--'}) MA5↑(${ma5Slope?.toFixed(2) ?? '--'}) 开盘价${openPriceForC1.toFixed(2)}≤MA10 → 现价 ${closePrice.toFixed(2)} 跌破 5 日线 ${ma5.toFixed(2)}`,
        };
      }
    } else {
      // 规则④：MA10↑ → 跌破MA10
      if (closePrice < ma10) {
        cond1Result = {
          isSell: true, sellPrice: closePrice, ma5, ma10, ma5Slope: ma5Slope !== null ? parseFloat(ma5Slope.toFixed(2)) : null,
          ma10Slope: ma10Slope !== null ? parseFloat(ma10Slope.toFixed(2)) : null,
          reason: `规则④：MA10${ma10Slope !== null ? '↑(' + ma10Slope.toFixed(2) + ')' : '斜率非负'} → 现价 ${closePrice.toFixed(2)} 跌破 10 日线 ${ma10.toFixed(2)}`,
        };
      }
    }

    // 当日实盘：跌破需持续 ≥5 分钟才触发，历史回测直接按当前值判定
    const isLiveTodayForCond1 = date === parseInt(dayjs().format('YYYYMMDD'));
    if (isLiveTodayForCond1) {
      const persist = evaluateSellConditionPersist(code, date, 'condition1', cond1Result !== null);
      if (!persist.satisfied) cond1Result = null;
    }
    if (cond1Result) {
      return cond1Result;
    }
  }

  // 条件2：高位放量大阴线（最高价到收盘价回落超过 8%，且为阴线：最新价低于开盘价）
  const openPrice = parseFloat(targetKline.open_px);
  const highPrice = parseFloat(targetKline.high_px);
  const lowPrice = parseFloat(targetKline.low_px);
  const amplitude = closePrice > 0 ? ((highPrice - closePrice) / closePrice) * 100 : 0;
  const isCondition2RawTrue = amplitude > 8 && closePrice < openPrice;
  // 当日实盘需持续满足 ≥5 分钟才触发，历史回测直接按当前值判定
  const isLiveTodayForCond2 = date === parseInt(dayjs().format('YYYYMMDD'));
  let cond2Satisfied = isCondition2RawTrue;
  if (isLiveTodayForCond2) {
    cond2Satisfied = evaluateSellConditionPersist(code, date, 'condition2', isCondition2RawTrue).satisfied;
  }
  if (cond2Satisfied) {
    return {
      isSell: true,
      sellPrice: closePrice,
      ma10,
      openPrice: parseFloat(openPrice.toFixed(2)),
      highPrice: parseFloat(highPrice.toFixed(2)),
      lowPrice: parseFloat(lowPrice.toFixed(2)),
      amplitude: parseFloat(amplitude.toFixed(2)),
      reason: `高位放量大阴线（回落 ${amplitude.toFixed(2)}% > 8%，收盘 ${closePrice.toFixed(2)} < 开盘 ${openPrice.toFixed(2)}）`,
    };
  }

  // 条件3：科技板块情绪退潮 < -30（同步检查，优先判断以避免不必要的异步调用）
  const techIndexData = getAllTechIndexData();
  if (Array.isArray(techIndexData) && techIndexData.length > 0) {
    const sortedTech = [...techIndexData].sort((a, b) => a.date - b.date);
    const targetTechIdx = sortedTech.findIndex(t => parseInt(t.date) === date);
    if (targetTechIdx >= 0) {
      const techIndex = sortedTech[targetTechIdx];
      const techChange = parseFloat(techIndex.changeSumResult || 0);
      // 条件3：科技板块情绪退潮 < -30，且自选股中跌幅 <-9% 的个股 >= 5 个
      if (techChange < -30) {
        const downStocksCount = countWatchlistStocksBelow(-9);
        if (downStocksCount >= 5) {
          // 当日实盘需持续满足 ≥5 分钟才触发，历史回测直接按当前值判定
          const isLiveTodayForCond3 = date === parseInt(dayjs().format('YYYYMMDD'));
          let cond3Satisfied = true;
          if (isLiveTodayForCond3) {
            cond3Satisfied = evaluateSellConditionPersist(code, date, 'condition3', true).satisfied;
          }
          if (cond3Satisfied) {
            return {
              isSell: true,
              sellPrice: closePrice,
              ma10,
              techEmotion: parseFloat(techChange.toFixed(2)),
              downStocksCount,
              reason: `科技板块情绪退潮 ${techChange.toFixed(2)} < -30 且自选股中跌幅<-9%的个股 ${downStocksCount} 个（>=5）`,
            };
          }
        }
      }
    }
  }

  // 条件4：抗分歧指数 < 6
  const isSh688 = code.startsWith('sh688');
  const indexCode = isSh688 ? 'sh000688' : 'sz399006';

  let stockTline, indexTline;
  try {
    if (prefetchedStockTline && prefetchedIndexTline) {
      stockTline = prefetchedStockTline;
      indexTline = prefetchedIndexTline;
    } else {
      [stockTline, indexTline] = await Promise.all([
        getSingleStockTlineDataByDate(code, date),
        getSingleStockTlineDataByDate(indexCode, date),
      ]);
    }
  } catch (e) {
    return {
      isSell: false,
      closePrice,
      ma10,
      reason: `获取分时数据失败: ${e.message}`,
    };
  }

  const stockLine = stockTline?.line || [];
  const indexLine = indexTline?.line || [];

  if (stockLine.length >= 5 && indexLine.length >= 5) {
    const limitType = getLimitTypeByCode(code);
    const score = calculateResilience(indexLine, stockLine, limitType);
    if (score < 6) {
      return {
        isSell: true,
        sellPrice: closePrice,
        ma10,
        resilienceScore: parseFloat(score.toFixed(2)),
        reason: `抗分歧指数 ${score.toFixed(2)} < 6`,
      };
    }
  }

  return {
    isSell: false,
    closePrice,
    ma10,
    resilienceScore: null,
    reason: '未触发卖点',
  };
};

// ========== 卖点详细诊断（逐一列出所有条件的满足情况） ==========
const checkSellPointDetailed = async (code, tradeDate, klineData, costPrice = null, opts = {}) => {
  const date = parseInt(tradeDate);
  const sortedKline = [...klineData].sort((a, b) => a.trade_date - b.trade_date);
  const targetIdx = sortedKline.findIndex(k => k.trade_date === date);
  if (targetIdx < 0) {
    return {
      isSell: false,
      closePrice: null,
      conditions: [],
      conclusion: `${formatDateStr(date)} 无K线数据，无法诊断`,
    };
  }

  const targetKline = sortedKline[targetIdx];
  const closePrice = parseFloat(targetKline.close_px);
  const change = parseFloat(targetKline.change || 0);

  // 计算 MA5
  let ma5 = targetKline.ma5_px;
  if (ma5 === undefined || ma5 === null) {
    if (targetIdx >= 4) {
      const last5 = sortedKline.slice(targetIdx - 4, targetIdx + 1);
      ma5 = last5.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 5;
    }
  }
  ma5 = ma5 !== undefined && ma5 !== null ? parseFloat(ma5) : null;

  // 计算 MA10
  let ma10 = targetKline.ma10_px;
  if (ma10 === undefined || ma10 === null) {
    if (targetIdx >= 9) {
      const last10 = sortedKline.slice(targetIdx - 9, targetIdx + 1);
      ma10 = last10.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 10;
    }
  }
  ma10 = ma10 !== undefined && ma10 !== null ? parseFloat(ma10) : null;

  // 计算 MA5 斜率（当前 MA5 - 5 天前的 MA5）
  let ma5Slope = null;
  if (ma5 !== null && targetIdx >= 9) {
    const prev5Idx = targetIdx - 5;
    let prevMa5 = sortedKline[prev5Idx].ma5_px;
    if (prevMa5 === undefined || prevMa5 === null) {
      const prev5 = sortedKline.slice(prev5Idx - 4, prev5Idx + 1);
      prevMa5 = prev5.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 5;
    }
    prevMa5 = parseFloat(prevMa5);
    ma5Slope = ma5 - prevMa5;
  }

  // 计算 MA10 斜率
  let ma10Slope = null;
  if (ma10 !== null && targetIdx >= 14) {
    const prev5Idx = targetIdx - 5;
    let prevMa10 = sortedKline[prev5Idx].ma10_px;
    if (prevMa10 === undefined || prevMa10 === null) {
      const prev10 = sortedKline.slice(prev5Idx - 9, prev5Idx + 1);
      prevMa10 = prev10.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 10;
    }
    prevMa10 = parseFloat(prevMa10);
    ma10Slope = ma10 - prevMa10;
  }

  // 条件1：均线破位（根据 MA5/MA10 斜率 + 开盘价位置，四种情况判断）
  // ① MA10斜率<0, MA5斜率>0, 开盘价>MA10 → 跌破MA10为卖点
  // ② MA10斜率<0, MA5斜率≤0 → 跌破前一日最低价为卖点
  // ③ MA10斜率<0, MA5斜率>0, 开盘价≤MA10 → 跌破MA5为卖点
  // ④ MA10斜率≥0（含数据不足）→ 跌破MA10为卖点
  // 历史日期（回测）按收盘定格处理，等同 14:50 后规则
  let condition1 = {
    name: '均线破位',
    satisfied: false,
    pending: false,
    pendingMinutes: 0,
    detail: '',
    subConditions: [],
  };
  // 前一交易日最低价
  let prevDayLow = null;
  if (targetIdx >= 1) {
    const prevLowRaw = parseFloat(sortedKline[targetIdx - 1].low_px);
    if (Number.isFinite(prevLowRaw) && prevLowRaw > 0) prevDayLow = prevLowRaw;
  }
  // 当日开盘价
  const openPriceForC1 = parseFloat(targetKline.open_px);
  const isLiveToday = date === parseInt(dayjs().format('YYYYMMDD'));
  const inTradingWindow = isLiveToday && dayjs().format('HHmm') >= '0930' && dayjs().format('HHmm') < '1450';
  const deepFall = change < -3;

  if (ma10 === null) {
    condition1.detail = '数据不足，无法计算MA10';
    condition1.subConditions = [{ label: '状态', value: '数据不足' }];
  } else {
    // 判定属于哪种情况
    let ruleType = 4; // 默认规则④：MA10斜率≥0 → 跌破MA10
    let slopeInfo = '';
    if (ma10Slope !== null && ma10Slope < 0) {
      // MA10斜率为负
      if (ma5Slope !== null && ma5Slope > 0) {
        // MA5斜率为正 → 根据开盘价位置区分规则①和③
        if (openPriceForC1 > ma10) {
          ruleType = 1;
        } else {
          ruleType = 3;
        }
      } else {
        // MA5斜率≤0（含数据不足）→ 规则②
        ruleType = 2;
      }
      slopeInfo = `10日线斜率 ${ma10Slope.toFixed(2)} < 0`;
      if (ma5Slope !== null) slopeInfo += `，5日线斜率 ${ma5Slope.toFixed(2)}`;
    } else {
      // MA10斜率≥0 或数据不足 → 规则④
      ruleType = 4;
      if (ma10Slope !== null) {
        slopeInfo = `10日线斜率 ${ma10Slope.toFixed(2)} ≥ 0`;
      } else {
        slopeInfo = '10日线斜率数据不足（视为非负）';
      }
    }

    const formatRuleDetail = (ruleType, broken, triggerLine, triggerLabel) => {
      // 规则①③④：跌破某均线，9:30-14:50 需额外涨幅<-3%
      if (ruleType === 2) return null; // 规则②单独处理
      if (!broken) {
        return `现价 ${closePrice.toFixed(2)} 未跌破${triggerLabel} ${triggerLine.toFixed(2)}，未触发`;
      } else if (inTradingWindow && !deepFall) {
        return `现价 ${closePrice.toFixed(2)} 跌破${triggerLabel} ${triggerLine.toFixed(2)}，但当前涨幅 ${change.toFixed(2)}% 未低于 -3%（14:50 前需涨幅 < -3%），暂不触发`;
      } else if (inTradingWindow) {
        return `现价 ${closePrice.toFixed(2)} 跌破${triggerLabel} ${triggerLine.toFixed(2)}，且当前涨幅 ${change.toFixed(2)}% < -3%，触发卖点`;
      } else {
        return `现价 ${closePrice.toFixed(2)} 跌破${triggerLabel} ${triggerLine.toFixed(2)}${isLiveToday ? '（14:50 后跌破即触发）' : ''}，触发卖点`;
      }
    };

    const breakAndSetTradingWindow = (brokenRaw) => brokenRaw && (!inTradingWindow || deepFall);

    // 当日实盘：跌破需持续 ≥5 分钟才触发，历史回测直接按当前值判定
    const persistCond1 = (rawBroken) => {
      if (!isLiveToday) return { satisfied: rawBroken, pending: false, pendingMinutes: 0 };
      return evaluateSellConditionPersist(code, date, 'condition1', rawBroken);
    };

    if (ruleType === 1) {
      // 规则①：MA10斜率<0, MA5斜率>0, 开盘价>MA10 → 跌破MA10为卖点
      const broken = closePrice < ma10;
      const persist1 = persistCond1(broken);
      condition1.satisfied = breakAndSetTradingWindow(persist1.satisfied);
      condition1.pending = persist1.pending;
      condition1.pendingMinutes = persist1.pendingMinutes;
      const openPos = openPriceForC1 > ma10 ? '上方' : '附近或下方';
      condition1.detail = formatRuleDetail(1, broken, ma10, '10日线') || '';
      const extra = broken && inTradingWindow && !deepFall ? '' : `（${slopeInfo}，开盘价 ${openPriceForC1.toFixed(2)} 在10日线${openPos}，采用规则①）`;
      if (!broken) {
        condition1.detail += extra;
      } else if (!inTradingWindow || deepFall) {
        condition1.detail += `（${slopeInfo}，开盘价在10日线${openPos}）`;
      }
      condition1.subConditions = [
        { label: '10日线斜率', value: ma10Slope !== null ? ma10Slope.toFixed(2) : '--' },
        { label: '5日线斜率', value: ma5Slope !== null ? ma5Slope.toFixed(2) : '--' },
        { label: '开盘价', value: openPriceForC1.toFixed(2) },
        { label: '现价', value: closePrice.toFixed(2) },
        { label: '10日线', value: ma10.toFixed(2) },
        { label: '当前涨幅', value: `${change.toFixed(2)}%` },
        { label: '判断规则', value: '规则①：MA10↓ MA5↑ 开盘>MA10 → 跌破MA10（持续≥5分钟才触发）' },
      ];
    } else if (ruleType === 2) {
      // 规则②：MA10斜率<0, MA5斜率≤0 → 跌破前一日最低价为卖点
      const brokenPrevLow = prevDayLow !== null && closePrice < prevDayLow;
      const persist2 = persistCond1(brokenPrevLow);
      condition1.satisfied = persist2.satisfied;
      condition1.pending = persist2.pending;
      condition1.pendingMinutes = persist2.pendingMinutes;
      condition1.detail = prevDayLow === null
        ? `${slopeInfo}，改用前低判断，但缺少前一交易日最低价数据`
        : brokenPrevLow
          ? `${slopeInfo}，现价 ${closePrice.toFixed(2)} 跌破前一交易日最低价 ${prevDayLow.toFixed(2)}，下降趋势延续，触发卖点`
          : `${slopeInfo}，现价 ${closePrice.toFixed(2)} 未跌破前一交易日最低价 ${prevDayLow.toFixed(2)}，暂不触发`;
      condition1.subConditions = [
        { label: '10日线斜率', value: ma10Slope !== null ? ma10Slope.toFixed(2) : '--' },
        { label: '5日线斜率', value: ma5Slope !== null ? ma5Slope.toFixed(2) : '--' },
        { label: '现价', value: closePrice.toFixed(2) },
        { label: '前一日最低价', value: prevDayLow !== null ? prevDayLow.toFixed(2) : '--' },
        { label: '判断规则', value: '规则②：MA10↓ MA5↓ → 跌破前一日最低价（持续≥5分钟才触发）' },
      ];
    } else if (ruleType === 3) {
      // 规则③：MA10斜率<0, MA5斜率>0, 开盘价≤MA10 → 跌破MA5为卖点
      if (ma5 !== null) {
        const broken = closePrice < ma5;
        const persist3 = persistCond1(broken);
        condition1.satisfied = breakAndSetTradingWindow(persist3.satisfied);
        condition1.pending = persist3.pending;
        condition1.pendingMinutes = persist3.pendingMinutes;
        const openPos = openPriceForC1 <= ma10 ? '下方或附近' : '上方';
        condition1.detail = formatRuleDetail(3, broken, ma5, '5日线') || '';
        if (!broken) {
          condition1.detail += `（${slopeInfo}，开盘价 ${openPriceForC1.toFixed(2)} 在10日线${openPos}，采用规则③）`;
        } else if (!inTradingWindow || deepFall) {
          condition1.detail += `（${slopeInfo}，开盘价在10日线${openPos}）`;
        }
        condition1.subConditions = [
          { label: '10日线斜率', value: ma10Slope !== null ? ma10Slope.toFixed(2) : '--' },
          { label: '5日线斜率', value: ma5Slope !== null ? ma5Slope.toFixed(2) : '--' },
          { label: '开盘价', value: openPriceForC1.toFixed(2) },
          { label: '现价', value: closePrice.toFixed(2) },
          { label: '5日线', value: ma5.toFixed(2) },
          { label: '10日线', value: ma10.toFixed(2) },
          { label: '当前涨幅', value: `${change.toFixed(2)}%` },
          { label: '判断规则', value: '规则③：MA10↓ MA5↑ 开盘≤MA10 → 跌破MA5（持续≥5分钟才触发）' },
        ];
      } else {
        condition1.detail = `${slopeInfo}，缺少MA5数据，无法按规则③判断`;
        condition1.subConditions = [
          { label: '10日线斜率', value: ma10Slope !== null ? ma10Slope.toFixed(2) : '--' },
          { label: '5日线斜率', value: ma5Slope !== null ? ma5Slope.toFixed(2) : '--' },
          { label: '状态', value: 'MA5数据不足' },
        ];
      }
    } else {
      // 规则④：MA10斜率≥0 → 跌破MA10为卖点
      const broken = closePrice < ma10;
      const persist4 = persistCond1(broken);
      condition1.satisfied = breakAndSetTradingWindow(persist4.satisfied);
      condition1.pending = persist4.pending;
      condition1.pendingMinutes = persist4.pendingMinutes;
      condition1.detail = formatRuleDetail(4, broken, ma10, '10日线') || '';
      if (broken && !inTradingWindow) {
        condition1.detail += `（${slopeInfo}，上升趋势中跌破MA10）`;
      }
      condition1.subConditions = [
        { label: '10日线斜率', value: ma10Slope !== null ? ma10Slope.toFixed(2) : '--' },
        { label: '5日线斜率', value: ma5Slope !== null ? ma5Slope.toFixed(2) : '--' },
        { label: '现价', value: closePrice.toFixed(2) },
        { label: '10日线', value: ma10.toFixed(2) },
        { label: '当前涨幅', value: `${change.toFixed(2)}%` },
        { label: '当前时间', value: isLiveToday ? dayjs().format('HH:mm') : '历史日期（按收盘判定）' },
        { label: '判断规则', value: '规则④：MA10↑ → 跌破MA10（持续≥5分钟才触发）' },
      ];
    }

    // 补充 pending 提示到 detail
    if (condition1.pending) {
      condition1.detail += `（跌破已持续 ${condition1.pendingMinutes} 分钟，需≥${SELL_CONDITION_PERSIST_MIN} 分钟才触发）`;
    }
  }

  // 条件2：高位放量大阴线（最高价到收盘价回落超过 8%，且为阴线：最新价低于开盘价）
  const openPrice = parseFloat(targetKline.open_px);
  const highPrice = parseFloat(targetKline.high_px);
  const amplitude = closePrice > 0 ? ((highPrice - closePrice) / closePrice) * 100 : 0;
  const isCondition2RawTrue = amplitude > 8 && closePrice < openPrice;
  // 当日实盘需持续满足 ≥5 分钟才触发，历史回测直接按当前值判定
  const isLiveTodayForCond2 = date === parseInt(dayjs().format('YYYYMMDD'));
  let cond2Satisfied = isCondition2RawTrue;
  let cond2Pending = false;
  let cond2PendingMinutes = 0;
  if (isLiveTodayForCond2) {
    const persist = evaluateSellConditionPersist(code, date, 'condition2', isCondition2RawTrue);
    cond2Satisfied = persist.satisfied;
    cond2Pending = persist.pending;
    cond2PendingMinutes = persist.pendingMinutes;
  }
  const condition2 = {
    name: '高位放量大阴线',
    satisfied: cond2Satisfied,
    pending: cond2Pending,
    pendingMinutes: cond2PendingMinutes,
    detail: isCondition2RawTrue
      ? `回落 ${amplitude.toFixed(2)}% > 8%，且收盘 ${closePrice.toFixed(2)} < 开盘 ${openPrice.toFixed(2)}，为高位放量大阴线`
      : `回落 ${amplitude.toFixed(2)}%${amplitude > 8 ? ' > 8%' : ' ≤ 8%'}，收盘 ${closePrice.toFixed(2)}${closePrice < openPrice ? ' < 开盘' : ' ≥ 开盘'}，未触发`,
    subConditions: [
      { label: '开盘价', value: openPrice.toFixed(2) },
      { label: '最高价', value: highPrice.toFixed(2) },
      { label: '收盘价', value: closePrice.toFixed(2) },
      { label: '回落幅度', value: `${amplitude.toFixed(2)}%` },
      { label: '判断规则', value: '回落 > 8% 且 收盘 < 开盘（持续≥5分钟才触发）' },
    ],
  };
  // 补充 pending 提示到 detail
  if (cond2Pending) {
    condition2.detail += `（已持续 ${cond2PendingMinutes} 分钟，需≥${SELL_CONDITION_PERSIST_MIN} 分钟）`;
  }

  // 条件3：科技板块情绪退潮
  let condition3 = {
    name: '科技板块情绪退潮',
    satisfied: false,
    pending: false,
    pendingMinutes: 0,
    detail: '',
    subConditions: [],
  };
  const techIndexData = getAllTechIndexData();
  let techChange = null;
  if (Array.isArray(techIndexData) && techIndexData.length > 0) {
    const sortedTech = [...techIndexData].sort((a, b) => a.date - b.date);
    const targetTechIdx = sortedTech.findIndex(t => parseInt(t.date) === date);
    if (targetTechIdx >= 0) {
      techChange = parseFloat(sortedTech[targetTechIdx].changeSumResult || 0);
      // 条件3：科技板块情绪退潮 < -30 且自选股中跌幅 <-9% 的个股 >= 5
      const downStocksCount = countWatchlistStocksBelow(-9);
      const isCondition3RawTrue = techChange < -30 && downStocksCount >= 5;
      // 当日实盘需持续满足 ≥5 分钟才触发，历史回测直接按当前值判定
      const isLiveTodayForCond3 = date === parseInt(dayjs().format('YYYYMMDD'));
      let cond3Satisfied = isCondition3RawTrue;
      let cond3Pending = false;
      let cond3PendingMinutes = 0;
      if (isLiveTodayForCond3) {
        const persist = evaluateSellConditionPersist(code, date, 'condition3', isCondition3RawTrue);
        cond3Satisfied = persist.satisfied;
        cond3Pending = persist.pending;
        cond3PendingMinutes = persist.pendingMinutes;
      }
      condition3.satisfied = cond3Satisfied;
      condition3.pending = cond3Pending;
      condition3.pendingMinutes = cond3PendingMinutes;
      condition3.detail = techChange < -30 && downStocksCount >= 5
        ? `科技情绪指数 ${techChange.toFixed(2)} < -30 且自选股中跌幅<-9%的个股 ${downStocksCount} 个（>=5），市场触底`
        : techChange < -30
          ? `科技情绪指数 ${techChange.toFixed(2)} < -30，但自选股中跌幅<-9%的个股仅 ${downStocksCount} 个（<5），未触发`
          : `科技情绪指数 ${techChange.toFixed(2)}，未低于 -30（需 < -30 且自选股中跌幅<-9%个股 >=5 才触发）`;
      // 补充 pending 提示到 detail
      if (cond3Pending) {
        condition3.detail += `（已持续 ${cond3PendingMinutes} 分钟，需≥${SELL_CONDITION_PERSIST_MIN} 分钟）`;
      }
      condition3.subConditions = [
        { label: '科技情绪指数', value: techChange.toFixed(2) },
        { label: '阈值', value: '< -30（持续≥5分钟才触发）' },
        { label: '跌幅<-9%自选股', value: `${downStocksCount} 个（需>=5）` },
      ];
    } else {
      condition3.detail = '当日科技情绪数据暂无';
      condition3.subConditions = [{ label: '状态', value: '数据暂无' }];
    }
  } else {
    condition3.detail = '无科技情绪数据';
    condition3.subConditions = [{ label: '状态', value: '无数据' }];
  }

  // 条件5：连续三天（含当日）抗分歧指数均 < 10（个股连续弱势，资金持续分歧），仅 9:40 后生效
  let condition5 = {
    name: '连续三日抗分歧弱势',
    satisfied: false,
    detail: '',
    subConditions: [],
  };
  const isSh688ForC5 = code.startsWith('sh688');
  const indexCodeForC5 = isSh688ForC5 ? 'sh000688' : 'sz399006';
  const resilience3d = []; // [{ date, score }]

  // 从前 K 线中取最近 3 个交易日（含当日）
  const recent3Dates = [];
  for (let i = targetIdx; i >= 0 && recent3Dates.length < 3; i--) {
    recent3Dates.push(parseInt(sortedKline[i].trade_date));
  }
  recent3Dates.reverse(); // 升序：[day-2, day-1, day]

  try {
    if (recent3Dates.length < 3) {
      condition5.detail = `历史交易日不足 3 天（仅 ${recent3Dates.length} 天），无法判断连续三日弱势`;
      condition5.subConditions = [{ label: '状态', value: `交易日不足 3 天` }];
    } else {
      // 并行拉取 3 天的 stock+index 分时
      const tlineRequests = [];
      for (const d of recent3Dates) {
        tlineRequests.push(
          getSingleStockTlineDataByDate(code, d).then(data => ({ type: 'stock', date: d, data })),
          getSingleStockTlineDataByDate(indexCodeForC5, d).then(data => ({ type: 'index', date: d, data })),
        );
      }
      const results = await Promise.all(tlineRequests);
      // 按日期分组
      const byDate = {};
      for (const r of results) {
        if (!byDate[r.date]) byDate[r.date] = {};
        byDate[r.date][r.type] = r.data;
      }
      const limitType = getLimitTypeByCode(code);
      let allValid = true;
      for (const d of recent3Dates) {
        const entry = byDate[d] || {};
        const stockLine = entry.stock?.line || [];
        const indexLine = entry.index?.line || [];
        if (stockLine.length < 5 || indexLine.length < 5) {
          allValid = false;
          resilience3d.push({ date: d, score: null });
          continue;
        }
        const s = calculateResilience(indexLine, stockLine, limitType);
        resilience3d.push({ date: d, score: parseFloat(s.toFixed(2)) });
      }
      if (!allValid) {
        condition5.detail = `部分历史分时数据不足，已计算 ${resilience3d.filter(r => r.score !== null).length}/3 天`;
        condition5.subConditions = [
          { label: '状态', value: '分时数据不足' },
          { label: '近3日抗分歧', value: resilience3d.map(r => `${formatDateStr(r.date)}: ${r.score !== null ? r.score : '--'}`).join(' | ') },
        ];
      } else {
        const allBelow10 = resilience3d.every(r => r.score < 10);
        const isAfter940 = dayjs().format('HHmm') >= '0940';
        condition5.satisfied = allBelow10 && isAfter940;
        const dateDesc = resilience3d.map(r => `${formatDateStr(r.date)}: ${r.score}`).join('、');
        if (!isAfter940) {
          condition5.detail = `近三日抗分歧指数均 < 10（${dateDesc}），但当前时间未到 9:40，条件暂不生效`;
        } else if (allBelow10) {
          condition5.detail = `近三日抗分歧指数均 < 10（${dateDesc}），个股连续弱势，触发卖点`;
        } else {
          condition5.detail = `近三日抗分歧指数未全部 < 10（${dateDesc}），未触发`;
        }
        condition5.subConditions = [
          { label: '近3日抗分歧', value: dateDesc },
          { label: '跟踪指数', value: isSh688ForC5 ? '科创板' : '创业板' },
          { label: '生效时间', value: '9:40 后' },
          { label: '阈值', value: '连续3日均 < 10' },
        ];
      }
    }
  } catch (e) {
    condition5.detail = `获取历史分时数据失败: ${e.message}`;
    condition5.subConditions = [{ label: '状态', value: '获取失败' }];
  }

  // 条件4：抗分歧指数 < 6 且 涨幅 ≤ -5%（14:50后生效）
  let condition4 = {
    name: '抗分歧指数弱势',
    satisfied: false,
    detail: '',
    subConditions: [],
  };
  const isSh688 = code.startsWith('sh688');
  const indexCode = isSh688 ? 'sh000688' : 'sz399006';
  let resilienceScore = null;

  try {
    const [stockTline, indexTline] = await Promise.all([
      getSingleStockTlineDataByDate(code, date),
      getSingleStockTlineDataByDate(indexCode, date),
    ]);
    const stockLine = stockTline?.line || [];
    const indexLine = indexTline?.line || [];

    if (stockLine.length >= 5 && indexLine.length >= 5) {
      const limitType = getLimitTypeByCode(code);
      resilienceScore = calculateResilience(indexLine, stockLine, limitType);
      // 需同时满足：抗分歧指数 < 6 且 当前涨幅 ≤ -5%，且当前时间 >= 14:50
      const isResilienceWeak = resilienceScore < 6;
      const isFalling = change <= -5;
      const isAfter1450 = dayjs().format('HHmm') >= '1450';
      condition4.satisfied = isResilienceWeak && isFalling && isAfter1450;
      if (!isAfter1450) {
        condition4.detail = `抗分歧指数 ${resilienceScore.toFixed(2)} < 6，且涨幅 ${change.toFixed(2)}% ≤ -5%，但当前时间未到 14:50，条件暂不生效`;
      } else if (isResilienceWeak && isFalling) {
        condition4.detail = `抗分歧指数 ${resilienceScore.toFixed(2)} < 6，且涨幅 ${change.toFixed(2)}% ≤ -5%，个股抗跌性弱且正在下跌`;
      } else if (!isResilienceWeak) {
        condition4.detail = `抗分歧指数 ${resilienceScore.toFixed(2)} ≥ 6，个股抗跌性尚可，未触发`;
      } else {
        condition4.detail = `抗分歧指数 ${resilienceScore.toFixed(2)} < 6，但涨幅 ${change.toFixed(2)}% > -5%，未触发`;
      }
      condition4.subConditions = [
        { label: '抗分歧指数', value: resilienceScore.toFixed(2) },
        { label: '当前涨幅', value: `${change.toFixed(2)}%` },
        { label: '当前时间', value: dayjs().format('HH:mm') },
        { label: '跟踪指数', value: isSh688 ? '科创板' : '创业板' },
        { label: '阈值', value: '< 6 且 涨幅 ≤ -5%（14:50后生效）' },
      ];
    } else {
      condition4.detail = '分时数据不足，无法计算抗分歧指数';
      condition4.subConditions = [{ label: '状态', value: '分时数据不足' }];
    }
  } catch (e) {
    condition4.detail = `获取分时数据失败: ${e.message}`;
    condition4.subConditions = [{ label: '状态', value: '获取失败' }];
  }

  // ===== 条件6：现价跌破最迟一天买入（最近一次加仓）当日的最低点，需持续 ≥5 分钟 =====
  // 最迟一天买入：持仓收益操作记录 / 持仓管理记录中最近一次 action/type 为 buy 或 pipeline 的日期；
  // 一旦现价跌破该日最低价（买入成本线告破）并持续 ≥5 分钟即触发卖点。
  let condition6 = {
    name: '跌破最迟买入日低点',
    satisfied: false,
    pending: false,
    pendingMinutes: 0,
    detail: '',
    subConditions: [],
  };
  const lastBuyDay = getLastBuyDay(code); // 'YYYYMMDD' | null
  if (lastBuyDay === null) {
    condition6.detail = '未找到该股票的买入/加仓记录，无法判断最迟买入日低点';
    condition6.subConditions = [{ label: '状态', value: '无买入记录' }];
  } else {
    const lastBuyDayNum = parseInt(lastBuyDay);
    const buyBar = sortedKline.find(k => parseInt(k.trade_date) === lastBuyDayNum);
    const buyDayLowRaw = buyBar ? parseFloat(buyBar.low_px) : null;
    if (buyDayLowRaw === null || !Number.isFinite(buyDayLowRaw) || buyDayLowRaw <= 0) {
      condition6.detail = `最迟买入日 ${formatDateStr(lastBuyDayNum)} 无日K线最低价数据，无法判断`;
      condition6.subConditions = [
        { label: '最迟买入日', value: formatDateStr(lastBuyDayNum) },
        { label: '状态', value: '无K线数据' },
      ];
    } else {
      const brokenBuyDayLow = closePrice < buyDayLowRaw;
      // 当日实盘需持续满足 ≥5 分钟才触发，历史回测直接按当前值判定
      const isLiveForCond6 = date === parseInt(dayjs().format('YYYYMMDD'));
      const persist6 = isLiveForCond6
        ? evaluateSellConditionPersist(code, date, 'condition6', brokenBuyDayLow)
        : { satisfied: brokenBuyDayLow, pending: false, pendingMinutes: 0 };
      condition6.satisfied = persist6.satisfied;
      condition6.pending = persist6.pending;
      condition6.pendingMinutes = persist6.pendingMinutes;
      condition6.detail = brokenBuyDayLow
        ? `现价 ${closePrice.toFixed(2)} 已跌破最迟买入日（${formatDateStr(lastBuyDayNum)}）最低价 ${buyDayLowRaw.toFixed(2)}，买入成本线告破${persist6.pending ? `（已持续 ${persist6.pendingMinutes} 分钟，需≥${SELL_CONDITION_PERSIST_MIN} 分钟才触发）` : ''}`
        : `现价 ${closePrice.toFixed(2)} 未跌破最迟买入日（${formatDateStr(lastBuyDayNum)}）最低价 ${buyDayLowRaw.toFixed(2)}，暂不触发`;
      condition6.subConditions = [
        { label: '最迟买入日', value: formatDateStr(lastBuyDayNum) },
        { label: '买入日最低价', value: buyDayLowRaw.toFixed(2) },
        { label: '现价', value: closePrice.toFixed(2) },
        { label: '判断规则', value: `现价跌破最迟买入日最低价（持续≥${SELL_CONDITION_PERSIST_MIN}分钟才触发）` },
      ];
    }
  }

  // ===== 条件7：现价跌破持仓成本线 -2%（即时触发，无需持续分钟） =====
  // 成本价：请求传入值优先，缺省时 checkSingleStockSellPoint 已回退到持仓管理中用户自定义的成本价
  // 竞价低开自救窗口（2026-10-05 新增；2026-10-08 修订）：隔夜持仓（买入日早于今日）当日竞价开盘价已跌破成本线 -2% 时，
  //   不在 9:30 直接止损——大低开往往开盘先直线拉升（资金自救），逐分钟跟踪当日分时：
  //   拉升过程中（尚未出现「某分钟价低于上一分钟」的回落）继续持有（即使仍在成本线下方）；
  //   若拉升回补至阈值上方则视为自救成功、不再止损，待后续再次跌破阈值时再卖；
  //   只有当「拉升结束、开始回落」且该回落分钟价仍跌破阈值时，才卖出（卖点信号保持触发，提示尽快离场）。
  //   若开盘价未跌破成本线、盘中才跌破 → 维持原即时止损（该卖就得卖）。买入当日不适用（无「次日竞价」概念）。
  const costPriceNum = costPrice != null && Number.isFinite(Number(costPrice)) && Number(costPrice) > 0 ? Number(costPrice) : null;
  // 2026-11-28 用户要求：checkSellPointDetailed 增加末位可选参数 opts（不传时行为与之前完全一致）：
  //   opts.costLinePct —— 成本线止损阈值百分比（默认 2，即成本价 × 0.98）；冰点反弹-率先冲击5% 传 0 = 低于成本价即卖；
  //   opts.disableCostLineSelfRescue —— 置 true 时跳过整个竞价低开自救窗口，开盘破线即直接止损
  const costLinePctC7 = opts != null && Number.isFinite(Number(opts.costLinePct)) ? Number(opts.costLinePct) : 2;
  const costLineNameC7 = costLinePctC7 === 0 ? '跌破成本线' : `跌破成本线-${costLinePctC7}%`;
  const costLineThrLabelC7 = costLinePctC7 === 0 ? '成本线' : `成本线 -${costLinePctC7}%`;
  const costLineMultLabelC7 = costLinePctC7 === 0 ? '成本价' : `成本价 × ${(1 - costLinePctC7 / 100).toFixed(2)}`;
  const costLineThreshold = costPriceNum !== null ? costPriceNum * (1 - costLinePctC7 / 100) : null;
  const brokenCostLine = costLineThreshold !== null && closePrice < costLineThreshold;
  let condition7Satisfied = brokenCostLine;
  let openBreakC7 = null; // { openPx, firstDecline: { minute, lastPx, prevMinute, prevPx } | null }，null 表示非开盘破线场景
  const disableSelfRescueC7 = opts?.disableCostLineSelfRescue === true;
  if (!disableSelfRescueC7 && costLineThreshold !== null) {
    try {
      // 仅隔夜持仓适用：买入日早于诊断日（持仓记录缺失时默认按隔夜处理，与浮窗「买入当日不生效」口径一致）
      const posC7 = (getStockPositions() || []).find((p) => p && String(p.code) === code);
      const buyDateC7 = posC7?.buyDate != null ? String(posC7.buyDate).replace(/-/g, '') : null;
      const isOvernightC7 = buyDateC7 == null || parseInt(buyDateC7, 10) < date;
      if (isOvernightC7) {
        const tlineC7 = await getSingleStockTlineDataByDate(code, date);
        const ptsC7 = (tlineC7?.line || [])
          .filter((p) => p && p.minute != null && p.last_px != null && Number(p.last_px) > 0)
          .map((p) => ({ minute: Number(p.minute), lastPx: Number(p.last_px) }))
          .sort((a, b) => a.minute - b.minute);
        // 开盘价优先取分时首分钟价，缺失时回退日K开盘价（9:25 竞价开盘价）
        const openPxC7 = ptsC7.length > 0
          ? ptsC7[0].lastPx
          : (Number.isFinite(parseFloat(targetKline?.open_px)) && parseFloat(targetKline.open_px) > 0 ? parseFloat(targetKline.open_px) : null);
        if (openPxC7 != null && openPxC7 < costLineThreshold) {
          // 首个「分钟价低于上一分钟、且该分钟价仍跌破阈值」的回落点（拉升回补至阈值上方的回落不计入）
          let firstDeclineC7 = null;
          for (let i = 1; i < ptsC7.length; i++) {
            if (ptsC7[i].lastPx < ptsC7[i - 1].lastPx && ptsC7[i].lastPx < costLineThreshold) {
              firstDeclineC7 = { minute: ptsC7[i].minute, lastPx: ptsC7[i].lastPx, prevMinute: ptsC7[i - 1].minute, prevPx: ptsC7[i - 1].lastPx };
              break;
            }
          }
          openBreakC7 = { openPx: openPxC7, firstDecline: firstDeclineC7, lastMinute: ptsC7.length > 0 ? ptsC7[ptsC7.length - 1].minute : null };
          // 仅在「回落且该分钟仍跌破阈值」时触发（拉升中/已回补至阈值上方则不触发，待再次跌破再卖）
          condition7Satisfied = firstDeclineC7 != null;
        }
      }
    } catch (e) { /* 分时拉取失败按原即时止损逻辑 */ }
  }
  const fmtMinuteC7 = (m) => (m != null ? `${String(Math.floor(m / 100)).padStart(2, '0')}:${String(m % 100).padStart(2, '0')}` : '--');
  const condition7 = {
    name: costLineNameC7,
    satisfied: condition7Satisfied,
    pending: false,
    pendingMinutes: 0,
    detail: costPriceNum === null
      ? `未设置持仓成本价（可在持仓管理弹窗中设置），无法判断是否跌破${costLineThrLabelC7}`
      : openBreakC7 !== null
        ? (openBreakC7.firstDecline !== null
          ? `竞价开盘 ${openBreakC7.openPx.toFixed(2)} 已跌破${costLineThrLabelC7}阈值 ${costLineThreshold.toFixed(2)}（成本价 ${costPriceNum.toFixed(2)}），自救拉升已于 ${fmtMinuteC7(openBreakC7.firstDecline.minute)} 回落（${fmtMinuteC7(openBreakC7.firstDecline.minute)} 价 ${openBreakC7.firstDecline.lastPx.toFixed(2)} 低于 ${fmtMinuteC7(openBreakC7.firstDecline.prevMinute)} 价 ${openBreakC7.firstDecline.prevPx.toFixed(2)}）且仍跌破阈值，卖出`
          : `竞价开盘 ${openBreakC7.openPx.toFixed(2)} 已跌破${costLineThrLabelC7}阈值 ${costLineThreshold.toFixed(2)}（成本价 ${costPriceNum.toFixed(2)}），开盘后资金拉升中（截至 ${fmtMinuteC7(openBreakC7.lastMinute)} 尚无「回落且仍跌破阈值」信号；若回补至阈值上方则不自救止损、待再次跌破再卖），自救窗口观察中、暂不卖出`)
        : brokenCostLine
          ? `现价 ${closePrice.toFixed(2)} 已跌破${costLineThrLabelC7}阈值 ${costLineThreshold.toFixed(2)}（成本价 ${costPriceNum.toFixed(2)}），触发卖点`
          : `现价 ${closePrice.toFixed(2)} 未跌破${costLineThrLabelC7}阈值 ${costLineThreshold.toFixed(2)}（成本价 ${costPriceNum.toFixed(2)}），未触发`,
    subConditions: [
      { label: '成本价', value: costPriceNum !== null ? costPriceNum.toFixed(2) : '--' },
      { label: `阈值（${costLinePctC7 === 0 ? '成本价' : `成本价-${costLinePctC7}%`}）`, value: costLineThreshold !== null ? costLineThreshold.toFixed(2) : '--' },
      ...(openBreakC7 !== null ? [{ label: '竞价开盘价', value: openBreakC7.openPx.toFixed(2) }] : []),
      { label: '现价', value: closePrice.toFixed(2) },
      ...(openBreakC7 !== null ? [{ label: '自救窗口', value: openBreakC7.firstDecline !== null ? `已于 ${fmtMinuteC7(openBreakC7.firstDecline.minute)} 回落（仍跌破阈值，卖出）` : `进行中（截至 ${fmtMinuteC7(openBreakC7.lastMinute)} 拉升中/已回补阈值上方，暂不卖）` }] : []),
      ...(disableSelfRescueC7 ? [{ label: '竞价低开自救', value: '已禁用（9:30 开盘价低于成本线直接卖）' }] : []),
      { label: '判断规则', value: disableSelfRescueC7
        ? (costLinePctC7 === 0
          ? '低于成本价即卖（costLinePct=0）：9:30 开盘价低于成本线直接卖；盘中现价 < 成本价即时卖'
          : `开盘破线直接卖（无竞价低开自救窗口）；盘中现价 < ${costLineMultLabelC7} 即时卖`)
        : (openBreakC7 !== null
          ? `开盘破线 → 拉升中持有；回补至阈值上方则不再止损、待再次跌破阈值再卖；回落时仍跌破阈值才卖。盘中破线 → 现价 < ${costLineMultLabelC7} 即时卖`
          : `现价 < ${costLineMultLabelC7} 即触发`) },
    ],
  };

  // ===== 条件8A/8B：情绪快进快出强制卖出（次日 10:00 强卖，两个触发口径拆分为独立条件展示） =====
  // 买入日为「快进快出日」且买入时间在上一交易日 → 今日上午 10:00 强制卖出。快进快出日判定走
  // checkEmoQuickOutDay（与回测 emoquick 策略口径一致），满足任一口径即触发强卖：
  //   条件8A：买入日上一交易日科技情绪 3 日 EMA < -30；
  //   条件8B：买入日上两个交易日的当日科技情绪原始分（tech_index.json 每日收盘情绪分，非 3 日 EMA）
  //           均处 (-30, -10) 区间且逐日回升（情绪温和回升）。
  // 两条条件分别独立判定与展示（便于区分当前命中的是哪个口径、另一个是否满足），任一命中即走强卖。
  // 买入时间取持仓管理中该股的 buyDate（与浮窗「买入当日不生效」同一数据源）。
  // 时间型条件：10:00 前为「确认中」等待态（10:00 起触发，不参与 5 分钟持续判定）；判定数据缺失按普通持仓处理
  // 2026-10-09 叠加强卖豁免（evaluateQuickOutExempt，口径与回测 buildQuickOutExemptInfo 一致）：
  //   已过 10:00 且口径命中时先评估两种「次日强势」判断（① 10:00 前含 10:00 买点诊断再次触发；
  //   ② 评估时点科技情绪>0 + 低于开盘价<30只 + 资金净流入>0），命中任一则 8A/8B 不判 satisfied
  //   （展示「已豁免」），持仓继续持有、通用条件 1-7 仍正常生效
  const condition8a = {
    name: '情绪快进快出强卖（3日EMA<-30）',
    satisfied: false,
    pending: false,
    pendingMinutes: 0,
    detail: '',
    subConditions: [],
  };
  const condition8b = {
    name: '情绪快进快出强卖（情绪温和回升）',
    satisfied: false,
    pending: false,
    pendingMinutes: 0,
    detail: '',
    subConditions: [],
  };
  // disableQuickOut（2026-12-16）：「3日涨幅最大」模式持仓不含快进快出强卖（与回测 highest_3d_gain
  // 卖点体系一致——通用 7 条件 + 盘中大跌强卖，无次日 10:00 强卖），条件8A/8B 直接标记不适用
  const disableQuickOut = opts != null && opts.disableQuickOut === true;
  if (disableQuickOut) {
    const detail8 = '「3日涨幅最大」模式不含快进快出强卖（回测 highest_3d_gain 卖点体系），本条件不适用';
    condition8a.detail = detail8;
    condition8a.subConditions = [{ label: '状态', value: '不适用' }];
    condition8b.detail = detail8;
    condition8b.subConditions = [{ label: '状态', value: '不适用' }];
  } else {
  {
    const today8 = new Date();
    const isTradingToday8 = isTradingDay(today8);
    const prevTd8 = isTradingToday8 ? getPrevTradingDay(today8) : null;
    const prevTdStr8 = prevTd8 ? dayjs(prevTd8).format('YYYYMMDD') : null;
    const pos8 = (getStockPositions() || []).find((p) => p && String(p.code) === code);
    const buyDateStr8 = pos8?.buyDate != null ? String(pos8.buyDate).replace(/-/g, '') : null;
    const boughtPrevTd8 = buyDateStr8 != null && prevTdStr8 != null && parseInt(buyDateStr8, 10) === parseInt(prevTdStr8, 10);
    const quickInfo8 = boughtPrevTd8 ? checkEmoQuickOutDay(buyDateStr8) : null;
    const after10am8 = dayjs().format('HHmm') >= '1000';
    const buyDateText8 = buyDateStr8 != null ? formatDateStr(parseInt(buyDateStr8, 10)) : '缺失';
    const emaText8 = quickInfo8?.ema != null ? String(quickInfo8.ema) : '无数据';
    const rangeText8 = quickInfo8
      ? `${quickInfo8.prev2Raw != null ? quickInfo8.prev2Raw : '缺失'} / ${quickInfo8.prevRaw != null ? quickInfo8.prevRaw : '缺失'}`
      : '缺失 / 缺失';
    const emaDescA8 = `买入日上一交易日（${quickInfo8?.prevDateStr ? formatDateStr(parseInt(quickInfo8.prevDateStr, 10)) : '缺失'}）科技情绪 3 日 EMA ${emaText8} < ${EMO_QUICK_OUT_EMA}`;
    const rangeDescB8 = `买入日上两交易日当日科技情绪温和回升（${quickInfo8?.prev2Raw != null ? quickInfo8.prev2Raw : '缺失'} → ${quickInfo8?.prevRaw != null ? quickInfo8.prevRaw : '缺失'}，均在 ${EMO_QUICK_RANGE_LOW}~${EMO_QUICK_RANGE_HIGH} 区间）`;

    if (!isTradingToday8) {
      const detail8 = '今日非交易日，快进快出强卖条件不适用';
      condition8a.detail = detail8;
      condition8a.subConditions = [{ label: '状态', value: '非交易日' }];
      condition8b.detail = detail8;
      condition8b.subConditions = [{ label: '状态', value: '非交易日' }];
    } else if (buyDateStr8 == null) {
      const detail8 = '持仓记录中未找到该股的买入日期，无法判断快进快出强卖';
      condition8a.detail = detail8;
      condition8a.subConditions = [{ label: '状态', value: '无买入日期' }];
      condition8b.detail = detail8;
      condition8b.subConditions = [{ label: '状态', value: '无买入日期' }];
    } else if (!boughtPrevTd8) {
      const detail8 = `买入日 ${buyDateText8} 不是上一交易日（${formatDateStr(parseInt(prevTdStr8, 10))}），不适用快进快出强卖`;
      const subs8 = [
        { label: '买入日', value: buyDateText8 },
        { label: '上一交易日', value: formatDateStr(parseInt(prevTdStr8, 10)) },
        { label: '状态', value: '不适用' },
      ];
      condition8a.detail = detail8;
      condition8a.subConditions = subs8;
      condition8b.detail = detail8;
      condition8b.subConditions = subs8;
    } else {
      // ===== 强卖豁免评估（2026-10-09，口径与回测 buildQuickOutExemptInfo 一致） =====
      // 快进快出口径命中（8A/8B 任一）且已过今日 10:00 时，先做两种「次日强势」判断，命中任一不强卖：
      //   ① 今日 10:00 前（含）买点诊断再次触发（buy_point_checks 每次 allPassed 由服务端记录一条）；
      //   ② 评估时点（诊断每 10 秒一跑，首次评估通常即 10:00 整点后数秒）科技情绪 > 0 且 自选科技股低于开盘价
      //      个股 < 30 只且 主力资金净流入 > 0（三者同时满足，非科技股不参与计数）。
      // 豁免按「日+股」幂等锁定（quick_out_exempt_records.json）：一旦豁免，当日 8A/8B 不再判 satisfied
      // （展示「已豁免」），通用条件 1-7 仍正常生效，先一直拿着等命中其他卖点再卖；
      // 未豁免则照常判 satisfied 并写当日强卖记录，后续诊断凭强卖记录跳过重复评估，
      // 避免 10:00 后数据变化导致豁免结论反复翻转
      const hitQuick8 = quickInfo8.quickByEma === true || quickInfo8.quickByRange === true;
      let exemptInfo8 = null;
      if (hitQuick8 && after10am8) {
        const existingExempt8 = getQuickOutExemptRecord(code);
        const alreadySold8 = getQuickOutForceSoldRecords().some((r) => r && String(r.code) === String(code));
        if (existingExempt8) {
          exemptInfo8 = existingExempt8;
        } else if (!alreadySold8) {
          exemptInfo8 = await evaluateQuickOutExempt(techChange);
          if (exemptInfo8) recordQuickOutExempt(code, pos8?.name, exemptInfo8);
        }
      }
      const exempted8 = hitQuick8 && after10am8 && exemptInfo8 != null;
      const exemptViaText8 = exemptInfo8?.via === 'buy_retrigger' ? '买点再触发' : '10:00 时点强势';
      // ===== 条件8A：3 日 EMA < -30 口径 =====
      if (quickInfo8.quickByEma) {
        if (exempted8) {
          condition8a.exempted = true;
          condition8a.detail = `买入日 ${buyDateText8} 命中快进快出（${emaDescA8}），已触发强卖豁免（${exemptInfo8.detail}），今日不强卖、继续持有，通用卖点条件（1-7）仍正常生效`;
          condition8a.subConditions = [
            { label: '上一交易日3日EMA', value: emaText8 },
            { label: '阈值', value: `< ${EMO_QUICK_OUT_EMA}` },
            { label: '买入日', value: buyDateText8 },
            { label: '豁免依据', value: exemptViaText8 },
          ];
        } else if (!after10am8) {
          condition8a.pending = true;
          condition8a.detail = `买入日 ${buyDateText8} 命中快进快出（${emaDescA8}），今日 10:00 强制卖出（当前 ${dayjs().format('HH:mm')}，等待 10:00）`;
          condition8a.subConditions = [
            { label: '上一交易日3日EMA', value: emaText8 },
            { label: '阈值', value: `< ${EMO_QUICK_OUT_EMA}` },
            { label: '买入日', value: buyDateText8 },
            { label: '强卖时间', value: '今日 10:00' },
          ];
        } else {
          condition8a.satisfied = true;
          condition8a.detail = `买入日 ${buyDateText8} 命中快进快出（${emaDescA8}），已到今日 10:00，强制卖出`;
          condition8a.subConditions = [
            { label: '上一交易日3日EMA', value: emaText8 },
            { label: '阈值', value: `< ${EMO_QUICK_OUT_EMA}` },
            { label: '买入日', value: buyDateText8 },
            { label: '当前时间', value: dayjs().format('HH:mm') },
          ];
        }
      } else {
        condition8a.detail = `买入日未命中 3 日 EMA 口径：上一交易日科技情绪 3 日 EMA ${emaText8}（不满足 < ${EMO_QUICK_OUT_EMA}）`;
        condition8a.subConditions = [
          { label: '上一交易日3日EMA', value: emaText8 },
          { label: '阈值', value: `< ${EMO_QUICK_OUT_EMA}` },
          { label: '状态', value: '未触发' },
        ];
      }
      // ===== 条件8B：情绪温和回升口径（两日原始分均在 (-30, -10) 且逐日回升） =====
      if (quickInfo8.quickByRange) {
        if (exempted8) {
          condition8b.exempted = true;
          condition8b.detail = `买入日 ${buyDateText8} 命中快进快出（${rangeDescB8}），已触发强卖豁免（${exemptInfo8.detail}），今日不强卖、继续持有，通用卖点条件（1-7）仍正常生效`;
          condition8b.subConditions = [
            { label: '上两交易日当日情绪', value: `${quickInfo8.prev2Raw} → ${quickInfo8.prevRaw}` },
            { label: '区间要求', value: `(${EMO_QUICK_RANGE_LOW}, ${EMO_QUICK_RANGE_HIGH}) 且回升` },
            { label: '买入日', value: buyDateText8 },
            { label: '豁免依据', value: exemptViaText8 },
          ];
        } else if (!after10am8) {
          condition8b.pending = true;
          condition8b.detail = `买入日 ${buyDateText8} 命中快进快出（${rangeDescB8}），今日 10:00 强制卖出（当前 ${dayjs().format('HH:mm')}，等待 10:00）`;
          condition8b.subConditions = [
            { label: '上两交易日当日情绪', value: `${quickInfo8.prev2Raw} → ${quickInfo8.prevRaw}` },
            { label: '区间要求', value: `(${EMO_QUICK_RANGE_LOW}, ${EMO_QUICK_RANGE_HIGH}) 且回升` },
            { label: '买入日', value: buyDateText8 },
            { label: '强卖时间', value: '今日 10:00' },
          ];
        } else {
          condition8b.satisfied = true;
          condition8b.detail = `买入日 ${buyDateText8} 命中快进快出（${rangeDescB8}），已到今日 10:00，强制卖出`;
          condition8b.subConditions = [
            { label: '上两交易日当日情绪', value: `${quickInfo8.prev2Raw} → ${quickInfo8.prevRaw}` },
            { label: '区间要求', value: `(${EMO_QUICK_RANGE_LOW}, ${EMO_QUICK_RANGE_HIGH}) 且回升` },
            { label: '买入日', value: buyDateText8 },
            { label: '当前时间', value: dayjs().format('HH:mm') },
          ];
        }
      } else {
        condition8b.detail = `买入日未命中温和回升口径：上两交易日当日科技情绪 ${rangeText8}（不满足均处 ${EMO_QUICK_RANGE_LOW}~${EMO_QUICK_RANGE_HIGH} 区间且回升）`;
        condition8b.subConditions = [
          { label: '上两交易日当日情绪', value: rangeText8 },
          { label: '区间要求', value: `(${EMO_QUICK_RANGE_LOW}, ${EMO_QUICK_RANGE_HIGH}) 且回升` },
          { label: '状态', value: '未触发' },
        ];
      }
      // 写入当日强卖记录（幂等）：任一口径命中即记录，供买点前置诊断 getBuyPointChecks 判断「强卖当日禁止二次买入」
      if (condition8a.satisfied || condition8b.satisfied) {
        recordQuickOutForceSell(code, pos8?.name, quickInfo8.ema, {
          trigger: quickInfo8.trigger,
          prevRaw: quickInfo8.prevRaw,
          prev2Raw: quickInfo8.prev2Raw,
        });
      }
    }
    }
  }

  // ===== 条件9：快进快出系列盘中大跌强卖（当日跌幅较昨收 ≤ -7% 无条件卖出，2026-10-16 实盘新增） =====
  //   阈值可按策略覆盖（opts.crashSellPct，2026-12-25 板块集体高潮5% = -5%）；默认 EMO_QUICK_CRASH_PCT（-7%）
  // 口径与回测一致（emoQuickOutSell 盘中大卖点 + generalSell 桶级预检），共用 engine/crashSellWindow.js：
  //   仅适用于「快进快出系列持仓」——买入日为快进快出日（checkEmoQuickOutDay 判定，含已豁免转通用条件的持仓）；
  //   买入当日不生效（次日起生效，与浮窗「买入当日卖点诊断不生效」口径一致）；
  //   不受强卖豁免保护；2026-10-19 叠加竞价低开自救窗口——竞价首分钟（9:30）跌幅已 ≤ -7% 时，不在 9:30
  //   直接卖出，改为等待资金自救拉升结束的首个「回落且仍 ≤ -7%」的分钟再卖（10:00 前未回落且 10:00 仍
  //   ≤ -7% 则按 10:00 时点价兜底）；非竞价低开（盘中才跌破）仍为即时卖出；
  //   分时点 change 缺失时跳过该点（与回测口径一致）
  // 阈值可按策略覆盖（opts.crashSellPct，2026-12-25 板块集体高潮5% = -5%）；默认 EMO_QUICK_CRASH_PCT（-7%）
  const crashPct9 = Number.isFinite(Number(opts?.crashSellPct)) ? Number(opts.crashSellPct) : EMO_QUICK_CRASH_PCT;
  const condition9 = {
    name: `盘中大跌强卖（跌幅≤${crashPct9}%）`,
    satisfied: false,
    pending: false,
    pendingMinutes: 0,
    detail: '',
    subConditions: [],
  };
  {
    const pos9 = (getStockPositions() || []).find((p) => p && String(p.code) === code);
    const buyDateStr9 = pos9?.buyDate != null ? String(pos9.buyDate).replace(/-/g, '') : null;
    const isOvernight9 = buyDateStr9 != null && parseInt(buyDateStr9, 10) < date;
    // alwaysCrashSell（2026-12-16）：「3日涨幅最大」模式的盘中大跌强卖对该策略全部隔夜持仓无条件生效
    //（与回测 registry 给 highest_3d_gain 统一注入 crashSell 的口径一致），不要求买入日为快进快出日
    const alwaysCrashSell9 = opts != null && opts.alwaysCrashSell === true;
    const quickDayInfo9 = buyDateStr9 != null ? checkEmoQuickOutDay(buyDateStr9) : null;
    const isQuickOutSeries9 = alwaysCrashSell9 || quickDayInfo9?.quickOut === true;
    const crashSellLabel9 = alwaysCrashSell9 ? '策略通用盘中大跌强卖' : '快进快出系列盘中大跌强卖';
    const buyDateText9 = buyDateStr9 != null ? formatDateStr(parseInt(buyDateStr9, 10)) : '缺失';
    const baseSubs9 = [
      { label: '买入日', value: buyDateText9 },
      { label: '跌幅阈值（较昨收）', value: `≤ ${crashPct9}%` },
    ];
    if (!isQuickOutSeries9 || !isOvernight9) {
      condition9.detail = !isQuickOutSeries9
        ? '非快进快出系列持仓（买入日非快进快出日），本条件不适用'
        : (alwaysCrashSell9
          ? '「3日涨幅最大」持仓为买入当日，盘中大跌强卖次日起生效'
          : '快进快出系列持仓但为买入当日，本条件次日起生效');
      condition9.subConditions = [...baseSubs9, { label: '状态', value: !isQuickOutSeries9 ? '不适用' : '买入当日' }];
    } else {
      // 仅快进快出系列隔夜持仓拉当日分时（控制请求量），用竞价低开自救窗口口径定位卖出点
      let crashLoc9 = null;
      let tlineOk9 = false;
      try {
        const tline9 = await getSingleStockTlineDataByDate(code, date);
        const pts9 = (tline9?.line || [])
          .filter((p) => p && p.minute != null && p.change != null && p.last_px != null && Number(p.last_px) > 0)
          .map((p) => ({ minute: Number(p.minute), change: Number(p.change), lastPx: Number(p.last_px) }))
          .sort((a, b) => a.minute - b.minute);
        tlineOk9 = true;
        crashLoc9 = locateCrashSellPoint(pts9, { crashPct: crashPct9 });
      } catch (e) { /* 分时拉取失败按数据缺失处理 */ }
      const crashPt9 = crashLoc9?.pt || null;
      const fmtMinute9 = (m) => `${String(Math.floor(m / 100)).padStart(2, '0')}:${String(m % 100).padStart(2, '0')}`;
      if (crashPt9) {
        condition9.satisfied = true;
        condition9.detail = `${crashSellLabel9}：${describeCrashSell({ ...crashLoc9, threshold: crashPct9 })}，无条件卖出（不受强卖豁免保护）`;
        condition9.subConditions = [
          ...baseSubs9,
          { label: '触发时间', value: fmtMinute9(crashPt9.minute) },
          { label: '当时跌幅', value: `${Number(crashPt9.change).toFixed(2)}%` },
        ];
      } else {
        condition9.detail = !tlineOk9
          ? '当日分时数据拉取失败，无法判断盘中大跌强卖'
          : `当日分时未见跌幅 ≤ ${crashPct9}% 的分钟（截至 ${dayjs().format('HH:mm')}），未触发`;
        condition9.subConditions = [...baseSubs9, { label: '状态', value: !tlineOk9 ? '数据缺失' : '未触发' }];
      }
    }
  }

  // 按策略禁用部分卖出条件（opts.disabledConditions：条件名数组；2026-12-25 板块集体高潮5% 启用，
  // 禁用「连续三日抗分歧弱势」）：被禁用的条件不参与触发计数（satisfiedCount / isSell）
  const disabledSellNames = new Set(Array.isArray(opts?.disabledConditions) ? opts.disabledConditions : []);
  const conditions = [condition1, condition2, condition3, condition4, condition5, condition6, condition7, condition8a, condition8b, condition9]
    .filter(c => !disabledSellNames.has(c.name));
  const satisfiedCount = conditions.filter(c => c.satisfied).length;
  const isSell = satisfiedCount > 0;

  let conclusion;
  if (isSell) {
    const satisfiedNames = conditions.filter(c => c.satisfied).map(c => c.name).join('、');
    conclusion = `共触发 ${satisfiedCount} 个卖出条件（${satisfiedNames}），建议关注并考虑减仓或卖出`;
  } else {
    conclusion = '所有卖出条件均未触发，当前可继续持有';
  }

  return {
    isSell,
    closePrice,
    ma5,
    ma10,
    ma10Slope: ma10Slope !== null ? parseFloat(ma10Slope.toFixed(2)) : null,
    change: parseFloat(change.toFixed(2)),
    techEmotion: techChange !== null ? parseFloat(techChange.toFixed(2)) : null,
    resilienceScore: resilienceScore !== null ? parseFloat(resilienceScore.toFixed(2)) : null,
    conditions,
    conclusion,
  };
};

// ========== 单股回测 ==========
// 对一只股票在指定日期范围内进行买卖点回测
const backtestSingleStock = async (code, stockName, startDate, endDate) => {
  // 获取足够多的 K 线数据（最近 100 天，覆盖日期范围 + MA10 计算所需的缓冲）
  const klineData = await getSingleStockData(code, 100);
  if (!klineData || klineData.length === 0) {
    return {
      code,
      stockName,
      error: '无K线数据',
      trades: [],
      klineData: [],
      markers: [],
      summary: { totalTrades: 0, realizedTrades: 0, winTrades: 0, winRate: 0, totalProfit: 0, totalProfitPct: 0, avgProfitPct: 0 },
    };
  }

  const sortedKline = [...klineData].sort((a, b) => a.trade_date - b.trade_date);

  const start = parseInt(String(startDate).replace(/-/g, ''));
  const end = parseInt(String(endDate).replace(/-/g, ''));

  const techIndexData = getAllTechIndexData();
  const isSh688 = code.startsWith('sh688');
  const indexCode = isSh688 ? 'sh000688' : 'sz399006';

  const trades = [];
  const markers = [];
  let currentBuy = null;

  // 收集回测日期范围内的所有交易日
  const tradingDays = [];
  for (const kline of sortedKline) {
    const tradeDate = parseInt(kline.trade_date);
    if (tradeDate >= start && tradeDate <= end) {
      tradingDays.push(tradeDate);
    }
  }

  // 分批并行拉取所有交易日的分时数据（每批 5 天，批次间隔 200ms）
  const tlineCache = {}; // { [date]: { stock: tlineData, index: tlineData } }
  const BATCH_SIZE = 5;
  for (let i = 0; i < tradingDays.length; i += BATCH_SIZE) {
    const batch = tradingDays.slice(i, i + BATCH_SIZE);
    const batchRequests = [];
    for (const tradeDate of batch) {
      batchRequests.push(
        getSingleStockTlineDataByDate(code, tradeDate).then(data => ({ type: 'stock', date: tradeDate, data })),
        getSingleStockTlineDataByDate(indexCode, tradeDate).then(data => ({ type: 'index', date: tradeDate, data })),
      );
    }
    const batchResults = await Promise.all(batchRequests);
    for (const r of batchResults) {
      if (!tlineCache[r.date]) tlineCache[r.date] = {};
      tlineCache[r.date][r.type] = r.data;
    }
    // 批次间间隔 200ms，避免对数据源造成过大压力
    if (i + BATCH_SIZE < tradingDays.length) {
      await sleep(200);
    }
  }

  // 逐天处理买卖点逻辑（使用预取的分时数据，无需重复请求）
  for (const kline of sortedKline) {
    const tradeDate = parseInt(kline.trade_date);
    if (tradeDate < start || tradeDate > end) continue;

    // 使用预取的分时数据计算抗分歧指数
    const cachedStockTline = tlineCache[tradeDate]?.stock;
    const cachedIndexTline = tlineCache[tradeDate]?.index;
    let resilienceScore = null;
    try {
      const stockLine = cachedStockTline?.line || [];
      const indexLine = cachedIndexTline?.line || [];
      if (stockLine.length > 0 && indexLine.length > 0) {
        const limitType = getLimitTypeByCode(code);
        resilienceScore = calculateResilience(indexLine, stockLine, limitType);
      }
    } catch (e) {
      // 忽略分时数据获取失败
    }
    kline.resilienceScore = resilienceScore;

    if (!currentBuy) {
      // 提前检查情绪冰点作为性能优化，checkBuyPoint 内部也会独立验证
      const freezing = isEmotionFreezing(techIndexData, tradeDate);
      if (!freezing.isFreezing) continue;

      const buyResult = await checkBuyPoint(code, tradeDate, sortedKline, cachedStockTline, cachedIndexTline);
      if (buyResult.isBuy) {
        currentBuy = {
          buyDate: tradeDate,
          buyPrice: buyResult.buyPrice,
          openChange: buyResult.openChange,
          reason: buyResult.reason,
          freezingReason: freezing.reason,
        };
        markers.push({
          time: formatDateStr(tradeDate),
          position: 'belowBar',
          color: '#f5222d',
          shape: 'arrowUp',
          text: `买 ${buyResult.buyPrice.toFixed(2)}`,
        });
      }
    } else {
      const sellResult = await checkSellPoint(code, tradeDate, sortedKline, cachedStockTline, cachedIndexTline);
      if (sellResult.isSell) {
        const profit = sellResult.sellPrice - currentBuy.buyPrice;
        const profitPct = profit / currentBuy.buyPrice * 100;
        const holdingDays = calcHoldingDays(currentBuy.buyDate, tradeDate);

        trades.push({
          buyDate: currentBuy.buyDate,
          buyDateStr: formatDateStr(currentBuy.buyDate),
          buyPrice: parseFloat(currentBuy.buyPrice.toFixed(2)),
          sellDate: tradeDate,
          sellDateStr: formatDateStr(tradeDate),
          sellPrice: parseFloat(sellResult.sellPrice.toFixed(2)),
          profit: parseFloat(profit.toFixed(2)),
          profitPct: parseFloat(profitPct.toFixed(2)),
          holdingDays,
          openChange: currentBuy.openChange,
          buyReason: currentBuy.reason,
          sellReason: sellResult.reason,
        });

        markers.push({
          time: formatDateStr(tradeDate),
          position: 'aboveBar',
          color: '#52c41a',
          shape: 'arrowDown',
          text: `卖 ${sellResult.sellPrice.toFixed(2)}`,
        });

        currentBuy = null;
      }
    }
  }

  // 仍未卖出的部分用最后一个交易日收盘价平仓
  if (currentBuy) {
    const lastKline = sortedKline[sortedKline.length - 1];
    const sellPrice = parseFloat(lastKline.close_px);
    const profit = sellPrice - currentBuy.buyPrice;
    const profitPct = profit / currentBuy.buyPrice * 100;
    const holdingDays = calcHoldingDays(currentBuy.buyDate, lastKline.trade_date);

    trades.push({
      buyDate: currentBuy.buyDate,
      buyDateStr: formatDateStr(currentBuy.buyDate),
      buyPrice: parseFloat(currentBuy.buyPrice.toFixed(2)),
      sellDate: lastKline.trade_date,
      sellDateStr: formatDateStr(lastKline.trade_date),
      sellPrice,
      profit: parseFloat(profit.toFixed(2)),
      profitPct: parseFloat(profitPct.toFixed(2)),
      holdingDays,
      openChange: currentBuy.openChange,
      buyReason: currentBuy.reason,
      sellReason: '回测结束仍持有，按末日收盘价平仓',
      isUnrealized: true,
    });

    markers.push({
      time: formatDateStr(lastKline.trade_date),
      position: 'aboveBar',
      color: '#fa8c16',
      shape: 'arrowDown',
      text: `平 ${sellPrice.toFixed(2)}`,
    });
  }

  // 汇总统计前，按买入日期升序排列交易记录
  trades.sort((a, b) => a.buyDate - b.buyDate);

  const realizedTrades = trades.filter(t => !t.isUnrealized);
  const winTrades = realizedTrades.filter(t => t.profit > 0);
  const lossTrades = realizedTrades.filter(t => t.profit <= 0);
  const totalProfit = realizedTrades.reduce((s, t) => s + t.profit, 0);
  const totalProfitPct = realizedTrades.length > 0
    ? parseFloat(((realizedTrades.reduce((product, t) => product * (1 + t.profitPct / 100), 1) - 1) * 100).toFixed(2))
    : 0;
  const winRate = realizedTrades.length > 0
    ? parseFloat((winTrades.length / realizedTrades.length * 100).toFixed(2))
    : 0;
  const avgProfitPct = realizedTrades.length > 0
    ? parseFloat((totalProfitPct / realizedTrades.length).toFixed(2))
    : 0;

  return {
    code,
    stockName,
    klineData: sortedKline,
    trades,
    markers,
    summary: {
      totalTrades: trades.length,
      realizedTrades: realizedTrades.length,
      winTrades: winTrades.length,
      lossTrades: lossTrades.length,
      winRate,
      totalProfit: parseFloat(totalProfit.toFixed(2)),
      totalProfitPct: parseFloat(totalProfitPct.toFixed(2)),
      avgProfitPct,
    },
  };
};

// ========== 回测入口 ==========
const backtestBuySell = async (stockCodes, startDate, endDate) => {
  if (!Array.isArray(stockCodes) || stockCodes.length === 0) {
    return { success: false, message: '请选择至少一只股票' };
  }
  if (!startDate || !endDate) {
    return { success: false, message: '请选择回测日期范围' };
  }

  const monitorStocks = getMonitorStocks();
  const results = [];

  for (const code of stockCodes) {
    const stockInfo = monitorStocks.find(s => s.code === code);
    const stockName = stockInfo?.name || code;
    try {
      const result = await backtestSingleStock(code, stockName, startDate, endDate);
      results.push(result);
    } catch (error) {
      console.error(`回测 ${code} 失败:`, error.message);
      results.push({
        code,
        stockName,
        error: error.message,
        trades: [],
        klineData: [],
        markers: [],
        summary: {
          totalTrades: 0, realizedTrades: 0, winTrades: 0, lossTrades: 0,
          winRate: 0, totalProfit: 0, totalProfitPct: 0, avgProfitPct: 0,
        },
      });
    }
    await sleep(80);
  }

  return { success: true, data: results };
};

// ========== 即时买点诊断 ==========
// 前置检查：容灾7项条件全部通过
// 通过后：筛选当日抗分歧指数 > 8 的个股
// 未通过：列出所有条件的满足情况
// @param {string|number} targetDate - 目标日期（YYYYMMDD 或 YYYY-MM-DD），不传则使用今天
// @param {boolean} refresh - 是否刷新实时数据
// @returns {Object} 诊断结果
// ========== 买点前置7项诊断检查 ==========
// 重度刷新节流：多个前端每10秒轮询 + 抽屉打开均携带 refresh:1，
// 而重度刷新（全量成分股K线爬取 + 大盘数据拉取）的结果不被任何检查项消费（检查项均读本地文件），
// 30 秒内只真正执行一次，避免重复全量爬取拖慢响应
let _lastBuyPointHeavyRefreshAt = 0;
const BUY_POINT_HEAVY_REFRESH_INTERVAL = 30 * 1000;

// buyCutoffMinute：买入时段门禁上限（默认 13:30）；科技进攻类快进快出策略传 1400（与回测 pickBestStock 的 14:00 口径一致）
const getBuyPointChecks = async (targetDate = null, refresh = false, force = false, buyCutoffMinute = BUY_TIME_MAX_MINUTE, opts = {}) => {
  // skipQuickOutChecks（2026-12-16）：「3日涨幅最大」模式（highest_3d_gain，非快进快出类）不适用
  // 快进快出两项检查——回测中该策略无快进快出机制（强卖当日禁买 / 买入提示均不存在），线上同步跳过，
  // 避免科技进攻持仓触发的快进快出强卖记录误伤本模式买点
  const skipQuickOutChecks = opts?.skipQuickOutChecks === true;
  let targetDay;
  if (targetDate) {
    const dateStr = String(targetDate).replace(/-/g, '');
    targetDay = dayjs(dateStr, 'YYYYMMDD');
  } else {
    // 非交易日 / 开盘前（09:30 前当日行情尚未产生）一律回退到最近一个交易日
    targetDay = dayjs(resolveAnalysisDate());
  }

  const targetDateStr = targetDay.format('YYYYMMDD');
  const checks = [];
  let allPassed = true;

  let freshDapanData = null;
  let freshOpeningStats = null;

  // force=true（前端手动刷新按钮）绕过 30 秒节流，随时点击随时真正重拉
  if (refresh && (force || Date.now() - _lastBuyPointHeavyRefreshAt >= BUY_POINT_HEAVY_REFRESH_INTERVAL)) {
    _lastBuyPointHeavyRefreshAt = Date.now();
    // 大盘、科技情绪、开盘统计互相独立，并行刷新（2026-11-15 提速：原来串行累加时延）
    const refreshTasks = [
      (async () => {
        try {
          const d = await getDaPanData();
          if (d) {
            freshDapanData = d;
            fs.writeFileSync(dapanDataPath, JSON.stringify(d, null, 2));
          }
        } catch (e) {
          console.error('刷新大盘数据失败:', e.message);
        }
      })(),
      (async () => {
        try {
          await updateCurrentTechIndexData();
        } catch (e) {
          console.error('刷新科技情绪失败:', e.message);
          try {
            await getCurrentTechEmotion();
          } catch (e2) {
            // ignore
          }
        }
      })(),
    ];
    if (isInOpeningCheckWindow()) {
      refreshTasks.push((async () => {
        try {
          freshOpeningStats = await fetchOpeningBelowCount();
        } catch (e) {
          console.error('刷新开盘涨跌家数失败:', e.message);
        }
      })());
    }
    await Promise.all(refreshTasks);
  }

  // ============================================================
  // 检查1：前一日为情绪冰点（或今日分时中存在情绪 <-40 的冰点情况）【已注释停用，保留代码】
  // 暂停该前置条件，不再作为买点必要条件
  // ============================================================
  // const techIndexData = getAllTechIndexData();
  // const freezingResult = isEmotionFreezing(techIndexData, targetDateStr);
  // const intradayBelowResult = hasTodayIntradayEmotionBelow(-40);
  // const check4Passed = freezingResult.isFreezing === true || intradayBelowResult.hasBelow;
  // let emotionFreezingReason;
  // if (freezingResult.isFreezing) {
  //   emotionFreezingReason = freezingResult.reason;
  // } else if (intradayBelowResult.hasBelow) {
  //   emotionFreezingReason = `前一日未触发情绪冰点，但今日分时存在情绪 < -40（最低 ${intradayBelowResult.min}），触发日内冰点`;
  // } else {
  //   emotionFreezingReason = freezingResult.reason || '前一日未触发情绪冰点条件，今日分时也未破 -40';
  // }
  // checks.push({
  //   id: 'emotion_freezing', title: '情绪冰点（前一日或今日分时）', passed: check4Passed,
  //   value: check4Passed ? '是' : '否',
  //   detail: {
  //     prev1: freezingResult.prev1?.changeSumResult ?? null,
  //     prev2: freezingResult.prev2?.changeSumResult ?? null,
  //     prev3: freezingResult.prev3?.changeSumResult ?? null,
  //     avg3: freezingResult.avg3 || null,
  //     intradayMin: intradayBelowResult.min,
  //     intradayBelowCount: intradayBelowResult.belowRecords.length,
  //   },
  //   reason: emotionFreezingReason,
  // });
  // if (!check4Passed) allPassed = false;

  // 检查2：最近5min资金净流入大于阈值（默认 20 亿）
  // 快进快出「资金净流入阈值动态调节」线上同步（2026-10-21 用户新增）：阈值按 emo_quick_fund_gate.json
  // 动态取值——每天首次启动回测 / 持仓增删后台重跑回测后，按成交序列（半仓 ×0.5 折算收益率）计算：
  // 连续 2 笔未超 3% → 提高到 30 亿；任一笔超 3% → 回落 20 亿（见 emoQuickFundGateLive.js）；
  // 状态缺失时回退固定 20 亿。开盘初期（9:30-9:35 不满 5min）回退为"9:30 开盘至当前"累计净流入判定（sinceOpen）
  // 「30 亿抬高态强制两次买入」线上同步（2026-10-21 用户新增）：恰好持有 1 笔未满仓（<100%）tech 持仓
  // 待补买第二份时，检查2 固定按基准 20 亿判定——第一次建仓用 30 亿阈值、后续补买自动降为 20 亿
  //（与回测 rangeBacktest.js waitingSecondLeg 同口径）
  const fundGate = getLiveFundInflowThreshold();
  const techLegState = getTechHalfPositionState();
  const waitingSecondLeg = techLegState.waitingSecondLeg === true;
  const firstLeg = waitingSecondLeg ? techLegState.positions[0] : null;
  const fundThreshold = waitingSecondLeg ? EMO_QUICK_FUND_INFLOW_BASE : fundGate.threshold;
  const inflowResult = getRecent5MinInflow();
  const check5Passed = inflowResult.hasData && inflowResult.diff > fundThreshold;
  const inflowWindowText = inflowResult.sinceOpen ? '开盘至当前' : '最近 5 分钟';
  const waitingNote = firstLeg
    ? `（已持 ${firstLeg.name || firstLeg.code} 仓位 ${firstLeg.weight != null ? firstLeg.weight : 50}%，${firstLeg.buyDate || '?'} 买入；补买阈值降为基准 ${EMO_QUICK_FUND_INFLOW_BASE} 亿）`
    : '';
  checks.push({
    id: 'fund_inflow',
    title: inflowResult.sinceOpen ? `开盘至当前资金净流入大于 ${fundThreshold} 亿（开盘不满 5min）` : `最近 5min 资金净流入大于 ${fundThreshold} 亿`,
    passed: check5Passed,
    value: inflowResult.hasData ? `${inflowResult.diff >= 0 ? '+' : ''}${inflowResult.diff.toFixed(2)}亿` : '数据不足',
    detail: {
      currentTime: inflowResult.currentTime, pastTime: inflowResult.pastTime,
      currentValue: inflowResult.currentTime ? inflowResult.currentValue : null,
      pastValue: inflowResult.pastTime ? inflowResult.pastValue : null,
      sinceOpen: !!inflowResult.sinceOpen,
      fundGate,
      waitingSecondLeg,
      ...(firstLeg ? { firstLeg } : {}),
    },
    reason: check5Passed ? `${inflowWindowText}资金净流入 ${inflowResult.diff.toFixed(2)} 亿（${inflowResult.pastTime}→${inflowResult.currentTime}），超过 ${fundThreshold} 亿阈值${waitingNote}`
      : !inflowResult.hasData ? '资金数据不足，无法判断最近 5 分钟净流入'
        : `${inflowWindowText}资金净流入 ${inflowResult.diff.toFixed(2)} 亿（${inflowResult.pastTime}→${inflowResult.currentTime}），未达到 ${fundThreshold} 亿阈值${waitingNote}`,
  });
  if (!check5Passed) allPassed = false;

  // 检查3：当前量能（amountChangeDiff = 今日累计成交额 − 昨日全天成交额）为正，且大于 5min 前的值
  // 豁免规则：今日或前一交易日 hasIce: true（盘中情绪触及 -39 退潮冰点）时，量能条件自动豁免
  const volumeResult = getRecent5MinVolumeChange();

  // 读取科技情绪日级别数据，判断今日/前一交易日是否 hasIce
  let todayHasIce = false;
  let yesterdayIceDate = null;
  try {
    const techIndexDataForIce = getAllTechIndexData();
    const sortedTech = [...techIndexDataForIce].sort((a, b) => a.date - b.date);
    const todayIceItem = sortedTech.find(item => parseInt(item.date) === parseInt(targetDateStr));
    todayHasIce = !!(todayIceItem && todayIceItem.hasIce === true);
    const beforeIceItems = sortedTech.filter(item => parseInt(item.date) < parseInt(targetDateStr));
    const yesterdayIceItem = beforeIceItems.length > 0 ? beforeIceItems[beforeIceItems.length - 1] : null;
    if (yesterdayIceItem && yesterdayIceItem.hasIce === true) {
      yesterdayIceDate = yesterdayIceItem.date;
    }
  } catch (e) {
    console.error('读取科技情绪 hasIce 数据失败:', e.message);
  }
  const iceExempt = todayHasIce || yesterdayIceDate !== null;

  if (iceExempt) {
    const iceSource = todayHasIce
      ? `今日(${formatDateStr(targetDateStr)})`
      : `昨日(${formatDateStr(yesterdayIceDate)})`;
    checks.push({
      id: 'volume_expansion', title: '当前量能为正（今日累计成交额超昨日全天）', passed: true, exempted: true,
      value: volumeResult.hasData
        ? `${volumeResult.last5minVol - volumeResult.prev5minVol >= 0 ? '增加' : '减少'} ${Math.abs(volumeResult.last5minVol - volumeResult.prev5minVol).toFixed(2)}亿（已豁免）`
        : '已豁免',
      detail: {
        currentTime: volumeResult.currentTime,
        pastTime: volumeResult.pastTime,
        prev5minVol: volumeResult.hasData ? volumeResult.prev5minVol : null,
        last5minVol: volumeResult.hasData ? volumeResult.last5minVol : null,
        increase5min: volumeResult.hasData ? parseFloat((volumeResult.last5minVol - volumeResult.prev5minVol).toFixed(2)) : null,
      },
      reason: `${iceSource}盘中科技情绪触及 -39 退潮冰点（hasIce: true），情绪已达冰点量能条件自动豁免`,
    });
  } else {
    // 判定规则（2026-10-20 用户定）：只看当前 amountChangeDiff 的值本身是否为正（今日累计成交额超昨日全天），
    // 不再用「现在 vs 5min 前」相邻两个 amountChangeDiff 的变化值判定；5min 前对比仅作展示参考
    const checkVolumePassed = volumeResult.hasData && volumeResult.last5minVol > 0;
    const volIncrease = volumeResult.last5minVol - volumeResult.prev5minVol;
    checks.push({
      id: 'volume_expansion', title: '当前量能为正（今日累计成交额超昨日全天）', passed: checkVolumePassed,
      value: volumeResult.hasData ? `${volumeResult.last5minVol >= 0 ? '+' : '-'} ${Math.abs(volumeResult.last5minVol).toFixed(2)}亿` : '数据不足',
      detail: {
        currentTime: volumeResult.currentTime,
        pastTime: volumeResult.pastTime,
        prev5minVol: volumeResult.hasData ? volumeResult.prev5minVol : null,
        last5minVol: volumeResult.hasData ? volumeResult.last5minVol : null,
        increase5min: volumeResult.hasData ? parseFloat(volIncrease.toFixed(2)) : null,
      },
      reason: !volumeResult.hasData ? '量能数据不足，无法判断当前量能'
        : checkVolumePassed
          ? `当前量能 ${volumeResult.last5minVol.toFixed(2)} 亿为正，今日累计成交额已超过昨日全天`
          : `当前量能 ${volumeResult.last5minVol.toFixed(2)} 亿为负，今日累计成交额尚未超过昨日全天`,
    });
    if (!checkVolumePassed) allPassed = false;
  }

  // 检查4：开盘后自选科技股低于开盘价不超过「科技股数的 25%（向上取整）」（2026-10-20 用户要求：同步回测/训练营口径）
  // 阈值 = ceil(参与计数的科技股数 × 25%)（向上取整），取代原固定 30 只；2026-10-16 起仅在科技股
  //（isTech !== false）内部筛选，非科技股不参与本次判断（线上实盘与所有回测策略统一）
  const inOpeningWindow = isInOpeningCheckWindow();
  if (inOpeningWindow) {
    let openingStats = freshOpeningStats;
    if (!openingStats) openingStats = await fetchOpeningBelowCount();
    // 懒加载阈值常量（避免加载期循环依赖）
    const { OPENING_BELOW_RATIO } = require('./buySellBacktest/constants');
    const validCount = openingStats ? Number(openingStats.validCount || 0) : 0;
    const openingBelowMax = Math.ceil(validCount * OPENING_BELOW_RATIO);
    const ratioText = `（阈值 = 科技股数 ${validCount} 只的 25% 向上取整）`;
    const check7Passed = openingStats && openingStats.belowCount <= openingBelowMax;
    checks.push({
      id: 'opening_below', title: `开盘后自选科技股低于开盘价不超过科技股数的 25%（${openingBelowMax} 只）`, passed: check7Passed,
      value: openingStats ? `${openingStats.belowCount} / ${openingStats.validCount || openingStats.total}只` : '检查中...',
      reason: check7Passed ? `开盘后自选科技股共 ${validCount} 只，${openingStats.belowCount} 只现价低于 9:30 开盘价，未超过 ${openingBelowMax} 只${ratioText}`
        : openingStats && openingStats.belowCount > openingBelowMax ? `开盘后自选科技股共 ${validCount} 只，${openingStats.belowCount} 只现价低于 9:30 开盘价，超过 ${openingBelowMax} 只阈值，市场开盘跳水严重${ratioText}`
          : '分时数据获取异常',
    });
    if (!check7Passed) allPassed = false;
  } else {
    checks.push({
      id: 'opening_below', title: '开盘后自选科技股低于开盘价不超过科技股数的 25%', passed: true,
      value: '非交易时段',
      reason: '此项检查仅在交易日 9:30-10:00 之间生效，当前时段跳过',
    });
  }

  // 检查6：9:30 竞价开盘科技情绪 > 30 时，后续触发买点要求当前科技情绪 < 10（开盘过热需回落才可买；2026-10-19 用户改：80 → 30、40 → 10）
  let intradayRecords = [];
  try {
    const { data: intradayData } = getTechEmotionIntraday();
    intradayRecords = Array.isArray(intradayData[targetDateStr]) ? intradayData[targetDateStr] : [];
  } catch (e) {
    intradayRecords = [];
  }
  // 找 9:30 竞价开盘记录（time '0930'），找不到时回退取当日第一条
  const openRec = intradayRecords.find(r => String(r.time).padStart(4, '0') === '0930') || intradayRecords[0];
  const openingAuctionEmotion = openRec && typeof openRec.value === 'number' ? openRec.value : null;
  const latestEmotionRec = intradayRecords.length > 0 ? intradayRecords[intradayRecords.length - 1] : null;
  const currentTechEmotion = latestEmotionRec && typeof latestEmotionRec.value === 'number' ? latestEmotionRec.value : null;

  let checkEmotionRetracePassed;
  let emotionRetraceReason;
  if (openingAuctionEmotion === null) {
    checkEmotionRetracePassed = true;
    emotionRetraceReason = '暂无 9:30 竞价科技情绪分时数据，跳过该检查';
  } else if (openingAuctionEmotion <= 30) {
    checkEmotionRetracePassed = true;
    emotionRetraceReason = `9:30 竞价科技情绪 ${openingAuctionEmotion.toFixed(2)} 未超过 30，当前情绪须低于 10 的限制不生效`;
  } else if (currentTechEmotion === null) {
    checkEmotionRetracePassed = false;
    emotionRetraceReason = `9:30 竞价科技情绪 ${openingAuctionEmotion.toFixed(2)} 超过 30，但暂无当前分时数据，无法确认情绪回落至 10 以下`;
  } else if (currentTechEmotion < 10) {
    checkEmotionRetracePassed = true;
    emotionRetraceReason = `9:30 竞价科技情绪 ${openingAuctionEmotion.toFixed(2)} 超过 30，当前科技情绪 ${currentTechEmotion.toFixed(2)} 已回落至 10 以下，允许买入`;
  } else {
    checkEmotionRetracePassed = false;
    emotionRetraceReason = `9:30 竞价科技情绪 ${openingAuctionEmotion.toFixed(2)} 超过 30，当前科技情绪 ${currentTechEmotion.toFixed(2)} 未回落至 10 以下，禁止买入`;
  }
  checks.push({
    id: 'emotion_retrace_after_open', title: '竞价情绪超 30 时当前情绪须低于 10', passed: checkEmotionRetracePassed,
    value: openingAuctionEmotion === null ? '暂无分时数据' : `开盘 ${openingAuctionEmotion.toFixed(2)} / 当前 ${currentTechEmotion === null ? '--' : currentTechEmotion.toFixed(2)}`,
    reason: emotionRetraceReason,
  });
  if (!checkEmotionRetracePassed) allPassed = false;

  // ============================================================
  // 新增：买入时段门禁 + 双指数 3 日线斜率门禁（与回测 pickBestStock 规则一致）
  // ============================================================
  // 买点时刻：实时场景取当前分钟（北京时间），历史/空数据回退 1455
  const isTodayTarget = targetDay.isSame(dayjs(), 'day');
  const buyMinute = isTodayTarget
    ? Number(dayjs().format('HHmm'))
    : 1455;
  const cutoffMinute = Number(buyCutoffMinute) > 0 ? Number(buyCutoffMinute) : BUY_TIME_MAX_MINUTE;
  const cutoffText = `${String(Math.floor(cutoffMinute / 100)).padStart(2, '0')}:${String(cutoffMinute % 100).padStart(2, '0')}`;
  const buyTimePassed = Number.isFinite(buyMinute) && buyMinute <= cutoffMinute;
  const fmtBM = (m) => `${String(Math.floor(m/100)).padStart(2,'0')}:${String(m%100).padStart(2,'0')}`;
  checks.push({
    id: 'buy_time_gate',
    title: `买入时段门禁（仅 9:30 – 11:30 / 13:00 – ${cutoffText}）`,
    passed: buyTimePassed,
    value: buyTimePassed ? `买点时刻 ${fmtBM(buyMinute)} 在允许时段内` : `买点时刻 ${fmtBM(buyMinute)} 已过 ${cutoffText}，不允许买入`,
    reason: buyTimePassed
      ? `买点触发时刻 ${fmtBM(buyMinute)} 在允许时段（9:30 – 11:30 或 13:00 – ${cutoffText}）内`
      : `买点触发时刻 ${fmtBM(buyMinute)} 已过 ${cutoffText}，规则禁止此时段交易`,
  });
  if (!buyTimePassed) allPassed = false;

  // 双指数 3 日线斜率门禁（实时查询，无状态）：与回测 withDualGateInfo 口径对齐（2026-11-17 用户确认）——
  // 任一指数允许出手即通过（gatePassed = !allBlocked），命中后候选个股再按允许市场过滤
  // （创业板指通过 → 主板/创业板可买；科创50 通过 → 科创板可买；个股市场过滤由
  //   buildTopGainersByMarket 的 gatePassedList / candidatePool 完成，与回测 pickBestStock 一致）
  try {
    const gate = await queryLiveIndexGate(null, targetDateStr, buyMinute);
    const cybGate = gate?.cybGate;
    const starGate = gate?.starGate;
    const cybPassed = cybGate?.passed === true;
    const starPassed = starGate?.passed === true;
    // "允许出手" 语义：两个指数的整体门禁（规则① 持续负斜率、规则② 转正窗口）至少有一个市场可买；
    // 此前要求两个指数都通过，导致科创50 T+1 禁买日（如 2026-11-17）全天买点不提示、与回测不一致
    const anyPassed = cybPassed || starPassed;
    const fmtGate = (g, name) => g?.reason || `${name} 数据不足`;
    const slopeStr = (g) => g?.slope != null ? `${g.slope >= 0 ? '+' : ''}${g.slope.toFixed(2)}°` : '数据不足';
    const allowedMarkets = [];
    if (cybPassed) allowedMarkets.push('主板/创业板');
    if (starPassed) allowedMarkets.push('科创板');
    const marketText = allowedMarkets.length > 0 ? `允许市场: ${allowedMarkets.join('/')}` : '两个指数均未通过，禁止买入';
    const reasonParts = [];
    reasonParts.push(`创业板指 ${slopeStr(cybGate)}：${fmtGate(cybGate, '创业板指')}`);
    reasonParts.push(`科创50 ${slopeStr(starGate)}：${fmtGate(starGate, '科创50')}`);
    checks.push({
      id: 'index_ma3_slope_gate',
      title: '双指数 3 日线斜率门禁（任一指数可买即通过）',
      passed: anyPassed,
      value: anyPassed ? `${marketText}（${cybPassed ? '创业板指✅' : '创业板指❌'} ${starPassed ? '科创50✅' : '科创50❌'}）` : `${cybPassed ? '创业板指✅' : '创业板指❌'} ${starPassed ? '科创50✅' : '科创50❌'}，${marketText}`,
      reason: reasonParts.join('；'),
    });
    if (!anyPassed) allPassed = false;
  } catch (e) {
    console.error('双指数 3 日线斜率门禁查询失败:', e.message);
    checks.push({
      id: 'index_ma3_slope_gate',
      title: '双指数 3 日线斜率门禁',
      passed: true, // 查询失败不阻断，标记为通过但提示数据暂不可用
      value: '数据暂不可用',
      reason: `双指数 3 日线斜率门禁查询失败：${e.message}，暂不阻断买入`,
    });
  }

  // 快进快出强卖当日禁买：诊断目标日已有「情绪快进快出 10:00 强制卖出」记录（缓存文件
  // quick_out_force_sell.json，由卖点诊断条件8触发时写入）→ 当日买点诊断不再命中，
  // 与回测 emoquick 策略「强卖当日禁止二次买入（哪怕买点再次触发）」规则对齐
  // 「3日涨幅最大」模式（skipQuickOutChecks）不含快进快出机制，两项检查整体跳过
  const quickOutSoldRecords = skipQuickOutChecks ? [] : getQuickOutForceSoldRecords(targetDateStr);
  const quickOutSoldText = quickOutSoldRecords
    .map((r) => `${r.name || ''}(${r.code}) ${r.time || ''}`.trim())
    .join('、');
  checks.push({
    id: 'quick_out_no_rebuy',
    title: skipQuickOutChecks ? '快进快出强卖当日禁买（本模式不适用）' : '快进快出强卖当日禁买',
    passed: quickOutSoldRecords.length === 0,
    value: skipQuickOutChecks
      ? '不含快进快出机制'
      : (quickOutSoldRecords.length === 0 ? '当日无快进快出强卖记录' : `当日已强卖 ${quickOutSoldRecords.length} 只`),
    reason: skipQuickOutChecks
      ? '「3日涨幅最大」模式不含快进快出机制（与回测 highest_3d_gain 一致），不因快进快出强卖记录禁买'
      : (quickOutSoldRecords.length === 0
        ? '当日无「情绪快进快出 10:00 强制卖出」记录，不影响买入'
        : `当日已发生情绪快进快出 10:00 强制卖出（${quickOutSoldText}），当日禁止二次买入（哪怕买点再次触发），买点诊断不命中`),
  });
  if (quickOutSoldRecords.length > 0) allPassed = false;

  // 快进快出买入提示：今日若按买点买入且今日为「快进快出日」（判定口径与卖点诊断条件8/回测
  // emoquick 策略一致：① 上一交易日 3 日 EMA < -30；② 上两交易日当日科技情绪原始分均处 -30~-10
  // 区间且回升），该笔持仓不走通用卖点、次日上午 10:00 强制卖出。提示性检查项，不阻断买入（可正常买）
  const quickOutHint = !skipQuickOutChecks && /^\d{8}$/.test(String(targetDateStr || '')) ? checkEmoQuickOutDay(targetDateStr) : null;
  checks.push({
    id: 'quick_out_buy_hint',
    title: skipQuickOutChecks ? '快进快出买入提示（本模式不适用）' : '快进快出买入提示',
    passed: true, // 提示项，不阻断买入
    value: skipQuickOutChecks
      ? '不含快进快出机制'
      : (quickOutHint?.quickOut ? '快进快出日（次日10:00强卖）' : '普通买入日'),
    reason: skipQuickOutChecks
      ? '「3日涨幅最大」模式不含快进快出机制，买入后走通用卖点诊断 + 盘中大跌强卖（与回测 highest_3d_gain 一致）'
      : (quickOutHint?.quickOut
        ? (quickOutHint.trigger === 'range_rising'
          ? `今日为快进快出买入日：上两交易日当日科技情绪温和回升（${quickOutHint.prev2Raw} → ${quickOutHint.prevRaw}，均在 ${EMO_QUICK_RANGE_LOW}~${EMO_QUICK_RANGE_HIGH} 区间），今日买入的持仓不走通用卖点，次日上午 10:00 强制卖出`
          : `今日为快进快出买入日：上一交易日科技情绪 3 日 EMA ${quickOutHint.ema} < ${EMO_QUICK_OUT_EMA}，今日买入的持仓不走通用卖点，次日上午 10:00 强制卖出`)
        : '今日为普通买入日，买入后走通用卖点诊断（情绪数据缺失时同样按普通持仓处理）'),
  });

  const passedCount = checks.filter(c => c.passed).length;
  const totalCheckCount = checks.length;

  const conclusion = allPassed
    ? '全部前置条件已满足，可以出手买入，但是请分仓 1/3，随后逐步分批买入，分仓管理是最后一道防火墙，谨防尾盘大盘跳水！'
    : '当前前置条件未全部满足，请耐心等待，不要盲目出手。';

  // 买点命中记录（2026-10-09 新增，2026-11-05 口径对齐回测）：诊断目标日为今日且
  // 「runBuyPointDiagnosis 对应的 4 项核心买点条件」全部通过时记录一条命中（同分钟幂等），
  // 供快进快出强卖豁免①（次日 10:00 前买点诊断再次触发）读取。
  // 口径必须与回测 buildQuickOutExemptInfo → runBuyPointDiagnosis 完全一致，
  // 所以只看 fund_inflow / volume_expansion / opening_below / emotion_retrace_after_open 这 4 项，
  // 忽略 buy_time_gate / index_ma3_slope_gate / quick_out_no_rebuy 等策略模式附加门禁
  // （这些门禁阻断实盘买点命中，但不应阻断"豁免①"的判定——豁免①语义是"次日 10:00 前策略最核心买点再次出现"）。
  const HIT_RECORD_CORE_CHECK_IDS = ['fund_inflow', 'volume_expansion', 'opening_below', 'emotion_retrace_after_open'];
  const coreChecksAllPassed = HIT_RECORD_CORE_CHECK_IDS.every((cid) => {
    const c = checks.find((x) => x && x.id === cid);
    return !!c && c.passed === true;
  });
  if (coreChecksAllPassed && targetDateStr === dayjs().format('YYYYMMDD')) {
    recordBuyPointHit(targetDateStr);
  }

  return {
    success: true,
    data: {
      targetDate: targetDateStr,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      refreshed: refresh,
      checks,
      allPassed,
      passedCount,
      totalCheckCount,
      isFreezingDay: false, // 情绪冰点检查已注释停用，固定返回 false
      freezingReason: null, // 情绪冰点检查已注释停用，固定返回 null
      conclusion,
    },
  };
};

// ========== 筛选抗分歧指数 > 8 的个股 ==========
// 买点诊断涨跌幅排名排除的股票（不参与 3 日涨幅排名）
const BUY_POINT_EXCLUDED_CODES = new Set(['sh688498', 'sh688808']); // 源杰科技、联讯仪器

// 买点候选筛选（加全局门槛过滤可选）
// filterGate=true 时，对 change / reports 模式也加：①买点时刻 ≤ 1330、②跟踪指数 3 日线斜率门禁通过、
//   ③抗分歧 ≥ GLOBAL_RESILIENCE_MIN
const getBuyPointStocks = async (targetDate = null, sortBy = 'resilience', reportDays = 3, filterGate = false) => {
  let targetDay;
  if (targetDate) {
    const dateStr = String(targetDate).replace(/-/g, '');
    targetDay = dayjs(dateStr, 'YYYYMMDD');
  } else {
    // 非交易日 / 开盘前（09:30 前当日行情尚未产生）一律回退到最近一个交易日
    targetDay = dayjs(resolveAnalysisDate());
  }
  const targetDateStr = targetDay.format('YYYYMMDD');

  const monitorStocks = getMonitorStocks();
  const isChangeMode = sortBy === 'change';
  const isReportMode = sortBy === 'reports';
  const isResilienceMode = !isChangeMode && !isReportMode;

  // filterGate=true 时：计算买点时刻、预查询一次指数 3 日线斜率门禁（所有股票共享同一份结果）
  let gateBuyMinute = null;       // 买点时刻（数字分钟），历史日回退到 1455
  let gateIndexResult = null;     // queryLiveIndexGate 返回值（双指数 gate 结果）
  if (filterGate) {
    // 买点时刻：当前交易日取当前分钟（北京时间），历史交易日取 1455（尾盘买点典型时点）
    const isToday = targetDay.isSame(dayjs(), 'day');
    gateBuyMinute = isToday
      ? Number(dayjs().format('HHmm'))
      : 1455;
    // ① 买入时段门禁：整个请求在 > 1330 时直接返回空（所有股票同过同不过）
    if (Number.isFinite(gateBuyMinute) && gateBuyMinute > BUY_TIME_MAX_MINUTE) {
      return {
        success: true,
        data: {
          targetDate: targetDateStr,
          timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
          matchedStocks: [],
          checkedCount: monitorStocks.length,
          sortBy: isChangeMode ? 'change' : (isReportMode ? 'reports' : 'resilience'),
          reportDays: isReportMode ? ndays : null,
          gateFilterInfo: { buyTimeBlocked: true, buyMinute: gateBuyMinute, maxAllowed: BUY_TIME_MAX_MINUTE },
        },
      };
    }
    gateIndexResult = await queryLiveIndexGate(null, targetDateStr, gateBuyMinute);
  }

  // 涨跌幅/研报模式下，filterGate=true 也需要拉指数分时（算抗分歧）；否则只有抗分歧模式需要
  const needIndexTline = isResilienceMode || (filterGate && (isChangeMode || isReportMode));
  let kcIndexLine = [];
  let cyIndexLine = [];
  if (needIndexTline) {
    const [kcIndexTline, cyIndexTline] = await Promise.all([
      getSingleStockTlineDataByDate('sh000688', targetDateStr),
      getSingleStockTlineDataByDate('sz399006', targetDateStr),
    ]);
    kcIndexLine = kcIndexTline?.line || [];
    cyIndexLine = cyIndexTline?.line || [];
  }

  // 研报覆盖索引（日期 → 股票名 → 覆盖数），与训练营回测研报策略共用
  const reportIndex = isReportMode ? loadReportIndex() : null;
  // 研报覆盖窗口：研报目录中 ≤ 今日的最近 N 个报告日期（N=3/5，研报可发布于周末，故以真实日期而非回退后的交易日为界）
  const ndays = reportDays === 5 ? 5 : 3;
  const reportWinDates = isReportMode
    ? Object.keys(reportIndex).filter(d => d <= dayjs().format('YYYYMMDD')).sort().slice(-ndays)
    : [];

  // 阶段1：并行拉取所有股票的K线数据（10并发）
  const klineResults = await batchParallel(monitorStocks, async (stock) => {
    try {
      const klineData = await getSingleStockData(stock.code, 30);
      return { stock, klineData };
    } catch (e) {
      return { stock, klineData: null, error: e.message };
    }
  }, 10);

  // 阶段1.5：filterGate=true 时并行预拉所有股票的当日分时数据（算抗分歧，10并发），避免循环内 N+1 查询
  let stockTlineCache = new Map(); // code → line[]
  if (filterGate) {
    const tlineResults = await batchParallel(monitorStocks, async (stock) => {
      try {
        const tline = await getSingleStockTlineDataByDate(stock.code, targetDateStr);
        return { code: stock.code, line: tline?.line || [] };
      } catch (e) {
        return { code: stock.code, line: [] };
      }
    }, 10);
    for (const r of tlineResults) stockTlineCache.set(r.code, r.line);
  }

  // 阶段2：本地处理K线数据（涨跌幅模式不过滤，抗分歧模式筛选通过MA10条件的股票）
  const passedStocks = [];
  let checkedCount = 0;

  // 涨跌幅/研报模式：数据缺失的股票也纳入（涨跌幅 null、研报覆盖按兜底窗口统计），不做任何过滤；
  // 但 filterGate=true 时必须有完整 K 线数据才能算涨幅 + MA3 斜率，noData 直接跳过
  const pushNoDataStock = (stock) => {
    if (filterGate) { checkedCount++; return; } // filterGate 时 K 线缺失 = 没法过滤，直接跳过
    if (isChangeMode) {
      passedStocks.push({
        stock,
        openPrice: null, prevClose: null, openChange: null,
        change: null, change3d: null, buyPrice: null,
        noData: true,
      });
    } else if (isReportMode) {
      passedStocks.push({
        stock,
        openPrice: null, prevClose: null, openChange: null,
        change: null, change3d: null, changeNd: null, buyPrice: null,
        reportCount: sumReportCount(stock.name, reportWinDates, reportIndex),
        noData: true,
      });
    }
  };

  for (const { stock, klineData, error } of klineResults) {
    if (error) {
      if (!isResilienceMode) console.error(`诊断 ${stock.code} 买点失败:`, error);
      pushNoDataStock(stock);
      continue;
    }
    if (!klineData || klineData.length === 0) {
      pushNoDataStock(stock);
      continue;
    }

    const sortedKline = [...klineData].sort((a, b) => a.trade_date - b.trade_date);
    const targetIdx = sortedKline.findIndex(k => parseInt(k.trade_date) === parseInt(targetDateStr));
    if (targetIdx < 0) {
      pushNoDataStock(stock);
      continue;
    }

    const targetKline = sortedKline[targetIdx];
    const openPrice = parseFloat(targetKline.open_px);
    const closePrice = parseFloat(targetKline.close_px);
    const change = parseFloat(targetKline.change || 0);
    const prevClose = targetIdx > 0 ? parseFloat(sortedKline[targetIdx - 1].close_px) : closePrice;
    const openChange = prevClose > 0 ? parseFloat(((openPrice - prevClose) / prevClose * 100).toFixed(2)) : 0;
    if (!(openPrice > 0) || !(closePrice > 0)) {
      pushNoDataStock(stock);
      continue;
    }

    const buyPrice = parseFloat(((closePrice + openPrice) / 2).toFixed(2));

    // ⑤ 上一交易日一字板过滤（选股通用限制，与 buySellBacktest 口径一致）：
    // 开盘/收盘/全天最低价涨幅均不低于阈值（主板 9.5%、创业/科创 19.5%）→ 次日不买；
    // 数据不足（targetIdx < 2）返回 null 不拦截
    if (targetIdx >= 2
      && isPrevDayOneWordBoardBars(stock.code, sortedKline[targetIdx - 1], sortedKline[targetIdx - 2]) === true) {
      checkedCount++;
      continue;
    }

    // 10日线斜率/价格限制仅在抗分歧模式生效；涨跌幅/研报模式不做此限制
    if (isResilienceMode) {
      let ma10 = targetKline.ma10_px;
      if (ma10 === undefined || ma10 === null) {
        if (targetIdx >= 9) {
          const last10 = sortedKline.slice(targetIdx - 9, targetIdx + 1);
          ma10 = last10.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 10;
        }
      }
      ma10 = ma10 !== undefined && ma10 !== null ? parseFloat(ma10) : null;

      let ma10Slope = null;
      if (ma10 !== null && targetIdx >= 14) {
        const prev5Idx = targetIdx - 5;
        let prevMa10 = sortedKline[prev5Idx].ma10_px;
        if (prevMa10 === undefined || prevMa10 === null) {
          const prev10 = sortedKline.slice(prev5Idx - 9, prev5Idx + 1);
          prevMa10 = prev10.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 10;
        }
        prevMa10 = parseFloat(prevMa10);
        ma10Slope = ma10 - prevMa10;
      }

      if (ma10Slope !== null && ma10Slope < 0) { checkedCount++; continue; }
      if (ma10 !== null && closePrice < ma10) { checkedCount++; continue; }
    }

    // 3日涨幅（涨跌幅模式排序依据）：当前收盘较 3 个交易日前收盘的累计涨幅，数据不足时回退当日涨幅
    let change3d = change;
    if (targetIdx >= 3) {
      const close3Ago = parseFloat(sortedKline[targetIdx - 3].close_px);
      if (close3Ago > 0) {
        change3d = parseFloat(((closePrice - close3Ago) / close3Ago * 100).toFixed(2));
      }
    }

    // N日涨幅（研报模式排序依据，N=3/5 筛选窗口）：同口径按窗口计算，数据不足时回退当日涨幅
    let changeNd = null;
    if (isReportMode) {
      changeNd = change;
      if (targetIdx >= ndays) {
        const closeNAgo = parseFloat(sortedKline[targetIdx - ndays].close_px);
        if (closeNAgo > 0) {
          changeNd = parseFloat(((closePrice - closeNAgo) / closeNAgo * 100).toFixed(2));
        }
      }
    }

    // N日研报覆盖数（研报模式排序依据）：最近 N 个报告日内标题或正文命中股票名的数量
    let reportCount = 0;
    if (isReportMode) {
      reportCount = sumReportCount(stock.name, reportWinDates, reportIndex);
    }

    // filterGate=true：个股级过滤（②跟踪指数 3 日线斜率门禁、③抗分歧 ≥ GLOBAL_RESILIENCE_MIN）
    if (filterGate) {
      const isSh688 = stock.code.startsWith('sh688') || stock.code.startsWith('688');
      const trackedIdx = isSh688 ? STAR_INDEX_CODE : CYB_INDEX_CODE;
      const trackedGate = trackedIdx === STAR_INDEX_CODE ? gateIndexResult?.starGate : gateIndexResult?.cybGate;

      // ② 跟踪的指数 3 日线斜率门禁
      if (!trackedGate || trackedGate.passed !== true) { checkedCount++; continue; }

      // ③ 抗分歧 ≥ GLOBAL_RESILIENCE_MIN（从阶段1.5预拉的 stockTlineCache 取分时数据）
      const indexLine = isSh688 ? kcIndexLine : cyIndexLine;
      const stockLine = stockTlineCache.get(stock.code) || [];
      let resilienceScore = null;
      if (indexLine.length > 0 && stockLine.length > 0) {
        resilienceScore = calculateResilience(indexLine, stockLine, getLimitTypeByCode(stock.code));
        resilienceScore = Number.isFinite(resilienceScore) ? parseFloat(resilienceScore.toFixed(2)) : null;
      }
      if (resilienceScore == null || resilienceScore < GLOBAL_RESILIENCE_MIN) { checkedCount++; continue; }
    }

    checkedCount++;

    passedStocks.push({
      stock,
      openPrice, closePrice, change, prevClose, openChange, buyPrice,
      change3d, changeNd, reportCount,
      isSh688: stock.code.startsWith('sh688') || stock.code.startsWith('688'),
    });
  }

  if (isChangeMode || isReportMode) {
    // 涨跌幅模式：全量自选股按 3 日涨幅从高到低排序；研报模式：按 N 日研报覆盖数从高到低，覆盖数相同取 N 日涨幅大者优先
    // 不做任何过滤、不截断（数据缺失的排最后）
    const sorted = passedStocks.sort((a, b) => {
      if (isReportMode) {
        const ra = a.reportCount == null ? -Infinity : a.reportCount;
        const rb = b.reportCount == null ? -Infinity : b.reportCount;
        if (ra !== rb) return rb - ra;
      }
      const va = (isReportMode ? a.changeNd : a.change3d) == null ? -Infinity : (isReportMode ? a.changeNd : a.change3d);
      const vb = (isReportMode ? b.changeNd : b.change3d) == null ? -Infinity : (isReportMode ? b.changeNd : b.change3d);
      return vb - va;
    });
    const matched = sorted
      .filter(s => !BUY_POINT_EXCLUDED_CODES.has(s.stock.code))
      .map(s => ({
      code: s.stock.code,
      stockName: s.stock.name,
      blockName: s.stock.blockName,
      isImportant: s.stock.isImportant || false,
      openPrice: s.openPrice, prevClose: s.prevClose, openChange: s.openChange,
      change: s.change, change3d: s.change3d, changeNd: s.changeNd, buyPrice: s.buyPrice,
      reportCount: s.reportCount,
    }));

    const backtestRecommendation = isChangeMode && matched.length >= 2
      ? `根据历史回测数据，建议在 9:40 或者 11:00 买涨幅第二的股票 <span style="color:#cf1322;font-weight:700">${matched[1].stockName}</span>；`
      : null;

    return {
      success: true,
      data: {
        targetDate: targetDateStr,
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        matchedStocks: matched,
        checkedCount,
        sortBy: isChangeMode ? 'change' : 'reports',
        reportDays: isReportMode ? ndays : null,
        backtestRecommendation,
      },
    };
  }

  // 抗分歧模式：阶段3 — 并行拉取通过MA10筛选的股票的分时数据，计算抗分歧分数
  const resilienceResults = await batchParallel(passedStocks, async (s) => {
    try {
      const indexLine = s.isSh688 ? kcIndexLine : cyIndexLine;
      if (indexLine.length === 0) return null;

      const stockTline = await getSingleStockTlineDataByDate(s.stock.code, targetDateStr);
      const stockLine = stockTline?.line || [];
      if (stockLine.length === 0) return null;

      const limitType = getLimitTypeByCode(s.stock.code);
      const resilienceScore = calculateResilience(indexLine, stockLine, limitType);

      if (resilienceScore <= 8) return null;

      return {
        code: s.stock.code,
        stockName: s.stock.name,
        blockName: s.stock.blockName,
        isImportant: s.stock.isImportant || false,
        openPrice: s.openPrice, prevClose: s.prevClose, openChange: s.openChange,
        resilienceScore: parseFloat(resilienceScore.toFixed(2)),
        change: s.change, buyPrice: s.buyPrice,
      };
    } catch (e) {
      console.error(`诊断 ${s.stock.code} 抗分歧失败:`, e.message);
      return null;
    }
  }, 10);

  const matchedStocks = resilienceResults.filter(Boolean);
  matchedStocks.sort((a, b) => (b.resilienceScore || 0) - (a.resilienceScore || 0));

  return {
    success: true,
    data: {
      targetDate: targetDateStr,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      matchedStocks,
      checkedCount,
      sortBy: 'resilience',
    },
  };
};

// ========== 开盘实战页：自选股 3 日涨幅榜（按市场分列） ==========
// 每个市场（创业板+主板 / 科创板）各取 3 日涨幅前 5，附实时抗分歧分数、实时涨幅、买点资格与涨停标记；
// 同时返回两个指数的 3 日线斜率门禁信息（供表头披露）
const TOP_GAINERS_PER_MARKET = 5;

// 已收盘 / 非交易日快照（2026-11-14）：目标日数据已不可变，重复请求必须返回完全一致的结果。
// 仅缓存「非目标交易日实时时段」的调用；盘中实时请求仍每次真实重算（用户要求实时刷新）。
// key = `${targetDateStr}|${maxPerMarket}`；限制条目数，避免历史 targetDate 调用无限增长。
const closedTopGainersSnapshot = new Map();
const CLOSED_SNAPSHOT_MAX_ENTRIES = 20;
// 同一 (目标日, limit) 正在严格重试构建时，后续并发请求直接等待同一结果，
// 避免前端 5s 轮询 + 手动刷新在「30s 严格重试窗口」内重复堆叠请求
const closedTopGainersBuilding = new Map(); // key -> { waiters: [] }

// 全局最低抗分歧门槛（与 buySellBacktest.GLOBAL_RESILIENCE_MIN=9 对齐；该常量未从其模块导出，故此处显式声明）
const MIN_RESILIENCE_SCORE = 9;

// 涨跌停阈值：主板 10%，创业板/科创板 20%（与 stockDiagnose.getLimitTypeByCode 口径一致）
const getLimitUpThresholdByCode = (code) => (getLimitTypeByCode(code) === 'MAIN' ? 10 : 20);

// 是否已封涨停（容差 0.3%，规避收盘价四舍五入导致的 9.98%/19.98%）
const isLimitUpChange = (code, change) => {
  const c = Number(change);
  if (!Number.isFinite(c)) return false;
  return c >= getLimitUpThresholdByCode(code) - 0.3;
};

// ============================================================
// 科技进攻 3 日涨幅榜的「涨幅领先但当日爆发力不足」顺延（2026-10-22 用户新增，与回测 N 日涨幅最大系列同口径）：
// 合并榜按 3 日涨幅降序后，若当前满足买点资格、未封涨停的候选 3 日涨幅领先第二名超过 3 个百分点，
// 且其实时分时抗分歧低于第2~5名均值达 3 分（均值 − 该股 ≥ 3），则视为仅历史涨幅大、当日爆发力不足，
// 剔除并顺延下一只（顺延后对新的第一名重新判定）；返回 { pick, skipped }
// ============================================================
const TECH_GAIN_GAP_N = 3; // 科技进攻口径：3 日涨幅榜 → n = 3（百分点 / 抗分歧分）
// 科技进攻 3 日涨幅过热门槛（2026-10-22 用户新增，与回测「3日涨幅最大」规则 10% × N 同口径）：
// 最近 3 日累计涨幅 > 30% 的个股视为已过度上涨，直接不进入买点候选（也不参与榜单排名）
const TECH_GAIN_CAP_PCT = 30;
// ============================================================
// 科技进攻 3 日涨幅榜的「3 日涨幅接近时按当日抗分歧优先」（2026-10-23 用户新增，与回测快进快出系列同口径）：
// 候选池按 3 日涨幅降序后，若第一名与第二名涨幅相差 ≤ 1 个百分点，则比较两者实时抗分歧分数，
// 分数更高者优先（两者分数缺失或相等时保持原涨幅排名）；仅调整前两名的先后顺序，
// 后续涨停 / 抗分歧不足等顺延仍由下方循环统一处理
// ============================================================
const TECH_GAIN_TIE_PCT = 1;
// applyTie（2026-12-16）：「3日涨幅接近时按当日抗分歧优先」仅快进快出类适用（回测 pickBestStock 由
// emoQuickTie 标记驱动）；纯「3日涨幅最大」（highest_3d_gain）不适用，传 false 跳过该规则
const pickTechCandidateWithGainGap = (list, applyTie = true) => {
  let arr = Array.isArray(list) ? list : [];
  const skipped = [];
  let tieInfo = null;
  if (applyTie && arr.length >= 2) {
    const first = arr[0];
    const second = arr[1];
    const cur = Number(first.change3d);
    const sec = Number(second.change3d);
    const gap = cur - sec;
    if (Number.isFinite(gap) && gap <= TECH_GAIN_TIE_PCT) {
      const firstRes = Number(first.resilienceScore);
      const secondRes = Number(second.resilienceScore);
      const swapped = Number.isFinite(firstRes) && Number.isFinite(secondRes) && secondRes > firstRes;
      const pickEntry = swapped ? second : first;
      const dropEntry = swapped ? first : second;
      if (swapped) {
        arr = [second, first, ...arr.slice(2)];
      }
      tieInfo = {
        threshold: TECH_GAIN_TIE_PCT,
        gap: Number(gap.toFixed(2)),
        swapped,
        picked: {
          code: pickEntry.code,
          stockName: pickEntry.stockName,
          change3d: Number(Number(pickEntry.change3d).toFixed(2)),
          resilienceScore: swapped ? secondRes : firstRes,
        },
        dropped: {
          code: dropEntry.code,
          stockName: dropEntry.stockName,
          change3d: Number(Number(dropEntry.change3d).toFixed(2)),
          resilienceScore: swapped ? firstRes : secondRes,
        },
      };
    }
  }
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    if (!s.matchesBuyPoint || s.isLimitUp) continue;
    const second = arr[i + 1];
    const cur = Number(s.change3d);
    const sec = second != null ? Number(second.change3d) : NaN;
    if (Number.isFinite(cur) && Number.isFinite(sec) && cur - sec > TECH_GAIN_GAP_N) {
      const refs = arr.slice(i + 1, i + 5)
        .map(o => Number(o.resilienceScore))
        .filter(v => Number.isFinite(v));
      const self = Number(s.resilienceScore);
      if (refs.length > 0 && Number.isFinite(self)) {
        const avg = refs.reduce((a, b) => a + b, 0) / refs.length;
        if (avg - self >= TECH_GAIN_GAP_N) {
          skipped.push({
            code: s.code,
            stockName: s.stockName,
            change3d: cur,
            gainLead: Number((cur - sec).toFixed(2)),
            resilienceScore: self,
            avgResilience: Number(avg.toFixed(2)),
            diff: Number((avg - self).toFixed(2)),
            threshold: TECH_GAIN_GAP_N,
          });
          continue;
        }
      }
    }
    return { pick: s, skipped, tieInfo };
  }
  return { pick: null, skipped, tieInfo };
};

// ============================================================
// 上一交易日一字板判定（2026-10-05 新增，选股通用限制，与 buySellBacktest 口径一致；同日放宽阈值）：
// 一字板 = 上一交易日竞价开盘涨幅、收盘涨幅、全天最低价涨幅三者均不低于阈值
//（主板 8%、创业板/科创板 16%，口径较真实一字板放宽：全天始终维持普涨、无低位上车机会）；
// 一字板次日常继续一字或大高开，难以低位上车且追高风险大 → 实时买点候选/买点资格一律排除。
// prevBar：上一交易日K线；preBar：上上交易日K线（提供昨收）。
// 返回 true=一字板 / false=非一字板 / null=数据不足无法判定（不拦截）
// ============================================================
const getOneWordBoardThresholdByCode = (code) => (getLimitTypeByCode(code) === 'MAIN' ? 8 : 16);
const isPrevDayOneWordBoardBars = (code, prevBar, preBar) => {
  try {
    if (!prevBar || !preBar) return null;
    const preclose = parseFloat(preBar.close_px);
    const openPx = parseFloat(prevBar.open_px);
    const lowPx = prevBar.low_px != null ? parseFloat(prevBar.low_px) : null;
    const closePx = parseFloat(prevBar.close_px);
    if (!(preclose > 0) || !(openPx > 0) || !(closePx > 0) || lowPx == null || !(lowPx > 0)) return null;
    const chg = (px) => ((px - preclose) / preclose) * 100;
    const threshold = getOneWordBoardThresholdByCode(code);
    return chg(openPx) >= threshold && chg(closePx) >= threshold && chg(lowPx) >= threshold;
  } catch (e) {
    return null;
  }
};

// 同一只股票的日K并发请求合并（2026-11-15 提速）：
//   前端榜单轮询与买点诊断可能同时为同一批股票拉 K 线；这里只保留一份在途请求，
//   后到的调用直接复用，不引入额外缓存、不改变每次诊断的实时性。
const liveKlineInflight = new Map();

const buildTopGainersByMarket = async (targetDate = null, limit = TOP_GAINERS_PER_MARKET, opts = {}) => {
  // limit：每个市场返回的最大条数；传入较大的值（如全部自选股）时用于「优选个股」全量分市场展示
  const maxPerMarket = Number.isFinite(Number(limit)) && Number(limit) > 0
    ? Math.floor(Number(limit))
    : TOP_GAINERS_PER_MARKET;
  // skipQualifiedScan：买点诊断只消费展示榜 / 买点候选，不需要「只看符合条件」补充扫描（最多 60 只个股分时），
  // 跳过可显著缩短一轮诊断耗时（2026-11-15 提速）
  const skipQualifiedScan = opts.skipQualifiedScan === true;
  // disableGainTie（2026-12-16）：「3日涨幅最大」模式选股不含「涨幅接近按抗分歧优先」（纯 highest_3d_gain
  // 口径，仅快进快出类适用）；科技进攻（快进快出）保持原口径开启
  const disableGainTie = opts.disableGainTie === true;
  let targetDay;
  // 集合竞价（9:15-9:30）：当日日 K 线尚未生成，但竞价已有最新价格，
  // 按今日取数并用实时快照补齐当日涨幅，避免刷新后仍展示上一交易日涨幅
  const nowDay = dayjs();
  const nowTimeStr = nowDay.format('HHmm');
  const preOpenAuction = !targetDate
    && isTradingDay(nowDay.toDate())
    && nowTimeStr >= '0915' && nowTimeStr < '0930';
  if (targetDate) {
    targetDay = dayjs(String(targetDate).replace(/-/g, ''), 'YYYYMMDD');
  } else {
    // 开盘前 / 非交易日：当日 K 线尚未生成，回退到上一个交易日，避免榜单为空
    targetDay = preOpenAuction ? nowDay.startOf('day') : dayjs(resolveAnalysisDate());
  }
  const targetDateStr = targetDay.format('YYYYMMDD');

  const isToday = targetDay.isSame(dayjs(), 'day');
  const buyMinute = isToday
    ? Number(dayjs().format('HHmm'))
    : 1455;

  // 已收盘 / 非交易日：返回同一份快照，保证重复请求（含 5s 轮询与手动刷新并发）完全一致。
  // 目标日当天 15:05 前仍视为实时时段，不缓存。
  const nowMinuteOfDay = nowDay.hour() * 60 + nowDay.minute();
  const targetIsToday = targetDateStr === nowDay.format('YYYYMMDD');
  const liveTradingMoment = preOpenAuction
    || (targetIsToday && isTradingDay(nowDay.toDate()) && nowMinuteOfDay < 15 * 60 + 5);
  const snapshotAllowed = !targetDate && !liveTradingMoment;
  const snapshotKey = `${targetDateStr}|${maxPerMarket}`;
  if (snapshotAllowed) {
    const snap = closedTopGainersSnapshot.get(snapshotKey);
    if (snap) return snap;
    const building = closedTopGainersBuilding.get(snapshotKey);
    if (building) {
      return new Promise((resolve) => building.waiters.push(resolve));
    }
    const entry = { waiters: [] };
    closedTopGainersBuilding.set(snapshotKey, entry);
    // 安全阀：异常路径下最多 90s，避免等待方永久挂起
    const guard = setTimeout(() => {
      if (closedTopGainersBuilding.get(snapshotKey) === entry) {
        closedTopGainersBuilding.delete(snapshotKey);
        entry.waiters.splice(0).forEach((resolve) => resolve({ success: false, message: '榜单严格重试超时，下一轮继续重试' }));
      }
    }, 90 * 1000);
    if (guard && typeof guard.unref === 'function') guard.unref();
  }

  // 估值快照（流通市值/市盈率）：非当日缓存时拉取一次，供榜单标注估值禁买原因
  // （已并入下方 Promise.all 与指数门禁并行）
  // 自选股榜单仅纳入科技股（isTech !== false，与全站「自选股科技股」口径一致）；
  // 2026-10-22 起涨幅榜展示全部科技自选股：估值禁买（流通市值 < 200 亿 / 市盈率亏损）个股不再从榜单剔除，
  // 只在名称后标注原因，且仍不进入买点候选
  const monitorStocks = getMonitorStocks().filter(s => s && s.code && s.isTech !== false);
  // 指数门禁 / 两个指数分时 / 估值快照互相独立，四者并行（2026-11-15 提速）
  const [, gate, cybIdxTline, starIdxTline] = await Promise.all([
    ensureWatchlistValuation(),
    queryLiveIndexGate(null, targetDateStr, buyMinute),
    getSingleStockTlineDataByDate(CYB_INDEX_CODE, targetDateStr),
    getSingleStockTlineDataByDate(STAR_INDEX_CODE, targetDateStr),
  ]);
  const cyIndexLine = cybIdxTline?.line || [];
  const kcIndexLine = starIdxTline?.line || [];

  // 阶段1：并行拉取全部自选股 K 线（严格重试，不允许静默丢股票）
  // 2026-11-15：按股票哈希把日K请求分散到雪球 / 同花顺 / 财联社；同一股票的在途请求全局合并
  //   - 每只股票在整轮 30s 窗口内循环重试（单次 2500ms，失败后间隔 200ms 再试）
  //   - 到窗口仍未拿到的股票不会被静默丢弃：结果里通过 dataMissing 显式返回，且不落收盘快照，
  //     下一次 5s 轮询会继续重试，直到拿到为止
  const hasTargetBar = (rows) => Array.isArray(rows) && rows.some((k) => parseInt(k.trade_date) === parseInt(targetDateStr));
  // 非当日目标日必须含目标交易日 K 线；当日开盘前 5 分钟（9:30-9:35）日 K 可能尚未生成，
  // 9:35 起同样严格要求，期间拿不到就继续重试而不是用旧数据凑数
  const requireTargetBar = targetDateStr !== nowDay.format('YYYYMMDD')
    || (isTradingDay(nowDay.toDate()) && nowMinuteOfDay >= 9 * 60 + 35);
  const klineOk = (rows) => (requireTargetBar
    ? hasTargetBar(rows)
    : (Array.isArray(rows) && rows.length > 0));
  // 同一只股票在途请求合并：前端榜单轮询 / 买点诊断同时拉同一批股票时只发一份请求
  const fetchKlineShared = (code, dateKey) => {
    const cacheKey = `${code}|${dateKey}`;
    const existing = liveKlineInflight.get(cacheKey);
    if (existing) return existing;
    // 主源按 code 稳定哈希分散到雪球 / 财联社 / 同花顺（各约 1/3），失败按兜底链切换；
    // klineOk 作为校验：主源返回不含目标交易日 K 线时继续尝试下一个源
    const task = getSingleStockData(code, 30, 2500, null, klineOk)
      .finally(() => {
        if (liveKlineInflight.get(cacheKey) === task) liveKlineInflight.delete(cacheKey);
      });
    liveKlineInflight.set(cacheKey, task);
    return task;
  };
  const KLINE_STRICT_WINDOW_MS = 30 * 1000;
  const klineDeadline = Date.now() + KLINE_STRICT_WINDOW_MS;
  const klineResults = await batchParallel(monitorStocks, async (stock) => {
    let last = null;
    let attempts = 0;
    while (Date.now() < klineDeadline) {
      attempts++;
      try {
        // 2026-11-15 负载均衡：按股票把请求分散到雪球 / 财联社 / 同花顺，主源失败自动兜底；
        // 同一股票在途请求全局合并，避免前端轮询与诊断重复打同一个源
        const d = await fetchKlineShared(stock.code, requireTargetBar ? targetDateStr : 'latest');
        if (klineOk(d)) return { stock, klineData: d, klineAttempts: attempts };
        if (Array.isArray(d) && d.length > 0) last = d;
      } catch (e) {
        // 单次异常继续下一轮，不允许因异常丢股票
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    console.warn(`[日K严格重试] ${stock.code} ${stock.name} 在 ${KLINE_STRICT_WINDOW_MS}ms 内未取到目标交易日K线，标记缺失并等待下一轮继续重试`);
    return { stock, klineData: last, klineAttempts: attempts, klineMissing: true };
  }, 15);

  // 集合竞价阶段：一次性批量拉取实时快照（按市场分组），为当日 K 线缺失的个股补齐竞价涨幅/现价
  const preOpenQuotes = preOpenAuction
    ? await getRealtimeQuotes(monitorStocks.map(s => s.code))
    : null;

  const base = [];
  for (const { stock, klineData } of klineResults) {
    if (!klineData || klineData.length === 0) continue;
    const sortedKline = [...klineData].sort((a, b) => a.trade_date - b.trade_date);
    const targetIdx = sortedKline.findIndex(k => parseInt(k.trade_date) === parseInt(targetDateStr));
    // 当日数据来源：优先当日 K 线；集合竞价阶段当日 K 线尚未生成时，用实时快照的竞价价格/涨幅代替
    let change;
    let currentPrice;   // 当日现价（用于计算 3 日涨幅）
    let prevBar;        // 上一交易日 K 线
    let preBar;         // 上上交易日 K 线
    let baseIdx;        // 3 个交易日前收盘在 sortedKline 中的下标
    if (targetIdx >= 0) {
      const targetKline = sortedKline[targetIdx];
      currentPrice = parseFloat(targetKline.close_px);
      if (!(currentPrice > 0)) continue;
      change = parseFloat(targetKline.change || 0);
      prevBar = sortedKline[targetIdx - 1];
      preBar = sortedKline[targetIdx - 2];
      baseIdx = targetIdx - 3;
    } else {
      const quote = preOpenQuotes ? preOpenQuotes[stock.code] : null;
      const lastIdx = sortedKline.length - 1;
      const lastClose = lastIdx >= 0 ? parseFloat(sortedKline[lastIdx].close_px) : NaN;
      const hasQuote = quote && quote.change !== null && quote.change !== undefined
        && quote.price !== null && quote.price !== undefined && quote.price > 0
        && lastIdx >= 2 && lastClose > 0;
      if (hasQuote) {
        change = Number(quote.change);
        currentPrice = Number(quote.price);
        prevBar = sortedKline[lastIdx];
        preBar = sortedKline[lastIdx - 1];
        // 今日尚无 K 线，lastIdx 即上一交易日：3 个交易日前为 lastIdx - 2
        baseIdx = lastIdx - 2;
      } else if (preOpenAuction && lastIdx >= 0 && lastClose > 0) {
        // 竞价快照暂不可用（9:15 前接口字段为空）：回退到最近一个交易日 K 线，保证榜单不为空
        change = parseFloat(sortedKline[lastIdx].change || 0);
        currentPrice = lastClose;
        prevBar = sortedKline[lastIdx - 1];
        preBar = sortedKline[lastIdx - 2];
        baseIdx = lastIdx - 3;
      } else {
        continue;
      }
    }
    // 3 日涨幅：当前价较 3 个交易日前收盘的累计涨幅，数据不足时回退当日涨幅
    let change3d = change;
    if (baseIdx >= 0) {
      const close3Ago = parseFloat(sortedKline[baseIdx].close_px);
      if (close3Ago > 0) change3d = parseFloat(((currentPrice - close3Ago) / close3Ago * 100).toFixed(2));
    }
    // 上一交易日一字板（开盘/收盘/最低涨幅均≥阈值，主板 8%、创业/科创 16%）不进入买点候选；
    // 2026-10-22 起仍进入涨幅榜全量展示，仅在名称后标注原因（数据不足无法判定时不拦截）
    const prevOneWord = prevBar && preBar
      ? isPrevDayOneWordBoardBars(stock.code, prevBar, preBar)
      : null;
    const isSh688 = stock.code.startsWith('sh688') || stock.code.startsWith('688');
    base.push({ stock, isSh688, change, change3d, prevOneWord });
  }

  const byChange3d = (a, b) => (b.change3d ?? -Infinity) - (a.change3d ?? -Infinity);
  const topCybMain = base.filter(s => !s.isSh688).sort(byChange3d).slice(0, maxPerMarket);
  const topStar = base.filter(s => s.isSh688).sort(byChange3d).slice(0, maxPerMarket);

  // 阶段2：对入选个股拉分时，计算实时涨幅、抗分歧分数、涨停与买点资格
  // 分时同样严格重试；整轮分时阶段共享 15s 重试窗口。
  // 2026-11-15：当日实时优先复用 getSingleStockTlineData（5s TTL + 在途合并 + 分源兜底），
  //   缓存未命中时按 code 稳定哈希分散到雪球 / 财联社 / 同花顺，主源失败再兜底。
  const tlineStageDeadline = Date.now() + 15 * 1000;
  const liveTlineToday = targetDateStr === dayjs().format('YYYYMMDD');
  const fetchTlineOnceStrict = async (code) => {
    let tline = null;
    if (liveTlineToday) {
      tline = await getSingleStockTlineData(code);
    }
    if (!tline || !tline.line || tline.line.length === 0) {
      tline = await getSingleStockTlineDataByDate(code, targetDateStr, {
        ignoreFailCache: true,
        timeoutMs: 2500,
      });
    }
    return tline;
  };
  const fetchTlineStrict = async (code) => {
    let tline = await fetchTlineOnceStrict(code);
    while ((!tline || !tline.line || tline.line.length === 0) && Date.now() < tlineStageDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      tline = await fetchTlineOnceStrict(code);
    }
    return tline;
  };
  const enrich = async (s) => {
    const trackedGate = s.isSh688 ? gate?.starGate : gate?.cybGate;
    const indexLine = s.isSh688 ? kcIndexLine : cyIndexLine;
    // 集合竞价阶段分时本来就不完整，不做严格重试，避免拖慢开盘首屏
    const tline = preOpenAuction
      ? await getSingleStockTlineDataByDate(s.stock.code, targetDateStr)
      : await fetchTlineStrict(s.stock.code);
    const stockLine = tline?.line || [];
    // 实时涨幅：优先取分时最后一分钟累计涨幅，回退 K 线当日涨幅
    const lastPoint = stockLine.length > 0 ? stockLine[stockLine.length - 1] : null;
    const rtChange = lastPoint && Number.isFinite(Number(lastPoint.change))
      ? parseFloat(Number(lastPoint.change).toFixed(2))
      : s.change;
    let resilienceScore = null;
    if (indexLine.length > 0 && stockLine.length > 0) {
      const score = calculateResilience(indexLine, stockLine, getLimitTypeByCode(s.stock.code));
      resilienceScore = Number.isFinite(score) ? parseFloat(score.toFixed(2)) : null;
    }
    // 买点资格：跟踪指数门禁通过 + 抗分歧 ≥ 全局门槛
    // （前一日一字板个股已在组榜阶段剔除，不会进入此处）
    const indexGatePassed = trackedGate?.passed === true;
    const resilienceOk = resilienceScore != null && resilienceScore >= MIN_RESILIENCE_SCORE;
    const isLimitUp = isLimitUpChange(s.stock.code, rtChange);
    const valuationReason = getValuationBlockReason(s.stock.code);
    const matchesBuyPoint = indexGatePassed && resilienceOk && !valuationReason;
    // 名称后的简短说明（2026-10-22 用户新增）：为什么该股不是买点候选。
    // 按排除优先级取第一条：估值禁买 → 昨日一字板 → 3日涨幅过热 → 涨停 → 抗分歧不足；
    // 「涨幅领先但抗分歧弱」在合并榜顺延阶段补充；市场门槛未满足由榜单头部说明统一展示，不逐行标注
    let excludeReason = '';
    if (valuationReason) excludeReason = valuationReason;
    else if (s.prevOneWord === true) excludeReason = '昨日一字板';
    else if (Number.isFinite(s.change3d) && s.change3d > TECH_GAIN_CAP_PCT) excludeReason = `3日涨幅>${TECH_GAIN_CAP_PCT}%`;
    else if (isLimitUp) excludeReason = '涨停';
    else if (!resilienceOk) excludeReason = resilienceScore == null ? '抗分歧缺失' : `抗分歧<${MIN_RESILIENCE_SCORE}`;
    return {
      code: s.stock.code,
      stockName: s.stock.name,
      blockName: s.stock.blockName,
      isSh688: s.isSh688,
      change: rtChange,
      change3d: s.change3d,
      resilienceScore,
      isLimitUp,
      matchesBuyPoint,
      prevOneWord: s.prevOneWord === true,
      valuationBlocked: !!valuationReason,
      excludeReason,
    };
  };

  // 分市场入榜个股并行计算（限流并发，保留原顺序），避免瞬间打爆数据源
  const [cybMainList, starList] = await Promise.all([
    batchParallel(topCybMain, enrich, 8),
    batchParallel(topStar, enrich, 8),
  ]);

  // 满足市场门槛的个股池（仅这两种市场参与排名与买点候选）
  const gatePassedList = [
    ...(gate?.cybGate?.passed === true ? cybMainList : []),
    ...(gate?.starGate?.passed === true ? starList : []),
  ];

  // 「只看符合条件」候选池（2026-10-27 用户新增）：展示榜每市场仅取 maxPerMarket 只，
  // 完全符合条件的个股（excludeReason 为空）可能凑不满 10 只；此处按 3 日涨幅降序对榜单之外的
  // 个股继续补充 enrich，集满 QUALIFIED_TOP_N 只即停止，最多补充至 MAX_QUALIFIED_SCAN 只以控制计算量。
  // 2026-11-14 用户要求：strict 模式只看个股自身条件，不把指数门槛作为过滤条件，
  // 因此候选池覆盖全部市场（不再区分 cybGate / starGate 是否通过）。
  const QUALIFIED_TOP_N = 10;
  const MAX_QUALIFIED_SCAN = 60;
  const qualifiedScan = [...cybMainList, ...starList];
  const scannedCodes = new Set(qualifiedScan.map((s) => s.code));
  const qualifiedGateBase = [...base].sort(byChange3d);
  const qualifiedFound = () => qualifiedScan.reduce((n, s) => n + (s.excludeReason ? 0 : 1), 0);
  const restCandidates = qualifiedGateBase.filter((b) => !scannedCodes.has(b.stock.code));
  // 买点诊断路径不需要「只看符合条件」榜，跳过最多 60 只个股的分时补充扫描（2026-11-15 提速）
  if (!skipQualifiedScan) {
    for (let i = 0; i < restCandidates.length && qualifiedScan.length < MAX_QUALIFIED_SCAN && qualifiedFound() < QUALIFIED_TOP_N; i += 8) {
      const enrichedChunk = await batchParallel(restCandidates.slice(i, i + 8), enrich, 8);
      qualifiedScan.push(...enrichedChunk);
    }
  }

  // 展示榜：按 3 日涨幅降序取前十，不做剔除（涨停 / 3日涨幅>30% / 昨日一字板 / 估值禁买 仍在榜内），
  // 由 excludeReason 说明为什么不是买点候选（2026-10-22）
  // 2026-11-09 用户要求：市场门槛未通过时也照常展示完整榜单，便于查看候选个股；
  // 2026-11-14 起门禁只影响买点候选判定（candidatePool），不再影响「只看符合条件」榜单
  const mergedTop = [...cybMainList, ...starList].sort(byChange3d).slice(0, 10);

  // 买点候选池：剔除估值禁买、昨日一字板与最近 3 日涨幅 > 30% 的个股后按 3 日涨幅降序取前十，
  // 再应用「涨幅领先但当日爆发力不足」顺延，得到唯一买点候选
  const candidatePool = gatePassedList
    .filter(s => s.valuationBlocked !== true
      && s.prevOneWord !== true
      && !(Number.isFinite(Number(s.change3d)) && Number(s.change3d) > TECH_GAIN_CAP_PCT))
    .sort(byChange3d)
    .slice(0, 10);
  const { pick: techPick, skipped: techGainGapSkipped, tieInfo: techGainTie } = pickTechCandidateWithGainGap(candidatePool, !disableGainTie);

  // 榜单逐行补充「买点候选」标记与顺延说明：非候选个股靠 excludeReason 解释为什么不是买点候选
  const gainGapSkippedCodes = new Set((techGainGapSkipped || []).map(s => s.code));
  // 涨幅接近时按抗分歧优先：被让位的原第一名若最终仍未入选，在名称后标注原因
  const tieDroppedCode = techGainTie && techGainTie.swapped === true
    && techPick && techPick.code === techGainTie.picked.code
    ? techGainTie.dropped.code
    : null;
  const decorate = (s) => {
    if (techPick && s.code === techPick.code) return { ...s, isCandidate: true, excludeReason: '' };
    return {
      ...s,
      isCandidate: false,
      excludeReason: gainGapSkippedCodes.has(s.code)
        ? '领先但抗分歧弱'
        : (!s.excludeReason && s.code === tieDroppedCode ? '涨幅接近但抗分歧较低' : s.excludeReason),
    };
  };
  const cybMainOut = cybMainList.map(decorate);
  const starOut = starList.map(decorate);

  // 「只看符合条件」榜单（2026-10-27 用户新增）：完全符合条件的个股（名称后无排除原因）按
  // 3 日涨幅降序取前十；该榜单只按个股条件筛选，不参与指数门槛判断（2026-11-14 用户要求）。
  // 真正买点候选仍由 candidatePool / pickCode 决定，前端按 isCandidate / pickCode 标记。
  const qualifiedTop = qualifiedScan
    .map(decorate)
    .filter((s) => !s.excludeReason)
    .sort(byChange3d)
    .slice(0, QUALIFIED_TOP_N);

  const pickGate = (g) => (g ? {
    slope: g.slope ?? null,
    passed: g.passed === true,
    turnedPosToday: !!g.turnedPosToday,
    daysSinceTurnPos: g.daysSinceTurnPos ?? null,
    turnPosDate: g.turnPosDate ?? null,
    turnedNegToday: !!g.turnedNegToday,
    daysSinceTurnNeg: g.daysSinceTurnNeg ?? null,
    turnNegDate: g.turnNegDate ?? null,
    reason: g.reason || '',
  } : null);

  // 严格重试后仍缺失的个股：显式返回，绝不静默丢弃（前端/日志可据此提示，下一轮继续重试）
  const missingKlineStocks = klineResults
    .filter((r) => r.klineMissing === true || !r.klineData || !klineOk(r.klineData))
    .map((r) => ({
      code: r.stock.code,
      stockName: r.stock.name,
      blockName: r.stock.blockName || '',
      klineAttempts: r.klineAttempts || 0,
      reason: '同花顺/财联社多轮重试后仍未取到目标交易日K线',
    }));

  const result = {
    success: true,
    data: {
      targetDate: targetDateStr,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      buyMinute,
      cybGate: pickGate(gate?.cybGate),
      starGate: pickGate(gate?.starGate),
      markets: { cybMain: cybMainOut, star: starOut },
      // 科技进攻唯一买点候选（已按「涨幅领先但当日爆发力不足」顺延）与顺延明细
      mergedTop: mergedTop.map(decorate),
      // 「只看符合条件」榜单：完全符合条件的个股（按 3 日涨幅降序，最多 10 只），开关开启时前端展示
      qualifiedTop,
      pickCode: techPick?.code || null,
      gainGapSkipped: techGainGapSkipped,
      // 3 日涨幅接近（第一名与第二名相差 ≤ 1 个百分点）时的抗分歧优先判定明细（未触发时为 null）
      gainTie: techGainTie,
      // 严格重试后仍缺数据的个股（正常为 0；不为 0 时本轮不落快照，下一轮继续重试）
      dataMissing: missingKlineStocks,
      dataMissingCount: missingKlineStocks.length,
    },
  };

  // 已收盘 / 非交易日快照：必须本轮所有自选股都拿到目标日 K 线才落快照，
  // 避免把一次网络抖动造成的残缺榜单固化；有缺失时下一次 5s 轮询会继续严格重试
  if (snapshotAllowed && missingKlineStocks.length === 0) {
    if (closedTopGainersSnapshot.size >= CLOSED_SNAPSHOT_MAX_ENTRIES) {
      closedTopGainersSnapshot.delete(closedTopGainersSnapshot.keys().next().value);
    }
    closedTopGainersSnapshot.set(snapshotKey, result);
  }
  // 唤醒同一构建轮次的并发等待者（无论是否完整，都先返回本轮结果；有缺失则下一轮继续重试）
  if (snapshotAllowed) {
    const entry = closedTopGainersBuilding.get(snapshotKey);
    if (entry) {
      closedTopGainersBuilding.delete(snapshotKey);
      entry.waiters.splice(0).forEach((resolve) => resolve(result));
    }
  }
  return result;
};

// 2026-11-15 引入的 1s 短 TTL / 并发合并（TOP_GAINERS_LIVE_TTL_MS / topGainersInflight / topGainersResultCache）
// 2026-11-16 干掉：用户反馈科技进攻候选股卡片涨幅经常不实时，根因是 TTL 缓存 + 并发合并让同参请求直接复用 1s 内旧结果。
// 前端已固定 5s 轮询 + force，每次都应该真正重算；同参并发现在各自独立执行 buildTopGainersByMarket。
const getTopGainersByMarket = async (targetDate = null, limit = TOP_GAINERS_PER_MARKET, opts = {}) => {
  return buildTopGainersByMarket(targetDate, limit, opts);
};

// ========== 个股买点诊断：7 项前置检查 + 个股抗分歧指数检查 ==========
const getSingleStockBuyPointDiagnosis = async (code, targetDate = null, refresh = false, minute = null) => {
  if (!code) {
    return { success: false, message: '缺少股票代码' };
  }

  // 1. 复用 7 项前置条件检查
  const checksResult = await getBuyPointChecks(targetDate, refresh);
  const checks = [...(checksResult.data?.checks || [])];
  let allPassed = checksResult.data?.allPassed === true;

  // 2. 计算个股抗分歧指数（与 getBuyPointStocks 逻辑一致）
  let targetDay;
  if (targetDate) {
    const dateStr = String(targetDate).replace(/-/g, '');
    targetDay = dayjs(dateStr, 'YYYYMMDD');
  } else {
    // 非交易日 / 开盘前（09:30 前当日行情尚未产生）一律回退到最近一个交易日
    targetDay = dayjs(resolveAnalysisDate());
  }
  const targetDateStr = targetDay.format('YYYYMMDD');

  const isSh688 = code.startsWith('sh688') || code.startsWith('688');
  const indexCode = isSh688 ? 'sh000688' : 'sz399006';
  const indexTline = await getSingleStockTlineDataByDate(indexCode, targetDateStr);
  const indexLine = indexTline?.line || [];

  const stockTline = await getSingleStockTlineDataByDate(code, targetDateStr);
  const stockLine = stockTline?.line || [];

  let resilienceScore = null;
  // 全局最低抗分歧门槛：买点时刻个股抗分歧 ≥ 9（与回测 pickBestStock 的 GLOBAL_RESILIENCE_MIN 对齐）
  let resilienceReason = '未获取到个股或指数分时数据，无法计算抗分歧指数';
  let resilienceValue = '无数据';

  if (indexLine.length > 0 && stockLine.length > 0) {
    const limitType = getLimitTypeByCode(code);
    resilienceScore = calculateResilience(indexLine, stockLine, limitType);
    resilienceScore = parseFloat(resilienceScore.toFixed(2));
    resilienceValue = resilienceScore != null ? `${resilienceScore.toFixed(2)}` : '无数据';
  }

  const check8Passed = resilienceScore !== null && resilienceScore >= 9;
  if (check8Passed) {
    resilienceReason = `个股抗分歧指数 ${resilienceScore.toFixed(2)}，满足全局最低 9 阈值`;
  } else if (resilienceScore !== null) {
    resilienceReason = `个股抗分歧指数 ${resilienceScore.toFixed(2)}，低于全局最低 9 阈值，个股抗跌性不足`;
  }

  checks.push({
    id: 'stock_resilience',
    title: '个股抗分歧指数 ≥ 9',
    passed: check8Passed,
    value: resilienceValue,
    reason: resilienceReason,
  });
  if (!check8Passed) allPassed = false;

  // 3. 个股价格是否低于10日线
  const klineData = await getSingleStockData(code, 30);
  let ma10CheckPassed = false;
  let ma10CheckReason = '未获取到K线数据';
  let ma10CheckValue = '无数据';
  if (klineData && klineData.length > 0) {
    const sortedKline = [...klineData].sort((a, b) => a.trade_date - b.trade_date);
    const targetIdx = sortedKline.findIndex(k => parseInt(k.trade_date) === parseInt(targetDateStr));
    if (targetIdx >= 0) {
      const targetKline = sortedKline[targetIdx];
      const closePrice = parseFloat(targetKline.close_px);
      let ma10 = targetKline.ma10_px;
      if (ma10 === undefined || ma10 === null) {
        if (targetIdx >= 9) {
          const last10 = sortedKline.slice(targetIdx - 9, targetIdx + 1);
          ma10 = last10.reduce((sum, k) => sum + parseFloat(k.close_px), 0) / 10;
        }
      }
      ma10 = ma10 !== undefined && ma10 !== null ? parseFloat(ma10) : null;
      if (ma10 !== null) {
        ma10CheckPassed = closePrice >= ma10;
        ma10CheckValue = `收盘价${closePrice.toFixed(2)} / 10日线${ma10.toFixed(2)}`;
        ma10CheckReason = ma10CheckPassed
          ? `收盘价 ${closePrice.toFixed(2)} 不低于10日线 ${ma10.toFixed(2)}`
          : `收盘价 ${closePrice.toFixed(2)} 低于10日线 ${ma10.toFixed(2)}，价格偏弱，不适合买入`;
      } else {
        ma10CheckReason = 'K线数据不足，无法计算10日线';
      }
    }
  }
  checks.push({
    id: 'price_above_ma10',
    title: '价格不低于10日线',
    passed: ma10CheckPassed,
    value: ma10CheckValue,
    reason: ma10CheckReason,
  });
  if (!ma10CheckPassed) allPassed = false;

  // 附加检查：双指数 3 日线斜率门禁（查询失败或数据不足时不影响 allPassed，只标记为"数据暂不可用"）
  // minute 优先用调用方传入；没传时取目标交易日的 14:55（模拟回测尾盘买点触发的典型时点）
  try {
    const diagMinute = minute || (targetDay.isSame(dayjs(), 'day')
      ? dayjs().format('HHmm')
      : '1455');

    // 买入时段门禁（与回测 pickBestStock 里的 BUY_TIME_MAX_MINUTE=1330 对齐）
    const mNum = Number(diagMinute);
    const buyTimePassed = Number.isFinite(mNum) && mNum <= 1330;
    const fmtMinute = (m) => `${String(Math.floor(m/100)).padStart(2,'0')}:${String(m%100).padStart(2,'0')}`;
    checks.push({
      id: 'buy_time_gate',
      title: '买入时段门禁（仅 9:30 – 11:30 / 13:00 – 13:30）',
      passed: buyTimePassed,
      value: buyTimePassed
        ? `买点时刻 ${fmtMinute(mNum)} 在允许时段内`
        : `买点时刻 ${fmtMinute(mNum)} 已过 13:30，不允许买入`,
      reason: buyTimePassed
        ? `买点触发时刻 ${fmtMinute(mNum)} 在允许时段（9:30 – 11:30 或 13:00 – 13:30）内`
        : `买点触发时刻 ${fmtMinute(mNum)} 已过 13:30，规则禁止此时段交易`,
    });
    if (!buyTimePassed) allPassed = false;

    const liveGate = await queryLiveIndexGate(code, targetDateStr, diagMinute);
    if (liveGate) {
      const trackedIdx = codeToGateIndex(code);
      const trackedName = gateIndexName(trackedIdx);
      const trackedGate = trackedIdx === STAR_INDEX_CODE ? liveGate.starGate : liveGate.cybGate;
      const slopeStr = trackedGate?.slope != null ? `${trackedGate.slope >= 0 ? '+' : ''}${trackedGate.slope.toFixed(2)}°` : '数据不足';
      // 只关心该股票**跟踪的那个指数**是否通过，不是两个指数合并的 gatePassed
      const gatePassed = trackedGate?.passed === true;
      checks.push({
        id: 'index_ma3_slope_gate',
        title: `${trackedName} 3 日线斜率门禁`,
        passed: gatePassed,
        value: `跟踪${trackedName}，斜率 ${slopeStr}，${gatePassed ? '允许出手' : '禁止出手'}`,
        reason: trackedGate?.reason || '门禁判定失败',
      });
      if (!gatePassed) allPassed = false;
    }
  } catch (e) {
    checks.push({
      id: 'index_ma3_slope_gate',
      title: '双指数 3 日线斜率门禁',
      passed: true,
      value: '数据暂不可用',
      reason: `门禁查询异常：${e.message || String(e)}`,
    });
  }

  const passedCount = checks.filter(c => c.passed).length;
  const totalCheckCount = checks.length;

  const conclusion = allPassed
    ? '全部条件已满足，可以出手买入，但是请分仓 1/3，随后逐步分批买入，分仓管理是最后一道防火墙，谨防尾盘大盘跳水！'
    : '当前条件未全部满足，请耐心等待，不要盲目出手。';

  return {
    success: true,
    data: {
      targetDate: targetDateStr,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      refreshed: refresh,
      code,
      resilienceScore,
      checks,
      allPassed,
      passedCount,
      totalCheckCount,
      conclusion,
    },
  };
};

// ========== 兼容旧接口：合并检查+个股 ==========
const diagnoseRealtimeBuyPoints = async (targetDate = null, refresh = false) => {
  const checksResult = await getBuyPointChecks(targetDate, refresh);
  const stocksResult = await getBuyPointStocks(targetDate);
  return {
    success: true,
    data: {
      ...checksResult.data,
      matchedStocks: stocksResult.data.matchedStocks,
      checkedCount: stocksResult.data.checkedCount,
      message: checksResult.data.allPassed
        ? `${checksResult.data.passedCount}/${checksResult.data.totalCheckCount} 项前置条件全部通过，共诊断 ${stocksResult.data.checkedCount} 只股票，筛选出 ${stocksResult.data.matchedStocks.length} 只抗分歧指数 > 8 的个股`
        : `${checksResult.data.passedCount}/${checksResult.data.totalCheckCount} 项前置条件通过，暂不满足买点要求；共诊断 ${stocksResult.data.checkedCount} 只股票，筛选出 ${stocksResult.data.matchedStocks.length} 只抗分歧指数 > 8 的个股（仅供参考）`,
    },
  };
};

// ========== 获取可选股票列表 ==========
// 合并 monitor_alarms.json 中的股票与 monitor_stocks.json 自选股列表
const getBuySellSelectableStocks = () => {
  const monitorStocks = getMonitorStocks();
  const result = monitorStocks.map(s => ({
    code: s.code,
    stockName: s.name,
    blockName: s.blockName,
    isImportant: s.isImportant,
    source: 'watchlist',
  }));

  // 读取 monitor_alarms.json，从中提取股票（若有）
  try {
    const raw = fs.readFileSync(monitorAlarmsPath, 'utf-8') || '[]';
    const alarms = JSON.parse(raw);
    if (Array.isArray(alarms)) {
      const existingCodes = new Set(result.map(s => s.code));
      for (const alarm of alarms) {
        const code = alarm.stockCode || alarm.code;
        if (!code || existingCodes.has(code)) continue;
        result.push({
          code,
          stockName: alarm.stockName || alarm.name || code,
          blockName: alarm.blockName || '',
          isImportant: false,
          source: 'alarms',
        });
        existingCodes.add(code);
      }
    }
  } catch (e) {
    // 读取失败忽略
  }

  return result;
};

// 游击战卖点专用：当日科技情绪指数（优先当日分时最新值，其次当日日线值；均无数据返回 null）
const getTodayTechEmotionForGuerrilla = () => {
  const today = dayjs().format('YYYYMMDD');
  try {
    const { data } = getTechEmotionIntraday();
    const recs = Array.isArray(data?.[today]) ? data[today] : [];
    const valid = recs.filter((r) => r && r.value != null && Number.isFinite(Number(r.value)));
    if (valid.length > 0) {
      const sorted = [...valid].sort((a, b) => String(a.time).localeCompare(String(b.time)));
      const latest = sorted[sorted.length - 1];
      return { value: parseFloat(Number(latest.value).toFixed(2)), time: latest.time || null, source: '分时' };
    }
  } catch (e) { /* 忽略，回退日线 */ }
  try {
    const list = getAllTechIndexData();
    const rec = (list || []).find((d) => d && parseInt(d.date, 10) === parseInt(today, 10));
    if (rec && rec.changeSumResult != null && Number.isFinite(Number(rec.changeSumResult))) {
      return { value: parseFloat(Number(rec.changeSumResult).toFixed(2)), time: null, source: '日线' };
    }
  } catch (e) { /* 忽略 */ }
  return null;
};

// ========== 游击战卖点集合（2026-12-22 用户要求） ==========
// 独立的卖点集合（不使用通用卖点条件），仅包含以下 4 条：
//   ① 跌破成本线就卖：现价 < 成本价（即时卖，无竞价低开自救窗口）
//   ② 竞价低开直接卖：竞价开盘价 < 昨收（开盘涨幅 < 0）→ 9:30 直接卖出
//   ③ 竞价高开 + 盘中翻绿直接卖：竞价开盘价 > 昨收，且盘中任一分钟价 < 昨收（翻绿）→ 直接卖出
//   ④ 大盘退潮直接走人：当日科技情绪指数 < -20 → 直接卖出
const checkGuerrillaSellPointDetailed = async (code, costPrice = null) => {
  const dateNum = parseInt(dayjs().format('YYYYMMDD'), 10);
  const round2v = (v) => (v == null || !Number.isFinite(Number(v)) ? null : parseFloat(Number(v).toFixed(2)));
  const fmtMinute = (m) => (m != null
    ? `${String(Math.floor(Number(m) / 100)).padStart(2, '0')}:${String(Number(m) % 100).padStart(2, '0')}`
    : '--');
  try {
    // 当日分时（现价 / 昨收 / 分钟序列）
    let tline = null;
    try { tline = await getSingleStockTlineDataByDate(code, dateNum); } catch (e) { tline = null; }
    const points = (tline?.line || [])
      .filter((p) => p && p.minute != null && p.last_px != null && Number(p.last_px) > 0)
      .map((p) => ({ minute: Number(p.minute), lastPx: Number(p.last_px) }))
      .sort((a, b) => a.minute - b.minute);
    const precloseRaw = Number(tline?.preclose_px);
    const preclose = Number.isFinite(precloseRaw) && precloseRaw > 0 ? precloseRaw : null;
    const lastPx = points.length > 0 ? points[points.length - 1].lastPx : null;
    const openPx = points.length > 0 ? points[0].lastPx : null;
    const openChg = preclose != null && openPx != null
      ? round2v(((openPx - preclose) / preclose) * 100)
      : null;
    const chgOf = (px) => (preclose != null && px != null
      ? round2v(((px - preclose) / preclose) * 100)
      : null);

    // 成本价：请求传入优先，缺省回退持仓管理中设置的成本价
    let effCost = Number(costPrice);
    if (!Number.isFinite(effCost) || effCost <= 0) {
      const pos = (getStockPositions() || []).find((p) => p && String(p.code) === String(code));
      effCost = pos?.costPrice != null && Number(pos.costPrice) > 0 ? Number(pos.costPrice) : null;
    }
    const hasCost = effCost != null && Number.isFinite(effCost) && effCost > 0;

    const conditions = [];

    // ① 跌破成本线就卖
    const c1 = hasCost && lastPx != null && lastPx < effCost;
    conditions.push({
      name: '跌破成本线就卖',
      satisfied: c1,
      pending: false,
      pendingMinutes: 0,
      detail: !hasCost
        ? '未设置持仓成本价（可在持仓管理弹窗中设置），无法判断'
        : lastPx == null
          ? '当日分时数据不足，无法判断'
          : `成本价 ${effCost.toFixed(2)}，现价 ${lastPx.toFixed(2)}（较成本 ${round2v(((lastPx - effCost) / effCost) * 100)}%），${c1 ? '已跌破成本线，立即卖出' : '未跌破成本线'}`,
      subConditions: [
        { label: '成本价', value: hasCost ? effCost.toFixed(2) : '--' },
        { label: '现价', value: lastPx != null ? lastPx.toFixed(2) : '--' },
        { label: '判断规则', value: '现价 < 成本价 即卖' },
      ],
    });

    // ② 竞价低开直接卖
    const c2 = openChg != null && openChg < 0;
    conditions.push({
      name: '竞价低开直接卖',
      satisfied: c2,
      pending: false,
      pendingMinutes: 0,
      detail: openChg == null
        ? '当日分时/昨收数据不足，无法判断竞价'
        : `竞价开盘 ${openPx.toFixed(2)}（昨收 ${preclose.toFixed(2)}，开盘涨幅 ${openChg}%），${c2 ? '竞价低开 → 9:30 直接卖出' : '竞价未低开，不触发'}`,
      subConditions: [
        { label: '昨收', value: preclose != null ? preclose.toFixed(2) : '--' },
        { label: '竞价开盘', value: openPx != null ? openPx.toFixed(2) : '--' },
        { label: '竞价涨幅', value: openChg != null ? `${openChg}%` : '--' },
        { label: '判断规则', value: '竞价开盘 < 昨收（低开）即卖' },
      ],
    });

    // ③ 竞价高开 + 盘中翻绿直接卖
    const firstGreen = preclose != null ? (points.find((p) => p.lastPx < preclose) || null) : null;
    const minPx = points.length > 0
      ? points.reduce((min, p) => (min == null || p.lastPx < min ? p.lastPx : min), null)
      : null;
    const c3 = openChg != null && openChg > 0 && firstGreen != null;
    conditions.push({
      name: '竞价高开 + 盘中翻绿直接卖',
      satisfied: c3,
      pending: false,
      pendingMinutes: 0,
      detail: openChg == null
        ? '当日分时/昨收数据不足，无法判断'
        : openChg <= 0
          ? `竞价开盘涨幅 ${openChg}%，未高开，不触发`
          : firstGreen != null
            ? `竞价高开 ${openChg}%，盘中 ${fmtMinute(firstGreen.minute)} 翻绿（价 ${firstGreen.lastPx.toFixed(2)} < 昨收 ${preclose.toFixed(2)}），直接卖出`
            : `竞价高开 ${openChg}%，盘中最低价 ${minPx != null ? minPx.toFixed(2) : '--'} 未跌破昨收 ${preclose.toFixed(2)}，未翻绿`,
      subConditions: [
        { label: '竞价涨幅', value: openChg != null ? `${openChg}%` : '--' },
        { label: '昨收', value: preclose != null ? preclose.toFixed(2) : '--' },
        { label: '盘中最低价', value: minPx != null ? minPx.toFixed(2) : '--' },
        { label: '判断规则', value: '竞价高开 且 盘中价 < 昨收（翻绿）即卖' },
      ],
    });

    // ④ 大盘退潮直接走人（科技情绪指数 < -20）
    const techToday = getTodayTechEmotionForGuerrilla();
    const c4 = techToday != null && techToday.value < -20;
    conditions.push({
      name: '大盘退潮直接走人（科技情绪指数 < -20）',
      satisfied: c4,
      pending: false,
      pendingMinutes: 0,
      detail: techToday == null
        ? '当日科技情绪指数暂无数据，无法判断'
        : `科技情绪指数 ${techToday.value}（${techToday.source}${techToday.time ? ` ${techToday.time}` : ''}），${c4 ? ' < -20，大盘退潮，直接走人' : '未低于 -20，不触发'}`,
      subConditions: [
        { label: '科技情绪指数', value: techToday != null ? String(techToday.value) : '--' },
        { label: '阈值', value: '< -20' },
        { label: '数据来源', value: techToday != null ? techToday.source : '--' },
        { label: '判断规则', value: '当日科技情绪指数 < -20 即卖' },
      ],
    });

    const hit = conditions.filter((c) => c.satisfied);
    const isSell = hit.length > 0;
    return {
      success: true,
      isSell,
      reasons: isSell ? hit.map((c) => c.detail) : ['当前未达到游击战卖点条件，可以继续持有'],
      stockName: code,
      tradeDate: dateNum,
      conditions,
      conclusion: isSell
        ? `共触发 ${hit.length} 个游击战卖出条件（${hit.map((c) => c.name).join('、')}），建议卖出`
        : '游击战卖点条件均未触发，当前可继续持有',
      sellStrategy: 'guerrilla',
      detail: {
        closePrice: lastPx != null ? round2v(lastPx) : null,
        change: chgOf(lastPx),
        preclose: preclose != null ? round2v(preclose) : null,
        costPrice: hasCost ? round2v(effCost) : null,
        techEmotion: techToday != null ? techToday.value : null,
      },
    };
  } catch (error) {
    console.error('游击战卖点诊断失败:', error);
    return {
      success: false,
      isSell: false,
      reasons: ['诊断失败'],
      stockName: code,
      tradeDate: dateNum,
      conditions: [],
      conclusion: '诊断失败',
      sellStrategy: 'guerrilla',
    };
  }
};

const checkSingleStockSellPoint = async (code, costPrice = null, opts = {}) => {
  try {
    const klineData = await getSingleStockData(code, 30);
    if (!klineData || klineData.length === 0) {
      return { success: true, isSell: false, reasons: ['无K线数据'], stockName: code, conditions: [], conclusion: '无K线数据，无法诊断' };
    }

    const sortedKline = [...klineData].sort((a, b) => a.trade_date - b.trade_date);
    const latestKline = sortedKline[sortedKline.length - 1];
    const tradeDate = latestKline.trade_date;

    // 成本价优先取请求传入值，缺省时从持仓列表读取（用户自定义成本线）
    let effectiveCostPrice = costPrice;
    if (!Number.isFinite(Number(effectiveCostPrice)) || Number(effectiveCostPrice) <= 0) {
      const positions = getStockPositions();
      const pos = (positions || []).find((p) => p.code === code);
      effectiveCostPrice = pos?.costPrice != null ? Number(pos.costPrice) : null;
    }

    // opts 透传（2026-11-28 用户要求）：如冰点反弹策略传 { costLinePct: 0, disableCostLineSelfRescue: true }
    const sellResult = await checkSellPointDetailed(code, tradeDate, sortedKline, effectiveCostPrice, opts);

    return {
      success: true,
      isSell: sellResult.isSell,
      reasons: sellResult.isSell ? sellResult.conditions.filter(c => c.satisfied).map(c => c.detail) : ['当前未达到卖点，可以继续持有'],
      stockName: code,
      tradeDate,
      conditions: sellResult.conditions,
      conclusion: sellResult.conclusion,
      detail: {
        closePrice: sellResult.closePrice,
        ma5: sellResult.ma5,
        ma10: sellResult.ma10,
        ma10Slope: sellResult.ma10Slope,
        change: sellResult.change,
        techEmotion: sellResult.techEmotion,
        resilienceScore: sellResult.resilienceScore,
      },
    };
  } catch (error) {
    console.error('单个股票卖点诊断失败:', error);
    return { success: false, isSell: false, reasons: ['诊断失败'], stockName: code, conditions: [], conclusion: '诊断失败' };
  }
};

// 板块集体高潮5% 卖点诊断（2026-12-25 用户新增）：
//   ① 通用卖点（与冰点反弹同口径）：通用 7 条件 + 盘中大跌强卖（无条件生效）+ 成本线止损
//      costLinePct=2（跌破成本线 -2% 即卖；2026-12-25 用户要求由 0 改为 -2%）+ 禁用竞价低开自救（9:30 开盘低于成本线直接卖）；
//      2026-12-25 用户要求：禁用「连续三日抗分歧弱势」「科技板块情绪退潮」卖出条件（disabledConditions），
//      盘中大跌强卖阈值由 -7% 收紧为 -5%（crashSellPct，盘中跌幅超过 -5% 即卖）；
//   ③【2026-12-25 新增】连续两日跌幅相加超过 -5%（两日均下跌）→ 当日收盘（15:00）卖出，14:50 后生效；
//   ②【本策略新增】买入当日被套住（买入日收盘价 < 买入价）且次日竞价低开（次日开盘价 < 买入日收盘价）
//      → 次日 09:30 – 09:50 一律持有（该时段不参与其它卖点，其余条件标注「已豁免」），到 09:50 卖出。
//   buyDate 为买入日期（YYYY-MM-DD）；买入当日不适用 9:50 规则（买入当日卖点诊断本就不生效）。
const checkBlockClimaxSellPointDetailed = async (code, costPrice = null, buyDate = null) => {
  const round2v = (v) => (v == null || !Number.isFinite(Number(v)) ? null : parseFloat(Number(v).toFixed(2)));
  try {
    // 基础卖点：通用 7 条件 + 盘中大跌强卖 -5%（2026-12-25 用户要求由 -7% 收紧）+ costLinePct=2（跌破成本线 -2% 即卖，2026-12-25 由 0 改为 -2%）
    // + 禁用竞价低开自救 + 禁用「连续三日抗分歧弱势」「科技板块情绪退潮」（2026-12-25 用户要求）
    const base = await checkSingleStockSellPoint(code, costPrice, {
      costLinePct: 2,
      disableCostLineSelfRescue: true,
      disabledConditions: ['连续三日抗分歧弱势', '科技板块情绪退潮'],
      crashSellPct: -5,
      alwaysCrashSell: true,
    });

    // 9:50 被套低开卖出判定（需要买入日期、买入日收盘价、当日竞价开盘价）
    const todayStr = dayjs().format('YYYY-MM-DD');
    const todayNum = dayjs().format('YYYYMMDD');
    const buyDateNum = buyDate ? parseInt(String(buyDate).replace(/-/g, ''), 10) : null;
    const hasValidBuyDate = buyDateNum != null && Number.isFinite(buyDateNum) && buyDateNum < Number(todayNum);
    const nowMinute = dayjs().hour() * 100 + dayjs().minute();

    let buyDayClose = null;
    if (hasValidBuyDate) {
      try {
        const klineData = await getSingleStockData(code, 60);
        const row = (klineData || []).find((k) => Number(k.trade_date) === buyDateNum);
        const closePx = row ? parseFloat(row.close_px) : null;
        if (closePx > 0) buyDayClose = round2v(closePx);
      } catch (e) { /* K线缺失按无法判定处理 */ }
    }
    let todayOpen = null;
    try {
      const dateNum = parseInt(todayNum, 10);
      const tline = await getSingleStockTlineDataByDate(code, dateNum);
      const points = (tline?.line || [])
        .filter((p) => p && p.minute != null && p.last_px != null && Number(p.last_px) > 0)
        .map((p) => ({ minute: Number(p.minute), lastPx: Number(p.last_px) }))
        .sort((a, b) => a.minute - b.minute);
      if (points.length > 0) todayOpen = round2v(points[0].lastPx);
    } catch (e) { /* 分时缺失按无法判定处理 */ }

    const trapped = buyDayClose != null && Number(costPrice) > 0 && buyDayClose < Number(costPrice);
    const gapDown = trapped && todayOpen != null && buyDayClose != null && todayOpen < buyDayClose;
    const sell950Active = hasValidBuyDate && gapDown;
    // 09:50（含）之后触发卖出；09:30 – 09:50 之间为持有观察期
    const sell950Triggered = sell950Active && nowMinute >= 950;

    const cond950 = {
      name: '买入当日被套 + 次日竞价低开 → 09:50 卖出',
      satisfied: sell950Triggered,
      pending: sell950Active && !sell950Triggered,
      pendingMinutes: 0,
      detail: !hasValidBuyDate
        ? '买入当日 / 买入日期缺失，9:50 规则不适用（买入当日卖点诊断不生效）'
        : buyDayClose == null
          ? '买入日收盘价数据缺失，无法判定被套'
          : todayOpen == null
            ? '当日竞价开盘价数据缺失，无法判定低开'
            : !trapped
              ? `买入日 ${buyDate} 收盘价 ${buyDayClose.toFixed(2)} ≥ 买入价 ${Number(costPrice).toFixed(2)}（未被套），9:50 规则不触发`
              : !gapDown
                ? `买入日收盘价 ${buyDayClose.toFixed(2)}，当日竞价开盘 ${todayOpen.toFixed(2)}（未低开），9:50 规则不触发`
                : sell950Triggered
                  ? `买入日收盘价 ${buyDayClose.toFixed(2)} < 买入价 ${Number(costPrice).toFixed(2)}（被套）且当日竞价低开（开盘 ${todayOpen.toFixed(2)} < 买入日收盘价），已到 09:50，卖出`
                  : `买入日被套且当日竞价低开（开盘 ${todayOpen.toFixed(2)} < 买入日收盘价 ${buyDayClose.toFixed(2)}），09:30 – 09:50 持有（不参与其它卖点），到 09:50 卖出`,
      subConditions: [
        { label: '买入日收盘价', value: buyDayClose != null ? buyDayClose.toFixed(2) : '--' },
        { label: '买入价', value: Number(costPrice) > 0 ? Number(costPrice).toFixed(2) : '--' },
        { label: '当日竞价开盘', value: todayOpen != null ? todayOpen.toFixed(2) : '--' },
        { label: '判断规则', value: '买入日被套 且 次日竞价低开 → 09:50 卖出（09:30-09:50 持有）' },
      ],
    };

    let conditions = Array.isArray(base.conditions) ? [...base.conditions] : [];
    if (sell950Active) {
      // 09:30 – 09:50 持有期：其余卖点条件全部豁免（该时段不参与其它卖点）；09:50 起恢复正常判定
      if (!sell950Triggered) {
        conditions = conditions.map((c) => ({
          ...c,
          satisfied: false,
          exempted: true,
          detail: `${c.detail}（被套 + 竞价低开 → 09:30 – 09:50 持有观察，本时段不参与其它卖点）`,
        }));
      }
      conditions.push(cond950);
    } else {
      // 未命中被套低开情形：9:50 规则作为「未触发」条件展示（口径可见）
      conditions.push({
        ...cond950,
        satisfied: false,
        pending: false,
        exempted: !hasValidBuyDate,
      });
    }

    // 【2026-12-25 新增】连续两日跌幅相加超过 -5% → 当日收盘卖出：
    // 昨日跌幅（K线收盘口径）+ 当日跌幅（较昨收）均为下跌且相加 < -5%；14:50 后生效（按收盘价卖出思路，收盘前推送）
    let pctPrevDay2d = null;
    try {
      const kline2d = await getSingleStockData(code, 30);
      const sorted2d = [...(kline2d || [])].sort((a, b) => Number(a.trade_date) - Number(b.trade_date));
      const idxToday2d = sorted2d.findIndex((k) => Number(k.trade_date) === todayNum);
      if (idxToday2d >= 2) {
        const closePrev2d = parseFloat(sorted2d[idxToday2d - 1].close_px); // 昨收
        const closePrevPrev2d = parseFloat(sorted2d[idxToday2d - 2].close_px); // 前日收盘
        if (closePrevPrev2d > 0) pctPrevDay2d = (closePrev2d - closePrevPrev2d) / closePrevPrev2d * 100;
      }
    } catch (e) { /* K线缺失按无法判定处理 */ }
    const pctToday2d = base?.detail?.change != null && Number.isFinite(Number(base.detail.change)) ? Number(base.detail.change) : null;
    const twoDaySum2d = pctToday2d != null && pctPrevDay2d != null ? pctToday2d + pctPrevDay2d : null;
    const twoDayRaw2d = twoDaySum2d != null && pctToday2d < 0 && pctPrevDay2d < 0 && twoDaySum2d < -5;
    const twoDayTriggered2d = twoDayRaw2d && nowMinute >= 1450;
    const cond2Day = {
      name: '连续两日跌幅相加超过 -5% → 收盘卖出',
      satisfied: twoDayTriggered2d,
      pending: twoDayRaw2d && nowMinute < 1450,
      pendingMinutes: 0,
      detail: pctToday2d == null || pctPrevDay2d == null
        ? '当日 / 昨日跌幅数据缺失，无法判断连续两日跌幅'
        : !twoDayRaw2d
          ? `昨日 ${pctPrevDay2d.toFixed(2)}% + 当日 ${pctToday2d.toFixed(2)}% = ${twoDaySum2d.toFixed(2)}%（须连续两日均下跌且相加 < -5%），未触发`
          : twoDayTriggered2d
            ? `连续两日下跌：昨日 ${pctPrevDay2d.toFixed(2)}% + 当日 ${pctToday2d.toFixed(2)}% = ${twoDaySum2d.toFixed(2)}% < -5%，按策略于当日收盘卖出`
            : `连续两日下跌：昨日 ${pctPrevDay2d.toFixed(2)}% + 当日 ${pctToday2d.toFixed(2)}% = ${twoDaySum2d.toFixed(2)}% < -5%，但当前时间未到 14:50，收盘（15:00）卖出暂不生效`,
      subConditions: [
        { label: '昨日跌幅', value: pctPrevDay2d != null ? `${pctPrevDay2d.toFixed(2)}%` : '--' },
        { label: '当日跌幅', value: pctToday2d != null ? `${pctToday2d.toFixed(2)}%` : '--' },
        { label: '两日相加', value: twoDaySum2d != null ? `${twoDaySum2d.toFixed(2)}%` : '--' },
        { label: '生效时间', value: '14:50 后（按当日收盘卖出）' },
        { label: '判断规则', value: '连续两日均为下跌且跌幅相加 < -5% → 当日收盘卖出' },
      ],
    };
    if (sell950Active && !sell950Triggered) {
      // 09:30 – 09:50 被套低开持有期：本条件同样豁免
      cond2Day.satisfied = false;
      cond2Day.exempted = true;
      cond2Day.detail = `${cond2Day.detail}（被套 + 竞价低开 → 09:30 – 09:50 持有观察，本时段不参与其它卖点）`;
    }
    conditions.push(cond2Day);

    const hit = conditions.filter((c) => c.satisfied);
    const isSell = hit.length > 0;
    return {
      ...base,
      isSell,
      reasons: isSell ? hit.map((c) => c.detail) : ['当前未达到板块集体高潮卖点，可以继续持有'],
      conditions,
      conclusion: isSell
        ? `共触发 ${hit.length} 个卖出条件（${hit.map((c) => c.name).join('、')}），建议卖出`
        : sell950Active
          ? '买入当日被套且次日竞价低开：09:30 – 09:50 持有观察，到 09:50 卖出'
          : '板块集体高潮卖点条件均未触发，当前可继续持有',
      sellStrategy: 'block_climax',
    };
  } catch (error) {
    console.error('板块集体高潮卖点诊断失败:', error);
    return {
      success: false,
      isSell: false,
      reasons: ['诊断失败'],
      stockName: code,
      conditions: [],
      conclusion: '诊断失败',
      sellStrategy: 'block_climax',
    };
  }
};

module.exports = {
  isEmotionFreezing,
  checkBuyPoint,
  checkSellPoint,
  checkSellPointDetailed,
  backtestSingleStock,
  backtestBuySell,
  diagnoseRealtimeBuyPoints,
  getBuyPointChecks,
  getBuyPointStocks,
  getTopGainersByMarket,
  getSingleStockBuyPointDiagnosis,
  getBuySellSelectableStocks,
  checkSingleStockSellPoint,
  checkGuerrillaSellPointDetailed,
  checkBlockClimaxSellPointDetailed,
  checkEmoQuickOutDay,
};
