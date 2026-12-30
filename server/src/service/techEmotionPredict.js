/**
 * 科技情绪指数预判模块（2026-12-26 重写）
 *
 * 数据：test_data/market_data_100d.json（过去 100 个交易日：情绪日序列 / 双创日 K / 双创 1 分钟分时）
 *
 * 指数构成（由数据反推并验证，误差 0.004）：
 *   科技情绪指数 = 基础情绪（自选科技股涨幅归一化加权）+ 0.2 × 冲高回落惩罚
 *   冲高回落惩罚 = -100·tanh(双创收盘相对日内最高涨幅的回落幅度 / 2)，只取决于双创分时形态
 *   → 盘中任一时刻惩罚项可以精确算出，是当日情绪中「已知」的部分
 *   真实盘中情绪 ≈ 7.9×双创涨幅 + 0.15×惩罚 − 3.4（近 5 日 736 个采样点，MAE 4.8）
 *
 * 逐日前向验证（严格只用预测时点之前的信息，样本 70 天）得到的精度边界：
 *   模式            情绪 MAE   周期准确率
 *   竞价 9:25       ≈20        ≈61%
 *   收盘后预测次日   ≈21        ≈55%
 *   盘中 11:30      ≈17        ≈70%
 *   盘中 13:30      ≈11        ≈85%
 *   盘中 14:00 以后 ≤9          ≈89%
 * 竞价与次日阶段共对比了 8 类模型（岭回归各种特征组合 / KNN / 分桶条件均值 / 平方项），
 * 均无法稳定优于简单模型（差异在 ±1 以内，属噪声）——原因是双创当日收盘涨幅在竞价时
 * 只有约 15% 可被解释，次日涨跌自相关 ≈ 0。因此这两个阶段的输出以「概率分布 + 情景表」
 * 为主，并明确标注可信度；不追求无法验证的点预测精度。
 *
 * 周期口径与页面左下角 FloatingTechEmotion getCycle 一致：
 *   >20 全面高潮期(B)；<-20 全面退潮期(D)；区间内回溯最近一次 >20 → 分化上涨期(C)，
 *   最近一次 <-20 → 震荡修复期(A)。
 *
 * 历史情绪周期匹配（相似情绪段，2026-12-27 加入）：
 *   把最近 4 天的情绪序列与历史上每一段同长度序列比较，取最相似的 8 段，统计它们之后一天的
 *   情绪与走势形态。前向验证（70 天）的结论：
 *     - 单独使用 MAE 21.6；与次日模型各 50% 融合 21.1（原模型 21.4）——噪声级，次日情绪主要由
 *       次日自身的消息与竞价决定，与之前几天序列的自相关接近 0；
 *     - 用于走势形态概率反而更差（top1 50% → 39%），因此不参与形态概率；
 *     - 收盘后阶段的形态 top1 稳定在约 50%（≈ 冲高回落的基础占比），调整查表权重无法改善。
 *   所以相似情绪段只做两件事：次日模型的数值融合，以及作为「历史相似情形」证据展示。
 *
 * 情绪拐点（冰点 / 高潮，2026-12-27 加入）：
 *   情绪 < -30（冰点拐点区）或 > 30（高潮拐点区）时，统计历史同类拐点日之后一天的表现：
 *     - 冰点后次日情绪 24/26 高于当日、平均反弹 +36.6（>40 冰点 19/19 高于当日），情绪水平上反弹是大概率；
 *     - 但单日走势形态仍以「冲高回落」最多（冰点后约 46%），反弹形态（高举高打+探底回升）约 22%；
 *     - 拐点状态混入形态概率的贝叶斯平滑没有改善对数损失（1.303 → 1.30+），形态概率保持原模型；
 *     - 冰点次日平均分时曲线为早盘下探、午后回升（探底回升型），因此拐点状态下「最可能走势预演」
 *       默认改用拐点条件曲线，同时保留主判形态曲线供切换。
 */

const fs = require('fs');
const path = require('path');

const CYCLE = { B: '全面高潮期', C: '分化上涨期', A: '震荡修复期', D: '全面退潮期' };
const CYCLE_HI = 20;
const CYCLE_LO = -20;
const PATTERNS = ['高举高打', '高开低走', '冲高回落', '探底回升', '开盘诱多全天回落尾盘翘尾'];
const PATTERN_W = { gap: 0.4, prevEmo: 0.4, transition: 0.2 };
const DEFAULT_DATA_PATH = path.join(__dirname, '..', '..', '..', 'test_data', 'market_data_100d.json');
// 盘中模型按时间桶分别拟合（越接近收盘精度越高）
const INTRADAY_BUCKETS = ['0935', '1000', '1030', '1100', '1130', '1330', '1400', '1430', '1455'];
// 该时间桶起使用盘中模型（之前的历史验证中竞价模型更稳）
const INTRADAY_MODEL_FROM = '1000';
const RIDGE_LAMBDA = 1.5;
const WALK_START = 20; // 前向验证起始下标（之前的数据用于训练）
const MIN_TRAIN = 15;
const PULLBACK_WEIGHT = 0.2;
// 相似情绪段：窗口天数 / 取最相似的段数 / 与次日模型融合的权重
const ANALOG_DAYS = 4;
const ANALOG_K = 8;
const ANALOG_BLEND = 0.5;
// 情绪拐点：冰点（深度压抑）/ 高潮（高位）阈值，以及返回的历史参考日数量
const TURNING_DEEP = -30;
const TURNING_HIGH = 30;
const TURNING_REF_LIMIT = 6;

// ==================== 数学工具 ====================

const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
const stdev = (arr) => {
    if (arr.length < 2) return 0;
    const m = mean(arr);
    return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1));
};
const quantile = (arr, q) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const pos = (s.length - 1) * q;
    const i = Math.floor(pos);
    return i + 1 < s.length ? s[i] + (pos - i) * (s[i + 1] - s[i]) : s[i];
};
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

const solveLinear = (A, b) => {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
        [M[c], M[p]] = [M[p], M[c]];
        if (Math.abs(M[c][c]) < 1e-10) return null;
        for (let r = 0; r < n; r++) {
            if (r === c) continue;
            const f = M[r][c] / M[c][c];
            for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
        }
    }
    return M.map((row, i) => row[n] / row[i]);
};

// 标准化岭回归（样本仅 70 个，轻微 L2 正则抑制共线性与过拟合）
const ridgeFit = (X, y, lam = RIDGE_LAMBDA) => {
    const k = X[0].length;
    const mu = Array(k).fill(0);
    X.forEach((x) => x.forEach((v, j) => { mu[j] += v / X.length; }));
    const sd = Array(k).fill(0);
    X.forEach((x) => x.forEach((v, j) => { sd[j] += ((v - mu[j]) ** 2) / X.length; }));
    for (let j = 0; j < k; j++) sd[j] = sd[j] > 1e-12 ? Math.sqrt(sd[j]) : 1;
    const A = Array.from({ length: k + 1 }, () => Array(k + 1).fill(0));
    const b = Array(k + 1).fill(0);
    X.forEach((x, i) => {
        const z = [1, ...x.map((v, j) => (v - mu[j]) / sd[j])];
        for (let a = 0; a <= k; a++) {
            b[a] += z[a] * y[i];
            for (let c = 0; c <= k; c++) A[a][c] += z[a] * z[c];
        }
    });
    for (let a = 1; a <= k; a++) A[a][a] += lam;
    const beta = solveLinear(A, b);
    if (!beta) return null;
    return (x) => {
        let v = beta[0];
        for (let j = 0; j < k; j++) v += beta[j + 1] * ((x[j] - mu[j]) / sd[j]);
        return v;
    };
};

// ==================== 数据加载 ====================

let dataCache = null;
let dataCacheKey = '';

// ==================== 新交易日增量合并 ====================
// 静态行情文件（test_data/market_data_100d.json）由脚本一次性生成，日期会滞后（2026-12-30 发现
// 预判一直「基于 20261225 行情」）。这里从线上落盘数据源增量补齐静态文件之后、已收盘的交易日：
//   情绪日序列 ← server/src/data/tech_index.json（每交易日由 updateCurrentTechIndexData 写入）
//   双创日 K + 1 分钟分时 ← 「自选股全量股票过去分时数据/{code}.json」按日落盘缓存（stock.js 同源）
//   盘中板块/情绪面板 ← data/backtest_camp_cache/{date}.json（loadPanel 按日期惰性读取，无需处理）
// 只合并「已收盘」的交易日（早于今天，或今天 15:00 之后）：当日盘中的情绪值是滚动值、分时不完整，
// 不能作为 prevEmo 参与推演；当日盘中信息走 predictToday 的 intraday/live 实时入参。

const TECH_INDEX_PATH = path.join(__dirname, '..', 'data', 'tech_index.json');
const IDX_TLINE_DIR = '/Users/xieyin/Desktop/盯盘工具/自选股全量股票过去分时数据';
const IDX_TLINE_FILES = ['sz399006', 'sh000688'];

const shanghaiDateStr = (d = new Date()) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(d).replace(/-/g, '');

