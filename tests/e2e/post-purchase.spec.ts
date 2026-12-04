import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const bookingId = "11111111-1111-4111-8111-111111111111";
const ticketId = "22222222-2222-4222-8222-222222222222";
const entryId = "33333333-3333-4333-8333-333333333333";
const noticeId = "44444444-4444-4444-8444-444444444444";

test("refund review, offer acceptance, and inbox controls submit the displayed choice (mocked API)", async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { BookingCare } from "./src/components/booking-care";
        import { WaitlistCard } from "./src/components/waitlist";
        import { NotificationCard } from "./src/components/notification-card";
        const mount = document.createElement("div");
        mount.className = "page space-y-4";
        document.querySelector("main").replaceChildren(mount);
        createRoot(mount).render(<>
          <BookingCare id="${bookingId}" demo={false} care={{
            mode: "voluntary", schedule: null, original_start: null, effective_start: null,
            terms: { cutoff_hours: 24, refund_percent: 100, demo_default: true },
            legacy_state: null, legacy_needed: false, refunds: [],
            options: [{ id: "${ticketId}", label: "Floor · Admission 1", paid_minor: 23333,
              refund_minor: 23333, eligible: true, reason: null }]
          }} />
          <WaitlistCard entry={{
            id: "${entryId}", state: "offered", quantity: 1, category_name: "Floor", event_title: "Waitlist demo", event_slug: "demo",
            deadline: "2099-11-22T06:00:00Z", starts_at: "2099-11-23T06:00:00Z", booking_id: null,
          }} />
          <NotificationCard notice={{
            id: "${noticeId}", kind: "refund", title: "Refund update", message: "Open the booking to review your refund.",
            booking_id: "${bookingId}", waitlist_id: null, delivered_at: "2099-11-22T06:00:00Z", read_at: null,
          }} />
        </>);
      `,
      loader: "tsx",
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "mock-next-components",
        setup(builder) {
          builder.onResolve(
            { filter: /^next\/(link|navigation)$/ },
            (args) => ({ path: args.path, namespace: "browser-test" }),
          );
          builder.onLoad(
            { filter: /.*/, namespace: "browser-test" },
            ({ path }) => ({
              contents:
                path === "next/link"
                  ? "export default (props) => <a {...props} />;"
                  : 'const router = { refresh() {}, push(path) { history.pushState({}, "", path); } }; export const useRouter = () => router;',
              loader: "jsx",
              resolveDir: process.cwd(),
            }),
          );
        },
      },
    ],
  });

  await page.route(`**/api/reservations/${bookingId}/care`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      action: "refund",
      idempotency_key: expect.any(String),
      ticket_ids: [ticketId],
      amount_minor: 23333,
      change_id: null,
      mode: "voluntary",
    });
    await route.fulfill({ json: { refund: { state: "processing" } } });
  });
  await page.route("**/api/waitlist", async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      action: "accept",
      entry_id: entryId,
    });
    await route.fulfill({ json: { redirect: `/checkout/${bookingId}` } });
  });
  await page.route("**/api/notifications", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ id: noticeId });
    await route.fulfill({ json: { notice: { id: noticeId } } });
  });

  await page.goto("/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByRole("checkbox", { name: /Admission 1/ }).check();
  await page.getByRole("button", { name: "Review cancellation" }).click();
  await expect(
    page.getByText("Customer cancellation · 1 selected · BDT 233.33 refund"),
  ).toBeVisible();
  const refund = page.waitForResponse(`**/api/reservations/${bookingId}/care`);
  await page.getByRole("button", { name: "Confirm cancellation" }).click();
  expect((await refund).ok()).toBe(true);
  await expect(
    page.getByRole("button", { name: "Confirm cancellation" }),
  ).toHaveCount(0);

  await expect(
    page.getByRole("link", { name: "Open booking" }),
  ).toHaveAttribute("href", `/checkout/${bookingId}/tickets#booking-options`);
  const read = page.waitForResponse("**/api/notifications");
  await page.getByRole("button", { name: "Mark as read" }).click();
  expect((await read).ok()).toBe(true);

  await page.getByRole("button", { name: "Accept offer" }).click();
  await expect(page).toHaveURL(new RegExp(bookingId + "$"));
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
