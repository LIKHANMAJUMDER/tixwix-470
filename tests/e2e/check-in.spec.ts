import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import QRCode from "qrcode";

const eventId = "11111111-1111-4111-8111-111111111111";
const sessionId = "22222222-2222-4222-8222-222222222222";
const cameraCode = "11112222333344445555666677778888";
const manualCode = "22223333444455556666777788889999";

test("check-in decodes QR camera frames and keeps manual entry available (mocked API)", async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { CheckInPanel } from "./src/components/check-in-panel";
        const mount = document.createElement("div");
        document.body.prepend(mount);
        createRoot(mount).render(<CheckInPanel events={[{
          id: "${eventId}", title: "Admission demo",
          sessions: [{id: "${sessionId}", starts_at: "2099-12-20T08:00:00Z"}]
        }]} />);
      `,
      loader: "tsx",
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const checked = new Set<string>();
  await page.route("**/api/admission/check-in", async (route) => {
    const payload = route.request().postDataJSON();
    expect(payload.session_id).toBe(sessionId);
    expect(payload.event_id).toBe(eventId);
    expect([manualCode, cameraCode]).toContain(payload.code);
    const status = checked.has(payload.code)
      ? "already_checked_in"
      : "accepted";
    checked.add(payload.code);
    await route.fulfill({
      json: { result: { status, checked_in_at: "2099-12-20T08:00:00Z" } },
    });
  });

  await page.goto("/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  await page.getByRole("button", { name: "Scan QR code" }).click();
  await expect(page.getByText(/camera could not start/)).toBeVisible();
  await page.getByLabel("Ticket code").fill(manualCode);
  await page.getByRole("button", { name: "Check in", exact: true }).click();
  await expect(page.getByText("Entry accepted.")).toBeVisible();
  await page.getByRole("button", { name: "Check in", exact: true }).click();
  await expect(
    page.getByText("This ticket was already checked in."),
  ).toBeVisible();

  const qr = await QRCode.toDataURL(cameraCode, {
    width: 384,
    margin: 4,
    errorCorrectionLevel: "M",
  });
  await page.evaluate((source) => {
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
      const stop = track.stop.bind(track);
      track.stop = () => {
        stop();
        document.documentElement.dataset.cameraStopped = "true";
      };
      const frames = setInterval(() => {
        if (track.readyState === "ended") clearInterval(frames);
        else draw();
      }, 100);
      return stream;
    };
  }, qr);
  await page.getByRole("button", { name: "Scan QR code" }).click();
  await expect(page.getByText("Entry accepted.")).toBeVisible();
  await expect(page.getByLabel("Ticket code")).toHaveValue(cameraCode);
  await expect(page.locator("html")).toHaveAttribute(
    "data-camera-stopped",
    "true",
  );
  expect(checked.size).toBe(2);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
