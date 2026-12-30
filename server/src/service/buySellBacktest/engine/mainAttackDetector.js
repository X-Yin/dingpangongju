// 本文件核心逻辑来自 test_data/zhugong.js 的 detectMainAttackEntries（主攻方向判读 → 两笔建仓触发器，5min 粒度）
// 原样引入服务端回测引擎复用，未改动算法与默认参数。
/**
 * 主攻方向判读 → 两笔建仓触发器（5min 粒度）
 * ------------------------------------------------------------------
 * 设计原则（把"一点两面"的防守方视角翻译成盘口规则）：
 *   1. 不追"最响的那一路"。板块涨幅榜第一名是高概率佯攻位——它响得最早、最响，
 *      但不加码、不封板、不共振。主攻值得等。
 *   2. 第一笔只认两张"入场券"：
 *        A 开盘总攻型 —— 开盘30分钟内多板块同时开火 + 双创走强 + 资金不流出；
 *        B 接管型     —— 原第一名开始退潮，另一板块排名与相对强度同时跃升。
 *      单纯"某板块现在最强"不构成入场券（那正是买物理AI的方式）。
 *   3. 第二笔必须是"共振三确认 + 量能放大"：资金累计转正、板块均值过5%、
 *      双创同向走强，量能做最后的放大确认。
 *   4. 量能只做确认器，永远不做触发器（11.27 量能10:00假转正、10:20又转负）。
 *
 * 输入（全部为 5min 收盘值，时间戳统一用 935/940/.../1130/1305/.../1500 形式）
 *   indexSeries : [{ t, sz399006, sh000688 }]                双创分时涨跌幅(%)
 *   sectorSeries: { 板块名: [{ t, avg }] } 或 [{ t, blocks:{} }]  各板块平均涨幅(%)
 *   fundFlow    : [{ t, cum }]                                大盘资金净流入累计(亿)
 *   volume      : [{ t, cum }]                                大盘量能累计增量(亿)
 *   blockMeta   : { 板块名: { elasticity, purity } }  可选，"地利"权重
 *                 elasticity 1.0~1.3（20cm=1.2~1.3，10cm=1.0）
 *                 purity     0~1  （题材纯正度，杂毛板块给 0.5~0.7）
 *
 * 输出
 *   { dayMode, firstEntry, secondEntry, diagnostics }
 *   任一笔未触发时对应字段为 null，并在 diagnostics 里给出原因。
 * ------------------------------------------------------------------
 */

'use strict';

const DEF = {
  // 第一笔时间窗（先手只在上午；午后 13:05-13:40 允许"二次接管"再开一枪）
  firstWindow: [[935, 1130], [1305, 1340]],
  // 开盘总攻型的判定只在前 30 分钟有效
  openAttackCutoff: 1000,
  // 早期区：板块均值 2%~5%，超过 5% 就算已扩散（追高区，不建首仓）
  earlyMin: 2.0,
  earlyMax: 5.0,
  // 突进：5min 斜率 / 15min 斜率
  thrust5: 0.8,
  thrust15: 1.5,
  // 前排：排名 <=4 且均值 >=2.5
  frontRank: 4,
  frontMin: 2.5,
  // 相对强度（本板块 - 其余板块均值）
  relMin: 0.8,
  // 接管：退潮必须够"实"（30min 跨度跌幅），否则只是抖动；早于此时间不认（开盘噪音）
  takeoverMaterial: -1.2,
  takeoverMinTime: 1000,
  // 资金一票否决：单根 5min 净值 <= -15 亿
  vetoFund5: -15,
  // 总攻日门槛
  attackBreadth3: 3,     // 至少 3 个板块均值 >=3%
  attackIndex: 1.0,      // 双创均值 >=+1.0%
  // 缩量否决：量能累计低于该值则不允许判"总攻日"（null = 关闭）
  // 例：20261202 开盘 8 个板块≥3%、资金+17亿，但量能累计 -610 亿，午后分化，
  //     MPO 从 4.68% 掉到 3.30%。若设为 -300 可回避这类"缩量假总攻"。
  attackVolFloor: null,
  // 第二笔：确认门槛
  confirmSector: 5.0,    // 板块均值 >=5%
  confirmRel: 2.0,       // 或相对强度 >=2.0
  confirmIndex: 1.0,     // 双创均值 >=+1.0%
  secondMinGap: 15,      // 与第一笔至少间隔 15 分钟
  // 仓位建议（占总资金比例：0.15 = 1.5成）
  posFirst: 0.15,
  posSecond: 0.45,
};

