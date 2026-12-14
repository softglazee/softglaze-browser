'use strict';
// Owner access to the Social Publisher connect relay (docs/SOCIAL-CONNECT.md, "Owner access").
// The source owner's machine holds an Ed25519-signed certificate (the app's owner.cert, src/main/ownerCert.js in the
// app) bound to its machine hash. The owner build has no tenant config and no registered install, so the app sends
//   { ownerCert, machineHash }   instead of   { tenantId, installId, installSecret }
// and this module checks that the certificate was signed with the owner key and names this machine. Nothing else is
// skipped: state, the PKCE verifier and the single-use handoff are still enforced by relay.js.
//
// Limits of the proof: machineHash is supplied by the client, so a copy of owner.cert plus the owner's machine hash
// would pass here, exactly as it would pass the app's own owner exemption. The certificate is as strong as that
// exemption and no stronger; keep owner.cert private, and rotate OWNER_CERT_PUBLIC_KEY if it ever leaks.
const crypto = require('node:crypto');
const { liveEnv } = require('../env');

// Same key as OWNER_PUBLIC_KEY_PEM in the app's src/main/ownerCert.js (the private half never ships).
const DEFAULT_OWNER_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAttNJLz4QS4sIf94t+4oS4yD1/w2AHyBY8ezgKWCZhKU=
-----END PUBLIC KEY-----`;

const INSTALL_PREFIX = 'owner:';
const MACHINE_RE = /^[A-Za-z0-9_-]{16,128}$/;

const ownerPublicKeyPem = () => {
  const v = liveEnv('OWNER_CERT_PUBLIC_KEY');
  return v ? String(v).replace(/\\n/g, '\n').trim() : DEFAULT_OWNER_PUBLIC_KEY_PEM;
};

// The exact signed bytes: fixed key order, the four certificate fields (same as the app's certPayload).
function certPayload(cert) {
  return Buffer.from(JSON.stringify({
    v: 1,
    machineId: String(cert.machineId),
    issuedAt: String(cert.issuedAt),
    note: String(cert.note == null ? '' : cert.note)
  }), 'utf8');
}

// -> { ok: true, machineHash } | { ok: false, reason }
function verifyOwnerCert(cert, machineHash, publicKeyPem = ownerPublicKeyPem()) {
  if (!cert || typeof cert !== 'object' || Array.isArray(cert)) return { ok: false, reason: 'missing' };
  if (cert.v !== 1) return { ok: false, reason: 'bad-version' };
  if (typeof machineHash !== 'string' || !MACHINE_RE.test(machineHash)) return { ok: false, reason: 'bad-machine' };
  if (typeof cert.machineId !== 'string' || cert.machineId !== machineHash) return { ok: false, reason: 'wrong-machine' };
  if (typeof cert.sig !== 'string' || !cert.sig || cert.sig.length > 200 || typeof cert.issuedAt !== 'string') return { ok: false, reason: 'bad-signature' };
  let ok = false;
  try { ok = crypto.verify(null, certPayload(cert), crypto.createPublicKey(publicKeyPem), Buffer.from(cert.sig, 'base64')); } catch (_) { ok = false; }
  return ok ? { ok: true, machineHash } : { ok: false, reason: 'bad-signature' };
}

// The tenant owner requests belong to: OWNER_TENANT_ID, else ACCOUNT_TENANT_ID, else the only active tenant. null if undecidable.
async function ownerTenant(db) {
  const id = liveEnv('OWNER_TENANT_ID') || liveEnv('ACCOUNT_TENANT_ID');
  if (id) {
    const t = await db.tenant.findUnique({ where: { id: String(id).trim() } });
    return t && t.status === 'active' ? t : null;
  }
  const list = await db.tenant.findMany({ where: { status: 'active' }, take: 2 });
  return list.length === 1 ? list[0] : null;
}

// Request body -> { tenant, install: { id }, owner: true }, or { error: { status, error, message } }, or null when the
// request does not use the owner path (no ownerCert).
async function ownerContext(db, body) {
  const b = body || {};
  if (b.ownerCert === undefined || b.ownerCert === null) return null;
  const v = verifyOwnerCert(b.ownerCert, b.machineHash);
  if (!v.ok) return { error: { status: 403, error: 'owner_cert_invalid', message: 'The owner certificate was not accepted.' } };
  const tenant = await ownerTenant(db);
  if (!tenant) return { error: { status: 503, error: 'owner_tenant_not_configured', message: 'The owner tenant is not set on the server (OWNER_TENANT_ID).' } };
  return { tenant, install: { id: `${INSTALL_PREFIX}${v.machineHash}` }, owner: true };
}

module.exports = { verifyOwnerCert, ownerContext, ownerTenant, ownerPublicKeyPem, DEFAULT_OWNER_PUBLIC_KEY_PEM, INSTALL_PREFIX };
