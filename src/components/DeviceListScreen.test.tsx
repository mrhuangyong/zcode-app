import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { Linking, Platform } from 'react-native';
import DeviceListScreen from './DeviceListScreen';
import type { RemoteDevice } from '../lib/secure-remote-store';
import { ThemeProvider } from '../lib/theme';

jest.mock('react-native-safe-area-context', () => {
  const React = jest.requireActual('react');
  return {
    SafeAreaView: jest.fn(({ children }) => <>{children}</>),
  };
});

const mockDownloadApk = jest.fn();
const mockCancelApkDownload = jest.fn();
const mockInstallApk = jest.fn();

jest.mock('../lib/apk-download', () => ({
  __esModule: true,
  downloadApk: (...args: unknown[]) => mockDownloadApk(...args),
  cancelApkDownload: (...args: unknown[]) => mockCancelApkDownload(...args),
  installApk: (...args: unknown[]) => mockInstallApk(...args),
  formatBytes: (bytes: number) => `${bytes} B`,
  buildApkFileName: (version: string) => `zcode-remote-v${version}.apk`,
  downloadPercent: (received: number, total: number) =>
    total > 0 ? Math.round((received / total) * 100) : 0,
  APK_MIME_TYPE: 'application/vnd.android.package-archive',
}));

// RemoteShell 同款手法：jest-expo 默认以 iOS 跑测试，Android 分支用 defineProperty 切换。
function setPlatformOS(value: 'ios' | 'android') {
  Object.defineProperty(Platform, 'OS', { configurable: true, value });
}

const remoteUrl =
  'https://zcode.z.ai/remote/v4?sid=session-id&hash=encoded%2Fvalue%3D&t=1&mid=mid&name=Mac.local&app_version=3.7.7';

function makeDevice(overrides: Partial<RemoteDevice> = {}): RemoteDevice {
  return {
    id: 'dev_1',
    url: remoteUrl,
    name: 'Mac.local',
    createdAt: 1723900000000,
    lastConnectedAt: 1723900000000,
    ...overrides,
  };
}

async function renderScreen(devices: RemoteDevice[] = [makeDevice()]) {
  return render(
    <DeviceListScreen
      devices={devices}
      activeDeviceId={null}
      update={null}
      onUpdateDismissed={jest.fn()}
      onConnect={jest.fn()}
      onRenameDevice={jest.fn()}
      onDeleteDevice={jest.fn()}
      onScanRequest={jest.fn()}
      onCheckUpdates={jest.fn()}
      checkingUpdates={false}
      manualCheck={null}
      onManualCheckDismissed={jest.fn()}
    />,
  );
}

afterEach(cleanup);

