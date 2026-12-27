// Pathletics notifications: takes what the database queued and sends it to the phones.
// The database calls this with a secret header (x-push-hook); the app never does.
// One file with no imports, so it can be pasted into the Supabase dashboard as it is.
// "Verify JWT" must be off (supabase/config.toml): the hook is what lets a caller in.
// Nothing here logs an address, a key or a name: only counts and status codes.

type Bytes = Uint8Array<ArrayBuffer>;
type Device = { endpoint: string; p256dh: string; auth: string };
type Item = { title: string; body: string; tag: string; path: string; devices: Device[] };
type Claim = { public: string | null; private: JsonWebKey | null; items: Item[] };
type Keys = { public: string; private: JsonWebKey };
type Deps = {
  env?: (name: string) => string | undefined;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
};

const SUBJECT = 'https://keli69420.github.io/pathletics/';
const utf8 = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;

export function b64u(data: ArrayBuffer | Uint8Array): string {
  let s = '';
  for (const byte of new Uint8Array(data)) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64u(text: string): Bytes {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}

function join(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function hkdf(salt: Bytes, secret: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// RFC 8291 (aes128gcm): only the phone that made p256dh and auth can read the result.
// salt and serverKeys are fresh for every message; the tests pass their own.
export async function encrypt(
  plain: Uint8Array, p256dh: string, auth: string,
  fixed: { salt?: Bytes; serverKeys?: { privateKey: CryptoKey; publicKey: CryptoKey } } = {},
): Promise<Bytes> {
  const phone = unb64u(p256dh);
  const salt = fixed.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const mine = fixed.serverKeys ?? await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']) as CryptoKeyPair;
  const minePublic = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey));
  const theirs = await crypto.subtle.importKey('raw', phone, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, mine.privateKey, 256));
  const ikm = await hkdf(unb64u(auth), shared, join(utf8('WebPush: info\0'), phone, minePublic), 32);
  const cek = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // The 2 marks the last (and only) record.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, join(plain, new Uint8Array([2]))));
  const head = new Uint8Array(21);
  head.set(salt, 0);
  new DataView(head.buffer).setUint32(16, 4096);
  head[20] = minePublic.length;
  return join(head, minePublic, sealed);
}

export async function makeKeys(): Promise<Keys> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  return {
    public: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)),
    private: await crypto.subtle.exportKey('jwk', pair.privateKey),
  };
}

