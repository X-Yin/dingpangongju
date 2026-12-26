// ============================================================
// 冰点反弹-率先冲击5% · 线上常驻服务（2026-11-28 用户要求）
//   把回测引擎 engine/iceReboundFirstHitBacktest.js 的当日买点事件判定搬到线上实时诊断
//   （getIceReboundBuySignal，与回测当日买点逻辑完全同口径）：
//     门禁（2026-12-02 用户改：满足其一即可）——路径A：前一交易日科技情绪 ≤ -20 且近两日均 < 20；
//     路径B：近三个交易日科技情绪依次递减（T-3 > T-2 > T-1）且昨日 < -20（情绪冰点）；
//     候选池：盯盘页「板块涨跌幅」置顶板块成分股 ∩ 当日自选股回放，剔除黑名单个股；
//     买点：9:30–11:30 内逐 1 分钟回溯分时，取「率先盘中涨幅达到 +5%」的分钟买入（触发涨幅 ≤ +8%、
//           未涨停、触发时盘中科技情绪 < 30、个股总市值 ≥ 300 亿；不满足者按触发先后顺延）；
//           板块门禁（2026-12-25 用户新增）：触发时「半导体/光通信」涨幅同时 < -1% 暂不买，
//           等条件打破（任一板块 ≥ -1%）再按打破时点分时价买入，买点时段内始终未打破则当日不买。
//   买点诊断粒度 = 1 分钟（同一 minute 只诊断一次）；15s tick + running 标志防重入；
//   仅交易日（isTradingDay）9:20–15:05 运行扫描。
//   卖点：通用卖点 + 低于成本价即卖（costLinePct=0）+ 禁用竞价低开自救（9:30 低于成本线直接卖），
//         按 5 分钟时间桶诊断（由 sellPointPushService 调度，strategy === 'ice_rebound' 分支）。
//   买点命中通知（2026-12-07 用户改）：不限推送次数，距上次推送 ≥5 分钟冷却才推下一次
//   （WS 广播 + 飞书卡片）；每次诊断后（不只命中时）都广播候选池快照。
//   2026-12-07 修复：服务中途启动/重启不再重放过期回溯买点——触发分钟超出新鲜度容忍窗口的事件仅标记已消费、不推送。
//   本服务不挂策略模式门禁（2026-11-28 用户要求：启动即常驻扫描，快照无论是否触发都更新）；
//   2026-12-23 用户改：持仓已持有的股票同样参与买点判定并推送，不再因持仓跳过（excludeCodes 仅含当日已推送过的候选）。
//   2026-11-29 用户要求：非交易日 / 非盘中（早于 09:20、晚于 15:05、周末节假日）也用最近交易日
//   生成「仅展示」候选快照（fallback=true，dayEvent 置空、不推送买点），保证候选列表一直有数据。
// ============================================================
const dayjs = require('dayjs');
const { isTradingDay } = require('../utils/tradingDay');
const {
  getIceReboundBuySignal, getIceReboundGateInfo, getIceReboundAuctionPool, iceReboundStockCapYi,
} = require('./buySellBacktest/engine/iceReboundFirstHitBacktest');
const { isLimitUpAtBuy } = require('./buySellBacktest/engine/replayData');
const { getTrainingCampDates } = require('./trainingCamp');
const { getRealtimeQuotes, getAllStockData } = require('./stock');
const { ensureBacktestValuation } = require('./watchlistValuation');
const wsServer = require('../wsServer');
const feishuNotify = require('./feishuNotify');
const { logIceRebound } = require('./diagnosisLog');

const SOURCE = 'ice_rebound_live';
const SOURCE_LABEL = '冰点反弹-率先冲击5%';
const HIT_PCT = 5;                       // 率先冲击涨幅阈值（与 ice_rebound_first_hit_5 一致）
const FLOAT_CAP_PCT = HIT_PCT + 3;       // 触发涨幅窗口上限（n + 3）
const SCAN_START_MINUTE = 9 * 60 + 20;   // 09:20 起扫描（开盘前先刷一轮门禁/候选池快照）
const SCAN_END_MINUTE = 15 * 60 + 5;     // 15:05 停止扫描
const TICK_MS = 15 * 1000;               // 15s tick
const BUY_PUSH_COOLDOWN_MS = 5 * 60 * 1000; // 买点推送冷却（2026-12-07 用户改）：距上次推送 ≥5min 才推下一次
const STALE_EVENT_TOLERANCE_MIN = 5;     // 触发分钟新鲜度容忍（分钟）：与推送冷却窗口对齐，
                                         // 冷却期内等待推送的事件不提前过期；同时容忍分时数据 1–2 分钟延迟
