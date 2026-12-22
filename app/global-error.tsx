"use client";

// The root layout itself crashed: Next draws this in its place, so it brings its own html, body
// and styles. The same shared screen as app/error.tsx (@minty/shared/errorBoundary, 2026-12-22).
import { ErrorScreen } from "@minty/shared/errorBoundary";

import "./globals.css";

export default function GlobalError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body className="m-0 min-w-0 overflow-x-clip antialiased">
        <ErrorScreen {...props} />
      </body>
    </html>
  );
}
