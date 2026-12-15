import React, { useMemo, useRef, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, CandlestickChart, Layers } from 'lucide-react';
import type { ExchangeOnChainTrade, ExchangeTimeframe } from '../types/blockchain';

interface ExchangeCandlestickChartProps {
  trades: ExchangeOnChainTrade[];
  baseSymbol: string;
  quoteSymbol: string;
  bestBid: number | null;
  bestAsk: number | null;
  lastTradePrice: number | null;
  timeframe: ExchangeTimeframe;
  onTimeframeChange: (tf: ExchangeTimeframe) => void;
}

interface RealCandle {
  bucketStartMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeBase: number;
  buyVolumeBase: number;
  sellVolumeBase: number;
  buyCount: number;
  sellCount: number;
  tradeCount: number;
}

export const EXCHANGE_TIMEFRAMES: Array<{
  id: ExchangeTimeframe;
  label: string;
  title: string;
}> = [
  { id: '1m', label: '1m', title: '1 minuto' },
  { id: '5m', label: '5m', title: '5 minutos' },
  { id: '30m', label: '30m', title: '30 minutos' },
  { id: '1h', label: '1h', title: '1 hora' },
  { id: '1d', label: '1D', title: '1 día' },
  { id: '1w', label: '1S', title: '1 semana' },
  { id: '1M', label: '1M', title: '1 mes' },
  { id: '1y', label: '1A', title: '1 año' },
  { id: 'max', label: 'Máx', title: 'Todo el historial real' },
];

function formatPriceAxis(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs < 0.000001) return value.toExponential(2);
  if (abs < 0.01) return value.toFixed(6);
  if (abs < 1) return value.toFixed(5);
  if (abs < 1000) return value.toFixed(4);
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function formatCompactNum(value: number, maxDecimals = 4): string {
  if (!Number.isFinite(value) || value === 0) return '0';
  if (Math.abs(value) < 0.00001) return value.toExponential(2);
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  });
}

function getBucketStartMs(timestampMs: number, effectiveTf: Exclude<ExchangeTimeframe, 'max'>): number {
  const d = new Date(timestampMs);
  switch (effectiveTf) {
    case '1m':
      return Math.floor(timestampMs / 60_000) * 60_000;
    case '5m':
      return Math.floor(timestampMs / 300_000) * 300_000;
    case '30m':
      return Math.floor(timestampMs / 1_800_000) * 1_800_000;
    case '1h':
      return Math.floor(timestampMs / 3_600_000) * 3_600_000;
    case '1d':
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    case '1w': {
      // Align to Monday 00:00 UTC
      const day = d.getUTCDay();
      const diffToMonday = day === 0 ? -6 : 1 - day;
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diffToMonday);
    }
    case '1M':
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    case '1y':
      return Date.UTC(d.getUTCFullYear(), 0, 1);
  }
}

function resolveAutoBucketForMax(spanMs: number): Exclude<ExchangeTimeframe, 'max'> {
  if (spanMs <= 90 * 60_000) return '1m';
  if (spanMs <= 8 * 3_600_000) return '5m';
  if (spanMs <= 36 * 3_600_000) return '30m';
  if (spanMs <= 7 * 86_400_000) return '1h';
  if (spanMs <= 120 * 86_400_000) return '1d';
  if (spanMs <= 450 * 86_400_000) return '1w';
  return '1M';
}

function formatAxisTime(tsMs: number, effectiveTf: Exclude<ExchangeTimeframe, 'max'>): string {
  const d = new Date(tsMs);
  if (effectiveTf === '1m' || effectiveTf === '5m' || effectiveTf === '30m') {
    return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  }
  if (effectiveTf === '1h') {
    return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short' }) +
      ' ' +
      d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  }
  if (effectiveTf === '1d' || effectiveTf === '1w') {
    return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short' });
  }
  if (effectiveTf === '1M') {
    return d.toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });
  }
  return String(d.getFullYear());
}

