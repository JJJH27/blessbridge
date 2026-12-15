import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ethers } from 'ethers';
import {
  AlertTriangle,
  CandlestickChart,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Edit3,
  ExternalLink,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Wallet,
} from 'lucide-react';
import type {
  Erc20TokenInfo,
  EvmNetwork,
  ExchangeAssetDescriptor,
  ExchangeConfig,
  ExchangePair,
  PlatformCatalogToken,
  SolidityCompileResult,
  SolidityCompilerProfile,
} from '../types/blockchain';
import { encryptedPost } from '../lib/cryptoClient';
import {
  getEffectiveChainLogo,
  getKnownTokenLogo,
  resolveMediaUri,
} from '../lib/chainLogos';
import {
  BLESS_EXCHANGE_ABI,
  generateBlessOrderBookExchangeSolidity,
} from '../lib/exchangeContractTemplate';

interface AdminExchangeSectionProps {
  adminToken: string;
  networks: EvmNetwork[];
  address: string | null;
  walletChainId: number | null;
  onOpenWalletModal: () => void;
  getBrowserProviderAndSigner: () => Promise<{
    browserProvider: ethers.BrowserProvider;
    signer: ethers.JsonRpcSigner;
  }>;
  switchOrAddNetwork: (network: EvmNetwork) => Promise<void>;
}

type AssetPickMode = 'platform' | 'native' | 'custom_contract';

async function waitForAdminExchangeTxSafe(
  browserProvider: ethers.BrowserProvider,
  txHash: string,
  chainId: number,
  timeoutMs = 120_000
): Promise<{ status: number; blockNumber: number; contractAddress?: string | null }> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const receipt = await browserProvider.getTransactionReceipt(txHash);
      if (receipt) {
        return {
          status: receipt.status ?? 1,
          blockNumber: receipt.blockNumber ?? 0,
          contractAddress: receipt.contractAddress || null,
        };
      }
    } catch {
      // fall back to backend receipt endpoint
    }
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
        };
        if (data.confirmed) {
          return {
            status: data.status ?? 1,
            blockNumber: data.blockNumber ?? 0,
            contractAddress: null,
          };
        }
      }
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(
    `Tiempo de espera agotado confirmando la transacción ${txHash.slice(0, 10)}... Revisa el explorador.`
  );
}

