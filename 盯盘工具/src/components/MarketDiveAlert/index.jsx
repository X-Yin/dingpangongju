// 大盘跳水风险 · 全局监控弹窗
// 触发窗口：交易日 10:00 之后（至 15:00 收盘前），每 30s 监测一次最近 5 分钟的变化：
//   · 大盘主力资金累计净流入的 5 分钟增量 ≤ -20 亿（即 5min 内净流出超 20 亿），或
//   · 量能（今日成交额 - 昨日同期成交额）的 5 分钟增量 ≤ -100 亿（即 5min 内量能降低超 100 亿）
// 命中任一条件即弹窗提示：大盘有向下跳水的风险，请及时减仓。
// 数据源：/amount_history（后端每 10s 轮询新浪接口落盘：
//   mainMoney = 主力资金累计净流入（亿）；amountChangeDiff = 今日成交额 − 昨日同期成交额（亿）），
//   5 分钟变化 = 最新累计值 − 约 5 分钟前的累计值，与盯盘页主力资金图表同源同口径。
import { useCallback, useEffect, useState, memo } from 'react';
import axios from 'axios';
import dayjs from 'dayjs';
import { Modal, Button, Tag, Typography } from 'antd';
import { FallOutlined, WarningOutlined } from '@ant-design/icons';
import { isTradingDay } from '../../utils/tradingDay';

const { Text, Paragraph } = Typography;

const POLL_INTERVAL = 30 * 1000;
const MONEY_OUTFLOW_THRESHOLD = -20; // 亿：5min 主力资金净流出阈值
const VOLUME_DROP_THRESHOLD = -100; // 亿：5min 量能（较昨日同期）降低阈值
const WINDOW_MIN = 5; // 监测窗口（分钟）
// 基准点允许的时间偏差：后端 10s 轮询一次，取距最新点 4.5~6.5 分钟的记录作约 5 分钟前基准
const BASELINE_MIN_GAP = WINDOW_MIN - 0.5;
const BASELINE_MAX_GAP = WINDOW_MIN + 1.5;

const RATE_LIMIT_STORAGE_KEY = 'market_dive_alert_rate_limit';
const MAX_POPUPS_PER_DAY = 6; // 全天最多弹出次数
const MIN_POPUP_INTERVAL_MS = 10 * 60 * 1000; // 两次弹出最小间隔（10 分钟）

// 监测窗口：交易日 10:00 ~ 15:00（10 点前开盘初期波动大，不监测）
const isMonitorWindow = () => {
  const now = dayjs();
  if (!isTradingDay(now.toDate())) return false;
  const t = now.hour() * 60 + now.minute();
  return t >= 10 * 60 && t < 15 * 60;
};

// 弹窗频控：全天最多 MAX_POPUPS_PER_DAY 次，两次间隔至少 MIN_POPUP_INTERVAL_MS。
// 记录写入 localStorage（按日期分桶），页面刷新后当日计数不重置。
const canPopup = () => {
  const now = Date.now();
  const today = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
  let times = [];
  try {
    const saved = JSON.parse(localStorage.getItem(RATE_LIMIT_STORAGE_KEY) || 'null');
    if (saved && saved.date === today) times = Array.isArray(saved.times) ? saved.times : [];
  } catch { /* 忽略损坏数据 */ }
  if (times.length >= MAX_POPUPS_PER_DAY) return false;
  const last = times.length ? Number(times[times.length - 1]) : 0;
  if (last && now - last < MIN_POPUP_INTERVAL_MS) return false;
  times.push(now);
  try {
    localStorage.setItem(RATE_LIMIT_STORAGE_KEY, JSON.stringify({ date: today, times }));
  } catch { /* 存储失败时仅限本次会话内生效 */ }
  return true;
};

// "HHmmss" → 分钟数（含秒的小数）
const timeStrToMinutes = (t) => {
  const s = String(t || '');
  return parseInt(s.slice(0, 2), 10) * 60 + parseInt(s.slice(2, 4), 10) + parseInt(s.slice(4, 6) || '0', 10) / 60;
};

// "HHmmss" → "HH:MM:SS"
const formatTimeStr = (t) => {
  const s = String(t || '');
  return `${s.slice(0, 2)}:${s.slice(2, 4)}:${s.slice(4, 6) || '00'}`;
};

const fmtYi = (v, digits = 1) => `${v > 0 ? '+' : ''}${Number(v).toFixed(digits)} 亿`;

// 从 /amount_history 记录（时间升序）中计算最新点相对约 5 分钟前基准点的增量
// records: [["HHmmss", { mainMoney: "123.45", amountChangeDiff: "-873.55" }], ...]
// 返回 null 表示暂无有效基准（如刚开盘不足 5 分钟、午休断档）
const computeFiveMinChange = (records) => {
  if (!Array.isArray(records) || records.length < 2) return null;
  const sorted = [...records].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const latest = sorted[sorted.length - 1];
  const latestMin = timeStrToMinutes(latest[0]);

  let baseline = null;
  for (let i = sorted.length - 2; i >= 0; i--) {
    const delta = latestMin - timeStrToMinutes(sorted[i][0]);
    if (delta >= BASELINE_MIN_GAP && delta <= BASELINE_MAX_GAP) {
      baseline = sorted[i];
      break;
    }
    if (delta > BASELINE_MAX_GAP) break; // 已越过窗口（午休 / 数据断档）
  }
  if (!baseline) return null;

  const moneyChange = (parseFloat(latest[1]?.mainMoney) || 0) - (parseFloat(baseline[1]?.mainMoney) || 0);
  const volumeChange = (parseFloat(latest[1]?.amountChangeDiff) || 0) - (parseFloat(baseline[1]?.amountChangeDiff) || 0);
  return {
    moneyChange,
    volumeChange,
    fromTime: formatTimeStr(baseline[0]),
    toTime: formatTimeStr(latest[0]),
  };
};

