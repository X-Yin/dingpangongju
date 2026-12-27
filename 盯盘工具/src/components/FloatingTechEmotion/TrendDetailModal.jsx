import { useEffect, useState } from 'react';
import { Modal, Spin, Empty, Tag } from 'antd';
import axios from 'axios';
import StockKLine from '../StockKLine';
import StockTimeLine from '../StockTimeLine';

// YYYYMMDD → 'YYYY-MM-DD'（K 线图 time 轴格式）
const fmtDate = (d) => {
    const s = String(d || '');
    return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
};

const INDEX_KEYS = ['cb', 'kc'];

/**
 * 情绪预判「参考日」详情弹窗：
 * 上半部分：创业板 / 科创板当日分时图（两列）；
 * 下半部分：创业板 / 科创板日 K 线（两列），参考日单独标注。
 */
const TrendDetailModal = ({ open, date, onClose }) => {
    const [detail, setDetail] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    useEffect(() => {
        if (!open || !date) return undefined;
        let cancelled = false;
        setLoading(true);
        setError(null);
        setDetail(null);
        axios.get('/tech_emotion_predict_day', { params: { date } })
            .then((res) => { if (!cancelled) setDetail(res.data); })
            .catch((err) => { if (!cancelled) setError(err?.response?.data?.message || '获取参考日行情失败'); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [open, date]);

    const markTime = fmtDate(date);
    const markers = markTime
        ? [{ time: markTime, position: 'aboveBar', color: '#fa541c', shape: 'circle', text: '参考日' }]
        : [];

    const title = (
        <div className="ftd-title">
            <span>{markTime ? `${markTime} 参考日复盘` : '参考日复盘'}</span>
            {detail && <span className="ftd-title-sub">{detail.pattern || '形态未知'}</span>}
            {detail && (
                <Tag color={detail.emotion >= 0 ? 'error' : 'success'} borderless>
                    {`科技情绪 ${detail.emotion}`}
                </Tag>
            )}
        </div>
    );

    return (
        <Modal
            title={title}
            open={open}
            onCancel={onClose}
            footer={null}
            width={1240}
            centered
            destroyOnHidden
            zIndex={1100}
            styles={{ body: { maxHeight: '82vh', overflowY: 'auto', padding: '8px 20px 20px' } }}
        >
            {loading && (
                <div className="ftd-loading">
                    <Spin tip="正在加载参考日行情…" />
                </div>
            )}
            {!loading && error && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={error} />}
            {!loading && detail && (
                <>
                    <div className="ftd-row">
                        {INDEX_KEYS.map((key) => {
                            const idx = detail.indices?.[key];
                            if (!idx) return null;
                            const points = Array.isArray(idx.intraday) ? idx.intraday : [];
                            const last = points[points.length - 1];
                            const change = last ? last.change : null;
                            return (
                                <div className="ftd-card" key={`tline-${key}`}>
                                    <div className="ftd-card-head">
                                        <span className="ftd-card-title">{idx.name}</span>
                                        <span className="ftd-card-sub">当日分时</span>
                                        {change !== null && (
                                            <span className={`ftd-card-change ${change >= 0 ? 'positive' : 'negative'}`}>
                                                {`${change > 0 ? '+' : ''}${Number(change).toFixed(2)}%`}
                                            </span>
                                        )}
                                    </div>
                                    {points.length > 0 ? (
                                        <StockTimeLine data={points} height={220} />
                                    ) : (
                                        <div className="ftd-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无该日分时数据" /></div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    <div className="ftd-row">
                        {INDEX_KEYS.map((key) => {
                            const idx = detail.indices?.[key];
                            if (!idx) return null;
                            const kline = Array.isArray(idx.kline) ? idx.kline : [];
                            return (
                                <div className="ftd-card" key={`kline-${key}`}>
                                    <div className="ftd-card-head">
                                        <span className="ftd-card-title">{idx.name}</span>
                                        <span className="ftd-card-sub">日 K 线（近 {kline.length} 日）</span>
                                        <span className="ftd-card-mark">● 参考日</span>
                                    </div>
                                    {kline.length > 0 ? (
                                        <StockKLine data={kline} height={300} tradeMarkers={markers} />
                                    ) : (
                                        <div className="ftd-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无该日K线数据" /></div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </>
            )}
        </Modal>
    );
};

export default TrendDetailModal;
