// 买点 / 卖点诊断 WebSocket 客户端单例（前端不再各自轮询）
//   后端按模式诊断间隔集中计算（科技进攻 5min / 情绪游资 3min / 攻防兼备 3min；卖点每 10s），经 WebSocket 推送：
//     { type:'buy_point' | 'sell_point', mode, bucket, ts, data, open }
//     - data = 完整诊断结果（供卡片/抽屉实时展示）；买点命中时 data.stocks 直接携带可买个股
//     - open = true 表示「命中且需要前端弹出卖点/买点提示」，前端据此打开抽屉/弹窗（飞书由后端统一发送）
//       （卖点：情绪游资-极致胜率模式下命中即推送；其余模式为「命中且进入新的 5 分钟桶」）
//   多个页面/组件共享同一连接；断线指数退避重连，页面重新可见时主动重连。
import axios from 'axios';

// WebSocket 走同源：浏览器当前访问的 host 是什么，就用什么（localhost / 局域网 IP / 域名）
// Vite dev server 在 /ws 上代理到后端 3000 端口；生产部署时由反向代理把 /ws 转发到后端
const WS_URL = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
const RECONNECT_BASE_MS = 2000;
const RECONNECT_MAX_MS = 30000;
const PUSH_TYPES = ['buy_point', 'sell_point', 'buy_point_blocked', 'fund_gate', 'ice_delay_wait', 'wash_fusion_candidates', 'wash_fusion_buy', 'ice_rebound_candidates', 'ice_rebound_buy', 'block_climax_candidates', 'block_climax_buy', 'strategy_signal', 'emotion_resonance', 'buy_point_preheat', 'monitor_snapshot', 'market_surge_alert', 'block_climax', 'block_pre_climax', 'today_plan_alert', 'zhusheng_ai_result', 'zhusheng_ai_error'];

let socket = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let connecting = false;
// 按类型保存最近一条消息，供晚挂载组件补发（打开即有数据）
const lastByType = {};
const listeners = new Set();
// debug 自检消息（debug_ping/pong/pong_ack）单独走一条分发通道
const debugListeners = new Set();
const activeCount = () => listeners.size + debugListeners.size;
const isDebugType = (t) => typeof t === 'string' && t.startsWith('debug_');

// ==================== 请求-回执（前端→后端→前端） ====================
// 前端主动发消息并等待后端回传 ack（ack 需带回相同 reqId），用于「即刻监控」等需要结果反馈的触发。
// ack 不走 notify 分发给普通订阅者，避免污染 lastByType / 触发无关组件。
const ackWaiters = new Map(); // reqId -> { resolve, reject, timer }
let reqSeq = 0;
const genReqId = () => `r${Date.now().toString(36)}${(reqSeq += 1).toString(36)}`;

export const sendRequest = (msg, { ackType, timeout = 12000 } = {}) => new Promise((resolve, reject) => {
  ensureConnected();
  const reqId = genReqId();
  const timer = setTimeout(() => {
    if (ackWaiters.delete(reqId)) reject(new Error(`等待${ackType || '回执'}超时，请稍后重试`));
  }, timeout);
  ackWaiters.set(reqId, { resolve, reject, timer });
  const ok = sendRaw({ ...msg, reqId });
  if (!ok) {
    clearTimeout(timer);
    ackWaiters.delete(reqId);
    reject(new Error('WebSocket 未连接，请稍后重试'));
  }
});

// ==================== 弹卡对账（2026-11-09 用户新增） ====================
// 凡 open:true 的弹卡类广播，后端都会补全局唯一 aid 并登记（保留 12 小时，GET /pending_alerts 拉取）。
// 前端若在广播瞬间不在线（页面未开 / WS 断连 / 服务重启）会错过弹卡；
// 本模块在 WS 连上 / 页面重新可见时拉取对账：本地没弹过的一律经 notify() 以 open:true 重新分发，
// 复用各组件现有订阅逻辑弹卡（GlobalDiagnosisAlert 卡片 / App 屏蔽弹窗等无需改动）。
const SHOWN_KEY = 'ws_alert_shown_ids';    // localStorage 已弹记录 { [aid]: 时间戳 }
const SHOWN_TTL_MS = 3 * 24 * 3600 * 1000; // 已弹记录保留 3 天，防 localStorage 无限膨胀
const dispatchedIds = new Set();           // 本次会话已分发过的 aid（防在线推送与对账拉取重复弹）