const FALLBACK_REFRESH_MS = 5 * 60 * 1000; // 非交易日/非盘中：最近交易日展示快照的刷新节流（5 分钟）
const FALLBACK_LOOKBACK_DAYS = 5;        // 最近交易日快照最多向前回看 5 个可用日期
const BUY_WINDOW_TEXT = '9:30-11:30';
const RULES = { hitPct: HIT_PCT, floatCapPct: FLOAT_CAP_PCT, buyWindow: BUY_WINDOW_TEXT };
const STOCK_MIN_TOTAL_MV_YI = 300;       // 个股总市值下限（亿元，与买点事件市值过滤同口径）
const AUCTION_CHECK_MINUTE = 9 * 60 + 26; // 每交易日 9:26 竞价命中检查（竞价 9:25 结束后即可判定当日是否有 9:30 开盘买入）

const fmtMinute = (m) => (m != null
  ? `${String(Math.floor(Number(m) / 100)).padStart(2, '0')}:${String(Number(m) % 100).padStart(2, '0')}`
  : '--');

// HHMM（如 932 / 1000）→ 当日分钟数（569 / 572）：跨小时比较用，避免 1000-1=999 的 HHMM 算术陷阱
const minuteOfDayOf = (hhmm) => Math.floor(Number(hhmm) / 100) * 60 + (Number(hhmm) % 100);

let timer = null;
let running = false;
let stateDate = null;          // 跨日重置标记
let lastDiagMinute = null;     // 买点诊断粒度 = 1 分钟：同一 minute（HHMM）只诊断一次（仅诊断成功后记账，失败下一 tick 重试）
let firedCodes = new Set();    // 当日已推送过买点的候选（从后续 dayEvent 选取中剔除，避免旧触发事件
                               // 长期占用 dayEvent 挡住新触发；推送本身不限次数，仅受 5 分钟冷却约束）
let lastPushAt = 0;            // 最近一次买点推送时间戳（5 分钟冷却：距上次推送 ≥5min 才允许下一次推送）
let pendingPush = null;        // 冷却期内待补推的买点（{ dayEvent, checks, gates, poolSize, potentialCount, detectedAt }）：
                               // 事件在冷却期内被发现时不能丢弃（否则冷却结束也补不回来 → 漏推买点）。
                               // 新鲜度只在新发现事件的当轮校验，进入本队列后不再按分钟过期（2026-12-25 修复）
let snapshot = null;           // 最近一次诊断快照（无论是否触发都更新）
let fallbackAt = 0;            // 最近交易日展示快照的上次刷新时间（节流用）
let auctionCheckState = null;  // 最近一次 9:26 竞价命中检查结果 { date, minute, data }（当日复用，跨日重算）

// 跨日重置：date 变化时清空推送状态与快照
const ensureDayState = (dateStr) => {
  if (stateDate === dateStr) return;
  stateDate = dateStr;
  lastDiagMinute = null;
  firedCodes = new Set();
  lastPushAt = 0;
  pendingPush = null;
  snapshot = null;
};

