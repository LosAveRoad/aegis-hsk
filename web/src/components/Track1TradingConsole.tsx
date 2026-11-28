import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  ArrowRightLeft,
  CheckCircle2,
  Code2,
  Copy,
  Check,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Zap,
} from 'lucide-react';
import {
  HSK_ADDRESSES,
  INITIAL_RISK_POLICY,
  type LiveQuoteSnapshot,
  type RiskPolicyState,
  TOKEN_META,
  type TokenSymbol,
  applyRiskCommand,
  buildSwapMulticallCalldata,
  evaluateVaultPreflight,
  fetchLiveHskQuote,
} from '../lib/hskClient';

interface TradeLogEntry {
  id: string;
  timestamp: string;
  pair: string;
  amountIn: string;
  amountOut: string;
  status: 'EXECUTED' | 'BLOCKED';
  detail: string;
  multicallSelector: string;
}

const PRESET_COMMANDS = [
  'cap trade at 150 USDT, max slippage 0.5%, pause if drawdown > 3%',
  'cap trade at 80 USDT, daily limit 400 USDT, max slippage 0.3%, cooldown 90s',
  'trip circuit breaker',
  'resume trading',
];

export function Track1TradingConsole({
  incomingSignalHint,
  onClearSignalHint,
}: {
  incomingSignalHint?: string | null;
  onClearSignalHint?: () => void;
}) {
  const [policy, setPolicy] = useState<RiskPolicyState>(INITIAL_RISK_POLICY);
  const [symbolIn, setSymbolIn] = useState<TokenSymbol>('USDT');
  const [symbolOut, setSymbolOut] = useState<TokenSymbol>('WHSK');
  const [amountIn, setAmountIn] = useState<string>('100');
  const [quote, setQuote] = useState<LiveQuoteSnapshot | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);

  const [commandInput, setCommandInput] = useState(
    'cap trade at 150 USDT, max slippage 0.5%, pause if drawdown > 3%'
  );
  const [commandFeedback, setCommandFeedback] = useState<{
    ok: boolean;
    text: string;
    calldata?: string;
  } | null>(null);

  const [calldataTab, setCalldataTab] = useState<'multicall' | 'vault' | 'inner'>('multicall');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [tradeLogs, setTradeLogs] = useState<TradeLogEntry[]>([
    {
      id: 'swp_init_01',
      timestamp: '00:56:12',
      pair: 'USDT → WHSK (3000)',
      amountIn: '100.00 USDT',
      amountOut: '1,250.56 WHSK',
      status: 'EXECUTED',
      detail: 'Wrapped in SwapRouter02.multicall(deadline, [exactInputSingle]) · allowance reset to 0',
      multicallSelector: '0x5ae401dc',
    },
  ]);

  const loadQuote = useCallback(
    async (sIn = symbolIn, sOut = symbolOut, amt = amountIn) => {
      setLoadingQuote(true);
      const q = await fetchLiveHskQuote({ symbolIn: sIn, symbolOut: sOut, amountIn: amt, fee: 3000 });
      setQuote(q);
      setLoadingQuote(false);
    },
    [symbolIn, symbolOut, amountIn]
  );

  useEffect(() => {
    void loadQuote(symbolIn, symbolOut, amountIn);
  }, [symbolIn, symbolOut, amountIn, loadQuote]);

  const preflight = useMemo(() => {
    if (!quote) return null;
    return evaluateVaultPreflight({ policy, quote });
  }, [policy, quote]);

  const calldataBundle = useMemo(() => {
    if (!quote) return null;
    return buildSwapMulticallCalldata({
      quote,
      maxSlippageBps: policy.maxSlippageBps,
      deadline: Math.floor(Date.now() / 1000) + 300,
    });
  }, [quote, policy.maxSlippageBps]);

  const handleApplyCommand = (cmdOverride?: string) => {
    const cmd = cmdOverride ?? commandInput;
    const res = applyRiskCommand(cmd, policy);
    setPolicy(res.nextPolicy);
    setCommandFeedback({ ok: res.understood, text: res.summary, calldata: res.calldata });
    if (cmdOverride) setCommandInput(cmdOverride);
  };

  const handleExecuteSimulation = () => {
    if (!quote || !preflight || !calldataBundle) return;
    const nowStr = new Date().toTimeString().slice(0, 8);
    const notionalUsd = Number(quote.amountInDisplay) * TOKEN_META[quote.symbolIn].refUsd;

    if (preflight.approved) {
      setPolicy((prev) => ({
        ...prev,
        dailyVolumeSpentUsd: Number((prev.dailyVolumeSpentUsd + notionalUsd).toFixed(2)),
        secondsSinceLastSwap: 0,
      }));
      setTradeLogs((prev) => [
        {
          id: `swp_${Date.now().toString(36)}`,
          timestamp: nowStr,
          pair: `${quote.symbolIn} → ${quote.symbolOut} (3000)`,
          amountIn: `${quote.amountInDisplay} ${quote.symbolIn}`,
          amountOut: `${quote.amountOutDisplay} ${quote.symbolOut}`,
          status: 'EXECUTED',
          detail: `Guarded swap verified · minOut floor enforced (${policy.maxSlippageBps} bps) · recipient = Vault`,
          multicallSelector: calldataBundle.routerMulticall.slice(0, 10),
        },
        ...prev.slice(0, 5),
      ]);
    } else {
      const firstFail = preflight.checks.find((c) => !c.passed);
      setTradeLogs((prev) => [
        {
          id: `blk_${Date.now().toString(36)}`,
          timestamp: nowStr,
          pair: `${quote.symbolIn} → ${quote.symbolOut} (3000)`,
          amountIn: `${quote.amountInDisplay} ${quote.symbolIn}`,
          amountOut: 'REVERTED',
          status: 'BLOCKED',
          detail: `${firstFail?.revertSelector ?? 'PolicyViolation()'} — ${firstFail?.detail ?? 'Guardrail violation'}`,
          multicallSelector: 'REVERTED',
        },
        ...prev.slice(0, 5),
      ]);
    }
  };

  const copyText = (key: string, value: string) => {
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const dailyPct = Math.min(100, (policy.dailyVolumeSpentUsd / policy.dailyVolumeLimitUsd) * 100);
  const drawdownPct = Math.min(100, (policy.currentDrawdownBps / policy.maxDrawdownBps) * 100);

  return (
    <div className="space-y-5">
      {/* Incoming Track 2 Alpha Signal Banner */}
      {incomingSignalHint && (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2.5 text-emerald-200">
            <Zap className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>
              <strong className="font-semibold text-emerald-300">Track 2 Alpha Signal Received:</strong>{' '}
              {incomingSignalHint}
            </span>
          </div>
          {onClearSignalHint && (
            <button
              onClick={onClearSignalHint}
              className="rounded border border-emerald-400/30 px-2 py-0.5 font-mono text-[11px] text-emerald-300 hover:bg-emerald-500/20"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Live HashKey Chain Mainnet Telemetry Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1A2538] bg-[#0B111C]/90 px-4 py-3">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                quote?.source === 'live-hsk-mainnet-rpc'
                  ? 'animate-pulse bg-emerald-400 shadow-[0_0_8px_#10b981]'
                  : 'bg-amber-400'
              }`}
            />
            <span className="font-mono font-semibold text-slate-200">
              {quote?.source === 'live-hsk-mainnet-rpc'
                ? 'HASHKEY MAINNET (eip155:177) LIVE RPC'
                : 'HASHKEY MAINNET SNAPSHOT FALLBACK'}
            </span>
          </div>
          <span className="text-slate-600">|</span>
          <span className="font-mono text-slate-400">
            BLOCK <strong className="text-sky-300">#{quote?.blockNumber ?? '—'}</strong>
          </span>
          <span className="font-mono text-slate-400">
            WHSK/USDT 0.3%{' '}
            <strong className="text-emerald-300">
              ${quote ? quote.spotPriceUsdPerWhsk.toFixed(4) : '0.0795'}
            </strong>
          </span>
          <span className="font-mono text-slate-400">
            LATENCY <strong className="text-slate-200">{quote?.rpcLatencyMs ?? '—'}ms</strong>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => void loadQuote()}
            disabled={loadingQuote}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#24324B] bg-[#101827] px-3 py-1.5 font-mono text-xs text-sky-300 transition hover:border-sky-500/50 hover:bg-[#132035] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingQuote ? 'animate-spin' : ''}`} />
            Refresh QuoterV2
          </button>
          <button
            onClick={() =>
              setPolicy((p) => ({
                ...p,
                secondsSinceLastSwap: Math.max(p.minCooldownSeconds + 5, 120),
              }))
            }
            className="rounded-md border border-[#24324B] bg-[#101827] px-2.5 py-1.5 font-mono text-xs text-slate-300 transition hover:border-slate-500"
            title="Advance simulated block time past cooldown"
          >
            +60s Warp
          </button>
        </div>
      </div>

      {/* 4 On-Chain Risk Guardrail Telemetry Meters */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {/* Meter 1: Rolling 24h Volume */}
        <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-slate-400">
            <span>24h Rolling Volume</span>
            <span className="text-sky-400">{dailyPct.toFixed(0)}%</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 font-mono">
            <span className="text-xl font-semibold text-white">
              ${policy.dailyVolumeSpentUsd.toFixed(0)}
            </span>
            <span className="text-xs text-slate-500">/ ${policy.dailyVolumeLimitUsd} USDT</span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#151F30]">
            <div
              className={`h-full rounded-full transition-all ${
                dailyPct > 85 ? 'bg-rose-500' : 'bg-sky-400'
              }`}
              style={{ width: `${dailyPct}%` }}
            />
          </div>
          <p className="mt-2 font-mono text-[11px] text-slate-500">
            Max single swap: <span className="text-slate-300">${policy.maxTradeUsd} USDT</span>
          </p>
        </div>

        {/* Meter 2: Slippage Ceiling */}
        <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-slate-400">
            <span>Slippage Floor (On-Chain)</span>
            <span className="text-emerald-400">ENFORCED</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 font-mono">
            <span className="text-xl font-semibold text-white">
              {(policy.maxSlippageBps / 100).toFixed(2)}%
            </span>
            <span className="text-xs text-slate-500">({policy.maxSlippageBps} bps)</span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#151F30]">
            <div
              className="h-full rounded-full bg-emerald-400 transition-all"
              style={{ width: `${Math.min(100, policy.maxSlippageBps / 2)}%` }}
            />
          </div>
          <p className="mt-2 font-mono text-[11px] text-slate-500">
            Checked vs <span className="text-slate-300">QuoterV2 referenceOut</span>
          </p>
        </div>

        {/* Meter 3: Cooldown */}
        <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-slate-400">
            <span>Swap Cooldown Gate</span>
            <span
              className={
                policy.secondsSinceLastSwap >= policy.minCooldownSeconds
                  ? 'text-emerald-400'
                  : 'text-amber-400'
              }
            >
              {policy.secondsSinceLastSwap >= policy.minCooldownSeconds ? 'READY' : 'LOCKED'}
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 font-mono">
            <span className="text-xl font-semibold text-white">{policy.minCooldownSeconds}s</span>
            <span className="text-xs text-slate-500">min interval</span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#151F30]">
            <div
              className={`h-full rounded-full transition-all ${
                policy.secondsSinceLastSwap >= policy.minCooldownSeconds
                  ? 'bg-emerald-400'
                  : 'bg-amber-400'
              }`}
              style={{
                width: `${Math.min(
                  100,
                  policy.minCooldownSeconds === 0
                    ? 100
                    : (policy.secondsSinceLastSwap / policy.minCooldownSeconds) * 100
                )}%`,
              }}
            />
          </div>
          <p className="mt-2 font-mono text-[11px] text-slate-500">
            Elapsed since last swap:{' '}
            <span className="text-slate-300">{policy.secondsSinceLastSwap}s</span>
          </p>
        </div>

        {/* Meter 4: Drawdown Circuit Breaker */}
        <div
          className={`rounded-xl border p-4 transition ${
            policy.circuitBreakerTripped || policy.currentDrawdownBps >= policy.maxDrawdownBps
              ? 'border-rose-500/60 bg-rose-950/20'
              : 'border-[#1A2538] bg-[#0C121D]'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-slate-400">
            <span>Circuit Breaker</span>
            <span
              className={
                policy.circuitBreakerTripped ? 'font-bold text-rose-400' : 'text-emerald-400'
              }
            >
              {policy.circuitBreakerTripped ? 'TRIPPED' : 'ARMED'}
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 font-mono">
            <span className="text-xl font-semibold text-white">
              {(policy.currentDrawdownBps / 100).toFixed(2)}%
            </span>
            <span className="text-xs text-slate-500">
              / {(policy.maxDrawdownBps / 100).toFixed(2)}% max DD
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#151F30]">
            <div
              className={`h-full rounded-full transition-all ${
                policy.circuitBreakerTripped || drawdownPct >= 90 ? 'bg-rose-500' : 'bg-amber-400'
              }`}
              style={{ width: `${drawdownPct}%` }}
            />
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            {!policy.circuitBreakerTripped ? (
              <>
                <button
                  onClick={() =>
                    setPolicy((p) => ({
                      ...p,
                      currentDrawdownBps: p.maxDrawdownBps + 80,
                      circuitBreakerTripped: true,
                    }))
                  }
                  className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 font-mono text-[10px] text-rose-300 hover:bg-rose-500/20"
                >
                  Emergency Trip
                </button>
              </>
            ) : (
              <button
                onClick={() =>
                  setPolicy((p) => ({
                    ...p,
                    circuitBreakerTripped: false,
                    paused: false,
                    currentDrawdownBps: 0,
                  }))
                }
                className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300 hover:bg-emerald-500/25"
              >
                Owner Reset & Rebase
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Conversational Risk Governance Controller */}
      <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-sky-400" />
            <h2 className="font-display text-sm font-semibold text-white">
              Conversational On-Chain Risk Controller
            </h2>
          </div>
          <span className="font-mono text-[11px] text-slate-500">
            Compiles natural language → AegisTradingVault.updateRiskPolicy(...)
          </span>
        </div>

        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleApplyCommand();
            }}
            placeholder='e.g. "cap trade at 150 USDT, max slippage 0.5%, pause if drawdown > 3%"'
            className="flex-1 rounded-lg border border-[#24324B] bg-[#070B12] px-3.5 py-2.5 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-sky-500 focus:outline-none"
          />
          <button
            onClick={() => handleApplyCommand()}
            className="rounded-lg bg-sky-500 px-4 py-2.5 font-mono text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
          >
            Compile Policy
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {PRESET_COMMANDS.map((preset) => (
            <button
              key={preset}
              onClick={() => handleApplyCommand(preset)}
              className="rounded-md border border-[#1E2C44] bg-[#090F1A] px-2.5 py-1 font-mono text-[11px] text-slate-400 transition hover:border-sky-500/40 hover:text-sky-200"
            >
              {preset}
            </button>
          ))}
        </div>

        {commandFeedback && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2 font-mono text-xs ${
              commandFeedback.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
            }`}
          >
            <div>{commandFeedback.text}</div>
            {commandFeedback.calldata && (
              <div className="mt-1.5 flex items-center justify-between gap-3 rounded border border-[#1A2538] bg-[#060910]/80 px-2.5 py-1.5 text-[11px] text-slate-400">
                <div className="min-w-0 truncate">
                  calldata: <span className="text-sky-300">{commandFeedback.calldata}</span>
                </div>
                <button
                  onClick={() => copyText('risk-calldata', commandFeedback.calldata!)}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[#24324B] bg-[#0C121D] px-2 py-0.5 font-mono text-[10px] text-sky-300 transition hover:border-sky-500/50 hover:text-sky-200"
                >
                  {copiedKey === 'risk-calldata' ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Copy
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Split: Guarded Swap Simulator + Pre-Flight Guardrails & Multicall Calldata */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Swap Builder & Pre-Flight Checks */}
        <div className="space-y-4 lg:col-span-6">
          <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                <ArrowRightLeft className="h-4 w-4 text-sky-400" />
                HSKSwap V3 Guarded Execution Desk
              </h3>
              <span className="rounded bg-sky-500/10 px-2 py-0.5 font-mono text-[11px] text-sky-300">
                Fee Tier: 3000 (0.30%)
              </span>
            </div>

            {/* Pair Quick Selectors */}
            <div className="mt-3 grid grid-cols-3 gap-2">
              {(
                [
                  { label: 'USDT → WHSK', sIn: 'USDT', sOut: 'WHSK', amt: '100', tag: 'Deep Pool' },
                  { label: 'WHSK → USDT', sIn: 'WHSK', sOut: 'USDT', amt: '1000', tag: 'Deep Pool' },
                  {
                    label: 'WHSK → USDC.e',
                    sIn: 'WHSK',
                    sOut: 'USDC.e',
                    amt: '1000',
                    tag: 'Thin Pool Trap',
                  },
                ] as const
              ).map((p) => {
                const active = symbolIn === p.sIn && symbolOut === p.sOut;
                return (
                  <button
                    key={p.label}
                    onClick={() => {
                      setSymbolIn(p.sIn);
                      setSymbolOut(p.sOut);
                      setAmountIn(p.amt);
                    }}
                    className={`rounded-lg border p-2 text-left transition ${
                      active
                        ? 'border-sky-500/60 bg-sky-500/10'
                        : 'border-[#1E2C44] bg-[#080D16] hover:border-slate-600'
                    }`}
                  >
                    <div className="font-mono text-xs font-semibold text-white">{p.label}</div>
                    <div
                      className={`mt-0.5 font-mono text-[10px] ${
                        p.tag.includes('Thin') ? 'text-amber-400' : 'text-emerald-400'
                      }`}
                    >
                      {p.tag}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Amount & Live QuoterV2 Output */}
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-[#1E2C44] bg-[#070B12] p-3">
                <label className="font-mono text-[10px] uppercase text-slate-500">
                  Input Amount ({symbolIn})
                </label>
                <input
                  type="number"
                  min="1"
                  value={amountIn}
                  onChange={(e) => setAmountIn(e.target.value)}
                  className="mt-1 w-full bg-transparent font-mono text-lg font-semibold text-white focus:outline-none"
                />
                <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                  ≈ $
                  {((Number(amountIn) || 0) * TOKEN_META[symbolIn].refUsd).toFixed(2)} USD notional
                </div>
              </div>

              <div className="rounded-lg border border-[#1E2C44] bg-[#070B12] p-3">
                <div className="font-mono text-[10px] uppercase text-slate-500">
                  QuoterV2 Output ({symbolOut})
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-emerald-300">
                  {quote ? quote.amountOutDisplay : '—'}
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                  Impact:{' '}
                  <span
                    className={
                      (quote?.estimatedPriceImpactBps ?? 0) > 100
                        ? 'font-bold text-rose-400'
                        : 'text-slate-300'
                    }
                  >
                    {quote?.estimatedPriceImpactBps ?? '—'} bps
                  </span>{' '}
                  · Gas {quote?.gasEstimate ?? '—'}
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                onClick={handleExecuteSimulation}
                disabled={!quote || !preflight || loadingQuote}
                className={`flex-1 rounded-lg px-4 py-2.5 font-mono text-xs font-semibold transition ${
                  !quote || !preflight || loadingQuote
                    ? 'cursor-wait border border-[#24324B] bg-[#101827] text-slate-300'
                    : preflight.approved
                      ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                      : 'bg-rose-500/90 text-white hover:bg-rose-500'
                }`}
              >
                {!quote || !preflight || loadingQuote
                  ? 'Syncing live QuoterV2 quote...'
                  : preflight.approved
                    ? 'Execute Guarded Swap (Multicall)'
                    : 'Attempt Swap (Expect On-Chain Revert)'}
              </button>
              <button
                onClick={() => {
                  setSymbolIn('USDT');
                  setSymbolOut('WHSK');
                  setAmountIn(String(policy.maxTradeUsd + 100));
                }}
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 font-mono text-xs text-amber-300 hover:bg-amber-500/20"
              >
                Test Oversized ($250)
              </button>
            </div>
          </div>

          {/* On-Chain Guardrail Checklist */}
          <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                {!quote || !preflight || loadingQuote ? (
                  <RefreshCw className="h-4 w-4 animate-spin text-sky-400" />
                ) : preflight.approved ? (
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                ) : (
                  <ShieldAlert className="h-4 w-4 text-rose-400" />
                )}
                AegisTradingVault Pre-Flight Invariants
              </h3>
              <span
                className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                  !quote || !preflight || loadingQuote
                    ? 'bg-sky-500/15 text-sky-300'
                    : preflight.approved
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {!quote || !preflight || loadingQuote
                  ? 'SYNCING'
                  : preflight.approved
                    ? 'ALL 6 CHECKS PASS'
                    : 'GUARDRAIL REVERT'}
              </span>
            </div>

            <div className="mt-3 space-y-2">
              {!quote || !preflight ? (
                <div className="rounded-lg border border-[#1A2538] bg-[#080D16] px-3.5 py-6 text-center font-mono text-xs text-slate-400">
                  Syncing live QuoterV2 quote from HashKey Chain Mainnet (eip155:177)...
                </div>
              ) : (
                preflight.checks.map((chk) => (
                  <div
                    key={chk.label}
                    className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${
                      chk.passed
                        ? 'border-[#1A2538] bg-[#080D16]'
                        : 'border-rose-500/40 bg-rose-950/25'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      {chk.passed ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <AlertOctagon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                      )}
                      <div>
                        <div className="font-medium text-slate-200">{chk.label}</div>
                        <div className="font-mono text-[11px] text-slate-400">{chk.detail}</div>
                      </div>
                    </div>
                    {!chk.passed && chk.revertSelector && (
                      <span className="shrink-0 rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] text-rose-300">
                        {chk.revertSelector}
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Right: SwapRouter02 Multicall ABI Inspector + Execution Audit Log */}
        <div className="space-y-4 lg:col-span-6">
          <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                <Code2 className="h-4 w-4 text-sky-400" />
                SwapRouter02.multicall Calldata Inspector
              </h3>
              <div className="flex rounded-md border border-[#1E2C44] bg-[#070B12] p-0.5 font-mono text-[11px]">
                {(
                  [
                    ['multicall', 'Router multicall()'],
                    ['vault', 'Vault executeGuardedSwap()'],
                    ['inner', 'Inner exactInputSingle()'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setCalldataTab(key)}
                    className={`rounded px-2 py-1 transition ${
                      calldataTab === key
                        ? 'bg-sky-500/20 text-sky-300'
                        : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-2.5 rounded-lg border border-sky-500/20 bg-sky-500/5 px-3 py-2 font-mono text-[11px] text-sky-200">
              HSKSwap V3 <strong>SwapRouter02</strong> (<code>0x2c16...D8F3</code>) omits{' '}
              <code>deadline</code> in <code>ExactInputSingleParams</code> — AegisTradingVault wraps
              it in <code>multicall(uint256 deadline, bytes[] data)</code> (selector{' '}
              <span className="text-emerald-300">0x5ae401dc</span>) with{' '}
              <code>recipient = address(vault)</code>.
            </div>

            {calldataBundle && (
              <div className="mt-3">
                <div className="flex items-center justify-between font-mono text-[11px] text-slate-400">
                  <span>
                    Target:{' '}
                    <span className="text-slate-200">
                      {calldataTab === 'vault'
                        ? HSK_ADDRESSES.demoVault
                        : HSK_ADDRESSES.swapRouter02}
                    </span>
                  </span>
                  <button
                    onClick={() =>
                      copyText(
                        'calldata',
                        calldataTab === 'multicall'
                          ? calldataBundle.routerMulticall
                          : calldataTab === 'vault'
                            ? calldataBundle.vaultExecuteGuardedSwap
                            : calldataBundle.innerExactInputSingle
                      )
                    }
                    className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
                  >
                    {copiedKey === 'calldata' ? (
                      <>
                        <Check className="h-3 w-3" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" /> Copy Hex
                      </>
                    )}
                  </button>
                </div>
                <pre className="mt-1.5 max-h-36 overflow-auto break-all whitespace-pre-wrap rounded-lg border border-[#1A2538] bg-[#060910] p-3 font-mono text-[11px] leading-relaxed text-sky-300">
                  {calldataTab === 'multicall'
                    ? calldataBundle.routerMulticall
                    : calldataTab === 'vault'
                      ? calldataBundle.vaultExecuteGuardedSwap
                      : calldataBundle.innerExactInputSingle}
                </pre>
              </div>
            )}
          </div>

          {/* Trade Simulation Audit Log */}
          <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                <Activity className="h-4 w-4 text-emerald-400" />
                Guarded Execution & Revert Log
              </h3>
              <span className="font-mono text-[11px] text-slate-500">
                {tradeLogs.length} events
              </span>
            </div>

            <div className="mt-3 space-y-2">
              {tradeLogs.map((log) => (
                <div
                  key={log.id}
                  className={`rounded-lg border px-3 py-2.5 text-xs ${
                    log.status === 'EXECUTED'
                      ? 'border-[#1A2538] bg-[#080D16]'
                      : 'border-rose-500/35 bg-rose-950/20'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          log.status === 'EXECUTED'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {log.status}
                      </span>
                      <span className="font-semibold text-slate-200">{log.pair}</span>
                    </div>
                    <span className="text-[11px] text-slate-500">{log.timestamp}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between font-mono text-[11px] text-slate-300">
                    <span>
                      {log.amountIn} →{' '}
                      <strong
                        className={
                          log.status === 'EXECUTED' ? 'text-emerald-300' : 'text-rose-400'
                        }
                      >
                        {log.amountOut}
                      </strong>
                    </span>
                    <span className="text-slate-500">sel: {log.multicallSelector}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">{log.detail}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
