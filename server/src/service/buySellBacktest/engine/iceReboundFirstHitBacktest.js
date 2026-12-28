// ============================================================
// 冰点反弹-率先冲击n%（2026-11-28 用户新增；仅回测；独立引擎，n = 3 / 4 / 5；
// 2026-12-22 新增衍生策略「冰点反弹-率先冲击5%-延迟买入」：仅将买点时段限制为 10:30–11:30，其余不变）
// 2026-11-28 用户追加 4 条限制：
//   ① 触发时涨幅窗口 [n, n+3]：最多向上浮动 3 个点，超过 n+3 不能买——个股「率先达到 n%」那一刻
//     的涨幅若已 > n+3（含 9:30 开盘即 > n+3），该股整日不买，向后顺延其他股票；
//   ② 买点不严格按 5 分钟桶：候选股命中桶后向前回溯 1 分钟分时，取当日第一个涨幅达到 n% 的分钟
//     按该分钟分时价成交（模糊 1 分钟买点诊断）；买点时段仅限上午 9:30–11:30（2026-11-28 用户改：
//     下午不买——首个达标分钟出现在下午的候选整日不参与，也不阻塞上午候选的顺延）；
//   ③ 买入个股总市值（按当日股价折算）须 ≥ 300 亿元（2026-11-28 用户追加；口径修正说明：最初按
//     「所属板块整体市值」实现，但实测全部置顶板块整体市值均远超 300 亿（最小 mpo 1312 亿），无法
//     剔除华正新材（196 亿）这类小市值股——用户实际意图是个股市值门槛，故改为个股总市值口径）；
//   ④ 候选池不再是全量自选科技股，改为盯盘页「板块涨跌幅」置顶板块（PINNED_BLOCKS，与
//     BlockRankingCards / BlockChangeBoard 保持一致）的成分股 ∩ 当日自选股回放。
// 买点情绪门禁（2026-12-02 用户改：新旧两条路径并行，满足其一即可出手，9:30–11:30 仅上午）：
//       路径A（原条件）：前一交易日科技情绪指数（收盘 changeSumResult）≤ -20（情绪冰点），
//         且往前数两个交易日（T-1、T-2）科技情绪均 < 20（近端无过热）；
//       路径B（2026-12-02 用户新增）：往前数三个交易日（T-3、T-2、T-1）科技情绪依次递减——
//         T-3 为最近三天最高、T-2 第二高、T-1 最低，且 T-1（昨日）< -20（情绪冰点），
//         今日盘中回暖（个股率先冲高达标）才出手。
//       （路径B 允许 T-2 ≥ 20 的「高位连涨后快速回落至冰点」形态，路径A 会拦住该形态）
// 卖点：与「3日涨幅最大&三日情绪-30快进快出」的通用卖点基本一致——复用通用卖点 hook
//       （generalSellPositions：通用 7 条件卖点 + 盘中大跌 -7% 强卖，T+1 买入当日不卖），
//       差异点（2026-11-28 用户改）：
//       ① 成本线止损阈值 costLinePct = 0——只要现价低于成本价就卖（不再等 -2%）；
//       ② 禁用「竞价低开自救窗口」（disableCostLineSelfRescue）——9:30 开盘价低于成本线即直接卖，
//         不再观察开盘拉升/回落；不含快进快出机制。全仓买入，单持仓（未卖出前不再买）。
// 2026-12-08 修复：买点事件序列此前要求「开盘即空仓」才构建，导致隔夜持仓当日盘中卖出后整天不再买入
//       （实例：20261208 隔夜持仓 锐捷网络 09:30 跌破成本线卖出后，当日 盛合晶微 09:58 率先冲 +5% 被漏掉）。
//       现改为「当日空仓时懒构建」：开盘即空仓的在首个可买桶构建，盘中卖出后构建；且只消费「卖出分钟之后」
//       触发的达标事件，不用更早的分钟价补买。线上服务每轮独立判定（持仓股直接排除），无需改动。
// 2026-12-25 用户新增（回测与线上 getIceReboundBuySignal 同步生效）：
//       ⑤ 板块门禁——触发买点那一刻若「半导体」「光通信」两个板块涨幅同时 < -1%（取触发分钟所在
//         5 分钟桶 blockRanking.all 的 avgChange），暂不买入；等条件打破（任一板块涨幅 ≥ -1%）的
//         桶时点再按该时点个股 1 分钟分时价买入（成交时点/价格顺延，涨幅窗口、涨停等过滤仍按
//         原触发时点判定）；买点时段内条件始终未打破则当日不买。板块涨幅数据缺失时不拦截
//         （与其它过滤器口径一致）。
// ============================================================
const { STRATEGIES } = require('../strategies/registry');
const { getTrainingCampDates, loadTrainingCampData, batchParallel, getStockCloseOnOrBefore, stockHighChangeAt, ensureBarsForCodes, dayjs } = require('../deps');
const { buildReplayStocksWithTline, extractDailyInfo, isLimitUpAtBuy } = require('./replayData');
const { generalSellPositions } = require('./sellHooks/generalSell');
const { passWatchlistGate } = require('./pickHelpers');
const { EXCLUDED_CODES } = require('../constants');
const { attachBuyDayReturn, calcDrawdownStats, sortTradesByBuyTime } = require('../utils/tradeStats');
const { round2 } = require('./extremeWinScores');
const { loadTlinePoints, clearTlineCache } = require('./extremeWinScores');
const { ensureBacktestValuation, getBacktestValuationMap, getValuationMap } = require('../../watchlistValuation');
const { getTechEmotionRawMap, getTechIndexDates } = require('../utils/techEmotion');
const blockCodeList = require('../../../constant/block_code').default || [];

const PREV_EMO_ICE_MAX = -20;        // 路径A：前一交易日科技情绪 ≤ -20（情绪冰点）→ 次日可出手
const ICE_SEQ_LOOKBACK = 3;          // 路径B：依次递减回看交易日数 T-3 > T-2 > T-1（2026-12-02 用户新增）
const RECENT_EMO_OVER_MAX = 20;      // 路径A：往前数两个交易日内出现过科技情绪 ≥ 20 → 当日不能出手（2026-11-28 用户追加）
const RECENT_EMO_OVER_LOOKBACK = 2;  // 路径A：近端过热回看交易日数
const BUY_TIME_MAX_MINUTE = 1130;    // 买入时段门禁：9:30 – 11:30（2026-11-28 用户改：买点只能出现在上午，下午的不买）
const BUY_TIME_MIN_MINUTE = 930;
const MAX_FLOAT_OVER_HIT = 3;        // 触发时涨幅最多向上浮动 3 个点：涨幅 > n+3 不能买（2026-11-28 用户追加）
const STOCK_MIN_TOTAL_MV_YI = 300;   // 买入个股总市值下限（亿元，2026-11-28 用户追加；口径为个股总市值而非板块整体市值）
const TRIGGER_EMO_MAX = 30;          // 触发买点那一刻盘中科技情绪 ≥ 30 → 该候选不买、顺延（2026-11-28 用户追加）
const SECTOR_GATE_BLOCKS = ['半导体', '光通信']; // 板块门禁板块（2026-12-25 用户新增，仅回测）：触发买点时两板块涨幅同时低于阈值 → 暂不买
const SECTOR_GATE_MIN_PCT = -1;      // 板块门禁阈值：两板块涨幅同时 < -1% 暂不买入，条件打破（任一 ≥ -1%）再买

// 置顶板块（与盯盘页 BlockRankingCards / 训练营 BlockChangeBoard 保持一致；匹配时统一小写并去掉空格）。
// 回测候选池专用（2026-11-28 用户要求）：剔除「物理AI」「AI剧」两个板块——仅影响策略回测候选池，
// 盯盘页 / 训练营的置顶板块展示不受影响
const PINNED_BLOCKS = ['光通信', 'mpo', 'pcb', 'ccl', '电子布', '铜箔', '半导体', '国产超节点', '华为', '先进封装'];
const normBlockName = (name) => String(name || '').toLowerCase().replace(/\s+/g, '');
const PINNED_SET = new Set(PINNED_BLOCKS.map(normBlockName));

