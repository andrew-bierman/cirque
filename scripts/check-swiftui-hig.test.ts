import { describe, expect, test } from "bun:test";
import { scanSwiftSource } from "./check-swiftui-hig";

const lines = (source: string) =>
  scanSwiftSource(source).map((violation) => violation.line);

describe("scanSwiftSource", () => {
  test.each([
    "NavigationView { List {} }",
    ".safeAreaInset(edge: .top) { header }",
    ".safeAreaInset(edge: VerticalEdge.top, spacing: 0) { header }",
    ".safeAreaBar(edge: .top) { header }",
    "LazyVStack(pinnedViews: [.sectionHeaders]) {}",
    ".navigationBarHidden(true)",
    ".toolbar(.hidden)",
    ".toolbar(.hidden, for: .navigationBar)",
    ".toolbar(.hidden, for: .tabBar, .navigationBar)",
    ".toolbarVisibility(.hidden, for: .navigationBar)",
    ".shadow(radius: 4)",
    'Text("\\(row.shadow(radius: 1))")',
  ])("flags %s", (source) => {
    expect(lines(source)).toEqual([1]);
  });

  test.each([
    "NavigationStack { splitNavigationView }",
    ".safeAreaInset(edge: .bottom) { legend }",
    ".safeAreaBar(edge: .bottom) { legend }",
    "LazyVStack(pinnedViews: []) {}",
    ".navigationBarHidden( false)",
    ".toolbar { ToolbarItem(placement: .primaryAction) { refresh } }",
    ".toolbar(.hidden, for: .tabBar)",
    ".toolbar(.visible, for: .navigationBar)",
    "let shadow = shadowColor",
  ])("allows %s", (source) => {
    expect(lines(source)).toEqual([]);
  });

  test("reports the starting line of calls split across lines", () => {
    const source =
      "Map()\n  .safeAreaInset(\n    edge: .top, // header\n    spacing: 0\n  ) {}\n  .shadow(\n    radius: 2)";
    expect(lines(source)).toEqual([2, 6]);
  });

  test("ignores comments and string text but not the code after them", () => {
    const source = [
      "// NavigationView",
      "/* .shadow(radius: 1) /* nested */ .shadow(radius: 2) */",
      'let a = "NavigationView \\" .shadow("',
      'let b = #"NavigationView " .shadow("#',
      'let c = """',
      '  NavigationView " .shadow(',
      '  """',
      'Link("https://cirque.ski").shadow(radius: 1)',
    ].join("\n");
    expect(lines(source)).toEqual([8]);
  });
});