// 缓存签名：任一数据源 mtime / 日期 / 5 分钟时间桶变化即重算（保证收盘边界与新交易日及时生效）
const sourceSignature = (filePath) => {
    let sig = `${shanghaiDateStr()}|${Math.floor(Date.now() / 300000)}`;
    for (const p of [filePath, TECH_INDEX_PATH, ...IDX_TLINE_FILES.map((c) => path.join(IDX_TLINE_DIR, `${c}.json`))]) {
        try { sig += `|${fs.statSync(p).mtimeMs}`; } catch (e) { sig += '|-'; }
    }
    return sig;
};

// 指数按日分时缓存 → { [dateStr]: { openPx, preclosePx, lastMinute, points: [['HHmm', px, amount, balance]] } }
// 同一日期可能有多条落盘（盘中多次写入），取点数最多的一条；只保留 09:30 之后的完整交易日分时
const readIndexTlineCache = (code) => {
    const byDate = {};
    try {
        const arr = JSON.parse(fs.readFileSync(path.join(IDX_TLINE_DIR, `${code}.json`), 'utf-8'));
        for (const day of (Array.isArray(arr) ? arr : [])) {
            const d = String((day && day.trade_date) || '');
            if (!/^\d{8}$/.test(d) || !Array.isArray(day.line) || !day.line.length) continue;
            const row = {
                openPx: typeof day.open_px === 'number' ? day.open_px : null,
                highPx: typeof day.high_px === 'number' ? day.high_px : null,
                lowPx: typeof day.low_px === 'number' ? day.low_px : null,
                closePx: typeof day.close_px === 'number' ? day.close_px : null,
                preclosePx: typeof day.preclose_px === 'number' && day.preclose_px ? day.preclose_px : null,
                lastMinute: Number(day.line[day.line.length - 1]?.minute) || 0,
                points: day.line
                    .filter((p) => p && typeof p.last_px === 'number' && Number(p.minute) >= 930)
                    .map((p) => [String(Number(p.minute)).padStart(4, '0'), p.last_px, p.business_amount || 0, p.business_balance || 0]),
            };
            if (!byDate[d] || row.points.length > byDate[d].points.length) byDate[d] = row;
        }
    } catch (e) { /* 缓存缺失/损坏时该日期无分时，只补情绪与日 K */ }
    return byDate;
};

const mergeFreshDays = (data) => {
    const today = shanghaiDateStr();
    const nowHhmm = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Shanghai', hour12: false }).slice(0, 5).replace(':', '');
    const afterClose = nowHhmm >= '1500';
    const baseLast = data.dates.length ? String(data.dates[data.dates.length - 1]) : '';
    let techIndex;
    try { techIndex = JSON.parse(fs.readFileSync(TECH_INDEX_PATH, 'utf-8')); } catch (e) { return data; }
    const emoByDate = {};
    for (const x of (Array.isArray(techIndex) ? techIndex : [])) {
        const d = String(x && x.date || '');
        if (/^\d{8}$/.test(d) && typeof x.changeSumResult === 'number' && Number.isFinite(x.changeSumResult)) emoByDate[d] = x.changeSumResult;
    }
    const fresh = Object.keys(emoByDate)
        .filter((d) => d > baseLast && (d < today || (d === today && afterClose)))
        .sort();
    if (!fresh.length) return data;
    const caches = Object.fromEntries(IDX_TLINE_FILES.map((c) => [c, readIndexTlineCache(c)]));
    for (const d of fresh) {
        for (const [code, name] of [['sz399006', 'cb'], ['sh000688', 'kc']]) {
            const day = caches[code][d];
            // 分时须覆盖到尾盘（≥1455 且 ≥200 个点）才算完整交易日；不完整只补日 K 不补分时
            const complete = day && day.preclosePx && day.points.length >= 200 && day.lastMinute >= 1455;
            if (complete) {
                data.idx[d] = data.idx[d] || {};
                data.idx[d][name] = day.points.map(([m, px]) => [m, (px / day.preclosePx - 1) * 100]);
                data.tline[d] = data.tline[d] || {};
                data.tline[d][name] = { preclose: day.preclosePx, points: day.points };
            }
            if (day && day.preclosePx && day.openPx != null) {
                data.kline[d] = data.kline[d] || {};
                data.kline[d][name] = {
                    trade_date: Number(d), preclose_px: day.preclosePx, open_px: day.openPx,
                    high_px: day.highPx, low_px: day.lowPx, close_px: day.closePx,
                    business_amount: day.points.length ? day.points[day.points.length - 1][2] : 0,
                    business_balance: day.points.length ? day.points[day.points.length - 1][3] : 0,
                };
            }
        }
        const cb = data.idx[d] && data.idx[d].cb, kc = data.idx[d] && data.idx[d].kc;
        if (cb && kc) {
            const kcMap = Object.fromEntries(kc);
            data.synth[d] = cb.map(([m, v]) => (kcMap[m] === undefined ? null : [m, (v + kcMap[m]) / 2])).filter(Boolean);
        }
        data.emo[Number(d)] = emoByDate[d];
        data.dates.push(Number(d));
    }
    data.dates.sort((a, b) => a - b);
    // 补齐新交易日的 ma5/ma10/ma20（参考日详情 K 线图的 MA 线使用；字段缺失时图表自动跳过）
    for (const d of fresh) {
        for (const name of ['cb', 'kc']) {
            const row = data.kline[d] && data.kline[d][name];
            if (!row || typeof row.close_px !== 'number') continue;
            const closes = [];
            for (const dd of data.dates) {
                const r = data.kline[String(dd)] && data.kline[String(dd)][name];
                if (r && typeof r.close_px === 'number') closes.push(r.close_px);
                if (String(dd) === d) break;
            }
            for (const n of [5, 10, 20]) {
                if (closes.length >= n) row[`ma${n}_px`] = round2(mean(closes.slice(-n)));
            }
        }
    }
    return data;
};

// idx: {date: {cb: [[minute, pct]], kc: [[minute, pct]]}}，各指数相对昨收的涨幅分时
const buildIdx = (raw) => {
    const idx = {};
    for (const [key, name] of [['sz399006', 'cb'], ['sh000688', 'kc']]) {
        for (const day of (raw.index_intraday[key].days || [])) {
            const pre = day.preclose_px || 0;
            if (!pre) continue;
            idx[day.date] = idx[day.date] || {};
            idx[day.date][name] = day.points
                .filter((p) => typeof p[1] === 'number')
                .map((p) => [String(p[0]), (p[1] / pre - 1) * 100]);
        }
    }
    return idx;
};

const loadMarketData = (dataPath) => {
    const filePath = dataPath || process.env.TECH_EMOTION_PREDICT_DATA || DEFAULT_DATA_PATH;
    const sig = sourceSignature(filePath);
    if (dataCache && dataCache.filePath === filePath && dataCacheKey === sig) return dataCache;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const dates = raw.tech_emotion_daily.map((x) => x.date).sort((a, b) => a - b);
    const emo = {};
    raw.tech_emotion_daily.forEach((x) => { emo[x.date] = x.changeSumResult; });
    const kline = {};
    for (const key of ['sz399006', 'sh000688']) {
        const name = key === 'sz399006' ? 'cb' : 'kc';
        for (const row of (raw.index_kline[key].data || [])) {
            kline[row.trade_date] = kline[row.trade_date] || {};
            kline[row.trade_date][name] = row;
        }
    }
    const idx = buildIdx(raw);
    // synth: 双创等权合成涨幅（走势形态分类用）
    const synth = {};
    for (const d of Object.keys(idx)) {
        if (!idx[d].cb || !idx[d].kc) continue;
        const kc = Object.fromEntries(idx[d].kc);
        synth[d] = idx[d].cb.map(([m, v]) => (kc[m] === undefined ? null : [m, (v + kc[m]) / 2])).filter(Boolean);
    }
    // tline: 原始分时点位（含绝对价格与成交量），供参考日详情弹窗复现当日分时
    const tline = {};
    for (const [key, name] of [['sz399006', 'cb'], ['sh000688', 'kc']]) {
        for (const day of (raw.index_intraday[key].days || [])) {
            if (!day.preclose_px || !Array.isArray(day.points)) continue;
            tline[day.date] = tline[day.date] || {};
            tline[day.date][name] = { preclose: day.preclose_px, points: day.points };
        }
    }
    dataCache = { filePath, dates, emo, kline, synth, idx, tline };
    mergeFreshDays(dataCache);
    dataCacheKey = sig;
    return dataCache;
};

// ==================== 特征 ====================

const gapSynthOf = (klineDay) => {
    if (!klineDay || !klineDay.cb || !klineDay.kc) return null;
    return ((klineDay.cb.open_px / klineDay.cb.preclose_px - 1) + (klineDay.kc.open_px / klineDay.kc.preclose_px - 1)) * 50;
};

const emoMa = (data, i, n) => {
    const vals = [];
    for (let j = Math.max(0, i - n); j < i; j++) vals.push(data.emo[data.dates[j]]);
    return vals.length ? mean(vals) : null;
};

// 指数分时在 minute 时点的涨幅与到该时点为止的最高涨幅
const levelAt = (pts, minute) => {
    if (!pts || !pts.length) return null;
    let cur = null, hi = -Infinity;
    for (const [m, v] of pts) {
        if (m > minute) break;
        cur = v;
        if (v > hi) hi = v;
    }
    return cur === null ? null : { cur, hi };
};

