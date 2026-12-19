// AI 战略：把后端聚合的市场数据拼装成「阶段判断 + 战术制定」一体化提示词
// 用户只需点击一次复制，把整段文本粘贴到豆包/千问，返回的标准 JSON 再一次性粘贴解析

const fmtPct = (v) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num >= 0 ? '+' : ''}${num.toFixed(2)}%`;
};

const fmtMinute = (minute) => {
  if (minute == null) return '--';
  const s = String(minute);
  if (s.includes(':')) return s.padStart(5, '0');
  const num = parseInt(s, 10);
  if (!Number.isFinite(num)) return s;
  const h = Math.floor(num / 100);
  const m = num % 100;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

// 时间序列按每行 8 个点紧凑排版，便于大模型阅读
const formatSeries = (points, { perLine = 8, valueFormatter = fmtPct } = {}) => {
  if (!Array.isArray(points) || points.length === 0) return '（无数据）';
  const tokens = points
    .filter((p) => p && p.t != null && p.v != null && Number.isFinite(Number(p.v)))
    .map((p) => `${fmtMinute(p.t)} ${valueFormatter(p.v)}`);
  if (tokens.length === 0) return '（无数据）';
  const lines = [];
  for (let i = 0; i < tokens.length; i += perLine) {
    lines.push(tokens.slice(i, i + perLine).join(' | '));
  }
  return lines.join('\n');
};

const formatKlineRows = (rows) => {
  if (!Array.isArray(rows) || rows.length === 0) return '（无数据）';
  return rows
    .map((r) => {
      const amountYi = r.amount != null && Number.isFinite(Number(r.amount))
        ? ` 成交额${(Number(r.amount) / 1e8).toFixed(0)}亿`
        : '';
      return `${r.date} 开${r.open} 高${r.high} 低${r.low} 收${r.close} 涨跌${fmtPct(r.change)} MA5:${r.ma5 ?? '--'} MA10:${r.ma10 ?? '--'} MA20:${r.ma20 ?? '--'}${amountYi}`;
    })
    .join('\n');
};

const formatFundRows = (rows) => {
  if (!Array.isArray(rows) || rows.length === 0) return '（无数据）';
  return rows
    .map((r) => `${r.date} 主力净流入 ${r.mainMoney != null ? `${r.mainMoney} 亿` : '--'} | 较昨日成交额变化 ${r.amountChangeDiff != null ? `${r.amountChangeDiff} 亿` : '--'} | 两市成交额 ${r.totalAmount != null ? `${r.totalAmount} 亿` : '--'}`)
    .join('\n');
};

const buildResearchSection = (research) => {
  const folders = research?.folders || [];
  if (folders.length === 0) return '（暂无研报数据）';
  return folders
    .map((folder) => {
      const lines = (folder.reports || []).map((r, idx) => {
        const title = r.title || '（无标题）';
        return `${idx + 1}. ${title}${r.snippet ? `：${r.snippet}` : ''}`;
      });
      return `### ${folder.date}（${folder.reports?.length || 0} 篇）\n${lines.join('\n') || '（无研报）'}`;
    })
    .join('\n\n');
};

const buildTechEmotionSection = (list) => {
  if (!Array.isArray(list) || list.length === 0) return '（无数据）';
  return list
    .map((item) => {
      const avg = item.avgChange != null ? ` | 平均涨幅 ${fmtPct(item.avgChange)}` : '';
      const ice = item.hasIce ? ' | 冰点标记' : '';
      return `${item.date} 科技情绪 ${Number(item.emotion).toFixed(2)}${avg}${ice}`;
    })
    .join('\n');
};

const buildBlocksTodaySection = (blocksIntradayToday) => {
  const series = blocksIntradayToday?.series || {};
  const names = Object.keys(series);
  if (names.length === 0) return '（无数据）';
  return names
    .map((name) => {
      const points = series[name] || [];
      const last = points.length ? points[points.length - 1] : null;
      const latest = last ? `（最新 ${fmtPct(last.v)}）` : '';
      return `### ${name}${latest}\n${formatSeries(points)}`;
    })
    .join('\n\n');
};

const buildBlocksHistory5Section = (blocksHistory5) => {
  const dates = blocksHistory5?.dates || [];
  const series = blocksHistory5?.series || {};
  if (dates.length === 0) return '（无数据）';
  const header = `日期顺序（最新→最早）：${dates.join(' | ')}`;
  const rows = Object.keys(series).map((name) => {
    const values = (series[name] || []).map((d) => (d.avgChange != null ? fmtPct(d.avgChange) : '--')).join(' | ');
    return `${name}：${values}`;
  });
  return `${header}\n${rows.join('\n')}`;
};

