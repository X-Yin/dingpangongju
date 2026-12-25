// 板块高潮监测（后端开盘 9:30-9:50 每分钟判定一次，9:50 之后每 5 分钟判定一次）
// 规则见 block.js 的 evaluateBlockClimax：
//   板块内有效个股 >= 5、涨幅 > 8% 的个股 >= 2、涨幅 > 5% 的个股 >= 4、
//   涨幅 > 11% 的个股 >= 1、板块平均涨幅 >= 3%
// 预高潮规则见 block.js 的 evaluateBlockPreClimax（全面高潮未命中时才算预高潮）：
//   板块内有效个股 >= 5、涨幅 > 5% 的个股 >= 3、板块平均涨幅 >= 3%
// 只在「上一轮未命中 → 本轮命中」的边沿时刻经 WS 推送前端弹窗；
// 上一轮已命中则不再重复推送。状态按交易日持久化到 data/block_climax_state.json。
const fs = require('fs');
const path = require('path');
const dayjs = require('dayjs');
const wsServer = require('../wsServer');
const { getBlockData, evaluateBlockClimax, evaluateBlockPreClimax } = require('./block');
const { isTradingHours } = require('../utils');

const CHECK_INTERVAL = 5 * 60 * 1000;
const STATE_PATH = path.resolve(__dirname, '../data/block_climax_state.json');

let timer = null;
let running = false;
let checking = false;

const readState = () => {
  try {
    const raw = fs.readFileSync(STATE_PATH, 'utf-8');
    const data = JSON.parse(raw || '{}');
    return data && typeof data === 'object' ? data : {};
  } catch (e) {
    return {};
  }
};

const writeState = (state) => {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  } catch (e) {
    console.error('[blockClimax] 写入状态失败:', e.message);
  }
};

// 组装推送用的板块数据：成分股按涨幅从高到低
const buildPayloadBlock = (block, stats) => {
  const stocks = (Array.isArray(block.data) ? block.data : [])
    .filter((s) => s && s.code !== '__block_placeholder__' && !s.noMarketData && Number.isFinite(Number(s.change)))
    .slice()
    .sort((a, b) => Number(b.change) - Number(a.change))
    .map((s) => ({ code: s.code, name: s.name, change: Number(s.change) }));
  return {
    blockName: block.blockName,
    avgChange: block.avgChange,
    stockCount: stocks.length,
    over8Count: stats?.over8Count ?? stocks.filter((s) => s.change > 8).length,
    over5Count: stats?.over5Count ?? stocks.filter((s) => s.change > 5).length,
    over11Count: stats?.over11Count ?? stocks.filter((s) => s.change > 11).length,
    stocks,
  };
};

