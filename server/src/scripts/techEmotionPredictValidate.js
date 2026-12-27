/**
 * techEmotionPredict 前向验证（逐日模拟：预测日 i 只使用 i 之前的历史 + 预测时点已知的当日信息）
 * 用法：node src/scripts/techEmotionPredictValidate.js
 */
const { loadMarketData, predictToday, predictNextDay, classifyPattern, getCycleFromSeries, _internal } = require('../service/techEmotionPredict');

const data = loadMarketData();
const { dates, emo, kline, synth, idx } = data;
const panel = _internal.getPanel(data);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

// 截至第 i 个交易日之前的历史切片（不含预测日及之后；当日实时信息单独通过入参模拟）
const sliceData = (i) => ({
    filePath: `slice_${i}`,
    dates: dates.slice(0, i),
    emo: Object.fromEntries(dates.slice(0, i).map((d) => [d, emo[d]])),
    kline: Object.fromEntries(dates.slice(0, i).map((d) => [d, kline[d]])),
    synth: Object.fromEntries(dates.slice(0, i).map((d) => [d, synth[d]])),
    idx: Object.fromEntries(dates.slice(0, i).map((d) => [d, idx[d]])),
    panel: Object.fromEntries(dates.slice(0, i).map((d) => [d, panel[d]])),
});

const gapOf = (d) => ((kline[d].cb.open_px / kline[d].cb.preclose_px - 1) + (kline[d].kc.open_px / kline[d].kc.preclose_px - 1)) * 50;
// 模拟 t 时点的实时输入：双创行情 + 训练营回放里的真实情绪与板块涨幅
const liveAt = (d, t) => {
    const lv = ['cb', 'kc'].map((k) => {
        let cur = null, hi = -Infinity;
        for (const [m, v] of idx[d][k]) { if (m > t) break; cur = v; if (v > hi) hi = v; }
        return { cur, hi };
    });
    const pct = mean(lv.map((x) => x.cur));
    const pen = mean(lv.map(({ cur, hi }) => -100 * Math.tanh(Math.max(0, hi - cur) / 2)));
    const bucket = panel[d][t];
    const keys = Object.keys(panel[d]).sort();
    const prevKey = keys[keys.indexOf(t) - 1];
    const blocksOf = (b) => Object.fromEntries(Object.entries(b.blocks));
    return {
        intraday: { pctSynth: pct, gapSynth: gapOf(d), pen, drawdown: pct - gapOf(d) },
        live: {
            emoT: bucket.emo,
            blocks: blocksOf(bucket),
            openBlocks: panel[d]['0930'] ? blocksOf(panel[d]['0930']) : null,
            emoOpen: panel[d]['0930'] ? panel[d]['0930'].emo : null,
            emoPrev10: prevKey && panel[d][prevKey] ? panel[d][prevKey].emo : null,
        },
    };
};
const actualCycle = (i, v) => getCycleFromSeries(dates.slice(0, i).map((d) => ({ value: emo[d] })), v);

const evaluate = (label, run, shift = 0) => {
    const errs = [], rows = [], cond = [];
    for (let i = 30; i < dates.length - shift; i++) {
        const r = run(i);
        if (!r) continue;
        const actual = emo[dates[i + shift]];
        const pred = r.prediction.point;
        errs.push(Math.abs(pred - actual));
        const ac = actualCycle(i + shift, actual);
        const pc = r.cycle.deterministic;
        const lo = r.prediction.interval.p10, hi = r.prediction.interval.p90;
        const pattern = classifyPattern(synth[dates[i + shift]]);
        const pats = Object.entries(r.pattern.probabilities).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
        rows.push({
            cycle: ac && pc ? pc.code === ac.code : null,
            cover: actual >= lo && actual <= hi,
            dir: (pred > 0) === (actual > 0),
            pattern: pattern ? pats[0] === pattern : null,
        });
        // 条件对照表的命中情况（历史同类情形的最大概率周期 vs 实际周期）
        const c = r.conditional;
        if (c && ac && c.n >= 5) cond.push(c.cycle.primary.code === ac.code);
    }
    const rate = (k) => { const v = rows.filter((r) => r[k] !== null); return v.length ? (v.filter((r) => r[k]).length / v.length * 100).toFixed(0) + '%' : '-'; };
    console.log(`${label.padEnd(16)} n=${errs.length} 情绪MAE=${mean(errs).toFixed(1)} 周期=${rate('cycle')} 方向=${rate('dir')} 80%区间覆盖率=${rate('cover')} 形态top1=${rate('pattern')}${cond.length ? ` 条件对照表周期命中=${(mean(cond) * 100).toFixed(0)}%(n=${cond.length})` : ''}`);
};

console.log('=== 逐日前向验证（历史 100 个交易日，第 30 个交易日起预测）===');
evaluate('收盘后预测次日', (i) => {
    // sliceData(i) 截止到第 i-1 个交易日（已收盘），预测对象即第 i 个交易日
    const r = predictNextDay({ data: sliceData(i), scenarioGaps: [0] });
    const point = r.nextDay.prediction.point;
    return { prediction: r.nextDay.prediction, cycle: { deterministic: actualCycle(i, point) }, pattern: r.nextDay.pattern };
}, 0);
evaluate('竞价 9:25', (i) => {
    const { intraday, live } = liveAt(dates[i], '0930');
    return predictToday({ now: '2026-01-01T09:26:00', intraday, live, data: sliceData(i) });
});
for (const t of ['0935', '0940', '1000', '1030', '1100', '1130', '1330', '1400', '1430']) {
    evaluate(`盘中 ${t}`, (i) => {
        if (!panel[dates[i]][t]) return null;
        const { intraday, live } = liveAt(dates[i], t);
        return predictToday({ now: `2026-01-01T${t.slice(0, 2)}:${t.slice(2)}:00`, intraday, live, data: sliceData(i) });
    });
}

