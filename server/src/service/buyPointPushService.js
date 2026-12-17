// 买点诊断后端集中调度（按模式固定间隔执行，实时诊断）
//   - 各模式诊断间隔（分钟，对齐回测桶口径）：
//       科技进攻 tech_attack            → 每 5 分钟（9:30 / 9:35 / … / 15:00）
//       3日涨幅最大 highest_3d_gain     → 每 5 分钟（与科技进攻同一通用买点桶；不含快进快出屏蔽与冰点转折延时）
//       情绪游资-极致胜率 extreme_win   → 每 3 分钟（9:30 / 9:33 / … / 15:00）
//       攻防兼备 attack_defense         → 每 3 分钟（科技腿命中仍按 5 分钟闭合桶门控）
//       情绪游资-极致赔率 wash_fusion   → 由 washFusionLive 每 3s 独立推送，本服务不处理
//   - 每个间隔都会经 WebSocket 广播一条 buy_point 消息（open:false，用于前端卡片实时刷新；
//     未命中同样推送，只是 data.stocks 为空数组，不会展示个股）
//   - 命中且进入新的合法时间桶时：随消息携带可买个股（data.stocks，后端同一次诊断内产出），
//     同时发飞书 + 额外广播 open:true 让前端弹卡片（不再由前端二次请求榜单补个股）
//   - 每个间隔无论是否命中都写入本地诊断日志（diagnosisLog，按天文件，保留 30 天）
//   - 非交易日 / 午休 / 收盘后不执行；幂等状态落盘，重启同桶不重复发
//   - 各模式独立调度（2026-11-15）：不同模式各自加锁并行执行，单个模式诊断耗时过长
//     只会跳过它自己的下一轮槽位，不再阻塞 / 吞掉其他模式的 3 分钟或 5 分钟整数倍槽位
const fs = require('fs');
const path = require('path');
const dayjs = require('dayjs');
const { isTradingDay } = require('../utils');
const { getCurrentClosedBucket } = require('./buyPointBuckets');
const strategyModeState = require('./strategyModeState');
const wsServer = require('../wsServer');
const { notifyBuyPointFeishu, buildTechBuyStocks } = require('./buyPointNotifier');
const { getBuyPointChecks } = require('./buySellDiagnose');
const { getExtremeWinBuyPointChecks, MODE_EXTREME_WIN, MODE_ATTACK_DEFENSE, ATTACK_DEFENSE_BUY_CUTOFF_MINUTE, clearLiveTlineCache, clearTodayTlineCache } = require('./hotMoneyExtremeWin');
const { BUY_TIME_MAX_MINUTE } = require('./buySellBacktest');
const iceDelayBuy = require('./iceDelayBuy');
const buyPointPreheat = require('./buyPointPreheat');
const { logBuy } = require('./diagnosisLog');

const INTERVAL_MS = 10 * 1000;
// 科技进攻 10s 兜底（2026-11-15 用户要求）：5 分钟整数倍一旦命中买点，
// 前端必须在 10s 内看到卡片——候选股计算超时先发「命中买点」临时卡片，完成后补发完整卡片
const TECH_PROVISIONAL_TIMEOUT_MS = 10 * 1000;
const statePath = path.resolve(__dirname, '../data/buy_point_notify_state.json');

// 各模式诊断间隔（分钟）：每分钟边界由 10s tick 命中一次
const MODE_INTERVAL_MIN = {
  [strategyModeState.MODE_TECH_ATTACK]: 5,
  [strategyModeState.MODE_HIGHEST_3D_GAIN]: 5, // 3日涨幅最大：与科技进攻同一 5 分钟桶（通用买点回测桶口径）
  [MODE_EXTREME_WIN]: 3,
  [MODE_ATTACK_DEFENSE]: 3,
};

