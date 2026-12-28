// ============================================================
// 每日看盘计划 · 定时判定与 WS 全局弹窗提醒服务
//   读取 ../todayplan.js（支持文件修改后热加载），在计划日期（date）的交易日，
//   到 checkpoints 指定时间点自动采集实时行情并判定「符合预期 / 不符合预期 / 需观察」，
//   无论结果如何都经 WS（type:'today_plan_alert', open:true）广播前端弹出全局弹窗。
//   判定数据：
//     - 双创指数：同花顺实时快照（正确市场代码，避免 sh000688 被误映射）+ 当日分时（高点/10点值）
//     - 重点板块：getBlocksRealtimeData 实时重算板块平均涨幅（半导体 / 光通信）
//   已推送检查点落盘 data/today_plan_state.json，服务重启不会重复弹窗。
// ============================================================
const fs = require('fs');
const path = require('path');
const dayjs = require('dayjs');
const axios = require('axios');
const wsServer = require('../wsServer');
const {
  getThsSnapshotUrl,
  getThsSnapshotHeaders,
  getThsMarketCodeForCode,
  convertClsToThsCode,
  isTradingDay,
} = require('../utils');
const { getSingleStockTlineData, getRealtimeQuotes } = require('./stock');
const { getBlocksConfig } = require('./blockConfig');

const PLAN_PATH = path.resolve(__dirname, '../todayplan.js');
const STATE_PATH = path.resolve(__dirname, '../data/today_plan_state.json');
const TICK_MS = 10 * 1000;
const CHECK_WINDOW_MIN = 12; // 检查点过点后仍允许判定的时间窗口（分钟），避免服务晚启动错过

let timer = null;
let running = false;
let cachedPlan = null;
let cachedMtime = 0;
let lastResult = null;
const dataRetryCounts = new Map(); // `${dateNum}:${checkpointId}` -> 指数行情未就绪重试次数

const fmtPct = (v) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
};

// ==================== 计划加载（按 mtime 热加载） ====================
const loadPlan = () => {
  try {
    const mtime = fs.statSync(PLAN_PATH).mtimeMs;
    if (!cachedPlan || mtime !== cachedMtime) {
      const resolved = require.resolve(PLAN_PATH);
      delete require.cache[resolved];
      // eslint-disable-next-line global-require, import/no-dynamic-require
      cachedPlan = require(PLAN_PATH);
      cachedMtime = mtime;
      console.log(`[看盘计划] 已加载计划：${cachedPlan.title || cachedPlan.date}（${cachedPlan.date}）`);
    }
    return cachedPlan;
  } catch (e) {
    console.error('[看盘计划] 加载 todayplan.js 失败:', e.message);
    return cachedPlan;
  }
};

// ==================== 状态持久化 ====================
const loadState = (dateNum) => {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8') || '{}');
    if (raw && raw.date === dateNum) {
      return {
        date: dateNum,
        fired: raw.fired && typeof raw.fired === 'object' ? raw.fired : {},
        results: raw.results && typeof raw.results === 'object' ? raw.results : {},
      };
    }
  } catch (e) { /* 首次或文件损坏时重置 */ }
  return { date: dateNum, fired: {}, results: {} };
};

const saveState = (state) => {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  } catch (e) {
    console.error('[看盘计划] 保存状态失败:', e.message);
  }
};

// ==================== 行情采集 ====================
// 指数实时快照：使用正确的市场映射（sh000688 → market 16 / code 1B0688）
const fetchIndexQuotes = async (indexes) => {
  const result = {};
  await Promise.all(indexes.map(async ({ code }) => {
    try {
      const res = await axios.post(getThsSnapshotUrl(), {
        code_list: [{ codes: [convertClsToThsCode(code)], market: getThsMarketCodeForCode(code) }],
        trade_class: 'intraday',
        data_fields: ['10', '6', '199112'],
        lang: 'zh_hans',
        gpid: 1,
      }, { headers: getThsSnapshotHeaders(), timeout: 3000 });
      const quote = res.data?.data?.quote_data?.[0];
      const value = Array.isArray(quote?.value) ? quote.value[0] : null;
      const fields = Array.isArray(quote?.data_fields) ? quote.data_fields : [];
      if (!Array.isArray(value) || fields.length === 0) return;
      const pick = (field) => {
        const idx = fields.indexOf(field);
        if (idx < 0) return null;
        const v = value[idx];
        return v !== null && v !== undefined && !isNaN(Number(v)) ? Number(v) : null;
      };
      const change = pick('199112');
      if (change === null) return;
      result[code] = { change, price: pick('10'), preclose: pick('6') };
    } catch (e) {
      // 失败时由分时数据兜底
    }
  }));
  return result;
};

