// ============================================================
// 板块集体高潮5%（2026-12-25 用户新增；仅回测；独立引擎）
//
// 买点：10:30 之后，逐 5 分钟桶判定「重点板块」是否处于板块高潮状态。
//   重点板块 = data/key_blocks.json（与盯盘页「重点板块」同一份清单）中的板块；
//   板块高潮判定复用 block.js 的 evaluateBlockClimax（与盯盘页重点板块完全一致）：
//     板块内有效个股 ≥ 5、涨幅 > 8% 个股 ≥ 2、涨幅 > 5% 个股 ≥ 4、涨幅 > 11% 个股 ≥ 1、板块平均涨幅 ≥ 3%；
//   板块成分股与板块平均涨幅按当日 1 分钟分时现算（成分股来自 constant/block_code.js，与 /block 同源）。
//   命中高潮的重点板块中，买入当下涨幅落在 5% – 8% 区间内涨幅最大的个股（按该 5 分钟桶分时价全仓买入）；
//   买入时段 10:30 – 14:30；涨停买不进则顺延到下一只（下一档涨幅）；全仓单持仓，卖出后当日可再买
//   （同一只股票当日不重复买入）；
//   竞价开盘门禁（2026-12-25 用户要求）：当日 9:30 竞价开盘时科技情绪指数 ≥ 30 → 当日跳过不买（卖出不受影响）；
//   收盘卖出（2026-12-25 用户要求新增）：连续两个交易日跌幅相加超过 -5%（两日均下跌、持仓在前一日已建仓）
//   → 第二日收盘（15:00）卖出。
// 卖点：
//   ① 买入当日被套住（买入日收盘价 < 买入价）且次日竞价低开（次日开盘价 < 买入日收盘价）→ 次日 09:50 卖出；
//   ② 其余与「冰点反弹-率先冲击5%」一致——通用卖点 hook（generalSellPositions：通用 7 条件卖点 +
//      盘中大跌强卖），成本线止损 costLinePct = 2（跌破成本线 -2% 即卖）、禁用竞价低开自救窗口；
//      2026-12-25 用户要求：禁用「连续三日抗分歧弱势」「科技板块情绪退潮」卖出条件（strategy.disabledSellConditions），
//      盘中大跌强卖阈值由 -7% 收紧为 -5%（strategy.crashSellPct，盘中跌幅超过 -5% 即卖）。
// ============================================================
const fs = require('fs');
const path = require('path');
const { STRATEGIES } = require('../strategies/registry');
const { getTrainingCampDates, loadTrainingCampData, batchParallel, getSingleStockTlineDataByDate } = require('../deps');
const { buildReplayStocksWithTline, extractDailyInfo, isLimitUpAtBuy } = require('./replayData');
const { generalSellPositions } = require('./sellHooks/generalSell');
const { passWatchlistGate } = require('./pickHelpers');
const { EXCLUDED_CODES } = require('../constants');
const { attachBuyDayReturn, calcDrawdownStats, sortTradesByBuyTime } = require('../utils/tradeStats');
const { round2, loadTlinePoints } = require('./extremeWinScores');
const { evaluateBlockClimax } = require('../../block');
const { buildKeyBlockSyntheticDay, buildKeyBlockSyntheticBucketEntry } = require('./keyBlockSynthetic');
const blockCodeList = require('../../../constant/block_code').default || [];

const KEY_BLOCKS_PATH = path.resolve(__dirname, '../../../data/key_blocks.json');
const BUY_TIME_MIN_MINUTE = 1030;   // 买点时段下界：10:30 之后才看重点板块高潮（2026-12-25 用户要求）
const BUY_TIME_MAX_MINUTE = 1430;   // 买点时段上界：14:30（尾盘不再追买）
const PICK_BAND_MIN_PCT = 5;        // 候选涨幅区间下界：当下涨幅 ≥ 5%
const PICK_BAND_MAX_PCT = 8;        // 候选涨幅区间上界：当下涨幅 ≤ 8%
const SELL_950_MINUTE = 950;        // 被套 + 次日竞价低开 → 次日 09:50 卖出
const BUY_OPEN_TECH_EMO_MAX = 30;   // 竞价开盘门禁（2026-12-25 用户要求）：9:30 科技情绪指数 ≥ 30 当日跳过不买
// 板块集体高潮-搭配资金（2026-12-29 用户新增）：上一个 5 分钟大盘资金净流入 ≥ 10 亿（单位：亿，fundFlow 口径）
const FUND_INFLOW_5MIN_MIN = 10;

// 竞价开盘 9:30 科技情绪指数（取 9:30 时间桶 techEmotion；缺失/非数值返回 null，门禁不拦截）
const readOpenTechEmotion930 = (buckets) => {
  const b930 = (buckets || []).find((b) => Number(b.minute) === 930);
  const v = b930 && b930.techEmotion != null ? Number(b930.techEmotion) : null;
  return v != null && Number.isFinite(v) ? v : null;
};

const normBlockName = (name) => String(name || '').toLowerCase().replace(/\s+/g, '');
const fmtMinute = (m) => (m != null
  ? `${String(Math.floor(m / 100)).padStart(2, '0')}:${String(m % 100).padStart(2, '0')}`
  : '--');