// 冲高回落惩罚（与 emotion.js computePullbackPenaltyFromPullback 同公式），双创均值
const penaltyOf = (list) => {
    const ps = list.filter((x) => x && typeof x.cur === 'number' && typeof x.hi === 'number')
        .map(({ cur, hi }) => -100 * Math.tanh(Math.max(0, hi - cur) / 2));
    return ps.length ? mean(ps) : null;
};

// ==================== 重点板块因子 ====================
// 数据来自训练营回放缓存（data/backtest_camp_cache/{date}.json）：每个交易日按 5 分钟桶记录
// 65 个重点板块的平均涨幅，以及该时点真实的科技情绪值

const CAMP_DIR = path.join(__dirname, '..', 'data', 'backtest_camp_cache');
const BLOCK_GROUPS = {
    semi: ['半导体', '半导体材料', '光刻机', '光刻胶', '先进封装', '功率半导体', '端侧SOC', '磷化铟', 'AI-EDA', '存储'],
    opt: ['光通信', '光纤', 'MPO'],
    comp: ['AIDC', '国产超节点', '液冷', 'AI电源', '太空算力', '北美缺电', 'cpu'],
    pcb: ['pcb', 'CCL', '电子布', '铜箔', 'MFC', 'MLCC'],
    nontech: ['银行', '证券', '互联网金融', '房地产', '消费', '医药', '光伏', '锂电', '固态电池', '电力', '煤炭', '军工', '粮食', '贵金属'],
};
const TECH_BLOCKS = ['semi', 'opt', 'comp', 'pcb'].reduce((a, k) => a.concat(BLOCK_GROUPS[k]), []);

const groupMean = (blocks, names) => {
    const v = names.filter((n) => typeof blocks[n] === 'number').map((n) => blocks[n]);
    return v.length ? mean(v) : 0;
};

// 板块截面特征：科技板块均值、各科技分组、非科技对照、全板块均值/头部/尾部/上涨占比
const blockFeats = (blocks) => {
    const vals = Object.values(blocks).filter((v) => typeof v === 'number');
    if (!vals.length) return null;
    const s = [...vals].sort((a, b) => a - b);
    const breadth = vals.filter((v) => v > 0).length / vals.length;
    const g = {};
    for (const k of Object.keys(BLOCK_GROUPS)) g[k] = groupMean(blocks, BLOCK_GROUPS[k]);
    return {
        tech: groupMean(blocks, TECH_BLOCKS), ...g,
        all: mean(vals), top5: mean(s.slice(-5)), bottom5: mean(s.slice(0, 5)), breadth,
    };
};

// 读取训练营缓存 → panel[date][HHMM] = { emo, blocks:{name: avgChange} }（仅保留需要的字段，首次调用后缓存）
const panelDayCache = new Map();
const loadPanel = (dates) => {
    const panel = {};
    for (const d of dates) {
        if (panelDayCache.has(d)) { if (panelDayCache.get(d)) panel[d] = panelDayCache.get(d); continue; }
        const file = path.join(CAMP_DIR, `${d}.json`);
        let day = null;
        if (fs.existsSync(file)) {
            try {
                const buckets = JSON.parse(fs.readFileSync(file, 'utf-8')).data?.timeBuckets;
                if (Array.isArray(buckets)) {
                    day = {};
                    for (const b of buckets) {
                        const blocks = {};
                        for (const x of (b?.blockRanking?.all || [])) if (typeof x.avgChange === 'number') blocks[x.blockName] = x.avgChange;
                        if (!Object.keys(blocks).length) continue;
                        day[String(b.timeKey).slice(0, 4)] = { emo: typeof b.techEmotion === 'number' ? b.techEmotion : null, blocks };
                    }
                    if (!Object.keys(day).length) day = null;
                }
            } catch (e) { /* 单个缓存文件损坏不影响整体 */ }
        }
        panelDayCache.set(d, day);
        if (day) panel[d] = day;
    }
    return panel;
};

const panelCache = new WeakMap();
const getPanel = (data) => {
    if (!data.panel) {
        if (!panelCache.has(data)) panelCache.set(data, loadPanel(data.dates));
        data.panel = panelCache.get(data);
    }
    return data.panel;
};

// 桶 t 的完整盘中状态（指数部分 + 真实情绪 + 板块），任一关键数据缺失返回 null
const liveState = (data, i, t) => {
    const d = data.dates[i];
    const day = data.idx[d];
    const bucket = data.panel && data.panel[d] && data.panel[d][t];
    if (!day || !day.cb || !day.kc || !data.kline[d] || !bucket || bucket.emo === null) return null;
    const cb = levelAt(day.cb, t), kc = levelAt(day.kc, t);
    const pen = penaltyOf([cb, kc]);
    const b = blockFeats(bucket.blocks);
    if (pen === null || !b) return null;
    const open = data.panel[d]['0930'];
    const bo = open ? blockFeats(open.blocks) : null;
    const prevKey = INTRADAY_BUCKETS[INTRADAY_BUCKETS.indexOf(t) - 1];
    const emoPrev10 = prevKey && data.panel[d][prevKey] && data.panel[d][prevKey].emo !== null ? data.panel[d][prevKey].emo : null;
    const pct = (cb.cur + kc.cur) / 2;
    return {
        pct, pen, fromOpen: pct - gapSynthOf(data.kline[d]),
        emoT: bucket.emo, emoOpen: open && open.emo !== null ? open.emo : null, emoPrev10,
        b, bo,
    };
};

// 盘中状态 → 板块与情绪特征（与指数特征拼接为完整盘中特征向量）
// 顺序固定：[昨日情绪, 近5日均值, 当前涨幅, 实时惩罚, 相对开盘, 实时情绪, 科技板块均值, 半导体, 光通信, 算力, PCB, 非科技,
//            全板块均值, 头部5, 尾部5, 上涨占比, 科技板块相对开盘, 全板块相对开盘, 情绪相对开盘, 上涨占比相对开盘, 情绪10分钟动量]
const LIVE_FEATURES = (s) => {
    const d = (x, y) => (x === null || x === undefined || y === null || y === undefined ? 0 : x - y);
    const b = s.b, bo = s.bo;
    return [s.pct, s.pen, s.fromOpen, s.emoT, b.tech, b.semi, b.opt, b.comp, b.pcb, b.nontech, b.all, b.top5, b.bottom5, b.breadth,
        d(b.tech, bo && bo.tech), d(b.all, bo && bo.all), d(s.emoT, s.emoOpen), d(b.breadth, bo && bo.breadth), d(s.emoT, s.emoPrev10)];
};

// 特征向量：next / auction 仅用历史与竞价；intraday 为历史 + 上述盘中特征
const buildFeature = (data, i, kind, minute) => {
    if (i < 1) return null;
    const prev = data.emo[data.dates[i - 1]];
    if (prev === undefined || prev === null) return null;
    const ma5 = emoMa(data, i, 5);
    if (kind === 'next') return [prev, ma5];
    if (kind === 'auction') {
        const g = gapSynthOf(data.kline[data.dates[i]]);
        return g === null ? null : [prev, ma5, g];
    }
    getPanel(data);
    const s = liveState(data, i, minute);
    if (!s) return null;
    return [prev, ma5, ...LIVE_FEATURES(s)];
};

// 开盘时科技板块强弱三档：低开(<-0.5%) / 平开 / 高开(>0.5%)
const openBucketOf = (techOpen) => (techOpen < -0.5 ? 0 : techOpen < 0.5 ? 1 : 2);
const OPEN_BUCKET_NAMES = ['科技板块低开(>-0.5%以下)', '科技板块平开', '科技板块高开(>0.5%)'];
const prevBucketName = (e) => (e < -20 ? '昨日退潮区(<-20)' : e > 20 ? '昨日高潮区(>20)' : '昨日区间内');

/**
 * 条件对照：给定「昨日情绪状态 × 开盘时科技板块强弱」，统计历史上同类情形的当日收盘情绪
 * 只用第 i 天之前的历史（含面板数据），避免未来信息
 */
const conditionalStats = (data, iEnd, prevEmo, techOpen) => {
    getPanel(data);
    const ob = openBucketOf(techOpen);
    const pb = prevEmo < -20 ? 0 : prevEmo > 20 ? 2 : 1;
    const vals = [];
    const seriesAll = data.dates.map((d) => ({ value: data.emo[d] }));
    for (let j = 1; j < iEnd; j++) {
        const d = data.dates[j];
        const open = data.panel[d] && data.panel[d]['0930'];
        if (!open) continue;
        const pe = data.emo[data.dates[j - 1]];
        if ((pe < -20 ? 0 : pe > 20 ? 2 : 1) !== pb) continue;
        if (openBucketOf(blockFeats(open.blocks).tech) !== ob) continue;
        const s = getCycleFromSeries(seriesAll.slice(0, j), data.emo[d]);
        vals.push({ y: data.emo[d], code: s ? s.code : null });
    }
    const n = vals.length;
    if (!n) return null;
    const ys = vals.map((v) => v.y);
    const probs = { B: 0, C: 0, A: 0, D: 0 };
    let m = 0;
    for (const v of vals) if (v.code) { probs[v.code]++; m++; }
    if (m) for (const k of Object.keys(probs)) probs[k] /= m;
    const sorted = Object.entries(probs).sort((a, b) => b[1] - a[1]);
    return {
        condition: `${prevBucketName(prevEmo)} + ${OPEN_BUCKET_NAMES[ob]}`,
        n, mean: round1(mean(ys)), median: round1(quantile(ys, 0.5)),
        belowMinus20: round1(ys.filter((y) => y < -20).length / n),
        above20: round1(ys.filter((y) => y > 20).length / n),
        cycle: { primary: { code: sorted[0][0], name: CYCLE[sorted[0][0]], probability: sorted[0][1] }, probabilities: probs },
    };
};