const fetchIndexTlines = async (indexes) => {
  const result = {};
  await Promise.all(indexes.map(async ({ code }) => {
    try {
      const tline = await getSingleStockTlineData(code);
      if (tline && Array.isArray(tline.line) && tline.line.length > 0) result[code] = tline;
    } catch (e) { /* 忽略单只失败 */ }
  }));
  return result;
};

// 板块实时平均涨幅：用同花顺批量实时快照计算成分股涨幅均值（竞价时段即竞价涨幅），
// 避免逐只拉日 K 造成超时刷屏；口径与板块页 avgChange 一致（有行情个股涨幅均值）
const fetchBlocks = async (blockNames) => {
  const map = {};
  if (!Array.isArray(blockNames) || blockNames.length === 0) return map;
  try {
    const config = getBlocksConfig() || [];
    const groups = blockNames.map((name) => {
      const stocks = config.filter((item) => item && item.blockName === name && item.code && item.code !== '__block_placeholder__');
      return { name, codes: Array.from(new Set(stocks.map((s) => s.code))) };
    });
    const allCodes = Array.from(new Set(groups.flatMap((g) => g.codes)));
    const quotes = await getRealtimeQuotes(allCodes);
    groups.forEach(({ name, codes }) => {
      const changes = codes
        .map((c) => quotes[c]?.change)
        .filter((v) => v != null && Number.isFinite(Number(v)))
        .map(Number);
      map[name] = {
        blockName: name,
        avgChange: changes.length ? Number((changes.reduce((a, b) => a + b, 0) / changes.length).toFixed(2)) : null,
        stockCount: codes.length,
        validCount: changes.length,
      };
    });
  } catch (e) {
    console.error('[看盘计划] 拉取板块实时涨幅失败:', e.message);
  }
  return map;
};

const collectMarket = async (plan) => {
  const indexes = Array.isArray(plan.indexes) ? plan.indexes : [];
  const blockNames = Array.isArray(plan.blocks) ? plan.blocks : [];
  const [quotes, tlines, blockMap] = await Promise.all([
    fetchIndexQuotes(indexes),
    fetchIndexTlines(indexes),
    fetchBlocks(blockNames),
  ]);
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const todayNum = Number(dayjs(now).format('YYYYMMDD'));

  const indexRows = indexes.map(({ code, name }) => {
    const tline = tlines[code];
    const isToday = tline && Number(tline.date) === todayNum;
    const pts = isToday
      ? (tline.line || [])
        .filter((p) => p && p.minute != null && p.change != null && Number.isFinite(Number(p.change)))
        .map((p) => ({ minute: Number(p.minute), change: Number(p.change) }))
        .sort((a, b) => a.minute - b.minute)
      : [];
    const quote = quotes[code];
    const lastPt = pts.length ? pts[pts.length - 1] : null;
    const change = quote && quote.change != null ? quote.change : (lastPt ? lastPt.change : null);
    const openPts = pts.filter((p) => p.minute >= 930);
    const high = openPts.length ? Math.max(...openPts.map((p) => p.change)) : null;
    const at10Pt = pts.filter((p) => p.minute <= 1000).slice(-1)[0] || null;
    const tenMinAgoPt = pts.filter((p) => p.minute <= nowMin - 10).slice(-1)[0] || null;
    return {
      code,
      name,
      change: change != null ? Number(Number(change).toFixed(2)) : null,
      price: quote?.price ?? null,
      high: high != null ? Number(high.toFixed(2)) : null,
      pullback: change != null && high != null ? Number((high - change).toFixed(2)) : null,
      at10: at10Pt ? Number(at10Pt.change.toFixed(2)) : null,
      tenMinAgo: tenMinAgoPt ? Number(tenMinAgoPt.change.toFixed(2)) : null,
      source: quote && quote.change != null ? 'snapshot' : (lastPt ? 'tline' : 'none'),
      dataDate: tline ? Number(tline.date) : null,
    };
  });

  const blockRows = blockNames.map((name) => {
    const b = blockMap[name];
    return {
      blockName: name,
      avgChange: b && b.avgChange != null ? Number(Number(b.avgChange).toFixed(2)) : null,
      stockCount: b?.stockCount || 0,
    };
  });

  return {
    indexes: indexRows,
    blocks: blockRows,
    collectedAt: dayjs(now).format('YYYY-MM-DD HH:mm:ss'),
  };
};

