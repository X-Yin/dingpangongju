// ============================================================
// 赚钱效应（科技情绪 tab 折线图）
// 口径（20261225 修订）：每一天 D 的数值 = 上一交易日 D-1 在重点板块（data/key_blocks.json，排除银行）中
//   「当日板块涨幅（avgChange）前三」且「成分股数量 >= 5」的板块的判定结果：
//   - 若 D-1 前三板块涨幅未全部为正（任一 <= 0）→ D 日数值直接记 0%；
//   - 否则 D 日数值 = D-1 前三板块全部成分股在 D 日涨幅为正的占比（%）。
// 数据来源：
//   - 板块每日 avgChange：data/block_data_day_history.json（每日收盘后由 block.js 落盘）
//   - 板块成分股名单：data/block_data.json（当前成员；个股增减只影响增量计算的天，存量天数已落盘不再重算）
//   - 个股日涨幅：日K收盘价环比（keyBlockData.stockDailyChange，data/kline_cache 每日自动重拉）
//   - 交易日历：tech_index.json 日期序列
// 落盘策略：以「锚点日（板块日）」为 key 写入 data/money_effect.json，记录含 displayDate（展示日=锚点日次一交易日）。
//           已存在的锚点日永不重算，每次调用只补齐缺失锚点日（增量追加）。
// ============================================================
const fs = require('fs');
const path = require('path');
const { getAllTechIndexData } = require('./emotion');
const { ensureBarsForCodes, stockDailyChange } = require('./keyBlockData');
const { batchParallel } = require('../utils');

const DATA_FILE = path.resolve(__dirname, '../data/money_effect.json');
const KEY_BLOCKS_FILE = path.resolve(__dirname, '../data/key_blocks.json');
const DAY_HISTORY_FILE = path.resolve(__dirname, '../data/block_data_day_history.json');
const BLOCK_DATA_FILE = path.resolve(__dirname, '../data/block_data.json');

const MIN_BLOCK_STOCK_COUNT = 5;              // 板块成分股数量门槛
const TOP_N = 3;                              // 取当日涨幅前三的板块
const EXCLUDED_BLOCKS = new Set(['银行']);     // 不参与口径的板块（20261225 用户要求排除银行）

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) ?? fallback;
  } catch (e) {
    return fallback;
  }
};

// 落盘结果：{ [date]: { date, nextDate, pct, upCount, validCount, topBlocks, computedAt } }
const readStore = () => readJson(DATA_FILE, {});

const writeStore = (store) => {
  fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
};

// 读取落盘结果并按「展示日」升序返回数组（供前端折线图使用）
// 展示日 = 锚点日（板块日）的下一交易日：pct 为 null 的展示日由前端跳过
const getMoneyEffectData = () => {
  const store = readStore();
  return Object.keys(store)
    .map(anchorDate => {
      const r = store[anchorDate];
      return {
        date: r.displayDate || r.nextDate,  // 展示日（数值归属的交易日）
        blockDate: r.date,                  // 锚点日（前三板块所属交易日）
        pct: r.pct,
        upCount: r.upCount,
        validCount: r.validCount,
        topBlocks: r.topBlocks,
        reason: r.reason,
      };
    })
    .filter(Boolean)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
};

const isTradingDayNum = (calendarSet, d) => calendarSet.has(Number(d));

