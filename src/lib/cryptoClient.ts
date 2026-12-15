import type { EncryptedEnvelope } from '../types/blockchain';

interface ActiveCryptoSession {
  sessionId: string;
  aesKey: CryptoKey;
  algorithm: string;
  expiresAtMs: number;
}

let cachedSession: ActiveCryptoSession | null = null;
let handshakePromise: Promise<ActiveCryptoSession> | null = null;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buf = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function computeSha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function establishSession(): Promise<ActiveCryptoSession> {
  const clientKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );

  const clientPublicRaw = await crypto.subtle.exportKey('raw', clientKeyPair.publicKey);
  const clientPublicKey = arrayBufferToBase64(clientPublicRaw);

  const response = await fetch('/api/crypto/handshake', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientPublicKey }),
  });

  if (!response.ok) {
    const errBody = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'No se pudo establecer el canal cifrado ECDH.');
  }

  const { sessionId, serverPublicKey, algorithm, expiresAt } = (await response.json()) as {
    sessionId: string;
    serverPublicKey: string;
    algorithm: string;
    expiresAt: string;
  };

  const serverPubBytes = base64ToUint8Array(serverPublicKey);
  const importedServerPub = await crypto.subtle.importKey(
    'raw',
    serverPubBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: importedServerPub },
    clientKeyPair.privateKey,
    256
  );

  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode('terrabridge-ecdh-salt-v1'),
      info: new TextEncoder().encode(`terrabridge-session-${sessionId}`),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  const session: ActiveCryptoSession = {
    sessionId,
    aesKey,
    algorithm,
    expiresAtMs: new Date(expiresAt).getTime(),
  };
  cachedSession = session;
  return session;
}

export async function getEncryptedSession(forceRefresh = false): Promise<ActiveCryptoSession> {
  if (!forceRefresh && cachedSession && cachedSession.expiresAtMs - Date.now() > 60_000) {
    return cachedSession;
  }
  if (!handshakePromise || forceRefresh) {
    handshakePromise = establishSession().finally(() => {
      handshakePromise = null;
    });
  }
  return handshakePromise;
}

export async function encryptPayload(payload: unknown, forceRefresh = false): Promise<EncryptedEnvelope> {
  const session = await getEncryptedSession(forceRefresh);
  const plaintext = JSON.stringify(payload);
  const sha256 = await computeSha256Hex(plaintext);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);

  const encryptedWithTag = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    session.aesKey,
    encoded
  );

  const fullBytes = new Uint8Array(encryptedWithTag);
  const ctBytes = fullBytes.slice(0, fullBytes.length - 16);
  const tagBytes = fullBytes.slice(fullBytes.length - 16);

  return {
    sessionId: session.sessionId,
    iv: arrayBufferToBase64(iv.buffer),
    ciphertext: arrayBufferToBase64(ctBytes.buffer),
    tag: arrayBufferToBase64(tagBytes.buffer),
    sha256,
  };
}

export async function encryptedPost<TResponse>(
  url: string,
  payload: unknown,
  headers: Record<string, string> = {},
  method: 'POST' | 'PATCH' = 'POST'
): Promise<TResponse> {
  const attempt = async (forceRefresh: boolean) => {
    const envelope = await encryptPayload(payload, forceRefresh);
    return fetch(url, {
      method,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlessBridgeClient',
        ...headers,
      },
      body: JSON.stringify(envelope),
    });
  };

  let res = await attempt(false);
  if (res.status === 400) {
    const preview = (await res.clone().json().catch(() => ({}))) as { error?: string };
    if (preview.error?.includes('SESSION_EXPIRED')) {
      res = await attempt(true);
    }
  }

  const body = (await res.json().catch(() => ({}))) as TResponse & { error?: string };
  if (!res.ok) {
    throw new Error(body.error || `Error HTTP ${res.status}`);
  }
  return body;
}
