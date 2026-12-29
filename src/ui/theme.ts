import { useCallback, useState } from 'react';

/**
 * Visual themes. Each theme is a block of CSS tokens in styles.css: the default lives on :root,
 * the others under :root[data-theme='…']. `preview` colors draw the swatch in the theme menu,
 * which must show every theme regardless of the active one.
 */
export const THEMES = [
  {
    id: 'wraith',
    label: 'Wraith',
    description: 'Violet hull plating with iridescent, softly lit edges.',
    windowColor: '#07060d',
    preview: { base: '#07060d', panel: '#161229', edge: '#8a6bff', accent: '#6fe4ff' },
  },
  {
    id: 'void',
    label: 'Void',
    description: 'Near-black violet with deeper shadows and brighter glow.',
    windowColor: '#06030c',
    preview: { base: '#06030c', panel: '#100a1e', edge: '#b48cff', accent: '#ff6ad8' },
  },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

export const DEFAULT_THEME: ThemeId = 'wraith';
export const THEME_KEY = 'wraith.theme';

export function parseTheme(value: unknown): ThemeId {
  return THEMES.find((theme) => theme.id === value)?.id ?? DEFAULT_THEME;
}

export function storedTheme(): ThemeId {
  try {
    return parseTheme(localStorage.getItem(THEME_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}

/** Switch the document's tokens. Runs synchronously so effects that read CSS see the new theme. */
export function applyTheme(id: ThemeId) {
  const theme = THEMES.find((item) => item.id === id) ?? THEMES[0];
  document.documentElement.dataset.theme = theme.id;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.windowColor);
}

export function useTheme() {
  const [theme, setThemeState] = useState<ThemeId>(() =>
    parseTheme(document.documentElement.dataset.theme),
  );
  const setTheme = useCallback((next: ThemeId) => {
    applyTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* Theme memory is optional in restricted browsers. */
    }
    setThemeState(next);
  }, []);
  return [theme, setTheme] as const;
}
