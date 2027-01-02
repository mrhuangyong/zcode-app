# AGENTS.md

## 项目定位

ZCode Remote：iOS/Android 原生壳（Expo SDK 57 + React Native 0.86 + WebView），承载任意 http(s) 远控页面（ZCode 官方 Web Remote Control `https://zcode.z.ai/remote/v4` 为主要场景，也支持自建/NAS/局域网面板）。原生层**不重写**远控业务，只提供安全存储、深链、扫码连接、返回手势、外部链接分流、错误恢复、屏幕常亮与键盘/安全区适配。

## 目录结构

- `App.tsx` — 入口：启动时读取 SecureStore 设备列表 / 处理深链 / 静默检查更新，进入 DeviceListScreen 或 RemoteShell；扫码弹层全局挂载
- `src/components/` — `RemoteShell`（WebView 壳 + 导航分流 + Android 返回键）、`DeviceListScreen`（设备列表首页 + 重命名/删除 + 更新卡片）、`QRScannerScreen`（相机扫码 + 相册图片识别）、`ErrorScreen`
- `src/lib/` — `remote-url.ts`（URL 校验/脱敏/深链解析纯函数）、`navigation.ts`（导航目标判定）、`secure-remote-store.ts`（SecureStore 多设备存储）、`qr-image.ts`（相册图片二维码解码）、`updater.ts`（GitHub Release 更新检查）
- `scripts/` — `bump-version.mjs`（版本号自增）、`inject-android-signing.mjs`（CI 正式签名注入）
- `.github/workflows/release.yml` — push main 自动：bump 版本 → tag → prebuild → 签名 → 打 APK → GitHub Release 附件
- `docs/superpowers/specs|plans/` — 设计 spec 与实施计划，改动安全/架构行为前先读
- `android/`、`ios/`、`dist/` — prebuild 生成的原生工程与构建产物，Git 与 ESLint 均忽略，不要手改提交

## 常用命令

```bash
npm start                # expo start（Expo Go 扫码运行）
npm test                 # jest（jest-expo preset）；串行跑：npm test -- --runInBand
npm run typecheck        # tsc --noEmit（strict）
npm run lint             # expo lint
npm run verify           # test + typecheck
npm run verify:all       # verify + lint + expo-doctor + export:web（完整质量门）
npm run export:web       # Web 静态打包校验 → dist/
npm run ios:release      # iOS Release 构建
npm run android:release  # Android release APK
```

## 安全边界（改代码必须遵守）

