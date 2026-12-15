import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ethers } from 'ethers';
import { getInternalCustodyPublicInfo } from './cryptoVault.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const KEY_FILE = path.join(DATA_DIR, '.vault.key');
const INTERNAL_WALLETS_VAULT_FILE = path.join(DATA_DIR, 'internal-wallets.vault.json');
const INTERNAL_WALLETS_BACKUP_FILE = path.join(DATA_DIR, 'internal-wallets.backup.json');

export type InternalWalletOwnerType = 'browser_wallet' | 'password' | 'external_wallet';

interface StoredInternalWalletUser {
  userId: string;
  ownerType: InternalWalletOwnerType;
  username?: string; // normalized lowercase for password accounts
  displayUsername?: string;
  passwordSalt?: string;
  passwordHash?: string;
  linkedExternalAddress?: string; // checksummed EVM address for external_wallet accounts
  internalAddress: string; // globally unique checksummed EVM address
  privateKey: string; // encrypted inside AES-256-GCM vault at rest
  previousAddresses?: string[]; // previously rotated addresses (kept solely to prevent address reuse)
  createdAt: string;
  updatedAt: string;
}

interface InternalWalletsVaultPayload {
  version: 1;
  updatedAt: string;
  users: StoredInternalWalletUser[];
}

interface EncryptedVaultEnvelope {
  algorithm: 'aes-256-gcm';
  iv: string;
  authTag: string;
  ciphertext: string;
  integrityMac: string;
}

export interface InternalWalletSessionPayload {
  sub: string; // userId or "pending:<externalAddress>"
  ownerType: InternalWalletOwnerType;
  internalAddress: string | null;
  username?: string;
  externalAddress?: string;
  exp: number;
  nonce: string;
}

export interface InternalWalletPublicProfile {
  userId: string;
  ownerType: InternalWalletOwnerType;
  username?: string;
  externalAddress?: string;
  internalAddress: string | null;
  hasInternalWallet: boolean;
  createdAt?: string;
}

interface PendingWalletChallenge {
  externalAddress: string;
  nonce: string;
  message: string;
  expiresAtMs: number;
}

const walletChallenges = new Map<string, PendingWalletChallenge>();
const MAX_ACTIVE_CHALLENGES = 5000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_TTL_SECONDS = 60 * 60 * 6; // 6 hours
const USERNAME_REGEX = /^[a-zA-Z0-9._-]{3,32}$/;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function getMasterKey(): Buffer {
  ensureDataDir();
  const envSecret = process.env.VAULT_MASTER_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.scryptSync(envSecret, 'terrabridge-master-salt-v1', 32);
  }
  if (!fs.existsSync(KEY_FILE)) {
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(KEY_FILE, generated, { mode: 0o600, encoding: 'utf8' });
  }
  const raw = fs.readFileSync(KEY_FILE, 'utf8').trim();
  return crypto.scryptSync(raw, 'terrabridge-local-key-v1', 32);
}

function getUserSessionSigningKey(): Buffer {
  const master = getMasterKey();
  return crypto.createHmac('sha256', master).update('bless-internal-wallet-session-v1').digest();
}

function computeHmac(payload: string): string {
  return crypto.createHmac('sha256', getMasterKey()).update(payload).digest('hex');
}

function atomicWriteJson(filePath: string, data: unknown): void {
  ensureDataDir();
  const tempPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  const fd = fs.openSync(tempPath, 'w', 0o600);
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tempPath, filePath);
  try {
    const dirFd = fs.openSync(path.dirname(filePath), 'r');
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    // Directory fsync not supported on all filesystems; file fsync + rename already completed.
  }
}

