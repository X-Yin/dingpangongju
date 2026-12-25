import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Modal, Spin, Empty, Tag, Typography } from 'antd';
import { createChart, ColorType } from 'lightweight-charts';
import axios from 'axios';
import dayjs from 'dayjs';
import StockKLine from '../StockKLine';
import StockTimeLine from '../StockTimeLine';

const { Text } = Typography;

// 标记日统一使用橙色系，与 Top3 折线色板区分
const MARK_COLOR = '#fa541c';

// YYYYMMDD → 'YYYY-MM-DD'（图表 time 轴格式），非法值返回 null
const fmtDate = (d) => {
    const s = String(d || '');
    return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
};

// 情绪折线小节标题样式
const sectionTitleStyle = { fontSize: 13, fontWeight: 600, color: '#1e293b', margin: '4px 0 8px' };

/**
 * 相似日复盘弹窗（点击相似度 Top3 标签打开）：
 * 上半部分：科技情绪折线图，标记日用竖线 + 箭头标注；
 * 下半部分：对应指数（创业板/科创板）日 K 线，标记日用特殊圆点标注，
 *           点击任意一根 K 线可在下方展示该日分时图。
 */
const DateDetailModal = ({
    open,
    date,            // 'YYYYMMDD' 被标记的相似日
    indexCode,       // 'sz399006' | 'sh000688'
    emotionHistory = [],  // [{ date: 'YYYYMMDD', value: number }] 升序
    onClose,
}) => {
    // 科技情绪折线图 refs
    const emotionChartRef = useRef(null);
    const emotionTooltipRef = useRef(null);
    const emotionVLineRef = useRef(null);
    // antd v6 Modal 打开时会重挂载内容（ref 先置空后重挂），effect 仅靠 open 触发会在 ref 就绪前运行。
    // 用回调 ref + state 记录容器节点挂载时机，纳入 effect 依赖，保证 ref 就绪后图表必然创建。
    const [emotionContainerNode, setEmotionContainerNode] = useState(null);
    const attachEmotionContainer = useCallback((el) => {
        emotionChartRef.current = el;
        setEmotionContainerNode(el);
    }, []);

    // 指数 K 线 & 当日分时
    const [kData, setKData] = useState([]);
    const [kLoading, setKLoading] = useState(false);
    const [selectedDay, setSelectedDay] = useState(null); // 'YYYY-MM-DD'
    const [tlineData, setTlineData] = useState([]);
    const [tlineLoading, setTlineLoading] = useState(false);

    const indexName = indexCode === 'sz399006' ? '创业板指' : '科创50';
    const markTime = fmtDate(date);
    const markedEmotion = useMemo(() => (
        emotionHistory.find(item => item.date === String(date || ''))
    ), [emotionHistory, date]);

    // 情绪折线展示窗口：从标记日前 10 个交易日开始，一直绘制到情绪历史的最新一天（今天）
    const emotionPoints = useMemo(() => {
        if (!Array.isArray(emotionHistory) || emotionHistory.length === 0) return [];
        const idx = emotionHistory.findIndex(item => item.date === String(date || ''));
        const slice = idx === -1
            ? emotionHistory.slice(-80)
            : emotionHistory.slice(Math.max(0, idx - 10));
        return slice
            .map(item => ({ time: fmtDate(item.date), value: item.value }))
            .filter(p => p.time);
    }, [emotionHistory, date]);

    // 打开/切换日期或指数时重置 K 线与分时状态
    useEffect(() => {
        if (!open) return;
        setKData([]);
        setSelectedDay(null);
        setTlineData([]);
        setTlineLoading(false);
    }, [open, date, indexCode]);

    // 拉取指数日 K 线（服务端有文件缓存）
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setKLoading(true);
        axios.get('/get_index_kline_data')
            .then(res => {
                if (cancelled) return;
                const key = indexCode === 'sz399006' ? 'chuangyebanData' : 'kechuangbanData';
                setKData(Array.isArray(res.data?.[key]) ? res.data[key] : []);
            })
            .catch(e => console.error('获取指数日K线失败', e))
            .finally(() => { if (!cancelled) setKLoading(false); });
        return () => { cancelled = true; };
    }, [open, indexCode]);

    // 点击 K 线柱：加载该日分时（在 K 线下方展示）
    const handleCandleClick = async (dateStr) => {
        setSelectedDay(dateStr);
        setTlineLoading(true);
        setTlineData([]);
        try {
            const res = await axios.get('/stock_tline_data', {
                params: { code: indexCode, date: dateStr.replace(/-/g, '') },
            });
            setTlineData(Array.isArray(res.data?.line) ? res.data.line : []);
        } catch (e) {
            console.error('获取当日分时数据失败', e);
        } finally {
            setTlineLoading(false);
        }
    };

    // K 线图上的特殊标记：相似日橙色圆点 + 文案
    const klineMarkers = useMemo(() => (
        markTime
            ? [{ time: markTime, position: 'aboveBar', color: MARK_COLOR, shape: 'circle', text: '相似日', size: 1 }]
            : []
    ), [markTime]);

    // 科技情绪折线图（标记日竖线 + 箭头 + tooltip）
    useEffect(() => {
        if (!open || emotionPoints.length === 0 || !emotionContainerNode) return undefined;
        const container = emotionContainerNode;

        const chart = createChart(container, {
            layout: {
                background: { type: ColorType.Solid, color: '#ffffff' },
                textColor: '#333',
                fontSize: 12,
            },
            width: container.clientWidth || 1000,
            height: 280,
            grid: {
                vertLines: { color: '#f0f0f0' },
                horzLines: { color: '#f0f0f0' },
            },
            timeScale: {
                borderColor: '#D1D4DC',
                fixLeftEdge: true,
                fixRightEdge: true,
                tickMarkFormatter: (time) => dayjs(time).format('MM-DD'),
            },
            rightPriceScale: {
                borderColor: '#D1D4DC',
                autoScale: true,
            },
            localization: {
                timeFormatter: (time) => dayjs(time).format('YYYY-MM-DD'),
            },
            handleScroll: false,
            handleScale: false,
        });

        const lineSeries = chart.addLineSeries({
            color: '#722ed1',
            lineWidth: 2,
            priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        });
        lineSeries.setData(emotionPoints);

        lineSeries.createPriceLine({ price: 0, color: '#ff4d4f', lineWidth: 1, lineStyle: 2, axisLabelVisible: true });
        lineSeries.createPriceLine({ price: 20, color: '#fa8c16', lineWidth: 1, lineStyle: 2, axisLabelVisible: true });
        lineSeries.createPriceLine({ price: -20, color: '#52c41a', lineWidth: 1, lineStyle: 2, axisLabelVisible: true });

        if (markTime) {
            try {
                lineSeries.setMarkers([{
                    time: markTime,
                    position: 'aboveBar',
                    color: MARK_COLOR,
                    shape: 'arrowDown',
                    text: dayjs(markTime).format('MM-DD'),
                    size: 1,
                }]);
            } catch { /* noop */ }
        }

        chart.timeScale().fitContent();

        // 标记日竖线：DOM 覆盖层，用 timeToCoordinate 定位（可见范围变化/尺寸变化时重算）
        const drawVLine = () => {
            const overlay = emotionVLineRef.current;
            if (!overlay) return;
            let x = null;
            try {
                x = markTime ? chart.timeScale().timeToCoordinate(markTime) : null;
            } catch { /* 图表销毁等异常时视为不可见 */ }
            if (x == null) {
                overlay.style.display = 'none';
                return;
            }
            overlay.style.display = 'block';
            overlay.style.left = `${Math.round(x)}px`;
        };
        requestAnimationFrame(drawVLine);
        chart.timeScale().subscribeVisibleTimeRangeChange(drawVLine);

        // tooltip
        const tooltip = emotionTooltipRef.current;
        chart.subscribeCrosshairMove(param => {
            if (
                param.point === undefined ||
                !param.time ||
                param.point.x < 0 ||
                param.point.y < 0 ||
                param.point.x > container.clientWidth ||
                param.point.y > container.clientHeight
            ) {
                tooltip.style.display = 'none';
                return;
            }
            const point = emotionPoints.find(item => item.time === param.time);
            if (!point) {
                tooltip.style.display = 'none';
                return;
            }
            tooltip.style.display = 'block';
            tooltip.innerHTML = `
                <div style="font-weight:bold;margin-bottom:4px;">${point.time}</div>
                <div style="display:flex;justify-content:space-between;gap:12px;">
                    <span>科技情绪</span>
                    <strong style="color:${point.value >= 0 ? '#f5222d' : '#52c41a'}">${point.value.toFixed(2)}</strong>
                </div>
            `;
            let x = param.point.x + 14;
            if (x + tooltip.offsetWidth > container.clientWidth - 8) {
                x = param.point.x - tooltip.offsetWidth - 14;
            }
            let y = param.point.y + 14;
            if (y + tooltip.offsetHeight > container.clientHeight - 8) {
                y = param.point.y - tooltip.offsetHeight - 14;
            }
            tooltip.style.left = `${Math.max(4, x)}px`;
            tooltip.style.top = `${Math.max(4, y)}px`;
        });

        const handleResize = () => {
            if (container.clientWidth > 0) {
                chart.applyOptions({ width: container.clientWidth });
                drawVLine();
            }
        };
        window.addEventListener('resize', handleResize);
        let ro = null;
        if (typeof ResizeObserver !== 'undefined') {
            ro = new ResizeObserver(handleResize);
            ro.observe(container);
        }

        return () => {
            window.removeEventListener('resize', handleResize);
            if (ro) ro.disconnect();
            try { chart.timeScale().unsubscribeVisibleTimeRangeChange(drawVLine); } catch { /* noop */ }
            chart.remove();
        };
    }, [open, emotionPoints, markTime, emotionContainerNode]);

    return (
        <Modal
            title={
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>{markTime ? dayjs(markTime).format('YYYY-MM-DD') : ''} 相似日复盘</span>
                    <Text type="secondary" style={{ fontSize: 12 }}>{indexName} · 科技情绪</Text>
                </div>
            }
            open={open}
            onCancel={onClose}
            footer={null}
            width={1100}
            centered
            destroyOnHidden
            zIndex={1100}
            styles={{ body: { maxHeight: '85vh', overflowY: 'auto', padding: '12px 24px 20px' } }}
        >
            {/* 上半部分：科技情绪折线图 */}
            <div style={sectionTitleStyle}>
                科技情绪指数
                {markedEmotion && (
                    <Tag
                        color={markedEmotion.value >= 0 ? 'error' : 'success'}
                        borderless
                        style={{ marginLeft: 8, fontSize: 12 }}
                    >
                        当日 {markedEmotion.value.toFixed(2)}
                    </Tag>
                )}
            </div>
            {emotionPoints.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无科技情绪数据" />
            ) : (
                <div style={{ position: 'relative', width: '100%' }}>
                    <div ref={attachEmotionContainer} style={{ width: '100%', height: 280 }} />
                    {/* 标记日竖线覆盖层 */}
                    <div
                        ref={emotionVLineRef}
                        style={{
                            display: 'none',
                            position: 'absolute',
                            top: 0,
                            bottom: 0,
                            width: 0,
                            borderLeft: `2px dashed ${MARK_COLOR}`,
                            opacity: 0.7,
                            pointerEvents: 'none',
                            zIndex: 5,
                        }}
                    />
                    <div
                        ref={emotionTooltipRef}
                        style={{
                            position: 'absolute',
                            display: 'none',
                            padding: '8px',
                            boxSizing: 'border-box',
                            fontSize: 12,
                            zIndex: 10,
                            pointerEvents: 'none',
                            border: '1px solid #d1d4dc',
                            borderRadius: 4,
                            background: 'rgba(255, 255, 255, 0.95)',
                            boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
                            color: '#333',
                            whiteSpace: 'nowrap',
                        }}
                    />
                    <div style={{ display: 'flex', gap: 16, fontSize: 12, color: '#666', marginTop: 6 }}>
                        <span><i style={{ display: 'inline-block', width: 12, height: 2, background: '#722ed1', verticalAlign: 'middle', marginRight: 4 }} />科技情绪指数</span>
                        <span><i style={{ display: 'inline-block', width: 12, borderTop: `2px dashed ${MARK_COLOR}`, verticalAlign: 'middle', marginRight: 4 }} />标记日</span>
                        <span><i style={{ display: 'inline-block', width: 12, borderTop: '2px dashed #fa8c16', verticalAlign: 'middle', marginRight: 4 }} />20（高潮阈值）</span>
                        <span><i style={{ display: 'inline-block', width: 12, borderTop: '2px dashed #52c41a', verticalAlign: 'middle', marginRight: 4 }} />-20（退潮阈值）</span>
                    </div>
                </div>
            )}

            {/* 下半部分：指数日 K 线 + 点击展示当日分时 */}
            <div style={{ ...sectionTitleStyle, marginTop: 16 }}>
                {indexName} 日 K 线
                <Text type="secondary" style={{ fontSize: 12, fontWeight: 400, marginLeft: 8 }}>
                    点击任意一根 K 线可在下方查看当日分时
                </Text>
            </div>
            {kLoading ? (
                <div style={{ height: 360, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Spin tip="正在加载指数K线数据..." size="large" />
                </div>
            ) : kData.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无指数K线数据" />
            ) : (
                <StockKLine
                    data={kData}
                    height={360}
                    tradeMarkers={klineMarkers}
                    onClickCandle={handleCandleClick}
                />
            )}

            {/* 点击 K 线后展示的当日分时图 */}
            {selectedDay && (
                <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b', marginBottom: 6 }}>
                        {selectedDay} {indexName}分时图
                    </div>
                    {tlineLoading ? (
                        <div style={{ height: 280, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <Spin tip="正在加载分时数据..." size="large" />
                        </div>
                    ) : tlineData.length > 0 ? (
                        <StockTimeLine data={tlineData} height={280} />
                    ) : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无该日分时数据" />
                    )}
                </div>
            )}
        </Modal>
    );
};

export default DateDetailModal;