/* ------------------------------ 工具 ------------------------------ */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
/** 0.15 -> "1.5成" */
const cheng = (p) => `${Math.round(p * 100) / 10}成`;

/** 把 5min 时间戳转成"第几根"，便于算跨午休的间隔 */
function minuteIndex(t) {
  const h = Math.floor(t / 100), m = t % 100;
  return h * 60 + m;
}
function gapMinutes(t1, t2) { return minuteIndex(t2) - minuteIndex(t1); }

function inWindows(t, wins) {
  return wins.some(([a, b]) => t >= a && t <= b);
}

/** 归一化 sectorSeries，输出 { names, S: {name: {t: avg}} } */
function normSector(sectorSeries) {
  const S = {};
  if (Array.isArray(sectorSeries)) {
    for (const row of sectorSeries) {
      for (const [name, v] of Object.entries(row.blocks || {})) {
        (S[name] = S[name] || {})[row.t] = v;
      }
    }
  } else {
    for (const [name, arr] of Object.entries(sectorSeries || {})) {
      S[name] = {};
      for (const p of arr) S[name][p.t] = isNum(p.avg) ? p.avg : p.v;
    }
  }
  return { names: Object.keys(S), S };
}

/** 取最近一个 <= t 的指数值 */
function idxAt(points, t) {
  let best = null;
  for (const p of points) if (p.t <= t) best = p.v; else break;
  return best;
}

/* ------------------------------ 主体 ------------------------------ */

