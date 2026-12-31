import * as IntentLauncher from 'expo-intent-launcher';
import * as FileSystem from 'expo-file-system/legacy';
import { PermissionsAndroid, Platform } from 'react-native';

// 应用内 APK 下载与安装（Android）：
// 下载走 expo-file-system 的 DownloadResumable（带进度、可取消），落在应用缓存目录，
// 无需任何存储权限；安装先经 PermissionsAndroid 申请「安装未知应用」授权
// （Android 8+ 的 REQUEST_INSTALL_PACKAGES 特殊处理会拉起系统设置页），
// 再用 FileProvider content:// URI + ACTION_VIEW 交系统包安装器完成安装。

export const APK_MIME_TYPE = 'application/vnd.android.package-archive';
// android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION：临时授权目标应用读取 APK。
const FLAG_GRANT_READ_URI_PERMISSION = 1;
const ACTION_VIEW = 'android.intent.action.VIEW';

// RN 0.86 的类型定义没收录 Android 运行时确实存在的 REQUEST_INSTALL_PACKAGES
// （PermissionsAndroid.js Android 分支），经映射表取用。
type AndroidPermission = Parameters<typeof PermissionsAndroid.request>[0];
const REQUEST_INSTALL_PERMISSION = (PermissionsAndroid.PERMISSIONS as Record<string, AndroidPermission>)
  .REQUEST_INSTALL_PACKAGES;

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
    // REQUEST_INSTALL_PACKAGES：Android 8+ 系统会跳转「安装未知应用」授权页，
    // 用户开启后返回，request 以 granted/denied 结束。
    const granted = await PermissionsAndroid.request(REQUEST_INSTALL_PERMISSION);

    if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
      return { ok: false, reason: 'permission-denied' };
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
