import {
  INITIAL_SHORTCUT_STATE,
  OPEN_SEARCH_EVENT,
  SHORTCUTS,
  type ShortcutAction,
  type ShortcutState,
  resolveShortcut,
} from "@/lib/keyboard-shortcuts";
import { selectedResortAtom, themeAtom, unitAtom } from "@/lib/store";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue, useSetAtom } from "jotai";
import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-flex min-w-6 items-center justify-center rounded-md border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink-secondary">
      {children}
    </kbd>
  );
}

/** Mounted once in the root route: registers global shortcuts and renders the `?` help dialog. */
export function KeyboardShortcuts() {
  const navigate = useNavigate();
  const setUnit = useSetAtom(unitAtom);
  const setTheme = useSetAtom(themeAtom);
  const selectedSlug = useAtomValue(selectedResortAtom) || "alta";
  const [helpOpen, setHelpOpen] = useState(false);
  const stateRef = useRef<ShortcutState>(INITIAL_SHORTCUT_STATE);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const helpOpenRef = useRef(false);
  const selectedSlugRef = useRef(selectedSlug);
  useEffect(() => {
    selectedSlugRef.current = selectedSlug;
  }, [selectedSlug]);

  const run = useCallback(
    (action: ShortcutAction) => {
      switch (action) {
        case "open-search":
          window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
          break;
        case "open-help":
          setHelpOpen((open) => !open);
          break;
        case "toggle-unit":
          setUnit((u) => (u === "metric" ? "imperial" : "metric"));
          break;
        case "toggle-theme":
          setTheme((t) => (t === "dark" ? "light" : "dark"));
          break;
        case "go-dashboard":
          void navigate({ to: "/dashboard" });
          break;
        case "go-map":
          void navigate({ to: "/map" });
          break;
        case "go-compare":
          void navigate({ to: "/compare" });
          break;
        case "go-accuracy":
          void navigate({ to: "/accuracy" });
          break;
        case "go-forecast":
          void navigate({ to: "/forecast/$slug", params: { slug: selectedSlugRef.current } });
          break;
      }
    },
    [navigate, setUnit, setTheme],
  );

  useEffect(() => {
    helpOpenRef.current = helpOpen;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (helpOpen && !dialog.open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    }
    if (!helpOpen && dialog.open) {
      dialog.close();
    }
  }, [helpOpen]);

  const handleDialogClose = useCallback(() => {
    setHelpOpen(false);
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev.isConnected) {
      prev.focus();
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const el = event.target instanceof HTMLElement ? event.target : null;
      const resolution = resolveShortcut(
        stateRef.current,
        event,
        el
          ? { tagName: el.tagName, isContentEditable: el.isContentEditable, role: el.getAttribute("role") }
          : null,
        helpOpenRef.current,
        Date.now(),
      );
      stateRef.current = resolution.state;
      if (resolution.handled) event.preventDefault();
      if (resolution.action) run(resolution.action);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [run]);

  // Backdrop click closes the dialog (clicks on the <dialog> itself, outside its content box).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onClick = (event: MouseEvent) => {
      if (event.target === dialog) setHelpOpen(false);
    };
    dialog.addEventListener("click", onClick);
    return () => dialog.removeEventListener("click", onClick);
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="keyboard-shortcuts-title"
      aria-modal="true"
      onClose={handleDialogClose}
      className="m-auto w-[min(92vw,26rem)] rounded-2xl border border-border bg-surface-elevated p-0 text-ink shadow-xl backdrop:bg-black/40 backdrop:backdrop-blur-sm"
    >
      <div className="p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 id="keyboard-shortcuts-title" className="text-sm font-semibold tracking-tight">
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            onClick={() => setHelpOpen(false)}
            aria-label="Close keyboard shortcuts"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <ul className="mt-3 space-y-2">
          {SHORTCUTS.map((shortcut) => (
            <li key={shortcut.action} className="flex items-center justify-between gap-4 text-sm">
              <span className="text-ink-secondary">{shortcut.label}</span>
              <span className="flex shrink-0 items-center gap-1">
                {shortcut.keys.map((k, i) => (
                  <span key={k} className="flex items-center gap-1">
                    {i > 0 && <span className="text-[10px] text-ink-muted">then</span>}
                    <Kbd>{k}</Kbd>
                  </span>
                ))}
              </span>
            </li>
          ))}
          <li className="flex items-center justify-between gap-4 text-sm">
            <span className="text-ink-secondary">Dashboard: next / previous resort</span>
            <span className="flex items-center gap-1">
              <Kbd>j</Kbd>
              <Kbd>k</Kbd>
            </span>
          </li>
          <li className="flex items-center justify-between gap-4 text-sm">
            <span className="text-ink-secondary">Dashboard: save focused resort</span>
            <Kbd>s</Kbd>
          </li>
          <li className="flex items-center justify-between gap-4 text-sm">
            <span className="text-ink-secondary">Charts: inspect points (focus first)</span>
            <span className="flex items-center gap-1">
              <Kbd>←</Kbd>
              <Kbd>→</Kbd>
            </span>
          </li>
          <li className="flex items-center justify-between gap-4 text-sm">
            <span className="text-ink-secondary">Quick search (anywhere)</span>
            <span className="flex items-center gap-1">
              <Kbd>⌘/Ctrl</Kbd>
              <Kbd>K</Kbd>
            </span>
          </li>
        </ul>
        <p className="mt-4 text-[11px] text-ink-muted">Press Esc to close.</p>
      </div>
    </dialog>
  );
}
