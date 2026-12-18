// 主升诊断悬浮窗（2026-12-18 用户新增）：
//   右侧悬浮球点击打开弹窗；弹窗左侧 Vditor 富文本编辑器（粘贴 AI 回答后点「保存」按交易日
//   持久化到后端 data/zhusheng_diagnosis_notes.json），右侧提示词 textarea（可编辑，
//   blur 自动保存到后端 data/zhusheng_diagnosis_prompt.json）。
//   标题栏「复制数据」拉取最新数据 + 最新提示词文案组装成 Markdown 复制到剪贴板
//   （用户粘贴到豆包/千问提问）。
//   自动触发：每个交易日 9:35 自动打开弹窗并复制数据到剪贴板（每天仅一次，localStorage 去重；
//   浏览器拦截无手势剪贴板写入时仅提示手动复制）。
//
//   复制数据内容：
//     1. 上证 / 创业板指 / 科创50 指数分时涨幅（/data_center/indexes_tline，与指数叠加分时同源）
//     2. 当前持仓股分时涨幅（/get_stock_position + /get_stocks_tline，昨日拿先手的标的）
//     3. 重点板块（光通信/半导体/MPO/CCL/PCB）实时涨幅分时 + 板块内个股实时涨幅快照
//        （/block_history/today 与 MainFund 板块涨幅 Tab 同源；/block 为成分股实时涨幅）
//     4. 外盘涨跌监控（纳指期货/韩国综合指数/日经225，/rihan_data）+ 美股暗盘全部数据（/us_perp_dark_snapshot）
import { useState, useEffect, useRef } from 'react';
import { Modal, Button, Spin, Typography, Input } from 'antd';
import { DashboardOutlined, CopyOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import Vditor from 'vditor';
import 'vditor/dist/index.css';
import { VDITOR_CDN } from '../../utils/vditorConfig';
import { isTradingDay } from '../../utils/tradingDay';
import toast from '../Toast';
import './index.scss';

const { Text } = Typography;
const { TextArea } = Input;

const INDEX_CODES = [
  { code: 'sh000001', label: '上证指数' },
  { code: 'sz399006', label: '创业板指' },
  { code: 'sh000688', label: '科创50' },
];
// 重点板块涨幅分时取这五个板块（与 MainFund 板块涨幅 Tab 同一数据源 /block_history/today）
const TARGET_BLOCKS = ['光通信', '半导体', 'MPO', 'CCL', 'PCB'];
const OUTSIDE_NAMES = ['纳指期货', '韩国综合指数', '日经225'];

// 提示词默认文案（后端未保存过自定义文案时使用；保存后以后端文案为准，可在弹窗右侧 textarea 中修改）
const DEFAULT_PROMPT = `以下是当日主升的前提条件，请根据上方提供的数据逐条比对，分析当前是否满足「当日主升」的条件；如果不满足，请逐条列举哪些条件不满足，并给出对应的数据依据；最后给出明确结论（当日是否主升日、当前是否允许盘中买入）：
1. 前一日买的先手如果早上因为下跌而卖掉了，那么当日盘中的这种急拉而触发的资金 + 量能阈值，这种情况要非常小心。
2. 10:30 之前的急拉往往有问题，最好不要因为这段时间内的急拉而上当。
3. 光通信和半导体在大涨日不可能一个涨一个跌，如果早上一个涨一个跌，那大概率是拉一个出另外一个，这一天必然不是大涨日。
4. 要观察板块内其他股票的表现，不能只盯着那个涨的最多的股票。比如半导体板块内，如果中科飞测在指数急拉的时候，直线拉升到 5%，但是板块内的其他股票还在 1% - 3% 晃悠，甚至有一些涨幅还是负的，这种就不行。
5. 半导体和光通信的股票在竞价都要是正的，不能有一个负反馈的出现。开盘之后都要直线拉升，不过一个涨一个跌。同板块内的股票竞价 + 开盘的表现也是如此。
6. 周四和周五要尤其谨慎，一般来说大涨日出现在周一到周三的概率高一点。
7. 隔夜美股不能大跌，永续实时涨幅不能大跌，当日的韩国和日本不能大跌，甚至要上涨。
8. 尤其忌讳一点：早上的先手仓位因为开盘之后下跌而卖掉了。结果盘中出现了一次急拉，因为担心害怕踏空（前一日 A，今天有可能是 B），所以早上没有等资金 + 成交量 + 板块内所有个股的涨幅同时出现信号，而提前买入，变成了拿先手。要记住，拿先手只有两种类型：一个是早上开盘之后的冰点反弹，一个是尾盘翘尾的时候买。在盘中买入只有做主升，没有拿先手。因为前一日 A，次日不是 B 就是 D。如果在盘中急拉的时候追高买入，一旦当日博弈失败，那么当日不是 B，就必然是 D，当日就会冲高回落被套住很多，次日再竞价低开往下砸，就会非常被动。`;

const fmtPct = (v, digits = 2) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num >= 0 ? '+' : ''}${num.toFixed(digits)}`;
};

// 分时 minute 字段兼容数字（930 → 09:30）与字符串（"09:30"）两种格式
const fmtMinute = (minute) => {
  if (minute == null) return '--';
  const s = String(minute);
  if (s.includes(':')) return s.padStart(5, '0');
  const num = parseInt(s, 10);
  if (!Number.isFinite(num)) return s;
  const h = Math.floor(num / 100);
  const m = num % 100;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

// 分时点列表转文本：每行 8 个点，紧凑排版便于粘贴到大模型对话框
const chunkSeriesText = (points) => {
  if (!points.length) return '（无数据）';
  const lines = [];
  for (let i = 0; i < points.length; i += 8) {
    lines.push(points.slice(i, i + 8).join(' | '));
  }
  return lines.join('\n');
};

// 分时 line 数组（{minute, change, last_px...}）→ 分钟涨幅序列文本
const formatTlineSeries = (line) => {
  const pts = (line || [])
    .filter(p => p && p.minute != null && p.change != null && Number.isFinite(Number(p.change)))
    .map(p => `${fmtMinute(p.minute)} ${fmtPct(p.change)}`);
  return chunkSeriesText(pts);
};

const copyToClipboard = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    // 非安全上下文兜底：隐藏 textarea + execCommand
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }
};

const FloatingZhuShengDiagnosis = () => {
  const [pos, setPos] = useState({ x: window.innerWidth - 76, y: Math.round(window.innerHeight / 2 - 28 - 112) });
  const dragRef = useRef({ dragging: false, offsetX: 0, offsetY: 0 });
  const containerRef = useRef(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copiedAt, setCopiedAt] = useState(null);
  const [noteLoading, setNoteLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  // 提示词：弹窗右侧 textarea 可编辑，blur 时与后端已保存文案对比、有变更才自动保存
  const [promptText, setPromptText] = useState(DEFAULT_PROMPT);
  const [promptUpdatedAt, setPromptUpdatedAt] = useState(null);
  const [promptSaving, setPromptSaving] = useState(false);
  const savedPromptRef = useRef(DEFAULT_PROMPT);
  const vditorRef = useRef(null);
  const editorRef = useRef(null);

  // 拖拽：仅标题区域可拖动
  useEffect(() => {
    const handleMove = (e) => {
      if (!dragRef.current.dragging || !containerRef.current) return;
      const x = e.clientX - dragRef.current.offsetX;
      const y = e.clientY - dragRef.current.offsetY;
      const newX = Math.max(0, Math.min(x, window.innerWidth - 76));
      const newY = Math.max(0, Math.min(y, window.innerHeight - 90));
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
      }
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, []);

  const handleMouseDown = (e) => {
    dragRef.current = {
      dragging: true,
      offsetX: e.clientX - pos.x,
      offsetY: e.clientY - pos.y,
    };
    document.body.style.userSelect = 'none';
  };

  // 弹窗打开：读取当日笔记 + 初始化富文本编辑器（等弹窗动画完成后再初始化，与项目其它 Vditor 弹窗一致）
  useEffect(() => {
    if (!modalOpen) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      setNoteLoading(true);
      setUpdatedAt(null);
      // 并行读取当日笔记与后端保存的提示词文案（无保存记录时回退默认文案）
      axios.get('/zhusheng_diagnosis/prompt')
        .then(r => {
          if (cancelled) return;
          const content = r.data?.content || DEFAULT_PROMPT;
          setPromptText(content);
          savedPromptRef.current = content;
          setPromptUpdatedAt(r.data?.updatedAt || null);
        })
        .catch(() => {
          if (!cancelled) {
            setPromptText(DEFAULT_PROMPT);
            savedPromptRef.current = DEFAULT_PROMPT;
          }
        });
      axios.get('/zhusheng_diagnosis/note', { params: { date: dayjs().format('YYYY-MM-DD') } })
        .then(r => {
          if (cancelled) return null;
          setUpdatedAt(r.data?.updatedAt || null);
          return r.data?.content || '';
        })
        .then(content => {
          if (cancelled || content == null) return;
          if (editorRef.current) {
            editorRef.current.destroy();
            editorRef.current = null;
          }
          editorRef.current = new Vditor(vditorRef.current, {
            cdn: VDITOR_CDN,
            minHeight: 420,
            value: content,
            cache: { enable: false }, // 内容以后端为准，不启用浏览器本地草稿缓存
            toolbar: [
              'headings', 'bold', 'italic', 'strike', 'line', 'quote',
              'list', 'ordered-list', 'check', 'outdent', 'indent',
              'code', 'inline-code', 'link', 'table',
              'color', 'highlight', 'undo', 'redo', 'fullscreen',
            ],
            after: () => { if (!cancelled) setNoteLoading(false); },
          });
        })
        .catch(() => {
          if (!cancelled) {
            toast.error('获取主升诊断笔记失败');
            setNoteLoading(false);
          }
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (editorRef.current) {
        try { editorRef.current.destroy(); } catch { /* 弹窗卸载后元素已移除，忽略 */ }
        editorRef.current = null;
      }
    };
  }, [modalOpen]);

  const handleSave = () => {
    if (!editorRef.current) return;
    const content = editorRef.current.getValue();
    setSaving(true);
    axios.post('/zhusheng_diagnosis/note', { date: dayjs().format('YYYY-MM-DD'), content })
      .then(r => {
        setUpdatedAt(r.data?.updatedAt || new Date().toISOString());
        toast.success('主升诊断笔记已保存');
      })
      .catch(() => toast.error('保存主升诊断笔记失败'))
      .finally(() => setSaving(false));
  };

  // 提示词失焦自动保存：与后端已保存文案对比，有变更才提交（避免每次 blur 都写盘）
  const handlePromptBlur = () => {
    const current = promptText;
    if (current === savedPromptRef.current) return;
    setPromptSaving(true);
    axios.post('/zhusheng_diagnosis/prompt', { content: current })
      .then(r => {
        savedPromptRef.current = current;
        setPromptUpdatedAt(r.data?.updatedAt || new Date().toISOString());
        toast.success('提示词已自动保存');
      })
      .catch(() => toast.error('提示词保存失败，请重试'))
      .finally(() => setPromptSaving(false));
  };

  // 组装复制文本：数据（Markdown）+ 判断规则与提示词（runCopy 已取到后端最新文案）
  const buildCopyText = ({ indexes, positions, stocksTline, blocks, blockList, rihan, usDark, prompt }) => {
    const now = dayjs().format('YYYY-MM-DD HH:mm:ss');
    const parts = [];

    parts.push(`# 主升诊断数据（采集时间 ${now}）`);

    // 一、指数分时
    const indexParts = INDEX_CODES.map(({ code, label }) => {
      const tline = indexes?.[code];
      if (!tline || tline.__error) return `### ${label}(${code})\n（无数据）`;
      return `### ${label}(${code})\n${formatTlineSeries(tline.line)}`;
    });
    parts.push(`## 一、指数分时涨幅（%，相对昨收，分钟级）\n${indexParts.join('\n\n')}`);

    // 二、持仓股分时
    let positionText;
    if (!positions || positions.length === 0) {
      positionText = '当前无持仓';
    } else {
      positionText = positions.map(p => {
        const tline = stocksTline?.[p.code];
        const meta = [
          `成本 ${p.costPrice ?? '--'}`,
          `买入日期 ${p.buyDate || '--'}`,
          p.buyTime ? `买入时间 ${p.buyTime}` : '',
          `仓位 ${p.weight ?? '--'}%`,
        ].filter(Boolean).join('，');
        return `### ${p.name}(${p.code})：${meta}\n${tline ? formatTlineSeries(tline.line) : '（分时无数据）'}`;
      }).join('\n\n');
    }
    parts.push(`## 二、当前持仓股分时涨幅（%，相对昨收，昨日拿先手的标的）\n${positionText}`);

    // 三、重点板块涨幅分时（与 MainFund 板块涨幅 Tab 同源）+ 板块内个股实时涨幅快照（/block 同源）
    const blockParts = TARGET_BLOCKS.map(label => {
      const key = label.toLowerCase();
      const pts = [];
      (blocks || []).forEach(frame => {
        const row = (frame?.blockData || []).find(b => String(b?.blockName || '').trim().toLowerCase() === key);
        if (row && row.avgChange != null && Number.isFinite(Number(row.avgChange))) {
          pts.push(`${frame.time} ${fmtPct(row.avgChange)}`);
        }
      });
      // 板块内各个股票的当下实时涨幅（只取快照，不带分时），按涨幅从高到低
      const blockRow = (blockList || []).find(b => String(b?.blockName || '').trim().toLowerCase() === key);
      let stockText = '（无数据）';
      if (blockRow && Array.isArray(blockRow.data) && blockRow.data.length) {
        stockText = blockRow.data
          .map(s => `- ${s.name || s.code}(${s.code})：${s.noMarketData ? '无行情数据' : fmtPct(s.change)}`)
          .join('\n');
      }
      return `### ${label}\n分时涨幅：\n${chunkSeriesText(pts)}\n\n板块内个股实时涨幅：\n${stockText}`;
    });
    parts.push(`## 三、重点板块实时涨幅（%，板块成分股平均涨幅分时 + 板块内个股当下实时涨幅快照）\n${blockParts.join('\n\n')}`);

    // 四、外盘涨跌监控
    const rihanText = OUTSIDE_NAMES.map(name => {
      const row = (rihan || []).find(i => i.name === name);
      if (!row) return `- ${name}：无数据`;
      return `- ${name}：现价 ${row.value ?? '--'}，涨幅 ${row.change ?? '--'}`;
    }).join('\n');
    parts.push(`## 四、外盘涨跌监控\n${rihanText}`);

    // 五、美股暗盘（永续）
    const usRows = (usDark?.rows || []);
    const usText = [
      '| 代码 | 名称 | 前一日涨幅% | 夜盘涨幅% | 永续涨幅% |',
      '| --- | --- | --- | --- | --- |',
      ...(usRows.length
        ? usRows.map(r => `| ${r.symbol} | ${r.name || r.symbol} | ${fmtPct(r.prevPct)} | ${fmtPct(r.nightPct)} | ${fmtPct(r.perpPct)} |`)
        : ['| -- | -- | -- | -- | -- |']),
    ].join('\n');
    parts.push(`## 五、美股暗盘（永续）监控（全部标的）\n${usText}`);

    // 六、判断规则与提示词（textarea 最新文案，可编辑）
    parts.push(`## 六、判断规则与提示词\n${(prompt || promptText || '').trim() || '（提示词为空）'}`);

    return parts.join('\n\n');
  };

  // 复制数据：先取后端最新提示词文案 → 并行拉取六类数据源 → 组装 Markdown → 写入剪贴板
  // silent=true（9:35 自动触发）时失败只提示手动复制，不弹错误打断
  const runCopy = async ({ silent = false } = {}) => {
    setCopying(true);
    try {
      // 弹窗未打开时 state 可能还是默认文案，每次复制前先取后端最新提示词（取失败沿用当前文案）
      let prompt = promptText;
      try {
        const pr = await axios.get('/zhusheng_diagnosis/prompt', { timeout: 10000 });
        if (pr.data?.content) {
          prompt = pr.data.content;
          setPromptText(prompt);
          savedPromptRef.current = prompt;
          setPromptUpdatedAt(pr.data?.updatedAt || null);
        }
      } catch (e) {
        console.error('获取最新提示词失败，沿用当前文案:', e);
      }

      const [indexesRes, positionRes, blocksRes, blockListRes, rihanRes, usDarkRes] = await Promise.allSettled([
        axios.post('/data_center/indexes_tline', { codes: INDEX_CODES.map(c => c.code) }, { timeout: 15000 }),
        axios.get('/get_stock_position', { timeout: 15000 }),
        axios.get('/block_history/today', { timeout: 15000 }),
        axios.get('/block', { timeout: 30000 }),
        axios.get('/rihan_data', { timeout: 15000 }),
        axios.get('/us_perp_dark_snapshot', { timeout: 30000 }),
      ]);
      const indexes = indexesRes.status === 'fulfilled' ? indexesRes.value.data?.data : null;

      let positions = positionRes.status === 'fulfilled' ? positionRes.value.data : [];
      if (!Array.isArray(positions)) positions = [];
      // 持仓股分时：批量拉取（失败不影响其余数据段）
      let stocksTline = null;
      const codes = positions.map(p => p.code).filter(Boolean);
      if (codes.length) {
        try {
          const r = await axios.get('/get_stocks_tline', { params: { codes: codes.join(',') }, timeout: 15000 });
          stocksTline = r.data?.data || null;
        } catch (e) {
          console.error('获取持仓股分时失败:', e);
        }
      }

      const blocks = blocksRes.status === 'fulfilled' ? (blocksRes.value.data?.data || []) : [];
      const blockList = blockListRes.status === 'fulfilled' ? (blockListRes.value.data || []) : [];
      const rihan = rihanRes.status === 'fulfilled' ? (rihanRes.value.data || []) : [];
      const usDark = usDarkRes.status === 'fulfilled' ? usDarkRes.value.data : null;

      const text = buildCopyText({ indexes, positions, stocksTline, blocks, blockList, rihan, usDark, prompt });
      await copyToClipboard(text);
      setCopiedAt(new Date());
      if (silent) {
        toast.success('今日 9:35 主升诊断已自动复制数据到剪贴板，可粘贴到豆包/千问提问');
      } else {
        toast.success('主升诊断数据已复制到剪贴板，可粘贴到豆包/千问提问');
      }
    } catch (e) {
      console.error('主升诊断复制数据失败:', e);
      if (silent) {
        toast.warning('9:35 自动复制失败（可能被浏览器拦截），请在主升诊断弹窗中手动点击「复制数据」');
      } else {
        toast.error('复制数据失败，请重试');
      }
    } finally {
      setCopying(false);
    }
  };

  // 自动触发：每个交易日 9:35:00~9:40:00 窗口内自动打开弹窗并复制数据（每天仅一次）
  // 通过 ref 调用最新 runCopy，避免闭包过期；localStorage 记录当日已触发，防止页面刷新重复弹窗
  const runCopyRef = useRef(null);
  runCopyRef.current = runCopy;
  useEffect(() => {
    const AUTO_KEY_PREFIX = 'zhusheng_auto_';
    const check = () => {
      const now = new Date();
      if (!isTradingDay(now)) return;
      const mins = now.getHours() * 60 + now.getMinutes();
      if (mins < 9 * 60 + 35 || mins > 9 * 60 + 40) return;
      const dateStr = dayjs(now).format('YYYYMMDD');
      let done = false;
      try { done = localStorage.getItem(`${AUTO_KEY_PREFIX}${dateStr}`) === '1'; } catch (e) { /* 忽略读取失败 */ }
      if (done) return;
      try { localStorage.setItem(`${AUTO_KEY_PREFIX}${dateStr}`, '1'); } catch (e) { /* 忽略写入失败 */ }
      setModalOpen(true);
      runCopyRef.current?.({ silent: true });
    };
    const timer = setInterval(check, 20 * 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <div
        ref={containerRef}
        className="floating-zhusheng-diagnosis"
        style={{ left: pos.x, top: pos.y }}
      >
        <div className="fzsd-header" onMouseDown={handleMouseDown}>
          <span className="fzsd-header-text">主升诊断</span>
        </div>
        <div className="fzsd-action" onClick={() => setModalOpen(true)}>诊断</div>
      </div>

      <Modal
        title={(
          <span>
            <DashboardOutlined style={{ color: '#d97706', marginRight: 8 }} />
            主升诊断
            {updatedAt && (
              <span style={{ fontSize: 12, color: '#9ca3af', fontWeight: 400, marginLeft: 10 }}>
                上次保存：{new Date(updatedAt).toLocaleString('zh-CN')}
              </span>
            )}
          </span>
        )}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        width={1380}
        style={{ maxWidth: '96vw' }}
        centered
        destroyOnHidden
        footer={[
          <Button key="close" onClick={() => setModalOpen(false)}>关闭</Button>,
          <Button key="save" type="primary" loading={saving} disabled={noteLoading} onClick={handleSave}>保存</Button>,
        ]}
      >
        <div className="fzsd-modal-toolbar">
          <Button
            type="primary"
            ghost
            icon={<CopyOutlined />}
            loading={copying}
            onClick={() => runCopy()}
          >
            复制数据
          </Button>
          <Text type="secondary" style={{ fontSize: 12 }}>
            复制最新数据 + 右侧最新提示词，粘贴到豆包/千问提问，回答粘贴到左侧编辑器保存
            {copiedAt ? `（上次复制 ${copiedAt.toLocaleTimeString('zh-CN')}）` : ''}
          </Text>
        </div>
        <div className="fzsd-editor-layout">
          <div className="fzsd-editor-main">
            <Spin spinning={noteLoading} tip="正在加载当日笔记……">
              <div ref={vditorRef} style={{ minHeight: 480 }} />
            </Spin>
          </div>
          <div className="fzsd-prompt-panel">
            <div className="fzsd-prompt-header">
              <span className="fzsd-prompt-title">提示词</span>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {promptSaving ? '保存中…' : '修改后失焦自动保存'}
                {promptUpdatedAt ? `（上次保存 ${new Date(promptUpdatedAt).toLocaleTimeString('zh-CN')}）` : ''}
              </Text>
            </div>
            <TextArea
              className="fzsd-prompt-textarea"
              value={promptText}
              onChange={e => setPromptText(e.target.value)}
              onBlur={handlePromptBlur}
              spellCheck={false}
            />
          </div>
        </div>
      </Modal>
    </>
  );
};

export default FloatingZhuShengDiagnosis;
