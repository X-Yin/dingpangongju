const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { getAvailableDates, runBacktest, getStrategyDefinitions } = require('./strategyBacktest');
const { getFundSnapshot, getAmountSnapshot } = require('./fundSnapshot');
const { getIndexTlineByDate } = require('./fupan');
const { getMonitorStocks, isBacktestEligibleCode } = require('./monitorStock');
const { getSingleStockTlineDataByDate, getSingleStockData } = require('./stock');
const { calculateResilience, getLimitTypeByCode } = require('./stockDiagnose');
// 科技情绪 V2：个股板块限制归一化得分 × 市值加权（分时当时价格）+ 指数冲高回落惩罚 × 0.2
// （与 emotion.js 实时路径、回溯脚本 script/backfill-tech-emotion-v2.js 完全同口径）
const { computeTechEmotionV2Base, computeTechEmotionV2, computePullbackPenaltyFromPullback } = require('./emotion');
const blockCodeList = require('../constant/block_code').default || [];
const { batchParallel, isAfterMarketClose } = require('../utils');
// 板块高潮 / 预高潮判定（与盯盘页重点板块同口径，见 block.js）。
// 延迟 require：block.js → sentimentHotMoney.js → trainingCamp.js 存在循环依赖，顶层引入会导致 beijingToday 未初始化
let blockClimaxEvaluators = null;
const getBlockClimaxEvaluators = () => {
  if (!blockClimaxEvaluators) {
    const { evaluateBlockClimax, evaluateBlockPreClimax } = require('./block');
    blockClimaxEvaluators = { evaluateBlockClimax, evaluateBlockPreClimax };
  }
  return blockClimaxEvaluators;
};

const getBlockCodeStocks = () => {
  const map = new Map();
  blockCodeList.forEach(item => {
    if (item.code && !map.has(item.code) && isBacktestEligibleCode(item.code)) {
      map.set(item.code, { code: item.code, name: item.name || item.code, blockName: item.blockName || '其他' });
    }
  });
  return Array.from(map.values());
};

const groupsFile = path.resolve(__dirname, '../data/training_camp_groups.json');
// 训练营模式筛选独立存储（2026-12-06 用户要求）：与线上 strategy_mode.json 完全隔离，
// 训练营切换模式只影响回放页的买卖点卡片提醒，不改变线上诊断/飞书的模式。
const campModeFile = path.resolve(__dirname, '../data/training_camp_strategy_mode.json');
// 日常回测策略配置：用户在「策略分类 → 日常回测」弹窗中勾选的策略 id 列表（点该 Tag 时只回测这些策略）
const dailyStrategiesFile = path.resolve(__dirname, '../data/daily_backtest_strategies.json');

// 回放数据构建缓存：过去交易日的 loadTrainingCampData 构建结果落盘（data/backtest_camp_cache/{date}.json）。
// 历史日期的回放数据/分时/日K线均不可变，构建结果只依赖自选股与板块清单（签名校验），
// 因此回测多进程与重复加载直接读文件，跳过 runBacktest 重建与全部 HTTP 拉取；当日数据不缓存（盘中实时变化）。
const CAMP_BUILT_DIR = path.resolve(__dirname, '../data/backtest_camp_cache');
// 构建逻辑版本：修改 loadTrainingCampData 的构建逻辑（如为 campData 新增预计算字段）时必须 +1，
// 使全部旧缓存自动失效重建；仅新增策略或调整买卖点条件无需动它（条件在回测阶段实时应用，不依赖此缓存失效）
const CAMP_BUILDER_VERSION = 9;
const beijingToday = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
// 构建签名：构建器版本 + 自选股清单 + 板块清单；仅无资金快照兜底构建追加 'no-fund' 标记
// （allowMissingFund=false 时不追加任何元素，常规签名与历史缓存保持一致，避免全量缓存失效）
const campBuiltSignature = (monitorStocks, allowMissingFund) => crypto.createHash('md5')
  .update(JSON.stringify([
    CAMP_BUILDER_VERSION,
    (monitorStocks || []).map(s => [s.code, s.isTech !== false]),
    blockCodeList.map(b => b.code),
    ...(allowMissingFund === true ? ['no-fund'] : []),
  ]))
  .digest('hex');

const getTrainingCampDates = () => getAvailableDates();

const hhmmssToMinute = (timeKey) => {
  const str = String(timeKey).padStart(6, '0');
  return parseInt(str.substring(0, 4));
};

const padTimeKey = (t) => String(t).padStart(6, '0');

// 日K线缓存（按股票代码），回放日期的历史均线不随最新行情变化，TTL 可较长
const klineCache = new Map();
const KLINE_CACHE_TTL_MS = 30 * 60 * 1000;
// 日K拉取根数（2026-11-28 由 60 调大）：默认回测范围已改为从 20260728 起到最新交易日（约 85 个
// 交易日），外加选股窗口/均线/顺周期过滤等前置回看，60 根已覆盖不到区间开头的买入日 → 「买入当日
// 收益」因找不到买入日日K而显示 --。调大到 160 根一次性覆盖整个回测区间 + 回看窗口
const KLINE_FETCH_LIMIT = 160;
// 日K线文件缓存（跨进程共享）：历史日期的均线计算只需截至回放日的K线，
// 当天拉取的日K对全部历史回放日期均有效，落盘后多进程/多次运行直接读文件，免 HTTP
const klineFileCacheDir = path.resolve(__dirname, '../data/kline_cache');
const getKlineFileCachePath = (code) => path.join(klineFileCacheDir, `${code}.json`);

const readKlineFileCache = (code, targetDateInt) => {
  try {
    const file = getKlineFileCachePath(code);
    if (!fs.existsSync(file)) return null;
    const cached = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!cached || !Array.isArray(cached.kline) || cached.kline.length === 0) return null;
    // 拉取根数版本校验（2026-11-28 新增）：旧缓存只拉了 60 根、覆盖不到新默认回测范围（20260728 起）
    // 的区间开头，直接判未命中触发重拉（重拉一次落盘后即恢复命中）；仅「无目标日期」的实时用法要求
    // 当天拉取的新鲜缓存；
    // 回测（带历史 targetDateInt）场景下历史K线不可变，只需下方 maxDate 覆盖校验即可复用，
    // 否则每个自然日首次回测都要为数百只候选股重新走 HTTP（实测拖慢 60s+）
    if (Number(cached.limit || 60) < KLINE_FETCH_LIMIT) return null;
    if (targetDateInt == null && cached.fetchedAt !== beijingToday()) return null;
    if (targetDateInt != null) {
      const maxDate = Math.max(...cached.kline.map(k => Number(k.trade_date)).filter(Number.isFinite));
      if (!(maxDate >= targetDateInt)) return null;
      // 2026-11-05 修复：盘前（如 09:24 预热）落盘的快照已带「今日占位 bar」（close=集合竞价快照价、
      //   open 为空、成交量为 0）。目标日期为当天（收盘后回测补 buyDayClose 等场景）时，
      //   该占位 bar 会被误当作收盘价（例：东方海洋 20261105 占位 3.23 vs 实际涨停收盘 3.61），
      //   故目标日期为今天时必须确认该 bar 为已成交的完整 bar，否则视为未命中、强制重拉
      const todayInt = parseInt(beijingToday(), 10);
      if (Number.isFinite(todayInt) && targetDateInt >= todayInt) {
        const todayBar = cached.kline.find(k => Number(k.trade_date) === targetDateInt);
        const complete = todayBar
          && Number(todayBar.close_px) > 0
          && (Number(todayBar.business_amount) > 0 || Number(todayBar.open_px) > 0);
        if (!complete) return null;
      }
    }
    return cached.kline;
  } catch {
    return null;
  }
};

