// probe-003-password-hashing.mjs
//
// Evidence for ADR-003 (identity: password hashing and sessions).
//
// What this probe is:    an OFFLINE script run once under the pinned Node runtime.
// What this probe is not: production code. The PHC encoder/decoder below is a
//                         reference used to test the encoding contract; the real
//                         implementation is written in M4 behind a PasswordHasher port.
//
// Run:    node docs/architecture/adr/evidence/probe-003-password-hashing.mjs
// Record: the output is stored in results/node-<version>-probe-003.out.txt
//
// Sync API note (ADR-003 item S-1): crypto.argon2Sync is used in this file ONLY
// (a) as a reference value and (b) to demonstrate event-loop blocking in PWD-08.
// Server runtime code MUST use the asynchronous API.
//
// Output contract: one line per assertion, "PROBE <id> PASS|FAIL - <description>".
// "OBSERVATION ..." lines are facts recorded for the ADR; they are not assertions
// and are not performance baselines.

import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';

const argon2Async = promisify(crypto.argon2);

// --- Parameters under test (OWASP Password Storage Cheat Sheet, Argon2id minimum) ---
const TARGET = Object.freeze({ memoryKib: 19456, passes: 2, parallelism: 1, tagLength: 32 });
const SALT_BYTES = 16;

// --- Decode bounds (denial-of-service protection when reading stored hashes) ---
const BOUNDS = Object.freeze({
  maxMemoryKib: 262144,
  maxPasses: 10,
  maxParallelism: 4,
  minSaltBytes: 8,
  maxSaltBytes: 64,
  minTagBytes: 16,
  maxTagBytes: 64,
  maxEncodedLength: 512,
});

let failures = 0;

function report(id, ok, description) {
  if (!ok) failures += 1;
  console.log(`PROBE ${id} ${ok ? 'PASS' : 'FAIL'} - ${description}`);
}

function observe(text) {
  console.log(`OBSERVATION ${text}`);
}

// --- Reference PHC encoder / decoder -------------------------------------------------

const b64 = (buf) => buf.toString('base64').replace(/=+$/u, '');

function fromB64(text) {
  if (!/^[A-Za-z0-9+/]+$/u.test(text)) return null;
  const buf = Buffer.from(text, 'base64');
  // Canonical check: rejects non-zero trailing bits and any other non-canonical form.
  return b64(buf) === text ? buf : null;
}

function encodePhc({ memoryKib, passes, parallelism }, salt, tag) {
  return `$argon2id$v=19$m=${memoryKib},t=${passes},p=${parallelism}$${b64(salt)}$${b64(tag)}`;
}

const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=([1-9]\d*),t=([1-9]\d*),p=([1-9]\d*)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/u;

/** Returns the parsed parameters, or null for anything malformed or out of bounds. Never throws. */
function decodePhc(encoded) {
  if (typeof encoded !== 'string' || encoded.length > BOUNDS.maxEncodedLength) return null;
  const match = PHC_PATTERN.exec(encoded);
  if (match === null) return null;
  const memoryKib = Number(match[1]);
  const passes = Number(match[2]);
  const parallelism = Number(match[3]);
  if (![memoryKib, passes, parallelism].every(Number.isSafeInteger)) return null;
  if (parallelism > BOUNDS.maxParallelism) return null;
  if (passes > BOUNDS.maxPasses) return null;
  if (memoryKib > BOUNDS.maxMemoryKib || memoryKib < 8 * parallelism) return null;
  const salt = fromB64(match[4]);
  const tag = fromB64(match[5]);
  if (salt === null || tag === null) return null;
  if (salt.length < BOUNDS.minSaltBytes || salt.length > BOUNDS.maxSaltBytes) return null;
  if (tag.length < BOUNDS.minTagBytes || tag.length > BOUNDS.maxTagBytes) return null;
  return { memoryKib, passes, parallelism, salt, tag };
}

