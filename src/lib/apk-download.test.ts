import { PermissionsAndroid, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import {
  APK_MIME_TYPE,
  buildApkFileName,
  cancelApkDownload,
  downloadApk,
  downloadPercent,
  formatBytes,
  installApk,
} from './apk-download';

jest.mock('expo-file-system/legacy', () => {
  const downloadAsync = jest.fn();
  const cancelAsync = jest.fn();
  return {
    cacheDirectory: '/mock-cache/',
    createDownloadResumable: jest.fn(() => ({ downloadAsync, cancelAsync })),
    getContentUriAsync: jest.fn(async () => 'content://mock-provider/apk'),
    deleteAsync: jest.fn(),
  };
});

jest.mock('expo-intent-launcher', () => ({
  startActivityAsync: jest.fn(async () => ({ resultCode: -1, action: '' })),
}));

const fileSystemMock = jest.mocked(FileSystem);
const intentLauncherMock = jest.mocked(IntentLauncher);

describe('pure helpers', () => {
  it('builds a sanitized apk file name', () => {
    expect(buildApkFileName('1.2.3')).toBe('zcode-remote-v1.2.3.apk');
    expect(buildApkFileName('1.2.3 beta/x')).toBe('zcode-remote-v1.2.3_beta_x.apk');
  });

  it('formats byte sizes for humans', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
    expect(formatBytes(120 * 1024 * 1024)).toBe('120 MB');
    expect(formatBytes(-1)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
  });

  it('computes clamped download percent', () => {
    expect(downloadPercent(500, 1000)).toBe(50);
    expect(downloadPercent(1200, 1000)).toBe(100);
    expect(downloadPercent(10, 0)).toBe(0);
    expect(downloadPercent(Number.NaN, 100)).toBe(0);
  });
});

describe('downloadApk', () => {
  // 工厂 mock 每次都返回包装同一组 jest.fn 的任务对象：经第一次调用取出共享引用，
  // 之后直接在 downloadAsync/cancelAsync 上设定实现（mock 模块对象本身不可重新赋值）。
  function taskFns(): { downloadAsync: jest.Mock; cancelAsync: jest.Mock } {
    const create = fileSystemMock.createDownloadResumable as unknown as jest.Mock;
    if (create.mock.results.length === 0) {
      create();
    }
    return create.mock.results[0].value;
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('downloads into the cache dir and reports the file uri', async () => {
    taskFns().downloadAsync.mockResolvedValueOnce({
      uri: '/mock-cache/zcode-remote-v1.0.2.apk',
      status: 200,
      headers: {},
    });

    const outcome = await downloadApk('https://example.com/a.apk', '1.0.2', jest.fn());

    expect(outcome).toEqual({ ok: true, uri: '/mock-cache/zcode-remote-v1.0.2.apk' });
    expect(fileSystemMock.createDownloadResumable).toHaveBeenCalledWith(
      'https://example.com/a.apk',
      '/mock-cache/zcode-remote-v1.0.2.apk',
      {},
      expect.any(Function),
    );
  });

  it('maps progress writes to a percent-bearing progress object', () => {
    taskFns().downloadAsync.mockReturnValue(new Promise<void>(() => {}));

    const onProgress = jest.fn();
    void downloadApk('https://example.com/a.apk', '1.0.2', onProgress);

    const callback = (
      fileSystemMock.createDownloadResumable as unknown as jest.Mock
    ).mock.calls.at(-1)![3] as (progress: {
      totalBytesWritten: number;
      totalBytesExpectedToWrite: number;
    }) => void;
    callback({ totalBytesWritten: 512, totalBytesExpectedToWrite: 1024 });

    expect(onProgress).toHaveBeenCalledWith({
      receivedBytes: 512,
      totalBytes: 1024,
      percent: 50,
    });
  });

  it('reports a cancelled download distinctly from a network failure', async () => {
    let rejectDownload!: (error: Error) => void;
    taskFns().downloadAsync.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDownload = reject;
        }),
    );

    const pending = downloadApk('https://example.com/a.apk', '1.0.2', jest.fn());
    await cancelApkDownload();
    rejectDownload(new Error('Aborted'));

    expect(await pending).toEqual({ ok: false, reason: 'cancelled' });
    expect(taskFns().cancelAsync).toHaveBeenCalledTimes(1);
  });

  it('reports network failures as errors', async () => {
    taskFns().downloadAsync.mockRejectedValueOnce(new Error('network unreachable'));

    const outcome = await downloadApk('https://example.com/a.apk', '1.0.2', jest.fn());

    expect(outcome).toEqual({ ok: false, reason: 'error' });
  });
});

describe('installApk', () => {
  const originalPlatformOS = Platform.OS;

  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    jest.restoreAllMocks();
  });

  it('grants install permission and launches the package installer with a content uri', async () => {
    jest
      .spyOn(PermissionsAndroid, 'request')
      .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);

    const outcome = await installApk('/mock-cache/zcode-remote-v1.0.2.apk');

    expect(outcome).toEqual({ ok: true });
    expect(FileSystem.getContentUriAsync).toHaveBeenCalledWith(
      '/mock-cache/zcode-remote-v1.0.2.apk',
    );
    expect(intentLauncherMock.startActivityAsync).toHaveBeenCalledWith(
      'android.intent.action.VIEW',
      {
        data: 'content://mock-provider/apk',
        type: APK_MIME_TYPE,
        flags: 1,
      },
    );
  });

  it('reports permission denial without launching the installer', async () => {
    jest
      .spyOn(PermissionsAndroid, 'request')
      .mockResolvedValue(PermissionsAndroid.RESULTS.DENIED);

    const outcome = await installApk('/mock-cache/a.apk');

    expect(outcome).toEqual({ ok: false, reason: 'permission-denied' });
    expect(intentLauncherMock.startActivityAsync).not.toHaveBeenCalled();
  });

  it('surfaces installer launch failures', async () => {
    jest
      .spyOn(PermissionsAndroid, 'request')
      .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);
    (intentLauncherMock.startActivityAsync as jest.Mock).mockRejectedValue(
      new Error('Activity not found'),
    );

    const outcome = await installApk('/mock-cache/a.apk');

    expect(outcome).toEqual({ ok: false, reason: 'error', message: 'Activity not found' });
  });

  it('refuses to install on non-Android platforms', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });

    const outcome = await installApk('/mock-cache/a.apk');

    expect(outcome.ok).toBe(false);
    expect(intentLauncherMock.startActivityAsync).not.toHaveBeenCalled();
  });
});
