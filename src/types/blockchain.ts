export interface EvmNetwork {
  id: string;
  name: string;
  shortName: string;
  chainId: number;
  chainType?: 'evm' | 'solana';
  rpcUrl: string;
  explorerUrl: string;
  nativeCurrency: {
    name: string;
    symbol: string;
    decimals: number;
  };
  bridgeVaultAddress: string;
  logoUri?: string;
  wrappedTokenSupport: boolean;
  showInBridge?: boolean;
  sponsorDestinationFee?: boolean;
  isTestnet: boolean;
  active: boolean;
  updatedAt: string;
}

export interface NetworkBalance {
  networkId: string;
  chainId: number;
  networkName: string;
  symbol: string;
  balanceWei: string;
  balanceFormatted: string;
  blockNumber: number | null;
  gasPriceGwei: string | null;
  status: 'ok' | 'error';
  error?: string;
}

export interface Erc20TokenInfo {
  address: string;
  chainId: number;
  name: string;
  symbol: string;
  decimals: number;
  totalSupplyFormatted: string;
  userBalanceRaw: string;
  userBalanceFormatted: string;
  allowanceFormatted?: string;
  isWrappedToken?: boolean;
  wrappedOrigin?: {
    originChainId: number;
    originTokenAddress: string;
    isNativeOrigin: boolean;
    originSymbol?: string;
    originName?: string;
  };
}

export interface WrappedTokenMapping {
  id: string;
  originChainId: number;
  originChainName: string;
  originAssetKind: 'native' | 'erc20';
  originTokenAddress: string; // 'NATIVE' or checksummed ERC-20 / SPL address
  originSymbol: string;
  originName: string;
  originDecimals: number;
  wrappedChainId: number;
  wrappedChainName: string;
  wrappedContractAddress: string;
  wrappedSymbol: string;
  wrappedName: string;
  wrappedDecimals?: number;
  isLinkedExistingPair?: boolean;
  logoUri?: string;
  enabledForBridge: boolean;
  createdAt: string;
}

export type SolidityCompilerProfile = '0.8.20-modern' | '0.5.17-byzantium';

export interface CustomErc20Config {
  solidityProfile?: SolidityCompilerProfile;
  chainId?: number;
  name: string;
  symbol: string;
  logoUri: string;
  projectUrl?: string;
  telegramUrl?: string;
  discordUrl?: string;
  xUrl?: string;
  decimals: number;
  initialSupply: string;
  maxSupply: string;
  mintable: boolean;
  burnable: boolean;
  pausable: boolean;
  capped: boolean;
  taxable: boolean;
  taxBps: number;
  taxTreasury: string;
  antiWhale: boolean;
  maxTxAmount: string;
  blacklistable: boolean;
  permit: boolean;
  snapshot: boolean;
  ownable: boolean;
}

export interface CustomSolanaTokenConfig {
  programStandard: 'token-2022' | 'spl-token';
  name: string;
  symbol: string;
  description: string;
  logoUri: string;
  projectUrl?: string;
  telegramUrl?: string;
  discordUrl?: string;
  xUrl?: string;
  decimals: number;
  initialSupply: string;
  recipientAddress: string;
  revokeMintAuthority: boolean;
  enableFreezeAuthority: boolean;
  immutableMetadata: boolean;
  transferFeeEnabled: boolean;
  transferFeeBps: number;
  maxTransferFee: string;
  withdrawFeeAuthority: string;
  mintCloseAuthority: boolean;
  permanentDelegate: boolean;
  nonTransferable: boolean;
  defaultAccountFrozen: boolean;
}

export interface CreatedPlatformToken {
  id: string;
  name: string;
  symbol: string;
  decimals: number;
  initialSupply: string;
  chainId: number;
  chainName: string;
  chainType: 'evm' | 'solana';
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
  createdAt: string;
}

export interface TokenFactorySettings {
  maxTokensLimit: number;
  createdCount: number;
  remainingCount: number;
  limitReached: boolean;
  updatedAt: string;
  integrityValid?: boolean;
}

export interface ChainCreationFeeEntry {
  chainId: number;
  tokenCreationFee: string;
  contractCreationFee: string;
  feeRecipientAddress?: string;
}