function detectMainAttackEntries(input) {
  const {
    indexSeries = [],
    sectorSeries = {},
    fundFlow = [],
    volume = [],
    blockMeta = {},
    opts = {},
  } = input || {};
  const o = Object.assign({}, DEF, opts);

  // 1. 时间轴 = 板块 / 资金 / 量能 三者时间戳的并集（板块数据通常从 930 起，资金从 935 起）
  const tset = new Set();
  fundFlow.forEach((p) => isNum(p.t) && tset.add(p.t));
  volume.forEach((p) => isNum(p.t) && tset.add(p.t));
  if (Array.isArray(sectorSeries)) {
    sectorSeries.forEach((row) => isNum(row.t) && tset.add(row.t));
  } else {
    Object.values(sectorSeries || {}).forEach((arr) => Array.isArray(arr) && arr.forEach((p) => isNum(p.t) && tset.add(p.t)));
  }
  const times = [...tset].sort((a, b) => a - b);
  if (!times.length) return { error: '无法建立 5min 时间轴：四路数据均为空' };

  // 2. 资金/量能累计值（前向填充，缺失视为无变化）与 5min 增量
  const rawFund = {}, rawVol = {};
  for (const p of fundFlow) rawFund[p.t] = p.cum;
  for (const p of volume) rawVol[p.t] = p.cum;
  const fundCum = {}, volCum = {};
  let lastF = 0, lastV = 0;
  for (const t of times) {
    if (isNum(rawFund[t])) lastF = rawFund[t];
    if (isNum(rawVol[t])) lastV = rawVol[t];
    fundCum[t] = lastF; volCum[t] = lastV;
  }
  const fundD = {}, volD = {};
  for (let i = 0; i < times.length; i++) {
    const t = times[i], pv = times[i - 1];
    fundD[t] = isNum(fundCum[t]) && isNum(fundCum[pv]) ? fundCum[t] - fundCum[pv] : NaN;
    volD[t] = isNum(volCum[t]) && isNum(volCum[pv]) ? volCum[t] - volCum[pv] : NaN;
  }

  // 3. 双创（创业板指 + 科创50）均值
  const CK = {}, KC = {};
  for (const r of indexSeries) { CK[r.t] = r.sz399006; KC[r.t] = r.sh000688; }
  const idx5 = {};   // 双创均值
  for (const t of times) {
    const a = idxAt(Object.keys(CK).map(Number).sort((x, y) => x - y).map((k) => ({ t: k, v: CK[k] })), t);
    const b = idxAt(Object.keys(KC).map(Number).sort((x, y) => x - y).map((k) => ({ t: k, v: KC[k] })), t);
    if (isNum(a) && isNum(b)) idx5[t] = (a + b) / 2;
  }

  // 4. 板块矩阵
  const { names, S } = normSector(sectorSeries);
  const get = (b, t) => (S[b] && isNum(S[b][t]) ? S[b][t] : NaN);
  // 板块均值需要"每根K线都齐全"才能算横截面排名，缺失的板块在该根剔除
  const crossSection = (t) => names.filter((b) => isNum(get(b, t)));

  // ---- 逐根计算指标 ----
  const snap = [];   // 每根K线的横截面快照
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const live = crossSection(t);
    const blocks = live.map((b) => {
      const s = get(b, t);
      const s1 = i >= 1 ? get(b, times[i - 1]) : NaN;
      const s3 = i >= 3 ? get(b, times[i - 3]) : NaN;
      return {
        name: b,
        s,
        mom5: isNum(s1) ? s - s1 : NaN,
        mom15: isNum(s3) ? s - s3 : NaN,
      };
    });
    if (!blocks.length) { snap.push({ t, blocks: [] }); continue; }

    // 相对强度 = 本板块 - 其余板块均值
    blocks.forEach((x) => {
      const others = blocks.filter((y) => y.name !== x.name).map((y) => y.s);
      x.rel = others.length ? x.s - mean(others) : 0;
    });
    // 排名
    const order = [...blocks].sort((a, b) => b.s - a.s);
    order.forEach((x, k) => { x.rank = k + 1; });

    // 15min 前的第一名（用于"接管"判定）
    const prev15 = i >= 3 ? snap[i - 3] : null;
    const prevLeader = prev15 && prev15.blocks.length
      ? prev15.blocks.reduce((a, b) => (b.s > a.s ? b : a))
      : null;

    // 30min 前的第一名与"原头部的退潮幅度"
    const prev30Snap = i >= 6 ? snap[i - 6] : null;
    const prevLeader30 = prev30Snap && prev30Snap.blocks.length
      ? prev30Snap.blocks.reduce((a, b) => (b.s > a.s ? b : a))
      : null;
    const leaderName = prevLeader ? prevLeader.name : null;
    const leaderNow = leaderName ? blocks.find((y) => y.name === leaderName) : null;
    const leaderBefore = leaderName && prev30Snap
      ? prev30Snap.blocks.find((y) => y.name === leaderName) : null;
    // 退潮幅度 = 原第一名"现价 - 30分钟前"（用 30min 跨度，避免用到自己刚反弹的那一段）
    const leaderFade = leaderNow && leaderBefore ? leaderNow.s - leaderBefore.s : NaN;

    blocks.forEach((x) => {
      // 相对强度是否在抬升
      const relP = i >= 2
        ? (snap[i - 2].blocks.find((y) => y.name === x.name) || {}).rel
        : NaN;
      x.relUp = isNum(relP) ? x.rel > relP + 1e-9 : x.rel > o.relMin;
      x.leaderFade = (leaderName && leaderName !== x.name) ? leaderFade : NaN;
    });

    const breadth3 = blocks.filter((x) => x.s >= 3).length;
    const idx = idx5[t];

    snap.push({
      t, blocks, breadth3, idx,
      leader15: prevLeader ? prevLeader.name : null,   // 15min 前的第一名
      fundCum: fundCum[t], fundD: fundD[t],
      volCum: volCum[t], volD: volD[t],
    });
  }

  // ---- 日型判定：总攻 / 攻坚 ----
  // 用开盘后 30 分钟内最"开火"的那一根来定调
  const openSnaps = snap.filter((x) => x.t <= o.openAttackCutoff && x.blocks.length);
  const volFloorOk = (r) => o.attackVolFloor === null
    || !isNum(r.volCum) || r.volCum >= o.attackVolFloor;
  const openHit = openSnaps.find(
    (x) => x.breadth3 >= o.attackBreadth3 && isNum(x.idx) && x.idx >= o.attackIndex
      && (isNum(x.fundCum) ? x.fundCum > 0 : true) && volFloorOk(x)
  );
  const dayMode = openHit ? '总攻日' : '攻坚日';

  const weight = (name) => {
    const m = blockMeta[name] || {};
    const e = isNum(m.elasticity) ? m.elasticity : 1.0;
    const p = isNum(m.purity) ? m.purity : 1.0;
    return e * (0.6 + 0.4 * p);   // 弹性 + 纯正度
  };

  /* ------------------- 第一笔：侦察仓 ------------------- */
  const rejects = [];
  let firstEntry = null;

  for (let i = 0; i < snap.length; i++) {
    const row = snap[i];
    if (!inWindows(row.t, o.firstWindow)) continue;
    if (!row.blocks.length) continue;

    // 本根K线里所有合格候选，按"地利权重×动能"打分，取最强的一个
    const cands = [];
    for (const x of row.blocks) {
      // 硬性质量门槛（四个必要条件，缺一即排除）
      const early = x.s >= o.earlyMin && x.s <= o.earlyMax;
      const thrust = (isNum(x.mom5) && x.mom5 >= o.thrust5)
        || (isNum(x.mom15) && x.mom15 >= o.thrust15);
      const front = x.rank <= o.frontRank && x.s >= o.frontMin;
      const relOk = x.rel >= o.relMin && x.relUp;
      const noVeto = !(isNum(row.fundD) && row.fundD <= o.vetoFund5);

      if (!(early && thrust && front && relOk && noVeto)) {
        if (early && thrust && front) {
          rejects.push({ t: row.t, name: x.name, why: '相对强度未抬升或资金5min大额流出' });
        }
        continue;
      }

      // 入场券 A：开盘总攻型
      const openAttack = row.t <= o.openAttackCutoff
        && row.breadth3 >= o.attackBreadth3
        && isNum(row.idx) && row.idx >= o.attackIndex
        && (isNum(row.fundCum) ? row.fundCum > 0 : true)
        && volFloorOk(row);

      // 入场券 B：接管型
      //   —— 原第一名已"坐稳"（15min前与30min前是同一个）才开始退潮；
      //       退潮幅度必须够大（≥1.5点，排除开盘噪音）；新主角排名进前二。
      const prevLeader6 = i >= 6 && snap[i - 6].blocks.length
        ? snap[i - 6].blocks.reduce((a, b) => (b.s > a.s ? b : a)).name
        : null;
      const leaderStable = row.leader15 && row.leader15 === prevLeader6;
      const takeover = isNum(x.leaderFade)
        && x.leaderFade <= o.takeoverMaterial
        && leaderStable
        && x.rank <= 2
        && row.t >= o.takeoverMinTime
        && i >= 6;

      if (!openAttack && !takeover) continue;   // 单纯"最强"不算入场券

      // 动能项封顶 2.0：避免开盘第一根的跳空把斜率算成异常值
      const mom = isNum(x.mom5) ? Math.min(x.mom5, 2.0) : 0;
      const score = weight(x.name) * (0.6 * x.rel + 0.5 * mom + (takeover ? 0.6 : 0));
      const elasticity = (blockMeta[x.name] && isNum(blockMeta[x.name].elasticity))
        ? blockMeta[x.name].elasticity : 1.0;
      cands.push({ x, openAttack, takeover, score, elasticity });
    }

    if (!cands.length) continue;

    // 总攻日"问弹性不问方向"：分数前 10% 的候选里挑弹性最大的那个；
    // 攻坚日只有一个点能赚钱，直接取分数最高的那个。
    let pick;
    if (dayMode === '总攻日') {
      const top = Math.max(...cands.map((c) => c.score));
      const pool = cands.filter((c) => c.score >= top * 0.9);
      pool.sort((a, b) => (b.elasticity - a.elasticity) || (b.score - a.score));
      pick = pool[0];
    } else {
      cands.sort((a, b) => b.score - a.score);
      pick = cands[0];
    }
    const { x, openAttack, takeover } = pick;

    firstEntry = {
      t: row.t,
      block: x.name,
      priceRef: {
        blockAvg: r2(x.s), rank: x.rank, rel: r2(x.rel),
        mom5: r2(x.mom5), mom15: r2(x.mom15),
        indexDual: r2(row.idx), fundCum: r2(row.fundCum), volCum: r2(row.volCum),
      },
      ticket: openAttack ? '开盘总攻型' : '接管型',
      position: o.posFirst,
      reason: openAttack
        ? `开盘总攻：开盘30分钟内 ${row.breadth3} 个板块均值≥3%，双创均值${r2(row.idx)}%，资金累计${r2(row.fundCum)}亿未流出；`
          + `${x.name}均值${r2(x.s)}%（仍在早期区≤${o.earlyMax}%）、排名第${x.rank}、相对强度${r2(x.rel)}且抬升、5min斜率${r2(x.mom5)} → 首个侦察仓 ${cheng(o.posFirst)}`
        : `接管信号：原第一名30min回落${r2(x.leaderFade)}点（已坐稳后开始退潮），${x.name}均值${r2(x.s)}%排名升第${x.rank}，`
          + `相对强度${r2(x.rel)}创日内新高，5min斜率${r2(x.mom5)}，资金5min${r2(row.fundD)}亿未恶化 → 侦察仓 ${cheng(o.posFirst)}`,
      mayBeDecoy: false,
    };
    break;
  }

  if (!firstEntry) {
    const fb = snap.find((x) => x.t <= o.openAttackCutoff && x.blocks.length
      && x.breadth3 >= 2 && isNum(x.idx) && x.idx >= o.attackIndex);
    if (fb) rejects.push({ t: fb.t, name: '-', why: `板块共振不足（breadth3=${fb.breadth3}），仅够观察` });
  }

  /* ------------------- 第二笔：确认加仓 ------------------- */
  let secondEntry = null;
  if (firstEntry) {
    for (let i = 0; i < snap.length; i++) {
      const row = snap[i];
      if (gapMinutes(firstEntry.t, row.t) < o.secondMinGap) continue;
      const x = row.blocks.find((b) => b.name === firstEntry.block);
      if (!x) continue;

      const fundOk = (isNum(row.fundCum) && row.fundCum > 0 && isNum(row.fundD) && row.fundD > 0)
        || (isNum(row.fundD) && row.fundD > 0 && isNum(fundD[times[i - 1]]) && fundD[times[i - 1]] > 0);
      // 总攻日排名已失去区分度（所有板块都在涨），只认绝对扩散 + 相对强度；
      // 攻坚日才需要"排名进前三"来确认它确实是那一条主线。
      const sectorOk = dayMode === '总攻日'
        ? (x.s >= o.confirmSector && x.rel >= o.confirmRel * 0.75)
        : (x.s >= o.confirmSector && x.rank <= 3 && (x.rank <= 2 || x.rel >= o.confirmRel));
      const idxOk = isNum(row.idx) && row.idx >= o.confirmIndex
        && isNum(idx5[times[i - 3]]) && row.idx > idx5[times[i - 3]];
      const volOk = isNum(row.volD) && row.volD > 0
        && (isNum(row.volCum) && row.volCum > 0
          || row.volD > 1.5 * mean([volD[times[i - 1]] || 0, volD[times[i - 2]] || 0, volD[times[i - 3]] || 0]));

      if (fundOk && sectorOk && idxOk && volOk) {
        secondEntry = {
          t: row.t,
          block: firstEntry.block,
          priceRef: {
            blockAvg: r2(x.s), rank: x.rank, rel: r2(x.rel),
            mom5: r2(x.mom5), mom15: r2(x.mom15),
            indexDual: r2(row.idx), fundCum: r2(row.fundCum),
            fund5: r2(row.fundD), volCum: r2(row.volCum), vol5: r2(row.volD),
          },
          position: o.posSecond,
          addOn: o.posFirst + o.posSecond,
          reason: `共振三确认：资金累计${r2(row.fundCum)}亿转正且5min${r2(row.fundD)}亿加速；`
            + `${x.name}均值${r2(x.s)}%过${o.confirmSector}%（扩散完成）、排名第${x.rank}、相对强度${r2(x.rel)}；`
            + `双创均值${r2(row.idx)}%同向走强；`
            + (isNum(row.volCum) && row.volCum >= 0
              ? `量能累计${r2(row.volCum)}亿、5min${r2(row.volD)}亿放大`
              : `量能累计${r2(row.volCum)}亿尚未转正，仅5min${r2(row.volD)}亿边际放大`)
            + `（量能只做确认不做触发） → 加仓至${cheng(o.posFirst + o.posSecond)}`,
        };
        break;
      }
    }
  }

  /* ------------------- 诊断 ------------------- */
  const diagnostics = {
    dayMode,
    reason: dayMode === '总攻日'
      ? `开盘30分钟内 ${openHit ? openHit.breadth3 : 0} 个板块均值≥3%、双创均值≥${o.attackIndex}% → 处处是主攻，问弹性不问方向`
      : `开盘30分钟内板块共振不足（最多 ${openSnapMax(openSnaps)} 个≥3%）或双创未走强 → 必须选一点`,
    firstTicketPolicy: '第一笔只认"开盘总攻型"或"接管型"；单纯最强不建仓',
    rejectedSignals: dedupe(rejects).slice(0, 8),
    note: firstEntry ? null : '全天未出现合格入场券：可能为单点突进或纯普涨无扩散，建议空仓观察',
  };

  return { dayMode, firstEntry, secondEntry, diagnostics };

  /* ---- 内部小函数 ---- */
  function openSnapMax(arr) { return arr.length ? Math.max(...arr.map((x) => x.breadth3)) : 0; }
  function dedupe(arr) {
    const seen = new Set(); const out = [];
    for (const r of arr) { const k = r.t + r.name + r.why; if (!seen.has(k)) { seen.add(k); out.push(r); } }
    return out;
  }
}

/* ts 兼容导出 */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { detectMainAttackEntries, DEF };
}