- WebView 承载「主 URL」：新建链接支持任意 http(s) URL（2026-11 架构变更，原白名单 `https://zcode.z.ai/remote/v4` 已放宽）。入口校验收口在 `src/lib/remote-url.ts` 的 `toSafeUrl`（仅要求 http/https 协议，`javascript:`/`file:` 等一律拒绝），粘贴/扫码/深链/SecureStore 读写全走它。活动设备 URL 的 origin 即该 WebView 的「主 origin」：站内导航留在应用内，跨域 http(s) 链接交系统浏览器（JS 侧 `isHomeOrigin` + `navigation.ts` 的 `homeOrigin` 参数；Android 原生侧同源规则在 patch-webview-popups.mjs 注入的 `isSameOrigin`，以 `view.getUrl()` 当前页为基准）。
- 登录授权域：`src/lib/navigation.ts` 的 `AUTH_ROOTS`（`chat.z.ai` / `bigmodel.cn` 及其子域）映射为 `auth` 目标，由 `AuthBrowserModal` 在应用内打开；但远控页登录页会对嵌入环境做 intent 逃逸强行送系统浏览器，无法完全拦截。登录实现（勿回退为系统浏览器方案）：远控页把 OAuth 授权页用 window.open/intent:// 强行送系统浏览器，而 OAuth 的 CSRF state 存在 WebView 的 localStorage（oauth_pending_logins），跨上下文回调必然失败。当前实现：RemoteShell 注入 BROWSER_SHIM（window.chrome 垫片 + window.open 改写为当前窗口导航 + 轮询 oauth_pending_logins），读到待登录请求后自建授权 URL 交给 AuthBrowserModal 在应用内完成登录（共享存储，CSRF 通过），overlay 关闭后 reload 主页面接管会话。另依赖 scripts/patch-webview-popups.mjs 原生补丁（RN 0.86 Fabric 下 onShouldStartLoadWithRequest 静默失效，导航策略必须下沉到原生层；npm ci 后需重跑）。不要放宽 `AUTH_ROOTS` 到 `z.ai` 根域（docs.z.ai 等文档站须走系统浏览器）。
- 远控 URL 含会话凭据：只存 SecureStore（`STORAGE_KEY = 'zcode.remote.url.v1'`），UI 展示必须经 `redactRemoteUrl` 脱敏；**禁止**把真实会话链接硬编码进源码、测试、日志或文档（历史上有过移除真实指纹的修复，勿回退）。http 链接凭据明文过网络是用户自担的选择，应用内不做加密标识区分。系统级明文放行已开启（移除会导致任意 http 链接无法加载）：Android 由 `app.config.ts` 的 `withCleartextTraffic` config plugin 写 manifest `android:usesCleartextTraffic="true"`（SDK 57 已无该配置字段），iOS 由 infoPlist `NSAppTransportSecurity.NSAllowsArbitraryLoads`。
- 构建过程不读取、不注入、不打包 `EXPO_PUBLIC_ZCODE_REMOTE_URL`。
- 导航分流规则在 `src/lib/navigation.ts`：主 URL origin（`homeOrigin` 参数，默认 `zcode.z.ai`）与 `about:/data:/blob:` 留在 WebView；`AUTH_ROOTS`（chat.z.ai / bigmodel.cn）进应用内登录 overlay；其余 `http(s)/mailto/tel/sms` 交系统浏览器；其余 blocked。改 WebView 行为时同步维护该纯函数及其测试，并保持 JS 侧与原生补丁（patch-webview-popups.mjs 的 `isSameOrigin`）判定一致。
- WebView 安全区（2026-01 定案；勿回退成按页面补 CSS 选择器）：Android System WebView 把派发到它的**窗口级** insets 原样当成网页的 `env(safe-area-inset-*)`（`displayCutout | systemBars` 逐边取大，不按 WebView 自身位置扣减）。应用是 edge-to-edge 布局，窗口铺满整屏，状态栏/挖孔区由 `SafeAreaView` 留白，WebView 永远在状态栏与应用顶栏**之下**；它却被告知顶部有挖孔/状态栏高度的安全区，页面按 PWA 惯例写的 `padding-top: env(safe-area-inset-top)` 就在顶栏下方多出一条空白（小米 44px、模拟器挖孔 49px；桌面浏览器与系统 Chrome 非全屏报 0，所以「浏览器里正常」）。修复在原生层：`scripts/patch-webview-popups.mjs` 给 `RNCWebView` 注入 `dispatchApplyWindowInsets`，把到达 WebView 的 `systemBars`/`displayCutout` **顶部**归零；左右、底部手势条、输入法 insets 原样保留（页面仍可靠 `env(safe-area-inset-bottom)` 给手势条让位）。前提是 WebView 不与顶部系统区重叠，改 `RemoteShell` 布局必须保持。模拟器 AVD 自带挖孔（128px），用带 `padding-top: env(safe-area-inset-top)` 的测试页即可复现与验证，不需要真机。
- 深链 scheme 为 `zcode-mobile://connect?url=<encoded>`，解析必须走 `parseConnectDeepLink`（含目标 URL 再校验）。

## 编码约定

