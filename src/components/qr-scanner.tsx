"use client";

import { useEffect, useRef, useState } from "react";

export function QrScanner({
  onCode,
  onError,
}: {
  onCode: (code: string) => void;
  onError: (message: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const view = video.current!;
    let running = true;
    let stream: MediaStream | undefined;
    let timer: number | undefined;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        onError(
          "Camera access requires a supported browser on HTTPS or localhost. You can enter the ticket code.",
        );
        return;
      }
      try {
        const { default: decode } = await import("jsqr");
        if (!running) return;
        const acquired = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 960 },
          },
        });
        if (!running) {
          acquired.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = acquired;
        view.srcObject = stream;
        await view.play();
        if (!running) return;

        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Camera canvas unavailable");
        setReady(true);

        function scan() {
          if (!running || !context) return;
          if (view.readyState >= 2 && view.videoWidth && view.videoHeight) {
            const scale = Math.min(
              1,
              768 / Math.max(view.videoWidth, view.videoHeight),
            );
            const width = Math.max(1, Math.round(view.videoWidth * scale));
            const height = Math.max(1, Math.round(view.videoHeight * scale));
            if (canvas.width !== width) canvas.width = width;
            if (canvas.height !== height) canvas.height = height;
            context.drawImage(view, 0, 0, width, height);
            const frame = context.getImageData(0, 0, width, height);
            const qr = decode(frame.data, width, height, {
              inversionAttempts: "attemptBoth",
            });
            if (qr) {
              onCode(qr.data);
              return;
            }
          }
          timer = window.setTimeout(scan, 180);
        }

        scan();
      } catch {
        if (running)
          onError(
            "The camera could not start. Check camera permission or enter the ticket code.",
          );
      }
    }

    void start();
    return () => {
      running = false;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      view.srcObject = null;
    };
  }, [onCode, onError]);

  return (
    <div className="space-y-2">
      <p role="status" className="subtle">
        {ready
          ? "Hold the QR code within the camera view."
          : "Waiting for camera access…"}
      </p>
      <video
        ref={video}
        muted
        playsInline
        className="aspect-video w-full max-w-lg rounded-lg bg-foreground object-contain"
        aria-label="QR scanner camera preview"
      />
    </div>
  );
}
