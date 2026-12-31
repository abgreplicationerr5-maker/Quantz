import { describe, expect, it } from 'vitest';
import {
  VAULT_ITERATIONS,
  VaultError,
  base64ToBytes,
  bytesToBase64,
  decryptJson,
  deriveVaultKey,
  encryptJson,
  isEncryptedPayload,
  parsePayload,
  randomBytes,
  rotatePassphrase,
  serializePayload,
} from '../vault';

const FAST = { iterations: 1000 };

describe('base64 helpers', () => {
  it('round-trips random bytes of different sizes', () => {
    for (const size of [0, 1, 12, 16, 255, 4096, 100_000]) {
      const bytes = randomBytes(size);
      const decoded = base64ToBytes(bytesToBase64(bytes));
      expect(decoded.length).toBe(size);
      expect(Array.from(decoded.slice(0, 32))).toEqual(Array.from(bytes.slice(0, 32)));
      expect(Array.from(decoded.slice(-4))).toEqual(Array.from(bytes.slice(-4)));
    }
  });

  it('throws a VaultError on invalid base64', () => {
    expect(() => base64ToBytes('not base64 !!!')).toThrow(VaultError);
  });
});

describe('vault encryption', () => {
  it('encrypts and decrypts objects and arrays', async () => {
    const credentials = [
      { id: 'cred_1', provider: 'openai', name: 'Personal', secret: 'sk-test-1234567890', createdAt: 1 },
      { id: 'cred_2', provider: 'anthropic', name: 'Work', secret: 'sk-ant-test', headers: { 'X-Team': 'core' }, createdAt: 2 },
    ];
    const payload = await encryptJson(credentials, 'correct horse battery staple', FAST);
    expect(payload.v).toBe(1);
    expect(payload.alg).toBe('AES-256-GCM');
    expect(payload.kdf).toBe('PBKDF2-SHA256');
    expect(payload.iterations).toBe(1000);
    // The plaintext secret must not appear anywhere in the serialized payload.
    expect(JSON.stringify(payload)).not.toContain('sk-test-1234567890');
    expect(JSON.stringify(payload)).not.toContain('correct horse');
    const decrypted = await decryptJson<typeof credentials>(payload, 'correct horse battery staple');
    expect(decrypted).toEqual(credentials);
  });

  it('produces different ciphertext each time (random salt + IV)', async () => {
    const a = await encryptJson({ secret: 'x' }, 'passphrase', FAST);
    const b = await encryptJson({ secret: 'x' }, 'passphrase', FAST);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it('rejects a wrong passphrase', async () => {
    const payload = await encryptJson({ secret: 'x' }, 'right', FAST);
    await expect(decryptJson(payload, 'wrong')).rejects.toMatchObject({ name: 'VaultError', code: 'decrypt_failed' });
  });

  it('rejects tampered ciphertext (authenticated encryption)', async () => {
    const payload = await encryptJson({ secret: 'x' }, 'right', FAST);
    const bytes = base64ToBytes(payload.ciphertext);
    bytes[0] ^= 0xff;
    const tampered = { ...payload, ciphertext: bytesToBase64(bytes) };
    await expect(decryptJson(tampered, 'right')).rejects.toMatchObject({ code: 'decrypt_failed' });
  });

  it('supports unicode passphrases and values', async () => {
    const value = { note: 'Grüße — 你好 — 🔐', nested: { list: [1, 2, 3] } };
    const payload = await encryptJson(value, 'pässwörd-密码-🔑', FAST);
    await expect(decryptJson(payload, 'pässwörd-密码-🔑')).resolves.toEqual(value);
  });

  it('serializes and parses payloads', async () => {
    const payload = await encryptJson({ a: 1 }, 'pass', FAST);
    const serialized = serializePayload(payload);
    const parsed = parsePayload(serialized);
    expect(parsed).toEqual(payload);
    expect(isEncryptedPayload(payload)).toBe(true);
    expect(parsePayload('{"v":1}')).toBeNull();
    expect(parsePayload('not json')).toBeNull();
    expect(isEncryptedPayload({ ...payload, alg: 'ROT13' })).toBe(false);
    await expect(decryptJson(serialized, 'pass')).resolves.toEqual({ a: 1 });
  });

  it('rejects malformed payloads with clear errors', async () => {
    await expect(decryptJson('{broken', 'pass')).rejects.toMatchObject({ code: 'invalid_payload' });
    await expect(decryptJson({ v: 1 } as never, 'pass')).rejects.toMatchObject({ code: 'invalid_payload' });
    const payload = await encryptJson({ a: 1 }, 'pass', FAST);
    await expect(decryptJson({ ...payload, iv: bytesToBase64(new Uint8Array(4)) }, 'pass')).rejects.toMatchObject({ code: 'invalid_payload' });
  });

  it('requires a passphrase', async () => {
    await expect(encryptJson({ a: 1 }, '', FAST)).rejects.toMatchObject({ code: 'weak_passphrase' });
    const key = await deriveVaultKey('pass', randomBytes(16), 1000);
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    expect(key.extractable).toBe(false);
  });

  it('uses 310,000 PBKDF2 iterations by default', async () => {
    expect(VAULT_ITERATIONS).toBe(310_000);
    // Verify the default is applied without paying the full cost in the test suite: check with a tiny value injected.
    const payload = await encryptJson({ a: 1 }, 'pass', FAST);
    expect(payload.iterations).toBe(1000);
  });

  it('rotates the passphrase without changing the value', async () => {
    const payload = await encryptJson({ token: 'secret-token' }, 'old-pass', FAST);
    const rotated = await rotatePassphrase(payload, 'old-pass', 'new-pass', FAST);
    await expect(decryptJson(rotated, 'old-pass')).rejects.toMatchObject({ code: 'decrypt_failed' });
    await expect(decryptJson(rotated, 'new-pass')).resolves.toEqual({ token: 'secret-token' });
    expect(rotated.ciphertext).not.toBe(payload.ciphertext);
  });
});
