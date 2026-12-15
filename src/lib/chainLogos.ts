/**
 * Reliable, self-contained symbol icons for known EVM chains and popular assets.
 * Any custom `logoUri` configured in Admin always takes priority; these icons serve
 * as built-in defaults when `logoUri` is empty or fails to load.
 */

export function resolveMediaUri(uri?: string): string {
  const trimmed = (uri || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('ipfs://')) {
    return `https://ipfs.io/ipfs/${trimmed.slice(7).replace(/^ipfs\//, '')}`;
  }
  return trimmed;
}

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.replace(/\s+/g, ' ').trim())}`;
}

const ETH_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#627EEA"/>
    <polygon points="32,10 18,33 32,41 46,33" fill="#FFFFFF" fill-opacity="0.95"/>
    <polygon points="32,10 32,41 46,33" fill="#DCE4FF"/>
    <polygon points="32,45 18,36.5 32,54 46,36.5" fill="#FFFFFF" fill-opacity="0.95"/>
    <polygon points="32,45 32,54 46,36.5" fill="#C7D3FF"/>
  </svg>`
);

const POLYGON_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#8247E5"/>
    <path d="M41.8 24.4c-.9-.5-2-.5-2.9 0l-6.8 3.9-4.6 2.7-6.8 3.9c-.9.5-2 .5-2.9 0l-5.3-3.1c-.9-.5-1.5-1.5-1.5-2.5v-6.1c0-1 .6-2 1.5-2.5l5.3-3.1c.9-.5 2-.5 2.9 0l5.3 3.1c.9.5 1.5 1.5 1.5 2.5v3.9l4.6-2.7v-3.9c0-1-.6-2-1.5-2.5l-9.9-5.7c-.9-.5-2-.5-2.9 0l-9.9 5.7c-.9.5-1.5 1.5-1.5 2.5v11.5c0 1 .6 2 1.5 2.5l9.9 5.7c.9.5 2 .5 2.9 0l6.8-3.9 4.6-2.7 6.8-3.9c.9-.5 2-.5 2.9 0l5.3 3.1c.9.5 1.5 1.5 1.5 2.5v6.1c0 1-.6 2-1.5 2.5l-5.3 3.1c-.9.5-2 .5-2.9 0l-5.3-3.1c-.9-.5-1.5-1.5-1.5-2.5v-3.9l-4.6 2.7v3.9c0 1 .6 2 1.5 2.5l9.9 5.7c.9.5 2 .5 2.9 0l9.9-5.7c.9-.5 1.5-1.5 1.5-2.5V32.6c0-1-.6-2-1.5-2.5l-9.9-5.7z" fill="#FFFFFF" transform="translate(2, 0) scale(0.94)"/>
  </svg>`
);

const BSC_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#F0B90B"/>
    <path d="M32 13l7.2 7.2-12.1 12.1L19.9 25.1 32 13zm0 38l-7.2-7.2 12.1-12.1 7.2 7.2L32 51zM13 32l5.2-5.2 5.2 5.2-5.2 5.2L13 32zm38 0l-5.2 5.2-5.2-5.2 5.2-5.2L51 32zm-19-5.5l5.5 5.5-5.5 5.5-5.5-5.5 5.5-5.5z" fill="#FFFFFF"/>
  </svg>`
);

const ARBITRUM_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#213147"/>
    <polygon points="32,8 52,19.5 52,44.5 32,56 12,44.5 12,19.5" fill="none" stroke="#96BEDC" stroke-width="3"/>
    <path d="M20 44l10-24h5l-10 24h-5z" fill="#FFFFFF"/>
    <path d="M31 44l7.5-18h5.5L36.5 44H31z" fill="#28A0F0"/>
    <path d="M39 44l4-9.5 4 9.5h-8z" fill="#28A0F0"/>
  </svg>`
);

const OPTIMISM_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#FF0420"/>
    <text x="32" y="40" text-anchor="middle" fill="#FFFFFF" font-family="Arial, sans-serif" font-weight="800" font-size="24" font-style="italic">OP</text>
  </svg>`
);