export interface CreationFeesConfig {
  defaultEvmRecipient: string;
  defaultSolanaRecipient: string;
  perChain: Record<string, ChainCreationFeeEntry>;
  updatedAt: string;
}

export interface EffectiveChainCreationFee {
  chainId: number;
  chainType: 'evm' | 'solana';
  nativeSymbol: string;
  nativeDecimals: number;
  tokenCreationFee: string;
  contractCreationFee: string;
  feeRecipientAddress: string;
}

export type BridgeTransferFeeValueMode = 'fixed' | 'percentage';
export type BridgeTransferFeeChargeTarget = 'source' | 'destination' | 'both';
export type BridgeTransferFeeCollectionMode = 'included_in_tx' | 'separate_prior_tx';
export type AdminWrappedCreationFlowMode = 'precheck_destination_first' | 'legacy_lock_first';

export interface BridgeTransferFeeConfig {
  enabled: boolean;
  valueMode: BridgeTransferFeeValueMode;
  chargeTarget: BridgeTransferFeeChargeTarget;
  collectionMode: BridgeTransferFeeCollectionMode;
  sourceFeeValue: string;
  destinationFeeValue: string;
  evmFeeRecipientAddress: string;
  solanaFeeRecipientAddress: string;
  wrappedCreationFlowMode: AdminWrappedCreationFlowMode;
  updatedAt: string;
}


export interface CompilerDiagnostic {
  severity: 'error' | 'warning' | 'info';
  message: string;
  formattedMessage: string;
  line?: number;
}

export interface CompiledContractArtifact {
  contractName: string;
  abi: Record<string, unknown>[];
  bytecode: string;
  deployedBytecode: string;
  bytecodeSizeBytes: number;
}

export interface SolidityCompileResult {
  success: boolean;
  compilerVersion: string;
  evmVersion?: string;
  contracts: CompiledContractArtifact[];
  diagnostics: CompilerDiagnostic[];
  audit: AuditReport;
}

export type AuditSeverity = 'critical' | 'high' | 'medium' | 'info' | 'pass';

export interface AuditFinding {
  id: string;
  severity: AuditSeverity;
  title: string;
  description: string;
  recommendation: string;
  line?: number;
  category: string;
}

export interface AuditReport {
  timestamp: string;
  targetType: 'source' | 'onchain' | 'transaction';
  targetLabel: string;
  summary: {
    critical: number;
    high: number;
    medium: number;
    info: number;
    pass: number;
  };
  findings: AuditFinding[];
  onChainMeta?: {
    chainId: number;
    address: string;
    isContract: boolean;
    bytecodeSizeBytes: number;
    balanceEth: string;
    isEip1967Proxy: boolean;
    implementationAddress?: string;
    erc20Detected: boolean;
    tokenName?: string;
    tokenSymbol?: string;
    tokenDecimals?: number;
    tokenTotalSupply?: string;
    ownerAddress?: string;
  };
}

export interface LedgerRecord {
  id: string;
  walletAddress: string;
  type: 'bridge' | 'wrapped_deploy' | 'erc20_deploy' | 'contract_deploy' | 'exchange_order';
  title: string;
  sourceChainId: number;
  sourceChainName: string;
  destinationChainId?: number;
  destinationChainName?: string;
  txHash: string;
  destinationTxHash?: string;
  contractAddress?: string;
  amount?: string;
  symbol?: string;
  decimals?: number;
  logoUri?: string;
  projectUrl?: string;
  telegramUrl?: string;
  discordUrl?: string;
  xUrl?: string;
  encryptionDigest: string;
  encryptionAlgorithm: 'AES-256-GCM';
  createdAt: string;
  explorerUrl?: string;
  destinationExplorerUrl?: string;
  abi?: Record<string, unknown>[];
}

export interface ExchangeAssetDescriptor {
  assetKind: 'native' | 'erc20';
  tokenAddress: string; // 'NATIVE' or checksummed 0x address
  symbol: string;
  name: string;
  decimals: number;
  logoUri?: string;
}

