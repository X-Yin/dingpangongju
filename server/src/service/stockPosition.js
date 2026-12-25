// 股票持仓服务
const { getClsReqMainFundUrl, getClsReqStockTlineDay5Url, getClsReqStockTlineUrl, batchParallel, isTradingDay } = require('../utils');
const { getMonitorStocks } = require('./monitorStock');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const dayjs = require('dayjs');

const stock_position_path = path.resolve(__dirname, '../data/stock_position.json');
const stock_position_fund_flow_path = path.resolve(__dirname, '../data/stock_position_fund_flow.json');
const stock_position_analysis_path = path.resolve(__dirname, '../data/stock_position_analysis.json');
const quant_analysis_path = path.resolve(__dirname, '../data/quant_analysis.json');
const DIAGNOSIS_SUMMARY_INTERVAL_MINUTES = 10;

const round = (value, digits = 2) => Number(Number(value || 0).toFixed(digits));
const toNumber = (value, fallback = 0) => {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
};
const formatSignedNumber = (value, digits = 2, suffix = '') => {
    const num = toNumber(value);
    return `${num >= 0 ? '+' : ''}${round(num, digits)}${suffix}`;
};
const formatAmountInYi = (value) => `${formatSignedNumber(value, 2)}亿`;
const timeToMinutes = (value) => {
    const normalized = String(value || '').padEnd(6, '0');
    const hh = Number(normalized.slice(0, 2));
    const mm = Number(normalized.slice(2, 4));
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return 0;
    return hh * 60 + mm;
};
const minutesToDisplay = (totalMinutes) => {
    const minutes = Math.max(0, Number(totalMinutes) || 0);
    const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
    const mm = String(minutes % 60).padStart(2, '0');
    return `${hh}:${mm}`;
};
const getDiagnosisBucketStartMinutes = (time) => {
    const minutes = timeToMinutes(time);
    return Math.floor(minutes / DIAGNOSIS_SUMMARY_INTERVAL_MINUTES) * DIAGNOSIS_SUMMARY_INTERVAL_MINUTES;
};
const buildDiagnosisRangeLabel = (bucketStartMinutes) => {
    const endMinutes = bucketStartMinutes + DIAGNOSIS_SUMMARY_INTERVAL_MINUTES;
    return `${minutesToDisplay(bucketStartMinutes)} - ${minutesToDisplay(endMinutes)}`;
};

const readJsonFile = (filePath, fallback) => {
    try {
        const raw = fs.readFileSync(filePath, 'utf8').trim();
        if (!raw) return fallback;
        return JSON.parse(raw);
    } catch (error) {
        return fallback;
    }
};

const writeJsonFile = (filePath, data) => {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
};

// 检查当前是否为交易时间（交易日 9:15 - 15:05，交易日以交易日历为准）
const isTradingTime = () => {
    const now = dayjs();
    if (!isTradingDay(now.toDate())) return false;
    const cur = now.hour() * 60 + now.minute();
    return cur >= 9 * 60 + 15 && cur <= 15 * 60 + 5;
};

