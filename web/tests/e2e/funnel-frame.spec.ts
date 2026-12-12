import { expect, test } from "./fixtures";

/**
 * M04-U01 and W11-01, W11-05, W11-18: the Funnel frame. Row 1 is the pill row
 * (Overview · Attribution · Push now · Save now · Journeys · Archive · Lead
 * magnets) with counts only while a CRM is live, Refresh and Connect a CRM;
 * row 2 is the title with Copy link and the period pills; the footer is the
 * chip row (the source line, Set up, Preview with sample data, a chip per
 * connector).
 */
const TABS = [
  "Overview",
  "Attribution",
  "Push now",
  "Save now",
  "Journeys",
  "Archive",
  "Lead magnets",
];

test.describe("no keys", () => {
  test("tabs, counts only when live, connect a CRM, copy link", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/funnel");
    await expect(
      page.getByRole("heading", { level: 1, name: "Funnel" }),
    ).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Funnel views" });
    await expect(nav.getByRole("link")).toHaveText(TABS);
    // No CRM live: no counts on any tab, and Connect a CRM goes to Attio's Set up.
    expect(await nav.innerText()).not.toMatch(/\d/);
    await expect(
      page
        .getByTestId("funnel-header-tabs")
        .locator('a[href$="/connections#attio"]', { hasText: "Connect a CRM" }),
    ).toBeVisible();
    // Each tab is its own route; Push now and Save now are the Overview with ?focus.
    for (const [name, url] of [
      ["Attribution", /\/funnel\/attribution$/],
      ["Push now", /\/funnel\?focus=push$/],
      ["Save now", /\/funnel\?focus=save$/],
      ["Journeys", /\/funnel\/journeys$/],
      ["Archive", /\/funnel\/archive$/],
      ["Lead magnets", /\/funnel\/lead-magnets$/],
      ["Overview", /\/funnel$/],
    ] as const) {
      await nav.getByRole("link", { name }).click();
      await expect(page).toHaveURL(url);
      await expect(nav.getByRole("link", { name })).toHaveAttribute(
        "aria-current",
        "page",
      );
    }
    // Row 2: the period pill, "compared to" and the compared range.
    await expect(page.getByTestId("funnel-period")).toContainText(
      "Last 90 days",
    );
    await expect(page.getByTestId("funnel-title-row")).toContainText(
      "compared to",
    );
    await expect(page.getByTestId("funnel-compare")).toContainText(
      /\w{3} \d+, \d{4} to \w{3} \d+, \d{4}/,
    );
    await page.getByTestId("funnel-copy-link").click();
    await expect(
      page.getByRole("button", { name: "Link copied" }),
    ).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
      /\/funnel$/,
    );
  });

  test("footer chips in every state", async ({ page }) => {
    await page.goto("/funnel/journeys");
    const footer = page.getByTestId("funnel-footer");
    await expect(footer.getByTestId("funnel-source-line")).toHaveText(
      "CRM not keyed",
    );
    await expect(footer.locator('a[href$="/connections#attio"]')).toBeVisible();
    await expect(footer.getByTestId("funnel-preview")).toBeVisible();
    for (const slug of ["attio", "gohighlevel", "trakyo"]) {
      await expect(footer.getByTestId(`funnel-source-${slug}`)).toHaveAttribute(
        "data-state",
        "not_set_up",
      );
      await expect(
        footer.getByTestId(`funnel-source-${slug}`).getByText("Not set up"),
      ).toBeVisible();
    }
    // Preview keeps the tab, badges it and offers the way out.
    await footer.getByTestId("funnel-preview").click();
    await expect(page).toHaveURL(/\/funnel\/journeys\?sample=1$/);
    await expect(footer.getByTestId("funnel-source-line")).toHaveText(
      "Sample data, read only",
    );
    await expect(page.getByTestId("funnel-sample-badge")).toBeVisible();
    await page.getByRole("button", { name: "Leave preview" }).click();
    await expect(page).toHaveURL(/\/funnel\/journeys$/);
  });

  test.describe(() => {
    test.use({ expectedHttpErrors: ["/api/v1/fos/funnel/lead-magnets"] });
    test("sample in the new grid, writes refused", async ({ page, api }) => {
      await page.goto("/funnel?sample=1");
      await expect(page.getByTestId("funnel-sample-banner")).toContainText(
        "Nothing here is real",
      );
      for (const id of [
        "funnel.touches",
        "funnel.new-leads",
        "funnel.converted",
        "funnel.revenue",
        "funnel.pipeline",
        "funnel.insight",
        "funnel.links",
        "funnel.channels",
      ]) {
        await expect(page.locator(`[data-layout="${id}"]`)).toHaveAttribute(
          "data-state",
          "ready",
        );
      }
      await expect(
        page
          .getByRole("navigation", { name: "Funnel views" })
          .getByRole("link", { name: /Push now/ }),
      ).toContainText("5");
      // Writes on the sample world answer 409 (the register's Register is off, and the API refuses).
      const status = await page.evaluate(
        async (u) =>
          (
            await fetch(u, {
              method: "POST",
              credentials: "include",
              headers: {
                "content-type": "application/json",
                "X-Workspace-ID": "ws-e2e",
              },
              body: "{}",
            })
          ).status,
        "http://127.0.0.1:8801/api/v1/fos/funnel/lead-magnets?sample=1",
      );
      expect(status).toBe(409);
      expect(
        api.calls.filter(
          (c) => c.method !== "GET" && !c.url.search.includes("sample=1"),
        ),
      ).toEqual([]);
    });
  });
});

test.describe("keyed", () => {
  test.use({
    apiOptions: {
      connections: "not_set_up",
      connectionsOptions: { states: { attio: "live", trakyo: "key_saved" } },
    },
  });

  test("counts show once a CRM is live; each chip shows its own state", async ({
    page,
  }) => {
    await page.goto("/funnel");
    const nav = page.getByRole("navigation", { name: "Funnel views" });
    await expect(nav.getByRole("link", { name: /Push now/ })).toContainText(
      "5",
    );
    await expect(nav.getByRole("link", { name: /Journeys/ })).toContainText(
      "25",
    );
    await expect(nav.getByRole("link", { name: /Archive/ })).toContainText("4");
    await expect(page.getByText("Connect a CRM")).toHaveCount(0);
    await expect(page.getByTestId("funnel-source-line")).toHaveText(
      "Attio, read live",
    );
    await expect(page.getByTestId("funnel-source-attio")).toHaveAttribute(
      "data-state",
      "live",
    );
    await expect(
      page.getByTestId("funnel-source-trakyo").getByText("Key saved"),
    ).toBeVisible();
  });
});