// ==================== 判定逻辑 ====================
const evaluateCheckpoint = (plan, checkpoint, market, state) => {
  const th = plan.thresholds || {};
  const lowOpenPct = Number.isFinite(Number(th.lowOpenPct)) ? Number(th.lowOpenPct) : -1;
  const blockHighOpenMin = Number.isFinite(Number(th.blockHighOpenMinPct)) ? Number(th.blockHighOpenMinPct) : 0;
  const holdRedMin = Number.isFinite(Number(th.holdRedMinPct)) ? Number(th.holdRedMinPct) : 0;
  const pullbackMax = Number.isFinite(Number(th.pullbackMaxPct)) ? Number(th.pullbackMaxPct) : 0.8;
  const attackMin = Number.isFinite(Number(th.attackMinRisePct)) ? Number(th.attackMinRisePct) : 0;

  const idxs = market.indexes || [];
  const blocks = market.blocks || [];
  const prevResults = state.results || {};
  const prevAuctionBlocks = prevResults.auction?.metrics?.blocks || [];
  const prevTenIndexes = prevResults.ten?.metrics?.indexes || [];
  const prevTenBlocks = prevResults.ten?.metrics?.blocks || [];

  const reasons = [];

  // ---------- 1) 09:26 竞价判定 ----------
  if (checkpoint.id === 'auction') {
    const missing = idxs.filter((i) => i.change == null);
    const lowOpen = idxs.filter((i) => i.change != null && i.change < lowOpenPct);
    const blocksOk = blocks.length > 0 && blocks.every((b) => b.avgChange != null && b.avgChange > blockHighOpenMin);

    idxs.forEach((i) => reasons.push(`${i.name}竞价 ${fmtPct(i.change)}（低开阈值 ${lowOpenPct}%）`));
    blocks.forEach((b) => reasons.push(`${b.blockName}竞价 ${fmtPct(b.avgChange)}（需小幅高开 > ${blockHighOpenMin}%）`));

    if (missing.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `行情数据缺失：${missing.map((m) => m.name).join('、')} 未取到竞价数据`,
        advice: '竞价数据尚未就绪，请人工确认双创与半导体/光通信竞价情况。',
        reasons,
      };
    }
    if (lowOpen.length > 0) {
      return {
        verdict: 'mismatch',
        verdictLabel: '不符合预期',
        headline: `双创竞价低开超 ${lowOpenPct}%：${lowOpen.map((i) => `${i.name} ${fmtPct(i.change)}`).join('、')}，大概率假 B 真 D`,
        advice: '早上冲高要跑路，不要恋战；提防高开低走 / 冲高回落。',
        reasons,
      };
    }
    if (blocksOk) {
      return {
        verdict: 'match',
        verdictLabel: '符合预期',
        headline: '双创未大幅低开，半导体/光通信竞价小幅高开，保留 B 的可能',
        advice: '继续观察开盘后能否维持红盘震荡；10 点后再看是否逐步推土机向上，11:30 前维持向上进攻才确认 B。',
        reasons,
      };
    }
    return {
      verdict: 'watch',
      verdictLabel: '需观察',
      headline: `双创未低开超 ${lowOpenPct}%，但半导体/光通信竞价未同时小幅高开，B 的概率下降`,
      advice: '开盘后观察能否维持红盘震荡；若冲高回落，早上冲高要跑路。',
      reasons,
    };
  }

  // ---------- 2) 10:00 红盘震荡判定 ----------
  if (checkpoint.id === 'ten') {
    let indexOk = true;
    let blockOk = true;
    const badParts = [];

    idxs.forEach((i) => {
      const red = i.change != null && i.change >= holdRedMin;
      const faded = i.pullback != null && i.pullback > pullbackMax;
      if (!red || faded) indexOk = false;
      reasons.push(`${i.name} ${fmtPct(i.change)}${i.high != null ? `（日内高点 ${fmtPct(i.high)}，回落 ${i.pullback ?? 0} 个点）` : ''}${red ? '，红盘' : '，未维持红盘'}${faded ? '，冲高回落' : ''}`);
      if (!red) badParts.push(`${i.name}翻绿`);
      else if (faded) badParts.push(`${i.name}冲高回落`);
    });

    blocks.forEach((b) => {
      const red = b.avgChange != null && b.avgChange >= holdRedMin;
      if (!red) blockOk = false;
      const prevVal = prevAuctionBlocks.find((x) => x.blockName === b.blockName)?.avgChange;
      reasons.push(`${b.blockName} ${fmtPct(b.avgChange)}${prevVal != null ? `（竞价 ${fmtPct(prevVal)}）` : ''}${red ? '，红盘' : '，未维持红盘'}`);
      if (!red) badParts.push(`${b.blockName}翻绿`);
    });

    if (indexOk && blockOk) {
      return {
        verdict: 'match',
        verdictLabel: '符合预期',
        headline: '双创与半导体/光通信维持红盘震荡',
        advice: '等待十点之后逐步推土机向上；11:30 前仍维持向上进攻（不回落）才确认 B。',
        reasons,
      };
    }
    return {
      verdict: 'mismatch',
      verdictLabel: '不符合预期',
      headline: `未能维持红盘震荡：${badParts.join('、') || '盘面转弱'}`,
      advice: '早上冲高要跑路，提防假 B 真 D。',
      reasons,
    };
  }

  // ---------- 3) 11:30 上午收盘前进攻判定 ----------
  if (checkpoint.id === 'close_am') {
    let indexOk = true;
    let blockOk = true;
    const badParts = [];

    idxs.forEach((i) => {
      const red = i.change != null && i.change >= holdRedMin;
      const faded = i.pullback != null && i.pullback > pullbackMax;
      const tenValRaw = i.at10 != null ? i.at10 : prevTenIndexes.find((x) => x.code === i.code)?.change;
      const tenVal = tenValRaw != null ? Number(tenValRaw) : null;
      const notUp = tenVal != null && i.change != null && i.change < tenVal + attackMin;
      if (!red || faded || notUp) indexOk = false;
      reasons.push(`${i.name} ${fmtPct(i.change)}${tenVal != null ? `（10:00 ${fmtPct(tenVal)}）` : ''}${i.high != null ? `（日内高点 ${fmtPct(i.high)}，回落 ${i.pullback ?? 0} 个点）` : ''}${red ? '，红盘' : '，翻绿'}${notUp ? '，较 10:00 回落' : ''}${faded ? '，冲高回落' : ''}`);
      if (!red) badParts.push(`${i.name}翻绿`);
      else if (notUp) badParts.push(`${i.name}较 10:00 回落`);
      else if (faded) badParts.push(`${i.name}自高点回落`);
    });

    blocks.forEach((b) => {
      const red = b.avgChange != null && b.avgChange >= holdRedMin;
      const tenValRaw = prevTenBlocks.find((x) => x.blockName === b.blockName)?.avgChange;
      const tenVal = tenValRaw != null ? Number(tenValRaw) : null;
      const notUp = tenVal != null && b.avgChange != null && b.avgChange < tenVal;
      if (!red || notUp) blockOk = false;
      reasons.push(`${b.blockName} ${fmtPct(b.avgChange)}${tenVal != null ? `（10:00 ${fmtPct(tenVal)}）` : ''}${red ? '，红盘' : '，翻绿'}${notUp ? '，较 10:00 回落' : ''}`);
      if (!red) badParts.push(`${b.blockName}翻绿`);
      else if (notUp) badParts.push(`${b.blockName}较 10:00 回落`);
    });

    if (indexOk && blockOk) {
      return {
        verdict: 'match',
        verdictLabel: '符合预期',
        headline: '11:30 前维持向上进攻，不是回落状态，B 全面高潮期成立',
        advice: '盘面按 B 的路径推演，可继续按计划执行。',
        reasons,
      };
    }
    return {
      verdict: 'mismatch',
      verdictLabel: '不符合预期',
      headline: `11:30 前未能维持向上进攻：${badParts.join('、') || '出现回落'}`,
      advice: '冲高回落 / 进攻乏力，假 B 真 D 风险，注意跑路、控制仓位。',
      reasons,
    };
  }

  return {
    verdict: 'watch',
    verdictLabel: '需观察',
    headline: '未知检查点',
    advice: '请检查 todayplan.js 中的 checkpoints 配置。',
    reasons,
  };
};

