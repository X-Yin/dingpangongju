// ============================================================
// 板块集体高潮5% · 线上常驻服务（2026-12-25 用户要求）
//   把回测引擎 engine/blockClimax5Backtest.js 的当日买点事件判定搬到线上实时诊断
//   （getBlockClimax5BuySignal，与回测当日买点逻辑完全同口径）：
//     重点板块 = data/key_blocks.json（与盯盘页「重点板块」同一份清单）；
//     板块高潮判定复用 block.js 的 evaluateBlockClimax（与盯盘页重点板块完全一致），
//     成分股与板块平均涨幅按当日 1 分钟分时现算（strict 实时拉取）；
//     买点：10:30 之后逐 5 分钟桶判定，命中高潮的重点板块中买入当下涨幅 5%–8% 区间内
//     涨幅最大的个股（涨停买不进顺延下一档），按该 5 分钟桶分时价全仓买入；
//     竞价开盘门禁（2026-12-25 用户要求）：当日 9:30 竞价开盘时科技情绪指数 ≥ 30 → 当日跳过不买。
//   买点诊断粒度 = 5 分钟时间桶（与回测 5 分钟桶完全一致，同一桶只诊断一次）；
//   30s tick + running 标志防重入；仅交易日（isTradingDay）9:30–15:05 运行扫描。
//   卖点：通用卖点 + 盘中大跌 -7% 强卖 + 低于成本价即卖（costLinePct=0）+ 禁用竞价低开自救
//         + 被套次日竞价低开 09:50 卖出，按 5 分钟时间桶诊断（sellPointPushService block_climax 分支）。
//   买点命中通知：不限推送次数，距上次推送 ≥5 分钟冷却才推下一次（WS 广播 + 飞书卡片）；
//   每次诊断后（不只命中时）都广播候选快照。
//   触发分钟新鲜度容忍：与推送冷却窗口对齐，服务中途启动/重启不重放过期回溯买点（仅标记已消费）。
//   本服务不挂策略模式门禁（与冰点反弹一致：启动即常驻扫描，快照无论是否触发都更新）；
//   非交易日 / 非盘中也用最近交易日生成「仅展示」候选快照（fallback=true，dayEvent 置空、不推送买点）。
// ============================================================
const dayjs = require('dayjs');
const { isTradingDay } = require('../utils/tradingDay');
const { getBlockClimax5BuySignal } = require('./buySellBacktest/engine/blockClimax5Backtest');
const { getTrainingCampDates } = require('./trainingCamp');
const wsServer = require('../wsServer');
const feishuNotify = require('./feishuNotify');
const { logBlockClimax } = require('./diagnosisLog');

const SOURCE = 'block_climax_live';
const SOURCE_LABEL = '板块集体高潮5%';
const SCAN_START_MINUTE = 9 * 60 + 30;   // 09:30 起扫描（买点时段 10:30-14:30 由信号函数内部门控）
const SCAN_END_MINUTE = 15 * 60 + 5;     // 15:05 停止扫描
const TICK_MS = 30 * 1000;               // 30s tick（诊断粒度 = 5 分钟桶，同一桶只诊断一次）
const BUY_PUSH_COOLDOWN_MS = 5 * 60 * 1000; // 买点推送冷却：距上次推送 ≥5min 才推下一次
const STALE_EVENT_TOLERANCE_MIN = 5;     // 触发分钟新鲜度容忍（分钟）：与推送冷却窗口对齐
const FALLBACK_REFRESH_MS = 5 * 60 * 1000; // 非交易日/非盘中：最近交易日展示快照的刷新节流（5 分钟）
const FALLBACK_LOOKBACK_DAYS = 5;        // 最近交易日快照最多向前回看 5 个可用日期
const RULES = { buyWindow: '10:30-14:30', band: '5%-8%' };

const fmtMinute = (m) => (m != null
  ? `${String(Math.floor(Number(m) / 100)).padStart(2, '0')}:${String(Number(m) % 100).padStart(2, '0')}`
  : '--');

// HHMM（如 1030 / 1035）→ 当日分钟数（630 / 635）：跨小时比较用，避免 HHMM 算术陷阱
const minuteOfDayOf = (hhmm) => Math.floor(Number(hhmm) / 100) * 60 + (Number(hhmm) % 100);