// 前端展示快照（无论是否触发都更新；pushing 恒为 true——走到诊断即代表实时推送在运行）
// candidates 为「当前候选池中最新涨幅在 +5%~+8% 且个股总市值 ≥300 亿」的全部个股（2026-11-29 用户要求），
// 由 getIceReboundBuySignal 独立于情绪门禁/时间门禁返回，门禁未过时列表照常展示
const getDisplayData = () => ({
  date: snapshot?.date || dayjs().format('YYYYMMDD'),
  updatedAt: snapshot?.updatedAt || null,
  minute: snapshot?.minute != null ? snapshot.minute : null,
  pushing: true,
  gateOpen: snapshot?.gateOpen === true,
  gates: snapshot?.gates || { prevTechEmotion: null, recentOver: null, iceSeq: null },
  poolSize: snapshot?.poolSize != null ? snapshot.poolSize : 0,
  potentialCount: snapshot?.potentialCount != null ? snapshot.potentialCount : 0,
  dayEvent: snapshot?.dayEvent || null,
  candidates: snapshot?.candidates || [],
  checks: snapshot?.checks || [],
  notified: firedCodes.size > 0,
  fired: [...firedCodes],
  // 非交易日/非盘中：用最近交易日数据生成的展示快照（不产生买点、不推送通知）
  fallback: snapshot?.fallback === true,
  dataDate: snapshot?.dataDate || snapshot?.date || null,
  error: snapshot?.error || null,
  rules: RULES,
});

// 买点命中：dayEvent 包装为 stocks 元素（与 washFusion 买点卡片字段对齐：minute 为 HH:MM 文案，price/change 为触发分钟分时价/涨幅）
const buildStockOf = (dayEvent) => ({
  code: dayEvent.code,
  name: dayEvent.name,
  stockName: dayEvent.name,
  event: dayEvent.event,
  minute: fmtMinute(dayEvent.event.minute),
  price: dayEvent.event.px,
  change: dayEvent.event.pct,
  stockCapYi: dayEvent.stockCapYi,
  triggerEmo: dayEvent.triggerEmo,
  timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
});

// ============================================================
// 待推送队列出队：冷却结束即推送（WS 广播 + 落盘 + 飞书卡片）
//   由 tick（每 15s）与诊断后各调用一次，保证冷却一结束就补推，不等下一分钟诊断
// ============================================================
const flushPendingPush = async (dateStr) => {
  if (!pendingPush) return false;
  if (Date.now() - lastPushAt < BUY_PUSH_COOLDOWN_MS) return false;
  lastPushAt = Date.now();
  const { dayEvent, checks, gates, poolSize, potentialCount, detectedAt } = pendingPush;
  pendingPush = null;
  firedCodes.add(dayEvent.code);
  const stock = buildStockOf(dayEvent);
  const delayedMin = detectedAt && Date.now() - detectedAt >= 60000
    ? Math.round((Date.now() - detectedAt) / 60000)
    : 0;
  wsServer.broadcast({
    type: 'ice_rebound_buy',
    ts: Date.now(),
    open: true,
    data: {
      date: dateStr,
      source: SOURCE,
      sourceLabel: SOURCE_LABEL,
      stocks: [stock],
      checks,
      rules: RULES,
    },
  });
  console.log(`[冰点反弹] ${dateStr} ${dayEvent.name}（${dayEvent.code}）于 ${fmtMinute(dayEvent.event.minute)} 率先盘中涨幅达到 +${HIT_PCT}%（触发涨幅 ${dayEvent.event.pct.toFixed(2)}%），按 1 分钟回溯价 ${dayEvent.event.px} 买入${delayedMin > 0 ? `（推送冷却补推，延迟约 ${delayedMin} 分钟）` : ''}${dayEvent.sectorGate ? `；板块门禁延后：触发时 ${dayEvent.sectorGate.triggerVals.map((v) => `${v.name} ${v.pct != null ? v.pct.toFixed(2) + '%' : '--'}`).join('、')} 同时 < -1%，${fmtMinute(dayEvent.sectorGate.openMinute)} 条件打破（${dayEvent.sectorGate.openVals.map((v) => `${v.name} ${v.pct != null ? v.pct.toFixed(2) + '%' : '--'}`).join('、')}）后买入` : ''}`);
  // 落盘：买点卡片推送记录（WS 广播 + 飞书卡片），带触发明细与门禁快照
  logIceRebound({
    date: dateStr,
    stocks: [stock],
    checks,
    gates,
    poolSize,
    potentialCount,
    note: delayedMin > 0 ? `买点卡片推送（WS 广播 + 飞书卡片；推送冷却补推，延迟约 ${delayedMin} 分钟）` : '买点卡片推送（WS 广播 + 飞书卡片）',
  });
  try {
    await feishuNotify.sendFeishuCard(feishuNotify.buildIceReboundBuyCard({
      buyStocks: [stock],
      triggerTime: stock.timestamp,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      prevTechEmotion: gates?.prevTechEmotion,
    }));
  } catch (e) {
    console.error('冰点反弹买点飞书发送失败:', e.message);
  }
  return true;
};

