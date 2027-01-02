import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Clipboard,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { SafeAreaView } from 'react-native-safe-area-context';
import WebView, { type WebViewNavigation } from 'react-native-webview';
import { resolveIntentTargetUrl, resolveNavigationTarget } from '../lib/navigation';
import { isHomeOrigin } from '../lib/remote-url';
import { useTheme, monoFont, type Theme } from '../lib/theme';
import AuthBrowserModal from './AuthBrowserModal';
import ErrorScreen from './ErrorScreen';

const WEBVIEW_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

// 登录页（zcode/chat.z.ai/bigmodel）会做 WebView 检测并强制跳系统浏览器，
// 导致 OAuth 回调上下文错乱（"OAuth CSRF 检测失败"）。补齐普通浏览器的特征：
// window.chrome 对象 + 覆写 window.open 为当前窗口导航，让授权流程留在应用内完成。
const BROWSER_SHIM = `
(function() {
  if (!window.chrome) {
    window.chrome = { runtime: {}, loadTimes: function() {}, csi: function() {} };
  }
  window.open = function(url) {
    if (typeof url === 'string' && url.length > 0) {
      window.location.href = url;
    }
    var stub = { closed: false, opener: null, focus: function() {}, close: function() {} };
    Object.defineProperty(stub, 'location', {
      set: function(value) { window.location.href = value; },
      get: function() { return window.location; },
    });
    return stub;
  };
  var CLIENT_ID = 'client_P8X5CMWmlaRO9gyO-KSqtg';
  var reported = {};
  setInterval(function() {
    try {
      var raw = localStorage.getItem('oauth_pending_logins');
      if (!raw) return;
      var list = JSON.parse(raw);
      if (!Array.isArray(list) || !list.length) return;
      var pending = list[list.length - 1];
      if (!pending || !pending.nonce || reported[pending.nonce]) return;
      reported[pending.nonce] = true;
      var stateJson = JSON.stringify({ nonce: pending.nonce, app_return_to: pending.redirectUri || window.location.href });
      var state = btoa(unescape(encodeURIComponent(stateJson)));
      var provider = pending.provider === 'bigmodel'
        ? 'https://bigmodel.cn/login'
        : 'https://chat.z.ai/api/oauth/authorize';
      var query = pending.provider === 'bigmodel'
        ? new URLSearchParams({
            redirect: pending.redirectUri || window.location.href,
            appId: 'zcode',
            state: state,
          })
        : new URLSearchParams({
            redirect_uri: pending.redirectUri || window.location.href,
            response_type: 'code',
            client_id: CLIENT_ID,
            state: state,
          });
      var authorizeUrl = provider + '?' + query.toString();
      if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage('AUTHORIZE::' + authorizeUrl);
      }
    } catch (e) {}
  }, 400);
})();
`;

// 文件阅读页（header.preview-head）在 WebView 内自带 ~54px 顶部预留（padding-top
// 或固定高度底对齐布局，为浏览器/桌面端设计）。应用壳已有自己的顶栏，这份预留
// 在页面上方形成一大段空白（小米设备 DOM 探针实测：header 内部 strong 标题前
// 空置 0~54px）。选择器级 CSS 覆盖压缩它；页面改版后选择器失效则自动无副作用。
//
// 只保留这一条已验证的规则。曾试过把工作台首页的 header.home-top 整条隐藏
// （v1.0.27），但那条顶栏里装着账号按钮，并无证据说明它多余——已撤回。
// 「空白」的成因尚未定论：探针坐标相对 WebView 视口，看不到 WebView 自身是否被
// 原生层下推。长按设备名开启探针会在网页第 0 像素画红线，用于区分这两种情况。
const READER_TOP_FIX = `
(function() {
  var style = document.createElement('style');
  style.textContent =
    'header.preview-head{height:auto!important;min-height:0!important;padding-top:0!important;justify-content:flex-start!important}' +
    'header.preview-head>:empty{display:none!important}' +
    'header.preview-head>.invisible{display:none!important}' +
    'header.preview-head>:first-child{margin-top:0!important}';
  (document.head || document.documentElement).appendChild(style);
})();
`;

