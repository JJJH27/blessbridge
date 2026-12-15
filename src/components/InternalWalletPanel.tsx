import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ethers } from 'ethers';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Coins,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  PlusCircle,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import type { EvmNetwork, NetworkBalance } from '../types/blockchain';
import type {
  InternalWalletOwnedToken,
  InternalWalletPortfolio,
  InternalWalletProfile,
  WalletAuthMode,
} from '../hooks/useWeb3';
import { getKnownTokenLogo, resolveMediaUri } from '../lib/chainLogos';
import { NetworkIconAvatar, NetworkSelectWithIcons } from './NetworkSelectWithIcons';

const ERC20_TRANSFER_ABI = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
];

function TokenIconAvatar({
  symbol,
  logoUri,
  chainId,
  size = 'md',
}: {
  symbol: string;
  logoUri?: string;
  chainId?: number;
  size?: 'sm' | 'md' | 'lg';
}) {
  const customSrc = resolveMediaUri(logoUri);
  const fallbackSrc = getKnownTokenLogo(symbol, chainId);
  const [customFailed, setCustomFailed] = useState(false);

  useEffect(() => {
    setCustomFailed(false);
  }, [customSrc]);

  const effectiveSrc = customSrc && !customFailed ? customSrc : fallbackSrc;
  const dims =
    size === 'sm'
      ? 'h-7 w-7 text-[10px]'
      : size === 'lg'
        ? 'h-10 w-10 text-xs'
        : 'h-9 w-9 text-[11px]';

  if (effectiveSrc) {
    return (
      <img
        src={effectiveSrc}
        alt={symbol}
        referrerPolicy="no-referrer"
        onError={() => {
          if (customSrc && !customFailed) setCustomFailed(true);
        }}
        className={`${dims} rounded-full object-cover border border-[#DFD3C3] bg-white shrink-0`}
      />
    );
  }

  return (
    <span
      className={`${dims} rounded-full bg-[#EFE5D8] border border-[#D8C6B0] text-[#6B4226] font-bold flex items-center justify-center shrink-0 uppercase`}
    >
      {(symbol || 'TKN').slice(0, 4)}
    </span>
  );
}

function formatDisplayAmount(rawFormatted: string, maxDecimals = 6): string {
  const num = Number(rawFormatted);
  if (!Number.isFinite(num) || num === 0) return '0';
  if (num > 0 && num < 0.000001) return '< 0.000001';
  return num.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  });
}

function buildExplorerAddressUrl(explorerUrl: string | undefined, addr: string): string | null {
  if (!explorerUrl) return null;
  const base = explorerUrl.replace(/\/+$/, '');
  return `${base}/address/${addr}`;
}

function buildExplorerTxUrl(explorerUrl: string | undefined, txHash: string): string | null {
  if (!explorerUrl) return null;
  const base = explorerUrl.replace(/\/+$/, '');
  return `${base}/tx/${txHash}`;
}

interface WithdrawableAssetOption {
  id: string; // 'NATIVE' or token address
  kind: 'native' | 'erc20';
  symbol: string;
  name: string;
  decimals: number;
  balanceRaw: bigint;
  balanceFormatted: string;
  logoUri?: string;
  tokenAddress?: string;
}

interface InternalWalletPanelProps {
  networks: EvmNetwork[];
  address: string | null;
  chainId: number | null;
  authMode: WalletAuthMode;
  usingInternalWallet: boolean;
  externalAddress: string | null;
  externalWalletName: string;
  internalProfile: InternalWalletProfile | null;
  savedBrowserProfile: InternalWalletProfile | null;
  needsInternalCreation: boolean;
  connecting: boolean;
  balances: NetworkBalance[];
  onOpenWalletModal: () => void;
  onCreateDirectInternal: () => Promise<InternalWalletProfile>;
  onResumeSavedInternal: () => Promise<InternalWalletProfile>;
  onSetUseInternalForExternal: (useInternal: boolean) => Promise<void>;
  onCreateInternalForExternal: () => Promise<InternalWalletProfile>;
  onSelectInternalChain: (chainId: number) => void;
  onFetchPortfolio: (
    chainId: number,
    customTokenAddresses?: string[]
  ) => Promise<InternalWalletPortfolio>;
  onRevealPrivateKey: (
    confirmPassword?: string
  ) => Promise<{ address: string; privateKey: string }>;
  onRotateWallet: (
    acknowledgedResponsibility: boolean,
    confirmPassword?: string
  ) => Promise<{ profile: InternalWalletProfile; previousAddress: string }>;
  onRefreshBalances: () => void;
  onRefreshLedger: () => void;
  getBrowserProviderAndSigner: () => Promise<{
    browserProvider: ethers.BrowserProvider;
    signer: ethers.JsonRpcSigner;
  }>;
  switchOrAddNetwork: (network: EvmNetwork) => Promise<void>;
}