// 各时间桶盘中模型的自身误差（确定 INTRADAY_MODEL_FROM 的依据）
const models = _internal.fitAll(data);
console.log('\n各时点盘中模型前向验证 MAE：', Object.keys(models).filter((k) => k.startsWith('intraday')).map((k) => `${k.slice(9)}=${models[k] ? models[k].mae.toFixed(1) : '-'}`).join(' '), ` | 竞价模型=${models.auction.mae.toFixed(1)}`);

// 相似情绪段：单独使用时的次日误差（「收盘后预测次日」一行已包含它与模型 50% 融合后的结果）
{
    const errs = [];
    for (let i = 30; i < dates.length; i++) {
        const sd = { ...sliceData(i), tline: {} };
        const a = _internal.buildEmotionAnalog(sd, _internal.fitPatternTables(sd));
        if (a) errs.push(Math.abs(a.mean - emo[dates[i]]));
    }
    if (errs.length) console.log(`相似情绪段单独使用：n=${errs.length} 次日情绪 MAE=${mean(errs).toFixed(1)}（次日模型自身 MAE≈21，融合权重见 ANALOG_BLEND）`);
}

// 情绪拐点：冰点 / 高潮拐点之后次日情绪方向（前向，n=70）
{
    const tp = { trough: { n: 0, hit: 0, chg: [] }, peak: { n: 0, hit: 0, chg: [] } };
    for (let i = 30; i < dates.length; i++) {
        const sd = { ...sliceData(i), tline: {} };
        const cur = _internal.buildTurningPoint(sd, _internal.fitPatternTables(sd));
        if (!cur || !cur.stats) continue;
        const prev = emo[dates[i - 1]];
        const next = emo[dates[i]];
        const s = tp[cur.state];
        s.n += 1;
        s.chg.push(next - prev);
        if (cur.state === 'trough' && next > prev) s.hit += 1;
        if (cur.state === 'peak' && next < prev) s.hit += 1;
    }
    const fmt = (name, s, word) => (s.n ? `${name} ${s.n} 次，次日${word} ${s.hit}/${s.n}，平均变化 ${mean(s.chg).toFixed(1)}` : `${name} 无样本`);
    console.log(`情绪拐点：${fmt('冰点', tp.trough, '高于当日')} | ${fmt('高潮', tp.peak, '低于当日')}`);
}

console.log('\n=== 最新输出示例 ===');
const d = dates[dates.length - 1];
console.log(`基准日 ${d}，当日情绪 ${emo[d]}`);
for (const t of ['0930', '1030', '1330', '1400']) {
    const { intraday, live } = liveAt(d, t);
    const r = predictToday({ now: `2026-01-01T${t.slice(0, 2)}:${t.slice(2)}:00`, intraday, live, data: sliceData(dates.length) });
    console.log(`[${t}] 模型=${r.prediction.modelMae} 情绪 ${r.prediction.point}（${r.prediction.interval.p10} ~ ${r.prediction.interval.p90}，可信度 ${r.prediction.confidence.label}） ${r.cycle.primary.name} ${(r.cycle.primary.probability * 100).toFixed(0)}% | 实时情绪 ${r.prediction.features.emoT} 科技板块 ${r.prediction.features.techBlocks}${r.conditional ? ` | 条件对照「${r.conditional.condition}」n=${r.conditional.n} 均值 ${r.conditional.mean} 退潮占比 ${r.conditional.belowMinus20}` : ''}`);
}
const n = predictNextDay({});
console.log(`[次日] 中枢 ${n.nextDay.prediction.point}（${n.nextDay.prediction.interval.p10} ~ ${n.nextDay.prediction.interval.p90}，可信度 ${n.nextDay.prediction.confidence.label}） ${n.nextDay.cycle.primary.name} ${(n.nextDay.cycle.primary.probability * 100).toFixed(0)}%`);
if (n.turningPoint && n.turningPoint.state && n.turningPoint.stats) {
    const tp = n.turningPoint; const s = tp.stats;
    console.log(`  情绪拐点：${tp.label}（历史同类 ${s.n} 次，次日高于今日 ${s.higherCount}/${s.n}，平均反弹 ${s.meanChange}，收正 ${s.upCount}/${s.n}，爆发 ${s.burstCount}/${s.n}，继续退潮 ${s.ebbCount}/${s.n}）| 走势预演口径：${n.trend.source === 'turningPoint' ? '拐点情景' : '主判形态'}`);
}
n.techOpenScenarios.forEach((s) => console.log(`  次日科技板块${s.techOpenPct > 0 ? '高开' : s.techOpenPct < 0 ? '低开' : '平开'}${Math.abs(s.techOpenPct)}%: 历史同类 n=${s.n} 收盘情绪均值 ${s.mean}，退潮区占比 ${(s.belowMinus20 * 100).toFixed(0)}%，最大概率 ${s.cycle.primary.name}（${(s.cycle.primary.probability * 100).toFixed(0)}%）`));
