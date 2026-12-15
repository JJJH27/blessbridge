import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ethers } from 'ethers';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CandlestickChart,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Layers,
  Lock,
  RefreshCw,
  ShieldCheck,
  Wallet,
  XCircle,
} from 'lucide-react';
import type {
  EvmNetwork,
  ExchangeChainContract,
  ExchangeOnChainOrder,
  ExchangeOnChainTrade,
  ExchangePair,
  ExchangeTimeframe,
  NetworkBalance,
} from '../types/blockchain';
import {
  getEffectiveChainLogo,
  getKnownTokenLogo,
  resolveMediaUri,
} from '../lib/chainLogos';
import { BLESS_EXCHANGE_ABI } from '../lib/exchangeContractTemplate';
import { encryptedPost } from '../lib/cryptoClient';
import { ExchangeCandlestickChart } from './ExchangeCandlestickChart';

interface ExchangePanelProps {
  networks: EvmNetwork[];
  address: string | null;
  walletChainId: number | null;
  balances: NetworkBalance[];
  onOpenWalletModal: () => void;
  onRefreshBalances: () => void;
  onRefreshLedger: () => void;
  getBrowserProviderAndSigner: () => Promise<{
    browserProvider: ethers.BrowserProvider;
    signer: ethers.JsonRpcSigner;
  }>;
  switchOrAddNetwork: (network: EvmNetwork) => Promise<void>;
  targetPairSelection?: { chainId: number; pairId: string; nonce: number } | null;
}

interface PublicExchangeConfigResponse {
  integrityValid: boolean;
  buyFeeBps: number;
  sellFeeBps: number;
  feeRecipientAddress: string;
  contractsByChain: Record<string, ExchangeChainContract>;
  pairs: ExchangePair[];
  updatedAt: string;
}

interface OrderBookApiResponse {
  contractDeployed: boolean;
  contractHasCancunMcopy?: boolean;
  supportsPersonalVault?: boolean;
  userVaultAddress?: string | null;
  contractAddress?: string;
  pairRegisteredOnChain: boolean;
  paused: boolean;
  buyFeeBps: number;
  sellFeeBps: number;
  feeRecipient?: string;
  owner?: string;
  latestBlock?: number;
  asks: ExchangeOnChainOrder[];
  bids: ExchangeOnChainOrder[];
  userOrders: ExchangeOnChainOrder[];
  trades: ExchangeOnChainTrade[];
}

interface AggregatedOrderLevel {
  priceRaw: string;
  priceFormatted: string;
  totalBaseRaw: bigint;
  totalBaseFormatted: string;
  totalQuoteRaw: bigint;
  totalQuoteFormatted: string;
  orders: ExchangeOnChainOrder[]; // strictly FIFO ascending by BigInt(orderId)
  orderCount: number;
  firstOrderId: string;
  hasMine: boolean;
  cumBase: number;
  depthPct: number;
}

const ERC20_APPROVE_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 value) returns (bool)',
  'function transfer(address to, uint256 value) returns (bool)',
  'function transferFrom(address from, address to, uint256 value) returns (bool)',
];

const EXCHANGE_PRICE_PRECISION = 10n ** 18n;

function toStrictBool(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  if (typeof val === 'bigint') return val !== 0n;
  if (typeof val === 'string') return val.trim().toLowerCase() === 'true' || val.trim() === '1';
  return Boolean(val);
}

/**
 * Exact BigInt replica of BlessOrderBookExchange.calcQuoteAmount so flaky RPCs
 * never block order preparation.
 */
function calcQuoteAmountLocal(
  baseAmount: bigint,
  priceWei: bigint,
  baseDecimals: number,
  quoteDecimals: number
): bigint {
  if (baseAmount <= 0n || priceWei <= 0n) return 0n;
  if (quoteDecimals >= baseDecimals) {
    const scaleUp = 10n ** BigInt(quoteDecimals - baseDecimals);
    return (baseAmount * priceWei * scaleUp) / EXCHANGE_PRICE_PRECISION;
  }
  const scaleDown = 10n ** BigInt(baseDecimals - quoteDecimals) * EXCHANGE_PRICE_PRECISION;
  return (baseAmount * priceWei) / scaleDown;
}

interface SafeExchangeReceipt {
  hash: string;
  status: number | null;
  blockNumber: number;
  logs: Array<{ address: string; topics: string[]; data: string }>;
}

/**
 * Safe transaction receipt poller that NEVER calls ethers v6 tx.wait()
 * (tx.wait() fires historical eth_getTransactionCount archive queries that fail with
 * "403 Forbidden: Archive requests require a personal token" on PublicNode / pruned RPCs,
 * which previously aborted Sell orders right after approve() before placeLimitOrder could run).
 * IMPORTANT: Preserves `status: null` on pre-Byzantium networks instead of falsely coercing to `1`.
 */
async function waitForExchangeTxReceiptSafe(
  browserProvider: ethers.BrowserProvider,
  txHash: string,
  chainId: number,
  timeoutMs = 120_000
): Promise<SafeExchangeReceipt> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    // 1. Check directly via connected wallet provider using receipt-only RPC (no archive calls)
    try {
      const receipt = await browserProvider.getTransactionReceipt(txHash);
      if (receipt) {
        let logs = receipt.logs.map((l) => ({
          address: l.address,
          topics: [...l.topics],
          data: l.data,
        }));
        let resolvedStatus: number | null =
          receipt.status === 0 || receipt.status === 1 ? receipt.status : null;
        // If wallet returned mined receipt without logs (or without status), query backend receipt for full event logs
        if (logs.length === 0 || resolvedStatus === null) {
          try {
            const res = await fetch('/api/rpc/tx-receipt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chainId, txHash }),
            });
            if (res.ok) {
              const data = (await res.json()) as {
                confirmed?: boolean;
                status?: number | null;
                logs?: Array<{ address: string; topics: string[]; data: string }>;
              };
              if (data.confirmed) {
                if (Array.isArray(data.logs) && data.logs.length > 0 && logs.length === 0) {
                  logs = data.logs;
                }
                if (resolvedStatus === null && (data.status === 0 || data.status === 1)) {
                  resolvedStatus = data.status;
                }
              }
            }
          } catch {
            // keep wallet logs
          }
        }
        return {
          hash: receipt.hash || txHash,
          status: resolvedStatus,
          blockNumber: receipt.blockNumber ?? 0,
          logs,
        };
      }
    } catch {
      // Wallet RPC transiently failed — fall back to backend receipt endpoint
    }

    // 2. Fall back to backend multi-RPC receipt checker (also returns parsed raw logs)
    try {
      const res = await fetch('/api/rpc/tx-receipt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chainId, txHash }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          confirmed?: boolean;
          status?: number | null;
          blockNumber?: number | null;
          hash?: string;
          logs?: Array<{ address: string; topics: string[]; data: string }>;
        };
        if (data.confirmed) {
          return {
            hash: data.hash || txHash,
            status: data.status === 0 || data.status === 1 ? data.status : null,
            blockNumber: data.blockNumber ?? 0,
            logs: Array.isArray(data.logs) ? data.logs : [],
          };
        }
      }
    } catch {
      // keep polling
    }

    await new Promise((r) => setTimeout(r, 2000));
  }

  throw new Error(
    `Tiempo de espera agotado confirmando la transacción ${txHash.slice(0, 10)}... Revisa tu billetera o el explorador y presiona Actualizar.`
  );
}

/**
 * Returns true when an error message carries a verified Solidity contract / ERC-20 revert reason
 * (NOT a pruned-RPC 403/timeout/network failure).
 */
function isGenuineExchangeContractRevert(msg: string): boolean {
  const m = msg.toLowerCase();
  const knownReverts = [
    'transferencia erc-20 incompleta',
    'transferencia erc-20 invalida',
    'fallo transferfrom erc-20',
    'fallo transferencia de salida erc-20',
    'par de intercambio no habilitado',
    'par deshabilitado',
    'exchange pausado',
    'precio y cantidad deben ser mayores',
    'el total de la orden es demasiado pequeno',
    'monto efectivo',
    'monto de cotizacion invalido',
    'monto de moneda nativa enviado',
    'no envies moneda nativa',
    'saldo de moneda nativa insuficiente',
    'orden no disponible',
    'la orden ya no esta activa',
    'no puedes ejecutar tu propia orden',
    'cantidad invalida para ejecutar',
    'cantidad excede orden disponible',
    'cotizacion excede saldo bloqueado',
    'demasiadas ordenes para cruzar',
    'erc20:',
    'allowance insuficiente',
    'saldo insuficiente',
    'anti-ballena',
    'cuenta restringida',
    'transferencias en pausa',
    'reentrancyguard',
    'safemath',
    'exceeds allowance',
    'insufficient allowance',
    'insufficient balance',
    'exceeds balance',
    'transfer from the zero',
    'invalid opcode',
    'execution reverted:',
    'panic(',
    'paused',
  ];
  return knownReverts.some((needle) => m.includes(needle));
}

function isRpcTransportOnlyError(msg: string): boolean {
  const m = msg.toLowerCase();
  return (
    m.includes('timeout') ||
    m.includes('timed out') ||
    m.includes('403') ||
    m.includes('429') ||
    m.includes('network') ||
    m.includes('fetch failed') ||
    m.includes('econnrefused') ||
    m.includes('enotfound') ||
    m.includes('archive') ||
    m.includes('todos los nodos rpc fallaron')
  );
}

/**
 * Extracts human-readable Solidity Error(string) / Panic(uint256) revert reasons
 * even when MetaMask or legacy/Byzantium RPCs only return raw hex data (`0x08c379a0...`).
 */
function extractRevertReason(err: unknown): string {
  const decodeHexReason = (hex: unknown): string | null => {
    if (typeof hex !== 'string' || !hex.startsWith('0x') || hex.length < 10) return null;
    try {
      if (hex.startsWith('0x08c379a0') && hex.length >= 138) {
        const [reason] = ethers.AbiCoder.defaultAbiCoder().decode(['string'], '0x' + hex.slice(10));
        if (typeof reason === 'string' && reason.trim()) return reason.trim();
      }
      if (hex.startsWith('0x4e487b71') && hex.length >= 74) {
        const [code] = ethers.AbiCoder.defaultAbiCoder().decode(['uint256'], '0x' + hex.slice(10));
        return `Error interno Solidity Panic(0x${BigInt(code).toString(16)})`;
      }
    } catch {
      // ignore malformed hex
    }
    return null;
  };

  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    if (typeof e.reason === 'string' && e.reason.trim()) return e.reason.trim();

    const nestedInfo = e.info as Record<string, unknown> | undefined;
    const nestedInfoErr = nestedInfo?.error as Record<string, unknown> | undefined;
    const nestedErr = e.error as Record<string, unknown> | undefined;
    const nestedErrData = nestedErr?.data as Record<string, unknown> | undefined;

    const hexCandidates: unknown[] = [
      e.data,
      nestedInfoErr?.data,
      nestedErr?.data,
      nestedErrData?.data,
      (e.revert as Record<string, unknown> | undefined)?.args,
    ];
    for (const candidate of hexCandidates) {
      const decoded = decodeHexReason(candidate);
      if (decoded) return decoded;
    }

    // Check embedded hex string inside error message
    const rawMsg =
      typeof e.shortMessage === 'string' && e.shortMessage.trim()
        ? e.shortMessage
        : typeof e.message === 'string'
          ? e.message
          : '';
    const hexMatch = rawMsg.match(/0x08c379a0[0-9a-fA-F]+/);
    if (hexMatch) {
      const decoded = decodeHexReason(hexMatch[0]);
      if (decoded) return decoded;
    }

    if (typeof nestedInfoErr?.message === 'string' && nestedInfoErr.message.trim()) {
      const m = nestedInfoErr.message.trim();
      if (!m.toLowerCase().includes('internal json-rpc error')) return m;
    }
    if (typeof e.shortMessage === 'string' && e.shortMessage.trim()) return e.shortMessage.trim();
    if (typeof e.message === 'string' && e.message.trim()) return e.message.trim();
  }

  return err instanceof Error ? err.message : String(err || 'Error desconocido en blockchain.');
}

function formatNum(value: number | string, maxDecimals = 6): string {
  const num = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(num)) return '0';
  if (num === 0) return '0';
  if (Math.abs(num) < 0.000001) return num.toExponential(2);
  return num.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  });
}

/**
 * Parses a decimal string directly into bigint units WITHOUT IEEE-754 float precision loss.
 */
function parseDecimalToUnits(raw: string, decimals: number): bigint | null {
  const trimmed = raw.trim().replace(/,/g, '.');
  if (!trimmed) return null;
  // Support scientific notation if present (e.g. "1e-6")
  let normalized = trimmed;
  if (/e/i.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return null;
    normalized = num.toFixed(Math.min(18, decimals));
  }
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const [intPart, fracPart = ''] = normalized.split('.');
  const clampedFrac = fracPart.slice(0, decimals);
  const cleanStr = clampedFrac.length > 0 ? `${intPart}.${clampedFrac}` : intPart;
  try {
    const val = ethers.parseUnits(cleanStr, decimals);
    return val > 0n ? val : null;
  } catch {
    return null;
  }
}

/**
 * Groups active orders at the exact same priceRaw into unified price levels while
 * strictly preserving FIFO (First-In, First-Out by lowest orderId) priority inside each level.
 */
function aggregateOrderLevels(
  orders: ExchangeOnChainOrder[],
  baseDecimals: number,
  quoteDecimals: number,
  userAddress: string | null,
  side: 'ask' | 'bid'
): AggregatedOrderLevel[] {
  const map = new Map<string, ExchangeOnChainOrder[]>();

  for (const o of orders) {
    if (!o.active || BigInt(o.remainingBaseRaw) <= 0n) continue;
    const list = map.get(o.priceRaw) || [];
    list.push(o);
    map.set(o.priceRaw, list);
  }

  const levels: Array<Omit<AggregatedOrderLevel, 'cumBase' | 'depthPct'>> = [];

  for (const [priceRaw, group] of map.entries()) {
    // Strictly sort within the same price level by lowest orderId first (FIFO priority!)
    const fifoOrders = [...group].sort((a, b) => {
      const ida = BigInt(a.orderId);
      const idb = BigInt(b.orderId);
      return ida < idb ? -1 : ida > idb ? 1 : 0;
    });

    let totalBaseRaw = 0n;
    let totalQuoteRaw = 0n;
    let hasMine = false;

    for (const o of fifoOrders) {
      totalBaseRaw += BigInt(o.remainingBaseRaw);
      totalQuoteRaw += BigInt(o.remainingQuoteRaw);
      if (userAddress && o.maker.toLowerCase() === userAddress.toLowerCase()) {
        hasMine = true;
      }
    }

    levels.push({
      priceRaw,
      priceFormatted: fifoOrders[0].priceFormatted,
      totalBaseRaw,
      totalBaseFormatted: ethers.formatUnits(totalBaseRaw, baseDecimals),
      totalQuoteRaw,
      totalQuoteFormatted: ethers.formatUnits(totalQuoteRaw, quoteDecimals),
      orders: fifoOrders,
      orderCount: fifoOrders.length,
      firstOrderId: fifoOrders[0].orderId,
      hasMine,
    });
  }

  // Sort levels by best price first:
  // Asks: lowest price first (index 0 = best ask)
  // Bids: highest price first (index 0 = best bid)
  levels.sort((a, b) => {
    const pa = BigInt(a.priceRaw);
    const pb = BigInt(b.priceRaw);
    if (pa === pb) return 0;
    return side === 'ask' ? (pa < pb ? -1 : 1) : pa > pb ? -1 : 1;
  });

  // Compute cumulative depth from best price outward (up to 50 price levels)
  const capped = levels.slice(0, 50);
  let cum = 0;
  const withCum = capped.map((lvl) => {
    cum += Number(lvl.totalBaseFormatted);
    return { ...lvl, cumBase: cum };
  });
  const maxCum = cum || 1;

  return withCum.map((lvl) => ({
    ...lvl,
    depthPct: Math.min(100, (lvl.cumBase / maxCum) * 100),
  }));
}

