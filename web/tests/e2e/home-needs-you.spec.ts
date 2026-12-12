import { expect, test } from "./fixtures";
import { freshHome, richHome, routeHome } from "./mocks/home";

/**
 * M01-U02: Needs you with inline decisions (§3.2, §3.4). Rows come ordered
 * by the server (high first, then the longest wait); Approve runs once even
 * on a double click; Reject needs a reason; an approval decided elsewhere
 * shows the server's 409 reason.
 */
test.describe("Needs you", () => {
  test("lists the rows with their priority, owner, age and estimate, and the totals per kind", async ({
    page,
  }) => {
    await routeHome(page, richHome());
    await page.goto("/home");
    const card = page.locator('[data-section="needs_you"]');
    await expect(card).toHaveAttribute("data-state", "ready");
    const rows = card.locator("[data-row]");
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toHaveAttribute("data-priority", "high");
    await expect(rows.nth(1)).toContainText("Approve render v2");
    await expect(rows.nth(1)).toContainText("Editor · 3 h · about $1.40");
    await expect(card).toContainText("7 waiting");
    await expect(card.locator('[data-view-all="approval"]')).toHaveText(
      "View all 4 approvals",
    );
    await expect(card.locator('[data-view-all="task"]')).toHaveAttribute(
      "href",
      "/agents?tab=tasks",
    );
    // a machine or task row opens its own module through the provider's href
    await expect(
      rows.first().getByRole("button", { name: "Open Render box" }),
    ).toHaveAttribute("href", "/compute/m-1");
    await rows
      .nth(3)
      .getByRole("button", { name: "Open Pick a thumbnail" })
      .click();
    await expect(page).toHaveURL(/\/agents\?tab=tasks$/);
  });

  test("a double click approves once", async ({ page }) => {
    const m = richHome();
    await routeHome(page, m);
    await page.goto("/home");
    const row = page.locator('[data-row="ap-1"]');
    await row
      .getByRole("button", { name: "Approve Approve render v2" })
      .dblclick();
    await expect(page.locator('[data-row="ap-1"]')).toHaveCount(0);
    await expect(page.getByText(/^Approved$/).first()).toBeVisible();
    expect(m.executions["ap-1"]).toBe(1);
    // every request carries the one key for this approval, so even a second request would replay
    expect(new Set(m.decisions.map((d) => d.key))).toEqual(
      new Set(["home-approve-ap-1"]),
    );
    // Home refetched only its own sections, not the page
    expect(
      m.gets.some((q) => q.get("sections")?.split(",").includes("needs_you")),
    ).toBe(true);
  });

  test("reject needs a reason", async ({ page }) => {
    const m = richHome();
    await routeHome(page, m);
    await page.goto("/home");
    await page
      .locator('[data-row="ap-2"]')
      .getByRole("button", { name: "Reject Send the weekly update" })
      .click();
    const dialog = page.getByRole("dialog");
    const submit = dialog.getByRole("button", { name: "Reject", exact: true });
    await expect(submit).toBeDisabled();
    await dialog.getByRole("textbox", { name: "Reason" }).fill("   ");
    await expect(submit).toBeDisabled();
    await dialog.getByRole("textbox", { name: "Reason" }).fill("Not this week");
    await submit.click();
    await expect(page.locator('[data-row="ap-2"]')).toHaveCount(0);
    expect(
      m.decisions.filter((d) => d.id === "ap-2").map((d) => [d.verb, d.body]),
    ).toEqual([["reject", { reason: "Not this week" }]]);
    expect(m.executions["ap-2"]).toBe(1);
  });

  test.describe("decided elsewhere", () => {
    test.use({ expectedHttpErrors: ["/api/v1/fos/approvals/ap-1/approve"] });
    test("an approval decided elsewhere shows the 409 reason", async ({
      page,
    }) => {
      const m = richHome();
      m.conflicts["ap-1"] = "This approval was already approved by Grace.";
      await routeHome(page, m);
      await page.goto("/home");
      await page
        .locator('[data-row="ap-1"]')
        .getByRole("button", { name: "Approve Approve render v2" })
        .click();
      await expect(
        page.getByText("This approval was already approved by Grace.").first(),
      ).toBeVisible();
      expect(m.executions["ap-1"]).toBeUndefined();
      // the row stays: Home refetches and shows what the server says
      await expect(page.locator('[data-row="ap-1"]')).toBeVisible();
    });
  });

  test("your own request that someone else decides has no buttons", async ({
    page,
  }) => {
    await routeHome(page, richHome());
    await page.goto("/home");
    await expect(
      page.locator('[data-row="ap-3"]').getByRole("button"),
    ).toHaveCount(0);
  });

  test("nothing waiting is said plainly", async ({ page }) => {
    await routeHome(page, freshHome("live"));
    await page.goto("/home");
    const card = page.locator('[data-section="needs_you"]');
    await expect(card).toHaveAttribute("data-state", "empty");
    await expect(card).toContainText("Nothing waiting on you.");
  });
});