let timer = null;
// 每模式独立执行锁：慢诊断只阻塞自身，不吞掉其他模式的诊断槽（2026-11-15）
const runningModes = new Set();
// 冰点转折延时买入的 10s 推进锁（避免与诊断并行时重入）
let iceTicking = false;
// 每模式独立命中通知状态（2026-11-04 多选模式改造）：
//   { [mode]: { bucket: 主命中桶(科技进攻/情绪游资单模式), tech: 攻防兼备科技腿桶, ew: 攻防兼备情绪游资腿桶, blocked: 买点屏蔽桶 } }
let notifyStateByMode = {};
// 每个模式「本分钟是否已执行」：10s tick 在同一分钟内只执行一次，避免重复诊断/重复推送
const lastRunKeyByMode = new Map();
// 最近一次诊断数据：冰点转折延时/涨幅确认按 10s 独立 tick，需要复用对应模式的最新诊断结果
const lastDataByMode = new Map();

const readState = () => {
  try {
    if (!fs.existsSync(statePath)) return {};
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8') || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (e) {
    return {};
  }
};

const writeState = (obj) => {
  try {
    fs.writeFileSync(statePath, JSON.stringify(obj, null, 2));
  } catch (e) {
    console.error('写入买点通知状态失败:', e.message);
  }
};

// 取（或初始化）指定模式的通知状态；攻防兼备需要分源桶字段
const getModeState = (mode) => {
  if (!notifyStateByMode[mode]) {
    notifyStateByMode[mode] = mode === MODE_ATTACK_DEFENSE
      ? { bucket: null, tech: null, ew: null, blocked: null }
      : { bucket: null, blocked: null };
  }
  return notifyStateByMode[mode];
};

const writeNotifyState = () => {
  writeState({ date: dayjs().format('YYYYMMDD'), byMode: notifyStateByMode });
};

// 启动时恢复「今日已通知到的桶」，避免同桶内重启重复发送；
// 兼容旧单模式格式（mode/bucket/buckets/blockedBucket）迁移到 byMode
const loadLastNotifiedBucket = () => {
  const s = readState();
  const today = dayjs().format('YYYYMMDD');
  const sameDay = s && s.date === today;
  if (sameDay && s.byMode && typeof s.byMode === 'object') {
    notifyStateByMode = {};
    Object.entries(s.byMode).forEach(([mode, st]) => {
      if (st && typeof st === 'object') notifyStateByMode[mode] = { ...st };
    });
    return;
  }
  notifyStateByMode = {};
  if (!sameDay) return;
  if (s.mode === MODE_ATTACK_DEFENSE) {
    // 旧攻防兼备格式：优先读分源 buckets；仅旧单桶字段时保守视为两源均已通知到该桶
    notifyStateByMode[MODE_ATTACK_DEFENSE] = {
      bucket: s.bucket ?? null,
      tech: (s.buckets && s.buckets.tech) ?? s.bucket ?? null,
      ew: (s.buckets && s.buckets.ew) ?? s.bucket ?? null,
      blocked: s.blockedBucket ?? null,
    };
  } else if (s.mode) {
    notifyStateByMode[s.mode] = { bucket: s.bucket ?? null, blocked: s.blockedBucket ?? null };
  }
};

// 买点屏蔽检测（快进快出强卖当日禁买，2026-10-19 新增）：当日已有「情绪快进快出 10:00 强制卖出」
// 记录时买点诊断的 quick_out_no_rebuy 检查不通过（与回测 emoquick 策略「强卖当日禁止二次买入」对齐）。
// 若除该拦截项（及提示项）外其余前置条件全部通过，说明买点本应命中、仅被该规则屏蔽，
// 返回屏蔽信息供推送 buy_point_blocked；其余条件也有失败时属「买点本来就不命中」，不算屏蔽。
const detectQuickOutBlock = (data) => {
  if (!data || data.allPassed !== false) return null;
  const checks = Array.isArray(data.checks) ? data.checks : [];
  const noRebuy = checks.find((c) => c && c.id === 'quick_out_no_rebuy');
  if (!noRebuy || noRebuy.passed !== false) return null;
  const otherFailed = checks.filter((c) => c && c.passed === false
    && c.id !== 'quick_out_no_rebuy' && c.id !== 'quick_out_buy_hint');
  if (otherFailed.length > 0) return null;
  return {
    reason: noRebuy.reason || '当日已发生情绪快进快出 10:00 强制卖出，当日禁止二次买入，买点诊断不命中',
    value: noRebuy.value || null,
    failedChecks: otherFailed.map((c) => c.id),
  };
};

