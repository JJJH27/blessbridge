import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ethers } from 'ethers';
import {
  AlertTriangle,
  CandlestickChart,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Coins,
  Copy,
  ExternalLink,
  Globe,
  Hammer,
  MessageCircle,
  RefreshCw,
  Rocket,
  Search,
  Send,
  Wallet,
  X,
} from 'lucide-react';
import type {
  AuditReport,
  CreatedPlatformToken,
  CustomErc20Config,
  CustomSolanaTokenConfig,
  EffectiveChainCreationFee,
  EvmNetwork,
  ExchangePair,
  SolidityCompileResult,
  TokenFactorySettings,
} from '../types/blockchain';
import { generateCustomErc20Solidity } from '../lib/solidityTemplates';
import { encryptedPost } from '../lib/cryptoClient';
import { getKnownTokenLogo, resolveMediaUri } from '../lib/chainLogos';
import { AuditFindingsList } from './AuditFindingsList';
import { NetworkSelectWithIcons } from './NetworkSelectWithIcons';
import {
  connectPhantomWallet,
  disconnectPhantomWallet,
  executeSolanaCreateTokenWithPhantom,
  getPhantomSolanaProvider,
  isSolanaNetworkLike,
  isValidSolanaAddressClient,
} from '../lib/solanaWallet';
import {
  SOLANA_SPL_TOKEN_PROGRAM_ID,
  SOLANA_TOKEN_2022_PROGRAM_ID,
  auditSolanaTokenConfig,
  generateSolanaTokenProgramSpec,
} from '../lib/solanaTokenTemplates';