const buildIndexKlineSection = (indexKline50) => {
  const entries = Object.entries(indexKline50 || {});
  if (entries.length === 0) return '（无数据）';
  return entries
    .map(([label, rows]) => `### ${label}（${rows?.length || 0} 根，日期升序）\n${formatKlineRows(rows)}`)
    .join('\n\n');
};

const buildIndexTlineSection = (indexTlineToday) => {
  const entries = Object.entries(indexTlineToday || {});
  if (entries.length === 0) return '（无数据）';
  return entries
    .map(([label, obj]) => `### ${label}（${obj?.date ?? '--'}）\n${formatSeries(obj?.series || [])}`)
    .join('\n\n');
};

const buildAttackCasesSection = (attackCases) => {
  const dates = attackCases?.dates || [];
  const data = attackCases?.data || {};
  if (dates.length === 0) return '（无数据）';
  return dates
    .map((date) => {
      const item = data[date];
      if (!item || !item.available) return `### ${date}\n（该日期本地分时缓存缺失）`;
      const indexPart = Object.entries(item.indices || {})
        .map(([label, series]) => `##### ${label}\n${formatSeries(series)}`)
        .join('\n\n');
      const blockPart = Object.entries(item.blocks || {})
        .map(([name, series]) => `##### ${name}\n${formatSeries(series)}`)
        .join('\n\n');
      return `### ${date}\n#### 指数分时\n${indexPart || '（无数据）'}\n\n#### 重点板块分时（5分钟采样，成分股等权平均）\n${blockPart || '（无数据）'}`;
    })
    .join('\n\n');
};

const buildDefenseCaseSection = (defenseCase) => {
  if (!defenseCase) return '（无数据）';
  const range = defenseCase.range || {};
  const rangeText = `${range.start ?? '--'}-${range.end ?? '--'}`;
  const indexPart = Object.entries(defenseCase.indexKline || {})
    .map(([label, rows]) => `#### ${label}\n${formatKlineRows(rows)}`)
    .join('\n\n');
  const fundPart = formatFundRows(defenseCase.fundHistory);
  return `案例区间：${rangeText}（大盘单边下跌）\n\n### 指数 K 线\n${indexPart || '（无数据）'}\n\n### 大盘资金净流入与成交量变化\n${fundPart}`;
};

export const STRATEGY_JSON_SCHEMA_TEXT = `{
  "phase": {
    "phase": "attack | stalemate | defense",
    "phaseName": "战略进攻 | 战略相持 | 战略防御",
    "confidence": 0,
    "summary": "当前战略阶段的一句话结论",
    "reasons": [
      { "dimension": "大盘指数", "signal": "看多 | 中性 | 看空", "evidence": "引用具体数据说明" },
      { "dimension": "科技情绪", "signal": "看多 | 中性 | 看空", "evidence": "引用具体数据说明" },
      { "dimension": "资金成交量", "signal": "看多 | 中性 | 看空", "evidence": "引用具体数据说明" },
      { "dimension": "板块表现", "signal": "看多 | 中性 | 看空", "evidence": "引用具体数据说明" },
      { "dimension": "研报催化", "signal": "看多 | 中性 | 看空", "evidence": "引用具体数据说明" }
    ],
    "similarCases": ["20261104"],
    "riskWarnings": ["风险提示"]
  },
  "tactic": {
    "phase": "attack | stalemate | defense",
    "phaseName": "战略进攻 | 战略相持 | 战略防御",
    "summary": "当前阶段战术总纲",
    "focusBlocks": [
      {
        "name": "板块名",
        "role": "主线 | 支线 | 埋伏 | 回避",
        "strength": 80,
        "position": "建议仓位，如 1/3 仓位 / 1-2 成 / 0 仓位",
        "reason": "关注理由（结合研报、涨幅异动、情绪等）",
        "action": "操作应对方法"
      }
    ],
    "operations": [
      {
        "step": 1,
        "timeWindow": "时间窗口，如 10:30 之后 / 次日 9:30-9:35",
        "action": "操作动作",
        "detail": "具体执行细节",
        "risk": "注意事项 / 失效条件"
      }
    ],
    "positionPlan": {
      "totalPosition": "总仓位建议",
      "buyPlan": "买入计划",
      "sellPlan": "卖出计划",
      "stopLoss": "止损纪律"
    },
    "watchSignals": ["需要盯住的观察信号"],
    "riskWarnings": ["风险提示"]
  }
}`;