function encryptAtRest(plaintextObj: unknown): EncryptedVaultEnvelope {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const serialized = JSON.stringify(plaintextObj);
  const encrypted = Buffer.concat([cipher.update(serialized, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const ivHex = iv.toString('hex');
  const tagHex = authTag.toString('hex');
  const ctHex = encrypted.toString('hex');
  const macInput = `aes-256-gcm|${ivHex}|${tagHex}|${ctHex}`;
  const integrityMac = computeHmac(macInput);

  return {
    algorithm: 'aes-256-gcm',
    iv: ivHex,
    authTag: tagHex,
    ciphertext: ctHex,
    integrityMac,
  };
}

function decryptAtRest<T>(blob: EncryptedVaultEnvelope): T {
  if (
    !blob ||
    blob.algorithm !== 'aes-256-gcm' ||
    typeof blob.iv !== 'string' ||
    typeof blob.authTag !== 'string' ||
    typeof blob.ciphertext !== 'string' ||
    typeof blob.integrityMac !== 'string'
  ) {
    throw new Error('TAMPER_DETECTED: Estructura cifrada de wallets internas inválida.');
  }

  const macInput = `aes-256-gcm|${blob.iv}|${blob.authTag}|${blob.ciphertext}`;
  const expectedMac = computeHmac(macInput);
  const actualBuf = Buffer.from(blob.integrityMac, 'hex');
  const expectedBuf = Buffer.from(expectedMac, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    throw new Error('TAMPER_DETECTED: Integridad HMAC de wallets internas comprometida.');
  }

  const key = getMasterKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(blob.authTag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, 'hex')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(decrypted) as T;
}

function readVaultFromFile(filePath: string): InternalWalletsVaultPayload | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    encrypted?: EncryptedVaultEnvelope;
  };
  if (!raw?.encrypted) return null;
  const parsed = decryptAtRest<InternalWalletsVaultPayload>(raw.encrypted);
  if (!parsed || !Array.isArray(parsed.users)) return null;
  return parsed;
}

function loadInternalWalletsVault(): InternalWalletsVaultPayload {
  try {
    const primary = readVaultFromFile(INTERNAL_WALLETS_VAULT_FILE);
    if (primary) return primary;
  } catch {
    // Fall back to backup file if primary was corrupted mid-crash
  }
  try {
    const backup = readVaultFromFile(INTERNAL_WALLETS_BACKUP_FILE);
    if (backup) {
      saveInternalWalletsVault(backup);
      return backup;
    }
  } catch {
    // Fall through to fresh empty vault only if neither file exists/valid
  }

  if (fs.existsSync(INTERNAL_WALLETS_VAULT_FILE) || fs.existsSync(INTERNAL_WALLETS_BACKUP_FILE)) {
    throw new Error('Error de integridad al descifrar la bóveda de wallets internas.');
  }

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    users: [],
  };
}

function saveInternalWalletsVault(vault: InternalWalletsVaultPayload): void {
  const updated: InternalWalletsVaultPayload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    users: vault.users,
  };
  const sealed = {
    schema: 'bless-internal-wallets-v1',
    updatedAt: updated.updatedAt,
    encrypted: encryptAtRest(updated),
  };
  atomicWriteJson(INTERNAL_WALLETS_VAULT_FILE, sealed);
  atomicWriteJson(INTERNAL_WALLETS_BACKUP_FILE, sealed);
}

function hashUserPassword(password: string, saltHex: string): string {
  return crypto
    .scryptSync(password, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 })
    .toString('hex');
}

