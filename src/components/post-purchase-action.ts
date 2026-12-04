"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { mutate } from "@/lib/client-api";

export function usePostPurchaseAction(path: string) {
  const router = useRouter();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, refresh] = useTransition();
  const [error, setError] = useState("");
  async function run(input: unknown, onSuccess?: () => void) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await mutate(path, input);
      if (response.error) {
        setError(
          Object.values(response.fields ?? {}).flat()[0] ?? response.error,
        );
        return;
      }
      onSuccess?.();
      if (response.redirect) router.push(response.redirect);
    } catch {
      setError(
        "The request could not be completed. Check the current status and retry.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
      refresh(() => router.refresh());
    }
  }
  return { run, busy: busy || refreshing, error };
}
