import "server-only";
import QRCode from "qrcode";
import { admissionLabel, ticketCode, type Ticket } from "@/lib/checkout";
import { dhakaDate } from "@/lib/events";

export const ticketQr = (code: string) =>
  QRCode.toDataURL(code, { width: 384, margin: 4, errorCorrectionLevel: "M" });

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function escape(value: string) {
  return value.replace(/[&<>"']/g, (match) => entities[match]);
}

export async function ticketDocument(ticket: Ticket) {
  const qr = await ticketQr(ticket.code);
  const admission = escape(admissionLabel(ticket));
  const category = ticket.is_numbered
    ? `<p>${escape(ticket.category_name)}</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TixWix ticket · ${escape(ticket.event_title)}</title>
<style>
  body { margin: 2rem auto; padding: 0 1rem; max-width: 38rem; font: 1rem/1.5 system-ui, sans-serif; color: #192521; }
  article { padding: 1.5rem; border: 2px solid #116957; border-radius: 12px; overflow-wrap: anywhere; }
  h1 { line-height: 1.2; }
  img { display: block; width: 15rem; max-width: 100%; height: auto; margin: 1rem auto; }
  code { display: block; text-align: center; font-size: 1.1rem; }
  @media print { body { margin: 0 auto; } article { break-inside: avoid; } }
</style>
</head>
<body>
<article>
  <strong>TixWix admission ticket</strong>
  <h1>${escape(ticket.event_title)}</h1>
  <p>${escape(ticket.venue_name)}</p>
  <p>${escape(dhakaDate(ticket.starts_at))} (Asia/Dhaka)</p>
  <p><strong>${admission}</strong></p>
  ${category}
  ${ticket.status === "canceled" ? "<p>This ticket is canceled.</p>" : ""}
  <img src="${qr}" width="384" height="384" alt="Admission QR code">
  <code>${ticketCode(ticket.code)}</code>
</article>
</body>
</html>`;
}