function safeExternalHttpHref(raw?: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

interface TokenCreatorPanelProps {
  networks: EvmNetwork[];
  address: string | null;
  walletChainId: number | null;
  onOpenWalletModal: () => void;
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
  onNavigateToExchangePair?: (chainId: number, pairId: string) => void;
}

const BEHAVIOR_OPTIONS: Array<{
  key: keyof Pick<
    CustomErc20Config,
    | 'mintable'
    | 'burnable'
    | 'pausable'
    | 'capped'
    | 'taxable'
    | 'antiWhale'
    | 'blacklistable'
    | 'permit'
    | 'snapshot'
    | 'ownable'
  >;
  title: string;
  description: string;
}> = [
  {
    key: 'mintable',
    title: 'Acuñable (Mintable)',
    description: 'Permite al propietario emitir nuevos tokens después del despliegue inicial.',
  },
  {
    key: 'burnable',
    title: 'Quemable (Burnable)',
    description: 'Cualquier titular puede destruir sus tokens reduciendo el suministro total.',
  },
  {
    key: 'pausable',
    title: 'Pausable (Emergencia)',
    description: 'Habilita pausar y reanudar todas las transferencias ante incidentes.',
  },
  {
    key: 'capped',
    title: 'Suministro Máximo (Capped)',
    description: 'Fija un tope inmutable que jamás podrá superarse al acuñar.',
  },
  {
    key: 'taxable',
    title: 'Comisión en Transferencias',
    description: 'Aplica un porcentaje configurable (máx. 10%) enviado a una tesorería.',
  },
  {
    key: 'antiWhale',
    title: 'Límite Anti-Ballena (Max Tx)',
    description: 'Restringe el monto máximo transferible en una sola operación.',
  },
  {
    key: 'blacklistable',
    title: 'Lista de Bloqueo (Freeze)',
    description: 'Permite congelar cuentas comprometidas o maliciosas.',
  },
  {
    key: 'permit',
    title: 'Aprobación sin Gas (EIP-2612)',
    description: 'Soporta firmas off-chain permit() para aprobar gastos sin pagar gas previo.',
  },
  {
    key: 'snapshot',
    title: 'Instantáneas (Snapshots)',
    description: 'Registra saldos históricos por bloque para gobernanza o dividendos.',
  },
  {
    key: 'ownable',
    title: 'Control de Propietario (Ownable)',
    description: 'Permite transferir o renunciar formalmente a la propiedad del contrato.',
  },
];

const SOLANA_CONTRACT_OPTIONS: Array<{
  key: keyof Pick<
    CustomSolanaTokenConfig,
    | 'revokeMintAuthority'
    | 'enableFreezeAuthority'
    | 'immutableMetadata'
    | 'transferFeeEnabled'
    | 'mintCloseAuthority'
    | 'permanentDelegate'
    | 'nonTransferable'
    | 'defaultAccountFrozen'
  >;
  title: string;
  description: string;
  requiresToken2022: boolean;
}> = [
  {
    key: 'revokeMintAuthority',
    title: 'Revocar Mint Authority (Suministro Fijo)',
    description:
      'Revoca atómicamente la autoridad de acuñación tras el mint inicial para garantizar suministro inmutable.',
    requiresToken2022: false,
  },
  {
    key: 'enableFreezeAuthority',
    title: 'Autoridad de Congelación (Freeze)',
    description:
      'Permite al creador congelar y descongelar cuentas de token (ATA) en Solana ante emergencias o KYC.',
    requiresToken2022: false,
  },
  {
    key: 'immutableMetadata',
    title: 'Metadatos On-Chain Inmutables',
    description:
      'Sella permanentemente nombre, símbolo, descripción y URI del logo on-chain (Metaplex V3 en SPL Clásico o Token-2022).',
    requiresToken2022: false,
  },
  {
    key: 'transferFeeEnabled',
    title: 'Comisión en Transferencias (Transfer Fee)',
    description:
      'Retiene un porcentaje nativo (máx. 10%) a nivel de protocolo Token-2022 en cada transferencia.',
    requiresToken2022: true,
  },
  {
    key: 'mintCloseAuthority',
    title: 'Autoridad de Cierre de Mint (Close)',
    description:
      'Permite cerrar la cuenta Mint cuando el suministro llegue a 0 y recuperar el SOL de renta.',
    requiresToken2022: true,
  },
  {
    key: 'permanentDelegate',
    title: 'Delegado Permanente (Institucional)',
    description:
      'Otorga al creador control delegado permanente sobre las cuentas ATA para cumplimiento regulatorio.',
    requiresToken2022: true,
  },
  {
    key: 'nonTransferable',
    title: 'No Transferible (Soulbound)',
    description:
      'Impide transferir el token entre wallets; ideal para credenciales, membresías o certificados.',
    requiresToken2022: true,
  },
  {
    key: 'defaultAccountFrozen',
    title: 'Cuentas Congeladas por Defecto',
    description:
      'Toda nueva cuenta ATA nace congelada hasta ser aprobada por la Freeze Authority (activa Freeze).',
    requiresToken2022: true,
  },
];

interface SolanaRentEstimate {
  programId: string;
  mintAccountBytes: number;
  metadataBytes: number;
  mintRentLamports: string;
  ataRentLamports: string;
  networkFeeLamports: string;
  platformFeeLamports?: string;
  platformFeeSol?: string;
  platformFeeRecipient?: string;
  totalEstimatedLamports: string;
  totalEstimatedSol: string;
  extensionCount: number;
}

export function TokenCreatorPanel({
  networks,
  address,
  walletChainId,
  onOpenWalletModal,
  onRefreshLedger,
  getBrowserProviderAndSigner,
  switchOrAddNetwork,
  watchAssetInWallet,
  onNavigateToExchangePair,
}: TokenCreatorPanelProps) {
  const [selectedNetId, setSelectedNetId] = useState<string>('');
  const [config, setConfig] = useState<CustomErc20Config>({
    solidityProfile: '0.8.20-modern',
    name: 'Bless Reserve',
    symbol: 'BLV',
    logoUri: '',
    projectUrl: '',
    telegramUrl: '',
    discordUrl: '',
    xUrl: '',
    decimals: 18,
    initialSupply: '1000000',
    maxSupply: '10000000',
    mintable: true,
    burnable: true,
    pausable: false,
    capped: true,
    taxable: false,
    taxBps: 100,
    taxTreasury: '',
    antiWhale: false,
    maxTxAmount: '50000',
    blacklistable: false,
    permit: true,
    snapshot: false,
    ownable: true,
  });

  const [solanaConfig, setSolanaConfig] = useState<CustomSolanaTokenConfig>({
    programStandard: 'token-2022',
    name: 'Bless Solana Reserve',
    symbol: 'BSOL',
    description: '',
    logoUri: '',
    projectUrl: '',
    telegramUrl: '',
    discordUrl: '',
    xUrl: '',
    decimals: 9,
    initialSupply: '1000000',
    recipientAddress: '',
    revokeMintAuthority: true,
    enableFreezeAuthority: false,
    immutableMetadata: false,
    transferFeeEnabled: false,
    transferFeeBps: 100,
    maxTransferFee: '5000',
    withdrawFeeAuthority: '',
    mintCloseAuthority: false,
    permanentDelegate: false,
    nonTransferable: false,
    defaultAccountFrozen: false,
  });

  // Global Token Factory Quota, Created Tokens Dropdown & Mini-Dashboard State
  const [factorySettings, setFactorySettings] = useState<TokenFactorySettings | null>(null);
  const [createdTokens, setCreatedTokens] = useState<CreatedPlatformToken[]>([]);
  const [loadingFactoryStatus, setLoadingFactoryStatus] = useState(false);
  const [exchangePairs, setExchangePairs] = useState<ExchangePair[]>([]);
  const [createdListOpen, setCreatedListOpen] = useState(false);
  const [tokenSearchQuery, setTokenSearchQuery] = useState('');
  const [selectedDashboardToken, setSelectedDashboardToken] =
    useState<CreatedPlatformToken | null>(null);
  const [copiedDashboardAddr, setCopiedDashboardAddr] = useState(false);

  // Solana Phantom Wallet & Live Rent Estimation State
  const [phantomAddress, setPhantomAddress] = useState<string | null>(null);
  const [phantomSolBalance, setPhantomSolBalance] = useState<string>('0');
  const [phantomConnecting, setPhantomConnecting] = useState(false);
  const [solanaRentEstimate, setSolanaRentEstimate] = useState<SolanaRentEstimate | null>(null);
  const [estimatingRent, setEstimatingRent] = useState(false);
  const [solanaAuditReport, setSolanaAuditReport] = useState<AuditReport | null>(null);

  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [compileResult, setCompileResult] = useState<SolidityCompileResult | null>(null);
  const [deploying, setDeploying] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [deployedResult, setDeployedResult] = useState<{
    contractAddress: string;
    txHash: string;
    chainName: string;
    explorerUrl?: string;
    txExplorerUrl?: string;
    symbol: string;
    decimals: number;
    logoUri?: string;
    isSolana?: boolean;
    programId?: string;
    recipientAta?: string;
    metadataPda?: string;
    metadataUri?: string;
    mintedAmountFormatted?: string;
    verifiedOnChain?: boolean;
    platformFeePaid?: string;
    platformFeeTxHash?: string;
  } | null>(null);
  const [creationFees, setCreationFees] = useState<EffectiveChainCreationFee[]>([]);
  const lastAutoPhantomRef = useRef<string | null>(null);

  useEffect(() => {
    if (networks.length > 0 && (!selectedNetId || !networks.some((n) => n.id === selectedNetId))) {
      setSelectedNetId(networks[0].id);
    }
  }, [networks, selectedNetId]);

  useEffect(() => {
    if (address && !config.taxTreasury) {
      setConfig((prev) => ({ ...prev, taxTreasury: address }));
    }
  }, [address, config.taxTreasury]);

  const targetNetwork = useMemo(
    () => networks.find((n) => n.id === selectedNetId) || networks[0] || null,
    [networks, selectedNetId]
  );

  const isSolanaTarget = isSolanaNetworkLike(targetNetwork);

  // Auto-select Solidity 0.5.17 + EVM Byzantium when targeting Expanse Network (Chain ID 2) or classic Byzantium networks
  useEffect(() => {
    if (!targetNetwork || isSolanaTarget) return;
    const isByzantiumChain =
      targetNetwork.chainId === 2 ||
      targetNetwork.name.toLowerCase().includes('expanse') ||
      targetNetwork.shortName.toLowerCase() === 'exp';
    if (isByzantiumChain && config.solidityProfile !== '0.5.17-byzantium') {
      setConfig((prev) => ({ ...prev, solidityProfile: '0.5.17-byzantium' }));
      setCompileResult(null);
    }
  }, [targetNetwork?.id]);

  const fetchCreationFees = useCallback(async (): Promise<EffectiveChainCreationFee[]> => {
    try {
      const res = await fetch('/api/creation-fees');
      if (res.ok) {
        const data = (await res.json()) as { fees?: EffectiveChainCreationFee[] };
        const list = Array.isArray(data.fees) ? data.fees : [];
        setCreationFees(list);
        return list;
      }
    } catch {
      // silent
    }
    return [];
  }, []);

  const fetchTokenFactoryStatus = useCallback(async () => {
    setLoadingFactoryStatus(true);
    try {
      const [statusRes, exchRes] = await Promise.all([
        fetch('/api/token-factory/status'),
        fetch('/api/exchange/config'),
      ]);
      if (statusRes.ok) {
        const data = (await statusRes.json()) as {
          settings: TokenFactorySettings;
          tokens: CreatedPlatformToken[];
        };
        setFactorySettings(data.settings || null);
        setCreatedTokens(Array.isArray(data.tokens) ? data.tokens : []);
      }
      if (exchRes.ok) {
        const exData = (await exchRes.json()) as { pairs?: ExchangePair[] };
        setExchangePairs(Array.isArray(exData.pairs) ? exData.pairs : []);
      }
    } catch {
      // silent
    } finally {
      setLoadingFactoryStatus(false);
    }
  }, []);

  useEffect(() => {
    fetchTokenFactoryStatus();
  }, [fetchTokenFactoryStatus]);

  const filteredCreatedTokens = useMemo(() => {
    const q = tokenSearchQuery.trim().toLowerCase();
    if (!q) return createdTokens;
    return createdTokens.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.symbol.toLowerCase().includes(q) ||
        t.chainName.toLowerCase().includes(q) ||
        t.contractAddress.toLowerCase().includes(q)
    );
  }, [createdTokens, tokenSearchQuery]);

  const getExchangePairsForToken = useCallback(
    (tok: CreatedPlatformToken): ExchangePair[] => {
      if (!tok?.contractAddress || tok.chainType === 'solana') return [];
      const targetAddr = tok.contractAddress.toLowerCase();
      return exchangePairs.filter((p) => {
        if (!p.active || p.chainId !== tok.chainId) return false;
        const baseMatches =
          p.base.assetKind === 'erc20' && p.base.tokenAddress.toLowerCase() === targetAddr;
        const quoteMatches =
          p.quote.assetKind === 'erc20' && p.quote.tokenAddress.toLowerCase() === targetAddr;
        return baseMatches || quoteMatches;
      });
    },
    [exchangePairs]
  );

  const selectedTokenPairs = useMemo(
    () => (selectedDashboardToken ? getExchangePairsForToken(selectedDashboardToken) : []),
    [selectedDashboardToken, getExchangePairsForToken]
  );

  useEffect(() => {
    fetchCreationFees();
  }, [fetchCreationFees]);

  const activeTokenCreationFee = useMemo(() => {
    if (!targetNetwork) return null;
    const found = creationFees.find((f) => f.chainId === targetNetwork.chainId);
    if (!found || Number(found.tokenCreationFee) <= 0) return null;
    return found;
  }, [creationFees, targetNetwork]);

  // Detect already-trusted Phantom session & listen for account changes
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

  // Auto-fill & keep Solana recipient + fee withdraw authority synced with active Phantom account
  useEffect(() => {
    if (!phantomAddress) return;
    const prevAuto = lastAutoPhantomRef.current;
    lastAutoPhantomRef.current = phantomAddress;
    setSolanaConfig((prev) => ({
      ...prev,
      recipientAddress:
        !prev.recipientAddress || prev.recipientAddress === prevAuto
          ? phantomAddress
          : prev.recipientAddress,
      withdrawFeeAuthority:
        !prev.withdrawFeeAuthority || prev.withdrawFeeAuthority === prevAuto
          ? phantomAddress
          : prev.withdrawFeeAuthority,
    }));
  }, [phantomAddress]);

  // Fetch live SOL balance whenever Phantom is connected & Solana is selected
  const refreshPhantomBalance = useCallback(async () => {
    if (!phantomAddress || !isSolanaTarget || !targetNetwork) return;
    try {
      const res = await fetch('/api/solana/balance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: targetNetwork.chainId,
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
  }, [phantomAddress, isSolanaTarget, targetNetwork]);

  useEffect(() => {
    refreshPhantomBalance();
  }, [refreshPhantomBalance]);

  // Estimate live Solana Rent + Network Fee whenever Solana configuration changes
  const fetchSolanaRentEstimate = useCallback(async () => {
    if (!isSolanaTarget || !targetNetwork) return;
    setEstimatingRent(true);
    try {
      const res = await fetch('/api/solana/estimate-token-rent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: targetNetwork.chainId,
          ...solanaConfig,
        }),
      });
      if (res.ok) {
        setSolanaRentEstimate((await res.json()) as SolanaRentEstimate);
      }
    } catch {
      // silent
    } finally {
      setEstimatingRent(false);
    }
  }, [isSolanaTarget, targetNetwork, solanaConfig]);

  useEffect(() => {
    if (!isSolanaTarget) return;
    const timer = setTimeout(() => {
      fetchSolanaRentEstimate();
    }, 280);
    return () => clearTimeout(timer);
  }, [isSolanaTarget, fetchSolanaRentEstimate]);

  // Keep real-time Solana audit up-to-date automatically when Solana is active
  useEffect(() => {
    if (isSolanaTarget) {
      setSolanaAuditReport(auditSolanaTokenConfig(solanaConfig));
    }
  }, [isSolanaTarget, solanaConfig]);

  const generatedSolidity = useMemo(
    () =>
      generateCustomErc20Solidity({
        ...config,
        chainId: targetNetwork?.chainId,
      }),
    [config, targetNetwork?.chainId]
  );
  const generatedSolanaSpec = useMemo(
    () => generateSolanaTokenProgramSpec(solanaConfig, phantomAddress),
    [solanaConfig, phantomAddress]
  );

  const toggleFeature = (key: (typeof BEHAVIOR_OPTIONS)[number]['key']) => {
    setConfig((prev) => ({ ...prev, [key]: !prev[key] }));
    setCompileResult(null);
  };

  const toggleSolanaOption = (key: (typeof SOLANA_CONTRACT_OPTIONS)[number]['key']) => {
    setSolanaConfig((prev) => {
      const nextVal = !prev[key];
      const optDef = SOLANA_CONTRACT_OPTIONS.find((o) => o.key === key);
      const next: CustomSolanaTokenConfig = {
        ...prev,
        [key]: nextVal,
      };
      // Automatically switch to Token-2022 if a Token-2022 extension is enabled
      if (nextVal && optDef?.requiresToken2022 && prev.programStandard !== 'token-2022') {
        next.programStandard = 'token-2022';
      }
      // DefaultAccountState::Frozen requires Freeze Authority enabled on Solana
      if (key === 'defaultAccountFrozen' && nextVal) {
        next.enableFreezeAuthority = true;
      }
      if (key === 'enableFreezeAuthority' && !nextVal && prev.defaultAccountFrozen) {
        next.defaultAccountFrozen = false;
      }
      return next;
    });
  };

  const handleSwitchSolanaStandard = (standard: 'token-2022' | 'spl-token') => {
    setSolanaConfig((prev) => {
      if (standard === 'spl-token') {
        return {
          ...prev,
          programStandard: 'spl-token',
          transferFeeEnabled: false,
          mintCloseAuthority: false,
          permanentDelegate: false,
          nonTransferable: false,
          defaultAccountFrozen: false,
        };
      }
      return { ...prev, programStandard: 'token-2022' };
    });
  };

  const handleConnectPhantom = async () => {
    setError(null);
    setPhantomConnecting(true);
    try {
      const pubkey = await connectPhantomWallet();
      setPhantomAddress(pubkey);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo conectar Phantom Wallet.');
    } finally {
      setPhantomConnecting(false);
    }
  };

  const handleDisconnectPhantom = async () => {
    await disconnectPhantomWallet();
    setPhantomAddress(null);
    setPhantomSolBalance('0');
  };

  const handleCompile = async (): Promise<SolidityCompileResult | null> => {
    setError(null);
    setCompiling(true);
    try {
      const result = await encryptedPost<SolidityCompileResult>('/api/solidity/compile', {
        source: generatedSolidity,
        optimizerEnabled: true,
        optimizerRuns: 200,
        compilerProfile: config.solidityProfile || '0.8.20-modern',
        evmVersion: config.solidityProfile === '0.5.17-byzantium' ? 'byzantium' : undefined,
      });
      setCompileResult(result);
      if (!result.success) {
        const firstErr = result.diagnostics.find((d) => d.severity === 'error');
        setError(firstErr?.message || 'Error compilando el token ERC-20.');
      }
      return result;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error contactando al compilador Solidity.');
      return null;
    } finally {
      setCompiling(false);
    }
  };

  const handleValidateSolana = async () => {
    setError(null);
    setSolanaAuditReport(auditSolanaTokenConfig(solanaConfig));
    await fetchSolanaRentEstimate();
  };

  const handleDeploySolana = async () => {
    if (!targetNetwork || !isSolanaTarget) return;
    if (!phantomAddress) {
      await handleConnectPhantom();
      return;
    }
    setError(null);
    setDeployedResult(null);

    if (!solanaConfig.name.trim() || !solanaConfig.symbol.trim()) {
      setError('Ingresa el nombre y símbolo del token de Solana.');
      return;
    }
    if (!solanaConfig.initialSupply || Number(solanaConfig.initialSupply) <= 0) {
      setError('El suministro inicial debe ser mayor a cero.');
      return;
    }
    if (
      solanaConfig.recipientAddress.trim() &&
      !isValidSolanaAddressClient(solanaConfig.recipientAddress.trim())
    ) {
      setError('La dirección receptora inicial de Solana no es una dirección Base58 válida.');
      return;
    }
    if (
      solanaConfig.transferFeeEnabled &&
      solanaConfig.withdrawFeeAuthority.trim() &&
      !isValidSolanaAddressClient(solanaConfig.withdrawFeeAuthority.trim())
    ) {
      setError('La dirección de retiro de comisiones no es una dirección Solana Base58 válida.');
      return;
    }

    setDeploying(true);
    try {
      const limitCheckRes = await fetch('/api/token-factory/can-create', { method: 'POST' });
      if (!limitCheckRes.ok) {
        const limitData = (await limitCheckRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(
          limitData.error || 'Se alcanzó el límite total de creación de tokens en la plataforma.'
        );
      }

      setStatusMessage(
        `Preparando instrucciones ${solanaConfig.programStandard === 'token-2022' ? 'Token-2022' : 'SPL Token'} y solicitando firma en Phantom Wallet...`
      );
      const created = await executeSolanaCreateTokenWithPhantom({
        chainId: targetNetwork.chainId,
        payerAddress: phantomAddress,
        programStandard: solanaConfig.programStandard,
        name: solanaConfig.name.trim(),
        symbol: solanaConfig.symbol.trim().toUpperCase(),
        description: solanaConfig.description.trim(),
        logoUri: solanaConfig.logoUri.trim(),
        projectUrl: (solanaConfig.projectUrl || '').trim(),
        telegramUrl: (solanaConfig.telegramUrl || '').trim(),
        discordUrl: (solanaConfig.discordUrl || '').trim(),
        xUrl: (solanaConfig.xUrl || '').trim(),
        decimals: solanaConfig.decimals,
        initialSupply: solanaConfig.initialSupply,
        recipientAddress: solanaConfig.recipientAddress.trim() || phantomAddress,
        revokeMintAuthority: solanaConfig.revokeMintAuthority,
        enableFreezeAuthority: solanaConfig.enableFreezeAuthority,
        immutableMetadata: solanaConfig.immutableMetadata,
        transferFeeEnabled: solanaConfig.transferFeeEnabled,
        transferFeeBps: solanaConfig.transferFeeBps,
        maxTransferFee: solanaConfig.maxTransferFee,
        withdrawFeeAuthority: solanaConfig.withdrawFeeAuthority.trim() || phantomAddress,
        mintCloseAuthority: solanaConfig.mintCloseAuthority,
        permanentDelegate: solanaConfig.permanentDelegate,
        nonTransferable: solanaConfig.nonTransferable,
        defaultAccountFrozen: solanaConfig.defaultAccountFrozen,
      });

      const effectiveRecipient = solanaConfig.recipientAddress.trim() || phantomAddress;
      let verifiedAmount = created.mintedAmountFormatted || solanaConfig.initialSupply;
      let verifiedOnChain = false;

      setStatusMessage('Verificando suministro acuñado y metadatos on-chain en Solana...');
      try {
        const verifyRes = await fetch('/api/solana/verify-token-mint', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chainId: targetNetwork.chainId,
            mintAddress: created.mintAddress,
            recipientAddress: effectiveRecipient,
          }),
        });
        if (verifyRes.ok) {
          const vData = (await verifyRes.json()) as {
            verified?: boolean;
            recipientBalanceFormatted?: string;
          };
          if (vData.recipientBalanceFormatted && Number(vData.recipientBalanceFormatted) > 0) {
            verifiedAmount = vData.recipientBalanceFormatted;
            verifiedOnChain = Boolean(vData.verified);
          }
        }
      } catch {
        // Keep created tx data even if verification RPC lags 1 slot
      }

      setStatusMessage('Cifrando y guardando comprobante AES-256-GCM en el historial...');
      const tokenExplorerUrl = targetNetwork.explorerUrl
        ? `${targetNetwork.explorerUrl}/token/${created.mintAddress}`
        : undefined;
      const txExplorerUrl = targetNetwork.explorerUrl
        ? `${targetNetwork.explorerUrl}/tx/${created.signature}`
        : undefined;

      await encryptedPost('/api/ledger', {
        walletAddress: address || phantomAddress,
        type: 'erc20_deploy',
        title: `Token Solana ${solanaConfig.programStandard === 'token-2022' ? 'Token-2022' : 'SPL'} ${solanaConfig.name.trim()} (${solanaConfig.symbol.trim().toUpperCase()})`,
        sourceChainId: targetNetwork.chainId,
        sourceChainName: targetNetwork.name,
        txHash: created.signature,
        contractAddress: created.mintAddress,
        amount: verifiedAmount,
        symbol: solanaConfig.symbol.trim().toUpperCase(),
        decimals: solanaConfig.decimals,
        logoUri: solanaConfig.logoUri.trim() || undefined,
        projectUrl: (solanaConfig.projectUrl || '').trim() || undefined,
        telegramUrl: (solanaConfig.telegramUrl || '').trim() || undefined,
        discordUrl: (solanaConfig.discordUrl || '').trim() || undefined,
        xUrl: (solanaConfig.xUrl || '').trim() || undefined,
        explorerUrl: tokenExplorerUrl,
      });

      try {
        const regResp = await encryptedPost<{
          settings: TokenFactorySettings;
          tokens: CreatedPlatformToken[];
        }>('/api/token-factory/tokens', {
          name: solanaConfig.name.trim(),
          symbol: solanaConfig.symbol.trim().toUpperCase(),
          decimals: solanaConfig.decimals,
          initialSupply: verifiedAmount,
          chainId: targetNetwork.chainId,
          chainName: targetNetwork.name,
          chainType: 'solana',
          contractAddress: created.mintAddress,
          txHash: created.signature,
          creatorAddress: address || phantomAddress,
          logoUri: solanaConfig.logoUri.trim() || undefined,
          projectUrl: (solanaConfig.projectUrl || '').trim() || undefined,
          telegramUrl: (solanaConfig.telegramUrl || '').trim() || undefined,
          discordUrl: (solanaConfig.discordUrl || '').trim() || undefined,
          xUrl: (solanaConfig.xUrl || '').trim() || undefined,
          description: solanaConfig.description.trim() || undefined,
          explorerUrl: tokenExplorerUrl,
          programStandard: solanaConfig.programStandard,
        });
        if (regResp?.settings) setFactorySettings(regResp.settings);
        if (Array.isArray(regResp?.tokens)) setCreatedTokens(regResp.tokens);
      } catch {
        await fetchTokenFactoryStatus();
      }

      setDeployedResult({
        contractAddress: created.mintAddress,
        txHash: created.signature,
        chainName: targetNetwork.name,
        explorerUrl: tokenExplorerUrl,
        txExplorerUrl,
        symbol: solanaConfig.symbol.trim().toUpperCase(),
        decimals: solanaConfig.decimals,
        logoUri: solanaConfig.logoUri.trim() || undefined,
        isSolana: true,
        programId: created.programId,
        recipientAta: created.recipientAta,
        metadataPda: created.metadataPda,
        metadataUri: created.metadataUri,
        mintedAmountFormatted: verifiedAmount,
        verifiedOnChain,
        platformFeePaid:
          created.platformFeeSol && Number(created.platformFeeSol) > 0
            ? `${created.platformFeeSol} SOL`
            : undefined,
      });
      await refreshPhantomBalance();
      onRefreshLedger();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'La creación del token en Solana fue cancelada o falló.'
      );
    } finally {
      setDeploying(false);
      setStatusMessage('');
    }
  };

  const handleDeploy = async () => {
    if (isSolanaTarget) {
      await handleDeploySolana();
      return;
    }
    if (!address || !targetNetwork) return;
    setError(null);
    setDeployedResult(null);
    setDeploying(true);

    try {
      const limitCheckRes = await fetch('/api/token-factory/can-create', { method: 'POST' });
      if (!limitCheckRes.ok) {
        const limitData = (await limitCheckRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(
          limitData.error || 'Se alcanzó el límite total de creación de tokens en la plataforma.'
        );
      }

      let artifactResult = compileResult;
      if (!artifactResult || !artifactResult.success) {
        setStatusMessage('Compilando contrato ERC-20 con solc y ejecutando auditoría...');
        artifactResult = await handleCompile();
      }
      if (!artifactResult || !artifactResult.success || artifactResult.contracts.length === 0) {
        throw new Error('La compilación Solidity debe completarse sin errores antes del despliegue.');
      }

      const artifact = artifactResult.contracts[0];

      setStatusMessage(`Cambiando billetera a ${targetNetwork.name}...`);
      if (walletChainId !== targetNetwork.chainId) {
        await switchOrAddNetwork(targetNetwork);
      }

      const { browserProvider, signer } = await getBrowserProviderAndSigner();

      // Enforce encrypted admin additional fee for token creation (if > 0 on this chain)
      const latestFees = await fetchCreationFees();
      const chainFee = latestFees.find((f) => f.chainId === targetNetwork.chainId);
      const requiredFeeStr = chainFee?.tokenCreationFee || '0';
      const requiredFeeWei =
        Number(requiredFeeStr) > 0
          ? ethers.parseUnits(requiredFeeStr, targetNetwork.nativeCurrency.decimals)
          : 0n;

      let platformFeeTxHash: string | undefined;
      let platformFeePaid: string | undefined;

      if (requiredFeeWei > 0n) {
        if (!chainFee?.feeRecipientAddress || !ethers.isAddress(chainFee.feeRecipientAddress)) {
          throw new Error(
            `Esta red tiene configurado un fee adicional de ${requiredFeeStr} ${targetNetwork.nativeCurrency.symbol}, pero el administrador aún no configuró la dirección receptora.`
          );
        }
        const liveBal = await browserProvider.getBalance(address);
        if (liveBal < requiredFeeWei) {
          throw new Error(
            `Saldo insuficiente para cubrir la comisión adicional obligatoria de creación (${requiredFeeStr} ${targetNetwork.nativeCurrency.symbol}). Disponible: ${ethers.formatUnits(liveBal, targetNetwork.nativeCurrency.decimals)} ${targetNetwork.nativeCurrency.symbol}.`
          );
        }
        setStatusMessage(
          `Paso 1/2: Confirma en tu wallet el pago de la comisión adicional (${requiredFeeStr} ${targetNetwork.nativeCurrency.symbol})...`
        );
        const feeTx = await signer.sendTransaction({
          to: ethers.getAddress(chainFee.feeRecipientAddress),
          value: requiredFeeWei,
        });
        setStatusMessage(
          `Verificando pago de comisión adicional on-chain en ${targetNetwork.shortName}...`
        );
        const verifyRes = await fetch('/api/creation-fees/verify-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chainId: targetNetwork.chainId,
            kind: 'token',
            txHash: feeTx.hash,
            payerAddress: address,
          }),
        });
        const verifyData = (await verifyRes.json()) as {
          verified?: boolean;
          paidFormatted?: string;
          symbol?: string;
          error?: string;
        };
        if (!verifyRes.ok || !verifyData.verified) {
          throw new Error(
            verifyData.error ||
              'No se pudo verificar el pago de la comisión adicional; la creación fue cancelada.'
          );
        }
        platformFeeTxHash = feeTx.hash;
        platformFeePaid = `${verifyData.paidFormatted || requiredFeeStr} ${verifyData.symbol || targetNetwork.nativeCurrency.symbol}`;
      }

      const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);

      const constructorArgs: unknown[] = [];
      if (config.taxable) {
        const treasury =
          config.taxTreasury && ethers.isAddress(config.taxTreasury)
            ? ethers.getAddress(config.taxTreasury)
            : address;
        constructorArgs.push(treasury);
      }

      setStatusMessage(
        requiredFeeWei > 0n
          ? 'Paso 2/2: Confirma la transacción de despliegue del token en tu billetera Web3...'
          : 'Confirma la transacción de despliegue en tu billetera Web3...'
      );
      const contract = await factory.deploy(...constructorArgs);
      setStatusMessage(`Esperando confirmación on-chain en ${targetNetwork.shortName}...`);
      await contract.waitForDeployment();
      const deployedAddr = await contract.getAddress();
      const txHash = contract.deploymentTransaction()?.hash || '';

      await encryptedPost('/api/ledger', {
        walletAddress: address,
        type: 'erc20_deploy',
        title: `Token ERC-20 ${config.name} (${config.symbol.toUpperCase()})`,
        sourceChainId: targetNetwork.chainId,
        sourceChainName: targetNetwork.name,
        txHash,
        contractAddress: deployedAddr,
        amount: config.initialSupply,
        symbol: config.symbol.toUpperCase(),
        decimals: config.decimals,
        logoUri: config.logoUri.trim() || undefined,
        projectUrl: (config.projectUrl || '').trim() || undefined,
        telegramUrl: (config.telegramUrl || '').trim() || undefined,
        discordUrl: (config.discordUrl || '').trim() || undefined,
        xUrl: (config.xUrl || '').trim() || undefined,
        explorerUrl: targetNetwork.explorerUrl
          ? `${targetNetwork.explorerUrl}/address/${deployedAddr}`
          : undefined,
        abi: artifact.abi,
      });

      try {
        const regResp = await encryptedPost<{
          settings: TokenFactorySettings;
          tokens: CreatedPlatformToken[];
        }>('/api/token-factory/tokens', {
          name: config.name.trim(),
          symbol: config.symbol.trim().toUpperCase(),
          decimals: config.decimals,
          initialSupply: config.initialSupply,
          chainId: targetNetwork.chainId,
          chainName: targetNetwork.name,
          chainType: 'evm',
          contractAddress: deployedAddr,
          txHash,
          creatorAddress: address,
          logoUri: config.logoUri.trim() || undefined,
          projectUrl: (config.projectUrl || '').trim() || undefined,
          telegramUrl: (config.telegramUrl || '').trim() || undefined,
          discordUrl: (config.discordUrl || '').trim() || undefined,
          xUrl: (config.xUrl || '').trim() || undefined,
          explorerUrl: targetNetwork.explorerUrl
            ? `${targetNetwork.explorerUrl}/address/${deployedAddr}`
            : undefined,
          programStandard: config.solidityProfile || '0.8.20-modern',
        });
        if (regResp?.settings) setFactorySettings(regResp.settings);
        if (Array.isArray(regResp?.tokens)) setCreatedTokens(regResp.tokens);
      } catch {
        await fetchTokenFactoryStatus();
      }

      setDeployedResult({
        contractAddress: deployedAddr,
        txHash,
        chainName: targetNetwork.name,
        explorerUrl: targetNetwork.explorerUrl
          ? `${targetNetwork.explorerUrl}/address/${deployedAddr}`
          : undefined,
        symbol: config.symbol.toUpperCase(),
        decimals: config.decimals,
        logoUri: config.logoUri.trim() || undefined,
        isSolana: false,
        platformFeePaid,
        platformFeeTxHash,
      });
      onRefreshLedger();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'El despliegue del token fue cancelado o falló.');
    } finally {
      setDeploying(false);
      setStatusMessage('');
    }
  };

  const tokenQuotaPct =
    factorySettings && factorySettings.maxTokensLimit > 0
      ? Math.min(100, Math.round((factorySettings.createdCount / factorySettings.maxTokensLimit) * 100))
      : 0;

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#2C1B12] text-balance">
          {isSolanaTarget
            ? 'Fábrica de Tokens Solana (SPL / Token-2022)'
            : 'Fábrica de Tokens ERC-20 Configurable'}
        </h1>
        <p className="text-sm sm:text-base text-[#6E5849] max-w-3xl leading-relaxed">
          {isSolanaTarget
            ? 'Configura y despliega un token real en Solana mediante Token-2022 (Token Extensions con metadatos on-chain, comisiones nativas y control de autoridades) o SPL Token Clásico, firmado directamente desde tu Phantom Wallet.'
            : 'Diseña un token ERC-20 estándar con reglas de emisión, quema, comisiones, protección anti-ballena y firmas EIP-2612. El contrato se compila en vivo con Solidity real y se despliega directamente desde tu wallet.'}
        </p>
      </header>

      {/* Global Token Creation Quota Banner */}
      {factorySettings && (
        <section
          className={`surface-25d rounded-2xl p-4 sm:p-5 space-y-3 border ${
            factorySettings.limitReached
              ? 'border-[#B42318]/40 bg-[#FEF7F6]'
              : 'border-[#E5D9CA]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 ${
                  factorySettings.limitReached
                    ? 'bg-[#FEE4E2] text-[#B42318]'
                    : 'bg-[#F4EBDF] text-[#6B4226]'
                }`}
              >
                {factorySettings.limitReached ? (
                  <AlertTriangle className="h-5 w-5" />
                ) : (
                  <Coins className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0">
                <p className="font-display text-sm sm:text-base font-bold text-[#2C1B12]">
                  Cupo Total de Creación de Tokens en la Plataforma
                </p>
                <p className="text-xs text-[#6E5849]">
                  {factorySettings.limitReached
                    ? 'Se alcanzó el límite máximo configurado por el administrador.'
                    : factorySettings.maxTokensLimit === 0
                      ? 'Creación habilitada sin límite numérico configurado.'
                      : `Quedan ${factorySettings.remainingCount} cupos disponibles para crear nuevos tokens.`}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 sm:gap-5">
              <div className="text-right">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6E5849]">
                  Tokens Creados
                </p>
                <p className="font-mono tabular-nums text-base sm:text-lg font-extrabold text-[#2C1B12]">
                  {factorySettings.createdCount}
                </p>
              </div>
              <div className="h-8 w-px bg-[#E5D9CA]" />
              <div className="text-right">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6E5849]">
                  Límite Total
                </p>
                <p
                  className={`font-mono tabular-nums text-base sm:text-lg font-extrabold ${
                    factorySettings.limitReached ? 'text-[#B42318]' : 'text-[#6B4226]'
                  }`}
                >
                  {factorySettings.maxTokensLimit === 0
                    ? 'Sin límite'
                    : factorySettings.maxTokensLimit}
                </p>
              </div>
              <button
                type="button"
                disabled={loadingFactoryStatus}
                onClick={fetchTokenFactoryStatus}
                aria-label="Actualizar cupo y listado de tokens"
                className="btn-25d-secondary rounded-xl p-2 text-[#6B4226]"
              >
                <RefreshCw
                  className={`h-4 w-4 ${loadingFactoryStatus ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
          </div>

          {factorySettings.maxTokensLimit > 0 && (
            <div className="space-y-1">
              <div className="h-2 w-full rounded-full bg-[#EFE6DA] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    factorySettings.limitReached
                      ? 'bg-[#B42318]'
                      : tokenQuotaPct >= 80
                        ? 'bg-[#B4690E]'
                        : 'bg-[#6B4226]'
                  }`}
                  style={{ width: `${tokenQuotaPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono text-[#6E5849]">
                <span>
                  {factorySettings.createdCount} / {factorySettings.maxTokensLimit} tokens
                </span>
                <span>{tokenQuotaPct}% utilizado</span>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Collapsible Created Tokens Dropdown & Token Mini-Dashboard */}
      <section className="surface-25d rounded-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setCreatedListOpen((prev) => !prev)}
          aria-expanded={createdListOpen}
          className="w-full px-4 sm:px-6 py-4 flex items-center justify-between gap-3 text-left hover:bg-[#FAF6F0] transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-[#F4EBDF] border border-[#E4D9CB] flex items-center justify-center text-[#6B4226] shrink-0">
              <Coins className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-bold text-[#2C1B12] truncate">
                Tokens Creados en la Plataforma ({createdTokens.length})
              </h2>
              <p className="text-xs text-[#6E5849] truncate">
                Despliega el listado para explorar su dashboard, contrato, redes sociales y pares del Exchange
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-xl border border-[#E4D9CB] bg-white px-3 py-1.5 text-xs font-semibold text-[#4D2E1A] shrink-0">
            <span className="hidden sm:inline">
              {createdListOpen ? 'Ocultar listado' : 'Ver tokens'}
            </span>
            {createdListOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </span>
        </button>

        {createdListOpen && (
          <div className="border-t border-[#E8DFD3] p-4 sm:p-6 space-y-5 bg-[#FCFBF9]">
            {createdTokens.length === 0 ? (
              <p className="text-sm text-[#6E5849] text-center py-4">
                Aún no se han desplegado tokens en esta plataforma. Cuando crees un token aparecerá
                aquí con su imagen, contrato y enlaces.
              </p>
            ) : (
              <>
                {createdTokens.length > 3 && (
                  <div className="relative max-w-md">
                    <Search className="h-4 w-4 text-[#8C7666] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={tokenSearchQuery}
                      onChange={(e) => setTokenSearchQuery(e.target.value)}
                      placeholder="Buscar por nombre, símbolo, red o contrato..."
                      className="input-25d w-full rounded-xl pl-10 pr-3.5 py-2 text-sm"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[340px] overflow-y-auto pr-1">
                  {filteredCreatedTokens.map((tok) => {
                    const imgSrc =
                      resolveMediaUri(tok.logoUri) || getKnownTokenLogo(tok.symbol);
                    const isSelected = selectedDashboardToken?.id === tok.id;
                    const pairCount = getExchangePairsForToken(tok).length;
                    return (
                      <button
                        key={tok.id}
                        type="button"
                        onClick={() => {
                          setSelectedDashboardToken(tok);
                          setCopiedDashboardAddr(false);
                        }}
                        className={`rounded-xl p-3.5 text-left border transition-all flex items-center gap-3 ${
                          isSelected
                            ? 'bg-[#F6EFE6] border-[#6B4226] shadow-[0_3px_0_#CBB7A0]'
                            : 'bg-white border-[#E4D9CB] hover:border-[#B87333] hover:bg-[#FAF6F0]'
                        }`}
                      >
                        {imgSrc ? (
                          <img
                            src={imgSrc}
                            alt={tok.symbol}
                            referrerPolicy="no-referrer"
                            className="h-10 w-10 rounded-full border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0"
                          />
                        ) : (
                          <div className="h-10 w-10 rounded-full border border-[#E4D9CB] bg-[#F4EBDF] flex items-center justify-center font-display text-xs font-extrabold text-[#6B4226] shrink-0">
                            {tok.symbol.slice(0, 4)}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="font-display text-sm font-bold text-[#2C1B12] truncate">
                              {tok.name}
                            </p>
                            <span className="font-mono text-xs font-bold text-[#6B4226] shrink-0">
                              {tok.symbol}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 mt-0.5">
                            <span className="text-xs text-[#6E5849] truncate">
                              {tok.chainName}
                            </span>
                            {pairCount > 0 && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1E6B45] shrink-0">
                                <CandlestickChart className="h-3 w-3" />
                                {pairCount} {pairCount === 1 ? 'par' : 'pares'}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Selected Token Mini-Dashboard */}
                {selectedDashboardToken && (() => {
                  const tok = selectedDashboardToken;
                  const tokImg =
                    resolveMediaUri(tok.logoUri) || getKnownTokenLogo(tok.symbol);
                  const safeProject = safeExternalHttpHref(tok.projectUrl);
                  const safeTelegram = safeExternalHttpHref(tok.telegramUrl);
                  const safeDiscord = safeExternalHttpHref(tok.discordUrl);
                  const safeX = safeExternalHttpHref(tok.xUrl);
                  const safeExplorer = safeExternalHttpHref(tok.explorerUrl);
                  const hasAnySocial = Boolean(
                    safeProject || safeTelegram || safeDiscord || safeX
                  );

                  return (
                    <div className="rounded-2xl border-2 border-[#CBB7A0] bg-white p-4 sm:p-6 space-y-5 shadow-sm">
                      {/* Mini-Dashboard Header */}
                      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#E8DFD3]">
                        <div className="flex items-center gap-3.5 min-w-0">
                          {tokImg ? (
                            <img
                              src={tokImg}
                              alt={tok.symbol}
                              referrerPolicy="no-referrer"
                              className="h-14 w-14 rounded-2xl border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0"
                            />
                          ) : (
                            <div className="h-14 w-14 rounded-2xl border border-[#DFD3C3] bg-[#F4EBDF] flex items-center justify-center font-display text-base font-extrabold text-[#6B4226] shrink-0">
                              {tok.symbol.slice(0, 4)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-display text-lg sm:text-xl font-bold text-[#2C1B12]">
                                {tok.name}
                              </h3>
                              <span className="rounded-lg bg-[#F4EBDF] border border-[#DFD3C3] px-2 py-0.5 font-mono text-xs font-bold text-[#6B4226]">
                                {tok.symbol}
                              </span>
                            </div>
                            <p className="text-xs sm:text-sm text-[#6E5849] mt-0.5">
                              Red: <strong>{tok.chainName}</strong> ·{' '}
                              {tok.chainType === 'solana' ? 'Solana SPL' : 'ERC-20'} · Creado:{' '}
                              {new Date(tok.createdAt).toLocaleDateString('es-ES')}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => setSelectedDashboardToken(null)}
                          className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                        >
                          <X className="h-3.5 w-3.5" />
                          Cerrar
                        </button>
                      </div>

                      {/* Key Token Metrics */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="surface-inset-25d rounded-xl p-3">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6E5849]">
                            Suministro Inicial
                          </p>
                          <p className="font-mono tabular-nums text-sm font-bold text-[#2C1B12] mt-0.5 truncate">
                            {Number(tok.initialSupply) > 0
                              ? `${Number(tok.initialSupply).toLocaleString('es-ES')} ${tok.symbol}`
                              : `${tok.initialSupply} ${tok.symbol}`}
                          </p>
                        </div>
                        <div className="surface-inset-25d rounded-xl p-3">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6E5849]">
                            Decimales
                          </p>
                          <p className="font-mono tabular-nums text-sm font-bold text-[#2C1B12] mt-0.5">
                            {tok.decimals}
                          </p>
                        </div>
                        <div className="surface-inset-25d rounded-xl p-3">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6E5849]">
                            Creador
                          </p>
                          <p
                            className="font-mono text-xs font-semibold text-[#2C1B12] mt-1 truncate"
                            title={tok.creatorAddress}
                          >
                            {tok.creatorAddress
                              ? `${tok.creatorAddress.slice(0, 8)}...${tok.creatorAddress.slice(-6)}`
                              : '—'}
                          </p>
                        </div>
                      </div>

                      {tok.description && (
                        <p className="text-sm text-[#4D2E1A] leading-relaxed bg-[#FAF6F0] rounded-xl px-3.5 py-2.5 border border-[#E8DFD3]">
                          {tok.description}
                        </p>
                      )}

                      {/* Contract Address Box */}
                      <div className="surface-inset-25d rounded-xl p-3.5 space-y-2">
                        <p className="text-xs font-semibold text-[#4D2E1A]">
                          {tok.chainType === 'solana'
                            ? 'Contrato / Dirección Mint Solana'
                            : 'Dirección del Contrato del Token'}
                        </p>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <code className="font-mono text-xs sm:text-sm text-[#2C1B12] break-all">
                            {tok.contractAddress}
                          </code>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard.writeText(tok.contractAddress);
                                setCopiedDashboardAddr(true);
                                setTimeout(() => setCopiedDashboardAddr(false), 1800);
                              }}
                              className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                            >
                              <Copy className="h-3.5 w-3.5" />
                              {copiedDashboardAddr ? 'Copiado' : 'Copiar'}
                            </button>
                            {tok.chainType !== 'solana' && (
                              <button
                                type="button"
                                onClick={() =>
                                  watchAssetInWallet({
                                    address: tok.contractAddress,
                                    symbol: tok.symbol,
                                    decimals: tok.decimals,
                                    image: tokImg || undefined,
                                  })
                                }
                                className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                              >
                                <Wallet className="h-3.5 w-3.5" />
                                Añadir a Wallet
                              </button>
                            )}
                            {safeExplorer && (
                              <a
                                href={safeExplorer}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                              >
                                Explorador
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Project Website & Social Links */}
                      <div className="space-y-2">
                        <p className="text-xs font-bold uppercase tracking-wide text-[#6E5849]">
                          Proyecto y Redes Sociales (On-Chain)
                        </p>
                        {hasAnySocial ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {safeProject && (
                              <a
                                href={safeProject}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-[#2C1B12]"
                              >
                                <Globe className="h-3.5 w-3.5 text-[#6B4226]" />
                                Sitio Web del Proyecto
                                <ExternalLink className="h-3 w-3 opacity-70" />
                              </a>
                            )}
                            {safeTelegram && (
                              <a
                                href={safeTelegram}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-[#2C1B12]"
                              >
                                <Send className="h-3.5 w-3.5 text-[#0088CC]" />
                                Telegram
                                <ExternalLink className="h-3 w-3 opacity-70" />
                              </a>
                            )}
                            {safeDiscord && (
                              <a
                                href={safeDiscord}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-[#2C1B12]"
                              >
                                <MessageCircle className="h-3.5 w-3.5 text-[#5865F2]" />
                                Discord
                                <ExternalLink className="h-3 w-3 opacity-70" />
                              </a>
                            )}
                            {safeX && (
                              <a
                                href={safeX}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-[#2C1B12]"
                              >
                                <span className="font-mono text-xs font-extrabold">𝕏</span>
                                X
                                <ExternalLink className="h-3 w-3 opacity-70" />
                              </a>
                            )}
                          </div>
                        ) : (
                          <p className="text-xs text-[#8C7666]">
                            Este token no tiene dirección de proyecto ni redes sociales configuradas.
                          </p>
                        )}
                      </div>

                      {/* Direct Exchange Pair Buttons */}
                      <div className="space-y-2 pt-2 border-t border-[#E8DFD3]">
                        <p className="text-xs font-bold uppercase tracking-wide text-[#6E5849]">
                          Pares Activos en el Exchange Web3
                        </p>
                        {selectedTokenPairs.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {selectedTokenPairs.map((pair) => (
                              <button
                                key={pair.id}
                                type="button"
                                onClick={() =>
                                  onNavigateToExchangePair?.(pair.chainId, pair.id)
                                }
                                className="btn-25d-primary inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold whitespace-nowrap"
                              >
                                <CandlestickChart className="h-4 w-4 shrink-0" />
                                Ir al Exchange: {pair.base.symbol} / {pair.quote.symbol}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-[#8C7666]">
                            Aún no hay pares activos para este token en el Exchange Web3.
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </>
            )}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Robust Configuration Form (Dynamically adapts to EVM ERC-20 vs Solana SPL/Token-2022) */}
        <section className="lg:col-span-7 surface-25d rounded-2xl p-4 sm:p-6 lg:p-7 space-y-6">
          <div className="pb-4 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-xl font-bold text-[#2C1B12]">
              {isSolanaTarget ? 'Parámetros del Token en Solana' : 'Parámetros del Token'}
            </h2>
            <NetworkSelectWithIcons
              id="token-deploy-network"
              ariaLabel="Red de despliegue"
              prefixLabel="Desplegar en:"
              networks={networks}
              selectedNetwork={targetNetwork}
              onSelect={(netId) => {
                setSelectedNetId(netId);
                setError(null);
                setDeployedResult(null);
              }}
            />
          </div>

          {isSolanaTarget ? (
            /* ==================================================================
             * SOLANA TOKEN CONFIGURATION (SPL Token + Metaplex V3 & Token-2022)
             * ================================================================== */
            <>
              {/* Solana Program Standard Selector */}
              <div className="space-y-2">
                <span className="block text-sm font-semibold text-[#4D2E1A]">
                  Estándar del Programa (Contrato Solana)
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => handleSwitchSolanaStandard('token-2022')}
                    className={`rounded-xl p-3.5 text-left border transition-all ${
                      solanaConfig.programStandard === 'token-2022'
                        ? 'bg-[#F6EFE6] border-[#6B4226] shadow-[0_3px_0_#CBB7A0]'
                        : 'bg-white border-[#E4D9CB] hover:border-[#CBB7A0]'
                    }`}
                  >
                    <p className="font-display text-sm font-bold text-[#2C1B12]">
                      Token-2022 (Token Extensions)
                    </p>
                    <p className="text-xs text-[#6E5849] mt-0.5 leading-relaxed">
                      Metadatos on-chain integrados en el Mint, Transfer Fees, Soulbound y
                      extensiones oficiales.
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchSolanaStandard('spl-token')}
                    className={`rounded-xl p-3.5 text-left border transition-all ${
                      solanaConfig.programStandard === 'spl-token'
                        ? 'bg-[#F6EFE6] border-[#6B4226] shadow-[0_3px_0_#CBB7A0]'
                        : 'bg-white border-[#E4D9CB] hover:border-[#CBB7A0]'
                    }`}
                  >
                    <p className="font-display text-sm font-bold text-[#2C1B12]">
                      SPL Token Clásico + Metaplex V3
                    </p>
                    <p className="text-xs text-[#6E5849] mt-0.5 leading-relaxed">
                      Estándar universal con PDA oficial Metaplex V3 para mostrar nombre, símbolo,
                      logo y saldo en Phantom y DEXs.
                    </p>
                  </button>
                </div>
              </div>

              {/* Phantom Wallet Connection Bar for Solana */}
              <div className="surface-inset-25d rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#4D2E1A]">
                    Billetera Solana (Phantom Wallet)
                  </p>
                  <p className="text-sm font-mono tabular-nums text-[#2C1B12] truncate">
                    {phantomAddress
                      ? `${phantomAddress.slice(0, 8)}...${phantomAddress.slice(-6)} · ${Number(phantomSolBalance).toFixed(5)} SOL`
                      : 'No conectada · Se requiere Phantom para firmar y pagar la renta del Mint'}
                  </p>
                </div>
                {!phantomAddress ? (
                  <button
                    type="button"
                    disabled={phantomConnecting}
                    onClick={handleConnectPhantom}
                    className="btn-25d-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap"
                  >
                    <Wallet className="h-4 w-4" />
                    {phantomConnecting ? 'Conectando...' : 'Conectar Phantom'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleDisconnectPhantom}
                    className="btn-25d-secondary rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
                  >
                    Desconectar Phantom
                  </button>
                )}
              </div>

              {/* Core Solana Mint Parameters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="sol-name" className="block text-sm font-semibold text-[#4D2E1A]">
                    Nombre del token
                  </label>
                  <input
                    id="sol-name"
                    type="text"
                    maxLength={32}
                    value={solanaConfig.name}
                    onChange={(e) => setSolanaConfig({ ...solanaConfig, name: e.target.value })}
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 text-base"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="sol-symbol" className="block text-sm font-semibold text-[#4D2E1A]">
                    Símbolo (Ticker)
                  </label>
                  <input
                    id="sol-symbol"
                    type="text"
                    maxLength={10}
                    value={solanaConfig.symbol}
                    onChange={(e) =>
                      setSolanaConfig({ ...solanaConfig, symbol: e.target.value.toUpperCase() })
                    }
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono uppercase text-base"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="sol-supply" className="block text-sm font-semibold text-[#4D2E1A]">
                    Suministro inicial
                  </label>
                  <input
                    id="sol-supply"
                    type="number"
                    min="1"
                    value={solanaConfig.initialSupply}
                    onChange={(e) =>
                      setSolanaConfig({ ...solanaConfig, initialSupply: e.target.value })
                    }
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono tabular-nums text-base"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="sol-decimals" className="block text-sm font-semibold text-[#4D2E1A]">
                    Decimales SPL (0 – 9)
                  </label>
                  <input
                    id="sol-decimals"
                    type="number"
                    min={0}
                    max={9}
                    value={solanaConfig.decimals}
                    onChange={(e) =>
                      setSolanaConfig({
                        ...solanaConfig,
                        decimals: Math.max(0, Math.min(9, Number(e.target.value))),
                      })
                    }
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono tabular-nums text-base"
                  />
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label htmlFor="sol-recipient" className="block text-sm font-semibold text-[#4D2E1A]">
                    Dirección receptora del suministro inicial (Solana Base58)
                  </label>
                  <input
                    id="sol-recipient"
                    type="text"
                    value={solanaConfig.recipientAddress}
                    onChange={(e) =>
                      setSolanaConfig({ ...solanaConfig, recipientAddress: e.target.value })
                    }
                    placeholder="Dirección Base58 de tu Phantom Wallet..."
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
                  />
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label htmlFor="sol-logo" className="block text-sm font-semibold text-[#4D2E1A]">
                    URI / URL de Imagen o Metadatos JSON Metaplex (Logo en Phantom y Solscan)
                  </label>
                  <div className="flex items-center gap-3">
                    <input
                      id="sol-logo"
                      type="text"
                      value={solanaConfig.logoUri}
                      onChange={(e) =>
                        setSolanaConfig({ ...solanaConfig, logoUri: e.target.value })
                      }
                      placeholder="https://... o ipfs://... (Imagen PNG/SVG o archivo .json Metaplex)"
                      className="input-25d flex-1 rounded-xl px-3.5 py-2.5 font-mono text-sm"
                    />
                    {solanaConfig.logoUri.trim() && (
                      <img
                        src={
                          solanaConfig.logoUri.trim().startsWith('ipfs://')
                            ? `https://ipfs.io/ipfs/${solanaConfig.logoUri.trim().slice(7)}`
                            : solanaConfig.logoUri.trim()
                        }
                        alt={`Vista previa ${solanaConfig.symbol}`}
                        referrerPolicy="no-referrer"
                        className="h-11 w-11 rounded-xl border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0"
                      />
                    )}
                  </div>
                  <p className="text-xs text-[#6E5849]">
                    Si pegas una imagen directa (PNG/SVG/IPFS), generamos y publicamos
                    automáticamente el JSON oficial Metaplex para que Phantom muestre el nombre,
                    símbolo, logo y saldo correctamente.
                  </p>
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label htmlFor="sol-desc" className="block text-sm font-semibold text-[#4D2E1A]">
                    Descripción del Token (opcional, incluida en metadatos on-chain / JSON)
                  </label>
                  <input
                    id="sol-desc"
                    type="text"
                    maxLength={200}
                    value={solanaConfig.description}
                    onChange={(e) =>
                      setSolanaConfig({ ...solanaConfig, description: e.target.value })
                    }
                    placeholder="Descripción breve para wallets Solana (Phantom, Solflare y Solscan)"
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm"
                  />
                </div>

                {/* Project Website & Social Links for Solana */}
                <div className="sm:col-span-2 surface-inset-25d rounded-xl p-4 space-y-3">
                  <div>
                    <p className="text-sm font-bold text-[#2C1B12]">
                      Dirección del Proyecto y Redes Sociales (Guardado en Metadatos On-Chain / URI)
                    </p>
                    <p className="text-xs text-[#6E5849]">
                      Se almacenan en los metadatos on-chain de Token-2022 y en el JSON oficial Metaplex.
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="sol-project-url" className="block text-xs font-semibold text-[#4D2E1A]">
                      Dirección del Proyecto (Sitio Web / URL)
                    </label>
                    <input
                      id="sol-project-url"
                      type="url"
                      value={solanaConfig.projectUrl || ''}
                      onChange={(e) =>
                        setSolanaConfig({ ...solanaConfig, projectUrl: e.target.value })
                      }
                      placeholder="https://tuproyecto.com"
                      className="input-25d w-full rounded-xl px-3.5 py-2 font-mono text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="sol-telegram-url" className="block text-xs font-semibold text-[#4D2E1A]">
                        Telegram
                      </label>
                      <input
                        id="sol-telegram-url"
                        type="url"
                        value={solanaConfig.telegramUrl || ''}
                        onChange={(e) =>
                          setSolanaConfig({ ...solanaConfig, telegramUrl: e.target.value })
                        }
                        placeholder="https://t.me/tuproyecto"
                        className="input-25d w-full rounded-xl px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="sol-discord-url" className="block text-xs font-semibold text-[#4D2E1A]">
                        Discord
                      </label>
                      <input
                        id="sol-discord-url"
                        type="url"
                        value={solanaConfig.discordUrl || ''}
                        onChange={(e) =>
                          setSolanaConfig({ ...solanaConfig, discordUrl: e.target.value })
                        }
                        placeholder="https://discord.gg/tuproyecto"
                        className="input-25d w-full rounded-xl px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="sol-x-url" className="block text-xs font-semibold text-[#4D2E1A]">
                        X (Twitter)
                      </label>
                      <input
                        id="sol-x-url"
                        type="url"
                        value={solanaConfig.xUrl || ''}
                        onChange={(e) =>
                          setSolanaConfig({ ...solanaConfig, xUrl: e.target.value })
                        }
                        placeholder="https://x.com/tuproyecto"
                        className="input-25d w-full rounded-xl px-3 py-2 font-mono text-xs"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Solana Authorities & Token-2022 Extensions Matrix */}
              <div className="space-y-3 pt-2">
                <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                  Autoridades y Extensiones del Contrato Solana
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {SOLANA_CONTRACT_OPTIONS.map((opt) => {
                    const active = Boolean(solanaConfig[opt.key]);
                    const isExtensionOnly =
                      opt.requiresToken2022 && solanaConfig.programStandard === 'spl-token';
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => toggleSolanaOption(opt.key)}
                        aria-pressed={active}
                        className={`rounded-xl p-4 text-left border transition-all ${
                          active
                            ? 'bg-[#F6EFE6] border-[#6B4226] shadow-[0_3px_0_#CBB7A0]'
                            : 'bg-white border-[#E4D9CB] hover:border-[#CBB7A0]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="font-display text-sm font-bold text-[#2C1B12]">
                            {opt.title}
                          </span>
                          <span
                            className={`text-xs font-semibold shrink-0 ${
                              active ? 'text-[#6B4226]' : 'text-[#8C7666]'
                            }`}
                          >
                            {active ? 'Activo' : isExtensionOnly ? 'Token-2022' : 'Inactivo'}
                          </span>
                        </div>
                        <p className="text-xs text-[#6E5849] leading-relaxed">{opt.description}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Conditional Parameters for Solana TransferFeeConfig */}
              {solanaConfig.programStandard === 'token-2022' && solanaConfig.transferFeeEnabled && (
                <div className="surface-inset-25d rounded-xl p-4 space-y-4">
                  <p className="text-sm font-semibold text-[#2C1B12]">
                    Parámetros de TransferFeeConfig (Token-2022)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label htmlFor="sol-fee-bps" className="block text-xs font-semibold text-[#4D2E1A]">
                        Comisión en bps ({(solanaConfig.transferFeeBps / 100).toFixed(2)}% · máx. 10%)
                      </label>
                      <input
                        id="sol-fee-bps"
                        type="number"
                        min={0}
                        max={1000}
                        value={solanaConfig.transferFeeBps}
                        onChange={(e) =>
                          setSolanaConfig({
                            ...solanaConfig,
                            transferFeeBps: Math.max(0, Math.min(1000, Number(e.target.value))),
                          })
                        }
                        className="input-25d w-full rounded-xl px-3 py-2 font-mono tabular-nums text-sm"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="sol-max-fee" className="block text-xs font-semibold text-[#4D2E1A]">
                        Tope máximo de comisión por tx ({solanaConfig.symbol || 'TKN'})
                      </label>
                      <input
                        id="sol-max-fee"
                        type="number"
                        min="0"
                        value={solanaConfig.maxTransferFee}
                        onChange={(e) =>
                          setSolanaConfig({ ...solanaConfig, maxTransferFee: e.target.value })
                        }
                        className="input-25d w-full rounded-xl px-3 py-2 font-mono tabular-nums text-sm"
                      />
                    </div>
                    <div className="sm:col-span-2 space-y-1.5">
                      <label htmlFor="sol-withdraw-auth" className="block text-xs font-semibold text-[#4D2E1A]">
                        Autoridad de retiro de comisiones (Solana Base58)
                      </label>
                      <input
                        id="sol-withdraw-auth"
                        type="text"
                        value={solanaConfig.withdrawFeeAuthority}
                        onChange={(e) =>
                          setSolanaConfig({
                            ...solanaConfig,
                            withdrawFeeAuthority: e.target.value,
                          })
                        }
                        placeholder="Dirección Solana Base58 que podrá retirar las comisiones retenidas"
                        className="input-25d w-full rounded-xl px-3 py-2 font-mono text-sm"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Additional Admin Platform Fee Notice for Solana (when > 0) */}
              {activeTokenCreationFee && (
                <div className="rounded-xl border border-[#B4690E]/35 bg-[#FFF8EB] px-4 py-3 text-xs text-[#7A4407] space-y-1">
                  <p className="font-bold">
                    Comisión adicional de creación en {targetNetwork?.name}:{' '}
                    <span className="font-mono">
                      +{activeTokenCreationFee.tokenCreationFee} {activeTokenCreationFee.nativeSymbol}
                    </span>{' '}
                    (adicional a la renta/fee de la red)
                  </p>
                  <p className="font-mono break-all">
                    Se cobra atómicamente en la misma transacción hacia:{' '}
                    {activeTokenCreationFee.feeRecipientAddress || 'Pendiente de configurar'}
                  </p>
                </div>
              )}

              {/* Solana Action Buttons */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  disabled={estimatingRent}
                  onClick={handleValidateSolana}
                  className="btn-25d-secondary flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold whitespace-nowrap"
                >
                  <Hammer className="h-4 w-4" />
                  {estimatingRent ? 'Calculando renta...' : 'Auditar y Estimar Renta'}
                </button>

                {!phantomAddress ? (
                  <button
                    type="button"
                    disabled={phantomConnecting}
                    onClick={handleConnectPhantom}
                    className="btn-25d-primary flex-1 flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold whitespace-nowrap"
                  >
                    <Wallet className="h-4 w-4" />
                    {phantomConnecting
                      ? 'Conectando Phantom...'
                      : 'Conectar Phantom Wallet para Desplegar'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={deploying || Boolean(factorySettings?.limitReached)}
                    onClick={handleDeploySolana}
                    className="btn-25d-primary flex-1 flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold whitespace-nowrap disabled:opacity-50"
                  >
                    <Rocket className="h-4 w-4" />
                    {factorySettings?.limitReached
                      ? 'Límite de tokens alcanzado'
                      : deploying
                        ? statusMessage || 'Creando token en Solana...'
                        : `Crear ${solanaConfig.symbol || 'SPL'} en ${targetNetwork?.shortName || 'Solana'}`}
                  </button>
                )}
              </div>
            </>
          ) : (
            /* ==================================================================
             * EVM ERC-20 TOKEN CONFIGURATION (Intact + Solidity 0.5.17 Byzantium)
             * ================================================================== */
            <>
              {/* Selector de Estándar de Compilación Solidity y Target EVM */}
              <div className="space-y-2">
                <label className="block text-sm font-semibold text-[#4D2E1A]">
                  Estándar de Compilación Solidity y Target EVM
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setConfig((prev) => ({ ...prev, solidityProfile: '0.8.20-modern' }));
                      setCompileResult(null);
                    }}
                    className={`rounded-xl p-3.5 text-left transition-all border ${
                      (config.solidityProfile || '0.8.20-modern') === '0.8.20-modern'
                        ? 'border-[#B87333] bg-[#FBF4EB] shadow-sm'
                        : 'border-[#DFD3C3] bg-white hover:bg-[#FAF6F0]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#2C1B12]">
                        Solidity ^0.8.20 (EVM Moderno)
                      </span>
                      <span className="rounded-md bg-[#EFE6DA] px-2 py-0.5 font-mono text-[11px] font-bold text-[#6B4226]">
                        v0.8.20+
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#6E5849] leading-relaxed">
                      Estándar ERC-20 autocontenido con protección aritmética nativa para Ethereum, Arbitrum, Polygon, BSC, Base y Optimism.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setConfig((prev) => ({ ...prev, solidityProfile: '0.5.17-byzantium' }));
                      setCompileResult(null);
                    }}
                    className={`rounded-xl p-3.5 text-left transition-all border ${
                      config.solidityProfile === '0.5.17-byzantium'
                        ? 'border-[#1E6B45] bg-[#F0F9F4] shadow-sm'
                        : 'border-[#DFD3C3] bg-white hover:bg-[#FAF6F0]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#2C1B12]">
                        Solidity 0.5.17 · EVM Byzantium
                      </span>
                      <span className="rounded-md bg-[#E1F3E8] px-2 py-0.5 font-mono text-[11px] font-bold text-[#1E6B45]">
                        Byzantium · ERC-20
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#6E5849] leading-relaxed">
                      Contrato ERC-20 100% independiente sin OpenZeppelin ni dependencias externas (SafeMath, ReentrancyGuard y seguridad integrada). Ideal para <strong>Expanse Network</strong> y redes EVM clásicas.
                    </p>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="erc20-name" className="block text-sm font-semibold text-[#4D2E1A]">
                    Nombre del token
                  </label>
                  <input
                    id="erc20-name"
                    type="text"
                    value={config.name}
                    onChange={(e) => {
                      setConfig({ ...config, name: e.target.value });
                      setCompileResult(null);
                    }}
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 text-base"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="erc20-symbol" className="block text-sm font-semibold text-[#4D2E1A]">
                    Símbolo (Ticker)
                  </label>
                  <input
                    id="erc20-symbol"
                    type="text"
                    maxLength={12}
                    value={config.symbol}
                    onChange={(e) => {
                      setConfig({ ...config, symbol: e.target.value.toUpperCase() });
                      setCompileResult(null);
                    }}
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono uppercase text-base"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="erc20-supply" className="block text-sm font-semibold text-[#4D2E1A]">
                    Suministro inicial
                  </label>
                  <input
                    id="erc20-supply"
                    type="number"
                    min="1"
                    value={config.initialSupply}
                    onChange={(e) => {
                      setConfig({ ...config, initialSupply: e.target.value });
                      setCompileResult(null);
                    }}
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono tabular-nums text-base"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="erc20-decimals" className="block text-sm font-semibold text-[#4D2E1A]">
                    Decimales (0 – 18)
                  </label>
                  <input
                    id="erc20-decimals"
                    type="number"
                    min={0}
                    max={18}
                    value={config.decimals}
                    onChange={(e) => {
                      setConfig({
                        ...config,
                        decimals: Math.max(0, Math.min(18, Number(e.target.value))),
                      });
                      setCompileResult(null);
                    }}
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono tabular-nums text-base"
                  />
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label htmlFor="erc20-logo" className="block text-sm font-semibold text-[#4D2E1A]">
                    URI / URL de Imagen del Token (Logo para MetaMask y Wallets)
                  </label>
                  <div className="flex items-center gap-3">
                    <input
                      id="erc20-logo"
                      type="text"
                      value={config.logoUri}
                      onChange={(e) => {
                        setConfig({ ...config, logoUri: e.target.value });
                        setCompileResult(null);
                      }}
                      placeholder="https://... o ipfs://... (PNG, SVG o WebP cuadrado recomendado)"
                      className="input-25d flex-1 rounded-xl px-3.5 py-2.5 font-mono text-sm"
                    />
                    {config.logoUri.trim() && (
                      <img
                        src={
                          config.logoUri.trim().startsWith('ipfs://')
                            ? `https://ipfs.io/ipfs/${config.logoUri.trim().slice(7)}`
                            : config.logoUri.trim()
                        }
                        alt={`Vista previa ${config.symbol}`}
                        referrerPolicy="no-referrer"
                        className="h-11 w-11 rounded-xl border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0"
                      />
                    )}
                  </div>
                  <p className="text-xs text-[#6E5849]">
                    Esta URI se guarda como <code>tokenURI</code> en el contrato y se envía
                    automáticamente a MetaMask u otra billetera al añadir el token.
                  </p>
                </div>

                {/* Project Website & Social Links saved in Smart Contract */}
                <div className="sm:col-span-2 surface-inset-25d rounded-xl p-4 space-y-3">
                  <div>
                    <p className="text-sm font-bold text-[#2C1B12]">
                      Dirección del Proyecto y Redes Sociales (Guardado en el Contrato)
                    </p>
                    <p className="text-xs text-[#6E5849]">
                      Se guardan como constantes <code>projectURI</code>, <code>telegramURI</code>,{' '}
                      <code>discordURI</code> y <code>xURI</code> directamente dentro del contrato ERC-20.
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="erc20-project-url" className="block text-xs font-semibold text-[#4D2E1A]">
                      Dirección del Proyecto (Sitio Web / URL)
                    </label>
                    <input
                      id="erc20-project-url"
                      type="url"
                      value={config.projectUrl || ''}
                      onChange={(e) => {
                        setConfig({ ...config, projectUrl: e.target.value });
                        setCompileResult(null);
                      }}
                      placeholder="https://tuproyecto.com"
                      className="input-25d w-full rounded-xl px-3.5 py-2 font-mono text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="erc20-telegram-url" className="block text-xs font-semibold text-[#4D2E1A]">
                        Telegram
                      </label>
                      <input
                        id="erc20-telegram-url"
                        type="url"
                        value={config.telegramUrl || ''}
                        onChange={(e) => {
                          setConfig({ ...config, telegramUrl: e.target.value });
                          setCompileResult(null);
                        }}
                        placeholder="https://t.me/tuproyecto"
                        className="input-25d w-full rounded-xl px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="erc20-discord-url" className="block text-xs font-semibold text-[#4D2E1A]">
                        Discord
                      </label>
                      <input
                        id="erc20-discord-url"
                        type="url"
                        value={config.discordUrl || ''}
                        onChange={(e) => {
                          setConfig({ ...config, discordUrl: e.target.value });
                          setCompileResult(null);
                        }}
                        placeholder="https://discord.gg/tuproyecto"
                        className="input-25d w-full rounded-xl px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="erc20-x-url" className="block text-xs font-semibold text-[#4D2E1A]">
                        X (Twitter)
                      </label>
                      <input
                        id="erc20-x-url"
                        type="url"
                        value={config.xUrl || ''}
                        onChange={(e) => {
                          setConfig({ ...config, xUrl: e.target.value });
                          setCompileResult(null);
                        }}
                        placeholder="https://x.com/tuproyecto"
                        className="input-25d w-full rounded-xl px-3 py-2 font-mono text-xs"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Behavior Matrix */}
              <div className="space-y-3 pt-2">
                <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                  Comportamiento y Módulos de Seguridad
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {BEHAVIOR_OPTIONS.map((opt) => {
                    const active = Boolean(config[opt.key]);
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => toggleFeature(opt.key)}
                        aria-pressed={active}
                        className={`rounded-xl p-4 text-left border transition-all ${
                          active
                            ? 'bg-[#F6EFE6] border-[#6B4226] shadow-[0_3px_0_#CBB7A0]'
                            : 'bg-white border-[#E4D9CB] hover:border-[#CBB7A0]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="font-display text-sm font-bold text-[#2C1B12]">
                            {opt.title}
                          </span>
                          <span
                            className={`text-xs font-semibold ${
                              active ? 'text-[#6B4226]' : 'text-[#8C7666]'
                            }`}
                          >
                            {active ? 'Activo' : 'Inactivo'}
                          </span>
                        </div>
                        <p className="text-xs text-[#6E5849] leading-relaxed">{opt.description}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Conditional parameters for Capped / Taxable / AntiWhale */}
              {(config.capped || config.taxable || config.antiWhale) && (
                <div className="surface-inset-25d rounded-xl p-4 space-y-4">
                  <p className="text-sm font-semibold text-[#2C1B12]">
                    Parámetros de Módulos Seleccionados
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {config.capped && (
                      <div className="space-y-1.5">
                        <label htmlFor="erc20-max" className="block text-xs font-semibold text-[#4D2E1A]">
                          Suministro máximo (Capped)
                        </label>
                        <input
                          id="erc20-max"
                          type="number"
                          min={config.initialSupply}
                          value={config.maxSupply}
                          onChange={(e) => {
                            setConfig({ ...config, maxSupply: e.target.value });
                            setCompileResult(null);
                          }}
                          className="input-25d w-full rounded-xl px-3 py-2 font-mono tabular-nums text-sm"
                        />
                      </div>
                    )}

                    {config.antiWhale && (
                      <div className="space-y-1.5">
                        <label htmlFor="erc20-maxtx" className="block text-xs font-semibold text-[#4D2E1A]">
                          Monto máximo por transferencia
                        </label>
                        <input
                          id="erc20-maxtx"
                          type="number"
                          min="1"
                          value={config.maxTxAmount}
                          onChange={(e) => {
                            setConfig({ ...config, maxTxAmount: e.target.value });
                            setCompileResult(null);
                          }}
                          className="input-25d w-full rounded-xl px-3 py-2 font-mono tabular-nums text-sm"
                        />
                      </div>
                    )}

                    {config.taxable && (
                      <>
                        <div className="space-y-1.5">
                          <label htmlFor="erc20-tax" className="block text-xs font-semibold text-[#4D2E1A]">
                            Comisión en puntos básicos ({(config.taxBps / 100).toFixed(2)}% · máx. 10%)
                          </label>
                          <input
                            id="erc20-tax"
                            type="number"
                            min={0}
                            max={1000}
                            value={config.taxBps}
                            onChange={(e) => {
                              setConfig({
                                ...config,
                                taxBps: Math.max(0, Math.min(1000, Number(e.target.value))),
                              });
                              setCompileResult(null);
                            }}
                            className="input-25d w-full rounded-xl px-3 py-2 font-mono tabular-nums text-sm"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="erc20-treasury" className="block text-xs font-semibold text-[#4D2E1A]">
                            Dirección de tesorería
                          </label>
                          <input
                            id="erc20-treasury"
                            type="text"
                            value={config.taxTreasury}
                            onChange={(e) => {
                              setConfig({ ...config, taxTreasury: e.target.value });
                              setCompileResult(null);
                            }}
                            placeholder="0x..."
                            className="input-25d w-full rounded-xl px-3 py-2 font-mono text-sm"
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Additional Admin Platform Fee Notice for EVM (when > 0) */}
              {activeTokenCreationFee && (
                <div className="rounded-xl border border-[#B4690E]/35 bg-[#FFF8EB] px-4 py-3 text-xs text-[#7A4407] space-y-1">
                  <p className="font-bold">
                    Comisión adicional de creación en {targetNetwork?.name}:{' '}
                    <span className="font-mono">
                      +{activeTokenCreationFee.tokenCreationFee} {activeTokenCreationFee.nativeSymbol}
                    </span>{' '}
                    (adicional al gas de red)
                  </p>
                  <p className="font-mono break-all">
                    Requerida antes del despliegue · Destinatario:{' '}
                    {activeTokenCreationFee.feeRecipientAddress || 'Pendiente de configurar'}
                  </p>
                </div>
              )}

              {/* EVM Action Buttons */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  disabled={compiling}
                  onClick={handleCompile}
                  className="btn-25d-secondary flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold whitespace-nowrap"
                >
                  <Hammer className="h-4 w-4" />
                  {compiling ? 'Compilando Solidity...' : 'Compilar y Auditar'}
                </button>

                {!address ? (
                  <button
                    type="button"
                    onClick={onOpenWalletModal}
                    className="btn-25d-primary flex-1 flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold whitespace-nowrap"
                  >
                    <Wallet className="h-4 w-4" />
                    Conectar Wallet para Desplegar
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={deploying || compiling || Boolean(factorySettings?.limitReached)}
                    onClick={handleDeploy}
                    className="btn-25d-primary flex-1 flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold whitespace-nowrap disabled:opacity-50"
                  >
                    <Rocket className="h-4 w-4" />
                    {factorySettings?.limitReached
                      ? 'Límite de tokens alcanzado'
                      : deploying
                        ? statusMessage || 'Desplegando token...'
                        : `Desplegar ${config.symbol || 'ERC-20'} en ${targetNetwork?.shortName || 'EVM'}`}
                  </button>
                )}
              </div>
            </>
          )}

          {error && (
            <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
              {error}
            </div>
          )}

          {deployedResult && (
            <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] p-4 space-y-3">
              <div className="flex items-center gap-2 text-[#1E6B45] font-semibold">
                <CheckCircle2 className="h-5 w-5" />
                <span>
                  {deployedResult.isSolana
                    ? `Token Solana desplegado en ${deployedResult.chainName}`
                    : `Token ERC-20 desplegado en ${deployedResult.chainName}`}
                </span>
              </div>
              <div className="text-sm font-mono space-y-1 break-all">
                <p>
                  <span className="font-sans text-[#6E5849]">
                    {deployedResult.isSolana ? 'Dirección Mint SPL: ' : 'Contrato: '}
                  </span>
                  {deployedResult.contractAddress}
                </p>
                {deployedResult.isSolana && deployedResult.mintedAmountFormatted && (
                  <p>
                    <span className="font-sans text-[#6E5849]">Cantidad acuñada: </span>
                    <strong className="text-[#1E6B45]">
                      {Number(deployedResult.mintedAmountFormatted).toLocaleString('es-ES', {
                        maximumFractionDigits: deployedResult.decimals,
                      })}{' '}
                      {deployedResult.symbol}
                    </strong>
                    {deployedResult.verifiedOnChain ? ' (Verificado On-Chain)' : ''}
                  </p>
                )}
                {deployedResult.recipientAta && (
                  <p>
                    <span className="font-sans text-[#6E5849]">Cuenta Token (ATA): </span>
                    {deployedResult.recipientAta}
                  </p>
                )}
                {deployedResult.metadataPda && (
                  <p>
                    <span className="font-sans text-[#6E5849]">Cuenta Metadatos PDA: </span>
                    {deployedResult.metadataPda}
                  </p>
                )}
                {deployedResult.programId && (
                  <p>
                    <span className="font-sans text-[#6E5849]">Program ID: </span>
                    {deployedResult.programId}
                  </p>
                )}
                <p>
                  <span className="font-sans text-[#6E5849]">
                    {deployedResult.isSolana ? 'Firma Tx Solana: ' : 'Hash Tx: '}
                  </span>
                  {deployedResult.txHash}
                </p>
                {deployedResult.platformFeePaid && (
                  <p>
                    <span className="font-sans text-[#6E5849]">Comisión adicional pagada: </span>
                    <strong className="text-[#4D2E1A]">{deployedResult.platformFeePaid}</strong>
                    {deployedResult.platformFeeTxHash
                      ? ` (Tx: ${deployedResult.platformFeeTxHash.slice(0, 12)}...)`
                      : ' (incluida en la transacción)'}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-3">
                {deployedResult.explorerUrl && (
                  <a
                    href={deployedResult.explorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#6B4226] underline underline-offset-4"
                  >
                    {deployedResult.isSolana ? 'Ver Mint en Solscan' : 'Ver contrato en explorador'}{' '}
                    <ExternalLink className="h-4 w-4" />
                  </a>
                )}
                {deployedResult.txExplorerUrl && (
                  <a
                    href={deployedResult.txExplorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#6B4226] underline underline-offset-4"
                  >
                    Ver Tx en Solscan <ExternalLink className="h-4 w-4" />
                  </a>
                )}
                {deployedResult.metadataUri && /^https?:\/\//i.test(deployedResult.metadataUri) && (
                  <a
                    href={deployedResult.metadataUri}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#6B4226] underline underline-offset-4"
                  >
                    Ver JSON Metadatos <ExternalLink className="h-4 w-4" />
                  </a>
                )}
                {!deployedResult.isSolana && (
                  <button
                    type="button"
                    onClick={() =>
                      watchAssetInWallet({
                        address: deployedResult.contractAddress,
                        symbol: deployedResult.symbol,
                        decimals: deployedResult.decimals,
                        image: deployedResult.logoUri,
                      })
                    }
                    className="btn-25d-secondary rounded-lg px-3 py-1.5 text-xs font-semibold"
                  >
                    Añadir {deployedResult.symbol} a MetaMask
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Right: Code / Program Blueprint Preview + Real-Time Security Audit */}
        <aside className="lg:col-span-5 space-y-6">
          <div className="surface-25d rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E8DFD3]">
              <div className="flex items-center gap-2">
                <Coins className="h-5 w-5 text-[#6B4226]" />
                <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                  {isSolanaTarget
                    ? 'Configuración del Contrato Solana'
                    : 'Código Solidity Generado'}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(
                      isSolanaTarget ? generatedSolanaSpec : generatedSolidity
                    );
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] hover:text-[#4D2E1A]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copied ? 'Copiado' : 'Copiar'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCode((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] hover:text-[#4D2E1A]"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  {showCode ? 'Contraer' : 'Ver código'}
                </button>
              </div>
            </div>

            {isSolanaTarget ? (
              <div className="text-sm text-[#6E5849] space-y-1.5">
                <p>
                  Programa:{' '}
                  <strong className="text-[#2C1B12]">
                    {solanaConfig.programStandard === 'token-2022'
                      ? 'SPL Token-2022 (Token Extensions)'
                      : 'SPL Token Clásico + Metaplex V3'}
                  </strong>
                </p>
                <p className="break-all">
                  Program ID:{' '}
                  <strong className="font-mono text-xs text-[#2C1B12]">
                    {solanaConfig.programStandard === 'token-2022'
                      ? SOLANA_TOKEN_2022_PROGRAM_ID
                      : SOLANA_SPL_TOKEN_PROGRAM_ID}
                  </strong>
                </p>
                <p>
                  Renta + Fee estimado:{' '}
                  <strong className="font-mono tabular-nums text-[#1E6B45]">
                    {solanaRentEstimate
                      ? `${Number(solanaRentEstimate.totalEstimatedSol).toFixed(6)} SOL`
                      : estimatingRent
                        ? 'Consultando RPC Solana...'
                        : '—'}
                  </strong>
                </p>
                {solanaRentEstimate && (
                  <p className="text-xs font-mono text-[#6E5849]">
                    Mint: {solanaRentEstimate.mintAccountBytes} B · Metadatos:{' '}
                    {solanaRentEstimate.metadataBytes} B · Extensiones:{' '}
                    {solanaRentEstimate.extensionCount}
                    {solanaRentEstimate.platformFeeSol && Number(solanaRentEstimate.platformFeeSol) > 0
                      ? ` · Fee plataforma: +${solanaRentEstimate.platformFeeSol} SOL`
                      : ''}
                  </p>
                )}
              </div>
            ) : (
              <div className="text-sm text-[#6E5849] space-y-1.5">
                <p>
                  Estándar:{' '}
                  <strong className="text-[#2C1B12]">
                    {config.solidityProfile === '0.5.17-byzantium'
                      ? 'Solidity 0.5.17 · EVM Target Byzantium (ERC-20 Independiente + SafeMath)'
                      : 'Solidity ^0.8.20 (ERC-20 Autocontenido)'}
                  </strong>
                </p>
                <p>
                  Líneas generadas:{' '}
                  <strong className="font-mono tabular-nums text-[#2C1B12]">
                    {generatedSolidity.split('\n').length}
                  </strong>
                </p>
                {compileResult && (
                  <p>
                    Compilador:{' '}
                    <strong className="font-mono text-xs text-[#1E6B45]">
                      solc {compileResult.compilerVersion.split('+')[0]}
                      {compileResult.evmVersion ? ` (EVM: ${compileResult.evmVersion})` : ''} ·{' '}
                      {compileResult.contracts[0]?.bytecodeSizeBytes.toLocaleString('es-ES') ?? 0}{' '}
                      bytes
                    </strong>
                  </p>
                )}
              </div>
            )}

            {showCode && (
              <pre className="surface-inset-25d rounded-xl p-4 font-mono text-xs text-[#2C1B12] overflow-x-auto max-h-[380px] leading-relaxed">
                {isSolanaTarget ? generatedSolanaSpec : generatedSolidity}
              </pre>
            )}
          </div>

          <div className="surface-25d rounded-2xl p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-[#2C1B12]">
              Auditoría de Seguridad en Tiempo Real
            </h3>
            {isSolanaTarget ? (
              solanaAuditReport ? (
                <AuditFindingsList report={solanaAuditReport} compact />
              ) : null
            ) : compileResult ? (
              <AuditFindingsList report={compileResult.audit} compact />
            ) : (
              <p className="text-sm text-[#6E5849] leading-relaxed">
                Haz clic en <strong>Compilar y Auditar</strong> para compilar el contrato con el
                compilador Solidity oficial e inspeccionar vulnerabilidades antes de desplegarlo.
              </p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