// 推送时间窗：非交易日不发；9:30 前不发；15:00 后不发；午休（11:31-12:59）不发。
// 注意：11:30 那一分钟仍运行，以捕获回测口径中的 11:30 桶。
const isInPushWindow = (date = new Date()) => {
  if (!isTradingDay(date)) return false;
  const m = date.getHours() * 60 + date.getMinutes();
  if (m < 9 * 60 + 30) return false;
  if (m > 15 * 60) return false;
  if (m >= 11 * 60 + 31 && m < 13 * 60) return false;
  return true;
};

const hhmmOf = (now) => now.getHours() * 100 + now.getMinutes();
const runKeyOf = (now) => `${dayjs(now).format('YYYYMMDD')}-${now.getHours() * 60 + now.getMinutes()}`;

// 当前模式是否到达诊断间隔（分钟数能被间隔整除）
const isModeDue = (mode, now) => {
  const interval = MODE_INTERVAL_MIN[mode];
  if (!interval) return false;
  const minute = now.getHours() * 60 + now.getMinutes();
  return minute % interval === 0;
};

// 同一轮诊断内产出「科技进攻 / 3日涨幅最大」可买个股（命中才调用，避免无命中时做全量榜单计算）
// 2026-11-30 修复：诊断路径此前不复用页面 /top_gainers_by_market 的「先清分时缓存再重算」口径，
//   复用了 stale/不完整的分时缓存时会把本应合格的候选（抗分歧缺失）误判掉，命中时卡片总显示无候选；
//   现在与页面端点同口径：首轮无候选 → 清 live/today 分时缓存后重算一次；并把候选评估明细带回供日志记录
// opts.disableGainTie（2026-12-16）：「3日涨幅最大」模式选股不含「涨幅接近按抗分歧优先」（纯 highest_3d_gain 口径）
const fetchTechStocks = async (techData, opts = {}) => {
  if (!techData || techData.allPassed !== true) return { result: null, stocks: [], reason: null };
  const attempt = async () => {
    const result = await buildTechBuyStocks(opts);
    return { result, stocks: result.pickStocks || [], reason: result.stockEmptyReason || null };
  };
  try {
    let out = await attempt();
    if (out.stocks.length === 0) {
      try {
        clearLiveTlineCache();
        clearTodayTlineCache();
      } catch (e) {
        console.error('科技进攻候选重算前清理分时缓存失败:', e.message);
      }
      out = await attempt();
      if (out.result) out.result.retriedAfterCacheClear = true;
    }
    return out;
  } catch (e) {
    console.error('获取科技进攻买点标的失败:', e.message);
    return { result: null, stocks: [], reason: `获取科技进攻标的失败：${e.message}` };
  }
};

// 汇总一条买点消息里展示给前端的个股（科技腿 + 情绪游资顺周期 + 逆周期）
const collectDisplayStocks = (data) => {
  if (!data) return [];
  const out = [];
  if (data.tech) {
    (data.tech.stocks || []).forEach((s) => out.push({ ...s, isTechPick: true }));
  }
  (data.stocks || []).forEach((s) => out.push({ ...s, isReverse: false }));
  const reverseTriggered = (data.reverse && Array.isArray(data.reverse.triggered)) ? data.reverse.triggered : [];
  reverseTriggered.filter((s) => s && s.timingPassed).forEach((s) => out.push({ ...s, isReverse: true }));
  return out;
};

const buildHitSources = (mode, data) => {
  const sources = [];
  if (!data) return sources;
  if (mode === MODE_ATTACK_DEFENSE) {
    if (data.tech && data.tech.allPassed === true) sources.push('tech');
    if (data.allPassed === true) sources.push('ew');
    if (data.reverse && data.reverse.allPassed === true) sources.push('ew_reverse');
    return sources.length > 0 ? sources : ['none'];
  }
  if (mode === strategyModeState.MODE_TECH_ATTACK) {
    return data.allPassed === true ? ['tech'] : ['none'];
  }
  if (data.allPassed === true) sources.push('ew');
  if (data.reverse && data.reverse.allPassed === true) sources.push('ew_reverse');
  return sources.length > 0 ? sources : ['none'];
};

