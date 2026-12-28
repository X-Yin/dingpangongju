// 返回重点板块数据
const path = require('path');
const fs = require('fs');
const { getBlocksConfig } = require('./blockConfig');
const { getSingleStockData, getRealtimeQuotes } = require('./stock');
const { getStockBars } = require('./sentimentHotMoney');
const { sleep, batchParallel, isTradingDay } = require('../utils/index.js');
const { useCLS } = require('../config');
const dayjs = require('dayjs');

const blockPath = path.resolve(__dirname, '../data/block_data.json');
const previousRankPath = path.resolve(__dirname, '../data/previous_block_rank.json');

// ==================== 板块高潮判定 ====================
// 规则（五项同时满足）：
//   1. 板块内有效个股数 >= 5
//   2. 涨幅 > 8% 的个股数 >= 2
//   3. 涨幅 > 5% 的个股数 >= 4
//   4. 涨幅 > 11% 的个股数 >= 1
//   5. 板块平均涨幅 >= 3%
const CLIMAX_RULES = {
  minStockCount: 5,
  over8MinCount: 2,
  over5MinCount: 4,
  over11MinCount: 1,
  avgChangeMin: 3,
};

// 板块预高潮判定规则（三项同时满足）：
//   1. 板块内有效个股数 >= 5
//   2. 涨幅 > 5% 的个股数 >= 3
//   3. 板块平均涨幅 >= 3%
const PRE_CLIMAX_RULES = {
  minStockCount: 5,
  over5MinCount: 3,
  avgChangeMin: 3,
};

const evaluateBlockClimax = (stocks = [], avgChange = 0) => {
  const valid = (Array.isArray(stocks) ? stocks : []).filter((s) => (
    s && s.code !== '__block_placeholder__' && !s.noMarketData && Number.isFinite(Number(s.change))
  ));
  const stockCount = valid.length;
  const over8Count = valid.filter((s) => Number(s.change) > 8).length;
  const over5Count = valid.filter((s) => Number(s.change) > 5).length;
  const over11Count = valid.filter((s) => Number(s.change) > 11).length;
  const avg = Number(avgChange);
  const hit = stockCount >= CLIMAX_RULES.minStockCount
    && over8Count >= CLIMAX_RULES.over8MinCount
    && over5Count >= CLIMAX_RULES.over5MinCount
    && over11Count >= CLIMAX_RULES.over11MinCount
    && Number.isFinite(avg)
    && avg >= CLIMAX_RULES.avgChangeMin;
  return {
    hit,
    stockCount,
    over8Count,
    over5Count,
    over11Count,
    avgChange: Number.isFinite(avg) ? Number(avg.toFixed(2)) : null,
  };
};

const evaluateBlockPreClimax = (stocks = [], avgChange = 0) => {
  const valid = (Array.isArray(stocks) ? stocks : []).filter((s) => (
    s && s.code !== '__block_placeholder__' && !s.noMarketData && Number.isFinite(Number(s.change))
  ));
  const stockCount = valid.length;
  const over5Count = valid.filter((s) => Number(s.change) > 5).length;
  const avg = Number(avgChange);
  const hit = stockCount >= PRE_CLIMAX_RULES.minStockCount
    && over5Count >= PRE_CLIMAX_RULES.over5MinCount
    && Number.isFinite(avg)
    && avg >= PRE_CLIMAX_RULES.avgChangeMin;
  return {
    hit,
    stockCount,
    over5Count,
    avgChange: Number.isFinite(avg) ? Number(avg.toFixed(2)) : null,
  };
};

// 保存上一次的排名数据
const savePreviousRank = (blockList) => {
  const rankMap = {};
  blockList.forEach((item, index) => {
    rankMap[item.blockName] = index;
  });
  fs.writeFileSync(previousRankPath, JSON.stringify(rankMap, null, 2));
};

// 读取上一次的排名数据
const getPreviousRank = () => {
  try {
    const data = fs.readFileSync(previousRankPath, 'utf-8');
    return JSON.parse(data);
  } catch (e) {
    return {};
  }
};

// 对 blockCodeList 做分组，板块相同的放在一起
// 过滤掉占位符条目（code === '__block_placeholder__'），但保留板块名
const divideBlockCodeList = (codeList) => {
  const blockGroupData = {};
  for (const item of codeList) {
    // 跳过占位符条目
    if (item.code === '__block_placeholder__') continue;
    if (!blockGroupData[item.blockName]) {
      blockGroupData[item.blockName] = [];
    }
    blockGroupData[item.blockName].push(item);
  }   
  return blockGroupData;
}

