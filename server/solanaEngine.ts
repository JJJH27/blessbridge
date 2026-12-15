import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmRawTransaction,
} from '@solana/web3.js';
import {
  ACCOUNT_SIZE,
  AccountState,
  AuthorityType,
  ExtensionType,
  LENGTH_SIZE,
  MINT_SIZE,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  TYPE_SIZE,
  createAssociatedTokenAccountIdempotentInstruction,
  createAssociatedTokenAccountInstruction,
  createInitializeDefaultAccountStateInstruction,
  createInitializeMetadataPointerInstruction,
  createInitializeMint2Instruction,
  createInitializeMintCloseAuthorityInstruction,
  createInitializeMintInstruction,
  createInitializeNonTransferableMintInstruction,
  createInitializePermanentDelegateInstruction,
  createInitializeTransferFeeConfigInstruction,
  createMintToCheckedInstruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  createThawAccountInstruction,
  createTransferInstruction,
  getAccount,
  getAssociatedTokenAddress,
  getMint,
  getMintLen,
} from '@solana/spl-token';
import {
  createInitializeInstruction as createTokenMetadataInitializeInstruction,
  createUpdateAuthorityInstruction as createTokenMetadataUpdateAuthorityInstruction,
  createUpdateFieldInstruction as createTokenMetadataUpdateFieldInstruction,
  pack as packTokenMetadata,
} from '@solana/spl-token-metadata';
import { ethers } from 'ethers';
import { resolveAndPersistSolanaMetadataUri } from './solanaMetadataStore.js';

export const METAPLEX_TOKEN_METADATA_PROGRAM_ID = new PublicKey(
  'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s'
);
export const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey(
  'BPFLoaderUpgradeab1e11111111111111111111111'
);
const METAPLEX_METADATA_ACCOUNT_SIZE = 679;

export function findMetaplexMetadataPda(mintPubkey: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [
      Buffer.from('metadata'),
      METAPLEX_TOKEN_METADATA_PROGRAM_ID.toBuffer(),
      mintPubkey.toBuffer(),
    ],
    METAPLEX_TOKEN_METADATA_PROGRAM_ID
  );
  return pda;
}

function encodeBorshString(str: string): Buffer {
  const utf8 = Buffer.from(str, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(utf8.length, 0);
  return Buffer.concat([len, utf8]);
}

function truncateUtf8(str: string, maxBytes: number): string {
  let out = str;
  while (Buffer.byteLength(out, 'utf8') > maxBytes && out.length > 0) {
    out = out.slice(0, -1);
  }
  return out;
}

/**
 * Builds the official Metaplex Token Metadata CreateMetadataAccountV3 instruction
 * (program: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s, discriminator: 33)
 * so Phantom, Solflare, Backpack and Solscan display classic SPL token Name, Symbol, and Image.
 */
export function createMetaplexMetadataV3Instruction(params: {
  metadataPda: PublicKey;
  mint: PublicKey;
  mintAuthority: PublicKey;
  payer: PublicKey;
  updateAuthority: PublicKey;
  name: string;
  symbol: string;
  uri: string;
  isMutable: boolean;
}): TransactionInstruction {
  const discriminator = Buffer.from([33]); // CreateMetadataAccountV3
  const nameBuf = encodeBorshString(truncateUtf8(params.name, 32));
  const symbolBuf = encodeBorshString(truncateUtf8(params.symbol, 10));
  const uriBuf = encodeBorshString(truncateUtf8(params.uri, 200));
  const sellerFeeBps = Buffer.alloc(2);
  sellerFeeBps.writeUInt16LE(0, 0);
  const creatorsNone = Buffer.from([0]); // Option<Vec<Creator>>::None
  const collectionNone = Buffer.from([0]); // Option<Collection>::None
  const usesNone = Buffer.from([0]); // Option<Uses>::None
  const isMutableBuf = Buffer.from([params.isMutable ? 1 : 0]);
  const collectionDetailsNone = Buffer.from([0]); // Option<CollectionDetails>::None

  const data = Buffer.concat([
    discriminator,
    nameBuf,
    symbolBuf,
    uriBuf,
    sellerFeeBps,
    creatorsNone,
    collectionNone,
    usesNone,
    isMutableBuf,
    collectionDetailsNone,
  ]);

  return new TransactionInstruction({
    programId: METAPLEX_TOKEN_METADATA_PROGRAM_ID,
    keys: [
      { pubkey: params.metadataPda, isSigner: false, isWritable: true },
      { pubkey: params.mint, isSigner: false, isWritable: false },
      { pubkey: params.mintAuthority, isSigner: true, isWritable: false },
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.updateAuthority, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export const SOLANA_FALLBACK_RPCS = [
  'https://api.mainnet-beta.solana.com',
  'https://solana-rpc.publicnode.com',
];

function getSolanaRpcCandidates(primaryRpcUrl: string): string[] {
  const clean = (primaryRpcUrl || '').trim();
  const list: string[] = [];
  if (clean) list.push(clean);
  for (const url of SOLANA_FALLBACK_RPCS) {
    if (!list.includes(url)) list.push(url);
  }
  return list;
}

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withSolanaFallback<T>(
  primaryRpcUrl: string,
  fn: (connection: Connection, rpcUrl: string) => Promise<T>,
  label: string,
  timeoutMs = 12000
): Promise<T> {
  const candidates = getSolanaRpcCandidates(primaryRpcUrl);
  let lastError: unknown = new Error('Sin nodos RPC de Solana disponibles.');
  for (const url of candidates) {
    const connection = new Connection(url, 'confirmed');
    try {
      return await withTimeout(fn(connection, url), timeoutMs, label);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

export async function getSolanaBalanceAndSlot(
  primaryRpcUrl: string,
  address: string
): Promise<{ lamports: bigint; balanceFormatted: string; slot: number }> {
  const pubkey = new PublicKey(address);
  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const [lamports, slot] = await Promise.all([
        conn.getBalance(pubkey, 'confirmed'),
        conn.getSlot('confirmed'),
      ]);
      const raw = BigInt(lamports);
      return {
        lamports: raw,
        balanceFormatted: ethers.formatUnits(raw, 9),
        slot,
      };
    },
    'solana-balance',
    8000
  );
}

export async function getSolanaSlotAndFee(
  primaryRpcUrl: string
): Promise<{ slot: number; baseFeeLamports: number; feeSolFormatted: string }> {
  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const slot = await conn.getSlot('confirmed');
      const baseFeeLamports = 5000;
      return {
        slot,
        baseFeeLamports,
        feeSolFormatted: (baseFeeLamports / LAMPORTS_PER_SOL).toFixed(6),
      };
    },
    'solana-slot',
    7000
  );
}

export async function getSolanaSplTokenInfo(
  primaryRpcUrl: string,
  mintAddress: string,
  userAddress?: string
): Promise<{
  address: string;
  programId: string;
  decimals: number;
  totalSupplyRaw: string;
  totalSupplyFormatted: string;
  userBalanceRaw: string;
  userBalanceFormatted: string;
  mintAuthority: string | null;
}> {
  const mintPubkey = new PublicKey(mintAddress);
  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const mintAccInfo = await conn.getAccountInfo(mintPubkey, 'confirmed');
      const tokenProgramId =
        mintAccInfo?.owner && mintAccInfo.owner.equals(TOKEN_2022_PROGRAM_ID)
          ? TOKEN_2022_PROGRAM_ID
          : TOKEN_PROGRAM_ID;
      const mintInfo = await getMint(conn, mintPubkey, 'confirmed', tokenProgramId);
      let userBalRaw = 0n;
      if (userAddress) {
        try {
          const ownerPubkey = new PublicKey(userAddress);
          const ata = await getAssociatedTokenAddress(mintPubkey, ownerPubkey, false, tokenProgramId);
          const acc = await getAccount(conn, ata, 'confirmed', tokenProgramId);
          userBalRaw = acc.amount;
        } catch {
          userBalRaw = 0n;
        }
      }
      return {
        address: mintPubkey.toBase58(),
        programId: tokenProgramId.toBase58(),
        decimals: mintInfo.decimals,
        totalSupplyRaw: mintInfo.supply.toString(),
        totalSupplyFormatted: ethers.formatUnits(mintInfo.supply, mintInfo.decimals),
        userBalanceRaw: userBalRaw.toString(),
        userBalanceFormatted: ethers.formatUnits(userBalRaw, mintInfo.decimals),
        mintAuthority: mintInfo.mintAuthority ? mintInfo.mintAuthority.toBase58() : null,
      };
    },
    'solana-spl-info',
    10000
  );
}

export async function estimateSolanaDeliveryFeeLamports(
  primaryRpcUrl: string,
  params: {
    assetKind: 'native' | 'erc20';
    recipient?: string;
    mintAddress?: string;
  }
): Promise<{
  estimatedFeeLamports: bigint;
  minAcceptedFeeLamports: bigint;
  estimatedFeeSolFormatted: string;
  needsAtaCreation: boolean;
}> {
  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const baseTxFee = 10000n; // 0.00001 SOL covers signature + priority buffer
      let ataRent = 0n;
      let needsAtaCreation = false;

      if (params.assetKind === 'erc20' && params.recipient && params.mintAddress) {
        try {
          const mintPubkey = new PublicKey(params.mintAddress);
          const recipientPubkey = new PublicKey(params.recipient);
          const ata = await getAssociatedTokenAddress(mintPubkey, recipientPubkey);
          const info = await conn.getAccountInfo(ata, 'confirmed');
          if (!info) {
            needsAtaCreation = true;
            const rent = await conn.getMinimumBalanceForRentExemption(ACCOUNT_SIZE);
            ataRent = BigInt(rent);
          }
        } catch {
          needsAtaCreation = true;
          ataRent = 2039280n; // standard SPL ATA rent-exempt minimum (~0.00203928 SOL)
        }
      }

      const total = baseTxFee + ataRent + 5000n; // small safety buffer
      const minAccepted = (total * 90n) / 100n;
      return {
        estimatedFeeLamports: total,
        minAcceptedFeeLamports: minAccepted,
        estimatedFeeSolFormatted: ethers.formatUnits(total, 9),
        needsAtaCreation,
      };
    },
    'solana-fee-est',
    9000
  );
}

