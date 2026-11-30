import { useState, useEffect, useRef } from 'react';
import { Layout, Menu, Button, Modal, ColorPicker, Select, Tooltip, Switch } from 'antd';
import { DesktopOutlined, AppstoreOutlined, MenuFoldOutlined, MenuUnfoldOutlined, BookOutlined, CoffeeOutlined, StockOutlined, AreaChartOutlined, FileTextOutlined, CalendarOutlined, BarChartOutlined, GlobalOutlined, BellOutlined, AlertOutlined, ThunderboltOutlined, BgColorsOutlined, CheckOutlined, WarningOutlined, MinusOutlined, HistoryOutlined, RobotOutlined, RocketOutlined, TrophyOutlined, FireOutlined } from '@ant-design/icons';
import axios from 'axios';
import { local_ip } from './constant';
import { getThemeColor } from './utils/theme';
import { getThemePack } from './pages/dingpan/utils/themePacks';
import { isTradingDay, isAfterMarketClose, getNextTradingDay } from './utils/tradingDay';
import { getStrategyMode } from './utils/strategyMode';
import { syncStrategyMode, subscribeBuyPointBlockedPush } from './utils/buyPointWs';
import PreMarketReading from './components/PreMarketReading';
import TodayPlan from './components/TodayPlan';
import FloatingStockPosition from './components/FloatingStockPosition';
import FloatingMonitorAlarm from './components/FloatingMonitorAlarm';
import FloatingLongErBo from './components/FloatingLongErBo';
import FloatingTechEmotion from './components/FloatingTechEmotion';
import FloatingStrategyCenter from './components/FloatingStrategyCenter';
import FloatingStockViewer from './components/FloatingStockViewer';
import DebugPanel from './components/DebugPanel';
import GlobalAnalysis from './components/GlobalAnalysis';
import MajorEventReminder from './components/MajorEventReminder';
import PersonalFeelingModal from './components/PersonalFeelingModal';
import ClosePipeline from './components/ClosePipeline';
import GlobalDiagnosisAlert from './components/GlobalDiagnosisAlert';
import BlockStrengthAlert from './components/BlockStrengthAlert';
import MarketSurgeAlert from './components/MarketSurgeAlert';
import dayjs from 'dayjs';
import './App.scss';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import toast from './components/Toast';

const { Sider, Content, Header } = Layout;

// 主题色配置：10 个候选主题色
const THEME_COLORS = [
  {
    key: 'blue',
    name: '经典蓝',
    primary: '#1890ff',
    dark: '#096dd9',
    darker: '#0050b3',
    light: '#69c0ff',
    gradientStart: '#0d6efd',
    gradientMid: '#1677ff',
    gradientEnd: '#69b1ff',
    rgb: '22, 119, 255',
  },
  {
    key: 'purple',
    name: '梦幻紫',
    primary: '#722ed1',
    dark: '#531dab',
    darker: '#391085',
    light: '#b37feb',
    gradientStart: '#531dab',
    gradientMid: '#722ed1',
    gradientEnd: '#b37feb',
    rgb: '114, 46, 209',
  },
  {
    key: 'green',
    name: '森林绿',
    primary: '#52c41a',
    dark: '#389e0d',
    darker: '#237804',
    light: '#95de64',
    gradientStart: '#237804',
    gradientMid: '#52c41a',
    gradientEnd: '#b7eb8f',
    rgb: '82, 196, 26',
  },
  {
    key: 'red',
    name: '中国红',
    primary: '#f5222d',
    dark: '#cf1322',
    darker: '#a8071a',
    light: '#ff7875',
    gradientStart: '#a8071a',
    gradientMid: '#f5222d',
    gradientEnd: '#ff7875',
    rgb: '245, 34, 45',
  },
  {
    key: 'orange',
    name: '活力橙',
    primary: '#fa8c16',
    dark: '#d4380d',
    darker: '#ad4e00',
    light: '#ffc069',
    gradientStart: '#ad4e00',
    gradientMid: '#fa8c16',
    gradientEnd: '#ffd591',
    rgb: '250, 140, 22',
  },
  {
    key: 'cyan',
    name: '海洋青',
    primary: '#13c2c2',
    dark: '#08979c',
    darker: '#00474f',
    light: '#5cdbd3',
    gradientStart: '#00474f',
    gradientMid: '#13c2c2',
    gradientEnd: '#87e8de',
    rgb: '19, 194, 194',
  },
  {
    key: 'magenta',
    name: '玫瑰粉',
    primary: '#eb2f96',
    dark: '#c41d7f',
    darker: '#9e1068',
    light: '#ff85c0',
    gradientStart: '#9e1068',
    gradientMid: '#eb2f96',
    gradientEnd: '#ffadd2',
    rgb: '235, 47, 150',
  },
  {
    key: 'gold',
    name: '尊贵金',
    primary: '#faad14',
    dark: '#d48806',
    darker: '#874d00',
    light: '#ffd666',
    gradientStart: '#874d00',
    gradientMid: '#faad14',
    gradientEnd: '#ffe58f',
    rgb: '250, 173, 20',
  },
  {
    key: 'indigo',
    name: '极光靛',
    primary: '#2f54eb',
    dark: '#1d39c4',
    darker: '#10239e',
    light: '#85a5ff',
    gradientStart: '#10239e',
    gradientMid: '#2f54eb',
    gradientEnd: '#adc6ff',
    rgb: '47, 84, 235',
  },
  {
    key: 'geekblue',
    name: '极客蓝',
    primary: '#0052d9',
    dark: '#003cab',
    darker: '#002a7c',
    light: '#4080ff',
    gradientStart: '#002a7c',
    gradientMid: '#0052d9',
    gradientEnd: '#4080ff',
    rgb: '0, 82, 217',
  },
  {
    key: 'volcano',
    name: '火山橙',
    primary: '#fa541c',
    dark: '#d4380d',
    darker: '#ad2102',
    light: '#ff9c6e',
    gradientStart: '#ad2102',
    gradientMid: '#fa541c',
    gradientEnd: '#ffbb96',
    rgb: '250, 84, 28',
  },
  {
    key: 'lime',
    name: '青柠绿',
    primary: '#a0d911',
    dark: '#7cb305',
    darker: '#5b8c00',
    light: '#d3f261',
    gradientStart: '#5b8c00',
    gradientMid: '#a0d911',
    gradientEnd: '#e8ff85',
    rgb: '160, 217, 17',
  },
  {
    key: 'cherry',
    name: '樱花粉',
    primary: '#ff85c0',
    dark: '#eb2f96',
    darker: '#c41d7f',
    light: '#ffadd2',
    gradientStart: '#c41d7f',
    gradientMid: '#ff85c0',
    gradientEnd: '#ffd6e7',
    rgb: '255, 133, 192',
  },
  {
    key: 'turquoise',
    name: '绿松石',
    primary: '#36cfc9',
    dark: '#13c2c2',
    darker: '#006d75',
    light: '#87e8de',
    gradientStart: '#006d75',
    gradientMid: '#36cfc9',
    gradientEnd: '#b5f5ec',
    rgb: '54, 207, 201',
  },
  {
    key: 'lavender',
    name: '薰衣紫',
    primary: '#9254de',
    dark: '#722ed1',
    darker: '#531dab',
    light: '#d3adf7',
    gradientStart: '#531dab',
    gradientMid: '#9254de',
    gradientEnd: '#efdbff',
    rgb: '146, 84, 222',
  },
  {
    key: 'bronze',
    name: '古铜金',
    primary: '#d48806',
    dark: '#ad4e00',
    darker: '#873800',
    light: '#ffc53d',
    gradientStart: '#873800',
    gradientMid: '#d48806',
    gradientEnd: '#ffe58f',
    rgb: '212, 136, 6',
  },
  {
    key: 'slate',
    name: '岩板灰',
    primary: '#597ef7',
    dark: '#2f54eb',
    darker: '#1d39c4',
    light: '#adc6ff',
    gradientStart: '#1d39c4',
    gradientMid: '#597ef7',
    gradientEnd: '#d6e4ff',
    rgb: '89, 126, 247',
  },
  {
    key: 'coral',
    name: '珊瑚橘',
    primary: '#ff7a45',
    dark: '#fa541c',
    darker: '#d4380d',
    light: '#ffa940',
    gradientStart: '#d4380d',
    gradientMid: '#ff7a45',
    gradientEnd: '#ffd8bf',
    rgb: '255, 122, 69',
  },
  {
    key: 'mint',
    name: '薄荷青',
    primary: '#5cdbd3',
    dark: '#36cfc9',
    darker: '#08979c',
    light: '#87e8de',
    gradientStart: '#08979c',
    gradientMid: '#5cdbd3',
    gradientEnd: '#b5f5ec',
    rgb: '92, 219, 211',
  },
  {
    key: 'rose',
    name: '玫瑰红',
    primary: '#f759ab',
    dark: '#eb2f96',
    darker: '#c41d7f',
    light: '#ffadd2',
    gradientStart: '#c41d7f',
    gradientMid: '#f759ab',
    gradientEnd: '#ffcfdf',
    rgb: '247, 89, 171',
  },
];

// 主题色搭配组：2-3 色混搭渐变
const THEME_GRADIENTS = [
  { key: 'g1', name: '深海霞光', colors: ['#082A47', '#FE5EA0', '#FAE4EB'], primary: '#FE5EA0' },
  { key: 'g2', name: '蓝焰红霞', colors: ['#182876', '#EB4743'], primary: '#EB4743' },
  { key: 'g3', name: '紫黄暗夜', colors: ['#690DAD', '#0F0F0F', '#FFFF00'], primary: '#690DAD' },
  { key: 'g4', name: '暖橙夜空', colors: ['#EB6127', '#152639', '#F1DDBC'], primary: '#EB6127' },
  { key: 'g5', name: '米黄赤焰', colors: ['#182876', '#EB4743'], primary: '#EB4743' },
  { key: 'g6', name: '晴空金阳', colors: ['#3DBAFD', '#F8E448'], primary: '#3DBAFD' },
  { key: 'g7', name: '雪绒紫粉', colors: ['#FE4D8E', '#7B2BBD'], primary: '#7B2BBD' },
  { key: 'g8', name: '青柠香草', colors: ['#26C6C3', '#FEDB7C'], primary: '#26C6C3' },
  { key: 'g9', name: '玫瑰金辉', colors: ['#B62B6C', '#FCBA32'], primary: '#B62B6C' },
  { key: 'g10', name: '暗夜烈焰', colors: ['#1D2236', '#F34F1C'], primary: '#F34F1C' },
  { key: 'g11', name: '暮色胭脂', colors: ['#423F76', '#D86E84'], primary: '#D86E84' },
  { key: 'g12', name: '霓虹黑焰', colors: ['#FE019A', '#100E0F'], primary: '#FE019A' },
  { key: 'g13', name: '粉蓝霓虹', colors: ['#FE019A', '#00D3F6'], primary: '#FE019A' },
  { key: 'g14', name: '皇室尊贵', colors: ['#690DAD', '#FFFF00'], primary: '#690DAD' },
  { key: 'g15', name: '阳光海岸', colors: ['#0084D6', '#FFFF00'], primary: '#0084D6' },
  { key: 'g16', name: '青紫幻境', colors: ['#690DAD', '#00FFFF'], primary: '#690DAD' },
  { key: 'g17', name: '幽暗笼罩', colors: ['#090834', '#424379', '#00EAD7'], primary: '#424379' },
  { key: 'g18', name: '黑红相间', colors: ['#000000', '#B40B2F', '#AEB3AF'], primary: '#B40B2F' },
  { key: 'g19', name: '小丑皮肤', colors: ['#1F0635', '#00C400', '#5A2F88'], primary: '#5A2F88' },
  { key: 'g20', name: '鹦鹉螺旋', colors: ['#201B1A', '#1A1B4A', '#E60012'], primary: '#E60012' },
];

