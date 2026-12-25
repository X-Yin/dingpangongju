// 冰点反弹-率先冲击n%（2026-11-28 用户新增；仅回测；独立引擎 iceReboundFirstHitBacktest.js，
// n = 3 / 4 / 5（2026-11-28 用户调整：去掉 6/7/8，增加 3/4））
//
// 买点情绪门禁（2026-12-02 用户改：新旧两路径并行，满足其一即可出手，9:30–11:30 仅上午）：
//       路径A（原条件）：前一交易日科技情绪指数（收盘 changeSumResult）≤ -20（情绪冰点），且往前数
//         两个交易日（T-1、T-2）科技情绪均 < 20（近端无过热）；
//       路径B（2026-12-02 用户新增）：近三个交易日（T-3、T-2、T-1）科技情绪依次递减——T-3 最近三天
//         最高、T-2 第二高、T-1 最低，且 T-1（昨日）< -20（情绪冰点），今日盘中回暖才出手。
// 选股（2026-11-28 用户追加 4 条限制）：
//   ① 候选池 = 盯盘页「板块涨跌幅」置顶板块成分股（光通信/mpo/pcb/ccl/电子布/铜箔/半导体/国产超节点/华为/先进封装，
//     与 BlockRankingCards / BlockChangeBoard 保持一致；回测剔除「物理AI」「AI剧」两个板块，盯盘页/训练营置顶展示不受影响），
//     与 BlockRankingCards / BlockChangeBoard 保持一致）成分股 ∩ 当日自选股回放，不再是全量自选科技股；
//   ② 买点不严格按 5 分钟桶：命中候选向前回溯 1 分钟分时，取当日第一个涨幅达到 n% 的分钟按该分钟分时价成交
//     （模糊 1 分钟买点诊断）；买点时段仅限上午 9:30–11:30（2026-11-28 用户改：下午不买，下午才首次达标的
//     候选整日不参与、也不阻塞上午候选顺延）；跨个股取「首次触及最早」者，同分钟取涨幅更大者；
//   ③ 触发涨幅窗口 [n, n+3]：最多向上浮动 3 个点，触发那一刻涨幅 > n+3（含 9:30 开盘即超过）的个股整日不买，
//     向后顺延其他股票；触发那一刻盘中科技情绪 ≥ 30 同样视为过热、该候选不买顺延（2026-11-28 用户追加）；
//   ④ 买入个股自身总市值（按当日股价折算）须 ≥ 300 亿元（2026-11-28 用户明确：按「个股」总市值过滤，
//     只买中盘/权重股、不要小盘股，而非板块整体市值——全部置顶板块整体市值均远超 300 亿，按板块口径
//     华正新材（196 亿）这类小市值股拦不住）；总市值不足顺延下一只；
//   另保留涨停过滤（触发分钟已涨停买不进 → 顺延）。全仓直接买入，单持仓（2026-11-28 用户改：
//   当日卖出后仍可继续买入——卖出后顺延消费事件序列中的下一只，同桶即可再买；同一时刻最多持 1 只）。
// 卖点：与「3日涨幅最大&三日情绪-30快进快出」的通用卖点基本一致——复用通用卖点 hook
//       （generalSellPositions：通用 7 条件卖点 + 盘中大跌 -7% 强卖），
//       差异点（2026-11-28 用户改）：
//       ① 成本线止损阈值 costLinePct = 0——只要现价低于成本价就卖（不再等 -2%）；
//       ② 禁用「竞价低开自救窗口」（disableCostLineSelfRescue）——9:30 开盘价低于成本线即直接卖，
//         不再等开盘拉升/回落；不含快进快出机制（无次日 10:00 强卖、无快进快出半仓）。
const fmtBuyMinute = (m) => `${String(Math.floor(m / 100)).padStart(2, '0')}:${String(m % 100).padStart(2, '0')}`;
const ICE_REBOUND_DESC = (n, { buyStartMinute = 930, buyEndMinute = 1130, delayedBuy = false } = {}) => {
  const buyWindowText = `${fmtBuyMinute(buyStartMinute)}–${fmtBuyMinute(buyEndMinute)}`;
  const buyTimeLabel = delayedBuy ? `买点时段仅限 ${buyWindowText}（延迟买入），下午不买` : `买点时段仅限上午 ${buyWindowText}，下午不买`;
  return `冰点反弹-率先冲击${n}%${delayedBuy ? '-延迟买入' : ''}：情绪门禁新旧两路径并行、满足其一即可出手（2026-12-02 用户改）——路径A：前一交易日科技情绪指数 ≤ -20（情绪冰点）且往前数两个交易日科技情绪均 < 20（近端无过热）；路径B：近三个交易日（T-3、T-2、T-1）科技情绪依次递减（T-3 最近三天最高、T-2 第二高、T-1 最低）且昨日 < -20，今日盘中回暖可出手（${buyTimeLabel}）——候选池为盯盘页板块涨跌幅「置顶板块」成分股（光通信/mpo/pcb/ccl/电子布/铜箔/半导体/国产超节点/华为/先进封装；回测剔除「物理AI」「AI剧」，盯盘页/训练营置顶展示不受影响），逐 1 分钟回溯分时取当日${delayedBuy ? `${buyWindowText}内` : ''}第一个涨幅达到 +${n}% 的分钟买入（模糊 1 分钟买点，谁先达到买谁、同分钟取涨幅更大者）；触发时涨幅最多向上浮动 3 个点（> +${n + 3}% 含开盘即超过则整日不买、向后顺延），触发那一刻盘中科技情绪 ≥ 30 视为过热、该候选不买顺延，个股自身总市值须 ≥ 300 亿（按当日股价折算，只买中盘/权重股、不要小盘股），已涨停买不进的顺延；板块门禁（2026-12-25 用户新增）：触发买点时若「半导体」「光通信」两板块涨幅同时低于 -1% 则暂不买，等条件打破（任一板块涨幅 ≥ -1%）的时点再按该时点分时价买入，买点时段内始终未打破则当日不买；按触发分钟分时价全仓买入，单持仓（2026-11-28 用户改：当日卖出后仍可继续买入——卖出后顺延买入事件序列中的下一只率先达标候选，同一时刻最多持 1 只）；卖点与「3日涨幅最大&三日情绪-30快进快出」通用卖点基本一致，差异：① 成本线止损为「低于成本价即卖」（costLinePct=0，不再等 -2%）；② 禁用竞价低开自救窗口——9:30 开盘低于成本线直接卖、不等开盘拉升回落；不含快进快出机制`;
};