export async function buildUnsignedSolanaTransferTx(
  primaryRpcUrl: string,
  params: {
    fromAddress: string;
    toAddress: string;
    assetKind: 'native' | 'erc20';
    mintAddress?: string;
    amountRaw: bigint;
  }
): Promise<{
  serializedTxBase64: string;
  blockhash: string;
  lastValidBlockHeight: number;
}> {
  const fromPubkey = new PublicKey(params.fromAddress);
  const toPubkey = new PublicKey(params.toAddress);

  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
      const tx = new Transaction({
        feePayer: fromPubkey,
        blockhash,
        lastValidBlockHeight,
      });

      if (params.assetKind === 'native') {
        tx.add(
          SystemProgram.transfer({
            fromPubkey,
            toPubkey,
            lamports: params.amountRaw,
          })
        );
      } else {
        if (!params.mintAddress) {
          throw new Error('Dirección Mint SPL requerida para transferir token en Solana.');
        }
        const mintPubkey = new PublicKey(params.mintAddress);
        const fromAta = await getAssociatedTokenAddress(mintPubkey, fromPubkey);
        const toAta = await getAssociatedTokenAddress(mintPubkey, toPubkey);

        const toAtaInfo = await conn.getAccountInfo(toAta, 'confirmed');
        if (!toAtaInfo) {
          tx.add(
            createAssociatedTokenAccountInstruction(fromPubkey, toAta, toPubkey, mintPubkey)
          );
        }
        tx.add(createTransferInstruction(fromAta, toAta, fromPubkey, params.amountRaw));
      }

      const serialized = tx.serialize({
        requireAllSignatures: false,
        verifySignatures: false,
      });
      return {
        serializedTxBase64: Buffer.from(serialized).toString('base64'),
        blockhash,
        lastValidBlockHeight,
      };
    },
    'solana-build-tx',
    12000
  );
}

export async function broadcastSignedSolanaTx(
  primaryRpcUrl: string,
  signedTxBase64: string
): Promise<{ signature: string }> {
  const rawBytes = Buffer.from(signedTxBase64, 'base64');
  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const signature = await sendAndConfirmRawTransaction(conn, rawBytes, {
        commitment: 'confirmed',
        skipPreflight: false,
      });
      return { signature };
    },
    'solana-broadcast',
    45000
  );
}

export async function verifySolanaTransferTx(
  primaryRpcUrl: string,
  params: {
    signature: string;
    expectedRecipient: string;
    assetKind: 'native' | 'erc20';
    mintAddress?: string;
    maxWaitMs?: number;
  }
): Promise<{
  confirmed: boolean;
  amountRaw: bigint;
  slot: number;
  senderAddress: string;
}> {
  const deadline = Date.now() + (params.maxWaitMs ?? 30000);
  const candidates = getSolanaRpcCandidates(primaryRpcUrl);
  const targetRecipient = new PublicKey(params.expectedRecipient).toBase58();
  const targetMint =
    params.assetKind === 'erc20' && params.mintAddress
      ? new PublicKey(params.mintAddress).toBase58()
      : null;

  while (Date.now() < deadline) {
    for (const url of candidates) {
      try {
        const conn = new Connection(url, 'confirmed');
        const parsed = await withTimeout(
          conn.getParsedTransaction(params.signature, {
            commitment: 'confirmed',
            maxSupportedTransactionVersion: 0,
          }),
          9000,
          'solana-verify-tx'
        );
        if (!parsed || !parsed.meta) continue;
        if (parsed.meta.err) {
          throw new Error('La transacción en Solana falló on-chain.');
        }

        const accountKeys = parsed.transaction.message.accountKeys.map((k) =>
          typeof k === 'string' ? k : k.pubkey.toBase58()
        );
        const senderAddress = accountKeys[0] || '';
        let verifiedAmount = 0n;

        if (params.assetKind === 'native') {
          const idx = accountKeys.findIndex((k) => k === targetRecipient);
          if (idx >= 0) {
            const pre = BigInt(parsed.meta.preBalances[idx] ?? 0);
            const post = BigInt(parsed.meta.postBalances[idx] ?? 0);
            if (post > pre) {
              verifiedAmount = post - pre;
            }
          }
        } else if (targetMint) {
          const preList = parsed.meta.preTokenBalances || [];
          const postList = parsed.meta.postTokenBalances || [];
          let preTotal = 0n;
          let postTotal = 0n;
          for (const b of preList) {
            if (b.mint === targetMint && b.owner === targetRecipient) {
              preTotal += BigInt(b.uiTokenAmount.amount || '0');
            }
          }
          for (const b of postList) {
            if (b.mint === targetMint && b.owner === targetRecipient) {
              postTotal += BigInt(b.uiTokenAmount.amount || '0');
            }
          }
          if (postTotal > preTotal) {
            verifiedAmount = postTotal - preTotal;
          }
        }

        return {
          confirmed: true,
          amountRaw: verifiedAmount,
          slot: parsed.slot,
          senderAddress,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('falló on-chain')) throw err;
      }
    }
    await sleep(1800);
  }

  return { confirmed: false, amountRaw: 0n, slot: 0, senderAddress: '' };
}