- TypeScript strict；测试文件与源码同目录（`*.test.ts(x)`），纯函数逻辑优先抽到 `src/lib/` 并直接测函数。
- 组件用函数组件 + hooks，样式用 `StyleSheet.create`；颜色与字体统一取自 `src/lib/theme.tsx`：组件内经 `useTheme()` 取 `theme`（含 `colors` / `type` / `mode`），样式写 `createStyles(theme)` 工厂 + `useMemo`，**不要**在组件里写散落色值或静态导入 colors。语义：`ultramarine` 只用于可交互元素，`signal` 只用于链路已建立/已验证状态，`danger` 只用于错误提示，`accentMuted` 是顶栏小按钮交互色，`subtle` 是次级表面；暗色模式背景 `void #080B12` 与启动图保持一致（明亮模式 `#F3F5FA`）。例外：扫码页相机取景区（容器/取景框/连接遮罩）恒暗不随主题。偏好持久化走 `src/lib/theme-preferences.ts`（SecureStore `zcode.ui.theme.v1`），未选择时跟随系统。
- 终端等宽字体（iOS Menlo / 其他 monospace）用于状态读出、眉题与链接预览等"仪器读数"文案；用户引导文案保持中文无衬线。
- 交互元素提供 `testID` 与 `accessibilityLabel`（现有测试依赖）。
- Android 返回键优先 `webView.goBack()`；无可回退历史（含站内返回到远控首页）时回到设备列表（`onExit`），不退出应用（`RemoteShell` 中 BackHandler）。
- WebView 注入脚本（`injectedJavaScriptBeforeContentLoaded`）按序拼接两段：`BROWSER_SHIM`（OAuth 登录垫片，勿回退）、`READER_TOP_FIX`（远控文件阅读页 `header.preview-head` 的选择器级覆盖，用户真机确认过「页面正常」，先保留；该页顶部空白的大头与上文 safe-area 成因吻合，待真机确认原生修复对它同样生效后即可移除）。页面顶部空白的排查顺序：先想 safe-area（原生补丁是否生效——在页面里读 `env(safe-area-inset-top)` 是否为 0），不要按页面逐个补 CSS 选择器。需要取证时用隐藏诊断工具：**长按顶栏设备名**开关 `DOM_PROBE`（即时注入当前页面 + 随页面加载保持，在网页视口第 0 像素画红线标尺，横幅展示采样数据，再长按关闭）——页面内容贴着红线说明空白在网页内部（找页面自身的 padding/安全区规则），红线本身被顶栏挡住或下移才是原生布局问题。

## 本机环境注意

- 本机 npm 12 与 Expo CLI 不兼容：`npx expo install` 会报 EALLOWSCRIPTS，增删依赖直接用 `npm install <pkg>`，版本按 `node_modules/expo/bundledNativeModules.json` 锁定。
- TS 6 已废弃 tsconfig `baseUrl`；RN 0.86 移除了 `StyleSheet.absoluteFillObject`，不要使用。
- 推送 GitHub 偶发 SSL 中断时重试即可；本机 127.0.0.1:7890 有可用代理。

## 发布与更新链路

- 版本号唯一事实来源：`version.json`（`version` / `androidVersionCode` / `iosBuildNumber`），`app.config.ts` 从中读取；**不要**在 app.config.ts 里硬编码版本。
- push 到 main → `.github/workflows/release.yml`：`scripts/bump-version.mjs` 自增版本 → 提交回 main（`[skip ci]` 防循环）→ 打 tag `vX.Y.Z` → `expo prebuild` → `scripts/inject-android-signing.mjs` 注入正式签名 → gradle 出 APK → 上传为 GitHub Release 附件 `zcode-remote-vX.Y.Z.apk`。
- 正式签名 keystore：`~/projects/aieditor/keystores/zcode-remote.keystore`（密码同目录 `.password` 文件，alias `zcoderemote`）。**务必备份**，丢失后用户必须卸载重装。GitHub secrets：`ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD`。
- 应用内更新：`src/lib/updater.ts` 匿名查 `api.github.com/repos/mrhuangyong/zcode-app/releases/latest`（仓库需保持公开），对比 `Constants.expoConfig.version`，新版本时 DeviceListScreen 顶部出更新卡片。启动时的检查是**静默**的（无更新/网络失败都不提示，且只在启动时跑一次）；首页右上角「↑」按钮提供**手动检查**（`App.tsx` 的 `checkUpdates`），三种结果都给反馈：有新版 / 已是最新 / 检查失败（`ManualUpdateCheck` 类型）。Android 走应用内下载与安装：`src/lib/apk-download.ts` 用 expo-file-system（legacy API，`DownloadResumable`）下载到缓存目录（带进度、可取消），再用 expo-intent-launcher 以 content:// URI 直接拉起系统包安装器；「安装未知应用」授权完全交给系统引导，**不要**用 `PermissionsAndroid.check/request` 预检（AppOps 型权限，check 已授权仍返回 false、request 因常量表缺项直接崩，v1.0.17/18 实测）；下载失败兜底浏览器直链。iOS 无法安装 APK，保持浏览器直链。改 GitHub 仓库地址需同步 `updater.ts` 的 `GITHUB_REPO`。
