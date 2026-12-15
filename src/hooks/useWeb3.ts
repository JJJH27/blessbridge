import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ethers } from 'ethers';
import { encryptedPost } from '../lib/cryptoClient';
import type { EvmNetwork, LedgerRecord, NetworkBalance } from '../types/blockchain';

export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] | Record<string, unknown> }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
  isMetaMask?: boolean;
  isCoinbaseWallet?: boolean;
  isRabby?: boolean;
  isTrust?: boolean;
  isBraveWallet?: boolean;
}

export interface DiscoveredWallet {
  id: string;
  name: string;
  rdns: string;
  icon?: string;
  provider: Eip1193Provider;
}

export type WalletAuthMode =
  | 'none'
  | 'external_only'
  | 'external_with_internal'
  | 'internal_only';

export interface InternalWalletProfile {
  userId: string;
  ownerType: 'browser_wallet' | 'password' | 'external_wallet';
  username?: string;
  externalAddress?: string;
  internalAddress: string | null;
  hasInternalWallet: boolean;
  createdAt?: string;
}

type WalletModePref = 'internal' | 'external_with_internal' | 'external' | 'none';
const WALLET_MODE_PREF_KEY = 'bless_wallet_mode_pref';

function readWalletModePref(): WalletModePref | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(WALLET_MODE_PREF_KEY);
    if (
      val === 'internal' ||
      val === 'external_with_internal' ||
      val === 'external' ||
      val === 'none'
    ) {
      return val;
    }
  } catch {
    // ignore storage access issues
  }
  return null;
}

function saveWalletModePref(pref: WalletModePref): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WALLET_MODE_PREF_KEY, pref);
  } catch {
    // ignore storage access issues
  }
}

export interface InternalWalletOwnedToken {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  balanceRaw: string;
  balanceFormatted: string;
  logoUri?: string;
  source: string;
}

export interface InternalWalletPortfolio {
  chainId: number;
  networkName: string;
  networkLogoUri?: string;
  explorerUrl?: string;
  walletAddress: string;
  native: {
    symbol: string;
    name: string;
    decimals: number;
    balanceWei: string;
    balanceFormatted: string;
    hasBalance: boolean;
    logoUri?: string;
  };
  tokens: InternalWalletOwnedToken[];
  scannedTokenCount: number;
  fetchedAt: string;
}

