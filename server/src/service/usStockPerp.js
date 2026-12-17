// 美股暗盘（永续）监控数据服务（2026-12-16 用户新增）
//   数据源：coinglass 美股 summary 接口（fapi.coinglass.com，无需登录态）
//   每只股票展示三个价格 + 三个涨幅（2026-12-16 用户校准口径）：
//     ① 前一日收盘：todayClose（美股最近一个已完成常规交易时段的收盘价，即「前一日收盘价」），
//        前一日涨幅 = (todayClose - previousClose) / previousClose（previousClose 为再往前一个交易日收盘）
//     ② 夜盘：overnightPrice，夜盘涨幅 = (overnightPrice - todayClose) / todayClose
//     ③ 永续：cryptoInfo.indexPrice（币安等交易所永续指数价），
//        永续涨幅 = (indexPrice - todayClose) / todayClose（基准为前一日收盘价 todayClose，
//        而非夜盘收盘价；previousClose 是前两日收盘，不能用作涨跌幅基准）
//   短 TTL 缓存（15s）：弹窗手动刷新 / 自动轮询短时间重复打开时避免打爆上游接口；
//   单只股票失败或字段缺失时该行对应项返回 null（前端展示 '--'），不影响其余股票
const axios = require('axios');
const { batchParallel } = require('../utils');

// 展示顺序（用户指定）：NVDA → MU → SNDK → SKHY → ANT → INTC → AMD → GLW → LITE → COHR
//   → AAOI → MRVL → SPCX → ASML → TSM(用户写作 tsmavgo，实际为台积电 ADR) → META → MSFT → GOOGL → CRWV → AMZN
const SYMBOLS = [
  'NVDA', 'MU', 'SNDK', 'SKHY', 'ANT', 'INTC', 'AMD', 'GLW', 'LITE', 'COHR',
  'AAOI', 'MRVL', 'SPCX', 'ASML', 'TSM', 'META', 'MSFT', 'GOOGL', 'CRWV', 'AMZN',
];

const TTL_MS = 15 * 1000;
const REQUEST_TIMEOUT_MS = 15 * 1000;
const RETRY_TIMES = 2; // 单只股票失败重试次数（coinglass 偶发超时，并发拉取下首启更容易超时）

let cache = { ts: 0, data: null, building: null };

const fetchOne = async (symbol) => {
  let lastErr = null;
  for (let attempt = 0; attempt <= RETRY_TIMES; attempt += 1) {
    try {
      const res = await axios.get(`https://fapi.coinglass.com/stocks/api/v2/us-stocks/${symbol}/summary?symbol=${symbol}`, {
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          accept: 'application/json',
          language: 'zh',
          origin: 'https://www.coinglass.com',
          referer: 'https://www.coinglass.com/',
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
        },
      });
      return parseSummary(symbol, res?.data?.data);
    } catch (e) {
      lastErr = e;
      if (attempt < RETRY_TIMES) await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
  }
  throw lastErr;
};

const parseSummary = (symbol, d) => {
  const num = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  if (!d) return { symbol, name: symbol, indexPrice: null, nightPrice: null, todayClose: null, prevClose: null, perpPct: null, nightPct: null, prevPct: null };
  const indexPrice = num(d.cryptoInfo?.indexPrice);
  const nightPrice = num(d.overnightPrice);
  const todayClose = num(d.todayClose);
  const prevClose = num(d.previousClose);
  // 永续涨幅：(indexPrice - todayClose) / todayClose（基准为前一日收盘价 todayClose，
  // 注意接口的 previousClose 是前两日收盘，仅用于计算前一日涨幅）
  const perpPct = indexPrice != null && todayClose != null && todayClose !== 0
    ? Number((((indexPrice - todayClose) / todayClose) * 100).toFixed(2))
    : null;
  // 夜盘涨幅：(overnightPrice - todayClose) / todayClose
  const nightPct = nightPrice != null && todayClose != null && todayClose !== 0
    ? Number((((nightPrice - todayClose) / todayClose) * 100).toFixed(2))
    : null;
  // 前一日涨幅：(todayClose - previousClose) / previousClose
  const prevPct = todayClose != null && prevClose != null && prevClose !== 0
    ? Number((((todayClose - prevClose) / prevClose) * 100).toFixed(2))
    : null;
  return {
    symbol,
    name: d.nameZh || d.simpleName || d.name || symbol,
    indexPrice,
    nightPrice,
    todayClose,
    prevClose,
    perpPct,
    nightPct,
    prevPct,
  };
};

const getUsPerpDarkSnapshot = async (refresh = false) => {
  const now = Date.now();
  if (!refresh && cache.data && now - cache.ts < TTL_MS) return cache.data;
  if (cache.building) return cache.building;
  cache.building = (async () => {
    try {
      const rows = await batchParallel(SYMBOLS, (symbol) => fetchOne(symbol).catch((e) => {
        console.error(`[美股暗盘] ${symbol} 拉取失败:`, e.message);
        return { symbol, name: symbol, indexPrice: null, nightPrice: null, todayClose: null, prevClose: null, perpPct: null, nightPct: null, prevPct: null };
      }), 8);
      const data = { success: true, updatedAt: new Date().toISOString(), rows };
      cache = { ts: Date.now(), data, building: null };
      return data;
    } finally {
      if (cache.building) cache.building = null;
    }
  })();
  return cache.building;
};

module.exports = { getUsPerpDarkSnapshot, SYMBOLS };
