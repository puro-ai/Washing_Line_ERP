import { createClient } from "npm:@supabase/supabase-js@2.110.0";
import { passwordRequest, sessionId } from "./validation.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
const admin = createClient(url, serviceKey, { auth });
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};

function respond(status: number, body: object) {
  return Response.json(body, { status, headers });
}

async function handleRequest(request: Request) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return respond(405, { error: "Method not allowed." });

  try {
    const token = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return respond(401, { error: "Sign in again." });
    const { data: { user }, error: userError } = await admin.auth.getUser(token);
    const actorSession = sessionId(token);
    if (userError || !user || !actorSession) return respond(401, { error: "Sign in again." });

    // The request is small. Reject oversized input before passing anything to Auth.
    const reader = request.body?.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let raw = "";
    if (!reader) return respond(400, { error: "A password request is required." });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 8192) {
        await reader.cancel();
        return respond(413, { error: "Password request is too large." });
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    let body;
    try {
      body = passwordRequest(JSON.parse(raw));
    } catch {
      return respond(400, { error: "Invalid password request." });
    }
    if (!body.ok) return respond(400, { error: body.error });

    const target = body.action === "change" ? user.id : body.targetId;
    const operationId = crypto.randomUUID();
    const operation = body.action === "change" ? "PASSWORD_CHANGED" : "ADMIN_PASSWORD_RESET";
    const { data: reserved, error: reservationError } = await admin.rpc("fgms_prepare_password_operation", {
      actor: user.id,
      actor_session: actorSession,
      target,
      operation,
      operation_id: operationId,
    });
    if (reservationError) {
      if (reservationError.code === "42501") return respond(403, { error: reservationError.message });
      return respond(503, { error: "Password management is temporarily unavailable." });
    }
    if (!reserved) return respond(409, { error: "Another password request is in progress. Try again shortly." });

    let proofToken: string | undefined;
    try {
      if (body.action === "change") {
        if (!user.email) return respond(403, { error: "This account needs administrator assistance." });
        const verification = createClient(url, anonKey, { auth });
        const { data, error } = await verification.auth.signInWithPassword({
          email: user.email,
          password: body.currentPassword,
        });
        proofToken = data.session?.access_token;
        if (error?.status === 429) return respond(429, { error: "Too many attempts. Try again later." });
        if (error && (!error.status || error.status >= 500)) {
          return respond(503, { error: "Password verification is temporarily unavailable." });
        }
        if (error || data.user?.id !== user.id || !proofToken) {
          return respond(403, { error: "Current password is incorrect." });
        }
      }

      const { error } = await admin.auth.admin.updateUserById(target, {
        password: body.newPassword,
        app_metadata: { fgms_password_operation: operationId },
      });
      if (error) {
        if (error.code === "weak_password") return respond(400, { error: "The new password does not meet the Auth password policy." });
        return respond(409, { error: "The password update could not be confirmed. Check the account status before retrying." });
      }
      return respond(200, { ok: true });
    } finally {
      if (proofToken) await admin.auth.admin.signOut(proofToken, "local").catch(() => {});
      await admin.rpc("fgms_cancel_password_operation", { operation_id: operationId }).then(() => {}, () => {});
    }
  } catch {
    return respond(503, { error: "Password management is temporarily unavailable." });
  }
}

const localPort = Deno.env.get("FGMS_LOCAL_TEST_PORT");
if (localPort) {
  Deno.serve({ hostname: "127.0.0.1", port: Number(localPort) }, handleRequest);
} else {
  Deno.serve(handleRequest);
}