const PHASE_DEFINITIONS = `### 1. 战略进攻（attack）
参考经典案例：20261104、20261127
- 大盘指数：前期有过至少持续两周的横盘震荡，拉升之前的两三天内有过指数下跌较多深蹲的情况。
- 科技情绪：拉升之前的两三天内有过科技情绪指数退潮的情况（科技情绪指数小于 -30）。
- 资金和成交量：首日爆发的时候，资金在盘中突然大幅度流入，时间一般在 10:30 之后，十点半之前往往不温不火。成交量伴随资金集中放大，产生明显的量价齐升。
- 各个板块：半导体、光通信等核心科技板块竞价会高开 3% 以内，一般不会低开。开盘之后在 10:30 之前主要以震荡为主，可能会出现冲高回落或高开低走。在 10:30 之后的某个时刻会开始突然点火、突然爆拉。

### 2. 战略相持（stalemate）
- 大盘指数：主要以横盘震荡为主，时间会长达一到两周，中间会有深蹲的情况（指数会下跌较多）。
- 科技情绪：大起大落或者一直在某个位置上下波动。
- 资金和成交量：主要以缩量为主，中间偶尔夹杂一两天放量的情况（放量当天一般不超过 2000 亿）。资金普遍以净流出为主，偶尔一两天会出现净流入（净流入当天一般不超过 300 亿）。
- 各个板块：半导体、光通信等科技板块主要是冲高回落或者高开低走，中间会夹杂一些深蹲的情况。

### 3. 战略防御（defense）
参考案例：20260924-20261030 大盘单边下跌
- 大盘指数：单边持续下跌，3 日线、5 日线斜率都是负的，指数一直被 5 日线压制，中间偶尔有一两天的阳线反弹。
- 科技情绪：主要以负数为主，并且经常出现低于 -30 的天数，中间偶尔有一两天科技情绪指数为正，但一般不会超过 20。
- 资金和成交量：资金经常每天持续大幅度流出。中间偶尔有一两天净流入，但一般不会超过 100 亿。成交量大起大落，可能放量一千亿以上，也可能缩量一千亿以上；一般放量都是大跌把恐慌盘杀出来，而不是放量拉升。
- 各个板块：半导体、光通信等核心科技板块竞价会高开 3% 以内，一般不会低开。开盘之后在 10:30 之前主要以震荡为主，可能会出现冲高回落或高开低走；10:30 之后的某个时刻可能突然点火、突然爆拉，但在防御阶段缺乏持续性。`;

const TACTIC_DEFINITIONS = `### 1. 战略进攻战术
核心：用大仓位追涨杀跌，分进合击；第一天分散仓位分进，第二天集中仓位合击。主要就是追击，即林彪所说的三猛：猛打、猛冲、猛追。
1. 首日爆发分进合击：选择爆发力最强的领涨主线（如果有两三个板块都涨得很多、分不清谁是主线，就各自买 1/3 或 1/4 仓位）。注意这一天爆发拉升往往在 10:30 附近，而不是早上一开盘就直线上拉；开盘之后就直接上拉表态的，有可能只是主力的烟雾弹，目的是诱导散户因为害怕踏空提前把仓位打出去，等后面真正开始放量拉升主线的时候，仓位已经没了。并且这一天爆发的主线要结合最近 10 天的研报数据归纳总结目前市场的热点究竟在什么方向。
2. 次日分歧找主线集中进攻：首日大涨之后，次日资金会集中进攻主线，而其他支线开盘就会兑现或者冲高回落。这一天要找竞价表现强势、开盘之后 9:30-9:35 能直线拉升高举高打的板块中的龙头个股进行仓位集中。
3. 随后一到两天：主要是龙头向上不断向纵深猛插、向上打高度的时间，中间会出现分歧，但不要轻易卖掉，这个时候最重要的是要忍耐波动。
4. 清仓：最后整个大盘开始退潮、科技情绪指数低于 -30 的时候清仓卖掉。

### 2. 战略相持战术
核心：以毛主席所说的游击战为主，敌进我退，敌退我进，小部队不断袭扰、声东击西。
1. 先找到当下市场有研报利好催化或者涨幅有明显异动的 1-3 个重点板块。
2. 选择其中 1-2 个板块，在里面各自埋伏 1-2 成仓位。注意这里要埋伏的重点板块要预判在下一个阶段的战略进攻中能成为主线板块；提前埋伏是为了拿一个先手，不至于到时候突然某一天拉起来开始战略进攻时自己来不及追。
3. 在里面不断做 T：利用上涨的时候减仓，利用下跌的时候低吸；整体保证仓位不丢失，但是通过不断高抛低吸做 T。
4. 如果下跌较多或者出现了明显的利空，判断这个板块没有机会在后面的战略进攻中成为主线，那么就将埋伏的一两成仓位果断止损。

### 3. 战略防御战术
核心：这个时候最好不要打，就是清仓观望为主。因为上涨不持续，中间偶尔有一天的阳线，次日就又跌下去了，毫无持续性。`;

