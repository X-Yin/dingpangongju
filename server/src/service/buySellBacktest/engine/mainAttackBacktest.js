// ============================================================
// 主攻方向（2026-12-28 用户新增；仅回测；独立引擎）
//
// 核心逻辑：复用 test_data/zhugong.js 的 detectMainAttackEntries（5 分钟粒度主攻方向判读）：
//   输入全部取自当日训练营回放时间桶（timeBuckets）：
//     · indexSeries : [{ t, sz399006, sh000688 }]        ← bucket.indexTline.cyb / kcb 的 changePct
//     · sectorSeries: [{ t, blocks: { 板块名: avg } }]   ← bucket.blockRanking.all 的 avgChange
//     · fundFlow    : [{ t, cum }]                        ← bucket.fundFlow（主力资金累计净流入，亿）
//     · volume      : [{ t, cum }]                        ← bucket.volume（量能累计增量，亿）
//   函数输出 dayMode / firstEntry / secondEntry。
//
// 选股：每次触发（firstEntry / secondEntry）都在所选板块的全部成分股（constant/block_code.js）中，
//   按触发分钟 1 分钟分时涨幅（较昨收）降序排名，买入排名第 3 的个股，按该分钟分时价成交。
// 仓位：firstEntry 买半仓（权重 0.5）、secondEntry 买半仓（权重 0.5）；无 secondEntry 时当日只买半仓；
//   两笔各自独立持仓、各自按卖点卖出（同一时间最多两份半仓）。
//   · firstEntry 仅空仓时买入（已有隔夜持仓则跳过）；
//   · secondEntry 仅在该日 firstEntry 已买入（持有该日第一笔半仓）时加仓半仓。
// 卖点：与「冰点反弹-率先冲击5%」一致（generalSellPositions 通用 7 条件卖点 + 盘中大跌 -7% 强卖；
//   strategy.costLinePct = 0 低于成本价即卖、disableCostLineSelfRescue 禁用竞价低开自救窗口；T+1 才可卖）。
// 非自选股（板块成分股但不在当日回放桶内）买入/持有期间，用 keyBlockSynthetic 注入当日回放桶
//   （分时/均线/近三日抗分歧/买入日最低价），保证通用卖点诊断可用。
// ============================================================
const { STRATEGIES } = require('../strategies/registry');
const { getTrainingCampDates, loadTrainingCampData, batchParallel, getSingleStockTlineDataByDate } = require('../deps');
const { getTlineDayBundleEntryByCode } = require('../../stock');
const { buildReplayStocksWithTline, extractDailyInfo } = require('./replayData');
const { generalSellPositions } = require('./sellHooks/generalSell');
const { EXCLUDED_CODES } = require('../constants');
const { attachBuyDayReturn, calcDrawdownStats, sortTradesByBuyTime } = require('../utils/tradeStats');
const { round2 } = require('./extremeWinScores');
const { computeTwoBuyAccountReturn, TWO_BUY_LEG_WEIGHT } = require('./twoBuy');
const { buildKeyBlockSyntheticDay, buildKeyBlockSyntheticBucketEntry } = require('./keyBlockSynthetic');
const { detectMainAttackEntries } = require('./mainAttackDetector');
const blockCodeList = require('../../../constant/block_code').default || [];

const normBlockName = (name) => String(name || '').toLowerCase().replace(/\s+/g, '');
const fmtMinute = (m) => (m != null
  ? `${String(Math.floor(m / 100)).padStart(2, '0')}:${String(m % 100).padStart(2, '0')}`
  : '--');
const gainText = (v) => (v == null ? '--' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);

// 板块 → 全部成分股（constant/block_code.js，与训练营 blockRanking 同源；剔除占位符与排除股票）
const buildBlockMemberIndex = () => {
  const map = new Map(); // normName -> { name, members: [{ code, name }] }
  for (const item of blockCodeList) {
    if (!item || !item.code || !item.blockName) continue;
    if (item.code === '__block_placeholder__') continue;
    if (EXCLUDED_CODES.has(item.code)) continue;
    const key = normBlockName(item.blockName);
    if (!map.has(key)) map.set(key, { name: item.blockName, members: [] });
    const def = map.get(key);
    if (!def.members.some((m) => m.code === item.code)) {
      def.members.push({ code: item.code, name: item.name || item.code });
    }
  }
  return map;
};