describe('DeviceListScreen', () => {
  it('renders each device with a redacted URL', async () => {
    await renderScreen();

    expect(screen.getByText('Mac.local')).toBeTruthy();
    expect(screen.getByText(/sid=%5Bredacted%5D/)).toBeTruthy();
  });

  it('renders the theme toggle and flips it on press', async () => {
    // 包真实 Provider：默认 context 的 setMode 是 noop，不会真正切换。
    await render(
      <ThemeProvider initialMode="dark">
        <DeviceListScreen
          devices={[makeDevice()]}
          activeDeviceId={null}
          update={null}
          onUpdateDismissed={jest.fn()}
          onConnect={jest.fn()}
          onRenameDevice={jest.fn()}
          onDeleteDevice={jest.fn()}
          onScanRequest={jest.fn()}
          onCheckUpdates={jest.fn()}
          checkingUpdates={false}
          manualCheck={null}
          onManualCheckDismissed={jest.fn()}
        />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('theme-toggle')).toBeTruthy();
    expect(screen.getByLabelText('切换明亮主题')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('theme-toggle'));
    });

    expect(screen.getByLabelText('切换黑暗主题')).toBeTruthy();
  });

  it('shows an empty state when no devices are paired', async () => {
    await renderScreen([]);

    expect(screen.getByText(/还没有设备/)).toBeTruthy();
  });

  it('connects a device when its card is pressed', async () => {
    const onConnect = jest.fn();
    const device = makeDevice();
    await render(
      <DeviceListScreen
        devices={[device]}
        activeDeviceId={null}
        update={null}
        onUpdateDismissed={jest.fn()}
        onConnect={onConnect}
        onRenameDevice={jest.fn()}
        onDeleteDevice={jest.fn()}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    await act(async () => {


      fireEvent.press(screen.getByLabelText(`连接设备 ${device.name}`));


    });

    expect(onConnect).toHaveBeenCalledWith(device.url);
  });

  it('renames a device through the menu dialog', async () => {
    const onRenameDevice = jest.fn();
    const device = makeDevice();
    await render(
      <DeviceListScreen
        devices={[device]}
        activeDeviceId={null}
        update={null}
        onUpdateDismissed={jest.fn()}
        onConnect={jest.fn()}
        onRenameDevice={onRenameDevice}
        onDeleteDevice={jest.fn()}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    await act(async () => {


      fireEvent.press(screen.getByTestId(`device-menu-${device.id}`));


    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('menu-rename'));
    });
    await act(async () => {
      fireEvent.changeText(screen.getByTestId('rename-input'), '主工作站');
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('rename-confirm'));
    });

    expect(onRenameDevice).toHaveBeenCalledWith(device.id, '主工作站');
  });

  it('deletes a device after confirmation', async () => {
    const onDeleteDevice = jest.fn();
    const device = makeDevice();
    await render(
      <DeviceListScreen
        devices={[device]}
        activeDeviceId={null}
        update={null}
        onUpdateDismissed={jest.fn()}
        onConnect={jest.fn()}
        onRenameDevice={jest.fn()}
        onDeleteDevice={onDeleteDevice}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    await act(async () => {


      fireEvent.press(screen.getByTestId(`device-menu-${device.id}`));


    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('menu-delete'));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('delete-confirm'));
    });

    expect(onDeleteDevice).toHaveBeenCalledWith(device.id);
  });

  it('does not delete when the confirmation is cancelled', async () => {
    const onDeleteDevice = jest.fn();
    const device = makeDevice();
    await render(
      <DeviceListScreen
        devices={[device]}
        activeDeviceId={null}
        update={null}
        onUpdateDismissed={jest.fn()}
        onConnect={jest.fn()}
        onRenameDevice={jest.fn()}
        onDeleteDevice={onDeleteDevice}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    await act(async () => {


      fireEvent.press(screen.getByTestId(`device-menu-${device.id}`));


    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('menu-delete'));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('delete-cancel'));
    });

    expect(onDeleteDevice).not.toHaveBeenCalled();
  });

  it('rejects an invalid pasted URL with an error message', async () => {
    const onConnect = jest.fn();
    await render(
      <DeviceListScreen
        devices={[]}
        activeDeviceId={null}
        update={null}
        onUpdateDismissed={jest.fn()}
        onConnect={onConnect}
        onRenameDevice={jest.fn()}
        onDeleteDevice={jest.fn()}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    await act(async () => {


      fireEvent.changeText(screen.getByTestId('remote-url-input'), 'javascript:alert(1)');


    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('connect-button'));
    });

    expect(screen.getByTestId('setup-error')).toBeTruthy();
    expect(onConnect).not.toHaveBeenCalled();
  });

  it('connects a valid pasted URL from the add card', async () => {
    const onConnect = jest.fn();
    await render(
      <DeviceListScreen
        devices={[]}
        activeDeviceId={null}
        update={null}
        onUpdateDismissed={jest.fn()}
        onConnect={onConnect}
        onRenameDevice={jest.fn()}
        onDeleteDevice={jest.fn()}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    await act(async () => {


      fireEvent.changeText(screen.getByTestId('remote-url-input'), remoteUrl);


    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('connect-button'));
    });

    expect(onConnect).toHaveBeenCalledWith(remoteUrl);
  });

  it('connects an arbitrary self-hosted http URL', async () => {
    const onConnect = jest.fn();
    const selfHostedUrl = 'http://192.168.1.10:8080/remote?sid=1';
    await render(
      <DeviceListScreen
        devices={[]}
        activeDeviceId={null}
        update={null}
        onUpdateDismissed={jest.fn()}
        onConnect={onConnect}
        onRenameDevice={jest.fn()}
        onDeleteDevice={jest.fn()}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    await act(async () => {


      fireEvent.changeText(screen.getByTestId('remote-url-input'), selfHostedUrl);


    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('connect-button'));
    });

    expect(onConnect).toHaveBeenCalledWith(selfHostedUrl);
  });

  it('renders the update banner and opens the download link', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await render(
      <DeviceListScreen
        devices={[]}
        activeDeviceId={null}
        update={{
          available: true,
          currentVersion: '1.0.0',
          release: {
            version: '1.0.1',
            apkUrl: 'https://github.com/mrhuangyong/zcode-app/releases/download/v1.0.1/zcode-remote-v1.0.1.apk',
            notes: '',
          },
        }}
        onUpdateDismissed={jest.fn()}
        onConnect={jest.fn()}
        onRenameDevice={jest.fn()}
        onDeleteDevice={jest.fn()}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    expect(screen.getByTestId('update-banner')).toBeTruthy();
    expect(screen.getByText(/发现新版本 v1\.0\.1/)).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('update-download-button'));
    });

    expect(openURL).toHaveBeenCalledWith(
      'https://github.com/mrhuangyong/zcode-app/releases/download/v1.0.1/zcode-remote-v1.0.1.apk',
    );
    openURL.mockRestore();
  });

  it('dismisses the update banner until the next launch', async () => {
    const onUpdateDismissed = jest.fn();
    await render(
      <DeviceListScreen
        devices={[]}
        activeDeviceId={null}
        update={{
          available: true,
          currentVersion: '1.0.0',
          release: { version: '1.0.1', apkUrl: 'https://example.com/a.apk', notes: '' },
        }}
        onUpdateDismissed={onUpdateDismissed}
        onConnect={jest.fn()}
        onRenameDevice={jest.fn()}
        onDeleteDevice={jest.fn()}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    await act(async () => {
      fireEvent.press(screen.getByTestId('update-dismiss-button'));
    });

    expect(onUpdateDismissed).toHaveBeenCalledTimes(1);
  });

  it('shows no update banner when the check reports nothing new', async () => {
    await renderScreen();

    expect(screen.queryByTestId('update-banner')).toBeNull();
  });

  it('opens the scanner from the add card', async () => {
    const onScanRequest = jest.fn();
    await render(
      <DeviceListScreen
        devices={[]}
        activeDeviceId={null}
        update={null}
        onUpdateDismissed={jest.fn()}
        onConnect={jest.fn()}
        onRenameDevice={jest.fn()}
        onDeleteDevice={jest.fn()}
        onScanRequest={onScanRequest}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );

    await act(async () => {


      fireEvent.press(screen.getByTestId('open-scanner-button'));


    });

    expect(onScanRequest).toHaveBeenCalledTimes(1);
  });
});

