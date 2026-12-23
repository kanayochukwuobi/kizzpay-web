import type { User } from "firebase/auth";

export type SessionAuditAction = "login_succeeded" | "logout_initiated";

// Audit records are best-effort so an audit-store outage never traps a user
// inside an otherwise valid sign-in or prevents a requested sign-out.
export async function recordSessionAuditEvent(
  user: User,
  action: SessionAuditAction,
): Promise<boolean> {
  try {
    const token = await user.getIdToken();
    const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const response = await fetch(apiBase + "/api/auth/session-events", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action }),
      cache: "no-store",
      keepalive: action === "logout_initiated",
    });
    if (!response.ok) {
      console.warn("KizzPay session activity was not recorded:", response.status);
      return false;
    }
    return true;
  } catch {
    console.warn("KizzPay session activity could not reach the audit service.");
    return false;
  }
}
