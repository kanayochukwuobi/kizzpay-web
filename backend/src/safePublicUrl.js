export function safePublicUrl(value) {
  const candidate = String(value || "").trim();
  if (!candidate || candidate.length > 2_048 || [...candidate].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f || code === 0x5c;
  })) return "";
  if (candidate.startsWith("/") && !candidate.startsWith("//")) return candidate;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password
      ? parsed.toString() : "";
  } catch {
    return "";
  }
}
