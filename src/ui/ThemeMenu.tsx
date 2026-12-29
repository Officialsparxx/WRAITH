import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Check, Palette } from 'lucide-react';
import { THEMES, type ThemeId } from './theme';

interface Props {
  theme: ThemeId;
  onChange: (theme: ThemeId) => void;
}

/** Rail button that opens a theme picker. The popover is fixed so the narrow rail can't clip it. */
export default function ThemeMenu({ theme, onChange }: Props) {
  const [placement, setPlacement] = useState<CSSProperties | null>(null);
  const open = placement !== null;
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);

  const close = (refocus: boolean) => {
    setPlacement(null);
    if (refocus) trigger.current?.focus();
  };

  const toggle = () => {
    if (open) return close(false);
    const rect = trigger.current!.getBoundingClientRect();
    // The rail runs along the top of the window on narrow layouts.
    const horizontal = window.matchMedia('(max-width: 899px)').matches;
    setPlacement(
      horizontal
        ? { top: rect.bottom + 8, right: Math.max(8, window.innerWidth - rect.right) }
        : { left: rect.right + 10, bottom: Math.max(8, window.innerHeight - rect.bottom) },
    );
  };

  useEffect(() => {
    if (!open) return;
    items.current[
      Math.max(
        0,
        THEMES.findIndex((item) => item.id === theme),
      )
    ]?.focus();
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setPlacement(null);
    };
    const dismiss = () => setPlacement(null);
    document.addEventListener('pointerdown', away);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      document.removeEventListener('pointerdown', away);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
    // Focus the checked item only when the menu opens, not when the theme changes.
  }, [open]);

  const onMenuKey = (event: KeyboardEvent) => {
    const list = items.current.filter((item): item is HTMLButtonElement => !!item);
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (index: number) => list[(index + list.length) % list.length]?.focus();
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      focus(at + 1);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      focus(at - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focus(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focus(list.length - 1);
    } else if (event.key === 'Tab') {
      setPlacement(null);
    }
  };

  const active = THEMES.find((item) => item.id === theme) ?? THEMES[0];

  return (
    <div className="theme-menu" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={open ? 'rail-item open' : 'rail-item'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={`Theme: ${active.label}`}
        onClick={toggle}
      >
        <Palette size={19} strokeWidth={1.75} aria-hidden="true" />
        <span>Theme</span>
      </button>
      {placement && (
        <div
          className="theme-popover"
          id={menuId}
          role="menu"
          aria-label="Theme"
          style={placement}
          onKeyDown={onMenuKey}
        >
          <p className="theme-popover-title" aria-hidden="true">
            Theme
          </p>
          {THEMES.map((option, index) => {
            const checked = option.id === theme;
            const { base, panel, edge, accent } = option.preview;
            return (
              <button
                key={option.id}
                ref={(element) => {
                  items.current[index] = element;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                className="theme-option"
                tabIndex={-1}
                onClick={() => {
                  if (!checked) onChange(option.id);
                  close(true);
                }}
              >
                <span
                  className="theme-swatch"
                  aria-hidden="true"
                  style={
                    {
                      '--sw-base': base,
                      '--sw-panel': panel,
                      '--sw-edge': edge,
                      '--sw-accent': accent,
                    } as CSSProperties
                  }
                >
                  <i />
                  <b />
                </span>
                <span className="theme-option-text">
                  <strong>
                    {option.label}
                    {index === 0 && <small> · default</small>}
                  </strong>
                  <span>{option.description}</span>
                </span>
                <Check size={15} className="theme-check" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