// 单日计算（以板块日 dateStr 为锚点）：返回记录或 null（null = 数据未就绪，跳过等待下次补算）
// 折线图展示日为 nextDateStr（锚点日的次日）：数值 = 锚点日前三板块在展示日的个股上涨占比；
// 若锚点日前三板块涨幅未全部为正，展示日数值直接记 0%（无需个股数据）
const computeDay = async (dateStr, nextDateStr, dayBlocks, membership, calendarSet) => {
  // 候选板块：重点板块 + 当日有 avgChange + 成分股数量达标
  const eligible = [];
  for (const blockName of Object.keys(membership)) {
    const stat = dayBlocks[blockName];
    const stocks = membership[blockName];
    if (!stat || stat.avgChange == null || !Number.isFinite(Number(stat.avgChange))) continue;
    if (!Array.isArray(stocks) || stocks.length < MIN_BLOCK_STOCK_COUNT) continue;
    eligible.push({
      blockName,
      avgChange: Number(stat.avgChange),
      stockCount: stocks.length,
    });
  }
  eligible.sort((a, b) => b.avgChange - a.avgChange);
  if (eligible.length === 0) {
    // 当日无任何达标板块：落盘空记录（展示日 pct=null 由前端跳过），避免每次请求反复重算（存量冻结原则）
    return {
      date: dateStr,
      displayDate: nextDateStr,
      pct: null,
      upCount: 0,
      validCount: 0,
      topBlocks: [],
      reason: 'no_eligible_blocks',
      computedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };
  }
  const topBlocks = eligible.slice(0, TOP_N);

  // 20261225 用户口径：前三板块涨幅必须全部为正，否则展示日直接记 0%
  const allPositive = topBlocks.every(b => b.avgChange > 0);
  if (!allPositive) {
    return {
      date: dateStr,
      displayDate: nextDateStr,
      pct: 0,
      upCount: 0,
      validCount: 0,
      topBlocks,
      reason: 'top_blocks_not_all_positive',
      computedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };
  }

  // 前三板块涨幅全为正：统计其全部成分股（按 code 去重）在展示日的上涨占比
  const codeSet = new Set();
  for (const b of topBlocks) {
    for (const s of membership[b.blockName]) {
      if (s && s.code) codeSet.add(s.code);
    }
  }

  await ensureBarsForCodes(codeSet);

  // 展示日涨幅为正的占比：仅统计展示日有有效日K的个股
  let upCount = 0;
  let validCount = 0;
  const nextDateNum = Number(nextDateStr);
  const codes = Array.from(codeSet);
  for (const code of codes) {
    const chg = stockDailyChange(code, nextDateNum);
    if (chg == null || !Number.isFinite(chg)) continue;
    validCount++;
    if (chg > 0) upCount++;
  }
  if (validCount === 0) return null; // 展示日收盘数据未就绪（如当日为盘中/未落K线），不落盘等待补算

  return {
    date: dateStr,
    displayDate: nextDateStr,
    pct: parseFloat(((upCount / validCount) * 100).toFixed(2)),
    upCount,
    validCount,
    topBlocks,
    computedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
  };
};

// 增量补算：只计算落盘文件中缺失的日期；已存在日期永不重算（存量冻结）
// 返回 { added, computedDates, pendingDates }（pendingDates = 数据未就绪等待下次补算的日期）
const refreshMoneyEffect = async () => {
  const store = readStore();
  const dayHistory = readJson(DAY_HISTORY_FILE, []);
  const blockData = readJson(BLOCK_DATA_FILE, {});
  const keyBlocks = readJson(KEY_BLOCKS_FILE, []);

  if (!Array.isArray(dayHistory) || dayHistory.length === 0) {
    return { added: 0, computedDates: [], pendingDates: [] };
  }

  // 重点板块成员表：仅保留 key_blocks.json 中在 block_data.json 有成员的板块（剔除排除名单）
  const membership = {};
  for (const kb of keyBlocks) {
    if (EXCLUDED_BLOCKS.has(kb)) continue;
    if (blockData[kb] && Array.isArray(blockData[kb])) membership[kb] = blockData[kb];
  }
  if (Object.keys(membership).length === 0) {
    return { added: 0, computedDates: [], pendingDates: [] };
  }

  // 交易日历（tech_index.json 日期升序去重）
  const techIndex = await getAllTechIndexData();
  const calendar = Array.from(new Set((techIndex || []).map(item => Number(item.date)).filter(Number.isFinite))).sort((a, b) => a - b);
  const calendarSet = new Set(calendar);
  const nextTradingDay = (d) => {
    const dn = Number(d);
    for (const t of calendar) {
      if (t > dn) return String(t);
    }
    return null;
  };

  // 按日期升序逐日补算（dayHistory 顺序不定，统一排序）
  const days = dayHistory
    .filter(d => d && d.date != null)
    .sort((a, b) => Number(a.date) - Number(b.date));

  const addedDates = [];
  const pendingDates = [];
  for (const day of days) {
    const dateStr = String(day.date);
    if (store[dateStr]) continue; // 存量冻结：已落盘日期永不重算
    if (!isTradingDayNum(calendarSet, dateStr)) continue; // 非交易日记录跳过

    const nextDateStr = nextTradingDay(dateStr);
    if (!nextDateStr) continue; // 最新一天：次日未到，等下次补算

    if (!isTradingDayNum(calendarSet, nextDateStr)) continue; // 日历缺失次日，跳过

    const record = await computeDay(dateStr, nextDateStr, day.blocks || {}, membership, calendarSet);
    if (!record) {
      pendingDates.push(dateStr);
      continue;
    }
    store[dateStr] = record;
    addedDates.push(dateStr);
  }

  if (addedDates.length > 0) {
    writeStore(store);
  }
  return { added: addedDates.length, computedDates: addedDates, pendingDates };
};

module.exports = {
  getMoneyEffectData,
  refreshMoneyEffect,
};
