import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

export const BrandMark: React.FC<{ size?: number }> = ({ size = 20 }) => (
  <span
    style={{ width: size, height: size }}
    className="rounded-[2px] bg-[var(--accent)] text-[var(--accent-fg)] grid place-items-center shrink-0"
  >
    <svg width={size * 0.55} height={size * 0.55} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 13.5L8 2.5L13.5 13.5M4.8 9.5H11.2"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  </span>
);

export const Kbd: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <kbd className="mono text-[11px] leading-none px-1.5 py-1 border border-[var(--border)] rounded-[2px] bg-[var(--bg-subtle)] text-[var(--fg-muted)]">
    {children}
  </kbd>
);

export const Centered: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="w-full h-full flex flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-[var(--fg-muted)]">
    {children}
  </div>
);

/** In place of something that can't be shown before the server answers. It is asked again all the while. */
export const Unreachable: React.FC = () => <Centered>Can't reach the server. Trying again…</Centered>;

/** For a line of text or many. Enter sends the form, Shift+Enter starts a new line. */
export const ReplyInput: React.FC<React.ComponentProps<"textarea">> = ({ className = "", ...props }) => (
  <textarea
    rows={1}
    onKeyDown={(e) => {
      if (e.key !== "Enter" || e.shiftKey) return;
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }}
    className={`sp-textarea is-line ${className}`}
    {...props}
  />
);

// -------------------- Dialog --------------------

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Open dialogs, innermost last. */
const dialogStack: HTMLElement[] = [];
/** True while any modal is up, so page-level single-key shortcuts can stand down. */
export const isDialogOpen = () => dialogStack.length > 0;

interface DialogProps {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
  /** Renders a title row with a close button. */
  title?: string;
  className?: string;
  /** Pin near the top (command palette) instead of centring. */
  top?: boolean;
}

