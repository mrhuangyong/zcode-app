// ZCodeRemote 对 react-native-webview 的原生补丁：导航策略下沉到原生层 + WebView 安全区修正。
// 背景：RN 0.86（Fabric/bridgeless）+ react-native-webview 13.16 上，
// onShouldStartLoadWithRequest 的同步锁事件无法送达 JS（静默丢失），JS 层导航拦截完全失效。
// 远控页登录页会把 OAuth 授权页用 intent:// 强行送进系统浏览器，而 OAuth 的 CSRF state
// 存在主 WebView 的存储上下文——授权页必须在应用内完成，否则必然 "OAuth CSRF 检测失败"。
//
// 原生策略（zcodeHandleNavigation）：
//   与主 WebView 当前页同源（任意 http(s)）/ about: / data: / blob: → 在本 WebView 加载
//   z.ai / bigmodel.cn 及其子域（含 intent 内层）                    → 在主 WebView 加载（登录留在应用内）
//   其余 http(s)                                                    → 系统浏览器
//   其余 scheme（javascript:/intent 无法解析等）                     → 阻断
//
// 同源规则让「新建链接」支持任意 URL：用户添加的主 URL origin 即 WebView 的家，
// 站内跳转/重定向留在应用内；首次加载走 loadUrl 不经过本回调，无需特判。
//
// 安全区修正（RNCWebView.dispatchApplyWindowInsets）：
//   Android System WebView 把派发到它的「窗口级」insets 原样当成网页的 env(safe-area-inset-*)
//   （displayCutout 与 systemBars 逐边取大），不按 WebView 自身位置扣减。本应用的 WebView
//   永远位于状态栏和应用顶栏之下，照单全收时，页面按 PWA 惯例写的
//   padding-top: env(safe-area-inset-top) 会在顶栏下方多出一条挖孔/状态栏高度的空白
//   （小米 44px、模拟器挖孔 49px；桌面浏览器与系统 Chrome 非全屏时报 0，所以「浏览器里正常」）。
//   把到达 WebView 的顶部 insets 归零，左右/底部/输入法 insets 原样保留。
//
// 幂等：带 ZCODE_REMOTE_PATCH 标记时跳过。npm ci 会还原 node_modules，
// CI 在 npm ci 之后、gradle 之前运行；本地重装依赖后同样需要重跑。

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const webviewDir = join(
  root,
  'node_modules',
  'react-native-webview',
  'android',
  'src',
  'main',
  'java',
  'com',
  'reactnativecommunity',
  'webview',
);

const chromeClientFile = join(webviewDir, 'RNCWebChromeClient.java');
const webViewClientFile = join(webviewDir, 'RNCWebViewClient.java');
const webViewFile = join(webviewDir, 'RNCWebView.java');

for (const file of [chromeClientFile, webViewClientFile, webViewFile]) {
  if (!existsSync(file)) {
    console.error(`patch target missing: ${file}`);
    process.exit(1);
  }
}

const NAVIGATION_HELPER = `
    // ZCODE_REMOTE_PATCH: native navigation policy. The JS
    // onShouldStartLoadWithRequest lock is silently broken on Fabric (RN 0.86),
    // so the policy lives here: keep the user-added remote origin (same origin
    // as this WebView's current page) and zcode/OAuth login pages inside this
    // WebView's storage context, hand other http(s) to the system browser,
    // block everything else (including intent:// Chrome escapes).
    public static boolean zcodeHandleNavigation(WebView view, String url) {
        try {
            android.net.Uri u = android.net.Uri.parse(url);
            String scheme = u.getScheme() == null ? "" : u.getScheme();
            String host = u.getHost() == null ? "" : u.getHost();

            if (scheme.equals("intent")) {
                String rest = url.substring("intent:".length());
                int hash = rest.indexOf("#Intent;");
                if (hash < 0) {
                    return true;
                }
                String body = rest.substring(0, hash);
                while (body.startsWith("/")) {
                    body = body.substring(1);
                }
                String options = rest.substring(hash + 8).replace(';', '&');
                String innerScheme = android.net.Uri.parse("?" + options).getQueryParameter("scheme");
                if (innerScheme == null) {
                    return true;
                }
                String inner = innerScheme.endsWith(":")
                        ? innerScheme + "//" + body
                        : innerScheme + "://" + body;
                android.net.Uri innerUri = android.net.Uri.parse(inner);
                String innerHost = innerUri.getHost() == null ? "" : innerUri.getHost();
                if (isZcodeOrAuthHost(innerUri) || isSameOrigin(view, innerUri)) {
                    final String target = inner;
                    view.post(() -> view.loadUrl(target));
                }
                return true;
            }

            if (scheme.equals("about") || scheme.equals("data") || scheme.equals("blob")) {
                return false;
            }

            // Same origin as the page this WebView is showing (the user-added
            // remote origin) stays inside: in-site navigation and redirects of
            // any http(s) home URL. First load arrives via loadUrl and never
            // reaches this callback.
            if (isSameOrigin(view, u)) {
                return false;
            }

            if (scheme.equals("https") && host.equals("zcode.z.ai")) {
                return false;
            }

            if (scheme.equals("https") && isZcodeOrAuthHost(u)) {
                return false;
            }

            if (scheme.equals("http") || scheme.equals("https")) {
                final String target = url;
                view.post(() -> {
                    try {
                        android.content.Intent external = new android.content.Intent(
                                android.content.Intent.ACTION_VIEW, android.net.Uri.parse(target));
                        view.getContext().startActivity(external);
                    } catch (Exception ignored) {
                    }
                });
                return true;
            }

            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isZcodeOrAuthHost(android.net.Uri u) {
        String host = u.getHost() == null ? "" : u.getHost();
        String[] roots = {"z.ai", "bigmodel.cn"};
        for (String rootHost : roots) {
            if (host.equals(rootHost) || host.endsWith("." + rootHost)) {
                return true;
            }
        }
        return false;
    }

    // ZCODE_REMOTE_PATCH: same scheme+host as the WebView's current page
    // (ignores port, mirroring the JS isHomeOrigin rule).
    private static boolean isSameOrigin(WebView view, android.net.Uri u) {
        String current = view.getUrl();
        if (current == null) {
            return false;
        }
        android.net.Uri cur = android.net.Uri.parse(current);
        String scheme = u.getScheme() == null ? "" : u.getScheme();
        String curScheme = cur.getScheme() == null ? "" : cur.getScheme();
        String host = u.getHost() == null ? "" : u.getHost();
        String curHost = cur.getHost() == null ? "" : cur.getHost();
        return (scheme.equals("https") || scheme.equals("http"))
                && scheme.equals(curScheme) && host.equals(curHost);
    }
`;

