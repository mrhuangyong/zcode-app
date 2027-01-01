import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  cancelApkDownload,
  downloadApk,
  formatBytes,
  installApk,
  type DownloadProgress,
} from '../lib/apk-download';
import { normalizeRemoteUrl, redactRemoteUrl } from '../lib/remote-url';
import type { RemoteDevice } from '../lib/secure-remote-store';
import { useTheme, monoFont, type Theme } from '../lib/theme';
import type { ManualUpdateCheck, RemoteRelease, UpdateCheckResult } from '../lib/updater';

type DeviceListScreenProps = {
  devices: RemoteDevice[];
  activeDeviceId: string | null;
  update: UpdateCheckResult | null;
  onUpdateDismissed: () => void;
  onCheckUpdates: () => void | Promise<void>;
  checkingUpdates: boolean;
  manualCheck: ManualUpdateCheck | null;
  onManualCheckDismissed: () => void;
  onConnect: (url: string) => void | Promise<void>;
  onRenameDevice: (id: string, name: string) => void | Promise<void>;
  onDeleteDevice: (id: string) => void | Promise<void>;
  onScanRequest: () => void;
};

const MANUAL_CHECK_TEXT: Record<ManualUpdateCheck['kind'], string> = {
  available: '发现新版本',
  current: '已是最新版本',
  failed: '检查更新失败：请检查网络后重试',
};