// 回放时间桶 → detectMainAttackEntries 入参（5min 粒度，字段口径与 test_data/zhugong.js 注释一致）
const buildDetectorInput = (timeBuckets) => {
  const indexSeries = [];
  const sectorSeries = [];
  const fundFlow = [];
  const volume = [];
  for (const b of timeBuckets || []) {
    const t = Number(b?.minute);
    if (!Number.isFinite(t)) continue;
    const cyb = b.indexTline?.cyb?.changePct;
    const kcb = b.indexTline?.kcb?.changePct;
    if (cyb != null || kcb != null) {
      indexSeries.push({
        t,
        sz399006: cyb != null && Number.isFinite(Number(cyb)) ? Number(cyb) : undefined,
        sh000688: kcb != null && Number.isFinite(Number(kcb)) ? Number(kcb) : undefined,
      });
    }
    const all = b.blockRanking && Array.isArray(b.blockRanking.all) ? b.blockRanking.all : [];
    if (all.length > 0) {
      const blocks = {};
      for (const x of all) {
        if (!x || !x.blockName) continue;
        const v = Number(x.avgChange);
        if (Number.isFinite(v)) blocks[x.blockName] = v;
      }
      if (Object.keys(blocks).length > 0) sectorSeries.push({ t, blocks });
    }
    if (b.fundFlow != null && Number.isFinite(Number(b.fundFlow))) fundFlow.push({ t, cum: Number(b.fundFlow) });
    if (b.volume != null && Number.isFinite(Number(b.volume))) volume.push({ t, cum: Number(b.volume) });
  }
  return { indexSeries, sectorSeries, fundFlow, volume };
};

// 个股当日 1 分钟分时（懒加载缓存，每日一份）：code -> { preclose, points: [{ minute, px, pct }] }
const loadDayTlineMap = async (codes, dateNum) => {
  const map = new Map();
  await batchParallel(codes, async (code) => {
    try {
      let t = await getSingleStockTlineDataByDate(code, dateNum);
      // 兜底：部分自选股历史缓存按旧 code key 落盘，按 stockName 查不到时从当日捆绑缓存按 code 直取
      if (!t || !Array.isArray(t.line) || t.line.length === 0) {
        t = getTlineDayBundleEntryByCode(code, dateNum);
      }
      const preclose = t?.preclose_px != null ? parseFloat(t.preclose_px) : null;
      if (!(preclose > 0) || !Array.isArray(t?.line) || t.line.length === 0) return;
      const points = [];
      for (const p of t.line) {
        if (!p || p.minute == null || p.last_px == null) continue;
        const minute = parseInt(p.minute, 10);
        const px = parseFloat(p.last_px);
        if (!Number.isFinite(minute) || !(px > 0)) continue;
        points.push({ minute, px, pct: ((px - preclose) / preclose) * 100 });
      }
      points.sort((a, b) => a.minute - b.minute);
      if (points.length > 0) map.set(code, { preclose, points });
    } catch (e) { /* 分时缺失按无行情处理 */ }
  }, 10);
  return map;
};

// 取某分钟「当时」的分时点（最后一个 minute ≤ 目标分钟的点）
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

