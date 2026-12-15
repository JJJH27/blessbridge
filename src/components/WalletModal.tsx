import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  ChevronDown,
  ChevronUp,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import type {
  DiscoveredWallet,
  InternalWalletProfile,
  WalletAuthMode,
} from '../hooks/useWeb3';
import type { EvmNetwork } from '../types/blockchain';

interface WalletModalProps {
  open: boolean;
  onClose: () => void;
  discoveredWallets: DiscoveredWallet[];
  networks: EvmNetwork[];
  address: string | null;
  walletName: string;
  chainId: number | null;
  authMode: WalletAuthMode;
  usingInternalWallet: boolean;
  externalAddress: string | null;
  externalWalletName: string;
  internalProfile: InternalWalletProfile | null;
  savedBrowserProfile: InternalWalletProfile | null;
  needsInternalCreation: boolean;
  connecting: boolean;
  error: string | null;
  onConnect: (wallet?: DiscoveredWallet) => Promise<string | undefined>;
  onConnectExternalForInternal: (wallet?: DiscoveredWallet) => Promise<InternalWalletProfile>;
  onCreateInternalForExternal: () => Promise<InternalWalletProfile>;
  onCreateDirectInternal: () => Promise<InternalWalletProfile>;
  onResumeSavedInternal: () => Promise<InternalWalletProfile>;
  onImportInternalByKey: (privateKey: string) => Promise<InternalWalletProfile>;
  onSetUseInternalForExternal: (useInternal: boolean) => Promise<void>;
  onRevealInternalPrivateKey: (
    confirmPassword?: string
  ) => Promise<{ address: string; privateKey: string }>;
  onSelectInternalChain: (chainId: number) => void;
  onDisconnect: () => void;
  onRefreshBalances: () => void;
}

