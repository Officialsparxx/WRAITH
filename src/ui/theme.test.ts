import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, parseTheme, THEMES } from './theme';

describe('themes', () => {
  it('accepts every listed theme', () => {
    for (const theme of THEMES) expect(parseTheme(theme.id)).toBe(theme.id);
  });

  it('falls back to the default for unknown, stale, or missing values', () => {
    for (const value of [null, undefined, '', 'VOID', 'light', 'dark', 42, {}])
      expect(parseTheme(value)).toBe(DEFAULT_THEME);
  });

  it('lists unique themes with the default first', () => {
    const ids = THEMES.map((theme) => theme.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe(DEFAULT_THEME);
    for (const theme of THEMES) expect(theme.windowColor).toMatch(/^#[0-9a-f]{6}$/);
  });
});