let timer = null;
let running = false;
let stateDate = null;          // 跨日重置标记
let lastDiagBucket = null;     // 买点诊断粒度 = 5 分钟桶：同一桶（HHMM）只诊断一次（仅诊断成功后记账，失败下一 tick 重试）
let firedCodes = new Set();    // 当日已推送过买点的候选（从后续 dayEvent 选取中剔除，避免旧触发事件
                               // 长期占用 dayEvent 挡住新触发；推送本身不限次数，仅受 5 分钟冷却约束）
let lastPushAt = 0;            // 最近一次买点推送时间戳
let pendingPush = null;        // 冷却期内待补推的买点（{ dayEvent, checks, climaxBlocks, poolSize, detectedAt }）：
                               // 板块集体高潮的买点只在当轮 5 分钟桶内有效，若因推送冷却丢弃，
                               // 冷却结束也补不回来（下一桶重算已换标的）→ 必须先排队（2026-12-25 修复）
let snapshot = null;           // 最近一次诊断快照（无论是否触发都更新）
let fallbackAt = 0;            // 最近交易日展示快照的上次刷新时间（节流用）

// 跨日重置：date 变化时清空推送状态与快照
const ensureDayState = (dateStr) => {
  if (stateDate === dateStr) return;
  stateDate = dateStr;
  lastDiagBucket = null;
  firedCodes = new Set();
  lastPushAt = 0;
  pendingPush = null;
  snapshot = null;
};