// 隐藏诊断工具：长按顶栏设备名开关。注入后周期采样页面顶部 250px 区域的元素
// 结构与盒模型，经 postMessage 回传显示在横幅里，用于定位「页面自带顶部预留」
// 这类布局问题（历史上 preview-head 一例即由此定位）。再次长按即关闭，探针
// 下一跳自我清除，不在页面上留下任何常驻痕迹。
const DOM_PROBE = `
(function() {
  if (window.__domProbeTimer) return;
  // 标尺：钉在网页视口第 0 像素的红色实线。它标出「网页内容从哪里开始」——
  // 红线紧贴原生顶栏下沿 ⇒ 空白在网页内部（CSS 可修）；
  // 红线与顶栏之间有空隙 ⇒ WebView 自身被原生层下推（CSS 永远修不掉）。
  // 不依赖 React 渲染，网页重渲染也不会把它冲掉。
  var ruler = document.createElement('div');
  ruler.id = '__zcode_probe_ruler__';
  ruler.setAttribute('style', 'position:fixed!important;top:0!important;left:0!important;width:100vw!important;height:4px!important;' +
    'background:#ff0000!important;z-index:2147483647!important;pointer-events:none!important;margin:0!important;padding:0!important;' +
    'border:0!important;transform:none!important;display:block!important;visibility:visible!important;opacity:1!important');
  function mountRuler() {
    var host = document.body || document.documentElement;
    if (host && ruler.parentNode !== host) host.appendChild(ruler);
  }
  mountRuler();
  document.addEventListener('DOMContentLoaded', mountRuler);
  var last = '';
  function cls(el) {
    var c = typeof el.className === 'string' ? el.className.split(/\\s+/).slice(0, 5).join('.') : '';
    return c ? '.' + c : '';
  }
  function sample() {
    try {
      if (window.__domProbeDisabled) {
        clearInterval(window.__domProbeTimer);
        window.__domProbeTimer = null;
        if (ruler.parentNode) ruler.parentNode.removeChild(ruler);
        return;
      }
      mountRuler();
      if (!window.ReactNativeWebView) return;
      var w = window.innerWidth;
      var lines = ['viewport ' + w + 'x' + window.innerHeight + ' dpr=' + window.devicePixelRatio];
      for (var y = 10; y <= 250; y += 30) {
        var el = document.elementFromPoint(w / 2, y);
        if (!el) { lines.push('y=' + y + ' null'); continue; }
        var r = el.getBoundingClientRect();
        lines.push('y=' + y + ' <' + el.tagName.toLowerCase() + cls(el) + '> top=' + Math.round(r.top) + ' h=' + Math.round(r.height));
      }
      ['html', 'body', '#root'].forEach(function(sel) {
        var el = document.querySelector(sel);
        if (!el) return;
        var cs = getComputedStyle(el);
        lines.push(sel + ' pt=' + cs.paddingTop + ' mt=' + cs.marginTop + ' top=' + Math.round(el.getBoundingClientRect().top));
      });
      // 顶部空隙归因：定位到「顶部第一条扁条」元素（页面自带顶栏/预留带），
      // 报告它自身 + 全部子元素的盒模型与可见性，再沿 DOM 向上回溯祖先链。
      // 完整类名（不截断）+ 内联 style，便于书写精确的覆盖选择器。
      try {
        var probe = '';
        function desc(el) {
          var cs = getComputedStyle(el);
          var r = el.getBoundingClientRect();
          return '<' + el.tagName.toLowerCase() + '> .' + (typeof el.className === 'string' ? el.className : '').split(/\\s+/).join('.') +
            ' top=' + Math.round(r.top) + ' h=' + Math.round(r.height) + ' w=' + Math.round(r.width) +
            ' pt=' + cs.paddingTop + ' mt=' + cs.marginTop + ' pos=' + cs.position +
            ' vis=' + cs.visibility + ' op=' + cs.opacity + ' disp=' + cs.display + ' z=' + cs.zIndex +
            ' bg=' + cs.backgroundColor + ' jc=' + cs.justifyContent +
            (el.getAttribute('style') ? ' style="' + el.getAttribute('style').slice(0, 140) + '"' : '');
        }
        // 顶部扁条：贴顶（top≈0）且高度 < 25% 视口的元素，取其中最深的那个
        var bar = null;
        var cand = document.elementFromPoint(w / 2, 1);
        while (cand && cand !== document.body) {
          var crr = cand.getBoundingClientRect();
          if (crr.top <= 4 && crr.height > 0 && crr.height < window.innerHeight * 0.25) bar = cand;
          cand = cand.parentElement;
        }
        if (bar) {
          probe += '== TOPBAR ==\n' + desc(bar) + '\n';
          var bk = bar.children;
          for (var k = 0; k < bk.length && k < 10; k++) probe += '  kid ' + desc(bk[k]) + '\n';
          probe += '  kids=' + bk.length + ' text="' + (bar.textContent || '').replace(/\\s+/g, ' ').slice(0, 80) + '"\n';
          probe += '  html=' + bar.outerHTML.replace(/\\s+/g, ' ').slice(0, 900) + '\n';
        } else {
          probe += '== TOPBAR == none at y=1\n';
        }
        // 扁条下方第一块内容的祖先链，确认空隙是否还来自其他层
        var below = document.elementFromPoint(w / 2, (bar ? bar.getBoundingClientRect().height : 0) + 8);
        probe += '== BELOW ==\n' + (below ? desc(below) : 'null') + '\n';
        var cur = below;
        for (var i = 0; i < 8 && cur && cur !== document.body; i++) {
          probe += '  up ' + desc(cur) + '\n';
          cur = cur.parentElement;
        }
        lines.push('-- gap trace --');
        lines.push(probe.trim());
      } catch (e2) { lines.push('trace-err ' + (e2 && e2.message)); }
      var hdr = document.querySelector('header.preview-head');
      if (hdr) {
        var hcs = getComputedStyle(hdr);
        lines.push('preview-head pt=' + hcs.paddingTop + ' h=' + Math.round(hdr.getBoundingClientRect().height));
        var hk = hdr.children;
        for (var k = 0; k < hk.length && k < 4; k++) {
          var ke = hk[k];
          var kr = ke.getBoundingClientRect();
          lines.push(' hdr>' + ke.tagName.toLowerCase() + cls(ke) + ' top=' + Math.round(kr.top) + ' h=' + Math.round(kr.height) + ' vis=' + getComputedStyle(ke).visibility);
        }
      }
      var text = lines.join('\\n');
      if (text !== last) {
        last = text;
        window.ReactNativeWebView.postMessage('DOMPROBE::' + text);
      }
    } catch (e) {}
  }
  sample();
  window.__domProbeTimer = setInterval(sample, 4000);
})();
`;

