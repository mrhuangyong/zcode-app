import Constants from 'expo-constants';
import * as IntentLauncher from 'expo-intent-launcher';
import * as FileSystem from 'expo-file-system/legacy';
import { PermissionsAndroid, Platform } from 'react-native';

// 应用内 APK 下载与安装（Android）：
// 下载走 expo-file-system 的 DownloadResumable（带进度、可取消），落在应用缓存目录，
// 无需任何存储权限；安装前确保「安装未知应用」授权，再用 FileProvider content://
// URI + ACTION_VIEW 交系统包安装器完成安装。

export const APK_MIME_TYPE = 'application/vnd.android.package-archive';
// android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION：临时授权目标应用读取 APK。
const FLAG_GRANT_READ_URI_PERMISSION = 1;
const ACTION_VIEW = 'android.intent.action.VIEW';

// REQUEST_INSTALL_PACKAGES 是 AppOps 型权限（Android 8+ 的「安装未知应用」开关）：
// - RN 0.86 的 PermissionsAndroid.PERMISSIONS 硬编码常量表不含它，request() 传常量表
//   取值会是 undefined，原生层非空校验直接抛异常（v1.0.17 实测）；
// - 标准运行时权限对话框对它也不适用，授权必须经系统设置页完成；
// - check() 只把字符串透传原生层，字面量即可用，返回值反映该开关状态。
const REQUEST_INSTALL_PERMISSION = 'android.permission.REQUEST_INSTALL_PACKAGES';
const ACTION_MANAGE_UNKNOWN_APP_SOURCES = 'android.settings.MANAGE_UNKNOWN_APP_SOURCES';
const ACTION_APPLICATION_DETAILS_SETTINGS = 'android.settings.APPLICATION_DETAILS_SETTINGS';

type InstallPermission = Parameters<typeof PermissionsAndroid.check>[0];

async function isInstallAuthorized(): Promise<boolean> {
  try {
    return await PermissionsAndroid.check(
      REQUEST_INSTALL_PERMISSION as InstallPermission,
    );
  } catch {
    return false;
  }
}

// 拉起「安装未知应用」设置页（package: data 定位到本应用开关）；
// 部分定制系统（MIUI 早期版本等）不响应时退回应用详情页。
async function openInstallPermissionSettings(): Promise<boolean> {
  const pkg = Constants.expoConfig?.android?.package;
  const data = pkg ? { data: `package:${pkg}` } : {};

  try {
    await IntentLauncher.startActivityAsync(ACTION_MANAGE_UNKNOWN_APP_SOURCES, data);
    return true;
  } catch {
    try {
      await IntentLauncher.startActivityAsync(ACTION_APPLICATION_DETAILS_SETTINGS, data);
      return true;
    } catch {
      return false;
    }
  }
}

export type DownloadProgress = {
  receivedBytes: number;
  totalBytes: number;
  percent: number;
};

export type DownloadOutcome =
  | { ok: true; uri: string }
  | { ok: false; reason: 'cancelled' | 'error' };

export type InstallOutcome =
  | { ok: true }
  | { ok: false; reason: 'permission-denied' | 'error'; message?: string };

export function buildApkFileName(version: string): string {
  const safe = version.replace(/[^A-Za-z0-9._-]/g, '_');
  return `zcode-remote-v${safe}.apk`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }

  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }

  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function downloadPercent(receivedBytes: number, totalBytes: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0 || !Number.isFinite(receivedBytes)) {
    return 0;
  }

  return Math.min(100, Math.max(0, Math.round((receivedBytes / totalBytes) * 100)));
}

// 当前在途下载任务：用于取消。同一时间只允许一个下载（UI 上也是单按钮状态机）。
let activeTask: FileSystem.DownloadResumable | null = null;
let cancelRequested = false;

export async function downloadApk(
  url: string,
  version: string,
  onProgress: (progress: DownloadProgress) => void,
): Promise<DownloadOutcome> {
  const cacheDirectory = FileSystem.cacheDirectory;

  if (!cacheDirectory) {
    return { ok: false, reason: 'error' };
  }

  const fileUri = `${cacheDirectory}${buildApkFileName(version)}`;
  cancelRequested = false;

  const task = FileSystem.createDownloadResumable(url, fileUri, {}, (progress) => {
    onProgress({
      receivedBytes: progress.totalBytesWritten,
      totalBytes: progress.totalBytesExpectedToWrite,
      percent: downloadPercent(progress.totalBytesWritten, progress.totalBytesExpectedToWrite),
    });
  });
  activeTask = task;

  try {
    const result = await task.downloadAsync();

    if (!result) {
      return { ok: false, reason: 'error' };
    }

    return { ok: true, uri: result.uri };
  } catch {
    // 主动取消（cancelAsync 会让 downloadAsync 以 AbortError 拒绝）与真实网络错误区分开。
    return { ok: false, reason: cancelRequested ? 'cancelled' : 'error' };
  } finally {
    activeTask = null;
  }
}

export async function cancelApkDownload(): Promise<void> {
  const task = activeTask;

  if (!task) {
    return;
  }

  cancelRequested = true;
  activeTask = null;

  try {
    await task.cancelAsync();
  } catch {
    // 取消失败时下载会自然结束或失败，不再阻塞 UI。
  }
}

export async function installApk(fileUri: string): Promise<InstallOutcome> {
  if (Platform.OS !== 'android') {
    return { ok: false, reason: 'error', message: '仅 Android 支持安装 APK' };
  }

  try {
    // 未授权时拉起系统设置页：用户开启后返回，复查通过直接继续安装，
    // 不需要再点一次；仍拒绝则明确报告。
    if (!(await isInstallAuthorized())) {
      const opened = await openInstallPermissionSettings();

      if (!opened) {
        return {
          ok: false,
          reason: 'permission-denied',
          message: '无法打开「安装未知应用」设置页',
        };
      }

      if (!(await isInstallAuthorized())) {
        return { ok: false, reason: 'permission-denied' };
      }
    }

    const contentUri = await FileSystem.getContentUriAsync(fileUri);
    await IntentLauncher.startActivityAsync(ACTION_VIEW, {
      data: contentUri,
      type: APK_MIME_TYPE,
      flags: FLAG_GRANT_READ_URI_PERMISSION,
    });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      reason: 'error',
      message: error instanceof Error ? error.message : undefined,
    };
  }
}