const loadShownIds = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(SHOWN_KEY) || '{}');
    const cutoff = Date.now() - SHOWN_TTL_MS;
    const out = {};
    Object.keys(raw).forEach((id) => { if (raw[id] >= cutoff) out[id] = raw[id]; });
    return out;
  } catch {
    return {};
  }
};

// 标记某条提醒「已弹」：写入 localStorage + 本会话内存去重集合
const markAlertShown = (aid) => {
  if (!aid) return;
  dispatchedIds.add(aid);
  try {
    const shown = loadShownIds();
    shown[aid] = Date.now();
    localStorage.setItem(SHOWN_KEY, JSON.stringify(shown));
  } catch { /* 忽略 */ }
};

// 对账补弹：拉取后端登记的 open:true 广播，本地没弹过的重新分发（消息带 replayed:true 便于排查）
let replaying = false;
export const replayPendingAlerts = async () => {
  if (replaying || activeCount() === 0) return;
  replaying = true;
  try {
    const res = await axios.get(`/pending_alerts`, { timeout: 5000 });
    const list = Array.isArray(res.data) ? res.data : [];
    if (list.length === 0) return;
    const shown = loadShownIds();
    let replayed = 0;
    for (const item of list) {
      if (!item || !item.id || !item.msg || !item.msg.type) continue;
      if (dispatchedIds.has(item.id) || shown[item.id]) continue; // 已弹过（本会话或历史）不重弹
      markAlertShown(item.id);
      notify({ ...item.msg, replayed: true });
      replayed += 1;
    }
    if (replayed > 0) console.log(`[ws对账] 补弹 ${replayed} 条漏收提醒`);
  } catch (e) {
    console.error('[ws对账] 拉取待补弹提醒失败:', e);
  } finally {
    replaying = false;
  }
};

const notify = (msg) => {
  if (msg && msg.type) lastByType[msg.type] = msg;
  [...listeners].forEach((fn) => {
    try {
      fn(msg);
    } catch (e) {
      console.error('诊断 WS 回调异常:', e);
    }
  });
};

const dispatchDebug = (msg) => {
  [...debugListeners].forEach((fn) => {
    try {
      fn(msg);
    } catch (e) {
      console.error('debug WS 回调异常:', e);
    }
  });
};

// 直接向服务端发送一条消息（调试面板自检协议使用）
export const sendRaw = (obj) => {
  if (socket && socket.readyState === 1 /* OPEN */) {
    try {
      socket.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }
  return false;
};

const scheduleReconnect = () => {
  if (reconnectTimer || activeCount() === 0) return;
  const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS);
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureConnected();
  }, delay);
};

