"use client";

import { useState } from "react";
import { auth } from "../../lib/firebase";

type Result = {
  status: number;
  body: unknown;
};

export default function WalletApiTestPage() {
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function testWalletApi() {
    setLoading(true);
    setError("");
    setResult(null);

    try {
      const user = auth.currentUser;
      if (!user) {
        setError("No signed-in Firebase user found. Sign in to KizzPay first, then reload this page.");
        return;
      }

      const token = await user.getIdToken();
      const response = await fetch("http://localhost:5000/api/wallets", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const body = await response.json();
      setResult({ status: response.status, body });
    } catch (err) {
      setError(err instanceof Error ? err.message : "The wallet API request failed.");
    } finally {
      setLoading(false);
    }
  }

  if (process.env.NODE_ENV === "production") {
    return <main style={{ padding: 24 }}>This temporary test page is available only during local development.</main>;
  }

  return (
    <main style={{ maxWidth: 760, margin: "40px auto", padding: 24, fontFamily: "Arial, sans-serif" }}>
      <h1>Wallet API connection test</h1>
      <p>Sign in to KizzPay in this browser, then run the authenticated wallet request below.</p>
      <button
        type="button"
        onClick={testWalletApi}
        disabled={loading}
        style={{ padding: "10px 16px", cursor: loading ? "wait" : "pointer" }}
      >
        {loading ? "Testing..." : "Test authenticated wallet API"}
      </button>
      {error && <p role="alert" style={{ marginTop: 16 }}>{error}</p>}
      {result && (
        <section style={{ marginTop: 20 }}>
          <h2>HTTP status: {result.status}</h2>
          <pre style={{ padding: 16, overflowX: "auto", background: "#f2f2f2", color: "#111", borderRadius: 8 }}>
            {JSON.stringify(result.body, null, 2)}
          </pre>
        </section>
      )}
      <p style={{ marginTop: 24, fontSize: 13 }}>
        This page does not display or store your Firebase token. It only displays the API status and response.
      </p>
    </main>
  );
}
