/** Shared, pure handoff return metadata validation. No session or token authority. */
export function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function safeBuilderPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 1200 || !value.startsWith("/") ||
      value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f]/.test(value)) {
    return "/en/projects";
  }
  try {
    const parsed = new URL(value, "https://example.invalid");
    if (parsed.origin !== "https://example.invalid" || parsed.pathname.startsWith("//") ||
        parsed.pathname.startsWith("/api/") || parsed.pathname === "/authenticate" ||
        parsed.pathname.startsWith("/authenticate/")) return "/en/projects";
    return parsed.pathname + parsed.search;
  } catch {
    return "/en/projects";
  }
}