const gainText = (v) => (v == null ? '--' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
const fundText = (v) => (v == null ? '--' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}亿`);

// 重点板块清单（data/key_blocks.json）：与盯盘页 /api/key_blocks 同源文件
const readKeyBlockNames = () => {
  try {
    const list = JSON.parse(fs.readFileSync(KEY_BLOCKS_PATH, 'utf-8'));
    return Array.isArray(list) ? list.map((n) => String(n)) : [];
  } catch (e) {
    return [];
  }
};

// 重点板块索引（回测 / 线上信号共用）：defs + 成分股全集 + 个股 → 所属板块名映射
const buildKeyBlockIndex = () => {
  const defs = buildKeyBlockDefs();
  const keyBlockCodes = [];
  const codeBlockNames = new Map(); // code -> [板块名]
  for (const def of defs) {
    for (const code of def.codes) {
      if (EXCLUDED_CODES.has(code)) continue;
      if (!codeBlockNames.has(code)) { codeBlockNames.set(code, []); keyBlockCodes.push(code); }
      codeBlockNames.get(code).push(def.name);
    }
  }
  return { defs, keyBlockCodes, codeBlockNames };
};

// 重点板块 → 成分股（constant/block_code.js，与 /block 板块数据同源；保持 key_blocks.json 的板块顺序）
const buildKeyBlockDefs = () => {
  const names = readKeyBlockNames();
  if (names.length === 0) return [];
  const nameSet = new Set(names.map(normBlockName));
  const map = new Map(); // normName -> { name, codes: [] }
  for (const item of blockCodeList) {
    if (!item || !item.code || !item.blockName) continue;
    if (item.code === '__block_placeholder__') continue;
    const key = normBlockName(item.blockName);
    if (!nameSet.has(key)) continue;
    if (!map.has(key)) map.set(key, { name: item.blockName, codes: [], codeNames: new Map() });
    const def = map.get(key);
    if (!def.codes.includes(item.code)) {
      def.codes.push(item.code);
      def.codeNames.set(item.code, item.name || item.code);
    }
  }
  return names.map((n) => map.get(normBlockName(n))).filter(Boolean);
};

// 个股当日 1 分钟分时（懒加载缓存：每日一份；与训练营回放同源，磁盘按日捆绑缓存）
const loadDaySeries = async (codes, dateNum) => {
  const map = new Map(); // code -> [{ minute, px, pct }]
  await batchParallel(codes, async (code) => {
    try {
      const t = await getSingleStockTlineDataByDate(code, dateNum);
      const preclose = parseFloat(t?.preclose_px);
      if (!(preclose > 0) || !Array.isArray(t.line) || t.line.length === 0) return;
      const points = [];
      for (const p of t.line) {
        if (!p || p.minute == null || p.last_px == null) continue;
        const minute = parseInt(p.minute, 10);
        const px = parseFloat(p.last_px);
        if (!Number.isFinite(minute) || !(px > 0)) continue;
        points.push({ minute, px, pct: ((px - preclose) / preclose) * 100 });
      }
      points.sort((a, b) => a.minute - b.minute);
      if (points.length > 0) map.set(code, points);
    } catch (e) { /* 分时缺失按无行情处理 */ }
  }, 10);
  return map;
};

// 取某分钟「当时」的分时点（最后一个 minute ≤ 目标分钟的点，与 /block 实时口径一致）
const pointAt = (points, minute) => {
  if (!Array.isArray(points) || points.length === 0) return null;
  let lo = 0;
  let hi = points.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].minute <= minute) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans >= 0 ? points[ans] : null;
};

// 某一时点某重点板块的成分股行情（按 1 分钟分时取当时涨幅现算）
const blockStocksAt = (def, series, minute) => {
  const stocks = [];
  for (const code of def.codes) {
    if (EXCLUDED_CODES.has(code)) continue;
    const p = pointAt(series.get(code), minute);
    if (p) stocks.push({ code, change: p.pct, px: p.px });
  }
  return stocks;
};

const avgChangeOfStocks = (stocks) => (stocks.length > 0
  ? stocks.reduce((sum, s) => sum + s.change, 0) / stocks.length
  : null);

// 某一时点各重点板块的高潮判定（成分股按 1 分钟分时取当时涨幅现算板块平均涨幅，再走 evaluateBlockClimax）
const evaluateDayClimaxAt = (defs, series, minute) => {
  const hits = [];
  for (const def of defs) {
    const stocks = blockStocksAt(def, series, minute);
    if (stocks.length === 0) continue;
    const avgChange = avgChangeOfStocks(stocks);
    const stats = evaluateBlockClimax(stocks, avgChange);
    if (stats.hit) {
      hits.push({
        blockName: def.name,
        avgChange: round2(avgChange),
        avgChangeRaw: avgChange,
        stockCount: stats.stockCount,
        over8Count: stats.over8Count,
        over5Count: stats.over5Count,
        over11Count: stats.over11Count,
      });
    }
  }
  return hits;
};

// 上一个 5 分钟大盘主力资金净流入（亿）：当前桶与上一个 5 分钟桶的 fundFlow 累计值之差；
// 任一桶缺失资金快照返回 null（门禁不通过）
const readFundFlow5Min = (timeBuckets, bi) => {
  const cur = timeBuckets[bi];
  const prev = timeBuckets[bi - 1];
  const curFlow = cur && cur.fundFlow != null && Number.isFinite(Number(cur.fundFlow)) ? Number(cur.fundFlow) : null;
  const prevFlow = prev && prev.fundFlow != null && Number.isFinite(Number(prev.fundFlow)) ? Number(prev.fundFlow) : null;
  if (curFlow == null || prevFlow == null) return null;
  return round2(curFlow - prevFlow);
};

// 板块集体高潮-搭配资金（2026-12-29 用户新增）：预先按 5 分钟桶计算当日全部买点事件
//   ① 买入时段 10:20 – 14:30；
//   ② 上一个 5 分钟大盘资金净流入 ≥ 10 亿；
//   ③ 重点板块处于板块高潮（与盯盘页一致），且取「上一个 5 分钟板块平均涨幅最多」的高潮板块
//      （当前板块平均涨幅 − 上一个 5 分钟桶板块平均涨幅最大者）；
//   ④ 买入该板块成分股中当下涨幅最大的个股；若已涨停则向后依次顺延。
// 预先计算便于在回放桶构建前把非自选股候选注入当日回放数据（保证卖点诊断可用）。
const computeFundBuyEvents = ({ timeBuckets, defs, seriesCache, strategy }) => {
  const minMinute = Number.isFinite(Number(strategy.buyTimeMinMinute))
    ? Number(strategy.buyTimeMinMinute) : 1020;
  const maxMinute = Number.isFinite(Number(strategy.buyTimeMaxMinute))
    ? Number(strategy.buyTimeMaxMinute) : BUY_TIME_MAX_MINUTE;
  const defByName = new Map(defs.map((d) => [d.name, d]));
  const events = new Map(); // minute -> event
  for (let bi = 0; bi < timeBuckets.length; bi += 1) {
    const bucket = timeBuckets[bi];
    const minute = Number(bucket.minute);
    if (!Number.isFinite(minute) || minute < minMinute || minute > maxMinute) continue;
    const fundDelta = readFundFlow5Min(timeBuckets, bi);
    if (fundDelta == null || fundDelta < FUND_INFLOW_5MIN_MIN) continue;
    const prevBucket = timeBuckets[bi - 1];
    const prevMinute = prevBucket ? Number(prevBucket.minute) : null;
    if (!Number.isFinite(prevMinute)) continue;
    const climaxBlocks = evaluateDayClimaxAt(defs, seriesCache, minute);
    if (climaxBlocks.length === 0) continue;

    // 高潮板块中选「上一个 5 分钟板块平均涨幅最多」者（当前均涨 − 上一个 5 分钟桶均涨）
    const rankedBlocks = climaxBlocks.map((b) => {
      const def = defByName.get(b.blockName);
      const prevStocks = def ? blockStocksAt(def, seriesCache, prevMinute) : [];
      const prevAvg = avgChangeOfStocks(prevStocks);
      const avgDelta = prevAvg == null ? null : b.avgChangeRaw - prevAvg;
      return {
        ...b,
        prevAvgChange: prevAvg == null ? null : round2(prevAvg),
        avgDelta: avgDelta == null ? null : round2(avgDelta),
        avgDeltaRaw: avgDelta,
      };
    }).sort((a, b) => {
      const da = a.avgDeltaRaw == null ? -Infinity : a.avgDeltaRaw;
      const db = b.avgDeltaRaw == null ? -Infinity : b.avgDeltaRaw;
      if (db !== da) return db - da;
      return b.avgChangeRaw - a.avgChangeRaw;
    });
    const chosen = rankedBlocks[0];
    const chosenDef = defByName.get(chosen.blockName);
    if (!chosenDef) continue;

    // 该板块全部成分股按当下涨幅降序排名（同涨幅按代码升序）
    const rows = [];
    for (const code of chosenDef.codes) {
      if (EXCLUDED_CODES.has(code)) continue;
      const p = pointAt(seriesCache.get(code), minute);
      if (!p || !(p.px > 0)) continue;
      rows.push({
        code,
        name: chosenDef.codeNames.get(code) || code,
        pct: p.pct,
        px: p.px,
      });
    }
    rows.sort((a, b) => (b.pct - a.pct) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    // 选股（2026-12-29 用户调整）：买入该板块内当下涨幅最大的个股；若已涨停则向后依次顺延
    const skippedLimitUp = [];
    let pick = null;
    for (let i = 0; i < rows.length; i += 1) {
      const cand = rows[i];
      if (isLimitUpAtBuy(cand.code, cand.pct)) {
        skippedLimitUp.push({ ...cand, rank: i + 1 });
        continue;
      }
      pick = { ...cand, rank: i + 1 };
      break;
    }
    if (!pick) continue;
    events.set(minute, {
      minute,
      fundDelta,
      climaxBlocks: rankedBlocks,
      chosenBlock: {
        blockName: chosen.blockName,
        avgChange: chosen.avgChange,
        prevAvgChange: chosen.prevAvgChange,
        avgDelta: chosen.avgDelta,
        avgDeltaRaw: chosen.avgDeltaRaw,
      },
      rows,
      pick,
      skippedLimitUp,
    });
  }
  return events;
};

// 把非自选股（板块成分股）注入当日回放桶：分时/均线/近三日抗分歧/买入日最低价，
// 使 replayStocks 与通用卖点诊断（依赖 bucket.stockChanges）可用
const injectStockIntoDay = async (campData, dateStr, code, name, injectedSet) => {
  if (!code || injectedSet.has(code)) return;
  injectedSet.add(code);
  let synth = null;
  try {
    synth = await buildKeyBlockSyntheticDay(code, name, dateStr);
  } catch (e) { synth = null; }
  if (!synth) return;
  for (const bucket of campData.timeBuckets || []) {
    const minute = Number(bucket.minute);
    if (!Number.isFinite(minute)) continue;
    if (!Array.isArray(bucket.stockChanges)) bucket.stockChanges = [];
    if (bucket.stockChanges.some((s) => s && s.code === code)) continue;
    const entry = buildKeyBlockSyntheticBucketEntry(code, name, synth.sortedPoints, synth.maInfo, synth.r3d, minute);
    if (entry) bucket.stockChanges.push(entry);
  }
  campData.dailyLowByCode = campData.dailyLowByCode || {};
  campData.dailyLowByCode[code] = synth.maInfo.dailyLowMap || {};
};

// 板块集体高潮-搭配资金 的买入条件明细
const buildFundBuyChecks = ({ event, pick }) => [
  {
    id: 'bcf_fund_gate',
    title: `资金门禁：上一个 5 分钟大盘资金净流入 ≥ ${FUND_INFLOW_5MIN_MIN} 亿`,
    passed: true,
    value: `上一个 5 分钟主力资金净流入 ${fundText(event.fundDelta)}（≥ ${FUND_INFLOW_5MIN_MIN} 亿）`,
    reason: '大盘主力资金累计净流入（训练营回放桶 fundFlow）当前桶 − 上一个 5 分钟桶 ≥ 10 亿才允许买入，确保大盘资金刚出现大幅净流入',
  },
  {
    id: 'bcf_block_climax',
    title: '买点前置：重点板块处于板块高潮（判定方法与盯盘页重点板块一致）',
    passed: true,
    value: event.climaxBlocks.map((b) => `${b.blockName}（均涨 ${gainText(b.avgChange)}，有效 ${b.stockCount} 只，>8% ${b.over8Count} 只，>5% ${b.over5Count} 只，>11% ${b.over11Count} 只）`).join('；'),
    reason: '重点板块清单 = data/key_blocks.json（盯盘页重点板块同源）；高潮判定复用 block.js evaluateBlockClimax：板块内有效个股 ≥ 5、涨幅 > 8% 个股 ≥ 2、涨幅 > 5% 个股 ≥ 4、涨幅 > 11% 个股 ≥ 1、板块平均涨幅 ≥ 3%（五项同时满足）',
  },
  {
    id: 'bcf_block_resonance',
    title: '选板块：高潮重点板块中「上一个 5 分钟板块平均涨幅最多」的板块',
    passed: true,
    value: `${event.chosenBlock.blockName}（当前均涨 ${gainText(event.chosenBlock.avgChange)}，上一个 5 分钟均涨 ${gainText(event.chosenBlock.prevAvgChange)}，5 分钟均涨变化 ${gainText(event.chosenBlock.avgDelta)}）`,
    reason: '在命中高潮的重点板块中，按「当前板块平均涨幅 − 上一个 5 分钟桶板块平均涨幅」降序取第一名，即大盘资金刚开始大幅净流入时与大盘共振最强的板块',
  },
  {
    id: 'bcf_pick_top',
    title: '选股：所选板块成分股中当下涨幅最大的个股（已涨停则向后依次顺延）',
    passed: true,
    value: `${pick.name}（${pick.code}）当下涨幅 ${gainText(pick.pct)}，排名第 ${pick.rank} / 共 ${event.rows.length} 只有效成分股`
      + `；前 5 名：${event.rows.slice(0, 5).map((r, i) => `第${i + 1}名 ${r.name}(${gainText(r.pct)})`).join('、')}`
      + (event.skippedLimitUp.length > 0 ? `；涨停顺延 ${event.skippedLimitUp.map((x) => `第${x.rank}名 ${x.name}(${gainText(x.pct)})`).join('、')}` : ''),
    reason: '所选板块全部成分股（constant/block_code.js）按当下 1 分钟分时涨幅（较昨收）降序排名，买入排名第 1 的个股；若已涨停（主板 > 9.5%、创业/科创板 > 19%）买不进，则向后依次顺延至下一名未涨停者',
  },
  {
    id: 'bcf_buy_time',
    title: '买点时段：10:20 – 14:30（10:20 之后）',
    passed: true,
    value: `成交分钟 ${fmtMinute(pick.buyMinuteText || event.minute)}`,
    reason: '2026-12-29 用户要求：买入时机放在 10:20 之后，14:30 之后尾盘不再追买',
  },
  {
    id: 'bcf_position',
    title: '仓位：全仓直接买入，单持仓',
    passed: true,
    value: `成交价 ${Number(pick.px).toFixed(2)}，仓位 100%`,
    reason: '每次买入均全仓（权重 1），同一时间最多持有 1 只；当日卖出后仍可继续买入，但同一只股票当日不重复买',
  },
];

const buildBuyChecks = ({ climaxBlocks, pick, bandCandidates, skippedLimitUp }) => [
  {
    id: 'bc5_block_climax',
    title: '买点前置：重点板块处于板块高潮（判定方法与盯盘页重点板块一致）',
    passed: true,
    value: climaxBlocks.map((b) => `${b.blockName}（均涨 ${gainText(b.avgChange)}，有效 ${b.stockCount} 只，>8% ${b.over8Count} 只，>5% ${b.over5Count} 只，>11% ${b.over11Count} 只）`).join('；'),
    reason: '重点板块清单 = data/key_blocks.json（盯盘页重点板块同源）；高潮判定复用 block.js evaluateBlockClimax：板块内有效个股 ≥ 5、涨幅 > 8% 个股 ≥ 2、涨幅 > 5% 个股 ≥ 4、涨幅 > 11% 个股 ≥ 1、板块平均涨幅 ≥ 3%（五项同时满足）',
  },
  {
    id: 'bc5_pick_band',
    title: `选股：高潮重点板块中当下涨幅 ${PICK_BAND_MIN_PCT}% – ${PICK_BAND_MAX_PCT}% 涨幅最大者`,
    passed: true,
    value: `${pick.name}（${pick.blockName}）当下涨幅 ${gainText(pick.pct)}`
      + (bandCandidates.length > 1 ? `；同区间候选 ${bandCandidates.filter((c) => c.code !== pick.code).map((c) => `${c.name}(${gainText(c.pct)})`).join('、')}` : ''),
    reason: `在命中高潮的重点板块（${climaxBlocks.map((b) => b.blockName).join('、')}）成分股中，取当下涨幅落在 ${PICK_BAND_MIN_PCT}% – ${PICK_BAND_MAX_PCT}% 区间内涨幅最大的个股买入（同区间取涨幅最大者）；候选须在当日回放桶内（自选股口径，均线/抗分歧等通用卖点依赖回放数据）`,
  },
  {
    id: 'bc5_buy_time',
    title: `买点时段：${fmtMinute(BUY_TIME_MIN_MINUTE)} – ${fmtMinute(BUY_TIME_MAX_MINUTE)}（10:30 之后）`,
    passed: true,
    value: `成交分钟 ${pick.buyMinuteText}`,
    reason: '2026-12-25 用户要求「10:30 之后看哪些重点板块是高潮的」：10:30 之前的高潮不参与，14:30 之后尾盘不再追买',
  },
  {
    id: 'bc5_limit_up',
    title: '涨停过滤：买入时未涨停（涨停价买不进，顺延下一档涨幅）',
    passed: true,
    value: `买入时涨幅 ${gainText(pick.pct)} 未达涨停阈值`
      + (skippedLimitUp.length > 0 ? `；涨停顺延 ${skippedLimitUp.map((x) => `${x.name}(${gainText(x.pct)})`).join('、')}` : ''),
    reason: '买入时已涨停（主板涨幅 > 9.5%、创业/科创板 > 19%）的候选买不进，顺延到区间内下一档涨幅个股',
  },
  {
    id: 'bc5_position',
    title: '仓位：全仓直接买入，单持仓',
    passed: true,
    value: `成交价 ${Number(pick.px).toFixed(2)}，仓位 100%`,
    reason: '每次买入均全仓（权重 1），同一时间最多持有 1 只；当日卖出后仍可继续买入，但同一只股票当日不重复买',
  },
];

const runBlockClimax5Backtest = async (startDate, endDate, strategyId, onProgress) => {
  const strategy = STRATEGIES[strategyId];
  if (!strategy || strategy.blockClimax5Mode !== true) {
    return { success: false, message: `未知「板块集体高潮5%」策略: ${strategyId}` };
  }
  const isFundMode = strategy.blockClimaxFundMode === true;
  const { defs, keyBlockCodes, codeBlockNames } = buildKeyBlockIndex();
  if (defs.length === 0) {
    return { success: false, message: '重点板块清单为空（data/key_blocks.json）或板块成分股缺失，无法回测' };
  }

  const allDates = getTrainingCampDates();
  const rangeDates = allDates.filter((d) => d >= startDate && d <= endDate).sort();
  const total = rangeDates.length;
  if (total === 0) return { success: false, message: '所选日期范围内无可回测交易日' };

  const positions = [];  // 全仓单持仓（同一时间最多 1 只）
  const trades = [];     // 卖点 hook 记账
  const skippedDates = [];
  const seenStocks = new Map();
  const dailyInfos = new Map(); // dateStr -> Map<code, { closePx, changePct }>

  for (let di = 0; di < total; di += 1) {
    const dateStr = rangeDates[di];
    const dateDisplay = `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}`;
    const dateNum = parseInt(dateStr, 10);
    if (onProgress) onProgress({ current: di + 1, total, date: dateStr, status: 'loading' });

    let campData;
    try {
      campData = await loadTrainingCampData(dateStr, { allowMissingFund: true });
    } catch (e) {
      skippedDates.push({ date: dateStr, message: e.message || '加载失败' });
      continue;
    }
    if (!campData || campData.success === false) {
      skippedDates.push({ date: dateStr, message: campData?.message || '无回放数据' });
      continue;
    }
    const timeBuckets = campData.timeBuckets || [];
    if (timeBuckets.length === 0) {
      skippedDates.push({ date: dateStr, message: '无时间桶数据' });
      continue;
    }

    // 竞价开盘 9:30 科技情绪门禁（2026-12-25 用户要求）：9:30 桶科技情绪指数 ≥ 30 → 当日跳过不买（卖出不受影响）
    const openTechEmotion930 = readOpenTechEmotion930(timeBuckets);
    const techEmoGateBlocked = openTechEmotion930 != null && openTechEmotion930 >= BUY_OPEN_TECH_EMO_MAX;

    // 当日可交易的重点板块成分股（须在当日回放桶内：均线/抗分歧等通用卖点依赖回放数据；
    // 且通过自选股时点门禁，避免后加自选股污染历史回测）
    const dayPool = new Map(); // code -> { name, lastPct }
    for (const bucket of timeBuckets) {
      const minute = Number(bucket.minute);
      for (const sc of bucket.stockChanges || []) {
        if (!sc || !sc.code || EXCLUDED_CODES.has(sc.code)) continue;
        if (!codeBlockNames.has(sc.code)) continue;
        if (!passWatchlistGate(sc.code, dateStr, minute)) continue;
        if (!dayPool.has(sc.code)) dayPool.set(sc.code, { name: sc.name || sc.code, lastPct: null });
        if (sc.changePct != null) dayPool.get(sc.code).lastPct = Number(sc.changePct);
      }
    }
    for (const [code, info] of dayPool) {
      if (!seenStocks.has(code)) seenStocks.set(code, { code, name: info.name });
    }

    if (onProgress) onProgress({ current: di + 1, total, date: dateStr, status: 'running' });

    // 当日重点板块成分股 1 分钟分时（高潮判定用，板块平均涨幅/个股涨幅现算）
    const seriesCache = await loadDaySeries(keyBlockCodes, dateNum);

    // 板块集体高潮-搭配资金（2026-12-29 用户新增）：先按 5 分钟桶预计算当日全部买点事件；
    // 选中个股可能不在自选股回放桶内 → 注入当日回放数据（分时/均线/抗分歧），保证卖点诊断可用
    let fundEvents = new Map();
    if (isFundMode) {
      fundEvents = computeFundBuyEvents({ timeBuckets, defs, seriesCache, strategy });
      for (const ev of fundEvents.values()) {
        if (!seenStocks.has(ev.pick.code)) seenStocks.set(ev.pick.code, { code: ev.pick.code, name: ev.pick.name });
      }
      const injectedSet = new Set();
      for (const pos of positions) {
        if (!dayPool.has(pos.code)) await injectStockIntoDay(campData, dateStr, pos.code, pos.stockName, injectedSet);
      }
      for (const ev of fundEvents.values()) {
        if (!dayPool.has(ev.pick.code)) await injectStockIntoDay(campData, dateStr, ev.pick.code, ev.pick.name, injectedSet);
      }
    }

    dailyInfos.set(dateStr, extractDailyInfo(campData, dateStr));
    const replayStocks = await buildReplayStocksWithTline(campData, dateStr);

    // 隔夜持仓：判定「买入当日是否被套住 + 次日是否竞价低开」（只在其后第一个交易日判定一次）
    for (const pos of positions) {
      if (pos.trapChecked || pos.buyDate >= dateStr) continue;
      pos.trapChecked = true;
      const buyClose = pos.buyDayClose != null ? Number(pos.buyDayClose) : null;
      const pts = seriesCache.get(pos.code);
      const todayOpen = pts && pts.length > 0 ? pts[0].px : null; // 当日首分钟价 = 竞价开盘价
      pos.trappedOnBuyDay = buyClose != null && pos.buyPrice > 0 && buyClose < pos.buyPrice;
      pos.nextOpen = todayOpen;
      if (pos.trappedOnBuyDay && todayOpen != null && buyClose != null && todayOpen < buyClose) {
        pos.hold950Date = dateStr; // 被套且次日竞价低开 → 当日 09:50 卖出（09:30 – 09:50 不参与其它卖点）
      }
    }

    const tradedToday = new Set();

    for (let bi = 0; bi < timeBuckets.length; bi += 1) {
      const bucket = timeBuckets[bi];
      const minute = Number(bucket.minute);
      const bucketStockMap = new Map();
      for (const sc of bucket.stockChanges || []) {
        if (sc && sc.code) bucketStockMap.set(sc.code, sc);
      }

      // ---- 卖出 ----
      // ① 被套 + 次日竞价低开：09:50 之前一律持有（给早盘自救留时间），到 09:50 当桶按分时价卖出
      // ② 其余沿用冰点反弹口径（通用 7 条件卖点 + 盘中大跌强卖 -5%，costLinePct=2 跌破成本线 -2% 即卖；
      //    已禁用「连续三日抗分歧弱势」「科技板块情绪退潮」）
      if (positions.length > 0) {
        const tradesBefore = trades.length;
        if (Number.isFinite(minute) && minute >= SELL_950_MINUTE) {
          const sell950 = positions.filter((p) => p.hold950Date === dateStr);
          if (sell950.length > 0) {
            for (const pos of sell950) {
              const sc = bucketStockMap.get(pos.code);
              const pt = pointAt(seriesCache.get(pos.code), minute);
              const sellPrice = sc && Number(sc.lastPx) > 0 ? Number(sc.lastPx) : (pt ? pt.px : null);
              if (!(sellPrice > 0)) continue; // 该桶无价：留到下一桶
              const px = round2(sellPrice);
              const rawReturnRate = pos.buyPrice > 0 ? round2(((px - pos.buyPrice) / pos.buyPrice) * 100) : null;
              trades.push({
                seq: trades.length + 1,
                metric: pos.metric,
                code: pos.code,
                stockName: pos.stockName,
                buyDate: pos.buyDate,
                buyDateDisplay: pos.buyDateDisplay,
                buyTime: pos.buyTime,
                buyPrice: pos.buyPrice,
                buyChange: pos.buyChange,
                buyReason: pos.buyReason,
                buyChecks: pos.buyChecks,
                sellDate: dateStr,
                sellDateDisplay: dateDisplay,
                sellTime: fmtMinute(minute),
                sellPrice: px,
                sellChange: sc && sc.changePct != null ? round2(sc.changePct) : (pt ? round2(pt.pct) : null),
                sellReason: `买入当日被套住（买入日 ${pos.buyDateDisplay} 收盘价 ${Number(pos.buyDayClose).toFixed(2)} < 买入价 ${pos.buyPrice.toFixed(2)}）`
                  + `且次日竞价低开（开盘价 ${pos.nextOpen != null ? Number(pos.nextOpen).toFixed(2) : '--'} < 买入日收盘价 ${Number(pos.buyDayClose).toFixed(2)}）`
                  + `，按策略于次日 ${fmtMinute(SELL_950_MINUTE)} 卖出`,
                returnRate: rawReturnRate,
              });
              const idx = positions.indexOf(pos);
              if (idx >= 0) positions.splice(idx, 1);
            }
          }
        }
        // 通用卖点（被套 + 次日低开的持仓在 09:50 前不参与其它卖点）
        const running = positions.filter((p) => !(p.hold950Date === dateStr && minute < SELL_950_MINUTE));
        if (running.length > 0) {
          await generalSellPositions({ positions: running, strategy, bi, replayStocks, timeBuckets, dateStr, dateDisplay, singleTrades: trades });
          // running 中已卖出的条目被 hook 就地移除：以 running 的剩余成员重建 positions
          const keep = new Set(running);
          for (const p of positions.slice()) {
            if (p.hold950Date === dateStr && minute < SELL_950_MINUTE) continue; // 09:50 前持有的被套仓
            if (!keep.has(p)) positions.splice(positions.indexOf(p), 1);
          }
        }
        // 当日卖出的持仓当日不再重复买入（含 09:50 卖出与通用卖点卖出）
        for (let ti = tradesBefore; ti < trades.length; ti += 1) {
          const t = trades[ti];
          if (t && t.sellDate === dateStr) tradedToday.add(t.code);
        }
      }

      // ---- 买入 ----
      if (positions.length > 0) continue;
      if (isFundMode) {
        // 板块集体高潮-搭配资金：按预计算的 5 分钟桶买点事件执行
        if (techEmoGateBlocked) continue;
        const ev = fundEvents.get(minute);
        if (!ev) continue;
        const pick = ev.pick;
        if (tradedToday.has(pick.code)) continue;
        const buyMinuteText = fmtMinute(minute);
        const pos = {
          code: pick.code,
          stockName: pick.name,
          buyDate: dateStr,
          buyDateDisplay: dateDisplay,
          buyTime: buyMinuteText,
          buyPrice: round2(pick.px),
          buyChange: round2(pick.pct),
          metric: round2(pick.pct),
          weight: 1,
          buyInfo: {
            blockNames: ev.chosenBlock.blockName,
            climaxBlocks: ev.climaxBlocks,
            chosenBlock: ev.chosenBlock,
            fundDelta: ev.fundDelta,
            rankedRows: ev.rows.slice(0, 10).map((r, i) => ({
              rank: i + 1, code: r.code, name: r.name, pct: round2(r.pct),
            })),
            skippedLimitUp: ev.skippedLimitUp,
          },
          buyReason: `上一个 5 分钟大盘主力资金净流入 ${fundText(ev.fundDelta)}（≥ ${FUND_INFLOW_5MIN_MIN} 亿）；`
            + `重点板块 ${ev.climaxBlocks.map((b) => `${b.blockName}(均涨${gainText(b.avgChange)}，>8% ${b.over8Count}只，>5% ${b.over5Count}只，>11% ${b.over11Count}只)`).join('、')} 处于板块高潮`
            + `（判定与盯盘页重点板块一致），其中 ${ev.chosenBlock.blockName} 上一个 5 分钟板块平均涨幅最多`
            + `（当前均涨 ${gainText(ev.chosenBlock.avgChange)}，上一个 5 分钟均涨 ${gainText(ev.chosenBlock.prevAvgChange)}，5 分钟均涨变化 ${gainText(ev.chosenBlock.avgDelta)}）；`
            + `${buyMinuteText} 买入该板块涨幅排名第 ${pick.rank} 的 ${pick.name}（当下涨幅 ${gainText(pick.pct)}）`
            + `，按该分钟分时价 ${round2(pick.px).toFixed(2)} 全仓买入`
            + `${ev.skippedLimitUp.length > 0 ? `；涨停买不进顺延 ${ev.skippedLimitUp.map((x) => `${x.name}(${gainText(x.pct)})`).join('、')}` : ''}`
            + `；卖点规则与「板块集体高潮5%」一致`,
        };
        pos.buyChecks = buildFundBuyChecks({ event: ev, pick: { ...pick, buyMinuteText } });
        positions.push(pos);
        tradedToday.add(pick.code);
        continue;
      }
      if (!Number.isFinite(minute) || minute < BUY_TIME_MIN_MINUTE || minute > BUY_TIME_MAX_MINUTE) continue;
      if (dayPool.size === 0) continue;
      if (techEmoGateBlocked) continue; // 竞价 9:30 科技情绪 ≥ 30：当日跳过不买（2026-12-25 用户要求）

      const climaxBlocks = evaluateDayClimaxAt(defs, seriesCache, minute);
      if (climaxBlocks.length === 0) continue;
      const climaxNames = new Set(climaxBlocks.map((b) => b.blockName));

      // 命中高潮的重点板块成分股中，取当下涨幅落在 [5%, 8%] 且最大者
      const bandCandidates = [];
      for (const [code, info] of dayPool) {
        if (tradedToday.has(code)) continue;
        const names = codeBlockNames.get(code) || [];
        if (!names.some((n) => climaxNames.has(n))) continue;
        const sc = bucketStockMap.get(code);
        if (!sc || sc.changePct == null || sc.lastPx == null) continue;
        const pct = Number(sc.changePct);
        if (!Number.isFinite(pct) || pct < PICK_BAND_MIN_PCT || pct > PICK_BAND_MAX_PCT) continue;
        bandCandidates.push({ code, name: info.name, pct, px: Number(sc.lastPx), blockName: names.find((n) => climaxNames.has(n)) });
      }
      if (bandCandidates.length === 0) continue;
      bandCandidates.sort((a, b) => b.pct - a.pct);
      const skippedLimitUp = [];
      let pick = null;
      for (const cand of bandCandidates) {
        if (isLimitUpAtBuy(cand.code, cand.pct)) { skippedLimitUp.push(cand); continue; }
        pick = cand;
        break;
      }
      if (!pick) continue;

      const buyMinuteText = fmtMinute(minute);
      const buyInfo = {
        blockNames: pick.blockName,
        climaxBlocks,
        bandCandidates: bandCandidates.map((c) => ({ code: c.code, name: c.name, pct: round2(c.pct) })),
        skippedLimitUp,
      };
      const pos = {
        code: pick.code,
        stockName: pick.name,
        buyDate: dateStr,
        buyDateDisplay: dateDisplay,
        buyTime: buyMinuteText,
        buyPrice: round2(pick.px),
        buyChange: round2(pick.pct),
        metric: round2(pick.pct),
        weight: 1,
        buyInfo,
        buyReason: `重点板块 ${climaxBlocks.map((b) => `${b.blockName}(均涨${gainText(b.avgChange)}，>8% ${b.over8Count}只，>5% ${b.over5Count}只，>11% ${b.over11Count}只)`).join('、')} 处于板块高潮`
          + `（判定与盯盘页重点板块一致），${buyMinuteText} 买入其中当下涨幅 ${gainText(pick.pct)} 最高的 ${pick.name}（${PICK_BAND_MIN_PCT}% – ${PICK_BAND_MAX_PCT}% 涨幅区间，所属板块 ${pick.blockName}）`
          + `，按该 5 分钟桶分时价 ${round2(pick.px).toFixed(2)} 全仓买入`
          + `${skippedLimitUp.length > 0 ? `；涨停买不进顺延 ${skippedLimitUp.map((x) => x.name).join('、')}` : ''}`
          + `；卖点与「冰点反弹-率先冲击5%」一致（差异：买入当日被套住且次日竞价低开 → 次日 09:50 卖出）`,
      };
      pos.buyChecks = buildBuyChecks({
        climaxBlocks,
        pick: { ...pick, buyMinuteText },
        bandCandidates,
        skippedLimitUp,
      });
      positions.push(pos);
      tradedToday.add(pick.code);
    }

    // 收盘卖出（2026-12-25 用户要求新增）：连续两个交易日跌幅相加超过 -5% → 第二日（当日）收盘卖出
    // 口径：昨日 EOD 涨幅 + 当日 EOD 涨幅均为下跌且相加 < -5%；持仓须在前一日已建仓（两日均在持仓期内）；
    // 按当日收盘价成交，卖出时间标注 15:00 收盘
    if (di > 0 && positions.length > 0) {
      const prevDateStr = rangeDates[di - 1];
      const prevDateDisplay = `${prevDateStr.substring(0, 4)}-${prevDateStr.substring(4, 6)}-${prevDateStr.substring(6, 8)}`;
      const todayEod = dailyInfos.get(dateStr);
      const prevEod = dailyInfos.get(prevDateStr);
      for (const pos of positions.slice()) {
        if (pos.buyDate > prevDateStr) continue; // 前一日尚未持仓：不构成「连续两天持仓期跌幅」
        const pctToday = todayEod?.get(pos.code)?.changePct;
        const pctPrev = prevEod?.get(pos.code)?.changePct;
        if (pctToday == null || !Number.isFinite(Number(pctToday))
          || pctPrev == null || !Number.isFinite(Number(pctPrev))) continue;
        if (!(Number(pctToday) < 0 && Number(pctPrev) < 0)) continue; // 须连续两日均为下跌
        const twoDaySum = round2(Number(pctToday) + Number(pctPrev));
        if (!(twoDaySum < -5)) continue; // 两日跌幅相加超过 -5%
        let closePx = todayEod?.get(pos.code)?.closePx;
        if (!(closePx > 0)) {
          const pt = pointAt(seriesCache.get(pos.code), 2400);
          if (pt) closePx = pt.px;
        }
        if (!(closePx > 0)) continue;
        const px = round2(Number(closePx));
        const rawReturnRate = pos.buyPrice > 0 ? round2(((px - pos.buyPrice) / pos.buyPrice) * 100) : null;
        trades.push({
          seq: trades.length + 1,
          metric: pos.metric,
          code: pos.code,
          stockName: pos.stockName,
          buyDate: pos.buyDate,
          buyDateDisplay: pos.buyDateDisplay,
          buyTime: pos.buyTime,
          buyPrice: pos.buyPrice,
          buyChange: pos.buyChange,
          buyReason: pos.buyReason,
          buyChecks: pos.buyChecks,
          sellDate: dateStr,
          sellDateDisplay: dateDisplay,
          sellTime: '15:00',
          sellPrice: px,
          sellChange: round2(Number(pctToday)),
          sellReason: `连续两个交易日跌幅相加 ${gainText(twoDaySum)}，超过 -5%（${prevDateDisplay} ${gainText(Number(pctPrev))} + 当日 ${gainText(Number(pctToday))}），按策略于当日收盘（15:00）卖出`,
          returnRate: rawReturnRate,
        });
        const idx = positions.indexOf(pos);
        if (idx >= 0) positions.splice(idx, 1);
      }
    }

    // 当日收盘后登记持仓的买入日收盘价（次日判定「被套 + 竞价低开」用）
    for (const pos of positions) {
      if (pos.buyDate !== dateStr) continue;
      const eod = dailyInfos.get(dateStr)?.get(pos.code);
      let closePx = eod && eod.closePx != null && eod.closePx > 0 ? Number(eod.closePx) : null;
      if (closePx == null) {
        const pt = pointAt(seriesCache.get(pos.code), 2400);
        if (pt) closePx = pt.px;
      }
      pos.buyDayClose = closePx != null ? round2(closePx) : null;
    }
  }

  // ---- 组装结果 ----
  const currentHoldings = [];
  for (const pos of positions) {
    const h = { ...pos };
    let closePx = null;
    for (let i = rangeDates.length - 1; i >= 0; i -= 1) {
      const info = dailyInfos.get(rangeDates[i])?.get(pos.code);
      if (info && info.closePx != null && info.closePx > 0) { closePx = info.closePx; break; }
    }
    h.buyReturn = closePx != null && pos.buyPrice > 0
      ? round2(((closePx - pos.buyPrice) / pos.buyPrice) * 100)
      : null;
    h.rawBuyReturn = h.buyReturn;
    currentHoldings.push(h);
  }

  // 全仓单持仓：逐笔复利即等价账户口径；期末持仓按最近收盘价估算浮盈一并折算
  const overallReturn = (() => {
    let acc = 1;
    for (const t of trades) {
      if (t.returnRate != null && Number.isFinite(t.returnRate)) acc *= 1 + t.returnRate / 100;
    }
    for (const h of currentHoldings) acc *= 1 + (h.buyReturn || 0) / 100;
    return round2((acc - 1) * 100);
  })();

  const validTrades = trades.filter((t) => t.returnRate != null && Number.isFinite(t.returnRate));
  const winCount = validTrades.filter((t) => t.returnRate > 0).length;
  await attachBuyDayReturn(trades);
  if (currentHoldings.length > 0) await attachBuyDayReturn(currentHoldings);

  return {
    success: true,
    type: 'single',
    strategy: { id: strategy.id, name: strategy.name, desc: strategy.desc },
    range: { startDate, endDate },
    skippedDates,
    seenStocks: Array.from(seenStocks.values()),
    trades: sortTradesByBuyTime(trades),
    currentHolding: currentHoldings[0] || null,
    currentHoldings,
    summary: {
      tradeCount: trades.length,
      winCount,
      winRate: validTrades.length > 0 ? round2((winCount / validTrades.length) * 100) : null,
      ...calcDrawdownStats(validTrades),
      overallReturn,
      holding: currentHoldings.length > 0,
    },
  };
};

// 线上实时分时加载（2026-12-25 用户要求）：与回测 loadDaySeries 的 pts 转换口径一致，差异仅在
// strict=true 时走 loadTlinePoints { strict: true } —— 线上无缓存实时拉，保证高潮判定/选股用最新 1 分钟分时
const loadDaySeriesStrict = async (codes, dateNum) => {
  const map = new Map(); // code -> [{ minute, px, pct }]
  await batchParallel(codes, async (code) => {
    try {
      const t = await loadTlinePoints(code, dateNum, { strict: true });
      const preclose = t?.preclose;
      if (!(preclose > 0) || !Array.isArray(t?.points) || t.points.length === 0) return;
      const points = t.points
        .filter((p) => p && p.minute != null && p.lastPx > 0)
        .map((p) => {
          const px = parseFloat(p.lastPx);
          const minute = parseInt(p.minute, 10);
          return { minute, px, pct: ((px - preclose) / preclose) * 100 };
        })
        .filter((p) => Number.isFinite(p.minute) && p.px > 0)
        .sort((a, b) => a.minute - b.minute);
      if (points.length > 0) map.set(code, points);
    } catch (e) { /* 分时缺失按无行情处理 */ }
  }, 10);
  return map;
};

// ============================================================
// 线上实时买点信号（2026-12-25 用户要求：把回测当日买点事件判定搬到线上实时诊断）
// 逻辑与 runBlockClimax5Backtest 当日买入部分完全同口径：
//   重点板块（data/key_blocks.json，与盯盘页「重点板块」同一份清单）→ 当前分钟按 1 分钟分时
//   现算成分股涨幅与板块平均涨幅 → evaluateBlockClimax 判定高潮（与盯盘页完全一致）
//   → 命中高潮的重点板块成分 ∩ 当日回放桶（自选股口径 + 自选股时点门禁）中当下涨幅 [5%, 8%]
//   的涨幅最大个股（涨停买不进顺延下一档涨幅；excludeCodes 中的候选顺延）→ dayEvent。
// 返回 climaxBlocks（当前高潮板块明细）与 candidates（5%–8% 区间候选，高潮与否均展示、标 inClimax），
// 与冰点反弹「候选列表与门禁解耦」同思路。minute（HHMM）缺省时取最后一个回放桶。
// 无并发保护（调用方负责）；不做任何通知/推送，仅返回判定结果。
// ============================================================
const getBlockClimax5BuySignal = async ({ dateStr, minute = null, excludeCodes = [], strict = true, noCache = false } = {}) => {
  const strategy = STRATEGIES['block_climax_5'];
  if (!strategy || strategy.blockClimax5Mode !== true) {
    return { success: false, message: '未知「板块集体高潮5%」策略' };
  }
  const { defs, keyBlockCodes, codeBlockNames } = buildKeyBlockIndex();
  if (defs.length === 0) {
    return { success: false, message: '重点板块清单为空（data/key_blocks.json）或板块成分股缺失' };
  }
  const excludeSet = new Set((Array.isArray(excludeCodes) ? excludeCodes : []).map((c) => String(c)));
  const dateNum = parseInt(String(dateStr), 10);

  // noCache（2026-12-26 用户新增「模式诊断」手动即时重算）：无缓存纯实时——
  // 回放数据（候选池/分时桶）全部重新在线拉取；重点板块 1 分钟分时强制走 strict 无缓存实时路径
  const effectiveStrict = strict === true || noCache === true;
  let campData;
  try {
    campData = await loadTrainingCampData(String(dateStr), { allowMissingFund: true, noCache });
  } catch (e) {
    return { success: false, message: e.message || '加载当日回放数据失败' };
  }
  if (!campData || campData.success === false) {
    return { success: false, message: (campData && campData.message) || '无当日回放数据' };
  }
  const timeBuckets = campData.timeBuckets || [];
  if (timeBuckets.length === 0) return { success: false, message: '无时间桶数据' };

  // 当日可交易的重点板块成分股（须在当日回放桶内：均线/抗分歧等通用卖点依赖回放数据；
  // 且通过自选股时点门禁，避免后加自选股污染判定）——与回测 dayPool 完全同口径
  const dayPool = new Map(); // code -> { name, lastPct }
  for (const bucket of timeBuckets) {
    const bMinute = Number(bucket.minute);
    for (const sc of bucket.stockChanges || []) {
      if (!sc || !sc.code || EXCLUDED_CODES.has(sc.code)) continue;
      if (!codeBlockNames.has(sc.code)) continue;
      if (!passWatchlistGate(sc.code, dateStr, bMinute)) continue;
      if (!dayPool.has(sc.code)) dayPool.set(sc.code, { name: sc.name || sc.code, lastPct: null });
      if (sc.changePct != null) dayPool.get(sc.code).lastPct = Number(sc.changePct);
    }
  }

  // 判定桶：传入 minute（HHMM）时取「最后一个 ≤ minute 的回放桶」（已收盘桶，与 5 分钟桶诊断口径一致）；
  // 否则取最后一个桶
  const closedBuckets = timeBuckets
    .filter((b) => Number.isFinite(Number(b.minute)) && (minute == null || Number(b.minute) <= Number(minute)))
    .sort((a, b) => Number(a.minute) - Number(b.minute));
  const evalBucket = closedBuckets[closedBuckets.length - 1] || null;
  const evalMinute = evalBucket ? Number(evalBucket.minute) : null;
  const inBuyWindow = evalMinute != null && evalMinute >= BUY_TIME_MIN_MINUTE && evalMinute <= BUY_TIME_MAX_MINUTE;

  // 竞价开盘 9:30 科技情绪门禁（2026-12-25 用户要求）：9:30 桶科技情绪指数 ≥ 30 → 当日不产生买点
  //（候选照常展示便于观察；情绪数据缺失时不拦截）
  const openTechEmotion930 = readOpenTechEmotion930(timeBuckets);
  const techEmoGateBlocked = openTechEmotion930 != null && openTechEmotion930 >= BUY_OPEN_TECH_EMO_MAX;

  // 当前时点各重点板块高潮判定（strict=true 实时拉 1 分钟分时，板块平均涨幅按分时现算）
  let climaxBlocks = [];
  try {
    const series = !effectiveStrict
      ? await loadDaySeries(keyBlockCodes, dateNum)
      : await loadDaySeriesStrict(keyBlockCodes, dateNum);
    if (evalMinute != null) climaxBlocks = evaluateDayClimaxAt(defs, series, evalMinute);
  } catch (e) {
    return { success: false, message: `重点板块分时加载失败：${e.message}` };
  }

  const bucketStockMap = new Map();
  if (evalBucket) {
    for (const sc of evalBucket.stockChanges || []) {
      if (sc && sc.code) bucketStockMap.set(sc.code, sc);
    }
  }

  // 展示候选（与高潮解耦）：重点板块成分股中当下涨幅落在 [5%, 8%] 的全部个股，
  // 标记所属板块是否处于高潮（inClimax）；高潮命中与否均展示，前端可一直看到区间候选
  const climaxNames = new Set(climaxBlocks.map((b) => b.blockName));
  const bandCandidates = [];
  for (const [code, info] of dayPool) {
    const names = codeBlockNames.get(code) || [];
    const sc = bucketStockMap.get(code);
    if (!sc || sc.changePct == null || sc.lastPx == null) continue;
    const pct = Number(sc.changePct);
    if (!Number.isFinite(pct) || pct < PICK_BAND_MIN_PCT || pct > PICK_BAND_MAX_PCT) continue;
    bandCandidates.push({
      code,
      name: info.name,
      pct,
      px: Number(sc.lastPx),
      blockName: names.find((n) => climaxNames.has(n)) || names[0] || '',
      inClimax: names.some((n) => climaxNames.has(n)),
    });
  }
  bandCandidates.sort((a, b) => b.pct - a.pct);

  // 买点事件：高潮重点板块成分股中当下涨幅 [5%, 8%] 涨幅最大且未涨停者（excludeCodes 顺延；
  // 竞价 9:30 科技情绪 ≥ 30 时当日不产生买点）
  let dayEvent = null;
  const skippedLimitUp = [];
  if (inBuyWindow && climaxBlocks.length > 0 && !techEmoGateBlocked) {
    const buyCandidates = bandCandidates.filter((c) => c.inClimax && !excludeSet.has(String(c.code)));
    for (const cand of buyCandidates) {
      if (isLimitUpAtBuy(cand.code, cand.pct)) { skippedLimitUp.push(cand); continue; }
      dayEvent = { ...cand, event: { minute: evalMinute, px: cand.px, pct: cand.pct } };
      break;
    }
  }

  const candidates = bandCandidates.map((c) => ({
    code: c.code,
    name: c.name,
    pct: round2(c.pct),
    blockName: c.blockName,
    inClimax: c.inClimax,
    isBuy: dayEvent != null && dayEvent.code === c.code,
    ...(excludeSet.has(String(c.code)) ? { skipReason: '当日已推送过，跳过顺延' } : {}),
  }));

  return {
    success: true,
    dateStr: String(dateStr),
    minute: evalMinute,
    inBuyWindow,
    openTechEmotion: openTechEmotion930,
    techEmoGateBlocked,
    climaxBlocks,
    poolSize: dayPool.size,
    dayEvent: dayEvent
      ? {
        code: dayEvent.code,
        name: dayEvent.name,
        blockName: dayEvent.blockName,
        event: dayEvent.event,
      }
      : null,
    candidates,
    skippedLimitUp,
    checks: (dayEvent
      ? buildBuyChecks({
        climaxBlocks,
        pick: { ...dayEvent, buyMinuteText: fmtMinute(evalMinute) },
        bandCandidates,
        skippedLimitUp,
      })
      : []
    ).concat(techEmoGateBlocked ? [{
      id: 'bc5_tech_emo_gate',
      title: `竞价开盘 9:30 科技情绪指数 ≥ ${BUY_OPEN_TECH_EMO_MAX}，当日跳过不买（2026-12-25 用户要求）`,
      passed: false,
      value: `9:30 科技情绪指数 ${openTechEmotion930.toFixed(2)} ≥ ${BUY_OPEN_TECH_EMO_MAX}`,
      reason: '当日竞价开盘（9:30 桶）科技情绪指数 ≥ 30 视为情绪过热，全天不产生买点；候选仅展示，持仓卖出不受影响',
    }] : []),
  };
};

module.exports = { runBlockClimax5Backtest, getBlockClimax5BuySignal };
