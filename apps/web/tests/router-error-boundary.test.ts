import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DefaultRouterErrorComponent } from "../src/components/router-error-boundary";

describe("DefaultRouterErrorComponent", () => {
  test("renders standard error message and reload button for generic errors", () => {
    const html = renderToStaticMarkup(
      createElement(DefaultRouterErrorComponent, {
        error: new Error("Forecast stream interrupted"),
      }),
    );

    expect(html).toContain("Unable to load view");
    expect(html).toContain("Forecast stream interrupted");
    expect(html).toContain("Reload page");
  });

  test("renders fallback copy when thrown value has no message", () => {
    const html = renderToStaticMarkup(
      createElement(DefaultRouterErrorComponent, {
        error: "non-error-throw",
      }),
    );

    expect(html).toContain("Unable to load view");
    expect(html).toContain("An unexpected error occurred while loading this page.");
  });

  test("renders deploy update copy for dynamic chunk load errors", () => {
    const html = renderToStaticMarkup(
      createElement(DefaultRouterErrorComponent, {
        error: new Error("Failed to fetch dynamically imported module: /assets/map.js"),
      }),
    );

    expect(html).toContain("Update available");
    expect(html).toContain(
      "A newer deploy of Cirque is live. Reload to fetch the latest forecast view.",
    );
  });
});
