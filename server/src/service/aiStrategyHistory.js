// AI 战略 - 历史探查数据聚合与状态持久化
// 数据来源：
//   1. 三大指数过去 100 天 K 线：emotion.getAllIndexKlineData()
//   2. 三大指数过去 100 天分时：data/tline_day_cache/{date}.json 中提取指数部分（本地紧凑缓存）
//   3. 科技情绪指数全部历史：data/tech_index.json
//   4. 大盘成交量 / 主力资金净流入流出全部历史：data/amount_day_history.json
//   5. 今日三大指数实时分时：stock.getSingleStockTlineData / getSingleStockTlineDataByDate
const fs = require('fs');
const path = require('path');
const dayjs = require('dayjs');
const { getAllIndexKlineData } = require('./emotion');
const { getSingleStockTlineData, getSingleStockTlineDataByDate } = require('./stock');

const DATA_DIR = path.resolve(__dirname, '../data');
const TLINE_DAY_DIR = path.join(DATA_DIR, 'tline_day_cache');
const TLINE_INDEX_CACHE_FILE = path.join(DATA_DIR, 'ai_strategy_history_tline_index.json');
const HISTORY_STATE_FILE = path.join(DATA_DIR, 'ai_strategy_history_state.json');

const HISTORY_DAYS = 100;

const INDEX_META = [
  { label: '上证指数', code: 'sh000001', klineKey: 'shangzhengData' },
  { label: '创业板指', code: 'sz399006', klineKey: 'chuangyebanData' },
  { label: '科创50', code: 'sh000688', klineKey: 'kechuangbanData' },
];

const readJson = (filePath, fallback) => {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
};

const round2 = (v) => Math.round(Number(v) * 100) / 100;

const mapKlineRow = (row) => ({
  date: Number(row.trade_date),
  open: round2(row.open_px),
  high: round2(row.high_px),
  low: round2(row.low_px),
  close: round2(row.close_px),
  change: row.change != null ? round2(row.change) : null,
  amount: row.business_balance ?? row.business_amount ?? null,
  ma5: row.ma5_px != null ? round2(row.ma5_px) : null,
  ma10: row.ma10_px != null ? round2(row.ma10_px) : null,
  ma20: row.ma20_px != null ? round2(row.ma20_px) : null,
});

const getIndexKline100 = async () => {
  const raw = await getAllIndexKlineData();
  const result = {};
  for (const meta of INDEX_META) {
    const arr = (raw?.[meta.klineKey] || [])
      .filter((row) => row && row.trade_date != null)
      .slice()
      .sort((a, b) => Number(a.trade_date) - Number(b.trade_date));
    result[meta.label] = arr.slice(-HISTORY_DAYS).map(mapKlineRow);
  }
  return result;
};

const getTechEmotionAll = () => {
  const list = readJson(path.join(DATA_DIR, 'tech_index.json'), []);
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && item.date != null && Number.isFinite(Number(item.changeSumResult)))
    .slice()
    .sort((a, b) => Number(a.date) - Number(b.date))
    .map((item) => ({
      date: Number(item.date),
      emotion: round2(item.changeSumResult),
      avgChange: item.avgChange != null ? round2(item.avgChange) : null,
      hasIce: !!item.hasIce,
    }));
};

const getMarketFundAll = () => {
  const list = readJson(path.join(DATA_DIR, 'amount_day_history.json'), []);
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && item.date)
    .slice()
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map((item) => ({
      date: String(item.date),
      mainMoney: item.mainMoney != null ? round2(item.mainMoney) : null,
      amountChangeDiff: item.amountChangeDiff != null ? round2(item.amountChangeDiff) : null,
      totalAmount: item.totalAmount != null ? round2(item.totalAmount) : null,
    }));
};

// 从大型分时缓存 JSON 文本中只截取指定顶层 key 的对象，避免解析整个 10~20MB 文件
const extractTopLevelObject = (raw, key) => {
  const needle = `"${key}":`;
  const keyIndex = raw.indexOf(needle);
  if (keyIndex < 0) return null;
  const start = raw.indexOf('{', keyIndex + needle.length);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return raw.slice(start, i + 1);
    }
  }
  return null;
};