// ============================================================
// 单次诊断（供 tick 调用；验证脚本也可直接调用，不做时间窗 / 交易日 / 分钟粒度门控）
// ============================================================
const runDiagnosis = async (dateStr, minuteKey, { notify = true, fallback = false, noCache = false } = {}) => {
  // 买点候选排除（2026-12-23 用户改）：不再排除正持仓，持仓股同样参与判定并推送；
  // 仅排除当日已推送过的候选（已推送的剔除避免旧事件占用 dayEvent）
  const excludeCodes = fallback ? [] : [...firedCodes];
  // noCache（2026-12-26 用户新增「模式诊断」手动即时重算）：无缓存纯实时，强制 strict 无缓存分时路径
  // （2026-12-26 用户改：情绪指数/涨幅分时实时拉取；估值（总市值/历史日K）走缓存不重拉）
  const signal = await getIceReboundBuySignal({ dateStr, excludeCodes, strict: noCache ? true : !fallback, noCache });

  if (!signal || signal.success === false) {
    // 加载失败也更新快照（带 error 信息），前端可看到诊断时间与失败原因
    snapshot = {
      ...(snapshot || {}),
      date: dateStr,
      dataDate: dateStr,
      fallback,
      updatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      minute: minuteKey,
      error: (signal && signal.message) || '买点信号诊断失败',
    };
    console.error(`[冰点反弹] ${dateStr} 买点信号诊断失败: ${snapshot.error}`);
    wsServer.broadcast({ type: 'ice_rebound_candidates', ts: Date.now(), open: false, data: getDisplayData() });
    return false;
  }

  snapshot = {
    date: dateStr,
    dataDate: dateStr,
    fallback,
    updatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
    minute: minuteKey,
    gateOpen: signal.gateOpen,
    gates: signal.gates,
    poolSize: signal.poolSize,
    potentialCount: signal.potentialCount,
    // 展示快照不展示「今日信号」（避免把最近交易日的历史买点当成今日买点）
    dayEvent: fallback ? null : signal.dayEvent,
    candidates: signal.candidates,
    checks: fallback ? [] : signal.checks,
    error: null,
  };

  // 过期回溯买点防重放（2026-12-07 修复）：getIceReboundBuySignal 是「逐 1 分钟回溯」全天分时取首次冲击，
  // 服务中途启动/重启时（内存推送状态已清空）会回溯到几小时前的触发事件并当新买点推送
  // （如 14:25 启动回溯到 09:32 锐捷网络 +5.11%，卡片显示触发时涨幅而非现价）。
  // 规则：仅当触发分钟在最近 STALE_EVENT_TOLERANCE_MIN 分钟内才视为有效信号；过期事件仅标记已消费
  // （firedCodes），避免它长期占用 dayEvent 挡住后续新鲜触发。
  // 2026-12-25 修复：新鲜度只对「本轮新发现、尚未进入待推送队列」的事件校验——已在 pendingPush
  // 排队等冷却结束的事件不再按「触发分钟 vs 当前分钟」比较，否则冷却 5 分钟 + 事件分钟推进会让
  // 冷却期内的合法买点被判过期丢弃（线上表现为应该买入却没推送卡片）。
  if (notify && !fallback && signal.dayEvent && !pendingPush && minuteKey != null) {
    const evMd = minuteOfDayOf(signal.dayEvent.event?.minute);
    const curMd = minuteOfDayOf(minuteKey);
    if (evMd < curMd - STALE_EVENT_TOLERANCE_MIN) {
      const stale = signal.dayEvent;
      if (!firedCodes.has(stale.code)) {
        firedCodes.add(stale.code);
        console.log(`[冰点反弹] ${dateStr} 丢弃过期回溯买点：${stale.name}（${stale.code}）触发于 ${fmtMinute(stale.event.minute)}，早于最近 ${STALE_EVENT_TOLERANCE_MIN} 分钟（服务中途启动防重放），仅标记已消费、不推送`);
      }
      signal.dayEvent = null;
      signal.checks = [];
      snapshot.dayEvent = null;
      snapshot.checks = [];
      // 落盘：丢弃记录（排查「为什么没推送」时可见防重放丢弃明细）
      logIceRebound({
        date: dateStr,
        stocks: [buildStockOf(stale)],
        gates: signal.gates,
        poolSize: signal.poolSize,
        potentialCount: signal.potentialCount,
        note: `丢弃过期回溯买点（触发分钟早于最近 ${STALE_EVENT_TOLERANCE_MIN} 分钟，服务中途启动防重放），不推送`,
      });
    }
  }

  // 新发现的新鲜买点先进入待推送队列：冷却期内不再丢弃，冷却结束由 flushPendingPush 补推
  if (notify && !fallback && signal.dayEvent && !pendingPush) {
    pendingPush = {
      dayEvent: signal.dayEvent,
      checks: signal.checks,
      gates: signal.gates,
      poolSize: signal.poolSize,
      potentialCount: signal.potentialCount,
      detectedAt: Date.now(),
    };
  }

  // 买点命中通知（2026-12-07 用户改）：不限推送次数，仅要求距上一次推送 ≥ 5 分钟冷却
  if (notify && !fallback) await flushPendingPush(dateStr);

  // 每次诊断后（不只命中时）广播候选池快照
  wsServer.broadcast({ type: 'ice_rebound_candidates', ts: Date.now(), open: false, data: getDisplayData() });
  return true;
};

