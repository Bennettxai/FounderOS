import { expect, test } from "./fixtures";
import { freshHome, richHome, routeHome } from "./mocks/home";

/**
 * M01-U06: the compact team map (§3.3) on the shared graph engine. It loads
 * after first paint, when the card scrolls into view; click opens the
 * agent's sheet through node.data.href; keyboard and the screen-reader table
 * ship with it; under 640 px there is no canvas, only the list form.
 */
// The agents the map links to exist in the Agents mock, so their sheets open.
const SEEDS = [
  ...["sales", "ops", "content"].flatMap((d, i) =>
    Array.from({ length: [4, 3, 2][i]! }, (_, a) => ({
      id: `${d}-${a}`,
      slug: `${d}-${a}`,
      name: `${d[0]!.toUpperCase()}${d.slice(1)} agent ${a + 1}`,
    })),
  ),
];

test.describe("Team map", () => {
  test.use({
    apiOptions: { connections: "live", agents: { agents: SEEDS } } as never,
  });
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1200 });
  });

  test("draws departments and agents with live status, and clicking an agent opens its sheet", async ({
    page,
  }) => {
    const m = richHome();
    await routeHome(page, m);
    await page.goto("/home");
    // W04: the map sits below the business regions now; it loads when it scrolls into view.
    await page.locator('[data-section="team"]').scrollIntoViewIfNeeded();
    const card = page.locator('[data-section="team"]');
    await expect(card).toContainText("3 departments · 9 agents · 2 running");
    await expect(card.getByTestId("team-canvas")).toBeVisible();
    await expect(card.locator('.kg-node[data-kind="department"]')).toHaveCount(
      3,
    );
    await expect(card.locator('.kg-node[data-kind="agent"]')).toHaveCount(9);
    await expect(card.locator('.kg-status[data-status="running"]')).toHaveCount(
      2,
    );
    // people are counted, not drawn
    await expect(card.locator('.kg-node[data-kind="person"]')).toHaveCount(0);
    const hit = card.locator('[data-hit="agent:sales-0"]');
    await hit.hover();
    const hover = page.getByTestId("team-hover");
    await expect(hover).toContainText("Sales agent 1");
    await expect(hover).toContainText("Sales");
    await expect(hover).toContainText("Running");
    await expect(hover).toContainText("Working on: Task for Sales 1");
    await hit.click();
    await expect(page).toHaveURL(/\/agents\?agent=sales-0$/);
  });

  test("ships a screen-reader table of the drawn nodes, and the keyboard walks the map", async ({
    page,
  }) => {
    await routeHome(page, richHome());
    await page.goto("/home");
    // W04: the map sits below the business regions now; it loads when it scrolls into view.
    await page.locator('[data-section="team"]').scrollIntoViewIfNeeded();
    const card = page.locator('[data-section="team"]');
    const table = card.getByTestId("team-sr-table");
    await expect(table.locator("[data-sr-node]")).toHaveCount(1 + 3 + 9);
    await expect(table.locator('[data-sr-node="agent:ops-0"]')).toContainText(
      "Ops",
    );
    // Tab enters the map at the core; arrows move; Enter opens
    const core = card.locator('[data-hit="core"]');
    await core.focus();
    await expect(core).toBeFocused();
    await page.keyboard.press("ArrowRight");
    const first = card.locator('.fos-team-hit[tabindex="0"]');
    await expect(first).not.toHaveAttribute("data-hit", "core");
    await expect(first).toBeFocused();
    // walk to an agent and open it
    for (let i = 0; i < 12; i++) {
      if ((await first.getAttribute("data-kind")) === "agent") break;
      await page.keyboard.press("ArrowRight");
    }
    const id = await first.getAttribute("data-hit");
    expect(id).toMatch(/^agent:/);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(
      new RegExp(`/agents\\?agent=${id!.slice("agent:".length)}$`),
    );
  });

  test("under 640 px there is no canvas: the counts and a list of departments", async ({
    page,
  }) => {
    // 600: the narrowest desktop Home; below 600 px Home is W14's phone glance (CR7).
    await page.setViewportSize({ width: 600, height: 900 });
    await routeHome(page, richHome());
    await page.goto("/home");
    // W04: the map sits below the business regions now; it loads when it scrolls into view.
    await page.locator('[data-section="team"]').scrollIntoViewIfNeeded();
    const card = page.locator('[data-section="team"]');
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByTestId("team-list")).toBeVisible();
    await expect(card.getByTestId("team-canvas")).toHaveCount(0);
    await expect(card.getByTestId("team-list")).toContainText("Sales");
    await expect(card.getByTestId("team-list")).toContainText(
      "4 agents · 1 running",
    );
    await expect(
      card.getByRole("link", { name: "Open the full map" }),
    ).toHaveAttribute("href", "/agents?tab=map");
  });

  test("fetches the graph only once the card is in view", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 500 });
    const m = richHome();
    await routeHome(page, m);
    const graphCalls: string[] = [];
    page.on(
      "request",
      (r) => r.url().includes("/api/v1/fos/graph") && graphCalls.push(r.url()),
    );
    await page.goto("/home");
    // The team card starts below the fold at this height: no graph call until it scrolls into view.
    await expect(page.locator('[data-section="needs_you"]')).toHaveAttribute(
      "data-state",
      "ready",
    );
    expect(graphCalls).toEqual([]);
    await page.locator('[data-section="team"]').scrollIntoViewIfNeeded();
    await expect(
      page.locator('[data-section="team"]').getByTestId("team-canvas"),
    ).toBeVisible();
    expect(graphCalls).toHaveLength(1);
    expect(graphCalls[0]).toContain("view=team");
  });

  test.describe("failing", () => {
    test.use({ expectedHttpErrors: ["/api/v1/fos/graph"] });
    test("a map that fails shows its error with Retry", async ({ page }) => {
      const m = richHome();
      m.graph = "error";
      await routeHome(page, m);
      await page.goto("/home");
      // W04: the map sits below the business regions now; it loads when it scrolls into view.
      await page.locator('[data-section="team"]').scrollIntoViewIfNeeded();
      const card = page.locator('[data-section="team"]');
      await expect(card).toContainText("The team view could not be built.");
      await expect(card.getByRole("button", { name: "Retry" })).toBeVisible();
    });
  });

  test("no departments yet, and no agents yet", async ({ page }) => {
    const m = freshHome("live");
    await routeHome(page, m);
    await page.goto("/home");
    // W04: the map sits below the business regions now; it loads when it scrolls into view.
    await page.locator('[data-section="team"]').scrollIntoViewIfNeeded();
    const card = page.locator('[data-section="team"]');
    await expect(card).toContainText("No departments yet.");
    await expect(
      card.getByRole("button", { name: "Add departments in Settings" }),
    ).toHaveAttribute("href", "/settings");
    m.sections.team = {
      ...m.sections.team!,
      data: {
        departments: 2,
        agents: 0,
        people: 0,
        running: 0,
        graph_href: "/agents",
      },
    };
    await page.reload();
    await expect(card).toContainText("No agents yet.");
    await expect(
      card.getByRole("button", { name: "Add an agent" }),
    ).toHaveAttribute("href", "/agents");
  });
});