const THEME_STORAGE_KEY = 'dingpan_theme_color';
const CUSTOM_COLOR_STORAGE_KEY = 'dingpan_custom_color';
const DEFAULT_THEME_KEY = 'blue';

// Toast 提示背景色：独立于主主题色，默认亮橙（年轻活力），支持青橙黄绿蓝靛紫
const TOAST_BG_COLORS = [
  { key: 'cyan', name: '青', hex: '#00B5C8' },
  { key: 'orange', name: '橙', hex: '#FF7A1A' },
  { key: 'yellow', name: '黄', hex: '#F5A300' },
  { key: 'green', name: '绿', hex: '#00B94D' },
  { key: 'blue', name: '蓝', hex: '#2F7BFF' },
  { key: 'indigo', name: '靛', hex: '#4E5BFF' },
  { key: 'purple', name: '紫', hex: '#9B5CFF' },
];
const TOAST_BG_STORAGE_KEY = 'dingpan_toast_bg_color';
const DEFAULT_TOAST_BG_KEY = 'orange';
const getToastBgByKey = (key) => TOAST_BG_COLORS.find((c) => c.key === key) || TOAST_BG_COLORS.find((c) => c.key === DEFAULT_TOAST_BG_KEY);

const getThemeByKey = (key) => THEME_COLORS.find((t) => t.key === key) || THEME_COLORS[0];
const getGradientByKey = (key) => THEME_GRADIENTS.find((g) => g.key === key);

const hexToRgb = (hex) => {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result ? {
    r: parseInt(result[1], 16),
    g: parseInt(result[2], 16),
    b: parseInt(result[3], 16)
  } : { r: 22, g: 119, b: 255 };
};

const rgbToHex = (r, g, b) => {
  return '#' + [r, g, b].map(x => {
    const hex = Math.round(x).toString(16);
    return hex.length === 1 ? '0' + hex : hex;
  }).join('');
};

const hslToRgb = (h, s, l) => {
  let r, g, b;
  if (s === 0) {
    r = g = b = l;
  } else {
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  return { r: r * 255, g: g * 255, b: b * 255 };
};

const rgbToHsl = (r, g, b) => {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h, s, l = (max + min) / 2;
  if (max === min) {
    h = s = 0;
  } else {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
      default: h = 0;
    }
  }
  return { h, s, l };
};

const deriveThemeFromColor = (hex, alpha = 1) => {
  const rgb = hexToRgb(hex);
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);

  const darkHsl = { ...hsl, l: Math.max(0, hsl.l - 0.15) };
  const darkerHsl = { ...hsl, l: Math.max(0, hsl.l - 0.3) };
  const lightHsl = { ...hsl, l: Math.min(1, hsl.l + 0.18) };

  const primary = alpha < 1
    ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`
    : hex;
  const dark = rgbToHex(...Object.values(hslToRgb(darkHsl.h, darkHsl.s, darkHsl.l)));
  const darker = rgbToHex(...Object.values(hslToRgb(darkerHsl.h, darkerHsl.s, darkerHsl.l)));
  const light = rgbToHex(...Object.values(hslToRgb(lightHsl.h, lightHsl.s, lightHsl.l)));

  const gradientStartHsl = { ...hsl, l: Math.max(0, hsl.l - 0.25) };
  const gradientEndHsl = { ...hsl, l: Math.min(1, hsl.l + 0.25) };
  const gradientStart = rgbToHex(...Object.values(hslToRgb(gradientStartHsl.h, gradientStartHsl.s, gradientStartHsl.l)));
  const gradientMid = hex;
  const gradientEnd = rgbToHex(...Object.values(hslToRgb(gradientEndHsl.h, gradientEndHsl.s, gradientEndHsl.l)));

  return {
    key: 'custom',
    name: '自定义',
    primary,
    dark,
    darker,
    light,
    gradientStart,
    gradientMid,
    gradientEnd,
    rgb: `${rgb.r}, ${rgb.g}, ${rgb.b}`
  };
};

// 由搭配组构建完整主题对象（同时设置 primary 与渐变色）
const buildThemeFromGradient = (gradient) => {
  const colors = gradient.colors;
  const gradientStart = colors[0];
  const gradientMid = colors.length === 3 ? colors[1] : colors[0];
  const gradientEnd = colors[colors.length - 1];
  const primary = gradient.primary;
  const rgb = hexToRgb(primary);
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);

  const darkHsl = { ...hsl, l: Math.max(0, hsl.l - 0.15) };
  const darkerHsl = { ...hsl, l: Math.max(0, hsl.l - 0.3) };
  const lightHsl = { ...hsl, l: Math.min(1, hsl.l + 0.18) };
  const dark = rgbToHex(...Object.values(hslToRgb(darkHsl.h, darkHsl.s, darkHsl.l)));
  const darker = rgbToHex(...Object.values(hslToRgb(darkerHsl.h, darkerHsl.s, darkerHsl.l)));
  const light = rgbToHex(...Object.values(hslToRgb(lightHsl.h, lightHsl.s, lightHsl.l)));

  return {
    key: `gradient_${gradient.key}`,
    name: gradient.name,
    primary,
    dark,
    darker,
    light,
    gradientStart,
    gradientMid,
    gradientEnd,
    rgb: `${rgb.r}, ${rgb.g}, ${rgb.b}`,
  };
};

const applyThemeColor = (theme) => {
  if (!theme) return;
  const root = document.documentElement;
  root.style.setProperty('--theme-color', theme.primary);
  root.style.setProperty('--theme-color-dark', theme.dark);
  root.style.setProperty('--theme-color-darker', theme.darker);
  root.style.setProperty('--theme-color-light', theme.light);
  root.style.setProperty('--theme-color-rgb', theme.rgb);
  root.style.setProperty('--theme-gradient-start', theme.gradientStart);
  root.style.setProperty('--theme-gradient-mid', theme.gradientMid);
  root.style.setProperty('--theme-gradient-end', theme.gradientEnd);
};

// 内存监控 watchdog：
//   优先后端 /browser_memory 接口（top 命令拿 Chrome 真实进程内存），
//   后端不可用时 fallback 到 JS 堆 × 7 估算
//   目标：真实进程内存 ≥ 2GB 时刷新
const PROCESS_MEM_WATCHDOG_THRESHOLD_MB = 2048; // 真实进程内存 2GB
const MEMORY_WATCHDOG_INTERVAL_MS = 30 * 1000; // 每 30 秒检查一次
// JS fallback：JS 堆 × 7 ≈ 进程内存
const PROCESS_MEM_ESTIMATE_RATIO = 7;

// 盯盘页默认页面背景色（与 dingpan/index.scss 中 var(--dp-page-bg, #f6f9ff) 的回退值一致）
const DEFAULT_DINGPAN_PAGE_BG = '#f6f9ff';

// 读取盯盘页当前主题包的页面背景色（pageBg，支持纯色与渐变）；未启用主题包时取默认背景
const getDingpanPageBg = () => {
  try {
    const saved = localStorage.getItem('dingpan_themeColor');
    const packId = saved ? (JSON.parse(saved)?.pack ?? '') : '';
    return getThemePack(packId)?.tokens?.pageBg || DEFAULT_DINGPAN_PAGE_BG;
  } catch (e) {
    return DEFAULT_DINGPAN_PAGE_BG;
  }
};

// 从 CSS 颜色/渐变字符串中按出现顺序提取颜色（hex 与 rgb/rgba）
const extractCssColors = (str) => {
  if (!str) return [];
  const matches = [];
  [/#[0-9a-f]{3,8}/gi, /rgba?\([^)]+\)/gi].forEach((re) => {
    let m;
    while ((m = re.exec(str))) {
      matches.push({ index: m.index, value: m[0] });
    }
  });
  return matches.sort((a, b) => a.index - b.index).map((m) => m.value);
};

// 任意 CSS 颜色值归一化为 6 位 hex（忽略透明度），无法识别时返回 null
const normalizeToHex = (color) => {
  if (!color) return null;
  const str = String(color).trim();
  if (str.startsWith('#')) {
    let h = str.slice(1);
    if (h.length === 3 || h.length === 4) {
      h = h.slice(0, 3).split('').map((c) => c + c).join('');
    }
    if (h.length === 8) h = h.slice(0, 6);
    return /^[0-9a-f]{6}$/i.test(h) ? `#${h.toLowerCase()}` : null;
  }
  const match = str.match(/^rgba?\(([^)]+)\)$/i);
  if (match) {
    const parts = match[1].split(',').map((p) => parseFloat(p));
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => !Number.isNaN(n))) {
      return rgbToHex(parts[0], parts[1], parts[2]);
    }
  }
  return null;
};

