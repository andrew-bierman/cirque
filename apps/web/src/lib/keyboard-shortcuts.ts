/**
 * Global keyboard shortcuts: a pure, DOM-free resolver so the chord state machine is unit-testable.
 * Single keys (`/`, `?`, `u`, `t`) fire immediately; `g` arms a short chord window for navigation
 * (`g d` dashboard, `g f` forecast, `g m` map, `g c` compare, `g a` accuracy).
 */

export type ShortcutAction =
  | "open-search"
  | "open-help"
  | "toggle-unit"
  | "toggle-theme"
  | "go-dashboard"
  | "go-forecast"
  | "go-map"
  | "go-compare"
  | "go-accuracy";

export interface ShortcutDefinition {
  /** Display keys, e.g. ["g", "d"]. */
  keys: readonly string[];
  action: ShortcutAction;
  label: string;
}

/** Window event the spotlight search listens for. */
export const OPEN_SEARCH_EVENT = "cirque:open-search";

export const CHORD_PREFIX = "g";
export const CHORD_TIMEOUT_MS = 1200;

export const SHORTCUTS: readonly ShortcutDefinition[] = [
  { keys: ["/"], action: "open-search", label: "Search locations" },
  { keys: ["?"], action: "open-help", label: "Show keyboard shortcuts" },
  { keys: ["u"], action: "toggle-unit", label: "Toggle imperial / metric" },
  { keys: ["t"], action: "toggle-theme", label: "Toggle light / dark theme" },
  { keys: ["g", "d"], action: "go-dashboard", label: "Go to Dashboard" },
  { keys: ["g", "f"], action: "go-forecast", label: "Go to Forecast" },
  { keys: ["g", "m"], action: "go-map", label: "Go to Map" },
  { keys: ["g", "c"], action: "go-compare", label: "Go to Compare" },
  { keys: ["g", "a"], action: "go-accuracy", label: "Go to Accuracy" },
];

const SINGLE_KEYS = new Map<string, ShortcutAction>(
  SHORTCUTS.filter((s) => s.keys.length === 1).map((s) => [s.keys[0] as string, s.action]),
);
const CHORD_KEYS = new Map<string, ShortcutAction>(
  SHORTCUTS.filter((s) => s.keys.length === 2).map((s) => [s.keys[1] as string, s.action]),
);

export interface ShortcutKeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
}

export interface ShortcutTargetInfo {
  tagName?: string;
  isContentEditable?: boolean;
  role?: string | null;
}

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const TYPING_ROLES = new Set(["textbox", "combobox", "searchbox", "spinbutton", "listbox"]);

/** True when keystrokes belong to the focused element (typing, pickers) and must not trigger shortcuts. */
export function isTypingTarget(target: ShortcutTargetInfo | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.tagName && EDITABLE_TAGS.has(target.tagName.toUpperCase())) return true;
  return target.role ? TYPING_ROLES.has(target.role) : false;
}

export interface ShortcutState {
  /** True while waiting for the second key of a chord. */
  chordArmed: boolean;
  /** Timestamp (ms) the chord prefix was pressed; the chord expires CHORD_TIMEOUT_MS later. */
  armedAt: number;
}

export const INITIAL_SHORTCUT_STATE: ShortcutState = { chordArmed: false, armedAt: 0 };

export interface ShortcutResolution {
  state: ShortcutState;
  action: ShortcutAction | null;
  /** True when the event was consumed and the caller should preventDefault. */
  handled: boolean;
}

/** Pure transition: given the current chord state and a keydown, decide the action and next state. */
export function resolveShortcut(
  state: ShortcutState,
  event: ShortcutKeyEvent,
  target?: ShortcutTargetInfo | null,
  modalOpen = false,
  now = 0,
): ShortcutResolution {
  const idle: ShortcutState = INITIAL_SHORTCUT_STATE;
  const ignore: ShortcutResolution = { state: idle, action: null, handled: false };

  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return ignore;
  if (isTypingTarget(target)) return ignore;
  if (event.key === "Shift" || event.key === "Control" || event.key === "Meta" || event.key === "Alt") {
    // Modifier presses alone must not cancel an armed chord.
    return { state, action: null, handled: false };
  }
  if (event.repeat) return { state, action: null, handled: false };

  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

  if (state.chordArmed && now - state.armedAt <= CHORD_TIMEOUT_MS) {
    const action = CHORD_KEYS.get(key);
    if (action) return { state: idle, action, handled: true };
    // Any other key cancels the chord; fall through only for non-chord single keys below.
  }

  if (key === CHORD_PREFIX && !modalOpen) {
    return { state: { chordArmed: true, armedAt: now }, action: null, handled: true };
  }

  // "?" is Shift+/ on US layouts; `event.key` is already "?" so no extra Shift handling is needed.
  const single = event.key === "?" ? SINGLE_KEYS.get("?") : SINGLE_KEYS.get(key);
  if (single) {
    if (modalOpen && single !== "open-help") return ignore;
    return { state: idle, action: single, handled: true };
  }
  return ignore;
}
