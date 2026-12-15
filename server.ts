import 'dotenv/config';
import express from 'express';
import path from 'path';
import { ethers } from 'ethers';
import { createServer as createViteServer } from 'vite';
import {
  appendLedgerRecord,
  calculateBridgeTransferFeeBreakdown,
  decryptClientEnvelope,
  deleteExchangePairById,
  deleteNetworkById,
  deleteWrappedTokenMapping,
  findWrappedMappingByOriginAndDest,
  findWrappedMappingByWrappedContract,
  getAdminVaultStatus,
  getAllEffectiveCreationFees,
  getAllLockedAssets,
  getAllWrappedMappings,
  getEffectiveCreationFeeForChain,
  getExchangeTradesForPair,
  getInternalCustodyPrivateKeyForAdmin,
  getInternalCustodyPublicInfo,
  getInternalCustodySignerForRelease,
  getInternalSolanaCustodyKeypairForRelease,
  getInternalSolanaCustodyPrivateKeyForAdmin,
  getInternalSolanaCustodyPublicInfo,
  getLedgerByWallet,
  getPlatformTokenCatalog,
  getTokenFactoryState,
  hasReceivedOneTimeGasStipend,
  initializeSingleAdmin,
  isBridgeTransferFeeTxProcessed,
  isCreationFeePaymentTxProcessed,
  isDestFeeTxAlreadyProcessed,
  isLockTxAlreadyProcessed,
  isReleaseReturnTxAlreadyProcessed,
  issueAdminSessionToken,
  isValidSolanaAddress,
  markBridgeTransferFeeTxProcessed,
  markCreationFeePaymentTxProcessed,
  markDestFeeTxProcessed,
  normalizeChainAddress,
  performCryptoHandshake,
  readBridgeTransferFeeConfigWithIntegrity,
  readCreationFeesConfigWithIntegrity,
  readExchangeConfigWithIntegrity,
  readNetworksFileWithIntegrity,
  recordOneTimeGasStipendSent,
  recordVerifiedAssetLock,
  recordVerifiedAssetRelease,
  registerCreatedPlatformToken,
  registerWrappedTokenMapping,
  rotateAdminPassword,
  saveBridgeTransferFeeConfig,
  saveCreationFeesConfig,
  saveExchangeFees,
  saveTokenFactoryLimit,
  updateWrappedTokenMapping,
  upsertExchangeChainContract,
  upsertExchangePair,
  upsertExchangeTradesForPair,
  upsertNetwork,
  verifyAdminSessionToken,
  verifySingleAdminPassword,
} from './server/cryptoVault.js';
import {
  createBrowserInternalWallet,
  createExternalWalletAuthChallenge,
  createInternalWalletForExternalSession,
  getInternalWalletProfileForSession,
  getInternalWalletSignerForOwner,
  importBrowserInternalWalletByPrivateKey,
  issueInternalWalletToken,
  loginInternalPasswordAccount,
  PERSISTENT_COOKIE_TTL_SECONDS,
  refreshInternalWalletSessionFromToken,
  registerInternalPasswordAccount,
  revealInternalWalletPrivateKeyForOwner,
  rotateInternalWalletForOwner,
  verifyExternalWalletAuth,
  verifyInternalWalletToken,
  type InternalWalletSessionPayload,
} from './server/internalWalletVault.js';
import { BLESS_EXCHANGE_ABI } from './src/lib/exchangeContractTemplate.js';
import {
  auditDeployedContractOnChain,
  auditSoliditySource,
  compileSolidity,
} from './server/solidityEngine.js';
import {
  broadcastSignedSolanaTx,
  buildSolanaProgramDeployTxs,
  buildUnsignedSolanaCreateTokenTx,
  buildUnsignedSolanaTransferTx,
  convertFeeBetweenChains,
  createWrappedSplMintOnSolana,
  deliverSolanaAssetFromCustody,
  estimateSolanaDeliveryFeeLamports,
  estimateSolanaProgramDeployRent,
  estimateSolanaTokenCreationRent,
  getSolanaBalanceAndSlot,
  getSolanaSlotAndFee,
  getSolanaSplTokenInfo,
  inspectSolanaProgramOnChain,
  sendSolanaOneTimeGasStipend,
  verifyCreatedSolanaTokenOnChain,
  verifySolanaTransferTx,
} from './server/solanaEngine.js';
import {
  extractPublicHttpsBaseUrl,
  getSolanaTokenMetadata,
} from './server/solanaMetadataStore.js';
import type {
  AdminCustodyVaultOverview,
  CreationFeesConfig,
  CustodyLiveChainBalance,
  EncryptedEnvelope,
  Erc20TokenInfo,
  EvmNetwork,
  ExchangeAssetDescriptor,
  ExchangeOnChainOrder,
  ExchangeOnChainTrade,
  LedgerRecord,
  NetworkBalance,
  SolidityCompilerProfile,
} from './src/types/blockchain.js';