const MarketDiveAlert = () => {
  const [visible, setVisible] = useState(false);
  const [trigger, setTrigger] = useState(null);

  // 实盘监测：交易日 10:00 后每 30s 拉取主力资金/量能分时记录，计算 5 分钟增量
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      if (cancelled || visible || !isMonitorWindow()) return;
      try {
        const res = await axios.get('/amount_history');
        const change = computeFiveMinChange(res.data);
        if (!change) return;
        const hitMoney = change.moneyChange <= MONEY_OUTFLOW_THRESHOLD;
        const hitVolume = change.volumeChange <= VOLUME_DROP_THRESHOLD;
        if ((hitMoney || hitVolume) && canPopup()) {
          setTrigger({ ...change, hitMoney, hitVolume, manual: false, time: dayjs().format('HH:mm:ss') });
          setVisible(true);
        }
      } catch (err) {
        console.error('大盘跳水监测拉取 amount_history 失败:', err.message);
      }
    };
    check();
    const timer = setInterval(check, POLL_INTERVAL);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [visible]);

  // Debug 面板手动触发（/components/DebugPanel 中 dispatch 该事件），直接弹出调试弹窗
  useEffect(() => {
    const onTest = () => {
      setTrigger({
        moneyChange: -26.35,
        volumeChange: -138.2,
        fromTime: dayjs().subtract(WINDOW_MIN, 'minute').format('HH:mm:ss'),
        toTime: dayjs().format('HH:mm:ss'),
        hitMoney: true,
        hitVolume: true,
        manual: true,
        time: dayjs().format('HH:mm:ss'),
      });
      setVisible(true);
    };
    window.addEventListener('market-dive-alert-test', onTest);
    return () => window.removeEventListener('market-dive-alert-test', onTest);
  }, []);

  const close = useCallback(() => setVisible(false), []);

  const hitAny = trigger && (trigger.hitMoney || trigger.hitVolume);

  return (
    <Modal
      open={visible}
      onCancel={close}
      width={620}
      centered
      footer={[
        <Button key="ok" type="primary" danger onClick={close}>我知道了，立即减仓</Button>,
      ]}
      title={(
        <span>
          <WarningOutlined style={{ color: '#dc2626', marginRight: 8 }} />
          大盘跳水风险预警
        </span>
      )}
    >
      {trigger && (
        <div style={{
          background: 'linear-gradient(135deg, #fef2f2, #fff7ed)',
          border: '1px solid #fecaca',
          borderRadius: 12,
          padding: '14px 16px',
          marginBottom: 14,
        }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 13, color: '#7f1d1d', alignItems: 'center' }}>
            <span>
              <FallOutlined style={{ marginRight: 4 }} />
              监测窗口 <b>{trigger.fromTime} → {trigger.toTime}</b>（5 分钟）
            </span>
            {trigger.manual && <Tag color="orange">调试触发</Tag>}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 14, marginTop: 10, fontWeight: 600 }}>
            <span style={{ color: trigger.hitMoney ? '#dc2626' : '#64748b' }}>
              资金 5min 变化 <b>{fmtYi(trigger.moneyChange)}</b>
              {trigger.hitMoney ? `（净流出超 ${Math.abs(MONEY_OUTFLOW_THRESHOLD)} 亿）` : `（未达 ${Math.abs(MONEY_OUTFLOW_THRESHOLD)} 亿阈值）`}
            </span>
            <span style={{ color: trigger.hitVolume ? '#dc2626' : '#64748b' }}>
              量能 5min 变化 <b>{fmtYi(trigger.volumeChange)}</b>
              {trigger.hitVolume ? `（降低超 ${Math.abs(VOLUME_DROP_THRESHOLD)} 亿）` : `（未达 ${Math.abs(VOLUME_DROP_THRESHOLD)} 亿阈值）`}
            </span>
          </div>
        </div>
      )}

      {hitAny && (
        <div style={{
          background: '#fff1f0',
          border: '1px solid #ffa39e',
          borderRadius: 10,
          padding: '12px 14px',
          marginBottom: 12,
        }}>
          <Paragraph style={{ marginBottom: 8, fontSize: 14, fontWeight: 600, color: '#cf1322' }}>
            当前 5 分钟内
            {trigger.hitMoney && <>资金净流出 <b>{Math.abs(trigger.moneyChange).toFixed(1)} 亿</b></>}
            {trigger.hitMoney && trigger.hitVolume && '、'}
            {trigger.hitVolume && <>量能降低 <b>{Math.abs(trigger.volumeChange).toFixed(1)} 亿</b></>}
            ，大盘有向下跳水的风险，请及时减仓。
          </Paragraph>
          <Paragraph style={{ marginBottom: 0, fontSize: 13, color: '#7f1d1d' }}>
            一般来说，当下时间到尾盘可能跳水四五个点；但如果等大盘最后半小时 V 起来，最多一般只能 V 起来两三个点，
            所以还是现在立刻减仓比较划算。
          </Paragraph>
        </div>
      )}

      <Text type="secondary" style={{ fontSize: 12 }}>
        监测口径：主力资金为大盘累计净流入的 5 分钟增量（阈值 {Math.abs(MONEY_OUTFLOW_THRESHOLD)} 亿）；
        量能为今日成交额较昨日同期差值的 5 分钟增量（阈值 {Math.abs(VOLUME_DROP_THRESHOLD)} 亿）。
        仅交易日 10:00 后监测，全天最多弹 {MAX_POPUPS_PER_DAY} 次、间隔至少 10 分钟。
      </Text>
    </Modal>
  );
};

export default memo(MarketDiveAlert);
