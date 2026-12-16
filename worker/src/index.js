// Reminder push server for the peptide guide.
// Stores only: the device's push endpoint, its time zone, and reminder times/days.
// Product names never leave the phone; the service worker fills them in locally.

const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /\.push\.apple\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/,
];
const MAX_SUBS = 5000;
const MAX_REMINDERS = 50;
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const enc = (s) => new TextEncoder().encode(s);
const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function idOf(endpoint) {
  return b64u(await crypto.subtle.digest('SHA-256', enc(endpoint))).slice(0, 32);
}

// Wall-clock parts of `date` in time zone `tz`.
export function localParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, dow: DOW[p.weekday] };
}

// r = { t: "HH:MM", d: [weekdays 0-6], s: "YYYY-MM-DD", e: "YYYY-MM-DD" | null }
export function isDue(r, lp) {
  return r.t === lp.hm && r.d.includes(lp.dow) && lp.ymd >= r.s && (!r.e || lp.ymd <= r.e);
}

function validEndpoint(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch { return false; }
}
function validTz(tz) {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return typeof tz === 'string' && tz.length < 64; } catch { return false; }
}
const DATE = /^\d{4}-\d\d-\d\d$/;
function cleanReminders(list) {
  if (!Array.isArray(list) || list.length > MAX_REMINDERS) return null;
  const out = [];
  for (const r of list) {
    if (!r || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.t) || !DATE.test(r.s)) return null;
    if (!Array.isArray(r.d) || !r.d.length || r.d.some((x) => !Number.isInteger(x) || x < 0 || x > 6)) return null;
    if (r.e != null && !DATE.test(r.e)) return null;
    out.push({ t: r.t, d: [...new Set(r.d)], s: r.s, e: r.e || null });
  }
  return out;
}

async function vapidAuth(endpoint, env, cache) {
  const aud = new URL(endpoint).origin;
  if (cache[aud]) return cache[aud];
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc(`${head}.${body}`));
  return (cache[aud] = `vapid t=${head}.${body}.${b64u(sig)}, k=${env.VAPID_PUBLIC}`);
}

// Sends an empty push (a "tickle"); returns the push service's HTTP status.
async function sendPush(endpoint, env, cache = {}) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidAuth(endpoint, env, cache), TTL: '3600', Urgency: 'high' },
  });
  return res.status;
}

const loadSubs = async (env) => (await env.SUBS.get('subs', 'json')) || {};
const saveSubs = (env, subs) => env.SUBS.put('subs', JSON.stringify(subs));

function corsHeaders(req, env) {
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim());
  const origin = req.headers.get('Origin') || '';
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

export default {
  async fetch(req, env) {
    const cors = corsHeaders(req, env);
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const path = new URL(req.url).pathname;
    if (req.method !== 'POST') return json({ ok: true, service: 'peptide-reminders' });

    let body;
    try {
      const text = await req.text();
      if (text.length > 20000) return json({ error: 'too large' }, 413);
      body = JSON.parse(text);
    } catch { return json({ error: 'bad json' }, 400); }
    if (!validEndpoint(body.endpoint)) return json({ error: 'bad endpoint' }, 400);
    const id = await idOf(body.endpoint);

    if (path === '/sync') {
      const reminders = cleanReminders(body.reminders);
      if (!reminders || !validTz(body.tz)) return json({ error: 'bad reminders' }, 400);
      const subs = await loadSubs(env);
      if (reminders.length) {
        if (!subs[id] && Object.keys(subs).length >= MAX_SUBS) return json({ error: 'full' }, 503);
        subs[id] = { endpoint: body.endpoint, tz: body.tz, r: reminders };
      } else delete subs[id];
      await saveSubs(env, subs);
      return json({ ok: true, count: reminders.length });
    }

    if (path === '/test') {
      // Only devices that already registered reminders can ask for a test push.
      const subs = await loadSubs(env);
      if (!subs[id]) return json({ error: 'unknown device' }, 404);
      const status = await sendPush(body.endpoint, env);
      return json({ ok: status >= 200 && status < 300, status });
    }
    return json({ error: 'not found' }, 404);
  },

  async scheduled(event, env, ctx) {
    const now = new Date(event.scheduledTime);
    const subs = await loadSubs(env);
    const tzCache = {}, jwtCache = {};
    const due = [];
    for (const [id, s] of Object.entries(subs)) {
      const lp = (tzCache[s.tz] ||= localParts(now, s.tz));
      if (s.r.some((r) => isDue(r, lp))) due.push([id, s.endpoint]);
    }
    if (!due.length) return;
    const gone = [];
    await Promise.all(due.map(async ([id, endpoint]) => {
      try {
        const status = await sendPush(endpoint, env, jwtCache);
        if (status === 404 || status === 410) gone.push(id);
      } catch (e) { console.log('push failed', e.message); }
    }));
    if (gone.length) {
      const fresh = await loadSubs(env);
      gone.forEach((id) => delete fresh[id]);
      await saveSubs(env, fresh);
    }
  },
};