// ============================================================
// 9:26 竞价命中检查（2026-12-26 用户新增）：
//   竞价 9:25 结束后，个股竞价涨幅即当日 9:30 分时首点涨幅——此时无需分时数据即可判定
//   「是否有个股会在 9:30 一开盘就命中率先冲击 +5% 买点」（9:30 需执行买入的场景）。
//   判定口径（与买点事件过滤同口径，仅取竞价时点即可知的部分）：
//     ① 情绪门禁（路径A 经典冰点 / 路径B 冰点递减，满足其一）未开 → 当日不出手，无命中；
//     ② 竞价涨幅 ∈ [+5%, +8%]（涨幅 > +8% 整日不买）；
//     ③ 竞价涨幅未达涨停阈值（一字板买不进）；
//     ④ 个股总市值 ≥ 300 亿。
//   触发时盘中情绪 ≥30、板块门禁（半导体/光通信 < -1%）需开盘后由盘中扫描最终确认，
//   弹窗仅作提示，不在此拦截；最终买点仍以 9:30 后 getIceReboundBuySignal 盘中推送为准。
//   不管有没有命中都广播 WS（type:'ice_rebound_auction'）供前端弹窗（每日一次）。
// ============================================================
const runAuctionCheck = async ({ force = false, broadcast = true, mock = false } = {}) => {
  const now = new Date();
  const dateStr = dayjs().format('YYYYMMDD');
  const minuteOfDay = now.getHours() * 60 + now.getMinutes();
  // 当日缓存：竞价结束（≥9:25）后算过的直接复用；盘中早于 9:25 的旧缓存也复用（竞价未定，弹窗仅参考）
  if (!force && !mock && auctionCheckState && auctionCheckState.date === dateStr) {
    if (auctionCheckState.minute >= 9 * 60 + 25 || minuteOfDay < 9 * 60 + 25) {
      return auctionCheckState.data;
    }
  }
  // ① 情绪门禁（不加载回放数据，直接用科技情绪指数历史，与 getIceReboundBuySignal 门禁同口径）
  const gate = getIceReboundGateInfo(dateStr);
  // ② 候选池：置顶板块成分 ∩ 自选股门禁 − 代码黑名单（与买点事件候选池同口径）
  const pool = getIceReboundAuctionPool(dateStr);
  // 自选股快照补个股名称（候选池 ⊂ 自选股，快照必有；失败时回退用代码展示）
  const nameMap = new Map();
  try {
    for (const s of getAllStockData() || []) {
      if (s && s.code) nameMap.set(String(s.code), s.name || s.stockName || s.code);
    }
  } catch (e) { /* 名称缺失时回退用代码 */ }
  // ③ 竞价行情（9:15-9:25 竞价时段/9:26 后实时快照的涨跌幅即竞价涨幅）
  let quotes = {};
  try {
    quotes = (await getRealtimeQuotes(pool.map((c) => c.code))) || {};
  } catch (e) {
    console.error(`[冰点反弹] ${dateStr} 竞价命中检查拉取实时快照失败: ${e.message}`);
  }
  // 竞价涨幅 ≥ +5% 的候选才需要市值/涨停过滤（市值估值按需补拉，走缓存不重拉）
  const highRows = [];
  for (const c of pool) {
    const q = quotes[c.code];
    const gap = q && q.change != null && Number.isFinite(Number(q.change)) ? Number(q.change) : null;
    highRows.push({ ...c, name: nameMap.get(String(c.code)) || c.code, gap, price: q && q.price != null ? Number(q.price) : null });
  }
  try {
    await ensureBacktestValuation(highRows.filter((r) => r.gap != null && r.gap >= HIT_PCT).map((r) => r.code));
  } catch (e) { /* 拉取失败按缺失处理（与买点事件口径一致） */ }

  const buyNow = [];
  const excluded = [];
  let watchCount = 0;
  let quoteMissing = 0;
  for (const r of highRows) {
    if (r.gap == null) { quoteMissing += 1; continue; }
    // 竞价涨幅 < +5%：不会在 9:30 开盘命中，归入「盘中观察」（可能盘中率先冲击，由盘中扫描判定）
    if (r.gap < HIT_PCT) { watchCount += 1; continue; }
    // ② 涨幅窗口：竞价 > +8% → 触发涨幅超出窗口，整日不买
    if (r.gap > FLOAT_CAP_PCT) {
      excluded.push({ ...r, capYi: null, reason: `竞价 ${r.gap.toFixed(2)}% > +${FLOAT_CAP_PCT}% 触发涨幅超窗，整日不买` });
      continue;
    }
    // ③ 涨停过滤：竞价已涨停（一字板买不进）
    if (isLimitUpAtBuy(r.code, r.gap)) {
      excluded.push({ ...r, capYi: null, reason: '竞价已涨停（一字板买不进）' });
      continue;
    }
    // ④ 个股总市值 ≥ 300 亿（市值不足或数据不足均不买，与买点事件严格口径一致）
    const capYi = iceReboundStockCapYi(r.code, dateStr);
    if (capYi == null || capYi < STOCK_MIN_TOTAL_MV_YI) {
      excluded.push({ ...r, capYi, reason: capYi != null ? `总市值 ${capYi}亿 < ${STOCK_MIN_TOTAL_MV_YI}亿` : '市值数据不足' });
      continue;
    }
    // 情绪门禁未开：条件虽满足但当日不能出手（2026-12-02 双路径门禁，满足其一才可买）
    if (!gate.gateOpen) {
      excluded.push({ ...r, capYi, reason: '情绪门禁未开，当日不出手' });
      continue;
    }
    buyNow.push({ ...r, capYi });
  }
  // 按竞价涨幅降序（9:30 买入优先级）
  buyNow.sort((a, b) => b.gap - a.gap);
  excluded.sort((a, b) => b.gap - a.gap);

  const data = {
    date: dateStr,
    updatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
    minute: dayjs().format('HH:mm'),
    mock: mock === true,
    // 竞价是否已结束（非交易日视为已结束，避免弹窗误提示「竞价尚未结束」）
    auctionDone: !isTradingDay(now) || minuteOfDay >= 9 * 60 + 25,
    gate: {
      gateOpen: gate.gateOpen,
      prevDate: gate.prevDate,
      prevTechEmotion: gate.prevTechEmotion,
      classicGateOpen: gate.classicGateOpen,
      iceSeqOk: gate.iceSeqOk,
      iceSeq: gate.iceSeq,
      recentOver: gate.recentOver,
    },
    rules: { ...RULES, stockMinCapYi: STOCK_MIN_TOTAL_MV_YI },
    poolSize: pool.length,
    buyNow,
    excluded,
    watchCount,
    quoteMissing,
    note: '竞价命中 = 9:30 开盘即买入的候选；触发时盘中情绪（≥30 不买）与板块门禁（半导体/光通信同时 < -1% 暂不买）需开盘后确认，最终买点以盘中扫描推送为准',
  };
  auctionCheckState = { date: dateStr, minute: minuteOfDay, data };
  console.log(`[冰点反弹] ${dateStr} 9:26 竞价命中检查：候选池 ${pool.length} 只，竞价 ≥ +${HIT_PCT}% 共 ${buyNow.length + excluded.length} 只，命中（9:30 买入）${buyNow.length} 只，情绪门禁${gate.gateOpen ? '已开' : '未开'}`);
  if (broadcast) {
    wsServer.broadcast({ type: 'ice_rebound_auction', ts: Date.now(), open: true, data });
  }
  return data;
};

