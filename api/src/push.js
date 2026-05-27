// Web Push send-side. Implementación VAPID + AES128GCM minimal (RFC 8030 / 8291).
// Funciona en Cloudflare Workers (usa WebCrypto).

function b64urlToBytes(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(str + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64Url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function concat(...arrs) {
  const total = arrs.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
}

async function importVapidKey(privateB64Url) {
  // VAPID private key es un raw 32 bytes EC P-256. Convertir a JWK.
  const pkcs8 = b64urlToBytes(privateB64Url);
  // Si es raw 32 bytes (formato común de web-push generate-vapid-keys), construir JWK manualmente
  // necesita la pública también. Para simplificar, importamos como pkcs8 si parece serlo,
  // si no, montamos JWK con d=private, x/y de la pública.
  return { raw: pkcs8 };
}

async function makeJwt(audience, vapidSubject, privKeyRaw, pubKeyRaw) {
  const header = { typ: 'JWT', alg: 'ES256' };
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const payload = { aud: audience, exp, sub: vapidSubject };
  const enc = (o) => bytesToB64Url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc(header) + '.' + enc(payload);

  // Construir JWK desde raw keys.
  const xy = pubKeyRaw.slice(1); // saltar 0x04
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: bytesToB64Url(xy.slice(0, 32)),
    y: bytesToB64Url(xy.slice(32, 64)),
    d: bytesToB64Url(privKeyRaw),
    ext: true,
  };
  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned)),
  );
  return unsigned + '.' + bytesToB64Url(sig);
}

async function hkdf(salt, ikm, info, length) {
  const baseKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'HKDF', salt, info, hash: 'SHA-256' },
      baseKey,
      length * 8,
    ),
  );
}

// Implementa el cifrado aes128gcm payload encryption (RFC 8291).
async function encryptPayload(payload, p256dh, auth) {
  // Generar par efímero
  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const ephemeralPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));

  // Importar la clave pública del cliente
  const clientPubKey = await crypto.subtle.importKey(
    'raw',
    p256dh,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    [],
  );

  // ECDH shared secret
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: clientPubKey }, ephemeral.privateKey, 256),
  );

  // PRK_key = HKDF(auth, ecdhSecret, "WebPush: info\0" + ua_public + as_public, 32)
  const keyInfo = concat(
    new TextEncoder().encode('WebPush: info\0'),
    p256dh,
    ephemeralPubRaw,
  );
  const prkKey = await hkdf(auth, ecdhSecret, keyInfo, 32);

  // Salt aleatorio
  const salt = crypto.getRandomValues(new Uint8Array(16));

  // CEK = HKDF(salt, PRK_key, "Content-Encoding: aes128gcm\0", 16)
  const cek = await hkdf(salt, prkKey, new TextEncoder().encode('Content-Encoding: aes128gcm\0'), 16);
  // Nonce = HKDF(salt, PRK_key, "Content-Encoding: nonce\0", 12)
  const nonce = await hkdf(salt, prkKey, new TextEncoder().encode('Content-Encoding: nonce\0'), 12);

  // Padding: 0x02 al final del payload (último record)
  const padded = concat(payload, new Uint8Array([0x02]));

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, padded),
  );

  // Header binario: salt(16) || rs(4 BE = 4096) || idlen(1) || keyid (= as_public 65 bytes)
  const rs = new Uint8Array([0, 0, 0x10, 0]); // 4096
  const header = concat(salt, rs, new Uint8Array([ephemeralPubRaw.length]), ephemeralPubRaw);
  return concat(header, ciphertext);
}

export async function sendWebPush(env, subscription, payloadObj) {
  const endpoint = subscription.endpoint;
  const url = new URL(endpoint);
  const audience = url.origin;

  const privRaw = b64urlToBytes(env.VAPID_PRIVATE_KEY);
  const pubRaw = b64urlToBytes(env.VAPID_PUBLIC_KEY);

  const jwt = await makeJwt(audience, env.VAPID_SUBJECT, privRaw, pubRaw);

  const p256dh = b64urlToBytes(subscription.keys.p256dh);
  const auth = b64urlToBytes(subscription.keys.auth);

  const payload = new TextEncoder().encode(JSON.stringify(payloadObj));
  const encrypted = await encryptPayload(payload, p256dh, auth);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
      Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`,
    },
    body: encrypted,
  });
  if (!res.ok && res.status !== 201) {
    const txt = await res.text().catch(() => '');
    throw new Error(`push ${res.status}: ${txt}`);
  }
  return res.status;
}