export function WalletModal({
  open,
  onClose,
  discoveredWallets,
  networks,
  address,
  walletName,
  chainId,
  authMode,
  usingInternalWallet,
  externalAddress,
  externalWalletName,
  internalProfile,
  savedBrowserProfile,
  needsInternalCreation,
  connecting,
  error,
  onConnect,
  onConnectExternalForInternal,
  onCreateInternalForExternal,
  onCreateDirectInternal,
  onResumeSavedInternal,
  onImportInternalByKey,
  onSetUseInternalForExternal,
  onRevealInternalPrivateKey,
  onSelectInternalChain,
  onDisconnect,
  onRefreshBalances,
}: WalletModalProps) {
  // Disconnected tab state
  const [connectTab, setConnectTab] = useState<'external' | 'internal'>('external');
  const [preferInternalWithExternal, setPreferInternalWithExternal] = useState(false);
  const [showImportKeyForm, setShowImportKeyForm] = useState(false);
  const [importKeyInput, setImportKeyInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  // Connected copy & private key visibility state (strictly obscured/blurred by default)
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [revealedPrivateKey, setRevealedPrivateKey] = useState<string | null>(null);
  const [showPrivateKeyClear, setShowPrivateKeyClear] = useState(false);
  const [keyConfirmPassword, setKeyConfirmPassword] = useState('');
  const [needsPasswordPromptForKey, setNeedsPasswordPromptForKey] = useState(false);
  const [loadingKey, setLoadingKey] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);

  // Automatically wipe sensitive private key & password inputs whenever modal closes or wallet changes
  useEffect(() => {
    if (!open) {
      setRevealedPrivateKey(null);
      setShowPrivateKeyClear(false);
      setKeyConfirmPassword('');
      setNeedsPasswordPromptForKey(false);
      setKeyError(null);
      setLocalError(null);
      setImportKeyInput('');
      setShowImportKeyForm(false);
    } else if (!address && !externalAddress && savedBrowserProfile?.internalAddress) {
      setConnectTab('internal');
    }
  }, [open, address, externalAddress, savedBrowserProfile?.internalAddress]);

  useEffect(() => {
    setRevealedPrivateKey(null);
    setShowPrivateKeyClear(false);
    setKeyConfirmPassword('');
    setNeedsPasswordPromptForKey(false);
    setKeyError(null);
    setImportKeyInput('');
    setShowImportKeyForm(false);
  }, [address, authMode]);

  if (!open) return null;

  const activeEvmNetworks = networks.filter((n) => n.active && n.chainType !== 'solana');
  const displayError = localError || error;
  const isConnected = Boolean(address || externalAddress);

  const handleCopyText = async (text: string, type: 'addr' | 'key') => {
    try {
      await navigator.clipboard.writeText(text);
      if (type === 'addr') {
        setCopiedAddr(true);
        window.setTimeout(() => setCopiedAddr(false), 1800);
      } else {
        setCopiedKey(true);
        window.setTimeout(() => setCopiedKey(false), 1800);
      }
    } catch {
      // ignore clipboard error
    }
  };

  const handleImportKeySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const trimmed = importKeyInput.trim();
    if (!trimmed) {
      setLocalError('Ingresa tu clave privada EVM (64 caracteres hexadecimales).');
      return;
    }
    try {
      await onImportInternalByKey(trimmed);
      setImportKeyInput('');
      setShowImportKeyForm(false);
      onClose();
    } catch {
      // hook displays walletError
    }
  };

  const handleRequestRevealPrivateKey = async () => {
    setKeyError(null);

    // If already fetched in this modal open session, simply toggle blur/clear visibility
    if (revealedPrivateKey) {
      setShowPrivateKeyClear((prev) => !prev);
      return;
    }

    // Password-based internal wallet requires confirming password before decrypting key
    if (internalProfile?.ownerType === 'password') {
      if (!needsPasswordPromptForKey) {
        setNeedsPasswordPromptForKey(true);
        return;
      }
      if (!keyConfirmPassword) {
        setKeyError('Ingresa tu contraseña para confirmar que eres el propietario.');
        return;
      }
    }

    setLoadingKey(true);
    try {
      const res = await onRevealInternalPrivateKey(
        internalProfile?.ownerType === 'password' ? keyConfirmPassword : undefined
      );
      setRevealedPrivateKey(res.privateKey);
      setShowPrivateKeyClear(true);
      setNeedsPasswordPromptForKey(false);
      setKeyConfirmPassword('');
    } catch (err) {
      setKeyError(
        err instanceof Error ? err.message : 'No se pudo obtener tu clave privada.'
      );
    } finally {
      setLoadingKey(false);
    }
  };

  const handleHidePrivateKey = () => {
    setShowPrivateKeyClear(false);
    setRevealedPrivateKey(null);
    setKeyConfirmPassword('');
    setNeedsPasswordPromptForKey(false);
    setKeyError(null);
  };

  const shortExternal = externalAddress
    ? `${externalAddress.slice(0, 6)}...${externalAddress.slice(-4)}`
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#2C1B12]/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="surface-25d w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#E8DFD3]">
          <h2 className="font-display text-xl font-bold text-[#2C1B12]">
            {isConnected
              ? usingInternalWallet
                ? 'Wallet Interna Activa'
                : 'Billetera Web3 Conectada'
              : 'Conectar Billetera o Wallet Interna'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ventana"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[#6E5849] hover:bg-[#F2ECE4] hover:text-[#2C1B12] transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {isConnected ? (
          <div className="mt-5 space-y-4">
            {displayError && (
              <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
                {displayError}
              </div>
            )}

            {/* New external-wallet user prompt to create brand-new unique internal address */}
            {externalAddress && needsInternalCreation && (
              <div className="rounded-xl border border-[#6B4226]/35 bg-[#FAF3EB] p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <PlusCircle className="h-5 w-5 text-[#6B4226] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-[#2C1B12]">
                      Aún no tienes una dirección en tu Wallet Interna
                    </p>
                    <p className="text-xs text-[#6E5849] leading-relaxed">
                      Como eres nuevo en la Wallet Interna, crea ahora tu dirección EVM única y
                      exclusiva. Tu billetera externa ({shortExternal}) solo se usará para iniciar
                      sesión y todas tus transacciones se ejecutarán desde tu dirección interna.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={connecting}
                  onClick={async () => {
                    setLocalError(null);
                    try {
                      await onCreateInternalForExternal();
                    } catch {
                      // error shown inline
                    }
                  }}
                  className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold"
                >
                  <PlusCircle className="h-4 w-4" />
                  {connecting ? 'Creando dirección única...' : 'Crear mi Dirección Interna Nueva'}
                </button>
              </div>
            )}

            {/* External-wallet login mode switcher: choose MetaMask vs Internal Wallet for transactions */}
            {externalAddress && (
              <div className="surface-inset-25d rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#6E5849]">
                    Modo de Transacciones
                  </span>
                  <span className="text-xs font-mono text-[#6E5849]">
                    Login: {externalWalletName || 'MetaMask'} ({shortExternal})
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={() => {
                      setLocalError(null);
                      onSetUseInternalForExternal(false);
                    }}
                    className={`rounded-xl px-3 py-2.5 text-xs font-bold border transition-colors text-left ${
                      !usingInternalWallet
                        ? 'bg-[#6B4226] text-white border-[#6B4226]'
                        : 'bg-[#FFFFFF] text-[#2C1B12] border-[#D8C9B6] hover:bg-[#F5EFE7]'
                    }`}
                  >
                    Usar {externalWalletName || 'MetaMask'}
                  </button>
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={async () => {
                      setLocalError(null);
                      try {
                        await onSetUseInternalForExternal(true);
                      } catch {
                        // error displayed inline
                      }
                    }}
                    className={`rounded-xl px-3 py-2.5 text-xs font-bold border transition-colors text-left ${
                      usingInternalWallet
                        ? 'bg-[#6B4226] text-white border-[#6B4226]'
                        : 'bg-[#FFFFFF] text-[#2C1B12] border-[#D8C9B6] hover:bg-[#F5EFE7]'
                    }`}
                  >
                    Usar mi Wallet Interna
                  </button>
                </div>
                {usingInternalWallet && (
                  <p className="text-xs text-[#1E6B45] leading-relaxed">
                    MetaMask / billetera externa se usa únicamente para mantener tu sesión abierta.
                    Todas tus transacciones se firman y ejecutan con tu dirección interna.
                  </p>
                )}
              </div>
            )}

            {/* Active signing wallet summary */}
            {address && (
              <div className="surface-inset-25d rounded-xl p-4 space-y-2.5">
                <div className="flex items-center justify-between text-sm text-[#6E5849]">
                  <span>Proveedor activo</span>
                  <span className="font-semibold text-[#2C1B12]">{walletName || 'Web3'}</span>
                </div>

                {usingInternalWallet && activeEvmNetworks.length > 0 ? (
                  <div className="flex items-center justify-between gap-3 text-sm text-[#6E5849]">
                    <span>Red EVM activa</span>
                    <select
                      value={chainId ?? activeEvmNetworks[0].chainId}
                      onChange={(e) => onSelectInternalChain(Number(e.target.value))}
                      className="rounded-lg border border-[#D8C9B6] bg-[#FFFFFF] px-2.5 py-1 text-xs font-semibold text-[#2C1B12] focus:outline-none focus:border-[#6B4226]"
                    >
                      {activeEvmNetworks.map((net) => (
                        <option key={net.id} value={net.chainId}>
                          {net.name} (ID {net.chainId})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="flex items-center justify-between text-sm text-[#6E5849]">
                    <span>Chain ID actual</span>
                    <span className="font-mono tabular-nums font-semibold text-[#2C1B12]">
                      {chainId ?? '—'}
                    </span>
                  </div>
                )}

                <div className="pt-2 border-t border-[#E4D9CB]">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <p className="text-xs text-[#6E5849]">
                      {usingInternalWallet
                        ? 'Tu dirección única de Wallet Interna (para operar)'
                        : 'Dirección EVM verificada'}
                    </p>
                    <button
                      type="button"
                      onClick={() => handleCopyText(address, 'addr')}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B4226] hover:text-[#4D2E1A]"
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
                  </div>
                  <p className="font-mono text-sm break-all text-[#2C1B12] select-all">{address}</p>
                </div>
              </div>
            )}

            {/* Owner-only Private Key Viewer (blurred/hidden until owner chooses to reveal) */}
            {usingInternalWallet && internalProfile?.hasInternalWallet && (
              <div className="rounded-xl border border-[#DFD2C0] bg-[#FAF6F0] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-[#6B4226]" />
                    <span className="text-sm font-bold text-[#2C1B12]">
                      Clave Privada (Solo Propietario)
                    </span>
                  </div>
                  {showPrivateKeyClear && revealedPrivateKey ? (
                    <button
                      type="button"
                      onClick={handleHidePrivateKey}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8C9B6] bg-[#FFFFFF] px-2.5 py-1 text-xs font-semibold text-[#2C1B12] hover:bg-[#F2ECE4]"
                    >
                      <EyeOff className="h-3.5 w-3.5" />
                      Ocultar
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={loadingKey}
                      onClick={handleRequestRevealPrivateKey}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#6B4226]/30 bg-[#FFFFFF] px-2.5 py-1 text-xs font-semibold text-[#6B4226] hover:bg-[#F5EFE7]"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {loadingKey ? 'Verificando...' : 'Ver clave privada'}
                    </button>
                  )}
                </div>

                {/* Inline password confirmation for password-based accounts */}
                {needsPasswordPromptForKey && internalProfile.ownerType === 'password' && !revealedPrivateKey && (
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={keyConfirmPassword}
                      onChange={(e) => setKeyConfirmPassword(e.target.value)}
                      placeholder="Confirma tu contraseña..."
                      className="flex-1 rounded-lg border border-[#D8C9B6] bg-[#FFFFFF] px-3 py-2 text-xs text-[#2C1B12] focus:outline-none focus:border-[#6B4226]"
                    />
                    <button
                      type="button"
                      disabled={loadingKey}
                      onClick={handleRequestRevealPrivateKey}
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

                <div className="rounded-lg border border-[#E4D9CB] bg-[#FFFFFF] p-3">
                  {showPrivateKeyClear && revealedPrivateKey ? (
                    <div className="space-y-2">
                      <p className="font-mono text-xs break-all text-[#2C1B12] select-all">
                        {revealedPrivateKey}
                      </p>
                      <div className="flex items-center justify-between pt-1 border-t border-[#EFE7DC]">
                        <span className="text-[11px] text-[#912018] font-medium">
                          Nunca compartas esta clave privada con nadie.
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyText(revealedPrivateKey, 'key')}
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
                    <div className="flex items-center justify-between gap-3">
                      <p
                        aria-hidden="true"
                        className="font-mono text-xs text-[#6E5849] blur-[5px] select-none pointer-events-none truncate"
                      >
                        0x8f4e2a9c1b7d6e3f0a5c8d2e9b4a1f6c7e2d5a8b3c9f1e4d6a2b7c5e8f1a3d9c
                      </p>
                      <span className="text-[11px] font-semibold text-[#6E5849] shrink-0">
                        Oculta
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-start gap-2.5 text-xs text-[#6E5849]">
              <ShieldCheck className="h-5 w-5 shrink-0 text-[#1E6B45] mt-0.5" />
              <p>
                {usingInternalWallet
                  ? 'Tu dirección interna es única, está cifrada con AES-256-GCM y solo tú tienes acceso a ella y a su clave privada.'
                  : 'Todas las firmas se ejecutan localmente en tu billetera. Bless Bridge and Exchange Web3 nunca solicita tu frase semilla ni claves privadas.'}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  onRefreshBalances();
                  onClose();
                }}
                className="btn-25d-secondary flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold whitespace-nowrap"
              >
                <RefreshCw className="h-4 w-4" />
                Actualizar saldos
              </button>
              <button
                type="button"
                onClick={() => {
                  handleHidePrivateKey();
                  onDisconnect();
                  onClose();
                }}
                className="btn-25d-primary flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold whitespace-nowrap"
              >
                <LogOut className="h-4 w-4" />
                Desconectar
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            {/* Primary choice tabs: MetaMask / External Wallet vs Internal Wallet */}
            <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#F3ECE2] p-1 border border-[#E5D9CA]">
              <button
                type="button"
                onClick={() => {
                  setConnectTab('external');
                  setLocalError(null);
                }}
                className={`flex items-center justify-center gap-2 rounded-lg py-2.5 px-3 text-xs sm:text-sm font-bold transition-colors ${
                  connectTab === 'external'
                    ? 'bg-[#FFFFFF] text-[#2C1B12] shadow-xs'
                    : 'text-[#6E5849] hover:text-[#2C1B12]'
                }`}
              >
                <Wallet className="h-4 w-4" />
                MetaMask / Externa
              </button>
              <button
                type="button"
                onClick={() => {
                  setConnectTab('internal');
                  setLocalError(null);
                }}
                className={`flex items-center justify-center gap-2 rounded-lg py-2.5 px-3 text-xs sm:text-sm font-bold transition-colors ${
                  connectTab === 'internal'
                    ? 'bg-[#FFFFFF] text-[#2C1B12] shadow-xs'
                    : 'text-[#6E5849] hover:text-[#2C1B12]'
                }`}
              >
                <Lock className="h-4 w-4" />
                Wallet Interna
              </button>
            </div>

            {displayError && (
              <div className="rounded-xl border border-[#B42318]/30 bg-[#FEF3F2] px-4 py-3 text-sm text-[#912018]">
                {displayError}
              </div>
            )}

            {connectTab === 'external' ? (
              <div className="space-y-4">
                <p className="text-sm text-[#6E5849] leading-relaxed">
                  Conecta tu billetera Web3 instalada. Puedes operar directamente con ella o usarla
                  solo para iniciar sesión y transaccionar con tu Wallet Interna.
                </p>

                {/* Hybrid mode option: MetaMask login ONLY -> transact with Internal Wallet */}
                <label className="flex items-start gap-3 rounded-xl border border-[#DFD2C0] bg-[#FAF6F0] p-3.5 cursor-pointer hover:border-[#6B4226]/50 transition-colors">
                  <input
                    type="checkbox"
                    checked={preferInternalWithExternal}
                    onChange={(e) => setPreferInternalWithExternal(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded accent-[#6B4226]"
                  />
                  <span className="space-y-0.5">
                    <span className="block text-sm font-bold text-[#2C1B12]">
                      Usar mi dirección de Wallet Interna para todas las transacciones
                    </span>
                    <span className="block text-xs text-[#6E5849]">
                      MetaMask u otra wallet solo se usará para iniciar sesión. Si eres nuevo,
                      crearás una dirección interna única al entrar.
                    </span>
                  </span>
                </label>

                {discoveredWallets.length > 0 ? (
                  <div className="space-y-2.5">
                    {discoveredWallets.map((w) => (
                      <button
                        key={w.id}
                        type="button"
                        disabled={connecting}
                        onClick={async () => {
                          setLocalError(null);
                          try {
                            if (preferInternalWithExternal) {
                              const profile = await onConnectExternalForInternal(w);
                              // Keep modal open if new user still needs to create their unique internal address
                              if (profile.hasInternalWallet) {
                                onClose();
                              }
                            } else {
                              await onConnect(w);
                              onClose();
                            }
                          } catch {
                            // error shown inline
                          }
                        }}
                        className="btn-25d-secondary flex w-full items-center justify-between rounded-xl px-4 py-3.5 text-left"
                      >
                        <span className="flex items-center gap-3">
                          {w.icon ? (
                            <img
                              src={w.icon}
                              alt={w.name}
                              referrerPolicy="no-referrer"
                              className="h-7 w-7 rounded-lg object-contain"
                            />
                          ) : (
                            <Wallet className="h-6 w-6 text-[#6B4226]" />
                          )}
                          <span className="font-display text-base font-semibold text-[#2C1B12]">
                            {w.name}
                          </span>
                        </span>
                        <span className="text-sm font-medium text-[#6B4226] whitespace-nowrap">
                          {connecting
                            ? 'Conectando...'
                            : preferInternalWithExternal
                              ? 'Login → Interna'
                              : 'Conectar'}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="surface-inset-25d rounded-xl p-4 space-y-3">
                    <p className="text-sm font-semibold text-[#2C1B12]">
                      No se detectó MetaMask u otra extensión Web3 en este navegador.
                    </p>
                    <p className="text-sm text-[#6E5849]">
                      Puedes usar la pestaña «Wallet Interna» sin necesidad de extensiones, o
                      instalar MetaMask / Rabby para conectar tu billetera externa.
                    </p>
                    <div className="flex flex-wrap items-center gap-4">
                      <button
                        type="button"
                        onClick={() => setConnectTab('internal')}
                        className="text-sm font-bold text-[#6B4226] underline underline-offset-4 hover:text-[#4D2E1A]"
                      >
                        Ir a Wallet Interna
                      </button>
                      <a
                        href="https://metamask.io/download/"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#6E5849] underline underline-offset-4 hover:text-[#2C1B12]"
                      >
                        Instalar MetaMask oficial
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    </div>
                  </div>
                )}

                <p className="text-xs text-[#6E5849] pt-1">
                  Compatible con estándar EIP-6963 y EIP-1193 (MetaMask, Rabby, Coinbase Wallet,
                  Trust Wallet, Brave Wallet).
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-sm text-[#6E5849] leading-relaxed">
                  Tu Wallet Interna es tu usuario. No necesitas crear nombre de usuario ni
                  contraseña: tu dirección EVM única queda guardada en este navegador para entrar
                  automáticamente cada vez que vuelvas.
                </p>

                {savedBrowserProfile?.internalAddress ? (
                  <div className="space-y-3">
                    <div className="surface-inset-25d rounded-xl p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-[#6E5849]">
                          Billetera guardada en este navegador
                        </span>
                        <span className="text-[11px] font-semibold text-[#1E6B45]">
                          Acceso automático
                        </span>
                      </div>
                      <p className="font-mono text-xs sm:text-sm break-all text-[#2C1B12] select-all">
                        {savedBrowserProfile.internalAddress}
                      </p>
                      <button
                        type="button"
                        disabled={connecting}
                        onClick={async () => {
                          setLocalError(null);
                          try {
                            await onResumeSavedInternal();
                            onClose();
                          } catch {
                            // error shown inline
                          }
                        }}
                        className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold"
                      >
                        <Lock className="h-4 w-4" />
                        {connecting ? 'Entrando...' : 'Entrar a mi Billetera Interna'}
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={connecting}
                      onClick={async () => {
                        setLocalError(null);
                        try {
                          await onCreateDirectInternal();
                          onClose();
                        } catch {
                          // error shown inline
                        }
                      }}
                      className="btn-25d-secondary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold"
                    >
                      <PlusCircle className="h-4 w-4" />
                      {connecting
                        ? 'Generando dirección única...'
                        : 'Crear otra Billetera Interna Nueva'}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={async () => {
                      setLocalError(null);
                      try {
                        await onCreateDirectInternal();
                        onClose();
                      } catch {
                        // error shown inline
                      }
                    }}
                    className="btn-25d-primary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold"
                  >
                    <PlusCircle className="h-4 w-4" />
                    {connecting
                      ? 'Generando dirección única...'
                      : 'Crear mi Billetera Interna Nueva'}
                  </button>
                )}

                {/* Collapsible Private Key Restore / Import */}
                <div className="border-t border-[#E8DFD3] pt-3 space-y-3">
                  <button
                    type="button"
                    onClick={() => {
                      setShowImportKeyForm((v) => !v);
                      setLocalError(null);
                    }}
                    className="w-full flex items-center justify-between gap-2 text-xs font-semibold text-[#6B4226] hover:text-[#4D2E1A]"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <KeyRound className="h-3.5 w-3.5" />
                      ¿Ya tienes una clave privada? Importar billetera
                    </span>
                    {showImportKeyForm ? (
                      <ChevronUp className="h-4 w-4 shrink-0" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0" />
                    )}
                  </button>

                  {showImportKeyForm && (
                    <form onSubmit={handleImportKeySubmit} className="space-y-2.5">
                      <input
                        type="password"
                        autoComplete="off"
                        value={importKeyInput}
                        onChange={(e) => setImportKeyInput(e.target.value)}
                        placeholder="Pega tu clave privada (0x...)"
                        className="w-full rounded-xl border border-[#D8C9B6] bg-[#FFFFFF] px-3.5 py-2.5 text-xs font-mono text-[#2C1B12] focus:outline-none focus:border-[#6B4226]"
                      />
                      <button
                        type="submit"
                        disabled={connecting}
                        className="btn-25d-secondary w-full flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        {connecting ? 'Verificando...' : 'Entrar con Clave Privada'}
                      </button>
                    </form>
                  )}
                </div>

                <div className="flex items-start gap-2 text-xs text-[#6E5849]">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[#1E6B45] mt-0.5" />
                  <p>
                    Cada billetera recibe una dirección EVM única e irrepetible cifrada con
                    AES-256-GCM. Recuerda respaldar tu clave privada para no perder el acceso en
                    otro dispositivo.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