// 最近一次竞价命中检查结果（前端轮询兜底用；当日无缓存返回 null）
const getAuctionCheckData = () => auctionCheckState;

// ============================================================
// 非交易日/非盘中：用最近交易日数据生成展示快照（不产生买点、不推送通知）
// 目的（2026-11-29 用户要求）：候选列表「一直都有展示」——周末/节假日/早盘前也能看到最近交易日的候选
// ============================================================
const refreshFallbackSnapshot = async () => {
  const nowMs = Date.now();
  if (nowMs - fallbackAt < FALLBACK_REFRESH_MS) return; // 5 分钟节流，避免反复重算
  fallbackAt = nowMs;
  const todayStr = dayjs().format('YYYYMMDD');
  // getAvailableDates 返回倒序日期；过滤掉未来日期。交易日开盘前（<09:20）今日尚无回放数据，
  // 直接跳过今日，用上一交易日生成展示快照，避免反复加载空数据
  const now = new Date();
  const minuteOfDay = now.getHours() * 60 + now.getMinutes();
  const beforeScan = isTradingDay(now) && minuteOfDay < SCAN_START_MINUTE;
  const dates = (getTrainingCampDates() || []).filter((d) => d <= todayStr && !(beforeScan && d === todayStr));
  if (dates.length === 0) return;
  // 已有该日有效快照（盘中/收盘后生成）→ 直接复用，不覆盖
  if (snapshot && !snapshot.error && snapshot.date === dates[0]) return;
  for (const d of dates.slice(0, FALLBACK_LOOKBACK_DAYS)) {
    if (snapshot && !snapshot.error && snapshot.date === d) return;
    // eslint-disable-next-line no-await-in-loop
    const ok = await runDiagnosis(d, null, { notify: false, fallback: true });
    if (ok) return;
  }
};