function deriveAsync(password, salt, { memoryKib, passes, parallelism, tagLength }) {
  return argon2Async('argon2id', {
    message: Buffer.from(password, 'utf8'),
    nonce: salt,
    memory: memoryKib,
    passes,
    parallelism,
    tagLength,
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const tag = await deriveAsync(password, salt, TARGET);
  return encodePhc(TARGET, salt, tag);
}

/** Returns false for malformed input; never throws on bad stored-hash data. */
async function verifyPassword(password, encoded) {
  const parsed = decodePhc(encoded);
  if (parsed === null) return false;
  const actual = await deriveAsync(password, parsed.salt, {
    memoryKib: parsed.memoryKib,
    passes: parsed.passes,
    parallelism: parsed.parallelism,
    tagLength: parsed.tag.length,
  });
  return actual.length === parsed.tag.length && crypto.timingSafeEqual(actual, parsed.tag);
}

function needsRehash(encoded) {
  const parsed = decodePhc(encoded);
  if (parsed === null) return true;
  return (
    parsed.memoryKib !== TARGET.memoryKib ||
    parsed.passes !== TARGET.passes ||
    parsed.parallelism !== TARGET.parallelism ||
    parsed.tag.length !== TARGET.tagLength
  );
}

// --- Observations -------------------------------------------------------------------

observe(`NODE version=${process.version}`);
observe(
  `PARAMS memory_kib=${TARGET.memoryKib} passes=${TARGET.passes} parallelism=${TARGET.parallelism} tag_length=${TARGET.tagLength}`,
);
// Manual observation, NOT computed by this script. Recorded from the Node.js API
// documentation: the argon2 / argon2Sync entries carry only "Added in: v24.7.0" (no
// function-level Stability marker, no History entry) and the parent module
// node:crypto is marked "Stability: 2 - Stable". The documentation read was v26.14.0;
// the pinned runtime is v26.15.1 and its documentation page was not reachable from the
// sandbox. ADR-003 discloses this version gap.
observe(
  'STABILITY source=https://nodejs.org/download/release/v26.14.0/docs/api/crypto.html retrieved=2027-01-01 doc_version=v26.14.0 function_marker=none module_marker=Stability:2-Stable effective=Stable',
);

// --- PWD-01: the API exists on the pinned runtime ------------------------------------

report(
  'PWD-01',
  typeof crypto.argon2 === 'function' && typeof crypto.argon2Sync === 'function',
  `crypto.argon2 and crypto.argon2Sync exist on Node ${process.version}`,
);

// --- PWD-02: one call with the target parameters returns a tag of the right length ---

const password = 'correct horse battery staple';
const salt = crypto.randomBytes(SALT_BYTES);
const t0 = performance.now();
const tag = await deriveAsync(password, salt, TARGET);
const singleCallMs = performance.now() - t0;
report(
  'PWD-02',
  Buffer.isBuffer(tag) && tag.length === TARGET.tagLength,
  `argon2id with m=${TARGET.memoryKib} KiB, t=${TARGET.passes}, p=${TARGET.parallelism} returns ${TARGET.tagLength} bytes`,
);
observe(`TIMING single_async_call_ms=${singleCallMs.toFixed(1)} (one-off, not a baseline)`);

// --- PWD-03: determinism and input sensitivity ---------------------------------------

const tagAgain = await deriveAsync(password, salt, TARGET);
const tagOtherPassword = await deriveAsync(`${password}!`, salt, TARGET);
const tagOtherSalt = await deriveAsync(password, crypto.randomBytes(SALT_BYTES), TARGET);
report(
  'PWD-03',
  tag.equals(tagAgain) && !tag.equals(tagOtherPassword) && !tag.equals(tagOtherSalt),
  'same inputs give the same tag; a different password or salt gives a different tag',
);

// --- PWD-04: encode, decode, verify round trip ---------------------------------------

const encoded = await hashPassword(password);
const encodedMatchesShape =
  /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/u.test(encoded);
const goodVerify = await verifyPassword(password, encoded);
const badVerify = await verifyPassword('wrong password', encoded);
report(
  'PWD-04',
  encodedMatchesShape && goodVerify === true && badVerify === false,
  'PHC string has the documented shape; correct password verifies, wrong password does not',
);
observe(`EXAMPLE_HASH ${encoded}`);

// --- PWD-05: malformed or out-of-bounds stored hashes are rejected, never thrown -----

const validTag = b64(crypto.randomBytes(32));
const validSalt = b64(crypto.randomBytes(16));
const malformed = [
  '',
  'not a hash',
  `$argon2i$v=19$m=19456,t=2,p=1$${validSalt}$${validTag}`,
  `$argon2d$v=19$m=19456,t=2,p=1$${validSalt}$${validTag}`,
  `$argon2id$v=16$m=19456,t=2,p=1$${validSalt}$${validTag}`,
  `$argon2id$m=19456,t=2,p=1$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=19456,t=2,p=1$${validSalt}`,
  `$argon2id$v=19$m=19456,t=2,p=1$${validSalt}$${validTag}$extra`,
  `$argon2id$v=19$m=4194304,t=2,p=1$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=19456,t=0,p=1$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=19456,t=999,p=1$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=19456,t=2,p=0$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=19456,t=2,p=100$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=4,t=2,p=1$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=019456,t=2,p=1$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=-1,t=2,p=1$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=99999999999999999999,t=2,p=1$${validSalt}$${validTag}`,
  `$argon2id$v=19$m=19456,t=2,p=1$!!!!$${validTag}`,
  `$argon2id$v=19$m=19456,t=2,p=1$${b64(crypto.randomBytes(4))}$${validTag}`,
  `$argon2id$v=19$m=19456,t=2,p=1$${validSalt}$${b64(crypto.randomBytes(8))}`,
  `$argon2id$v=19$m=19456,t=2,p=1$${validSalt}$${'A'.repeat(10_000)}`,
  `$argon2id$v=19$m=19456,t=2,p=1$${validSalt}$${validTag.slice(0, -1)}!`,
];
let allRejected = true;
let threw = false;
for (const candidate of malformed) {
  try {
    if ((await verifyPassword(password, candidate)) !== false) allRejected = false;
    if (decodePhc(candidate) !== null) allRejected = false;
  } catch {
    threw = true;
  }
}
report(
  'PWD-05',
  allRejected && !threw,
  `${malformed.length} malformed or out-of-bounds stored hashes are rejected without throwing`,
);

// --- PWD-06: RFC 9106 section 5.3 Argon2id known-answer test --------------------------

const katExpected = '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659';
const katParams = {
  message: Buffer.alloc(32, 0x01),
  nonce: Buffer.alloc(16, 0x02),
  secret: Buffer.alloc(8, 0x03),
  associatedData: Buffer.alloc(12, 0x04),
  memory: 32,
  passes: 3,
  parallelism: 4,
  tagLength: 32,
};
const katAsync = (await argon2Async('argon2id', katParams)).toString('hex');
const katSync = crypto.argon2Sync('argon2id', katParams).toString('hex');
report(
  'PWD-06',
  katAsync === katExpected && katSync === katExpected,
  'RFC 9106 section 5.3 Argon2id test vector (version 19) matches for async and sync APIs',
);
if (katAsync !== katExpected) observe(`KAT_MISMATCH got=${katAsync} expected=${katExpected}`);

// --- PWD-07: parameter upgrade detection (rehash on login) -----------------------------

// One variant per parameter, each differing from TARGET in exactly that parameter, so
// removing any single comparison in needsRehash is detected.
const variants = [
  {
    memoryKib: TARGET.memoryKib / 2,
    passes: TARGET.passes,
    parallelism: TARGET.parallelism,
    tagLength: TARGET.tagLength,
  },
  {
    memoryKib: TARGET.memoryKib,
    passes: TARGET.passes + 1,
    parallelism: TARGET.parallelism,
    tagLength: TARGET.tagLength,
  },
  {
    memoryKib: TARGET.memoryKib,
    passes: TARGET.passes,
    parallelism: TARGET.parallelism + 1,
    tagLength: TARGET.tagLength,
  },
  {
    memoryKib: TARGET.memoryKib,
    passes: TARGET.passes,
    parallelism: TARGET.parallelism,
    tagLength: TARGET.tagLength / 2,
  },
];
let everyVariantFlagged = true;
let everyVariantStillVerifies = true;
for (const variant of variants) {
  const variantSalt = crypto.randomBytes(SALT_BYTES);
  const variantTag = await deriveAsync(password, variantSalt, variant);
  const variantEncoded = encodePhc(variant, variantSalt, variantTag);
  if (needsRehash(variantEncoded) !== true) everyVariantFlagged = false;
  if ((await verifyPassword(password, variantEncoded)) !== true) everyVariantStillVerifies = false;
}
report(
  'PWD-07',
  everyVariantFlagged &&
    everyVariantStillVerifies &&
    needsRehash(encoded) === false &&
    needsRehash('not a hash') === true,
  'hashes differing from the target in exactly one parameter still verify and are flagged for rehash; a current hash is not',
);

// --- PWD-08: async hashing does not block the event loop; sync does (ADR-003 S-1) -----

async function measureMaxTickGap(work) {
  const stamps = [];
  const timer = setInterval(() => stamps.push(performance.now()), 1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const start = performance.now();
  stamps.length = 0;
  stamps.push(start);
  await work();
  const end = performance.now();
  await new Promise((resolve) => setTimeout(resolve, 5));
  clearInterval(timer);
  let maxGap = 0;
  const window = stamps.filter((stamp) => stamp <= end + 1);
  for (let i = 1; i < window.length; i += 1) {
    maxGap = Math.max(maxGap, window[i] - window[i - 1]);
  }
  maxGap = Math.max(maxGap, end - (window[window.length - 1] ?? start));
  return { elapsedMs: end - start, maxGapMs: maxGap, ticks: window.length - 1 };
}

const syncRun = await measureMaxTickGap(async () => {
  crypto.argon2Sync('argon2id', {
    message: Buffer.from(password),
    nonce: crypto.randomBytes(SALT_BYTES),
    memory: TARGET.memoryKib,
    passes: TARGET.passes,
    parallelism: TARGET.parallelism,
    tagLength: TARGET.tagLength,
  });
});
const asyncRun = await measureMaxTickGap(async () => {
  await Promise.all(
    Array.from({ length: 4 }, () => deriveAsync(password, crypto.randomBytes(SALT_BYTES), TARGET)),
  );
});
observe(
  `EVENT_LOOP sync_elapsed_ms=${syncRun.elapsedMs.toFixed(1)} sync_max_tick_gap_ms=${syncRun.maxGapMs.toFixed(1)} sync_ticks=${syncRun.ticks}`,
);
observe(
  `EVENT_LOOP async4_elapsed_ms=${asyncRun.elapsedMs.toFixed(1)} async4_max_tick_gap_ms=${asyncRun.maxGapMs.toFixed(1)} async4_ticks=${asyncRun.ticks}`,
);
// At most one tick is counted for the sync run: the first timer callback that fires
// right after the blocking call returns falls inside the measurement window. The
// blocking itself is shown by the gap being about as long as the whole call.
const syncBlocked = syncRun.ticks <= 1 && syncRun.maxGapMs >= syncRun.elapsedMs * 0.8;
const asyncResponsive = asyncRun.ticks >= 1 && asyncRun.maxGapMs < asyncRun.elapsedMs * 0.5;
report(
  'PWD-08',
  syncBlocked && asyncResponsive,
  'sync call blocks timer ticks for its whole duration; 4 concurrent async calls let ticks run',
);

// --- Summary -------------------------------------------------------------------------

observe(`SUMMARY failures=${failures}`);
process.exitCode = failures === 0 ? 0 : 1;
