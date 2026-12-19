import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

// 设计令牌：所有界面颜色与字体统一从这里取值，不要在组件里写散落色值。
// 语义约定：ultramarine 只用于可交互元素；signal 只用于"链路已建立/已验证"状态；
// danger 只用于错误与恢复提示；accentMuted 是顶栏仪器按钮的弱化交互色；
// subtle 是次级表面。暗色 void #080B12 与启动图、app.config 保持一致；
// 相机取景区（扫码容器/取景框/连接遮罩）不参与主题，恒暗。
// 组件经 useTheme() 取主题（含 colors 与 type），StyleSheet 须由 createStyles(theme) 工厂生成。

export type ThemeMode = 'light' | 'dark';

export interface ThemeColors {
  void: string;
  panel: string;
  panelDeep: string;
  hairline: string;
  text: string;
  dim: string;
  faint: string;
  ultramarine: string;
  ultramarineSoft: string;
  signal: string;
  signalSoft: string;
  danger: string;
  dangerSoft: string;
  onAccent: string;
  /** 顶栏小按钮（返回/刷新/主题切换）的文字与图标色 */
  accentMuted: string;
  /** 次级表面底色（次按钮、次要卡片） */
  subtle: string;
  /** 按压反馈透明度（不是颜色） */
  pressed: number;
}

export const darkColors: ThemeColors = {
  void: '#080B12',
  panel: '#0F1523',
  panelDeep: '#0A0E19',
  hairline: '#232E45',
  text: '#E9EDF5',
  dim: '#93A0B9',
  faint: '#5C6880',
  ultramarine: '#3D6EFF',
  ultramarineSoft: 'rgba(61,110,255,0.16)',
  signal: '#3ECF8E',
  signalSoft: 'rgba(62,207,142,0.14)',
  danger: '#FF8A80',
  dangerSoft: 'rgba(255,138,128,0.12)',
  onAccent: '#FFFFFF',
  accentMuted: '#9DB8FF',
  subtle: 'rgba(255,255,255,0.04)',
  pressed: 0.78,
};

export const lightColors: ThemeColors = {
  void: '#F3F5FA',
  panel: '#FFFFFF',
  panelDeep: '#E9EDF5',
  hairline: '#D8DEEA',
  text: '#141922',
  dim: '#5A6577',
  faint: '#8C96A8',
  // 浅色底上加深以保证交互文字对比度。
  ultramarine: '#2E5BE8',
  ultramarineSoft: 'rgba(46,91,232,0.10)',
  signal: '#0E9F6E',
  signalSoft: 'rgba(14,159,110,0.10)',
  danger: '#D92D20',
  dangerSoft: 'rgba(217,45,32,0.10)',
  onAccent: '#FFFFFF',
  accentMuted: '#2E5BE8',
  subtle: 'rgba(10,20,40,0.05)',
  pressed: 0.78,
};

// 终端等宽栈：iOS 用 Menlo，Android 与 Web 落到系统 monospace。
export const monoFont = Platform.select({
  ios: 'Menlo',
  default: 'monospace',
}) as string;

export function createType(colors: ThemeColors) {
  return {
    display: { color: colors.text, fontSize: 32, fontWeight: '800' as const, letterSpacing: -0.6 },
    title: { color: colors.text, fontSize: 22, fontWeight: '700' as const, letterSpacing: -0.3 },
    body: { color: colors.dim, fontSize: 15, lineHeight: 22 },
    monoEyebrow: {
      color: colors.faint,
      fontFamily: monoFont,
      fontSize: 12,
      letterSpacing: 0.8,
    },
    monoReadout: {
      color: colors.dim,
      fontFamily: monoFont,
      fontSize: 12.5,
      lineHeight: 19,
    },
  };
}

export type TypeStyles = ReturnType<typeof createType>;

export interface Theme {
  mode: ThemeMode;
  colors: ThemeColors;
  type: TypeStyles;
}

export function createTheme(mode: ThemeMode): Theme {
  const colors = mode === 'light' ? lightColors : darkColors;
  return { mode, colors, type: createType(colors) };
}

interface ThemeContextValue {
  theme: Theme;
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}

// 默认值取暗色：未包 Provider 的调用方（主要是测试环境）保持既有暗色观感。
const ThemeContext = createContext<ThemeContextValue>({
  theme: createTheme('dark'),
  mode: 'dark',
  setMode: () => {},
});

type ThemeProviderProps = {
  initialMode?: ThemeMode;
  onModeChange?: (mode: ThemeMode) => void;
  children: ReactNode;
};

export function ThemeProvider({ initialMode = 'dark', onModeChange, children }: ThemeProviderProps) {
  const [mode, setModeState] = useState<ThemeMode>(initialMode);

  const setMode = useCallback(
    (next: ThemeMode) => {
      setModeState(next);
      onModeChange?.(next);
    },
    [onModeChange],
  );

  const value = useMemo(() => ({ theme: createTheme(mode), mode, setMode }), [mode, setMode]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
