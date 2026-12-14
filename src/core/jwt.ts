/**
 * Service-account sign-in: an RS256 JWT signed with WebCrypto (global in Workers and Node), exchanged
 * at Google's token endpoint for an access token. Nothing here imports a host module.
 */

export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const CALENDAR_READONLY_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';

const JWT_LIFETIME_SECONDS = 3600;

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function encodeJson(value: unknown): string {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

/**
 * Import a PKCS8 PEM. A secret pasted from the JSON key file often holds a literal backslash-n where
 * the line breaks were, so both forms are accepted. The error never carries any of the key.
 */
async function importPrivateKey(pem: string): Promise<CryptoKey> {
  try {
    const base64 = pem
      .replace(/\\n/g, '\n')
      .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
      .replace(/\s+/g, '');
    const der = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    return await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch {
    throw new Error('The service account private key could not be read. It must be the PKCS8 PEM from the JSON key file.');
  }
}

export interface SignJwtInput {
  /** The service account's email: the JWT's issuer. */
  email: string;
  /** The service account's private key, a PKCS8 PEM. */
  privateKey: string;
  now: Date;
}

/** Sign the JWT assertion Google's token endpoint exchanges for an access token. */
export async function signServiceAccountJwt({ email, privateKey, now }: SignJwtInput): Promise<string> {
  const key = await importPrivateKey(privateKey);
  const issuedAt = Math.floor(now.getTime() / 1000);
  const signingInput = `${encodeJson({ alg: 'RS256', typ: 'JWT' })}.${encodeJson({
    iss: email,
    scope: CALENDAR_READONLY_SCOPE,
    aud: TOKEN_URL,
    iat: issuedAt,
    exp: issuedAt + JWT_LIFETIME_SECONDS,
  })}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64url(new Uint8Array(signature))}`;
}

/** The form body for the token request. */
export function tokenRequestBody(jwt: string): string {
  return `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(jwt)}`;
}