const BASE_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#0052FF"/>
    <path d="M32 14a18 18 0 1 1-17.8 20.6h21.8v-5.2H14.2A18 18 0 0 1 32 14z" fill="#FFFFFF"/>
  </svg>`
);

const AVALANCHE_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#E84142"/>
    <path d="M29.4 16.5c1.1-2 4.1-2 5.2 0l13.2 23.6c1.1 2-.3 4.4-2.6 4.4h-6.4c-1.1 0-2.1-.6-2.6-1.5l-4.2-7.5-4.3 7.5c-.5.9-1.5 1.5-2.6 1.5h-6.3c-2.3 0-3.7-2.4-2.6-4.4l13.2-23.6z" fill="#FFFFFF"/>
  </svg>`
);

const FANTOM_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#1969FF"/>
    <path d="M32 12l14 8v24l-14 8-14-8V20l14-8zm0 5.5L23 22.8v6.7l9 5.2 9-5.2v-6.7l-9-5.3zm-9 17.7v5.5l9 5.3 9-5.3v-5.5l-9 5.2-9-5.2z" fill="#FFFFFF"/>
  </svg>`
);

const GNOSIS_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#04795B"/>
    <circle cx="32" cy="32" r="17" fill="none" stroke="#FFFFFF" stroke-width="4.5"/>
    <path d="M21 27l11 11 11-11" fill="none" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`
);

const CRONOS_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#002D74"/>
    <polygon points="32,12 49,22 49,42 32,52 15,42 15,22" fill="none" stroke="#FFFFFF" stroke-width="4"/>
    <polygon points="32,21 41,26 41,38 32,43 23,38 23,26" fill="#FFFFFF"/>
  </svg>`
);

const LINEA_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#121212"/>
    <path d="M22 18h6v24h16v6H22V18z" fill="#FFFFFF"/>
    <circle cx="43" cy="21" r="4.5" fill="#61DFFF"/>
  </svg>`
);

const ZKSYNC_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#4E529A"/>
    <path d="M13 32l12-12v7h13l-13 10v7L13 32zm38 0L39 44v-7H26l13-10v-7l12 12z" fill="#FFFFFF"/>
  </svg>`
);

const SCROLL_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#FFEEDA"/>
    <rect x="20" y="16" width="24" height="32" rx="6" fill="none" stroke="#101010" stroke-width="4.5"/>
    <line x1="26" y1="26" x2="38" y2="26" stroke="#101010" stroke-width="3.5" stroke-linecap="round"/>
    <line x1="26" y1="34" x2="35" y2="34" stroke="#101010" stroke-width="3.5" stroke-linecap="round"/>
  </svg>`
);

const CELO_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#FCFF52"/>
    <path d="M44 20H20v24h24v-7h-5.5a9.5 9.5 0 1 1 0-10H44v-7z" fill="#111111"/>
  </svg>`
);

const BLAST_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#11140C"/>
    <text x="32" y="41" text-anchor="middle" fill="#FCFC03" font-family="Arial, sans-serif" font-weight="900" font-size="28" font-style="italic">B</text>
  </svg>`
);

const USDC_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#2775CA"/>
    <circle cx="32" cy="32" r="22" fill="none" stroke="#FFFFFF" stroke-width="3" stroke-dasharray="28 10"/>
    <text x="32" y="41" text-anchor="middle" fill="#FFFFFF" font-family="Arial, sans-serif" font-weight="800" font-size="28">$</text>
  </svg>`
);

const USDT_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#26A17B"/>
    <path d="M18 18h28v7H35.5v6.2c6.8.4 12 1.9 12 3.8 0 1.9-5.2 3.4-12 3.8V48h-7v-9.2c-6.8-.4-12-1.9-12-3.8 0-1.9 5.2-3.4 12-3.8V25H18v-7z" fill="#FFFFFF"/>
  </svg>`
);

