import { createTheme, darkColors, lightColors } from './theme';

describe('theme palettes', () => {
  it('keeps light and dark palettes aligned on the same keys', () => {
    expect(Object.keys(lightColors).sort()).toEqual(Object.keys(darkColors).sort());
  });

  it('builds the matching palette and type set for each mode', () => {
    const dark = createTheme('dark');
    const light = createTheme('light');

    expect(dark.mode).toBe('dark');
    expect(dark.colors).toBe(darkColors);
    expect(dark.type.body.color).toBe(darkColors.dim);

    expect(light.mode).toBe('light');
    expect(light.colors).toBe(lightColors);
    expect(light.type.body.color).toBe(lightColors.dim);
  });
});
