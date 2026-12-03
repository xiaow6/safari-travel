import type { Metadata } from "next";
import type { ReactNode } from "react";

// The setup token lives in the URL fragment; never send this page as a referrer.
export const metadata: Metadata = {
  title: "Set your password · Safiri AI",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function SetPasswordLayout({ children }: { children: ReactNode }) {
  return children;
}