const DAI_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#F5AC37"/>
    <text x="32" y="42" text-anchor="middle" fill="#FFFFFF" font-family="Arial, sans-serif" font-weight="800" font-size="28">D</text>
    <line x1="16" y1="28" x2="48" y2="28" stroke="#FFFFFF" stroke-width="3"/>
    <line x1="16" y1="36" x2="48" y2="36" stroke="#FFFFFF" stroke-width="3"/>
  </svg>`
);

const BTC_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#F7931A"/>
    <text x="32" y="42" text-anchor="middle" fill="#FFFFFF" font-family="Arial, sans-serif" font-weight="900" font-size="30">₿</text>
  </svg>`
);

const LINK_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="#375BD2"/>
    <polygon points="32,14 47,23 47,41 32,50 17,41 17,23" fill="none" stroke="#FFFFFF" stroke-width="5.5"/>
  </svg>`
);

const SOL_ICON = svgDataUri(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <defs>
      <linearGradient id="solg" x1="0%" y1="100%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#9945FF"/>
        <stop offset="50%" stop-color="#38A3E8"/>
        <stop offset="100%" stop-color="#14F195"/>
      </linearGradient>
    </defs>
    <circle cx="32" cy="32" r="32" fill="#13111C"/>
    <path d="M18.5 41.2c.4-.4 1-.6 1.6-.6h26.2c1 0 1.5 1.2.8 1.9l-4.6 4.6c-.4.4-1 .6-1.6.6H14.7c-1 0-1.5-1.2-.8-1.9l4.6-4.6z" fill="url(#solg)"/>
    <path d="M18.5 16.9c.4-.4 1-.6 1.6-.6h26.2c1 0 1.5 1.2.8 1.9l-4.6 4.6c-.4.4-1 .6-1.6.6H14.7c-1 0-1.5-1.2-.8-1.9l4.6-4.6z" fill="url(#solg)"/>
    <path d="M42.5 29c-.4-.4-1-.6-1.6-.6H14.7c-1 0-1.5 1.2-.8 1.9l4.6 4.6c.4.4 1 .6 1.6.6h26.2c1 0 1.5-1.2.8-1.9L42.5 29z" fill="url(#solg)"/>
  </svg>`
);

const CHAIN_LOGO_BY_ID: Record<number, string> = {
  101: SOL_ICON, // Solana Mainnet
  102: SOL_ICON, // Solana Testnet
  103: SOL_ICON, // Solana Devnet
  1: ETH_ICON,
  11155111: ETH_ICON, // Sepolia
  17000: ETH_ICON, // Holesky
  137: POLYGON_ICON, // Polygon PoS
  80002: POLYGON_ICON, // Polygon Amoy
  80001: POLYGON_ICON, // Polygon Mumbai
  56: BSC_ICON, // BNB Smart Chain
  97: BSC_ICON, // BSC Testnet
  42161: ARBITRUM_ICON, // Arbitrum One
  421614: ARBITRUM_ICON, // Arbitrum Sepolia
  10: OPTIMISM_ICON, // OP Mainnet
  11155420: OPTIMISM_ICON, // OP Sepolia
  8453: BASE_ICON, // Base
  84532: BASE_ICON, // Base Sepolia
  43114: AVALANCHE_ICON, // Avalanche C-Chain
  43113: AVALANCHE_ICON, // Avalanche Fuji
  250: FANTOM_ICON, // Fantom Opera
  100: GNOSIS_ICON, // Gnosis Chain
  25: CRONOS_ICON, // Cronos
  59144: LINEA_ICON, // Linea
  324: ZKSYNC_ICON, // zkSync Era
  534352: SCROLL_ICON, // Scroll
  42220: CELO_ICON, // Celo
  81457: BLAST_ICON, // Blast
};