// 读取持仓列表：同一股票允许存在多笔持仓，故每笔持仓以唯一 id 标识（历史数据读入时自动补齐）
const readStockPositionsFile = () => {
    const list = readJsonFile(stock_position_path, []);
    if (!Array.isArray(list)) return [];
    let changed = false;
    list.forEach((item) => {
        if (!item.id) {
            item.id = `${item.code}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            changed = true;
        }
    });
    if (changed) writeJsonFile(stock_position_path, list);
    return list;
};

// 同一股票最多可添加的持仓笔数
const MAX_POSITIONS_PER_CODE = 2;
// 仓位可选项（百分比）
const POSITION_WEIGHT_OPTIONS = [25, 50, 75, 100];
// 顺逆周期标记（仅「情绪游资-极致胜率」/「攻防兼备」模式下前端展示、后端卖点使用）：
//   pro = 顺周期；reverse = 逆周期；未标记（缺省）按顺周期处理
const POSITION_CYCLE_OPTIONS = ['pro', 'reverse'];
// 统一卖点策略（2026-11-01 用户要求）：每笔持仓显式指定用哪一套卖点诊断口径，取代原顺/逆周期下拉框
//   tech_attack          科技进攻（科技卖点诊断）
//   extreme_win_pro      情绪游资极致胜率-顺周期（含⑪⑫竞价大幅低开后冲高回落 / 开盘自救）
//   extreme_win_reverse  情绪游资极致胜率-逆周期（关闭⑪⑫）
//   first_board_wash     首板起爆（首板洗盘-起爆拉升五条卖点，1min 时间桶）
//   second_board_wash    二板起爆（放量洗盘-二板起爆七条卖点，1min 时间桶）
//   未设置时按当前全局策略模式回退（保持旧行为）
const POSITION_SELL_STRATEGY_OPTIONS = ['tech_attack', 'extreme_win_pro', 'extreme_win_reverse', 'first_board_wash', 'second_board_wash', 'ice_rebound', 'highest_3d_gain', 'guerrilla', 'block_climax'];

// 读取资金流向全部数据
const readFundFlowData = () => readJsonFile(stock_position_fund_flow_path, {});

const getQuantAnalysisMap = () => {
    const quantData = readJsonFile(quant_analysis_path, {});
    const analysis = Array.isArray(quantData?.analysis) ? quantData.analysis : [];
    return new Map(analysis.map((item) => [item.code, item]));
};

const getVolumeState = (volumeDiffPercent) => {
    if (volumeDiffPercent >= 20) return '放量';
    if (volumeDiffPercent <= -12) return '缩量';
    return '平量';
};

const getRiskLevelBySignal = (signalType) => {
    if (signalType === 'warning') return '高';
    if (signalType === 'mixed') return '中';
    return '低';
};

const getSignalPriority = (signalType) => {
    if (signalType === 'warning') return 4;
    if (signalType === 'bullish') return 3;
    if (signalType === 'mixed') return 2;
    return 1;
};

const buildVolumeComparison = (tline = []) => {
    if (!Array.isArray(tline) || tline.length < 2) {
        return {
            currentMinute: '',
            todayTotal: 0,
            prevTotal: 0,
            volumeDiff: 0,
            volumeDiffPercent: 0,
            volumeState: '平量',
            hasEnoughData: false,
        };
    }

    const dates = [...new Set(tline.map((item) => item.date))].sort((a, b) => a - b);
    if (dates.length < 2) {
        return {
            currentMinute: '',
            todayTotal: 0,
            prevTotal: 0,
            volumeDiff: 0,
            volumeDiffPercent: 0,
            volumeState: '平量',
            hasEnoughData: false,
        };
    }

    const latestDate = dates[dates.length - 1];
    const prevDate = dates[dates.length - 2];
    const latestDayLine = tline.filter((item) => item.date === latestDate);
    const prevDayLine = tline.filter((item) => item.date === prevDate);
    const currentMinute = latestDayLine.length > 0 ? latestDayLine[latestDayLine.length - 1].minute : 0;
    const todayTotal = latestDayLine
        .filter((line) => line.minute <= currentMinute)
        .reduce((sum, line) => sum + toNumber(line.business_amount), 0);
    const prevTotal = prevDayLine
        .filter((line) => line.minute <= currentMinute)
        .reduce((sum, line) => sum + toNumber(line.business_amount), 0);
    const volumeDiff = todayTotal - prevTotal;
    const volumeDiffPercent = prevTotal !== 0 ? round((volumeDiff / prevTotal) * 100) : 0;

    return {
        currentMinute,
        todayTotal,
        prevTotal,
        volumeDiff,
        volumeDiffPercent,
        volumeState: getVolumeState(volumeDiffPercent),
        hasEnoughData: true,
    };
};

const getRecentReferenceRecord = (records = [], lookback = 5) => {
    if (!records.length) return null;
    const index = Math.max(0, records.length - 1 - lookback);
    return records[index];
};

const buildFundFlowMetrics = (records = []) => {
    if (!records.length) {
        return {
            latestMainFund: 0,
            latestChange: 0,
            recentFundChange: 0,
            recentChangeDelta: 0,
            sessionHighChange: 0,
            sessionLowChange: 0,
            amplitude: 0,
            pullbackFromHigh: 0,
            reboundFromLow: 0,
            fundPeak: 0,
            fundDrawdown: 0,
        };
    }

    const latest = records[records.length - 1];
    const reference = getRecentReferenceRecord(records, 5) || latest;
    const changeList = records.map((item) => toNumber(item.change));
    const fundList = records.map((item) => toNumber(item.mainFund));
    const sessionHighChange = Math.max(...changeList);
    const sessionLowChange = Math.min(...changeList);
    const fundPeak = Math.max(...fundList);
    const latestMainFund = toNumber(latest.mainFund);
    const latestChange = toNumber(latest.change);

    return {
        latestMainFund,
        latestChange,
        recentFundChange: round(latestMainFund - toNumber(reference.mainFund)),
        recentChangeDelta: round(latestChange - toNumber(reference.change)),
        sessionHighChange: round(sessionHighChange),
        sessionLowChange: round(sessionLowChange),
        amplitude: round(sessionHighChange - sessionLowChange),
        pullbackFromHigh: round(sessionHighChange - latestChange),
        reboundFromLow: round(latestChange - sessionLowChange),
        fundPeak: round(fundPeak),
        fundDrawdown: round(latestMainFund - fundPeak),
    };
};

const buildHoldingInterpretation = ({
    stock,
    flowMetrics,
    volumeMetrics,
    quantStock,
}) => {
    const latestChange = flowMetrics.latestChange;
    const recentFundChange = flowMetrics.recentFundChange;
    const latestMainFund = flowMetrics.latestMainFund;
    const volumeDiffPercent = volumeMetrics.volumeDiffPercent;
    const volumeState = volumeMetrics.volumeState;
    const pullbackFromHigh = flowMetrics.pullbackFromHigh;
    const reboundFromLow = flowMetrics.reboundFromLow;
    const amplitude = flowMetrics.amplitude;

    let pattern = '横盘震荡';
    let capitalAction = '震荡换手';
    let signalType = 'neutral';
    let suggestion = '先观察分时高低点是否被突破，再决定是否加减仓。';

    if (latestChange >= 5) {
        pattern = volumeState === '放量' ? '放量大涨' : (volumeState === '缩量' ? '缩量大涨' : '大涨');
        if (recentFundChange >= 0.3 || latestMainFund >= 0.8) {
            capitalAction = '抢筹';
            signalType = 'bullish';
            suggestion = '可继续持有，重点观察量价能否继续共振，避免追高加仓过猛。';
        } else if (pullbackFromHigh >= 2 && (recentFundChange <= -0.2 || flowMetrics.fundDrawdown <= -0.3)) {
            capitalAction = '出货';
            signalType = 'warning';
            suggestion = '冲高回落且资金回吐明显，优先防守，必要时分批减仓。';
        } else {
            capitalAction = '诱多';
            signalType = 'mixed';
            suggestion = '涨幅不小但资金未同步跟进，谨防尾盘回落，暂不追高。';
        }
    } else if (latestChange >= 1.5) {
        pattern = volumeState === '放量' ? '放量上涨' : (volumeState === '缩量' ? '缩量上涨' : '温和上涨');
        if (volumeState === '放量' && recentFundChange >= 0.2) {
            capitalAction = '抢筹';
            signalType = 'bullish';
            suggestion = '上涨过程中仍有新增主力流入，持有为主，等待趋势确认。';
        } else if (volumeState === '缩量' && recentFundChange >= 0) {
            capitalAction = '锁仓上行';
            signalType = 'bullish';
            suggestion = '缩量上涨多为筹码锁定，若回踩不破可继续持有。';
        } else if (volumeState === '放量' && recentFundChange < 0) {
            capitalAction = '诱多';
            signalType = 'mixed';
            suggestion = '价升量增但资金边际转弱，注意高位承接是否衰减。';
        }
    } else if (latestChange <= -5) {
        pattern = volumeState === '放量' ? '放量大跌' : (volumeState === '缩量' ? '缩量大跌' : '大跌');
        if (volumeState === '放量' && recentFundChange <= -0.3) {
            capitalAction = '出货';
            signalType = 'warning';
            suggestion = '放量杀跌且主力持续流出，优先控制回撤，避免死扛。';
        } else if (volumeState === '缩量' && recentFundChange >= 0.2) {
            capitalAction = '诱空';
            signalType = 'mixed';
            suggestion = '跌势中仍有承接，先观察是否出现止跌回拉，避免低位恐慌卖出。';
        } else {
            capitalAction = '恐慌释放';
            signalType = 'warning';
            suggestion = '短线情绪偏弱，先看能否缩量止跌，不能止跌就继续防守。';
        }
    } else if (latestChange <= -1.5) {
        pattern = volumeState === '放量' ? '放量下跌' : (volumeState === '缩量' ? '缩量回调' : '回调整理');
        if (volumeState === '缩量' && recentFundChange >= 0) {
            capitalAction = '洗盘';
            signalType = 'mixed';
            suggestion = '缩量回调且资金未显著恶化，更像洗盘，先看支撑是否有效。';
        } else if (volumeState === '放量' && recentFundChange < 0) {
            capitalAction = '出货';
            signalType = 'warning';
            suggestion = '放量回落更偏向资金撤退，若反抽无力可考虑减仓。';
        }
    } else {
        pattern = '横盘震荡';
        if (amplitude <= 2 && recentFundChange >= 0.25 && latestMainFund >= 0) {
            capitalAction = '横盘抢筹';
            signalType = 'bullish';
            suggestion = '价格横住但资金持续抬升，留意后续向上突破。';
        } else if (amplitude <= 2 && recentFundChange <= -0.25 && latestMainFund < 0) {
            capitalAction = '横盘出货';
            signalType = 'warning';
            suggestion = '价格看似平稳但资金持续流出，防止后续补跌。';
        } else if (reboundFromLow >= 1 && latestChange < 0 && recentFundChange > 0) {
            capitalAction = '诱空';
            signalType = 'mixed';
            suggestion = '低位回拉说明承接尚在，先看是否继续修复。';
        } else if (pullbackFromHigh >= 1 && latestChange > 0 && recentFundChange < 0) {
            capitalAction = '诱多';
            signalType = 'mixed';
            suggestion = '盘中冲高后资金回吐，先观察回踩承接，不宜追涨。';
        }
    }

    const summaryParts = [
        `${pattern}，当前涨幅 ${formatSignedNumber(latestChange, 2, '%')}`,
        `同刻量能 ${formatSignedNumber(volumeDiffPercent, 2, '%')}`,
        `近5分钟主力资金变化 ${formatAmountInYi(recentFundChange)}`,
    ];

    if (quantStock?.action) {
        summaryParts.push(`量化建议偏向 ${quantStock.action}`);
    }

    return {
        code: stock.code,
        name: stock.name,
        blockName: quantStock?.blockName || stock.blockName || '-',
        pattern,
        capitalAction,
        signalType,
        riskLevel: getRiskLevelBySignal(signalType),
        summary: `${summaryParts.join('，')}。当前更像${capitalAction}。`,
        suggestion,
        metrics: {
            latestChange,
            latestMainFund,
            recentFundChange,
            recentChangeDelta: flowMetrics.recentChangeDelta,
            volumeDiffPercent,
            volumeState,
            amplitude,
            pullbackFromHigh,
            reboundFromLow,
        },
        quant: quantStock ? {
            type: quantStock.type,
            action: quantStock.action,
            strategy: quantStock.strategy,
            strengthScore: quantStock.strengthScore,
            reason: quantStock.reason,
        } : null,
        recentFlow: (Array.isArray(stock.records) ? stock.records : []).slice(-8),
        updatedTime: stock.updatedTime,
    };
};

const buildWindowDiagnosisEntry = ({
    startRecord,
    endRecord,
    previousEndRecord,
    bucketStartMinutes,
    quantStock,
}) => {
    if (!startRecord || !endRecord) return null;

    const startChange = round(toNumber(startRecord.change));
    const endChange = round(toNumber(endRecord.change));
    const intervalChangeDelta = round(endChange - startChange);
    const currentChange = endChange;
    const baselineChange = previousEndRecord
        ? round(toNumber(previousEndRecord.change, startChange))
        : round(toNumber(startRecord.change, currentChange));
    const changeDelta = round(currentChange - baselineChange);
    const currentFund = round(toNumber(endRecord.mainFund));
    const baselineFund = previousEndRecord
        ? round(toNumber(previousEndRecord.mainFund, toNumber(startRecord.mainFund)))
        : round(toNumber(startRecord.mainFund, currentFund));
    const fundDelta = round(currentFund - baselineFund);
    const volumeDiffPercent = round(toNumber(endRecord.volumeDiffPercent));
    const volumeState = endRecord.volumeState || getVolumeState(volumeDiffPercent);
    const latestPrice = toNumber(endRecord.latestPrice, null);
    const intervalLabel = buildDiagnosisRangeLabel(bucketStartMinutes);

    let pattern = '横盘震荡';
    if (changeDelta >= 1.2) {
        pattern = volumeState === '放量' ? '放量拉升' : '缩量拉升';
    } else if (changeDelta >= 0.2) {
        pattern = volumeState === '放量' ? '放量上涨' : '缩量上涨';
    } else if (changeDelta <= -1.2) {
        pattern = volumeState === '放量' ? '放量下跌' : '缩量下跌';
    } else if (changeDelta <= -0.2) {
        pattern = volumeState === '放量' ? '放量回落' : '缩量回落';
    }

    let capitalAction = '震荡换手';
    let signalType = 'neutral';

    if (changeDelta >= 0.8 && fundDelta >= 0.35) {
        capitalAction = '资金疯狂抢筹';
        signalType = 'bullish';
    } else if (changeDelta >= 0.3 && fundDelta >= 0.12) {
        capitalAction = '资金抢筹';
        signalType = 'bullish';
    } else if (changeDelta >= 0.2 && fundDelta <= -0.12) {
        capitalAction = '资金诱多';
        signalType = 'mixed';
    } else if (changeDelta <= -0.8 && fundDelta <= -0.35) {
        capitalAction = '资金加速出货';
        signalType = 'warning';
    } else if (changeDelta <= -0.3 && fundDelta <= -0.12) {
        capitalAction = '资金出货';
        signalType = 'warning';
    } else if (changeDelta <= -0.2 && fundDelta >= 0.08) {
        capitalAction = '资金诱空';
        signalType = 'mixed';
    } else if (Math.abs(changeDelta) < 0.2 && fundDelta >= 0.15) {
        capitalAction = '横盘吸筹';
        signalType = 'bullish';
    } else if (Math.abs(changeDelta) < 0.2 && fundDelta <= -0.15) {
        capitalAction = '横盘派发';
        signalType = 'warning';
    }

    const diagnosis = `${pattern}，${capitalAction}`;
    const notes = [
        `区间涨跌变化 ${formatSignedNumber(changeDelta, 2, '%')}`,
        `主力资金变化 ${formatAmountInYi(fundDelta)}`,
        `同刻量能 ${formatSignedNumber(volumeDiffPercent, 2, '%')}`,
    ];
    if (quantStock?.action) {
        notes.push(`量化偏向 ${quantStock.action}`);
    }

    return {
        time: endRecord.time,
        minute: String(endRecord.time || '').slice(0, 4),
        intervalLabel,
        pattern,
        capitalAction,
        diagnosis,
        signalType,
        riskLevel: getRiskLevelBySignal(signalType),
        notes: notes.join('，'),
        startChange,
        endChange,
        intervalChangeDelta,
        metrics: {
            changeDelta,
            fundDelta,
            currentChange,
            currentFund,
            volumeDiffPercent,
            volumeState,
            latestPrice,
        },
    };
};

const buildDiagnosisHistory = (records = [], quantStock) => {
    if (!Array.isArray(records) || !records.length) return [];
    const bucketMap = new Map();

    records.forEach((record) => {
        const bucketStartMinutes = getDiagnosisBucketStartMinutes(record.time);
        if (!bucketMap.has(bucketStartMinutes)) {
            bucketMap.set(bucketStartMinutes, []);
        }
        bucketMap.get(bucketStartMinutes).push(record);
    });

    const bucketEntries = [...bucketMap.entries()].sort((a, b) => a[0] - b[0]);

    return bucketEntries
        .map(([bucketStartMinutes, bucketRecords], index) => {
            const previousBucketRecords = index > 0 ? bucketEntries[index - 1][1] : null;
            const previousEndRecord = previousBucketRecords?.[previousBucketRecords.length - 1] || null;
            return buildWindowDiagnosisEntry({
                startRecord: bucketRecords[0],
                endRecord: bucketRecords[bucketRecords.length - 1],
                previousEndRecord,
                bucketStartMinutes,
                quantStock,
            });
        })
        .filter(Boolean);
};

const buildStockPositionAnalysis = ({ stockPositions, allData, today, extraSnapshotMap = {} }) => {
    const quantMap = getQuantAnalysisMap();
    const dayData = allData[today] || {};
    const list = [];

    for (const stock of stockPositions) {
        const records = Array.isArray(dayData[stock.code]) ? dayData[stock.code] : [];
        const flowMetrics = buildFundFlowMetrics(records);
        const volumeMetrics = extraSnapshotMap[stock.code]?.volumeMetrics || {
            currentMinute: '',
            todayTotal: 0,
            prevTotal: 0,
            volumeDiff: 0,
            volumeDiffPercent: 0,
            volumeState: '平量',
            hasEnoughData: false,
        };
        const latestSnapshot = extraSnapshotMap[stock.code]?.latestSnapshot || {};
        const quantStock = quantMap.get(stock.code);
        const diagnosisHistory = buildDiagnosisHistory(records, quantStock);
        const latestDiagnosis = diagnosisHistory[diagnosisHistory.length - 1] || null;

        const insight = buildHoldingInterpretation({
            stock: {
                ...stock,
                records,
                updatedTime: latestSnapshot.time || (records[records.length - 1]?.time || ''),
            },
            flowMetrics,
            volumeMetrics,
            quantStock,
        });

        list.push({
            ...insight,
            latestDiagnosis,
            diagnosisHistory,
            latestPrice: latestSnapshot.latestPrice ?? null,
        });
    }

    list.sort((a, b) => {
        const signalA = a.latestDiagnosis?.signalType || a.signalType;
        const signalB = b.latestDiagnosis?.signalType || b.signalType;
        if (getSignalPriority(signalA) !== getSignalPriority(signalB)) {
            return getSignalPriority(signalB) - getSignalPriority(signalA);
        }
        return Math.abs(toNumber(b.metrics?.latestChange)) - Math.abs(toNumber(a.metrics?.latestChange));
    });

    return {
        updateTime: new Date().toISOString(),
        date: today,
        trading: isTradingTime(),
        overview: {
            total: list.length,
            bullishCount: list.filter((item) => (item.latestDiagnosis?.signalType || item.signalType) === 'bullish').length,
            warningCount: list.filter((item) => (item.latestDiagnosis?.signalType || item.signalType) === 'warning').length,
            mixedCount: list.filter((item) => (item.latestDiagnosis?.signalType || item.signalType) === 'mixed').length,
        },
        list,
    };
};

const writeStockPositionAnalysis = (payload) => {
    writeJsonFile(stock_position_analysis_path, payload);
};

const getStockPositionAnalysisData = () => readJsonFile(stock_position_analysis_path, {
    updateTime: null,
    date: '',
    trading: false,
    overview: {
        total: 0,
        bullishCount: 0,
        warningCount: 0,
        mixedCount: 0,
    },
    list: [],
});

// 轮询持仓股票的主力资金净流入数据，每分钟保存一次，并同步生成持仓分析快照
const pollStockPositionFundFlow = (interval = 60000) => {
    const lastRecordMinuteRef = { date: '', minute: '' };
    const task = async () => {
        if (!isTradingTime()) return;
        const stock_positions = readStockPositionsFile();
        if (stock_positions.length === 0) {
            writeStockPositionAnalysis({
                updateTime: new Date().toISOString(),
                date: dayjs().format('YYYYMMDD'),
                trading: isTradingTime(),
                overview: { total: 0, bullishCount: 0, warningCount: 0, mixedCount: 0 },
                list: [],
            });
            return;
        }

        const now = dayjs();
        const today = now.format('YYYYMMDD');
        const time = now.format('HHmmss');
        const minuteKey = now.format('HHmm');
        // 同一分钟内不重复记录
        if (lastRecordMinuteRef.date === today && lastRecordMinuteRef.minute === minuteKey) return;
        lastRecordMinuteRef.date = today;
        lastRecordMinuteRef.minute = minuteKey;

        const allData = readFundFlowData();
        if (!allData[today]) allData[today] = {};
        const extraSnapshotMap = {};

        for (const item of stock_positions) {
            try {
                const mainFundUrl = getClsReqMainFundUrl(item.code);
                const tlineUrl = getClsReqStockTlineUrl(item.code);
                const day5TlineUrl = getClsReqStockTlineDay5Url(item.code);

                // 同时获取主力资金、当日分时和近五日分时
                const [fundRes, tlineRes, day5TlineRes] = await Promise.all([
                    axios.get(mainFundUrl),
                    axios.get(tlineUrl),
                    axios.get(day5TlineUrl),
                ]);

                const mainFundDiff = fundRes.data?.data?.main_fund_diff;
                const mainFund = round(toNumber(mainFundDiff) / 100000000);

                const line = tlineRes.data?.data?.line || [];
                const latestTline = line[line.length - 1];
                const change = latestTline ? toNumber(latestTline.change, null) : null;
                const latestPrice = latestTline ? toNumber(latestTline.last_px, null) : null;

                if (!allData[today][item.code]) allData[today][item.code] = [];
                allData[today][item.code].push({
                    time,
                    minute: minuteKey,
                    mainFund,
                    change,
                    latestPrice,
                    volumeDiffPercent: extraSnapshotMap[item.code]?.volumeMetrics?.volumeDiffPercent,
                    volumeState: extraSnapshotMap[item.code]?.volumeMetrics?.volumeState,
                });

                const day5Line = day5TlineRes.data?.data?.line || [];
                extraSnapshotMap[item.code] = {
                    latestSnapshot: {
                        time,
                        latestPrice,
                        change,
                        mainFund,
                    },
                    volumeMetrics: buildVolumeComparison(day5Line),
                };
                const latestRecord = allData[today][item.code][allData[today][item.code].length - 1];
                latestRecord.volumeDiffPercent = extraSnapshotMap[item.code].volumeMetrics.volumeDiffPercent;
                latestRecord.volumeState = extraSnapshotMap[item.code].volumeMetrics.volumeState;
            } catch (error) {
                console.error(`记录 ${item.name} 数据失败:`, error.message);
            }
        }

        writeJsonFile(stock_position_fund_flow_path, allData);
        const analysisPayload = buildStockPositionAnalysis({
            stockPositions: stock_positions,
            allData,
            today,
            extraSnapshotMap,
        });
        writeStockPositionAnalysis(analysisPayload);
    };

    task();
    setInterval(task, interval);
};

// 获取某只股票当日（或指定日期）的资金净流入流出时间序列
const getStockPositionFundFlow = (code, date) => {
    const allData = readFundFlowData();
    const targetDate = date || dayjs().format('YYYYMMDD');
    const dayData = allData[targetDate] || {};
    return dayData[code] || [];
};

// extras（可选）：回测持仓镜像同步等场景需要指定买入日期/成本价/来源标记，覆盖默认「当前时刻」
//   { buyDate: 'YYYY-MM-DD', buyTime: 'HH:mm', costPrice: number, mirror: { strategy, strategyName, syncedDate, ... } }
const addStockPosition = (code, name, weight, extras = null) => {
    try {
        if (!code || !name) return { success: false, message: '股票代码和名称不能为空' };
        const stock_positions = readStockPositionsFile();
        // 同一股票最多添加 MAX_POSITIONS_PER_CODE 笔（各自独立成本线/仓位/买入时间）
        if (stock_positions.filter((item) => item.code === code).length >= MAX_POSITIONS_PER_CODE) {
            return { success: false, message: `同一股票最多添加 ${MAX_POSITIONS_PER_CODE} 笔持仓` };
        }
        const now = dayjs();
        const normalizedWeight = POSITION_WEIGHT_OPTIONS.includes(Number(weight)) ? Number(weight) : 50;
        // 记录买入日期与买入时间：卖点诊断买入当日不生效，次日起生效
        const extraFields = extras && typeof extras === 'object' ? extras : {};
        const costNum = Number(extraFields.costPrice);
        const newPosition = {
            id: `${code}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            code,
            name,
            buyDate: extraFields.buyDate || now.format('YYYY-MM-DD'),
            buyTime: extraFields.buyTime || now.format('HH:mm'),
            weight: normalizedWeight,
            ...(Number.isFinite(costNum) && costNum > 0 ? { costPrice: round(costNum, 2) } : {}),
            ...(extraFields.mirror && typeof extraFields.mirror === 'object' ? { mirror: extraFields.mirror } : {}),
        };
        stock_positions.push(newPosition);
        writeJsonFile(stock_position_path, stock_positions);
        // 回传新建的持仓记录：前端可先行插入列表，不必等待 /get_stock_position（含外部资金接口）返回
        return { success: true, position: newPosition };
    } catch (error) {
        console.error('添加持仓失败:', error);
        return { success: false, message: '添加失败' };
    }
};

const deleteStockPosition = (id) => {
    try {
        const stock_positions = readStockPositionsFile();
        const filtered = stock_positions.filter((item) => item.id !== id);
        if (filtered.length === stock_positions.length) {
            return { success: false, message: '未找到该持仓' };
        }
        writeJsonFile(stock_position_path, filtered);
        return { success: true };
    } catch (error) {
        console.error('删除持仓失败:', error);
        return { success: false, message: '删除失败' };
    }
};

// 更新某笔持仓的成本价（成本线价格），用于卖点诊断「跌破成本线」条件
const updateStockPositionCost = (id, costPrice) => {
    try {
        const stock_positions = readStockPositionsFile();
        const target = stock_positions.find((item) => item.id === id);
        if (!target) return { success: false, message: '未找到该持仓' };
        const num = Number(costPrice);
        if (!Number.isFinite(num) || num <= 0) return { success: false, message: '请输入有效的成本价' };
        target.costPrice = round(num, 2);
        writeJsonFile(stock_position_path, stock_positions);
        return { success: true };
    } catch (error) {
        console.error('更新持仓成本价失败:', error);
        return { success: false, message: '更新失败' };
    }
};

// 更新某笔持仓的买入日期与买入时间（2026-11-28 用户要求：持仓管理列表每笔可重新设置买入时间）
//   buyDate 支持 'YYYY-MM-DD' / 'YYYYMMDD'，统一存为 'YYYY-MM-DD'；buyTime 存为 'HH:mm'
//   买入时间直接影响卖点诊断：买入当日不诊断、次日起生效
const updateStockPositionBuyTime = (id, buyDate, buyTime) => {
    try {
        const stock_positions = readStockPositionsFile();
        const target = stock_positions.find((item) => item.id === id);
        if (!target) return { success: false, message: '未找到该持仓' };
        const dateStr = String(buyDate || '').trim();
        const timeStr = String(buyTime || '').trim();
        // 日期支持 'YYYY-MM-DD' / 'YYYYMMDD'，统一归一为 'YYYY-MM-DD'（非法日期如 2026-02-31 拒绝）
        const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
        const compactMatch = /^(\d{4})(\d{2})(\d{2})$/.exec(dateStr);
        const normalizedDate = isoMatch
            ? dateStr
            : (compactMatch ? `${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}` : '');
        const dateObj = normalizedDate ? dayjs(normalizedDate) : null;
        if (!dateObj || !dateObj.isValid() || dateObj.format('YYYY-MM-DD') !== normalizedDate) {
            return { success: false, message: '请选择有效的买入日期' };
        }
        const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(timeStr);
        if (!timeMatch) return { success: false, message: '买入时间格式应为 HH:mm（00:00 ~ 23:59）' };
        target.buyDate = dateObj.format('YYYY-MM-DD');
        target.buyTime = timeStr;
        writeJsonFile(stock_position_path, stock_positions);
        return { success: true, buyDate: target.buyDate, buyTime: target.buyTime };
    } catch (error) {
        console.error('更新持仓买入时间失败:', error);
        return { success: false, message: '更新失败' };
    }
};

// 更新某笔持仓的仓位（25/50/75/100 百分比）
const updateStockPositionWeight = (id, weight) => {
    try {
        const stock_positions = readStockPositionsFile();
        const target = stock_positions.find((item) => item.id === id);
        if (!target) return { success: false, message: '未找到该持仓' };
        const num = Number(weight);
        if (!POSITION_WEIGHT_OPTIONS.includes(num)) return { success: false, message: '仓位只能是 25/50/75/100' };
        target.weight = num;
        writeJsonFile(stock_position_path, stock_positions);
        return { success: true };
    } catch (error) {
        console.error('更新持仓仓位失败:', error);
        return { success: false, message: '更新失败' };
    }
};

// 更新某笔持仓的统一卖点策略（tech_attack / extreme_win_pro / extreme_win_reverse / first_board_wash / second_board_wash
//   / ice_rebound 冰点反弹，2026-11-28 / highest_3d_gain 3日涨幅最大，2026-12-16 / guerrilla 游击战，2026-12-22）；
//   传 null 或空串清除标记，清除后回退到当前全局策略模式）
//   同时同步旧的 cycle 字段，保证仍有 cycle 口径的旧逻辑/回测镜像保持一致
const updateStockPositionSellStrategy = (id, sellStrategy) => {
    try {
        const stock_positions = readStockPositionsFile();
        const target = stock_positions.find((item) => item.id === id);
        if (!target) return { success: false, message: '未找到该持仓' };
        if (sellStrategy == null || sellStrategy === '') {
            delete target.sellStrategy;
            delete target.cycle;
        } else if (!POSITION_SELL_STRATEGY_OPTIONS.includes(sellStrategy)) {
            return { success: false, message: '卖点策略只能是 tech_attack / extreme_win_pro / extreme_win_reverse / first_board_wash / second_board_wash / ice_rebound / highest_3d_gain / guerrilla' };
        } else {
            target.sellStrategy = sellStrategy;
            if (sellStrategy === 'extreme_win_reverse') {
                target.cycle = 'reverse';
            } else {
                delete target.cycle;
            }
        }
        writeJsonFile(stock_position_path, stock_positions);
        return { success: true };
    } catch (error) {
        console.error('更新持仓卖点策略失败:', error);
        return { success: false, message: '更新失败' };
    }
};

// 读取持仓显式设置的统一卖点策略；未设置返回 null（由调用方按全局策略模式回退）
const getPositionSellStrategy = (item) => {
    if (item && POSITION_SELL_STRATEGY_OPTIONS.includes(item.sellStrategy)) return item.sellStrategy;
    if (item && item.cycle === 'reverse') return 'extreme_win_reverse';
    return null;
};

const getStockPositionMainFund = async () => {
    const stock_positions = readStockPositionsFile();
    // 全部并发：持仓一般 <10 只，直接 Promise.all 一把梭，不做分批限制
    const fetched = await Promise.all(stock_positions.map(async (item) => {
        try {
            const mainFundData = getClsReqMainFundUrl(item.code);
            const res = await axios.get(mainFundData);
            const mainFundDiff = res.data?.data?.main_fund_diff;
            return { item, mainFund: round(toNumber(mainFundDiff) / 100000000) };
        } catch (error) {
            console.error(`获取 ${item.name} 主力资金失败:`, error.message);
            return { item, mainFund: null };
        }
    }));

    return fetched.map(({ item, mainFund }) => ({
        id: item.id,
        code: item.code,
        name: item.name,
        costPrice: item.costPrice != null ? round(item.costPrice, 2) : null,
        buyDate: item.buyDate || null,
        buyTime: item.buyTime || null,
        weight: item.weight != null ? item.weight : 50,
        cycle: item.cycle === 'reverse' ? 'reverse' : 'pro',
        sellStrategy: getPositionSellStrategy(item),
        mirror: item.mirror || null,
        mainFund,
    }));
};

// 获取自选股列表的主力资金净流入数据（批量并行请求，单位：亿）
const getWatchlistMainFund = async () => {
    const monitorStocks = getMonitorStocks();
    if (monitorStocks.length === 0) return [];
    const results = await batchParallel(monitorStocks, async (stock) => {
        try {
            const url = getClsReqMainFundUrl(stock.code);
            const res = await axios.get(url);
            const mainFundDiff = res.data?.data?.main_fund_diff;
            return { code: stock.code, mainFund: round(toNumber(mainFundDiff) / 100000000) };
        } catch (error) {
            return { code: stock.code, mainFund: null };
        }
    }, 10);
    return results;
};

const getStockPositions = () => {
    try {
        return readStockPositionsFile();
    } catch (error) {
        console.error('读取持仓列表失败:', error);
        return [];
    }
};

const diff2DayStockTline = async () => {
    const stock_positions = readStockPositionsFile();
    const result = [];
    for (const item of stock_positions) {
        try {
            const tlineData = getClsReqStockTlineDay5Url(item.code);
            const res = await axios.get(tlineData);
            const tline = res.data?.data?.line || [];
            const volumeMetrics = buildVolumeComparison(tline);
            result.push({
                code: item.code,
                name: item.name,
                volumeDiffPercent: volumeMetrics.volumeDiffPercent,
            });
        } catch (error) {
            console.error(`获取 ${item.name} 五日分时失败:`, error.message);
        }
    }
    return result;
};

// ---------- 持仓收益 ----------
const stock_position_returns_path = path.resolve(__dirname, '../data/stock_position_returns.json');

const getPositionReturns = () => readJsonFile(stock_position_returns_path, []);

const savePositionReturn = (date, data) => {
    const returns = getPositionReturns();
    const existing = returns.find((r) => r.date === date);
    const record = {
        date,
        operations: data.operations || [],
        totalReturn: data.totalReturn ?? null,
        principleViolated: data.principleViolated ?? false,
        score: data.score ?? null,
        review: data.review ?? '',
        createdAt: existing?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
    if (existing) {
        Object.assign(existing, record);
    } else {
        returns.push(record);
    }
    returns.sort((a, b) => b.date.localeCompare(a.date));
    writeJsonFile(stock_position_returns_path, returns);
    return { success: true };
};

const deletePositionReturn = (date) => {
    const returns = getPositionReturns();
    const filtered = returns.filter((r) => r.date !== date);
    if (filtered.length === returns.length) return { success: false, message: '未找到该日期的记录' };
    writeJsonFile(stock_position_returns_path, filtered);
    return { success: true };
};

// ---------- 流水线管理 ----------
const stock_position_pipeline_path = path.resolve(__dirname, '../data/stock_position_pipeline.json');
const stock_position_records_path = path.resolve(__dirname, '../data/stock_position_records.json');

const PIPELINE_STAGES = [
    { stage: 0, label: '未开始', percent: 0 },
    { stage: 1, label: '30%', percent: 30 },
    { stage: 2, label: '50%', percent: 50 },
    { stage: 3, label: '75%', percent: 75 },
    { stage: 4, label: '100%', percent: 100 },
];

const getStockPipelineData = () => readJsonFile(stock_position_pipeline_path, {});

const saveStockPipelineData = (data) => writeJsonFile(stock_position_pipeline_path, data);

const getStockPipeline = (code) => {
    const all = getStockPipelineData();
    return all[code] || { stage: 0, updatedAt: null };
};

const updateStockPipeline = (code, stage) => {
    const all = getStockPipelineData();
    const stockPositions = readStockPositionsFile();
    const stock = stockPositions.find((s) => s.code === code);
    if (!stock) return { success: false, message: '股票不在持仓列表中' };

    const prev = all[code] || { stage: 0 };
    if (stage < 0 || stage > 4) return { success: false, message: '无效的流水线阶段' };

    // 回退操作：允许从任意阶段回退到更低阶段（含未开始）
    const isRollback = stage < prev.stage;
    if (isRollback) {
        // 任意阶段均可回滚，无额外限制
    } else if (stage === prev.stage) {
        return { success: false, message: `流水线已处于 ${PIPELINE_STAGES[prev.stage]?.label} 阶段，无需重复设置` };
    }

    const now = new Date().toISOString();
    all[code] = { stage, updatedAt: now };
    saveStockPipelineData(all);

    if (isRollback) {
        addStockRecord({
            type: 'reduce',
            code,
            name: stock.name,
            detail: `回滚至 ${PIPELINE_STAGES[stage].label}（${PIPELINE_STAGES[stage].percent}%）`,
            pipelineStage: stage,
        });
    } else {
        addStockRecord({
            type: 'pipeline',
            code,
            name: stock.name,
            detail: `流水线推进至 ${PIPELINE_STAGES[stage].label}（${PIPELINE_STAGES[stage].percent}%）`,
            pipelineStage: stage,
        });
    }

    return { success: true, stage, updatedAt: now };
};

// ---------- 持仓管理记录 ----------
const getStockRecords = () => readJsonFile(stock_position_records_path, []);

const saveStockRecords = (data) => writeJsonFile(stock_position_records_path, data);

const addStockRecord = ({ type, code, name, detail, pipelineStage }) => {
    const records = getStockRecords();
    const now = dayjs();
    records.unshift({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        type,
        code,
        name,
        date: now.format('YYYY-MM-DD'),
        time: now.format('HH:mm:ss'),
        detail,
        pipelineStage: pipelineStage ?? null,
        createdAt: now.toISOString(),
    });
    saveStockRecords(records);
    return records;
};

// 持仓变动监听（2026-10-21 用户新增）：增加/删除持仓成功后通知外部注册的回调
//（当前唯一消费方：快进快出「资金净流入阈值动态调节」的持仓增删→后台重跑回测→重算阈值钩子，
// 见 emoQuickFundGateLive.js，回调在 index.js 启动时注册——事件化避免持仓模块反向依赖业务服务）
const positionChangeListeners = new Set();
const onPositionChange = (fn) => {
    positionChangeListeners.add(fn);
    return () => positionChangeListeners.delete(fn);
};
const notifyPositionChange = (payload) => {
    positionChangeListeners.forEach((fn) => {
        try { fn(payload); } catch (e) { console.error('持仓变动监听回调执行失败:', e.message); }
    });
};

// 重写 addStockPosition，记录买入操作
const addStockPositionWithRecord = (code, name, weight, extras = null) => {
    const result = addStockPosition(code, name, weight, extras);
    if (result.success) {
        addStockRecord({
            type: 'buy',
            code,
            name,
            detail: extras && extras.mirror
                ? `新增持仓（回测镜像同步）：${name}（${code}），成本 ${extras.costPrice != null ? Number(extras.costPrice).toFixed(2) : '-'}，买入日 ${extras.buyDate || '-'}`
                : `新增持仓：${name}（${code}）`,
            pipelineStage: 0,
        });
        // 通知持仓变动（mirrorSource 标记回测镜像同步来源，供监听方决定是否跳过重跑回测）
        notifyPositionChange({ action: 'add', code, name, mirrorSource: (extras && extras.mirror && extras.mirror.source) || null });
    }
    return result;
};

// 重写 deleteStockPosition（按持仓 id 删除单笔），记录删除操作
const deleteStockPositionWithRecord = (id) => {
    const stockPositions = readStockPositionsFile();
    const stock = stockPositions.find((s) => s.id === id);
    const result = deleteStockPosition(id);
    if (result.success && stock) {
        addStockRecord({
            type: 'delete',
            code: stock.code,
            name: stock.name,
            detail: `删除持仓：${stock.name}（${stock.code}）`,
            pipelineStage: null,
        });
        // 通知持仓变动（删除=一笔交易完结，触发快进快出资金净流入阈值重算）
        notifyPositionChange({ action: 'delete', id, code: stock.code, name: stock.name, mirrorSource: null });
        // 仅当该股票已无剩余持仓时才清理流水线数据
        const hasRemaining = readStockPositionsFile().some((s) => s.code === stock.code);
        if (!hasRemaining) {
            const pipeline = getStockPipelineData();
            if (pipeline[stock.code]) {
                delete pipeline[stock.code];
                saveStockPipelineData(pipeline);
            }
        }
    }
    return result;
};

module.exports = {
    addStockPosition: addStockPositionWithRecord,
    deleteStockPosition: deleteStockPositionWithRecord,
    onPositionChange,
    updateStockPositionCost,
    updateStockPositionWeight,
    updateStockPositionBuyTime,
    updateStockPositionSellStrategy,
    getPositionSellStrategy,
    POSITION_SELL_STRATEGY_OPTIONS,
    getStockPositionMainFund,
    getWatchlistMainFund,
    getStockPositionAnalysisData,
    getStockPositions,
    diff2DayStockTline,
    pollStockPositionFundFlow,
    getStockPositionFundFlow,
    // 持仓收益
    getPositionReturns,
    savePositionReturn,
    deletePositionReturn,
    // 流水线 & 记录
    getStockPipeline,
    updateStockPipeline,
    getStockPipelineData,
    getStockRecords,
    addStockRecord,
    PIPELINE_STAGES,
};