// ============================================================
// 主循环（每 15s；交易日 09:20-15:05 实时诊断；其余时间用最近交易日生成展示快照）
// ============================================================
const tick = async () => {
  if (running) return; // 上一 tick 未完成则跳过，防重入
  running = true;
  try {
    const now = new Date();
    const minuteOfDay = now.getHours() * 60 + now.getMinutes();
    const inScanWindow = isTradingDay(now)
      && minuteOfDay >= SCAN_START_MINUTE && minuteOfDay <= SCAN_END_MINUTE;
    if (!inScanWindow) {
      // 非交易日 / 非盘中：只维护展示快照，保证候选列表一直有数据
      await refreshFallbackSnapshot();
      return;
    }

    const dateStr = dayjs().format('YYYYMMDD');
    ensureDayState(dateStr);
    // 9:26 竞价命中检查（2026-12-26 用户新增）：竞价 9:25 结束后判定当日是否有 9:30 开盘买入的个股，
    // 每日一次（已有竞价结束后的当日缓存则跳过）；不管有没有命中都广播 WS 供前端弹窗
    if (minuteOfDay >= AUCTION_CHECK_MINUTE) {
      const cached = auctionCheckState;
      const cachedValid = cached && cached.date === dateStr && cached.minute >= 9 * 60 + 25;
      if (!cachedValid) await runAuctionCheck();
    }
    // 冷却期内排队等推送的买点：每个 tick 先尝试补推（不必等到下一分钟诊断）
    await flushPendingPush(dateStr);
    const minuteKey = now.getHours() * 100 + now.getMinutes();
    if (lastDiagMinute === minuteKey) return; // 1 分钟粒度：同一分钟只诊断一次
    // 仅诊断成功才记账：诊断失败（数据未就绪 / 拉取异常 / 抛错）时保留 minuteKey 未消费，
    // 下一个 15s tick 会在同一分钟内重试，避免一次失败就丢掉整个分钟的买点（2026-12-25 修复）
    const ok = await runDiagnosis(dateStr, minuteKey);
    if (ok !== false) lastDiagMinute = minuteKey;
  } catch (e) {
    console.error('冰点反弹线上轮询任务异常:', e.message);
  } finally {
    running = false;
  }
};