export async function deliverSolanaAssetFromCustody(
  primaryRpcUrl: string,
  custodyKeypair: Keypair,
  params: {
    recipient: string;
    assetKind: 'native' | 'erc20';
    mintAddress?: string;
    amountRaw: bigint;
    allowMintIfShort?: boolean;
  }
): Promise<{ signature: string; fromLockedSupply: boolean; actualFeeSpentLamports: bigint }> {
  const recipientPubkey = new PublicKey(params.recipient);

  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
      const tx = new Transaction({
        feePayer: custodyKeypair.publicKey,
        blockhash,
        lastValidBlockHeight,
      });

      let fromLockedSupply = true;
      let createdRecipientAta = false;
      let estimatedAtaRent = 0n;

      if (params.assetKind === 'native') {
        const custodyLamports = BigInt(await conn.getBalance(custodyKeypair.publicKey, 'confirmed'));
        const needed = params.amountRaw + 10000n;
        if (custodyLamports < needed) {
          throw new Error(
            `Suministro SOL bloqueado insuficiente en la bóveda de Solana (${ethers.formatUnits(custodyLamports, 9)} SOL disponibles).`
          );
        }
        tx.add(
          SystemProgram.transfer({
            fromPubkey: custodyKeypair.publicKey,
            toPubkey: recipientPubkey,
            lamports: params.amountRaw,
          })
        );
      } else {
        if (!params.mintAddress) {
          throw new Error('Mint SPL destino inválido.');
        }
        const mintPubkey = new PublicKey(params.mintAddress);
        const custodyAta = await getAssociatedTokenAddress(mintPubkey, custodyKeypair.publicKey);
        const recipientAta = await getAssociatedTokenAddress(mintPubkey, recipientPubkey);

        let heldSpl = 0n;
        try {
          const acc = await getAccount(conn, custodyAta, 'confirmed');
          heldSpl = acc.amount;
        } catch {
          heldSpl = 0n;
        }

        const recipientAtaInfo = await conn.getAccountInfo(recipientAta, 'confirmed');
        if (!recipientAtaInfo) {
          createdRecipientAta = true;
          try {
            estimatedAtaRent = BigInt(await conn.getMinimumBalanceForRentExemption(ACCOUNT_SIZE));
          } catch {
            estimatedAtaRent = 2039280n;
          }
          tx.add(
            createAssociatedTokenAccountInstruction(
              custodyKeypair.publicKey,
              recipientAta,
              recipientPubkey,
              mintPubkey
            )
          );
        }

        if (heldSpl >= params.amountRaw) {
          // PRIORITY 1: Deliver directly from locked/held SPL reserves in Solana custody
          tx.add(
            createTransferInstruction(
              custodyAta,
              recipientAta,
              custodyKeypair.publicKey,
              params.amountRaw
            )
          );
          fromLockedSupply = true;
        } else if (params.allowMintIfShort) {
          // PRIORITY 2: Mint 1:1 on Wrapped SPL Mint where bridge custody is mintAuthority
          tx.add(
            createMintToInstruction(
              mintPubkey,
              recipientAta,
              custodyKeypair.publicKey,
              params.amountRaw
            )
          );
          fromLockedSupply = false;
        } else {
          throw new Error(
            `Suministro SPL bloqueado insuficiente en Solana (${heldSpl.toString()} unidades disponibles en bóveda).`
          );
        }
      }

      tx.sign(custodyKeypair);
      const signature = await sendAndConfirmRawTransaction(conn, tx.serialize(), {
        commitment: 'confirmed',
        skipPreflight: false,
      });

      // Determine exact lamports spent on-chain by the custody wallet (tx fee + ATA rent if created)
      let actualFeeSpentLamports = 5000n + (createdRecipientAta ? estimatedAtaRent : 0n);
      try {
        const txDetails = await conn.getTransaction(signature, {
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        });
        if (txDetails?.meta) {
          const pre = BigInt(txDetails.meta.preBalances?.[0] ?? 0);
          const post = BigInt(txDetails.meta.postBalances?.[0] ?? 0);
          const principal = params.assetKind === 'native' ? params.amountRaw : 0n;
          if (pre > post + principal) {
            actualFeeSpentLamports = pre - post - principal;
          } else if (txDetails.meta.fee) {
            actualFeeSpentLamports = BigInt(txDetails.meta.fee);
          }
        }
      } catch {
        // Keep calculated fallback
      }

      return { signature, fromLockedSupply, actualFeeSpentLamports };
    },
    'solana-custody-deliver',
    45000
  );
}

export async function sendSolanaOneTimeGasStipend(
  primaryRpcUrl: string,
  custodyKeypair: Keypair,
  params: {
    recipient: string;
    stipendLamports: bigint;
  }
): Promise<{ signature: string; sentLamports: bigint } | null> {
  if (params.stipendLamports <= 0n) return null;
  const recipientPubkey = new PublicKey(params.recipient);

  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const [custodyBalNum, recipientBalNum, rentExemptMinNum, latest] = await Promise.all([
        conn.getBalance(custodyKeypair.publicKey, 'confirmed'),
        conn.getBalance(recipientPubkey, 'confirmed'),
        conn.getMinimumBalanceForRentExemption(0),
        conn.getLatestBlockhash('confirmed'),
      ]);
      const custodyBal = BigInt(custodyBalNum);
      const recipientBal = BigInt(recipientBalNum);
      const rentExemptMin = BigInt(rentExemptMinNum);

      // Solana requires a brand-new 0-lamport system account to receive at least rentExemptMin (~0.00089088 SOL)
      let amountToSend = params.stipendLamports;
      if (recipientBal === 0n && amountToSend < rentExemptMin) {
        amountToSend = rentExemptMin;
      }

      const txFeeReserve = 10000n;
      if (custodyBal < amountToSend + txFeeReserve + rentExemptMin) {
        return null;
      }

      const tx = new Transaction({
        feePayer: custodyKeypair.publicKey,
        blockhash: latest.blockhash,
        lastValidBlockHeight: latest.lastValidBlockHeight,
      });
      tx.add(
        SystemProgram.transfer({
          fromPubkey: custodyKeypair.publicKey,
          toPubkey: recipientPubkey,
          lamports: amountToSend,
        })
      );
      tx.sign(custodyKeypair);
      const signature = await sendAndConfirmRawTransaction(conn, tx.serialize(), {
        commitment: 'confirmed',
        skipPreflight: false,
      });
      return { signature, sentLamports: amountToSend };
    },
    'solana-gas-stipend',
    35000
  );
}

export async function createWrappedSplMintOnSolana(
  primaryRpcUrl: string,
  custodyKeypair: Keypair,
  params: {
    decimals: number;
    initialRecipient: string;
    initialAmountRaw: bigint;
  }
): Promise<{ mintAddress: string; signature: string }> {
  const recipientPubkey = new PublicKey(params.initialRecipient);
  const safeDecimals = Math.min(Math.max(Number(params.decimals) || 9, 0), 9);

  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const mintKeypair = Keypair.generate();
      const mintRent = await conn.getMinimumBalanceForRentExemption(MINT_SIZE);
      const recipientAta = await getAssociatedTokenAddress(mintKeypair.publicKey, recipientPubkey);
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');

      const tx = new Transaction({
        feePayer: custodyKeypair.publicKey,
        blockhash,
        lastValidBlockHeight,
      });

      tx.add(
        SystemProgram.createAccount({
          fromPubkey: custodyKeypair.publicKey,
          newAccountPubkey: mintKeypair.publicKey,
          space: MINT_SIZE,
          lamports: mintRent,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMintInstruction(
          mintKeypair.publicKey,
          safeDecimals,
          custodyKeypair.publicKey,
          custodyKeypair.publicKey
        ),
        createAssociatedTokenAccountInstruction(
          custodyKeypair.publicKey,
          recipientAta,
          recipientPubkey,
          mintKeypair.publicKey
        )
      );

      if (params.initialAmountRaw > 0n) {
        tx.add(
          createMintToInstruction(
            mintKeypair.publicKey,
            recipientAta,
            custodyKeypair.publicKey,
            params.initialAmountRaw
          )
        );
      }

      tx.sign(custodyKeypair, mintKeypair);
      const signature = await sendAndConfirmRawTransaction(conn, tx.serialize(), {
        commitment: 'confirmed',
        skipPreflight: false,
      });
      return {
        mintAddress: mintKeypair.publicKey.toBase58(),
        signature,
      };
    },
    'solana-create-wrapped-mint',
    45000
  );
}

