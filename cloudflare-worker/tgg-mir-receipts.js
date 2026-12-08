// tgg-mir-receipts — Cloudflare Worker
// Receives a receipt photo/PDF from the TGG MIR rebate form and saves it to a
// dedicated Google Drive folder using the same service account as fp-drive-worker.
//
// Settings > Variables and Secrets (on this worker):
//   SERVICE_ACCOUNT_EMAIL  (text)   same value as fp-drive-worker
//   SERVICE_ACCOUNT_KEY    (secret) same value as fp-drive-worker
//   DRIVE_FOLDER_ID        (text)   ID of the new "TGG MIR Receipts" Drive folder
//   ALLOWED_ORIGIN         (text, optional) defaults to https://laurentcutier.github.io

const DEFAULT_ORIGIN = "https://laurentcutier.github.io";
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/heic", "image/heif", "application/pdf"];

export default {
  async fetch(request, env) {
    const allowed = env.ALLOWED_ORIGIN || DEFAULT_ORIGIN;
    const origin = request.headers.get("Origin") || "";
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

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    if (origin !== allowed) return json({ error: "Origin not allowed" }, 403);

    try {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!file || typeof file === "string") return json({ error: "No file provided" }, 400);
      if (file.size > MAX_BYTES) return json({ error: "File too large (max 10 MB)" }, 413);
      if (file.type && !ALLOWED_TYPES.includes(file.type)) {
        return json({ error: "Unsupported file type" }, 415);
      }

      const rawName = String(formData.get("fileName") || file.name || "receipt");
      const fileName = rawName.replace(/[^\w.\- ]+/g, "_").slice(0, 120);

      const token = await getAccessToken(env.SERVICE_ACCOUNT_EMAIL, env.SERVICE_ACCOUNT_KEY);
      const url = await uploadToDrive(file, fileName, env.DRIVE_FOLDER_ID, token);
      return json({ url });
    } catch (err) {
      return json({ error: err.message }, 500);
    }
  },
};

const b64url = (str) => btoa(str).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

async function getAccessToken(email, privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: email,
    scope: "https://www.googleapis.com/auth/drive.file",
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const keyData = privateKey
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s/g, "");
  const binaryKey = Uint8Array.from(atob(keyData), (c) => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    binaryKey.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const jwt = `${signingInput}.${b64url(String.fromCharCode(...new Uint8Array(signature)))}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });
  const data = await res.json();
  if (!data.access_token) throw new Error("Google auth failed");
  return data.access_token;
}

async function uploadToDrive(file, fileName, folderId, token) {
  const boundary = "tggmir" + crypto.randomUUID().replace(/-/g, "");
  const enc = new TextEncoder();
  const metadata = JSON.stringify({ name: fileName, parents: [folderId] });
  const head = enc.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: ${file.type || "application/octet-stream"}\r\n\r\n`
  );
  const media = new Uint8Array(await file.arrayBuffer());
  const tail = enc.encode(`\r\n--${boundary}--`);
  const body = new Uint8Array(head.length + media.length + tail.length);
  body.set(head, 0);
  body.set(media, head.length);
  body.set(tail, head.length + media.length);

  const res = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  const data = await res.json();
  if (!data.id) throw new Error("Drive upload failed: " + (data.error && data.error.message || res.status));
  // Receipts stay private: only people with access to the Drive folder can open the link.
  return `https://drive.google.com/file/d/${data.id}/view`;
}
