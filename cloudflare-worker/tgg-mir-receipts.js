// tgg-mir-receipts — Cloudflare Worker
// Stores receipt photos/PDFs from the TGG MIR rebate form in Cloudflare and
// serves them back at an unguessable link that goes to Formspree.
//
// Storage binding (Settings > Bindings) — add ONE of:
//   RECEIPTS_BUCKET  -> R2 bucket "tgg-mir-receipts"      (recommended, 10 GB free)
//   RECEIPTS_KV      -> KV namespace "tgg-mir-receipts"   (no card needed, 1 GB free)
//
// Optional variable: ALLOWED_ORIGIN (defaults to https://laurentcutier.github.io)
//
//   POST /            multipart form: file, fileName  -> { url }
//   GET  /r/<id>      returns the stored receipt

const DEFAULT_ORIGIN = "https://laurentcutier.github.io";
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB
const TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/pdf": "pdf",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const allowed = env.ALLOWED_ORIGIN || DEFAULT_ORIGIN;
    const cors = {
      "Access-Control-Allow-Origin": allowed,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), {
        status,
        headers: { "Content-Type": "application/json", ...cors },
      });

    try {
      if (request.method === "GET" && url.pathname.startsWith("/r/")) {
        return await serveReceipt(url.pathname.slice(3), env);
      }
      if (request.method === "OPTIONS") return new Response(null, { headers: cors });
      if (request.method !== "POST") return new Response("Not found", { status: 404 });
      if ((request.headers.get("Origin") || "") !== allowed) {
        return json({ error: "Origin not allowed" }, 403);
      }

      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") return json({ error: "No file provided" }, 400);
      if (file.size > MAX_BYTES) return json({ error: "File too large (max 10 MB)" }, 413);
      const type = file.type || "application/octet-stream";
      if (!TYPES[type]) return json({ error: "Unsupported file type" }, 415);

      const label = String(form.get("fileName") || "receipt")
        .replace(/\.[^.]*$/, "")
        .replace(/[^\w\-]+/g, "_")
        .slice(0, 80);
      // Random part makes the link unguessable; label keeps it readable in the dashboard.
      const id = `${label}_${crypto.randomUUID().replace(/-/g, "")}.${TYPES[type]}`;
      const data = await file.arrayBuffer();

      if (env.RECEIPTS_BUCKET) {
        await env.RECEIPTS_BUCKET.put(id, data, {
          httpMetadata: { contentType: type },
          customMetadata: { uploaded: new Date().toISOString() },
        });
      } else if (env.RECEIPTS_KV) {
        await env.RECEIPTS_KV.put(id, data, {
          metadata: { contentType: type, uploaded: new Date().toISOString() },
        });
      } else {
        return json({ error: "Storage not configured" }, 500);
      }

      return json({ url: `${url.origin}/r/${encodeURIComponent(id)}` });
    } catch (err) {
      return json({ error: err.message }, 500);
    }
  },
};

async function serveReceipt(rawId, env) {
  const id = decodeURIComponent(rawId);
  if (!/^[\w\-]+_[0-9a-f]{32}\.(jpg|png|heic|heif|pdf)$/.test(id)) {
    return new Response("Not found", { status: 404 });
  }
  let body = null;
  let contentType = "application/octet-stream";

  if (env.RECEIPTS_BUCKET) {
    const obj = await env.RECEIPTS_BUCKET.get(id);
    if (obj) {
      body = obj.body;
      contentType = (obj.httpMetadata && obj.httpMetadata.contentType) || contentType;
    }
  } else if (env.RECEIPTS_KV) {
    const { value, metadata } = await env.RECEIPTS_KV.getWithMetadata(id, "arrayBuffer");
    if (value) {
      body = value;
      contentType = (metadata && metadata.contentType) || contentType;
    }
  }
  if (!body) return new Response("Not found", { status: 404 });

  return new Response(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `inline; filename="${id}"`,
      "Cache-Control": "private, max-age=3600",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