export const buildStrategyPrompt = (ctx) => {
  if (!ctx) return '';
  const now = ctx.generatedAt || '';
  const parts = [];

  parts.push(`# AI 战略分析（阶段判断 + 战术制定）\n\n你是一位经验丰富的 A 股科技板块战略分析师。请根据下面的「战略三阶段定义」「三阶段战术方法」和「市场数据」，一次性完成两件事：\n1. 判断当前市场处于「战略进攻 / 战略相持 / 战略防御」中的哪个阶段，并给出原因分析；\n2. 给出当前阶段对应的具体战术：关注哪些板块、具体的操作方法（1、2、3、4…）。`);

  parts.push(`## 一、战略三阶段定义与特征\n\n${PHASE_DEFINITIONS}`);
  parts.push(`## 二、三阶段战术方法\n\n${TACTIC_DEFINITIONS}`);

  parts.push(`## 三、输出要求（必须严格遵守）\n请只输出一个合法的 JSON 对象，不要输出任何解释文字，不要使用 Markdown 代码块。JSON 必须同时包含 phase（阶段判断）和 tactic（战术制定）两部分，结构如下：\n${STRATEGY_JSON_SCHEMA_TEXT}\n\n字段说明：\n- phase.phase 只能取 "attack" / "stalemate" / "defense" 之一；phase.phaseName 对应 "战略进攻" / "战略相持" / "战略防御"。\n- phase.reasons 至少 4 条，覆盖大盘指数、科技情绪、资金成交量、板块表现、研报催化。\n- tactic.focusBlocks 推荐 1-3 个当前最值得关注的板块；role 取 "主线" / "支线" / "埋伏" / "回避"；strength 为 0-100 的整数；position 为建议仓位。\n- tactic.operations 按执行顺序编号 step=1,2,3,4...，要结合当前阶段战术给出具体可执行的操作方法（时间窗口、动作、细节、注意事项）。\n- 所有结论必须基于下方市场数据，尽量引用具体数字。`);

  parts.push(`## 四、市场数据（采集时间 ${now}）`);

  parts.push(`### 1. 最近 10 天研报数据（标题 + 正文摘要，按日期从新到旧）\n${buildResearchSection(ctx.research)}`);
  parts.push(`### 2. 科技板块情绪指数最近 60 天（日期升序）\n${buildTechEmotionSection(ctx.techEmotion60)}`);
  parts.push(`### 3. 所有重点板块当日分时数据（${ctx.blocksIntradayToday?.date || '--'}，分钟级平均涨幅）\n${buildBlocksTodaySection(ctx.blocksIntradayToday)}`);
  parts.push(`### 4. 所有重点板块历史 5 日涨幅数据\n${buildBlocksHistory5Section(ctx.blocksHistory5)}`);
  parts.push(`### 5. 科创50 / 创业板指 / 上证指数过去+今天共 50 天 K 线数据\n${buildIndexKlineSection(ctx.indexKline50)}`);
  parts.push(`### 6. 科创50 / 创业板指 / 上证指数当日分时数据\n${buildIndexTlineSection(ctx.indexTlineToday)}`);
  parts.push(`### 7. 过去 5 天大盘资金净流入和成交量变化历史数据\n${formatFundRows(ctx.marketFund5)}`);
  parts.push(`### 8. 战略进攻经典案例：20261104、20261127（指数分时 + 重点板块分时）\n${buildAttackCasesSection(ctx.cases?.attack)}`);
  parts.push(`### 9. 战略防御经典案例：20260924-20261030（指数 K 线 + 大盘资金与成交量）\n${buildDefenseCaseSection(ctx.cases?.defense)}`);

  return parts.join('\n\n');
};

// 从 AI 返回文本中提取 JSON：兼容 markdown 代码块与前后解释文字
export const extractJsonFromText = (text) => {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('内容为空');
  const stripped = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(stripped);
  } catch (e) {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(stripped.slice(start, end + 1));
    }
    throw e;
  }
};