const listTlineDates = () => {
  try {
    return fs.readdirSync(TLINE_DAY_DIR)
      .filter((f) => /^\d{8}\.json$/.test(f))
      .map((f) => f.replace('.json', ''))
      .sort();
  } catch (e) {
    return [];
  }
};

const compactIndexEntry = (obj) => {
  const line = (Array.isArray(obj?.line) ? obj.line : [])
    .filter((p) => p && Number.isFinite(Number(p.minute)) && Number.isFinite(Number(p.change)))
    .map((p) => [
      Number(p.minute),
      round2(p.change),
      p.last_px != null && Number.isFinite(Number(p.last_px)) ? Number(p.last_px) : null,
    ]);
  return {
    preclose: obj?.preclose_px != null && Number.isFinite(Number(obj.preclose_px)) ? Number(obj.preclose_px) : null,
    line,
  };
};

const extractDayIndices = (raw) => {
  const day = {};
  let hasAny = false;
  for (const meta of INDEX_META) {
    const objStr = extractTopLevelObject(raw, meta.code);
    if (!objStr) continue;
    try {
      const obj = JSON.parse(objStr);
      const compact = compactIndexEntry(obj);
      if (compact.line.length > 0) {
        day[meta.code] = compact;
        hasAny = true;
      }
    } catch (e) { /* 单只指数解析失败忽略 */ }
  }
  return hasAny ? day : null;
};

let tlineCacheMem = null;
let tlineCacheSignature = '';

const loadIndexTlineCache = async () => {
  const allDates = listTlineDates();
  const targetDates = allDates.slice(-HISTORY_DAYS);
  const signature = targetDates.length
    ? `${targetDates[0]}_${targetDates[targetDates.length - 1]}_${targetDates.length}`
    : 'empty';

  if (tlineCacheMem && tlineCacheSignature === signature) return tlineCacheMem;

  const diskCache = readJson(TLINE_INDEX_CACHE_FILE, null);
  if (diskCache && diskCache.signature === signature && diskCache.days) {
    tlineCacheMem = diskCache;
    tlineCacheSignature = signature;
    return diskCache;
  }

  const days = {};
  const includedDates = [];
  for (const date of targetDates) {
    try {
      const raw = await fs.promises.readFile(path.join(TLINE_DAY_DIR, `${date}.json`), 'utf8');
      const day = extractDayIndices(raw);
      if (day) {
        days[date] = day;
        includedDates.push(date);
      }
    } catch (e) { /* 缺失日期跳过 */ }
  }

  const cache = { version: 1, signature, dates: includedDates, days };
  try {
    await fs.promises.writeFile(TLINE_INDEX_CACHE_FILE, JSON.stringify(cache));
  } catch (e) { /* 落盘失败不影响返回 */ }
  tlineCacheMem = cache;
  tlineCacheSignature = signature;
  return cache;
};

const getIndexTlineHistory5m = (cache) => {
  const data = {};
  for (const date of cache.dates) {
    const day = cache.days[date] || {};
    const entry = {};
    for (const meta of INDEX_META) {
      const idx = day[meta.code];
      if (!idx) continue;
      entry[meta.label] = idx.line
        .filter(([minute]) => minute % 5 === 0)
        .map(([minute, change]) => ({ t: minute, v: change }));
    }
    data[date] = entry;
  }
  return { dates: cache.dates, data };
};

const formatTlineSeries = (tline) => {
  const line = Array.isArray(tline?.line) ? tline.line : [];
  const out = [];
  for (const p of line) {
    if (!p || p.minute == null) continue;
    const minute = Number(p.minute);
    const change = Number(p.change);
    if (!Number.isFinite(minute) || !Number.isFinite(change)) continue;
    out.push({ t: minute, v: round2(change) });
  }
  return out;
};

