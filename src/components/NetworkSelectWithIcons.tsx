import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { EvmNetwork } from '../types/blockchain';
import { getEffectiveChainLogo, resolveMediaUri } from '../lib/chainLogos';

export function NetworkIconAvatar({
  network,
  size = 'sm',
}: {
  network?: EvmNetwork | null;
  size?: 'xs' | 'sm' | 'md';
}) {
  const customResolved = resolveMediaUri(network?.logoUri);
  const builtInIcon = network
    ? getEffectiveChainLogo({
        chainId: network.chainId,
        nativeCurrency: network.nativeCurrency,
      })
    : '';
  const [customFailed, setCustomFailed] = useState(false);

  useEffect(() => {
    setCustomFailed(false);
  }, [customResolved]);

  const effectiveSrc = customResolved && !customFailed ? customResolved : builtInIcon;
  const dims =
    size === 'xs'
      ? 'h-5 w-5 text-[9px]'
      : size === 'sm'
        ? 'h-6 w-6 text-[10px]'
        : 'h-7 w-7 text-xs';

  if (effectiveSrc) {
    return (
      <img
        src={effectiveSrc}
        alt={network?.name || 'Red Blockchain'}
        referrerPolicy="no-referrer"
        onError={() => {
          if (customResolved && !customFailed) setCustomFailed(true);
        }}
        className={`${dims} rounded-full object-cover border border-[#DFD3C3] bg-white shrink-0`}
      />
    );
  }

  return (
    <span
      className={`${dims} rounded-full bg-[#EFE5D8] border border-[#D8C6B0] text-[#6B4226] font-bold flex items-center justify-center shrink-0 uppercase`}
    >
      {(network?.nativeCurrency.symbol || network?.shortName || 'NET').slice(0, 3)}
    </span>
  );
}

interface NetworkSelectWithIconsProps {
  id: string;
  ariaLabel?: string;
  prefixLabel?: string;
  networks: EvmNetwork[];
  selectedNetwork: EvmNetwork | null;
  onSelect: (networkId: string) => void;
  showChainId?: boolean;
  fullWidth?: boolean;
}

export function NetworkSelectWithIcons({
  id,
  ariaLabel = 'Seleccionar red',
  prefixLabel,
  networks,
  selectedNetwork,
  onSelect,
  showChainId = false,
  fullWidth = false,
}: NetworkSelectWithIconsProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  return (
    <div ref={containerRef} className={`relative ${fullWidth ? 'w-full' : 'min-w-[235px]'}`}>
      <button
        id={id}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="input-25d w-full rounded-xl px-3.5 py-2.5 text-sm font-semibold flex items-center justify-between gap-2.5 text-left"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <NetworkIconAvatar network={selectedNetwork} size="sm" />
          <span className="truncate text-[#2C1B12]">
            {prefixLabel ? (
              <span className="text-[#6E5849] font-medium mr-1">{prefixLabel}</span>
            ) : null}
            {selectedNetwork ? selectedNetwork.name : 'Seleccionar red'}
            {showChainId && selectedNetwork
              ? selectedNetwork.chainType === 'solana' || selectedNetwork.chainId === 101
                ? ' (Solana)'
                : ` (ID ${selectedNetwork.chainId})`
              : ''}
          </span>
        </span>
        <ChevronDown
          className={`h-4 w-4 text-[#6B4226] shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute right-0 left-0 z-40 mt-2 rounded-2xl border border-[#DFD3C3] bg-white shadow-[0_14px_32px_rgba(44,27,18,0.16)] p-1.5 max-h-72 overflow-y-auto space-y-1"
        >
          {networks.map((net) => {
            const isSelected = selectedNetwork?.id === net.id;
            const isSol = net.chainType === 'solana' || net.chainId === 101;
            return (
              <button
                key={net.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onSelect(net.id);
                  setOpen(false);
                }}
                className={`w-full rounded-xl px-3 py-2.5 flex items-center justify-between gap-2.5 text-left transition-colors ${
                  isSelected
                    ? 'bg-[#F6EFE6] text-[#2C1B12] font-bold'
                    : 'hover:bg-[#FAF6F0] text-[#2C1B12]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <NetworkIconAvatar network={net} size="sm" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold truncate">{net.name}</span>
                    <span className="block text-[11px] font-mono text-[#6E5849] truncate">
                      {net.nativeCurrency.symbol} · {isSol ? 'Solana SPL' : `Chain ID ${net.chainId}`}
                    </span>
                  </span>
                </span>
                {isSelected && <Check className="h-4 w-4 text-[#6B4226] shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