export function InternalWalletPanel({
  networks,
  address,
  chainId,
  authMode,
  usingInternalWallet,
  externalAddress,
  externalWalletName,
  internalProfile,
  savedBrowserProfile,
  needsInternalCreation,
  connecting,
  balances,
  onOpenWalletModal,
  onCreateDirectInternal,
  onResumeSavedInternal,
  onSetUseInternalForExternal,
  onCreateInternalForExternal,
  onSelectInternalChain,
  onFetchPortfolio,
  onRevealPrivateKey,
  onRotateWallet,
  onRefreshBalances,
  onRefreshLedger,
  getBrowserProviderAndSigner,
  switchOrAddNetwork,
}: InternalWalletPanelProps) {
  const activeEvmNetworks = useMemo(
    () => networks.filter((n) => n.active && n.chainType !== 'solana' && n.chainId !== 101),
    [networks]
  );

  const selectedNetwork = useMemo(() => {
    if (activeEvmNetworks.length === 0) return null;
    return (
      activeEvmNetworks.find((n) => n.chainId === chainId) || activeEvmNetworks[0]
    );
  }, [activeEvmNetworks, chainId]);

  const [portfolio, setPortfolio] = useState<InternalWalletPortfolio | null>(null);
  const [loadingPortfolio, setLoadingPortfolio] = useState(false);
  const [portfolioError, setPortfolioError] = useState<string | null>(null);

  // Optional custom ERC-20 scan per chain (only appears if real balance > 0)
  const [customTokensByChain, setCustomTokensByChain] = useState<Record<number, string[]>>({});
  const [showCustomTokenBox, setShowCustomTokenBox] = useState(false);
  const [customTokenInput, setCustomTokenInput] = useState('');
  const [customTokenFeedback, setCustomTokenFeedback] = useState<string | null>(null);

  // Action panel tabs: Deposit or Withdraw
  const [actionTab, setActionTab] = useState<'deposit' | 'withdraw'>('deposit');
  const [copiedAddr, setCopiedAddr] = useState(false);

  // Withdraw form state
  const [selectedAssetId, setSelectedAssetId] = useState<string>('');
  const [withdrawTo, setWithdrawTo] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const [withdrawSuccess, setWithdrawSuccess] = useState<{
    txHash: string;
    symbol: string;
    amount: string;
    to: string;
    explorerUrl?: string | null;
  } | null>(null);

  // Inline owner-only private key viewer (always blurred by default)
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [showKeyClear, setShowKeyClear] = useState(false);
  const [keyPassInput, setKeyPassInput] = useState('');
  const [askKeyPass, setAskKeyPass] = useState(false);
  const [loadingKey, setLoadingKey] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // Rotate wallet modal state
  const [rotateModalOpen, setRotateModalOpen] = useState(false);
  const [rotateAckChecked, setRotateAckChecked] = useState(false);
  const [rotatePassword, setRotatePassword] = useState('');
  const [rotating, setRotating] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [rotateSuccessNotice, setRotateSuccessNotice] = useState<{
    previousAddress: string;
    newAddress: string;
  } | null>(null);

  // Ref to avoid stale race conditions on network switch
  const requestSeqRef = useRef(0);

  const loadPortfolio = useCallback(
    async (options?: { silent?: boolean; extraCustomAddr?: string }) => {
      if (!usingInternalWallet || !address || !selectedNetwork) {
        setPortfolio(null);
        return;
      }
      const seq = ++requestSeqRef.current;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLoadingPortfolio(true);
        setPortfolioError(null);
      }
      try {
        const savedCustom = customTokensByChain[selectedNetwork.chainId] || [];
        const customList = options?.extraCustomAddr
          ? Array.from(new Set([...savedCustom, options.extraCustomAddr]))
          : savedCustom;

        const data = await onFetchPortfolio(selectedNetwork.chainId, customList);
        if (seq !== requestSeqRef.current) return;
        setPortfolio(data);
        setPortfolioError(null);
        return data;
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        if (!silent) {
          setPortfolioError(
            err instanceof Error
              ? err.message
              : 'No se pudieron cargar los saldos de esta red.'
          );
        }
        return undefined;
      } finally {
        if (seq === requestSeqRef.current && !silent) {
          setLoadingPortfolio(false);
        }
      }
    },
    [usingInternalWallet, address, selectedNetwork, customTokensByChain, onFetchPortfolio]
  );

  // Automatically load portfolio when wallet or selected chain changes + silent polling every 12s
  useEffect(() => {
    if (!usingInternalWallet || !address || !selectedNetwork) {
      setPortfolio(null);
      return;
    }

    loadPortfolio();

    const timer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        loadPortfolio({ silent: true });
      }
    }, 12000);

    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        loadPortfolio({ silent: true });
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [usingInternalWallet, address, selectedNetwork, loadPortfolio]);

  // Clear sensitive key state whenever address changes or component unmounts
  useEffect(() => {
    setRevealedKey(null);
    setShowKeyClear(false);
    setKeyPassInput('');
    setAskKeyPass(false);
    setKeyError(null);
    setWithdrawSuccess(null);
    setWithdrawError(null);
  }, [address, selectedNetwork?.chainId]);

  useEffect(() => {
    return () => {
      setRevealedKey(null);
      setShowKeyClear(false);
    };
  }, []);

  // Build strict list of withdrawable assets (ONLY assets with balance > 0!)
  const withdrawableAssets = useMemo<WithdrawableAssetOption[]>(() => {
    if (!portfolio) return [];
    const list: WithdrawableAssetOption[] = [];
    try {
      const nativeWei = BigInt(portfolio.native.balanceWei || '0');
      if (nativeWei > 0n) {
        list.push({
          id: 'NATIVE',
          kind: 'native',
          symbol: portfolio.native.symbol,
          name: portfolio.native.name,
          decimals: portfolio.native.decimals,
          balanceRaw: nativeWei,
          balanceFormatted: portfolio.native.balanceFormatted,
          logoUri: portfolio.native.logoUri,
        });
      }
    } catch {
      // ignore parse error
    }

    for (const tok of portfolio.tokens) {
      try {
        const raw = BigInt(tok.balanceRaw || '0');
        if (raw <= 0n) continue;
        list.push({
          id: tok.address,
          kind: 'erc20',
          symbol: tok.symbol,
          name: tok.name,
          decimals: tok.decimals,
          balanceRaw: raw,
          balanceFormatted: tok.balanceFormatted,
          logoUri: tok.logoUri,
          tokenAddress: tok.address,
        });
      } catch {
        // ignore invalid row
      }
    }
    return list;
  }, [portfolio]);

  // Keep selected withdraw asset synchronized with currently owned assets
  useEffect(() => {
    if (withdrawableAssets.length === 0) {
      setSelectedAssetId('');
      return;
    }
    if (!withdrawableAssets.some((a) => a.id === selectedAssetId)) {
      setSelectedAssetId(withdrawableAssets[0].id);
    }
  }, [withdrawableAssets, selectedAssetId]);

  const activeWithdrawAsset = useMemo(
    () => withdrawableAssets.find((a) => a.id === selectedAssetId) || null,
    [withdrawableAssets, selectedAssetId]
  );

  const handleCopy = async (text: string, kind: 'addr' | 'key') => {
    try {
      await navigator.clipboard.writeText(text);
      if (kind === 'addr') {
        setCopiedAddr(true);
        window.setTimeout(() => setCopiedAddr(false), 1800);
      } else {
        setCopiedKey(true);
        window.setTimeout(() => setCopiedKey(false), 1800);
      }
    } catch {
      // silent
    }
  };

  const handleCheckCustomToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomTokenFeedback(null);
    if (!selectedNetwork) return;
    const trimmed = customTokenInput.trim();
    if (!ethers.isAddress(trimmed)) {
      setCustomTokenFeedback('Ingresa una dirección de contrato ERC-20 válida (0x...).');
      return;
    }
    const checksum = ethers.getAddress(trimmed);
    setCustomTokensByChain((prev) => {
      const existing = prev[selectedNetwork.chainId] || [];
      if (existing.some((a) => a.toLowerCase() === checksum.toLowerCase())) return prev;
      return {
        ...prev,
        [selectedNetwork.chainId]: [...existing, checksum],
      };
    });
    const updated = await loadPortfolio({ extraCustomAddr: checksum });
    if (updated) {
      const found = updated.tokens.find(
        (t) => t.address.toLowerCase() === checksum.toLowerCase()
      );
      if (found) {
        setCustomTokenFeedback(`Token ${found.symbol} detectado con saldo disponible.`);
        setCustomTokenInput('');
      } else {
        setCustomTokenFeedback(
          'Tu wallet interna tiene saldo 0 en ese contrato. Solo se muestran tokens que posees.'
        );
      }
    }
  };

  const handleSetPercentAmount = async (pct: number) => {
    if (!activeWithdrawAsset) return;
    setWithdrawError(null);
    if (pct === 100 && activeWithdrawAsset.kind === 'native' && selectedNetwork) {
      try {
        const { browserProvider } = await getBrowserProviderAndSigner();
        const feeData = await browserProvider.getFeeData();
        const gasPrice = feeData.maxFeePerGas || feeData.gasPrice || ethers.parseUnits('5', 'gwei');
        const gasReserve = (21000n * gasPrice * 130n) / 100n;
        const maxSendable =
          activeWithdrawAsset.balanceRaw > gasReserve
            ? activeWithdrawAsset.balanceRaw - gasReserve
            : 0n;
        if (maxSendable <= 0n) {
          setWithdrawAmount('0');
          setWithdrawError('El saldo nativo no alcanza para cubrir el gas de la red.');
          return;
        }
        setWithdrawAmount(ethers.formatUnits(maxSendable, activeWithdrawAsset.decimals));
        return;
      } catch {
        // fallback below
      }
    }
    const computed =
      pct === 100
        ? activeWithdrawAsset.balanceRaw
        : (activeWithdrawAsset.balanceRaw * BigInt(pct)) / 100n;
    setWithdrawAmount(ethers.formatUnits(computed, activeWithdrawAsset.decimals));
  };

  const handleWithdrawSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setWithdrawError(null);
    setWithdrawSuccess(null);

    if (!selectedNetwork || !address || !activeWithdrawAsset) {
      setWithdrawError('No hay ningún activo con saldo disponible para retirar.');
      return;
    }

    const toClean = withdrawTo.trim();
    if (!ethers.isAddress(toClean)) {
      setWithdrawError('Ingresa una dirección EVM de destino válida (0x...).');
      return;
    }
    const checksumTo = ethers.getAddress(toClean);
    if (checksumTo.toLowerCase() === address.toLowerCase()) {
      setWithdrawError('La dirección de destino no puede ser tu misma dirección interna.');
      return;
    }

    const amountStr = withdrawAmount.trim().replace(',', '.');
    if (!amountStr || Number(amountStr) <= 0 || Number.isNaN(Number(amountStr))) {
      setWithdrawError('Ingresa una cantidad válida mayor a 0.');
      return;
    }

    let amountRaw: bigint;
    try {
      amountRaw = ethers.parseUnits(amountStr, activeWithdrawAsset.decimals);
    } catch {
      setWithdrawError('La cantidad ingresada supera los decimales permitidos por el activo.');
      return;
    }

    if (amountRaw <= 0n) {
      setWithdrawError('La cantidad debe ser mayor a 0.');
      return;
    }
    if (amountRaw > activeWithdrawAsset.balanceRaw) {
      setWithdrawError(
        `Saldo insuficiente. Disponible: ${activeWithdrawAsset.balanceFormatted} ${activeWithdrawAsset.symbol}.`
      );
      return;
    }

    if (activeWithdrawAsset.kind === 'erc20' && !portfolio?.native.hasBalance) {
      setWithdrawError(
        `Necesitas una pequeña cantidad de ${selectedNetwork.nativeCurrency.symbol} en ${selectedNetwork.name} para pagar el gas de red.`
      );
      return;
    }

    setWithdrawing(true);
    try {
      await switchOrAddNetwork(selectedNetwork);
      const { signer } = await getBrowserProviderAndSigner();

      let txHash = '';
      if (activeWithdrawAsset.kind === 'native') {
        const tx = await signer.sendTransaction({
          to: checksumTo,
          value: amountRaw,
        });
        txHash = tx.hash;
        await tx.wait();
      } else {
        const erc20 = new ethers.Contract(
          activeWithdrawAsset.tokenAddress!,
          ERC20_TRANSFER_ABI,
          signer
        );
        const tx = await erc20.transfer(checksumTo, amountRaw);
        txHash = tx.hash;
        await tx.wait();
      }

      setWithdrawSuccess({
        txHash,
        symbol: activeWithdrawAsset.symbol,
        amount: amountStr,
        to: checksumTo,
        explorerUrl: buildExplorerTxUrl(selectedNetwork.explorerUrl, txHash),
      });
      setWithdrawAmount('');
      setWithdrawTo('');

      // Immediately refresh portfolio & multichain balances
      await loadPortfolio();
      onRefreshBalances();
      onRefreshLedger();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error enviando el retiro on-chain.';
      setWithdrawError(msg);
    } finally {
      setWithdrawing(false);
    }
  };

  const handleRevealKey = async () => {
    setKeyError(null);
    if (revealedKey) {
      setShowKeyClear((v) => !v);
      return;
    }
    if (internalProfile?.ownerType === 'password') {
      if (!askKeyPass) {
        setAskKeyPass(true);
        return;
      }
      if (!keyPassInput) {
        setKeyError('Ingresa tu contraseña para confirmar tu identidad.');
        return;
      }
    }
    setLoadingKey(true);
    try {
      const res = await onRevealPrivateKey(
        internalProfile?.ownerType === 'password' ? keyPassInput : undefined
      );
      setRevealedKey(res.privateKey);
      setShowKeyClear(true);
      setAskKeyPass(false);
      setKeyPassInput('');
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'No se pudo obtener tu clave privada.');
    } finally {
      setLoadingKey(false);
    }
  };

  const handleHideKey = () => {
    setShowKeyClear(false);
    setRevealedKey(null);
    setKeyPassInput('');
    setAskKeyPass(false);
    setKeyError(null);
  };

  const handleConfirmRotateWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    setRotateError(null);
    if (!rotateAckChecked) {
      setRotateError(
        'Debes marcar la casilla confirmando que guardaste tu clave actual y que asumes la responsabilidad absoluta.'
      );
      return;
    }
    if (internalProfile?.ownerType === 'password' && !rotatePassword) {
      setRotateError('Confirma tu contraseña actual para generar tu nueva billetera interna.');
      return;
    }
    setRotating(true);
    try {
      const res = await onRotateWallet(
        true,
        internalProfile?.ownerType === 'password' ? rotatePassword : undefined
      );
      handleHideKey();
      setRotateModalOpen(false);
      setRotateAckChecked(false);
      setRotatePassword('');
      setRotateSuccessNotice({
        previousAddress: res.previousAddress,
        newAddress: res.profile.internalAddress || '',
      });
      setPortfolio(null);
      onRefreshBalances();
      onRefreshLedger();
    } catch (err) {
      setRotateError(
        err instanceof Error ? err.message : 'No se pudo cambiar a una nueva billetera interna.'
      );
    } finally {
      setRotating(false);
    }
  };

  // Gate view when Internal Wallet is not active yet
  if (!usingInternalWallet || !address) {
    return (
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="space-y-2">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-[#2C1B12]">
            Wallet Interna
          </h1>
          <p className="text-sm sm:text-base text-[#6E5849] leading-relaxed">
            Administra tus monedas nativas y tokens ERC-20 por red, deposita, retira y controla tu
            propia dirección EVM exclusiva.
          </p>
        </div>

        <div className="surface-25d rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex items-start gap-4">
            <div className="h-12 w-12 rounded-xl bg-[#F2ECE4] border border-[#DFD3C3] flex items-center justify-center shrink-0">
              <Wallet className="h-6 w-6 text-[#6B4226]" />
            </div>
            <div className="space-y-1.5">
              <h2 className="font-display text-lg font-bold text-[#2C1B12]">
                {externalAddress
                  ? needsInternalCreation
                    ? 'Crea tu Dirección de Wallet Interna'
                    : 'Activa tu Wallet Interna'
                  : savedBrowserProfile?.internalAddress
                    ? 'Abre tu Wallet Interna guardada'
                    : 'Crea o abre tu Wallet Interna'}
              </h2>
              <p className="text-sm text-[#6E5849] leading-relaxed">
                {externalAddress
                  ? needsInternalCreation
                    ? `Has iniciado sesión con ${externalWalletName || 'MetaMask'}. Crea ahora tu dirección única de Wallet Interna para ver tus saldos, depositar y retirar activos.`
                    : `Actualmente estás operando con ${externalWalletName || 'MetaMask'}. Puedes mantener tu sesión con tu billetera externa y activar tu Wallet Interna para gestionar tus activos aquí.`
                  : savedBrowserProfile?.internalAddress
                    ? 'Tienes una dirección de Wallet Interna guardada en este navegador. Entra directamente con un clic sin usuario ni contraseña, o conéctate con MetaMask / importa otra clave.'
                    : 'Tu Wallet Interna es tu propio usuario: no necesitas nombre de usuario ni contraseña. Crea tu dirección EVM única con un clic y quedará recordada automáticamente en este navegador.'}
              </p>
              {!externalAddress && savedBrowserProfile?.internalAddress && (
                <p className="font-mono text-xs text-[#2C1B12] bg-[#FAF6F0] border border-[#E6DACB] rounded-lg px-3 py-2 break-all">
                  {savedBrowserProfile.internalAddress}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            {externalAddress ? (
              needsInternalCreation ? (
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => onCreateInternalForExternal()}
                  className="btn-25d-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
                >
                  <PlusCircle className="h-4 w-4" />
                  {connecting ? 'Creando dirección única...' : 'Crear mi Dirección Interna Nueva'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => onSetUseInternalForExternal(true)}
                  className="btn-25d-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
                >
                  <Lock className="h-4 w-4" />
                  {connecting ? 'Verificando...' : 'Activar mi Wallet Interna'}
                </button>
              )
            ) : savedBrowserProfile?.internalAddress ? (
              <>
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => onResumeSavedInternal().catch(() => {})}
                  className="btn-25d-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
                >
                  <Lock className="h-4 w-4" />
                  {connecting ? 'Entrando...' : 'Entrar a mi Billetera Interna'}
                </button>
                <button
                  type="button"
                  onClick={onOpenWalletModal}
                  className="btn-25d-secondary inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold whitespace-nowrap"
                >
                  <Wallet className="h-4 w-4" />
                  Opciones de Billetera
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => onCreateDirectInternal().catch(() => {})}
                  className="btn-25d-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
                >
                  <PlusCircle className="h-4 w-4" />
                  {connecting
                    ? 'Generando dirección única...'
                    : 'Crear mi Billetera Interna Nueva'}
                </button>
                <button
                  type="button"
                  onClick={onOpenWalletModal}
                  className="btn-25d-secondary inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold whitespace-nowrap"
                >
                  <Wallet className="h-4 w-4" />
                  Conectar MetaMask / Importar Clave
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  const explorerAddressLink = buildExplorerAddressUrl(selectedNetwork?.explorerUrl, address);

  return (
    <div className="space-y-6">
      {/* Top Header Row: Title, clean unboxed metadata, Chain Selector & Primary Controls */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-[#E5D9CA]">
        <div className="space-y-1.5 min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-[#2C1B12]">
            Wallet Interna
          </h1>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-sm text-[#6E5849]">
            <span>
              {authMode === 'external_with_internal'
                ? `Sesión vía ${externalWalletName || 'MetaMask'}`
                : internalProfile?.username
                  ? `Cuenta: ${internalProfile.username}`
                  : 'Acceso automático en este navegador'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[#2C1B12] break-all">{address}</span>
            <button
              type="button"
              onClick={() => handleCopy(address, 'addr')}
              className="inline-flex items-center gap-1 font-semibold text-[#6B4226] hover:text-[#4D2E1A] whitespace-nowrap"
            >
              {copiedAddr ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#1E6B45]" />
                  Copiado
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copiar
                </>
              )}
            </button>
            {explorerAddressLink && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  href={explorerAddressLink}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-[#6B4226] hover:text-[#4D2E1A] whitespace-nowrap"
                >
                  Explorador
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </>
            )}
          </div>
        </div>

        {/* Network Selector with Chain Icons + Refresh */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
          <NetworkSelectWithIcons
            id="internal-wallet-chain-select"
            ariaLabel="Seleccionar red de la Wallet Interna"
            networks={activeEvmNetworks}
            selectedNetwork={selectedNetwork}
            onSelect={(networkId) => {
              const found = activeEvmNetworks.find((n) => n.id === networkId);
              if (found) {
                onSelectInternalChain(found.chainId);
              }
            }}
            showChainId
          />
          <button
            type="button"
            disabled={loadingPortfolio}
            onClick={() => {
              loadPortfolio();
              onRefreshBalances();
            }}
            className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${loadingPortfolio ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>
      </div>

      {/* Post-rotation confirmation banner */}
      {rotateSuccessNotice && (
        <div className="rounded-2xl border border-[#1E6B45]/30 bg-[#ECFDF3] p-4 flex items-start justify-between gap-4">
          <div className="space-y-1 text-sm">
            <p className="font-bold text-[#14532D]">
              Tu billetera interna fue cambiada exitosamente a una dirección nueva.
            </p>
            <p className="text-xs text-[#166534] font-mono break-all">
              Nueva dirección activa: {rotateSuccessNotice.newAddress}
            </p>
            <p className="text-xs text-[#166534]/80 font-mono break-all">
              Dirección anterior reemplazada: {rotateSuccessNotice.previousAddress}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setRotateSuccessNotice(null)}
            aria-label="Cerrar aviso"
            className="p-1 rounded-lg text-[#14532D] hover:bg-[#1E6B45]/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 cols: Active Network Assets (Native Coin + Owned ERC-20 Tokens Only) + Multi-Chain Quick Overview */}
        <section className="lg:col-span-7 space-y-6">
          {/* Selected Chain Portfolio Card */}
          <div className="surface-25d rounded-2xl p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E8DFD3]">
              <div className="flex items-center gap-3 min-w-0">
                <NetworkIconAvatar network={selectedNetwork} size="md" />
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-bold text-[#2C1B12] truncate">
                    Activos en {selectedNetwork?.name || 'Red EVM'}
                  </h2>
                  <p className="text-xs text-[#6E5849]">
                    Chain ID {selectedNetwork?.chainId ?? '—'} · Actualización automática de saldos
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActionTab('deposit')}
                  className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold whitespace-nowrap"
                >
                  <ArrowDownToLine className="h-3.5 w-3.5" />
                  Depositar
                </button>
                <button
                  type="button"
                  disabled={withdrawableAssets.length === 0}
                  onClick={() => setActionTab('withdraw')}
                  className="btn-25d-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold whitespace-nowrap disabled:opacity-45"
                >
                  <ArrowUpFromLine className="h-3.5 w-3.5" />
                  Retirar
                </button>
              </div>
            </div>

            {portfolioError && (
              <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
                {portfolioError}
              </div>
            )}

            {/* Native Currency Section */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold text-[#6E5849]">
                <span>Moneda Nativa</span>
                <span>Saldo Disponible</span>
              </div>

              {loadingPortfolio && !portfolio ? (
                <div className="h-16 rounded-xl bg-[#F2ECE4] animate-pulse" />
              ) : portfolio && selectedNetwork ? (
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[#E6DACB] bg-[#FAF6F0] px-4 py-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <NetworkIconAvatar network={selectedNetwork} size="md" />
                    <div className="min-w-0">
                      <p className="font-display text-base font-bold text-[#2C1B12] truncate">
                        {portfolio.native.symbol}
                      </p>
                      <p className="text-xs text-[#6E5849] truncate">
                        {portfolio.native.name} · Moneda nativa de {selectedNetwork.name}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right">
                      <p className="font-mono tabular-nums text-base font-bold text-[#2C1B12]">
                        {formatDisplayAmount(portfolio.native.balanceFormatted, 6)}{' '}
                        <span className="text-xs font-semibold text-[#6E5849]">
                          {portfolio.native.symbol}
                        </span>
                      </p>
                      <p className="text-[11px] text-[#6E5849]">
                        {portfolio.native.hasBalance ? 'Disponible' : 'Sin saldo'}
                      </p>
                    </div>
                    {portfolio.native.hasBalance ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedAssetId('NATIVE');
                          setActionTab('withdraw');
                          setWithdrawError(null);
                          setWithdrawSuccess(null);
                        }}
                        className="btn-25d-secondary rounded-lg px-3 py-1.5 text-xs font-bold whitespace-nowrap"
                      >
                        Retirar
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setActionTab('deposit')}
                        className="rounded-lg border border-[#D8C9B6] bg-white px-3 py-1.5 text-xs font-semibold text-[#6B4226] hover:bg-[#F5EFE7] whitespace-nowrap"
                      >
                        Depositar
                      </button>
                    )}
                  </div>
                </div>
              ) : null}
            </div>

            {/* Owned ERC-20 Tokens Section (Strictly ONLY tokens with balance > 0) */}
            <div className="space-y-3 pt-2 border-t border-[#EDE4D8]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Coins className="h-4 w-4 text-[#6B4226]" />
                  <h3 className="text-sm font-bold text-[#2C1B12]">
                    Mis Tokens Disponibles ({portfolio?.tokens.length ?? 0})
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowCustomTokenBox((v) => !v);
                    setCustomTokenFeedback(null);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] hover:text-[#4D2E1A] whitespace-nowrap"
                >
                  <Search className="h-3.5 w-3.5" />
                  Verificar otro contrato
                </button>
              </div>

              {showCustomTokenBox && (
                <form
                  onSubmit={handleCheckCustomToken}
                  className="rounded-xl border border-[#DFD2C0] bg-[#FAF6F0] p-3.5 space-y-2"
                >
                  <label className="block text-xs font-semibold text-[#6E5849]">
                    Verificar saldo de un token ERC-20 por contrato en {selectedNetwork?.name}
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={customTokenInput}
                      onChange={(e) => setCustomTokenInput(e.target.value)}
                      placeholder="Dirección del contrato ERC-20 (0x...)"
                      className="flex-1 rounded-lg border border-[#D8C9B6] bg-white px-3 py-2 text-xs font-mono text-[#2C1B12] focus:outline-none focus:border-[#6B4226]"
                    />
                    <button
                      type="submit"
                      disabled={loadingPortfolio}
                      className="btn-25d-primary rounded-lg px-3.5 py-2 text-xs font-bold whitespace-nowrap"
                    >
                      Verificar
                    </button>
                  </div>
                  {customTokenFeedback && (
                    <p className="text-xs text-[#6E5849]">{customTokenFeedback}</p>
                  )}
                </form>
              )}

              {loadingPortfolio && !portfolio ? (
                <div className="space-y-2.5">
                  {[1, 2].map((i) => (
                    <div key={i} className="h-14 rounded-xl bg-[#F2ECE4] animate-pulse" />
                  ))}
                </div>
              ) : portfolio && portfolio.tokens.length > 0 ? (
                <ul className="divide-y divide-[#EDE4D8]">
                  {portfolio.tokens.map((tok: InternalWalletOwnedToken) => {
                    const tokExplorer = buildExplorerAddressUrl(
                      selectedNetwork?.explorerUrl,
                      tok.address
                    );
                    return (
                      <li
                        key={tok.address}
                        className="py-3 flex items-center justify-between gap-3 hover:bg-[#FAF6F0]/70 rounded-xl px-2 transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <TokenIconAvatar
                            symbol={tok.symbol}
                            logoUri={tok.logoUri}
                            chainId={selectedNetwork?.chainId}
                            size="md"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="font-display text-sm font-bold text-[#2C1B12] truncate">
                                {tok.symbol}
                              </p>
                              <span className="text-xs text-[#6E5849] truncate">{tok.name}</span>
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#6E5849]">
                              <span>
                                {tok.address.slice(0, 6)}...{tok.address.slice(-4)}
                              </span>
                              {tokExplorer && (
                                <a
                                  href={tokExplorer}
                                  target="_blank"
                                  rel="noreferrer"
                                  aria-label={`Ver ${tok.symbol} en explorador`}
                                  className="text-[#6B4226] hover:text-[#4D2E1A]"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right">
                            <p className="font-mono tabular-nums text-sm font-bold text-[#2C1B12]">
                              {formatDisplayAmount(tok.balanceFormatted, 6)}
                            </p>
                            <p className="text-[11px] text-[#6E5849]">{tok.symbol}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedAssetId(tok.address);
                              setActionTab('withdraw');
                              setWithdrawError(null);
                              setWithdrawSuccess(null);
                            }}
                            className="btn-25d-secondary rounded-lg px-3 py-1.5 text-xs font-bold whitespace-nowrap"
                          >
                            Retirar
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="rounded-xl border border-[#EAE0D3] bg-[#FAF8F5] px-4 py-6 text-center space-y-1.5">
                  <p className="text-sm font-semibold text-[#2C1B12]">
                    No posees tokens ERC-20 disponibles en {selectedNetwork?.name || 'esta red'}.
                  </p>
                  <p className="text-xs text-[#6E5849] max-w-md mx-auto leading-relaxed">
                    Solo se muestran los tokens que realmente tienes con saldo mayor a 0. Cuando
                    deposites o recibas tokens en esta red, aparecerán aquí automáticamente.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* All Configured EVM Chains Quick Switcher with Live Native Balances & Chain Icons */}
          <div className="surface-25d rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E8DFD3]">
              <h2 className="font-display text-base font-bold text-[#2C1B12]">
                Saldos por Cadena (Selecciona una red)
              </h2>
              <span className="text-xs text-[#6E5849]">
                {activeEvmNetworks.length} redes EVM
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {activeEvmNetworks.map((net) => {
                const bal = balances.find((b) => b.chainId === net.chainId);
                const isSelected = selectedNetwork?.chainId === net.chainId;
                const formatted =
                  bal && bal.status === 'ok'
                    ? formatDisplayAmount(bal.balanceFormatted, 5)
                    : '0';
                return (
                  <button
                    key={net.id}
                    type="button"
                    onClick={() => onSelectInternalChain(net.chainId)}
                    className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors ${
                      isSelected
                        ? 'border-[#6B4226] bg-[#F6EFE6]'
                        : 'border-[#E6DACB] bg-[#FFFFFF] hover:bg-[#FAF6F0]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <NetworkIconAvatar network={net} size="sm" />
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[#2C1B12] truncate">{net.name}</p>
                        <p className="text-[11px] font-mono text-[#6E5849]">
                          ID {net.chainId} · {net.nativeCurrency.symbol}
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono tabular-nums text-xs font-bold text-[#2C1B12]">
                        {formatted} {net.nativeCurrency.symbol}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Right 5 cols: Deposit / Withdraw Operations + Private Key & Rotate Wallet */}
        <aside className="lg:col-span-5 space-y-6">
          {/* Deposit & Withdraw Card */}
          <div className="surface-25d rounded-2xl p-6 space-y-5">
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#F3ECE2] p-1 border border-[#E5D9CA]">
              <button
                type="button"
                onClick={() => {
                  setActionTab('deposit');
                  setWithdrawError(null);
                }}
                className={`flex items-center justify-center gap-2 rounded-lg py-2.5 px-3 text-sm font-bold transition-colors whitespace-nowrap ${
                  actionTab === 'deposit'
                    ? 'bg-[#FFFFFF] text-[#2C1B12] shadow-xs'
                    : 'text-[#6E5849] hover:text-[#2C1B12]'
                }`}
              >
                <ArrowDownToLine className="h-4 w-4" />
                Depositar
              </button>
              <button
                type="button"
                onClick={() => {
                  setActionTab('withdraw');
                  setWithdrawError(null);
                }}
                className={`flex items-center justify-center gap-2 rounded-lg py-2.5 px-3 text-sm font-bold transition-colors whitespace-nowrap ${
                  actionTab === 'withdraw'
                    ? 'bg-[#FFFFFF] text-[#2C1B12] shadow-xs'
                    : 'text-[#6E5849] hover:text-[#2C1B12]'
                }`}
              >
                <ArrowUpFromLine className="h-4 w-4" />
                Retirar
              </button>
            </div>

            {actionTab === 'deposit' ? (
              <div className="space-y-4">
                <div className="flex items-center gap-3 rounded-xl border border-[#E6DACB] bg-[#FAF6F0] p-3.5">
                  <NetworkIconAvatar network={selectedNetwork} size="md" />
                  <div className="min-w-0">
                    <p className="text-xs text-[#6E5849]">Red seleccionada para depósito</p>
                    <p className="text-sm font-bold text-[#2C1B12] truncate">
                      {selectedNetwork?.name || 'Red EVM'} (Chain ID{' '}
                      {selectedNetwork?.chainId ?? '—'})
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-[#6E5849]">
                    Tu dirección única de depósito (Wallet Interna)
                  </label>
                  <div className="rounded-xl border border-[#DFD2C0] bg-[#FFFFFF] p-4 space-y-3">
                    <p className="font-mono text-sm break-all text-[#2C1B12] select-all leading-relaxed">
                      {address}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#EFE7DC]">
                      <button
                        type="button"
                        onClick={() => handleCopy(address, 'addr')}
                        className="btn-25d-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold whitespace-nowrap"
                      >
                        {copiedAddr ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            Dirección copiada
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            Copiar dirección
                          </>
                        )}
                      </button>
                      {explorerAddressLink && (
                        <a
                          href={explorerAddressLink}
                          target="_blank"
                          rel="noreferrer"
                          className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
                        >
                          Ver en explorador
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-[#E6DACB] bg-[#FAF6F0] p-3.5 text-xs text-[#6E5849] leading-relaxed space-y-1.5">
                  <p className="font-bold text-[#2C1B12]">Instrucciones de depósito</p>
                  <p>
                    Envía {selectedNetwork?.nativeCurrency.symbol || 'moneda nativa'} o cualquier
                    token ERC-20 en la red {selectedNetwork?.name || 'seleccionada'} hacia esta
                    dirección. Los saldos y tokens recibidos se cargarán automáticamente.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={loadingPortfolio}
                  onClick={() => {
                    loadPortfolio();
                    onRefreshBalances();
                  }}
                  className="btn-25d-secondary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold"
                >
                  <RefreshCw className={`h-4 w-4 ${loadingPortfolio ? 'animate-spin' : ''}`} />
                  Verificar depósitos ahora
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {withdrawableAssets.length === 0 ? (
                  <div className="rounded-xl border border-[#E6DACB] bg-[#FAF6F0] p-5 text-center space-y-3">
                    <p className="text-sm font-bold text-[#2C1B12]">
                      Sin activos disponibles para retirar
                    </p>
                    <p className="text-xs text-[#6E5849] leading-relaxed">
                      No posees saldo de moneda nativa ni tokens ERC-20 en{' '}
                      {selectedNetwork?.name || 'esta red'}. Deposita primero para poder realizar
                      retiros.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActionTab('deposit')}
                      className="btn-25d-primary inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold"
                    >
                      <ArrowDownToLine className="h-3.5 w-3.5" />
                      Ir a Depositar
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleWithdrawSubmit} className="space-y-4">
                    {/* Select only from assets the user ACTUALLY OWNS (> 0) */}
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-[#6E5849]">
                        Activo a retirar (solo saldos disponibles)
                      </label>
                      <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                        {withdrawableAssets.map((asset) => {
                          const active = asset.id === activeWithdrawAsset?.id;
                          return (
                            <button
                              key={asset.id}
                              type="button"
                              onClick={() => {
                                setSelectedAssetId(asset.id);
                                setWithdrawAmount('');
                                setWithdrawError(null);
                              }}
                              className={`w-full flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                                active
                                  ? 'border-[#6B4226] bg-[#F6EFE6]'
                                  : 'border-[#E6DACB] bg-white hover:bg-[#FAF6F0]'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                {asset.kind === 'native' ? (
                                  <NetworkIconAvatar network={selectedNetwork} size="sm" />
                                ) : (
                                  <TokenIconAvatar
                                    symbol={asset.symbol}
                                    logoUri={asset.logoUri}
                                    chainId={selectedNetwork?.chainId}
                                    size="sm"
                                  />
                                )}
                                <div className="min-w-0">
                                  <p className="text-xs font-bold text-[#2C1B12] truncate">
                                    {asset.symbol}
                                  </p>
                                  <p className="text-[11px] text-[#6E5849] truncate">
                                    {asset.kind === 'native' ? 'Moneda nativa' : asset.name}
                                  </p>
                                </div>
                              </div>
                              <span className="font-mono tabular-nums text-xs font-bold text-[#2C1B12] shrink-0">
                                {formatDisplayAmount(asset.balanceFormatted, 6)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Destination address */}
                    <div className="space-y-1.5">
                      <label
                        htmlFor="withdraw-dest-address"
                        className="block text-xs font-semibold text-[#6E5849]"
                      >
                        Dirección de destino (EVM 0x...)
                      </label>
                      <input
                        id="withdraw-dest-address"
                        type="text"
                        value={withdrawTo}
                        onChange={(e) => setWithdrawTo(e.target.value)}
                        placeholder="0x..."
                        className="w-full rounded-xl border border-[#D8C9B6] bg-white px-3.5 py-2.5 text-sm font-mono text-[#2C1B12] focus:outline-none focus:border-[#6B4226]"
                      />
                    </div>

                    {/* Amount + quick percentage buttons */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <label
                          htmlFor="withdraw-amount-input"
                          className="font-semibold text-[#6E5849]"
                        >
                          Cantidad ({activeWithdrawAsset?.symbol})
                        </label>
                        {activeWithdrawAsset && (
                          <span className="font-mono tabular-nums text-[#6E5849]">
                            Disponible:{' '}
                            {formatDisplayAmount(activeWithdrawAsset.balanceFormatted, 6)}
                          </span>
                        )}
                      </div>
                      <input
                        id="withdraw-amount-input"
                        type="text"
                        inputMode="decimal"
                        value={withdrawAmount}
                        onChange={(e) => setWithdrawAmount(e.target.value)}
                        placeholder="0.00"
                        className="w-full rounded-xl border border-[#D8C9B6] bg-white px-3.5 py-2.5 text-sm font-mono tabular-nums text-[#2C1B12] focus:outline-none focus:border-[#6B4226]"
                      />
                      <div className="grid grid-cols-4 gap-1.5 pt-1">
                        {[25, 50, 75, 100].map((pct) => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => handleSetPercentAmount(pct)}
                            className="rounded-lg border border-[#DFD2C0] bg-[#FAF6F0] py-1.5 text-xs font-bold text-[#6B4226] hover:bg-[#F2E9DD] transition-colors"
                          >
                            {pct === 100 ? 'Máx' : `${pct}%`}
                          </button>
                        ))}
                      </div>
                    </div>

                    {withdrawError && (
                      <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-3.5 py-2.5 text-xs text-[#912018]">
                        {withdrawError}
                      </div>
                    )}

                    {withdrawSuccess && (
                      <div className="rounded-xl border border-[#1E6B45]/30 bg-[#ECFDF3] px-3.5 py-3 text-xs text-[#14532D] space-y-1">
                        <p className="font-bold">
                          Retiro confirmado: {withdrawSuccess.amount} {withdrawSuccess.symbol}
                        </p>
                        <p className="font-mono break-all text-[11px]">
                          Destino: {withdrawSuccess.to}
                        </p>
                        {withdrawSuccess.explorerUrl ? (
                          <a
                            href={withdrawSuccess.explorerUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-bold underline underline-offset-2"
                          >
                            Ver transacción en explorador
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        ) : (
                          <p className="font-mono break-all text-[11px]">
                            Tx: {withdrawSuccess.txHash}
                          </p>
                        )}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={withdrawing || !activeWithdrawAsset}
                      className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold disabled:opacity-50"
                    >
                      <ArrowUpFromLine className="h-4 w-4" />
                      {withdrawing
                        ? 'Enviando retiro on-chain...'
                        : `Retirar ${activeWithdrawAsset?.symbol || ''}`}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>

          {/* Security Card: Owner Private Key Viewer & Rotate to New Wallet */}
          <div className="surface-25d rounded-2xl p-6 space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-[#E8DFD3]">
              <h2 className="font-display text-base font-bold text-[#2C1B12]">
                Seguridad y Respaldo de tu Wallet
              </h2>
              <ShieldCheck className="h-5 w-5 text-[#1E6B45]" />
            </div>

            {/* Owner-only Private Key (Blurred by default) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#2C1B12]">
                  <KeyRound className="h-3.5 w-3.5 text-[#6B4226]" />
                  Clave Privada (Solo Propietario)
                </span>
                {showKeyClear && revealedKey ? (
                  <button
                    type="button"
                    onClick={handleHideKey}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#D8C9B6] bg-white px-2.5 py-1 text-xs font-semibold text-[#2C1B12] hover:bg-[#F2ECE4]"
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    Ocultar
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={loadingKey}
                    onClick={handleRevealKey}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#6B4226]/30 bg-white px-2.5 py-1 text-xs font-semibold text-[#6B4226] hover:bg-[#F5EFE7]"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {loadingKey ? 'Verificando...' : 'Ver clave privada'}
                  </button>
                )}
              </div>

              {askKeyPass && internalProfile?.ownerType === 'password' && !revealedKey && (
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={keyPassInput}
                    onChange={(e) => setKeyPassInput(e.target.value)}
                    placeholder="Confirma tu contraseña..."
                    className="flex-1 rounded-lg border border-[#D8C9B6] bg-white px-3 py-2 text-xs text-[#2C1B12] focus:outline-none focus:border-[#6B4226]"
                  />
                  <button
                    type="button"
                    disabled={loadingKey}
                    onClick={handleRevealKey}
                    className="btn-25d-primary rounded-lg px-3 py-2 text-xs font-bold whitespace-nowrap"
                  >
                    Confirmar
                  </button>
                </div>
              )}

              {keyError && (
                <p className="text-xs text-[#912018] bg-[#FEF3F2] border border-[#B42318]/25 rounded-lg px-3 py-2">
                  {keyError}
                </p>
              )}

              <div className="rounded-xl border border-[#E4D9CB] bg-[#FAF6F0] p-3">
                {showKeyClear && revealedKey ? (
                  <div className="space-y-2">
                    <p className="font-mono text-xs break-all text-[#2C1B12] select-all">
                      {revealedKey}
                    </p>
                    <div className="flex items-center justify-between pt-1 border-t border-[#E6DACB]">
                      <span className="text-[11px] font-medium text-[#912018]">
                        Guárdala en un lugar seguro y nunca la compartas.
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(revealedKey, 'key')}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] hover:text-[#4D2E1A] shrink-0"
                      >
                        {copiedKey ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-[#1E6B45]" />
                            Copiado
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            Copiar
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <p
                      aria-hidden="true"
                      className="font-mono text-xs text-[#6E5849] blur-[5px] select-none pointer-events-none truncate"
                    >
                      0x9d7c2b4a6f1e8d3c5a0b2e7f4a9c1d6e8b3a5c7f2d4e9a1b6c8d3f5e7a2b4c9d
                    </p>
                    <span className="text-[11px] font-semibold text-[#6E5849] shrink-0">
                      Oculta
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Rotate to a Brand-New Internal Wallet */}
            <div className="pt-4 border-t border-[#E8DFD3] space-y-2.5">
              <div className="space-y-1">
                <p className="text-sm font-bold text-[#2C1B12]">Cambiar a una Billetera Nueva</p>
                <p className="text-xs text-[#6E5849] leading-relaxed">
                  Reemplaza tu dirección interna actual por una dirección EVM completamente nueva e
                  irrepetible.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRotateError(null);
                  setRotateAckChecked(false);
                  setRotatePassword('');
                  setRotateModalOpen(true);
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#B42318]/35 bg-[#FEF3F2] px-4 py-2.5 text-xs font-bold text-[#912018] hover:bg-[#FEE4E2] transition-colors"
              >
                <ShieldAlert className="h-4 w-4" />
                Cambiar a otra billetera nueva
              </button>
            </div>
          </div>
        </aside>
      </div>

      {/* Mandatory Warning Modal for Rotating / Replacing Internal Wallet */}
      {rotateModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#2C1B12]/55 p-4 backdrop-blur-[2px]"
          onClick={() => !rotating && setRotateModalOpen(false)}
        >
          <div
            className="surface-25d w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#E8DFD3]">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-6 w-6 text-[#B42318] shrink-0" />
                <h2 className="font-display text-lg font-bold text-[#912018]">
                  Advertencia Importante: Cambio de Billetera
                </h2>
              </div>
              <button
                type="button"
                disabled={rotating}
                onClick={() => setRotateModalOpen(false)}
                aria-label="Cerrar ventana"
                className="flex h-9 w-9 items-center justify-center rounded-xl text-[#6E5849] hover:bg-[#F2ECE4]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="rounded-xl border border-[#B42318]/35 bg-[#FEF3F2] p-4 space-y-2.5 text-sm text-[#7A271A] leading-relaxed">
              <p className="font-bold text-[#912018]">
                DEBES guardar tu clave privada de acceso de tu billetera actual antes de continuar
                y no perderla.
              </p>
              <p>
                Al confirmar esta acción, tu cuenta se cambiará permanentemente a una billetera
                interna nueva con una dirección distinta. La plataforma NO conserva copias de
                recuperación de tu clave privada anterior y cualquier fondo que quede en tu
                dirección actual solo podrá recuperarse si guardaste esa clave privada.
              </p>
              <p className="font-bold">
                Eres absolutamente responsable del resguardo de tu clave privada y tus fondos, y no
                la plataforma.
              </p>
            </div>

            <div className="rounded-xl border border-[#E6DACB] bg-[#FAF6F0] p-3.5 space-y-2">
              <p className="text-xs font-semibold text-[#6E5849]">
                Billetera actual que será reemplazada:
              </p>
              <p className="font-mono text-xs break-all text-[#2C1B12] select-all">{address}</p>
              <div className="pt-1">
                {showKeyClear && revealedKey ? (
                  <div className="rounded-lg border border-[#DFD2C0] bg-white p-2.5 space-y-1.5">
                    <p className="font-mono text-xs break-all text-[#2C1B12] select-all">
                      {revealedKey}
                    </p>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleCopy(revealedKey, 'key')}
                        className="inline-flex items-center gap-1 text-xs font-bold text-[#6B4226]"
                      >
                        {copiedKey ? <Check className="h-3.5 w-3.5 text-[#1E6B45]" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedKey ? 'Copiado' : 'Copiar clave actual'}
                      </button>
                      <button
                        type="button"
                        onClick={handleHideKey}
                        className="text-xs font-semibold text-[#6E5849]"
                      >
                        Ocultar
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleRevealKey}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-[#6B4226] underline underline-offset-4 hover:text-[#4D2E1A]"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Ver y respaldar mi clave privada actual ahora
                  </button>
                )}
                {askKeyPass && internalProfile?.ownerType === 'password' && !revealedKey && (
                  <div className="flex items-center gap-2 mt-2">
                    <input
                      type="password"
                      value={keyPassInput}
                      onChange={(e) => setKeyPassInput(e.target.value)}
                      placeholder="Confirma tu contraseña..."
                      className="flex-1 rounded-lg border border-[#D8C9B6] bg-white px-3 py-1.5 text-xs text-[#2C1B12]"
                    />
                    <button
                      type="button"
                      onClick={handleRevealKey}
                      className="btn-25d-primary rounded-lg px-3 py-1.5 text-xs font-bold"
                    >
                      Mostrar
                    </button>
                  </div>
                )}
              </div>
            </div>

            <form onSubmit={handleConfirmRotateWallet} className="space-y-4">
              <label className="flex items-start gap-3 rounded-xl border border-[#DFD2C0] bg-white p-3.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rotateAckChecked}
                  onChange={(e) => setRotateAckChecked(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded accent-[#912018]"
                />
                <span className="text-xs text-[#2C1B12] leading-relaxed font-medium">
                  Confirmo que ya guardé la clave privada de mi billetera actual para no perderla y
                  acepto que soy absolutamente responsable de mis claves y fondos, eximiendo de
                  toda responsabilidad a la plataforma.
                </span>
              </label>

              {internalProfile?.ownerType === 'password' && (
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#6E5849]">
                    Confirma la contraseña de tu cuenta para autorizar el cambio
                  </label>
                  <input
                    type="password"
                    value={rotatePassword}
                    onChange={(e) => setRotatePassword(e.target.value)}
                    placeholder="Tu contraseña actual"
                    className="w-full rounded-xl border border-[#D8C9B6] bg-white px-3.5 py-2.5 text-sm text-[#2C1B12] focus:outline-none focus:border-[#6B4226]"
                  />
                </div>
              )}

              {rotateError && (
                <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-3.5 py-2.5 text-xs text-[#912018]">
                  {rotateError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  disabled={rotating}
                  onClick={() => setRotateModalOpen(false)}
                  className="btn-25d-secondary rounded-xl px-4 py-2.5 text-sm font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={rotating || !rotateAckChecked}
                  className="rounded-xl bg-[#B42318] text-white px-4 py-2.5 text-sm font-bold hover:bg-[#912018] disabled:opacity-45 transition-colors"
                >
                  {rotating ? 'Cambiando billetera...' : 'Cambiar a Billetera Nueva'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
