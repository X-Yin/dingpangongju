// 盘中反思弹窗：交易日的交易时间内每隔 20 分钟弹出一次全局弹窗
// 4 个固定问题，每个问题下方有输入框，答案保存到后端（按 日期 + 时段 存储）
// 触发规则：交易日 9:30-11:30 / 13:00-15:00，每 20 分钟整点边界（:00/:20/:40）触发一次，
// 同一时段当日只弹一次（localStorage 去重），页面打开时若已处于某时段内会补弹当前时段。
import { useEffect, useRef, useState, memo } from 'react';
import { Modal, Button, Input } from 'antd';
import { FormOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import axios from 'axios';
import { isTradingDay } from '../../utils/tradingDay';
import toast from '../Toast';
import './index.scss';

// 4 个固定问题：fields 内每个 key 与后端 answers 字段一一对应，label 有值时在输入框上方展示
const REFLECTION_QUESTIONS = [
  {
    text: '1. 主线是什么，支线是什么（所有仓位尽可能朝着主线靠拢，不要管支线）',
    fields: [
      { key: 'mainline', label: '主线' },
      { key: 'subline', label: '支线' },
    ],
  },
  {
    text: '2. 今天属于情绪周期的什么节点？',
    chips: ['A', 'B', 'C', 'D'],
    fields: [{ key: 'cycleStage' }],
  },
  { text: '3. 今天的仓位是否符合 1/2 仓位轮换交替打入？', fields: [{ key: 'positionCheck' }] },
  { text: '4. 今天有没有性急的操作？', fields: [{ key: 'impulseOps' }] },
];

const ANSWER_KEYS = REFLECTION_QUESTIONS.flatMap(q => q.fields.map(f => f.key));
const emptyAnswers = () => ANSWER_KEYS.reduce((acc, k) => ({ ...acc, [k]: '' }), {});

// 是否处于交易时段（9:30-11:30 / 13:00-15:00），返回 true/false
const isInTradingSession = (d) => {
  const t = d.hour() * 60 + d.minute();
  return (t >= 570 && t < 690) || (t >= 780 && t < 900);
};

// 当前时段的 20 分钟边界（向下取整）：如 10:34 → '10:20'
// 仅返回交易时段内的边界（上午 9:40~11:20，下午 13:00~14:40），否则返回 null
const currentSlotTime = (d) => {
  const minutes = d.hour() * 60 + d.minute();
  const boundary = minutes - (minutes % 20);
  const inMorning = boundary >= 570 && boundary < 690;
  const inAfternoon = boundary >= 780 && boundary < 900;
  if (!inMorning && !inAfternoon) return null;
  return `${String(Math.floor(boundary / 60)).padStart(2, '0')}:${String(boundary % 60).padStart(2, '0')}`;
};

// 当日去重键：日期 + 时段，同一时段只弹一次
const shownKey = (dateStr, time) => `trading_reflection_shown_${dateStr}_${time}`;
const hasShown = (dateStr, time) => {
  try { return localStorage.getItem(shownKey(dateStr, time)) === '1'; } catch { return false; }
};
const markShown = (dateStr, time) => {
  try { localStorage.setItem(shownKey(dateStr, time), '1'); } catch { /* 忽略写入失败 */ }
};

// 外部手动打开事件：window.dispatchEvent(new CustomEvent(TRADING_REFLECTION_OPEN))
// detail.time 可指定时段（默认取当前交易时段边界，非交易时段显示「手动」）
export const TRADING_REFLECTION_OPEN = 'trading_reflection_open';

const TradingReflectionModal = () => {
  const [visible, setVisible] = useState(false);
  const [slotTime, setSlotTime] = useState('');
  const [answers, setAnswers] = useState(emptyAnswers);
  const [saving, setSaving] = useState(false);
  const slotTimeRef = useRef('');

  // 打开时预填答案：优先取当前时段已有的保存记录，否则取当天最近一条记录，实现「上一次的内容不清空」
  // 拉取失败或当天无任何记录时保留当前输入内容，不重置
  const loadAnswers = async (time) => {
    try {
      const res = await axios.get('/fupan/trading_reflections', {
        params: { date: dayjs().format('YYYYMMDD') },
      });
      const records = res.data?.data?.records || [];
      const own = records.find(r => r.time === time);
      const latest = records.length ? records[records.length - 1] : null;
      const source = own || latest;
      if (source?.answers) {
        setAnswers({ ...emptyAnswers(), ...source.answers });
      }
    } catch {
      /* 失败时保留当前内容 */
    }
  };

  const openModal = (time) => {
    slotTimeRef.current = time;
    setSlotTime(time);
    setVisible(true);
    loadAnswers(time);
  };

  useEffect(() => {
    let timer = null;
    let cancelled = false;

    // 每 30s 轮询一次：进入新的 20 分钟边界时段且未弹过 → 弹窗
    // 挂载时立即检查一次，覆盖「页面打开时已处于某时段内」的补弹场景
    const check = () => {
      if (cancelled) return;
      const now = dayjs();
      if (!isTradingDay(now)) return;
      if (!isInTradingSession(now)) return;
      const slot = currentSlotTime(now);
      if (!slot) return;
      if (hasShown(now.format('YYYYMMDD'), slot)) return;
      markShown(now.format('YYYYMMDD'), slot);
      openModal(slot);
    };

    check();
    timer = setInterval(check, 30 * 1000);

    // 外部手动打开（如全局分析弹窗的「核心提问」按钮）
    const onExternalOpen = (e) => {
      const now = dayjs();
      const slot = e?.detail?.time || currentSlotTime(now) || '手动';
      // 手动打开的若是当前自动触发时段，标记已弹，避免答完后定时器又弹一次
      if (!e?.detail?.time && slot !== '手动') markShown(now.format('YYYYMMDD'), slot);
      openModal(slot);
    };
    window.addEventListener(TRADING_REFLECTION_OPEN, onExternalOpen);

    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener(TRADING_REFLECTION_OPEN, onExternalOpen);
    };
  }, []);

  const handleAnswerChange = (key, value) => {
    setAnswers((prev) => ({ ...prev, [key]: value }));
  };

  const handleChipClick = (fieldKey, chip) => {
    setAnswers((prev) => ({ ...prev, [fieldKey]: prev[fieldKey] === chip ? '' : chip }));
  };

  // 一键清空所有问题的输入内容（不删除后端已保存的历史记录）
  const handleClear = () => {
    setAnswers(emptyAnswers());
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await axios.post('/fupan/trading_reflections', {
        date: dayjs().format('YYYYMMDD'),
        time: slotTimeRef.current,
        answers,
      });
      if (res.data?.success) {
        toast.success('反思答案已保存');
        setVisible(false);
      } else {
        toast.error(res.data?.message || '保存失败');
      }
    } catch (err) {
      toast.error('保存失败: ' + (err.response?.data?.message || err.message));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={(
        <span>
          <FormOutlined style={{ color: '#2563eb', marginRight: 8 }} />
          盘中反思 · {slotTime}
        </span>
      )}
      open={visible}
      onCancel={() => setVisible(false)}
      width={680}
      centered
      className="trading-reflection-modal"
      footer={[
        <Button key="clear" danger onClick={handleClear}>清空</Button>,
        <Button key="cancel" onClick={() => setVisible(false)}>稍后再答</Button>,
        <Button key="save" type="primary" loading={saving} onClick={handleSave}>保存答案</Button>,
      ]}
    >
      {REFLECTION_QUESTIONS.map((q) => (
        <div key={q.text} className="trm-question-block">
          <div className="trm-question-text">{q.text}</div>
          {q.chips && (
            <div className="trm-chip-row">
              {q.chips.map((chip) => (
                <span
                  key={chip}
                  className={`trm-chip${answers[q.fields[0].key] === chip ? ' trm-chip--active' : ''}`}
                  onClick={() => handleChipClick(q.fields[0].key, chip)}
                >
                  {chip}
                </span>
              ))}
            </div>
          )}
          {q.fields.map((field) => (
            <div key={field.key} className="trm-field">
              {field.label && <div className="trm-field-label">{field.label}</div>}
              <Input.TextArea
                value={answers[field.key]}
                onChange={(e) => handleAnswerChange(field.key, e.target.value)}
                placeholder="输入你的思考…"
                autoSize={{ minRows: 2, maxRows: 5 }}
              />
            </div>
          ))}
        </div>
      ))}
    </Modal>
  );
};

export default memo(TradingReflectionModal);
