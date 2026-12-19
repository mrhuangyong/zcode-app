import * as secureStore from 'expo-secure-store';
import { THEME_STORAGE_KEY, loadThemePreference, saveThemePreference } from './theme-preferences';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
}));
const getItemAsync = secureStore.getItemAsync as jest.Mock;
const setItemAsync = secureStore.setItemAsync as jest.Mock;

// 内存版 SecureStore：与 secure-remote-store.test.ts 同款。
const backing = new Map<string, string>();

beforeEach(() => {
  backing.clear();
  getItemAsync.mockReset().mockImplementation(async (key: string) => backing.get(key) ?? null);
  setItemAsync.mockReset().mockImplementation(async (key: string, value: string) => {
    backing.set(key, value);
  });
});

describe('theme preferences', () => {
  it('returns null when no preference is stored', async () => {
    await expect(loadThemePreference()).resolves.toBeNull();
  });

  it('round-trips a saved preference', async () => {
    await saveThemePreference('light');
    await expect(loadThemePreference()).resolves.toBe('light');

    await saveThemePreference('dark');
    await expect(loadThemePreference()).resolves.toBe('dark');
  });

  it('treats invalid stored values as no preference', async () => {
    backing.set(THEME_STORAGE_KEY, 'blue');
    await expect(loadThemePreference()).resolves.toBeNull();
  });

  it('falls back safely when storage fails', async () => {
    getItemAsync.mockReset().mockRejectedValue(new Error('locked'));
    await expect(loadThemePreference()).resolves.toBeNull();

    setItemAsync.mockReset().mockRejectedValue(new Error('locked'));
    await expect(saveThemePreference('light')).resolves.toBe(false);
  });
});
