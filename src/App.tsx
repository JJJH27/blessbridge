/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CandlestickChart,
  Coins,
  FileCode2,
  Languages,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import type { EvmNetwork } from './types/blockchain';
import { useWeb3 } from './hooks/useWeb3';
import { getEncryptedSession } from './lib/cryptoClient';
import { useLanguage } from './lib/i18n';
import { BridgePanel } from './components/BridgePanel';
import { ExchangePanel } from './components/ExchangePanel';
import { TokenCreatorPanel } from './components/TokenCreatorPanel';
import { ContractDeployerPanel } from './components/ContractDeployerPanel';
import { SecurityAuditPanel } from './components/SecurityAuditPanel';
import { AdminPanel } from './components/AdminPanel';
import { WalletModal } from './components/WalletModal';
import { InternalWalletPanel } from './components/InternalWalletPanel';

type ActiveSection = 'bridge' | 'exchange' | 'wallet' | 'erc20' | 'contracts' | 'audit';

const NAV_ITEMS: Array<{
  id: ActiveSection;
  label: string;
  mobileLabel: string;
  Icon: typeof ArrowLeftRight;
}> = [
  { id: 'bridge', label: 'Puente', mobileLabel: 'Puente', Icon: ArrowLeftRight },
  { id: 'exchange', label: 'Exchange', mobileLabel: 'Exchange', Icon: CandlestickChart },
  { id: 'wallet', label: 'Wallet Interna', mobileLabel: 'Wallet', Icon: Wallet },
  { id: 'erc20', label: 'Token ERC-20', mobileLabel: 'ERC-20', Icon: Coins },
  { id: 'contracts', label: 'Contratos', mobileLabel: 'Contratos', Icon: FileCode2 },
  { id: 'audit', label: 'Auditoría', mobileLabel: 'Auditoría', Icon: ShieldCheck },
];

function checkIsAdminPathname(): boolean {
  if (typeof window === 'undefined') return false;
  const clean = window.location.pathname.replace(/\/+$/, '').toLowerCase();
  return clean === '/admin';
}

