const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const utf8 = new TextEncoder();

export function sessionId(token: string) {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const id = JSON.parse(atob(payload)).session_id;
    return typeof id === "string" && uuid.test(id) ? id : null;
  } catch {
    return null;
  }
}

type PasswordRequest =
  | { ok: false; error: string }
  | { ok: true; action: "change"; currentPassword: string; newPassword: string }
  | { ok: true; action: "reset"; targetId: string; newPassword: string };

export function passwordRequest(input: unknown): PasswordRequest {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "Invalid password request." };
  }
  const { action, newPassword, confirmation, currentPassword, targetId } =
    input as Record<string, unknown>;
  if (action !== "change" && action !== "reset") {
    return { ok: false, error: "Unknown password action." };
  }
  if (typeof newPassword !== "string" || [...newPassword].length < 8 || utf8.encode(newPassword).length > 72) {
    return { ok: false, error: "Use at least 8 characters and at most 72 UTF-8 bytes." };
  }
  if (newPassword !== confirmation) return { ok: false, error: "Passwords do not match." };
  if (action === "reset") {
    if (typeof targetId !== "string" || !uuid.test(targetId)) return { ok: false, error: "Invalid reset target." };
    return { ok: true, action, targetId, newPassword };
  }
  if (typeof currentPassword !== "string" || !currentPassword) {
    return { ok: false, error: "Enter your current password." };
  }
  // bcrypt ignores bytes after the first 72 on legacy passwords.
  const prior = utf8.encode(currentPassword).subarray(0, 72);
  const next = utf8.encode(newPassword);
  if (prior.length === next.length && next.every((byte, index) => byte === prior[index])) {
    return { ok: false, error: "New password must differ from the current password." };
  }
  return { ok: true, action, currentPassword, newPassword };
}
