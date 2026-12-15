import { useEffect, useState } from 'react';
import {
  ExternalLink,
  FileSearch,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import type {
  AuditReport,
  EvmNetwork,
  LedgerRecord,
  NetworkBalance,
} from '../types/blockchain';
import { AuditFindingsList } from './AuditFindingsList';

interface SecurityAuditPanelProps {
  networks: EvmNetwork[];
  address: string | null;
  balances: NetworkBalance[];
  loadingBalances: boolean;
  ledger: LedgerRecord[];
  onRefreshBalances: () => void;
  onOpenWalletModal: () => void;
}

export function SecurityAuditPanel({
  networks,
  address,
  balances,
  loadingBalances,
  ledger,
  onRefreshBalances,
  onOpenWalletModal,
}: SecurityAuditPanelProps) {
  const [tab, setTab] = useState<'onchain' | 'source' | 'portfolio'>('onchain');
  const [selectedChainId, setSelectedChainId] = useState<number>(1);
  const [contractAddress, setContractAddress] = useState('');
  const [sourceCode, setSourceCode] = useState('');

  const [auditing, setAuditing] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [report, setReport] = useState<AuditReport | null>(null);

  useEffect(() => {
    if (networks.length > 0 && !networks.some((n) => n.chainId === selectedChainId)) {
      setSelectedChainId(networks[0].chainId);
    }
  }, [networks, selectedChainId]);

  const handleAuditOnChain = async () => {
    if (!contractAddress.trim()) return;
    setAuditError(null);
    setAuditing(true);
    setReport(null);
    try {
      const res = await fetch('/api/audit/address', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: selectedChainId,
          address: contractAddress.trim(),
        }),
      });
      const data = (await res.json()) as AuditReport & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Error ejecutando la auditoría on-chain.');
      setReport(data);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : 'Error consultando el contrato.');
    } finally {
      setAuditing(false);
    }
  };

  const handleAuditSource = async () => {
    if (!sourceCode.trim()) return;
    setAuditError(null);
    setAuditing(true);
    setReport(null);
    try {
      const res = await fetch('/api/audit/source', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: sourceCode, label: 'Auditoría Manual Solidity' }),
      });
      const data = (await res.json()) as AuditReport & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Error analizando el código Solidity.');
      setReport(data);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : 'Error analizando el código.');
    } finally {
      setAuditing(false);
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2">
          <h1 className="font-display text-3xl font-bold text-[#2C1B12] text-balance">
            Auditoría en Tiempo Real y Gestión de Activos
          </h1>
          <p className="text-base text-[#6E5849] max-w-3xl leading-relaxed">
            Inspecciona el bytecode real de cualquier contrato desplegado en redes EVM, analiza
            código Solidity antes de interactuar y consulta tu portafolio cifrado.
          </p>
        </div>

        <div className="inline-flex rounded-xl bg-[#F2ECE4] p-1 border border-[#DFD3C3]">
          <button
            type="button"
            onClick={() => {
              setTab('onchain');
              setAuditError(null);
            }}
            className={`px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
              tab === 'onchain' ? 'bg-[#6B4226] text-white' : 'text-[#6E5849] hover:text-[#2C1B12]'
            }`}
          >
            Auditoría On-Chain
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('source');
              setAuditError(null);
            }}
            className={`px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
              tab === 'source' ? 'bg-[#6B4226] text-white' : 'text-[#6E5849] hover:text-[#2C1B12]'
            }`}
          >
            Código Solidity
          </button>
          <button
            type="button"
            onClick={() => setTab('portfolio')}
            className={`px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
              tab === 'portfolio' ? 'bg-[#6B4226] text-white' : 'text-[#6E5849] hover:text-[#2C1B12]'
            }`}
          >
            Portafolio y Registro
          </button>
        </div>
      </header>

      {tab === 'onchain' && (
        <section className="surface-25d rounded-2xl p-6 sm:p-7 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-4 space-y-1.5">
              <label htmlFor="audit-net" className="block text-sm font-semibold text-[#4D2E1A]">
                Red EVM
              </label>
              <select
                id="audit-net"
                value={selectedChainId}
                onChange={(e) => setSelectedChainId(Number(e.target.value))}
                className="input-25d w-full rounded-xl px-3.5 py-3 text-sm font-semibold"
              >
                {networks.map((net) => (
                  <option key={net.id} value={net.chainId}>
                    {net.name} (ID {net.chainId})
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-6 space-y-1.5">
              <label htmlFor="audit-addr" className="block text-sm font-semibold text-[#4D2E1A]">
                Dirección del Contrato Inteligente (0x...)
              </label>
              <input
                id="audit-addr"
                type="text"
                value={contractAddress}
                onChange={(e) => setContractAddress(e.target.value)}
                placeholder="Ej. 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 (USDC)"
                className="input-25d w-full rounded-xl px-3.5 py-3 font-mono text-sm"
              />
            </div>

            <div className="md:col-span-2">
              <button
                type="button"
                disabled={auditing || !contractAddress.trim()}
                onClick={handleAuditOnChain}
                className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold whitespace-nowrap"
              >
                <Search className="h-4 w-4" />
                {auditing ? 'Auditando...' : 'Auditar'}
              </button>
            </div>
          </div>

          {auditError && (
            <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
              {auditError}
            </div>
          )}

          {report && report.targetType === 'onchain' && (
            <div className="space-y-6 pt-2 border-t border-[#E8DFD3]">
              {report.onChainMeta && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="surface-inset-25d rounded-xl p-4">
                    <p className="text-xs text-[#6E5849]">Tipo detectado</p>
                    <p className="font-display text-base font-bold text-[#2C1B12] mt-1">
                      {report.onChainMeta.isContract
                        ? report.onChainMeta.erc20Detected
                          ? `Contrato ERC-20 (${report.onChainMeta.tokenSymbol || 'TKN'})`
                          : 'Contrato Inteligente'
                        : 'Cuenta Externa (EOA)'}
                    </p>
                  </div>
                  <div className="surface-inset-25d rounded-xl p-4">
                    <p className="text-xs text-[#6E5849]">Tamaño de Bytecode</p>
                    <p className="font-mono tabular-nums text-base font-bold text-[#2C1B12] mt-1">
                      {report.onChainMeta.bytecodeSizeBytes.toLocaleString('es-ES')} bytes
                    </p>
                  </div>
                  <div className="surface-inset-25d rounded-xl p-4">
                    <p className="text-xs text-[#6E5849]">Proxy EIP-1967</p>
                    <p className="font-display text-base font-bold text-[#2C1B12] mt-1">
                      {report.onChainMeta.isEip1967Proxy ? 'Sí (Actualizable)' : 'No detectado'}
                    </p>
                  </div>
                  <div className="surface-inset-25d rounded-xl p-4">
                    <p className="text-xs text-[#6E5849]">Saldo nativo del contrato</p>
                    <p className="font-mono tabular-nums text-base font-bold text-[#2C1B12] mt-1">
                      {Number(report.onChainMeta.balanceEth).toFixed(6)}
                    </p>
                  </div>
                </div>
              )}

              <AuditFindingsList report={report} />
            </div>
          )}
        </section>
      )}

      {tab === 'source' && (
        <section className="surface-25d rounded-2xl p-6 sm:p-7 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-xl font-bold text-[#2C1B12]">
              Análisis Estático de Código Solidity
            </h2>
            <button
              type="button"
              disabled={auditing || !sourceCode.trim()}
              onClick={handleAuditSource}
              className="btn-25d-primary flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold whitespace-nowrap"
            >
              <FileSearch className="h-4 w-4" />
              {auditing ? 'Analizando...' : 'Ejecutar Auditoría'}
            </button>
          </div>

          <textarea
            rows={12}
            value={sourceCode}
            onChange={(e) => setSourceCode(e.target.value)}
            placeholder="Pega aquí tu código fuente Solidity (^0.8.20) para auditar control de acceso, reentrancy, tx.origin, selfdestruct y validaciones..."
            spellCheck={false}
            className="input-25d w-full rounded-xl p-4 font-mono text-sm leading-relaxed"
          />

          {auditError && (
            <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
              {auditError}
            </div>
          )}

          {report && report.targetType === 'source' && (
            <div className="pt-2 border-t border-[#E8DFD3]">
              <AuditFindingsList report={report} />
            </div>
          )}
        </section>
      )}

      {tab === 'portfolio' && (
        <div className="space-y-6">
          {/* Live Balances Table */}
          <section className="surface-25d rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E8DFD3]">
              <div>
                <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                  Activos Reales por Red EVM
                </h2>
                <p className="text-sm text-[#6E5849]">
                  Lectura directa vía JSON-RPC para la billetera conectada.
                </p>
              </div>
              {address ? (
                <button
                  type="button"
                  disabled={loadingBalances}
                  onClick={onRefreshBalances}
                  className="btn-25d-secondary flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold whitespace-nowrap"
                >
                  <RefreshCw className={`h-4 w-4 ${loadingBalances ? 'animate-spin' : ''}`} />
                  Refrescar saldos
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onOpenWalletModal}
                  className="btn-25d-primary flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold whitespace-nowrap"
                >
                  <Wallet className="h-4 w-4" />
                  Conectar Billetera
                </button>
              )}
            </div>

            {!address ? (
              <p className="text-sm text-[#6E5849] py-4">
                Conecta tu billetera Web3 para inspeccionar tus saldos y tu historial cifrado de
                operaciones.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[#E8DFD3] text-[#6E5849]">
                      <th className="py-3 pr-4 font-semibold">Red EVM</th>
                      <th className="py-3 px-4 font-semibold text-right">Chain ID</th>
                      <th className="py-3 px-4 font-semibold text-right">Bloque Actual</th>
                      <th className="py-3 px-4 font-semibold text-right">Gas (Gwei)</th>
                      <th className="py-3 pl-4 font-semibold text-right">Saldo Real</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EDE4D8]">
                    {balances.map((b) => (
                      <tr key={b.networkId} className="hover:bg-[#FAF6F0]">
                        <td className="py-3 pr-4 font-semibold text-[#2C1B12]">{b.networkName}</td>
                        <td className="py-3 px-4 font-mono tabular-nums text-right text-[#6E5849]">
                          {b.chainId}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-right text-[#6E5849]">
                          {b.blockNumber ? `#${b.blockNumber.toLocaleString('es-ES')}` : '—'}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-right text-[#6E5849]">
                          {b.gasPriceGwei ?? '—'}
                        </td>
                        <td className="py-3 pl-4 font-mono tabular-nums text-right font-semibold text-[#2C1B12]">
                          {b.status === 'ok'
                            ? `${Number(b.balanceFormatted).toFixed(6)} ${b.symbol}`
                            : 'RPC no disponible'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Encrypted Ledger History */}
          <section className="surface-25d rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#E8DFD3]">
              <div className="flex items-center gap-2">
                <Lock className="h-5 w-5 text-[#6B4226]" />
                <h2 className="font-display text-xl font-bold text-[#2C1B12]">
                  Historial Cifrado de Operaciones (AES-256-GCM)
                </h2>
              </div>
              <ShieldCheck className="h-5 w-5 text-[#1E6B45]" />
            </div>

            {ledger.length === 0 ? (
              <p className="text-sm text-[#6E5849] py-3">
                Aún no hay transacciones registradas para esta billetera. Cada puenteo, token
                wrapped o contrato desplegado quedará almacenado de forma cifrada aquí.
              </p>
            ) : (
              <ul className="divide-y divide-[#EDE4D8]">
                {ledger.map((rec) => (
                  <li key={rec.id} className="py-4 space-y-1.5 text-sm">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="font-display font-bold text-[#2C1B12]">{rec.title}</p>
                      <span className="font-mono text-xs text-[#6E5849] tabular-nums">
                        {new Date(rec.createdAt).toLocaleString('es-ES')}
                      </span>
                    </div>
                    <p className="text-xs text-[#6E5849]">
                      {rec.sourceChainName}
                      {rec.destinationChainName ? ` → ${rec.destinationChainName}` : ''}
                      {rec.amount ? ` · ${rec.amount} ${rec.symbol || ''}` : ''} · Cifrado{' '}
                      {rec.encryptionAlgorithm}
                    </p>
                    <p className="font-mono text-xs text-[#4D2E1A] break-all">
                      Tx: {rec.txHash}
                      {rec.contractAddress ? ` · Contrato: ${rec.contractAddress}` : ''}
                    </p>
                    <div className="flex flex-wrap gap-4 pt-1">
                      {rec.explorerUrl && (
                        <a
                          href={rec.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] underline underline-offset-4"
                        >
                          Explorador Origen <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                      {rec.destinationExplorerUrl && (
                        <a
                          href={rec.destinationExplorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] underline underline-offset-4"
                        >
                          Explorador Destino <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
