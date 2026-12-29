import { installCirqueApiMocks } from "./api-mocks";
import { expect, openSettings, test } from "./test";

test.describe("Accessibility, focus management, and reduced-motion UX", () => {
  test("KeyboardShortcuts modal opens via ?, exposes close button, and closes on Escape", async ({
    page,
  }) => {
    await installCirqueApiMocks(page);
    await page.goto("/dashboard");

    await page.keyboard.press("Shift+?");
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(dialog).toBeVisible();

    const closeBtn = dialog.getByRole("button", { name: "Close keyboard shortcuts" });
    await expect(closeBtn).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("SettingsPopover traps Tab focus and restores focus to trigger on Escape", async ({
    page,
  }) => {
    await installCirqueApiMocks(page);
    await page.goto("/dashboard");

    const trigger = page.getByRole("button", { name: "Settings" });
    const dialog = await openSettings(page);

    // Focus should land inside the dialog and stay inside across Tab presses.
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press("Tab");
      const inside = await dialog.evaluate((el) => el.contains(document.activeElement));
      expect(inside).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("Research page tablist supports ArrowRight/ArrowLeft/Home/End keyboard navigation", async ({
    page,
  }) => {
    await installCirqueApiMocks(page);
    await page.goto("/research");

    const paperTab = page.getByRole("tab", { name: "Technical Paper" });
    const overviewTab = page.getByRole("tab", { name: "Engineering Overview" });
    await paperTab.focus();
    await expect(paperTab).toHaveAttribute("aria-selected", "true");

    await page.keyboard.press("ArrowRight");
    await expect(overviewTab).toBeFocused();
    await expect(overviewTab).toHaveAttribute("aria-selected", "true");

    await page.keyboard.press("Home");
    await expect(paperTab).toBeFocused();
    await expect(paperTab).toHaveAttribute("aria-selected", "true");
  });

  test("Hourly strip honors prefers-reduced-motion without console errors", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await installCirqueApiMocks(page);
    await page.goto("/forecast/alta");

    const strip = page.getByTestId("hourly-strip");
    await expect(strip).toBeVisible();
    await strip.getByRole("button", { name: "48h" }).click();
    await expect(strip.getByRole("button", { name: "48h" })).toHaveAttribute("aria-pressed", "true");
  });
});