type RemoteShellProps = {
  remoteUrl: string;
  deviceName: string;
  onExit: () => void;
};

export default function RemoteShell({ remoteUrl, deviceName, onExit }: RemoteShellProps) {
  useKeepAwake();
  const webViewRef = useRef<React.ComponentRef<typeof WebView>>(null);
  const { theme, mode, setMode } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [sourceUri, setSourceUri] = useState(remoteUrl);
  const [canGoBack, setCanGoBack] = useState(false);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [showLoginHint, setShowLoginHint] = useState(false);
  const [probeEnabled, setProbeEnabled] = useState(false);
  const [domProbe, setDomProbe] = useState<string | null>(null);
  // 供 onMessage 回调读取最新值（避免闭包过期）。
  const showLoginHintRef = useRef(false);
  // 主 URL origin：用户添加的远控页 origin 即本 WebView 的「家」，
  // 站内导航留在应用内，跨域 http(s) 链接交系统浏览器。remoteUrl 已过 normalizeRemoteUrl 校验。
  const homeOrigin = useMemo(() => new URL(remoteUrl).origin, [remoteUrl]);

  const openExternal = useCallback(async (url: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      // Some pages advertise schemes the device cannot open. The remote session stays alive.
    }
  }, []);

  const openAuthBrowser = useCallback((url: string) => {
    setAuthUrl((current) => current ?? url);
  }, []);

  const closeAuthBrowser = useCallback(() => {
    setAuthUrl(null);
    // 登录在 overlay 完成后重新加载主页面以接管新会话。
    webViewRef.current?.reload();
  }, []);

  // 长按设备名开关探针：开启即时注入当前页面并随后续页面加载保持；关闭时注入
  // 禁用标志，探针下一跳自我清除。
  useEffect(() => {
    if (probeEnabled) {
      webViewRef.current?.injectJavaScript(DOM_PROBE);
    } else {
      webViewRef.current?.injectJavaScript('window.__domProbeDisabled = true;');
    }
  }, [probeEnabled]);

  const toggleProbe = useCallback(() => {
    if (probeEnabled) {
      setDomProbe(null);
    }
    setProbeEnabled(!probeEnabled);
  }, [probeEnabled]);

  const shouldStartLoad = useCallback(
    (request: Pick<WebViewNavigation, 'url'>) => {
      const target = resolveNavigationTarget(request.url, homeOrigin);

      // intent:// 链接必须始终由我们接管（返回 true 阻断）：放行给 Chromium 的默认
      // 处理会解析 package=com.android.chrome 直接拉起系统浏览器。
      if (request.url.startsWith('intent:')) {
        const resolved = resolveIntentTargetUrl(request.url);

        if (target === 'auth' && resolved) {
          openAuthBrowser(resolved);
        } else if (target === 'system' && resolved) {
          void openExternal(resolved);
        }

        return true;
      }

      if (target === 'webview') {
        return true;
      }

      if (target === 'auth') {
        openAuthBrowser(request.url);
        return false;
      }

      if (target === 'system') {
        void openExternal(request.url);
      }

      return false;
    },
    [homeOrigin, openAuthBrowser, openExternal],
  );

  const handleOpenWindow = useCallback(
    (event: { nativeEvent: { targetUrl: string } }) => {
      const url = event.nativeEvent.targetUrl;
      const target = resolveNavigationTarget(url, homeOrigin);

      if (target === 'auth') {
        openAuthBrowser(resolveIntentTargetUrl(url) ?? url);
      } else if (target === 'system') {
        void openExternal(url);
      } else if (target === 'webview' && isHomeOrigin(url, homeOrigin)) {
        setSourceUri(url);
      }
      // 其余（about:blank 等）忽略。
    },
    [homeOrigin, openAuthBrowser, openExternal],
  );

  // 登录页会把 OAuth 授权链接包成 intent:// 强行送系统浏览器（navigation.ts 会解析拦截）。
  // 若用户仍去了浏览器：远控页是 OAuth 轮询设计，浏览器完成登录后回到本应用，
  // 轮询会自动接续会话。通过页面标题识别登录页，给出回流提示。
  const handleNavigationStateChange = useCallback((event: WebViewNavigation & { title?: string }) => {
    setCanGoBack(event.canGoBack);
    const onSignIn = typeof event.title === 'string' && event.title.includes('Sign In');
    showLoginHintRef.current = onSignIn;
    setShowLoginHint(onSignIn);
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android') {
      return;
    }

    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canGoBack) {
        webViewRef.current?.goBack();
        return true;
      }

      // WebView 已无历史可退（含站内返回到远控首页）：回设备列表而不是退出应用。
      onExit();
      return true;
    });

    return () => subscription.remove();
  }, [canGoBack, onExit]);

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom', 'left', 'right']}>
      <View style={styles.shellHeader}>
        <Pressable
          testID="back-to-devices"
          accessibilityRole="button"
          accessibilityLabel="返回设备列表"
          onPress={onExit}
          style={({ pressed }) => [styles.exitButton, pressed && styles.pressedButton]}
        >
          <Text style={styles.exitIcon}>‹</Text>
          <Text style={styles.exitText}>设备</Text>
        </Pressable>
        <Pressable
          testID="header-identity"
          accessibilityRole="button"
          accessibilityLabel="长按开关 DOM 诊断"
          onLongPress={toggleProbe}
          delayLongPress={600}
          style={styles.headerIdentity}
        >
          <View style={styles.linkDot} accessibilityLabel="远控链路已建立" />
          <Text style={styles.shellHeaderText} numberOfLines={1}>
            {deviceName}
          </Text>
        </Pressable>
        <View style={styles.headerActions}>
          <Pressable
            testID="theme-toggle"
            accessibilityRole="button"
            accessibilityLabel={mode === 'light' ? '切换黑暗主题' : '切换明亮主题'}
            hitSlop={8}
            onPress={() => setMode(mode === 'light' ? 'dark' : 'light')}
            style={({ pressed }) => [styles.themeButton, pressed && styles.pressedButton]}
          >
            <Text style={styles.themeIcon}>{mode === 'light' ? '☾' : '☀'}</Text>
          </Pressable>
          <Pressable
            testID="refresh-button"
            accessibilityRole="button"
            accessibilityLabel="刷新页面"
            hitSlop={8}
            // 强制刷新：先清资源缓存再重载，避免远控页从旧缓存恢复（错误页重试等路径仍走普通 reload）。
            onPress={() => {
              webViewRef.current?.clearCache(true);
              webViewRef.current?.reload();
            }}
            style={({ pressed }) => [styles.refreshButton, pressed && styles.pressedButton]}
          >
            <Text style={styles.refreshIcon}>⟳</Text>
          </Pressable>
        </View>
      </View>
      {showLoginHint ? (
        <View testID="login-hint-banner" style={styles.loginHint}>
          <Text style={styles.loginHintText} numberOfLines={2}>
            登录会跳转系统浏览器：请用与电脑端相同的账号完成登录后返回本应用，再点一次登录即可自动接续（第二次无需重复输密码）。
          </Text>
        </View>
      ) : null}
      {domProbe ? (
        <View testID="dom-probe-banner" style={styles.probeBanner}>
          <View style={styles.probeHead}>
            <Text style={styles.probeTitle} numberOfLines={1}>
              DOM 诊断{probeEnabled ? '（开）' : '（关，随最后一次数据）'} ▸ 长按顶部设备名开关
            </Text>
            <View style={styles.probeHeadActions}>
              <Pressable
                testID="dom-probe-copy"
                accessibilityRole="button"
                accessibilityLabel="复制诊断数据"
                onPress={() => Clipboard.setString(domProbe)}
                hitSlop={8}
              >
                <Text style={styles.probeAction}>复制</Text>
              </Pressable>
              <Pressable
                testID="dom-probe-dismiss"
                accessibilityRole="button"
                accessibilityLabel="收起诊断横幅"
                onPress={() => setDomProbe(null)}
                hitSlop={8}
              >
                <Text style={styles.probeDismiss}>✕</Text>
              </Pressable>
            </View>
          </View>
          <ScrollView style={styles.probeScroll} nestedScrollEnabled>
            <Text selectable style={styles.probeText}>
              {domProbe}
            </Text>
          </ScrollView>
        </View>
      ) : null}
      <WebView
        ref={webViewRef}
        source={{ uri: sourceUri }}
        style={styles.webView}
        originWhitelist={[homeOrigin, 'about:*', 'data:*', 'blob:*']}
        javaScriptEnabled
        domStorageEnabled
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        allowsBackForwardNavigationGestures
        // iOS 26 起自动 contentInset 会在 WebView 已处于安全区内时仍把页面内容向下推
        // （顶栏下方出现约一倍状态栏高度的空白）。安全区定位已由 SafeAreaView 负责，
        // 这里彻底关闭自动调整，避免双重留白。
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        pullToRefreshEnabled
        startInLoadingState
        renderLoading={() => (
          <View style={styles.loading}>
            <ActivityIndicator color={theme.colors.ultramarine} size="large" />
          </View>
        )}
        renderError={(code) => (
          <ErrorScreen
            message={`无法加载远控页面（${code}）。请检查网络后重试。`}
            onRetry={() => webViewRef.current?.reload()}
            onSetup={onExit}
          />
        )}
        onShouldStartLoadWithRequest={shouldStartLoad}
        userAgent={WEBVIEW_UA}
        injectedJavaScriptBeforeContentLoaded={BROWSER_SHIM + READER_TOP_FIX + (probeEnabled ? DOM_PROBE : '')}
        onMessage={(event) => {
          const data = event.nativeEvent.data;
          // 仅在登录页接管：避免旧的待登录请求在正常远控时反复弹窗。
          if (data.startsWith('AUTHORIZE::') && showLoginHintRef.current) {
            openAuthBrowser(data.slice('AUTHORIZE::'.length));
            return;
          }
          if (data.startsWith('DOMPROBE::')) {
            setDomProbe(data.slice('DOMPROBE::'.length));
          }
        }}
        onOpenWindow={handleOpenWindow}
        onNavigationStateChange={handleNavigationStateChange}
        onFileDownload={(event) => {
          const url = event.nativeEvent.downloadUrl;
          if (resolveNavigationTarget(url, homeOrigin) !== 'blocked') {
            void openExternal(url);
          }
        }}
        onContentProcessDidTerminate={() => webViewRef.current?.reload()}
        // 多窗口必须关闭：登录页的 window.open('_blank') 在多窗口模式下会脱离主
        // WebView（Chromium 直接转系统 intent），OAuth 回调上下文断裂。关闭后配合
        // BROWSER_SHIM，所有 window.open 都变成当前窗口导航，登录全程留在应用内。
        setSupportMultipleWindows={false}
        mixedContentMode="never"
        allowFileAccess={false}
        allowUniversalAccessFromFileURLs={false}
        geolocationEnabled={false}
        textZoom={100}
        overScrollMode="never"
      />
      {authUrl ? (
        <AuthBrowserModal
          key={authUrl}
          visible
          initialUrl={authUrl}
          homeOrigin={homeOrigin}
          onClose={closeAuthBrowser}
        />
      ) : null}
    </SafeAreaView>
  );
}