// 前端展示快照（无论是否触发都更新；pushing 恒为 true——走到诊断即代表实时推送在运行）
const getDisplayData = () => ({
  date: snapshot?.date || dayjs().format('YYYYMMDD'),
  updatedAt: snapshot?.updatedAt || null,
  minute: snapshot?.minute != null ? snapshot.minute : null,
  inBuyWindow: snapshot?.inBuyWindow === true,
  openTechEmotion: snapshot?.openTechEmotion != null ? snapshot.openTechEmotion : null,
  techEmoGateBlocked: snapshot?.techEmoGateBlocked === true,
  pushing: true,
  climaxBlocks: snapshot?.climaxBlocks || [],
  poolSize: snapshot?.poolSize != null ? snapshot.poolSize : 0,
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

// 买点命中：dayEvent 包装为 stocks 元素（与冰点反弹买点卡片字段对齐：minute 为 HH:MM 文案，
// price/change 为触发桶分时价/涨幅，额外带所属高潮板块名）
const buildStockOf = (dayEvent) => ({
  code: dayEvent.code,
  name: dayEvent.name,
  stockName: dayEvent.name,
  blockName: dayEvent.blockName,
  event: dayEvent.event,
  minute: fmtMinute(dayEvent.event.minute),
  price: dayEvent.event.px,
  change: dayEvent.event.pct,
  timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
});

// ============================================================
// 待推送队列出队：冷却结束即推送（WS 广播 + 落盘 + 飞书卡片）
//   由 tick（每 30s）与诊断后各调用一次：板块集体高潮的买点只在当轮 5 分钟桶有效，
//   冷却期内必须排队保活，否则冷却结束时该桶早已换标 / 已关闭（2026-12-25 修复漏推）
// ============================================================
const flushPendingPush = async (dateStr) => {
  if (!pendingPush) return false;
  if (Date.now() - lastPushAt < BUY_PUSH_COOLDOWN_MS) return false;
  lastPushAt = Date.now();
  const { dayEvent, checks, climaxBlocks, poolSize, detectedAt } = pendingPush;
  pendingPush = null;
  firedCodes.add(dayEvent.code);
  const stock = buildStockOf(dayEvent);
  const delayedMin = detectedAt && Date.now() - detectedAt >= 60000
    ? Math.round((Date.now() - detectedAt) / 60000)
    : 0;
  wsServer.broadcast({
    type: 'block_climax_buy',
    ts: Date.now(),
    open: true,
    data: {
      date: dateStr,
      source: SOURCE,
      sourceLabel: SOURCE_LABEL,
      stocks: [stock],
      climaxBlocks,
      checks,
      rules: RULES,
    },
  });
  console.log(`[板块集体高潮] ${dateStr} ${dayEvent.name}（${dayEvent.code}）于 ${fmtMinute(dayEvent.event.minute)} 命中高潮重点板块（${(climaxBlocks || []).map((b) => b.blockName).join('、')}）区间选股（涨幅 ${dayEvent.event.pct.toFixed(2)}%），按 5 分钟桶分时价 ${dayEvent.event.px} 买入${delayedMin > 0 ? `（推送冷却补推，延迟约 ${delayedMin} 分钟）` : ''}`);
  // 落盘：买点卡片推送记录（WS 广播 + 飞书卡片），带触发明细与高潮板块快照
  logBlockClimax({
    date: dateStr,
    stocks: [stock],
    checks,
    climaxBlocks,
    poolSize,
    note: delayedMin > 0 ? `买点卡片推送（WS 广播 + 飞书卡片；推送冷却补推，延迟约 ${delayedMin} 分钟）` : '买点卡片推送（WS 广播 + 飞书卡片）',
  });
  try {
    await feishuNotify.sendFeishuCard(feishuNotify.buildBlockClimaxBuyCard({
      buyStocks: [stock],
      triggerTime: stock.timestamp,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      climaxBlocks,
    }));
  } catch (e) {
    console.error('板块集体高潮买点飞书发送失败:', e.message);
  }
  return true;
};

// ============================================================
// 单次诊断（供 tick 调用；验证脚本也可直接调用，不做时间窗 / 交易日 / 桶粒度门控）
// ============================================================
const runDiagnosis = async (dateStr, minuteKey, { notify = true, fallback = false, strict = true, noCache = false } = {}) => {
  // 买点候选排除：仅排除当日已推送过的候选（已推送的剔除避免旧事件占用 dayEvent）
  const excludeCodes = fallback ? [] : [...firedCodes];
  // noCache（2026-12-26 用户新增「模式诊断」手动即时重算）：无缓存纯实时，强制 strict 无缓存分时路径
  const signal = await getBlockClimax5BuySignal({ dateStr, minute: minuteKey, excludeCodes, strict: noCache ? true : strict, noCache });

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
    console.error(`[板块集体高潮] ${dateStr} 买点信号诊断失败: ${snapshot.error}`);
    // 诊断失败也落盘（2026-12-25 用户要求：板块集体高潮在 data/logs/buy_and_sell_diagnoise 落日志）
    logBlockClimax({ date: dateStr, error: snapshot.error, note: '买点信号诊断失败' });
    wsServer.broadcast({ type: 'block_climax_candidates', ts: Date.now(), open: false, data: getDisplayData() });
    return false;
  }

  snapshot = {
    date: dateStr,
    dataDate: dateStr,
    fallback,
    updatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
    minute: signal.minute,
    inBuyWindow: signal.inBuyWindow === true,
    openTechEmotion: signal.openTechEmotion != null ? signal.openTechEmotion : null,
    techEmoGateBlocked: signal.techEmoGateBlocked === true,
    climaxBlocks: signal.climaxBlocks || [],
    poolSize: signal.poolSize,
    // 展示快照不展示「今日信号」（避免把最近交易日的历史买点当成今日买点）
    dayEvent: fallback ? null : signal.dayEvent,
    candidates: signal.candidates || [],
    checks: fallback ? [] : signal.checks,
    error: null,
  };

  // 过期回溯买点防重放：getBlockClimax5BuySignal 会取「最后一个已收盘桶」判定，服务中途启动/重启时
  // （内存推送状态已清空）会把几小时前的桶命中当新买点推送。规则：仅当触发分钟在最近
  // STALE_EVENT_TOLERANCE_MIN 分钟内才视为有效信号；过期事件仅标记已消费（firedCodes）。
  // 2026-12-25 修复：新鲜度只对「本轮新发现、尚未进入待推送队列」的事件校验——已在 pendingPush
  // 排队等冷却结束的事件不再按「触发分钟 vs 当前分钟」比较，否则冷却 5 分钟 = 5 分钟桶长，冷却期内
  // 的合法买点必然被判过期丢弃（线上表现为命中高潮却没推送卡片）。
  if (notify && !fallback && signal.dayEvent && !pendingPush && minuteKey != null) {
    const evMd = minuteOfDayOf(signal.dayEvent.event?.minute);
    const curMd = minuteOfDayOf(minuteKey);
    if (curMd - evMd > STALE_EVENT_TOLERANCE_MIN) {
      const stale = signal.dayEvent;
      if (!firedCodes.has(stale.code)) {
        firedCodes.add(stale.code);
        console.log(`[板块集体高潮] ${dateStr} 丢弃过期回溯买点：${stale.name}（${stale.code}）触发于 ${fmtMinute(stale.event.minute)}，早于最近 ${STALE_EVENT_TOLERANCE_MIN} 分钟（服务中途启动防重放），仅标记已消费、不推送`);
      }
      signal.dayEvent = null;
      signal.checks = [];
      snapshot.dayEvent = null;
      snapshot.checks = [];
      logBlockClimax({
        date: dateStr,
        stocks: [buildStockOf(stale)],
        climaxBlocks: signal.climaxBlocks,
        poolSize: signal.poolSize,
        note: `丢弃过期回溯买点（触发分钟早于最近 ${STALE_EVENT_TOLERANCE_MIN} 分钟，服务中途启动防重放），不推送`,
      });
    }
  }

  // 新发现的新鲜买点先进入待推送队列：冷却期内不再丢弃，冷却结束由 flushPendingPush 补推
  if (notify && !fallback && signal.dayEvent && !pendingPush) {
    pendingPush = {
      dayEvent: signal.dayEvent,
      checks: signal.checks,
      climaxBlocks: signal.climaxBlocks,
      poolSize: signal.poolSize,
      detectedAt: Date.now(),
    };
  }

  // 买点命中通知：不限推送次数，仅要求距上一次推送 ≥ 5 分钟冷却
  if (notify && !fallback) await flushPendingPush(dateStr);

  // 每轮诊断落盘（2026-12-25 用户要求）：与其他策略一致在 data/logs/buy_and_sell_diagnoise/<date>.jsonl
  // 记录当轮快照（高潮板块 / 区间候选 / 科技情绪门禁 / 买点事件），无论是否命中都留痕，便于排查推送时间线；
  // 非交易日 fallback 展示轮（历史日期）不落盘，避免日志噪音
  if (!fallback) {
    const candsAll = signal.candidates || [];
    const climaxNow = signal.climaxBlocks || [];
    logBlockClimax({
      date: dateStr,
      stocks: signal.dayEvent ? [buildStockOf(signal.dayEvent)] : [],
      checks: signal.checks,
      climaxBlocks: climaxNow,
      poolSize: signal.poolSize,
      note: `5 分钟桶诊断（${fmtMinute(signal.minute)}）：高潮板块 ${climaxNow.length} 个（${climaxNow.map((b) => b.blockName).join('、') || '无'}）`
        + `，区间候选 ${candsAll.length} 只（处于高潮板块 ${candsAll.filter((c) => c.inClimax).length} 只）`
        + `，9:30 竞价科技情绪 ${signal.openTechEmotion != null ? Number(signal.openTechEmotion).toFixed(2) : '缺失'}`
        + `${signal.techEmoGateBlocked === true ? '（≥30 门禁拦截，当日不买）' : ''}`
        + `${signal.dayEvent ? '；本轮命中买点（推送另有记录）' : ''}`,
    });
  }

  // 每次诊断后（不只命中时）广播候选快照
  wsServer.broadcast({ type: 'block_climax_candidates', ts: Date.now(), open: false, data: getDisplayData() });
  return true;
};

// ============================================================
// 非交易日/非盘中：用最近交易日数据生成展示快照（不产生买点、不推送通知）
// ============================================================
const refreshFallbackSnapshot = async () => {
  const nowMs = Date.now();
  if (nowMs - fallbackAt < FALLBACK_REFRESH_MS) return; // 5 分钟节流，避免反复重算
  fallbackAt = nowMs;
  const todayStr = dayjs().format('YYYYMMDD');
  const dates = (getTrainingCampDates() || []).filter((d) => d <= todayStr);
  if (dates.length === 0) return;
  // 已有该日有效快照（盘中/收盘后生成）→ 直接复用，不覆盖
  if (snapshot && !snapshot.error && snapshot.date === dates[0]) return;
  for (const d of dates.slice(0, FALLBACK_LOOKBACK_DAYS)) {
    if (snapshot && !snapshot.error && snapshot.date === d) return;
    // eslint-disable-next-line no-await-in-loop
    const ok = await runDiagnosis(d, null, { notify: false, fallback: true, strict: false });
    if (ok) return;
  }
};

// ============================================================
// 主循环（每 30s；交易日 09:30-15:05 实时诊断，买点按 5 分钟桶粒度；其余时间用最近交易日生成展示快照）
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
    // 冷却期内排队等推送的买点：每 tick 先尝试补推（可能跨桶，不能等下一次诊断重算）
    await flushPendingPush(dateStr);
    // 5 分钟桶粒度：对齐回测 5 分钟桶判定（同一桶只诊断一次）
    const bucketMinuteOfDay = minuteOfDay - (minuteOfDay % 5);
    const minuteKey = Math.floor(bucketMinuteOfDay / 60) * 100 + (bucketMinuteOfDay % 60);
    if (lastDiagBucket === minuteKey) return; // 同一 5 分钟桶只诊断一次
    // 仅诊断成功才记账：诊断失败（数据未就绪 / 分时拉取异常 / 抛错）时保留桶未消费，
    // 下一个 30s tick 会在同一桶内重试，避免一次失败就让整桶买点消失（2026-12-25 修复）
    const ok = await runDiagnosis(dateStr, minuteKey);
    if (ok !== false) lastDiagBucket = minuteKey;
  } catch (e) {
    console.error('板块集体高潮线上轮询任务异常:', e.message);
  } finally {
    running = false;
  }
};

