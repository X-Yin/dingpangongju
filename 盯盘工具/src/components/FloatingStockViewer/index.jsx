import { useState, useEffect, useRef, useMemo, memo } from 'react';
import { Drawer, Empty, Spin, Typography, Space, Switch, Button, Modal, Input } from 'antd';
import { EyeOutlined, AreaChartOutlined, LineChartOutlined, ThunderboltOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';
import axios from 'axios';
import StockSearchInput from '../StockSearchInput';
import StockTimeLine from '../StockTimeLine';
import { getThemeColor } from '../../utils/theme';
import { showAbnormalQuery, AbnormalQueryContent, fetchAbnormalBasis, fetchIndexQuotes, buildBasisFromKlines } from '../../utils/abnormalAlert';
import './index.scss';
import toast from '../Toast';

const { Text } = Typography;

// K 线均线配置：3 日 / 5 日 / 10 日
const MA_LINES = [
    { key: 'ma3', color: '#13c2c2', label: 'MA3' },
    { key: 'ma5', color: '#ff9800', label: 'MA5' },
    { key: 'ma10', color: '#2196f3', label: 'MA10' },
];

const BATCH_ABNORMAL_MAX = 50;
const BATCH_SEARCH_CONCURRENCY = 5;

// 支持空格、换行、中英文逗号、顿号、分号等混合分隔；去掉空项并忽略重复输入
const parseBatchStockTokens = (text) => [
    ...new Set(
        String(text || '')
            .split(/[\s,，、;；]+/)
            .map((item) => item.trim())
            .filter(Boolean)
    ),
];

// 限制名称搜索并发，避免一次性粘贴几十只股票时瞬间打出大量请求
const mapWithConcurrency = async (list, limit, worker) => {
    let cursor = 0;
    const results = new Array(list.length);
    const runnerCount = Math.min(limit, list.length);
    await Promise.all(Array.from({ length: runnerCount }, async () => {
        while (cursor < list.length) {
            const index = cursor++;
            results[index] = await worker(list[index], index);
        }
    }));
    return results;
};

// 纯 6 位代码可直接确定沪深市场；带 sh/sz 前缀的代码保持原样，其余输入走搜索接口匹配名称
const normalizeStockToken = (token) => {
    const prefixed = /^(sh|sz)(\d{6})$/i.exec(token);
    if (prefixed) return `${prefixed[1].toLowerCase()}${prefixed[2]}`;
    const pure = /^(\d{6})$/.exec(token);
    if (pure) return `${pure[1].startsWith('6') ? 'sh' : 'sz'}${pure[1]}`;
    return '';
};

/**
 * 看股 K 线图：K 线 + 成交额 + 3/5/10 日均线，点击 K 线柱回调对应日期（YYYY-MM-DD）
 * 模仿 StockKLine 简化实现（不含抗分歧/机构参与度等附加能力）
 * showScores / scoresData：叠加「强度分 / 差劲分」两条虚线（与全局通用 K 线弹窗同口径、同样式）
 */
function ViewerKLine({ data = [], height = 420, onClickCandle, showScores = false, scoresData = [] }) {
    const container = useRef(null);
    const tooltipRef = useRef(null);
    const chartRef = useRef(null);
    const candlestickRef = useRef(null);
    const volumeSeriesRef = useRef(null);
    const maSeriesRefs = useRef([]);
    const scoreStrengthSeriesRef = useRef(null);
    const scoreDiffSeriesRef = useRef(null);
    const maValueMapsRef = useRef({});
    const changeMapRef = useRef({});
    const scoreMapRef = useRef({});
    const showScoresRef = useRef(showScores);
    const initializedRef = useRef(false);

    // 供只注册一次的十字光标回调读取实时开关状态
    useEffect(() => {
        showScoresRef.current = showScores;
    }, [showScores]);

    // 初始化图表（只执行一次）
    useEffect(() => {
        if (!container.current || initializedRef.current) return;
        initializedRef.current = true;

        const chart = createChart(container.current, {
            layout: {
                background: { type: ColorType.Solid, color: '#ffffff' },
                textColor: '#333',
            },
            width: container.current.clientWidth || 700,
            height: height,
            localization: {
                locale: 'zh-CN',
            },
            timeScale: {
                borderColor: '#D1D4DC',
                timeVisible: true,
                secondsVisible: false,
                tickMarkFormatter: (time) => {
                    if (typeof time === 'string') {
                        const parts = time.split('-');
                        return `${parts[1]}/${parts[2]}`;
                    }
                    if (time && typeof time === 'object') {
                        return `${time.month}/${time.day}`;
                    }
                    return time;
                },
            },
            grid: {
                vertLines: { color: '#f0f0f0' },
                horzLines: { color: '#f0f0f0' },
            },
            handleScroll: false,
            handleScale: false,
        });

        const candlestick = chart.addCandlestickSeries({
            upColor: '#f5222d',
            downColor: '#52c41a',
            borderVisible: false,
            wickUpColor: '#f5222d',
            wickDownColor: '#52c41a',
        });

        const volumeSeries = chart.addHistogramSeries({
            color: '#26a69a',
            priceFormat: {
                type: 'volume',
            },
            priceScaleId: '',
        });
        volumeSeries.priceScale().applyOptions({
            scaleMargins: {
                top: 0.8,
                bottom: 0,
            },
        });

        maSeriesRefs.current = MA_LINES.map(cfg => chart.addLineSeries({
            color: cfg.color,
            lineWidth: 1,
            lastValueVisible: false,
            priceLineVisible: false,
        }));

        // 强度分 / 差劲分（0~100）：两条虚线共用 'score' 价格刻度，限制在图表顶部约 29% 的带状区域内，
        // 与全局通用 K 线弹窗保持一致（紫=强度分、蓝=差劲分，虚线，不显示末值标签）
        const scoreStrengthSeries = chart.addLineSeries({
            color: '#722ed1',
            lineWidth: 2,
            lineStyle: LineStyle.Dashed,
            lastValueVisible: false,
            priceLineVisible: false,
            priceFormat: { type: 'price', precision: 2 },
            priceScaleId: 'score',
        });
        const scoreDiffSeries = chart.addLineSeries({
            color: '#1677ff',
            lineWidth: 2,
            lineStyle: LineStyle.Dashed,
            lastValueVisible: false,
            priceLineVisible: false,
            priceFormat: { type: 'price', precision: 2 },
            priceScaleId: 'score',
        });
        scoreStrengthSeries.priceScale().applyOptions({
            scaleMargins: {
                top: 0.02,
                bottom: 0.69,
            },
        });
        scoreStrengthSeriesRef.current = scoreStrengthSeries;
        scoreDiffSeriesRef.current = scoreDiffSeries;

        chartRef.current = chart;
        candlestickRef.current = candlestick;
        volumeSeriesRef.current = volumeSeries;

        // 十字光标 Tooltip
        const tooltip = tooltipRef.current;
        chart.subscribeCrosshairMove(param => {
            if (
                param.point === undefined ||
                !param.time ||
                param.point.x < 0 ||
                param.point.x > container.current.clientWidth ||
                param.point.y < 0 ||
                param.point.y > height
            ) {
                tooltip.style.display = 'none';
                return;
            }
            const kData = param.seriesData.get(candlestick);
            const vData = param.seriesData.get(volumeSeries);
            if (!kData) {
                tooltip.style.display = 'none';
                return;
            }
            tooltip.style.display = 'block';
            const dateStr = typeof param.time === 'string' ? param.time : `${param.time.year}-${String(param.time.month).padStart(2, '0')}-${String(param.time.day).padStart(2, '0')}`;
            const volDisplay = vData ? (vData.value / 100000000).toFixed(2) + '亿' : '0.00亿';
            // 红涨绿跌严格按真实涨跌（vs 昨收）
            const changeVal = changeMapRef.current[dateStr];
            const changeColor = changeVal === undefined ? '#333' : changeVal > 0 ? '#f5222d' : changeVal < 0 ? '#52c41a' : '#666';
            // 强度分 / 差劲分（与全局通用 K 线弹窗口径一致）
            const scoreVal = scoreMapRef.current[dateStr];
            const strengthDisplay = scoreVal && scoreVal.strengthScore != null ? scoreVal.strengthScore.toFixed(2) : '-';
            const diffDisplay = scoreVal && scoreVal.diffScore != null ? scoreVal.diffScore.toFixed(2) : '-';
            const maRows = MA_LINES.map(cfg => {
                const v = maValueMapsRef.current[cfg.key]?.[dateStr];
                return `<div style="display: flex; justify-content: space-between; margin-bottom: 2px;"><span style="color: ${cfg.color};">${cfg.label}:</span><span style="font-weight: bold;">${v !== undefined ? v.toFixed(2) : '-'}</span></div>`;
            }).join('');
            tooltip.innerHTML = `
                <div style="font-weight: bold; margin-bottom: 4px; border-bottom: 1px solid #eee; padding-bottom: 4px;">${dateStr}</div>
                <div style="display: flex; justify-content: space-between; margin-bottom: 2px;"><span>开盘:</span><span style="font-weight: bold;">${kData.open.toFixed(2)}</span></div>
                <div style="display: flex; justify-content: space-between; margin-bottom: 2px;"><span>最高:</span><span style="font-weight: bold;">${kData.high.toFixed(2)}</span></div>
                <div style="display: flex; justify-content: space-between; margin-bottom: 2px;"><span>最低:</span><span style="font-weight: bold;">${kData.low.toFixed(2)}</span></div>
                <div style="display: flex; justify-content: space-between; margin-bottom: 2px;"><span>收盘:</span><span style="font-weight: bold; color: ${changeColor}">${kData.close.toFixed(2)}</span></div>
                <div style="display: flex; justify-content: space-between; margin-bottom: 2px;"><span>成交额:</span><span style="font-weight: bold;">${volDisplay}</span></div>
                <div style="display: flex; justify-content: space-between; margin-bottom: 2px;"><span>涨跌:</span><span style="font-weight: bold; color: ${changeColor}">${changeVal !== undefined ? (changeVal > 0 ? '+' : '') + changeVal.toFixed(2) + '%' : '-'}</span></div>
                ${showScoresRef.current ? `<div style="display: flex; justify-content: space-between; margin-bottom: 2px;"><span>强度分:</span><span style="font-weight: bold; color: #722ed1">${strengthDisplay}</span></div>` : ''}
                ${showScoresRef.current ? `<div style="display: flex; justify-content: space-between; margin-bottom: 2px;"><span>差劲分:</span><span style="font-weight: bold; color: #1677ff">${diffDisplay}</span></div>` : ''}
                ${maRows}
            `;

            const coordinate = candlestick.priceToCoordinate(kData.close);
            const tooltipWidth = 160;
            const margin = 10;
            setTimeout(() => {
                const actualHeight = tooltip.offsetHeight || 200;
                let left = param.point.x + margin;
                if (left + tooltipWidth > container.current.clientWidth - margin) {
                    left = param.point.x - tooltipWidth - margin;
                }
                let top = coordinate !== undefined ? coordinate - actualHeight / 2 : param.point.y + margin;
                if (top < margin) top = margin;
                if (top + actualHeight > height - margin) top = height - actualHeight - margin;
                tooltip.style.left = left + 'px';
                tooltip.style.top = top + 'px';
            }, 0);
        });

        // 点击 K 线柱回调日期
        if (onClickCandle) {
            chart.subscribeClick(param => {
                if (!param.time) return;
                let dateStr;
                if (typeof param.time === 'string') {
                    dateStr = param.time;
                } else if (typeof param.time === 'object') {
                    dateStr = `${param.time.year}-${String(param.time.month).padStart(2, '0')}-${String(param.time.day).padStart(2, '0')}`;
                } else {
                    return;
                }
                onClickCandle(dateStr);
            });
        }

        const handleResize = () => {
            if (container.current && chartRef.current) {
                chartRef.current.applyOptions({ width: container.current.clientWidth });
            }
        };
        window.addEventListener('resize', handleResize);

        return () => {
            window.removeEventListener('resize', handleResize);
            if (chartRef.current) {
                chartRef.current.remove();
                chartRef.current = null;
            }
            initializedRef.current = false;
        };
    }, [height]);

    // 数据更新：MA3 前端按收盘价计算（后端只有 ma5/ma10/ma20），MA5/MA10 直接用后端字段
    useEffect(() => {
        if (!initializedRef.current || !chartRef.current) return;
        if (!data || data.length === 0) return;

        const candlestick = candlestickRef.current;
        const volumeSeries = volumeSeriesRef.current;
        const chart = chartRef.current;

        // 展示强度分/差劲分时把 K 线主图下压，顶部 34% 留给两条分数线；关闭时恢复默认留白（top 0.2）
        chart.priceScale('right').applyOptions({
            scaleMargins: {
                top: showScores ? 0.34 : 0.2,
                bottom: 0.1,
            },
        });

        const ascending = [...data].sort((a, b) => a.trade_date - b.trade_date);
        const ma3Map = {};
        for (let i = 2; i < ascending.length; i++) {
            ma3Map[ascending[i].trade_date] = parseFloat(
                ((ascending[i].close_px + ascending[i - 1].close_px + ascending[i - 2].close_px) / 3).toFixed(2)
            );
        }

        const klineData = [];
        const volumeData = [];
        const maData = {};
        MA_LINES.forEach(cfg => { maData[cfg.key] = []; });
        const changeMap = {};

        data.forEach(item => {
            const dateStr = String(item.trade_date);
            const formattedDate = `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}`;
            klineData.push({
                time: formattedDate,
                open: item.open_px,
                high: item.high_px,
                low: item.low_px,
                close: item.close_px,
            });

            const chg = typeof item.change === 'number' && !isNaN(item.change) ? item.change : null;
            if (chg !== null) changeMap[formattedDate] = chg;

            // 成交量柱颜色严格按涨跌（vs 昨收）红绿
            const volColor = chg === null
                ? (item.close_px >= item.open_px ? 'rgba(245, 34, 45, 0.5)' : 'rgba(82, 196, 26, 0.5)')
                : chg > 0 ? 'rgba(245, 34, 45, 0.5)' : chg < 0 ? 'rgba(82, 196, 26, 0.5)' : 'rgba(166, 166, 166, 0.5)';
            volumeData.push({
                time: formattedDate,
                value: item.business_balance || 0,
                color: volColor,
            });

            if (ma3Map[item.trade_date] !== undefined) {
                maData.ma3.push({ time: formattedDate, value: ma3Map[item.trade_date] });
            }
            if (item.ma5_px) {
                maData.ma5.push({ time: formattedDate, value: item.ma5_px });
            }
            if (item.ma10_px) {
                maData.ma10.push({ time: formattedDate, value: item.ma10_px });
            }
        });

        changeMapRef.current = changeMap;
        maValueMapsRef.current = {};
        MA_LINES.forEach(cfg => {
            maValueMapsRef.current[cfg.key] = {};
            maData[cfg.key].forEach(d => {
                maValueMapsRef.current[cfg.key][d.time] = d.value;
            });
        });

        // 强度分 / 差劲分：后端返回 bars [{ time: 'YYYY-MM-DD', diffScore, strengthScore }]
        const scoreStrengthData = [];
        const scoreDiffData = [];
        const scoreMap = {};
        if (showScores && Array.isArray(scoresData)) {
            scoresData.forEach(item => {
                const time = String(item.time || '');
                if (!/^\d{4}-\d{2}-\d{2}$/.test(time)) return;
                const diff = item.diffScore;
                const strength = item.strengthScore;
                const diffOk = typeof diff === 'number' && !isNaN(diff);
                const strengthOk = typeof strength === 'number' && !isNaN(strength);
                if (strengthOk) scoreStrengthData.push({ time, value: strength });
                if (diffOk) scoreDiffData.push({ time, value: diff });
                scoreMap[time] = { diffScore: diffOk ? diff : null, strengthScore: strengthOk ? strength : null };
            });
        }
        scoreMapRef.current = scoreMap;

        const deduplicate = (arr) => {
            if (arr.length === 0) return [];
            const filtered = arr.filter(item => {
                if (item.open !== undefined && item.high !== undefined && item.low !== undefined && item.close !== undefined) {
                    return typeof item.open === 'number' && typeof item.high === 'number' && typeof item.low === 'number' && typeof item.close === 'number' && !isNaN(item.open) && !isNaN(item.high) && !isNaN(item.low) && !isNaN(item.close);
                }
                if (item.value !== undefined) {
                    return typeof item.value === 'number' && !isNaN(item.value);
                }
                return true;
            });
            if (filtered.length === 0) return [];
            const sorted = filtered.sort((a, b) => a.time.localeCompare(b.time));
            const result = [sorted[0]];
            for (let i = 1; i < sorted.length; i++) {
                if (sorted[i].time !== sorted[i - 1].time) {
                    result.push(sorted[i]);
                } else {
                    result[result.length - 1] = sorted[i];
                }
            }
            return result;
        };

        candlestick.setData(deduplicate(klineData));
        volumeSeries.setData(deduplicate(volumeData));
        maSeriesRefs.current.forEach((series, idx) => {
            series.setData(deduplicate(maData[MA_LINES[idx].key]));
        });
        if (scoreStrengthSeriesRef.current) {
            scoreStrengthSeriesRef.current.setData(deduplicate(scoreStrengthData));
        }
        if (scoreDiffSeriesRef.current) {
            scoreDiffSeriesRef.current.setData(deduplicate(scoreDiffData));
        }
        chart.timeScale().fitContent();
    }, [data, showScores, scoresData]);

    return (
        <div className="fsv-kline-container" style={{ position: 'relative', width: '100%' }}>
            <div ref={container} style={{ height, width: '100%' }} />
            <div
                ref={tooltipRef}
                style={{
                    width: '150px',
                    maxHeight: '220px',
                    position: 'absolute',
                    display: 'none',
                    padding: '8px',
                    boxSizing: 'border-box',
                    fontSize: '12px',
                    textAlign: 'left',
                    zIndex: 1000,
                    top: '12px',
                    left: '12px',
                    pointerEvents: 'none',
                    border: '1px solid #d1d4dc',
                    borderRadius: '4px',
                    background: 'rgba(255, 255, 255, 0.9)',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
                    color: '#333',
                }}
            />
        </div>
    );
}

const FloatingStockViewer = () => {
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [pos, setPos] = useState({ x: window.innerWidth - 76, y: window.innerHeight / 2 - 28 + 100 + 80 });
    const dragRef = useRef({ dragging: false, moved: false, offsetX: 0, offsetY: 0, startX: 0, startY: 0 });
    const containerRef = useRef(null);

    // 搜索选股（交互同全量自选股的添加股票弹窗）
    const [stockName, setStockName] = useState('');
    const [stockCode, setStockCode] = useState('');
    const stockCodeRef = useRef('');

    // 行情数据
    const [kData, setKData] = useState([]);
    const [kLoading, setKLoading] = useState(false);
    const [zyjsText, setZyjsText] = useState('');
    const [valuation, setValuation] = useState(null);
    const [valuationLoading, setValuationLoading] = useState(false);

    // 强度分 / 差劲分叠加（与全局通用 K 线弹窗同源：/stock_history_analysis）
    // 用 { key, bars } 记录所属的「股票+K线区间」，换股/新增交易日后旧结果自动失效
    const [showScores, setShowScores] = useState(false);
    const [scoreState, setScoreState] = useState({ key: '', bars: null });

    // 异动查询（与题材盯盘同一套偏离值口径）
    const [abnormalLoading, setAbnormalLoading] = useState(false);

    // 批量异动查询：先解析名称/代码，再批量取基准和实时行情，结果以卡片展示
    const [batchOpen, setBatchOpen] = useState(false);
    const [batchInput, setBatchInput] = useState('');
    const [batchLoading, setBatchLoading] = useState(false);
    const [batchStage, setBatchStage] = useState('');
    const [batchItems, setBatchItems] = useState([]);
    const [batchNotFound, setBatchNotFound] = useState([]);
    const [batchQueried, setBatchQueried] = useState(false);
    const batchReqSeqRef = useRef(0);

    // 点击 K 线后展示的当日分时
    const [selectedDay, setSelectedDay] = useState('');
    const [dayTlineData, setDayTlineData] = useState([]);
    const [dayTlineLoading, setDayTlineLoading] = useState(false);

    const handleMouseDown = (e) => {
        dragRef.current = {
            dragging: true,
            moved: false,
            offsetX: e.clientX - pos.x,
            offsetY: e.clientY - pos.y,
            startX: e.clientX,
            startY: e.clientY,
        };
        document.body.style.userSelect = 'none';
        if (containerRef.current) {
            containerRef.current.style.transition = 'none';
            containerRef.current.style.willChange = 'left, top';
        }
    };

    useEffect(() => {
        const handleMove = (e) => {
            if (!dragRef.current.dragging || !containerRef.current) return;
            const dx = e.clientX - dragRef.current.startX;
            const dy = e.clientY - dragRef.current.startY;
            if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
                dragRef.current.moved = true;
            }
            const x = e.clientX - dragRef.current.offsetX;
            const y = e.clientY - dragRef.current.offsetY;
            const maxX = window.innerWidth - 72;
            const maxY = window.innerHeight - 72;
            const newX = Math.max(0, Math.min(x, maxX));
            const newY = Math.max(0, Math.min(y, maxY));
            containerRef.current.style.left = `${newX}px`;
            containerRef.current.style.top = `${newY}px`;
        };
        const handleUp = () => {
            if (!dragRef.current.dragging) return;
            dragRef.current.dragging = false;
            document.body.style.userSelect = '';
            if (containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                setPos({ x: rect.left, y: rect.top });
                containerRef.current.style.transition = '';
                containerRef.current.style.willChange = '';
            }
        };
        window.addEventListener('mousemove', handleMove);
        window.addEventListener('mouseup', handleUp);
        return () => {
            window.removeEventListener('mousemove', handleMove);
            window.removeEventListener('mouseup', handleUp);
        };
    }, []);

    const handleClick = () => {
        if (dragRef.current.moved) {
            dragRef.current.moved = false;
            return;
        }
        setDrawerOpen(true);
    };

    const resetQuoteData = () => {
        setKData([]);
        setZyjsText('');
        setValuation(null);
        setSelectedDay('');
        setDayTlineData([]);
        setDayTlineLoading(false);
        setKLoading(false);
        setValuationLoading(false);
        setScoreState({ key: '', bars: null });
    };

    // 并行拉取 K 线、主营业务、估值数据；切换股票后丢弃过期结果
    const fetchQuoteData = async (code) => {
        const symbol = code.replace(/^(sh|sz|bj)/i, '');
        setKLoading(true);
        setValuationLoading(true);
        const [kRes, zyjsRes, valRes] = await Promise.allSettled([
            axios.get(`/stock_data`, { params: { code, limit: 100 } }),
            axios.get(`/api/ak/stock_zyjs`, { params: { code: symbol } }),
            axios.get(`/stock_valuation`, { params: { code } }),
        ]);
        if (stockCodeRef.current !== code) return;
        if (kRes.status === 'fulfilled' && Array.isArray(kRes.value?.data)) {
            setKData(kRes.value.data);
        } else {
            setKData([]);
        }
        if (zyjsRes.status === 'fulfilled' && zyjsRes.value?.data?.success && Array.isArray(zyjsRes.value.data.data) && zyjsRes.value.data.data.length > 0) {
            setZyjsText(zyjsRes.value.data.data[0]['主营业务'] || '');
        } else {
            setZyjsText('');
        }
        if (valRes.status === 'fulfilled' && valRes.value?.data?.success) {
            setValuation(valRes.value.data.data);
        } else {
            setValuation(null);
        }
        setKLoading(false);
        setValuationLoading(false);
    };

    const handleSelectStock = (name, code) => {
        setStockName(name);
        setStockCode(code);
        stockCodeRef.current = code;
        resetQuoteData();
        if (code) {
            fetchQuoteData(code);
        }
    };

    // 点击 K 线柱 → 加载该日分时数据展示在 K 线下方（读取 ref 中的最新 code，避免闭包捕获旧值）
    const handleCandleClick = async (dateStr) => {
        const code = stockCodeRef.current;
        if (!code) return;
        const dateInt = dateStr.replace(/-/g, '');
        setSelectedDay(dateStr);
        setDayTlineLoading(true);
        setDayTlineData([]);
        try {
            const res = await axios.get(`/stock_tline_data`, { params: { code, date: dateInt } });
            setDayTlineData(res.data?.line || []);
        } catch (e) {
            console.error('获取当日分时数据失败:', e);
        } finally {
            setDayTlineLoading(false);
        }
    };

    // 异动查询：与题材盯盘同一套口径（交易所逐日求和：累计偏离值 = 窗口内每日「个股涨幅 − 对应分类指数涨幅」之和）
    const handleAbnormalQuery = async () => {
        const code = String(stockCodeRef.current || '').toLowerCase();
        if (!/^(sh|sz)\d{6}$/.test(code)) {
            toast.warning('请先选择股票');
            return;
        }
        setAbnormalLoading(true);
        try {
            const [basisData, indexQuotes, quoteRes] = await Promise.all([
                fetchAbnormalBasis([code]),
                fetchIndexQuotes().catch(() => ({})),
                axios.get(`/theme_monitor_quotes`, { params: { codes: code } }),
            ]);
            const basis = basisData?.[code];
            if (!basis) {
                // 兜底：后端基准缺失时（数据源瞬时故障），用已加载的 K 线本地计算基准继续展示
                // 局限：无指数基准可扣，偏离值退化为个股区间涨跌幅（弹窗中指数涨幅显示 '--'）
                const fallbackBasis = buildBasisFromKlines(kData, code);
                if (fallbackBasis) {
                    showAbnormalQuery({ name: stockName, code }, quoteRes?.data?.[code], fallbackBasis, indexQuotes?.[fallbackBasis.indexCode]);
                    return;
                }
                toast.warning('暂无该股异动基准数据');
                return;
            }
            showAbnormalQuery({ name: stockName, code }, quoteRes?.data?.[code], basis, indexQuotes?.[basis.indexCode]);
        } catch (e) {
            console.error('异动查询失败:', e);
            toast.error('异动查询失败');
        } finally {
            setAbnormalLoading(false);
        }
    };

    // 批量查询：名称搜索与代码解析完成后，复用异动查询的同一套基准、行情和指数数据
    const handleBatchAbnormalQuery = async () => {
        const tokens = parseBatchStockTokens(batchInput);
        if (tokens.length === 0) {
            toast.warning('请输入股票名称或代码');
            return;
        }
        if (tokens.length > BATCH_ABNORMAL_MAX) {
            toast.warning(`一次最多查询 ${BATCH_ABNORMAL_MAX} 只股票，当前输入 ${tokens.length} 只`);
            return;
        }

        const seq = batchReqSeqRef.current + 1;
        batchReqSeqRef.current = seq;
        setBatchLoading(true);
        setBatchItems([]);
        setBatchNotFound([]);
        setBatchQueried(false);
        setBatchStage(`正在匹配 ${tokens.length} 只股票...`);

        try {
            const resolved = await mapWithConcurrency(tokens, BATCH_SEARCH_CONCURRENCY, async (token) => {
                const directCode = normalizeStockToken(token);
                if (directCode) return { token, name: token, code: directCode };
                try {
                    const { data } = await axios.get(`/search_stock`, { params: { query: token } });
                    const list = Array.isArray(data?.data) ? data.data : [];
                    // 优先精确匹配股票名称，否则取搜索结果第一项（与手动回车选中第一项一致）
                    const matched = list.find((item) => item.name === token) || list[0];
                    return matched
                        ? { token, name: matched.name, code: matched.code }
                        : { token, name: token, code: '' };
                } catch (e) {
                    console.error(`批量异动查询：搜索 ${token} 失败:`, e);
                    return { token, name: token, code: '' };
                }
            });
            if (seq !== batchReqSeqRef.current) return;

            const notFound = resolved.filter((item) => !item.code).map((item) => item.token);
            const stockMap = new Map();
            resolved.filter((item) => item.code).forEach((item) => {
                if (!stockMap.has(item.code)) stockMap.set(item.code, item);
            });
            const stocks = [...stockMap.values()];
            setBatchNotFound(notFound);
            if (stocks.length === 0) {
                toast.warning('未匹配到可查询的沪深 A 股');
                return;
            }

            setBatchStage(`正在获取 ${stocks.length} 只股票的行情与异动基准...`);
            const codes = stocks.map((item) => item.code);
            const codesParam = codes.join(',');
            const [basisData, indexQuotes, quoteData] = await Promise.all([
                fetchAbnormalBasis(codes).catch((e) => {
                    console.error('批量获取异动基准失败:', e);
                    return {};
                }),
                fetchIndexQuotes().catch(() => ({})),
                axios.get(`/theme_monitor_quotes`, { params: { codes: codesParam } })
                    .then((res) => res.data || {})
                    .catch((e) => {
                        console.error('批量获取实时行情失败:', e);
                        return {};
                    }),
            ]);
            if (seq !== batchReqSeqRef.current) return;

            // 与单个查询一致：后端基准缺失时，用日 K 本地兜底计算（指数区间涨幅无法扣除）
            const fallbackCodes = codes.filter((code) => !basisData?.[code]);
            let fallbackBasisMap = {};
            if (fallbackCodes.length > 0) {
                setBatchStage(`正在补充 ${fallbackCodes.length} 只股票的历史 K 线...`);
                const fallbackList = await mapWithConcurrency(fallbackCodes, 3, async (code) => {
                    try {
                        const res = await axios.get(`/stock_data`, { params: { code, limit: 100 } });
                        return [code, buildBasisFromKlines(res.data, code)];
                    } catch (e) {
                        console.error(`批量异动查询：获取 ${code} 日 K 失败:`, e);
                        return [code, null];
                    }
                });
                if (seq !== batchReqSeqRef.current) return;
                fallbackBasisMap = Object.fromEntries(fallbackList.filter(([, basis]) => basis));
            }

            const items = stocks.map((stock) => {
                const code = String(stock.code).toLowerCase();
                const basis = basisData?.[code] || fallbackBasisMap[code] || null;
                return {
                    ...stock,
                    quote: quoteData?.[code] || null,
                    basis,
                    indexQuote: basis?.indexCode ? indexQuotes?.[basis.indexCode] : null,
                };
            });
            setBatchItems(items);
        } catch (e) {
            console.error('批量异动查询失败:', e);
            toast.error('批量异动查询失败');
        } finally {
            if (seq === batchReqSeqRef.current) {
                setBatchLoading(false);
                setBatchStage('');
                setBatchQueried(true);
            }
        }
    };

    const closeBatchAbnormal = () => {
        // 使仍在途的批量请求失效，避免关闭弹窗后回填旧结果
        batchReqSeqRef.current += 1;
        setBatchLoading(false);
        setBatchStage('');
        setBatchItems([]);
        setBatchNotFound([]);
        setBatchQueried(false);
        setBatchOpen(false);
    };

    // 当前 K 线区间（最旧~最新交易日）：用于判断换股/新增交易日时是否需要重算强度分/差劲分
    const klineRangeKey = useMemo(() => {
        const dates = kData
            .map(i => String(i.trade_date))
            .filter(s => /^\d{8}$/.test(s))
            .sort();
        if (dates.length === 0) return '';
        return `${dates[0]}-${dates[dates.length - 1]}`;
    }, [kData]);

    // 换股或 K 线区间变化时旧结果自动失效（key 不匹配即视为无数据），交给下方 effect 重新拉取
    const scoreKey = `${stockCode}|${klineRangeKey}`;
    const scoresData = scoreState.key === scoreKey ? scoreState.bars : null;
    const scoresLoading = showScores && !!stockCode && !!klineRangeKey && scoresData === null;

    // 打开开关且数据未就绪时拉取强度分/差劲分（与全局通用 K 线弹窗口径同源）
    useEffect(() => {
        if (!showScores || !stockCode || !klineRangeKey || scoresData) return undefined;
        let cancelled = false;
        const [startDate, endDate] = klineRangeKey.split('-');
        axios.get(`/stock_history_analysis`, {
            params: { code: stockCode, startDate, endDate },
        })
            .then(res => {
                if (cancelled) return;
                setScoreState({ key: scoreKey, bars: res.data?.success ? (res.data.bars || []) : [] });
            })
            .catch(() => {
                if (!cancelled) setScoreState({ key: scoreKey, bars: [] });
            });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showScores, stockCode, klineRangeKey, scoreKey, scoreState]);


    // 市值展示：单位亿
    const formatYi = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v))) ? '--' : `${(Number(v) / 100000000).toFixed(2)}亿`;
    const hasValuation = !!valuation;
    // 市盈率：接口返回 null 表示亏损
    const peText = !hasValuation
        ? '--'
        : (valuation.peRatio === null || valuation.peRatio === undefined || isNaN(Number(valuation.peRatio))) ? '亏损' : Number(valuation.peRatio).toFixed(2);

    return (
        <>
            <div
                ref={containerRef}
                className="floating-stock-viewer"
                style={{ left: pos.x, top: pos.y }}
                onMouseDown={handleMouseDown}
                onClick={handleClick}
            >
                <div className="fsv-content">
                    <div className="fsv-icon-wrap">
                        <EyeOutlined className="fsv-icon" />
                    </div>
                    <span className="fsv-label">看股</span>
                </div>
            </div>

            <Drawer
                title={(
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                        <span>
                            <LineChartOutlined style={{ color: getThemeColor(), marginRight: 8 }} />看股
                        </span>
                        <Button
                            size="small"
                            icon={<UnorderedListOutlined />}
                            onClick={() => setBatchOpen(true)}
                        >
                            批量异动查询
                        </Button>
                    </span>
                )}
                placement="right"
                open={drawerOpen}
                onClose={() => {
                    // 清空输入框内容
                    setStockName('');
                    setStockCode('');
                    setDrawerOpen(false);
                }}
                width={1150}
                className="stock-viewer-drawer"
                destroyOnClose={false}
            >
                <div className="fsv-search-panel">
                    <Text type="secondary" style={{ fontSize: '13px' }}>股票名称 (输入后按回车搜索)</Text>
                    <StockSearchInput
                        value={stockName}
                        code={stockCode}
                        onChange={handleSelectStock}
                        style={{ marginTop: 8 }}
                    />
                </div>

                {!stockCode ? (
                    <Empty description="搜索并选中股票后查看 K 线" style={{ marginTop: 80 }} />
                ) : (
                    <div className="fsv-quote-panel">
                        <div className="fsv-quote-header">
                            <span className="fsv-stock-name">{stockName}</span>
                            <span className="fsv-stock-code">{stockCode}</span>
                            <span className="fsv-valuation-item">总市值: <b>{hasValuation ? formatYi(valuation.totalMarketValue) : '--'}</b></span>
                            <span className="fsv-valuation-item">流通市值: <b>{hasValuation ? formatYi(valuation.circulatingMarketValue) : '--'}</b></span>
                            <span className="fsv-valuation-item">
                                市盈率: {peText === '亏损' ? <b className="fsv-pe-loss">亏损</b> : <b>{peText}</b>}
                            </span>
                            {(kLoading || valuationLoading) && <Spin size="small" />}
                        </div>

                        {zyjsText && (
                            <div className="fsv-zyjs" title={zyjsText}>
                                <Text strong style={{ fontSize: 12, color: getThemeColor() }}>主营业务：</Text>
                                <span>{zyjsText}</span>
                            </div>
                        )}

                        <div className="fsv-ma-legend">
                            {MA_LINES.map(cfg => (
                                <span key={cfg.key} className="fsv-ma-legend-item" style={{ color: cfg.color }}>{cfg.label}</span>
                            ))}
                            {showScores && (
                                <>
                                    <span className="fsv-ma-legend-item" style={{ color: '#722ed1' }}>强度分</span>
                                    <span className="fsv-ma-legend-item" style={{ color: '#1677ff' }}>差劲分</span>
                                </>
                            )}
                            <span className="fsv-ma-legend-tip">点击 K 线柱在下方查看当日分时图</span>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span style={{ fontSize: 12, color: showScores ? '#722ed1' : '#64748b' }}>强度分/差劲分</span>
                                <Switch
                                    size="small"
                                    checked={showScores}
                                    loading={scoresLoading}
                                    onChange={(checked) => setShowScores(checked)}
                                    checkedChildren="开"
                                    unCheckedChildren="关"
                                />
                                <Button
                                    size="small"
                                    icon={<ThunderboltOutlined />}
                                    loading={abnormalLoading}
                                    disabled={!stockCode}
                                    onClick={handleAbnormalQuery}
                                >
                                    异动查询
                                </Button>
                            </span>
                        </div>

                        {kLoading ? (
                            <div style={{ height: 420, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                <Spin tip="正在加载K线数据..." size="large" />
                            </div>
                        ) : kData.length > 0 ? (
                            <ViewerKLine
                                data={kData}
                                height={420}
                                onClickCandle={handleCandleClick}
                                showScores={showScores}
                                scoresData={scoresData || []}
                            />
                        ) : (
                            <Empty description="暂无 K 线数据" />
                        )}

                        {selectedDay && (
                            <div className="fsv-day-tline">
                                <div className="fsv-day-tline-title">
                                    <Space size={8}>
                                        <AreaChartOutlined style={{ color: getThemeColor() }} />
                                        <Text strong>{selectedDay} 分时图</Text>
                                    </Space>
                                </div>
                                {dayTlineLoading ? (
                                    <div style={{ height: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                        <Spin tip="正在加载分时数据..." size="large" />
                                    </div>
                                ) : dayTlineData.length > 0 ? (
                                    <StockTimeLine data={dayTlineData} height={300} />
                                ) : (
                                    <Empty description="暂无该日分时数据" />
                                )}
                            </div>
                        )}
                    </div>
                )}
            </Drawer>

            <Modal
                title={(
                    <Space size={8}>
                        <UnorderedListOutlined style={{ color: getThemeColor() }} />
                        <span>批量异动查询</span>
                    </Space>
                )}
                open={batchOpen}
                onCancel={closeBatchAbnormal}
                width={1100}
                footer={null}
                centered
                destroyOnHidden
                className="fsv-batch-abnormal-modal"
            >
                <div className="fsv-batch-input-panel">
                    <Input.TextArea
                        value={batchInput}
                        onChange={(e) => setBatchInput(e.target.value)}
                        placeholder="请输入股票名称或代码，支持空格、换行、逗号、顿号、分号分隔，例如：&#10;贵州茅台 宁德时代、中际旭创，新易盛;300308"
                        autoSize={{ minRows: 3, maxRows: 6 }}
                        disabled={batchLoading}
                        onPressEnter={(e) => {
                            // Ctrl/Cmd + Enter 直接查询；普通 Enter 保留换行，方便批量粘贴
                            if ((e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                handleBatchAbnormalQuery();
                            }
                        }}
                    />
                    <div className="fsv-batch-input-actions">
                        <span className="fsv-batch-input-tip">
                            一次最多 {BATCH_ABNORMAL_MAX} 只，支持名称与 6 位代码混合输入；Ctrl/Cmd + Enter 查询
                        </span>
                        <Space>
                            <Button onClick={closeBatchAbnormal} disabled={batchLoading}>关闭</Button>
                            <Button
                                type="primary"
                                icon={<ThunderboltOutlined />}
                                loading={batchLoading}
                                onClick={handleBatchAbnormalQuery}
                            >
                                {batchLoading ? '查询中' : '开始查询'}
                            </Button>
                        </Space>
                    </div>
                </div>

                {batchNotFound.length > 0 && (
                    <div className="fsv-batch-not-found">
                        未匹配：{batchNotFound.join('、')}
                    </div>
                )}

                {batchLoading && (
                    <div className="fsv-batch-status">
                        <Spin size="large" />
                        <div>{batchStage || '正在查询...'}</div>
                    </div>
                )}

                {!batchLoading && batchItems.length > 0 && (
                    <div className="fsv-batch-result">
                        <div className="fsv-batch-result-count">
                            共 {batchItems.length} 只股票
                            {batchNotFound.length > 0 ? `，${batchNotFound.length} 只未匹配` : ''}
                        </div>
                        <div className="fsv-batch-grid">
                            {batchItems.map((item) => (
                                <div className="fsv-batch-card" key={item.code}>
                                    <div className="fsv-batch-card-header">
                                        <span className="fsv-batch-card-name">{item.name}</span>
                                        <span className="fsv-batch-card-code">{item.code}</span>
                                    </div>
                                    <div className="fsv-batch-card-body">
                                        <AbnormalQueryContent
                                            quote={item.quote}
                                            basis={item.basis}
                                            indexQuote={item.indexQuote}
                                            code={item.code}
                                            name={item.name}
                                        />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {!batchLoading && batchQueried && batchItems.length === 0 && (
                    <Empty description="没有可展示的异动查询结果" style={{ marginTop: 40 }} />
                )}
            </Modal>
        </>
    );
};

export default memo(FloatingStockViewer);
