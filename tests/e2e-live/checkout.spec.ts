import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import decode from "jsqr";
import { eventUsers } from "../support/event-users";
import type { Ticket } from "../../src/lib/checkout";

test.skip(
  process.env.SUPABASE_TEST_PAYMENTS !== "true" ||
    !process.env.SUPABASE_TEST_EVENT_USERS_FILE,
  "Requires the isolated local Supabase reservation seed and enabled demo payments.",
);

async function login(page: Page, role: string) {
  const user = eventUsers().find((user) => user.role === role)!;
  await page.goto("/login");
  await page.getByLabel("Email address").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test("a customer buys three discounted admissions and a host checks in by code and camera", async ({
  browser,
}) => {
  test.setTimeout(180000);
  const seed = JSON.parse(readFileSync(".qa/reservation-demo.json", "utf8"));
  const customer = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  const operator = await browser.newContext();
  const other = await browser.newContext();
  try {
    const [buyer, host, anotherBuyer] = await Promise.all([
      customer.newPage(),
      operator.newPage(),
      other.newPage(),
    ]);
    await Promise.all([
      login(buyer, "customer"),
      login(host, "host"),
      login(anotherBuyer, "customer_b"),
    ]);
    const promo = "DEMO-" + randomUUID().slice(0, 8).toUpperCase();
    await host.goto(`/host/events/${seed.event_id}`);
    await host.getByRole("link", { name: "Promo campaigns" }).click();
    await host.getByLabel("Promo code").fill(promo);
    await host.getByLabel("Discount (BDT)").fill("50");
    await host.getByLabel("Starts (Asia/Dhaka)").fill("2000-01-01T00:00");
    await host.getByLabel("Ends (Asia/Dhaka)").fill("2099-12-25T00:00");
    await host.getByRole("button", { name: "Save campaign" }).click();
    await expect(host.getByText(`Saved ${promo}.`)).toBeVisible();

    await buyer.goto(`/events/${seed.slug}`);
    await buyer.getByLabel("General admission quantity").fill("3");
    await buyer.getByRole("button", { name: "Continue to checkout" }).click();
    await expect(buyer).toHaveURL(/\/checkout\//);
    const checkout = new URL(buyer.url()).pathname;
    const api = checkout.replace("/checkout/", "/api/reservations/");
    const unpaid = await customer.request.get(api + "/tickets");
    expect(await unpaid.json()).toEqual({ tickets: [] });

    await buyer.getByLabel("Promo code").fill(promo);
    await buyer.getByRole("button", { name: "Apply", exact: true }).click();
    const payment = buyer.getByRole("region", { name: "Payment", exact: true });
    await expect(payment.getByText("BDT 700", { exact: true })).toBeVisible();
    await buyer.getByRole("checkbox", { name: /I accept the/ }).check();
    await buyer.getByRole("button", { name: "Start demo payment" }).click();
    await buyer.getByRole("button", { name: "Simulate failure" }).click();
    await expect(
      buyer.getByText("Demo payment failed", { exact: true }),
    ).toBeVisible();
    await buyer.getByRole("checkbox", { name: /I accept the/ }).check();
    await buyer.getByRole("button", { name: "Retry demo payment" }).click();
    await buyer.getByRole("button", { name: "Simulate success" }).click();
    await expect(
      buyer.getByText("Demo payment confirmed", { exact: true }),
    ).toBeVisible();
    await buyer.reload();
    await expect(payment.getByText("BDT 700", { exact: true })).toBeVisible();
    expect(
      await buyer.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);

    const { tickets }: { tickets: Ticket[] } = await (
      await customer.request.get(api + "/tickets")
    ).json();
    expect(new Set(tickets.map((ticket) => ticket.code)).size).toBe(3);
    expect((await other.request.get(api + "/tickets")).status()).toBe(404);
    expect(
      (
        await other.request.get(`/api/tickets/${tickets[0].id}/download`)
      ).status(),
    ).toBe(404);
    await buyer
      .getByRole("link", { name: "View and download tickets" })
      .click();
    const qrImages: string[] = [];
    for (const [index, ticket] of tickets.entries()) {
      const download = buyer.waitForEvent("download");
      await buyer
        .getByRole("link", { name: `Download ticket ${index + 1}` })
        .click();
      const file = await download;
      const html = readFileSync((await file.path())!, "utf8");
      const qr = html.match(/src="(data:image\/png;base64,[^"]+)"/)?.[1];
      expect(qr).toBeDefined();
      qrImages.push(qr!);
      expect(html).toContain("Demo Concert Hall");
      expect(html).toContain("Asia/Dhaka");
      const frame = await buyer.evaluate(async (source) => {
        const image = new Image();
        image.src = source;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 192;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0, 192, 192);
        return Array.from(context.getImageData(0, 0, 192, 192).data);
      }, qr!);
      expect(decode(new Uint8ClampedArray(frame), 192, 192)?.data).toBe(
        ticket.code,
      );
    }
    await buyer.goto("/dashboard");
    await buyer.getByRole("link", { name: "My tickets", exact: true }).click();
    await expect(
      buyer.getByRole("link", { name: "View tickets" }).first(),
    ).toBeVisible();

    await host.goto(`/check-in?event=${seed.event_id}`);
    const session = host.getByLabel("Session (Asia/Dhaka)");
    await session.selectOption({ index: 1 });
    await host.getByLabel("Ticket code").fill(tickets[0].code);
    await host.getByRole("button", { name: "Check in", exact: true }).click();
    await expect(
      host.getByText("This ticket belongs to another session."),
    ).toBeVisible();
    await session.selectOption(tickets[0].session_id);

    await host.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException("Denied", "NotAllowedError");
      };
    });
    await host.getByRole("button", { name: "Scan QR code" }).click();
    await expect(host.getByText(/camera could not start/)).toBeVisible();
    await host.getByRole("button", { name: "Check in", exact: true }).click();
    await expect(host.getByText("Entry accepted.")).toBeVisible();
    await host.getByRole("button", { name: "Check in", exact: true }).click();
    await expect(
      host.getByText("This ticket was already checked in."),
    ).toBeVisible();

    // A controlled camera frame tests the browser decoder without depending on hardware.
    await host.evaluate((source) => {
      navigator.mediaDevices.getUserMedia = async () => {
        const image = new Image();
        image.src = source;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 384;
        const draw = () => canvas.getContext("2d")!.drawImage(image, 0, 0);
        draw();
        const stream = canvas.captureStream(10);
        const track = stream.getVideoTracks()[0];
        const frames = setInterval(() => {
          if (track.readyState === "ended") clearInterval(frames);
          else draw();
        }, 100);
        return stream;
      };
    }, qrImages[1]);
    await host.getByRole("button", { name: "Scan QR code" }).click();
    await expect(host.getByText("Entry accepted.")).toBeVisible();
    await expect(host.getByLabel("Ticket code")).toHaveValue(tickets[1].code);
  } finally {
    await Promise.all([customer.close(), operator.close(), other.close()]);
  }
});
