import { Buffer } from 'buffer';
import { PublicKey, Transaction } from '@solana/web3.js';

// Ensure Buffer is available globally for @solana/web3.js in Vite/browser runtimes
if (typeof globalThis !== 'undefined' && !(globalThis as { Buffer?: typeof Buffer }).Buffer) {
  (globalThis as { Buffer?: typeof Buffer }).Buffer = Buffer;
}

export interface PhantomSolanaProvider {
  isPhantom?: boolean;
  publicKey?: { toBase58(): string; toString(): string } | null;
  isConnected?: boolean;
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: { toBase58(): string } }>;
  disconnect: () => Promise<void>;
  signTransaction?: (tx: Transaction) => Promise<Transaction>;
  signAllTransactions?: (txs: Transaction[]) => Promise<Transaction[]>;
  signAndSendTransaction?: (tx: Transaction) => Promise<{ signature: string }>;
  on?: (event: string, cb: (...args: unknown[]) => void) => void;
  off?: (event: string, cb: (...args: unknown[]) => void) => void;
}

declare global {
  interface Window {
    phantom?: {
      solana?: PhantomSolanaProvider;
    };
    solana?: PhantomSolanaProvider;
  }
}

export function getPhantomSolanaProvider(): PhantomSolanaProvider | null {
  if (typeof window === 'undefined') return null;
  if (window.phantom?.solana?.isPhantom) return window.phantom.solana;
  if (window.solana?.isPhantom) return window.solana;
  if (window.solana) return window.solana;
  return null;
}

export function isSolanaNetworkLike(network?: {
  chainType?: 'evm' | 'solana';
  chainId?: number;
  id?: string;
} | null): boolean {
  if (!network) return false;
  return (
    network.chainType === 'solana' ||
    network.chainId === 101 ||
    network.chainId === 102 ||
    network.chainId === 103 ||
    (network.id || '').toLowerCase().includes('solana')
  );
}

export function isValidSolanaAddressClient(addr: string): boolean {
  const trimmed = (addr || '').trim();
  if (!trimmed || trimmed.startsWith('0x') || trimmed.length < 32 || trimmed.length > 48) {
    return false;
  }
  try {
    const pk = new PublicKey(trimmed);
    return pk.toBase58() === trimmed;
  } catch {
    return false;
  }
}

export async function connectPhantomWallet(): Promise<string> {
  const provider = getPhantomSolanaProvider();
  if (!provider) {
    throw new Error(
      'No se detectó la extensión Phantom Wallet en tu navegador. Instálala o elige MetaMask para cubrir la tarifa.'
    );
  }
  const resp = await provider.connect();
  const pubkey = resp?.publicKey?.toBase58?.() || provider.publicKey?.toBase58?.();
  if (!pubkey) {
    throw new Error('No se pudo obtener la dirección pública desde Phantom Wallet.');
  }
  return pubkey;
}

export async function disconnectPhantomWallet(): Promise<void> {
  const provider = getPhantomSolanaProvider();
  if (provider?.disconnect) {
    await provider.disconnect().catch(() => {});
  }
}

/**
 * Requests an unsigned real Solana transaction from our backend, signs it in Phantom,
 * and broadcasts & confirms it via our resilient Solana RPC endpoint.
 */
export async function executeSolanaTransferWithPhantom(params: {
  chainId: number;
  fromAddress: string;
  toAddress: string;
  assetKind: 'native' | 'erc20';
  mintAddress?: string;
  amountRaw: string;
}): Promise<string> {
  const provider = getPhantomSolanaProvider();
  if (!provider) {
    throw new Error('Phantom Wallet no está disponible en este navegador.');
  }
  if (!provider.publicKey) {
    await provider.connect();
  }

  const buildRes = await fetch('/api/solana/build-transfer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const buildData = (await buildRes.json()) as {
    serializedTxBase64?: string;
    error?: string;
  };
  if (!buildRes.ok || !buildData.serializedTxBase64) {
    throw new Error(buildData.error || 'No se pudo preparar la transacción en Solana.');
  }

  const tx = Transaction.from(Buffer.from(buildData.serializedTxBase64, 'base64'));

  if (typeof provider.signTransaction === 'function') {
    const signedTx = await provider.signTransaction(tx);
    const signedBase64 = Buffer.from(signedTx.serialize()).toString('base64');
    const sendRes = await fetch('/api/solana/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chainId: params.chainId,
        signedTxBase64: signedBase64,
      }),
    });
    const sendData = (await sendRes.json()) as { signature?: string; error?: string };
    if (!sendRes.ok || !sendData.signature) {
      throw new Error(sendData.error || 'Error transmitiendo la transacción firmada a Solana.');
    }
    return sendData.signature;
  }

  if (typeof provider.signAndSendTransaction === 'function') {
    const result = await provider.signAndSendTransaction(tx);
    if (!result?.signature) {
      throw new Error('Phantom no devolvió una firma de transacción válida.');
    }
    return result.signature;
  }

  throw new Error('La billetera Phantom conectada no soporta firma de transacciones Solana.');
}