//  根据指定的 codeList 返回板块数据
// 盘前竞价（9:15-9:30）日线 K 线接口通常停在上一交易日 bar，
// 与 emotion.js 采用同样的兜底策略：K 线 trade_date 不是今日 或 K 线缺失有效 change 时，
// 用同花顺实时快照接口 getRealtimeQuotes 拉竞价涨跌幅覆盖，保证盘前刷新榜单也能反映当日竞价。
// previousList：上一轮已落盘的该板块成分股数据（pollBlockData / refreshBlockData 传入）。
// 个股行情拉取失败时沿用上一轮涨跌幅，而不是写 0 —— 否则 pollBlockHistory 会把
// 大面积 0 值快照进分时历史，前端识别为脏帧整帧丢弃，导致板块涨幅折线图长时间冻结。
const getSingleBlockData = async (blockName, codeList, previousList = []) => {
  // 上一轮已落盘的涨跌幅（code -> change），仅作为拉取失败时的兜底
  const prevChangeMap = new Map();
  (previousList || []).forEach((item) => {
    if (item && item.code != null && Number.isFinite(Number(item.change))) {
      prevChangeMap.set(item.code, Number(item.change));
    }
  });

  // 1) 批量并发拉日线 K 线（每只股票只取最新 1 条）
  const klineResults = await batchParallel(codeList, async (item) => {
    try {
      const arr = await getSingleStockData(item.code, 1);
      const first = arr && arr[0];
      return { code: item.code, kline: first || null };
    } catch (e) {
      return { code: item.code, kline: null };
    }
  }, useCLS() ? 5 : 20);

  // 2) 判断是否在竞价时段（9:15-9:30，且交易日）
  const now = dayjs();
  const todayNum = Number(now.format('YYYYMMDD'));
  const timeStr = now.format('HHmm');
  const inAuction = isTradingDay(now.toDate()) && timeStr >= '0915' && timeStr < '0930';

  // 3) 先取 K 线 change；竞价阶段 + trade_date 不是今日 的，标记为 stale 后续用实时快照兜底
  let staleCodes = [];
  const perCodeChange = new Map(); // code -> 初始 change
  for (const r of klineResults) {
    const kline = r.kline;
    if (kline && kline.change != null && !isNaN(kline.change)) {
      perCodeChange.set(r.code, Number(kline.change));
      if (inAuction && kline.trade_date != null && Number(kline.trade_date) !== todayNum) {
        staleCodes.push(r.code);
      }
    } else {
      // K 线没有有效 change 也算 stale，竞价快照兜底
      staleCodes.push(r.code);
    }
  }

  // 4) 竞价阶段 + 有 stale → 批量拉实时快照覆盖 change
  if (inAuction && staleCodes.length > 0) {
    try {
      const quotes = await getRealtimeQuotes(staleCodes);
      let hitCount = 0;
      for (const code of staleCodes) {
        const q = quotes[code];
        if (q && q.change != null && q.change !== undefined && !isNaN(q.change)) {
          perCodeChange.set(code, Number(q.change));
          hitCount++;
        }
      }
      if (hitCount > 0) {
        console.log(`板块 ${blockName} 竞价兜底：${hitCount}/${staleCodes.length} 只股票从实时快照拿到 change`);
      }
    } catch (err) {
      console.error(`板块 ${blockName} 竞价实时快照兜底失败:`, err.message);
    }
  }

  // 5) 组装返回：K 线没拿到有效 change 的个股，沿用上一轮涨跌幅兜底（仍没有才用 0）
  const blockListData = codeList.map((item) => ({
    name: item.name,
    blockName: item.blockName,
    code: item.code,
    change: perCodeChange.has(item.code)
      ? perCodeChange.get(item.code)
      : (prevChangeMap.has(item.code) ? prevChangeMap.get(item.code) : 0),
  }));

  return { [blockName]: blockListData };
};

