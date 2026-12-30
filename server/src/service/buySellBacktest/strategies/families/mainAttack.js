// 主攻方向（2026-12-28 用户新增；仅回测；独立引擎 mainAttackBacktest.js）
//
// 核心逻辑：复用 test_data/zhugong.js 的 detectMainAttackEntries（5 分钟粒度「一点两面」主攻方向判读）：
//   逐日以训练营回放时间桶构建双创指数（创业板指 sz399006 + 科创 50 sh000688 均值）、
//   全部板块平均涨幅矩阵（blockRanking.all）、大盘主力资金累计净流入、量能累计增量四路输入，
//   判定日型（总攻日 / 攻坚日）与两笔建仓触发器：
//     · firstEntry（第一笔）：只认「开盘总攻型」或「接管型」两张入场券；
//     · secondEntry（第二笔）：与第一笔至少间隔 15 分钟，且满足共振三确认 + 量能放大确认。
// 选股：每次触发（firstEntry / secondEntry）都在所选板块的全部成分股中（constant/block_code.js），
//   按触发分钟 1 分钟分时涨幅（较昨收）降序排名，买入排名第 3 的个股，按该分钟分时价成交。
// 仓位：firstEntry 买半仓（权重 0.5）、secondEntry 买半仓（权重 0.5）；无 secondEntry 时当日只买半仓；
//   两笔各自独立持仓、各自按卖点卖出（同一时间最多两份半仓）。
// 卖点：与「冰点反弹-率先冲击5%」一致——通用 7 条件卖点 + 盘中大跌 -7% 强卖，
//   成本线止损 costLinePct = 0（低于成本价即卖）、禁用竞价低开自救窗口，不含快进快出机制。
const MAIN_ATTACK_DESC = '主攻方向（2026-12-28 用户新增，仅回测）：核心逻辑复用 test_data/zhugong.js 的 detectMainAttackEntries'
  + '（5 分钟粒度「一点两面」主攻方向判读）——逐日以训练营回放时间桶构建双创指数（创业板指 + 科创 50 均值）、全部板块平均涨幅矩阵、'
  + '大盘主力资金累计净流入与量能累计增量，判定日型（总攻日 / 攻坚日）与两笔建仓触发器：'
  + 'firstEntry 只认「开盘总攻型」（开盘 30 分钟内 ≥3 个板块均值 ≥3%、双创均值 ≥1%、资金累计 > 0 且未出现单根 5min 净流出 ≤ -15 亿）'
  + '或「接管型」（原第一名坐稳后 30min 回落 ≥1.2 点、新主角排名进前二且相对强度抬升）；'
  + 'secondEntry 须满足共振三确认（资金累计转正且 5min 加速、板块均值 ≥5% 且排名/相对强度达标、双创同向走强）与量能放大确认，'
  + '且与 firstEntry 至少间隔 15 分钟；'
  + '选股：每次触发（firstEntry / secondEntry）都在所选板块的全部成分股中，按触发分钟 1 分钟分时涨幅降序取排名第 3 的个股，按该分钟分时价成交；'
  + '仓位：firstEntry 买半仓、secondEntry 买半仓，无 secondEntry 时当日只买半仓（两笔各自独立持仓、独立卖出，同一时间最多两份半仓）；'
  + '卖点与「冰点反弹-率先冲击5%」一致——通用 7 条件卖点 + 盘中大跌 -7% 强卖，成本线止损 costLinePct=0（低于成本价即卖）、'
  + '禁用竞价低开自救窗口，不含快进快出机制';

module.exports = {
  main_attack_direction: {
    id: 'main_attack_direction',
    name: '主攻方向',
    desc: MAIN_ATTACK_DESC,
    mainAttackMode: true,
    costLinePct: 0,
    disableCostLineSelfRescue: true,
  },
};
