import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ethers } from 'ethers';
import { Keypair, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import type {
  AdminVaultStatus,
  AdminWrappedCreationFlowMode,
  BridgeTransferFeeChargeTarget,
  BridgeTransferFeeCollectionMode,
  BridgeTransferFeeConfig,
  BridgeTransferFeeValueMode,
  ChainCreationFeeEntry,
  CreatedPlatformToken,
  CreationFeesConfig,
  EffectiveChainCreationFee,
  EncryptedEnvelope,
  EvmNetwork,
  ExchangeAssetDescriptor,
  ExchangeChainContract,
  ExchangeConfig,
  ExchangeOnChainTrade,
  ExchangePair,
  LedgerRecord,
  LockedAssetRecord,
  LockedAssetTxEntry,
  PlatformCatalogToken,
  SolidityCompilerProfile,
  TokenFactorySettings,
  WrappedTokenMapping,
} from '../src/types/blockchain.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const KEY_FILE = path.join(DATA_DIR, '.vault.key');
const ADMIN_VAULT_FILE = path.join(DATA_DIR, 'admin.vault.json');
const NETWORKS_FILE = path.join(DATA_DIR, 'networks.json');
const NETWORKS_BACKUP_FILE = path.join(DATA_DIR, 'networks.backup.json');
const LEDGER_FILE = path.join(DATA_DIR, 'ledger.json');
const CUSTODY_VAULT_FILE = path.join(DATA_DIR, 'custody.vault.json');
const SOLANA_CUSTODY_VAULT_FILE = path.join(DATA_DIR, 'solana-custody.vault.json');
const LOCKED_ASSETS_FILE = path.join(DATA_DIR, 'locked-assets.json');
const WRAPPED_REGISTRY_FILE = path.join(DATA_DIR, 'wrapped-registry.json');
const WRAPPED_REGISTRY_BACKUP_FILE = path.join(DATA_DIR, 'wrapped-registry.backup.json');
const CREATION_FEES_VAULT_FILE = path.join(DATA_DIR, 'creation-fees.vault.json');
const CREATION_FEES_BACKUP_FILE = path.join(DATA_DIR, 'creation-fees.backup.json');
const BRIDGE_TRANSFER_FEE_VAULT_FILE = path.join(DATA_DIR, 'bridge-transfer-fee.vault.json');
const BRIDGE_TRANSFER_FEE_BACKUP_FILE = path.join(DATA_DIR, 'bridge-transfer-fee.backup.json');
const EXCHANGE_VAULT_FILE = path.join(DATA_DIR, 'exchange.vault.json');
const EXCHANGE_BACKUP_FILE = path.join(DATA_DIR, 'exchange.backup.json');
const TOKEN_FACTORY_VAULT_FILE = path.join(DATA_DIR, 'token-factory.vault.json');
const TOKEN_FACTORY_BACKUP_FILE = path.join(DATA_DIR, 'token-factory.backup.json');

export function isValidSolanaAddress(value: string): boolean {
  if (!value || typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.startsWith('0x') || trimmed.length < 32 || trimmed.length > 48) return false;
  try {
    const pk = new PublicKey(trimmed);
    return pk.toBase58() === trimmed;
  } catch {
    return false;
  }
}

export function normalizeChainAddress(value: string): string {
  const trimmed = (value || '').trim();
  if (!trimmed || trimmed === 'NATIVE' || trimmed === ethers.ZeroAddress) {
    return 'NATIVE';
  }
  if (ethers.isAddress(trimmed)) {
    return ethers.getAddress(trimmed);
  }
  if (isValidSolanaAddress(trimmed)) {
    return new PublicKey(trimmed).toBase58();
  }
  throw new Error(`Dirección blockchain inválida: ${trimmed}`);
}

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
    // Some filesystems do not support fsync on directories; file fsync + rename already completed.
  }
}

function computeHmac(payload: string): string {
  const key = getMasterKey();
  return crypto.createHmac('sha256', key).update(payload).digest('hex');
}

function encryptAtRest(plaintextObj: unknown): {
  algorithm: 'aes-256-gcm';
  iv: string;
  authTag: string;
  ciphertext: string;
  integrityMac: string;
} {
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

function decryptAtRest<T>(blob: {
  algorithm?: string;
  iv?: string;
  authTag?: string;
  ciphertext?: string;
  integrityMac?: string;
}): T {
  if (
    !blob ||
    blob.algorithm !== 'aes-256-gcm' ||
    typeof blob.iv !== 'string' ||
    typeof blob.authTag !== 'string' ||
    typeof blob.ciphertext !== 'string' ||
    typeof blob.integrityMac !== 'string'
  ) {
    throw new Error('TAMPER_DETECTED: Estructura cifrada inválida o alterada.');
  }

  const macInput = `aes-256-gcm|${blob.iv}|${blob.authTag}|${blob.ciphertext}`;
  const expectedMac = computeHmac(macInput);
  const actualBuf = Buffer.from(blob.integrityMac, 'hex');
  const expectedBuf = Buffer.from(expectedMac, 'hex');

  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    throw new Error('TAMPER_DETECTED: La firma criptográfica del archivo fue alterada en disco.');
  }

  const key = getMasterKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(blob.authTag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, 'hex')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8')) as T;
}

/* ============================================================================
 * 1. SINGLE ADMIN ENCRYPTED VAULT (/data/admin.vault.json)
 * ============================================================================ */

interface AdminVaultPayload {
  role: 'SINGLE_ADMIN';
  passwordHash: string;
  passwordSalt: string;
  kdf: 'scrypt-16384-8-1';
  createdAt: string;
  updatedAt: string;
}

interface AdminVaultDiskFile {
  version: number;
  sealed: true;
  encryption: 'AES-256-GCM + HMAC-SHA256';
  payload: {
    algorithm: 'aes-256-gcm';
    iv: string;
    authTag: string;
    ciphertext: string;
    integrityMac: string;
  };
}

function hashPassword(password: string, saltHex?: string): { hash: string; salt: string } {
  const salt = saltHex || crypto.randomBytes(32).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return { hash: derived.toString('hex'), salt };
}

export function getAdminVaultStatus(): AdminVaultStatus {
  const networksCheck = readNetworksFileWithIntegrity();
  const activeCount = networksCheck.networks.filter((n) => n.active).length;

  if (!fs.existsSync(ADMIN_VAULT_FILE)) {
    return {
      initialized: false,
      integrityValid: true,
      tamperAlert: false,
      networksIntegrityValid: networksCheck.integrityValid,
      networkCount: networksCheck.networks.length,
      activeNetworkCount: activeCount,
      encryptionScheme: 'AES-256-GCM + Scrypt KDF + HMAC-SHA256',
      vaultFilePath: 'data/admin.vault.json',
      networksFilePath: 'data/networks.json',
    };
  }

  try {
    const raw = JSON.parse(fs.readFileSync(ADMIN_VAULT_FILE, 'utf8')) as AdminVaultDiskFile;
    const decrypted = decryptAtRest<AdminVaultPayload>(raw.payload);
    if (decrypted.role !== 'SINGLE_ADMIN' || !decrypted.passwordHash || !decrypted.passwordSalt) {
      throw new Error('TAMPER_DETECTED');
    }
    return {
      initialized: true,
      integrityValid: true,
      tamperAlert: false,
      networksIntegrityValid: networksCheck.integrityValid,
      networkCount: networksCheck.networks.length,
      activeNetworkCount: activeCount,
      encryptionScheme: 'AES-256-GCM + Scrypt KDF + HMAC-SHA256',
      vaultFilePath: 'data/admin.vault.json',
      networksFilePath: 'data/networks.json',
      updatedAt: decrypted.updatedAt,
    };
  } catch {
    return {
      initialized: true,
      integrityValid: false,
      tamperAlert: true,
      networksIntegrityValid: networksCheck.integrityValid,
      networkCount: networksCheck.networks.length,
      activeNetworkCount: activeCount,
      encryptionScheme: 'AES-256-GCM + Scrypt KDF + HMAC-SHA256',
      vaultFilePath: 'data/admin.vault.json',
      networksFilePath: 'data/networks.json',
    };
  }
}

export function initializeSingleAdmin(password: string): { createdAt: string } {
  if (fs.existsSync(ADMIN_VAULT_FILE)) {
    throw new Error('El administrador único ya está configurado. No se permite crear más cuentas.');
  }
  if (!password || password.length < 10) {
    throw new Error('La clave maestra del administrador debe tener al menos 10 caracteres.');
  }

  const now = new Date().toISOString();
  const { hash, salt } = hashPassword(password);
  const payload: AdminVaultPayload = {
    role: 'SINGLE_ADMIN',
    passwordHash: hash,
    passwordSalt: salt,
    kdf: 'scrypt-16384-8-1',
    createdAt: now,
    updatedAt: now,
  };

  const diskFile: AdminVaultDiskFile = {
    version: 1,
    sealed: true,
    encryption: 'AES-256-GCM + HMAC-SHA256',
    payload: encryptAtRest(payload),
  };

  atomicWriteJson(ADMIN_VAULT_FILE, diskFile);
  return { createdAt: now };
}

