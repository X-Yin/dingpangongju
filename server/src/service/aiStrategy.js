// AI 战略（战略进攻 / 战略相持 / 战略防御）数据聚合与状态持久化
// 数据来源全部复用项目既有文件与 service，不新增外部抓取逻辑：
//   1. 最近 10 天研报：researchReport.getRecentFoldersReports(10)（标题 + 正文摘要）
//   2. 科技板块情绪最近 60 天：data/tech_index.json
//   3. 重点板块当日分时：data/block_data_change_time.json（只保留 key_blocks）
//   4. 重点板块历史 5 日涨幅：data/block_data_day_history.json
//   5. 三大指数 50 天 K 线 + 20260924~20261030 K 线：emotion.getAllIndexKlineData()
//   6. 三大指数当日分时：stock.getSingleStockTlineData / getSingleStockTlineDataByDate
//   7. 大盘资金/成交量最近 5 天 + 防御案例区间：data/amount_day_history.json
//   8. 进攻经典案例 20261104 / 20261127：tline_day_cache/{date}.json
//      （指数直接取缓存；重点板块按 block_data.json 成分股分时等权平均还原，5 分钟采样）
const fs = require('fs');
const path = require('path');
const dayjs = require('dayjs');
const { getRecentFoldersReports } = require('./researchReport');
const { getAllIndexKlineData } = require('./emotion');
const { getSingleStockTlineData, getSingleStockTlineDataByDate } = require('./stock');

const DATA_DIR = path.resolve(__dirname, '../data');
const TLINE_DAY_DIR = path.join(DATA_DIR, 'tline_day_cache');
const STATE_FILE = path.join(DATA_DIR, 'ai_strategy_state.json');

const INDEX_META = [
  { label: '上证指数', code: 'sh000001', klineKey: 'shangzhengData' },
  { label: '创业板指', code: 'sz399006', klineKey: 'chuangyebanData' },
  { label: '科创50', code: 'sh000688', klineKey: 'kechuangbanData' },
];

const ATTACK_CASE_DATES = ['20261104', '20261127'];
const DEFENSE_RANGE = { start: 20260924, end: 20261030 };

