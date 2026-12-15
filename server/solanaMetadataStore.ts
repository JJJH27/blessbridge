import fs from 'fs';
import path from 'path';

export interface SolanaTokenMetadataRecord {
  mintAddress: string;
  name: string;
  symbol: string;
  description: string;
  image: string;
  projectUrl?: string;
  telegramUrl?: string;
  discordUrl?: string;
  xUrl?: string;
  createdAt: string;
}

const DATA_DIR = path.join(process.cwd(), 'data');
const METADATA_FILE = path.join(DATA_DIR, 'solana-token-metadata.json');

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readAllRecords(): Record<string, SolanaTokenMetadataRecord> {
  try {
    if (!fs.existsSync(METADATA_FILE)) return {};
    const raw = fs.readFileSync(METADATA_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, SolanaTokenMetadataRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAllRecords(records: Record<string, SolanaTokenMetadataRecord>): void {
  ensureDataDir();
  const tmpPath = `${METADATA_FILE}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(records, null, 2), 'utf8');
  fs.renameSync(tmpPath, METADATA_FILE);
}

export function saveSolanaTokenMetadata(record: SolanaTokenMetadataRecord): void {
  const records = readAllRecords();
  records[record.mintAddress] = record;
  writeAllRecords(records);
}

export function getSolanaTokenMetadata(mintAddress: string): SolanaTokenMetadataRecord | null {
  const clean = (mintAddress || '').trim().replace(/\.json$/i, '');
  if (!clean) return null;
  const records = readAllRecords();
  return records[clean] || null;
}

export function normalizeIpfsToHttps(uri: string): string {
  const trimmed = (uri || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('ipfs://')) {
    return `https://ipfs.io/ipfs/${trimmed.slice(7).replace(/^ipfs\//, '')}`;
  }
  return trimmed;
}

export function looksLikeMetadataJsonUrl(uri: string): boolean {
  const trimmed = (uri || '').trim().toLowerCase();
  if (!trimmed) return false;
  if (/\.json(\?|#|$)/i.test(trimmed)) return true;
  if (trimmed.includes('arweave.net/') && !/\.(png|jpg|jpeg|webp|gif|svg)(\?|#|$)/i.test(trimmed)) {
    return false;
  }
  return false;
}

export function extractPublicHttpsBaseUrl(reqOrigin?: {
  protocol?: string;
  host?: string;
}): string {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (
    envUrl &&
    envUrl !== 'MY_APP_URL' &&
    /^https:\/\//i.test(envUrl) &&
    !/localhost|127\.0\.0\.1|0\.0\.0\.0/i.test(envUrl)
  ) {
    return envUrl;
  }
  const host = (reqOrigin?.host || '').trim();
  if (host && !/localhost|127\.0\.0\.1|0\.0\.0\.0/i.test(host)) {
    const proto = reqOrigin?.protocol === 'http' ? 'http' : 'https';
    return `${proto}://${host}`.replace(/\/+$/, '');
  }
  return '';
}

/**
 * Resolves the exact on-chain `uri` written to Metaplex V3 (SPL Classic) or Token-2022 Metadata.
 * Solana wallets (Phantom, Solflare, Solscan) fetch `uri` expecting a Metaplex JSON document:
 *   { name, symbol, description, image }
 * If the user provides a direct image URL (PNG/SVG/JPG/WebP/IPFS), we automatically wrap and host
 * the canonical Metaplex JSON document at `/m/<mint>.json` so Phantom displays Name, Symbol & Logo.
 */
export function resolveAndPersistSolanaMetadataUri(params: {
  mintAddress: string;
  name: string;
  symbol: string;
  description: string;
  logoUri: string;
  projectUrl?: string;
  telegramUrl?: string;
  discordUrl?: string;
  xUrl?: string;
  publicBaseUrl?: string;
}): {
  onChainUri: string;
  hostedJsonUrl: string | null;
  usedAutoJsonWrapper: boolean;
} {
  const cleanLogo = (params.logoUri || '').trim();
  const normalizedImage = normalizeIpfsToHttps(cleanLogo);
  const sanitizeHttp = (raw?: string): string => {
    const val = (raw || '').trim();
    if (!val) return '';
    try {
      const parsed = new URL(val);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString().slice(0, 300);
      }
      return '';
    } catch {
      return '';
    }
  };
  const projectUrl = sanitizeHttp(params.projectUrl);
  const telegramUrl = sanitizeHttp(params.telegramUrl);
  const discordUrl = sanitizeHttp(params.discordUrl);
  const xUrl = sanitizeHttp(params.xUrl);

  // If user already supplied a Metaplex .json metadata URL, preserve it directly
  if (cleanLogo && looksLikeMetadataJsonUrl(cleanLogo)) {
    saveSolanaTokenMetadata({
      mintAddress: params.mintAddress,
      name: params.name,
      symbol: params.symbol,
      description: params.description,
      image: normalizedImage,
      projectUrl: projectUrl || undefined,
      telegramUrl: telegramUrl || undefined,
      discordUrl: discordUrl || undefined,
      xUrl: xUrl || undefined,
      createdAt: new Date().toISOString(),
    });
    return {
      onChainUri: cleanLogo.slice(0, 200),
      hostedJsonUrl: cleanLogo.slice(0, 200),
      usedAutoJsonWrapper: false,
    };
  }

  // Persist canonical Metaplex JSON metadata locally on disk
  saveSolanaTokenMetadata({
    mintAddress: params.mintAddress,
    name: params.name,
    symbol: params.symbol,
    description: params.description || `${params.name} (${params.symbol}) on Solana`,
    image: normalizedImage,
    projectUrl: projectUrl || undefined,
    telegramUrl: telegramUrl || undefined,
    discordUrl: discordUrl || undefined,
    xUrl: xUrl || undefined,
    createdAt: new Date().toISOString(),
  });

  const base = (params.publicBaseUrl || '').trim().replace(/\/+$/, '');
  if (base) {
    const shortJsonUrl = `${base}/m/${params.mintAddress}.json`;
    if (shortJsonUrl.length <= 200) {
      return {
        onChainUri: shortJsonUrl,
        hostedJsonUrl: shortJsonUrl,
        usedAutoJsonWrapper: true,
      };
    }
  }

  // Fallback when running purely on localhost without a public HTTPS host
  return {
    onChainUri: normalizedImage.slice(0, 200),
    hostedJsonUrl: null,
    usedAutoJsonWrapper: false,
  };
}
