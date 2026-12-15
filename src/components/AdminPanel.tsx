import { useCallback, useEffect, useMemo, useState } from 'react';
import { ethers } from 'ethers';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Coins,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Lock,
  LogOut,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Vault,
  Wallet,
} from 'lucide-react';
import type {
  AdminCustodyVaultOverview,
  AdminVaultStatus,
  AdminWrappedCreationFlowMode,
  BridgeTransferFeeChargeTarget,
  BridgeTransferFeeCollectionMode,
  BridgeTransferFeeConfig,
  BridgeTransferFeeValueMode,
  ChainCreationFeeEntry,
  CreationFeesConfig,
  Erc20TokenInfo,
  EvmNetwork,
  NetworkBalance,
  SolidityCompileResult,
  SolidityCompilerProfile,
  TokenFactorySettings,
  WrappedTokenMapping,
} from '../types/blockchain';
import { encryptedPost } from '../lib/cryptoClient';
import { generateWrappedTokenSolidity } from '../lib/solidityTemplates';
import {
  connectPhantomWallet,
  executeSolanaTransferWithPhantom,
  getPhantomSolanaProvider,
  isSolanaNetworkLike,
  isValidSolanaAddressClient,
} from '../lib/solanaWallet';
import { getEffectiveChainLogo } from '../lib/chainLogos';
import { AdminExchangeSection } from './AdminExchangeSection';

const ERC20_TRANSFER_ABI = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
];

const WRAPPED_MINT_ABI = [
  'function mintWrapped(address recipient, uint256 amount, bytes32 originLockTxHash) external',
];

function resolveMediaUri(uri?: string): string {
  const clean = (uri || '').trim();
  if (!clean) return '';
  if (clean.startsWith('ipfs://')) {
    return `https://ipfs.io/ipfs/${clean.slice(7)}`;
  }
  return clean;
}

interface AdminPanelProps {
  onNetworksMutated: () => Promise<void>;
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
  watchAssetInWallet: (token: {
    address: string;
    symbol: string;
    decimals: number;
    image?: string;
  }) => Promise<boolean>;
}

const EMPTY_NETWORK_FORM: Omit<EvmNetwork, 'updatedAt'> = {
  id: '',
  name: '',
  shortName: '',
  chainId: 0,
  chainType: 'evm',
  rpcUrl: '',
  explorerUrl: '',
  nativeCurrency: {
    name: '',
    symbol: '',
    decimals: 18,
  },
  bridgeVaultAddress: '',
  logoUri: '',
  wrappedTokenSupport: true,
  showInBridge: true,
  sponsorDestinationFee: false,
  isTestnet: false,
  active: true,
};