// ============================================================
// 手动即时诊断（2026-12-26 用户新增：前端「模式诊断」悬浮窗点击后立即重算，不等 15s tick）
//   盘中：绕过「同一分钟只诊断一次」门控立即 runDiagnosis（推送仍走冷却队列，不会重复发卡）；
//   非交易日/非盘中：绕过 5 分钟节流与「已有快照直接复用」守卫，用最近交易日强制重算展示快照；
//   两种分支均 noCache 无缓存纯实时（2026-12-26 用户改）：候选池/个股分时（情绪指数与涨幅数据）全部
//   重新在线拉取；估值（总市值/历史日K）走缓存不重拉（2026-12-26 用户要求：估值可用缓存）
// ============================================================
const refreshNow = async () => {
  if (running) return getDisplayData(); // 上一轮 tick 诊断进行中：直接返回当前快照，避免并发双算
  running = true;
  try {
    const now = new Date();
    const minuteOfDay = now.getHours() * 60 + now.getMinutes();
    const inScanWindow = isTradingDay(now)
      && minuteOfDay >= SCAN_START_MINUTE && minuteOfDay <= SCAN_END_MINUTE;
    if (inScanWindow) {
      const dateStr = dayjs().format('YYYYMMDD');
      ensureDayState(dateStr);
      const minuteKey = now.getHours() * 100 + now.getMinutes();
      // 强制诊断：不检查 lastDiagMinute（同一分钟也重算）；noCache 无缓存纯实时重新拉取全量数据
      await runDiagnosis(dateStr, minuteKey, { noCache: true });
      if (lastDiagMinute == null) lastDiagMinute = minuteKey;
    } else {
      const todayStr = dayjs().format('YYYYMMDD');
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const beforeScan = isTradingDay(now) && nowMin < SCAN_START_MINUTE;
      const dates = (getTrainingCampDates() || []).filter((d) => d <= todayStr && !(beforeScan && d === todayStr));
      for (const d of dates.slice(0, FALLBACK_LOOKBACK_DAYS)) {
        // 无缓存纯实时重建（2026-12-26 用户要求：不管什么时候都重新拉取数据计算）
        // eslint-disable-next-line no-await-in-loop
        const ok = await runDiagnosis(d, null, { notify: false, fallback: true, noCache: true });
        if (ok) break;
        // 无缓存重建失败（如行情源不再服务该历史日期 / 全量拉取超时）→ 退回缓存路径，保证展示快照不中断
        // eslint-disable-next-line no-await-in-loop
        const okCached = await runDiagnosis(d, null, { notify: false, fallback: true });
        if (okCached) break;
      }
    }
    return getDisplayData();
  } catch (e) {
    console.error('冰点反弹手动即时诊断异常:', e.message);
    return { ...getDisplayData(), error: e.message || '即时诊断失败' };
  } finally {
    running = false;
  }
};

const start = () => {
  if (timer) return; // 幂等：重复调用不重复启动
  tick();
  timer = setInterval(tick, TICK_MS);
  console.log('冰点反弹-率先冲击5%线上服务已启动（交易日 09:20-15:05 每 15s 轮询，买点 1 分钟诊断一次）');
};

const stop = () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
};

module.exports = {
  SOURCE,
  SOURCE_LABEL,
  RULES,
  start,
  stop,
  tick,
  runDiagnosis,
  refreshNow,
  getDisplayData,
  ensureDayState,
  runAuctionCheck,
  getAuctionCheckData,
};