// ==================== 周期判定（与 FloatingTechEmotion getCycle 一致） ====================

const getCycleFromSeries = (series, todayValue) => {
    if (!(todayValue > CYCLE_HI) && !(todayValue < CYCLE_LO)) {
        for (let i = series.length - 1; i >= 0; i--) {
            if (series[i].value > CYCLE_HI) return { code: 'C', name: CYCLE.C };
            if (series[i].value < CYCLE_LO) return { code: 'A', name: CYCLE.A };
        }
        return null;
    }
    if (todayValue > CYCLE_HI) return { code: 'B', name: CYCLE.B };
    return { code: 'D', name: CYCLE.D };
};

// ==================== 模型拟合与经验校准 ====================

// 拟合一个模型，并用逐日前向验证得到：残差分布（区间 / 周期概率 / 方向概率）、MAE、周期准确率
const fitModel = (data, kind, minute) => {
    const rows = [];
    for (let i = 1; i < data.dates.length; i++) {
        const f = buildFeature(data, i, kind, minute);
        if (f) rows.push({ i, f, y: data.emo[data.dates[i]] });
    }
    if (rows.length < 25) return null;
    const LAMBDA = kind === 'intraday' ? 8 : RIDGE_LAMBDA; // 盘中模型特征多（22 维），加强正则
    const predict = ridgeFit(rows.map((r) => r.f), rows.map((r) => r.y), LAMBDA);
    if (!predict) return null;

    const residuals = [];
    let cycN = 0, cycHit = 0, dirN = 0, dirHit = 0;
    for (let i = WALK_START; i < data.dates.length; i++) {
        const f = buildFeature(data, i, kind, minute);
        if (!f) continue;
        const tr = rows.filter((r) => r.i < i);
        if (tr.length < MIN_TRAIN) continue;
        const p = ridgeFit(tr.map((r) => r.f), tr.map((r) => r.y), LAMBDA);
        if (!p) continue;
        const pred = p(f), actual = data.emo[data.dates[i]];
        residuals.push(actual - pred);
        const series = data.dates.slice(0, i).map((d) => ({ value: data.emo[d] }));
        const pc = getCycleFromSeries(series, pred), ac = getCycleFromSeries(series, actual);
        if (ac) { cycN++; if (pc && pc.code === ac.code) cycHit++; }
        dirN++; if ((pred > 0) === (actual > 0)) dirHit++;
    }
    if (residuals.length < 8) return null;
    return {
        kind, minute, predict, residuals,
        mae: mean(residuals.map(Math.abs)),
        sigma: stdev(residuals),
        q10: quantile(residuals, 0.10), q50: quantile(residuals, 0.50), q90: quantile(residuals, 0.90),
        cycleAcc: cycN ? cycHit / cycN : null,
        dirAcc: dirN ? dirHit / dirN : null,
        n: residuals.length,
    };
};

const modelCache = new WeakMap();
const fitAll = (data) => {
    if (modelCache.has(data)) return modelCache.get(data);
    const models = {
        next: fitModel(data, 'next'),
        auction: fitModel(data, 'auction'),
    };
    for (const b of INTRADAY_BUCKETS) models[`intraday_${b}`] = fitModel(data, 'intraday', b);
    modelCache.set(data, models);
    return models;
};

// 用一个模型的历史残差做经验分布：区间 + 周期概率 + 方向概率（替代正态假设）
const calibrate = (model, point, series) => {
    const dist = { B: 0, C: 0, A: 0, D: 0 };
    let valid = 0, pos = 0;
    for (const r of model.residuals) {
        const v = point + r;
        if (v > 0) pos++;
        const c = getCycleFromSeries(series, v);
        if (c) { dist[c.code]++; valid++; }
    }
    const probs = valid ? { B: dist.B / valid, C: dist.C / valid, A: dist.A / valid, D: dist.D / valid } : { B: 0, C: 0, A: 0, D: 0 };
    const sorted = Object.entries(probs).sort((a, b) => b[1] - a[1]);
    return {
        primary: { code: sorted[0][0], name: CYCLE[sorted[0][0]], probability: sorted[0][1] },
        alternative: { code: sorted[1][0], name: CYCLE[sorted[1][0]], probability: sorted[1][1] },
        probabilities: probs,
        upProbability: pos / model.residuals.length,
    };
};

// 可信度分级：按该模型前向验证的 MAE；kind 用于选择对应的说明
const confidenceOf = (model, kind = 'intraday') => {
    if (!model) return { level: 'none', label: '无历史校准', advice: '历史样本不足，预判仅供参考' };
    const adviceOf = {
        next: {
            high: '', medium: '',
            'low-medium': '次日走势取决于尚未发生的消息与竞价，数值仅是中枢，请以周期概率和竞价情景表为准',
            low: '次日走势取决于尚未发生的消息与竞价，数值仅是中枢，请以周期概率和竞价情景表为准',
        },
        auction: {
            high: '', medium: '',
            'low-medium': '竞价只能解释当日走势的一小部分，数值仅作方向参考',
            low: '竞价只能解释当日走势的一小部分（历史验证误差约 20），请以周期概率为主，开盘 30 分钟后重新预判会明显变准',
        },
        intraday: {
            high: '已进入尾盘，当日情绪基本定型，可按预判值使用',
            medium: '午间到午后阶段，方向与周期判断参考价值较高，具体数值仍有偏差',
            'low-medium': '早盘阶段，仅作方向参考，数值偏差较大',
            low: '盘中信息仍然有限，请以周期概率为主',
        },
    };
    if (model.mae < 12) return { level: 'high', label: '高', advice: adviceOf[kind].high };
    if (model.mae < 17) return { level: 'medium', label: '中', advice: adviceOf[kind].medium };
    if (model.mae < 19) return { level: 'low-medium', label: '中低', advice: adviceOf[kind]['low-medium'] };
    return { level: 'low', label: '低', advice: adviceOf[kind].low };
};

// ==================== 走势形态 ====================

const classifyPattern = (synthPts) => {
    if (!synthPts || synthPts.length < 200) return null;
    const mins = synthPts.map((p) => p[0]);
    const vals = synthPts.map((p) => p[1]);
    const openGap = vals[0];
    const close = vals[vals.length - 1];
    let hiIdx = 0, loIdx = 0;
    vals.forEach((v, i) => {
        if (v > vals[hiIdx]) hiIdx = i;
        if (v < vals[loIdx]) loIdx = i;
    });
    const tHigh = mins[hiIdx], high = vals[hiIdx];
    const tLow = mins[loIdx], low = vals[loIdx];
    const closePos = high > low ? (close - low) / (high - low) : 0.5;
    let earlyPeakT = null, earlyPeak = -Infinity;
    for (let i = 0; i < mins.length; i++) {
        if (mins[i] >= '0930' && mins[i] <= '0950' && vals[i] > earlyPeak) { earlyPeak = vals[i]; earlyPeakT = mins[i]; }
    }
    let afterMin = null;
    for (let i = 0; i < mins.length; i++) {
        if (earlyPeakT && mins[i] > earlyPeakT && mins[i] <= '1130') afterMin = afterMin === null ? vals[i] : Math.min(afterMin, vals[i]);
    }
    const dropFromEarly = afterMin === null ? 0 : earlyPeak - afterMin;
    let tailBase = null;
    for (let i = 0; i < mins.length; i++) if (mins[i] >= '1435') { tailBase = vals[i]; break; }
    const tailLift = tailBase === null ? 0 : close - tailBase;

    if (openGap >= 0.3 && closePos >= 0.90 && close >= openGap - 0.2 && tLow <= '1000') return '高举高打';
    if (tLow <= '1000' && low <= openGap - 0.1 && closePos >= 0.85 && (close - low) >= 1.0 && tHigh > tLow) return '探底回升';
    if (openGap >= 0 && tHigh <= '0936' && closePos <= 0.35 && close < openGap) return '高开低走';
    if (earlyPeakT && earlyPeakT <= '0950' && dropFromEarly >= 1.2 && tailLift >= 0.5 && close < earlyPeak) return '开盘诱多全天回落尾盘翘尾';
    if (tHigh >= '1000' && (high - close) >= 0.8 && closePos <= 0.75) return '冲高回落';
    if (closePos >= 0.8) return tLow <= '1100' ? '探底回升' : '高举高打';
    if (closePos <= 0.3) return tHigh <= '1100' ? '高开低走' : '冲高回落';
    if (tHigh <= '0950') return tailLift >= 0.5 ? '开盘诱多全天回落尾盘翘尾' : '高开低走';
    return '冲高回落';
};

const gapBucketOf = (g) => (g < -1 ? 0 : g < -0.3 ? 1 : g < 0.3 ? 2 : g < 1 ? 3 : 4);
const prevBucketOf = (e) => (e < -30 ? 0 : e < -10 ? 1 : e < 10 ? 2 : 3);
const distOf = (counts) => {
    const out = {};
    for (const n of PATTERNS) out[n] = (counts[n] || 0) + 0.5;
    return out;
};