const runDiagnosis = async (mode) => {
  if (mode === MODE_ATTACK_DEFENSE) {
    // 攻防兼备：双策略并行诊断，组合 data = 情绪游资顺周期（顶层）+ tech 字段（科技进攻完整诊断）
    const [techRes, ewRes] = await Promise.all([
      getBuyPointChecks(null, true, true, 1400), // 科技进攻=快进快出类，下午截止 14:00；force=true 保证每轮真实重算
      getExtremeWinBuyPointChecks(null, true, ATTACK_DEFENSE_BUY_CUTOFF_MINUTE),
    ]);
    return {
      data: {
        ...(ewRes?.data || {}),
        tech: techRes?.data || null,
        mode: MODE_ATTACK_DEFENSE,
      },
    };
  }
  if (mode === strategyModeState.MODE_HIGHEST_3D_GAIN) {
    // 3日涨幅最大（2026-12-16）：与回测 highest_3d_gain 同口径——通用买点诊断下午截止 13:30，
    // 不含快进快出两项检查（该模式无快进快出机制）
    return getBuyPointChecks(null, true, true, BUY_TIME_MAX_MINUTE, { skipQuickOutChecks: true });
  }
  return getBuyPointChecks(null, true, true, 1400); // 科技进攻=快进快出类，下午截止 14:00；force=true
};

// 攻防兼备 tick：双策略分源桶门控——科技进攻(tech)与情绪游资(ew)各自独立判定命中与通知（每桶每源至多一次），
// 任一源命中新桶即广播 open:true；tech 源的快进快出强卖当日禁买屏蔽检测独立生效（不遮蔽 ew 源）
const tickAttackDefense = async (mode, st, data, bucket, ewBucket, techStockResult, now) => {
  const techData = data.tech || null;
  const techBlocked = detectQuickOutBlock(techData);
  const techHit = !techBlocked && techData != null && techData.allPassed === true;
  const ewHit = data.allPassed === true || (data.reverse && data.reverse.allPassed === true);
  const hit = techHit || ewHit;

  // tech 屏蔽（其余前置条件全部通过但被禁买拦截）且 ew 未命中时，推买点屏蔽通知（独立桶门控，每桶一次）
  if (techBlocked && !ewHit && bucket != null && st.blocked !== bucket) {
    st.blocked = bucket;
    writeNotifyState();
    wsServer.broadcast({
      type: 'buy_point_blocked',
      mode,
      bucket,
      ts: Date.now(),
      open: true, // 实时推送才弹窗；前端晚挂载补发时 open 被去掉，不重复弹
      data: {
        ...techBlocked,
        strategy: 'highest_3d_gain_emoquick',
        strategyName: '3日涨幅最大&三日情绪-30快进快出',
      },
    });
    console.log(`[买点屏蔽] 桶 ${bucket} 科技进攻买点命中被快进快出强卖当日禁买规则拦截：${techBlocked.reason}`);
  }

  if (bucket == null && ewBucket == null) return;

  const techNewBucket = bucket != null && techHit && st.tech !== bucket;
  const ewNewBucket = ewBucket != null && ewHit && st.ew !== ewBucket;
  if (!techNewBucket && !ewNewBucket) return;

  // 冰点转折延时买入（2026-10-23）：科技腿命中且属冰点转折时，不立即通知买入，
  // 改为延时 15min 观察资金聚焦主线板块，到点由 iceDelayBuy.tick 推送个股
  const iceTriggered = techNewBucket && iceDelayBuy.canTrigger(bucket) && iceDelayBuy.isIceTransition();
  // 当日已进入冰点转折延时模式：科技腿后续普通买点通知一律抑制
  const techSuppressed = iceTriggered || iceDelayBuy.shouldSuppressTech();

  if (techNewBucket) st.tech = bucket;
  if (ewNewBucket) st.ew = ewBucket;
  writeNotifyState();
  // 广播用的桶键：情绪游资腿命中且科技桶未闭合时（如 9:30 / 9:33）用 3 分钟整数分钟 HHMM
  const msgBucket = bucket != null ? bucket : ewBucket;

  if (iceTriggered) {
    try {
      await iceDelayBuy.trigger({ mode, bucket });
    } catch (e) {
      console.error('冰点转折延时触发失败:', e.message);
    }
  } else if (techNewBucket && !techSuppressed) {
    try {
      await notifyBuyPointFeishu({
        mode,
        source: 'tech',
        triggerTime: dayjs(now).format('YYYY-MM-DD HH:mm:ss'),
        ...(techStockResult && techStockResult.feishuStocks ? { topStocks: techStockResult.feishuStocks } : {}),
      });
    } catch (e) {
      console.error('科技进攻买点飞书发送失败:', e.message);
    }
  }
  if (ewNewBucket) {
    try {
      await notifyBuyPointFeishu({
        mode,
        source: 'ew',
        triggerTime: dayjs(now).format('YYYY-MM-DD HH:mm:ss'),
        ...(Array.isArray(data.stocks) && data.stocks.length > 0 ? { buyStocks: data.stocks } : {}),
      });
    } catch (e) {
      console.error('情绪游资买点飞书发送失败:', e.message);
    }
  }
  if (techSuppressed) {
    // 科技腿已转为延时观察（或当日已完成延时买入）：仅情绪游资同时命中时才广播买点卡片（且只展示情绪游资腿）
    if (ewNewBucket) {
      wsServer.broadcast({
        type: 'buy_point',
        mode,
        bucket: msgBucket,
        ts: Date.now(),
        data: { ...data, tech: data.tech ? { ...data.tech, allPassed: false, stocks: [] } : null },
        hit,
        open: true,
      });
    }
    return;
  }
  wsServer.broadcast({ type: 'buy_point', mode, bucket: msgBucket, ts: Date.now(), data, hit, open: true });
};