export function verifySingleAdminPassword(password: string): boolean {
  if (!fs.existsSync(ADMIN_VAULT_FILE)) {
    throw new Error('El administrador aún no ha sido inicializado.');
  }
  const raw = JSON.parse(fs.readFileSync(ADMIN_VAULT_FILE, 'utf8')) as AdminVaultDiskFile;
  const decrypted = decryptAtRest<AdminVaultPayload>(raw.payload);

  const candidate = hashPassword(password, decrypted.passwordSalt).hash;
  const expectedBuf = Buffer.from(decrypted.passwordHash, 'hex');
  const actualBuf = Buffer.from(candidate, 'hex');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function rotateAdminPassword(currentPassword: string, newPassword: string): { updatedAt: string } {
  if (!verifySingleAdminPassword(currentPassword)) {
    throw new Error('La clave actual es incorrecta.');
  }
  if (!newPassword || newPassword.length < 10) {
    throw new Error('La nueva clave maestra debe tener al menos 10 caracteres.');
  }

  const raw = JSON.parse(fs.readFileSync(ADMIN_VAULT_FILE, 'utf8')) as AdminVaultDiskFile;
  const existing = decryptAtRest<AdminVaultPayload>(raw.payload);
  const now = new Date().toISOString();
  const { hash, salt } = hashPassword(newPassword);

  const updated: AdminVaultPayload = {
    ...existing,
    passwordHash: hash,
    passwordSalt: salt,
    updatedAt: now,
  };

  const diskFile: AdminVaultDiskFile = {
    version: 1,
    sealed: true,
    encryption: 'AES-256-GCM + HMAC-SHA256',
    payload: encryptAtRest(updated),
  };

  atomicWriteJson(ADMIN_VAULT_FILE, diskFile);
  return { updatedAt: now };
}

/* ============================================================================
 * 2. ADMIN SIGNED SESSION TOKENS
 * ============================================================================ */

const SESSION_TTL_MS = 4 * 60 * 60 * 1000;

export function issueAdminSessionToken(): { token: string; expiresAt: string } {
  const exp = Date.now() + SESSION_TTL_MS;
  const nonce = crypto.randomBytes(16).toString('hex');
  const body = Buffer.from(JSON.stringify({ sub: 'SINGLE_ADMIN', exp, nonce })).toString('base64url');
  const sig = computeHmac(`session|${body}`);
  return {
    token: `${body}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyAdminSessionToken(token: string | undefined): boolean {
  if (!token || !token.includes('.')) return false;
  const [body, sig] = token.split('.');
  if (!body || !sig) return false;
  const expectedSig = computeHmac(`session|${body}`);
  const actualBuf = Buffer.from(sig, 'hex');
  const expectedBuf = Buffer.from(expectedSig, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return false;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      sub?: string;
      exp?: number;
    };
    return parsed.sub === 'SINGLE_ADMIN' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

/* ============================================================================
 * 3. CLIENT-SERVER ECDH P-256 + HKDF-SHA256 + AES-256-GCM TRANSPORT ENCRYPTION
 * ============================================================================ */

interface EcdhSession {
  aesKey: Buffer;
  expiresAt: number;
}

const ecdhSessions = new Map<string, EcdhSession>();

function pruneSessions(): void {
  const now = Date.now();
  for (const [id, s] of ecdhSessions.entries()) {
    if (s.expiresAt < now) {
      ecdhSessions.delete(id);
    }
  }
}

export function performCryptoHandshake(clientPublicKeyBase64: string): {
  sessionId: string;
  serverPublicKey: string;
  algorithm: string;
  expiresAt: string;
} {
  pruneSessions();
  const serverEcdh = crypto.createECDH('prime256v1');
  serverEcdh.generateKeys();

  const clientPubBuf = Buffer.from(clientPublicKeyBase64, 'base64');
  const sharedSecret = serverEcdh.computeSecret(clientPubBuf);

  const sessionId = crypto.randomBytes(16).toString('hex');
  const derivedKey = Buffer.from(
    crypto.hkdfSync(
      'sha256',
      sharedSecret,
      Buffer.from('terrabridge-ecdh-salt-v1', 'utf8'),
      Buffer.from(`terrabridge-session-${sessionId}`, 'utf8'),
      32
    )
  );

  const expiresAt = Date.now() + 2 * 60 * 60 * 1000;
  ecdhSessions.set(sessionId, { aesKey: derivedKey, expiresAt });

  return {
    sessionId,
    serverPublicKey: serverEcdh.getPublicKey().toString('base64'),
    algorithm: 'ECDH-P256 + HKDF-SHA256 + AES-256-GCM',
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

export function decryptClientEnvelope<T>(envelope: EncryptedEnvelope): {
  data: T;
  digest: string;
} {
  const session = ecdhSessions.get(envelope.sessionId);
  if (!session || session.expiresAt < Date.now()) {
    throw new Error('SESSION_EXPIRED: La sesión cifrada expiró. Renegociando canal seguro...');
  }

  const iv = Buffer.from(envelope.iv, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const authTag = Buffer.from(envelope.tag, 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', session.aesKey, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const plaintext = decrypted.toString('utf8');

  const actualDigest = crypto.createHash('sha256').update(plaintext, 'utf8').digest('hex');
  if (envelope.sha256 && envelope.sha256 !== actualDigest) {
    throw new Error('INTEGRITY_ERROR: El hash SHA-256 del paquete cifrado no coincide.');
  }

  return {
    data: JSON.parse(plaintext) as T,
    digest: actualDigest,
  };
}

/* ============================================================================
 * 4. PERSISTENT LOCAL JSON NETWORKS STORE (/data/networks.json)
 * ============================================================================ */

interface NetworksDiskFile {
  version: number;
  updatedAt: string;
  integrityAlgorithm: 'HMAC-SHA256';
  integrityMac: string;
  networks: EvmNetwork[];
}

const DEFAULT_EVM_NETWORKS: EvmNetwork[] = [
  {
    id: 'ethereum-mainnet',
    name: 'Ethereum Mainnet',
    shortName: 'Ethereum',
    chainId: 1,
    rpcUrl: 'https://eth.drpc.org',
    explorerUrl: 'https://etherscan.io',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    bridgeVaultAddress: '',
    wrappedTokenSupport: true,
    isTestnet: false,
    active: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'polygon-pos',
    name: 'Polygon PoS',
    shortName: 'Polygon',
    chainId: 137,
    rpcUrl: 'https://polygon.drpc.org',
    explorerUrl: 'https://polygonscan.com',
    nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
    bridgeVaultAddress: '',
    wrappedTokenSupport: true,
    isTestnet: false,
    active: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'bnb-smart-chain',
    name: 'BNB Smart Chain',
    shortName: 'BNB Chain',
    chainId: 56,
    rpcUrl: 'https://bsc-dataseed.binance.org',
    explorerUrl: 'https://bscscan.com',
    nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
    bridgeVaultAddress: '',
    wrappedTokenSupport: true,
    isTestnet: false,
    active: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'arbitrum-one',
    name: 'Arbitrum One',
    shortName: 'Arbitrum',
    chainId: 42161,
    rpcUrl: 'https://arb1.arbitrum.io/rpc',
    explorerUrl: 'https://arbiscan.io',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    bridgeVaultAddress: '',
    wrappedTokenSupport: true,
    isTestnet: false,
    active: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'optimism-mainnet',
    name: 'OP Mainnet',
    shortName: 'Optimism',
    chainId: 10,
    rpcUrl: 'https://mainnet.optimism.io',
    explorerUrl: 'https://optimistic.etherscan.io',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    bridgeVaultAddress: '',
    wrappedTokenSupport: true,
    isTestnet: false,
    active: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'base-mainnet',
    name: 'Base',
    shortName: 'Base',
    chainId: 8453,
    rpcUrl: 'https://mainnet.base.org',
    explorerUrl: 'https://basescan.org',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    bridgeVaultAddress: '',
    wrappedTokenSupport: true,
    isTestnet: false,
    active: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'avalanche-c-chain',
    name: 'Avalanche C-Chain',
    shortName: 'Avalanche',
    chainId: 43114,
    rpcUrl: 'https://api.avax.network/ext/bc/C/rpc',
    explorerUrl: 'https://snowtrace.io',
    nativeCurrency: { name: 'Avalanche', symbol: 'AVAX', decimals: 18 },
    bridgeVaultAddress: '',
    wrappedTokenSupport: true,
    isTestnet: false,
    active: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'ethereum-sepolia',
    name: 'Ethereum Sepolia',
    shortName: 'Sepolia',
    chainId: 11155111,
    chainType: 'evm',
    rpcUrl: 'https://sepolia.gateway.tenderly.co',
    explorerUrl: 'https://sepolia.etherscan.io',
    nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
    bridgeVaultAddress: '',
    wrappedTokenSupport: true,
    showInBridge: true,
    isTestnet: true,
    active: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'solana-mainnet',
    name: 'Solana Mainnet',
    shortName: 'Solana',
    chainId: 101,
    chainType: 'solana',
    rpcUrl: 'https://api.mainnet-beta.solana.com',
    explorerUrl: 'https://solscan.io',
    nativeCurrency: { name: 'Solana', symbol: 'SOL', decimals: 9 },
    bridgeVaultAddress: '',
    wrappedTokenSupport: true,
    showInBridge: true,
    isTestnet: false,
    active: true,
    updatedAt: new Date().toISOString(),
  },
];

const SOLANA_DEFAULT_NETWORK = DEFAULT_EVM_NETWORKS.find((n) => n.id === 'solana-mainnet')!;

function saveNetworksFile(networks: EvmNetwork[]): NetworksDiskFile {
  const updatedAt = new Date().toISOString();
  const serializedNetworks = JSON.stringify(networks);
  const integrityMac = computeHmac(`networks|v1|${updatedAt}|${serializedNetworks}`);
  const fileObj: NetworksDiskFile = {
    version: 2,
    updatedAt,
    integrityAlgorithm: 'HMAC-SHA256',
    integrityMac,
    networks,
  };
  atomicWriteJson(NETWORKS_FILE, fileObj);
  atomicWriteJson(NETWORKS_BACKUP_FILE, fileObj);
  return fileObj;
}

function tryParseNetworksDiskFile(filePath: string): {
  version: number;
  networks: EvmNetwork[];
  integrityValid: boolean;
  updatedAt: string;
} | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as NetworksDiskFile;
    if (!Array.isArray(raw.networks)) return null;
    const serialized = JSON.stringify(raw.networks);
    const expectedMac = computeHmac(`networks|v1|${raw.updatedAt}|${serialized}`);
    const actualBuf = Buffer.from(raw.integrityMac || '', 'hex');
    const expectedBuf = Buffer.from(expectedMac, 'hex');
    const valid =
      actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
    return {
      version: raw.version || 1,
      networks: raw.networks,
      integrityValid: valid,
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function readNetworksFileWithIntegrity(): {
  networks: EvmNetwork[];
  integrityValid: boolean;
  updatedAt: string;
} {
  ensureDataDir();

  const primary = tryParseNetworksDiskFile(NETWORKS_FILE);
  if (primary) {
    // One-time v1 -> v2 migration: append Solana Mainnet without touching any existing Admin networks
    if (
      primary.version < 2 &&
      !primary.networks.some(
        (n) => n.id === 'solana-mainnet' || n.chainType === 'solana' || n.chainId === 101
      )
    ) {
      const migrated = saveNetworksFile([
        ...primary.networks,
        { ...SOLANA_DEFAULT_NETWORK, updatedAt: new Date().toISOString() },
      ]);
      return {
        networks: migrated.networks,
        integrityValid: true,
        updatedAt: migrated.updatedAt,
      };
    }
    return {
      networks: primary.networks,
      integrityValid: primary.integrityValid,
      updatedAt: primary.updatedAt,
    };
  }

  // Crash recovery: if networks.json was lost or truncated on abrupt power-off, restore from backup
  const backup = tryParseNetworksDiskFile(NETWORKS_BACKUP_FILE);
  if (backup && backup.networks.length > 0) {
    const restored = saveNetworksFile(backup.networks);
    return {
      networks: restored.networks,
      integrityValid: true,
      updatedAt: restored.updatedAt,
    };
  }

  if (!fs.existsSync(NETWORKS_FILE) && !fs.existsSync(NETWORKS_BACKUP_FILE)) {
    const seeded = saveNetworksFile(DEFAULT_EVM_NETWORKS);
    return {
      networks: seeded.networks,
      integrityValid: true,
      updatedAt: seeded.updatedAt,
    };
  }

  return {
    networks: [],
    integrityValid: false,
    updatedAt: new Date().toISOString(),
  };
}

export function upsertNetwork(input: Omit<EvmNetwork, 'updatedAt'>): EvmNetwork[] {
  const current = readNetworksFileWithIntegrity().networks;
  const now = new Date().toISOString();
  const cleanId =
    input.id.trim() ||
    `${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${input.chainId}`;
  const isSolana =
    input.chainType === 'solana' ||
    Number(input.chainId) === 101 ||
    cleanId.toLowerCase().includes('solana');

  const nextItem: EvmNetwork = {
    ...input,
    id: cleanId,
    chainId: Number(input.chainId),
    chainType: isSolana ? 'solana' : 'evm',
    rpcUrl: input.rpcUrl.trim(),
    explorerUrl: input.explorerUrl.trim().replace(/\/+$/, ''),
    bridgeVaultAddress: input.bridgeVaultAddress.trim(),
    logoUri: (input.logoUri || '').trim(),
    showInBridge: input.showInBridge !== false,
    sponsorDestinationFee: Boolean(input.sponsorDestinationFee),
    nativeCurrency: {
      name: input.nativeCurrency.name.trim(),
      symbol: input.nativeCurrency.symbol.trim().toUpperCase(),
      decimals: Number(input.nativeCurrency.decimals) || (isSolana ? 9 : 18),
    },
    updatedAt: now,
  };

  const idx = current.findIndex((n) => n.id === cleanId);
  let nextList: EvmNetwork[];
  if (idx >= 0) {
    nextList = [...current];
    nextList[idx] = nextItem;
  } else {
    if (current.some((n) => n.chainId === nextItem.chainId)) {
      throw new Error(`Ya existe una red configurada con el Chain ID ${nextItem.chainId}.`);
    }
    nextList = [...current, nextItem];
  }

  saveNetworksFile(nextList);
  return nextList;
}

export function deleteNetworkById(id: string): EvmNetwork[] {
  const current = readNetworksFileWithIntegrity().networks;
  const nextList = current.filter((n) => n.id !== id);
  if (nextList.length === current.length) {
    throw new Error('No se encontró la red especificada.');
  }
  saveNetworksFile(nextList);
  return nextList;
}

/* ============================================================================
 * 5. ENCRYPTED TRANSACTION & ASSETS LEDGER (/data/ledger.json)
 * ============================================================================ */

interface EncryptedLedgerDiskFile {
  version: number;
  encryption: 'AES-256-GCM + HMAC-SHA256';
  payload: {
    algorithm: 'aes-256-gcm';
    iv: string;
    authTag: string;
    ciphertext: string;
    integrityMac: string;
  };
}

function readAllLedgerRecords(): LedgerRecord[] {
  ensureDataDir();
  if (!fs.existsSync(LEDGER_FILE)) {
    return [];
  }
  try {
    const raw = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8')) as EncryptedLedgerDiskFile;
    return decryptAtRest<LedgerRecord[]>(raw.payload);
  } catch {
    return [];
  }
}

function writeAllLedgerRecords(records: LedgerRecord[]): void {
  const diskFile: EncryptedLedgerDiskFile = {
    version: 1,
    encryption: 'AES-256-GCM + HMAC-SHA256',
    payload: encryptAtRest(records),
  };
  atomicWriteJson(LEDGER_FILE, diskFile);
}

export function getLedgerByWallet(walletAddress: string): LedgerRecord[] {
  const normalized = walletAddress.toLowerCase();
  return readAllLedgerRecords()
    .filter((r) => r.walletAddress.toLowerCase() === normalized)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function appendLedgerRecord(record: Omit<LedgerRecord, 'id' | 'createdAt'>): LedgerRecord {
  const all = readAllLedgerRecords();
  const fullRecord: LedgerRecord = {
    ...record,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };
  all.unshift(fullRecord);
  writeAllLedgerRecords(all.slice(0, 500));
  return fullRecord;
}

/* ============================================================================
 * 6. SEALED INTERNAL CUSTODY LOCK WALLET (/data/custody.vault.json)
 *    Private key is encrypted at rest (AES-256-GCM + HMAC-SHA256) and NEVER
 *    exposed to any user, admin, or API response.
 * ============================================================================ */

interface CustodyVaultPayload {
  role: 'INTERNAL_BRIDGE_CUSTODY_ONLY';
  address: string;
  privateKey: string;
  createdAt: string;
}

interface CustodyVaultDiskFile {
  version: number;
  sealed: true;
  nonExtractable: true;
  encryption: 'AES-256-GCM + HMAC-SHA256';
  publicAddress: string;
  payload: {
    algorithm: 'aes-256-gcm';
    iv: string;
    authTag: string;
    ciphertext: string;
    integrityMac: string;
  };
}

function ensureCustodyVault(): CustodyVaultDiskFile {
  ensureDataDir();
  if (!fs.existsSync(CUSTODY_VAULT_FILE)) {
    const wallet = ethers.Wallet.createRandom();
    const now = new Date().toISOString();
    const payload: CustodyVaultPayload = {
      role: 'INTERNAL_BRIDGE_CUSTODY_ONLY',
      address: wallet.address,
      privateKey: wallet.privateKey,
      createdAt: now,
    };
    const diskFile: CustodyVaultDiskFile = {
      version: 1,
      sealed: true,
      nonExtractable: true,
      encryption: 'AES-256-GCM + HMAC-SHA256',
      publicAddress: wallet.address,
      payload: encryptAtRest(payload),
    };
    atomicWriteJson(CUSTODY_VAULT_FILE, diskFile);
    return diskFile;
  }
  return JSON.parse(fs.readFileSync(CUSTODY_VAULT_FILE, 'utf8')) as CustodyVaultDiskFile;
}

export function getInternalCustodyPublicInfo(): {
  address: string;
  integrityValid: boolean;
} {
  try {
    const file = ensureCustodyVault();
    const decrypted = decryptAtRest<CustodyVaultPayload>(file.payload);
    const valid =
      decrypted.role === 'INTERNAL_BRIDGE_CUSTODY_ONLY' &&
      ethers.isAddress(decrypted.address) &&
      decrypted.address.toLowerCase() === file.publicAddress.toLowerCase();
    return {
      address: ethers.getAddress(decrypted.address),
      integrityValid: valid,
    };
  } catch {
    return {
      address: '',
      integrityValid: false,
    };
  }
}

/**
 * Strictly internal server-only signer accessor for automated verified bridge release.
 * Never returned to clients or logged.
 */
export function getInternalCustodySignerForRelease(
  provider: ethers.JsonRpcProvider
): ethers.Wallet {
  const file = ensureCustodyVault();
  const decrypted = decryptAtRest<CustodyVaultPayload>(file.payload);
  if (decrypted.role !== 'INTERNAL_BRIDGE_CUSTODY_ONLY' || !decrypted.privateKey) {
    throw new Error('TAMPER_DETECTED: La bóveda interna de custodia está alterada.');
  }
  return new ethers.Wallet(decrypted.privateKey, provider);
}

/**
 * Single-Admin authenticated accessor to inspect the private key of the unique,
 * permanent internal bridge custody wallet (address never changes).
 */
export function getInternalCustodyPrivateKeyForAdmin(): {
  address: string;
  privateKey: string;
} {
  const file = ensureCustodyVault();
  const decrypted = decryptAtRest<CustodyVaultPayload>(file.payload);
  if (
    decrypted.role !== 'INTERNAL_BRIDGE_CUSTODY_ONLY' ||
    !decrypted.privateKey ||
    !ethers.isAddress(decrypted.address)
  ) {
    throw new Error('TAMPER_DETECTED: La bóveda interna de custodia está alterada.');
  }
  return {
    address: ethers.getAddress(decrypted.address),
    privateKey: decrypted.privateKey,
  };
}

/* ============================================================================
 * 6B. SEALED PERMANENT SOLANA CUSTODY WALLET (/data/solana-custody.vault.json)
 *     Separate encrypted Ed25519 keypair so EVM custody wallet is never touched.
 * ============================================================================ */

interface SolanaCustodyVaultPayload {
  role: 'INTERNAL_SOLANA_BRIDGE_CUSTODY_ONLY';
  address: string;
  secretKeyBase58: string;
  createdAt: string;
}

interface SolanaCustodyVaultDiskFile {
  version: number;
  sealed: true;
  encryption: 'AES-256-GCM + HMAC-SHA256';
  publicAddress: string;
  payload: {
    algorithm: 'aes-256-gcm';
    iv: string;
    authTag: string;
    ciphertext: string;
    integrityMac: string;
  };
}

function ensureSolanaCustodyVault(): SolanaCustodyVaultDiskFile {
  ensureDataDir();
  if (!fs.existsSync(SOLANA_CUSTODY_VAULT_FILE)) {
    const kp = Keypair.generate();
    const address = kp.publicKey.toBase58();
    const secretKeyBase58 = bs58.encode(kp.secretKey);
    const now = new Date().toISOString();
    const payload: SolanaCustodyVaultPayload = {
      role: 'INTERNAL_SOLANA_BRIDGE_CUSTODY_ONLY',
      address,
      secretKeyBase58,
      createdAt: now,
    };
    const diskFile: SolanaCustodyVaultDiskFile = {
      version: 1,
      sealed: true,
      encryption: 'AES-256-GCM + HMAC-SHA256',
      publicAddress: address,
      payload: encryptAtRest(payload),
    };
    atomicWriteJson(SOLANA_CUSTODY_VAULT_FILE, diskFile);
    return diskFile;
  }
  return JSON.parse(
    fs.readFileSync(SOLANA_CUSTODY_VAULT_FILE, 'utf8')
  ) as SolanaCustodyVaultDiskFile;
}

export function getInternalSolanaCustodyPublicInfo(): {
  address: string;
  integrityValid: boolean;
} {
  try {
    const file = ensureSolanaCustodyVault();
    const decrypted = decryptAtRest<SolanaCustodyVaultPayload>(file.payload);
    const valid =
      decrypted.role === 'INTERNAL_SOLANA_BRIDGE_CUSTODY_ONLY' &&
      isValidSolanaAddress(decrypted.address) &&
      decrypted.address === file.publicAddress;
    return {
      address: decrypted.address,
      integrityValid: valid,
    };
  } catch {
    return {
      address: '',
      integrityValid: false,
    };
  }
}

export function getInternalSolanaCustodyKeypairForRelease(): Keypair {
  const file = ensureSolanaCustodyVault();
  const decrypted = decryptAtRest<SolanaCustodyVaultPayload>(file.payload);
  if (
    decrypted.role !== 'INTERNAL_SOLANA_BRIDGE_CUSTODY_ONLY' ||
    !decrypted.secretKeyBase58
  ) {
    throw new Error('TAMPER_DETECTED: La bóveda interna de Solana está alterada.');
  }
  return Keypair.fromSecretKey(bs58.decode(decrypted.secretKeyBase58));
}

export function getInternalSolanaCustodyPrivateKeyForAdmin(): {
  address: string;
  privateKeyBase58: string;
} {
  const file = ensureSolanaCustodyVault();
  const decrypted = decryptAtRest<SolanaCustodyVaultPayload>(file.payload);
  if (
    decrypted.role !== 'INTERNAL_SOLANA_BRIDGE_CUSTODY_ONLY' ||
    !decrypted.secretKeyBase58 ||
    !isValidSolanaAddress(decrypted.address)
  ) {
    throw new Error('TAMPER_DETECTED: La bóveda interna de Solana está alterada.');
  }
  return {
    address: decrypted.address,
    privateKeyBase58: decrypted.secretKeyBase58,
  };
}

/* ============================================================================
 * 7. ENCRYPTED LOCKED RESERVES LEDGER (/data/locked-assets.json)
 * ============================================================================ */

export interface OneTimeGasStipendRecord {
  chainId: number;
  recipientAddress: string;
  txHash: string;
  amountRaw: string;
  amountFormatted: string;
  symbol: string;
  timestamp: string;
}

interface LockedAssetsState {
  assets: LockedAssetRecord[];
  processedLockTxHashes: string[];
  processedReleaseTxHashes: string[];
  processedFeeTxHashes?: string[];
  paidGasStipendRecipients?: Record<string, OneTimeGasStipendRecord>;
}

interface LockedAssetsDiskFile {
  version: number;
  encryption: 'AES-256-GCM + HMAC-SHA256';
  payload: {
    algorithm: 'aes-256-gcm';
    iv: string;
    authTag: string;
    ciphertext: string;
    integrityMac: string;
  };
}

function readLockedAssetsState(): LockedAssetsState {
  ensureDataDir();
  if (!fs.existsSync(LOCKED_ASSETS_FILE)) {
    return {
      assets: [],
      processedLockTxHashes: [],
      processedReleaseTxHashes: [],
      processedFeeTxHashes: [],
      paidGasStipendRecipients: {},
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(LOCKED_ASSETS_FILE, 'utf8')) as LockedAssetsDiskFile;
    const parsed = decryptAtRest<LockedAssetsState>(raw.payload);
    return {
      ...parsed,
      processedFeeTxHashes: Array.isArray(parsed.processedFeeTxHashes)
        ? parsed.processedFeeTxHashes
        : [],
      paidGasStipendRecipients:
        parsed.paidGasStipendRecipients && typeof parsed.paidGasStipendRecipients === 'object'
          ? parsed.paidGasStipendRecipients
          : {},
    };
  } catch {
    return {
      assets: [],
      processedLockTxHashes: [],
      processedReleaseTxHashes: [],
      processedFeeTxHashes: [],
      paidGasStipendRecipients: {},
    };
  }
}

function writeLockedAssetsState(state: LockedAssetsState): void {
  const diskFile: LockedAssetsDiskFile = {
    version: 1,
    encryption: 'AES-256-GCM + HMAC-SHA256',
    payload: encryptAtRest(state),
  };
  atomicWriteJson(LOCKED_ASSETS_FILE, diskFile);
}

export function getAllLockedAssets(): LockedAssetRecord[] {
  return readLockedAssetsState().assets;
}

export function isLockTxAlreadyProcessed(txHash: string): boolean {
  return readLockedAssetsState().processedLockTxHashes.includes(txHash.toLowerCase());
}

export function isReleaseReturnTxAlreadyProcessed(txHash: string): boolean {
  return readLockedAssetsState().processedReleaseTxHashes.includes(txHash.toLowerCase());
}

export function isDestFeeTxAlreadyProcessed(txHash: string): boolean {
  const state = readLockedAssetsState();
  return (state.processedFeeTxHashes || []).includes(txHash.toLowerCase());
}

export function markDestFeeTxProcessed(txHash: string): void {
  const state = readLockedAssetsState();
  const normalized = txHash.toLowerCase();
  const list = state.processedFeeTxHashes || [];
  if (!list.includes(normalized)) {
    list.push(normalized);
    state.processedFeeTxHashes = list;
    writeLockedAssetsState(state);
  }
}

function buildOneTimeGasStipendKey(chainId: number, recipientAddress: string): string {
  const trimmed = recipientAddress.trim();
  const normalizedAddr = ethers.isAddress(trimmed) ? trimmed.toLowerCase() : trimmed;
  return `${Number(chainId)}:${normalizedAddr}`;
}

export function hasReceivedOneTimeGasStipend(chainId: number, recipientAddress: string): boolean {
  if (!recipientAddress || !recipientAddress.trim()) return true;
  const state = readLockedAssetsState();
  const key = buildOneTimeGasStipendKey(chainId, recipientAddress);
  return Boolean(state.paidGasStipendRecipients?.[key]);
}

export function recordOneTimeGasStipendSent(params: {
  chainId: number;
  recipientAddress: string;
  txHash: string;
  amountRaw: bigint;
  amountFormatted: string;
  symbol: string;
}): OneTimeGasStipendRecord {
  const state = readLockedAssetsState();
  const key = buildOneTimeGasStipendKey(params.chainId, params.recipientAddress);
  const map = state.paidGasStipendRecipients || {};
  const record: OneTimeGasStipendRecord = {
    chainId: Number(params.chainId),
    recipientAddress: params.recipientAddress.trim(),
    txHash: params.txHash,
    amountRaw: params.amountRaw.toString(),
    amountFormatted: params.amountFormatted,
    symbol: params.symbol,
    timestamp: new Date().toISOString(),
  };
  map[key] = record;
  state.paidGasStipendRecipients = map;
  writeLockedAssetsState(state);
  return record;
}

export function recordVerifiedAssetLock(params: {
  chainId: number;
  chainName: string;
  assetKind: 'native' | 'erc20';
  tokenAddress: string;
  symbol: string;
  name: string;
  decimals: number;
  amountRaw: bigint;
  txHash: string;
  userAddress: string;
  destinationChainId: number;
  destinationChainName: string;
}): LockedAssetRecord {
  const state = readLockedAssetsState();
  const normalizedTx = params.txHash.toLowerCase();
  const normalizedToken =
    params.assetKind === 'native' ? 'NATIVE' : normalizeChainAddress(params.tokenAddress);
  const key = `${params.chainId}:${normalizedToken}`;

  if (state.processedLockTxHashes.includes(normalizedTx)) {
    const existing = state.assets.find((a) => a.key === key);
    if (existing) return existing;
  }

  const now = new Date().toISOString();
  const amountFormatted = ethers.formatUnits(params.amountRaw, params.decimals);
  const txEntry: LockedAssetTxEntry = {
    txHash: params.txHash,
    direction: 'lock',
    amountFormatted,
    amountRaw: params.amountRaw.toString(),
    userAddress: normalizeChainAddress(params.userAddress),
    counterpartyChainId: params.destinationChainId,
    counterpartyChainName: params.destinationChainName,
    timestamp: now,
  };

  let record = state.assets.find((a) => a.key === key);
  if (!record) {
    record = {
      key,
      chainId: params.chainId,
      chainName: params.chainName,
      assetKind: params.assetKind,
      tokenAddress: normalizedToken,
      symbol: params.symbol,
      name: params.name,
      decimals: params.decimals,
      totalLockedRaw: params.amountRaw.toString(),
      totalReleasedRaw: '0',
      availableLockedRaw: params.amountRaw.toString(),
      totalLockedFormatted: amountFormatted,
      totalReleasedFormatted: '0',
      availableLockedFormatted: amountFormatted,
      updatedAt: now,
      recentTxs: [txEntry],
    };
    state.assets.unshift(record);
  } else {
    const nextLocked = BigInt(record.totalLockedRaw) + params.amountRaw;
    const nextReleased = BigInt(record.totalReleasedRaw);
    const nextAvail = nextLocked > nextReleased ? nextLocked - nextReleased : 0n;
    record.totalLockedRaw = nextLocked.toString();
    record.availableLockedRaw = nextAvail.toString();
    record.totalLockedFormatted = ethers.formatUnits(nextLocked, record.decimals);
    record.availableLockedFormatted = ethers.formatUnits(nextAvail, record.decimals);
    record.updatedAt = now;
    record.recentTxs = [txEntry, ...record.recentTxs].slice(0, 50);
  }

  state.processedLockTxHashes.push(normalizedTx);
  writeLockedAssetsState(state);
  return record;
}

export function recordVerifiedAssetRelease(params: {
  chainId: number;
  tokenAddress: string;
  amountRaw: bigint;
  returnTxHash: string;
  releaseTxHash: string;
  recipient: string;
  returnChainId: number;
  returnChainName: string;
}): LockedAssetRecord | null {
  const state = readLockedAssetsState();
  const normalizedToken =
    params.tokenAddress === 'NATIVE' ? 'NATIVE' : normalizeChainAddress(params.tokenAddress);
  const key = `${params.chainId}:${normalizedToken}`;
  const record = state.assets.find((a) => a.key === key);
  const now = new Date().toISOString();

  state.processedReleaseTxHashes.push(params.returnTxHash.toLowerCase());

  if (record) {
    const nextReleased = BigInt(record.totalReleasedRaw) + params.amountRaw;
    const totalLocked = BigInt(record.totalLockedRaw);
    const nextAvail = totalLocked > nextReleased ? totalLocked - nextReleased : 0n;
    record.totalReleasedRaw = nextReleased.toString();
    record.availableLockedRaw = nextAvail.toString();
    record.totalReleasedFormatted = ethers.formatUnits(nextReleased, record.decimals);
    record.availableLockedFormatted = ethers.formatUnits(nextAvail, record.decimals);
    record.updatedAt = now;
    const releaseEntry: LockedAssetTxEntry = {
      txHash: params.releaseTxHash,
      direction: 'release',
      amountFormatted: ethers.formatUnits(params.amountRaw, record.decimals),
      amountRaw: params.amountRaw.toString(),
      userAddress: normalizeChainAddress(params.recipient),
      counterpartyChainId: params.returnChainId,
      counterpartyChainName: params.returnChainName,
      timestamp: now,
    };
    record.recentTxs = [releaseEntry, ...record.recentTxs].slice(0, 50);
  }

  writeLockedAssetsState(state);
  return record || null;
}

/* ============================================================================
 * 8. PERSISTENT WRAPPED TOKEN REGISTRY (/data/wrapped-registry.json)
 *    Prevents creating a Wrapped of a Wrapped and maps bidirectional pairs
 *    for Puente Directo (Origin <-> Wrapped).
 * ============================================================================ */

interface WrappedRegistryDiskFile {
  version: number;
  updatedAt: string;
  integrityMac: string;
  mappings: WrappedTokenMapping[];
}

function saveWrappedRegistry(mappings: WrappedTokenMapping[]): void {
  const updatedAt = new Date().toISOString();
  const integrityMac = computeHmac(`wrapped-registry|v1|${updatedAt}|${JSON.stringify(mappings)}`);
  const fileObj: WrappedRegistryDiskFile = {
    version: 1,
    updatedAt,
    integrityMac,
    mappings,
  };
  atomicWriteJson(WRAPPED_REGISTRY_FILE, fileObj);
  atomicWriteJson(WRAPPED_REGISTRY_BACKUP_FILE, fileObj);
}

function tryReadWrappedRegistry(filePath: string): WrappedTokenMapping[] | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as WrappedRegistryDiskFile;
    if (!Array.isArray(raw.mappings)) return null;
    return raw.mappings.map((m) => ({
      ...m,
      logoUri: (m.logoUri || '').trim(),
      enabledForBridge: m.enabledForBridge !== false,
    }));
  } catch {
    return null;
  }
}

export function getAllWrappedMappings(): WrappedTokenMapping[] {
  ensureDataDir();
  const primary = tryReadWrappedRegistry(WRAPPED_REGISTRY_FILE);
  if (primary) return primary;
  const backup = tryReadWrappedRegistry(WRAPPED_REGISTRY_BACKUP_FILE);
  if (backup) {
    saveWrappedRegistry(backup);
    return backup;
  }
  return [];
}

export function findWrappedMappingByWrappedContract(
  wrappedChainId: number,
  wrappedContractAddress: string,
  options?: { originChainId?: number; onlySyntheticWrapped?: boolean }
): WrappedTokenMapping | undefined {
  const trimmed = (wrappedContractAddress || '').trim();
  if (!ethers.isAddress(trimmed) && !isValidSolanaAddress(trimmed)) return undefined;
  const target = trimmed.toLowerCase();
  return getAllWrappedMappings().find((m) => {
    if (m.wrappedChainId !== Number(wrappedChainId)) return false;
    if (m.wrappedContractAddress.toLowerCase() !== target) return false;
    if (options?.originChainId !== undefined && m.originChainId !== Number(options.originChainId)) {
      return false;
    }
    if (options?.onlySyntheticWrapped && m.isLinkedExistingPair) {
      return false;
    }
    return true;
  });
}

export function findWrappedMappingByOriginAndDest(
  originChainId: number,
  originTokenAddress: string,
  wrappedChainId: number
): WrappedTokenMapping | undefined {
  let normalizedOrigin: string;
  if (originTokenAddress === 'NATIVE' || originTokenAddress === ethers.ZeroAddress) {
    normalizedOrigin = 'NATIVE';
  } else {
    const rawOrigin: unknown = originTokenAddress;
    normalizedOrigin = ethers.isAddress(rawOrigin)
      ? ethers.getAddress(rawOrigin).toLowerCase()
      : originTokenAddress.trim().toLowerCase();
  }

  return getAllWrappedMappings().find(
    (m) =>
      m.originChainId === Number(originChainId) &&
      m.wrappedChainId === Number(wrappedChainId) &&
      (m.originTokenAddress === 'NATIVE'
        ? normalizedOrigin === 'NATIVE'
        : m.originTokenAddress.toLowerCase() === normalizedOrigin)
  );
}

export function registerWrappedTokenMapping(
  input: Omit<WrappedTokenMapping, 'id' | 'createdAt'>
): WrappedTokenMapping {
  const all = getAllWrappedMappings();
  const wrappedAddr = normalizeChainAddress(input.wrappedContractAddress);
  const originAddr =
    input.originAssetKind === 'native' ||
    input.originTokenAddress === 'NATIVE' ||
    input.originTokenAddress === ethers.ZeroAddress
      ? 'NATIVE'
      : normalizeChainAddress(input.originTokenAddress);

  // Guard: forbid creating a new synthetic Wrapped from another synthetic Wrapped token
  if (
    !input.isLinkedExistingPair &&
    originAddr !== 'NATIVE' &&
    all.some(
      (m) =>
        !m.isLinkedExistingPair &&
        m.wrappedChainId === Number(input.originChainId) &&
        m.wrappedContractAddress.toLowerCase() === originAddr.toLowerCase()
    )
  ) {
    throw new Error(
      'No se permite crear un token Wrapped a partir de otro token Wrapped ya existente.'
    );
  }

  const existing = all.find(
    (m) =>
      m.originChainId === Number(input.originChainId) &&
      m.originTokenAddress.toLowerCase() === originAddr.toLowerCase() &&
      m.wrappedChainId === Number(input.wrappedChainId) &&
      m.wrappedContractAddress.toLowerCase() === wrappedAddr.toLowerCase()
  );
  if (existing) {
    existing.originSymbol = input.originSymbol || existing.originSymbol;
    existing.originName = input.originName || existing.originName;
    existing.originDecimals = Number(input.originDecimals) || existing.originDecimals;
    existing.wrappedSymbol = input.wrappedSymbol || existing.wrappedSymbol;
    existing.wrappedName = input.wrappedName || existing.wrappedName;
    if (input.wrappedDecimals !== undefined) {
      existing.wrappedDecimals = Number(input.wrappedDecimals);
    }
    if (input.isLinkedExistingPair !== undefined) {
      existing.isLinkedExistingPair = Boolean(input.isLinkedExistingPair);
    }
    if (input.logoUri !== undefined && input.logoUri.trim()) {
      existing.logoUri = input.logoUri.trim();
    }
    if (input.enabledForBridge !== undefined) {
      existing.enabledForBridge = input.enabledForBridge !== false;
    }
    saveWrappedRegistry(all);
    return existing;
  }

  const entry: WrappedTokenMapping = {
    ...input,
    id: crypto.randomUUID(),
    originTokenAddress: originAddr,
    wrappedContractAddress: wrappedAddr,
    wrappedDecimals:
      input.wrappedDecimals !== undefined
        ? Number(input.wrappedDecimals)
        : Number(input.originDecimals) || 18,
    isLinkedExistingPair: Boolean(input.isLinkedExistingPair),
    logoUri: (input.logoUri || '').trim(),
    enabledForBridge: input.enabledForBridge !== false,
    createdAt: new Date().toISOString(),
  };

  all.unshift(entry);
  saveWrappedRegistry(all);
  return entry;
}

export function updateWrappedTokenMapping(
  id: string,
  patch: { enabledForBridge?: boolean; logoUri?: string }
): WrappedTokenMapping[] {
  const all = getAllWrappedMappings();
  const idx = all.findIndex((m) => m.id === id);
  if (idx < 0) {
    throw new Error('Token Wrapped no encontrado en el registro.');
  }
  if (typeof patch.enabledForBridge === 'boolean') {
    all[idx].enabledForBridge = patch.enabledForBridge;
  }
  if (typeof patch.logoUri === 'string') {
    all[idx].logoUri = patch.logoUri.trim();
  }
  saveWrappedRegistry(all);
  return all;
}

export function deleteWrappedTokenMapping(id: string): WrappedTokenMapping[] {
  const all = getAllWrappedMappings();
  const idx = all.findIndex((m) => m.id === id);
  if (idx < 0) {
    throw new Error('Token Wrapped o ruta del puente no encontrado en el registro.');
  }
  const filtered = all.filter((m) => m.id !== id);
  saveWrappedRegistry(filtered);
  return filtered;
}

/* ============================================================================
 * 9. ENCRYPTED CREATION FEES VAULT (/data/creation-fees.vault.json)
 *    AES-256-GCM + HMAC-SHA256 tamper-evident storage for Admin-configured
 *    additional native fees for Token & Smart Contract creation per network.
 *    Default: 0 (no additional fee charged unless configured by Admin).
 * ============================================================================ */

interface CreationFeesVaultState extends CreationFeesConfig {
  processedFeePaymentTxHashes: string[];
}

interface CreationFeesVaultDiskFile {
  version: number;
  encryption: 'AES-256-GCM + HMAC-SHA256';
  payload: {
    algorithm: 'aes-256-gcm';
    iv: string;
    authTag: string;
    ciphertext: string;
    integrityMac: string;
  };
}

function emptyCreationFeesState(): CreationFeesVaultState {
  return {
    defaultEvmRecipient: '',
    defaultSolanaRecipient: '',
    perChain: {},
    updatedAt: '',
    processedFeePaymentTxHashes: [],
  };
}

function normalizeNonNegativeDecimalFee(raw: unknown, label: string): string {
  const str = String(raw ?? '0').trim().replace(/,/g, '.');
  if (!str || str === '0' || str === '0.0' || str === '0.00') {
    return '0';
  }
  if (!/^\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Cantidad de fee inválida para ${label}: "${str}". Usa un número decimal no negativo.`);
  }
  const num = Number(str);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`El fee para ${label} debe ser mayor o igual a cero.`);
  }
  if (num === 0) return '0';
  return str;
}