function ensureConnected() {
  if (connecting) return;
  if (socket && (socket.readyState === 0 || socket.readyState === 1)) return; // CONNECTING / OPEN
  connecting = true;
  try {
    socket = new WebSocket(WS_URL);
  } catch {
    connecting = false;
    scheduleReconnect();
    return;
  }
  socket.onopen = () => {
    connecting = false;
    reconnectAttempts = 0;
    replayPendingAlerts(); // 对账补弹：连上后立刻检查有没有漏收的弹卡提醒
  };
  socket.onmessage = (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }
    if (!msg || !msg.type) return;
    // 请求-回执：带 reqId 的 ack 直接交给对应等待者，不分发给普通订阅者 / 不写入 lastByType
    if (msg.reqId && ackWaiters.has(msg.reqId)) {
      const waiter = ackWaiters.get(msg.reqId);
      ackWaiters.delete(msg.reqId);
      clearTimeout(waiter.timer);
      if (msg.success === false) waiter.reject(new Error(msg.message || '请求失败'));
      else waiter.resolve(msg);
      return;
    }
    // debug 双向自检：后端主动推送 debug_ping → 前端自动回 debug_pong
    if (msg.type === 'debug_ping' && msg.src === 'server') {
      sendRaw({ type: 'debug_pong', seq: msg.seq, src: 'client' });
    }
    if (PUSH_TYPES.includes(msg.type)) {
      if (msg.open === true && msg.aid) markAlertShown(msg.aid); // 在线收到弹卡推送即记账，避免对账时重复弹
      notify(msg);
    } else if (isDebugType(msg.type)) dispatchDebug(msg);
  };
  socket.onclose = () => {
    connecting = false;
    socket = null;
    PUSH_TYPES.forEach((t) => { delete lastByType[t]; });
    // 连接断开时拒绝所有在途请求，避免前端一直 loading
    ackWaiters.forEach((waiter) => {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('WebSocket 连接已断开'));
    });
    ackWaiters.clear();
    scheduleReconnect();
  };
  socket.onerror = () => { /* 随后触发 onclose，由 onclose 负责重连 */ };
}

// 订阅指定类型推送：若有该类型最近一条消息会立即回调一次（打开即有数据）；返回取消订阅函数
//   注意：补发时去掉 open 标记，避免组件晚挂载时因历史 open:true 重复打开抽屉/弹窗
export const subscribePush = (type, handler) => {
  const wrapped = (msg) => {
    if (msg && msg.type === type) handler(msg);
  };
  listeners.add(wrapped);
  const last = lastByType[type];
  if (last) {
    try {
      wrapped({ ...last, open: false });
    } catch (e) {
      console.error('诊断 WS 回调异常:', e);
    }
  }
  ensureConnected();
  return () => {
    listeners.delete(wrapped);
    if (activeCount() === 0 && socket) {
      try { socket.close(); } catch { /* 忽略 */ }
    }
  };
};

// 买点订阅（保持既有调用不变）
export const subscribeBuyPointPush = (handler) => subscribePush('buy_point', handler);
// 卖点订阅
export const subscribeSellPointPush = (handler) => subscribePush('sell_point', handler);
// 买点屏蔽通知订阅（快进快出强卖当日禁买：其余买点条件通过但被策略规则拦截时后端推送，open:true 实时弹窗）
export const subscribeBuyPointBlockedPush = (handler) => subscribePush('buy_point_blocked', handler);

// 冰点转折延时观察订阅（2026-10-23 用户新增）：买点触发且属冰点转折时后端广播
// { type:'ice_delay_wait', mode, bucket, ts, data:{ phase:'wait', triggerTime, executeTime, delayMin, message } }，
// 前端展示「延时 15min 观察资金聚焦主线板块」等待卡片；到点后由 buy_point（data.iceDelay.phase='ready'）给出个股
export const subscribeIceDelayWaitPush = (handler) => subscribePush('ice_delay_wait', handler);

// 快进快出「资金净流入阈值动态调节」推送订阅（2026-10-21 用户新增）：
// 后端每次跑完回测（每日首次启动回测 / 持仓增删后台重跑）后广播
// { type:'fund_gate', ts, data:{ threshold, consecutiveBelow, tradeCount, computedAt, reason, range } }，
// 前端据此实时更新资金净流入阈值文案；页面刷新时的初始值走 HTTP /emo_quick_fund_gate（见 useFundGate）
export const subscribeFundGatePush = (handler) => subscribePush('fund_gate', handler);