export function AdminPanel({
  onNetworksMutated,
  address,
  walletChainId,
  balances,
  onOpenWalletModal,
  onRefreshBalances,
  onRefreshLedger,
  getBrowserProviderAndSigner,
  switchOrAddNetwork,
  watchAssetInWallet,
}: AdminPanelProps) {
  const [vaultStatus, setVaultStatus] = useState<AdminVaultStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [adminToken, setAdminToken] = useState<string | null>(() =>
    sessionStorage.getItem('terrabridge_admin_token')
  );

  // Auth form state
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Network management state
  const [adminNetworks, setAdminNetworks] = useState<EvmNetwork[]>([]);
  const [networksIntegrityValid, setNetworksIntegrityValid] = useState(true);
  const [editingNet, setEditingNet] = useState<Omit<EvmNetwork, 'updatedAt'> | null>(null);
  const [savingNet, setSavingNet] = useState(false);
  const [togglingNetId, setTogglingNetId] = useState<string | null>(null);
  const [togglingSponsorNetId, setTogglingSponsorNetId] = useState<string | null>(null);
  const [netMessage, setNetMessage] = useState<string | null>(null);
  const [netError, setNetError] = useState<string | null>(null);

  // Live RPC probe state
  const [testingRpc, setTestingRpc] = useState(false);
  const [rpcTestResult, setRpcTestResult] = useState<{
    ok: boolean;
    chainId?: number;
    blockNumber?: number;
    latencyMs?: number;
    error?: string;
  } | null>(null);

  // Password rotation state
  const [showRotatePw, setShowRotatePw] = useState(false);
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [rotateStatus, setRotateStatus] = useState<string | null>(null);

  // Internal Custody Vault & Locked Assets state + Admin-only private key inspection
  const [custodyVault, setCustodyVault] = useState<AdminCustodyVaultOverview | null>(null);
  const [loadingCustody, setLoadingCustody] = useState(false);
  const [showKeyPrompt, setShowKeyPrompt] = useState(false);
  const [keyRevealPassword, setKeyRevealPassword] = useState('');
  const [revealingKey, setRevealingKey] = useState(false);
  const [keyRevealError, setKeyRevealError] = useState<string | null>(null);
  const [revealedPrivateKey, setRevealedPrivateKey] = useState<string | null>(null);
  const [revealedSolanaPrivateKey, setRevealedSolanaPrivateKey] = useState<string | null>(null);
  const [copiedPrivateKey, setCopiedPrivateKey] = useState(false);
  const [copiedSolanaPrivateKey, setCopiedSolanaPrivateKey] = useState(false);
  const [adminPhantomAddress, setAdminPhantomAddress] = useState<string | null>(null);

  // Encrypted Additional Creation Fees state (Tokens & Smart Contracts per network)
  const [defaultEvmFeeRecipient, setDefaultEvmFeeRecipient] = useState('');
  const [defaultSolanaFeeRecipient, setDefaultSolanaFeeRecipient] = useState('');
  const [perChainFeeDraft, setPerChainFeeDraft] = useState<Record<string, ChainCreationFeeEntry>>({});
  const [creationFeesIntegrityValid, setCreationFeesIntegrityValid] = useState(true);
  const [creationFeesUpdatedAt, setCreationFeesUpdatedAt] = useState('');
  const [loadingCreationFees, setLoadingCreationFees] = useState(false);
  const [savingCreationFees, setSavingCreationFees] = useState(false);
  const [creationFeesMessage, setCreationFeesMessage] = useState<string | null>(null);
  const [creationFeesError, setCreationFeesError] = useState<string | null>(null);

  // Encrypted Global Token Creation Limit state
  const [tokenFactorySettings, setTokenFactorySettings] = useState<TokenFactorySettings | null>(null);
  const [tokenLimitDraft, setTokenLimitDraft] = useState<string>('100');
  const [loadingTokenLimit, setLoadingTokenLimit] = useState(false);
  const [savingTokenLimit, setSavingTokenLimit] = useState(false);
  const [tokenLimitMessage, setTokenLimitMessage] = useState<string | null>(null);
  const [tokenLimitError, setTokenLimitError] = useState<string | null>(null);

  // Inline delete confirmation for Bridge / Wrapped tokens
  const [confirmDeleteWrappedId, setConfirmDeleteWrappedId] = useState<string | null>(null);
  const [deletingWrappedId, setDeletingWrappedId] = useState<string | null>(null);

  // Encrypted Bridge Transfer Fee state + Wrapped Pre-Check Flow Mode
  const [btfEnabled, setBtfEnabled] = useState(false);
  const [btfValueMode, setBtfValueMode] = useState<BridgeTransferFeeValueMode>('fixed');
  const [btfChargeTarget, setBtfChargeTarget] = useState<BridgeTransferFeeChargeTarget>('source');
  const [btfCollectionMode, setBtfCollectionMode] =
    useState<BridgeTransferFeeCollectionMode>('included_in_tx');
  const [btfSourceFeeValue, setBtfSourceFeeValue] = useState('0');
  const [btfDestFeeValue, setBtfDestFeeValue] = useState('0');
  const [btfEvmRecipient, setBtfEvmRecipient] = useState('');
  const [btfSolanaRecipient, setBtfSolanaRecipient] = useState('');
  const [wrappedCreationFlowMode, setWrappedCreationFlowMode] =
    useState<AdminWrappedCreationFlowMode>('precheck_destination_first');
  const [btfIntegrityValid, setBtfIntegrityValid] = useState(true);
  const [btfUpdatedAt, setBtfUpdatedAt] = useState('');
  const [loadingBtf, setLoadingBtf] = useState(false);
  const [savingBtf, setSavingBtf] = useState(false);
  const [btfMessage, setBtfMessage] = useState<string | null>(null);
  const [btfError, setBtfError] = useState<string | null>(null);

  // Admin-only Wrapped Tokens Registry & Creation state
  const [wrappedList, setWrappedList] = useState<WrappedTokenMapping[]>([]);
  const [loadingWrapped, setLoadingWrapped] = useState(false);
  const [showCreateWrapped, setShowCreateWrapped] = useState(false);
  const [wrappedSourceNetId, setWrappedSourceNetId] = useState('');
  const [wrappedDestNetId, setWrappedDestNetId] = useState('');
  const [wrappedAssetKind, setWrappedAssetKind] = useState<'native' | 'erc20'>('native');
  const [wrappedErc20Addr, setWrappedErc20Addr] = useState('');
  const [wrappedErc20Info, setWrappedErc20Info] = useState<Erc20TokenInfo | null>(null);
  const [loadingWrappedToken, setLoadingWrappedToken] = useState(false);
  const [wrappedTokenErr, setWrappedTokenErr] = useState<string | null>(null);
  const [wrappedLogoUri, setWrappedLogoUri] = useState('');
  const [wrappedAmount, setWrappedAmount] = useState('');
  const [wrappedRecipient, setWrappedRecipient] = useState('');
  const [existingWrappedAddr, setExistingWrappedAddr] = useState('');
  const [deployingWrapped, setDeployingWrapped] = useState(false);
  const [wrappedStep, setWrappedStep] = useState('');
  const [wrappedExecError, setWrappedExecError] = useState<string | null>(null);
  const [wrappedSuccess, setWrappedSuccess] = useState<{
    symbol: string;
    contractAddress: string;
    decimals: number;
    logoUri?: string;
    sourceTxHash: string;
    destTxHash?: string;
  } | null>(null);
  const [togglingWrappedId, setTogglingWrappedId] = useState<string | null>(null);
  const [editingLogoId, setEditingLogoId] = useState<string | null>(null);
  const [editingLogoValue, setEditingLogoValue] = useState('');
  const [wrappedSolidityProfile, setWrappedSolidityProfile] =
    useState<SolidityCompilerProfile>('0.8.20-modern');
  const [showWrappedSolidityPreview, setShowWrappedSolidityPreview] = useState(false);

  // Admin-only Link Two Existing Tokens (or Native Currency <-> Existing Token) Bridge state
  const [showLinkExisting, setShowLinkExisting] = useState(false);
  const [linkNetAId, setLinkNetAId] = useState('');
  const [linkAssetAKind, setLinkAssetAKind] = useState<'erc20' | 'native'>('erc20');
  const [linkTokenAAddr, setLinkTokenAAddr] = useState('');
  const [linkTokenAInfo, setLinkTokenAInfo] = useState<Erc20TokenInfo | null>(null);
  const [loadingLinkTokenA, setLoadingLinkTokenA] = useState(false);
  const [linkTokenAErr, setLinkTokenAErr] = useState<string | null>(null);

  const [linkNetBId, setLinkNetBId] = useState('');
  const [linkAssetBKind, setLinkAssetBKind] = useState<'erc20' | 'native'>('erc20');
  const [linkTokenBAddr, setLinkTokenBAddr] = useState('');
  const [linkTokenBInfo, setLinkTokenBInfo] = useState<Erc20TokenInfo | null>(null);
  const [loadingLinkTokenB, setLoadingLinkTokenB] = useState(false);
  const [linkTokenBErr, setLinkTokenBErr] = useState<string | null>(null);

  const [linkLogoUri, setLinkLogoUri] = useState('');
  const [linkingExistingPair, setLinkingExistingPair] = useState(false);
  const [linkExistingError, setLinkExistingError] = useState<string | null>(null);
  const [linkExistingSuccess, setLinkExistingSuccess] = useState<WrappedTokenMapping | null>(null);

  useEffect(() => {
    if (address && !wrappedRecipient) {
      setWrappedRecipient(address);
    }
  }, [address, wrappedRecipient]);

  useEffect(() => {
    if (adminNetworks.length === 0) return;
    if (!wrappedSourceNetId || !adminNetworks.some((n) => n.id === wrappedSourceNetId)) {
      setWrappedSourceNetId(adminNetworks[0].id);
    }
    if (
      !wrappedDestNetId ||
      !adminNetworks.some((n) => n.id === wrappedDestNetId) ||
      wrappedDestNetId === wrappedSourceNetId
    ) {
      const alt =
        adminNetworks.find((n) => n.id !== (wrappedSourceNetId || adminNetworks[0].id)) ||
        adminNetworks[0];
      setWrappedDestNetId(alt.id);
    }
    if (!linkNetAId || !adminNetworks.some((n) => n.id === linkNetAId)) {
      setLinkNetAId(adminNetworks[0].id);
    }
    if (
      !linkNetBId ||
      !adminNetworks.some((n) => n.id === linkNetBId) ||
      linkNetBId === linkNetAId
    ) {
      const altLink =
        adminNetworks.find((n) => n.id !== (linkNetAId || adminNetworks[0].id)) ||
        adminNetworks[0];
      setLinkNetBId(altLink.id);
    }
  }, [adminNetworks, wrappedSourceNetId, wrappedDestNetId, linkNetAId, linkNetBId]);

  const wrappedSourceNet = useMemo(
    () => adminNetworks.find((n) => n.id === wrappedSourceNetId) || adminNetworks[0] || null,
    [adminNetworks, wrappedSourceNetId]
  );
  const wrappedDestNet = useMemo(
    () => adminNetworks.find((n) => n.id === wrappedDestNetId) || adminNetworks[1] || adminNetworks[0] || null,
    [adminNetworks, wrappedDestNetId]
  );

  const linkNetA = useMemo(
    () => adminNetworks.find((n) => n.id === linkNetAId) || adminNetworks[0] || null,
    [adminNetworks, linkNetAId]
  );
  const linkNetB = useMemo(
    () => adminNetworks.find((n) => n.id === linkNetBId) || adminNetworks[1] || adminNetworks[0] || null,
    [adminNetworks, linkNetBId]
  );

  const wrappedSourceIsSolana = isSolanaNetworkLike(wrappedSourceNet);
  const wrappedDestIsSolana = isSolanaNetworkLike(wrappedDestNet);
  const linkNetAIsSolana = isSolanaNetworkLike(linkNetA);
  const linkNetBIsSolana = isSolanaNetworkLike(linkNetB);

  useEffect(() => {
    const provider = getPhantomSolanaProvider();
    if (provider?.publicKey?.toBase58) {
      setAdminPhantomAddress(provider.publicKey.toBase58());
    }
  }, []);

  const wrappedSourceBal = useMemo(
    () => balances.find((b) => b.chainId === wrappedSourceNet?.chainId),
    [balances, wrappedSourceNet]
  );

  const loadVaultStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch('/api/admin/status');
      if (res.ok) {
        setVaultStatus((await res.json()) as AdminVaultStatus);
      }
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadAdminNetworks = useCallback(async (token: string) => {
    const res = await fetch('/api/admin/networks', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) {
      sessionStorage.removeItem('terrabridge_admin_token');
      setAdminToken(null);
      return;
    }
    if (res.ok) {
      const data = (await res.json()) as {
        networks: EvmNetwork[];
        integrityValid: boolean;
      };
      setAdminNetworks(data.networks || []);
      setNetworksIntegrityValid(data.integrityValid);
    }
  }, []);

  const loadCustodyVault = useCallback(async (token: string) => {
    setLoadingCustody(true);
    try {
      const res = await fetch('/api/admin/custody-vault', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setCustodyVault((await res.json()) as AdminCustodyVaultOverview);
      }
    } finally {
      setLoadingCustody(false);
    }
  }, []);

  const loadAdminWrappedTokens = useCallback(async (token: string) => {
    setLoadingWrapped(true);
    try {
      const res = await fetch('/api/admin/wrapped-tokens', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { wrappedMappings: WrappedTokenMapping[] };
        setWrappedList(data.wrappedMappings || []);
      }
    } finally {
      setLoadingWrapped(false);
    }
  }, []);

  const loadCreationFees = useCallback(async (token: string) => {
    setLoadingCreationFees(true);
    try {
      const res = await fetch('/api/admin/creation-fees', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          config: CreationFeesConfig;
          integrityValid: boolean;
        };
        setDefaultEvmFeeRecipient(data.config?.defaultEvmRecipient || '');
        setDefaultSolanaFeeRecipient(data.config?.defaultSolanaRecipient || '');
        setPerChainFeeDraft(data.config?.perChain || {});
        setCreationFeesUpdatedAt(data.config?.updatedAt || '');
        setCreationFeesIntegrityValid(data.integrityValid !== false);
      }
    } finally {
      setLoadingCreationFees(false);
    }
  }, []);

  const loadBridgeTransferFee = useCallback(async (token: string) => {
    setLoadingBtf(true);
    try {
      const res = await fetch('/api/admin/bridge-transfer-fee', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          config: BridgeTransferFeeConfig;
          integrityValid: boolean;
        };
        if (data.config) {
          setBtfEnabled(Boolean(data.config.enabled));
          setBtfValueMode(data.config.valueMode || 'fixed');
          setBtfChargeTarget(data.config.chargeTarget || 'source');
          setBtfCollectionMode(data.config.collectionMode || 'included_in_tx');
          setBtfSourceFeeValue(data.config.sourceFeeValue || '0');
          setBtfDestFeeValue(data.config.destinationFeeValue || '0');
          setBtfEvmRecipient(data.config.evmFeeRecipientAddress || '');
          setBtfSolanaRecipient(data.config.solanaFeeRecipientAddress || '');
          setWrappedCreationFlowMode(
            data.config.wrappedCreationFlowMode || 'precheck_destination_first'
          );
          setBtfUpdatedAt(data.config.updatedAt || '');
        }
        setBtfIntegrityValid(data.integrityValid !== false);
      }
    } finally {
      setLoadingBtf(false);
    }
  }, []);

  const loadTokenFactorySettings = useCallback(async (token: string) => {
    setLoadingTokenLimit(true);
    try {
      const res = await fetch('/api/admin/token-factory-settings', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { settings: TokenFactorySettings };
        if (data.settings) {
          setTokenFactorySettings(data.settings);
          setTokenLimitDraft(String(data.settings.maxTokensLimit));
        }
      }
    } finally {
      setLoadingTokenLimit(false);
    }
  }, []);

  useEffect(() => {
    loadVaultStatus();
  }, [loadVaultStatus]);

  useEffect(() => {
    if (adminToken) {
      loadAdminNetworks(adminToken);
      loadCustodyVault(adminToken);
      loadAdminWrappedTokens(adminToken);
      loadCreationFees(adminToken);
      loadBridgeTransferFee(adminToken);
      loadTokenFactorySettings(adminToken);
    }
  }, [
    adminToken,
    loadAdminNetworks,
    loadCustodyVault,
    loadAdminWrappedTokens,
    loadCreationFees,
    loadBridgeTransferFee,
    loadTokenFactorySettings,
  ]);

  const handleSetupAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (password.length < 10) {
      setAuthError('La clave maestra debe tener al menos 10 caracteres.');
      return;
    }
    if (password !== confirmPassword) {
      setAuthError('Las claves ingresadas no coinciden.');
      return;
    }
    setAuthLoading(true);
    try {
      const data = await encryptedPost<{ token: string }>('/api/admin/setup', { password });
      sessionStorage.setItem('terrabridge_admin_token', data.token);
      setAdminToken(data.token);
      setPassword('');
      setConfirmPassword('');
      await loadVaultStatus();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Error creando la bóveda cifrada.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLoginAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    try {
      const data = await encryptedPost<{ token: string }>('/api/admin/login', { password });
      sessionStorage.setItem('terrabridge_admin_token', data.token);
      setAdminToken(data.token);
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Error de autenticación.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = () => {
    sessionStorage.removeItem('terrabridge_admin_token');
    setAdminToken(null);
    setEditingNet(null);
    setRevealedPrivateKey(null);
    setRevealedSolanaPrivateKey(null);
    setShowKeyPrompt(false);
    setKeyRevealPassword('');
  };

  const handleTestRpc = async (rpcUrl: string) => {
    setTestingRpc(true);
    setRpcTestResult(null);
    try {
      const res = await fetch('/api/rpc/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rpcUrl }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        chainId?: number;
        blockNumber?: number;
        latencyMs?: number;
        error?: string;
      };
      setRpcTestResult(data);
      if (data.ok && data.chainId && editingNet && !editingNet.chainId) {
        setEditingNet({ ...editingNet, chainId: data.chainId });
      }
    } catch (err) {
      setRpcTestResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Fallo de red al probar RPC.',
      });
    } finally {
      setTestingRpc(false);
    }
  };

  const handleSaveNetwork = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !editingNet) return;
    setSavingNet(true);
    setNetError(null);
    setNetMessage(null);
    try {
      const resp = await encryptedPost<{ networks: EvmNetwork[] }>(
        '/api/admin/networks',
        editingNet,
        { Authorization: `Bearer ${adminToken}` }
      );
      setAdminNetworks(resp.networks);
      setEditingNet(null);
      setRpcTestResult(null);
      setNetMessage('Red guardada y sellada criptográficamente en data/networks.json.');
      await onNetworksMutated();
      await loadVaultStatus();
    } catch (err) {
      setNetError(err instanceof Error ? err.message : 'No se pudo guardar la red.');
    } finally {
      setSavingNet(false);
    }
  };

  const handleToggleNetworkInBridge = async (net: EvmNetwork, nextVisible: boolean) => {
    if (!adminToken) return;
    setTogglingNetId(net.id);
    setNetError(null);
    setNetMessage(null);
    try {
      const resp = await encryptedPost<{ networks: EvmNetwork[] }>(
        '/api/admin/networks',
        {
          ...net,
          showInBridge: nextVisible,
          active: nextVisible ? true : net.active,
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setAdminNetworks(resp.networks);
      setNetMessage(
        nextVisible
          ? `Red "${net.name}" marcada para usarse en el puente.`
          : `Red "${net.name}" ocultada del puente.`
      );
      await onNetworksMutated();
    } catch (err) {
      setNetError(err instanceof Error ? err.message : 'No se pudo actualizar la visibilidad en el puente.');
    } finally {
      setTogglingNetId(null);
    }
  };

  const handleToggleNetworkSponsorFee = async (net: EvmNetwork, nextSponsored: boolean) => {
    if (!adminToken) return;
    setTogglingSponsorNetId(net.id);
    setNetError(null);
    setNetMessage(null);
    try {
      const resp = await encryptedPost<{ networks: EvmNetwork[] }>(
        '/api/admin/networks',
        {
          ...net,
          sponsorDestinationFee: nextSponsored,
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setAdminNetworks(resp.networks);
      setNetMessage(
        nextSponsored
          ? `Red "${net.name}" marcada: la wallet del sistema pagará el fee de entrega cuando sea destino (si tiene ${net.nativeCurrency.symbol}) + enviará 100% del fee gastado una sola vez a cada dirección receptora.`
          : `Red "${net.name}" desmarcada: el usuario cubrirá el fee de entrega en destino de manera normal.`
      );
      await onNetworksMutated();
    } catch (err) {
      setNetError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar la configuración de pago de fee en destino.'
      );
    } finally {
      setTogglingSponsorNetId(null);
    }
  };

  const updatePerChainFeeField = (
    chainId: number,
    field: 'tokenCreationFee' | 'contractCreationFee' | 'feeRecipientAddress',
    value: string
  ) => {
    const key = String(chainId);
    setPerChainFeeDraft((prev) => {
      const current = prev[key] || {
        chainId,
        tokenCreationFee: '0',
        contractCreationFee: '0',
        feeRecipientAddress: '',
      };
      return {
        ...prev,
        [key]: {
          ...current,
          chainId,
          [field]: value,
        },
      };
    });
  };

  const handleSaveCreationFees = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setSavingCreationFees(true);
    setCreationFeesError(null);
    setCreationFeesMessage(null);
    try {
      const normalizedPerChain: Record<string, ChainCreationFeeEntry> = {};
      for (const net of adminNetworks) {
        const key = String(net.chainId);
        const entry = perChainFeeDraft[key];
        normalizedPerChain[key] = {
          chainId: net.chainId,
          tokenCreationFee: (entry?.tokenCreationFee ?? '0').trim() || '0',
          contractCreationFee: (entry?.contractCreationFee ?? '0').trim() || '0',
          feeRecipientAddress: (entry?.feeRecipientAddress ?? '').trim(),
        };
      }

      const resp = await encryptedPost<{
        ok: boolean;
        config: CreationFeesConfig;
        integrityValid: boolean;
      }>(
        '/api/admin/creation-fees',
        {
          defaultEvmRecipient: defaultEvmFeeRecipient.trim(),
          defaultSolanaRecipient: defaultSolanaFeeRecipient.trim(),
          perChain: normalizedPerChain,
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setDefaultEvmFeeRecipient(resp.config.defaultEvmRecipient || '');
      setDefaultSolanaFeeRecipient(resp.config.defaultSolanaRecipient || '');
      setPerChainFeeDraft(resp.config.perChain || {});
      setCreationFeesUpdatedAt(resp.config.updatedAt || '');
      setCreationFeesIntegrityValid(resp.integrityValid !== false);
      setCreationFeesMessage(
        'Comisiones adicionales guardadas y cifradas en disco (AES-256-GCM + HMAC-SHA256). Se aplicarán obligatoriamente al crear tokens y contratos.'
      );
    } catch (err) {
      setCreationFeesError(
        err instanceof Error
          ? err.message
          : 'No se pudo guardar la configuración cifrada de comisiones.'
      );
    } finally {
      setSavingCreationFees(false);
    }
  };

  const handleSaveBridgeTransferFee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setSavingBtf(true);
    setBtfError(null);
    setBtfMessage(null);
    try {
      const resp = await encryptedPost<{
        ok: boolean;
        config: BridgeTransferFeeConfig;
        integrityValid: boolean;
      }>(
        '/api/admin/bridge-transfer-fee',
        {
          enabled: btfEnabled,
          valueMode: btfValueMode,
          chargeTarget: btfChargeTarget,
          collectionMode: btfCollectionMode,
          sourceFeeValue: btfSourceFeeValue.trim() || '0',
          destinationFeeValue: btfDestFeeValue.trim() || '0',
          evmFeeRecipientAddress: btfEvmRecipient.trim(),
          solanaFeeRecipientAddress: btfSolanaRecipient.trim(),
          wrappedCreationFlowMode,
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setBtfEnabled(Boolean(resp.config.enabled));
      setBtfValueMode(resp.config.valueMode);
      setBtfChargeTarget(resp.config.chargeTarget);
      setBtfCollectionMode(resp.config.collectionMode);
      setBtfSourceFeeValue(resp.config.sourceFeeValue || '0');
      setBtfDestFeeValue(resp.config.destinationFeeValue || '0');
      setBtfEvmRecipient(resp.config.evmFeeRecipientAddress || '');
      setBtfSolanaRecipient(resp.config.solanaFeeRecipientAddress || '');
      setWrappedCreationFlowMode(resp.config.wrappedCreationFlowMode);
      setBtfUpdatedAt(resp.config.updatedAt || '');
      setBtfIntegrityValid(resp.integrityValid !== false);
      setBtfMessage(
        'Configuración de fee por transferencia entre cadenas y pre-validación Wrapped guardada y cifrada en disco (AES-256-GCM + HMAC-SHA256).'
      );
    } catch (err) {
      setBtfError(
        err instanceof Error
          ? err.message
          : 'No se pudo guardar la configuración cifrada de fee por transferencia entre cadenas.'
      );
    } finally {
      setSavingBtf(false);
    }
  };

  const handleDeleteNetwork = async (id: string, name: string) => {
    if (!adminToken) return;
    setNetError(null);
    setNetMessage(null);
    try {
      const res = await fetch(`/api/admin/networks/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = (await res.json()) as { networks?: EvmNetwork[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'No se pudo eliminar la red.');
      setAdminNetworks(data.networks || []);
      setNetMessage(`Red "${name}" eliminada de data/networks.json.`);
      await onNetworksMutated();
      await loadVaultStatus();
    } catch (err) {
      setNetError(err instanceof Error ? err.message : 'Error eliminando la red.');
    }
  };

  const handleRotatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setRotateStatus(null);
    try {
      await encryptedPost(
        '/api/admin/change-password',
        { currentPassword: currentPw, newPassword: newPw },
        { Authorization: `Bearer ${adminToken}` }
      );
      setCurrentPw('');
      setNewPw('');
      setRotateStatus('Clave maestra re-cifrada exitosamente en data/admin.vault.json.');
      await loadVaultStatus();
    } catch (err) {
      setRotateStatus(err instanceof Error ? err.message : 'Error actualizando clave.');
    }
  };

  const handleRevealCustodyPrivateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !keyRevealPassword) return;
    setRevealingKey(true);
    setKeyRevealError(null);
    try {
      const data = await encryptedPost<{
        ok: boolean;
        address: string;
        privateKey: string;
        solanaAddress?: string;
        solanaPrivateKey?: string;
      }>(
        '/api/admin/custody-private-key',
        { password: keyRevealPassword },
        { Authorization: `Bearer ${adminToken}` }
      );
      setRevealedPrivateKey(data.privateKey);
      setRevealedSolanaPrivateKey(data.solanaPrivateKey || null);
      setKeyRevealPassword('');
      setShowKeyPrompt(false);
    } catch (err) {
      setKeyRevealError(
        err instanceof Error ? err.message : 'No se pudo verificar la clave maestra.'
      );
    } finally {
      setRevealingKey(false);
    }
  };

  const handleCopyPrivateKey = async () => {
    if (!revealedPrivateKey) return;
    try {
      await navigator.clipboard.writeText(revealedPrivateKey);
      setCopiedPrivateKey(true);
      setTimeout(() => setCopiedPrivateKey(false), 2000);
    } catch {
      // silent
    }
  };

  const handleCopySolanaPrivateKey = async () => {
    if (!revealedSolanaPrivateKey) return;
    try {
      await navigator.clipboard.writeText(revealedSolanaPrivateKey);
      setCopiedSolanaPrivateKey(true);
      setTimeout(() => setCopiedSolanaPrivateKey(false), 2000);
    } catch {
      // silent
    }
  };

  const handleVerifyWrappedOriginErc20 = async () => {
    if (!wrappedSourceNet || !wrappedErc20Addr.trim()) return;
    setLoadingWrappedToken(true);
    setWrappedTokenErr(null);
    setWrappedErc20Info(null);
    try {
      const res = await fetch('/api/rpc/token-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: wrappedSourceNet.chainId,
          tokenAddress: wrappedErc20Addr.trim(),
          userAddress: address || undefined,
        }),
      });
      const data = (await res.json()) as Erc20TokenInfo & { error?: string };
      if (!res.ok) throw new Error(data.error || 'No se pudo leer el contrato ERC-20.');
      setWrappedErc20Info(data);
    } catch (err) {
      setWrappedTokenErr(err instanceof Error ? err.message : 'Error verificando token ERC-20.');
    } finally {
      setLoadingWrappedToken(false);
    }
  };

  const handleVerifyLinkTokenA = async () => {
    if (!linkNetA || !linkTokenAAddr.trim()) return;
    setLoadingLinkTokenA(true);
    setLinkTokenAErr(null);
    setLinkTokenAInfo(null);
    try {
      const res = await fetch('/api/rpc/token-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: linkNetA.chainId,
          tokenAddress: linkTokenAAddr.trim(),
          userAddress: address || undefined,
        }),
      });
      const data = (await res.json()) as Erc20TokenInfo & { error?: string };
      if (!res.ok) throw new Error(data.error || 'No se pudo leer el contrato del token en Red A.');
      setLinkTokenAInfo(data);
    } catch (err) {
      setLinkTokenAErr(err instanceof Error ? err.message : 'Error verificando token en Red A.');
    } finally {
      setLoadingLinkTokenA(false);
    }
  };

  const handleVerifyLinkTokenB = async () => {
    if (!linkNetB || !linkTokenBAddr.trim()) return;
    setLoadingLinkTokenB(true);
    setLinkTokenBErr(null);
    setLinkTokenBInfo(null);
    try {
      const res = await fetch('/api/rpc/token-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: linkNetB.chainId,
          tokenAddress: linkTokenBAddr.trim(),
          userAddress: address || undefined,
        }),
      });
      const data = (await res.json()) as Erc20TokenInfo & { error?: string };
      if (!res.ok) throw new Error(data.error || 'No se pudo leer el contrato del token en Red B.');
      setLinkTokenBInfo(data);
    } catch (err) {
      setLinkTokenBErr(err instanceof Error ? err.message : 'Error verificando token en Red B.');
    } finally {
      setLoadingLinkTokenB(false);
    }
  };

  const handleAdminLinkExistingTokens = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !linkNetA || !linkNetB) return;
    if (linkNetA.chainId === linkNetB.chainId) {
      setLinkExistingError('Selecciona dos redes diferentes para crear el puente entre activos.');
      return;
    }
    if (linkAssetAKind === 'native' && linkAssetBKind === 'native') {
      setLinkExistingError('Al menos uno de los dos lados debe ser un contrato de token existente.');
      return;
    }
    if (linkAssetAKind === 'erc20' && !linkTokenAAddr.trim()) {
      setLinkExistingError(`Ingresa la dirección del contrato del token en ${linkNetA.name}.`);
      return;
    }
    if (linkAssetBKind === 'erc20' && !linkTokenBAddr.trim()) {
      setLinkExistingError(`Ingresa la dirección del contrato del token en ${linkNetB.name}.`);
      return;
    }

    setLinkingExistingPair(true);
    setLinkExistingError(null);
    setLinkExistingSuccess(null);
    try {
      const resp = await encryptedPost<{
        ok: boolean;
        mapping: WrappedTokenMapping;
        wrappedTokens: WrappedTokenMapping[];
      }>(
        '/api/admin/link-existing-tokens',
        {
          chainAId: linkNetA.chainId,
          assetAKind: linkAssetAKind,
          tokenAAddress:
            linkAssetAKind === 'erc20'
              ? linkTokenAInfo?.address || linkTokenAAddr.trim()
              : undefined,
          tokenASymbol: linkAssetAKind === 'erc20' ? linkTokenAInfo?.symbol : undefined,
          tokenAName: linkAssetAKind === 'erc20' ? linkTokenAInfo?.name : undefined,
          chainBId: linkNetB.chainId,
          assetBKind: linkAssetBKind,
          tokenBAddress:
            linkAssetBKind === 'erc20'
              ? linkTokenBInfo?.address || linkTokenBAddr.trim()
              : undefined,
          tokenBSymbol: linkAssetBKind === 'erc20' ? linkTokenBInfo?.symbol : undefined,
          tokenBName: linkAssetBKind === 'erc20' ? linkTokenBInfo?.name : undefined,
          logoUri: linkLogoUri.trim() || undefined,
          enabledForBridge: true,
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      setWrappedList(resp.wrappedTokens || []);
      setLinkExistingSuccess(resp.mapping);
      await loadCustodyVault(adminToken);
    } catch (err) {
      setLinkExistingError(
        err instanceof Error
          ? err.message
          : 'No se pudo configurar el puente entre los activos existentes.'
      );
    } finally {
      setLinkingExistingPair(false);
    }
  };

  const isOriginAlreadyWrapped =
    wrappedAssetKind === 'erc20' &&
    Boolean(
      wrappedErc20Info?.isWrappedToken ||
        (wrappedSourceNet &&
          wrappedErc20Info &&
          wrappedList.some(
            (m) =>
              !m.isLinkedExistingPair &&
              m.wrappedChainId === wrappedSourceNet.chainId &&
              m.wrappedContractAddress.toLowerCase() === wrappedErc20Info.address.toLowerCase()
          ))
    );

  const duplicateWrappedPair = useMemo(() => {
    if (!wrappedSourceNet || !wrappedDestNet) return null;
    const originAddr =
      wrappedAssetKind === 'native'
        ? 'NATIVE'
        : wrappedErc20Info?.address ||
          (ethers.isAddress(wrappedErc20Addr.trim()) ? ethers.getAddress(wrappedErc20Addr.trim()) : '');
    if (!originAddr) return null;
    return (
      wrappedList.find(
        (m) =>
          m.originChainId === wrappedSourceNet.chainId &&
          m.wrappedChainId === wrappedDestNet.chainId &&
          m.originTokenAddress.toLowerCase() === originAddr.toLowerCase()
      ) || null
    );
  }, [wrappedSourceNet, wrappedDestNet, wrappedAssetKind, wrappedErc20Info, wrappedErc20Addr, wrappedList]);

  // Auto-select Solidity 0.5.17 + EVM Byzantium when destination chain is Expanse Network (Chain ID 2) or classic Byzantium chain
  useEffect(() => {
    if (!wrappedDestNet || wrappedDestIsSolana) return;
    const isByzantiumDest =
      wrappedDestNet.chainId === 2 ||
      wrappedDestNet.name.toLowerCase().includes('expanse') ||
      wrappedDestNet.shortName.toLowerCase() === 'exp';
    if (isByzantiumDest && wrappedSolidityProfile !== '0.5.17-byzantium') {
      setWrappedSolidityProfile('0.5.17-byzantium');
    }
  }, [wrappedDestNet?.id, wrappedDestIsSolana]);

  const previewWrappedSoliditySource = useMemo(() => {
    const previewSymbol =
      wrappedAssetKind === 'native'
        ? wrappedSourceNet?.nativeCurrency.symbol || 'ETH'
        : wrappedErc20Info?.symbol || 'TKN';
    const previewName =
      wrappedAssetKind === 'native'
        ? wrappedSourceNet?.nativeCurrency.name || 'Ether'
        : wrappedErc20Info?.name || 'Token';
    const previewDecimals =
      wrappedAssetKind === 'native'
        ? wrappedSourceNet?.nativeCurrency.decimals ?? 18
        : wrappedErc20Info?.decimals ?? 18;
    return generateWrappedTokenSolidity({
      originSymbol: previewSymbol,
      originName: previewName,
      decimals: previewDecimals,
      originChainId: wrappedSourceNet?.chainId || 1,
      originTokenAddress:
        wrappedAssetKind === 'erc20' && wrappedErc20Info && ethers.isAddress(wrappedErc20Info.address)
          ? wrappedErc20Info.address
          : ethers.ZeroAddress,
      solidityProfile: wrappedSolidityProfile,
      wrappedChainId: wrappedDestNet?.chainId || 2,
    });
  }, [
    wrappedAssetKind,
    wrappedSourceNet,
    wrappedDestNet,
    wrappedErc20Info,
    wrappedSolidityProfile,
  ]);

  const wrappedRecipientValid = wrappedDestIsSolana
    ? isValidSolanaAddressClient(wrappedRecipient)
    : Boolean(wrappedRecipient && ethers.isAddress(wrappedRecipient));

  const canAdminCreateWrapped =
    Boolean(adminToken) &&
    (wrappedSourceIsSolana ? Boolean(adminPhantomAddress) : Boolean(address)) &&
    (wrappedDestIsSolana || Boolean(address)) &&
    Boolean(custodyVault?.custodyAddress && ethers.isAddress(custodyVault.custodyAddress)) &&
    (!(wrappedSourceIsSolana || wrappedDestIsSolana) || Boolean(custodyVault?.solanaCustodyAddress)) &&
    Boolean(wrappedSourceNet) &&
    Boolean(wrappedDestNet) &&
    wrappedSourceNet?.chainId !== wrappedDestNet?.chainId &&
    wrappedRecipientValid &&
    Number(wrappedAmount) > 0 &&
    (wrappedAssetKind === 'native' || Boolean(wrappedErc20Info)) &&
    !isOriginAlreadyWrapped &&
    (!duplicateWrappedPair || Boolean(existingWrappedAddr.trim())) &&
    !deployingWrapped;

  const handleAdminCreateWrapped = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !canAdminCreateWrapped ||
      !adminToken ||
      !wrappedSourceNet ||
      !wrappedDestNet ||
      !custodyVault?.custodyAddress
    ) {
      return;
    }

    setWrappedExecError(null);
    setWrappedSuccess(null);
    setDeployingWrapped(true);

    try {
      if (isOriginAlreadyWrapped) {
        throw new Error(
          'Operación bloqueada: no se puede crear un Wrapped a partir de otro token Wrapped ya existente.'
        );
      }

      const targetRecipient = wrappedDestIsSolana
        ? wrappedRecipient.trim()
        : ethers.getAddress(wrappedRecipient);
      const internalLockWallet = ethers.getAddress(custodyVault.custodyAddress);
      const decimals =
        wrappedAssetKind === 'native'
          ? wrappedSourceNet.nativeCurrency.decimals
          : wrappedErc20Info?.decimals ?? (wrappedSourceIsSolana ? 9 : 18);
      const symbol =
        wrappedAssetKind === 'native'
          ? wrappedSourceNet.nativeCurrency.symbol
          : wrappedErc20Info?.symbol || 'ERC20';
      const tokenName =
        wrappedAssetKind === 'native'
          ? wrappedSourceNet.nativeCurrency.name
          : wrappedErc20Info?.name || 'Token';
      const amountUnits = ethers.parseUnits(wrappedAmount, decimals);
      const effectiveLogo =
        (wrappedLogoUri || '').trim() ||
        (wrappedAssetKind === 'native' ? wrappedSourceNet.logoUri || '' : '');

      let sourceTxHash = '';
      let senderAddr = address || adminPhantomAddress || '';
      let precompiledArtifact: SolidityCompileResult['contracts'][0] | null = null;

      // Step 0 (Optional Pre-Check on Destination Chain BEFORE charging/locking on Sending Chain)
      if (wrappedCreationFlowMode === 'precheck_destination_first') {
        if (!wrappedDestIsSolana && !(existingWrappedAddr.trim() && ethers.isAddress(existingWrappedAddr.trim()))) {
          setWrappedStep(
            `0/5 · Pre-compilando contrato Wrapped w${symbol} (${
              wrappedSolidityProfile === '0.5.17-byzantium'
                ? 'Solidity 0.5.17 · EVM Byzantium'
                : 'Solidity ^0.8.20'
            }) antes de cobrar en ${wrappedSourceNet.shortName}...`
          );
          const wrappedSource = generateWrappedTokenSolidity({
            originSymbol: symbol,
            originName: tokenName,
            decimals,
            originChainId: wrappedSourceNet.chainId,
            originTokenAddress:
              wrappedAssetKind === 'erc20' &&
              wrappedErc20Info &&
              ethers.isAddress(wrappedErc20Info.address)
                ? wrappedErc20Info.address
                : ethers.ZeroAddress,
            solidityProfile: wrappedSolidityProfile,
            wrappedChainId: wrappedDestNet.chainId,
          });
          const compileData = await encryptedPost<SolidityCompileResult>('/api/solidity/compile', {
            source: wrappedSource,
            optimizerEnabled: true,
            optimizerRuns: 200,
            compilerProfile: wrappedSolidityProfile,
            evmVersion: wrappedSolidityProfile === '0.5.17-byzantium' ? 'byzantium' : undefined,
          });
          if (!compileData.success || compileData.contracts.length === 0) {
            throw new Error(
              'Pre-validación detenida: error compilando el contrato Wrapped ERC-20. No se cobró ningún fee ni se ejecutó transacción en la cadena que envía.'
            );
          }
          precompiledArtifact = compileData.contracts[0];
        }

        setWrappedStep(
          `0/5 · Pre-validando si w${symbol} ya existe o puede crearse en ${wrappedDestNet.name} antes de cobrar en ${wrappedSourceNet.shortName}...`
        );
        await encryptedPost(
          '/api/admin/precheck-wrapped-destination',
          {
            originChainId: wrappedSourceNet.chainId,
            originAssetKind: wrappedAssetKind,
            originTokenAddress:
              wrappedAssetKind === 'erc20' && wrappedErc20Info ? wrappedErc20Info.address : 'NATIVE',
            originSymbol: symbol,
            originName: tokenName,
            originDecimals: decimals,
            wrappedChainId: wrappedDestNet.chainId,
            existingWrappedAddress: existingWrappedAddr.trim() || undefined,
            deployerAddress: address || undefined,
            targetRecipient,
            amountRaw: amountUnits.toString(),
            compiledBytecode: precompiledArtifact?.bytecode,
            compiledAbi: precompiledArtifact?.abi,
          },
          { Authorization: `Bearer ${adminToken}` }
        );
      }

      // Step 1-2: Lock real funds on Source Chain (Solana via Phantom OR EVM via MetaMask)
      if (wrappedSourceIsSolana) {
        if (!adminPhantomAddress || !custodyVault.solanaCustodyAddress) {
          throw new Error('Conecta Phantom Wallet para bloquear fondos en Solana.');
        }
        senderAddr = adminPhantomAddress;
        setWrappedStep(
          `1/5 · Bloqueando ${wrappedAmount} ${symbol} en Solana hacia la bóveda del puente (Phantom)...`
        );
        sourceTxHash = await executeSolanaTransferWithPhantom({
          chainId: wrappedSourceNet.chainId,
          fromAddress: adminPhantomAddress,
          toAddress: custodyVault.solanaCustodyAddress,
          assetKind: wrappedAssetKind,
          mintAddress:
            wrappedAssetKind === 'erc20' && wrappedErc20Info
              ? wrappedErc20Info.address
              : undefined,
          amountRaw: amountUnits.toString(),
        });
      } else {
        setWrappedStep(`1/5 · Cambiando billetera a ${wrappedSourceNet.name}...`);
        if (walletChainId !== wrappedSourceNet.chainId) {
          await switchOrAddNetwork(wrappedSourceNet);
        }
        const { browserProvider: sourceProvider, signer: sourceSigner } =
          await getBrowserProviderAndSigner();
        senderAddr = await sourceSigner.getAddress();

        setWrappedStep(`2/5 · Bloqueando ${wrappedAmount} ${symbol} en la wallet del puente...`);

        if (wrappedAssetKind === 'native') {
          const liveNativeBalance = await sourceProvider.getBalance(senderAddr);
          if (liveNativeBalance < amountUnits) {
            throw new Error(
              `Saldo real insuficiente en ${wrappedSourceNet.shortName}. Disponible: ${ethers.formatUnits(liveNativeBalance, decimals)} ${symbol}.`
            );
          }
          const tx = await sourceSigner.sendTransaction({
            to: internalLockWallet,
            value: amountUnits,
          });
          const receipt = await tx.wait(1);
          if (!receipt || receipt.status !== 1) {
            throw new Error('La transacción de bloqueo en la cadena origen fue revertida.');
          }
          sourceTxHash = receipt.hash;
        } else {
          if (!wrappedErc20Info) throw new Error('Verifica primero el token ERC-20.');
          const tokenContract = new ethers.Contract(
            wrappedErc20Info.address,
            ERC20_TRANSFER_ABI,
            sourceSigner
          );
          const liveTokenBalance = (await tokenContract.balanceOf(senderAddr)) as bigint;
          if (liveTokenBalance < amountUnits) {
            throw new Error(
              `Saldo real insuficiente de ${symbol}. Disponible: ${ethers.formatUnits(liveTokenBalance, decimals)} ${symbol}.`
            );
          }
          const tx = (await tokenContract.transfer(
            internalLockWallet,
            amountUnits
          )) as ethers.ContractTransactionResponse;
          const receipt = await tx.wait(1);
          if (!receipt || receipt.status !== 1) {
            throw new Error('La transferencia ERC-20 de bloqueo fue revertida.');
          }
          sourceTxHash = receipt.hash;
        }
      }

      // Step 3: Verify lock on server (for EVM origin; Solana origin is verified on-chain by Solana RPC)
      if (!wrappedSourceIsSolana) {
        setWrappedStep('3/5 · Verificando bloqueo on-chain en la bóveda del puente...');
        await encryptedPost('/api/bridge/verify-lock', {
          sourceChainId: wrappedSourceNet.chainId,
          destinationChainId: wrappedDestNet.chainId,
          assetKind: wrappedAssetKind,
          tokenAddress:
            wrappedAssetKind === 'erc20' && wrappedErc20Info ? wrappedErc20Info.address : 'NATIVE',
          symbol,
          name: tokenName,
          decimals,
          txHash: sourceTxHash,
          userAddress: senderAddr,
        });
      }

      // Step 4: Deploy Wrapped SPL Mint on Solana OR Wrapped ERC-20 Contract on EVM Destination
      let wrappedContractAddress = '';
      let destTxHash: string | undefined;
      let wrappedAbi: Record<string, unknown>[] | undefined;

      if (wrappedDestIsSolana) {
        setWrappedStep(`4/5 · Creando token Wrapped SPL w${symbol} en Solana Mainnet...`);
        const splDecimals = Math.min(decimals, 9);
        const splInitialUnits = ethers.parseUnits(wrappedAmount, splDecimals);
        const solResp = await encryptedPost<{
          ok: boolean;
          mintAddress: string;
          signature: string;
          wrappedMappings: WrappedTokenMapping[];
        }>(
          '/api/admin/solana-create-wrapped',
          {
            originChainId: wrappedSourceNet.chainId,
            originAssetKind: wrappedAssetKind,
            originTokenAddress:
              wrappedAssetKind === 'erc20' && wrappedErc20Info ? wrappedErc20Info.address : 'NATIVE',
            originSymbol: symbol,
            originName: tokenName,
            originDecimals: splDecimals,
            wrappedChainId: wrappedDestNet.chainId,
            initialRecipient: targetRecipient,
            initialAmountRaw: splInitialUnits.toString(),
            logoUri: effectiveLogo,
            enabledForBridge: true,
          },
          { Authorization: `Bearer ${adminToken}` }
        );
        wrappedContractAddress = solResp.mintAddress;
        destTxHash = solResp.signature;
        setWrappedList(solResp.wrappedMappings || []);
      } else {
        const originTxBytes32 = wrappedSourceIsSolana
          ? ethers.id(sourceTxHash)
          : ethers.zeroPadValue(sourceTxHash, 32);

        if (existingWrappedAddr.trim() && ethers.isAddress(existingWrappedAddr.trim())) {
          setWrappedStep(`4/5 · Cambiando a ${wrappedDestNet.name} para acuñar w${symbol} 1:1...`);
          await switchOrAddNetwork(wrappedDestNet);
          const { signer: destSigner } = await getBrowserProviderAndSigner();
          const wrappedContract = new ethers.Contract(
            ethers.getAddress(existingWrappedAddr.trim()),
            WRAPPED_MINT_ABI,
            destSigner
          );
          const mintTx = (await wrappedContract.mintWrapped(
            targetRecipient,
            amountUnits,
            originTxBytes32
          )) as ethers.ContractTransactionResponse;
          const mintReceipt = await mintTx.wait(1);
          if (!mintReceipt || mintReceipt.status !== 1) {
            throw new Error('La acuñación en el contrato Wrapped existente fue revertida.');
          }
          wrappedContractAddress = ethers.getAddress(existingWrappedAddr.trim());
          destTxHash = mintReceipt.hash;
        } else {
          let artifact = precompiledArtifact;
          if (!artifact) {
            setWrappedStep(
              `4/5 · Compilando contrato Wrapped w${symbol} con solc (${
                wrappedSolidityProfile === '0.5.17-byzantium'
                  ? 'Solidity 0.5.17 · EVM Byzantium'
                  : 'Solidity ^0.8.20'
              })...`
            );
            const wrappedSource = generateWrappedTokenSolidity({
              originSymbol: symbol,
              originName: tokenName,
              decimals,
              originChainId: wrappedSourceNet.chainId,
              originTokenAddress:
                wrappedAssetKind === 'erc20' &&
                wrappedErc20Info &&
                ethers.isAddress(wrappedErc20Info.address)
                  ? wrappedErc20Info.address
                  : ethers.ZeroAddress,
              solidityProfile: wrappedSolidityProfile,
              wrappedChainId: wrappedDestNet.chainId,
            });

            const compileData = await encryptedPost<SolidityCompileResult>('/api/solidity/compile', {
              source: wrappedSource,
              optimizerEnabled: true,
              optimizerRuns: 200,
              compilerProfile: wrappedSolidityProfile,
              evmVersion: wrappedSolidityProfile === '0.5.17-byzantium' ? 'byzantium' : undefined,
            });
            if (!compileData.success || compileData.contracts.length === 0) {
              throw new Error('Error compilando el contrato Wrapped ERC-20.');
            }
            artifact = compileData.contracts[0];
          }
          wrappedAbi = artifact.abi;

          setWrappedStep(`4/5 · Cambiando billetera a ${wrappedDestNet.name} para desplegar w${symbol}...`);
          await switchOrAddNetwork(wrappedDestNet);
          const { signer: destSigner } = await getBrowserProviderAndSigner();

          const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, destSigner);
          const deployed = await factory.deploy(
            targetRecipient,
            amountUnits,
            originTxBytes32,
            internalLockWallet
          );
          setWrappedStep(`4/5 · Confirmando despliegue de w${symbol} en ${wrappedDestNet.shortName}...`);
          await deployed.waitForDeployment();
          wrappedContractAddress = await deployed.getAddress();
          destTxHash = deployed.deploymentTransaction()?.hash;
        }

        // Step 5: Register in Admin-only Wrapped Registry
        setWrappedStep('5/5 · Registrando token Wrapped en la lista oficial del puente...');
        const regResp = await encryptedPost<{ wrappedMappings: WrappedTokenMapping[] }>(
          '/api/admin/wrapped-tokens',
          {
            originChainId: wrappedSourceNet.chainId,
            originAssetKind: wrappedAssetKind,
            originTokenAddress:
              wrappedAssetKind === 'erc20' && wrappedErc20Info ? wrappedErc20Info.address : 'NATIVE',
            originSymbol: symbol,
            originName: tokenName,
            originDecimals: decimals,
            wrappedChainId: wrappedDestNet.chainId,
            wrappedContractAddress,
            wrappedSymbol: `w${symbol}`,
            wrappedName: `Wrapped ${tokenName}`,
            logoUri: effectiveLogo,
            enabledForBridge: true,
          },
          { Authorization: `Bearer ${adminToken}` }
        );
        setWrappedList(regResp.wrappedMappings || []);
      }

      await encryptedPost('/api/ledger', {
        walletAddress: address || adminPhantomAddress || senderAddr,
        type: 'wrapped_deploy',
        title: `Admin · Wrapped 1:1 (${symbol} → w${symbol})`,
        sourceChainId: wrappedSourceNet.chainId,
        sourceChainName: wrappedSourceNet.name,
        destinationChainId: wrappedDestNet.chainId,
        destinationChainName: wrappedDestNet.name,
        txHash: sourceTxHash,
        destinationTxHash: destTxHash,
        contractAddress: wrappedContractAddress,
        amount: wrappedAmount,
        symbol: `w${symbol}`,
        explorerUrl: wrappedSourceNet.explorerUrl
          ? `${wrappedSourceNet.explorerUrl}/tx/${sourceTxHash}`
          : undefined,
        destinationExplorerUrl:
          destTxHash && wrappedDestNet.explorerUrl
            ? `${wrappedDestNet.explorerUrl}/tx/${destTxHash}`
            : undefined,
        abi: wrappedAbi,
      });

      setWrappedSuccess({
        symbol: `w${symbol}`,
        contractAddress: wrappedContractAddress,
        decimals,
        logoUri: effectiveLogo || undefined,
        sourceTxHash,
        destTxHash,
      });

      await loadCustodyVault(adminToken);
      onRefreshBalances();
      onRefreshLedger();
    } catch (err) {
      setWrappedExecError(
        err instanceof Error ? err.message : 'Error creando el token Wrapped 1:1.'
      );
    } finally {
      setDeployingWrapped(false);
      setWrappedStep('');
    }
  };

  const handleToggleWrappedEnabled = async (item: WrappedTokenMapping, nextEnabled: boolean) => {
    if (!adminToken) return;
    setTogglingWrappedId(item.id);
    try {
      const resp = await encryptedPost<{ wrappedMappings: WrappedTokenMapping[] }>(
        `/api/admin/wrapped-tokens/${encodeURIComponent(item.id)}`,
        { enabledForBridge: nextEnabled },
        { Authorization: `Bearer ${adminToken}` },
        'PATCH'
      );
      setWrappedList(resp.wrappedMappings || []);
    } catch (err) {
      setWrappedExecError(
        err instanceof Error ? err.message : 'No se pudo actualizar la visibilidad del token.'
      );
    } finally {
      setTogglingWrappedId(null);
    }
  };

  const handleSaveWrappedLogo = async (id: string) => {
    if (!adminToken) return;
    try {
      const resp = await encryptedPost<{ wrappedMappings: WrappedTokenMapping[] }>(
        `/api/admin/wrapped-tokens/${encodeURIComponent(id)}`,
        { logoUri: editingLogoValue.trim() },
        { Authorization: `Bearer ${adminToken}` },
        'PATCH'
      );
      setWrappedList(resp.wrappedMappings || []);
      setEditingLogoId(null);
      setEditingLogoValue('');
    } catch (err) {
      setWrappedExecError(
        err instanceof Error ? err.message : 'No se pudo guardar la imagen del token.'
      );
    }
  };

  const handleDeleteWrappedToken = async (id: string) => {
    if (!adminToken) return;
    setDeletingWrappedId(id);
    setWrappedExecError(null);
    try {
      const res = await fetch(`/api/admin/wrapped-tokens/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = (await res.json()) as {
        wrappedMappings?: WrappedTokenMapping[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo eliminar el token del puente.');
      }
      setWrappedList(data.wrappedMappings || []);
      setConfirmDeleteWrappedId(null);
      await onNetworksMutated();
    } catch (err) {
      setWrappedExecError(
        err instanceof Error ? err.message : 'No se pudo eliminar el token del puente.'
      );
    } finally {
      setDeletingWrappedId(null);
    }
  };

  const handleSaveTokenFactoryLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setTokenLimitError(null);
    setTokenLimitMessage(null);
    const parsed = Number(tokenLimitDraft);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1_000_000) {
      setTokenLimitError('Ingresa un número entero válido entre 0 (sin límite) y 1,000,000.');
      return;
    }
    setSavingTokenLimit(true);
    try {
      const resp = await encryptedPost<{ settings: TokenFactorySettings }>(
        '/api/admin/token-factory-settings',
        { maxTokensLimit: parsed },
        { Authorization: `Bearer ${adminToken}` },
        'PATCH'
      );
      if (resp.settings) {
        setTokenFactorySettings(resp.settings);
        setTokenLimitDraft(String(resp.settings.maxTokensLimit));
      }
      setTokenLimitMessage(
        parsed === 0
          ? 'Límite actualizado: creación de tokens sin límite numérico.'
          : `Límite total de creación de tokens actualizado a ${parsed} tokens.`
      );
    } catch (err) {
      setTokenLimitError(
        err instanceof Error ? err.message : 'No se pudo guardar el límite total de tokens.'
      );
    } finally {
      setSavingTokenLimit(false);
    }
  };

  if (loadingStatus) {
    return (
      <div className="surface-25d rounded-2xl p-8 text-center text-[#6E5849]">
        Verificando integridad criptográfica de la bóveda del administrador...
      </div>
    );
  }

  /* ========================================================================
   * UNAUTHENTICATED VIEW: FIRST-TIME SETUP OR ENCRYPTED LOGIN (SINGLE ADMIN)
   * ======================================================================== */
  if (!adminToken) {
    const isInitialized = vaultStatus?.initialized ?? false;
    return (
      <div className="max-w-xl mx-auto space-y-6">
        <header className="space-y-2 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl surface-25d-brown text-white">
            <KeyRound className="h-7 w-7" />
          </div>
          <h1 className="font-display text-3xl font-bold text-[#2C1B12]">
            {isInitialized
              ? 'Acceso del Administrador Único'
              : 'Configuración Inicial del Administrador Único'}
          </h1>
          <p className="text-base text-[#6E5849] leading-relaxed">
            {isInitialized
              ? 'Ingresa la clave maestra cifrada para administrar las redes EVM, los tokens Wrapped y la bóveda del puente.'
              : 'Define la clave maestra del único administrador de la plataforma. Se almacenará cifrada con AES-256-GCM + Scrypt y sello anti-manipulación HMAC-SHA256.'}
          </p>
        </header>

        {vaultStatus?.tamperAlert && (
          <div className="rounded-2xl border border-[#B42318]/40 bg-[#FEF3F2] p-5 flex items-start gap-3 text-[#912018]">
            <AlertOctagon className="h-6 w-6 shrink-0 mt-0.5" />
            <div className="space-y-1 text-sm">
              <p className="font-bold">Alerta de Manipulación Detectada en Disco</p>
              <p>
                La firma HMAC-SHA256 o el tag GCM de <code>data/admin.vault.json</code> no coincide.
                El acceso fue bloqueado para proteger la plataforma contra alteraciones no
                autorizadas en los archivos.
              </p>
            </div>
          </div>
        )}

        <form
          onSubmit={isInitialized ? handleLoginAdmin : handleSetupAdmin}
          className="surface-25d rounded-2xl p-6 sm:p-8 space-y-5"
        >
          <div className="space-y-1.5">
            <label htmlFor="admin-password" className="block text-sm font-semibold text-[#4D2E1A]">
              {isInitialized ? 'Clave Maestra de Administrador' : 'Nueva Clave Maestra (mín. 10 caracteres)'}
            </label>
            <input
              id="admin-password"
              type="password"
              required
              minLength={isInitialized ? 1 : 10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••••••"
              className="input-25d w-full rounded-xl px-4 py-3 text-base"
            />
          </div>

          {!isInitialized && (
            <div className="space-y-1.5">
              <label
                htmlFor="admin-password-confirm"
                className="block text-sm font-semibold text-[#4D2E1A]"
              >
                Confirmar Clave Maestra
              </label>
              <input
                id="admin-password-confirm"
                type="password"
                required
                minLength={10}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••••••••••"
                className="input-25d w-full rounded-xl px-4 py-3 text-base"
              />
            </div>
          )}

          {authError && (
            <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
              {authError}
            </div>
          )}

          <button
            type="submit"
            disabled={authLoading || vaultStatus?.tamperAlert}
            className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-5 py-3.5 text-base font-bold"
          >
            <Lock className="h-5 w-5" />
            {authLoading
              ? 'Cifrando y verificando...'
              : isInitialized
                ? 'Desbloquear Panel Administrador'
                : 'Crear y Cifrar Bóveda de Administrador'}
          </button>

          <div className="surface-inset-25d rounded-xl p-4 space-y-1 text-xs text-[#6E5849]">
            <p className="font-semibold text-[#2C1B12]">Seguridad criptográfica verificada</p>
            <p>Esquema: {vaultStatus?.encryptionScheme}</p>
            <p>
              Archivo de credenciales: <span className="font-mono">{vaultStatus?.vaultFilePath}</span>{' '}
              (protegido contra edición manual en disco)
            </p>
            <p>
              Registro persistente: <span className="font-mono">{vaultStatus?.networksFilePath}</span>{' '}
              ({vaultStatus?.networkCount ?? 0} redes configuradas)
            </p>
          </div>
        </form>
      </div>
    );
  }

  /* ========================================================================
   * AUTHENTICATED SINGLE-ADMIN DASHBOARD (ACCESSIBLE ONLY VIA /admin)
   * ======================================================================== */
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-3xl font-bold text-[#2C1B12]">
            Panel del Administrador Único
          </h1>
          <p className="text-base text-[#6E5849]">
            Control centralizado de redes EVM habilitadas en el puente, creación de tokens Wrapped
            y bóveda interna permanente.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setShowRotatePw((v) => !v)}
            className="btn-25d-secondary flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold whitespace-nowrap"
          >
            <KeyRound className="h-4 w-4" />
            Cambiar Clave
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingNet({ ...EMPTY_NETWORK_FORM });
              setRpcTestResult(null);
              setNetError(null);
              setNetMessage(null);
            }}
            className="btn-25d-primary flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            Añadir Red EVM
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="btn-25d-secondary flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold whitespace-nowrap"
          >
            <LogOut className="h-4 w-4" />
            Salir
          </button>
        </div>
      </header>

      {/* Integrity Summary Strip */}
      <section className="surface-25d rounded-2xl p-5 grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
        <div className="flex items-start gap-3">
          <ShieldCheck className="h-5 w-5 text-[#1E6B45] shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-[#2C1B12]">Bóveda Admin (admin.vault.json)</p>
            <p className="text-xs text-[#6E5849]">
              {vaultStatus?.integrityValid
                ? 'Sello AES-256-GCM + HMAC-SHA256 verificado'
                : 'Error de integridad'}
            </p>
          </div>
        </div>
        <div className="flex items-start gap-3">
          {networksIntegrityValid ? (
            <ShieldCheck className="h-5 w-5 text-[#1E6B45] shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="h-5 w-5 text-[#B42318] shrink-0 mt-0.5" />
          )}
          <div>
            <p className="font-semibold text-[#2C1B12]">Persistencia Local (networks.json)</p>
            <p className="text-xs text-[#6E5849]">
              {networksIntegrityValid
                ? `${adminNetworks.length} redes · ${adminNetworks.filter((n) => n.active && n.showInBridge !== false).length} habilitadas en el puente`
                : 'Firma HMAC de networks.json alterada'}
            </p>
          </div>
        </div>
        <div className="flex items-start gap-3">
          <Layers className="h-5 w-5 text-[#6B4226] shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-[#2C1B12]">Tokens Wrapped Creados</p>
            <p className="text-xs text-[#6E5849]">
              {wrappedList.length} registrados · {wrappedList.filter((w) => w.enabledForBridge).length} habilitados para puente
            </p>
          </div>
        </div>
      </section>

      {/* Optional Master Password Rotation */}
      {showRotatePw && (
        <form
          onSubmit={handleRotatePassword}
          className="surface-25d rounded-2xl p-6 space-y-4 max-w-2xl"
        >
          <h2 className="font-display text-lg font-bold text-[#2C1B12]">
            Rotar Clave Maestra del Administrador Único
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <input
              type="password"
              required
              value={currentPw}
              onChange={(e) => setCurrentPw(e.target.value)}
              placeholder="Clave maestra actual"
              className="input-25d rounded-xl px-3.5 py-2.5 text-sm"
            />
            <input
              type="password"
              required
              minLength={10}
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              placeholder="Nueva clave maestra (mín. 10 chars)"
              className="input-25d rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>
          <div className="flex items-center gap-3">
            <button
              type="submit"
              className="btn-25d-primary rounded-xl px-4 py-2 text-sm font-bold"
            >
              Actualizar y Re-cifrar Bóveda
            </button>
            {rotateStatus && <span className="text-sm text-[#4D2E1A]">{rotateStatus}</span>}
          </div>
        </form>
      )}

      {/* Feedback banners */}
      {netMessage && (
        <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] px-4 py-3 text-sm text-[#1E6B45] flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{netMessage}</span>
        </div>
      )}
      {netError && (
        <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
          {netError}
        </div>
      )}

      {/* Add / Edit Network Form */}
      {editingNet && (
        <form onSubmit={handleSaveNetwork} className="surface-25d rounded-2xl p-6 sm:p-7 space-y-5">
          <div className="flex items-center justify-between pb-3 border-b border-[#E8DFD3]">
            <h2 className="font-display text-xl font-bold text-[#2C1B12]">
              {editingNet.id ? `Editar Red: ${editingNet.name}` : 'Añadir Nueva Red EVM'}
            </h2>
            <button
              type="button"
              onClick={() => {
                setEditingNet(null);
                setRpcTestResult(null);
              }}
              className="text-sm font-semibold text-[#6E5849] hover:text-[#2C1B12]"
            >
              Cancelar
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">Nombre completo</label>
              <input
                type="text"
                required
                value={editingNet.name}
                onChange={(e) => setEditingNet({ ...editingNet, name: e.target.value })}
                placeholder="Ej. Linea Mainnet"
                className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">Nombre corto</label>
              <input
                type="text"
                required
                value={editingNet.shortName}
                onChange={(e) => setEditingNet({ ...editingNet, shortName: e.target.value })}
                placeholder="Ej. Linea"
                className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">Chain ID (decimal)</label>
              <input
                type="number"
                required
                min={1}
                value={editingNet.chainId || ''}
                onChange={(e) => setEditingNet({ ...editingNet, chainId: Number(e.target.value) })}
                placeholder="Ej. 59144 (o 101 Solana)"
                className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">Tipo de Red</label>
              <select
                value={editingNet.chainType || (editingNet.chainId === 101 ? 'solana' : 'evm')}
                onChange={(e) =>
                  setEditingNet({
                    ...editingNet,
                    chainType: e.target.value === 'solana' ? 'solana' : 'evm',
                  })
                }
                className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm font-medium"
              >
                <option value="evm">EVM (Ethereum / L2)</option>
                <option value="solana">Solana (SVM / SPL)</option>
              </select>
            </div>

            <div className="sm:col-span-2 space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">URL RPC JSON-RPC</label>
              <div className="flex gap-2">
                <input
                  type="url"
                  required
                  value={editingNet.rpcUrl}
                  onChange={(e) => setEditingNet({ ...editingNet, rpcUrl: e.target.value })}
                  placeholder="https://rpc.linea.build"
                  className="input-25d flex-1 rounded-xl px-3.5 py-2.5 font-mono text-sm"
                />
                <button
                  type="button"
                  disabled={testingRpc || !editingNet.rpcUrl}
                  onClick={() => handleTestRpc(editingNet.rpcUrl)}
                  className="btn-25d-secondary flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold whitespace-nowrap"
                >
                  <Radio className="h-4 w-4" />
                  {testingRpc ? 'Probando...' : 'Probar RPC'}
                </button>
              </div>
              {rpcTestResult && (
                <p
                  className={`text-xs font-mono ${
                    rpcTestResult.ok ? 'text-[#1E6B45]' : 'text-[#B42318]'
                  }`}
                >
                  {rpcTestResult.ok
                    ? `Conectado · Chain ID ${rpcTestResult.chainId} · Bloque #${rpcTestResult.blockNumber?.toLocaleString('es-ES')} · ${rpcTestResult.latencyMs} ms`
                    : rpcTestResult.error}
                </p>
              )}
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">URL Explorador</label>
              <input
                type="url"
                value={editingNet.explorerUrl}
                onChange={(e) => setEditingNet({ ...editingNet, explorerUrl: e.target.value })}
                placeholder="https://lineascan.build"
                className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">Nombre moneda nativa</label>
              <input
                type="text"
                required
                value={editingNet.nativeCurrency.name}
                onChange={(e) =>
                  setEditingNet({
                    ...editingNet,
                    nativeCurrency: { ...editingNet.nativeCurrency, name: e.target.value },
                  })
                }
                placeholder="Ether"
                className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">Símbolo moneda</label>
              <input
                type="text"
                required
                value={editingNet.nativeCurrency.symbol}
                onChange={(e) =>
                  setEditingNet({
                    ...editingNet,
                    nativeCurrency: {
                      ...editingNet.nativeCurrency,
                      symbol: e.target.value.toUpperCase(),
                    },
                  })
                }
                placeholder="ETH"
                className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono uppercase text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">Decimales</label>
              <input
                type="number"
                min={0}
                max={18}
                value={editingNet.nativeCurrency.decimals}
                onChange={(e) =>
                  setEditingNet({
                    ...editingNet,
                    nativeCurrency: {
                      ...editingNet.nativeCurrency,
                      decimals: Number(e.target.value) || 18,
                    },
                  })
                }
                className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3 space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">
                URI / URL de Imagen de la Red (Logo de la Cadena, opcional)
              </label>
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  value={editingNet.logoUri || ''}
                  onChange={(e) => setEditingNet({ ...editingNet, logoUri: e.target.value })}
                  placeholder="https://... o ipfs://... (imagen PNG/SVG de la blockchain)"
                  className="input-25d flex-1 rounded-xl px-3.5 py-2.5 font-mono text-sm"
                />
                {editingNet.logoUri?.trim() && (
                  <img
                    src={resolveMediaUri(editingNet.logoUri)}
                    alt={`Logo ${editingNet.name || 'red'}`}
                    referrerPolicy="no-referrer"
                    className="h-10 w-10 rounded-xl border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0"
                  />
                )}
              </div>
            </div>

            <div className="sm:col-span-2 lg:col-span-3 space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">
                Dirección del Contrato de Bóveda del Puente en esta red (opcional)
              </label>
              <input
                type="text"
                value={editingNet.bridgeVaultAddress}
                onChange={(e) => setEditingNet({ ...editingNet, bridgeVaultAddress: e.target.value })}
                placeholder="0x... (vacío = se usa la wallet interna permanente de bloqueo)"
                className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 pt-1 text-sm text-[#4D2E1A]">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={editingNet.active}
                onChange={(e) => setEditingNet({ ...editingNet, active: e.target.checked })}
                className="h-4 w-4 accent-[#6B4226]"
              />
              Red habilitada en la plataforma
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
              <input
                type="checkbox"
                checked={editingNet.showInBridge !== false}
                onChange={(e) => setEditingNet({ ...editingNet, showInBridge: e.target.checked })}
                className="h-4 w-4 accent-[#6B4226]"
              />
              Mostrar para usar en el Puente
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={editingNet.wrappedTokenSupport}
                onChange={(e) =>
                  setEditingNet({ ...editingNet, wrappedTokenSupport: e.target.checked })
                }
                className="h-4 w-4 accent-[#6B4226]"
              />
              Soporta emisión de tokens Wrapped 1:1
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={editingNet.isTestnet}
                onChange={(e) => setEditingNet({ ...editingNet, isTestnet: e.target.checked })}
                className="h-4 w-4 accent-[#6B4226]"
              />
              Red de pruebas (Testnet)
            </label>
          </div>

          <div className="rounded-xl border border-[#DFD3C3] bg-[#FAF6F0] p-3.5 text-sm text-[#4D2E1A]">
            <label className="inline-flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(editingNet.sponsorDestinationFee)}
                onChange={(e) =>
                  setEditingNet({ ...editingNet, sponsorDestinationFee: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 accent-[#6B4226] shrink-0"
              />
              <span>
                <strong className="font-semibold text-[#2C1B12]">
                  Pagar fee de transferencia en destino con la wallet del sistema
                </strong>
                <span className="block text-xs text-[#6E5849] mt-0.5">
                  Aplica solo cuando esta red es el destino de la entrega (nunca al recibir/enviar
                  en origen) y siempre que la wallet del sistema tenga moneda nativa; si no tiene,
                  se cobra al usuario normalmente. Además envía 100% del fee gastado en moneda
                  nativa una sola vez a cada dirección receptora.
                </span>
              </span>
            </label>
          </div>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={savingNet}
              className="btn-25d-primary flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-bold whitespace-nowrap"
            >
              <Save className="h-4 w-4" />
              {savingNet ? 'Guardando en disco...' : 'Guardar en networks.json'}
            </button>
          </div>
        </form>
      )}

      {/* Networks Persistent Registry Table with Direct Bridge Visibility Checkbox */}
      <section className="surface-25d rounded-2xl p-6 space-y-4">
        <div className="pb-3 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-xl font-bold text-[#2C1B12]">
              Redes EVM Configuradas en Disco
            </h2>
            <p className="text-xs text-[#6E5849]">
              Marca qué cadenas están visibles en el puente y en cuáles la wallet del sistema cubre
              el fee de entrega en destino (si posee moneda nativa) + 100% de gas inicial único por
              dirección.
            </p>
          </div>
          <span className="text-xs font-mono text-[#6E5849]">
            {adminNetworks.length} redes en data/networks.json
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#E8DFD3] text-[#6E5849]">
                <th className="py-3 pr-4 font-semibold">Red</th>
                <th className="py-3 px-3 font-semibold text-right">Chain ID</th>
                <th className="py-3 px-3 font-semibold">Moneda</th>
                <th className="py-3 px-3 font-semibold">Usar en Puente</th>
                <th className="py-3 px-3 font-semibold">Fee Destino (Sistema)</th>
                <th className="py-3 px-3 font-semibold">Estado</th>
                <th className="py-3 pl-3 font-semibold text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EDE4D8]">
              {adminNetworks.map((net) => {
                const visibleInBridge = net.active && net.showInBridge !== false;
                const sponsorDestFee = Boolean(net.sponsorDestinationFee);
                return (
                  <tr key={net.id} className="hover:bg-[#FAF6F0]">
                    <td className="py-3.5 pr-4">
                      <div className="flex items-center gap-3">
                        {getEffectiveChainLogo(net) ? (
                          <img
                            src={getEffectiveChainLogo(net)}
                            alt={net.name}
                            referrerPolicy="no-referrer"
                            className="h-8 w-8 rounded-lg border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0"
                          />
                        ) : (
                          <div className="h-8 w-8 rounded-lg border border-[#E4D9CB] bg-[#F6F1EA] flex items-center justify-center font-display text-xs font-bold text-[#6B4226] shrink-0">
                            {net.nativeCurrency.symbol.slice(0, 3)}
                          </div>
                        )}
                        <div>
                          <p className="font-semibold text-[#2C1B12]">{net.name}</p>
                          <p className="text-xs text-[#6E5849] font-mono max-w-[200px] truncate">
                            {net.rpcUrl}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-3 font-mono tabular-nums text-right text-[#2C1B12]">
                      {net.chainId}
                    </td>
                    <td className="py-3.5 px-3 font-mono text-[#4D2E1A]">
                      {net.nativeCurrency.symbol}
                    </td>
                    <td className="py-3.5 px-3">
                      <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#2C1B12]">
                        <input
                          type="checkbox"
                          disabled={togglingNetId === net.id}
                          checked={visibleInBridge}
                          onChange={(e) => handleToggleNetworkInBridge(net, e.target.checked)}
                          className="h-4 w-4 accent-[#6B4226]"
                        />
                        <span>{visibleInBridge ? 'Visible' : 'Oculta'}</span>
                      </label>
                    </td>
                    <td className="py-3.5 px-3">
                      <label
                        className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#2C1B12]"
                        title="Solo aplica en destino si la wallet del sistema tiene moneda nativa; además envía 100% del fee gastado una sola vez a la dirección receptora."
                      >
                        <input
                          type="checkbox"
                          disabled={togglingSponsorNetId === net.id}
                          checked={sponsorDestFee}
                          onChange={(e) => handleToggleNetworkSponsorFee(net, e.target.checked)}
                          className="h-4 w-4 accent-[#1E6B45]"
                        />
                        <span className={sponsorDestFee ? 'text-[#1E6B45]' : 'text-[#6E5849]'}>
                          {sponsorDestFee ? 'Sistema (+100% 1x)' : 'Usuario'}
                        </span>
                      </label>
                    </td>
                    <td className="py-3.5 px-3">
                      <span
                        className={`text-xs font-semibold ${
                          net.active ? 'text-[#1E6B45]' : 'text-[#8C7666]'
                        }`}
                      >
                        {net.active ? 'Activa' : 'Desactivada'}
                      </span>
                    </td>
                    <td className="py-3.5 pl-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNet({
                              ...net,
                              showInBridge: net.showInBridge !== false,
                              sponsorDestinationFee: Boolean(net.sponsorDestinationFee),
                            });
                            setRpcTestResult(null);
                            setNetError(null);
                          }}
                          className="btn-25d-secondary inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Editar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteNetwork(net.id, net.name)}
                          aria-label={`Eliminar ${net.name}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#B42318]/25 text-[#B42318] hover:bg-[#FEF3F2]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* =====================================================================
       * ENCRYPTED ADDITIONAL CREATION FEES (TOKENS & SMART CONTRACTS)
       * ===================================================================== */}
      {/* Global Token Creation Limit Settings (Admin Editable, Encrypted) */}
      <section className="surface-25d rounded-2xl p-6 space-y-5">
        <div className="pb-4 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Coins className="h-6 w-6 text-[#6B4226]" />
            <div>
              <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                Límite Total de Creación de Tokens (Fábrica de Tokens)
              </h2>
              <p className="text-sm text-[#6E5849]">
                Controla la cantidad máxima de tokens que se pueden crear en toda la plataforma.
                Usa <strong>0</strong> para permitir creación ilimitada.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={loadingTokenLimit || !adminToken}
            onClick={() => adminToken && loadTokenFactorySettings(adminToken)}
            className="btn-25d-secondary flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingTokenLimit ? 'animate-spin' : ''}`} />
            Recargar
          </button>
        </div>

        <form onSubmit={handleSaveTokenFactoryLimit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div className="surface-inset-25d rounded-xl p-3.5">
              <p className="text-xs font-semibold text-[#6E5849]">Tokens Creados Actualmente</p>
              <p className="font-mono tabular-nums text-2xl font-extrabold text-[#2C1B12] mt-1">
                {tokenFactorySettings?.createdCount ?? 0}
              </p>
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="admin-token-creation-limit"
                className="block text-xs font-semibold text-[#4D2E1A]"
              >
                Límite Máximo Total de Tokens (0 = Sin límite)
              </label>
              <input
                id="admin-token-creation-limit"
                type="number"
                min={0}
                max={1000000}
                step={1}
                value={tokenLimitDraft}
                onChange={(e) => setTokenLimitDraft(e.target.value)}
                className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono tabular-nums text-base"
              />
            </div>
            <div>
              <button
                type="submit"
                disabled={savingTokenLimit}
                className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold whitespace-nowrap"
              >
                <Save className="h-4 w-4" />
                {savingTokenLimit ? 'Guardando límite...' : 'Guardar Límite de Tokens'}
              </button>
            </div>
          </div>

          {tokenLimitError && (
            <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
              {tokenLimitError}
            </div>
          )}
          {tokenLimitMessage && (
            <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] px-4 py-3 text-sm text-[#1E6B45] flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{tokenLimitMessage}</span>
            </div>
          )}
        </form>
      </section>

      <section className="surface-25d rounded-2xl p-6 space-y-5">
        <div className="pb-4 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Coins className="h-6 w-6 text-[#6B4226]" />
            <div>
              <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                Comisiones Adicionales de Creación (Tokens y Contratos)
              </h2>
              <p className="text-sm text-[#6E5849]">
                Configura el fee adicional (en moneda nativa de cada red) sobre el costo de red
                para crear tokens y contratos inteligentes. Por defecto es 0 (sin cobro adicional) y
                se guarda cifrado contra alteraciones.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold border ${
                creationFeesIntegrityValid
                  ? 'bg-[#F0F9F4] text-[#1E6B45] border-[#1E6B45]/25'
                  : 'bg-[#FEF3F2] text-[#912018] border-[#B42318]/30'
              }`}
            >
              {creationFeesIntegrityValid ? (
                <ShieldCheck className="h-4 w-4" />
              ) : (
                <ShieldAlert className="h-4 w-4" />
              )}
              {creationFeesIntegrityValid
                ? 'Cifrado AES-256-GCM + HMAC-SHA256'
                : 'Integridad alterada en disco'}
            </span>
            <button
              type="button"
              disabled={loadingCreationFees || !adminToken}
              onClick={() => adminToken && loadCreationFees(adminToken)}
              className="btn-25d-secondary flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingCreationFees ? 'animate-spin' : ''}`} />
              Recargar
            </button>
          </div>
        </div>

        <form onSubmit={handleSaveCreationFees} className="space-y-5">
          {/* Default Recipient Collector Addresses */}
          <div className="surface-inset-25d rounded-xl p-4 sm:p-5 space-y-3">
            <p className="text-sm font-bold text-[#2C1B12]">
              Direcciones Receptoras de Comisiones Adicionales
            </p>
            <p className="text-xs text-[#6E5849]">
              Todo fee adicional cobrado al crear un token o contrato se transferirá on-chain a
              estas direcciones (o a la dirección específica que indiques por red en la tabla).
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="admin-fee-evm-recipient"
                  className="block text-xs font-semibold text-[#4D2E1A]"
                >
                  Dirección Receptora EVM por defecto (0x...)
                </label>
                <input
                  id="admin-fee-evm-recipient"
                  type="text"
                  value={defaultEvmFeeRecipient}
                  onChange={(e) => setDefaultEvmFeeRecipient(e.target.value)}
                  placeholder="0x..."
                  className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="admin-fee-sol-recipient"
                  className="block text-xs font-semibold text-[#4D2E1A]"
                >
                  Dirección Receptora Solana por defecto (Base58)
                </label>
                <input
                  id="admin-fee-sol-recipient"
                  type="text"
                  value={defaultSolanaFeeRecipient}
                  onChange={(e) => setDefaultSolanaFeeRecipient(e.target.value)}
                  placeholder="Dirección Solana Base58..."
                  className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
                />
              </div>
            </div>
          </div>

          {/* Per-Network Editable Fees Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E8DFD3] text-[#6E5849]">
                  <th className="py-3 pr-4 font-semibold">Red</th>
                  <th className="py-3 px-3 font-semibold">Fee Crear Token</th>
                  <th className="py-3 px-3 font-semibold">Fee Crear Contrato</th>
                  <th className="py-3 pl-3 font-semibold">Dirección Receptora Específica (opcional)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EDE4D8]">
                {adminNetworks.map((net) => {
                  const key = String(net.chainId);
                  const draft = perChainFeeDraft[key] || {
                    chainId: net.chainId,
                    tokenCreationFee: '0',
                    contractCreationFee: '0',
                    feeRecipientAddress: '',
                  };
                  const isSol = isSolanaNetworkLike(net);
                  return (
                    <tr key={net.id} className="hover:bg-[#FAF6F0]">
                      <td className="py-3 pr-4">
                        <div className="flex items-center gap-2.5">
                          {getEffectiveChainLogo(net) ? (
                            <img
                              src={getEffectiveChainLogo(net)}
                              alt={net.name}
                              referrerPolicy="no-referrer"
                              className="h-7 w-7 rounded-lg border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0"
                            />
                          ) : (
                            <div className="h-7 w-7 rounded-lg border border-[#E4D9CB] bg-[#F6F1EA] flex items-center justify-center font-display text-[11px] font-bold text-[#6B4226] shrink-0">
                              {net.nativeCurrency.symbol.slice(0, 3)}
                            </div>
                          )}
                          <div>
                            <p className="font-semibold text-[#2C1B12]">{net.name}</p>
                            <p className="text-xs font-mono text-[#6E5849]">
                              {net.nativeCurrency.symbol} · ID {net.chainId}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`Fee crear token en ${net.name}`}
                            value={draft.tokenCreationFee}
                            onChange={(e) =>
                              updatePerChainFeeField(
                                net.chainId,
                                'tokenCreationFee',
                                e.target.value
                              )
                            }
                            placeholder="0"
                            className="input-25d w-28 rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-sm"
                          />
                          <span className="font-mono text-xs text-[#6E5849]">
                            {net.nativeCurrency.symbol}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`Fee crear contrato en ${net.name}`}
                            value={draft.contractCreationFee}
                            onChange={(e) =>
                              updatePerChainFeeField(
                                net.chainId,
                                'contractCreationFee',
                                e.target.value
                              )
                            }
                            placeholder="0"
                            className="input-25d w-28 rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-sm"
                          />
                          <span className="font-mono text-xs text-[#6E5849]">
                            {net.nativeCurrency.symbol}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 pl-3">
                        <input
                          type="text"
                          aria-label={`Dirección receptora específica para ${net.name}`}
                          value={draft.feeRecipientAddress}
                          onChange={(e) =>
                            updatePerChainFeeField(
                              net.chainId,
                              'feeRecipientAddress',
                              e.target.value
                            )
                          }
                          placeholder={
                            isSol
                              ? defaultSolanaFeeRecipient || 'Usar dirección Solana por defecto'
                              : defaultEvmFeeRecipient || 'Usar dirección EVM por defecto'
                          }
                          className="input-25d w-full min-w-[210px] rounded-lg px-3 py-1.5 font-mono text-xs"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {creationFeesError && (
            <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
              {creationFeesError}
            </div>
          )}

          {creationFeesMessage && (
            <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] px-4 py-3 text-sm text-[#1E6B45] flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{creationFeesMessage}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-xs text-[#6E5849]">
              {creationFeesUpdatedAt
                ? `Último sellado cifrado: ${new Date(creationFeesUpdatedAt).toLocaleString('es-ES')}`
                : 'Sin comisiones adicionales activas (0 por defecto en todas las redes).'}
            </p>
            <button
              type="submit"
              disabled={savingCreationFees}
              className="btn-25d-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
            >
              <Save className="h-4 w-4" />
              {savingCreationFees ? 'Cifrando y guardando...' : 'Guardar Comisiones Cifradas'}
            </button>
          </div>
        </form>
      </section>

      {/* =====================================================================
       * ADMIN-ONLY SECTION: ENCRYPTED BRIDGE TRANSFER FEE CONFIG & WRAPPED PRE-CHECK
       * ===================================================================== */}
      <section className="surface-25d rounded-2xl p-6 space-y-5">
        <div className="pb-4 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Coins className="h-6 w-6 text-[#6B4226]" />
            <div>
              <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                Configuración de Fee por Transferencia Entre Cadenas y Pre-Validación Wrapped
              </h2>
              <p className="text-sm text-[#6E5849]">
                Define el fee que se cobrará en las transferencias del puente (en cantidad fija o en
                %), a qué cadena se cobra (la que envía, la que recibe o ambas), la dirección
                receptora, el modo de cobro (junto con la transacción sin doble gasto o pago previo
                obligatorio) y la pre-validación en cadena receptora al crear tokens Wrapped.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold border ${
                btfIntegrityValid
                  ? 'border-[#1E6B45]/30 bg-[#F0F9F4] text-[#1E6B45]'
                  : 'border-[#B42318]/30 bg-[#FDF3F2] text-[#B42318]'
              }`}
            >
              <Lock className="h-3.5 w-3.5" />
              {btfIntegrityValid
                ? 'AES-256-GCM + HMAC-SHA256'
                : 'Alerta de Integridad en Bóveda'}
            </span>
            <button
              type="button"
              disabled={loadingBtf || !adminToken}
              onClick={() => adminToken && loadBridgeTransferFee(adminToken)}
              className="btn-25d-secondary flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingBtf ? 'animate-spin' : ''}`} />
              Recargar
            </button>
          </div>
        </div>

        <form onSubmit={handleSaveBridgeTransferFee} className="space-y-5">
          {/* 1. Enable / Disable Bridge Transfer Fee */}
          <div className="surface-inset-25d rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm font-bold text-[#2C1B12]">
                Cobrar Fee en Transferencias Entre Cadenas (Bridge)
              </p>
              <p className="text-xs text-[#6E5849]">
                Si está activo, toda transferencia entre cadenas deberá cubrir o pagar el fee
                configurado abajo para ejecutarse. Por defecto no cobra fee adicional.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBtfEnabled((prev) => !prev)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold border transition-all ${
                btfEnabled
                  ? 'border-[#1E6B45] bg-[#1E6B45] text-white'
                  : 'border-[#D4C3B0] bg-[#FBF7F2] text-[#5C4538]'
              }`}
            >
              {btfEnabled ? 'Fee Activo en el Puente' : 'Fee Desactivado (0 por defecto)'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* 2. Fee Value Mode: Fixed Amount vs Percentage (%) */}
            <div className="surface-inset-25d rounded-xl p-4 space-y-2">
              <label className="block text-xs font-bold text-[#4D2E1A]">
                Tipo de Fee (Cantidad Fija o Porcentaje %)
              </label>
              <select
                value={btfValueMode}
                onChange={(e) => setBtfValueMode(e.target.value as BridgeTransferFeeValueMode)}
                className="input-25d w-full rounded-xl px-3 py-2.5 text-sm font-semibold"
              >
                <option value="fixed">En Cantidad Fija (unidades del activo)</option>
                <option value="percentage">En Porcentaje (% del monto transferido)</option>
              </select>
              <p className="text-[11px] text-[#6E5849]">
                Elige si el valor ingresado representa una cantidad fija o un porcentaje (%) sobre
                el monto enviado en el puente.
              </p>
            </div>

            {/* 3. Target Chain: Source (Sending), Destination (Receiving), or Both */}
            <div className="surface-inset-25d rounded-xl p-4 space-y-2">
              <label className="block text-xs font-bold text-[#4D2E1A]">
                ¿A qué cadena se cobrará el fee?
              </label>
              <select
                value={btfChargeTarget}
                onChange={(e) =>
                  setBtfChargeTarget(e.target.value as BridgeTransferFeeChargeTarget)
                }
                className="input-25d w-full rounded-xl px-3 py-2.5 text-sm font-semibold"
              >
                <option value="source">A la cadena que envía (Origen)</option>
                <option value="destination">A la cadena que recibe (Destino)</option>
                <option value="both">A las dos cadenas (La que envía y la que recibe)</option>
              </select>
              <p className="text-[11px] text-[#6E5849]">
                Permite aplicar el cobro sobre el lado emisor, el lado receptor o ambos lados de la
                transferencia.
              </p>
            </div>

            {/* 4. Collection Mode: Included in tx (no double spend) vs Separate prior payment */}
            <div className="surface-inset-25d rounded-xl p-4 space-y-2">
              <label className="block text-xs font-bold text-[#4D2E1A]">
                Modo de Cobro del Fee (Opción del Administrador)
              </label>
              <select
                value={btfCollectionMode}
                onChange={(e) =>
                  setBtfCollectionMode(e.target.value as BridgeTransferFeeCollectionMode)
                }
                className="input-25d w-full rounded-xl px-3 py-2.5 text-sm font-semibold"
              >
                <option value="included_in_tx">
                  Junto con la transacción (sin doble gasto de gas)
                </option>
                <option value="separate_prior_tx">
                  Pago previo separado obligatorio (bloquea si no se paga primero)
                </option>
              </select>
              <p className="text-[11px] text-[#6E5849]">
                {btfCollectionMode === 'included_in_tx'
                  ? 'El fee viaja incluido dentro de la misma transferencia y se envía a la dirección receptora sin que el usuario pague doble transacción.'
                  : 'El usuario debe firmar primero el pago del fee hacia la dirección receptora; si no se paga on-chain, la transacción del puente no se ejecuta.'}
              </p>
            </div>
          </div>

          {/* 5. Fee Amounts & Recipient Addresses */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="surface-inset-25d rounded-xl p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#6B4226]">
                Cantidad / Porcentaje de Fee a Cobrar
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#4D2E1A]">
                    Fee Cadena que Envía ({btfValueMode === 'percentage' ? '%' : 'Cantidad'})
                  </label>
                  <input
                    type="text"
                    value={btfSourceFeeValue}
                    onChange={(e) => setBtfSourceFeeValue(e.target.value)}
                    disabled={btfChargeTarget === 'destination'}
                    placeholder={btfValueMode === 'percentage' ? '0.5' : '0.01'}
                    className="input-25d w-full rounded-xl px-3 py-2 font-mono text-sm disabled:opacity-50"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#4D2E1A]">
                    Fee Cadena que Recibe ({btfValueMode === 'percentage' ? '%' : 'Cantidad'})
                  </label>
                  <input
                    type="text"
                    value={btfDestFeeValue}
                    onChange={(e) => setBtfDestFeeValue(e.target.value)}
                    disabled={btfChargeTarget === 'source'}
                    placeholder={btfValueMode === 'percentage' ? '0.5' : '0.01'}
                    className="input-25d w-full rounded-xl px-3 py-2 font-mono text-sm disabled:opacity-50"
                  />
                </div>
              </div>
              <p className="text-[11px] text-[#6E5849]">
                Si eliges porcentaje (%), valores como <span className="font-mono">0.5</span> equivalen al 0.5% del monto transferido.
              </p>
            </div>

            <div className="surface-inset-25d rounded-xl p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#6B4226]">
                Dirección Receptora de los Fees Cobrados
              </h3>
              <div className="space-y-2.5">
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#4D2E1A]">
                    Dirección Receptora EVM (0x...)
                  </label>
                  <input
                    type="text"
                    value={btfEvmRecipient}
                    onChange={(e) => setBtfEvmRecipient(e.target.value)}
                    placeholder="0x... (si se deja vacío usa la dirección de la bóveda)"
                    className="input-25d w-full rounded-xl px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#4D2E1A]">
                    Dirección Receptora Solana (Base58)
                  </label>
                  <input
                    type="text"
                    value={btfSolanaRecipient}
                    onChange={(e) => setBtfSolanaRecipient(e.target.value)}
                    placeholder="Dirección Base58 en Solana..."
                    className="input-25d w-full rounded-xl px-3 py-2 font-mono text-xs"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* 6. Admin Option: Pre-check destination chain before charging sending chain when creating Wrapped */}
          <div className="surface-inset-25d rounded-xl p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-[#2C1B12]">
                  Comportamiento al Crear un Token Wrapped de una Cadena a Otra (Admin)
                </p>
                <p className="text-xs text-[#6E5849]">
                  Elige si primero se debe revisar si el token Wrapped ya existe o si puede crearse
                  sin errores en la cadena receptora antes de cobrar y ejecutar la transacción en la
                  cadena que envía, o si se mantiene el orden tradicional.
                </p>
              </div>
              <select
                value={wrappedCreationFlowMode}
                onChange={(e) =>
                  setWrappedCreationFlowMode(e.target.value as AdminWrappedCreationFlowMode)
                }
                className="input-25d rounded-xl px-3.5 py-2 text-xs font-bold"
              >
                <option value="precheck_destination_first">
                  Revisar primero cadena receptora antes de cobrar en la cadena que envía (Recomendado)
                </option>
                <option value="legacy_lock_first">
                  Mantener como estaba (bloquear primero en cadena que envía y luego desplegar)
                </option>
              </select>
            </div>
          </div>

          {btfError && (
            <div className="rounded-xl border border-[#B42318]/30 bg-[#FDF3F2] px-4 py-3 text-sm text-[#B42318] flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{btfError}</span>
            </div>
          )}

          {btfMessage && (
            <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] px-4 py-3 text-sm text-[#1E6B45] flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{btfMessage}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-xs text-[#6E5849]">
              {btfUpdatedAt
                ? `Último sellado cifrado: ${new Date(btfUpdatedAt).toLocaleString('es-ES')}`
                : 'Configuración por defecto (sin fee de transferencia entre cadenas y con pre-validación activa).'}
            </p>
            <button
              type="submit"
              disabled={savingBtf}
              className="btn-25d-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
            >
              <Save className="h-4 w-4" />
              {savingBtf
                ? 'Cifrando y guardando...'
                : 'Guardar Fee de Puente y Modo Wrapped'}
            </button>
          </div>
        </form>
      </section>

      {/* =====================================================================
       * ADMIN-ONLY SECTION: TOKENS WRAPPED CREADOS (CREATION + BRIDGE ALLOWLIST)
       * ===================================================================== */}
      <section className="surface-25d rounded-2xl p-6 space-y-5">
        <div className="pb-4 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Layers className="h-6 w-6 text-[#6B4226]" />
            <div>
              <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                Tokens Wrapped Creados y Puentes Entre Tokens Existentes
              </h2>
              <p className="text-sm text-[#6E5849]">
                Solo el administrador puede crear tokens Wrapped 1:1, configurar el puente directo
                entre dos tokens ya existentes en distintas redes (o entre moneda nativa y un token
                existente) y marcar cuáles estarán disponibles en el puente.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={loadingWrapped || !adminToken}
              onClick={() => adminToken && loadAdminWrappedTokens(adminToken)}
              className="btn-25d-secondary flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold whitespace-nowrap"
            >
              <RefreshCw className={`h-4 w-4 ${loadingWrapped ? 'animate-spin' : ''}`} />
              Actualizar
            </button>
            <button
              type="button"
              onClick={() => {
                setShowLinkExisting((v) => !v);
                setLinkExistingError(null);
                setLinkExistingSuccess(null);
              }}
              className="btn-25d-secondary flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold whitespace-nowrap"
            >
              <Layers className="h-4 w-4 text-[#6B4226]" />
              {showLinkExisting
                ? 'Cerrar Puente Existentes'
                : 'Puente Entre Tokens Existentes'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCreateWrapped((v) => !v);
                setWrappedExecError(null);
                setWrappedSuccess(null);
              }}
              className="btn-25d-primary flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              {showCreateWrapped ? 'Cerrar Formulario' : 'Crear Token Wrapped 1:1'}
            </button>
          </div>
        </div>

        {/* Admin-Only Create Wrapped Token 1:1 Form */}
        {showCreateWrapped && (
          <form
            onSubmit={handleAdminCreateWrapped}
            className="surface-inset-25d rounded-2xl p-5 sm:p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#DFD3C3]">
              <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                Crear y Desplegar Nuevo Token Wrapped 1:1 (Solo Admin)
              </h3>
              {!address && (
                <button
                  type="button"
                  onClick={onOpenWalletModal}
                  className="btn-25d-primary inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold"
                >
                  <Wallet className="h-4 w-4" />
                  Conectar Wallet Admin
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#4D2E1A]">
                  Cadena de origen (donde se bloquea el activo real)
                </label>
                <select
                  value={wrappedSourceNetId}
                  onChange={(e) => {
                    setWrappedSourceNetId(e.target.value);
                    setWrappedErc20Info(null);
                    setWrappedTokenErr(null);
                  }}
                  className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm font-medium"
                >
                  {adminNetworks.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name} (ID {n.chainId})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#4D2E1A]">
                  Cadena destino (donde se despliega el Token Wrapped)
                </label>
                <select
                  value={wrappedDestNetId}
                  onChange={(e) => setWrappedDestNetId(e.target.value)}
                  className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm font-medium"
                >
                  {adminNetworks.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name} (ID {n.chainId})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Origin Asset Kind */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#4D2E1A]">Activo original a envolver</span>
                <div className="inline-flex rounded-xl bg-white p-1 border border-[#DFD3C3]">
                  <button
                    type="button"
                    onClick={() => setWrappedAssetKind('native')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                      wrappedAssetKind === 'native'
                        ? 'bg-[#6B4226] text-white'
                        : 'text-[#6E5849]'
                    }`}
                  >
                    Moneda Nativa ({wrappedSourceNet?.nativeCurrency.symbol || 'ETH'})
                  </button>
                  <button
                    type="button"
                    onClick={() => setWrappedAssetKind('erc20')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                      wrappedAssetKind === 'erc20'
                        ? 'bg-[#6B4226] text-white'
                        : 'text-[#6E5849]'
                    }`}
                  >
                    Token ERC-20
                  </button>
                </div>
              </div>

              {wrappedAssetKind === 'erc20' && (
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={wrappedErc20Addr}
                      onChange={(e) => setWrappedErc20Addr(e.target.value)}
                      placeholder="Dirección del contrato ERC-20 en cadena origen (0x...)"
                      className="input-25d flex-1 rounded-xl px-3.5 py-2.5 font-mono text-sm"
                    />
                    <button
                      type="button"
                      disabled={loadingWrappedToken || !wrappedErc20Addr.trim()}
                      onClick={handleVerifyWrappedOriginErc20}
                      className="btn-25d-secondary flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
                    >
                      <Search className="h-4 w-4" />
                      {loadingWrappedToken ? 'Leyendo...' : 'Verificar'}
                    </button>
                  </div>
                  {wrappedTokenErr && <p className="text-xs text-[#B42318]">{wrappedTokenErr}</p>}
                  {wrappedErc20Info && (
                    <div className="rounded-xl bg-white border border-[#DFD3C3] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#2C1B12]">
                        {wrappedErc20Info.name} ({wrappedErc20Info.symbol}) · {wrappedErc20Info.decimals} dec.
                      </span>
                      <span className="font-mono text-[#6B4226]">
                        Saldo: {Number(wrappedErc20Info.userBalanceFormatted).toFixed(6)} {wrappedErc20Info.symbol}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {isOriginAlreadyWrapped && (
              <div className="rounded-xl border border-[#B42318]/40 bg-[#FEF3F2] p-3.5 flex items-start gap-2 text-xs text-[#912018]">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Bloqueado: el token seleccionado ya es un token Wrapped. No se permite crear un
                  Wrapped de otro Wrapped (nativo ni ERC-20).
                </span>
              </div>
            )}

            {!isOriginAlreadyWrapped && duplicateWrappedPair && !existingWrappedAddr.trim() && (
              <div className="rounded-xl border border-[#B4690E]/40 bg-[#FFF8EB] p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#7A4407]">
                <span>
                  Ya existe <strong>{duplicateWrappedPair.wrappedSymbol}</strong> ({duplicateWrappedPair.wrappedContractAddress}) para esta ruta.
                </span>
                <button
                  type="button"
                  onClick={() => setExistingWrappedAddr(duplicateWrappedPair.wrappedContractAddress)}
                  className="btn-25d-secondary rounded-lg px-2.5 py-1 text-xs font-semibold"
                >
                  Usar contrato existente
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-[#4D2E1A]">
                    Cantidad inicial a bloquear (1:1)
                  </label>
                  <span className="text-[11px] font-mono text-[#6E5849]">
                    Saldo:{' '}
                    {wrappedAssetKind === 'native'
                      ? `${Number(wrappedSourceBal?.balanceFormatted || '0').toFixed(5)} ${wrappedSourceNet?.nativeCurrency.symbol || ''}`
                      : wrappedErc20Info
                        ? `${Number(wrappedErc20Info.userBalanceFormatted).toFixed(5)} ${wrappedErc20Info.symbol}`
                        : '—'}
                  </span>
                </div>
                <input
                  type="number"
                  step="any"
                  min="0"
                  required
                  value={wrappedAmount}
                  onChange={(e) => setWrappedAmount(e.target.value)}
                  placeholder="0.01"
                  className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#4D2E1A]">
                  Dirección receptora inicial en {wrappedDestNet?.shortName}
                </label>
                <input
                  type="text"
                  required
                  value={wrappedRecipient}
                  onChange={(e) => setWrappedRecipient(e.target.value)}
                  placeholder={wrappedDestIsSolana ? 'Dirección Solana (Base58)...' : '0x...'}
                  className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
                />
              </div>

              <div className="sm:col-span-2 space-y-1">
                <label className="block text-xs font-semibold text-[#4D2E1A]">
                  URI / URL de Imagen del Token (se mostrará en el puente y en MetaMask)
                </label>
                <div className="flex items-center gap-3">
                  <input
                    type="text"
                    value={wrappedLogoUri}
                    onChange={(e) => setWrappedLogoUri(e.target.value)}
                    placeholder="https://... o ipfs://... (logo PNG/SVG del token)"
                    className="input-25d flex-1 rounded-xl px-3.5 py-2.5 font-mono text-sm"
                  />
                  {wrappedLogoUri.trim() && (
                    <img
                      src={resolveMediaUri(wrappedLogoUri)}
                      alt="Vista previa logo token"
                      referrerPolicy="no-referrer"
                      className="h-10 w-10 rounded-full border border-[#DFD3C3] object-cover bg-white shrink-0"
                    />
                  )}
                </div>
              </div>

              {!wrappedDestIsSolana && (
                <>
                  <div className="sm:col-span-2 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="block text-xs font-semibold text-[#4D2E1A]">
                        Estándar de Compilación Solidity y Target EVM del Contrato Wrapped (Destino:{' '}
                        {wrappedDestNet?.name || 'EVM'})
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowWrappedSolidityPreview((v) => !v)}
                        className="text-xs font-semibold text-[#6B4226] hover:text-[#4D2E1A] underline"
                      >
                        {showWrappedSolidityPreview
                          ? 'Ocultar código Solidity Wrapped'
                          : 'Ver código Solidity Wrapped generado'}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setWrappedSolidityProfile('0.8.20-modern')}
                        className={`rounded-xl p-3 text-left transition-all border ${
                          wrappedSolidityProfile === '0.8.20-modern'
                            ? 'border-[#B87333] bg-[#FBF4EB] shadow-sm'
                            : 'border-[#DFD3C3] bg-white hover:bg-[#FAF6F0]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#2C1B12]">
                            Solidity ^0.8.20 (EVM Moderno)
                          </span>
                          <span className="rounded-md bg-[#EFE6DA] px-2 py-0.5 font-mono text-[10px] font-bold text-[#6B4226]">
                            v0.8.20+
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-[#6E5849] leading-relaxed">
                          Contrato Wrapped ERC-20 1:1 autocontenido para Ethereum, Arbitrum, Polygon, BSC, Base y Optimism.
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => setWrappedSolidityProfile('0.5.17-byzantium')}
                        className={`rounded-xl p-3 text-left transition-all border ${
                          wrappedSolidityProfile === '0.5.17-byzantium'
                            ? 'border-[#1E6B45] bg-[#F0F9F4] shadow-sm'
                            : 'border-[#DFD3C3] bg-white hover:bg-[#FAF6F0]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#2C1B12]">
                            Solidity 0.5.17 · EVM Target Byzantium
                          </span>
                          <span className="rounded-md bg-[#E1F3E8] px-2 py-0.5 font-mono text-[10px] font-bold text-[#1E6B45]">
                            Byzantium · ERC-20
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-[#6E5849] leading-relaxed">
                          Contrato ERC-20 Wrapped 100% independiente sin OpenZeppelin ni dependencias externas (SafeMath, ReentrancyGuard y firma criptográfica del puente). Ideal para <strong>Expanse Network</strong> y redes EVM clásicas.
                        </p>
                      </button>
                    </div>

                    {showWrappedSolidityPreview && (
                      <pre className="surface-inset-25d rounded-xl p-3.5 font-mono text-[11px] text-[#2C1B12] overflow-x-auto max-h-[300px] leading-relaxed">
                        {previewWrappedSoliditySource}
                      </pre>
                    )}
                  </div>

                  <div className="sm:col-span-2 space-y-1">
                    <label className="block text-xs font-semibold text-[#4D2E1A]">
                      Contrato Wrapped existente en {wrappedDestNet?.shortName} (opcional — vacío para desplegar nuevo)
                    </label>
                    <input
                      type="text"
                      value={existingWrappedAddr}
                      onChange={(e) => setExistingWrappedAddr(e.target.value)}
                      placeholder="0x..."
                      className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
                    />
                  </div>
                </>
              )}

              {/* Selector de modo de pre-validación antes de cobrar en la cadena emisora */}
              <div className="sm:col-span-2 surface-25d rounded-xl p-3.5 space-y-2 border border-[#D4C3B0]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <label className="block text-xs font-bold text-[#2C1B12]">
                      Orden de Verificación Antes de Cobrar en {wrappedSourceNet?.shortName || 'Cadena Emisora'}
                    </label>
                    <p className="text-[11px] text-[#6E5849]">
                      {wrappedCreationFlowMode === 'precheck_destination_first'
                        ? `Primero verifica si el Wrapped ya existe o si puede crearse en ${wrappedDestNet?.shortName || 'la cadena receptora'} (compilación + simulación RPC y saldo de gas) antes de cobrar fee o transferir tokens en ${wrappedSourceNet?.shortName || 'la cadena que envía'}.`
                        : `Modo tradicional: bloquea primero el activo en ${wrappedSourceNet?.shortName || 'la cadena que envía'} y luego despliega el contrato en ${wrappedDestNet?.shortName || 'la cadena receptora'}.`}
                    </p>
                  </div>
                  <select
                    value={wrappedCreationFlowMode}
                    onChange={(e) =>
                      setWrappedCreationFlowMode(e.target.value as AdminWrappedCreationFlowMode)
                    }
                    className="input-25d rounded-xl px-3 py-2 text-xs font-bold"
                  >
                    <option value="precheck_destination_first">
                      Pre-validar cadena receptora antes de cobrar en la que envía
                    </option>
                    <option value="legacy_lock_first">
                      Mantener comportamiento anterior (cobrar/bloquear primero)
                    </option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {wrappedSourceIsSolana && !adminPhantomAddress ? (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const pk = await connectPhantomWallet();
                      setAdminPhantomAddress(pk);
                    } catch (err) {
                      setWrappedExecError(
                        err instanceof Error ? err.message : 'No se pudo conectar Phantom Wallet.'
                      );
                    }
                  }}
                  className="btn-25d-primary flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-bold"
                >
                  <Wallet className="h-4 w-4" />
                  Conectar Phantom Wallet (Origen Solana)
                </button>
              ) : !address && (!wrappedSourceIsSolana || !wrappedDestIsSolana) ? (
                <button
                  type="button"
                  onClick={onOpenWalletModal}
                  className="btn-25d-primary flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-bold"
                >
                  <Wallet className="h-4 w-4" />
                  Conectar Wallet EVM para Desplegar Wrapped
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!canAdminCreateWrapped}
                  className="btn-25d-primary flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-bold"
                >
                  <Lock className="h-4 w-4" />
                  {deployingWrapped
                    ? wrappedStep || 'Desplegando Token Wrapped...'
                    : `Crear y Registrar w${wrappedAssetKind === 'native' ? wrappedSourceNet?.nativeCurrency.symbol || 'ETH' : wrappedErc20Info?.symbol || 'TKN'} en ${wrappedDestNet?.shortName || 'Destino'}`}
                </button>
              )}
            </div>

            {wrappedExecError && (
              <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-xs text-[#912018]">
                {wrappedExecError}
              </div>
            )}

            {wrappedSuccess && (
              <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] p-4 space-y-2 text-xs text-[#1E563B]">
                <p className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4" />
                  Token Wrapped {wrappedSuccess.symbol} creado y habilitado para el puente
                </p>
                <p className="font-mono break-all">Contrato: {wrappedSuccess.contractAddress}</p>
                <button
                  type="button"
                  onClick={() =>
                    watchAssetInWallet({
                      address: wrappedSuccess.contractAddress,
                      symbol: wrappedSuccess.symbol,
                      decimals: wrappedSuccess.decimals,
                      image: wrappedSuccess.logoUri ? resolveMediaUri(wrappedSuccess.logoUri) : undefined,
                    })
                  }
                  className="btn-25d-secondary rounded-lg px-3 py-1.5 text-xs font-semibold"
                >
                  Añadir {wrappedSuccess.symbol} a MetaMask
                </button>
              </div>
            )}
          </form>
        )}

        {/* Admin-Only Link Two Existing Tokens (or Native Currency <-> Existing Token) Form */}
        {showLinkExisting && (
          <form
            onSubmit={handleAdminLinkExistingTokens}
            className="surface-inset-25d rounded-2xl p-5 sm:p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#DFD3C3]">
              <div>
                <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                  Configurar Puente Directo Entre Tokens Existentes (o Moneda Nativa ↔ Token Existente)
                </h3>
                <p className="text-xs text-[#6E5849] mt-0.5">
                  Si los tokens ya existen en sus respectivas redes, solo indica sus contratos (o elige
                  la moneda nativa de una red y el contrato existente de otra red) para crear el puente
                  bidireccional entre ambos sin desplegar un nuevo contrato.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* LADO A (RED 1) */}
              <div className="surface-25d rounded-xl p-4 space-y-3 border border-[#D4C3B0]">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#6B4226]">
                    Lado 1 · Red A y Activo Existente
                  </span>
                  {linkNetA && (
                    <span className="text-[11px] font-semibold text-[#6E5849]">
                      ID {linkNetA.chainId} · {linkNetA.nativeCurrency.symbol}
                    </span>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#4D2E1A]">
                    Seleccionar Red A
                  </label>
                  <select
                    value={linkNetAId}
                    onChange={(e) => {
                      setLinkNetAId(e.target.value);
                      setLinkTokenAInfo(null);
                      setLinkTokenAErr(null);
                    }}
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm font-medium"
                  >
                    {adminNetworks.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name} (ID {n.chainId})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#4D2E1A]">
                    Tipo de Activo en {linkNetA?.name || 'Red A'}
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setLinkAssetAKind('erc20');
                        setLinkExistingError(null);
                      }}
                      className={`rounded-xl px-3 py-2 text-xs font-bold transition-all ${
                        linkAssetAKind === 'erc20'
                          ? 'btn-25d-primary'
                          : 'btn-25d-secondary text-[#4D2E1A]'
                      }`}
                    >
                      {linkNetAIsSolana ? 'Token SPL Existente' : 'Token ERC-20 Existente'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLinkAssetAKind('native');
                        if (linkAssetBKind === 'native') {
                          setLinkAssetBKind('erc20');
                        }
                        setLinkExistingError(null);
                      }}
                      className={`rounded-xl px-3 py-2 text-xs font-bold transition-all ${
                        linkAssetAKind === 'native'
                          ? 'btn-25d-primary'
                          : 'btn-25d-secondary text-[#4D2E1A]'
                      }`}
                    >
                      Moneda Nativa ({linkNetA?.nativeCurrency.symbol || 'ETH'})
                    </button>
                  </div>
                </div>

                {linkAssetAKind === 'erc20' ? (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-[#4D2E1A]">
                      Contrato del Token Existente en {linkNetA?.name || 'Red A'}
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={linkTokenAAddr}
                        onChange={(e) => {
                          setLinkTokenAAddr(e.target.value);
                          setLinkTokenAInfo(null);
                          setLinkTokenAErr(null);
                        }}
                        placeholder={linkNetAIsSolana ? 'Mint Address Base58...' : '0x...'}
                        className="input-25d flex-1 rounded-xl px-3.5 py-2 font-mono text-xs"
                      />
                      <button
                        type="button"
                        disabled={loadingLinkTokenA || !linkTokenAAddr.trim()}
                        onClick={handleVerifyLinkTokenA}
                        className="btn-25d-secondary rounded-xl px-3 py-2 text-xs font-semibold whitespace-nowrap"
                      >
                        {loadingLinkTokenA ? 'Verificando...' : 'Verificar Contrato'}
                      </button>
                    </div>
                    {linkTokenAErr && (
                      <p className="text-xs text-[#912018] font-medium">{linkTokenAErr}</p>
                    )}
                    {linkTokenAInfo && (
                      <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] px-3 py-2 text-xs text-[#1E563B] space-y-0.5">
                        <p className="font-bold">
                          {linkTokenAInfo.name} ({linkTokenAInfo.symbol}) · {linkTokenAInfo.decimals}{' '}
                          decimales
                        </p>
                        <p className="font-mono text-[11px] break-all">
                          Contrato verificado: {linkTokenAInfo.address}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-[#D4C3B0] bg-[#FAF6F0] px-3 py-2.5 text-xs text-[#4D2E1A]">
                    Se usará la moneda nativa{' '}
                    <strong>
                      {linkNetA?.nativeCurrency.name} ({linkNetA?.nativeCurrency.symbol})
                    </strong>{' '}
                    de {linkNetA?.name} ({linkNetA?.nativeCurrency.decimals || 18} decimales).
                  </div>
                )}
              </div>

              {/* LADO B (RED 2) */}
              <div className="surface-25d rounded-xl p-4 space-y-3 border border-[#D4C3B0]">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#6B4226]">
                    Lado 2 · Red B y Activo Existente
                  </span>
                  {linkNetB && (
                    <span className="text-[11px] font-semibold text-[#6E5849]">
                      ID {linkNetB.chainId} · {linkNetB.nativeCurrency.symbol}
                    </span>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#4D2E1A]">
                    Seleccionar Red B
                  </label>
                  <select
                    value={linkNetBId}
                    onChange={(e) => {
                      setLinkNetBId(e.target.value);
                      setLinkTokenBInfo(null);
                      setLinkTokenBErr(null);
                    }}
                    className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm font-medium"
                  >
                    {adminNetworks.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name} (ID {n.chainId})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#4D2E1A]">
                    Tipo de Activo en {linkNetB?.name || 'Red B'}
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setLinkAssetBKind('erc20');
                        setLinkExistingError(null);
                      }}
                      className={`rounded-xl px-3 py-2 text-xs font-bold transition-all ${
                        linkAssetBKind === 'erc20'
                          ? 'btn-25d-primary'
                          : 'btn-25d-secondary text-[#4D2E1A]'
                      }`}
                    >
                      {linkNetBIsSolana ? 'Token SPL Existente' : 'Token ERC-20 Existente'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLinkAssetBKind('native');
                        if (linkAssetAKind === 'native') {
                          setLinkAssetAKind('erc20');
                        }
                        setLinkExistingError(null);
                      }}
                      className={`rounded-xl px-3 py-2 text-xs font-bold transition-all ${
                        linkAssetBKind === 'native'
                          ? 'btn-25d-primary'
                          : 'btn-25d-secondary text-[#4D2E1A]'
                      }`}
                    >
                      Moneda Nativa ({linkNetB?.nativeCurrency.symbol || 'ETH'})
                    </button>
                  </div>
                </div>

                {linkAssetBKind === 'erc20' ? (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-[#4D2E1A]">
                      Contrato del Token Existente en {linkNetB?.name || 'Red B'}
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={linkTokenBAddr}
                        onChange={(e) => {
                          setLinkTokenBAddr(e.target.value);
                          setLinkTokenBInfo(null);
                          setLinkTokenBErr(null);
                        }}
                        placeholder={linkNetBIsSolana ? 'Mint Address Base58...' : '0x...'}
                        className="input-25d flex-1 rounded-xl px-3.5 py-2 font-mono text-xs"
                      />
                      <button
                        type="button"
                        disabled={loadingLinkTokenB || !linkTokenBAddr.trim()}
                        onClick={handleVerifyLinkTokenB}
                        className="btn-25d-secondary rounded-xl px-3 py-2 text-xs font-semibold whitespace-nowrap"
                      >
                        {loadingLinkTokenB ? 'Verificando...' : 'Verificar Contrato'}
                      </button>
                    </div>
                    {linkTokenBErr && (
                      <p className="text-xs text-[#912018] font-medium">{linkTokenBErr}</p>
                    )}
                    {linkTokenBInfo && (
                      <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] px-3 py-2 text-xs text-[#1E563B] space-y-0.5">
                        <p className="font-bold">
                          {linkTokenBInfo.name} ({linkTokenBInfo.symbol}) · {linkTokenBInfo.decimals}{' '}
                          decimales
                        </p>
                        <p className="font-mono text-[11px] break-all">
                          Contrato verificado: {linkTokenBInfo.address}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-[#D4C3B0] bg-[#FAF6F0] px-3 py-2.5 text-xs text-[#4D2E1A]">
                    Se usará la moneda nativa{' '}
                    <strong>
                      {linkNetB?.nativeCurrency.name} ({linkNetB?.nativeCurrency.symbol})
                    </strong>{' '}
                    de {linkNetB?.name} ({linkNetB?.nativeCurrency.decimals || 18} decimales).
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#4D2E1A]">
                Logo / Imagen del Símbolo para el Selector del Puente (Opcional · HTTPS o ipfs://)
              </label>
              <input
                type="text"
                value={linkLogoUri}
                onChange={(e) => setLinkLogoUri(e.target.value)}
                placeholder="https://... o ipfs://..."
                className="input-25d w-full rounded-xl px-3.5 py-2 font-mono text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-xs text-[#6E5849]">
                Nota: Al usar tokens o activos ya existentes, el puente entregará los fondos en la
                red destino directamente desde el saldo que mantenga la wallet de custodia del
                sistema en dicha red.
              </p>
              <button
                type="submit"
                disabled={linkingExistingPair || !adminToken}
                className="btn-25d-primary flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
              >
                <CheckCircle2 className="h-4 w-4" />
                {linkingExistingPair
                  ? 'Verificando contratos y creando puente...'
                  : 'Crear Puente Entre Ambos Activos'}
              </button>
            </div>

            {linkExistingError && (
              <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-xs text-[#912018]">
                {linkExistingError}
              </div>
            )}

            {linkExistingSuccess && (
              <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] p-4 space-y-1.5 text-xs text-[#1E563B]">
                <p className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4" />
                  Puente bidireccional configurado y habilitado exitosamente
                </p>
                <p>
                  Ruta:{' '}
                  <strong>
                    {linkExistingSuccess.originSymbol} ({linkExistingSuccess.originChainName}) ↔{' '}
                    {linkExistingSuccess.wrappedSymbol} ({linkExistingSuccess.wrappedChainName})
                  </strong>
                </p>
                <p className="font-mono text-[11px] break-all">
                  Activo 1:{' '}
                  {linkExistingSuccess.originAssetKind === 'native'
                    ? `Moneda Nativa (${linkExistingSuccess.originSymbol})`
                    : linkExistingSuccess.originTokenAddress}{' '}
                  · Activo 2: {linkExistingSuccess.wrappedContractAddress}
                </p>
              </div>
            )}
          </form>
        )}

        {/* Created Wrapped Tokens List with Bridge Visibility Toggle & Image Management */}
        {wrappedList.length === 0 ? (
          <p className="text-sm text-[#6E5849]">
            Aún no hay tokens Wrapped ni puentes entre tokens existentes configurados. Usa{' '}
            <strong>Crear Token Wrapped 1:1</strong> o{' '}
            <strong>Puente Entre Tokens Existentes</strong> para habilitar rutas en el puente.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E8DFD3] text-[#6E5849]">
                  <th className="py-3 pr-4 font-semibold">Activo / Puente</th>
                  <th className="py-3 px-3 font-semibold">Ruta Bidireccional</th>
                  <th className="py-3 px-3 font-semibold">Contratos Vinculados</th>
                  <th className="py-3 px-3 font-semibold">Habilitar para Puente</th>
                  <th className="py-3 pl-3 font-semibold text-right">Acceso</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EDE4D8]">
                {wrappedList.map((item) => {
                  const wrappedNet = adminNetworks.find((n) => n.chainId === item.wrappedChainId);
                  const originNet = adminNetworks.find((n) => n.chainId === item.originChainId);
                  const displayImg = resolveMediaUri(
                    item.logoUri || (item.originAssetKind === 'native' ? originNet?.logoUri : '')
                  );
                  const explorerAddrUrl = wrappedNet?.explorerUrl
                    ? `${wrappedNet.explorerUrl}/address/${item.wrappedContractAddress}`
                    : undefined;
                  const originExplorerAddrUrl =
                    item.originAssetKind === 'erc20' && originNet?.explorerUrl
                      ? `${originNet.explorerUrl}/address/${item.originTokenAddress}`
                      : undefined;

                  return (
                    <tr key={item.id} className="hover:bg-[#FAF6F0]">
                      <td className="py-3.5 pr-4">
                        <div className="flex items-center gap-3">
                          {displayImg ? (
                            <img
                              src={displayImg}
                              alt={item.wrappedSymbol}
                              referrerPolicy="no-referrer"
                              className="h-9 w-9 rounded-full border border-[#DFD3C3] object-cover bg-[#F6F1EA] shrink-0"
                            />
                          ) : (
                            <div className="h-9 w-9 rounded-full border border-[#E4D9CB] bg-[#F6F1EA] flex items-center justify-center font-display text-xs font-bold text-[#6B4226] shrink-0">
                              {item.wrappedSymbol.slice(0, 3)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="font-semibold text-[#2C1B12]">
                                {item.wrappedName} ({item.wrappedSymbol})
                              </p>
                              <span
                                className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                                  item.isLinkedExistingPair
                                    ? 'bg-[#E9F2FE] text-[#1849A9] border border-[#B2DDFF]'
                                    : 'bg-[#F4EBDF] text-[#6B4226] border border-[#DFD3C3]'
                                }`}
                              >
                                {item.isLinkedExistingPair ? 'Puente Existente' : 'Wrapped 1:1'}
                              </span>
                            </div>
                            {editingLogoId === item.id ? (
                              <div className="mt-1 flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editingLogoValue}
                                  onChange={(e) => setEditingLogoValue(e.target.value)}
                                  placeholder="https://... o ipfs://..."
                                  className="input-25d rounded-lg px-2 py-1 font-mono text-xs w-44"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSaveWrappedLogo(item.id)}
                                  className="btn-25d-primary rounded-lg px-2 py-1 text-xs font-semibold"
                                >
                                  Guardar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingLogoId(null)}
                                  className="text-xs text-[#6E5849]"
                                >
                                  Cancelar
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingLogoId(item.id);
                                  setEditingLogoValue(item.logoUri || '');
                                }}
                                className="text-xs text-[#6B4226] hover:underline"
                              >
                                {item.logoUri ? 'Cambiar imagen' : 'Añadir imagen URI/URL'}
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-3 text-xs text-[#4D2E1A]">
                        <p className="font-semibold text-[#2C1B12]">
                          {item.originSymbol} ↔ {item.wrappedSymbol}
                        </p>
                        <p className="text-[#6E5849]">
                          {item.originChainName} ↔ {item.wrappedChainName}
                        </p>
                      </td>
                      <td className="py-3.5 px-3 font-mono text-xs text-[#6E5849] space-y-1">
                        {item.originAssetKind === 'erc20' ? (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] font-sans font-semibold text-[#4D2E1A]">
                              {originNet?.shortName || 'Red A'}:
                            </span>
                            <span
                              className="truncate max-w-[135px]"
                              title={item.originTokenAddress}
                            >
                              {item.originTokenAddress}
                            </span>
                            {originExplorerAddrUrl && (
                              <a
                                href={originExplorerAddrUrl}
                                target="_blank"
                                rel="noreferrer"
                                aria-label="Ver contrato origen en explorador"
                                className="text-[#6B4226] hover:text-[#4D2E1A]"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            )}
                          </div>
                        ) : (
                          <div className="text-[11px] font-sans text-[#4D2E1A]">
                            {originNet?.shortName || 'Red A'}: Moneda Nativa ({item.originSymbol})
                          </div>
                        )}
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-sans font-semibold text-[#4D2E1A]">
                            {wrappedNet?.shortName || 'Red B'}:
                          </span>
                          <span className="truncate max-w-[135px]" title={item.wrappedContractAddress}>
                            {item.wrappedContractAddress}
                          </span>
                          {explorerAddrUrl && (
                            <a
                              href={explorerAddrUrl}
                              target="_blank"
                              rel="noreferrer"
                              aria-label="Ver contrato en explorador"
                              className="text-[#6B4226] hover:text-[#4D2E1A]"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-3">
                        <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#2C1B12]">
                          <input
                            type="checkbox"
                            disabled={togglingWrappedId === item.id}
                            checked={item.enabledForBridge}
                            onChange={(e) => handleToggleWrappedEnabled(item, e.target.checked)}
                            className="h-4 w-4 accent-[#6B4226]"
                          />
                          <span className={item.enabledForBridge ? 'text-[#1E6B45]' : 'text-[#8C7666]'}>
                            {item.enabledForBridge ? 'Visible en Puente' : 'Oculto'}
                          </span>
                        </label>
                      </td>
                      <td className="py-3.5 pl-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              watchAssetInWallet({
                                address: item.wrappedContractAddress,
                                symbol: item.wrappedSymbol,
                                decimals: item.wrappedDecimals ?? item.originDecimals,
                                image: displayImg || undefined,
                              })
                            }
                            className="btn-25d-secondary rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                          >
                            Añadir a Wallet
                          </button>

                          {confirmDeleteWrappedId === item.id ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deletingWrappedId === item.id}
                                onClick={() => handleDeleteWrappedToken(item.id)}
                                className="rounded-lg bg-[#B42318] hover:bg-[#912018] text-white px-2.5 py-1.5 text-xs font-bold transition-colors disabled:opacity-50"
                              >
                                {deletingWrappedId === item.id ? 'Eliminando...' : 'Confirmar'}
                              </button>
                              <button
                                type="button"
                                disabled={deletingWrappedId === item.id}
                                onClick={() => setConfirmDeleteWrappedId(null)}
                                className="btn-25d-secondary rounded-lg px-2 py-1.5 text-xs font-semibold"
                              >
                                Cancelar
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteWrappedId(item.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#B42318]/30 bg-[#FEF3F2] hover:bg-[#FEE4E2] text-[#B42318] px-2.5 py-1.5 text-xs font-semibold transition-colors"
                              title="Eliminar este token del puente para dar paso a otros"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Eliminar
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Locked Coins & Tokens Internal Custody Vault Section (Fixed Permanent Wallet + Admin Private Key View) */}
      <section className="surface-25d rounded-2xl p-6 space-y-5">
        <div className="pb-4 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Vault className="h-6 w-6 text-[#6B4226]" />
            <div>
              <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                Monedas y Tokens Bloqueados (Bóveda Interna)
              </h2>
              <p className="text-sm text-[#6E5849]">
                Wallet única y permanente de la aplicación que recibe, bloquea y libera fondos entre
                redes EVM.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={loadingCustody || !adminToken}
            onClick={() => adminToken && loadCustodyVault(adminToken)}
            className="btn-25d-secondary flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${loadingCustody ? 'animate-spin' : ''}`} />
            Actualizar reservas
          </button>
        </div>

        {custodyVault ? (
          <div className="space-y-6">
            {/* Permanent Fixed Wallet Address + Single-Admin Private Key Inspection */}
            <div className="surface-inset-25d rounded-xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#4D2E1A]">
                  Dirección Única y Permanente de la Wallet del Puente (No cambia)
                </span>
                <span className="text-xs font-semibold text-[#1E6B45]">
                  {custodyVault.integrityValid
                    ? 'Integridad verificada · Acceso exclusivo Admin'
                    : 'Alerta de integridad'}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  <div>
                    <span className="block text-[11px] font-semibold text-[#6E5849]">
                      Dirección EVM permanente:
                    </span>
                    <p className="font-mono text-sm sm:text-base font-semibold text-[#2C1B12] break-all select-all">
                      {custodyVault.custodyAddress}
                    </p>
                  </div>
                  {custodyVault.solanaCustodyAddress && (
                    <div>
                      <span className="block text-[11px] font-semibold text-[#6E5849]">
                        Dirección Solana permanente:
                      </span>
                      <p className="font-mono text-sm sm:text-base font-semibold text-[#2C1B12] break-all select-all">
                        {custodyVault.solanaCustodyAddress}
                      </p>
                    </div>
                  )}
                </div>
                {!revealedPrivateKey ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShowKeyPrompt((v) => !v);
                      setKeyRevealError(null);
                    }}
                    className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
                  >
                    <Eye className="h-4 w-4 text-[#6B4226]" />
                    Ver Claves Privadas
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setRevealedPrivateKey(null);
                      setRevealedSolanaPrivateKey(null);
                    }}
                    className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
                  >
                    <EyeOff className="h-4 w-4 text-[#6B4226]" />
                    Ocultar Claves Privadas
                  </button>
                )}
              </div>

              {showKeyPrompt && !revealedPrivateKey && (
                <form
                  onSubmit={handleRevealCustodyPrivateKey}
                  className="rounded-xl bg-white border border-[#DFD3C3] p-4 space-y-3"
                >
                  <p className="text-xs font-semibold text-[#4D2E1A]">
                    Confirma tu clave maestra de administrador para descifrar las claves privadas de
                    las wallets permanentes del puente (EVM y Solana):
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="password"
                      required
                      value={keyRevealPassword}
                      onChange={(e) => setKeyRevealPassword(e.target.value)}
                      placeholder="Clave maestra de administrador"
                      className="input-25d flex-1 min-w-[220px] rounded-xl px-3.5 py-2 text-sm"
                    />
                    <button
                      type="submit"
                      disabled={revealingKey}
                      className="btn-25d-primary rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap"
                    >
                      {revealingKey ? 'Descifrando...' : 'Mostrar Claves Privadas'}
                    </button>
                  </div>
                  {keyRevealError && <p className="text-xs text-[#B42318]">{keyRevealError}</p>}
                </form>
              )}

              {revealedPrivateKey && (
                <div className="rounded-xl border border-[#B4690E]/40 bg-[#FFF8EB] p-4 space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#7A4407]">
                        Clave Privada EVM de la Wallet del Puente
                      </span>
                      <button
                        type="button"
                        onClick={handleCopyPrivateKey}
                        className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        {copiedPrivateKey ? 'Copiada' : 'Copiar EVM'}
                      </button>
                    </div>
                    <p className="font-mono text-xs sm:text-sm break-all select-all text-[#2C1B12] bg-white rounded-lg border border-[#E5D5BC] px-3 py-2">
                      {revealedPrivateKey}
                    </p>
                  </div>

                  {revealedSolanaPrivateKey && (
                    <div className="space-y-1.5 pt-2 border-t border-[#E5D5BC]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#7A4407]">
                          Clave Privada Solana (Base58) de la Wallet del Puente
                        </span>
                        <button
                          type="button"
                          onClick={handleCopySolanaPrivateKey}
                          className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          {copiedSolanaPrivateKey ? 'Copiada' : 'Copiar Solana'}
                        </button>
                      </div>
                      <p className="font-mono text-xs sm:text-sm break-all select-all text-[#2C1B12] bg-white rounded-lg border border-[#E5D5BC] px-3 py-2">
                        {revealedSolanaPrivateKey}
                      </p>
                    </div>
                  )}
                </div>
              )}

              <p className="text-xs text-[#6E5849] leading-relaxed">
                {custodyVault.accessPolicy} ({custodyVault.encryptionScheme}).
              </p>
            </div>

            {/* Live On-Chain Balances of the Internal Lock Wallet across Networks */}
            <div className="space-y-3">
              <h3 className="font-display text-base font-bold text-[#2C1B12]">
                Saldos Nativos Bloqueados On-Chain por Red
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[#E8DFD3] text-[#6E5849]">
                      <th className="py-2.5 pr-4 font-semibold">Red EVM</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Chain ID</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Saldo Real Bloqueado</th>
                      <th className="py-2.5 pl-3 font-semibold text-right">Explorador</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EDE4D8]">
                    {custodyVault.liveChainBalances.map((cb) => (
                      <tr key={cb.networkId} className="hover:bg-[#FAF6F0]">
                        <td className="py-2.5 pr-4 font-semibold text-[#2C1B12]">
                          <div className="flex items-center gap-2.5">
                            {cb.logoUri && (
                              <img
                                src={resolveMediaUri(cb.logoUri)}
                                alt={cb.networkName}
                                referrerPolicy="no-referrer"
                                className="h-5 w-5 rounded-full object-cover border border-[#DFD3C3]"
                              />
                            )}
                            <span>{cb.networkName}</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#6E5849]">
                          {cb.chainId}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right font-semibold text-[#2C1B12]">
                          {cb.status === 'ok'
                            ? `${Number(cb.nativeBalanceFormatted).toFixed(6)} ${cb.symbol}`
                            : 'RPC sin respuesta'}
                        </td>
                        <td className="py-2.5 pl-3 text-right">
                          {cb.explorerAddressUrl ? (
                            <a
                              href={cb.explorerAddressUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] underline underline-offset-4"
                            >
                              Ver <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          ) : (
                            <span className="text-xs text-[#8C7666]">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Detailed Locked Coins & ERC-20 Tokens Registry */}
            <div className="space-y-3">
              <h3 className="font-display text-base font-bold text-[#2C1B12]">
                Registro Verificado de Monedas y Tokens ERC-20 Bloqueados
              </h3>
              {custodyVault.lockedAssets.length === 0 ? (
                <p className="text-sm text-[#6E5849]">
                  Aún no se han bloqueado monedas ni tokens mediante el puente. Cuando los usuarios
                  transfieran activos entre cadenas, aparecerán aquí con su reserva disponible para
                  retornos.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[#E8DFD3] text-[#6E5849]">
                        <th className="py-2.5 pr-4 font-semibold">Activo</th>
                        <th className="py-2.5 px-3 font-semibold">Cadena</th>
                        <th className="py-2.5 px-3 font-semibold">Contrato / Tipo</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Total Bloqueado</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Liberado</th>
                        <th className="py-2.5 pl-3 font-semibold text-right">Reserva Disponible</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EDE4D8]">
                      {custodyVault.lockedAssets.map((asset) => (
                        <tr key={asset.key} className="hover:bg-[#FAF6F0]">
                          <td className="py-3 pr-4">
                            <p className="font-semibold text-[#2C1B12]">
                              {asset.name} ({asset.symbol})
                            </p>
                            <p className="text-xs text-[#6E5849]">
                              {asset.recentTxs.length} movimiento(s)
                            </p>
                          </td>
                          <td className="py-3 px-3 text-[#4D2E1A]">
                            {asset.chainName} ({asset.chainId})
                          </td>
                          <td className="py-3 px-3 font-mono text-xs text-[#6E5849] max-w-[180px] truncate">
                            {asset.assetKind === 'native' ? 'Moneda Nativa' : asset.tokenAddress}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-right text-[#2C1B12]">
                            {asset.totalLockedFormatted} {asset.symbol}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-right text-[#6E5849]">
                            {asset.totalReleasedFormatted} {asset.symbol}
                          </td>
                          <td className="py-3 pl-3 font-mono tabular-nums text-right font-bold text-[#1E6B45]">
                            {asset.availableLockedFormatted} {asset.symbol}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-[#6E5849]">
            Consultando dirección y saldos de la bóveda interna permanente...
          </p>
        )}
      </section>

      {adminToken && (
        <AdminExchangeSection
          adminToken={adminToken}
          networks={adminNetworks}
          address={address}
          walletChainId={walletChainId}
          onOpenWalletModal={onOpenWalletModal}
          getBrowserProviderAndSigner={getBrowserProviderAndSigner}
          switchOrAddNetwork={switchOrAddNetwork}
        />
      )}
    </div>
  );
}
