/**
 * Client-side credential vault.
 *
 * API keys are encrypted with AES-256-GCM under a key derived from a user passphrase with
 * PBKDF2-SHA256 (310,000 iterations). The server only ever stores the encrypted payload, so
 * syncing vault blobs to Quantz Cloud or Supabase never exposes key material.
 *
 * Works in browsers (WebCrypto) and Node 20+.
 */

export const VAULT_VERSION = 1 as const;
export const VAULT_ALGORITHM = 'AES-256-GCM' as const;
export const VAULT_KDF = 'PBKDF2-SHA256' as const;
export const VAULT_ITERATIONS = 310_000;
export const VAULT_SALT_BYTES = 16;
export const VAULT_IV_BYTES = 12;

export interface EncryptedPayload {
  v: typeof VAULT_VERSION;
  alg: typeof VAULT_ALGORITHM;
  kdf: typeof VAULT_KDF;
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

export interface EncryptOptions {
  /** Override the PBKDF2 iteration count. Tests use a lower value; production uses the default. */
  iterations?: number;
  /** Optional salt (tests). Defaults to 16 random bytes. */
  salt?: Uint8Array;
  /** Optional IV (tests). Defaults to 12 random bytes. */
  iv?: Uint8Array;
}

export class VaultError extends Error {
  code: 'unsupported' | 'invalid_payload' | 'decrypt_failed' | 'weak_passphrase';
  constructor(code: VaultError['code'], message: string) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}

function getCrypto(): Crypto {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c || !c.subtle) {
    throw new VaultError('unsupported', 'WebCrypto is not available. Use Quantz over HTTPS or in a secure application context.');
  }
  return c;
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const c = getCrypto();
  // WebCrypto rejects getRandomValues calls larger than 65,536 bytes, so fill in chunks.
  for (let offset = 0; offset < length; offset += 65_536) {
    c.getRandomValues(bytes.subarray(offset, Math.min(offset + 65_536, length)));
  }
  return bytes;
}

const B64_CHUNK = 0x8000;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    const chunk = bytes.subarray(i, Math.min(i + B64_CHUNK, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  let binary: string;
  try {
    binary = atob(clean);
  } catch {
    throw new VaultError('invalid_payload', 'The encrypted payload is not valid base64.');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Derive a non-extractable AES-GCM key from a passphrase and salt. */
export async function deriveVaultKey(passphrase: string, salt: Uint8Array, iterations = VAULT_ITERATIONS): Promise<CryptoKey> {
  if (!passphrase) throw new VaultError('weak_passphrase', 'Enter a vault passphrase.');
  const subtle = getCrypto().subtle;
  const encoder = new TextEncoder();
  const baseKey = await subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Encrypt any JSON-serializable value. */
export async function encryptJson(value: unknown, passphrase: string, options: EncryptOptions = {}): Promise<EncryptedPayload> {
  const iterations = Math.max(1, Math.floor(options.iterations ?? VAULT_ITERATIONS));
  const salt = options.salt ?? randomBytes(VAULT_SALT_BYTES);
  const iv = options.iv ?? randomBytes(VAULT_IV_BYTES);
  if (iv.length !== VAULT_IV_BYTES) throw new VaultError('invalid_payload', 'AES-GCM requires a 12-byte IV.');
  const key = await deriveVaultKey(passphrase, salt, iterations);
  const plaintext = new TextEncoder().encode(JSON.stringify(value ?? null));
  const ciphertext = await getCrypto().subtle.encrypt({ name: 'AES-GCM', iv: iv as unknown as BufferSource }, key, plaintext as unknown as BufferSource);
  return {
    v: VAULT_VERSION,
    alg: VAULT_ALGORITHM,
    kdf: VAULT_KDF,
    iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

export function isEncryptedPayload(value: unknown): value is EncryptedPayload {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return (
    p.v === VAULT_VERSION &&
    p.alg === VAULT_ALGORITHM &&
    p.kdf === VAULT_KDF &&
    typeof p.iterations === 'number' &&
    p.iterations > 0 &&
    typeof p.salt === 'string' &&
    typeof p.iv === 'string' &&
    typeof p.ciphertext === 'string'
  );
}

/** Decrypt a payload produced by {@link encryptJson}. Throws VaultError when the passphrase is wrong or the data was changed. */
export async function decryptJson<T = unknown>(payload: EncryptedPayload | string, passphrase: string): Promise<T> {
  let parsed: unknown = payload;
  if (typeof payload === 'string') {
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new VaultError('invalid_payload', 'The encrypted vault payload is not valid JSON.');
    }
  }
  if (!isEncryptedPayload(parsed)) throw new VaultError('invalid_payload', 'The vault payload has an unexpected format.');
  if (parsed.alg !== VAULT_ALGORITHM) throw new VaultError('invalid_payload', `Unsupported vault algorithm: ${String(parsed.alg)}`);
  const salt = base64ToBytes(parsed.salt);
  const iv = base64ToBytes(parsed.iv);
  const ciphertext = base64ToBytes(parsed.ciphertext);
  if (iv.length !== VAULT_IV_BYTES) throw new VaultError('invalid_payload', 'The vault payload has an invalid IV.');
  const key = await deriveVaultKey(passphrase, salt, parsed.iterations);
  try {
    const plaintext = await getCrypto().subtle.decrypt({ name: 'AES-GCM', iv: iv as unknown as BufferSource }, key, ciphertext as unknown as BufferSource);
    return JSON.parse(new TextDecoder().decode(plaintext)) as T;
  } catch {
    throw new VaultError('decrypt_failed', 'Could not unlock the vault. Check the passphrase. The data may also have been changed.');
  }
}

/** Serialize a payload compactly for storage or sync. */
export function serializePayload(payload: EncryptedPayload): string {
  return JSON.stringify(payload);
}

/** Parse a stored payload, returning null when it is not a valid vault blob. */
export function parsePayload(serialized: string): EncryptedPayload | null {
  try {
    const parsed = JSON.parse(serialized) as unknown;
    return isEncryptedPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Re-encrypt an unlocked value under a new passphrase (used for rotation). */
export async function rotatePassphrase(
  payload: EncryptedPayload | string,
  oldPassphrase: string,
  newPassphrase: string,
  options: EncryptOptions = {},
): Promise<EncryptedPayload> {
  const value = await decryptJson(payload, oldPassphrase);
  return encryptJson(value, newPassphrase, options);
}