// ==================== 执行检查点并推送 ====================
const runCheckpoint = async (plan, checkpoint, { mock = false, force = false } = {}) => {
  const dateNum = String(plan.date || '').replace(/-/g, '');
  const state = loadState(dateNum);
  const market = await collectMarket(plan);
  const hasAnyData = market.indexes.some((i) => i.change != null) || market.blocks.some((b) => b.avgChange != null);
  if (!hasAnyData && !mock && !force) {
    console.warn(`[看盘计划] ${checkpoint.time} ${checkpoint.title}：行情数据未就绪，下个 tick 重试`);
    return null;
  }
  // 指数行情缺失时先重试若干 tick（10s/次），避免竞价数据短暂未就绪就提前推送「需观察」
  const retryKey = `${dateNum}:${checkpoint.id}`;
  const indexMissing = market.indexes.some((i) => i.change == null);
  if (!mock && !force && indexMissing) {
    const attempts = (dataRetryCounts.get(retryKey) || 0) + 1;
    dataRetryCounts.set(retryKey, attempts);
    if (attempts < 6) {
      console.warn(`[看盘计划] ${checkpoint.time} ${checkpoint.title}：指数行情未就绪（第 ${attempts} 次），下个 tick 重试`);
      return null;
    }
  }
  dataRetryCounts.delete(retryKey);
  const evaluation = evaluateCheckpoint(plan, checkpoint, market, state);
  const data = {
    date: plan.date,
    planTitle: plan.title || `${plan.date} 看盘计划`,
    cycle: plan.cycle || null,
    checkpointId: checkpoint.id,
    checkpointTitle: checkpoint.title || checkpoint.id,
    checkpointTime: checkpoint.time,
    checkpointDescription: checkpoint.description || '',
    triggeredAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
    verdict: evaluation.verdict,
    verdictLabel: evaluation.verdictLabel,
    headline: evaluation.headline,
    advice: evaluation.advice,
    reasons: evaluation.reasons || [],
    metrics: {
      indexes: market.indexes,
      blocks: market.blocks,
    },
    rawText: plan.rawText || '',
    mock: mock === true,
  };

  if (!mock && !force) {
    state.fired[checkpoint.id] = data.triggeredAt;
    state.results[checkpoint.id] = {
      firedAt: data.triggeredAt,
      verdict: data.verdict,
      headline: data.headline,
      metrics: data.metrics,
    };
    saveState(state);
  }

  lastResult = data;
  wsServer.broadcast({ type: 'today_plan_alert', ts: Date.now(), open: true, data });
  console.log(`[看盘计划] ${data.date} ${checkpoint.time} ${checkpoint.title}：${data.verdictLabel}｜${data.headline}`);
  return data;
};