// 单模式诊断 tick（多选模式下每个生效模式独立执行，通知桶状态按模式隔离）
const tickMode = async (mode, now) => {
  const startedAt = Date.now();
  try {
    if (mode === strategyModeState.MODE_WASH_FUSION) {
      // 情绪游资-极致赔率：买点诊断由 washFusionLive 每 3s 独立推送（wash_fusion_buy），这里不再执行
      return;
    }
    const st = getModeState(mode);
    let data = null;
    let error = null;
    try {
      const res = mode === MODE_EXTREME_WIN
        ? await getExtremeWinBuyPointChecks(null, true)
        : await runDiagnosis(mode);
      data = res && res.data ? res.data : null;
    } catch (e) {
      error = e.message || '诊断失败';
      console.error(`买点诊断执行失败(${mode}):`, error);
    }

    // 冰点转折延时买入到点：由外层 10s tick 独立推进（见 tick()），这里只缓存本轮诊断数据供其使用；
    // 避免把 15min 延时/涨幅确认也降到 3~5 分钟间隔
    if (data && (mode === strategyModeState.MODE_TECH_ATTACK || mode === MODE_ATTACK_DEFENSE)) {
      lastDataByMode.set(mode, data);
    }

    const bucket = mode === MODE_EXTREME_WIN ? hhmmOf(now) : getCurrentClosedBucket(now);
    const ewBucket = mode === MODE_ATTACK_DEFENSE ? hhmmOf(now) : null;

    if (!data) {
      // 诊断失败也推送一条消息（data 为空），保证「每个间隔都有消息」，前端会忽略空数据
      wsServer.broadcast({
        type: 'buy_point',
        mode,
        bucket,
        ts: Date.now(),
        data: null,
        hit: false,
        error,
        open: false,
      });
      logBuy({
        mode,
        bucket,
        hit: false,
        error,
        durationMs: Date.now() - startedAt,
        note: '本轮诊断结果为空',
      });
      return;
    }

    // 命中时在同一轮诊断内产出可买个股：科技腿走 3 日涨幅榜唯一候选；情绪游资腿由诊断结果自带 stocks
    let payloadData = data;
    let techStockResult = null;
    // 3日涨幅最大（2026-12-16）：走科技进攻同一套 5 分钟桶 + 3 日涨幅榜候选流程，但不含
    // 快进快出屏蔽 / 冰点转折延时买入（iceDelayBuy 为快进快出系列专属，回测纯 highest_3d_gain 无此机制）
    const isPureGainMode = mode === strategyModeState.MODE_HIGHEST_3D_GAIN;
    const isTechLikeMode = mode === strategyModeState.MODE_TECH_ATTACK || isPureGainMode;
    // 科技进攻 10s 兜底（2026-11-15 用户要求）：命中买点后如果候选股在 10s 内还没算完，
    // 先发一张不带候选股的命中卡片（WS + 飞书），后端继续计算，完成后补发完整卡片
    let bucketReserved = false;
    if (isTechLikeMode) {
      const useIceDelay = mode === strategyModeState.MODE_TECH_ATTACK;
      const provisionalEligible = bucket != null
        && data.allPassed === true
        && detectQuickOutBlock(data) == null
        && (!useIceDelay
          || (!(iceDelayBuy.canTrigger(bucket) && iceDelayBuy.isIceTransition()) && !iceDelayBuy.shouldSuppressTech()))
        && st.bucket !== bucket;
      let provisionalTimer = null;
      if (provisionalEligible) {
        // 提前占桶：10s 兜底卡片与随后补发的完整卡片共用同一桶，避免重复通知
        st.bucket = bucket;
        bucketReserved = true;
        writeNotifyState();
        const triggerTime = dayjs(now).format('YYYY-MM-DD HH:mm:ss');
        // 计时从本轮诊断开始（5 分钟整数倍）算起，保证 10s 内前端一定能看到卡片
        const remaining = Math.max(0, TECH_PROVISIONAL_TIMEOUT_MS - (Date.now() - startedAt));
        provisionalTimer = setTimeout(() => {
          wsServer.broadcast({
            type: 'buy_point',
            mode,
            bucket,
            ts: Date.now(),
            data: { ...data, stocks: [], stockPending: true },
            hit: true,
            provisional: true,
            open: true,
          });
          notifyBuyPointFeishu({ mode, triggerTime, provisional: true })
            .catch((e) => console.error('买点临时命中飞书发送失败:', e.message));
        }, remaining);
      }
      const tech = await fetchTechStocks(data, isPureGainMode ? { disableGainTie: true } : {});
      if (provisionalTimer) clearTimeout(provisionalTimer);
      techStockResult = tech.result;
      payloadData = {
        ...data,
        stocks: tech.stocks,
        stockEmptyReason: data.allPassed === true ? tech.reason : null,
      };
    } else if (mode === MODE_ATTACK_DEFENSE) {
      const tech = await fetchTechStocks(data.tech);
      techStockResult = tech.result;
      payloadData = {
        ...data,
        tech: data.tech
          ? { ...data.tech, stocks: tech.stocks, stockEmptyReason: data.tech.allPassed === true ? tech.reason : null }
          : null,
      };
    } else {
      // 情绪游资：getExtremeWinBuyPointChecks 已按命中结果返回 stocks / stockEmptyReason
      payloadData = {
        ...data,
        stocks: Array.isArray(data.stocks) ? data.stocks : [],
      };
    }

    const hit = mode === MODE_ATTACK_DEFENSE
      ? (payloadData.tech && payloadData.tech.allPassed === true)
        || payloadData.allPassed === true
        || (payloadData.reverse && payloadData.reverse.allPassed === true)
      : payloadData.allPassed === true
        || (payloadData.reverse && payloadData.reverse.allPassed === true);
    const displayStocks = collectDisplayStocks(payloadData);
    // 命中但无个股时的原因：攻防兼备优先展示科技腿（科技腿命中时），否则展示情绪游资腿
    const stockEmptyReason = mode === MODE_ATTACK_DEFENSE
      ? ((payloadData.tech && payloadData.tech.allPassed === true)
        ? (payloadData.tech.stockEmptyReason || null)
        : (payloadData.stockEmptyReason || null))
      : (payloadData.stockEmptyReason || null);

    // 预热提醒（2026-11-15）：在各自诊断频控内评估，只有「预热条件满足且买点未命中」才推送；
    // 攻防兼备按科技腿 / 情绪游资腿分别判断（某腿已命中只跳过该腿预热）
    // 被快进快出强卖规则屏蔽（当日禁买）时不预热，避免提示关注无法买入的标的
    const preheatData = mode === MODE_ATTACK_DEFENSE ? (payloadData.tech || payloadData) : payloadData;
    if (!detectQuickOutBlock(preheatData)) {
      buyPointPreheat.maybePushForMode(mode, payloadData);
    }

    // 1) 每个诊断间隔都广播一次（open:false）：命中/未命中都推，未命中时 stocks 为空数组
    wsServer.broadcast({
      type: 'buy_point',
      mode,
      bucket: mode === MODE_EXTREME_WIN ? bucket : (bucket != null ? bucket : ewBucket),
      ts: Date.now(),
      data: payloadData,
      hit,
      open: false,
    });

    // 2) 每个诊断间隔都落盘日志（无论是否命中）
    logBuy({
      mode,
      bucket,
      hit,
      sources: buildHitSources(mode, payloadData),
      checks: payloadData.checks,
      techChecks: mode === MODE_ATTACK_DEFENSE && payloadData.tech ? payloadData.tech.checks : null,
      reverseChecks: payloadData.reverseChecks,
      stocks: displayStocks,
      stockEmptyReason,
      // 科技进攻候选评估明细（2026-11-30 新增）：命中但无候选时可在日志里定位根因
      candidateDebug: techStockResult && techStockResult.debug ? { ...techStockResult.debug, retriedAfterCacheClear: !!techStockResult.retriedAfterCacheClear } : null,
      durationMs: Date.now() - startedAt,
    });

    // 攻防兼备：双策略分源桶门控 + 分源飞书通知，独立于单模式逻辑
    if (mode === MODE_ATTACK_DEFENSE) {
      await tickAttackDefense(mode, st, payloadData, bucket, ewBucket, techStockResult, now);
      return;
    }

    // 3) 买点屏蔽（快进快出强卖当日禁买）：其余前置条件全部通过但被该规则拦截时，抑制买点命中
    //    通知与飞书，改为推送 buy_point_blocked 屏蔽通知（每桶最多一次）
    const block = detectQuickOutBlock(payloadData);
    if (block) {
      if (bucket != null && st.blocked !== bucket) {
        st.blocked = bucket;
        writeNotifyState();
        wsServer.broadcast({
          type: 'buy_point_blocked',
          mode,
          bucket,
          ts: Date.now(),
          open: true, // 实时推送才弹窗；前端晚挂载补发时 open 被去掉，不重复弹
          data: {
            ...block,
            strategy: 'highest_3d_gain_emoquick',
            strategyName: '3日涨幅最大&三日情绪-30快进快出',
          },
        });
        console.log(`[买点屏蔽] 桶 ${bucket} 买点命中被快进快出强卖当日禁买规则拦截：${block.reason}`);
      }
      return;
    }

    // 4) 桶门控命中：命中且进入新的合法桶时，发飞书 + 额外广播 open:true（每桶最多一次）
    const canonicalHit = payloadData.allPassed === true
      || (payloadData.reverse && payloadData.reverse.allPassed === true);
    if (bucket == null || !canonicalHit) return;

    // 冰点转折延时买入（2026-10-23）：科技进攻模式命中且属冰点转折时，不立即通知买入，
    // 改为延时 15min 观察资金聚焦主线板块，到点由 iceDelayBuy.tick 推送个股
    if (mode === strategyModeState.MODE_TECH_ATTACK && iceDelayBuy.canTrigger(bucket) && iceDelayBuy.isIceTransition()) {
      st.bucket = bucket;
      writeNotifyState();
      try {
        await iceDelayBuy.trigger({ mode, bucket });
      } catch (e) {
        console.error('冰点转折延时触发失败:', e.message);
      }
      return;
    }

    // 当日已进入冰点转折延时模式：后续普通科技买点通知一律抑制（避免延时买入后又弹普通卡片）
    if (mode === strategyModeState.MODE_TECH_ATTACK && iceDelayBuy.shouldSuppressTech()) return;

    // 10s 兜底已提前占桶时（bucketReserved），本轮仍需补发带候选股的完整卡片
    if (st.bucket === bucket && !bucketReserved) return;

    st.bucket = bucket;
    writeNotifyState();

    try {
      if (mode === MODE_EXTREME_WIN) {
        await notifyBuyPointFeishu({
          mode,
          source: 'ew',
          triggerTime: dayjs(now).format('YYYY-MM-DD HH:mm:ss'),
          ...(Array.isArray(payloadData.stocks) && payloadData.stocks.length > 0 ? { buyStocks: payloadData.stocks } : {}),
        });
      } else {
        await notifyBuyPointFeishu({
          mode,
          triggerTime: dayjs(now).format('YYYY-MM-DD HH:mm:ss'),
          ...(techStockResult && techStockResult.feishuStocks ? { topStocks: techStockResult.feishuStocks } : {}),
        });
      }
    } catch (e) {
      console.error('买点飞书发送失败:', e.message);
    }
    wsServer.broadcast({ type: 'buy_point', mode, bucket, ts: Date.now(), data: payloadData, hit, open: true });
  } catch (e) {
    console.error(`买点诊断推送任务异常(${mode}):`, e.message);
    logBuy({ mode, hit: false, error: e.message, note: '诊断调度异常' });
  }
};

