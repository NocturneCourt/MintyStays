import { expect, test } from "@playwright/test";

test.skip(
  process.env.AUTH_ENABLED !== "true" || !process.env.DATABASE_URL,
  "Run with AUTH_ENABLED=true and DATABASE_URL to verify gated auth surfaces.",
);

test("auth-enabled flows expose sign-in and protected member/editor routes", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  const detail = page.locator('.listing-card a[href^="/listings/"]').first();
  const href = await detail.getAttribute("href");
  expect(href).toMatch(/^\/listings\/[0-9a-f-]{36}$/);
  const listingId = href!.split("/").pop();

  const signIn = await request.get("/api/auth/signin");
  expect(signIn.status()).not.toBe(404);
  expect(signIn.status()).toBeLessThan(500);

  const insiderReport = await request.post("/api/insider/reports", {
    data: {
      listingId,
      vote: "confirm_cold",
    },
  });
  expect(insiderReport.status()).toBe(401);

  const editorUpdate = await request.patch(`/api/editor/listings/${listingId}`, {
    data: {
      isHandpicked: true,
    },
  });
  expect(editorUpdate.status()).toBe(403);

  await detail.click();
  await expect(
    page.getByRole("heading", { name: "How was the cooling?" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
});
