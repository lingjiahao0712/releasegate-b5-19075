import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ReleaseGate — Release Approval & Canary Control Plane",
  description: "Multi-stage release approval, canary traffic quota, telemetry guardrail, and rollback workbench.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