// 执行一次判定：返回本次新达到高潮的板块列表（同时完成 WS 推送与状态落盘）
const checkBlockClimax = () => {
  if (checking) return { success: false, skipped: true, message: '上一次判定尚未结束', blocks: [] };
  checking = true;
  try {
    const now = dayjs();
    const date = now.format('YYYYMMDD');
    const time = now.format('HH:mm');
    const blocks = getBlockData();
    if (!blocks.length) return { success: true, date, time, blocks: [] };

    // 脏帧保护：大面积 avgChange 为 0 说明行情拉取失败，跳过本次判定且不改状态
    if (blocks.length >= 3) {
      const zeroCount = blocks.filter((b) => Number(b.avgChange) === 0).length;
      if (zeroCount / blocks.length >= 0.5) {
        console.warn(`[blockClimax] 跳过 ${time} 判定：${zeroCount}/${blocks.length} 个板块 avgChange 为 0，疑似行情拉取失败`);
        return { success: false, skipped: true, date, time, blocks: [] };
      }
    }

    const state = readState();
    const prev = state.date === date && state.prev && typeof state.prev === 'object' ? state.prev : {};
    const prevPre = state.date === date && state.prevPre && typeof state.prevPre === 'object' ? state.prevPre : {};
    const nextPrev = { ...prev };
    const nextPrevPre = { ...prevPre };
    const hitBlocks = [];
    const preHitBlocks = [];

    for (const block of blocks) {
      const stocks = Array.isArray(block.data) ? block.data : [];
      const validCount = stocks.filter((s) => (
        s && s.code !== '__block_placeholder__' && !s.noMarketData && Number.isFinite(Number(s.change))
      )).length;
      // 无行情数据的板块保持上一轮状态，避免接口失败导致状态被错误重置
      if (validCount === 0) continue;

      const stats = evaluateBlockClimax(stocks, block.avgChange);
      const wasClimax = prev[block.blockName] === true;
      nextPrev[block.blockName] = stats.hit;

      // 全面高潮优先：已高潮的板块不再判定预高潮
      const preStats = stats.hit ? null : evaluateBlockPreClimax(stocks, block.avgChange);
      const wasPre = prevPre[block.blockName] === true;
      nextPrevPre[block.blockName] = !!preStats?.hit;

      // 边沿触发：上一轮未高潮，本轮达到高潮
      if (stats.hit && !wasClimax) {
        hitBlocks.push(buildPayloadBlock(block, stats));
      }
      // 边沿触发：上一轮未预高潮，本轮达到预高潮（且未全面高潮）
      if (preStats?.hit && !wasPre) {
        preHitBlocks.push(buildPayloadBlock(block, preStats));
      }
    }

    writeState({ date, prev: nextPrev, prevPre: nextPrevPre, updatedAt: now.format('YYYY-MM-DD HH:mm:ss') });

    if (hitBlocks.length > 0) {
      wsServer.broadcast({
        type: 'block_climax',
        ts: Date.now(),
        open: true,
        data: { date, time, blocks: hitBlocks },
      });
      console.log(`[blockClimax] ${time} 板块高潮：${hitBlocks.map((b) => `${b.blockName}(${b.avgChange}% 共${b.stockCount}只)`).join('、')}`);
    }

    if (preHitBlocks.length > 0) {
      wsServer.broadcast({
        type: 'block_pre_climax',
        ts: Date.now(),
        open: true,
        data: { date, time, blocks: preHitBlocks },
      });
      console.log(`[blockClimax] ${time} 板块预高潮：${preHitBlocks.map((b) => `${b.blockName}(${b.avgChange}% 共${b.stockCount}只)`).join('、')}`);
    }

    return { success: true, date, time, blocks: hitBlocks, preBlocks: preHitBlocks };
  } catch (e) {
    console.error('[blockClimax] 判定/推送失败:', e.message);
    return { success: false, date: '', time: '', blocks: [], message: e.message };
  } finally {
    checking = false;
  }
};

const check = () => {
  if (!isTradingHours()) return;
  checkBlockClimax();
};

// 调试 MOCK：取一个真实板块（优先成分股 >= 5 的）构造高潮推送，不改动状态文件
const mockClimax = () => {
  const now = dayjs();
  const date = now.format('YYYYMMDD');
  const time = now.format('HH:mm');
  const blocks = getBlockData();
  const pick = blocks.find((b) => {
    const valid = (Array.isArray(b.data) ? b.data : []).filter((s) => (
      s && s.code !== '__block_placeholder__' && !s.noMarketData && Number.isFinite(Number(s.change))
    ));
    return valid.length >= 5;
  }) || blocks[0];

  let payloadBlocks;
  if (pick) {
    payloadBlocks = [buildPayloadBlock(pick, null)];
  } else {
    const mockStocks = [
      { code: 'sh688981', name: '中芯国际', change: 12.35 },
      { code: 'sh603986', name: '兆易创新', change: 10.02 },
      { code: 'sz002371', name: '北方华创', change: 8.86 },
      { code: 'sh600584', name: '长电科技', change: 6.54 },
      { code: 'sz300782', name: '卓胜微', change: 5.21 },
      { code: 'sh688012', name: '中微公司', change: 3.18 },
    ];
    const avgChange = Number((mockStocks.reduce((sum, s) => sum + s.change, 0) / mockStocks.length).toFixed(2));
    payloadBlocks = [{
      blockName: '半导体',
      avgChange,
      stockCount: mockStocks.length,
      over8Count: mockStocks.filter((s) => s.change > 8).length,
      over5Count: mockStocks.filter((s) => s.change > 5).length,
      over11Count: mockStocks.filter((s) => s.change > 11).length,
      stocks: mockStocks,
    }];
  }

  wsServer.broadcast({
    type: 'block_climax',
    ts: Date.now(),
    open: true,
    mock: true,
    data: { date, time, blocks: payloadBlocks },
  });
  return { success: true, date, time, blocks: payloadBlocks.map((b) => b.blockName) };
};

