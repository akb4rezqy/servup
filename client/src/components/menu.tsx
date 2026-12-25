import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { DotsIcon } from './icons';

export interface MenuItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  /** Renders an anchor instead of a button (file download). */
  href?: string;
  download?: boolean;
  onSelect?: () => void;
}

interface KebabMenuProps {
  /** Accessible name, e.g. "Actions for caddy.service". */
  label: string;
  items: MenuItem[];
  disabled?: boolean;
}

interface MenuPosition {
  top: number;
  left: number;
  flipped: boolean;
}

const MENU_MIN_WIDTH = 176;
const VIEWPORT_MARGIN = 8;

/**
 * Row actions behind a vertical-ellipsis button. The dropdown is portaled to
 * the body and positioned fixed, so table overflow and card borders can never
 * clip it; it flips above the button when there is not enough room below.
 */
export function KebabMenu({ label, items, disabled }: KebabMenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const focusOnOpen = useRef(false);
  const menuId = useId();

  const close = useCallback((refocus = false) => {
    setOpen(false);
    setPosition(null);
    if (refocus) buttonRef.current?.focus();
  }, []);

  const openMenu = useCallback(
    (focusFirst: boolean) => {
      // Only one row menu at a time across the whole page.
      window.dispatchEvent(new CustomEvent('fleetdeck:menu-open', { detail: menuId }));
      focusOnOpen.current = focusFirst;
      setOpen(true);
    },
    [menuId],
  );

  useEffect(() => {
    function onOtherOpen(event: Event) {
      if ((event as CustomEvent<string>).detail !== menuId) close();
    }
    window.addEventListener('fleetdeck:menu-open', onOtherOpen);
    return () => window.removeEventListener('fleetdeck:menu-open', onOtherOpen);
  }, [close, menuId]);

  // Measure after mount, then place: right-aligned to the button, flipped
  // above it when the space below cannot hold the menu.
  useLayoutEffect(() => {
    if (!open) return;
    const button = buttonRef.current;
    const menu = menuRef.current;
    if (!button || !menu) return;
    const rect = button.getBoundingClientRect();
    const menuWidth = Math.max(menu.offsetWidth, MENU_MIN_WIDTH);
    const menuHeight = menu.offsetHeight;
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipped = spaceBelow < menuHeight + VIEWPORT_MARGIN && rect.top > spaceBelow;
    const top = flipped
      ? Math.max(VIEWPORT_MARGIN, rect.top - menuHeight - 4)
      : Math.min(rect.bottom + 4, window.innerHeight - menuHeight - VIEWPORT_MARGIN);
    const left = Math.min(
      Math.max(VIEWPORT_MARGIN, rect.right - menuWidth),
      window.innerWidth - menuWidth - VIEWPORT_MARGIN,
    );
    setPosition({ top, left, flipped });
    if (focusOnOpen.current) {
      menu.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      close();
    }
    function onScroll(event: Event) {
      if (menuRef.current?.contains(event.target as Node)) return;
      close();
    }
    function onResize() {
      close();
    }
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, close]);

  function handleButtonKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) openMenu(true);
    }
  }

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const menuItems = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [],
    );
    const current = menuItems.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'Tab') {
      close();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      menuItems[(current + 1) % menuItems.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      menuItems[(current - 1 + menuItems.length) % menuItems.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      menuItems[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      menuItems[menuItems.length - 1]?.focus();
    }
  }

  function select(item: MenuItem) {
    if (item.disabled) return;
    close();
    item.onSelect?.();
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="kebab-btn"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          if (open) close();
          else openMenu(false);
        }}
        onKeyDown={handleButtonKeyDown}
      >
        <DotsIcon />
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label={label}
              className={`menu${position?.flipped ? ' menu-flipped' : ''}`}
              style={
                position
                  ? { top: position.top, left: position.left }
                  : { top: 0, left: 0, visibility: 'hidden' }
              }
              onKeyDown={handleMenuKeyDown}
              onClick={(event) => event.stopPropagation()}
            >
              {items.map((item) =>
                item.href ? (
                  <a
                    key={item.label}
                    role="menuitem"
                    className={`menu-item${item.danger ? ' menu-item-danger' : ''}`}
                    href={item.href}
                    download={item.download || undefined}
                    aria-disabled={item.disabled || undefined}
                    onClick={(event) => {
                      if (item.disabled) {
                        event.preventDefault();
                        return;
                      }
                      close();
                      item.onSelect?.();
                    }}
                  >
                    {item.label}
                  </a>
                ) : (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    className={`menu-item${item.danger ? ' menu-item-danger' : ''}`}
                    disabled={item.disabled}
                    onClick={() => select(item)}
                  >
                    {item.label}
                  </button>
                ),
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