// 置顶板块成分索引（block_code 清单 → 板块名 → 成分股集合；个股代码 → 所属置顶板块名集合）
const pinnedBlockMembers = new Map(); // normBlockName -> { name, codes: Set<code> }
const codePinnedBlocks = new Map();   // code -> Set<原始板块名>
for (const item of blockCodeList) {
  if (!item || !item.code || !item.blockName) continue;
  if (!PINNED_SET.has(normBlockName(item.blockName))) continue;
  const key = normBlockName(item.blockName);
  if (!pinnedBlockMembers.has(key)) pinnedBlockMembers.set(key, { name: item.blockName, codes: new Set() });
  pinnedBlockMembers.get(key).codes.add(item.code);
  if (!codePinnedBlocks.has(item.code)) codePinnedBlocks.set(item.code, new Set());
  codePinnedBlocks.get(item.code).add(item.blockName);
}

const fmtMinute = (m) => (m != null
  ? `${String(Math.floor(m / 100)).padStart(2, '0')}:${String(m % 100).padStart(2, '0')}`
  : '--');
const gainText = (v) => (v == null ? '--' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);

// 近端过热检查（路径A，2026-11-28 用户追加）：往前数两个交易日（T-1、T-2）的科技情绪指数收盘值，
// 任一日 ≥ 20 → 当日不能出手购买。数据缺失的日期跳过；两个交易日均无情绪数据时不拦截
// （返回 null = 数据不足；{ overheated: false } = 通过；{ overheated: true, ... } = 拦截并附明细）
const hasRecentEmotionOverheated = (dateStr) => {
  const raw = getTechEmotionRawMap();
  const dates = getTechIndexDates().filter((d) => d < String(dateStr)).sort();
  const recent = dates.slice(-RECENT_EMO_OVER_LOOKBACK);
  let checked = false;
  for (const d of recent) {
    const v = raw.get(d);
    if (v == null || !Number.isFinite(Number(v))) continue;
    checked = true;
    if (Number(v) >= RECENT_EMO_OVER_MAX) return { overheated: true, date: d, value: Number(v) };
  }
  return checked ? { overheated: false, recent } : null;
};

// 冰点递减门禁（路径B，2026-12-02 用户新增）：往前数三个交易日（T-3、T-2、T-1）的科技情绪指数收盘值
// 必须依次递减——T-3 为最近三天最高、T-2 第二高、T-1 最低，且 T-1（昨日）< -20（情绪冰点），
// 今日盘中回暖（个股率先冲高达标）才买入。
// 与路径A 并行生效（满足其一即可出手，2026-12-02 用户改）：路径B 允许 T-2 ≥ 20 的
// 「高位连涨后快速回落至冰点」形态（路径A 会拦住）。
// 返回 { ok, seq, reason }：seq 为 [T-3, T-2, T-1] 序列（value 缺失时为 null，此时不放行）
const getIceDeclineSequence = (dateStr) => {
  const raw = getTechEmotionRawMap();
  const dates = getTechIndexDates().filter((d) => d < String(dateStr)).sort();
  const seq = dates.slice(-ICE_SEQ_LOOKBACK).map((d) => {
    const v = raw.get(d);
    return { date: d, value: v != null && Number.isFinite(Number(v)) ? Number(v) : null };
  });
  if (seq.length < ICE_SEQ_LOOKBACK) return { ok: false, seq, reason: `近三日情绪数据不足（仅 ${seq.length} 日）` };
  if (seq.some((x) => x.value == null)) return { ok: false, seq, reason: '近三日情绪数据缺失' };
  const [d3, d2, d1] = seq.map((x) => x.value);
  if (!(d3 > d2 && d2 > d1)) return { ok: false, seq, reason: '近三日情绪非依次递减' };
  if (!(d1 < PREV_EMO_ICE_MAX)) return { ok: false, seq, reason: `昨日情绪 ${d1.toFixed(2)} 未低于 ${PREV_EMO_ICE_MAX}` };
  return { ok: true, seq, reason: '' };
};

// 触发时点的盘中科技情绪：取「时间桶分钟 ≤ 触发分钟」的最近一个 5 分钟桶的 techEmotion
// （如 09:31 触发 → 取 09:30 桶情绪）；缺失返回 null（数据不足不拦截）
const buildBucketEmoList = (timeBuckets) => timeBuckets
  .map((b) => ({ minute: Number(b.minute), emo: b.techEmotion != null && !Number.isNaN(Number(b.techEmotion)) ? Number(b.techEmotion) : null }))
  .filter((x) => Number.isFinite(x.minute))
  .sort((a, b) => a.minute - b.minute);
const getTechEmotionAt = (bucketEmoList, minute) => {
  let emo = null;
  for (const x of bucketEmoList) {
    if (x.minute > minute) break;
    if (x.emo != null) emo = x.emo;
  }
  return emo;
};

// 板块门禁（2026-12-25 用户新增，仅回测）：逐桶提取「半导体 / 光通信」板块涨幅（blockRanking.all 的 avgChange）
const buildSectorGateSeries = (timeBuckets) => timeBuckets
  .map((b) => {
    const all = (b.blockRanking && Array.isArray(b.blockRanking.all)) ? b.blockRanking.all : [];
    const vals = SECTOR_GATE_BLOCKS.map((name) => {
      const hit = all.find((x) => x && normBlockName(x.blockName) === normBlockName(name));
      return { name, pct: hit && Number.isFinite(Number(hit.avgChange)) ? Number(hit.avgChange) : null };
    });
    return { minute: Number(b.minute), vals };
  })
  .filter((x) => Number.isFinite(x.minute))
  .sort((a, b) => a.minute - b.minute);

// 某分钟时点的板块门禁状态：两个板块涨幅均有数据且同时 < 阈值 → 拦截（数据缺失不拦截，与其它过滤器口径一致）
const getSectorGateAt = (series, minute) => {
  let cur = null;
  for (const x of series) {
    if (x.minute > minute) break;
    cur = x;
  }
  if (!cur) return { blocked: false, vals: SECTOR_GATE_BLOCKS.map((n) => ({ name: n, pct: null })) };
  const known = cur.vals.filter((v) => v.pct != null);
  const blocked = known.length === SECTOR_GATE_BLOCKS.length && known.every((v) => v.pct < SECTOR_GATE_MIN_PCT);
  return { blocked, vals: cur.vals };
};

// 条件打破时点：从 fromMinute 起（含）第一个「非同时 < 阈值」的桶分钟；买点时段内始终未打破返回 null
const findSectorGateOpenMinute = (series, fromMinute, buyMax) => {
  for (const x of series) {
    if (x.minute < fromMinute) continue;
    if (!getSectorGateAt(series, x.minute).blocked) return x.minute;
    if (x.minute >= buyMax) return null;
  }
  return null;
};

// 个股在目标分钟时点的分时点（取 ≤ 目标分钟的最近一个 1 分钟分时；缺失返回 null）
const pointAtMinuteOf = (pts, minute) => {
  if (!pts || !Array.isArray(pts.points)) return null;
  let hit = null;
  for (const p of pts.points) {
    if (p.minute > minute) break;
    hit = p;
  }
  return hit;
};

// 个股「当下」总市值（元）：优先回测通用估值缓存 marketValue（财联社 mc，缺总市值的旧记录由
// ensureBacktestValuation 自动补拉），回退自选股估值快照 marketValue。均缺失返回 null
const totalMvNowOf = (code) => {
  const bt = getBacktestValuationMap().get(code);
  if (bt && Number.isFinite(Number(bt.marketValue)) && Number(bt.marketValue) > 0) {
    return Number(bt.marketValue);
  }
  const watch = getValuationMap().get(code);
  if (watch && Number.isFinite(Number(watch.marketValue)) && Number(watch.marketValue) > 0) {
    return Number(watch.marketValue);
  }
  return null;
};

// 个股总市值（亿元，按目标日股价折算：总股本近似不变、市值 ∝ 股价）：
//   当下总市值 ÷ 当下收盘价 × 目标日收盘价。估值或日K缺失返回 null（数据不足，不拦截——与其它过滤器口径一致）
// 2026-11-28 用户明确口径：按「个股」总市值 ≥ 300 亿过滤（只买中盘/权重股，不要小盘股），
//   而非板块整体市值——实测全部置顶板块整体市值均远超 300 亿（最小 mpo 1312 亿），按板块口径
//   华正新材（总市值 196 亿，属华为/CCL 板块）永远拦不住
const stockTotalMvYiAt = (code, dateStr) => {
  const mcNow = totalMvNowOf(code);
  if (mcNow == null) return null;
  const baseClose = getStockCloseOnOrBefore(code, 99999999);
  const targetClose = getStockCloseOnOrBefore(code, dateStr);
  if (!(baseClose > 0) || !(targetClose > 0)) return null;
  return round2((mcNow / baseClose) * targetClose / 1e8);
};