// 轮询板块数据，并且写入到本地的文件当中
const pollBlockData = async (interval = 60000) => {
  const task = async () => {
    try {
      // 每次获取最新的配置
      const blockCodeList = getBlocksConfig();
      // 拆分板块数据
      const blockGroupData = divideBlockCodeList(blockCodeList);
      // 板块数据依次请求，防止同时发出的请求太多，接口返回有问题
      // 结果先在内存中累积，整个轮询结束后只写一次文件（避免每个板块都全量读+写 block_data.json）
      let blockData = {};
      try {
        blockData = JSON.parse(fs.readFileSync(blockPath, 'utf-8') || '{}');
      } catch (e) {
        blockData = {};
      }
      for (const blockName in blockGroupData) {
        // 传入上一轮已落盘数据：个股行情拉取失败时沿用旧值兜底，避免把 0 写进 block_data.json
        const blockListData = await getSingleBlockData(blockName, blockGroupData[blockName], blockData[blockName] || []);
        blockData[blockName] = blockListData[blockName];

        if (useCLS()) await sleep(1000);
      }
      fs.writeFileSync(blockPath, JSON.stringify(blockData, null, 2));
      console.log('---------- 轮询板块数据完成！---------- ', new Date().toLocaleString());
    } catch (error) {
      console.error("轮询板块数据任务失败:", error.message);
    }
  };

  // 立即执行一次
  task(); // 不 await，因为板块数据比较多，同步执行会阻塞后续流程，但它会立即开始执行

  setInterval(task, interval);
}

