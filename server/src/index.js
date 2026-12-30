const { execSync, exec, spawn } = require('child_process');
const net = require('net');
const { promisify } = require('util');
const execAsync = promisify(exec);

const { setConfig } = require('./config');

const useCLS = process.argv.includes('--cls');
setConfig({ useCLS });
console.log(`数据源模式: ${useCLS ? '财联社(CLS)' : '同花顺(THS)'}`);

// 引入 express
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const axios = require('axios');
const { filterUnNormalDaPanData, getAllDaPanData } = require('./service/dapan');
const { filterUnNormalStockData, getSingleStockData, getSingleStockTlineData, getSingleStockTlineDataByDate, getAllStockData, getActiveStockRanking, getJiSuYiDongRankData, triggerUpdateStockData, refreshStockData, getOpeningPrices, getStockValuation } = require('./service/stock');
const { analyzeStockHistory } = require('./service/stockHistoryAnalysis');
const { getBlockData, getBlocksRealtimeData, refreshBlockData, getTopAndBottomBlockData, getCurrentDayHotBlock, getBlockHistory, getBlockDayHistory, getBlockAvgChangeHistory, updateBlockDayHistory, getBlockMoneyDayHistory, updateBlockMoneyDayHistory } = require('./service/block');
// const { diagnose } = require('./service/diagnose');
const { getJingJiaQiangChouData } = require('./service/jingjiaqiangchou');
const { getKaiPanZhuDongData, getKaiPanHighChangeStocks } = require('./service/kaipanzhudong');
const { getRiHanData, refreshRiHanData } = require('./service/rihan');
const { getUsPerpDarkSnapshot } = require('./service/usStockPerp');
const { getKaiPanXiaCuoData } = require('./service/kaipanxiacuo');
const { getAmountHistory, getAmountDayHistory, updateAmountDayHistory, fetchMarketTotalAmountYi } = require('./service/amount');
const { getAllEmotionData, getAllIndexKlineData, updateCurrentEmotionData, updateCurrentTechIndexData, getAllTechIndexData, getTechEmotionIntraday, getLatestTechEmotion, forceRecordTechEmotionIntraday, markTechIndexIce, getTechEmotionIntraday5Day } = require('./service/emotion');
const { getMainProblem, writeMainProblem, updateMainProblemSeq, delMainProblem, updatePersonalSugg } = require('./service/mainProblem');
const { getMoneyEffectData, refreshMoneyEffect } = require('./service/moneyEffect');
const { getOpRecord, updateOpRecord } = require('./service/opRecord');
const { updateMainLine, getMainLine } = require('./service/marketMainLine');
const { getTimelineData, updateTimelineEvent, deleteTimelineEvent } = require('./service/timeline');
const { getMarketRhythmData, updateMarketRhythmItem } = require('./service/marketRhythm');
const { getGanttData, updateGanttData } = require('./service/marketRhythmGantt');
const { getRecentOperationGanttData, updateRecentOperationGanttData } = require('./service/recentOperationGantt');
const { getRecentOperationData, updateRecentOperationItem } = require('./service/recentOperation');
const { getLongTermRhythmData, updateLongTermRhythmItem, getAllProjects, createProject, updateProject, deleteProject } = require('./service/longTermRhythm');
const {
  getResearchReports,
  getResearchReportsPage,
  getResearchReportById,
  createResearchReport,
  importResearchReportToDate,
  updateResearchReport,
  deleteResearchReport,
  deleteResearchReports,
  moveResearchReport,
  pinResearchReport,
  getRecentFoldersReports,
  readZsxqAddedTopics,
  addZsxqAddedTopic,
  clearZsxqAddedTopics,
} = require('./service/researchReport');
const dayjs = require('dayjs');
const { getBlockMoneyChangeList, getBlockMoneyChangeTimeList, getBlockMoneyChangeDayHistory, updateBlockMoneyChangeDayHistory, getTechBlockRatio } = require('./service/blockMoney');
const { buildIntradayIntervalAnalysis } = require('./service/quantAnalysis');
const {
  getStockPositionMainFund,
  getWatchlistMainFund,
  addStockPosition,
  deleteStockPosition,
  onPositionChange,
  updateStockPositionCost,
  updateStockPositionWeight,
  updateStockPositionBuyTime,
  updateStockPositionSellStrategy,
  diff2DayStockTline,
  getStockPositionFundFlow,
  getStockPositionAnalysisData,
  getStockPositions,
  getStockPipeline,
  updateStockPipeline,
  getStockPipelineData,
  getStockRecords,
  addStockRecord,
  PIPELINE_STAGES,
  getPositionReturns,
  savePositionReturn,
  deletePositionReturn,
} = require('./service/stockPosition');
const { classifySectorBlocksDaily } = require('./utils/classifySectorBlocks');
const { getGlobalAnalysisData, generateAIContext, getMarketStyleAnalysis, updateMarketStyleAnalysis } = require('./service/ai');
const { getBlocksConfig, addBlock, addBlockName, updateBlockInfo, updateBlock, deleteBlock, deleteBlockByName } = require('./service/blockConfig');
const { getBlockAiContext, runBlockAiAnalysis } = require('./service/blockAi');
const { getAiScreenContext, runAiScreen } = require('./service/aiStockScreener');
const { getJigouReportsData, refreshJigouReports, getPendingNewReports, acknowledgeNewReports } = require('./service/jigouReports');
const { getMonitorAlarms, markAlarmRead, markAllAlarmsRead } = require('./service/monitor');
const monitorSnapshot = require('./service/monitorSnapshot');
const { addMonitorStock, deleteMonitorStock, toggleStockImportant, batchSetImportant, updateMonitorStockName, updateMonitorStockInfo, getMonitorStocks, toggleStockTop, syncTotalShares, isTechWatchlistStock } = require('./service/monitorStock');
const { diagnoseResilience, diagnoseResilienceMultiDay, calculateRealtimeResilienceBatch, diagnoseSingleStockResilience, diagnoseIntradayResilience, checkPositionSellAlerts } = require('./service/stockDiagnose');
const { diagnosePremium } = require('./service/premiumDiagnosis');
const { backtestBuySell, diagnoseRealtimeBuyPoints, getBuyPointChecks, getBuyPointStocks, getTopGainersByMarket, getSingleStockBuyPointDiagnosis, getBuySellSelectableStocks, checkSingleStockSellPoint, checkGuerrillaSellPointDetailed, checkBlockClimaxSellPointDetailed } = require('./service/buySellDiagnose');
const { MODE_EXTREME_WIN, MODE_ATTACK_DEFENSE, ATTACK_DEFENSE_BUY_CUTOFF_MINUTE, getHotMoneyLeaderList, getExtremeWinBuyPointChecks, checkExtremeWinSellPointDetailed, clearTodayTlineCache, clearLiveTlineCache } = require('./service/hotMoneyExtremeWin');
const { diagnoseTrendStocks } = require('./service/trendDiagnose');
const { getTechnicalDiagnosis } = require('./service/technicalDiagnosis');
const { getMaSlopeDiagnosis } = require('./service/maSlopeDiagnosis');
const { predictSentimentCycle } = require('./service/sentimentPrediction');
const { runQuantAnalysis, getQuantAnalysisData, analyzeSingleStock } = require('./service/quantAnalysis');
const { getRZRQData } = require('./service/rzrq');
const { getTechBlockCrowd, getTechVolumeRatio } = require('./service/techCrowd');
const { getBlockCategoryRatio } = require('./service/板块成交量占比计算/category_amount_money');
const { getBlockVolumeRatioHistory, getIntradayData, getBlockConstituents } = require('./service/blockVolumeRatio');
const { getRiskScoreHistory, calculateAndSaveRiskScore } = require('./service/marketRiskScore');
const { fetchThsBatchQuotes } = require('./service/themeMonitor');
const { analyzeMonitorStocks } = require('./service/strongAndWeakStock');
const { getAvailableDates, getSnapshotData, getLatestSnapshotDate, saveDailySnapshots, aggregateByInterval } = require('./service/fundSnapshot');
const { getAllFupanNotes, getFupanNoteByDate, saveFupanNote, deleteFupanNote, getIndexTlineByDate, getPersonalFeelings, savePersonalFeelings, getTradingReflections, saveTradingReflection, getMarketSnapshot, getTodayPlan, saveTodayPlan } = require('./service/fupan');
const { listDataFiles, readDataFile, readDataFilesBatch, getAliases, saveAliases, setAlias, getHiddenPaths, setHiddenPath } = require('./service/dataCenter');
const { runDisasterRecoveryCheck } = require('./service/disasterRecovery');
const { getStrategyRecords, markStrategyRead, markAllStrategiesRead, getStrategyDefinitions, mockStrategySignal, startStrategyPolling } = require('./service/strategy');
const { getAvailableDates: getBacktestAvailableDates, runBacktest, STRATEGY_DEFINITIONS, runAiDiagnosis: runStrategyAiDiagnosis, getAiDiagnosisContext: getStrategyAiDiagnosisContext } = require('./service/strategyBacktest');
const { smartBacktestRun } = require('./service/smartBacktest');
const { getAvailableDates: getAiPredictionDates, getPrediction: getAiPrediction, getRealtimePrediction: getAiRealtimePrediction, getBacktestPrediction: getAiBacktestPrediction, getOnlineBacktestPrediction: getAiOnlineBacktestPrediction, getOnlineRealtimePrediction: getAiOnlineRealtimePrediction, getPredictionContext: getAiPredictionContext, getKlinePrediction: getAiKlinePrediction, getKlineBacktestPrediction: getAiKlineBacktestPrediction, getOnlineKlinePrediction: getAiOnlineKlinePrediction, getOnlineKlineBacktestPrediction: getAiOnlineKlineBacktestPrediction, getKlinePredictionContext: getAiKlinePredictionContext, getHistoryExplorationResult: getAiHistoryExplorationResult, getHistoryExplorationContext: getAiHistoryExplorationContext, INTRADAY_MINUTES: AI_INTRADAY_MINUTES, INDEX_OPTIONS: AI_INDEX_OPTIONS } = require('./service/aiPrediction');
const { getActiveProvider, getHeaders, buildRequestBody } = require('./utils/aiProvider');
const aiSettings = require('./service/aiSettings');
const { getMainFundAiSummary, getMainFundAiContext } = require('./service/mainFundAi');
const { getAllGroups: getAllIndexOverlayGroups, saveGroup: saveIndexOverlayGroup, deleteGroup: deleteIndexOverlayGroup } = require('./service/indexOverlayGroup');
const { getTrainingCampDates, loadTrainingCampData, ensureCampBlockClimaxMarks, getTrainingCampGroups, saveTrainingCampGroup, deleteTrainingCampGroup, getDailyBacktestStrategies, saveDailyBacktestStrategies, getBacktestNote, saveBacktestNote, getTrainingCampBlockStocks, getTrainingCampMode, getTrainingCampMultiModes, isTrainingCampMultiMode, setTrainingCampMode, setTrainingCampModes } = require('./service/trainingCamp');
// 训练营买卖点诊断（与线上同一套逻辑，2026-12-06）
const { getTrainingCampBuySignals, getTrainingCampBuyDiagnosis, diagnoseTrainingCampSell } = require('./service/trainingCampDiagnose');
// AI 战略（战略进攻 / 相持 / 防御）：数据聚合 + 阶段/战术分析结果持久化
const { getAiStrategyContext, getAiStrategyState, saveAiStrategyState } = require('./service/aiStrategy');
// AI 战略 - 历史探查：100 天指数 K 线/分时 + 全部科技情绪/成交量/资金历史 + 相似日与走势预测
const { getAiStrategyHistoryContext, getHistoryDayTline, getAiStrategyHistoryState, saveAiStrategyHistoryState } = require('./service/aiStrategyHistory');
const beijingToday = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, ''); // 北京今天 YYYYMMDD
const { runRangeBacktest, STRATEGIES, readCachedBacktest, writeCachedBacktest, attachHoldingDays, attachBuyDayReturn, getStockRecentReports, queryLiveIndexGate, BUY_TIME_MAX_MINUTE } = require('./service/buySellBacktest');
const { startRandomSim, getRandomSimStatus, getRandomSimDetail } = require('./service/randomSim');
const { generateReport, ensureLatestReport, getReportById, listReports, getTrendDiagnosisRanges } = require('./service/backtestReport');
const { getAttackDefenseScore } = require('./service/attackDefenseScore');
const feishuNotify = require('./service/feishuNotify');
// 交易日历（月度策略报告以「每月最后一个交易日」为最终期末口径）
const { isTradingDay, getPrevTradingDay } = require('./utils/tradingDay');
const { getClsReqIndexUrl, isTradingHours, timestampToDateStr, isAfterMarketClose } = require('./utils');
const { getAllGroups: getAllOverlayStockGroups, saveGroup: saveOverlayStockGroup, deleteGroup: deleteOverlayStockGroup } = require('./service/overlayStockGroup');
const { refreshOvernightMeiguData, getOvernightMeiguData, getLatestMeiguDate } = require('./service/meigu');
const { scheduleLianbanDaily, getLianbanSentimentSeries, getLianbanDayData, refreshLianbanRange } = require('./service/lianban');
const { getMarketOverview, getThemeAnalysis, getStockQuotes, getThemeHistory, getThemeDayStocks, getIndexQuotes, invalidateThemeAnalysisCache } = require('./service/themeMonitor');
// 复盘页「四维立体」：主线/支线 + 龙一~龙五 + 三线情绪周期
const { getSiweiLitiAnalysis } = require('./service/siweiLiti');
const { getStore: getThemeCustomStore, saveTheme: saveCustomTheme, deleteTheme: deleteCustomTheme, saveOverride: saveThemeOverride, saveOrder: saveThemeOrder } = require('./service/themeCustom');
// 盯盘页主题包配置：列表 / 新增 / 更新 / 删除
const {
  getPacks: getThemePacks, addPack: addThemePack, updatePack: updateThemePack, deletePack: deleteThemePack,
  getObPacks: getObThemePacks, addObPack: addObThemePack, updateObPack: updateObThemePack, deleteObPack: deleteObThemePack,
} = require('./service/themePacks');
const { getClsNews, getBoardChange, getStockChangesAll, getStockNews, getStockZyjs, getInstitutionParticipation, getSectorSpot, getSectorDetail, getForeignCommodity } = require('./service/akData');
// 买点诊断后端集中化：全局模式状态 / 飞书通知 / 10s 集中推送 / WebSocket 服务
const strategyModeState = require('./service/strategyModeState');
const { notifyBuyPointFeishu } = require('./service/buyPointNotifier');
const buyPointPushService = require('./service/buyPointPushService');
// 卖点诊断后端集中化：与买点共用同一 WebSocket 服务，10s 集中推送 + 后端发飞书
const sellPointPushService = require('./service/sellPointPushService');
// 回测持仓镜像同步：每天首次启动跑「3日涨幅最大&三日情绪-30快进快出」回测，期末未卖持仓自动入持仓管理
const backtestPositionMirror = require('./service/backtestPositionMirror');
// 快进快出「资金净流入阈值动态调节」线上同步（2026-10-21 用户新增）：启动回测后按成交序列设定阈值，
// 持仓管理增删股票后后台重跑回测并重算阈值（见 emoQuickFundGateLive.js）
const emoQuickFundGateLive = require('./service/emoQuickFundGateLive');
// 情绪游资-极致赔率线上服务（2026-11-01 用户要求）：把回测融合策略搬到线上，
// 股票列表分首板起爆 / 二板起爆两组；买点 3s 时间桶、卖点 1min 时间桶，仅在该模式下运行
const washFusionLive = require('./service/washFusionLive');
// 冰点反弹-率先冲击5%线上服务（2026-11-28 用户要求）：买点 1 分钟诊断（9:20-15:05 常驻扫描），
// 卖点为通用卖点 + 低于成本价即卖，按 5 分钟时间桶诊断（sellPointPushService ice_rebound 分支）
const iceReboundLive = require('./service/iceReboundLive');
// 板块集体高潮5%线上服务（2026-12-25 用户要求）：买点 5 分钟桶诊断（9:30-15:05 常驻扫描，10:30 后判高潮），
// 卖点为通用卖点 + 盘中大跌强卖 + 低于成本价即卖 + 被套次日竞价低开 09:50 卖出（sellPointPushService block_climax 分支）
const blockClimaxLive = require('./service/blockClimaxLive');
const { checkFirstBoardWashSellPointDetailed, checkSecondBoardWashSellPointDetailed } = require('./service/firstBoardWashSell');
// 调试面板 MOCK：手动触发买点/卖点命中，走同一推送 + 飞书链路
const debugMock = require('./service/debugMock');
// 盘中情绪共振监测（大盘情绪温度 ≥60 且板块全面高潮/一致加速时 WS 广播）
const emotionResonance = require('./service/emotionResonance');
const wsServer = require('./wsServer');
const marketSurgeAlert = require('./service/marketSurgeAlert');
// 板块高潮监测：每 5 分钟判定一次，新达到高潮时经 WS 推送前端弹窗
const blockClimax = require('./service/blockClimax');
// 每日看盘计划：读取 todayplan.js，固定时间点判定符合/不符合预期并经 WS 推送全局弹窗
const todayPlanMonitor = require('./service/todayPlanMonitor');
const { getThsHotRank } = require('./service/thsHotRank');



// 创建实例
const app = express();

// 设置跨域
app.use(cors({
  origin: '*', // 对所有来源开放跨域访问
  optionsSuccessStatus: 200 // 一些旧浏览器（IE11，各种 SmartTV）在 204 时会窒息
}));

// 解析 JSON 请求体
app.use(express.json({ limit: '10mb' }));

// ==================== 重型诊断接口「旧数据秒回 + 后台刷新」缓存 ====================
// 背景：/top_gainers_by_market、/hot_money_leader_list、/buy_point_checks 内部需要拉取全量
// 自选股 K 线 / 分时（单次计算 1.5~3.5s），页面每次挂载都同步等待会明显卡顿。
// 策略：同一缓存键（含自然日与参数）首次计算后落盘；后续请求毫秒级返回上次结果，
// 同时按最小间隔在后台去重刷新，下一次轮询即拿到新数据；服务重启后从磁盘恢复，依旧秒开。
const API_CACHE_DIR = path.resolve(__dirname, './data/api_cache');
const apiCacheMem = new Map(); // key -> { payload, at, refreshing }
const apiCachePending = new Map(); // key -> Promise（冷启动并发去重，避免同一参数重复计算）
const apiCacheLastPersist = new Map(); // key -> 上次落盘时间（限制落盘频率，避免每轮刷新都写盘）
const API_CACHE_MIN_INTERVAL_MS = 4000;
const API_CACHE_PERSIST_INTERVAL_MS = 30000;

const apiCacheFile = (key) => path.join(API_CACHE_DIR, `${key.replace(/[^\w-]/g, '_')}.json`);

const readApiCacheFromDisk = (key) => {
  try {
    const file = apiCacheFile(key);
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!raw || raw.payload === undefined) return null;
    return { payload: raw.payload, at: Number(raw.at) || 0, refreshing: false };
  } catch (e) {
    return null;
  }
};

const persistApiCache = (key, entry) => {
  try {
    const now = Date.now();
    if (now - (apiCacheLastPersist.get(key) || 0) < API_CACHE_PERSIST_INTERVAL_MS) return;
    apiCacheLastPersist.set(key, now);
    if (!fs.existsSync(API_CACHE_DIR)) fs.mkdirSync(API_CACHE_DIR, { recursive: true });
    fs.promises.writeFile(apiCacheFile(key), JSON.stringify({ at: entry.at, payload: entry.payload }), 'utf-8')
      .catch(() => { });
  } catch (e) {
    // 缓存落盘失败不影响主流程
  }
};

const refreshApiCacheInBackground = (key, compute) => {
  const entry = apiCacheMem.get(key);
  if (!entry || entry.refreshing) return;
  entry.refreshing = true;
  Promise.resolve()
    .then(compute)
    .then((payload) => {
      const fresh = { payload, at: Date.now(), refreshing: false };
      apiCacheMem.set(key, fresh);
      persistApiCache(key, fresh);
    })
    .catch(() => { entry.refreshing = false; });
};

/**
 * 读取缓存结果；无缓存时同步计算一次。
 * force=true 时强制同步重算并更新缓存（前端手动刷新按钮）。
 * 2026-11-14 用户要求更新：取消「收盘后冻结」——force 时任何时段都真正重算，
 * 不再返回收盘时的冻结结果。
 */
const withApiCache = async (key, compute, force = false, minIntervalMs = API_CACHE_MIN_INTERVAL_MS) => {
  let entry = apiCacheMem.get(key);
  if (!entry) {
    entry = readApiCacheFromDisk(key);
    if (entry) apiCacheMem.set(key, entry);
  }
  if (force) {
    const payload = await compute();
    const fresh = { payload, at: Date.now(), refreshing: false };
    apiCacheMem.set(key, fresh);
    persistApiCache(key, fresh);
    return payload;
  }
  if (!entry) {
    // 冷启动并发去重：同一缓存键的多请求（StrictMode 双挂载 / 多标签页）共用一次计算
    if (apiCachePending.has(key)) return apiCachePending.get(key);
    const pending = Promise.resolve()
      .then(compute)
      .then((payload) => {
        const fresh = { payload, at: Date.now(), refreshing: false };
        apiCacheMem.set(key, fresh);
        persistApiCache(key, fresh);
        return payload;
      })
      .finally(() => apiCachePending.delete(key));
    apiCachePending.set(key, pending);
    return pending;
  }
  if (Date.now() - entry.at >= minIntervalMs) refreshApiCacheInBackground(key, compute);
  return entry.payload;
};

// 静态文件服务
app.use('/static', express.static(path.join(__dirname, '../static')));

// 配置 multer 存储
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const staticPath = path.join(__dirname, '../static');
    if (!fs.existsSync(staticPath)) {
      fs.mkdirSync(staticPath, { recursive: true });
    }
    cb(null, staticPath);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = path.extname(file.originalname);
    cb(null, 'market-rhythm-' + uniqueSuffix + ext);
  }
});

const upload = multer({ storage: storage });

// 配置近期操作方案的 multer 存储
const recentOperationStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const staticPath = path.join(__dirname, '../static');
    if (!fs.existsSync(staticPath)) {
      fs.mkdirSync(staticPath, { recursive: true });
    }
    cb(null, staticPath);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = path.extname(file.originalname);
    cb(null, 'recent-operation-' + uniqueSuffix + ext);
  }
});

const recentOperationUpload = multer({ storage: recentOperationStorage });
// 端口
const port = 3000;

const killPortProcess = (port) => {
  try {
    const output = execSync(`lsof -i :${port} -t`).toString().trim();
    if (output) {
      const pids = output.split('\n');
      pids.forEach(pid => {
        execSync(`kill -9 ${pid}`);
        console.log(`已杀掉占用端口 ${port} 的进程: ${pid}`);
      });
      return true;
    }
  } catch (err) {
    return false;
  }
  return false;
};

killPortProcess(port);

// 返回需要告警的数据
app.get('/notice_data', async (req, res) => {
  const unNormalDaPanData = filterUnNormalDaPanData();
  const unNormalStockList = filterUnNormalStockData();
  const topAndBottomBlockData = getTopAndBottomBlockData();
  const allStockData = getAllStockData();
  const jingJiaQiangChouData = await getJingJiaQiangChouData();
  const kaiPanZhuDongData = getKaiPanZhuDongData();
  const kaiPanXiaCuoData = getKaiPanXiaCuoData();
  const openingPrices = getOpeningPrices();
  res.json({
    unNormalDaPanData,
    unNormalStockList,
    topAndBottomBlockData,
    allStockData,
    jingJiaQiangChouData,
    kaiPanZhuDongData,
    kaiPanXiaCuoData,
    openingPrices
  });
});