function formatFullTimestamp(tsMs: number, effectiveTf: Exclude<ExchangeTimeframe, 'max'>): string {
  const d = new Date(tsMs);
  if (effectiveTf === '1y') return `Año ${d.getUTCFullYear()}`;
  if (effectiveTf === '1M') {
    return d.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  }
  if (effectiveTf === '1d' || effectiveTf === '1w') {
    return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  return d.toLocaleString('es-ES', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ExchangeCandlestickChart({
  trades,
  baseSymbol,
  quoteSymbol,
  bestBid,
  bestAsk,
  lastTradePrice,
  timeframe,
  onTimeframeChange,
}: ExchangeCandlestickChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [mouseY, setMouseY] = useState<number | null>(null);

  const { candles, effectiveTf, stats } = useMemo(() => {
    // Strictly chronological order of REAL verified on-chain trades
    const chronological = [...trades]
      .filter((t) => Number(t.priceFormatted) > 0 && Number(t.baseAmountFormatted) > 0 && t.timestamp > 0)
      .sort((a, b) => {
        if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
        if (a.blockNumber !== b.blockNumber) return a.blockNumber - b.blockNumber;
        return (a.logIndex ?? 0) - (b.logIndex ?? 0);
      });

    if (chronological.length === 0) {
      return {
        candles: [] as RealCandle[],
        effectiveTf: (timeframe === 'max' ? '1h' : timeframe) as Exclude<ExchangeTimeframe, 'max'>,
        stats: {
          periodHigh: 0,
          periodLow: 0,
          totalVolBase: 0,
          buyVolBase: 0,
          sellVolBase: 0,
          totalTrades: 0,
          changePct: 0,
        },
      };
    }

    const spanMs =
      chronological[chronological.length - 1].timestamp - chronological[0].timestamp;
    const resolvedTf: Exclude<ExchangeTimeframe, 'max'> =
      timeframe === 'max' ? resolveAutoBucketForMax(spanMs) : timeframe;

    const bucketMap = new Map<number, RealCandle>();

    for (const t of chronological) {
      const price = Number(t.priceFormatted);
      const baseVol = Number(t.baseAmountFormatted);
      const bucket = getBucketStartMs(t.timestamp, resolvedTf);
      const existing = bucketMap.get(bucket);
      if (!existing) {
        bucketMap.set(bucket, {
          bucketStartMs: bucket,
          open: price,
          high: price,
          low: price,
          close: price,
          volumeBase: baseVol,
          buyVolumeBase: t.side === 'buy' ? baseVol : 0,
          sellVolumeBase: t.side === 'sell' ? baseVol : 0,
          buyCount: t.side === 'buy' ? 1 : 0,
          sellCount: t.side === 'sell' ? 1 : 0,
          tradeCount: 1,
        });
      } else {
        existing.high = Math.max(existing.high, price);
        existing.low = Math.min(existing.low, price);
        existing.close = price;
        existing.volumeBase += baseVol;
        if (t.side === 'buy') {
          existing.buyVolumeBase += baseVol;
          existing.buyCount += 1;
        } else {
          existing.sellVolumeBase += baseVol;
          existing.sellCount += 1;
        }
        existing.tradeCount += 1;
      }
    }

    const allCandles = Array.from(bucketMap.values()).sort(
      (a, b) => a.bucketStartMs - b.bucketStartMs
    );
    // Keep up to latest 90 real candles visible so candle widths stay crisp and readable
    const visible = timeframe === 'max' ? allCandles.slice(-120) : allCandles.slice(-80);

    let periodHigh = -Infinity;
    let periodLow = Infinity;
    let totalVolBase = 0;
    let buyVolBase = 0;
    let sellVolBase = 0;
    let totalTrades = 0;

    for (const c of visible) {
      if (c.high > periodHigh) periodHigh = c.high;
      if (c.low < periodLow) periodLow = c.low;
      totalVolBase += c.volumeBase;
      buyVolBase += c.buyVolumeBase;
      sellVolBase += c.sellVolumeBase;
      totalTrades += c.tradeCount;
    }

    const firstOpen = visible[0]?.open || 0;
    const lastClose = visible[visible.length - 1]?.close || 0;
    const changePct = firstOpen > 0 ? ((lastClose - firstOpen) / firstOpen) * 100 : 0;

    return {
      candles: visible,
      effectiveTf: resolvedTf,
      stats: {
        periodHigh: Number.isFinite(periodHigh) ? periodHigh : 0,
        periodLow: Number.isFinite(periodLow) ? periodLow : 0,
        totalVolBase,
        buyVolBase,
        sellVolBase,
        totalTrades,
        changePct,
      },
    };
  }, [trades, timeframe]);

  // SVG coordinate system
  const width = 820;
  const height = 350;
  const padLeft = 14;
  const padRight = 84;
  const padTop = 18;
  const priceHeight = 222;
  const volGap = 14;
  const volTop = padTop + priceHeight + volGap;
  const volHeight = 62;
  const bottomAxisY = volTop + volHeight + 18;
  const plotWidth = width - padLeft - padRight;

  // Compute real vertical price scale including live Ask/Bid reference lines if close
  const { minPrice, maxPrice, maxVol } = useMemo(() => {
    const prices: number[] = [];
    for (const c of candles) {
      prices.push(c.high, c.low);
    }
    if (prices.length === 0) {
      if (bestBid !== null && bestBid > 0) prices.push(bestBid);
      if (bestAsk !== null && bestAsk > 0) prices.push(bestAsk);
      if (lastTradePrice !== null && lastTradePrice > 0) prices.push(lastTradePrice);
    } else {
      // Include bestBid/bestAsk only if within 3x range so they don't squash real candles
      const cMin = Math.min(...prices);
      const cMax = Math.max(...prices);
      if (bestBid !== null && bestBid > 0 && bestBid >= cMin * 0.35 && bestBid <= cMax * 3) {
        prices.push(bestBid);
      }
      if (bestAsk !== null && bestAsk > 0 && bestAsk >= cMin * 0.35 && bestAsk <= cMax * 3) {
        prices.push(bestAsk);
      }
    }

    if (prices.length === 0) {
      return { minPrice: 0, maxPrice: 1, maxVol: 1 };
    }

    const rawMin = Math.min(...prices);
    const rawMax = Math.max(...prices);
    const spread = rawMax - rawMin;
    const pad = spread > 0 ? spread * 0.14 : Math.max(rawMax * 0.08, 0.0001);
    const mVol = Math.max(...candles.map((c) => c.volumeBase), 0.000001);
    return {
      minPrice: Math.max(0, rawMin - pad),
      maxPrice: rawMax + pad,
      maxVol: mVol,
    };
  }, [candles, bestBid, bestAsk, lastTradePrice]);

  const priceSpan = maxPrice > minPrice ? maxPrice - minPrice : 1;
  const priceToY = (p: number) => padTop + priceHeight - ((p - minPrice) / priceSpan) * priceHeight;
  const yToPrice = (y: number) =>
    minPrice + ((padTop + priceHeight - y) / priceHeight) * priceSpan;

  const slotCount = Math.max(candles.length, 1);
  const slotWidth = plotWidth / Math.max(slotCount, 8);
  // Anchor candles cleanly: when few candles exist, center/space nicely instead of stretching giant blocks
  const candleStartOffset =
    candles.length > 0 && candles.length < 8
      ? (plotWidth - candles.length * slotWidth) * 0.5
      : 0;
  const indexToX = (idx: number) => padLeft + candleStartOffset + (idx + 0.5) * slotWidth;
  const candleBodyWidth = Math.max(4, Math.min(26, slotWidth * 0.62));

  const activeCandle =
    hoverIdx !== null && candles[hoverIdx]
      ? candles[hoverIdx]
      : candles.length > 0
        ? candles[candles.length - 1]
        : null;

  const activeCandleDelta =
    activeCandle && activeCandle.open > 0
      ? ((activeCandle.close - activeCandle.open) / activeCandle.open) * 100
      : 0;

  const yGridTicks = useMemo(() => {
    const steps = 5;
    const out: Array<{ value: number; y: number }> = [];
    for (let i = 0; i <= steps; i++) {
      const value = minPrice + (priceSpan * i) / steps;
      out.push({ value, y: priceToY(value) });
    }
    return out;
  }, [minPrice, priceSpan]);

  const xLabelIndices = useMemo(() => {
    if (candles.length === 0) return [] as number[];
    const maxLabels = 6;
    if (candles.length <= maxLabels) {
      return candles.map((_, i) => i);
    }
    const step = Math.ceil((candles.length - 1) / (maxLabels - 1));
    const indices: number[] = [];
    for (let i = 0; i < candles.length; i += step) {
      indices.push(i);
    }
    if (indices[indices.length - 1] !== candles.length - 1) {
      indices.push(candles.length - 1);
    }
    return indices;
  }, [candles]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || candles.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = width / rect.width;
    const scaleY = height / rect.height;
    const sx = (e.clientX - rect.left) * scaleX;
    const sy = (e.clientY - rect.top) * scaleY;

    if (sx < padLeft || sx > width - padRight) {
      setHoverIdx(null);
      setMouseY(null);
      return;
    }

    const rawIdx = Math.floor((sx - padLeft - candleStartOffset) / slotWidth);
    const clampedIdx = Math.max(0, Math.min(candles.length - 1, rawIdx));
    setHoverIdx(clampedIdx);
    if (sy >= padTop && sy <= padTop + priceHeight) {
      setMouseY(sy);
    } else {
      setMouseY(null);
    }
  };

  return (
    <div className="rounded-2xl bg-[#14100E] border border-[#3B2B21] text-[#F5EFE6] overflow-hidden shadow-lg">
      {/* Top Toolbar: Timeframes & Real-Time Indicator */}
      <div className="px-4 py-3 border-b border-[#2A1F18] flex flex-wrap items-center justify-between gap-3 bg-[#1A1411]">
        <div className="flex items-center gap-2">
          <CandlestickChart className="h-4 w-4 text-[#E6A94A]" />
          <span className="font-display text-sm font-bold tracking-tight text-[#FAF3EA]">
            Gráfico de Velas {baseSymbol}/{quoteSymbol}
          </span>
          <span className="text-[11px] font-mono text-[#A6907E] hidden sm:inline">
            · On-Chain Real
          </span>
        </div>

        {/* All 9 Requested Timeframes: 1m, 5m, 30m, 1h, 1D, 1S, 1M, 1A, Máx */}
        <div
          className="flex flex-wrap items-center gap-1 bg-[#110D0B] p-1 rounded-xl border border-[#2F231B]"
          role="group"
          aria-label="Intervalo de velas"
        >
          {EXCHANGE_TIMEFRAMES.map((tf) => {
            const active = timeframe === tf.id;
            return (
              <button
                key={tf.id}
                type="button"
                title={tf.title}
                onClick={() => {
                  onTimeframeChange(tf.id);
                  setHoverIdx(null);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold transition-all whitespace-nowrap ${
                  active
                    ? 'bg-[#D99B38] text-[#18110C] shadow-xs'
                    : 'text-[#B5A08E] hover:text-white hover:bg-[#241B15]'
                }`}
              >
                {tf.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Live / Hovered OHLCV & Buy/Sell Pressure HUD */}
      <div className="px-4 py-2 border-b border-[#241A14] bg-[#16110F] flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 text-[11px] font-mono tabular-nums">
        {activeCandle ? (
          <>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
              <span className="text-[#C7B3A2] font-sans font-semibold">
                {formatFullTimestamp(activeCandle.bucketStartMs, effectiveTf)}
              </span>
              <span>
                <span className="text-[#8E7A69]">A </span>
                <strong className="text-[#FAF3EA]">{formatPriceAxis(activeCandle.open)}</strong>
              </span>
              <span>
                <span className="text-[#8E7A69]">Máx </span>
                <strong className="text-[#4ADE80]">{formatPriceAxis(activeCandle.high)}</strong>
              </span>
              <span>
                <span className="text-[#8E7A69]">Mín </span>
                <strong className="text-[#F87171]">{formatPriceAxis(activeCandle.low)}</strong>
              </span>
              <span>
                <span className="text-[#8E7A69]">C </span>
                <strong
                  className={
                    activeCandle.close >= activeCandle.open ? 'text-[#4ADE80]' : 'text-[#F87171]'
                  }
                >
                  {formatPriceAxis(activeCandle.close)}
                </strong>
              </span>
              <span
                className={`font-bold ${
                  activeCandleDelta >= 0 ? 'text-[#4ADE80]' : 'text-[#F87171]'
                }`}
              >
                {activeCandleDelta >= 0 ? '+' : ''}
                {activeCandleDelta.toFixed(2)}%
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-[#4ADE80] inline-flex items-center gap-0.5">
                <ArrowUpRight className="h-3 w-3" />
                Comp: {formatCompactNum(activeCandle.buyVolumeBase, 4)} ({activeCandle.buyCount})
              </span>
              <span className="text-[#F87171] inline-flex items-center gap-0.5">
                <ArrowDownRight className="h-3 w-3" />
                Vent: {formatCompactNum(activeCandle.sellVolumeBase, 4)} ({activeCandle.sellCount})
              </span>
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[#A6907E]">
            <span>Esperando primera operación ejecutada on-chain para generar velas reales</span>
            {bestBid !== null && (
              <span className="text-[#4ADE80]">
                Mejor Compra: {formatPriceAxis(bestBid)} {quoteSymbol}
              </span>
            )}
            {bestAsk !== null && (
              <span className="text-[#F87171]">
                Mejor Venta: {formatPriceAxis(bestAsk)} {quoteSymbol}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Main Interactive Candlestick + Buy/Sell Volume Canvas */}
      <div className="relative px-2 py-2 select-none">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => {
            setHoverIdx(null);
            setMouseY(null);
          }}
          className="w-full h-[330px] sm:h-[360px] cursor-crosshair block"
        >
          {/* Horizontal Price Gridlines & Right Price Axis */}
          {yGridTicks.map((tick, idx) => (
            <g key={`yg-${idx}`}>
              <line
                x1={padLeft}
                y1={tick.y}
                x2={width - padRight}
                y2={tick.y}
                stroke="#261C16"
                strokeWidth="1"
              />
              <text
                x={width - padRight + 8}
                y={tick.y + 3.5}
                fontSize="10.5"
                fill="#A6907E"
                className="font-mono"
              >
                {formatPriceAxis(tick.value)}
              </text>
            </g>
          ))}

          {/* Separator between Price Panel and Volume Panel */}
          <line
            x1={padLeft}
            y1={volTop - 6}
            x2={width - padRight}
            y2={volTop - 6}
            stroke="#33251D"
            strokeWidth="1"
          />
          <text
            x={padLeft + 4}
            y={volTop + 8}
            fontSize="9.5"
            fill="#8E7A69"
            className="font-sans"
          >
            Volumen Compra / Venta ({baseSymbol})
          </text>

          {/* Right Axis Divider */}
          <line
            x1={width - padRight}
            y1={padTop}
            x2={width - padRight}
            y2={volTop + volHeight}
            stroke="#33251D"
            strokeWidth="1"
          />

          {/* Live Orderbook Best Ask (Red Dashed Reference Line) */}
          {bestAsk !== null && bestAsk >= minPrice && bestAsk <= maxPrice && (
            <g>
              <line
                x1={padLeft}
                y1={priceToY(bestAsk)}
                x2={width - padRight}
                y2={priceToY(bestAsk)}
                stroke="#EF4444"
                strokeWidth="1"
                strokeDasharray="4 4"
                opacity="0.7"
              />
              <rect
                x={width - padRight + 2}
                y={priceToY(bestAsk) - 9}
                width={padRight - 6}
                height={18}
                rx={4}
                fill="#991B1B"
              />
              <text
                x={width - padRight + 6}
                y={priceToY(bestAsk) + 3.5}
                fontSize="9.5"
                fill="#FEE2E2"
                className="font-mono font-bold"
              >
                V {formatPriceAxis(bestAsk)}
              </text>
            </g>
          )}

          {/* Live Orderbook Best Bid (Green Dashed Reference Line) */}
          {bestBid !== null && bestBid >= minPrice && bestBid <= maxPrice && (
            <g>
              <line
                x1={padLeft}
                y1={priceToY(bestBid)}
                x2={width - padRight}
                y2={priceToY(bestBid)}
                stroke="#22C55E"
                strokeWidth="1"
                strokeDasharray="4 4"
                opacity="0.7"
              />
              <rect
                x={width - padRight + 2}
                y={priceToY(bestBid) - 9}
                width={padRight - 6}
                height={18}
                rx={4}
                fill="#166534"
              />
              <text
                x={width - padRight + 6}
                y={priceToY(bestBid) + 3.5}
                fontSize="9.5"
                fill="#DCFCE7"
                className="font-mono font-bold"
              >
                C {formatPriceAxis(bestBid)}
              </text>
            </g>
          )}

          {/* Real OHLC Candlesticks & Split Buy/Sell Volume Bars */}
          {candles.map((c, idx) => {
            const cx = indexToX(idx);
            const isBull = c.close >= c.open;
            const candleColor = isBull ? '#22C55E' : '#EF4444';
            const wickColor = isBull ? '#4ADE80' : '#F87171';

            const yHigh = priceToY(c.high);
            const yLow = priceToY(c.low);
            const yOpen = priceToY(c.open);
            const yClose = priceToY(c.close);
            const bodyTop = Math.min(yOpen, yClose);
            const bodyHeight = Math.max(2.5, Math.abs(yClose - yOpen));

            // Split Buy / Sell Volume Bars stacked cleanly
            const totalBarH = Math.max(2, (c.volumeBase / maxVol) * (volHeight - 10));
            const buyRatio = c.volumeBase > 0 ? c.buyVolumeBase / c.volumeBase : 0;
            const buyBarH = totalBarH * buyRatio;
            const sellBarH = totalBarH - buyBarH;
            const volBottom = volTop + volHeight;
            const isHovered = hoverIdx === idx;

            return (
              <g key={c.bucketStartMs}>
                {isHovered && (
                  <rect
                    x={cx - slotWidth * 0.48}
                    y={padTop}
                    width={slotWidth * 0.96}
                    height={volBottom - padTop}
                    fill="rgba(217, 155, 56, 0.08)"
                  />
                )}

                {/* High-Low Wick */}
                <line
                  x1={cx}
                  y1={yHigh}
                  x2={cx}
                  y2={yLow}
                  stroke={wickColor}
                  strokeWidth={isHovered ? 2.2 : 1.5}
                />

                {/* Open-Close Candle Body */}
                <rect
                  x={cx - candleBodyWidth / 2}
                  y={bodyTop}
                  width={candleBodyWidth}
                  height={bodyHeight}
                  rx={1.5}
                  fill={candleColor}
                  stroke={isHovered ? '#FDE68A' : candleColor}
                  strokeWidth={isHovered ? 1.2 : 0.6}
                />

                {/* Volume Histogram: Green Buy volume bottom + Red Sell volume stacked above */}
                {buyBarH > 0.2 && (
                  <rect
                    x={cx - candleBodyWidth / 2}
                    y={volBottom - buyBarH}
                    width={candleBodyWidth}
                    height={buyBarH}
                    rx={1}
                    fill={isHovered ? '#4ADE80' : 'rgba(34, 197, 94, 0.65)'}
                  />
                )}
                {sellBarH > 0.2 && (
                  <rect
                    x={cx - candleBodyWidth / 2}
                    y={volBottom - buyBarH - sellBarH}
                    width={candleBodyWidth}
                    height={sellBarH}
                    rx={1}
                    fill={isHovered ? '#F87171' : 'rgba(239, 68, 68, 0.68)'}
                  />
                )}
              </g>
            );
          })}

          {/* Last Traded Price Line (Gold Tag on Right Axis) */}
          {candles.length > 0 && (
            (() => {
              const lastC = candles[candles.length - 1];
              const yLast = priceToY(lastC.close);
              return (
                <g>
                  <line
                    x1={padLeft}
                    y1={yLast}
                    x2={width - padRight}
                    y2={yLast}
                    stroke="#D99B38"
                    strokeWidth="1.1"
                    strokeDasharray="2 3"
                  />
                  <rect
                    x={width - padRight + 2}
                    y={yLast - 9}
                    width={padRight - 6}
                    height={18}
                    rx={4}
                    fill="#D99B38"
                  />
                  <text
                    x={width - padRight + 6}
                    y={yLast + 3.5}
                    fontSize="10"
                    fill="#18110C"
                    className="font-mono font-bold"
                  >
                    {formatPriceAxis(lastC.close)}
                  </text>
                </g>
              );
            })()
          )}

          {/* X-Axis Real Time Labels */}
          {xLabelIndices.map((idx) => {
            const c = candles[idx];
            if (!c) return null;
            return (
              <text
                key={`xt-${c.bucketStartMs}`}
                x={indexToX(idx)}
                y={bottomAxisY}
                textAnchor="middle"
                fontSize="10"
                fill="#A6907E"
                className="font-mono"
              >
                {formatAxisTime(c.bucketStartMs, effectiveTf)}
              </text>
            );
          })}

          {/* Interactive Mouse Crosshair */}
          {hoverIdx !== null && candles[hoverIdx] && (
            <g className="pointer-events-none">
              <line
                x1={indexToX(hoverIdx)}
                y1={padTop}
                x2={indexToX(hoverIdx)}
                y2={volTop + volHeight}
                stroke="#D99B38"
                strokeWidth="1"
                strokeDasharray="3 3"
                opacity="0.75"
              />
              {mouseY !== null && (
                <>
                  <line
                    x1={padLeft}
                    y1={mouseY}
                    x2={width - padRight}
                    y2={mouseY}
                    stroke="#D99B38"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                    opacity="0.65"
                  />
                  <rect
                    x={width - padRight + 2}
                    y={mouseY - 9}
                    width={padRight - 6}
                    height={18}
                    rx={4}
                    fill="#3B2B21"
                    stroke="#D99B38"
                    strokeWidth="0.8"
                  />
                  <text
                    x={width - padRight + 6}
                    y={mouseY + 3.5}
                    fontSize="9.5"
                    fill="#FAF3EA"
                    className="font-mono font-bold"
                  >
                    {formatPriceAxis(yToPrice(mouseY))}
                  </text>
                </>
              )}
            </g>
          )}
        </svg>

        {/* Honest Empty-State Overlay when 0 Real Trades have executed yet */}
        {candles.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-4">
            <div className="rounded-xl bg-[#1C1512]/92 border border-[#473427] px-5 py-4 text-center max-w-md shadow-xl">
              <Layers className="h-6 w-6 text-[#D99B38] mx-auto mb-1.5" />
              <p className="text-xs font-bold text-[#FAF3EA]">
                Gráfico sincronizado 100% con operaciones reales on-chain
              </p>
              <p className="text-[11px] text-[#B5A08E] mt-1 leading-relaxed">
                Aún no se han ejecutado cruces entre compras y ventas en{' '}
                <strong className="text-[#FAF3EA]">
                  {baseSymbol}/{quoteSymbol}
                </strong>
                . Las velas de precio y volumen de compra/venta aparecerán automáticamente en tiempo
                real a partir de la primera transacción ejecutada.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Real Market Summary Bar */}
      <div className="px-4 py-2.5 border-t border-[#2A1F18] bg-[#1A1411] flex flex-wrap items-center justify-between gap-4 text-[11px] font-mono tabular-nums">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          <span>
            <span className="text-[#8E7A69]">Máx ({timeframe === 'max' ? 'Máx' : timeframe}): </span>
            <strong className="text-[#FAF3EA]">
              {stats.periodHigh > 0 ? `${formatPriceAxis(stats.periodHigh)} ${quoteSymbol}` : '—'}
            </strong>
          </span>
          <span>
            <span className="text-[#8E7A69]">Mín: </span>
            <strong className="text-[#FAF3EA]">
              {stats.periodLow > 0 ? `${formatPriceAxis(stats.periodLow)} ${quoteSymbol}` : '—'}
            </strong>
          </span>
          <span>
            <span className="text-[#8E7A69]">Vol. Total: </span>
            <strong className="text-[#FAF3EA]">
              {formatCompactNum(stats.totalVolBase, 4)} {baseSymbol}
            </strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5 text-[#4ADE80]">
            <span className="h-2 w-2 rounded-xs bg-[#22C55E]" />
            Compras: {formatCompactNum(stats.buyVolBase, 4)} {baseSymbol}
          </span>
          <span className="inline-flex items-center gap-1.5 text-[#F87171]">
            <span className="h-2 w-2 rounded-xs bg-[#EF4444]" />
            Ventas: {formatCompactNum(stats.sellVolBase, 4)} {baseSymbol}
          </span>
          <span className="text-[#A6907E]">
            {stats.totalTrades} ops · {candles.length} velas
          </span>
        </div>
      </div>
    </div>
  );
}
