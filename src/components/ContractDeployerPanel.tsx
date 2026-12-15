import { useCallback, useEffect, useMemo, useState } from 'react';
import { ethers } from 'ethers';
import {
  CheckCircle2,
  ExternalLink,
  FileCode2,
  Hammer,
  Play,
  Rocket,
  Search,
  Upload,
  Wallet,
} from 'lucide-react';
import type {
  AuditReport,
  CompiledContractArtifact,
  EffectiveChainCreationFee,
  EvmNetwork,
  SolidityCompileResult,
} from '../types/blockchain';
import { CUSTOM_CONTRACT_TEMPLATES } from '../lib/solidityTemplates';
import {
  SOLANA_BPF_UPGRADEABLE_LOADER_ID,
  SOLANA_CONTRACT_TEMPLATES,
  auditSolanaRustSource,
} from '../lib/solanaContractTemplates';
import { encryptedPost } from '../lib/cryptoClient';
import { AuditFindingsList } from './AuditFindingsList';
import { NetworkSelectWithIcons } from './NetworkSelectWithIcons';
import {
  connectPhantomWallet,
  disconnectPhantomWallet,
  executeSolanaProgramDeployWithPhantom,
  getPhantomSolanaProvider,
  isSolanaNetworkLike,
  isValidSolanaAddressClient,
} from '../lib/solanaWallet';

interface SolanaProgramRentEstimate {
  bytecodeLength: number;
  writeChunks: number;
  platformFeeSol?: string;
  platformFeeRecipient?: string;
  totalEstimatedSol: string;
}

interface SolanaProgramInspectResult {
  programId: string;
  exists: boolean;
  executable: boolean;
  owner: string;
  solBalance: string;
  dataLength: number;
  isUpgradeableBpf: boolean;
  programDataAddress?: string;
  lastDeployedSlot?: number;
  upgradeAuthority?: string | null;
  programDataLength?: number;
}

interface AbiInput {
  name: string;
  type: string;
}

interface AbiItem {
  type?: string;
  name?: string;
  stateMutability?: string;
  inputs?: AbiInput[];
  outputs?: AbiInput[];
}

interface ContractDeployerPanelProps {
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
}

function parseSolidityArg(raw: string, solidityType: string): unknown {
  const val = raw.trim();
  if (solidityType === 'bool') {
    return val.toLowerCase() === 'true' || val === '1';
  }
  if (solidityType.endsWith('[]') || solidityType.startsWith('tuple')) {
    return JSON.parse(val);
  }
  if (solidityType.startsWith('uint') || solidityType.startsWith('int')) {
    return BigInt(val);
  }
  return val;
}