// ==================== 主循环 ====================
const tick = async () => {
  if (running) return;
  running = true;
  try {
    const plan = loadPlan();
    if (!plan || !plan.date) return;
    const now = new Date();
    const todayNum = dayjs(now).format('YYYYMMDD');
    const planNum = String(plan.date).replace(/-/g, '');
    if (todayNum !== planNum) return; // 非计划日期不判定
    if (!isTradingDay(now)) return;

    const nowMin = now.getHours() * 60 + now.getMinutes();
    const state = loadState(planNum);
    const checkpoints = Array.isArray(plan.checkpoints) ? plan.checkpoints : [];
    for (const cp of checkpoints) {
      if (state.fired[cp.id]) continue;
      const [hh, mm] = String(cp.time || '').split(':').map(Number);
      if (!Number.isFinite(hh) || !Number.isFinite(mm)) continue;
      const targetMin = hh * 60 + mm;
      if (nowMin < targetMin) continue;
      if (nowMin > targetMin + CHECK_WINDOW_MIN) continue; // 过点太久不再补推，避免弹过期提醒
      // eslint-disable-next-line no-await-in-loop
      await runCheckpoint(plan, cp);
    }
  } catch (e) {
    console.error('[看盘计划] 定时判定异常:', e.message);
  } finally {
    running = false;
  }
};

// 手动触发（调试面板 / 接口验证用）：不写状态文件，消息带 mock 标记
const triggerNow = async (checkpointId, { mock = true } = {}) => {
  const plan = loadPlan();
  if (!plan) throw new Error('未加载到看盘计划');
  const checkpoints = Array.isArray(plan.checkpoints) ? plan.checkpoints : [];
  const cp = checkpointId ? checkpoints.find((c) => c.id === checkpointId) : checkpoints[0];
  if (!cp) throw new Error(`未找到检查点：${checkpointId}`);
  return runCheckpoint(plan, cp, { mock, force: true });
};

const getDisplayData = () => {
  const plan = loadPlan();
  const dateNum = plan ? String(plan.date || '').replace(/-/g, '') : '';
  return {
    plan: plan ? {
      date: plan.date,
      title: plan.title,
      cycle: plan.cycle,
      indexes: plan.indexes,
      blocks: plan.blocks,
      thresholds: plan.thresholds,
      checkpoints: plan.checkpoints,
      rawText: plan.rawText,
    } : null,
    state: dateNum ? loadState(dateNum) : null,
    lastResult,
  };
};

const start = () => {
  if (timer) return;
  loadPlan();
  tick();
  timer = setInterval(tick, TICK_MS);
  console.log(`看盘计划服务已启动（每 ${TICK_MS / 1000}s 检查，到点判定并经 WS 推送全局弹窗）`);
};

const stop = () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
};

module.exports = {
  start,
  stop,
  tick,
  triggerNow,
  getDisplayData,
  loadPlan,
  // 供测试
  evaluateCheckpoint,
  collectMarket,
};