function readCreationFeesVaultState(): {
  state: CreationFeesVaultState;
  integrityValid: boolean;
  existsOnDisk: boolean;
} {
  ensureDataDir();
  const hasPrimary = fs.existsSync(CREATION_FEES_VAULT_FILE);
  const hasBackup = fs.existsSync(CREATION_FEES_BACKUP_FILE);
  if (!hasPrimary && !hasBackup) {
    return {
      state: emptyCreationFeesState(),
      integrityValid: true,
      existsOnDisk: false,
    };
  }

  const tryRead = (filePath: string): CreationFeesVaultState | null => {
    if (!fs.existsSync(filePath)) return null;
    try {
      const disk = JSON.parse(fs.readFileSync(filePath, 'utf8')) as CreationFeesVaultDiskFile;
      if (!disk?.payload) return null;
      const parsed = decryptAtRest<CreationFeesVaultState>(disk.payload);
      return {
        defaultEvmRecipient: typeof parsed.defaultEvmRecipient === 'string' ? parsed.defaultEvmRecipient : '',
        defaultSolanaRecipient:
          typeof parsed.defaultSolanaRecipient === 'string' ? parsed.defaultSolanaRecipient : '',
        perChain:
          parsed.perChain && typeof parsed.perChain === 'object' ? parsed.perChain : {},
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
        processedFeePaymentTxHashes: Array.isArray(parsed.processedFeePaymentTxHashes)
          ? parsed.processedFeePaymentTxHashes
          : [],
      };
    } catch {
      return null;
    }
  };

  const primary = tryRead(CREATION_FEES_VAULT_FILE);
  if (primary) {
    return { state: primary, integrityValid: true, existsOnDisk: true };
  }

  const backup = tryRead(CREATION_FEES_BACKUP_FILE);
  if (backup) {
    // Restore corrupted primary from verified encrypted backup
    writeCreationFeesVaultState(backup);
    return { state: backup, integrityValid: true, existsOnDisk: true };
  }

  return {
    state: emptyCreationFeesState(),
    integrityValid: false,
    existsOnDisk: true,
  };
}

