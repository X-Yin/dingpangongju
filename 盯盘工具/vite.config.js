import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 后端 Flask/FastAPI 的所有路由前缀（2026-12-02 从 src/ 下 axios/fetch 调用中扫描得出）
// 白名单代理：只有这些前缀的请求才转发到 3000，其他路径（包括前端 SPA 路由）
// 不会被 proxy 拦截，自然落到 Vite 的 historyApiFallback → React Router 接手
const BACKEND_PREFIXES = [
  'ack_jigou_reports_new',
  'add_monitor_stock',
  'add_stock_position',
  'ai_prediction',
  'ai_provider',
  'ai_stock_screen',
  'ai_strategy',
  'amount_day_history',
  'amount_history',
  'api',            // 后端部分接口挂在 /api/xxx（block/refresh、ak/stock_zyjs、zhipu_chat 等）
  'backtest',
  'backtest_buy_sell',
  'batch_set_important',
  'block',
  'block_avg_change_history',
  'block_category_ratio',
  'block_day_history',
  'block_history',
  'block_max_cap_stock',
  'block_strength_history',
  'block_strength_intraday',
  'block_volume_ratio_history',
  'block_volume_ratio_intraday',
  'block_volume_ratio_stocks',
  'buy_point_checks',
  'buy_point_single_stock_diagnosis',
  'buy_point_stocks',
  'buy_sell_selectable_stocks',
  'check_single_stock_sell_point',
  'classify_sector_blocks_daily',
  'create_long_term_rhythm_project',
  'create_research_report',
  'dapan_data',
  'data_center',
  'debug',
  'del_main_problem',
  'delete_long_term_rhythm_project',
  'delete_monitor_stock',
  'delete_research_report',
  'delete_research_reports',
  'delete_stock_position',
  'delete_timeline_event',
  'diagnose_intraday_resilience',
  'diagnose_realtime_buy_points',
  'diagnose_resilience',
  'diagnose_resilience_multi_day',
  'diagnose_single_stock_resilience',
  'diff2_day_stock_tline',
  'emotion_data',
  'fund_snapshot',
  'fupan',
  'get_all_stock_data',
  'get_block_money_change',
  'get_block_money_change_day_history',
  'get_block_money_change_time',
  'get_block_money_day_by_category',
  'get_block_money_day_history',
  'get_index_kline_data',
  'get_jigou_reports',
  'get_jigou_reports_new',
  'get_long_term_rhythm_projects',
  'get_main_problem',
  'get_market_rhythm_gantt',
  'get_market_style_analysis',
  'get_op_record',
  'get_position_returns',
  'get_recent_operation_gantt',
  'get_research_report',
  'get_research_reports',
  'get_rzrq_data',
  'get_sell_point_reminder',
  'get_stock_position',
  'get_stock_tline',
  'get_stocks_tline',
  'get_strategy_modes',
  'get_timeline',
  'get_watchlist_main_fund',
  'global_analysis_data',
  'hot_money_leader_list',
  'ice_rebound_auction_check',
  'ice_rebound_snapshot',
  'jingjia_data',
  'kaipan_high_change_stocks',
  'latest_tech_emotion',
  'lianban_day',
  'lianban_sentiment_series',
  'ma_slope_diagnosis',
  'mark_tech_index_ice',
  'market_emotion_cycle',
  'money_effect',
  'monitor_snapshots',
  'notice_data',
  'ob_theme_packs',
  'overlayStockGroup',
  'overnight_meigu',
  'pending_alerts',
  'pin_research_report',
  'premium_diagnosis',
  'refresh_block_strength_daily',
  'refresh_block_strength_intraday',
  'refresh_block_volume_ratio',
  'refresh_jigou_reports',
  'refresh_lianban_snapshot',
  'refresh_market_emotion_cycle',
  'refresh_monitor_stock_data',
  'refresh_rihan_data',
  'refresh_tech_block_crowd',
  'read_clipboard_text',
  'research_reports_context',
  'rihan_data',
  'save_position_return',
  'search_stock',
  'set_sell_point_reminder',
  'set_strategy_mode',
  'set_strategy_modes',
  'siwei_liti_analysis',
  'siwei_liti_selection',
  'smart_backtest_run',
  'stock_data',
  'stock_history_analysis',
  'stock_position_fund_flow',
  'stock_positions',
  'stock_tline_data',
  'stock_tlline_data',
  'stock_valuation',
  'strategy_definitions',
  'strategy_signals',
  'tech_block_crowd',
  'tech_block_ratio',
  'tech_emotion_daily_history',
  'tech_emotion_intraday',
  'tech_emotion_intraday_5day',
  'tech_emotion_predict',
  'technical_diagnosis',
  'theme_custom',
  'theme_day_stocks',
  'theme_history',
  'theme_monitor_alert_basis',
  'theme_monitor_all',
  'theme_monitor_index_quotes',
  'theme_monitor_quotes',
  'theme_packs',
  'toggle_research_report_hidden',
  'toggle_research_report_important',
  'toggle_stock_important',
  'toggle_stock_top',
  'top_gainers_by_market',
  'training_camp',
  'trend_diagnosis',
  'update_block_day_history',
  'update_block_money_day_history',
  'update_emotion_data',
  'update_long_term_rhythm_project',
  'update_main_problem',
  'update_main_problem_seq',
  'update_market_style_analysis',
  'update_monitor_stock',
  'update_monitor_stock_name',
  'update_op_record',
  'update_personal_sugg',
  'update_research_report',
  'update_stock_position_buy_time',
  'update_stock_position_cost',
  'update_stock_position_sell_strategy',
  'update_stock_position_weight',
  'update_timeline_event',
  'us_perp_dark_snapshot',
  'wash_fusion_extreme_odds_snapshot',
  'zhusheng_diagnosis',
];