const writeKlineFileCache = (code, kline) => {
  try {
    if (!fs.existsSync(klineFileCacheDir)) fs.mkdirSync(klineFileCacheDir, { recursive: true });
    const tmpFile = `${getKlineFileCachePath(code)}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify({ fetchedAt: beijingToday(), limit: KLINE_FETCH_LIMIT, kline }));
    fs.renameSync(tmpFile, getKlineFileCachePath(code));
  } catch (e) { /* 写缓存失败不影响主流程 */ }
};

const getKlineCached = async (code, targetDateStr = null) => {
  const hit = klineCache.get(code);
  if (hit && hit.expiresAt > Date.now()) return hit.data;
  // 历史回放日期优先读文件缓存（跨进程共享，当日盘中数据不走文件缓存）。
  // 目标日期为「今天」且已收盘（15:05 后）同样走文件缓存：当日K线收盘后已定型，
  // 否则回测区间含当天时每只候选股都要现拉 HTTP（实测拖慢 10s+）
  const isTodayAfterClose = targetDateStr != null && String(targetDateStr) === beijingToday() && isAfterMarketClose();
  const targetDateInt = targetDateStr != null && (String(targetDateStr) < beijingToday() || isTodayAfterClose) ? parseInt(targetDateStr) : null;
  if (targetDateInt != null) {
    const fileKline = readKlineFileCache(code, targetDateInt);
    if (fileKline) {
      klineCache.set(code, { expiresAt: Date.now() + KLINE_CACHE_TTL_MS, data: fileKline });
      return fileKline;
    }
  }
  const data = await getSingleStockData(code, KLINE_FETCH_LIMIT);
  klineCache.set(code, { expiresAt: Date.now() + KLINE_CACHE_TTL_MS, data });
  if (data && data.length > 0) writeKlineFileCache(code, data);
  return data;
};

// 预热日K线文件缓存：并发拉取全部自选股日K并落盘，供随后 fork 的预构建/回测子进程直接命中
const prewarmKlineCache = async () => {
  const stocks = getMonitorStocks() || [];
  const codes = [...new Set(stocks.map(s => s.code))];
  let fetched = 0;
  await batchParallel(codes, async (code) => {
    try {
      // 无目标日期：只要求当天缓存有效即命中，否则拉取落盘
      const fileKline = readKlineFileCache(code, null);
      if (fileKline) return;
      const data = await getSingleStockData(code, KLINE_FETCH_LIMIT);
      if (data && data.length > 0) {
        writeKlineFileCache(code, data);
        fetched++;
      }
    } catch (e) { /* 单只失败忽略 */ }
  }, 10);
  return { total: codes.length, fetched };
};

// 根据日K线计算截至回放日期的 MA5/MA10、MA5/MA10 斜率（近5日MA变化）、前一交易日最低价与最近若干交易日最低价映射
// （与 buySellDiagnose.checkSellPointDetailed 一致；dailyLowMap 供卖点诊断「跌破最迟买入日低点」使用）
const calcDailyMaInfo = (kline, dateStr) => {
  const target = parseInt(dateStr);
  const bars = (kline || [])
    .filter(k => k && Number.isFinite(Number(k.trade_date)) && Number.isFinite(Number(k.close_px)))
    .map(k => ({ d: Number(k.trade_date), c: Number(k.close_px), low: k.low_px != null ? Number(k.low_px) : null }))
    .filter(b => b.d <= target)
    .sort((a, b) => a.d - b.d);
  const ma = (closes, period) => {
    if (closes.length < period) return null;
    return closes.slice(-period).reduce((s, v) => s + v, 0) / period;
  };
  const closes = bars.map(b => b.c);
  const ma5 = ma(closes, 5);
  const ma10 = ma(closes, 10);
  // MA5 斜率：当前 MA5 - 5 天前的 MA5（近5日 MA5 变化）
  const ma5Slope = ma5 !== null && closes.length >= 10
    ? ma5 - ma(closes.slice(0, -5), 5)
    : null;
  // MA10 斜率：当前 MA10 - 5 天前的 MA10（近5日 MA10 变化）
  const ma10Slope = ma10 !== null && closes.length >= 15
    ? ma10 - ma(closes.slice(0, -5), 10)
    : null;
  // 前一交易日最低价（回放日期前最近一个交易日的 low_px）
  const prevBar = bars.length >= 2 ? bars[bars.length - 2] : null;
  const prevLow = prevBar && Number.isFinite(prevBar.low) && prevBar.low > 0 ? prevBar.low : null;
  // 最近若干交易日（含回放日）的日K线最低价映射 { trade_date: low }，覆盖最迟买入日的常见跨度（对齐实盘 30 日K线）
  const dailyLowMap = {};
  const lowBars = bars.slice(-30);
  for (const b of lowBars) {
    if (Number.isFinite(b.low) && b.low > 0) dailyLowMap[b.d] = parseFloat(b.low.toFixed(2));
  }
  return {
    ma5: ma5 !== null ? parseFloat(ma5.toFixed(2)) : null,
    ma5Slope: ma5Slope !== null && Number.isFinite(ma5Slope) ? parseFloat(ma5Slope.toFixed(2)) : null,
    ma10: ma10 !== null ? parseFloat(ma10.toFixed(2)) : null,
    ma10Slope: ma10Slope !== null && Number.isFinite(ma10Slope) ? parseFloat(ma10Slope.toFixed(2)) : null,
    prevLow: prevLow !== null ? parseFloat(prevLow.toFixed(2)) : null,
    dailyLowMap,
  };
};

const ensureGroupsFile = () => {
  if (!fs.existsSync(groupsFile)) {
    fs.writeFileSync(groupsFile, JSON.stringify([], null, 2));
  }
};

const getTrainingCampGroups = () => {
  ensureGroupsFile();
  try {
    const raw = fs.readFileSync(groupsFile, 'utf-8') || '[]';
    return JSON.parse(raw);
  } catch (e) {
    return [];
  }
};

const saveTrainingCampGroup = (group) => {
  ensureGroupsFile();
  const groups = getTrainingCampGroups();
  if (group.id) {
    const idx = groups.findIndex(g => g.id === group.id);
    if (idx >= 0) {
      groups[idx] = { ...groups[idx], ...group };
    } else {
      groups.push(group);
    }
  } else {
    const newGroup = { ...group, id: `g${Date.now()}` };
    groups.push(newGroup);
    group.id = newGroup.id;
  }
  fs.writeFileSync(groupsFile, JSON.stringify(groups, null, 2));
  return group;
};

const deleteTrainingCampGroup = (id) => {
  ensureGroupsFile();
  const groups = getTrainingCampGroups().filter(g => g.id !== id);
  fs.writeFileSync(groupsFile, JSON.stringify(groups, null, 2));
};

// ===== 训练营模式筛选（独立存储，与线上 strategy_mode.json 互不影响）=====
// 口径与线上完全一致：单模式 mode + 多选列表 modes（非空时按列表并行诊断），
// 合法值 tech_attack / hot_money_extreme_win / wash_fusion_extreme_odds / ice_rebound
const CAMP_MODES = ['tech_attack', 'hot_money_extreme_win', 'wash_fusion_extreme_odds', 'ice_rebound'];
const normalizeCampMode = (value) => (CAMP_MODES.includes(value) ? value : 'tech_attack');
const normalizeCampModeList = (list) => {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  list.forEach((m) => {
    const next = normalizeCampMode(m);
    if (CAMP_MODES.includes(m) && !seen.has(next)) {
      seen.add(next);
      out.push(next);
    }
  });
  return out;
};

const readCampModeState = () => {
  try {
    if (fs.existsSync(campModeFile)) {
      const raw = JSON.parse(fs.readFileSync(campModeFile, 'utf-8') || '{}');
      return raw && typeof raw === 'object' ? raw : {};
    }
  } catch (e) {
    console.error('读取训练营策略模式状态失败:', e.message);
  }
  return {};
};

const writeCampModeState = (mode, modes) => {
  try {
    const tmpFile = `${campModeFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify({ mode, modes, updatedAt: new Date().toISOString() }, null, 2));
    fs.renameSync(tmpFile, campModeFile);
  } catch (e) {
    console.error('写入训练营策略模式状态失败:', e.message);
  }
};