const PORT = 3000;
const ERC20_ABI = [
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
];

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Tiempo agotado (${label})`)), ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
  });
}

// Verified public backup RPCs that support full eth_getTransactionReceipt / eth_getTransactionCount
// without triggering PublicNode's pruned "403 Forbidden: Archive requests require a personal token".
const FALLBACK_RPCS_BY_CHAIN_ID: Record<number, string[]> = {
  1: ['https://eth.drpc.org', 'https://eth.meowrpc.com', 'https://ethereum-rpc.publicnode.com'],
  137: [
    'https://polygon.drpc.org',
    'https://polygon.gateway.tenderly.co',
    'https://rpc-mainnet.matic.quiknode.pro',
  ],
  56: ['https://bsc-dataseed.binance.org', 'https://bsc.drpc.org', 'https://bsc-rpc.publicnode.com'],
  97: [
    'https://data-seed-prebsc-1-s1.binance.org:8545',
    'https://bsc-testnet-rpc.publicnode.com',
  ],
  42161: [
    'https://arb1.arbitrum.io/rpc',
    'https://arbitrum.drpc.org',
    'https://arbitrum-one-rpc.publicnode.com',
  ],
  10: [
    'https://mainnet.optimism.io',
    'https://optimism.drpc.org',
    'https://optimism-rpc.publicnode.com',
  ],
  8453: [
    'https://mainnet.base.org',
    'https://base.drpc.org',
    'https://base-rpc.publicnode.com',
  ],
  43114: [
    'https://api.avax.network/ext/bc/C/rpc',
    'https://avalanche.drpc.org',
    'https://avalanche-c-chain-rpc.publicnode.com',
  ],
  11155111: [
    'https://sepolia.gateway.tenderly.co',
    'https://ethereum-sepolia-rpc.publicnode.com',
  ],
};

function isPrunedPublicNodeUrl(url: string): boolean {
  return /(^|\/\/|\.)publicnode\.com(\/|$)/i.test(url);
}

function getRpcCandidates(chainId: number, primaryRpcUrl: string): string[] {
  const cleanPrimary = (primaryRpcUrl || '').trim();
  const backups = FALLBACK_RPCS_BY_CHAIN_ID[Number(chainId)] || [];
  const ordered: string[] = [];

  // If the configured URL is a pruned publicnode.com endpoint and we have non-pruned verified
  // RPCs for this chain, prefer the non-pruned endpoints first to avoid 403 Archive errors,
  // while keeping custom/private Admin RPCs strictly first.
  if (cleanPrimary && isPrunedPublicNodeUrl(cleanPrimary) && backups.length > 0) {
    for (const url of backups) {
      if (!isPrunedPublicNodeUrl(url) && !ordered.includes(url)) ordered.push(url);
    }
    if (!ordered.includes(cleanPrimary)) ordered.push(cleanPrimary);
    for (const url of backups) {
      if (!ordered.includes(url)) ordered.push(url);
    }
  } else {
    if (cleanPrimary) ordered.push(cleanPrimary);
    for (const url of backups) {
      if (!ordered.includes(url)) ordered.push(url);
    }
  }
  return ordered;
}

function isRetryableRpcError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = msg.toLowerCase();
  return (
    lower.includes('403') ||
    lower.includes('forbidden') ||
    lower.includes('archive') ||
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('server_error') ||
    lower.includes('bad gateway') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('timeout') ||
    lower.includes('tiempo agotado') ||
    lower.includes('network') ||
    lower.includes('econnreset') ||
    lower.includes('fetch failed') ||
    lower.includes('missing response')
  );
}

async function withRpcFallback<T>(
  chainId: number,
  primaryRpcUrl: string,
  fn: (provider: ethers.JsonRpcProvider, rpcUrl: string) => Promise<T>,
  label: string,
  perAttemptTimeoutMs = 10000
): Promise<T> {
  const candidates = getRpcCandidates(chainId, primaryRpcUrl);
  let lastError: unknown = new Error(`Sin nodos RPC disponibles para Chain ID ${chainId}`);
  for (const url of candidates) {
    const provider = new ethers.JsonRpcProvider(url, chainId, {
      staticNetwork: true,
      batchMaxCount: 1,
    });
    try {
      return await withTimeout(fn(provider, url), perAttemptTimeoutMs, `${label}`);
    } catch (err) {
      lastError = err;
      if (!isRetryableRpcError(err)) {
        throw err;
      }
    }
  }
  throw lastError;
}

function createPreferredProvider(chainId: number, primaryRpcUrl: string): ethers.JsonRpcProvider {
  const [first] = getRpcCandidates(chainId, primaryRpcUrl);
  return new ethers.JsonRpcProvider(first || primaryRpcUrl, chainId, {
    staticNetwork: true,
    batchMaxCount: 1,
  });
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Polls ONLY eth_getTransactionReceipt across RPC candidates — avoids ethers v6 tx.wait()
// historical eth_getTransactionCount calls that trigger 403 Archive errors on PublicNode.
async function waitForTxReceiptSafe(
  chainId: number,
  primaryRpcUrl: string,
  txHash: string,
  timeoutMs = 90000
): Promise<ethers.TransactionReceipt> {
  const deadline = Date.now() + timeoutMs;
  const candidates = getRpcCandidates(chainId, primaryRpcUrl);
  let lastErr: unknown = null;

  while (Date.now() < deadline) {
    for (const url of candidates) {
      try {
        const provider = new ethers.JsonRpcProvider(url, chainId, { staticNetwork: true });
        const receipt = await withTimeout(
          provider.getTransactionReceipt(txHash),
          7000,
          'tx-receipt'
        );
        if (receipt) {
          return receipt;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    await sleepMs(1500);
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error('Tiempo agotado esperando confirmación on-chain de la transacción.');
}

async function fetchConfirmedTxAndReceipt(
  chainId: number,
  primaryRpcUrl: string,
  txHash: string,
  maxWaitMs = 20000
): Promise<{
  receipt: ethers.TransactionReceipt | null;
  tx: ethers.TransactionResponse | null;
}> {
  const deadline = Date.now() + maxWaitMs;
  const candidates = getRpcCandidates(chainId, primaryRpcUrl);
  let lastErr: unknown = null;

  while (Date.now() < deadline) {
    for (const url of candidates) {
      try {
        const provider = new ethers.JsonRpcProvider(url, chainId, { staticNetwork: true });
        const [receipt, tx] = await withTimeout(
          Promise.all([
            provider.getTransactionReceipt(txHash),
            provider.getTransaction(txHash),
          ]),
          8000,
          'fetch-tx-receipt'
        );
        if (receipt && tx) {
          return { receipt, tx };
        }
      } catch (err) {
        lastErr = err;
      }
    }
    await sleepMs(1500);
  }

  if (lastErr && !isRetryableRpcError(lastErr)) {
    throw lastErr;
  }
  return { receipt: null, tx: null };
}

function getNetworkByChainId(chainId: number): EvmNetwork | undefined {
  const { networks } = readNetworksFileWithIntegrity();
  return networks.find((n) => n.chainId === Number(chainId));
}

function isSolanaNetwork(net?: EvmNetwork | null): boolean {
  if (!net) return false;
  return (
    net.chainType === 'solana' ||
    net.chainId === 101 ||
    net.chainId === 102 ||
    net.chainId === 103 ||
    net.id.toLowerCase().includes('solana')
  );
}

function requireAdminAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!verifyAdminSessionToken(token)) {
    res.status(401).json({ error: 'Sesión de administrador inválida o expirada.' });
    return;
  }
  next();
}

function parseEncryptedOrPlainBody<T>(
  body: unknown,
  requireEncryption = false
): { data: T; encrypted: boolean; digest: string } {
  const candidate = body as Partial<EncryptedEnvelope>;
  if (candidate && candidate.sessionId && candidate.iv && candidate.ciphertext && candidate.tag) {
    const { data, digest } = decryptClientEnvelope<T>(candidate as EncryptedEnvelope);
    return { data, encrypted: true, digest };
  }
  if (requireEncryption) {
    throw new Error('Se requiere cifrado AES-256-GCM obligatorio para esta operación.');
  }
  return { data: body as T, encrypted: false, digest: '' };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  /* ------------------------------------------------------------------------
   * 1. CRYPTOGRAPHIC HANDSHAKE (ECDH P-256 + HKDF-SHA256 + AES-256-GCM)
   * ------------------------------------------------------------------------ */
  app.post('/api/crypto/handshake', (req, res) => {
    try {
      const { clientPublicKey } = req.body as { clientPublicKey?: string };
      if (!clientPublicKey || typeof clientPublicKey !== 'string') {
        res.status(400).json({ error: 'Falta la clave pública ECDH del cliente.' });
        return;
      }
      const handshake = performCryptoHandshake(clientPublicKey);
      res.json(handshake);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error en el intercambio de claves ECDH.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 2. NETWORK REGISTRY (PUBLIC READ FROM PERSISTENT LOCAL JSON)
   * ------------------------------------------------------------------------ */
  app.get('/api/networks', (_req, res) => {
    const result = readNetworksFileWithIntegrity();
    res.json({
      networks: result.networks.filter((n) => n.active),
      allCount: result.networks.length,
      integrityValid: result.integrityValid,
      updatedAt: result.updatedAt,
    });
  });

  /* ------------------------------------------------------------------------
   * 3. REAL LIVE EVM RPC QUERIES (BALANCES, ERC-20 INFO, GAS, RPC PROBE)
   * ------------------------------------------------------------------------ */
  app.post('/api/rpc/balances', async (req, res) => {
    try {
      const { address, solanaAddress, chainIds } = req.body as {
        address?: string;
        solanaAddress?: string;
        chainIds?: number[];
      };
      if (!address || !ethers.isAddress(address)) {
        res.status(400).json({ error: 'Dirección de billetera inválida.' });
        return;
      }
      const checksumAddr = ethers.getAddress(address);
      const validSolAddr =
        solanaAddress && isValidSolanaAddress(solanaAddress) ? solanaAddress.trim() : '';
      const { networks } = readNetworksFileWithIntegrity();
      const targetNetworks = networks.filter(
        (n) => n.active && (!chainIds || chainIds.length === 0 || chainIds.includes(n.chainId))
      );

      const results = await Promise.all(
        targetNetworks.map(async (net): Promise<NetworkBalance> => {
          if (isSolanaNetwork(net)) {
            if (!validSolAddr) {
              return {
                networkId: net.id,
                chainId: net.chainId,
                networkName: net.name,
                symbol: net.nativeCurrency.symbol,
                balanceWei: '0',
                balanceFormatted: '0',
                blockNumber: null,
                gasPriceGwei: null,
                status: 'ok',
              };
            }
            try {
              const solRes = await getSolanaBalanceAndSlot(net.rpcUrl, validSolAddr);
              return {
                networkId: net.id,
                chainId: net.chainId,
                networkName: net.name,
                symbol: net.nativeCurrency.symbol,
                balanceWei: solRes.lamports.toString(),
                balanceFormatted: solRes.balanceFormatted,
                blockNumber: solRes.slot,
                gasPriceGwei: null,
                status: 'ok',
              };
            } catch (err) {
              return {
                networkId: net.id,
                chainId: net.chainId,
                networkName: net.name,
                symbol: net.nativeCurrency.symbol,
                balanceWei: '0',
                balanceFormatted: '0',
                blockNumber: null,
                gasPriceGwei: null,
                status: 'error',
                error: err instanceof Error ? err.message : 'RPC Solana no disponible',
              };
            }
          }

          try {
            const [balanceWei, blockNumber, feeData] = await withRpcFallback(
              net.chainId,
              net.rpcUrl,
              (provider) =>
                Promise.all([
                  provider.getBalance(checksumAddr),
                  provider.getBlockNumber(),
                  provider.getFeeData().catch(() => null),
                ]),
              net.shortName,
              7000
            );

            const gasWei = feeData?.gasPrice ?? feeData?.maxFeePerGas ?? null;
            const gasPriceGwei = gasWei
              ? Number(ethers.formatUnits(gasWei, 'gwei')).toFixed(2)
              : null;

            return {
              networkId: net.id,
              chainId: net.chainId,
              networkName: net.name,
              symbol: net.nativeCurrency.symbol,
              balanceWei: balanceWei.toString(),
              balanceFormatted: ethers.formatUnits(balanceWei, net.nativeCurrency.decimals),
              blockNumber,
              gasPriceGwei,
              status: 'ok',
            };
          } catch (err) {
            return {
              networkId: net.id,
              chainId: net.chainId,
              networkName: net.name,
              symbol: net.nativeCurrency.symbol,
              balanceWei: '0',
              balanceFormatted: '0',
              blockNumber: null,
              gasPriceGwei: null,
              status: 'error',
              error: err instanceof Error ? err.message : 'RPC no disponible',
            };
          }
        })
      );

      res.json({ address: checksumAddr, balances: results, fetchedAt: new Date().toISOString() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error consultando saldos EVM.',
      });
    }
  });

  app.post('/api/rpc/token-info', async (req, res) => {
    try {
      const { chainId, tokenAddress, userAddress, spenderAddress } = req.body as {
        chainId?: number;
        tokenAddress?: string;
        userAddress?: string;
        spenderAddress?: string;
      };
      if (!chainId || !tokenAddress) {
        res.status(400).json({ error: 'Chain ID y dirección de token válidos requeridos.' });
        return;
      }
      const network = getNetworkByChainId(chainId);
      if (!network) {
        res.status(404).json({ error: `Red con Chain ID ${chainId} no encontrada.` });
        return;
      }

      if (isSolanaNetwork(network)) {
        if (!isValidSolanaAddress(tokenAddress)) {
          res.status(400).json({ error: 'Dirección Mint SPL de Solana inválida.' });
          return;
        }
        const spl = await getSolanaSplTokenInfo(
          network.rpcUrl,
          tokenAddress.trim(),
          userAddress && isValidSolanaAddress(userAddress) ? userAddress.trim() : undefined
        );
        const registeredWrapped = findWrappedMappingByWrappedContract(network.chainId, spl.address, {
          onlySyntheticWrapped: true,
        });
        const info: Erc20TokenInfo = {
          address: spl.address,
          chainId: network.chainId,
          name: registeredWrapped?.wrappedName || 'Token SPL Solana',
          symbol: registeredWrapped?.wrappedSymbol || 'SPL',
          decimals: spl.decimals,
          totalSupplyFormatted: spl.totalSupplyFormatted,
          userBalanceRaw: spl.userBalanceRaw,
          userBalanceFormatted: spl.userBalanceFormatted,
          isWrappedToken: Boolean(registeredWrapped),
          wrappedOrigin: registeredWrapped
            ? {
                originChainId: registeredWrapped.originChainId,
                originTokenAddress: registeredWrapped.originTokenAddress,
                isNativeOrigin: registeredWrapped.originAssetKind === 'native',
                originSymbol: registeredWrapped.originSymbol,
                originName: registeredWrapped.originName,
              }
            : undefined,
        };
        res.json(info);
        return;
      }

      if (!ethers.isAddress(tokenAddress)) {
        res.status(400).json({ error: 'Dirección de token ERC-20 inválida.' });
        return;
      }

      const checksumToken = ethers.getAddress(tokenAddress);
      const { code, provider } = await withRpcFallback(
        network.chainId,
        network.rpcUrl,
        async (p) => ({ code: await p.getCode(checksumToken), provider: p }),
        'getCode',
        7000
      );
      if (code === '0x' || code.length <= 2) {
        res.status(400).json({ error: 'La dirección ingresada no es un contrato desplegado en esta red.' });
        return;
      }

      const tokenContract = new ethers.Contract(checksumToken, ERC20_ABI, provider);
      const [name, symbol, decimalsRaw, totalSupplyRaw, userBalRaw, allowanceRaw] =
        await withTimeout(
          Promise.all([
            tokenContract.name().catch(() => 'Token ERC-20'),
            tokenContract.symbol().catch(() => 'ERC20'),
            tokenContract.decimals().catch(() => 18),
            tokenContract.totalSupply().catch(() => 0n),
            userAddress && ethers.isAddress(userAddress)
              ? tokenContract.balanceOf(ethers.getAddress(userAddress)).catch(() => 0n)
              : Promise.resolve(0n),
            userAddress &&
            spenderAddress &&
            ethers.isAddress(userAddress) &&
            ethers.isAddress(spenderAddress)
              ? tokenContract
                  .allowance(ethers.getAddress(userAddress), ethers.getAddress(spenderAddress))
                  .catch(() => 0n)
              : Promise.resolve(undefined),
          ]),
          8000,
          'ERC-20 read'
        );

      const decimals = Number(decimalsRaw);

      // Real wrapped token detection: only mark as Wrapped if registered in the bridge's
      // wrapped-tokens registry OR if its bytecode explicitly implements the Bless Bridge
      // Wrapped interface selectors AND returns valid non-zero originChainId & bridgeCustodian.
      let isWrappedToken = false;
      let wrappedOrigin: Erc20TokenInfo['wrappedOrigin'];

      const registeredWrapped = findWrappedMappingByWrappedContract(network.chainId, checksumToken, {
        onlySyntheticWrapped: true,
      });
      if (registeredWrapped) {
        isWrappedToken = true;
        wrappedOrigin = {
          originChainId: registeredWrapped.originChainId,
          originTokenAddress: registeredWrapped.originTokenAddress,
          isNativeOrigin: registeredWrapped.originAssetKind === 'native',
          originSymbol: registeredWrapped.originSymbol,
          originName: registeredWrapped.originName,
        };
      } else {
        const lowerCode = code.toLowerCase();
        // Selectors:
        //   isWrappedBridgeToken()             -> 6d6d3571
        //   originChainId()                    -> 0ac7f561
        //   bridgeCustodian()                  -> 4074294a
        //   mintWrapped(address,uint256,bytes32) -> 7d8d3ce6
        const hasBridgeWrappedSelectors =
          lowerCode.includes('6d6d3571') &&
          lowerCode.includes('0ac7f561') &&
          lowerCode.includes('4074294a') &&
          lowerCode.includes('7d8d3ce6');

        if (hasBridgeWrappedSelectors) {
          const WRAPPED_PROBE_ABI = [
            'function isWrappedBridgeToken() view returns (bool)',
            'function originChainId() view returns (uint256)',
            'function originTokenAddress() view returns (address)',
            'function bridgeCustodian() view returns (address)',
          ];
          const probe = new ethers.Contract(checksumToken, WRAPPED_PROBE_ABI, provider);
          const [flag, oChain, oToken, custodian] = await withTimeout(
            Promise.all([
              probe.isWrappedBridgeToken().catch(() => undefined),
              probe.originChainId().catch(() => undefined),
              probe.originTokenAddress().catch(() => undefined),
              probe.bridgeCustodian().catch(() => undefined),
            ]),
            5000,
            'wrapped-probe'
          );

          const validOriginChain = typeof oChain === 'bigint' && oChain > 0n;
          const validCustodian =
            typeof custodian === 'string' &&
            ethers.isAddress(custodian) &&
            custodian !== ethers.ZeroAddress;

          if (flag === true && validOriginChain && validCustodian) {
            isWrappedToken = true;
            const originAddrStr =
              typeof oToken === 'string' && ethers.isAddress(oToken) && oToken !== ethers.ZeroAddress
                ? ethers.getAddress(oToken)
                : 'NATIVE';
            wrappedOrigin = {
              originChainId: Number(oChain),
              originTokenAddress: originAddrStr,
              isNativeOrigin: originAddrStr === 'NATIVE',
            };
          }
        }
      }

      const info: Erc20TokenInfo = {
        address: checksumToken,
        chainId: network.chainId,
        name: String(name),
        symbol: String(symbol),
        decimals,
        totalSupplyFormatted: ethers.formatUnits(totalSupplyRaw, decimals),
        userBalanceRaw: userBalRaw.toString(),
        userBalanceFormatted: ethers.formatUnits(userBalRaw, decimals),
        allowanceFormatted:
          allowanceRaw !== undefined ? ethers.formatUnits(allowanceRaw, decimals) : undefined,
        isWrappedToken,
        wrappedOrigin,
      };
      res.json(info);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error consultando el token ERC-20.',
      });
    }
  });

  app.post('/api/rpc/gas', async (req, res) => {
    try {
      const { chainId } = req.body as { chainId?: number };
      const network = getNetworkByChainId(Number(chainId));
      if (!network) {
        res.status(404).json({ error: 'Red no encontrada.' });
        return;
      }
      if (isSolanaNetwork(network)) {
        const solSlot = await getSolanaSlotAndFee(network.rpcUrl);
        res.json({
          chainId: network.chainId,
          blockNumber: solSlot.slot,
          gasPriceGwei: `${solSlot.feeSolFormatted} SOL`,
          maxFeePerGasGwei: null,
          maxPriorityFeePerGasGwei: null,
        });
        return;
      }
      const [feeData, blockNumber] = await withRpcFallback(
        network.chainId,
        network.rpcUrl,
        (provider) => Promise.all([provider.getFeeData(), provider.getBlockNumber()]),
        'gas',
        7000
      );
      res.json({
        chainId: network.chainId,
        blockNumber,
        gasPriceGwei: feeData.gasPrice
          ? Number(ethers.formatUnits(feeData.gasPrice, 'gwei')).toFixed(3)
          : null,
        maxFeePerGasGwei: feeData.maxFeePerGas
          ? Number(ethers.formatUnits(feeData.maxFeePerGas, 'gwei')).toFixed(3)
          : null,
        maxPriorityFeePerGasGwei: feeData.maxPriorityFeePerGas
          ? Number(ethers.formatUnits(feeData.maxPriorityFeePerGas, 'gwei')).toFixed(3)
          : null,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo obtener el gas actual de la red.',
      });
    }
  });

  // Resilient on-chain ERC-20 allowance + balance lookup (multi-RPC fallback for Exchange 2-step flow)
  app.post('/api/rpc/token-allowance', async (req, res) => {
    try {
      const { chainId, tokenAddress, ownerAddress, spenderAddress } = req.body as {
        chainId?: number;
        tokenAddress?: string;
        ownerAddress?: string;
        spenderAddress?: string;
      };
      if (
        !chainId ||
        !tokenAddress ||
        !ownerAddress ||
        !spenderAddress ||
        !ethers.isAddress(tokenAddress) ||
        !ethers.isAddress(ownerAddress) ||
        !ethers.isAddress(spenderAddress)
      ) {
        res.status(400).json({
          error: 'Chain ID y direcciones válidas de token, propietario y spender son requeridos.',
        });
        return;
      }
      const network = getNetworkByChainId(Number(chainId));
      if (!network) {
        res.status(404).json({ error: 'Red no encontrada.' });
        return;
      }
      if (isSolanaNetwork(network)) {
        res.status(400).json({ error: 'Allowance ERC-20 solo aplica a redes EVM.' });
        return;
      }
      const tokenAddr = ethers.getAddress(tokenAddress);
      const ownerAddr = ethers.getAddress(ownerAddress);
      const spenderAddr = ethers.getAddress(spenderAddress);
      const erc20Abi = [
        'function allowance(address owner, address spender) view returns (uint256)',
        'function balanceOf(address owner) view returns (uint256)',
      ];
      const [allowanceRaw, balanceRaw] = await withRpcFallback(
        network.chainId,
        network.rpcUrl,
        async (provider) => {
          const contract = new ethers.Contract(tokenAddr, erc20Abi, provider);
          const [allow, bal] = await Promise.all([
            contract.allowance(ownerAddr, spenderAddr) as Promise<bigint>,
            contract.balanceOf(ownerAddr).catch(() => 0n) as Promise<bigint>,
          ]);
          return [allow.toString(), bal.toString()] as const;
        },
        'rpc-token-allowance',
        8000
      );
      res.json({
        chainId: network.chainId,
        tokenAddress: tokenAddr,
        ownerAddress: ownerAddr,
        spenderAddress: spenderAddr,
        allowanceRaw,
        balanceRaw,
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo consultar la aprobación (allowance) del token ERC-20.',
      });
    }
  });

  // Resilient server-side eth_call diagnostic so Exchange orders can surface exact Solidity/ERC-20 revert reasons
  app.post('/api/rpc/call-diagnostic', async (req, res) => {
    try {
      const { chainId, from, to, data, value } = req.body as {
        chainId?: number;
        from?: string;
        to?: string;
        data?: string;
        value?: string;
      };
      if (
        !chainId ||
        !to ||
        !data ||
        !ethers.isAddress(to) ||
        !/^0x[0-9a-fA-F]*$/.test(data)
      ) {
        res.status(400).json({ error: 'Parámetros de simulación inválidos.' });
        return;
      }
      const network = getNetworkByChainId(Number(chainId));
      if (!network || isSolanaNetwork(network)) {
        res.status(404).json({ error: 'Red EVM no encontrada.' });
        return;
      }
      const txReq: ethers.TransactionRequest = {
        to: ethers.getAddress(to),
        data,
      };
      if (from && ethers.isAddress(from)) {
        txReq.from = ethers.getAddress(from);
      }
      if (value && /^\d+$/.test(String(value)) && BigInt(value) > 0n) {
        txReq.value = BigInt(value);
      }

      try {
        const resultHex = await withRpcFallback(
          network.chainId,
          network.rpcUrl,
          (provider) => provider.call(txReq),
          'rpc-call-diagnostic',
          9000
        );
        res.json({ ok: true, result: resultHex });
      } catch (callErr) {
        const errObj = callErr as Record<string, unknown>;
        const nestedInfo = errObj?.info as Record<string, unknown> | undefined;
        const nestedInfoErr = nestedInfo?.error as Record<string, unknown> | undefined;
        const rawData =
          (typeof errObj?.data === 'string' && errObj.data) ||
          (typeof nestedInfoErr?.data === 'string' && nestedInfoErr.data) ||
          '';

        let decodedReason = '';
        if (typeof errObj?.reason === 'string' && errObj.reason.trim()) {
          decodedReason = errObj.reason.trim();
        } else if (rawData.startsWith('0x08c379a0') && rawData.length >= 138) {
          try {
            const [r] = ethers.AbiCoder.defaultAbiCoder().decode(
              ['string'],
              '0x' + rawData.slice(10)
            );
            if (typeof r === 'string') decodedReason = r.trim();
          } catch {
            // ignore
          }
        } else if (rawData.startsWith('0x4e487b71') && rawData.length >= 74) {
          try {
            const [code] = ethers.AbiCoder.defaultAbiCoder().decode(
              ['uint256'],
              '0x' + rawData.slice(10)
            );
            decodedReason = `Panic(0x${BigInt(code).toString(16)})`;
          } catch {
            // ignore
          }
        }

        const fallbackMsg =
          decodedReason ||
          (typeof nestedInfoErr?.message === 'string' ? nestedInfoErr.message : '') ||
          (typeof errObj?.shortMessage === 'string' ? errObj.shortMessage : '') ||
          (callErr instanceof Error ? callErr.message : String(callErr));

        res.json({
          ok: false,
          reason: fallbackMsg,
          rawData: rawData || undefined,
        });
      }
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error ejecutando diagnóstico de llamada EVM.',
      });
    }
  });

  // Resilient on-chain transaction receipt lookup (avoids client-side MetaMask pruned RPC 403 errors)
  app.post('/api/rpc/tx-receipt', async (req, res) => {
    try {
      const { chainId, txHash } = req.body as { chainId?: number; txHash?: string };
      if (!chainId || !txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
        res.status(400).json({ error: 'Chain ID y hash de transacción válidos requeridos.' });
        return;
      }
      const network = getNetworkByChainId(Number(chainId));
      if (!network) {
        res.status(404).json({ error: 'Red no encontrada.' });
        return;
      }
      const receipt = await withRpcFallback(
        network.chainId,
        network.rpcUrl,
        (provider) => provider.getTransactionReceipt(txHash),
        'rpc-tx-receipt',
        8000
      );
      if (!receipt) {
        res.json({ confirmed: false, status: null, blockNumber: null, hash: txHash, logs: [] });
        return;
      }
      res.json({
        confirmed: true,
        status: receipt.status,
        blockNumber: receipt.blockNumber,
        hash: receipt.hash,
        logs: receipt.logs.map((l) => ({
          address: l.address,
          topics: [...l.topics],
          data: l.data,
        })),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo consultar el recibo de la transacción.',
      });
    }
  });

  app.post('/api/rpc/test', async (req, res) => {
    try {
      const { rpcUrl } = req.body as { rpcUrl?: string };
      if (!rpcUrl || !/^https?:\/\//i.test(rpcUrl.trim())) {
        res.status(400).json({ error: 'La URL RPC debe iniciar con http:// o https://' });
        return;
      }
      const started = Date.now();
      try {
        const provider = new ethers.JsonRpcProvider(rpcUrl.trim());
        const [network, blockNumber] = await withTimeout(
          Promise.all([provider.getNetwork(), provider.getBlockNumber()]),
          8000,
          'RPC probe'
        );
        res.json({
          ok: true,
          chainId: Number(network.chainId),
          blockNumber,
          latencyMs: Date.now() - started,
        });
        return;
      } catch {
        // Fallback probe for Solana JSON-RPC endpoints
        const sol = await getSolanaSlotAndFee(rpcUrl.trim());
        res.json({
          ok: true,
          chainId: 101,
          blockNumber: sol.slot,
          latencyMs: Date.now() - started,
        });
      }
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Fallo al conectar con el nodo RPC.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 4. REAL SOLIDITY COMPILER (solc) & SECURITY AUDIT ENGINE
   * ------------------------------------------------------------------------ */
  app.post('/api/solidity/compile', (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        source?: string;
        optimizerEnabled?: boolean;
        optimizerRuns?: number;
        compilerProfile?: '0.8.20-modern' | '0.5.17-byzantium';
        evmVersion?: string;
      }>(req.body, false);

      if (!data?.source || typeof data.source !== 'string') {
        res.status(400).json({ error: 'Debes proporcionar código fuente Solidity.' });
        return;
      }
      const compiled = compileSolidity(
        data.source,
        data.optimizerEnabled ?? true,
        data.optimizerRuns ?? 200,
        {
          compilerProfile: data.compilerProfile,
          evmVersion: data.evmVersion,
        }
      );
      res.json(compiled);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error al compilar Solidity.',
      });
    }
  });

  app.post('/api/audit/source', (req, res) => {
    try {
      const { source, label } = req.body as { source?: string; label?: string };
      if (!source || typeof source !== 'string') {
        res.status(400).json({ error: 'Se requiere código fuente Solidity para auditar.' });
        return;
      }
      res.json(auditSoliditySource(source, label || 'Auditoría de Código'));
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error ejecutando la auditoría estática.',
      });
    }
  });

  app.post('/api/audit/address', async (req, res) => {
    try {
      const { chainId, address } = req.body as { chainId?: number; address?: string };
      if (!chainId || !address) {
        res.status(400).json({ error: 'Red y dirección de contrato requeridas.' });
        return;
      }
      const network = getNetworkByChainId(Number(chainId));
      if (!network) {
        res.status(404).json({ error: 'Red no configurada en la plataforma.' });
        return;
      }
      const report = await withTimeout(
        auditDeployedContractOnChain(network.rpcUrl, network.chainId, address),
        12000,
        'Auditoría On-Chain'
      );
      res.json(report);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error auditando la dirección on-chain.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 5. ENCRYPTED TRANSACTION & DEPLOYED ASSETS LEDGER
   * ------------------------------------------------------------------------ */
  app.get('/api/ledger/:address', (req, res) => {
    const { address } = req.params;
    if (!ethers.isAddress(address) && !isValidSolanaAddress(address)) {
      res.status(400).json({ error: 'Dirección de billetera inválida.' });
      return;
    }
    res.json({ records: getLedgerByWallet(address) });
  });

  app.post('/api/ledger', (req, res) => {
    try {
      const { data, digest } = parseEncryptedOrPlainBody<
        Omit<LedgerRecord, 'id' | 'createdAt' | 'encryptionDigest' | 'encryptionAlgorithm'>
      >(req.body, true);

      if (
        !data.walletAddress ||
        (!ethers.isAddress(data.walletAddress) && !isValidSolanaAddress(data.walletAddress)) ||
        !data.txHash
      ) {
        res.status(400).json({ error: 'Registro de transacción incompleto.' });
        return;
      }

      const saved = appendLedgerRecord({
        ...data,
        encryptionDigest: digest,
        encryptionAlgorithm: 'AES-256-GCM',
      });
      res.json({ record: saved });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error guardando registro cifrado.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 6. SINGLE ADMIN ENCRYPTED PORTAL & PERSISTENT LOCAL JSON NETWORK MANAGER
   * ------------------------------------------------------------------------ */
  app.get('/api/admin/status', (_req, res) => {
    res.json(getAdminVaultStatus());
  });

  app.post('/api/admin/setup', (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{ password?: string }>(req.body, true);
      const created = initializeSingleAdmin(data.password || '');
      const session = issueAdminSessionToken();
      res.json({
        ok: true,
        ...created,
        token: session.token,
        expiresAt: session.expiresAt,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error inicializando el administrador único.',
      });
    }
  });

  app.post('/api/admin/login', (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{ password?: string }>(req.body, true);
      const valid = verifySingleAdminPassword(data.password || '');
      if (!valid) {
        res.status(401).json({ error: 'Clave maestra incorrecta.' });
        return;
      }
      const session = issueAdminSessionToken();
      res.json({
        ok: true,
        token: session.token,
        expiresAt: session.expiresAt,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error de autenticación.';
      res.status(msg.includes('TAMPER_DETECTED') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/admin/change-password', requireAdminAuth, (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        currentPassword?: string;
        newPassword?: string;
      }>(req.body, true);
      const result = rotateAdminPassword(data.currentPassword || '', data.newPassword || '');
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo actualizar la clave maestra.',
      });
    }
  });

  app.get('/api/admin/networks', requireAdminAuth, (_req, res) => {
    const result = readNetworksFileWithIntegrity();
    res.json(result);
  });

  app.post('/api/admin/networks', requireAdminAuth, (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<Omit<EvmNetwork, 'updatedAt'>>(req.body, true);
      if (!data.name || !data.chainId || !data.rpcUrl || !data.nativeCurrency?.symbol) {
        res.status(400).json({ error: 'Nombre, Chain ID, URL RPC y símbolo nativo son obligatorios.' });
        return;
      }
      if (data.bridgeVaultAddress && !ethers.isAddress(data.bridgeVaultAddress)) {
        res.status(400).json({ error: 'La dirección del contrato de bóveda/puente no es una dirección EVM válida.' });
        return;
      }
      const networks = upsertNetwork(data);
      res.json({ ok: true, networks });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error guardando la red en networks.json.',
      });
    }
  });

  app.delete('/api/admin/networks/:id', requireAdminAuth, (req, res) => {
    try {
      const networks = deleteNetworkById(req.params.id);
      res.json({ ok: true, networks });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error eliminando la red.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 6A. ENCRYPTED ADDITIONAL CREATION FEES (TOKENS & SMART CONTRACTS)
   *     Stored encrypted at rest (AES-256-GCM + HMAC-SHA256) in
   *     data/creation-fees.vault.json. Default: 0 (no additional fee).
   * ------------------------------------------------------------------------ */
  app.get('/api/creation-fees', (_req, res) => {
    try {
      const result = getAllEffectiveCreationFees();
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo leer la configuración cifrada de comisiones de creación.',
      });
    }
  });

  app.get('/api/admin/creation-fees', requireAdminAuth, (_req, res) => {
    try {
      const { config, integrityValid, existsOnDisk } = readCreationFeesConfigWithIntegrity();
      const { fees } = getAllEffectiveCreationFees();
      res.json({
        config,
        fees,
        integrityValid,
        existsOnDisk,
        encryption: 'AES-256-GCM + HMAC-SHA256',
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo leer la bóveda cifrada de comisiones de creación.',
      });
    }
  });

  app.post('/api/admin/creation-fees', requireAdminAuth, (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<Omit<CreationFeesConfig, 'updatedAt'>>(
        req.body,
        true
      );
      const savedConfig = saveCreationFeesConfig(data);
      const { fees } = getAllEffectiveCreationFees();
      res.json({
        ok: true,
        config: savedConfig,
        fees,
        integrityValid: true,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Error guardando la configuración cifrada de comisiones adicionales.',
      });
    }
  });

  app.post('/api/creation-fees/verify-payment', async (req, res) => {
    try {
      const { chainId, kind, txHash, payerAddress } = req.body as {
        chainId?: number;
        kind?: 'token' | 'contract';
        txHash?: string;
        payerAddress?: string;
      };
      const cid = Number(chainId);
      if (!Number.isFinite(cid) || cid <= 0) {
        res.status(400).json({ error: 'Chain ID inválido para verificación de comisión.' });
        return;
      }
      if (kind !== 'token' && kind !== 'contract') {
        res.status(400).json({ error: 'Tipo de creación inválido (debe ser token o contract).' });
        return;
      }

      const fee = getEffectiveCreationFeeForChain(cid);
      const net = getNetworkByChainId(cid);
      if (!fee || !net) {
        res.status(404).json({ error: 'Red no encontrada en el registro de comisiones.' });
        return;
      }

      const requiredFeeStr = kind === 'token' ? fee.tokenCreationFee : fee.contractCreationFee;
      const requiredFeeWei = ethers.parseUnits(requiredFeeStr || '0', fee.nativeDecimals);

      if (requiredFeeWei === 0n) {
        res.json({
          ok: true,
          verified: true,
          feeRequired: false,
          paidFormatted: '0',
          symbol: fee.nativeSymbol,
          recipient: '',
        });
        return;
      }

      if (!fee.feeRecipientAddress || !ethers.isAddress(fee.feeRecipientAddress)) {
        res.status(400).json({
          error: `Hay una comisión configurada en ${net.name} pero falta una dirección receptora EVM válida en el panel Admin.`,
        });
        return;
      }

      const cleanTxHash = (txHash || '').trim();
      if (!/^0x[0-9a-fA-F]{64}$/.test(cleanTxHash)) {
        res.status(400).json({
          error: `Debes pagar primero la comisión adicional de ${requiredFeeStr} ${fee.nativeSymbol} y enviar un hash de transacción válido.`,
        });
        return;
      }

      if (isCreationFeePaymentTxProcessed(cleanTxHash)) {
        res.status(400).json({
          error: 'Esta transacción de pago de comisión adicional ya fue utilizada previamente.',
        });
        return;
      }

      const { receipt, tx } = await fetchConfirmedTxAndReceipt(
        net.chainId,
        net.rpcUrl,
        cleanTxHash,
        28000
      );
      if (!receipt || !tx) {
        res.status(400).json({
          error: `No se pudo confirmar on-chain la transacción de comisión (${cleanTxHash}) en ${net.name}. Espera unos segundos e intenta de nuevo.`,
        });
        return;
      }
      if (receipt.status !== 1) {
        res.status(400).json({
          error: 'La transacción de pago de la comisión adicional fue revertida on-chain.',
        });
        return;
      }
      if (!tx.to || tx.to.toLowerCase() !== fee.feeRecipientAddress.toLowerCase()) {
        res.status(400).json({
          error: `El destinatario del pago (${tx.to || 'ninguno'}) no coincide con la dirección configurada por el administrador (${fee.feeRecipientAddress}).`,
        });
        return;
      }
      if (payerAddress && ethers.isAddress(payerAddress) && tx.from) {
        if (tx.from.toLowerCase() !== payerAddress.toLowerCase()) {
          res.status(400).json({
            error: 'La dirección remitente del pago de comisión no coincide con tu billetera conectada.',
          });
          return;
        }
      }
      if (tx.value < requiredFeeWei) {
        res.status(400).json({
          error: `Monto insuficiente en el pago de comisión: enviado ${ethers.formatUnits(tx.value, fee.nativeDecimals)} ${fee.nativeSymbol}, requerido ${requiredFeeStr} ${fee.nativeSymbol}.`,
        });
        return;
      }

      markCreationFeePaymentTxProcessed(cleanTxHash);

      res.json({
        ok: true,
        verified: true,
        feeRequired: true,
        txHash: cleanTxHash,
        paidFormatted: ethers.formatUnits(tx.value, fee.nativeDecimals),
        symbol: fee.nativeSymbol,
        recipient: fee.feeRecipientAddress,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo verificar el pago de la comisión adicional on-chain.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 6B. INTERNAL CUSTODY LOCK WALLET & BRIDGE LOCK/RELEASE ENDPOINTS
   *     (Private key is sealed in custody.vault.json and NEVER accessible)
   * ------------------------------------------------------------------------ */
  const ERC20_TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');
  const UNWRAP_TOPIC = ethers.id('UnwrapRequested(address,uint256,address,uint256)');
  const ERC20_BALANCE_ABI = [
    'function balanceOf(address owner) view returns (uint256)',
    'function transfer(address to, uint256 amount) returns (bool)',
  ];
  const WRAPPED_BRIDGE_WRITE_ABI = [
    'function balanceOf(address owner) view returns (uint256)',
    'function transfer(address to, uint256 amount) returns (bool)',
    'function mintWrapped(address recipient, uint256 amount, bytes32 originLockTxHash) external',
    'function originChainId() view returns (uint256)',
    'function originTokenAddress() view returns (address)',
    'function isWrappedBridgeToken() view returns (bool)',
    'function bridgeCustodian() view returns (address)',
  ];

  function scaleAmountBetweenDecimals(
    amountRaw: bigint,
    fromDecimals: number,
    toDecimals: number
  ): bigint {
    const f = Number(fromDecimals) || 18;
    const t = Number(toDecimals) || 18;
    if (f === t || amountRaw <= 0n) return amountRaw;
    if (t > f) {
      return amountRaw * 10n ** BigInt(t - f);
    }
    return amountRaw / 10n ** BigInt(f - t);
  }

  async function detectIsWrappedOnChain(
    rpcUrl: string,
    chainId: number,
    tokenAddress: string
  ): Promise<boolean> {
    if (!ethers.isAddress(tokenAddress)) return false;
    const checksum = ethers.getAddress(tokenAddress);
    if (
      findWrappedMappingByWrappedContract(chainId, checksum, {
        onlySyntheticWrapped: true,
      })
    ) {
      return true;
    }
    const { code, provider } = await withRpcFallback(
      chainId,
      rpcUrl,
      async (p) => ({ code: await p.getCode(checksum), provider: p }),
      'wrapped-code',
      7000
    );
    if (code === '0x' || code.length <= 2) return false;
    const lowerCode = code.toLowerCase();
    const hasBridgeWrappedSelectors =
      lowerCode.includes('6d6d3571') &&
      lowerCode.includes('0ac7f561') &&
      lowerCode.includes('4074294a') &&
      lowerCode.includes('7d8d3ce6');
    if (!hasBridgeWrappedSelectors) {
      return false;
    }

    const probe = new ethers.Contract(checksum, WRAPPED_BRIDGE_WRITE_ABI, provider);
    const [flag, oChain, custodian] = await withTimeout(
      Promise.all([
        probe.isWrappedBridgeToken().catch(() => undefined),
        probe.originChainId().catch(() => undefined),
        probe.bridgeCustodian().catch(() => undefined),
      ]),
      5000,
      'wrapped-check'
    );
    const validOriginChain = typeof oChain === 'bigint' && oChain > 0n;
    const validCustodian =
      typeof custodian === 'string' &&
      ethers.isAddress(custodian) &&
      custodian !== ethers.ZeroAddress;

    return flag === true && validOriginChain && validCustodian;
  }

  app.get('/api/bridge/custody-info', async (_req, res) => {
    const info = getInternalCustodyPublicInfo();
    if (!info.integrityValid || !info.address) {
      res.status(500).json({ error: 'Bóveda interna de custodia no disponible o integridad alterada.' });
      return;
    }
    const solanaInfo = getInternalSolanaCustodyPublicInfo();
    const lockedAssets = getAllLockedAssets();
    // Public bridge only exposes Admin-enabled wrapped tokens
    const wrappedMappings = getAllWrappedMappings().filter((m) => m.enabledForBridge !== false);

    // Build a map of reserves from locked-assets.vault.json + every asset referenced in wrappedMappings
    const reserveMap = new Map<
      string,
      {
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
    >();

    for (const a of lockedAssets) {
      const k = `${a.chainId}:${a.tokenAddress.toLowerCase()}`;
      reserveMap.set(k, {
        key: a.key,
        chainId: a.chainId,
        chainName: a.chainName,
        assetKind: a.assetKind,
        tokenAddress: a.tokenAddress,
        symbol: a.symbol,
        name: a.name,
        decimals: a.decimals,
        availableLockedRaw: a.availableLockedRaw,
        availableLockedFormatted: a.availableLockedFormatted,
      });
    }

    for (const m of wrappedMappings) {
      const originKey = `${m.originChainId}:${m.originTokenAddress.toLowerCase()}`;
      if (!reserveMap.has(originKey)) {
        reserveMap.set(originKey, {
          key: originKey,
          chainId: m.originChainId,
          chainName: m.originChainName,
          assetKind: m.originAssetKind,
          tokenAddress: m.originTokenAddress,
          symbol: m.originSymbol,
          name: m.originName,
          decimals: m.originDecimals,
          availableLockedRaw: '0',
          availableLockedFormatted: '0.0',
        });
      }
      const wrappedKey = `${m.wrappedChainId}:${m.wrappedContractAddress.toLowerCase()}`;
      if (!reserveMap.has(wrappedKey)) {
        reserveMap.set(wrappedKey, {
          key: wrappedKey,
          chainId: m.wrappedChainId,
          chainName: m.wrappedChainName,
          assetKind: 'erc20',
          tokenAddress: m.wrappedContractAddress,
          symbol: m.wrappedSymbol,
          name: m.wrappedName,
          decimals: m.wrappedDecimals ?? m.originDecimals,
          availableLockedRaw: '0',
          availableLockedFormatted: '0.0',
        });
      }
    }

    // Refresh live on-chain custody balances (best-effort with fast timeout) so linked existing tokens
    // and direct custody deposits are immediately reflected in BridgePanel
    const { networks } = readNetworksFileWithIntegrity();
    const reserveEntries = Array.from(reserveMap.values());
    await Promise.all(
      reserveEntries.map(async (entry) => {
        const net = networks.find((n) => n.chainId === entry.chainId);
        if (!net) return;
        try {
          if (isSolanaNetwork(net)) {
            if (!solanaInfo.address) return;
            if (entry.assetKind === 'native') {
              const bal = await withTimeout(
                getSolanaBalanceAndSlot(net.rpcUrl, solanaInfo.address),
                4000,
                'sol-custody-bal'
              );
              entry.availableLockedRaw = bal.lamports.toString();
              entry.availableLockedFormatted = bal.balanceFormatted;
            } else if (isValidSolanaAddress(entry.tokenAddress)) {
              const spl = await withTimeout(
                getSolanaSplTokenInfo(net.rpcUrl, entry.tokenAddress, solanaInfo.address),
                4000,
                'sol-custody-spl'
              );
              entry.availableLockedRaw = spl.userBalanceRaw;
              entry.availableLockedFormatted = spl.userBalanceFormatted;
            }
          } else if (ethers.isAddress(info.address)) {
            if (entry.assetKind === 'native') {
              const liveBal = await withRpcFallback(
                net.chainId,
                net.rpcUrl,
                (p) => p.getBalance(info.address),
                'custody-native-probe',
                4000
              );
              entry.availableLockedRaw = liveBal.toString();
              entry.availableLockedFormatted = ethers.formatUnits(liveBal, entry.decimals);
            } else if (ethers.isAddress(entry.tokenAddress)) {
              const liveBal = await withRpcFallback(
                net.chainId,
                net.rpcUrl,
                (p) =>
                  new ethers.Contract(entry.tokenAddress, ERC20_BALANCE_ABI, p).balanceOf(
                    info.address
                  ) as Promise<bigint>,
                'custody-erc20-probe',
                4000
              );
              entry.availableLockedRaw = liveBal.toString();
              entry.availableLockedFormatted = ethers.formatUnits(liveBal, entry.decimals);
            }
          }
        } catch {
          // Keep existing stored reserve value if RPC times out
        }
      })
    );

    res.json({
      custodyAddress: info.address,
      solanaCustodyAddress: solanaInfo.integrityValid ? solanaInfo.address : '',
      sealed: true,
      wrappedMappings,
      lockedReserves: reserveEntries,
    });
  });

  // Admin-only Wrapped Tokens Registry & Creation
  app.get('/api/admin/wrapped-tokens', requireAdminAuth, (_req, res) => {
    res.json({ wrappedMappings: getAllWrappedMappings() });
  });

  app.post('/api/admin/wrapped-tokens', requireAdminAuth, async (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        originChainId: number;
        originAssetKind: 'native' | 'erc20';
        originTokenAddress: string;
        originSymbol: string;
        originName: string;
        originDecimals: number;
        wrappedChainId: number;
        wrappedContractAddress: string;
        wrappedSymbol: string;
        wrappedName: string;
        wrappedDecimals?: number;
        isLinkedExistingPair?: boolean;
        logoUri?: string;
        enabledForBridge?: boolean;
      }>(req.body, true);

      const originNet = getNetworkByChainId(Number(data.originChainId));
      const wrappedNet = getNetworkByChainId(Number(data.wrappedChainId));
      if (!originNet || !wrappedNet) {
        res.status(404).json({ error: 'Red de origen o destino no encontrada.' });
        return;
      }

      if (
        !data.isLinkedExistingPair &&
        data.originAssetKind === 'erc20' &&
        data.originTokenAddress &&
        (await detectIsWrappedOnChain(originNet.rpcUrl, originNet.chainId, data.originTokenAddress))
      ) {
        res.status(400).json({
          error:
            'Operación bloqueada: no se permite crear un token Wrapped a partir de otro token Wrapped ya existente.',
        });
        return;
      }

      const saved = registerWrappedTokenMapping({
        originChainId: originNet.chainId,
        originChainName: originNet.name,
        originAssetKind: data.originAssetKind,
        originTokenAddress:
          data.originAssetKind === 'native' ? 'NATIVE' : data.originTokenAddress,
        originSymbol: data.originSymbol,
        originName: data.originName,
        originDecimals: Number(data.originDecimals) || 18,
        wrappedChainId: wrappedNet.chainId,
        wrappedChainName: wrappedNet.name,
        wrappedContractAddress: data.wrappedContractAddress,
        wrappedSymbol: data.wrappedSymbol,
        wrappedName: data.wrappedName,
        wrappedDecimals:
          data.wrappedDecimals !== undefined
            ? Number(data.wrappedDecimals)
            : Number(data.originDecimals) || 18,
        isLinkedExistingPair: Boolean(data.isLinkedExistingPair),
        logoUri: (data.logoUri || '').trim(),
        enabledForBridge: data.enabledForBridge !== false,
      });

      res.json({ ok: true, mapping: saved, wrappedMappings: getAllWrappedMappings() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error registrando el par Wrapped.',
      });
    }
  });

  // Admin-only: Configure Bridge Between Two Existing Tokens (or Native Currency + Existing Token) Across Different Networks
  app.post('/api/admin/link-existing-tokens', requireAdminAuth, async (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        chainAId: number;
        assetAKind: 'native' | 'erc20';
        tokenAAddress?: string;
        tokenASymbol?: string;
        tokenAName?: string;
        chainBId: number;
        assetBKind: 'native' | 'erc20';
        tokenBAddress?: string;
        tokenBSymbol?: string;
        tokenBName?: string;
        logoUri?: string;
        enabledForBridge?: boolean;
      }>(req.body, true);

      const netA = getNetworkByChainId(Number(data.chainAId));
      const netB = getNetworkByChainId(Number(data.chainBId));
      if (!netA || !netB) {
        res.status(404).json({ error: 'Una de las redes seleccionadas no existe en la configuración.' });
        return;
      }
      if (netA.chainId === netB.chainId) {
        res.status(400).json({ error: 'Debes seleccionar dos redes o cadenas diferentes para vincular el puente.' });
        return;
      }
      if (data.assetAKind === 'native' && data.assetBKind === 'native') {
        res.status(400).json({
          error:
            'Al menos uno de los dos lados debe ser un contrato de token existente (dos tokens existentes, o la moneda nativa de una red con un token existente de otra red).',
        });
        return;
      }

      // Normalize so that if Side B is 'native' and Side A is 'erc20', Side B becomes 'origin' (native)
      // and Side A becomes 'wrapped' (erc20). Because BridgePanel routes are bidirectional
      // (origin_to_wrapped AND wrapped_to_origin), both directions work seamlessly.
      const swapSides = data.assetAKind === 'erc20' && data.assetBKind === 'native';
      const originNet = swapSides ? netB : netA;
      const originKind: 'native' | 'erc20' = swapSides ? data.assetBKind : data.assetAKind;
      const rawOriginTokenAddr = (swapSides ? data.tokenBAddress : data.tokenAAddress) || '';
      const rawOriginCustomSym = (swapSides ? data.tokenBSymbol : data.tokenASymbol) || '';
      const rawOriginCustomName = (swapSides ? data.tokenBName : data.tokenAName) || '';

      const destNet = swapSides ? netA : netB;
      const rawDestTokenAddr = (swapSides ? data.tokenAAddress : data.tokenBAddress) || '';
      const rawDestCustomSym = (swapSides ? data.tokenASymbol : data.tokenBSymbol) || '';
      const rawDestCustomName = (swapSides ? data.tokenAName : data.tokenBName) || '';

      const resolveOnChainTokenMetadata = async (
        net: EvmNetwork,
        rawAddr: string,
        fallbackSymbol?: string,
        fallbackName?: string
      ): Promise<{ address: string; symbol: string; name: string; decimals: number }> => {
        const clean = rawAddr.trim();
        if (!clean) {
          throw new Error(`Ingresa la dirección del contrato del token existente en ${net.name}.`);
        }
        if (isSolanaNetwork(net)) {
          if (!isValidSolanaAddress(clean)) {
            throw new Error(`La dirección Mint SPL "${clean}" en ${net.name} no es una dirección Base58 válida.`);
          }
          const spl = await getSolanaSplTokenInfo(net.rpcUrl, clean);
          return {
            address: spl.address,
            symbol: fallbackSymbol?.trim() || 'SPL',
            name: fallbackName?.trim() || `Token SPL (${spl.address.slice(0, 6)}...)`,
            decimals: spl.decimals,
          };
        }

        if (!ethers.isAddress(clean)) {
          throw new Error(`La dirección "${clean}" en ${net.name} no es una dirección de contrato EVM válida (0x...).`);
        }
        const checksum = ethers.getAddress(clean);
        const { code, provider } = await withRpcFallback(
          net.chainId,
          net.rpcUrl,
          async (p) => ({ code: await p.getCode(checksum), provider: p }),
          'link-existing-code',
          8000
        );
        if (code === '0x' || code.length <= 2) {
          throw new Error(
            `No existe un contrato desplegado en la dirección ${checksum} dentro de la red ${net.name}.`
          );
        }
        const contract = new ethers.Contract(checksum, ERC20_ABI, provider);
        const [nm, sym, dec] = await withTimeout(
          Promise.all([
            contract.name().catch(() => fallbackName?.trim() || 'Token ERC-20'),
            contract.symbol().catch(() => fallbackSymbol?.trim() || 'ERC20'),
            contract.decimals().catch(() => 18),
          ]),
          7000,
          'link-existing-meta'
        );
        return {
          address: checksum,
          symbol: String(sym || fallbackSymbol?.trim() || 'ERC20'),
          name: String(nm || fallbackName?.trim() || 'Token ERC-20'),
          decimals: Number(dec ?? 18),
        };
      };

      let originTokenAddress = 'NATIVE';
      let originSymbol = originNet.nativeCurrency.symbol;
      let originName = originNet.nativeCurrency.name;
      let originDecimals = originNet.nativeCurrency.decimals;

      if (originKind === 'erc20') {
        const metaA = await resolveOnChainTokenMetadata(
          originNet,
          rawOriginTokenAddr,
          rawOriginCustomSym,
          rawOriginCustomName
        );
        originTokenAddress = metaA.address;
        originSymbol = metaA.symbol;
        originName = metaA.name;
        originDecimals = metaA.decimals;
      }

      const metaB = await resolveOnChainTokenMetadata(
        destNet,
        rawDestTokenAddr,
        rawDestCustomSym,
        rawDestCustomName
      );

      const saved = registerWrappedTokenMapping({
        originChainId: originNet.chainId,
        originChainName: originNet.name,
        originAssetKind: originKind,
        originTokenAddress,
        originSymbol,
        originName,
        originDecimals,
        wrappedChainId: destNet.chainId,
        wrappedChainName: destNet.name,
        wrappedContractAddress: metaB.address,
        wrappedSymbol: metaB.symbol,
        wrappedName: metaB.name,
        wrappedDecimals: metaB.decimals,
        isLinkedExistingPair: true,
        logoUri: (data.logoUri || '').trim(),
        enabledForBridge: data.enabledForBridge !== false,
      });

      res.json({
        ok: true,
        mapping: saved,
        wrappedMappings: getAllWrappedMappings(),
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo vincular el puente entre los tokens/activos existentes.',
      });
    }
  });

  app.patch('/api/admin/wrapped-tokens/:id', requireAdminAuth, (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        enabledForBridge?: boolean;
        logoUri?: string;
      }>(req.body, true);
      const wrappedMappings = updateWrappedTokenMapping(req.params.id, data);
      res.json({ ok: true, wrappedMappings });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error actualizando el token Wrapped.',
      });
    }
  });

  app.delete('/api/admin/wrapped-tokens/:id', requireAdminAuth, (req, res) => {
    try {
      const wrappedMappings = deleteWrappedTokenMapping(req.params.id);
      res.json({ ok: true, wrappedMappings });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error eliminando el token del puente.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 6B-1B. TOKEN FACTORY LIMIT & CREATED TOKENS REGISTRY ENDPOINTS
   * ------------------------------------------------------------------------ */
  app.get('/api/token-factory/status', (_req, res) => {
    const state = getTokenFactoryState();
    res.json(state);
  });

  app.post('/api/token-factory/can-create', (_req, res) => {
    const { settings } = getTokenFactoryState();
    if (settings.limitReached) {
      res.status(403).json({
        allowed: false,
        settings,
        error: `Se alcanzó el límite total de creación de tokens en la plataforma (${settings.createdCount}/${settings.maxTokensLimit}).`,
      });
      return;
    }
    res.json({ allowed: true, settings });
  });

  app.post('/api/token-factory/tokens', (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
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
      }>(req.body, false);
      const result = registerCreatedPlatformToken(data);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo registrar el token en la Fábrica de Tokens.',
      });
    }
  });

  app.get('/api/admin/token-factory-settings', requireAdminAuth, (_req, res) => {
    const { settings } = getTokenFactoryState();
    res.json({ settings });
  });

  app.patch('/api/admin/token-factory-settings', requireAdminAuth, (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{ maxTokensLimit?: number }>(req.body, true);
      if (typeof data?.maxTokensLimit !== 'number') {
        res.status(400).json({ error: 'Debes indicar un límite numérico válido de tokens.' });
        return;
      }
      const settings = saveTokenFactoryLimit(data.maxTokensLimit);
      res.json({ ok: true, settings });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo actualizar el límite total de tokens.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 6B-2. ENCRYPTED BRIDGE TRANSFER FEE CONFIG & WRAPPED PRE-CHECK ENDPOINTS
   * ------------------------------------------------------------------------ */
  app.get('/api/bridge/transfer-fee-config', (_req, res) => {
    const { config, integrityValid, existsOnDisk } = readBridgeTransferFeeConfigWithIntegrity();
    res.json({
      config,
      integrityValid,
      existsOnDisk,
      encryptionScheme: 'AES-256-GCM + HMAC-SHA256',
    });
  });

  app.get('/api/admin/bridge-transfer-fee', requireAdminAuth, (_req, res) => {
    const { config, integrityValid, existsOnDisk } = readBridgeTransferFeeConfigWithIntegrity();
    res.json({
      config,
      integrityValid,
      existsOnDisk,
      encryptionScheme: 'AES-256-GCM + HMAC-SHA256',
    });
  });

  const handleSaveAdminBridgeTransferFee: express.RequestHandler = (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<Record<string, unknown>>(req.body, true);
      const saved = saveBridgeTransferFeeConfig(data);
      res.json({
        ok: true,
        config: saved,
        integrityValid: true,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Error guardando la configuración cifrada de fee por transferencia entre cadenas.',
      });
    }
  };

  app.post('/api/admin/bridge-transfer-fee', requireAdminAuth, handleSaveAdminBridgeTransferFee);
  app.put('/api/admin/bridge-transfer-fee', requireAdminAuth, handleSaveAdminBridgeTransferFee);

  // Admin Pre-Check on Destination Chain BEFORE charging/locking on Sending Chain
  app.post('/api/admin/precheck-wrapped-destination', requireAdminAuth, async (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        originChainId: number;
        originAssetKind: 'native' | 'erc20';
        originTokenAddress: string;
        originSymbol: string;
        originName: string;
        originDecimals: number;
        wrappedChainId: number;
        existingWrappedAddress?: string;
        deployerAddress?: string;
        targetRecipient: string;
        amountRaw: string;
        compiledBytecode?: string;
        compiledAbi?: Record<string, unknown>[];
      }>(req.body, true);

      const originNet = getNetworkByChainId(Number(data.originChainId));
      const wrappedNet = getNetworkByChainId(Number(data.wrappedChainId));
      if (!originNet || !wrappedNet) {
        res.status(404).json({ error: 'Red de origen o destino no encontrada.' });
        return;
      }
      if (originNet.chainId === wrappedNet.chainId) {
        res.status(400).json({ error: 'La red de origen y destino deben ser distintas.' });
        return;
      }

      const custody = getInternalCustodyPublicInfo();
      const solCustody = getInternalSolanaCustodyPublicInfo();
      if (!custody.integrityValid || !custody.address) {
        res.status(500).json({ error: 'La bóveda interna del puente no está disponible.' });
        return;
      }

      // 1. Check that origin token is NOT already a Wrapped token
      if (
        !isSolanaNetwork(originNet) &&
        data.originAssetKind === 'erc20' &&
        data.originTokenAddress &&
        (await detectIsWrappedOnChain(originNet.rpcUrl, originNet.chainId, data.originTokenAddress))
      ) {
        res.status(400).json({
          error:
            'Pre-validación bloqueada: no se puede crear un Wrapped a partir de otro token Wrapped ya existente. No se realizó ningún cobro en la cadena que envía.',
        });
        return;
      }

      const normalizedOriginToken =
        data.originAssetKind === 'native'
          ? 'NATIVE'
          : normalizeChainAddress(data.originTokenAddress);

      // 2. Check if Wrapped mapping already exists for this pair
      const existingPair = findWrappedMappingByOriginAndDest(
        originNet.chainId,
        normalizedOriginToken,
        wrappedNet.chainId
      );
      const cleanExistingAddr = (data.existingWrappedAddress || '').trim();
      if (existingPair && !cleanExistingAddr) {
        res.status(400).json({
          error: `Pre-validación en ${wrappedNet.name}: el token Wrapped (${existingPair.wrappedSymbol}) para ${data.originSymbol} ya existe en ${wrappedNet.name} (${existingPair.wrappedContractAddress}). No se realizó ningún cobro ni transacción en ${originNet.name}.`,
          existingMapping: existingPair,
        });
        return;
      }

      const parsedAmount = BigInt(data.amountRaw || '0');
      if (parsedAmount <= 0n) {
        res.status(400).json({ error: 'El monto inicial debe ser mayor a cero.' });
        return;
      }

      // 3. Validate receiving chain (Solana OR EVM) before charging sending chain
      if (isSolanaNetwork(wrappedNet)) {
        if (!isValidSolanaAddress(data.targetRecipient)) {
          res.status(400).json({
            error: `Pre-validación en ${wrappedNet.name}: la dirección destinataria no es una dirección Solana Base58 válida. No se cobró nada en ${originNet.name}.`,
          });
          return;
        }
        if (!solCustody.integrityValid || !solCustody.address) {
          res.status(500).json({
            error: 'La bóveda interna de Solana no está disponible.',
          });
          return;
        }
        const solBal = await getSolanaBalanceAndSlot(wrappedNet.rpcUrl, solCustody.address);
        // Creating a new SPL Mint + Metaplex V3 Metadata PDA + ATA requires ~0.0185 SOL rent
        const requiredLamports = 18_500_000n;
        if (solBal.lamports < requiredLamports) {
          res.status(400).json({
            error: `Pre-validación en ${wrappedNet.name}: la wallet de custodia en Solana (${solCustody.address}) tiene ${solBal.balanceFormatted} SOL y necesita al menos 0.0185 SOL para crear el token Wrapped SPL + Metadatos. No se realizó ningún cobro ni transacción en ${originNet.name}.`,
          });
          return;
        }

        res.json({
          ok: true,
          canCreateWrapped: true,
          destinationType: 'solana',
          alreadyExists: Boolean(existingPair),
          message: `Pre-validación exitosa en ${wrappedNet.name}: el token Wrapped SPL puede crearse sin inconvenientes.`,
        });
        return;
      }

      // EVM Destination Chain Pre-Validation
      if (!ethers.isAddress(data.targetRecipient)) {
        res.status(400).json({
          error: `Pre-validación en ${wrappedNet.name}: la dirección destinataria no es una dirección EVM 0x válida. No se cobró nada en ${originNet.name}.`,
        });
        return;
      }
      const checksumRecipient = ethers.getAddress(data.targetRecipient);
      const deployerAddr =
        data.deployerAddress && ethers.isAddress(data.deployerAddress)
          ? ethers.getAddress(data.deployerAddress)
          : checksumRecipient;
      const dummyOriginTxBytes32 = ethers.id(`PRECHECK_${originNet.chainId}_${Date.now()}`);

      if (cleanExistingAddr) {
        if (!ethers.isAddress(cleanExistingAddr)) {
          res.status(400).json({
            error: `Pre-validación en ${wrappedNet.name}: la dirección de contrato Wrapped existente (${cleanExistingAddr}) no es válida. No se cobró nada en ${originNet.name}.`,
          });
          return;
        }
        const checksumWrapped = ethers.getAddress(cleanExistingAddr);
        const { code } = await withRpcFallback(
          wrappedNet.chainId,
          wrappedNet.rpcUrl,
          async (p) => {
            const c = await p.getCode(checksumWrapped);
            return { code: c };
          },
          'precheck-existing-wrapped-code',
          10000
        );
        if (!code || code === '0x' || code.length <= 2) {
          res.status(400).json({
            error: `Pre-validación en ${wrappedNet.name}: no existe ningún contrato desplegado en ${checksumWrapped}. No se realizó ningún cobro en ${originNet.name}.`,
          });
          return;
        }
        // Dry-run simulate mintWrapped on existing contract
        try {
          const iface = new ethers.Interface(WRAPPED_BRIDGE_WRITE_ABI);
          const callData = iface.encodeFunctionData('mintWrapped', [
            checksumRecipient,
            parsedAmount,
            dummyOriginTxBytes32,
          ]);
          await withRpcFallback(
            wrappedNet.chainId,
            wrappedNet.rpcUrl,
            (p) =>
              p.estimateGas({
                from: deployerAddr,
                to: checksumWrapped,
                data: callData,
              }),
            'precheck-existing-mint-sim',
            10000
          );
        } catch (simErr) {
          const msg = simErr instanceof Error ? simErr.message : String(simErr);
          res.status(400).json({
            error: `Pre-validación en ${wrappedNet.name}: el contrato existente ${checksumWrapped} rechazó la simulación de acuñación mintWrapped (${msg.slice(0, 180)}). No se realizó ningún cobro en ${originNet.name}.`,
          });
          return;
        }

        res.json({
          ok: true,
          canCreateWrapped: true,
          destinationType: 'evm',
          alreadyExists: true,
          existingContractAddress: checksumWrapped,
          message: `Pre-validación exitosa en ${wrappedNet.name}: contrato Wrapped existente verificado.`,
        });
        return;
      }

      // Simulating new Wrapped ERC-20 deployment on destination chain BEFORE charging origin chain
      if (!data.compiledBytecode || !data.compiledAbi || !Array.isArray(data.compiledAbi)) {
        res.status(400).json({
          error: `Pre-validación en ${wrappedNet.name}: falta el bytecode o ABI compilado del contrato Wrapped.`,
        });
        return;
      }

      const simResult = await withRpcFallback(
        wrappedNet.chainId,
        wrappedNet.rpcUrl,
        async (p) => {
          const [deployerBal, feeData] = await Promise.all([
            p.getBalance(deployerAddr),
            p.getFeeData(),
          ]);
          const factory = new ethers.ContractFactory(data.compiledAbi!, data.compiledBytecode!);
          const deployTxReq = await factory.getDeployTransaction(
            checksumRecipient,
            parsedAmount,
            dummyOriginTxBytes32,
            custody.address
          );
          const estGas = await p.estimateGas({
            ...deployTxReq,
            from: deployerAddr,
          });
          const gasPrice =
            feeData.maxFeePerGas ?? feeData.gasPrice ?? ethers.parseUnits('2', 'gwei');
          const estimatedDeployCostWei = estGas * (gasPrice > 0n ? gasPrice : 1_000_000_000n);
          return {
            deployerBal,
            estGas,
            estimatedDeployCostWei,
          };
        },
        'precheck-wrapped-deploy-sim',
        14000
      );

      if (simResult.deployerBal < simResult.estimatedDeployCostWei) {
        res.status(400).json({
          error: `Pre-validación en ${wrappedNet.name}: tu billetera (${deployerAddr}) tiene ${ethers.formatUnits(simResult.deployerBal, wrappedNet.nativeCurrency.decimals)} ${wrappedNet.nativeCurrency.symbol} en ${wrappedNet.name}, insuficiente para cubrir el gas estimado de despliegue (~${ethers.formatUnits(simResult.estimatedDeployCostWei, wrappedNet.nativeCurrency.decimals)} ${wrappedNet.nativeCurrency.symbol}). No se cobró nada en ${originNet.name}.`,
        });
        return;
      }

      res.json({
        ok: true,
        canCreateWrapped: true,
        destinationType: 'evm',
        alreadyExists: false,
        estimatedDeployGas: simResult.estGas.toString(),
        estimatedDeployCostFormatted: ethers.formatUnits(
          simResult.estimatedDeployCostWei,
          wrappedNet.nativeCurrency.decimals
        ),
        nativeSymbol: wrappedNet.nativeCurrency.symbol,
        message: `Pre-validación exitosa en ${wrappedNet.name}: el contrato Wrapped es 100% compatible y desplegable.`,
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      res.status(400).json({
        error: `Pre-validación en la cadena receptora falló antes de cobrar en la cadena emisora: ${rawMsg.slice(0, 240)}`,
      });
    }
  });

  // Single-Admin authenticated endpoint to inspect the private key of the unique fixed custody wallet
  app.post('/api/admin/custody-private-key', requireAdminAuth, (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{ password?: string }>(req.body, true);
      if (!data.password) {
        res.status(400).json({ error: 'Debes confirmar tu clave maestra de administrador.' });
        return;
      }
      const valid = verifySingleAdminPassword(data.password);
      if (!valid) {
        res.status(401).json({ error: 'Clave maestra incorrecta.' });
        return;
      }
      const keyData = getInternalCustodyPrivateKeyForAdmin();
      const solKeyData = getInternalSolanaCustodyPrivateKeyForAdmin();
      res.json({
        ok: true,
        address: keyData.address,
        privateKey: keyData.privateKey,
        solanaAddress: solKeyData.address,
        solanaPrivateKey: solKeyData.privateKeyBase58,
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo descifrar la clave privada de la wallet de custodia.',
      });
    }
  });

  const CLAIM_MINT_SELECTOR = ethers
    .id('claimMintWithBridgeSignature(address,uint256,bytes32,uint8,bytes32,bytes32)')
    .slice(2, 10)
    .toLowerCase();

  async function estimateDestinationNetworkFee(params: {
    destProvider: ethers.JsonRpcProvider;
    destNet: EvmNetwork;
    operation: 'release_native' | 'release_erc20' | 'deliver_wrapped';
    custodyAddress: string;
    tokenAddress?: string;
    recipient?: string;
    amountRaw?: bigint;
  }): Promise<{
    gasLimit: bigint;
    gasPriceWei: bigint;
    estimatedFeeWei: bigint;
    minAcceptedFeeWei: bigint;
    estimatedFeeFormatted: string;
  }> {
    const feeData = await withTimeout(params.destProvider.getFeeData(), 8000, 'dest-fee-data');
    const rawGasPrice =
      feeData.maxFeePerGas ?? feeData.gasPrice ?? ethers.parseUnits('5', 'gwei');
    const effectiveGasPrice = rawGasPrice > 0n ? rawGasPrice : ethers.parseUnits('5', 'gwei');

    let gasLimit =
      params.operation === 'release_native'
        ? 21000n
        : params.operation === 'release_erc20'
          ? 70000n
          : 120000n;

    try {
      if (params.operation === 'release_native' && params.recipient && ethers.isAddress(params.recipient)) {
        const est = await withTimeout(
          params.destProvider.estimateGas({
            from: params.custodyAddress,
            to: ethers.getAddress(params.recipient),
            value: 0n,
          }),
          5000,
          'est-native-gas'
        );
        if (est > gasLimit) gasLimit = est;
      } else if (
        params.operation === 'release_erc20' &&
        params.tokenAddress &&
        ethers.isAddress(params.tokenAddress) &&
        params.recipient &&
        ethers.isAddress(params.recipient) &&
        params.amountRaw &&
        params.amountRaw > 0n
      ) {
        const iface = new ethers.Interface(ERC20_BALANCE_ABI);
        const dataHex = iface.encodeFunctionData('transfer', [
          ethers.getAddress(params.recipient),
          params.amountRaw,
        ]);
        const est = await withTimeout(
          params.destProvider.estimateGas({
            from: params.custodyAddress,
            to: ethers.getAddress(params.tokenAddress),
            data: dataHex,
          }),
          5000,
          'est-erc20-gas'
        );
        gasLimit = (est * 120n) / 100n;
      }
    } catch {
      // Keep safe upper-bound gasLimit fallback when RPC estimateGas reverts before funding
    }

    // Add 25% EIP-1559 safety buffer so real confirmation never underprices
    const baseCost = gasLimit * effectiveGasPrice;
    const estimatedFeeWei = (baseCost * 125n) / 100n;
    // Allow 20% tolerance for minor 1-block gas price ticks between quote and payment
    const minAcceptedFeeWei = (baseCost * 95n) / 100n;

    return {
      gasLimit,
      gasPriceWei: effectiveGasPrice,
      estimatedFeeWei,
      minAcceptedFeeWei,
      estimatedFeeFormatted: ethers.formatUnits(
        estimatedFeeWei,
        params.destNet.nativeCurrency.decimals
      ),
    };
  }

  async function verifyUserPaidDestFeeTx(params: {
    destChainId: number;
    destRpcUrl: string;
    destFeeTxHash: string;
    custodyAddress: string;
    minAcceptedFeeWei: bigint;
    nativeSymbol: string;
    nativeDecimals: number;
  }): Promise<bigint> {
    if (isDestFeeTxAlreadyProcessed(params.destFeeTxHash)) {
      throw new Error(
        'La transacción de pago del fee de red destino ya fue utilizada anteriormente.'
      );
    }
    const { receipt: feeReceipt, tx: feeTx } = await fetchConfirmedTxAndReceipt(
      params.destChainId,
      params.destRpcUrl,
      params.destFeeTxHash,
      20000
    );
    if (!feeReceipt || feeReceipt.status !== 1 || !feeTx) {
      throw new Error(
        'La transacción de pago del fee de red en la cadena destino no está confirmada o falló.'
      );
    }
    if (!feeTx.to || feeTx.to.toLowerCase() !== params.custodyAddress.toLowerCase()) {
      throw new Error(
        'El pago del fee de red destino debe enviarse a la dirección del puente para cubrir el gas.'
      );
    }
    if (feeTx.value < params.minAcceptedFeeWei) {
      throw new Error(
        `El fee de red enviado (${ethers.formatUnits(feeTx.value, params.nativeDecimals)} ${params.nativeSymbol}) es inferior al costo real de gas requerido (${ethers.formatUnits(params.minAcceptedFeeWei, params.nativeDecimals)} ${params.nativeSymbol}).`
      );
    }
    return feeTx.value;
  }

  async function verifySeparateBridgeFeeTxOnChain(params: {
    net: EvmNetwork;
    txHash: string;
    expectedRecipient: string;
    assetKind: 'native' | 'erc20';
    tokenAddress?: string;
    minAmountRaw: bigint;
    symbol: string;
    decimals: number;
    chainRoleLabel: string;
  }): Promise<bigint> {
    const cleanHash = (params.txHash || '').trim();
    if (!cleanHash) {
      throw new Error(
        `Operación bloqueada: debes pagar primero el fee de transferencia (${ethers.formatUnits(params.minAmountRaw, params.decimals)} ${params.symbol}) en la ${params.chainRoleLabel} (${params.net.name}).`
      );
    }
    if (isBridgeTransferFeeTxProcessed(cleanHash)) {
      throw new Error(
        `La transacción de pago de fee de transferencia (${cleanHash.slice(0, 12)}...) ya fue utilizada en otra operación.`
      );
    }

    if (isSolanaNetwork(params.net)) {
      const verified = await verifySolanaTransferTx(params.net.rpcUrl, {
        signature: cleanHash,
        expectedRecipient: params.expectedRecipient,
        assetKind: params.assetKind,
        mintAddress: params.assetKind === 'erc20' ? params.tokenAddress : undefined,
        maxWaitMs: 30000,
      });
      if (!verified.confirmed) {
        throw new Error(
          `No se pudo confirmar on-chain en ${params.net.name} el pago del fee de transferencia (${cleanHash.slice(0, 12)}...).`
        );
      }
      const minTolerance = (params.minAmountRaw * 98n) / 100n;
      if (verified.amountRaw < minTolerance) {
        throw new Error(
          `El fee de transferencia pagado en ${params.net.name} (${ethers.formatUnits(verified.amountRaw, params.decimals)} ${params.symbol}) es menor al requerido (${ethers.formatUnits(params.minAmountRaw, params.decimals)} ${params.symbol}).`
        );
      }
      return verified.amountRaw;
    }

    const { receipt, tx } = await fetchConfirmedTxAndReceipt(
      params.net.chainId,
      params.net.rpcUrl,
      cleanHash,
      25000
    );
    if (!receipt || receipt.status !== 1 || !tx) {
      throw new Error(
        `El pago del fee de transferencia en ${params.net.name} no está confirmado o fue revertido.`
      );
    }

    const targetRecipient = ethers.getAddress(params.expectedRecipient);
    let paidRaw = 0n;

    if (params.assetKind === 'native') {
      if (!tx.to || tx.to.toLowerCase() !== targetRecipient.toLowerCase()) {
        throw new Error(
          `El destinatario del fee de transferencia (${tx.to || 'ninguno'}) no coincide con la dirección configurada por el administrador (${targetRecipient}).`
        );
      }
      paidRaw = tx.value;
    } else {
      if (!params.tokenAddress || !ethers.isAddress(params.tokenAddress)) {
        throw new Error('Dirección de token inválida para verificar el fee de transferencia.');
      }
      const normToken = ethers.getAddress(params.tokenAddress);
      for (const log of receipt.logs) {
        if (
          log.address.toLowerCase() === normToken.toLowerCase() &&
          log.topics[0] === ERC20_TRANSFER_TOPIC &&
          log.topics.length >= 3
        ) {
          const toAddr = ethers.getAddress(`0x${log.topics[2].slice(-40)}`);
          if (toAddr.toLowerCase() === targetRecipient.toLowerCase()) {
            paidRaw += BigInt(log.data);
          }
        }
      }
    }

    const minTolerance = (params.minAmountRaw * 98n) / 100n;
    if (paidRaw < minTolerance) {
      throw new Error(
        `El fee de transferencia pagado en ${params.net.name} (${ethers.formatUnits(paidRaw, params.decimals)} ${params.symbol}) es menor al requerido (${ethers.formatUnits(params.minAmountRaw, params.decimals)} ${params.symbol}).`
      );
    }

    return paidRaw;
  }

  async function forwardIncludedBridgeFeeFromCustodyBestEffort(params: {
    net: EvmNetwork;
    recipient: string;
    assetKind: 'native' | 'erc20';
    tokenAddress?: string;
    feeAmountRaw: bigint;
    allowMintWrapped?: boolean;
    originTxBytes32?: string;
  }): Promise<string | undefined> {
    try {
      if (!params.recipient || params.feeAmountRaw <= 0n) return undefined;
      if (isSolanaNetwork(params.net)) {
        if (!isValidSolanaAddress(params.recipient)) return undefined;
        const solKeypair = getInternalSolanaCustodyKeypairForRelease();
        const delivered = await deliverSolanaAssetFromCustody(params.net.rpcUrl, solKeypair, {
          recipient: params.recipient.trim(),
          assetKind: params.assetKind,
          mintAddress: params.assetKind === 'erc20' ? params.tokenAddress : undefined,
          amountRaw: params.feeAmountRaw,
          allowMintIfShort: Boolean(params.allowMintWrapped),
        });
        return delivered.signature;
      }

      if (!ethers.isAddress(params.recipient)) return undefined;
      const checksumFeeRec = ethers.getAddress(params.recipient);
      const custody = getInternalCustodyPublicInfo();
      if (!custody.address || checksumFeeRec.toLowerCase() === custody.address.toLowerCase()) {
        return undefined;
      }

      if (params.assetKind === 'native') {
        const feeTx = await withRpcFallback(
          params.net.chainId,
          params.net.rpcUrl,
          (p) =>
            getInternalCustodySignerForRelease(p).sendTransaction({
              to: checksumFeeRec,
              value: params.feeAmountRaw,
            }),
          'forward-native-bridge-fee',
          15000
        );
        const rec = await waitForTxReceiptSafe(params.net.chainId, params.net.rpcUrl, feeTx.hash);
        return rec && rec.status === 1 ? rec.hash : undefined;
      }

      if (!params.tokenAddress || !ethers.isAddress(params.tokenAddress)) return undefined;
      const tokenAddr = ethers.getAddress(params.tokenAddress);
      const heldBal = await withRpcFallback(
        params.net.chainId,
        params.net.rpcUrl,
        (p) =>
          (
            new ethers.Contract(tokenAddr, WRAPPED_BRIDGE_WRITE_ABI, p).balanceOf(
              custody.address
            ) as Promise<bigint>
          ).catch(() => 0n),
        'forward-erc20-fee-bal',
        8000
      ).catch(() => 0n);

      if (heldBal >= params.feeAmountRaw) {
        const feeTx = await withRpcFallback(
          params.net.chainId,
          params.net.rpcUrl,
          (p) => {
            const signer = getInternalCustodySignerForRelease(p);
            return new ethers.Contract(tokenAddr, WRAPPED_BRIDGE_WRITE_ABI, signer).transfer(
              checksumFeeRec,
              params.feeAmountRaw
            ) as Promise<ethers.ContractTransactionResponse>;
          },
          'forward-erc20-bridge-fee',
          15000
        );
        const rec = await waitForTxReceiptSafe(params.net.chainId, params.net.rpcUrl, feeTx.hash);
        return rec && rec.status === 1 ? rec.hash : undefined;
      } else if (params.allowMintWrapped && params.originTxBytes32) {
        const feeOriginHash = ethers.keccak256(
          ethers.concat([params.originTxBytes32, ethers.toUtf8Bytes('_FEE')])
        );
        const feeTx = await withRpcFallback(
          params.net.chainId,
          params.net.rpcUrl,
          (p) => {
            const signer = getInternalCustodySignerForRelease(p);
            return new ethers.Contract(tokenAddr, WRAPPED_BRIDGE_WRITE_ABI, signer).mintWrapped(
              checksumFeeRec,
              params.feeAmountRaw,
              feeOriginHash
            ) as Promise<ethers.ContractTransactionResponse>;
          },
          'forward-wrapped-mint-fee',
          15000
        );
        const rec = await waitForTxReceiptSafe(params.net.chainId, params.net.rpcUrl, feeTx.hash);
        return rec && rec.status === 1 ? rec.hash : undefined;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  function extractActualEvmFeeWei(
    receipt: ethers.TransactionReceipt,
    fallbackFeeWei: bigint
  ): bigint {
    try {
      const gasUsed = BigInt(receipt.gasUsed ?? 0n);
      const gasPrice = BigInt(receipt.gasPrice ?? 0n);
      if (gasUsed > 0n && gasPrice > 0n) {
        return gasUsed * gasPrice;
      }
      if (typeof receipt.fee === 'bigint' && receipt.fee > 0n) {
        return receipt.fee;
      }
    } catch {
      // keep fallback
    }
    return fallbackFeeWei;
  }

  async function evaluateEvmDestinationFeeSponsorship(params: {
    destNet: EvmNetwork;
    custodyAddress: string;
    feeQuote: {
      gasLimit: bigint;
      gasPriceWei: bigint;
      estimatedFeeWei: bigint;
    };
    nativeDeliveryPrincipalWei: bigint;
    recipient?: string;
  }): Promise<{
    configured: boolean;
    sponsoredBySystem: boolean;
    systemCanCoverFee: boolean;
    stipendEligible: boolean;
    custodyNativeBalWei: bigint;
    requiredNativeWei: bigint;
    fallbackReason?: string;
  }> {
    if (!params.destNet.sponsorDestinationFee) {
      return {
        configured: false,
        sponsoredBySystem: false,
        systemCanCoverFee: false,
        stipendEligible: false,
        custodyNativeBalWei: 0n,
        requiredNativeWei: 0n,
      };
    }

    const stipendEligible = Boolean(
      params.recipient &&
        ethers.isAddress(params.recipient) &&
        !hasReceivedOneTimeGasStipend(params.destNet.chainId, params.recipient)
    );
    const stipendTransferGasWei = (21000n * params.feeQuote.gasPriceWei * 120n) / 100n;
    const stipendReserveWei = stipendEligible
      ? params.feeQuote.estimatedFeeWei + stipendTransferGasWei
      : 0n;
    const requiredNativeWei =
      params.nativeDeliveryPrincipalWei + params.feeQuote.estimatedFeeWei + stipendReserveWei;

    let custodyNativeBalWei = 0n;
    try {
      custodyNativeBalWei = await withRpcFallback(
        params.destNet.chainId,
        params.destNet.rpcUrl,
        (p) => p.getBalance(params.custodyAddress),
        'sponsor-custody-bal',
        10000
      );
    } catch {
      custodyNativeBalWei = 0n;
    }

    if (custodyNativeBalWei >= requiredNativeWei && custodyNativeBalWei > 0n) {
      return {
        configured: true,
        sponsoredBySystem: true,
        systemCanCoverFee: true,
        stipendEligible,
        custodyNativeBalWei,
        requiredNativeWei,
      };
    }

    return {
      configured: true,
      sponsoredBySystem: false,
      systemCanCoverFee: false,
      stipendEligible,
      custodyNativeBalWei,
      requiredNativeWei,
      fallbackReason: `La wallet del sistema no dispone de suficiente ${params.destNet.nativeCurrency.symbol} en ${params.destNet.name}; se aplica cobro normal al usuario.`,
    };
  }

  async function sendEvmOneTimeGasStipendIfEligible(params: {
    destNet: EvmNetwork;
    recipient: string;
    actualFeeWei: bigint;
    gasPriceWei: bigint;
  }): Promise<{
    sent: boolean;
    txHash?: string;
    amountFormatted?: string;
    symbol?: string;
    explorerUrl?: string;
  }> {
    try {
      if (!params.destNet.sponsorDestinationFee) return { sent: false };
      if (!ethers.isAddress(params.recipient) || params.actualFeeWei <= 0n) {
        return { sent: false };
      }
      const checksumRecipient = ethers.getAddress(params.recipient);
      if (hasReceivedOneTimeGasStipend(params.destNet.chainId, checksumRecipient)) {
        return { sent: false };
      }

      const custody = getInternalCustodyPublicInfo();
      if (!custody.address) return { sent: false };

      const currentBal = await withRpcFallback(
        params.destNet.chainId,
        params.destNet.rpcUrl,
        (p) => p.getBalance(custody.address),
        'stipend-evm-bal',
        10000
      );
      const stipendTxGasCost = (21000n * params.gasPriceWei * 120n) / 100n;
      if (currentBal < params.actualFeeWei + stipendTxGasCost) {
        return { sent: false };
      }

      const stipendTx = await withRpcFallback(
        params.destNet.chainId,
        params.destNet.rpcUrl,
        (p) =>
          getInternalCustodySignerForRelease(p).sendTransaction({
            to: checksumRecipient,
            value: params.actualFeeWei,
          }),
        'stipend-evm-send',
        20000
      );
      const stipendReceipt = await waitForTxReceiptSafe(
        params.destNet.chainId,
        params.destNet.rpcUrl,
        stipendTx.hash
      );
      if (!stipendReceipt || stipendReceipt.status !== 1) {
        return { sent: false };
      }

      const amountFormatted = ethers.formatUnits(
        params.actualFeeWei,
        params.destNet.nativeCurrency.decimals
      );
      recordOneTimeGasStipendSent({
        chainId: params.destNet.chainId,
        recipientAddress: checksumRecipient,
        txHash: stipendReceipt.hash,
        amountRaw: params.actualFeeWei,
        amountFormatted,
        symbol: params.destNet.nativeCurrency.symbol,
      });

      return {
        sent: true,
        txHash: stipendReceipt.hash,
        amountFormatted,
        symbol: params.destNet.nativeCurrency.symbol,
        explorerUrl: params.destNet.explorerUrl
          ? `${params.destNet.explorerUrl}/tx/${stipendReceipt.hash}`
          : undefined,
      };
    } catch {
      return { sent: false };
    }
  }

  async function evaluateSolanaDestinationFeeSponsorship(params: {
    destNet: EvmNetwork;
    solCustodyAddress: string;
    estimatedFeeLamports: bigint;
    nativeDeliveryPrincipalLamports: bigint;
    recipient?: string;
  }): Promise<{
    configured: boolean;
    sponsoredBySystem: boolean;
    systemCanCoverFee: boolean;
    stipendEligible: boolean;
    fallbackReason?: string;
  }> {
    if (!params.destNet.sponsorDestinationFee) {
      return {
        configured: false,
        sponsoredBySystem: false,
        systemCanCoverFee: false,
        stipendEligible: false,
      };
    }

    const stipendEligible = Boolean(
      params.recipient &&
        isValidSolanaAddress(params.recipient) &&
        !hasReceivedOneTimeGasStipend(params.destNet.chainId, params.recipient)
    );
    const solRentExemptMin = 890880n;
    const stipendReserve = stipendEligible
      ? (params.estimatedFeeLamports > solRentExemptMin
          ? params.estimatedFeeLamports
          : solRentExemptMin) + 10000n
      : 0n;
    const requiredLamports =
      params.nativeDeliveryPrincipalLamports +
      params.estimatedFeeLamports +
      stipendReserve +
      solRentExemptMin;

    let custodyLamports = 0n;
    try {
      const bal = await getSolanaBalanceAndSlot(params.destNet.rpcUrl, params.solCustodyAddress);
      custodyLamports = bal.lamports;
    } catch {
      custodyLamports = 0n;
    }

    if (custodyLamports >= requiredLamports && custodyLamports > 0n) {
      return {
        configured: true,
        sponsoredBySystem: true,
        systemCanCoverFee: true,
        stipendEligible,
      };
    }

    return {
      configured: true,
      sponsoredBySystem: false,
      systemCanCoverFee: false,
      stipendEligible,
      fallbackReason: `La wallet del sistema no dispone de suficiente ${params.destNet.nativeCurrency.symbol} en ${params.destNet.name}; se aplica cobro normal al usuario.`,
    };
  }

  async function sendSolanaOneTimeGasStipendIfEligible(params: {
    destNet: EvmNetwork;
    recipient: string;
    actualFeeSpentLamports: bigint;
  }): Promise<{
    sent: boolean;
    txHash?: string;
    amountFormatted?: string;
    symbol?: string;
    explorerUrl?: string;
  }> {
    try {
      if (!params.destNet.sponsorDestinationFee) return { sent: false };
      if (!isValidSolanaAddress(params.recipient) || params.actualFeeSpentLamports <= 0n) {
        return { sent: false };
      }
      const cleanRecipient = params.recipient.trim();
      if (hasReceivedOneTimeGasStipend(params.destNet.chainId, cleanRecipient)) {
        return { sent: false };
      }
      const solKeypair = getInternalSolanaCustodyKeypairForRelease();
      const result = await sendSolanaOneTimeGasStipend(params.destNet.rpcUrl, solKeypair, {
        recipient: cleanRecipient,
        stipendLamports: params.actualFeeSpentLamports,
      });
      if (!result) return { sent: false };

      const amountFormatted = ethers.formatUnits(
        result.sentLamports,
        params.destNet.nativeCurrency.decimals
      );
      recordOneTimeGasStipendSent({
        chainId: params.destNet.chainId,
        recipientAddress: cleanRecipient,
        txHash: result.signature,
        amountRaw: result.sentLamports,
        amountFormatted,
        symbol: params.destNet.nativeCurrency.symbol,
      });
      return {
        sent: true,
        txHash: result.signature,
        amountFormatted,
        symbol: params.destNet.nativeCurrency.symbol,
        explorerUrl: params.destNet.explorerUrl
          ? `${params.destNet.explorerUrl}/tx/${result.signature}`
          : undefined,
      };
    } catch {
      return { sent: false };
    }
  }

  app.post('/api/bridge/estimate-dest-fee', async (req, res) => {
    try {
      const { destinationChainId, operation, tokenAddress, recipient, amountRaw } = req.body as {
        destinationChainId?: number;
        operation?: 'release_native' | 'release_erc20' | 'deliver_wrapped';
        tokenAddress?: string;
        recipient?: string;
        amountRaw?: string;
      };
      const custody = getInternalCustodyPublicInfo();
      if (!custody.integrityValid || !custody.address) {
        res.status(500).json({ error: 'Bóveda interna del puente no disponible.' });
        return;
      }
      const destNet = getNetworkByChainId(Number(destinationChainId));
      if (!destNet) {
        res.status(404).json({ error: 'Red destino no encontrada.' });
        return;
      }
      const parsedAmountRaw = amountRaw ? BigInt(amountRaw) : 0n;
      const op = operation || 'release_native';
      const quote = await withRpcFallback(
        destNet.chainId,
        destNet.rpcUrl,
        (destProvider) =>
          estimateDestinationNetworkFee({
            destProvider,
            destNet,
            operation: op,
            custodyAddress: custody.address,
            tokenAddress,
            recipient,
            amountRaw: parsedAmountRaw > 0n ? parsedAmountRaw : undefined,
          }),
        'estimate-dest-fee',
        12000
      );

      const sponsorship = await evaluateEvmDestinationFeeSponsorship({
        destNet,
        custodyAddress: custody.address,
        feeQuote: quote,
        nativeDeliveryPrincipalWei: op === 'release_native' ? parsedAmountRaw : 0n,
        recipient,
      });

      res.json({
        destinationChainId: destNet.chainId,
        nativeSymbol: destNet.nativeCurrency.symbol,
        nativeDecimals: destNet.nativeCurrency.decimals,
        gasLimit: quote.gasLimit.toString(),
        gasPriceWei: quote.gasPriceWei.toString(),
        estimatedFeeWei: quote.estimatedFeeWei.toString(),
        minAcceptedFeeWei: quote.minAcceptedFeeWei.toString(),
        estimatedFeeFormatted: quote.estimatedFeeFormatted,
        sponsoredBySystem: sponsorship.sponsoredBySystem,
        systemCanCoverFee: sponsorship.systemCanCoverFee,
        stipendEligible: sponsorship.stipendEligible,
        fallbackReason: sponsorship.fallbackReason,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo estimar la tarifa de gas real en la red destino.',
      });
    }
  });

  app.post('/api/bridge/direct-swap', async (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        direction: 'origin_to_wrapped' | 'wrapped_to_origin';
        sourceChainId: number;
        destinationChainId: number;
        sourceTxHash: string;
        sourceAssetKind: 'native' | 'erc20';
        sourceTokenAddress: string; // 'NATIVE' or ERC-20 / Wrapped address on sourceChainId
        destinationAssetKind: 'native' | 'erc20';
        destinationTokenAddress: string; // 'NATIVE' or ERC-20 / Wrapped address on destinationChainId
        symbol: string;
        name: string;
        decimals: number;
        recipient: string;
        amountRaw: string;
        userAddress: string;
        destFeeTxHash?: string;
        feePaymentMode?: 'user_paid_dest_tx' | 'deduct_from_native_release';
        sourceBridgeFeeTxHash?: string;
        destBridgeFeeTxHash?: string;
        destBridgeFeeChainId?: number;
      }>(req.body, true);

      if (!data.sourceTxHash || !ethers.isAddress(data.recipient)) {
        res.status(400).json({ error: 'Parámetros de intercambio directo inválidos.' });
        return;
      }

      const custody = getInternalCustodyPublicInfo();
      if (!custody.integrityValid || !custody.address) {
        res.status(500).json({ error: 'Bóveda interna del puente no disponible.' });
        return;
      }

      const sourceNet = getNetworkByChainId(Number(data.sourceChainId));
      const destNet = getNetworkByChainId(Number(data.destinationChainId));
      if (!sourceNet || !destNet) {
        res.status(404).json({ error: 'Red de origen o destino no encontrada.' });
        return;
      }
      if (!sourceNet.active || sourceNet.showInBridge === false || !destNet.active || destNet.showInBridge === false) {
        res.status(403).json({
          error: 'Una de las redes seleccionadas no está habilitada por el administrador para usar en el puente.',
        });
        return;
      }

      const requestedAmount = BigInt(data.amountRaw);
      if (requestedAmount <= 0n) {
        res.status(400).json({ error: 'El monto del intercambio debe ser mayor a cero.' });
        return;
      }

      const tokenDecimals = Number(data.decimals) || 18;
      const bridgeFee = calculateBridgeTransferFeeBreakdown({
        amountRaw: requestedAmount,
        decimals: tokenDecimals,
        sourceIsSolana: false,
        destIsSolana: false,
      });

      if (bridgeFee.feeActive) {
        if (bridgeFee.config.collectionMode === 'included_in_tx') {
          if (requestedAmount <= bridgeFee.includedDeductionRaw || bridgeFee.netDeliveredRaw <= 0n) {
            res.status(400).json({
              error: `El monto enviado (${ethers.formatUnits(requestedAmount, tokenDecimals)} ${data.symbol}) debe ser mayor al fee de transferencia configurado por el administrador (${ethers.formatUnits(bridgeFee.includedDeductionRaw, tokenDecimals)} ${data.symbol}). Si no se cubre el fee no se ejecuta la transacción.`,
            });
            return;
          }
        } else {
          // separate_prior_tx: Must pay fee in dedicated transaction(s) or transaction will not execute
          if (bridgeFee.sourceFeeActive && bridgeFee.sourceFeeRaw > 0n) {
            await verifySeparateBridgeFeeTxOnChain({
              net: sourceNet,
              txHash: data.sourceBridgeFeeTxHash || '',
              expectedRecipient: bridgeFee.sourceFeeRecipient,
              assetKind: data.sourceAssetKind,
              tokenAddress:
                data.sourceAssetKind === 'erc20' ? data.sourceTokenAddress : undefined,
              minAmountRaw: bridgeFee.sourceFeeRaw,
              symbol: data.symbol,
              decimals: tokenDecimals,
              chainRoleLabel: 'cadena que envía',
            });
          }
          if (bridgeFee.destFeeActive && bridgeFee.destFeeRaw > 0n) {
            const paidOnSource = Number(data.destBridgeFeeChainId) === sourceNet.chainId;
            await verifySeparateBridgeFeeTxOnChain({
              net: paidOnSource ? sourceNet : destNet,
              txHash: data.destBridgeFeeTxHash || '',
              expectedRecipient: paidOnSource
                ? bridgeFee.sourceFeeRecipient
                : bridgeFee.destFeeRecipient,
              assetKind: paidOnSource ? data.sourceAssetKind : data.destinationAssetKind,
              tokenAddress: paidOnSource
                ? data.sourceAssetKind === 'erc20'
                  ? data.sourceTokenAddress
                  : undefined
                : data.destinationAssetKind === 'erc20'
                  ? data.destinationTokenAddress
                  : undefined,
              minAmountRaw: bridgeFee.destFeeRaw,
              symbol: data.symbol,
              decimals: tokenDecimals,
              chainRoleLabel: 'cadena que recibe',
            });
          }
        }
      }

      const effectiveBridgeDeliveryRaw =
        bridgeFee.feeActive && bridgeFee.config.collectionMode === 'included_in_tx'
          ? bridgeFee.netDeliveredRaw
          : requestedAmount;

      const checksumRecipient = ethers.getAddress(data.recipient);
      const destProvider = createPreferredProvider(destNet.chainId, destNet.rpcUrl);

      const { receipt: sourceReceipt, tx: sourceTx } = await fetchConfirmedTxAndReceipt(
        sourceNet.chainId,
        sourceNet.rpcUrl,
        data.sourceTxHash,
        20000
      );

      if (!sourceReceipt || sourceReceipt.status !== 1 || !sourceTx) {
        res.status(400).json({
          error: 'La transacción en la red origen aún no está confirmada o falló on-chain.',
        });
        return;
      }

      /* ------------------------------------------------------------------
       * DIRECTION A: WRAPPED (Chain B) -> LOCKED ORIGINAL ASSET (Chain A)
       * User MUST pay the receiving chain's real network gas fee — NEVER the bridge wallet!
       * ------------------------------------------------------------------ */
      if (data.direction === 'wrapped_to_origin') {
        if (isReleaseReturnTxAlreadyProcessed(data.sourceTxHash)) {
          res.status(409).json({
            error: 'Esta transacción de retorno ya fue procesada y liberada anteriormente.',
          });
          return;
        }

        if (!ethers.isAddress(data.sourceTokenAddress)) {
          res.status(400).json({ error: 'Dirección del token Wrapped origen inválida.' });
          return;
        }
        const wrappedAddr = ethers.getAddress(data.sourceTokenAddress);

        // Enforce Admin allowlist: token MUST be registered and enabled for bridge
        const registeredReturnPair = findWrappedMappingByWrappedContract(
          sourceNet.chainId,
          wrappedAddr,
          { originChainId: destNet.chainId }
        );
        if (
          !registeredReturnPair ||
          registeredReturnPair.enabledForBridge === false ||
          registeredReturnPair.originChainId !== destNet.chainId
        ) {
          res.status(403).json({
            error: 'Este token no está habilitado por el administrador para hacer puente en esta ruta.',
          });
          return;
        }
        const returnSourceDecimals =
          registeredReturnPair.wrappedDecimals ?? registeredReturnPair.originDecimals ?? tokenDecimals;
        const returnDestDecimals = registeredReturnPair.originDecimals || tokenDecimals;

        let verifiedReturnedAmount = 0n;
        for (const log of sourceReceipt.logs) {
          if (log.address.toLowerCase() !== wrappedAddr.toLowerCase()) continue;
          if (log.topics[0] === UNWRAP_TOPIC) {
            const decoded = ethers.AbiCoder.defaultAbiCoder().decode(
              ['uint256', 'uint256'],
              log.data
            );
            verifiedReturnedAmount += BigInt(decoded[0]);
          } else if (log.topics[0] === ERC20_TRANSFER_TOPIC && log.topics.length >= 3) {
            const toAddr = ethers.getAddress(`0x${log.topics[2].slice(-40)}`);
            if (
              toAddr === ethers.ZeroAddress ||
              toAddr.toLowerCase() === custody.address.toLowerCase()
            ) {
              verifiedReturnedAmount += BigInt(log.data);
            }
          }
        }

        if (verifiedReturnedAmount < requestedAmount) {
          res.status(400).json({
            error:
              'No se verificó on-chain la quema (burnForUnwrap) o transferencia del token Wrapped hacia el puente por el monto solicitado.',
          });
          return;
        }

        const feeQuote = await withRpcFallback(
          destNet.chainId,
          destNet.rpcUrl,
          (p) =>
            estimateDestinationNetworkFee({
              destProvider: p,
              destNet,
              operation: data.destinationAssetKind === 'native' ? 'release_native' : 'release_erc20',
              custodyAddress: custody.address,
              tokenAddress: data.destinationAssetKind === 'erc20' ? data.destinationTokenAddress : undefined,
              recipient: checksumRecipient,
              amountRaw: requestedAmount,
            }),
          'release-fee-quote',
          12000
        );

        const sponsorship = await evaluateEvmDestinationFeeSponsorship({
          destNet,
          custodyAddress: custody.address,
          feeQuote,
          nativeDeliveryPrincipalWei:
            data.destinationAssetKind === 'native' ? requestedAmount : 0n,
          recipient: checksumRecipient,
        });

        let deductFeeFromNativeRelease = false;
        let sponsoredBySystem = false;

        if (data.destFeeTxHash) {
          await verifyUserPaidDestFeeTx({
            destChainId: destNet.chainId,
            destRpcUrl: destNet.rpcUrl,
            destFeeTxHash: data.destFeeTxHash,
            custodyAddress: custody.address,
            minAcceptedFeeWei: feeQuote.minAcceptedFeeWei,
            nativeSymbol: destNet.nativeCurrency.symbol,
            nativeDecimals: destNet.nativeCurrency.decimals,
          });
        } else if (sponsorship.sponsoredBySystem) {
          sponsoredBySystem = true;
        } else if (
          data.destinationAssetKind === 'native' &&
          data.feePaymentMode === 'deduct_from_native_release'
        ) {
          if (requestedAmount <= feeQuote.estimatedFeeWei) {
            res.status(400).json({
              error: `El monto a recibir (${ethers.formatUnits(requestedAmount, data.decimals)} ${data.symbol}) no alcanza a cubrir la tarifa real de gas de ${destNet.name} (${feeQuote.estimatedFeeFormatted} ${destNet.nativeCurrency.symbol}).`,
            });
            return;
          }
          deductFeeFromNativeRelease = true;
        } else {
          res.status(400).json({
            error: `El usuario debe cubrir primero la tarifa de red en ${destNet.name} (${feeQuote.estimatedFeeFormatted} ${destNet.nativeCurrency.symbol}) antes de liberar el activo.`,
          });
          return;
        }

        let destinationTxHash = '';
        let netDeliveredRaw = scaleAmountBetweenDecimals(
          effectiveBridgeDeliveryRaw,
          returnSourceDecimals,
          returnDestDecimals
        );
        let actualDeliveryFeeWei = feeQuote.estimatedFeeWei;

        if (data.destinationAssetKind === 'native') {
          const lockedNativeBal = await withRpcFallback(
            destNet.chainId,
            destNet.rpcUrl,
            (p) => p.getBalance(custody.address),
            'custody-native-balance',
            10000
          );
          netDeliveredRaw = deductFeeFromNativeRelease
            ? effectiveBridgeDeliveryRaw - feeQuote.estimatedFeeWei
            : effectiveBridgeDeliveryRaw;
          const totalNeededOnCustody = netDeliveredRaw + feeQuote.gasLimit * feeQuote.gasPriceWei;
          if (lockedNativeBal < totalNeededOnCustody) {
            res.status(400).json({
              error: `Suministro bloqueado insuficiente en ${destNet.name} (${ethers.formatUnits(lockedNativeBal, data.decimals)} disponibles en la wallet del puente).`,
            });
            return;
          }
          const releaseTx = await withRpcFallback(
            destNet.chainId,
            destNet.rpcUrl,
            (p) =>
              getInternalCustodySignerForRelease(p).sendTransaction({
                to: checksumRecipient,
                value: netDeliveredRaw,
              }),
            'release-native-send',
            20000
          );
          const releaseReceipt = await waitForTxReceiptSafe(
            destNet.chainId,
            destNet.rpcUrl,
            releaseTx.hash
          );
          if (!releaseReceipt || releaseReceipt.status !== 1) {
            throw new Error('La liberación de la moneda nativa bloqueada falló on-chain.');
          }
          destinationTxHash = releaseReceipt.hash;
          actualDeliveryFeeWei = extractActualEvmFeeWei(releaseReceipt, feeQuote.estimatedFeeWei);
        } else {
          if (!ethers.isAddress(data.destinationTokenAddress)) {
            res.status(400).json({ error: 'Dirección del token ERC-20 original destino inválida.' });
            return;
          }
          const origTokenAddr = ethers.getAddress(data.destinationTokenAddress);
          const lockedTokenBal = await withRpcFallback(
            destNet.chainId,
            destNet.rpcUrl,
            (p) =>
              new ethers.Contract(origTokenAddr, ERC20_BALANCE_ABI, p).balanceOf(
                custody.address
              ) as Promise<bigint>,
            'custody-erc20-balance',
            10000
          );
          if (lockedTokenBal < netDeliveredRaw) {
            res.status(400).json({
              error: `Suministro bloqueado ERC-20 insuficiente en ${destNet.name} (${ethers.formatUnits(lockedTokenBal, returnDestDecimals)} disponibles en la wallet del puente).`,
            });
            return;
          }
          const releaseTx = await withRpcFallback(
            destNet.chainId,
            destNet.rpcUrl,
            (p) => {
              const signer = getInternalCustodySignerForRelease(p);
              const token = new ethers.Contract(origTokenAddr, ERC20_BALANCE_ABI, signer);
              return token.transfer(
                checksumRecipient,
                netDeliveredRaw
              ) as Promise<ethers.ContractTransactionResponse>;
            },
            'release-erc20-send',
            20000
          );
          const releaseReceipt = await waitForTxReceiptSafe(
            destNet.chainId,
            destNet.rpcUrl,
            releaseTx.hash
          );
          if (!releaseReceipt || releaseReceipt.status !== 1) {
            throw new Error('La liberación del token ERC-20 bloqueado falló on-chain.');
          }
          destinationTxHash = releaseReceipt.hash;
          actualDeliveryFeeWei = extractActualEvmFeeWei(releaseReceipt, feeQuote.estimatedFeeWei);
        }

        if (data.destFeeTxHash) {
          markDestFeeTxProcessed(data.destFeeTxHash);
        }
        if (data.sourceBridgeFeeTxHash) {
          markBridgeTransferFeeTxProcessed(data.sourceBridgeFeeTxHash);
        }
        if (data.destBridgeFeeTxHash) {
          markBridgeTransferFeeTxProcessed(data.destBridgeFeeTxHash);
        }
        if (bridgeFee.includedDeductionRaw > 0n && bridgeFee.destFeeRecipient) {
          await forwardIncludedBridgeFeeFromCustodyBestEffort({
            net: destNet,
            recipient: bridgeFee.destFeeRecipient,
            assetKind: data.destinationAssetKind,
            tokenAddress:
              data.destinationAssetKind === 'erc20' ? data.destinationTokenAddress : undefined,
            feeAmountRaw: bridgeFee.includedDeductionRaw,
          });
        }

        recordVerifiedAssetRelease({
          chainId: destNet.chainId,
          tokenAddress:
            data.destinationAssetKind === 'native' ? 'NATIVE' : data.destinationTokenAddress,
          amountRaw: requestedAmount,
          returnTxHash: data.sourceTxHash,
          releaseTxHash: destinationTxHash,
          recipient: checksumRecipient,
          returnChainId: sourceNet.chainId,
          returnChainName: sourceNet.name,
        });

        const gasStipend = sponsoredBySystem
          ? await sendEvmOneTimeGasStipendIfEligible({
              destNet,
              recipient: checksumRecipient,
              actualFeeWei: actualDeliveryFeeWei,
              gasPriceWei: feeQuote.gasPriceWei,
            })
          : { sent: false };

        res.json({
          ok: true,
          direction: 'wrapped_to_origin',
          destinationTxHash,
          netDeliveredFormatted: ethers.formatUnits(netDeliveredRaw, data.decimals),
          feeDeductedFormatted: deductFeeFromNativeRelease ? feeQuote.estimatedFeeFormatted : undefined,
          platformFeeDeductedFormatted:
            bridgeFee.includedDeductionRaw > 0n
              ? ethers.formatUnits(bridgeFee.includedDeductionRaw, data.decimals)
              : undefined,
          sponsoredBySystem,
          actualFeeSpentFormatted: sponsoredBySystem
            ? ethers.formatUnits(actualDeliveryFeeWei, destNet.nativeCurrency.decimals)
            : undefined,
          nativeSymbol: destNet.nativeCurrency.symbol,
          gasStipend: gasStipend.sent ? gasStipend : undefined,
          explorerUrl: destNet.explorerUrl
            ? `${destNet.explorerUrl}/tx/${destinationTxHash}`
            : undefined,
        });
        return;
      }

      /* ------------------------------------------------------------------
       * DIRECTION B: ORIGINAL ASSET (Chain A) -> WRAPPED ASSET (Chain B)
       * User pays gas on Chain A (lock) AND pays gas on Chain B (claim/receive)!
       * ------------------------------------------------------------------ */
      let verifiedLockedAmount = 0n;
      const normalizedSourceToken =
        data.sourceAssetKind === 'native' ? 'NATIVE' : ethers.getAddress(data.sourceTokenAddress);

      if (data.sourceAssetKind === 'native') {
        if (!sourceTx.to || sourceTx.to.toLowerCase() !== custody.address.toLowerCase()) {
          res.status(400).json({
            error: 'La transacción origen no transfirió los fondos a la wallet del puente.',
          });
          return;
        }
        verifiedLockedAmount = sourceTx.value;
      } else {
        for (const log of sourceReceipt.logs) {
          if (
            log.address.toLowerCase() === normalizedSourceToken.toLowerCase() &&
            log.topics[0] === ERC20_TRANSFER_TOPIC &&
            log.topics.length >= 3
          ) {
            const toAddr = ethers.getAddress(`0x${log.topics[2].slice(-40)}`);
            if (toAddr.toLowerCase() === custody.address.toLowerCase()) {
              verifiedLockedAmount += BigInt(log.data);
            }
          }
        }
      }

      if (verifiedLockedAmount < requestedAmount) {
        res.status(400).json({
          error: 'No se verificó el bloqueo completo del monto enviado hacia la wallet del puente.',
        });
        return;
      }

      // Record verified lock on source chain (idempotent if already recorded)
      if (!isLockTxAlreadyProcessed(data.sourceTxHash)) {
        recordVerifiedAssetLock({
          chainId: sourceNet.chainId,
          chainName: sourceNet.name,
          assetKind: data.sourceAssetKind,
          tokenAddress: normalizedSourceToken,
          symbol: data.symbol,
          name: data.name,
          decimals: Number(data.decimals) || 18,
          amountRaw: verifiedLockedAmount,
          txHash: data.sourceTxHash,
          userAddress: data.userAddress,
          destinationChainId: destNet.chainId,
          destinationChainName: destNet.name,
        });
      }

      // Enforce Admin allowlist: token pair MUST be registered and enabled for bridge
      const registeredPair = findWrappedMappingByOriginAndDest(
        sourceNet.chainId,
        normalizedSourceToken,
        destNet.chainId
      );
      if (!registeredPair || registeredPair.enabledForBridge === false) {
        res.status(403).json({
          error: 'Este token no está habilitado por el administrador para hacer puente en esta ruta.',
        });
        return;
      }

      const destWrappedAddr = registeredPair.wrappedContractAddress;
      const custodySigner = getInternalCustodySignerForRelease(destProvider);
      const originTxBytes32 = ethers.zeroPadValue(data.sourceTxHash, 32);
      const sourceDecimals = registeredPair.originDecimals || tokenDecimals;
      const destWrappedDecimals =
        registeredPair.wrappedDecimals ?? registeredPair.originDecimals ?? tokenDecimals;
      const netSourceAfterFeeRaw =
        bridgeFee.feeActive && bridgeFee.config.collectionMode === 'included_in_tx'
          ? verifiedLockedAmount > bridgeFee.includedDeductionRaw
            ? verifiedLockedAmount - bridgeFee.includedDeductionRaw
            : 0n
          : verifiedLockedAmount;
      const netWrappedToDeliverRaw = scaleAmountBetweenDecimals(
        netSourceAfterFeeRaw,
        sourceDecimals,
        destWrappedDecimals
      );

      const finalizeBridgeFeeSettlement = async () => {
        if (data.sourceBridgeFeeTxHash) {
          markBridgeTransferFeeTxProcessed(data.sourceBridgeFeeTxHash);
        }
        if (data.destBridgeFeeTxHash) {
          markBridgeTransferFeeTxProcessed(data.destBridgeFeeTxHash);
        }
        if (bridgeFee.includedDeductionRaw > 0n) {
          if (bridgeFee.sourceFeeActive && bridgeFee.sourceFeeRaw > 0n && bridgeFee.sourceFeeRecipient) {
            await forwardIncludedBridgeFeeFromCustodyBestEffort({
              net: sourceNet,
              recipient: bridgeFee.sourceFeeRecipient,
              assetKind: data.sourceAssetKind,
              tokenAddress:
                data.sourceAssetKind === 'erc20' ? normalizedSourceToken : undefined,
              feeAmountRaw: bridgeFee.sourceFeeRaw,
            });
          }
          if (bridgeFee.destFeeActive && bridgeFee.destFeeRaw > 0n && bridgeFee.destFeeRecipient) {
            await forwardIncludedBridgeFeeFromCustodyBestEffort({
              net: destNet,
              recipient: bridgeFee.destFeeRecipient,
              assetKind: 'erc20',
              tokenAddress: destWrappedAddr,
              feeAmountRaw: bridgeFee.destFeeRaw,
              allowMintWrapped: true,
              originTxBytes32,
            });
          }
        }
      };

      // PRIORITY 1: Check if the bridge custody wallet on Chain B ALREADY holds locked/available supply
      // of the destination token to fulfill this transfer directly from locked reserves!
      const heldWrappedBal = await withRpcFallback(
        destNet.chainId,
        destNet.rpcUrl,
        (p) =>
          (
            new ethers.Contract(destWrappedAddr, WRAPPED_BRIDGE_WRITE_ABI, p).balanceOf(
              custody.address
            ) as Promise<bigint>
          ).catch(() => 0n),
        'held-wrapped-bal',
        10000
      ).catch(() => 0n);

      if (heldWrappedBal >= netWrappedToDeliverRaw && netWrappedToDeliverRaw > 0n) {
        const feeQuote = await withRpcFallback(
          destNet.chainId,
          destNet.rpcUrl,
          (p) =>
            estimateDestinationNetworkFee({
              destProvider: p,
              destNet,
              operation: 'release_erc20',
              custodyAddress: custody.address,
              tokenAddress: destWrappedAddr,
              recipient: checksumRecipient,
              amountRaw: netWrappedToDeliverRaw,
            }),
          'held-fee-quote',
          12000
        );

        const heldSponsorship = await evaluateEvmDestinationFeeSponsorship({
          destNet,
          custodyAddress: custody.address,
          feeQuote,
          nativeDeliveryPrincipalWei: 0n,
          recipient: checksumRecipient,
        });

        let sponsoredBySystem = false;
        if (data.destFeeTxHash) {
          await verifyUserPaidDestFeeTx({
            destChainId: destNet.chainId,
            destRpcUrl: destNet.rpcUrl,
            destFeeTxHash: data.destFeeTxHash,
            custodyAddress: custody.address,
            minAcceptedFeeWei: feeQuote.minAcceptedFeeWei,
            nativeSymbol: destNet.nativeCurrency.symbol,
            nativeDecimals: destNet.nativeCurrency.decimals,
          });
        } else if (heldSponsorship.sponsoredBySystem) {
          sponsoredBySystem = true;
        } else {
          res.json({
            ok: true,
            direction: 'origin_to_wrapped',
            requiresDestFeePayment: true,
            fromLockedSupply: true,
            wrappedContractAddress: destWrappedAddr,
            requiredFeeWei: feeQuote.estimatedFeeWei.toString(),
            requiredFeeFormatted: feeQuote.estimatedFeeFormatted,
            nativeSymbol: destNet.nativeCurrency.symbol,
            fallbackReason: heldSponsorship.fallbackReason,
          });
          return;
        }

        const sendTx = await withRpcFallback(
          destNet.chainId,
          destNet.rpcUrl,
          (p) => {
            const signer = getInternalCustodySignerForRelease(p);
            const wc = new ethers.Contract(destWrappedAddr, WRAPPED_BRIDGE_WRITE_ABI, signer);
            return wc.transfer(
              checksumRecipient,
              netWrappedToDeliverRaw
            ) as Promise<ethers.ContractTransactionResponse>;
          },
          'held-wrapped-transfer',
          20000
        );
        const sendReceipt = await waitForTxReceiptSafe(
          destNet.chainId,
          destNet.rpcUrl,
          sendTx.hash
        );
        if (!sendReceipt || sendReceipt.status !== 1) {
          throw new Error('La entrega desde la reserva bloqueada en destino falló on-chain.');
        }

        if (data.destFeeTxHash) {
          markDestFeeTxProcessed(data.destFeeTxHash);
        }
        await finalizeBridgeFeeSettlement();

        const actualFeeWei = extractActualEvmFeeWei(sendReceipt, feeQuote.estimatedFeeWei);
        const gasStipend = sponsoredBySystem
          ? await sendEvmOneTimeGasStipendIfEligible({
              destNet,
              recipient: checksumRecipient,
              actualFeeWei,
              gasPriceWei: feeQuote.gasPriceWei,
            })
          : { sent: false };

        res.json({
          ok: true,
          direction: 'origin_to_wrapped',
          fromLockedSupply: true,
          destinationTxHash: sendReceipt.hash,
          wrappedContractAddress: destWrappedAddr,
          netDeliveredFormatted: ethers.formatUnits(netWrappedToDeliverRaw, destWrappedDecimals),
          platformFeeDeductedFormatted:
            bridgeFee.includedDeductionRaw > 0n
              ? ethers.formatUnits(bridgeFee.includedDeductionRaw, sourceDecimals)
              : undefined,
          sponsoredBySystem,
          actualFeeSpentFormatted: sponsoredBySystem
            ? ethers.formatUnits(actualFeeWei, destNet.nativeCurrency.decimals)
            : undefined,
          nativeSymbol: destNet.nativeCurrency.symbol,
          gasStipend: gasStipend.sent ? gasStipend : undefined,
          explorerUrl: destNet.explorerUrl
            ? `${destNet.explorerUrl}/tx/${sendReceipt.hash}`
            : undefined,
        });
        return;
      }

      // Inspect destination contract bytecode to see if it supports mintWrapped / claimMintWithBridgeSignature
      const wrappedBytecode = await withRpcFallback(
        destNet.chainId,
        destNet.rpcUrl,
        (p) => p.getCode(destWrappedAddr),
        'wrapped-code-claim',
        9000
      );
      const lowerDestBytecode = wrappedBytecode.toLowerCase();
      const canMintOnDest =
        !registeredPair.isLinkedExistingPair &&
        (lowerDestBytecode.includes(CLAIM_MINT_SELECTOR) || lowerDestBytecode.includes('7d8d3ce6'));

      if (!canMintOnDest) {
        res.status(400).json({
          error: `Fondos disponibles insuficientes de ${registeredPair.wrappedSymbol} en la bóveda del puente en ${destNet.name} (disponible: ${ethers.formatUnits(heldWrappedBal, destWrappedDecimals)} ${registeredPair.wrappedSymbol}, requerido: ${ethers.formatUnits(netWrappedToDeliverRaw, destWrappedDecimals)} ${registeredPair.wrappedSymbol}).`,
        });
        return;
      }

      // Check if Admin enabled destination fee sponsorship on Chain B AND custody wallet has native currency
      // If so, system custody pays gas directly to deliver (mintWrapped) + sends one-time 100% native stipend!
      if (destNet.sponsorDestinationFee && !data.destFeeTxHash) {
        const mintFeeQuote = await withRpcFallback(
          destNet.chainId,
          destNet.rpcUrl,
          (p) =>
            estimateDestinationNetworkFee({
              destProvider: p,
              destNet,
              operation: 'deliver_wrapped',
              custodyAddress: custody.address,
              tokenAddress: destWrappedAddr,
              recipient: checksumRecipient,
              amountRaw: netWrappedToDeliverRaw,
            }),
          'sponsored-mint-fee-quote',
          12000
        );
        const mintSponsorship = await evaluateEvmDestinationFeeSponsorship({
          destNet,
          custodyAddress: custody.address,
          feeQuote: mintFeeQuote,
          nativeDeliveryPrincipalWei: 0n,
          recipient: checksumRecipient,
        });
        if (mintSponsorship.sponsoredBySystem) {
          const mintTx = await withRpcFallback(
            destNet.chainId,
            destNet.rpcUrl,
            (p) => {
              const signer = getInternalCustodySignerForRelease(p);
              const wc = new ethers.Contract(destWrappedAddr, WRAPPED_BRIDGE_WRITE_ABI, signer);
              return wc.mintWrapped(
                checksumRecipient,
                netWrappedToDeliverRaw,
                originTxBytes32
              ) as Promise<ethers.ContractTransactionResponse>;
            },
            'sponsored-mint-send',
            20000
          );
          const mintReceipt = await waitForTxReceiptSafe(
            destNet.chainId,
            destNet.rpcUrl,
            mintTx.hash
          );
          if (!mintReceipt || mintReceipt.status !== 1) {
            throw new Error('La acuñación patrocinada del token Wrapped destino falló on-chain.');
          }
          await finalizeBridgeFeeSettlement();
          const actualFeeWei = extractActualEvmFeeWei(mintReceipt, mintFeeQuote.estimatedFeeWei);
          const gasStipend = await sendEvmOneTimeGasStipendIfEligible({
            destNet,
            recipient: checksumRecipient,
            actualFeeWei,
            gasPriceWei: mintFeeQuote.gasPriceWei,
          });
          res.json({
            ok: true,
            direction: 'origin_to_wrapped',
            destinationTxHash: mintReceipt.hash,
            wrappedContractAddress: destWrappedAddr,
            netDeliveredFormatted: ethers.formatUnits(netWrappedToDeliverRaw, tokenDecimals),
            platformFeeDeductedFormatted:
              bridgeFee.includedDeductionRaw > 0n
                ? ethers.formatUnits(bridgeFee.includedDeductionRaw, tokenDecimals)
                : undefined,
            sponsoredBySystem: true,
            actualFeeSpentFormatted: ethers.formatUnits(
              actualFeeWei,
              destNet.nativeCurrency.decimals
            ),
            nativeSymbol: destNet.nativeCurrency.symbol,
            gasStipend: gasStipend.sent ? gasStipend : undefined,
            explorerUrl: destNet.explorerUrl
              ? `${destNet.explorerUrl}/tx/${mintReceipt.hash}`
              : undefined,
          });
          return;
        }
      }

      // PRIORITY 2: No sufficient locked balance held in destination custody (and not system-sponsored) ->
      // If Wrapped contract supports user-executed claimMintWithBridgeSignature, sign EIP-191 voucher
      // so the user claims directly on Chain B and pays 100% of Chain B network gas!
      if (lowerDestBytecode.includes(CLAIM_MINT_SELECTOR)) {
        await finalizeBridgeFeeSettlement();
        const messageHash = ethers.solidityPackedKeccak256(
          ['string', 'uint256', 'address', 'address', 'uint256', 'bytes32'],
          [
            'TERRABRIDGE_MINT_V1',
            destNet.chainId,
            destWrappedAddr,
            checksumRecipient,
            netWrappedToDeliverRaw,
            originTxBytes32,
          ]
        );
        const rawSig = await custodySigner.signMessage(ethers.getBytes(messageHash));
        const sig = ethers.Signature.from(rawSig);

        res.json({
          ok: true,
          direction: 'origin_to_wrapped',
          requiresUserClaim: true,
          wrappedContractAddress: destWrappedAddr,
          originTxBytes32,
          recipient: checksumRecipient,
          amountRaw: netWrappedToDeliverRaw.toString(),
          netDeliveredFormatted: ethers.formatUnits(netWrappedToDeliverRaw, tokenDecimals),
          platformFeeDeductedFormatted:
            bridgeFee.includedDeductionRaw > 0n
              ? ethers.formatUnits(bridgeFee.includedDeductionRaw, tokenDecimals)
              : undefined,
          signature: {
            v: sig.v,
            r: sig.r,
            s: sig.s,
          },
        });
        return;
      }

      // PRIORITY 3: Legacy Wrapped contract without claimMintWithBridgeSignature ->
      // User pays real Chain B gas fee first, then custodian mints 1:1
      const feeQuote = await withRpcFallback(
        destNet.chainId,
        destNet.rpcUrl,
        (p) =>
          estimateDestinationNetworkFee({
            destProvider: p,
            destNet,
            operation: 'deliver_wrapped',
            custodyAddress: custody.address,
            tokenAddress: destWrappedAddr,
            recipient: checksumRecipient,
            amountRaw: netWrappedToDeliverRaw,
          }),
        'legacy-mint-fee-quote',
        12000
      );

      if (!data.destFeeTxHash) {
        res.json({
          ok: true,
          direction: 'origin_to_wrapped',
          requiresDestFeePayment: true,
          wrappedContractAddress: destWrappedAddr,
          requiredFeeWei: feeQuote.estimatedFeeWei.toString(),
          requiredFeeFormatted: feeQuote.estimatedFeeFormatted,
          nativeSymbol: destNet.nativeCurrency.symbol,
        });
        return;
      }

      await verifyUserPaidDestFeeTx({
        destChainId: destNet.chainId,
        destRpcUrl: destNet.rpcUrl,
        destFeeTxHash: data.destFeeTxHash,
        custodyAddress: custody.address,
        minAcceptedFeeWei: feeQuote.minAcceptedFeeWei,
        nativeSymbol: destNet.nativeCurrency.symbol,
        nativeDecimals: destNet.nativeCurrency.decimals,
      });

      const mintTx = await withRpcFallback(
        destNet.chainId,
        destNet.rpcUrl,
        (p) => {
          const signer = getInternalCustodySignerForRelease(p);
          const wc = new ethers.Contract(destWrappedAddr, WRAPPED_BRIDGE_WRITE_ABI, signer);
          return wc.mintWrapped(
            checksumRecipient,
            netWrappedToDeliverRaw,
            originTxBytes32
          ) as Promise<ethers.ContractTransactionResponse>;
        },
        'legacy-mint-send',
        20000
      );
      const mintReceipt = await waitForTxReceiptSafe(
        destNet.chainId,
        destNet.rpcUrl,
        mintTx.hash
      );
      if (!mintReceipt || mintReceipt.status !== 1) {
        throw new Error('La acuñación del token Wrapped destino falló on-chain.');
      }

      markDestFeeTxProcessed(data.destFeeTxHash);
      await finalizeBridgeFeeSettlement();

      res.json({
        ok: true,
        direction: 'origin_to_wrapped',
        destinationTxHash: mintReceipt.hash,
        wrappedContractAddress: destWrappedAddr,
        netDeliveredFormatted: ethers.formatUnits(netWrappedToDeliverRaw, tokenDecimals),
        platformFeeDeductedFormatted:
          bridgeFee.includedDeductionRaw > 0n
            ? ethers.formatUnits(bridgeFee.includedDeductionRaw, tokenDecimals)
            : undefined,
        explorerUrl: destNet.explorerUrl
          ? `${destNet.explorerUrl}/tx/${mintReceipt.hash}`
          : undefined,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error ejecutando el intercambio directo entre cadenas.',
      });
    }
  });

  app.post('/api/bridge/verify-lock', async (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        sourceChainId: number;
        destinationChainId: number;
        assetKind: 'native' | 'erc20';
        tokenAddress?: string;
        symbol: string;
        name: string;
        decimals: number;
        txHash: string;
        userAddress: string;
      }>(req.body, true);

      const custody = getInternalCustodyPublicInfo();
      if (!custody.integrityValid || !custody.address) {
        res.status(500).json({ error: 'Integridad de la bóveda interna comprometida.' });
        return;
      }

      const sourceNet = getNetworkByChainId(Number(data.sourceChainId));
      const destNet = getNetworkByChainId(Number(data.destinationChainId));
      if (!sourceNet || !destNet) {
        res.status(404).json({ error: 'Red de origen o destino no encontrada.' });
        return;
      }

      if (isLockTxAlreadyProcessed(data.txHash)) {
        res.json({ ok: true, alreadyRecorded: true });
        return;
      }

      const { receipt, tx } = await fetchConfirmedTxAndReceipt(
        sourceNet.chainId,
        sourceNet.rpcUrl,
        data.txHash,
        20000
      );

      if (!receipt || receipt.status !== 1 || !tx) {
        res.status(400).json({ error: 'La transacción de bloqueo aún no está confirmada o falló on-chain.' });
        return;
      }

      let verifiedAmount = 0n;
      let normalizedToken = 'NATIVE';

      if (data.assetKind === 'native') {
        if (!tx.to || tx.to.toLowerCase() !== custody.address.toLowerCase()) {
          res.status(400).json({
            error: 'La transacción nativa no envió los fondos a la wallet interna de bloqueo.',
          });
          return;
        }
        verifiedAmount = tx.value;
      } else {
        if (!data.tokenAddress || !ethers.isAddress(data.tokenAddress)) {
          res.status(400).json({ error: 'Dirección de token ERC-20 inválida.' });
          return;
        }
        normalizedToken = ethers.getAddress(data.tokenAddress);
        for (const log of receipt.logs) {
          if (
            log.address.toLowerCase() === normalizedToken.toLowerCase() &&
            log.topics[0] === ERC20_TRANSFER_TOPIC &&
            log.topics.length >= 3
          ) {
            const toAddr = ethers.getAddress(`0x${log.topics[2].slice(-40)}`);
            if (toAddr.toLowerCase() === custody.address.toLowerCase()) {
              verifiedAmount += BigInt(log.data);
            }
          }
        }
        if (verifiedAmount <= 0n) {
          res.status(400).json({
            error: 'No se encontró un evento Transfer ERC-20 hacia la wallet interna de bloqueo.',
          });
          return;
        }
      }

      const lockedRecord = recordVerifiedAssetLock({
        chainId: sourceNet.chainId,
        chainName: sourceNet.name,
        assetKind: data.assetKind,
        tokenAddress: normalizedToken,
        symbol: data.symbol,
        name: data.name,
        decimals: Number(data.decimals) || 18,
        amountRaw: verifiedAmount,
        txHash: data.txHash,
        userAddress: data.userAddress,
        destinationChainId: destNet.chainId,
        destinationChainName: destNet.name,
      });

      res.json({ ok: true, lockedRecord });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error verificando el bloqueo en la wallet interna.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 6C. REAL SOLANA BRIDGE ENDPOINTS (PHANTOM OR METAMASK FEE PAYMENT)
   * ------------------------------------------------------------------------ */
  app.post('/api/solana/balance', async (req, res) => {
    try {
      const { chainId, address } = req.body as { chainId?: number; address?: string };
      if (!address || !isValidSolanaAddress(address)) {
        res.status(400).json({ error: 'Dirección Solana Base58 inválida.' });
        return;
      }
      const net = getNetworkByChainId(Number(chainId || 101));
      const rpcUrl = net?.rpcUrl || 'https://api.mainnet-beta.solana.com';
      const bal = await getSolanaBalanceAndSlot(rpcUrl, address.trim());
      res.json({
        address: address.trim(),
        lamports: bal.lamports.toString(),
        balanceFormatted: bal.balanceFormatted,
        slot: bal.slot,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error consultando saldo en Solana.',
      });
    }
  });

  app.post('/api/solana/build-transfer', async (req, res) => {
    try {
      const { chainId, fromAddress, toAddress, assetKind, mintAddress, amountRaw } = req.body as {
        chainId?: number;
        fromAddress?: string;
        toAddress?: string;
        assetKind?: 'native' | 'erc20';
        mintAddress?: string;
        amountRaw?: string;
      };
      if (!fromAddress || !toAddress || !isValidSolanaAddress(fromAddress) || !isValidSolanaAddress(toAddress)) {
        res.status(400).json({ error: 'Direcciones Solana origen y destino válidas requeridas.' });
        return;
      }
      const amt = BigInt(amountRaw || '0');
      if (amt <= 0n) {
        res.status(400).json({ error: 'El monto debe ser mayor a cero.' });
        return;
      }
      const net = getNetworkByChainId(Number(chainId || 101));
      const rpcUrl = net?.rpcUrl || 'https://api.mainnet-beta.solana.com';
      const built = await buildUnsignedSolanaTransferTx(rpcUrl, {
        fromAddress: fromAddress.trim(),
        toAddress: toAddress.trim(),
        assetKind: assetKind === 'erc20' ? 'erc20' : 'native',
        mintAddress: mintAddress?.trim(),
        amountRaw: amt,
      });
      res.json(built);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo construir la transacción en Solana.',
      });
    }
  });

  app.post('/api/solana/broadcast', async (req, res) => {
    try {
      const { chainId, signedTxBase64 } = req.body as {
        chainId?: number;
        signedTxBase64?: string;
      };
      if (!signedTxBase64) {
        res.status(400).json({ error: 'Transacción firmada en Base64 requerida.' });
        return;
      }
      const net = getNetworkByChainId(Number(chainId || 101));
      const rpcUrl = net?.rpcUrl || 'https://api.mainnet-beta.solana.com';
      const sent = await broadcastSignedSolanaTx(rpcUrl, signedTxBase64);
      res.json({ ok: true, signature: sent.signature });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error enviando la transacción firmada a Solana.',
      });
    }
  });

  app.post('/api/solana/estimate-token-rent', async (req, res) => {
    try {
      const { chainId, ...configBody } = req.body as {
        chainId?: number;
        programStandard?: 'token-2022' | 'spl-token';
        name?: string;
        symbol?: string;
        description?: string;
        logoUri?: string;
        decimals?: number;
        initialSupply?: string;
        revokeMintAuthority?: boolean;
        enableFreezeAuthority?: boolean;
        immutableMetadata?: boolean;
        transferFeeEnabled?: boolean;
        transferFeeBps?: number;
        mintCloseAuthority?: boolean;
        permanentDelegate?: boolean;
        nonTransferable?: boolean;
        defaultAccountFrozen?: boolean;
      };
      const net = getNetworkByChainId(Number(chainId || 101));
      const effectiveChainId = net?.chainId || Number(chainId || 101);
      const rpcUrl = net?.rpcUrl || 'https://api.mainnet-beta.solana.com';
      const creationFee = getEffectiveCreationFeeForChain(effectiveChainId);
      const platformFeeLamports =
        creationFee && Number(creationFee.tokenCreationFee) > 0 && creationFee.feeRecipientAddress
          ? ethers.parseUnits(creationFee.tokenCreationFee, 9)
          : 0n;
      const platformFeeRecipient =
        platformFeeLamports > 0n ? creationFee?.feeRecipientAddress || '' : '';
      const publicBaseUrl = extractPublicHttpsBaseUrl({
        protocol: String(req.headers['x-forwarded-proto'] || req.protocol || 'https'),
        host: String(req.headers['x-forwarded-host'] || req.headers.host || ''),
      });
      const estimate = await estimateSolanaTokenCreationRent(rpcUrl, {
        ...configBody,
        publicBaseUrl,
        platformFeeLamports,
        platformFeeRecipient,
      });
      res.json(estimate);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo estimar el costo de renta en Solana.',
      });
    }
  });

  // Public CORS-enabled Metaplex Token Metadata JSON endpoints (used by Phantom, Solflare & Solscan)
  const serveSolanaMetadataJson = (req: express.Request, res: express.Response) => {
    const rawParam = String(req.params.mintAddress || '').replace(/\.json$/i, '').trim();
    const record = getSolanaTokenMetadata(rawParam);
    if (!record) {
      res.status(404).json({ error: 'Metadatos del token Solana no encontrados.' });
      return;
    }
    const payload: Record<string, unknown> = {
      name: record.name,
      symbol: record.symbol,
      description: record.description || `${record.name} (${record.symbol})`,
      image: record.image || '',
    };
    if (record.projectUrl) {
      payload.external_url = record.projectUrl;
    }
    const extensions: Record<string, string> = {};
    if (record.projectUrl) extensions.website = record.projectUrl;
    if (record.telegramUrl) extensions.telegram = record.telegramUrl;
    if (record.discordUrl) extensions.discord = record.discordUrl;
    if (record.xUrl) extensions.twitter = record.xUrl;
    if (Object.keys(extensions).length > 0) {
      payload.extensions = extensions;
    }
    if (record.image) {
      payload.properties = {
        files: [{ uri: record.image, type: 'image/png' }],
        category: 'image',
      };
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json(payload);
  };
  app.get('/m/:mintAddress', serveSolanaMetadataJson);
  app.get('/api/solana/metadata/:mintAddress', serveSolanaMetadataJson);

  app.post('/api/solana/build-create-token', async (req, res) => {
    try {
      const factoryState = getTokenFactoryState();
      if (factoryState.settings.limitReached) {
        res.status(403).json({
          error: `Se alcanzó el límite total de creación de tokens en la plataforma (${factoryState.settings.createdCount}/${factoryState.settings.maxTokensLimit}).`,
        });
        return;
      }

      const body = req.body as {
        chainId?: number;
        payerAddress?: string;
        programStandard?: 'token-2022' | 'spl-token';
        name?: string;
        symbol?: string;
        description?: string;
        logoUri?: string;
        projectUrl?: string;
        telegramUrl?: string;
        discordUrl?: string;
        xUrl?: string;
        decimals?: number;
        initialSupply?: string;
        recipientAddress?: string;
        revokeMintAuthority?: boolean;
        enableFreezeAuthority?: boolean;
        immutableMetadata?: boolean;
        transferFeeEnabled?: boolean;
        transferFeeBps?: number;
        maxTransferFee?: string;
        withdrawFeeAuthority?: string;
        mintCloseAuthority?: boolean;
        permanentDelegate?: boolean;
        nonTransferable?: boolean;
        defaultAccountFrozen?: boolean;
      };
      if (!body.payerAddress || !isValidSolanaAddress(body.payerAddress)) {
        res.status(400).json({ error: 'Dirección pagadora de Phantom Wallet inválida (Base58).' });
        return;
      }
      if (body.recipientAddress?.trim() && !isValidSolanaAddress(body.recipientAddress.trim())) {
        res.status(400).json({ error: 'Dirección receptora Solana inválida (Base58).' });
        return;
      }
      if (
        body.transferFeeEnabled &&
        body.withdrawFeeAuthority?.trim() &&
        !isValidSolanaAddress(body.withdrawFeeAuthority.trim())
      ) {
        res.status(400).json({
          error: 'Dirección de autoridad de retiro de comisiones inválida (Base58).',
        });
        return;
      }
      const net = getNetworkByChainId(Number(body.chainId || 101));
      const effectiveChainId = net?.chainId || Number(body.chainId || 101);
      const rpcUrl = net?.rpcUrl || 'https://api.mainnet-beta.solana.com';
      const creationFee = getEffectiveCreationFeeForChain(effectiveChainId);
      const platformFeeLamports =
        creationFee && Number(creationFee.tokenCreationFee) > 0
          ? ethers.parseUnits(creationFee.tokenCreationFee, 9)
          : 0n;
      if (
        platformFeeLamports > 0n &&
        (!creationFee?.feeRecipientAddress || !isValidSolanaAddress(creationFee.feeRecipientAddress))
      ) {
        res.status(400).json({
          error:
            'El administrador configuró una comisión adicional en Solana pero falta una dirección receptora Solana Base58 válida.',
        });
        return;
      }
      const platformFeeRecipient =
        platformFeeLamports > 0n ? creationFee?.feeRecipientAddress || '' : '';
      const publicBaseUrl = extractPublicHttpsBaseUrl({
        protocol: String(req.headers['x-forwarded-proto'] || req.protocol || 'https'),
        host: String(req.headers['x-forwarded-host'] || req.headers.host || ''),
      });
      const built = await buildUnsignedSolanaCreateTokenTx(rpcUrl, {
        payerAddress: body.payerAddress.trim(),
        programStandard: body.programStandard === 'spl-token' ? 'spl-token' : 'token-2022',
        name: (body.name || 'Bless Solana Token').trim(),
        symbol: (body.symbol || 'BSOL').trim().toUpperCase(),
        description: (body.description || '').trim(),
        logoUri: (body.logoUri || '').trim(),
        projectUrl: (body.projectUrl || '').trim(),
        telegramUrl: (body.telegramUrl || '').trim(),
        discordUrl: (body.discordUrl || '').trim(),
        xUrl: (body.xUrl || '').trim(),
        publicBaseUrl,
        decimals: Number(body.decimals ?? 9),
        initialSupply: String(body.initialSupply || '1000000'),
        recipientAddress: body.recipientAddress?.trim() || undefined,
        revokeMintAuthority: Boolean(body.revokeMintAuthority),
        enableFreezeAuthority: Boolean(body.enableFreezeAuthority),
        immutableMetadata: Boolean(body.immutableMetadata),
        transferFeeEnabled: Boolean(body.transferFeeEnabled),
        transferFeeBps: Number(body.transferFeeBps ?? 100),
        maxTransferFee: body.maxTransferFee ? String(body.maxTransferFee) : undefined,
        withdrawFeeAuthority: body.withdrawFeeAuthority?.trim() || undefined,
        mintCloseAuthority: Boolean(body.mintCloseAuthority),
        permanentDelegate: Boolean(body.permanentDelegate),
        nonTransferable: Boolean(body.nonTransferable),
        defaultAccountFrozen: Boolean(body.defaultAccountFrozen),
        platformFeeLamports,
        platformFeeRecipient,
      });
      res.json(built);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo preparar la transacción de creación del token en Solana.',
      });
    }
  });

  app.post('/api/solana/verify-token-mint', async (req, res) => {
    try {
      const { chainId, mintAddress, recipientAddress } = req.body as {
        chainId?: number;
        mintAddress?: string;
        recipientAddress?: string;
      };
      if (!mintAddress || !isValidSolanaAddress(mintAddress)) {
        res.status(400).json({ error: 'Dirección Mint Solana inválida.' });
        return;
      }
      if (!recipientAddress || !isValidSolanaAddress(recipientAddress)) {
        res.status(400).json({ error: 'Dirección receptora Solana inválida.' });
        return;
      }
      const net = getNetworkByChainId(Number(chainId || 101));
      const rpcUrl = net?.rpcUrl || 'https://api.mainnet-beta.solana.com';
      const verified = await verifyCreatedSolanaTokenOnChain(
        rpcUrl,
        mintAddress.trim(),
        recipientAddress.trim()
      );
      res.json(verified);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo verificar el token recién creado en Solana.',
      });
    }
  });

  app.post('/api/solana/estimate-program-rent', async (req, res) => {
    try {
      const { chainId, bytecodeLength } = req.body as {
        chainId?: number;
        bytecodeLength?: number;
      };
      if (!bytecodeLength || Number(bytecodeLength) < 64) {
        res.status(400).json({ error: 'Tamaño de binario ELF (.so) inválido.' });
        return;
      }
      const net = getNetworkByChainId(Number(chainId || 101));
      const effectiveChainId = net?.chainId || Number(chainId || 101);
      const rpcUrl = net?.rpcUrl || 'https://api.mainnet-beta.solana.com';
      const creationFee = getEffectiveCreationFeeForChain(effectiveChainId);
      const platformFeeLamports =
        creationFee && Number(creationFee.contractCreationFee) > 0 && creationFee.feeRecipientAddress
          ? ethers.parseUnits(creationFee.contractCreationFee, 9)
          : 0n;
      const platformFeeRecipient =
        platformFeeLamports > 0n ? creationFee?.feeRecipientAddress || '' : '';
      const estimate = await estimateSolanaProgramDeployRent(rpcUrl, Number(bytecodeLength), {
        lamports: platformFeeLamports,
        recipient: platformFeeRecipient,
      });
      res.json(estimate);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo estimar la renta del programa Solana.',
      });
    }
  });

  app.post('/api/solana/build-program-deploy', async (req, res) => {
    try {
      const { chainId, payerAddress, elfBytesBase64, immutable } = req.body as {
        chainId?: number;
        payerAddress?: string;
        elfBytesBase64?: string;
        immutable?: boolean;
      };
      if (!payerAddress || !isValidSolanaAddress(payerAddress)) {
        res.status(400).json({ error: 'Dirección pagadora de Phantom Wallet inválida (Base58).' });
        return;
      }
      if (!elfBytesBase64 || typeof elfBytesBase64 !== 'string') {
        res.status(400).json({ error: 'Debes cargar un archivo binario compilado (.so).' });
        return;
      }
      const net = getNetworkByChainId(Number(chainId || 101));
      const effectiveChainId = net?.chainId || Number(chainId || 101);
      const rpcUrl = net?.rpcUrl || 'https://api.mainnet-beta.solana.com';
      const creationFee = getEffectiveCreationFeeForChain(effectiveChainId);
      const platformFeeLamports =
        creationFee && Number(creationFee.contractCreationFee) > 0
          ? ethers.parseUnits(creationFee.contractCreationFee, 9)
          : 0n;
      if (
        platformFeeLamports > 0n &&
        (!creationFee?.feeRecipientAddress || !isValidSolanaAddress(creationFee.feeRecipientAddress))
      ) {
        res.status(400).json({
          error:
            'El administrador configuró una comisión adicional para contratos en Solana pero falta una dirección receptora Solana Base58 válida.',
        });
        return;
      }
      const platformFeeRecipient =
        platformFeeLamports > 0n ? creationFee?.feeRecipientAddress || '' : '';
      const built = await buildSolanaProgramDeployTxs(rpcUrl, {
        payerAddress: payerAddress.trim(),
        elfBytesBase64,
        immutable: Boolean(immutable),
        platformFeeLamports,
        platformFeeRecipient,
      });
      res.json(built);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo preparar el despliegue BPF en Solana.',
      });
    }
  });

  app.post('/api/solana/inspect-program', async (req, res) => {
    try {
      const { chainId, programId } = req.body as {
        chainId?: number;
        programId?: string;
      };
      if (!programId || !isValidSolanaAddress(programId)) {
        res.status(400).json({ error: 'Program ID o dirección de cuenta Solana inválida (Base58).' });
        return;
      }
      const net = getNetworkByChainId(Number(chainId || 101));
      const rpcUrl = net?.rpcUrl || 'https://api.mainnet-beta.solana.com';
      const report = await inspectSolanaProgramOnChain(rpcUrl, programId.trim());
      res.json(report);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo consultar el programa on-chain en Solana.',
      });
    }
  });

  app.post('/api/solana/estimate-bridge-fee', async (req, res) => {
    try {
      const {
        sourceChainId,
        destinationChainId,
        feeWalletMode,
        destinationAssetKind,
        destinationTokenAddress,
        recipient,
        amountRaw,
      } = req.body as {
        sourceChainId?: number;
        destinationChainId?: number;
        feeWalletMode?: 'phantom' | 'metamask';
        destinationAssetKind?: 'native' | 'erc20';
        destinationTokenAddress?: string;
        recipient?: string;
        amountRaw?: string;
      };

      const sourceNet = getNetworkByChainId(Number(sourceChainId));
      const destNet = getNetworkByChainId(Number(destinationChainId));
      if (!sourceNet || !destNet) {
        res.status(404).json({ error: 'Red de origen o destino no encontrada.' });
        return;
      }
      const evmCustody = getInternalCustodyPublicInfo();
      const solCustody = getInternalSolanaCustodyPublicInfo();
      if (!evmCustody.integrityValid || !solCustody.integrityValid) {
        res.status(500).json({ error: 'Bóvedas internas de custodia no disponibles.' });
        return;
      }

      const mode = feeWalletMode === 'metamask' ? 'metamask' : 'phantom';
      const parsedAmountRaw = amountRaw ? BigInt(amountRaw) : 0n;

      if (isSolanaNetwork(destNet)) {
        // Destination is Solana: estimate real lamports (tx fee + ATA rent if needed)
        const solFee = await estimateSolanaDeliveryFeeLamports(destNet.rpcUrl, {
          assetKind: destinationAssetKind === 'erc20' ? 'erc20' : 'native',
          recipient: recipient && isValidSolanaAddress(recipient) ? recipient : undefined,
          mintAddress:
            destinationAssetKind === 'erc20' && destinationTokenAddress && isValidSolanaAddress(destinationTokenAddress)
              ? destinationTokenAddress
              : undefined,
        });

        const solSponsorship = await evaluateSolanaDestinationFeeSponsorship({
          destNet,
          solCustodyAddress: solCustody.address,
          estimatedFeeLamports: solFee.estimatedFeeLamports,
          nativeDeliveryPrincipalLamports:
            destinationAssetKind === 'native' ? parsedAmountRaw : 0n,
          recipient,
        });

        if (mode === 'phantom' || solSponsorship.sponsoredBySystem) {
          res.json({
            feePayMethod: 'solana',
            feeChainId: destNet.chainId,
            feeChainName: destNet.name,
            feeSymbol: destNet.nativeCurrency.symbol,
            feeDecimals: destNet.nativeCurrency.decimals,
            feeAmountRaw: solFee.estimatedFeeLamports.toString(),
            minAcceptedRaw: solFee.minAcceptedFeeLamports.toString(),
            feeAmountFormatted: solFee.estimatedFeeSolFormatted,
            feeRecipient: solCustody.address,
            needsAtaCreation: solFee.needsAtaCreation,
            sponsoredBySystem: solSponsorship.sponsoredBySystem,
            systemCanCoverFee: solSponsorship.systemCanCoverFee,
            stipendEligible: solSponsorship.stipendEligible,
            fallbackReason: solSponsorship.fallbackReason,
          });
          return;
        }

        // User chose MetaMask to pay the Solana destination fee on the paired EVM source chain!
        const evmFeeWei = await convertFeeBetweenChains({
          amountRaw: solFee.estimatedFeeLamports,
          fromSymbol: destNet.nativeCurrency.symbol,
          fromDecimals: destNet.nativeCurrency.decimals,
          toSymbol: sourceNet.nativeCurrency.symbol,
          toDecimals: sourceNet.nativeCurrency.decimals,
        });
        res.json({
          feePayMethod: 'evm',
          feeChainId: sourceNet.chainId,
          feeChainName: sourceNet.name,
          feeSymbol: sourceNet.nativeCurrency.symbol,
          feeDecimals: sourceNet.nativeCurrency.decimals,
          feeAmountRaw: evmFeeWei.toString(),
          minAcceptedRaw: ((evmFeeWei * 90n) / 100n).toString(),
          feeAmountFormatted: ethers.formatUnits(evmFeeWei, sourceNet.nativeCurrency.decimals),
          feeRecipient: evmCustody.address,
          needsAtaCreation: solFee.needsAtaCreation,
          sponsoredBySystem: false,
          systemCanCoverFee: solSponsorship.systemCanCoverFee,
          stipendEligible: solSponsorship.stipendEligible,
          fallbackReason: solSponsorship.fallbackReason,
        });
        return;
      }

      // Destination is EVM (and source is Solana): estimate real EVM destination gas
      const evmQuote = await withRpcFallback(
        destNet.chainId,
        destNet.rpcUrl,
        (destProvider) =>
          estimateDestinationNetworkFee({
            destProvider,
            destNet,
            operation:
              destinationAssetKind === 'native' ? 'release_native' : 'release_erc20',
            custodyAddress: evmCustody.address,
            tokenAddress:
              destinationAssetKind === 'erc20' && destinationTokenAddress && ethers.isAddress(destinationTokenAddress)
                ? destinationTokenAddress
                : undefined,
            recipient: recipient && ethers.isAddress(recipient) ? recipient : undefined,
            amountRaw: parsedAmountRaw > 0n ? parsedAmountRaw : undefined,
          }),
        'sol-to-evm-fee',
        12000
      );

      const evmSponsorship = await evaluateEvmDestinationFeeSponsorship({
        destNet,
        custodyAddress: evmCustody.address,
        feeQuote: evmQuote,
        nativeDeliveryPrincipalWei:
          destinationAssetKind === 'native' ? parsedAmountRaw : 0n,
        recipient,
      });

      if (mode === 'metamask' || evmSponsorship.sponsoredBySystem) {
        res.json({
          feePayMethod: 'evm',
          feeChainId: destNet.chainId,
          feeChainName: destNet.name,
          feeSymbol: destNet.nativeCurrency.symbol,
          feeDecimals: destNet.nativeCurrency.decimals,
          feeAmountRaw: evmQuote.estimatedFeeWei.toString(),
          minAcceptedRaw: evmQuote.minAcceptedFeeWei.toString(),
          feeAmountFormatted: evmQuote.estimatedFeeFormatted,
          feeRecipient: evmCustody.address,
          sponsoredBySystem: evmSponsorship.sponsoredBySystem,
          systemCanCoverFee: evmSponsorship.systemCanCoverFee,
          stipendEligible: evmSponsorship.stipendEligible,
          fallbackReason: evmSponsorship.fallbackReason,
        });
        return;
      }

      // User chose Phantom to pay the EVM destination gas fee in SOL on Solana!
      const solFeeLamports = await convertFeeBetweenChains({
        amountRaw: evmQuote.estimatedFeeWei,
        fromSymbol: destNet.nativeCurrency.symbol,
        fromDecimals: destNet.nativeCurrency.decimals,
        toSymbol: sourceNet.nativeCurrency.symbol,
        toDecimals: sourceNet.nativeCurrency.decimals,
      });
      res.json({
        feePayMethod: 'solana',
        feeChainId: sourceNet.chainId,
        feeChainName: sourceNet.name,
        feeSymbol: sourceNet.nativeCurrency.symbol,
        feeDecimals: sourceNet.nativeCurrency.decimals,
        feeAmountRaw: solFeeLamports.toString(),
        minAcceptedRaw: ((solFeeLamports * 90n) / 100n).toString(),
        feeAmountFormatted: ethers.formatUnits(solFeeLamports, sourceNet.nativeCurrency.decimals),
        feeRecipient: solCustody.address,
        sponsoredBySystem: false,
        systemCanCoverFee: evmSponsorship.systemCanCoverFee,
        stipendEligible: evmSponsorship.stipendEligible,
        fallbackReason: evmSponsorship.fallbackReason,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo calcular la tarifa real de red para Solana.',
      });
    }
  });

  app.post('/api/bridge/solana-swap', async (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        direction: 'origin_to_wrapped' | 'wrapped_to_origin';
        sourceChainId: number;
        destinationChainId: number;
        sourceTxHash: string;
        feeWalletMode: 'phantom' | 'metamask';
        feeTxHash?: string;
        feeChainId?: number;
        sourceAssetKind: 'native' | 'erc20';
        sourceTokenAddress: string;
        destinationAssetKind: 'native' | 'erc20';
        destinationTokenAddress: string;
        symbol: string;
        name: string;
        decimals: number;
        recipient: string;
        amountRaw: string;
        userAddress: string;
        sourceBridgeFeeTxHash?: string;
        destBridgeFeeTxHash?: string;
        destBridgeFeeChainId?: number;
      }>(req.body, true);

      const sourceNet = getNetworkByChainId(Number(data.sourceChainId));
      const destNet = getNetworkByChainId(Number(data.destinationChainId));
      if (!sourceNet || !destNet) {
        res.status(404).json({ error: 'Red de origen o destino no encontrada.' });
        return;
      }
      if (!sourceNet.active || sourceNet.showInBridge === false || !destNet.active || destNet.showInBridge === false) {
        res.status(403).json({ error: 'Una de las redes seleccionadas no está habilitada para el puente.' });
        return;
      }
      if (!isSolanaNetwork(sourceNet) && !isSolanaNetwork(destNet)) {
        res.status(400).json({ error: 'Usa /api/bridge/direct-swap para transferencias EVM a EVM.' });
        return;
      }

      const evmCustody = getInternalCustodyPublicInfo();
      const solCustody = getInternalSolanaCustodyPublicInfo();
      if (!evmCustody.integrityValid || !solCustody.integrityValid) {
        res.status(500).json({ error: 'Bóvedas internas de custodia no disponibles.' });
        return;
      }

      const requestedAmount = BigInt(data.amountRaw);
      if (requestedAmount <= 0n) {
        res.status(400).json({ error: 'El monto debe ser mayor a cero.' });
        return;
      }

      const tokenDecimals = Number(data.decimals) || (isSolanaNetwork(sourceNet) ? 9 : 18);
      const bridgeFee = calculateBridgeTransferFeeBreakdown({
        amountRaw: requestedAmount,
        decimals: tokenDecimals,
        sourceIsSolana: isSolanaNetwork(sourceNet),
        destIsSolana: isSolanaNetwork(destNet),
      });

      if (bridgeFee.feeActive) {
        if (bridgeFee.config.collectionMode === 'included_in_tx') {
          if (requestedAmount <= bridgeFee.includedDeductionRaw || bridgeFee.netDeliveredRaw <= 0n) {
            res.status(400).json({
              error: `El monto enviado (${ethers.formatUnits(requestedAmount, tokenDecimals)} ${data.symbol}) debe ser mayor al fee de transferencia configurado por el administrador (${ethers.formatUnits(bridgeFee.includedDeductionRaw, tokenDecimals)} ${data.symbol}). Si no se cubre el fee no se ejecuta la transacción.`,
            });
            return;
          }
        } else {
          if (bridgeFee.sourceFeeActive && bridgeFee.sourceFeeRaw > 0n) {
            await verifySeparateBridgeFeeTxOnChain({
              net: sourceNet,
              txHash: data.sourceBridgeFeeTxHash || '',
              expectedRecipient: bridgeFee.sourceFeeRecipient,
              assetKind: data.sourceAssetKind,
              tokenAddress:
                data.sourceAssetKind === 'erc20' ? data.sourceTokenAddress : undefined,
              minAmountRaw: bridgeFee.sourceFeeRaw,
              symbol: data.symbol,
              decimals: tokenDecimals,
              chainRoleLabel: 'cadena que envía',
            });
          }
          if (bridgeFee.destFeeActive && bridgeFee.destFeeRaw > 0n) {
            const paidOnSource = Number(data.destBridgeFeeChainId) === sourceNet.chainId;
            await verifySeparateBridgeFeeTxOnChain({
              net: paidOnSource ? sourceNet : destNet,
              txHash: data.destBridgeFeeTxHash || '',
              expectedRecipient: paidOnSource
                ? bridgeFee.sourceFeeRecipient
                : bridgeFee.destFeeRecipient,
              assetKind: paidOnSource ? data.sourceAssetKind : data.destinationAssetKind,
              tokenAddress: paidOnSource
                ? data.sourceAssetKind === 'erc20'
                  ? data.sourceTokenAddress
                  : undefined
                : data.destinationAssetKind === 'erc20'
                  ? data.destinationTokenAddress
                  : undefined,
              minAmountRaw: bridgeFee.destFeeRaw,
              symbol: data.symbol,
              decimals: tokenDecimals,
              chainRoleLabel: 'cadena que recibe',
            });
          }
        }
      }

      const effectiveSolBridgeDeliveryRaw =
        bridgeFee.feeActive && bridgeFee.config.collectionMode === 'included_in_tx'
          ? bridgeFee.netDeliveredRaw
          : requestedAmount;

      // Enforce Admin token allowlist
      const normalizedSourceToken =
        data.sourceAssetKind === 'native' ? 'NATIVE' : normalizeChainAddress(data.sourceTokenAddress);
      const registeredPair =
        data.direction === 'origin_to_wrapped'
          ? findWrappedMappingByOriginAndDest(sourceNet.chainId, normalizedSourceToken, destNet.chainId)
          : findWrappedMappingByWrappedContract(sourceNet.chainId, normalizedSourceToken, {
              originChainId: destNet.chainId,
            });

      if (!registeredPair || registeredPair.enabledForBridge === false) {
        res.status(403).json({
          error: 'Este token no está habilitado por el administrador para hacer puente en esta ruta.',
        });
        return;
      }

      const solSourceDecimals =
        data.direction === 'origin_to_wrapped'
          ? registeredPair.originDecimals || tokenDecimals
          : registeredPair.wrappedDecimals ?? registeredPair.originDecimals ?? tokenDecimals;
      const solDestDecimals =
        data.direction === 'origin_to_wrapped'
          ? registeredPair.wrappedDecimals ?? registeredPair.originDecimals ?? tokenDecimals
          : registeredPair.originDecimals || tokenDecimals;
      const scaledSolBridgeDeliveryRaw = scaleAmountBetweenDecimals(
        effectiveSolBridgeDeliveryRaw,
        solSourceDecimals,
        solDestDecimals
      );

      // 1. Verify source chain lock/return transaction on-chain
      let verifiedSourceAmount = 0n;
      if (isSolanaNetwork(sourceNet)) {
        const verified = await verifySolanaTransferTx(sourceNet.rpcUrl, {
          signature: data.sourceTxHash,
          expectedRecipient: solCustody.address,
          assetKind: data.sourceAssetKind,
          mintAddress: data.sourceAssetKind === 'erc20' ? normalizedSourceToken : undefined,
          maxWaitMs: 30000,
        });
        if (!verified.confirmed || verified.amountRaw < requestedAmount) {
          res.status(400).json({
            error: 'No se verificó on-chain en Solana la transferencia completa hacia la bóveda del puente.',
          });
          return;
        }
        verifiedSourceAmount = verified.amountRaw;
      } else {
        const { receipt, tx } = await fetchConfirmedTxAndReceipt(
          sourceNet.chainId,
          sourceNet.rpcUrl,
          data.sourceTxHash,
          25000
        );
        if (!receipt || receipt.status !== 1 || !tx) {
          res.status(400).json({ error: 'La transacción origen EVM no está confirmada o falló.' });
          return;
        }
        if (data.sourceAssetKind === 'native') {
          if (!tx.to || tx.to.toLowerCase() !== evmCustody.address.toLowerCase()) {
            res.status(400).json({ error: 'La transacción EVM no envió fondos a la wallet del puente.' });
            return;
          }
          verifiedSourceAmount = tx.value;
        } else {
          for (const log of receipt.logs) {
            if (log.address.toLowerCase() !== normalizedSourceToken.toLowerCase()) continue;
            if (log.topics[0] === UNWRAP_TOPIC) {
              const decoded = ethers.AbiCoder.defaultAbiCoder().decode(['uint256', 'uint256'], log.data);
              verifiedSourceAmount += BigInt(decoded[0]);
            } else if (log.topics[0] === ERC20_TRANSFER_TOPIC && log.topics.length >= 3) {
              const toAddr = ethers.getAddress(`0x${log.topics[2].slice(-40)}`);
              if (
                toAddr === ethers.ZeroAddress ||
                toAddr.toLowerCase() === evmCustody.address.toLowerCase()
              ) {
                verifiedSourceAmount += BigInt(log.data);
              }
            }
          }
        }
        if (verifiedSourceAmount < requestedAmount) {
          res.status(400).json({
            error: 'No se verificó el monto completo transferido hacia la wallet del puente.',
          });
          return;
        }
      }

      // Record lock if origin_to_wrapped
      if (data.direction === 'origin_to_wrapped' && !isLockTxAlreadyProcessed(data.sourceTxHash)) {
        recordVerifiedAssetLock({
          chainId: sourceNet.chainId,
          chainName: sourceNet.name,
          assetKind: data.sourceAssetKind,
          tokenAddress: normalizedSourceToken,
          symbol: data.symbol,
          name: data.name,
          decimals: Number(data.decimals) || (isSolanaNetwork(sourceNet) ? 9 : 18),
          amountRaw: verifiedSourceAmount,
          txHash: data.sourceTxHash,
          userAddress: data.userAddress,
          destinationChainId: destNet.chainId,
          destinationChainName: destNet.name,
        });
      }

      if (data.direction === 'wrapped_to_origin' && isReleaseReturnTxAlreadyProcessed(data.sourceTxHash)) {
        res.status(409).json({ error: 'Esta transacción de retorno ya fue procesada anteriormente.' });
        return;
      }

      // 2. Check destination-only system fee sponsorship (if configured in Admin AND custody has native currency)
      let sponsoredBySystem = false;
      let evmDestFeeQuoteForStipend: {
        gasLimit: bigint;
        gasPriceWei: bigint;
        estimatedFeeWei: bigint;
      } | null = null;

      if (!data.feeTxHash && destNet.sponsorDestinationFee) {
        if (isSolanaNetwork(destNet)) {
          const solFeeEst = await estimateSolanaDeliveryFeeLamports(destNet.rpcUrl, {
            assetKind: data.destinationAssetKind,
            recipient: isValidSolanaAddress(data.recipient) ? data.recipient.trim() : undefined,
            mintAddress:
              data.destinationAssetKind === 'erc20'
                ? data.direction === 'origin_to_wrapped'
                  ? registeredPair.wrappedContractAddress
                  : registeredPair.originTokenAddress
                : undefined,
          });
          const solSponsorship = await evaluateSolanaDestinationFeeSponsorship({
            destNet,
            solCustodyAddress: solCustody.address,
            estimatedFeeLamports: solFeeEst.estimatedFeeLamports,
            nativeDeliveryPrincipalLamports:
              data.destinationAssetKind === 'native' ? effectiveSolBridgeDeliveryRaw : 0n,
            recipient: data.recipient,
          });
          sponsoredBySystem = solSponsorship.sponsoredBySystem;
        } else {
          const evmFeeEst = await withRpcFallback(
            destNet.chainId,
            destNet.rpcUrl,
            (p) =>
              estimateDestinationNetworkFee({
                destProvider: p,
                destNet,
                operation:
                  data.destinationAssetKind === 'native'
                    ? 'release_native'
                    : data.direction === 'origin_to_wrapped'
                      ? 'deliver_wrapped'
                      : 'release_erc20',
                custodyAddress: evmCustody.address,
                tokenAddress:
                  data.destinationAssetKind === 'erc20'
                    ? data.direction === 'origin_to_wrapped'
                      ? registeredPair.wrappedContractAddress
                      : registeredPair.originTokenAddress
                    : undefined,
                recipient: ethers.isAddress(data.recipient) ? data.recipient : undefined,
                amountRaw: effectiveSolBridgeDeliveryRaw,
              }),
            'sol-swap-evm-sponsor-quote',
            12000
          );
          evmDestFeeQuoteForStipend = evmFeeEst;
          const evmSponsorship = await evaluateEvmDestinationFeeSponsorship({
            destNet,
            custodyAddress: evmCustody.address,
            feeQuote: evmFeeEst,
            nativeDeliveryPrincipalWei:
              data.destinationAssetKind === 'native' ? effectiveSolBridgeDeliveryRaw : 0n,
            recipient: data.recipient,
          });
          sponsoredBySystem = evmSponsorship.sponsoredBySystem;
        }
      }

      // If NOT sponsored by system, require and verify user-paid fee transaction (Phantom OR MetaMask)
      if (!sponsoredBySystem) {
        if (!data.feeTxHash) {
          res.status(400).json({
            error: 'Debes confirmar primero el pago de la tarifa de red con Phantom o MetaMask.',
          });
          return;
        }
        if (isDestFeeTxAlreadyProcessed(data.feeTxHash)) {
          res.status(400).json({ error: 'Esta transacción de pago de tarifa ya fue utilizada.' });
          return;
        }

        const feeNet = getNetworkByChainId(
          Number(
            data.feeChainId ||
              (data.feeWalletMode === 'phantom'
                ? isSolanaNetwork(destNet)
                  ? destNet.chainId
                  : sourceNet.chainId
                : isSolanaNetwork(destNet)
                  ? sourceNet.chainId
                  : destNet.chainId)
          )
        );
        if (!feeNet) {
          res.status(400).json({ error: 'Red de pago de tarifa inválida.' });
          return;
        }

        if (isSolanaNetwork(feeNet)) {
          const feeCheck = await verifySolanaTransferTx(feeNet.rpcUrl, {
            signature: data.feeTxHash,
            expectedRecipient: solCustody.address,
            assetKind: 'native',
            maxWaitMs: 30000,
          });
          if (!feeCheck.confirmed || feeCheck.amountRaw < 5000n) {
            res.status(400).json({
              error: 'No se confirmó el pago del fee en Solana desde Phantom Wallet.',
            });
            return;
          }
        } else {
          const { receipt: feeReceipt, tx: feeTx } = await fetchConfirmedTxAndReceipt(
            feeNet.chainId,
            feeNet.rpcUrl,
            data.feeTxHash,
            25000
          );
          if (
            !feeReceipt ||
            feeReceipt.status !== 1 ||
            !feeTx ||
            !feeTx.to ||
            feeTx.to.toLowerCase() !== evmCustody.address.toLowerCase() ||
            feeTx.value <= 0n
          ) {
            res.status(400).json({
              error: 'No se confirmó el pago del fee de red desde MetaMask hacia la bóveda del puente.',
            });
            return;
          }
        }
      }

      // 3. Deliver destination asset (prioritizing locked/held reserves first!)
      let destinationTxHash = '';
      let fromLockedSupply = false;
      let actualFeeSpentRaw = 0n;

      if (isSolanaNetwork(destNet)) {
        if (!isValidSolanaAddress(data.recipient)) {
          res.status(400).json({ error: 'Dirección destinataria en Solana inválida (Base58).' });
          return;
        }
        const solKeypair = getInternalSolanaCustodyKeypairForRelease();
        const delivered = await deliverSolanaAssetFromCustody(destNet.rpcUrl, solKeypair, {
          recipient: data.recipient.trim(),
          assetKind: data.destinationAssetKind,
          mintAddress:
            data.destinationAssetKind === 'erc20'
              ? data.direction === 'origin_to_wrapped'
                ? registeredPair.wrappedContractAddress
                : registeredPair.originTokenAddress
              : undefined,
          amountRaw: scaledSolBridgeDeliveryRaw,
          allowMintIfShort:
            !registeredPair.isLinkedExistingPair && data.direction === 'origin_to_wrapped',
        });
        destinationTxHash = delivered.signature;
        fromLockedSupply = delivered.fromLockedSupply;
        actualFeeSpentRaw = delivered.actualFeeSpentLamports;
      } else {
        if (!ethers.isAddress(data.recipient)) {
          res.status(400).json({ error: 'Dirección destinataria EVM inválida.' });
          return;
        }
        const checksumRecipient = ethers.getAddress(data.recipient);
        if (data.destinationAssetKind === 'native') {
          const releaseTx = await withRpcFallback(
            destNet.chainId,
            destNet.rpcUrl,
            (p) =>
              getInternalCustodySignerForRelease(p).sendTransaction({
                to: checksumRecipient,
                value: scaledSolBridgeDeliveryRaw,
              }),
            'sol-to-evm-release-native',
            20000
          );
          const releaseReceipt = await waitForTxReceiptSafe(destNet.chainId, destNet.rpcUrl, releaseTx.hash);
          if (!releaseReceipt || releaseReceipt.status !== 1) {
            throw new Error('La entrega nativa en la cadena EVM destino falló on-chain.');
          }
          destinationTxHash = releaseReceipt.hash;
          fromLockedSupply = true;
          actualFeeSpentRaw = extractActualEvmFeeWei(
            releaseReceipt,
            evmDestFeeQuoteForStipend?.estimatedFeeWei ?? 0n
          );
        } else {
          const targetEvmToken = ethers.getAddress(
            data.direction === 'origin_to_wrapped'
              ? registeredPair.wrappedContractAddress
              : registeredPair.originTokenAddress
          );
          const heldBal = await withRpcFallback(
            destNet.chainId,
            destNet.rpcUrl,
            (p) =>
              new ethers.Contract(targetEvmToken, WRAPPED_BRIDGE_WRITE_ABI, p).balanceOf(
                evmCustody.address
              ) as Promise<bigint>,
            'sol-to-evm-held-bal',
            10000
          ).catch(() => 0n);

          if (heldBal >= scaledSolBridgeDeliveryRaw) {
            const sendTx = await withRpcFallback(
              destNet.chainId,
              destNet.rpcUrl,
              (p) => {
                const signer = getInternalCustodySignerForRelease(p);
                return new ethers.Contract(targetEvmToken, WRAPPED_BRIDGE_WRITE_ABI, signer).transfer(
                  checksumRecipient,
                  scaledSolBridgeDeliveryRaw
                ) as Promise<ethers.ContractTransactionResponse>;
              },
              'sol-to-evm-transfer',
              20000
            );
            const sendReceipt = await waitForTxReceiptSafe(destNet.chainId, destNet.rpcUrl, sendTx.hash);
            if (!sendReceipt || sendReceipt.status !== 1) {
              throw new Error('La entrega ERC-20 desde fondos bloqueados falló on-chain.');
            }
            destinationTxHash = sendReceipt.hash;
            fromLockedSupply = true;
            actualFeeSpentRaw = extractActualEvmFeeWei(
              sendReceipt,
              evmDestFeeQuoteForStipend?.estimatedFeeWei ?? 0n
            );
          } else if (data.direction === 'origin_to_wrapped' && !registeredPair.isLinkedExistingPair) {
            const originHashBytes32 = ethers.id(data.sourceTxHash);
            const mintTx = await withRpcFallback(
              destNet.chainId,
              destNet.rpcUrl,
              (p) => {
                const signer = getInternalCustodySignerForRelease(p);
                return new ethers.Contract(targetEvmToken, WRAPPED_BRIDGE_WRITE_ABI, signer).mintWrapped(
                  checksumRecipient,
                  effectiveSolBridgeDeliveryRaw,
                  originHashBytes32
                ) as Promise<ethers.ContractTransactionResponse>;
              },
              'sol-to-evm-mint',
              20000
            );
            const mintReceipt = await waitForTxReceiptSafe(destNet.chainId, destNet.rpcUrl, mintTx.hash);
            if (!mintReceipt || mintReceipt.status !== 1) {
              throw new Error('La acuñación del token Wrapped en EVM destino falló on-chain.');
            }
            destinationTxHash = mintReceipt.hash;
            fromLockedSupply = false;
            actualFeeSpentRaw = extractActualEvmFeeWei(
              mintReceipt,
              evmDestFeeQuoteForStipend?.estimatedFeeWei ?? 0n
            );
          } else {
            res.status(400).json({
              error: `Suministro bloqueado insuficiente en ${destNet.name} para completar el retorno.`,
            });
            return;
          }
        }
      }

      if (data.feeTxHash) {
        markDestFeeTxProcessed(data.feeTxHash);
      }
      if (data.sourceBridgeFeeTxHash) {
        markBridgeTransferFeeTxProcessed(data.sourceBridgeFeeTxHash);
      }
      if (data.destBridgeFeeTxHash) {
        markBridgeTransferFeeTxProcessed(data.destBridgeFeeTxHash);
      }
      if (bridgeFee.includedDeductionRaw > 0n) {
        if (bridgeFee.sourceFeeActive && bridgeFee.sourceFeeRaw > 0n && bridgeFee.sourceFeeRecipient) {
          await forwardIncludedBridgeFeeFromCustodyBestEffort({
            net: sourceNet,
            recipient: bridgeFee.sourceFeeRecipient,
            assetKind: data.sourceAssetKind,
            tokenAddress:
              data.sourceAssetKind === 'erc20' ? normalizedSourceToken : undefined,
            feeAmountRaw: bridgeFee.sourceFeeRaw,
          });
        }
        if (bridgeFee.destFeeActive && bridgeFee.destFeeRaw > 0n && bridgeFee.destFeeRecipient) {
          await forwardIncludedBridgeFeeFromCustodyBestEffort({
            net: destNet,
            recipient: bridgeFee.destFeeRecipient,
            assetKind: data.destinationAssetKind,
            tokenAddress:
              data.destinationAssetKind === 'erc20'
                ? data.direction === 'origin_to_wrapped'
                  ? registeredPair.wrappedContractAddress
                  : registeredPair.originTokenAddress
                : undefined,
            feeAmountRaw: bridgeFee.destFeeRaw,
            allowMintWrapped: data.direction === 'origin_to_wrapped',
            originTxBytes32: ethers.id(data.sourceTxHash),
          });
        }
      }

      if (data.direction === 'wrapped_to_origin') {
        recordVerifiedAssetRelease({
          chainId: destNet.chainId,
          tokenAddress:
            data.destinationAssetKind === 'native' ? 'NATIVE' : registeredPair.originTokenAddress,
          amountRaw: requestedAmount,
          returnTxHash: data.sourceTxHash,
          releaseTxHash: destinationTxHash,
          recipient: data.recipient,
          returnChainId: sourceNet.chainId,
          returnChainName: sourceNet.name,
        });
      }

      // 4. If system sponsored the destination fee, send 100% of actual fee spent ONE TIME to recipient
      let gasStipend: {
        sent: boolean;
        txHash?: string;
        amountFormatted?: string;
        symbol?: string;
        explorerUrl?: string;
      } = { sent: false };

      if (sponsoredBySystem && actualFeeSpentRaw > 0n) {
        if (isSolanaNetwork(destNet)) {
          gasStipend = await sendSolanaOneTimeGasStipendIfEligible({
            destNet,
            recipient: data.recipient.trim(),
            actualFeeSpentLamports: actualFeeSpentRaw,
          });
        } else {
          gasStipend = await sendEvmOneTimeGasStipendIfEligible({
            destNet,
            recipient: data.recipient,
            actualFeeWei: actualFeeSpentRaw,
            gasPriceWei: evmDestFeeQuoteForStipend?.gasPriceWei ?? 1_000_000_000n,
          });
        }
      }

      const explorerUrl = destNet.explorerUrl
        ? `${destNet.explorerUrl}/tx/${destinationTxHash}`
        : undefined;

      res.json({
        ok: true,
        direction: data.direction,
        fromLockedSupply,
        destinationTxHash,
        wrappedContractAddress:
          data.direction === 'origin_to_wrapped'
            ? registeredPair.wrappedContractAddress
            : undefined,
        netDeliveredFormatted: ethers.formatUnits(effectiveSolBridgeDeliveryRaw, tokenDecimals),
        platformFeeDeductedFormatted:
          bridgeFee.includedDeductionRaw > 0n
            ? ethers.formatUnits(bridgeFee.includedDeductionRaw, tokenDecimals)
            : undefined,
        sponsoredBySystem,
        actualFeeSpentFormatted:
          sponsoredBySystem && actualFeeSpentRaw > 0n
            ? ethers.formatUnits(actualFeeSpentRaw, destNet.nativeCurrency.decimals)
            : undefined,
        nativeSymbol: destNet.nativeCurrency.symbol,
        gasStipend: gasStipend.sent ? gasStipend : undefined,
        explorerUrl,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error ejecutando el puente con Solana.',
      });
    }
  });

  app.post('/api/admin/solana-create-wrapped', requireAdminAuth, async (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        originChainId: number;
        originAssetKind: 'native' | 'erc20';
        originTokenAddress: string;
        originSymbol: string;
        originName: string;
        originDecimals: number;
        wrappedChainId: number;
        initialRecipient: string;
        initialAmountRaw: string;
        logoUri?: string;
        enabledForBridge?: boolean;
      }>(req.body, true);

      const originNet = getNetworkByChainId(Number(data.originChainId));
      const destNet = getNetworkByChainId(Number(data.wrappedChainId));
      if (!originNet || !destNet || !isSolanaNetwork(destNet)) {
        res.status(400).json({ error: 'La red destino debe ser Solana configurada en la plataforma.' });
        return;
      }
      if (!isValidSolanaAddress(data.initialRecipient)) {
        res.status(400).json({ error: 'La dirección receptora inicial en Solana no es válida.' });
        return;
      }

      const solKeypair = getInternalSolanaCustodyKeypairForRelease();
      const created = await createWrappedSplMintOnSolana(destNet.rpcUrl, solKeypair, {
        decimals: Math.min(Number(data.originDecimals) || 9, 9),
        initialRecipient: data.initialRecipient.trim(),
        initialAmountRaw: BigInt(data.initialAmountRaw || '0'),
      });

      const saved = registerWrappedTokenMapping({
        originChainId: originNet.chainId,
        originChainName: originNet.name,
        originAssetKind: data.originAssetKind,
        originTokenAddress: data.originAssetKind === 'native' ? 'NATIVE' : data.originTokenAddress,
        originSymbol: data.originSymbol,
        originName: data.originName,
        originDecimals: Math.min(Number(data.originDecimals) || 9, 9),
        wrappedChainId: destNet.chainId,
        wrappedChainName: destNet.name,
        wrappedContractAddress: created.mintAddress,
        wrappedSymbol: `w${data.originSymbol}`,
        wrappedName: `Wrapped ${data.originName}`,
        logoUri: (data.logoUri || '').trim(),
        enabledForBridge: data.enabledForBridge !== false,
      });

      res.json({
        ok: true,
        mintAddress: created.mintAddress,
        signature: created.signature,
        mapping: saved,
        wrappedMappings: getAllWrappedMappings(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error creando el token Wrapped SPL en Solana.',
      });
    }
  });

  app.get('/api/admin/custody-vault', requireAdminAuth, async (_req, res) => {
    try {
      const custody = getInternalCustodyPublicInfo();
      const solanaCustody = getInternalSolanaCustodyPublicInfo();
      const { networks } = readNetworksFileWithIntegrity();
      const rawLockedAssets = getAllLockedAssets();

      // Refresh live on-chain retained balances for every locked token in the bridge wallets
      const lockedAssets = await Promise.all(
        rawLockedAssets.map(async (asset) => {
          if (asset.assetKind !== 'erc20') return asset;
          const net = networks.find((n) => n.chainId === asset.chainId);
          if (!net) return asset;
          if (isSolanaNetwork(net) && solanaCustody.address && isValidSolanaAddress(asset.tokenAddress)) {
            try {
              const spl = await getSolanaSplTokenInfo(net.rpcUrl, asset.tokenAddress, solanaCustody.address);
              return {
                ...asset,
                availableLockedRaw: spl.userBalanceRaw,
                availableLockedFormatted: spl.userBalanceFormatted,
              };
            } catch {
              return asset;
            }
          }
          if (!custody.address || !ethers.isAddress(asset.tokenAddress)) {
            return asset;
          }
          try {
            const liveBal = await withRpcFallback(
              net.chainId,
              net.rpcUrl,
              (p) =>
                new ethers.Contract(asset.tokenAddress, ERC20_BALANCE_ABI, p).balanceOf(
                  custody.address
                ) as Promise<bigint>,
              `erc20-${asset.symbol}`,
              7000
            );
            return {
              ...asset,
              availableLockedRaw: liveBal.toString(),
              availableLockedFormatted: ethers.formatUnits(liveBal, asset.decimals),
            };
          } catch {
            return asset;
          }
        })
      );

      const liveChainBalances: CustodyLiveChainBalance[] = await Promise.all(
        networks.map(async (net): Promise<CustodyLiveChainBalance> => {
          if (isSolanaNetwork(net)) {
            try {
              if (!solanaCustody.address) throw new Error('Sin dirección Solana');
              const solBal = await getSolanaBalanceAndSlot(net.rpcUrl, solanaCustody.address);
              return {
                networkId: net.id,
                chainId: net.chainId,
                networkName: net.name,
                logoUri: net.logoUri,
                symbol: net.nativeCurrency.symbol,
                nativeBalanceFormatted: solBal.balanceFormatted,
                status: 'ok',
                explorerAddressUrl: net.explorerUrl
                  ? `${net.explorerUrl}/account/${solanaCustody.address}`
                  : undefined,
              };
            } catch {
              return {
                networkId: net.id,
                chainId: net.chainId,
                networkName: net.name,
                logoUri: net.logoUri,
                symbol: net.nativeCurrency.symbol,
                nativeBalanceFormatted: '0',
                status: 'error',
                explorerAddressUrl:
                  net.explorerUrl && solanaCustody.address
                    ? `${net.explorerUrl}/account/${solanaCustody.address}`
                    : undefined,
              };
            }
          }

          try {
            if (!custody.address) throw new Error('Sin dirección');
            const bal = await withRpcFallback(
              net.chainId,
              net.rpcUrl,
              (p) => p.getBalance(custody.address),
              net.shortName,
              7000
            );
            return {
              networkId: net.id,
              chainId: net.chainId,
              networkName: net.name,
              logoUri: net.logoUri,
              symbol: net.nativeCurrency.symbol,
              nativeBalanceFormatted: ethers.formatUnits(bal, net.nativeCurrency.decimals),
              status: 'ok',
              explorerAddressUrl: net.explorerUrl
                ? `${net.explorerUrl}/address/${custody.address}`
                : undefined,
            };
          } catch {
            return {
              networkId: net.id,
              chainId: net.chainId,
              networkName: net.name,
              logoUri: net.logoUri,
              symbol: net.nativeCurrency.symbol,
              nativeBalanceFormatted: '0',
              status: 'error',
              explorerAddressUrl: net.explorerUrl && custody.address
                ? `${net.explorerUrl}/address/${custody.address}`
                : undefined,
            };
          }
        })
      );

      const overview: AdminCustodyVaultOverview = {
        custodyAddress: custody.address,
        solanaCustodyAddress: solanaCustody.integrityValid ? solanaCustody.address : undefined,
        sealed: true,
        accessPolicy:
          'Dirección única y permanente de la aplicación (no cambia). Sus claves privadas (EVM y Solana) están cifradas en disco con AES-256-GCM + HMAC-SHA256 y solo pueden ser visualizadas por el administrador único tras confirmar su clave maestra.',
        encryptionScheme: 'AES-256-GCM + HMAC-SHA256',
        integrityValid: custody.integrityValid && solanaCustody.integrityValid,
        lockedAssets,
        liveChainBalances,
        fetchedAt: new Date().toISOString(),
      };
      res.json(overview);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error consultando la bóveda de activos bloqueados.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 6B. WEB3 ORDERBOOK EXCHANGE (ADMIN CONFIG + LIVE ON-CHAIN ORDERBOOK)
   * ------------------------------------------------------------------------ */
  app.get('/api/exchange/config', (_req, res) => {
    const { config, integrityValid } = readExchangeConfigWithIntegrity();
    res.json({
      integrityValid,
      buyFeeBps: config.buyFeeBps,
      sellFeeBps: config.sellFeeBps,
      feeRecipientAddress: config.feeRecipientAddress,
      contractsByChain: config.contractsByChain,
      pairs: config.pairs.filter((p) => p.active),
      updatedAt: config.updatedAt,
    });
  });

  app.get('/api/exchange/orderbook', async (req, res) => {
    try {
      const chainId = Number(req.query.chainId);
      const pairIdHex = String(req.query.pairIdHex || '').trim();
      const userAddressRaw = String(req.query.userAddress || '').trim();

      if (!Number.isFinite(chainId) || !pairIdHex || !/^0x[0-9a-fA-F]{64}$/.test(pairIdHex)) {
        res.status(400).json({ error: 'Parámetros chainId o pairIdHex inválidos.' });
        return;
      }

      const network = getNetworkByChainId(chainId);
      if (!network || isSolanaNetwork(network)) {
        res.status(404).json({ error: 'Red EVM no encontrada o no soportada para libro de órdenes EVM.' });
        return;
      }

      const { config } = readExchangeConfigWithIntegrity();
      const pair = config.pairs.find(
        (p) => p.chainId === chainId && p.pairIdHex.toLowerCase() === pairIdHex.toLowerCase()
      );
      if (!pair) {
        res.status(404).json({ error: 'Par de intercambio no configurado en esta red.' });
        return;
      }

      const chainContract = config.contractsByChain[String(chainId)];
      if (!chainContract || !ethers.isAddress(chainContract.contractAddress)) {
        res.json({
          contractDeployed: false,
          pairRegisteredOnChain: false,
          paused: false,
          buyFeeBps: config.buyFeeBps,
          sellFeeBps: config.sellFeeBps,
          feeRecipient: config.feeRecipientAddress,
          asks: [],
          bids: [],
          userOrders: [],
          trades: [],
        });
        return;
      }

      const contractAddress = ethers.getAddress(chainContract.contractAddress);
      const userChecksum =
        userAddressRaw && ethers.isAddress(userAddressRaw) ? ethers.getAddress(userAddressRaw) : null;
      const exchangeInterface = new ethers.Interface(BLESS_EXCHANGE_ABI);

      const toStrictBool = (val: unknown): boolean => {
        if (typeof val === 'boolean') return val;
        if (typeof val === 'number') return val !== 0;
        if (typeof val === 'bigint') return val !== 0n;
        if (typeof val === 'string') return val.trim().toLowerCase() === 'true' || val.trim() === '1';
        return Boolean(val);
      };

      const parseRawOrderStruct = (
        o: ethers.Result,
        fallbackOrderId: bigint
      ): ExchangeOnChainOrder => {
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
        const makerAddr = ethers.isAddress(makerRaw) ? ethers.getAddress(makerRaw) : ethers.ZeroAddress;
        const rawIsBuy = o.isBuy !== undefined ? o.isBuy : o[3];
        const rawActive = o.active !== undefined ? o.active : o[9];
        return {
          orderId: BigInt(o.id ?? o[0] ?? fallbackOrderId).toString(),
          pairIdHex: String(o.pairId ?? o[1] ?? pair.pairIdHex),
          maker: makerAddr,
          isBuy: toStrictBool(rawIsBuy),
          priceRaw: price.toString(),
          priceFormatted: ethers.formatUnits(price, 18),
          initialBaseRaw: initialBase.toString(),
          remainingBaseRaw: remainingBase.toString(),
          remainingBaseFormatted: ethers.formatUnits(remainingBase, pair.base.decimals),
          remainingQuoteRaw: remainingQuote.toString(),
          remainingQuoteFormatted: ethers.formatUnits(remainingQuote, pair.quote.decimals),
          filledPercent,
          createdAt: Number(o.createdAt ?? o[8] ?? 0),
          active: toStrictBool(rawActive),
        };
      };

      const result = await withRpcFallback(
        network.chainId,
        network.rpcUrl,
        async (provider) => {
          const code = await provider.getCode(contractAddress);
          if (code === '0x' || code.length <= 2) {
            return {
              contractDeployed: false,
              contractHasCancunMcopy: false,
              supportsPersonalVault: false,
              userVaultAddress: null as string | null,
              pairRegisteredOnChain: false,
              paused: false,
              buyFeeBps: config.buyFeeBps,
              sellFeeBps: config.sellFeeBps,
              feeRecipient: config.feeRecipientAddress,
              owner: '',
              latestBlock: 0,
              asks: [] as ExchangeOnChainOrder[],
              bids: [] as ExchangeOnChainOrder[],
              userOrders: [] as ExchangeOnChainOrder[],
              trades: [] as ExchangeOnChainTrade[],
            };
          }

          // Detect if an older deployed contract contains Cancun MCOPY (0x5e) which breaks ERC-20 Sell orders on pre-Cancun chains
          let contractHasCancunMcopy = false;
          try {
            const cleanHex = code.startsWith('0x') ? code.slice(2) : code;
            const buf = Buffer.from(cleanHex, 'hex');
            for (let i = 0; i < buf.length; ) {
              const op = buf[i];
              if (op >= 0x60 && op <= 0x7f) {
                i += 1 + (op - 0x5f);
                continue;
              }
              if (op === 0x5e) {
                contractHasCancunMcopy = true;
                break;
              }
              i += 1;
            }
          } catch {
            // ignore scan error
          }

          const exchange = new ethers.Contract(contractAddress, BLESS_EXCHANGE_ABI, provider);
          const [
            latestBlock,
            onChainBuyFee,
            onChainSellFee,
            onChainFeeRecipient,
            onChainPaused,
            onChainOwner,
            onChainPair,
            nextOrderIdBig,
            userVaultProbe,
          ] = await Promise.all([
            provider.getBlockNumber(),
            exchange.buyFeeBps().catch(() => BigInt(config.buyFeeBps)),
            exchange.sellFeeBps().catch(() => BigInt(config.sellFeeBps)),
            exchange.feeRecipient().catch(() => config.feeRecipientAddress || ethers.ZeroAddress),
            exchange.paused().catch(() => false),
            exchange.owner().catch(() => ethers.ZeroAddress),
            exchange.pairs(pair.pairIdHex).catch(() => null),
            exchange.nextOrderId().catch(() => 1n),
            exchange
              .userVaults(userChecksum || ethers.ZeroAddress)
              .then((addr: string) => ({ supported: true, addr: String(addr) }))
              .catch(() => ({ supported: false, addr: ethers.ZeroAddress })),
          ]);

          const supportsPersonalVault = Boolean(userVaultProbe?.supported);
          const userVaultAddress =
            supportsPersonalVault &&
            userChecksum &&
            userVaultProbe.addr &&
            ethers.isAddress(userVaultProbe.addr) &&
            userVaultProbe.addr.toLowerCase() !== ethers.ZeroAddress.toLowerCase()
              ? ethers.getAddress(userVaultProbe.addr)
              : null;

          const pairRegisteredOnChain = Boolean(onChainPair && onChainPair.exists && onChainPair.active);

          // Exhaustive multi-source order ID discovery:
          // Union of getPairOrderIds + getUserOrderIds + nextOrderId scan + recent OrderPlaced logs
          // Ensures NO existing or newly placed Sell/Buy order can ever be skipped by a stale/partial RPC response!
          const candidateIdSet = new Set<string>();
          let maxPairId = 0n;

          try {
            const rawIds = await exchange.getPairOrderIds(pair.pairIdHex);
            if (Array.isArray(rawIds)) {
              for (const rawId of rawIds) {
                const bid = BigInt(rawId);
                if (bid > 0n) {
                  candidateIdSet.add(bid.toString());
                  if (bid > maxPairId) maxPairId = bid;
                }
              }
            }
          } catch {
            // fallback sources below will recover all IDs
          }

          if (userChecksum) {
            try {
              const userIds = await exchange.getUserOrderIds(userChecksum);
              if (Array.isArray(userIds)) {
                for (const rawId of userIds) {
                  const bid = BigInt(rawId);
                  if (bid > 0n) candidateIdSet.add(bid.toString());
                }
              }
            } catch {
              // continue with other sources
            }
          }

          const nextOrderIdNum = Number(nextOrderIdBig || 1n);
          if (
            nextOrderIdNum > 1 &&
            (candidateIdSet.size === 0 ||
              nextOrderIdNum <= 400 ||
              maxPairId < BigInt(nextOrderIdNum - 1))
          ) {
            const scanStart = Math.max(1, nextOrderIdNum - 400);
            for (let oid = scanStart; oid < nextOrderIdNum; oid++) {
              candidateIdSet.add(String(oid));
            }
          }

          // Quick bounded scan of recent OrderPlaced logs as 4th safety net
          try {
            const placedFromBlock = Math.max(0, latestBlock - 4000);
            const placedFilter = exchange.filters.OrderPlaced(null, pair.pairIdHex);
            const placedLogs = await withTimeout(
              exchange.queryFilter(placedFilter, placedFromBlock, latestBlock),
              3500,
              'exchangeOrderPlacedLogs'
            );
            for (const plog of placedLogs.slice(-200)) {
              try {
                let parsedArgs: ethers.Result | null = null;
                if ('args' in plog && plog.args) {
                  parsedArgs = plog.args;
                } else {
                  const parsed = exchangeInterface.parseLog({
                    topics: [...plog.topics],
                    data: plog.data,
                  });
                  parsedArgs = parsed?.args || null;
                }
                if (parsedArgs) {
                  const oid = BigInt(parsedArgs.orderId ?? parsedArgs[0] ?? 0n);
                  if (oid > 0n) candidateIdSet.add(oid.toString());
                }
              } catch {
                // ignore non-matching log
              }
            }
          } catch {
            // some public RPCs restrict getLogs; contract storage sources above already cover all orders
          }

          const allSortedIds = Array.from(candidateIdSet)
            .map((s) => BigInt(s))
            .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

          // Keep up to newest 450 order IDs so older active Sell/Buy orders are never dropped
          const targetOrderIds = allSortedIds.slice(-450);

          const fetchSingleOrder = async (
            oid: bigint
          ): Promise<{ ok: true; order: ExchangeOnChainOrder } | { ok: false }> => {
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                const o = await exchange.orders(oid);
                const parsed = parseRawOrderStruct(o as ethers.Result, oid);
                if (parsed.orderId !== '0' && parsed.maker !== ethers.ZeroAddress) {
                  return { ok: true, order: parsed };
                }
                // Cross-check via getOrder in case primary struct read returned empty
                const o2 = await exchange.getOrder(oid);
                return { ok: true, order: parseRawOrderStruct(o2 as ethers.Result, oid) };
              } catch {
                try {
                  const o2 = await exchange.getOrder(oid);
                  return { ok: true, order: parseRawOrderStruct(o2 as ethers.Result, oid) };
                } catch {
                  if (attempt < 2) {
                    await sleepMs(attempt === 0 ? 180 : 450);
                  }
                }
              }
            }
            return { ok: false };
          };

          const fetchedMap = new Map<string, ExchangeOnChainOrder>();
          const failedIds: bigint[] = [];
          const batchSize = 4;

          for (let i = 0; i < targetOrderIds.length; i += batchSize) {
            const slice = targetOrderIds.slice(i, i + batchSize);
            const batch = await Promise.all(
              slice.map(async (oid) => ({ oid, res: await fetchSingleOrder(oid) }))
            );
            for (const { oid, res } of batch) {
              if (!res.ok) {
                failedIds.push(oid);
                continue;
              }
              const item = res.order;
              if (item.orderId === '0' || item.maker === ethers.ZeroAddress) continue;
              if (item.pairIdHex.toLowerCase() !== pair.pairIdHex.toLowerCase()) continue;
              fetchedMap.set(item.orderId, item);
            }
          }

          // Sequential retry pass for any rate-limited individual order IDs
          if (failedIds.length > 0) {
            let stillFailed = 0;
            for (const oid of failedIds) {
              await sleepMs(220);
              const retryRes = await fetchSingleOrder(oid);
              if (!retryRes.ok) {
                stillFailed += 1;
                continue;
              }
              const item = retryRes.order;
              if (item.orderId === '0' || item.maker === ethers.ZeroAddress) continue;
              if (item.pairIdHex.toLowerCase() !== pair.pairIdHex.toLowerCase()) continue;
              fetchedMap.set(item.orderId, item);
            }
            // If a significant portion failed and we got zero orders despite IDs existing, trigger RPC fallback
            if (stillFailed > 0 && fetchedMap.size === 0 && targetOrderIds.length > 0) {
              throw new Error('RPC rate limit reading on-chain orders (retrying fallback node)');
            }
          }

          const fetchedOrders = Array.from(fetchedMap.values());
          const activeOrders = fetchedOrders.filter(
            (o) => o.active && BigInt(o.remainingBaseRaw) > 0n
          );

          // Asks (Ventas): strict Price-Time Priority (FIFO) — lowest price first, then lowest orderId first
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

          // Bids (Compras): strict Price-Time Priority (FIFO) — highest price first, then lowest orderId first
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

          const userOrders = userChecksum
            ? fetchedOrders
                .filter((o) => o.maker.toLowerCase() === userChecksum.toLowerCase())
                .sort((a, b) => Number(BigInt(b.orderId) - BigInt(a.orderId)))
            : [];

          // Read real on-chain OrderFilled events with REAL blockchain block timestamps (bounded timeout so slow getLogs never blocks orderbook)
          const discoveredTrades: ExchangeOnChainTrade[] = [];
          try {
            const fromBlock = Math.max(0, latestBlock - 4000);
            const filter = exchange.filters.OrderFilled(null, pair.pairIdHex);
            const logs = await withTimeout(
              exchange.queryFilter(filter, fromBlock, latestBlock),
              4500,
              'exchangeOrderFilledLogs'
            );
            const recentLogs = logs.slice(-150);

            // Resolve real block timestamps (deduplicated per unique block number)
            const uniqueBlockNumbers = Array.from(new Set(recentLogs.map((l) => l.blockNumber)));
            const blockTimestampMap = new Map<number, number>();
            for (let bi = 0; bi < uniqueBlockNumbers.length; bi += 6) {
              const bSlice = uniqueBlockNumbers.slice(bi, bi + 6);
              await Promise.all(
                bSlice.map(async (bn) => {
                  try {
                    const blk = await provider.getBlock(bn);
                    if (blk && blk.timestamp) {
                      blockTimestampMap.set(bn, Number(blk.timestamp) * 1000);
                    }
                  } catch {
                    // ignore individual block lookup error
                  }
                })
              );
            }

            for (const log of recentLogs) {
              let parsedArgs: ethers.Result | null = null;
              if ('args' in log && log.args) {
                parsedArgs = log.args;
              } else {
                try {
                  const parsed = exchangeInterface.parseLog({
                    topics: [...log.topics],
                    data: log.data,
                  });
                  parsedArgs = parsed?.args || null;
                } catch {
                  parsedArgs = null;
                }
              }
              if (!parsedArgs) continue;
              const makerIsBuy = toStrictBool(
                parsedArgs.makerIsBuy !== undefined ? parsedArgs.makerIsBuy : parsedArgs[4]
              );
              const fillBaseRaw = BigInt(parsedArgs.fillBase ?? parsedArgs[6] ?? 0n);
              const fillQuoteRaw = BigInt(parsedArgs.fillQuote ?? parsedArgs[7] ?? 0n);
              const buyFeeRaw = (fillBaseRaw * BigInt(onChainBuyFee)) / 10000n;
              const sellFeeRaw = (fillQuoteRaw * BigInt(onChainSellFee)) / 10000n;
              const realTs = blockTimestampMap.get(log.blockNumber);
              if (!realTs) continue;
              discoveredTrades.push({
                txHash: log.transactionHash,
                logIndex: typeof log.index === 'number' ? log.index : 0,
                orderId: BigInt(parsedArgs.orderId ?? parsedArgs[0] ?? 0n).toString(),
                pairIdHex: String(parsedArgs.pairId ?? parsedArgs[1] ?? pair.pairIdHex),
                taker: ethers.getAddress(String(parsedArgs.taker ?? parsedArgs[2])),
                maker: ethers.getAddress(String(parsedArgs.maker ?? parsedArgs[3])),
                // If maker was Buy, taker sold; if maker was Sell, taker bought
                side: makerIsBuy ? 'sell' : 'buy',
                priceFormatted: ethers.formatUnits(BigInt(parsedArgs.price ?? parsedArgs[5] ?? 0n), 18),
                baseAmountFormatted: ethers.formatUnits(fillBaseRaw, pair.base.decimals),
                quoteAmountFormatted: ethers.formatUnits(fillQuoteRaw, pair.quote.decimals),
                buyFeeFormatted: ethers.formatUnits(buyFeeRaw, pair.base.decimals),
                sellFeeFormatted: ethers.formatUnits(sellFeeRaw, pair.quote.decimals),
                blockNumber: log.blockNumber,
                timestamp: realTs,
              });
            }
          } catch {
            // Some public RPCs restrict getLogs range; persisted verified trades + orderbook still load completely.
          }

          const trades =
            discoveredTrades.length > 0
              ? upsertExchangeTradesForPair(
                  network.chainId,
                  contractAddress,
                  pair.pairIdHex,
                  discoveredTrades
                )
              : getExchangeTradesForPair(network.chainId, contractAddress, pair.pairIdHex);

          return {
            contractDeployed: true,
            contractHasCancunMcopy,
            supportsPersonalVault,
            userVaultAddress,
            contractAddress,
            pairRegisteredOnChain,
            paused: Boolean(onChainPaused),
            buyFeeBps: Number(onChainBuyFee),
            sellFeeBps: Number(onChainSellFee),
            feeRecipient: String(onChainFeeRecipient),
            owner: String(onChainOwner),
            latestBlock,
            asks,
            bids,
            userOrders,
            trades,
          };
        },
        'exchangeOrderbook',
        24000
      );

      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error consultando el libro de órdenes on-chain.',
      });
    }
  });

  /**
   * Synchronize & verify real on-chain OrderFilled trade events from a freshly confirmed txHash.
   * Ensures candlesticks and recent trades reflect the exact block timestamp immediately.
   */
  app.post('/api/exchange/sync-tx', async (req, res) => {
    try {
      const chainId = Number(req.body?.chainId);
      const pairIdHex = String(req.body?.pairIdHex || '').trim();
      const txHash = String(req.body?.txHash || '').trim();

      if (
        !Number.isFinite(chainId) ||
        !/^0x[0-9a-fA-F]{64}$/.test(pairIdHex) ||
        !/^0x[0-9a-fA-F]{64}$/.test(txHash)
      ) {
        res.status(400).json({ error: 'Parámetros chainId, pairIdHex o txHash inválidos.' });
        return;
      }

      const network = getNetworkByChainId(chainId);
      if (!network || isSolanaNetwork(network)) {
        res.status(404).json({ error: 'Red EVM no encontrada.' });
        return;
      }

      const { config } = readExchangeConfigWithIntegrity();
      const pair = config.pairs.find(
        (p) => p.chainId === chainId && p.pairIdHex.toLowerCase() === pairIdHex.toLowerCase()
      );
      const chainContract = config.contractsByChain[String(chainId)];
      if (!pair || !chainContract || !ethers.isAddress(chainContract.contractAddress)) {
        res.status(404).json({ error: 'Par o contrato del Exchange no configurado en esta red.' });
        return;
      }

      const contractAddress = ethers.getAddress(chainContract.contractAddress);
      const iface = new ethers.Interface(BLESS_EXCHANGE_ABI);

      const synced = await withRpcFallback(
        network.chainId,
        network.rpcUrl,
        async (provider) => {
          const receipt = await provider.getTransactionReceipt(txHash);
          if (!receipt || receipt.status !== 1) {
            return {
              blockNumber: 0,
              syncedCount: 0,
              trades: getExchangeTradesForPair(network.chainId, contractAddress, pair.pairIdHex),
            };
          }

          const blk = await provider.getBlock(receipt.blockNumber);
          const realTs = blk && blk.timestamp ? Number(blk.timestamp) * 1000 : Date.now();
          const exchange = new ethers.Contract(contractAddress, BLESS_EXCHANGE_ABI, provider);
          const [onChainBuyFee, onChainSellFee] = await Promise.all([
            exchange.buyFeeBps().catch(() => BigInt(config.buyFeeBps)),
            exchange.sellFeeBps().catch(() => BigInt(config.sellFeeBps)),
          ]);

          const newTrades: ExchangeOnChainTrade[] = [];
          for (const log of receipt.logs) {
            if (log.address.toLowerCase() !== contractAddress.toLowerCase()) continue;
            try {
              const parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
              if (!parsed || parsed.name !== 'OrderFilled') continue;
              const logPairId = String(parsed.args.pairId ?? parsed.args[1] ?? '');
              if (logPairId.toLowerCase() !== pair.pairIdHex.toLowerCase()) continue;
              const makerIsBuy = Boolean(
                parsed.args.makerIsBuy !== undefined ? parsed.args.makerIsBuy : parsed.args[4]
              );
              const fillBaseRaw = BigInt(parsed.args.fillBase ?? parsed.args[6] ?? 0n);
              const fillQuoteRaw = BigInt(parsed.args.fillQuote ?? parsed.args[7] ?? 0n);
              const buyFeeRaw = (fillBaseRaw * BigInt(onChainBuyFee)) / 10000n;
              const sellFeeRaw = (fillQuoteRaw * BigInt(onChainSellFee)) / 10000n;
              newTrades.push({
                txHash: receipt.hash,
                logIndex: typeof log.index === 'number' ? log.index : 0,
                orderId: BigInt(parsed.args.orderId ?? parsed.args[0] ?? 0n).toString(),
                pairIdHex: logPairId,
                taker: ethers.getAddress(String(parsed.args.taker ?? parsed.args[2])),
                maker: ethers.getAddress(String(parsed.args.maker ?? parsed.args[3])),
                side: makerIsBuy ? 'sell' : 'buy',
                priceFormatted: ethers.formatUnits(
                  BigInt(parsed.args.price ?? parsed.args[5] ?? 0n),
                  18
                ),
                baseAmountFormatted: ethers.formatUnits(fillBaseRaw, pair.base.decimals),
                quoteAmountFormatted: ethers.formatUnits(fillQuoteRaw, pair.quote.decimals),
                buyFeeFormatted: ethers.formatUnits(buyFeeRaw, pair.base.decimals),
                sellFeeFormatted: ethers.formatUnits(sellFeeRaw, pair.quote.decimals),
                blockNumber: receipt.blockNumber,
                timestamp: realTs,
              });
            } catch {
              // skip non-matching logs
            }
          }

          const allTrades =
            newTrades.length > 0
              ? upsertExchangeTradesForPair(
                  network.chainId,
                  contractAddress,
                  pair.pairIdHex,
                  newTrades
                )
              : getExchangeTradesForPair(network.chainId, contractAddress, pair.pairIdHex);

          return {
            blockNumber: receipt.blockNumber,
            syncedCount: newTrades.length,
            trades: allTrades,
          };
        },
        'exchangeSyncTx',
        12000
      );

      res.json({ ok: true, ...synced });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error sincronizando transacción del Exchange.',
      });
    }
  });

  app.get('/api/admin/exchange/config', requireAdminAuth, (_req, res) => {
    const { config, integrityValid } = readExchangeConfigWithIntegrity();
    const platformTokens = getPlatformTokenCatalog();
    res.json({
      config,
      integrityValid,
      platformTokens,
    });
  });

  app.post('/api/admin/exchange/fees', requireAdminAuth, (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        buyFeeBps: number;
        sellFeeBps: number;
        feeRecipientAddress?: string;
      }>(req.body, true);
      const saved = saveExchangeFees(data);
      res.json({ ok: true, config: saved });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error guardando comisiones del Exchange.',
      });
    }
  });

  app.post('/api/admin/exchange/contract', requireAdminAuth, async (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        chainId: number;
        contractAddress: string;
        compilerProfile?: SolidityCompilerProfile;
        deployTxHash?: string;
        deployedBy?: string;
      }>(req.body, true);

      const chainId = Number(data.chainId);
      const network = getNetworkByChainId(chainId);
      if (!network || isSolanaNetwork(network)) {
        res.status(404).json({ error: 'Red EVM no encontrada.' });
        return;
      }
      if (!ethers.isAddress(data.contractAddress)) {
        res.status(400).json({ error: 'Dirección de contrato Exchange inválida.' });
        return;
      }
      const checksumContract = ethers.getAddress(data.contractAddress);

      // Verify on-chain that the contract actually exists and implements BlessOrderBookExchange
      const verified = await withRpcFallback(
        network.chainId,
        network.rpcUrl,
        async (provider) => {
          const code = await provider.getCode(checksumContract);
          if (code === '0x' || code.length <= 2) {
            throw new Error(
              `No existe código de contrato desplegado en ${checksumContract} dentro de ${network.name}.`
            );
          }
          const c = new ethers.Contract(checksumContract, BLESS_EXCHANGE_ABI, provider);
          const [maxFee, ownerAddr, buyBps, sellBps] = await Promise.all([
            c.MAX_FEE_BPS().catch(() => null),
            c.owner().catch(() => null),
            c.buyFeeBps().catch(() => null),
            c.sellFeeBps().catch(() => null),
          ]);
          if (maxFee === null || !ownerAddr || buyBps === null || sellBps === null) {
            throw new Error(
              'El contrato indicado no responde a la interfaz verificada de BlessOrderBookExchange.'
            );
          }
          return {
            owner: ethers.getAddress(String(ownerAddr)),
            buyFeeBps: Number(buyBps),
            sellFeeBps: Number(sellBps),
          };
        },
        'verifyExchangeContract',
        10000
      );

      const saved = upsertExchangeChainContract({
        chainId: network.chainId,
        chainName: network.name,
        contractAddress: checksumContract,
        compilerProfile: data.compilerProfile,
        deployTxHash: data.deployTxHash,
        deployedBy: data.deployedBy || verified.owner,
      });

      res.json({ ok: true, config: saved, onChain: verified });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error vinculando contrato Exchange.',
      });
    }
  });

  app.post('/api/admin/exchange/pairs', requireAdminAuth, async (req, res) => {
    try {
      const { data } = parseEncryptedOrPlainBody<{
        id?: string;
        chainId: number;
        base: ExchangeAssetDescriptor;
        quote: ExchangeAssetDescriptor;
        active?: boolean;
        onChainRegistered?: boolean;
      }>(req.body, true);

      const chainId = Number(data.chainId);
      const network = getNetworkByChainId(chainId);
      if (!network || isSolanaNetwork(network)) {
        res.status(404).json({ error: 'Red EVM no encontrada.' });
        return;
      }

      const verifyAssetOnChain = async (
        asset: ExchangeAssetDescriptor
      ): Promise<ExchangeAssetDescriptor> => {
        if (asset.assetKind === 'native') {
          return {
            assetKind: 'native',
            tokenAddress: 'NATIVE',
            symbol: network.nativeCurrency.symbol,
            name: network.nativeCurrency.name,
            decimals: network.nativeCurrency.decimals || 18,
            logoUri: asset.logoUri || network.logoUri || undefined,
          };
        }
        if (!ethers.isAddress(asset.tokenAddress)) {
          throw new Error(`La dirección ${asset.tokenAddress || '(vacía)'} no es un contrato ERC-20 válido.`);
        }
        const checksum = ethers.getAddress(asset.tokenAddress);
        const onChainMeta = await withRpcFallback(
          network.chainId,
          network.rpcUrl,
          async (provider) => {
            const code = await provider.getCode(checksum);
            if (code === '0x' || code.length <= 2) {
              throw new Error(
                `El contrato ${checksum} no existe en ${network.name}. Verifica la red y la dirección.`
              );
            }
            const erc20 = new ethers.Contract(
              checksum,
              [
                ...ERC20_ABI,
                'function logoURI() view returns (string)',
                'function tokenURI() view returns (string)',
              ],
              provider
            );
            const [name, symbol, decimalsRaw, logo1, logo2] = await Promise.all([
              erc20.name().catch(() => asset.name || 'Token ERC-20'),
              erc20.symbol().catch(() => asset.symbol || 'TKN'),
              erc20.decimals().catch(() => asset.decimals || 18),
              erc20.logoURI().catch(() => ''),
              erc20.tokenURI().catch(() => ''),
            ]);
            const resolvedLogo =
              (asset.logoUri || '').trim() ||
              (typeof logo1 === 'string' ? logo1.trim() : '') ||
              (typeof logo2 === 'string' ? logo2.trim() : '');
            return {
              name: typeof name === 'string' && name.trim() ? name.trim() : asset.name || 'Token ERC-20',
              symbol:
                typeof symbol === 'string' && symbol.trim()
                  ? symbol.trim().toUpperCase()
                  : (asset.symbol || 'TKN').toUpperCase(),
              decimals: Math.max(0, Math.min(18, Number(decimalsRaw) || 18)),
              logoUri: resolvedLogo || undefined,
            };
          },
          'verifyExchangePairToken',
          9000
        );

        return {
          assetKind: 'erc20',
          tokenAddress: checksum,
          symbol: onChainMeta.symbol,
          name: onChainMeta.name,
          decimals: onChainMeta.decimals,
          logoUri: onChainMeta.logoUri,
        };
      };

      const verifiedBase = await verifyAssetOnChain(data.base);
      const verifiedQuote = await verifyAssetOnChain(data.quote);

      // Check if pair is already registered on the chain's Exchange contract (if deployed)
      let onChainRegistered = Boolean(data.onChainRegistered);
      const currentExchange = readExchangeConfigWithIntegrity().config;
      const chainContract = currentExchange.contractsByChain[String(network.chainId)];
      if (!onChainRegistered && chainContract && ethers.isAddress(chainContract.contractAddress)) {
        try {
          const baseAddr =
            verifiedBase.assetKind === 'native' ? ethers.ZeroAddress : verifiedBase.tokenAddress;
          const quoteAddr =
            verifiedQuote.assetKind === 'native' ? ethers.ZeroAddress : verifiedQuote.tokenAddress;
          const pairIdHex = ethers.solidityPackedKeccak256(['address', 'address'], [baseAddr, quoteAddr]);
          onChainRegistered = await withRpcFallback(
            network.chainId,
            network.rpcUrl,
            async (provider) => {
              const ex = new ethers.Contract(chainContract.contractAddress, BLESS_EXCHANGE_ABI, provider);
              const p = await ex.pairs(pairIdHex);
              return Boolean(p && p.exists && p.active);
            },
            'checkPairOnChain',
            6000
          );
        } catch {
          // keep flag as provided
        }
      }

      const saved = upsertExchangePair({
        id: data.id,
        chainId: network.chainId,
        chainName: network.name,
        base: verifiedBase,
        quote: verifiedQuote,
        active: data.active !== undefined ? Boolean(data.active) : true,
        onChainRegistered,
      });

      res.json({ ok: true, pair: saved.pair, config: saved.config });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error configurando par del Exchange.',
      });
    }
  });

  app.delete('/api/admin/exchange/pairs/:id', requireAdminAuth, (req, res) => {
    try {
      const updated = deleteExchangePairById(req.params.id);
      res.json({ ok: true, config: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Error eliminando par del Exchange.',
      });
    }
  });

  /* ------------------------------------------------------------------------
   * 6B. PER-USER INTERNAL WALLET (ENCRYPTED VAULT, STRICT OWNER ISOLATION & RPC SIGNER)
   * ------------------------------------------------------------------------ */
  const ALLOWED_INTERNAL_READ_RPC_METHODS = new Set<string>([
    'eth_call',
    'eth_estimateGas',
    'eth_getBalance',
    'eth_getTransactionCount',
    'eth_getTransactionReceipt',
    'eth_getTransactionByHash',
    'eth_blockNumber',
    'eth_getBlockByNumber',
    'eth_getBlockByHash',
    'eth_gasPrice',
    'eth_maxPriorityFeePerGas',
    'eth_feeHistory',
    'eth_getCode',
    'eth_getLogs',
    'eth_getStorageAt',
  ]);

  const INTERNAL_WALLET_COOKIE_NAME = 'bless_iw_session';

  function parseCookieValue(req: express.Request, name: string): string {
    const header = req.headers.cookie || '';
    if (!header) return '';
    const parts = header.split(';');
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      if (k === name) {
        return decodeURIComponent(part.slice(idx + 1).trim());
      }
    }
    return '';
  }

  function setInternalWalletSessionCookie(
    req: express.Request,
    res: express.Response,
    cookieToken: string
  ): void {
    const protoHeader = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    const isHttps = req.secure || protoHeader.includes('https');
    const attrs = [
      `${INTERNAL_WALLET_COOKIE_NAME}=${encodeURIComponent(cookieToken)}`,
      'Path=/',
      `Max-Age=${PERSISTENT_COOKIE_TTL_SECONDS}`,
      'HttpOnly',
    ];
    if (isHttps) {
      attrs.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      attrs.push('SameSite=Lax');
    }
    res.setHeader('Set-Cookie', attrs.join('; '));
  }

  function verifyCookieOriginOrCsrfHeader(req: express.Request): boolean {
    if (req.headers['x-requested-with'] === 'BlessBridgeClient') return true;
    const origin = String(req.headers.origin || '').trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
    if (!origin || !host) return false;
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return originHost === host.toLowerCase();
    } catch {
      return false;
    }
  }

  function getInternalWalletSessionFromReq(req: express.Request): InternalWalletSessionPayload | null {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const bearer = authHeader.slice(7).trim();
      return verifyInternalWalletToken(bearer);
    }
    // Fallback to HttpOnly persistent browser session cookie (requires CSRF check on state-changing methods)
    const cookieToken = parseCookieValue(req, INTERNAL_WALLET_COOKIE_NAME);
    if (!cookieToken) return null;
    if (req.method !== 'GET' && req.method !== 'HEAD' && !verifyCookieOriginOrCsrfHeader(req)) {
      return null;
    }
    return verifyInternalWalletToken(cookieToken);
  }

  // Auto-restore browser's saved Internal Wallet session from HttpOnly cookie (zero username/password needed)
  app.get('/api/internal-wallet/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cookieToken = parseCookieValue(req, INTERNAL_WALLET_COOKIE_NAME);
    if (!cookieToken) {
      res.json({ ok: true, active: false, profile: null });
      return;
    }
    const verified = verifyInternalWalletToken(cookieToken);
    if (!verified) {
      res.json({ ok: true, active: false, profile: null });
      return;
    }
    const refreshed = refreshInternalWalletSessionFromToken(verified);
    if (!refreshed) {
      res.json({ ok: true, active: false, profile: null });
      return;
    }
    setInternalWalletSessionCookie(req, res, refreshed.cookieToken);
    res.json({
      ok: true,
      active: true,
      token: refreshed.token,
      profile: refreshed.profile,
    });
  });

  // Create a brand-new passwordless Internal Wallet (the wallet address itself IS the user) and persist in browser cookie
  app.post('/api/internal-wallet/create-direct', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const created = createBrowserInternalWallet();
      setInternalWalletSessionCookie(req, res, created.cookieToken);
      res.json({
        ok: true,
        token: created.token,
        profile: created.profile,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo crear tu billetera interna.',
      });
    }
  });

  // Import/access an existing Internal Wallet using its private key (wallet itself IS the user) and persist in browser cookie
  app.post('/api/internal-wallet/import-key', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { data } = parseEncryptedOrPlainBody<{ privateKey?: string }>(req.body, false);
      const imported = importBrowserInternalWalletByPrivateKey(data.privateKey || '');
      setInternalWalletSessionCookie(req, res, imported.cookieToken);
      res.json({
        ok: true,
        token: imported.token,
        profile: imported.profile,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo importar la clave privada.',
      });
    }
  });

  // Register a new standalone internal wallet account (legacy compatibility)
  app.post('/api/internal-wallet/register', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { data } = parseEncryptedOrPlainBody<{ username?: string; password?: string }>(
        req.body,
        false
      );
      const result = registerInternalPasswordAccount(data.username || '', data.password || '');
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo crear la wallet interna.',
      });
    }
  });

  // Login to an existing standalone internal wallet account (legacy compatibility)
  app.post('/api/internal-wallet/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { data } = parseEncryptedOrPlainBody<{ username?: string; password?: string }>(
        req.body,
        false
      );
      const result = loginInternalPasswordAccount(data.username || '', data.password || '');
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Credenciales inválidas.',
      });
    }
  });

  // Step 1 of External Wallet Login (MetaMask / Rabby / etc.) -> issue single-use SIWE challenge
  app.post('/api/internal-wallet/wallet-challenge', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { data } = parseEncryptedOrPlainBody<{ externalAddress?: string }>(req.body, false);
      const challenge = createExternalWalletAuthChallenge(data.externalAddress || '');
      res.json({ ok: true, ...challenge });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo generar el desafío de firma.',
      });
    }
  });

  // Step 2 of External Wallet Login -> verify signature, check if user already has a linked internal wallet
  app.post('/api/internal-wallet/wallet-auth', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { data } = parseEncryptedOrPlainBody<{
        externalAddress?: string;
        signature?: string;
        nonce?: string;
      }>(req.body, false);
      const result = verifyExternalWalletAuth(
        data.externalAddress || '',
        data.signature || '',
        data.nonce || ''
      );
      if (result.profile.hasInternalWallet && result.profile.internalAddress) {
        const cookieToken = issueInternalWalletToken(
          {
            sub: result.profile.userId,
            ownerType: 'external_wallet',
            externalAddress: result.profile.externalAddress,
            internalAddress: result.profile.internalAddress,
          },
          PERSISTENT_COOKIE_TTL_SECONDS
        );
        setInternalWalletSessionCookie(req, res, cookieToken);
      }
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'No se pudo verificar la firma de tu wallet.',
      });
    }
  });

  // Authenticated external-wallet user explicitly creates their brand-new unique internal address
  app.post('/api/internal-wallet/create', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = getInternalWalletSessionFromReq(req);
    if (!session) {
      res.status(401).json({ error: 'Sesión de wallet interna inválida o expirada.' });
      return;
    }
    try {
      const result = createInternalWalletForExternalSession(session);
      if (result.profile.hasInternalWallet && result.profile.internalAddress) {
        const cookieToken = issueInternalWalletToken(
          {
            sub: result.profile.userId,
            ownerType: 'external_wallet',
            externalAddress: result.profile.externalAddress,
            internalAddress: result.profile.internalAddress,
          },
          PERSISTENT_COOKIE_TTL_SECONDS
        );
        setInternalWalletSessionCookie(req, res, cookieToken);
      }
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo crear tu dirección interna.',
      });
    }
  });

  // Returns ONLY the authenticated user's own public profile (never private key)
  app.get('/api/internal-wallet/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = getInternalWalletSessionFromReq(req);
    if (!session) {
      res.status(401).json({ error: 'Sesión de wallet interna inválida o expirada.' });
      return;
    }
    try {
      const profile = getInternalWalletProfileForSession(session);
      res.json({ ok: true, profile });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Sesión de wallet interna no encontrada.',
      });
    }
  });

  // Strictly owner-only private key reveal (requires password re-verification for password accounts)
  app.post('/api/internal-wallet/reveal-key', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = getInternalWalletSessionFromReq(req);
    if (!session || !session.internalAddress) {
      res.status(401).json({ error: 'Sesión de wallet interna inválida o sin dirección activa.' });
      return;
    }
    try {
      const { data } = parseEncryptedOrPlainBody<{ password?: string }>(req.body || {}, false);
      const revealed = revealInternalWalletPrivateKeyForOwner(session, data?.password);
      res.json({ ok: true, ...revealed });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo revelar la clave privada.';
      const status = msg.toLowerCase().includes('contraseña') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // Strictly owner-only wallet rotation: generates a brand-new unique EVM address after responsibility warning
  app.post('/api/internal-wallet/rotate', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = getInternalWalletSessionFromReq(req);
    if (!session || !session.internalAddress) {
      res.status(401).json({ error: 'Sesión de wallet interna inválida o sin dirección activa.' });
      return;
    }
    try {
      const { data } = parseEncryptedOrPlainBody<{
        acknowledgedResponsibility?: boolean;
        password?: string;
      }>(req.body || {}, false);
      const rotated = rotateInternalWalletForOwner(
        session,
        Boolean(data?.acknowledgedResponsibility),
        data?.password
      );
      if (rotated.profile.internalAddress) {
        const cookieToken = issueInternalWalletToken(
          {
            sub: rotated.profile.userId,
            ownerType: rotated.profile.ownerType,
            username: rotated.profile.username,
            externalAddress: rotated.profile.externalAddress,
            internalAddress: rotated.profile.internalAddress,
          },
          PERSISTENT_COOKIE_TTL_SECONDS
        );
        setInternalWalletSessionCookie(req, res, cookieToken);
      }
      res.json({ ok: true, ...rotated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo cambiar a una nueva billetera.';
      const status = msg.toLowerCase().includes('contraseña') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // Well-known major EVM ERC-20 contracts scanned automatically in addition to platform & exchange tokens
  const WELL_KNOWN_EVM_TOKENS_BY_CHAIN: Record<
    number,
    Array<{ address: string; symbol: string; name: string; decimals: number }>
  > = {
    1: [
      { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', name: 'USD Coin', decimals: 6 },
      { address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', symbol: 'USDT', name: 'Tether USD', decimals: 6 },
      { address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', symbol: 'DAI', name: 'Dai Stablecoin', decimals: 18 },
      { address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', symbol: 'WETH', name: 'Wrapped Ether', decimals: 18 },
      { address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', symbol: 'WBTC', name: 'Wrapped BTC', decimals: 8 },
      { address: '0x514910771AF9Ca656af840dff83E8264EcF986CA', symbol: 'LINK', name: 'ChainLink Token', decimals: 18 },
    ],
    137: [
      { address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', symbol: 'USDC', name: 'USD Coin', decimals: 6 },
      { address: '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174', symbol: 'USDC.e', name: 'Bridged USDC', decimals: 6 },
      { address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', symbol: 'USDT', name: 'Tether USD', decimals: 6 },
      { address: '0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', symbol: 'WETH', name: 'Wrapped Ether', decimals: 18 },
      { address: '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', symbol: 'WPOL', name: 'Wrapped POL', decimals: 18 },
      { address: '0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6', symbol: 'WBTC', name: 'Wrapped BTC', decimals: 8 },
      { address: '0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063', symbol: 'DAI', name: 'Dai Stablecoin', decimals: 18 },
    ],
    56: [
      { address: '0x55d398326f99059fF775485246999027B3197955', symbol: 'USDT', name: 'Tether USD', decimals: 18 },
      { address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', symbol: 'USDC', name: 'USD Coin', decimals: 18 },
      { address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', symbol: 'WBNB', name: 'Wrapped BNB', decimals: 18 },
      { address: '0x2170Ed0880ac9A755fd29B2688956BD959F933F8', symbol: 'ETH', name: 'Binance-Peg ETH', decimals: 18 },
      { address: '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c', symbol: 'BTCB', name: 'Binance-Peg BTCB', decimals: 18 },
    ],
    42161: [
      { address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', symbol: 'USDC', name: 'USD Coin', decimals: 6 },
      { address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', symbol: 'USDT', name: 'Tether USD', decimals: 6 },
      { address: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', symbol: 'WETH', name: 'Wrapped Ether', decimals: 18 },
      { address: '0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', symbol: 'WBTC', name: 'Wrapped BTC', decimals: 8 },
      { address: '0x912CE59144191C1204E64559FE8253a0e49E6548', symbol: 'ARB', name: 'Arbitrum', decimals: 18 },
    ],
    10: [
      { address: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', symbol: 'USDC', name: 'USD Coin', decimals: 6 },
      { address: '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', symbol: 'USDT', name: 'Tether USD', decimals: 6 },
      { address: '0x4200000000000000000000000000000000000006', symbol: 'WETH', name: 'Wrapped Ether', decimals: 18 },
      { address: '0x4200000000000000000000000000000000000042', symbol: 'OP', name: 'Optimism', decimals: 18 },
    ],
    8453: [
      { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', name: 'USD Coin', decimals: 6 },
      { address: '0x4200000000000000000000000000000000000006', symbol: 'WETH', name: 'Wrapped Ether', decimals: 18 },
      { address: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', symbol: 'DAI', name: 'Dai Stablecoin', decimals: 18 },
    ],
    43114: [
      { address: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', symbol: 'USDC', name: 'USD Coin', decimals: 6 },
      { address: '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', symbol: 'USDT', name: 'Tether USD', decimals: 6 },
      { address: '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7', symbol: 'WAVAX', name: 'Wrapped AVAX', decimals: 18 },
    ],
  };

  function sanitizeSafeMediaUri(uri?: string): string | undefined {
    if (!uri || typeof uri !== 'string') return undefined;
    const trimmed = uri.trim();
    if (!trimmed || trimmed.length > 1024) return undefined;
    if (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('ipfs://') ||
      trimmed.startsWith('data:image/')
    ) {
      return trimmed;
    }
    return undefined;
  }

  // Authenticated per-chain portfolio for the user's own internal wallet: returns native coin + ONLY owned ERC-20 tokens (balance > 0)
  app.post('/api/internal-wallet/portfolio', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = getInternalWalletSessionFromReq(req);
    if (!session || !session.internalAddress) {
      res.status(401).json({ error: 'Sesión de wallet interna inválida o sin dirección activa.' });
      return;
    }

    try {
      const { data } = parseEncryptedOrPlainBody<{
        chainId?: number;
        customTokenAddresses?: string[];
      }>(req.body || {}, false);

      const chainIdNum = Number(data.chainId);
      const network = getNetworkByChainId(chainIdNum);
      if (!network || isSolanaNetwork(network)) {
        res.status(400).json({ error: 'Red EVM no configurada o inválida.' });
        return;
      }

      const ownerAddress = ethers.getAddress(session.internalAddress);

      interface CandidateToken {
        address: string;
        symbol: string;
        name: string;
        decimals: number;
        logoUri?: string;
        source: 'platform' | 'exchange' | 'wrapped' | 'known' | 'custom';
      }

      const candidates = new Map<string, CandidateToken>();
      const registerCandidate = (item: CandidateToken) => {
        const key = item.address.toLowerCase();
        const prev = candidates.get(key);
        if (!prev) {
          candidates.set(key, item);
        } else {
          candidates.set(key, {
            ...prev,
            symbol: prev.symbol || item.symbol,
            name: prev.name || item.name,
            decimals: prev.decimals ?? item.decimals,
            logoUri: prev.logoUri || item.logoUri,
          });
        }
      };

      // 1. Platform tokens (Token Creator ledger + Admin Wrapped Registry) with configured icons
      const platformCatalog = getPlatformTokenCatalog();
      for (const t of platformCatalog) {
        if (t.chainId !== network.chainId || t.assetKind !== 'erc20') continue;
        if (!ethers.isAddress(t.tokenAddress)) continue;
        registerCandidate({
          address: ethers.getAddress(t.tokenAddress),
          symbol: t.symbol,
          name: t.name,
          decimals: t.decimals,
          logoUri: sanitizeSafeMediaUri(t.logoUri),
          source: t.source === 'wrapped_registry' ? 'wrapped' : 'platform',
        });
      }

      // 2. Exchange pairs ERC-20 tokens on this chain (with configured icons)
      const exchangeCfg = readExchangeConfigWithIntegrity().config;
      for (const pair of exchangeCfg.pairs) {
        if (pair.chainId !== network.chainId) continue;
        for (const asset of [pair.base, pair.quote]) {
          if (asset.assetKind !== 'erc20' || !ethers.isAddress(asset.tokenAddress)) continue;
          registerCandidate({
            address: ethers.getAddress(asset.tokenAddress),
            symbol: asset.symbol,
            name: asset.name,
            decimals: asset.decimals,
            logoUri: sanitizeSafeMediaUri(asset.logoUri),
            source: 'exchange',
          });
        }
      }

      // 3. Bridge locked assets on this chain
      const lockedAssets = getAllLockedAssets();
      for (const a of lockedAssets) {
        if (a.chainId !== network.chainId || a.assetKind !== 'erc20') continue;
        if (!ethers.isAddress(a.tokenAddress)) continue;
        registerCandidate({
          address: ethers.getAddress(a.tokenAddress),
          symbol: a.symbol,
          name: a.name,
          decimals: a.decimals,
          source: 'wrapped',
        });
      }

      // 4. Well-known tokens on major chains
      for (const known of WELL_KNOWN_EVM_TOKENS_BY_CHAIN[network.chainId] || []) {
        registerCandidate({
          address: ethers.getAddress(known.address),
          symbol: known.symbol,
          name: known.name,
          decimals: known.decimals,
          source: 'known',
        });
      }

      // 5. Optional user-supplied custom ERC-20 addresses (capped at 15)
      if (Array.isArray(data.customTokenAddresses)) {
        for (const rawAddr of data.customTokenAddresses.slice(0, 15)) {
          if (typeof rawAddr === 'string' && ethers.isAddress(rawAddr.trim())) {
            registerCandidate({
              address: ethers.getAddress(rawAddr.trim()),
              symbol: '',
              name: '',
              decimals: 18,
              source: 'custom',
            });
          }
        }
      }

      const candidateList = Array.from(candidates.values());

      const portfolioData = await withRpcFallback(
        network.chainId,
        network.rpcUrl,
        async (provider) => {
          const nativeWei = await provider.getBalance(ownerAddress);
          const nativeDecimals = network.nativeCurrency.decimals || 18;
          const nativeFormatted = ethers.formatUnits(nativeWei, nativeDecimals);

          const ownedTokens: Array<{
            address: string;
            symbol: string;
            name: string;
            decimals: number;
            balanceRaw: string;
            balanceFormatted: string;
            logoUri?: string;
            source: string;
          }> = [];

          // Scan candidate ERC-20 contracts in parallel chunks of 8
          const CHUNK_SIZE = 8;
          for (let i = 0; i < candidateList.length; i += CHUNK_SIZE) {
            const chunk = candidateList.slice(i, i + CHUNK_SIZE);
            const results = await Promise.all(
              chunk.map(async (tok) => {
                try {
                  const erc20 = new ethers.Contract(
                    tok.address,
                    [
                      ...ERC20_ABI,
                      'function logoURI() view returns (string)',
                      'function tokenURI() view returns (string)',
                    ],
                    provider
                  );
                  const balRaw = (await withTimeout(
                    erc20.balanceOf(ownerAddress),
                    6000,
                    `bal:${tok.symbol || tok.address}`
                  )) as bigint;
                  if (balRaw <= 0n) return null;

                  // Resolve missing metadata or on-chain logo only for tokens actually owned (> 0)
                  let sym = tok.symbol;
                  let name = tok.name;
                  let dec = tok.decimals;
                  let logoUri = tok.logoUri;

                  if (!sym || !name || tok.source === 'custom' || !logoUri) {
                    const [onSym, onName, onDec, onLogo1, onLogo2] = await Promise.all([
                      !sym || tok.source === 'custom' ? erc20.symbol().catch(() => sym) : Promise.resolve(sym),
                      !name || tok.source === 'custom' ? erc20.name().catch(() => name) : Promise.resolve(name),
                      tok.source === 'custom' ? erc20.decimals().catch(() => dec) : Promise.resolve(dec),
                      !logoUri ? erc20.logoURI().catch(() => '') : Promise.resolve(''),
                      !logoUri ? erc20.tokenURI().catch(() => '') : Promise.resolve(''),
                    ]);
                    if (typeof onSym === 'string' && onSym.trim()) sym = onSym.trim();
                    if (typeof onName === 'string' && onName.trim()) name = onName.trim();
                    const parsedDec = Number(onDec);
                    if (Number.isFinite(parsedDec) && parsedDec >= 0 && parsedDec <= 18) {
                      dec = parsedDec;
                    }
                    if (!logoUri) {
                      logoUri =
                        sanitizeSafeMediaUri(typeof onLogo1 === 'string' ? onLogo1 : '') ||
                        sanitizeSafeMediaUri(typeof onLogo2 === 'string' ? onLogo2 : '');
                    }
                  }

                  return {
                    address: tok.address,
                    symbol: (sym || 'TKN').toUpperCase(),
                    name: name || sym || 'Token ERC-20',
                    decimals: dec,
                    balanceRaw: balRaw.toString(),
                    balanceFormatted: ethers.formatUnits(balRaw, dec),
                    logoUri,
                    source: tok.source,
                  };
                } catch {
                  return null;
                }
              })
            );
            for (const item of results) {
              if (item) ownedTokens.push(item);
            }
          }

          ownedTokens.sort((a, b) => a.symbol.localeCompare(b.symbol));

          return {
            native: {
              symbol: network.nativeCurrency.symbol,
              name: network.nativeCurrency.name,
              decimals: nativeDecimals,
              balanceWei: nativeWei.toString(),
              balanceFormatted: nativeFormatted,
              hasBalance: nativeWei > 0n,
              logoUri: sanitizeSafeMediaUri(network.logoUri),
            },
            tokens: ownedTokens,
          };
        },
        'internalWalletPortfolio',
        18000
      );

      res.json({
        ok: true,
        chainId: network.chainId,
        networkName: network.name,
        networkLogoUri: sanitizeSafeMediaUri(network.logoUri),
        explorerUrl: network.explorerUrl,
        walletAddress: ownerAddress,
        ...portfolioData,
        scannedTokenCount: candidateList.length,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudieron consultar los saldos de tu Wallet Interna en esta red.',
      });
    }
  });

  // Authenticated EIP-1193 JSON-RPC & transaction signing proxy strictly bound to the session owner's internal address
  app.post('/api/internal-wallet/rpc', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = getInternalWalletSessionFromReq(req);
    if (!session || !session.internalAddress) {
      res.status(401).json({ error: 'Sesión de wallet interna inválida o sin dirección activa.' });
      return;
    }

    try {
      const { data } = parseEncryptedOrPlainBody<{
        chainId?: number;
        method?: string;
        params?: unknown[];
      }>(req.body, false);

      const method = String(data.method || '').trim();
      const params = Array.isArray(data.params) ? data.params : [];
      const chainIdNum = Number(data.chainId);

      if (!method) {
        res.status(400).json({ error: 'Falta el método JSON-RPC.' });
        return;
      }

      // Identity methods do not require network lookup
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') {
        res.json({ ok: true, result: [session.internalAddress] });
        return;
      }

      // Validate target chain strictly against configured EVM networks (prevents SSRF)
      const network = getNetworkByChainId(chainIdNum);
      if (!network || isSolanaNetwork(network)) {
        res.status(400).json({
          error: `Red EVM no configurada o inválida para Wallet Interna (chainId ${chainIdNum || 'N/A'}).`,
        });
        return;
      }

      if (method === 'eth_chainId') {
        res.json({ ok: true, result: `0x${network.chainId.toString(16)}` });
        return;
      }
      if (method === 'net_version') {
        res.json({ ok: true, result: String(network.chainId) });
        return;
      }

      // Signing: personal_sign
      if (method === 'personal_sign') {
        const p0 = params[0];
        const p1 = params[1];
        let messageRaw = typeof p0 === 'string' ? p0 : '';
        let requestedSigner = typeof p1 === 'string' ? p1 : '';
        if (ethers.isAddress(messageRaw) && !ethers.isAddress(requestedSigner) && typeof p1 === 'string') {
          requestedSigner = messageRaw;
          messageRaw = p1;
        }
        if (
          requestedSigner &&
          ethers.isAddress(requestedSigner) &&
          requestedSigner.toLowerCase() !== session.internalAddress.toLowerCase()
        ) {
          res.status(403).json({
            error: 'Acceso denegado: solo puedes firmar con tu propia dirección de Wallet Interna.',
          });
          return;
        }
        const wallet = getInternalWalletSignerForOwner(session);
        const payload = /^0x[0-9a-fA-F]+$/.test(messageRaw)
          ? ethers.getBytes(messageRaw)
          : messageRaw;
        const signature = await wallet.signMessage(payload);
        res.json({ ok: true, result: signature });
        return;
      }

      // Signing: eth_signTypedData_v4
      if (method === 'eth_signTypedData_v4') {
        const requestedSigner = typeof params[0] === 'string' ? params[0] : '';
        const typedDataRaw = params[1];
        if (
          requestedSigner &&
          ethers.isAddress(requestedSigner) &&
          requestedSigner.toLowerCase() !== session.internalAddress.toLowerCase()
        ) {
          res.status(403).json({
            error: 'Acceso denegado: solo puedes firmar con tu propia dirección de Wallet Interna.',
          });
          return;
        }
        const parsedTyped =
          typeof typedDataRaw === 'string'
            ? (JSON.parse(typedDataRaw) as {
                domain?: Record<string, unknown>;
                types?: Record<string, Array<{ name: string; type: string }>>;
                message?: Record<string, unknown>;
              })
            : (typedDataRaw as {
                domain?: Record<string, unknown>;
                types?: Record<string, Array<{ name: string; type: string }>>;
                message?: Record<string, unknown>;
              });
        const cleanTypes = { ...(parsedTyped?.types || {}) };
        delete cleanTypes.EIP712Domain;
        const wallet = getInternalWalletSignerForOwner(session);
        const signature = await wallet.signTypedData(
          parsedTyped?.domain || {},
          cleanTypes,
          parsedTyped?.message || {}
        );
        res.json({ ok: true, result: signature });
        return;
      }

      // On-chain transaction signing & broadcast: eth_sendTransaction
      if (method === 'eth_sendTransaction') {
        const txParam = (params[0] || {}) as Record<string, unknown>;
        if (!txParam || typeof txParam !== 'object') {
          res.status(400).json({ error: 'Parámetros de transacción inválidos.' });
          return;
        }

        // Strict ownership enforcement: reject any attempt to send from another address
        if (typeof txParam.from === 'string' && txParam.from.trim()) {
          if (
            !ethers.isAddress(txParam.from) ||
            txParam.from.toLowerCase() !== session.internalAddress.toLowerCase()
          ) {
            res.status(403).json({
              error:
                'Acceso denegado: solo puedes enviar transacciones desde tu propia Wallet Interna.',
            });
            return;
          }
        }

        const txReq: ethers.TransactionRequest = {};
        if (typeof txParam.to === 'string' && txParam.to.trim()) {
          if (!ethers.isAddress(txParam.to)) {
            res.status(400).json({ error: 'Dirección destino (to) inválida.' });
            return;
          }
          txReq.to = ethers.getAddress(txParam.to);
        }
        if (typeof txParam.data === 'string' && txParam.data.trim()) {
          if (!/^0x[0-9a-fA-F]*$/.test(txParam.data)) {
            res.status(400).json({ error: 'Payload hexadecimal (data) inválido.' });
            return;
          }
          txReq.data = txParam.data;
        }
        if (txParam.value !== undefined && txParam.value !== null && txParam.value !== '') {
          const val = BigInt(String(txParam.value));
          if (val < 0n) {
            res.status(400).json({ error: 'Valor de transacción inválido.' });
            return;
          }
          txReq.value = val;
        }
        const gasRaw = txParam.gas ?? txParam.gasLimit;
        if (gasRaw !== undefined && gasRaw !== null && gasRaw !== '') {
          txReq.gasLimit = BigInt(String(gasRaw));
        }
        if (txParam.nonce !== undefined && txParam.nonce !== null && txParam.nonce !== '') {
          txReq.nonce = Number(BigInt(String(txParam.nonce)));
        }
        if (txParam.gasPrice !== undefined && txParam.gasPrice !== null && txParam.gasPrice !== '') {
          txReq.gasPrice = BigInt(String(txParam.gasPrice));
        } else {
          if (
            txParam.maxFeePerGas !== undefined &&
            txParam.maxFeePerGas !== null &&
            txParam.maxFeePerGas !== ''
          ) {
            txReq.maxFeePerGas = BigInt(String(txParam.maxFeePerGas));
          }
          if (
            txParam.maxPriorityFeePerGas !== undefined &&
            txParam.maxPriorityFeePerGas !== null &&
            txParam.maxPriorityFeePerGas !== ''
          ) {
            txReq.maxPriorityFeePerGas = BigInt(String(txParam.maxPriorityFeePerGas));
          }
        }

        const txHash = await withRpcFallback(
          network.chainId,
          network.rpcUrl,
          async (provider) => {
            const wallet = getInternalWalletSignerForOwner(session, provider);
            try {
              const sent = await wallet.sendTransaction(txReq);
              return sent.hash;
            } catch (sendErr) {
              const msg = sendErr instanceof Error ? sendErr.message.toLowerCase() : '';
              // Automatic fallback to legacy type-0 gas pricing on classic EVM chains (e.g., Expanse)
              if (
                (msg.includes('eip-1559') ||
                  msg.includes('eip1559') ||
                  msg.includes('maxfeepergas') ||
                  msg.includes('tx type not supported') ||
                  msg.includes('transaction type not supported')) &&
                txReq.type !== 0
              ) {
                const feeData = await provider.getFeeData();
                const legacyGasPrice =
                  txReq.gasPrice || feeData.gasPrice || ethers.parseUnits('10', 'gwei');
                const legacyReq: ethers.TransactionRequest = {
                  to: txReq.to,
                  data: txReq.data,
                  value: txReq.value,
                  gasLimit: txReq.gasLimit,
                  nonce: txReq.nonce,
                  type: 0,
                  gasPrice: legacyGasPrice,
                };
                const sent = await wallet.sendTransaction(legacyReq);
                return sent.hash;
              }
              throw sendErr;
            }
          },
          'internalWalletSendTx',
          25000
        );

        res.json({ ok: true, result: txHash });
        return;
      }

      // Allowlisted read-only JSON-RPC methods
      if (ALLOWED_INTERNAL_READ_RPC_METHODS.has(method)) {
        const result = await withRpcFallback(
          network.chainId,
          network.rpcUrl,
          async (provider) => provider.send(method, params),
          `internalWalletRpc:${method}`,
          15000
        );
        res.json({ ok: true, result });
        return;
      }

      res.status(400).json({ error: `Método JSON-RPC no permitido en Wallet Interna: ${method}` });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Error ejecutando operación en Wallet Interna.';
      res.status(400).json({ error: message });
    }
  });

  /* ------------------------------------------------------------------------
   * 7. VITE DEV MIDDLEWARE / PRODUCTION STATIC ASSETS
   * ------------------------------------------------------------------------ */
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Bless Bridge server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Bless Bridge server:', err);
  process.exit(1);
});