function writeCreationFeesVaultState(state: CreationFeesVaultState): void {
  const diskFile: CreationFeesVaultDiskFile = {
    version: 1,
    encryption: 'AES-256-GCM + HMAC-SHA256',
    payload: encryptAtRest(state),
  };
  atomicWriteJson(CREATION_FEES_VAULT_FILE, diskFile);
  atomicWriteJson(CREATION_FEES_BACKUP_FILE, diskFile);
}

export function readCreationFeesConfigWithIntegrity(): {
  config: CreationFeesConfig;
  integrityValid: boolean;
  existsOnDisk: boolean;
} {
  const { state, integrityValid, existsOnDisk } = readCreationFeesVaultState();
  return {
    config: {
      defaultEvmRecipient: state.defaultEvmRecipient,
      defaultSolanaRecipient: state.defaultSolanaRecipient,
      perChain: state.perChain,
      updatedAt: state.updatedAt,
    },
    integrityValid,
    existsOnDisk,
  };
}

export function saveCreationFeesConfig(
  input: Omit<CreationFeesConfig, 'updatedAt'>
): CreationFeesConfig {
  const existing = readCreationFeesVaultState();
  const { networks } = readNetworksFileWithIntegrity();
  const networkByChainId = new Map<number, EvmNetwork>();
  for (const n of networks) {
    networkByChainId.set(Number(n.chainId), n);
  }

  const rawDefaultEvm = (input.defaultEvmRecipient || '').trim();
  const cleanDefaultEvm = rawDefaultEvm
    ? (() => {
        if (!ethers.isAddress(rawDefaultEvm)) {
          throw new Error('La dirección receptora EVM por defecto no es una dirección 0x válida.');
        }
        return ethers.getAddress(rawDefaultEvm);
      })()
    : '';

  const rawDefaultSol = (input.defaultSolanaRecipient || '').trim();
  const cleanDefaultSol = rawDefaultSol
    ? (() => {
        if (!isValidSolanaAddress(rawDefaultSol)) {
          throw new Error(
            'La dirección receptora Solana por defecto no es una dirección Base58 válida.'
          );
        }
        return new PublicKey(rawDefaultSol).toBase58();
      })()
    : '';

  const cleanPerChain: Record<string, ChainCreationFeeEntry> = {};
  const entries = input.perChain && typeof input.perChain === 'object' ? Object.values(input.perChain) : [];

  for (const entry of entries) {
    const cid = Number(entry.chainId);
    if (!Number.isFinite(cid) || cid <= 0) continue;
    const net = networkByChainId.get(cid);
    const isSol =
      net?.chainType === 'solana' ||
      cid === 101 ||
      cid === 102 ||
      cid === 103 ||
      (net?.id || '').toLowerCase().includes('solana');
    const netLabel = net ? net.name : `Chain ID ${cid}`;

    const tokenFee = normalizeNonNegativeDecimalFee(
      entry.tokenCreationFee,
      `crear token en ${netLabel}`
    );
    const contractFee = normalizeNonNegativeDecimalFee(
      entry.contractCreationFee,
      `crear contrato en ${netLabel}`
    );

    // Ensure decimal precision fits the chain's native decimals
    const nativeDecimals = net?.nativeCurrency?.decimals ?? (isSol ? 9 : 18);
    try {
      ethers.parseUnits(tokenFee, nativeDecimals);
      ethers.parseUnits(contractFee, nativeDecimals);
    } catch {
      throw new Error(
        `El fee configurado en ${netLabel} excede los ${nativeDecimals} decimales de su moneda nativa.`
      );
    }

    const rawRecipient = (entry.feeRecipientAddress || '').trim();
    let cleanRecipient = '';
    if (rawRecipient) {
      if (isSol) {
        if (!isValidSolanaAddress(rawRecipient)) {
          throw new Error(
            `La dirección receptora configurada para ${netLabel} no es una dirección Solana Base58 válida.`
          );
        }
        cleanRecipient = new PublicKey(rawRecipient).toBase58();
      } else {
        if (!ethers.isAddress(rawRecipient)) {
          throw new Error(
            `La dirección receptora configurada para ${netLabel} no es una dirección EVM 0x válida.`
          );
        }
        cleanRecipient = ethers.getAddress(rawRecipient);
      }
    }

    const effectiveRecipient = cleanRecipient || (isSol ? cleanDefaultSol : cleanDefaultEvm);
    if ((Number(tokenFee) > 0 || Number(contractFee) > 0) && !effectiveRecipient) {
      throw new Error(
        `Debes configurar una dirección receptora válida (${isSol ? 'Solana Base58' : 'EVM 0x'}) para cobrar fee adicional en ${netLabel}.`
      );
    }

    cleanPerChain[String(cid)] = {
      chainId: cid,
      tokenCreationFee: tokenFee,
      contractCreationFee: contractFee,
      feeRecipientAddress: cleanRecipient,
    };
  }

  const nextState: CreationFeesVaultState = {
    defaultEvmRecipient: cleanDefaultEvm,
    defaultSolanaRecipient: cleanDefaultSol,
    perChain: cleanPerChain,
    updatedAt: new Date().toISOString(),
    processedFeePaymentTxHashes: existing.state.processedFeePaymentTxHashes || [],
  };

  writeCreationFeesVaultState(nextState);

  return {
    defaultEvmRecipient: nextState.defaultEvmRecipient,
    defaultSolanaRecipient: nextState.defaultSolanaRecipient,
    perChain: nextState.perChain,
    updatedAt: nextState.updatedAt,
  };
}