// 既是前端 SPA 路由又包含后端接口的前缀
// 这些前缀如果简单加入 proxy 白名单，会把浏览器直接访问 SPA 页面的请求也吞掉。
// 解决：给这些前缀的 proxy 条目加 bypass —— Accept 含 text/html 的请求（浏览器直接访问
// SPA 路由）跳过代理、返回原 url 交给 historyApiFallback；其他（axios/fetch 调用）照常代理。
// 注意：Vite 的 proxy 不支持 http-proxy-middleware 的 filter 选项（会被静默忽略），只能用 bypass
const AMBIGUOUS_PREFIXES = new Set([
  'block',
  'fupan',
  'ai_prediction',
  'backtest',
  'training_camp',
  'main_fund',
]);

const TARGET = 'http://localhost:3000';

// 后端接口走 axios/fetch 时 Accept 一般是 application/json 或 */*，
// 浏览器地址栏直接访问 SPA 路由时 Accept 包含 text/html
const notHtml = (path, req) => {
  const accept = (req.headers['accept'] || '').toLowerCase();
  return !accept.includes('text/html');
};

// Vite bypass 约定：返回字符串 => 跳过代理并把 req.url 设为该字符串后 next()；
// 返回 undefined => 继续代理
const bypassHtml = (req) => (notHtml(null, req) ? undefined : req.url);

// 把白名单展开成 proxy 配置：
// - 冲突前缀加 bypass，页面导航请求（Accept: text/html）不代理
// - 其他前缀直接代理
const apiProxy = Object.fromEntries(
  BACKEND_PREFIXES.map((p) => [
    `/${p}`,
    AMBIGUOUS_PREFIXES.has(p)
      ? { target: TARGET, changeOrigin: true, bypass: bypassHtml }
      : { target: TARGET, changeOrigin: true },
  ]),
);

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0', // 显式监听所有网卡，允许通过本机局域网 IP 访问；localhost 也照常可用
    fs: {
      // 允许访问上级目录（盯盘工具/）下的交易日历 JSON（2026交易日.json）
      allow: ['..']
    },
    // 开启 COOP/COEP，使 performance.measureUserAgentSpecificMemory() 可用
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
    // 只代理后端真实接口；前端 SPA 路由（/dingpan /sentiment 等）不在白名单里，
    // 自然落到 Vite 的 historyApiFallback → React Router 接手
    // 冲突前缀（block /fupan /ai_prediction /backtest /training_camp /main_fund）
    // 已通过 bypass 区分：text/html 的页面导航请求不代理
    proxy: {
      // WebSocket：诊断 WS 走同源 /ws → 后端 3000
      '/ws': { target: 'ws://localhost:3000', ws: true, changeOrigin: true },
      ...apiProxy,
    },
  },
  preview: {
    host: '0.0.0.0', // 生产预览同样允许局域网 IP 访问
    port: 5173,
    strictPort: true,
    // 生产构建输出同样带上 COOP/COEP
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
})