export interface SolanaTokenCreationRequest {
  chainId: number;
  payerAddress: string;
  programStandard: 'token-2022' | 'spl-token';
  name: string;
  symbol: string;
  description?: string;
  logoUri?: string;
  projectUrl?: string;
  telegramUrl?: string;
  discordUrl?: string;
  xUrl?: string;
  decimals: number;
  initialSupply: string;
  recipientAddress?: string;
  revokeMintAuthority: boolean;
  enableFreezeAuthority: boolean;
  immutableMetadata: boolean;
  transferFeeEnabled: boolean;
  transferFeeBps: number;
  maxTransferFee?: string;
  withdrawFeeAuthority?: string;
  mintCloseAuthority: boolean;
  permanentDelegate: boolean;
  nonTransferable: boolean;
  defaultAccountFrozen: boolean;
}

/**
 * Requests a real, Mint-partial-signed Solana SPL / Token-2022 creation transaction from the server,
 * signs it with the user's Phantom Wallet (feePayer + initial authority), and broadcasts it on-chain.
 */
export async function executeSolanaCreateTokenWithPhantom(
  params: SolanaTokenCreationRequest
): Promise<{
  mintAddress: string;
  recipientAta: string;
  metadataPda: string;
  metadataUri: string;
  usedAutoJsonWrapper: boolean;
  signature: string;
  programId: string;
  estimatedRentSol: string;
  mintedAmountFormatted: string;
  platformFeeSol?: string;
  platformFeeRecipient?: string;
}> {
  const provider = getPhantomSolanaProvider();
  if (!provider) {
    throw new Error('Phantom Wallet no está disponible en este navegador.');
  }
  if (!provider.publicKey) {
    await provider.connect();
  }

  const buildRes = await fetch('/api/solana/build-create-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const buildData = (await buildRes.json()) as {
    serializedTxBase64?: string;
    mintAddress?: string;
    recipientAta?: string;
    metadataPda?: string;
    metadataUri?: string;
    usedAutoJsonWrapper?: boolean;
    programId?: string;
    estimatedRentSol?: string;
    mintedAmountFormatted?: string;
    platformFeeSol?: string;
    platformFeeRecipient?: string;
    error?: string;
  };
  if (!buildRes.ok || !buildData.serializedTxBase64 || !buildData.mintAddress) {
    throw new Error(buildData.error || 'No se pudo preparar la creación del token en Solana.');
  }

  const tx = Transaction.from(Buffer.from(buildData.serializedTxBase64, 'base64'));

  if (typeof provider.signTransaction === 'function') {
    const signedTx = await provider.signTransaction(tx);
    const signedBase64 = Buffer.from(signedTx.serialize()).toString('base64');
    const sendRes = await fetch('/api/solana/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chainId: params.chainId,
        signedTxBase64: signedBase64,
      }),
    });
    const sendData = (await sendRes.json()) as { signature?: string; error?: string };
    if (!sendRes.ok || !sendData.signature) {
      throw new Error(sendData.error || 'Error transmitiendo la creación del token a Solana.');
    }
    return {
      mintAddress: buildData.mintAddress,
      recipientAta: buildData.recipientAta || '',
      metadataPda: buildData.metadataPda || '',
      metadataUri: buildData.metadataUri || '',
      usedAutoJsonWrapper: Boolean(buildData.usedAutoJsonWrapper),
      signature: sendData.signature,
      programId: buildData.programId || '',
      estimatedRentSol: buildData.estimatedRentSol || '0',
      mintedAmountFormatted: buildData.mintedAmountFormatted || params.initialSupply,
      platformFeeSol: buildData.platformFeeSol,
      platformFeeRecipient: buildData.platformFeeRecipient,
    };
  }

  if (typeof provider.signAndSendTransaction === 'function') {
    const result = await provider.signAndSendTransaction(tx);
    if (!result?.signature) {
      throw new Error('Phantom no devolvió una firma de transacción válida.');
    }
    return {
      mintAddress: buildData.mintAddress,
      recipientAta: buildData.recipientAta || '',
      metadataPda: buildData.metadataPda || '',
      metadataUri: buildData.metadataUri || '',
      usedAutoJsonWrapper: Boolean(buildData.usedAutoJsonWrapper),
      signature: result.signature,
      programId: buildData.programId || '',
      estimatedRentSol: buildData.estimatedRentSol || '0',
      mintedAmountFormatted: buildData.mintedAmountFormatted || params.initialSupply,
      platformFeeSol: buildData.platformFeeSol,
      platformFeeRecipient: buildData.platformFeeRecipient,
    };
  }

  throw new Error('La billetera Phantom conectada no soporta firma de transacciones Solana.');
}

async function broadcastSingleSignedTx(chainId: number, signedTx: Transaction): Promise<string> {
  const signedBase64 = Buffer.from(signedTx.serialize()).toString('base64');
  const sendRes = await fetch('/api/solana/broadcast', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chainId, signedTxBase64: signedBase64 }),
  });
  const sendData = (await sendRes.json()) as { signature?: string; error?: string };
  if (!sendRes.ok || !sendData.signature) {
    throw new Error(sendData.error || 'Error transmitiendo transacción a Solana.');
  }
  return sendData.signature;
}

