import { expect, test } from "@playwright/test";

test("deployed site serves real inventory and healthy storage", async ({
  page,
  request,
}) => {
  const health = await request.get("/api/health");
  expect(health.status()).toBe(200);
  const readiness = await health.json();
  expect(readiness).toMatchObject({
    ok: true,
    databaseConfigured: true,
    database: { ok: true },
  });

  if (process.env.EXPECTED_REVISION) {
    expect(readiness.revision).toBe(process.env.EXPECTED_REVISION);
  }
  if (!readiness.authEnabled) {
    expect((await request.get("/api/auth/session")).status()).toBe(404);
  }

  await page.goto("/");
  await expect(page.locator(".map-canvas")).toHaveAttribute("data-map-ready", "true", {
    timeout: 30_000,
  });
  await expect(
    page.getByRole("heading", { name: "Lisbon", exact: true }),
  ).toBeVisible();
  const cards = page.locator(".listing-card");
  await expect(cards.first()).toBeVisible();
  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.status()).toBe(200);
  const xml = await sitemap.text();
  const links = await cards
    .locator('a[href^="/listings/"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  for (const path of links) expect(xml).toContain(`${path}</loc>`);
  const link = cards.first().locator('a[href^="/listings/"]').first();
  const href = await link.getAttribute("href");
  expect(href).toMatch(/^\/listings\/[0-9a-f-]{36}$/);
  await link.click();
  await expect(
    page.getByRole("heading", { name: "How was the cooling?" }),
  ).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    new RegExp(`${href}$`),
  );
  await expect(page.getByText("Guest Signal").first()).toBeVisible();
  await expect(page.getByText("Editor Score").first()).toBeVisible();

  for (const path of ["/guest-signal", "/robots.txt"]) {
    expect((await request.get(path)).status()).toBe(200);
  }
});

test("deployed mobile map keeps listing links usable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?type=hotel");
  await expect(page.locator(".listing-card").first()).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
