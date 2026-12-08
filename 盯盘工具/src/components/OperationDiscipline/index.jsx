import { useEffect, useMemo, useRef, useState, memo } from 'react';
import { AutoComplete, Empty } from 'antd';
import {
  SafetyCertificateOutlined,
  NodeIndexOutlined,
  OrderedListOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import mermaid from 'mermaid';
import './index.scss';

// 情绪周期全流程图
const FLOWCHART = `flowchart TD
    START[开始：读取科技情绪指数 + 盘面形态]

    %% A 独立支线：指数 ≥ -20，判定震荡修复候选，区分标准A / 假A真D
    START -->|指数 ≥ -20| LINE_A[A 震荡修复支线]
    LINE_A --> A_POST{午后盘面校验}
    A_POST -->|午盘深V、无加速跳水，收盘指数 ≥ -30| A_STD[标准 A 震荡修复期]
    A_STD --> A_MOR{早盘：冰点反弹率先冲击5% 是否触发？}
    A_MOR -->|触发| A_ICE[使用剩余半仓买入标的]
    A_MOR -->|未触发| A_NOICE[早盘不新开仓]
    A_ICE & A_NOICE --> A_V_CHECK{盘中V型判断}
    A_V_CHECK -->|中午V且放量| A_VOL_BUY[中午低吸拿先手]
    A_V_CHECK -->|中午V但缩量| A_WAIT1[不追午盘V，等待尾盘]
    A_V_CHECK -->|中午无V| A_LATE_V{尾盘半小时是否出现V？}
    A_LATE_V -->|是| A_1430[14:30 附近低吸拿先手]
    A_LATE_V -->|否 / V不放量| A_1457[等到14:57 低吸]

    A_POST -->|午后加速跳水 或 收盘指数＜-30| A_FAKE_D[假 A 真 D]
    A_FAKE_D --> A_NEXT_DAY[次日A早盘冲高/高开低走，清仓被套标的，再正常执行A拿先手流程]


    %% B 独立支线：指数 ≥ -10，候选全面高潮，区分真B / 假B真A / 假B真D
    START -->|指数 ≥ -10| LINE_B[B 全面高潮支线]
    LINE_B --> B_CONFIRM{放量共振主线合力确认？}
    B_CONFIRM -->|确认高潮，真B| B_STD[标准 B 全面高潮期]
    B_STD --> B_MOR[早盘最多加半仓；观察领涨标的是否为前日先手x、y]
    B_MOR --> B_XY{领涨是 x,y？}
    B_XY -->|是| B_HOLD[继续持有 x,y，放量确认后加仓]
    B_XY -->|否，主线切换 m、n| B_SWITCH[x,y暂不卖出，m、n各加1/4仓位]
    B_HOLD & B_SWITCH --> B_OK[确认B高潮，后续进入分化C]

    B_CONFIRM -->|冲高回落缩量，走震荡修复| B_FAKE_A[假 B 真 A]
    B_FAKE_A --> B_SELL_PRE[当日卖出前一日先手仓位，仅被套早盘半仓]
    B_SELL_PRE --> B_AUC_NEXT{次日竞价判定}
    B_AUC_NEXT -->|高开+温和放量| B_PRE_GO[视为提前先手，正常AB配合博弈B]
    B_AUC_NEXT -->|大低开| B_PRE_CLEAR[9:50反抽直接清仓]

    B_CONFIRM -->|冲高回落缩量，持续杀跌| B_FAKE_D[假 B 真 D]
    B_FAKE_D --> B_SELL_PRE2[风险出现优先卖出前一日先手仓位，仅被套早盘半仓]
    B_SELL_PRE2 --> B_NEXT_A[下一阶段预期A，次日9:50反抽清前日被套半仓，剩余半仓执行A拿先手流程]

    %% C 独立支线：-30 ≤ 指数 ＜ -10，分化上涨
    START -->|-30 ≤ 指数 ＜ -10| LINE_C[C 分化上涨支线]
    LINE_C --> C_B_QUALITY{前一日B高潮质量校验}
    C_B_QUALITY -->|行情好：B日放量+大量涨停| C_GOOD[行情好：支线切换主线龙头，早盘上限半仓，第二买点扩大收益]
    C_B_QUALITY -->|行情偏弱| C_BAD[行情差：只有卖点，不新开仓，择机卖出离场]

    %% D 独立支线：指数 ＜ -30，全面退潮
    START -->|指数 ＜ -30| LINE_D[D 全面退潮支线]
    LINE_D --> D_OPEN{开盘形态}
    D_OPEN -->|大低开| D_1[持仓：10点前冲高即卖；无仓看戏]
    D_OPEN -->|小低开| D_2[持仓：开盘即卖；无仓看戏]`;

// 次日操作标准规范：固定标准选项 + 对应的标准操作步骤
const STANDARDS = [
  {
    key: 'A',
    label: '震荡修复期',
    badge: 'A',
    tone: 'blue',
    highlight: ['LINE_A', 'A_POST', 'A_STD', 'A_MOR', 'A_ICE', 'A_NOICE', 'A_V_CHECK', 'A_VOL_BUY', 'A_WAIT1', 'A_LATE_V', 'A_1430', 'A_1457'],
    summary: '收盘前先手建仓，次日进入阶段判定。',
    steps: [
      {
        title: '收盘前先手建仓',
        subs: ['x 建仓 1/4', 'y 建仓 1/4'],
      },
      {
        title: 'A 收盘持有 x、y',
        subs: ['收盘后不再加仓，保留先手仓位'],
      },
      {
        title: '次日进入判定：次日是 B？',
        subs: [
          '是，确认全面高潮 B → 走「全面高潮期」流程',
          '假 B 真 A → 走「假 B 真 A」流程',
          '假 B 真 D → 走「假 B 真 D」流程',
        ],
      },
    ],
  },
  {
    key: 'B',
    label: '全面高潮期',
    badge: 'B',
    tone: 'gold',
    highlight: ['LINE_B', 'B_CONFIRM', 'B_STD', 'B_MOR', 'B_XY', 'B_HOLD', 'B_SWITCH', 'B_OK'],
    summary: '早盘先加半仓，放量确认真 B 后确认高潮。',
    steps: [
      {
        title: '早盘先加半仓，观察领涨是否为 x/y',
        subs: [
          '领涨是 x/y → 继续持有 x、y，放量确认后加仓',
          '领涨不是 x/y（主线换成 m、n）→ x、y 暂不卖出，加仓 m、n 各 1/4',
        ],
      },
      {
        title: '放量确认是真 B',
        subs: ['确认 B 高潮'],
      },
      {
        title: '判定是否进入分化 C',
        subs: [
          '行情好：B 放量 + 大量涨停 → 走「分化上涨期·行情好」',
          '行情不好 → 走「分化上涨期·行情差」',
        ],
      },
    ],
  },
  {
    key: 'C',
    label: '分化上涨期',
    badge: 'C',
    tone: 'green',
    highlight: ['LINE_C', 'C_B_QUALITY', 'C_GOOD', 'C_BAD'],
    summary: '行情好看第二买点，行情差只有卖点。',
    steps: [
      {
        title: '行情好：B 放量 + 大量涨停',
        subs: [
          '最多半仓',
          '切换主线龙头，可追高',
          '第二买点，扩大收益',
        ],
      },
      {
        title: '行情不好',
        subs: ['只有卖点，无买点', '择机卖出离场'],
      },
      {
        title: '随后进入全面退潮期 D',
        subs: ['按「全面退潮期」流程执行'],
      },
    ],
  },
  {
    key: 'D',
    label: '全面退潮期',
    badge: 'D',
    tone: 'red',
    highlight: ['LINE_D', 'D_OPEN', 'D_1', 'D_2'],
    summary: '有持仓卖出，无仓看戏。',
    steps: [
      {
        title: '大低开：冲高是卖点',
        subs: ['不追反抽，冲高即兑现'],
      },
      {
        title: '小低开：开盘即卖',
        subs: ['不做任何幻想，开盘直接离场'],
      },
      {
        title: '有持仓卖出，无仓看戏',
        subs: ['空仓等待下一轮冰点先手机会'],
      },
    ],
  },
  {
    key: 'FA',
    label: '假 B 真 A',
    badge: 'A',
    tone: 'purple',
    highlight: ['B_FAKE_A', 'B_SELL_PRE', 'B_AUC_NEXT', 'B_PRE_GO', 'B_PRE_CLEAR'],
    summary: '早盘半仓被套，次日竞价二选一。',
    steps: [
      {
        title: '早盘半仓被套',
        subs: ['不补仓、不摊平成本，等待次日竞价判定'],
      },
      {
        title: '次日竞价判定（连续两天 A，次日二选一）',
        subs: [
          '高开 + 温和放量 → 预期 B：视为提前先手，按 AB 流程正常做',
          '大低开 → 预期 D：9:50 反抽直接清仓',
        ],
      },
    ],
  },
  {
    key: 'FAD',
    label: '假 A 真 D',
    badge: 'D',
    tone: 'orange',
    highlight: ['A_FAKE_D', 'A_NEXT_DAY'],
    summary: '午后加速跳水或收盘指数过弱，A 支线失败转退潮。',
    steps: [
      {
        title: '触发条件：假 A 真 D',
        subs: [
          '午后加速跳水，或收盘科技情绪指数＜-30',
          'A 支线（震荡修复）判定失败，实际走向 D 全面退潮',
        ],
      },
      {
        title: '次日处理：清仓被套标的',
        subs: [
          '次日A早盘冲高 / 高开低走时，清仓被套标的',
          '清仓后再正常执行 A 的拿先手流程',
        ],
      },
    ],
  },
  {
    key: 'FD',
    label: '假 B 真 D',
    badge: 'D',
    tone: 'cyan',
    highlight: [
      'B_FAKE_D',
      'B_SELL_PRE2',
      'B_NEXT_A',
    ],
    summary: '前日早盘半仓被套，下一阶段预期 A。',
    steps: [
      {
        title: '前日早盘半仓被套，下一阶段预期 A',
        subs: ['保持剩余半仓现金，等待开盘信号'],
      },
      {
        title: '开盘判定：冰点反弹 - 率先冲击 5% 触发？',
        subs: [
          '是 → 剩余半仓买入该标的；9:50 清前日追高半仓；当日尾盘不再低吸',
          '否 → 9:50 反抽，清前日追高半仓',
        ],
      },
      {
        title: '中午是否出现 V 型？',
        subs: [
          '中午有 V 且放量 → 中午低吸拿先手',
          '中午有 V 但缩量 → 不追，放弃中午 V，等待尾盘低吸',
          '中午无 V → 进入尾盘判定',
        ],
      },
      {
        title: '尾盘最后半小时是否 V？',
        subs: [
          '是 → 14:30 附近低吸拿先手',
          '否 / V 不放量 → 等到 14:57 再低吸',
        ],
      },
    ],
  },
];

const SUB_INDEX = 'abcdefghijklmnopqrstuvwxyz';
const DEFAULT_ZOOM = 0.4;
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 1.6;
const ZOOM_STEP = 0.1;

const OperationDiscipline = () => {
  const [keyword, setKeyword] = useState('');
  const [selectedKey, setSelectedKey] = useState(STANDARDS[0].key);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const graphRef = useRef(null);

  const current = useMemo(
    () => STANDARDS.find((item) => item.key === selectedKey) || null,
    [selectedKey]
  );

  const options = useMemo(
    () =>
      STANDARDS.map((item) => ({
        value: item.label,
        label: (
          <div className="od-option">
            <span className={`od-badge od-badge-${item.tone}`}>{item.badge}</span>
            <span className="od-option-label">{item.label}</span>
          </div>
        ),
      })),
    []
  );

  // 选中阶段时高亮流程图对应节点
  const graphSource = useMemo(() => {
    if (!current) return FLOWCHART;
    const nodes = current.highlight.join(',');
    return `${FLOWCHART}
    classDef odActive fill:#fff7e6,stroke:#d97706,stroke-width:2px,color:#7c2d12;
    class ${nodes} odActive;`;
  }, [current]);

  useEffect(() => {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'base',
      securityLevel: 'loose',
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
      flowchart: {
        htmlLabels: true,
        curve: 'basis',
        nodeSpacing: 34,
        rankSpacing: 44,
      },
      themeVariables: {
        primaryColor: '#ffffff',
        primaryTextColor: '#1f2937',
        primaryBorderColor: '#d0d7de',
        lineColor: '#9aa4b2',
        secondaryColor: '#f8fafc',
        tertiaryColor: '#f8fafc',
        fontSize: '14px',
      },
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const renderGraph = async () => {
      if (!graphRef.current) return;
      const id = `od-graph-${Date.now()}`;
      try {
        const { svg } = await mermaid.render(id, graphSource);
        if (!cancelled && graphRef.current) {
          graphRef.current.innerHTML = svg;
          // mermaid 默认把 svg 压缩到容器宽度，这里还原成原始尺寸，显示大小交给缩放控制
          const svgEl = graphRef.current.querySelector('svg');
          const viewBox = svgEl && svgEl.viewBox && svgEl.viewBox.baseVal;
          if (svgEl && viewBox && viewBox.width && viewBox.height) {
            svgEl.style.maxWidth = 'none';
            svgEl.style.width = `${viewBox.width}px`;
            svgEl.style.height = `${viewBox.height}px`;
          }
        }
      } catch (error) {
        console.error('流程图渲染失败:', error);
        if (!cancelled && graphRef.current) {
          graphRef.current.innerHTML =
            '<div class="od-graph-error">流程图渲染失败，请检查语法</div>';
        }
      }
    };
    renderGraph();
    return () => {
      cancelled = true;
    };
  }, [graphSource]);

  const handleZoom = (delta) => {
    setZoom((prev) => {
      const next = Math.round((prev + delta) * 10) / 10;
      return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    });
  };

  const handleSelect = (value) => {
    setKeyword(value);
    const matched = STANDARDS.find((item) => item.label === value);
    if (matched) setSelectedKey(matched.key);
  };

  const handleChipClick = (item) => {
    setKeyword(item.label);
    setSelectedKey(item.key);
  };

  return (
    <div className="operation-discipline">
      <aside className="od-sidebar">
        <div className="od-sidebar-title">
          <SafetyCertificateOutlined />
          <span>次日操作标准规范</span>
        </div>
        <AutoComplete
          value={keyword}
          options={options}
          onChange={setKeyword}
          onSelect={handleSelect}
          className="od-input"
          allowClear
          prefix={<SearchOutlined className="od-input-prefix" />}
          placeholder="输入或选择阶段，如：全面高潮期"
        />

        <div className="od-chip-list">
          {STANDARDS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`od-chip${item.key === selectedKey ? ' od-chip-active' : ''}`}
              onClick={() => handleChipClick(item)}
            >
              <span className={`od-badge od-badge-${item.tone}`}>{item.badge}</span>
              <span className="od-chip-label">{item.label}</span>
            </button>
          ))}
        </div>

        <div className="od-sidebar-note">
          选择阶段后，右侧展示该阶段对应的标准操作步骤，并在流程图中高亮所在位置。
        </div>
      </aside>

      <section className="od-main">
        <div className="od-panel od-flow-panel">
          <div className="od-panel-title">
            <NodeIndexOutlined />
            <span>情绪周期操作流程图</span>
            <div className="od-zoom">
              <button
                type="button"
                className="od-zoom-btn"
                onClick={() => handleZoom(-ZOOM_STEP)}
                disabled={zoom <= MIN_ZOOM}
              >
                －
              </button>
              <button
                type="button"
                className="od-zoom-value"
                onClick={() => setZoom(DEFAULT_ZOOM)}
                title={`点击重置为 ${Math.round(DEFAULT_ZOOM * 100)}%`}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="od-zoom-btn"
                onClick={() => handleZoom(ZOOM_STEP)}
                disabled={zoom >= MAX_ZOOM}
              >
                ＋
              </button>
            </div>
          </div>
          <div className="od-graph">
            <div className="od-graph-inner" style={{ zoom }} ref={graphRef} />
          </div>
        </div>

        <div className="od-panel od-steps-panel">
          <div className="od-panel-title">
            <OrderedListOutlined />
            <span>标准操作步骤</span>
            {current && (
              <span className={`od-badge od-badge-${current.tone}`}>{current.badge}</span>
            )}
          </div>

          {current ? (
            <>
              <div className="od-current-head">
                <div className="od-current-name">{current.label}</div>
                <div className="od-current-summary">{current.summary}</div>
              </div>
              <ol className="od-step-list">
                {current.steps.map((step, index) => (
                  <li className="od-step" key={step.title}>
                    <div className="od-step-head">
                      <span className="od-step-index">{index + 1}</span>
                      <span className="od-step-title">{step.title}</span>
                    </div>
                    {step.subs && step.subs.length > 0 && (
                      <ul className="od-sub-list">
                        {step.subs.map((sub, subIndex) => (
                          <li className="od-sub" key={sub}>
                            <span className="od-sub-index">{SUB_INDEX[subIndex]}</span>
                            <span className="od-sub-text">{sub}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <Empty
              className="od-empty"
              description="请在左侧选择或输入一个阶段"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          )}
        </div>
      </section>
    </div>
  );
};

export default memo(OperationDiscipline);