// ---- RNCWebChromeClient：popup 子 WebView 也套用原生策略 + 注入 helper ----
let chromeSource = readFileSync(chromeClientFile, 'utf8');

chromeSource = chromeSource
  .split('\n')
  .filter((line) => !line.includes('ZCODE_REMOTE_PATCH') && !line.includes('ZCODE_PATCH_LOG'))
  .join('\n');

const popupClientOriginal = `        final WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
        transport.setWebView(newWebView);
        resultMsg.sendToTarget();`;

const popupClientPatched = `        final WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
        // ZCODE_REMOTE_PATCH: popups follow the same native navigation policy so
        // OAuth popups stay inside the app's storage context.
        final WebView popupWebView = new WebView(view.getContext());
        popupWebView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView popupView, String popupUrl) {
                return zcodeHandleNavigation(view, popupUrl);
            }
        });
        transport.setWebView(popupWebView);
        resultMsg.sendToTarget();`;

// 幂等：若已是补丁形态，先归一回原始模板再应用最新补丁。
// 注意：行过滤器会剥离补丁模板里带 ZCODE_REMOTE_PATCH 标记的注释行，
// 所以落盘形态是「无标记注释版」，回退时两种形态都要处理。
const popupClientPatchedStripped = popupClientPatched
  .split('\n')
  .filter((line) => !line.includes('ZCODE_REMOTE_PATCH'))
  .join('\n');

chromeSource = chromeSource.replace(popupClientPatchedStripped, popupClientOriginal);
chromeSource = chromeSource.replace(popupClientPatched, popupClientOriginal);

if (!chromeSource.includes(popupClientOriginal)) {
  console.error('unexpected RNCWebChromeClient.java template; patch not applied');
  process.exit(1);
}

chromeSource = chromeSource.replace(popupClientOriginal, popupClientPatched);

const chromeClassMarker = 'public class RNCWebChromeClient extends WebChromeClient implements LifecycleEventListener {';
// 防呆：node_modules 里若残留旧版补丁的 helper（缺同源规则），拒绝静默保留旧策略，
// 要求重装依赖后重跑（CI 每次都从全新 node_modules 打补丁，不受影响）。
if (
  chromeSource.includes('static boolean zcodeHandleNavigation') &&
  !chromeSource.includes('isSameOrigin(view, u)')
) {
  console.error('stale webview patch detected (missing same-origin rule); run npm ci first, then re-run this script');
  process.exit(1);
}

if (!chromeSource.includes('static boolean zcodeHandleNavigation')) {
  chromeSource = chromeSource.replace(
    chromeClassMarker,
    `${chromeClassMarker}\n${NAVIGATION_HELPER}`,
  );
}

writeFileSync(chromeClientFile, chromeSource);

// ---- RNCWebViewClient：主 WebView 在 JS 分发之前先走原生策略 ----
let clientSource = readFileSync(webViewClientFile, 'utf8');

clientSource = clientSource
  .split('\n')
  .filter((line) => !line.includes('ZCODE_REMOTE_PATCH') && !line.includes('ZCODE_PATCH_LOG'))
  .join('\n');

const mainOriginal = `    public boolean shouldOverrideUrlLoading(WebView view, String url) {
`;