const fitPatternTables = (data) => {
    const labels = {};
    for (const d of data.dates) {
        const r = classifyPattern(data.synth[d]);
        if (r) labels[d] = r;
    }
    const byGap = {}, byPrev = {}, trans = {}, marginal = {};
    for (let i = 0; i < data.dates.length; i++) {
        const d = data.dates[i], l = labels[d];
        if (!l) continue;
        marginal[l] = (marginal[l] || 0) + 1;
        const g = gapSynthOf(data.kline[d]);
        if (g !== null) { const b = gapBucketOf(g); byGap[b] = byGap[b] || {}; byGap[b][l] = (byGap[b][l] || 0) + 1; }
        if (i >= 1) {
            const b = prevBucketOf(data.emo[data.dates[i - 1]]);
            byPrev[b] = byPrev[b] || {}; byPrev[b][l] = (byPrev[b][l] || 0) + 1;
            const yl = labels[data.dates[i - 1]];
            if (yl) { trans[yl] = trans[yl] || {}; trans[yl][l] = (trans[yl][l] || 0) + 1; }
        }
    }
    const map = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, distOf(v)]));
    return {
        labels,
        gapTable: map(byGap), prevTable: map(byPrev), transTable: map(trans),
        marginal: distOf(marginal), gapBucketOf, prevBucketOf,
    };
};

// 走势形态概率：竞价档 0.4 + 昨日情绪档 0.4 + 昨日形态转移 0.2（前向验证 top1 53% / top2 79%，基准 50%）
const predictPatternDist = (tables, { gap, prevEmo, prevPattern }) => {
    const g = (gap !== null && gap !== undefined && tables.gapTable[gapBucketOf(gap)]) || tables.marginal;
    const p = (prevEmo !== null && prevEmo !== undefined && tables.prevTable[prevBucketOf(prevEmo)]) || tables.marginal;
    const t = (prevPattern && tables.transTable[prevPattern]) || tables.marginal;
    const out = {};
    for (const n of PATTERNS) out[n] = g[n] * PATTERN_W.gap + p[n] * PATTERN_W.prevEmo + t[n] * PATTERN_W.transition;
    const total = Object.values(out).reduce((a, b) => a + b, 0);
    for (const n of PATTERNS) out[n] /= total;
    return out;
};

const topPattern = (dist) => {
    const s = Object.entries(dist).sort((a, b) => b[1] - a[1]);
    return { primary: { name: s[0][0], probability: s[0][1] }, second: { name: s[1][0], probability: s[1][1] }, probabilities: dist };
};

// ==================== 最可能走势（形态参考日） ====================

/**
 * 从历史里挑出与主判形态相同的交易日作为参考日，并把这些参考日的双创合成涨幅
 * 逐分钟平均成一条「最可能走势」曲线（形态分类本身就是按这条合成曲线定义的）。
 * 排序：竞价档接近（已知时）> 前一日情绪档接近 > 越近越优先。
 */
const buildPatternTrend = (data, tables, { patternName, gap = null, prevEmo = null, limit = 5 } = {}) => {
    if (!patternName) return null;
    const last = data.dates.length - 1;
    const rows = [];
    data.dates.forEach((d, i) => {
        if (tables.labels[d] !== patternName) return;
        const pts = data.synth[d];
        if (!pts || pts.length < 200) return;
        const rowGap = gapSynthOf(data.kline[d]);
        const rowPrev = i > 0 ? data.emo[data.dates[i - 1]] : null;
        const gapMatch = gap === null || rowGap === null ? null : gapBucketOf(rowGap) === gapBucketOf(gap);
        const prevMatch = prevEmo === null || rowPrev === null ? null : prevBucketOf(rowPrev) === prevBucketOf(prevEmo);
        rows.push({
            date: d, idx: i, gap: rowGap, prevEmo: rowPrev,
            emotion: data.emo[d], closePct: pts[pts.length - 1][1],
            score: (gapMatch === null ? 0.5 : gapMatch ? 1 : 0) * 0.4
                + (prevMatch === null ? 0.5 : prevMatch ? 1 : 0) * 0.3
                + (1 - (last - i) / Math.max(1, last)) * 0.3,
        });
    });
    if (!rows.length) return null;

    const picked = [...rows].sort((a, b) => b.score - a.score).slice(0, limit);
    // 逐分钟平均（缺失点位跳过，不影响其它参考日）
    const sums = new Map();
    for (const r of picked) {
        for (const [m, v] of data.synth[r.date]) {
            if (typeof v !== 'number' || Number.isNaN(v)) continue;
            const cur = sums.get(m) || { sum: 0, n: 0 };
            cur.sum += v;
            cur.n += 1;
            sums.set(m, cur);
        }
    }
    const curve = [...sums.entries()]
        .map(([m, { sum, n }]) => [Number(m), round2(sum / n)])
        .sort((a, b) => a[0] - b[0]);
    return {
        source: 'pattern',
        pattern: patternName,
        sampleSize: rows.length,
        curve,
        refs: picked.map((r) => ({
            date: Number(r.date),
            emotion: round1(r.emotion),
            gap: r.gap === null ? null : round2(r.gap),
            closePct: round2(r.closePct),
        })),
    };
};

// ==================== 参考日详情（分时 + K 线） ====================

const DAY_INDICES = {
    cb: { code: 'sz399006', name: '创业板指' },
    kc: { code: 'sh000688', name: '科创50' },
};
const DAY_KLINE_WINDOW = 60;

/**
 * 单个历史交易日的双创分时 + 日 K（供「参考日」弹窗：分时图与标注该日的 K 线图）
 */
const getDayDetail = (dateInput, options = {}) => {
    const data = options.data || loadMarketData(options.dataPath);
    const date = String(dateInput || '').replace(/[^0-9]/g, '');
    const idx = data.dates.findIndex((d) => String(d) === date);
    if (idx < 0 || data.emo[date] === undefined) throw new Error(`无 ${date || '该'} 交易日的行情数据`);

    const indices = {};
    for (const key of Object.keys(DAY_INDICES)) {
        const meta = DAY_INDICES[key];
        const raw = data.tline[date] && data.tline[date][key];
        const preclose = raw ? raw.preclose : 0;
        const intraday = raw
            ? raw.points
                .filter((p) => typeof p[1] === 'number')
                .map((p) => ({
                    date: Number(date),
                    minute: Number(p[0]),
                    last_px: p[1],
                    change: round2((p[1] / preclose - 1) * 100),
                    business_amount: p[2] || 0,
                }))
            : [];
        // K 线展示到最新交易日（参考日仍保留在窗口内并以标记标注；参考日过旧时窗口起点回扩）
        const rows = data.dates
            .map((d) => ({ d, row: data.kline[d] && data.kline[d][key] }))
            .filter((x) => x.row);
        let start = Math.max(0, rows.length - DAY_KLINE_WINDOW);
        const refPos = rows.findIndex((x) => String(x.d) === String(date));
        if (refPos >= 0 && refPos < start) start = refPos;
        const kline = rows.slice(start).map((x) => x.row);
        indices[key] = { ...meta, preclose, intraday, kline };
    }

    return {
        date: Number(date),
        emotion: round1(data.emo[date]),
        pattern: classifyPattern(data.synth[date]),
        indices,
    };
};


// ==================== 输入解析 ====================

const parseNow = (now) => {
    const d = now ? new Date(now) : new Date();
    if (isNaN(d.getTime())) throw new Error(`无效时间: ${now}`);
    const pad = (v) => String(v).padStart(2, '0');
    return { timeStr: `${pad(d.getHours())}${pad(d.getMinutes())}`, date: d };
};

/**
 * 盘中输入 → { pct, pen, drawdown }
 *   { chuangye: {preclosePx, openPx, currentPx, highPx}, kechuang: {...} }
 *   或 { pctSynth, gapSynth?, pen? }
 */
const extractIntraday = (intraday) => {
    if (!intraday) return null;
    if (intraday.pctSynth !== undefined) {
        return { pct: intraday.pctSynth, pen: intraday.pen, drawdown: intraday.gapSynth !== undefined ? intraday.pctSynth - intraday.gapSynth : null };
    }
    const cur = [], gaps = [], lv = [];
    for (const key of ['chuangye', 'kechuang']) {
        const q = intraday[key];
        if (!q || typeof q.preclosePx !== 'number' || !q.preclosePx || typeof q.currentPx !== 'number') return null;
        const c = (q.currentPx / q.preclosePx - 1) * 100;
        cur.push(c);
        lv.push({ cur: c, hi: typeof q.highPx === 'number' ? Math.max((q.highPx / q.preclosePx - 1) * 100, c) : c });
        if (typeof q.openPx === 'number' && q.openPx) gaps.push((q.openPx / q.preclosePx - 1) * 100);
    }
    const pct = mean(cur);
    return { pct, pen: penaltyOf(lv), drawdown: gaps.length === 2 ? pct - mean(gaps) : null };
};

/**
 * 实时板块 / 实时情绪输入 → 板块特征
 *   options.live: { emoT, blocks:{板块名: 平均涨幅}, openBlocks?, emoOpen?, emoPrev10? }
 *   （blocks 为当前时点各重点板块平均涨幅，openBlocks 为 9:30 开盘时点的同一组数据）
 */