// 由盯盘页背景色构建完整主题：多色渐变取色带（主色取中间色），纯色由背景色派生
const buildThemeFromDingpanBg = () => {
  const pageBg = getDingpanPageBg();
  const colors = extractCssColors(pageBg);
  const fallback = { ...getThemeByKey(DEFAULT_THEME_KEY), key: 'dingpanBg', name: '盯盘背景色' };

  if (colors.length >= 2) {
    const gradientStart = colors[0];
    const gradientEnd = colors[colors.length - 1];
    const gradientMid = colors.length >= 3 ? colors[Math.floor((colors.length - 1) / 2)] : colors[0];
    const primary = normalizeToHex(gradientMid) || normalizeToHex(gradientStart);
    if (!primary) return fallback;
    const rgb = hexToRgb(primary);
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    const darkHsl = { ...hsl, l: Math.max(0, hsl.l - 0.15) };
    const darkerHsl = { ...hsl, l: Math.max(0, hsl.l - 0.3) };
    const lightHsl = { ...hsl, l: Math.min(1, hsl.l + 0.18) };
    return {
      key: 'dingpanBg',
      name: '盯盘背景色',
      primary,
      dark: rgbToHex(...Object.values(hslToRgb(darkHsl.h, darkHsl.s, darkHsl.l))),
      darker: rgbToHex(...Object.values(hslToRgb(darkerHsl.h, darkerHsl.s, darkerHsl.l))),
      light: rgbToHex(...Object.values(hslToRgb(lightHsl.h, lightHsl.s, lightHsl.l))),
      gradientStart,
      gradientMid,
      gradientEnd,
      rgb: `${rgb.r}, ${rgb.g}, ${rgb.b}`,
    };
  }

  const solidHex = normalizeToHex(colors[0] || pageBg);
  if (!solidHex) return fallback;
  return { ...deriveThemeFromColor(solidHex, 1), key: 'dingpanBg', name: '盯盘背景色' };
};

const getInitialTheme = () => {
  try {
    const savedKey = localStorage.getItem(THEME_STORAGE_KEY) || DEFAULT_THEME_KEY;
    if (savedKey === 'custom') {
      const savedCustomColor = localStorage.getItem(CUSTOM_COLOR_STORAGE_KEY);
      if (savedCustomColor) {
        const { hex, alpha } = JSON.parse(savedCustomColor);
        return deriveThemeFromColor(hex, alpha);
      }
    }
    if (savedKey === 'dingpanBg') {
      return buildThemeFromDingpanBg();
    }
    if (savedKey && savedKey.startsWith('gradient_')) {
      const gradient = getGradientByKey(savedKey.replace('gradient_', ''));
      if (gradient) return buildThemeFromGradient(gradient);
    }
    return getThemeByKey(savedKey);
  } catch (e) {
    return THEME_COLORS[0];
  }
};

// 是否已收盘（非交易日视为已收盘，交易日 9:15 前或 14:59 及以后），统一来自 utils/tradingDay（以交易日历为准）

// 个人感受记录触发时间点：9:40 起每隔 20 分钟，午休（11:30-13:00）和收盘后不执行
const PERSONAL_FEELING_TIMES = [
  // '09:40', '10:00', '10:20', '10:40', '11:00', '11:20',
  // '13:20', '13:40', '14:00', '14:20', '14:40', 
  '2:59'
];