/**
 * Deploys a real compiled Solana BPF/SBF ELF (.so) smart contract on-chain via
 * BPFLoaderUpgradeab1e11111111111111111111111, signed by the user's Phantom Wallet.
 */
export async function executeSolanaProgramDeployWithPhantom(params: {
  chainId: number;
  payerAddress: string;
  elfBytesBase64: string;
  immutable?: boolean;
  onProgress?: (message: string) => void;
}): Promise<{
  programId: string;
  programDataAddress: string;
  signature: string;
  bytecodeLength: number;
  platformFeeSol?: string;
  platformFeeRecipient?: string;
}> {
  const provider = getPhantomSolanaProvider();
  if (!provider) {
    throw new Error('Phantom Wallet no está disponible en este navegador.');
  }
  if (!provider.publicKey) {
    await provider.connect();
  }

  params.onProgress?.('Validando binario ELF (.so) y calculando transacciones BPF Upgradeable...');
  const buildRes = await fetch('/api/solana/build-program-deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chainId: params.chainId,
      payerAddress: params.payerAddress,
      elfBytesBase64: params.elfBytesBase64,
      immutable: Boolean(params.immutable),
    }),
  });
  const built = (await buildRes.json()) as {
    programId?: string;
    programDataAddress?: string;
    bytecodeLength?: number;
    initBufferTxBase64?: string;
    writeTxsBase64?: string[];
    deployTxBase64?: string;
    platformFeeSol?: string;
    platformFeeRecipient?: string;
    error?: string;
  };
  if (
    !buildRes.ok ||
    !built.programId ||
    !built.initBufferTxBase64 ||
    !built.deployTxBase64 ||
    !Array.isArray(built.writeTxsBase64)
  ) {
    throw new Error(built.error || 'No se pudo preparar el despliegue del programa Solana.');
  }

  const initTx = Transaction.from(Buffer.from(built.initBufferTxBase64, 'base64'));
  const writeTxs = built.writeTxsBase64.map((b64) =>
    Transaction.from(Buffer.from(b64, 'base64'))
  );
  const deployTx = Transaction.from(Buffer.from(built.deployTxBase64, 'base64'));

  if (typeof provider.signAllTransactions === 'function') {
    params.onProgress?.(
      `Autoriza en Phantom el lote BPF (${writeTxs.length + 2} transacciones: Buffer + ${writeTxs.length} bloques + Deploy)...`
    );
    const allSigned = await provider.signAllTransactions([initTx, ...writeTxs, deployTx]);
    const [signedInit, ...rest] = allSigned;
    const signedDeploy = rest.pop()!;
    const signedWrites = rest;

    params.onProgress?.('Paso 1/3: Inicializando cuenta Buffer on-chain en Solana...');
    await broadcastSingleSignedTx(params.chainId, signedInit);

    for (let i = 0; i < signedWrites.length; i++) {
      params.onProgress?.(
        `Paso 2/3: Escribiendo bytecode BPF (${i + 1}/${signedWrites.length})...`
      );
      await broadcastSingleSignedTx(params.chainId, signedWrites[i]);
    }

    params.onProgress?.('Paso 3/3: Ejecutando DeployWithMaxDataLen en BPF Upgradeable Loader...');
    const finalSig = await broadcastSingleSignedTx(params.chainId, signedDeploy);

    return {
      programId: built.programId,
      programDataAddress: built.programDataAddress || '',
      signature: finalSig,
      bytecodeLength: built.bytecodeLength || 0,
      platformFeeSol: built.platformFeeSol,
      platformFeeRecipient: built.platformFeeRecipient,
    };
  }

  if (typeof provider.signTransaction === 'function') {
    params.onProgress?.('Paso 1/3: Firma en Phantom la creación de la cuenta Buffer...');
    const signedInit = await provider.signTransaction(initTx);
    await broadcastSingleSignedTx(params.chainId, signedInit);

    for (let i = 0; i < writeTxs.length; i++) {
      params.onProgress?.(
        `Paso 2/3: Firma bloque BPF ${i + 1}/${writeTxs.length} en Phantom...`
      );
      const signedWrite = await provider.signTransaction(writeTxs[i]);
      await broadcastSingleSignedTx(params.chainId, signedWrite);
    }

    params.onProgress?.('Paso 3/3: Firma en Phantom el despliegue final (DeployWithMaxDataLen)...');
    const signedDeploy = await provider.signTransaction(deployTx);
    const finalSig = await broadcastSingleSignedTx(params.chainId, signedDeploy);

    return {
      programId: built.programId,
      programDataAddress: built.programDataAddress || '',
      signature: finalSig,
      bytecodeLength: built.bytecodeLength || 0,
      platformFeeSol: built.platformFeeSol,
      platformFeeRecipient: built.platformFeeRecipient,
    };
  }

  throw new Error('La billetera Phantom conectada no soporta firma de transacciones Solana.');
}