interface Eip6963AnnounceEvent extends Event {
  detail: {
    info: {
      uuid: string;
      name: string;
      icon: string;
      rdns: string;
    };
    provider: Eip1193Provider;
  };
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export function useWeb3(networks: EvmNetwork[]) {
  const [discoveredWallets, setDiscoveredWallets] = useState<DiscoveredWallet[]>([]);

  // External Web3 wallet state (MetaMask / Rabby / Coinbase / etc.)
  const [externalAddress, setExternalAddress] = useState<string | null>(null);
  const [externalChainId, setExternalChainId] = useState<number | null>(null);
  const [externalWalletName, setExternalWalletName] = useState<string>('');
  const activeExternalProviderRef = useRef<Eip1193Provider | null>(null);
  const externalCleanupRef = useRef<(() => void) | null>(null);

  // Per-user Internal Wallet state (Bearer token strictly in memory — never in localStorage)
  const [authMode, setAuthMode] = useState<WalletAuthMode>('none');
  const [internalProfile, setInternalProfile] = useState<InternalWalletProfile | null>(null);
  const [savedBrowserProfile, setSavedBrowserProfile] = useState<InternalWalletProfile | null>(null);
  const [internalChainId, setInternalChainId] = useState<number | null>(null);
  const [needsInternalCreation, setNeedsInternalCreation] = useState(false);
  const internalTokenRef = useRef<string | null>(null);
  const internalAddressRef = useRef<string | null>(null);
  const internalChainIdRef = useRef<number | null>(null);
  const authModeRef = useRef<WalletAuthMode>('none');

  // Shared UX / balances / ledger state
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [balances, setBalances] = useState<NetworkBalance[]>([]);
  const [loadingBalances, setLoadingBalances] = useState(false);
  const [ledger, setLedger] = useState<LedgerRecord[]>([]);

  // Keep refs synchronized for the in-memory EIP-1193 internal provider
  const internalAddress = internalProfile?.internalAddress || null;
  const usingInternalWallet =
    authMode === 'internal_only' || authMode === 'external_with_internal';

  useEffect(() => {
    internalAddressRef.current = internalAddress;
  }, [internalAddress]);

  useEffect(() => {
    authModeRef.current = authMode;
  }, [authMode]);

  // Default internal chainId to first active EVM network
  const defaultEvmChainId = useMemo(() => {
    const active = networks.find((n) => n.active) || networks[0];
    return active ? active.chainId : 1;
  }, [networks]);

  useEffect(() => {
    if (internalChainId === null && networks.length > 0) {
      setInternalChainId(defaultEvmChainId);
      internalChainIdRef.current = defaultEvmChainId;
    } else if (internalChainId !== null) {
      internalChainIdRef.current = internalChainId;
    }
  }, [internalChainId, networks.length, defaultEvmChainId]);

  // Computed active address, chainId, and display name used across ALL panels (Bridge, Exchange, ERC-20, Contracts, Audit, Admin)
  const address = usingInternalWallet ? internalAddress : externalAddress;
  const chainId = usingInternalWallet
    ? (internalChainId ?? defaultEvmChainId)
    : externalChainId;
  const walletName = useMemo(() => {
    if (authMode === 'internal_only') {
      return 'Wallet Interna';
    }
    if (authMode === 'external_with_internal') {
      return `Wallet Interna (login ${externalWalletName || 'MetaMask'})`;
    }
    return externalWalletName || '';
  }, [authMode, externalWalletName]);

  // Discover EIP-6963 wallets + window.ethereum fallback
  useEffect(() => {
    const walletsMap = new Map<string, DiscoveredWallet>();

    const onAnnounce = (event: Event) => {
      const e = event as Eip6963AnnounceEvent;
      if (!e.detail?.provider || !e.detail?.info) return;
      walletsMap.set(e.detail.info.uuid, {
        id: e.detail.info.uuid,
        name: e.detail.info.name,
        rdns: e.detail.info.rdns,
        icon: e.detail.info.icon,
        provider: e.detail.provider,
      });
      setDiscoveredWallets(Array.from(walletsMap.values()));
    };

    window.addEventListener('eip6963:announceProvider', onAnnounce);
    window.dispatchEvent(new Event('eip6963:requestProvider'));

    const timer = window.setTimeout(() => {
      if (walletsMap.size === 0 && window.ethereum) {
        const eth = window.ethereum;
        const detectedName = eth.isRabby
          ? 'Rabby Wallet'
          : eth.isMetaMask
            ? 'MetaMask'
            : eth.isCoinbaseWallet
              ? 'Coinbase Wallet'
              : eth.isTrust
                ? 'Trust Wallet'
                : eth.isBraveWallet
                  ? 'Brave Wallet'
                  : 'Billetera Web3 Inyectada';
        walletsMap.set('injected-default', {
          id: 'injected-default',
          name: detectedName,
          rdns: 'injected.ethereum',
          provider: eth,
        });
        setDiscoveredWallets(Array.from(walletsMap.values()));
      }
    }, 150);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('eip6963:announceProvider', onAnnounce);
    };
  }, []);

