import { expect, test } from "@playwright/test";

test("a network failure leaves the cooling report form ready to retry", async ({
  page,
}) => {
  await page.goto("/listings/lisbon-art-stay-hotel-apartments-1");
  await page.route("**/api/contributions", (route) => route.abort("failed"));
  await page.getByLabel("Optional note").fill("The room stayed cold.");
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByRole("status")).toContainText("Check your connection");
  await expect(page.getByRole("button", { name: "Send report" })).toBeEnabled();
  await expect(page.getByLabel("Optional note")).toHaveValue("The room stayed cold.");
});

test("anonymous visitor disputes weak cooling once per listing session", async ({
  page,
}) => {
  await page.goto("/listings/lisbon-art-stay-hotel-apartments-1");

  await expect(
    page.getByRole("heading", { name: "How was the cooling?" }),
  ).toBeVisible();
  await page.getByLabel("Dispute weak").check();
  await page
    .getByLabel("Optional note")
    .fill("The room never got below warm during the afternoon.");
  await page.getByRole("button", { name: "Send report" }).click();

  await expect(page.getByText("flagged for cooling review")).toBeVisible();

  await page.getByRole("button", { name: "Send report" }).click();

  await expect(
    page.getByText("You already sent a cooling report for this listing."),
  ).toBeVisible();
});

test("anonymous contribution API sets a session cookie and blocks duplicates", async ({
  request,
}) => {
  const payload = {
    listingId: "lisbon-5-hotel-2",
    vote: "confirm_cold",
    comment: "Bedroom stayed cold all night.",
  };

  const first = await request.post("/api/contributions", { data: payload });
  expect(first.status()).toBe(201);
  await expect(first.json()).resolves.toMatchObject({
    status: "created",
    persisted: false,
  });

  const second = await request.post("/api/contributions", { data: payload });
  expect(second.status()).toBe(409);
  await expect(second.json()).resolves.toMatchObject({
    status: "duplicate",
    persisted: false,
  });
});

test("a dispute limit explains when to retry and keeps the note", async ({ page }) => {
  await page.goto("/listings/lisbon-art-stay-hotel-apartments-1");
  await page.route("**/api/contributions", (route) => route.fulfill({ status: 429 }));
  await page.getByLabel("Dispute weak").check();
  await page.getByLabel("Optional note").fill("The AC struggled in the afternoon.");
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByRole("status")).toContainText("24-hour dispute limit");
  await expect(page.getByLabel("Optional note")).toHaveValue(
    "The AC struggled in the afternoon.",
  );
});
