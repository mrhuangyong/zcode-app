import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { BackHandler, Linking, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { WebViewProps } from 'react-native-webview';
import RemoteShell from './RemoteShell';
import AuthBrowserModal from './AuthBrowserModal';
import { ThemeProvider } from '../lib/theme';

jest.mock('expo-keep-awake', () => ({ useKeepAwake: jest.fn() }));

const mockReload = jest.fn();
const mockClearCache = jest.fn();
const mockGoBack = jest.fn();
const mockInjectJavaScript = jest.fn();
const mockWebViewImpl: jest.Mock = jest.fn(() => null);

jest.mock('react-native-webview', () => {
  const React = jest.requireActual('react');
  return {
    __esModule: true,
    // forwardRef 让 mock 能接收 ref 并暴露 reload/goBack/injectJavaScript，供顶栏刷新、
    // 返回键与诊断探针等 imperative 调用断言。
    default: React.forwardRef(function WebViewMock(props: WebViewProps, ref: React.Ref<unknown>) {
      mockWebViewImpl(props);
      React.useImperativeHandle(ref, () => ({
        reload: mockReload,
        clearCache: mockClearCache,
        goBack: mockGoBack,
        injectJavaScript: mockInjectJavaScript,
      }));
      return null;
    }),
  };
});

jest.mock('./AuthBrowserModal', () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));

jest.mock('react-native-safe-area-context', () => {
  const React = jest.requireActual('react');
  return {
    SafeAreaView: jest.fn(({ children }) => <>{children}</>),
  };
});
const webViewMock = mockWebViewImpl;
const safeAreaViewMock = SafeAreaView as unknown as jest.Mock;
const authBrowserMock = AuthBrowserModal as unknown as jest.Mock;

const remoteUrl =
  'https://zcode.z.ai/remote/v4?sid=session-id&hash=encoded%2Fvalue%3D&t=1&mid=mid&name=Mac.local&app_version=3.7.7';

function renderShell(overrides: Partial<Parameters<typeof RemoteShell>[0]> = {}) {
  return render(
    <RemoteShell
      remoteUrl={remoteUrl}
      deviceName="Mac.local"
      onExit={jest.fn()}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  webViewMock.mockClear();
  authBrowserMock.mockClear();
  mockReload.mockClear();
  mockClearCache.mockClear();
  mockGoBack.mockClear();
  mockInjectJavaScript.mockClear();
});