const createStyles = ({ colors, type }: Theme) =>
  StyleSheet.create({
  container: { backgroundColor: colors.void, flex: 1 },
  shellHeader: {
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderColor: colors.hairline,
    borderBottomWidth: 1,
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  headerIdentity: { alignItems: 'center', flexDirection: 'row', flex: 1, gap: 8, justifyContent: 'center' },
  exitButton: {
    alignItems: 'center',
    backgroundColor: colors.panelDeep,
    borderColor: colors.hairline,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 3,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  exitIcon: { color: colors.accentMuted, fontSize: 17, lineHeight: 20, marginTop: -1 },
  exitText: { color: colors.accentMuted, fontSize: 13, fontWeight: '700' },
  headerActions: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  themeButton: {
    alignItems: 'center',
    backgroundColor: colors.panelDeep,
    borderColor: colors.hairline,
    borderRadius: 999,
    borderWidth: 1,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  themeIcon: { color: colors.accentMuted, fontSize: 16, lineHeight: 18 },
  refreshButton: {
    alignItems: 'center',
    backgroundColor: colors.panelDeep,
    borderColor: colors.hairline,
    borderRadius: 999,
    borderWidth: 1,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  refreshIcon: { color: colors.accentMuted, fontSize: 16, lineHeight: 18 },
  loginHint: {
    backgroundColor: colors.ultramarineSoft,
    borderBottomColor: colors.hairline,
    borderBottomWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  loginHintText: { ...type.body, fontSize: 12.5, lineHeight: 18 },
  probeBanner: {
    backgroundColor: colors.panelDeep,
    borderBottomColor: colors.hairline,
    borderBottomWidth: 1,
    gap: 4,
    maxHeight: 260,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  probeHead: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'space-between' },
  probeHeadActions: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  probeAction: { color: colors.accentMuted, fontSize: 12, fontWeight: '600' },
  probeTitle: { color: colors.accentMuted, fontFamily: monoFont, fontSize: 11 },
  probeDismiss: { color: colors.faint, fontSize: 14, padding: 4 },
  probeScroll: { flexShrink: 1 },
  probeText: {
    color: colors.dim,
    fontFamily: monoFont,
    fontSize: 10,
    lineHeight: 14,
  },
  linkDot: {
    backgroundColor: colors.signal,
    borderRadius: 4,
    height: 7,
    width: 7,
  },
  shellHeaderText: { color: colors.text, flexShrink: 1, fontSize: 15, fontWeight: '700' },
  pressedButton: { opacity: colors.pressed },
  webView: { backgroundColor: colors.void, flex: 1 },
  loading: { alignItems: 'center', backgroundColor: colors.void, flex: 1, justifyContent: 'center' },
});