const initialCampMode = readCampModeState();
let campMode = normalizeCampMode(initialCampMode.mode);
let campModes = normalizeCampModeList(initialCampMode.modes);

const getTrainingCampMode = () => campMode;
// 多选列表原始值（为空表示单模式）；供前端回显下拉与多选弹窗
const getTrainingCampMultiModes = () => [...campModes];
// 生效模式集合：多选列表非空时按列表，否则按单模式
const getTrainingCampModes = () => (campModes.length > 0 ? [...campModes] : [campMode]);
const isTrainingCampMultiMode = () => campModes.length > 0;

const setTrainingCampMode = (mode) => {
  campMode = normalizeCampMode(mode);
  writeCampModeState(campMode, campModes);
  return campMode;
};

const setTrainingCampModes = (list) => {
  campModes = normalizeCampModeList(list);
  if (campModes.length > 0) campMode = campModes[0];
  writeCampModeState(campMode, campModes);
  return [...campModes];
};

// 读取日常回测策略 id 列表（文件不存在/损坏时返回空数组）
const getDailyBacktestStrategies = () => {
  try {
    if (!fs.existsSync(dailyStrategiesFile)) return [];
    const raw = JSON.parse(fs.readFileSync(dailyStrategiesFile, 'utf-8'));
    return Array.isArray(raw?.ids) ? raw.ids.filter(id => typeof id === 'string' && id) : [];
  } catch (e) {
    return [];
  }
};

// 回测随笔：每个策略一篇富文本（Markdown）笔记，落盘 data/backtest_notes.json（key=策略 id）
const backtestNotesFile = path.resolve(__dirname, '../data/backtest_notes.json');