const extractLive = (live, base) => {
    if (!live || !live.blocks) return null;
    const b = blockFeats(live.blocks);
    if (!b) return null;
    return {
        ...(base || {}),
        b,
        bo: live.openBlocks ? blockFeats(live.openBlocks) : null,
        emoT: typeof live.emoT === 'number' ? live.emoT : null,
        emoOpen: typeof live.emoOpen === 'number' ? live.emoOpen : null,
        emoPrev10: typeof live.emoPrev10 === 'number' ? live.emoPrev10 : null,
    };
};

// ==================== 核心：用指定模型生成完整预判 ====================

// point：可选的融合中枢（不传则直接用模型输出）；区间与周期概率都基于该中枢叠加历史残差
const predictWithModel = ({ data, tables, model, features, gap, prevEmo, prevPattern, point: blendedPoint }) => {
    const point = typeof blendedPoint === 'number' ? blendedPoint : model.predict(features);
    const series = data.dates.map((d) => ({ value: data.emo[d] }));
    const cal = calibrate(model, point, series);
    const patternDist = predictPatternDist(tables, { gap: gap === undefined ? null : gap, prevEmo, prevPattern });
    const det = getCycleFromSeries(series, point);
    return {
        point: round1(point),
        interval: { p10: round1(point + model.q10), p50: round1(point + model.q50), p90: round1(point + model.q90) },
        modelMae: round1(model.mae),
        cycle: { ...cal, deterministic: det || null },
        pattern: topPattern(patternDist),
    };
};

// ==================== 相似情绪段（历史情绪周期匹配） ====================

// 距离 = 水平差（原值 / 50）与形状差（z 标准化后的曲线）各占一半：既要跌得一样深，也要走势形状一样
const analogDist = (a, b) => {
    const euc = (x, y) => Math.sqrt(mean(x.map((v, i) => (v - y[i]) ** 2)));
    const mu = mean(a), s = stdev(a);
    const muB = mean(b), sB = stdev(b);
    const za = s < 1e-6 ? a.map(() => 0) : a.map((v) => (v - mu) / s);
    const zb = sB < 1e-6 ? b.map(() => 0) : b.map((v) => (v - muB) / sB);
    return 0.5 * euc(a.map((v) => v / 50), b.map((v) => v / 50)) + 0.5 * euc(za, zb);
};

/**
 * 最近 N 天情绪序列 vs 历史每一段同长度序列，取最相似的 K 段，统计它们之后一个交易日的情绪与形态
 * 历史段 [end-N, end) 之后的一天是 dates[end]，只用已收盘的数据，不含未来信息
 */
const buildEmotionAnalog = (data, tables, { days = ANALOG_DAYS, k = ANALOG_K } = {}) => {
    const n = data.dates.length;
    if (n < days + 3) return null;
    const seqOf = (end) => data.dates.slice(end - days, end).map((d) => data.emo[d]);
    const target = seqOf(n);
    if (target.some((v) => typeof v !== 'number')) return null;

    const cands = [];
    for (let end = days; end < n; end++) {
        const seq = seqOf(end);
        if (seq.some((v) => typeof v !== 'number')) continue;
        cands.push({ end, dist: analogDist(target, seq) });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => a.dist - b.dist);

    const refs = cands.slice(0, k).map(({ end, dist }) => ({
        fromDate: Number(data.dates[end - days]),
        toDate: Number(data.dates[end - 1]),
        sequence: seqOf(end).map(round1),
        nextDate: Number(data.dates[end]),
        nextEmotion: round1(data.emo[data.dates[end]]),
        nextPattern: tables.labels[data.dates[end]] || null,
        distance: round2(dist),
    }));
    const ys = refs.map((r) => r.nextEmotion);
    const patternDist = Object.fromEntries(PATTERNS.map((p) => [p, 0]));
    refs.forEach((r) => { if (r.nextPattern) patternDist[r.nextPattern] += 1 / refs.length; });
    return {
        days,
        targetSequence: target.map(round1),
        mean: round1(mean(ys)),
        median: round1(quantile(ys, 0.5)),
        min: round1(Math.min(...ys)),
        max: round1(Math.max(...ys)),
        upCount: ys.filter((v) => v > 0).length,
        burstCount: ys.filter((v) => v > CYCLE_HI).length,
        ebbCount: ys.filter((v) => v < CYCLE_LO).length,
        patternDist,
        refs,
    };
};

// ==================== 情绪拐点（冰点 / 高潮） ====================

/**
 * 情绪拐点：情绪压抑到极致（冰点 < -30）或高涨到极致（高潮 > 30）时，统计历史上同类拐点日
 * 之后一个交易日的情绪反弹概率与幅度、走势形态，以及逐分钟平均分时曲线。
 *
 * 逐日前向验证（70 天）的结论：
 *   - 冰点之后次日情绪 24/26 高于当日，平均反弹 +36.6——情绪水平上的反弹是大概率；
 *   - 但单日走势形态仍以「冲高回落」最多（冰点后约 46%），反弹形态（高举高打+探底回升）约 22%；
 *   - 把拐点状态混入形态概率（贝叶斯平滑）没有改善对数损失（1.303 → 1.30+），因此形态概率
 *     仍用原模型；拐点只用于次日情绪中枢的参考、走势预演曲线与界面展示；
 *   - 冰点次日平均分时曲线是早盘下探、午后回升（探底回升型），与「冲高回落」主判形态的
 *     参考日曲线形状不同，因此拐点状态下的走势预演优先使用拐点条件曲线。
 * 全部只用当前及之前的数据，不含未来信息。
 */
