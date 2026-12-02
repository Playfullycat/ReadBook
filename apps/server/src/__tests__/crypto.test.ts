import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  maskSecret,
  verifyPassword
} from '../lib/crypto.js';
import { createSessionToken, verifySessionToken } from '../lib/auth.js';

describe('Crypto & Session Security', () => {
  const secret = 'test-app-secret-0123456789abcdef';

  it('encrypts and decrypts secrets with AES-256-GCM and rejects tampering', () => {
    const original = 'sk-proj-super-secret-api-key-123456';
    const encrypted = encryptSecret(original, secret);
    expect(encrypted).toMatch(/^v1:/);
    expect(encrypted).not.toContain(original);
    expect(decryptSecret(encrypted, secret)).toBe(original);

    const tampered = encrypted.slice(0, -2) + (encrypted.endsWith('00') ? 'ff' : '00');
    expect(() => decryptSecret(tampered, secret)).toThrow();
  });

  it('masks API keys safely', () => {
    expect(maskSecret('sk-1234567890abcd')).toBe('sk-1••••abcd');
    expect(maskSecret('short')).toBe('••••rt');
    expect(maskSecret('')).toBe('');
  });

  it('hashes and verifies passwords with scrypt', () => {
    const hash = hashPassword('my-secret-pass');
    expect(hash).toMatch(/^scrypt:/);
    expect(verifyPassword('my-secret-pass', hash)).toBe(true);
    expect(verifyPassword('wrong-pass', hash)).toBe(false);
  });

  it('signs session tokens and invalidates them when password verifier changes', () => {
    const token = createSessionToken(secret, 'hash-v1');
    expect(verifySessionToken(token, secret, 'hash-v1')).toBe(true);
    expect(verifySessionToken(token, secret, 'hash-v2')).toBe(false);
    expect(verifySessionToken(token + 'x', secret, 'hash-v1')).toBe(false);
  });
});