const readBacktestNotes = () => {
  try {
    if (!fs.existsSync(backtestNotesFile)) return {};
    const raw = JSON.parse(fs.readFileSync(backtestNotesFile, 'utf-8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) {
    return {};
  }
};

// 读取某策略的回测随笔（无记录时返回 null）
const getBacktestNote = (strategyId) => {
  const id = String(strategyId || '').trim();
  if (!id) return null;
  const hit = readBacktestNotes()[id];
  return hit ? { strategyId: id, content: hit.content || '', updatedAt: hit.updatedAt || null } : null;
};

// 保存某策略的回测随笔（content 为 Markdown 文本；原子写避免并发损坏）
const saveBacktestNote = (strategyId, content) => {
  const id = String(strategyId || '').trim();
  if (!id) throw new Error('策略 id 不能为空');
  const notes = readBacktestNotes();
  notes[id] = { content: String(content ?? ''), updatedAt: new Date().toISOString() };
  const tmpFile = `${backtestNotesFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(notes, null, 2));
  fs.renameSync(tmpFile, backtestNotesFile);
  return { strategyId: id, content: notes[id].content, updatedAt: notes[id].updatedAt };
};

// 保存日常回测策略 id 列表（去重；空数组表示清空配置）
const saveDailyBacktestStrategies = (ids) => {
  const list = Array.isArray(ids)
    ? Array.from(new Set(ids.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim())))
    : [];
  const tmpFile = `${dailyStrategiesFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify({ ids: list, updatedAt: new Date().toISOString() }, null, 2));
  fs.renameSync(tmpFile, dailyStrategiesFile);
  return list;
};

const buildIndexLineMap = (indexTline) => {
  if (!indexTline || !indexTline.line) return { preclose: null, sortedLine: [] };
  const preclose = parseFloat(indexTline.preclose_px);
  const sortedLine = indexTline.line
    .filter(p => p.minute && p.last_px != null)
    .map(p => ({ minute: parseInt(p.minute), lastPx: parseFloat(p.last_px) }))
    .sort((a, b) => a.minute - b.minute);
  return { preclose, sortedLine };
};

const findIndexPoint = (sortedLine, preclose, minute) => {
  let point = null;
  for (const p of sortedLine) {
    if (p.minute <= minute) point = p;
    else break;
  }
  if (!point) return null;
  const changePct = preclose > 0 ? parseFloat((((point.lastPx - preclose) / preclose) * 100).toFixed(2)) : 0;
  return { price: point.lastPx, changePct };
};

// 当日分钟级科技情绪序列（2026-10-30 用户改）：冰点门禁按「当日任意分时点 ≤ 阈值」判定，与线上
// tech_index_intraday 的分时序列口径一致。5 分钟桶会漏掉桶间的瞬时低点（如 09:53/09:55 的 -40），
// 因此这里按 1 分钟粒度、与桶同口径（V2 市值加权 + 指数冲高回落惩罚）重算全天情绪，供桶前缀最小值使用。
// 分钟取全部科技股分时时间点并集；个股取时间 ≤ 当前分钟的最后一条分时，指数取截至该分钟的最高涨幅。
const buildMinuteTechEmotionSeries = (techStockTlines, cybMap, kcbMap) => {
  const minuteSet = new Set();
  (techStockTlines || []).forEach(st => {
    (st.sortedLine || []).forEach(p => {
      if (p.minute >= 930 && p.minute <= 1500) minuteSet.add(p.minute);
    });
  });
  const minutes = Array.from(minuteSet).sort((a, b) => a - b);
  if (minutes.length === 0) return [];

  const pointers = new Array(techStockTlines.length).fill(0);
  const cybLine = (cybMap && cybMap.sortedLine) || [];
  const kcbLine = (kcbMap && kcbMap.sortedLine) || [];
  const cybPre = cybMap ? cybMap.preclose : null;
  const kcbPre = kcbMap ? kcbMap.preclose : null;
  let cybPtr = 0;
  let kcbPtr = 0;
  let cybMax = null;
  let kcbMax = null;
  const series = [];

  for (const minute of minutes) {
    const items = [];
    for (let i = 0; i < techStockTlines.length; i += 1) {
      const line = techStockTlines[i].sortedLine || [];
      let ptr = pointers[i];
      while (ptr < line.length && line[ptr].minute <= minute) ptr += 1;
      pointers[i] = ptr;
      if (ptr > 0) {
        const p = line[ptr - 1];
        items.push({ code: techStockTlines[i].code, change: p.changePct, price: p.lastPx });
      }
    }

    while (cybPtr < cybLine.length && cybLine[cybPtr].minute <= minute) cybPtr += 1;
    const cybPoint = cybPtr > 0 ? cybLine[cybPtr - 1] : null;
    const cybChange = cybPoint && cybPre > 0 ? parseFloat((((cybPoint.lastPx - cybPre) / cybPre) * 100).toFixed(2)) : null;
    if (cybChange != null && (cybMax === null || cybChange > cybMax)) cybMax = cybChange;

    while (kcbPtr < kcbLine.length && kcbLine[kcbPtr].minute <= minute) kcbPtr += 1;
    const kcbPoint = kcbPtr > 0 ? kcbLine[kcbPtr - 1] : null;
    const kcbChange = kcbPoint && kcbPre > 0 ? parseFloat((((kcbPoint.lastPx - kcbPre) / kcbPre) * 100).toFixed(2)) : null;
    if (kcbChange != null && (kcbMax === null || kcbChange > kcbMax)) kcbMax = kcbChange;

    const pullbacks = [];
    if (cybChange != null && cybMax != null) pullbacks.push(cybChange - cybMax);
    if (kcbChange != null && kcbMax != null) pullbacks.push(kcbChange - kcbMax);
    const avgPullback = pullbacks.length > 0 ? pullbacks.reduce((a, b) => a + b, 0) / pullbacks.length : 0;
    const techEmotion = computeTechEmotionV2(computeTechEmotionV2Base(items), computePullbackPenaltyFromPullback(avgPullback));
    series.push({ minute, techEmotion });
  }
  return series;
};

// 当日构建结果内存短缓存 + 并发合并（2026-12-28）：
// 当日数据不落盘，会被模式诊断、线上扫描（iceReboundLive/blockClimaxLive）、训练营页面反复请求；
// 此前每次请求都全量重拉 143 只自选股 + 503 只板块成分股分时（耗时 1-3 分钟），导致「模式诊断」一直加载不出结果。
// 这里对当日结果做 20 秒短缓存，并把同一时刻的并发请求合并为一次构建（noCache 请求同样合并 in-flight，仅跳过读缓存）。
const TODAY_CAMP_CACHE_TTL = 20 * 1000;
const todayCampCache = new Map(); // dateStr -> { at, data }
const todayCampInflight = new Map(); // dateStr -> Promise

const loadTrainingCampData = async (dateStr, opts = {}) => {
  if (!dateStr || !/^\d{8}$/.test(dateStr)) {
    return { success: false, message: '日期格式错误，应为YYYYMMDD' };
  }
  if (dateStr !== beijingToday()) return buildTrainingCampData(dateStr, opts);
  const noCache = opts.noCache === true;
  if (!noCache) {
    const hit = todayCampCache.get(dateStr);
    if (hit && Date.now() - hit.at <= TODAY_CAMP_CACHE_TTL) return hit.data;
  }
  let p = todayCampInflight.get(dateStr);
  if (!p) {
    p = buildTrainingCampData(dateStr, opts).then((data) => {
      todayCampCache.set(dateStr, { at: Date.now(), data });
      return data;
    }).finally(() => {
      todayCampInflight.delete(dateStr);
    });
    todayCampInflight.set(dateStr, p);
  }
  return p;
};

// 当日实时板块涨幅快照（pollBlockHistory 每分钟写入 block_data_change_time.json 的全板块 avgChange）
// 用于当日构建直接生成 blockRanking，跳过 503 只板块成分股分时在线拉取（与训练营 blockRanking 同口径）
const readTodayBlockSnapshots = () => {
  try {
    const file = path.resolve(__dirname, '../data/block_data_change_time.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8') || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .map((f) => ({ minute: Number(String(f?.time || '').replace(':', '').slice(0, 4)), blockData: f?.blockData }))
      .filter((f) => Number.isFinite(f.minute) && Array.isArray(f.blockData) && f.blockData.length > 0)
      .sort((a, b) => a.minute - b.minute);
  } catch (e) {
    return [];
  }
};
const blockRankingFromSnapshot = (frame) => {
  if (!frame) return null;
  const list = frame.blockData
    .filter((x) => x && typeof x.avgChange === 'number' && Number.isFinite(x.avgChange))
    .map((x) => ({
      blockName: x.blockName,
      avgChange: Number(Number(x.avgChange).toFixed(2)),
      // 快照帧（pollBlockHistory）随帧写入的高潮/预高潮标记，旧帧无该字段时按未命中处理
      climax: x.climax === true,
      preClimax: x.climax !== true && x.preClimax === true,
    }))
    .sort((a, b) => b.avgChange - a.avgChange);
  if (list.length === 0) return null;
  return {
    firstNumList: list.slice(0, 10).map((b) => ({ ...b, rankChange: 0, code: b.blockName })),
    lastNumList: list.slice(-10).reverse().map((b) => ({ ...b, rankChange: 0, code: b.blockName })),
    all: list,
  };
};

const buildTrainingCampData = async (dateStr, opts = {}) => {
  if (!dateStr || !/^\d{8}$/.test(dateStr)) {
    return { success: false, message: '日期格式错误，应为YYYYMMDD' };
  }

  // allowMissingFund: 无资金快照日期（如 20260730）也可构建回放数据 —— 用创业板指分时的时间序列作为桶骨架，
  // 仅缺 fundFlow/成交量展示字段（成交量缺失时量能条件自然判不通过），供不依赖资金快照的策略回测使用
  const allowMissingFund = opts.allowMissingFund === true;
  // noCache（2026-12-26 用户新增「模式诊断」手动即时重算）：无缓存纯实时——
  // 过去日期不再读已构建缓存文件，全部个股/板块分时重新在线拉取（拉取结果与缓存口径一致，
  // 但保证不吃到任何陈旧缓存；日K MA / 三日抗分歧等卖点字段仍走缓存，与买点判定无关）
  const noCache = opts.noCache === true;

  const isPastDate = dateStr < beijingToday();
  const builtFile = path.join(CAMP_BUILT_DIR, `${dateStr}.json`);
  // 无资金快照兜底构建的独立缓存文件与当日失败负缓存标记（与常规缓存隔离，常规调用不读取，
  // 日后资金快照补齐时常规文件优先命中，兜底旧缓存自然失效）
  const noFundFile = path.join(CAMP_BUILT_DIR, `${dateStr}.nomfund.json`);
  const noFundFailFile = path.join(CAMP_BUILT_DIR, `${dateStr}.nomfund.fail.json`);
  if (isPastDate && !noCache) {
    try {
      if (fs.existsSync(builtFile)) {
        const cached = JSON.parse(fs.readFileSync(builtFile, 'utf-8'));
        if (cached && cached.signature === campBuiltSignature(getMonitorStocks()) && cached.data?.success) {
          return cached.data;
        }
      }
      // 仅兜底模式继续尝试：无资金快照日期的独立缓存 / 当日构建失败负缓存（避免每次回测重复全量 HTTP 重建）
      if (allowMissingFund) {
        if (fs.existsSync(noFundFile)) {
          const cached = JSON.parse(fs.readFileSync(noFundFile, 'utf-8'));
          if (cached && cached.signature === campBuiltSignature(getMonitorStocks(), true) && cached.data?.success) {
            return cached.data;
          }
        }
        if (fs.existsSync(noFundFailFile)) {
          const failed = JSON.parse(fs.readFileSync(noFundFailFile, 'utf-8'));
          if (failed && failed.failedAt === beijingToday()) {
            return {
              success: false,
              message: `${dateStr} 无资金快照且兜底构建当日曾失败（负缓存跳过，次日自动重试）: ${failed.message || '未知错误'}`,
              date: dateStr,
            };
          }
        }
      }
    } catch (e) { /* 缓存损坏则走重建 */ }
  }

  // 并发预取全部自选股当日分时（runBacktest 内部为逐只串行拉取，先并发拉好可让后续全部命中缓存）
  // noCache 模式跳过预取：所有拉取都绕过缓存层，预取无意义
  const monitorStocksAll = getMonitorStocks() || [];
  // 过滤掉北交所 / B股 / 老三板等非主板 / 创业板 / 科创板的代码（如 sz920249 北交所映射），
  // 避免每只都走 K 线 3 源兜底重试拖慢回测
  const monitorStocks = monitorStocksAll.filter(s => s && isBacktestEligibleCode(s.code));
  if (!noCache) {
    await batchParallel(monitorStocks, async (stock) => {
      try { await getSingleStockTlineDataByDate(stock.code, parseInt(dateStr)); } catch (e) { /* 单只失败忽略 */ }
    }, 10);
  }

  const backtestResult = await runBacktest(dateStr, null, { allowMissingSnapshot: allowMissingFund }).catch(err => {
    console.error(`runBacktest ${dateStr} 失败:`, err.message);
    return { success: false, message: err.message };
  });
  if (!backtestResult.success) {
    // 兜底模式构建失败：写当日失败负缓存标记（构建结果原本不落盘，导致每次回测都对同一批日期重复
    // 全量 HTTP 重建；标记仅当日有效，次日自动重试一次）
    if (isPastDate && allowMissingFund) {
      try {
        if (!fs.existsSync(CAMP_BUILT_DIR)) fs.mkdirSync(CAMP_BUILT_DIR, { recursive: true });
        const tmpFail = `${noFundFailFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmpFail, JSON.stringify({ date: dateStr, failedAt: beijingToday(), message: backtestResult.message || '未知错误' }));
        fs.renameSync(tmpFail, noFundFailFile);
      } catch (e) { /* 标记写失败不影响返回 */ }
    }
    return { success: false, message: backtestResult.message || '回测数据加载失败', date: dateStr };
  }

  const fundData = getFundSnapshot(dateStr) || [];
  const amountData = getAmountSnapshot(dateStr) || [];

  if (fundData.length === 0 && !allowMissingFund) {
    return { success: false, message: `未找到 ${dateStr} 的资金快照数据`, date: dateStr };
  }

  const indexTlines = await getIndexTlineByDate(dateStr);
  const cybMap = buildIndexLineMap(indexTlines?.chuangyeban);
  const kcbMap = buildIndexLineMap(indexTlines?.kechuangban);

  // noCache 模式：个股 / 板块分时拉取绕过全部缓存层并忽略失败负缓存
  //（这两类分时是候选池、板块高潮、买点判定的直接输入；日K MA / 三日抗分歧仅供卖点字段，仍走缓存）
  const tlineOpts = noCache ? { noCache: true, ignoreFailCache: true } : {};

  // 单只自选股分时装配（串行 / 并发两种模式共用；结果按 monitorStocks 原顺序，保持候选池口径一致）
  const buildStockTline = async (stock) => {
    try {
      const tlineData = await getSingleStockTlineDataByDate(stock.code, parseInt(dateStr), tlineOpts);
      if (!tlineData || !tlineData.line || tlineData.line.length === 0) return null;
      const preclose = parseFloat(tlineData.preclose_px);
      if (!preclose || preclose <= 0) return null;
      const sortedLine = tlineData.line
        .filter(p => p.minute && p.last_px != null)
        .map(p => ({
          minute: parseInt(p.minute),
          lastPx: parseFloat(p.last_px),
          changePct: parseFloat((((parseFloat(p.last_px) - preclose) / preclose) * 100).toFixed(2)),
        }))
        .sort((a, b) => a.minute - b.minute);
      return {
        code: stock.code,
        name: stock.name || stock.code,
        isTech: stock.isTech !== false,
        preclose,
        sortedLine,
      };
    } catch (e) {
      // skip individual stock errors
      return null;
    }
  };
  // noCache 模式改并发拉取（全部缓存层被绕过，串行逐只会拖到分钟级）；缓存模式保持原串行（命中缓存瞬时完成）
  const stockTlines = noCache
    ? (await batchParallel(monitorStocks, buildStockTline, 10)).filter(Boolean)
    : await (async () => {
      const arr = [];
      for (const stock of monitorStocks) {
        const item = await buildStockTline(stock);
        if (item) arr.push(item);
      }
      return arr;
    })();

  // 拉取自选股日K线，计算截至回放日期的真实 MA5/MA10（与K线图10日线一致）
  const dailyMaMap = new Map();
  const klineCodes = [...new Set(stockTlines.map(s => s.code))];
  await batchParallel(klineCodes, async (code) => {
    try {
      dailyMaMap.set(code, calcDailyMaInfo(await getKlineCached(code, dateStr), dateStr));
    } catch (e) {
      dailyMaMap.set(code, { ma5: null, ma10: null, ma10Slope: null });
    }
  }, 10);

  // 每只股票最近若干交易日的日K线最低价映射 { [code]: { [trade_date]: low } }，供卖点诊断「跌破最迟买入日低点」使用
  const dailyLowByCode = {};
  for (const [code, ma] of dailyMaMap.entries()) {
    if (ma.dailyLowMap && Object.keys(ma.dailyLowMap).length > 0) {
      dailyLowByCode[code] = ma.dailyLowMap;
    }
  }

  // 预计算每只股票最近 3 个交易日（含当日）的抗分歧指数，用于卖点诊断条件5（仅 9:40 后生效）；当日分数另供策略选股 extractDailyInfo 使用
  const resilience3dMap = new Map();
  await batchParallel(klineCodes, async (code) => {
    try {
      const kline = await getKlineCached(code, dateStr);
      const target = parseInt(dateStr);
      const sorted = [...(kline || [])]
        .filter(k => k && Number.isFinite(Number(k.trade_date)))
        .sort((a, b) => Number(a.trade_date) - Number(b.trade_date));
      const idx = sorted.findIndex(k => Number(k.trade_date) === target);
      if (idx < 2) {
        resilience3dMap.set(code, { allBelow10: false, scores: [], valid: false });
        return;
      }
      const last3Dates = [idx - 2, idx - 1, idx].map(i => Number(sorted[i].trade_date));
      const isSh688 = code.startsWith('sh688');
      const indexCode = isSh688 ? 'sh000688' : 'sz399006';
      const limitType = getLimitTypeByCode(code);
      const scores = [];
      let allValid = true;
      for (const d of last3Dates) {
        const [stockTline, indexTline] = await Promise.all([
          getSingleStockTlineDataByDate(code, d),
          getSingleStockTlineDataByDate(indexCode, d),
        ]);
        const stockLine = stockTline?.line || [];
        const indexLine = indexTline?.line || [];
        if (stockLine.length < 5 || indexLine.length < 5) {
          allValid = false;
          scores.push(null);
          continue;
        }
        const s = calculateResilience(indexLine, stockLine, limitType);
        scores.push(parseFloat(s.toFixed(2)));
      }
      const allBelow10 = allValid && scores.every(s => s !== null && s < 10);
      resilience3dMap.set(code, { allBelow10, scores, valid: allValid });
    } catch (e) {
      resilience3dMap.set(code, { allBelow10: false, scores: [], valid: false });
    }
  }, 10);

  // 板块股分时：并发拉取（原串行逐只 await，160 只板块股冷缓存时是单日重建的最大耗时点）
  // 当日：优先用实时板块快照生成 blockRanking，跳过 503 只板块成分股分时在线拉取（耗时大头）；
  // 历史日期或当日快照尚未生成（如开盘前）时回退原成分股分时精算
  const liveBlockSnapshots = isPastDate ? [] : readTodayBlockSnapshots();
  const useLiveBlockSnapshots = liveBlockSnapshots.length > 0;
  const blockStocks = useLiveBlockSnapshots ? [] : getBlockCodeStocks();
  const ownTlineMap = new Map(stockTlines.map(s => [s.code, s]));
  const blockStockTlines = [];
  if (!useLiveBlockSnapshots) {
    await batchParallel(blockStocks, async (stock) => {
      try {
        const own = ownTlineMap.get(stock.code);
        if (own) {
          blockStockTlines.push({ code: stock.code, name: stock.name, blockName: stock.blockName, sortedLine: own.sortedLine });
          return;
        }
        const tlineData = await getSingleStockTlineDataByDate(stock.code, parseInt(dateStr), tlineOpts);
        if (!tlineData || !tlineData.line || tlineData.line.length === 0) return;
        const preclose = parseFloat(tlineData.preclose_px);
        if (!preclose || preclose <= 0) return;
        const sortedLine = tlineData.line
          .filter(p => p.minute && p.last_px != null)
          .map(p => ({
            minute: parseInt(p.minute),
            lastPx: parseFloat(p.last_px),
            changePct: parseFloat((((parseFloat(p.last_px) - preclose) / preclose) * 100).toFixed(2)),
          }))
          .sort((a, b) => a.minute - b.minute);
        blockStockTlines.push({ code: stock.code, name: stock.name, blockName: stock.blockName, sortedLine });
      } catch { /* skip */ }
    }, 10);
  }

  const signalsMap = new Map();
  for (const tp of backtestResult.signals) {
    signalsMap.set(padTimeKey(tp.timeKey), tp.signals);
  }

  const amountList = amountData
    .map(a => ({ minute: hhmmssToMinute(a.time), volume: parseFloat(a.amountChangeDiff) || 0 }))
    .sort((a, b) => a.minute - b.minute);

  const findVolume = (minute) => {
    let vol = null;
    for (const a of amountList) {
      if (a.minute <= minute) vol = a.volume;
      else break;
    }
    return vol;
  };

  const findStockChange = (sortedLine, minute) => {
    let point = null;
    for (const p of sortedLine) {
      if (p.minute <= minute) point = p;
      else break;
    }
    return point ? { changePct: point.changePct, lastPx: point.lastPx } : null;
  };

  let cybMaxChange = null;
  let kcbMaxChange = null;
  const techStockTlines = stockTlines.filter(s => s.isTech !== false);

  // 桶骨架来源：优先资金快照（与页面口径一致）；无资金快照时用创业板指分时的 5 分钟时间点合成
  // （time 为 6 位 hhmmss 语义：minute * 100，mainMoney 置 0，displayTime 由 timeKey 推导；
  //   指数分时为 1 分钟线，按 5 分钟对齐过滤，与其他日期的桶粒度保持一致）
  // 2026-11-28 用户新增：回放从 9:30 开始、个股/板块/指数/科技情绪可见开盘竞价实时涨幅；资金与成交量仍从 9:35 桶开始
  // 注意：旧版归档算法的快照首条本身就是 093000（旧版按向后归属、标签从 9:30 开始，带真实资金数据），
  // 此时不能再插入合成 9:30 桶，否则 timeBuckets 出现重复 timeKey → 前端 lightweight-charts 报
  // 「data must be asc ordered by time」断言错误（如 20260804）
  const bucketSource = fundData.length > 0
    ? (String(fundData[0]?.time) === '093000'
        ? fundData
        : [{ time: '093000', displayTime: '09:30:00', mainMoney: null }, ...fundData])
    : (cybMap.sortedLine || []).filter(p => Number(p.minute) % 5 === 0).map(p => ({ time: p.minute * 100, mainMoney: 0 }));

  // 分钟级科技情绪（「当日任意分时点 ≤ 冰点阈值」口径）：先算全天每分钟情绪，再按桶时间取前缀最低值随桶下发
  const minuteTechEmotion = buildMinuteTechEmotionSeries(techStockTlines, cybMap, kcbMap);
  const minuteEmotionPrefixMin = [];
  {
    let ptr = 0;
    let min = null;
    for (const f of bucketSource) {
      const minute = hhmmssToMinute(f.time);
      while (ptr < minuteTechEmotion.length && minuteTechEmotion[ptr].minute <= minute) {
        const v = minuteTechEmotion[ptr].techEmotion;
        if (v != null && (min === null || v < min)) min = v;
        ptr += 1;
      }
      minuteEmotionPrefixMin.push(min);
    }
  }

  const timeBuckets = bucketSource.map((f, bucketIdx) => {
    const timeKey = padTimeKey(f.time);
    const minute = hhmmssToMinute(f.time);
    const displayTime = f.displayTime ? f.displayTime.substring(0, 5) : `${timeKey.substring(0, 2)}:${timeKey.substring(2, 4)}`;

    const stockChanges = stockTlines.map(st => {
      const p = findStockChange(st.sortedLine, minute);
      const ma = dailyMaMap.get(st.code) || {};
      const dailyMa5 = ma.ma5 != null ? ma.ma5 : null;
      const dailyMa5Slope = ma.ma5Slope != null ? ma.ma5Slope : null;
      const dailyMa10 = ma.ma10 != null ? ma.ma10 : null;
      const dailyMa10Slope = ma.ma10Slope != null ? ma.ma10Slope : null;
      const dailyPrevLow = ma.prevLow != null ? ma.prevLow : null;
      const r3d = resilience3dMap.get(st.code) || {};
      return p
        ? { code: st.code, name: st.name, changePct: p.changePct, lastPx: p.lastPx, dailyMa5, dailyMa5Slope, dailyMa10, dailyMa10Slope, dailyPrevLow, resilience3dAllBelow10: r3d.allBelow10 === true, resilience3dScores: r3d.scores || [], resilience3dValid: r3d.valid === true }
        : { code: st.code, name: st.name, changePct: null, lastPx: null, dailyMa5, dailyMa5Slope, dailyMa10, dailyMa10Slope, dailyPrevLow, resilience3dAllBelow10: r3d.allBelow10 === true, resilience3dScores: r3d.scores || [], resilience3dValid: r3d.valid === true };
    }).filter(s => s.changePct !== null);

    const cybPoint = findIndexPoint(cybMap.sortedLine, cybMap.preclose, minute);
    const kcbPoint = findIndexPoint(kcbMap.sortedLine, kcbMap.preclose, minute);
    if (cybPoint && (cybMaxChange === null || cybPoint.changePct > cybMaxChange)) cybMaxChange = cybPoint.changePct;
    if (kcbPoint && (kcbMaxChange === null || kcbPoint.changePct > kcbMaxChange)) kcbMaxChange = kcbPoint.changePct;

    // V2 算法：科技股分时涨幅按板块涨跌幅限制归一化 → 市值加权平均（用分时当时价格）+ 指数冲高回落惩罚 × 0.2
    // （旧 V1「涨幅累加 tanh 压缩」已于 2026-10-19 废弃；历史缓存已由回溯脚本原地迁移为 V2）
    const techItems = techStockTlines.map(st => {
      const p = findStockChange(st.sortedLine, minute);
      return p ? { code: st.code, change: p.changePct, price: p.lastPx } : null;
    }).filter(Boolean);
    const baseEmotion = computeTechEmotionV2Base(techItems);

    const pullbacks = [];
    if (cybPoint && cybMaxChange !== null) pullbacks.push(cybPoint.changePct - cybMaxChange);
    if (kcbPoint && kcbMaxChange !== null) pullbacks.push(kcbPoint.changePct - kcbMaxChange);
    const avgPullback = pullbacks.length > 0 ? pullbacks.reduce((a, b) => a + b, 0) / pullbacks.length : 0;
    const pullbackPenalty = computePullbackPenaltyFromPullback(avgPullback);
    const techEmotion = computeTechEmotionV2(baseEmotion, pullbackPenalty);

    let blockRanking = null;
    if (useLiveBlockSnapshots) {
      // 取不晚于当前桶时点的最近一帧实时板块快照
      let snapFrame = null;
      for (const f of liveBlockSnapshots) {
        if (f.minute <= minute) snapFrame = f; else break;
      }
      blockRanking = blockRankingFromSnapshot(snapFrame || liveBlockSnapshots[0]);
    }
    if (!blockRanking) {
      const blockMap = {};
      blockStockTlines.forEach(st => {
        const p = findStockChange(st.sortedLine, minute);
        if (!p) return;
        const b = st.blockName || '其他';
        if (!blockMap[b]) blockMap[b] = { blockName: b, total: 0, count: 0, stocks: [] };
        blockMap[b].total += p.changePct;
        blockMap[b].count += 1;
        blockMap[b].stocks.push({ code: st.code, change: p.changePct });
      });
      const blockAvg = Object.values(blockMap).map(b => {
        const avgChange = b.count > 0 ? Number((b.total / b.count).toFixed(2)) : 0;
        // 板块高潮 / 预高潮标记：与盯盘页重点板块同口径（block.js evaluateBlockClimax / evaluateBlockPreClimax，
        // 预高潮仅在未全面高潮时标记）
        const { evaluateBlockClimax, evaluateBlockPreClimax } = getBlockClimaxEvaluators();
        const climax = evaluateBlockClimax(b.stocks, avgChange).hit;
        const preClimax = !climax && evaluateBlockPreClimax(b.stocks, avgChange).hit;
        return { blockName: b.blockName, avgChange, count: b.count, climax, preClimax };
      });
      const sortedBlocks = blockAvg.sort((a, b) => b.avgChange - a.avgChange);
      blockRanking = {
        firstNumList: sortedBlocks.slice(0, 10).map(b => ({ blockName: b.blockName, avgChange: b.avgChange, climax: b.climax, preClimax: b.preClimax, rankChange: 0, code: b.blockName })),
        lastNumList: sortedBlocks.slice(-10).reverse().map(b => ({ blockName: b.blockName, avgChange: b.avgChange, climax: b.climax, preClimax: b.preClimax, rankChange: 0, code: b.blockName })),
        // 全部重点板块在该时点的盘中实时涨幅（按 avgChange 降序，口径与 firstNumList/lastNumList 完全一致）：
        // 需完整板块排名的策略（如「科技板块前三&快进快出」在买点触发时点取进攻 tag 板块涨幅前三）使用
        all: sortedBlocks.map(b => ({ blockName: b.blockName, avgChange: b.avgChange, climax: b.climax, preClimax: b.preClimax })),
      };
    }

    return {
      timeKey,
      displayTime,
      minute,
      // 9:30 桶无资金快照数据（mainMoney 为 null），下发 null 由前端在资金/成交量图表中跳过该点
      fundFlow: f.mainMoney == null ? null : (parseFloat(f.mainMoney) || 0),
      volume: findVolume(minute),
      indexTline: {
        cyb: cybPoint,
        kcb: kcbPoint,
      },
      stockChanges,
      blockRanking,
      techEmotion,
      // 当日截至该桶时点、任意分时点的最低科技情绪（「连续两日冰点」门禁按分钟级口径判定；无数据为 null）
      techEmotionMin: minuteEmotionPrefixMin[bucketIdx] != null ? minuteEmotionPrefixMin[bucketIdx] : null,
      signals: signalsMap.get(timeKey) || [],
    };
  });

  const campData = {
    success: true,
    date: dateStr,
    dateDisplay: `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}`,
    // 2026-10-19 新增 isTech：训练营回放买点诊断「开盘后自选科技股低于开盘价 ≤ 科技股数 25%（向上取整）」需在前端按
    // isTech !== false 过滤（与线上 buySellDiagnose.js / 回测 buyPoint.js 口径一致），故随 campData 一并下发
    monitorStocks: monitorStocks.map(s => ({ code: s.code, name: s.name || s.code, isTech: s.isTech !== false })),
    indexKline: backtestResult.chartData?.kline || { cyb: [], kcb: [] },
    strategies: backtestResult.strategies || getStrategyDefinitions(),
    dailyLowByCode,
    timeBuckets,
    prevDayTechEmotion: backtestResult.prevDayTechEmotion ?? null,
    prevDayIsIcePoint: backtestResult.prevDayIsIcePoint ?? false,
    prevDayHasIce: backtestResult.prevDayHasIce ?? false,
    todayHasIce: backtestResult.todayHasIce ?? false,
    cybOpenPx: backtestResult.cybOpenPx ?? null,
    kcbOpenPx: backtestResult.kcbOpenPx ?? null,
  };

  // 过去日期构建结果落盘（tmp + rename 原子写，多进程并发安全）：
  // ① 有资金快照 → 常规缓存文件（常规与兜底两类调用共用，兜底读取时常规文件优先命中）
  // ② 无资金快照且兜底构建 → 独立 .nomfund.json 缓存（原先兜底结果不落盘，导致每次回测各策略进程
  //    重复全量 HTTP 重建同一批日期，是三日情绪冰点策略回测缓慢的主因；独立命名空间不影响常规缓存语义）
  if (isPastDate) {
    try {
      if (!fs.existsSync(CAMP_BUILT_DIR)) fs.mkdirSync(CAMP_BUILT_DIR, { recursive: true });
      if (fundData.length > 0) {
        const tmpFile = `${builtFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify({ signature: campBuiltSignature(monitorStocks), data: campData }));
        fs.renameSync(tmpFile, builtFile);
        // 资金快照已补齐时清理历史兜底缓存与失败标记（后续直接命中常规文件，兜底文件已无意义）
        try { if (fs.existsSync(noFundFailFile)) fs.unlinkSync(noFundFailFile); } catch (e) { /* 忽略 */ }
        try { if (fs.existsSync(noFundFile)) fs.unlinkSync(noFundFile); } catch (e) { /* 忽略 */ }
      } else if (allowMissingFund) {
        const tmpFile = `${noFundFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify({ signature: campBuiltSignature(monitorStocks, true), data: campData }));
        fs.renameSync(tmpFile, noFundFile);
      }
    } catch (e) { /* 写缓存失败不影响返回 */ }
  }

  return campData;
};

// 回放板块高潮 / 预高潮标记补算（2026-12-28 用户要求：回放页板块涨跌幅卡片与盯盘页保持同步）
// 旧版构建缓存的 blockRanking 只有 avgChange、没有 climax / preClimax 标记：这里只读本地分时缓存
// （cacheOnly，不回源 HTTP）按与构建时完全一致的口径补算，并原地回写缓存文件（保留原签名），
// 后续读取直接命中；当日数据走实时快照路径（标记随快照帧下发），不在此补算。
const ensureCampBlockClimaxMarks = async (dateStr, campData) => {
  if (!campData || !Array.isArray(campData.timeBuckets) || campData.timeBuckets.length === 0) return campData;
  if (dateStr === beijingToday()) return campData;
  const needs = campData.timeBuckets.some((b) => {
    const all = b?.blockRanking?.all;
    return Array.isArray(all) && all.length > 0 && all.some((x) => x && typeof x.climax !== 'boolean');
  });
  if (!needs) return campData;

  const blockStocks = getBlockCodeStocks();
  const tlineMap = new Map(); // code -> { blockName, sortedLine }
  await batchParallel(blockStocks, async (stock) => {
    try {
      const tlineData = await getSingleStockTlineDataByDate(stock.code, parseInt(dateStr, 10), { cacheOnly: true });
      if (!tlineData || !Array.isArray(tlineData.line) || tlineData.line.length === 0) return;
      const preclose = parseFloat(tlineData.preclose_px);
      if (!preclose || preclose <= 0) return;
      const sortedLine = tlineData.line
        .filter(p => p.minute && p.last_px != null)
        .map(p => ({
          minute: parseInt(p.minute),
          lastPx: parseFloat(p.last_px),
          changePct: parseFloat((((parseFloat(p.last_px) - preclose) / preclose) * 100).toFixed(2)),
        }))
        .sort((a, b) => a.minute - b.minute);
      if (sortedLine.length > 0) tlineMap.set(stock.code, { blockName: stock.blockName, sortedLine });
    } catch (e) { /* 单只失败忽略 */ }
  }, 10);

  const findChange = (sortedLine, minute) => {
    let point = null;
    for (const p of sortedLine) {
      if (p.minute <= minute) point = p;
      else break;
    }
    return point ? point.changePct : null;
  };

  campData.timeBuckets.forEach((bucket) => {
    const all = bucket?.blockRanking?.all;
    if (!Array.isArray(all) || all.length === 0) return;
    const minute = bucket.minute;
    const stocksByBlock = new Map();
    tlineMap.forEach(({ blockName, sortedLine }, code) => {
      const change = findChange(sortedLine, minute);
      if (change == null) return;
      const b = blockName || '其他';
      if (!stocksByBlock.has(b)) stocksByBlock.set(b, []);
      stocksByBlock.get(b).push({ code, change });
    });
    all.forEach((item) => {
      if (!item) return;
      const stocks = stocksByBlock.get(item.blockName) || [];
      const avgChange = stocks.length > 0
        ? Number((stocks.reduce((sum, s) => sum + s.change, 0) / stocks.length).toFixed(2))
        : (Number(item.avgChange) || 0);
      const { evaluateBlockClimax, evaluateBlockPreClimax } = getBlockClimaxEvaluators();
      const climax = evaluateBlockClimax(stocks, avgChange).hit;
      item.climax = climax;
      item.preClimax = !climax && evaluateBlockPreClimax(stocks, avgChange).hit;
    });
  });

  // 回写缓存文件（保留原签名，tmp + rename 原子写）
  try {
    const builtFile = path.join(CAMP_BUILT_DIR, `${dateStr}.json`);
    if (fs.existsSync(builtFile)) {
      const cached = JSON.parse(fs.readFileSync(builtFile, 'utf-8'));
      if (cached && cached.data && cached.data.date === campData.date) {
        cached.data.timeBuckets = campData.timeBuckets;
        const tmpFile = `${builtFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(cached));
        fs.renameSync(tmpFile, builtFile);
      }
    }
  } catch (e) { /* 回写失败不影响本次返回 */ }

  return campData;
};

// 回放页「板块涨跌幅」卡片 hover 时的成分股明细：按日期 + 板块名返回成分股分钟级涨幅序列
// （板块成分股不在自选股清单内，回放数据包不含其分时，故按需拉取；分钟点按 5 分钟采样，与回放时间桶粒度一致）
const getTrainingCampBlockStocks = async (dateStr, blockName) => {
  const targets = getBlockCodeStocks().filter(s => s.blockName === blockName);
  const results = await batchParallel(targets, async (stock) => {
    try {
      const tlineData = await getSingleStockTlineDataByDate(stock.code, parseInt(dateStr, 10));
      const preclose = parseFloat(tlineData?.preclose_px);
      const line = tlineData?.line || [];
      if (!preclose || preclose <= 0 || line.length === 0) return null;
      const points = [];
      for (const p of line) {
        if (!p || p.minute == null || p.last_px == null) continue;
        const minute = parseInt(p.minute, 10);
        if (!Number.isFinite(minute) || minute % 5 !== 0) continue;
        points.push([minute, parseFloat((((parseFloat(p.last_px) - preclose) / preclose) * 100).toFixed(2))]);
      }
      points.sort((a, b) => a[0] - b[0]);
      return points.length > 0 ? { code: stock.code, name: stock.name, points } : null;
    } catch (e) {
      return null;
    }
  }, 10);
  return results.filter(Boolean);
};

module.exports = {
  getTrainingCampDates,
  loadTrainingCampData,
  ensureCampBlockClimaxMarks,
  beijingToday,
  getTrainingCampGroups,
  saveTrainingCampGroup,
  deleteTrainingCampGroup,
  getDailyBacktestStrategies,
  saveDailyBacktestStrategies,
  getBacktestNote,
  saveBacktestNote,
  prewarmKlineCache,
  calcDailyMaInfo, // 供重点板块策略为非自选股持仓合成卖出诊断所需的日K衍生字段（口径与自选股完全一致）
  getKlineCached,
  getTrainingCampBlockStocks,
  // 训练营模式筛选（独立于线上策略模式）
  CAMP_MODES,
  getTrainingCampMode,
  getTrainingCampMultiModes,
  getTrainingCampModes,
  isTrainingCampMultiMode,
  setTrainingCampMode,
  setTrainingCampModes,
};
