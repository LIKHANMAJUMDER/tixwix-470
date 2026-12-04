import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";
import { eventUsers } from "../support/event-users";

test.skip(
  process.env.SUPABASE_TEST_POST_PURCHASE !== "true" ||
    !process.env.SUPABASE_TEST_EVENT_USERS_FILE ||
    !process.env.SUPABASE_TEST_URL ||
    !process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,
  "Requires a fresh isolated, loopback Supabase demo, the reservation seed and enabled demo payments.",
);

async function signIn(page: Page, role: string) {
  const user = eventUsers().find((candidate) => candidate.role === role)!;
  await page.goto("/login");
  await page.getByLabel("Email address").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function completePayment(page: Page) {
  await page.getByRole("checkbox", { name: /I accept the/ }).check();
  await page.getByRole("button", { name: "Start demo payment" }).click();
  await page
    .getByRole("button", { name: "Simulate success", exact: true })
    .click();
  await expect(
    page.getByText("Demo payment confirmed", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "View and download tickets" }).click();
}

test("partial refund releases precisely one admission, waitlist converts, and host reschedules", async ({
  browser,
}) => {
  test.setTimeout(180000);
  const url = process.env.SUPABASE_TEST_URL!;
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(url).hostname);
  const worker = createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY!);
  const seed = JSON.parse(readFileSync(".qa/reservation-demo.json", "utf8"));
  const first = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const second = await browser.newContext();
  const organizer = await browser.newContext();
  const adminContext = await browser.newContext();
  const [buyer, queued, host, admin] = await Promise.all([
    first.newPage(),
    second.newPage(),
    organizer.newPage(),
    adminContext.newPage(),
  ]);
  try {
    await Promise.all([
      signIn(buyer, "customer"),
      signIn(queued, "customer_b"),
      signIn(host, "host"),
      signIn(admin, "admin"),
    ]);
    await buyer.goto(`/events/${seed.slug}`);
    await buyer
      .getByLabel("General admission quantity", { exact: true })
      .fill("3");
    await buyer.getByRole("button", { name: "Continue to checkout" }).click();
    await completePayment(buyer);
    const buyerTickets = new URL(buyer.url()).pathname;

    await queued.goto(`/events/${seed.slug}`);
    await queued
      .getByLabel("Category", { exact: true })
      .selectOption({ label: "General admission" });
    await queued.getByLabel("Waitlist quantity").fill("3");
    await queued.getByRole("button", { name: "Join waitlist" }).click();
    await queued.getByRole("link", { name: "My waitlist" }).click();
    await expect(queued.getByText("Status queued")).toBeVisible();

    await buyer.getByRole("checkbox", { name: /Admission 1/ }).check();
    await buyer.getByRole("button", { name: "Review cancellation" }).click();
    await expect(
      buyer.getByText("Customer cancellation · 1 selected · BDT 250 refund"),
    ).toBeVisible();
    await buyer.getByRole("button", { name: "Confirm cancellation" }).click();
    await buyer.getByRole("button", { name: "Simulate success" }).click();
    await expect(
      buyer.getByText("succeeded · BDT 250 · 1 admissions", { exact: true }),
    ).toBeVisible();
    await expect(
      buyer.getByRole("link", { name: /Download ticket/ }),
    ).toHaveCount(2);

    await queued.reload();
    await queued.getByRole("button", { name: "Accept offer" }).click();
    await completePayment(queued);
    const queuedTickets = new URL(queued.url()).pathname;
    const ownerCare = buyerTickets
      .replace("/checkout/", "/api/reservations/")
      .replace("/tickets", "/care");
    expect((await second.request.get(ownerCare)).status()).toBe(404);

    await host.goto(`/host/events/${seed.event_id}/operations`);
    await host.getByLabel("Action", { exact: true }).selectOption("reschedule");
    await host.getByLabel("Scope (Asia/Dhaka)").selectOption({ index: 1 });
    await host.getByLabel("New start (Asia/Dhaka)").fill("2099-12-21T14:00");
    await host
      .getByLabel("Reason shown to affected customers")
      .fill("Venue maintenance");
    await host.getByRole("button", { name: "Review change" }).click();
    await host.getByRole("button", { name: "Confirm reschedule" }).click();
    await expect(
      host.getByRole("heading", { name: "Schedule history" }),
    ).toBeVisible();

    await buyer.goto(buyerTickets);
    await expect(
      buyer.getByRole("heading", { name: "Session rescheduled" }),
    ).toBeVisible();
    await expect(
      buyer.getByRole("link", { name: /Download ticket/ }),
    ).toHaveCount(0);
    await buyer.getByRole("button", { name: "Accept revised session" }).click();
    await expect(
      buyer.getByRole("link", { name: /Download ticket/ }),
    ).toHaveCount(2);

    await queued.goto(queuedTickets);
    await queued
      .getByRole("button", { name: "Decline and review refund" })
      .click();
    await queued
      .getByRole("button", { name: "Confirm decline and refund" })
      .click();
    await queued.getByRole("button", { name: "Simulate uncertainty" }).click();
    await expect(
      queued.getByText("uncertain · BDT 750 · 3 admissions", { exact: true }),
    ).toBeVisible();

    await admin.goto("/admin/post-purchase");
    const form = admin
      .locator("form")
      .filter({ hasText: "uncertain · BDT 750" });
    await form
      .getByLabel("Verified provider outcome")
      .selectOption("succeeded");
    await form.getByLabel("Final provider reference (UUID)").fill(randomUUID());
    await form
      .getByLabel("Review note")
      .fill("Demo provider verified repayment.");
    await form.getByRole("button", { name: "Record reconciliation" }).click();
    await expect(form).toHaveCount(0);
    await queued.reload();
    await expect(
      queued.getByText("succeeded · BDT 750 · 3 admissions", { exact: true }),
    ).toBeVisible();

    const delivery = await worker.rpc("deliver_notices", { p_limit: 100 });
    expect(delivery.error).toBeNull();
    await buyer.goto("/dashboard/notifications");
    const notice = buyer.locator("article").filter({
      has: buyer.getByRole("heading", { name: "Session rescheduled" }),
    });
    await notice.getByRole("button", { name: "Mark as read" }).click();
    await expect(notice.getByText(/^Read ·/)).toBeVisible();
    await notice.getByRole("link", { name: "Open booking" }).click();
    await expect(buyer).toHaveURL(/\/tickets#booking-options$/);
  } finally {
    await Promise.all([
      first.close(),
      second.close(),
      organizer.close(),
      adminContext.close(),
    ]);
  }
});
