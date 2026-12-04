import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
const serviceKey = secretKeysRaw ? JSON.parse(secretKeysRaw).default : Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const admin = createClient(supabaseUrl, serviceKey || "", { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Content-Type": "application/json" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);
  if (!serviceKey) return reply({ error: "Server storage credentials are not configured." }, 503);
  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) return reply({ error: "Sign in with an Elders administrator account." }, 401);
  const { data: userData, error: userError } = await admin.auth.getUser(token);
  if (userError || !userData.user) return reply({ error: "Your administrator session is invalid." }, 401);
  const userId = userData.user.id;
  const { data: membership } = await admin.from("elders_admin_users").select("permissions").eq("user_id", userId).maybeSingle();
  if (!membership || membership.permissions?.pastor_submissions !== true) return reply({ error: "Pastor Submissions permission is required." }, 403);
  let body: { asset_id?: string; note?: string };
  try { body = await req.json(); } catch { return reply({ error: "Invalid request body." }, 400); }
  if (!body.asset_id) return reply({ error: "A gallery asset ID is required." }, 400);
  const { data: asset, error: assetError } = await admin.from("pastor_gallery_assets").select("*").eq("id", body.asset_id).maybeSingle();
  if (assetError || !asset) return reply({ error: "Gallery submission not found." }, 404);
  if (asset.status !== "pending") return reply({ error: "This photo has already been reviewed." }, 409);
  const { data: source, error: downloadError } = await admin.storage.from("pastor-portal-private").download(asset.storage_path);
  if (downloadError || !source) return reply({ error: "The private photo could not be retrieved." }, 500);
  const ext = (asset.storage_path.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
  const publicPath = `portal/${asset.submission_id}/${asset.id}.${ext || "jpg"}`;
  const { error: uploadError } = await admin.storage.from("pastor-photos").upload(publicPath, source, { contentType: source.type || "image/jpeg", upsert: true, cacheControl: "31536000" });
  if (uploadError) return reply({ error: "The approved photo could not be published." }, 500);
  const { data: positionRow } = await admin.from("pastor_submission_photos").select("position").eq("submission_id", asset.submission_id).order("position", { ascending: false }).limit(1).maybeSingle();
  const position = (positionRow?.position ?? -1) + 1;
  const { error: photoError } = await admin.from("pastor_submission_photos").insert({ submission_id: asset.submission_id, storage_path: publicPath, position });
  if (photoError) {
    await admin.storage.from("pastor-photos").remove([publicPath]);
    return reply({ error: "The public profile photo record could not be saved." }, 500);
  }
  const { error: updateError } = await admin.from("pastor_gallery_assets").update({ status: "approved", public_storage_path: publicPath, reviewer_note: String(body.note || "").slice(0, 2000), reviewed_by: userId, reviewed_at: new Date().toISOString() }).eq("id", asset.id).eq("status", "pending");
  if (updateError) {
    await admin.from("pastor_submission_photos").delete().eq("submission_id", asset.submission_id).eq("storage_path", publicPath);
    await admin.storage.from("pastor-photos").remove([publicPath]);
    return reply({ error: "The gallery review status could not be saved." }, 500);
  }
  await admin.from("pastor_notifications").insert({ submission_id: asset.submission_id, title: "Gallery photo approved", message: "Your photo has been approved and added to your public pastor profile.", category: "profile" });
  await admin.from("pastor_admin_audit").insert({ actor_user_id: userId, submission_id: asset.submission_id, entity_type: "gallery_asset", entity_id: asset.id, action: "approved_and_published", note: String(body.note || "").slice(0, 2000) });
  return reply({ ok: true, status: "approved", public_path: publicPath });
});