const tick = async () => {
  try {
    const now = new Date();
    if (!isInPushWindow(now)) return;

    // 多选模式（2026-11-04）：getModes() 返回生效模式集合（多选列表；未开启多选时为单模式），
    // 各模式按自己的诊断间隔独立并行执行；同一分钟每个模式只执行一次，避免 10s tick 重复计算。
    // 2026-11-15：不再串行 await，慢模式（如科技进攻全量重拉 3 分钟）只跳过自己下一轮，
    // 不会阻塞其他模式的 3 分钟整数倍槽位
    const modes = strategyModeState.getModes();
    for (const mode of modes) {
      if (mode === strategyModeState.MODE_WASH_FUSION) continue;
      if (!isModeDue(mode, now)) continue;
      if (runningModes.has(mode)) {
        console.warn(`[买点诊断] ${mode} 上一轮尚未完成，跳过本轮（不阻塞其他模式）`);
        continue;
      }
      const key = runKeyOf(now);
      if (lastRunKeyByMode.get(mode) === key) continue;
      lastRunKeyByMode.set(mode, key);
      runningModes.add(mode);
      tickMode(mode, now)
        .catch((e) => console.error(`买点诊断推送任务异常(${mode}):`, e.message))
        .finally(() => runningModes.delete(mode));
    }

    // 冰点转折延时买入 / 涨幅确认仍按 10s 独立推进（不受 3~5min 诊断间隔影响），
    // 使用对应模式最近一次诊断数据（到点即使没有新诊断也能按时执行）
    if (!iceTicking) {
      iceTicking = true;
      try {
        const activeMode = iceDelayBuy.getActiveMode();
        await iceDelayBuy.tick({ data: activeMode ? (lastDataByMode.get(activeMode) || null) : null });
      } catch (e) {
        console.error('冰点转折延时买入任务异常:', e.message);
      } finally {
        iceTicking = false;
      }
    }
  } catch (e) {
    console.error('买点诊断推送任务异常:', e.message);
  }
};

// 启动调度（挂在常驻 HTTP 服务进程上；进程退出即停止）
const start = () => {
  if (timer) return;
  loadLastNotifiedBucket();
  tick(); // 立即执行一次，启动即有数据
  timer = setInterval(tick, INTERVAL_MS);
  console.log('买点诊断集中推送服务已启动（按模式间隔：科技进攻/3日涨幅最大 5min / 情绪游资 3min / 攻防兼备 3min）');
};

const stop = () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
};

module.exports = { start, stop, isInPushWindow, MODE_INTERVAL_MIN };
