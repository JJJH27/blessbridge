import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ethers } from 'ethers';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeftRight,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Coins,
  ExternalLink,
  Layers,
  RefreshCw,
  Search,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import type {
  BridgeTransferFeeConfig,
  Erc20TokenInfo,
  EvmNetwork,
  NetworkBalance,
  WrappedTokenMapping,
} from '../types/blockchain';
import { computeSha256Hex, encryptedPost } from '../lib/cryptoClient';
import {
  getEffectiveChainLogo,
  getKnownTokenLogo,
  POPULAR_TOKEN_SYMBOLS,
  resolveMediaUri,
} from '../lib/chainLogos';
import {
  connectPhantomWallet,
  disconnectPhantomWallet,
  executeSolanaTransferWithPhantom,
  getPhantomSolanaProvider,
  isSolanaNetworkLike,
  isValidSolanaAddressClient,
} from '../lib/solanaWallet';

const ERC20_TRANSFER_ABI = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
];

const WRAPPED_BRIDGE_ABI = [
  'function mintWrapped(address recipient, uint256 amount, bytes32 originLockTxHash) external',
  'function claimMintWithBridgeSignature(address recipient, uint256 amount, bytes32 originLockTxHash, uint8 v, bytes32 r, bytes32 s) external',
  'function burnForUnwrap(uint256 amount, address originRecipient) external',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
];

type TokenCategoryFilter = 'all' | 'native' | 'wrapped' | 'popular';

interface LockedReserveSummary {
  key: string;
  chainId: number;
  chainName: string;
  assetKind: 'native' | 'erc20';
  tokenAddress: string;
  symbol: string;
  name: string;
  decimals: number;
  availableLockedRaw: string;
  availableLockedFormatted: string;
}

interface BridgeableTokenOption {
  optionId: string;
  mapping: WrappedTokenMapping;
  direction: 'origin_to_wrapped' | 'wrapped_to_origin';
  sourceAssetKind: 'native' | 'erc20';
  sourceTokenAddress: string;
  sourceSymbol: string;
  sourceName: string;
  targetAssetKind: 'native' | 'erc20';
  targetTokenAddress: string;
  targetSymbol: string;
  targetName: string;
  decimals: number;
  logoUri: string;
  fallbackChainId: number;
  returnReserve: LockedReserveSummary | null;
}

interface BridgePanelProps {
  networks: EvmNetwork[];
  address: string | null;
  walletChainId: number | null;
  balances: NetworkBalance[];
  loadingBalances: boolean;
  onOpenWalletModal: () => void;
  onRefreshBalances: () => void;
  onRefreshLedger: () => void;
  getBrowserProviderAndSigner: () => Promise<{
    browserProvider: ethers.BrowserProvider;
    signer: ethers.JsonRpcSigner;
  }>;
  switchOrAddNetwork: (network: EvmNetwork) => Promise<void>;
  watchAssetInWallet: (token: {
    address: string;
    symbol: string;
    decimals: number;
    image?: string;
  }) => Promise<boolean>;
}

interface GasSnapshot {
  blockNumber: number;
  gasPriceGwei: string | null;
  maxFeePerGasGwei: string | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Confirms an on-chain transaction using ONLY eth_getTransactionReceipt + resilient server RPC fallback.
 * Prevents ethers v6 tx.wait(1) from firing historical eth_getTransactionCount queries that fail with
 * "403 Forbidden: Archive requests require a personal token" on pruned RPCs like PublicNode.
 */
async function waitForBrowserTxSafe(
  browserProvider: ethers.BrowserProvider,
  txHash: string,
  chainId: number,
  timeoutMs = 120000
): Promise<{ hash: string; status: number }> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    // 1. Try direct receipt lookup on connected wallet provider (no archive/historical block tag)
    try {
      const receipt = await browserProvider.getTransactionReceipt(txHash);
      if (receipt) {
        return { hash: receipt.hash, status: receipt.status ?? 1 };
      }
    } catch {
      // Wallet RPC may return 403 Archive / rate limit — seamlessly fall back to server multi-RPC
    }

    // 2. Resilient server-side multi-RPC receipt verification
    try {
      const res = await fetch('/api/rpc/tx-receipt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chainId, txHash }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          confirmed: boolean;
          status: number | null;
          hash: string;
        };
        if (data.confirmed) {
          return { hash: data.hash || txHash, status: data.status ?? 1 };
        }
      }
    } catch {
      // Retry on next tick
    }

    await sleep(1800);
  }

  throw new Error(
    `Tiempo agotado confirmando la transacción ${txHash.slice(0, 12)}... en la cadena ${chainId}.`
  );
}

async function getLiveNativeBalanceSafe(
  browserProvider: ethers.BrowserProvider,
  userAddress: string,
  chainId: number
): Promise<bigint> {
  try {
    return await browserProvider.getBalance(userAddress);
  } catch {
    const res = await fetch('/api/rpc/balances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: userAddress, chainIds: [chainId] }),
    });
    if (res.ok) {
      const data = (await res.json()) as { balances?: NetworkBalance[] };
      const match = data.balances?.find((b) => b.chainId === chainId && b.status === 'ok');
      if (match) return BigInt(match.balanceWei);
    }
    throw new Error('No se pudo consultar el saldo nativo actual en la red.');
  }
}

async function getLiveErc20BalanceSafe(
  contract: ethers.Contract,
  userAddress: string,
  chainId: number,
  tokenAddress: string
): Promise<bigint> {
  try {
    return (await contract.balanceOf(userAddress)) as bigint;
  } catch {
    const res = await fetch('/api/rpc/token-info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chainId, tokenAddress, userAddress }),
    });
    if (res.ok) {
      const data = (await res.json()) as Erc20TokenInfo;
      if (data.userBalanceRaw) return BigInt(data.userBalanceRaw);
    }
    throw new Error('No se pudo consultar el saldo actual del token ERC-20.');
  }
}

function TokenAvatar({
  uri,
  symbol,
  fallbackChainId,
  size = 'md',
}: {
  uri?: string;
  symbol: string;
  fallbackChainId?: number;
  size?: 'xs' | 'sm' | 'md';
}) {
  const customResolved = resolveMediaUri(uri);
  const builtInIcon = getKnownTokenLogo(symbol, fallbackChainId);
  const [customFailed, setCustomFailed] = useState(false);

  useEffect(() => {
    setCustomFailed(false);
  }, [customResolved]);

  const effectiveSrc = customResolved && !customFailed ? customResolved : builtInIcon;
  const dims =
    size === 'xs'
      ? 'h-5 w-5 text-[9px]'
      : size === 'sm'
        ? 'h-6 w-6 text-[10px]'
        : 'h-8 w-8 text-xs';

  if (effectiveSrc) {
    return (
      <img
        src={effectiveSrc}
        alt={symbol}
        referrerPolicy="no-referrer"
        onError={() => {
          if (customResolved && !customFailed) setCustomFailed(true);
        }}
        className={`${dims} rounded-full object-cover border border-[#DFD3C3] bg-white shrink-0`}
      />
    );
  }

  return (
    <span
      className={`${dims} rounded-full bg-[#EFE5D8] border border-[#D8C6B0] text-[#6B4226] font-bold flex items-center justify-center shrink-0 uppercase`}
    >
      {symbol.slice(0, 3)}
    </span>
  );
}

function ChainAvatar({
  network,
  size = 'sm',
}: {
  network?: EvmNetwork | null;
  size?: 'xs' | 'sm' | 'md';
}) {
  const customResolved = resolveMediaUri(network?.logoUri);
  const builtInIcon = network
    ? getEffectiveChainLogo({
        chainId: network.chainId,
        nativeCurrency: network.nativeCurrency,
      })
    : '';
  const [customFailed, setCustomFailed] = useState(false);

  useEffect(() => {
    setCustomFailed(false);
  }, [customResolved]);

  const effectiveSrc = customResolved && !customFailed ? customResolved : builtInIcon;
  const dims =
    size === 'xs'
      ? 'h-5 w-5 text-[9px]'
      : size === 'sm'
        ? 'h-6 w-6 text-[10px]'
        : 'h-7 w-7 text-xs';

  if (effectiveSrc) {
    return (
      <img
        src={effectiveSrc}
        alt={network?.name || 'Red EVM'}
        referrerPolicy="no-referrer"
        onError={() => {
          if (customResolved && !customFailed) setCustomFailed(true);
        }}
        className={`${dims} rounded-full object-cover border border-[#DFD3C3] bg-white shrink-0`}
      />
    );
  }

  return (
    <span
      className={`${dims} rounded-full bg-[#EFE5D8] border border-[#D8C6B0] text-[#6B4226] font-bold flex items-center justify-center shrink-0 uppercase`}
    >
      {(network?.nativeCurrency.symbol || network?.shortName || 'EVM').slice(0, 3)}
    </span>
  );
}