// 情绪游资-极致赔率（2026-11-01 用户新增）：
//   候选股列表 { type:'wash_fusion_candidates', open, ts, data:{ date, updatedAt, count, firstBoard, secondBoard, rules } }
//     - 交易日 09:10 起整理完成后 open:true；09:15-15:00 每 3s 轮询 open:false → 仅刷新列表
//   买点触达 { type:'wash_fusion_buy', open:true, ts, data:{ date, source, sourceLabel, stocks:[...], checks, positionHint, remind, rules } }
//     - 首板起爆：09:25-9:30 竞价涨幅 ≥ 5% 的候选每 30s 提前提醒一次；09:30-9:40 盘中分时涨幅首次 +8% 弹出一次
//     - 二板起爆：09:30-14:30 盘中分时涨幅首次 +8% 弹出一次（竞价必须高开）
//     - 前端由 GlobalDiagnosisAlert 用统一买点诊断卡片展示，飞书由后端发送
export const subscribeWashFusionCandidatesPush = (handler) => subscribePush('wash_fusion_candidates', handler);
export const subscribeWashFusionBuyPush = (handler) => subscribePush('wash_fusion_buy', handler);

// 冰点反弹-率先冲击5%（2026-11-28 用户新增）：
//   候选池 { type:'ice_rebound_candidates', open, ts, data:{ date, updatedAt, minute, pushing, gateOpen,
//     gates:{ prevTechEmotion, iceSeq }, poolSize, dayEvent, candidates, checks, notified } }
//     前端 5s 轮询 /ice_rebound_snapshot + 本推送刷新（开盘实战页候选卡片 + 买点诊断卡共用）
//   买点触发 { type:'ice_rebound_buy', open:true, ts, data:{ date, source, sourceLabel,
//     stocks:[{ code, name, event:{minute,px,pct}, ... }], checks, rules } }
//     前端由 GlobalDiagnosisAlert 用统一买点诊断卡片展示，飞书由后端发送
export const subscribeIceReboundCandidatesPush = (handler) => subscribePush('ice_rebound_candidates', handler);
export const subscribeIceReboundBuyPush = (handler) => subscribePush('ice_rebound_buy', handler);

// 冰点反弹 9:26 竞价命中检查（2026-12-26 用户新增）：每交易日 9:26（竞价 9:25 结束后）按当日竞价结果
//   判定是否有个股会在 9:30 一开盘就命中「率先冲击 +5%」买点，不管有没有命中都广播一次供前端弹窗：
//   { type:'ice_rebound_auction', open:true, ts, data:{ date, updatedAt, auctionDone, mock,
//     gate:{ gateOpen, prevTechEmotion, prevDate, classicGateOpen, iceSeqOk, iceSeq, recentOver },
//     rules:{ hitPct, floatCapPct, buyWindow, stockMinCapYi }, poolSize,
//     buyNow:[{ code, name, gap, price, capYi, blocks }],      // 竞价命中 → 9:30 开盘买入
//     excluded:[{ code, name, gap, capYi, reason }],           // 竞价 ≥ +5% 但被过滤（超窗/涨停/市值/门禁）
//     watchCount, quoteMissing, note } }
//   调试面板手动触发的消息额外带 mock:true 标记（前端绕过当日已弹去重直接弹窗）
export const subscribeIceReboundAuctionPush = (handler) => subscribePush('ice_rebound_auction', handler);

// 板块集体高潮5%（2026-12-25 用户新增）：
//   候选快照 { type:'block_climax_candidates', open, ts, data:{ date, updatedAt, minute, inBuyWindow, pushing,
//     climaxBlocks:[{ blockName, avgChange, stockCount, over8Count, over5Count, over11Count }],
//     poolSize, dayEvent, candidates:[{ code, name, pct, blockName, inClimax, isBuy, skipReason? }], checks, notified, fallback } }
//     前端 5s 轮询 /block_climax_snapshot + 本推送刷新（开盘实战页候选卡片 + 买点诊断卡共用）
//   买点触发 { type:'block_climax_buy', open:true, ts, data:{ date, source, sourceLabel,
//     stocks:[{ code, name, blockName, event:{minute,px,pct}, ... }], climaxBlocks, checks, rules } }
//     前端由 GlobalDiagnosisAlert 用统一买点诊断卡片展示，飞书由后端发送
export const subscribeBlockClimaxCandidatesPush = (handler) => subscribePush('block_climax_candidates', handler);
export const subscribeBlockClimaxBuyPush = (handler) => subscribePush('block_climax_buy', handler);