const mainPatched = `    public boolean shouldOverrideUrlLoading(WebView view, String url) {
        // ZCODE_REMOTE_PATCH: native policy first (see RNCWebChromeClient).
        // Returning true here blocks the load before the (Fabric-broken) JS lock runs.
        if (com.reactnativecommunity.webview.RNCWebChromeClient.zcodeHandleNavigation(view, url)) {
            return true;
        }
`;

if (!clientSource.includes(mainOriginal)) {
  console.error('unexpected RNCWebViewClient.java template; patch not applied');
  process.exit(1);
}

if (!clientSource.includes('zcodeHandleNavigation(view, url)')) {
  clientSource = clientSource.replace(mainOriginal, mainPatched);
}

writeFileSync(webViewClientFile, clientSource);

// ---- RNCWebView：到达 WebView 的窗口 insets 顶部归零 ----
// Android 12+ 的 WebView 经 View#onApplyWindowInsets、Android 9~11 经构造函数里挂的监听器
// 读取 insets，两条路径都汇聚到 dispatchApplyWindowInsets，覆盖这一个方法即可。
let viewSource = readFileSync(webViewFile, 'utf8');

// 插入位置一律在锚点行之后；首字符的换行用于幂等时成对剥离。
const INSETS_IMPORTS = [
  ['import android.annotation.SuppressLint;', '\nimport android.graphics.Insets;'],
  ['import android.net.Uri;', '\nimport android.os.Build;'],
  ['import android.view.View;', '\nimport android.view.WindowInsets;'],
  ['import androidx.annotation.Nullable;', '\nimport androidx.annotation.RequiresApi;'],
];

const INSETS_PATCH = `
    // ZCODE_REMOTE_PATCH:begin insets
    // Android System WebView 把派发到它的「窗口级」insets 原样当成网页的
    // env(safe-area-inset-*)（displayCutout 与 systemBars 逐边取大），不按 WebView 自身
    // 位置扣减。本应用的 WebView 永远位于状态栏和应用顶栏之下，不与顶部系统区重叠；照单
    // 全收时，页面按 PWA 惯例写的 padding-top: env(safe-area-inset-top) 会在顶栏下方多出
    // 一条挖孔/状态栏高度的空白。这里在 insets 到达 WebView 之前把顶部归零；左右、底部
    // （手势条）与输入法 insets 原样保留。
    @Override
    public WindowInsets dispatchApplyWindowInsets(WindowInsets insets) {
        if (insets == null) {
            return super.dispatchApplyWindowInsets(insets);
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // Android 9 无法重建 WindowInsets：不下发，WebView 维持 0 安全区。
            return insets;
        }
        return super.dispatchApplyWindowInsets(zcodeWithoutTopSafeArea(insets));
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static WindowInsets zcodeWithoutTopSafeArea(WindowInsets insets) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
            Insets cutout = insets.getInsets(WindowInsets.Type.displayCutout());
            if (bars.top == 0 && cutout.top == 0) {
                return insets;
            }
            return new WindowInsets.Builder(insets)
                    .setInsets(WindowInsets.Type.systemBars(),
                            Insets.of(bars.left, 0, bars.right, bars.bottom))
                    .setInsets(WindowInsets.Type.displayCutout(),
                            Insets.of(cutout.left, 0, cutout.right, cutout.bottom))
                    .build();
        }
        // Android 10 没有公开的 DisplayCutout 构造方式：挖孔 insets 整体置空。
        Insets bars = insets.getSystemWindowInsets();
        if (bars.top == 0 && insets.getDisplayCutout() == null) {
            return insets;
        }
        return new WindowInsets.Builder(insets)
                .setSystemWindowInsets(Insets.of(bars.left, 0, bars.right, bars.bottom))
                .setDisplayCutout(null)
                .build();
    }
    // ZCODE_REMOTE_PATCH:end insets
`;

// 幂等：先剥掉旧补丁（连同块前的换行，恢复为原始文件），再应用最新版本。
const insetsBlock =
  /\n[ \t]*\/\/ ZCODE_REMOTE_PATCH:begin insets\n[\s\S]*?[ \t]*\/\/ ZCODE_REMOTE_PATCH:end insets\n/;
if (insetsBlock.test(viewSource)) {
  viewSource = viewSource.replace(insetsBlock, '');
  for (const [, added] of INSETS_IMPORTS) {
    viewSource = viewSource.replace(added, '');
  }
}

const webViewClassMarker =
  'public class RNCWebView extends WebView implements LifecycleEventListener {';
if (!viewSource.includes(webViewClassMarker)) {
  console.error('unexpected RNCWebView.java template; insets patch not applied');
  process.exit(1);
}
for (const [anchor, added] of INSETS_IMPORTS) {
  if (!viewSource.includes(anchor)) {
    console.error(`unexpected RNCWebView.java template (missing "${anchor}"); insets patch not applied`);
    process.exit(1);
  }
  viewSource = viewSource.replace(anchor, anchor + added);
}
viewSource = viewSource.replace(webViewClassMarker, `${webViewClassMarker}${INSETS_PATCH}`);

writeFileSync(webViewFile, viewSource);

console.log(
  'webview patched: native navigation policy (chrome client + webview client), zero top safe-area insets (webview)',
);
