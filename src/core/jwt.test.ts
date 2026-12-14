import { beforeAll, describe, expect, it } from 'vitest';
import { generateTestServiceAccountKey, type TestServiceAccountKey } from './testing';
import { signServiceAccountJwt, tokenRequestBody } from './jwt';

const EMAIL = 'calendar-reader@test-project.iam.gserviceaccount.com';
const NOW = new Date('2026-12-14T12:00:00Z');
const IAT = 1797249600;

function decode(part: string): unknown {
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
}

let key: TestServiceAccountKey;
beforeAll(async () => {
  key = await generateTestServiceAccountKey();
});

describe('signServiceAccountJwt', () => {
  it('builds an RS256 JWT with the claims Google asks for, signed so the public key verifies it', async () => {
    const jwt = await signServiceAccountJwt({ email: EMAIL, privateKey: key.privateKey, now: NOW });

    const [header, claims, signature, ...rest] = jwt.split('.');
    expect(rest).toEqual([]);
    expect(jwt).not.toMatch(/[=+/]/);
    expect(decode(header!)).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(decode(claims!)).toEqual({
      iss: EMAIL,
      scope: 'https://www.googleapis.com/auth/calendar.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      iat: IAT,
      exp: IAT + 3600,
    });

    const signatureBytes = Uint8Array.from(atob(signature!.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const verified = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key.publicKey,
      signatureBytes,
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(verified).toBe(true);
  });

  it('signs with a key whose line breaks arrive as a literal backslash-n, as when pasted from the JSON key into a secret', async () => {
    const pasted = key.privateKey.trim().replace(/\n/g, '\\n');
    const jwt = await signServiceAccountJwt({ email: EMAIL, privateKey: pasted, now: NOW });
    expect(jwt.split('.')).toHaveLength(3);
  });

  it('rejects a key it cannot read, without putting the key in the message', async () => {
    const garbage = '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----';
    const error = await signServiceAccountJwt({ email: EMAIL, privateKey: garbage, now: NOW }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/private key/i);
    expect((error as Error).message).not.toContain('not-a-real-key');
  });
});

describe('tokenRequestBody', () => {
  it('is the form body the token endpoint takes', () => {
    const body = tokenRequestBody('a.b.c');
    expect(body).toBe('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=a.b.c');
  });
});
