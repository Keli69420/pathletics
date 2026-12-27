import { test } from 'node:test';
import assert from 'node:assert/strict';
import { b64u, unb64u, encrypt, makeKeys, vapid, topicFor, send, makeHandler } from '../supabase/functions/push/index.ts';

const EC = { name: 'ECDH', namedCurve: 'P-256' };
const text = bytes => new TextDecoder().decode(bytes);
const utf8 = s => new TextEncoder().encode(s);
const cat = (...p) => new Uint8Array(Buffer.concat(p));

async function ecdhPrivate(publicKey, d) {
  const raw = unb64u(publicKey);
  return crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: b64u(raw.slice(1, 33)), y: b64u(raw.slice(33)), d }, EC, false, ['deriveBits']);
}

async function phone() {
  const pair = await crypto.subtle.generateKey(EC, true, ['deriveBits']);
  return {
    privateKey: pair.privateKey,
    p256dh: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)),
    auth: b64u(crypto.getRandomValues(new Uint8Array(16))),
  };
}

// The receiving side of RFC 8291, written out separately from the sender.
async function decrypt(body, p) {
  const salt = body.slice(0, 16), len = body[20], theirs = body.slice(21, 21 + len);
  const key = await crypto.subtle.importKey('raw', theirs, EC, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: key }, p.privateKey, 256);
  const hkdf = async (s, ikm, info, n) => new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: s, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
  const ikm = await hkdf(unb64u(p.auth), shared, cat(utf8('WebPush: info\0'), unb64u(p.p256dh), theirs), 32);
  const cek = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16);
  const iv = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aes, body.slice(21 + len)));
  assert.equal(plain.at(-1), 2);
  return text(plain.slice(0, -1));
}