// 策略中心命中推送（2026-11-06 用户新增）：后端策略轮询新命中时广播
//   { type:'strategy_signal', ts, open:true, data:{ signals:[{ id, time, read, strategyId, title, description, severity, isBullish }] } }
//   前端由 GlobalDiagnosisAlert 用类似买点诊断的全局卡片提醒（悬浮策略球/抽屉不受影响）；
//   MOCK 调试消息额外带 mock:true 标记
export const subscribeStrategySignalPush = (handler) => subscribePush('strategy_signal', handler);

// 买点预热推送（2026-11-15 用户新增）：各策略在自己的诊断频控内，预热条件满足且买点尚未命中时广播
//   { type:'buy_point_preheat', ts, open:true, mode, data:{ kind:'tech'|'extreme_win'|'wash_fusion',
//     title, message, stocks:[{ code, stockName, change, delta?, sourceLabel? }], threshold, timestamp, mock } }
//   前端由 GlobalDiagnosisAlert 用与买点诊断类似的卡片展示；MOCK 调试消息额外带 mock:true 标记
export const subscribeBuyPointPreheatPush = (handler) => subscribePush('buy_point_preheat', handler);

// 大盘 × 板块情绪共振推送（2026-11-07 用户新增）：
//   后端每 5 分钟（block_amount_poll 触发）计算即时情绪周期，大盘情绪温度 ≥60 且板块
//   当日情绪周期达到全面高潮 / 一致加速时广播
//   { type:'emotion_resonance', ts, open:true, data:{ date, marketTemperature, threshold,
//     blocks:[{ board, phase, count, ratio, prevRatio, deltaRatio, reason }] } }
//   前端由 GlobalDiagnosisAlert 弹出全局共振提示；MOCK 调试消息额外带 mock:true 标记
export const subscribeEmotionResonancePush = (handler) => subscribePush('emotion_resonance', handler);

// 10 分钟监控快照推送（2026-11-21 用户新增）：后端每整 10 分钟生成一次监控快照并广播
//   { type:'monitor_snapshot', ts, open:true, data:{ id, date, time, createdAt, windowMinutes,
//     change:{ up:[{name,value,delta}], down:[...] }, fund:{...}, volume:{...} } }
//   前端由 FloatingMonitorAlarm 收到 open:true 时右下角弹监控卡片，并写入抽屉列表
export const subscribeMonitorSnapshotPush = (handler) => subscribePush('monitor_snapshot', handler);

// 大盘放量急拉 · 重点板块推送（后端判定条件 + 实时拉取板块数据后广播）
//   { type:'market_surge_alert', ts, open:true, data:{ trigger:{ amountDiff, amountTotal, cyb, kcb, hitCyb, hitKcb, time },
//     blocks:[{ blockName, avgChange, avgChange1mAgo, delta1m, stockCount, stocks }], historyTime } }
//   前端 MarketSurgeAlert 收到 open:true 直接打开弹窗展示（数据已在后端准备完成）
export const subscribeMarketSurgeAlertPush = (handler) => subscribePush('market_surge_alert', handler);

// 板块高潮推送（后端每 5 分钟判定一次，新达到高潮时广播）
//   { type:'block_climax', ts, open:true, data:{ date, time,
//     blocks:[{ blockName, avgChange, stockCount, over8Count, over5Count, over11Count,
//       stocks:[{ code, name, change }] }] } }（stocks 已按涨幅从高到低排序）
//   前端 BlockClimaxAlert 收到 open:true 直接弹出全局弹窗；MOCK 调试消息额外带 mock:true 标记
export const subscribeBlockClimaxPush = (handler) => subscribePush('block_climax', handler);