function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [headerVisible, setHeaderVisible] = useState(false);
  const [preMarketVisible, setPreMarketVisible] = useState(false);
  const [globalAnalysisVisible, setGlobalAnalysisVisible] = useState(false);
  const [globalAnalysisBlinking, setGlobalAnalysisBlinking] = useState(false);
  const [todayPlanVisible, setTodayPlanVisible] = useState(false);
  const [todayPlanModified, setTodayPlanModified] = useState(false);
  const [majorEventReminderVisible, setMajorEventReminderVisible] = useState(false);
  // debug 调试开关：开启后在右侧「看股」下方显示 debug 悬浮按钮
  const [debugEnabled, setDebugEnabled] = useState(false);
  const [timerId, setTimerId] = useState(null);
  const [themePickerVisible, setThemePickerVisible] = useState(false);
  const [currentTheme, setCurrentTheme] = useState(getInitialTheme);
  // Toast 提示背景色（独立配置，默认亮橙）
  const [toastBgColor, setToastBgColor] = useState(() => getToastBgByKey(localStorage.getItem(TOAST_BG_STORAGE_KEY)));
  const [customColor, setCustomColor] = useState(() => {
    try {
      const saved = localStorage.getItem(CUSTOM_COLOR_STORAGE_KEY);
      return saved ? JSON.parse(saved) : { hex: '#1890ff', alpha: 1 };
    } catch {
      return { hex: '#1890ff', alpha: 1 };
    }
  });

  // AI 引擎切换
  const [aiProviders, setAiProviders] = useState([]);
  const [currentAIProvider, setCurrentAIProvider] = useState('deepseek');
  const [aiProviderLoading, setAIProviderLoading] = useState(false);
  const aiProviderSyncedRef = useRef(false);

  // 应用主题色 CSS 变量
  useEffect(() => {
    applyThemeColor(currentTheme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, currentTheme.key);
    } catch (e) {
      // ignore
    }
    // 通知 ThemeProvider 更新 AntD 主题
    window.dispatchEvent(new CustomEvent('theme-changed'));
  }, [currentTheme]);

  // 应用 Toast 背景色 CSS 变量（即时生效，包括正在展示中的 toast）
  useEffect(() => {
    document.documentElement.style.setProperty('--toast-bg-color', toastBgColor.hex);
    try {
      localStorage.setItem(TOAST_BG_STORAGE_KEY, toastBgColor.key);
    } catch (e) {
      // ignore
    }
  }, [toastBgColor]);

  const handleSelectToastBg = (color) => {
    setToastBgColor(color);
  };

  const handleSelectTheme = (theme) => {
    setCurrentTheme(theme);
    setThemePickerVisible(false);
  };

  const handleSelectGradient = (gradient) => {
    setCurrentTheme(buildThemeFromGradient(gradient));
    setThemePickerVisible(false);
  };

  // 使用盯盘页当前主题包的页面背景色（pageBg）作为主题色
  const dingpanPageBg = getDingpanPageBg();
  const handleUseDingpanBg = () => {
    setCurrentTheme(buildThemeFromDingpanBg());
    setThemePickerVisible(false);
  };

  const handleCustomColorChange = (color) => {
    const newColor = {
      hex: color.toHexString(),
      alpha: color.toRgb().a
    };
    setCustomColor(newColor);
    try {
      localStorage.setItem(CUSTOM_COLOR_STORAGE_KEY, JSON.stringify(newColor));
      localStorage.setItem(THEME_STORAGE_KEY, 'custom');
    } catch (e) {
      // ignore
    }
    setCurrentTheme(deriveThemeFromColor(newColor.hex, newColor.alpha));
  };
  const [quantSignalState, setQuantSignalState] = useState({
    buyPointCount: 0,
    signalCount: 0,
    menuShouldBlink: false,
    marketShouldBlink: false,
    signalKey: '',
  });
  const [acknowledgedQuantSignalKey, setAcknowledgedQuantSignalKey] = useState('');

  // 主力资金监控相关状态
  const [mainMoneyHistory, setMainMoneyHistory] = useState([]);
  const [showMainMoneyAlert, setShowMainMoneyAlert] = useState(false);
  const [alertCooldownEnd, setAlertCooldownEnd] = useState(0);

  // 沪深300ETF易方达（sh510310）放量监控状态：连续 2 分钟成交额 ≥ 3亿 时全局弹窗
  const [etfVolumeAlertVisible, setEtfVolumeAlertVisible] = useState(false);
  const [etfVolumeAlertInfo, setEtfVolumeAlertInfo] = useState(null); // { timeA, amountA, timeB, amountB }
  const etfVolumeCooldownEndRef = useRef(0); // 「不再提示（30分钟）」冷却截止时间戳
  const etfVolumeAlertedMinuteRef = useRef(null); // 上次已提示的最近分钟号（同一放量对不重复弹窗）

  // 意志力锻炼弹窗：交易日每 5 分钟整点弹出，展示 15s 后自动关闭
  const [willpowerModalVisible, setWillpowerModalVisible] = useState(false);

  // 删除持仓股资金净流出警示弹窗
  const [outflowWarningVisible, setOutflowWarningVisible] = useState(false);
  const [outflowWarningMinimized, setOutflowWarningMinimized] = useState(false);
  const [countdownSeconds, setCountdownSeconds] = useState(1200);

  // 买点屏蔽通知（2026-10-19 新增）：快进快出强卖当日禁买——当日其余买点前置条件全部通过、
  // 仅被「快进快出强卖当日禁买」规则拦截时，后端经 WS 推送 buy_point_blocked（open:true 实时弹窗）
  const [buyPointBlockedInfo, setBuyPointBlockedInfo] = useState(null);
  useEffect(() => {
    const unsubscribe = subscribeBuyPointBlockedPush((msg) => {
      if (msg && msg.open === true && msg.data) {
        setBuyPointBlockedInfo({ ...msg.data, bucket: msg.bucket ?? null, ts: msg.ts ?? null });
      }
    });
    return unsubscribe;
  }, []);
  const countdownTimerRef = useRef(null);

  const handleOutflowDetected = () => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
    }
    setCountdownSeconds(1200);
    setOutflowWarningMinimized(false);
    setOutflowWarningVisible(true);

    countdownTimerRef.current = setInterval(() => {
      setCountdownSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
          setOutflowWarningVisible(false);
          setOutflowWarningMinimized(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const stopOutflowWarning = () => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setOutflowWarningVisible(false);
    setOutflowWarningMinimized(false);
  };

  const formatCountdown = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  useEffect(() => {
    return () => {
      if (countdownTimerRef.current) {
        clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
    };
  }, []);

  // 9:40推荐购买弹窗
  const [buyRecommendationVisible, setBuyRecommendationVisible] = useState(false);
  const [buyRecommendationStocks, setBuyRecommendationStocks] = useState([]);
  const [buyRecommendationReason, setBuyRecommendationReason] = useState('');
  const buyRecommendationTriggeredRef = useRef(false); // 当天是否已触发过推荐

  // 个人感受记录弹窗
  const [personalFeelingVisible, setPersonalFeelingVisible] = useState(false);
  const [personalFeelingRecords, setPersonalFeelingRecords] = useState([]);
  const [personalFeelingDate, setPersonalFeelingDate] = useState('');
  const [personalFeelingSaving, setPersonalFeelingSaving] = useState(false);
  const personalFeelingVisibleRef = useRef(false);

  useEffect(() => {
    const timers = [];
    const schedulePoll = (callback, delay) => {
      const timer = setTimeout(() => {
        callback();
        schedulePoll(callback, delay);
      }, delay);
      timers.push(timer);
      return timer;
    };

    return () => {
      timers.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    if (location.pathname === '/quant_analysis' && quantSignalState.signalKey) {
      setAcknowledgedQuantSignalKey(quantSignalState.signalKey);
    }
  }, [location.pathname, quantSignalState.signalKey]);

  const hasUnreadQuantSignal = Boolean(
    quantSignalState.menuShouldBlink
    && quantSignalState.signalKey
    && quantSignalState.signalKey !== acknowledgedQuantSignalKey
  );

  // 监听 GlobalAnalysis 组件发出的闪烁通知
  useEffect(() => {
    window.onGlobalAnalysisBlinkChange = (blinking) => {
      setGlobalAnalysisBlinking(blinking);
    };
    return () => {
      delete window.onGlobalAnalysisBlinkChange;
    };
  }, []);

  // 应用启动时把当前策略模式同步给后端（后端集中诊断 / 发飞书据此模式运行）
  useEffect(() => {
    syncStrategyMode(getStrategyMode());
  }, []);

  // 初始化 AI 引擎配置：从后端读取当前选择，与 localStorage 缓存同步
  useEffect(() => {
    const fetchAIProvider = async () => {
      try {
        const res = await axios.get(`http://${local_ip}:3000/ai_provider`);
        if (res.data?.success) {
          setCurrentAIProvider(res.data.current);
          setAiProviders(res.data.providers || []);
          // 同步到 localStorage，下次启动立即可用
          localStorage.setItem('ai_provider', res.data.current);
          aiProviderSyncedRef.current = true;
        }
      } catch (err) {
        console.error('获取 AI 引擎配置失败:', err);
        // 后端不可用时回退到 localStorage
        const cached = localStorage.getItem('ai_provider') || 'deepseek';
        setCurrentAIProvider(cached);
      }
    };
    fetchAIProvider();
  }, []);

  // 切换 AI 引擎
  const handleAIProviderChange = async (value) => {
    setAIProviderLoading(true);
    const prevProvider = currentAIProvider;
    try {
      const res = await axios.post(`http://${local_ip}:3000/ai_provider`, { provider: value });
      if (res.data?.success) {
        setCurrentAIProvider(value);
        localStorage.setItem('ai_provider', value);
        toast.success(`已切换到 ${res.data.message?.replace('已切换到 ', '') || value}`);
      } else {
        toast.error(res.data?.message || '切换失败');
      }
    } catch (err) {
      console.error('切换 AI 引擎失败:', err);
      const errMsg = err.response?.data?.message || err.message || '切换失败';
      toast.error(errMsg);
      // 切换失败时回滚
      setCurrentAIProvider(prevProvider);
    } finally {
      setAIProviderLoading(false);
    }
  };

  // 主力资金监控轮询
  useEffect(() => {
    const fetchMainMoney = async () => {
      try {
        const response = await axios.get(`http://${local_ip}:3000/dapan_data`);
        const mainMoney = parseFloat(response.data.mainMoney) || 0;
        const now = Date.now();

        setMainMoneyHistory(prev => {
          const newHistory = [...prev.filter(item => now - item.timestamp <= 15 * 60 * 1000), { timestamp: now, value: mainMoney }];
          return newHistory;
        });
      } catch (err) {
        console.error('Fetch main money data failed:', err);
      }
    };

    fetchMainMoney();

    const timers = [];
    const schedulePoll = (callback, delay) => {
      const timer = setTimeout(() => {
        if (!isAfterMarketClose()) {
          callback();
          schedulePoll(callback, delay);
        }
      }, delay);
      timers.push(timer);
      return timer;
    };

    schedulePoll(fetchMainMoney, 30000);

    return () => {
      timers.forEach(clearTimeout);
    };
  }, []);

  // 沪深300ETF易方达（510310）放量监控：交易日开盘时间每 1min 经服务端同花顺接口拉一次分时数据，
  // 最近相邻 2 分钟成交额（business_balance，单位元）均 ≥ 3亿 时全局弹窗提示「宽基 ETF 大幅度放量」
  useEffect(() => {
    const ETF_TLINE_CODE = 'sh510310';
    const ETF_VOLUME_THRESHOLD = 3e8; // 单分钟成交额阈值：3 亿
    const fmtMinute = (m) => `${String(Math.floor(m / 100)).padStart(2, '0')}:${String(m % 100).padStart(2, '0')}`;

    const fetchEtfTline = async () => {
      if (isAfterMarketClose()) return; // 非交易日 / 未开盘 / 已收盘不请求不判定
      try {
        const response = await axios.get(`http://${local_ip}:3000/get_stock_tline`, { params: { code: ETF_TLINE_CODE } });
        const line = Array.isArray(response.data?.line) ? response.data.line : [];
        const pts = line
          .filter(p => p && p.minute != null && p.business_balance != null && Number.isFinite(Number(p.business_balance)))
          .map(p => ({ minute: Number(p.minute), amount: Number(p.business_balance) }))
          .sort((a, b) => a.minute - b.minute);
        if (pts.length < 2) return;
        const prev = pts[pts.length - 2];
        const latest = pts[pts.length - 1];
        // 仅判定相邻两分钟（午休跨段等非相邻场景跳过）；上次已提示过的分钟不再重复触发
        if (latest.minute - prev.minute !== 1) return;
        if (etfVolumeAlertedMinuteRef.current != null && prev.minute <= etfVolumeAlertedMinuteRef.current) return;
        if (prev.amount >= ETF_VOLUME_THRESHOLD && latest.amount >= ETF_VOLUME_THRESHOLD) {
          etfVolumeAlertedMinuteRef.current = latest.minute;
          if (Date.now() < etfVolumeCooldownEndRef.current) return; // 冷却期内静默（仍推进已提示进度）
          setEtfVolumeAlertInfo({
            timeA: fmtMinute(prev.minute), amountA: prev.amount,
            timeB: fmtMinute(latest.minute), amountB: latest.amount,
          });
          setEtfVolumeAlertVisible(true);
        }
      } catch (err) {
        console.error('Fetch ETF tline data failed:', err);
      }
    };

    fetchEtfTline();

    const timers = [];
    const schedulePoll = (callback, delay) => {
      const timer = setTimeout(() => {
        callback();
        schedulePoll(callback, delay);
      }, delay);
      timers.push(timer);
      return timer;
    };

    schedulePoll(fetchEtfTline, 60 * 1000);

    return () => {
      timers.forEach(clearTimeout);
    };
  }, []);

  // 打开弹窗时停止闪烁
  useEffect(() => {
    if (globalAnalysisVisible) {
      setGlobalAnalysisBlinking(false);
    }
  }, [globalAnalysisVisible]);

  // 主力资金流出趋势检测
  useEffect(() => {
    if (mainMoneyHistory.length < 4) return;

    const now = Date.now();

    const sortedHistory = [...mainMoneyHistory].sort((a, b) => a.timestamp - b.timestamp);

    const fifteenMinAgo = now - 15 * 60 * 1000;
    const tenMinAgo = now - 10 * 60 * 1000;
    const fiveMinAgo = now - 5 * 60 * 1000;

    const data15minAgo = sortedHistory.find(h => h.timestamp <= fifteenMinAgo) || sortedHistory[0];
    const data10minAgo = sortedHistory.find(h => h.timestamp <= tenMinAgo && h.timestamp > fifteenMinAgo) ||
      sortedHistory.find(h => h.timestamp <= tenMinAgo) || sortedHistory[0];
    const data5minAgo = sortedHistory.find(h => h.timestamp <= fiveMinAgo && h.timestamp > tenMinAgo) ||
      sortedHistory.find(h => h.timestamp <= fiveMinAgo) || sortedHistory[0];
    const latestData = sortedHistory[sortedHistory.length - 1];

    if (data15minAgo && data10minAgo && data5minAgo && latestData) {
      const v15 = data15minAgo.value;
      const v10 = data10minAgo.value;
      const v5 = data5minAgo.value;
      const vNow = latestData.value;

      if (vNow < v5 && v5 < v10 && v10 < v15) {
        if (now < alertCooldownEnd) {
          return;
        }
        setShowMainMoneyAlert(true);
      }
    }
  }, [mainMoneyHistory, alertCooldownEnd]);

  // 设置9:10的定时器
  useEffect(() => {
    const now = dayjs();
    const targetTime = now.hour(9).minute(10).second(0).millisecond(0);

    let delay = targetTime.diff(now);

    // 如果已经过了9:10，就不再设置定时器
    if (delay <= 0) {
      return;
    }

    const id = setTimeout(() => {
      setTodayPlanVisible(true);
      // 打开后清除定时器
      if (timerId) {
        clearTimeout(timerId);
        setTimerId(null);
      }
    }, delay);

    setTimerId(id);

    return () => {
      if (id) {
        clearTimeout(id);
      }
    };
  }, []);

  // 9:40推荐购买逻辑
  useEffect(() => {
    const now = dayjs();
    const targetTime = now.hour(9).minute(40).second(0).millisecond(0);
    let delay = targetTime.diff(now);

    if (delay <= 0) {
      return;
    }

    const checkBuyRecommendation = async () => {
      try {
        // 非交易日（周末/节假日，以交易日历为准）不推送
        if (!isTradingDay(now)) {
          return;
        }

        const [techEmotionRes, highChangeStocksRes] = await Promise.all([
          axios.get(`http://${local_ip}:3000/emotion_data`),
          axios.get(`http://${local_ip}:3000/kaipan_high_change_stocks`)
        ]);

        const techIndexData = techEmotionRes.data?.techIndexData || [];

        if (techIndexData.length < 2) {
          return;
        }

        techIndexData.sort((a, b) => b.date - a.date);

        const yesterdayEmotion = parseFloat(techIndexData[0]?.changeSumResult) || 0;
        const dayBeforeYesterdayEmotion = parseFloat(techIndexData[1]?.changeSumResult) || 0;

        const condition1 = yesterdayEmotion < -30;
        const condition2 = yesterdayEmotion < 0 && dayBeforeYesterdayEmotion < 0;

        if (!condition1 && !condition2) {
          return;
        }

        const highChangeStocks = highChangeStocksRes.data || [];
        if (highChangeStocks.length === 0) {
          return;
        }

        const sortedHistory = [...mainMoneyHistory].sort((a, b) => a.timestamp - b.timestamp);
        if (sortedHistory.length < 3) {
          return;
        }

        const tenMinAgo = Date.now() - 10 * 60 * 1000;
        const recentData = sortedHistory.filter(h => h.timestamp >= tenMinAgo);

        if (recentData.length < 2) {
          return;
        }

        const earlyValue = recentData[0].value;
        const latestValue = recentData[recentData.length - 1].value;

        if (latestValue <= earlyValue) {
          return;
        }

        let reason = '';
        if (condition1) {
          reason = `前一天科技情绪指数为 ${yesterdayEmotion.toFixed(2)}（低于-30），市场情绪处于冰点，次日修复概率极大。`;
        } else if (condition2) {
          reason = `科技情绪已连续两天为负（昨日 ${yesterdayEmotion.toFixed(2)}，前日 ${dayBeforeYesterdayEmotion.toFixed(2)}），市场情绪极度低迷后蕴含转机。`;
        }
        reason += ' 且开盘后10分钟内大盘主力资金持续净流入，今日可关注以下竞价高开个股。';

        setBuyRecommendationStocks(highChangeStocks);
        setBuyRecommendationReason(reason);
        setBuyRecommendationVisible(true);
        buyRecommendationTriggeredRef.current = true;

      } catch (error) {
        console.error('9:40推荐购买检查失败:', error);
      }
    };

    const id = setTimeout(checkBuyRecommendation, delay);

    return () => {
      if (id) {
        clearTimeout(id);
      }
    };
  }, [mainMoneyHistory]);

  // 个人感受记录弹窗可见性同步到 ref
  useEffect(() => {
    personalFeelingVisibleRef.current = personalFeelingVisible;
  }, [personalFeelingVisible]);

  // logo 实时时钟：交易日的 9:15 - 15:00（含午休）持续显示当前时分秒
  // 仅在显示内容变化时 setState，非交易时段 logoTime 为空串、展示默认文字
  const [logoTime, setLogoTime] = useState('');
  useEffect(() => {
    const updateLogoTime = () => {
      const now = dayjs();
      const minuteOfDay = now.hour() * 60 + now.minute();
      const inTradingSession = isTradingDay(now) && minuteOfDay >= 9 * 60 + 15 && minuteOfDay < 15 * 60;
      const next = inTradingSession ? now.format('HH:mm:ss') : '';
      setLogoTime((prev) => (prev === next ? prev : next));
    };
    updateLogoTime();
    const timer = setInterval(updateLogoTime, 1000);
    return () => clearInterval(timer);
  }, []);

  // 内存监控 watchdog：每 30s 检查浏览器进程内存 ≥ 2GB（优先后端 top 命令，fallback JS 估算）
  useEffect(() => {
    let timer = null;
    let consecutiveExceedCount = 0;
    const EXCEED_TRIGGER_COUNT = 2; // 连续 2 次超过阈值才刷新

    const checkMemory = async () => {
      try {
        let totalMB = null;
        let source = '';

        // 1) 优先后端 /browser_memory（macOS top 命令拿 Chrome Heap 真实 RSS）
        try {
          const res = await axios.get(`http://${local_ip}:3000/browser_memory`, { timeout: 2000 });
          if (res.data?.success && res.data.largestMB != null) {
            totalMB = res.data.largestMB;
            source = 'top';
          }
        } catch (_) { /* 后端不可用，fallback */ }

        // 2) Fallback：JS 堆 × 7 估算进程内存
        if (totalMB == null && performance && typeof performance.memory !== 'undefined') {
          totalMB = Math.round(performance.memory.usedJSHeapSize / 1024 / 1024 * PROCESS_MEM_ESTIMATE_RATIO);
          source = 'heap×7';
        }

        if (totalMB == null) return; // 完全拿不到，跳过本次

        const thresholdMB = PROCESS_MEM_WATCHDOG_THRESHOLD_MB;

        if (totalMB >= thresholdMB) {
          consecutiveExceedCount += 1;
          console.warn(
            `[MemoryWatchdog][${source}] 浏览器进程内存 ${totalMB}MB ≥ 阈值 ${thresholdMB}MB, ` +
            `连续超标第 ${consecutiveExceedCount}/${EXCEED_TRIGGER_COUNT} 次`
          );
          if (consecutiveExceedCount >= EXCEED_TRIGGER_COUNT) {
            const reason =
              `浏览器进程内存 ${totalMB}MB（${source}口径）超过阈值 ${thresholdMB}MB，自动刷新释放`;
            console.error(`[MemoryWatchdog] ${reason}`);
            setTimeout(() => {
              try { sessionStorage.setItem('memory_watchdog_reload', reason); } catch (_) { /* ignore */ }
              window.location.reload();
            }, 1000);
          }
        } else {
          if (consecutiveExceedCount > 0) {
            console.info(
              `[MemoryWatchdog][${source}] 内存回落至 ${totalMB}MB，重置连续超标计数`
            );
            consecutiveExceedCount = 0;
          }
        }
      } catch (err) {
        console.error('[MemoryWatchdog] 检查内存失败:', err);
      }
    };

    checkMemory();
    timer = setInterval(checkMemory, MEMORY_WATCHDOG_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (timer) { clearInterval(timer); timer = null; }
      } else {
        if (!timer) {
          checkMemory();
          timer = setInterval(checkMemory, MEMORY_WATCHDOG_INTERVAL_MS);
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    try {
      const prevReason = sessionStorage.getItem('memory_watchdog_reload');
      if (prevReason) {
        console.warn(`[MemoryWatchdog] 上次刷新原因: ${prevReason}`);
        sessionStorage.removeItem('memory_watchdog_reload');
      }
    } catch (_) { /* ignore */ }

    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // 意志力锻炼弹窗调度：交易日交易时段按可配置间隔弹出（默认 5min，localStorage 可调），展示 15s
  useEffect(() => {
    let timer = null;
    let cancelled = false;

    const STORAGE_KEY = 'willpower_interval_min';
    const MIN_INTERVAL = 1;   // 最小 1 分钟
    const MAX_INTERVAL = 60;  // 最大 60 分钟

    const readInterval = () => {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const n = raw ? parseInt(raw, 10) : 5;
        if (Number.isFinite(n) && n >= MIN_INTERVAL && n <= MAX_INTERVAL) return n;
      } catch (_) { /* ignore */ }
      return 5;
    };

    // 按指定间隔生成一天内所有触发时刻（锚点 9:30）
    const buildTriggerSlots = (baseDay, interval) => {
      const slots = [];
      // 上午窗口：9:30 ~ 11:30
      const amStart = baseDay.hour(9).minute(30).second(0).millisecond(0);
      const amEnd = baseDay.hour(11).minute(30).second(0).millisecond(0);
      // 下午窗口：13:00 ~ 15:00
      const pmStart = baseDay.hour(13).minute(0).second(0).millisecond(0);
      const pmEnd = baseDay.hour(15).minute(0).second(0).millisecond(0);

      const fill = (from, to) => {
        let cur = from;
        while (cur.isBefore(to) || cur.isSame(to)) {
          slots.push(cur);
          cur = cur.add(interval, 'minute');
        }
      };
      fill(amStart, amEnd);
      fill(pmStart, pmEnd);
      return slots;
    };

    const scheduleNext = () => {
      if (cancelled) return;
      const now = dayjs();
      const interval = readInterval();

      if (!isTradingDay(now)) {
        const nextDay = getNextTradingDay(now);
        const target = nextDay.hour(9).minute(30).second(0).millisecond(0);
        const diff = target.diff(now);
        if (diff <= 0) { scheduleNext(); return; }
        timer = setTimeout(scheduleNext, diff);
        return;
      }

      const todaySlots = buildTriggerSlots(now, interval);
      for (const slot of todaySlots) {
        const diff = slot.diff(now);
        if (diff > 0) {
          timer = setTimeout(() => {
            if (cancelled) return;
            setWillpowerModalVisible(true);
            scheduleNext();
          }, diff);
          return;
        }
      }

      // 今天所有时段已过 → 下一个交易日 9:30
      const nextDay = getNextTradingDay(now);
      const target = nextDay.hour(9).minute(30).second(0).millisecond(0);
      timer = setTimeout(scheduleNext, target.diff(now));
    };

    const reschedule = () => {
      if (timer) clearTimeout(timer);
      scheduleNext();
    };

    scheduleNext();
    window.addEventListener('willpower-interval-changed', reschedule);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener('willpower-interval-changed', reschedule);
    };
  }, []);

  // Debug 抽屉手动触发：监听 willpower-modal-test 事件，弹出弹窗（点击页面或按空格关闭）
  useEffect(() => {
    const handler = () => {
      setWillpowerModalVisible(true);
    };
    window.addEventListener('willpower-modal-test', handler);
    return () => {
      window.removeEventListener('willpower-modal-test', handler);
    };
  }, []);

  // 弹窗关闭交互：弹窗展示期间，点击页面任意处或敲击空格即关闭
  useEffect(() => {
    if (!willpowerModalVisible) return;
    const close = () => setWillpowerModalVisible(false);
    const onKeyDown = (e) => {
      if (e.key === ' ') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [willpowerModalVisible]);

  // 快捷键触发：双击 Command（400ms 内连按两次，中间无其他普通按键）弹出意志力弹窗（点击页面或按空格关闭）
  // 类似 Spotlight 的唤起手势；单次长按 / Cmd+C 等常规快捷键不会误触
  useEffect(() => {
    const DOUBLE_PRESS_GAP = 400;
    let lastMetaDown = 0;

    const onKeyDown = (e) => {
      if (e.repeat) return;
      if (e.key === 'Meta') {
        const now = Date.now();
        if (lastMetaDown && now - lastMetaDown <= DOUBLE_PRESS_GAP) {
          lastMetaDown = 0;
          setWillpowerModalVisible(true);
        } else {
          lastMetaDown = now;
        }
        return;
      }
      // 两次 Cmd 之间夹了普通按键（如 Cmd+C → Cmd+V 连续操作）不算双击
      if (!['Shift', 'Control', 'Alt', 'CapsLock'].includes(e.key)) {
        lastMetaDown = 0;
      }
    };

    // 切走应用后回来，不把切走前的那次按下计入双击
    const onBlur = () => {
      lastMetaDown = 0;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // 个人感受记录轮询：9:40 起每隔 20 分钟弹出，午休和收盘后不执行
  useEffect(() => {
    let timer = null;
    let cancelled = false;

    const trigger = async () => {
      if (cancelled) return;
      const todayStr = dayjs().format('YYYYMMDD');
      const nowTime = dayjs().format('HH:mm');
      const slotsToShow = PERSONAL_FEELING_TIMES.filter(t => t <= nowTime);

      if (personalFeelingVisibleRef.current) {
        // 弹窗已打开，仅补充新时段，保留未保存的内容
        setPersonalFeelingRecords(prev => {
          const updated = [...prev];
          slotsToShow.forEach(slot => {
            if (!updated.find(r => r.time === slot)) {
              updated.push({ time: slot, feeling: '' });
            }
          });
          return updated.sort((a, b) => a.time.localeCompare(b.time));
        });
      } else {
        // 弹窗未打开，从后端加载已有记录
        let existing = [];
        try {
          const res = await axios.get(`http://${local_ip}:3000/fupan/personal_feelings?date=${todayStr}`);
          existing = res.data?.data?.records || [];
        } catch (err) {
          console.error('加载个人感受记录失败:', err);
        }
        const merged = PERSONAL_FEELING_TIMES.map(slot => {
          const found = existing.find(r => r.time === slot);
          return { time: slot, feeling: found?.feeling || '' };
        });
        setPersonalFeelingRecords(merged);
        setPersonalFeelingDate(todayStr);
        setPersonalFeelingVisible(true);
      }
    };

    const scheduleNext = () => {
      if (cancelled || PERSONAL_FEELING_TIMES.length === 0) return;
      const now = dayjs();

      // 非交易日（周末/节假日）不弹出，直接跳到下一个交易日的第一个时段
      if (!isTradingDay(now)) {
        const nextDay = getNextTradingDay(now);
        const [firstH, firstM] = PERSONAL_FEELING_TIMES[0].split(':').map(Number);
        const nextTarget = nextDay.hour(firstH).minute(firstM).second(0).millisecond(0);
        const nextDiff = nextTarget.diff(now);
        timer = setTimeout(() => {
          if (!cancelled) scheduleNext();
        }, nextDiff);
        return;
      }

      // 查找当天下一个未过期的时段
      for (const timeStr of PERSONAL_FEELING_TIMES) {
        const [h, m] = timeStr.split(':').map(Number);
        const target = now.hour(h).minute(m).second(0).millisecond(0);
        const diff = target.diff(now);
        if (diff > 0) {
          timer = setTimeout(() => {
            trigger().then(() => {
              if (!cancelled) scheduleNext();
            }).catch(() => {
              if (!cancelled) scheduleNext();
            });
          }, diff);
          return;
        }
      }

      // 当天所有时段已过，找下一个交易日的第一个时段
      const nextDay = getNextTradingDay(now);
      const [firstH, firstM] = PERSONAL_FEELING_TIMES[0].split(':').map(Number);
      const nextTarget = nextDay.hour(firstH).minute(firstM).second(0).millisecond(0);
      const nextDiff = nextTarget.diff(now);
      timer = setTimeout(() => {
        trigger().then(() => {
          if (!cancelled) scheduleNext();
        }).catch(() => {
          if (!cancelled) scheduleNext();
        });
      }, nextDiff);
    };

    scheduleNext();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const handleFeelingChange = (time, value) => {
    setPersonalFeelingRecords(prev => prev.map(r => (r.time === time ? { ...r, feeling: value } : r)));
  };

  const handleSavePersonalFeeling = async () => {
    if (!personalFeelingDate) return;
    setPersonalFeelingSaving(true);
    try {
      await axios.post(`http://${local_ip}:3000/fupan/personal_feelings`, {
        date: personalFeelingDate,
        records: personalFeelingRecords,
      });
      toast.success('感受记录已保存');
      setPersonalFeelingVisible(false);
    } catch (error) {
      console.error('保存个人感受失败:', error);
      toast.error('保存失败');
    } finally {
      setPersonalFeelingSaving(false);
    }
  };

  // 从全局分析弹窗打开个人感受记录弹窗：加载当天全部时段
  const openPersonalFeelingFromGlobal = async () => {
    const todayStr = dayjs().format('YYYYMMDD');
    let existing = [];
    try {
      const res = await axios.get(`http://${local_ip}:3000/fupan/personal_feelings?date=${todayStr}`);
      existing = res.data?.data?.records || [];
    } catch (err) {
      console.error('加载个人感受记录失败:', err);
    }
    const merged = PERSONAL_FEELING_TIMES.map(slot => {
      const found = existing.find(r => r.time === slot);
      return { time: slot, feeling: found?.feeling || '' };
    });
    setPersonalFeelingRecords(merged);
    setPersonalFeelingDate(todayStr);
    setPersonalFeelingVisible(true);
    setGlobalAnalysisVisible(false);

  };

  const menuItems = [
    {
      key: '/dingpan',
      icon: <DesktopOutlined />,
      label: '市场盯盘',
    },
    {
      key: '/opening_battle',
      icon: <RocketOutlined />,
      label: '专注交易',
    },
    {
      key: '/theme_monitor',
      icon: <FireOutlined />,
      label: '题材盯盘',
    },
    // {
    //   key: '/volume',
    //   icon: <AreaChartOutlined />,
    //   label: '资金成交量',
    // },
    {
      key: '/block',
      icon: <AppstoreOutlined />,
      label: '重点板块',
    },
    {
      key: '/sentiment',
      icon: <CoffeeOutlined />,
      label: '情绪复盘',
    },

    {
      key: '/stock_diagnosis',
      icon: <StockOutlined />,
      label: '个股诊断',
    },
    {
      key: '/shichangdiaoyan',
      icon: <BookOutlined />,
      label: '市场调研',
    },
    {
      key: '/fupan',
      icon: <HistoryOutlined />,
      label: '复盘分析',
    },
    {
      key: '/strategy_center',
      icon: <ThunderboltOutlined />,
      label: '策略中心',
    },
    {
      key: '/backtest',
      icon: <BarChartOutlined />,
      label: '买卖点回测',
    },
    {
      key: '/training_camp',
      icon: <TrophyOutlined />,
      label: '训练营',
    },
  ];

  // 键盘快捷键：连按两次 ↑ 切换到上一条菜单路由，连按两次 ↓ 切换到下一条菜单路由
  useEffect(() => {
    const DOUBLE_PRESS_INTERVAL = 400; // 判定「连按两次」的最大间隔（毫秒）
    const MENU_KEYS = menuItems.map((item) => item.key);
    let lastKey = '';
    let lastTime = 0;

    const handleArrowKeyDown = (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      if (e.repeat) return; // 长按产生的重复事件不计入连按
      const target = e.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return; // 输入状态下不触发路由切换
      }

      const now = Date.now();
      const isDoublePress = lastKey === e.key && now - lastTime <= DOUBLE_PRESS_INTERVAL;
      lastKey = e.key;
      lastTime = now;
      if (!isDoublePress) return;

      lastKey = '';
      lastTime = 0;
      e.preventDefault();

      const currentIndex = MENU_KEYS.indexOf(location.pathname);
      if (currentIndex === -1) return;
      const step = e.key === 'ArrowUp' ? -1 : 1;
      const nextIndex = (currentIndex + step + MENU_KEYS.length) % MENU_KEYS.length;
      navigate(MENU_KEYS[nextIndex]);
    };

    window.addEventListener('keydown', handleArrowKeyDown);
    return () => window.removeEventListener('keydown', handleArrowKeyDown);
  }, [location.pathname, navigate]);

  // 全局快捷键：Alt+Z 市场盯盘、Alt+X 专注交易、Alt+C 重点板块、
  // Alt+V 市场调研（近期研报）并自动展开当天日期文件夹
  useEffect(() => {
    const handleGlobalShortcut = (e) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.repeat) return;
      // macOS 下 Option + 字母的 e.key 可能是特殊字符，用 e.code 判断物理按键
      const routeMap = {
        KeyZ: '/dingpan',
        KeyX: '/opening_battle',
        KeyC: '/block',
      };
      const route = routeMap[e.code];
      if (route) {
        e.preventDefault();
        navigate(route);
        return;
      }
      if (e.code === 'KeyV') {
        e.preventDefault();
        navigate('/shichangdiaoyan', {
          state: { module: 'researchReport', expandTodayReportFolder: Date.now() },
        });
      }
    };

    window.addEventListener('keydown', handleGlobalShortcut);
    return () => window.removeEventListener('keydown', handleGlobalShortcut);
  }, [navigate]);

  const [senseColor, setSenseColor] = useState('#333');

  return (
    <Layout className="app-layout">
      <Sider
        theme="light"
        className="app-sider"
        width={200}
        trigger={null}
        collapsible
        collapsed={collapsed}
      >
        <div className="logo" onClick={() => setThemePickerVisible(true)} title="点击切换主题色">
          <StockOutlined className="logo-icon" />
          {!collapsed && (logoTime ? <span className="logo-time">{logoTime}</span> : ' 盯盘助手')}
          {!collapsed && <BgColorsOutlined className="logo-theme-icon" />}
        </div>
        <Menu
          mode="inline"
          selectedKeys={[location.pathname]}
          items={menuItems}
          onClick={({ key }) => {
            navigate(key);
          }}
          className="app-menu"
        />
      </Sider>
      <Layout className={`content-layout${collapsed ? ' is-collapsed' : ''}`}>
        <div
          className={`app-header-wrapper${headerVisible ? ' app-header-visible-wrapper' : ''}`}
          onMouseEnter={() => setHeaderVisible(true)}
          onMouseLeave={() => setHeaderVisible(false)}
        >
          <div className="header-hover-strip" />
          <Header className={`app-header${headerVisible ? ' app-header-visible' : ''}`}>
            <Button
              type="text"
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={() => setCollapsed(!collapsed)}
              className="collapse-btn"
            />
            <div className="header-right-actions">
              <div className="ai-provider-switcher">
                <Select
                  value={currentAIProvider}
                  onChange={handleAIProviderChange}
                  loading={aiProviderLoading}
                  size="middle"
                  className="ai-provider-select"
                  popupMatchSelectWidth={false}
                >
                  {aiProviders.map(p => (
                    <Select.Option key={p.key} value={p.key}>
                      <span className="ai-provider-option">
                        {p.name}
                        {p.active && <CheckOutlined style={{ marginLeft: 4, color: '#52c41a' }} />}
                      </span>
                    </Select.Option>
                  ))}
                </Select>
              </div>
              <Button
                type="primary"
                icon={<GlobalOutlined />}
                onClick={() => setGlobalAnalysisVisible(true)}
                className={`global-analysis-btn${globalAnalysisBlinking ? ' global-analysis-btn-blinking' : ''}`}
              >
                全局分析
              </Button>
              <Button
                type="primary"
                icon={<BookOutlined />}
                onClick={() => setPreMarketVisible(true)}
                className="pre-market-btn"
              >
                盘前必读
              </Button>
              <Button
                type="primary"
                icon={<CalendarOutlined />}
                onClick={() => setTodayPlanVisible(true)}
                className="today-plan-btn"
              >
                今日计划
              </Button>
              <Button
                type="primary"
                icon={<BellOutlined />}
                onClick={() => setMajorEventReminderVisible(true)}
                className="major-event-btn"
              >
                大事提醒
              </Button>
              <span className="debug-switch" style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer',
                userSelect: 'none',
                padding: '4px 8px',
                borderRadius: '6px',
                transition: 'background-color 0.2s ease',
              }}
              >
                <Switch
                  size="small"
                  checked={debugEnabled}
                  onChange={setDebugEnabled}
                  style={{
                    backgroundColor: debugEnabled ? '#1677ff' : '#dcdfe6',
                  }}
                />
                <span className="debug-switch-label" style={{
                  fontSize: 12,
                  color: '#4e5969',
                  fontWeight: 500,
                  letterSpacing: '0.3px',
                }}>
                  Debug
                </span>
              </span>
            </div>
          </Header>
        </div>
        <Content className="app-content">
          <div className="content-inner">
            <Outlet />
          </div>
        </Content>
      </Layout>

      <Modal
        title={<span><BookOutlined style={{ color: getThemeColor(), marginRight: '8px' }} />盘前必读精华</span>}
        open={preMarketVisible}
        onCancel={() => setPreMarketVisible(false)}
        footer={null}
        width={1400}
        centered
        className="pre-market-modal"
      >
        <PreMarketReading />
      </Modal>
      <Modal
        title={<span><GlobalOutlined style={{ color: getThemeColor(), marginRight: '8px' }} />全局分析</span>}
        open={globalAnalysisVisible}
        onCancel={() => setGlobalAnalysisVisible(false)}
        footer={[
          <Button key="feeling" icon={<FileTextOutlined />} onClick={openPersonalFeelingFromGlobal}>
            打开个人感受记录
          </Button>,
        ]}
        width={1200}
        centered
        bodyStyle={{
          maxHeight: '800px',
          overflowY: 'auto'
        }}
      >
        <GlobalAnalysis />
      </Modal>
      <Modal
        title={<span><CalendarOutlined style={{ color: getThemeColor(), marginRight: '8px' }} />今日交易计划 - {dayjs().format('YYYY-MM-DD')}</span>}
        open={todayPlanVisible}
        onCancel={() => {
          if (todayPlanModified) {
            Modal.confirm({
              title: '有未保存的修改',
              content: '今日计划有未保存的修改，确定要关闭吗？',
              okText: '放弃修改并关闭',
              okType: 'danger',
              cancelText: '继续编辑',
              onOk: () => {
                setTodayPlanModified(false);
                setTodayPlanVisible(false);
              },
            });
          } else {
            setTodayPlanVisible(false);
          }
        }}
        footer={null}
        width={1200}
        centered
        bodyStyle={{
          maxHeight: '800px',
          overflowY: 'auto'
        }}
      >
        <TodayPlan onModifiedChange={setTodayPlanModified} />
      </Modal>
      <Modal
        title={<span><BellOutlined style={{ color: getThemeColor(), marginRight: '8px' }} />大事提醒</span>}
        open={majorEventReminderVisible}
        onCancel={() => setMajorEventReminderVisible(false)}
        footer={null}
        width={1200}
        centered
        destroyOnClose
        bodyStyle={{
          maxHeight: '800px',
          overflowY: 'auto'
        }}
      >
        <MajorEventReminder />
      </Modal>
      <Modal
        title={<span><WarningOutlined style={{ color: '#fa8c16', marginRight: '8px' }} />今日买点命中已屏蔽</span>}
        open={!!buyPointBlockedInfo}
        onCancel={() => setBuyPointBlockedInfo(null)}
        footer={[
          <Button key="ok" type="primary" onClick={() => setBuyPointBlockedInfo(null)}>我知道了</Button>,
        ]}
        width={560}
        centered
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ padding: '10px 12px', background: '#fff7e6', border: '1px solid #ffd591', borderRadius: 6 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>屏蔽原因</div>
            <div style={{ color: 'rgba(0,0,0,0.75)' }}>{buyPointBlockedInfo?.reason || '当日已发生情绪快进快出 10:00 强制卖出，当日禁止二次买入'}</div>
          </div>
          <div style={{ color: 'rgba(0,0,0,0.65)', fontSize: 13 }}>
            依据「{buyPointBlockedInfo?.strategyName || '3日涨幅最大&三日情绪-30快进快出'}」策略规则：强卖 / 止损当日禁止二次买入（哪怕买点再次触发也不买）。
            今日盘中其余买点前置条件虽已全部通过，但为保证实盘操作与回测策略完全一致，今日买点命中通知已被屏蔽。
          </div>
          {buyPointBlockedInfo?.bucket != null && (
            <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>
              通知时间桶：{String(buyPointBlockedInfo.bucket).slice(0, 2)}:{String(buyPointBlockedInfo.bucket).slice(2, 4)}
            </div>
          )}
        </div>
      </Modal>

      {location.pathname !== '/training_camp' && <FloatingStockPosition onOutflowDetected={handleOutflowDetected} />}
      {/* 全局买点 / 卖点诊断弹窗卡片：后端命中推送 open:true 时右下角弹出，全页面生效 */}
      <GlobalDiagnosisAlert />
      {/* 板块强度突破 30 分全局提示：每 1 分钟轮询强度分时数据 */}
      <BlockStrengthAlert />
      {/* 大盘放量 + 创业板/科创板 1 分钟急拉 全局弹窗：实时并行重算 20 个重点板块涨幅 */}
      <MarketSurgeAlert />
      {/* 龙二波：情绪游资-极致胜率候选监控，命中「强度−差劲 ≥ 30」自动弹抽屉提示 */}
      {/* 专注交易（/opening_battle）下同样展示右侧悬浮组件（龙二波 / 监控 / 策略，2026-11-14 用户要求） */}
      {location.pathname !== '/training_camp' && <FloatingLongErBo />}
      {location.pathname !== '/training_camp' && <FloatingMonitorAlarm />}
      {location.pathname !== '/training_camp' && <FloatingStrategyCenter />}
      {location.pathname !== '/training_camp' && <FloatingStockViewer />}
      {debugEnabled && <DebugPanel />}
      <FloatingTechEmotion />
      <ClosePipeline />

      {/* 意志力锻炼弹窗：全屏遮罩 + 居中大字，15 秒自动关闭 */}
      {willpowerModalVisible && (
        <div className="willpower-modal-overlay">
          <div className="willpower-modal-content">
            <div className="willpower-modal-title" style={{ fontSize: 38, fontWeight: 'bold', marginBottom: 16, color: 'green' }}>
              亏损的来源是你不敢让自己踏空！
            </div>
            <div className="willpower-modal-subtitle" style={{ fontSize: 22, marginBottom: 16, color: '#666' }}>
              盈亏同源：赔率越大的时候胜率越小，亏损的概率越高。你需要牺牲一些赔率来换取更高的胜率，这就是耐心和定力的重要性！
            </div>
            <div className="willpower-modal-subtitle" style={{ fontSize: 24, marginBottom: 16, color: '#ccc' }}>
              患得当先患失：毛选中的主动性和灵活性的前提就是要敢于放手、敢于舍弃。什么都不想放手，就没有主动权！要集中注意力，敢于抓住一端，放掉另外一端。
            </div>
            <div className="willpower-modal-text"  style={{ fontSize: 24 }}>
              短线之道，在于两点；先寻辨识，再看择时；<br/>
              辨识候选，研报涨幅；盘中择时，以赔换胜；<br/>
              科技择时，大盘瞬爆；龙头择时，自身节奏；<br/>
              主线龙头，拒绝杂毛；敢于追高，惯性漂移；<br/>
              耐心定力，确定收敛；情绪周期，一周一次；<br/>
              场外利好，提高胜率；模式信号，运动游击；<br/>
              既要又要，虚假安全；极致审美，非它不可！
            </div>
            <div className="willpower-modal-desc">
              极其确定的个股、极其确定的行情、极其确定的模式。等大盘极其确定的拉升、等模式给出信号、等研报极其确定的推荐个股这三种情况再出手。运动游击战，短时间内打完就走，一般持仓最多也就 3-4 天。
              <br />
              <br />
              锚定主线，不看支线。锚定龙头，不看补涨。 <br />
              把每一笔交易都做好，<span style={{ fontWeight: 'bold', color: 'purple' }}>以胜率为主，不要被赔率诱惑</span>，能吃到多少利润算多少，积小胜为大胜。
               <br />把确定性拉满，不要被噪音蛊惑，<span style={{ fontWeight: 'bold', color: 'purple' }}>一周最多出手两次</span>。
               <br /><br />
               大盘放量大涨 or 最近赚钱较多的时候就会放松警惕，随意出手，这个一定要警惕！
            </div>
            <div className="willpower-modal-tip">点击页面任意处或按空格键关闭</div>
          </div>
        </div>
      )}

      {/* 删除持仓股资金净流出警示弹窗 */}
      {outflowWarningVisible && (
        <div
          className={`outflow-warning-popup ${outflowWarningMinimized ? 'minimized' : ''}`}
        >
          {outflowWarningMinimized ? (
            <div
              className="outflow-warning-minimized"
              onClick={() => setOutflowWarningMinimized(false)}
            >
              <WarningOutlined className="outflow-warning-minimized-icon" />
              <span className="outflow-warning-minimized-text">资金净流出</span>
              <span className="outflow-warning-minimized-countdown">{formatCountdown(countdownSeconds)}</span>
            </div>
          ) : (
            <div className="outflow-warning-full">
              <div className="outflow-warning-header">
                <WarningOutlined className="outflow-warning-header-icon" />
                <span className="outflow-warning-title">资金净流出警示</span>
                <MinusOutlined
                  className="outflow-warning-minimize-btn"
                  onClick={() => setOutflowWarningMinimized(true)}
                />
              </div>
              <div className="outflow-warning-body">
                <div className="outflow-warning-message">
                  当前资金正在净流出，不要因为部分个股冲高就新开仓股票，请耐心等待 <strong>20min</strong> 之后再做判断。
                </div>
              </div>
              <div className="outflow-warning-countdown-row">
                <span className="outflow-warning-countdown-label">倒计时</span>
                <span className="outflow-warning-countdown-value">{formatCountdown(countdownSeconds)}</span>
              </div>
              <div className="outflow-warning-footer">
                <Button size="small" onClick={stopOutflowWarning}>
                  我知道了
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 主力资金流出警告弹窗 */}
      <Modal
        title={<span><AlertOutlined style={{ color: '#f5222d', marginRight: '8px' }} />🚨 主力资金持续流出警告</span>}
        open={showMainMoneyAlert}
        onCancel={() => setShowMainMoneyAlert(false)}
        footer={null}
        width={600}
        centered
        closable={false}
        maskClosable={false}
        className="main-money-alert-modal"
      >
        <div style={{ padding: '20px', textAlign: 'center' }}>
          <div style={{ fontSize: '18px', lineHeight: '1.8', color: '#333', marginBottom: '24px' }}>
            <p style={{
              fontSize: '20px',
              fontWeight: 'bold',
              color: '#f5222d',
              padding: '16px 20px',
              margin: '0 0 16px 0'
            }}>
              🚨 主力资金在最近15分钟内<span style={{ color: '#26cf13ff' }}>持续流出!</span>
            </p>
            <p style={{
              fontSize: '16px',
              color: '#595959',
              lineHeight: '2',
              marginBottom: '12px'
            }}>
              ⚠️ <strong style={{ color: '#262626' }}>短期趋势已不可逆转</strong>
            </p>
            <p style={{
              fontSize: '16px',
              color: '#595959',
              lineHeight: '2',
              marginBottom: '12px'
            }}>
              📉 请<strong style={{ color: '#f5222d' }}>立即卖出</strong>手中持仓，尾盘再接回
            </p>
            <p style={{
              fontWeight: 'bold',
              fontSize: '18px',
              color: 'orange',
              lineHeight: '2',
              marginBottom: '20px',
              fontStyle: 'italic'
            }}>
              💡 不要怕卖飞，只做正确的操作，盈亏交给天意！
            </p>
          </div>
          <div style={{ display: 'flex', gap: '16px', justifyContent: 'center' }}>
            <Button
              type="primary"
              size="large"
              onClick={() => setShowMainMoneyAlert(false)}
            >
              我知道了
            </Button>
            <Button
              type="default"
              size="large"
              onClick={() => {
                setAlertCooldownEnd(Date.now() + 30 * 60 * 1000);
                setShowMainMoneyAlert(false);
              }}
            >
              不再提示（30分钟）
            </Button>
          </div>
        </div>
      </Modal>

      {/* 沪深300ETF易方达放量监控弹窗 */}
      <Modal
        title={<span><FireOutlined style={{ color: '#fa541c', marginRight: '8px' }} />宽基 ETF 大幅度放量</span>}
        open={etfVolumeAlertVisible}
        onCancel={() => setEtfVolumeAlertVisible(false)}
        footer={[
          <Button key="ok" type="primary" onClick={() => setEtfVolumeAlertVisible(false)}>
            我知道了
          </Button>,
          <Button
            key="cooldown"
            type="default"
            onClick={() => {
              etfVolumeCooldownEndRef.current = Date.now() + 30 * 60 * 1000;
              setEtfVolumeAlertVisible(false);
            }}
          >
            不再提示（30分钟）
          </Button>,
        ]}
        width={500}
        centered
      >
        <div style={{ padding: '8px 0' }}>
          <p style={{
            fontWeight: 'bold',
            fontSize: '18px',
            color: '#fa541c',
            lineHeight: '2',
            marginBottom: '12px'
          }}>
            沪深300ETF易方达（510310）连续 2 分钟成交额 ≥ 3 亿，大幅放量！
          </p>
          {etfVolumeAlertInfo && (
            <p style={{ color: '#595959', fontSize: 14, lineHeight: 1.8, marginBottom: 8 }}>
              {etfVolumeAlertInfo.timeA} 成交额 {(etfVolumeAlertInfo.amountA / 1e8).toFixed(2)} 亿；
              {etfVolumeAlertInfo.timeB} 成交额 {(etfVolumeAlertInfo.amountB / 1e8).toFixed(2)} 亿
            </p>
          )}
        </div>
      </Modal>

      {/* 9:40推荐购买弹窗 */}
      <Modal
        title={<span><ThunderboltOutlined style={{ color: '#faad14', marginRight: '8px' }} />🔥 竞价高开推荐购买</span>}
        open={buyRecommendationVisible}
        onCancel={() => setBuyRecommendationVisible(false)}
        footer={[
          <Button key="ok" type="primary" onClick={() => setBuyRecommendationVisible(false)}>
            我知道了
          </Button>,
        ]}
        width={500}
        centered
      >
        <div style={{ padding: '8px 0' }}>
          <div style={{ marginBottom: 16, color: '#595959', fontSize: 14, lineHeight: 1.8 }}>
            {buyRecommendationReason}
          </div>
          <div style={{ marginBottom: 12, color: '#fa8c16', fontSize: 15, fontWeight: 600 }}>
            🚀 以下个股开盘涨幅超过2%，建议关注：
          </div>
          {buyRecommendationStocks.map((stock, idx) => (
            <div
              key={stock.code}
              style={{
                border: '1px solid #ffd666',
                borderRadius: 8,
                padding: '10px 14px',
                marginBottom: idx < buyRecommendationStocks.length - 1 ? 8 : 0,
                background: '#fffbe6',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div>
                <span style={{ fontWeight: 600, fontSize: 15, color: '#d46b08' }}>{stock.stockName}</span>
                <span style={{ color: '#8c8c8c', fontSize: 13, marginLeft: 8 }}>{stock.code}</span>
              </div>
              <div style={{ textAlign: 'right' }}>
                {stock.change !== undefined && (
                  <span style={{ color: '#cf1322', fontWeight: 600, fontSize: 15 }}>
                    +{stock.change?.toFixed(2)}%
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </Modal>

      {/* 个人感受记录弹窗（三列：情绪记录 + AI行情总结 + AI资金总结） */}
      <PersonalFeelingModal
        visible={personalFeelingVisible}
        date={personalFeelingDate}
        records={personalFeelingRecords}
        saving={personalFeelingSaving}
        onFeelingChange={handleFeelingChange}
        onSave={handleSavePersonalFeeling}
        onCancel={() => setPersonalFeelingVisible(false)}
      />

      {/* 主题色选择弹窗 */}
      <Modal
        title={<span><BgColorsOutlined style={{ color: 'var(--theme-color, #1890ff)', marginRight: '8px' }} />主题色切换</span>}
        open={themePickerVisible}
        onCancel={() => setThemePickerVisible(false)}
        footer={null}
        width={860}
        centered
        className="theme-picker-modal"
      >
        <div className="theme-picker-body">
          <div className="theme-picker-tip">选择喜欢的主题色，左侧菜单及按钮阴影将同步切换。</div>
          <div className="theme-picker-grid">
            {THEME_COLORS.map((theme) => {
              const isActive = currentTheme.key === theme.key;
              return (
                <Tooltip key={theme.key} title={theme.name}>
                  <div
                    className={`theme-picker-item${isActive ? ' theme-picker-item-active' : ''}`}
                    onClick={() => handleSelectTheme(theme)}
                  >
                    <div
                      className="theme-picker-swatch"
                      style={{
                        background: theme.primary,
                        boxShadow: `0 6px 16px rgba(${theme.rgb}, 0.35)`,
                      }}
                    >
                      {isActive && <CheckOutlined className="theme-picker-check" />}
                    </div>
                    <div className="theme-picker-name">{theme.name}</div>
                  </div>
                </Tooltip>
              );
            })}
            {THEME_GRADIENTS.map((gradient) => {
              const isActive = currentTheme.key === `gradient_${gradient.key}`;
              const gradientCss = `linear-gradient(135deg, ${gradient.colors.join(', ')})`;
              return (
                <Tooltip key={gradient.key} title={`${gradient.name}（${gradient.colors.join(' · ')}）`}>
                  <div
                    className={`theme-picker-item${isActive ? ' theme-picker-item-active' : ''}`}
                    onClick={() => handleSelectGradient(gradient)}
                  >
                    <div
                      className="theme-picker-swatch"
                      style={{ background: gradientCss }}
                    >
                      {isActive && <CheckOutlined className="theme-picker-check" />}
                    </div>
                    <div className="theme-picker-name">{gradient.name}</div>
                  </div>
                </Tooltip>
              );
            })}
            {/* 使用盯盘背景色：直接采用盯盘页当前主题包的页面背景色（pageBg） */}
            <Tooltip title={`使用盯盘页当前背景色：${dingpanPageBg}`}>
              <div
                className={`theme-picker-item${currentTheme.key === 'dingpanBg' ? ' theme-picker-item-active' : ''}`}
                onClick={handleUseDingpanBg}
              >
                <div
                  className="theme-picker-swatch"
                  style={{ background: dingpanPageBg }}
                >
                  {currentTheme.key === 'dingpanBg' && <CheckOutlined className="theme-picker-check" />}
                </div>
                <div className="theme-picker-name">使用盯盘背景色</div>
              </div>
            </Tooltip>
          </div>
          <div className="theme-picker-divider">
            <span className="theme-picker-divider-text">Toast 提示背景色</span>
          </div>
          <div className="theme-picker-grid">
            {TOAST_BG_COLORS.map((color) => {
              const isToastActive = toastBgColor.key === color.key;
              return (
                <Tooltip key={color.key} title={`Toast 提示背景色 · ${color.name}`}>
                  <div
                    className={`theme-picker-item${isToastActive ? ' theme-picker-item-active' : ''}`}
                    onClick={() => handleSelectToastBg(color)}
                  >
                    <div
                      className="theme-picker-swatch"
                      style={{ background: color.hex }}
                    >
                      {isToastActive && <CheckOutlined className="theme-picker-check" />}
                    </div>
                    <div className="theme-picker-name">{color.name}</div>
                  </div>
                </Tooltip>
              );
            })}
          </div>
          <div className="theme-picker-divider">
            <span className="theme-picker-divider-text">自定义颜色</span>
          </div>
          <div className="theme-picker-custom-section">
            <div className="theme-picker-custom-label">自由选择颜色和透明度</div>
            <div className="theme-picker-custom-picker">
              <ColorPicker
                showAlpha
                value={customColor.alpha < 1
                  ? `rgba(${hexToRgb(customColor.hex).r}, ${hexToRgb(customColor.hex).g}, ${hexToRgb(customColor.hex).b}, ${customColor.alpha})`
                  : customColor.hex
                }
                onChange={handleCustomColorChange}
                className="custom-color-picker"
              />
            </div>
            <div className="theme-picker-custom-preview">
              <div
                className="theme-picker-custom-preview-swatch"
                style={{
                  background: `linear-gradient(135deg, ${currentTheme.gradientStart} 0%, ${currentTheme.gradientMid} 50%, ${currentTheme.gradientEnd} 100%)`,
                }}
              />
              <div className="theme-picker-custom-preview-info">
                <div className="theme-picker-custom-preview-color">
                  <span className="preview-label">当前颜色:</span>
                  <span className="preview-value">{currentTheme.primary}</span>
                </div>
                <div className="theme-picker-custom-preview-alpha">
                  <span className="preview-label">透明度:</span>
                  <span className="preview-value">{Math.round(customColor.alpha * 100)}%</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Modal>
    </Layout>
  );
}

export default App;
