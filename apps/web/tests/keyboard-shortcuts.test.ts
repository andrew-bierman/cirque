import { describe, expect, test } from "bun:test";
import {
  CHORD_TIMEOUT_MS,
  INITIAL_SHORTCUT_STATE,
  type ShortcutKeyEvent,
  type ShortcutState,
  isTypingTarget,
  resolveShortcut,
} from "../src/lib/keyboard-shortcuts";

const key = (k: string, extra: Partial<ShortcutKeyEvent> = {}): ShortcutKeyEvent => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...extra,
});

function press(keys: string[], target?: { tagName?: string }, modalOpen = false) {
  let state: ShortcutState = INITIAL_SHORTCUT_STATE;
  const actions: Array<string | null> = [];
  for (const k of keys) {
    const r = resolveShortcut(state, key(k), target, modalOpen);
    state = r.state;
    actions.push(r.action);
  }
  return { state, actions };
}

describe("resolveShortcut", () => {
  test("single keys fire immediately", () => {
    expect(press(["/"]).actions).toEqual(["open-search"]);
    expect(press(["?"]).actions).toEqual(["open-help"]);
    expect(press(["u"]).actions).toEqual(["toggle-unit"]);
    expect(press(["t"]).actions).toEqual(["toggle-theme"]);
  });

  test("g chords navigate", () => {
    expect(press(["g", "d"]).actions).toEqual([null, "go-dashboard"]);
    expect(press(["g", "f"]).actions).toEqual([null, "go-forecast"]);
    expect(press(["g", "m"]).actions).toEqual([null, "go-map"]);
    expect(press(["g", "c"]).actions).toEqual([null, "go-compare"]);
    expect(press(["g", "a"]).actions).toEqual([null, "go-accuracy"]);
  });

  test("chord is consumed and reset after completion", () => {
    const { state } = press(["g", "d"]);
    expect(state.chordArmed).toBe(false);
  });

  test("an unknown second key cancels the chord", () => {
    const { state, actions } = press(["g", "z"]);
    expect(actions).toEqual([null, null]);
    expect(state.chordArmed).toBe(false);
  });

  test("a non-chord single key after g still works", () => {
    expect(press(["g", "/"]).actions).toEqual([null, "open-search"]);
  });

  test("modifiers alone do not cancel an armed chord", () => {
    let state: ShortcutState = INITIAL_SHORTCUT_STATE;
    state = resolveShortcut(state, key("g")).state;
    state = resolveShortcut(state, key("Shift")).state;
    expect(state.chordArmed).toBe(true);
  });

  test("ignores Cmd/Ctrl/Alt combos so browser shortcuts keep working", () => {
    for (const mod of ["metaKey", "ctrlKey", "altKey"] as const) {
      const r = resolveShortcut(INITIAL_SHORTCUT_STATE, key("t", { [mod]: true }));
      expect(r.action).toBeNull();
      expect(r.handled).toBe(false);
    }
  });

  test("ignores key repeat and prevented events", () => {
    expect(resolveShortcut(INITIAL_SHORTCUT_STATE, key("u", { repeat: true })).action).toBeNull();
    expect(
      resolveShortcut(INITIAL_SHORTCUT_STATE, key("u", { defaultPrevented: true })).action,
    ).toBeNull();
  });

  test("is case-insensitive for letters (caps lock)", () => {
    expect(press(["G", "D"]).actions).toEqual([null, "go-dashboard"]);
  });

  test("does nothing while typing", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      const { actions, state } = press(["g", "d", "/", "?"], { tagName });
      expect(actions.every((a) => a === null)).toBe(true);
      expect(state.chordArmed).toBe(false);
    }
  });

  test("while the help dialog is open only ? is live", () => {
    expect(press(["u"], undefined, true).actions).toEqual([null]);
    expect(press(["g"], undefined, true).state.chordArmed).toBe(false);
    expect(press(["?"], undefined, true).actions).toEqual(["open-help"]);
  });

  test("handled is true only for consumed keys", () => {
    expect(resolveShortcut(INITIAL_SHORTCUT_STATE, key("g")).handled).toBe(true);
    expect(resolveShortcut(INITIAL_SHORTCUT_STATE, key("x")).handled).toBe(false);
  });
});

describe("chord timeout", () => {
  test("expires after CHORD_TIMEOUT_MS", () => {
    const armed = resolveShortcut(INITIAL_SHORTCUT_STATE, key("g"), null, false, 1000).state;
    const late = resolveShortcut(armed, key("d"), null, false, 1000 + CHORD_TIMEOUT_MS + 1);
    expect(late.action).toBeNull();
    const ontime = resolveShortcut(armed, key("d"), null, false, 1000 + CHORD_TIMEOUT_MS);
    expect(ontime.action).toBe("go-dashboard");
  });
});

describe("isTypingTarget", () => {
  test("detects editable and combobox targets", () => {
    expect(isTypingTarget({ tagName: "input" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", role: "combobox" })).toBe(true);
    expect(isTypingTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});