export function getAllEffectiveCreationFees(): {
  fees: EffectiveChainCreationFee[];
  integrityValid: boolean;
} {
  const { networks } = readNetworksFileWithIntegrity();
  const { config, integrityValid } = readCreationFeesConfigWithIntegrity();

  const fees: EffectiveChainCreationFee[] = networks.map((net) => {
    const isSol =
      net.chainType === 'solana' ||
      net.chainId === 101 ||
      net.chainId === 102 ||
      net.chainId === 103 ||
      net.id.toLowerCase().includes('solana');
    const entry = config.perChain[String(net.chainId)];
    const effectiveRecipient =
      (entry?.feeRecipientAddress || '').trim() ||
      (isSol ? config.defaultSolanaRecipient : config.defaultEvmRecipient) ||
      '';
    return {
      chainId: net.chainId,
      chainType: isSol ? 'solana' : 'evm',
      nativeSymbol: net.nativeCurrency.symbol,
      nativeDecimals: net.nativeCurrency.decimals,
      tokenCreationFee: entry?.tokenCreationFee || '0',
      contractCreationFee: entry?.contractCreationFee || '0',
      feeRecipientAddress: effectiveRecipient,
    };
  });

  return { fees, integrityValid };
}

export function getEffectiveCreationFeeForChain(chainId: number): EffectiveChainCreationFee | null {
  const { fees, integrityValid } = getAllEffectiveCreationFees();
  if (!integrityValid) {
    throw new Error(
      'La bóveda cifrada de comisiones adicionales falló la verificación criptográfica HMAC-SHA256.'
    );
  }
  return fees.find((f) => f.chainId === Number(chainId)) || null;
}

export function isCreationFeePaymentTxProcessed(txHash: string): boolean {
  const { state } = readCreationFeesVaultState();
  return (state.processedFeePaymentTxHashes || []).includes(txHash.toLowerCase());
}

export function markCreationFeePaymentTxProcessed(txHash: string): void {
  const { state, integrityValid } = readCreationFeesVaultState();
  if (!integrityValid) return;
  const normalized = txHash.toLowerCase();
  const list = state.processedFeePaymentTxHashes || [];
  if (!list.includes(normalized)) {
    list.push(normalized);
    state.processedFeePaymentTxHashes = list;
    writeCreationFeesVaultState(state);
  }
}

/* ============================================================================
 * 10. ENCRYPTED BRIDGE TRANSFER FEE & WRAPPED PRE-CHECK VAULT
 *     (/data/bridge-transfer-fee.vault.json) — AES-256-GCM + HMAC-SHA256
 * ============================================================================ */

interface BridgeTransferFeeVaultState extends BridgeTransferFeeConfig {
  processedFeeTxHashes: string[];
}

function defaultBridgeTransferFeeState(): BridgeTransferFeeVaultState {
  return {
    enabled: false,
    valueMode: 'percentage',
    chargeTarget: 'source',
    collectionMode: 'included_in_tx',
    sourceFeeValue: '0',
    destinationFeeValue: '0',
    evmFeeRecipientAddress: '',
    solanaFeeRecipientAddress: '',
    wrappedCreationFlowMode: 'precheck_destination_first',
    updatedAt: '',
    processedFeeTxHashes: [],
  };
}

function readBridgeTransferFeeVaultState(): {
  state: BridgeTransferFeeVaultState;
  integrityValid: boolean;
  existsOnDisk: boolean;
} {
  ensureDataDir();
  const hasPrimary = fs.existsSync(BRIDGE_TRANSFER_FEE_VAULT_FILE);
  const hasBackup = fs.existsSync(BRIDGE_TRANSFER_FEE_BACKUP_FILE);
  if (!hasPrimary && !hasBackup) {
    return {
      state: defaultBridgeTransferFeeState(),
      integrityValid: true,
      existsOnDisk: false,
    };
  }

  const tryRead = (filePath: string): BridgeTransferFeeVaultState | null => {
    if (!fs.existsSync(filePath)) return null;
    try {
      const disk = JSON.parse(fs.readFileSync(filePath, 'utf8')) as CreationFeesVaultDiskFile;
      if (!disk?.payload) return null;
      const parsed = decryptAtRest<Partial<BridgeTransferFeeVaultState>>(disk.payload);
      const valueMode: BridgeTransferFeeValueMode =
        parsed.valueMode === 'fixed' ? 'fixed' : 'percentage';
      const chargeTarget: BridgeTransferFeeChargeTarget =
        parsed.chargeTarget === 'destination' || parsed.chargeTarget === 'both'
          ? parsed.chargeTarget
          : 'source';
      const collectionMode: BridgeTransferFeeCollectionMode =
        parsed.collectionMode === 'separate_prior_tx' ? 'separate_prior_tx' : 'included_in_tx';
      const wrappedCreationFlowMode: AdminWrappedCreationFlowMode =
        parsed.wrappedCreationFlowMode === 'legacy_lock_first'
          ? 'legacy_lock_first'
          : 'precheck_destination_first';

      return {
        enabled: Boolean(parsed.enabled),
        valueMode,
        chargeTarget,
        collectionMode,
        sourceFeeValue: typeof parsed.sourceFeeValue === 'string' ? parsed.sourceFeeValue : '0',
        destinationFeeValue:
          typeof parsed.destinationFeeValue === 'string' ? parsed.destinationFeeValue : '0',
        evmFeeRecipientAddress:
          typeof parsed.evmFeeRecipientAddress === 'string' ? parsed.evmFeeRecipientAddress : '',
        solanaFeeRecipientAddress:
          typeof parsed.solanaFeeRecipientAddress === 'string'
            ? parsed.solanaFeeRecipientAddress
            : '',
        wrappedCreationFlowMode,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
        processedFeeTxHashes: Array.isArray(parsed.processedFeeTxHashes)
          ? parsed.processedFeeTxHashes
          : [],
      };
    } catch {
      return null;
    }
  };

  const primary = tryRead(BRIDGE_TRANSFER_FEE_VAULT_FILE);
  if (primary) {
    return { state: primary, integrityValid: true, existsOnDisk: true };
  }

  const backup = tryRead(BRIDGE_TRANSFER_FEE_BACKUP_FILE);
  if (backup) {
    writeBridgeTransferFeeVaultState(backup);
    return { state: backup, integrityValid: true, existsOnDisk: true };
  }

  return {
    state: defaultBridgeTransferFeeState(),
    integrityValid: false,
    existsOnDisk: true,
  };
}

function writeBridgeTransferFeeVaultState(state: BridgeTransferFeeVaultState): void {
  const diskFile: CreationFeesVaultDiskFile = {
    version: 1,
    encryption: 'AES-256-GCM + HMAC-SHA256',
    payload: encryptAtRest(state),
  };
  atomicWriteJson(BRIDGE_TRANSFER_FEE_VAULT_FILE, diskFile);
  atomicWriteJson(BRIDGE_TRANSFER_FEE_BACKUP_FILE, diskFile);
}

export function readBridgeTransferFeeConfigWithIntegrity(): {
  config: BridgeTransferFeeConfig;
  integrityValid: boolean;
  existsOnDisk: boolean;
} {
  const { state, integrityValid, existsOnDisk } = readBridgeTransferFeeVaultState();
  const { processedFeeTxHashes: _ignored, ...config } = state;
  return {
    config,
    integrityValid,
    existsOnDisk,
  };
}