describe('DeviceListScreen Android in-app update', () => {
  const release = {
    version: '1.0.1',
    apkUrl:
      'https://github.com/mrhuangyong/zcode-app/releases/download/v1.0.1/zcode-remote-v1.0.1.apk',
    notes: '',
  };

  async function renderWithUpdate() {
    await render(
      <DeviceListScreen
        devices={[]}
        activeDeviceId={null}
        update={{ available: true, currentVersion: '1.0.0', release }}
        onUpdateDismissed={jest.fn()}
        onConnect={jest.fn()}
        onRenameDevice={jest.fn()}
        onDeleteDevice={jest.fn()}
        onScanRequest={jest.fn()}
        onCheckUpdates={jest.fn()}
        checkingUpdates={false}
        manualCheck={null}
        onManualCheckDismissed={jest.fn()}
      />,
    );
  }

  beforeEach(() => {
    mockDownloadApk.mockReset();
    mockCancelApkDownload.mockReset();
    mockInstallApk.mockReset();
    setPlatformOS('android');
  });

  afterEach(() => {
    setPlatformOS('ios');
  });

  it('downloads the apk in-app with visible progress, then offers install', async () => {
    let resolveDownload!: (outcome: { ok: true; uri: string } | { ok: false; reason: string }) => void;
    mockDownloadApk.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDownload = resolve;
        }),
    );
    await renderWithUpdate();

    await act(async () => {
      fireEvent.press(screen.getByTestId('update-download-button'));
    });

    expect(mockDownloadApk).toHaveBeenCalledWith(
      release.apkUrl,
      release.version,
      expect.any(Function),
    );
    expect(screen.getByTestId('update-cancel-button')).toBeTruthy();

    const onProgress = mockDownloadApk.mock.calls[0][2] as (p: {
      receivedBytes: number;
      totalBytes: number;
      percent: number;
    }) => void;
    await act(async () => {
      onProgress({ receivedBytes: 512, totalBytes: 1024, percent: 50 });
    });
    expect(screen.getByText(/50%/)).toBeTruthy();

    await act(async () => {
      resolveDownload({ ok: true, uri: '/mock-cache/zcode-remote-v1.0.1.apk' });
    });
    expect(screen.getByTestId('update-install-button')).toBeTruthy();

    mockInstallApk.mockResolvedValue({ ok: true });
    await act(async () => {
      fireEvent.press(screen.getByTestId('update-install-button'));
    });
    expect(mockInstallApk).toHaveBeenCalledWith('/mock-cache/zcode-remote-v1.0.1.apk');
  });

  it('cancels an in-flight download', async () => {
    mockDownloadApk.mockImplementation(() => new Promise(() => {}));
    mockCancelApkDownload.mockResolvedValue(undefined);
    await renderWithUpdate();

    await act(async () => {
      fireEvent.press(screen.getByTestId('update-download-button'));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('update-cancel-button'));
    });

    expect(mockCancelApkDownload).toHaveBeenCalledTimes(1);
  });

  it('falls back to browser download when the in-app download fails', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    mockDownloadApk.mockResolvedValue({ ok: false, reason: 'error' });
    await renderWithUpdate();

    await act(async () => {
      fireEvent.press(screen.getByTestId('update-download-button'));
    });

    expect(screen.getByTestId('update-retry-button')).toBeTruthy();
    expect(screen.getByTestId('update-error')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('update-browser-button'));
    });

    expect(openURL).toHaveBeenCalledWith(release.apkUrl);
    openURL.mockRestore();
  });

  it('shows a grant hint when install permission is denied', async () => {
    mockDownloadApk.mockResolvedValue({ ok: true, uri: '/mock-cache/a.apk' });
    mockInstallApk.mockResolvedValue({ ok: false, reason: 'permission-denied' });
    await renderWithUpdate();

    await act(async () => {
      fireEvent.press(screen.getByTestId('update-download-button'));
    });
    expect(screen.getByTestId('update-install-button')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('update-install-button'));
    });
    expect(screen.getByTestId('update-error').props.children).toContain('安装未知应用');
  });
});

