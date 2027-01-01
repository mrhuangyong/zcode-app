import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import RemoteShell from './src/components/RemoteShell';
import QRScannerScreen from './src/components/QRScannerScreen';
import DeviceListScreen from './src/components/DeviceListScreen';
import { parseConnectDeepLink } from './src/lib/remote-url';
import {
  deleteDevice,
  loadDevices,
  renameDevice,
  upsertDevice,
  type RemoteDevice,
} from './src/lib/secure-remote-store';
import { ThemeProvider, useTheme, monoFont, type Theme, type ThemeMode } from './src/lib/theme';
import { loadThemePreference, saveThemePreference } from './src/lib/theme-preferences';
import { checkForUpdate, type ManualUpdateCheck, type UpdateCheckResult } from './src/lib/updater';

const initialSafeAreaMetrics = {
  frame: { x: 0, y: 0, width: 0, height: 0 },
  insets: { top: 0, bottom: 0, left: 0, right: 0 },
};

export default function App() {
  const [ready, setReady] = useState(false);
  const [devices, setDevices] = useState<RemoteDevice[]>([]);
  const [activeDevice, setActiveDevice] = useState<RemoteDevice | null>(null);
  const [webViewSession, setWebViewSession] = useState(0);
  const [scannerVisible, setScannerVisible] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  // 手动检查的瞬时结果（与启动时的静默检查区分）：null 表示没有进行中的提示。
  const [manualCheck, setManualCheck] = useState<ManualUpdateCheck | null>(null);
  const [checking, setChecking] = useState(false);
  // null = 用户未手动选择过，跟随系统配色。
  const [themePref, setThemePref] = useState<ThemeMode | null>(null);
  const systemScheme = useColorScheme();
  const resolvedThemeMode: ThemeMode = themePref ?? (systemScheme === 'light' ? 'light' : 'dark');

  const handleThemeModeChange = useCallback((mode: ThemeMode) => {
    setThemePref(mode);
    void saveThemePreference(mode);
  }, []);

  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  useEffect(() => {
    let active = true;

    void checkForUpdate().then((result) => {
      // 静默检查：网络失败或无更新都不打扰用户。
      if (active && result?.available) {
        setUpdateInfo(result);
      }
    });

    return () => {
      active = false;
    };
  }, []);

  // 手动检查：与启动时的静默检查相反，无论结果如何都给出反馈——
  // 包括「已是最新」和「检查失败」，这两种情况在启动时是被吞掉的。
  const checkUpdates = useCallback(async () => {
    if (checking) {
      return;
    }

    setChecking(true);
    setManualCheck(null);
    const result = await checkForUpdate();
    setChecking(false);

    if (!result) {
      setManualCheck({ kind: 'failed' });
      return;
    }

    if (result.available) {
      setUpdateInfo(result);
      setManualCheck({ kind: 'available', version: result.release.version });
    } else {
      // 已是最新：顺手清掉可能残留的旧提示（比如刚安装完更新）。
      setUpdateInfo(null);
      setManualCheck({ kind: 'current' });
    }
  }, [checking]);

  const connect = useCallback(async (url: string) => {
    const device = await upsertDevice(url);

    if (device) {
      setDevices(await loadDevices());
      setActiveDevice(device);
      setWebViewSession((session) => session + 1);
    }
  }, []);

  const openScanner = useCallback(() => {
    setScannerVisible(true);
  }, []);

  const closeScanner = useCallback(() => {
    setScannerVisible(false);
  }, []);

  const connectFromScanner = useCallback(
    async (url: string) => {
      await connect(url);
      setScannerVisible(false);
    },
    [connect],
  );

  const handleRenameDevice = useCallback(async (id: string, name: string) => {
    setDevices(await renameDevice(id, name));
  }, []);

  const handleDeleteDevice = useCallback(
    async (id: string) => {
      const next = await deleteDevice(id);
      setDevices(next);
      setActiveDevice((current) => (current?.id === id ? null : current));
    },
    [],
  );

  const exitToDevices = useCallback(() => {
    setActiveDevice(null);
  }, []);

  const handleUrlEvent = useCallback(
    (event: { url: string }) => {
      const target = parseConnectDeepLink(event.url);

      if (target) {
        void connect(target);
      }
    },
    [connect],
  );

  useEffect(() => {
    let active = true;

    const bootstrap = async () => {
      const [storedDevices, initialLink, storedTheme] = await Promise.all([
        loadDevices(),
        Linking.getInitialURL().catch(() => null),
        loadThemePreference(),
      ]);

      if (!active) {
        return;
      }

      setDevices(storedDevices);
      if (storedTheme) {
        setThemePref(storedTheme);
      }
      setReady(true);

      const linked = initialLink ? parseConnectDeepLink(initialLink) : null;

      if (linked) {
        void connect(linked);
      }
    };

    void bootstrap();

    const subscription = Linking.addEventListener('url', handleUrlEvent);

    return () => {
      active = false;
      subscription.remove();
    };
  }, [connect, handleUrlEvent]);

  return (
    <ThemeProvider initialMode={resolvedThemeMode} onModeChange={handleThemeModeChange}>
      <SafeAreaProvider initialMetrics={initialSafeAreaMetrics}>
        <StatusBar style={resolvedThemeMode === 'light' ? 'dark' : 'light'} />
        {ready ? (
          activeDevice ? (
            <RemoteShell
              key={webViewSession}
              remoteUrl={activeDevice.url}
              deviceName={activeDevice.name}
              onExit={exitToDevices}
            />
          ) : (
            <DeviceListScreen
              devices={devices}
              activeDeviceId={null}
              update={updateInfo}
              onUpdateDismissed={() => setUpdateInfo(null)}
              onCheckUpdates={checkUpdates}
              checkingUpdates={checking}
              manualCheck={manualCheck}
              onManualCheckDismissed={() => setManualCheck(null)}
              onConnect={connect}
              onRenameDevice={handleRenameDevice}
              onDeleteDevice={handleDeleteDevice}
              onScanRequest={openScanner}
            />
          )
        ) : (
          <View style={styles.boot}>
            <ActivityIndicator color={theme.colors.ultramarine} size="large" />
            <Text style={styles.bootText}>zcode ▸ linking</Text>
          </View>
        )}
        <QRScannerScreen
          visible={scannerVisible}
          onClose={closeScanner}
          onConnect={connectFromScanner}
        />
      </SafeAreaProvider>
    </ThemeProvider>
  );
}

const createStyles = ({ colors }: Theme) =>
  StyleSheet.create({
    boot: {
      alignItems: 'center',
      backgroundColor: colors.void,
      flex: 1,
      gap: 14,
      justifyContent: 'center',
    },
    bootText: { color: colors.faint, fontFamily: monoFont, fontSize: 12, letterSpacing: 0.8 },
  });