module.exports = {
  ice_rebound_first_hit_3: { id: 'ice_rebound_first_hit_3', name: '冰点反弹-率先冲击3%', desc: ICE_REBOUND_DESC(3), iceReboundFirstHitMode: true, firstHitPct: 3, costLinePct: 0, disableCostLineSelfRescue: true },
  ice_rebound_first_hit_4: { id: 'ice_rebound_first_hit_4', name: '冰点反弹-率先冲击4%', desc: ICE_REBOUND_DESC(4), iceReboundFirstHitMode: true, firstHitPct: 4, costLinePct: 0, disableCostLineSelfRescue: true },
  ice_rebound_first_hit_5: { id: 'ice_rebound_first_hit_5', name: '冰点反弹-率先冲击5%', desc: ICE_REBOUND_DESC(5), iceReboundFirstHitMode: true, firstHitPct: 5, costLinePct: 0, disableCostLineSelfRescue: true },
  // 冰点反弹-率先冲击5%-延迟买入（2026-12-22 用户新增）：在 ice_rebound_first_hit_5 基础上衍生，
  // 仅将买点时段由 9:30–11:30 限制为 10:30–11:30，其余逻辑完全一致
  ice_rebound_first_hit_5_delayed_buy: {
    id: 'ice_rebound_first_hit_5_delayed_buy',
    name: '冰点反弹-率先冲击5%-延迟买入',
    desc: ICE_REBOUND_DESC(5, { buyStartMinute: 1030, buyEndMinute: 1130, delayedBuy: true }),
    iceReboundFirstHitMode: true,
    firstHitPct: 5,
    costLinePct: 0,
    disableCostLineSelfRescue: true,
    buyTimeMinMinute: 1030,
    buyTimeMaxMinute: 1130,
  },
};