export default function App() {
  const { lang, setLang } = useLanguage();
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(checkIsAdminPathname);
  const [activeSection, setActiveSection] = useState<ActiveSection>('bridge');
  const [networks, setNetworks] = useState<EvmNetwork[]>([]);
  const [loadingNetworks, setLoadingNetworks] = useState(true);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [exchangeTargetPair, setExchangeTargetPair] = useState<{
    chainId: number;
    pairId: string;
    nonce: number;
  } | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setIsAdminRoute(checkIsAdminPathname());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigatePublic = useCallback((section: ActiveSection) => {
    if (isAdminRoute) {
      window.history.pushState({}, '', '/');
      setIsAdminRoute(false);
    }
    setActiveSection(section);
  }, [isAdminRoute]);

  const handleNavigateToExchangePair = useCallback(
    (chainId: number, pairId: string) => {
      setExchangeTargetPair({ chainId, pairId, nonce: Date.now() });
      navigatePublic('exchange');
    },
    [navigatePublic]
  );

  const fetchNetworks = useCallback(async () => {
    try {
      const res = await fetch('/api/networks');
      if (res.ok) {
        const data = (await res.json()) as { networks: EvmNetwork[] };
        setNetworks(data.networks || []);
      }
    } finally {
      setLoadingNetworks(false);
    }
  }, []);

  useEffect(() => {
    fetchNetworks();
    getEncryptedSession().catch(() => {});
  }, [fetchNetworks]);

  const bridgeNetworks = useMemo(
    () => networks.filter((n) => n.active && n.showInBridge !== false),
    [networks]
  );

  const evmOnlyNetworks = useMemo(
    () => networks.filter((n) => n.chainType !== 'solana' && n.chainId !== 101),
    [networks]
  );

  const web3 = useWeb3(evmOnlyNetworks);

  const shortAddress = web3.address
    ? `${web3.address.slice(0, 6)}...${web3.address.slice(-4)}`
    : null;

  return (
    <div className="min-h-screen w-full overflow-x-hidden flex flex-col bg-[#FAF8F5] text-[#2C1B12]">
      {/* Strict 3-Zone Top Bar Contract — Responsive across mobile, tablet, laptop & desktop */}
      <header className="sticky top-0 z-30 bg-[#FFFFFF]/95 backdrop-blur-xs border-b border-[#E5D9CA]">
        <div className="mx-auto w-full max-w-[1360px] px-3 sm:px-5 lg:px-6 h-16 flex items-center justify-between gap-2 sm:gap-3 lg:gap-4">
          {/* Zone 1: Brand Logo + Wordmark */}
          <button
            type="button"
            onClick={() => navigatePublic('bridge')}
            data-no-translate="true"
            className="flex items-center gap-2 sm:gap-2.5 min-w-0 shrink hover:text-[#6B4226] transition-colors text-left"
          >
            <img
              src="/assets/aistudio/Blessing_dac411fc.png"
              alt="Bless Bridge and Exchange Web3"
              referrerPolicy="no-referrer"
              className="h-8 w-8 sm:h-9 sm:w-9 rounded-lg object-contain shrink-0"
            />
            <span className="font-display text-xs sm:text-sm xl:text-base font-extrabold tracking-tight text-[#2C1B12] truncate sm:whitespace-nowrap">
              Bless Bridge and Exchange Web3
            </span>
          </button>

          {/* Zone 2: Desktop/Laptop single-line navigation links with representative icons */}
          <nav
            aria-label="Navegación principal"
            className="hidden lg:flex items-center gap-3 xl:gap-5 text-[13px] xl:text-[14px] font-semibold shrink-0"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.Icon;
              const isActive = !isAdminRoute && activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigatePublic(item.id)}
                  className={`flex items-center gap-1.5 py-5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'border-[#6B4226] text-[#2C1B12]'
                      : 'border-transparent text-[#6E5849] hover:text-[#2C1B12] hover:border-[#D6C6B3]'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive ? 'text-[#6B4226]' : 'text-[#8C7666]'
                    }`}
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Language Switcher (ES/EN) + Connect Wallet */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <div
              role="group"
              aria-label={lang === 'en' ? 'Language selector' : 'Selector de idioma'}
              data-no-translate="true"
              className="flex items-center rounded-xl border border-[#D8C9B6] bg-[#FAF6F0] p-0.5 text-[11px] sm:text-xs font-bold"
            >
              <Languages className="h-3.5 w-3.5 text-[#6E5849] ml-1.5 mr-1 hidden sm:block" />
              <button
                type="button"
                onClick={() => setLang('es')}
                className={`px-1.5 sm:px-2 py-1 rounded-lg transition-colors ${
                  lang === 'es'
                    ? 'bg-[#6B4226] text-white'
                    : 'text-[#6E5849] hover:text-[#2C1B12]'
                }`}
              >
                ES
              </button>
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`px-1.5 sm:px-2 py-1 rounded-lg transition-colors ${
                  lang === 'en'
                    ? 'bg-[#6B4226] text-white'
                    : 'text-[#6E5849] hover:text-[#2C1B12]'
                }`}
              >
                EN
              </button>
            </div>

            <button
              type="button"
              onClick={() => setWalletModalOpen(true)}
              className="btn-25d-primary flex items-center gap-1.5 sm:gap-2 rounded-xl px-2.5 sm:px-3.5 py-2 text-xs sm:text-sm font-bold whitespace-nowrap shrink-0"
            >
              <Wallet className="h-4 w-4 shrink-0" />
              {shortAddress ? (
                <span className="flex items-center gap-1.5">
                  {web3.usingInternalWallet && (
                    <span className="hidden sm:inline text-[10px] uppercase tracking-wider bg-white/20 px-1.5 py-0.5 rounded-md">
                      Interna
                    </span>
                  )}
                  <span className="font-mono tabular-nums">{shortAddress}</span>
                </span>
              ) : (
                <>
                  <span className="hidden sm:inline">Conectar Wallet</span>
                  <span className="sm:hidden">Wallet</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 mx-auto w-full max-w-[1360px] px-3 sm:px-5 lg:px-6 py-5 sm:py-8 pb-24 lg:pb-12">
        {isAdminRoute ? (
          <AdminPanel
            onNetworksMutated={fetchNetworks}
            address={web3.address}
            walletChainId={web3.chainId}
            balances={web3.balances}
            onOpenWalletModal={() => setWalletModalOpen(true)}
            onRefreshBalances={() => web3.refreshBalances()}
            onRefreshLedger={() => web3.refreshLedger()}
            getBrowserProviderAndSigner={web3.getBrowserProviderAndSigner}
            switchOrAddNetwork={web3.switchOrAddNetwork}
            watchAssetInWallet={web3.watchAssetInWallet}
          />
        ) : loadingNetworks ? (
          <div className="surface-25d rounded-2xl p-8 text-center text-[#6E5849]">
            Cargando redes configuradas...
          </div>
        ) : (
          <>
            {activeSection === 'bridge' && (
              <BridgePanel
                networks={bridgeNetworks}
                address={web3.address}
                walletChainId={web3.chainId}
                balances={web3.balances}
                loadingBalances={web3.loadingBalances}
                onOpenWalletModal={() => setWalletModalOpen(true)}
                onRefreshBalances={() => web3.refreshBalances()}
                onRefreshLedger={() => web3.refreshLedger()}
                getBrowserProviderAndSigner={web3.getBrowserProviderAndSigner}
                switchOrAddNetwork={web3.switchOrAddNetwork}
                watchAssetInWallet={web3.watchAssetInWallet}
              />
            )}

            {activeSection === 'exchange' && (
              <ExchangePanel
                networks={networks}
                address={web3.address}
                walletChainId={web3.chainId}
                balances={web3.balances}
                onOpenWalletModal={() => setWalletModalOpen(true)}
                onRefreshBalances={() => web3.refreshBalances()}
                onRefreshLedger={() => web3.refreshLedger()}
                getBrowserProviderAndSigner={web3.getBrowserProviderAndSigner}
                switchOrAddNetwork={web3.switchOrAddNetwork}
                targetPairSelection={exchangeTargetPair}
              />
            )}

            {activeSection === 'wallet' && (
              <InternalWalletPanel
                networks={evmOnlyNetworks}
                address={web3.address}
                chainId={web3.chainId}
                authMode={web3.authMode}
                usingInternalWallet={web3.usingInternalWallet}
                externalAddress={web3.externalAddress}
                externalWalletName={web3.externalWalletName}
                internalProfile={web3.internalProfile}
                savedBrowserProfile={web3.savedBrowserProfile}
                needsInternalCreation={web3.needsInternalCreation}
                connecting={web3.connecting}
                balances={web3.balances}
                onOpenWalletModal={() => setWalletModalOpen(true)}
                onCreateDirectInternal={web3.createDirectInternalWallet}
                onResumeSavedInternal={web3.resumeSavedInternalWallet}
                onSetUseInternalForExternal={web3.setUseInternalWalletForExternal}
                onCreateInternalForExternal={web3.createInternalWalletForExternal}
                onSelectInternalChain={web3.selectInternalChain}
                onFetchPortfolio={web3.fetchInternalWalletPortfolio}
                onRevealPrivateKey={web3.revealInternalPrivateKey}
                onRotateWallet={web3.rotateInternalWallet}
                onRefreshBalances={() => web3.refreshBalances()}
                onRefreshLedger={() => web3.refreshLedger()}
                getBrowserProviderAndSigner={web3.getBrowserProviderAndSigner}
                switchOrAddNetwork={web3.switchOrAddNetwork}
              />
            )}

            {activeSection === 'erc20' && (
              <TokenCreatorPanel
                networks={networks.filter((n) => n.active)}
                address={web3.address}
                walletChainId={web3.chainId}
                onOpenWalletModal={() => setWalletModalOpen(true)}
                onRefreshLedger={() => web3.refreshLedger()}
                getBrowserProviderAndSigner={web3.getBrowserProviderAndSigner}
                switchOrAddNetwork={web3.switchOrAddNetwork}
                watchAssetInWallet={web3.watchAssetInWallet}
                onNavigateToExchangePair={handleNavigateToExchangePair}
              />
            )}

            {activeSection === 'contracts' && (
              <ContractDeployerPanel
                networks={networks.filter((n) => n.active)}
                address={web3.address}
                walletChainId={web3.chainId}
                onOpenWalletModal={() => setWalletModalOpen(true)}
                onRefreshLedger={() => web3.refreshLedger()}
                getBrowserProviderAndSigner={web3.getBrowserProviderAndSigner}
                switchOrAddNetwork={web3.switchOrAddNetwork}
              />
            )}

            {activeSection === 'audit' && (
              <SecurityAuditPanel
                networks={evmOnlyNetworks}
                address={web3.address}
                balances={web3.balances}
                loadingBalances={web3.loadingBalances}
                ledger={web3.ledger}
                onRefreshBalances={() => web3.refreshBalances()}
                onOpenWalletModal={() => setWalletModalOpen(true)}
              />
            )}
          </>
        )}
      </main>

      {/* Quiet Editorial Footer (Desktop & Laptop) */}
      <footer className="hidden lg:block border-t border-[#E8DFD3] bg-[#FFFFFF]">
        <div className="mx-auto max-w-[1360px] px-6 py-5 flex items-center justify-between gap-4 text-sm text-[#6E5849]">
          <span>Bless Bridge and Exchange Web3 · Infraestructura EVM Descentralizada</span>
          <span>Cifrado AES-256-GCM · Compilador Solidity Oficial · Custodia No-Custodial</span>
        </div>
      </footer>

      {/* Mobile & Tablet Bottom Navigation Bar (compact <= 60px height, >= 46px touch targets) */}
      <nav
        aria-label="Navegación móvil y tablet"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#FFFFFF]/95 backdrop-blur-xs border-t border-[#E5D9CA] px-1.5 sm:px-3 py-1.5"
      >
        <div className="mx-auto max-w-2xl grid grid-cols-6 gap-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.Icon;
            const isActive = !isAdminRoute && activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigatePublic(item.id)}
                className={`min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[10px] sm:text-xs font-semibold transition-colors ${
                  isActive ? 'bg-[#F2ECE4] text-[#6B4226]' : 'text-[#6E5849]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate max-w-full">{item.mobileLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Web3 Wallet Modal */}
      <WalletModal
        open={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
        discoveredWallets={web3.discoveredWallets}
        networks={evmOnlyNetworks}
        address={web3.address}
        walletName={web3.walletName}
        chainId={web3.chainId}
        authMode={web3.authMode}
        usingInternalWallet={web3.usingInternalWallet}
        externalAddress={web3.externalAddress}
        externalWalletName={web3.externalWalletName}
        internalProfile={web3.internalProfile}
        savedBrowserProfile={web3.savedBrowserProfile}
        needsInternalCreation={web3.needsInternalCreation}
        connecting={web3.connecting}
        error={web3.walletError}
        onConnect={web3.connectWallet}
        onConnectExternalForInternal={web3.connectExternalForInternalWallet}
        onCreateInternalForExternal={web3.createInternalWalletForExternal}
        onCreateDirectInternal={web3.createDirectInternalWallet}
        onResumeSavedInternal={web3.resumeSavedInternalWallet}
        onImportInternalByKey={web3.importInternalWalletByKey}
        onSetUseInternalForExternal={web3.setUseInternalWalletForExternal}
        onRevealInternalPrivateKey={web3.revealInternalPrivateKey}
        onSelectInternalChain={web3.selectInternalChain}
        onDisconnect={web3.disconnectWallet}
        onRefreshBalances={() => web3.refreshBalances()}
      />
    </div>
  );
}