export function saveBridgeTransferFeeConfig(
  input: Partial<Omit<BridgeTransferFeeConfig, 'updatedAt'>>
): BridgeTransferFeeConfig {
  const existing = readBridgeTransferFeeVaultState();
  const prev = existing.state;

  const enabled = typeof input.enabled === 'boolean' ? input.enabled : prev.enabled;
  const valueMode: BridgeTransferFeeValueMode =
    input.valueMode === 'fixed' || input.valueMode === 'percentage'
      ? input.valueMode
      : prev.valueMode;
  const chargeTarget: BridgeTransferFeeChargeTarget =
    input.chargeTarget === 'source' ||
    input.chargeTarget === 'destination' ||
    input.chargeTarget === 'both'
      ? input.chargeTarget
      : prev.chargeTarget;
  const collectionMode: BridgeTransferFeeCollectionMode =
    input.collectionMode === 'included_in_tx' || input.collectionMode === 'separate_prior_tx'
      ? input.collectionMode
      : prev.collectionMode;
  const wrappedCreationFlowMode: AdminWrappedCreationFlowMode =
    input.wrappedCreationFlowMode === 'precheck_destination_first' ||
    input.wrappedCreationFlowMode === 'legacy_lock_first'
      ? input.wrappedCreationFlowMode
      : prev.wrappedCreationFlowMode;

  const sourceFeeValue = normalizeNonNegativeDecimalFee(
    input.sourceFeeValue ?? prev.sourceFeeValue,
    'cadena que envía (origen)'
  );
  const destinationFeeValue = normalizeNonNegativeDecimalFee(
    input.destinationFeeValue ?? prev.destinationFeeValue,
    'cadena que recibe (destino)'
  );

  if (valueMode === 'percentage') {
    const srcNum = Number(sourceFeeValue);
    const dstNum = Number(destinationFeeValue);
    if (srcNum >= 100 || dstNum >= 100) {
      throw new Error('El porcentaje de fee no puede ser igual o mayor al 100% del monto transferido.');
    }
    if (
      (chargeTarget === 'both' && srcNum + dstNum >= 100)
    ) {
      throw new Error(
        'La suma de los porcentajes de fee entre la cadena que envía y la que recibe debe ser menor al 100%.'
      );
    }
  }

  const rawEvmRecipient = String(
    input.evmFeeRecipientAddress ?? prev.evmFeeRecipientAddress ?? ''
  ).trim();
  const cleanEvmRecipient = rawEvmRecipient
    ? (() => {
        if (!ethers.isAddress(rawEvmRecipient)) {
          throw new Error(
            'La dirección receptora EVM para los fees del puente no es una dirección 0x válida.'
          );
        }
        return ethers.getAddress(rawEvmRecipient);
      })()
    : '';

  const rawSolRecipient = String(
    input.solanaFeeRecipientAddress ?? prev.solanaFeeRecipientAddress ?? ''
  ).trim();
  const cleanSolRecipient = rawSolRecipient
    ? (() => {
        if (!isValidSolanaAddress(rawSolRecipient)) {
          throw new Error(
            'La dirección receptora Solana para los fees del puente no es una dirección Base58 válida.'
          );
        }
        return new PublicKey(rawSolRecipient).toBase58();
      })()
    : '';

  const hasActiveSourceFee =
    (chargeTarget === 'source' || chargeTarget === 'both') && Number(sourceFeeValue) > 0;
  const hasActiveDestFee =
    (chargeTarget === 'destination' || chargeTarget === 'both') && Number(destinationFeeValue) > 0;

  if (enabled && (hasActiveSourceFee || hasActiveDestFee) && !cleanEvmRecipient && !cleanSolRecipient) {
    throw new Error(
      'Debes configurar al menos una dirección receptora válida (EVM 0x... o Solana Base58) donde se enviarán los fees cobrados.'
    );
  }

  const nextState: BridgeTransferFeeVaultState = {
    enabled,
    valueMode,
    chargeTarget,
    collectionMode,
    sourceFeeValue,
    destinationFeeValue,
    evmFeeRecipientAddress: cleanEvmRecipient,
    solanaFeeRecipientAddress: cleanSolRecipient,
    wrappedCreationFlowMode,
    updatedAt: new Date().toISOString(),
    processedFeeTxHashes: prev.processedFeeTxHashes || [],
  };

  writeBridgeTransferFeeVaultState(nextState);
  const { processedFeeTxHashes: _ignored, ...savedConfig } = nextState;
  return savedConfig;
}

export function isBridgeTransferFeeTxProcessed(txHash: string): boolean {
  const { state } = readBridgeTransferFeeVaultState();
  return (state.processedFeeTxHashes || []).includes(txHash.toLowerCase());
}

export function markBridgeTransferFeeTxProcessed(txHash: string): void {
  const { state, integrityValid } = readBridgeTransferFeeVaultState();
  if (!integrityValid) return;
  const normalized = txHash.toLowerCase();
  const list = state.processedFeeTxHashes || [];
  if (!list.includes(normalized)) {
    list.push(normalized);
    state.processedFeeTxHashes = list;
    writeBridgeTransferFeeVaultState(state);
  }
}

export function calculateBridgeTransferFeeBreakdown(params: {
  amountRaw: bigint;
  decimals: number;
  sourceIsSolana: boolean;
  destIsSolana: boolean;
}): {
  config: BridgeTransferFeeConfig;
  feeActive: boolean;
  sourceFeeActive: boolean;
  destFeeActive: boolean;
  sourceFeeRaw: bigint;
  destFeeRaw: bigint;
  totalFeeRaw: bigint;
  includedDeductionRaw: bigint;
  netDeliveredRaw: bigint;
  sourceFeeRecipient: string;
  destFeeRecipient: string;
} {
  const { config, integrityValid } = readBridgeTransferFeeConfigWithIntegrity();
  if (!integrityValid) {
    throw new Error(
      'La bóveda cifrada de comisiones de transferencia del puente falló la verificación HMAC-SHA256.'
    );
  }

  const sourceFeeRecipient = params.sourceIsSolana
    ? config.solanaFeeRecipientAddress
    : config.evmFeeRecipientAddress;
  const destFeeRecipient = params.destIsSolana
    ? config.solanaFeeRecipientAddress
    : config.evmFeeRecipientAddress;

  if (!config.enabled || params.amountRaw <= 0n) {
    return {
      config,
      feeActive: false,
      sourceFeeActive: false,
      destFeeActive: false,
      sourceFeeRaw: 0n,
      destFeeRaw: 0n,
      totalFeeRaw: 0n,
      includedDeductionRaw: 0n,
      netDeliveredRaw: params.amountRaw,
      sourceFeeRecipient,
      destFeeRecipient,
    };
  }

  const chargeSource = config.chargeTarget === 'source' || config.chargeTarget === 'both';
  const chargeDest = config.chargeTarget === 'destination' || config.chargeTarget === 'both';

  let sourceFeeRaw = 0n;
  if (chargeSource && Number(config.sourceFeeValue) > 0) {
    if (config.valueMode === 'percentage') {
      const ppm = BigInt(Math.max(0, Math.round(Number(config.sourceFeeValue) * 10000)));
      sourceFeeRaw = (params.amountRaw * ppm) / 1000000n;
    } else {
      try {
        sourceFeeRaw = ethers.parseUnits(config.sourceFeeValue, params.decimals);
      } catch {
        sourceFeeRaw = 0n;
      }
    }
  }

  let destFeeRaw = 0n;
  if (chargeDest && Number(config.destinationFeeValue) > 0) {
    if (config.valueMode === 'percentage') {
      const ppm = BigInt(Math.max(0, Math.round(Number(config.destinationFeeValue) * 10000)));
      destFeeRaw = (params.amountRaw * ppm) / 1000000n;
    } else {
      try {
        destFeeRaw = ethers.parseUnits(config.destinationFeeValue, params.decimals);
      } catch {
        destFeeRaw = 0n;
      }
    }
  }

  const sourceFeeActive = sourceFeeRaw > 0n && Boolean(sourceFeeRecipient);
  const destFeeActive = destFeeRaw > 0n && Boolean(destFeeRecipient);
  if (!sourceFeeActive) sourceFeeRaw = 0n;
  if (!destFeeActive) destFeeRaw = 0n;

  const totalFeeRaw = sourceFeeRaw + destFeeRaw;
  const feeActive = totalFeeRaw > 0n;
  const includedDeductionRaw =
    feeActive && config.collectionMode === 'included_in_tx' ? totalFeeRaw : 0n;
  const netDeliveredRaw =
    params.amountRaw > includedDeductionRaw ? params.amountRaw - includedDeductionRaw : 0n;

  return {
    config,
    feeActive,
    sourceFeeActive,
    destFeeActive,
    sourceFeeRaw,
    destFeeRaw,
    totalFeeRaw,
    includedDeductionRaw,
    netDeliveredRaw,
    sourceFeeRecipient,
    destFeeRecipient,
  };
}

/* ============================================================================
 * 11. ENCRYPTED WEB3 EXCHANGE VAULT (/data/exchange.vault.json)
 *     Stores Admin-configured Exchange fees (default 0.1% = 10 bps buy/sell),
 *     verified BlessOrderBookExchange contract addresses per chain, and
 *     authorized trading pairs (Token <-> Token or Native <-> Token).
 *     Encrypted at rest with AES-256-GCM + HMAC-SHA256 tamper protection.
 * ============================================================================ */

interface ExchangeVaultDiskFile {
  version: number;
  sealed: true;
  encryption: 'AES-256-GCM + HMAC-SHA256';
  payload: {
    algorithm: 'aes-256-gcm';
    iv: string;
    authTag: string;
    ciphertext: string;
    integrityMac: string;
  };
}

function sanitizeExchangeLogoUri(uri?: string): string | undefined {
  const trimmed = (uri || '').trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    lower.startsWith('ipfs://') ||
    lower.startsWith('data:image/svg+xml') ||
    lower.startsWith('data:image/png') ||
    lower.startsWith('data:image/jpeg') ||
    lower.startsWith('data:image/webp')
  ) {
    return trimmed.slice(0, 2048);
  }
  return undefined;
}

function createDefaultExchangeConfig(): ExchangeConfig {
  return {
    buyFeeBps: 10, // 0.10% por defecto
    sellFeeBps: 10, // 0.10% por defecto
    feeRecipientAddress: '',
    contractsByChain: {},
    pairs: [],
    updatedAt: new Date().toISOString(),
  };
}

function writeExchangeVaultState(state: ExchangeConfig): void {
  const diskFile: ExchangeVaultDiskFile = {
    version: 1,
    sealed: true,
    encryption: 'AES-256-GCM + HMAC-SHA256',
    payload: encryptAtRest(state),
  };
  atomicWriteJson(EXCHANGE_VAULT_FILE, diskFile);
  atomicWriteJson(EXCHANGE_BACKUP_FILE, diskFile);
}

export function readExchangeConfigWithIntegrity(): {
  config: ExchangeConfig;
  integrityValid: boolean;
} {
  ensureDataDir();
  if (!fs.existsSync(EXCHANGE_VAULT_FILE)) {
    const def = createDefaultExchangeConfig();
    writeExchangeVaultState(def);
    return { config: def, integrityValid: true };
  }

  try {
    const raw = JSON.parse(fs.readFileSync(EXCHANGE_VAULT_FILE, 'utf8')) as ExchangeVaultDiskFile;
    const dec = decryptAtRest<ExchangeConfig>(raw.payload);
    return {
      config: {
        buyFeeBps: Number.isFinite(Number(dec.buyFeeBps)) ? Number(dec.buyFeeBps) : 10,
        sellFeeBps: Number.isFinite(Number(dec.sellFeeBps)) ? Number(dec.sellFeeBps) : 10,
        feeRecipientAddress: dec.feeRecipientAddress || '',
        contractsByChain: dec.contractsByChain || {},
        pairs: Array.isArray(dec.pairs) ? dec.pairs : [],
        updatedAt: dec.updatedAt || new Date().toISOString(),
      },
      integrityValid: true,
    };
  } catch {
    if (fs.existsSync(EXCHANGE_BACKUP_FILE)) {
      try {
        const raw = JSON.parse(
          fs.readFileSync(EXCHANGE_BACKUP_FILE, 'utf8')
        ) as ExchangeVaultDiskFile;
        const dec = decryptAtRest<ExchangeConfig>(raw.payload);
        writeExchangeVaultState(dec);
        return { config: dec, integrityValid: true };
      } catch {
        // Both corrupted
      }
    }
    return { config: createDefaultExchangeConfig(), integrityValid: false };
  }
}

export function saveExchangeFees(input: {
  buyFeeBps: number;
  sellFeeBps: number;
  feeRecipientAddress?: string;
}): ExchangeConfig {
  const { config: prev, integrityValid } = readExchangeConfigWithIntegrity();
  if (!integrityValid) {
    throw new Error('La bóveda cifrada del Exchange falló la verificación de integridad.');
  }

  const buyBps = Math.round(Number(input.buyFeeBps));
  const sellBps = Math.round(Number(input.sellFeeBps));
  if (!Number.isFinite(buyBps) || buyBps < 0 || buyBps > 500) {
    throw new Error('La comisión de compra debe estar entre 0% y 5% (0 a 500 bps).');
  }
  if (!Number.isFinite(sellBps) || sellBps < 0 || sellBps > 500) {
    throw new Error('La comisión de venta debe estar entre 0% y 5% (0 a 500 bps).');
  }

  const rawRecipient = String(input.feeRecipientAddress ?? prev.feeRecipientAddress ?? '').trim();
  let cleanRecipient = '';
  if (rawRecipient) {
    if (!ethers.isAddress(rawRecipient)) {
      throw new Error('La dirección receptora de comisiones del Exchange no es una dirección 0x válida.');
    }
    cleanRecipient = ethers.getAddress(rawRecipient);
  }

  const next: ExchangeConfig = {
    ...prev,
    buyFeeBps: buyBps,
    sellFeeBps: sellBps,
    feeRecipientAddress: cleanRecipient,
    updatedAt: new Date().toISOString(),
  };
  writeExchangeVaultState(next);
  return next;
}