function ChainSelectDropdown({
  id,
  label,
  networks,
  selectedNetwork,
  onSelect,
}: {
  id: string;
  label: string;
  networks: EvmNetwork[];
  selectedNetwork: EvmNetwork | null;
  onSelect: (networkId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="space-y-1.5 relative">
      <label htmlFor={id} className="block text-sm font-semibold text-[#4D2E1A]">
        {label}
      </label>
      <button
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="input-25d w-full rounded-xl px-3.5 py-2.5 text-left flex items-center justify-between gap-2.5 transition-colors hover:border-[#B59A7D]"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <ChainAvatar network={selectedNetwork} size="sm" />
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-[#2C1B12] truncate">
              {selectedNetwork ? selectedNetwork.name : 'Seleccionar red'}
            </span>
            {selectedNetwork && (
              <span className="block text-[11px] font-mono text-[#6E5849] truncate">
                {selectedNetwork.nativeCurrency.symbol} · ID {selectedNetwork.chainId}
              </span>
            )}
          </span>
        </span>
        <ChevronDown
          className={`h-4 w-4 text-[#6E5849] shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl border border-[#D8C6B0] bg-white shadow-xl overflow-hidden"
        >
          <ul className="max-h-64 overflow-y-auto divide-y divide-[#F2EAE0] py-1">
            {networks.map((net) => {
              const isSelected = selectedNetwork?.id === net.id;
              return (
                <li key={net.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      onSelect(net.id);
                      setOpen(false);
                    }}
                    className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-2.5 transition-colors ${
                      isSelected ? 'bg-[#F7EFE6]' : 'hover:bg-[#FAF6F1]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <ChainAvatar network={net} size="sm" />
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold text-[#2C1B12] truncate">
                          {net.name}
                        </span>
                        <span className="block text-[11px] font-mono text-[#6E5849]">
                          {net.nativeCurrency.symbol} · ID {net.chainId}
                        </span>
                      </span>
                    </span>
                    {isSelected && <Check className="h-4 w-4 text-[#6B4226] shrink-0" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function matchesTokenCategory(
  opt: BridgeableTokenOption,
  category: TokenCategoryFilter
): boolean {
  if (category === 'all') return true;
  if (category === 'native') {
    return opt.sourceAssetKind === 'native';
  }
  if (category === 'wrapped') {
    return (
      opt.direction === 'wrapped_to_origin' ||
      opt.sourceSymbol.toLowerCase().startsWith('w') ||
      opt.sourceName.toLowerCase().includes('wrapped')
    );
  }
  // 'popular'
  const srcSym = opt.sourceSymbol.toUpperCase();
  const tgtSym = opt.targetSymbol.toUpperCase();
  return (
    POPULAR_TOKEN_SYMBOLS.has(srcSym) ||
    POPULAR_TOKEN_SYMBOLS.has(tgtSym) ||
    opt.sourceAssetKind === 'native' ||
    Number(opt.returnReserve?.availableLockedFormatted || '0') > 0
  );
}

export function BridgePanel({
  networks,
  address,
  walletChainId,
  balances,
  loadingBalances,
  onOpenWalletModal,
  onRefreshBalances,
  onRefreshLedger,
  getBrowserProviderAndSigner,
  switchOrAddNetwork,
  watchAssetInWallet,
}: BridgePanelProps) {
  const [sourceNetId, setSourceNetId] = useState<string>('');
  const [destNetId, setDestNetId] = useState<string>('');
  const [selectedOptionId, setSelectedOptionId] = useState<string>('');

  // Token dropdown selector state (search + category filters)
  const [tokenDropdownOpen, setTokenDropdownOpen] = useState(false);
  const [tokenSearchQuery, setTokenSearchQuery] = useState('');
  const [tokenCategoryFilter, setTokenCategoryFilter] = useState<TokenCategoryFilter>('all');
  const tokenDropdownRef = useRef<HTMLDivElement>(null);

  const [erc20Info, setErc20Info] = useState<Erc20TokenInfo | null>(null);
  const [loadingToken, setLoadingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);

  const [custodyAddress, setCustodyAddress] = useState<string>('');
  const [solanaCustodyAddress, setSolanaCustodyAddress] = useState<string>('');
  const [wrappedMappings, setWrappedMappings] = useState<WrappedTokenMapping[]>([]);
  const [lockedReserves, setLockedReserves] = useState<LockedReserveSummary[]>([]);
  const [bridgeFeeConfig, setBridgeFeeConfig] = useState<BridgeTransferFeeConfig | null>(null);

  // Solana Phantom Wallet & Fee Payment Mode (Phantom vs MetaMask)
  const [solanaFeeWalletMode, setSolanaFeeWalletMode] = useState<'phantom' | 'metamask'>('phantom');
  const [phantomAddress, setPhantomAddress] = useState<string | null>(null);
  const [phantomSolBalance, setPhantomSolBalance] = useState<string>('0');
  const [phantomConnecting, setPhantomConnecting] = useState(false);
  const [phantomError, setPhantomError] = useState<string | null>(null);

  const [amount, setAmount] = useState('');
  const [recipient, setRecipient] = useState('');
  const [sourceGas, setSourceGas] = useState<GasSnapshot | null>(null);
  const [destGas, setDestGas] = useState<GasSnapshot | null>(null);
  const [payloadDigestPreview, setPayloadDigestPreview] = useState('');

  const [executing, setExecuting] = useState(false);
  const [stepLabel, setStepLabel] = useState('');
  const [execError, setExecError] = useState<string | null>(null);
  const [txResult, setTxResult] = useState<{
    sourceTxHash: string;
    destFeeTxHash?: string;
    destTxHash?: string;
    wrappedContractAddress?: string;
    wrappedSymbol?: string;
    wrappedDecimals?: number;
    wrappedLogoUri?: string;
    encryptionDigest: string;
    sourceExplorer?: string;
    destExplorer?: string;
    sponsoredBySystem?: boolean;
    gasStipendTxHash?: string;
    gasStipendAmountFormatted?: string;
    gasStipendSymbol?: string;
    gasStipendExplorer?: string;
    summaryNote?: string;
  } | null>(null);

  const [heroImgFailed, setHeroImgFailed] = useState(false);

  // Close token dropdown on outside click or Escape
  useEffect(() => {
    if (!tokenDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (tokenDropdownRef.current && !tokenDropdownRef.current.contains(e.target as Node)) {
        setTokenDropdownOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTokenDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [tokenDropdownOpen]);

  // Sync default source/destination networks when enabled bridge networks change
  useEffect(() => {
    if (networks.length === 0) {
      setSourceNetId('');
      setDestNetId('');
      return;
    }
    const validSource = networks.some((n) => n.id === sourceNetId) ? sourceNetId : networks[0].id;
    if (validSource !== sourceNetId) {
      setSourceNetId(validSource);
    }
    const validDest =
      networks.some((n) => n.id === destNetId) && destNetId !== validSource
        ? destNetId
        : (networks.find((n) => n.id !== validSource) || networks[0]).id;
    if (validDest !== destNetId) {
      setDestNetId(validDest);
    }
  }, [networks, sourceNetId, destNetId]);

  const sourceNetwork = useMemo(
    () => networks.find((n) => n.id === sourceNetId) || networks[0] || null,
    [networks, sourceNetId]
  );
  const destNetwork = useMemo(
    () => networks.find((n) => n.id === destNetId) || networks[1] || networks[0] || null,
    [networks, destNetId]
  );

  const sourceIsSolana = isSolanaNetworkLike(sourceNetwork);
  const destIsSolana = isSolanaNetworkLike(destNetwork);
  const involvesSolana = sourceIsSolana || destIsSolana;

  // Detect already-trusted Phantom session on mount & listen for account changes
  useEffect(() => {
    const provider = getPhantomSolanaProvider();
    if (!provider) return;
    if (provider.publicKey?.toBase58) {
      setPhantomAddress(provider.publicKey.toBase58());
    }
    const handleAccountChanged = (pk: unknown) => {
      const next = (pk as { toBase58?: () => string } | null)?.toBase58?.() || null;
      setPhantomAddress(next);
    };
    const handleDisconnect = () => setPhantomAddress(null);
    provider.on?.('accountChanged', handleAccountChanged);
    provider.on?.('disconnect', handleDisconnect);
    return () => {
      provider.off?.('accountChanged', handleAccountChanged);
      provider.off?.('disconnect', handleDisconnect);
    };
  }, []);

  // Fetch live SOL balance whenever Phantom is connected
  const refreshPhantomBalance = useCallback(async () => {
    if (!phantomAddress) {
      setPhantomSolBalance('0');
      return;
    }
    const solNet = networks.find((n) => isSolanaNetworkLike(n));
    try {
      const res = await fetch('/api/solana/balance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: solNet?.chainId || 101,
          address: phantomAddress,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { balanceFormatted?: string };
        setPhantomSolBalance(data.balanceFormatted || '0');
      }
    } catch {
      // silent
    }
  }, [phantomAddress, networks]);

  useEffect(() => {
    refreshPhantomBalance();
    if (!phantomAddress) return;

    const timer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshPhantomBalance();
      }
    }, 15000);

    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshPhantomBalance();
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [phantomAddress, refreshPhantomBalance]);

  const handleConnectPhantom = async () => {
    setPhantomError(null);
    setPhantomConnecting(true);
    try {
      const pubkey = await connectPhantomWallet();
      setPhantomAddress(pubkey);
      if (destIsSolana && (!recipient || ethers.isAddress(recipient))) {
        setRecipient(pubkey);
      }
    } catch (err) {
      setPhantomError(
        err instanceof Error ? err.message : 'No se pudo conectar Phantom Wallet.'
      );
    } finally {
      setPhantomConnecting(false);
    }
  };

  const handleDisconnectPhantom = async () => {
    await disconnectPhantomWallet();
    setPhantomAddress(null);
    setPhantomSolBalance('0');
  };

  // Auto-fill recipient cleanly based on destination network type (EVM 0x... vs Solana Base58)
  useEffect(() => {
    if (destIsSolana) {
      if (phantomAddress && (!recipient || ethers.isAddress(recipient))) {
        setRecipient(phantomAddress);
      } else if (recipient && ethers.isAddress(recipient)) {
        setRecipient('');
      }
    } else {
      if (address && (!recipient || isValidSolanaAddressClient(recipient))) {
        setRecipient(address);
      } else if (recipient && isValidSolanaAddressClient(recipient)) {
        setRecipient('');
      }
    }
  }, [address, phantomAddress, destIsSolana, recipient]);

  // Show only balances belonging to networks enabled by Admin for the bridge
  const visibleBalances = useMemo(() => {
    const allowedIds = new Set(networks.map((n) => n.id));
    return balances.filter((b) => allowedIds.has(b.networkId));
  }, [balances, networks]);

  const solanaBridgeNetwork = useMemo(
    () => networks.find((n) => isSolanaNetworkLike(n)) || null,
    [networks]
  );

  const sourceBalance = useMemo(
    () => balances.find((b) => b.chainId === sourceNetwork?.chainId),
    [balances, sourceNetwork]
  );

  const refreshCustodyInfo = useCallback(async () => {
    try {
      const [res, feeRes] = await Promise.all([
        fetch('/api/bridge/custody-info'),
        fetch('/api/bridge/transfer-fee-config'),
      ]);
      if (res.ok) {
        const data = (await res.json()) as {
          custodyAddress: string;
          solanaCustodyAddress?: string;
          wrappedMappings?: WrappedTokenMapping[];
          lockedReserves?: LockedReserveSummary[];
        };
        setCustodyAddress(data.custodyAddress || '');
        setSolanaCustodyAddress(data.solanaCustodyAddress || '');
        setWrappedMappings((data.wrappedMappings || []).filter((m) => m.enabledForBridge !== false));
        setLockedReserves(data.lockedReserves || []);
      }
      if (feeRes.ok) {
        const feeData = (await feeRes.json()) as { config?: BridgeTransferFeeConfig };
        if (feeData.config) {
          setBridgeFeeConfig(feeData.config);
        }
      }
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    refreshCustodyInfo();
  }, [networks, refreshCustodyInfo]);

  // All Admin-enabled bridgeable token options for the selected (sourceNetwork -> destNetwork) route
  const availableTokenOptions = useMemo<BridgeableTokenOption[]>(() => {
    if (!sourceNetwork || !destNetwork || sourceNetwork.chainId === destNetwork.chainId) {
      return [];
    }
    const list: BridgeableTokenOption[] = [];
    for (const m of wrappedMappings) {
      if (m.enabledForBridge === false) continue;

      if (m.originChainId === sourceNetwork.chainId && m.wrappedChainId === destNetwork.chainId) {
        const linkedDestReserve = m.isLinkedExistingPair
          ? lockedReserves.find(
              (r) =>
                r.chainId === m.wrappedChainId &&
                r.tokenAddress.toLowerCase() === m.wrappedContractAddress.toLowerCase()
            ) || null
          : null;
        const logoUri =
          m.logoUri || (m.originAssetKind === 'native' ? getEffectiveChainLogo(sourceNetwork) : '');
        list.push({
          optionId: `${m.id}::origin_to_wrapped`,
          mapping: m,
          direction: 'origin_to_wrapped',
          sourceAssetKind: m.originAssetKind,
          sourceTokenAddress: m.originTokenAddress,
          sourceSymbol: m.originSymbol,
          sourceName: m.originName,
          targetAssetKind: 'erc20',
          targetTokenAddress: m.wrappedContractAddress,
          targetSymbol: m.wrappedSymbol,
          targetName: m.wrappedName,
          decimals: m.originDecimals,
          logoUri,
          fallbackChainId: sourceNetwork.chainId,
          returnReserve: linkedDestReserve,
        });
      }

      if (m.wrappedChainId === sourceNetwork.chainId && m.originChainId === destNetwork.chainId) {
        const reserve =
          lockedReserves.find(
            (r) =>
              r.chainId === m.originChainId &&
              r.tokenAddress.toLowerCase() === m.originTokenAddress.toLowerCase()
          ) || null;
        const logoUri =
          m.logoUri || (m.originAssetKind === 'native' ? getEffectiveChainLogo(destNetwork) : '');
        list.push({
          optionId: `${m.id}::wrapped_to_origin`,
          mapping: m,
          direction: 'wrapped_to_origin',
          sourceAssetKind: 'erc20',
          sourceTokenAddress: m.wrappedContractAddress,
          sourceSymbol: m.wrappedSymbol,
          sourceName: m.wrappedName,
          targetAssetKind: m.originAssetKind,
          targetTokenAddress: m.originTokenAddress,
          targetSymbol: m.originSymbol,
          targetName: m.originName,
          decimals: m.wrappedDecimals ?? m.originDecimals,
          logoUri,
          fallbackChainId: destNetwork.chainId,
          returnReserve: reserve,
        });
      }
    }
    return list;
  }, [sourceNetwork, destNetwork, wrappedMappings, lockedReserves]);

  // Filtered token options inside the Token Selector dropdown (search + category tabs)
  const filteredTokenOptions = useMemo(() => {
    const q = tokenSearchQuery.trim().toLowerCase();
    return availableTokenOptions.filter((opt) => {
      if (!matchesTokenCategory(opt, tokenCategoryFilter)) return false;
      if (!q) return true;
      return (
        opt.sourceSymbol.toLowerCase().includes(q) ||
        opt.sourceName.toLowerCase().includes(q) ||
        opt.targetSymbol.toLowerCase().includes(q) ||
        opt.targetName.toLowerCase().includes(q) ||
        opt.sourceTokenAddress.toLowerCase().includes(q)
      );
    });
  }, [availableTokenOptions, tokenSearchQuery, tokenCategoryFilter]);

  const tokenCategoryCounts = useMemo(
    () => ({
      all: availableTokenOptions.length,
      native: availableTokenOptions.filter((o) => matchesTokenCategory(o, 'native')).length,
      wrapped: availableTokenOptions.filter((o) => matchesTokenCategory(o, 'wrapped')).length,
      popular: availableTokenOptions.filter((o) => matchesTokenCategory(o, 'popular')).length,
    }),
    [availableTokenOptions]
  );

  // Quick route suggestions when current network pair has no enabled tokens,
  // limited strictly to chains enabled by Admin in the bridge
  const otherAvailableRoutes = useMemo(() => {
    const enabledByChainId = new Map(networks.map((n) => [n.chainId, n]));
    const routes: Array<{
      key: string;
      mapping: WrappedTokenMapping;
      originNet: EvmNetwork;
      wrappedNet: EvmNetwork;
      logoUri: string;
    }> = [];
    for (const m of wrappedMappings) {
      if (m.enabledForBridge === false) continue;
      const originNet = enabledByChainId.get(m.originChainId);
      const wrappedNet = enabledByChainId.get(m.wrappedChainId);
      if (originNet && wrappedNet) {
        routes.push({
          key: m.id,
          mapping: m,
          originNet,
          wrappedNet,
          logoUri: m.logoUri || (m.originAssetKind === 'native' ? getEffectiveChainLogo(originNet) : ''),
        });
      }
    }
    return routes;
  }, [networks, wrappedMappings]);

  // Auto-select first valid token option whenever route changes
  useEffect(() => {
    if (availableTokenOptions.length === 0) {
      setSelectedOptionId('');
      setErc20Info(null);
      setTokenError(null);
      return;
    }
    if (!availableTokenOptions.some((opt) => opt.optionId === selectedOptionId)) {
      setSelectedOptionId(availableTokenOptions[0].optionId);
    }
  }, [availableTokenOptions, selectedOptionId]);

  const selectedOption = useMemo(
    () => availableTokenOptions.find((opt) => opt.optionId === selectedOptionId) || null,
    [availableTokenOptions, selectedOptionId]
  );

  // Automatically read on-chain ERC-20 / SPL / Wrapped metadata & live user balance for selected authorized token
  const fetchSelectedTokenBalance = useCallback(
    async (chainId: number, tokenAddr: string) => {
      setLoadingToken(true);
      setTokenError(null);
      const isSolChain = chainId === 101 || chainId === 102 || chainId === 103;
      const effectiveUser = isSolChain ? phantomAddress : address;
      try {
        const res = await fetch('/api/rpc/token-info', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chainId,
            tokenAddress: tokenAddr,
            userAddress: effectiveUser || undefined,
          }),
        });
        const data = (await res.json()) as Erc20TokenInfo & { error?: string };
        if (!res.ok) throw new Error(data.error || 'No se pudo consultar el saldo del token.');
        setErc20Info(data);
      } catch (err) {
        setErc20Info(null);
        setTokenError(err instanceof Error ? err.message : 'Error leyendo saldo del token.');
      } finally {
        setLoadingToken(false);
      }
    },
    [address, phantomAddress]
  );

  useEffect(() => {
    if (!sourceNetwork || !selectedOption) {
      setErc20Info(null);
      setTokenError(null);
      return;
    }
    if (selectedOption.sourceAssetKind === 'erc20') {
      fetchSelectedTokenBalance(sourceNetwork.chainId, selectedOption.sourceTokenAddress);
    } else {
      setErc20Info(null);
      setTokenError(null);
    }
  }, [sourceNetwork, selectedOption, fetchSelectedTokenBalance]);

  // Fetch live gas & block numbers for source and destination networks
  useEffect(() => {
    let active = true;
    if (!sourceNetwork) {
      setSourceGas(null);
      return;
    }
    fetch('/api/rpc/gas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chainId: sourceNetwork.chainId }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) setSourceGas(data as GasSnapshot);
      })
      .catch(() => {
        if (active) setSourceGas(null);
      });
    return () => {
      active = false;
    };
  }, [sourceNetwork]);

  useEffect(() => {
    let active = true;
    if (!destNetwork) {
      setDestGas(null);
      return;
    }
    fetch('/api/rpc/gas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chainId: destNetwork.chainId }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) setDestGas(data as GasSnapshot);
      })
      .catch(() => {
        if (active) setDestGas(null);
      });
    return () => {
      active = false;
    };
  }, [destNetwork]);

  // Live SHA-256 preview of transaction envelope
  useEffect(() => {
    if (!sourceNetwork || !destNetwork || !selectedOption || !amount) {
      setPayloadDigestPreview('');
      return;
    }
    const canonical = JSON.stringify({
      fromChain: sourceNetwork.chainId,
      toChain: destNetwork.chainId,
      direction: selectedOption.direction,
      token: selectedOption.sourceTokenAddress,
      symbol: selectedOption.sourceSymbol,
      amount,
      recipient,
    });
    computeSha256Hex(canonical).then(setPayloadDigestPreview).catch(() => {});
  }, [sourceNetwork, destNetwork, selectedOption, amount, recipient]);

  const handleSwapChains = () => {
    if (!sourceNetId || !destNetId) return;
    const nextOptionId = selectedOption
      ? `${selectedOption.mapping.id}::${
          selectedOption.direction === 'origin_to_wrapped'
            ? 'wrapped_to_origin'
            : 'origin_to_wrapped'
        }`
      : '';
    setSourceNetId(destNetId);
    setDestNetId(sourceNetId);
    if (nextOptionId) {
      setSelectedOptionId(nextOptionId);
    }
    setTokenSearchQuery('');
    setTokenCategoryFilter('all');
    setTokenDropdownOpen(false);
    setExecError(null);
  };

  // Real-time Bridge Transfer Fee Breakdown Preview (Fixed vs %, Source/Destination/Both, Included vs Separate Tx)
  const bridgeFeePreview = useMemo(() => {
    const decimals = selectedOption?.decimals ?? 18;
    let amountUnits = 0n;
    try {
      if (amount && Number(amount) > 0) {
        amountUnits = ethers.parseUnits(amount, decimals);
      }
    } catch {
      amountUnits = 0n;
    }

    const computePart = (rawVal: string): bigint => {
      const num = Number(rawVal);
      if (!Number.isFinite(num) || num <= 0) return 0n;
      if (bridgeFeeConfig?.valueMode === 'percentage') {
        if (amountUnits <= 0n) return 0n;
        const scaledPct = BigInt(Math.round(Math.min(num, 99.99) * 10000));
        return (amountUnits * scaledPct) / 1_000_000n;
      }
      try {
        return ethers.parseUnits(rawVal, decimals);
      } catch {
        return 0n;
      }
    };

    const chargeSource =
      Boolean(bridgeFeeConfig?.enabled) &&
      (bridgeFeeConfig?.chargeTarget === 'source' || bridgeFeeConfig?.chargeTarget === 'both');
    const chargeDest =
      Boolean(bridgeFeeConfig?.enabled) &&
      (bridgeFeeConfig?.chargeTarget === 'destination' || bridgeFeeConfig?.chargeTarget === 'both');

    const sourceFeeRaw = chargeSource ? computePart(bridgeFeeConfig?.sourceFeeValue || '0') : 0n;
    const destFeeRaw = chargeDest ? computePart(bridgeFeeConfig?.destinationFeeValue || '0') : 0n;
    const totalFeeRaw = sourceFeeRaw + destFeeRaw;

    const sourceFeeActive =
      Boolean(bridgeFeeConfig?.enabled) &&
      chargeSource &&
      Number(bridgeFeeConfig?.sourceFeeValue || '0') > 0;
    const destFeeActive =
      Boolean(bridgeFeeConfig?.enabled) &&
      chargeDest &&
      Number(bridgeFeeConfig?.destinationFeeValue || '0') > 0;
    const feeActive = sourceFeeActive || destFeeActive;

    const collectionMode = bridgeFeeConfig?.collectionMode || 'included_in_tx';
    const includedDeductionRaw =
      feeActive && collectionMode === 'included_in_tx' ? totalFeeRaw : 0n;
    const netDeliveredRaw =
      amountUnits > includedDeductionRaw ? amountUnits - includedDeductionRaw : 0n;

    const sourceFeeRecipient = sourceIsSolana
      ? bridgeFeeConfig?.solanaFeeRecipientAddress || solanaCustodyAddress
      : bridgeFeeConfig?.evmFeeRecipientAddress || custodyAddress;
    const destFeeRecipient = destIsSolana
      ? bridgeFeeConfig?.solanaFeeRecipientAddress || solanaCustodyAddress
      : bridgeFeeConfig?.evmFeeRecipientAddress || custodyAddress;

    const amountCoversFee = !feeActive
      ? true
      : collectionMode === 'included_in_tx'
        ? amountUnits > totalFeeRaw
        : amountUnits > 0n;

    return {
      config: bridgeFeeConfig,
      feeActive,
      sourceFeeActive,
      destFeeActive,
      sourceFeeRaw,
      destFeeRaw,
      totalFeeRaw,
      includedDeductionRaw,
      netDeliveredRaw,
      sourceFeeFormatted: ethers.formatUnits(sourceFeeRaw, decimals),
      destFeeFormatted: ethers.formatUnits(destFeeRaw, decimals),
      totalFeeFormatted: ethers.formatUnits(totalFeeRaw, decimals),
      netDeliveredFormatted: ethers.formatUnits(netDeliveredRaw, decimals),
      sourceFeeRecipient,
      destFeeRecipient,
      collectionMode,
      amountCoversFee,
    };
  }, [
    bridgeFeeConfig,
    selectedOption,
    amount,
    sourceIsSolana,
    destIsSolana,
    custodyAddress,
    solanaCustodyAddress,
  ]);

  // Real-time pre-flight security validation checks
  const preflightChecks = useMemo(() => {
    const checks: Array<{ label: string; ok: boolean; detail: string }> = [];
    const needsMetaMask = !sourceIsSolana || (involvesSolana && solanaFeeWalletMode === 'metamask');
    const needsPhantom = sourceIsSolana || (involvesSolana && solanaFeeWalletMode === 'phantom');

    if (needsMetaMask) {
      checks.push({
        label: 'Billetera MetaMask / EVM conectada',
        ok: Boolean(address),
        detail: address
          ? `${address.slice(0, 8)}...${address.slice(-6)}`
          : 'Requiere conexión MetaMask / EIP-1193',
      });
    }

    if (needsPhantom) {
      checks.push({
        label: 'Billetera Phantom (Solana) conectada',
        ok: Boolean(phantomAddress),
        detail: phantomAddress
          ? `${phantomAddress.slice(0, 6)}...${phantomAddress.slice(-6)} · ${Number(phantomSolBalance).toFixed(5)} SOL`
          : 'Conecta Phantom Wallet para firmar en Solana',
      });
    }

    checks.push({
      label: 'Redes origen y destino habilitadas',
      ok: Boolean(sourceNetwork && destNetwork && sourceNetwork.chainId !== destNetwork.chainId),
      detail:
        sourceNetwork && destNetwork
          ? sourceNetwork.chainId === destNetwork.chainId
            ? 'Selecciona dos cadenas distintas'
            : `${sourceNetwork.shortName} (${sourceNetwork.chainId}) → ${destNetwork.shortName} (${destNetwork.chainId})`
          : 'El administrador debe habilitar al menos 2 redes en el puente',
    });

    checks.push({
      label: 'Token autorizado en lista del puente',
      ok: Boolean(selectedOption),
      detail: selectedOption
        ? `${selectedOption.sourceSymbol} → ${selectedOption.targetSymbol} (habilitado por administrador)`
        : 'No hay tokens autorizados seleccionados para esta ruta',
    });

    const recipientValid = destIsSolana
      ? isValidSolanaAddressClient(recipient)
      : Boolean(recipient && ethers.isAddress(recipient));
    checks.push({
      label: destIsSolana ? 'Dirección destinataria Solana (Base58)' : 'Checksum dirección destinataria',
      ok: recipientValid,
      detail: recipientValid
        ? destIsSolana
          ? 'Formato Base58 Solana válido'
          : 'Formato EIP-55 válido'
        : destIsSolana
          ? 'Ingresa una dirección Solana válida (Base58)'
          : 'Ingresa una dirección EVM válida (0x...)',
    });

    const parsedNum = Number(amount);
    const availableBal = selectedOption
      ? selectedOption.sourceAssetKind === 'native'
        ? sourceIsSolana
          ? Number(phantomSolBalance || '0')
          : Number(sourceBalance?.balanceFormatted || '0')
        : Number(erc20Info?.userBalanceFormatted || '0')
      : 0;
    const enoughBal = Boolean(selectedOption) && parsedNum > 0 && parsedNum <= availableBal;

    checks.push({
      label: 'Saldo real verificado en cadena origen',
      ok: enoughBal,
      detail: !selectedOption
        ? 'Selecciona un token habilitado'
        : parsedNum > 0
          ? enoughBal
            ? `Disponible: ${availableBal.toFixed(6)} ${selectedOption.sourceSymbol}`
            : `Saldo insuficiente (${availableBal.toFixed(6)} ${selectedOption.sourceSymbol} disponibles)`
          : 'Ingresa un monto mayor a 0',
    });

    if (selectedOption?.direction === 'wrapped_to_origin') {
      const availLocked = Number(selectedOption.returnReserve?.availableLockedFormatted || '0');
      checks.push({
        label: `Fondos bloqueados en ${destNetwork?.shortName || 'destino'}`,
        ok: parsedNum > 0 ? availLocked >= parsedNum : availLocked > 0,
        detail: selectedOption.returnReserve
          ? `Disponible en bóveda: ${availLocked.toFixed(6)} ${selectedOption.returnReserve.symbol}`
          : `Se liberará ${selectedOption.targetSymbol} desde los fondos bloqueados en destino`,
      });
    } else if (selectedOption?.direction === 'origin_to_wrapped') {
      checks.push({
        label: 'Prioridad desde reserva bloqueada en destino',
        ok: true,
        detail: `Si hay ${selectedOption.targetSymbol} bloqueado en ${destNetwork?.shortName}, se enviará desde esos fondos; si no, se entrega 1:1`,
      });
    }

    checks.push({
      label: 'Tarifas de red (Fee) asumidas por el usuario',
      ok: true,
      detail: involvesSolana
        ? `Pago de fee configurado vía ${solanaFeeWalletMode === 'phantom' ? 'Phantom Wallet (SOL)' : 'MetaMask (EVM)'}`
        : `Pagas el gas en ${sourceNetwork?.shortName || 'origen'} al enviar y en ${destNetwork?.shortName || 'destino'} al recibir`,
    });

    if (bridgeFeePreview.feeActive && selectedOption) {
      const targetDesc =
        bridgeFeePreview.config?.chargeTarget === 'source'
          ? `cadena que envía (${sourceNetwork?.shortName})`
          : bridgeFeePreview.config?.chargeTarget === 'destination'
            ? `cadena que recibe (${destNetwork?.shortName})`
            : `ambas cadenas (${sourceNetwork?.shortName} y ${destNetwork?.shortName})`;
      const modeDesc =
        bridgeFeePreview.collectionMode === 'included_in_tx'
          ? 'incluido junto con la transacción (sin doble gasto)'
          : 'pago previo separado obligatorio';
      checks.push({
        label: 'Fee de transferencia entre cadenas (Bridge)',
        ok: bridgeFeePreview.amountCoversFee,
        detail: bridgeFeePreview.amountCoversFee
          ? `Fee total: ${Number(bridgeFeePreview.totalFeeFormatted).toFixed(6)} ${selectedOption.sourceSymbol} (${targetDesc} · ${modeDesc})`
          : `El monto ingresado debe ser mayor al fee del puente (${Number(bridgeFeePreview.totalFeeFormatted).toFixed(6)} ${selectedOption.sourceSymbol})`,
      });
    }

    checks.push({
      label: 'Cifrado de transacción AES-256-GCM',
      ok: true,
      detail: 'Canal ECDH P-256 + SHA-256 activo',
    });

    return checks;
  }, [
    address,
    phantomAddress,
    phantomSolBalance,
    sourceIsSolana,
    destIsSolana,
    involvesSolana,
    solanaFeeWalletMode,
    sourceNetwork,
    destNetwork,
    selectedOption,
    recipient,
    amount,
    sourceBalance,
    erc20Info,
    bridgeFeePreview,
  ]);

  const recipientIsValid = destIsSolana
    ? isValidSolanaAddressClient(recipient)
    : Boolean(recipient && ethers.isAddress(recipient));

  const requiredWalletsConnected = involvesSolana
    ? (sourceIsSolana ? Boolean(phantomAddress) : Boolean(address)) &&
      (solanaFeeWalletMode === 'phantom' ? Boolean(phantomAddress) : Boolean(address))
    : Boolean(address);

  const canExecute =
    requiredWalletsConnected &&
    Boolean(custodyAddress && ethers.isAddress(custodyAddress)) &&
    (!involvesSolana || Boolean(solanaCustodyAddress && isValidSolanaAddressClient(solanaCustodyAddress))) &&
    Boolean(sourceNetwork) &&
    Boolean(destNetwork) &&
    sourceNetwork?.chainId !== destNetwork?.chainId &&
    Boolean(selectedOption) &&
    recipientIsValid &&
    Number(amount) > 0 &&
    bridgeFeePreview.amountCoversFee &&
    (selectedOption?.sourceAssetKind === 'native' || Boolean(erc20Info)) &&
    !executing;

  const handleExecuteBridge = async () => {
    if (!canExecute || !sourceNetwork || !destNetwork || !custodyAddress || !selectedOption) {
      return;
    }
    setExecError(null);
    setTxResult(null);
    setExecuting(true);

    try {
      const decimals = selectedOption.decimals;
      const symbol = selectedOption.sourceSymbol;
      const tokenName = selectedOption.sourceName;
      const amountUnits = ethers.parseUnits(amount, decimals);

      if (
        bridgeFeePreview.feeActive &&
        bridgeFeePreview.collectionMode === 'included_in_tx' &&
        amountUnits <= bridgeFeePreview.includedDeductionRaw
      ) {
        throw new Error(
          `El monto a transferir (${amount} ${symbol}) debe ser mayor que el fee de transferencia del puente (${bridgeFeePreview.totalFeeFormatted} ${symbol}).`
        );
      }

      let sourceBridgeFeeTxHash: string | undefined;
      let destBridgeFeeTxHash: string | undefined;
      let destBridgeFeeChainId: number | undefined;

      // Helper to execute mandatory separate prior fee payment on the source chain before locking/bridging
      const executeMandatorySeparateBridgeFees = async () => {
        if (!bridgeFeePreview.feeActive || bridgeFeePreview.collectionMode !== 'separate_prior_tx') {
          return;
        }

        const paySeparateFeePartOnSource = async (
          feeRaw: bigint,
          feeLabel: string
        ): Promise<string> => {
          const feeFormatted = ethers.formatUnits(feeRaw, decimals);
          if (sourceIsSolana) {
            if (!phantomAddress) {
              throw new Error(
                'Conecta Phantom Wallet para pagar el fee de transferencia del puente antes de ejecutar la operación.'
              );
            }
            const solRecipient = bridgeFeePreview.sourceFeeRecipient;
            if (!solRecipient || !isValidSolanaAddressClient(solRecipient)) {
              throw new Error(
                'El administrador no ha configurado una dirección receptora Solana válida para el fee del puente.'
              );
            }
            setStepLabel(
              `0/4 · Pago obligatorio de ${feeLabel} (${Number(feeFormatted).toFixed(6)} ${symbol}) hacia ${solRecipient.slice(0, 6)}...`
            );
            return await executeSolanaTransferWithPhantom({
              chainId: sourceNetwork.chainId,
              fromAddress: phantomAddress,
              toAddress: solRecipient,
              assetKind: selectedOption.sourceAssetKind,
              mintAddress:
                selectedOption.sourceAssetKind === 'erc20'
                  ? selectedOption.sourceTokenAddress
                  : undefined,
              amountRaw: feeRaw.toString(),
            });
          } else {
            const evmRecipient = bridgeFeePreview.sourceFeeRecipient;
            if (!evmRecipient || !ethers.isAddress(evmRecipient)) {
              throw new Error(
                'El administrador no ha configurado una dirección receptora EVM válida para el fee del puente.'
              );
            }
            if (walletChainId !== sourceNetwork.chainId) {
              await switchOrAddNetwork(sourceNetwork);
            }
            const { browserProvider: feeProv, signer: feeSig } =
              await getBrowserProviderAndSigner();
            const feePayer = await feeSig.getAddress();
            const targetFeeAddr = ethers.getAddress(evmRecipient);

            setStepLabel(
              `0/5 · Pago obligatorio de ${feeLabel} (${Number(feeFormatted).toFixed(6)} ${symbol}) hacia ${targetFeeAddr.slice(0, 8)}...`
            );

            if (selectedOption.sourceAssetKind === 'native') {
              const liveBal = await getLiveNativeBalanceSafe(
                feeProv,
                feePayer,
                sourceNetwork.chainId
              );
              if (liveBal < amountUnits + feeRaw) {
                throw new Error(
                  `Saldo insuficiente en ${sourceNetwork.shortName} para cubrir el monto (${amount} ${symbol}) más el ${feeLabel} (${feeFormatted} ${symbol}).`
                );
              }
              const tx = await feeSig.sendTransaction({
                to: targetFeeAddr,
                value: feeRaw,
              });
              const receipt = await waitForBrowserTxSafe(
                feeProv,
                tx.hash,
                sourceNetwork.chainId
              );
              if (receipt.status !== 1) {
                throw new Error(
                  `El pago de ${feeLabel} fue revertido on-chain. La transferencia del puente no se ejecutó.`
                );
              }
              return receipt.hash;
            } else {
              const tokenContract = new ethers.Contract(
                selectedOption.sourceTokenAddress,
                ERC20_TRANSFER_ABI,
                feeSig
              );
              const liveTokenBal = await getLiveErc20BalanceSafe(
                tokenContract,
                feePayer,
                sourceNetwork.chainId,
                selectedOption.sourceTokenAddress
              );
              if (liveTokenBal < amountUnits + feeRaw) {
                throw new Error(
                  `Saldo insuficiente de ${symbol} para cubrir el monto (${amount} ${symbol}) más el ${feeLabel} (${feeFormatted} ${symbol}).`
                );
              }
              const tx = (await tokenContract.transfer(
                targetFeeAddr,
                feeRaw
              )) as ethers.ContractTransactionResponse;
              const receipt = await waitForBrowserTxSafe(
                feeProv,
                tx.hash,
                sourceNetwork.chainId
              );
              if (receipt.status !== 1) {
                throw new Error(
                  `El pago ERC-20 de ${feeLabel} fue revertido on-chain. La transferencia del puente no se ejecutó.`
                );
              }
              return receipt.hash;
            }
          }
        };

        if (bridgeFeePreview.sourceFeeActive && bridgeFeePreview.sourceFeeRaw > 0n) {
          sourceBridgeFeeTxHash = await paySeparateFeePartOnSource(
            bridgeFeePreview.sourceFeeRaw,
            `fee de puente (${sourceNetwork.shortName})`
          );
        }
        if (bridgeFeePreview.destFeeActive && bridgeFeePreview.destFeeRaw > 0n) {
          destBridgeFeeTxHash = await paySeparateFeePartOnSource(
            bridgeFeePreview.destFeeRaw,
            `fee de puente (${destNetwork.shortName})`
          );
          destBridgeFeeChainId = sourceNetwork.chainId;
        }
      };

      // If Admin configured separate_prior_tx mode, enforce paying the fee BEFORE executing the bridge transfer
      await executeMandatorySeparateBridgeFees();

      /* ======================================================================
       * BIDIRECTIONAL SOLANA <-> EVM BRIDGE (Phantom OR MetaMask Fee Payment)
       * ====================================================================== */
      if (involvesSolana) {
        if (!solanaCustodyAddress) {
          throw new Error('La bóveda permanente de Solana aún no está disponible.');
        }

        const internalEvmWallet = ethers.getAddress(custodyAddress);
        const targetRecipient = destIsSolana ? recipient.trim() : ethers.getAddress(recipient);
        let sourceTxHash = '';
        let senderIdentifier = '';

        // 1. Source chain real lock / return
        if (sourceIsSolana) {
          if (!phantomAddress) {
            throw new Error('Conecta Phantom Wallet para enviar fondos reales desde Solana.');
          }
          senderIdentifier = phantomAddress;
          setStepLabel(
            `1/4 · Transfiriendo ${amount} ${symbol} en Solana hacia la bóveda del puente (Phantom)...`
          );
          sourceTxHash = await executeSolanaTransferWithPhantom({
            chainId: sourceNetwork.chainId,
            fromAddress: phantomAddress,
            toAddress: solanaCustodyAddress,
            assetKind: selectedOption.sourceAssetKind,
            mintAddress:
              selectedOption.sourceAssetKind === 'erc20'
                ? selectedOption.sourceTokenAddress
                : undefined,
            amountRaw: amountUnits.toString(),
          });
        } else {
          if (!address) {
            throw new Error('Conecta MetaMask / tu wallet EVM para bloquear el activo origen.');
          }
          setStepLabel(`1/4 · Cambiando MetaMask a ${sourceNetwork.name}...`);
          if (walletChainId !== sourceNetwork.chainId) {
            await switchOrAddNetwork(sourceNetwork);
          }
          const { browserProvider: sourceProvider, signer: sourceSigner } =
            await getBrowserProviderAndSigner();
          const senderAddr = await sourceSigner.getAddress();
          senderIdentifier = senderAddr;

          if (selectedOption.sourceAssetKind === 'native') {
            const liveNativeBalance = await getLiveNativeBalanceSafe(
              sourceProvider,
              senderAddr,
              sourceNetwork.chainId
            );
            if (liveNativeBalance < amountUnits) {
              throw new Error(
                `Saldo real insuficiente en ${sourceNetwork.shortName}. Disponible: ${ethers.formatUnits(liveNativeBalance, decimals)} ${symbol}.`
              );
            }
            setStepLabel(
              `1/4 · Bloqueando ${amount} ${symbol} en ${sourceNetwork.shortName} hacia la wallet del puente...`
            );
            const tx = await sourceSigner.sendTransaction({
              to: internalEvmWallet,
              value: amountUnits,
            });
            const receipt = await waitForBrowserTxSafe(
              sourceProvider,
              tx.hash,
              sourceNetwork.chainId
            );
            if (receipt.status !== 1) {
              throw new Error('La transacción de bloqueo EVM fue revertida.');
            }
            sourceTxHash = receipt.hash;
          } else {
            const tokenContract = new ethers.Contract(
              selectedOption.sourceTokenAddress,
              selectedOption.direction === 'wrapped_to_origin'
                ? WRAPPED_BRIDGE_ABI
                : ERC20_TRANSFER_ABI,
              sourceSigner
            );
            const liveTokenBal = await getLiveErc20BalanceSafe(
              tokenContract,
              senderAddr,
              sourceNetwork.chainId,
              selectedOption.sourceTokenAddress
            );
            if (liveTokenBal < amountUnits) {
              throw new Error(
                `Saldo real insuficiente de ${symbol}. Disponible: ${ethers.formatUnits(liveTokenBal, decimals)} ${symbol}.`
              );
            }
            setStepLabel(
              `1/4 · Transfiriendo ${amount} ${symbol} en ${sourceNetwork.shortName} hacia la wallet del puente...`
            );
            const tx = (await tokenContract.transfer(
              internalEvmWallet,
              amountUnits
            )) as ethers.ContractTransactionResponse;
            const receipt = await waitForBrowserTxSafe(
              sourceProvider,
              tx.hash,
              sourceNetwork.chainId
            );
            if (receipt.status !== 1) {
              throw new Error('La transferencia del token ERC-20 fue revertida.');
            }
            sourceTxHash = receipt.hash;
          }
        }

        // 2. Estimate destination fee (check if destination network fee is sponsored by system custody wallet)
        setStepLabel(
          `2/4 · Calculando tarifa real de red en ${destNetwork.name}...`
        );
        const feeRes = await fetch('/api/solana/estimate-bridge-fee', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceChainId: sourceNetwork.chainId,
            destinationChainId: destNetwork.chainId,
            feeWalletMode: solanaFeeWalletMode,
            destinationAssetKind: selectedOption.targetAssetKind,
            destinationTokenAddress: selectedOption.targetTokenAddress,
            recipient: targetRecipient,
            amountRaw: amountUnits.toString(),
          }),
        });
        const feeQuote = (await feeRes.json()) as {
          feePayMethod: 'solana' | 'evm';
          feeChainId: number;
          feeChainName: string;
          feeSymbol: string;
          feeDecimals: number;
          feeAmountRaw: string;
          feeAmountFormatted: string;
          feeRecipient: string;
          sponsoredBySystem?: boolean;
          stipendEligible?: boolean;
          fallbackReason?: string;
          error?: string;
        };
        if (!feeRes.ok) {
          throw new Error(feeQuote.error || 'No se pudo calcular la tarifa real de red.');
        }

        let feeTxHash: string | undefined;
        if (feeQuote.sponsoredBySystem) {
          setStepLabel(
            `2/4 · Fee de entrega en ${destNetwork.name} cubierto por la wallet del sistema${feeQuote.stipendEligible ? ' (+100% gas inicial único)' : ''}...`
          );
        } else if (feeQuote.feePayMethod === 'solana') {
          if (!phantomAddress) {
            throw new Error(
              'Conecta Phantom Wallet para cubrir el fee de red en SOL o selecciona MetaMask.'
            );
          }
          setStepLabel(
            `2/4 · Confirma en Phantom el pago del fee (${Number(feeQuote.feeAmountFormatted).toFixed(6)} ${feeQuote.feeSymbol})...`
          );
          feeTxHash = await executeSolanaTransferWithPhantom({
            chainId: feeQuote.feeChainId,
            fromAddress: phantomAddress,
            toAddress: feeQuote.feeRecipient,
            assetKind: 'native',
            amountRaw: feeQuote.feeAmountRaw,
          });
        } else {
          if (!address) {
            throw new Error(
              'Conecta MetaMask para cubrir el fee de red EVM o selecciona Phantom Wallet.'
            );
          }
          const feeNetObj = networks.find((n) => n.chainId === feeQuote.feeChainId);
          if (feeNetObj) {
            setStepLabel(
              `2/4 · Cambiando MetaMask a ${feeNetObj.name} para pagar el fee (${Number(feeQuote.feeAmountFormatted).toFixed(6)} ${feeQuote.feeSymbol})...`
            );
            await switchOrAddNetwork(feeNetObj);
          }
          const { browserProvider: feeProvider, signer: feeSigner } =
            await getBrowserProviderAndSigner();
          const feeSender = await feeSigner.getAddress();
          const requiredFeeWei = BigInt(feeQuote.feeAmountRaw);
          const liveFeeBal = await getLiveNativeBalanceSafe(
            feeProvider,
            feeSender,
            feeQuote.feeChainId
          );
          if (liveFeeBal < requiredFeeWei) {
            throw new Error(
              `Saldo insuficiente en ${feeQuote.feeChainName} para cubrir el fee (${Number(feeQuote.feeAmountFormatted).toFixed(6)} ${feeQuote.feeSymbol}).`
            );
          }
          setStepLabel(
            `2/4 · Confirma en MetaMask el pago del fee (${Number(feeQuote.feeAmountFormatted).toFixed(6)} ${feeQuote.feeSymbol})...`
          );
          const feeTx = await feeSigner.sendTransaction({
            to: ethers.getAddress(feeQuote.feeRecipient),
            value: requiredFeeWei,
          });
          const feeReceipt = await waitForBrowserTxSafe(
            feeProvider,
            feeTx.hash,
            feeQuote.feeChainId
          );
          if (feeReceipt.status !== 1) {
            throw new Error('El pago de la tarifa de red desde MetaMask fue revertido.');
          }
          feeTxHash = feeReceipt.hash;
        }

        // 3. Execute verified encrypted Solana <-> EVM delivery on backend
        setStepLabel(
          `3/4 · Entregando ${bridgeFeePreview.feeActive && bridgeFeePreview.collectionMode === 'included_in_tx' ? bridgeFeePreview.netDeliveredFormatted : amount} ${selectedOption.targetSymbol} en ${destNetwork.name}...`
        );
        const solSwapResp = await encryptedPost<{
          ok: boolean;
          direction: 'origin_to_wrapped' | 'wrapped_to_origin';
          fromLockedSupply?: boolean;
          destinationTxHash: string;
          wrappedContractAddress?: string;
          netDeliveredFormatted?: string;
          platformFeeDeductedFormatted?: string;
          sponsoredBySystem?: boolean;
          actualFeeSpentFormatted?: string;
          nativeSymbol?: string;
          gasStipend?: {
            sent: boolean;
            txHash?: string;
            amountFormatted?: string;
            symbol?: string;
            explorerUrl?: string;
          };
          explorerUrl?: string;
        }>('/api/bridge/solana-swap', {
          direction: selectedOption.direction,
          sourceChainId: sourceNetwork.chainId,
          destinationChainId: destNetwork.chainId,
          sourceTxHash,
          feeWalletMode: solanaFeeWalletMode,
          feeTxHash,
          feeChainId: feeQuote.feeChainId,
          sourceBridgeFeeTxHash,
          destBridgeFeeTxHash,
          destBridgeFeeChainId,
          sourceAssetKind: selectedOption.sourceAssetKind,
          sourceTokenAddress: selectedOption.sourceTokenAddress,
          destinationAssetKind: selectedOption.targetAssetKind,
          destinationTokenAddress: selectedOption.targetTokenAddress,
          symbol,
          name: tokenName,
          decimals,
          recipient: targetRecipient,
          amountRaw: amountUnits.toString(),
          userAddress: senderIdentifier,
        });

        setStepLabel('4/4 · Cifrando y guardando comprobante AES-256-GCM...');
        const ledgerResp = await encryptedPost<{ record: { encryptionDigest: string } }>(
          '/api/ledger',
          {
            walletAddress: address || phantomAddress || senderIdentifier,
            type: 'bridge',
            title: `Puente Solana (${symbol} → ${selectedOption.targetSymbol})`,
            sourceChainId: sourceNetwork.chainId,
            sourceChainName: sourceNetwork.name,
            destinationChainId: destNetwork.chainId,
            destinationChainName: destNetwork.name,
            txHash: sourceTxHash,
            destinationTxHash: solSwapResp.destinationTxHash,
            contractAddress: solSwapResp.wrappedContractAddress,
            amount: solSwapResp.netDeliveredFormatted || amount,
            symbol: selectedOption.targetSymbol,
            explorerUrl: sourceNetwork.explorerUrl
              ? `${sourceNetwork.explorerUrl}/tx/${sourceTxHash}`
              : undefined,
            destinationExplorerUrl: solSwapResp.explorerUrl,
          }
        );

        const solStipendNote = solSwapResp.gasStipend?.sent
          ? ` Además se enviaron ${Number(solSwapResp.gasStipend.amountFormatted || '0').toFixed(6)} ${solSwapResp.gasStipend.symbol} (100% del fee gastado, bono único por dirección) a ${targetRecipient}.`
          : '';
        const solPlatformFeeNote = solSwapResp.platformFeeDeductedFormatted
          ? ` (Fee de transferencia del puente descontado en la misma operación: ${solSwapResp.platformFeeDeductedFormatted} ${selectedOption.targetSymbol}).`
          : '';

        setTxResult({
          sourceTxHash,
          destFeeTxHash: feeTxHash,
          destTxHash: solSwapResp.destinationTxHash,
          wrappedContractAddress:
            !destIsSolana ? solSwapResp.wrappedContractAddress : undefined,
          wrappedSymbol: !destIsSolana ? selectedOption.targetSymbol : undefined,
          wrappedDecimals: decimals,
          wrappedLogoUri: selectedOption.logoUri,
          encryptionDigest: ledgerResp.record.encryptionDigest,
          sourceExplorer: sourceNetwork.explorerUrl
            ? `${sourceNetwork.explorerUrl}/tx/${sourceTxHash}`
            : undefined,
          destExplorer: solSwapResp.explorerUrl,
          sponsoredBySystem: Boolean(solSwapResp.sponsoredBySystem),
          gasStipendTxHash: solSwapResp.gasStipend?.txHash,
          gasStipendAmountFormatted: solSwapResp.gasStipend?.amountFormatted,
          gasStipendSymbol: solSwapResp.gasStipend?.symbol,
          gasStipendExplorer: solSwapResp.gasStipend?.explorerUrl,
          summaryNote: solSwapResp.sponsoredBySystem
            ? `Operación Solana completada: ${solSwapResp.netDeliveredFormatted || amount} ${selectedOption.targetSymbol} enviados en ${destNetwork.name}${solSwapResp.fromLockedSupply ? ' desde fondos bloqueados' : ''}. Fee de entrega en destino cubierto por la wallet del sistema.${solPlatformFeeNote}${solStipendNote}`
            : `Operación Solana completada: ${solSwapResp.netDeliveredFormatted || amount} ${selectedOption.targetSymbol} enviados en ${destNetwork.name}${solSwapResp.fromLockedSupply ? ' desde fondos bloqueados' : ''}. Tarifa de red cubierta por el usuario usando ${solanaFeeWalletMode === 'phantom' ? 'Phantom Wallet (SOL)' : `MetaMask (${feeQuote.feeSymbol})`}.${solPlatformFeeNote}`,
        });

        await refreshCustodyInfo();
        await refreshPhantomBalance();
        onRefreshBalances();
        onRefreshLedger();
        if (selectedOption.sourceAssetKind === 'erc20') {
          await fetchSelectedTokenBalance(sourceNetwork.chainId, selectedOption.sourceTokenAddress);
        }
        return;
      }

      if (!address) {
        return;
      }

      const targetRecipient = ethers.getAddress(recipient);
      const internalLockWallet = ethers.getAddress(custodyAddress);

      // Step 1: Switch wallet to Source Chain
      setStepLabel(`1/5 · Cambiando billetera a ${sourceNetwork.name}...`);
      if (walletChainId !== sourceNetwork.chainId) {
        await switchOrAddNetwork(sourceNetwork);
      }
      const { browserProvider: sourceProvider, signer: sourceSigner } =
        await getBrowserProviderAndSigner();
      const senderAddr = await sourceSigner.getAddress();

      /* ======================================================================
       * DIRECTION A: WRAPPED (Chain B) -> REAL LOCKED ORIGINAL (Chain A)
       * ====================================================================== */
      if (selectedOption.direction === 'wrapped_to_origin') {
        setStepLabel(
          `2/5 · Retornando ${amount} ${symbol} en ${sourceNetwork.shortName} (fee de red origen a cargo del usuario)...`
        );
        const wrappedContract = new ethers.Contract(
          selectedOption.sourceTokenAddress,
          WRAPPED_BRIDGE_ABI,
          sourceSigner
        );
        const liveWrappedBal = await getLiveErc20BalanceSafe(
          wrappedContract,
          senderAddr,
          sourceNetwork.chainId,
          selectedOption.sourceTokenAddress
        );
        if (liveWrappedBal < amountUnits) {
          throw new Error(
            `Saldo real insuficiente de ${symbol}. Disponible: ${ethers.formatUnits(liveWrappedBal, decimals)} ${symbol}.`
          );
        }

        let returnTx: ethers.ContractTransactionResponse;
        if (selectedOption.mapping.isLinkedExistingPair) {
          returnTx = (await wrappedContract.transfer(
            internalLockWallet,
            amountUnits
          )) as ethers.ContractTransactionResponse;
        } else {
          try {
            returnTx = (await wrappedContract.burnForUnwrap(
              amountUnits,
              targetRecipient
            )) as ethers.ContractTransactionResponse;
          } catch (burnErr) {
            const code = (burnErr as { code?: string | number })?.code;
            if (code === 'ACTION_REJECTED' || code === 4001) {
              throw burnErr;
            }
            returnTx = (await wrappedContract.transfer(
              internalLockWallet,
              amountUnits
            )) as ethers.ContractTransactionResponse;
          }
        }

        setStepLabel(`2/5 · Confirmando retorno de ${symbol} on-chain en ${sourceNetwork.shortName}...`);
        const returnReceipt = await waitForBrowserTxSafe(
          sourceProvider,
          returnTx.hash,
          sourceNetwork.chainId
        );
        if (returnReceipt.status !== 1) {
          throw new Error('La transacción de retorno del token Wrapped fue revertida.');
        }
        const sourceTxHash = returnReceipt.hash;

        // Step 3: Estimate real destination network gas fee — check if system wallet sponsors destination fee
        setStepLabel(`3/5 · Calculando tarifa real de red en ${destNetwork.name}...`);
        const feeRes = await fetch('/api/bridge/estimate-dest-fee', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            destinationChainId: destNetwork.chainId,
            operation:
              selectedOption.targetAssetKind === 'native' ? 'release_native' : 'release_erc20',
            tokenAddress:
              selectedOption.targetAssetKind === 'erc20'
                ? selectedOption.targetTokenAddress
                : undefined,
            recipient: targetRecipient,
            amountRaw: amountUnits.toString(),
          }),
        });
        const feeQuote = (await feeRes.json()) as {
          nativeSymbol: string;
          nativeDecimals: number;
          estimatedFeeWei: string;
          estimatedFeeFormatted: string;
          sponsoredBySystem?: boolean;
          stipendEligible?: boolean;
          fallbackReason?: string;
          error?: string;
        };
        if (!feeRes.ok) {
          throw new Error(feeQuote.error || 'No se pudo calcular la tarifa de red en destino.');
        }

        const requiredFeeWei = BigInt(feeQuote.estimatedFeeWei);
        let destFeeTxHash: string | undefined;
        let feePaymentMode: 'user_paid_dest_tx' | 'deduct_from_native_release' =
          'user_paid_dest_tx';

        if (feeQuote.sponsoredBySystem) {
          setStepLabel(
            `3/5 · Fee de entrega en ${destNetwork.name} cubierto por la wallet del sistema${feeQuote.stipendEligible ? ' (+100% gas inicial único)' : ''}...`
          );
        } else {
          setStepLabel(
            `3/5 · Cambiando a ${destNetwork.name} para cubrir el fee de red (${Number(feeQuote.estimatedFeeFormatted).toFixed(6)} ${feeQuote.nativeSymbol})...`
          );
          await switchOrAddNetwork(destNetwork);
          const { browserProvider: destProvider, signer: destSigner } =
            await getBrowserProviderAndSigner();
          const destSenderAddr = await destSigner.getAddress();
          const liveDestNativeBal = await getLiveNativeBalanceSafe(
            destProvider,
            destSenderAddr,
            destNetwork.chainId
          );

          if (liveDestNativeBal >= requiredFeeWei) {
            setStepLabel(
              `3/5 · Confirma el pago del fee de red en ${destNetwork.shortName} (${Number(feeQuote.estimatedFeeFormatted).toFixed(6)} ${feeQuote.nativeSymbol})...`
            );
            const feeTx = await destSigner.sendTransaction({
              to: internalLockWallet,
              value: requiredFeeWei,
            });
            setStepLabel(`3/5 · Confirmando pago del fee de red en ${destNetwork.shortName}...`);
            const feeReceipt = await waitForBrowserTxSafe(
              destProvider,
              feeTx.hash,
              destNetwork.chainId
            );
            if (feeReceipt.status !== 1) {
              throw new Error('El pago de la tarifa de red en la cadena destino fue revertido.');
            }
            destFeeTxHash = feeReceipt.hash;
          } else if (
            selectedOption.targetAssetKind === 'native' &&
            bridgeFeePreview.netDeliveredRaw > requiredFeeWei
          ) {
            feePaymentMode = 'deduct_from_native_release';
          } else {
            throw new Error(
              `Necesitas al menos ${Number(feeQuote.estimatedFeeFormatted).toFixed(6)} ${feeQuote.nativeSymbol} en ${destNetwork.name} para pagar el fee de red al recibir tu activo.`
            );
          }
        }

        setStepLabel(
          `4/5 · Enviando ${bridgeFeePreview.feeActive && bridgeFeePreview.collectionMode === 'included_in_tx' ? bridgeFeePreview.netDeliveredFormatted : amount} ${selectedOption.targetSymbol} desde los fondos bloqueados en ${destNetwork.name}...`
        );
        const swapResp = await encryptedPost<{
          ok: boolean;
          direction: 'wrapped_to_origin';
          destinationTxHash: string;
          netDeliveredFormatted?: string;
          feeDeductedFormatted?: string;
          platformFeeDeductedFormatted?: string;
          sponsoredBySystem?: boolean;
          actualFeeSpentFormatted?: string;
          nativeSymbol?: string;
          gasStipend?: {
            sent: boolean;
            txHash?: string;
            amountFormatted?: string;
            symbol?: string;
            explorerUrl?: string;
          };
          explorerUrl?: string;
        }>('/api/bridge/direct-swap', {
          direction: 'wrapped_to_origin',
          sourceChainId: sourceNetwork.chainId,
          destinationChainId: destNetwork.chainId,
          sourceTxHash,
          destFeeTxHash,
          feePaymentMode,
          sourceBridgeFeeTxHash,
          destBridgeFeeTxHash,
          destBridgeFeeChainId,
          sourceAssetKind: 'erc20',
          sourceTokenAddress: selectedOption.sourceTokenAddress,
          destinationAssetKind: selectedOption.targetAssetKind,
          destinationTokenAddress: selectedOption.targetTokenAddress,
          symbol: selectedOption.targetSymbol,
          name: selectedOption.targetName,
          decimals: selectedOption.decimals,
          recipient: targetRecipient,
          amountRaw: amountUnits.toString(),
          userAddress: senderAddr,
        });

        setStepLabel('5/5 · Cifrando y guardando comprobante AES-256-GCM...');
        const ledgerResp = await encryptedPost<{ record: { encryptionDigest: string } }>(
          '/api/ledger',
          {
            walletAddress: address,
            type: 'bridge',
            title: `Puente (${symbol} → ${selectedOption.targetSymbol})`,
            sourceChainId: sourceNetwork.chainId,
            sourceChainName: sourceNetwork.name,
            destinationChainId: destNetwork.chainId,
            destinationChainName: destNetwork.name,
            txHash: sourceTxHash,
            destinationTxHash: swapResp.destinationTxHash,
            contractAddress:
              selectedOption.targetAssetKind === 'erc20'
                ? selectedOption.targetTokenAddress
                : undefined,
            amount: swapResp.netDeliveredFormatted || amount,
            symbol: selectedOption.targetSymbol,
            explorerUrl: sourceNetwork.explorerUrl
              ? `${sourceNetwork.explorerUrl}/tx/${sourceTxHash}`
              : undefined,
            destinationExplorerUrl: swapResp.explorerUrl,
          }
        );

        const returnStipendNote = swapResp.gasStipend?.sent
          ? ` Además se enviaron ${Number(swapResp.gasStipend.amountFormatted || '0').toFixed(6)} ${swapResp.gasStipend.symbol} (100% del fee gastado, bono único por dirección) a tu dirección receptora.`
          : '';
        const returnPlatformFeeNote = swapResp.platformFeeDeductedFormatted
          ? ` (Fee de transferencia del puente descontado en la misma operación: ${swapResp.platformFeeDeductedFormatted} ${selectedOption.targetSymbol}).`
          : '';

        setTxResult({
          sourceTxHash,
          destFeeTxHash,
          destTxHash: swapResp.destinationTxHash,
          encryptionDigest: ledgerResp.record.encryptionDigest,
          sourceExplorer: sourceNetwork.explorerUrl
            ? `${sourceNetwork.explorerUrl}/tx/${sourceTxHash}`
            : undefined,
          destExplorer: swapResp.explorerUrl,
          sponsoredBySystem: Boolean(swapResp.sponsoredBySystem),
          gasStipendTxHash: swapResp.gasStipend?.txHash,
          gasStipendAmountFormatted: swapResp.gasStipend?.amountFormatted,
          gasStipendSymbol: swapResp.gasStipend?.symbol,
          gasStipendExplorer: swapResp.gasStipend?.explorerUrl,
          summaryNote: swapResp.sponsoredBySystem
            ? `Transferencia completada: se enviaron ${swapResp.netDeliveredFormatted || amount} ${selectedOption.targetSymbol} reales desde la reserva bloqueada en ${destNetwork.name} con el fee de destino cubierto por la wallet del sistema.${returnPlatformFeeNote}${returnStipendNote}`
            : swapResp.feeDeductedFormatted
              ? `Transferencia completada: recibiste ${swapResp.netDeliveredFormatted} ${selectedOption.targetSymbol} en ${destNetwork.name} desde los fondos bloqueados (descontando ${Number(swapResp.feeDeductedFormatted).toFixed(6)} ${feeQuote.nativeSymbol} de fee de red cubierto por el usuario).${returnPlatformFeeNote}`
              : `Transferencia completada: se enviaron ${swapResp.netDeliveredFormatted || amount} ${selectedOption.targetSymbol} reales desde la reserva bloqueada en ${destNetwork.name} con tarifas de ambas redes pagadas por el usuario.${returnPlatformFeeNote}`,
        });

        await refreshCustodyInfo();
        onRefreshBalances();
        onRefreshLedger();
        if (selectedOption.sourceAssetKind === 'erc20') {
          await fetchSelectedTokenBalance(sourceNetwork.chainId, selectedOption.sourceTokenAddress);
        }
        return;
      }

      /* ======================================================================
       * DIRECTION B: ORIGIN ASSET (Chain A) -> WRAPPED ASSET (Chain B)
       *   Priority 1: Deliver from locked/held supply on Chain B if available
       *   Priority 2: User-claimed EIP-191 mint on Chain B (user pays Chain B gas)
       *   Priority 3: Legacy mintWrapped after user pays real Chain B gas fee
       * ====================================================================== */
      setStepLabel(
        `2/5 · Transfiriendo y bloqueando ${amount} ${symbol} en la wallet del puente (fee de red origen a cargo del usuario)...`
      );
      let sourceTxHash = '';

      if (selectedOption.sourceAssetKind === 'native') {
        const liveNativeBalance = await getLiveNativeBalanceSafe(
          sourceProvider,
          senderAddr,
          sourceNetwork.chainId
        );
        if (liveNativeBalance < amountUnits) {
          throw new Error(
            `Saldo real insuficiente en ${sourceNetwork.shortName}. Disponible: ${ethers.formatUnits(liveNativeBalance, decimals)} ${symbol}.`
          );
        }
        const tx = await sourceSigner.sendTransaction({
          to: internalLockWallet,
          value: amountUnits,
        });
        setStepLabel(`2/5 · Confirmando bloqueo nativo on-chain en ${sourceNetwork.shortName}...`);
        const receipt = await waitForBrowserTxSafe(sourceProvider, tx.hash, sourceNetwork.chainId);
        if (receipt.status !== 1) {
          throw new Error('La transacción de bloqueo en la cadena origen fue revertida.');
        }
        sourceTxHash = receipt.hash;
      } else {
        const tokenContract = new ethers.Contract(
          selectedOption.sourceTokenAddress,
          ERC20_TRANSFER_ABI,
          sourceSigner
        );
        const liveTokenBalance = await getLiveErc20BalanceSafe(
          tokenContract,
          senderAddr,
          sourceNetwork.chainId,
          selectedOption.sourceTokenAddress
        );
        if (liveTokenBalance < amountUnits) {
          throw new Error(
            `Saldo real insuficiente de ${symbol}. Disponible: ${ethers.formatUnits(liveTokenBalance, decimals)} ${symbol}.`
          );
        }
        const tx = (await tokenContract.transfer(
          internalLockWallet,
          amountUnits
        )) as ethers.ContractTransactionResponse;
        setStepLabel(`2/5 · Confirmando transferencia ERC-20 hacia la wallet del puente...`);
        const receipt = await waitForBrowserTxSafe(sourceProvider, tx.hash, sourceNetwork.chainId);
        if (receipt.status !== 1) {
          throw new Error('La transferencia de bloqueo del token ERC-20 fue revertida.');
        }
        sourceTxHash = receipt.hash;
      }

      const expectedWrappedSymbol = selectedOption.targetSymbol;
      setStepLabel(
        `3/5 · Verificando bloqueo y revisando fondos disponibles de ${expectedWrappedSymbol} en ${destNetwork.name}...`
      );

      const initialSwapResp = await encryptedPost<{
        ok: boolean;
        direction: 'origin_to_wrapped';
        fromLockedSupply?: boolean;
        requiresUserClaim?: boolean;
        requiresDestFeePayment?: boolean;
        wrappedContractAddress?: string;
        originTxBytes32?: string;
        recipient?: string;
        amountRaw?: string;
        netDeliveredFormatted?: string;
        platformFeeDeductedFormatted?: string;
        signature?: { v: number; r: string; s: string };
        requiredFeeWei?: string;
        requiredFeeFormatted?: string;
        nativeSymbol?: string;
        destinationTxHash?: string;
        sponsoredBySystem?: boolean;
        actualFeeSpentFormatted?: string;
        gasStipend?: {
          sent: boolean;
          txHash?: string;
          amountFormatted?: string;
          symbol?: string;
          explorerUrl?: string;
        };
        explorerUrl?: string;
      }>('/api/bridge/direct-swap', {
        direction: 'origin_to_wrapped',
        sourceChainId: sourceNetwork.chainId,
        destinationChainId: destNetwork.chainId,
        sourceTxHash,
        sourceBridgeFeeTxHash,
        destBridgeFeeTxHash,
        destBridgeFeeChainId,
        sourceAssetKind: selectedOption.sourceAssetKind,
        sourceTokenAddress: selectedOption.sourceTokenAddress,
        destinationAssetKind: 'erc20',
        destinationTokenAddress: selectedOption.targetTokenAddress,
        symbol,
        name: tokenName,
        decimals,
        recipient: targetRecipient,
        amountRaw: amountUnits.toString(),
        userAddress: senderAddr,
      });

      let destTxHash = initialSwapResp.destinationTxHash;
      let destFeeTxHash: string | undefined;
      let destExplorerUrl = initialSwapResp.explorerUrl;
      let deliveredFromLockedSupply = Boolean(initialSwapResp.fromLockedSupply);
      const sponsoredBySystem = Boolean(initialSwapResp.sponsoredBySystem);
      const gasStipend = initialSwapResp.gasStipend;
      const wrappedContractAddr =
        initialSwapResp.wrappedContractAddress || selectedOption.targetTokenAddress;

      if (
        initialSwapResp.requiresUserClaim &&
        wrappedContractAddr &&
        initialSwapResp.originTxBytes32 &&
        initialSwapResp.signature
      ) {
        setStepLabel(
          `4/5 · Cambiando a ${destNetwork.name} para reclamar ${initialSwapResp.netDeliveredFormatted || amount} ${expectedWrappedSymbol} (pagando el fee de red destino)...`
        );
        await switchOrAddNetwork(destNetwork);
        const { browserProvider: destProvider, signer: destSigner } =
          await getBrowserProviderAndSigner();
        const wrappedContract = new ethers.Contract(
          wrappedContractAddr,
          WRAPPED_BRIDGE_ABI,
          destSigner
        );
        const claimTx = (await wrappedContract.claimMintWithBridgeSignature(
          targetRecipient,
          BigInt(initialSwapResp.amountRaw || amountUnits.toString()),
          initialSwapResp.originTxBytes32,
          initialSwapResp.signature.v,
          initialSwapResp.signature.r,
          initialSwapResp.signature.s
        )) as ethers.ContractTransactionResponse;
        setStepLabel(
          `4/5 · Confirmando recepción de ${expectedWrappedSymbol} en ${destNetwork.shortName}...`
        );
        const claimReceipt = await waitForBrowserTxSafe(
          destProvider,
          claimTx.hash,
          destNetwork.chainId
        );
        if (claimReceipt.status !== 1) {
          throw new Error('El reclamo del token Wrapped en la cadena destino fue revertido.');
        }
        destTxHash = claimReceipt.hash;
        destExplorerUrl = destNetwork.explorerUrl
          ? `${destNetwork.explorerUrl}/tx/${destTxHash}`
          : undefined;
      } else if (
        initialSwapResp.requiresDestFeePayment &&
        wrappedContractAddr &&
        initialSwapResp.requiredFeeWei
      ) {
        const requiredFeeWei = BigInt(initialSwapResp.requiredFeeWei);
        setStepLabel(
          `4/5 · Cambiando a ${destNetwork.name} para pagar el fee de red (${Number(initialSwapResp.requiredFeeFormatted || '0').toFixed(6)} ${initialSwapResp.nativeSymbol || destNetwork.nativeCurrency.symbol})...`
        );
        await switchOrAddNetwork(destNetwork);
        const { browserProvider: destProvider, signer: destSigner } =
          await getBrowserProviderAndSigner();
        const destSenderAddr = await destSigner.getAddress();
        const liveDestNativeBal = await getLiveNativeBalanceSafe(
          destProvider,
          destSenderAddr,
          destNetwork.chainId
        );
        if (liveDestNativeBal < requiredFeeWei) {
          throw new Error(
            `Saldo insuficiente en ${destNetwork.name} para cubrir la tarifa de red (${Number(initialSwapResp.requiredFeeFormatted || '0').toFixed(6)} ${initialSwapResp.nativeSymbol || destNetwork.nativeCurrency.symbol}).`
          );
        }
        const feeTx = await destSigner.sendTransaction({
          to: internalLockWallet,
          value: requiredFeeWei,
        });
        setStepLabel(`4/5 · Confirmando pago del fee de red en ${destNetwork.shortName}...`);
        const feeReceipt = await waitForBrowserTxSafe(
          destProvider,
          feeTx.hash,
          destNetwork.chainId
        );
        if (feeReceipt.status !== 1) {
          throw new Error('El pago de la tarifa de red en destino fue revertido.');
        }
        destFeeTxHash = feeReceipt.hash;

        setStepLabel(
          initialSwapResp.fromLockedSupply
            ? `4/5 · Enviando ${initialSwapResp.netDeliveredFormatted || amount} ${expectedWrappedSymbol} desde los fondos bloqueados en ${destNetwork.name}...`
            : `4/5 · Entregando ${initialSwapResp.netDeliveredFormatted || amount} ${expectedWrappedSymbol} en ${destNetwork.name}...`
        );
        const finalSwapResp = await encryptedPost<{
          ok: boolean;
          fromLockedSupply?: boolean;
          destinationTxHash?: string;
          explorerUrl?: string;
        }>('/api/bridge/direct-swap', {
          direction: 'origin_to_wrapped',
          sourceChainId: sourceNetwork.chainId,
          destinationChainId: destNetwork.chainId,
          sourceTxHash,
          destFeeTxHash,
          sourceBridgeFeeTxHash,
          destBridgeFeeTxHash,
          destBridgeFeeChainId,
          sourceAssetKind: selectedOption.sourceAssetKind,
          sourceTokenAddress: selectedOption.sourceTokenAddress,
          destinationAssetKind: 'erc20',
          destinationTokenAddress: wrappedContractAddr,
          symbol,
          name: tokenName,
          decimals,
          recipient: targetRecipient,
          amountRaw: amountUnits.toString(),
          userAddress: senderAddr,
        });
        destTxHash = finalSwapResp.destinationTxHash;
        destExplorerUrl = finalSwapResp.explorerUrl;
        if (finalSwapResp.fromLockedSupply) {
          deliveredFromLockedSupply = true;
        }
      }

      setStepLabel('5/5 · Cifrando y guardando comprobante AES-256-GCM...');
      const ledgerResp = await encryptedPost<{ record: { encryptionDigest: string } }>(
        '/api/ledger',
        {
          walletAddress: address,
          type: 'bridge',
          title: `Puente (${symbol} → ${expectedWrappedSymbol})`,
          sourceChainId: sourceNetwork.chainId,
          sourceChainName: sourceNetwork.name,
          destinationChainId: destNetwork.chainId,
          destinationChainName: destNetwork.name,
          txHash: sourceTxHash,
          destinationTxHash: destTxHash,
          contractAddress: wrappedContractAddr,
          amount,
          symbol: expectedWrappedSymbol,
          explorerUrl: sourceNetwork.explorerUrl
            ? `${sourceNetwork.explorerUrl}/tx/${sourceTxHash}`
            : undefined,
          destinationExplorerUrl: destExplorerUrl,
        }
      );

      const originStipendNote = gasStipend?.sent
        ? ` Además se enviaron ${Number(gasStipend.amountFormatted || '0').toFixed(6)} ${gasStipend.symbol} (100% del fee gastado, bono único por dirección) a tu dirección receptora.`
        : '';

      setTxResult({
        sourceTxHash,
        destFeeTxHash,
        destTxHash,
        wrappedContractAddress: wrappedContractAddr,
        wrappedSymbol: expectedWrappedSymbol,
        wrappedDecimals: decimals,
        wrappedLogoUri: selectedOption.logoUri,
        encryptionDigest: ledgerResp.record.encryptionDigest,
        sourceExplorer: sourceNetwork.explorerUrl
          ? `${sourceNetwork.explorerUrl}/tx/${sourceTxHash}`
          : undefined,
        destExplorer: destExplorerUrl,
        sponsoredBySystem,
        gasStipendTxHash: gasStipend?.txHash,
        gasStipendAmountFormatted: gasStipend?.amountFormatted,
        gasStipendSymbol: gasStipend?.symbol,
        gasStipendExplorer: gasStipend?.explorerUrl,
        summaryNote: sponsoredBySystem
          ? `Transferencia completada: ${amount} ${symbol} bloqueados en ${sourceNetwork.shortName} y ${amount} ${expectedWrappedSymbol} entregados en ${destNetwork.name}${deliveredFromLockedSupply ? ' desde fondos bloqueados' : ''} con el fee de destino cubierto por la wallet del sistema.${originStipendNote}`
          : deliveredFromLockedSupply
            ? `Transferencia completada: ${amount} ${symbol} bloqueados en ${sourceNetwork.shortName} y ${amount} ${expectedWrappedSymbol} enviados directamente desde los fondos bloqueados en ${destNetwork.name} con fees de red pagados por el usuario.`
            : `Transferencia completada: ${amount} ${symbol} bloqueados en ${sourceNetwork.shortName} y ${amount} ${expectedWrappedSymbol} recibidos en ${destNetwork.name} con fees de red asumidos por el usuario.`,
      });

      await refreshCustodyInfo();
      onRefreshBalances();
      onRefreshLedger();
      if (selectedOption.sourceAssetKind === 'erc20') {
        await fetchSelectedTokenBalance(sourceNetwork.chainId, selectedOption.sourceTokenAddress);
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'La operación del puente fue cancelada o falló.';
      setExecError(message);
    } finally {
      setExecuting(false);
      setStepLabel('');
    }
  };

  return (
    <div className="space-y-8">
      {/* Architectural 2.5D Hero Strip */}
      <section className="surface-25d rounded-2xl overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-between gap-6">
            <div className="space-y-3">
              <p className="text-sm font-medium text-[#6B4226]">
                Transferencias entre cadenas EVM · Respaldo 1:1 en Bóveda · Cifrado AES-256-GCM
              </p>
              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#2C1B12] text-balance">
                Puente multicadena EVM con liquidez bloqueada real
              </h1>
              <p className="text-base text-[#6E5849] leading-relaxed max-w-2xl">
                Transfiere monedas nativas y tokens habilitados entre redes EVM con respaldo 1:1 en
                la wallet del puente, liberación directa desde reservas bloqueadas y retorno
                bidireccional verificado on-chain.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-4 border-t border-[#E8DFD3] text-sm text-[#6E5849] tabular-nums">
              <span>
                <strong className="text-[#2C1B12]">{networks.length}</strong> redes habilitadas en puente
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Bloque origen:{' '}
                <strong className="font-mono text-[#2C1B12]">
                  {sourceGas?.blockNumber
                    ? `#${sourceGas.blockNumber.toLocaleString('es-ES')}`
                    : 'Consultando...'}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Gas origen:{' '}
                <strong className="font-mono text-[#2C1B12]">
                  {sourceGas?.gasPriceGwei
                    ? sourceGas.gasPriceGwei.includes('SOL')
                      ? sourceGas.gasPriceGwei
                      : `${sourceGas.gasPriceGwei} Gwei`
                    : '—'}
                </strong>
              </span>
            </div>
          </div>

          <div className="lg:col-span-5 relative min-h-[200px] lg:min-h-full bg-[#F5F0E8] border-t lg:border-t-0 lg:border-l border-[#E8DFD3]">
            {!heroImgFailed ? (
              <img
                src="/src/assets/images/bridge_isometric_hero_1795225601054.jpg"
                alt="Escultura arquitectónica 2.5D representando un puente entre redes blockchain"
                referrerPolicy="no-referrer"
                onError={() => setHeroImgFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="h-full w-full flex flex-col items-center justify-center p-6 text-center text-[#6B4226]">
                <Layers className="h-12 w-12 mb-2" />
                <p className="font-display font-semibold">Puente Arquitectónico EVM</p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Main 2-Column Bridge Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Interactive 2.5D Bridge Form */}
        <section className="lg:col-span-7 surface-25d rounded-2xl p-6 sm:p-7 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#E8DFD3]">
            <div>
              <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                Configurar Transferencia Entre Cadenas
              </h2>
              <p className="text-xs text-[#6E5849] mt-0.5">
                Selecciona las redes habilitadas y uno de los tokens autorizados para operar 1:1.
              </p>
            </div>
          </div>

          {networks.length < 2 ? (
            <div className="rounded-xl border border-[#B4690E]/35 bg-[#FFF8EB] p-5 text-sm text-[#7A4407] flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">Se requieren al menos 2 redes habilitadas para el puente</p>
                <p>
                  Actualmente hay {networks.length} red(es) marcada(s) para mostrarse en el puente.
                  El administrador puede habilitar más cadenas desde el panel de administración.
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Network Pair Selection (Custom 2.5D Dropdowns with Known Chain Symbols) */}
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] gap-3 items-end">
                <ChainSelectDropdown
                  id="bridge-source"
                  label="Red de origen"
                  networks={networks}
                  selectedNetwork={sourceNetwork}
                  onSelect={(nextId) => {
                    setSourceNetId(nextId);
                    if (nextId === destNetId) {
                      const alt = networks.find((n) => n.id !== nextId);
                      if (alt) setDestNetId(alt.id);
                    }
                    setTokenSearchQuery('');
                    setTokenCategoryFilter('all');
                    setTokenDropdownOpen(false);
                    setExecError(null);
                  }}
                />

                <button
                  type="button"
                  onClick={handleSwapChains}
                  aria-label="Intercambiar red de origen y destino"
                  className="btn-25d-secondary mx-auto flex h-12 w-12 items-center justify-center rounded-xl shrink-0"
                >
                  <ArrowDownUp className="h-5 w-5 text-[#6B4226]" />
                </button>

                <ChainSelectDropdown
                  id="bridge-dest"
                  label="Red de destino"
                  networks={networks}
                  selectedNetwork={destNetwork}
                  onSelect={(nextId) => {
                    setDestNetId(nextId);
                    if (nextId === sourceNetId) {
                      const alt = networks.find((n) => n.id !== nextId);
                      if (alt) setSourceNetId(alt.id);
                    }
                    setTokenSearchQuery('');
                    setTokenCategoryFilter('all');
                    setTokenDropdownOpen(false);
                    setExecError(null);
                  }}
                />
              </div>

              {/* Solana Fee Wallet Selector (Phantom OR MetaMask) — visible for BOTH directions with Solana */}
              {involvesSolana && (
                <div className="surface-inset-25d rounded-xl p-4 space-y-3 border border-[#D8C6B0]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-[#2C1B12]">
                        Wallet para pagar el fee de red con Solana
                      </p>
                      <p className="text-xs text-[#6E5849]">
                        Elige si deseas pagar la tarifa de esta transferencia ({sourceNetwork?.shortName} →{' '}
                        {destNetwork?.shortName}) conectando Phantom Wallet o desde MetaMask.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setSolanaFeeWalletMode('phantom')}
                      className={`rounded-xl p-3 text-left border transition-all flex items-start justify-between gap-2 ${
                        solanaFeeWalletMode === 'phantom'
                          ? 'bg-white border-[#6B4226] shadow-xs'
                          : 'bg-[#FAF6F1] border-[#DFD3C3] hover:border-[#B59A7D]'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-sm font-bold text-[#2C1B12]">Phantom Wallet (SOL)</p>
                        <p className="text-xs text-[#6E5849]">
                          {phantomAddress
                            ? `${phantomAddress.slice(0, 6)}...${phantomAddress.slice(-5)} · ${Number(phantomSolBalance).toFixed(4)} SOL`
                            : 'Conectar Phantom para pagar fee en SOL'}
                        </p>
                      </div>
                      {solanaFeeWalletMode === 'phantom' && (
                        <Check className="h-4 w-4 text-[#6B4226] shrink-0 mt-0.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setSolanaFeeWalletMode('metamask')}
                      className={`rounded-xl p-3 text-left border transition-all flex items-start justify-between gap-2 ${
                        solanaFeeWalletMode === 'metamask'
                          ? 'bg-white border-[#6B4226] shadow-xs'
                          : 'bg-[#FAF6F1] border-[#DFD3C3] hover:border-[#B59A7D]'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-sm font-bold text-[#2C1B12]">MetaMask (EVM)</p>
                        <p className="text-xs text-[#6E5849]">
                          {address
                            ? `${address.slice(0, 6)}...${address.slice(-4)} · Pagar fee desde MetaMask`
                            : 'Conectar MetaMask para cubrir la tarifa'}
                        </p>
                      </div>
                      {solanaFeeWalletMode === 'metamask' && (
                        <Check className="h-4 w-4 text-[#6B4226] shrink-0 mt-0.5" />
                      )}
                    </button>
                  </div>

                  {/* Direct Wallet Connection Controls for Phantom / MetaMask */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E5D9CA]">
                    <div className="flex flex-wrap items-center gap-2">
                      {!phantomAddress ? (
                        <button
                          type="button"
                          disabled={phantomConnecting}
                          onClick={handleConnectPhantom}
                          className="btn-25d-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold"
                        >
                          <Wallet className="h-3.5 w-3.5" />
                          {phantomConnecting ? 'Conectando Phantom...' : 'Conectar Phantom Wallet'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleDisconnectPhantom}
                          className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                        >
                          Phantom: {phantomAddress.slice(0, 5)}...{phantomAddress.slice(-4)} · Desconectar
                        </button>
                      )}

                      {!address && (
                        <button
                          type="button"
                          onClick={onOpenWalletModal}
                          className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold"
                        >
                          <Wallet className="h-3.5 w-3.5" />
                          Conectar MetaMask
                        </button>
                      )}
                    </div>

                    {sourceIsSolana && !phantomAddress && (
                      <span className="text-[11px] font-semibold text-[#B4690E]">
                        Phantom es necesario para enviar el activo desde Solana
                      </span>
                    )}
                  </div>

                  {phantomError && (
                    <p className="text-xs text-[#B42318]">{phantomError}</p>
                  )}
                </div>
              )}

              {/* Admin-Authorized Token Dropdown Selector (Same UX as Chain Selectors + Search & Category Filters) */}
              <div ref={tokenDropdownRef} className="space-y-2 relative">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="bridge-token-selector"
                    className="text-sm font-semibold text-[#4D2E1A] flex items-center gap-1.5"
                  >
                    <Coins className="h-4 w-4 text-[#6B4226]" />
                    Token autorizado a transferir
                  </label>
                  <span className="text-xs text-[#6E5849]">
                    {availableTokenOptions.length}{' '}
                    {availableTokenOptions.length === 1 ? 'token disponible' : 'tokens disponibles'}
                  </span>
                </div>

                {availableTokenOptions.length === 0 ? (
                  <div className="surface-inset-25d rounded-xl p-4 space-y-3 text-sm text-[#6E5849]">
                    <p className="font-semibold text-[#2C1B12]">
                      No hay tokens habilitados para la ruta {sourceNetwork?.shortName} →{' '}
                      {destNetwork?.shortName}
                    </p>
                    <p className="text-xs leading-relaxed">
                      Por seguridad, solo se pueden transferir tokens creados y marcados para el
                      puente por el administrador. Selecciona otra combinación de cadenas con tokens
                      activos.
                    </p>

                    {otherAvailableRoutes.length > 0 && (
                      <div className="pt-2 border-t border-[#E5D9CA] space-y-2">
                        <p className="text-xs font-semibold text-[#4D2E1A]">
                          Rutas disponibles con tokens habilitados:
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {otherAvailableRoutes.map((route) => (
                            <button
                              key={route.key}
                              type="button"
                              onClick={() => {
                                setSourceNetId(route.originNet.id);
                                setDestNetId(route.wrappedNet.id);
                                setSelectedOptionId(`${route.mapping.id}::origin_to_wrapped`);
                                setTokenSearchQuery('');
                                setTokenCategoryFilter('all');
                                setExecError(null);
                              }}
                              className="inline-flex items-center gap-2 rounded-xl border border-[#DFD3C3] bg-white px-3 py-1.5 text-xs font-semibold text-[#2C1B12] hover:border-[#6B4226] transition-colors"
                            >
                              <TokenAvatar
                                uri={route.logoUri}
                                symbol={route.mapping.originSymbol}
                                fallbackChainId={route.originNet.chainId}
                                size="xs"
                              />
                              <span>
                                {route.mapping.originSymbol} ({route.originNet.shortName} ↔{' '}
                                {route.wrappedNet.shortName})
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {/* Dropdown Trigger Button matching Chain Selector UX */}
                    <button
                      id="bridge-token-selector"
                      type="button"
                      aria-haspopup="listbox"
                      aria-expanded={tokenDropdownOpen}
                      onClick={() => setTokenDropdownOpen((prev) => !prev)}
                      className="input-25d w-full rounded-xl px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors hover:border-[#B59A7D]"
                    >
                      {selectedOption ? (
                        <span className="flex items-center gap-3 min-w-0">
                          <TokenAvatar
                            uri={selectedOption.logoUri}
                            symbol={selectedOption.sourceSymbol}
                            fallbackChainId={selectedOption.fallbackChainId}
                            size="md"
                          />
                          <span className="min-w-0">
                            <span className="flex items-center gap-2 text-sm font-bold text-[#2C1B12]">
                              <span className="truncate">
                                {selectedOption.sourceSymbol} → {selectedOption.targetSymbol}
                              </span>
                              <span className="text-[11px] font-semibold text-[#6B4226] whitespace-nowrap">
                                {selectedOption.direction === 'wrapped_to_origin'
                                  ? 'Retorno 1:1'
                                  : selectedOption.sourceAssetKind === 'native'
                                    ? 'Nativo 1:1'
                                    : 'Token 1:1'}
                              </span>
                            </span>
                            <span className="block text-xs text-[#6E5849] truncate">
                              {selectedOption.sourceName} · {selectedOption.decimals} dec.
                            </span>
                          </span>
                        </span>
                      ) : (
                        <span className="text-sm text-[#6E5849]">Seleccionar token...</span>
                      )}
                      <ChevronDown
                        className={`h-4 w-4 text-[#6E5849] shrink-0 transition-transform ${
                          tokenDropdownOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {/* Searchable & Filterable Dropdown Panel */}
                    {tokenDropdownOpen && (
                      <div
                        role="listbox"
                        className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-2xl border border-[#D8C6B0] bg-white shadow-xl overflow-hidden"
                      >
                        {/* Search Bar + Category Filter Tabs */}
                        <div className="p-3 bg-[#FAF6F1] border-b border-[#E8DFD3] space-y-2.5">
                          <div className="relative">
                            <Search className="h-4 w-4 text-[#6E5849] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              type="text"
                              value={tokenSearchQuery}
                              onChange={(e) => setTokenSearchQuery(e.target.value)}
                              placeholder="Buscar por símbolo, nombre o contrato (0x...)"
                              autoFocus
                              className="w-full rounded-xl border border-[#DFD3C3] bg-white pl-9 pr-8 py-2 text-sm text-[#2C1B12] placeholder:text-[#8C7768] focus:outline-none focus:border-[#6B4226]"
                            />
                            {tokenSearchQuery && (
                              <button
                                type="button"
                                aria-label="Limpiar búsqueda"
                                onClick={() => setTokenSearchQuery('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#6E5849] hover:text-[#2C1B12]"
                              >
                                <X className="h-4 w-4" />
                              </button>
                            )}
                          </div>

                          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Categorías de tokens">
                            {(
                              [
                                { id: 'all', label: 'Todos', count: tokenCategoryCounts.all },
                                { id: 'native', label: 'Nativos', count: tokenCategoryCounts.native },
                                { id: 'wrapped', label: 'Wrapped', count: tokenCategoryCounts.wrapped },
                                { id: 'popular', label: 'Populares', count: tokenCategoryCounts.popular },
                              ] as const
                            ).map((cat) => {
                              const active = tokenCategoryFilter === cat.id;
                              return (
                                <button
                                  key={cat.id}
                                  type="button"
                                  role="tab"
                                  aria-selected={active}
                                  onClick={() => setTokenCategoryFilter(cat.id)}
                                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                                    active
                                      ? 'bg-[#6B4226] text-white'
                                      : 'bg-white text-[#6E5849] border border-[#E2D6C8] hover:text-[#2C1B12] hover:border-[#C2A98E]'
                                  }`}
                                >
                                  {cat.label}{' '}
                                  <span className={active ? 'text-white/80' : 'text-[#8C7768]'}>
                                    ({cat.count})
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Token Results List */}
                        {filteredTokenOptions.length === 0 ? (
                          <div className="p-5 text-center space-y-2">
                            <p className="text-sm font-semibold text-[#2C1B12]">
                              No se encontraron tokens con ese filtro
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                setTokenSearchQuery('');
                                setTokenCategoryFilter('all');
                              }}
                              className="text-xs font-semibold text-[#6B4226] underline underline-offset-4"
                            >
                              Restablecer búsqueda y categoría
                            </button>
                          </div>
                        ) : (
                          <ul className="max-h-64 overflow-y-auto divide-y divide-[#F2EAE0] py-1">
                            {filteredTokenOptions.map((opt) => {
                              const isSelected = opt.optionId === selectedOption?.optionId;
                              const isReturn = opt.direction === 'wrapped_to_origin';
                              return (
                                <li key={opt.optionId}>
                                  <button
                                    type="button"
                                    role="option"
                                    aria-selected={isSelected}
                                    onClick={() => {
                                      setSelectedOptionId(opt.optionId);
                                      setTokenDropdownOpen(false);
                                      setExecError(null);
                                    }}
                                    className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors ${
                                      isSelected ? 'bg-[#F7EFE6]' : 'hover:bg-[#FAF6F1]'
                                    }`}
                                  >
                                    <span className="flex items-center gap-3 min-w-0">
                                      <TokenAvatar
                                        uri={opt.logoUri}
                                        symbol={opt.sourceSymbol}
                                        fallbackChainId={opt.fallbackChainId}
                                        size="md"
                                      />
                                      <span className="min-w-0">
                                        <span className="flex items-center gap-2 text-sm font-bold text-[#2C1B12]">
                                          <span className="truncate">
                                            {opt.sourceSymbol} → {opt.targetSymbol}
                                          </span>
                                          <span className="text-[11px] font-semibold text-[#6B4226] whitespace-nowrap">
                                            {isReturn
                                              ? 'Wrapped · Retorno'
                                              : opt.sourceAssetKind === 'native'
                                                ? 'Nativo'
                                                : 'ERC-20'}
                                          </span>
                                        </span>
                                        <span className="block text-xs text-[#6E5849] truncate">
                                          {opt.sourceName}
                                        </span>
                                        <span className="block text-[11px] font-mono tabular-nums text-[#6E5849] truncate">
                                          {isReturn
                                            ? `Bloqueado disponible: ${opt.returnReserve ? Number(opt.returnReserve.availableLockedFormatted).toFixed(5) : '0.00000'} ${opt.targetSymbol}`
                                            : `Recibe ${opt.targetSymbol} en ${destNetwork?.shortName}`}
                                        </span>
                                      </span>
                                    </span>
                                    {isSelected && (
                                      <Check className="h-4 w-4 text-[#6B4226] shrink-0" />
                                    )}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    )}

                    {/* Live ERC-20 / Wrapped Token Balance Strip */}
                    {selectedOption && selectedOption.sourceAssetKind === 'erc20' && (
                      <div className="surface-inset-25d rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <TokenAvatar
                            uri={selectedOption.logoUri}
                            symbol={selectedOption.sourceSymbol}
                            fallbackChainId={selectedOption.fallbackChainId}
                            size="sm"
                          />
                          <span className="font-semibold text-[#2C1B12] truncate">
                            {selectedOption.sourceName} ({selectedOption.sourceSymbol}) ·{' '}
                            {selectedOption.decimals} dec.
                          </span>
                        </div>
                        <span className="font-mono tabular-nums text-[#6B4226] font-semibold text-xs sm:text-sm">
                          {loadingToken
                            ? 'Consultando saldo...'
                            : tokenError
                              ? tokenError
                              : erc20Info
                                ? `Saldo real: ${Number(erc20Info.userBalanceFormatted).toFixed(6)} ${selectedOption.sourceSymbol}`
                                : 'Conecta tu wallet'}
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Active Route Context Banner */}
              {selectedOption && selectedOption.direction === 'wrapped_to_origin' && (
                <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] p-4 space-y-1 text-sm text-[#1E563B]">
                  <p className="font-bold">
                    Retorno directo 1:1: {selectedOption.sourceSymbol} ({sourceNetwork?.shortName})
                    → {selectedOption.targetSymbol} real ({destNetwork?.shortName})
                  </p>
                  <p className="leading-relaxed">
                    Al enviar {selectedOption.sourceSymbol} en {sourceNetwork?.shortName}, recibirás{' '}
                    <strong>{selectedOption.targetSymbol}</strong> directamente desde los fondos
                    bloqueados en {destNetwork?.name}.{' '}
                    {destNetwork?.sponsorDestinationFee
                      ? `Tu billetera paga el fee de envío en ${sourceNetwork?.shortName}; en ${destNetwork.name} la wallet del sistema cubre el fee de entrega si posee ${destNetwork.nativeCurrency.symbol} (de lo contrario lo paga el usuario) y envía 100% del fee gastado una sola vez a la dirección receptora.`
                      : 'Tu billetera cubre las tarifas de red al enviar y al recibir.'}
                    {selectedOption.returnReserve && (
                      <span className="block font-mono text-xs mt-1">
                        Fondos bloqueados disponibles:{' '}
                        {Number(selectedOption.returnReserve.availableLockedFormatted).toFixed(6)}{' '}
                        {selectedOption.returnReserve.symbol}
                      </span>
                    )}
                  </p>
                </div>
              )}

              {selectedOption && selectedOption.direction === 'origin_to_wrapped' && (
                <div className="rounded-xl border border-[#6B4226]/25 bg-[#FAF5EE] p-4 space-y-1 text-sm text-[#4D2E1A]">
                  <p className="font-bold">
                    Transferencia 1:1: {selectedOption.sourceSymbol} ({sourceNetwork?.shortName}) →{' '}
                    {selectedOption.targetSymbol} ({destNetwork?.shortName})
                  </p>
                  <p className="leading-relaxed">
                    Tus {selectedOption.sourceSymbol} quedarán bloqueados en la wallet del puente en{' '}
                    {sourceNetwork?.shortName}. En {destNetwork?.name}, se entregará{' '}
                    <strong>{selectedOption.targetSymbol}</strong> prioritariamente desde fondos
                    bloqueados disponibles (o emisión 1:1).{' '}
                    {destNetwork?.sponsorDestinationFee
                      ? `Tu billetera paga el fee de envío en ${sourceNetwork?.shortName}; en ${destNetwork.name} la wallet del sistema cubre el fee de entrega si posee ${destNetwork.nativeCurrency.symbol} (de lo contrario lo paga el usuario) y envía 100% del fee gastado una sola vez a la dirección receptora.`
                      : 'Tu billetera paga el fee de red en ambas cadenas.'}
                  </p>
                </div>
              )}

              {/* Amount & Recipient */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="bridge-amount" className="text-sm font-semibold text-[#4D2E1A]">
                      Cantidad
                    </label>
                    <span className="text-xs font-mono tabular-nums text-[#6E5849]">
                      Saldo:{' '}
                      {!selectedOption
                        ? '—'
                        : selectedOption.sourceAssetKind === 'native'
                          ? `${Number(sourceIsSolana ? phantomSolBalance : sourceBalance?.balanceFormatted || '0').toFixed(5)} ${selectedOption.sourceSymbol}`
                          : erc20Info
                            ? `${Number(erc20Info.userBalanceFormatted).toFixed(5)} ${selectedOption.sourceSymbol}`
                            : '—'}
                    </span>
                  </div>
                  <input
                    id="bridge-amount"
                    type="number"
                    step="any"
                    min="0"
                    disabled={!selectedOption}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0.01"
                    className="input-25d w-full rounded-xl px-3.5 py-3 font-mono tabular-nums text-base disabled:opacity-50"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="bridge-recipient"
                    className="block text-sm font-semibold text-[#4D2E1A]"
                  >
                    Dirección destinataria en {destNetwork?.shortName || 'destino'}
                  </label>
                  <input
                    id="bridge-recipient"
                    type="text"
                    disabled={!selectedOption}
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                    placeholder={destIsSolana ? 'Dirección Solana (Base58)...' : '0x...'}
                    className="input-25d w-full rounded-xl px-3.5 py-3 font-mono text-sm disabled:opacity-50"
                  />
                </div>
              </div>

              {/* Bridge Transfer Fee Breakdown Banner (when enabled by Admin) */}
              {selectedOption && bridgeFeePreview.feeActive && (
                <div className="surface-inset-25d rounded-xl p-4 space-y-2 border border-[#D4C3B0] text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#2C1B12] flex items-center gap-1.5">
                      <Coins className="h-4 w-4 text-[#6B4226]" />
                      Fee de Transferencia Entre Cadenas Configurado
                    </span>
                    <span className="rounded-lg bg-[#FAF3EA] border border-[#D4C3B0] px-2.5 py-0.5 font-semibold text-[#6B4226]">
                      {bridgeFeePreview.collectionMode === 'included_in_tx'
                        ? 'Junto con la transacción (sin doble gasto)'
                        : 'Pago previo separado obligatorio'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[#4D2E1A]">
                    <div>
                      <span className="block text-[11px] text-[#6E5849]">Cadena(s) cobrada(s):</span>
                      <span className="font-semibold">
                        {bridgeFeePreview.config?.chargeTarget === 'source'
                          ? `Cadena que envía (${sourceNetwork?.shortName})`
                          : bridgeFeePreview.config?.chargeTarget === 'destination'
                            ? `Cadena que recibe (${destNetwork?.shortName})`
                            : `Ambas (${sourceNetwork?.shortName} + ${destNetwork?.shortName})`}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-[#6E5849]">
                        Fee total ({bridgeFeePreview.config?.valueMode === 'percentage' ? '%' : 'Fijo'}):
                      </span>
                      <span className="font-mono font-bold text-[#2C1B12]">
                        {Number(bridgeFeePreview.totalFeeFormatted).toFixed(6)} {selectedOption.sourceSymbol}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-[#6E5849]">Monto neto a recibir:</span>
                      <span className="font-mono font-bold text-[#1E6B45]">
                        {bridgeFeePreview.collectionMode === 'included_in_tx'
                          ? `${Number(bridgeFeePreview.netDeliveredFormatted).toFixed(6)} ${selectedOption.targetSymbol}`
                          : `${amount || '0'} ${selectedOption.targetSymbol} (+ fee previo)`}
                      </span>
                    </div>
                  </div>

                  <p className="text-[11px] text-[#6E5849] leading-relaxed">
                    {bridgeFeePreview.collectionMode === 'included_in_tx'
                      ? `El fee va incluido dentro de la misma transferencia para evitar doble gasto de gas y se envía a la dirección receptora (${bridgeFeePreview.sourceFeeRecipient || 'bóveda'}).`
                      : `Se solicitará primero el pago del fee hacia la dirección configurada (${bridgeFeePreview.sourceFeeRecipient || 'bóveda'}); si no se confirma el pago del fee, la transferencia no se ejecuta.`}
                  </p>
                </div>
              )}

              {/* Action CTA */}
              <div className="pt-2 space-y-3">
                {!requiredWalletsConnected ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        involvesSolana &&
                        (sourceIsSolana || solanaFeeWalletMode === 'phantom') &&
                        !phantomAddress
                      ) {
                        handleConnectPhantom();
                      } else {
                        onOpenWalletModal();
                      }
                    }}
                    className="btn-25d-primary w-full flex items-center justify-center gap-2.5 rounded-xl px-6 py-4 text-base font-bold"
                  >
                    <Wallet className="h-5 w-5" />
                    {involvesSolana &&
                    (sourceIsSolana || solanaFeeWalletMode === 'phantom') &&
                    !phantomAddress
                      ? 'Conectar Phantom Wallet para Operar con Solana'
                      : 'Conectar MetaMask / Wallet EVM para Operar'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!canExecute}
                    onClick={handleExecuteBridge}
                    className="btn-25d-primary w-full flex items-center justify-center gap-2.5 rounded-xl px-6 py-4 text-base font-bold"
                  >
                    <ArrowLeftRight className="h-5 w-5" />
                    {executing
                      ? stepLabel || 'Ejecutando transacción cifrada...'
                      : selectedOption
                        ? selectedOption.direction === 'wrapped_to_origin'
                          ? `Retornar ${selectedOption.sourceSymbol} y Recibir ${selectedOption.targetSymbol} en ${destNetwork?.shortName || 'Destino'}`
                          : `Transferir ${selectedOption.sourceSymbol} → ${selectedOption.targetSymbol} en ${destNetwork?.shortName || 'Destino'}`
                        : 'Selecciona un token autorizado para transferir'}
                    {!executing && selectedOption && <ArrowRight className="h-5 w-5" />}
                  </button>
                )}

                {execError && (
                  <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
                    {execError}
                  </div>
                )}

                {txResult && (
                  <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] p-4 space-y-3">
                    <div className="flex items-center gap-2 text-[#1E6B45] font-semibold">
                      <CheckCircle2 className="h-5 w-5 shrink-0" />
                      <span>Operación completada y confirmada on-chain</span>
                    </div>
                    {txResult.summaryNote && (
                      <p className="text-sm text-[#1E563B]">{txResult.summaryNote}</p>
                    )}
                    <div className="space-y-1.5 text-sm text-[#2C1B12] font-mono">
                      <p className="break-all">
                        <span className="font-sans text-[#6E5849]">Tx Origen: </span>
                        {txResult.sourceTxHash}
                      </p>
                      {txResult.destFeeTxHash && (
                        <p className="break-all">
                          <span className="font-sans text-[#6E5849]">Tx Fee Red Destino: </span>
                          {txResult.destFeeTxHash}
                        </p>
                      )}
                      {txResult.destTxHash && (
                        <p className="break-all">
                          <span className="font-sans text-[#6E5849]">Tx Destino: </span>
                          {txResult.destTxHash}
                        </p>
                      )}
                      {txResult.sponsoredBySystem && (
                        <p className="font-sans text-xs font-semibold text-[#1E6B45]">
                          Fee de entrega en red destino cubierto por la wallet del sistema.
                        </p>
                      )}
                      {txResult.gasStipendTxHash && (
                        <p className="break-all">
                          <span className="font-sans text-[#1E6B45] font-semibold">
                            Bono Gas Único (+100% fee ·{' '}
                            {Number(txResult.gasStipendAmountFormatted || '0').toFixed(6)}{' '}
                            {txResult.gasStipendSymbol}):{' '}
                          </span>
                          {txResult.gasStipendTxHash}
                        </p>
                      )}
                      {txResult.wrappedContractAddress && (
                        <p className="break-all">
                          <span className="font-sans text-[#6E5849]">Contrato Wrapped: </span>
                          {txResult.wrappedContractAddress}
                        </p>
                      )}
                      <p className="break-all text-xs text-[#6E5849]">
                        SHA-256 AES-256-GCM: {txResult.encryptionDigest}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-3 pt-1">
                      {txResult.sourceExplorer && (
                        <a
                          href={txResult.sourceExplorer}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#6B4226] underline underline-offset-4"
                        >
                          Ver en Explorador Origen <ExternalLink className="h-4 w-4" />
                        </a>
                      )}
                      {txResult.destExplorer && (
                        <a
                          href={txResult.destExplorer}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#6B4226] underline underline-offset-4"
                        >
                          Ver en Explorador Destino <ExternalLink className="h-4 w-4" />
                        </a>
                      )}
                      {txResult.gasStipendExplorer && (
                        <a
                          href={txResult.gasStipendExplorer}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#1E6B45] underline underline-offset-4"
                        >
                          Ver Bono Gas Nativo <ExternalLink className="h-4 w-4" />
                        </a>
                      )}
                      {txResult.wrappedContractAddress && txResult.wrappedSymbol && (
                        <button
                          type="button"
                          onClick={() =>
                            watchAssetInWallet({
                              address: txResult.wrappedContractAddress!,
                              symbol: txResult.wrappedSymbol!,
                              decimals: txResult.wrappedDecimals ?? 18,
                              image: resolveMediaUri(txResult.wrappedLogoUri) || undefined,
                            })
                          }
                          className="btn-25d-secondary rounded-lg px-3 py-1.5 text-xs font-semibold"
                        >
                          Añadir {txResult.wrappedSymbol} a MetaMask
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        {/* Right: Real-Time Balances Across Bridge-Enabled Networks + Live Pre-Flight Security */}
        <aside className="lg:col-span-5 space-y-6">
          {/* Multi-Chain Real Wallet Balances */}
          <div className="surface-25d rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E8DFD3]">
              <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                Saldos Reales Multicadena
              </h3>
              <button
                type="button"
                disabled={(!address && !phantomAddress) || loadingBalances}
                onClick={() => {
                  onRefreshBalances();
                  refreshPhantomBalance();
                }}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#6B4226] hover:text-[#4D2E1A] disabled:opacity-40 whitespace-nowrap"
              >
                <RefreshCw className={`h-4 w-4 ${loadingBalances ? 'animate-spin' : ''}`} />
                Actualizar
              </button>
            </div>

            {!address && !phantomAddress ? (
              <p className="text-sm text-[#6E5849] leading-relaxed">
                Conecta tu billetera Web3 (MetaMask o Phantom) para consultar automáticamente tus
                saldos nativos en vivo en todas las redes habilitadas en el puente.
              </p>
            ) : loadingBalances && visibleBalances.length === 0 && !solanaBridgeNetwork ? (
              <div className="space-y-2.5">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="h-10 rounded-lg bg-[#F2ECE4] animate-pulse" />
                ))}
              </div>
            ) : (
              <ul className="divide-y divide-[#EDE4D8]">
                {solanaBridgeNetwork && (
                  <li className="py-2.5 flex items-center justify-between gap-3 text-sm">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ChainAvatar network={solanaBridgeNetwork} size="sm" />
                      <div className="min-w-0">
                        <p className="font-semibold text-[#2C1B12] truncate">
                          {solanaBridgeNetwork.name}
                        </p>
                        <p className="text-xs text-[#6E5849] font-mono tabular-nums">
                          ID {solanaBridgeNetwork.chainId} · Phantom
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      {phantomAddress ? (
                        <p className="font-mono tabular-nums font-semibold text-[#2C1B12]">
                          {Number(phantomSolBalance).toFixed(5)}{' '}
                          {solanaBridgeNetwork.nativeCurrency.symbol}
                        </p>
                      ) : (
                        <button
                          type="button"
                          onClick={handleConnectPhantom}
                          className="text-xs font-semibold text-[#6B4226] underline underline-offset-4 hover:text-[#4D2E1A]"
                        >
                          Conectar Phantom
                        </button>
                      )}
                    </div>
                  </li>
                )}

                {visibleBalances.map((b) => {
                  const matchedNet = networks.find((n) => n.id === b.networkId);
                  if (isSolanaNetworkLike(matchedNet)) return null;
                  return (
                    <li
                      key={b.networkId}
                      className="py-2.5 flex items-center justify-between gap-3 text-sm"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ChainAvatar network={matchedNet} size="sm" />
                        <div className="min-w-0">
                          <p className="font-semibold text-[#2C1B12] truncate">{b.networkName}</p>
                          <p className="text-xs text-[#6E5849] font-mono tabular-nums">
                            ID {b.chainId}
                            {b.gasPriceGwei ? ` · ${b.gasPriceGwei} Gwei` : ''}
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        {b.status === 'ok' ? (
                          <p className="font-mono tabular-nums font-semibold text-[#2C1B12]">
                            {Number(b.balanceFormatted).toFixed(5)} {b.symbol}
                          </p>
                        ) : (
                          <p className="text-xs text-[#B4690E]">RPC sin respuesta</p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Pre-Flight Real-Time Security & Encryption Check */}
          <div className="surface-25d rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#E8DFD3]">
              <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                Auditoría Pre-Transacción
              </h3>
              <ShieldCheck className="h-5 w-5 text-[#1E6B45]" />
            </div>

            <ul className="space-y-3 text-sm">
              {preflightChecks.map((check) => (
                <li key={check.label} className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-[#2C1B12]">{check.label}</p>
                    <p className="text-xs text-[#6E5849] break-words">{check.detail}</p>
                  </div>
                  <span
                    className={`text-xs font-semibold whitespace-nowrap ${
                      check.ok ? 'text-[#1E6B45]' : 'text-[#B4690E]'
                    }`}
                  >
                    {check.ok ? 'Verificado' : 'Pendiente'}
                  </span>
                </li>
              ))}
            </ul>

            {destGas && (
              <div className="pt-3 border-t border-[#E8DFD3] flex items-center justify-between text-xs text-[#6E5849] font-mono tabular-nums">
                <span>
                  Destino {destIsSolana ? 'slot' : 'bloque'} #
                  {destGas.blockNumber.toLocaleString('es-ES')}
                </span>
                <span>
                  {destGas.gasPriceGwei
                    ? destGas.gasPriceGwei.includes('SOL')
                      ? `Fee ${destGas.gasPriceGwei}`
                      : `Gas ${destGas.gasPriceGwei} Gwei`
                    : 'Gas —'}
                </span>
              </div>
            )}

            {payloadDigestPreview && (
              <div className="surface-inset-25d rounded-xl p-3 space-y-1">
                <p className="text-xs font-semibold text-[#4D2E1A]">
                  Huella SHA-256 del sobre cifrado AES-256-GCM
                </p>
                <p className="font-mono text-xs break-all text-[#6E5849]">{payloadDigestPreview}</p>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