// RFC 8292 (VAPID): tells the push service who is sending. Good for one service (the address's origin).
export async function vapid(endpoint: string, keys: Keys, now = Date.now()): Promise<string> {
  const part = (o: unknown) => b64u(utf8(JSON.stringify(o)));
  const unsigned = part({ typ: 'JWT', alg: 'ES256' }) + '.' +
    part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: SUBJECT });
  const key = await crypto.subtle.importKey('jwk', keys.private, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(unsigned));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${keys.public}`;
}

// The Topic header lets a newer message replace an unsent one: at most 32 base64url characters, and a
// length base64 can have (Apple refuses the others). A tag that doesn't fit is replaced by its hash.
export async function topicFor(tag: string): Promise<string> {
  if (/^[A-Za-z0-9_-]{1,32}$/.test(tag) && tag.length % 4 !== 1) return tag;
  return b64u(await crypto.subtle.digest('SHA-256', utf8(tag))).slice(0, 32);
}

// Send every item to every phone, 10 at a time. One phone failing never stops the others.
export async function send(items: Item[], keys: Keys, deps: Deps = {}): Promise<{ sent: number; failed: number; gone: string[] }> {
  const get = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(done => setTimeout(done, ms)));
  const log = deps.log ?? ((line: string) => console.log(line));
  const tokens = new Map<string, Promise<string>>(); // one signature per push service per run
  const jobs = items.flatMap(item => item.devices.map(device => ({ item, device })));
  const result = { sent: 0, failed: 0, gone: [] as string[] };

  async function one({ item, device }: { item: Item; device: Device }) {
    const origin = new URL(device.endpoint).origin;
    let token = tokens.get(origin);
    if (!token) tokens.set(origin, token = vapid(device.endpoint, keys));
    const payload = utf8(JSON.stringify({ title: item.title, body: item.body, tag: item.tag, path: item.path }));
    const body = await encrypt(payload, device.p256dh, device.auth);
    const headers = {
      Authorization: await token, TTL: '86400', Urgency: 'high', Topic: await topicFor(item.tag),
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
    };
    for (let attempt = 1; ; attempt++) {
      let status = 0;
      let reason = '';
      try {
        // A redirect is never followed: the address was checked, where it points to was not.
        const res = await get(device.endpoint, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(8000) });
        status = res.status;
        const text = await res.text().catch(() => '');
        if (status >= 200 && status < 300) { result.sent++; return; }
        try { // Apple says why in "reason", a single word.
          const r = JSON.parse(text).reason;
          if (typeof r === 'string' && /^[A-Za-z]{1,64}$/.test(r)) reason = ' ' + r;
        } catch { /* no reason given */ }
      } catch { /* no answer: status stays 0. The error text holds the address, so it isn't logged. */ }
      if (status === 404 || status === 410) { result.gone.push(device.endpoint); return; }
      if (attempt === 1 && (status === 0 || status === 429 || status >= 500)) { await sleep(1000); continue; }
      log(`push: not sent, status ${status}${reason}`);
      result.failed++;
      return;
    }
  }

  let next = 0;
  await Promise.all(Array.from({ length: Math.min(10, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      try { await one(job); } catch { result.failed++; log('push: not sent, bad device'); }
    }
  }));
  return result;
}

export function makeHandler(deps: Deps = {}) {
  const env = deps.env ?? ((name: string) => (globalThis as any).Deno?.env.get(name));
  const get = deps.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const log = deps.log ?? ((line: string) => console.log(line));

  // The project's server key: the new kind goes in `apikey` only, the old kind in both.
  function serverHeaders(): Record<string, string> {
    const secrets = env('SUPABASE_SECRET_KEYS');
    if (secrets) {
      const all = JSON.parse(secrets);
      return { apikey: all.default ?? Object.values(all)[0] as string };
    }
    const key = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    return { apikey: key, Authorization: `Bearer ${key}` };
  }

  async function rpc(name: string, args: unknown): Promise<any> {
    const res = await get(`${env('SUPABASE_URL')}/rest/v1/rpc/${name}`, {
      method: 'POST', headers: { ...serverHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(args),
    });
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) throw Object.assign(new Error(name), { status: res.status, code: data?.code });
    return data;
  }

  async function run(hook: string): Promise<Response> {
    try {
      let claim: Claim = await rpc('push_claim', { p_hook: hook });
      if (!claim.public || !claim.private) {
        // First run. Someone else may be making a pair too, so use whatever got stored.
        const made = await makeKeys();
        await rpc('push_keys', { p_hook: hook, p_public: made.public, p_private: made.private });
        const again: Claim = await rpc('push_claim', { p_hook: hook });
        claim = { ...again, items: [...claim.items, ...again.items] };
        if (!claim.public || !claim.private) throw new Error('no keys');
        log('push: keys ready');
      }
      const { sent, failed, gone } = await send(claim.items, { public: claim.public!, private: claim.private! }, deps);
      if (gone.length) {
        await rpc('push_gone', { p_hook: hook, p_endpoints: gone }).catch(e => log(`push: push_gone failed, status ${e.status ?? 0}`));
      }
      log(`push: sent ${sent}, failed ${failed}, gone ${gone.length}`);
      return Response.json({ sent, failed, gone: gone.length });
    } catch (e: any) {
      if (e?.code === '42501') return new Response(null, { status: 401 });
      log(`push: stopped, status ${e?.status ?? 0}`);
      return new Response(null, { status: 500 });
    }
  }

  return async function handler(req: Request): Promise<Response> {
    if (req.method !== 'POST') return new Response(null, { status: 405 });
    const hook = req.headers.get('x-push-hook');
    if (!hook) return new Response(null, { status: 401 });
    const work = run(hook);
    // The database stops listening after 5 seconds; this keeps the sending going.
    (globalThis as any).EdgeRuntime?.waitUntil?.(work);
    return await work;
  };
}

export const handler = makeHandler();

if ((globalThis as any).Deno?.serve) (globalThis as any).Deno.serve(handler);
