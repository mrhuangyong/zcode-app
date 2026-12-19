import * as SecureStore from 'expo-secure-store';
import type { ThemeMode } from './theme';

export const THEME_STORAGE_KEY = 'zcode.ui.theme.v1';

function sanitizeMode(raw: unknown): ThemeMode | null {
  return raw === 'light' || raw === 'dark' ? raw : null;
}

// 返回 null 表示用户没有手动选择过，UI 层应回退跟随系统配色。
export async function loadThemePreference(): Promise<ThemeMode | null> {
  try {
    const stored = await SecureStore.getItemAsync(THEME_STORAGE_KEY);
    return sanitizeMode(stored);
  } catch {
    return null;
  }
}

export async function saveThemePreference(mode: ThemeMode): Promise<boolean> {
  try {
    await SecureStore.setItemAsync(THEME_STORAGE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}
