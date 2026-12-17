import { useState, useEffect, useCallback, useMemo, memo } from 'react';
import axios from 'axios';
import { Card, Spin, Modal, Button } from 'antd';
import { AreaChartOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { local_ip } from '../../../../constant';
import { getThemeColor } from '../../../../utils/theme';
import { titleStyle, borderStyle, numberStyle } from '../../utils/themeColor';
import './index.scss';

const POLL_INTERVAL = 60 * 1000; // 后端 60s 更新一次，对齐即可
const DARK_POLL_INTERVAL = 30 * 1000; // 美股暗盘弹窗打开时 30s 自动刷新一次

// 美股暗盘涨幅配色（与盯盘页红涨绿跌一致）
const UP_COLOR = '#e11d48';
const DOWN_COLOR = '#059669';
const pctClass = (v) => (v == null ? '' : v >= 0 ? 'up' : 'down');
const pctColor = (v) => (v == null ? '#999' : v >= 0 ? UP_COLOR : DOWN_COLOR);
const fmtPct = (v) => (v == null || !Number.isFinite(Number(v)) ? '--' : `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
const fmtPrice = (v) => (v == null || !Number.isFinite(Number(v)) ? '--' : Number(v).toFixed(2));

// 显示顺序常量（前后端统一）：纳指期货 → 韩国综合指数 → A50期货 → 日经225
const DISPLAY_ORDER = { '纳指期货': 0, '韩国综合指数': 1, 'A50期货': 2, '日经225': 3 };

// 外盘涨跌监控：自治组件，自己拉取数据并持有状态，
// 数据更新时只重渲染本卡片，不再触发盯盘整页重渲染
const RihanMonitor = ({ themeColor }) => {
    const [rihanData, setRihanData] = useState([]);
    const [refreshing, setRefreshing] = useState(false);
    const [loading, setLoading] = useState(true); // 首次加载态：保持卡片骨架避免布局抖动
    // 美股暗盘（永续）弹窗（2026-12-16 用户新增）：前一日收盘 / 夜盘 / 永续 三个价格与三个涨幅
    const [darkOpen, setDarkOpen] = useState(false);
    const [darkRows, setDarkRows] = useState(null);
    const [darkLoading, setDarkLoading] = useState(false);
    const [darkUpdatedAt, setDarkUpdatedAt] = useState(null);

    const fetchDarkData = useCallback(async (force = false) => {
        setDarkLoading(true);
        try {
            const res = await axios.get(`/us_perp_dark_snapshot`, { params: { refresh: force ? 1 : 0 } });
            const rows = Array.isArray(res.data?.rows) ? res.data.rows : [];
            setDarkRows(rows);
            setDarkUpdatedAt(res.data?.updatedAt || null);
        } catch (error) {
            console.error('Fetch us perp dark data failed:', error);
        } finally {
            setDarkLoading(false);
        }
    }, []);

    const handleDarkOpen = useCallback(() => {
        setDarkOpen(true);
        fetchDarkData();
    }, [fetchDarkData]);

    // 暗盘弹窗列排序（2026-12-16 用户要求）：点击列标题在 降序 → 升序 → 取消排序 之间切换，
    // 一次只保留一列的排序；涨幅为 null（该股无此行情）的行始终排在末尾
    const [darkSort, setDarkSort] = useState({ key: null, dir: 'desc' });
    const DARK_SORT_COLS = [
        { key: 'prev', label: '前日收盘', field: 'prevPct' },
        { key: 'night', label: '夜盘', field: 'nightPct' },
        { key: 'perp', label: '永续', field: 'perpPct' },
    ];
    const toggleDarkSort = useCallback((key) => {
        setDarkSort((prev) => {
            if (prev.key !== key) return { key, dir: 'desc' };
            if (prev.dir === 'desc') return { key, dir: 'asc' };
            return { key: null, dir: 'desc' };
        });
    }, []);
    const sortedDarkRows = useMemo(() => {
        if (!darkRows) return [];
        if (!darkSort.key) return darkRows;
        const field = DARK_SORT_COLS.find((c) => c.key === darkSort.key)?.field;
        if (!field) return darkRows;
        return [...darkRows].sort((a, b) => {
            const va = a[field], vb = b[field];
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            return darkSort.dir === 'desc' ? vb - va : va - vb;
        });
    }, [darkRows, darkSort]);

    const fetchRiHanData = useCallback(async () => {
        try {
            const [rihanRes, foreignRes] = await Promise.all([
                axios.get(`/rihan_data`),
                // 外盘期货（新浪，OIL 布伦特原油 / GC 纽约金）：失败时不影响日经/韩指展示
                axios.get(`/api/ak/foreign_commodity?symbol=OIL,GC`).catch(() => null),
            ]);
            const list = Array.isArray(rihanRes.data) ? [...rihanRes.data] : [];
            const foreignRows = foreignRes?.data?.data;
            if (Array.isArray(foreignRows)) {
                [
                    { match: '布伦特', name: '布伦特原油', code: 'B00Y' },
                    { match: '黄金', name: '纽约金', code: 'GC00Y' },
                ].forEach(({ match, name, code }) => {
                    const row = foreignRows.find((d) => String(d['名称'] || '').includes(match));
                    if (!row) return;
                    const pct = Number(row['涨跌幅']);
                    const price = Number(row['最新价']);
                    list.push({
                        name,
                        code,
                        change: Number.isFinite(pct) ? `${pct.toFixed(2)}%` : '--',
                        value: Number.isFinite(price) ? price.toFixed(2) : '--',
                        showValue: true, // 名称后同时展示当前数值
                    });
                });
            }
            // 统一显示顺序：纳指期货 → 韩国综合指数 → 日经225 → 其余（布伦特/黄金等）保持原有尾部顺序
            list.sort((a, b) => (DISPLAY_ORDER[a.name] ?? 99) - (DISPLAY_ORDER[b.name] ?? 99));
            setRihanData(list);
        } catch (error) {
            console.error('Fetch rihan data failed:', error);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchRiHanData();
        const timer = setInterval(fetchRiHanData, POLL_INTERVAL);
        return () => clearInterval(timer);
    }, [fetchRiHanData]);

    // 美股暗盘弹窗打开期间：30s 自动刷新一次，关闭即停止
    useEffect(() => {
        if (!darkOpen) return undefined;
        const timer = setInterval(() => fetchDarkData(), DARK_POLL_INTERVAL);
        return () => clearInterval(timer);
    }, [darkOpen, fetchDarkData]);

    const handleRefresh = async () => {
        setRefreshing(true);
        try {
            await axios.post(`/refresh_rihan_data`);
            await fetchRiHanData();
        } catch (error) {
            console.error('Refresh rihan data failed:', error);
        } finally {
            setRefreshing(false);
        }
    };

    if (loading) {
        return (
            <Card
                className="monitor-card rihan-simple-card"
                variant="borderless"
                style={{ marginBottom: 8 }}
                title={<><AreaChartOutlined style={{ color: getThemeColor(), marginRight: 8 }} /> 外盘涨跌监控</>}
            >
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 64 }}>
                    <Spin size="small" />
                </div>
            </Card>
        );
    }

    if (rihanData.length === 0) {
        return (
            <Card
                className="monitor-card rihan-simple-card"
                variant="borderless"
                style={{ marginBottom: 8 }}
                title={<><AreaChartOutlined style={{ color: getThemeColor(), marginRight: 8 }} /> 外盘涨跌监控</>}
                extra={
                    <div className="rihan-extra-actions">
                        <Button
                            size="small"
                            type="link"
                            className="us-perp-dark-btn"
                            onClick={handleDarkOpen}
                        >
                            <span style={{ display: 'inline-block', padding: 2 }}>
                                <ThunderboltOutlined style={{ marginRight: 2 }} />
                                美股暗盘
                            </span>
                        </Button>
                        <ReloadOutlined
                            spin={refreshing}
                            style={{ cursor: 'pointer', fontSize: 14 }}
                            onClick={handleRefresh}
                        />
                    </div>
                }
            >
                <div style={{ fontSize: 12, color: '#999', textAlign: 'center', padding: '16px 0' }}>外盘指数暂无数据，点击刷新重试</div>
            </Card>
        );
    }

    return (
        <Card
            className="monitor-card rihan-simple-card"
            variant="borderless"
            style={{ marginBottom: 6 }}
            title={<><AreaChartOutlined style={{ color: getThemeColor(), marginRight: 8 }} /> 外盘涨跌监控</>}
            extra={
                <div className="rihan-extra-actions">
                    <Button
                        size="small"
                        type="link"
                        className="us-perp-dark-btn"
                        onClick={handleDarkOpen}
                    >
                        <span style={{ display: 'inline-block', padding: 2 }}>
                            <ThunderboltOutlined style={{ marginRight: 2 }} />
                            美股暗盘
                        </span>
                    </Button>
                    <ReloadOutlined
                        spin={refreshing}
                        style={{ cursor: 'pointer', fontSize: 14 }}
                        onClick={handleRefresh}
                    />
                </div>
            }
        >
            <div className="rihan-simple-grid">
                {rihanData.map((item, index) => {
                    const isUp = !item.change.startsWith('-');
                    const titleColor = titleStyle(themeColor);
                    return (
                        <div
                            key={index}
                            className="unified-list-item"
                            onClick={() => {
                                // 按 name 精准匹配跳转链接，未覆盖的兜底保持 KS11
                                let url = 'https://quote.eastmoney.com/gb/zsKS11.html';
                                if (item.name === '纳指期货') {
                                    url = 'https://gu.sina.cn/ft/hq/hf.php?symbol=NQ&autocallup=no&isfromsina=yes';
                                } else if (item.name === 'A50期货') {
                                    url = 'https://gu.sina.cn/ft/hq/hf.php?symbol=CHA50CFD';
                                } else if (item.name === '日经225') {
                                    url = 'https://quote.eastmoney.com/gb/zsN225.html';
                                } else if (item.name === '韩国综合指数') {
                                    url = 'https://quote.eastmoney.com/gb/zsKS11.html';
                                } else if (item.name === '布伦特原油') {
                                    url = 'https://quote.eastmoney.com/globalfuture/B00Y.html';
                                } else if (item.name === '纽约金') {
                                    url = 'https://quote.eastmoney.com/globalfuture/GC00Y.html';
                                }
                                window.open(url, '_blank');
                            }}
                            style={borderStyle(themeColor)}
                        >
                            <div className="item-name">
                                <span style={{ fontSize: '12px', ...titleColor }}>{item.name}</span>
                                {item.showValue && item.value !== '--' && (
                                    <span className="item-price" style={{ ...titleColor, ...numberStyle(themeColor), marginLeft: 12 }}>{item.value}</span>
                                )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                                <span className={`item-value ${isUp ? 'up' : 'down'}`} style={numberStyle(themeColor)}>
                                    {item.change}
                                </span>
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* 美股暗盘（永续）弹窗：每只股票展示前一日收盘 / 夜盘 / 永续三个价格与三个涨幅 */}
            <Modal
                open={darkOpen}
                onCancel={() => setDarkOpen(false)}
                title={(
                    <div className="us-perp-dark-title">
                        <span>美股暗盘 · 永续监控</span>
                        {darkUpdatedAt && (
                            <span className="us-perp-dark-updated">
                                数据时间 {new Date(darkUpdatedAt).toLocaleTimeString('zh-CN', { hour12: false })}
                            </span>
                        )}
                    </div>
                )}
                footer={null}
                width={760}
                destroyOnClose
            >
                <div className="us-perp-dark-toolbar">
                    <span className="us-perp-dark-hint">永续涨幅 =（永续价格 − 前一日收盘价）/ 前一日收盘价；夜盘涨幅 =（夜盘价格 − 前一日收盘价）/ 前一日收盘价</span>
                    <span
                        className="us-perp-dark-refresh"
                        onClick={() => fetchDarkData(true)}
                        title="强制重拉最新数据"
                    >
                        <ReloadOutlined spin={darkLoading} /> 刷新
                    </span>
                </div>
                <div className="us-perp-dark-head">
                    <span>股票</span>
                    {DARK_SORT_COLS.map((col) => (
                        <span
                            key={col.key}
                            className={`us-perp-dark-sort ${darkSort.key === col.key ? 'sorted' : ''}`}
                            onClick={() => toggleDarkSort(col.key)}
                            title="点击切换 降序 → 升序 → 取消排序"
                        >
                            {col.label}
                            {darkSort.key === col.key ? (darkSort.dir === 'desc' ? ' ↓' : ' ↑') : ''}
                        </span>
                    ))}
                </div>
                {darkLoading && !darkRows ? (
                    <div style={{ display: 'flex', justifyContent: 'center', padding: '32px 0' }}><Spin /></div>
                ) : (
                    <div className="us-perp-dark-body">
                        {(sortedDarkRows || []).map((row) => (
                            <div className="us-perp-dark-row" key={row.symbol}>
                                <div className="us-perp-dark-name">
                                    <span className="sym">{row.symbol}</span>
                                    <span className="cname">{row.name}</span>
                                </div>
                                <div className="us-perp-dark-cell">
                                    <span className="p">{fmtPrice(row.todayClose)}</span>
                                    <span className={`pct ${pctClass(row.prevPct)}`} style={{ color: pctColor(row.prevPct) }}>{fmtPct(row.prevPct)}</span>
                                </div>
                                <div className="us-perp-dark-cell">
                                    <span className="p">{fmtPrice(row.nightPrice)}</span>
                                    <span className={`pct ${pctClass(row.nightPct)}`} style={{ color: pctColor(row.nightPct) }}>{fmtPct(row.nightPct)}</span>
                                </div>
                                <div className="us-perp-dark-cell">
                                    <span className="p">{fmtPrice(row.indexPrice)}</span>
                                    <span className={`pct ${pctClass(row.perpPct)}`} style={{ color: pctColor(row.perpPct) }}>{fmtPct(row.perpPct)}</span>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </Modal>
        </Card>
    );
};

export default memo(RihanMonitor);