// 板块预高潮推送（后端每 5 分钟判定一次，新达到预高潮时广播）
//   { type:'block_pre_climax', ts, open:true, data:{ date, time,
//     blocks:[{ blockName, avgChange, stockCount, over5Count,
//       stocks:[{ code, name, change }] }] } }（stocks 已按涨幅从高到低排序）
//   前端 BlockPreClimaxAlert 收到 open:true 直接弹出全局弹窗；MOCK 调试消息额外带 mock:true 标记
export const subscribeBlockPreClimaxPush = (handler) => subscribePush('block_pre_climax', handler);

// 每日看盘计划推送（2026-12-28 用户新增）：后端读取 todayplan.js，在计划日期交易日
// 固定时间点（竞价 09:26 / 10:00 / 11:30）判定「符合预期 / 不符合预期 / 需观察」并广播：
//   { type:'today_plan_alert', ts, open:true, data:{ date, planTitle, cycle, checkpointId,
//     checkpointTitle, checkpointTime, triggeredAt, verdict, verdictLabel, headline, advice,
//     reasons, metrics:{ indexes:[{ code, name, change, high, pullback, at10 }],
//     blocks:[{ blockName, avgChange }] }, rawText, mock } }
//   前端 TodayPlanAlert 收到 open:true 直接弹出全局弹窗；MOCK 调试消息额外带 mock:true 标记
export const subscribeTodayPlanAlertPush = (handler) => subscribePush('today_plan_alert', handler);

// 「即刻监控」触发（2026-11-22 用户新增）：前端主动发 WS 消息，后端立即用最新分时缓存
// 计算最近 10 分钟的板块涨幅 / 资金净流入 / 成交量占比排名，生成快照并经 monitor_snapshot 广播弹卡。
// 返回 ack：{ success, message, data }；success=false 时 reject（message 为失败原因）。
export const triggerInstantMonitor = () => sendRequest(
  { type: 'monitor_instant' },
  { ackType: 'monitor_instant_ack', timeout: 12000 }
);

// 本地广播：不经过后端 WS，直接把一条消息按推送协议分发给所有订阅者
//   （默认补 open:true，供前端自产自销的监控触发 / 调试面板 MOCK 使用）
export const publishLocalPush = (msg) => {
  if (!msg || !msg.type) return;
  notify({ open: true, ts: Date.now(), ...msg });
};

// 订阅 debug 自检消息（debug_pong / debug_ping / debug_pong_ack）；返回取消订阅函数
export const subscribeDebugWs = (handler) => {
  debugListeners.add(handler);
  ensureConnected();
  return () => {
    debugListeners.delete(handler);
    if (activeCount() === 0 && socket) {
      try { socket.close(); } catch { /* 忽略 */ }
    }
  };
};

// 同步全局策略模式到后端（后端据此集中诊断 / 发飞书，即使浏览器未打开也按当前模式运行）
// multi_mode 仅为前端「多选模式」下拉显示标记，不回传后端（多选列表走 syncStrategyModes）
export const syncStrategyMode = async (mode) => {
  if (mode === 'multi_mode') return;
  try {
    await axios.post(`/set_strategy_mode`, { mode });
  } catch (e) {
    console.error('同步策略模式到后端失败:', e);
  }
};

// 多选模式（2026-11-04 新增）：把弹窗勾选的模式列表缓存到后端，
// 后端买点诊断按列表内全部模式并行执行
export const syncStrategyModes = async (modes) => {
  try {
    await axios.post(`/set_strategy_modes`, { modes });
  } catch (e) {
    console.error('同步多选策略模式到后端失败:', e);
  }
};

// 拉取后端已缓存的多选模式列表（打开多选弹窗时回显；后端为持久化真源）
export const fetchStrategyModes = async () => {
  try {
    const res = await axios.get(`/get_strategy_modes`);
    return Array.isArray(res.data?.data?.modes) ? res.data.data.modes : null;
  } catch (e) {
    console.error('获取多选策略模式失败:', e);
    return null;
  }
};

// 后台标签页被浏览器挂起后恢复时主动重连 + 对账补弹
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && activeCount() > 0) {
      ensureConnected();
      replayPendingAlerts();
    }
  });
}