// ============================================================
// 手动即时诊断（2026-12-26 用户新增：前端「模式诊断」悬浮窗点击后立即重算，不等 30s tick）
//   盘中：绕过「同一 5 分钟桶只诊断一次」门控立即 runDiagnosis（推送仍走冷却队列，不会重复发卡）；
//   非交易日/非盘中：绕过 5 分钟节流与「已有快照直接复用」守卫，用最近交易日强制重算展示快照；
//   两种分支均 noCache 无缓存纯实时（2026-12-26 用户要求）：候选池/板块分时/个股分时全部重新在线拉取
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
      const bucketMinuteOfDay = minuteOfDay - (minuteOfDay % 5);
      const minuteKey = Math.floor(bucketMinuteOfDay / 60) * 100 + (bucketMinuteOfDay % 60);
      // 强制诊断：不检查 lastDiagBucket（同一桶也重算）；noCache 无缓存纯实时重新拉取全量数据
      await runDiagnosis(dateStr, minuteKey, { noCache: true });
      if (lastDiagBucket == null) lastDiagBucket = minuteKey;
    } else {
      const todayStr = dayjs().format('YYYYMMDD');
      const dates = (getTrainingCampDates() || []).filter((d) => d <= todayStr);
      for (const d of dates.slice(0, FALLBACK_LOOKBACK_DAYS)) {
        // 无缓存纯实时重建（2026-12-26 用户要求：不管什么时候都重新拉取数据计算）
        // eslint-disable-next-line no-await-in-loop
        const ok = await runDiagnosis(d, null, { notify: false, fallback: true, noCache: true });
        if (ok) break;
        // 无缓存重建失败（如行情源不再服务该历史日期 / 全量拉取超时）→ 退回缓存路径，保证展示快照不中断
        // eslint-disable-next-line no-await-in-loop
        const okCached = await runDiagnosis(d, null, { notify: false, fallback: true, strict: false });
        if (okCached) break;
      }
    }
    return getDisplayData();
  } catch (e) {
    console.error('板块集体高潮手动即时诊断异常:', e.message);
    return { ...getDisplayData(), error: e.message || '即时诊断失败' };
  } finally {
    running = false;
  }
};

const start = () => {
  if (timer) return; // 幂等：重复调用不重复启动
  tick();
  timer = setInterval(tick, TICK_MS);
  console.log('板块集体高潮5%线上服务已启动（交易日 09:30-15:05 每 30s 轮询，买点按 5 分钟桶诊断一次）');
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
};