export interface SolanaCreateTokenParams {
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
  publicBaseUrl?: string;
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
  platformFeeLamports?: bigint;
  platformFeeRecipient?: string;
}

const SOLANA_U64_MAX = 18446744073709551615n;

function resolveSolanaTokenLayout(
  params: SolanaCreateTokenParams,
  mintPubkey: PublicKey,
  payerPubkey: PublicKey,
  resolvedUriOverride?: string
) {
  const isToken2022 = params.programStandard === 'token-2022';
  const programId = isToken2022 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
  const extensions: ExtensionType[] = [];

  if (isToken2022) {
    extensions.push(ExtensionType.MetadataPointer);
    if (params.transferFeeEnabled) extensions.push(ExtensionType.TransferFeeConfig);
    if (params.mintCloseAuthority) extensions.push(ExtensionType.MintCloseAuthority);
    if (params.permanentDelegate) extensions.push(ExtensionType.PermanentDelegate);
    if (params.nonTransferable) extensions.push(ExtensionType.NonTransferable);
    if (params.defaultAccountFrozen) extensions.push(ExtensionType.DefaultAccountState);
  }

  const mintLen = isToken2022 ? getMintLen(extensions) : MINT_SIZE;
  const safeName = truncateUtf8((params.name || 'Terra Token').trim(), 32);
  const safeSymbol = truncateUtf8((params.symbol || 'TKN').trim().toUpperCase(), 10);
  const safeUri = truncateUtf8((resolvedUriOverride ?? params.logoUri ?? '').trim(), 200);
  const safeDescription = truncateUtf8((params.description || '').trim(), 200);

  const additionalMetadata: Array<readonly [string, string]> = [];
  if (safeDescription) additionalMetadata.push(['description', safeDescription]);
  const safeProject = truncateUtf8((params.projectUrl || '').trim(), 128);
  const safeTelegram = truncateUtf8((params.telegramUrl || '').trim(), 128);
  const safeDiscord = truncateUtf8((params.discordUrl || '').trim(), 128);
  const safeX = truncateUtf8((params.xUrl || '').trim(), 128);
  if (safeProject) additionalMetadata.push(['website', safeProject]);
  if (safeTelegram) additionalMetadata.push(['telegram', safeTelegram]);
  if (safeDiscord) additionalMetadata.push(['discord', safeDiscord]);
  if (safeX) additionalMetadata.push(['x', safeX]);

  const metadataLen = isToken2022
    ? TYPE_SIZE +
      LENGTH_SIZE +
      packTokenMetadata({
        mint: mintPubkey,
        name: safeName,
        symbol: safeSymbol,
        uri: safeUri,
        updateAuthority: payerPubkey,
        additionalMetadata,
      }).length
    : METAPLEX_METADATA_ACCOUNT_SIZE;

  return {
    isToken2022,
    programId,
    extensions,
    mintLen,
    metadataLen,
    // For Token-2022, metadata is reallocated inside the Mint account (add 32B safety cushion).
    // For SPL Classic, Metaplex Token Metadata V3 allocates its own 679-byte PDA account.
    totalMintSpace: isToken2022 ? mintLen + metadataLen + 32 : mintLen,
    safeName,
    safeSymbol,
    safeUri,
    safeDescription,
  };
}

export async function estimateSolanaTokenCreationRent(
  primaryRpcUrl: string,
  params: Partial<SolanaCreateTokenParams>
): Promise<{
  programId: string;
  mintAccountBytes: number;
  metadataBytes: number;
  mintRentLamports: string;
  metadataRentLamports: string;
  ataRentLamports: string;
  networkFeeLamports: string;
  platformFeeLamports: string;
  platformFeeSol: string;
  platformFeeRecipient: string;
  totalEstimatedLamports: string;
  totalEstimatedSol: string;
  extensionCount: number;
}> {
  const dummyMint = Keypair.generate().publicKey;
  const dummyPayer = Keypair.generate().publicKey;
  const sampleUri =
    params.publicBaseUrl && params.publicBaseUrl.trim()
      ? `${params.publicBaseUrl.trim().replace(/\/+$/, '')}/m/${dummyMint.toBase58()}.json`
      : params.logoUri || '';

  const layout = resolveSolanaTokenLayout(
    {
      payerAddress: dummyPayer.toBase58(),
      programStandard: params.programStandard === 'spl-token' ? 'spl-token' : 'token-2022',
      name: params.name || 'Bless Token',
      symbol: params.symbol || 'BLS',
      description: params.description || '',
      logoUri: params.logoUri || '',
      decimals: Number(params.decimals ?? 9),
      initialSupply: params.initialSupply || '1000000',
      revokeMintAuthority: Boolean(params.revokeMintAuthority),
      enableFreezeAuthority: Boolean(params.enableFreezeAuthority),
      immutableMetadata: Boolean(params.immutableMetadata),
      transferFeeEnabled: Boolean(params.transferFeeEnabled),
      transferFeeBps: Number(params.transferFeeBps ?? 100),
      mintCloseAuthority: Boolean(params.mintCloseAuthority),
      permanentDelegate: Boolean(params.permanentDelegate),
      nonTransferable: Boolean(params.nonTransferable),
      defaultAccountFrozen: Boolean(params.defaultAccountFrozen),
    },
    dummyMint,
    dummyPayer,
    sampleUri
  );

  const platformFeeLamports =
    params.platformFeeLamports && params.platformFeeLamports > 0n && params.platformFeeRecipient
      ? params.platformFeeLamports
      : 0n;
  const platformFeeRecipient =
    platformFeeLamports > 0n && params.platformFeeRecipient ? params.platformFeeRecipient : '';

  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const ataSpace =
        ACCOUNT_SIZE +
        (layout.isToken2022 ? (params.transferFeeEnabled ? 20 : 8) : 0);
      const [mintRent, metaplexRent, ataRent] = await Promise.all([
        conn.getMinimumBalanceForRentExemption(layout.totalMintSpace),
        layout.isToken2022
          ? Promise.resolve(0)
          : conn.getMinimumBalanceForRentExemption(METAPLEX_METADATA_ACCOUNT_SIZE),
        conn.getMinimumBalanceForRentExemption(ataSpace),
      ]);
      // 2 signatures (10,000 lamports) + modest priority fee buffer (~10,000 lamports)
      const networkFee = 20000n;
      const total =
        BigInt(mintRent) + BigInt(metaplexRent) + BigInt(ataRent) + networkFee + platformFeeLamports;
      return {
        programId: layout.programId.toBase58(),
        mintAccountBytes: layout.mintLen,
        metadataBytes: layout.metadataLen,
        mintRentLamports: BigInt(mintRent).toString(),
        metadataRentLamports: BigInt(metaplexRent).toString(),
        ataRentLamports: BigInt(ataRent).toString(),
        networkFeeLamports: networkFee.toString(),
        platformFeeLamports: platformFeeLamports.toString(),
        platformFeeSol: ethers.formatUnits(platformFeeLamports, 9),
        platformFeeRecipient,
        totalEstimatedLamports: total.toString(),
        totalEstimatedSol: ethers.formatUnits(total, 9),
        extensionCount: layout.extensions.length,
      };
    },
    'solana-token-rent',
    10000
  );
}