describe('DeviceListScreen manual update check', () => {
  const baseProps = {
    devices: [] as RemoteDevice[],
    activeDeviceId: null,
    update: null,
    onUpdateDismissed: jest.fn(),
    onCheckUpdates: jest.fn(),
    checkingUpdates: false,
    manualCheck: null,
    onManualCheckDismissed: jest.fn(),
    onConnect: jest.fn(),
    onRenameDevice: jest.fn(),
    onDeleteDevice: jest.fn(),
    onScanRequest: jest.fn(),
  };

  // 与文件其余用例一致：统一由外层 afterEach(cleanup) 清理，避免重复注册导致 screen 错乱。

  it('renders a check-updates button that triggers the manual check', async () => {
    const onCheckUpdates = jest.fn();
    await render(<DeviceListScreen {...baseProps} onCheckUpdates={onCheckUpdates} />);

    await act(async () => {
      fireEvent.press(screen.getByTestId('check-updates-button'));
    });

    expect(onCheckUpdates).toHaveBeenCalledTimes(1);
  });

  it('disables the button and shows a spinner while a check is in flight', async () => {
    const onCheckUpdates = jest.fn();
    await render(
      <DeviceListScreen {...baseProps} onCheckUpdates={onCheckUpdates} checkingUpdates />,
    );

    const button = screen.getByTestId('check-updates-button');
    expect(button.props.accessibilityState.busy).toBe(true);

    await act(async () => {
      fireEvent.press(button);
    });

    // 禁用态下不重复触发（App 层也有 checking 守卫，这里是双保险）
    expect(onCheckUpdates).not.toHaveBeenCalled();
  });

  it('renders no result banner before a manual check', async () => {
    await render(<DeviceListScreen {...baseProps} />);

    expect(screen.queryByTestId('manual-check-banner')).toBeNull();
  });

  it('reports that a new version is available', async () => {
    await render(
      <DeviceListScreen {...baseProps} manualCheck={{ kind: 'available', version: '1.1.0' }} />,
    );

    // 该 Text 的 children 是两段（「发现新版本」+「 v1.1.0」），RNTL 精确匹配不到片段，
    // 取节点拼接后的完整文本断言。
    const text = screen.getByTestId('manual-check-banner').props.children[0];
    expect(text.props.children.join('')).toBe('发现新版本 v1.1.0');
  });

  it('reports that the app is already up to date', async () => {
    await render(<DeviceListScreen {...baseProps} manualCheck={{ kind: 'current' }} />);

    expect(screen.getByText('已是最新版本')).toBeTruthy();
  });

  it('reports a failed check with an error style', async () => {
    await render(<DeviceListScreen {...baseProps} manualCheck={{ kind: 'failed' }} />);

    const text = screen.getByText('检查更新失败：请检查网络后重试');
    expect(text.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ color: expect.any(String) })]),
    );
  });

  it('dismisses the result banner', async () => {
    const onManualCheckDismissed = jest.fn();
    await render(
      <DeviceListScreen
        {...baseProps}
        manualCheck={{ kind: 'current' }}
        onManualCheckDismissed={onManualCheckDismissed}
      />,
    );

    await act(async () => {
      fireEvent.press(screen.getByTestId('manual-check-dismiss'));
    });

    expect(onManualCheckDismissed).toHaveBeenCalledTimes(1);
  });
});
