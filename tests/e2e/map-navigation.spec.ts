import { expect, test } from "@playwright/test";

const bounds = {
  minLat: "38.70",
  maxLat: "38.73",
  minLng: "-9.16",
  maxLng: "-9.12",
};

test("returning from a non-first stay restores its selection, type, and bounds", async ({
  page,
}) => {
  const filters = new URLSearchParams({ type: "hotel", ...bounds });
  await page.goto(`/?${filters}&unknown=discard&selected=missing`);
  await expect(page.locator(".listing-card")).toHaveCount(3);
  const card = page.locator(".listing-card").nth(1);
  const name = await card.getByRole("heading").innerText();
  const href = await card
    .getByRole("link", { name: "View detail" })
    .getAttribute("href");
  const detailUrl = new URL(href!, "http://localhost");
  expect([...detailUrl.searchParams.keys()].sort()).toEqual([...filters.keys()].sort());

  await card.getByRole("link", { name: "View detail" }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    new RegExp(`${detailUrl.pathname}$`),
  );
  await page.getByRole("link", { name: "Back to map" }).click();
  await expect(
    page.locator(".listing-card.is-selected").getByRole("heading"),
  ).toHaveText(name);
  await expect(
    page.locator(".listing-card.is-selected .listing-select"),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".pin[aria-pressed=true]")).toHaveCount(1);
  await expect(page.locator(".map-console")).toContainText(`${name} selected`);
  const returned = new URL(page.url());
  for (const [key, value] of detailUrl.searchParams)
    expect(returned.searchParams.get(key)).toBe(value);
  expect(returned.searchParams.get("selected")).toBe(
    detailUrl.pathname.split("/").pop(),
  );
  expect(returned.searchParams.has("unknown")).toBe(false);

  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("selected")).toBeNull();
  await expect(page.locator(".listing-card")).toHaveCount(3);
  await expect.poll(() => new URL(page.url()).searchParams.get("minLat")).toBe("38.7");
  for (const [key, value] of detailUrl.searchParams)
    expect(new URL(page.url()).searchParams.get(key)).toBe(value);
});

test("all supported filters survive detail navigation and Reset clears the form", async ({
  page,
}) => {
  await page.goto(
    `/?${new URLSearchParams({ score: "50", type: "hotel", trustTier: "scored", ...bounds })}`,
  );
  await expect(page.locator(".listing-card")).toHaveCount(1);
  await page.getByRole("link", { name: "View detail" }).click();
  await expect(page).toHaveURL(/\/listings\//);
  const detail = new URL(page.url());
  expect(detail.searchParams.get("score")).toBe("50");
  expect(detail.searchParams.get("trustTier")).toBe("scored");
  await page.getByRole("link", { name: "Back to map" }).click();
  await expect(page.getByRole("spinbutton", { name: "Min Guest Signal" })).toHaveValue(
    "50",
  );
  await expect(page.getByRole("combobox", { name: "Stay type" })).toHaveValue("hotel");
  await expect(page.getByRole("combobox", { name: "Trust tier" })).toHaveValue(
    "scored",
  );
  await page.getByRole("link", { name: "Reset", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("spinbutton", { name: "Min Guest Signal" })).toHaveValue(
    "",
  );
  await expect(page.getByRole("combobox", { name: "Stay type" })).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Trust tier" })).toHaveValue("");
  await expect(page.locator(".listing-card")).toHaveCount(6);
  await expect(page.locator(".list-heading")).toContainText("6 stays");
  await expect(page.locator('input[type="hidden"][name="minLat"]')).toHaveCount(0);

  await page.getByRole("spinbutton", { name: "Min Guest Signal" }).fill("90");
  await page.getByRole("combobox", { name: "Stay type" }).selectOption("str");
  await page.getByRole("link", { name: "Reset", exact: true }).click();
  await expect(page.getByRole("spinbutton", { name: "Min Guest Signal" })).toHaveValue(
    "",
  );
  await expect(page.getByRole("combobox", { name: "Stay type" })).toHaveValue("");
});

test("unfiltered detail links stay clean and direct details discard unknown return fields", async ({
  page,
}) => {
  await page.goto("/?unknown=discard");
  const link = page.getByRole("link", { name: "View detail" }).nth(1);
  const href = await link.getAttribute("href");
  expect(href).not.toContain("?");
  await page.goto(
    `${href}?type=invalid&trustTier=invalid&returnTo=https://example.com&selected=other`,
  );
  await expect(page.getByRole("link", { name: "Back to map" })).toHaveAttribute(
    "href",
    `/?selected=${href!.split("/").pop()}`,
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    new RegExp(`${href}$`),
  );
});
