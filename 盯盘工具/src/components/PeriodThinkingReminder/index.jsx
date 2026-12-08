// 周期思考提醒：每个交易日固定时间（默认 14:30）弹出全局弹窗
// 内容两块纯文字：
//   一、当下情绪周期所处阶段：拉升 → 分歧（冲高回落，高开低走，大幅度低开）→ 退潮 → 震荡
//   二、是否需要在某个板块拿先手迂回绕后，提前预测下次拉升的主线板块
// 弹出时间可在 Debug 面板修改（存 localStorage），每个交易日同一时间只弹一次。
import { useEffect, useRef, useState, memo } from 'react';
import { Modal, Button } from 'antd';
import { CompassOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { isTradingDay, getNextTradingDay } from '../../utils/tradingDay';
import {
  PERIOD_THINKING_TIME_CHANGED, PERIOD_THINKING_TEST, readPeriodThinkingTime,
} from '../../utils/periodThinking';
import './index.scss';

// 当日去重键：日期 + 时间，修改时间后当天可重新弹出
const shownKey = (time) => `period_thinking_reminder_shown_${dayjs().format('YYYY-MM-DD')}_${time}`;
const hasShown = (time) => {
  try { return localStorage.getItem(shownKey(time)) === '1'; } catch { return false; }
};
const markShown = (time) => {
  try { localStorage.setItem(shownKey(time), '1'); } catch { /* 忽略写入失败 */ }
};

const PERIOD_STAGES = [
  { key: 'rise', label: '拉升' },
  { key: 'diverge', label: '分歧' },
  { key: 'ebb', label: '退潮' },
  { key: 'range', label: '震荡' },
];

const PeriodThinkingReminder = () => {
  const [visible, setVisible] = useState(false);
  const [popTime, setPopTime] = useState(readPeriodThinkingTime);
  const timerRef = useRef(null);

  useEffect(() => {
    let cancelled = false;

    const fire = (time) => {
      markShown(time);
      setPopTime(time);
      setVisible(true);
    };

    // allowCatchUp：首次挂载时若当日已过设定时间（未到 15:00 且当日未弹过）补弹一次
    const scheduleNext = (allowCatchUp = false) => {
      if (cancelled) return;
      if (timerRef.current) clearTimeout(timerRef.current);

      const time = readPeriodThinkingTime();
      const [hh, mm] = time.split(':').map(Number);
      const now = dayjs();

      // 非交易日 → 直接排到下一个交易日的设定时间
      if (!isTradingDay(now)) {
        const target = getNextTradingDay(now).hour(hh).minute(mm).second(0).millisecond(0);
        timerRef.current = setTimeout(scheduleNext, target.diff(now));
        return;
      }

      const target = now.hour(hh).minute(mm).second(0).millisecond(0);
      if (now.isBefore(target)) {
        timerRef.current = setTimeout(() => {
          if (cancelled) return;
          fire(time);
          scheduleNext();
        }, target.diff(now));
        return;
      }

      if (allowCatchUp && !hasShown(time) && now.hour() < 15) fire(time);

      const nextTarget = getNextTradingDay(now).hour(hh).minute(mm).second(0).millisecond(0);
      timerRef.current = setTimeout(scheduleNext, nextTarget.diff(now));
    };

    scheduleNext(true);

    // Debug 面板修改时间后重排调度（不补弹，避免改时间的瞬间弹出）
    const onTimeChanged = () => scheduleNext(false);
    // Debug 面板「立即弹出」：只弹窗，不影响当日调度
    const onTest = () => {
      setPopTime(readPeriodThinkingTime());
      setVisible(true);
    };
    window.addEventListener(PERIOD_THINKING_TIME_CHANGED, onTimeChanged);
    window.addEventListener(PERIOD_THINKING_TEST, onTest);

    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      window.removeEventListener(PERIOD_THINKING_TIME_CHANGED, onTimeChanged);
      window.removeEventListener(PERIOD_THINKING_TEST, onTest);
    };
  }, []);

  return (
    <Modal
      title={(
        <span>
          <CompassOutlined style={{ color: '#7c3aed', marginRight: 8 }} />
          周期思考 · {popTime}
        </span>
      )}
      open={visible}
      onCancel={() => setVisible(false)}
      width={720}
      centered
      className="period-thinking-modal"
      footer={[
        <Button key="ok" type="primary" onClick={() => setVisible(false)}>开始思考</Button>,
      ]}
    >
      <div className="ptr-block">
        <div className="ptr-title">
          <span className="ptr-index">一</span>
          思考当下周期
        </div>
        <div className="ptr-cycle">
          {PERIOD_STAGES.map((stage, idx) => (
            <span key={stage.key} className="ptr-cycle-item">
              <span className={`ptr-stage ptr-stage--${stage.key}`}>{stage.label}</span>
              {idx < PERIOD_STAGES.length - 1 && <span className="ptr-arrow">→</span>}
            </span>
          ))}
        </div>
        <div className="ptr-text">分歧：冲高回落，高开低走，大幅度低开</div>
      </div>

      <div className="ptr-block">
        <div className="ptr-title">
          <span className="ptr-index">二</span>
          是否需要在某个板块拿先手迂回绕后？
        </div>
        <div className="ptr-text">
          提前预测下次拉升的时候市场领涨的主线板块。
        </div>
        <div className="ptr-text ptr-text--warn">
          注意：如果仍然是上一次拉升的主线，需要考虑是否面临异动压制或者涨幅透支，
          又或者是下跌期领涨、上涨的时候可能补跌的情况。
        </div>
      </div>
    </Modal>
  );
};

export default memo(PeriodThinkingReminder);