// 调试 MOCK：推送一条预高潮提示（type:'block_pre_climax'），不改动状态文件
const mockPreClimax = () => {
  const now = dayjs();
  const date = now.format('YYYYMMDD');
  const time = now.format('HH:mm');
  const blocks = getBlockData();
  const pick = blocks.find((b) => {
    const valid = (Array.isArray(b.data) ? b.data : []).filter((s) => (
      s && s.code !== '__block_placeholder__' && !s.noMarketData && Number.isFinite(Number(s.change))
    ));
    return valid.length >= 5;
  }) || blocks[0];

  let payloadBlocks;
  if (pick) {
    payloadBlocks = [buildPayloadBlock(pick, null)];
  } else {
    const mockStocks = [
      { code: 'sh688981', name: '中芯国际', change: 7.35 },
      { code: 'sh603986', name: '兆易创新', change: 6.42 },
      { code: 'sz002371', name: '北方华创', change: 5.86 },
      { code: 'sh600584', name: '长电科技', change: 4.54 },
      { code: 'sz300782', name: '卓胜微', change: 3.21 },
      { code: 'sh688012', name: '中微公司', change: 1.18 },
    ];
    const avgChange = Number((mockStocks.reduce((sum, s) => sum + s.change, 0) / mockStocks.length).toFixed(2));
    payloadBlocks = [{
      blockName: '半导体',
      avgChange,
      stockCount: mockStocks.length,
      over8Count: mockStocks.filter((s) => s.change > 8).length,
      over5Count: mockStocks.filter((s) => s.change > 5).length,
      stocks: mockStocks,
    }];
  }

  wsServer.broadcast({
    type: 'block_pre_climax',
    ts: Date.now(),
    open: true,
    mock: true,
    data: { date, time, blocks: payloadBlocks },
  });
  return { success: true, date, time, blocks: payloadBlocks.map((b) => b.blockName) };
};

const scheduleNext = () => {
  if (!running) return;
  // 开盘 9:30 - 9:50 每分钟判定一次，9:50 之后恢复每 5 分钟判定一次
  // （均对齐到整分/整 5 分钟并偏后 200ms，确保跨过时间边界）
  const now = new Date();
  const timeVal = now.getHours() * 60 + now.getMinutes();
  const inFastWindow = timeVal >= 9 * 60 + 30 && timeVal < 9 * 60 + 50;
  const delay = inFastWindow
    ? 60 * 1000 - (Date.now() % (60 * 1000)) + 200
    : CHECK_INTERVAL - (Date.now() % CHECK_INTERVAL) + 200;
  timer = setTimeout(() => {
    check();
    scheduleNext();
  }, delay);
};

const start = () => {
  if (running) return;
  running = true;
  check();
  scheduleNext();
  console.log('板块高潮监测已启动（9:30-9:50 每分钟判定一次，其余时段每 5 分钟判定一次，新达到高潮/预高潮时经 WS 推送前端）');
};

const stop = () => {
  running = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
};

module.exports = {
  start,
  stop,
  checkBlockClimax,
  mockClimax,
  mockPreClimax,
  CHECK_INTERVAL,
};