const TOKEN_LOGO_BY_SYMBOL: Record<string, string> = {
  ETH: ETH_ICON,
  WETH: ETH_ICON,
  SETH: ETH_ICON,
  POL: POLYGON_ICON,
  WPOL: POLYGON_ICON,
  MATIC: POLYGON_ICON,
  WMATIC: POLYGON_ICON,
  BNB: BSC_ICON,
  WBNB: BSC_ICON,
  TBNB: BSC_ICON,
  ARB: ARBITRUM_ICON,
  WARB: ARBITRUM_ICON,
  OP: OPTIMISM_ICON,
  WOP: OPTIMISM_ICON,
  AVAX: AVALANCHE_ICON,
  WAVAX: AVALANCHE_ICON,
  FTM: FANTOM_ICON,
  WFTM: FANTOM_ICON,
  XDAI: GNOSIS_ICON,
  GNO: GNOSIS_ICON,
  CRO: CRONOS_ICON,
  WCRO: CRONOS_ICON,
  CELO: CELO_ICON,
  USDC: USDC_ICON,
  WUSDC: USDC_ICON,
  'USDC.E': USDC_ICON,
  USDT: USDT_ICON,
  WUSDT: USDT_ICON,
  DAI: DAI_ICON,
  WDAI: DAI_ICON,
  BTC: BTC_ICON,
  WBTC: BTC_ICON,
  BTCB: BTC_ICON,
  LINK: LINK_ICON,
  WLINK: LINK_ICON,
  SOL: SOL_ICON,
  WSOL: SOL_ICON,
};

export const POPULAR_TOKEN_SYMBOLS = new Set([
  'SOL',
  'WSOL',
  'ETH',
  'WETH',
  'POL',
  'WPOL',
  'MATIC',
  'WMATIC',
  'BNB',
  'WBNB',
  'AVAX',
  'WAVAX',
  'USDC',
  'WUSDC',
  'USDT',
  'WUSDT',
  'DAI',
  'WDAI',
  'BTC',
  'WBTC',
  'BTCB',
  'ARB',
  'WARB',
  'OP',
  'WOP',
  'LINK',
  'UNI',
  'AAVE',
  'FTM',
  'CRO',
]);

export function getKnownChainLogo(chainId?: number, nativeSymbol?: string): string {
  if (chainId && CHAIN_LOGO_BY_ID[chainId]) {
    return CHAIN_LOGO_BY_ID[chainId];
  }
  const sym = (nativeSymbol || '').trim().toUpperCase();
  if (sym && TOKEN_LOGO_BY_SYMBOL[sym]) {
    return TOKEN_LOGO_BY_SYMBOL[sym];
  }
  return '';
}

export function getKnownTokenLogo(symbol?: string, fallbackChainId?: number): string {
  const raw = (symbol || '').trim().toUpperCase();
  if (raw && TOKEN_LOGO_BY_SYMBOL[raw]) {
    return TOKEN_LOGO_BY_SYMBOL[raw];
  }
  if (raw.startsWith('W') && raw.length > 1) {
    const stripped = raw.slice(1);
    if (TOKEN_LOGO_BY_SYMBOL[stripped]) {
      return TOKEN_LOGO_BY_SYMBOL[stripped];
    }
  }
  if (fallbackChainId && CHAIN_LOGO_BY_ID[fallbackChainId]) {
    return CHAIN_LOGO_BY_ID[fallbackChainId];
  }
  return '';
}

export function getEffectiveChainLogo(network?: {
  chainId?: number;
  logoUri?: string;
  nativeCurrency?: { symbol?: string };
} | null): string {
  if (!network) return '';
  const custom = resolveMediaUri(network.logoUri);
  if (custom) return custom;
  return getKnownChainLogo(network.chainId, network.nativeCurrency?.symbol);
}