export function upsertExchangeChainContract(input: {
  chainId: number;
  chainName: string;
  contractAddress: string;
  compilerProfile?: SolidityCompilerProfile;
  deployTxHash?: string;
  deployedBy?: string;
}): ExchangeConfig {
  const { config: prev, integrityValid } = readExchangeConfigWithIntegrity();
  if (!integrityValid) {
    throw new Error('La bóveda cifrada del Exchange falló la verificación de integridad.');
  }
  if (!ethers.isAddress(input.contractAddress)) {
    throw new Error('La dirección del contrato del Exchange no es válida.');
  }
  const checksumContract = ethers.getAddress(input.contractAddress);
  const entry: ExchangeChainContract = {
    chainId: Number(input.chainId),
    chainName: input.chainName.trim(),
    contractAddress: checksumContract,
    compilerProfile: input.compilerProfile,
    deployTxHash: input.deployTxHash?.trim() || undefined,
    deployedBy:
      input.deployedBy && ethers.isAddress(input.deployedBy)
        ? ethers.getAddress(input.deployedBy)
        : undefined,
    deployedAt: new Date().toISOString(),
  };

  const next: ExchangeConfig = {
    ...prev,
    contractsByChain: {
      ...prev.contractsByChain,
      [String(entry.chainId)]: entry,
    },
    updatedAt: new Date().toISOString(),
  };
  writeExchangeVaultState(next);
  return next;
}

export function computeExchangePairIdServer(baseAddress: string, quoteAddress: string): string {
  const b =
    !baseAddress || baseAddress.toUpperCase() === 'NATIVE'
      ? ethers.ZeroAddress
      : ethers.getAddress(baseAddress);
  const q =
    !quoteAddress || quoteAddress.toUpperCase() === 'NATIVE'
      ? ethers.ZeroAddress
      : ethers.getAddress(quoteAddress);
  return ethers.solidityPackedKeccak256(['address', 'address'], [b, q]);
}

export function upsertExchangePair(input: {
  id?: string;
  chainId: number;
  chainName: string;
  base: ExchangeAssetDescriptor;
  quote: ExchangeAssetDescriptor;
  active?: boolean;
  onChainRegistered?: boolean;
}): { pair: ExchangePair; config: ExchangeConfig } {
  const { config: prev, integrityValid } = readExchangeConfigWithIntegrity();
  if (!integrityValid) {
    throw new Error('La bóveda cifrada del Exchange falló la verificación de integridad.');
  }

  const normalizeAsset = (a: ExchangeAssetDescriptor): ExchangeAssetDescriptor => {
    const kind = a.assetKind === 'native' ? 'native' : 'erc20';
    const addr =
      kind === 'native'
        ? 'NATIVE'
        : (() => {
            if (!ethers.isAddress(a.tokenAddress)) {
              throw new Error(`Dirección de contrato inválida para ${a.symbol || 'token'}.`);
            }
            return ethers.getAddress(a.tokenAddress);
          })();
    const dec = Math.max(0, Math.min(18, Math.round(Number(a.decimals) || 18)));
    return {
      assetKind: kind,
      tokenAddress: addr,
      symbol: (a.symbol || 'TKN').trim().toUpperCase().slice(0, 24),
      name: (a.name || a.symbol || 'Token').trim().slice(0, 64),
      decimals: dec,
      logoUri: sanitizeExchangeLogoUri(a.logoUri),
    };
  };

  const base = normalizeAsset(input.base);
  const quote = normalizeAsset(input.quote);

  if (
    base.assetKind === quote.assetKind &&
    base.tokenAddress.toLowerCase() === quote.tokenAddress.toLowerCase()
  ) {
    throw new Error('El activo Base y el activo de Cotización deben ser diferentes.');
  }

  const pairIdHex = computeExchangePairIdServer(base.tokenAddress, quote.tokenAddress);
  const now = new Date().toISOString();

  const existingIdx = prev.pairs.findIndex(
    (p) =>
      (input.id && p.id === input.id) ||
      (p.chainId === Number(input.chainId) &&
        p.pairIdHex.toLowerCase() === pairIdHex.toLowerCase())
  );

  const savedPair: ExchangePair = {
    id: existingIdx >= 0 ? prev.pairs[existingIdx].id : crypto.randomUUID(),
    pairIdHex,
    chainId: Number(input.chainId),
    chainName: input.chainName.trim(),
    base,
    quote,
    active: input.active !== undefined ? Boolean(input.active) : true,
    onChainRegistered:
      input.onChainRegistered !== undefined
        ? Boolean(input.onChainRegistered)
        : existingIdx >= 0
          ? prev.pairs[existingIdx].onChainRegistered
          : false,
    createdAt: existingIdx >= 0 ? prev.pairs[existingIdx].createdAt : now,
    updatedAt: now,
  };

  const nextPairs = [...prev.pairs];
  if (existingIdx >= 0) {
    nextPairs[existingIdx] = savedPair;
  } else {
    nextPairs.unshift(savedPair);
  }

  const nextConfig: ExchangeConfig = {
    ...prev,
    pairs: nextPairs,
    updatedAt: now,
  };
  writeExchangeVaultState(nextConfig);
  return { pair: savedPair, config: nextConfig };
}

export function deleteExchangePairById(pairId: string): ExchangeConfig {
  const { config: prev, integrityValid } = readExchangeConfigWithIntegrity();
  if (!integrityValid) {
    throw new Error('La bóveda cifrada del Exchange falló la verificación de integridad.');
  }
  const nextPairs = prev.pairs.filter((p) => p.id !== pairId);
  if (nextPairs.length === prev.pairs.length) {
    throw new Error('No se encontró el par especificado.');
  }
  const nextConfig: ExchangeConfig = {
    ...prev,
    pairs: nextPairs,
    updatedAt: new Date().toISOString(),
  };
  writeExchangeVaultState(nextConfig);
  return nextConfig;
}

/**
 * Builds a unified catalog of all tokens created on this platform (ERC-20 factory ledger,
 * Admin Wrapped tokens registry, and active networks' native currencies) with their icons,
 * so Admin can pick them with 1 click when creating Exchange trading pairs.
 */
export function getPlatformTokenCatalog(): PlatformCatalogToken[] {
  const networks = readNetworksFileWithIntegrity().networks;
  const evmNetworks = networks.filter((n) => n.chainType !== 'solana' && n.chainId !== 101);
  const netMap = new Map<number, EvmNetwork>();
  for (const n of evmNetworks) {
    netMap.set(n.chainId, n);
  }

  const seen = new Map<string, PlatformCatalogToken>();

  const addEntry = (item: PlatformCatalogToken) => {
    const key = `${item.chainId}:${item.tokenAddress.toLowerCase()}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, item);
    } else if (!existing.logoUri && item.logoUri) {
      seen.set(key, { ...existing, logoUri: item.logoUri });
    }
  };

  // 1. Platform-created tokens from encrypted Token Factory registry + ledger
  const factoryTokens = getTokenFactoryState().tokens;
  for (const tok of factoryTokens) {
    if (tok.chainType === 'solana' || !ethers.isAddress(tok.contractAddress)) continue;
    const net = netMap.get(tok.chainId);
    const addr = ethers.getAddress(tok.contractAddress);
    addEntry({
      id: `factory:${tok.chainId}:${addr}`,
      chainId: tok.chainId,
      chainName: net?.name || tok.chainName,
      assetKind: 'erc20',
      tokenAddress: addr,
      symbol: (tok.symbol || 'TKN').toUpperCase(),
      name: tok.name || tok.symbol || 'Token Plataforma',
      decimals: typeof tok.decimals === 'number' ? tok.decimals : 18,
      logoUri: sanitizeExchangeLogoUri(tok.logoUri),
      source: 'platform_created',
    });
  }

  const allLedger = readAllLedgerRecords();
  for (const rec of allLedger) {
    if (rec.type !== 'erc20_deploy' || !rec.contractAddress) continue;
    if (!ethers.isAddress(rec.contractAddress)) continue;
    const net = netMap.get(rec.sourceChainId);
    const addr = ethers.getAddress(rec.contractAddress);
    const parsedNameMatch = rec.title.match(/Token ERC-20\s+(.+?)\s+\(/i);
    const cleanName = parsedNameMatch?.[1]?.trim() || rec.symbol || 'Token Plataforma';
    addEntry({
      id: `ledger:${rec.sourceChainId}:${addr}`,
      chainId: rec.sourceChainId,
      chainName: net?.name || rec.sourceChainName,
      assetKind: 'erc20',
      tokenAddress: addr,
      symbol: (rec.symbol || 'TKN').toUpperCase(),
      name: cleanName,
      decimals: typeof rec.decimals === 'number' ? rec.decimals : 18,
      logoUri: sanitizeExchangeLogoUri(rec.logoUri),
      source: 'platform_created',
    });
  }

  // 2. Wrapped tokens & linked tokens registered in Admin Wrapped Registry
  const wrappedMappings = getAllWrappedMappings();
  for (const m of wrappedMappings) {
    if (ethers.isAddress(m.wrappedContractAddress)) {
      const addr = ethers.getAddress(m.wrappedContractAddress);
      const wNet = netMap.get(m.wrappedChainId);
      addEntry({
        id: `wrapped:${m.wrappedChainId}:${addr}`,
        chainId: m.wrappedChainId,
        chainName: wNet?.name || m.wrappedChainName,
        assetKind: 'erc20',
        tokenAddress: addr,
        symbol: m.wrappedSymbol.toUpperCase(),
        name: m.wrappedName,
        decimals: m.wrappedDecimals ?? m.originDecimals ?? 18,
        logoUri: sanitizeExchangeLogoUri(m.logoUri),
        source: 'wrapped_registry',
      });
    }
    if (m.originAssetKind === 'erc20' && ethers.isAddress(m.originTokenAddress)) {
      const addr = ethers.getAddress(m.originTokenAddress);
      const oNet = netMap.get(m.originChainId);
      addEntry({
        id: `origin:${m.originChainId}:${addr}`,
        chainId: m.originChainId,
        chainName: oNet?.name || m.originChainName,
        assetKind: 'erc20',
        tokenAddress: addr,
        symbol: m.originSymbol.toUpperCase(),
        name: m.originName,
        decimals: m.originDecimals ?? 18,
        logoUri: sanitizeExchangeLogoUri(m.logoUri),
        source: 'wrapped_registry',
      });
    }
  }

  // 3. Active EVM networks' native currencies
  for (const n of evmNetworks) {
    addEntry({
      id: `native:${n.chainId}`,
      chainId: n.chainId,
      chainName: n.name,
      assetKind: 'native',
      tokenAddress: 'NATIVE',
      symbol: n.nativeCurrency.symbol.toUpperCase(),
      name: n.nativeCurrency.name,
      decimals: n.nativeCurrency.decimals || 18,
      logoUri: sanitizeExchangeLogoUri(n.logoUri),
      source: 'network_native',
    });
  }

  return Array.from(seen.values());
}

/* ----------------------------------------------------------------------------
 * VERIFIED ON-CHAIN EXCHANGE TRADE HISTORY (FOR REAL SYNCHRONIZED CANDLESTICKS)
 * Stores only trades verified directly from on-chain OrderFilled event logs
 * with their real blockchain block timestamps so 1d / 1w / 1M / 1y / Max
 * candlestick charts retain real historical data beyond RPC getLogs limits.
 * ---------------------------------------------------------------------------- */

const EXCHANGE_TRADES_FILE = path.join(DATA_DIR, 'exchange-trades.json');

interface ExchangeTradesStore {
  byPairKey: Record<string, ExchangeOnChainTrade[]>;
  updatedAt: string;
}

function buildExchangeTradePairKey(
  chainId: number,
  contractAddress: string,
  pairIdHex: string
): string {
  return `${Number(chainId)}:${contractAddress.toLowerCase()}:${pairIdHex.toLowerCase()}`;
}

function readExchangeTradesStore(): ExchangeTradesStore {
  try {
    if (!fs.existsSync(EXCHANGE_TRADES_FILE)) {
      return { byPairKey: {}, updatedAt: new Date().toISOString() };
    }
    const raw = fs.readFileSync(EXCHANGE_TRADES_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ExchangeTradesStore>;
    if (!parsed || typeof parsed.byPairKey !== 'object' || !parsed.byPairKey) {
      return { byPairKey: {}, updatedAt: new Date().toISOString() };
    }
    return {
      byPairKey: parsed.byPairKey,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return { byPairKey: {}, updatedAt: new Date().toISOString() };
  }
}

function writeExchangeTradesStore(store: ExchangeTradesStore): void {
  ensureDataDir();
  const tmpFile = `${EXCHANGE_TRADES_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, EXCHANGE_TRADES_FILE);
}

export function getExchangeTradesForPair(
  chainId: number,
  contractAddress: string,
  pairIdHex: string
): ExchangeOnChainTrade[] {
  const key = buildExchangeTradePairKey(chainId, contractAddress, pairIdHex);
  const store = readExchangeTradesStore();
  const list = Array.isArray(store.byPairKey[key]) ? store.byPairKey[key] : [];
  return [...list].sort((a, b) => {
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
    if (b.blockNumber !== a.blockNumber) return b.blockNumber - a.blockNumber;
    return (b.logIndex ?? 0) - (a.logIndex ?? 0);
  });
}

export function upsertExchangeTradesForPair(
  chainId: number,
  contractAddress: string,
  pairIdHex: string,
  incoming: ExchangeOnChainTrade[]
): ExchangeOnChainTrade[] {
  const key = buildExchangeTradePairKey(chainId, contractAddress, pairIdHex);
  const store = readExchangeTradesStore();
  const existing = Array.isArray(store.byPairKey[key]) ? store.byPairKey[key] : [];
  const mergedMap = new Map<string, ExchangeOnChainTrade>();

  const tradeUniqueId = (t: ExchangeOnChainTrade) =>
    `${t.txHash.toLowerCase()}:${t.orderId}:${t.logIndex ?? 0}`;

  for (const t of existing) {
    if (!t || !t.txHash) continue;
    mergedMap.set(tradeUniqueId(t), t);
  }

  let changed = false;
  for (const t of incoming) {
    if (!t || !t.txHash || !Number.isFinite(t.timestamp) || t.timestamp <= 0) continue;
    const uid = tradeUniqueId(t);
    const prev = mergedMap.get(uid);
    if (!prev || prev.timestamp !== t.timestamp || prev.blockNumber !== t.blockNumber) {
      mergedMap.set(uid, t);
      changed = true;
    }
  }

  const sorted = Array.from(mergedMap.values())
    .sort((a, b) => {
      if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
      if (b.blockNumber !== a.blockNumber) return b.blockNumber - a.blockNumber;
      return (b.logIndex ?? 0) - (a.logIndex ?? 0);
    })
    .slice(0, 2500);

  if (changed) {
    store.byPairKey[key] = sorted;
    store.updatedAt = new Date().toISOString();
    writeExchangeTradesStore(store);
  }
  return sorted;
}

/* ============================================================================
 * 12. ENCRYPTED TOKEN FACTORY SETTINGS & CREATED TOKENS REGISTRY
 *     (/data/token-factory.vault.json + .backup.json)
 *     Stores Admin-editable global token creation limit and all platform-created
 *     tokens (including project website, Telegram, Discord, and X links).
 * ============================================================================ */

const DEFAULT_MAX_TOKENS_LIMIT = 100;

interface TokenFactoryVaultState {
  maxTokensLimit: number;
  tokens: CreatedPlatformToken[];
  updatedAt: string;
}

interface TokenFactoryVaultDiskFile {
  version: number;
  encryption: 'AES-256-GCM + HMAC-SHA256';
  payload: {
    algorithm: 'aes-256-gcm';
    iv: string;
    authTag: string;
    ciphertext: string;
    integrityMac: string;
  };
}

function sanitizeSafeExternalHttpUrl(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 350);
    }
    return '';
  } catch {
    return '';
  }
}

