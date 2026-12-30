// ============================================================
// 每日看盘计划 · 定时判定与 WS 全局弹窗提醒服务
//   读取 ../todayplan.js（支持文件修改后热加载），在计划日期（date）的交易日，
//   09:27 先推送一条「当日预案总览」弹窗（情绪周期 + 检查点时间线 + 计划原文），
//   再在 checkpoints 指定时间点自动采集实时行情并判定「符合预期 / 不符合预期 / 需观察」，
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

// 09:27 当日预案总览：交易日开盘前把当日预案整体推一个弹窗，让用户先建立整体印象
const OVERVIEW_ID = 'plan_overview';
const OVERVIEW_TIME = '09:27';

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

const toNum = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);

// '10:15' -> 1015（与分时 minute 字段同格式）
const parseHhmm = (str) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || ''));
  if (!m) return null;
  return Number(m[1]) * 100 + Number(m[2]);
};

const fmtMinute = (minute) => {
  const v = Number(minute);
  if (!Number.isFinite(v)) return '--';
  return `${String(Math.floor(v / 100)).padStart(2, '0')}:${String(v % 100).padStart(2, '0')}`;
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
    const highPt = openPts.length ? openPts.reduce((a, b) => (b.change > a.change ? b : a)) : null;
    const high = highPt ? highPt.change : null;
    const lowBefore940Pts = openPts.filter((p) => p.minute <= 940);
    const lowPt = lowBefore940Pts.length ? lowBefore940Pts.reduce((a, b) => (b.change < a.change ? b : a)) : null;
    const sampleAt = (minute) => {
      const hit = pts.filter((p) => p.minute <= minute).slice(-1)[0];
      return hit && hit.change != null ? Number(hit.change.toFixed(2)) : null;
    };
    const tenMinAgoPt = pts.filter((p) => p.minute <= nowMin - 10).slice(-1)[0] || null;
    return {
      code,
      name,
      change: change != null ? Number(Number(change).toFixed(2)) : null,
      price: quote?.price ?? null,
      open: sampleAt(930),
      high: high != null ? Number(high.toFixed(2)) : null,
      highTime: highPt ? highPt.minute : null,
      pullback: change != null && high != null ? Number((high - change).toFixed(2)) : null,
      low940: lowPt ? Number(lowPt.change.toFixed(2)) : null,
      low940Time: lowPt ? lowPt.minute : null,
      at940: sampleAt(940),
      at1010: sampleAt(1010),
      at1015: sampleAt(1015),
      at1129: sampleAt(1129),
      at1130: sampleAt(1130),
      at1300: sampleAt(1300),
      at1303: sampleAt(1303),
      at1305: sampleAt(1305),
      at1310: sampleAt(1310),
      at1315: sampleAt(1315),
      at1330: sampleAt(1330),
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
const evaluateCheckpoint = (plan, checkpoint, market) => {
  const th = plan.thresholds || {};
  const idxs = market.indexes || [];
  const blocks = market.blocks || [];
  const reasons = [];

  const highOpenTarget = toNum(th.highOpenTargetPct) ?? 1;
  const highOpenFail = toNum(th.highOpenFailPct) ?? 0.3;
  const blockOpenMin = toNum(th.blockHighOpenMinPct) ?? 0;
  const lowDropMin = toNum(th.lowDropMinPct) ?? 0.3;
  const reboundMin = toNum(th.reboundMinPct) ?? 0.1;
  const amFallMin = toNum(th.amFallMinPct) ?? 0.5;
  const pmReboundMin = toNum(th.pmReboundMinPct) ?? 0.1;
  const starBodyMax = toNum(th.starBodyMaxPct) ?? 0.5;
  const amStart = parseHhmm(th.amHighStart) ?? 1000;
  const amEnd = parseHhmm(th.amHighEnd) ?? 1015;
  const pmStart = parseHhmm(th.pmHighStart) ?? 1320;
  const pmEnd = parseHhmm(th.pmHighEnd) ?? 1330;
  const bAmHoldTolerance = toNum(th.bAmHoldTolerancePct) ?? 0.05;
  const bPmRiseMin = toNum(th.bPmRiseMinPct) ?? 0.15;

  // ---------- 1) 09:26 竞价高开判定 ----------
  if (checkpoint.id === 'auction') {
    const missing = idxs.filter((i) => i.change == null);
    const blocksOk = blocks.length > 0 && blocks.every((b) => b.avgChange != null && b.avgChange > blockOpenMin);

    idxs.forEach((i) => reasons.push(`${i.name}竞价 ${fmtPct(i.change)}（预期高开约 +${highOpenTarget}%，低于 +${highOpenFail}% 视为不及预期）`));
    blocks.forEach((b) => reasons.push(`${b.blockName}竞价 ${fmtPct(b.avgChange)}（需高开 > ${blockOpenMin}%）`));

    if (missing.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `行情数据缺失：${missing.map((m) => m.name).join('、')} 未取到竞价数据`,
        advice: '竞价数据尚未就绪，请人工确认双创与半导体/光通信竞价情况。',
        reasons,
      };
    }
    const notUp = idxs.filter((i) => i.change <= 0);
    if (notUp.length > 0) {
      return {
        verdict: 'mismatch',
        verdictLabel: '不符合预期',
        headline: `双创竞价未高开：${notUp.map((i) => `${i.name} ${fmtPct(i.change)}`).join('、')}，隔夜美股上涨未带动高开`,
        advice: '高开预期落空，今日走势可能弱于 11.18 复刻预期，控制仓位、不要追高。',
        reasons,
      };
    }
    const weak = idxs.filter((i) => i.change < highOpenFail);
    if (weak.length > 0) {
      return {
        verdict: 'mismatch',
        verdictLabel: '不符合预期',
        headline: `双创竞价高开不足 +${highOpenFail}%：${weak.map((i) => `${i.name} ${fmtPct(i.change)}`).join('、')}`,
        advice: '高开力度不及预期，提防直接走弱，不要追高。',
        reasons,
      };
    }
    if (!blocksOk) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `双创竞价高开达标，但半导体/光通信未同步高开`,
        advice: '高开之后大概率往下砸，重点关注 9:40 低点能否探底回升。',
        reasons,
      };
    }
    return {
      verdict: 'match',
      verdictLabel: '符合预期',
      headline: `双创竞价高开（目标约 +${highOpenTarget}%），半导体/光通信同步高开，符合复刻 11.18 的高开预期`,
      advice: '高开之后大概率往下砸，等 9:40 低点探底回升再看，竞价不追高。',
      reasons,
    };
  }

  // ---------- 2) 09:40 低点探底回升判定 ----------
  if (checkpoint.id === 'low') {
    const missing = idxs.filter((i) => i.open == null || i.low940 == null || i.change == null);
    idxs.forEach((i) => {
      reasons.push(`${i.name} 09:40 ${fmtPct(i.at940)}（开盘 ${fmtPct(i.open)}，9:40 前低点 ${fmtPct(i.low940)} @ ${fmtMinute(i.low940Time)}）`);
    });
    if (missing.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `行情数据缺失：${missing.map((m) => m.name).join('、')} 分时数据不足`,
        advice: '分时数据尚未就绪，请人工确认高开后下砸与 9:40 低点情况。',
        reasons,
      };
    }
    const notDropped = idxs.filter((i) => i.low940 > i.open - lowDropMin);
    if (notDropped.length > 0) {
      return {
        verdict: 'mismatch',
        verdictLabel: '不符合预期',
        headline: `高开后未出现明显下砸：${notDropped.map((i) => i.name).join('、')} 9:40 低点未形成`,
        advice: '走势与复刻 11.18 的早盘节奏不符，提防直接单边走弱。',
        reasons,
      };
    }
    const notRecovered = idxs.filter((i) => i.change < i.low940 + reboundMin);
    if (notRecovered.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `9:40 低点已现，但${notRecovered.map((i) => i.name).join('、')}尚未明显探底回升`,
        advice: '继续观察能否拉起；若持续走弱不回升，则早盘节奏不及预期。',
        reasons,
      };
    }
    return {
      verdict: 'match',
      verdictLabel: '符合预期',
      headline: '高开后下砸，9:40 左右出现低点并探底回升，符合复刻 11.18 的早盘节奏',
      advice: '探底回升后关注 10:00-10:15 的全天高点，冲高不追，高点附近注意减仓。',
      reasons,
    };
  }

  // ---------- 3) 10:00-10:15 全天高点判定 ----------
  if (checkpoint.id === 'high_am') {
    const missing = idxs.filter((i) => i.high == null || i.highTime == null);
    idxs.forEach((i) => {
      reasons.push(`${i.name} ${fmtPct(i.change)}（日内高点 ${fmtPct(i.high)} @ ${fmtMinute(i.highTime)}）`);
    });
    if (missing.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `行情数据缺失：${missing.map((m) => m.name).join('、')} 分时数据不足`,
        advice: '请人工确认 10:00-10:15 是否出现全天高点。',
        reasons,
      };
    }
    const early = idxs.filter((i) => i.highTime < amStart);
    if (early.length > 0) {
      return {
        verdict: 'mismatch',
        verdictLabel: '不符合预期',
        headline: `上午高点出现早于 ${fmtMinute(amStart)}：${early.map((i) => `${i.name} ${fmtMinute(i.highTime)}`).join('、')}`,
        advice: '早盘高点时间与预期不符，注意重新评估后续回落节奏。',
        reasons,
      };
    }
    const late = idxs.filter((i) => i.highTime > amEnd);
    if (late.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `上午高点未落在 ${fmtMinute(amStart)}-${fmtMinute(amEnd)} 窗口：${late.map((i) => `${i.name} ${fmtMinute(i.highTime)}`).join('、')}，仍在冲高`,
        advice: '高点时间已超出预期窗口，观察是否延后见顶，谨慎追高。',
        reasons,
      };
    }
    return {
      verdict: 'match',
      verdictLabel: '符合预期',
      headline: `${fmtMinute(amStart)}-${fmtMinute(amEnd)} 附近出现全天高点，符合预期`,
      advice: '全天高点已现，上午大概率一路回落到 11:30，不要追高。',
      reasons,
    };
  }

  // ---------- 4) 11:30 上午收盘前回落 / B 50% 分支判定 ----------
  if (checkpoint.id === 'close_am') {
    const missing = idxs.filter((i) => i.high == null || i.at1015 == null || i.at1129 == null || i.at1130 == null);
    idxs.forEach((i) => {
      reasons.push(`${i.name} 11:30 ${fmtPct(i.at1130)}（10:15 ${fmtPct(i.at1015)}，11:29 ${fmtPct(i.at1129)}，日内高点 ${fmtPct(i.high)} @ ${fmtMinute(i.highTime)}）`);
    });
    if (missing.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `行情数据缺失：${missing.map((m) => m.name).join('、')} 分时数据不足`,
        advice: '请人工确认自上午高点是否一路回落到 11:30。',
        reasons,
      };
    }
    const notFall = idxs.filter((i) => i.at1130 > i.high - amFallMin);
    if (notFall.length > 0) {
      // 分支条件：10:15 后继续冲高维持到 11:30 不回落，且 11:29-11:30 双创向上拉升 → B 概率 50%
      const bFailed = [];
      idxs.forEach((i) => {
        const held = i.at1130 >= i.at1015 - bAmHoldTolerance;
        const minuteUp = i.at1130 > i.at1129;
        if (!held) {
          bFailed.push(`${i.name} 10:15 后回落（${fmtPct(i.at1015)} → ${fmtPct(i.at1130)}）`);
        } else if (!minuteUp) {
          bFailed.push(`${i.name} 11:29-11:30 非向上拉升（${fmtPct(i.at1129)} → ${fmtPct(i.at1130)}）`);
        }
      });
      if (bFailed.length === 0) {
        const higherHigh = idxs.filter((i) => i.high > i.at1015 + 0.05 && i.highTime > 1015).length;
        return {
          verdict: 'match',
          verdictLabel: '符合预期',
          headline: `10:15 后继续冲高并维持到 11:30 不回落，11:29-11:30 双创向上拉升${higherHigh === idxs.length ? '，随后高点高于 10:15' : ''}，当日是 B 的概率 50%`,
          advice: '已触发 B 50% 分支，重点看 13:00 开盘后能否继续冲高：若能继续冲高而非立刻回落，当日 B 的概率升至 70%。',
          reasons,
        };
      }
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `11:30 前未明显回落，但未完全满足 B 50% 条件：${bFailed.join('；')}`,
        advice: 'B 50% 分支不成立，继续按 11.18 复刻路径观察午后 13:00 是否立刻回落。',
        reasons,
      };
    }
    return {
      verdict: 'match',
      verdictLabel: '符合预期',
      headline: '上午高点后一路回落至 11:30，符合预期',
      advice: '午后 13:00 后预计继续回落约 15 分钟，关注 13:15 一波冲高；若 13:00 后继续冲高而非立刻回落，当日是 B 的概率有 70%。',
      reasons,
    };
  }

  // ---------- 5) 13:00 午后开盘 B 70% 分支判定 ----------
  if (checkpoint.id === 'pm_open') {
    const missing = idxs.filter((i) => i.at1300 == null || i.at1303 == null || i.at1305 == null);
    idxs.forEach((i) => {
      reasons.push(`${i.name} 13:00 ${fmtPct(i.at1300)} → 13:03 ${fmtPct(i.at1303)} → 13:05 ${fmtPct(i.at1305)}`);
    });
    if (missing.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `行情数据缺失：${missing.map((m) => m.name).join('、')} 分时数据不足`,
        advice: '请人工确认 13:00 开盘后是否继续冲高。',
        reasons,
      };
    }
    const rising = idxs.filter((i) => i.at1305 >= i.at1300 + bPmRiseMin && i.at1305 > i.at1303);
    if (rising.length === idxs.length) {
      return {
        verdict: 'match',
        verdictLabel: '符合预期',
        headline: '13:00 开盘后继续冲高，而不是立刻回落，当日是 B 的概率 70%',
        advice: '已触发 B 70% 分支，午后按偏强路径观察，重点看能否维持走强到收盘；若不能维持，仍按小反弹两三天、周四周五继续下跌处理。',
        reasons,
      };
    }
    if (rising.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `13:00 后冲高分化：${rising.map((i) => i.name).join('、')}继续冲高，其余未同步`,
        advice: 'B 70% 分支未完全成立，继续观察能否同步走强，否则按原回落路径 13:15 冲高、13:30 高点观察。',
        reasons,
      };
    }
    return {
      verdict: 'watch',
      verdictLabel: '需观察',
      headline: '13:00 开盘后立刻回落，未触发 B 70% 分支，按原回落路径观察',
      advice: '按 11.18 复刻路径：继续回落约 15 分钟，关注 13:15 一波冲高与 13:30 全天高点。',
      reasons,
    };
  }

  // ---------- 6) 13:15 午后冲高判定 ----------
  if (checkpoint.id === 'pm_rebound') {
    const missing = idxs.filter((i) => i.at1310 == null || i.at1315 == null);
    idxs.forEach((i) => {
      reasons.push(`${i.name} 13:10 ${fmtPct(i.at1310)} → 13:15 ${fmtPct(i.at1315)}`);
    });
    if (missing.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `行情数据缺失：${missing.map((m) => m.name).join('、')} 分时数据不足`,
        advice: '请人工确认 13:15 是否出现一波冲高。',
        reasons,
      };
    }
    const noRebound = idxs.filter((i) => i.at1315 < i.at1310 + pmReboundMin);
    if (noRebound.length > 0) {
      return {
        verdict: 'mismatch',
        verdictLabel: '不符合预期',
        headline: `13:15 未见明显冲高：${noRebound.map((i) => `${i.name} 13:10 ${fmtPct(i.at1310)} → 13:15 ${fmtPct(i.at1315)}`).join('、')}`,
        advice: '午后冲高未出现，节奏与预期不符，注意 13:30 高点可能提前或走弱。',
        reasons,
      };
    }
    return {
      verdict: 'match',
      verdictLabel: '符合预期',
      headline: '13:00 后回落后，13:15 出现一波冲高，符合预期',
      advice: '13:15 冲高后关注 13:30 全天高点，随后预计一路回落到尾盘。',
      reasons,
    };
  }

  // ---------- 7) 13:30 全天高点判定 ----------
  if (checkpoint.id === 'high_pm') {
    const missing = idxs.filter((i) => i.high == null || i.highTime == null);
    idxs.forEach((i) => {
      reasons.push(`${i.name} ${fmtPct(i.change)}（日内高点 ${fmtPct(i.high)} @ ${fmtMinute(i.highTime)}）`);
    });
    if (missing.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `行情数据缺失：${missing.map((m) => m.name).join('、')} 分时数据不足`,
        advice: '请人工确认 13:30 是否出现全天高点。',
        reasons,
      };
    }
    const outside = idxs.filter((i) => i.highTime < pmStart || i.highTime > pmEnd);
    if (outside.length > 0) {
      return {
        verdict: 'mismatch',
        verdictLabel: '不符合预期',
        headline: `午后高点未落在 ${fmtMinute(pmStart)}-${fmtMinute(pmEnd)} 窗口：${outside.map((i) => `${i.name} ${fmtMinute(i.highTime)}`).join('、')}`,
        advice: '午后高点时间与预期不符，注意重新评估尾盘回落节奏。',
        reasons,
      };
    }
    return {
      verdict: 'match',
      verdictLabel: '符合预期',
      headline: `${fmtMinute(pmStart)}-${fmtMinute(pmEnd)} 附近出现全天高点，符合预期`,
      advice: '全天高点已现，之后大概率一路回落到尾盘，收十字星，尾盘不追。',
      reasons,
    };
  }

  // ---------- 8) 14:57 尾盘十字星判定 ----------
  if (checkpoint.id === 'close') {
    const missing = idxs.filter((i) => i.open == null || i.change == null || i.high == null);
    idxs.forEach((i) => {
      reasons.push(`${i.name} 尾盘 ${fmtPct(i.change)}（开盘 ${fmtPct(i.open)}，日内高点 ${fmtPct(i.high)}）`);
    });
    if (missing.length > 0) {
      return {
        verdict: 'watch',
        verdictLabel: '需观察',
        headline: `行情数据缺失：${missing.map((m) => m.name).join('、')} 分时数据不足`,
        advice: '请人工确认尾盘回落与十字星形态。',
        reasons,
      };
    }
    const notStar = idxs.filter((i) => Math.abs(i.change - i.open) > starBodyMax);
    const notFall = idxs.filter((i) => i.high - i.change < amFallMin);
    if (notStar.length > 0 || notFall.length > 0) {
      const parts = [];
      if (notFall.length > 0) parts.push(`${notFall.map((i) => i.name).join('、')}未自高点回落到尾盘`);
      if (notStar.length > 0) parts.push(`${notStar.map((i) => i.name).join('、')}收盘明显偏离开盘（非十字星）`);
      return {
        verdict: 'mismatch',
        verdictLabel: '不符合预期',
        headline: `尾盘形态不及预期：${parts.join('；')}`,
        advice: '尾盘形态与十字星预期不符，注意重新评估周四冲高回落的风险。',
        reasons,
      };
    }
    return {
      verdict: 'match',
      verdictLabel: '符合预期',
      headline: '尾盘持续回落，当天收十字星，复刻 11.18 走势兑现',
      advice: '小反弹大概维持两三天，周四大概率冲高回落，周五继续下跌，注意防守。',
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

// ==================== 09:27 当日预案总览推送 ====================
// 不做行情判定，只把当日预案整体（情绪周期 + 各检查点时间线 + 计划原文）放一个弹窗里推送
const runPlanOverview = async (plan) => {
  const dateNum = String(plan.date || '').replace(/-/g, '');
  const state = loadState(dateNum);
  if (state.fired[OVERVIEW_ID]) return null;
  let market = { indexes: [], blocks: [] };
  try {
    market = await collectMarket(plan);
  } catch (e) { /* 总览不依赖行情，取不到就展示空指标 */ }
  const checkpoints = Array.isArray(plan.checkpoints) ? plan.checkpoints : [];
  const data = {
    date: plan.date,
    planTitle: plan.title || `${plan.date} 看盘计划`,
    cycle: plan.cycle || null,
    checkpointId: OVERVIEW_ID,
    checkpointTitle: '当日预案总览',
    checkpointTime: OVERVIEW_TIME,
    checkpointDescription: '开盘前先浏览一遍当日整体预案，建立整体印象',
    triggeredAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
    verdict: 'watch',
    verdictLabel: '预案总览',
    headline: plan.title || `${plan.date} 看盘计划`,
    advice: plan.cycle?.summary || '',
    reasons: checkpoints.map((cp) => `${cp.time} ${cp.title || cp.id}：${cp.description || ''}`),
    metrics: {
      indexes: market.indexes || [],
      blocks: market.blocks || [],
    },
    rawText: plan.rawText || '',
    mock: false,
  };
  state.fired[OVERVIEW_ID] = data.triggeredAt;
  state.results[OVERVIEW_ID] = {
    firedAt: data.triggeredAt,
    verdict: data.verdict,
    headline: data.headline,
    metrics: data.metrics,
  };
  saveState(state);
  lastResult = data;
  wsServer.broadcast({ type: 'today_plan_alert', ts: Date.now(), open: true, data });
  console.log(`[看盘计划] ${data.date} ${OVERVIEW_TIME} 当日预案总览：已推送`);
  return data;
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
    // 09:27 当日预案总览（每日一次，过点太久不补推）
    const [ovH, ovM] = OVERVIEW_TIME.split(':').map(Number);
    const ovMin = ovH * 60 + ovM;
    if (!state.fired[OVERVIEW_ID] && nowMin >= ovMin && nowMin <= ovMin + CHECK_WINDOW_MIN) {
      // eslint-disable-next-line no-await-in-loop
      await runPlanOverview(plan);
    }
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
  if (checkpointId === OVERVIEW_ID) return runPlanOverview(plan);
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