export async function buildUnsignedSolanaCreateTokenTx(
  primaryRpcUrl: string,
  params: SolanaCreateTokenParams
): Promise<{
  serializedTxBase64: string;
  mintAddress: string;
  recipientAta: string;
  metadataPda: string;
  metadataUri: string;
  usedAutoJsonWrapper: boolean;
  programId: string;
  estimatedRentLamports: string;
  estimatedRentSol: string;
  platformFeeLamports: string;
  platformFeeSol: string;
  platformFeeRecipient: string;
  instructionCount: number;
  mintedAmountFormatted: string;
}> {
  const payerPubkey = new PublicKey(params.payerAddress);
  const recipientPubkey = params.recipientAddress?.trim()
    ? new PublicKey(params.recipientAddress.trim())
    : payerPubkey;
  const safeDecimals = Math.max(0, Math.min(9, Math.floor(Number(params.decimals) || 0)));

  const supplyStr = String(params.initialSupply || '0').trim().replace(/,/g, '');
  if (!supplyStr || Number(supplyStr) <= 0) {
    throw new Error('El suministro inicial debe ser mayor a cero.');
  }
  const initialSupplyRaw = ethers.parseUnits(supplyStr, safeDecimals);
  if (initialSupplyRaw > SOLANA_U64_MAX) {
    throw new Error(
      `El suministro inicial con ${safeDecimals} decimales supera el máximo u64 de Solana (18,446,744,073,709,551,615 unidades). Reduce el suministro o los decimales.`
    );
  }

  const mintKeypair = Keypair.generate();
  const mintAddress = mintKeypair.publicKey.toBase58();
  const cleanName = truncateUtf8((params.name || 'Terra Token').trim(), 32);
  const cleanSymbol = truncateUtf8((params.symbol || 'TKN').trim().toUpperCase(), 10);
  const cleanDescription = truncateUtf8((params.description || '').trim(), 200);

  // Build & persist canonical Metaplex JSON metadata document so Phantom/Solscan display Name, Symbol & Image
  const resolvedMeta = resolveAndPersistSolanaMetadataUri({
    mintAddress,
    name: cleanName,
    symbol: cleanSymbol,
    description: cleanDescription,
    logoUri: params.logoUri || '',
    projectUrl: params.projectUrl || '',
    telegramUrl: params.telegramUrl || '',
    discordUrl: params.discordUrl || '',
    xUrl: params.xUrl || '',
    publicBaseUrl: params.publicBaseUrl,
  });

  const layout = resolveSolanaTokenLayout(
    params,
    mintKeypair.publicKey,
    payerPubkey,
    resolvedMeta.onChainUri
  );
  const metadataPda = layout.isToken2022
    ? mintKeypair.publicKey
    : findMetaplexMetadataPda(mintKeypair.publicKey);

  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const ataSpace =
        ACCOUNT_SIZE +
        (layout.isToken2022 ? (params.transferFeeEnabled ? 20 : 8) : 0);
      const [mintRent, metaplexRent, ataRent, latest] = await Promise.all([
        conn.getMinimumBalanceForRentExemption(layout.totalMintSpace),
        layout.isToken2022
          ? Promise.resolve(0)
          : conn.getMinimumBalanceForRentExemption(METAPLEX_METADATA_ACCOUNT_SIZE),
        conn.getMinimumBalanceForRentExemption(ataSpace),
        conn.getLatestBlockhash('confirmed'),
      ]);

      const tx = new Transaction({
        feePayer: payerPubkey,
        blockhash: latest.blockhash,
        lastValidBlockHeight: latest.lastValidBlockHeight,
      });

      // 0. Priority compute unit price for fast, reliable confirmation on Solana Mainnet
      tx.add(
        ComputeBudgetProgram.setComputeUnitPrice({
          microLamports: 25_000,
        })
      );

      // 1. Allocate Mint Account (space = mintLen; for Token-2022 lamports also covers metadata realloc)
      tx.add(
        SystemProgram.createAccount({
          fromPubkey: payerPubkey,
          newAccountPubkey: mintKeypair.publicKey,
          space: layout.mintLen,
          lamports: mintRent,
          programId: layout.programId,
        })
      );

      // 2. Initialize Token-2022 Mint Extensions (MUST run BEFORE initializeMint2!)
      if (layout.isToken2022) {
        tx.add(
          createInitializeMetadataPointerInstruction(
            mintKeypair.publicKey,
            payerPubkey,
            mintKeypair.publicKey,
            TOKEN_2022_PROGRAM_ID
          )
        );

        if (params.transferFeeEnabled) {
          const bps = Math.max(0, Math.min(1000, Math.floor(Number(params.transferFeeBps) || 0)));
          const maxFeeStr = String(params.maxTransferFee || '1000').trim() || '1000';
          const maxFeeRaw = ethers.parseUnits(maxFeeStr, safeDecimals);
          const clampedMaxFee = maxFeeRaw > SOLANA_U64_MAX ? SOLANA_U64_MAX : maxFeeRaw;
          const withdrawAuth = params.withdrawFeeAuthority?.trim()
            ? new PublicKey(params.withdrawFeeAuthority.trim())
            : payerPubkey;
          tx.add(
            createInitializeTransferFeeConfigInstruction(
              mintKeypair.publicKey,
              payerPubkey,
              withdrawAuth,
              bps,
              clampedMaxFee,
              TOKEN_2022_PROGRAM_ID
            )
          );
        }

        if (params.mintCloseAuthority) {
          tx.add(
            createInitializeMintCloseAuthorityInstruction(
              mintKeypair.publicKey,
              payerPubkey,
              TOKEN_2022_PROGRAM_ID
            )
          );
        }

        if (params.permanentDelegate) {
          tx.add(
            createInitializePermanentDelegateInstruction(
              mintKeypair.publicKey,
              payerPubkey,
              TOKEN_2022_PROGRAM_ID
            )
          );
        }

        if (params.nonTransferable) {
          tx.add(
            createInitializeNonTransferableMintInstruction(
              mintKeypair.publicKey,
              TOKEN_2022_PROGRAM_ID
            )
          );
        }

        if (params.defaultAccountFrozen) {
          tx.add(
            createInitializeDefaultAccountStateInstruction(
              mintKeypair.publicKey,
              AccountState.Frozen,
              TOKEN_2022_PROGRAM_ID
            )
          );
        }
      }

      // 3. Initialize Mint (Freeze Authority is mandatory if defaultAccountFrozen is active)
      const freezeAuth =
        params.enableFreezeAuthority || (layout.isToken2022 && params.defaultAccountFrozen)
          ? payerPubkey
          : null;

      tx.add(
        createInitializeMint2Instruction(
          mintKeypair.publicKey,
          safeDecimals,
          payerPubkey,
          freezeAuth,
          layout.programId
        )
      );

      // 4. Write On-Chain Metadata (MUST execute BEFORE revoking Mint Authority!)
      if (layout.isToken2022) {
        tx.add(
          createTokenMetadataInitializeInstruction({
            programId: TOKEN_2022_PROGRAM_ID,
            metadata: mintKeypair.publicKey,
            updateAuthority: payerPubkey,
            mint: mintKeypair.publicKey,
            mintAuthority: payerPubkey,
            name: layout.safeName,
            symbol: layout.safeSymbol,
            uri: layout.safeUri,
          })
        );

        if (layout.safeDescription) {
          tx.add(
            createTokenMetadataUpdateFieldInstruction({
              programId: TOKEN_2022_PROGRAM_ID,
              metadata: mintKeypair.publicKey,
              updateAuthority: payerPubkey,
              field: 'description',
              value: layout.safeDescription,
            })
          );
        }

        if (params.immutableMetadata) {
          tx.add(
            createTokenMetadataUpdateAuthorityInstruction({
              programId: TOKEN_2022_PROGRAM_ID,
              metadata: mintKeypair.publicKey,
              oldAuthority: payerPubkey,
              newAuthority: null,
            })
          );
        }
      } else {
        // SPL Token Clásico: Write official Metaplex Token Metadata V3 PDA on-chain
        // so Phantom, Solflare, Jupiter and Solscan show exact Name, Symbol & Logo Image!
        tx.add(
          createMetaplexMetadataV3Instruction({
            metadataPda,
            mint: mintKeypair.publicKey,
            mintAuthority: payerPubkey,
            payer: payerPubkey,
            updateAuthority: payerPubkey,
            name: layout.safeName,
            symbol: layout.safeSymbol,
            uri: layout.safeUri,
            isMutable: !params.immutableMetadata,
          })
        );
      }

      // 5. Create Recipient Associated Token Account (Idempotent ATA)
      const recipientAta = await getAssociatedTokenAddress(
        mintKeypair.publicKey,
        recipientPubkey,
        false,
        layout.programId
      );
      tx.add(
        createAssociatedTokenAccountIdempotentInstruction(
          payerPubkey,
          recipientAta,
          recipientPubkey,
          mintKeypair.publicKey,
          layout.programId
        )
      );

      // If accounts default to Frozen, thaw the recipient's ATA so initial MintToChecked succeeds
      if (layout.isToken2022 && params.defaultAccountFrozen) {
        tx.add(
          createThawAccountInstruction(
            recipientAta,
            mintKeypair.publicKey,
            payerPubkey,
            [],
            layout.programId
          )
        );
      }

      // 6. Mint Initial Supply with MintToChecked (includes decimals for clear wallet balance display)
      tx.add(
        createMintToCheckedInstruction(
          mintKeypair.publicKey,
          recipientAta,
          payerPubkey,
          initialSupplyRaw,
          safeDecimals,
          [],
          layout.programId
        )
      );

      // 7. Optionally revoke Mint Authority atomically AFTER metadata + initial mint
      if (params.revokeMintAuthority) {
        tx.add(
          createSetAuthorityInstruction(
            mintKeypair.publicKey,
            payerPubkey,
            AuthorityType.MintTokens,
            null,
            [],
            layout.programId
          )
        );
      }

      // 8. Atomic Admin-configured additional platform fee transfer (if > 0)
      const platformFeeLamports =
        params.platformFeeLamports && params.platformFeeLamports > 0n && params.platformFeeRecipient
          ? params.platformFeeLamports
          : 0n;
      const platformFeeRecipient =
        platformFeeLamports > 0n && params.platformFeeRecipient
          ? new PublicKey(params.platformFeeRecipient).toBase58()
          : '';
      if (platformFeeLamports > 0n && platformFeeRecipient) {
        tx.add(
          SystemProgram.transfer({
            fromPubkey: payerPubkey,
            toPubkey: new PublicKey(platformFeeRecipient),
            lamports: platformFeeLamports,
          })
        );
      }

      // Partial-sign with newly generated Mint Keypair; user's Phantom adds feePayer + authority signature
      tx.partialSign(mintKeypair);

      const serialized = tx.serialize({
        requireAllSignatures: false,
        verifySignatures: false,
      });

      const totalRent =
        BigInt(mintRent) + BigInt(metaplexRent) + BigInt(ataRent) + 20000n + platformFeeLamports;
      return {
        serializedTxBase64: Buffer.from(serialized).toString('base64'),
        mintAddress,
        recipientAta: recipientAta.toBase58(),
        metadataPda: metadataPda.toBase58(),
        metadataUri: layout.safeUri,
        usedAutoJsonWrapper: resolvedMeta.usedAutoJsonWrapper,
        programId: layout.programId.toBase58(),
        estimatedRentLamports: totalRent.toString(),
        estimatedRentSol: ethers.formatUnits(totalRent, 9),
        platformFeeLamports: platformFeeLamports.toString(),
        platformFeeSol: ethers.formatUnits(platformFeeLamports, 9),
        platformFeeRecipient,
        instructionCount: tx.instructions.length,
        mintedAmountFormatted: ethers.formatUnits(initialSupplyRaw, safeDecimals),
      };
    },
    'solana-build-create-token',
    15000
  );
}