function sanitizeSafeTokenLogoUri(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (/^ipfs:\/\//i.test(trimmed)) {
    return trimmed.slice(0, 350);
  }
  return sanitizeSafeExternalHttpUrl(trimmed);
}

function defaultTokenFactoryVaultState(): TokenFactoryVaultState {
  return {
    maxTokensLimit: DEFAULT_MAX_TOKENS_LIMIT,
    tokens: [],
    updatedAt: new Date().toISOString(),
  };
}

function readTokenFactoryVaultFile(filePath: string): TokenFactoryVaultState | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const disk = JSON.parse(raw) as TokenFactoryVaultDiskFile;
    if (!disk?.payload) return null;
    const decrypted = decryptAtRest<Partial<TokenFactoryVaultState>>(disk.payload);
    const limit =
      typeof decrypted.maxTokensLimit === 'number' &&
      Number.isInteger(decrypted.maxTokensLimit) &&
      decrypted.maxTokensLimit >= 0
        ? decrypted.maxTokensLimit
        : DEFAULT_MAX_TOKENS_LIMIT;
    const tokens = Array.isArray(decrypted.tokens) ? decrypted.tokens : [];
    return {
      maxTokensLimit: limit,
      tokens,
      updatedAt: decrypted.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function readTokenFactoryVaultState(): {
  state: TokenFactoryVaultState;
  integrityValid: boolean;
} {
  const primaryExists = fs.existsSync(TOKEN_FACTORY_VAULT_FILE);
  const backupExists = fs.existsSync(TOKEN_FACTORY_BACKUP_FILE);
  if (!primaryExists && !backupExists) {
    return { state: defaultTokenFactoryVaultState(), integrityValid: true };
  }
  const primary = readTokenFactoryVaultFile(TOKEN_FACTORY_VAULT_FILE);
  if (primary) return { state: primary, integrityValid: true };
  const backup = readTokenFactoryVaultFile(TOKEN_FACTORY_BACKUP_FILE);
  if (backup) {
    writeTokenFactoryVaultState(backup);
    return { state: backup, integrityValid: true };
  }
  return { state: defaultTokenFactoryVaultState(), integrityValid: false };
}

function writeTokenFactoryVaultState(state: TokenFactoryVaultState): void {
  const diskFile: TokenFactoryVaultDiskFile = {
    version: 1,
    encryption: 'AES-256-GCM + HMAC-SHA256',
    payload: encryptAtRest(state),
  };
  atomicWriteJson(TOKEN_FACTORY_VAULT_FILE, diskFile);
  atomicWriteJson(TOKEN_FACTORY_BACKUP_FILE, diskFile);
}

export function getTokenFactoryState(): {
  settings: TokenFactorySettings;
  tokens: CreatedPlatformToken[];
} {
  const { state, integrityValid } = readTokenFactoryVaultState();
  const networks = readNetworksFileWithIntegrity().networks;
  const netByChainId = new Map<number, EvmNetwork>();
  for (const n of networks) {
    netByChainId.set(Number(n.chainId), n);
  }

  const merged = new Map<string, CreatedPlatformToken>();

  // 1. Registered tokens from encrypted Token Factory vault (authoritative with socials)
  for (const tok of state.tokens) {
    if (!tok?.contractAddress || !Number.isFinite(Number(tok.chainId))) continue;
    const key = `${Number(tok.chainId)}:${tok.contractAddress.toLowerCase()}`;
    merged.set(key, tok);
  }

  // 2. Backfill any pre-existing tokens deployed via ledger.json so users see all created tokens
  const allLedger = readAllLedgerRecords();
  for (const rec of allLedger) {
    if (rec.type !== 'erc20_deploy' || !rec.contractAddress) continue;
    const cid = Number(rec.sourceChainId);
    if (!Number.isFinite(cid)) continue;
    const key = `${cid}:${rec.contractAddress.toLowerCase()}`;
    if (merged.has(key)) continue;

    const net = netByChainId.get(cid);
    const isSol =
      net?.chainType === 'solana' ||
      cid === 101 ||
      cid === 102 ||
      cid === 103 ||
      (!rec.contractAddress.startsWith('0x') && isValidSolanaAddress(rec.contractAddress));

    const parsedNameMatch = rec.title.match(/Token\s+(?:ERC-20|Solana\s+\S+)\s+(.+?)\s+\(/i);
    const cleanName = parsedNameMatch?.[1]?.trim() || rec.symbol || 'Token Plataforma';

    merged.set(key, {
      id: `ledger-${rec.id}`,
      name: cleanName,
      symbol: (rec.symbol || 'TKN').toUpperCase(),
      decimals: typeof rec.decimals === 'number' ? rec.decimals : isSol ? 9 : 18,
      initialSupply: rec.amount || '0',
      chainId: cid,
      chainName: net?.name || rec.sourceChainName || `Chain ${cid}`,
      chainType: isSol ? 'solana' : 'evm',
      contractAddress: rec.contractAddress,
      txHash: rec.txHash,
      creatorAddress: rec.walletAddress,
      logoUri: sanitizeSafeTokenLogoUri(rec.logoUri) || undefined,
      projectUrl: sanitizeSafeExternalHttpUrl(rec.projectUrl) || undefined,
      telegramUrl: sanitizeSafeExternalHttpUrl(rec.telegramUrl) || undefined,
      discordUrl: sanitizeSafeExternalHttpUrl(rec.discordUrl) || undefined,
      xUrl: sanitizeSafeExternalHttpUrl(rec.xUrl) || undefined,
      explorerUrl: rec.explorerUrl || net?.explorerUrl,
      createdAt: rec.createdAt,
    });
  }

  const tokens = Array.from(merged.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
  const createdCount = tokens.length;
  const maxTokensLimit = state.maxTokensLimit;
  const remainingCount = maxTokensLimit > 0 ? Math.max(0, maxTokensLimit - createdCount) : -1;
  const limitReached = maxTokensLimit > 0 && createdCount >= maxTokensLimit;

  return {
    settings: {
      maxTokensLimit,
      createdCount,
      remainingCount,
      limitReached,
      updatedAt: state.updatedAt,
      integrityValid,
    },
    tokens,
  };
}

export function saveTokenFactoryLimit(maxTokensLimit: number): TokenFactorySettings {
  const num = Number(maxTokensLimit);
  if (!Number.isInteger(num) || num < 0 || num > 1_000_000) {
    throw new Error(
      'El límite total de tokens debe ser un número entero entre 0 (sin límite) y 1,000,000.'
    );
  }
  const { state } = readTokenFactoryVaultState();
  const nextState: TokenFactoryVaultState = {
    ...state,
    maxTokensLimit: num,
    updatedAt: new Date().toISOString(),
  };
  writeTokenFactoryVaultState(nextState);
  return getTokenFactoryState().settings;
}

export function registerCreatedPlatformToken(input: {
  name: string;
  symbol: string;
  decimals: number;
  initialSupply: string;
  chainId: number;
  chainName: string;
  chainType?: 'evm' | 'solana';
  contractAddress: string;
  txHash: string;
  creatorAddress: string;
  logoUri?: string;
  projectUrl?: string;
  telegramUrl?: string;
  discordUrl?: string;
  xUrl?: string;
  description?: string;
  explorerUrl?: string;
  programStandard?: string;
}): {
  token: CreatedPlatformToken;
  settings: TokenFactorySettings;
  tokens: CreatedPlatformToken[];
} {
  const rawAddr = (input.contractAddress || '').trim();
  const isSol =
    input.chainType === 'solana' ||
    Number(input.chainId) === 101 ||
    Number(input.chainId) === 102 ||
    Number(input.chainId) === 103 ||
    (!rawAddr.startsWith('0x') && isValidSolanaAddress(rawAddr));

  let normalizedAddress = '';
  if (isSol) {
    if (!isValidSolanaAddress(rawAddr)) {
      throw new Error('Dirección Mint de Solana inválida al registrar el token.');
    }
    normalizedAddress = new PublicKey(rawAddr).toBase58();
  } else {
    if (!ethers.isAddress(rawAddr)) {
      throw new Error('Dirección de contrato ERC-20 inválida al registrar el token.');
    }
    normalizedAddress = ethers.getAddress(rawAddr);
  }

  const cid = Number(input.chainId);
  if (!Number.isFinite(cid) || cid <= 0) {
    throw new Error('Chain ID inválido al registrar el token.');
  }

  const currentSnapshot = getTokenFactoryState();
  const { state } = readTokenFactoryVaultState();
  const existingIdx = state.tokens.findIndex(
    (t) =>
      Number(t.chainId) === cid &&
      t.contractAddress.toLowerCase() === normalizedAddress.toLowerCase()
  );
  const alreadyExistsOverall = currentSnapshot.tokens.some(
    (t) =>
      Number(t.chainId) === cid &&
      t.contractAddress.toLowerCase() === normalizedAddress.toLowerCase()
  );

  if (
    !alreadyExistsOverall &&
    state.maxTokensLimit > 0 &&
    currentSnapshot.settings.createdCount >= state.maxTokensLimit
  ) {
    throw new Error(
      `Se alcanzó el límite máximo de tokens permitidos en la plataforma (${currentSnapshot.settings.createdCount}/${state.maxTokensLimit}).`
    );
  }

  const safeLogo = sanitizeSafeTokenLogoUri(input.logoUri);
  const safeProject = sanitizeSafeExternalHttpUrl(input.projectUrl);
  const safeTelegram = sanitizeSafeExternalHttpUrl(input.telegramUrl);
  const safeDiscord = sanitizeSafeExternalHttpUrl(input.discordUrl);
  const safeX = sanitizeSafeExternalHttpUrl(input.xUrl);

  const token: CreatedPlatformToken = {
    id:
      existingIdx >= 0
        ? state.tokens[existingIdx].id
        : `tok-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    name: String(input.name || 'Bless Token').trim().slice(0, 64),
    symbol: String(input.symbol || 'TKN').trim().toUpperCase().slice(0, 16),
    decimals: Math.max(0, Math.min(18, Math.floor(Number(input.decimals) || (isSol ? 9 : 18)))),
    initialSupply: String(input.initialSupply || '0').trim().slice(0, 48),
    chainId: cid,
    chainName: String(input.chainName || `Chain ${cid}`).trim().slice(0, 80),
    chainType: isSol ? 'solana' : 'evm',
    contractAddress: normalizedAddress,
    txHash: String(input.txHash || '').trim().slice(0, 128),
    creatorAddress: String(input.creatorAddress || '').trim().slice(0, 128),
    logoUri: safeLogo || undefined,
    projectUrl: safeProject || undefined,
    telegramUrl: safeTelegram || undefined,
    discordUrl: safeDiscord || undefined,
    xUrl: safeX || undefined,
    description: input.description ? String(input.description).trim().slice(0, 280) : undefined,
    explorerUrl: sanitizeSafeExternalHttpUrl(input.explorerUrl) || undefined,
    programStandard: input.programStandard ? String(input.programStandard).trim().slice(0, 40) : undefined,
    createdAt:
      existingIdx >= 0 ? state.tokens[existingIdx].createdAt : new Date().toISOString(),
  };

  const nextTokens = [...state.tokens];
  if (existingIdx >= 0) {
    nextTokens[existingIdx] = token;
  } else {
    nextTokens.unshift(token);
  }

  writeTokenFactoryVaultState({
    ...state,
    tokens: nextTokens,
    updatedAt: new Date().toISOString(),
  });

  const refreshed = getTokenFactoryState();
  return {
    token,
    settings: refreshed.settings,
    tokens: refreshed.tokens,
  };
}