  const refreshBalances = useCallback(
    async (targetAddr?: string, options?: { silent?: boolean }) => {
      const addr = targetAddr || address;
      if (!addr) {
        setBalances([]);
        return;
      }
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLoadingBalances(true);
      }
      try {
        const res = await fetch('/api/rpc/balances', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ address: addr }),
        });
        if (res.ok) {
          const data = (await res.json()) as { balances: NetworkBalance[] };
          setBalances(data.balances || []);
        }
      } catch {
        // keep previous balances on transient network error
      } finally {
        if (!silent) {
          setLoadingBalances(false);
        }
      }
    },
    [address]
  );

  const refreshLedger = useCallback(
    async (targetAddr?: string) => {
      const addr = targetAddr || address;
      if (!addr) {
        setLedger([]);
        return;
      }
      try {
        const res = await fetch(`/api/ledger/${encodeURIComponent(addr)}`);
        if (res.ok) {
          const data = (await res.json()) as { records: LedgerRecord[] };
          setLedger(data.records || []);
        }
      } catch {
        // silent
      }
    },
    [address]
  );

  // Bind EIP-1193 events on external provider (with strict user isolation if MetaMask account changes)
  const bindExternalProviderListeners = useCallback((provider: Eip1193Provider) => {
    externalCleanupRef.current?.();

    const handleAccountsChanged = (accountsRaw: unknown) => {
      const accounts = Array.isArray(accountsRaw) ? (accountsRaw as string[]) : [];
      if (accounts.length === 0) {
        setExternalAddress(null);
        // If user was logged in via MetaMask (either mode), revoke session cleanly
        if (authModeRef.current !== 'internal_only') {
          internalTokenRef.current = null;
          setInternalProfile(null);
          setNeedsInternalCreation(false);
          setAuthMode('none');
          setBalances([]);
          setLedger([]);
        }
      } else {
        const nextAddr = ethers.getAddress(accounts[0]);
        setExternalAddress(nextAddr);
        // Strict isolation: if external login wallet switched accounts, revoke previous linked internal session
        if (authModeRef.current === 'external_with_internal') {
          internalTokenRef.current = null;
          setInternalProfile(null);
          setNeedsInternalCreation(false);
          setAuthMode('external_only');
        }
      }
    };

    const handleChainChanged = (chainIdHex: unknown) => {
      if (typeof chainIdHex === 'string') {
        setExternalChainId(parseInt(chainIdHex, 16));
      } else if (typeof chainIdHex === 'number') {
        setExternalChainId(chainIdHex);
      }
    };

    provider.on?.('accountsChanged', handleAccountsChanged);
    provider.on?.('chainChanged', handleChainChanged);

    const cleanup = () => {
      provider.removeListener?.('accountsChanged', handleAccountsChanged);
      provider.removeListener?.('chainChanged', handleChainChanged);
    };
    externalCleanupRef.current = cleanup;
    return cleanup;
  }, []);

  // Automatic silent restore on page load:
  // 1) Restores browser's saved Internal Wallet from HttpOnly session cookie automatically when chosen
  // 2) Restores MetaMask/external wallet (or hybrid MetaMask-login + Internal Wallet) seamlessly
  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | undefined;

    (async () => {
      const pref = readWalletModePref();

      // Step 1: Check persistent HttpOnly browser cookie for saved Internal Wallet
      let cookieData: {
        active?: boolean;
        token?: string;
        profile?: InternalWalletProfile | null;
      } | null = null;
      try {
        const res = await fetch('/api/internal-wallet/session', {
          method: 'GET',
          credentials: 'include',
          headers: { 'X-Requested-With': 'BlessBridgeClient' },
        });
        if (res.ok) {
          cookieData = (await res.json()) as {
            active?: boolean;
            token?: string;
            profile?: InternalWalletProfile | null;
          };
        }
      } catch {
        // silent
      }

      if (cancelled) return;

      if (cookieData?.active && cookieData.profile && cookieData.token) {
        setSavedBrowserProfile(cookieData.profile);

        // Auto-enter standalone Internal Wallet automatically if user selected internal wallet
        // (or has a saved browser_wallet and hasn't explicitly switched to external/none)
        if (
          pref === 'internal' ||
          (pref === null && cookieData.profile.ownerType === 'browser_wallet')
        ) {
          internalTokenRef.current = cookieData.token;
          internalAddressRef.current = cookieData.profile.internalAddress;
          setInternalProfile(cookieData.profile);
          setNeedsInternalCreation(false);
          setAuthMode('internal_only');
          saveWalletModePref('internal');
          return;
        }
      }

      // If user explicitly clicked Disconnect, respect disconnected state on reload
      if (pref === 'none') {
        return;
      }

      // Step 2: Check external wallet (MetaMask / injected) silent reconnect
      const eth = window.ethereum;
      if (!eth) return;
      try {
        const accounts = (await eth.request({ method: 'eth_accounts' })) as string[];
        if (cancelled) return;
        if (accounts && accounts.length > 0 && authModeRef.current === 'none') {
          const extAddr = ethers.getAddress(accounts[0]);
          const chainHex = (await eth.request({ method: 'eth_chainId' })) as string;
          if (cancelled) return;
          activeExternalProviderRef.current = eth;
          setExternalAddress(extAddr);
          setExternalChainId(parseInt(chainHex, 16));
          setExternalWalletName(eth.isMetaMask ? 'MetaMask' : 'Billetera Web3');
          cleanup = bindExternalProviderListeners(eth);

          // If user chose MetaMask login + Internal Wallet AND cookie matches this exact MetaMask account,
          // restore hybrid Internal Wallet mode automatically without asking for another signature!
          if (
            pref === 'external_with_internal' &&
            cookieData?.active &&
            cookieData.token &&
            cookieData.profile?.ownerType === 'external_wallet' &&
            cookieData.profile.internalAddress &&
            cookieData.profile.externalAddress?.toLowerCase() === extAddr.toLowerCase()
          ) {
            internalTokenRef.current = cookieData.token;
            internalAddressRef.current = cookieData.profile.internalAddress;
            setInternalProfile(cookieData.profile);
            setNeedsInternalCreation(false);
            setAuthMode('external_with_internal');
          } else {
            setAuthMode('external_only');
          }
        }
      } catch {
        // not authorized yet
      }
    })();

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [bindExternalProviderListeners]);

  // Auto-refresh live balances and ledger whenever active address or configured networks change,
  // plus continuous silent polling every 15s and on tab focus so real multichain balances stay live.
  useEffect(() => {
    if (!address || networks.length === 0) {
      if (!address) {
        setBalances([]);
        setLedger([]);
      }
      return;
    }

    refreshBalances(address);
    refreshLedger(address);

    const pollInterval = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshBalances(address, { silent: true });
      }
    }, 15000);

    const handleVisibilityOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshBalances(address, { silent: true });
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      window.clearInterval(pollInterval);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [address, networks, refreshBalances, refreshLedger]);

  // Connect MetaMask / external Web3 wallet (optionally also unlocking Internal Wallet right away)
  const connectWallet = useCallback(
    async (wallet?: DiscoveredWallet) => {
      setWalletError(null);
      setConnecting(true);
      try {
        const targetProvider = wallet?.provider || discoveredWallets[0]?.provider || window.ethereum;
        if (!targetProvider) {
          throw new Error(
            'No se detectó ninguna billetera Web3 (MetaMask, Rabby o Coinbase Wallet) en este navegador.'
          );
        }
        const accounts = (await targetProvider.request({
          method: 'eth_requestAccounts',
        })) as string[];
        if (!accounts || accounts.length === 0) {
          throw new Error('No se autorizó ninguna cuenta desde la billetera.');
        }
        const chainHex = (await targetProvider.request({ method: 'eth_chainId' })) as string;
        activeExternalProviderRef.current = targetProvider;
        const checksumAddr = ethers.getAddress(accounts[0]);
        setExternalAddress(checksumAddr);
        setExternalChainId(parseInt(chainHex, 16));
        setExternalWalletName(
          wallet?.name || (targetProvider.isMetaMask ? 'MetaMask' : 'Billetera Web3')
        );
        // Clear any unrelated password-based internal session
        internalTokenRef.current = null;
        setInternalProfile(null);
        setNeedsInternalCreation(false);
        setAuthMode('external_only');
        saveWalletModePref('external');
        bindExternalProviderListeners(targetProvider);
        return checksumAddr;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Error conectando la billetera Web3.';
        setWalletError(message);
        throw new Error(message);
      } finally {
        setConnecting(false);
      }
    },
    [discoveredWallets, bindExternalProviderListeners]
  );

  // Connect MetaMask/external wallet as login identity ONLY, then authenticate into user's own Internal Wallet
  const connectExternalForInternalWallet = useCallback(
    async (wallet?: DiscoveredWallet): Promise<InternalWalletProfile> => {
      setWalletError(null);
      setConnecting(true);
      try {
        let targetProvider = wallet?.provider || activeExternalProviderRef.current || discoveredWallets[0]?.provider || window.ethereum;
        if (!targetProvider) {
          throw new Error(
            'No se detectó ninguna billetera Web3 externa (MetaMask, Rabby o Coinbase Wallet) en este navegador.'
          );
        }

        const accounts = (await targetProvider.request({
          method: 'eth_requestAccounts',
        })) as string[];
        if (!accounts || accounts.length === 0) {
          throw new Error('No se autorizó ninguna cuenta desde tu billetera externa.');
        }
        const extAddr = ethers.getAddress(accounts[0]);
        const chainHex = (await targetProvider.request({ method: 'eth_chainId' })) as string;
        const extChain = parseInt(chainHex, 16);

        activeExternalProviderRef.current = targetProvider;
        setExternalAddress(extAddr);
        setExternalChainId(extChain);
        setExternalWalletName(
          wallet?.name ||
            externalWalletName ||
            (targetProvider.isMetaMask ? 'MetaMask' : 'Billetera Web3')
        );
        bindExternalProviderListeners(targetProvider);

        // Step 1: Request single-use SIWE challenge from server
        const challenge = await encryptedPost<{
          ok: boolean;
          externalAddress: string;
          nonce: string;
          message: string;
        }>('/api/internal-wallet/wallet-challenge', { externalAddress: extAddr });

        // Step 2: Sign login challenge with external wallet (MetaMask is used ONLY for login)
        const signature = (await targetProvider.request({
          method: 'personal_sign',
          params: [challenge.message, extAddr],
        })) as string;

        if (!signature) {
          throw new Error('Se canceló la firma de inicio de sesión en tu billetera externa.');
        }

        // Step 3: Verify signature on server & check if this user already has an internal address
        const authRes = await encryptedPost<{
          ok: boolean;
          token: string;
          profile: InternalWalletProfile;
        }>('/api/internal-wallet/wallet-auth', {
          externalAddress: extAddr,
          signature,
          nonce: challenge.nonce,
        });

        internalTokenRef.current = authRes.token;
        setInternalProfile(authRes.profile);
        if (internalChainIdRef.current === null) {
          const initChain =
            networks.some((n) => n.chainId === extChain && n.active)
              ? extChain
              : defaultEvmChainId;
          setInternalChainId(initChain);
          internalChainIdRef.current = initChain;
        }

        if (authRes.profile.hasInternalWallet && authRes.profile.internalAddress) {
          setNeedsInternalCreation(false);
          setSavedBrowserProfile(authRes.profile);
          setAuthMode('external_with_internal');
          saveWalletModePref('external_with_internal');
        } else {
          // New user: must explicitly create their brand-new unique internal address
          setNeedsInternalCreation(true);
          setAuthMode('external_only');
        }

        return authRes.profile;
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'No se pudo autenticar tu Wallet Interna con tu billetera externa.';
        setWalletError(message);
        throw new Error(message);
      } finally {
        setConnecting(false);
      }
    },
    [discoveredWallets, externalWalletName, bindExternalProviderListeners, networks, defaultEvmChainId]
  );

  // Create brand-new unique internal address for an authenticated external-wallet user
  const createInternalWalletForExternal = useCallback(async (): Promise<InternalWalletProfile> => {
    setWalletError(null);
    setConnecting(true);
    try {
      const token = internalTokenRef.current;
      if (!token) {
        throw new Error('Primero verifica tu inicio de sesión con tu billetera externa.');
      }
      const res = await encryptedPost<{
        ok: boolean;
        token: string;
        profile: InternalWalletProfile;
      }>(
        '/api/internal-wallet/create',
        {},
        { Authorization: `Bearer ${token}` }
      );
      internalTokenRef.current = res.token;
      internalAddressRef.current = res.profile.internalAddress;
      setInternalProfile(res.profile);
      setSavedBrowserProfile(res.profile);
      setNeedsInternalCreation(false);
      if (internalChainIdRef.current === null) {
        setInternalChainId(defaultEvmChainId);
        internalChainIdRef.current = defaultEvmChainId;
      }
      setAuthMode('external_with_internal');
      saveWalletModePref('external_with_internal');
      return res.profile;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'No se pudo crear tu dirección de Wallet Interna.';
      setWalletError(message);
      throw new Error(message);
    } finally {
      setConnecting(false);
    }
  }, [defaultEvmChainId]);

  // Create a brand-new passwordless Internal Wallet (no username/password — wallet itself IS the user)
  const createDirectInternalWallet = useCallback(async (): Promise<InternalWalletProfile> => {
    setWalletError(null);
    setConnecting(true);
    try {
      const res = await encryptedPost<{
        ok: boolean;
        token: string;
        profile: InternalWalletProfile;
      }>('/api/internal-wallet/create-direct', {});

      externalCleanupRef.current?.();
      activeExternalProviderRef.current = null;
      setExternalAddress(null);
      setExternalChainId(null);
      setExternalWalletName('');

      internalTokenRef.current = res.token;
      internalAddressRef.current = res.profile.internalAddress;
      setInternalProfile(res.profile);
      setSavedBrowserProfile(res.profile);
      setNeedsInternalCreation(false);
      if (internalChainIdRef.current === null) {
        setInternalChainId(defaultEvmChainId);
        internalChainIdRef.current = defaultEvmChainId;
      }
      setAuthMode('internal_only');
      saveWalletModePref('internal');
      return res.profile;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'No se pudo crear tu billetera interna.';
      setWalletError(message);
      throw new Error(message);
    } finally {
      setConnecting(false);
    }
  }, [defaultEvmChainId]);

  // 1-click resume of this browser's saved Internal Wallet from HttpOnly session cookie
  const resumeSavedInternalWallet = useCallback(async (): Promise<InternalWalletProfile> => {
    setWalletError(null);
    setConnecting(true);
    try {
      const res = await fetch('/api/internal-wallet/session', {
        method: 'GET',
        credentials: 'include',
        headers: { 'X-Requested-With': 'BlessBridgeClient' },
      });
      const data = (await res.json()) as {
        active?: boolean;
        token?: string;
        profile?: InternalWalletProfile;
        error?: string;
      };
      if (!res.ok || !data.active || !data.token || !data.profile) {
        throw new Error(
          data.error || 'No se encontró una billetera interna guardada en este navegador.'
        );
      }

      externalCleanupRef.current?.();
      activeExternalProviderRef.current = null;
      setExternalAddress(null);
      setExternalChainId(null);
      setExternalWalletName('');

      internalTokenRef.current = data.token;
      internalAddressRef.current = data.profile.internalAddress;
      setInternalProfile(data.profile);
      setSavedBrowserProfile(data.profile);
      setNeedsInternalCreation(false);
      if (internalChainIdRef.current === null) {
        setInternalChainId(defaultEvmChainId);
        internalChainIdRef.current = defaultEvmChainId;
      }
      setAuthMode('internal_only');
      saveWalletModePref('internal');
      return data.profile;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'No se pudo abrir tu billetera interna guardada.';
      setWalletError(message);
      throw new Error(message);
    } finally {
      setConnecting(false);
    }
  }, [defaultEvmChainId]);

  // Access or restore an existing Internal Wallet directly via its private key (wallet itself IS the user)
  const importInternalWalletByKey = useCallback(
    async (privateKey: string): Promise<InternalWalletProfile> => {
      setWalletError(null);
      setConnecting(true);
      try {
        const res = await encryptedPost<{
          ok: boolean;
          token: string;
          profile: InternalWalletProfile;
        }>('/api/internal-wallet/import-key', { privateKey });

        externalCleanupRef.current?.();
        activeExternalProviderRef.current = null;
        setExternalAddress(null);
        setExternalChainId(null);
        setExternalWalletName('');

        internalTokenRef.current = res.token;
        internalAddressRef.current = res.profile.internalAddress;
        setInternalProfile(res.profile);
        setSavedBrowserProfile(res.profile);
        setNeedsInternalCreation(false);
        if (internalChainIdRef.current === null) {
          setInternalChainId(defaultEvmChainId);
          internalChainIdRef.current = defaultEvmChainId;
        }
        setAuthMode('internal_only');
        saveWalletModePref('internal');
        return res.profile;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Clave privada inválida.';
        setWalletError(message);
        throw new Error(message);
      } finally {
        setConnecting(false);
      }
    },
    [defaultEvmChainId]
  );

  // Toggle between MetaMask transactions and Internal Wallet transactions when logged in with MetaMask
  const setUseInternalWalletForExternal = useCallback(
    async (useInternal: boolean) => {
      setWalletError(null);
      if (!externalAddress) return;
      if (!useInternal) {
        setNeedsInternalCreation(false);
        setAuthMode('external_only');
        saveWalletModePref('external');
        return;
      }
      // If we already have an authenticated internal wallet for this externalAddress, switch immediately
      if (
        internalTokenRef.current &&
        internalProfile?.ownerType === 'external_wallet' &&
        internalProfile.externalAddress?.toLowerCase() === externalAddress.toLowerCase()
      ) {
        if (internalProfile.hasInternalWallet && internalProfile.internalAddress) {
          setNeedsInternalCreation(false);
          setAuthMode('external_with_internal');
          saveWalletModePref('external_with_internal');
        } else {
          setNeedsInternalCreation(true);
        }
        return;
      }
      // Otherwise authenticate once via MetaMask signature
      await connectExternalForInternalWallet();
    },
    [externalAddress, internalProfile, connectExternalForInternalWallet]
  );

  // Owner-only private key reveal (fetched strictly on demand, never stored in hook state)
  const revealInternalPrivateKey = useCallback(
    async (confirmPassword?: string): Promise<{ address: string; privateKey: string }> => {
      const token = internalTokenRef.current;
      if (!token) {
        throw new Error('Debes iniciar sesión en tu Wallet Interna para ver tu clave privada.');
      }
      const res = await encryptedPost<{
        ok: boolean;
        address: string;
        privateKey: string;
      }>(
        '/api/internal-wallet/reveal-key',
        confirmPassword ? { password: confirmPassword } : {},
        { Authorization: `Bearer ${token}` }
      );
      return { address: res.address, privateKey: res.privateKey };
    },
    []
  );

  // Fetch authenticated owner's native coin & ONLY owned ERC-20 tokens (> 0) for a selected chain
  const fetchInternalWalletPortfolio = useCallback(
    async (
      targetChainId: number,
      customTokenAddresses?: string[]
    ): Promise<InternalWalletPortfolio> => {
      const token = internalTokenRef.current;
      if (!token || !internalAddressRef.current) {
        throw new Error('Debes iniciar sesión en tu Wallet Interna para ver tus activos.');
      }
      const res = await encryptedPost<InternalWalletPortfolio & { ok: boolean }>(
        '/api/internal-wallet/portfolio',
        {
          chainId: targetChainId,
          customTokenAddresses:
            customTokenAddresses && customTokenAddresses.length > 0
              ? customTokenAddresses
              : undefined,
        },
        { Authorization: `Bearer ${token}` }
      );
      return res;
    },
    []
  );

  // Rotate / replace the authenticated user's internal wallet with a brand-new unique address
  const rotateInternalWallet = useCallback(
    async (
      acknowledgedResponsibility: boolean,
      confirmPassword?: string
    ): Promise<{ profile: InternalWalletProfile; previousAddress: string }> => {
      const token = internalTokenRef.current;
      if (!token || !internalAddressRef.current) {
        throw new Error('Debes iniciar sesión en tu Wallet Interna para cambiar de billetera.');
      }
      const res = await encryptedPost<{
        ok: boolean;
        token: string;
        profile: InternalWalletProfile;
        previousAddress: string;
      }>(
        '/api/internal-wallet/rotate',
        {
          acknowledgedResponsibility,
          password: confirmPassword || undefined,
        },
        { Authorization: `Bearer ${token}` }
      );
      internalTokenRef.current = res.token;
      internalAddressRef.current = res.profile.internalAddress;
      setInternalProfile(res.profile);
      setSavedBrowserProfile(res.profile);
      setBalances([]);
      setLedger([]);
      return {
        profile: res.profile,
        previousAddress: res.previousAddress,
      };
    },
    []
  );

  const selectInternalChain = useCallback((nextChainId: number) => {
    setInternalChainId(nextChainId);
    internalChainIdRef.current = nextChainId;
  }, []);

  const disconnectWallet = useCallback(() => {
    externalCleanupRef.current?.();
    externalCleanupRef.current = null;
    activeExternalProviderRef.current = null;
    internalTokenRef.current = null;
    internalAddressRef.current = null;
    setExternalAddress(null);
    setExternalChainId(null);
    setExternalWalletName('');
    setInternalProfile(null);
    setNeedsInternalCreation(false);
    setAuthMode('none');
    saveWalletModePref('none');
    setBalances([]);
    setLedger([]);
    setWalletError(null);
  }, []);

  // Build in-memory EIP-1193 provider backed by authenticated /api/internal-wallet/rpc
  const createInternalEip1193Provider = useCallback((): Eip1193Provider => {
    return {
      request: async ({ method, params }) => {
        const token = internalTokenRef.current;
        const currentAddr = internalAddressRef.current;
        if (!token || !currentAddr) {
          throw new Error('Tu sesión de Wallet Interna expiró. Vuelve a iniciar sesión.');
        }

        if (method === 'eth_accounts' || method === 'eth_requestAccounts') {
          return [currentAddr];
        }
        if (method === 'eth_chainId') {
          const cid = internalChainIdRef.current ?? defaultEvmChainId;
          return `0x${cid.toString(16)}`;
        }
        if (method === 'net_version') {
          return String(internalChainIdRef.current ?? defaultEvmChainId);
        }
        if (method === 'wallet_switchEthereumChain') {
          const paramArr = Array.isArray(params) ? params : [];
          const hex = (paramArr[0] as { chainId?: string } | undefined)?.chainId;
          if (hex) {
            const parsed = parseInt(hex, 16);
            if (!Number.isNaN(parsed)) {
              setInternalChainId(parsed);
              internalChainIdRef.current = parsed;
            }
          }
          return null;
        }
        if (method === 'wallet_addEthereumChain') {
          const paramArr = Array.isArray(params) ? params : [];
          const hex = (paramArr[0] as { chainId?: string } | undefined)?.chainId;
          if (hex) {
            const parsed = parseInt(hex, 16);
            if (!Number.isNaN(parsed)) {
              setInternalChainId(parsed);
              internalChainIdRef.current = parsed;
            }
          }
          return null;
        }
        if (method === 'wallet_watchAsset') {
          return true;
        }

        const activeCid = internalChainIdRef.current ?? defaultEvmChainId;
        const rpcRes = await encryptedPost<{ ok: boolean; result: unknown }>(
          '/api/internal-wallet/rpc',
          {
            chainId: activeCid,
            method,
            params: Array.isArray(params) ? params : params !== undefined ? [params] : [],
          },
          { Authorization: `Bearer ${token}` }
        );
        return rpcRes.result;
      },
    };
  }, [defaultEvmChainId]);

  const getBrowserProviderAndSigner = useCallback(async () => {
    // When using Internal Wallet (standalone OR MetaMask-login hybrid mode), ALL transactions sign via Internal Wallet!
    if (
      authModeRef.current === 'internal_only' ||
      authModeRef.current === 'external_with_internal'
    ) {
      if (!internalTokenRef.current || !internalAddressRef.current) {
        throw new Error('Activa o crea tu dirección de Wallet Interna antes de operar.');
      }
      const internalProvider = createInternalEip1193Provider();
      const browserProvider = new ethers.BrowserProvider(
        internalProvider as unknown as ethers.Eip1193Provider
      );
      const signer = await browserProvider.getSigner(internalAddressRef.current);
      return { browserProvider, signer };
    }

    const rawProvider = activeExternalProviderRef.current || window.ethereum;
    if (!rawProvider) {
      throw new Error('Conecta tu billetera Web3 o Wallet Interna antes de ejecutar transacciones.');
    }
    const browserProvider = new ethers.BrowserProvider(
      rawProvider as unknown as ethers.Eip1193Provider
    );
    const signer = await browserProvider.getSigner();
    return { browserProvider, signer };
  }, [createInternalEip1193Provider]);

  const switchOrAddNetwork = useCallback(async (network: EvmNetwork) => {
    // Internal Wallet switches network seamlessly in memory (zero MetaMask popup!)
    if (
      authModeRef.current === 'internal_only' ||
      authModeRef.current === 'external_with_internal'
    ) {
      setInternalChainId(network.chainId);
      internalChainIdRef.current = network.chainId;
      return;
    }

    const rawProvider = activeExternalProviderRef.current || window.ethereum;
    if (!rawProvider) {
      throw new Error('Conecta tu billetera Web3 para cambiar de red.');
    }
    const hexChainId = `0x${network.chainId.toString(16)}`;
    try {
      await rawProvider.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: hexChainId }],
      });
      setExternalChainId(network.chainId);
    } catch (switchErr: unknown) {
      const code = (switchErr as { code?: number })?.code;
      if (code === 4902) {
        await rawProvider.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: hexChainId,
              chainName: network.name,
              nativeCurrency: network.nativeCurrency,
              rpcUrls: [network.rpcUrl],
              blockExplorerUrls: network.explorerUrl ? [network.explorerUrl] : undefined,
            },
          ],
        });
        setExternalChainId(network.chainId);
      } else {
        throw switchErr;
      }
    }
  }, []);

  const watchAssetInWallet = useCallback(
    async (token: { address: string; symbol: string; decimals: number; image?: string }) => {
      if (
        authModeRef.current === 'internal_only' ||
        authModeRef.current === 'external_with_internal'
      ) {
        // Internal wallet automatically tracks on-chain balances by address without popup
        return true;
      }
      const rawProvider = activeExternalProviderRef.current || window.ethereum;
      if (!rawProvider) return false;
      try {
        const options: Record<string, unknown> = {
          address: token.address,
          symbol: token.symbol.slice(0, 11),
          decimals: token.decimals,
        };
        if (token.image && token.image.trim()) {
          options.image = token.image.trim();
        }
        const res = await rawProvider.request({
          method: 'wallet_watchAsset',
          params: {
            type: 'ERC20',
            options,
          },
        });
        return Boolean(res);
      } catch {
        return false;
      }
    },
    []
  );

  return {
    discoveredWallets,
    address,
    chainId,
    walletName,
    authMode,
    usingInternalWallet,
    externalAddress,
    externalWalletName,
    internalProfile,
    savedBrowserProfile,
    needsInternalCreation,
    connecting,
    walletError,
    balances,
    loadingBalances,
    ledger,
    connectWallet,
    connectExternalForInternalWallet,
    createInternalWalletForExternal,
    createDirectInternalWallet,
    resumeSavedInternalWallet,
    importInternalWalletByKey,
    setUseInternalWalletForExternal,
    revealInternalPrivateKey,
    fetchInternalWalletPortfolio,
    rotateInternalWallet,
    selectInternalChain,
    disconnectWallet,
    refreshBalances,
    refreshLedger,
    getBrowserProviderAndSigner,
    switchOrAddNetwork,
    watchAssetInWallet,
  };
}