/**
 * Verifies live on-chain Mint supply, recipient ATA balance, and Metadata account after creation.
 */
export async function verifyCreatedSolanaTokenOnChain(
  primaryRpcUrl: string,
  mintAddress: string,
  recipientAddress: string
): Promise<{
  verified: boolean;
  programId: string;
  decimals: number;
  totalSupplyFormatted: string;
  recipientBalanceFormatted: string;
  metadataAccountExists: boolean;
  metadataPda: string;
}> {
  const mintPubkey = new PublicKey(mintAddress);
  const recipientPubkey = new PublicKey(recipientAddress);

  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const mintAcc = await conn.getAccountInfo(mintPubkey, 'confirmed');
      if (!mintAcc) {
        throw new Error('Cuenta Mint aún no propagada en la red Solana.');
      }
      const is2022 = mintAcc.owner.equals(TOKEN_2022_PROGRAM_ID);
      const programId = is2022 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
      const mintInfo = await getMint(conn, mintPubkey, 'confirmed', programId);
      const ata = await getAssociatedTokenAddress(mintPubkey, recipientPubkey, false, programId);
      let bal = 0n;
      try {
        const ataInfo = await getAccount(conn, ata, 'confirmed', programId);
        bal = ataInfo.amount;
      } catch {
        bal = 0n;
      }

      const metaPda = is2022 ? mintPubkey : findMetaplexMetadataPda(mintPubkey);
      const metaInfo = is2022 ? mintAcc : await conn.getAccountInfo(metaPda, 'confirmed');

      return {
        verified: bal > 0n,
        programId: programId.toBase58(),
        decimals: mintInfo.decimals,
        totalSupplyFormatted: ethers.formatUnits(mintInfo.supply, mintInfo.decimals),
        recipientBalanceFormatted: ethers.formatUnits(bal, mintInfo.decimals),
        metadataAccountExists: Boolean(metaInfo && metaInfo.data.length > 0),
        metadataPda: metaPda.toBase58(),
      };
    },
    'solana-verify-created-token',
    12000
  );
}

/* ============================================================================
 * REAL SOLANA SMART CONTRACT DEPLOYMENT (BPF Upgradeable Loader .so ELF)
 * ============================================================================ */

const BPF_BUFFER_HEADER_SIZE = 37; // UpgradeableLoaderState::Buffer metadata size
const BPF_PROGRAM_ACCOUNT_SIZE = 36; // UpgradeableLoaderState::Program size
const BPF_PROGRAM_DATA_HEADER_SIZE = 45; // UpgradeableLoaderState::ProgramData metadata size
const BPF_WRITE_CHUNK_SIZE = 880; // Safe chunk size under 1232-byte Solana UDP MTU

function validateSolanaElfBinary(buf: Buffer): void {
  if (!buf || buf.length < 64) {
    throw new Error('El binario del programa Solana (.so) es demasiado pequeño o inválido.');
  }
  // ELF magic header: 0x7F 'E' 'L' 'F'
  if (buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) {
    throw new Error(
      'El archivo cargado no es un binario ELF (.so) válido compilado para Solana BPF/SBF.'
    );
  }
  // ELF64 class (2) & little-endian (1)
  if (buf[4] !== 2 || buf[5] !== 1) {
    throw new Error('El binario ELF debe ser de 64 bits little-endian (target sbf-solana-solana).');
  }
  if (buf.length > 512 * 1024) {
    throw new Error(
      'El binario supera el límite de despliegue directo desde navegador (512 KB). Usa un programa optimizado.'
    );
  }
}

