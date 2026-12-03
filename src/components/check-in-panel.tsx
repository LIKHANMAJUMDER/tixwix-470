"use client";

import { useCallback, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/field";
import { QrScanner } from "@/components/qr-scanner";
import type { AdmissionEvent, CheckInResult } from "@/lib/checkout";
import { dhakaDate } from "@/lib/events";

const outcomeMessage = {
  accepted: "Entry accepted.",
  already_checked_in: "This ticket was already checked in.",
  wrong_session: "This ticket belongs to another session.",
  invalid: "This ticket is invalid or canceled.",
};

export function CheckInPanel({
  events,
  defaultEvent,
}: {
  events: AdmissionEvent[];
  defaultEvent?: string;
}) {
  const initial =
    events.find((event) => event.id === defaultEvent) ?? events[0];
  const [eventId, setEventId] = useState(initial?.id ?? "");
  const [sessionId, setSessionId] = useState(initial?.sessions[0]?.id ?? "");
  const [code, setCode] = useState("");
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckInResult>();
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const sessions = events.find((event) => event.id === eventId)?.sessions ?? [];
  const selectClass = "mt-2 block w-full rounded-md border bg-white p-3";

  const verify = useCallback(
    async (credential: string) => {
      if (inFlight.current || !sessionId) return;
      setScanning(false);
      setError("");
      setResult(undefined);
      if (!credential.trim() || credential.trim().length > 128) {
        setResult({ status: "invalid" });
        return;
      }
      inFlight.current = true;
      setBusy(true);
      try {
        const response = await fetch("/api/admission/check-in", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event_id: eventId,
            session_id: sessionId,
            code: credential,
          }),
        });
        const data: { result?: CheckInResult; error?: string } =
          await response.json();
        if (!response.ok || !data.result)
          throw new Error(data.error ?? "Ticket verification failed.");
        setResult(data.result);
      } catch (failure) {
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not verify the ticket. Try again.",
        );
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [eventId, sessionId],
  );

  const scanned = useCallback(
    (credential: string) => {
      if (credential.length <= 128) setCode(credential);
      void verify(credential);
    },
    [verify],
  );

  const cameraError = useCallback((message: string) => {
    setScanning(false);
    setError(message);
  }, []);

  function selectSession(session: string) {
    setSessionId(session);
    setScanning(false);
    setResult(undefined);
    setError("");
  }
  function manual(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void verify(code);
  }

  if (!events.length)
    return (
      <p className="mt-4">
        Create an event with a session to check in tickets.
      </p>
    );

  return (
    <section className="panel mt-6 max-w-3xl space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">
          Event
          <select
            value={eventId}
            className={selectClass}
            disabled={busy}
            onChange={(e) => {
              const event = events.find((event) => event.id === e.target.value);
              setEventId(e.target.value);
              selectSession(event?.sessions[0]?.id ?? "");
            }}
          >
            {events.map((event) => (
              <option key={event.id} value={event.id}>
                {event.title || "Untitled event"}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium">
          Session (Asia/Dhaka)
          <select
            value={sessionId}
            className={selectClass}
            disabled={busy || !sessions.length}
            onChange={(event) => selectSession(event.target.value)}
          >
            {sessions.length ? (
              sessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {dhakaDate(session.starts_at)}
                </option>
              ))
            ) : (
              <option value="">No scheduled sessions</option>
            )}
          </select>
        </label>
      </div>
      <form onSubmit={manual} className="flex flex-wrap items-start gap-3">
        <div className="min-w-48 flex-1">
          <Field
            name="admission-code"
            label="Ticket code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            required
            maxLength={128}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            disabled={busy || !sessionId}
          />
        </div>
        <div className="flex flex-wrap gap-2 pt-7">
          <Button disabled={busy || !sessionId}>
            {busy ? "Checking…" : "Check in"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy || !sessionId}
            onClick={() => {
              setError("");
              setResult(undefined);
              setScanning(!scanning);
            }}
          >
            {scanning ? "Stop camera" : "Scan QR code"}
          </Button>
        </div>
      </form>
      {scanning && <QrScanner onCode={scanned} onError={cameraError} />}
      <div
        role="status"
        aria-live="polite"
        className={
          result?.status === "accepted"
            ? "rounded-md border bg-secondary p-3 text-primary"
            : "text-sm"
        }
      >
        {error && <p className="text-destructive">{error}</p>}
        {busy && <p>Verifying ticket…</p>}
        {result && (
          <p className="font-semibold">{outcomeMessage[result.status]}</p>
        )}
        {result && "checked_in_at" in result && (
          <p className="subtle">
            {dhakaDate(result.checked_in_at)} (Asia/Dhaka)
          </p>
        )}
      </div>
    </section>
  );
}
