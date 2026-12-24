// api/_lib/security.js
// Shared server-side helpers for the Vercel functions in /api.
// Files under api/_lib are not exposed as routes (Vercel ignores "_" folders).
// No extra npm dependencies: uses Node's built-in crypto and global fetch (Node 18+).
const crypto = require('crypto');

// ---------------------------------------------------------------------------
// Rate limiting (best effort, in-memory, per function instance).
// Serverless instances are recycled, so this only slows down bursts. For a
// durable limit use a shared store (e.g. Vercel KV / Upstash Redis) later.
// ---------------------------------------------------------------------------
const buckets = new Map();

function clientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
    return req.headers['x-real-ip'] || (req.socket && req.socket.remoteAddress) || 'unknown';
}

/**
 * Returns true if the request is allowed. `key` should identify the route.
 */
function rateLimit(req, res, key, limit, windowMs) {
    const now = Date.now();
    const id = `${key}:${clientIp(req)}`;
    let entry = buckets.get(id);
    if (!entry || now > entry.reset) {
        entry = { count: 0, reset: now + windowMs };
        buckets.set(id, entry);
    }
    entry.count += 1;
    if (buckets.size > 5000) {
        for (const [k, v] of buckets) if (now > v.reset) buckets.delete(k);
    }
    if (entry.count > limit) {
        res.setHeader('Retry-After', String(Math.ceil((entry.reset - now) / 1000)));
        res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
        return false;
    }
    return true;
}

// ---------------------------------------------------------------------------
// Firebase ID token verification (server side).
// Uses the Identity Toolkit "accounts:lookup" endpoint, which only succeeds for
// a valid, unexpired ID token issued for this Firebase project.
// Requires env FIREBASE_API_KEY (the public web API key of the project).
// ---------------------------------------------------------------------------
async function verifyFirebaseUser(req) {
    const header = req.headers.authorization || '';
    const match = /^Bearer\s+([A-Za-z0-9._-]{20,4096})$/.exec(header);
    if (!match) return null;
    const apiKey = process.env.FIREBASE_API_KEY;
    if (!apiKey) throw new Error('FIREBASE_API_KEY is not configured');

    const r = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken: match[1] })
        }
    );
    if (!r.ok) return null;
    const data = await r.json();
    const user = data && Array.isArray(data.users) ? data.users[0] : null;
    if (!user || !user.localId || user.disabled) return null;
    return { uid: user.localId, email: user.email || null };
}

// ---------------------------------------------------------------------------
// Firestore admin access over REST with a service account (no firebase-admin).
// Requires env FIREBASE_SERVICE_ACCOUNT = the service account JSON (one line).
// ---------------------------------------------------------------------------
let cachedToken = null;

function serviceAccount() {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not configured');
    const sa = JSON.parse(raw);
    if (!sa.client_email || !sa.private_key || !sa.project_id) {
        throw new Error('FIREBASE_SERVICE_ACCOUNT is incomplete');
    }
    sa.private_key = sa.private_key.replace(/\\n/g, '\n');
    return sa;
}

function b64url(input) {
    return Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function googleAccessToken(scopes) {
    const now = Math.floor(Date.now() / 1000);
    if (cachedToken && cachedToken.exp - 60 > now) return cachedToken.token;
    const sa = serviceAccount();
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({
        iss: sa.client_email,
        scope: scopes.join(' '),
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600
    }));
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    const signature = signer.sign(sa.private_key).toString('base64')
        .replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

    const r = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: `${header}.${claims}.${signature}`
        }).toString()
    });
    if (!r.ok) throw new Error('Could not obtain Google access token');
    const data = await r.json();
    cachedToken = { token: data.access_token, exp: now + (data.expires_in || 3600) };
    return cachedToken.token;
}

function firestoreBase() {
    const sa = serviceAccount();
    return `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents`;
}

/** Convert a flat JS object into Firestore REST "fields". */
function toFields(obj) {
    const fields = {};
    for (const [k, v] of Object.entries(obj)) {
        if (v instanceof Date) fields[k] = { timestampValue: v.toISOString() };
        else if (typeof v === 'number' && Number.isInteger(v)) fields[k] = { integerValue: String(v) };
        else if (typeof v === 'number') fields[k] = { doubleValue: v };
        else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
        else if (v === null) fields[k] = { nullValue: null };
        else fields[k] = { stringValue: String(v) };
    }
    return fields;
}

async function firestoreRequest(method, path, body) {
    const token = await googleAccessToken(['https://www.googleapis.com/auth/datastore']);
    const r = await fetch(`${firestoreBase()}/${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
    });
    return r;
}

/** Merge-update selected fields of a document (creates it if missing). */
async function firestoreMerge(docPath, data) {
    const mask = Object.keys(data).map(f => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
    const r = await firestoreRequest('PATCH', `${docPath}?${mask}`, { fields: toFields(data) });
    if (!r.ok) throw new Error(`Firestore update failed (${r.status})`);
}

/** Create a document only if it does not exist yet. Returns false if it already existed. */
async function firestoreCreate(collectionPath, docId, data) {
    const r = await firestoreRequest(
        'POST',
        `${collectionPath}?documentId=${encodeURIComponent(docId)}`,
        { fields: toFields(data) }
    );
    if (r.status === 409) return false;
    if (!r.ok) throw new Error(`Firestore create failed (${r.status})`);
    return true;
}

/** Read a document. Returns null if it does not exist. */
async function firestoreGet(docPath) {
    const r = await firestoreRequest('GET', docPath);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Firestore read failed (${r.status})`);
    return r.json();
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------
function safeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const ba = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
}

function jsonBody(req) {
    if (req.body && typeof req.body === 'object') return req.body;
    if (typeof req.body === 'string') {
        try { return JSON.parse(req.body); } catch (e) { return {}; }
    }
    return {};
}

module.exports = {
    rateLimit,
    verifyFirebaseUser,
    firestoreMerge,
    firestoreCreate,
    firestoreGet,
    safeEqualHex,
    jsonBody
};