const getIndexTlineToday = async (fallbackDate) => {
  const result = {};
  await Promise.all(INDEX_META.map(async (meta) => {
    let tline = null;
    try {
      tline = await getSingleStockTlineData(meta.code);
    } catch (e) {
      tline = null;
    }
    if ((!tline || !Array.isArray(tline.line) || tline.line.length === 0) && fallbackDate) {
      try {
        tline = await getSingleStockTlineDataByDate(meta.code, Number(fallbackDate));
      } catch (e) {
        tline = null;
      }
    }
    result[meta.label] = {
      code: meta.code,
      date: tline?.date ?? (fallbackDate ? Number(fallbackDate) : null),
      series: formatTlineSeries(tline),
    };
  }));
  return result;
};

const getHistoryDayTline = async (dateInput) => {
  const date = String(dateInput || '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(date)) {
    throw new Error('日期格式应为 YYYYMMDD');
  }
  const cache = await loadIndexTlineCache();
  let day = cache.days?.[date] || null;
  if (!day) {
    try {
      const raw = await fs.promises.readFile(path.join(TLINE_DAY_DIR, `${date}.json`), 'utf8');
      day = extractDayIndices(raw);
    } catch (e) {
      day = null;
    }
  }
  const indices = {};
  if (day) {
    for (const meta of INDEX_META) {
      const idx = day[meta.code];
      if (!idx) continue;
      indices[meta.label] = {
        preclose: idx.preclose,
        series: idx.line.map(([t, v, p]) => ({ t, v, p })),
      };
    }
  }
  return { date, indices };
};

const getAiStrategyHistoryContext = async () => {
  const cache = await loadIndexTlineCache();
  const latestTlineDate = cache.dates[cache.dates.length - 1] || null;
  const [indexKline100, indexTlineToday] = await Promise.all([
    getIndexKline100(),
    getIndexTlineToday(latestTlineDate),
  ]);
  const techEmotionAll = getTechEmotionAll();
  const marketFundAll = getMarketFundAll();
  const indexTlineHistory5m = getIndexTlineHistory5m(cache);

  const latestTech = techEmotionAll[techEmotionAll.length - 1] || null;
  const latestFund = marketFundAll[marketFundAll.length - 1] || null;
  const todayDate = latestFund?.date || latestTlineDate || dayjs().format('YYYYMMDD');

  const indices = INDEX_META.map((meta) => {
    const arr = indexKline100[meta.label] || [];
    const last = arr[arr.length - 1] || null;
    const tline = indexTlineToday[meta.label];
    const tlineSeries = tline?.series || [];
    const lastPoint = tlineSeries.length ? tlineSeries[tlineSeries.length - 1] : null;
    return {
      label: meta.label,
      code: meta.code,
      date: last?.date ?? null,
      close: last?.close ?? null,
      change: lastPoint?.v ?? last?.change ?? null,
      ma5: last?.ma5 ?? null,
      ma10: last?.ma10 ?? null,
      ma20: last?.ma20 ?? null,
    };
  });

  return {
    generatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
    date: todayDate,
    indexKline100,
    indexTlineToday,
    indexTlineHistory5m,
    techEmotionAll,
    marketFundAll,
    today: {
      date: todayDate,
      techEmotion: latestTech,
      fund: latestFund,
      indices,
    },
    overview: {
      latestTech,
      latestFund,
      indices,
      klineStartDate: (indexKline100['创业板指'] || [])[0]?.date ?? null,
      klineEndDate: (indexKline100['创业板指'] || []).slice(-1)[0]?.date ?? null,
    },
  };
};

const readHistoryState = () => {
  try {
    const raw = fs.readFileSync(HISTORY_STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return { result: parsed?.result || null };
  } catch (e) {
    return { result: null };
  }
};

const saveHistoryState = ({ result }) => {
  const current = readHistoryState();
  const next = {
    result: result !== undefined ? result : current.result,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(HISTORY_STATE_FILE, JSON.stringify(next, null, 2), 'utf8');
  return { result: next.result };
};

module.exports = {
  getAiStrategyHistoryContext,
  getHistoryDayTline,
  getAiStrategyHistoryState: readHistoryState,
  saveAiStrategyHistoryState: saveHistoryState,
};