describe('RemoteShell', () => {
  it('loads the official remote app with full browser capabilities', async () => {
    await renderShell();

    const props = webViewMock.mock.calls[0][0];
    expect(props.source).toEqual({ uri: remoteUrl });
    expect(props.javaScriptEnabled).toBe(true);
    expect(props.domStorageEnabled).toBe(true);
    expect(props.sharedCookiesEnabled).toBe(true);
    expect(props.allowsInlineMediaPlayback).toBe(true);
    expect(props.originWhitelist).toEqual(expect.arrayContaining(['https://zcode.z.ai', 'about:*', 'data:*', 'blob:*']));
  });

  it('keeps WebView content below the system status bar', async () => {
    await renderShell();

    expect(safeAreaViewMock).toHaveBeenCalledWith(
      expect.objectContaining({
        edges: expect.arrayContaining(['top']),
      }),
      undefined,
    );
  });

  it('returns to the device list from the shell header', async () => {
    const onExit = jest.fn();
    await renderShell({ onExit });

    await fireEvent.press(screen.getByTestId('back-to-devices'));

    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('shows the active device name in the header', async () => {
    await renderShell({ deviceName: 'Studio Mac' });

    expect(screen.getByText('Studio Mac')).toBeTruthy();
  });

  it('renders a header refresh button for reloading the remote page', async () => {
    await renderShell();

    expect(screen.getByTestId('refresh-button')).toBeTruthy();
    expect(screen.getByLabelText('刷新页面')).toBeTruthy();
  });

  it('reloads the WebView bypassing cache when the header refresh button is pressed', async () => {
    await renderShell();

    expect(mockClearCache).not.toHaveBeenCalled();
    expect(mockReload).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('refresh-button'));

    expect(mockClearCache).toHaveBeenCalledWith(true);
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('renders the theme toggle in the shell header', async () => {
    await renderShell();

    expect(screen.getByTestId('theme-toggle')).toBeTruthy();
    // Context 默认暗色：按钮应提示切往明亮。
    expect(screen.getByLabelText('切换明亮主题')).toBeTruthy();
  });

  it('toggles the theme through the header button', async () => {
    const onModeChange = jest.fn();
    await render(
      <ThemeProvider initialMode="dark" onModeChange={onModeChange}>
        <RemoteShell remoteUrl={remoteUrl} deviceName="Mac.local" onExit={jest.fn()} />
      </ThemeProvider>,
    );

    await fireEvent.press(screen.getByTestId('theme-toggle'));

    expect(onModeChange).toHaveBeenCalledWith('light');
    expect(screen.getByLabelText('切换黑暗主题')).toBeTruthy();
  });

  it('uses the navigation policy for WebView and external links', async () => {
    await renderShell();

    const decide = webViewMock.mock.calls[0][0].onShouldStartLoadWithRequest;

    expect(decide({ url: remoteUrl })).toBe(true);
    expect(decide({ url: 'https://docs.z.ai/legal-agreement/terms-of-use' })).toBe(false);
    expect(decide({ url: 'javascript:alert(1)' })).toBe(false);
  });

  it('keeps an arbitrary home origin in the WebView and externalizes cross-origin links', async () => {
    const selfHostedUrl = 'http://192.168.1.10:8080/remote?sid=1';
    await renderShell({ remoteUrl: selfHostedUrl });

    const props = webViewMock.mock.calls[0][0];
    expect(props.source).toEqual({ uri: selfHostedUrl });
    expect(props.originWhitelist).toEqual(
      expect.arrayContaining(['http://192.168.1.10:8080', 'about:*', 'data:*', 'blob:*']),
    );

    const decide = props.onShouldStartLoadWithRequest;
    expect(decide({ url: 'http://192.168.1.10:8080/session' })).toBe(true);
    expect(decide({ url: 'https://other.example.net/help' })).toBe(false);
    expect(decide({ url: 'https://chat.z.ai/api/oauth/authorize?client_id=1' })).toBe(false);
  });

  it('navigates the main WebView for same-origin popups of an arbitrary home origin', async () => {
    const selfHostedUrl = 'http://192.168.1.10:8080/remote?sid=1';
    await renderShell({ remoteUrl: selfHostedUrl });

    const props = webViewMock.mock.calls[0][0];

    await act(async () => {
      props.onOpenWindow({ nativeEvent: { targetUrl: 'http://192.168.1.10:8080/session' } });
    });

    const lastCall = webViewMock.mock.calls.at(-1)[0];
    expect(lastCall.source).toEqual({ uri: 'http://192.168.1.10:8080/session' });

    await act(async () => {
      props.onOpenWindow({ nativeEvent: { targetUrl: 'https://other.example.net/help' } });
    });

    expect(webViewMock.mock.calls.at(-1)[0].source).toEqual({ uri: 'http://192.168.1.10:8080/session' });
  });

  it('opens OAuth authorize URLs in the in-app auth browser instead of the system browser', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await renderShell();

    const decide = webViewMock.mock.calls[0][0].onShouldStartLoadWithRequest;
    const authorizeUrl = 'https://chat.z.ai/api/oauth/authorize?client_id=1&state=abc';

    expect(decide({ url: authorizeUrl })).toBe(false);
    expect(openURL).not.toHaveBeenCalledWith(authorizeUrl);

    await waitFor(() => expect(authBrowserMock).toHaveBeenCalledWith(
      expect.objectContaining({ visible: true, initialUrl: authorizeUrl }),
      undefined,
    ));
    openURL.mockRestore();
  });

  it('routes target=_blank windows through the navigation policy', async () => {
    await renderShell();

    const props = webViewMock.mock.calls[0][0];
    expect(props.setSupportMultipleWindows).toBe(false);

    await act(async () => {
      props.onOpenWindow({ nativeEvent: { targetUrl: 'https://bigmodel.cn/login?redirect_uri=x' } });
    });

    expect(authBrowserMock).toHaveBeenCalledWith(
      expect.objectContaining({ visible: true, initialUrl: 'https://bigmodel.cn/login?redirect_uri=x' }),
      undefined,
    );

    const lastCall = webViewMock.mock.calls.at(-1)[0];
    expect(lastCall.source).toEqual({ uri: remoteUrl });
  });

  it('shows the browser-login hint only while the page is the sign-in screen', async () => {
    await renderShell();

    expect(screen.queryByTestId('login-hint-banner')).toBeNull();

    const props = webViewMock.mock.calls[0][0];
    await act(async () => {
      props.onNavigationStateChange({ url: remoteUrl, title: 'ZCode - Web Remote Control Sign In', canGoBack: false });
    });

    expect(screen.getByTestId('login-hint-banner')).toBeTruthy();

    await act(async () => {
      props.onNavigationStateChange({ url: remoteUrl, title: 'ZCode - Web Remote Control', canGoBack: true });
    });

    expect(screen.queryByTestId('login-hint-banner')).toBeNull();
  });

  it('hands file downloads to the system browser or download handler', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await act(async () => {});
    openURL.mockClear();
    await renderShell();

    const props = webViewMock.mock.calls[0][0];
    const event = {
      nativeEvent: { downloadUrl: remoteUrl },
    } as Parameters<NonNullable<WebViewProps['onFileDownload']>>[0];

    await act(async () => {
      props.onFileDownload?.(event);
    });

    expect(openURL).toHaveBeenCalledWith(remoteUrl);
    openURL.mockRestore();
  });

  it('injects the browser shim and reader top fix, keeping the probe dormant by default', async () => {
    await renderShell();

    const props = webViewMock.mock.calls[0][0];
    expect(props.injectedJavaScriptBeforeContentLoaded).toContain('oauth_pending_logins');
    // 阅读页顶部预留压缩：选择器级覆盖 header.preview-head（唯一已验证有效的规则）。
    expect(props.injectedJavaScriptBeforeContentLoaded).toContain('header.preview-head');
    expect(props.injectedJavaScriptBeforeContentLoaded).toContain('padding-top:0!important');
    // 不得隐藏工作台首页的页面顶栏：它装着账号按钮，v1.0.27 的隐藏已撤回。
    expect(props.injectedJavaScriptBeforeContentLoaded).not.toContain('home-top');
    // 诊断探针默认关闭，长按设备名后才注入。
    expect(props.injectedJavaScriptBeforeContentLoaded).not.toContain('DOMPROBE');
  });

  it('toggles the DOM probe via a long press on the header identity', async () => {
    await renderShell();

    expect(screen.queryByTestId('dom-probe-banner')).toBeNull();
    // 挂载时的关闭分支会注入一次禁用标志（无害），清零后只看开关动作本身。
    mockInjectJavaScript.mockClear();

    await act(async () => {
      fireEvent(screen.getByTestId('header-identity'), 'longPress');
    });

    // 开启：向当前页面即时注入探针，且随后页面加载保持。
    expect(mockInjectJavaScript).toHaveBeenCalledWith(expect.stringContaining("postMessage('DOMPROBE::'"));
    // 探针带标尺：在网页视口第 0 像素画红线，用于区分空白在网页内还是 WebView 外。
    expect(mockInjectJavaScript).toHaveBeenCalledWith(expect.stringContaining('__zcode_probe_ruler__'));
    expect(mockInjectJavaScript).toHaveBeenCalledWith(expect.stringContaining('top:0!important'));
    const lastCall = webViewMock.mock.calls.at(-1)[0];
    expect(lastCall.injectedJavaScriptBeforeContentLoaded).toContain("postMessage('DOMPROBE::'");

    await act(async () => {
      lastCall.onMessage({ nativeEvent: { data: 'DOMPROBE::viewport 375x800' } });
    });
    expect(screen.getByTestId('dom-probe-banner')).toBeTruthy();

    await act(async () => {
      fireEvent(screen.getByTestId('header-identity'), 'longPress');
    });
    // 关闭：注入禁用标志，横幅随探针一起清掉。
    expect(mockInjectJavaScript).toHaveBeenCalledWith('window.__domProbeDisabled = true;');
    await act(async () => {});
    expect(screen.queryByTestId('dom-probe-banner')).toBeNull();
  });

  it('disables automatic iOS content inset adjustment to avoid a blank strip under the header', async () => {
    await renderShell();

    const props = webViewMock.mock.calls[0][0];
    // iOS 26 会把 WebView 内容再向下推一段状态栏高度；安全区由 SafeAreaView 负责，
    // WebView 自身必须关闭自动 inset 调整。
    expect(props.automaticallyAdjustContentInsets).toBe(false);
    expect(props.contentInsetAdjustmentBehavior).toBe('never');
  });
});

describe('RemoteShell Android hardware back', () => {
  let backPressHandler: (() => boolean) | null = null;
  const originalPlatformOS = Platform.OS;

  beforeEach(() => {
    // BackHandler 订阅仅在 Android 生效，而 jest-expo 默认以 iOS 平台跑测试。
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    backPressHandler = null;
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      backPressHandler = handler as () => boolean;
      return { remove: jest.fn() };
    });
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    jest.restoreAllMocks();
  });

  it('walks WebView history while the page can go back', async () => {
    const onExit = jest.fn();
    await renderShell({ onExit });

    const props = webViewMock.mock.calls[0][0];
    await act(async () => {
      props.onNavigationStateChange({ url: remoteUrl, title: 'Remote Control', canGoBack: true });
    });

    let handled = false;
    await act(async () => {
      handled = backPressHandler?.() ?? false;
    });

    expect(handled).toBe(true);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(onExit).not.toHaveBeenCalled();
  });

  it('returns to the device list instead of exiting the app once the page is back at the remote home', async () => {
    const onExit = jest.fn();
    await renderShell({ onExit });

    const props = webViewMock.mock.calls[0][0];
    await act(async () => {
      props.onNavigationStateChange({ url: remoteUrl, title: 'Remote Control', canGoBack: false });
    });

    let handled = false;
    await act(async () => {
      handled = backPressHandler?.() ?? false;
    });

    // 必须返回 true 拦截系统默认行为，否则默认会退出整个应用到桌面。
    expect(handled).toBe(true);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(mockGoBack).not.toHaveBeenCalled();
  });
});