function formatLastConnected(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => value.toString().padStart(2, '0');

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

type UpdateBannerProps = {
  release: RemoteRelease;
  currentVersion: string;
  onDismiss: () => void;
};

// 更新卡片独立成组件，由调用方按版本号设置 key：版本变化时整卡重挂载，
// 下载状态随之归零（避免 effect 内 setState，也杜绝「立即安装」指向旧 APK）。
function UpdateBanner({ release, currentVersion, onDismiss }: UpdateBannerProps) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  // iOS 无法安装 APK：保持跳系统浏览器直链；Android 走应用内下载 + 系统安装器。
  const isAndroid = Platform.OS === 'android';
  // 状态机：idle（下载）→ downloading（进度/取消）→ ready（安装）→ failed（重试）。
  const [downloadStage, setDownloadStage] = useState<
    'idle' | 'downloading' | 'ready' | 'failed'
  >('idle');
  const [progress, setProgress] = useState<DownloadProgress>({
    receivedBytes: 0,
    totalBytes: 0,
    percent: 0,
  });
  const [downloadedUri, setDownloadedUri] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const lastProgressAtRef = useRef(0);

  const handleDownloadProgress = useCallback((next: DownloadProgress) => {
    const now = Date.now();
    // 分片回调非常密集：节流到 ~200ms，完成时立即同步最终进度。
    if (next.percent >= 100 || now - lastProgressAtRef.current >= 200) {
      lastProgressAtRef.current = now;
      setProgress(next);
    }
  }, []);

  const startDownload = useCallback(
    (apkUrl: string, version: string) => {
      setUpdateError(null);
      setProgress({ receivedBytes: 0, totalBytes: 0, percent: 0 });
      setDownloadStage('downloading');

      void downloadApk(apkUrl, version, handleDownloadProgress).then((outcome) => {
        if (outcome.ok) {
          setDownloadedUri(outcome.uri);
          setDownloadStage('ready');
        } else if (outcome.reason === 'cancelled') {
          setDownloadStage('idle');
        } else {
          setDownloadStage('failed');
          setUpdateError('下载中断：GitHub 连接不稳定，可重试，或改用浏览器下载。');
        }
      });
    },
    [handleDownloadProgress],
  );

  const startInstall = useCallback(async (uri: string) => {
    setUpdateError(null);
    const outcome = await installApk(uri);

    if (!outcome.ok) {
      // APK 已在本地，保持 ready 阶段：授权后直接再按「立即安装」。
      setUpdateError(
        outcome.reason === 'permission-denied'
          ? '系统暂未放行安装：已尝试打开「安装未知应用」设置，允许后返回再按一次「立即安装」。'
          : `无法拉起系统安装器${outcome.message ? `（${outcome.message}）` : ''}，可改用浏览器下载。`,
      );
    }
  }, []);

  return (
    <View testID="update-banner" style={styles.updateCard}>
      <Text style={styles.updateEyebrow}>update ▸ available</Text>
      <View style={styles.updateRow}>
        <View style={styles.updateMain}>
          <Text style={styles.updateText}>
            发现新版本 v{release.version}（当前 v{currentVersion}）
          </Text>
          {isAndroid && downloadStage === 'downloading' ? (
            <Text testID="update-progress-text" style={styles.updateProgressText}>
              {progress.totalBytes > 0
                ? `已下载 ${formatBytes(progress.receivedBytes)} / ${formatBytes(
                    progress.totalBytes,
                  )}（${progress.percent}%）`
                : '正在连接 GitHub…'}
            </Text>
          ) : null}
        </View>
        {!isAndroid ? (
          <Pressable
            testID="update-download-button"
            accessibilityRole="button"
            accessibilityLabel={`下载新版本 v${release.version}`}
            onPress={() => void Linking.openURL(release.apkUrl)}
            style={({ pressed }) => [styles.updateButton, pressed && styles.pressed]}
          >
            <Text style={styles.updateButtonText}>下载</Text>
          </Pressable>
        ) : downloadStage === 'downloading' ? (
          <Pressable
            testID="update-cancel-button"
            accessibilityRole="button"
            accessibilityLabel="取消下载新版本"
            onPress={() => void cancelApkDownload()}
            style={({ pressed }) => [styles.updateCancelButton, pressed && styles.pressed]}
          >
            <Text style={styles.updateCancelText}>取消</Text>
          </Pressable>
        ) : downloadStage === 'ready' && downloadedUri ? (
          <Pressable
            testID="update-install-button"
            accessibilityRole="button"
            accessibilityLabel={`安装新版本 v${release.version}`}
            onPress={() => void startInstall(downloadedUri)}
            style={({ pressed }) => [styles.updateButton, pressed && styles.pressed]}
          >
            <Text style={styles.updateButtonText}>立即安装</Text>
          </Pressable>
        ) : downloadStage === 'failed' ? (
          <Pressable
            testID="update-retry-button"
            accessibilityRole="button"
            accessibilityLabel="重试下载新版本"
            onPress={() => startDownload(release.apkUrl, release.version)}
            style={({ pressed }) => [styles.updateButton, pressed && styles.pressed]}
          >
            <Text style={styles.updateButtonText}>重试</Text>
          </Pressable>
        ) : (
          <Pressable
            testID="update-download-button"
            accessibilityRole="button"
            accessibilityLabel={`下载新版本 v${release.version}`}
            onPress={() => startDownload(release.apkUrl, release.version)}
            style={({ pressed }) => [styles.updateButton, pressed && styles.pressed]}
          >
            <Text style={styles.updateButtonText}>下载</Text>
          </Pressable>
        )}
        <Pressable
          testID="update-dismiss-button"
          accessibilityRole="button"
          accessibilityLabel="忽略本次更新提示"
          onPress={onDismiss}
          style={({ pressed }) => [styles.updateDismiss, pressed && styles.pressed]}
          hitSlop={8}
        >
          <Text style={styles.updateDismissText}>✕</Text>
        </Pressable>
      </View>
      {isAndroid && downloadStage === 'downloading' ? (
        <View style={styles.updateProgressTrack}>
          <View
            style={[styles.updateProgressFill, { width: `${Math.max(3, progress.percent)}%` }]}
          />
        </View>
      ) : null}
      {updateError ? (
        <View style={styles.updateErrorBlock}>
          <Text testID="update-error" style={styles.updateErrorText}>
            {updateError}
          </Text>
          <Pressable
            testID="update-browser-button"
            accessibilityRole="button"
            accessibilityLabel="用系统浏览器下载新版本"
            onPress={() => void Linking.openURL(release.apkUrl)}
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <Text style={styles.updateBrowserText}>▸ 用浏览器下载</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

export default function DeviceListScreen({
  devices,
  activeDeviceId,
  update,
  onUpdateDismissed,
  onCheckUpdates,
  checkingUpdates,
  manualCheck,
  onManualCheckDismissed,
  onConnect,
  onRenameDevice,
  onDeleteDevice,
  onScanRequest,
}: DeviceListScreenProps) {
  const { theme, mode, setMode } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [menuDeviceId, setMenuDeviceId] = useState<string | null>(null);
  const [renameDevice, setRenameDevice] = useState<RemoteDevice | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteDevice, setDeleteDevice] = useState<RemoteDevice | null>(null);
  const normalized = normalizeRemoteUrl(value);
  const preview = normalized ? redactRemoteUrl(normalized) : null;
  const menuDevice = devices.find((device) => device.id === menuDeviceId) ?? null;

  const connect = () => {
    if (!normalized) {
      setError('链接无效：请粘贴以 http(s):// 开头的远控页面地址。');
      return;
    }

    setError(null);
    setValue('');
    void onConnect(normalized);
  };

  const submitRename = () => {
    if (!renameDevice) {
      return;
    }

    const name = renameValue.trim();

    if (name.length === 0) {
      return;
    }

    setRenameDevice(null);
    void onRenameDevice(renameDevice.id, name);
  };

  const submitDelete = () => {
    if (!deleteDevice) {
      return;
    }

    const target = deleteDevice;
    setDeleteDevice(null);
    setMenuDeviceId(null);
    void onDeleteDevice(target.id);
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.headRow}>
          <Text style={styles.eyebrow}>zcode ▸ paired hosts</Text>
          <View style={styles.headActions}>
            <Pressable
              testID="check-updates-button"
              accessibilityRole="button"
              accessibilityLabel="检查应用更新"
              accessibilityState={{ busy: checkingUpdates }}
              disabled={checkingUpdates}
              onPress={() => void onCheckUpdates()}
              style={({ pressed }) => [styles.themeButton, pressed && styles.pressed]}
              hitSlop={8}
            >
              {checkingUpdates ? (
                <ActivityIndicator size="small" color={theme.colors.accentMuted} />
              ) : (
                <Text style={styles.themeIcon}>↑</Text>
              )}
            </Pressable>
            <Pressable
              testID="theme-toggle"
              accessibilityRole="button"
              accessibilityLabel={mode === 'light' ? '切换黑暗主题' : '切换明亮主题'}
              onPress={() => setMode(mode === 'light' ? 'dark' : 'light')}
              style={({ pressed }) => [styles.themeButton, pressed && styles.pressed]}
              hitSlop={8}
            >
              <Text style={styles.themeIcon}>{mode === 'light' ? '☾' : '☀'}</Text>
            </Pressable>
          </View>
        </View>
        <Text style={styles.title}>我的设备</Text>
        <Text style={styles.subtitle}>
          扫码或粘贴远控链接添加桌面端设备，点击设备即可继续远控会话。
        </Text>

        {manualCheck ? (
          <View testID="manual-check-banner" style={styles.manualCheck}>
            <Text
              style={[
                styles.manualCheckText,
                manualCheck.kind === 'failed' && styles.manualCheckError,
              ]}
            >
              {MANUAL_CHECK_TEXT[manualCheck.kind]}
              {manualCheck.kind === 'available' ? ` v${manualCheck.version}` : ''}
            </Text>
            <Pressable
              testID="manual-check-dismiss"
              accessibilityRole="button"
              accessibilityLabel="关闭检查结果"
              onPress={onManualCheckDismissed}
              style={({ pressed }) => [styles.updateDismiss, pressed && styles.pressed]}
              hitSlop={8}
            >
              <Text style={styles.updateDismissText}>✕</Text>
            </Pressable>
          </View>
        ) : null}

        {update?.available ? (
          <UpdateBanner
            key={update.release.version}
            release={update.release}
            currentVersion={update.currentVersion}
            onDismiss={onUpdateDismissed}
          />
        ) : null}

        {devices.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyReadout}>no paired hosts</Text>
            <Text style={styles.emptyText}>
              还没有设备。用下方「添加设备」扫描桌面端 ZCode 生成的连接二维码。
            </Text>
          </View>
        ) : (
          <View style={styles.list}>
            {devices.map((device) => (
              <View key={device.id} style={styles.deviceCard} testID={`device-item-${device.id}`}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`连接设备 ${device.name}`}
                  onPress={() => void onConnect(device.url)}
                  style={({ pressed }) => [styles.deviceMain, pressed && styles.pressed]}
                >
                  <View style={styles.deviceNameRow}>
                    <Text style={styles.deviceName} numberOfLines={1}>
                      {device.name}
                    </Text>
                    {device.id === activeDeviceId ? (
                      <View style={styles.activeBadge}>
                        <Text style={styles.activeBadgeText}>当前</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={styles.deviceUrl} numberOfLines={1}>
                    {redactRemoteUrl(device.url)}
                  </Text>
                  <Text style={styles.deviceMeta}>
                    last link ▸ {formatLastConnected(device.lastConnectedAt)}
                  </Text>
                </Pressable>
                <Pressable
                  testID={`device-menu-${device.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`管理设备 ${device.name}`}
                  onPress={() => setMenuDeviceId(device.id)}
                  style={({ pressed }) => [styles.menuButton, pressed && styles.pressed]}
                  hitSlop={8}
                >
                  <Text style={styles.menuIcon}>⋯</Text>
                </Pressable>
              </View>
            ))}
          </View>
        )}

        <View testID="add-device-card" style={styles.card}>
          <Text style={styles.cardEyebrow}>add host</Text>
          <Pressable
            testID="open-scanner-button"
            accessibilityRole="button"
            accessibilityLabel="扫码连接桌面端 ZCode"
            onPress={onScanRequest}
            style={({ pressed }) => [styles.scanButton, pressed && styles.pressed]}
          >
            <Text style={styles.scanButtonText}>扫码添加</Text>
          </Pressable>

          <View style={styles.orRow}>
            <View style={styles.orRule} />
            <Text style={styles.orLabel}>或粘贴远控链接</Text>
            <View style={styles.orRule} />
          </View>

          <TextInput
            testID="remote-url-input"
            value={value}
            onChangeText={(next) => {
              setValue(next);
              setError(null);
            }}
            style={[styles.input, error ? styles.inputError : null]}
            placeholder="https://your-remote.example.com?..."
            placeholderTextColor={theme.colors.faint}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            textContentType="URL"
          />
          {error ? (
            <Text testID="setup-error" style={styles.error}>
              {error}
            </Text>
          ) : null}
          {preview ? (
            <View style={styles.previewBlock}>
              <Text style={styles.previewLabel}>安全预览</Text>
              <Text style={styles.previewValue} numberOfLines={2}>
                {preview}
              </Text>
            </View>
          ) : null}

          <View style={styles.actionRow}>
            <Pressable
              testID="connect-button"
              accessibilityRole="button"
              accessibilityLabel="连接桌面端"
              onPress={connect}
              style={({ pressed }) => [styles.connectButton, pressed && styles.pressed]}
            >
              <Text style={styles.connectButtonText}>添加并连接</Text>
            </Pressable>
            {value.length > 0 ? (
              <Pressable
                testID="clear-button"
                accessibilityRole="button"
                accessibilityLabel="清空链接"
                onPress={() => {
                  setValue('');
                  setError(null);
                }}
                style={({ pressed }) => [styles.clearButton, pressed && styles.pressed]}
              >
                <Text style={styles.clearButtonText}>清空</Text>
              </Pressable>
            ) : null}
          </View>

          <Text style={styles.security}>
            凭据只保存在本机安全存储，不会同步到第三方服务，也不会显示完整链接。
          </Text>
        </View>
      </ScrollView>

      <Modal
        visible={menuDevice !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuDeviceId(null)}
      >
        <Pressable style={styles.overlay} onPress={() => setMenuDeviceId(null)}>
          <View style={styles.menuSheet}>
            {menuDevice ? (
              <>
                <Text style={styles.menuTitle} numberOfLines={1}>
                  {menuDevice.name}
                </Text>
                <Pressable
                  testID="menu-rename"
                  accessibilityRole="button"
                  accessibilityLabel="重命名设备"
                  onPress={() => {
                    setRenameDevice(menuDevice);
                    setRenameValue(menuDevice.name);
                    setMenuDeviceId(null);
                  }}
                  style={({ pressed }) => [styles.menuAction, pressed && styles.pressed]}
                >
                  <Text style={styles.menuActionText}>重命名</Text>
                </Pressable>
                <Pressable
                  testID="menu-delete"
                  accessibilityRole="button"
                  accessibilityLabel="删除设备"
                  onPress={() => {
                    setDeleteDevice(menuDevice);
                    setMenuDeviceId(null);
                  }}
                  style={({ pressed }) => [styles.menuActionDanger, pressed && styles.pressed]}
                >
                  <Text style={styles.menuActionDangerText}>删除设备</Text>
                </Pressable>
              </>
            ) : null}
          </View>
        </Pressable>
      </Modal>

      <Modal
        visible={renameDevice !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setRenameDevice(null)}
      >
        <View style={styles.overlay}>
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>重命名设备</Text>
            <TextInput
              testID="rename-input"
              value={renameValue}
              onChangeText={setRenameValue}
              style={styles.renameInput}
              placeholder="设备名称"
              placeholderTextColor={theme.colors.faint}
              autoFocus
              maxLength={40}
              autoCapitalize="none"
              autoCorrect={false}
              onSubmitEditing={submitRename}
            />
            <View style={styles.dialogActions}>
              <Pressable
                testID="rename-cancel"
                accessibilityRole="button"
                accessibilityLabel="取消重命名"
                onPress={() => setRenameDevice(null)}
                style={({ pressed }) => [styles.dialogButton, pressed && styles.pressed]}
              >
                <Text style={styles.dialogCancelText}>取消</Text>
              </Pressable>
              <Pressable
                testID="rename-confirm"
                accessibilityRole="button"
                accessibilityLabel="确认重命名"
                onPress={submitRename}
                disabled={renameValue.trim().length === 0}
                style={({ pressed }) => [
                  styles.dialogButtonPrimary,
                  renameValue.trim().length === 0 && styles.dialogButtonDisabled,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.dialogConfirmText}>保存</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={deleteDevice !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setDeleteDevice(null)}
      >
        <View style={styles.overlay}>
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>删除设备</Text>
            <Text style={styles.dialogBody}>
              确定删除「{deleteDevice?.name}」吗？删除后需要重新扫码或粘贴链接才能连接。
            </Text>
            <View style={styles.dialogActions}>
              <Pressable
                testID="delete-cancel"
                accessibilityRole="button"
                accessibilityLabel="取消删除"
                onPress={() => setDeleteDevice(null)}
                style={({ pressed }) => [styles.dialogButton, pressed && styles.pressed]}
              >
                <Text style={styles.dialogCancelText}>取消</Text>
              </Pressable>
              <Pressable
                testID="delete-confirm"
                accessibilityRole="button"
                accessibilityLabel="确认删除设备"
                onPress={submitDelete}
                style={({ pressed }) => [styles.dialogButtonDanger, pressed && styles.pressed]}
              >
                <Text style={styles.dialogDangerText}>删除</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = ({ colors, type }: Theme) =>
  StyleSheet.create({
  safeArea: { backgroundColor: colors.void, flex: 1 },
  container: { padding: 24, paddingBottom: 48, gap: 14 },
  headRow: { alignItems: 'center', flexDirection: 'row', gap: 10, justifyContent: 'space-between' },
  headActions: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  eyebrow: { ...type.monoEyebrow, color: colors.ultramarine },
  themeButton: {
    alignItems: 'center',
    backgroundColor: colors.panelDeep,
    borderColor: colors.hairline,
    borderRadius: 10,
    borderWidth: 1,
    height: 34,
    justifyContent: 'center',
    width: 34,
  },
  themeIcon: { color: colors.accentMuted, fontSize: 16, lineHeight: 20 },
  title: { ...type.display, marginTop: 0 },
  subtitle: { ...type.body, marginBottom: 8 },
  updateCard: {
    backgroundColor: colors.panel,
    borderColor: 'rgba(61,110,255,0.45)',
    borderRadius: 16,
    borderWidth: 1,
    gap: 8,
    marginBottom: 4,
    padding: 14,
  },
  updateEyebrow: { ...type.monoEyebrow, color: colors.accentMuted },
  updateRow: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  updateMain: { flex: 1 },
  updateText: { color: colors.text, fontSize: 14 },
  updateButton: {
    alignItems: 'center',
    backgroundColor: colors.ultramarine,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  updateButtonText: { color: colors.onAccent, fontSize: 13, fontWeight: '700' },
  updateCancelButton: {
    alignItems: 'center',
    backgroundColor: colors.panelDeep,
    borderColor: colors.hairline,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  updateCancelText: { color: colors.dim, fontSize: 13, fontWeight: '700' },
  updateProgressText: { ...type.monoReadout, color: colors.faint, marginTop: 4 },
  updateProgressTrack: {
    backgroundColor: colors.hairline,
    borderRadius: 3,
    height: 4,
    overflow: 'hidden',
  },
  updateProgressFill: { backgroundColor: colors.ultramarine, height: '100%' },
  updateErrorBlock: { gap: 6, marginTop: 2 },
  updateErrorText: { color: colors.danger, fontSize: 12.5, lineHeight: 18 },
  updateBrowserText: { ...type.monoEyebrow, color: colors.accentMuted },
  updateDismiss: {
    alignItems: 'center',
    height: 34,
    justifyContent: 'center',
    width: 30,
  },
  updateDismissText: { color: colors.faint, fontSize: 15 },
  manualCheck: {
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderColor: colors.hairline,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    marginBottom: 4,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  manualCheckText: { color: colors.dim, flex: 1, fontSize: 13.5 },
  manualCheckError: { color: colors.danger },
  emptyCard: {
    backgroundColor: colors.panel,
    borderColor: colors.hairline,
    borderRadius: 20,
    borderWidth: 1,
    gap: 8,
    padding: 22,
  },
  emptyReadout: { ...type.monoReadout, color: colors.faint },
  emptyText: { color: colors.dim, fontSize: 14, lineHeight: 21 },
  list: { gap: 10 },
  deviceCard: {
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderColor: colors.hairline,
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    padding: 16,
  },
  deviceMain: { flex: 1, gap: 4 },
  deviceNameRow: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  deviceName: { color: colors.text, flexShrink: 1, fontSize: 16, fontWeight: '700' },
  activeBadge: {
    backgroundColor: colors.signalSoft,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  activeBadgeText: { color: colors.signal, fontFamily: monoFont, fontSize: 11 },
  deviceUrl: { ...type.monoReadout, color: colors.faint },
  deviceMeta: { ...type.monoEyebrow, fontSize: 11 },
  menuButton: {
    alignItems: 'center',
    borderRadius: 10,
    height: 34,
    justifyContent: 'center',
    width: 34,
  },
  menuIcon: { color: colors.dim, fontSize: 20, lineHeight: 24 },
  card: {
    backgroundColor: colors.panel,
    borderColor: colors.hairline,
    borderWidth: 1,
    borderRadius: 20,
    marginTop: 10,
    padding: 18,
    gap: 13,
  },
  cardEyebrow: { ...type.monoEyebrow },
  scanButton: {
    alignItems: 'center',
    backgroundColor: colors.ultramarine,
    borderRadius: 14,
    paddingVertical: 15,
  },
  scanButtonText: { color: colors.onAccent, fontSize: 16, fontWeight: '700' },
  orRow: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  orRule: { backgroundColor: colors.hairline, flex: 1, height: 1 },
  orLabel: { ...type.monoEyebrow, color: colors.faint },
  input: {
    color: colors.text,
    fontFamily: monoFont,
    backgroundColor: colors.panelDeep,
    borderColor: colors.hairline,
    borderRadius: 12,
    borderWidth: 1,
    minHeight: 88,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 13,
    lineHeight: 20,
    textAlignVertical: 'top',
  },
  inputError: { borderColor: colors.danger },
  error: { color: colors.danger, fontSize: 13, lineHeight: 19 },
  previewBlock: { gap: 5 },
  previewLabel: { ...type.monoEyebrow, color: colors.faint },
  previewValue: { ...type.monoReadout },
  actionRow: { flexDirection: 'row', gap: 10 },
  connectButton: {
    alignItems: 'center',
    backgroundColor: colors.ultramarineSoft,
    borderColor: 'rgba(61,110,255,0.55)',
    borderRadius: 14,
    borderWidth: 1.5,
    flex: 1,
    paddingVertical: 14,
  },
  connectButtonText: { color: colors.accentMuted, fontSize: 15, fontWeight: '700' },
  clearButton: {
    alignItems: 'center',
    borderRadius: 14,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  clearButtonText: { color: colors.faint, fontSize: 15, fontWeight: '600' },
  security: { color: colors.faint, fontSize: 12, lineHeight: 18 },
  overlay: {
    alignItems: 'center',
    backgroundColor: 'rgba(4,6,12,0.72)',
    flex: 1,
    justifyContent: 'center',
    padding: 28,
  },
  menuSheet: {
    backgroundColor: colors.panel,
    borderColor: colors.hairline,
    borderRadius: 16,
    borderWidth: 1,
    minWidth: 240,
    overflow: 'hidden',
  },
  menuTitle: {
    color: colors.faint,
    fontFamily: monoFont,
    fontSize: 12,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 6,
  },
  menuAction: { paddingVertical: 14, paddingHorizontal: 18 },
  menuActionText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  menuActionDanger: { paddingVertical: 14, paddingHorizontal: 18, borderTopWidth: 1, borderColor: colors.hairline },
  menuActionDangerText: { color: colors.danger, fontSize: 15, fontWeight: '600' },
  dialog: {
    backgroundColor: colors.panel,
    borderColor: colors.hairline,
    borderRadius: 18,
    borderWidth: 1,
    gap: 14,
    padding: 20,
    width: '100%',
  },
  dialogTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  dialogBody: { color: colors.dim, fontSize: 14, lineHeight: 21 },
  renameInput: {
    backgroundColor: colors.panelDeep,
    borderColor: colors.hairline,
    borderRadius: 12,
    borderWidth: 1,
    color: colors.text,
    fontSize: 15,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  dialogActions: { flexDirection: 'row', gap: 10 },
  dialogButton: {
    alignItems: 'center',
    borderRadius: 12,
    flex: 1,
    paddingVertical: 13,
  },
  dialogCancelText: { color: colors.dim, fontSize: 15, fontWeight: '600' },
  dialogButtonPrimary: {
    alignItems: 'center',
    backgroundColor: colors.ultramarine,
    borderRadius: 12,
    flex: 1,
    paddingVertical: 13,
  },
  dialogButtonDisabled: { opacity: 0.4 },
  dialogConfirmText: { color: colors.onAccent, fontSize: 15, fontWeight: '700' },
  dialogButtonDanger: {
    alignItems: 'center',
    backgroundColor: colors.dangerSoft,
    borderColor: 'rgba(255,138,128,0.45)',
    borderRadius: 12,
    borderWidth: 1.5,
    flex: 1,
    paddingVertical: 13,
  },
  dialogDangerText: { color: colors.danger, fontSize: 15, fontWeight: '700' },
  pressed: { opacity: colors.pressed },
  });