function verifyUserPassword(password: string, saltHex: string, expectedHashHex: string): boolean {
  const actualHex = hashUserPassword(password, saltHex);
  const actualBuf = Buffer.from(actualHex, 'hex');
  const expectedBuf = Buffer.from(expectedHashHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Generates a cryptographically fresh EVM wallet address guaranteed never to repeat
 * any existing internal user address, linked external address, or the bridge custody wallet.
 */
function generateGuaranteedUniqueWallet(vault: InternalWalletsVaultPayload): {
  address: string;
  privateKey: string;
} {
  const occupied = new Set<string>();
  for (const user of vault.users) {
    if (user.internalAddress) occupied.add(user.internalAddress.toLowerCase());
    if (user.linkedExternalAddress) occupied.add(user.linkedExternalAddress.toLowerCase());
    if (Array.isArray(user.previousAddresses)) {
      for (const prev of user.previousAddresses) {
        if (prev) occupied.add(prev.toLowerCase());
      }
    }
  }
  try {
    const custody = getInternalCustodyPublicInfo();
    if (custody?.address) {
      occupied.add(custody.address.toLowerCase());
    }
  } catch {
    // Custody vault not initialized yet; continue safely
  }

  for (let attempt = 0; attempt < 32; attempt++) {
    const w = ethers.Wallet.createRandom();
    const checksum = ethers.getAddress(w.address);
    if (!occupied.has(checksum.toLowerCase())) {
      return {
        address: checksum,
        privateKey: w.privateKey,
      };
    }
  }
  throw new Error('No se pudo generar una dirección interna única. Intenta nuevamente.');
}

function pruneExpiredChallenges(): void {
  const now = Date.now();
  for (const [key, item] of walletChallenges.entries()) {
    if (item.expiresAtMs <= now) {
      walletChallenges.delete(key);
    }
  }
  if (walletChallenges.size > MAX_ACTIVE_CHALLENGES) {
    const excess = walletChallenges.size - MAX_ACTIVE_CHALLENGES;
    let removed = 0;
    for (const key of walletChallenges.keys()) {
      walletChallenges.delete(key);
      removed++;
      if (removed >= excess) break;
    }
  }
}

export function issueInternalWalletToken(
  payload: Omit<InternalWalletSessionPayload, 'exp' | 'nonce'>,
  ttlSeconds: number = SESSION_TTL_SECONDS
): string {
  const fullPayload: InternalWalletSessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    nonce: crypto.randomBytes(12).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getUserSessionSigningKey())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyInternalWalletToken(token: string | undefined): InternalWalletSessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getUserSessionSigningKey())
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as InternalWalletSessionPayload;
    if (!parsed || typeof parsed.sub !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (
      parsed.ownerType !== 'browser_wallet' &&
      parsed.ownerType !== 'password' &&
      parsed.ownerType !== 'external_wallet'
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function findUserForSession(
  vault: InternalWalletsVaultPayload,
  session: InternalWalletSessionPayload
): StoredInternalWalletUser | null {
  const user = vault.users.find((u) => u.userId === session.sub);
  if (!user) return null;
  if (user.ownerType !== session.ownerType) return null;
  if (
    session.internalAddress &&
    user.internalAddress.toLowerCase() !== session.internalAddress.toLowerCase()
  ) {
    return null;
  }
  if (
    user.ownerType === 'external_wallet' &&
    session.externalAddress &&
    user.linkedExternalAddress?.toLowerCase() !== session.externalAddress.toLowerCase()
  ) {
    return null;
  }
  return user;
}

export function registerInternalPasswordAccount(
  rawUsername: string,
  password: string
): { token: string; profile: InternalWalletPublicProfile } {
  const displayUsername = String(rawUsername || '').trim();
  const normalizedUsername = displayUsername.toLowerCase();
  if (!USERNAME_REGEX.test(displayUsername)) {
    throw new Error(
      'El usuario debe tener entre 3 y 32 caracteres (solo letras, números, puntos, guiones o guion bajo).'
    );
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new Error('La contraseña debe tener entre 8 y 128 caracteres.');
  }

  const vault = loadInternalWalletsVault();
  const existing = vault.users.find(
    (u) => u.ownerType === 'password' && u.username === normalizedUsername
  );
  if (existing) {
    throw new Error('Ese nombre de usuario ya está registrado. Inicia sesión o elige otro.');
  }

  const { address, privateKey } = generateGuaranteedUniqueWallet(vault);
  const passwordSalt = crypto.randomBytes(32).toString('hex');
  const passwordHash = hashUserPassword(password, passwordSalt);
  const now = new Date().toISOString();
  const userId = crypto.randomUUID();

  const newUser: StoredInternalWalletUser = {
    userId,
    ownerType: 'password',
    username: normalizedUsername,
    displayUsername,
    passwordSalt,
    passwordHash,
    internalAddress: address,
    privateKey,
    createdAt: now,
    updatedAt: now,
  };

  vault.users.push(newUser);
  saveInternalWalletsVault(vault);

  const token = issueInternalWalletToken({
    sub: userId,
    ownerType: 'password',
    username: displayUsername,
    internalAddress: address,
  });

  return {
    token,
    profile: {
      userId,
      ownerType: 'password',
      username: displayUsername,
      internalAddress: address,
      hasInternalWallet: true,
      createdAt: now,
    },
  };
}

export function loginInternalPasswordAccount(
  rawUsername: string,
  password: string
): { token: string; profile: InternalWalletPublicProfile } {
  const normalizedUsername = String(rawUsername || '').trim().toLowerCase();
  if (!normalizedUsername || typeof password !== 'string' || password.length === 0) {
    throw new Error('Ingresa tu usuario y contraseña.');
  }

  const vault = loadInternalWalletsVault();
  const user = vault.users.find(
    (u) => u.ownerType === 'password' && u.username === normalizedUsername
  );

  // Perform scrypt verification even if user not found to keep timing consistent
  if (!user || !user.passwordSalt || !user.passwordHash) {
    hashUserPassword(password, '00'.repeat(32));
    throw new Error('Usuario o contraseña incorrectos.');
  }

  const ok = verifyUserPassword(password, user.passwordSalt, user.passwordHash);
  if (!ok) {
    throw new Error('Usuario o contraseña incorrectos.');
  }

  const token = issueInternalWalletToken({
    sub: user.userId,
    ownerType: 'password',
    username: user.displayUsername || user.username,
    internalAddress: user.internalAddress,
  });

  return {
    token,
    profile: {
      userId: user.userId,
      ownerType: 'password',
      username: user.displayUsername || user.username,
      internalAddress: user.internalAddress,
      hasInternalWallet: true,
      createdAt: user.createdAt,
    },
  };
}

export function createExternalWalletAuthChallenge(rawExternalAddress: string): {
  externalAddress: string;
  nonce: string;
  message: string;
  expiresAt: string;
} {
  if (!ethers.isAddress(rawExternalAddress)) {
    throw new Error('Dirección de billetera externa inválida.');
  }
  const externalAddress = ethers.getAddress(rawExternalAddress);
  pruneExpiredChallenges();

  const nonce = crypto.randomBytes(16).toString('hex');
  const issuedAt = new Date().toISOString();
  const expiresAtMs = Date.now() + CHALLENGE_TTL_MS;
  const message = [
    'Bless Bridge and Exchange Web3 — Autenticación de Wallet Interna',
    '',
    'Firma este mensaje gratuito para iniciar sesión con tu billetera externa y acceder exclusivamente a tu dirección de Wallet Interna.',
    'Esta firma no cuesta gas ni autoriza movimientos en tu wallet externa.',
    '',
    `Wallet de inicio de sesión: ${externalAddress}`,
    `Nonce: ${nonce}`,
    `Fecha: ${issuedAt}`,
  ].join('\n');

  const key = `${externalAddress.toLowerCase()}:${nonce}`;
  walletChallenges.set(key, {
    externalAddress,
    nonce,
    message,
    expiresAtMs,
  });

  return {
    externalAddress,
    nonce,
    message,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export function verifyExternalWalletAuth(
  rawExternalAddress: string,
  signature: string,
  nonce: string
): { token: string; profile: InternalWalletPublicProfile } {
  if (!ethers.isAddress(rawExternalAddress)) {
    throw new Error('Dirección de billetera externa inválida.');
  }
  const externalAddress = ethers.getAddress(rawExternalAddress);
  const cleanNonce = String(nonce || '').trim();
  const cleanSig = String(signature || '').trim();
  if (!cleanNonce || !cleanSig) {
    throw new Error('Firma o nonce de autenticación incompleto.');
  }

  pruneExpiredChallenges();
  const key = `${externalAddress.toLowerCase()}:${cleanNonce}`;
  const challenge = walletChallenges.get(key);
  if (!challenge || challenge.expiresAtMs <= Date.now()) {
    walletChallenges.delete(key);
    throw new Error('El desafío de firma expiró o ya fue utilizado. Intenta conectar nuevamente.');
  }
  // Consume single-use challenge immediately to prevent replay
  walletChallenges.delete(key);

  let recovered: string;
  try {
    recovered = ethers.getAddress(ethers.verifyMessage(challenge.message, cleanSig));
  } catch {
    throw new Error('La firma criptográfica proporcionada no es válida.');
  }

  if (recovered.toLowerCase() !== externalAddress.toLowerCase()) {
    throw new Error('La firma no corresponde a la billetera seleccionada.');
  }

  const vault = loadInternalWalletsVault();
  const existing = vault.users.find(
    (u) =>
      u.ownerType === 'external_wallet' &&
      u.linkedExternalAddress?.toLowerCase() === externalAddress.toLowerCase()
  );

  if (existing) {
    const token = issueInternalWalletToken({
      sub: existing.userId,
      ownerType: 'external_wallet',
      externalAddress,
      internalAddress: existing.internalAddress,
    });
    return {
      token,
      profile: {
        userId: existing.userId,
        ownerType: 'external_wallet',
        externalAddress,
        internalAddress: existing.internalAddress,
        hasInternalWallet: true,
        createdAt: existing.createdAt,
      },
    };
  }

  // New external wallet user: issue session without internal address yet so they explicitly create one
  const pendingSub = `pending:${externalAddress}`;
  const token = issueInternalWalletToken({
    sub: pendingSub,
    ownerType: 'external_wallet',
    externalAddress,
    internalAddress: null,
  });

  return {
    token,
    profile: {
      userId: pendingSub,
      ownerType: 'external_wallet',
      externalAddress,
      internalAddress: null,
      hasInternalWallet: false,
    },
  };
}

export function createInternalWalletForExternalSession(
  session: InternalWalletSessionPayload
): { token: string; profile: InternalWalletPublicProfile } {
  if (session.ownerType !== 'external_wallet' || !session.externalAddress) {
    throw new Error('Esta acción solo aplica a usuarios autenticados con billetera externa.');
  }
  const externalAddress = ethers.getAddress(session.externalAddress);
  const vault = loadInternalWalletsVault();

  // If already created, return existing address cleanly without overwriting
  const existing = vault.users.find(
    (u) =>
      u.ownerType === 'external_wallet' &&
      u.linkedExternalAddress?.toLowerCase() === externalAddress.toLowerCase()
  );
  if (existing) {
    const token = issueInternalWalletToken({
      sub: existing.userId,
      ownerType: 'external_wallet',
      externalAddress,
      internalAddress: existing.internalAddress,
    });
    return {
      token,
      profile: {
        userId: existing.userId,
        ownerType: 'external_wallet',
        externalAddress,
        internalAddress: existing.internalAddress,
        hasInternalWallet: true,
        createdAt: existing.createdAt,
      },
    };
  }

  const { address, privateKey } = generateGuaranteedUniqueWallet(vault);
  const now = new Date().toISOString();
  const userId = crypto.randomUUID();

  const created: StoredInternalWalletUser = {
    userId,
    ownerType: 'external_wallet',
    linkedExternalAddress: externalAddress,
    internalAddress: address,
    privateKey,
    createdAt: now,
    updatedAt: now,
  };
  vault.users.push(created);
  saveInternalWalletsVault(vault);

  const token = issueInternalWalletToken({
    sub: userId,
    ownerType: 'external_wallet',
    externalAddress,
    internalAddress: address,
  });

  return {
    token,
    profile: {
      userId,
      ownerType: 'external_wallet',
      externalAddress,
      internalAddress: address,
      hasInternalWallet: true,
      createdAt: now,
    },
  };
}

export function getInternalWalletProfileForSession(
  session: InternalWalletSessionPayload
): InternalWalletPublicProfile {
  const vault = loadInternalWalletsVault();
  const user = findUserForSession(vault, session);
  if (!user) {
    if (session.ownerType === 'external_wallet' && session.externalAddress && !session.internalAddress) {
      return {
        userId: session.sub,
        ownerType: 'external_wallet',
        externalAddress: session.externalAddress,
        internalAddress: null,
        hasInternalWallet: false,
      };
    }
    throw new Error('Sesión de wallet interna no encontrada.');
  }
  return {
    userId: user.userId,
    ownerType: user.ownerType,
    username: user.displayUsername || user.username,
    externalAddress: user.linkedExternalAddress,
    internalAddress: user.internalAddress,
    hasInternalWallet: true,
    createdAt: user.createdAt,
  };
}

/**
 * Strictly reveals ONLY the authenticated owner's private key.
 * For password accounts, requires re-entering the account password.
 */
export function revealInternalWalletPrivateKeyForOwner(
  session: InternalWalletSessionPayload,
  confirmPassword?: string
): { address: string; privateKey: string } {
  const vault = loadInternalWalletsVault();
  const user = findUserForSession(vault, session);
  if (!user) {
    throw new Error('No tienes una dirección interna activa o tu sesión no es válida.');
  }

  if (user.ownerType === 'password') {
    if (!confirmPassword || typeof confirmPassword !== 'string') {
      throw new Error('Confirma tu contraseña para mostrar tu clave privada.');
    }
    if (!user.passwordSalt || !user.passwordHash) {
      throw new Error('Cuenta sin credenciales válidas.');
    }
    const valid = verifyUserPassword(confirmPassword, user.passwordSalt, user.passwordHash);
    if (!valid) {
      throw new Error('Contraseña incorrecta. No se reveló la clave privada.');
    }
  }

  return {
    address: user.internalAddress,
    privateKey: user.privateKey,
  };
}

/**
 * Returns an ephemeral ethers.Wallet signer strictly bound to the authenticated session owner.
 * Private key never leaves server memory during transaction signing.
 */
export function getInternalWalletSignerForOwner(
  session: InternalWalletSessionPayload,
  provider?: ethers.Provider
): ethers.Wallet {
  const vault = loadInternalWalletsVault();
  const user = findUserForSession(vault, session);
  if (!user) {
    throw new Error('No tienes acceso a una wallet interna activa.');
  }
  const wallet = new ethers.Wallet(user.privateKey, provider);
  if (wallet.address.toLowerCase() !== user.internalAddress.toLowerCase()) {
    throw new Error('Error de verificación de dirección interna.');
  }
  return wallet;
}

/**
 * Permanently replaces the authenticated owner's internal wallet with a brand-new unique EVM wallet.
 * Requires explicit responsibility acknowledgement (and password confirmation for password accounts).
 * Old private key is overwritten and cannot be recovered by the platform.
 */
export function rotateInternalWalletForOwner(
  session: InternalWalletSessionPayload,
  acknowledgedResponsibility: boolean,
  confirmPassword?: string
): {
  token: string;
  profile: InternalWalletPublicProfile;
  previousAddress: string;
} {
  if (!acknowledgedResponsibility) {
    throw new Error(
      'Debes confirmar la advertencia y aceptar la responsabilidad de haber guardado tu clave actual antes de cambiar de billetera.'
    );
  }

  const vault = loadInternalWalletsVault();
  const user = findUserForSession(vault, session);
  if (!user) {
    throw new Error('Sesión de wallet interna inválida o sin dirección activa.');
  }

  if (user.ownerType === 'password') {
    if (!confirmPassword || typeof confirmPassword !== 'string') {
      throw new Error('Confirma tu contraseña para cambiar a una nueva billetera interna.');
    }
    if (!user.passwordSalt || !user.passwordHash) {
      throw new Error('Cuenta sin credenciales válidas.');
    }
    const valid = verifyUserPassword(confirmPassword, user.passwordSalt, user.passwordHash);
    if (!valid) {
      throw new Error('Contraseña incorrecta. No se realizó el cambio de billetera.');
    }
  }

  const previousAddress = user.internalAddress;
  const { address: newAddress, privateKey: newPrivateKey } = generateGuaranteedUniqueWallet(vault);
  const now = new Date().toISOString();

  const history = Array.isArray(user.previousAddresses) ? [...user.previousAddresses] : [];
  if (previousAddress && !history.includes(previousAddress)) {
    history.push(previousAddress);
  }

  user.previousAddresses = history;
  user.internalAddress = newAddress;
  user.privateKey = newPrivateKey;
  user.updatedAt = now;

  saveInternalWalletsVault(vault);

  const token = issueInternalWalletToken({
    sub: user.userId,
    ownerType: user.ownerType,
    username: user.displayUsername || user.username,
    externalAddress: user.linkedExternalAddress,
    internalAddress: newAddress,
  });

  return {
    token,
    previousAddress,
    profile: {
      userId: user.userId,
      ownerType: user.ownerType,
      username: user.displayUsername || user.username,
      externalAddress: user.linkedExternalAddress,
      internalAddress: newAddress,
      hasInternalWallet: true,
      createdAt: user.createdAt,
    },
  };
}

export const PERSISTENT_COOKIE_TTL_SECONDS = 60 * 60 * 24 * 365; // 1 year

/**
 * Creates a brand-new passwordless browser-bound Internal Wallet where the wallet itself IS the user identity.
 */
export function createBrowserInternalWallet(): {
  token: string;
  cookieToken: string;
  profile: InternalWalletPublicProfile;
} {
  const vault = loadInternalWalletsVault();
  const { address, privateKey } = generateGuaranteedUniqueWallet(vault);
  const now = new Date().toISOString();
  const userId = crypto.randomUUID();

  const newUser: StoredInternalWalletUser = {
    userId,
    ownerType: 'browser_wallet',
    internalAddress: address,
    privateKey,
    createdAt: now,
    updatedAt: now,
  };

  vault.users.push(newUser);
  saveInternalWalletsVault(vault);

  const sessionBase = {
    sub: userId,
    ownerType: 'browser_wallet' as const,
    internalAddress: address,
  };
  const token = issueInternalWalletToken(sessionBase);
  const cookieToken = issueInternalWalletToken(sessionBase, PERSISTENT_COOKIE_TTL_SECONDS);

  return {
    token,
    cookieToken,
    profile: {
      userId,
      ownerType: 'browser_wallet',
      internalAddress: address,
      hasInternalWallet: true,
      createdAt: now,
    },
  };
}

/**
 * Imports or restores access to an Internal Wallet using its private key (wallet itself is the user identity).
 * Never duplicates an existing browser_wallet record and refuses importing the system bridge custody key.
 */
export function importBrowserInternalWalletByPrivateKey(rawPrivateKey: string): {
  token: string;
  cookieToken: string;
  profile: InternalWalletPublicProfile;
} {
  const trimmed = String(rawPrivateKey || '').trim();
  const normalizedKey = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalizedKey)) {
    throw new Error('La clave privada debe tener 64 caracteres hexadecimales válidos.');
  }

  let wallet: ethers.Wallet;
  try {
    wallet = new ethers.Wallet(normalizedKey);
  } catch {
    throw new Error('Clave privada inválida.');
  }

  const address = ethers.getAddress(wallet.address);

  // Prevent importing the platform bridge custody wallet
  try {
    const custody = getInternalCustodyPublicInfo();
    if (custody?.address && custody.address.toLowerCase() === address.toLowerCase()) {
      throw new Error('Esta dirección está reservada por la plataforma.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('reservada')) throw err;
  }

  const vault = loadInternalWalletsVault();

  // If this exact browser_wallet already exists, restore it seamlessly without duplicating
  const existing = vault.users.find(
    (u) =>
      u.ownerType === 'browser_wallet' &&
      u.internalAddress.toLowerCase() === address.toLowerCase()
  );

  if (existing) {
    const sessionBase = {
      sub: existing.userId,
      ownerType: 'browser_wallet' as const,
      internalAddress: existing.internalAddress,
    };
    return {
      token: issueInternalWalletToken(sessionBase),
      cookieToken: issueInternalWalletToken(sessionBase, PERSISTENT_COOKIE_TTL_SECONDS),
      profile: {
        userId: existing.userId,
        ownerType: 'browser_wallet',
        internalAddress: existing.internalAddress,
        hasInternalWallet: true,
        createdAt: existing.createdAt,
      },
    };
  }

  // Also check if another ownerType already owns this exact address
  const collision = vault.users.find(
    (u) => u.internalAddress.toLowerCase() === address.toLowerCase()
  );
  if (collision) {
    const sessionBase = {
      sub: collision.userId,
      ownerType: collision.ownerType,
      username: collision.displayUsername || collision.username,
      externalAddress: collision.linkedExternalAddress,
      internalAddress: collision.internalAddress,
    };
    return {
      token: issueInternalWalletToken(sessionBase),
      cookieToken: issueInternalWalletToken(sessionBase, PERSISTENT_COOKIE_TTL_SECONDS),
      profile: {
        userId: collision.userId,
        ownerType: collision.ownerType,
        username: collision.displayUsername || collision.username,
        externalAddress: collision.linkedExternalAddress,
        internalAddress: collision.internalAddress,
        hasInternalWallet: true,
        createdAt: collision.createdAt,
      },
    };
  }

  const now = new Date().toISOString();
  const userId = crypto.randomUUID();
  const newUser: StoredInternalWalletUser = {
    userId,
    ownerType: 'browser_wallet',
    internalAddress: address,
    privateKey: wallet.privateKey,
    createdAt: now,
    updatedAt: now,
  };
  vault.users.push(newUser);
  saveInternalWalletsVault(vault);

  const sessionBase = {
    sub: userId,
    ownerType: 'browser_wallet' as const,
    internalAddress: address,
  };
  return {
    token: issueInternalWalletToken(sessionBase),
    cookieToken: issueInternalWalletToken(sessionBase, PERSISTENT_COOKIE_TTL_SECONDS),
    profile: {
      userId,
      ownerType: 'browser_wallet',
      internalAddress: address,
      hasInternalWallet: true,
      createdAt: now,
    },
  };
}

/**
 * Validates a persistent HttpOnly cookie session token against the encrypted vault
 * and issues a fresh short-lived in-memory Bearer token + public profile.
 */
export function refreshInternalWalletSessionFromToken(
  session: InternalWalletSessionPayload
): {
  token: string;
  cookieToken: string;
  profile: InternalWalletPublicProfile;
} | null {
  const vault = loadInternalWalletsVault();
  const user = findUserForSession(vault, session);
  if (!user) return null;

  const sessionBase = {
    sub: user.userId,
    ownerType: user.ownerType,
    username: user.displayUsername || user.username,
    externalAddress: user.linkedExternalAddress,
    internalAddress: user.internalAddress,
  };
  return {
    token: issueInternalWalletToken(sessionBase),
    cookieToken: issueInternalWalletToken(sessionBase, PERSISTENT_COOKIE_TTL_SECONDS),
    profile: {
      userId: user.userId,
      ownerType: user.ownerType,
      username: user.displayUsername || user.username,
      externalAddress: user.linkedExternalAddress,
      internalAddress: user.internalAddress,
      hasInternalWallet: true,
      createdAt: user.createdAt,
    },
  };
}