const readJson = (fileName, fallback) => {
  try {
    const raw = fs.readFileSync(path.join(DATA_DIR, fileName), 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
};

const round2 = (v) => Math.round(Number(v) * 100) / 100;

const getKeyBlocks = () => {
  const data = readJson('key_blocks.json', []);
  if (!Array.isArray(data)) return [];
  return data.map((item) => (typeof item === 'string' ? item : item?.name)).filter(Boolean);
};

const collapseText = (text, maxLen = 180) => {
  const s = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`_~\-]{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…`;
};

const getResearchReports10 = () => {
  try {
    const folders = getRecentFoldersReports(10);
    const result = folders.map((folder) => ({
      date: folder.folderName,
      reports: (folder.reports || []).map((r) => ({
        title: r.name,
        snippet: collapseText(r.content, 180),
      })),
    }));
    const totalReports = result.reduce((sum, f) => sum + f.reports.length, 0);
    return { folders: result, totalReports };
  } catch (e) {
    console.error('AI战略获取研报失败:', e.message);
    return { folders: [], totalReports: 0 };
  }
};

const getTechEmotion60 = () => {
  const list = readJson('tech_index.json', []);
  const sorted = (Array.isArray(list) ? list : [])
    .filter((item) => item && item.date != null && Number.isFinite(Number(item.changeSumResult)))
    .sort((a, b) => Number(a.date) - Number(b.date));
  return sorted.slice(-60).map((item) => ({
    date: Number(item.date),
    emotion: round2(item.changeSumResult),
    avgChange: item.avgChange != null ? round2(item.avgChange) : null,
    hasIce: !!item.hasIce,
  }));
};

const getBlocksIntradayToday = (keyBlocks) => {
  const frames = readJson('block_data_change_time.json', []);
  const series = {};
  keyBlocks.forEach((name) => { series[name] = []; });
  const keySet = new Set(keyBlocks);
  for (const frame of Array.isArray(frames) ? frames : []) {
    if (!frame || !Array.isArray(frame.blockData)) continue;
    for (const row of frame.blockData) {
      if (!row || !keySet.has(row.blockName)) continue;
      const val = Number(row.avgChange);
      if (!Number.isFinite(val)) continue;
      series[row.blockName].push({ t: frame.time, v: round2(val) });
    }
  }
  return series;
};

const getBlocksHistory5 = (keyBlocks) => {
  const dayHistory = readJson('block_data_day_history.json', []);
  const list = Array.isArray(dayHistory) ? dayHistory : [];
  const sortedDesc = [...list]
    .filter((d) => d && d.date)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const last5 = sortedDesc.slice(0, 5);
  const result = {};
  keyBlocks.forEach((name) => {
    result[name] = last5.map((day) => {
      const row = day.blocks?.[name];
      const val = row?.avgChange != null ? Number(row.avgChange) : NaN;
      return {
        date: String(day.date),
        avgChange: Number.isFinite(val) ? round2(val) : null,
      };
    });
  });
  return { dates: last5.map((d) => String(d.date)), series: result };
};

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

const getIndexKlineData = async () => {
  const raw = await getAllIndexKlineData();
  const indexKline50 = {};
  const defenseIndexKline = {};
  for (const meta of INDEX_META) {
    const arr = (raw?.[meta.klineKey] || [])
      .filter((row) => row && row.trade_date != null)
      .slice()
      .sort((a, b) => Number(a.trade_date) - Number(b.trade_date));
    indexKline50[meta.label] = arr.slice(-50).map(mapKlineRow);
    defenseIndexKline[meta.label] = arr
      .filter((row) => Number(row.trade_date) >= DEFENSE_RANGE.start && Number(row.trade_date) <= DEFENSE_RANGE.end)
      .map(mapKlineRow);
  }
  return { indexKline50, defenseIndexKline };
};

const getLatestTlineDayDate = () => {
  try {
    const files = fs.readdirSync(TLINE_DAY_DIR)
      .filter((f) => /^\d{8}\.json$/.test(f))
      .sort();
    return files.length ? files[files.length - 1].replace('.json', '') : null;
  } catch (e) {
    return null;
  }
};

const formatTlineSeries = (tline, sampleEvery = 1) => {
  const line = Array.isArray(tline?.line) ? tline.line : [];
  const out = [];
  for (const p of line) {
    if (!p || p.minute == null) continue;
    const minute = Number(p.minute);
    if (!Number.isFinite(minute)) continue;
    if (sampleEvery > 1 && minute % sampleEvery !== 0) continue;
    const change = Number(p.change);
    if (!Number.isFinite(change)) continue;
    out.push({ t: minute, v: round2(change) });
  }
  return out;
};

const getIndexTlineToday = async () => {
  const result = {};
  const latestDay = getLatestTlineDayDate();
  await Promise.all(INDEX_META.map(async (meta) => {
    let tline = null;
    try {
      tline = await getSingleStockTlineData(meta.code);
    } catch (e) {
      tline = null;
    }
    if ((!tline || !Array.isArray(tline.line) || tline.line.length === 0) && latestDay) {
      try {
        tline = await getSingleStockTlineDataByDate(meta.code, Number(latestDay));
      } catch (e) {
        tline = null;
      }
    }
    result[meta.label] = {
      code: meta.code,
      date: tline?.date ?? (latestDay ? Number(latestDay) : null),
      series: formatTlineSeries(tline, 1),
    };
  }));
  return result;
};

const getMarketFundHistory = () => {
  const list = readJson('amount_day_history.json', []);
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && item.date)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
};

const mapFundRow = (item) => ({
  date: String(item.date),
  mainMoney: item.mainMoney != null ? round2(item.mainMoney) : null,
  amountChangeDiff: item.amountChangeDiff != null ? round2(item.amountChangeDiff) : null,
  totalAmount: item.totalAmount != null ? round2(item.totalAmount) : null,
});

const reconstructBlockTline = (dayData, blockData, blockName, sampleEvery = 5) => {
  const constituents = Array.isArray(blockData?.[blockName]) ? blockData[blockName] : [];
  const minuteMap = new Map();
  for (const stock of constituents) {
    const pureCode = String(stock?.code || '').replace(/^[a-zA-Z]+/, '');
    const entry = dayData?.[stock?.name] || dayData?.[stock?.code] || dayData?.[pureCode];
    const line = entry?.line;
    if (!Array.isArray(line) || line.length === 0) continue;
    for (const p of line) {
      if (!p || p.minute == null) continue;
      const minute = Number(p.minute);
      const change = Number(p.change);
      if (!Number.isFinite(minute) || !Number.isFinite(change)) continue;
      let bucket = minuteMap.get(minute);
      if (!bucket) {
        bucket = { sum: 0, count: 0 };
        minuteMap.set(minute, bucket);
      }
      bucket.sum += change;
      bucket.count += 1;
    }
  }
  return [...minuteMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([minute]) => sampleEvery <= 1 || minute % sampleEvery === 0)
    .map(([minute, bucket]) => ({ t: minute, v: round2(bucket.sum / bucket.count) }));
};

const getAttackCases = (keyBlocks) => {
  const blockData = readJson('block_data.json', {});
  const cases = {};
  for (const date of ATTACK_CASE_DATES) {
    let dayData = null;
    try {
      dayData = JSON.parse(fs.readFileSync(path.join(TLINE_DAY_DIR, `${date}.json`), 'utf8'));
    } catch (e) {
      dayData = null;
    }
    if (!dayData) {
      cases[date] = { date, available: false, indices: {}, blocks: {} };
      continue;
    }
    const indices = {};
    for (const meta of INDEX_META) {
      const entry = dayData[meta.code];
      indices[meta.label] = formatTlineSeries(entry, 1);
    }
    const blocks = {};
    for (const name of keyBlocks) {
      blocks[name] = reconstructBlockTline(dayData, blockData, name, 5);
    }
    cases[date] = { date, available: true, indices, blocks };
  }
  return cases;
};

const buildOverview = ({ keyBlocks, techEmotion60, blocksIntradayToday, blocksHistory5, indexKline50, marketFundAll, research }) => {
  const latestTech = techEmotion60[techEmotion60.length - 1] || null;
  const latestFund = marketFundAll[0] || null;
  const indexOverview = INDEX_META.map((meta) => {
    const arr = indexKline50[meta.label] || [];
    const last = arr[arr.length - 1] || null;
    return {
      label: meta.label,
      date: last?.date ?? null,
      close: last?.close ?? null,
      change: last?.change ?? null,
      ma5: last?.ma5 ?? null,
      ma10: last?.ma10 ?? null,
      ma20: last?.ma20 ?? null,
    };
  });
  const blockOverview = keyBlocks.map((name) => {
    const todaySeries = blocksIntradayToday[name] || [];
    const todayLast = todaySeries.length ? todaySeries[todaySeries.length - 1].v : null;
    const hist = blocksHistory5.series[name] || [];
    const prev = hist.length > 1 ? hist[1].avgChange : null;
    return {
      name,
      todayAvgChange: todayLast,
      lastDayAvgChange: hist[0]?.avgChange ?? null,
      prevDayAvgChange: prev,
    };
  }).filter((b) => b.todayAvgChange != null || b.lastDayAvgChange != null)
    .sort((a, b) => (b.todayAvgChange ?? b.lastDayAvgChange ?? -999) - (a.todayAvgChange ?? a.lastDayAvgChange ?? -999));

  return {
    latestTech,
    latestFund: latestFund ? mapFundRow(latestFund) : null,
    indices: indexOverview,
    blocks: blockOverview,
    researchFolderCount: research.folders.length,
    researchReportCount: research.totalReports,
  };
};

const getAiStrategyContext = async () => {
  const keyBlocks = getKeyBlocks();
  const research = getResearchReports10();
  const techEmotion60 = getTechEmotion60();
  const blocksIntradayToday = getBlocksIntradayToday(keyBlocks);
  const blocksHistory5 = getBlocksHistory5(keyBlocks);
  const { indexKline50, defenseIndexKline } = await getIndexKlineData();
  const indexTlineToday = await getIndexTlineToday();
  const marketFundAll = getMarketFundHistory();
  const marketFund5 = marketFundAll.slice(0, 5).map(mapFundRow);
  const defenseFund = marketFundAll
    .filter((item) => {
      const d = Number(item.date);
      return d >= DEFENSE_RANGE.start && d <= DEFENSE_RANGE.end;
    })
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map(mapFundRow);
  const attackCases = getAttackCases(keyBlocks);

  const blockIntradayDate = blocksHistory5.dates[0] || dayjs().format('YYYYMMDD');

  return {
    generatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
    date: dayjs().format('YYYYMMDD'),
    keyBlocks,
    research,
    techEmotion60,
    blocksIntradayToday: {
      date: blockIntradayDate,
      series: blocksIntradayToday,
    },
    blocksHistory5,
    indexKline50,
    indexTlineToday,
    marketFund5,
    cases: {
      attack: {
        dates: ATTACK_CASE_DATES,
        data: attackCases,
      },
      defense: {
        range: DEFENSE_RANGE,
        indexKline: defenseIndexKline,
        fundHistory: defenseFund,
      },
    },
    overview: buildOverview({
      keyBlocks,
      techEmotion60,
      blocksIntradayToday,
      blocksHistory5,
      indexKline50,
      marketFundAll,
      research,
    }),
  };
};

const readState = () => {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return { result: parsed?.result || null };
  } catch (e) {
    return { result: null };
  }
};

const saveState = ({ result }) => {
  const current = readState();
  const next = {
    result: result !== undefined ? result : current.result,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 2), 'utf8');
  return { result: next.result };
};

module.exports = {
  getAiStrategyContext,
  getAiStrategyState: readState,
  saveAiStrategyState: saveState,
};