export async function estimateSolanaProgramDeployRent(
  primaryRpcUrl: string,
  bytecodeLength: number,
  platformFee?: { lamports?: bigint; recipient?: string }
): Promise<{
  bytecodeLength: number;
  writeChunks: number;
  bufferRentLamports: string;
  programRentLamports: string;
  programDataRentLamports: string;
  networkFeesLamports: string;
  platformFeeLamports: string;
  platformFeeSol: string;
  platformFeeRecipient: string;
  totalEstimatedLamports: string;
  totalEstimatedSol: string;
}> {
  const safeLen = Math.max(64, Math.min(512 * 1024, Math.floor(Number(bytecodeLength) || 0)));
  const writeChunks = Math.ceil(safeLen / BPF_WRITE_CHUNK_SIZE);
  const feeLamports =
    platformFee?.lamports && platformFee.lamports > 0n && platformFee.recipient
      ? platformFee.lamports
      : 0n;
  const feeRecipient = feeLamports > 0n && platformFee?.recipient ? platformFee.recipient : '';

  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const [bufferRent, programRent, programDataRent] = await Promise.all([
        conn.getMinimumBalanceForRentExemption(BPF_BUFFER_HEADER_SIZE + safeLen),
        conn.getMinimumBalanceForRentExemption(BPF_PROGRAM_ACCOUNT_SIZE),
        conn.getMinimumBalanceForRentExemption(BPF_PROGRAM_DATA_HEADER_SIZE + safeLen),
      ]);
      // Note: On DeployWithMaxDataLen, buffer lamports are closed/refunded to payer,
      // while ProgramData rent is funded. Peak SOL needed includes Buffer + Program + ProgramData + Tx fees + Platform fee.
      const txCount = BigInt(writeChunks + 2);
      const networkFees = txCount * 10000n;
      const total =
        BigInt(bufferRent) + BigInt(programRent) + BigInt(programDataRent) + networkFees + feeLamports;

      return {
        bytecodeLength: safeLen,
        writeChunks,
        bufferRentLamports: BigInt(bufferRent).toString(),
        programRentLamports: BigInt(programRent).toString(),
        programDataRentLamports: BigInt(programDataRent).toString(),
        networkFeesLamports: networkFees.toString(),
        platformFeeLamports: feeLamports.toString(),
        platformFeeSol: ethers.formatUnits(feeLamports, 9),
        platformFeeRecipient: feeRecipient,
        totalEstimatedLamports: total.toString(),
        totalEstimatedSol: ethers.formatUnits(total, 9),
      };
    },
    'solana-program-rent',
    10000
  );
}

/**
 * Builds the real sequence of Solana BPF Upgradeable Loader transactions:
 *  1) Create Buffer Account + InitializeBuffer (+ atomic Admin platform fee if > 0, partial-signed by bufferKeypair)
 *  2) Chunked Write instructions (880 bytes/tx)
 *  3) Create Program Account + DeployWithMaxDataLen (partial-signed by programKeypair)
 *  4) Optional SetAuthority(null) if immutable deployment requested
 */
export async function buildSolanaProgramDeployTxs(
  primaryRpcUrl: string,
  params: {
    payerAddress: string;
    elfBytesBase64: string;
    immutable?: boolean;
    platformFeeLamports?: bigint;
    platformFeeRecipient?: string;
  }
): Promise<{
  programId: string;
  programDataAddress: string;
  bufferAddress: string;
  bytecodeLength: number;
  initBufferTxBase64: string;
  writeTxsBase64: string[];
  deployTxBase64: string;
  platformFeeLamports: string;
  platformFeeSol: string;
  platformFeeRecipient: string;
  estimatedTotalSol: string;
}> {
  const payerPubkey = new PublicKey(params.payerAddress);
  const elfBytes = Buffer.from(params.elfBytesBase64 || '', 'base64');
  validateSolanaElfBinary(elfBytes);

  const feeLamports =
    params.platformFeeLamports && params.platformFeeLamports > 0n && params.platformFeeRecipient
      ? params.platformFeeLamports
      : 0n;
  const feeRecipient =
    feeLamports > 0n && params.platformFeeRecipient
      ? new PublicKey(params.platformFeeRecipient).toBase58()
      : '';

  const bufferKeypair = Keypair.generate();
  const programKeypair = Keypair.generate();
  const [programDataPda] = PublicKey.findProgramAddressSync(
    [programKeypair.publicKey.toBuffer()],
    BPF_LOADER_UPGRADEABLE_PROGRAM_ID
  );

  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const [bufferRent, programRent, programDataRent, latest] = await Promise.all([
        conn.getMinimumBalanceForRentExemption(BPF_BUFFER_HEADER_SIZE + elfBytes.length),
        conn.getMinimumBalanceForRentExemption(BPF_PROGRAM_ACCOUNT_SIZE),
        conn.getMinimumBalanceForRentExemption(BPF_PROGRAM_DATA_HEADER_SIZE + elfBytes.length),
        conn.getLatestBlockhash('confirmed'),
      ]);

      // TX 1: Create Buffer Account + InitializeBuffer (discriminator 0u32 LE) + atomic platform fee if configured
      const initBufferData = Buffer.alloc(4);
      initBufferData.writeUInt32LE(0, 0);

      const initTx = new Transaction({
        feePayer: payerPubkey,
        blockhash: latest.blockhash,
        lastValidBlockHeight: latest.lastValidBlockHeight,
      });
      initTx.add(
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }),
        SystemProgram.createAccount({
          fromPubkey: payerPubkey,
          newAccountPubkey: bufferKeypair.publicKey,
          lamports: bufferRent,
          space: BPF_BUFFER_HEADER_SIZE + elfBytes.length,
          programId: BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
        }),
        new TransactionInstruction({
          programId: BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
          keys: [
            { pubkey: bufferKeypair.publicKey, isSigner: false, isWritable: true },
            { pubkey: payerPubkey, isSigner: false, isWritable: false },
          ],
          data: initBufferData,
        })
      );
      if (feeLamports > 0n && feeRecipient) {
        initTx.add(
          SystemProgram.transfer({
            fromPubkey: payerPubkey,
            toPubkey: new PublicKey(feeRecipient),
            lamports: feeLamports,
          })
        );
      }
      initTx.partialSign(bufferKeypair);

      // TX 2..N: Chunked Write instructions (discriminator 1u32 LE + offset u32 LE + bytes Vec<u8> [u64 LE len + data])
      const writeTxsBase64: string[] = [];
      for (let offset = 0; offset < elfBytes.length; offset += BPF_WRITE_CHUNK_SIZE) {
        const chunk = elfBytes.subarray(offset, Math.min(offset + BPF_WRITE_CHUNK_SIZE, elfBytes.length));
        const header = Buffer.alloc(16);
        header.writeUInt32LE(1, 0); // UpgradeableLoaderInstruction::Write
        header.writeUInt32LE(offset, 4);
        header.writeBigUInt64LE(BigInt(chunk.length), 8);
        const writeData = Buffer.concat([header, chunk]);

        const writeTx = new Transaction({
          feePayer: payerPubkey,
          blockhash: latest.blockhash,
          lastValidBlockHeight: latest.lastValidBlockHeight,
        });
        writeTx.add(
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }),
          new TransactionInstruction({
            programId: BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
            keys: [
              { pubkey: bufferKeypair.publicKey, isSigner: false, isWritable: true },
              { pubkey: payerPubkey, isSigner: true, isWritable: false },
            ],
            data: writeData,
          })
        );
        writeTxsBase64.push(
          Buffer.from(
            writeTx.serialize({ requireAllSignatures: false, verifySignatures: false })
          ).toString('base64')
        );
      }

      // FINAL TX: Create Program Account + DeployWithMaxDataLen (discriminator 2u32 LE + max_data_len u64 LE)
      const deployData = Buffer.alloc(12);
      deployData.writeUInt32LE(2, 0); // UpgradeableLoaderInstruction::DeployWithMaxDataLen
      deployData.writeBigUInt64LE(BigInt(elfBytes.length), 4);

      const deployTx = new Transaction({
        feePayer: payerPubkey,
        blockhash: latest.blockhash,
        lastValidBlockHeight: latest.lastValidBlockHeight,
      });
      deployTx.add(
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 25_000 }),
        SystemProgram.createAccount({
          fromPubkey: payerPubkey,
          newAccountPubkey: programKeypair.publicKey,
          lamports: programRent,
          space: BPF_PROGRAM_ACCOUNT_SIZE,
          programId: BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
        }),
        new TransactionInstruction({
          programId: BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
          keys: [
            { pubkey: payerPubkey, isSigner: true, isWritable: true },
            { pubkey: programDataPda, isSigner: false, isWritable: true },
            { pubkey: programKeypair.publicKey, isSigner: false, isWritable: true },
            { pubkey: bufferKeypair.publicKey, isSigner: false, isWritable: true },
            { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
            { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: payerPubkey, isSigner: true, isWritable: false },
          ],
          data: deployData,
        })
      );

      if (params.immutable) {
        // SetAuthority (discriminator 4u32 LE) with no new authority key => permanently immutable program
        const setAuthData = Buffer.alloc(4);
        setAuthData.writeUInt32LE(4, 0);
        deployTx.add(
          new TransactionInstruction({
            programId: BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
            keys: [
              { pubkey: programDataPda, isSigner: false, isWritable: true },
              { pubkey: payerPubkey, isSigner: true, isWritable: false },
            ],
            data: setAuthData,
          })
        );
      }

      deployTx.partialSign(programKeypair);

      const totalLamports =
        BigInt(bufferRent) +
        BigInt(programRent) +
        BigInt(programDataRent) +
        BigInt(writeTxsBase64.length + 2) * 10000n +
        feeLamports;

      return {
        programId: programKeypair.publicKey.toBase58(),
        programDataAddress: programDataPda.toBase58(),
        bufferAddress: bufferKeypair.publicKey.toBase58(),
        bytecodeLength: elfBytes.length,
        initBufferTxBase64: Buffer.from(
          initTx.serialize({ requireAllSignatures: false, verifySignatures: false })
        ).toString('base64'),
        writeTxsBase64,
        deployTxBase64: Buffer.from(
          deployTx.serialize({ requireAllSignatures: false, verifySignatures: false })
        ).toString('base64'),
        platformFeeLamports: feeLamports.toString(),
        platformFeeSol: ethers.formatUnits(feeLamports, 9),
        platformFeeRecipient: feeRecipient,
        estimatedTotalSol: ethers.formatUnits(totalLamports, 9),
      };
    },
    'solana-build-program-deploy',
    18000
  );
}