app.get('/kaipan_high_change_stocks', (req, res) => {
  try {
    const stocks = getKaiPanHighChangeStocks();
    res.json(stocks);
  } catch (error) {
    console.error('获取开盘高涨幅股票失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 返回板块数据
app.get('/block', (req, res) => {
  const blockData = getBlockData();
  res.json(blockData);
});

// 重点板块持久化：GET 读取、POST 整体覆盖或增删
//   - 文件 data/key_blocks.json，不存在时返回默认值（商业航天 / 物理AI）
//   - 注意：__dirname 是 server/src，所以 data 用相对路径 data/key_blocks.json
const KEY_BLOCKS_PATH = path.resolve(__dirname, 'data/key_blocks.json');
const DEFAULT_KEY_BLOCKS = ['商业航天', '物理AI'];

const readKeyBlocks = () => {
  try {
    if (!fs.existsSync(KEY_BLOCKS_PATH)) {
      fs.writeFileSync(KEY_BLOCKS_PATH, JSON.stringify(DEFAULT_KEY_BLOCKS, null, 2), 'utf8');
      return [...DEFAULT_KEY_BLOCKS];
    }
    const raw = fs.readFileSync(KEY_BLOCKS_PATH, 'utf8');
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.filter((n) => typeof n === 'string' && n.trim()) : [];
  } catch (e) {
    console.error('读取重点板块失败:', e.message);
    return [];
  }
};

const writeKeyBlocks = (list) => {
  try {
    fs.writeFileSync(KEY_BLOCKS_PATH, JSON.stringify(list, null, 2), 'utf8');
    return true;
  } catch (e) {
    console.error('写入重点板块失败:', e.message);
    return false;
  }
};

app.get('/api/key_blocks', (req, res) => {
  res.json({ success: true, data: readKeyBlocks() });
});

app.post('/api/key_blocks', (req, res) => {
  try {
    const raw = req.body;
    let list = [];
    if (Array.isArray(raw)) {
      list = raw.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim());
    } else if (raw && typeof raw.action === 'string' && typeof raw.blockName === 'string') {
      const cur = new Set(readKeyBlocks());
      const name = raw.blockName.trim();
      if (raw.action === 'add') cur.add(name);
      else if (raw.action === 'remove') cur.delete(name);
      else if (raw.action === 'toggle') { if (cur.has(name)) cur.delete(name); else cur.add(name); }
      else { res.status(400).json({ success: false, message: 'action 仅支持 add/remove/toggle，或直接传数组覆盖' }); return; }
      list = Array.from(cur);
    } else {
      res.status(400).json({ success: false, message: 'body 需为板块名数组，或 {action,blockName}' });
      return;
    }
    const ok = writeKeyBlocks(list);
    res.json(ok ? { success: true, data: list } : { success: false, message: '写入失败' });
  } catch (e) {
    console.error('保存重点板块失败:', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});

// 指定板块实时涨幅（大盘放量急拉全局弹窗用）：不落盘、无 sleep、全部板块并行，
// 成分股跨板块去重后统一并发拉取，尽量以最快速度返回
app.get('/api/key_blocks_realtime', async (req, res) => {
  try {
    const names = String(req.query.names || '')
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);
    if (names.length === 0) {
      return res.status(400).json({ success: false, message: '缺少 names 参数（逗号分隔的板块名）' });
    }
    const result = await getBlocksRealtimeData(names);
    res.json({
      success: true,
      data: result.blocks,
      historyTime: result.historyTime,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('获取重点板块实时涨幅失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==================== 算力即时异动（大盘题材卡「即时异动」视图） ====================
// 覆盖重点板块中的 11 个算力板块，监控其中总市值 > 300 亿的成分股：
// 即时异动幅度 = 当前涨幅 - 开盘涨幅，差值 >= 1% 视为异动，按差值从高到低排序，分为国产/海外算力两组。
// 数据源：腾讯批量实时行情（~ 分隔字段：3=最新价、4=昨收、5=今开、32=涨跌%、45=总市值(亿)），
// 单次批量请求即拿到涨幅/开盘价/市值，无需逐股估值接口，可支撑前端 1 分钟轮询与手动实时刷新。
const MOVEMENT_GROUP_DEFS = [
  { key: 'domestic', label: '国产算力', blocks: ['华为', '国产超节点', '半导体'] },
  { key: 'overseas', label: '海外算力', blocks: ['MPO', 'pcb', '光纤', 'CCL', '光通信', '电子布', '铜箔', '先进封装'] },
];
const MOVEMENT_MIN_MARKET_CAP_YI = 300; // 总市值下限（亿元）
const MOVEMENT_MIN_DIFF_PCT = 1;        // 涨幅 - 开盘涨幅 的最小差值（%）

// 腾讯批量实时行情：返回 Map<带前缀代码, { name, price, prevClose, open, changePct, marketCapYi }>
const MOVEMENT_QUOTE_BATCH = 60;
const fetchTencentMovementQuotes = async (codes = []) => {
  const result = new Map();
  const uniqueCodes = Array.from(new Set((codes || []).filter(Boolean)));
  const batches = [];
  for (let i = 0; i < uniqueCodes.length; i += MOVEMENT_QUOTE_BATCH) {
    batches.push(uniqueCodes.slice(i, i + MOVEMENT_QUOTE_BATCH));
  }
  await Promise.allSettled(batches.map(async (batch) => {
    const query = batch.map((c) => (/^(sh|sz|bj)/i.test(c) ? c : (/^6/.test(c) ? `sh${c}` : `sz${c}`))).join(',');
    const resp = await axios.get(`https://qt.gtimg.cn/q=${query}`, {
      timeout: 5000,
      responseType: 'arraybuffer',
      headers: { Referer: 'https://gu.qq.com/' },
    });
    const text = Buffer.from(resp.data).toString('latin1');
    const re = /v_(?:sh|sz|bj)(\d{6,})="([^"]*)"/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const fields = m[2].split('~');
      const num = (idx) => {
        const v = Number(fields[idx]);
        return Number.isFinite(v) ? v : null;
      };
      const price = num(3);
      if (!(price > 0)) continue; // 停牌 / 无行情
      // 注意：腾讯接口名称为 GBK 编码，latin1 解码会乱码，这里不取名称字段（fields[1]），由板块配置提供
      result.set(m[1], {
        price,
        prevClose: num(4),
        open: num(5),
        changePct: num(32),
        marketCapYi: num(45), // 总市值（亿元）
      });
    }
  }));
  return result;
};

const buildBlockMovement = async () => {
  // 1) 从板块配置里取各组监控的成分股（组内跨板块按代码去重）
  const blockCodeList = getBlocksConfig();
  const groups = MOVEMENT_GROUP_DEFS.map((def) => {
    const seen = new Set();
    const stocks = [];
    for (const item of blockCodeList) {
      if (!def.blocks.includes(item.blockName)) continue;
      if (!item.code || item.code === '__block_placeholder__' || seen.has(item.code)) continue;
      seen.add(item.code);
      stocks.push({ code: item.code, name: item.name, blockName: item.blockName });
    }
    return { ...def, stocks };
  });

  // 2) 批量拉取实时行情
  const allCodes = Array.from(new Set(groups.flatMap((g) => g.stocks.map((s) => s.code))));
  const quoteMap = await fetchTencentMovementQuotes(allCodes);

  // 3) 过滤总市值 + 计算开盘涨幅与差值 + 排序
  const result = groups.map((def) => ({
    key: def.key,
    label: def.label,
    blocks: def.blocks,
    monitoredCount: def.stocks.length,
    stocks: def.stocks
      .map((s) => {
        const pureCode = String(s.code).replace(/^[a-zA-Z]+/, '');
        const q = quoteMap.get(pureCode);
        if (!q) return null;
        const openChange = (q.open > 0 && q.prevClose > 0)
          ? Number((((q.open - q.prevClose) / q.prevClose) * 100).toFixed(2))
          : null;
        if (openChange == null) return null;
        const change = Number.isFinite(q.changePct) ? q.changePct : null;
        if (change == null) return null;
        return {
          code: s.code,
          name: s.name,
          blockName: s.blockName,
          change,
          openChange,
          diff: Number((change - openChange).toFixed(2)),
          marketCapYi: q.marketCapYi,
        };
      })
      .filter(Boolean)
      .filter((s) => s.marketCapYi != null && s.marketCapYi > MOVEMENT_MIN_MARKET_CAP_YI)
      .filter((s) => s.diff >= MOVEMENT_MIN_DIFF_PCT)
      .sort((a, b) => b.diff - a.diff),
  }));

  return {
    success: true,
    updatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
    minMarketCapYi: MOVEMENT_MIN_MARKET_CAP_YI,
    minDiffPct: MOVEMENT_MIN_DIFF_PCT,
    groups: result,
  };
};

// 即时异动独立数据源：由前端按与「板块涨跌幅前十」相同的频率（10s）轮询本接口，自行批量取行情计算，
// 不复用自选股全量监控的数据，也不与其共用请求
app.get('/api/block_movement', async (req, res) => {
  try {
    res.json(await buildBlockMovement());
  } catch (error) {
    console.error('获取算力即时异动失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==================== 盯盘页自动跳转专注交易设置 ====================
// 持久化到 data/dingpan_settings.json：{ stayLimitMinutes: 1 }
// 盯盘页在交易时段停留超过 stayLimitMinutes 分钟后自动跳转 /opening_battle；
// 前端在 debug 面板修改该值，存后端不落前端
const DINGPAN_SETTINGS_PATH = path.resolve(__dirname, 'data/dingpan_settings.json');
const DEFAULT_DINGPAN_STAY_LIMIT_MIN = 1;

const readDingpanSettings = () => {
  try {
    if (!fs.existsSync(DINGPAN_SETTINGS_PATH)) {
      const defaults = { stayLimitMinutes: DEFAULT_DINGPAN_STAY_LIMIT_MIN };
      fs.writeFileSync(DINGPAN_SETTINGS_PATH, JSON.stringify(defaults, null, 2), 'utf8');
      return defaults;
    }
    const obj = JSON.parse(fs.readFileSync(DINGPAN_SETTINGS_PATH, 'utf8') || '{}');
    const n = Number(obj.stayLimitMinutes);
    return { stayLimitMinutes: Number.isFinite(n) && n > 0 ? n : DEFAULT_DINGPAN_STAY_LIMIT_MIN };
  } catch (e) {
    console.error('读取盯盘页跳转设置失败:', e.message);
    return { stayLimitMinutes: DEFAULT_DINGPAN_STAY_LIMIT_MIN };
  }
};

app.get('/api/dingpan_settings', (req, res) => {
  res.json({ success: true, data: readDingpanSettings() });
});

app.post('/api/dingpan_settings', (req, res) => {
  try {
    const n = Number(req.body?.stayLimitMinutes);
    if (!Number.isFinite(n) || n <= 0 || n > 120) {
      res.status(400).json({ success: false, message: 'stayLimitMinutes 需为 1 ~ 120 的分钟数' });
      return;
    }
    fs.writeFileSync(DINGPAN_SETTINGS_PATH, JSON.stringify({ stayLimitMinutes: n }, null, 2), 'utf8');
    res.json({ success: true, data: { stayLimitMinutes: n } });
  } catch (e) {
    console.error('保存盯盘页跳转设置失败:', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});

// 板块近 N 个交易日数据：板块每日平均涨跌幅（默认 20 个交易日）
app.get('/block_avg_change_history', async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 20, 1), 60);
    res.json(await getBlockAvgChangeHistory(days));
  } catch (error) {
    console.error('获取板块历史数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 强制刷新板块数据（同步等待完成）；传 blockName 时仅刷新该板块
app.post('/api/block/refresh', async (req, res) => {
  try {
    const { blockName } = req.body || {};
    const result = await refreshBlockData(blockName || null);
    if (result.success) {
      res.json(result);
    } else {
      res.status(500).json(result);
    }
  } catch (error) {
    console.error('刷新板块数据失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/stock_data', async (req, res) => {
  const code = req.query.code;
  const limit = Number(req.query.limit) || 100;
  const stockData = await getSingleStockData(code, limit);
  res.json(stockData);
});

// 获取单个股票估值信息（总市值/流通市值/市盈率，市盈率为 null 表示亏损）
app.get('/stock_valuation', async (req, res) => {
  const code = req.query.code;
  if (!code) {
    return res.status(400).json({ success: false, message: '缺少 code 参数' });
  }
  const result = await getStockValuation(code);
  res.json(result);
});

// 返回单个股票分时数据
app.get('/get_stock_tline', async (req, res) => {
  const code = req.query.code;
  const tline = await getSingleStockTlineData(code);
  const monitorStocks = getMonitorStocks();
  const monitorStock = monitorStocks.find(s => s.code === code);
  let stockName = monitorStock?.name || code;
  try {
    const stockData = JSON.parse(fs.readFileSync(path.resolve(__dirname, './data/stockData.json'), 'utf-8'));
    if (!monitorStock?.name && stockData[code]?.stockName) {
      stockName = stockData[code].stockName;
    }
  } catch (e) {
    // stockData.json 暂不存在时回退到 monitorStocks 名称或代码
  }
  res.json({ ...tline, stockName, line: tline?.line || [] });
});

// 批量返回多个股票分时数据（叠加分时一次请求拉取全部股票，避免前端并发 N 个请求）
// codes: 逗号分隔的股票代码，如 ?codes=sh600000,sz000001
app.get('/get_stocks_tline', async (req, res) => {
  const codes = String(req.query.codes || '')
    .split(',')
    .map(c => c.trim())
    .filter(Boolean);
  if (!codes.length) {
    return res.status(400).json({ success: false, message: '缺少 codes 参数' });
  }
  const uniqueCodes = Array.from(new Set(codes));
  // 名称来源在批量请求中只读取一次，避免每只股票都读一遍 stockData.json
  const monitorStockMap = new Map(getMonitorStocks().map(s => [s.code, s]));
  let stockData = {};
  try {
    stockData = JSON.parse(fs.readFileSync(path.resolve(__dirname, './data/stockData.json'), 'utf-8'));
  } catch (e) {
    // stockData.json 暂不存在时回退到 monitorStocks 名称或代码
  }
  const resolveStockName = (code) => {
    const monitorStock = monitorStockMap.get(code);
    if (monitorStock?.name) return monitorStock.name;
    return stockData[code]?.stockName || code;
  };
  // 收盘后（含非交易日）分时数据已定型，改走按日期读取的本地缓存（内存 → 按日捆绑 → 本地分时文件），
  // 避免每次打开页面/手动刷新都向外部行情源重新拉取全量分时；盘中仍走实时行情接口。
  const now = new Date();
  const currentMinuteOfDay = now.getHours() * 60 + now.getMinutes();
  let cachedTradeDateNum = null;
  if (!isTradingDay(now) || currentMinuteOfDay >= 15 * 60) {
    const targetDate = isTradingDay(now) ? now : getPrevTradingDay(now);
    cachedTradeDateNum = parseInt(timestampToDateStr(targetDate.getTime()), 10);
  }
  // 并行拉取，单只失败不影响其他股票
  const entries = await Promise.all(uniqueCodes.map(async (code) => {
    try {
      let tline = null;
      if (cachedTradeDateNum) {
        tline = await getSingleStockTlineDataByDate(code, cachedTradeDateNum);
      }
      // 缓存缺失/不完整时回退实时接口（如新增自选股当日尚未落盘）
      if (!tline || !tline.line || tline.line.length === 0) {
        tline = await getSingleStockTlineData(code);
      }
      return [code, { ...(tline || {}), stockName: resolveStockName(code), line: tline?.line || [] }];
    } catch (error) {
      console.error(`获取股票 ${code} 分时数据失败:`, error.message);
      return [code, { stockName: resolveStockName(code), line: [] }];
    }
  }));
  // 抗分歧实时分数在同一次响应中一并返回，前端无需再发第二个请求
  const lineData = Object.fromEntries(entries);
  const resilience = calculateRealtimeResilienceBatch({
    stocks: uniqueCodes.map(code => ({
      code,
      stockName: lineData[code]?.stockName || code,
      line: lineData[code]?.line || [],
    })),
    indexLines: {
      sh000688: lineData.sh000688?.line || [],
      sz399006: lineData.sz399006?.line || [],
    },
  });
  res.json({ success: true, data: lineData, resilience });
});

// 返回所有个股数据（已按涨幅从高到低排序）
app.get('/get_all_stock_data', (req, res) => {
  const allStockData = getAllStockData();
  res.json(allStockData);
});

// 全量自选股「个股主动」实时涨幅监控：
// 返回每只自选股的当前涨幅与相较 1 分钟前的涨幅拉升差值，按 1 分钟拉升差值从高到低返回
app.get('/api/active_stock_ranking', async (req, res) => {
  try {
    const result = await getActiveStockRanking({ refresh: String(req.query.refresh || '') === '1' });
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('计算个股主动实时涨幅监控失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/stock_tline_data', async (req, res) => {
  const code = req.query.code;
  const date = req.query.date;
  let stockTlineData;
  if (date) {
    stockTlineData = await getSingleStockTlineDataByDate(code, parseInt(date, 10));
  } else {
    stockTlineData = await getSingleStockTlineData(code);
  }
  let stockName = null;
  try {
    const monitorStocks = getMonitorStocks();
    const monitorStock = monitorStocks.find(s => s.code === code);
    stockName = monitorStock?.name || null;
    if (!stockName) {
      const stockData = JSON.parse(fs.readFileSync(path.resolve(__dirname, './data/stockData.json'), 'utf-8'));
      stockName = stockData[code]?.stockName || null;
    }
  } catch (e) {
    // stockData.json 暂不存在时忽略
  }
  res.json({ ...(stockTlineData || {}), stockName, line: stockTlineData?.line || [] });
});

// 个股历史分析：区间内日K（含 MA3/MA5/MA10）+ 每日差劲分 / 强度分
app.get('/stock_history_analysis', async (req, res) => {
  try {
    const { code, startDate, endDate } = req.query;
    const result = await analyzeStockHistory(code, startDate, endDate);
    if (!result.success) return res.status(400).json(result);
    return res.json(result);
  } catch (error) {
    console.error('个股历史分析失败:', error);
    return res.status(500).json({ success: false, message: error.message || '分析失败' });
  }
});

app.get('/technical_diagnosis', async (req, res) => {
  try {
    const forceRefresh = String(req.query.forceRefresh || '') === '1';
    const result = await getTechnicalDiagnosis(forceRefresh);
    if (!result.success) {
      return res.status(500).json(result);
    }
    return res.json(result);
  } catch (error) {
    console.error('获取技术诊断失败:', error);
    return res.status(500).json({
      success: false,
      message: error.message || '获取技术诊断失败',
    });
  }
});

app.get('/ma_slope_diagnosis', async (req, res) => {
  try {
    const forceRefresh = String(req.query.forceRefresh || '') === '1';
    const result = await getMaSlopeDiagnosis(forceRefresh);
    if (!result.success) {
      return res.status(500).json(result);
    }
    return res.json(result);
  } catch (error) {
    console.error('获取均线斜率诊断失败:', error);
    return res.status(500).json({
      success: false,
      message: error.message || '获取均线斜率诊断失败',
    });
  }
});

app.get('/dapan_data', async (req, res) => {
  const dapanData = await getAllDaPanData();
  res.json(dapanData);
});

app.get('/jingjia_data', async (req, res) => {
  const jingJiaQiangChouData = await getJingJiaQiangChouData();
  res.json(jingJiaQiangChouData);
});

app.get('/kaipan_xiacuo_data', async (req, res) => {
  const kaiPanXiaCuoData = getKaiPanXiaCuoData();
  res.json(kaiPanXiaCuoData);
});

app.get('/rihan_data', (req, res) => {
  const rihanData = getRiHanData();
  res.json(rihanData);
});

app.post('/refresh_rihan_data', async (req, res) => {
  try {
    const result = await refreshRiHanData();
    res.json({ success: true, data: result });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
});

// 美股暗盘（永续）监控快照（2026-12-16 用户新增）：20 只美股的前一日收盘 / 夜盘 / 永续
//   三个价格与三个涨幅，数据源 coinglass；refresh=1 绕过 15s TTL 缓存强制重拉
app.get('/us_perp_dark_snapshot', async (req, res) => {
  try {
    const refresh = req.query?.refresh === '1' || req.query?.refresh === 'true';
    const data = await getUsPerpDarkSnapshot(refresh);
    res.json(data);
  } catch (error) {
    console.error('获取美股暗盘快照失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

app.get('/amount_history', async (req, res) => {
  const amountHistory = await getAmountHistory();
  res.json(amountHistory);
});

// 返回每日收盘后的主力资金与成交量历史记录
app.get('/amount_day_history', (req, res) => {
  const amountDayHistory = getAmountDayHistory();
  res.json(amountDayHistory);
});

// 手动触发记录当日收盘数据
app.post('/update_amount_day_history', (req, res) => {
  try {
    const record = updateAmountDayHistory();
    res.json({ message: '更新成功', data: record });
  } catch (error) {
    console.error('更新每日成交量历史失败:', error);
    res.status(500).json({ message: error.message || '更新失败' });
  }
});

// 主力资金与成交量监控报警
app.get('/monitor_alarms', (req, res) => {
  try {
    const alarms = getMonitorAlarms();
    res.json(alarms);
  } catch (error) {
    console.error('获取监控报警失败:', error);
    res.status(500).json({ message: error.message || '获取监控报警失败' });
  }
});

// 标记某条监控报警为已读
app.post('/monitor_alarms/read', (req, res) => {
  try {
    const { id } = req.body;
    if (!id) {
      return res.status(400).json({ message: '缺少 id 参数' });
    }
    const success = markAlarmRead(id);
    res.json({ message: success ? '已标记为已读' : '未找到对应报警', success });
  } catch (error) {
    console.error('标记报警已读失败:', error);
    res.status(500).json({ message: error.message || '标记已读失败' });
  }
});

// 标记所有监控报警为已读
app.post('/monitor_alarms/read_all', (req, res) => {
  try {
    const success = markAllAlarmsRead();
    res.json({ message: success ? '已全部标记为已读' : '没有未读报警', success });
  } catch (error) {
    console.error('全部标记已读失败:', error);
    res.status(500).json({ message: error.message || '全部标记已读失败' });
  }
});

// 当日 10 分钟监控快照：最新在前分页返回
app.get('/monitor_snapshots', (req, res) => {
  try {
    const { limit, offset, date } = req.query;
    res.json(monitorSnapshot.getSnapshots({ limit, offset, date }));
  } catch (error) {
    console.error('获取监控快照失败:', error);
    res.status(500).json({ message: error.message || '获取监控快照失败' });
  }
});

// 调试面板：模拟一条监控快照并经 WS 推送前端弹卡（不写入当日缓存）
app.post('/debug/mock_monitor_snapshot', (req, res) => {
  try {
    const data = monitorSnapshot.runMock();
    res.json({ success: true, data });
  } catch (error) {
    console.error('模拟监控快照失败:', error);
    res.status(500).json({ success: false, error: error.message || '模拟监控快照失败' });
  }
});

// 返回机构研报数据
app.get('/get_jigou_reports', (req, res) => {
  try {
    const data = getJigouReportsData();
    res.json(data);
  } catch (error) {
    console.error('获取机构研报失败:', error);
    res.status(500).json({ message: error.message || '获取机构研报失败' });
  }
});

// 手动触发刷新机构研报（触发 puppeteer 重新抓取知识星球）
app.post('/refresh_jigou_reports', async (req, res) => {
  try {
    const data = await refreshJigouReports();
    res.json(data);
  } catch (error) {
    console.error('手动刷新机构研报失败:', error);
    res.status(500).json({ message: error.message || '刷新失败' });
  }
});

// 获取机构研报中尚未查看的新增列表（供前端菜单徽标轮询）
app.get('/get_jigou_reports_new', (req, res) => {
  try {
    const data = getPendingNewReports();
    res.json(data);
  } catch (error) {
    console.error('获取新增研报失败:', error);
    res.status(500).json({ message: error.message || '获取新增研报失败' });
  }
});

// 用户打开机构研报页面后确认查看，清空待查看的新增列表
app.post('/ack_jigou_reports_new', (req, res) => {
  try {
    const success = acknowledgeNewReports();
    res.json({ success, message: success ? '已确认' : '确认失败' });
  } catch (error) {
    console.error('确认新增研报失败:', error);
    res.status(500).json({ message: error.message || '确认失败' });
  }
});

// 返回所有日期的情绪数据
app.get('/emotion_data', async (req, res) => {
  const emotionData = await getAllEmotionData();
  const indexKlineData = await getAllIndexKlineData();
  const techIndexData = await getAllTechIndexData();
  res.json({
    emotionData,
    indexKlineData,
    techIndexData
  });
});

// 赚钱效应：每日重点板块涨幅前三（成分股 >= 3）板块成分股次日上涨占比（%）
// 存量结果落盘 data/money_effect.json 永不重算，此处只增量补齐缺失日期后返回
app.get('/money_effect', async (req, res) => {
  try {
    const summary = await refreshMoneyEffect();
    const data = getMoneyEffectData();
    res.json({ data, summary });
  } catch (error) {
    console.error('获取赚钱效应数据失败:', error);
    res.status(500).json({ message: error.message || '获取赚钱效应数据失败' });
  }
});

// 更新当日最新的情绪数据
app.post('/update_emotion_data', async (req, res) => {
  const data = await updateCurrentTechIndexData();
  // 同步写入分时数据（用于手动刷新，与轮询服务互相覆盖以最新为准）
  try {
    await forceRecordTechEmotionIntraday(data);
  } catch (e) {
    console.error('手动刷新写入分时数据失败:', e.message);
  }
  res.json({ message: '情绪数据更新成功', data });
});

// 获取最新科技情绪指数（读取离线数据）
app.get('/latest_tech_emotion', (req, res) => {
  try {
    const value = getLatestTechEmotion();
    res.json({ value });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 获取科技情绪指数历史日序列（按日期升序，供悬浮窗周期判定与近 60 日折线图使用）
app.get('/tech_emotion_daily_history', (req, res) => {
  try {
    const list = getAllTechIndexData()
      .filter(item => item && item.date != null && item.changeSumResult != null && !Number.isNaN(Number(item.changeSumResult)))
      .map(item => ({ date: String(item.date), changeSumResult: Number(item.changeSumResult) }))
      .sort((a, b) => a.date.localeCompare(b.date));
    res.json({ data: list });
  } catch (error) {
    res.status(500).json({ message: error.message || '获取科技情绪历史失败' });
  }
});

// 获取指数K线数据（创业板和科创板）
app.get('/get_index_kline_data', async (req, res) => {
  try {
    const indexKlineData = await getAllIndexKlineData();
    res.json(indexKlineData);
  } catch (error) {
    console.error('获取指数K线数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 获取当日科技情绪分时数据
app.get('/tech_emotion_intraday', (req, res) => {
  const data = getTechEmotionIntraday();
  res.json(data);
});

// 获取最近5日科技情绪分时数据（含当日实时合并）
app.get('/tech_emotion_intraday_5day', (req, res) => {
  const data = getTechEmotionIntraday5Day();
  res.json(data);
});

// 科技情绪指数预判（techEmotionPredict：竞价/盘中/次日自动分流；弹窗每次打开实时计算）
app.get('/tech_emotion_predict', async (req, res) => {
  try {
    const { predictToday } = require('./service/techEmotionPredict');
    const now = new Date();
    const tradeDate = Number(dayjs(now).format('YYYYMMDD'));

    // 拉取双创当日分时构造盘中特征（无缓存实时拉；失败降级为先验模型）
    let intraday = null;
    let todaySynth = null;
    try {
      const buildQuote = (tline) => {
        if (!tline || !Array.isArray(tline.line) || tline.line.length === 0 || !tline.preclose_px) return null;
        const prices = tline.line.map(p => p.last_px).filter(p => typeof p === 'number');
        if (!prices.length) return null;
        return {
          preclosePx: tline.preclose_px,
          openPx: prices[0],
          currentPx: prices[prices.length - 1],
          lowPx: Math.min(...prices),
          highPx: Math.max(...prices),
        };
      };
      const [cbTline, kcTline] = await Promise.all([
        getSingleStockTlineDataByDate('sz399006', tradeDate, { noCache: true }),
        getSingleStockTlineDataByDate('sh000688', tradeDate, { noCache: true }),
      ]);
      const chuangye = buildQuote(cbTline);
      const kechuang = buildQuote(kcTline);
      if (chuangye && kechuang) intraday = { chuangye, kechuang };
      // 今日双创等权实时分时（供「最可能走势预演」拼接今日已走部分）
      const toSynthPts = (tline) => (tline && Array.isArray(tline.line) && tline.preclose_px)
        ? tline.line
          .filter((p) => typeof p.last_px === 'number' && Number(p.minute) >= 930)
          .map((p) => [Number(p.minute), (p.last_px / tline.preclose_px - 1) * 100])
        : null;
      const cbPts = toSynthPts(cbTline);
      const kcPts = toSynthPts(kcTline);
      if (cbPts && kcPts) {
        const kcMap = new Map(kcPts);
        const synth = cbPts
          .filter(([m]) => kcMap.has(m))
          .map(([m, v]) => [m, (v + kcMap.get(m)) / 2]);
        if (synth.length >= 2) todaySynth = synth;
      }
    } catch (e) {
      console.error('预判拉取双创分时失败，降级先验模型:', e.message);
    }

    // 当日已记录科技情绪分时（盘中偏差修正用）
    let todayEmoIntraday = null;
    try {
      const emoIntraday = getTechEmotionIntraday();
      const list = emoIntraday && emoIntraday.data ? (emoIntraday.data[String(tradeDate)] || emoIntraday.data[tradeDate]) : null;
      if (Array.isArray(list) && list.length > 0) todayEmoIntraday = list;
    } catch (e) { /* 缺失不影响主流程 */ }

    // 当日实时情绪 + 重点板块涨幅（供盘中模型/条件对照使用）
    // 2026-12-28 修复：此前在此 await loadTrainingCampData(当日) 全量重建训练营数据——
    // 当日数据不读缓存，会重拉 143 只自选股 + 板块成分股分时（交易时段缓存被跳过，竞价/开盘阶段
    // 多数数据源尚无当日分时还会反复兜底超时），单次耗时 1-3 分钟，导致本接口长时间不返回、
    // 弹窗一直停在「预测计算中…」。改为直接读后台轮询已落盘的两个轻量数据源（毫秒级）：
    //   ① block_data_change_time.json（pollBlockHistory 每分钟写入的全板块 avgChange，与训练营 blockRanking 同源）
    //   ② tech_emotion_intraday（当日科技情绪分时，取最新值作为实时情绪 emoT）
    let live = null;
    if (isTradingDay(now)) {
      try {
        const hhmm = dayjs(now).format('HHmm');
        const prev10Hhmm = dayjs(now).subtract(10, 'minute').format('HHmm');
        const emoList = Array.isArray(todayEmoIntraday) ? todayEmoIntraday : [];
        const emoAt = (target) => {
          let val = null;
          for (const p of emoList) {
            const t = String(p.time || '').replace(':', '').slice(0, 4);
            if (/^\d{4}$/.test(t) && t <= target && p.value != null && Number.isFinite(Number(p.value))) {
              val = Number(p.value);
            }
          }
          return val;
        };
        const frames = (getBlockHistory() || [])
          .map((f) => ({ hhmm: String(f?.time || '').replace(':', '').slice(0, 4), blockData: f?.blockData }))
          .filter((f) => /^\d{4}$/.test(f.hhmm) && Array.isArray(f.blockData) && f.blockData.length > 0)
          .sort((a, b) => a.hhmm.localeCompare(b.hhmm));
        const toBlocks = (frame) => Object.fromEntries((frame?.blockData || [])
          .filter((x) => x && typeof x.avgChange === 'number' && Number.isFinite(x.avgChange))
          .map((x) => [x.blockName, x.avgChange]));
        let curFrame = null;
        for (const f of frames) {
          if (f.hhmm <= hhmm) curFrame = f;
        }
        const blocks = toBlocks(curFrame);
        if (Object.keys(blocks).length > 0) {
          // 开盘（09:30 桶）板块状态：取 09:30 前后 5 分钟内最近的一帧
          let openFrame = null;
          let bestDiff = Infinity;
          for (const f of frames) {
            const diff = Math.abs(Number(f.hhmm) - 930);
            if (diff <= 5 && diff < bestDiff) { bestDiff = diff; openFrame = f; }
          }
          live = {
            emoT: emoAt(hhmm),
            blocks,
            openBlocks: openFrame ? toBlocks(openFrame) : null,
            emoOpen: emoAt('0930'),
            emoPrev10: emoAt(prev10Hhmm),
          };
        }
      } catch (e) {
        console.error('预判拉取当日板块/情绪数据失败，降级为指数模型:', e.message);
      }
    }

    const result = predictToday({
      now,
      intraday,
      todaySynth,
      todayEmoIntraday,
      live,
      // 非交易日强制次日预判模式（盘中模式拿不到当日分时，语义也不对）
      forceMode: isTradingDay(now) ? undefined : 'afterClose',
    });
    res.json(result);
  } catch (error) {
    console.error('科技情绪预判失败:', error);
    res.status(500).json({ message: error.message || '预判失败' });
  }
});

// 情绪预判「参考日」详情：该交易日双创分时 + 日 K（本地 100 日行情文件，标注该日 K 线）
app.get('/tech_emotion_predict_day', (req, res) => {
  try {
    const { getDayDetail } = require('./service/techEmotionPredict');
    res.json(getDayDetail(req.query.date));
  } catch (error) {
    console.error('获取预判参考日详情失败:', error);
    res.status(500).json({ message: error.message || '获取参考日详情失败' });
  }
});

// 标记最新科技情绪指数为冰点（分时轮询发现 <= -39 时调用）
app.post('/mark_tech_index_ice', (req, res) => {
  try {
    const result = markTechIndexIce();
    res.json({ success: true, marked: result });
  } catch (error) {
    console.error('标记冰点失败:', error);
    res.status(500).json({ success: false, message: error.message || '标记失败' });
  }
});

// 连板情绪序列：全部连板快照的每日情绪摘要（按日期升序，供连板情绪折线图使用）
app.get('/lianban_sentiment_series', (req, res) => {
  try {
    res.json(getLianbanSentimentSeries());
  } catch (error) {
    console.error('获取连板情绪序列失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 当日实时连板快照：每次请求都触发同花顺+财联社抓取（内部 60s 去重）
let lianbanRealtimeCache = { ts: 0, data: null };
let lianbanRealtimeJob = null;
const LIANBAN_REALTIME_TTL = 60 * 1000;

const fetchLianbanRealtime = async () => {
  const { buildTodaySnapshot } = require('./service/emotionCycleRealtime');
  // buildTodaySnapshot 内部已判断非交易日 / 无涨停池数据时返回 null
  return buildTodaySnapshot();
};

// 连板单日完整数据（含题材与涨停个股），供连板情绪悬浮展示当日及前四日题材使用
// realtime=1 且请求当日时，返回同花顺+财联社实时快照，60s 内复用结果避免重复抓取
app.get('/lianban_day', async (req, res) => {
  try {
    const date = String(req.query.date || '').replace(/\D/g, '');
    const realtime = String(req.query.realtime || '') === '1';
    const dayjs = require('dayjs');
    const todayYmd = dayjs().format('YYYYMMDD');

    if (realtime && date === todayYmd) {
      if (lianbanRealtimeCache.data && Date.now() - lianbanRealtimeCache.ts < LIANBAN_REALTIME_TTL) {
        return res.json(lianbanRealtimeCache.data);
      }
      if (!lianbanRealtimeJob) {
        lianbanRealtimeJob = fetchLianbanRealtime()
          .then((data) => {
            lianbanRealtimeCache = { ts: Date.now(), data };
            return data;
          })
          .finally(() => {
            lianbanRealtimeJob = null;
          });
      }
      return res.json(await lianbanRealtimeJob);
    }

    res.json(date ? getLianbanDayData(date) : null);
  } catch (error) {
    console.error('获取连板单日数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 刷新时间范围内的连板快照：已存在对应日期缓存文件的跳过（force=true 时强制覆盖重刷），缺失的重新抓取并写入缓存文件
app.post('/refresh_lianban_snapshot', async (req, res) => {
  try {
    const start = String(req.body?.start || '').replace(/\D/g, '');
    const end = String(req.body?.end || '').replace(/\D/g, '');
    if (!/^\d{8}$/.test(start) || !/^\d{8}$/.test(end)) {
      return res.status(400).json({ success: false, message: '请提供有效的开始/结束日期（YYYYMMDD）' });
    }
    const result = await refreshLianbanRange(start, end, { force: req.body?.force === true });
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('刷新连板快照失败:', error);
    res.status(500).json({ success: false, message: error.message || '刷新失败' });
  }
});

// 实时四维立体结果缓存：同花顺 + 财联社并行取数（目标 10s 内完成），
// 60 秒内重复打开弹窗直接复用结果，并合并并发请求避免重复抓取
let siweiRealtimeCache = { ts: 0, data: null };
let siweiRealtimeJob = null;
const SIWEI_REALTIME_TTL = 60 * 1000;

const refreshSiweiRealtime = async () => {
  const { runAndSaveIntradayPoint } = require('./service/blockVolumeRatio');
  const { buildTodaySnapshot } = require('./service/emotionCycleRealtime');
  const [todaySnapshot] = await Promise.all([
    buildTodaySnapshot().catch((e) => {
      console.warn('[siweiLiti] 同花顺+财联社实时快照刷新失败:', e.message);
      return null;
    }),
    runAndSaveIntradayPoint().catch((e) => console.warn('[siweiLiti] 实时板块成交量占比刷新失败:', e.message)),
  ]);
  const data = await getSiweiLitiAnalysis({ force: true, todayOverride: todaySnapshot });
  return { ...data, realtime: true };
};

// 复盘页「四维立体」：最近 10 个交易日主线/支线 + 龙头/中军 + 三线情绪周期
// realtime=1：同花顺（7 成）+ 财联社（3 成）并行拉取当日涨停/情绪数据生成实时快照，
// 同时刷新板块成交量占比实时分时点，最后强制重算情绪周期
app.get('/siwei_liti_analysis', async (req, res) => {
  try {
    const realtime = String(req.query.realtime || '') === '1';
    const cycleDays = req.query.cycleDays !== undefined ? Number(req.query.cycleDays) : undefined;
    const emotionDays = req.query.emotionDays !== undefined ? Number(req.query.emotionDays) : undefined;
    // endDate：截止交易日（YYYYMMDD），页面「截止日期」选择器用，所有窗口裁剪到该日
    const endDate = /^\d{8}$/.test(String(req.query.endDate || '')) ? String(req.query.endDate) : undefined;
    if (realtime) {
      if (siweiRealtimeCache.data && Date.now() - siweiRealtimeCache.ts < SIWEI_REALTIME_TTL) {
        return res.json(siweiRealtimeCache.data);
      }
      if (!siweiRealtimeJob) {
        siweiRealtimeJob = refreshSiweiRealtime()
          .then((data) => {
            siweiRealtimeCache = { ts: Date.now(), data };
            return data;
          })
          .finally(() => {
            siweiRealtimeJob = null;
          });
      }
      return res.json(await siweiRealtimeJob);
    }
    res.json(await getSiweiLitiAnalysis({ cycleDays, emotionDays, endDate }));
  } catch (error) {
    console.error('获取四维立体分析失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 盘中情绪共振即时检查：block_amount_poll 每 5 分钟调用一次，走与情绪周期按钮一致的实时快照链路
app.post('/emotion_resonance/check', async (req, res) => {
  try {
    const result = await emotionResonance.checkEmotionResonance();
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('即时情绪周期共振检查失败:', error);
    res.status(500).json({ success: false, message: error.message || '检查失败' });
  }
});

// 四维立体页面选择记忆：板块情绪周期的已选题材 + 板块成交&资金日线的已选板块 + 板块股票展示的板块
// 存服务端文件，换浏览器/清缓存后仍能恢复
// stockThemeKeys 为 null 表示从未设置过（前端按默认板块初始化），空数组表示用户显式清空
const SIWEI_SELECTION_FILE = path.join(__dirname, 'data/siwei_liti_selection.json');
app.get('/siwei_liti_selection', (req, res) => {
  try {
    if (!fs.existsSync(SIWEI_SELECTION_FILE)) {
      return res.json({ themeKeys: [], sectorCats: [], stockThemeKeys: null });
    }
    const data = JSON.parse(fs.readFileSync(SIWEI_SELECTION_FILE, 'utf-8') || '{}');
    res.json({
      themeKeys: Array.isArray(data.themeKeys) ? data.themeKeys.filter((v) => typeof v === 'string') : [],
      sectorCats: Array.isArray(data.sectorCats) ? data.sectorCats.filter((v) => typeof v === 'string') : [],
      stockThemeKeys: Array.isArray(data.stockThemeKeys)
        ? data.stockThemeKeys.filter((v) => typeof v === 'string')
        : null,
    });
  } catch (error) {
    console.error('读取四维立体选择记忆失败:', error);
    res.status(500).json({ message: error.message || '读取失败' });
  }
});
app.post('/siwei_liti_selection', (req, res) => {
  try {
    const themeKeys = Array.isArray(req.body?.themeKeys)
      ? req.body.themeKeys.filter((v) => typeof v === 'string')
      : [];
    const sectorCats = Array.isArray(req.body?.sectorCats)
      ? req.body.sectorCats.filter((v) => typeof v === 'string')
      : [];
    const stockThemeKeys = Array.isArray(req.body?.stockThemeKeys)
      ? req.body.stockThemeKeys.filter((v) => typeof v === 'string')
      : [];
    fs.writeFileSync(
      SIWEI_SELECTION_FILE,
      JSON.stringify({ themeKeys, sectorCats, stockThemeKeys, updatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss') }, null, 2),
      'utf-8',
    );
    res.json({ success: true });
  } catch (error) {
    console.error('保存四维立体选择记忆失败:', error);
    res.status(500).json({ message: error.message || '保存失败' });
  }
});

// 题材盯盘 - 市场情绪概览（涨停/跌停/封板率/炸板/情绪温度/上涨下跌等，来自连板网当日复盘页）
app.get('/theme_monitor_overview', async (req, res) => {
  try {
    res.json(await getMarketOverview());
  } catch (error) {
    console.error('获取题材盯盘概览失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 题材盯盘 - 最近 10 个交易日题材回溯分析（主线/支线 + 龙一~龙五）
app.get('/theme_monitor_analysis', async (req, res) => {
  try {
    res.json(await getThemeAnalysis());
  } catch (error) {
    console.error('获取题材盯盘分析失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 题材盯盘 - 自选股板块涨跌幅前十（复用盯盘页板块数据，紧凑返回供 10s 轮询）
const slimBlockList = (list) => (list || []).map((b) => ({
  blockName: b.blockName,
  avgChange: b.avgChange,
  rankChange: b.rankChange || 0,
  stocks: (b.data || []).filter((s) => !s.noMarketData).slice(0, 8).map((s) => ({ code: s.code, name: s.name, change: s.change })),
}));

app.get('/theme_monitor_blocks', (req, res) => {
  try {
    const { firstNumList, lastNumList } = getTopAndBottomBlockData(10);
    res.json({ first: slimBlockList(firstNumList), last: slimBlockList(lastNumList) });
  } catch (error) {
    console.error('获取题材盯盘板块前十失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 题材盯盘 - 横幅条题材 chip 数量（含自定义题材的行情也需一并返回）
const CHIP_THEME_COUNT = 9;

// 题材盯盘 - 聚合接口：前端每 10s 只轮询此接口，一次返回页面全部数据
// （概览 + 题材分析 + 板块前十 + 批量行情 + 资金/成交量分时），行情请求依赖分析结果在服务端内部串行
app.get('/theme_monitor_all', async (req, res) => {
  try {
    const [overview, analysis, blocksData] = await Promise.all([
      getMarketOverview(),
      getThemeAnalysis(),
      Promise.resolve(getTopAndBottomBlockData(10)),
    ]);
    const fundHistory = getAmountHistory() || [];
    const codes = [
      ...(analysis?.themes || []).slice(0, CHIP_THEME_COUNT),
      ...(analysis?.customThemes || []),
    ]
      .flatMap((t) => (t.stocks || []).map((s) => s.marketCode))
      .filter(Boolean);
    const quotes = codes.length > 0 ? await getStockQuotes(codes) : {};
    res.json({
      overview,
      analysis,
      blocks: { first: slimBlockList(blocksData.firstNumList), last: slimBlockList(blocksData.lastNumList) },
      quotes,
      fundHistory: fundHistory || [],
      generatedAt: Date.now(),
    });
  } catch (error) {
    console.error('获取题材盯盘聚合数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 题材盯盘 - 批量实时行情（前端每 10s 轮询做异动监控）
app.get('/theme_monitor_quotes', async (req, res) => {
  try {
    const codes = String(req.query.codes || '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    res.json(await getStockQuotes(codes));
  } catch (error) {
    console.error('获取题材盯盘行情失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 题材盯盘 - 个股异动阈值基准：近 30+ 个交易日收盘价，用于前端计算严重异常波动阈值
// 日 K 拉取较慢，按自然日做进程内缓存；前端仅在切换板块时按需请求一次
const ABNORMAL_BASIS_KLINE_LIMIT = 45;

// 交易所「严重异常波动」口径（2026-12-09 修正）：单日收盘价涨跌幅偏离值 = 个股当日涨跌幅 − 对应分类指数当日涨跌幅，
// 「连续 N 个交易日累计偏离值」= 窗口内每日偏离值算术求和（非端点复利差，连续涨停时端点法会显著高估偏离值）。
// 因此每日偏离值必须与对应分类指数在同一交易日对齐：沪市主板→上证综指、科创板→科创50、
// 深市主板→深证成指、创业板→创业板指
const getBenchmarkIndexCode = (marketCode) => {
  const m = /^(sh|sz)(\d{6})$/.exec(String(marketCode || '').toLowerCase());
  if (!m) return null;
  const [, exchange, pureCode] = m;
  if (exchange === 'sh') return /^(688|689)/.test(pureCode) ? 'sh000688' : 'sh000001';
  if (/^399/.test(pureCode)) return 'sz399001';
  return /^(300|301)/.test(pureCode) ? 'sz399006' : 'sz399001';
};

// 指数日 K（财联社，支持 sh000001 / sz399001 / sz399006 / sh000688），按自然日缓存
let abnormalIndexKlineCache = { day: '', data: new Map() };

const fetchBenchmarkIndexKlines = async (indexCode, dayYmd) => {
  if (abnormalIndexKlineCache.day !== dayYmd) {
    abnormalIndexKlineCache = { day: dayYmd, data: new Map() };
  }
  if (abnormalIndexKlineCache.data.has(indexCode)) {
    return abnormalIndexKlineCache.data.get(indexCode);
  }
  let klines = [];
  try {
    const res = await axios.get(getClsReqIndexUrl(indexCode, ABNORMAL_BASIS_KLINE_LIMIT), { timeout: 15000 });
    const raw = Array.isArray(res.data?.data) ? res.data.data : [];
    klines = raw
      .map((item) => ({ trade_date: Number(item.trade_date), close_px: Number(item.close_px) }))
      .filter((item) => Number.isFinite(item.trade_date) && Number.isFinite(item.close_px) && item.close_px > 0)
      .sort((a, b) => a.trade_date - b.trade_date);
  } catch (error) {
    console.error(`[themeMonitor] 获取基准指数 ${indexCode} 日K失败:`, error.message);
  }
  // 拉取失败（空数组）不写入缓存：避免瞬时抖动把指数基准整日缓存为空，下次请求重试
  if (klines.length > 0) abnormalIndexKlineCache.data.set(indexCode, klines);
  return klines;
};

let abnormalBasisCache = { day: '', data: new Map() };
let abnormalBasisFailAt = new Map(); // code -> 上次基准拉取失败时间戳（配合 TTL 决定是否重拉）

const fetchAbnormalBasis = async (marketCode, dayYmd) => {
  // 该接口返回按日期倒序的日 K，先转升序，最后一条为最新交易日
  const raw = await getSingleStockData(marketCode, ABNORMAL_BASIS_KLINE_LIMIT);
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const klines = raw
    .map((item) => ({ trade_date: Number(item.trade_date), close_px: Number(item.close_px) }))
    .filter((item) => Number.isFinite(item.trade_date) && Number.isFinite(item.close_px) && item.close_px > 0)
    .sort((a, b) => a.trade_date - b.trade_date);
  if (klines.length < 12) return null;
  const lastItem = klines[klines.length - 1];
  const lastDate = lastItem.trade_date;

  // 窗口口径：近 N 个交易日的「每日偏离值」算术求和。日 K 是否已包含当日只影响
  // 窗口边界的丢弃方向（klineHasToday），盘中实时单日涨跌幅由前端/调用方用实时价
  // 对 livePrevClose 计算后替换窗口边界日，基准本身按自然日缓存不受盘中时点影响
  const klineHasToday = lastDate === Number(dayYmd);

  // 对应分类指数：按交易日对齐取同一天的收盘点位
  const indexCode = getBenchmarkIndexCode(marketCode);
  const indexKlines = indexCode ? await fetchBenchmarkIndexKlines(indexCode, dayYmd) : [];
  const indexByDate = new Map(indexKlines.map((item) => [item.trade_date, item.close_px]));
  const indexOffsetClose = (back) => {
    const item = indexKlines[indexKlines.length - 1 - back];
    const v = Number(item?.close_px);
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  // 指数收盘：优先按交易日对齐，数据源交易日历不一致时退化为指数序列相同偏移
  const indexCloseFor = (date, backFromEnd) => {
    const byDate = indexByDate.get(date);
    return byDate !== undefined && Number(byDate) > 0 ? Number(byDate) : indexOffsetClose(backFromEnd);
  };
  // 个股/指数「今日前一交易日」的收盘价（盘中实时单日涨跌幅的基准）
  const closeBefore = (rows, ymd) => {
    for (let i = rows.length - 1; i >= 0; i--) {
      const v = Number(rows[i]?.close_px);
      if (rows[i]?.trade_date < ymd && Number.isFinite(v) && v > 0) return v;
    }
    return null;
  };
  const livePrevClose = closeBefore(klines, dayYmd)
    ?? (klineHasToday ? Number(klines[klines.length - 2]?.close_px) : Number(lastItem.close_px));
  const indexLivePrevClose = indexKlines.length > 0
    ? closeBefore(indexKlines, dayYmd) ?? indexOffsetClose(0)
    : null;
  const indexLastClose = indexOffsetClose(0);

  // 每个交易日的涨跌幅：个股（klines[i] vs [i-1]）、指数（按交易日对齐）
  const stockPctAt = (i) => (klines[i].close_px / klines[i - 1].close_px - 1) * 100;
  const indexPctAt = (i) => {
    const nowClose = indexCloseFor(klines[i].trade_date, klines.length - 1 - i);
    const prevClose = indexCloseFor(klines[i - 1].trade_date, klines.length - i);
    if (!Number.isFinite(nowClose) || !Number.isFinite(prevClose) || prevClose <= 0) return null;
    return (nowClose / prevClose - 1) * 100;
  };

  // 窗口统计（交易所逐日求和口径）：
  // - stockSum/indexSum：窗口内每日涨跌幅的算术和（窗口 = 最后一根 K 线往前的 N 个单日涨跌）
  // - dropStock/dropIndex：盘中实时替换时需丢弃的边界日偏离
  //   （日 K 已含今日 → 丢弃今日的 K 线部分偏离；日 K 未含今日 → 丢弃窗口最旧一天）
  // - oldestStock/oldestIndex：窗口最旧一天的偏离，用于「明日触发所需涨幅」测算（窗口明日滑动）
  const buildWindow = (n) => {
    if (klines.length < n + 2) return null;
    const start = klines.length - n;
    let stockSum = 0;
    let indexSum = 0;
    let indexOk = true;
    for (let i = start; i < klines.length; i++) {
      stockSum += stockPctAt(i);
      const idxPct = indexPctAt(i);
      if (idxPct == null) indexOk = false;
      else indexSum += idxPct;
    }
    const dropIdx = klineHasToday ? klines.length - 1 : start;
    const oldestIdx = klineHasToday ? start : start + 1;
    return {
      stockSum,
      indexSum: indexOk ? indexSum : null,
      dropStock: stockPctAt(dropIdx),
      dropIndex: indexPctAt(dropIdx),
      oldestStock: stockPctAt(oldestIdx),
      oldestIndex: indexPctAt(oldestIdx),
    };
  };

  const w10 = buildWindow(10);
  const w30 = buildWindow(30);
  if (!w10 && !w30) return null;
  const lastClose = Number(lastItem.close_px);
  return {
    indexCode,
    lastDate,
    lastClose: Number.isFinite(lastClose) && lastClose > 0 ? lastClose : null,
    klineHasToday,
    livePrevClose: Number.isFinite(livePrevClose) && livePrevClose > 0 ? livePrevClose : null,
    indexLivePrevClose,
    indexLastClose,
    w10,
    w30,
  };
};

// 确保一批标的的异动基准已加载（按自然日缓存；日 K 接口较慢，限制并发避免压垮数据源）
// 拉取失败（null）不再整日缓存：短暂记录失败时间，TTL 过期后允许重新拉取，避免数据源瞬时
// 抖动把「暂无基准」钉死一整天；单只标的内部再重试 2 次覆盖连续抖动
const ABNORMAL_BASIS_ATTEMPTS = 3;        // 单标的基准拉取总尝试次数
const ABNORMAL_BASIS_RETRY_DELAY = 400;   // 重试间隔（ms）
const ABNORMAL_BASIS_FAIL_TTL = 60 * 1000; // 失败结果缓存有效期，过期后重新拉取
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const fetchAbnormalBasisWithRetry = async (code, dayYmd) => {
  let lastErr = null;
  for (let i = 0; i < ABNORMAL_BASIS_ATTEMPTS; i++) {
    try {
      const basis = await fetchAbnormalBasis(code, dayYmd);
      if (basis) return basis;
    } catch (error) {
      lastErr = error;
    }
    if (i < ABNORMAL_BASIS_ATTEMPTS - 1) await sleepMs(ABNORMAL_BASIS_RETRY_DELAY);
  }
  if (lastErr) console.error(`[themeMonitor] 获取 ${code} 异动基准失败:`, lastErr.message);
  return null;
};

const ensureAbnormalBases = async (codes, dayYmd) => {
  if (abnormalBasisCache.day !== dayYmd) {
    abnormalBasisCache = { day: dayYmd, data: new Map() };
    abnormalBasisFailAt = new Map();
  }
  const missing = codes.filter((c) => {
    if (!abnormalBasisCache.data.has(c)) return true;
    // 之前拉取失败（null）：TTL 内视为命中不再重拉，过期后允许重新拉取
    if (abnormalBasisCache.data.get(c) === null) {
      return Date.now() - (abnormalBasisFailAt.get(c) || 0) >= ABNORMAL_BASIS_FAIL_TTL;
    }
    return false;
  });
  if (missing.length === 0) return;
  // 先按标的所属板块把用到的基准指数日 K 拉一遍，避免并发重复请求
  const indexCodes = [...new Set(missing.map(getBenchmarkIndexCode).filter(Boolean))];
  await Promise.all(indexCodes.map((indexCode) => fetchBenchmarkIndexKlines(indexCode, dayYmd)));
  const chunkSize = 10;
  for (let i = 0; i < missing.length; i += chunkSize) {
    await Promise.all(missing.slice(i, i + chunkSize).map(async (code) => {
      const basis = await fetchAbnormalBasisWithRetry(code, dayYmd);
      abnormalBasisCache.data.set(code, basis);
      if (!basis) abnormalBasisFailAt.set(code, Date.now());
    }));
  }
};

// 候选股「临近异动」隐藏（2026-11-14 用户要求）：10 日 / 30 日窗口距触发异动的剩余涨幅 ≤ 10% 直接隐藏
// 口径与前端 abnormalAlert.jsx 完全同源（2026-12-09 修正为交易所逐日求和口径）：
// 累计偏离值 = 窗口内每日（个股涨幅 − 指数涨幅）算术求和，盘中用实时单日涨跌幅替换窗口边界日；
// needPct = 假设明日指数不涨不跌、窗口滑过最旧一天后，明日个股需达到的涨幅
const ABNORMAL_HIDE_NEED_PCT = 10;
const ABNORMAL_HIDE_WINDOWS = [{ days: 10, up: 100 }, { days: 30, up: 200 }];

// 与前端 getDeviation 完全同口径的窗口累计偏离值（盘中实时替换边界日）
const abnormalDeviationOf = (basis, price, indexQuote, days) => {
  const w = days === 10 ? basis?.w10 : basis?.w30;
  const last = Number(price);
  if (!w || !Number.isFinite(Number(w.stockSum)) || !Number.isFinite(last) || last <= 0) return null;
  let stockSum = Number(w.stockSum);
  let indexSum = Number.isFinite(Number(w.indexSum)) ? Number(w.indexSum) : null;
  const livePrev = Number(basis?.livePrevClose);
  const now = new Date();
  const timeVal = now.getHours() * 60 + now.getMinutes();
  const liveSession = isTradingDay(now) && timeVal >= 555;
  const stockLive = liveSession && Number.isFinite(livePrev) && livePrev > 0
    ? (last / livePrev - 1) * 100
    : null;
  if (stockLive != null) {
    stockSum = stockSum - (Number(w.dropStock) || 0) + stockLive;
    if (indexSum != null) {
      const indexPrev = Number(basis?.indexLivePrevClose);
      const liveIdx = Number(indexQuote?.price);
      const indexCurrent = Number.isFinite(liveIdx) && liveIdx > 0 ? liveIdx : Number(basis?.indexLastClose);
      const indexLive = Number.isFinite(indexPrev) && indexPrev > 0 && Number.isFinite(indexCurrent) && indexCurrent > 0
        ? (indexCurrent / indexPrev - 1) * 100
        : 0;
      indexSum = indexSum - (Number(w.dropIndex) || 0) + indexLive;
    }
  }
  return { deviationPct: indexSum == null ? stockSum : stockSum - indexSum };
};

// 窗口最旧一天的偏离值（明日窗口滑动时会被移出，用于测算明日触发所需涨幅）
const abnormalOldestDevOf = (basis, days) => {
  const w = days === 10 ? basis?.w10 : basis?.w30;
  if (!w) return 0;
  const oldestStock = Number.isFinite(Number(w.oldestStock)) ? Number(w.oldestStock) : 0;
  const oldestIndex = Number.isFinite(Number(w.oldestIndex)) ? Number(w.oldestIndex) : 0;
  return oldestStock - oldestIndex;
};

const abnormalNeedPctOf = (basis, price, indexQuote, { days, up }) => {
  const calc = abnormalDeviationOf(basis, price, indexQuote, days);
  if (!calc) return null;
  return up - calc.deviationPct + abnormalOldestDevOf(basis, days);
};

const isAbnormalNear = (basis, price, indexQuote) => {
  if (!basis) return false;
  return ABNORMAL_HIDE_WINDOWS.some((win) => {
    const needPct = abnormalNeedPctOf(basis, price, indexQuote, win);
    return needPct != null && needPct <= ABNORMAL_HIDE_NEED_PCT;
  });
};

// 龙头列表后端过滤：顺周期 / 逆周期候选里，临近异动（剩余涨幅 ≤ 10%，含已触发）的个股直接剔除
const filterNearAbnormalCandidates = async (result) => {
  const data = result?.data;
  if (!data) return result;
  const stocks = Array.isArray(data.stocks) ? data.stocks : [];
  const reverseStocks = Array.isArray(data.reverse?.stocks) ? data.reverse.stocks : [];
  const codes = [...new Set([...stocks, ...reverseStocks]
    .map((s) => String(s?.code || '').toLowerCase())
    .filter((c) => /^(sh|sz)\d{6}$/.test(c)))];
  if (codes.length === 0) return result;
  const todayYmd = Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(/\D/g, ''));
  try {
    await ensureAbnormalBases(codes, todayYmd);
  } catch (error) {
    console.error('[hotMoneyLeaderList] 加载异动基准失败，跳过临近异动过滤:', error.message);
    return result;
  }
  const quotes = await getIndexQuotes().catch(() => ({}));
  const hide = (s) => {
    const basis = abnormalBasisCache.data.get(String(s?.code || '').toLowerCase());
    return isAbnormalNear(basis, s?.px, quotes?.[basis?.indexCode]);
  };
  data.stocks = stocks.filter((s) => !hide(s));
  if (data.reverse) data.reverse.stocks = reverseStocks.filter((s) => !hide(s));
  return result;
};

app.get('/theme_monitor_alert_basis', async (req, res) => {
  try {
    const codes = [...new Set(String(req.query.codes || '')
      .split(',')
      .map((c) => c.trim().toLowerCase())
      .filter((c) => /^(sh|sz)\d{6}$/.test(c)))];
    const todayYmd = Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(/\D/g, ''));
    await ensureAbnormalBases(codes, todayYmd);
    const out = {};
    codes.forEach((code) => {
      const basis = abnormalBasisCache.data.get(code);
      if (basis) out[code] = basis;
    });
    res.json(out);
  } catch (error) {
    console.error('获取异动阈值基准失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 题材盯盘 - 基准指数实时行情：异动偏离值 = 个股涨跌幅 - 对应指数涨跌幅，需要实时指数点位
app.get('/theme_monitor_index_quotes', async (req, res) => {
  try {
    res.json(await getIndexQuotes());
  } catch (error) {
    console.error('获取基准指数行情失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 题材盯盘 - 题材历史弹窗：近 N 个交易日情绪温度 + 各题材每日涨停家数 + 每日涨停最多题材
app.get('/theme_history', (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 5), 60);
    res.json(getThemeHistory(days));
  } catch (error) {
    console.error('获取题材历史失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 题材盯盘 - 某交易日某题材涨停股列表（当日涨幅 / 连板标签 / 近 3 日历史涨幅）
app.get('/theme_day_stocks', async (req, res) => {
  try {
    const date = String(req.query.date || '').replace(/\D/g, '');
    const theme = String(req.query.theme || '');
    if (!date || !theme) {
      return res.status(400).json({ message: '缺少 date 或 theme 参数' });
    }
    res.json(await getThemeDayStocks(date, theme));
  } catch (error) {
    console.error('获取题材当日涨停股失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 题材盯盘 - 自定义题材与个股增删 / 横幅排序持久化
app.get('/theme_custom/list', (req, res) => {
  try {
    res.json({ success: true, data: getThemeCustomStore() });
  } catch (error) {
    console.error('获取自定义题材数据失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/theme_custom/save_theme', (req, res) => {
  try {
    const { id, name, stocks } = req.body || {};
    const result = saveCustomTheme({ id, name, stocks });
    if (result.success) {
      invalidateThemeAnalysisCache();
      res.json({ success: true, data: result.theme });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('保存自定义题材失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/theme_custom/delete_theme', (req, res) => {
  try {
    const { id } = req.body || {};
    if (!id) {
      return res.status(400).json({ success: false, message: '缺少 id 参数' });
    }
    const result = deleteCustomTheme(id);
    if (result.success) {
      invalidateThemeAnalysisCache();
      res.json({ success: true });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('删除自定义题材失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/theme_custom/save_override', (req, res) => {
  try {
    const { themeKey, added, removed } = req.body || {};
    const result = saveThemeOverride(themeKey, { added, removed });
    if (result.success) {
      invalidateThemeAnalysisCache();
      res.json({ success: true, data: result.override });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('保存题材股票增删覆盖失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/theme_custom/save_order', (req, res) => {
  try {
    const { order } = req.body || {};
    const result = saveThemeOrder(order);
    if (result.success) {
      invalidateThemeAnalysisCache();
      res.json({ success: true });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('保存题材横幅排序失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 盯盘页主题包：列表 / 新增 / 删除
app.get('/theme_packs/list', (req, res) => {
  try {
    res.json({ success: true, data: getThemePacks() });
  } catch (error) {
    console.error('获取主题包列表失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/theme_packs/add', (req, res) => {
  try {
    const { pack } = req.body || {};
    const result = addThemePack(pack);
    if (result.success) {
      res.json({ success: true, data: result.packs });
    } else {
      res.status(400).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('新增主题包失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/theme_packs/update', (req, res) => {
  try {
    const { id, pack } = req.body || {};
    const result = updateThemePack(id, pack);
    if (result.success) {
      res.json({ success: true, data: result.packs });
    } else {
      res.status(400).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('更新主题包失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/theme_packs/delete', (req, res) => {
  try {
    const { id } = req.body || {};
    const result = deleteThemePack(id);
    if (result.success) {
      res.json({ success: true, data: result.packs });
    } else {
      res.status(400).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('删除主题包失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 开盘作战页主题包：列表 / 新增 / 更新 / 删除（与盯盘页主题包相互独立存储）
app.get('/ob_theme_packs/list', (req, res) => {
  try {
    res.json({ success: true, data: getObThemePacks() });
  } catch (error) {
    console.error('获取开盘作战页主题包列表失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/ob_theme_packs/add', (req, res) => {
  try {
    const { pack } = req.body || {};
    const result = addObThemePack(pack);
    if (result.success) {
      res.json({ success: true, data: result.packs });
    } else {
      res.status(400).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('新增开盘作战页主题包失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/ob_theme_packs/update', (req, res) => {
  try {
    const { id, pack } = req.body || {};
    const result = updateObThemePack(id, pack);
    if (result.success) {
      res.json({ success: true, data: result.packs });
    } else {
      res.status(400).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('更新开盘作战页主题包失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/ob_theme_packs/delete', (req, res) => {
  try {
    const { id } = req.body || {};
    const result = deleteObThemePack(id);
    if (result.success) {
      res.json({ success: true, data: result.packs });
    } else {
      res.status(400).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('删除开盘作战页主题包失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 科技情绪周期分析预测
app.get('/tech_sentiment_prediction', async (req, res) => {
  try {
    const result = await predictSentimentCycle();
    res.json(result);
  } catch (error) {
    console.error('科技情绪周期预测失败:', error);
    res.status(500).json({ error: error.message || '预测失败' });
  }
});

// 获取量化分析数据
app.get('/api/quant-analysis', (req, res) => {
  try {
    const data = getQuantAnalysisData();
    res.json(data);
  } catch (error) {
    console.error('获取量化分析数据失败:', error);
    res.status(500).json({ error: error.message || '获取失败' });
  }
});

app.get('/api/quant-analysis/search', async (req, res) => {
  try {
    const keyword = String(req.query.keyword || '').trim();
    if (!keyword) {
      return res.status(400).json({ success: false, message: '请输入股票名称或代码' });
    }

    const result = await analyzeSingleStock(keyword);
    if (!result?.success) {
      return res.status(404).json(result || { success: false, message: '未找到匹配股票' });
    }

    res.json(result);
  } catch (error) {
    console.error('单股量化分析失败:', error);
    res.status(500).json({ success: false, error: error.message || '分析失败' });
  }
});

// 实时计算分时资金意图分析
app.post('/api/intraday-intent-analysis', async (req, res) => {
  try {
    const { tlineData, code } = req.body;
    if (!Array.isArray(tlineData) || tlineData.length < 20) {
      return res.json({ intervalAnalysis: [] });
    }

    const first = tlineData[0];
    const openPrice = Number(first.last_px) || 0;
    const totalAmount = tlineData.reduce((sum, item) => sum + (Number(item.last_px) || 0) * (Number(item.business_amount) || 0), 0);
    const totalVolume = tlineData.reduce((sum, item) => sum + (Number(item.business_amount) || 0), 0);
    const vwap = totalVolume > 0 ? totalAmount / totalVolume : openPrice;

    let indexTlineData = [];
    if (code) {
      const indexCode = code.startsWith('sh688') ? 'sh000688' : 'sz399006';
      try {
        const indexData = await getSingleStockTlineData(indexCode);
        indexTlineData = indexData?.line || [];
        console.log(`获取指数 ${indexCode} 分时数据成功，长度: ${indexTlineData.length}`);
      } catch (error) {
        console.error(`获取指数 ${indexCode} 分时数据失败:`, error.message);
      }
    }

    const intervalAnalysis = buildIntradayIntervalAnalysis(tlineData, openPrice, vwap, indexTlineData);
    res.json({ intervalAnalysis });
  } catch (error) {
    console.error('实时计算分时资金意图失败:', error);
    res.status(500).json({ error: error.message || '计算失败' });
  }
});

// 手动触发量化分析
app.post('/api/run-quant-analysis', async (req, res) => {
  try {
    // 异步执行，直接返回
    // runQuantAnalysis();
    res.json({ message: '量化分析任务已启动' });
  } catch (error) {
    res.status(500).json({ error: error.message || '启动失败' });
  }
});

app.get('/jisuyidong_rank', async (req, res) => {
  const jisuyidongRankData = getJiSuYiDongRankData();
  res.json(jisuyidongRankData);
});

// 股票搜索：代理同花顺 mobi-stockdict 搜索接口，仅返回沪深 A 股，code 自动带上 sh/sz 前缀
const SEARCH_STOCK_URL = 'https://news.10jqka.com.cn/app/headline/mobi-stockdict/v1/search/';
const searchStockReqHeaders = {
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://www.10jqka.com.cn',
  Referer: 'https://www.10jqka.com.cn/',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
};
app.get('/search_stock', async (req, res) => {
  const { query } = req.query;
  if (!query || !String(query).trim()) {
    res.json({ success: true, data: [] });
    return;
  }
  try {
    const axios = require('axios');
    const { data } = await axios.get(SEARCH_STOCK_URL, {
      params: { isrealcode: 1, associate: 1, json: 1, markettype: 2, query: String(query).trim() },
      headers: searchStockReqHeaders,
      timeout: 5000,
    });
    const rows = (data && data.data && Array.isArray(data.data.body)) ? data.data.body : [];
    // 行结构: [hq_code, stock_name, simple_spell, hq_market, function_bit, market_label, securities_code, stock_label]
    // 仅保留沪深 A 股：hq_market 17=沪A(主板/科创) 33=深A(主板/创业)，其余为指数/基金/港股/权证/板块
    const list = rows
      .filter(r => r[3] === '17' || r[3] === '33')
      .map(r => ({ code: `${r[3] === '17' ? 'sh' : 'sz'}${r[0]}`, name: r[1] }));
    res.json({ success: true, data: list });
  } catch (error) {
    console.error('搜索股票失败:', error.message);
    res.status(500).json({ success: false, message: error.message || '搜索失败' });
  }
});

// 自选股管理接口
app.post('/add_monitor_stock', async (req, res) => {
  const { code, name, blockName, riskScore, isTech, watchMarketCap, watchPE } = req.body;
  const success = addMonitorStock(code, name, blockName, riskScore, isTech, watchMarketCap !== false, watchPE !== false);
  if (success) {
    // 立即触发一次该股票的数据抓取，确保前端能立即看到数据
    await triggerUpdateStockData([code]);
    // 同步拉取该股票的总股本（用于科技情绪市值加权计算）
    try { await syncTotalShares([code]); } catch (e) { console.error('同步总股本失败:', e.message); }
  }
  res.json({ success, message: success ? '添加成功' : '添加失败，可能已存在' });
});

// 编辑自选股（右键菜单「编辑」）：名称 / 板块 / 风险偏好 / 科技股 / 关注市值 / 关注 PE 均可改
app.post('/update_monitor_stock', async (req, res) => {
  const { originalCode, code, name, blockName, riskScore, isTech, watchMarketCap, watchPE } = req.body;
  const result = updateMonitorStockInfo(originalCode || code, { code, name, blockName, riskScore, isTech, watchMarketCap, watchPE });
  if (!result.success) {
    res.json(result);
    return;
  }
  // 仅股票代码变化时才需要重新抓取该股数据与总股本
  if (result.codeChanged) {
    await triggerUpdateStockData([result.code]);
    try { await syncTotalShares([result.code]); } catch (e) { console.error('同步总股本失败:', e.message); }
  }
  res.json(result);
});

// 手动刷新自选股总股本数据（monitor_stocks_total_shares.json）
// 默认只补拉缺失的，传 force=true 时全量重新拉取
app.post('/refresh_total_shares', async (req, res) => {
  try {
    const { force } = req.body || {};
    const data = await syncTotalShares(force ? getMonitorStocks().map(s => s.code) : []);
    res.json({ success: true, count: data.length });
  } catch (error) {
    console.error('刷新总股本数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '刷新失败' });
  }
});

app.post('/delete_monitor_stock', (req, res) => {
  const { code } = req.body;
  const success = deleteMonitorStock(code);
  res.json({ success, message: success ? '删除成功' : '删除失败' });
});

app.post('/toggle_stock_important', (req, res) => {
  const { code } = req.body;
  const success = toggleStockImportant(code);
  res.json({ success, message: success ? '更新成功' : '更新失败' });
});

app.post('/batch_set_important', (req, res) => {
  const { codes } = req.body;
  const result = batchSetImportant(codes);
  res.json(result);
});

app.post('/update_monitor_stock_name', (req, res) => {
  const { code, name } = req.body;
  const success = updateMonitorStockName(code, name);
  res.json({ success, message: success ? '更新成功' : '更新失败' });
});

app.post('/toggle_stock_top', (req, res) => {
  const { code } = req.body;
  const success = toggleStockTop(code);
  res.json({ success, message: success ? '更新成功' : '更新失败' });
});

// 手动触发刷新所有监控股票数据
app.post('/refresh_monitor_stock_data', async (req, res) => {
  try {
    const result = await refreshStockData();
    res.json(result);
  } catch (error) {
    console.error('手动刷新监控股票数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '刷新失败' });
  }
});

app.post('/diagnose_resilience', async (req, res) => {
  const { stockCodes } = req.body;
  const result = await diagnoseResilience(stockCodes);
  res.json(result);
});

app.post('/calculate_resilience_realtime', (req, res) => {
  try {
    const { stocks, indexLines } = req.body || {};
    const data = calculateRealtimeResilienceBatch({ stocks, indexLines });
    res.json({ success: true, data });
  } catch (error) {
    console.error('实时抗分歧计算失败:', error);
    res.status(500).json({ success: false, message: error.message || '实时抗分歧计算失败' });
  }
});

// 多日抗分歧诊断（最近5个交易日）
app.get('/diagnose_resilience_multi_day', async (req, res) => {
  try {
    const forceRefresh = String(req.query.forceRefresh || '') === '1';
    const result = await diagnoseResilienceMultiDay(forceRefresh);
    res.json(result);
  } catch (error) {
    console.error('多日抗分歧诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '诊断失败' });
  }
});

// 个股抗分歧诊断（指定时间范围）
app.post('/diagnose_single_stock_resilience', async (req, res) => {
  try {
    const { code, startDate, endDate } = req.body;
    const result = await diagnoseSingleStockResilience(code, startDate, endDate);
    res.json(result);
  } catch (error) {
    console.error('个股诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '诊断失败' });
  }
});

// 个股分时抗分歧诊断（指定日期，按10分钟分段）
app.post('/diagnose_intraday_resilience', async (req, res) => {
  try {
    const { code, date } = req.body;
    const result = await diagnoseIntradayResilience(code, date);
    res.json(result);
  } catch (error) {
    console.error('个股分时诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '诊断失败' });
  }
});

// 持仓卖出预警检查（抗分歧指数<5 或 跌破20日线）
app.get('/check_position_sell_alerts', async (req, res) => {
  try {
    const result = await checkPositionSellAlerts();
    res.json(result);
  } catch (error) {
    console.error('持仓卖出预警检查失败:', error);
    res.status(500).json({ success: false, message: error.message || '检查失败' });
  }
});

// 溢价诊断接口
app.get('/premium_diagnosis', async (req, res) => {
  try {
    const forceRefresh = String(req.query.forceRefresh || '') === '1';
    const result = await diagnosePremium(forceRefresh);
    res.json(result);
  } catch (error) {
    console.error('溢价诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '诊断失败' });
  }
});

// 单个股票卖点诊断
//   - 优先按持仓显式设置的统一卖点策略 sellStrategy（2026-11-01 用户要求）：
//       tech_attack 科技进攻 | extreme_win_pro 极致胜率顺周期 | extreme_win_reverse 极致胜率逆周期
//       first_board_wash 首板起爆 | second_board_wash 二板起爆 | highest_3d_gain 3日涨幅最大（2026-12-16）
//       guerrilla 游击战（2026-12-22，独立卖点集合：跌破成本线 / 竞价低开 / 竞价高开+盘中翻绿 / 科技情绪 < -20）
//   - 未设置时沿用原逻辑（mode + cycle）：
//       mode='hot_money_extreme_win' 走「情绪游资-极致胜率」11 条龙头战法卖点；
//       mode='attack_defense' 按持仓股是否属于自选股科技股范围分流：科技股走科技卖点诊断，其余走龙头卖点诊断
app.post('/check_single_stock_sell_point', async (req, res) => {
  try {
    const { code, costPrice, buyDate, mode, cycle, sellStrategy } = req.body;
    if (!code) {
      return res.status(400).json({ success: false, message: '股票代码不能为空' });
    }
    let result;
    if (sellStrategy === 'first_board_wash') {
      result = await checkFirstBoardWashSellPointDetailed(code, costPrice, buyDate || null);
    } else if (sellStrategy === 'second_board_wash') {
      result = await checkSecondBoardWashSellPointDetailed(code, costPrice, buyDate || null);
    } else if (sellStrategy === 'tech_attack') {
      result = await checkSingleStockSellPoint(code, costPrice);
    } else if (sellStrategy === 'extreme_win_pro' || sellStrategy === 'extreme_win_reverse') {
      // ⑪⑫「竞价大幅低开后冲高回落 / 开盘自救」仅顺周期（extreme_win_pro）启用
      result = await checkExtremeWinSellPointDetailed(code, costPrice, buyDate || null, {
        enableOpenGapReboundSell: sellStrategy !== 'extreme_win_reverse',
        // 2026-11-14 用户要求：⑪⑫仅在「买入之后的第二个交易日（买入日计第 1 天，即持仓次日）」或「当前亏损」时生效
        openGapLossOrSecondDayOnly: sellStrategy !== 'extreme_win_reverse',
      });
    } else if (sellStrategy === 'ice_rebound' || mode === strategyModeState.MODE_ICE_REBOUND) {
      // 冰点反弹-率先冲击5%（2026-11-28 用户要求）：通用卖点 + 低于成本价即卖（costLinePct=0）+ 禁用竞价低开自救
      result = await checkSingleStockSellPoint(code, costPrice, { costLinePct: 0, disableCostLineSelfRescue: true });
    } else if (sellStrategy === 'highest_3d_gain' || mode === strategyModeState.MODE_HIGHEST_3D_GAIN) {
      // 3日涨幅最大（2026-12-16 用户要求）：通用 7 条件卖点 + 盘中大跌强卖（全部隔夜持仓无条件生效），
      // 不含快进快出强卖（次日 10:00 强卖不适用）——与回测 highest_3d_gain 卖点体系完全一致
      result = await checkSingleStockSellPoint(code, costPrice, { disableQuickOut: true, alwaysCrashSell: true });
    } else if (sellStrategy === 'block_climax' || mode === strategyModeState.MODE_BLOCK_CLIMAX) {
      // 板块集体高潮5%（2026-12-25 用户要求）：通用卖点 + 盘中大跌强卖 -5%（由 -7% 收紧）+ 跌破成本线 -2% 即卖（由 0 改为 -2%）
      // + 禁用竞价低开自救 + 禁用「连续三日抗分歧弱势」「科技板块情绪退潮」+ 被套次日竞价低开 09:50 卖出（09:30-09:50 持有不参与其它卖点）
      result = await checkBlockClimaxSellPointDetailed(code, costPrice, buyDate || null);
    } else if (sellStrategy === 'guerrilla') {
      // 游击战（2026-12-22 用户要求）：独立卖点集合——跌破成本线 / 竞价低开 / 竞价高开+盘中翻绿 / 科技情绪 < -20
      result = await checkGuerrillaSellPointDetailed(code, costPrice);
    } else if (mode === strategyModeState.MODE_WASH_FUSION) {
      // 情绪游资-极致赔率：未显式指定卖点策略的持仓按首板起爆（五条）兜底
      result = await checkFirstBoardWashSellPointDetailed(code, costPrice, buyDate || null);
    } else {
      const useExtremeWin = mode === MODE_EXTREME_WIN
        || (mode === MODE_ATTACK_DEFENSE && !isTechWatchlistStock(code));
      // ⑪⑫「竞价大幅低开后冲高回落 / 开盘自救」仅顺周期持仓启用：两种相关模式下，持仓标记为 reverse（逆周期）时关闭；
      //   未标记（缺省）按顺周期处理
      result = useExtremeWin
        ? await checkExtremeWinSellPointDetailed(code, costPrice, buyDate || null, {
          enableOpenGapReboundSell: (mode === MODE_EXTREME_WIN || mode === MODE_ATTACK_DEFENSE) && cycle !== 'reverse',
          // 2026-11-14 用户要求：⑪⑫仅在「买入之后的第二个交易日（买入日计第 1 天，即持仓次日）」或「当前亏损」时生效
          openGapLossOrSecondDayOnly: (mode === MODE_EXTREME_WIN || mode === MODE_ATTACK_DEFENSE) && cycle !== 'reverse',
        })
        : await checkSingleStockSellPoint(code, costPrice);
    }
    res.json(result);
  } catch (error) {
    console.error('单个股票卖点诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '诊断失败' });
  }
});

// 更新某笔持仓的统一卖点策略（tech_attack / extreme_win_pro / extreme_win_reverse / first_board_wash / second_board_wash）
app.post('/update_stock_position_sell_strategy', (req, res) => {
  try {
    const { id, sellStrategy } = req.body || {};
    if (!id) return res.status(400).json({ success: false, message: '持仓 id 不能为空' });
    const result = updateStockPositionSellStrategy(id, sellStrategy);
    res.json(result);
  } catch (error) {
    console.error('更新持仓卖点策略失败:', error);
    res.status(500).json({ success: false, message: error.message || '更新失败' });
  }
});

// 买卖点诊断 - 获取可选股票列表（合并 monitor_alarms.json 与自选股列表）
app.get('/buy_sell_selectable_stocks', (req, res) => {
  try {
    const stocks = getBuySellSelectableStocks();
    res.json({ success: true, data: stocks });
  } catch (error) {
    console.error('获取买卖点诊断可选股票失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

// 买卖点诊断 - 回测
app.post('/backtest_buy_sell', async (req, res) => {
  try {
    const { stockCodes, startDate, endDate } = req.body || {};
    const result = await backtestBuySell(stockCodes, startDate, endDate);
    res.json(result);
  } catch (error) {
    console.error('买卖点回测失败:', error);
    res.status(500).json({ success: false, message: error.message || '回测失败' });
  }
});

// 趋势诊断 - 自选股近 20 日涨幅前 30 中未跌破 10 日线者
app.get('/trend_diagnosis', async (req, res) => {
  try {
    const refresh = req.query?.refresh === '1' || req.query?.refresh === 'true';
    const result = await diagnoseTrendStocks(refresh);
    res.json(result);
  } catch (error) {
    console.error('趋势诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '趋势诊断失败' });
  }
});

// 买卖点诊断 - 即时买点筛选
app.post('/diagnose_realtime_buy_points', async (req, res) => {
  try {
    const targetDate = req.body?.targetDate;
    const refresh = req.body?.refresh === true || req.body?.refresh === 1 || req.body?.refresh === '1';
    const result = await diagnoseRealtimeBuyPoints(targetDate, refresh);
    res.json(result);
  } catch (error) {
    console.error('即时买点诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '诊断失败' });
  }
});

// 买点7项前置条件检查（mode='hot_money_extreme_win' 时返回「情绪游资-极致胜率」7 项龙头买点；
//   mode='attack_defense' 时双策略并行诊断：顶层=情绪游资顺周期 7 项 + tech 字段=科技进攻完整诊断）
app.post('/buy_point_checks', async (req, res) => {
  try {
    const targetDate = req.body?.targetDate;
    const mode = req.body?.mode;
    const refresh = req.body?.refresh === true || req.body?.refresh === 1 || req.body?.refresh === '1';
    const force = req.body?.force === true || req.body?.force === 1 || req.body?.force === '1';
    const compute = async () => {
      if (mode === strategyModeState.MODE_HIGHEST_3D_GAIN) {
        // 3日涨幅最大（2026-12-16）：与回测 highest_3d_gain 同口径——下午截止 13:30、不含快进快出两项检查
        return getBuyPointChecks(targetDate, refresh, force, BUY_TIME_MAX_MINUTE, { skipQuickOutChecks: true });
      }
      if (mode === MODE_ATTACK_DEFENSE) {
        const [techRes, ewRes] = await Promise.all([
          getBuyPointChecks(targetDate, refresh, force, 1400), // 科技进攻=快进快出类，下午截止 14:00
          getExtremeWinBuyPointChecks(targetDate, refresh, ATTACK_DEFENSE_BUY_CUTOFF_MINUTE),
        ]);
        const ewData = ewRes?.data || {};
        const techData = techRes?.data || null;
        return { success: true, data: { ...ewData, tech: techData, mode: MODE_ATTACK_DEFENSE } };
      }
      return mode === MODE_EXTREME_WIN
        ? await getExtremeWinBuyPointChecks(targetDate, refresh)
        : await getBuyPointChecks(targetDate, refresh, force, 1400); // 科技进攻=快进快出类，下午截止 14:00
    };
    // 2026-11-14 用户要求：买点诊断必须实时重算，不再走 HTTP 结果缓存
    // （此前 withApiCache 会返回最多 15 秒前的旧结果，与开盘实战页手动刷新口径不一致）
    const result = await compute();
    res.json(result);
  } catch (error) {
    console.error('买点前置检查失败:', error);
    res.status(500).json({ success: false, message: error.message || '检查失败' });
  }
});

// 开盘实战页「情绪游资-极致胜率」模式：龙头列表（除 delta≥30 与上证斜率>0 外全部买点条件满足的个股）
app.post('/hot_money_leader_list', async (req, res) => {
  try {
    const targetDate = req.body?.targetDate;
    const limit = req.body?.limit;
    // 2026-11-14 用户要求：候选股列表永远真实重算，不走任何缓存 / 收盘冻结（前端已固定 force 轮询）；
    // 2026-11-16 补充：彻底清掉所有层级的当日分时缓存（stock.js 底层 + extremeWinScores 中层），
    //   确保本轮 fetchExtremeWinContext 里 loadTlinePoints / getSingleStockTlineData 走的全是新鲜行情。
    clearTodayTlineCache();
    clearLiveTlineCache();
    const result = await filterNearAbnormalCandidates(await getHotMoneyLeaderList(targetDate, limit));
    res.json(result);
  } catch (error) {
    console.error('获取情绪游资龙头列表失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

// 筛选买点个股（filterGate=true 时加全局门槛过滤：买入时段 + 跟踪指数 3 日线斜率门禁 + 抗分歧 ≥ 9）
app.post('/buy_point_stocks', async (req, res) => {
  try {
    const targetDate = req.body?.targetDate;
    const sortBy = req.body?.sortBy || 'resilience';
    const days = req.body?.days || 3; // 研报模式窗口天数：3 或 5
    const filterGate = req.body?.filterGate === true;
    // 2026-11-14 用户要求：买点个股同样实时重算，不再走 4s 结果缓存
    const result = await getBuyPointStocks(targetDate, sortBy, days, filterGate);
    res.json(result);
  } catch (error) {
    console.error('筛选买点个股失败:', error);
    res.status(500).json({ success: false, message: error.message || '筛选失败' });
  }
});

// 开盘实战页：自选股 3 日涨幅榜（创业板+主板 / 科创板 分列，含实时抗分歧与买点资格 + 双指数斜率门禁）
//   mode='highest_3d_gain' 时唯一买点候选不含「涨幅接近按抗分歧优先」（纯 highest_3d_gain 选股口径）
app.post('/top_gainers_by_market', async (req, res) => {
  try {
    // limit：每市场最大条数，缺省 5（开盘实战页）；优选个股全量展示时传较大的值
    const targetDate = req.body?.targetDate;
    const limit = req.body?.limit;
    const mode = req.body?.mode;
    // 2026-11-14 用户要求：候选股列表永远真实重算，不走任何缓存 / 收盘冻结（前端已固定 force 轮询）
    // 2026-11-16 补充：清掉 stock.js 底层实时分时缓存 + extremeWinScores 中层分时缓存（虽然 getTopGainersByMarket
    //   的 TTL 已被移除，但 buildTopGainersByMarket 内部拉抗分歧还要走分时，必须清干净）
    clearLiveTlineCache();
    clearTodayTlineCache();
    const result = await getTopGainersByMarket(targetDate, limit, {
      disableGainTie: mode === strategyModeState.MODE_HIGHEST_3D_GAIN,
    });
    res.json(result);
  } catch (error) {
    console.error('获取自选股涨幅榜失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

// 个股买点诊断：7 项前置检查 + 个股抗分歧指数检查
app.post('/buy_point_single_stock_diagnosis', async (req, res) => {
  try {
    const { code, targetDate } = req.body;
    const refresh = req.body?.refresh === true || req.body?.refresh === 1 || req.body?.refresh === '1';
    const result = await getSingleStockBuyPointDiagnosis(code, targetDate, refresh);
    res.json(result);
  } catch (error) {
    console.error('个股买点诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '诊断失败' });
  }
});

// 同步全局策略模式（前端切换「科技进攻 / 情绪游资-极致胜率」时调用）
// 后端据此集中进行买点诊断与飞书发送，即使浏览器未打开也按当前模式运行
app.post('/set_strategy_mode', (req, res) => {
  try {
    // 前端「多选模式」下拉显示标记：不改变后端单模式与多选配置
    if (req.body?.mode === strategyModeState.MODE_MULTI) {
      return res.json({
        success: true,
        data: { mode: strategyModeState.getMode(), modes: strategyModeState.getModes() },
      });
    }
    const mode = strategyModeState.setMode(req.body?.mode);
    res.json({ success: true, data: { mode } });
  } catch (error) {
    console.error('设置策略模式失败:', error);
    res.status(500).json({ success: false, message: error.message || '设置失败' });
  }
});

app.get('/get_strategy_mode', (req, res) => {
  res.json({ success: true, data: { mode: strategyModeState.getMode() } });
});

// 多选模式（2026-11-04 新增）：前端弹窗勾选要同时诊断的模式列表，缓存到 strategy_mode.json；
// 买点诊断调度按列表内全部模式并行执行（卖点诊断不受影响，仍按每笔持仓自身策略）
app.post('/set_strategy_modes', (req, res) => {
  try {
    const modes = strategyModeState.setModes(req.body?.modes);
    res.json({ success: true, data: { modes, multi: modes.length > 0 } });
  } catch (error) {
    console.error('设置多选策略模式失败:', error);
    res.status(500).json({ success: false, message: error.message || '设置失败' });
  }
});

app.get('/get_strategy_modes', (req, res) => {
  res.json({
    success: true,
    data: { modes: strategyModeState.getModes(), multi: strategyModeState.isMultiMode() },
  });
});

// 卖点诊断提醒开关（默认开启，持久化到 sell_point_reminder.json）
// 关闭后：后端不再发送飞书卖点消息，也不再广播 open:true（前端不再弹提醒卡片 / 闪烁）
app.get('/get_sell_point_reminder', (req, res) => {
  res.json({ success: true, data: { enabled: sellPointPushService.isReminderEnabled() } });
});

app.post('/set_sell_point_reminder', (req, res) => {
  try {
    const enabled = sellPointPushService.setReminderEnabled(req.body?.enabled);
    res.json({ success: true, data: { enabled } });
  } catch (error) {
    console.error('设置卖点提醒开关失败:', error);
    res.status(500).json({ success: false, message: error.message || '设置失败' });
  }
});

// ===== 情绪游资-极致赔率（首板起爆 + 二板起爆，仅在该策略模式下由 washFusionLive 推送）=====
// 候选股列表：refresh=1 强制重算；date 缺省按展示基准日
//   交易日 09:10-15:00 为当日；非交易日 / 09:10 前 / 15:00 后为「下一买点日」候选（基于最近交易日收盘数据）
app.get('/wash_fusion_extreme_odds_candidates', async (req, res) => {
  try {
    const dateStr = String(req.query.date || '').trim();
    const refresh = String(req.query.refresh || '') === '1' || String(req.query.refresh || '') === 'true';
    const data = dateStr
      ? await washFusionLive.getPools({ dateStr, refresh })
      : await washFusionLive.getDisplayData({ refresh });
    const pools = data.pools || data;
    res.json({
      success: true,
      data: {
        date: pools.date,
        basisDate: data.basisDate || pools.date,
        isPreviousDay: data.isPreviousDay === true,
        computedAt: data.computedAt,
        firstBoard: pools.firstBoard || [],
        secondBoard: pools.secondBoard || [],
        count: (pools.firstBoard || []).length + (pools.secondBoard || []).length,
        rules: data.rules || washFusionLive.buildRules(),
      },
    });
  } catch (error) {
    console.error('获取情绪游资-极致赔率候选股失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

// 候选股实时快照（含最新价/涨幅/竞价/状态，A/B 分两组），供 OpeningBattle 首次加载补发；
// 非交易日 / 盘前自动返回「下一个买点日」的候选列表（数据基于上一交易日收盘）
app.get('/wash_fusion_extreme_odds_snapshot', async (req, res) => {
  try {
    const refresh = String(req.query.refresh || '') === '1' || String(req.query.refresh || '') === 'true';
    res.json({ success: true, data: await washFusionLive.getDisplayData({ refresh }) });
  } catch (error) {
    console.error('获取情绪游资-极致赔率快照失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

// 冰点反弹-率先冲击5% 实时快照（2026-11-28 用户要求）：返回最近一次诊断的内存快照
// refresh=1（2026-12-26 用户新增「模式诊断」悬浮窗）：立即重新拉取全量数据并即时重算一次诊断
// （板块平均涨幅 / 个股分时 / 科技情绪等全部现算），返回重算后的最新快照
app.get('/ice_rebound_snapshot', async (req, res) => {
  try {
    const refresh = String(req.query.refresh || '') === '1' || String(req.query.refresh || '') === 'true';
    const data = refresh ? await iceReboundLive.refreshNow() : iceReboundLive.getDisplayData();
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取冰点反弹快照失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

// 冰点反弹 9:26 竞价命中检查（2026-12-26 用户新增）：竞价 9:25 结束后按当日竞价结果判定
// 是否有个股会在 9:30 一开盘就命中「冰点反弹-率先冲击5%」买点，不管有没有命中都返回数据（前端弹窗展示）
// GET：当日缓存优先（9:26 tick 已算过则直接返回），无缓存时现算并广播 WS；
//      force=1 强制重算（前端轮询兜底在页面 9:26 后才打开时使用）
app.get('/ice_rebound_auction_check', async (req, res) => {
  try {
    const force = String(req.query.force || '') === '1' || String(req.query.force || '') === 'true';
    // 缓存优先（当日 9:26 tick 已算过则直接返回缓存），无缓存/缓存过期时现算；轮询不重复广播 WS
    const data = await iceReboundLive.runAuctionCheck({ force, broadcast: false });
    res.json({ success: true, data });
  } catch (error) {
    console.error('冰点反弹竞价命中检查失败:', error);
    res.status(500).json({ success: false, message: error.message || '竞价命中检查失败' });
  }
});

// POST：调试面板「9:26 竞价命中检查」按钮 —— 绕过时间窗强制按当前实时竞价行情重算，
//       并经与实盘一致的 WS（type:'ice_rebound_auction'）广播，前端弹出竞价命中弹窗（带 mock 标记）
app.post('/ice_rebound_auction_check', async (req, res) => {
  try {
    const mock = req.body?.mock === true;
    const data = await iceReboundLive.runAuctionCheck({ force: true, broadcast: true, mock });
    res.json({ success: true, data, buyCount: (data.buyNow || []).length });
  } catch (error) {
    console.error('冰点反弹竞价命中检查（调试）失败:', error);
    res.json({ success: false, error: error.message || '竞价命中检查失败' });
  }
});

// 板块集体高潮5% 实时快照（2026-12-25 用户要求）：返回最近一次诊断的内存快照
// refresh=1（2026-12-26 用户新增「模式诊断」悬浮窗）：立即重新拉取全量数据并即时重算一次诊断
// （重点板块高潮 / 板块平均涨幅 / 个股分时 / 竞价科技情绪等全部现算），返回重算后的最新快照
app.get('/block_climax_snapshot', async (req, res) => {
  try {
    const refresh = String(req.query.refresh || '') === '1' || String(req.query.refresh || '') === 'true';
    const data = refresh ? await blockClimaxLive.refreshNow() : blockClimaxLive.getDisplayData();
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取板块集体高潮快照失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

// ===== 调试面板（MOCK）接口：仅在 debug 面板手动触发，直接推送 WS + 发送飞书，不做桶门控 =====
app.post('/debug/mock_buy_point', async (req, res) => {
  try {
    res.json(await debugMock.mockBuyPoint());
  } catch (error) {
    console.error('MOCK 买点失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 买点失败' });
  }
});

// 科技进攻 10s 兜底临时命中卡片 MOCK：不带候选股，只说明命中模式（前端特殊样式 + 飞书临时通知）
app.post('/debug/mock_buy_point_provisional', async (req, res) => {
  try {
    res.json(await debugMock.mockBuyPointProvisional());
  } catch (error) {
    console.error('MOCK 买点临时命中卡片失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 买点临时命中卡片失败' });
  }
});

app.post('/debug/mock_ice_delay', async (req, res) => {
  try {
    res.json(await debugMock.mockIceDelay());
  } catch (error) {
    console.error('MOCK 冰点转折失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 冰点转折失败' });
  }
});

app.post('/debug/mock_sell_point', async (req, res) => {
  try {
    res.json(await debugMock.mockSellPoint());
  } catch (error) {
    console.error('MOCK 卖点失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 卖点失败' });
  }
});

// 首板起爆 MOCK：竞价买点 / 开盘（盘中 +8%）买点 / 卖点，走线上同一 WS + 飞书链路，不受时间窗与去重限制
app.post('/debug/mock_first_board_wash_auction_buy', async (req, res) => {
  try {
    res.json(await debugMock.mockFirstBoardWashAuctionBuy());
  } catch (error) {
    console.error('MOCK 首板起爆竞价买点失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 首板起爆竞价买点失败' });
  }
});

app.post('/debug/mock_first_board_wash_burst_buy', async (req, res) => {
  try {
    res.json(await debugMock.mockFirstBoardWashBurstBuy());
  } catch (error) {
    console.error('MOCK 首板起爆开盘买点失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 首板起爆开盘买点失败' });
  }
});

app.post('/debug/mock_first_board_wash_sell', async (req, res) => {
  try {
    res.json(await debugMock.mockFirstBoardWashSell());
  } catch (error) {
    console.error('MOCK 首板起爆卖点失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 首板起爆卖点失败' });
  }
});

// 二板起爆 MOCK：买点诊断（盘中 +8%）/ 卖点诊断（七条卖点）
app.post('/debug/mock_second_board_wash_buy', async (req, res) => {
  try {
    res.json(await debugMock.mockSecondBoardWashBuy());
  } catch (error) {
    console.error('MOCK 二板起爆买点失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 二板起爆买点失败' });
  }
});

app.post('/debug/mock_second_board_wash_sell', async (req, res) => {
  try {
    res.json(await debugMock.mockSecondBoardWashSell());
  } catch (error) {
    console.error('MOCK 二板起爆卖点失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 二板起爆卖点失败' });
  }
});

// 冰点反弹 MOCK（2026-11-28）：买点（率先冲击 +5%，线上同一 WS ice_rebound_buy + 飞书链路）/ 卖点（通用卖点 + 低于成本价即卖）
app.post('/debug/mock_ice_rebound_buy', async (req, res) => {
  try {
    res.json(await debugMock.mockIceReboundBuy());
  } catch (error) {
    console.error('MOCK 冰点反弹买点失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 冰点反弹买点失败' });
  }
});

app.post('/debug/mock_ice_rebound_sell', async (req, res) => {
  try {
    res.json(await debugMock.mockIceReboundSell());
  } catch (error) {
    console.error('MOCK 冰点反弹卖点失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 冰点反弹卖点失败' });
  }
});

// 情绪共振 MOCK：广播一条与实盘结构一致的共振提示（type:'emotion_resonance'）
app.post('/debug/mock_emotion_resonance', (req, res) => {
  try {
    res.json(emotionResonance.mockResonance());
  } catch (error) {
    console.error('MOCK 情绪共振失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 情绪共振失败' });
  }
});

// 板块高潮 MOCK：广播一条与实盘结构一致的板块高潮提示（type:'block_climax'），不改动判定状态
app.post('/debug/mock_block_climax', (req, res) => {
  try {
    res.json(blockClimax.mockClimax());
  } catch (error) {
    console.error('MOCK 板块高潮失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 板块高潮失败' });
  }
});

// 板块预高潮 MOCK：广播一条预高潮提示（type:'block_pre_climax'），不改动判定状态
app.post('/debug/mock_block_pre_climax', (req, res) => {
  try {
    res.json(blockClimax.mockPreClimax());
  } catch (error) {
    console.error('MOCK 板块预高潮失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 板块预高潮失败' });
  }
});

// 发送飞书卡片消息（供前端调用）
// body: {
//   type: 'buy_point' | 'sell_point',
//   sellStocks?: [             // type='sell_point' 时必填：触发卖点的持仓股
//     { stockName, code, reasons: string[], closePrice? }
//   ]
//   topStocks?: [              // type='buy_point' 时可传，mock 指定榜单；缺省则后端与「开盘实战」页同源拉取
//     { stockName, code, change3d }
//   ]
//   buyStocks?: [              // type='buy_point' 时可传，直接指定卡片标的（优先于 topStocks 及后端拉取）
//     { stockName, code, market, change, change3d, resilienceScore, isCandidate? }
//   ]
// }
app.post('/send_feishu_card', async (req, res) => {
  try {
    const { type, sellStocks, topStocks, buyStocks, mode } = req.body || {};
    if (type !== 'buy_point' && type !== 'sell_point') {
      return res.status(400).json({ success: false, message: 'type 必须是 buy_point 或 sell_point' });
    }

    let card;
    if (type === 'buy_point') {
      // 买点卡片统一由 buyPointNotifier 构建并发送（与后端集中诊断共用同一实现）
      const result = await notifyBuyPointFeishu({ mode, buyStocks, topStocks });
      if (result.skipped) return res.json({ success: true, skipped: true, message: result.message });
      return res.json({ success: result.success, data: result.data, error: result.error });
    } else {
      // 卖点卡片：使用前端传入的持仓股及其触发原因
      card = feishuNotify.buildSellPointCard({
        sellStocks: Array.isArray(sellStocks) ? sellStocks : [],
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      });
    }

    const result = await feishuNotify.sendFeishuCard(card);
    res.json({ success: result.success, data: result.data, error: result.error });
  } catch (error) {
    console.error('发送飞书卡片失败:', error);
    res.status(500).json({ success: false, message: error.message || '发送失败' });
  }
});

app.get('/get_main_problem', async (req, res) => {
  const mainProblemData = await getMainProblem();
  res.json(mainProblemData);
});

app.post('/update_main_problem', async (req, res) => {
  const { id, title, content } = req.body;
  writeMainProblem({ id, title, content });
  res.json({ message: '更新成功' });
});

app.post('/update_main_problem_seq', async (req, res) => {
  const { seq_ids } = req.body;
  updateMainProblemSeq({ seq_ids });
  res.json({ message: '更新成功' });
});

app.post('/del_main_problem', async (req, res) => {
  const { id } = req.body;
  delMainProblem({ id });
  res.json({ message: '删除成功' });
});

app.post('/update_personal_sugg', async (req, res) => {
  const { globalSuggContent, tempSuggContent } = req.body;
  updatePersonalSugg({ globalSuggContent, tempSuggContent });
  res.json({ message: '更新成功' });
});

// 更新操作记录
app.post('/update_op_record', async (req, res) => {
  const { record } = req.body;
  updateOpRecord(record);
  res.json({ message: '更新成功' });
});

// 返回操作记录
app.get('/get_op_record', async (req, res) => {
  const opRecord = getOpRecord();
  res.json(opRecord);
});

// 更新市场主线和支线
app.post('/update_main_line', async (req, res) => {
  const { data } = req.body;
  updateMainLine(data);
  res.json({ message: '更新成功' });
});

// 返回市场主线和支线
app.get('/get_main_line', async (req, res) => {
  const mainLineData = getMainLine();
  res.json(mainLineData);
});

// 返回当前热门板块
app.get('/current_day_hot_block', async (req, res) => {
  const currentDayHotBlock = await getCurrentDayHotBlock();
  res.json(currentDayHotBlock);
});

// 返回板块数据历史记录
app.get('/block_history', async (req, res) => {
  const blockHistory = await getBlockHistory();
  res.json(blockHistory);
});

// 返回当日板块涨幅分时序列（用于 MainFund 「板块涨幅」Tab 按 1min 维度绘制折线图）
// 后端 pollBlockHistory 每分钟把当前所有板块 avgChange 快照写入 data/block_data_change_time.json
// 由于该文件跨日不切分，这里按当前自然日只保留今天的帧，避免历史多天数据混入今日视图
app.get('/block_history/today', (req, res) => {
  try {
    const blockHistory = getBlockHistory();
    const todayYYYYMMDD = beijingToday();
    const filtered = [];
    // block_data_change_time.json 不存完整日期，只有 HH:mm；通过「时间推进 + 午休跳变」判断归属自然日
    // 简化口径：读取进程启动后累积数据时，取"时间戳单调递增 + 午休 11:30 → 13:00 跳变"的段，
    // 再结合"第一条记录的 time 晚于北京时间当天 09:00"来锁定是今天。
    // 更稳妥：直接读取文件 mtime 对应自然日；若跨日不重启，就让前端按 time 过滤 09:25-15:05 范围即可。
    // 这里取后一种：只保留 HH:mm 落在 [09:25, 15:05] 的帧，并按时间升序。
    const isTodayFrame = (frame) => {
      const t = frame && frame.time;
      if (!t || typeof t !== 'string' || !/^\d{2}:\d{2}$/.test(t)) return false;
      const [h, m] = t.split(':').map(Number);
      const mins = h * 60 + m;
      return mins >= 9 * 60 + 25 && mins <= 15 * 60 + 5;
    };
    for (const frame of blockHistory || []) {
      if (!isTodayFrame(frame)) continue;
      filtered.push(frame);
    }
    // 去重相邻同 time 帧（一分钟内可能被多次写入）
    const dedup = [];
    for (const frame of filtered) {
      if (dedup.length && dedup[dedup.length - 1].time === frame.time) dedup[dedup.length - 1] = frame;
      else dedup.push(frame);
    }
    // 按时间升序
    dedup.sort((a, b) => String(a.time).localeCompare(String(b.time)));
    res.json({
      date: todayYYYYMMDD,
      count: dedup.length,
      data: dedup,
    });
  } catch (error) {
    console.error('获取当日板块涨幅分时失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 返回时间线数据
app.get('/get_timeline', async (req, res) => {
  const timelineData = getTimelineData();
  res.json(timelineData);
});

// 更新时间线事件
app.post('/update_timeline_event', async (req, res) => {
  const event = req.body;
  updateTimelineEvent(event);
  res.json({ message: '更新成功' });
});

// 删除时间线事件
app.post('/delete_timeline_event', async (req, res) => {
  const { id } = req.body;
  deleteTimelineEvent(id);
  res.json({ message: '删除成功' });
});

// 返回板块数据历史记录
app.get('/block_day_history', async (req, res) => {
  const blockDayHistory = await getBlockDayHistory();
  res.json(blockDayHistory);
});

// 更新板块数据历史记录
app.post('/update_block_day_history', async (req, res) => {
  await updateBlockDayHistory();
  res.json({ message: '更新成功' });
});

// 获取研报列表
// 分页（2026-10-12 新增）：传 limit/offset 时只返回该窗口内的顶层项，响应体为 { items, total, offset, hasMore }
//（供「近期研报」左侧菜单首屏只加载前 10 个顶层项，点「加载更多」再取剩余全量）；
// 不传参数时保持原契约直接返回全量数组（其它调用方如复制上下文 / 机构研报仍按全量使用）
app.get('/get_research_reports', async (req, res) => {
  const hasPager = req.query?.limit != null || req.query?.offset != null;
  if (!hasPager) {
    return res.json(getResearchReports());
  }
  const offset = Math.max(0, parseInt(req.query?.offset, 10) || 0);
  const rawLimit = req.query?.limit == null ? NaN : parseInt(req.query?.limit, 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : Number.MAX_SAFE_INTEGER; // 不传 limit = 取到末尾
  res.json(getResearchReportsPage(offset, limit));
});

// 获取最近 N 个文件夹内的研报及内容（用于「复制上下文」）
app.get('/research_reports_context', async (req, res) => {
  try {
    const folderCount = Math.max(1, Math.min(120, parseInt(req.query?.folders) || 30));
    const folders = getRecentFoldersReports(folderCount);
    const totalReports = folders.reduce((sum, f) => sum + (f.reports?.length || 0), 0);
    res.json({
      success: true,
      data: {
        folders,
        totalFolders: folders.length,
        totalReports,
      },
    });
  } catch (error) {
    console.error('获取研报上下文失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取研报上下文失败' });
  }
});

// 获取某只股票最近 N 个报告日（默认 5 天）内命中的研报列表（含标题/正文/日期）
app.get('/research_reports_by_stock', (req, res) => {
  try {
    const { stockName } = req.query;
    if (!stockName) {
      return res.status(400).json({ success: false, message: '缺少 stockName 参数' });
    }
    const days = Math.max(1, Math.min(60, parseInt(req.query?.days) || 5));
    const reports = getStockRecentReports(stockName, days);
    res.json({ success: true, data: reports });
  } catch (error) {
    console.error('获取股票研报失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取股票研报失败' });
  }
});

// 获取单个研报
app.get('/get_research_report', async (req, res) => {
  const { id } = req.query;
  const report = getResearchReportById(id);
  res.json(report);
});

// 读取运行后端这台机器的系统剪贴板文本，供「新建研报」自动带入正文。
// 浏览器 Clipboard API 在非安全上下文（如局域网 IP 访问）下不可用，此接口作为兜底。
app.get('/read_clipboard_text', async (req, res) => {
  // 剪贴板属于敏感内容：只允许浏览器发起的同源请求读取，拒绝跨站/跨域来源
  const fetchSite = req.get('sec-fetch-site');
  let allowed = !fetchSite || fetchSite === 'same-origin' || fetchSite === 'none';
  const origin = req.get('origin');
  if (allowed && !fetchSite && origin) {
    try {
      allowed = new URL(origin).hostname === req.hostname;
    } catch {
      allowed = false;
    }
  }
  if (!allowed) {
    res.removeHeader('Access-Control-Allow-Origin');
    return res.status(403).json({ success: false, message: '禁止跨域读取剪贴板' });
  }

  let command;
  if (process.platform === 'darwin') {
    command = 'pbpaste -Prefer txt';
  } else if (process.platform === 'win32') {
    command = 'powershell -NoProfile -Command "Get-Clipboard -Format Text"';
  } else {
    command = 'xclip -selection clipboard -o 2>/dev/null || xsel --clipboard --output';
  }

  try {
    const { stdout } = await execAsync(command, {
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 10 * 1024 * 1024,
    });
    res.json({ success: true, text: stdout || '' });
  } catch (error) {
    console.warn('读取系统剪贴板失败:', error.message);
    res.status(500).json({ success: false, message: '读取系统剪贴板失败' });
  }
});

// 创建研报/文件夹
app.post('/create_research_report', async (req, res) => {
  const { parentId, name, type, content } = req.body;
  const newItem = createResearchReport(parentId, name, type, content);
  res.json({ message: '创建成功', data: newItem });
});

// Chrome 扩展「知识星球研报收藏」导入：自动放入今天的日期文件夹。
app.post('/import_zsxq_research', (req, res) => {
  try {
    const title = String(req.body?.title || req.body?.name || '').trim();
    const content = String(req.body?.content || req.body?.markdown || '').trim();
    const requestedDate = String(req.body?.folderName || '').trim();
    const sourceUrl = String(req.body?.sourceUrl || '').trim();
    const topicId = String(req.body?.topicId || '').trim();

    if (!title) return res.status(400).json({ success: false, message: '研报标题不能为空' });
    if (!content) return res.status(400).json({ success: false, message: '研报正文不能为空' });

    const folderName = /^\d{8}$/.test(requestedDate)
      ? requestedDate
      : beijingToday();
    if (!/^\d{8}$/.test(folderName)) {
      return res.status(400).json({ success: false, message: 'folderName 必须为 YYYYMMDD' });
    }

    const result = importResearchReportToDate({ title, content, folderName, sourceUrl });
    if (topicId) addZsxqAddedTopic(topicId);
    res.json({
      success: true,
      message: '添加成功',
      data: {
        report: result.report,
        folderId: result.folder.id,
        folderName: result.folder.name,
      },
    });
  } catch (error) {
    console.error('导入知识星球研报失败:', error);
    res.status(500).json({ success: false, message: error.message || '导入失败' });
  }
});

// 查询知识星球扩展「已添加」的主题记录（记录文件随 dev-with-clear.js 服务启动清除）
app.get('/get_zsxq_added_topics', (req, res) => {
  res.json({ success: true, data: { topicIds: readZsxqAddedTopics() } });
});

// 更新研报/文件夹
app.post('/update_research_report', async (req, res) => {
  const { id, name, content } = req.body;
  const updatedItem = updateResearchReport(id, { name, content });
  res.json({ message: '更新成功', data: updatedItem });
});

// 删除研报/文件夹
app.post('/delete_research_report', async (req, res) => {
  const { id } = req.body;
  const success = deleteResearchReport(id);
  res.json({ message: success ? '删除成功' : '删除失败' });
});

// 批量删除研报/文件夹
app.post('/delete_research_reports', async (req, res) => {
  const { ids } = req.body;
  const success = deleteResearchReports(ids);
  res.json({ message: success ? '批量删除成功' : '批量删除失败' });
});

// 移动研报/文件夹
app.post('/move_research_report', async (req, res) => {
  const { id, newParentId } = req.body;
  const success = moveResearchReport(id, newParentId);
  res.json({ message: success ? '移动成功' : '移动失败' });
});

// 标记/取消标记研报为重点
app.post('/toggle_research_report_important', async (req, res) => {
  const { id } = req.body;
  const report = getResearchReportById(id);
  if (!report) {
    return res.json({ message: '未找到该项' });
  }
  const updatedItem = updateResearchReport(id, {
    isImportant: !report.isImportant,
    updatedAt: new Date().toISOString()
  });
  res.json({ message: '更新成功', data: updatedItem });
});

// 置顶研报
app.post('/pin_research_report', async (req, res) => {
  const { id } = req.body;
  const success = pinResearchReport(id);
  res.json({ message: success ? '置顶成功' : '置顶失败', success });
});

// 隐藏/取消隐藏文件夹
app.post('/toggle_research_report_hidden', async (req, res) => {
  const { id } = req.body;
  const report = getResearchReportById(id);
  if (!report) {
    return res.json({ message: '未找到该项' });
  }
  const updatedItem = updateResearchReport(id, {
    isHidden: !report.isHidden,
    updatedAt: new Date().toISOString()
  });
  res.json({ message: '更新成功', data: updatedItem });
});

// 上传市场节奏推演图片
app.post('/upload_market_rhythm_image', upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: '请上传图片' });
    }
    const imageUrl = `http://localhost:3000/static/${req.file.filename}`;
    res.json({
      message: '上传成功',
      imageUrl: imageUrl,
      filename: req.file.filename
    });
  } catch (error) {
    console.error('上传失败:', error);
    res.status(500).json({ message: '上传失败' });
  }
});

// 获取市场节奏推演列表
app.get('/get_market_rhythm', async (req, res) => {
  try {
    const data = getMarketRhythmData();
    res.json(data);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 获取甘特图数据
app.get('/get_market_rhythm_gantt', (req, res) => {
  try {
    const data = getGanttData();
    res.json(data);
  } catch (error) {
    res.status(500).json({ message: '获取甘特图数据失败' });
  }
});

// 更新甘特图数据
app.post('/update_market_rhythm_gantt', (req, res) => {
  try {
    const { events } = req.body;
    updateGanttData(events);
    res.json({ message: '保存成功' });
  } catch (error) {
    res.status(500).json({ message: '保存甘特图数据失败' });
  }
});

// 获取近期操作方案甘特图数据
app.get('/get_recent_operation_gantt', (req, res) => {
  try {
    const data = getRecentOperationGanttData();
    res.json(data);
  } catch (error) {
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 更新近期操作方案甘特图数据
app.post('/update_recent_operation_gantt', (req, res) => {
  try {
    const { events } = req.body;
    updateRecentOperationGanttData(events);
    res.json({ message: '保存成功' });
  } catch (error) {
    res.status(500).json({ message: '保存数据失败' });
  }
});

// 更新市场节奏推演
app.post('/update_market_rhythm', async (req, res) => {
  try {
    const { imageUrl } = req.body;
    const updatedItem = updateMarketRhythmItem({ imageUrl });
    res.json({ message: '更新成功', data: updatedItem });
  } catch (error) {
    console.error('更新失败:', error);
    res.status(500).json({ message: '更新失败' });
  }
});

// 上传近期操作方案图片
app.post('/upload_recent_operation_image', recentOperationUpload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: '请上传图片' });
    }
    const imageUrl = `http://localhost:3000/static/${req.file.filename}`;
    res.json({
      message: '上传成功',
      imageUrl: imageUrl,
      filename: req.file.filename
    });
  } catch (error) {
    console.error('上传失败:', error);
    res.status(500).json({ message: '上传失败' });
  }
});

// 获取近期操作方案数据
app.get('/get_recent_operation', async (req, res) => {
  try {
    const data = getRecentOperationData();
    res.json(data);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 更新近期操作方案
app.post('/update_recent_operation', async (req, res) => {
  try {
    const { imageUrl } = req.body;
    const updatedItem = updateRecentOperationItem({ imageUrl });
    res.json({ message: '更新成功', data: updatedItem });
  } catch (error) {
    console.error('更新失败:', error);
    res.status(500).json({ message: '更新失败' });
  }
});

// 获取长期炒作节奏项目列表
app.get('/get_long_term_rhythm_projects', async (req, res) => {
  try {
    const projects = getAllProjects();
    res.json(projects);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 创建长期炒作节奏项目
app.post('/create_long_term_rhythm_project', async (req, res) => {
  try {
    const { title, description } = req.body;
    const newProject = createProject(title, description);
    res.json({ message: '创建成功', data: newProject });
  } catch (error) {
    console.error('创建失败:', error);
    res.status(500).json({ message: '创建失败' });
  }
});

// 更新长期炒作节奏项目
app.post('/update_long_term_rhythm_project', async (req, res) => {
  try {
    const { id, title, description, content } = req.body;
    const updatedProject = updateProject(id, { title, description, content });
    if (!updatedProject) {
      return res.status(404).json({ message: '项目不存在' });
    }
    res.json({ message: '更新成功', data: updatedProject });
  } catch (error) {
    console.error('更新失败:', error);
    res.status(500).json({ message: '更新失败' });
  }
});

// 删除长期炒作节奏项目
app.post('/delete_long_term_rhythm_project', async (req, res) => {
  try {
    const { id } = req.body;
    const success = deleteProject(id);
    res.json({ message: success ? '删除成功' : '删除失败', success });
  } catch (error) {
    console.error('删除失败:', error);
    res.status(500).json({ message: '删除失败' });
  }
});

// 保持向后兼容的旧接口
// 获取长期炒作节奏数据
app.get('/get_long_term_rhythm', async (req, res) => {
  try {
    const projects = getAllProjects();
    const data = projects.length > 0 ? {
      content: projects[0].content,
      updatedAt: projects[0].updatedAt
    } : {
      content: '',
      updatedAt: new Date().toISOString()
    };
    res.json(data);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 更新长期炒作节奏
app.post('/update_long_term_rhythm', async (req, res) => {
  try {
    const { content } = req.body;
    const updatedItem = updateLongTermRhythmItem({ content });
    res.json({ message: '更新成功', data: updatedItem });
  } catch (error) {
    console.error('更新失败:', error);
    res.status(500).json({ message: '更新失败' });
  }
});

// 获取各个板块的资金流入流出情况
app.get('/get_block_money_change', async (req, res) => {
  try {
    const blockMoneyChangeList = getBlockMoneyChangeList();
    res.json(blockMoneyChangeList);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 获取各个板块的资金分时情况
app.get('/get_block_money_change_time', async (req, res) => {
  try {
    const blockMoneyChangeTimeList = getBlockMoneyChangeTimeList();
    res.json(blockMoneyChangeTimeList);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 获取板块资金的按天历史记录
app.get('/get_block_money_change_day_history', (req, res) => {
  try {
    const blockMoneyChangeDayHistory = getBlockMoneyChangeDayHistory();
    res.json(blockMoneyChangeDayHistory);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 一级板块清单：严格取自 data/东方财富板块成分股汇总 下的 {分类}.json（排除 *_blocks.json）
// 前端四维立体的板块筛选下拉框用这个清单，保证与一级板块目录完全对齐
app.get('/block_category_names', (req, res) => {
  try {
    const dir = path.resolve(__dirname, 'data/东方财富板块成分股汇总');
    const names = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.includes('_blocks'))
      .map((f) => f.replace(/\.json$/, ''))
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
    res.json(names);
  } catch (error) {
    console.error('获取一级板块清单失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 板块资金按 category 聚合的日线：把东方财富概念板块名（半导体概念 / 第三代半导体 ...）
// 按一级板块（{分类}.json）聚合成一个 series，返回 { categoryName: [{date, moneyY, money}] }
app.get('/get_block_money_day_by_category', (req, res) => {
  try {
    const raw = getBlockMoneyChangeDayHistory();
    const cats = String(req.query.cats || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    // 键严格对齐 data/东方财富板块成分股汇总 下的一级板块（{分类}.json）
    // 值是该一级板块对应的东方财富概念板块名关键字（大小写不敏感的子串匹配）
    const keywordMappings = {
      MLCC: ['MLCC'],
      pcb: ['PCB'],
      传媒: ['短剧互动游戏', '小红书概念', '抖音概念'],
      先进封装: ['先进封装'],
      光纤: ['光纤概念'],
      光通信: ['光通信模块', 'CPO概念'],
      军工: ['军工', '大飞机'],
      农业: ['农业种植'],
      化工: ['煤化工概念', '氟化工概念'],
      医药: ['创新药', 'CRO', '创新医疗服务'],
      半导体: ['半导体概念', '第三代半导体', '第四代半导体', '碳化硅'],
      商业航天: ['商业航天', '卫星互联网'],
      固态电池: [], // 东财概念资金暂无对应板块
      国产算力: ['华为昇腾', '华为欧拉', '华为海思'],
      存储芯片: ['存储芯片'],
      房地产: [],
      机器人: ['机器人概念', '人形机器人', '减速器'],
      核聚变: ['可控核聚变'],
      汽车整车: ['汽车整车'],
      油气: ['油气资源'],
      消费: ['白酒', '新零售', '旅游概念'],
      消费电子: ['AI眼镜'],
      液冷: ['液冷服务器'],
      游戏: ['短剧互动游戏'],
      煤炭: [],
      玻璃基板: ['玻璃基板'],
      电力: ['绿色电力', '虚拟电厂', '特高压'],
      证券: ['证券Ⅱ'],
      贵金属: ['黄金概念', '黄金首饰'],
      跨境支付: ['跨境支付'],
      铜缆高速连接: ['铜缆高速连接'],
      银行: ['银行Ⅱ'],
      锂电池: ['锂电池概念'],
    };

    // 实时模式：把 MainFund 板块资金分时的最新点并入今天，
    // 让四维立体弹窗里的「板块资金」日线也能显示当日实时资金
    const realtime = String(req.query.realtime || '') === '1';
    let liveFundPoint = null;
    if (realtime) {
      try {
        const timeList = getBlockMoneyChangeTimeList();
        const last = Array.isArray(timeList) && timeList.length ? timeList[timeList.length - 1] : null;
        if (last && Array.isArray(last.data)) liveFundPoint = last.data;
      } catch (e) {
        liveFundPoint = null;
      }
    }
    const liveDate = Number(dayjs().format('YYYYMMDD'));

    // 聚合时按 category 合并多个板块的 money（同属一个 category 的板块加总）
    const result = {};
    const allCats = cats.length ? cats : Object.keys(keywordMappings);
    for (const cat of allCats) {
      const kws = keywordMappings[cat];
      if (!kws) continue;
      const lowerKws = kws.map((kw) => String(kw).toLowerCase());
      const series = [];
      for (const rec of raw || []) {
        let total = 0;
        let matched = false;
        for (const block of rec.data || []) {
          const blockName = String(block.block || '').toLowerCase();
          if (lowerKws.some((kw) => blockName.includes(kw))) {
            total += Number(block.money || 0);
            matched = true;
          }
        }
        if (matched) {
          series.push({
            date: Number(rec.date),
            money: total,
            moneyY: Number((total / 1e8).toFixed(2)),
          });
        }
      }
      // 当日实时资金点（同一日期覆盖收盘历史点）
      if (liveFundPoint) {
        let total = 0;
        let matched = false;
        for (const block of liveFundPoint) {
          const blockName = String(block.block || '').toLowerCase();
          if (lowerKws.some((kw) => blockName.includes(kw))) {
            total += Number(block.money || 0);
            matched = true;
          }
        }
        if (matched) {
          const liveRow = {
            date: liveDate,
            money: total,
            moneyY: Number((total / 1e8).toFixed(2)),
            live: true,
          };
          const idx = series.findIndex((row) => row.date === liveDate);
          if (idx >= 0) series[idx] = liveRow;
          else series.push(liveRow);
        }
      }
      if (series.length) result[cat] = series;
    }
    res.json(result);
  } catch (error) {
    console.error('获取板块资金 category 聚合日线失败:', error);
    res.status(500).json({ message: error.message || '获取数据失败' });
  }
});

// 手动触发记录当日板块资金历史
app.post('/update_block_money_change_day_history', (req, res) => {
  try {
    const record = updateBlockMoneyChangeDayHistory();
    res.json({ message: '更新成功', data: record });
  } catch (error) {
    console.error('更新板块资金历史失败:', error);
    res.status(500).json({ message: error.message || '更新失败' });
  }
});

// 获取当前科技板块资金占比
app.get('/get_tech_block_ratio', (req, res) => {
  try {
    const techBlockRatio = getTechBlockRatio();
    res.json(techBlockRatio);
  } catch (error) {
    console.error('获取科技板块占比失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 获取科技板块拥挤度（基于成交额占比、融资余额、融资买入综合计算）
app.get('/tech_block_crowd', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const result = await getTechBlockCrowd(startDate, endDate);
    res.json(result);
  } catch (error) {
    console.error('获取科技板块拥挤度数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 科技板块成交量占比（仅读缓存文件，不含融资融券实时计算，供拥挤度 tab 优先展示）
// 当日分母直接从接口获取全市场成交额，历史日期仍用 amount_day_history
app.get('/tech_block_ratio', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const liveTotal = await fetchMarketTotalAmountYi().catch(() => null);
    const result = getTechVolumeRatio(startDate, endDate, liveTotal);
    res.json(result);
  } catch (error) {
    console.error('获取科技板块成交量占比失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 刷新科技板块拥挤度数据（拥挤度页右上角刷新）
// 不再逐只拉取科技成分股日K（耗时数分钟），改为同花顺全量快照 + 财联社分时兜底并行取数，
// 整体限定在 10s 内；成交额占比写入实时分时缓存后，拥挤度/科技占比接口会同步使用
app.get('/refresh_tech_block_crowd', async (req, res) => {
  try {
    const { refreshCrowdRealtime } = require('./service/blockVolumeRatio');
    const { point, elapsedMs } = await refreshCrowdRealtime();
    res.json({ success: true, message: '刷新成功', time: point.time, elapsedMs });
  } catch (error) {
    console.error('刷新科技板块拥挤度数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '刷新失败' });
  }
});

// 获取各板块（传媒/农业/消费/医药/电力）成交量占比
// 当日分母直接从接口获取全市场成交额，历史日期仍用 amount_day_history
app.get('/block_category_ratio', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const liveTotal = await fetchMarketTotalAmountYi().catch(() => null);
    const result = getBlockCategoryRatio(startDate, endDate, liveTotal);
    res.json(result);
  } catch (error) {
    console.error('获取板块成交量占比失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 刷新各板块成交额数据（拥挤度页各折线图右上角刷新 / 「刷新全部」）
// 不再逐只拉取成分股日K，改为与「刷新全部」一致的实时链路：
// 同花顺全量快照 + 财联社分时兜底并行取数，整体 10s 内完成，写入实时分时缓存
app.get('/refresh_block_category_ratio', async (req, res) => {
  try {
    const { category } = req.query;
    const { refreshCrowdRealtime } = require('./service/blockVolumeRatio');
    const { point, elapsedMs } = await refreshCrowdRealtime();
    res.json({
      success: true,
      message: category ? `刷新成功：${category}` : '刷新成功',
      time: point.time,
      elapsedMs,
    });
  } catch (error) {
    console.error('刷新板块成交额数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '刷新失败' });
  }
});

// 刷新板块成交量占比（拥挤度页「刷新全部」/ 主资金页「板块成交量」）
// 默认走同花顺全量快照 + 财联社分时兜底并行取数，整体 10s 内完成；
// polling=1 时保留原多平台轮询兜底（定时任务 / 手动强制全量）
app.get('/refresh_block_volume_ratio', async (req, res) => {
  try {
    const { runAndSaveIntradayPoint, refreshCrowdRealtime } = require('./service/blockVolumeRatio');
    const forcePolling = ['1', 'true'].includes(String(req.query.polling || '').toLowerCase());

    if (!forcePolling) {
      const { point, stats, elapsedMs } = await refreshCrowdRealtime();
      return res.json({ success: true, message: '刷新成功', mode: stats.mode, time: point.time, elapsedMs });
    }

    const { point, stats } = await runAndSaveIntradayPoint({ forcePolling });
    // 成交量占比写入后，同步计算一个板块强度分时点（两者复用同一份实时行情快照）
    try {
      const { runAndSaveStrengthPoint } = require('./service/blockStrengthIntraday');
      await runAndSaveStrengthPoint();
    } catch (strengthError) {
      console.warn('刷新板块成交量占比后计算板块强度失败:', strengthError.message);
    }
    res.json({ success: true, message: '刷新成功', mode: stats.mode, time: point.time });
  } catch (error) {
    console.error('刷新板块成交量占比失败:', error);
    res.status(500).json({ success: false, message: error.message || '刷新失败' });
  }
});

// 一级板块强度分析：给 东方财富板块成分股汇总 下的全部一级板块打分（满分 100）
// 明细包含平均涨幅、涨停板个数、日成交量占比、相较 30 分钟前占比及各自得分
// 个股涨幅优先东财/新浪全市场行情（同花顺、财联社日K兜底）；占比复用分时缓存（刷新全部拥挤度时写入）
app.get('/block_strength_analysis', async (req, res) => {
  try {
    const { analyzeBlockStrength } = require('./service/blockStrength');
    const result = await analyzeBlockStrength();
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('板块强度分析失败:', error);
    res.status(500).json({ success: false, message: error.message || '强度分析失败' });
  }
});

// 板块成交量占比：各板块按日历史占比 + 当日实时占比（含科技成交量占比，不含拥挤度）
app.get('/block_volume_ratio_history', async (req, res) => {
  try {
    const result = await getBlockVolumeRatioHistory();
    res.json(result);
  } catch (error) {
    console.error('获取板块历史成交量占比失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 板块成交量占比：分时缓存（block_amount_poll 每 5 分钟写入一个时点）
app.get('/block_volume_ratio_intraday', (req, res) => {
  try {
    res.json(getIntradayData());
  } catch (error) {
    console.error('获取板块成交量占比分时数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 板块强度：日线历史（收盘 15:01 计算，支持回溯 30 个交易日）
app.get('/block_strength_history', (req, res) => {
  try {
    const { getDailyStrengthHistory } = require('./service/blockStrengthDaily');
    res.json(getDailyStrengthHistory());
  } catch (error) {
    console.error('获取板块强度日线历史失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 板块强度：检查最新交易日日线缓存，缺失时立即计算并写入缓存（已有则直接返回，不重复计算）
app.get('/refresh_block_strength_daily', async (req, res) => {
  try {
    const { ensureLatestTradingDayData } = require('./service/blockStrengthDaily');
    const result = await ensureLatestTradingDayData();
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('刷新板块强度日线失败:', error);
    res.status(500).json({ success: false, message: error.message || '刷新失败' });
  }
});

// 板块强度：分时（与板块成交量占比同步，每 5 分钟一个时点）
app.get('/block_strength_intraday', (req, res) => {
  try {
    const { getStrengthIntradayData } = require('./service/blockStrengthIntraday');
    res.json(getStrengthIntradayData());
  } catch (error) {
    console.error('获取板块强度分时数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 立即计算并写入一个板块强度分时点
app.get('/refresh_block_strength_intraday', async (req, res) => {
  try {
    const { runAndSaveStrengthPoint } = require('./service/blockStrengthIntraday');
    const payload = await runAndSaveStrengthPoint();
    const latest = payload.points[payload.points.length - 1];
    res.json({ success: true, time: latest?.time || null, count: payload.points.length });
  } catch (error) {
    console.error('刷新板块强度分时失败:', error);
    res.status(500).json({ success: false, message: error.message || '刷新失败' });
  }
});

// 板块成交量占比：点击折线卡片标题，返回该板块全部成分股的最新涨幅
app.get('/block_volume_ratio_stocks', async (req, res) => {
  try {
    const name = String(req.query.name || '').trim();
    if (!name) {
      return res.status(400).json({ message: '缺少 name 参数' });
    }
    const stocks = getBlockConstituents(name);
    const codes = stocks.map((stock) => stock.marketCode).filter(Boolean);

    // 分批请求批量行情，避免单次代码过多导致上游超时
    const chunks = [];
    for (let i = 0; i < codes.length; i += 300) {
      chunks.push(codes.slice(i, i + 300));
    }
    const quoteMaps = await Promise.all(chunks.map((chunk) => getStockQuotes(chunk)));
    const quotes = Object.assign({}, ...quoteMaps);

    res.json({
      name,
      updatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      stocks: stocks.map((stock) => {
        const quote = stock.marketCode ? quotes[stock.marketCode] : null;
        return {
          code: stock.code,
          name: stock.name,
          marketCode: stock.marketCode,
          price: quote?.price ?? null,
          changePct: quote?.changePct ?? null,
          suspended: Boolean(quote?.suspended),
        };
      }),
    });
  } catch (error) {
    console.error('获取板块成分股行情失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 历史资金折线图：返回板块内总市值最大的股票
// 市值 = 实时最新价 × 总股本（股本来自离线缓存 data/block_max_cap/stock_shares.json，由脚本 fetchBlockMaxCapPool.js 定期刷新）；
// 最新价通过腾讯批量实时行情（60 只/批）并行拉取，全部覆盖、秒级完成；不再实时调用东财 clist（避免被限流）
const BLOCK_MAX_CAP_DIR = path.resolve(__dirname, 'data/block_max_cap');
const BLOCK_CONSTITUENTS_FILE = path.join(BLOCK_MAX_CAP_DIR, 'block_constituents.json');
const STOCK_SHARES_FILE = path.join(BLOCK_MAX_CAP_DIR, 'stock_shares.json');
const MAX_CAP_RESULT_CACHE_TTL = 60 * 1000;   // 结果短缓存，避免快速重复点击重复拉行情
const maxCapResultCache = new Map();          // BKxxxx -> { ts, payload }

const readBlockMaxCapPool = () => {
  let boards = {};
  let shares = {};
  try {
    const raw = JSON.parse(fs.readFileSync(BLOCK_CONSTITUENTS_FILE, 'utf-8'));
    boards = raw?.boards || {};
  } catch (e) { /* 文件缺失时按空处理 */ }
  try {
    const raw = JSON.parse(fs.readFileSync(STOCK_SHARES_FILE, 'utf-8'));
    shares = raw?.shares || {};
  } catch (e) { /* 文件缺失时按空处理 */ }
  return { boards, shares };
};

app.get('/block_max_cap_stock', async (req, res) => {
  try {
    const blockCode = String(req.query.blockCode || '').trim();
    const name = String(req.query.name || '').trim();
    const m = blockCode.match(/BK\d+/i);
    if (!m) {
      return res.status(400).json({ success: false, message: '缺少有效的 blockCode（如 90.BK1071）' });
    }
    const bk = m[0].toUpperCase();

    const cached = maxCapResultCache.get(bk);
    if (cached && Date.now() - cached.ts < MAX_CAP_RESULT_CACHE_TTL) {
      return res.json({ ...cached.payload, name, cached: true });
    }

    const { boards, shares } = readBlockMaxCapPool();
    const board = boards[bk];
    if (!Array.isArray(board?.stocks) || board.stocks.length === 0) {
      return res.status(404).json({ success: false, message: `本地缓存中不存在板块 ${name || bk}，请先运行 node src/scripts/fetchBlockMaxCapPool.js` });
    }

    // 只保留有股本数据的股票（无股本无法算市值）
    const candidates = board.stocks.filter((s) => shares[s.code] > 0);
    if (candidates.length === 0) {
      return res.status(404).json({ success: false, message: '板块内没有可用股本数据的股票，请刷新股本缓存' });
    }

    // 选最大市值股只需最新价：腾讯批量实时行情（60 只/批）分批并行拉取。
    // 之前用同花顺+财联社逐股拉 K 线，大板块（如半导体概念 518 只）瞬时 250+ 并发会被限流，
    // 5s 截止后只剩零星幸存者，导致选出的"最大市值股"完全随机（如时代电气）。
    const priceMap = new Map();
    const BATCH = 60;
    const batches = [];
    for (let i = 0; i < candidates.length; i += BATCH) {
      batches.push(candidates.slice(i, i + BATCH).map((s) => s.code));
    }
    await Promise.allSettled(batches.map(async (batch) => {
      const query = batch.map((c) => (/^6/.test(c) ? 'sh' : 'sz') + c).join(',');
      const resp = await axios.get(`https://qt.gtimg.cn/q=${query}`, {
        timeout: 5000,
        responseType: 'arraybuffer',
        headers: { Referer: 'https://gu.qq.com/' },
      });
      const text = Buffer.from(resp.data).toString('latin1');
      const re = /v_(?:sh|sz)(\d{6})="([^"]*)"/g;
      let m;
      while ((m = re.exec(text)) !== null) {
        const price = parseFloat(m[2].split('~')[3]); // 字段3 = 最新价
        if (price > 0) priceMap.set(m[1], price);
      }
    }));

    // 兜底：腾讯批次部分/全部失败时，用同花顺批量行情补齐缺失股票的最新价
    if (priceMap.size < candidates.length) {
      try {
        const missing = candidates
          .filter((s) => !priceMap.has(s.code))
          .map((s) => ({ market: /^[69]/.test(s.code) ? '17' : '33', pureCode: s.code }));
        const quotes = await fetchThsBatchQuotes(missing, { concurrency: 4, intervalMs: 150 });
        Object.values(quotes || {}).forEach((q) => {
          if (q && q.price > 0 && !q.suspended) {
            priceMap.set(String(q.code).replace(/^(sh|sz)/, ''), q.price);
          }
        });
        console.log(`[block_max_cap_stock] ${name || bk} 腾讯行情缺失 ${missing.length} 只，同花顺兜底后覆盖 ${priceMap.size}/${candidates.length}`);
      } catch (e) {
        console.error(`[block_max_cap_stock] ${name || bk} 同花顺兜底行情失败:`, e.message);
      }
    }

    // 市值 = 最新价 × 总股本，取最大
    let best = null;
    for (const stock of candidates) {
      const price = priceMap.get(stock.code);
      if (!(price > 0)) continue;
      const marketCap = price * shares[stock.code];
      if (!best || marketCap > best.marketCap) {
        best = {
          code: (/^[69]/.test(stock.code) ? 'sh' : 'sz') + stock.code,
          name: stock.name || stock.code,
          marketCap,
        };
      }
    }
    if (!best) {
      return res.status(504).json({ success: false, message: '行情拉取失败，请重试' });
    }

    const payload = { success: true, name, stock: best };
    maxCapResultCache.set(bk, { ts: Date.now(), payload });
    if (maxCapResultCache.size > 300) maxCapResultCache.clear();
    res.json(payload);
  } catch (error) {
    console.error('获取板块最大市值股失败:', error.message);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

// 获取市场风险偏好指数历史数据
app.get('/market_risk_score', (req, res) => {
  try {
    const data = getRiskScoreHistory();
    res.json(data);
  } catch (error) {
    console.error('获取市场风险偏好指数失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 手动触发计算并保存市场风险偏好指数
app.post('/update_market_risk_score', async (req, res) => {
  try {
    const record = await calculateAndSaveRiskScore();
    res.json({ message: '更新成功', data: record });
  } catch (error) {
    console.error('更新市场风险偏好指数失败:', error);
    res.status(500).json({ message: error.message || '更新失败' });
  }
});

const EMOTION_CYCLE_FILE = path.join(__dirname, 'data/market_emotion_cycle.json');

// 获取市场情绪周期分析（基于MA3斜率分布）- 优先返回缓存
app.get('/market_emotion_cycle', async (req, res) => {
  try {
    if (fs.existsSync(EMOTION_CYCLE_FILE)) {
      const cachedData = JSON.parse(fs.readFileSync(EMOTION_CYCLE_FILE, 'utf8'));
      res.json(cachedData);
    } else {
      const result = await analyzeMonitorStocks();
      fs.writeFileSync(EMOTION_CYCLE_FILE, JSON.stringify(result, null, 2));
      res.json(result);
    }
  } catch (error) {
    console.error('获取市场情绪周期数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 刷新市场情绪周期数据
app.post('/refresh_market_emotion_cycle', async (req, res) => {
  try {
    const result = await analyzeMonitorStocks();
    fs.writeFileSync(EMOTION_CYCLE_FILE, JSON.stringify(result, null, 2));
    res.json({ message: '刷新成功', data: result });
  } catch (error) {
    console.error('刷新市场情绪周期数据失败:', error);
    res.status(500).json({ message: error.message || '刷新失败' });
  }
});

// 获取融资余额数据
app.get('/get_rzrq_data', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res.status(400).json({ message: '缺少 startDate 或 endDate 参数' });
    }
    const data = await getRZRQData(startDate, endDate);
    res.json(data);
  } catch (error) {
    console.error('获取融资余额数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 获取各个板块的资金流入流出情况历史记录
app.get('/get_block_money_day_history', async (req, res) => {
  try {
    const blockMoneyDayHistory = getBlockMoneyDayHistory();
    res.json(blockMoneyDayHistory);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

app.get('/update_block_money_day_history', async (req, res) => {
  try {
    const blockMoneyDayHistory = await updateBlockMoneyDayHistory();
    res.json(blockMoneyDayHistory);
  } catch (error) {
    console.error('更新数据失败:', error);
    res.status(500).json({ message: '更新数据失败' });
  }
});

// 获取股票持仓资金流入流出情况
app.get('/get_stock_position', async (req, res) => {
  try {
    const stockPositionMainFund = await getStockPositionMainFund();
    res.json(stockPositionMainFund);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 获取自选股主力资金净流入数据
app.get('/get_watchlist_main_fund', async (req, res) => {
  try {
    const result = await getWatchlistMainFund();
    res.json(result);
  } catch (error) {
    console.error('获取自选股主力资金失败:', error);
    res.status(500).json({ message: '获取自选股主力资金失败' });
  }
});

app.get('/stock_positions', (req, res) => {
  try {
    res.json(getStockPositions());
  } catch (error) {
    console.error('获取持仓列表失败:', error);
    res.status(500).json({ message: '获取持仓列表失败' });
  }
});

// 快进快出「资金净流入阈值动态调节」快照（2026-10-21 用户新增）：前端页面刷新时自动请求当前阈值
//（与 WebSocket fund_gate 推送互补——WS 负责回测完成后实时推送，本接口负责打开/刷新页面即取）
app.get('/emo_quick_fund_gate', (req, res) => {
  try {
    res.json({ success: true, data: emoQuickFundGateLive.getFundGateSnapshot() });
  } catch (error) {
    console.error('获取资金净流入动态阈值失败:', error);
    res.status(500).json({ success: false, message: '获取资金净流入动态阈值失败' });
  }
});

app.post('/add_stock_position', async (req, res) => {
  try {
    const { code, name, weight } = req.body;
    const result = addStockPosition(code, name, weight);
    res.json({
      message: result.success ? '添加成功' : (result.message || '添加失败'),
      success: result.success,
      // 回传新建持仓，前端可立即插入列表展示（无需等含外部资金接口的 /get_stock_position）
      position: result.position || null,
    });
  } catch (error) {
    console.error('添加失败:', error);
    res.status(500).json({ message: '添加失败' });
  }
});

app.post('/delete_stock_position', async (req, res) => {
  try {
    const { id } = req.body;
    const result = deleteStockPosition(id);
    res.json({ message: result.success ? '删除成功' : (result.message || '删除失败'), success: result.success });
  } catch (error) {
    console.error('删除失败:', error);
    res.status(500).json({ message: '删除失败' });
  }
});

// 更新某笔持仓的成本价（成本线价格），用于卖点诊断「跌破成本线」条件
app.post('/update_stock_position_cost', async (req, res) => {
  try {
    const { id, costPrice } = req.body;
    if (!id) {
      return res.status(400).json({ success: false, message: '持仓 id 不能为空' });
    }
    const result = updateStockPositionCost(id, costPrice);
    if (!result.success) {
      return res.status(400).json({ success: false, message: result.message || '更新失败' });
    }
    res.json({ success: true, message: '成本价已更新' });
  } catch (error) {
    console.error('更新持仓成本价失败:', error);
    res.status(500).json({ success: false, message: error.message || '更新失败' });
  }
});

// 更新某笔持仓的仓位（25/50/75/100）
app.post('/update_stock_position_weight', async (req, res) => {
  try {
    const { id, weight } = req.body;
    if (!id) {
      return res.status(400).json({ success: false, message: '持仓 id 不能为空' });
    }
    const result = updateStockPositionWeight(id, weight);
    if (!result.success) {
      return res.status(400).json({ success: false, message: result.message || '更新失败' });
    }
    res.json({ success: true, message: '仓位已更新' });
  } catch (error) {
    console.error('更新持仓仓位失败:', error);
    res.status(500).json({ success: false, message: error.message || '更新失败' });
  }
});

// 更新某笔持仓的买入日期 / 买入时间（2026-11-28 用户要求：持仓管理列表每笔可重新设置买入时间）
app.post('/update_stock_position_buy_time', async (req, res) => {
  try {
    const { id, buyDate, buyTime } = req.body;
    if (!id) {
      return res.status(400).json({ success: false, message: '持仓 id 不能为空' });
    }
    const result = updateStockPositionBuyTime(id, buyDate, buyTime);
    if (!result.success) {
      return res.status(400).json({ success: false, message: result.message || '更新失败' });
    }
    res.json({ success: true, message: '买入时间已更新', data: { buyDate: result.buyDate, buyTime: result.buyTime } });
  } catch (error) {
    console.error('更新持仓买入时间失败:', error);
    res.status(500).json({ success: false, message: error.message || '更新失败' });
  }
});

// 旧「顺/逆周期标记」接口已由统一卖点策略接口 /update_stock_position_sell_strategy 取代（2026-11-01 用户要求）

app.get('/diff2_day_stock_tline', async (req, res) => {
  try {
    const result = await diff2DayStockTline();
    res.json(result);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 获取某只持仓股票当日（或指定日期）的资金净流入流出时间序列
app.get('/stock_position_fund_flow', (req, res) => {
  try {
    const { code, date } = req.query;
    if (!code) {
      return res.status(400).json({ message: '缺少 code 参数' });
    }
    const result = getStockPositionFundFlow(code, date);
    res.json(result);
  } catch (error) {
    console.error('获取持仓资金流向失败:', error);
    res.status(500).json({ message: error.message || '获取数据失败' });
  }
});

app.get('/stock_position_analysis', (req, res) => {
  try {
    res.json(getStockPositionAnalysisData());
  } catch (error) {
    console.error('获取持仓分析失败:', error);
    res.status(500).json({ message: error.message || '获取持仓分析失败' });
  }
});

// 流水线管理
app.get('/get_stock_pipeline', (req, res) => {
  try {
    const { code } = req.query;
    if (code) {
      res.json(getStockPipeline(code));
    } else {
      res.json(getStockPipelineData());
    }
  } catch (error) {
    console.error('获取流水线数据失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

app.post('/update_stock_pipeline', (req, res) => {
  try {
    const { code, stage } = req.body;
    if (!code) return res.status(400).json({ message: '缺少 code 参数' });
    const result = updateStockPipeline(code, stage);
    res.json(result);
  } catch (error) {
    console.error('更新流水线失败:', error);
    res.status(500).json({ message: error.message || '更新失败' });
  }
});

// 持仓管理记录
app.get('/get_stock_records', (req, res) => {
  try {
    res.json(getStockRecords());
  } catch (error) {
    console.error('获取持仓记录失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 持仓收益
app.get('/get_position_returns', (req, res) => {
  try {
    res.json(getPositionReturns());
  } catch (error) {
    console.error('获取持仓收益失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

app.post('/save_position_return', (req, res) => {
  try {
    const { date, operations, totalReturn, principleViolated, score, review } = req.body;
    if (!date) {
      return res.status(400).json({ message: '缺少日期参数' });
    }
    const data = {
      operations: operations || [],
      totalReturn: totalReturn ?? null,
      principleViolated: principleViolated ?? false,
      score: score ?? null,
      review: review ?? '',
    };
    const result = savePositionReturn(date, data);
    res.json(result);
  } catch (error) {
    console.error('保存持仓收益失败:', error);
    res.status(500).json({ message: error.message || '保存失败' });
  }
});

app.post('/delete_position_return', (req, res) => {
  try {
    const { date } = req.body;
    if (!date) return res.status(400).json({ message: '缺少日期参数' });
    const result = deletePositionReturn(date);
    res.json(result);
  } catch (error) {
    console.error('删除持仓收益失败:', error);
    res.status(500).json({ message: error.message || '删除失败' });
  }
});

app.get('/classify_sector_blocks_daily', async (req, res) => {
  try {
    const blocksData = JSON.parse(require('fs').readFileSync(path.resolve(__dirname, './data/block_data_day_history.json'), 'utf8'));
    const result = await classifySectorBlocksDaily(blocksData);
    res.json(result);
  } catch (error) {
    console.error('获取数据失败:', error);
    res.status(500).json({ message: '获取数据失败' });
  }
});

// 通用采样函数已迁移至 service/ai.js

// 全局分析聚合接口：板块历史 + 板块资金变化 + 成交量
app.get('/global_analysis_data', (req, res) => {
  try {
    const result = generateAIContext();
    res.json(result);
  } catch (error) {
    console.error('获取全局分析数据失败:', error);
    res.status(500).json({ message: '获取全局分析数据失败' });
  }
});

// 获取 AI 市场风格分析
app.get('/get_market_style_analysis', (req, res) => {
  try {
    const data = getMarketStyleAnalysis();
    res.json(data);
  } catch (error) {
    res.status(500).json({ message: '获取分析数据失败' });
  }
});

// 更新 AI 市场风格分析
app.post('/update_market_style_analysis', (req, res) => {
  try {
    const { content } = req.body;
    const data = updateMarketStyleAnalysis(content);
    res.json(data);
  } catch (error) {
    res.status(500).json({ message: '保存分析数据失败' });
  }
});

// AI 引擎切换接口：获取 / 设置当前使用的 AI 引擎（deepseek / zhipu / local）
app.get('/ai_provider', (req, res) => {
  try {
    const list = aiSettings.getProviderList();
    const current = aiSettings.getProvider();
    res.json({ success: true, current, providers: list });
  } catch (error) {
    console.error('获取 AI 引擎配置失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取失败' });
  }
});

app.post('/ai_provider', async (req, res) => {
  try {
    const { provider } = req.body || {};
    if (!provider) {
      return res.status(400).json({ success: false, message: '缺少 provider 参数' });
    }
    const valid = aiSettings.PROVIDERS.find(p => p.key === provider);
    if (!valid) {
      return res.status(400).json({ success: false, message: `不支持的引擎: ${provider}` });
    }

    aiSettings.writeSettings(provider);
    console.log(`[aiProvider] 引擎切换为: ${provider}`);
    res.json({
      success: true,
      current: provider,
      message: `已切换到 ${valid.name}`,
    });
  } catch (error) {
    console.error('切换 AI 引擎失败:', error);
    res.status(500).json({ success: false, message: error.message || '切换失败' });
  }
});

// AI 流式代理接口（底层根据 aiProvider 配置自动切换 DeepSeek / 智谱）
app.post('/api/zhipu_chat', async (req, res) => {
  try {
    const { content, context } = req.body || {};
    const userContent = content || '分析一下今天 A 股的行情';
    const provider = getActiveProvider();

    // 设置 SSE 响应头
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    // 构建消息列表：系统提示 + 上下文数据 + 用户问题
    const messages = [
      { role: 'system', content: '你是一个专业的A股市场分析师，请基于宏观、资金面、板块轮动等维度进行分析。' }
    ];
    if (context) {
      messages.push({
        role: 'system',
        content: `以下是今日市场的实时数据，请结合这些数据进行分析：\n${typeof context === 'string' ? context : JSON.stringify(context)}`
      });
    }
    messages.push({ role: 'user', content: userContent });

    const response = await fetch(provider.apiUrl, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(buildRequestBody({
        messages,
        temperature: 1.0,
        stream: true,
        thinking: false, // 聊天场景关闭思考，保证流式响应即时性
      })),
    });

    if (!response.ok) {
      res.write(`data: ${JSON.stringify({ error: `${provider.name}API请求失败: ${response.status}` })}\n\n`);
      res.end();
      return;
    }

    // 透传流式数据
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(decoder.decode(value));
    }
    res.end();
  } catch (error) {
    console.error('AI请求异常:', error);
    if (!res.headersSent) {
      res.status(500).json({ message: 'AI请求异常' });
    } else {
      res.write(`data: ${JSON.stringify({ error: error.message })}\n\n`);
      res.end();
    }
  }
});

app.get('/fund_snapshot/dates', (req, res) => {
  try {
    const dates = getAvailableDates();
    res.json({ success: true, data: dates });
  } catch (error) {
    console.error('获取快照日期列表失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/fund_snapshot/latest_date', (req, res) => {
  try {
    const date = getLatestSnapshotDate();
    res.json({ success: true, data: date });
  } catch (error) {
    console.error('获取最新快照日期失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/fund_snapshot/data', (req, res) => {
  try {
    const date = req.query.date;
    if (!date) {
      return res.status(400).json({ success: false, message: '缺少 date 参数' });
    }
    const data = getSnapshotData(date);
    if (!data) {
      return res.status(404).json({ success: false, message: '未找到该日期的快照数据' });
    }
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取快照数据失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/fund_snapshot/save', (req, res) => {
  try {
    const result = saveDailySnapshots();
    res.json({ success: true, message: '快照保存成功', data: result });
  } catch (error) {
    console.error('手动保存快照失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/fupan/notes', (req, res) => {
  try {
    const notes = getAllFupanNotes();
    res.json({ success: true, data: notes });
  } catch (error) {
    console.error('获取复盘笔记列表失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/fupan/note', (req, res) => {
  try {
    const date = req.query.date;
    if (!date) {
      return res.status(400).json({ success: false, message: '缺少 date 参数' });
    }
    const note = getFupanNoteByDate(date);
    res.json({ success: true, data: note });
  } catch (error) {
    console.error('获取复盘笔记失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/fupan/save', (req, res) => {
  try {
    const { date, title, content, tag, tagColor } = req.body;
    if (!date) {
      return res.status(400).json({ success: false, message: '缺少 date 参数' });
    }
    const result = saveFupanNote({ date, title: title || '', content: content || '', tag, tagColor });
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('保存复盘笔记失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/fupan/note', (req, res) => {
  try {
    const date = req.query.date;
    if (!date) {
      return res.status(400).json({ success: false, message: '缺少 date 参数' });
    }
    const result = deleteFupanNote(date);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('删除复盘笔记失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/fupan/index_tline', async (req, res) => {
  try {
    const date = req.query.date;
    if (!date) {
      return res.status(400).json({ success: false, message: '缺少 date 参数' });
    }
    const data = await getIndexTlineByDate(date);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取指数分时数据失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/fupan/personal_feelings', (req, res) => {
  try {
    const date = req.query.date;
    if (!date) {
      return res.status(400).json({ success: false, message: '缺少 date 参数' });
    }
    const data = getPersonalFeelings(date);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取个人感受记录失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/fupan/personal_feelings', (req, res) => {
  try {
    const { date, records } = req.body;
    if (!date) {
      return res.status(400).json({ success: false, message: '缺少 date 参数' });
    }
    const result = savePersonalFeelings({ date, records: records || [] });
    if (result.success) {
      res.json({ success: true, data: { date: result.date, records: result.records } });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('保存个人感受记录失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 盘中反思弹窗：固定问题答案的读取与保存（每20分钟弹出一次，按日期+时段存储）
app.get('/fupan/trading_reflections', (req, res) => {
  try {
    const { date, time } = req.query;
    if (!date) {
      return res.status(400).json({ success: false, message: '缺少 date 参数' });
    }
    const data = getTradingReflections(date, time);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取盘中反思记录失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/fupan/trading_reflections', (req, res) => {
  try {
    const { date, time, answers } = req.body;
    if (!date) {
      return res.status(400).json({ success: false, message: '缺少 date 参数' });
    }
    const result = saveTradingReflection({ date, time, answers: answers || {} });
    if (result.success) {
      res.json({ success: true, data: { date: result.date, time: result.time, answers: result.answers } });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('保存盘中反思记录失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==================== 主升诊断（2026-12-18 用户新增） ====================
// 结构化诊断结果按交易日持久化，落盘 data/zhusheng_diagnosis_state.json（key=YYYYMMDD，value={ result: { raw, parsed, updatedAt } | null }）
const zhuShengStateFile = path.resolve(__dirname, './data/zhusheng_diagnosis_state.json');

const readZhuShengState = () => {
  try {
    if (!fs.existsSync(zhuShengStateFile)) return {};
    const raw = JSON.parse(fs.readFileSync(zhuShengStateFile, 'utf-8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) {
    return {};
  }
};

app.get('/zhusheng_diagnosis/state', (req, res) => {
  try {
    const date = String(req.query.date || beijingToday()).replace(/-/g, '');
    const hit = readZhuShengState()[date];
    res.json({ success: true, date, data: { result: hit?.result || null } });
  } catch (error) {
    console.error('获取主升诊断结果失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/zhusheng_diagnosis/state', (req, res) => {
  try {
    const date = String(req.body?.date || beijingToday()).replace(/-/g, '');
    if (!/^\d{8}$/.test(date)) {
      return res.status(400).json({ success: false, message: 'date 参数格式错误' });
    }
    const result = req.body?.result ?? null;
    const state = readZhuShengState();
    if (result == null) {
      delete state[date];
    } else {
      state[date] = { result };
    }
    const tmpFile = `${zhuShengStateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2));
    fs.renameSync(tmpFile, zhuShengStateFile);
    res.json({ success: true, date, data: { result } });
  } catch (error) {
    console.error('保存主升诊断结果失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 主升诊断提示词（可编辑文案）持久化，落盘 data/zhusheng_diagnosis_prompt.json（单份全局文案）
const zhuShengPromptFile = path.resolve(__dirname, './data/zhusheng_diagnosis_prompt.json');

app.get('/zhusheng_diagnosis/prompt', (req, res) => {
  try {
    let hit = null;
    if (fs.existsSync(zhuShengPromptFile)) {
      hit = JSON.parse(fs.readFileSync(zhuShengPromptFile, 'utf-8'));
    }
    res.json({ success: true, content: hit?.content || '', updatedAt: hit?.updatedAt || null });
  } catch (error) {
    console.error('获取主升诊断提示词失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/zhusheng_diagnosis/prompt', (req, res) => {
  try {
    const content = String(req.body?.content ?? '');
    const payload = { content, updatedAt: new Date().toISOString() };
    const tmpFile = `${zhuShengPromptFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2));
    fs.renameSync(tmpFile, zhuShengPromptFile);
    res.json({ success: true, updatedAt: payload.updatedAt });
  } catch (error) {
    console.error('保存主升诊断提示词失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 主升诊断：AI 转发请求（2026-12-19 用户新增）
// 前端点击「豆包分析 / 千问分析」→ 把完整数据+提示词+输出要求 POST 到此；
// 后端经 WS 广播 { type:'zhusheng_ai_request', reqId, platform, prompt } 给「AI 转发」浏览器扩展；
// 扩展自动打开对应平台新对话、填入并发送、等待完成后回传 zhusheng_ai_result，后端再广播给前端抽屉渲染。
app.post('/zhusheng_diagnosis/ai_request', (req, res) => {
  try {
    const platform = String(req.body?.platform || '').trim().toLowerCase();
    if (!['doubao', 'qwen'].includes(platform)) {
      return res.status(400).json({ success: false, message: 'platform 仅支持 doubao / qwen' });
    }
    const prompt = String(req.body?.prompt || '');
    if (!prompt.trim()) {
      return res.status(400).json({ success: false, message: 'prompt 不能为空' });
    }
    const reqId = `zsa_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const extensionConnected = typeof wsServer.aiExtensionConnected === 'function'
      ? wsServer.aiExtensionConnected()
      : false;
    wsServer.broadcast({ type: 'zhusheng_ai_request', reqId, platform, prompt, ts: Date.now() });
    console.log(`[主升诊断] AI 转发请求已广播 platform=${platform} reqId=${reqId} 插件在线=${extensionConnected}`);
    res.json({ success: true, reqId, platform, extensionConnected });
  } catch (error) {
    console.error('广播主升诊断 AI 转发请求失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==================== AI 战略（2026-12-18 用户新增） ====================
// 聚合战略阶段判断与战术制定所需的全部市场数据，供前端「复制提示词+数据」使用
app.get('/ai_strategy/context', async (req, res) => {
  try {
    const data = await getAiStrategyContext();
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取AI战略数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取AI战略数据失败' });
  }
});

// 读取已粘贴解析的阶段 / 战术分析结果
app.get('/ai_strategy/state', (req, res) => {
  try {
    res.json({ success: true, data: getAiStrategyState() });
  } catch (error) {
    console.error('获取AI战略分析状态失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取AI战略分析状态失败' });
  }
});

// 保存阶段 + 战术合并分析结果（result 传 null 表示清空）
app.post('/ai_strategy/state', (req, res) => {
  try {
    const body = req.body || {};
    const payload = {};
    if (Object.prototype.hasOwnProperty.call(body, 'result')) payload.result = body.result;
    const saved = saveAiStrategyState(payload);
    res.json({ success: true, data: saved });
  } catch (error) {
    console.error('保存AI战略分析状态失败:', error);
    res.status(500).json({ success: false, message: error.message || '保存AI战略分析状态失败' });
  }
});

// ==================== AI 战略 - 历史探查 ====================
// 聚合历史探查提示词所需的全部数据：三大指数 100 天 K 线/分时、全部历史科技情绪/成交量/资金、今日实时数据
app.get('/ai_strategy/history_context', async (req, res) => {
  try {
    const data = await getAiStrategyHistoryContext();
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取AI战略历史探查数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取AI战略历史探查数据失败' });
  }
});

// 读取已解析的历史探查分析结果
app.get('/ai_strategy/history_state', (req, res) => {
  try {
    res.json({ success: true, data: getAiStrategyHistoryState() });
  } catch (error) {
    console.error('获取AI战略历史探查状态失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取AI战略历史探查状态失败' });
  }
});

// 保存历史探查分析结果（result 传 null 表示清空）
app.post('/ai_strategy/history_state', (req, res) => {
  try {
    const body = req.body || {};
    const payload = {};
    if (Object.prototype.hasOwnProperty.call(body, 'result')) payload.result = body.result;
    const saved = saveAiStrategyHistoryState(payload);
    res.json({ success: true, data: saved });
  } catch (error) {
    console.error('保存AI战略历史探查状态失败:', error);
    res.status(500).json({ success: false, message: error.message || '保存AI战略历史探查状态失败' });
  }
});

// 指定历史日期的三大指数完整分时（用于渲染相似日分时图）
app.get('/ai_strategy/history_tline', async (req, res) => {
  try {
    const data = await getHistoryDayTline(req.query.date);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取历史日期指数分时失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取历史日期指数分时失败' });
  }
});

// 当前市场快照（创业板/科创板涨幅、科技情绪、主力资金净流入、两市成交额），用于个人感受记录自动填充
app.get('/fupan/market_snapshot', async (req, res) => {
  try {
    const data = await getMarketSnapshot();
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取市场快照失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 今日交易计划
app.get('/fupan/today_plan', (req, res) => {
  try {
    const data = getTodayPlan();
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取今日计划失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/fupan/today_plan', (req, res) => {
  try {
    const { content } = req.body;
    const result = saveTodayPlan({ content });
    if (result.success) {
      res.json({ success: true, data: result.data });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('保存今日计划失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 每日看盘计划（todayplan.js）：查询当前计划与已触发状态
app.get('/todayplan', (req, res) => {
  try {
    res.json({ success: true, data: todayPlanMonitor.getDisplayData() });
  } catch (error) {
    console.error('获取看盘计划失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 手动触发一次看盘计划判定并广播 WS（带 mock 标记，不写已触发状态）
app.post('/todayplan/trigger', async (req, res) => {
  try {
    const checkpointId = req.body?.checkpointId;
    const data = await todayPlanMonitor.triggerNow(checkpointId, { mock: true });
    res.json({ success: true, data });
  } catch (error) {
    console.error('触发看盘计划判定失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 指数叠加分时 - 分组管理
app.get('/indexOverlayGroup/list', (req, res) => {
  try {
    const groups = getAllIndexOverlayGroups();
    res.json({ success: true, data: groups });
  } catch (error) {
    console.error('获取指数叠加分组失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/indexOverlayGroup/save', (req, res) => {
  try {
    const { id, title, description, dates } = req.body;
    const result = saveIndexOverlayGroup({ id, title, description, dates });
    if (result.success) {
      res.json({ success: true, data: result.group });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('保存指数叠加分组失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/indexOverlayGroup/delete', (req, res) => {
  try {
    const id = req.query.id;
    if (!id) {
      return res.status(400).json({ success: false, message: '缺少 id 参数' });
    }
    const result = deleteIndexOverlayGroup(id);
    if (result.success) {
      res.json({ success: true });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('删除指数叠加分组失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 叠加分时观察 - 股票分组管理
app.get('/overlayStockGroup/list', (req, res) => {
  try {
    const groups = getAllOverlayStockGroups();
    res.json({ success: true, data: groups });
  } catch (error) {
    console.error('获取叠加分时股票分组失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/overlayStockGroup/save', (req, res) => {
  try {
    const { id, name, stocks } = req.body;
    const result = saveOverlayStockGroup({ id, name, stocks });
    if (result.success) {
      res.json({ success: true, data: result.group });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('保存叠加分时股票分组失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/overlayStockGroup/delete', (req, res) => {
  try {
    const id = req.query.id;
    if (!id) {
      return res.status(400).json({ success: false, message: '缺少 id 参数' });
    }
    const result = deleteOverlayStockGroup(id);
    if (result.success) {
      res.json({ success: true });
    } else {
      res.status(500).json({ success: false, message: result.error });
    }
  } catch (error) {
    console.error('删除叠加分时股票分组失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 容灾诊断
app.get('/disaster_recovery/check', async (req, res) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const result = await runDisasterRecoveryCheck({ refresh });
    res.json(result);
  } catch (error) {
    console.error('容灾诊断失败:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 策略中心 - 获取策略命中记录
app.get('/strategy_signals', (req, res) => {
  try {
    const records = getStrategyRecords();
    res.json(records);
  } catch (error) {
    console.error('获取策略信号失败:', error);
    res.status(500).json({ message: error.message || '获取策略信号失败' });
  }
});

// 策略中心 - 标记单条已读
app.post('/strategy_signals/read', (req, res) => {
  try {
    const { id } = req.body;
    if (!id) {
      return res.status(400).json({ message: '缺少 id 参数' });
    }
    const success = markStrategyRead(id);
    res.json({ message: success ? '已标记为已读' : '未找到对应记录', success });
  } catch (error) {
    console.error('标记策略已读失败:', error);
    res.status(500).json({ message: error.message || '标记已读失败' });
  }
});

// 策略中心 - 全部标记已读
app.post('/strategy_signals/read_all', (req, res) => {
  try {
    const success = markAllStrategiesRead();
    res.json({ message: success ? '已全部标记为已读' : '没有未读记录', success });
  } catch (error) {
    console.error('全部标记已读失败:', error);
    res.status(500).json({ message: error.message || '全部标记已读失败' });
  }
});

// 策略中心 - 获取策略定义说明
app.get('/strategy_definitions', (req, res) => {
  try {
    const definitions = getStrategyDefinitions();
    res.json(definitions);
  } catch (error) {
    console.error('获取策略定义失败:', error);
    res.status(500).json({ message: error.message || '获取策略定义失败' });
  }
});

// WS 弹卡对账（2026-11-09 用户新增）：返回近 12 小时内所有 open:true 的弹卡类广播（含 aid）。
// 前端在 WS 连上 / 页面重新可见时拉取本接口，与本地「已弹」记录（localStorage 按 aid）比对，漏弹的补弹
app.get('/pending_alerts', (req, res) => {
  try {
    res.json(wsServer.getPendingAlerts());
  } catch (error) {
    console.error('获取待对账弹卡失败:', error);
    res.status(500).json({ message: error.message || '获取待对账弹卡失败' });
  }
});

// 策略中心命中提醒 MOCK：随机取一个内置策略构造命中信号，经与实盘完全一致的
// WS 链路（type:'strategy_signal'，open:true）推送前端全局卡片；不写 records、不发飞书
app.post('/debug/mock_strategy_signal', (req, res) => {
  try {
    res.json(mockStrategySignal());
  } catch (error) {
    console.error('MOCK 策略中心命中失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 策略中心命中失败' });
  }
});

// 买点预热 MOCK（2026-11-15）：kind = tech | extreme_win | wash_fusion
// 绕过预热条件与当日去重，直接经 WS 广播 type:'buy_point_preheat'（open:true）弹出预热卡片
app.post('/debug/mock_preheat', (req, res) => {
  try {
    const kind = String(req.body?.kind || '').trim();
    res.json(debugMock.mockBuyPointPreheat(kind));
  } catch (error) {
    console.error('MOCK 买点预热失败:', error);
    res.json({ success: false, error: error.message || 'MOCK 买点预热失败' });
  }
});

// 策略回测 - 获取可回测日期
app.get('/backtest/dates', (req, res) => {
  try {
    const dates = getBacktestAvailableDates();
    res.json(dates);
  } catch (error) {
    console.error('获取可回测日期失败:', error);
    res.status(500).json({ message: error.message || '获取可回测日期失败' });
  }
});

// 策略回测 - 执行回测
app.get('/backtest/run', async (req, res) => {
  try {
    const { date, strategies } = req.query;
    if (!date) {
      return res.status(400).json({ message: '请选择回测日期' });
    }
    
    let strategyIds = null;
    if (strategies) {
      strategyIds = strategies.split(',').filter(s => s);
    }
    
    const result = await runBacktest(date, strategyIds);
    res.json(result);
  } catch (error) {
    console.error('回测执行失败:', error);
    res.status(500).json({ message: error.message || '回测执行失败' });
  }
});

// 策略回测 - 获取策略列表
app.get('/backtest/strategies', (req, res) => {
  try {
    res.json(Object.values(STRATEGY_DEFINITIONS));
  } catch (error) {
    console.error('获取策略列表失败:', error);
    res.status(500).json({ message: error.message || '获取策略列表失败' });
  }
});

// 策略回测 - AI 诊断（运行回测 + 调用 AI 大模型分析，返回严格 JSON）
app.post('/backtest/ai_run', async (req, res) => {
  try {
    const { date, strategies } = req.body || {};
    if (!date) {
      return res.status(400).json({ success: false, message: '请选择回测日期' });
    }
    let strategyIds = null;
    if (strategies && Array.isArray(strategies) && strategies.length > 0) {
      strategyIds = strategies;
    } else if (typeof strategies === 'string') {
      strategyIds = strategies.split(',').filter(s => s);
    }
    const result = await runStrategyAiDiagnosis(date, strategyIds);
    if (result.success === false) {
      return res.json(result);
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 诊断回测失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 诊断回测失败' });
  }
});

// 策略回测 - 获取 AI 诊断上下文（用于拷贝上下文功能）
app.post('/backtest/get_context', async (req, res) => {
  try {
    const { date, strategies } = req.body || {};
    if (!date) {
      return res.status(400).json({ success: false, message: '请选择回测日期' });
    }
    let strategyIds = null;
    if (strategies && Array.isArray(strategies) && strategies.length > 0) {
      strategyIds = strategies;
    } else if (typeof strategies === 'string') {
      strategyIds = strategies.split(',').filter(s => s);
    }
    const result = await getStrategyAiDiagnosisContext(date, strategyIds);
    if (result.success === false) {
      return res.json(result);
    }
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('获取 AI 诊断上下文失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取 AI 诊断上下文失败' });
  }
});

// 训练营 - 获取可回放日期
app.get('/training_camp/dates', (req, res) => {
  try {
    const dates = getTrainingCampDates();
    res.json(dates);
  } catch (error) {
    console.error('获取训练营日期失败:', error);
    res.status(500).json({ message: error.message || '获取训练营日期失败' });
  }
});

// 训练营 - 获取某日期全量回放数据
app.get('/training_camp/data', async (req, res) => {
  try {
    const { date } = req.query;
    if (!date) {
      return res.status(400).json({ success: false, message: '请选择回放日期' });
    }
    const result = await loadTrainingCampData(date);
    // 板块高潮 / 预高潮标记：旧缓存按需补算（与盯盘页重点板块同口径），供回放页板块涨跌幅卡片展示
    await ensureCampBlockClimaxMarks(String(date), result);
    res.json(result);
  } catch (error) {
    console.error('获取训练营回放数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取训练营回放数据失败' });
  }
});

// 训练营 - 板块成分股分钟级涨幅（板块涨跌幅卡片 hover 时按需拉取，供回放时间点展示成分股实时涨幅）
app.get('/training_camp/block_stocks', async (req, res) => {
  try {
    const { date, block } = req.query;
    if (!date || !block) {
      return res.status(400).json({ success: false, message: '缺少日期或板块名' });
    }
    const stocks = await getTrainingCampBlockStocks(String(date), String(block));
    res.json({ success: true, stocks });
  } catch (error) {
    console.error('获取训练营板块成分股失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取训练营板块成分股失败' });
  }
});

// 训练营 - 模式筛选（独立存储，2026-12-06）：与线上 /get_strategy_modes 完全隔离，
// 只影响训练营回放页的买卖点卡片提醒，不改变线上诊断/飞书所用的策略模式
app.get('/training_camp/strategy_mode', (req, res) => {
  res.json({
    success: true,
    data: {
      mode: getTrainingCampMode(),
      // modes 为多选列表原始值（空数组表示单模式），避免前端把单模式误判为多选
      modes: getTrainingCampMultiModes(),
      multi: isTrainingCampMultiMode(),
    },
  });
});

app.post('/training_camp/strategy_mode', (req, res) => {
  try {
    const mode = setTrainingCampMode(req.body?.mode);
    res.json({ success: true, data: { mode, modes: getTrainingCampMultiModes(), multi: isTrainingCampMultiMode() } });
  } catch (error) {
    console.error('设置训练营策略模式失败:', error);
    res.status(500).json({ success: false, message: error.message || '设置失败' });
  }
});

app.post('/training_camp/strategy_modes', (req, res) => {
  try {
    const modes = setTrainingCampModes(req.body?.modes);
    res.json({ success: true, data: { modes, multi: modes.length > 0, mode: getTrainingCampMode() } });
  } catch (error) {
    console.error('设置训练营多选模式失败:', error);
    res.status(500).json({ success: false, message: error.message || '设置失败' });
  }
});

// 训练营 - 当日买点信号（按所选模式逐个复用线上买点逻辑，返回全天命中时点供回放弹卡）
app.post('/training_camp/buy_signals', async (req, res) => {
  try {
    const { date, modes } = req.body || {};
    if (!date) return res.status(400).json({ success: false, message: '缺少回放日期' });
    const signals = await getTrainingCampBuySignals(String(date), modes);
    res.json({ success: true, signals });
  } catch (error) {
    console.error('训练营买点信号诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '买点信号诊断失败' });
  }
});

// 训练营 - 当前时点各模式买点诊断（手动诊断按钮）
app.post('/training_camp/buy_diagnosis', async (req, res) => {
  try {
    const { date, minute, modes } = req.body || {};
    if (!date || minute == null) return res.status(400).json({ success: false, message: '缺少日期或时点' });
    const results = await getTrainingCampBuyDiagnosis(String(date), Number(minute), modes);
    res.json({ success: true, results });
  } catch (error) {
    console.error('训练营买点诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '买点诊断失败' });
  }
});

// 训练营 - 模拟持仓卖点诊断（极致胜率 / 首板·二板起爆复用线上卖点函数，按回放日期+分钟评估）
app.post('/training_camp/sell_diagnosis', async (req, res) => {
  try {
    const { date, minute, positions } = req.body || {};
    if (!date || minute == null) return res.status(400).json({ success: false, message: '缺少日期或时点' });
    const results = await diagnoseTrainingCampSell(String(date), Number(minute), positions);
    res.json({ success: true, results });
  } catch (error) {
    console.error('训练营卖点诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '卖点诊断失败' });
  }
});

// 训练营 - 获取分组列表
app.get('/training_camp/groups', (req, res) => {
  try {
    const groups = getTrainingCampGroups();
    res.json(groups);
  } catch (error) {
    console.error('获取训练营分组失败:', error);
    res.status(500).json({ message: error.message || '获取训练营分组失败' });
  }
});

// 训练营 - 新增/更新分组
app.post('/training_camp/groups', (req, res) => {
  try {
    const group = req.body || {};
    if (!group.name) {
      return res.status(400).json({ message: '分组名称不能为空' });
    }
    const saved = saveTrainingCampGroup(group);
    res.json(saved);
  } catch (error) {
    console.error('保存训练营分组失败:', error);
    res.status(500).json({ message: error.message || '保存训练营分组失败' });
  }
});

// 训练营 - 删除分组
app.delete('/training_camp/groups/:id', (req, res) => {
  try {
    const { id } = req.params;
    deleteTrainingCampGroup(id);
    res.json({ success: true });
  } catch (error) {
    console.error('删除训练营分组失败:', error);
    res.status(500).json({ message: error.message || '删除训练营分组失败' });
  }
});

// 训练营 - 回测随笔：读取某策略的富文本笔记（每个策略独立一篇，未写过时返回空内容）
app.get('/training_camp/backtest/note', (req, res) => {
  try {
    const { strategyId } = req.query;
    if (!strategyId) {
      return res.status(400).json({ success: false, message: '参数错误：缺少 strategyId' });
    }
    const note = getBacktestNote(strategyId);
    res.json({ success: true, strategyId, content: note?.content || '', updatedAt: note?.updatedAt || null });
  } catch (error) {
    console.error('获取回测随笔失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取回测随笔失败' });
  }
});

// 训练营 - 回测随笔：保存某策略的富文本笔记（Markdown），下次打开同一策略时回显
app.post('/training_camp/backtest/note', (req, res) => {
  try {
    const { strategyId, content } = req.body || {};
    if (!strategyId) {
      return res.status(400).json({ success: false, message: '参数错误：缺少 strategyId' });
    }
    const saved = saveBacktestNote(strategyId, content);
    res.json({ success: true, ...saved });
  } catch (error) {
    console.error('保存回测随笔失败:', error);
    res.status(500).json({ success: false, message: error.message || '保存回测随笔失败' });
  }
});

// 训练营 - 日常回测策略配置（用户在前端「策略分类 → 日常回测」弹窗中勾选的策略，点该 Tag 时只回测这些策略）
app.get('/training_camp/backtest/daily_strategies', (req, res) => {
  try {
    res.json({ success: true, ids: getDailyBacktestStrategies() });
  } catch (error) {
    console.error('获取日常回测策略失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取日常回测策略失败' });
  }
});

app.post('/training_camp/backtest/daily_strategies', (req, res) => {
  try {
    const { ids } = req.body || {};
    if (!Array.isArray(ids)) {
      return res.status(400).json({ success: false, message: '参数错误：ids 需为策略 id 数组' });
    }
    const clean = Array.from(new Set(ids.map(s => String(s).trim()).filter(Boolean)));
    const unknown = clean.filter(id => !STRATEGIES[id]);
    if (unknown.length > 0) {
      return res.status(400).json({ success: false, message: `未知策略: ${unknown.join(', ')}` });
    }
    res.json({ success: true, ids: saveDailyBacktestStrategies(clean) });
  } catch (error) {
    console.error('保存日常回测策略失败:', error);
    res.status(500).json({ success: false, message: error.message || '保存日常回测策略失败' });
  }
});

// 训练营 - 买卖点历史回测（异步任务：按日期逐个加载回放数据并跑买卖点，耗时较长）
// 支持多策略；结果按 策略+日期范围 缓存到 data/backtest_results，覆盖旧文件
const buySellBacktestTasks = new Map(); // taskId -> { status, progress, result, error }
app.post('/training_camp/backtest', async (req, res) => {
  try {
    const { startDate, endDate, strategy, force, excludeCodes, unlimited, noCache } = req.body || {};
    if (!startDate || !endDate || !/^\d{8}$/.test(startDate) || !/^\d{8}$/.test(endDate)) {
      return res.status(400).json({ success: false, message: '参数错误：startDate/endDate 需为 YYYYMMDD' });
    }
    if (startDate > endDate) {
      return res.status(400).json({ success: false, message: '开始日期不能晚于结束日期' });
    }
    const strategyId = STRATEGIES[strategy] ? strategy : Object.keys(STRATEGIES)[0];
    // 无限仓位测试（2026-11-01 用户新增）：不受账户持仓占用限制，不同股票可同时买入（同一股票仍只持一份），
    // 结果使用独立缓存键（strategyId + __unlimited），与常规回测缓存互不影响
    const isUnlimited = unlimited === true || unlimited === '1' || unlimited === 1;
    const cacheStrategyId = isUnlimited ? `${strategyId}__unlimited` : strategyId;
    // 震荡测试（前端勾选隐藏个股后重跑）：excludeCodes 非空时跳过缓存读取，且结果不写入缓存（一次性，刷新即失效）
    const excludeList = Array.isArray(excludeCodes)
      ? excludeCodes.filter(c => typeof c === 'string' && c.trim()).map(c => c.trim())
      : [];
    const isOscTest = excludeList.length > 0;
    // noCache（2026-12-26 用户新增「模式诊断」当日实时回测）：跳过缓存读取与写入——
    // 盘中跑「今天」的回测是半日快照，落缓存会让后续 BacktestDrawer 无 force 重跑读到盘中残缺结果
    const isNoCache = noCache === true || noCache === '1';
    // 命中缓存则直接返回，不再重复回测（force=true 时忽略缓存强制重跑）
    const cached = (force || isOscTest || isNoCache) ? null : readCachedBacktest(cacheStrategyId, startDate, endDate);
    if (cached) {
      // 旧缓存无「买入当日收益」字段：读取时补写（缓存文件本身不落盘该字段，兼容旧缓存）
      await attachBuyDayReturn(cached.trades);
      await attachBuyDayReturn(cached.currentHoldings);
      if (cached.currentHolding) await attachBuyDayReturn([cached.currentHolding]);
      for (const st of cached.stocks || []) {
        await attachBuyDayReturn(st.trades);
        if (st.holding) await attachBuyDayReturn([st.holding]);
      }
      return res.json({ success: true, cached: true, strategy: strategyId, unlimited: isUnlimited, taskId: null, elapsedSec: 0, result: cached });
    }
    const taskId = `bt${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    // createdAt/doneAt：本次回测耗时（前端在「回测策略」label 下展示）
    buySellBacktestTasks.set(taskId, { status: 'running', progress: { current: 0, total: 0, date: '', status: '' }, result: null, error: null, createdAt: Date.now(), doneAt: null });
    // 异步执行，避免阻塞事件循环
    runRangeBacktest(startDate, endDate, strategyId, (progress) => {
      const task = buySellBacktestTasks.get(taskId);
      if (task) task.progress = progress;
    }, { excludeCodes: excludeList, unlimited: isUnlimited }).then(result => {
      const task = buySellBacktestTasks.get(taskId);
      if (task) { task.status = 'done'; task.result = result; task.doneAt = Date.now(); }
      if (result?.success && !isOscTest && !isNoCache) writeCachedBacktest(cacheStrategyId, startDate, endDate, result);
    }).catch(err => {
      const task = buySellBacktestTasks.get(taskId);
      if (task) { task.status = 'error'; task.error = err.message || String(err); task.doneAt = Date.now(); }
    });
    res.json({ success: true, cached: false, strategy: strategyId, taskId });
  } catch (error) {
    console.error('创建买卖点回测任务失败:', error);
    res.status(500).json({ success: false, message: error.message || '创建买卖点回测任务失败' });
  }
});

app.get('/training_camp/backtest/status/:taskId', (req, res) => {
  try {
    const { taskId } = req.params;
    const task = buySellBacktestTasks.get(taskId);
    if (!task) {
      return res.status(404).json({ success: false, message: '回测任务不存在或已过期' });
    }
    // 本次回测耗时（秒，保留 1 位小数）：结束时为总耗时，运行中为已耗时（前端实时展示）
    const elapsedSec = task.createdAt
      ? parseFloat((((task.doneAt || Date.now()) - task.createdAt) / 1000).toFixed(1))
      : null;
    res.json({ success: true, status: task.status, progress: task.progress, result: task.result ? attachHoldingDays(task.result) : null, error: task.error, elapsedSec });
  } catch (error) {
    console.error('查询买卖点回测任务失败:', error);
    res.status(500).json({ success: false, message: error.message || '查询任务状态失败' });
  }
});

// 实时查询某只股票的双指数 3 日线斜率门禁判定结果（前端买点诊断用，无状态）
// 传参：code=sh688361&date=20260918&minute=1455
// 返回：{ trackedIndex, cybGate, starGate, gatePassed, allowedMarkets }
app.get('/api/index-slope-gate', async (req, res) => {
  try {
    const { code, date, minute } = req.query || {};
    if (!code) return res.status(400).json({ success: false, message: '缺少 code 参数' });
    const dateStr = date || beijingToday();
    const minuteStr = minute || (() => {
      const now = new Date(Date.now() + 8 * 3600 * 1000);
      const h = String(now.getHours()).padStart(2, '0');
      const m = String(now.getMinutes()).padStart(2, '0');
      return `${h}${m}`;
    })();
    const result = await queryLiveIndexGate(code, dateStr, minuteStr);
    res.json({ success: true, date: dateStr, minute: minuteStr, ...result });
  } catch (error) {
    console.error('查询双指数斜率门禁失败:', error);
    res.status(500).json({ success: false, message: error.message || '查询门禁失败' });
  }
});

// 查询某策略+日期范围是否已有缓存结果（抽屉打开时可据此直接展示，无需重新回测）
app.get('/training_camp/backtest/cache', async (req, res) => {
  try {
    const { startDate, endDate, strategy } = req.query || {};
    if (!startDate || !endDate) {
      return res.status(400).json({ success: false, message: '参数错误：startDate/endDate 缺失' });
    }
    const strategyId = STRATEGIES[strategy] ? strategy : Object.keys(STRATEGIES)[0];
    const cached = readCachedBacktest(strategyId, String(startDate), String(endDate));
    if (cached) {
      // 「买入当日收益」为 2026-10-10 新增字段：历史缓存文件不落盘该字段，读取时按买入日收盘价就地补写
      //（与 attachHoldingDays 同样的「读取时注入」口径，缓存文件本身不变）
      const needsBuyDay = (arr) => Array.isArray(arr) && arr.some(t => t && t.buyDayReturn === undefined);
      const stocksNeed = (cached.stocks || []).some(st => needsBuyDay(st.trades) || (st.holding && st.holding.buyDayReturn === undefined));
      if (needsBuyDay(cached.trades) || needsBuyDay(cached.currentHoldings) || (cached.currentHolding && cached.currentHolding.buyDayReturn === undefined) || stocksNeed) {
        await attachBuyDayReturn(cached.trades);
        await attachBuyDayReturn(cached.currentHoldings);
        if (cached.currentHolding) await attachBuyDayReturn([cached.currentHolding]);
        for (const st of cached.stocks || []) {
          await attachBuyDayReturn(st.trades);
          if (st.holding) await attachBuyDayReturn([st.holding]);
        }
      }
      return res.json({ success: true, cached: true, strategy: strategyId, result: cached });
    }
    res.json({ success: true, cached: false, strategy: strategyId });
  } catch (error) {
    console.error('查询回测缓存失败:', error);
    res.status(500).json({ success: false, message: error.message || '查询缓存失败' });
  }
});

// ---------- 买卖点回测 - 全量回测（后台执行 script/backtest-worker.js：清空回测缓存 → 预热日K → 并行预构建 → 并行跑全部策略 → 自动汇总生成回测报告）----------
// 单例任务：同一时刻只允许一个 worker 进程；进度经 stdout/stderr 捕获为日志尾部的环形缓冲
const backtestWorkerJob = { status: 'idle', startedAt: null, endedAt: null, exitCode: null, logTail: [] };
const BACKTEST_WORKER_LOG_MAX = 120;

app.post('/training_camp/backtest/worker', (req, res) => {
  try {
    if (backtestWorkerJob.status === 'running') {
      return res.json({ success: true, running: true, startedAt: backtestWorkerJob.startedAt, message: '全量回测已在进行中' });
    }
    if (trendDiagnosisJob.status === 'running') {
      return res.json({ success: false, message: '策略趋势诊断正在进行中，请等待其完成后再全量回测' });
    }
    const { startDate, endDate, strategies } = req.body || {};
    // 可选 strategies：指定时仅强制重跑这些策略（不清空其它回测缓存、不生成汇总报告）
    let strategyIds = null;
    if (strategies != null) {
      const raw = Array.isArray(strategies) ? strategies : String(strategies).split(',');
      strategyIds = raw.map(s => String(s).trim()).filter(Boolean);
      if (strategyIds.length === 0) {
        return res.status(400).json({ success: false, message: '参数错误：strategies 不能为空' });
      }
      const unknown = strategyIds.filter(id => !STRATEGIES[id]);
      if (unknown.length > 0) {
        return res.status(400).json({ success: false, message: `未知策略: ${unknown.join(', ')}` });
      }
      strategyIds = Array.from(new Set(strategyIds));
    }
    const args = [path.join(__dirname, '../script/backtest-worker.js')];
    if (startDate && endDate) {
      if (!/^\d{8}$/.test(String(startDate)) || !/^\d{8}$/.test(String(endDate))) {
        return res.status(400).json({ success: false, message: '参数错误：startDate/endDate 需为 YYYYMMDD' });
      }
      if (startDate > endDate) {
        return res.status(400).json({ success: false, message: '开始日期不能晚于结束日期' });
      }
      args.push('--start', String(startDate), '--end', String(endDate));
    }
    if (strategyIds) {
      args.push('--strategies', strategyIds.join(','));
      // 冷缓存下先预热日K线 + 预构建回放数据，避免分类回测逐日串行重建
      args.push('--prebuild');
    }
    backtestWorkerJob.status = 'running';
    backtestWorkerJob.startedAt = Date.now();
    backtestWorkerJob.endedAt = null;
    backtestWorkerJob.exitCode = null;
    backtestWorkerJob.logTail = [];
    const child = spawn(process.execPath, args, { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
    const pushLog = (line) => {
      const t = String(line || '').trim();
      if (!t) return;
      backtestWorkerJob.logTail.push(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${t}`);
      if (backtestWorkerJob.logTail.length > BACKTEST_WORKER_LOG_MAX) backtestWorkerJob.logTail.shift();
    };
    let outBuf = '';
    let errBuf = '';
    child.stdout.on('data', (d) => {
      outBuf += String(d);
      const lines = outBuf.split('\n');
      outBuf = lines.pop() || '';
      lines.forEach(pushLog);
    });
    child.stderr.on('data', (d) => {
      errBuf += String(d);
      const lines = errBuf.split('\n');
      errBuf = lines.pop() || '';
      lines.forEach(pushLog);
    });
    child.on('error', (err) => {
      backtestWorkerJob.status = 'error';
      backtestWorkerJob.endedAt = Date.now();
      backtestWorkerJob.exitCode = -1;
      pushLog(`全量回测 worker 启动失败: ${err.message}`);
    });
    child.on('exit', (code) => {
      if (outBuf.trim()) pushLog(outBuf);
      if (errBuf.trim()) pushLog(errBuf);
      backtestWorkerJob.status = code === 0 ? 'done' : 'error';
      backtestWorkerJob.endedAt = Date.now();
      backtestWorkerJob.exitCode = code;
      console.log(`全量回测 worker 结束（code=${code}，耗时 ${((Date.now() - backtestWorkerJob.startedAt) / 1000).toFixed(1)}s）`);
    });
    console.log(`全量回测 worker 已启动: node script/backtest-worker.js${startDate ? ` --start ${startDate} --end ${endDate}` : ''}`);
    res.json({ success: true, running: true, startedAt: backtestWorkerJob.startedAt });
  } catch (error) {
    console.error('启动全量回测失败:', error);
    res.status(500).json({ success: false, message: error.message || '启动全量回测失败' });
  }
});

app.get('/training_camp/backtest/worker/status', (req, res) => {
  res.json({
    success: true,
    status: backtestWorkerJob.status, // idle | running | done | error
    startedAt: backtestWorkerJob.startedAt,
    endedAt: backtestWorkerJob.endedAt,
    exitCode: backtestWorkerJob.exitCode,
    logs: backtestWorkerJob.logTail.slice(-30),
  });
});

// ---------- 买卖点回测 - 策略趋势诊断（三档时间范围[默认60/30/15个交易日] × 全部策略） ----------
// 复用 backtest-worker.js --trend 模式：不清缓存，逐范围补测缺失缓存的策略；
// worker 结束后服务端从回测缓存汇总三份报告（generateReport forceRange+fromCacheOnly，不入常规报告历史）
const trendDiagnosisJob = { status: 'idle', startedAt: null, endedAt: null, exitCode: null, logTail: [], result: null, error: null };

// 从回测缓存汇总三档范围的策略趋势诊断报告（worker 结束后调用）
const buildTrendDiagnosisResult = async () => {
  const ranges = getTrendDiagnosisRanges();
  if (ranges.length === 0) throw new Error('无可用回放交易日，无法汇总策略趋势诊断报告');
  const out = [];
  for (const r of ranges) {
    const res = await generateReport({
      startDate: r.startDate,
      endDate: r.endDate,
      fromCacheOnly: true, // 只读回测缓存（worker 刚补测完成）
      forceRange: true, // 全部策略（含三日情绪冰点）强制使用同一范围
      save: false, // 诊断报告不写入常规回测报告历史
    });
    out.push({
      key: r.key,
      label: r.label,
      days: r.days,
      startDate: r.startDate,
      endDate: r.endDate,
      report: res.success ? res.report : null,
      message: res.success ? null : (res.message || '报告生成失败'),
    });
  }
  return { generatedAt: new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }), ranges: out };
};

app.post('/training_camp/backtest/trend_diagnosis', (req, res) => {
  try {
    if (trendDiagnosisJob.status === 'running') {
      return res.json({ success: true, running: true, startedAt: trendDiagnosisJob.startedAt, message: '策略趋势诊断已在进行中' });
    }
    if (backtestWorkerJob.status === 'running') {
      return res.json({ success: false, message: '全量回测正在进行中，请等待其完成后再诊断' });
    }
    trendDiagnosisJob.status = 'running';
    trendDiagnosisJob.startedAt = Date.now();
    trendDiagnosisJob.endedAt = null;
    trendDiagnosisJob.exitCode = null;
    trendDiagnosisJob.logTail = [];
    trendDiagnosisJob.error = null; // 保留旧 result：重跑期间前端仍可查看上一次诊断结果
    const args = [path.join(__dirname, '../script/backtest-worker.js'), '--trend'];
    const child = spawn(process.execPath, args, { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
    const pushLog = (line) => {
      const t = String(line || '').trim();
      if (!t) return;
      trendDiagnosisJob.logTail.push(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${t}`);
      if (trendDiagnosisJob.logTail.length > BACKTEST_WORKER_LOG_MAX) trendDiagnosisJob.logTail.shift();
    };
    let outBuf = '';
    let errBuf = '';
    child.stdout.on('data', (d) => {
      outBuf += String(d);
      const lines = outBuf.split('\n');
      outBuf = lines.pop() || '';
      lines.forEach(pushLog);
    });
    child.stderr.on('data', (d) => {
      errBuf += String(d);
      const lines = errBuf.split('\n');
      errBuf = lines.pop() || '';
      lines.forEach(pushLog);
    });
    child.on('error', (err) => {
      trendDiagnosisJob.status = 'error';
      trendDiagnosisJob.endedAt = Date.now();
      trendDiagnosisJob.exitCode = -1;
      trendDiagnosisJob.error = `策略趋势诊断 worker 启动失败: ${err.message}`;
      pushLog(trendDiagnosisJob.error);
    });
    child.on('exit', (code) => {
      if (outBuf.trim()) pushLog(outBuf);
      if (errBuf.trim()) pushLog(errBuf);
      trendDiagnosisJob.endedAt = Date.now();
      trendDiagnosisJob.exitCode = code;
      console.log(`策略趋势诊断 worker 结束（code=${code}，耗时 ${((Date.now() - trendDiagnosisJob.startedAt) / 1000).toFixed(1)}s）`);
      // worker 结束后从回测缓存汇总三档范围的报告（构建失败不影响 status error 语义）
      buildTrendDiagnosisResult().then((result) => {
        trendDiagnosisJob.result = result;
        trendDiagnosisJob.status = code === 0 ? 'done' : 'error';
        if (code !== 0) trendDiagnosisJob.error = `策略趋势诊断部分策略回测失败（code=${code}），已汇总可用的缓存结果`;
      }).catch((err) => {
        trendDiagnosisJob.status = 'error';
        trendDiagnosisJob.error = err.message || String(err);
      });
    });
    console.log('策略趋势诊断 worker 已启动: node script/backtest-worker.js --trend');
    res.json({ success: true, running: true, startedAt: trendDiagnosisJob.startedAt });
  } catch (error) {
    console.error('启动策略趋势诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '启动策略趋势诊断失败' });
  }
});

app.get('/training_camp/backtest/trend_diagnosis/status', (req, res) => {
  res.json({
    success: true,
    status: trendDiagnosisJob.status, // idle | running | done | error
    startedAt: trendDiagnosisJob.startedAt,
    endedAt: trendDiagnosisJob.endedAt,
    exitCode: trendDiagnosisJob.exitCode,
    logs: trendDiagnosisJob.logTail.slice(-30),
    result: trendDiagnosisJob.result,
    error: trendDiagnosisJob.error,
  });
});

// ---------- 买卖点回测 - 历史曲线（自然月 × 全部策略） ----------
// 复用 backtest-worker.js --monthly 模式：把可用回放交易日按自然月拆分逐月补测缺失缓存；
// worker 结束后从回测缓存读取「月 × 策略」的月度整体收益，跨月累乘得到累计收益率曲线
const monthlyTrendJob = { status: 'idle', startedAt: null, endedAt: null, exitCode: null, logTail: [], result: null, error: null };

// ---------- 历史曲线月度评分 ----------
// 六个维度：收益率 / 最大回撤 / 平均回撤 / 胜率 / 平均持仓时间 / 盈亏比，加权合成 0-100 综合评分；
// 每个月内按 min-max 归一（回撤/持仓时间越低越好取反向），再按综合分排名，输出月度分析结论
const MONTH_SCORE_WEIGHTS = { overallReturn: 30, maxDrawdown: 20, avgDrawdown: 15, winRate: 15, avgHoldingDays: 10, profitLossRatio: 10 };
const MONTH_SCORE_METRICS = [
  { key: 'overallReturn', better: 'high' },
  { key: 'maxDrawdown', better: 'low' },
  { key: 'avgDrawdown', better: 'low' },
  { key: 'winRate', better: 'high' },
  { key: 'avgHoldingDays', better: 'low' },
  { key: 'profitLossRatio', better: 'high' },
];
const MONTH_ANALYSIS_TOP_N = 5;

// 从单条回测缓存提取六维指标（盈亏比＝盈利单平均收益 / 亏损单平均亏损，无亏损单封顶 10）
const extractMonthMetrics = (cached) => {
  if (!cached?.success) return null;
  const sum = cached.summary || {};
  const trades = (cached.trades || []).filter(t => t.returnRate != null && Number.isFinite(Number(t.returnRate)));
  let avgWin = null;
  let avgLoss = null;
  const wins = trades.filter(t => Number(t.returnRate) > 0);
  const losses = trades.filter(t => Number(t.returnRate) < 0);
  if (wins.length > 0) avgWin = wins.reduce((a, t) => a + Number(t.returnRate), 0) / wins.length;
  if (losses.length > 0) avgLoss = Math.abs(losses.reduce((a, t) => a + Number(t.returnRate), 0) / losses.length);
  let profitLossRatio = null;
  if (avgWin != null && avgLoss != null && avgLoss > 0) profitLossRatio = parseFloat((avgWin / avgLoss).toFixed(2));
  else if (avgWin != null) profitLossRatio = 10; // 无亏损单
  return {
    overallReturn: sum.overallReturn != null ? Number(sum.overallReturn) : null, // 收益率（%）
    maxDrawdown: sum.maxDrawdown != null ? Math.abs(Number(sum.maxDrawdown)) : null, // 最大回撤（%，取绝对值）
    avgDrawdown: sum.avgDrawdown != null ? Math.abs(Number(sum.avgDrawdown)) : null, // 平均回撤（%，取绝对值）
    winRate: sum.winRate != null ? Number(sum.winRate) : null, // 胜率（%）
    avgHoldingDays: sum.avgHoldingDays != null ? Number(sum.avgHoldingDays) : null, // 平均持仓时间（交易日）
    profitLossRatio,
  };
};

// 对某个月的全部策略计算综合评分（六维 min-max 归一 + 加权，满分 100）并回填 score/rank
const scoreMonthEntries = (entries) => {
  const valid = entries.filter(e => e.metrics && e.tradeCount > 0);
  if (valid.length === 0) return;
  for (const { key, better } of MONTH_SCORE_METRICS) {
    const values = valid.map(e => ({ id: e.id, v: e.metrics[key] })).filter(x => x.v != null && Number.isFinite(x.v));
    if (values.length === 0) continue;
    const nums = values.map(x => x.v);
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const span = max - min;
    for (const { id, v } of values) {
      let t = span > 0 ? (v - min) / span : 0.5; // 全部相同 → 中性 50 分
      if (better === 'low') t = 1 - t;
      const e = valid.find(x => x.id === id);
      e.norm = e.norm || {};
      e.norm[key] = t * 100;
    }
  }
  for (const e of valid) {
    let weighted = 0;
    let usedWeight = 0;
    for (const { key } of MONTH_SCORE_METRICS) {
      const t = e.norm?.[key];
      if (t == null) continue;
      weighted += MONTH_SCORE_WEIGHTS[key] * t;
      usedWeight += MONTH_SCORE_WEIGHTS[key];
    }
    e.score = usedWeight > 0 ? parseFloat((weighted / usedWeight).toFixed(1)) : null;
  }
  const ranked = valid.filter(e => e.score != null).sort((a, b) => b.score - a.score);
  ranked.forEach((e, idx) => { e.rank = idx + 1; });
};

// 从回测缓存汇总自然月历史曲线数据（worker 结束后调用）
const buildMonthlyTrendResult = async () => {
  // 含当日：当日资金快照在收盘（15:01）后生成，盘中不含当日 → 收盘后回测/汇总可纳入当月最后一个交易日
  const dates = [...getTrainingCampDates()].filter(d => d <= beijingToday()).sort();
  if (dates.length === 0) throw new Error('无可用回放交易日，无法汇总历史曲线');
  // 按自然月分组（与 worker buildMonthRanges 口径一致）
  const monthMap = new Map(); // 'YYYYMM' -> { key, label, startDate, endDate, days }
  for (const d of dates) {
    const key = d.substring(0, 6);
    const entry = monthMap.get(key) || { key, label: `${d.substring(0, 4)}-${d.substring(4, 6)}`, startDate: d, endDate: d, days: 0 };
    entry.endDate = d;
    entry.days += 1;
    monthMap.set(key, entry);
  }
  const months = Array.from(monthMap.values());
  const missing = [];
  const strategies = Object.values(STRATEGIES).map(s => {
    let cumulative = 1; // 跨月累乘（净值）
    let broken = false; // 某月缓存缺失后曲线断点，其后累计值不再可信
    const monthly = months.map(m => {
      const cached = readCachedBacktest(s.id, m.startDate, m.endDate);
      const ret = cached?.success && cached.summary?.overallReturn != null ? Number(cached.summary.overallReturn) : null;
      const tradeCount = cached?.summary?.tradeCount ?? null;
      // 六维指标 + 综合评分/排名（评分与排名随后统一计算后回填）
      const metrics = extractMonthMetrics(cached);
      const base = { month: m.label, ret, tradeCount, metrics, score: null, rank: null };
      if (ret == null) {
        broken = true;
        missing.push({ strategy: s.name, month: m.label });
        return { ...base, cumulative: null };
      }
      cumulative *= 1 + ret / 100;
      return { ...base, cumulative: broken ? null : parseFloat(((cumulative - 1) * 100).toFixed(2)) };
    });
    const validCum = monthly.filter(p => p.cumulative != null);
    return {
      id: s.id,
      name: s.name,
      monthly,
      latestCumulative: validCum.length > 0 ? validCum[validCum.length - 1].cumulative : null, // 期末累计收益率（%）
      validMonthCount: validCum.length,
    };
  });

  // 逐月评分与排名，并把结果回填到 monthly
  months.forEach((m, mi) => {
    const entries = strategies.map(s => ({
      id: s.id,
      name: s.name,
      tradeCount: s.monthly[mi].tradeCount || 0,
      metrics: s.monthly[mi].metrics,
      ref: s.monthly[mi],
    }));
    scoreMonthEntries(entries);
    entries.forEach(e => {
      e.ref.score = e.score ?? null;
      e.ref.rank = e.rank ?? null;
    });
  });

  // 月度分析结论：本月最佳 / 较上月进步最大 / 较上月退步最大（各 TOP5）
  const toAnalysisItem = (e, delta) => ({
    id: e.id,
    name: e.name,
    score: e.score,
    rank: e.rank ?? null,
    delta: delta ?? null,
    metrics: e.metrics,
  });
  const analysis = months.map((m, mi) => {
    const cur = strategies.map(s => ({
      id: s.id,
      name: s.name,
      score: s.monthly[mi].score,
      rank: s.monthly[mi].rank,
      metrics: s.monthly[mi].metrics,
    })).filter(x => x.score != null);
    const prevScore = new Map(mi > 0 ? strategies.map(s => [s.id, s.monthly[mi - 1].score]) : []);
    const best = [...cur].sort((a, b) => b.score - a.score).slice(0, MONTH_ANALYSIS_TOP_N)
      .map(e => toAnalysisItem(e, prevScore.get(e.id) != null ? parseFloat((e.score - prevScore.get(e.id)).toFixed(1)) : null));
    // 环比进步/退步（仅统计上月同样有评分的策略）
    const deltas = cur
      .map(e => ({ e, prev: prevScore.get(e.id) }))
      .filter(x => x.prev != null && Number.isFinite(x.prev))
      .map(x => ({ e: x.e, delta: parseFloat((x.e.score - x.prev).toFixed(1)) }))
      .filter(x => x.delta !== 0);
    const improved = deltas.filter(x => x.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, MONTH_ANALYSIS_TOP_N)
      .map(x => toAnalysisItem(x.e, x.delta));
    const regressed = deltas.filter(x => x.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, MONTH_ANALYSIS_TOP_N)
      .map(x => toAnalysisItem(x.e, x.delta));
    return { key: m.key, label: m.label, startDate: m.startDate, endDate: m.endDate, days: m.days, best, improved, regressed };
  });

  return {
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }),
    months: months.map(m => ({ key: m.key, label: m.label, startDate: m.startDate, endDate: m.endDate, days: m.days })),
    strategies,
    missingCount: missing.length,
    analysis,
  };
};

// ---------- 月度策略报告存储（每月一份，动态覆盖刷新） ----------
// 报告落在 data/monthly_strategy_reports/YYYYMM.json；期末日期应为该自然月最后一个交易日，
// isFinal=true 表示已是最终版（endDate === 该月最后一个交易日）
const MONTHLY_REPORT_DIR = path.join(__dirname, 'data/monthly_strategy_reports');
const pad2 = (n) => String(n).padStart(2, '0');

// 某自然月（YYYYMM）的最后一个交易日（YYYYMMDD），以交易日历为准
const getLastTradingDayOfMonth = (monthKey) => {
  const y = Number(String(monthKey).slice(0, 4));
  const m = Number(String(monthKey).slice(4, 6));
  if (!y || !m) return null;
  const lastDay = new Date(y, m, 0).getDate();
  for (let d = lastDay; d >= 1; d--) {
    if (isTradingDay(new Date(y, m - 1, d))) return `${y}${pad2(m)}${pad2(d)}`;
  }
  return null;
};

const monthlyReportFile = (monthKey) => path.join(MONTHLY_REPORT_DIR, `${monthKey}.json`);

const readMonthReport = (monthKey) => {
  try {
    const f = monthlyReportFile(monthKey);
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf-8'));
  } catch { return null; }
};

const writeMonthReport = (report) => {
  try {
    if (!fs.existsSync(MONTHLY_REPORT_DIR)) fs.mkdirSync(MONTHLY_REPORT_DIR, { recursive: true });
    fs.writeFileSync(monthlyReportFile(report.month), JSON.stringify(report, null, 2), 'utf-8');
  } catch (e) {
    console.error('月度策略报告写入失败:', e.message);
  }
};

// 从汇总结果提取某月报告并写入（每月一份，覆盖刷新）
const saveMonthReportFromResult = (result, monthKey) => {
  const idx = (result?.months || []).findIndex(m => m.key === monthKey);
  if (idx < 0) return null;
  const m = result.months[idx];
  const targetEndDate = getLastTradingDayOfMonth(monthKey);
  const strategies = (result.strategies || []).map(s => {
    const p = (s.monthly || [])[idx] || {};
    return { id: s.id, name: s.name, score: p.score ?? null, rank: p.rank ?? null, ret: p.ret ?? null, tradeCount: p.tradeCount ?? null, metrics: p.metrics || null };
  }).filter(x => x.score != null).sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
  const analysis = (result.analysis || []).find(a => a.key === monthKey) || null;
  const prev = readMonthReport(monthKey);
  const report = {
    month: monthKey,
    label: m.label,
    startDate: m.startDate,
    endDate: m.endDate, // 本次回测期末（当月最后一个可用回放交易日）
    targetEndDate, // 该自然月最后一个交易日
    isFinal: targetEndDate != null && m.endDate === targetEndDate,
    generatedAt: result.generatedAt || new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }),
    strategyCount: strategies.length,
    analysis,
    strategies,
    // 同一期末日期的报告若已通知过则沿用通知状态，避免重复推送
    notified: !!(prev && prev.endDate === m.endDate && prev.notified),
  };
  writeMonthReport(report);
  return report;
};

// 汇总结果 → 写入全部自然月报告（每月一份，返回报告数组，末位为最新月）
const saveAllMonthReports = (result) => {
  const reports = [];
  for (const m of (result?.months || [])) {
    try {
      const r = saveMonthReportFromResult(result, m.key);
      if (r) reports.push(r);
    } catch (e) {
      console.error(`月度报告(${m.key})生成失败:`, e.message);
    }
  }
  return reports;
};

// 单月报告飞书文本（本月最佳 / 进步最大 / 退步最大）
const buildMonthReportText = (report) => {
  const a = report?.analysis;
  if (!a) return null;
  const f2 = (v, suffix = '') => (v == null || !Number.isFinite(Number(v)) ? '--' : `${Number(v).toFixed(2)}${suffix}`);
  const signed = (v, suffix = '') => (v == null || !Number.isFinite(Number(v)) ? '--' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}${suffix}`);
  const line = (it, idx, showDelta) => {
    const m = it.metrics || {};
    const head = `${idx + 1}. ${it.name}　${f2(it.score)}分${showDelta && it.delta != null ? `（环比${it.delta > 0 ? '+' : ''}${it.delta}）` : ''}`;
    const det = `收益 ${signed(m.overallReturn, '%')}｜最大回撤 ${f2(m.maxDrawdown, '%')}｜平均回撤 ${f2(m.avgDrawdown, '%')}｜胜率 ${f2(m.winRate, '%')}｜平均持仓 ${f2(m.avgHoldingDays, '天')}｜盈亏比 ${f2(m.profitLossRatio)}`;
    return `${head}\n    ${det}`;
  };
  const block = (title, items, showDelta) => (items && items.length > 0
    ? `${title}\n${items.map((it, i) => line(it, i, showDelta)).join('\n')}`
    : `${title}\n    暂无数据`);
  const finalTag = report.isFinal ? '（最终版）' : '（预生成：月末最后一个交易日收盘后将覆盖为最终版）';
  return [
    `📊【策略月度分析报告】${report.label}${finalTag}`,
    `区间：${report.startDate} ~ ${report.endDate}｜策略数：${report.strategyCount}`,
    '',
    block('🏆 本月表现最佳 TOP5：', a.best, false),
    '',
    block('📈 较上月进步最大 TOP5：', a.improved, true),
    '',
    block('📉 较上月退步最大 TOP5：', a.regressed, true),
  ].join('\n');
};

// 最新月报告生成后推送飞书（同一期末数据只推送一次）
const notifyLatestMonthReport = (reports, pushLog) => {
  if (!reports || reports.length === 0) return;
  const latest = reports[reports.length - 1];
  if (latest.notified) return;
  const text = buildMonthReportText(latest);
  if (!text) return;
  feishuNotify.sendFeishuText(text).then((r) => {
    if (r?.success) {
      latest.notified = true;
      writeMonthReport(latest);
    } else if (pushLog) pushLog('月度分析飞书推送失败');
  }).catch(() => { if (pushLog) pushLog('月度分析飞书推送异常'); });
};

// 启动自然月回测（历史曲线）：spawn backtest-worker.js --monthly，结束后汇总曲线并写入月度报告
// 返回 { success, running?, message? }，供 HTTP 路由与自动调度/启动补测共用
const startMonthlyTrendWorker = () => {
  if (monthlyTrendJob.status === 'running') {
    return { success: true, running: true, startedAt: monthlyTrendJob.startedAt, message: '自然月回测已在进行中' };
  }
  if (backtestWorkerJob.status === 'running' || trendDiagnosisJob.status === 'running') {
    return { success: false, message: '全量回测/策略趋势诊断正在进行中，请等待其完成后再试' };
  }
  monthlyTrendJob.status = 'running';
  monthlyTrendJob.startedAt = Date.now();
  monthlyTrendJob.endedAt = null;
  monthlyTrendJob.exitCode = null;
  monthlyTrendJob.logTail = [];
  monthlyTrendJob.error = null; // 保留旧 result：重跑期间前端仍可查看上一次曲线
  const args = [path.join(__dirname, '../script/backtest-worker.js'), '--monthly'];
  const child = spawn(process.execPath, args, { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
  const pushLog = (line) => {
    const t = String(line || '').trim();
    if (!t) return;
    monthlyTrendJob.logTail.push(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${t}`);
    if (monthlyTrendJob.logTail.length > BACKTEST_WORKER_LOG_MAX) monthlyTrendJob.logTail.shift();
  };
  let outBuf = '';
  let errBuf = '';
  child.stdout.on('data', (d) => {
    outBuf += String(d);
    const lines = outBuf.split('\n');
    outBuf = lines.pop() || '';
    lines.forEach(pushLog);
  });
  child.stderr.on('data', (d) => {
    errBuf += String(d);
    const lines = errBuf.split('\n');
    errBuf = lines.pop() || '';
    lines.forEach(pushLog);
  });
  child.on('error', (err) => {
    monthlyTrendJob.status = 'error';
    monthlyTrendJob.endedAt = Date.now();
    monthlyTrendJob.exitCode = -1;
    monthlyTrendJob.error = `自然月回测 worker 启动失败: ${err.message}`;
    pushLog(monthlyTrendJob.error);
  });
  child.on('exit', (code) => {
    if (outBuf.trim()) pushLog(outBuf);
    if (errBuf.trim()) pushLog(errBuf);
    monthlyTrendJob.endedAt = Date.now();
    monthlyTrendJob.exitCode = code;
    console.log(`自然月回测 worker 结束（code=${code}，耗时 ${((Date.now() - monthlyTrendJob.startedAt) / 1000).toFixed(1)}s）`);
    // worker 结束后从回测缓存汇总历史曲线数据（个别策略个别月份缺失不影响整体汇总）
    buildMonthlyTrendResult().then((result) => {
      monthlyTrendJob.result = result;
      monthlyTrendJob.status = 'done';
      // 生成/刷新各月报告（每月一份，覆盖写入），最新月有更新则推送飞书
      const reports = saveAllMonthReports(result);
      notifyLatestMonthReport(reports, pushLog);
    }).catch((err) => {
      monthlyTrendJob.status = 'error';
      monthlyTrendJob.error = err.message || String(err);
    });
  });
  console.log('自然月回测 worker 已启动: node script/backtest-worker.js --monthly');
  return { success: true, running: true, startedAt: monthlyTrendJob.startedAt };
};

// 启动自然月回测（历史曲线）：HTTP 触发（前端历史曲线 tab 的重新回测/首次补测）
app.post('/training_camp/backtest/trend_diagnosis/monthly', (req, res) => {
  try {
    res.json(startMonthlyTrendWorker());
  } catch (error) {
    console.error('启动自然月回测失败:', error);
    res.status(500).json({ success: false, message: error.message || '启动自然月回测失败' });
  }
});

// 每月最后一个交易日 15:05（收盘后）自动执行自然月回测：生成/刷新当月报告 + 飞书通知
const MONTHLY_AUTO_HOUR = 15;
const MONTHLY_AUTO_MINUTE = 5;
const scheduleMonthlyReport = () => {
  const executedDates = new Set();
  const task = () => {
    try {
      const now = new Date();
      if (!isTradingDay(now)) return; // 非交易日不执行
      const today = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
      if (executedDates.has(today)) return;
      const monthKey = today.slice(0, 6);
      if (today !== getLastTradingDayOfMonth(monthKey)) return; // 仅当月最后一个交易日触发
      const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), MONTHLY_AUTO_HOUR, MONTHLY_AUTO_MINUTE, 0, 0);
      if (now < target) return;
      executedDates.add(today); // 先标记，避免异步执行期间重复触发
      console.log(`[${today}] 当月最后一个交易日，${MONTHLY_AUTO_HOUR}:${pad2(MONTHLY_AUTO_MINUTE)} 收盘后自动执行策略月度诊断...`);
      const r = startMonthlyTrendWorker();
      if (!r?.success && !r?.running) console.error('自动执行策略月度诊断失败:', r?.message || '未知原因');
    } catch (e) {
      console.error('月度策略报告定时任务异常:', e.message);
    }
  };
  task();
  setInterval(task, 60 * 1000);
  console.log(`月度策略报告定时任务已调度（每月最后一个交易日 ${MONTHLY_AUTO_HOUR}:${pad2(MONTHLY_AUTO_MINUTE)} 后自动执行）`);
};

// 服务启动后检查上月报告：缺失或期末日期不是上月最后一个交易日时补充生成
const checkAndBackfillLastMonthReport = () => {
  try {
    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const monthKey = `${prev.getFullYear()}${pad2(prev.getMonth() + 1)}`;
    const targetEndDate = getLastTradingDayOfMonth(monthKey);
    const existing = readMonthReport(monthKey);
    if (existing && targetEndDate != null && existing.endDate === targetEndDate) {
      console.log(`上月(${monthKey})报告期末已是最后一个交易日(${targetEndDate})，无需补充`);
      return;
    }
    console.log(`上月(${monthKey})报告缺失或期末非最后一个交易日(应为 ${targetEndDate})，启动补充生成...`);
    const r = startMonthlyTrendWorker();
    if (!r?.success && !r?.running) console.error('补充生成上月报告失败:', r?.message || '未知原因');
  } catch (e) {
    console.error('检查上月策略报告失败:', e.message);
  }
};

app.get('/training_camp/backtest/trend_diagnosis/monthly/status', (req, res) => {
  res.json({
    success: true,
    status: monthlyTrendJob.status, // idle | running | done | error
    startedAt: monthlyTrendJob.startedAt,
    endedAt: monthlyTrendJob.endedAt,
    exitCode: monthlyTrendJob.exitCode,
    logs: monthlyTrendJob.logTail.slice(-30),
    result: monthlyTrendJob.result,
    error: monthlyTrendJob.error,
  });
});

// 历史曲线月度明细：指定策略在各自然月的完整回测结果（月度概览 + 逐笔交易），
// 供趋势诊断弹窗在曲线下方按回测报告的 StrategyCard 格式逐月展示。
// 仅读取已有回测缓存（--monthly worker 结束后缓存即齐备），不做现场回测
app.get('/training_camp/backtest/trend_diagnosis/monthly/detail', async (req, res) => {
  try {
    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(id => STRATEGIES[id]);
    const dates = [...getTrainingCampDates()].filter(d => d <= beijingToday()).sort();
    if (dates.length === 0) return res.json({ success: true, strategies: [] });
    // 按自然月分组（与 buildMonthlyTrendResult 口径一致）
    const monthMap = new Map();
    for (const d of dates) {
      const key = d.substring(0, 6);
      const entry = monthMap.get(key) || { key, label: `${d.substring(0, 4)}-${d.substring(4, 6)}`, startDate: d, endDate: d, days: 0 };
      entry.endDate = d;
      entry.days += 1;
      monthMap.set(key, entry);
    }
    const months = Array.from(monthMap.values());
    const strategies = await Promise.all(ids.map(async id => ({
      id,
      name: STRATEGIES[id].name,
      desc: STRATEGIES[id].desc,
      months: await Promise.all(months.map(async m => {
        const cached = readCachedBacktest(id, m.startDate, m.endDate);
        if (cached?.success) {
          // 旧缓存无「买入当日收益」字段：读取时补写（缓存文件本身不落盘该字段，兼容旧缓存）
          await attachBuyDayReturn(cached.trades);
          await attachBuyDayReturn(cached.currentHoldings);
          if (cached.currentHolding) await attachBuyDayReturn([cached.currentHolding]);
        }
        return {
          key: m.key,
          label: m.label,
          startDate: m.startDate,
          endDate: m.endDate,
          days: m.days,
          summary: cached?.success ? (cached.summary || null) : null,
          trades: cached?.success ? (cached.trades || []).map((t, idx) => ({ ...t, seq: t.seq != null ? t.seq : idx + 1 })) : [],
          currentHolding: cached?.success ? (cached.currentHolding || null) : null,
          currentHoldings: cached?.success ? (cached.currentHoldings || []) : [],
        };
      })),
    })));
    res.json({ success: true, strategies });
  } catch (error) {
    console.error('获取历史曲线月度明细失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取历史曲线月度明细失败' });
  }
});

// ============================================================
// 时间伸缩测试（time-flex）：固定结束日，逐日平移回测起始日
// 前端传入 strategy + endDate；服务端从最早可用交易日遍历到「endDate 前 10 个交易日」，
// 每个起始日依次回测 strategy→endDate。先查回测缓存，命中则跳过；未命中则现场回测并落缓存。
// 返回：每个起始日的 summary 指标（overallReturn/tradeCount/avgDrawdown/maxDrawdown/winRate），
// 供前端绘制收益率折线图；前端点击折线点时再调用 /backtest/cache 拿完整逐笔明细。
const timeFlexJob = { status: 'idle', startedAt: null, endedAt: null, error: null, total: 0, current: 0, items: [], lastLog: '' };

const TIME_FLEX_MIN_OFFSET = 10; // 距离 endDate 至少保留 10 个交易日作为最小窗口
app.post('/training_camp/backtest/time_flex', async (req, res) => {
  try {
    const { endDate, strategy, maxStartDate } = req.body || {};
    if (!endDate || !/^\d{8}$/.test(endDate)) {
      return res.status(400).json({ success: false, message: '参数错误：endDate 需为 YYYYMMDD' });
    }
    const strategyId = STRATEGIES[strategy] ? strategy : Object.keys(STRATEGIES)[0];
    if (timeFlexJob.status === 'running') {
      return res.json({ success: true, running: true, message: '时间伸缩测试已在进行中' });
    }
    const campDates = [...getTrainingCampDates()].sort();
    if (campDates.length === 0) return res.status(500).json({ success: false, message: '无可回测交易日' });
    // 可用日期：<= endDate，且严格早于北京今天（回测必须是已完结交易日）
    const today = beijingToday();
    const available = campDates.filter(d => d <= endDate && d < today);
    if (available.length <= TIME_FLEX_MIN_OFFSET) {
      return res.status(400).json({ success: false, message: `endDate 可用交易日不足 ${TIME_FLEX_MIN_OFFSET + 1} 个` });
    }
    const earliest = available[0];
    // 最大起始日：endDate 往前推 10 个交易日（即 available 数组从后往前第 11 个）
    const maxStart = available[available.length - TIME_FLEX_MIN_OFFSET - 1];
    // 如果前端限制了最大起始日（例如手动指定的基准回测范围起点），取两者较晚者
    const finalMaxStart = (maxStartDate && /^\d{8}$/.test(maxStartDate))
      ? (maxStartDate > maxStart ? maxStart : maxStartDate)
      : maxStart;
    const startDates = available.filter(d => d >= earliest && d <= finalMaxStart);

    timeFlexJob.status = 'running';
    timeFlexJob.startedAt = Date.now();
    timeFlexJob.endedAt = null;
    timeFlexJob.error = null;
    timeFlexJob.total = startDates.length;
    timeFlexJob.current = 0;
    timeFlexJob.items = [];
    timeFlexJob.lastLog = `策略 ${strategyId}｜共 ${startDates.length} 个起始日｜窗口 ${earliest} → ${endDate}…${finalMaxStart} → ${endDate}`;

    (async () => {
      for (let i = 0; i < startDates.length; i++) {
        const s = startDates[i];
        timeFlexJob.current = i + 1;
        timeFlexJob.lastLog = `时间伸缩测试：${s} → ${endDate}（${i + 1}/${startDates.length}）`;
        try {
          const cached = readCachedBacktest(strategyId, s, endDate);
          let payload = cached;
          if (!payload) {
            const fresh = await runRangeBacktest(s, endDate, strategyId, null);
            if (fresh?.success) writeCachedBacktest(strategyId, s, endDate, fresh);
            payload = fresh;
          }
          const summary = payload?.summary || null;
          const item = {
            startDate: s,
            endDate,
            cached: !!(cached && cached.success),
            summary: summary ? {
              tradeCount: summary.tradeCount || 0,
              winCount: summary.winCount || 0,
              winRate: summary.winRate != null ? Number(summary.winRate) : null,
              avgDrawdown: summary.avgDrawdown != null ? Number(summary.avgDrawdown) : null,
              maxDrawdown: summary.maxDrawdown != null ? Number(summary.maxDrawdown) : null,
              overallReturn: summary.overallReturn != null ? Number(summary.overallReturn) : null,
              holding: !!summary.holding,
            } : null,
          };
          timeFlexJob.items.push(item);
        } catch (err) {
          timeFlexJob.items.push({ startDate: s, endDate, cached: false, error: err.message || String(err), summary: null });
        }
      }
      timeFlexJob.status = 'done';
      timeFlexJob.endedAt = Date.now();
      timeFlexJob.lastLog = `时间伸缩测试完成，共 ${timeFlexJob.items.length} 个窗口`;
    })();

    res.json({ success: true, strategy: strategyId, total: startDates.length, earliest, maxStart: finalMaxStart, endDate });
  } catch (error) {
    console.error('创建时间伸缩测试任务失败:', error);
    res.status(500).json({ success: false, message: error.message || '创建时间伸缩测试任务失败' });
  }
});

app.get('/training_camp/backtest/time_flex/status', (req, res) => {
  res.json({
    success: true,
    status: timeFlexJob.status, // idle | running | done | error
    strategy: STRATEGIES ? Object.keys(STRATEGIES)[0] : null,
    total: timeFlexJob.total,
    current: timeFlexJob.current,
    lastLog: timeFlexJob.lastLog,
    error: timeFlexJob.error,
    result: timeFlexJob.items.slice(), // 已完成的项，running 时前端可据此渲染渐进折线
  });
});

// ============================================================
// 随机模拟测试（random_sim）：同一区间/策略下反复生成多批随机股票混入候选池跑回测，
// 用于检验系统稳定性与鲁棒性。每次回测生成 N 只合成股票（日K+分时，含涨跌停约束），
// 通过 runRangeBacktest(..., { sim }) 注入候选池；返回每次回测的 summary 供前端绘制折线图。
app.post('/training_camp/backtest/random_sim', (req, res) => {
  try {
    const { strategy, startDate, endDate, runs, stockCount } = req.body || {};
    const strategyId = STRATEGIES[strategy] ? strategy : Object.keys(STRATEGIES)[0];
    const r = startRandomSim({ strategy: strategyId, startDate, endDate, runs, stockCount });
    if (!r.success) return res.status(400).json(r);
    res.json(r);
  } catch (error) {
    console.error('创建随机模拟测试任务失败:', error);
    res.status(500).json({ success: false, message: error.message || '创建随机模拟测试任务失败' });
  }
});

app.get('/training_camp/backtest/random_sim/status', (req, res) => {
  try {
    res.json(getRandomSimStatus());
  } catch (error) {
    res.status(500).json({ success: false, message: error.message || '获取随机模拟测试状态失败' });
  }
});

app.get('/training_camp/backtest/random_sim/detail', (req, res) => {
  try {
    const r = getRandomSimDetail(req.query.run);
    if (!r.success) return res.status(404).json(r);
    res.json(r);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message || '获取随机模拟回测明细失败' });
  }
});

// ---------- 买卖点回测报告 ----------
const backtestReportTasks = new Map(); // taskId -> { status, progress, result, error }

// 最新回测报告；无报告时从现有回测缓存快速生成一份（不重新回测）
app.get('/training_camp/backtest/report/latest', async (req, res) => {
  try {
    const r = await ensureLatestReport();
    if (!r.success || !r.report) {
      return res.status(500).json({ success: false, message: r.message || '暂无可用的回测报告' });
    }
    res.json({ success: true, report: r.report });
  } catch (error) {
    console.error('获取最新回测报告失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取回测报告失败' });
  }
});

// 历史回测报告列表（最近 MAX_REPORTS=5 次）
app.get('/training_camp/backtest/report/history', (req, res) => {
  try {
    const list = listReports();
    res.json({ success: true, list });
  } catch (error) {
    console.error('获取回测报告列表失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取回测报告列表失败' });
  }
});

// 重新生成最新回测报告（逐策略重新回测过去 30 个交易日）；异步任务 + 轮询
app.post('/training_camp/backtest/report/generate', (req, res) => {
  try {
    const { startDate, endDate } = req.body || {};
    if ((startDate && !/^\d{8}$/.test(startDate)) || (endDate && !/^\d{8}$/.test(endDate))) {
      return res.status(400).json({ success: false, message: '参数错误：startDate/endDate 需为 YYYYMMDD' });
    }
    const taskId = `rpt${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    backtestReportTasks.set(taskId, { status: 'running', progress: { current: 0, total: 0, strategy: '', status: '' }, result: null, error: null });
    generateReport({
      startDate, endDate,
      fromCacheOnly: false,
      onProgress: (p) => {
        const task = backtestReportTasks.get(taskId);
        if (task) task.progress = p;
      },
    }).then(r => {
      const task = backtestReportTasks.get(taskId);
      if (task) {
        if (r.success) { task.status = 'done'; task.result = r.report; }
        else { task.status = 'error'; task.error = r.message || '回测报告生成失败'; }
      }
    }).catch(err => {
      const task = backtestReportTasks.get(taskId);
      if (task) { task.status = 'error'; task.error = err.message || String(err); }
    });
    res.json({ success: true, taskId });
  } catch (error) {
    console.error('创建回测报告生成任务失败:', error);
    res.status(500).json({ success: false, message: error.message || '创建回测报告生成任务失败' });
  }
});

// 回测报告生成任务状态
app.get('/training_camp/backtest/report/status/:taskId', (req, res) => {
  try {
    const { taskId } = req.params;
    const task = backtestReportTasks.get(taskId);
    if (!task) {
      return res.status(404).json({ success: false, message: '回测报告生成任务不存在或已过期' });
    }
    res.json({ success: true, status: task.status, progress: task.progress, report: task.result, error: task.error });
  } catch (error) {
    console.error('查询回测报告生成任务失败:', error);
    res.status(500).json({ success: false, message: error.message || '查询任务状态失败' });
  }
});

// 指定 id 的回测报告详情
app.get('/training_camp/backtest/report/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const report = await getReportById(id);
    if (!report) {
      return res.status(404).json({ success: false, message: '回测报告不存在' });
    }
    res.json({ success: true, report });
  } catch (error) {
    console.error('获取回测报告详情失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取回测报告详情失败' });
  }
});

// 智能回测诊断
app.post('/smart_backtest_run', async (req, res) => {
  try {
    const { startDate, endDate, strategy } = req.body || {};
    if (!startDate || !endDate) {
      return res.status(400).json({ success: false, message: '请选择回测日期范围' });
    }
    if (!strategy) {
      return res.status(400).json({ success: false, message: '请选择一个策略' });
    }
    const result = await smartBacktestRun(startDate, endDate, strategy);
    res.json(result);
  } catch (error) {
    console.error('智能回测诊断失败:', error);
    res.status(500).json({ success: false, message: error.message || '智能回测诊断失败' });
  }
});

// AI 预测 - 可用日期
app.get('/ai_prediction/dates', (req, res) => {
  try {
    const dates = getAiPredictionDates();
    res.json({ success: true, data: dates });
  } catch (error) {
    console.error('获取 AI 预测可用日期失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取可用日期失败' });
  }
});

// AI 预测 - 可选指数
app.get('/ai_prediction/indexes', (req, res) => {
  try {
    res.json({ success: true, data: AI_INDEX_OPTIONS });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// AI 预测 - 执行预测
app.post('/ai_prediction/run', async (req, res) => {
  try {
    const { dates, indexCode, sampleCount } = req.body || {};
    if (!dates || !Array.isArray(dates) || dates.length === 0) {
      return res.status(400).json({ success: false, message: '请至少选择一个历史日期' });
    }
    const result = await getAiPrediction(dates, indexCode, sampleCount);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 预测执行失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 预测执行失败' });
  }
});

// AI 预测 - 实时预测（前 5 交易日 + 当日已走部分 → 预测当日剩余）
app.post('/ai_prediction/realtime', async (req, res) => {
  try {
    const { indexCode, sampleCount } = req.body || {};
    const result = await getAiRealtimePrediction(indexCode, sampleCount);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 实时预测失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 实时预测失败' });
  }
});

// AI 预测 - 回测预测（选定交易日 + 时刻 → 预测当日剩余）
app.post('/ai_prediction/backtest', async (req, res) => {
  try {
    const { indexCode, targetDate, targetMinute, sampleCount } = req.body || {};
    if (!targetDate) return res.status(400).json({ success: false, message: '请选择回测交易日' });
    if (!targetMinute) return res.status(400).json({ success: false, message: '请选择回测时刻' });
    const result = await getAiBacktestPrediction(indexCode, targetDate, targetMinute, sampleCount);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 回测预测失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 回测预测失败' });
  }
});

// AI 预测 - 可选时刻（5 分钟桶）
app.get('/ai_prediction/minutes', (req, res) => {
  res.json({ success: true, data: AI_INTRADAY_MINUTES });
});

// AI 预测 - 在线回测（AI 大模型）
app.post('/ai_prediction/online_backtest', async (req, res) => {
  try {
    const { indexCode, targetDate, targetMinute } = req.body || {};
    if (!targetDate) return res.status(400).json({ success: false, message: '请选择回测交易日' });
    if (!targetMinute) return res.status(400).json({ success: false, message: '请选择回测时刻' });
    const result = await getAiOnlineBacktestPrediction(indexCode, targetDate, targetMinute);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 在线回测失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 在线回测失败' });
  }
});

// AI 预测 - 在线实时预测（AI 大模型）
app.post('/ai_prediction/online_realtime', async (req, res) => {
  try {
    const { indexCode } = req.body || {};
    const result = await getAiOnlineRealtimePrediction(indexCode);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 在线实时预测失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 在线实时预测失败' });
  }
});

// AI 预测 - 获取上下文（用于拷贝上下文功能）
app.post('/ai_prediction/get_context', async (req, res) => {
  try {
    const { indexCode, targetDate, targetMinute, mode } = req.body || {};
    if (!mode || !['realtime', 'backtest'].includes(mode)) {
      return res.status(400).json({ success: false, message: 'mode 必须为 realtime 或 backtest' });
    }
    if (mode === 'backtest') {
      if (!targetDate) return res.status(400).json({ success: false, message: '请选择回测交易日' });
      if (!targetMinute) return res.status(400).json({ success: false, message: '请选择回测时刻' });
    }
    const result = await getAiPredictionContext(indexCode, targetDate, targetMinute, mode);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 获取上下文失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 获取上下文失败' });
  }
});

// AI 预测 - K线实时预测（Kronos 预测下一交易日全天 48 根）
app.post('/ai_prediction/kline_realtime', async (req, res) => {
  try {
    const { indexCode, sampleCount } = req.body || {};
    const result = await getAiKlinePrediction(indexCode, sampleCount);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI K线实时预测失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI K线实时预测失败' });
  }
});

// AI 预测 - K线回测预测（Kronos 预测目标日全天 48 根，含实际走势）
app.post('/ai_prediction/kline_backtest', async (req, res) => {
  try {
    const { indexCode, targetDate, sampleCount } = req.body || {};
    if (!targetDate) return res.status(400).json({ success: false, message: '请选择回测交易日' });
    const result = await getAiKlineBacktestPrediction(indexCode, targetDate, sampleCount);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI K线回测失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI K线回测失败' });
  }
});

// AI 预测 - 在线K线实时预测（AI 大模型预测下一交易日全天 48 根）
app.post('/ai_prediction/online_kline_realtime', async (req, res) => {
  try {
    const { indexCode } = req.body || {};
    const result = await getAiOnlineKlinePrediction(indexCode);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 在线K线预测失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 在线K线预测失败' });
  }
});

// AI 预测 - 在线K线回测（AI 大模型预测目标日全天 48 根，含实际走势）
app.post('/ai_prediction/online_kline_backtest', async (req, res) => {
  try {
    const { indexCode, targetDate } = req.body || {};
    if (!targetDate) return res.status(400).json({ success: false, message: '请选择回测交易日' });
    const result = await getAiOnlineKlineBacktestPrediction(indexCode, targetDate);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 在线K线回测失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 在线K线回测失败' });
  }
});

// AI 预测 - 获取K线预测上下文（用于拷贝上下文功能）
app.post('/ai_prediction/get_kline_context', async (req, res) => {
  try {
    const { indexCode, targetDate, mode } = req.body || {};
    if (!mode || !['realtime', 'backtest'].includes(mode)) {
      return res.status(400).json({ success: false, message: 'mode 必须为 realtime 或 backtest' });
    }
    if (mode === 'backtest' && !targetDate) {
      return res.status(400).json({ success: false, message: '请选择回测交易日' });
    }
    const result = await getAiKlinePredictionContext(indexCode, targetDate, mode);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 获取K线上下文失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 获取K线上下文失败' });
  }
});

// AI 预测 - 历史探查（100天分时数据 + 用户问题 → AI 分析）
app.post('/ai_prediction/history_explore', async (req, res) => {
  try {
    const { indexCode, userQuestion } = req.body || {};
    if (!userQuestion || !userQuestion.trim()) {
      return res.status(400).json({ success: false, message: '请输入要分析的问题' });
    }
    const result = await getAiHistoryExplorationResult(indexCode || 'sz399006', userQuestion);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 历史探查失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 历史探查失败' });
  }
});

// AI 预测 - 历史探查上下文（用于拷贝到豆包/千问等平台）
app.post('/ai_prediction/history_explore_context', async (req, res) => {
  try {
    const { indexCode, userQuestion } = req.body || {};
    if (!userQuestion || !userQuestion.trim()) {
      return res.status(400).json({ success: false, message: '请输入要分析的问题' });
    }
    const result = await getAiHistoryExplorationContext(indexCode || 'sz399006', userQuestion);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 历史探查上下文失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 历史探查上下文失败' });
  }
});

// 主力资金页面 AI 总结（历史分时+资金/成交量快照作为上下文 + 当日实时数据 → AI 分析）
app.post('/main_fund/ai_summary', async (req, res) => {
  try {
    const result = await getMainFundAiSummary();
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('主力资金 AI 总结失败:', error);
    res.status(500).json({ success: false, message: error.message || '主力资金 AI 总结失败' });
  }
});

// 主力资金页面 AI 上下文（用于拷贝到豆包/千问等平台）
app.post('/main_fund/ai_context', async (req, res) => {
  try {
    const result = await getMainFundAiContext();
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('主力资金 AI 上下文失败:', error);
    res.status(500).json({ success: false, message: error.message || '主力资金 AI 上下文失败' });
  }
});

// ==================== 重点板块配置 CRUD ====================
app.get('/api/blocks_config', (req, res) => {
  try {
    const list = getBlocksConfig();
    res.json({ success: true, data: list });
  } catch (error) {
    console.error('获取板块配置失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取板块配置失败' });
  }
});

app.post('/api/blocks_config', async (req, res) => {
  try {
    const { action, block, blockName } = req.body || {};
    if (!action || !['add', 'addBlock', 'update', 'updateBlock', 'delete', 'deleteByName'].includes(action)) {
      return res.status(400).json({ success: false, message: 'action 必须为 add/addBlock/update/updateBlock/delete/deleteByName' });
    }
    // 需要立即拉行情的板块名集合：add / addBlock 写完配置后同步刷一次该板块的行情
    let blockToRefresh = null;
    let data;
    if (action === 'add') {
      if (!block?.blockName || !block?.code || !block?.name) {
        return res.status(400).json({ success: false, message: 'block 需包含 blockName/code/name' });
      }
      data = addBlock(block);
      blockToRefresh = block.blockName;
    } else if (action === 'addBlock') {
      const { blockName: newBlockName, stocks, tag } = req.body || {};
      if (!newBlockName) {
        return res.status(400).json({ success: false, message: 'blockName 不能为空' });
      }
      data = addBlockName({ blockName: newBlockName, stocks: stocks || [], tag });
      blockToRefresh = newBlockName;
    } else if (action === 'updateBlock') {
      const { blockName, newBlockName, tag } = req.body || {};
      if (!blockName) {
        return res.status(400).json({ success: false, message: 'blockName 不能为空' });
      }
      data = updateBlockInfo({ blockName, newBlockName, tag });
      // 板块改名：新旧板块名都尝试刷一遍（兜底）
      blockToRefresh = blockName !== (newBlockName || blockName) ? [blockName, newBlockName] : blockName;
    } else if (action === 'update') {
      if (!block?.code) {
        return res.status(400).json({ success: false, message: 'block.code 不能为空' });
      }
      data = updateBlock(block);
      // 改名/改板块：原板块和新板块都刷一下
      const oldBlock = block.originalBlockName || block.blockName;
      blockToRefresh = oldBlock !== block.blockName ? [oldBlock, block.blockName] : block.blockName;
    } else if (action === 'delete') {
      if (!block?.code) {
        return res.status(400).json({ success: false, message: 'block.code 不能为空' });
      }
      data = deleteBlock(block.code, block.blockName);
      blockToRefresh = block.blockName;
    } else if (action === 'deleteByName') {
      if (!blockName) {
        return res.status(400).json({ success: false, message: 'blockName 不能为空' });
      }
      data = deleteBlockByName(blockName);
    }
    // 写完配置后同步拉取该板块的行情涨跌幅，让前端立刻看到带数据的板块
    const refreshResults = [];
    if (blockToRefresh) {
      const targets = Array.isArray(blockToRefresh) ? blockToRefresh : [blockToRefresh];
      for (const name of targets.filter(Boolean)) {
        try {
          const r = await refreshBlockData(name);
          refreshResults.push({ blockName: name, success: r.success });
        } catch (e) {
          refreshResults.push({ blockName: name, success: false, message: e.message });
        }
      }
    }
    res.json({ success: true, data, refreshResults });
  } catch (error) {
    console.error('更新板块配置失败:', error);
    res.status(500).json({ success: false, message: error.message || '更新板块配置失败' });
  }
});

// ==================== 板块 AI 分析 ====================
// 拷贝上下文（返回 prompt 字符串供前端写入剪贴板）
app.post('/api/block_ai_context', async (req, res) => {
  try {
    const { days } = req.body || {};
    const result = await getBlockAiContext(Number(days) || 10);
    res.json(result);
  } catch (error) {
    console.error('获取板块 AI 上下文失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取板块 AI 上下文失败' });
  }
});

// 直接调用 AI 分析
app.post('/api/block_ai_analysis', async (req, res) => {
  try {
    const { days } = req.body || {};
    const result = await runBlockAiAnalysis(Number(days) || 10);
    res.json(result);
  } catch (error) {
    console.error('板块 AI 分析失败:', error);
    res.status(500).json({ success: false, message: error.message || '板块 AI 分析失败' });
  }
});

// ==================== AI 选股 ====================
// AI 选股上下文（用于复制到豆包/千问等平台）
app.post('/ai_stock_screen/context', async (req, res) => {
  try {
    const result = getAiScreenContext();
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('AI 选股上下文失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 选股上下文失败' });
  }
});

// AI 选股（直接调用 AI）
app.post('/ai_stock_screen/run', async (req, res) => {
  try {
    const result = await runAiScreen();
    res.json(result);
  } catch (error) {
    console.error('AI 选股失败:', error);
    res.status(500).json({ success: false, message: error.message || 'AI 选股失败' });
  }
});

// ==================== 数据中心 ====================
// 列出 data 目录下所有数据文件（树形结构）
app.get('/data_center/files', (req, res) => {
  try {
    const tree = listDataFiles();
    res.json({ success: true, data: tree });
  } catch (error) {
    console.error('列出数据文件失败:', error);
    res.status(500).json({ success: false, message: error.message || '列出数据文件失败' });
  }
});

// 读取单个数据文件内容
app.get('/data_center/file', (req, res) => {
  try {
    const filePath = req.query.path;
    if (!filePath) {
      return res.status(400).json({ success: false, message: '缺少 path 参数' });
    }
    const content = readDataFile(filePath);
    res.json({ success: true, data: content, path: filePath });
  } catch (error) {
    console.error('读取数据文件失败:', error);
    res.status(500).json({ success: false, message: error.message || '读取数据文件失败' });
  }
});

// 批量读取多个数据文件
app.post('/data_center/batch_files', (req, res) => {
  try {
    const { paths } = req.body || {};
    if (!Array.isArray(paths) || paths.length === 0) {
      return res.status(400).json({ success: false, message: '缺少 paths 参数' });
    }
    const result = readDataFilesBatch(paths);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('批量读取数据文件失败:', error);
    res.status(500).json({ success: false, message: error.message || '批量读取数据文件失败' });
  }
});

// 获取所有别名映射
app.get('/data_center/aliases', (req, res) => {
  try {
    const aliases = getAliases();
    res.json({ success: true, data: aliases });
  } catch (error) {
    console.error('获取别名映射失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取别名映射失败' });
  }
});

// 设置单个别名
app.post('/data_center/alias', (req, res) => {
  try {
    const { path: filePath, alias } = req.body || {};
    if (!filePath) {
      return res.status(400).json({ success: false, message: '缺少 path 参数' });
    }
    const aliases = setAlias(filePath, alias || '');
    res.json({ success: true, data: aliases });
  } catch (error) {
    console.error('设置别名失败:', error);
    res.status(500).json({ success: false, message: error.message || '设置别名失败' });
  }
});

// 获取所有隐藏路径
app.get('/data_center/hidden', (req, res) => {
  try {
    const hidden = getHiddenPaths();
    res.json({ success: true, data: hidden });
  } catch (error) {
    console.error('获取隐藏路径失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取隐藏路径失败' });
  }
});

// 设置隐藏/显示
app.post('/data_center/hidden', (req, res) => {
  try {
    const { path: filePath, hidden } = req.body || {};
    if (!filePath) {
      return res.status(400).json({ success: false, message: '缺少 path 参数' });
    }
    const hiddenList = setHiddenPath(filePath, !!hidden);
    res.json({ success: true, data: hiddenList });
  } catch (error) {
    console.error('设置隐藏失败:', error);
    res.status(500).json({ success: false, message: error.message || '设置隐藏失败' });
  }
});

// 批量获取多只股票的 K 线数据
app.post('/data_center/stocks_kline', async (req, res) => {
  try {
    const { codes, limit } = req.body || {};
    if (!Array.isArray(codes) || codes.length === 0) {
      return res.status(400).json({ success: false, message: '缺少 codes 参数' });
    }
    const klineLimit = Number(limit) || 100;
    const results = {};
    await Promise.all(codes.map(async (code) => {
      try {
        results[code] = await getSingleStockData(code, klineLimit);
      } catch (e) {
        results[code] = { __error: e.message };
      }
    }));
    res.json({ success: true, data: results });
  } catch (error) {
    console.error('批量获取股票K线数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '批量获取股票K线数据失败' });
  }
});

// 批量获取多只股票的分时数据
app.post('/data_center/stocks_tline', async (req, res) => {
  try {
    const { codes } = req.body || {};
    if (!Array.isArray(codes) || codes.length === 0) {
      return res.status(400).json({ success: false, message: '缺少 codes 参数' });
    }
    const results = {};
    await Promise.all(codes.map(async (code) => {
      try {
        const tline = await getSingleStockTlineData(code);
        results[code] = tline || { __error: '无数据' };
      } catch (e) {
        results[code] = { __error: e.message };
      }
    }));
    res.json({ success: true, data: results });
  } catch (error) {
    console.error('批量获取股票分时数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '批量获取股票分时数据失败' });
  }
});

// 批量获取指数 K 线数据（可选指定指数代码列表）
app.post('/data_center/indexes_kline', async (req, res) => {
  try {
    const { codes, limit } = req.body || {};
    // 默认拉取三大指数
    const targetCodes = Array.isArray(codes) && codes.length > 0
      ? codes
      : ['sh000001', 'sz399006', 'sh000688'];
    const klineLimit = Number(limit) || 100;
    const results = {};
    await Promise.all(targetCodes.map(async (code) => {
      try {
        results[code] = await getSingleStockData(code, klineLimit);
      } catch (e) {
        results[code] = { __error: e.message };
      }
    }));
    res.json({ success: true, data: results });
  } catch (error) {
    console.error('批量获取指数K线数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '批量获取指数K线数据失败' });
  }
});

// 批量获取指数分时数据（可选指定日期，默认当天）
app.post('/data_center/indexes_tline', async (req, res) => {
  try {
    const { codes, date } = req.body || {};
    const targetCodes = Array.isArray(codes) && codes.length > 0
      ? codes
      : ['sh000001', 'sz399006', 'sh000688'];
    const now = new Date();
    const dateStr = date || `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const results = {};
    await Promise.all(targetCodes.map(async (code) => {
      try {
        const tline = await getSingleStockTlineData(code);
        results[code] = tline || { __error: '无数据' };
      } catch (e) {
        results[code] = { __error: e.message };
      }
    }));
    res.json({ success: true, data: results, date: dateStr });
  } catch (error) {
    console.error('批量获取指数分时数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '批量获取指数分时数据失败' });
  }
});

// 获取开盘攻防分数（基于最近3min快照动态计算）
app.get('/opening_battle_score', (req, res) => {
  try {
    const score = getAttackDefenseScore();
    res.json(score);
  } catch (error) {
    console.error('获取攻防分数失败:', error);
    res.status(500).json({ message: error.message || '获取失败' });
  }
});

// 获取隔夜美股数据（按日期读取已存储的快照）
app.get('/overnight_meigu', async (req, res) => {
  try {
    const refresh = String(req.query.refresh || '') === '1';
    const queryDate = req.query.date;

    // refresh=1 仅允许当天数据强制重新拉取并覆盖存储
    if (refresh) {
      const payload = await refreshOvernightMeiguData();
      return res.json({ success: true, data: payload.data, date: payload.date, fetchTime: payload.fetchTime });
    }

    // 有 date 参数：读取指定日期的快照；无 date 参数：读取最新可用日期
    let dateStr = queryDate;
    if (!dateStr) {
      dateStr = getLatestMeiguDate();
    }

    if (!dateStr) {
      return res.json({ success: true, data: [], date: null, fetchTime: null });
    }

    const payload = getOvernightMeiguData(dateStr);
    if (!payload) {
      return res.json({ success: true, data: [], date: dateStr, fetchTime: null });
    }

    res.json({ success: true, data: payload.data || [], date: payload.date, fetchTime: payload.fetchTime });
  } catch (error) {
    console.error('获取隔夜美股数据失败:', error);
    res.status(500).json({ success: false, message: error.message || '获取隔夜美股数据失败' });
  }
});

// ==================== 盘中市场快照飞书播报（后端自主调度，前端零逻辑）====================
// 交易时段（工作日 9:30-11:30、13:00-15:00）内每 5 分钟播报一次；
// 时间戳持久化在 data/feishu_market_snapshot_state.json，服务重启/多页面打开均不会重复发送
const MARKET_SNAPSHOT_STATE_FILE = path.join(__dirname, 'data/feishu_market_snapshot_state.json');
const MARKET_SNAPSHOT_MIN_INTERVAL = 5 * 60 * 1000;

const readMarketSnapshotLastSentAt = () => {
  try {
    if (!fs.existsSync(MARKET_SNAPSHOT_STATE_FILE)) return 0;
    const state = JSON.parse(fs.readFileSync(MARKET_SNAPSHOT_STATE_FILE, 'utf8'));
    return Number(state.lastSentAt) || 0;
  } catch (error) {
    console.error('读取市场快照发送时间戳失败:', error);
    return 0;
  }
};

const writeMarketSnapshotLastSentAt = (ts) => {
  try {
    fs.writeFileSync(MARKET_SNAPSHOT_STATE_FILE, JSON.stringify({ lastSentAt: ts }, null, 2));
  } catch (error) {
    console.error('写入市场快照发送时间戳失败:', error);
  }
};

// 是否处于可播报时段：交易日（以交易日历为准，自动剔除周末与法定节假日）且在 9:30-11:30 或 13:00-15:00 内
const isInMarketSnapshotWindow = () => {
  const { isTradingDay } = require('./utils/tradingDay');
  const now = dayjs();
  if (!isTradingDay(now.toDate())) return false;
  const totalMinutes = now.hour() * 60 + now.minute();
  return (totalMinutes >= 570 && totalMinutes < 690) || (totalMinutes >= 780 && totalMinutes < 900);
};

// 发送盘中市场快照：拉取大盘/成交额/指数/情绪数据 → 计算近5分钟主力净流入 → 发飞书文本
const runMarketSnapshotJob = async () => {
  const lastSentAt = readMarketSnapshotLastSentAt();
  // 距上次发送不足 5 分钟直接跳过
  if (Date.now() - lastSentAt < MARKET_SNAPSHOT_MIN_INTERVAL) return;
  // 先同步写入占坑，避免多个检查周期并发通过冷却检查导致重复发送
  writeMarketSnapshotLastSentAt(Date.now());
  try {
    // 并行获取：大盘资金/成交量 + 盘中资金分时序列 + 创业板/科创板指数 + 触发科技情绪重新计算
    const [dapanData, amountHistory, indexKlineData, emotionData] = await Promise.all([
      getAllDaPanData(),
      getAmountHistory(),
      getAllIndexKlineData(),
      updateCurrentTechIndexData(),
    ]);
    // 同步写入情绪分时数据（与原 /update_emotion_data 接口行为保持一致）
    try {
      await forceRecordTechEmotionIntraday(emotionData);
    } catch (e) {
      console.error('市场快照写入情绪分时数据失败:', e.message);
    }

    // K线数据按日期升序排列（最旧在前），最新一条在数组末尾
    const cybArr = indexKlineData?.chuangyebanData || [];
    const kcbArr = indexKlineData?.kechuangbanData || [];

    // 资金净流入：与盯盘页/训练营/回测完全同口径 —— 对分时快照按 5min 分桶
    // （边界 9:35/13:05 起，窗口取最后一条），取最近两个「已走完」桶累计值之差
    // 注意：本任务在每 5 分钟边界后几秒触发，边界后新写入的采样点会滚入下一个桶，
    // 若直接取 last/prev 两桶，实际是相隔几秒的两次采样之差，结果恒为 0.00
    const calcMainMoney5minDiff = () => {
      const buckets = aggregateByInterval(
        Array.isArray(amountHistory) ? amountHistory : [],
        5
      );
      if (!buckets || buckets.length < 2) return null;
      // 桶标签 = 窗口结束边界，窗口尚未走完的桶（标签时间 > 当前时刻）不参与比较
      const nowTotalMin = dayjs().hour() * 60 + dayjs().minute();
      const completeBuckets = buckets.filter((b) => {
        const labelMin = parseInt(b.time.slice(0, 2), 10) * 60 + parseInt(b.time.slice(2, 4), 10);
        return labelMin <= nowTotalMin;
      });
      if (!completeBuckets || completeBuckets.length < 2) return null;
      const last = completeBuckets[completeBuckets.length - 1];
      const prev = completeBuckets[completeBuckets.length - 2];
      const diff = Number(last.mainMoney) - Number(prev.mainMoney);
      if (!Number.isFinite(diff)) return null;
      return `${diff > 0 ? '+' : ''}${diff.toFixed(2)}`;
    };

    const textContent = feishuNotify.buildMarketSnapshotText({
      mainMoney: calcMainMoney5minDiff() || dapanData?.mainMoney,
      amountChangeDiff: dapanData?.amountChangeDiff,
      chuangyeban: cybArr[cybArr.length - 1] || null,
      kechuangban: kcbArr[kcbArr.length - 1] || null,
      techEmotion: emotionData ?? null,
    });
    const sendResult = await feishuNotify.sendFeishuText(textContent);
    if (!sendResult.success) {
      // 发送失败回滚占坑时间戳，下一轮检查可立即重试
      writeMarketSnapshotLastSentAt(lastSentAt);
      console.error('发送盘中市场快照失败:', sendResult.error);
    } else {
      console.log('盘中市场快照已发送');
    }
  } catch (error) {
    writeMarketSnapshotLastSentAt(lastSentAt);
    console.error('发送盘中市场快照失败:', error);
  }
};

// 每分钟检查一次：处于可播报时段才执行，冷却由时间戳文件控制
setInterval(() => {
  if (isInMarketSnapshotWindow()) runMarketSnapshotJob();
}, 60 * 1000);

// 连板网每日连板数据：交易日 15:05 后用 Puppeteer 打开 today.html 拦截 HTML 刷新当日数据（见 service/lianban.js）
// 挂在常驻的 Web 服务进程上（poll 进程 15:05 收盘后会自动退出，无法覆盖盘后任务）
scheduleLianbanDaily(15, 5);

// ==================== akshare 数据接口（python 脚本数据源，见 service/akData.js） ====================

// 财联社新闻（可选参数 symbol: 全部/重点，默认全部）
app.get('/api/ak/cls_news', async (req, res) => {
  try {
    const data = await getClsNews(req.query.symbol);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取财联社新闻失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 板块异动
app.get('/api/ak/board_change', async (req, res) => {
  try {
    const data = await getBoardChange();
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取板块异动失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 盘口异动（全部 18 种异动类型合并，按时间倒序，最多 300 条）
app.get('/api/ak/stock_changes', async (req, res) => {
  try {
    const data = await getStockChangesAll();
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取盘口异动失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 同花顺个股热度前 100（node 直接请求同花顺热度榜，不再走 python akshare）
app.get('/api/ak/hot_rank', async (req, res) => {
  try {
    const data = await getThsHotRank();
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取同花顺热度榜失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 机构参与度（东财千股千评-主力控盘，按交易日；code 传 6 位股票代码）
app.get('/api/ak/jgcyd', async (req, res) => {
  try {
    const data = await getInstitutionParticipation(req.query.code);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取机构参与度失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 个股新闻（东财，code 传 6 位股票代码）
app.get('/api/ak/stock_news', async (req, res) => {
  try {
    const data = await getStockNews(req.query.code);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取个股新闻失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 主营介绍（同花顺，code 传 6 位股票代码）
app.get('/api/ak/stock_zyjs', async (req, res) => {
  try {
    const data = await getStockZyjs(req.query.code);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取主营介绍失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 新浪行业-板块行情（indicator 可选，默认新浪行业）
app.get('/api/ak/sector_spot', async (req, res) => {
  try {
    const data = await getSectorSpot(req.query.indicator);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取板块行情失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 新浪行业-板块成分股详情（sector 传板块行情返回的 label）
app.get('/api/ak/sector_detail', async (req, res) => {
  try {
    const data = await getSectorDetail(req.query.sector);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取板块成分股失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 外盘期货实时行情（新浪，symbol 如 OIL 布伦特原油 / GC 纽约金，可逗号分隔多个）
app.get('/api/ak/foreign_commodity', async (req, res) => {
  try {
    const data = await getForeignCommodity(req.query.symbol);
    res.json({ success: true, data });
  } catch (error) {
    console.error('获取外盘期货行情失败:', error.message);
    res.json({ success: false, message: error.message });
  }
});

// 启动服务
const server = app.listen(port, () => {
  console.log(`服务运行在 http://localhost:${port}`);
  console.log('轮询服务已分离到单独脚本，请运行 npm run poll 启动轮询');
  // 自选股日K线预热（异步、不阻塞启动）：刷新 kline_cache 当日有效性，避免实时行情/回测路径首查走 HTTP
  require('./service/trainingCamp').prewarmKlineCache().then(r => {
    console.log(`自选股日K线预热完成：${r.total} 只中刷新 ${r.fetched} 只`);
  }).catch(() => { /* 预热失败不影响服务 */ });
  // 买点诊断后端集中化：WebSocket 与 HTTP 共用同一 http.Server，并启动 10s 集中推送
  wsServer.attach(server, port);
  buyPointPushService.start();
  sellPointPushService.start();
  // 10 分钟监控：交易日每整 10 分钟读取本地分时缓存生成快照，写入当日缓存并经 WS 推送前端弹卡
  monitorSnapshot.start();
  // 大盘放量急拉监控：后端判定条件并实时拉取重点板块数据，全部就绪后经 WS 推送前端直接弹窗
  marketSurgeAlert.start();
  // 板块高潮监测：每 5 分钟判定一次，新达到高潮时经 WS 推送前端弹窗
  blockClimax.start();
  // 策略中心轮询：新命中经 WS（type:'strategy_signal'）推送前端全局卡片 + 登记 pending_alerts 对账。
  // 必须在本进程启动——WS 服务（wsServer.attach）只挂载在 index.js；之前在 poll.js 进程里
  // broadcast 因 wss 为 null 静默空转，导致记录写入但全局卡片/对账补弹均收不到（2026-11-10 修复）
  startStrategyPolling();
  // 情绪游资-极致赔率：仅在拍板模式为 wash_fusion_extreme_odds 时每 3s 轮询首板/二板候选与买点
  washFusionLive.start();
  // 冰点反弹-率先冲击5%：交易日 9:20-15:05 每 15s 轮询，买点 1 分钟诊断一次（2026-11-28 用户要求）
  iceReboundLive.start();
  // 板块集体高潮5%：交易日 9:30-15:05 每 30s 轮询，买点按 5 分钟桶诊断一次（2026-12-25 用户要求）
  blockClimaxLive.start();
  // 每日看盘计划：计划日期交易日按 checkpoints 固定时间点判定，经 WS 推送前端全局弹窗
  todayPlanMonitor.start();
  // 回测持仓镜像同步：每天首次启动后台跑一次快进快出策略回测，期末未卖持仓自动写入持仓管理
  backtestPositionMirror.start();
  // 快进快出「资金净流入阈值动态调节」：监听持仓管理增删股票——每次操作后台重跑回测并重算
  // 买点诊断资金净流入阈值（镜像同步自身产生的 add 已在启动回测中计入，mirrorSource 标记跳过）
  onPositionChange(({ mirrorSource }) => {
    if (mirrorSource === 'backtest_position_mirror') return;
    emoQuickFundGateLive.requestRecomputeBacktest('持仓管理增删股票');
  });
  // 月度策略报告：调度「每月最后一个交易日收盘后」自动执行，并在启动时检查/补充上月报告
  scheduleMonthlyReport();
  checkAndBackfillLastMonthReport();
});

// 关闭 HTTP 请求超时（Node 18+ 默认 300s）：模式诊断手动即时重算为无缓存纯实时，
// 全量重新在线拉取个股/板块分时可能超过 5 分钟，不能被服务器主动掐断
server.requestTimeout = 0;
server.headersTimeout = 0;

// 优雅关闭：Ctrl+C（SIGINT）/ kill（SIGTERM）时一并停止买点/卖点推送、关闭 WebSocket 与 HTTP 服务
let shuttingDown = false;
const shutdown = (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`收到 ${signal}，正在关闭 HTTP / WebSocket / 买点/卖点推送服务...`);
  try { buyPointPushService.stop(); } catch (e) { /* 忽略 */ }
  try { sellPointPushService.stop(); } catch (e) { /* 忽略 */ }
  try { washFusionLive.stop(); } catch (e) { /* 忽略 */ }
  try { iceReboundLive.stop(); } catch (e) { /* 忽略 */ }
  try { blockClimaxLive.stop(); } catch (e) { /* 忽略 */ }
  try { todayPlanMonitor.stop(); } catch (e) { /* 忽略 */ }
  try { monitorSnapshot.stop(); } catch (e) { /* 忽略 */ }
  try { marketSurgeAlert.stop(); } catch (e) { /* 忽略 */ }
  try { blockClimax.stop(); } catch (e) { /* 忽略 */ }
  try { wsServer.close(); } catch (e) { /* 忽略 */ }
  server.close(() => process.exit(0));
  // 兜底：3s 内未能正常关闭则强制退出
  setTimeout(() => process.exit(0), 3000).unref();
};
['SIGINT', 'SIGTERM'].forEach((sig) => {
  process.on(sig, () => shutdown(sig));
});