// 板块近 N 个交易日数据：板块每日平均涨跌幅
// 个股日涨幅 = 相邻两个交易日收盘价环比；板块平均涨幅 = 当日有数据个股涨幅均值（与实时 avgChange 口径一致）
const getBlockAvgChangeHistory = async (days = 20) => {
  const blockList = getBlockData();
  const codeSet = new Set();
  blockList.forEach(block => (block.data || []).forEach(stock => {
    if (stock.code && stock.code !== '__block_placeholder__') codeSet.add(stock.code);
  }));

  const barsMap = new Map();
  await batchParallel(Array.from(codeSet), async (code) => {
    try {
      barsMap.set(code, await getStockBars(code.replace(/^(sh|sz|bj)/i, '')));
    } catch (e) {
      barsMap.set(code, []);
    }
  }, 8);

  // 交易日取所有成分股日K日期的并集，取最近 days 个
  const dateSet = new Set();
  barsMap.forEach(bars => (bars || []).forEach(bar => dateSet.add(bar.d)));
  const dates = Array.from(dateSet).sort((a, b) => a - b).slice(-days);

  const stockChangeAt = (bars, dateNum) => {
    if (!Array.isArray(bars)) return null;
    const index = bars.findIndex(bar => bar.d === dateNum);
    if (index <= 0) return null;
    const prevClose = bars[index - 1].c;
    const close = bars[index].c;
    if (!(prevClose > 0) || !(close > 0)) return null;
    return Number((((close - prevClose) / prevClose) * 100).toFixed(2));
  };

  const formatDate = (dateNum) => {
    const str = String(dateNum);
    return `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
  };

  return blockList.map(block => {
    const dayRows = dates.map(dateNum => {
      const changes = [];
      (block.data || []).forEach(stock => {
        if (!stock.code || stock.code === '__block_placeholder__') return;
        const change = stockChangeAt(barsMap.get(stock.code), dateNum);
        if (change !== null) changes.push(change);
      });
      const avgChange = changes.length > 0
        ? Number((changes.reduce((sum, cur) => sum + cur, 0) / changes.length).toFixed(2))
        : null;
      return { 日期: formatDate(dateNum), 板块平均涨幅: avgChange };
    });
    return { 板块名称: block.blockName, 板块标签: block.tag || '', [`近${days}个交易日`]: dayRows };
  });
};

const getBlockData = () => {
  const blockData = JSON.parse(fs.readFileSync(blockPath, 'utf-8') || '{}');
  
  // 每次获取最新的配置
  const blockCodeList = getBlocksConfig();
  
  // 从配置文件获取所有板块和股票的对应关系（排除占位符）
  const configGroups = divideBlockCodeList(blockCodeList);
  
  // 获取所有板块名
  const allBlockNames = new Set(blockCodeList.map(item => item.blockName));
  const blockList = [];
  
  allBlockNames.forEach(blockName => {
    // 配置中的股票列表
    const configStocks = configGroups[blockName] || [];
    
    // 实时行情中的股票列表（以 code 为 key）
    const marketDataMap = {};
    (blockData[blockName] || []).forEach(item => {
      marketDataMap[item.code] = item;
    });
    // block_data.json 里根本没有该板块的 key：说明它是新建板块、还没被轮询到
    const hasPolledData = Object.prototype.hasOwnProperty.call(blockData, blockName);
    
    // 合并：以配置为准，实时行情作为补充
    const mergedData = configStocks.map(stock => {
      const marketData = marketDataMap[stock.code];
      if (marketData) {
        return {
          ...stock,
          change: marketData.change,
          price: marketData.price,
          open: marketData.open,
          high: marketData.high,
          low: marketData.low,
          volume: marketData.volume,
          amount: marketData.amount,
        };
      } else {
        // 没有实时行情数据，显示默认值
        return {
          ...stock,
          change: 0,
          price: null,
          noMarketData: true, // 标记为无行情数据
        };
      }
    });
    
    // 计算平均涨跌幅（只计算有行情数据的股票）
    const stocksWithData = mergedData.filter(s => !s.noMarketData);
    // 只有当该板块在 block_data.json 里已经被轮询过、但所有成分股依然没行情时，
    // 才跳过——不要用 0 补，避免 pollBlockHistory 把 0 写进分时帧形成 v 形突刺。
    // 对于 block_data.json 里根本没有 key 的新建板块，保留展示（全部股票标记 noMarketData），
    // 让前端能看到"板块已创建，待轮询刷新行情"的状态，而不是被静默吞掉。
    if (stocksWithData.length === 0 && hasPolledData) {
      return;
    }
    const avgChange = stocksWithData.length > 0
      ? Number((stocksWithData.reduce((acc, cur) => acc + cur.change, 0) / stocksWithData.length).toFixed(2))
      : 0;
    const climax = evaluateBlockClimax(mergedData, avgChange).hit;
    // 预高潮：已全面高潮的板块不再标记为预高潮
    const preClimax = !climax && evaluateBlockPreClimax(mergedData, avgChange).hit;
    
    blockList.push({
      blockName,
      tag: blockCodeList.find(item => item.blockName === blockName)?.tag || null, // 板块 tag（进攻/中性/防御）
      avgChange,
      climax,
      preClimax,
      data: mergedData.sort((a, b) => {
        // 有行情数据的排在前面
        if (a.noMarketData && !b.noMarketData) return 1;
        if (!a.noMarketData && b.noMarketData) return -1;
        // 按涨跌幅排序
        return b.change - a.change;
      })
    });
  });
  
  return blockList.sort((a, b) => b.avgChange - a.avgChange);
};

// 找出涨幅前十和跌幅前十的板块返回
const getTopAndBottomBlockData = (num = 10) => {
  const blockData = getBlockData();
  const previousRank = getPreviousRank();
  
  // 为每个板块计算排名变化
  const blockDataWithRankChange = blockData.map((item, currentIndex) => {
    const previousIndex = previousRank[item.blockName];
    let rankChange = 0;
    if (previousIndex !== undefined) {
      // 排名数字越小越好，所以如果 currentIndex 0，previousIndex 是 2，说明前进了 2 名
      rankChange = previousIndex - currentIndex;
    }
    return {
      ...item,
      rankChange
    };
  });
  
  // 保存当前排名，供下次使用
  savePreviousRank(blockData);
  
  const firstNumList = blockDataWithRankChange.slice(0, num);
  // 先获取最后num个数据，再按跌幅从大到小（即涨跌幅从小到大）排序
  const lastNumList = blockDataWithRankChange.slice(-num).sort((a, b) => a.avgChange - b.avgChange);
  
  // 找出排名提升 >= 3 和 下降 >= 3 的板块
  const upRankBlocks = blockDataWithRankChange.filter(item => item.rankChange >= 3).map(item => ({
    blockName: item.blockName,
    rankChange: item.rankChange,
    avgChange: item.avgChange
  }));
  const downRankBlocks = blockDataWithRankChange.filter(item => item.rankChange <= -3).map(item => ({
    blockName: item.blockName,
    rankChange: item.rankChange,
    avgChange: item.avgChange
  }));

  return {
    firstNumList,
    lastNumList,
    // 全部板块（按涨幅降序，含排名变化），供盯盘页展开态「全部板块」完整排名展示
    allNumList: blockDataWithRankChange,
    upRankBlocks,
    downRankBlocks,
    defensiveBlock: blockDataWithRankChange.filter(i => ['煤炭', '电力', '银行', '医药', '消费'].includes(i.blockName)).map(i => ({
      blockName: i.blockName,
      avgChange: i.avgChange
    }))
  };
}

const getCurrentDayHotBlock = () => {
  const currentDayHotBlock = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/current_day_hot_block.json'), 'utf-8') || '[]');
  return currentDayHotBlock;
}

// 每隔 1min 自动读取一次板块数据，并且计算每个板块的 avgChange，将时间和结果储存到本地的 data/block_data_change_time.json 文件中
const pollBlockHistory = async (interval = 60000) => {
  const task = async () => {
    try {
      const blockData = getBlockData();
      const frameRows = blockData.map(item => ({
        blockName: item.blockName,
        avgChange: item.avgChange,
        // 随帧记录高潮/预高潮标记：训练营当日回放（实时快照路径）直接复用，与盯盘页口径一致
        climax: item.climax === true,
        preClimax: item.climax !== true && item.preClimax === true
      }));
      // 大面积 0 值（>=50% 板块 avgChange 精确为 0）说明行情接口批量拉取失败，
      // 这类脏帧不写入分时历史（与前端 blockChangeBrokenTimes 的整帧丢弃口径一致），
      // 否则前端把脏帧丢掉后折线图会一直冻结在上一帧，看起来像「不自动刷新」
      if (frameRows.length >= 3) {
        const zeroCount = frameRows.filter(r => r.avgChange === 0).length;
        if (zeroCount / frameRows.length >= 0.5) {
          console.warn(`跳过板块涨幅分时帧 ${dayjs().format('HH:mm')}：${zeroCount}/${frameRows.length} 个板块 avgChange 为 0，疑似行情拉取失败`);
          return;
        }
      }
      const blockHistory = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/block_data_change_time.json'), 'utf-8') || '[]');
      blockHistory.push({
        time: dayjs().format('HH:mm'),
        blockData: frameRows
      });
      fs.writeFileSync(path.resolve(__dirname, '../data/block_data_change_time.json'), JSON.stringify(blockHistory, null, 2));
    } catch (error) {
      console.error("记录板块历史数据失败:", error.message);
    }
  };
  setInterval(task, interval);
}

let num = 0;
const getBlockHistory = () => {
  // if (num === 0) {
  //     num++;
  //     return require('../mock/block_history_1.json');
  // }
  // return require('../mock/block_history_2.json');

  const blockHistory = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/block_data_change_time.json'), 'utf-8') || '[]');
  return blockHistory;
}

const getBlockDayHistory = () => {
  const blockDayHistory = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/block_data_day_history.json'), 'utf-8') || '[]');
  return blockDayHistory;
};

const updateBlockDayHistory = () => {
  const blockHistoryPath = path.resolve(__dirname, '../data/block_data_change_time.json');
  const blockHistory = JSON.parse(fs.readFileSync(blockHistoryPath, 'utf-8') || '[]');
  
  if (!Array.isArray(blockHistory) || blockHistory.length === 0) {
    throw new Error('当日暂无板块分时数据，无法记录收盘历史');
  }
  
  const lastRecord = blockHistory[blockHistory.length - 1];
  const blockDayHistory = getBlockDayHistory();
  const today = dayjs().format('YYYYMMDD');
  
  const blocksObj = {};
  lastRecord.blockData.forEach(item => {
    blocksObj[item.blockName] = {
      avgChange: item.avgChange
    };
  });
  
  const existingIndex = blockDayHistory.findIndex(item => item.date === today);
  
  if (existingIndex !== -1) {
    blockDayHistory[existingIndex] = {
      date: today,
      blocks: blocksObj
    };
  } else {
    blockDayHistory.unshift({
      date: today,
      blocks: blocksObj
    });
  }
  
  fs.writeFileSync(path.resolve(__dirname, '../data/block_data_day_history.json'), JSON.stringify(blockDayHistory, null, 2));
};

const updateBlockMoneyDayHistory = async () => {
  const blockData = JSON.parse(fs.readFileSync(blockPath, 'utf-8') || '{}');
  const blockMoneyDayHistoryPath = path.resolve(__dirname, '../data/block_money_day_history.json');
  
  // 读取历史数据
  let historyData = [];
  try {
    historyData = JSON.parse(fs.readFileSync(blockMoneyDayHistoryPath, 'utf-8') || '[]');
  } catch (e) {
    historyData = [];
  }
  
  const today = dayjs().format('YYYYMMDD');
  const blockAmounts = {};
  
  // 遍历每个板块
  for (const blockName in blockData) {
    const stocks = blockData[blockName];
    let totalAmount = 0;
    
    const fetchAmount = async (stock) => {
      try {
        const klineData = await getSingleStockData(stock.code, 1);
        if (klineData && klineData[0] && klineData[0].business_balance) {
          return klineData[0].business_balance;
        }
      } catch (e) {
        console.log(`获取股票 ${stock.name} 成交金额失败:`, e.message);
      }
      return 0;
    };

    if (useCLS()) {
      for (const stock of stocks) {
        totalAmount += await fetchAmount(stock);
        await sleep(1000);
      }
    } else {
      const amounts = await batchParallel(stocks, fetchAmount, 10);
      totalAmount = amounts.reduce((sum, val) => sum + val, 0);
    }
    
    blockAmounts[blockName] = totalAmount;
  }
  
  // 检查今天是否已经有记录
  const existingIndex = historyData.findIndex(item => item.date === today);
  
  if (existingIndex !== -1) {
    // 如果今天已经有记录，则替换
    historyData[existingIndex] = {
      date: today,
      blockAmounts
    };
  } else {
    // 如果今天没有记录，则追加
    historyData.unshift({
      date: today,
      blockAmounts
    });
  }
  
  // 写入文件
  fs.writeFileSync(blockMoneyDayHistoryPath, JSON.stringify(historyData, null, 2));
  
  return blockAmounts;
};

const getBlockMoneyDayHistory = () => {
  const blockMoneyDayHistory = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/block_money_day_history.json'), 'utf-8') || '[]');
  return blockMoneyDayHistory;
};

const scheduleBlockDayHistory = (hour = 15, minute = 1) => {
  let executedDates = new Set();

  const task = () => {
    const now = dayjs();
    const today = now.format('YYYYMMDD');

    // 非交易日（周末/节假日，以交易日历为准）不执行
    if (!isTradingDay(now.toDate())) return;

    if (executedDates.has(today)) return;

    const targetTime = now.hour(hour).minute(minute).second(0).millisecond(0);
    if (!now.isAfter(targetTime)) return;

    console.log('开始记录每日板块涨跌幅历史...', now.format('YYYY-MM-DD HH:mm:ss'));
    try {
      updateBlockDayHistory();
      console.log('每日板块涨跌幅历史记录完成:', today);
      executedDates.add(today);
    } catch (e) {
      console.error('每日板块涨跌幅历史记录失败:', e.message);
    }
  };

  task();
  setInterval(task, 60 * 1000);
  console.log(`每日板块涨跌幅历史记录已调度，超过 ${hour}:${String(minute).padStart(2, '0')} 且未记录时将自动执行`);
};

// 立即刷新板块数据（同步等待完成）；传入 blockName 时仅刷新该板块
const refreshBlockData = async (blockName = null) => {
  console.log(`---------- 开始刷新板块数据${blockName ? `（${blockName}）` : ''} ---------- `, new Date().toLocaleString());
  try {
    // 每次获取最新的配置
    const blockCodeList = getBlocksConfig();
    // 拆分板块数据
    const blockGroupData = divideBlockCodeList(blockCodeList);
    const allBlockNames = [...new Set(blockCodeList.map(item => item.blockName))];
    if (blockName && !allBlockNames.includes(blockName)) {
      return { success: false, message: `板块 ${blockName} 不存在` };
    }
    const targetBlocks = blockName ? [blockName] : Object.keys(blockGroupData);
    const totalBlocks = targetBlocks.length;
    let completedBlocks = 0;

    // 每一个板块数据依次写入，防止同时发出的请求太多，接口返回有问题
    for (const name of targetBlocks) {
      const stocks = blockGroupData[name] || [];
      let originData = '{}';
      try {
        originData = fs.readFileSync(blockPath, 'utf-8');
      } catch (e) {
        originData = '{}';
      }
      const prevBlockData = JSON.parse(originData || '{}');
      // 板块没有股票（仅占位）时无需拉取行情
      if (stocks.length > 0) {
        // 传入上一轮已落盘数据：个股行情拉取失败时沿用旧值兜底，避免把 0 写进 block_data.json
        const blockListData = await getSingleBlockData(name, stocks, prevBlockData[name] || []);
        prevBlockData[name] = blockListData[name];
        fs.writeFileSync(blockPath, JSON.stringify(prevBlockData, null, 2));
      }

      completedBlocks++;
      console.log(`刷新进度: ${completedBlocks}/${totalBlocks} - ${name}`);

      if (useCLS()) await sleep(500);
    }
    console.log(`---------- 刷新板块数据完成${blockName ? `（${blockName}）` : ''}！---------- `, new Date().toLocaleString());
    return {
      success: true,
      message: '刷新成功',
      blockName: blockName || undefined,
      totalBlocks,
      updatedAt: new Date().toISOString()
    };
  } catch (error) {
    console.error("刷新板块数据失败:", error.message);
    return { success: false, message: error.message };
  }
};

// 读取板块分时记录（pollBlockHistory 每 1 分钟写入 data/block_data_change_time.json），
// 取「1 分钟前」那一帧的板块平均涨幅，用于实时计算近 1 分钟涨幅变化
const getBlockAvgChangeOneMinuteAgo = () => {
  try {
    const history = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/block_data_change_time.json'), 'utf-8') || '[]');
    if (!Array.isArray(history) || history.length === 0) return { historyTime: null, map: new Map() };
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const targetMin = nowMin - 1;
    // 从后往前找最新一条落在 [targetMin - 2, targetMin] 的记录，
    // 从后往前可优先命中当日最新帧，避免文件中残留的前一日同刻记录
    let picked = null;
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const rec = history[i];
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(rec?.time || '').trim());
      if (!m || !Array.isArray(rec?.blockData)) continue;
      const tMin = Number(m[1]) * 60 + Number(m[2]);
      if (tMin <= targetMin && tMin >= targetMin - 2) {
        picked = { rec };
        break;
      }
      if (tMin < targetMin - 2) break; // 继续往前只会更早，不可能命中
    }
    if (!picked) return { historyTime: null, map: new Map() };
    const map = new Map();
    for (const item of picked.rec.blockData) {
      if (item && item.blockName && Number.isFinite(Number(item.avgChange))) {
        map.set(item.blockName, Number(item.avgChange));
      }
    }
    return { historyTime: picked.rec.time, map };
  } catch (e) {
    console.error('读取板块分时记录失败:', e.message);
    return { historyTime: null, map: new Map() };
  }
};

// 指定板块的实时平均涨幅与成分股涨幅（大盘放量急拉全局弹窗专用）
// 与 pollBlockData / refreshBlockData 的区别：不落盘、不 sleep，全部板块并行；
// 成分股跨板块去重后统一并发拉取，避免重复请求与串行等待
const getBlocksRealtimeData = async (blockNames = []) => {
  const blockCodeList = getBlocksConfig();
  const blockGroupData = divideBlockCodeList(blockCodeList);
  const groups = blockNames
    .map((name) => [name, blockGroupData[name] || []])
    .filter(([, stocks]) => stocks.length > 0);
  if (groups.length === 0) return { historyTime: null, blocks: [] };

  // 1 分钟前的板块平均涨幅（来自板块分时记录，用于即时计算近 1 分钟变化）
  const { historyTime, map: prevAvgMap } = getBlockAvgChangeOneMinuteAgo();

  const allCodes = Array.from(new Set(groups.flatMap(([, stocks]) => stocks.map((s) => s.code))));

  // 1) 全部成分股并发拉最新日 K（无 sleep；CLS 模式降低并发避免被上游限流）
  const quoteMap = new Map(); // code -> { change, tradeDate }
  await batchParallel(allCodes, async (code) => {
    try {
      const arr = await getSingleStockData(code, 1);
      const first = arr && arr[0];
      if (first && first.change != null && !isNaN(first.change)) {
        quoteMap.set(code, {
          change: Number(first.change),
          tradeDate: first.trade_date != null ? Number(first.trade_date) : null,
        });
      }
    } catch (e) {
      // 单只失败不影响整体
    }
  }, useCLS() ? 10 : 30);

  // 2) 兜底补齐：K 线拉取失败 / 无 change 的股票，先用 pollBlockData 每 10s 落盘的
  //    block_data.json（5 分钟内有效）补齐，再对仍缺失的股票用实时快照兜底；
  //    竞价时段额外覆盖仍停留在上一交易日的 K 线（与 getSingleBlockData 口径一致）
  const now = dayjs();
  const todayNum = Number(now.format('YYYYMMDD'));
  const timeStr = now.format('HHmm');
  const inAuction = isTradingDay(now.toDate()) && timeStr >= '0915' && timeStr < '0930';
  const needFallbackCodes = allCodes.filter((code) => {
    const q = quoteMap.get(code);
    if (!q) return true;
    return inAuction && q.tradeDate != null && q.tradeDate !== todayNum;
  });
  if (needFallbackCodes.length > 0) {
    // 2.1) block_data.json 缓存兜底（不需要额外请求）
    try {
      const cachePath = path.resolve(__dirname, '../data/block_data.json');
      const cacheFresh = Date.now() - fs.statSync(cachePath).mtimeMs <= 5 * 60 * 1000;
      if (cacheFresh) {
        const cache = JSON.parse(fs.readFileSync(cachePath, 'utf-8') || '{}');
        const cacheChange = new Map();
        for (const arr of Object.values(cache)) {
          for (const s of Array.isArray(arr) ? arr : []) {
            if (s && s.code && s.change != null && !isNaN(s.change)) {
              cacheChange.set(s.code, Number(s.change));
            }
          }
        }
        for (const code of needFallbackCodes) {
          if (!quoteMap.has(code) && cacheChange.has(code)) {
            quoteMap.set(code, { change: cacheChange.get(code), tradeDate: todayNum });
          }
        }
      }
    } catch (e) {
      // 缓存不可用时忽略，继续走实时快照
    }

    // 2.2) 仍缺失的股票用实时快照批量兜底
    const stillMissingCodes = allCodes.filter((code) => {
      const q = quoteMap.get(code);
      if (!q) return true;
      return inAuction && q.tradeDate != null && q.tradeDate !== todayNum;
    });
    if (stillMissingCodes.length > 0) {
      try {
        const quotes = await getRealtimeQuotes(stillMissingCodes);
        for (const code of stillMissingCodes) {
          const q = quotes[code];
          if (q && q.change != null && !isNaN(q.change)) {
            quoteMap.set(code, { change: Number(q.change), tradeDate: todayNum });
          }
        }
      } catch (e) {
        console.error('重点板块实时涨幅兜底失败:', e.message);
      }
    }
  }

  // 3) 组装：成分股按涨幅从高到低，板块平均涨幅取有行情股票的均值，
  //    并即时用「当前均值 − 1 分钟前分时记录均值」得到近 1 分钟变化
  const blocks = groups.map(([blockName, stocks]) => {
    const list = stocks
      .map((s) => ({
        name: s.name,
        code: s.code,
        change: quoteMap.has(s.code) ? quoteMap.get(s.code).change : null,
      }))
      .sort((a, b) => {
        const av = a.change == null ? -Infinity : a.change;
        const bv = b.change == null ? -Infinity : b.change;
        return bv - av;
      });
    const valid = list.filter((s) => Number.isFinite(s.change));
    const avgChange = valid.length
      ? Number((valid.reduce((sum, s) => sum + s.change, 0) / valid.length).toFixed(2))
      : null;
    const prevAvg = prevAvgMap.has(blockName) ? prevAvgMap.get(blockName) : null;
    const delta1m = Number.isFinite(avgChange) && Number.isFinite(prevAvg)
      ? Number((avgChange - prevAvg).toFixed(2))
      : null;
    return {
      blockName, avgChange, avgChange1mAgo: prevAvg, delta1m, stockCount: list.length, stocks: list,
    };
  });

  return { historyTime, blocks };
};

exports.getBlockData = getBlockData;
exports.evaluateBlockClimax = evaluateBlockClimax;
exports.evaluateBlockPreClimax = evaluateBlockPreClimax;
exports.CLIMAX_RULES = CLIMAX_RULES;
exports.PRE_CLIMAX_RULES = PRE_CLIMAX_RULES;
exports.getBlocksRealtimeData = getBlocksRealtimeData;
exports.refreshBlockData = refreshBlockData;
exports.pollBlockData = pollBlockData;
exports.getTopAndBottomBlockData = getTopAndBottomBlockData;
exports.getCurrentDayHotBlock = getCurrentDayHotBlock;
exports.pollBlockHistory = pollBlockHistory;
exports.getBlockHistory = getBlockHistory;
exports.getBlockDayHistory = getBlockDayHistory;
exports.getBlockAvgChangeHistory = getBlockAvgChangeHistory;
exports.updateBlockDayHistory = updateBlockDayHistory;
exports.scheduleBlockDayHistory = scheduleBlockDayHistory;
exports.getBlockMoneyDayHistory = getBlockMoneyDayHistory;
exports.updateBlockMoneyDayHistory = updateBlockMoneyDayHistory;