export interface ExchangePair {
  id: string;
  pairIdHex: string; // keccak256(abi.encodePacked(baseAddr, quoteAddr))
  chainId: number;
  chainName: string;
  base: ExchangeAssetDescriptor;
  quote: ExchangeAssetDescriptor;
  active: boolean;
  onChainRegistered?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExchangeChainContract {
  chainId: number;
  chainName: string;
  contractAddress: string;
  compilerProfile?: SolidityCompilerProfile;
  deployTxHash?: string;
  deployedBy?: string;
  deployedAt: string;
}

export interface ExchangeConfig {
  buyFeeBps: number; // default 10 = 0.10%
  sellFeeBps: number; // default 10 = 0.10%
  feeRecipientAddress: string;
  contractsByChain: Record<string, ExchangeChainContract>;
  pairs: ExchangePair[];
  updatedAt: string;
}

export interface ExchangeOnChainOrder {
  orderId: string;
  pairIdHex: string;
  maker: string;
  isBuy: boolean;
  priceRaw: string;
  priceFormatted: string;
  initialBaseRaw: string;
  remainingBaseRaw: string;
  remainingBaseFormatted: string;
  remainingQuoteRaw: string;
  remainingQuoteFormatted: string;
  filledPercent: number;
  createdAt: number;
  active: boolean;
}

export interface ExchangeOnChainTrade {
  txHash: string;
  logIndex?: number;
  orderId: string;
  pairIdHex: string;
  taker: string;
  maker: string;
  side: 'buy' | 'sell'; // taker side
  priceFormatted: string;
  baseAmountFormatted: string;
  quoteAmountFormatted: string;
  buyFeeFormatted: string;
  sellFeeFormatted: string;
  blockNumber: number;
  timestamp: number; // Real on-chain block timestamp in ms
}

export type ExchangeTimeframe = '1m' | '5m' | '30m' | '1h' | '1d' | '1w' | '1M' | '1y' | 'max';

export interface PlatformCatalogToken {
  id: string;
  chainId: number;
  chainName: string;
  assetKind: 'native' | 'erc20';
  tokenAddress: string; // 'NATIVE' or checksummed address
  symbol: string;
  name: string;
  decimals: number;
  logoUri?: string;
  source: 'platform_created' | 'wrapped_registry' | 'network_native';
}

export interface AdminVaultStatus {
  initialized: boolean;
  integrityValid: boolean;
  tamperAlert: boolean;
  networksIntegrityValid: boolean;
  networkCount: number;
  activeNetworkCount: number;
  encryptionScheme: string;
  vaultFilePath: string;
  networksFilePath: string;
  updatedAt?: string;
}

export interface EncryptedEnvelope {
  sessionId: string;
  iv: string;
  ciphertext: string;
  tag: string;
  sha256: string;
}

export interface LockedAssetTxEntry {
  txHash: string;
  direction: 'lock' | 'release';
  amountFormatted: string;
  amountRaw: string;
  userAddress: string;
  counterpartyChainId: number;
  counterpartyChainName: string;
  timestamp: string;
}

export interface LockedAssetRecord {
  key: string;
  chainId: number;
  chainName: string;
  assetKind: 'native' | 'erc20';
  tokenAddress: string; // 'NATIVE' or checksummed ERC-20 address
  symbol: string;
  name: string;
  decimals: number;
  totalLockedRaw: string;
  totalReleasedRaw: string;
  availableLockedRaw: string;
  availableLockedFormatted: string;
  totalLockedFormatted: string;
  totalReleasedFormatted: string;
  updatedAt: string;
  recentTxs: LockedAssetTxEntry[];
}

export interface CustodyLiveChainBalance {
  networkId: string;
  chainId: number;
  networkName: string;
  logoUri?: string;
  symbol: string;
  nativeBalanceFormatted: string;
  status: 'ok' | 'error';
  explorerAddressUrl?: string;
}

export interface AdminCustodyVaultOverview {
  custodyAddress: string;
  solanaCustodyAddress?: string;
  sealed: boolean;
  accessPolicy: string;
  encryptionScheme: string;
  integrityValid: boolean;
  lockedAssets: LockedAssetRecord[];
  liveChainBalances: CustodyLiveChainBalance[];
  fetchedAt: string;
}
