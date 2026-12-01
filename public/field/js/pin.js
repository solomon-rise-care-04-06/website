// 4-digit PIN (plan §3.2 step 3).
//
// What the PIN is for: stopping someone who picks up an unlocked shared
// phone from reading or adding entries in another agent's name. It is NOT
// encryption: entries in IndexedDB aren't encrypted, and the threat model
// says so plainly.
//
// The PIN never leaves the phone. We keep only a PBKDF2 hash (100,000
// rounds, random 16-byte salt) made with the browser's WebCrypto, so the
// PIN itself isn't sitting in IndexedDB. (Python equivalent:
// hashlib.pbkdf2_hmac('sha256', pin, salt, 100_000).) With only 10,000
// possible PINs, the hash slows a guesser down but can't stop one with the
// phone in hand, which is why 5 wrong tries signs the agent out (below).
export const PIN_ITERATIONS = 100_000;
export const MAX_PIN_FAILS = 5;
export const IDLE_LOCK_MS = 15 * 60 * 1000;

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => new Uint8Array(hex.match(/../g).map((b) => parseInt(b, 16)));

export const isValidPin = (pin) => /^\d{4}$/.test(String(pin));

export async function hashPin(pin, saltHex) {
  const salt = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PIN_ITERATIONS }, key, 256);
  return { pin_hash: toHex(bits), pin_salt: toHex(salt) };
}

// Compare every character so the time taken doesn't hint how much matched.
export async function verifyPin(pin, user) {
  if (!user?.pin_hash || !user?.pin_salt) return false;
  const { pin_hash } = await hashPin(pin, user.pin_salt);
  let diff = pin_hash.length ^ user.pin_hash.length;
  for (let i = 0; i < pin_hash.length; i++) diff |= pin_hash.charCodeAt(i) ^ user.pin_hash.charCodeAt(i);
  return diff === 0;
}

// Idle lock: any touch or key press resets the timer. app.js calls lock()
// when it runs out. The lock covers the screen instead of clearing it, so a
// half-filled form is still there after unlocking (no data-losing timeout).
export function startIdleTimer(onIdle) {
  let last = Date.now();
  const bump = () => { last = Date.now(); };
  ['pointerdown', 'keydown', 'input'].forEach((ev) => document.addEventListener(ev, bump, { passive: true }));
  // Checking every 30 s (not one long setTimeout) also catches the phone
  // waking from sleep, when timers don't fire on time.
  const check = () => { if (Date.now() - last >= IDLE_LOCK_MS) onIdle(); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  return setInterval(check, 30_000);
}