const buildTurningPoint = (data, tables) => {
    const n = data.dates.length;
    if (n < 6) return null;
    const last = n - 1;
    const todayEmo = data.emo[data.dates[last]];
    if (typeof todayEmo !== 'number') return null;

    const state = todayEmo < TURNING_DEEP ? 'trough' : todayEmo > TURNING_HIGH ? 'peak' : null;
    const ma5 = emoMa(data, last + 1, 5);
    const prevEmo = last >= 1 ? data.emo[data.dates[last - 1]] : null;
    const prev2Emo = last >= 2 ? data.emo[data.dates[last - 2]] : null;
    const flags = {
        deep: todayEmo < -40,
        extreme: todayEmo < -50,
        secondDip: state === 'trough' && prevEmo !== null && prevEmo > -20 && prev2Emo !== null && prev2Emo < TURNING_DEEP,
        sustained: state === 'trough' && ma5 !== null && ma5 < TURNING_DEEP,
        highPeak: state === 'peak' && prevEmo !== null && prevEmo > TURNING_HIGH,
    };
    if (!state) return { state: null, label: null, todayEmotion: round1(todayEmo), flags };

    const isState = (v) => (state === 'trough' ? v < TURNING_DEEP : v > TURNING_HIGH);
    const rows = [];
    for (let t = 0; t < last; t++) {
        const e = data.emo[data.dates[t]];
        if (!isState(e)) continue;
        const nextDateStr = data.dates[t + 1];
        const nextEmo = data.emo[nextDateStr];
        if (typeof nextEmo !== 'number') continue;
        const pts = data.synth[nextDateStr];
        rows.push({
            idx: t,
            fromDate: Number(data.dates[t]),
            date: Number(nextDateStr),
            nextDateStr,
            todayEmotion: e,
            emotion: nextEmo,
            change: nextEmo - e,
            pattern: tables.labels[nextDateStr] || null,
            closePct: pts && pts.length ? pts[pts.length - 1][1] : null,
        });
    }
    const label = state === 'trough' ? '冰点拐点区' : '高潮拐点区';
    if (!rows.length) return { state, label, todayEmotion: round1(todayEmo), flags, stats: null, patternDist: null, curve: [], refs: [] };

    const ys = rows.map((r) => r.emotion);
    const changes = rows.map((r) => r.change);
    const patternCount = {};
    rows.forEach((r) => { if (r.pattern) patternCount[r.pattern] = (patternCount[r.pattern] || 0) + 1; });
    const patternDist = {};
    PATTERNS.forEach((p) => { patternDist[p] = (patternCount[p] || 0) / rows.length; });

    // 同类拐点日次日的平均分时曲线（双创等权合成涨幅）
    const sums = new Map();
    rows.forEach((r) => {
        const pts = data.synth[r.nextDateStr];
        if (!pts) return;
        for (const [m, v] of pts) {
            if (typeof v !== 'number' || Number.isNaN(v)) continue;
            const cur = sums.get(m) || { sum: 0, n: 0 };
            cur.sum += v;
            cur.n += 1;
            sums.set(m, cur);
        }
    });
    const curve = [...sums.entries()]
        .map(([m, { sum, n: cnt }]) => [Number(m), round2(sum / cnt)])
        .sort((a, b) => a[0] - b[0]);

    // 参考日：今日情绪越接近 + 越近优先
    const refs = [...rows]
        .map((r) => ({
            ...r,
            score: (1 - Math.min(1, Math.abs(r.todayEmotion - todayEmo) / 60)) * 0.5
                + (1 - (last - r.idx) / Math.max(1, last)) * 0.5,
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, TURNING_REF_LIMIT)
        .map((r) => ({
            fromDate: r.fromDate,
            date: r.date,
            todayEmotion: round1(r.todayEmotion),
            emotion: round1(r.emotion),
            change: round1(r.change),
            pattern: r.pattern,
            closePct: r.closePct === null ? null : round2(r.closePct),
        }));

    const higherCount = changes.filter((c) => c > 0).length;
    return {
        state,
        label,
        todayEmotion: round1(todayEmo),
        flags,
        stats: {
            n: rows.length,
            higherCount,
            lowerCount: changes.filter((c) => c < 0).length,
            higherRate: higherCount / rows.length,
            meanChange: round1(mean(changes)),
            // 相对今日情绪水平的预期变化（历史同类次日均值 - 今日情绪）
            expectedChange: round1(mean(ys) - todayEmo),
            mean: round1(mean(ys)),
            median: round1(quantile(ys, 0.5)),
            upCount: ys.filter((v) => v > 0).length,
            burstCount: ys.filter((v) => v > CYCLE_HI).length,
            ebbCount: ys.filter((v) => v < CYCLE_LO).length,
            reboundPatternProb: (patternDist['高举高打'] || 0) + (patternDist['探底回升'] || 0),
        },
        patternDist,
        curve,
        refs,
    };
};

// 拐点情景走势：历史同类拐点日次日的平均曲线（作为「最可能走势预演」的拐点口径）
const buildTurningPointTrend = (turningPoint) => {
    if (!turningPoint || !turningPoint.state || !Array.isArray(turningPoint.curve) || turningPoint.curve.length < 2) return null;
    return {
        source: 'turningPoint',
        label: turningPoint.label,
        pattern: null,
        sampleSize: turningPoint.stats ? turningPoint.stats.n : 0,
        curve: turningPoint.curve,
        refs: (turningPoint.refs || []).map((r) => ({
            date: r.date,
            emotion: r.emotion,
            gap: null,
            closePct: r.closePct,
            pattern: r.pattern,
        })),
    };
};

// ==================== 走势预演 × 今日实时拼接 ====================

/**
 * 参考日曲线是「历史同类日逐分钟平均」，盘中不会随当天实际走势变化（2026-12-30 用户反馈：
 * 竞价时和 10:20 看到的预演一样、且与当下盘面不符）。这里把今日实际分时拼进预演曲线：
 *   已走部分（≤ 当前分钟）→ 今日双创等权实时涨幅；
 *   未走部分（> 当前分钟）→ 以当前实际值为锚，沿参考日曲线的「边际变化」外推：
 *     projected(m) = 实际当前值 + (参考日曲线(m) − 参考日曲线(锚点))
 * 即保留参考日后续的相对节奏（冲高回落还是探底回升），但起点对齐今天的真实位置。
 */
const blendTrendWithToday = (trend, todayPts) => {
    if (!trend || !Array.isArray(trend.curve) || trend.curve.length < 2) return trend;
    if (!Array.isArray(todayPts) || todayPts.length < 2) return trend;
    const baseMap = new Map(trend.curve.map(([m, v]) => [Number(m), Number(v)]));
    const baseMinutes = trend.curve.map(([m]) => Number(m)).sort((a, b) => a - b);
    const lastActual = todayPts[todayPts.length - 1];
    const lastMinute = Number(lastActual[0]);
    if (!(lastMinute > baseMinutes[0]) || lastMinute >= baseMinutes[baseMinutes.length - 1]) return trend;
    let anchor = baseMinutes[0];
    for (const m of baseMinutes) { if (m <= lastMinute) anchor = m; else break; }
    const anchorVal = baseMap.get(anchor);
    const blended = [];
    for (const [m, v] of todayPts) {
        const mm = Number(m);
        if (mm <= lastMinute && typeof v === 'number') blended.push([mm, round2(v)]);
    }
    for (const m of baseMinutes) {
        if (m > lastMinute) blended.push([m, round2(lastActual[1] + (baseMap.get(m) - anchorVal))]);
    }
    return { ...trend, curve: blended, liveBlended: true, actualUntil: lastMinute };
};

// ==================== 对外 API ====================

/**
 * 当日预判（竞价 / 盘中 / 收盘后自动分流）
 * options: { now, auction:{chuangyeGapPct, kechuangGapPct}, intraday, forceMode, data }
 */
const predictToday = (options = {}) => {
    const data = options.data || loadMarketData();
    const models = fitAll(data);
    const tables = fitPatternTables(data);
    const lastIdx = data.dates.length - 1;
    const prevEmo = data.emo[data.dates[lastIdx]];
    const prevPattern = tables.labels[data.dates[lastIdx]] || null;
    const ma5 = emoMa(data, lastIdx + 1, 5);
    const { timeStr } = parseNow(options.now);
    const intraday = options.intraday ? extractIntraday(options.intraday) : null;

    let mode = timeStr < '0930' ? 'auction' : timeStr <= '1500' ? 'intraday' : 'afterClose';
    if (intraday && mode === 'auction') mode = 'intraday';
    if (options.forceMode) mode = options.forceMode;
    if (mode === 'afterClose') {
        return { ...predictNextDay(options), mode: 'afterClose', note: '已收盘，以下为次日预判' };
    }

    let model, features, gap, bucket = null, live = null;
    const liveGap = intraday && typeof intraday.drawdown === 'number' ? intraday.pct - intraday.drawdown : null;
    if (options.auction && typeof options.auction.chuangyeGapPct === 'number' && typeof options.auction.kechuangGapPct === 'number') {
        gap = (options.auction.chuangyeGapPct + options.auction.kechuangGapPct) / 2;
    } else if (liveGap !== null) {
        gap = liveGap;
    }
    // 实时板块 / 实时情绪（来自训练营当日回放数据）；9:35 之前当前板块涨幅即开盘状态
    const lv = extractLive(options.live, intraday);
    if (lv && !lv.bo && timeStr <= '0935') lv.bo = lv.b;
    // 盘中模型：实时情绪 + 重点板块涨幅 + 指数状态
    // INTRADAY_MODEL_FROM 之前的历史验证中竞价模型更稳，仍用竞价模型
    if (mode === 'intraday' && intraday && typeof intraday.pct === 'number'
        && typeof intraday.pen === 'number' && typeof intraday.drawdown === 'number' && lv && typeof lv.emoT === 'number') {
        for (const b of INTRADAY_BUCKETS) if (timeStr >= b) bucket = b;
        if (!bucket) bucket = INTRADAY_BUCKETS[0];
        if (bucket >= INTRADAY_MODEL_FROM) {
            const m = models[`intraday_${bucket}`];
            if (m) {
                model = m;
                features = [prevEmo, ma5, ...LIVE_FEATURES({ pct: intraday.pct, pen: intraday.pen, fromOpen: intraday.drawdown, ...lv })];
                live = { ...lv };
            }
        }
    }
    if (!model) {
        model = models.auction;
        if (gap === null || gap === undefined || !model) {
            // 无竞价数据：退化为次日先验模型
            model = models.next; features = [prevEmo, ma5];
        } else {
            features = [prevEmo, ma5, gap];
        }
    }
    if (!model) throw new Error('历史数据不足，无法拟合预判模型');

    const res = predictWithModel({ data, tables, model, features, gap, prevEmo, prevPattern });
    const turningPoint = buildTurningPoint(data, tables);
    const patternTrend = buildPatternTrend(data, tables, { patternName: res.pattern.primary.name, gap, prevEmo });
    const turningTrend = buildTurningPointTrend(turningPoint);
    // 盘中/竞价阶段：预演曲线拼接今日实时分时（已走部分实时，其后沿参考日曲线外推）
    const todayPts = Array.isArray(options.todaySynth) ? options.todaySynth : null;
    const blendedPatternTrend = todayPts && (mode === 'intraday' || mode === 'auction') ? blendTrendWithToday(patternTrend, todayPts) : patternTrend;
    const blendedTurningTrend = todayPts && (mode === 'intraday' || mode === 'auction') ? blendTrendWithToday(turningTrend, todayPts) : turningTrend;
    const modelLabel = model.kind === 'intraday' ? `盘中模型（${bucket} 时点：实时情绪 ${round1(live.emoT)} + 重点板块涨幅 + 双创状态）`
        : model.kind === 'auction' ? (mode === 'intraday' ? `${bucket || '早盘'} 时点：此阶段历史验证竞价模型更稳，采用竞价模型` : '竞价模型')
            : '情绪先验模型（无竞价数据）';
    const conf = confidenceOf(model, model.kind === 'next' ? 'next' : model.kind);
    // 条件对照：昨日情绪状态 × 开盘时科技板块强弱（历史同类情形的收盘分布）
    const conditional = lv && lv.bo ? conditionalStats(data, data.dates.length, prevEmo, lv.bo.tech) : null;
    const drivers = [
        `${modelLabel}：历史验证情绪平均误差约 ${res.modelMae}，80% 区间 ${res.interval.p10} ~ ${res.interval.p90}`,
    ];
    if (conditional) {
        drivers.push(`历史同类情形「${conditional.condition}」共 ${conditional.n} 次：收盘情绪均值 ${conditional.mean}，收在退潮区(<-20)的比例 ${(conditional.belowMinus20 * 100).toFixed(0)}%，收在高潮区(>20)的比例 ${(conditional.above20 * 100).toFixed(0)}%，最大概率周期 ${conditional.cycle.primary.name}（${(conditional.cycle.primary.probability * 100).toFixed(0)}%）`);
    }
    if ((blendedTurningTrend || blendedPatternTrend)?.liveBlended) {
        const until = (blendedTurningTrend || blendedPatternTrend).actualUntil;
        drivers.push(`最可能走势预演已拼接今日实时分时（截至 ${String(until).slice(0, 2)}:${String(until).slice(2)}），其后沿参考日曲线的相对节奏外推，起点对齐今日实际位置`);
    }
    return {
        mode,
        asOf: timeStr,
        bucket,
        basedOnDate: data.dates[lastIdx],
        prediction: {
            point: res.point,
            interval: res.interval,
            modelMae: res.modelMae,
            upProbability: res.cycle.upProbability,
            confidence: conf,
            features: { gap: gap === undefined ? null : gap, ...(live ? { emoT: round1(live.emoT), techBlocks: round1(live.b.tech), semi: round1(live.b.semi), opt: round1(live.b.opt), techOpen: live.bo ? round1(live.bo.tech) : null } : {}), prevEmo, ma5: ma5 === null ? null : round1(ma5) },
        },
        cycle: res.cycle,
        pattern: res.pattern,
        // 拐点状态优先用拐点情景曲线，否则用主判形态参考日曲线（盘中拼接今日实时分时）
        trend: blendedTurningTrend || blendedPatternTrend,
        patternTrend: blendedPatternTrend,
        turningPoint,
        // 盘中/竞价阶段当日走势已有实时信息，相似情绪段只作参考展示，不参与数值融合
        analog: buildEmotionAnalog(data, tables),
        conditional,
        drivers: [
            ...drivers,
            `周期主判 ${res.cycle.primary.name}（${(res.cycle.primary.probability * 100).toFixed(0)}%），备选 ${res.cycle.alternative.name}（${(res.cycle.alternative.probability * 100).toFixed(0)}%）；今日收在 0 上方的概率 ${(res.cycle.upProbability * 100).toFixed(0)}%`,
            `可信度：${conf.label}。${conf.advice}`,
            `走势形态主判「${res.pattern.primary.name}」（${(res.pattern.primary.probability * 100).toFixed(0)}%），次选「${res.pattern.second.name}」（${(res.pattern.second.probability * 100).toFixed(0)}%）`,
        ],
        thresholds: { hi: CYCLE_HI, lo: CYCLE_LO },
    };
};

/**
 * 收盘后预测次日 + 次日竞价情景表
 * options: { data, scenarioGaps }
 */
const predictNextDay = (options = {}) => {
    const data = options.data || loadMarketData();
    const models = fitAll(data);
    const tables = fitPatternTables(data);
    const lastIdx = data.dates.length - 1;
    const todayEmo = data.emo[data.dates[lastIdx]];
    const ma5 = emoMa(data, lastIdx + 1, 5);
    const todayPattern = tables.labels[data.dates[lastIdx]] || null;

    const m = models.next;
    if (!m) throw new Error('历史数据不足，无法拟合次日模型');
    // 相似情绪段：历史最相似的几段情绪走势之后一天的情绪均值，与模型中枢按 ANALOG_BLEND 融合
    const analog = buildEmotionAnalog(data, tables);
    const modelPoint = m.predict([todayEmo, ma5]);
    const point = analog ? (1 - ANALOG_BLEND) * modelPoint + ANALOG_BLEND * analog.mean : modelPoint;
    const res = predictWithModel({ data, tables, model: m, features: [todayEmo, ma5], prevEmo: todayEmo, prevPattern: todayPattern, point });
    const turningPoint = buildTurningPoint(data, tables);
    const patternTrend = buildPatternTrend(data, tables, { patternName: res.pattern.primary.name, prevEmo: todayEmo });
    const turningTrend = buildTurningPointTrend(turningPoint);
    const conf = confidenceOf(m, 'next');
    const drivers = [
        `次日中枢 ${res.point}，但此阶段历史验证情绪平均误差约 ${res.modelMae}（双创次日涨跌与今日几乎无关），单一数值不可采信，请看周期概率与下方竞价情景表`,
        `次日周期主判 ${res.cycle.primary.name}（${(res.cycle.primary.probability * 100).toFixed(0)}%），备选 ${res.cycle.alternative.name}（${(res.cycle.alternative.probability * 100).toFixed(0)}%）`,
        `可信度：${conf.label}。${conf.advice}`,
        `次日走势形态主判「${res.pattern.primary.name}」（${(res.pattern.primary.probability * 100).toFixed(0)}%），次选「${res.pattern.second.name}」（${(res.pattern.second.probability * 100).toFixed(0)}%）；竞价落地后以当日竞价模式复核`,
    ];
    // 情绪拐点（冰点 / 高潮）：按历史数据实时统计次日反弹概率、幅度、形态与平均走势
    if (turningPoint && turningPoint.state && turningPoint.stats) {
        const s = turningPoint.stats;
        const pct = (v) => `${Math.round(v * 100)}%`;
        const signed = (v) => (v > 0 ? `+${v}` : `${v}`);
        const flagNames = [];
        if (turningPoint.flags.deep) flagNames.push('深度冰点<-40');
        if (turningPoint.flags.extreme) flagNames.push('极端冰点<-50');
        if (turningPoint.flags.secondDip) flagNames.push('二次探底');
        if (turningPoint.flags.sustained) flagNames.push('持续压抑(5日均值<-30)');
        const flagText = flagNames.length ? `（${flagNames.join('、')}）` : '';
        if (turningPoint.state === 'trough') {
            drivers.push(`情绪拐点：今日 ${round1(todayEmo)} 处于${turningPoint.label}${flagText}——历史同类 ${s.n} 次，次日情绪高于今日 ${s.higherCount}/${s.n}（历史同类平均变化 ${signed(s.meanChange)}），次日情绪均值 ${s.mean}（较今日 ${signed(s.expectedChange)}），收在 0 上方 ${s.upCount}/${s.n}，爆发(>20) ${s.burstCount}/${s.n}，继续退潮(<-20) ${s.ebbCount}/${s.n}；次日平均走势为早盘下探后回升（探底回升型），反弹形态（高举高打/探底回升）历史占比 ${pct(s.reboundPatternProb)}`);
        } else {
            drivers.push(`情绪拐点：今日 ${round1(todayEmo)} 处于${turningPoint.label}${flagText}——历史同类 ${s.n} 次，次日情绪低于今日 ${s.lowerCount}/${s.n}（历史同类平均变化 ${signed(s.meanChange)}），次日情绪均值 ${s.mean}（较今日 ${signed(s.expectedChange)}），收在 0 上方 ${s.upCount}/${s.n}，继续退潮(<-20) ${s.ebbCount}/${s.n}`);
        }
    }

    // 竞价情景表：用竞价模型逐档推演（区间与概率来自竞价模型的历史残差）
    const gaps = Array.isArray(options.scenarioGaps) && options.scenarioGaps.length
        ? options.scenarioGaps : [-3, -2, -1, -0.5, 0, 0.5, 1, 2, 3];
    const am = models.auction;
    const auctionScenarios = am ? gaps.map((g) => {
        const r = predictWithModel({ data, tables, model: am, features: [todayEmo, ma5, g], gap: g, prevEmo: todayEmo, prevPattern: todayPattern });
        const label = g < 0 ? `低开${Math.abs(round1(g))}%` : g > 0 ? `高开${round1(g)}%` : '平开';
        return {
            gapPct: g, label, emotion: r.point, interval: r.interval, cycle: r.cycle, pattern: r.pattern,
            summary: `${label} → 情绪约 ${r.point}（80% 区间 ${r.interval.p10} ~ ${r.interval.p90}），最大概率 ${r.cycle.primary.name}（${(r.cycle.primary.probability * 100).toFixed(0)}%），最可能走势「${r.pattern.primary.name}」（${(r.pattern.primary.probability * 100).toFixed(0)}%）`,
        };
    }) : [];

    return {
        mode: 'afterClose',
        basedOnDate: data.dates[lastIdx],
        todayEmotion: todayEmo,
        nextDay: {
            prediction: {
                point: res.point, interval: res.interval, modelMae: res.modelMae,
                upProbability: res.cycle.upProbability, confidence: conf,
                features: { todayEmo, ma5: ma5 === null ? null : round1(ma5) },
            },
            cycle: res.cycle,
            pattern: res.pattern,
        },
        // 拐点状态优先用拐点情景曲线，否则用主判形态参考日曲线
        trend: turningTrend || patternTrend,
        patternTrend,
        turningPoint,
        auctionScenarios,
        analog,
        // 次日开盘时科技板块强弱 × 今日情绪状态 → 历史同类情形的收盘分布（条件对照）
        techOpenScenarios: [-1.5, -0.5, 0, 0.5, 1.5]
            .map((g) => { const c = conditionalStats(data, data.dates.length, todayEmo, g); return c ? { techOpenPct: g, ...c } : null; })
            .filter(Boolean),
        drivers,
        thresholds: { hi: CYCLE_HI, lo: CYCLE_LO },
    };
};

module.exports = {
    predictToday,
    predictNextDay,
    getDayDetail,
    loadMarketData,
    classifyPattern,
    getCycleFromSeries,
    CYCLE,
    PATTERNS,
    PULLBACK_WEIGHT,
    _internal: { fitAll, fitPatternTables, gapSynthOf, penaltyOf, extractIntraday, extractLive, conditionalStats, blockFeats, LIVE_FEATURES, getPanel, buildEmotionAnalog, analogDist, buildTurningPoint, buildTurningPointTrend },
};