// 在板块全部成分股中按触发分钟分时涨幅降序排名，取第 3 名（排名不足 3 只返回 null）
const pickThirdRankedInBlock = (blockDef, tlineMap, minute) => {
  const rows = [];
  for (const m of blockDef.members) {
    const tl = tlineMap.get(m.code);
    if (!tl) continue;
    const p = pointAt(tl.points, minute);
    if (!p || !(p.px > 0)) continue;
    rows.push({ code: m.code, name: m.name, pct: p.pct, px: p.px, minute: p.minute });
  }
  rows.sort((a, b) => (b.pct - a.pct) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return { rows, pick: rows[2] || null };
};

// 把非自选股（板块成分股）注入当日回放桶：分时/均线/近三日抗分歧/买入日最低价，
// 使 replayStocks 与通用卖点诊断（runSellPointDiagnosis 依赖 bucket.stockChanges）可用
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

const buildBuyReason = ({ entry, pick, rows, kind, dayMode, minute }) => {
  const rankText = rows.slice(0, 3)
    .map((r, i) => `第${i + 1}名 ${r.name}(${gainText(r.pct)})`)
    .join('、');
  return `${entry.reason}；主攻方向选股：板块「${entry.block}」成分股按 ${fmtMinute(minute)} 分时涨幅降序排名第 3 为 ${pick.name}`
    + `（${gainText(pick.pct)}，${rankText}），按该分钟分时价 ${round2(pick.px).toFixed(2)} 买入半仓`
    + `（${kind === 'first' ? 'firstEntry 第一笔' : 'secondEntry 第二笔'}，日型 ${dayMode}）`;
};

const buildBuyChecks = ({ entry, pick, rows, kind, dayMode, minute }) => {
  const rankText = rows.slice(0, 3)
    .map((r, i) => `第${i + 1}名 ${r.name}(${gainText(r.pct)})`)
    .join('、');
  const checks = [
    {
      id: kind === 'first' ? 'ma_first_entry' : 'ma_second_entry',
      title: kind === 'first'
        ? `核心逻辑：主攻方向判读（detectMainAttackEntries）· firstEntry（${entry.ticket || '第一笔'}）`
        : '核心逻辑：主攻方向判读（detectMainAttackEntries）· secondEntry（共振三确认加仓）',
      passed: true,
      value: `日型 ${dayMode}；触发分钟 ${fmtMinute(minute)}；选中板块「${entry.block}」`
        + (entry.priceRef ? `（板块均值 ${gainText(entry.priceRef.blockAvg)}，排名第 ${entry.priceRef.rank}，相对强度 ${entry.priceRef.rel}）` : ''),
      reason: entry.reason,
    },
    {
      id: 'ma_pick_third',
      title: '选股：所选板块中触发分钟涨幅排名第 3 的个股',
      passed: true,
      value: `${pick.name}（${pick.code}）触发分钟涨幅 ${gainText(pick.pct)}，排名第 3 / 共 ${rows.length} 只有效成分股；${rankText}`,
      reason: '板块全部成分股（constant/block_code.js，与训练营板块平均涨幅同源）按触发分钟 1 分钟分时涨幅（较昨收）降序排名，严格买入第 3 名；排名不足 3 只则本次不买',
    },
    {
      id: 'ma_position',
      title: '仓位：firstEntry 半仓 + secondEntry 半仓（无 secondEntry 当日只买半仓）',
      passed: true,
      value: `本次 ${kind === 'first' ? 'firstEntry（第一笔）' : 'secondEntry（第二笔）'} 买入半仓 50%，成交价 ${round2(pick.px).toFixed(2)}`,
      reason: 'firstEntry 买半仓（权重 0.5）、secondEntry 买半仓（权重 0.5）；无 secondEntry 时当日只买半仓；两笔各自独立持仓、独立卖出（同一时间最多两份半仓）',
    },
    {
      id: 'ma_sell_rule',
      title: '卖点：冰点反弹卖点',
      passed: true,
      value: '通用 7 条件卖点 + 盘中大跌 -7% 强卖；跌破成本价即卖（costLinePct=0）；禁用竞价低开自救窗口',
      reason: '卖点与「冰点反弹-率先冲击5%」一致：T+1 起逐桶走通用卖点诊断（均线破位 / 高位放量大阴线 / 科技板块情绪退潮 / 抗分歧弱势 / 连续三日抗分歧弱势 / 跌破最迟买入日低点 / 跌破成本线 0%），叠加盘中大跌 -7% 强卖',
    },
  ];
  return checks;
};

const runMainAttackBacktest = async (startDate, endDate, strategyId, onProgress) => {
  const strategy = STRATEGIES[strategyId];
  if (!strategy || strategy.mainAttackMode !== true) {
    return { success: false, message: `未知「主攻方向」策略: ${strategyId}` };
  }
  const blockIndex = buildBlockMemberIndex();

  const allDates = getTrainingCampDates();
  const rangeDates = allDates.filter((d) => d >= startDate && d <= endDate).sort();
  const total = rangeDates.length;
  if (total === 0) return { success: false, message: '所选日期范围内无可回测交易日' };

  const positions = [];   // 最多两份半仓（firstEntry 第一笔 / secondEntry 第二笔，各自独立卖出）
  const trades = [];      // 通用卖点 hook 记账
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

    if (onProgress) onProgress({ current: di + 1, total, date: dateStr, status: 'running' });

    // ---- 核心逻辑：主攻方向判读（复用 test_data/zhugong.js 的 detectMainAttackEntries）----
    let detected = null;
    try {
      detected = detectMainAttackEntries(buildDetectorInput(timeBuckets));
    } catch (e) {
      detected = { error: e.message || '判读失败' };
    }
    const dayMode = detected?.dayMode || '攻坚日';
    const entryEvents = [];
    if (detected?.firstEntry) entryEvents.push({ kind: 'first', ...detected.firstEntry });
    if (detected?.secondEntry) entryEvents.push({ kind: 'second', ...detected.secondEntry });
    entryEvents.sort((a, b) => Number(a.t) - Number(b.t));

    // ---- 选股：每次触发都在所选板块全部成分股中取触发分钟涨幅排名第 3 的个股 ----
    const tlineCache = new Map(); // normBlockName -> Map<code, { preclose, points }>
    const buyEvents = [];
    for (const ev of entryEvents) {
      const minute = Number(ev.t);
      if (!Number.isFinite(minute)) continue;
      const bkey = normBlockName(ev.block);
      const blockDef = blockIndex.get(bkey);
      if (!blockDef || blockDef.members.length < 3) continue;
      if (!tlineCache.has(bkey)) {
        tlineCache.set(bkey, await loadDayTlineMap(blockDef.members.map((m) => m.code), dateNum));
      }
      const tlineMap = tlineCache.get(bkey);
      const { rows, pick } = pickThirdRankedInBlock(blockDef, tlineMap, minute);
      if (!pick) continue;
      buyEvents.push({ ...ev, kind: ev.kind, minute, blockDef, rows, pick });
      if (!seenStocks.has(pick.code)) seenStocks.set(pick.code, { code: pick.code, name: pick.name });
    }

    // ---- 注入非自选股（今日待买 + 当前持仓）到当日回放桶，保证卖点诊断与回放数据可用 ----
    const injectedSet = new Set();
    for (const pos of positions) {
      await injectStockIntoDay(campData, dateStr, pos.code, pos.stockName, injectedSet);
    }
    for (const ev of buyEvents) {
      await injectStockIntoDay(campData, dateStr, ev.pick.code, ev.pick.name, injectedSet);
    }

    dailyInfos.set(dateStr, extractDailyInfo(campData, dateStr));
    const replayStocks = await buildReplayStocksWithTline(campData, dateStr);

    // ---- 逐桶：先卖（冰点反弹卖点，T+1）后买（firstEntry / secondEntry 各半仓）----
    for (let bi = 0; bi < timeBuckets.length; bi += 1) {
      const bucket = timeBuckets[bi];
      const minute = Number(bucket.minute);

      // 卖出：通用 7 条件卖点 + 盘中大跌 -7% 强卖（costLinePct=0、禁用竞价低开自救，与冰点反弹一致）
      if (positions.length > 0) {
        await generalSellPositions({ positions, strategy, bi, replayStocks, timeBuckets, dateStr, dateDisplay, singleTrades: trades });
      }

      // 买入：只在该桶命中 firstEntry / secondEntry 触发分钟时执行
      for (const ev of buyEvents) {
        if (ev.minute !== minute) continue;
        const { pick, blockDef, kind } = ev;
        if (kind === 'first') {
          // firstEntry：仅空仓时买半仓（已有隔夜持仓则跳过，避免超过两份半仓）
          if (positions.length > 0) continue;
        } else {
          // secondEntry：仅在该日 firstEntry 已买入（持有该日第一笔半仓）时加仓半仓
          const firstLeg = positions.find((p) => p.buyDate === dateStr && p.entryType === 'first' && p.entryBlock === ev.block);
          if (!firstLeg || positions.length !== 1) continue;
        }

        const pos = {
          code: pick.code,
          stockName: pick.name,
          buyDate: dateStr,
          buyDateDisplay: dateDisplay,
          buyTime: fmtMinute(minute),
          buyPrice: round2(pick.px),
          buyChange: round2(pick.pct),
          metric: round2(pick.pct),
          weight: TWO_BUY_LEG_WEIGHT,
          twoBuy: true,
          leg: kind === 'first' ? 1 : 2,
          entryType: kind,
          entryBlock: ev.block,
          buyInfo: {
            dayMode,
            ticket: ev.ticket || null,
            block: ev.block,
            blockMembers: blockDef.members.length,
            triggerMinute: minute,
            top3: ev.rows.slice(0, 3).map((r) => ({ code: r.code, name: r.name, pct: round2(r.pct) })),
            priceRef: ev.priceRef || null,
          },
        };
        pos.buyReason = buildBuyReason({ entry: ev, pick, rows: ev.rows, kind, dayMode, minute });
        pos.buyChecks = buildBuyChecks({ entry: ev, pick, rows: ev.rows, kind, dayMode, minute });
        positions.push(pos);
      }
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
    const rawBuyReturn = closePx != null && pos.buyPrice > 0
      ? round2(((closePx - pos.buyPrice) / pos.buyPrice) * 100)
      : null;
    h.rawBuyReturn = rawBuyReturn;
    h.buyReturn = rawBuyReturn != null ? round2(rawBuyReturn * TWO_BUY_LEG_WEIGHT) : null;
    currentHoldings.push(h);
  }

  // 两笔半仓各自独立：时间重叠的仓位归入同一轮（轮内收益相加）、跨轮复利（与两次买入账户口径一致）
  const overallReturn = computeTwoBuyAccountReturn([
    ...trades.map((t) => ({
      buyDate: t.buyDate,
      buyTime: t.buyTime,
      sellDate: t.sellDate,
      sellTime: t.sellTime,
      returnRate: t.returnRate,
    })),
    ...currentHoldings.map((h) => ({ buyDate: h.buyDate, buyTime: h.buyTime, returnRate: h.buyReturn })),
  ]);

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

module.exports = { runMainAttackBacktest };