function TokenAvatar({
  logoUri,
  symbol,
  chainId,
  size = 'md',
}: {
  logoUri?: string;
  symbol: string;
  chainId?: number;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [failed, setFailed] = useState(false);
  const src = resolveMediaUri(logoUri) || getKnownTokenLogo(symbol, chainId);
  const dim =
    size === 'sm' ? 'h-5 w-5 text-[9px]' : size === 'lg' ? 'h-9 w-9 text-xs' : 'h-7 w-7 text-[10px]';

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={symbol}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${dim} rounded-full border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0`}
      />
    );
  }
  return (
    <div
      className={`${dim} rounded-full border border-[#DFD3C3] bg-[#F6F1EA] flex items-center justify-center font-display font-bold text-[#6B4226] shrink-0`}
    >
      {(symbol || 'TK').slice(0, 3)}
    </div>
  );
}

function DepthSvgChart({
  asks,
  bids,
  baseSymbol,
  quoteSymbol,
}: {
  asks: ExchangeOnChainOrder[];
  bids: ExchangeOnChainOrder[];
  baseSymbol: string;
  quoteSymbol: string;
}) {
  const { bidPoints, askPoints, minPrice, maxPrice, maxCum } = useMemo(() => {
    const bidMap = new Map<number, number>();
    for (const b of bids) {
      const p = Number(b.priceFormatted);
      const q = Number(b.remainingBaseFormatted);
      if (p > 0 && q > 0) bidMap.set(p, (bidMap.get(p) || 0) + q);
    }
    const askMap = new Map<number, number>();
    for (const a of asks) {
      const p = Number(a.priceFormatted);
      const q = Number(a.remainingBaseFormatted);
      if (p > 0 && q > 0) askMap.set(p, (askMap.get(p) || 0) + q);
    }

    const sortedBids = Array.from(bidMap.entries()).sort((a, b) => b[0] - a[0]);
    const sortedAsks = Array.from(askMap.entries()).sort((a, b) => a[0] - b[0]);

    let cumB = 0;
    const bPts: Array<{ price: number; cum: number }> = [];
    for (const [price, qty] of sortedBids) {
      cumB += qty;
      bPts.push({ price, cum: cumB });
    }
    bPts.reverse();

    let cumA = 0;
    const aPts: Array<{ price: number; cum: number }> = [];
    for (const [price, qty] of sortedAsks) {
      cumA += qty;
      aPts.push({ price, cum: cumA });
    }

    const allPrices = [...bPts.map((p) => p.price), ...aPts.map((p) => p.price)];
    const minP = allPrices.length > 0 ? Math.min(...allPrices) * 0.96 : 0;
    const maxP = allPrices.length > 0 ? Math.max(...allPrices) * 1.04 : 1;
    const maxC = Math.max(cumB, cumA, 0.000001);

    return {
      bidPoints: bPts,
      askPoints: aPts,
      minPrice: minP,
      maxPrice: maxP > minP ? maxP : minP + 1,
      maxCum: maxC,
    };
  }, [asks, bids]);

  if (bidPoints.length === 0 && askPoints.length === 0) {
    return (
      <div className="h-[360px] flex flex-col items-center justify-center text-center px-6 rounded-2xl bg-[#14100E] border border-[#3B2B21] text-[#FAF3EA]">
        <Layers className="h-8 w-8 text-[#D99B38] mb-2 opacity-80" />
        <p className="text-sm font-bold">Sin liquidez acumulada en este par todavía</p>
        <p className="text-xs text-[#B5A08E] mt-1 max-w-sm">
          La curva de profundidad se dibujará en tiempo real en cuanto existan órdenes límite de
          compra o venta activas en el contrato inteligente.
        </p>
      </div>
    );
  }

  const width = 760;
  const height = 320;
  const padX = 20;
  const padTop = 20;
  const padBottom = 30;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const toX = (price: number) => padX + ((price - minPrice) / (maxPrice - minPrice)) * plotW;
  const toY = (cum: number) => padTop + plotH - (cum / maxCum) * plotH;
  const baseY = padTop + plotH;

  const buildAreaPath = (pts: Array<{ price: number; cum: number }>) => {
    if (pts.length === 0) return { line: '', area: '' };
    const coords = pts.map((p) => `${toX(p.price).toFixed(1)},${toY(p.cum).toFixed(1)}`);
    const line = `M ${coords.join(' L ')}`;
    const firstX = toX(pts[0].price).toFixed(1);
    const lastX = toX(pts[pts.length - 1].price).toFixed(1);
    const area = `${line} L ${lastX},${baseY} L ${firstX},${baseY} Z`;
    return { line, area };
  };

  const bidSvg = buildAreaPath(bidPoints);
  const askSvg = buildAreaPath(askPoints);

  return (
    <div className="rounded-2xl bg-[#14100E] border border-[#3B2B21] p-4 text-[#F5EFE6]">
      <div className="flex items-center justify-between text-xs text-[#B5A08E] mb-2">
        <span>Profundidad Acumulada ({baseSymbol})</span>
        <span className="font-mono tabular-nums text-[#FAF3EA]">
          Máx: {formatNum(maxCum, 4)} {baseSymbol}
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-[310px] overflow-visible">
        <line x1={padX} y1={baseY} x2={width - padX} y2={baseY} stroke="#3B2B21" strokeWidth="1" />
        <line
          x1={padX}
          y1={padTop + plotH / 2}
          x2={width - padX}
          y2={padTop + plotH / 2}
          stroke="#261C16"
          strokeDasharray="4 4"
          strokeWidth="1"
        />

        {bidSvg.area && <path d={bidSvg.area} fill="rgba(34, 197, 94, 0.22)" />}
        {bidSvg.line && <path d={bidSvg.line} fill="none" stroke="#22C55E" strokeWidth="2.5" />}

        {askSvg.area && <path d={askSvg.area} fill="rgba(239, 68, 68, 0.22)" />}
        {askSvg.line && <path d={askSvg.line} fill="none" stroke="#EF4444" strokeWidth="2.5" />}

        {bidPoints.map((p, idx) => (
          <circle key={`b-${idx}`} cx={toX(p.price)} cy={toY(p.cum)} r="3.5" fill="#4ADE80" />
        ))}
        {askPoints.map((p, idx) => (
          <circle key={`a-${idx}`} cx={toX(p.price)} cy={toY(p.cum)} r="3.5" fill="#F87171" />
        ))}

        <text x={padX} y={height - 8} fontSize="11" fill="#A6907E" className="font-mono">
          {formatNum(minPrice, 5)} {quoteSymbol}
        </text>
        <text
          x={width - padX}
          y={height - 8}
          textAnchor="end"
          fontSize="11"
          fill="#A6907E"
          className="font-mono"
        >
          {formatNum(maxPrice, 5)} {quoteSymbol}
        </text>
      </svg>
    </div>
  );
}

export function ExchangePanel({
  networks,
  address,
  walletChainId,
  balances,
  onOpenWalletModal,
  onRefreshBalances,
  onRefreshLedger,
  getBrowserProviderAndSigner,
  switchOrAddNetwork,
  targetPairSelection,
}: ExchangePanelProps) {
  const evmNetworks = useMemo(
    () => networks.filter((n) => n.active && n.chainType !== 'solana' && n.chainId !== 101),
    [networks]
  );

  const [exchangeConfig, setExchangeConfig] = useState<PublicExchangeConfigResponse | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [selectedChainId, setSelectedChainId] = useState<number>(evmNetworks[0]?.chainId || 1);
  const [selectedPairId, setSelectedPairId] = useState<string>('');

  const [orderbook, setOrderbook] = useState<OrderBookApiResponse | null>(null);
  const [loadingBook, setLoadingBook] = useState(false);
  const [bookError, setBookError] = useState<string | null>(null);

  // Chart state: default to real Candlestick Chart with 15m/1h -> default 1h, supports all 9 requested intervals
  const [chartMode, setChartMode] = useState<'candles' | 'depth'>('candles');
  const [timeframe, setTimeframe] = useState<ExchangeTimeframe>('1h');

  // Expanded FIFO price level keys ("ask:<priceRaw>" or "bid:<priceRaw>")
  const [expandedLevels, setExpandedLevels] = useState<Record<string, boolean>>({});

  // Live balances of Base and Quote assets for the connected user
  const [baseBalanceFormatted, setBaseBalanceFormatted] = useState<string>('0');
  const [quoteBalanceFormatted, setQuoteBalanceFormatted] = useState<string>('0');
  const [loadingAssetBalances, setLoadingAssetBalances] = useState(false);

  // Order entry state
  const [orderSide, setOrderSide] = useState<'buy' | 'sell'>('buy');
  const [orderType, setOrderType] = useState<'limit' | 'market'>('limit');
  const [priceInput, setPriceInput] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [bookFilter, setBookFilter] = useState<'both' | 'bids' | 'asks'>('both');
  const [bottomTab, setBottomTab] = useState<'open' | 'history' | 'security'>('open');

  // Execution and live ERC-20 allowance state
  const [submitting, setSubmitting] = useState(false);
  const [approvingToken, setApprovingToken] = useState(false);
  const [spendingAllowanceRaw, setSpendingAllowanceRaw] = useState<bigint>(0n);
  const [loadingAllowance, setLoadingAllowance] = useState(false);
  const [userVaultAddress, setUserVaultAddress] = useState<string | null>(null);
  const [vaultTokenBalanceRaw, setVaultTokenBalanceRaw] = useState<bigint>(0n);
  const [stepLabel, setStepLabel] = useState('');
  const [txError, setTxError] = useState<string | null>(null);
  const [txSuccess, setTxSuccess] = useState<{ message: string; txHash: string } | null>(null);
  const [approvalNotice, setApprovalNotice] = useState<{ message: string; txHash: string } | null>(null);
  const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(null);

  // Guard against stale RPC nodes reverting freshly confirmed Step 1 allowance or vault deposits back to 0n
  const recentApprovalRef = useRef<{ key: string; amount: bigint; at: number } | null>(null);
  const recentVaultDepositRef = useRef<{ key: string; amount: bigint; at: number } | null>(null);

  // Track freshly confirmed on-chain orders (parsed from tx receipt logs) so lagging public RPCs never hide them
  const pendingConfirmedOrdersRef = useRef<
    Map<string, { order: ExchangeOnChainOrder; blockNumber: number; addedAt: number; cancelled?: boolean }>
  >(new Map());
  // Monotonic sequence counter so older in-flight polls never overwrite newer orderbook snapshots
  const orderbookReqSeqRef = useRef(0);

  const loadConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/exchange/config');
      if (res.ok) {
        const data = (await res.json()) as PublicExchangeConfigResponse;
        setExchangeConfig(data);
        if (data.pairs.length > 0) {
          setSelectedChainId((prev) => {
            const hasOnPrev = data.pairs.some((p) => p.chainId === prev);
            if (hasOnPrev) return prev;
            return data.pairs[0].chainId;
          });
        }
      }
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (!targetPairSelection) return;
    setSelectedChainId(targetPairSelection.chainId);
    setSelectedPairId(targetPairSelection.pairId);
    setPriceInput('');
    setAmountInput('');
    setExpandedLevels({});
  }, [targetPairSelection]);

  useEffect(() => {
    if (evmNetworks.length > 0 && !evmNetworks.some((n) => n.chainId === selectedChainId)) {
      setSelectedChainId(evmNetworks[0].chainId);
    }
  }, [evmNetworks, selectedChainId]);

  const selectedNetwork = useMemo(
    () => evmNetworks.find((n) => n.chainId === selectedChainId) || evmNetworks[0] || null,
    [evmNetworks, selectedChainId]
  );

  const chainPairs = useMemo(
    () => (exchangeConfig?.pairs || []).filter((p) => p.chainId === selectedNetwork?.chainId),
    [exchangeConfig, selectedNetwork]
  );

  useEffect(() => {
    if (chainPairs.length > 0) {
      if (!chainPairs.some((p) => p.id === selectedPairId)) {
        setSelectedPairId(chainPairs[0].id);
        setPriceInput('');
        setAmountInput('');
        setExpandedLevels({});
      }
    } else {
      setSelectedPairId('');
    }
  }, [chainPairs, selectedPairId]);

  const activePair = useMemo(
    () => chainPairs.find((p) => p.id === selectedPairId) || chainPairs[0] || null,
    [chainPairs, selectedPairId]
  );

  const activeChainContract = useMemo(() => {
    if (!exchangeConfig || !selectedNetwork) return null;
    return exchangeConfig.contractsByChain[String(selectedNetwork.chainId)] || null;
  }, [exchangeConfig, selectedNetwork]);

  /**
   * Direct browser wallet RPC reader:
   * Uses the same exhaustive multi-source union (getPairOrderIds + getUserOrderIds + nextOrderId scan)
   * so EVERY existing and newly placed Sell & Buy order is guaranteed visible even if public RPC lags.
   */
  const readOrdersDirectFromWallet = useCallback(
    async (
      pair: ExchangePair,
      contractAddr: string,
      existingTrades: ExchangeOnChainTrade[]
    ): Promise<OrderBookApiResponse | null> => {
      if (!address || walletChainId !== pair.chainId) return null;
      try {
        const { browserProvider } = await getBrowserProviderAndSigner();
        const latestBlock = await browserProvider.getBlockNumber();
        const exchange = new ethers.Contract(contractAddr, BLESS_EXCHANGE_ABI, browserProvider);

        const [
          onChainBuyFee,
          onChainSellFee,
          onChainFeeRecipient,
          onChainPaused,
          onChainOwner,
          onChainPair,
          nextOrderIdBig,
        ] = await Promise.all([
          exchange.buyFeeBps().catch(() => BigInt(exchangeConfig?.buyFeeBps ?? 10)),
          exchange.sellFeeBps().catch(() => BigInt(exchangeConfig?.sellFeeBps ?? 10)),
          exchange.feeRecipient().catch(() => exchangeConfig?.feeRecipientAddress || ethers.ZeroAddress),
          exchange.paused().catch(() => false),
          exchange.owner().catch(() => ethers.ZeroAddress),
          exchange.pairs(pair.pairIdHex).catch(() => null),
          exchange.nextOrderId().catch(() => 1n),
        ]);

        const candidateIdSet = new Set<string>();
        let maxPairId = 0n;

        try {
          const ids = await exchange.getPairOrderIds(pair.pairIdHex);
          if (Array.isArray(ids)) {
            for (const rawId of ids) {
              const bid = BigInt(rawId);
              if (bid > 0n) {
                candidateIdSet.add(bid.toString());
                if (bid > maxPairId) maxPairId = bid;
              }
            }
          }
        } catch {
          // continue with other sources
        }

        try {
          const userIds = await exchange.getUserOrderIds(address);
          if (Array.isArray(userIds)) {
            for (const rawId of userIds) {
              const bid = BigInt(rawId);
              if (bid > 0n) candidateIdSet.add(bid.toString());
            }
          }
        } catch {
          // continue with other sources
        }

        const nextIdNum = Number(nextOrderIdBig || 1n);
        if (
          nextIdNum > 1 &&
          (candidateIdSet.size === 0 ||
            nextIdNum <= 400 ||
            maxPairId < BigInt(nextIdNum - 1))
        ) {
          const start = Math.max(1, nextIdNum - 400);
          for (let oid = start; oid < nextIdNum; oid++) candidateIdSet.add(String(oid));
        }

        const targetIds = Array.from(candidateIdSet)
          .map((s) => BigInt(s))
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
          .slice(-400);

        const parseWalletOrder = (o: ethers.Result, oid: bigint): ExchangeOnChainOrder | null => {
          const initialBase = BigInt(o.initialBase ?? o[5] ?? 0n);
          const remainingBase = BigInt(o.remainingBase ?? o[6] ?? 0n);
          const remainingQuote = BigInt(o.remainingQuote ?? o[7] ?? 0n);
          const price = BigInt(o.price ?? o[4] ?? 0n);
          const filledBase = initialBase > remainingBase ? initialBase - remainingBase : 0n;
          const filledPercent =
            initialBase > 0n
              ? Math.min(100, Math.round(Number((filledBase * 10000n) / initialBase) / 100))
              : 0;
          const makerRaw = String(o.maker ?? o[2] ?? ethers.ZeroAddress);
          if (!ethers.isAddress(makerRaw) || makerRaw === ethers.ZeroAddress) return null;
          return {
            orderId: BigInt(o.id ?? o[0] ?? oid).toString(),
            pairIdHex: String(o.pairId ?? o[1] ?? pair.pairIdHex),
            maker: ethers.getAddress(makerRaw),
            isBuy: toStrictBool(o.isBuy !== undefined ? o.isBuy : o[3]),
            priceRaw: price.toString(),
            priceFormatted: ethers.formatUnits(price, 18),
            initialBaseRaw: initialBase.toString(),
            remainingBaseRaw: remainingBase.toString(),
            remainingBaseFormatted: ethers.formatUnits(remainingBase, pair.base.decimals),
            remainingQuoteRaw: remainingQuote.toString(),
            remainingQuoteFormatted: ethers.formatUnits(remainingQuote, pair.quote.decimals),
            filledPercent,
            createdAt: Number(o.createdAt ?? o[8] ?? 0),
            active: toStrictBool(o.active !== undefined ? o.active : o[9]),
          };
        };

        const fetchedMap = new Map<string, ExchangeOnChainOrder>();
        for (let i = 0; i < targetIds.length; i += 4) {
          const slice = targetIds.slice(i, i + 4);
          const batch = await Promise.all(
            slice.map(async (oid) => {
              for (let attempt = 0; attempt < 2; attempt++) {
                try {
                  const o = await exchange.orders(oid);
                  const parsed = parseWalletOrder(o as ethers.Result, oid);
                  if (parsed && parsed.orderId !== '0') return parsed;
                  const o2 = await exchange.getOrder(oid);
                  return parseWalletOrder(o2 as ethers.Result, oid);
                } catch {
                  try {
                    const o2 = await exchange.getOrder(oid);
                    return parseWalletOrder(o2 as ethers.Result, oid);
                  } catch {
                    if (attempt === 0) await new Promise((r) => setTimeout(r, 150));
                  }
                }
              }
              return null;
            })
          );
          for (const item of batch) {
            if (!item) continue;
            if (item.orderId === '0') continue;
            if (item.pairIdHex.toLowerCase() !== pair.pairIdHex.toLowerCase()) continue;
            fetchedMap.set(item.orderId, item);
          }
        }

        const fetched = Array.from(fetchedMap.values());
        const activeOrders = fetched.filter((o) => o.active && BigInt(o.remainingBaseRaw) > 0n);
        const asks = activeOrders
          .filter((o) => !o.isBuy)
          .sort((a, b) => {
            const pa = BigInt(a.priceRaw);
            const pb = BigInt(b.priceRaw);
            if (pa !== pb) return pa < pb ? -1 : 1;
            const ida = BigInt(a.orderId);
            const idb = BigInt(b.orderId);
            return ida < idb ? -1 : ida > idb ? 1 : 0;
          });
        const bids = activeOrders
          .filter((o) => o.isBuy)
          .sort((a, b) => {
            const pa = BigInt(a.priceRaw);
            const pb = BigInt(b.priceRaw);
            if (pa !== pb) return pa > pb ? -1 : 1;
            const ida = BigInt(a.orderId);
            const idb = BigInt(b.orderId);
            return ida < idb ? -1 : ida > idb ? 1 : 0;
          });
        const userOrders = fetched
          .filter((o) => o.maker.toLowerCase() === address.toLowerCase())
          .sort((a, b) => Number(BigInt(b.orderId) - BigInt(a.orderId)));

        return {
          contractDeployed: true,
          contractAddress: contractAddr,
          pairRegisteredOnChain: Boolean(onChainPair && onChainPair.exists && onChainPair.active),
          paused: Boolean(onChainPaused),
          buyFeeBps: Number(onChainBuyFee),
          sellFeeBps: Number(onChainSellFee),
          feeRecipient: String(onChainFeeRecipient),
          owner: String(onChainOwner),
          latestBlock,
          asks,
          bids,
          userOrders,
          trades: existingTrades,
        };
      } catch {
        return null;
      }
    },
    [address, walletChainId, getBrowserProviderAndSigner, exchangeConfig]
  );

  /**
   * Reconciles backend RPC and connected wallet RPC snapshots so that:
   * - Higher block height wins for any conflicting orderId
   * - Active Buy/Sell orders missed by a rate-limited/stale public RPC are preserved from the fresher RPC
   * - Verified backend trade history is always retained for the candlestick chart
   */
  const reconcileOrderbooks = useCallback(
    (
      backendBook: OrderBookApiResponse | null,
      walletBook: OrderBookApiResponse | null
    ): OrderBookApiResponse | null => {
      if (!backendBook && !walletBook) return null;
      if (!backendBook) return walletBook;
      if (!walletBook) return backendBook;

      const bBlk = backendBook.latestBlock || 0;
      const wBlk = walletBook.latestBlock || 0;

      // Primary is the fresher snapshot (wallet wins ties because it reflects user's own signed txs immediately)
      const primary = wBlk >= bBlk ? walletBook : backendBook;
      const secondary = wBlk >= bBlk ? backendBook : walletBook;

      const mergedById = new Map<string, ExchangeOnChainOrder>();
      const addSecondary = (list: ExchangeOnChainOrder[]) => {
        for (const o of list) {
          if (!mergedById.has(o.orderId)) mergedById.set(o.orderId, o);
        }
      };
      const addPrimary = (list: ExchangeOnChainOrder[]) => {
        for (const o of list) {
          mergedById.set(o.orderId, o);
        }
      };

      // Only import secondary orders that aren't known to be closed/cancelled in primary
      const primaryKnownIds = new Set<string>([
        ...primary.asks.map((o) => o.orderId),
        ...primary.bids.map((o) => o.orderId),
        ...primary.userOrders.map((o) => o.orderId),
      ]);

      addPrimary(primary.asks);
      addPrimary(primary.bids);
      addPrimary(primary.userOrders);

      // If secondary saw orders that primary didn't return at all (e.g. rate-limited batch), include them
      if (Math.abs(wBlk - bBlk) <= 25 || (primary.asks.length === 0 && secondary.asks.length > 0)) {
        addSecondary(secondary.asks.filter((o) => !primaryKnownIds.has(o.orderId)));
        addSecondary(secondary.bids.filter((o) => !primaryKnownIds.has(o.orderId)));
        addSecondary(secondary.userOrders.filter((o) => !primaryKnownIds.has(o.orderId)));
      }

      const allOrders = Array.from(mergedById.values());
      const activeOrders = allOrders.filter((o) => o.active && BigInt(o.remainingBaseRaw) > 0n);

      const asks = activeOrders
        .filter((o) => !o.isBuy)
        .sort((a, b) => {
          const pa = BigInt(a.priceRaw);
          const pb = BigInt(b.priceRaw);
          if (pa !== pb) return pa < pb ? -1 : 1;
          const ida = BigInt(a.orderId);
          const idb = BigInt(b.orderId);
          return ida < idb ? -1 : ida > idb ? 1 : 0;
        });

      const bids = activeOrders
        .filter((o) => o.isBuy)
        .sort((a, b) => {
          const pa = BigInt(a.priceRaw);
          const pb = BigInt(b.priceRaw);
          if (pa !== pb) return pa > pb ? -1 : 1;
          const ida = BigInt(a.orderId);
          const idb = BigInt(b.orderId);
          return ida < idb ? -1 : ida > idb ? 1 : 0;
        });

      const userOrders = address
        ? allOrders
            .filter((o) => o.maker.toLowerCase() === address.toLowerCase())
            .sort((a, b) => Number(BigInt(b.orderId) - BigInt(a.orderId)))
        : primary.userOrders;

      return {
        ...primary,
        contractHasCancunMcopy: Boolean(
          backendBook.contractHasCancunMcopy || walletBook.contractHasCancunMcopy
        ),
        latestBlock: Math.max(bBlk, wBlk),
        asks,
        bids,
        userOrders,
        trades: backendBook.trades?.length ? backendBook.trades : walletBook.trades || [],
      };
    },
    [address]
  );

  const mergePendingOrdersIntoBook = useCallback(
    (book: OrderBookApiResponse, pairIdHex: string): OrderBookApiResponse => {
      const latestBlk = book.latestBlock || 0;
      const nowMs = Date.now();
      const pendingEntries = Array.from(pendingConfirmedOrdersRef.current.values()).filter(
        (entry) => entry.order.pairIdHex.toLowerCase() === pairIdHex.toLowerCase()
      );
      if (pendingEntries.length === 0) return book;

      let asks = [...book.asks];
      let bids = [...book.bids];
      let userOrders = [...book.userOrders];

      for (const entry of pendingEntries) {
        const alreadyInBook = entry.order.isBuy
          ? bids.some((o) => o.orderId === entry.order.orderId)
          : asks.some((o) => o.orderId === entry.order.orderId);
        const alreadyClosedInUser = userOrders.some(
          (o) =>
            o.orderId === entry.order.orderId &&
            (!o.active || BigInt(o.remainingBaseRaw) === 0n)
        );

        // Only release the local buffer entry once confirmed present in chain read, confirmed closed, or expired (90s)
        if (entry.cancelled) {
          if (latestBlk > 0 && latestBlk >= entry.blockNumber + 3 && !alreadyInBook) {
            pendingConfirmedOrdersRef.current.delete(entry.order.orderId);
            continue;
          }
          asks = asks.filter((o) => o.orderId !== entry.order.orderId);
          bids = bids.filter((o) => o.orderId !== entry.order.orderId);
          userOrders = userOrders.map((o) =>
            o.orderId === entry.order.orderId
              ? { ...o, active: false, remainingBaseRaw: '0', remainingBaseFormatted: '0' }
              : o
          );
          continue;
        }

        if (
          alreadyInBook ||
          alreadyClosedInUser ||
          nowMs - entry.addedAt > 90_000
        ) {
          pendingConfirmedOrdersRef.current.delete(entry.order.orderId);
          continue;
        }

        if (entry.order.active && BigInt(entry.order.remainingBaseRaw) > 0n) {
          if (entry.order.isBuy) {
            bids.push(entry.order);
            bids.sort((a, b) => {
              const pa = BigInt(a.priceRaw);
              const pb = BigInt(b.priceRaw);
              if (pa !== pb) return pa > pb ? -1 : 1;
              const ida = BigInt(a.orderId);
              const idb = BigInt(b.orderId);
              return ida < idb ? -1 : ida > idb ? 1 : 0;
            });
          } else {
            asks.push(entry.order);
            asks.sort((a, b) => {
              const pa = BigInt(a.priceRaw);
              const pb = BigInt(b.priceRaw);
              if (pa !== pb) return pa < pb ? -1 : 1;
              const ida = BigInt(a.orderId);
              const idb = BigInt(b.orderId);
              return ida < idb ? -1 : ida > idb ? 1 : 0;
            });
          }
        }

        if (
          address &&
          entry.order.maker.toLowerCase() === address.toLowerCase() &&
          !userOrders.some((o) => o.orderId === entry.order.orderId)
        ) {
          userOrders.unshift(entry.order);
        }
      }

      return { ...book, asks, bids, userOrders };
    },
    [address]
  );

  const loadOrderbook = useCallback(
    async (minBlockNumber?: number) => {
      if (!selectedNetwork || !activePair) {
        setOrderbook(null);
        return;
      }
      const reqSeq = ++orderbookReqSeqRef.current;
      setLoadingBook(true);
      setBookError(null);
      try {
        const qs = new URLSearchParams({
          chainId: String(selectedNetwork.chainId),
          pairIdHex: activePair.pairIdHex,
        });
        if (address) qs.set('userAddress', address);

        const canReadWalletDirect = Boolean(
          address &&
            walletChainId === activePair.chainId &&
            activeChainContract?.contractAddress
        );

        // Fetch backend RPC and connected wallet RPC in parallel so existing & new Sell/Buy orders always match live chain state!
        const [backendResult, walletResult] = await Promise.all([
          fetch(`/api/exchange/orderbook?${qs.toString()}`)
            .then(async (res) => {
              const json = (await res.json()) as OrderBookApiResponse & { error?: string };
              if (!res.ok) throw new Error(json.error || 'Error cargando libro de órdenes.');
              return json;
            })
            .catch((err) => ({ __err: err } as { __err: unknown })),
          canReadWalletDirect && activeChainContract?.contractAddress
            ? readOrdersDirectFromWallet(activePair, activeChainContract.contractAddress, [])
            : Promise.resolve(null),
        ]);

        // Discard stale responses if a newer refresh already started
        if (reqSeq !== orderbookReqSeqRef.current) return;

        const backendBook = '__err' in backendResult ? null : backendResult;
        const backendErr = '__err' in backendResult ? backendResult.__err : null;

        let reconciled = reconcileOrderbooks(backendBook, walletResult);

        // If a minBlockNumber was requested and we still haven't reached it via backend, retry wallet read once
        if (
          reconciled &&
          typeof minBlockNumber === 'number' &&
          minBlockNumber > 0 &&
          (reconciled.latestBlock || 0) < minBlockNumber &&
          canReadWalletDirect &&
          activeChainContract?.contractAddress
        ) {
          const retryWallet = await readOrdersDirectFromWallet(
            activePair,
            activeChainContract.contractAddress,
            reconciled.trades || []
          );
          if (reqSeq !== orderbookReqSeqRef.current) return;
          if (retryWallet) {
            reconciled = reconcileOrderbooks(reconciled, retryWallet);
          }
        }

        if (reconciled) {
          setOrderbook(mergePendingOrdersIntoBook(reconciled, activePair.pairIdHex));
          setBookError(null);
        } else if (backendErr) {
          throw backendErr;
        }
      } catch (err) {
        if (reqSeq !== orderbookReqSeqRef.current) return;
        setBookError(err instanceof Error ? err.message : 'Error consultando el libro de órdenes.');
      } finally {
        if (reqSeq === orderbookReqSeqRef.current) {
          setLoadingBook(false);
        }
      }
    },
    [
      selectedNetwork,
      activePair,
      address,
      walletChainId,
      activeChainContract,
      readOrdersDirectFromWallet,
      reconcileOrderbooks,
      mergePendingOrdersIntoBook,
    ]
  );

  useEffect(() => {
    loadOrderbook();
  }, [loadOrderbook]);

  // Periodic background refresh every 15s while viewing an active pair
  useEffect(() => {
    if (!activePair) return;
    const timer = setInterval(() => {
      loadOrderbook();
    }, 15000);
    return () => clearInterval(timer);
  }, [activePair, loadOrderbook]);

  // Load live user balances for activePair.base and activePair.quote
  const refreshPairAssetBalances = useCallback(async () => {
    if (!address || !selectedNetwork || !activePair) {
      setBaseBalanceFormatted('0');
      setQuoteBalanceFormatted('0');
      return;
    }
    setLoadingAssetBalances(true);
    try {
      const nativeBalObj = balances.find((b) => b.chainId === selectedNetwork.chainId);
      const nativeBal = nativeBalObj?.status === 'ok' ? nativeBalObj.balanceFormatted : '0';

      const readSideBalance = async (side: ExchangePair['base']): Promise<string> => {
        if (side.assetKind === 'native') {
          return nativeBal;
        }
        let backendBal: string | null = null;
        try {
          const res = await fetch('/api/rpc/token-info', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chainId: selectedNetwork.chainId,
              tokenAddress: side.tokenAddress,
              userAddress: address,
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as { userBalanceFormatted?: string };
            if (data.userBalanceFormatted !== undefined) {
              backendBal = data.userBalanceFormatted;
            }
          }
        } catch {
          // fall through to wallet RPC
        }

        // If backend succeeded with a non-zero balance, return it immediately
        if (backendBal !== null && Number(backendBal) > 0) {
          return backendBal;
        }

        // Direct wallet balanceOf fallback when connected to the same chain (prevents 0 balance on rate-limited public RPCs)
        if (walletChainId === selectedNetwork.chainId && ethers.isAddress(side.tokenAddress)) {
          try {
            const { browserProvider } = await getBrowserProviderAndSigner();
            const token = new ethers.Contract(
              ethers.getAddress(side.tokenAddress),
              ERC20_APPROVE_ABI,
              browserProvider
            );
            const rawBal = (await token.balanceOf(address)) as bigint;
            return ethers.formatUnits(rawBal, side.decimals);
          } catch {
            // fall back to backend result
          }
        }

        return backendBal || '0';
      };

      const [bBal, qBal] = await Promise.all([
        readSideBalance(activePair.base),
        readSideBalance(activePair.quote),
      ]);
      setBaseBalanceFormatted(bBal);
      setQuoteBalanceFormatted(qBal);
    } catch {
      // keep previous
    } finally {
      setLoadingAssetBalances(false);
    }
  }, [address, selectedNetwork, activePair, balances, walletChainId, getBrowserProviderAndSigner]);

  useEffect(() => {
    refreshPairAssetBalances();
  }, [refreshPairAssetBalances]);

  // Strictly sorted FIFO on-chain orders
  const asks = orderbook?.asks || []; // sorted (price ASC, orderId ASC)
  const bids = orderbook?.bids || []; // sorted (price DESC, orderId ASC)
  const trades = orderbook?.trades || [];

  // Same-price aggregated order levels with strict FIFO internal queue
  const aggregatedAsks = useMemo(
    () =>
      activePair
        ? aggregateOrderLevels(
            asks,
            activePair.base.decimals,
            activePair.quote.decimals,
            address,
            'ask'
          )
        : [],
    [asks, activePair, address]
  );

  const aggregatedBids = useMemo(
    () =>
      activePair
        ? aggregateOrderLevels(
            bids,
            activePair.base.decimals,
            activePair.quote.decimals,
            address,
            'bid'
          )
        : [],
    [bids, activePair, address]
  );

  // Display order for Asks: highest price at top, best (lowest) ask anchored at bottom right above Spread
  const asksForDisplay = useMemo(() => [...aggregatedAsks].reverse(), [aggregatedAsks]);
  // Display order for Bids: best (highest) bid at top right below Spread, descending downwards
  const bidsForDisplay = aggregatedBids;

  // Map orderId -> FIFO queue position within its exact price level
  const fifoPositionMap = useMemo(() => {
    const map = new Map<string, { pos: number; total: number }>();
    for (const lvl of [...aggregatedAsks, ...aggregatedBids]) {
      lvl.orders.forEach((o, idx) => {
        map.set(o.orderId, { pos: idx + 1, total: lvl.orderCount });
      });
    }
    return map;
  }, [aggregatedAsks, aggregatedBids]);

  // Guarantee 100% parity between Libro de Órdenes (Asks + Bids) and Mis Órdenes Abiertas
  const userOpenOrders = useMemo(() => {
    const map = new Map<string, ExchangeOnChainOrder>();
    for (const o of orderbook?.userOrders || []) {
      if (o.active && BigInt(o.remainingBaseRaw) > 0n) {
        map.set(o.orderId, o);
      }
    }
    if (address) {
      const lower = address.toLowerCase();
      for (const o of [...asks, ...bids]) {
        if (o.active && BigInt(o.remainingBaseRaw) > 0n && o.maker.toLowerCase() === lower) {
          map.set(o.orderId, o);
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => Number(BigInt(b.orderId) - BigInt(a.orderId)));
  }, [orderbook, asks, bids, address]);

  const userClosedOrders = useMemo(
    () => (orderbook?.userOrders || []).filter((o) => !o.active || BigInt(o.remainingBaseRaw) === 0n),
    [orderbook]
  );

  const bestAsk = asks[0] ? Number(asks[0].priceFormatted) : null;
  const bestBid = bids[0] ? Number(bids[0].priceFormatted) : null;
  const lastTradePrice = trades[0] ? Number(trades[0].priceFormatted) : null;
  const displayMidPrice =
    lastTradePrice ??
    (bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : bestAsk ?? bestBid);

  const spreadInfo = useMemo(() => {
    if (bestAsk === null || bestBid === null || bestAsk < bestBid) return null;
    const abs = bestAsk - bestBid;
    const pct = bestAsk > 0 ? (abs / bestAsk) * 100 : 0;
    return { abs, pct };
  }, [bestAsk, bestBid]);

  const effectiveBuyFeeBps = orderbook?.buyFeeBps ?? exchangeConfig?.buyFeeBps ?? 10;
  const effectiveSellFeeBps = orderbook?.sellFeeBps ?? exchangeConfig?.sellFeeBps ?? 10;
  const activeFeeBps = orderSide === 'buy' ? effectiveBuyFeeBps : effectiveSellFeeBps;

  // Exact bigint price & amount parsing (avoids IEEE-754 float precision bugs!)
  const effectivePriceWei = useMemo(() => {
    if (orderType === 'market') {
      if (orderSide === 'buy') {
        const best = asks[0];
        return best ? BigInt(best.priceRaw) : null;
      }
      const best = bids[0];
      return best ? BigInt(best.priceRaw) : null;
    }
    return parseDecimalToUnits(priceInput, 18);
  }, [orderType, orderSide, priceInput, asks, bids]);

  const effectivePriceNum = useMemo(() => {
    if (effectivePriceWei === null) return 0;
    return Number(ethers.formatUnits(effectivePriceWei, 18));
  }, [effectivePriceWei]);

  const amountUnits = useMemo(() => {
    if (!activePair) return null;
    return parseDecimalToUnits(amountInput, activePair.base.decimals);
  }, [amountInput, activePair]);

  const amountNum = useMemo(() => {
    if (!activePair || amountUnits === null) return 0;
    return Number(ethers.formatUnits(amountUnits, activePair.base.decimals));
  }, [amountUnits, activePair]);

  const totalQuoteNum = effectivePriceNum > 0 && amountNum > 0 ? effectivePriceNum * amountNum : 0;

  // Detect if a Limit order joins an existing same-price level on the SAME side (FIFO aggregation notice)
  const matchingSameSideLevel = useMemo(() => {
    if (orderType !== 'limit' || effectivePriceWei === null) return null;
    const priceStr = effectivePriceWei.toString();
    const list = orderSide === 'buy' ? aggregatedBids : aggregatedAsks;
    return list.find((lvl) => lvl.priceRaw === priceStr) || null;
  }, [orderType, effectivePriceWei, orderSide, aggregatedBids, aggregatedAsks]);

  // Strict FIFO Counter-Order Matching:
  // Preserves (best price first, then lowest orderId first — FIFO!)
  const matchingCounterOrders = useMemo(() => {
    if (!activePair || amountUnits === null || amountUnits <= 0n) return [];
    const candidates = orderSide === 'buy' ? asks : bids;

    if (orderType === 'market') {
      const selected: ExchangeOnChainOrder[] = [];
      let remaining = amountUnits;
      for (const o of candidates) {
        if (address && o.maker.toLowerCase() === address.toLowerCase()) continue;
        selected.push(o);
        const avail = BigInt(o.remainingBaseRaw);
        remaining = remaining > avail ? remaining - avail : 0n;
        if (remaining === 0n || selected.length >= 20) break;
      }
      return selected;
    }

    if (effectivePriceWei === null) return [];
    const selected: ExchangeOnChainOrder[] = [];
    let remaining = amountUnits;
    for (const o of candidates) {
      if (address && o.maker.toLowerCase() === address.toLowerCase()) continue;
      const p = BigInt(o.priceRaw);
      const crosses = orderSide === 'buy' ? p <= effectivePriceWei : p >= effectivePriceWei;
      if (!crosses) break; // candidates are already sorted by best price first
      selected.push(o);
      const avail = BigInt(o.remainingBaseRaw);
      remaining = remaining > avail ? remaining - avail : 0n;
      if (remaining === 0n || selected.length >= 20) break;
    }
    return selected;
  }, [activePair, amountUnits, orderType, effectivePriceWei, orderSide, asks, bids, address]);

  // Active asset being spent for the current order ticket (Quote for Buy, Base for Sell)
  const activeSpendingAsset = useMemo(() => {
    if (!activePair) return null;
    return orderSide === 'buy' ? activePair.quote : activePair.base;
  }, [activePair, orderSide]);

  // Exact raw units of activeSpendingAsset required for this order
  const requiredSpendingUnits = useMemo(() => {
    if (!activePair || amountUnits === null || amountUnits <= 0n) return null;
    if (orderSide === 'sell') return amountUnits;
    const priceForCalc =
      orderType === 'market' && matchingCounterOrders.length > 0
        ? BigInt(matchingCounterOrders[matchingCounterOrders.length - 1].priceRaw)
        : effectivePriceWei;
    if (priceForCalc === null || priceForCalc <= 0n) return null;
    return calcQuoteAmountLocal(
      amountUnits,
      priceForCalc,
      activePair.base.decimals,
      activePair.quote.decimals
    );
  }, [activePair, amountUnits, orderSide, orderType, matchingCounterOrders, effectivePriceWei]);

  // Live ERC-20 allowance reader (wallet RPC + backend multi-RPC fallback)
  const refreshSpendingAllowance = useCallback(async (): Promise<bigint> => {
    if (
      !address ||
      !selectedNetwork ||
      !activeChainContract ||
      !activeSpendingAsset ||
      activeSpendingAsset.assetKind !== 'erc20' ||
      !ethers.isAddress(activeSpendingAsset.tokenAddress)
    ) {
      setSpendingAllowanceRaw(0n);
      return 0n;
    }
    setLoadingAllowance(true);
    try {
      const tokenAddr = ethers.getAddress(activeSpendingAsset.tokenAddress);
      const spenderAddr = ethers.getAddress(activeChainContract.contractAddress);
      let walletAllow: bigint | null = null;
      let backendAllow: bigint | null = null;

      const reads: Promise<void>[] = [];

      if (walletChainId === selectedNetwork.chainId) {
        reads.push(
          (async () => {
            try {
              const { browserProvider } = await getBrowserProviderAndSigner();
              const token = new ethers.Contract(tokenAddr, ERC20_APPROVE_ABI, browserProvider);
              walletAllow = (await token.allowance(address, spenderAddr)) as bigint;
            } catch {
              // fallback to backend
            }
          })()
        );
      }

      reads.push(
        (async () => {
          try {
            const res = await fetch('/api/rpc/token-allowance', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chainId: selectedNetwork.chainId,
                tokenAddress: tokenAddr,
                ownerAddress: address,
                spenderAddress: spenderAddr,
              }),
            });
            if (res.ok) {
              const data = (await res.json()) as { allowanceRaw?: string };
              if (data.allowanceRaw !== undefined) {
                backendAllow = BigInt(data.allowanceRaw);
              }
            }
          } catch {
            // ignore backend error
          }
        })()
      );

      await Promise.all(reads);
      const approvalKey = `${selectedNetwork.chainId}:${tokenAddr.toLowerCase()}:${spenderAddr.toLowerCase()}`;
      let resolved =
        walletAllow !== null ? walletAllow : backendAllow !== null ? backendAllow : 0n;
      const recent = recentApprovalRef.current;
      if (recent && recent.key === approvalKey && Date.now() - recent.at < 30_000) {
        if (backendAllow !== null && backendAllow > resolved) {
          resolved = backendAllow;
        }
        if (resolved < recent.amount) {
          resolved = recent.amount;
        }
      }
      setSpendingAllowanceRaw(resolved);
      return resolved;
    } catch {
      return 0n;
    } finally {
      setLoadingAllowance(false);
    }
  }, [
    address,
    selectedNetwork,
    activeChainContract,
    activeSpendingAsset,
    walletChainId,
    getBrowserProviderAndSigner,
  ]);

  const supportsPersonalVault = Boolean(orderbook?.supportsPersonalVault);

  // Live Personal Vault reader (zero-transferFrom direct ERC-20 deposit mode)
  const refreshVaultState = useCallback(
    async (knownVaultAddr?: string | null): Promise<{ vaultAddr: string | null; balance: bigint }> => {
      if (
        !address ||
        !selectedNetwork ||
        !activeChainContract ||
        !activeSpendingAsset ||
        activeSpendingAsset.assetKind !== 'erc20' ||
        !ethers.isAddress(activeSpendingAsset.tokenAddress)
      ) {
        setVaultTokenBalanceRaw(0n);
        return { vaultAddr: null, balance: 0n };
      }

      try {
        const contractAddr = ethers.getAddress(activeChainContract.contractAddress);
        const tokenAddr = ethers.getAddress(activeSpendingAsset.tokenAddress);
        let resolvedVault: string | null =
          knownVaultAddr && ethers.isAddress(knownVaultAddr)
            ? ethers.getAddress(knownVaultAddr)
            : orderbook?.userVaultAddress && ethers.isAddress(orderbook.userVaultAddress)
              ? ethers.getAddress(orderbook.userVaultAddress)
              : null;

        if (!resolvedVault && walletChainId === selectedNetwork.chainId) {
          try {
            const { browserProvider } = await getBrowserProviderAndSigner();
            const ex = new ethers.Contract(contractAddr, BLESS_EXCHANGE_ABI, browserProvider);
            const v = (await ex.userVaults(address)) as string;
            if (v && ethers.isAddress(v) && v.toLowerCase() !== ethers.ZeroAddress.toLowerCase()) {
              resolvedVault = ethers.getAddress(v);
            }
          } catch {
            // contract may not have vault support or RPC failed
          }
        }

        if (resolvedVault) {
          setUserVaultAddress(resolvedVault);
        }

        if (!resolvedVault) {
          setVaultTokenBalanceRaw(0n);
          return { vaultAddr: null, balance: 0n };
        }

        let walletBal: bigint | null = null;
        let backendBal: bigint | null = null;

        const reads: Promise<void>[] = [];
        if (walletChainId === selectedNetwork.chainId) {
          reads.push(
            (async () => {
              try {
                const { browserProvider } = await getBrowserProviderAndSigner();
                const tok = new ethers.Contract(tokenAddr, ERC20_APPROVE_ABI, browserProvider);
                walletBal = (await tok.balanceOf(resolvedVault)) as bigint;
              } catch {
                // fallback to backend
              }
            })()
          );
        }
        reads.push(
          (async () => {
            try {
              const res = await fetch('/api/rpc/token-allowance', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  chainId: selectedNetwork.chainId,
                  tokenAddress: tokenAddr,
                  ownerAddress: resolvedVault,
                  spenderAddress: contractAddr,
                }),
              });
              if (res.ok) {
                const d = (await res.json()) as { balanceRaw?: string };
                if (d.balanceRaw !== undefined) backendBal = BigInt(d.balanceRaw);
              }
            } catch {
              // ignore
            }
          })()
        );

        await Promise.all(reads);
        const vaultKey = `${selectedNetwork.chainId}:${tokenAddr.toLowerCase()}:${resolvedVault.toLowerCase()}`;
        let resolvedBal = walletBal !== null ? walletBal : backendBal !== null ? backendBal : 0n;
        const recent = recentVaultDepositRef.current;
        if (recent && recent.key === vaultKey && Date.now() - recent.at < 30_000) {
          if (backendBal !== null && backendBal > resolvedBal) resolvedBal = backendBal;
          if (resolvedBal < recent.amount) resolvedBal = recent.amount;
        }

        setVaultTokenBalanceRaw(resolvedBal);
        return { vaultAddr: resolvedVault, balance: resolvedBal };
      } catch {
        return { vaultAddr: userVaultAddress, balance: 0n };
      }
    },
    [
      address,
      selectedNetwork,
      activeChainContract,
      activeSpendingAsset,
      orderbook?.userVaultAddress,
      walletChainId,
      getBrowserProviderAndSigner,
      userVaultAddress,
    ]
  );

  // Sync known vault address from orderbook response
  useEffect(() => {
    if (orderbook?.userVaultAddress && ethers.isAddress(orderbook.userVaultAddress)) {
      setUserVaultAddress(ethers.getAddress(orderbook.userVaultAddress));
    } else if (orderbook && !orderbook.supportsPersonalVault) {
      setUserVaultAddress(null);
    }
  }, [orderbook?.userVaultAddress, orderbook?.supportsPersonalVault]);

  // Clear stale allowance & step notices when switching token / side / contract / account
  useEffect(() => {
    setSpendingAllowanceRaw(0n);
    setVaultTokenBalanceRaw(0n);
    setApprovalNotice(null);
    refreshSpendingAllowance();
    refreshVaultState();
  }, [
    refreshSpendingAllowance,
    refreshVaultState,
    activeSpendingAsset?.tokenAddress,
    activeChainContract?.contractAddress,
    address,
    orderSide,
    activePair?.id,
  ]);

  const hasEnoughInVault = Boolean(
    address &&
      activeChainContract &&
      supportsPersonalVault &&
      userVaultAddress &&
      activeSpendingAsset &&
      activeSpendingAsset.assetKind === 'erc20' &&
      requiredSpendingUnits !== null &&
      requiredSpendingUnits > 0n &&
      vaultTokenBalanceRaw >= requiredSpendingUnits
  );

  const needsTokenApproval = Boolean(
    address &&
      activeChainContract &&
      activeSpendingAsset &&
      activeSpendingAsset.assetKind === 'erc20' &&
      !hasEnoughInVault &&
      requiredSpendingUnits !== null &&
      requiredSpendingUnits > 0n &&
      spendingAllowanceRaw < requiredSpendingUnits
  );

  const handleQuickPercent = (pct: number) => {
    if (!activePair) return;
    // Always truncate DOWN (floor) — never round up with .toFixed() — so 100% never exceeds balanceOf!
    const truncateDown = (val: number, dec: number): string => {
      if (!Number.isFinite(val) || val <= 0) return '';
      const d = Math.min(6, Math.max(0, dec));
      const factor = 10 ** d;
      const floored = Math.floor(val * factor) / factor;
      return floored > 0 ? floored.toFixed(d).replace(/\.?0+$/, '') : '';
    };

    if (orderSide === 'sell') {
      const avail = Number(baseBalanceFormatted);
      if (avail <= 0) return;
      const usable =
        activePair.base.assetKind === 'native' && pct === 100
          ? avail * 0.96
          : avail * (pct / 100);
      setAmountInput(truncateDown(usable, activePair.base.decimals));
    } else {
      const availQuote = Number(quoteBalanceFormatted);
      const price = effectivePriceNum || bestAsk || bestBid || 0;
      if (availQuote <= 0 || price <= 0) return;
      const usableQuote =
        activePair.quote.assetKind === 'native' && pct === 100
          ? availQuote * 0.96
          : availQuote * (pct / 100);
      const baseQty = usableQuote / price;
      setAmountInput(truncateDown(baseQty, activePair.base.decimals));
      if (!priceInput && price > 0) {
        setPriceInput(price.toString());
      }
    }
  };

  const handleSelectAggregatedLevel = (level: AggregatedOrderLevel, targetSide: 'buy' | 'sell') => {
    setOrderSide(targetSide);
    setOrderType('limit');
    setPriceInput(level.priceFormatted);
    setAmountInput(level.totalBaseFormatted);
    setTxError(null);
    setTxSuccess(null);
  };

  const toggleExpandLevel = (key: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedLevels((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  /**
   * STEP 1 (ERC-20 only): Dedicated 1-click approval transaction inside the user's direct click gesture.
   * Separating approve() from placeLimitOrder() guarantees MetaMask inside cross-origin iframes
   * NEVER suppresses/drops the 2nd popup, giving ERC-20 Sell/Buy orders the exact same 1-click reliability as Native orders.
   */
  const handleApproveToken = async () => {
    if (!selectedNetwork || !activePair || !activeChainContract || !activeSpendingAsset) return;
    if (!address) {
      onOpenWalletModal();
      return;
    }
    if (activeSpendingAsset.assetKind !== 'erc20') return;

    setTxError(null);
    setTxSuccess(null);
    setApprovalNotice(null);

    if (orderbook?.paused) {
      setTxError('El contrato del Exchange se encuentra pausado temporalmente por seguridad.');
      return;
    }
    if (orderbook && !orderbook.pairRegisteredOnChain) {
      setTxError(
        `El par ${activePair.base.symbol}/${activePair.quote.symbol} aún debe ser autorizado on-chain por el administrador en el contrato del Exchange.`
      );
      return;
    }
    if (requiredSpendingUnits === null || requiredSpendingUnits <= 0n) {
      setTxError('Ingresa un precio y una cantidad válidos mayores a cero antes de aprobar el token.');
      return;
    }

    setApprovingToken(true);
    try {
      const contractAddress = ethers.getAddress(activeChainContract.contractAddress);
      const tokenAddressChecksum = ethers.getAddress(activeSpendingAsset.tokenAddress);
      const spendingUnits = requiredSpendingUnits;
      const approvalKey = `${selectedNetwork.chainId}:${tokenAddressChecksum.toLowerCase()}:${contractAddress.toLowerCase()}`;

      setStepLabel(`Paso 1/2 · Verificando red ${selectedNetwork.name} en tu wallet...`);
      if (walletChainId !== selectedNetwork.chainId) {
        await switchOrAddNetwork(selectedNetwork);
      }
      const { browserProvider, signer } = await getBrowserProviderAndSigner();
      const userAddr = await signer.getAddress();
      const tokenContract = new ethers.Contract(tokenAddressChecksum, ERC20_APPROVE_ABI, signer);
      const exchangeRead = new ethers.Contract(contractAddress, BLESS_EXCHANGE_ABI, browserProvider);

      // Verify the on-chain registered pair uses the exact same ERC-20 token address we are approving
      try {
        const onChainPair = await exchangeRead.pairs(activePair.pairIdHex);
        if (onChainPair && onChainPair.exists) {
          const expectedOnChainToken = ethers.getAddress(
            String(orderSide === 'buy' ? onChainPair.quoteToken : onChainPair.baseToken)
          );
          if (expectedOnChainToken.toLowerCase() !== tokenAddressChecksum.toLowerCase()) {
            throw new Error(
              `Discrepancia detectada: el par on-chain usa el contrato ${expectedOnChainToken}, distinto al token configurado (${tokenAddressChecksum}). Reconfigura el par en el Panel Admin.`
            );
          }
        }
      } catch (pairErr) {
        if (pairErr instanceof Error && pairErr.message.includes('Discrepancia detectada')) {
          throw pairErr;
        }
      }

      // Check balanceOf (wallet + backend fallback)
      let currentBal: bigint | null = null;
      try {
        currentBal = (await tokenContract.balanceOf(userAddr)) as bigint;
      } catch {
        try {
          const balRes = await fetch('/api/rpc/token-allowance', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chainId: selectedNetwork.chainId,
              tokenAddress: tokenAddressChecksum,
              ownerAddress: userAddr,
              spenderAddress: contractAddress,
            }),
          });
          if (balRes.ok) {
            const balData = (await balRes.json()) as { balanceRaw?: string };
            if (balData.balanceRaw !== undefined) currentBal = BigInt(balData.balanceRaw);
          }
        } catch {
          // proceed if both failed; token contract checks balance on transferFrom
        }
      }
      if (currentBal !== null && currentBal < spendingUnits) {
        throw new Error(
          `Saldo insuficiente de ${activeSpendingAsset.symbol}. Disponible: ${ethers.formatUnits(currentBal, activeSpendingAsset.decimals)} ${activeSpendingAsset.symbol}.`
        );
      }

      // Check current allowance (wallet + backend fallback)
      let currentAllowance = 0n;
      try {
        currentAllowance = (await tokenContract.allowance(userAddr, contractAddress)) as bigint;
      } catch {
        currentAllowance = await refreshSpendingAllowance();
      }
      if (currentAllowance >= spendingUnits) {
        recentApprovalRef.current = { key: approvalKey, amount: currentAllowance, at: Date.now() };
        setSpendingAllowanceRaw(currentAllowance);
        setApprovalNotice({
          message: `Paso 1 de 2 listo: ${activeSpendingAsset.symbol} ya tiene permiso aprobado (tu orden AÚN NO está en el libro). Haz clic ahora en "2/2 · Publicar Orden de ${orderSide === 'buy' ? 'Compra' : 'Venta'}" abajo para colocarla.`,
          txHash: '',
        });
        return;
      }

      const isRejectedErr = (err: unknown) => {
        const s = extractRevertReason(err).toLowerCase();
        return s.includes('user rejected') || s.includes('action_rejected') || s.includes('4001');
      };

      const sendApproveWithOptionalGasFallback = async (
        amount: bigint,
        allowGasFallback: boolean
      ) => {
        try {
          return (await tokenContract.approve(
            contractAddress,
            amount
          )) as ethers.ContractTransactionResponse;
        } catch (err) {
          if (isRejectedErr(err) || !allowGasFallback) throw err;
          return (await tokenContract.approve(contractAddress, amount, {
            gasLimit: 120000n,
          })) as ethers.ContractTransactionResponse;
        }
      };

      setStepLabel(
        `Paso 1/2 · Firma en tu wallet la aprobación de ${formatNum(ethers.formatUnits(spendingUnits, activeSpendingAsset.decimals), 6)} ${activeSpendingAsset.symbol}...`
      );

      let approveTx: ethers.ContractTransactionResponse;
      if (currentAllowance > 0n) {
        // IMPORTANT: On USDT-style tokens, changing non-zero allowance directly reverts.
        // Try standard approve WITHOUT forcing gasLimit first; if it fails, reset to 0n first!
        try {
          approveTx = await sendApproveWithOptionalGasFallback(spendingUnits, false);
        } catch (firstErr) {
          if (isRejectedErr(firstErr)) throw firstErr;
          setStepLabel(
            `Paso 1/2 · Reiniciando aprobación previa de ${activeSpendingAsset.symbol} a 0 (requerido por el token)...`
          );
          const resetTx = await sendApproveWithOptionalGasFallback(0n, true);
          const resetReceipt = await waitForExchangeTxReceiptSafe(
            browserProvider,
            resetTx.hash,
            selectedNetwork.chainId
          );
          if (resetReceipt.status === 0) {
            throw new Error(
              `El reinicio de aprobación ERC-20 de ${activeSpendingAsset.symbol} fue revertido en la red.`
            );
          }
          setStepLabel(
            `Paso 1/2 · Firma la nueva aprobación de ${formatNum(ethers.formatUnits(spendingUnits, activeSpendingAsset.decimals), 6)} ${activeSpendingAsset.symbol}...`
          );
          approveTx = await sendApproveWithOptionalGasFallback(spendingUnits, true);
        }
      } else {
        approveTx = await sendApproveWithOptionalGasFallback(spendingUnits, true);
      }

      setStepLabel(
        `Paso 1/2 · Esperando confirmación de aprobación de ${activeSpendingAsset.symbol} en blockchain...`
      );
      const approveReceipt = await waitForExchangeTxReceiptSafe(
        browserProvider,
        approveTx.hash,
        selectedNetwork.chainId
      );
      if (approveReceipt.status === 0) {
        throw new Error(
          `La aprobación ERC-20 de ${activeSpendingAsset.symbol} fue revertida en la red (${approveTx.hash.slice(0, 10)}...).`
        );
      }

      // Wait until wallet/RPC state indexes the new allowance so Step 2 executes smoothly on 1 click
      setStepLabel(
        `Paso 1/2 · Verificando permiso aprobado de ${activeSpendingAsset.symbol} on-chain...`
      );
      let verifiedAllowance: bigint | null = null;
      for (let attempt = 0; attempt < 12; attempt++) {
        let wAllow = 0n;
        let bAllow = 0n;
        try {
          wAllow = (await tokenContract.allowance(userAddr, contractAddress)) as bigint;
        } catch {
          // ignore
        }
        if (wAllow >= spendingUnits) {
          verifiedAllowance = wAllow;
          await new Promise((r) => setTimeout(r, 350));
          break;
        }
        try {
          const res = await fetch('/api/rpc/token-allowance', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chainId: selectedNetwork.chainId,
              tokenAddress: tokenAddressChecksum,
              ownerAddress: userAddr,
              spenderAddress: contractAddress,
            }),
          });
          if (res.ok) {
            const d = (await res.json()) as { allowanceRaw?: string };
            if (d.allowanceRaw) bAllow = BigInt(d.allowanceRaw);
          }
        } catch {
          // ignore
        }
        if (bAllow >= spendingUnits) {
          verifiedAllowance = bAllow;
          await new Promise((r) => setTimeout(r, 450));
          break;
        }
        await new Promise((r) => setTimeout(r, 850));
      }

      if (verifiedAllowance === null && approveReceipt.status === null && approveReceipt.logs.length === 0) {
        throw new Error(
          `La transacción de aprobación (${approveTx.hash.slice(0, 10)}...) se minó pero el contrato ${activeSpendingAsset.symbol} no actualizó el allowance on-chain. Verifica que el token no esté pausado ni restringido.`
        );
      }

      const finalAllowance = verifiedAllowance !== null ? verifiedAllowance : spendingUnits;
      recentApprovalRef.current = { key: approvalKey, amount: finalAllowance, at: Date.now() };
      setSpendingAllowanceRaw(finalAllowance);
      setApprovalNotice({
        message: `Paso 1 de 2 completado (solo aprobación de ${formatNum(ethers.formatUnits(spendingUnits, activeSpendingAsset.decimals), 6)} ${activeSpendingAsset.symbol} — tu orden AÚN NO está publicada). Haz clic ahora en "2/2 · Publicar Orden de ${orderSide === 'buy' ? 'Compra' : 'Venta'}" abajo para colocarla en el Libro de Órdenes.`,
        txHash: approveTx.hash,
      });
    } catch (err) {
      const reason = extractRevertReason(err);
      const lower = reason.toLowerCase();
      if (lower.includes('user rejected') || lower.includes('action_rejected') || lower.includes('4001')) {
        setTxError('Aprobación cancelada por el usuario en la billetera.');
      } else {
        setTxError(`Error aprobando ${activeSpendingAsset.symbol}: ${reason}`);
      }
    } finally {
      setApprovingToken(false);
      setStepLabel('');
    }
  };

  /**
   * STEP 2 (or single step for Native orders): Places or matches the on-chain order
   * directly inside 1 synchronous user click gesture (identical flow for Native, approved ERC-20, and Personal Vault ERC-20).
   */
  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNetwork || !activePair || !activeChainContract) return;
    if (!address) {
      onOpenWalletModal();
      return;
    }

    // If user pressed Enter while Step 1 is still required, run approval cleanly instead of chaining 2 popups
    if (needsTokenApproval) {
      await handleApproveToken();
      return;
    }

    setTxError(null);
    setTxSuccess(null);

    if (orderbook?.paused) {
      setTxError('El contrato del Exchange se encuentra pausado temporalmente por seguridad.');
      return;
    }
    if (orderbook && !orderbook.pairRegisteredOnChain) {
      setTxError(
        `El par ${activePair.base.symbol}/${activePair.quote.symbol} aún debe ser autorizado on-chain por el administrador en el contrato del Exchange.`
      );
      return;
    }
    if (effectivePriceWei === null || effectivePriceWei <= 0n || amountUnits === null || amountUnits <= 0n) {
      setTxError(
        orderType === 'market'
          ? 'No hay órdenes contrarias disponibles en el libro para ejecutar a precio de mercado. Usa Orden Límite.'
          : 'Ingresa un precio y una cantidad válidos mayores a cero.'
      );
      return;
    }

    setSubmitting(true);
    try {
      const contractAddress = ethers.getAddress(activeChainContract.contractAddress);
      const baseAmountUnits = amountUnits;

      // For Market mode, use the price of the last FIFO-matched counter order so all matched orders qualify
      let limitPriceWei: bigint;
      if (orderType === 'market') {
        if (matchingCounterOrders.length === 0) {
          throw new Error('No existen órdenes contrarias compatibles en el libro.');
        }
        limitPriceWei = BigInt(matchingCounterOrders[matchingCounterOrders.length - 1].priceRaw);
      } else {
        limitPriceWei = effectivePriceWei;
      }

      // Step 1: Switch wallet to target chain
      setStepLabel(`Verificando red ${selectedNetwork.name} en tu wallet...`);
      if (walletChainId !== selectedNetwork.chainId) {
        await switchOrAddNetwork(selectedNetwork);
      }
      const { browserProvider, signer } = await getBrowserProviderAndSigner();
      const userAddr = await signer.getAddress();
      const exchange = new ethers.Contract(contractAddress, BLESS_EXCHANGE_ABI, signer);

      const quoteRequiredUnits = (await exchange
        .calcQuoteAmount(
          baseAmountUnits,
          limitPriceWei,
          activePair.base.decimals,
          activePair.quote.decimals
        )
        .catch(() =>
          calcQuoteAmountLocal(
            baseAmountUnits,
            limitPriceWei,
            activePair.base.decimals,
            activePair.quote.decimals
          )
        )) as bigint;
      if (quoteRequiredUnits <= 0n) {
        throw new Error('El total de la orden es demasiado pequeño para los decimales del par.');
      }

      const spendingAsset = orderSide === 'buy' ? activePair.quote : activePair.base;
      const spendingUnits = orderSide === 'buy' ? quoteRequiredUnits : baseAmountUnits;

      // Capture nextOrderId BEFORE sending the transaction so we can verify & recover the exact order from storage if receipt logs are stripped
      let nextOrderIdBefore: bigint | null = null;
      try {
        nextOrderIdBefore = (await exchange.nextOrderId()) as bigint;
      } catch {
        // ignore
      }

      // Verify on-chain pair registration matches the expected token/native asset
      try {
        const onChainPair = await exchange.pairs(activePair.pairIdHex);
        if (onChainPair) {
          if (!onChainPair.exists || !onChainPair.active) {
            throw new Error(
              `El par ${activePair.base.symbol}/${activePair.quote.symbol} no está activo on-chain en el contrato Exchange (${contractAddress.slice(0, 10)}...). El administrador debe habilitarlo.`
            );
          }
          const expectedOnChainAddr = ethers.getAddress(
            String(orderSide === 'buy' ? onChainPair.quoteToken : onChainPair.baseToken)
          );
          const localAddr =
            spendingAsset.assetKind === 'native'
              ? ethers.ZeroAddress
              : ethers.getAddress(spendingAsset.tokenAddress);
          if (expectedOnChainAddr.toLowerCase() !== localAddr.toLowerCase()) {
            throw new Error(
              `El par on-chain está registrado con el activo ${expectedOnChainAddr}, distinto al configurado (${localAddr}). Reconfigura el par en el Panel Admin.`
            );
          }
        }
      } catch (pairCheckErr) {
        if (
          pairCheckErr instanceof Error &&
          (pairCheckErr.message.includes('no está activo on-chain') ||
            pairCheckErr.message.includes('distinto al configurado'))
        ) {
          throw pairCheckErr;
        }
      }

      // Step 2: Verify balance & either Personal Vault (zero-transferFrom) OR ERC-20 allowance
      let txValue = 0n;
      let usingPersonalVault = false;
      if (spendingAsset.assetKind === 'native') {
        txValue = spendingUnits;
      } else {
        setStepLabel(`Verificando fondos ERC-20 de ${spendingAsset.symbol}...`);
        const tokenAddressChecksum = ethers.getAddress(spendingAsset.tokenAddress);
        const tokenContract = new ethers.Contract(
          tokenAddressChecksum,
          ERC20_APPROVE_ABI,
          browserProvider
        );

        // Check if user already deposited enough tokens into their exclusive Personal Vault (zero transferFrom!)
        if (supportsPersonalVault) {
          let activeVaultAddr = userVaultAddress;
          if (!activeVaultAddr) {
            try {
              const v = (await exchange.userVaults(userAddr)) as string;
              if (v && ethers.isAddress(v) && v.toLowerCase() !== ethers.ZeroAddress.toLowerCase()) {
                activeVaultAddr = ethers.getAddress(v);
                setUserVaultAddress(activeVaultAddr);
              }
            } catch {
              // ignore
            }
          }
          if (activeVaultAddr) {
            let vBal: bigint | null = null;
            try {
              vBal = (await tokenContract.balanceOf(activeVaultAddr)) as bigint;
            } catch {
              // fallback to backend
            }
            if (vBal === null || vBal < spendingUnits) {
              try {
                const res = await fetch('/api/rpc/token-allowance', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    chainId: selectedNetwork.chainId,
                    tokenAddress: tokenAddressChecksum,
                    ownerAddress: activeVaultAddr,
                    spenderAddress: contractAddress,
                  }),
                });
                if (res.ok) {
                  const d = (await res.json()) as { balanceRaw?: string };
                  if (d.balanceRaw !== undefined) {
                    const bBal = BigInt(d.balanceRaw);
                    if (vBal === null || bBal > vBal) vBal = bBal;
                  }
                }
              } catch {
                // ignore
              }
            }
            if (vBal !== null && vBal >= spendingUnits) {
              usingPersonalVault = true;
              setVaultTokenBalanceRaw(vBal);
            }
          }
        }

        if (!usingPersonalVault) {

          let currentBal: bigint | null = null;
          let currentAllowance: bigint | null = null;

          try {
            const [b, a] = await Promise.all([
              tokenContract.balanceOf(userAddr).catch(() => null) as Promise<bigint | null>,
              tokenContract.allowance(userAddr, contractAddress).catch(() => null) as Promise<bigint | null>,
            ]);
            currentBal = b;
            currentAllowance = a;
          } catch {
            // fallback below
          }

          if (currentBal === null || currentAllowance === null || currentAllowance < spendingUnits) {
            try {
              const res = await fetch('/api/rpc/token-allowance', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  chainId: selectedNetwork.chainId,
                  tokenAddress: tokenAddressChecksum,
                  ownerAddress: userAddr,
                  spenderAddress: contractAddress,
                }),
              });
              if (res.ok) {
                const d = (await res.json()) as { allowanceRaw?: string; balanceRaw?: string };
                if (currentBal === null && d.balanceRaw !== undefined) {
                  currentBal = BigInt(d.balanceRaw);
                }
                if (d.allowanceRaw !== undefined) {
                  const backendAllow = BigInt(d.allowanceRaw);
                  if (currentAllowance === null || backendAllow > currentAllowance) {
                    currentAllowance = backendAllow;
                  }
                }
              }
            } catch {
              // proceed with whatever we have
            }
          }

          if (currentBal !== null && currentBal < spendingUnits) {
            throw new Error(
              `Saldo insuficiente de ${spendingAsset.symbol}. Disponible: ${ethers.formatUnits(currentBal, spendingAsset.decimals)} ${spendingAsset.symbol}.`
            );
          }

          if (currentAllowance !== null && currentAllowance < spendingUnits) {
            recentApprovalRef.current = null;
            setApprovalNotice(null);
            setSpendingAllowanceRaw(currentAllowance);
            throw new Error(
              `Permiso ERC-20 insuficiente para ${spendingAsset.symbol} (actual: ${ethers.formatUnits(currentAllowance, spendingAsset.decimals)}). Completa primero el Paso 1 ("1/2 · Aprobar ${spendingAsset.symbol} para Exchange").`
            );
          }
        }
      }

      // Step 3: Execute on-chain order directly inside the user click gesture (passing counter order IDs in strict FIFO order!)
      // NOTE: Placing a limit order has 0% fee; trading fee is deducted atomically inside the trade tx (no double tx).
      const matchIds = matchingCounterOrders.map((o) => BigInt(o.orderId));
      const isDirectSingleFill =
        orderType === 'market' &&
        matchIds.length === 1 &&
        BigInt(matchingCounterOrders[0].remainingBaseRaw) >= baseAmountUnits;

      const buildOverrides = (gasLimit?: bigint): Record<string, bigint> => {
        const ov: Record<string, bigint> = {};
        if (txValue > 0n) ov.value = txValue;
        if (gasLimit !== undefined) ov.gasLimit = gasLimit;
        return ov;
      };

      const encodedCalldata = isDirectSingleFill
        ? exchange.interface.encodeFunctionData('fillOrder', [matchIds[0], baseAmountUnits])
        : matchIds.length > 0
          ? exchange.interface.encodeFunctionData('placeOrderWithMatches', [
              activePair.pairIdHex,
              orderSide === 'buy',
              limitPriceWei,
              baseAmountUnits,
              matchIds,
            ])
          : exchange.interface.encodeFunctionData('placeLimitOrder', [
              activePair.pairIdHex,
              orderSide === 'buy',
              limitPriceWei,
              baseAmountUnits,
            ]);

      const runServerCallDiagnostic = async (): Promise<{
        ok: boolean;
        reason?: string;
        isTransportError?: boolean;
      } | null> => {
        try {
          const res = await fetch('/api/rpc/call-diagnostic', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chainId: selectedNetwork.chainId,
              from: userAddr,
              to: contractAddress,
              data: encodedCalldata,
              value: txValue > 0n ? '0x' + txValue.toString(16) : '0x0',
            }),
          });
          if (!res.ok) return null;
          const data = (await res.json()) as { ok?: boolean; reason?: string };
          if (data.ok) return { ok: true };
          const reasonText = String(data.reason || '').trim();
          return {
            ok: false,
            reason: reasonText,
            isTransportError: !reasonText || isRpcTransportOnlyError(reasonText),
          };
        } catch {
          return null;
        }
      };

      /**
       * Directly probes token.transferFrom(userAddr, exchangeAddr, spendingUnits) with `from: exchangeAddr`
       * so even if an older Exchange contract swallows the inner revert string, we expose the exact token error!
       */
      const probeDirectTokenTransferFromReason = async (): Promise<string | null> => {
        if (spendingAsset.assetKind !== 'erc20' || !ethers.isAddress(spendingAsset.tokenAddress)) {
          return null;
        }
        try {
          const tokenAddr = ethers.getAddress(spendingAsset.tokenAddress);
          const tokenIface = new ethers.Interface(ERC20_APPROVE_ABI);
          const tfData = tokenIface.encodeFunctionData('transferFrom', [
            userAddr,
            contractAddress,
            spendingUnits,
          ]);
          const res = await fetch('/api/rpc/call-diagnostic', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chainId: selectedNetwork.chainId,
              from: contractAddress,
              to: tokenAddr,
              data: tfData,
              value: '0x0',
            }),
          });
          if (!res.ok) return null;
          const data = (await res.json()) as { ok?: boolean; reason?: string };
          if (data.ok) {
            return 'El token ejecutó transferFrom pero devolvió un formato no estándar (redespliega el contrato Exchange actualizado desde Admin para compatibilidad ERC-20 universal y Bóveda Personal).';
          }
          const r = String(data.reason || '').trim();
          if (r && !isRpcTransportOnlyError(r)) return r;
          return null;
        } catch {
          return null;
        }
      };

      const formatDiagnosticRevertError = async (reason: string): Promise<string> => {
        const lower = reason.toLowerCase();
        if (
          orderbook?.contractHasCancunMcopy ||
          lower.includes('invalid opcode') ||
          lower.includes('mcopy') ||
          lower.includes('0x5e')
        ) {
          return `El contrato Exchange desplegado en ${selectedNetwork.name} contiene un opcode incompatible (Cancun MCOPY) al transferir tokens ERC-20. El administrador debe redesplegar el contrato Exchange desde el Panel Admin (ya actualizado con compatibilidad EVM universal).`;
        }
        if (reason.includes('Transferencia ERC-20 incompleta')) {
          return 'El token ERC-20 aplica impuesto por transferencia (fee-on-transfer) y el contrato Exchange actual requiere transferencia exacta. Exime al Exchange del impuesto del token o redespliega la versión actualizada del contrato Exchange desde Admin.';
        }
        if (reason.includes('Fallo transferFrom ERC-20')) {
          const innerReason = await probeDirectTokenTransferFromReason();
          if (innerReason) {
            return `El token ${spendingAsset.symbol} rechazó transferFrom (motivo exacto del token: "${innerReason}").`;
          }
          return `El token ${spendingAsset.symbol} rechazó transferFrom hacia el Exchange.`;
        }
        return `El contrato rechazó la orden antes de enviarla: ${reason}`;
      };

      setStepLabel(
        matchIds.length > 0
          ? `Confirmando cruce FIFO (${matchIds.length} órdenes, comisión incluida en la misma tx) en ${selectedNetwork.shortName}...`
          : `Confirmando orden límite ${orderSide === 'buy' ? 'de Compra' : 'de Venta'} (0% comisión al publicar) en ${selectedNetwork.shortName}...`
      );

      const simulateCallOnce = async () => {
        const simOv = buildOverrides();
        if (isDirectSingleFill) {
          await exchange.fillOrder.staticCall(matchIds[0], baseAmountUnits, simOv);
        } else if (matchIds.length > 0) {
          await exchange.placeOrderWithMatches.staticCall(
            activePair.pairIdHex,
            orderSide === 'buy',
            limitPriceWei,
            baseAmountUnits,
            matchIds,
            simOv
          );
        } else {
          await exchange.placeLimitOrder.staticCall(
            activePair.pairIdHex,
            orderSide === 'buy',
            limitPriceWei,
            baseAmountUnits,
            simOv
          );
        }
      };

      // Resilient pre-flight staticCall + backend multi-RPC eth_call diagnostic:
      // Catches ALL real Solidity / ERC-20 / MCOPY reverts BEFORE opening MetaMask so users never sign doomed txs!
      try {
        await simulateCallOnce();
      } catch (simErr) {
        const simMsg = extractRevertReason(simErr);
        const simLower = simMsg.toLowerCase();
        if (
          orderbook?.contractHasCancunMcopy &&
          spendingAsset.assetKind !== 'native' &&
          (simLower.includes('invalid opcode') ||
            simLower.includes('missing revert data') ||
            simLower.includes('execution reverted'))
        ) {
          throw new Error(await formatDiagnosticRevertError(simMsg));
        }
        if (isGenuineExchangeContractRevert(simMsg)) {
          throw new Error(await formatDiagnosticRevertError(simMsg));
        }
        // Vague MetaMask error ("missing revert data", -32603, CALL_EXCEPTION) -> run backend multi-RPC eth_call diagnostic
        if (!isRpcTransportOnlyError(simMsg)) {
          const diag = await runServerCallDiagnostic();
          if (diag && !diag.ok && !diag.isTransportError && diag.reason) {
            throw new Error(await formatDiagnosticRevertError(diag.reason));
          }
        }
      }

      const sendOrderTx = async (gasLimit?: bigint) => {
        const ov = buildOverrides(gasLimit);
        if (isDirectSingleFill) {
          return (await exchange.fillOrder(
            matchIds[0],
            baseAmountUnits,
            ov
          )) as ethers.ContractTransactionResponse;
        }
        if (matchIds.length > 0) {
          return (await exchange.placeOrderWithMatches(
            activePair.pairIdHex,
            orderSide === 'buy',
            limitPriceWei,
            baseAmountUnits,
            matchIds,
            ov
          )) as ethers.ContractTransactionResponse;
        }
        return (await exchange.placeLimitOrder(
          activePair.pairIdHex,
          orderSide === 'buy',
          limitPriceWei,
          baseAmountUnits,
          ov
        )) as ethers.ContractTransactionResponse;
      };

      let tx: ethers.ContractTransactionResponse;
      try {
        tx = await sendOrderTx();
      } catch (sendErr) {
        const sendMsg = extractRevertReason(sendErr);
        const sendLower = sendMsg.toLowerCase();
        const isUserRejected =
          sendLower.includes('user rejected') ||
          sendLower.includes('action_rejected') ||
          sendLower.includes('4001');
        const isHardContractRevert = isGenuineExchangeContractRevert(sendMsg);
        const isEstGasFailure =
          !isUserRejected &&
          !isHardContractRevert &&
          (sendLower.includes('estimategas') ||
            sendLower.includes('cannot estimate gas') ||
            sendLower.includes('unpredictable_gas_limit') ||
            sendLower.includes('call_exception') ||
            sendLower.includes('missing revert data') ||
            sendLower.includes('internal json-rpc error') ||
            sendLower.includes('gas required exceeds') ||
            sendMsg.includes('-32603') ||
            sendMsg.includes('403'));
        if (isEstGasFailure) {
          // NEVER blindly force gasLimit if the contract actually reverts on-chain — verify via server eth_call first!
          const diag = await runServerCallDiagnostic();
          if (diag && !diag.ok && !diag.isTransportError && diag.reason) {
            throw new Error(await formatDiagnosticRevertError(diag.reason));
          }
          const fallbackGasLimit =
            matchIds.length > 0 ? BigInt(480000 + matchIds.length * 140000) : 480000n;
          tx = await sendOrderTx(fallbackGasLimit);
        } else {
          throw new Error(sendMsg);
        }
      }

      setStepLabel(`Esperando confirmación en blockchain (${selectedNetwork.shortName})...`);
      const receipt = await waitForExchangeTxReceiptSafe(
        browserProvider,
        tx.hash,
        selectedNetwork.chainId
      );
      if (receipt.status === 0) {
        if (orderbook?.contractHasCancunMcopy && spendingAsset.assetKind !== 'native') {
          throw new Error(await formatDiagnosticRevertError('invalid opcode MCOPY'));
        }
        let diagReason = '';
        const serverDiag = await runServerCallDiagnostic();
        if (serverDiag && !serverDiag.ok && !serverDiag.isTransportError && serverDiag.reason) {
          diagReason = ` ${await formatDiagnosticRevertError(serverDiag.reason)}`;
        } else {
          try {
            await simulateCallOnce();
          } catch (diagErr) {
            const r = extractRevertReason(diagErr);
            if (r && !r.toLowerCase().includes('missing revert data')) {
              diagReason = ` Motivo reportado: ${r}`;
            }
          }
        }
        throw new Error(
          `La transacción de la orden fue revertida en la red (${tx.hash.slice(0, 10)}...).${diagReason || ' Verifica que el token no tenga impuestos/límites anti-ballena bloqueando al Exchange y que el contrato Exchange esté actualizado.'}`
        );
      }

      // Parse verified on-chain OrderPlaced & OrderFilled events from receipt.logs
      const iface = new ethers.Interface(BLESS_EXCHANGE_ABI);
      const parseExchangeLogs = (
        logs: Array<{ address: string; topics: string[]; data: string }>
      ): { placed: ExchangeOnChainOrder | null; filledCount: number } => {
        let placed: ExchangeOnChainOrder | null = null;
        let filledCount = 0;
        for (const log of logs) {
          if (log.address.toLowerCase() !== contractAddress.toLowerCase()) continue;
          try {
            const parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
            if (!parsed) continue;
            if (parsed.name === 'OrderPlaced') {
              const oid = BigInt(parsed.args.orderId ?? parsed.args[0] ?? 0n).toString();
              const pHex = String(parsed.args.pairId ?? parsed.args[1] ?? activePair.pairIdHex);
              const makerAddr = ethers.getAddress(String(parsed.args.maker ?? parsed.args[2]));
              const rawBuy = parsed.args.isBuy !== undefined ? parsed.args.isBuy : parsed.args[3];
              const isBuyFlag = toStrictBool(rawBuy);
              const priceBig = BigInt(parsed.args.price ?? parsed.args[4] ?? 0n);
              const baseBig = BigInt(parsed.args.baseAmount ?? parsed.args[5] ?? 0n);
              const quoteBig = BigInt(parsed.args.quoteAmount ?? parsed.args[6] ?? 0n);
              placed = {
                orderId: oid,
                pairIdHex: pHex,
                maker: makerAddr,
                isBuy: isBuyFlag,
                priceRaw: priceBig.toString(),
                priceFormatted: ethers.formatUnits(priceBig, 18),
                initialBaseRaw: baseBig.toString(),
                remainingBaseRaw: baseBig.toString(),
                remainingBaseFormatted: ethers.formatUnits(baseBig, activePair.base.decimals),
                remainingQuoteRaw: quoteBig.toString(),
                remainingQuoteFormatted: ethers.formatUnits(quoteBig, activePair.quote.decimals),
                filledPercent: 0,
                createdAt: Math.floor(Date.now() / 1000),
                active: true,
              };
            } else if (parsed.name === 'OrderFilled') {
              filledCount += 1;
            }
          } catch {
            // ignore non-exchange logs
          }
        }
        return { placed, filledCount };
      };

      let { placed: placedOrderFromReceipt, filledCount: filledCountFromReceipt } = parseExchangeLogs(
        receipt.logs
      );

      // Recovery A: If wallet RPC stripped logs, re-fetch full receipt logs from backend multi-RPC
      if (!placedOrderFromReceipt && filledCountFromReceipt === 0) {
        for (let retry = 0; retry < 2; retry++) {
          try {
            const rRes = await fetch('/api/rpc/tx-receipt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chainId: selectedNetwork.chainId, txHash: tx.hash }),
            });
            if (rRes.ok) {
              const rData = (await rRes.json()) as {
                confirmed?: boolean;
                status?: number | null;
                logs?: Array<{ address: string; topics: string[]; data: string }>;
              };
              if (rData.confirmed && rData.status === 0) {
                throw new Error(
                  `La transacción de la orden fue revertida en la red (${tx.hash.slice(0, 10)}...).`
                );
              }
              if (rData.confirmed && Array.isArray(rData.logs) && rData.logs.length > 0) {
                const reParsed = parseExchangeLogs(rData.logs);
                placedOrderFromReceipt = reParsed.placed;
                filledCountFromReceipt = reParsed.filledCount;
                if (placedOrderFromReceipt || filledCountFromReceipt > 0) break;
              }
            }
          } catch (retryErr) {
            if (retryErr instanceof Error && retryErr.message.includes('fue revertida')) {
              throw retryErr;
            }
          }
          await new Promise((r) => setTimeout(r, 1200));
        }
      }

      // Recovery B: Check nextOrderId storage delta on-chain in case receipt logs were completely pruned
      if (!placedOrderFromReceipt && filledCountFromReceipt === 0 && nextOrderIdBefore !== null) {
        try {
          const nextOrderIdAfter = (await exchange.nextOrderId()) as bigint;
          if (nextOrderIdAfter > nextOrderIdBefore) {
            const scanEnd =
              nextOrderIdAfter - nextOrderIdBefore > 10n
                ? nextOrderIdBefore + 10n
                : nextOrderIdAfter;
            for (let oid = nextOrderIdBefore; oid < scanEnd; oid++) {
              try {
                const rawOrder = await exchange.orders(oid).catch(() => exchange.getOrder(oid));
                const makerStr = String(rawOrder.maker ?? rawOrder[2] ?? ethers.ZeroAddress);
                const pairStr = String(rawOrder.pairId ?? rawOrder[1] ?? '');
                if (
                  ethers.isAddress(makerStr) &&
                  makerStr.toLowerCase() === userAddr.toLowerCase() &&
                  pairStr.toLowerCase() === activePair.pairIdHex.toLowerCase()
                ) {
                  const rawBuy = rawOrder.isBuy !== undefined ? rawOrder.isBuy : rawOrder[3];
                  const priceBig = BigInt(rawOrder.price ?? rawOrder[4] ?? 0n);
                  const initialBig = BigInt(rawOrder.initialBase ?? rawOrder[5] ?? 0n);
                  const remBaseBig = BigInt(rawOrder.remainingBase ?? rawOrder[6] ?? 0n);
                  const remQuoteBig = BigInt(rawOrder.remainingQuote ?? rawOrder[7] ?? 0n);
                  const rawActive = rawOrder.active !== undefined ? rawOrder.active : rawOrder[9];
                  placedOrderFromReceipt = {
                    orderId: BigInt(rawOrder.id ?? rawOrder[0] ?? oid).toString(),
                    pairIdHex: pairStr,
                    maker: ethers.getAddress(makerStr),
                    isBuy: toStrictBool(rawBuy),
                    priceRaw: priceBig.toString(),
                    priceFormatted: ethers.formatUnits(priceBig, 18),
                    initialBaseRaw: initialBig.toString(),
                    remainingBaseRaw: remBaseBig.toString(),
                    remainingBaseFormatted: ethers.formatUnits(remBaseBig, activePair.base.decimals),
                    remainingQuoteRaw: remQuoteBig.toString(),
                    remainingQuoteFormatted: ethers.formatUnits(
                      remQuoteBig,
                      activePair.quote.decimals
                    ),
                    filledPercent: 0,
                    createdAt: Number(rawOrder.createdAt ?? rawOrder[8] ?? Math.floor(Date.now() / 1000)),
                    active: toStrictBool(rawActive),
                  };
                  break;
                }
              } catch {
                // continue scanning
              }
            }
          }
        } catch {
          // ignore
        }
      }

      // CRITICAL SAFETY CHECK: NEVER show a green "Orden confirmada" banner if ZERO orders were placed or filled on-chain!
      if (!placedOrderFromReceipt && filledCountFromReceipt === 0) {
        const postDiag = await runServerCallDiagnostic();
        const extraReason =
          postDiag && !postDiag.ok && !postDiag.isTransportError && postDiag.reason
            ? ` Diagnóstico on-chain: ${await formatDiagnosticRevertError(postDiag.reason)}`
            : orderbook?.contractHasCancunMcopy && spendingAsset.assetKind !== 'native'
              ? ` El contrato Exchange desplegado usa opcode Cancun MCOPY incompatible con tokens ERC-20 en ${selectedNetwork.name}; redespliégalo desde el Panel Admin.`
              : ` Posibles causas: (1) el token ${spendingAsset.symbol} rechazó transferFrom (impuesto, pausa o límite anti-ballena), (2) el contrato Exchange desplegado en ${selectedNetwork.name} necesita redesplegarse desde el Panel Admin, o (3) la red revirtió silenciosamente la transacción.`;
        throw new Error(
          `La transacción (${tx.hash.slice(0, 10)}...) fue minada pero NO registró ni ejecutó ninguna orden en el contrato Exchange.${extraReason}`
        );
      }

      // Clear Step 1 approval / vault cache since funds were consumed by this confirmed order
      recentApprovalRef.current = null;
      recentVaultDepositRef.current = null;
      setApprovalNotice(null);

      // Immediately register confirmed OrderPlaced in local state so red Sell & green Buy orders appear instantaneously
      if (placedOrderFromReceipt) {
        pendingConfirmedOrdersRef.current.set(placedOrderFromReceipt.orderId, {
          order: placedOrderFromReceipt,
          blockNumber: receipt.blockNumber,
          addedAt: Date.now(),
        });
        setOrderbook((prev) => {
          const baseBook: OrderBookApiResponse = prev || {
            contractDeployed: true,
            contractAddress,
            pairRegisteredOnChain: true,
            paused: false,
            buyFeeBps: effectiveBuyFeeBps,
            sellFeeBps: effectiveSellFeeBps,
            feeRecipient: exchangeConfig?.feeRecipientAddress || ethers.ZeroAddress,
            owner: ethers.ZeroAddress,
            latestBlock: receipt.blockNumber,
            asks: [],
            bids: [],
            userOrders: [],
            trades: [],
          };
          return mergePendingOrdersIntoBook(baseBook, activePair.pairIdHex);
        });
      }

      // Sync verified real OrderFilled logs & real block timestamp immediately for candlesticks
      await fetch('/api/exchange/sync-tx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: selectedNetwork.chainId,
          pairIdHex: activePair.pairIdHex,
          txHash: tx.hash,
        }),
      }).catch(() => {});

      // Save encrypted ledger receipt
      await encryptedPost('/api/ledger', {
        walletAddress: userAddr,
        type: 'exchange_order',
        title: `Exchange ${orderSide === 'buy' ? 'Compra' : 'Venta'} ${activePair.base.symbol}/${activePair.quote.symbol}`,
        sourceChainId: selectedNetwork.chainId,
        sourceChainName: selectedNetwork.name,
        txHash: tx.hash,
        contractAddress,
        amount: amountInput,
        symbol: activePair.base.symbol,
        explorerUrl: selectedNetwork.explorerUrl
          ? `${selectedNetwork.explorerUrl}/tx/${tx.hash}`
          : undefined,
      }).catch(() => {});

      const sideLabel = orderSide === 'buy' ? 'Compra' : 'Venta';
      let successMsg: string;
      if (placedOrderFromReceipt && filledCountFromReceipt > 0) {
        successMsg = `Cruce parcial ejecutado (${filledCountFromReceipt} op., comisión incluida en la misma tx) + Orden de ${sideLabel} #${placedOrderFromReceipt.orderId} publicada en el libro (${formatNum(placedOrderFromReceipt.remainingBaseFormatted, 5)} ${activePair.base.symbol} restantes).`;
      } else if (placedOrderFromReceipt) {
        successMsg = `Orden de ${sideLabel} #${placedOrderFromReceipt.orderId} publicada en el libro (${formatNum(placedOrderFromReceipt.remainingBaseFormatted, 5)} ${activePair.base.symbol} a ${formatNum(placedOrderFromReceipt.priceFormatted, 6)} ${activePair.quote.symbol}). 0% comisión al publicar.`;
      } else {
        successMsg = `${sideLabel} ejecutada al instante contra ${filledCountFromReceipt} orden(es) del libro (${amountInput} ${activePair.base.symbol}) en 1 sola transacción con comisión incluida.`;
      }

      setTxSuccess({
        message: successMsg,
        txHash: tx.hash,
      });
      setAmountInput('');

      // Immediate sync using receipt.blockNumber so freshly placed Sell/Buy orders appear instantly!
      await Promise.all([
        loadOrderbook(receipt.blockNumber),
        refreshPairAssetBalances(),
        refreshSpendingAllowance(),
        refreshVaultState(),
      ]);
      onRefreshBalances();
      onRefreshLedger();

      // Secondary confirmation refreshes to guarantee public RPC parity
      setTimeout(() => {
        loadOrderbook(receipt.blockNumber);
        refreshSpendingAllowance();
        refreshVaultState();
      }, 2500);
      setTimeout(() => {
        loadOrderbook(receipt.blockNumber);
      }, 5000);
    } catch (err) {
      const raw = extractRevertReason(err);
      const lower = raw.toLowerCase();
      if (lower.includes('user rejected') || lower.includes('action_rejected') || lower.includes('4001')) {
        setTxError('Transacción cancelada por el usuario en la billetera.');
      } else if (raw.includes('Transferencia ERC-20 incompleta')) {
        setTxError(
          'Este token ERC-20 cobra impuesto por transferencia (fee-on-transfer) y el contrato Exchange actual requiere transferencia exacta. Exime al contrato del Exchange del impuesto del token o redespliega la versión actualizada del contrato Exchange desde Admin.'
        );
      } else if (raw.includes('Fallo transferFrom ERC-20')) {
        setTxError(
          'El contrato del token rechazó transferFrom. Verifica que tienes saldo y aprobación ERC-20 suficientes, y que el token no esté pausado ni tenga límites anti-ballena activos.'
        );
      } else {
        setTxError(raw);
      }
    } finally {
      setSubmitting(false);
      setStepLabel('');
    }
  };

  const handleCancelOrder = async (order: ExchangeOnChainOrder) => {
    if (!selectedNetwork || !activeChainContract) return;
    if (!address) {
      onOpenWalletModal();
      return;
    }
    setCancellingOrderId(order.orderId);
    setTxError(null);
    setTxSuccess(null);
    try {
      if (walletChainId !== selectedNetwork.chainId) {
        await switchOrAddNetwork(selectedNetwork);
      }
      const { browserProvider, signer } = await getBrowserProviderAndSigner();
      const exchange = new ethers.Contract(
        activeChainContract.contractAddress,
        BLESS_EXCHANGE_ABI,
        signer
      );
      const tx = (await exchange.cancelOrder(BigInt(order.orderId))) as ethers.ContractTransactionResponse;
      const receipt = await waitForExchangeTxReceiptSafe(
        browserProvider,
        tx.hash,
        selectedNetwork.chainId
      );
      if (receipt.status === 0) {
        throw new Error('La cancelación de la orden fue revertida en la red.');
      }
      pendingConfirmedOrdersRef.current.set(order.orderId, {
        order,
        blockNumber: receipt.blockNumber || 0,
        addedAt: Date.now(),
        cancelled: true,
      });
      setOrderbook((prev) =>
        prev && activePair ? mergePendingOrdersIntoBook(prev, activePair.pairIdHex) : prev
      );
      setTxSuccess({
        message: `Orden #${order.orderId} cancelada. El 100% de tus fondos en escrow fueron devueltos a tu wallet (0% comisión).`,
        txHash: tx.hash,
      });
      await Promise.all([loadOrderbook(receipt.blockNumber), refreshPairAssetBalances()]);
      onRefreshBalances();
    } catch (err) {
      setTxError(err instanceof Error ? err.message : 'No se pudo cancelar la orden.');
    } finally {
      setCancellingOrderId(null);
    }
  };

  const pairCountByChain = useMemo(() => {
    const counts = new Map<number, number>();
    for (const p of exchangeConfig?.pairs || []) {
      counts.set(p.chainId, (counts.get(p.chainId) || 0) + 1);
    }
    return counts;
  }, [exchangeConfig]);

  return (
    <div className="space-y-6">
      {/* Top Hero Header & Chain Switcher */}
      <section className="surface-25d rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-[#2C1B12] text-balance">
              Exchange Web3 Descentralizado
            </h1>
            <p className="text-sm text-[#6E5849]">
              Libro de órdenes on-chain no custodial con prioridad FIFO y gráficos de velas reales
              sincronizados directamente con blockchain.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-[#1E6B45] font-semibold">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>Escrow No-Custodial · Prioridad FIFO · Comisiones On-Chain</span>
          </div>
        </div>

        {/* Chain Selector Bar */}
        <div className="space-y-2">
          <p className="text-xs font-semibold text-[#6E5849]">
            Selecciona la cadena donde deseas operar
          </p>
          <div className="flex flex-wrap gap-2">
            {evmNetworks.map((net) => {
              const isSelected = selectedNetwork?.chainId === net.chainId;
              const pairCount = pairCountByChain.get(net.chainId) || 0;
              const chainLogo = getEffectiveChainLogo(net);
              return (
                <button
                  key={net.id}
                  type="button"
                  onClick={() => {
                    setSelectedChainId(net.chainId);
                    setTxError(null);
                    setTxSuccess(null);
                  }}
                  className={`flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold transition-all whitespace-nowrap ${
                    isSelected ? 'btn-25d-primary' : 'btn-25d-secondary text-[#4D2E1A]'
                  }`}
                >
                  {chainLogo ? (
                    <img
                      src={chainLogo}
                      alt={net.name}
                      referrerPolicy="no-referrer"
                      className="h-4 w-4 rounded-full object-cover bg-white"
                    />
                  ) : (
                    <span className="h-4 w-4 rounded-full bg-[#E8DFD3] text-[9px] flex items-center justify-center text-[#4D2E1A]">
                      {net.shortName.slice(0, 2)}
                    </span>
                  )}
                  <span>{net.name}</span>
                  <span
                    className={`font-mono tabular-nums text-[11px] ${
                      isSelected ? 'text-[#F5E6D3]' : 'text-[#8C5A35]'
                    }`}
                  >
                    ({pairCount})
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {loadingConfig ? (
        <div className="surface-25d rounded-2xl p-10 text-center text-sm text-[#6E5849]">
          Cargando mercados y contratos del Exchange...
        </div>
      ) : chainPairs.length === 0 ? (
        <div className="surface-25d rounded-2xl p-10 text-center space-y-3">
          <CandlestickChart className="h-10 w-10 text-[#8C5A35] mx-auto opacity-80" />
          <h2 className="font-display text-lg font-bold text-[#2C1B12]">
            No hay pares activos en {selectedNetwork?.name || 'esta red'}
          </h2>
          <p className="text-sm text-[#6E5849] max-w-lg mx-auto">
            El administrador aún no ha configurado pares de intercambio para{' '}
            <strong>{selectedNetwork?.name}</strong>. Selecciona otra cadena arriba o solicita al
            administrador habilitar pares en esta red.
          </p>
        </div>
      ) : activePair && selectedNetwork ? (
        <>
          {/* Market Ticker & Pair Selector Strip */}
          <section className="surface-25d rounded-2xl px-5 py-4 flex flex-wrap items-center justify-between gap-5">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2.5">
                <div className="flex -space-x-2">
                  <TokenAvatar
                    logoUri={activePair.base.logoUri}
                    symbol={activePair.base.symbol}
                    chainId={activePair.chainId}
                    size="lg"
                  />
                  <TokenAvatar
                    logoUri={activePair.quote.logoUri}
                    symbol={activePair.quote.symbol}
                    chainId={activePair.chainId}
                    size="lg"
                  />
                </div>
                <div>
                  <select
                    aria-label="Seleccionar par de intercambio"
                    value={activePair.id}
                    onChange={(e) => {
                      setSelectedPairId(e.target.value);
                      setPriceInput('');
                      setAmountInput('');
                      setExpandedLevels({});
                      setTxError(null);
                      setTxSuccess(null);
                    }}
                    className="font-display text-lg font-extrabold text-[#2C1B12] bg-transparent cursor-pointer focus:outline-none pr-2"
                  >
                    {chainPairs.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.base.symbol} / {p.quote.symbol}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-[#6E5849]">
                    {activePair.base.name} · {activePair.quote.name}
                  </p>
                </div>
              </div>

              <div className="hidden sm:block h-8 w-px bg-[#E5D9CA]" />

              <div className="flex flex-wrap items-center gap-6 text-xs">
                <div>
                  <span className="block text-[#6E5849]">Precio Ref.</span>
                  <span className="font-mono tabular-nums text-base font-extrabold text-[#2C1B12]">
                    {displayMidPrice !== null ? formatNum(displayMidPrice, 6) : '—'}{' '}
                    <span className="text-xs font-semibold text-[#6E5849]">
                      {activePair.quote.symbol}
                    </span>
                  </span>
                </div>
                <div>
                  <span className="block text-[#6E5849]">Mejor Compra</span>
                  <span className="font-mono tabular-nums text-sm font-bold text-[#15803D]">
                    {bestBid !== null ? formatNum(bestBid, 6) : '—'}
                  </span>
                </div>
                <div>
                  <span className="block text-[#6E5849]">Mejor Venta</span>
                  <span className="font-mono tabular-nums text-sm font-bold text-[#B91C1C]">
                    {bestAsk !== null ? formatNum(bestAsk, 6) : '—'}
                  </span>
                </div>
                <div>
                  <span className="block text-[#6E5849]">Comisión (Compra / Venta)</span>
                  <span className="font-mono tabular-nums text-sm font-bold text-[#4D2E1A]">
                    {(effectiveBuyFeeBps / 100).toFixed(2)}% / {(effectiveSellFeeBps / 100).toFixed(2)}%
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 text-xs">
              {activeChainContract &&
                (selectedNetwork.explorerUrl ? (
                  <a
                    href={`${selectedNetwork.explorerUrl}/address/${activeChainContract.contractAddress}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 font-mono text-[#6B4226] hover:underline"
                    title={activeChainContract.contractAddress}
                  >
                    <Lock className="h-3.5 w-3.5" />
                    <span>
                      {activeChainContract.contractAddress.slice(0, 6)}...
                      {activeChainContract.contractAddress.slice(-4)}
                    </span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : (
                  <span
                    className="inline-flex items-center gap-1.5 font-mono text-[#6B4226]"
                    title={activeChainContract.contractAddress}
                  >
                    <Lock className="h-3.5 w-3.5" />
                    <span>
                      {activeChainContract.contractAddress.slice(0, 6)}...
                      {activeChainContract.contractAddress.slice(-4)}
                    </span>
                  </span>
                ))}
              <button
                type="button"
                disabled={loadingBook}
                onClick={() => {
                  loadOrderbook();
                  refreshPairAssetBalances();
                }}
                className="btn-25d-secondary flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingBook ? 'animate-spin' : ''}`} />
                Actualizar
              </button>
            </div>
          </section>

          {!activeChainContract && (
            <div className="rounded-xl border border-[#B54708]/35 bg-[#FFFAEB] px-4 py-3 text-xs text-[#93370D] flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                El administrador aún debe desplegar o vincular el contrato inteligente{' '}
                <strong>BlessOrderBookExchange</strong> en {selectedNetwork.name} para activar la
                colocación de órdenes on-chain.
              </span>
            </div>
          )}

          {orderbook?.contractDeployed && orderbook.contractHasCancunMcopy && (
            <div className="rounded-xl border border-[#B42318]/40 bg-[#FEF3F2] px-4 py-3 text-xs text-[#912018] flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                El contrato Exchange actual en <strong>{selectedNetwork.name}</strong> fue compilado
                previamente con el opcode <code>MCOPY</code>, lo que impide ejecutar órdenes de venta
                de tokens ERC-20 en redes sin soporte Cancun. El administrador debe ir a{' '}
                <strong>Admin → Exchange → Desplegar Contrato Exchange</strong> para actualizarlo con
                compatibilidad EVM universal (y volver a autorizar los pares).
              </span>
            </div>
          )}

          {orderbook?.contractDeployed && !orderbook.pairRegisteredOnChain && (
            <div className="rounded-xl border border-[#B54708]/35 bg-[#FFFAEB] px-4 py-3 text-xs text-[#93370D] flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                Este par figura en el catálogo pero está pendiente de autorización on-chain
                (<code>configurePair</code>) por el administrador en el contrato de{' '}
                {selectedNetwork.name}.
              </span>
            </div>
          )}

          {bookError && (
            <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-xs text-[#912018]">
              {bookError}
            </div>
          )}

          {/* ROW 1: PROMINENT REAL CANDLESTICK CHART (8 cols) + WEB3 ORDER TICKET (4 cols) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* LEFT / MAIN: REAL SYNCHRONIZED CANDLESTICK & DEPTH CHART */}
            <section className="xl:col-span-8 surface-25d rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 bg-[#F2ECE4] p-1 rounded-xl border border-[#E5D9CA]">
                  <button
                    type="button"
                    onClick={() => setChartMode('candles')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                      chartMode === 'candles'
                        ? 'bg-[#2C1B12] text-white shadow-xs'
                        : 'text-[#6E5849] hover:text-[#2C1B12]'
                    }`}
                  >
                    <CandlestickChart className="h-3.5 w-3.5" />
                    Velas (OHLC + Volumen)
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMode('depth')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                      chartMode === 'depth'
                        ? 'bg-[#2C1B12] text-white shadow-xs'
                        : 'text-[#6E5849] hover:text-[#2C1B12]'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    Profundidad de Libro
                  </button>
                </div>

                <div className="flex items-center gap-3 text-[11px] font-mono text-[#6E5849]">
                  <span className="text-[#15803D] font-bold">Compras: {bids.length}</span>
                  <span>·</span>
                  <span className="text-[#B91C1C] font-bold">Ventas: {asks.length}</span>
                  <span>·</span>
                  <span>Ops: {trades.length}</span>
                </div>
              </div>

              {chartMode === 'candles' ? (
                <ExchangeCandlestickChart
                  trades={trades}
                  baseSymbol={activePair.base.symbol}
                  quoteSymbol={activePair.quote.symbol}
                  bestBid={bestBid}
                  bestAsk={bestAsk}
                  lastTradePrice={lastTradePrice}
                  timeframe={timeframe}
                  onTimeframeChange={setTimeframe}
                />
              ) : (
                <DepthSvgChart
                  asks={asks}
                  bids={bids}
                  baseSymbol={activePair.base.symbol}
                  quoteSymbol={activePair.quote.symbol}
                />
              )}
            </section>

            {/* RIGHT: WEB3 ORDER PLACEMENT TICKET */}
            <section className="xl:col-span-4 surface-25d rounded-2xl p-5 space-y-4">
              {/* Segmented Buy / Sell Tabs */}
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#F2ECE4] border border-[#E5D9CA]">
                <button
                  type="button"
                  onClick={() => {
                    setOrderSide('buy');
                    setTxError(null);
                    setTxSuccess(null);
                  }}
                  className={`rounded-lg py-2.5 text-sm font-extrabold transition-all whitespace-nowrap ${
                    orderSide === 'buy'
                      ? 'bg-[#15803D] text-white shadow-sm'
                      : 'text-[#4D2E1A] hover:text-[#15803D]'
                  }`}
                >
                  Comprar {activePair.base.symbol}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOrderSide('sell');
                    setTxError(null);
                    setTxSuccess(null);
                  }}
                  className={`rounded-lg py-2.5 text-sm font-extrabold transition-all whitespace-nowrap ${
                    orderSide === 'sell'
                      ? 'bg-[#B91C1C] text-white shadow-sm'
                      : 'text-[#4D2E1A] hover:text-[#B91C1C]'
                  }`}
                >
                  Vender {activePair.base.symbol}
                </button>
              </div>

              {/* Order Type Toggle: Limit vs Market */}
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1 bg-[#FAF6F0] p-0.5 rounded-lg border border-[#E5D9CA]">
                  <button
                    type="button"
                    onClick={() => setOrderType('limit')}
                    className={`px-3 py-1 rounded-md font-bold transition-colors ${
                      orderType === 'limit'
                        ? 'bg-[#6B4226] text-white'
                        : 'text-[#6E5849] hover:text-[#2C1B12]'
                    }`}
                  >
                    Orden Límite
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrderType('market')}
                    className={`px-3 py-1 rounded-md font-bold transition-colors ${
                      orderType === 'market'
                        ? 'bg-[#6B4226] text-white'
                        : 'text-[#6E5849] hover:text-[#2C1B12]'
                    }`}
                  >
                    Mercado
                  </button>
                </div>

                <div className="text-right font-mono tabular-nums text-[11px] text-[#6E5849]">
                  {loadingAssetBalances ? (
                    'Leyendo saldo...'
                  ) : orderSide === 'buy' ? (
                    <>
                      Disp:{' '}
                      <strong className="text-[#2C1B12]">
                        {formatNum(quoteBalanceFormatted, 5)} {activePair.quote.symbol}
                      </strong>
                    </>
                  ) : (
                    <>
                      Disp:{' '}
                      <strong className="text-[#2C1B12]">
                        {formatNum(baseBalanceFormatted, 5)} {activePair.base.symbol}
                      </strong>
                    </>
                  )}
                </div>
              </div>

              <form onSubmit={handlePlaceOrder} className="space-y-3.5">
                {/* Price Input */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <label className="font-semibold text-[#4D2E1A]">
                      Precio ({activePair.quote.symbol} por 1 {activePair.base.symbol})
                    </label>
                    {orderType === 'limit' && (bestBid !== null || bestAsk !== null) && (
                      <div className="flex items-center gap-2 text-[11px]">
                        {bestBid !== null && bids[0] && (
                          <button
                            type="button"
                            onClick={() => setPriceInput(bids[0].priceFormatted)}
                            className="text-[#15803D] font-bold hover:underline"
                          >
                            Bid
                          </button>
                        )}
                        {bestAsk !== null && asks[0] && (
                          <button
                            type="button"
                            onClick={() => setPriceInput(asks[0].priceFormatted)}
                            className="text-[#B91C1C] font-bold hover:underline"
                          >
                            Ask
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      disabled={orderType === 'market'}
                      value={
                        orderType === 'market'
                          ? effectivePriceNum > 0
                            ? String(effectivePriceNum)
                            : ''
                          : priceInput
                      }
                      onChange={(e) => setPriceInput(e.target.value)}
                      placeholder={
                        orderType === 'market'
                          ? 'Mejor precio disponible en el libro'
                          : '0.00'
                      }
                      className="input-25d w-full rounded-xl pl-3.5 pr-16 py-2.5 font-mono tabular-nums text-sm font-semibold disabled:bg-[#F2ECE4]"
                    />
                    <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-[#6E5849]">
                      {activePair.quote.symbol}
                    </span>
                  </div>
                </div>

                {/* Amount Input */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[#4D2E1A]">
                    Cantidad ({activePair.base.symbol})
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={amountInput}
                      onChange={(e) => setAmountInput(e.target.value)}
                      placeholder="0.00"
                      className="input-25d w-full rounded-xl pl-3.5 pr-16 py-2.5 font-mono tabular-nums text-sm font-semibold"
                    />
                    <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-[#6E5849]">
                      {activePair.base.symbol}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {[25, 50, 75, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => handleQuickPercent(pct)}
                        className="rounded-lg border border-[#DFD3C3] bg-[#FAF6F0] hover:bg-[#EFE7DC] py-1 text-[11px] font-mono font-bold text-[#4D2E1A] transition-colors"
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </div>

                {/* Order Summary & Single-Tx Atomic Fee Breakdown */}
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E5D9CA] p-3.5 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[#6E5849]">Total de la Orden</span>
                    <span className="font-mono tabular-nums font-bold text-[#2C1B12]">
                      {formatNum(totalQuoteNum, 6)} {activePair.quote.symbol}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#6E5849]">Comisión al publicar orden</span>
                    <span className="font-mono tabular-nums font-bold text-[#15803D]">
                      0% (Gratis)
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#6E5849]">
                      Comisión solo al ejecutarse ({(activeFeeBps / 100).toFixed(2)}%)
                    </span>
                    <span className="font-mono tabular-nums text-[#4D2E1A]">
                      {orderSide === 'buy'
                        ? `${formatNum((amountNum * activeFeeBps) / 10000, 6)} ${activePair.base.symbol}`
                        : `${formatNum((totalQuoteNum * activeFeeBps) / 10000, 6)} ${activePair.quote.symbol}`}
                    </span>
                  </div>
                  <div className="flex items-center justify-between pt-1 border-t border-[#E5D9CA]">
                    <span className="font-semibold text-[#4D2E1A]">Recibirás neto al ejecutarse</span>
                    <span className="font-mono tabular-nums font-extrabold text-[#1E6B45]">
                      {orderSide === 'buy'
                        ? `${formatNum(amountNum * (1 - activeFeeBps / 10000), 6)} ${activePair.base.symbol}`
                        : `${formatNum(totalQuoteNum * (1 - activeFeeBps / 10000), 6)} ${activePair.quote.symbol}`}
                    </span>
                  </div>

                  <p className="text-[10.5px] text-[#6E5849] pt-1 border-t border-[#E5D9CA] leading-snug">
                    La comisión solo se descuenta cuando se ejecuta el intercambio y va incluida en
                    la misma transacción (sin transacción extra ni doble gasto de gas).
                  </p>

                  {matchingSameSideLevel && matchingCounterOrders.length === 0 && (
                    <p className="text-[11px] text-[#6B4226] font-semibold pt-1 border-t border-[#E5D9CA]">
                      Mismo precio detectado: se agregará al nivel existente (
                      {matchingSameSideLevel.orderCount} orden/es ·{' '}
                      {formatNum(matchingSameSideLevel.totalBaseFormatted, 4)}{' '}
                      {activePair.base.symbol}). Prioridad FIFO: la orden #
                      {matchingSameSideLevel.firstOrderId} se ejecuta primero.
                    </p>
                  )}

                  {matchingCounterOrders.length > 0 && (
                    <p className="text-[11px] text-[#15803D] font-semibold pt-1 border-t border-[#E5D9CA]">
                      Cruce inmediato FIFO: se ejecutará en 1 sola transacción contra{' '}
                      {matchingCounterOrders.length} orden(es) contraria(s) (primera en cola: #
                      {matchingCounterOrders[0].orderId}, comisión incluida).
                    </p>
                  )}
                </div>

                {/* Standard ERC-20 Approval Status */}
                {address && activeChainContract && activeSpendingAsset?.assetKind === 'erc20' && (
                  <div className="rounded-xl border border-[#E5D9CA] bg-[#FDFBF7] px-3 py-2.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold text-[#4D2E1A]">
                          Permiso ERC-20 ({activeSpendingAsset.symbol}):{' '}
                        </span>
                        {loadingAllowance ? (
                          <span className="text-[#8B735E]">Consultando...</span>
                        ) : needsTokenApproval ? (
                          <span className="font-bold text-[#9A5B13]">
                            Paso 1 requerido (actual:{' '}
                            {formatNum(
                              ethers.formatUnits(spendingAllowanceRaw, activeSpendingAsset.decimals),
                              4
                            )}
                            )
                          </span>
                        ) : spendingAllowanceRaw > 0n ? (
                          <span className="font-bold text-[#15803D]">
                            ✓ Listo (
                            {formatNum(
                              ethers.formatUnits(spendingAllowanceRaw, activeSpendingAsset.decimals),
                              4
                            )}{' '}
                            {activeSpendingAsset.symbol})
                          </span>
                        ) : (
                          <span className="text-[#6E5849]">
                            Ingresa monto para verificar aprobación
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          refreshSpendingAllowance();
                        }}
                        disabled={loadingAllowance || approvingToken || submitting}
                        title="Actualizar permiso ERC-20"
                        className="text-[#6E5849] hover:text-[#2C1B12] p-1 rounded-md transition-colors disabled:opacity-40"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${loadingAllowance ? 'animate-spin' : ''}`}
                        />
                      </button>
                    </div>
                  </div>
                )}

                {!address ? (
                  <button
                    type="button"
                    onClick={onOpenWalletModal}
                    className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold"
                  >
                    <Wallet className="h-4 w-4" />
                    Conectar Wallet para Operar
                  </button>
                ) : needsTokenApproval && activeSpendingAsset ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={handleApproveToken}
                      disabled={approvingToken || submitting || !activeChainContract}
                      className="w-full rounded-xl py-3 px-4 text-sm font-extrabold text-white bg-[#8C4A1C] hover:bg-[#6E3814] transition-all shadow-sm disabled:opacity-50"
                    >
                      {approvingToken
                        ? stepLabel || `Aprobando ${activeSpendingAsset.symbol}...`
                        : `1/2 · Aprobar ${activeSpendingAsset.symbol} para Exchange`}
                    </button>
                    <button
                      type="button"
                      disabled
                      className={`w-full rounded-xl py-2.5 px-4 text-xs font-bold text-white/90 opacity-45 cursor-not-allowed ${
                        orderSide === 'buy' ? 'bg-[#15803D]' : 'bg-[#B91C1C]'
                      }`}
                    >
                      {orderSide === 'buy'
                        ? `2/2 · Publicar Orden de Compra (${activePair.base.symbol})`
                        : `2/2 · Publicar Orden de Venta (${activePair.base.symbol})`}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {approvalNotice && (
                      <div className="rounded-xl border border-[#D97706]/40 bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#92400E] space-y-1">
                        <p className="font-bold flex items-start gap-1.5">
                          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-[#D97706]" />
                          <span>{approvalNotice.message}</span>
                        </p>
                        {selectedNetwork.explorerUrl && approvalNotice.txHash && (
                          <a
                            href={`${selectedNetwork.explorerUrl}/tx/${approvalNotice.txHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-mono underline text-[#B45309]"
                          >
                            Ver tx Paso 1 <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={submitting || approvingToken || !activeChainContract}
                      className={`w-full rounded-xl py-3 px-4 text-sm font-extrabold text-white transition-all shadow-sm disabled:opacity-50 ${
                        orderSide === 'buy'
                          ? `bg-[#15803D] hover:bg-[#166534] ${approvalNotice ? 'ring-2 ring-offset-2 ring-[#15803D]/50' : ''}`
                          : `bg-[#B91C1C] hover:bg-[#991B1B] ${approvalNotice ? 'ring-2 ring-offset-2 ring-[#B91C1C]/50' : ''}`
                      }`}
                    >
                      {submitting
                        ? stepLabel || 'Procesando orden Web3...'
                        : approvalNotice && activeSpendingAsset?.assetKind === 'erc20'
                          ? orderSide === 'buy'
                            ? `2/2 · Publicar Orden de Compra (${activePair.base.symbol}) ahora`
                            : `2/2 · Publicar Orden de Venta (${activePair.base.symbol}) ahora`
                          : orderSide === 'buy'
                            ? `Colocar Orden de Compra (${activePair.base.symbol})`
                            : `Colocar Orden de Venta (${activePair.base.symbol})`}
                    </button>
                  </div>
                )}

                {txError && (
                  <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-3.5 py-2.5 text-xs text-[#912018] space-y-2">
                    <p>{txError}</p>
                  </div>
                )}

                {txSuccess && (
                  <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] px-3.5 py-2.5 text-xs text-[#1E563B] space-y-1">
                    <p className="font-bold flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>{txSuccess.message}</span>
                    </p>
                    {selectedNetwork.explorerUrl && txSuccess.txHash && (
                      <a
                        href={`${selectedNetwork.explorerUrl}/tx/${txSuccess.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono underline"
                      >
                        Ver transacción en explorador <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                )}
              </form>
            </section>
          </div>

          {/* ROW 2: AGGREGATED FIFO ORDER BOOK (7 cols) + REAL ON-CHAIN TRADES TAPE (5 cols) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* LEFT: ORDER BOOK WITH SAME-PRICE AGGREGATION & FIFO PRIORITY */}
            <section className="xl:col-span-7 surface-25d rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#EAE0D2]">
                <div>
                  <h2 className="font-display text-sm font-bold text-[#2C1B12]">
                    Libro de Órdenes Agrupado (Prioridad FIFO)
                  </h2>
                  <p className="text-[11px] text-[#6E5849]">
                    Órdenes al mismo precio se combinan en un solo nivel; la orden colocada primero
                    tiene prioridad de ejecución.
                  </p>
                </div>
                <div className="flex items-center gap-1 bg-[#F2ECE4] p-0.5 rounded-lg">
                  {(
                    [
                      { id: 'both', label: 'Ambos' },
                      { id: 'asks', label: `Ventas (${asks.length})` },
                      { id: 'bids', label: `Compras (${bids.length})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setBookFilter(tab.id)}
                      className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition-colors whitespace-nowrap ${
                        bookFilter === tab.id
                          ? 'bg-white text-[#2C1B12] shadow-xs'
                          : 'text-[#6E5849] hover:text-[#2C1B12]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-3 text-[11px] font-semibold text-[#6E5849] px-2">
                <span>Precio ({activePair.quote.symbol})</span>
                <span className="text-right">Cant. Acum. ({activePair.base.symbol})</span>
                <span className="text-right">Total ({activePair.quote.symbol})</span>
              </div>

              {/* ASKS (ÓRDENES DE VENTA — Mayor precio arriba, mejor/menor venta abajo) */}
              {bookFilter !== 'bids' && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between px-2 py-1 rounded-md bg-[#FEF3F2] border border-[#FECACA]/60 text-[11px]">
                    <span className="font-bold text-[#B91C1C]">
                      Órdenes de Venta (Asks)
                    </span>
                    <span className="font-mono text-[#991B1B]">
                      {asks.length} orden(es) · {aggregatedAsks.length} nivel(es)
                    </span>
                  </div>

                  <div className="space-y-0.5 max-h-[240px] overflow-y-auto pr-0.5">
                    {asksForDisplay.length === 0 ? (
                      <div className="py-7 text-center text-xs text-[#8C7666] rounded-lg bg-[#FAF6F0]/60">
                        Sin órdenes de venta abiertas en este par
                      </div>
                    ) : (
                      asksForDisplay.map((level) => {
                        const rowKey = `ask:${level.priceRaw}`;
                        const isExpanded = Boolean(expandedLevels[rowKey]);
                        return (
                          <div key={rowKey} className="space-y-0.5">
                            <div
                              role="button"
                              tabIndex={0}
                              onClick={() => handleSelectAggregatedLevel(level, 'buy')}
                              onKeyDown={(ev) => {
                                if (ev.key === 'Enter' || ev.key === ' ') {
                                  ev.preventDefault();
                                  handleSelectAggregatedLevel(level, 'buy');
                                }
                              }}
                              title={
                                level.orderCount > 1
                                  ? `Clic para comprar (${level.orderCount} órdenes agrupadas · Prioridad FIFO: #${level.firstOrderId} primero)`
                                  : 'Clic para comprar a este precio'
                              }
                              className="relative w-full grid grid-cols-3 items-center px-2 py-1.5 rounded-md text-xs font-mono tabular-nums hover:bg-[#FEF3F2] transition-colors overflow-hidden text-left cursor-pointer"
                            >
                              <div
                                className="absolute inset-y-0 right-0 bg-[#DC2626]/14 pointer-events-none"
                                style={{ width: `${level.depthPct}%` }}
                              />
                              <span className="relative z-10 font-bold text-[#B91C1C] flex items-center gap-1.5 flex-wrap">
                                <span>{formatNum(level.priceFormatted, 6)}</span>
                                {level.orderCount > 1 && (
                                  <button
                                    type="button"
                                    onClick={(ev) => toggleExpandLevel(rowKey, ev)}
                                    className="inline-flex items-center gap-0.5 rounded bg-[#FEE2E2] border border-[#FCA5A5] px-1.5 py-0.5 text-[10px] font-sans font-bold text-[#991B1B] hover:bg-[#FECACA]"
                                    title="Ver cola FIFO de órdenes a este precio"
                                  >
                                    {isExpanded ? (
                                      <ChevronDown className="h-2.5 w-2.5" />
                                    ) : (
                                      <ChevronRight className="h-2.5 w-2.5" />
                                    )}
                                    ×{level.orderCount} FIFO
                                  </button>
                                )}
                                {level.hasMine && (
                                  <span className="text-[10px] font-sans font-bold text-[#6B4226]">
                                    (Tuya)
                                  </span>
                                )}
                              </span>
                              <span className="relative z-10 text-right font-semibold text-[#2C1B12]">
                                {formatNum(level.totalBaseFormatted, 5)}
                              </span>
                              <span className="relative z-10 text-right text-[#6E5849]">
                                {formatNum(level.totalQuoteFormatted, 4)}
                              </span>
                            </div>

                            {isExpanded && level.orderCount > 1 && (
                              <div className="ml-3 pl-2.5 border-l-2 border-[#FCA5A5] space-y-1 py-1 bg-[#FFF9F8] rounded-r-md text-[11px] font-mono tabular-nums">
                                <p className="text-[10px] font-sans font-semibold text-[#991B1B] px-1">
                                  Cola de prioridad FIFO (se llena de arriba hacia abajo):
                                </p>
                                {level.orders.map((ord, idx) => {
                                  const mine =
                                    address &&
                                    ord.maker.toLowerCase() === address.toLowerCase();
                                  return (
                                    <div
                                      key={ord.orderId}
                                      className="grid grid-cols-3 items-center px-1 py-0.5 text-[#4D2E1A]"
                                    >
                                      <span className="flex items-center gap-1">
                                        <strong className="text-[#991B1B]">
                                          {idx + 1}º
                                        </strong>
                                        <span>#{ord.orderId}</span>
                                        {idx === 0 && (
                                          <span className="text-[9px] font-sans font-bold text-[#15803D]">
                                            (Prioridad)
                                          </span>
                                        )}
                                        {mine && (
                                          <span className="text-[9px] font-sans font-bold text-[#6B4226]">
                                            (Tuya)
                                          </span>
                                        )}
                                      </span>
                                      <span className="text-right">
                                        {formatNum(ord.remainingBaseFormatted, 5)}
                                      </span>
                                      <span className="text-right text-[#6E5849]">
                                        {formatNum(ord.remainingQuoteFormatted, 4)}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* CENTRAL SPREAD / MID PRICE BAND */}
              <div className="rounded-xl bg-[#F6F1EA] border border-[#E5D9CA] px-3.5 py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums text-base font-extrabold text-[#2C1B12]">
                    {displayMidPrice !== null ? formatNum(displayMidPrice, 6) : 'Sin precio'}
                  </span>
                  <span className="text-xs font-semibold text-[#6E5849]">
                    {activePair.quote.symbol}
                  </span>
                </div>
                <span className="font-mono tabular-nums text-xs text-[#6E5849]">
                  {spreadInfo
                    ? `Spread: ${formatNum(spreadInfo.abs, 5)} (${spreadInfo.pct.toFixed(2)}%)`
                    : `${asks.length} Ventas · ${bids.length} Compras`}
                </span>
              </div>

              {/* BIDS (ÓRDENES DE COMPRA — Mejor/mayor compra arriba hacia menor abajo) */}
              {bookFilter !== 'asks' && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between px-2 py-1 rounded-md bg-[#ECFDF3] border border-[#BBF7D0]/70 text-[11px]">
                    <span className="font-bold text-[#15803D]">
                      Órdenes de Compra (Bids)
                    </span>
                    <span className="font-mono text-[#166534]">
                      {bids.length} orden(es) · {aggregatedBids.length} nivel(es)
                    </span>
                  </div>

                  <div className="space-y-0.5 max-h-[240px] overflow-y-auto pr-0.5">
                    {bidsForDisplay.length === 0 ? (
                      <div className="py-7 text-center text-xs text-[#8C7666] rounded-lg bg-[#FAF6F0]/60">
                        Sin órdenes de compra abiertas en este par
                      </div>
                    ) : (
                      bidsForDisplay.map((level) => {
                        const rowKey = `bid:${level.priceRaw}`;
                        const isExpanded = Boolean(expandedLevels[rowKey]);
                        return (
                          <div key={rowKey} className="space-y-0.5">
                            <div
                              role="button"
                              tabIndex={0}
                              onClick={() => handleSelectAggregatedLevel(level, 'sell')}
                              onKeyDown={(ev) => {
                                if (ev.key === 'Enter' || ev.key === ' ') {
                                  ev.preventDefault();
                                  handleSelectAggregatedLevel(level, 'sell');
                                }
                              }}
                              title={
                                level.orderCount > 1
                                  ? `Clic para vender (${level.orderCount} órdenes agrupadas · Prioridad FIFO: #${level.firstOrderId} primero)`
                                  : 'Clic para vender a este precio'
                              }
                              className="relative w-full grid grid-cols-3 items-center px-2 py-1.5 rounded-md text-xs font-mono tabular-nums hover:bg-[#ECFDF3] transition-colors overflow-hidden text-left cursor-pointer"
                            >
                              <div
                                className="absolute inset-y-0 right-0 bg-[#16A34A]/14 pointer-events-none"
                                style={{ width: `${level.depthPct}%` }}
                              />
                              <span className="relative z-10 font-bold text-[#15803D] flex items-center gap-1.5 flex-wrap">
                                <span>{formatNum(level.priceFormatted, 6)}</span>
                                {level.orderCount > 1 && (
                                  <button
                                    type="button"
                                    onClick={(ev) => toggleExpandLevel(rowKey, ev)}
                                    className="inline-flex items-center gap-0.5 rounded bg-[#DCFCE7] border border-[#86EFAC] px-1.5 py-0.5 text-[10px] font-sans font-bold text-[#166534] hover:bg-[#BBF7D0]"
                                    title="Ver cola FIFO de órdenes a este precio"
                                  >
                                    {isExpanded ? (
                                      <ChevronDown className="h-2.5 w-2.5" />
                                    ) : (
                                      <ChevronRight className="h-2.5 w-2.5" />
                                    )}
                                    ×{level.orderCount} FIFO
                                  </button>
                                )}
                                {level.hasMine && (
                                  <span className="text-[10px] font-sans font-bold text-[#6B4226]">
                                    (Tuya)
                                  </span>
                                )}
                              </span>
                              <span className="relative z-10 text-right font-semibold text-[#2C1B12]">
                                {formatNum(level.totalBaseFormatted, 5)}
                              </span>
                              <span className="relative z-10 text-right text-[#6E5849]">
                                {formatNum(level.totalQuoteFormatted, 4)}
                              </span>
                            </div>

                            {isExpanded && level.orderCount > 1 && (
                              <div className="ml-3 pl-2.5 border-l-2 border-[#86EFAC] space-y-1 py-1 bg-[#F4FDF7] rounded-r-md text-[11px] font-mono tabular-nums">
                                <p className="text-[10px] font-sans font-semibold text-[#166534] px-1">
                                  Cola de prioridad FIFO (se llena de arriba hacia abajo):
                                </p>
                                {level.orders.map((ord, idx) => {
                                  const mine =
                                    address &&
                                    ord.maker.toLowerCase() === address.toLowerCase();
                                  return (
                                    <div
                                      key={ord.orderId}
                                      className="grid grid-cols-3 items-center px-1 py-0.5 text-[#4D2E1A]"
                                    >
                                      <span className="flex items-center gap-1">
                                        <strong className="text-[#166534]">
                                          {idx + 1}º
                                        </strong>
                                        <span>#{ord.orderId}</span>
                                        {idx === 0 && (
                                          <span className="text-[9px] font-sans font-bold text-[#15803D]">
                                            (Prioridad)
                                          </span>
                                        )}
                                        {mine && (
                                          <span className="text-[9px] font-sans font-bold text-[#6B4226]">
                                            (Tuya)
                                          </span>
                                        )}
                                      </span>
                                      <span className="text-right">
                                        {formatNum(ord.remainingBaseFormatted, 5)}
                                      </span>
                                      <span className="text-right text-[#6E5849]">
                                        {formatNum(ord.remainingQuoteFormatted, 4)}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              <p className="text-[11px] text-[#6E5849] pt-1.5 border-t border-[#EAE0D2]">
                Haz clic en cualquier nivel de precio para operar su volumen acumulado respetando el
                orden FIFO.
              </p>
            </section>

            {/* RIGHT: VERIFIED ON-CHAIN EXECUTED TRADES TAPE */}
            <section className="xl:col-span-5 surface-25d rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between pb-2.5 border-b border-[#EAE0D2]">
                <div>
                  <h2 className="font-display text-sm font-bold text-[#2C1B12]">
                    Operaciones Ejecutadas ({trades.length})
                  </h2>
                  <p className="text-[11px] text-[#6E5849]">
                    Historial real verificado por bloque que alimenta el gráfico de velas
                  </p>
                </div>
              </div>

              {trades.length === 0 ? (
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E8DFD3] py-12 px-4 text-center text-xs text-[#6E5849]">
                  Aún no hay operaciones cruzadas en este par. Cuando una orden de compra coincida
                  con una de venta, aparecerá aquí con su fecha real de bloque y su hash on-chain.
                </div>
              ) : (
                <div className="max-h-[470px] overflow-y-auto divide-y divide-[#EDE4D8]">
                  <div className="grid grid-cols-12 text-[10px] font-semibold text-[#6E5849] pb-1.5 px-1">
                    <span className="col-span-3">Lado</span>
                    <span className="col-span-3 text-right">Precio</span>
                    <span className="col-span-3 text-right">Cant.</span>
                    <span className="col-span-3 text-right">Hora / Tx</span>
                  </div>
                  {trades.slice(0, 50).map((t, idx) => (
                    <div
                      key={`${t.txHash}-${t.orderId}-${t.logIndex ?? idx}`}
                      className="grid grid-cols-12 items-center py-2 px-1 text-[11px] font-mono tabular-nums hover:bg-[#FAF6F0] rounded"
                    >
                      <span
                        className={`col-span-3 font-sans font-bold flex items-center gap-0.5 ${
                          t.side === 'buy' ? 'text-[#15803D]' : 'text-[#B91C1C]'
                        }`}
                      >
                        {t.side === 'buy' ? (
                          <ArrowUpRight className="h-3 w-3 shrink-0" />
                        ) : (
                          <ArrowDownRight className="h-3 w-3 shrink-0" />
                        )}
                        {t.side === 'buy' ? 'Compra' : 'Venta'}
                      </span>
                      <span className="col-span-3 text-right font-semibold text-[#2C1B12]">
                        {formatNum(t.priceFormatted, 5)}
                      </span>
                      <span className="col-span-3 text-right text-[#4D2E1A]">
                        {formatNum(t.baseAmountFormatted, 4)}
                      </span>
                      <span className="col-span-3 text-right text-[10px]">
                        {selectedNetwork.explorerUrl ? (
                          <a
                            href={`${selectedNetwork.explorerUrl}/tx/${t.txHash}`}
                            target="_blank"
                            rel="noreferrer"
                            title={`Bloque #${t.blockNumber} · ${new Date(t.timestamp).toLocaleString('es-ES')}`}
                            className="inline-flex items-center gap-0.5 text-[#6B4226] hover:underline"
                          >
                            {new Date(t.timestamp).toLocaleTimeString('es-ES', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                            <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                          </a>
                        ) : (
                          new Date(t.timestamp).toLocaleTimeString('es-ES', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* BOTTOM FULL-WIDTH PANEL: MY OPEN ORDERS (WITH FIFO QUEUE POSITION), HISTORY & SECURITY */}
          <section className="surface-25d rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E8DFD3]">
              <div className="flex items-center gap-1 bg-[#F2ECE4] p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setBottomTab('open')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                    bottomTab === 'open'
                      ? 'bg-white text-[#2C1B12] shadow-xs'
                      : 'text-[#6E5849] hover:text-[#2C1B12]'
                  }`}
                >
                  Mis Órdenes Abiertas ({userOpenOrders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setBottomTab('history')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                    bottomTab === 'history'
                      ? 'bg-white text-[#2C1B12] shadow-xs'
                      : 'text-[#6E5849] hover:text-[#2C1B12]'
                  }`}
                >
                  Historial ({userClosedOrders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setBottomTab('security')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap ${
                    bottomTab === 'security'
                      ? 'bg-white text-[#2C1B12] shadow-xs'
                      : 'text-[#6E5849] hover:text-[#2C1B12]'
                  }`}
                >
                  Protecciones de Seguridad
                </button>
              </div>
              <span className="text-xs text-[#6E5849]">
                Par activo: <strong>{activePair.base.symbol}/{activePair.quote.symbol}</strong> ·{' '}
                {selectedNetwork.name}
              </span>
            </div>

            {bottomTab === 'open' &&
              (!address ? (
                <p className="text-sm text-[#6E5849]">
                  Conecta tu wallet para ver y administrar tus órdenes abiertas en este par.
                </p>
              ) : userOpenOrders.length === 0 ? (
                <p className="text-sm text-[#6E5849]">
                  No tienes órdenes abiertas actualmente en{' '}
                  <strong>
                    {activePair.base.symbol}/{activePair.quote.symbol}
                  </strong>
                  .
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#E8DFD3] text-[#6E5849]">
                        <th className="py-2 pr-3 font-semibold">ID</th>
                        <th className="py-2 px-3 font-semibold">Tipo</th>
                        <th className="py-2 px-3 font-semibold">Prioridad FIFO</th>
                        <th className="py-2 px-3 font-semibold text-right">
                          Precio ({activePair.quote.symbol})
                        </th>
                        <th className="py-2 px-3 font-semibold text-right">
                          Restante ({activePair.base.symbol})
                        </th>
                        <th className="py-2 px-3 font-semibold text-right">
                          Valor ({activePair.quote.symbol})
                        </th>
                        <th className="py-2 px-3 font-semibold text-right">Completado</th>
                        <th className="py-2 pl-3 font-semibold text-right">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EDE4D8] font-mono tabular-nums">
                      {userOpenOrders.map((o) => {
                        const fifo = fifoPositionMap.get(o.orderId);
                        return (
                          <tr key={o.orderId} className="hover:bg-[#FAF6F0]">
                            <td className="py-2.5 pr-3 text-[#6E5849]">#{o.orderId}</td>
                            <td className="py-2.5 px-3 font-sans font-bold">
                              <span className={o.isBuy ? 'text-[#15803D]' : 'text-[#B91C1C]'}>
                                {o.isBuy ? 'COMPRA' : 'VENTA'}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-sans text-[11px]">
                              {fifo ? (
                                <span
                                  className={
                                    fifo.pos === 1
                                      ? 'font-bold text-[#15803D]'
                                      : 'font-semibold text-[#6E5849]'
                                  }
                                >
                                  {fifo.pos}º de {fifo.total}
                                  {fifo.pos === 1 ? ' · Primero' : ''}
                                </span>
                              ) : (
                                '1º de 1'
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-semibold text-[#2C1B12]">
                              {formatNum(o.priceFormatted, 6)}
                            </td>
                            <td className="py-2.5 px-3 text-right text-[#2C1B12]">
                              {formatNum(o.remainingBaseFormatted, 6)}
                            </td>
                            <td className="py-2.5 px-3 text-right text-[#6E5849]">
                              {formatNum(o.remainingQuoteFormatted, 5)}
                            </td>
                            <td className="py-2.5 px-3 text-right text-[#4D2E1A]">
                              {o.filledPercent}%
                            </td>
                            <td className="py-2.5 pl-3 text-right font-sans">
                              <button
                                type="button"
                                disabled={cancellingOrderId === o.orderId}
                                onClick={() => handleCancelOrder(o)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#B42318]/30 bg-[#FEF3F2] px-2.5 py-1 text-xs font-bold text-[#912018] hover:bg-[#FEE4E2] whitespace-nowrap"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                {cancellingOrderId === o.orderId
                                  ? 'Cancelando...'
                                  : 'Cancelar y Recuperar'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ))}

            {bottomTab === 'history' &&
              (userClosedOrders.length === 0 ? (
                <p className="text-sm text-[#6E5849]">
                  No tienes órdenes finalizadas o canceladas en este par todavía.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#E8DFD3] text-[#6E5849]">
                        <th className="py-2 pr-3 font-semibold">ID</th>
                        <th className="py-2 px-3 font-semibold">Lado</th>
                        <th className="py-2 px-3 font-semibold text-right">Precio</th>
                        <th className="py-2 px-3 font-semibold text-right">Completado</th>
                        <th className="py-2 pl-3 font-semibold text-right">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EDE4D8] font-mono tabular-nums">
                      {userClosedOrders.map((o) => (
                        <tr key={o.orderId}>
                          <td className="py-2 pr-3 text-[#6E5849]">#{o.orderId}</td>
                          <td className="py-2 px-3 font-sans font-bold">
                            <span className={o.isBuy ? 'text-[#15803D]' : 'text-[#B91C1C]'}>
                              {o.isBuy ? 'COMPRA' : 'VENTA'}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right">{formatNum(o.priceFormatted, 6)}</td>
                          <td className="py-2 px-3 text-right">{o.filledPercent}%</td>
                          <td className="py-2 pl-3 text-right font-sans font-semibold text-[#6E5849]">
                            {o.filledPercent === 100 ? 'Ejecutada 100%' : 'Cancelada'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}

            {bottomTab === 'security' && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E5D9CA] p-4 space-y-1">
                  <p className="font-bold text-[#2C1B12]">Escrow 100% No Custodial</p>
                  <p className="text-[#6E5849]">
                    El contrato no contiene ninguna función de retiro administrativo. Solo el creador
                    de cada orden puede cancelarla y recuperar sus fondos, incluso si el exchange se
                    pausa.
                  </p>
                </div>
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E5D9CA] p-4 space-y-1">
                  <p className="font-bold text-[#2C1B12]">Prioridad FIFO y Anti-Trampa</p>
                  <p className="text-[#6E5849]">
                    Órdenes al mismo precio respetan prioridad estricta de llegada (FIFO). Bloqueo
                    contra reentrancy (CEI), verificación de saldo exacto ERC-20 y bloqueo de
                    auto-operaciones.
                  </p>
                </div>
                <div className="rounded-xl bg-[#FAF6F0] border border-[#E5D9CA] p-4 space-y-1">
                  <p className="font-bold text-[#2C1B12]">Comisiones Transparentes e Inmutables</p>
                  <p className="text-[#6E5849]">
                    Las comisiones de compra y venta se liquidan on-chain (tope máximo inmutable del
                    5%) y las aprobaciones ERC-20 solicitan únicamente el monto exacto de cada orden.
                  </p>
                </div>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