// 个股当日分时（1 分钟级，懒加载缓存；每日清空）——供「率先达到 n%」分钟回溯
const buildDayTlineCache = () => ({ map: new Map() });
const getDayTline = async (cache, code, dateNum) => {
  if (cache.map.has(code)) return cache.map.get(code);
  let pts = null;
  try {
    const t = await loadTlinePoints(code, dateNum);
    if (t && t.preclose > 0 && Array.isArray(t.points) && t.points.length > 0) {
      pts = {
        preclose: t.preclose,
        points: t.points
          .filter((p) => p && p.minute != null && p.lastPx > 0)
          .map((p) => ({
            minute: parseInt(p.minute, 10),
            lastPx: parseFloat(p.lastPx),
            pct: ((parseFloat(p.lastPx) - t.preclose) / t.preclose) * 100,
          }))
          .filter((p) => Number.isFinite(p.minute))
          .sort((a, b) => a.minute - b.minute),
      };
    }
  } catch (e) { /* 分时缺失按无候选处理 */ }
  cache.map.set(code, pts);
  return pts;
};

// 买点时段（可由策略覆盖；冰点反弹-率先冲击5%-延迟买入 配置 10:30–11:30）
const resolveBuyWindow = (strategy) => {
  const min = Number(strategy && strategy.buyTimeMinMinute);
  const max = Number(strategy && strategy.buyTimeMaxMinute);
  return {
    min: Number.isFinite(min) && min > 0 ? min : BUY_TIME_MIN_MINUTE,
    max: Number.isFinite(max) && max > 0 ? max : BUY_TIME_MAX_MINUTE,
  };
};

// 个股当日「第一个涨幅达到 n%」的分钟事件（默认 9:30–11:30 内首次触及；返回 { minute, px, pct } 或 null）
const firstHitEventOf = (pts, hitPct, buyMin = BUY_TIME_MIN_MINUTE, buyMax = BUY_TIME_MAX_MINUTE) => {
  if (!pts) return null;
  for (const p of pts.points) {
    if (p.minute < buyMin) continue;
    if (p.minute > buyMax) break;
    if (p.pct >= hitPct) return { minute: p.minute, px: p.lastPx, pct: p.pct };
  }
  return null;
};

const buildBuyChecks = ({ prevTechEmotion, recentOver, iceSeq, hitPct, event, poolSize, skippedOverCap, skippedLimitUp, skippedStockCap, skippedTriggerEmo, stockCapYi, triggerEmo, buyMin = BUY_TIME_MIN_MINUTE, buyMax = BUY_TIME_MAX_MINUTE, sectorGate }) => [
  {
    id: 'ice_rebound_prev_ice',
    title: `路径A·经典冰点：前一交易日科技情绪 ≤ ${PREV_EMO_ICE_MAX} 且近两日均 < ${RECENT_EMO_OVER_MAX}`,
    passed: Boolean(prevTechEmotion != null && prevTechEmotion <= PREV_EMO_ICE_MAX && !(recentOver && recentOver.overheated === true)),
    value: `前一日科技情绪 ${prevTechEmotion != null ? Number(prevTechEmotion).toFixed(2) : '--'}（≤ ${PREV_EMO_ICE_MAX}）`
      + (recentOver && recentOver.overheated ? `；${recentOver.date} 科技情绪 ${recentOver.value.toFixed(2)} ≥ ${RECENT_EMO_OVER_MAX} 过热` : ''),
    reason: `路径A（原条件）：前一交易日科技情绪指数收盘值 ≤ ${PREV_EMO_ICE_MAX} 视为情绪冰点，且往前数两个交易日（T-1、T-2）任一日 ≥ ${RECENT_EMO_OVER_MAX} 即视为过热、当日不能出手（数据缺失的日期跳过）`,
  },
  {
    id: 'ice_rebound_decline_seq',
    title: '路径B·近三日依次递减：T-3 > T-2 > T-1 且昨日 < -20（2026-12-02 用户新增）',
    passed: iceSeq?.ok === true,
    value: (iceSeq?.seq || []).map((x) => `${x.date}:${x.value != null ? x.value.toFixed(1) : '--'}`).join(' → ')
      + (iceSeq && !iceSeq.ok && iceSeq.reason ? `（未通过：${iceSeq.reason}）` : ''),
    reason: `路径B（2026-12-02 用户新增）：往前数三个交易日（T-3、T-2、T-1）科技情绪指数收盘值依次递减——T-3 最近三天最高、T-2 第二高、T-1 最低，且 T-1 < ${PREV_EMO_ICE_MAX}；与路径A 并行、满足其一即可出手`,
  },
  {
    id: 'ice_rebound_pool',
    title: '候选池：盯盘页板块涨跌幅「置顶板块」成分股',
    passed: true,
    value: `当日候选 ${poolSize} 只`,
    reason: `候选池 = 置顶板块（${PINNED_BLOCKS.join('、')}）成分股 ∩ 当日自选股回放，不再使用「全量自选科技股」口径；已剔除黑名单个股`,
  },
  {
    id: 'ice_rebound_buy_time',
    title: `买点时段：${fmtMinute(buyMin)}–${fmtMinute(buyMax)}`,
    passed: true,
    value: `触发分钟 ${fmtMinute(event.minute)} 在允许买入时段内`,
    reason: `买点仅在 ${fmtMinute(buyMin)}–${fmtMinute(buyMax)} 内生效；其余逻辑与「冰点反弹-率先冲击${hitPct}%」一致`,
  },
  {
    id: 'ice_rebound_first_hit',
    title: `选股：率先盘中涨幅达到 +${hitPct}%（1 分钟回溯买点）`,
    passed: true,
    value: `${fmtMinute(event.minute)} 首次触及 +${hitPct}%（涨幅 ${gainText(event.pct)}）`
      + (skippedOverCap.length > 0 ? `；超浮动顺延 ${skippedOverCap.map((x) => `${x.name}(${gainText(x.pct)})`).join('、')}` : '')
      + (skippedLimitUp.length > 0 ? `；涨停买不进顺延 ${skippedLimitUp.map((x) => `${x.name}(${gainText(x.pct)})`).join('、')}` : '')
      + (skippedStockCap.length > 0 ? `；总市值不足顺延 ${skippedStockCap.map((x) => `${x.name}(${x.reason})`).join('、')}` : ''),
    reason: `逐 1 分钟回溯分时，取个股当日${fmtMinute(buyMin)}–${fmtMinute(buyMax)}内第一个涨幅达到 +${hitPct}% 的分钟（不严格按 5 分钟桶成交）；跨个股取「首次触及最早」者（同分钟取涨幅更大者），被过滤的候选按触发先后向后顺延`,
  },
  {
    id: 'ice_rebound_float_cap',
    title: `触发涨幅窗口：+${hitPct}% ≤ 触发时涨幅 ≤ +${hitPct + MAX_FLOAT_OVER_HIT}%`,
    passed: true,
    value: `触发时涨幅 ${gainText(event.pct)}（≤ +${hitPct + MAX_FLOAT_OVER_HIT}%）`
      + (skippedTriggerEmo.length > 0 ? `；触发时情绪过热顺延 ${skippedTriggerEmo.map((x) => `${x.name}(${x.emo})`).join('、')}` : ''),
    reason: `最多向上浮动 ${MAX_FLOAT_OVER_HIT} 个点：个股「率先达到 +${hitPct}%」那一刻的涨幅若已 > +${hitPct + MAX_FLOAT_OVER_HIT}%（含 9:30 开盘即超过），该股整日不买、向后顺延其他股票；触发那一刻的盘中科技情绪 ≥ ${TRIGGER_EMO_MAX}（取触发分钟所在 5 分钟桶情绪）同样视为过热、该候选不买顺延（2026-11-28 用户追加；情绪数据缺失不拦截）`,
  },
  {
    id: 'ice_rebound_trigger_emo',
    title: `触发时盘中科技情绪 < ${TRIGGER_EMO_MAX}`,
    passed: true,
    value: `触发时盘中科技情绪 ${triggerEmo != null ? Number(triggerEmo).toFixed(1) : '--'}（< ${TRIGGER_EMO_MAX}）`,
    reason: `触发买点那一刻的盘中科技情绪（取触发分钟所在 5 分钟桶 techEmotion）≥ ${TRIGGER_EMO_MAX} 即视为情绪过热，该候选不买、向后顺延（2026-11-28 用户追加；情绪数据缺失时不拦截）`,
  },
  // 板块门禁检查项（2026-12-25 用户新增）：仅调用方传入 sectorGate 时展示（回测与线上买点诊断均传入，
  // 候选列表等其它路径不受影响）
  ...(sectorGate !== undefined ? [{
    id: 'ice_rebound_sector_gate',
    title: `板块门禁：触发时${SECTOR_GATE_BLOCKS.join('、')}涨幅不同时 < ${SECTOR_GATE_MIN_PCT}%`,
    passed: true,
    value: sectorGate
      ? `触发时 ${sectorGate.triggerVals.map((v) => `${v.name} ${v.pct != null ? gainText(v.pct) : '--'}`).join('、')}（同时 < ${SECTOR_GATE_MIN_PCT}%）→ 延后至 ${fmtMinute(sectorGate.openMinute)} 条件打破（${sectorGate.openVals.map((v) => `${v.name} ${v.pct != null ? gainText(v.pct) : '--'}`).join('、')}）买入`
      : `触发时 ${SECTOR_GATE_BLOCKS.join('、')} 未同时低于 ${SECTOR_GATE_MIN_PCT}%，即时买入`,
    reason: `触发买点那一刻「半导体」「光通信」两板块涨幅（5 分钟桶 blockRanking.all avgChange 口径）同时 < ${SECTOR_GATE_MIN_PCT}% 时暂不买入，等条件打破（任一板块 ≥ ${SECTOR_GATE_MIN_PCT}%）的桶时点再按该时点个股 1 分钟分时价买入（涨幅窗口/涨停等过滤仍按原触发时点判定）；买点时段内始终未打破则当日不买；板块涨幅数据缺失时不拦截（2026-12-25 用户新增，仅回测生效）`,
  }] : []),
  {
    id: 'ice_rebound_stock_cap',
    title: `个股总市值 ≥ ${STOCK_MIN_TOTAL_MV_YI} 亿（只买中盘/权重股）`,
    passed: true,
    value: stockCapYi != null ? `个股总市值 ${stockCapYi} 亿（按当日股价折算）` : '个股估值数据不足，顺延（严格口径）',
    reason: `买入个股自身总市值（按当日股价折算）须 ≥ ${STOCK_MIN_TOTAL_MV_YI} 亿，总市值不足或数据不足的候选均顺延下一只（2026-11-28 用户明确：按个股而非板块整体市值口径，只要中盘/权重股、不要小盘股）`,
  },
  {
    id: 'ice_rebound_not_limit_up',
    title: '涨停过滤：触发时未涨停（涨停价买不进）',
    passed: true,
    value: `触发时涨幅 ${gainText(event.pct)} 未达涨停阈值`,
    reason: '触发分钟已涨停（主板涨幅 > 9.5%、创业/科创板 > 19%）的候选整日不买、向后顺延',
  },
  {
    id: 'ice_rebound_full_position',
    title: '仓位：全仓直接买入',
    passed: true,
    value: `成交价 ${Number(event.px).toFixed(2)}，仓位 100%`,
    reason: '每次买入均全仓、单持仓，未卖出前不再买入其它股票；当日「率先达标」事件仅一次，正持仓错过则当日不再补买',
  },
];