export function ContractDeployerPanel({
  networks,
  address,
  walletChainId,
  onOpenWalletModal,
  onRefreshLedger,
  getBrowserProviderAndSigner,
  switchOrAddNetwork,
}: ContractDeployerPanelProps) {
  const [selectedNetId, setSelectedNetId] = useState('');
  const [source, setSource] = useState(CUSTOM_CONTRACT_TEMPLATES[0].source);
  const [optimizerEnabled, setOptimizerEnabled] = useState(true);
  const [optimizerRuns, setOptimizerRuns] = useState(200);

  const [compiling, setCompiling] = useState(false);
  const [compileResult, setCompileResult] = useState<SolidityCompileResult | null>(null);
  const [selectedContractName, setSelectedContractName] = useState('');
  const [constructorValues, setConstructorValues] = useState<Record<string, string>>({});
  const [deployEthValue, setDeployEthValue] = useState('');

  const [deploying, setDeploying] = useState(false);
  const [deployStatus, setDeployStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [deployedContract, setDeployedContract] = useState<{
    address: string;
    txHash: string;
    contractName: string;
    abi: Record<string, unknown>[];
    chainName: string;
    explorerUrl?: string;
    platformFeePaid?: string;
    platformFeeTxHash?: string;
  } | null>(null);
  const [creationFees, setCreationFees] = useState<EffectiveChainCreationFee[]>([]);

  // Interactive contract calls state
  const [fnArgValues, setFnArgValues] = useState<Record<string, string>>({});
  const [fnResults, setFnResults] = useState<Record<string, string>>({});
  const [fnLoading, setFnLoading] = useState<Record<string, boolean>>({});

  // Solana On-Chain Program Deployment & Audit State
  const [solanaSource, setSolanaSource] = useState(SOLANA_CONTRACT_TEMPLATES[0].source);
  const [solanaAuditReport, setSolanaAuditReport] = useState<AuditReport | null>(() =>
    auditSolanaRustSource(SOLANA_CONTRACT_TEMPLATES[0].source, SOLANA_CONTRACT_TEMPLATES[0].name)
  );
  const [phantomAddress, setPhantomAddress] = useState<string | null>(null);
  const [phantomSolBalance, setPhantomSolBalance] = useState<string>('0');
  const [phantomConnecting, setPhantomConnecting] = useState(false);
  const [solanaBinaryName, setSolanaBinaryName] = useState<string>('');
  const [solanaBinaryBase64, setSolanaBinaryBase64] = useState<string>('');
  const [solanaBinarySize, setSolanaBinarySize] = useState<number>(0);
  const [solanaImmutable, setSolanaImmutable] = useState<boolean>(false);
  const [solanaProgramRent, setSolanaProgramRent] = useState<SolanaProgramRentEstimate | null>(null);
  const [estimatingSolanaRent, setEstimatingSolanaRent] = useState(false);
  const [deployedSolanaProgram, setDeployedSolanaProgram] = useState<{
    programId: string;
    programDataAddress: string;
    signature: string;
    bytecodeLength: number;
    chainName: string;
    explorerUrl?: string;
    txExplorerUrl?: string;
    platformFeePaid?: string;
  } | null>(null);
  const [inspectProgramInput, setInspectProgramInput] = useState<string>('');
  const [inspectingProgram, setInspectingProgram] = useState(false);
  const [inspectedProgram, setInspectedProgram] = useState<SolanaProgramInspectResult | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  useEffect(() => {
    if (networks.length > 0 && (!selectedNetId || !networks.some((n) => n.id === selectedNetId))) {
      setSelectedNetId(networks[0].id);
    }
  }, [networks, selectedNetId]);

  const targetNetwork = useMemo(
    () => networks.find((n) => n.id === selectedNetId) || networks[0] || null,
    [networks, selectedNetId]
  );

  const isSolanaTarget = isSolanaNetworkLike(targetNetwork);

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

  useEffect(() => {
    fetchCreationFees();
  }, [fetchCreationFees]);

  const activeContractCreationFee = useMemo(() => {
    if (!targetNetwork) return null;
    const found = creationFees.find((f) => f.chainId === targetNetwork.chainId);
    if (!found || Number(found.contractCreationFee) <= 0) return null;
    return found;
  }, [creationFees, targetNetwork]);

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

  const refreshPhantomBalance = useCallback(async () => {
    if (!phantomAddress || !isSolanaTarget || !targetNetwork) return;
    try {
      const res = await fetch('/api/solana/balance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chainId: targetNetwork.chainId, address: phantomAddress }),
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

  const handleAuditSolanaRust = () => {
    setError(null);
    setSolanaAuditReport(auditSolanaRustSource(solanaSource, 'Programa Solana (Rust/Anchor)'));
  };

  const handleSolanaSourceUpload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSolanaSource(reader.result);
        setSolanaAuditReport(auditSolanaRustSource(reader.result, file.name));
      }
    };
    reader.readAsText(file);
  };

  const handleSolanaElfUpload = async (file: File | undefined) => {
    if (!file || !targetNetwork) return;
    setError(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      if (bytes.length < 64 || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
        setError(
          'El archivo seleccionado no tiene cabecera ELF (.so) válida. Compila tu programa con `cargo build-sbf` o `anchor build` y sube el archivo `.so` generado.'
        );
        return;
      }
      if (bytes.length > 512 * 1024) {
        setError('El binario .so excede el límite de 512 KB para despliegue directo desde navegador.');
        return;
      }
      let binaryStr = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binaryStr += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const b64 = btoa(binaryStr);
      setSolanaBinaryName(file.name);
      setSolanaBinaryBase64(b64);
      setSolanaBinarySize(bytes.length);

      setEstimatingSolanaRent(true);
      try {
        const res = await fetch('/api/solana/estimate-program-rent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chainId: targetNetwork.chainId,
            bytecodeLength: bytes.length,
          }),
        });
        if (res.ok) {
          setSolanaProgramRent((await res.json()) as SolanaProgramRentEstimate);
        }
      } finally {
        setEstimatingSolanaRent(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer el binario .so.');
    }
  };

  const handleInspectSolanaProgram = async (overrideId?: string) => {
    if (!targetNetwork) return;
    const idToCheck = (overrideId ?? inspectProgramInput).trim();
    if (!isValidSolanaAddressClient(idToCheck)) {
      setInspectError('Ingresa un Program ID Solana Base58 válido.');
      return;
    }
    setInspectError(null);
    setInspectingProgram(true);
    try {
      const res = await fetch('/api/solana/inspect-program', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: targetNetwork.chainId,
          programId: idToCheck,
        }),
      });
      const data = (await res.json()) as SolanaProgramInspectResult & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Error inspeccionando el programa en Solana.');
      }
      setInspectedProgram(data);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Error consultando el programa on-chain.');
    } finally {
      setInspectingProgram(false);
    }
  };

  const handleDeploySolanaProgram = async () => {
    if (!targetNetwork || !isSolanaTarget) return;
    if (!phantomAddress) {
      await handleConnectPhantom();
      return;
    }
    if (!solanaBinaryBase64) {
      setError('Carga primero tu archivo binario compilado (.so) de Solana para desplegarlo on-chain.');
      return;
    }
    setError(null);
    setDeployedSolanaProgram(null);
    setDeploying(true);
    try {
      const deployed = await executeSolanaProgramDeployWithPhantom({
        chainId: targetNetwork.chainId,
        payerAddress: phantomAddress,
        elfBytesBase64: solanaBinaryBase64,
        immutable: solanaImmutable,
        onProgress: (msg) => setDeployStatus(msg),
      });

      const explorerUrl = targetNetwork.explorerUrl
        ? `${targetNetwork.explorerUrl}/account/${deployed.programId}`
        : undefined;
      const txExplorerUrl = targetNetwork.explorerUrl
        ? `${targetNetwork.explorerUrl}/tx/${deployed.signature}`
        : undefined;

      await encryptedPost('/api/ledger', {
        walletAddress: address || phantomAddress,
        type: 'contract_deploy',
        title: `Programa Solana BPF ${solanaBinaryName || 'contract.so'}`,
        sourceChainId: targetNetwork.chainId,
        sourceChainName: targetNetwork.name,
        txHash: deployed.signature,
        contractAddress: deployed.programId,
        explorerUrl,
      });

      setDeployedSolanaProgram({
        ...deployed,
        chainName: targetNetwork.name,
        explorerUrl,
        txExplorerUrl,
        platformFeePaid:
          deployed.platformFeeSol && Number(deployed.platformFeeSol) > 0
            ? `${deployed.platformFeeSol} SOL`
            : undefined,
      });
      setInspectProgramInput(deployed.programId);
      await refreshPhantomBalance();
      onRefreshLedger();
      handleInspectSolanaProgram(deployed.programId).catch(() => {});
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'El despliegue del programa Solana fue cancelado o falló.'
      );
    } finally {
      setDeploying(false);
      setDeployStatus('');
    }
  };

  const activeArtifact: CompiledContractArtifact | null = useMemo(() => {
    if (!compileResult?.contracts?.length) return null;
    return (
      compileResult.contracts.find((c) => c.contractName === selectedContractName) ||
      compileResult.contracts[0]
    );
  }, [compileResult, selectedContractName]);

  const constructorAbi = useMemo(() => {
    if (!activeArtifact) return null;
    return (activeArtifact.abi as AbiItem[]).find((item) => item.type === 'constructor') || null;
  }, [activeArtifact]);

  const interactiveFunctions = useMemo(() => {
    if (!deployedContract) return [];
    return (deployedContract.abi as AbiItem[]).filter(
      (item) => item.type === 'function' && item.name
    );
  }, [deployedContract]);

  const handleCompile = async () => {
    setError(null);
    setCompiling(true);
    try {
      const result = await encryptedPost<SolidityCompileResult>('/api/solidity/compile', {
        source,
        optimizerEnabled,
        optimizerRuns,
      });
      setCompileResult(result);
      if (result.contracts.length > 0) {
        setSelectedContractName(result.contracts[0].contractName);
        setConstructorValues({});
      }
      if (!result.success) {
        const firstErr = result.diagnostics.find((d) => d.severity === 'error');
        setError(firstErr?.message || 'Errores de compilación detectados.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo compilar el contrato.');
    } finally {
      setCompiling(false);
    }
  };

  const handleFileUpload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSource(reader.result);
        setCompileResult(null);
      }
    };
    reader.readAsText(file);
  };

  const handleDeploy = async () => {
    if (!address || !targetNetwork || !activeArtifact) return;
    setError(null);
    setDeploying(true);
    setDeployedContract(null);

    try {
      const parsedArgs: unknown[] = (constructorAbi?.inputs || []).map((inp, idx) => {
        const key = `${inp.name || 'arg'}_${idx}`;
        const raw = constructorValues[key] ?? '';
        return parseSolidityArg(raw, inp.type);
      });

      setDeployStatus(`Cambiando red a ${targetNetwork.name}...`);
      if (walletChainId !== targetNetwork.chainId) {
        await switchOrAddNetwork(targetNetwork);
      }
      const { browserProvider, signer } = await getBrowserProviderAndSigner();

      // Enforce encrypted admin additional fee for smart contract creation (if > 0 on this chain)
      const latestFees = await fetchCreationFees();
      const chainFee = latestFees.find((f) => f.chainId === targetNetwork.chainId);
      const requiredFeeStr = chainFee?.contractCreationFee || '0';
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
            `Saldo insuficiente para cubrir la comisión adicional obligatoria de despliegue (${requiredFeeStr} ${targetNetwork.nativeCurrency.symbol}). Disponible: ${ethers.formatUnits(liveBal, targetNetwork.nativeCurrency.decimals)} ${targetNetwork.nativeCurrency.symbol}.`
          );
        }
        setDeployStatus(
          `Paso 1/2: Confirma el pago de la comisión adicional (${requiredFeeStr} ${targetNetwork.nativeCurrency.symbol})...`
        );
        const feeTx = await signer.sendTransaction({
          to: ethers.getAddress(chainFee.feeRecipientAddress),
          value: requiredFeeWei,
        });
        setDeployStatus(
          `Verificando pago de comisión adicional on-chain en ${targetNetwork.shortName}...`
        );
        const verifyRes = await fetch('/api/creation-fees/verify-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chainId: targetNetwork.chainId,
            kind: 'contract',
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
              'No se pudo verificar el pago de la comisión adicional; el despliegue fue cancelado.'
          );
        }
        platformFeeTxHash = feeTx.hash;
        platformFeePaid = `${verifyData.paidFormatted || requiredFeeStr} ${verifyData.symbol || targetNetwork.nativeCurrency.symbol}`;
      }

      const factory = new ethers.ContractFactory(
        activeArtifact.abi,
        activeArtifact.bytecode,
        signer
      );

      const overrides: { value?: bigint } = {};
      if (constructorAbi?.stateMutability === 'payable' && deployEthValue && Number(deployEthValue) > 0) {
        overrides.value = ethers.parseEther(deployEthValue);
      }

      setDeployStatus(
        requiredFeeWei > 0n
          ? 'Paso 2/2: Confirma el despliegue del contrato en tu billetera Web3...'
          : 'Confirma el despliegue del contrato en tu billetera Web3...'
      );
      const deployed =
        overrides.value !== undefined
          ? await factory.deploy(...parsedArgs, overrides)
          : await factory.deploy(...parsedArgs);

      setDeployStatus(`Esperando confirmación on-chain en ${targetNetwork.shortName}...`);
      await deployed.waitForDeployment();
      const contractAddress = await deployed.getAddress();
      const txHash = deployed.deploymentTransaction()?.hash || '';

      await encryptedPost('/api/ledger', {
        walletAddress: address,
        type: 'contract_deploy',
        title: `Contrato ${activeArtifact.contractName}`,
        sourceChainId: targetNetwork.chainId,
        sourceChainName: targetNetwork.name,
        txHash,
        contractAddress,
        explorerUrl: targetNetwork.explorerUrl
          ? `${targetNetwork.explorerUrl}/address/${contractAddress}`
          : undefined,
        abi: activeArtifact.abi,
      });

      setDeployedContract({
        address: contractAddress,
        txHash,
        contractName: activeArtifact.contractName,
        abi: activeArtifact.abi,
        chainName: targetNetwork.name,
        explorerUrl: targetNetwork.explorerUrl
          ? `${targetNetwork.explorerUrl}/address/${contractAddress}`
          : undefined,
        platformFeePaid,
        platformFeeTxHash,
      });
      setFnArgValues({});
      setFnResults({});
      onRefreshLedger();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error desplegando el contrato inteligente.');
    } finally {
      setDeploying(false);
      setDeployStatus('');
    }
  };

  const handleInvokeFunction = async (fn: AbiItem) => {
    if (!deployedContract || !fn.name) return;
    const fnKey = `${fn.name}_${(fn.inputs || []).map((i) => i.type).join(',')}`;
    setFnLoading((prev) => ({ ...prev, [fnKey]: true }));
    setFnResults((prev) => ({ ...prev, [fnKey]: '' }));

    try {
      const { signer } = await getBrowserProviderAndSigner();
      const instance = new ethers.Contract(deployedContract.address, deployedContract.abi, signer);
      const args = (fn.inputs || []).map((inp, idx) => {
        const raw = fnArgValues[`${fnKey}_${idx}`] ?? '';
        return parseSolidityArg(raw, inp.type);
      });

      const isRead = fn.stateMutability === 'view' || fn.stateMutability === 'pure';
      if (isRead) {
        const res = await instance[fn.name](...args);
        setFnResults((prev) => ({
          ...prev,
          [fnKey]: typeof res === 'bigint' ? res.toString() : String(res),
        }));
      } else {
        const tx = (await instance[fn.name](...args)) as ethers.ContractTransactionResponse;
        setFnResults((prev) => ({ ...prev, [fnKey]: `Enviada: ${tx.hash} (confirmando...)` }));
        const receipt = await tx.wait();
        setFnResults((prev) => ({
          ...prev,
          [fnKey]: `Confirmada en bloque #${receipt?.blockNumber ?? '—'} · Tx: ${tx.hash}`,
        }));
      }
    } catch (err) {
      setFnResults((prev) => ({
        ...prev,
        [fnKey]: `Error: ${err instanceof Error ? err.message : 'Llamada fallida'}`,
      }));
    } finally {
      setFnLoading((prev) => ({ ...prev, [fnKey]: false }));
    }
  };

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <h1 className="font-display text-3xl font-bold text-[#2C1B12] text-balance">
          {isSolanaTarget
            ? 'Despliegue de Programas Smart Contract en Solana'
            : 'Despliegue de Smart Contracts Personalizados'}
        </h1>
        <p className="text-base text-[#6E5849] max-w-3xl leading-relaxed">
          {isSolanaTarget
            ? 'Audita contratos Solana en Rust/Anchor, carga tu binario compilado BPF/SBF (.so) y despliégalo directamente on-chain en Solana mediante BPF Upgradeable Loader firmado desde Phantom Wallet.'
            : 'Escribe o carga cualquier contrato en Solidity, compílalo con el compilador oficial solc, revisa su auditoría de seguridad en tiempo real y despliégalo en cualquier red EVM o Solana configurada.'}
        </p>
      </header>

      {/* Starter Templates Selector */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {isSolanaTarget
          ? SOLANA_CONTRACT_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  setSolanaSource(tpl.source);
                  setSolanaAuditReport(auditSolanaRustSource(tpl.source, tpl.name));
                  setError(null);
                }}
                className="surface-25d rounded-2xl p-5 text-left hover:border-[#6B4226] transition-colors space-y-1.5"
              >
                <div className="flex items-center gap-2 text-[#6B4226]">
                  <FileCode2 className="h-4 w-4 shrink-0" />
                  <span className="font-display text-sm font-bold text-[#2C1B12]">{tpl.name}</span>
                </div>
                <p className="text-sm text-[#6E5849] leading-relaxed">{tpl.description}</p>
              </button>
            ))
          : CUSTOM_CONTRACT_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  setSource(tpl.source);
                  setCompileResult(null);
                  setError(null);
                }}
                className="surface-25d rounded-2xl p-5 text-left hover:border-[#6B4226] transition-colors space-y-1.5"
              >
                <div className="flex items-center gap-2 text-[#6B4226]">
                  <FileCode2 className="h-4 w-4 shrink-0" />
                  <span className="font-display text-sm font-bold text-[#2C1B12]">{tpl.name}</span>
                </div>
                <p className="text-sm text-[#6E5849] leading-relaxed">{tpl.description}</p>
              </button>
            ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Code Editor (Solana Rust/Anchor vs EVM Solidity) */}
        <section className="lg:col-span-7 surface-25d rounded-2xl p-6 space-y-4">
          {isSolanaTarget ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E8DFD3]">
                <h2 className="font-display text-lg font-bold text-[#2C1B12]">
                  Editor Solana Rust / Anchor (.rs)
                </h2>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-mono text-xs text-[#6E5849]">
                    Loader: BPFLoaderUpgradeab1e...
                  </span>
                  <label className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap">
                    <Upload className="h-3.5 w-3.5" />
                    Cargar .rs
                    <input
                      type="file"
                      accept=".rs,.txt"
                      className="hidden"
                      onChange={(e) => handleSolanaSourceUpload(e.target.files?.[0])}
                    />
                  </label>
                </div>
              </div>

              <textarea
                value={solanaSource}
                onChange={(e) => setSolanaSource(e.target.value)}
                spellCheck={false}
                rows={18}
                aria-label="Código fuente Rust / Anchor Solana"
                className="input-25d w-full rounded-xl p-4 font-mono text-sm leading-relaxed text-[#2C1B12] resize-y"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[#6E5849]">
                  Compila tu programa localmente con <code className="font-mono">anchor build</code> o{' '}
                  <code className="font-mono">cargo build-sbf</code> y sube el archivo{' '}
                  <code className="font-mono">.so</code> en el panel de Despliegue On-Chain.
                </p>
                <button
                  type="button"
                  onClick={handleAuditSolanaRust}
                  className="btn-25d-primary flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-bold whitespace-nowrap"
                >
                  <Hammer className="h-4 w-4" />
                  Auditar Programa Rust/Anchor
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E8DFD3]">
                <h2 className="font-display text-lg font-bold text-[#2C1B12]">
                  Editor Solidity (.sol)
                </h2>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-2 text-sm text-[#4D2E1A] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={optimizerEnabled}
                      onChange={(e) => setOptimizerEnabled(e.target.checked)}
                      className="h-4 w-4 accent-[#6B4226]"
                    />
                    Optimizador ({optimizerRuns} runs)
                  </label>
                  <label className="btn-25d-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap">
                    <Upload className="h-3.5 w-3.5" />
                    Cargar .sol
                    <input
                      type="file"
                      accept=".sol,.txt"
                      className="hidden"
                      onChange={(e) => handleFileUpload(e.target.files?.[0])}
                    />
                  </label>
                </div>
              </div>

              <textarea
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  setCompileResult(null);
                }}
                spellCheck={false}
                rows={18}
                aria-label="Código fuente Solidity"
                className="input-25d w-full rounded-xl p-4 font-mono text-sm leading-relaxed text-[#2C1B12] resize-y"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-[#6E5849]">
                  <span>Runs del optimizador:</span>
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    value={optimizerRuns}
                    onChange={(e) => setOptimizerRuns(Number(e.target.value) || 200)}
                    className="input-25d w-24 rounded-lg px-2.5 py-1 font-mono tabular-nums text-xs"
                  />
                </div>
                <button
                  type="button"
                  disabled={compiling}
                  onClick={handleCompile}
                  className="btn-25d-primary flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-bold whitespace-nowrap"
                >
                  <Hammer className="h-4 w-4" />
                  {compiling ? 'Compilando con solc...' : 'Compilar y Auditar Contrato'}
                </button>
              </div>

              {compileResult && compileResult.diagnostics.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-[#E8DFD3]">
                  <p className="text-sm font-semibold text-[#2C1B12]">Diagnósticos del Compilador</p>
                  <ul className="space-y-1.5">
                    {compileResult.diagnostics.map((d, idx) => (
                      <li
                        key={idx}
                        className={`rounded-xl px-3.5 py-2.5 text-xs font-mono ${
                          d.severity === 'error'
                            ? 'bg-[#FEF3F2] text-[#912018] border border-[#B42318]/25'
                            : 'bg-[#FEF9EC] text-[#8A4F08] border border-[#B4690E]/25'
                        }`}
                      >
                        <strong>
                          [{d.severity.toUpperCase()}
                          {d.line ? ` · Línea ${d.line}` : ''}]
                        </strong>{' '}
                        {d.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </section>

        {/* Right: Deploy Controls + Audit */}
        <aside className="lg:col-span-5 space-y-6">
          <div className="surface-25d rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#E8DFD3]">
              <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                Despliegue On-Chain
              </h3>
              {isSolanaTarget ? (
                solanaBinarySize > 0 ? (
                  <span className="font-mono text-xs text-[#1E6B45] font-semibold tabular-nums">
                    {solanaBinarySize.toLocaleString('es-ES')} bytes (.so)
                  </span>
                ) : null
              ) : compileResult?.success && activeArtifact ? (
                <span className="font-mono text-xs text-[#1E6B45] font-semibold tabular-nums">
                  {activeArtifact.bytecodeSizeBytes.toLocaleString('es-ES')} bytes
                </span>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="deploy-network" className="block text-sm font-semibold text-[#4D2E1A]">
                Red destino
              </label>
              <NetworkSelectWithIcons
                id="deploy-network"
                ariaLabel="Red destino de despliegue"
                networks={networks}
                selectedNetwork={targetNetwork}
                onSelect={(netId) => {
                  setSelectedNetId(netId);
                  setError(null);
                }}
                showChainId
                fullWidth
              />
            </div>

            {isSolanaTarget ? (
              /* ==============================================================
               * SOLANA BPF UPGRADEABLE LOADER ON-CHAIN DEPLOYMENT
               * ============================================================== */
              <div className="space-y-4">
                <div className="surface-inset-25d rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#4D2E1A]">
                      Billetera Solana (Phantom Wallet)
                    </p>
                    <p className="text-xs font-mono tabular-nums text-[#2C1B12] truncate">
                      {phantomAddress
                        ? `${phantomAddress.slice(0, 7)}...${phantomAddress.slice(-6)} · ${Number(phantomSolBalance).toFixed(5)} SOL`
                        : 'No conectada · Conecta Phantom para firmar despliegue BPF'}
                    </p>
                  </div>
                  {!phantomAddress ? (
                    <button
                      type="button"
                      disabled={phantomConnecting}
                      onClick={handleConnectPhantom}
                      className="btn-25d-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold whitespace-nowrap"
                    >
                      <Wallet className="h-3.5 w-3.5" />
                      {phantomConnecting ? 'Conectando...' : 'Conectar Phantom'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleDisconnectPhantom}
                      className="btn-25d-secondary rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap"
                    >
                      Desconectar
                    </button>
                  )}
                </div>

                <div className="space-y-2">
                  <span className="block text-sm font-semibold text-[#4D2E1A]">
                    Binario Compilado Solana BPF/SBF (.so)
                  </span>
                  <label className="surface-inset-25d rounded-xl p-4 flex flex-col items-center justify-center gap-2 border border-dashed border-[#CBB7A0] hover:border-[#6B4226] cursor-pointer transition-colors text-center">
                    <Upload className="h-5 w-5 text-[#6B4226]" />
                    <span className="text-sm font-semibold text-[#2C1B12]">
                      {solanaBinaryName
                        ? `${solanaBinaryName} (${solanaBinarySize.toLocaleString('es-ES')} bytes)`
                        : 'Subir archivo binario compilado (.so)'}
                    </span>
                    <span className="text-xs text-[#6E5849]">
                      Formato ELF64 little-endian generado por Anchor o Rust SBF (máx. 512 KB)
                    </span>
                    <input
                      type="file"
                      accept=".so"
                      className="hidden"
                      onChange={(e) => handleSolanaElfUpload(e.target.files?.[0])}
                    />
                  </label>
                </div>

                {solanaProgramRent && (
                  <div className="surface-inset-25d rounded-xl p-3.5 text-xs space-y-1 text-[#4D2E1A]">
                    <p>
                      Loader Oficial:{' '}
                      <strong className="font-mono break-all">
                        {SOLANA_BPF_UPGRADEABLE_LOADER_ID}
                      </strong>
                    </p>
                    <p>
                      Transacciones BPF:{' '}
                      <strong className="font-mono">
                        {solanaProgramRent.writeChunks + 2} txs ({solanaProgramRent.writeChunks}{' '}
                        bloques de escritura)
                      </strong>
                    </p>
                    <p>
                      Renta + Fees estimados:{' '}
                      <strong className="font-mono text-[#1E6B45]">
                        {estimatingSolanaRent
                          ? 'Calculando...'
                          : `${Number(solanaProgramRent.totalEstimatedSol).toFixed(6)} SOL`}
                      </strong>
                      {solanaProgramRent.platformFeeSol &&
                      Number(solanaProgramRent.platformFeeSol) > 0
                        ? ` (incluye +${solanaProgramRent.platformFeeSol} SOL de comisión plataforma)`
                        : ''}
                    </p>
                  </div>
                )}

                {activeContractCreationFee && (
                  <div className="rounded-xl border border-[#B4690E]/35 bg-[#FFF8EB] px-3.5 py-2.5 text-xs text-[#7A4407] space-y-1">
                    <p className="font-bold">
                      Comisión adicional de despliegue:{' '}
                      <span className="font-mono">
                        +{activeContractCreationFee.contractCreationFee}{' '}
                        {activeContractCreationFee.nativeSymbol}
                      </span>
                    </p>
                    <p className="font-mono break-all">
                      Incluida atómicamente en TX 1 hacia:{' '}
                      {activeContractCreationFee.feeRecipientAddress || 'Pendiente'}
                    </p>
                  </div>
                )}

                <label className="inline-flex items-start gap-2.5 text-xs text-[#4D2E1A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={solanaImmutable}
                    onChange={(e) => setSolanaImmutable(e.target.checked)}
                    className="h-4 w-4 mt-0.5 accent-[#6B4226]"
                  />
                  <span>
                    <strong>Despliegue Inmutable:</strong> revocar la Upgrade Authority
                    inmediatamente tras desplegar el programa en Solana.
                  </span>
                </label>

                {!phantomAddress ? (
                  <button
                    type="button"
                    disabled={phantomConnecting}
                    onClick={handleConnectPhantom}
                    className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-5 py-3.5 text-sm font-bold"
                  >
                    <Wallet className="h-4 w-4" />
                    {phantomConnecting ? 'Conectando Phantom...' : 'Conectar Phantom Wallet'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!solanaBinaryBase64 || deploying}
                    onClick={handleDeploySolanaProgram}
                    className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-5 py-3.5 text-sm font-bold"
                  >
                    <Rocket className="h-4 w-4" />
                    {deploying
                      ? deployStatus || 'Desplegando programa en Solana...'
                      : solanaBinaryBase64
                        ? `Desplegar ${solanaBinaryName} en Solana`
                        : 'Sube el binario .so para desplegar'}
                  </button>
                )}

                {error && (
                  <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
                    {error}
                  </div>
                )}

                {deployedSolanaProgram && (
                  <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] p-4 space-y-2">
                    <div className="flex items-center gap-2 text-[#1E6B45] font-semibold text-sm">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Programa desplegado en {deployedSolanaProgram.chainName}</span>
                    </div>
                    <p className="font-mono text-xs break-all text-[#2C1B12]">
                      <strong>Program ID:</strong> {deployedSolanaProgram.programId}
                    </p>
                    <p className="font-mono text-xs break-all text-[#6E5849]">
                      <strong>ProgramData:</strong> {deployedSolanaProgram.programDataAddress}
                    </p>
                    {deployedSolanaProgram.platformFeePaid && (
                      <p className="font-mono text-xs text-[#4D2E1A]">
                        <strong>Comisión adicional pagada:</strong>{' '}
                        {deployedSolanaProgram.platformFeePaid}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-3 pt-1">
                      {deployedSolanaProgram.explorerUrl && (
                        <a
                          href={deployedSolanaProgram.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] underline underline-offset-4"
                        >
                          Ver Programa en Solscan <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                      {deployedSolanaProgram.txExplorerUrl && (
                        <a
                          href={deployedSolanaProgram.txExplorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] underline underline-offset-4"
                        >
                          Ver Tx en Solscan <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* ==============================================================
               * EVM SOLIDITY ON-CHAIN DEPLOYMENT (Intact)
               * ============================================================== */
              <>
                {compileResult && compileResult.contracts.length > 0 && (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <label htmlFor="contract-select" className="block text-sm font-semibold text-[#4D2E1A]">
                        Contrato compilado a desplegar
                      </label>
                      <select
                        id="contract-select"
                        value={activeArtifact?.contractName || ''}
                        onChange={(e) => {
                          setSelectedContractName(e.target.value);
                          setConstructorValues({});
                        }}
                        className="input-25d w-full rounded-xl px-3.5 py-2.5 font-mono text-sm"
                      >
                        {compileResult.contracts.map((c) => (
                          <option key={c.contractName} value={c.contractName}>
                            {c.contractName} ({c.bytecodeSizeBytes} bytes)
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Dynamic Constructor Inputs */}
                    {constructorAbi && (constructorAbi.inputs?.length || 0) > 0 && (
                      <div className="surface-inset-25d rounded-xl p-4 space-y-3">
                        <p className="text-xs font-semibold text-[#4D2E1A]">
                          Argumentos del Constructor
                        </p>
                        {constructorAbi.inputs!.map((inp, idx) => {
                          const key = `${inp.name || 'arg'}_${idx}`;
                          return (
                            <div key={key} className="space-y-1">
                              <label className="block text-xs font-mono text-[#6E5849]">
                                {inp.name || `param${idx}`} ({inp.type})
                              </label>
                              <input
                                type="text"
                                value={constructorValues[key] || ''}
                                onChange={(e) =>
                                  setConstructorValues((prev) => ({ ...prev, [key]: e.target.value }))
                                }
                                placeholder={inp.type === 'address' ? '0x...' : `Valor (${inp.type})`}
                                className="input-25d w-full rounded-lg px-3 py-2 font-mono text-xs"
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {constructorAbi?.stateMutability === 'payable' && (
                      <div className="space-y-1">
                        <label className="block text-xs font-semibold text-[#4D2E1A]">
                          Valor inicial ({targetNetwork?.nativeCurrency.symbol || 'ETH'} — constructor payable)
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={deployEthValue}
                          onChange={(e) => setDeployEthValue(e.target.value)}
                          placeholder="0.0"
                          className="input-25d w-full rounded-xl px-3 py-2 font-mono text-sm"
                        />
                      </div>
                    )}
                  </div>
                )}

                {activeContractCreationFee && (
                  <div className="rounded-xl border border-[#B4690E]/35 bg-[#FFF8EB] px-3.5 py-2.5 text-xs text-[#7A4407] space-y-1">
                    <p className="font-bold">
                      Comisión adicional de despliegue en {targetNetwork?.name}:{' '}
                      <span className="font-mono">
                        +{activeContractCreationFee.contractCreationFee}{' '}
                        {activeContractCreationFee.nativeSymbol}
                      </span>{' '}
                      (adicional al gas de red)
                    </p>
                    <p className="font-mono break-all">
                      Destinatario: {activeContractCreationFee.feeRecipientAddress || 'Pendiente'}
                    </p>
                  </div>
                )}

                {!address ? (
                  <button
                    type="button"
                    onClick={onOpenWalletModal}
                    className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-5 py-3.5 text-sm font-bold"
                  >
                    <Wallet className="h-4 w-4" />
                    Conectar Billetera Web3
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!compileResult?.success || !activeArtifact || deploying}
                    onClick={handleDeploy}
                    className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-5 py-3.5 text-sm font-bold"
                  >
                    <Rocket className="h-4 w-4" />
                    {deploying
                      ? deployStatus || 'Desplegando...'
                      : activeArtifact
                        ? `Desplegar ${activeArtifact.contractName}`
                        : 'Compila el contrato primero'}
                  </button>
                )}

                {error && (
                  <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
                    {error}
                  </div>
                )}

                {deployedContract && (
                  <div className="rounded-xl border border-[#1E6B45]/30 bg-[#F0F9F4] p-4 space-y-2.5">
                    <div className="flex items-center gap-2 text-[#1E6B45] font-semibold text-sm">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>
                        {deployedContract.contractName} desplegado en {deployedContract.chainName}
                      </span>
                    </div>
                    <p className="font-mono text-xs break-all text-[#2C1B12]">
                      {deployedContract.address}
                    </p>
                    {deployedContract.platformFeePaid && (
                      <p className="font-mono text-xs text-[#4D2E1A]">
                        Comisión adicional pagada: <strong>{deployedContract.platformFeePaid}</strong>
                        {deployedContract.platformFeeTxHash
                          ? ` (Tx: ${deployedContract.platformFeeTxHash.slice(0, 12)}...)`
                          : ''}
                      </p>
                    )}
                    {deployedContract.explorerUrl && (
                      <a
                        href={deployedContract.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] underline underline-offset-4"
                      >
                        Abrir en Explorador <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Live Security Audit */}
          {isSolanaTarget ? (
            solanaAuditReport && (
              <div className="surface-25d rounded-2xl p-6 space-y-3">
                <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                  Auditoría de Seguridad Solana (Rust/Anchor)
                </h3>
                <AuditFindingsList report={solanaAuditReport} compact />
              </div>
            )
          ) : (
            compileResult && (
              <div className="surface-25d rounded-2xl p-6 space-y-3">
                <h3 className="font-display text-lg font-bold text-[#2C1B12]">
                  Auditoría de Seguridad Estática
                </h3>
                <AuditFindingsList report={compileResult.audit} compact />
              </div>
            )
          )}
        </aside>
      </div>

      {/* Live Solana On-Chain Program Inspector */}
      {isSolanaTarget && (
        <section className="surface-25d rounded-2xl p-6 space-y-4">
          <div className="pb-3 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                Verificación On-Chain de Programas en Solana
              </h2>
              <p className="text-sm text-[#6E5849]">
                Consulta en vivo cualquier Program ID en Solana Mainnet (ejecutable, autoridad de
                actualización, ProgramData y renta bloqueada).
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              value={inspectProgramInput}
              onChange={(e) => setInspectProgramInput(e.target.value)}
              placeholder="Ingresa un Program ID Base58 (ej. TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb)"
              className="input-25d flex-1 rounded-xl px-4 py-2.5 font-mono text-sm"
            />
            <button
              type="button"
              disabled={inspectingProgram}
              onClick={() => handleInspectSolanaProgram()}
              className="btn-25d-primary inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
            >
              <Search className="h-4 w-4" />
              {inspectingProgram ? 'Consultando RPC...' : 'Inspeccionar Programa'}
            </button>
          </div>

          {inspectError && (
            <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
              {inspectError}
            </div>
          )}

          {inspectedProgram && (
            <div className="surface-inset-25d rounded-xl p-4 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
              <div>
                <span className="font-sans text-[#6E5849] block">Estado On-Chain</span>
                <strong className={inspectedProgram.exists ? 'text-[#1E6B45]' : 'text-[#912018]'}>
                  {inspectedProgram.exists
                    ? inspectedProgram.executable
                      ? 'Programa Ejecutable Activo'
                      : 'Cuenta Existente (No Ejecutable)'
                    : 'No encontrado en la red'}
                </strong>
              </div>
              <div>
                <span className="font-sans text-[#6E5849] block">Saldo Renta (SOL)</span>
                <strong className="text-[#2C1B12]">{inspectedProgram.solBalance} SOL</strong>
              </div>
              <div className="md:col-span-2 break-all">
                <span className="font-sans text-[#6E5849] block">Owner (Loader Program)</span>
                <strong className="text-[#2C1B12]">{inspectedProgram.owner || '—'}</strong>
              </div>
              {inspectedProgram.programDataAddress && (
                <>
                  <div className="md:col-span-2 break-all">
                    <span className="font-sans text-[#6E5849] block">Cuenta ProgramData</span>
                    <strong className="text-[#2C1B12]">{inspectedProgram.programDataAddress}</strong>
                  </div>
                  <div>
                    <span className="font-sans text-[#6E5849] block">Último Slot Desplegado</span>
                    <strong className="text-[#2C1B12]">
                      #{inspectedProgram.lastDeployedSlot?.toLocaleString('es-ES') ?? '—'}
                    </strong>
                  </div>
                  <div>
                    <span className="font-sans text-[#6E5849] block">Tamaño Bytecode BPF</span>
                    <strong className="text-[#2C1B12]">
                      {inspectedProgram.programDataLength?.toLocaleString('es-ES') ?? 0} bytes
                    </strong>
                  </div>
                  <div className="md:col-span-2 break-all">
                    <span className="font-sans text-[#6E5849] block">Upgrade Authority</span>
                    <strong className="text-[#2C1B12]">
                      {inspectedProgram.upgradeAuthority || 'Inmutable (Autoridad Revocada)'}
                    </strong>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      )}

      {/* Live Deployed Contract ABI Interaction */}
      {deployedContract && interactiveFunctions.length > 0 && (
        <section className="surface-25d rounded-2xl p-6 space-y-5">
          <div className="pb-3 border-b border-[#E8DFD3] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                Interacción Directa con {deployedContract.contractName}
              </h2>
              <p className="font-mono text-xs text-[#6E5849]">{deployedContract.address}</p>
            </div>
            <span className="text-xs font-semibold text-[#6B4226]">
              {interactiveFunctions.length} funciones ABI disponibles
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {interactiveFunctions.map((fn) => {
              const fnKey = `${fn.name}_${(fn.inputs || []).map((i) => i.type).join(',')}`;
              const isRead = fn.stateMutability === 'view' || fn.stateMutability === 'pure';
              return (
                <div key={fnKey} className="surface-inset-25d rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-semibold text-[#2C1B12]">
                      {fn.name}()
                    </span>
                    <span className="text-xs font-semibold text-[#6E5849]">
                      {isRead ? 'Lectura (Gratis)' : 'Escritura (Firma Tx)'}
                    </span>
                  </div>

                  {(fn.inputs || []).map((inp, idx) => (
                    <input
                      key={`${fnKey}_${idx}`}
                      type="text"
                      value={fnArgValues[`${fnKey}_${idx}`] || ''}
                      onChange={(e) =>
                        setFnArgValues((prev) => ({
                          ...prev,
                          [`${fnKey}_${idx}`]: e.target.value,
                        }))
                      }
                      placeholder={`${inp.name || `arg${idx}`} (${inp.type})`}
                      className="input-25d w-full rounded-lg px-3 py-2 font-mono text-xs"
                    />
                  ))}

                  <button
                    type="button"
                    disabled={fnLoading[fnKey]}
                    onClick={() => handleInvokeFunction(fn)}
                    className={
                      isRead
                        ? 'btn-25d-secondary flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold'
                        : 'btn-25d-primary flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold'
                    }
                  >
                    <Play className="h-3.5 w-3.5" />
                    {fnLoading[fnKey] ? 'Ejecutando...' : isRead ? 'Consultar' : 'Enviar Transacción'}
                  </button>

                  {fnResults[fnKey] && (
                    <p className="font-mono text-xs break-all text-[#2C1B12] bg-white rounded-lg p-2.5 border border-[#E4D9CB]">
                      {fnResults[fnKey]}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