/** Modal sheet: focus trap, Escape / backdrop to dismiss, focus restored on close, bottom sheet on phones. */
export const Dialog: React.FC<DialogProps> = ({ label, onClose, children, title, className = "sm:max-w-md", top }) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current!;
    dialogStack.push(panel);
    if (!panel.contains(document.activeElement)) {
      (panel.querySelector<HTMLElement>("[data-autofocus]") ?? panel).focus();
    }
    // On the document, because focus falls back to <body> when the focused control gets disabled.
    const onKeyDown = (e: KeyboardEvent) => {
      if (dialogStack[dialogStack.length - 1] !== panel || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent);
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const leaving = e.shiftKey ? at <= 0 : at === -1 || at === items.length - 1;
      if (!leaving) return;
      e.preventDefault();
      items[e.shiftKey ? items.length - 1 : 0]!.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      dialogStack.splice(dialogStack.indexOf(panel), 1);
      previous?.focus?.({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      data-noprint
      className={`fixed inset-0 z-50 bg-black/40 flex justify-center ${
        top ? "items-start sm:pt-[12vh]" : "items-end sm:items-center sm:p-4"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeRef.current();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`w-full max-h-[92dvh] overflow-y-auto bg-[var(--bg-elevated)] text-[var(--fg)] border border-[var(--border)] shadow-xl outline-none pb-safe ${className}`}
      >
        {title && (
          <div className="flex items-center justify-between px-5 pt-4 pb-1">
            <h2 className="text-[15px] font-semibold tracking-tight m-0">{title}</h2>
            <button type="button" onClick={onClose} className="sp-icon-btn -mr-1.5" aria-label="Close">
              <X size={16} />
            </button>
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body
  );
};

export interface ConfirmRequest {
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  onConfirm: () => void | Promise<void>;
}

export const ConfirmDialog: React.FC<ConfirmRequest & { onClose: () => void }> = ({
  title,
  body,
  confirmLabel,
  onConfirm,
  onClose,
}) => (
  <Dialog label={title} title={title} onClose={onClose} className="sm:max-w-sm">
    <div className="px-5 pb-5 flex flex-col gap-4">
      <div className="text-[13px] leading-relaxed text-[var(--fg-muted)]">{body}</div>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="sp-btn sp-btn-ghost sp-btn-lg">
          Cancel
        </button>
        <button
          type="button"
          data-autofocus
          onClick={() => {
            onClose();
            void onConfirm();
          }}
          className="sp-btn sp-btn-danger sp-btn-lg"
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  </Dialog>
);

// -------------------- Menu --------------------

export type MenuItem =
  | {
      label: string;
      icon?: React.ReactNode;
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
      href?: string;
      onSelect?: () => void;
    }
  | "divider";

/** Button plus dropdown. Portalled, so neither scroll containers nor cards can clip it. */
export const Menu: React.FC<{
  label: string;
  items: MenuItem[];
  children: React.ReactNode;
  className?: string;
}> = ({ label, items, children, className = "sp-icon-btn" }) => {
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** What had the keyboard before the menu. */
  const previousRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current!.getBoundingClientRect();
    const list = listRef.current!.getBoundingClientRect();
    const below = btn.bottom + 4;
    setPos({
      top: below + list.height > innerHeight - 8 ? Math.max(8, btn.top - list.height - 4) : below,
      left: Math.max(8, Math.min(btn.right - list.width, innerWidth - list.width - 8)),
    });
  }, [open]);

  // Nothing can be focused before it is visible.
  const isPlaced = open && pos !== null;
  useLayoutEffect(() => {
    if (isPlaced) listRef.current!.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [isPlaced]);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (listRef.current?.contains(e.target as Node) || btnRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const dismiss = () => {
    setOpen(false);
    previousRef.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!open) previousRef.current = document.activeElement as HTMLElement | null;
          setPos(null);
          setOpen(!open);
        }}
        className={className}
      >
        {children}
      </button>
      {open &&
        createPortal(
          <div
            ref={listRef}
            role="menu"
            aria-label={label}
            style={pos ?? { top: 0, left: 0, visibility: "hidden" }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape" || e.key === "Tab") {
                e.preventDefault();
                dismiss();
              } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const all = [...listRef.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
                const step = e.key === "ArrowDown" ? 1 : -1;
                const at = all.indexOf(document.activeElement as HTMLElement);
                all[(at + step + all.length) % all.length]?.focus();
              }
            }}
            className="fixed z-[60] min-w-[200px] max-h-[80dvh] overflow-y-auto py-1 bg-[var(--bg-elevated)] text-[var(--fg)] border border-[var(--border)] shadow-lg"
          >
            {items.map((item, i) => {
              if (item === "divider") return <div key={i} className="my-1 border-t border-[var(--border-subtle)]" />;
              const cls = `sp-menu-item ${item.danger ? "is-danger" : ""}`;
              const inner = (
                <>
                  <span className="w-4 grid place-items-center shrink-0">{item.icon}</span>
                  <span className="flex-1 text-left truncate">{item.label}</span>
                  {item.hint && <span className="mono text-[11px] text-[var(--fg-muted)]">{item.hint}</span>}
                </>
              );
              return item.href ? (
                <a key={i} role="menuitem" href={item.href} onClick={dismiss} className={cls}>
                  {inner}
                </a>
              ) : (
                <button
                  key={i}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    dismiss();
                    item.onSelect?.();
                  }}
                  className={cls}
                >
                  {inner}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
};

// -------------------- File tabs --------------------

/** The path of a file. Where there is too little room for it, the folders are cut off before the name. */
export const FilePath: React.FC<{ path: string }> = ({ path }) => {
  const at = path.lastIndexOf("/") + 1;
  return (
    <span className="flex max-w-72">
      {at > 0 && <span className="truncate shrink-[9999]">{path.slice(0, at)}</span>}
      <span className="truncate">{path.slice(at)}</span>
    </span>
  );
};

/** For the tab of the file that is open: there can be more tabs than fit. */
export const bringIntoView = (tab: HTMLElement | null): void => {
  tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
};

// -------------------- Toasts --------------------

interface Toast {
  id: number;
  message: string;
  error?: boolean;
  action?: { label: string; onClick: () => void };
}

let toasts: Toast[] = [];
let nextToastId = 1;
const toastListeners = new Set<() => void>();
const setToasts = (next: Toast[]) => {
  toasts = next;
  for (const l of toastListeners) l();
};
const dropToast = (id: number) => setToasts(toasts.filter((t) => t.id !== id));

/** One transient message at the bottom of the screen; overlays content, never moves it. */
export function toast(message: string, opts: Omit<Toast, "id" | "message"> = {}): void {
  const id = nextToastId++;
  setToasts([...toasts.slice(-1), { id, message, ...opts }]);
  setTimeout(() => dropToast(id), opts.action ? 8000 : opts.error ? 5000 : 2400);
}

export const Toaster: React.FC = () => {
  const items = useSyncExternalStore(
    (cb) => {
      toastListeners.add(cb);
      return () => toastListeners.delete(cb);
    },
    () => toasts
  );
  return (
    <div
      data-noprint
      role="status"
      aria-live="polite"
      style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 52px)" }}
      className="fixed inset-x-0 z-[70] flex flex-col items-center gap-2 px-4 pointer-events-none"
    >
      {items.map((t) => (
        <div
          key={t.id}
          className={`max-w-full inline-flex items-center gap-3 px-3.5 py-2 text-[12.5px] font-medium rounded-[2px] shadow-lg ${
            t.error ? "bg-[var(--danger)] text-white" : "bg-[var(--fg)] text-[var(--bg)]"
          }`}
        >
          <span className="min-w-0 break-words">{t.message}</span>
          {t.action && (
            <button
              type="button"
              onClick={() => {
                dropToast(t.id);
                t.action!.onClick();
              }}
              className="pointer-events-auto font-semibold underline underline-offset-2 cursor-pointer shrink-0"
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
};