const runIceReboundFirstHitBacktest = async (startDate, endDate, strategyId, onProgress, options = {}) => {
  const strategy = STRATEGIES[strategyId];
  if (!strategy || strategy.iceReboundFirstHitMode !== true) {
    return { success: false, message: `未知「冰点反弹-率先冲击」策略: ${strategyId}` };
  }
  const hitPct = Number(strategy.firstHitPct);
  if (!Number.isFinite(hitPct) || hitPct <= 0) {
    return { success: false, message: `「冰点反弹-率先冲击」策略配置错误（firstHitPct=${strategy.firstHitPct}）` };
  }
  const floatCapPct = hitPct + MAX_FLOAT_OVER_HIT;
  const { min: buyMin, max: buyMax } = resolveBuyWindow(strategy);

  const allDates = getTrainingCampDates();
  const rangeDates = allDates.filter((d) => d >= startDate && d <= endDate).sort();
  const total = rangeDates.length;
  if (total === 0) return { success: false, message: '所选日期范围内无可回测交易日' };

  const positions = [];       // 全仓单持仓（同一时间最多 1 只）
  const trades = [];          // 通用卖点 hook 记账（含盘中大跌强卖）
  const skippedDates = [];
  const seenStocks = new Map();
  const dailyInfos = new Map();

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

    // 当日 EOD（供期末持仓按最近收盘价估算浮盈）；登记回测期间出现过的置顶板块候选股
    dailyInfos.set(dateStr, extractDailyInfo(campData, dateStr));
    const dayPool = new Map(); // code -> { name, changePct(最后桶) }
    for (const bucket of timeBuckets) {
      const minute = Number(bucket.minute);
      for (const sc of bucket.stockChanges || []) {
        if (!sc || !sc.code || EXCLUDED_CODES.has(sc.code)) continue;
        if (!codePinnedBlocks.has(sc.code)) continue; // 候选池 = 置顶板块成分股
        if (!passWatchlistGate(sc.code, dateStr, minute)) continue; // 防止后加自选股污染历史回测
        if (!dayPool.has(sc.code)) dayPool.set(sc.code, { name: sc.name || sc.code, changePct: null });
        dayPool.get(sc.code).name = sc.name || sc.code;
        if (sc.changePct != null) dayPool.get(sc.code).changePct = Number(sc.changePct);
      }
    }
    for (const [code, info] of dayPool) {
      if (!seenStocks.has(code)) seenStocks.set(code, { code, name: info.name });
    }

    if (onProgress) onProgress({ current: di + 1, total, date: dateStr, status: 'running' });
    const replayStocks = await buildReplayStocksWithTline(campData, dateStr);

    // 买点情绪门禁（2026-12-02 用户改：新旧两路径并行，满足其一即可出手）
    // 路径A（原条件）：前一交易日科技情绪 ≤ -20 且近两日（T-1、T-2）均 < 20（无过热）；
    // 路径B（新增）：近三日科技情绪依次递减（T-3 > T-2 > T-1）且昨日 < -20 → 今日盘中回暖可出手
    const iceSeq = getIceDeclineSequence(dateStr);
    const prevTechEmotion = campData.prevDayTechEmotion != null && Number.isFinite(Number(campData.prevDayTechEmotion))
      ? Number(campData.prevDayTechEmotion)
      : null;
    const recentOver = hasRecentEmotionOverheated(dateStr);
    if (recentOver && !Array.isArray(recentOver.recent)) {
      recentOver.recent = getTechIndexDates().filter((d) => d < String(dateStr)).sort().slice(-RECENT_EMO_OVER_LOOKBACK);
    }
    const classicGateOpen = prevTechEmotion != null && prevTechEmotion <= PREV_EMO_ICE_MAX
      && !(recentOver && recentOver.overheated === true);
    const gateOpen = classicGateOpen || iceSeq.ok;

    // 当日 1 分钟分时缓存（懒加载，每日清空控制内存）
    const dayTline = buildDayTlineCache();
    clearTlineCache();

    // ---- 确定当日「率先达标」事件序列：候选按「第一个达到 n% 的分钟」升序，逐个过滤（顺延）----
    // 候选 = 置顶板块候选池中「当日最高涨幅曾 ≥ n%（日K口径预筛；缺失时保守保留）」的个股
    // 2026-11-28 用户改：当日卖出后仍可继续买入——保存全部通过过滤的事件（passingEvents），
    //   卖出后顺延消费下一只（不再只取第一个通过者）
    const passingEvents = [];
    let dayEventIdx = 0; // 已消费的事件指针
    let poolSize = 0;
    const skippedOverCap = [];
    const skippedLimitUp = [];
    const skippedStockCap = [];
    const skippedTriggerEmo = [];
    const bucketEmoList = buildBucketEmoList(timeBuckets);
    const sectorGateSeries = buildSectorGateSeries(timeBuckets); // 板块门禁（2026-12-25 用户新增，仅回测）
    // 2026-12-08 修复：事件序列改为「当日空仓时懒构建」——开盘即空仓的在第一个可买桶构建；
    //   隔夜持仓、当日盘中才卖出的，卖出后同样构建（此前事件序列被「开盘必须空仓」条件拦住，
    //   隔夜持仓当日卖出后整天不再买入。实例：20261208 隔夜持仓 锐捷网络 09:30 跌破成本线卖出后，
    //   当日 盛合晶微 09:58 率先冲 +5% 的买点被漏掉，回测当日无交易）
    let eventsBuilt = false;  // 当日事件序列是否已构建（空仓后只构建一次）
    let eventsFromMinute = 0; // 买点事件下界：当日卖出后只允许「卖出分钟之后」触发的达标事件（避免用更早的分钟价补买）
    const buildDayEvents = async () => {
      eventsBuilt = true;
      if (!gateOpen || dayPool.size === 0) return;
      const potential = [];
      // 当日（盘中）跳过「日K最高涨幅」预筛：日K缓存中的当日最高价是首次拉取时的盘中快照、盘中不会刷新，
      // 早盘缓存的高点会低于后续盘中新高（如 20261228 宏和科技 10:00 缓存最高涨幅 <5%、10:10 才首次冲 +5%），
      // 继续用它预筛会把当日真正达标的候选误剔除；当日直接全部保留，由 1 分钟分时判定首次达标
      const skipHighPrefilter = String(dateStr) >= dayjs().format('YYYYMMDD');
      for (const [code, info] of dayPool) {
        if (!skipHighPrefilter) {
          const highChg = stockHighChangeAt(code, dateStr);
          if (highChg != null && Number.isFinite(Number(highChg)) && Number(highChg) < hitPct) continue; // 全天最高都没到 n%，不可能率先达标
        }
        potential.push({ code, name: info.name });
      }
      poolSize = potential.length;
      if (potential.length > 0) {
        // 候选估值/日K预拉取（个股总市值门槛用）：候选池预筛对日K缺失的个股「保守保留」，
        // 但市值折算依赖日K（当下收盘价/目标日收盘价），不补齐会算出 null；
        // 市值门槛为严格口径（用户要求只买总市值 ≥ 300 亿），数据不足一律顺延
        try { await ensureBacktestValuation(potential.map((c) => c.code)); } catch (e) { /* 拉取失败按缺失处理 */ }
        try { await ensureBarsForCodes(potential.map((c) => c.code)); } catch (e) { /* 拉取失败按缺失处理 */ }
        // 仅对潜在候选加载 1 分钟分时并计算首个达标分钟
        await batchParallel(potential, async (c) => {
          c.pts = await getDayTline(dayTline, c.code, dateNum);
        }, 8);
        const events = [];
        for (const c of potential) {
          const ev = firstHitEventOf(c.pts, hitPct, buyMin, buyMax);
          // pts 一并携带：板块门禁延后买入时需按「条件打破时点」回查个股 1 分钟分时价
          if (ev) events.push({ code: c.code, name: c.name, event: ev, pts: c.pts });
        }
        // 触发先后排序（同分钟取涨幅更大者）
        events.sort((a, b) => (a.event.minute - b.event.minute) || (b.event.pct - a.event.pct));
        for (const cand of events) {
          // ① 涨幅窗口：触发那一刻涨幅 > n+3（含开盘即超过）→ 整日不买，顺延下一只
          if (cand.event.pct > floatCapPct) {
            skippedOverCap.push({ code: cand.code, name: cand.name, pct: round2(cand.event.pct) });
            continue;
          }
          // ② 涨停过滤：触发分钟已涨停（涨停价买不进）→ 顺延下一只
          if (isLimitUpAtBuy(cand.code, cand.event.pct)) {
            skippedLimitUp.push({ code: cand.code, name: cand.name, pct: round2(cand.event.pct) });
            continue;
          }
          // ③ 触发时盘中科技情绪 ≥ 30（2026-11-28 用户追加）：触发那一刻的盘中科技情绪已过热 → 该候选不买、顺延
          const triggerEmo = getTechEmotionAt(bucketEmoList, cand.event.minute);
          if (triggerEmo != null && triggerEmo >= TRIGGER_EMO_MAX) {
            skippedTriggerEmo.push({ code: cand.code, name: cand.name, emo: round2(triggerEmo), minute: cand.event.minute });
            continue;
          }
          // ④ 个股总市值 ≥ 300 亿（2026-11-28 用户明确：按「个股」总市值过滤，只买中盘/权重股，
          //    不要小盘股——华正新材总市值 196 亿、华胜天成 229 亿这类均拦住；总市值按当日股价折算；
          //    严格口径：市值数据不足的候选同样顺延，不放过未验证的小市值股）
          const stockCapYi = stockTotalMvYiAt(cand.code, dateStr);
          if (stockCapYi == null || stockCapYi < STOCK_MIN_TOTAL_MV_YI) {
            skippedStockCap.push({
              code: cand.code,
              name: cand.name,
              reason: stockCapYi != null ? `总市值${stockCapYi}亿` : '市值数据不足',
            });
            continue;
          }
          passingEvents.push({ ...cand, stockCapYi, triggerEmo }); // 通过全部过滤 → 进入当日可买事件序列（按触发先后）
        }
      }
    };

    for (let bi = 0; bi < timeBuckets.length; bi += 1) {
      const bucket = timeBuckets[bi];
      const minute = Number(bucket.minute);

      // ---- 卖出（与「3日涨幅最大&三日情绪-30快进快出」通用卖点一致：通用 7 条件 + 盘中大跌强卖）----
      const tradesBeforeSell = trades.length;
      await generalSellPositions({ positions, strategy, bi, replayStocks, timeBuckets, dateStr, dateDisplay, singleTrades: trades });
      // 当日卖出后更新买点事件下界：只允许卖出分钟之后触发的达标事件（隔夜持仓早盘卖出也适用）
      for (let ti = tradesBeforeSell; ti < trades.length; ti += 1) {
        const st = trades[ti];
        if (!st || st.sellDate !== dateStr || !st.sellTime) continue;
        const sellMinute = parseInt(String(st.sellTime).replace(':', ''), 10);
        if (Number.isFinite(sellMinute) && sellMinute > eventsFromMinute) eventsFromMinute = sellMinute;
      }

      // ---- 买入：空仓且已到达事件触发所在桶（事件分钟 ≤ 本桶分钟）时，按回溯到的达标分钟价成交
      //      （2026-11-28 用户改：当日卖出后仍可继续买入——同桶卖出后即可顺延消费事件序列中的下一只，
      //      全仓单持仓口径不变：同一时刻最多持 1 只；2026-12-08 修复：事件序列改为空仓时懒构建）----
      if (positions.length > 0) continue;
      if (!Number.isFinite(minute) || minute < buyMin || minute > buyMax) continue;
      if (!eventsBuilt) await buildDayEvents();
      if (passingEvents.length === 0) continue;
      // 顺延掉「卖出分钟之前（含）已触发」的事件：隔夜持仓当日卖出后，不得用更早的分钟价补买
      while (dayEventIdx < passingEvents.length && passingEvents[dayEventIdx].event.minute <= eventsFromMinute) {
        dayEventIdx += 1;
      }
      const dayEvent = passingEvents[dayEventIdx];
      if (!dayEvent || minute < dayEvent.event.minute) continue;
      // ⑤ 板块门禁（2026-12-25 用户新增，仅回测）：触发买点那一刻「半导体/光通信」涨幅同时 < -1%
      //    → 暂不买，等条件打破（任一板块 ≥ -1%）的桶时点再按该时点个股 1 分钟分时价买入；
      //    买点时段内条件始终未打破则该事件当日不成交（保持未消费，后续桶继续等待）
      let event = dayEvent.event;
      let sectorGate = null;
      const gateAtTrigger = getSectorGateAt(sectorGateSeries, dayEvent.event.minute);
      if (gateAtTrigger.blocked) {
        const openMinute = findSectorGateOpenMinute(sectorGateSeries, dayEvent.event.minute, buyMax);
        if (openMinute == null || minute < openMinute) continue;
        const hitPoint = pointAtMinuteOf(dayEvent.pts, openMinute);
        if (!hitPoint) continue; // 打破时点个股分时缺失 → 放弃成交（保持未消费）
        event = { minute: openMinute, px: hitPoint.lastPx, pct: hitPoint.pct };
        sectorGate = {
          triggerVals: gateAtTrigger.vals,
          openMinute,
          openVals: getSectorGateAt(sectorGateSeries, openMinute).vals,
        };
      }
      dayEventIdx += 1; // 消费该事件（后续卖出后顺延到下一只）

      const { code, name, stockCapYi, triggerEmo } = dayEvent;
      const pos = {
        code,
        stockName: name,
        buyDate: dateStr,
        buyDateDisplay: dateDisplay,
        buyTime: fmtMinute(event.minute),
        buyPrice: round2(event.px),
        buyChange: round2(event.pct),
        metric: round2(event.pct),
        weight: 1,
        buyInfo: {
          prevTechEmotion,
          recentOver,
          iceSeq,
          hitPct,
          triggerMinute: event.minute,
          poolSize,
          skippedOverCap,
          skippedLimitUp,
          skippedStockCap,
          skippedTriggerEmo,
          stockCapYi,
          triggerEmo,
          sectorGate,
        },
      };
      const seqText = (iceSeq.seq || []).map((x) => `${x.date}:${x.value != null ? x.value.toFixed(1) : '--'}`).join(' → ');
      const recentText = (recentOver?.recent || []).map((d) => `${d}:${getTechEmotionRawMap().get(d) != null ? Number(getTechEmotionRawMap().get(d)).toFixed(1) : '--'}`).join('、') || '数据不足';
      pos.buyReason = (classicGateOpen
        ? `情绪门禁路径A（经典冰点）：前一交易日科技情绪 ${prevTechEmotion != null ? prevTechEmotion.toFixed(2) : '--'} ≤ ${PREV_EMO_ICE_MAX}，近两日无过热（${recentText} 均 < ${RECENT_EMO_OVER_MAX}）`
        : `情绪门禁路径B（递减冰点，2026-12-02 新增）：近三日科技情绪依次递减（${seqText}），昨日科技情绪 ${prevTechEmotion != null ? prevTechEmotion.toFixed(2) : '--'} < ${PREV_EMO_ICE_MAX}`)
        + `，今日回暖出手`
        + `，买点时段 ${fmtMinute(buyMin)}–${fmtMinute(buyMax)}`
        + `，置顶板块候选 ${name} 于 ${fmtMinute(dayEvent.event.minute)} 率先盘中涨幅达到 +${hitPct}%（${gainText(dayEvent.event.pct)} ≤ +${floatCapPct}%）`
        + `${triggerEmo != null ? `，触发时盘中科技情绪 ${Number(triggerEmo).toFixed(1)} < ${TRIGGER_EMO_MAX}` : ''}`
        + `${stockCapYi != null ? `，个股总市值 ${stockCapYi} 亿 ≥ ${STOCK_MIN_TOTAL_MV_YI} 亿（只买中盘/权重股）` : ''}`
        + `，按 1 分钟回溯价 ${pos.buyPrice.toFixed(2)} 全仓买入`
        + `${skippedOverCap.length > 0 ? `；超浮动顺延 ${skippedOverCap.map((x) => x.name).join('、')}` : ''}`
        + `${skippedLimitUp.length > 0 ? `；涨停顺延 ${skippedLimitUp.map((x) => x.name).join('、')}` : ''}`
        + `${skippedTriggerEmo.length > 0 ? `；触发时情绪过热顺延 ${skippedTriggerEmo.map((x) => `${x.name}(${x.emo})`).join('、')}` : ''}`
        + `${skippedStockCap.length > 0 ? `；总市值不足顺延 ${skippedStockCap.map((x) => `${x.name}(${x.reason})`).join('、')}` : ''}`
        + `${sectorGate ? `；触发时${sectorGate.triggerVals.map((v) => `${v.name}${v.pct != null ? gainText(v.pct) : '--'}`).join('、')}同时 < ${SECTOR_GATE_MIN_PCT}%，延后至 ${fmtMinute(sectorGate.openMinute)} 条件打破（${sectorGate.openVals.map((v) => `${v.name}${v.pct != null ? gainText(v.pct) : '--'}`).join('、')}）再买入` : ''}`
        + `；卖点与「3日涨幅最大&三日情绪-30快进快出」通用卖点基本一致（差异：跌破成本价即卖，costLinePct=0）`;
      pos.buyChecks = buildBuyChecks({ prevTechEmotion, recentOver, iceSeq, hitPct, event, poolSize, skippedOverCap, skippedLimitUp, skippedStockCap, skippedTriggerEmo, stockCapYi, triggerEmo, buyMin, buyMax, sectorGate });
      positions.push(pos);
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

// 线上实时分时加载（2026-11-28 用户要求）：与 getDayTline 的 pts 转换完全一致，差异仅在
// loadTlinePoints 传 { strict: true }——线上无缓存实时拉（雪球/财联社/同花顺分源兜底严格重试），
// 保证线上诊断每个周期拿到的都是最新 1 分钟分时；strict=false 时走回测同款缓存路径
const getDayTlineStrict = async (cache, code, dateNum) => {
  if (cache.map.has(code)) return cache.map.get(code);
  let pts = null;
  try {
    const t = await loadTlinePoints(code, dateNum, { strict: true });
    if (t && t.preclose > 0 && Array.isArray(t.points) && t.points.length > 0) {
      pts = {
        preclose: t.preclose,
        points: t.points
          .filter((p) => p && p.minute != null && p.lastPx > 0)
          .map((p) => ({
            minute: parseInt(p.minute, 10),
            lastPx: parseFloat(p.lastPx),
            pct: ((parseFloat(p.lastPx) - t.preclose) / t.preclose) * 100,
          }))
          .filter((p) => Number.isFinite(p.minute))
          .sort((a, b) => a.minute - b.minute),
      };
    }
  } catch (e) { /* 分时缺失按无候选处理 */ }
  cache.map.set(code, pts);
  return pts;
};

// ============================================================
// 线上实时买点信号（2026-11-28 用户要求：把回测当日买点事件判定搬到线上实时诊断）
// 逻辑与 runIceReboundFirstHitBacktest 当日买点部分（事件确定段）完全一致：
//   门禁（2026-12-02 用户改：路径A 前一日 ≤ -20 且近两日均 < 20，与 路径B 近三日依次递减 T-3 > T-2 > T-1
//   且昨日 < -20 并行，满足其一即可）→ 置顶板块候选池 ∩ 自选股门禁
//   → 日K最高涨幅 ≥ 5% 预筛（缺失保守保留）→ 1 分钟分时首个达标（strict=true 实时拉取）
//   → 事件按触发分钟升序逐个过滤顺延（涨幅窗口/涨停/触发时盘中情绪/个股总市值；excludeCodes 中的
//   候选直接跳过顺延），第一个通过者即当日买点事件 dayEvent。
//   ⑤ 板块门禁（2026-12-25 用户新增，与回测同口径）：触发买点那一刻「半导体/光通信」涨幅同时 < -1%
//   → 暂不买，等条件打破（任一板块 ≥ -1%）的桶时点再按该时点个股 1 分钟分时价买入；条件尚未打破
//   （或买点时段内不会再打破）→ 本轮不出信号，下一轮诊断重判。
// 候选列表（2026-11-29 用户要求）：与门禁/买点事件解耦，情绪门禁、时间门禁等前置检查未通过时
//   也照常返回 candidates——「当日首次达到 n% 时涨幅在 [n%, n+3%]」或「最新涨幅在 [n%, n+3%]」，
//   且个股总市值 ≥ 300 亿的全部个股。
// 无并发保护（调用方负责）；不做任何通知/推送，仅返回判定结果
// ============================================================
const getIceReboundBuySignal = async ({ dateStr, strategyId = 'ice_rebound_first_hit_5', excludeCodes = [], strict = true, noCache = false } = {}) => {
  const strategy = STRATEGIES[strategyId];
  if (!strategy || strategy.iceReboundFirstHitMode !== true) {
    return { success: false, message: `未知「冰点反弹-率先冲击」策略: ${strategyId}` };
  }
  const hitPct = Number(strategy.firstHitPct);
  if (!Number.isFinite(hitPct) || hitPct <= 0) {
    return { success: false, message: `「冰点反弹-率先冲击」策略配置错误（firstHitPct=${strategy.firstHitPct}）` };
  }
  const floatCapPct = hitPct + MAX_FLOAT_OVER_HIT;
  const { min: buyMin, max: buyMax } = resolveBuyWindow(strategy);
  const excludeSet = new Set((Array.isArray(excludeCodes) ? excludeCodes : []).map((c) => String(c)));

  const dateNum = parseInt(String(dateStr), 10);
  // noCache（2026-12-26 用户新增「模式诊断」手动即时重算）：无缓存纯实时——
  // 回放数据（候选池/分时桶）全部重新在线拉取；个股 1 分钟分时强制走 strict 无缓存路径。
  // 2026-12-26 用户改：估值（总市值/历史日K）不重拉、走缓存——估值变化极慢，重拉白白拖慢诊断；
  // 情绪指数与涨幅数据（分时/当日K线最高涨幅）仍必须实时
  const effectiveStrict = strict === true || noCache === true;
  // 当日标记：日K盘中会新增当日K线（最高涨幅实时变化），noCache 时当日强制重拉；历史日期不可变走缓存
  const isToday = String(dateStr) >= dayjs().format('YYYYMMDD');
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
  if (timeBuckets.length === 0) {
    return { success: false, message: '无时间桶数据' };
  }

  // 买点情绪门禁：与回测一致（2026-12-02 用户改：路径A 经典冰点 与 路径B 近三日依次递减 并行，满足其一即可）
  const iceSeq = getIceDeclineSequence(dateStr);
  const prevTechEmotion = campData.prevDayTechEmotion != null && Number.isFinite(Number(campData.prevDayTechEmotion))
    ? Number(campData.prevDayTechEmotion)
    : null;
  const recentOver = hasRecentEmotionOverheated(dateStr);
  if (recentOver && !Array.isArray(recentOver.recent)) {
    recentOver.recent = getTechIndexDates().filter((d) => d < String(dateStr)).sort().slice(-RECENT_EMO_OVER_LOOKBACK);
  }
  const classicGateOpen = prevTechEmotion != null && prevTechEmotion <= PREV_EMO_ICE_MAX
    && !(recentOver && recentOver.overheated === true);
  const gateOpen = classicGateOpen || iceSeq.ok;

  // 候选池：当日回放桶 ∩ 置顶板块成分 ∩ 自选股门禁（与回测完全一致）
  // 同时记录「当日最新涨幅」与「首次达到 n% 的桶分钟」：候选列表（不受门禁影响）直接复用，
  // 无需额外拉取 1 分钟分时
  const dayPool = new Map();
  for (const bucket of timeBuckets) {
    const minute = Number(bucket.minute);
    for (const sc of bucket.stockChanges || []) {
      if (!sc || !sc.code || EXCLUDED_CODES.has(sc.code)) continue;
      if (!codePinnedBlocks.has(sc.code)) continue; // 候选池 = 置顶板块成分股
      if (!passWatchlistGate(sc.code, dateStr, minute)) continue;
      if (!dayPool.has(sc.code)) {
        dayPool.set(sc.code, { name: sc.name || sc.code, changePct: null, firstHitMinute: null, firstHitPct: null });
      }
      const rec = dayPool.get(sc.code);
      rec.name = sc.name || sc.code;
      if (sc.changePct == null || !Number.isFinite(Number(sc.changePct))) continue;
      const chg = Number(sc.changePct);
      rec.changePct = chg;
      if (rec.firstHitMinute == null && chg >= hitPct) {
        rec.firstHitMinute = minute;
        rec.firstHitPct = chg;
      }
    }
  }

  let dayEvent = null; // { code, name, event: { minute, px, pct }, stockCapYi, triggerEmo }
  let potentialCount = 0;
  const skippedOverCap = [];
  const skippedLimitUp = [];
  const skippedStockCap = [];
  const skippedTriggerEmo = [];
  const bucketEmoList = buildBucketEmoList(timeBuckets);
  const sectorGateSeries = buildSectorGateSeries(timeBuckets); // 板块门禁（2026-12-25 用户新增，与回测同口径）
  if (gateOpen && dayPool.size > 0) {
    // 预筛：日K最高涨幅曾 ≥ n%（缺失时保守保留）；当日盘中跳过（日K当日最高价缓存不会随盘中新高刷新）
    const potential = [];
    const skipHighPrefilter = String(dateStr) >= dayjs().format('YYYYMMDD');
    for (const [code, info] of dayPool) {
      if (!skipHighPrefilter) {
        const highChg = stockHighChangeAt(code, dateStr);
        if (highChg != null && Number.isFinite(Number(highChg)) && Number(highChg) < hitPct) continue;
      }
      potential.push({ code, name: info.name });
    }
    potentialCount = potential.length;
    if (potential.length > 0) {
      // 候选估值/日K预拉取（个股总市值门槛用，与回测一致；拉取失败按缺失处理、严格顺延）
      // 2026-12-26 用户改：估值走缓存不重拉（财联社总市值变化极慢，重拉徒增耗时）；
      // 日K仅当日 noCache 时强制重拉——当日K线最高涨幅是「日K最高涨幅 ≥ n%」预筛的实时输入，
      // 盘中新高随时变化；历史日期K线不可变，直接用缓存
      try { await ensureBacktestValuation(potential.map((c) => c.code)); } catch (e) { /* 拉取失败按缺失处理 */ }
      try { await ensureBarsForCodes(potential.map((c) => c.code), { force: noCache && isToday }); } catch (e) { /* 拉取失败按缺失处理 */ }
      // 仅对潜在候选加载 1 分钟分时（strict=true 走线上实时无缓存路径）并计算首个达标分钟
      const dayTline = buildDayTlineCache();
      await batchParallel(potential, async (c) => {
        c.pts = !effectiveStrict
          ? await getDayTline(dayTline, c.code, dateNum)
          : await getDayTlineStrict(dayTline, c.code, dateNum);
      }, 8);
      const events = [];
      for (const c of potential) {
        const ev = firstHitEventOf(c.pts, hitPct, buyMin, buyMax);
        // pts 一并携带：板块门禁延后买入时需按「条件打破时点」回查个股 1 分钟分时价（与回测同口径）
        if (ev) events.push({ code: c.code, name: c.name, event: ev, pts: c.pts });
      }
      // 触发先后排序（同分钟取涨幅更大者），逐个过滤顺延
      events.sort((a, b) => (a.event.minute - b.event.minute) || (b.event.pct - a.event.pct));
      for (const cand of events) {
        // ⓪ 已排除候选（excludeCodes：线上为当日已推送过的候选，直接顺延下一只；2026-12-23 用户改：持仓股不再排除）
        if (excludeSet.has(String(cand.code))) continue;
        // ① 涨幅窗口：触发那一刻涨幅 > n+3（含开盘即超过）→ 整日不买，顺延下一只
        if (cand.event.pct > floatCapPct) {
          skippedOverCap.push({ code: cand.code, name: cand.name, pct: round2(cand.event.pct) });
          continue;
        }
        // ② 涨停过滤：触发分钟已涨停（涨停价买不进）→ 顺延下一只
        if (isLimitUpAtBuy(cand.code, cand.event.pct)) {
          skippedLimitUp.push({ code: cand.code, name: cand.name, pct: round2(cand.event.pct) });
          continue;
        }
        // ③ 触发时盘中科技情绪 ≥ 30：触发那一刻盘中情绪过热 → 顺延
        const triggerEmo = getTechEmotionAt(bucketEmoList, cand.event.minute);
        if (triggerEmo != null && triggerEmo >= TRIGGER_EMO_MAX) {
          skippedTriggerEmo.push({ code: cand.code, name: cand.name, emo: round2(triggerEmo), minute: cand.event.minute });
          continue;
        }
        // ④ 个股总市值 ≥ 300 亿（严格口径：市值不足或数据不足均顺延）
        const stockCapYi = stockTotalMvYiAt(cand.code, dateStr);
        if (stockCapYi == null || stockCapYi < STOCK_MIN_TOTAL_MV_YI) {
          skippedStockCap.push({
            code: cand.code,
            name: cand.name,
            reason: stockCapYi != null ? `总市值${stockCapYi}亿` : '市值数据不足',
          });
          continue;
        }
        // ⑤ 板块门禁（2026-12-25 用户新增，2026-12-25 同步线上，与回测同口径）：触发买点那一刻
        //    「半导体/光通信」涨幅同时 < -1% → 暂不买，等条件打破（任一板块 ≥ -1%）的桶时点再按
        //    该时点个股 1 分钟分时价买入；条件尚未打破（或买点时段内不会再打破）→ 本轮不出信号，
        //    下一轮诊断重判（线上每轮独立判定，条件打破后自动按触发先后补发最早的延后事件）
        const gateAtTrigger = getSectorGateAt(sectorGateSeries, cand.event.minute);
        if (gateAtTrigger.blocked) {
          const openMinute = findSectorGateOpenMinute(sectorGateSeries, cand.event.minute, buyMax);
          if (openMinute == null) continue; // 条件仍未打破 → 本轮不买，下一轮重判
          const hitPoint = pointAtMinuteOf(cand.pts, openMinute);
          if (!hitPoint) continue; // 打破时点分时缺失 → 顺延下一只
          dayEvent = {
            ...cand,
            event: { minute: openMinute, px: hitPoint.lastPx, pct: hitPoint.pct },
            stockCapYi,
            triggerEmo,
            sectorGate: {
              triggerVals: gateAtTrigger.vals,
              openMinute,
              openVals: getSectorGateAt(sectorGateSeries, openMinute).vals,
            },
          };
          break;
        }
        dayEvent = { ...cand, stockCapYi, triggerEmo };
        break;
      }
    }
  }

  // ===== 展示候选列表（2026-11-29 用户要求）=====
  // 情绪门禁 / 时间门禁等前置检查未通过时也照常展示候选列表；列表口径（与买点事件判定解耦）：
  //   ① 当日「首次达到 +n% 时的涨幅」落在触发窗口 [+n%, +(n+3)%]（策略真正的涨幅条件，盘中冲过后
  //      尾盘涨到涨停也保留在列表中 → 「一直都有展示」）；
  //   ② 或当日最新涨幅仍在该窗口内（兼容实时口径）；
  //   两种口径满足其一即可，且个股总市值 ≥ 300 亿。
  const candidates = [];
  const displayPool = [];
  for (const [code, info] of dayPool) {
    const pct = info.changePct;
    const pctNum = pct == null || !Number.isFinite(Number(pct)) ? null : Number(pct);
    const hitInWindow = info.firstHitMinute != null && info.firstHitPct != null && info.firstHitPct <= floatCapPct;
    const curInWindow = pctNum != null && pctNum >= hitPct && pctNum <= floatCapPct;
    if (!hitInWindow && !curInWindow) continue;
    displayPool.push({ ...info, code, pct: pctNum });
  }
  if (displayPool.length > 0) {
    try { await ensureBacktestValuation(displayPool.map((c) => c.code)); } catch (e) { /* 拉取失败按缺失处理 */ }
    try { await ensureBarsForCodes(displayPool.map((c) => c.code)); } catch (e) { /* 拉取失败按缺失处理 */ }
    for (const c of displayPool) {
      const stockCapYi = stockTotalMvYiAt(c.code, dateStr);
      if (stockCapYi == null || stockCapYi < STOCK_MIN_TOTAL_MV_YI) continue; // 个股总市值不达标不展示
      const isBuy = dayEvent != null && dayEvent.code === c.code;
      const event = isBuy
        ? { minute: dayEvent.event.minute, pct: dayEvent.event.pct }
        : (c.firstHitMinute != null ? { minute: c.firstHitMinute, pct: round2(c.firstHitPct) } : null);
      candidates.push({
        code: c.code,
        name: c.name,
        // 当日涨幅优先展示最新值；缺失时回退首次触发涨幅
        pct: c.pct != null ? round2(c.pct) : (c.firstHitPct != null ? round2(c.firstHitPct) : null),
        event,
        stockCapYi,
        isBuy,
        ...(excludeSet.has(String(c.code)) ? { skipReason: '当日已推送过，跳过顺延' } : {}),
      });
    }
    // 按「率先达到 +n% 的分钟」升序（同分钟按最新涨幅降序），无触发记录的排在最后
    candidates.sort((a, b) => {
      const ma = a.event?.minute ?? Number.MAX_SAFE_INTEGER;
      const mb = b.event?.minute ?? Number.MAX_SAFE_INTEGER;
      return (ma - mb) || ((b.pct ?? 0) - (a.pct ?? 0));
    });
  }

  return {
    success: true,
    dateStr: String(dateStr),
    gateOpen,
    gates: { prevTechEmotion, recentOver, iceSeq },
    poolSize: dayPool.size,
    potentialCount,
    dayEvent,
    candidates,
    skippedOverCap,
    skippedLimitUp,
    skippedStockCap,
    skippedTriggerEmo,
    checks: dayEvent
      ? buildBuyChecks({
        prevTechEmotion,
        recentOver,
        iceSeq,
        hitPct,
        event: dayEvent.event,
        poolSize: potentialCount,
        skippedOverCap,
        skippedLimitUp,
        skippedStockCap,
        skippedTriggerEmo,
        stockCapYi: dayEvent.stockCapYi,
        triggerEmo: dayEvent.triggerEmo,
        buyMin,
        buyMax,
        sectorGate: dayEvent.sectorGate || null,
      })
      : [],
  };
};

// ============================================================
// 盘前竞价命中检查辅助函数（2026-12-26 用户新增，供 iceReboundLive 9:26 竞价弹窗使用）：
//   9:25 竞价结束后、9:30 开盘前，「竞价涨幅」即当日 9:30 分时首点涨幅——此时无需分时数据，
//   仅凭竞价结果 + 情绪门禁即可判定「是否有个股会在 9:30 一开盘就命中率先冲击 +5% 买点」。
//   两个不可预知的过滤（触发时盘中情绪 ≥30、板块门禁半导体/光通信 < -1%）需开盘后由
//   getIceReboundBuySignal 盘中扫描最终确认，此处仅做提示不做拦截。
// ============================================================

// 情绪门禁（不加载回放数据，直接用科技情绪指数历史计算，与 getIceReboundBuySignal 门禁完全同口径）：
//   路径A 经典冰点 = 前一交易日科技情绪 ≤ -20 且近两日无 ≥20 过热；
//   路径B 冰点递减 = 近三日依次递减且昨日 < -20；满足其一即 gateOpen
const getIceReboundGateInfo = (dateStr) => {
  const iceSeq = getIceDeclineSequence(dateStr);
  const recentOver = hasRecentEmotionOverheated(dateStr);
  if (recentOver && !Array.isArray(recentOver.recent)) {
    recentOver.recent = getTechIndexDates().filter((d) => d < String(dateStr)).sort().slice(-RECENT_EMO_OVER_LOOKBACK);
  }
  // 前一交易日科技情绪（与 campData.prevDayTechEmotion 同源：tech_index.json 的最近一个历史日）
  const raw = getTechEmotionRawMap();
  const prevDate = getTechIndexDates().filter((d) => d < String(dateStr)).sort().pop() || null;
  const prevVal = prevDate != null ? raw.get(prevDate) : null;
  const prevTechEmotion = prevVal != null && Number.isFinite(Number(prevVal)) ? Number(prevVal) : null;
  const classicGateOpen = prevTechEmotion != null && prevTechEmotion <= PREV_EMO_ICE_MAX
    && !(recentOver && recentOver.overheated === true);
  return {
    prevDate,
    prevTechEmotion,
    recentOver,
    iceSeq,
    classicGateOpen,
    iceSeqOk: iceSeq.ok === true,
    gateOpen: classicGateOpen || iceSeq.ok === true,
  };
};

// 竞价候选池（不含涨幅条件）：置顶板块成分 ∩ 自选股门禁 − 代码黑名单，与买点事件候选池同口径
//   返回 [{ code, blocks:[原始板块名] }]；name 由调用方从自选股快照补齐
const getIceReboundAuctionPool = (dateStr) => {
  const now = new Date();
  const minute = now.getHours() * 100 + now.getMinutes();
  const pool = [];
  for (const [code, blocks] of codePinnedBlocks) {
    if (EXCLUDED_CODES.has(code)) continue;
    if (!passWatchlistGate(code, dateStr, minute)) continue;
    pool.push({ code, blocks: [...blocks] });
  }
  return pool;
};

// 个股总市值（亿元，按目标日股价折算）——暴露给线上竞价检查复用（与买点事件市值过滤同口径）
const iceReboundStockCapYi = stockTotalMvYiAt;

module.exports = { runIceReboundFirstHitBacktest, getIceReboundBuySignal, getIceReboundGateInfo, getIceReboundAuctionPool, iceReboundStockCapYi };
