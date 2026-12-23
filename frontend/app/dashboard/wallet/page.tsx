"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function DisabledWalletPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace("/dashboard");
  }, [router]);

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: 24,
        background: "var(--page-bg, #f5f7fb)",
        color: "var(--text, #172033)",
      }}
    >
      <p>Returning to your dashboard...</p>
    </main>
  );
}
