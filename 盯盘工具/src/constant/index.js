// 旧变量名保留以兼容历史 import（现在 HTTP 全部走同源相对路径 `/api/...`，WebSocket 走同源 `/ws`）
// 这个值实际不再被使用，删除前可留作过渡
export const local_ip = '';

export const statusCodeColorMap = {
  'CAPITULATION': '#52c41a',
  'BOTTOMING': '#95de64',
  'EARLY_DOWNTREND': '#fa8c16',
  'UPTREND': '#f5222d',
  'TOPPING': '#faad14',
  'CONSOLIDATION': '#a0aec0',
  'BULL_TRAP': '#ff4d4f',
  'CONSOLIDATION_WEAK': '#bfbfbf',
  'CONSOLIDATION_STRONG': '#d4b106',
};

export const statusCodeLabelMap = {
  'CAPITULATION': '全面退潮期',
  'BOTTOMING': '下跌末尾期',
  'EARLY_DOWNTREND': '下跌前期',
  'UPTREND': '主升期',
  'TOPPING': '分化赶顶期',
  'CONSOLIDATION': '震荡整理期',
  'BULL_TRAP': '退潮初期',
  'CONSOLIDATION_WEAK': '弱势阴跌期',
  'CONSOLIDATION_STRONG': '虚假繁荣期',
};