/**
 * Inspects any deployed Solana Program / Account live on-chain via RPC.
 */
export async function inspectSolanaProgramOnChain(
  primaryRpcUrl: string,
  programIdStr: string
): Promise<{
  programId: string;
  exists: boolean;
  executable: boolean;
  owner: string;
  lamports: string;
  solBalance: string;
  dataLength: number;
  isUpgradeableBpf: boolean;
  programDataAddress?: string;
  lastDeployedSlot?: number;
  upgradeAuthority?: string | null;
  programDataLength?: number;
}> {
  const pubkey = new PublicKey(programIdStr.trim());
  return withSolanaFallback(
    primaryRpcUrl,
    async (conn) => {
      const info = await conn.getAccountInfo(pubkey, 'confirmed');
      if (!info) {
        return {
          programId: pubkey.toBase58(),
          exists: false,
          executable: false,
          owner: '',
          lamports: '0',
          solBalance: '0',
          dataLength: 0,
          isUpgradeableBpf: false,
        };
      }

      const isUpgradeableBpf = info.owner.equals(BPF_LOADER_UPGRADEABLE_PROGRAM_ID);
      let programDataAddress: string | undefined;
      let lastDeployedSlot: number | undefined;
      let upgradeAuthority: string | null | undefined;
      let programDataLength: number | undefined;

      if (isUpgradeableBpf && info.data.length >= 36 && info.data.readUInt32LE(0) === 2) {
        const pdPubkey = new PublicKey(info.data.subarray(4, 36));
        programDataAddress = pdPubkey.toBase58();
        const pdInfo = await conn.getAccountInfo(pdPubkey, 'confirmed');
        if (pdInfo && pdInfo.data.length >= 45 && pdInfo.data.readUInt32LE(0) === 3) {
          lastDeployedSlot = Number(pdInfo.data.readBigUInt64LE(4));
          const hasAuth = pdInfo.data[12] === 1;
          upgradeAuthority = hasAuth
            ? new PublicKey(pdInfo.data.subarray(13, 45)).toBase58()
            : null;
          programDataLength = Math.max(0, pdInfo.data.length - 45);
        }
      }

      return {
        programId: pubkey.toBase58(),
        exists: true,
        executable: info.executable,
        owner: info.owner.toBase58(),
        lamports: BigInt(info.lamports).toString(),
        solBalance: ethers.formatUnits(BigInt(info.lamports), 9),
        dataLength: info.data.length,
        isUpgradeableBpf,
        programDataAddress,
        lastDeployedSlot,
        upgradeAuthority,
        programDataLength,
      };
    },
    'solana-inspect-program',
    12000
  );
}

// Live USD spot prices for accurate cross-chain fee conversion when paying Solana fee via MetaMask
// or paying EVM destination gas fee via Phantom.
const FALLBACK_USD_PRICES: Record<string, number> = {
  SOL: 180,
  ETH: 3200,
  POL: 0.45,
  MATIC: 0.45,
  BNB: 620,
  AVAX: 32,
  FTM: 0.7,
  CRO: 0.14,
  XDAI: 1,
};

const COINGECKO_IDS: Record<string, string> = {
  SOL: 'solana',
  ETH: 'ethereum',
  POL: 'matic-network',
  MATIC: 'matic-network',
  BNB: 'binancecoin',
  AVAX: 'avalanche-2',
  FTM: 'fantom',
  CRO: 'crypto-com-chain',
};

let cachedUsdPrices: { fetchedAt: number; prices: Record<string, number> } | null = null;

export async function getSpotUsdPrices(): Promise<Record<string, number>> {
  if (cachedUsdPrices && Date.now() - cachedUsdPrices.fetchedAt < 5 * 60 * 1000) {
    return cachedUsdPrices.prices;
  }
  const merged = { ...FALLBACK_USD_PRICES };
  try {
    const ids = Array.from(new Set(Object.values(COINGECKO_IDS))).join(',');
    const res = await withTimeout(
      fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`),
      3000,
      'coingecko-prices'
    );
    if (res.ok) {
      const json = (await res.json()) as Record<string, { usd?: number }>;
      for (const [sym, id] of Object.entries(COINGECKO_IDS)) {
        const usd = json[id]?.usd;
        if (typeof usd === 'number' && usd > 0) {
          merged[sym] = usd;
        }
      }
      cachedUsdPrices = { fetchedAt: Date.now(), prices: merged };
    }
  } catch {
    // Use conservative fallback spot rates if CoinGecko is rate-limited
  }
  return merged;
}

export async function convertFeeBetweenChains(params: {
  amountRaw: bigint;
  fromSymbol: string;
  fromDecimals: number;
  toSymbol: string;
  toDecimals: number;
}): Promise<bigint> {
  const prices = await getSpotUsdPrices();
  const fromUsd = prices[params.fromSymbol.toUpperCase()] || 1;
  const toUsd = prices[params.toSymbol.toUpperCase()] || 1;
  const fromFloat = Number(ethers.formatUnits(params.amountRaw, params.fromDecimals));
  // Add 15% cross-chain conversion safety buffer
  const toFloat = Math.max((fromFloat * fromUsd * 1.15) / toUsd, params.toDecimals === 9 ? 0.0001 : 0.00001);
  const fixedStr = toFloat.toFixed(Math.min(params.toDecimals, 9));
  return ethers.parseUnits(fixedStr, params.toDecimals);
}