function AssetBadgeIcon({
  logoUri,
  symbol,
  chainId,
}: {
  logoUri?: string;
  symbol: string;
  chainId?: number;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const resolved = resolveMediaUri(logoUri) || getKnownTokenLogo(symbol, chainId);

  if (resolved && !imgFailed) {
    return (
      <img
        src={resolved}
        alt={symbol}
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className="h-7 w-7 rounded-full border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0"
      />
    );
  }
  return (
    <div className="h-7 w-7 rounded-full border border-[#DFD3C3] bg-[#F6F1EA] flex items-center justify-center font-display text-[10px] font-bold text-[#6B4226] shrink-0">
      {(symbol || 'TK').slice(0, 3)}
    </div>
  );
}

export function AdminExchangeSection({
  adminToken,
  networks,
  address,
  walletChainId,
  onOpenWalletModal,
  getBrowserProviderAndSigner,
  switchOrAddNetwork,
}: AdminExchangeSectionProps) {
  const evmNetworks = useMemo(
    () => networks.filter((n) => n.active && n.chainType !== 'solana' && n.chainId !== 101),
    [networks]
  );

  const [config, setConfig] = useState<ExchangeConfig | null>(null);
  const [integrityValid, setIntegrityValid] = useState(true);
  const [platformTokens, setPlatformTokens] = useState<PlatformCatalogToken[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Fees state (stored in bps on backend, edited in % here; default 0.1%)
  const [buyFeePercent, setBuyFeePercent] = useState('0.1');
  const [sellFeePercent, setSellFeePercent] = useState('0.1');
  const [feeRecipient, setFeeRecipient] = useState('');
  const [savingFees, setSavingFees] = useState(false);
  const [syncingFeesOnChain, setSyncingFeesOnChain] = useState(false);

  // Selected chain for contract & pair setup
  const [selectedChainId, setSelectedChainId] = useState<number>(evmNetworks[0]?.chainId || 1);
  const [compilerProfile, setCompilerProfile] = useState<SolidityCompilerProfile>('0.8.20-modern');
  const [deployingContract, setDeployingContract] = useState(false);
  const [deployStep, setDeployStep] = useState('');
  const [existingContractInput, setExistingContractInput] = useState('');
  const [linkingContract, setLinkingContract] = useState(false);

  // Contract source viewer & optional editor state
  const [showContractCode, setShowContractCode] = useState(false);
  const [isEditingContract, setIsEditingContract] = useState(false);
  const [customContractSource, setCustomContractSource] = useState<string | null>(null);
  const [copiedContractCode, setCopiedContractCode] = useState(false);
  const [compilingPreview, setCompilingPreview] = useState(false);
  const [compilePreviewResult, setCompilePreviewResult] = useState<SolidityCompileResult | null>(null);

  // New Pair builder state
  const [baseMode, setBaseMode] = useState<AssetPickMode>('platform');
  const [basePlatformKey, setBasePlatformKey] = useState('');
  const [baseCustomAddr, setBaseCustomAddr] = useState('');
  const [baseCustomInfo, setBaseCustomInfo] = useState<Erc20TokenInfo | null>(null);
  const [baseLogoUri, setBaseLogoUri] = useState('');
  const [verifyingBase, setVerifyingBase] = useState(false);

  const [quoteMode, setQuoteMode] = useState<AssetPickMode>('native');
  const [quotePlatformKey, setQuotePlatformKey] = useState('');
  const [quoteCustomAddr, setQuoteCustomAddr] = useState('');
  const [quoteCustomInfo, setQuoteCustomInfo] = useState<Erc20TokenInfo | null>(null);
  const [quoteLogoUri, setQuoteLogoUri] = useState('');
  const [verifyingQuote, setVerifyingQuote] = useState(false);

  const [registerOnChainNow, setRegisterOnChainNow] = useState(true);
  const [savingPair, setSavingPair] = useState(false);
  const [busyPairId, setBusyPairId] = useState<string | null>(null);
  const [filterChainId, setFilterChainId] = useState<number | 'all'>('all');

  useEffect(() => {
    if (evmNetworks.length > 0 && !evmNetworks.some((n) => n.chainId === selectedChainId)) {
      setSelectedChainId(evmNetworks[0].chainId);
    }
  }, [evmNetworks, selectedChainId]);

  const selectedNetwork = useMemo(
    () => evmNetworks.find((n) => n.chainId === selectedChainId) || evmNetworks[0] || null,
    [evmNetworks, selectedChainId]
  );

  // Auto-select Solidity 0.5.17 Byzantium for Expanse Network
  useEffect(() => {
    if (!selectedNetwork) return;
    const isByzantium =
      selectedNetwork.chainId === 2 ||
      selectedNetwork.name.toLowerCase().includes('expanse') ||
      selectedNetwork.shortName.toLowerCase() === 'exp';
    setCompilerProfile(isByzantium ? '0.5.17-byzantium' : '0.8.20-modern');
  }, [selectedNetwork]);

  const defaultContractSource = useMemo(
    () => generateBlessOrderBookExchangeSolidity(compilerProfile),
    [compilerProfile]
  );
  const activeContractSource = customContractSource ?? defaultContractSource;
  const isCustomContractActive =
    customContractSource !== null && customContractSource !== defaultContractSource;

  const handleCopyContractCode = async () => {
    try {
      await navigator.clipboard.writeText(activeContractSource);
      setCopiedContractCode(true);
      setTimeout(() => setCopiedContractCode(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCompilePreviewContract = async () => {
    setCompilingPreview(true);
    setCompilePreviewResult(null);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/solidity/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: activeContractSource,
          optimizerEnabled: true,
          optimizerRuns: 200,
          compilerProfile,
          evmVersion: compilerProfile === '0.5.17-byzantium' ? 'byzantium' : 'paris',
        }),
      });
      const data = (await res.json()) as SolidityCompileResult & { error?: string };
      if (!res.ok && data.error) {
        throw new Error(data.error);
      }
      setCompilePreviewResult(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error compilando el contrato del Exchange.');
    } finally {
      setCompilingPreview(false);
    }
  };

  const loadExchangeAdminConfig = useCallback(async () => {
    if (!adminToken) return;
    setLoading(true);
    try {
      const res = await fetch('/api/admin/exchange/config', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          config: ExchangeConfig;
          integrityValid: boolean;
          platformTokens: PlatformCatalogToken[];
        };
        setConfig(data.config);
        setIntegrityValid(data.integrityValid);
        setPlatformTokens(data.platformTokens || []);
        setBuyFeePercent(((data.config.buyFeeBps ?? 10) / 100).toString());
        setSellFeePercent(((data.config.sellFeeBps ?? 10) / 100).toString());
        setFeeRecipient(data.config.feeRecipientAddress || address || '');
      }
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, [adminToken, address]);

  useEffect(() => {
    loadExchangeAdminConfig();
  }, [loadExchangeAdminConfig]);

  const chainContract = useMemo(() => {
    if (!config || !selectedNetwork) return null;
    return config.contractsByChain[String(selectedNetwork.chainId)] || null;
  }, [config, selectedNetwork]);

  const chainPlatformErc20s = useMemo(
    () =>
      platformTokens.filter(
        (t) => t.chainId === selectedNetwork?.chainId && t.assetKind === 'erc20'
      ),
    [platformTokens, selectedNetwork]
  );

  useEffect(() => {
    if (chainPlatformErc20s.length > 0) {
      if (!chainPlatformErc20s.some((t) => t.id === basePlatformKey)) {
        setBasePlatformKey(chainPlatformErc20s[0].id);
      }
      if (!chainPlatformErc20s.some((t) => t.id === quotePlatformKey)) {
        setQuotePlatformKey(
          chainPlatformErc20s[1]?.id || chainPlatformErc20s[0].id
        );
      }
    } else {
      setBasePlatformKey('');
      setQuotePlatformKey('');
      if (baseMode === 'platform') setBaseMode('custom_contract');
    }
  }, [chainPlatformErc20s, basePlatformKey, quotePlatformKey, baseMode]);

  const handleSaveFees = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);

    const buyPct = Number(buyFeePercent);
    const sellPct = Number(sellFeePercent);
    if (!Number.isFinite(buyPct) || buyPct < 0 || buyPct > 5) {
      setErrorMsg('La comisión de compra debe estar entre 0% y 5%.');
      return;
    }
    if (!Number.isFinite(sellPct) || sellPct < 0 || sellPct > 5) {
      setErrorMsg('La comisión de venta debe estar entre 0% y 5%.');
      return;
    }

    const buyFeeBps = Math.round(buyPct * 100);
    const sellFeeBps = Math.round(sellPct * 100);

    setSavingFees(true);
    try {
      const resp = await encryptedPost<{ ok: boolean; config: ExchangeConfig }>(
        '/api/admin/exchange/fees',
        {
          buyFeeBps,
          sellFeeBps,
          feeRecipientAddress: feeRecipient.trim(),
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setConfig(resp.config);
      setStatusMsg(
        `Comisiones cifradas guardadas: Compra ${(buyFeeBps / 100).toFixed(2)}% · Venta ${(sellFeeBps / 100).toFixed(2)}%.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error guardando comisiones del Exchange.');
    } finally {
      setSavingFees(false);
    }
  };

  const handleSyncFeesOnChain = async () => {
    if (!selectedNetwork || !chainContract) return;
    if (!address) {
      onOpenWalletModal();
      return;
    }
    const targetRecipient = feeRecipient.trim() || address;
    if (!ethers.isAddress(targetRecipient)) {
      setErrorMsg('Ingresa una dirección receptora 0x válida antes de sincronizar on-chain.');
      return;
    }
    const buyFeeBps = Math.round(Number(buyFeePercent) * 100);
    const sellFeeBps = Math.round(Number(sellFeePercent) * 100);

    setSyncingFeesOnChain(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      if (walletChainId !== selectedNetwork.chainId) {
        await switchOrAddNetwork(selectedNetwork);
      }
      const { browserProvider, signer } = await getBrowserProviderAndSigner();
      const contract = new ethers.Contract(chainContract.contractAddress, BLESS_EXCHANGE_ABI, signer);
      const tx = (await contract.setFees(
        buyFeeBps,
        sellFeeBps,
        ethers.getAddress(targetRecipient)
      )) as ethers.ContractTransactionResponse;
      const feeReceipt = await waitForAdminExchangeTxSafe(
        browserProvider,
        tx.hash,
        selectedNetwork.chainId
      );
      if (feeReceipt.status !== 1) {
        throw new Error('La actualización de comisiones fue revertida on-chain.');
      }
      const resp = await encryptedPost<{ ok: boolean; config: ExchangeConfig }>(
        '/api/admin/exchange/fees',
        { buyFeeBps, sellFeeBps, feeRecipientAddress: ethers.getAddress(targetRecipient) },
        { Authorization: `Bearer ${adminToken}` }
      );
      setConfig(resp.config);
      setStatusMsg(
        `Comisiones actualizadas on-chain en ${selectedNetwork.name} (Tx ${tx.hash.slice(0, 10)}...).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudieron sincronizar las comisiones on-chain.');
    } finally {
      setSyncingFeesOnChain(false);
    }
  };

  const handleDeployExchangeContract = async () => {
    if (!selectedNetwork) return;
    if (!address) {
      onOpenWalletModal();
      return;
    }
    const effectiveRecipient =
      feeRecipient.trim() && ethers.isAddress(feeRecipient.trim())
        ? ethers.getAddress(feeRecipient.trim())
        : ethers.getAddress(address);

    const buyFeeBps = Math.max(0, Math.min(500, Math.round(Number(buyFeePercent) * 100)));
    const sellFeeBps = Math.max(0, Math.min(500, Math.round(Number(sellFeePercent) * 100)));

    setDeployingContract(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setDeployStep('1/3 · Compilando contrato seguro BlessOrderBookExchange...');
    try {
      const source = activeContractSource;
      const compileRes = await fetch('/api/solidity/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          optimizerEnabled: true,
          optimizerRuns: 200,
          compilerProfile,
          evmVersion: compilerProfile === '0.5.17-byzantium' ? 'byzantium' : 'paris',
        }),
      });
      const compiled = (await compileRes.json()) as SolidityCompileResult & { error?: string };
      if (!compileRes.ok || !compiled.success || !compiled.contracts?.[0]) {
        const firstErr = compiled.diagnostics?.find((d) => d.severity === 'error')?.message;
        throw new Error(firstErr || compiled.error || 'Error compilando BlessOrderBookExchange.');
      }

      const artifact =
        compiled.contracts.find((c) => c.contractName === 'BlessOrderBookExchange') ||
        compiled.contracts[0];

      setDeployStep(`2/3 · Cambiando wallet a ${selectedNetwork.name} y confirmando despliegue...`);
      if (walletChainId !== selectedNetwork.chainId) {
        await switchOrAddNetwork(selectedNetwork);
      }
      const { browserProvider, signer } = await getBrowserProviderAndSigner();
      const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
      const deployed = await factory.deploy(buyFeeBps, sellFeeBps, effectiveRecipient);
      const deployTxHash = deployed.deploymentTransaction()?.hash || '';
      setDeployStep(`2/3 · Esperando confirmación on-chain en ${selectedNetwork.name}...`);
      let contractAddress = await deployed.getAddress();
      if (deployTxHash) {
        const deployReceipt = await waitForAdminExchangeTxSafe(
          browserProvider,
          deployTxHash,
          selectedNetwork.chainId
        );
        if (deployReceipt.status !== 1) {
          throw new Error('El despliegue del contrato BlessOrderBookExchange fue revertido en la red.');
        }
        if (deployReceipt.contractAddress && ethers.isAddress(deployReceipt.contractAddress)) {
          contractAddress = ethers.getAddress(deployReceipt.contractAddress);
        }
      }

      setDeployStep('3/3 · Verificando y sellando contrato en la bóveda cifrada...');
      const saveResp = await encryptedPost<{ ok: boolean; config: ExchangeConfig }>(
        '/api/admin/exchange/contract',
        {
          chainId: selectedNetwork.chainId,
          contractAddress,
          compilerProfile,
          deployTxHash,
          deployedBy: address,
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setConfig(saveResp.config);
      setFeeRecipient(effectiveRecipient);
      const existingChainPairs = saveResp.config.pairs.filter(
        (p) => p.chainId === selectedNetwork.chainId
      );
      setStatusMsg(
        existingChainPairs.length > 0
          ? `Contrato Web3 Exchange desplegado y verificado en ${selectedNetwork.name}: ${contractAddress}. Recuerda presionar "Autorizar On-Chain" en tus ${existingChainPairs.length} par(es) existentes para habilitarlos en este nuevo contrato.`
          : `Contrato Web3 Exchange desplegado y verificado en ${selectedNetwork.name}: ${contractAddress}`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Error desplegando el contrato del Exchange.'
      );
    } finally {
      setDeployingContract(false);
      setDeployStep('');
    }
  };

  const handleLinkExistingContract = async () => {
    if (!selectedNetwork || !existingContractInput.trim()) return;
    setLinkingContract(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const resp = await encryptedPost<{ ok: boolean; config: ExchangeConfig }>(
        '/api/admin/exchange/contract',
        {
          chainId: selectedNetwork.chainId,
          contractAddress: existingContractInput.trim(),
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setConfig(resp.config);
      setExistingContractInput('');
      setStatusMsg(`Contrato Exchange verificado y vinculado en ${selectedNetwork.name}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error vinculando el contrato Exchange.');
    } finally {
      setLinkingContract(false);
    }
  };

  const verifyExternalToken = async (
    tokenAddress: string,
    target: 'base' | 'quote'
  ) => {
    if (!selectedNetwork || !tokenAddress.trim()) return;
    if (target === 'base') {
      setVerifyingBase(true);
      setBaseCustomInfo(null);
    } else {
      setVerifyingQuote(true);
      setQuoteCustomInfo(null);
    }
    setErrorMsg(null);
    try {
      const res = await fetch('/api/rpc/token-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: selectedNetwork.chainId,
          tokenAddress: tokenAddress.trim(),
        }),
      });
      const data = (await res.json()) as Erc20TokenInfo & { error?: string };
      if (!res.ok) throw new Error(data.error || 'No se pudo verificar el contrato ERC-20.');
      if (target === 'base') {
        setBaseCustomInfo(data);
      } else {
        setQuoteCustomInfo(data);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error verificando token ERC-20.');
    } finally {
      if (target === 'base') setVerifyingBase(false);
      else setVerifyingQuote(false);
    }
  };

  const buildAssetDescriptor = (side: 'base' | 'quote'): ExchangeAssetDescriptor | null => {
    if (!selectedNetwork) return null;
    const mode = side === 'base' ? baseMode : quoteMode;
    const platformKey = side === 'base' ? basePlatformKey : quotePlatformKey;
    const customAddr = side === 'base' ? baseCustomAddr : quoteCustomAddr;
    const customInfo = side === 'base' ? baseCustomInfo : quoteCustomInfo;
    const customLogo = side === 'base' ? baseLogoUri : quoteLogoUri;

    if (mode === 'native') {
      return {
        assetKind: 'native',
        tokenAddress: 'NATIVE',
        symbol: selectedNetwork.nativeCurrency.symbol,
        name: selectedNetwork.nativeCurrency.name,
        decimals: selectedNetwork.nativeCurrency.decimals || 18,
        logoUri: customLogo.trim() || selectedNetwork.logoUri || undefined,
      };
    }

    if (mode === 'platform') {
      const picked = chainPlatformErc20s.find((t) => t.id === platformKey);
      if (!picked) return null;
      return {
        assetKind: 'erc20',
        tokenAddress: picked.tokenAddress,
        symbol: picked.symbol,
        name: picked.name,
        decimals: picked.decimals,
        logoUri: customLogo.trim() || picked.logoUri || undefined,
      };
    }

    if (!ethers.isAddress(customAddr.trim())) return null;
    return {
      assetKind: 'erc20',
      tokenAddress: ethers.getAddress(customAddr.trim()),
      symbol: customInfo?.symbol || 'TKN',
      name: customInfo?.name || 'Token ERC-20',
      decimals: customInfo?.decimals ?? 18,
      logoUri: customLogo.trim() || undefined,
    };
  };

  const registerPairOnContract = async (
    net: EvmNetwork,
    contractAddress: string,
    base: ExchangeAssetDescriptor,
    quote: ExchangeAssetDescriptor,
    active: boolean
  ) => {
    if (!address) {
      onOpenWalletModal();
      throw new Error('Conecta tu wallet de administrador para autorizar el par on-chain.');
    }
    if (walletChainId !== net.chainId) {
      await switchOrAddNetwork(net);
    }
    const { browserProvider, signer } = await getBrowserProviderAndSigner();
    const exchange = new ethers.Contract(contractAddress, BLESS_EXCHANGE_ABI, signer);
    const baseAddr = base.assetKind === 'native' ? ethers.ZeroAddress : ethers.getAddress(base.tokenAddress);
    const quoteAddr = quote.assetKind === 'native' ? ethers.ZeroAddress : ethers.getAddress(quote.tokenAddress);
    const tx = (await exchange.configurePair(
      baseAddr,
      quoteAddr,
      base.decimals,
      quote.decimals,
      active
    )) as ethers.ContractTransactionResponse;
    const pairReceipt = await waitForAdminExchangeTxSafe(browserProvider, tx.hash, net.chainId);
    if (pairReceipt.status !== 1) {
      throw new Error('La autorización on-chain del par (configurePair) fue revertida en la red.');
    }
    return tx.hash;
  };

  const handleCreatePair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNetwork) return;
    setErrorMsg(null);
    setStatusMsg(null);

    const base = buildAssetDescriptor('base');
    const quote = buildAssetDescriptor('quote');
    if (!base || !quote) {
      setErrorMsg('Completa correctamente los activos Base y Cotización antes de guardar el par.');
      return;
    }
    if (
      base.assetKind === quote.assetKind &&
      base.tokenAddress.toLowerCase() === quote.tokenAddress.toLowerCase()
    ) {
      setErrorMsg('El activo Base y el activo de Cotización deben ser diferentes.');
      return;
    }

    setSavingPair(true);
    try {
      // First verify and save via backend (which reads real on-chain decimals/symbol/name for any external contract)
      const saveResp = await encryptedPost<{
        ok: boolean;
        pair: ExchangePair;
        config: ExchangeConfig;
      }>(
        '/api/admin/exchange/pairs',
        {
          chainId: selectedNetwork.chainId,
          base,
          quote,
          active: true,
          onChainRegistered: false,
        },
        { Authorization: `Bearer ${adminToken}` }
      );

      let finalConfig = saveResp.config;
      let onChainNote = '';

      if (registerOnChainNow && chainContract) {
        const txHash = await registerPairOnContract(
          selectedNetwork,
          chainContract.contractAddress,
          saveResp.pair.base,
          saveResp.pair.quote,
          true
        );
        const confirmResp = await encryptedPost<{
          ok: boolean;
          pair: ExchangePair;
          config: ExchangeConfig;
        }>(
          '/api/admin/exchange/pairs',
          {
            id: saveResp.pair.id,
            chainId: selectedNetwork.chainId,
            base: saveResp.pair.base,
            quote: saveResp.pair.quote,
            active: true,
            onChainRegistered: true,
          },
          { Authorization: `Bearer ${adminToken}` }
        );
        finalConfig = confirmResp.config;
        onChainNote = ` y autorizado on-chain (Tx ${txHash.slice(0, 10)}...)`;
      }

      setConfig(finalConfig);
      setBaseCustomAddr('');
      setBaseCustomInfo(null);
      setBaseLogoUri('');
      setQuoteCustomAddr('');
      setQuoteCustomInfo(null);
      setQuoteLogoUri('');
      setStatusMsg(
        `Par ${saveResp.pair.base.symbol}/${saveResp.pair.quote.symbol} creado en ${selectedNetwork.name}${onChainNote}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error configurando el par del Exchange.');
    } finally {
      setSavingPair(false);
    }
  };

  const handleTogglePairActive = async (pair: ExchangePair) => {
    setBusyPairId(pair.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const nextActive = !pair.active;
      const net = evmNetworks.find((n) => n.chainId === pair.chainId);
      const contractInfo = config?.contractsByChain[String(pair.chainId)];
      let onChainRegistered = pair.onChainRegistered;

      if (net && contractInfo && address) {
        await registerPairOnContract(net, contractInfo.contractAddress, pair.base, pair.quote, nextActive);
        onChainRegistered = true;
      }

      const resp = await encryptedPost<{ ok: boolean; config: ExchangeConfig }>(
        '/api/admin/exchange/pairs',
        {
          id: pair.id,
          chainId: pair.chainId,
          base: pair.base,
          quote: pair.quote,
          active: nextActive,
          onChainRegistered,
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setConfig(resp.config);
      setStatusMsg(
        `Par ${pair.base.symbol}/${pair.quote.symbol} ${nextActive ? 'habilitado' : 'ocultado'} en el Exchange.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error actualizando el estado del par.');
    } finally {
      setBusyPairId(null);
    }
  };

  const handleRegisterExistingPairOnChain = async (pair: ExchangePair) => {
    const net = evmNetworks.find((n) => n.chainId === pair.chainId);
    const contractInfo = config?.contractsByChain[String(pair.chainId)];
    if (!net || !contractInfo) {
      setErrorMsg('Primero despliega o vincula el contrato Exchange en esa red.');
      return;
    }
    setBusyPairId(pair.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const txHash = await registerPairOnContract(
        net,
        contractInfo.contractAddress,
        pair.base,
        pair.quote,
        pair.active
      );
      const resp = await encryptedPost<{ ok: boolean; config: ExchangeConfig }>(
        '/api/admin/exchange/pairs',
        {
          id: pair.id,
          chainId: pair.chainId,
          base: pair.base,
          quote: pair.quote,
          active: pair.active,
          onChainRegistered: true,
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setConfig(resp.config);
      setStatusMsg(
        `Par ${pair.base.symbol}/${pair.quote.symbol} autorizado on-chain en ${net.name} (Tx ${txHash.slice(0, 10)}...).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error registrando par on-chain.');
    } finally {
      setBusyPairId(null);
    }
  };

  const handleDeletePair = async (pair: ExchangePair) => {
    setBusyPairId(pair.id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/admin/exchange/pairs/${pair.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = (await res.json()) as { ok?: boolean; config?: ExchangeConfig; error?: string };
      if (!res.ok || !data.config) {
        throw new Error(data.error || 'No se pudo eliminar el par.');
      }
      setConfig(data.config);
      setStatusMsg(`Par ${pair.base.symbol}/${pair.quote.symbol} eliminado del listado.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error eliminando par.');
    } finally {
      setBusyPairId(null);
    }
  };

  const displayedPairs = useMemo(() => {
    const all = config?.pairs || [];
    if (filterChainId === 'all') return all;
    return all.filter((p) => p.chainId === filterChainId);
  }, [config, filterChainId]);

  const renderAssetPicker = (side: 'base' | 'quote', title: string) => {
    const mode = side === 'base' ? baseMode : quoteMode;
    const setMode = side === 'base' ? setBaseMode : setQuoteMode;
    const platformKey = side === 'base' ? basePlatformKey : quotePlatformKey;
    const setPlatformKey = side === 'base' ? setBasePlatformKey : setQuotePlatformKey;
    const customAddr = side === 'base' ? baseCustomAddr : quoteCustomAddr;
    const setCustomAddr = side === 'base' ? setBaseCustomAddr : setQuoteCustomAddr;
    const customInfo = side === 'base' ? baseCustomInfo : quoteCustomInfo;
    const setCustomInfo = side === 'base' ? setBaseCustomInfo : setQuoteCustomInfo;
    const logoVal = side === 'base' ? baseLogoUri : quoteLogoUri;
    const setLogoVal = side === 'base' ? setBaseLogoUri : setQuoteLogoUri;
    const verifying = side === 'base' ? verifyingBase : verifyingQuote;
    const selectedPlatformToken = chainPlatformErc20s.find((t) => t.id === platformKey);

    return (
      <div className="surface-25d rounded-xl p-4 space-y-3 border border-[#D4C3B0]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-[#6B4226]">{title}</span>
          <span className="text-[11px] text-[#6E5849]">
            {selectedNetwork?.name || 'Red'}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => setMode('platform')}
            disabled={chainPlatformErc20s.length === 0}
            className={`rounded-lg px-2 py-2 text-[11px] font-bold transition-colors whitespace-nowrap ${
              mode === 'platform'
                ? 'btn-25d-primary'
                : 'btn-25d-secondary text-[#4D2E1A]'
            }`}
          >
            Plataforma ({chainPlatformErc20s.length})
          </button>
          <button
            type="button"
            onClick={() => setMode('native')}
            className={`rounded-lg px-2 py-2 text-[11px] font-bold transition-colors whitespace-nowrap ${
              mode === 'native'
                ? 'btn-25d-primary'
                : 'btn-25d-secondary text-[#4D2E1A]'
            }`}
          >
            Nativa ({selectedNetwork?.nativeCurrency.symbol || 'ETH'})
          </button>
          <button
            type="button"
            onClick={() => setMode('custom_contract')}
            className={`rounded-lg px-2 py-2 text-[11px] font-bold transition-colors whitespace-nowrap ${
              mode === 'custom_contract'
                ? 'btn-25d-primary'
                : 'btn-25d-secondary text-[#4D2E1A]'
            }`}
          >
            Por Contrato
          </button>
        </div>

        {mode === 'platform' && (
          <div className="space-y-2">
            {chainPlatformErc20s.length === 0 ? (
              <p className="text-xs text-[#6E5849]">
                No hay tokens creados en esta plataforma para {selectedNetwork?.name}. Puedes elegir
                Moneda Nativa o ingresar cualquier contrato externo.
              </p>
            ) : (
              <>
                <select
                  value={platformKey}
                  onChange={(e) => setPlatformKey(e.target.value)}
                  className="input-25d w-full rounded-xl px-3 py-2 text-xs font-medium"
                >
                  {chainPlatformErc20s.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.symbol} — {t.name} ({t.tokenAddress.slice(0, 8)}...{t.tokenAddress.slice(-4)})
                    </option>
                  ))}
                </select>
                {selectedPlatformToken && (
                  <div className="flex items-center gap-2.5 rounded-xl bg-[#FAF6F0] border border-[#E5D9CA] px-3 py-2">
                    <AssetBadgeIcon
                      logoUri={logoVal || selectedPlatformToken.logoUri}
                      symbol={selectedPlatformToken.symbol}
                      chainId={selectedPlatformToken.chainId}
                    />
                    <div className="min-w-0 text-xs">
                      <p className="font-bold text-[#2C1B12] truncate">
                        {selectedPlatformToken.name} ({selectedPlatformToken.symbol})
                      </p>
                      <p className="font-mono text-[11px] text-[#6E5849] truncate">
                        {selectedPlatformToken.tokenAddress}
                      </p>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {mode === 'native' && selectedNetwork && (
          <div className="flex items-center gap-2.5 rounded-xl bg-[#FAF6F0] border border-[#E5D9CA] px-3 py-2.5">
            <AssetBadgeIcon
              logoUri={logoVal || getEffectiveChainLogo(selectedNetwork)}
              symbol={selectedNetwork.nativeCurrency.symbol}
              chainId={selectedNetwork.chainId}
            />
            <div className="text-xs">
              <p className="font-bold text-[#2C1B12]">
                Moneda Nativa · {selectedNetwork.nativeCurrency.name} ({selectedNetwork.nativeCurrency.symbol})
              </p>
              <p className="text-[#6E5849]">
                {selectedNetwork.nativeCurrency.decimals} decimales · Custodia directa en contrato Exchange
              </p>
            </div>
          </div>
        )}

        {mode === 'custom_contract' && (
          <div className="space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={customAddr}
                onChange={(e) => {
                  setCustomAddr(e.target.value);
                  setCustomInfo(null);
                }}
                placeholder="Dirección ERC-20 en esta cadena (0x...)"
                className="input-25d flex-1 rounded-xl px-3 py-2 font-mono text-xs"
              />
              <button
                type="button"
                disabled={verifying || !customAddr.trim()}
                onClick={() => verifyExternalToken(customAddr, side)}
                className="btn-25d-secondary rounded-xl px-3 py-2 text-xs font-semibold whitespace-nowrap"
              >
                {verifying ? 'Leyendo...' : 'Verificar'}
              </button>
            </div>
            {customInfo && (
              <div className="flex items-center gap-2.5 rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] px-3 py-2 text-xs text-[#1E563B]">
                <AssetBadgeIcon
                  logoUri={logoVal}
                  symbol={customInfo.symbol}
                  chainId={selectedNetwork?.chainId}
                />
                <div className="min-w-0">
                  <p className="font-bold truncate">
                    {customInfo.name} ({customInfo.symbol}) · {customInfo.decimals} decimales
                  </p>
                  <p className="font-mono text-[11px] truncate">{customInfo.address}</p>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="space-y-1">
          <label className="block text-[11px] font-semibold text-[#6E5849]">
            Icono / Imagen personalizada (Opcional · HTTPS o ipfs://)
          </label>
          <input
            type="text"
            value={logoVal}
            onChange={(e) => setLogoVal(e.target.value)}
            placeholder="https://... o ipfs://... (si se deja vacío usa el icono del token/red)"
            className="input-25d w-full rounded-xl px-3 py-1.5 font-mono text-[11px]"
          />
        </div>
      </div>
    );
  };

  return (
    <section className="surface-25d rounded-2xl p-6 space-y-6">
      <div className="pb-4 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <CandlestickChart className="h-6 w-6 text-[#6B4226]" />
          <div>
            <h2 className="font-display text-xl font-bold text-[#2C1B12]">
              Exchange Web3 (Libro de Órdenes On-Chain · Pares y Comisiones)
            </h2>
            <p className="text-sm text-[#6E5849]">
              Despliega el contrato no-custodial del Exchange por red, configura comisiones de compra
              y venta (por defecto 0.1%) y define los pares disponibles con tokens de la plataforma,
              monedas nativas o cualquier contrato ERC-20 externo.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={loadExchangeAdminConfig}
          className="btn-25d-secondary flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold whitespace-nowrap"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Actualizar Exchange
        </button>
      </div>

      {!integrityValid && (
        <div className="rounded-xl border border-[#B42318]/40 bg-[#FEF3F2] px-4 py-3 text-xs text-[#912018] flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Advertencia: La bóveda cifrada del Exchange presentó una inconsistencia de firma HMAC.
        </div>
      )}

      {statusMsg && (
        <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] px-4 py-3 text-xs text-[#1E563B] flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span className="break-all">{statusMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-xs text-[#912018] flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* 1. Comisiones de Compra y Venta (Cifradas + Sincronización On-Chain) */}
      <form
        onSubmit={handleSaveFees}
        className="surface-inset-25d rounded-2xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-[#2C1B12]">
              1. Comisiones del Exchange (Compra y Venta · Cifradas AES-256-GCM)
            </h3>
            <p className="text-xs text-[#6E5849]">
              Por defecto 0.1% en compra y 0.1% en venta. El contrato impone un tope máximo inmutable
              del 5% para proteger a los usuarios.
            </p>
          </div>
          <span className="text-xs text-[#1E6B45] font-semibold flex items-center gap-1">
            <ShieldCheck className="h-4 w-4" />
            Tope on-chain 5% max
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1">
            <label className="block text-xs font-semibold text-[#4D2E1A]">
              Comisión de Compra (%)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="5"
              value={buyFeePercent}
              onChange={(e) => setBuyFeePercent(e.target.value)}
              className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-semibold text-[#4D2E1A]">
              Comisión de Venta (%)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="5"
              value={sellFeePercent}
              onChange={(e) => setSellFeePercent(e.target.value)}
              className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-semibold text-[#4D2E1A]">
              Dirección Receptora de Comisiones (EVM 0x...)
            </label>
            <input
              type="text"
              value={feeRecipient}
              onChange={(e) => setFeeRecipient(e.target.value)}
              placeholder={address || '0x...'}
              className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={savingFees}
            className="btn-25d-primary flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap"
          >
            <Save className="h-4 w-4" />
            {savingFees ? 'Guardando...' : 'Guardar Comisiones en Bóveda'}
          </button>

          {chainContract && (
            <button
              type="button"
              disabled={syncingFeesOnChain}
              onClick={handleSyncFeesOnChain}
              className="btn-25d-secondary flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap"
            >
              <Lock className="h-4 w-4 text-[#6B4226]" />
              {syncingFeesOnChain
                ? 'Firmando actualización...'
                : `Aplicar On-Chain en ${selectedNetwork?.shortName || 'Red'}`}
            </button>
          )}
        </div>
      </form>

      {/* 2. Selector de Cadena y Contrato Inteligente del Exchange */}
      <div className="surface-inset-25d rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-bold text-[#2C1B12]">
              2. Contrato Inteligente Web3 por Cadena (BlessOrderBookExchange)
            </h3>
            <p className="text-xs text-[#6E5849]">
              Cada cadena requiere su contrato de libro de órdenes on-chain (escrow no custodial con
              ReentrancyGuard, compatibilidad ERC-20 universal, bóveda personal para envío directo sin
              transferFrom y cancelación garantizada por el maker).
            </p>
          </div>
          {!address && (
            <button
              type="button"
              onClick={onOpenWalletModal}
              className="btn-25d-primary flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold whitespace-nowrap"
            >
              <Wallet className="h-4 w-4" />
              Conectar Wallet Admin
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1">
            <label className="block text-xs font-semibold text-[#4D2E1A]">
              Cadena EVM a Configurar
            </label>
            <select
              value={selectedChainId}
              onChange={(e) => setSelectedChainId(Number(e.target.value))}
              className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm font-semibold"
            >
              {evmNetworks.map((n) => {
                const hasContract = Boolean(config?.contractsByChain[String(n.chainId)]);
                return (
                  <option key={n.id} value={n.chainId}>
                    {n.name} (ID {n.chainId}) {hasContract ? '· Contrato Activo' : '· Sin Contrato'}
                  </option>
                );
              })}
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-semibold text-[#4D2E1A]">
              Perfil de Compilador Solidity
            </label>
            <select
              value={compilerProfile}
              onChange={(e) => {
                setCompilerProfile(e.target.value as SolidityCompilerProfile);
                setCustomContractSource(null);
                setCompilePreviewResult(null);
              }}
              className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm font-medium"
            >
              <option value="0.8.20-modern">Solidity ^0.8.20 (EVM Moderno · Estándar)</option>
              <option value="0.5.17-byzantium">
                Solidity 0.5.17 · EVM Byzantium (Expanse Network y redes clásicas)
              </option>
            </select>
          </div>
        </div>

        {/* Visor y Editor Opcional del Código Solidity del Contrato Exchange */}
        <div className="rounded-xl border border-[#D8C9B6] bg-[#FAF6F0] overflow-hidden">
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 bg-[#F3ECE2] border-b border-[#E3D6C6]">
            <button
              type="button"
              onClick={() => setShowContractCode((v) => !v)}
              className="flex items-center gap-2 text-xs font-bold text-[#2C1B12] hover:text-[#6B4226] transition-colors"
            >
              <Code2 className="h-4 w-4 text-[#6B4226]" />
              <span>
                Ver / Editar Código del Contrato Solidity ({compilerProfile === '0.5.17-byzantium' ? '0.5.17 Byzantium' : '^0.8.20'})
              </span>
              {isCustomContractActive && (
                <span className="rounded-md bg-[#8C4A1C] text-white px-2 py-0.5 text-[10px] font-bold">
                  Editado
                </span>
              )}
              {showContractCode ? (
                <ChevronUp className="h-4 w-4 text-[#6E5849]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#6E5849]" />
              )}
            </button>

            <div className="flex flex-wrap items-center gap-1.5">
              {showContractCode && (
                <>
                  <button
                    type="button"
                    onClick={() => setIsEditingContract((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      isEditingContract
                        ? 'bg-[#6B4226] text-white'
                        : 'btn-25d-secondary text-[#4D2E1A]'
                    }`}
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    {isEditingContract ? 'Edición Activa' : 'Editar Código'}
                  </button>
                  <button
                    type="button"
                    onClick={handleCompilePreviewContract}
                    disabled={compilingPreview}
                    className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold text-[#1E563B]"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {compilingPreview ? 'Compilando...' : 'Compilar y Auditar'}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyContractCode}
                    className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold text-[#4D2E1A]"
                  >
                    {copiedContractCode ? (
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
                  {isCustomContractActive && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomContractSource(null);
                        setCompilePreviewResult(null);
                      }}
                      className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold text-[#912018]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Restaurar Original
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {showContractCode && (
            <div className="p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6E5849]">
                <span>
                  {isEditingContract
                    ? 'Modo edición habilitado: cualquier cambio se compilará y desplegará al presionar "Desplegar Contrato Exchange".'
                    : 'Modo solo lectura. Presiona "Editar Código" si deseas modificar manualmente el contrato antes de desplegarlo.'}
                </span>
                <span className="font-mono">
                  {activeContractSource.split('\n').length} líneas
                </span>
              </div>

              <textarea
                value={activeContractSource}
                readOnly={!isEditingContract}
                onChange={(e) => {
                  setCustomContractSource(e.target.value);
                  setCompilePreviewResult(null);
                }}
                spellCheck={false}
                rows={18}
                className={`w-full rounded-xl border p-3 font-mono text-[11px] leading-relaxed focus:outline-none ${
                  isEditingContract
                    ? 'border-[#6B4226] bg-[#1E1713] text-[#F5EFE6]'
                    : 'border-[#DFD3C3] bg-[#251E1A] text-[#E6DDD2] cursor-default'
                }`}
              />

              {compilePreviewResult && (
                <div
                  className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-1.5 ${
                    compilePreviewResult.success
                      ? 'border-[#1E6B45]/30 bg-[#F0F9F4] text-[#1E563B]'
                      : 'border-[#B42318]/30 bg-[#FEF3F2] text-[#912018]'
                  }`}
                >
                  {compilePreviewResult.success ? (
                    <>
                      <p className="font-bold flex items-center gap-1.5">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        Compilación y auditoría exitosas ({compilePreviewResult.compilerVersion} · EVM{' '}
                        {compilePreviewResult.evmVersion})
                      </p>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px]">
                        {compilePreviewResult.contracts.map((c) => (
                          <span key={c.contractName}>
                            {c.contractName}: {c.bytecodeSizeBytes.toLocaleString()} / 24,576 bytes
                          </span>
                        ))}
                      </div>
                      {compilePreviewResult.audit && (
                        <p className="text-[11px]">
                          Auditoría automática: Críticos:{' '}
                          <strong>{compilePreviewResult.audit.summary.critical}</strong> · Altos:{' '}
                          <strong>{compilePreviewResult.audit.summary.high}</strong> · Medios:{' '}
                          <strong>{compilePreviewResult.audit.summary.medium}</strong> · Aprobados:{' '}
                          <strong>{compilePreviewResult.audit.summary.pass}</strong>
                        </p>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="font-bold flex items-center gap-1.5">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        Errores de compilación detectados:
                      </p>
                      <ul className="list-disc pl-5 space-y-0.5 font-mono text-[11px]">
                        {compilePreviewResult.diagnostics
                          .filter((d) => d.severity === 'error')
                          .slice(0, 5)
                          .map((d, idx) => (
                            <li key={idx}>
                              {d.line ? `Línea ${d.line}: ` : ''}
                              {d.message}
                            </li>
                          ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {chainContract ? (
          <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 text-xs text-[#1E563B]">
              <p className="font-bold flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4" />
                Contrato Exchange Activo en {selectedNetwork?.name}
              </p>
              <p className="font-mono break-all">{chainContract.contractAddress}</p>
            </div>
            <div className="flex items-center gap-2">
              {selectedNetwork?.explorerUrl && (
                <a
                  href={`${selectedNetwork.explorerUrl}/address/${chainContract.contractAddress}`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Explorador
                </a>
              )}
              <button
                type="button"
                disabled={deployingContract}
                onClick={handleDeployExchangeContract}
                className="btn-25d-secondary rounded-lg px-3 py-1.5 text-xs font-semibold"
              >
                {deployingContract ? deployStep || 'Desplegando...' : 'Desplegar Nuevo Contrato'}
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-end">
            <div>
              <button
                type="button"
                disabled={deployingContract || !selectedNetwork}
                onClick={handleDeployExchangeContract}
                className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold"
              >
                <Layers className="h-4 w-4" />
                {deployingContract
                  ? deployStep || 'Desplegando Contrato Exchange...'
                  : `Desplegar Contrato Exchange en ${selectedNetwork?.shortName || 'Red'}`}
              </button>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={existingContractInput}
                onChange={(e) => setExistingContractInput(e.target.value)}
                placeholder="O vincular contrato existente (0x...)"
                className="input-25d flex-1 rounded-xl px-3.5 py-2.5 font-mono text-xs"
              />
              <button
                type="button"
                disabled={linkingContract || !existingContractInput.trim()}
                onClick={handleLinkExistingContract}
                className="btn-25d-secondary rounded-xl px-4 py-2.5 text-xs font-bold whitespace-nowrap"
              >
                {linkingContract ? 'Verificando...' : 'Vincular'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 3. Crear Nuevo Par de Intercambio */}
      <form
        onSubmit={handleCreatePair}
        className="surface-inset-25d rounded-2xl p-5 space-y-4"
      >
        <div>
          <h3 className="font-display text-base font-bold text-[#2C1B12]">
            3. Agregar Par de Intercambio en {selectedNetwork?.name || 'la Red Seleccionada'}
          </h3>
          <p className="text-xs text-[#6E5849]">
            Elige el activo Base (el que se compra y vende) y el activo de Cotización (con el que se
            expresa el precio). Puedes usar tokens creados en esta plataforma con su icono, la moneda
            nativa o cualquier contrato ERC-20 existente en la cadena.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {renderAssetPicker('base', 'Activo Base (Ej. Token a Comprar/Vender)')}
          {renderAssetPicker('quote', 'Activo Cotización (Ej. Moneda de Precio)')}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#4D2E1A] cursor-pointer">
            <input
              type="checkbox"
              checked={registerOnChainNow && Boolean(chainContract)}
              disabled={!chainContract}
              onChange={(e) => setRegisterOnChainNow(e.target.checked)}
              className="h-4 w-4 accent-[#6B4226]"
            />
            <span>
              {chainContract
                ? `Autorizar este par directamente on-chain en el contrato de ${selectedNetwork?.shortName}`
                : 'Despliega primero el contrato Exchange arriba para autorizar pares on-chain'}
            </span>
          </label>

          <button
            type="submit"
            disabled={savingPair}
            className="btn-25d-primary flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            {savingPair ? 'Verificando y guardando par...' : 'Agregar Par al Exchange'}
          </button>
        </div>
      </form>

      {/* 4. Listado de Pares Configurados */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-base font-bold text-[#2C1B12]">
            Pares Configurados en el Exchange ({displayedPairs.length})
          </h3>
          <select
            value={filterChainId === 'all' ? 'all' : String(filterChainId)}
            onChange={(e) =>
              setFilterChainId(e.target.value === 'all' ? 'all' : Number(e.target.value))
            }
            className="input-25d rounded-xl px-3 py-1.5 text-xs font-semibold"
          >
            <option value="all">Todas las cadenas</option>
            {evmNetworks.map((n) => (
              <option key={n.id} value={n.chainId}>
                {n.name}
              </option>
            ))}
          </select>
        </div>

        {displayedPairs.length === 0 ? (
          <p className="text-sm text-[#6E5849]">
            Aún no hay pares configurados. Crea tu primer par arriba para que los usuarios puedan
            colocar órdenes de compra y venta en la sección Exchange.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E8DFD3] text-[#6E5849] text-xs">
                  <th className="py-2.5 pr-4 font-semibold">Par</th>
                  <th className="py-2.5 px-3 font-semibold">Cadena</th>
                  <th className="py-2.5 px-3 font-semibold">Contratos</th>
                  <th className="py-2.5 px-3 font-semibold">Estado On-Chain</th>
                  <th className="py-2.5 pl-3 font-semibold text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EDE4D8]">
                {displayedPairs.map((pair) => {
                  const net = evmNetworks.find((n) => n.chainId === pair.chainId);
                  const hasChainContract = Boolean(config?.contractsByChain[String(pair.chainId)]);
                  return (
                    <tr key={pair.id} className="hover:bg-[#FAF6F0]">
                      <td className="py-3 pr-4">
                        <div className="flex items-center gap-2.5">
                          <div className="flex -space-x-2">
                            <AssetBadgeIcon
                              logoUri={pair.base.logoUri}
                              symbol={pair.base.symbol}
                              chainId={pair.chainId}
                            />
                            <AssetBadgeIcon
                              logoUri={pair.quote.logoUri}
                              symbol={pair.quote.symbol}
                              chainId={pair.chainId}
                            />
                          </div>
                          <div>
                            <p className="font-bold text-[#2C1B12]">
                              {pair.base.symbol} / {pair.quote.symbol}
                            </p>
                            <p className="text-[11px] text-[#6E5849]">
                              {pair.base.name} · {pair.quote.name}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-xs font-medium text-[#4D2E1A]">
                        {net?.name || pair.chainName}
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] text-[#6E5849] space-y-0.5">
                        <div>
                          Base:{' '}
                          {pair.base.assetKind === 'native'
                            ? `Nativa (${pair.base.symbol})`
                            : `${pair.base.tokenAddress.slice(0, 8)}...${pair.base.tokenAddress.slice(-6)}`}
                        </div>
                        <div>
                          Cotiz.:{' '}
                          {pair.quote.assetKind === 'native'
                            ? `Nativa (${pair.quote.symbol})`
                            : `${pair.quote.tokenAddress.slice(0, 8)}...${pair.quote.tokenAddress.slice(-6)}`}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-xs">
                        {pair.onChainRegistered ? (
                          <span className="font-semibold text-[#1E6B45]">
                            Autorizado On-Chain
                          </span>
                        ) : hasChainContract ? (
                          <button
                            type="button"
                            disabled={busyPairId === pair.id}
                            onClick={() => handleRegisterExistingPairOnChain(pair)}
                            className="text-[#6B4226] font-bold underline hover:text-[#4D2E1A]"
                          >
                            Autorizar On-Chain ahora
                          </button>
                        ) : (
                          <span className="text-[#8C5A35]">Falta contrato en red</span>
                        )}
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs font-semibold">
                            <input
                              type="checkbox"
                              checked={pair.active}
                              disabled={busyPairId === pair.id}
                              onChange={() => handleTogglePairActive(pair)}
                              className="h-4 w-4 accent-[#6B4226]"
                            />
                            <span className={pair.active ? 'text-[#1E6B45]' : 'text-[#8C7666]'}>
                              {pair.active ? 'Activo' : 'Oculto'}
                            </span>
                          </label>
                          <button
                            type="button"
                            disabled={busyPairId === pair.id}
                            onClick={() => handleDeletePair(pair)}
                            aria-label="Eliminar par"
                            className="p-1.5 rounded-lg text-[#912018] hover:bg-[#FEF3F2]"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