test('the RFC 8291 example, byte for byte', async () => {
  const asPublic = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const uaPublic = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
  const serverKeys = {
    privateKey: await ecdhPrivate(asPublic, 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
    publicKey: await crypto.subtle.importKey('raw', unb64u(asPublic), EC, true, []),
  };
  const out = await encrypt(utf8('When I grow up, I want to be a watermelon'), uaPublic, 'BTBZMqHH6r4Tts7J_aSIgg',
    { salt: unb64u('DGv6ra1nlYgDCS1FRnbzlw'), serverKeys });
  assert.equal(b64u(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  const receiver = { privateKey: await ecdhPrivate(uaPublic, 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94'), p256dh: uaPublic, auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  assert.equal(await decrypt(out, receiver), 'When I grow up, I want to be a watermelon');
});

test('a fresh message can be read by its phone, and differs every time', async () => {
  const p = await phone();
  const a = await encrypt(utf8('héllo 👋'), p.p256dh, p.auth), b = await encrypt(utf8('héllo 👋'), p.p256dh, p.auth);
  assert.notEqual(b64u(a), b64u(b));
  assert.equal(await decrypt(a, p), 'héllo 👋');
});

async function checkVapid(header, keys, origin) {
  const [, t, k] = header.match(/^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/);
  assert.equal(k, keys.public);
  const [h, c, s] = t.split('.');
  assert.deepEqual(JSON.parse(text(unb64u(h))), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(text(unb64u(c)));
  assert.equal(claims.aud, origin);
  assert.equal(claims.sub, 'https://keli69420.github.io/pathletics/');
  assert.ok(Math.abs(claims.exp - Date.now() / 1000 - 12 * 3600) < 60);
  const pub = await crypto.subtle.importKey('raw', unb64u(k), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, unb64u(s), utf8(`${h}.${c}`)));
}

test('the VAPID signature verifies and names the service', async () => {
  const keys = await makeKeys();
  assert.equal(keys.public.length, 87);
  await checkVapid(await vapid('https://web.push.apple.com/abc/def?x=1', keys), keys, 'https://web.push.apple.com');
  await checkVapid(await vapid('https://fcm.googleapis.com/fcm/send/abc', keys), keys, 'https://fcm.googleapis.com');
});

test('topics: kept when they fit, hashed when not', async () => {
  assert.equal(await topicFor('note'), 'note');
  assert.equal(await topicFor('plan'), 'plan');
  const long = 'note-7e570000-0000-4000-8000-0000000000d2';
  for (const tag of [long, 'a b', 'abcde']) {
    const t = await topicFor(tag);
    assert.match(t, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(await topicFor(tag), t);
  }
  assert.notEqual(await topicFor(long), await topicFor(long.replace('d2', 'd3')));
});

// A pretend database and push services.
async function world({ keys, items, answers = {}, hook = 'right-hook', env = {} } = {}) {
  const w = { calls: [], pushes: [], lines: [], stored: keys ?? null, items: items ?? [], gone: [], sleeps: 0 };
  const vars = { SUPABASE_URL: 'http://db', SUPABASE_SERVICE_ROLE_KEY: 'service-secret', ...env };
  w.handler = makeHandler({
    env: name => vars[name],
    sleep: async () => { w.sleeps++; },
    log: line => w.lines.push(line),
    fetch: async (url, init) => {
      if (url.startsWith('http://db/rest/v1/rpc/')) {
        const name = url.split('/rpc/')[1], args = JSON.parse(init.body);
        w.calls.push({ name, args, headers: init.headers });
        if (args.p_hook !== hook) return Response.json({ code: '42501', message: 'not allowed' }, { status: 403 });
        if (name === 'push_claim') {
          const list = w.items; w.items = [];
          return Response.json({ public: w.stored?.public ?? null, private: w.stored?.private ?? null, items: list });
        }
        if (name === 'push_keys') w.stored ??= { public: args.p_public, private: args.p_private };
        if (name === 'push_gone') w.gone.push(...args.p_endpoints);
        return new Response(null, { status: 204 });
      }
      w.pushes.push({ url, init });
      const next = (answers[url] ?? []).shift() ?? 201;
      if (next === 'down') throw new TypeError('could not reach ' + url);
      if (typeof next === 'object') return Response.json(next.body, { status: next.status });
      return new Response(null, { status: next });
    },
  });
  w.post = (h = 'right-hook', method = 'POST') => w.handler(new Request('http://fn/push', {
    method, headers: h === null ? {} : { 'x-push-hook': h }, body: method === 'POST' ? '{}' : undefined,
  }));
  return w;
}

const line = devices => ({ title: 'Coach commented', body: 'Pull', tag: 'note', path: 'home', devices });
async function device(name, host = 'web.push.apple.com') {
  const p = await phone();
  return { ...p, endpoint: `https://${host}/secret-${name}` };
}
const sub = d => ({ endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth });

test('only POST with a hook, and the wrong hook gets nothing back', async () => {
  const w = await world();
  assert.equal((await w.post(null)).status, 401);
  assert.equal((await w.post('right-hook', 'GET')).status, 405);
  assert.equal(w.calls.length, 0);
  const res = await w.post('wrong');
  assert.equal(res.status, 401);
  assert.equal(await res.text(), '');
  assert.deepEqual(w.calls.map(c => c.name), ['push_claim']);
});

test('the old server key goes in both headers, the new one only in apikey', async () => {
  const keys = await makeKeys();
  const old = await world({ keys });
  await old.post();
  assert.equal(old.calls[0].headers.apikey, 'service-secret');
  assert.equal(old.calls[0].headers.Authorization, 'Bearer service-secret');
  for (const [secrets, want] of [['{"other":"o","default":"d"}', 'd'], ['{"mine":"m"}', 'm']]) {
    const w = await world({ keys, env: { SUPABASE_SECRET_KEYS: secrets } });
    await w.post();
    assert.equal(w.calls[0].headers.apikey, want);
    assert.equal(w.calls[0].headers.Authorization, undefined);
  }
});

test('the first run makes the key pair, keeps the lines already taken and sends them', async () => {
  const d = await device('a');
  const w = await world({ items: [line([sub(d)])] });
  const res = await w.post();
  assert.deepEqual(await res.json(), { sent: 1, failed: 0, gone: 0 });
  assert.deepEqual(w.calls.map(c => c.name), ['push_claim', 'push_keys', 'push_claim']);
  const { url, init } = w.pushes[0];
  assert.equal(url, d.endpoint);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers.TTL, '86400');
  assert.equal(init.headers.Urgency, 'high');
  assert.equal(init.headers.Topic, 'note');
  assert.equal(init.headers['Content-Encoding'], 'aes128gcm');
  await checkVapid(init.headers.Authorization, w.stored, 'https://web.push.apple.com');
  assert.deepEqual(JSON.parse(await decrypt(init.body, d)), { title: 'Coach commented', body: 'Pull', tag: 'note', path: 'home' });
});

test('one signature per service per run', async () => {
  const keys = await makeKeys();
  const a = await device('a'), b = await device('b'), c = await device('c', 'fcm.googleapis.com');
  const w = await world({ keys, items: [line([sub(a), sub(b), sub(c)])] });
  await w.post();
  const auth = url => w.pushes.find(p => p.url === url).init.headers.Authorization;
  assert.equal(auth(a.endpoint), auth(b.endpoint));
  await checkVapid(auth(a.endpoint), keys, 'https://web.push.apple.com');
  await checkVapid(auth(c.endpoint), keys, 'https://fcm.googleapis.com');
});

test('gone phones are reported, busy ones tried again, and one failure stops nothing', async () => {
  const keys = await makeKeys();
  const names = ['ok', 'gone', 'missing', 'busy', 'down', 'dead', 'bad', 'moved', 'broken'];
  const all = Object.fromEntries(await Promise.all(names.map(async n => [n, await device(n)])));
  all.broken.p256dh = 'A'.repeat(87); // not a point on the curve
  const answers = {
    [all.gone.endpoint]: [410], [all.missing.endpoint]: [404], [all.busy.endpoint]: [500, 201],
    [all.down.endpoint]: ['down', 429], [all.dead.endpoint]: ['down', 'down'],
    [all.bad.endpoint]: [{ status: 400, body: { reason: 'BadWebPushTopic' } }], [all.moved.endpoint]: [301],
  };
  const w = await world({ keys, answers, items: [line(names.map(n => sub(all[n])))] });
  const res = await w.post();
  assert.deepEqual(await res.json(), { sent: 2, failed: 5, gone: 2 });
  assert.deepEqual(w.gone.sort(), [all.gone.endpoint, all.missing.endpoint].sort());
  const tries = n => w.pushes.filter(p => p.url === all[n].endpoint).length;
  assert.deepEqual(names.map(tries), [1, 1, 1, 2, 2, 2, 1, 1, 0]);
  assert.equal(w.sleeps, 3);
  const logs = w.lines.join('\n');
  assert.match(logs, /status 400 BadWebPushTopic/);
  for (const secret of ['secret-', 'push.apple.com', 'service-secret', 'right-hook', keys.public, all.ok.p256dh, all.ok.auth, 'Coach', 'Pull']) {
    assert.ok(!logs.includes(secret), 'logged ' + secret);
  }
});

test('never more than 10 at once', async () => {
  const keys = await makeKeys();
  const devices = await Promise.all(Array.from({ length: 25 }, (_, i) => device(i)));
  let now = 0, most = 0;
  const result = await send([line(devices.map(sub))], keys, {
    fetch: async () => {
      most = Math.max(most, ++now);
      await new Promise(done => setTimeout(done, 5));
      now--;
      return new Response(null, { status: 201 });
    },
  });
  assert.equal(result.sent, 25);
  assert.equal(most, 10);
});
