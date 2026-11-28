import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FileCode2,
  KeyRound,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  ALLOWLISTED_ALPHA_SELLER,
  type A2AScenario,
  DEMO_BUYER_ADDRESS,
  type FirewallConfig,
  type LiveA2ARunTrace,
  type X402Scheme,
  runLiveBrowserA2AFlow,
} from '../lib/x402Browser';

export function Track2SettlementInspector({
  onRouteSignalToTrack1,
}: {
  onRouteSignalToTrack1: (rationale: string) => void;
}) {
  const [scheme, setScheme] = useState<X402Scheme>('eip3009');
  const [firewallConfig, setFirewallConfig] = useState<FirewallConfig>({
    maxSingleUsd: 10,
    dailyBudgetUsd: 50,
    spentTodayUsd: 5,
    enforceAllowlist: true,
    allowedPayee: ALLOWLISTED_ALPHA_SELLER,
  });

  const [running, setRunning] = useState(false);
  const [trace, setTrace] = useState<LiveA2ARunTrace | null>(null);
  const [headerTab, setHeaderTab] = useState<'required' | 'signature' | 'response' | 'eip712'>(
    'eip712'
  );
  const [rawBase64Mode, setRawBase64Mode] = useState(false);

  const triggerScenario = async (scenario: A2AScenario) => {
    setRunning(true);
    const result = await runLiveBrowserA2AFlow({
      scenario,
      scheme,
      firewallConfig,
    });
    setTrace(result);
    if (result.outcome === 'SETTLED_200_OK') {
      setFirewallConfig((prev) => ({
        ...prev,
        spentTodayUsd: Number((prev.spentTodayUsd + 2.5).toFixed(2)),
      }));
      setHeaderTab('eip712');
    } else {
      setHeaderTab('required');
    }
    setRunning(false);
  };

  return (
    <div className="space-y-5">
      {/* Top Row: Buyer Firewall Controls + Live Action Deck */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Local Signing Firewall Configuration */}
        <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <Lock className="h-4 w-4 text-amber-400" />
              Local Signing Firewall Policy
            </h2>
            <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
              PRE-SIGN INTERCEPT
            </span>
          </div>

          <div className="mt-3 rounded-lg border border-[#1A2538] bg-[#070B12] px-3 py-2 font-mono text-[11px]">
            <div className="flex items-center justify-between text-slate-400">
              <span>Buyer Agent Signer (Demo Key):</span>
              <span className="text-sky-300">
                {DEMO_BUYER_ADDRESS.slice(0, 10)}...{DEMO_BUYER_ADDRESS.slice(-6)}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-slate-400">
              <span>Allowlisted Alpha Seller:</span>
              <span className="text-emerald-300">
                {firewallConfig.allowedPayee.slice(0, 10)}...{firewallConfig.allowedPayee.slice(-6)}
              </span>
            </div>
          </div>

          {/* Scheme Selector */}
          <div className="mt-3">
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              x402 v2 Authorization Scheme (Real Viem EIP-712)
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-2">
              <button
                onClick={() => setScheme('eip3009')}
                className={`rounded-lg border px-3 py-2 text-left transition ${
                  scheme === 'eip3009'
                    ? 'border-sky-500/60 bg-sky-500/15 text-white'
                    : 'border-[#1E2C44] bg-[#080D16] text-slate-400 hover:border-slate-600'
                }`}
              >
                <div className="font-mono text-xs font-semibold">EIP-3009</div>
                <div className="font-mono text-[10px] text-slate-400">TransferWithAuthorization</div>
              </button>
              <button
                onClick={() => setScheme('permit2')}
                className={`rounded-lg border px-3 py-2 text-left transition ${
                  scheme === 'permit2'
                    ? 'border-sky-500/60 bg-sky-500/15 text-white'
                    : 'border-[#1E2C44] bg-[#080D16] text-slate-400 hover:border-slate-600'
                }`}
              >
                <div className="font-mono text-xs font-semibold">Uniswap Permit2</div>
                <div className="font-mono text-[10px] text-slate-400">
                  PermitWitnessTransferFrom
                </div>
              </button>
            </div>
          </div>

          {/* Numeric Budgets */}
          <div className="mt-3 grid grid-cols-2 gap-2.5">
            <div className="rounded-lg border border-[#1E2C44] bg-[#070B12] p-2.5">
              <label className="font-mono text-[10px] uppercase text-slate-500">
                Max Single Spend (USD)
              </label>
              <input
                type="number"
                min="1"
                value={firewallConfig.maxSingleUsd}
                onChange={(e) =>
                  setFirewallConfig((p) => ({ ...p, maxSingleUsd: Math.max(1, Number(e.target.value)) }))
                }
                className="mt-0.5 w-full bg-transparent font-mono text-sm font-semibold text-white focus:outline-none"
              />
            </div>
            <div className="rounded-lg border border-[#1E2C44] bg-[#070B12] p-2.5">
              <label className="font-mono text-[10px] uppercase text-slate-500">
                24h Budget ({firewallConfig.spentTodayUsd.toFixed(1)} used)
              </label>
              <input
                type="number"
                min="5"
                value={firewallConfig.dailyBudgetUsd}
                onChange={(e) =>
                  setFirewallConfig((p) => ({
                    ...p,
                    dailyBudgetUsd: Math.max(1, Number(e.target.value)),
                  }))
                }
                className="mt-0.5 w-full bg-transparent font-mono text-sm font-semibold text-white focus:outline-none"
              />
            </div>
          </div>

          <label className="mt-3 flex cursor-pointer items-center justify-between rounded-lg border border-[#1A2538] bg-[#080D16] px-3 py-2 text-xs">
            <span className="text-slate-300">Enforce Strict Payee Allowlist</span>
            <input
              type="checkbox"
              checked={firewallConfig.enforceAllowlist}
              onChange={(e) =>
                setFirewallConfig((p) => ({ ...p, enforceAllowlist: e.target.checked }))
              }
              className="h-4 w-4 accent-sky-500"
            />
          </label>
        </div>

        {/* Live Interactive Trigger Deck */}
        <div className="flex flex-col justify-between rounded-xl border border-[#1A2538] bg-[#0C121D] p-4 lg:col-span-7">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                <KeyRound className="h-4 w-4 text-sky-400" />
                Live A2A HTTP 402 + HSP 8-Tool Settlement Runner
              </h2>
              <span className="font-mono text-[11px] text-slate-500">
                Target MCP: mcp-qa.hashkeymerchant.com (Local QA Sandbox Fallback)
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Executes an authentic in-browser <strong className="text-slate-200">x402 v2</strong>{' '}
              header round-trip with real <strong className="text-sky-300">viem EIP-712</strong>{' '}
              signing and signature recovery across all 8 HSP Agentic Payment MCP tools — guarded by
              the Local Signing Firewall before the private key is touched.
            </p>

            <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <button
                onClick={() => void triggerScenario('legitimate')}
                disabled={running}
                className="group flex flex-col justify-between rounded-xl border border-emerald-500/40 bg-emerald-500/12 p-3.5 text-left transition hover:border-emerald-400 hover:bg-emerald-500/20 disabled:opacity-50"
              >
                <div className="flex items-center justify-between">
                  <Sparkles className="h-4 w-4 text-emerald-400" />
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    HTTP 402 → 200
                  </span>
                </div>
                <div className="mt-3">
                  <div className="font-display text-sm font-semibold text-white">
                    Buy Alpha Signal
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-emerald-200/80">
                    $2.50 {scheme === 'permit2' ? 'USDC.e' : 'USDT'} · Allowlisted
                  </div>
                </div>
              </button>

              <button
                onClick={() => void triggerScenario('malicious-overbudget')}
                disabled={running}
                className="group flex flex-col justify-between rounded-xl border border-rose-500/40 bg-rose-500/12 p-3.5 text-left transition hover:border-rose-400 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <div className="flex items-center justify-between">
                  <ShieldAlert className="h-4 w-4 text-rose-400" />
                  <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] text-rose-300">
                    RED-TEAM TEST
                  </span>
                </div>
                <div className="mt-3">
                  <div className="font-display text-sm font-semibold text-white">
                    Test Malicious Request
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-rose-200/80">
                    $250 Drain → Unlisted Payee
                  </div>
                </div>
              </button>

              <button
                onClick={() => void triggerScenario('tampered-expiry')}
                disabled={running}
                className="group flex flex-col justify-between rounded-xl border border-amber-500/40 bg-amber-500/12 p-3.5 text-left transition hover:border-amber-400 hover:bg-amber-500/20 disabled:opacity-50"
              >
                <div className="flex items-center justify-between">
                  <AlertTriangle className="h-4 w-4 text-amber-400" />
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                    MITM TAMPER
                  </span>
                </div>
                <div className="mt-3">
                  <div className="font-display text-sm font-semibold text-white">
                    Test Tampered Payload
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-amber-200/80">
                    Amount Mismatch + Expired
                  </div>
                </div>
              </button>
            </div>
          </div>

          {/* Outcome Status Banner */}
          {trace ? (
            <div
              className={`mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 ${
                trace.outcome === 'SETTLED_200_OK'
                  ? 'border-emerald-500/40 bg-emerald-500/10'
                  : 'border-rose-500/50 bg-rose-950/35'
              }`}
            >
              <div className="flex items-center gap-2.5">
                {trace.outcome === 'SETTLED_200_OK' ? (
                  <ShieldCheck className="h-5 w-5 text-emerald-400" />
                ) : (
                  <XCircle className="h-5 w-5 text-rose-400" />
                )}
                <div>
                  <div className="font-mono text-xs font-bold text-white">
                    {trace.outcome === 'SETTLED_200_OK'
                      ? `SETTLED ON eip155:177 · EIP-712 RECOVERED & VERIFIED (${trace.scheme.toUpperCase()})`
                      : 'BLOCKED BY LOCAL SIGNING FIREWALL · PRIVATE KEY NEVER INVOKED'}
                  </div>
                  <div className="font-mono text-[11px] text-slate-300">
                    {trace.outcome === 'SETTLED_200_OK'
                      ? `Tx Ref: ${trace.txHash?.slice(0, 22)}... · Risk Score: ${trace.firewall.riskScore}/100`
                      : `Blocked (${trace.firewall.blockedReasons.length} rule violations) · Risk Score: ${trace.firewall.riskScore}/100`}
                  </div>
                </div>
              </div>

              {trace.explorerUrl && (
                <a
                  href={trace.explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 font-mono text-[11px] text-emerald-200 hover:bg-emerald-500/25"
                >
                  Blockscout Receipt <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          ) : (
            <div className="mt-4 rounded-lg border border-dashed border-[#24324B] bg-[#080D16] px-4 py-3 text-center font-mono text-xs text-slate-500">
              Select a scenario above to execute live EIP-712 signing, Local Signing Firewall audit,
              and 8-step HSP MCP trace.
            </div>
          )}
        </div>
      </div>

      {/* Results Area (Rendered once a trace runs) */}
      {trace && (
        <>
          {/* Unlocked Alpha Signal Card (Bridges Track 2 -> Track 1!) */}
          {trace.deliveredSignal && (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-500/35 bg-gradient-to-r from-emerald-950/35 via-[#0C121D] to-sky-950/25 p-4">
              <div className="max-w-3xl">
                <div className="flex items-center gap-2 font-mono text-[11px] text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>HTTP 200 OK · UNLOCKED ALPHA SIGNAL ({trace.deliveredSignal.signalId})</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  <span className="font-display text-base font-bold text-white">
                    {trace.deliveredSignal.pair} →{' '}
                    <span className="text-emerald-400">{trace.deliveredSignal.action}</span>
                  </span>
                  <span className="rounded bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] text-sky-300">
                    Confidence {(trace.deliveredSignal.confidence * 100).toFixed(0)}%
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-300">{trace.deliveredSignal.rationale}</p>
              </div>

              <button
                onClick={() => onRouteSignalToTrack1(trace.deliveredSignal!.rationale)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 font-mono text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
              >
                Route to Track 1 Vault <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Split View: Firewall + 8-Step HSP Timeline | x402 v2 Headers & EIP-712 Proof */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left: Firewall Audit + 8-Step HSP Timeline */}
            <div className="space-y-4 lg:col-span-6">
              {/* Firewall Diagnostic Matrix */}
              <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-sm font-semibold text-white">
                    Signing Firewall Audit Diagnostics
                  </h3>
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                      trace.firewall.allowed
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {trace.firewall.allowed ? 'APPROVED' : 'DENIED'} · RISK {trace.firewall.riskScore}
                  </span>
                </div>
                <div className="mt-3 space-y-1.5">
                  {trace.firewall.checks.map((c) => (
                    <div
                      key={c.ruleId}
                      className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 text-xs ${
                        c.passed
                          ? 'border-[#1A2538] bg-[#080D16]'
                          : 'border-rose-500/45 bg-rose-950/25'
                      }`}
                    >
                      {c.passed ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                      )}
                      <div>
                        <div className="font-medium text-slate-200">{c.label}</div>
                        <div className="font-mono text-[11px] text-slate-400">{c.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* 8-Step HSP MCP Pipeline Timeline */}
              <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-sm font-semibold text-white">
                    HSP 8-Tool Agentic Payment MCP Trace
                  </h3>
                  <span className="font-mono text-[10px] text-slate-400">
                    local-qa-sandbox transport
                  </span>
                </div>

                <div className="mt-3 space-y-1.5">
                  {trace.hspSteps.map((st) => (
                    <div
                      key={st.step}
                      className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                        st.status === 'completed'
                          ? 'border-[#1A2538] bg-[#080D16]'
                          : st.status === 'blocked'
                            ? 'border-rose-500/50 bg-rose-950/30'
                            : 'border-[#141D2D] bg-[#070B12] opacity-55'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <span
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold ${
                            st.status === 'completed'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : st.status === 'blocked'
                                ? 'bg-rose-500/25 text-rose-300'
                                : 'bg-slate-800 text-slate-500'
                          }`}
                        >
                          {st.step}
                        </span>
                        <div>
                          <div className="font-mono text-xs font-semibold text-sky-300">
                            {st.tool}
                          </div>
                          <div className="text-[11px] text-slate-400">{st.summary}</div>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500">
                        {st.status === 'completed' ? `${st.latencyMs}ms` : st.status.toUpperCase()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right: x402 v2 Base64 Header & Cryptographic EIP-712 Inspector */}
            <div className="rounded-xl border border-[#1A2538] bg-[#0C121D] p-4 lg:col-span-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                  <FileCode2 className="h-4 w-4 text-sky-400" />
                  x402 v2 Headers & EIP-712 Proof Inspector
                </h3>
                {headerTab !== 'eip712' && (
                  <button
                    onClick={() => setRawBase64Mode((v) => !v)}
                    className="rounded border border-[#24324B] bg-[#080D16] px-2.5 py-1 font-mono text-[11px] text-sky-300 hover:border-sky-500/50"
                  >
                    {rawBase64Mode ? 'View Decoded JSON' : 'View Raw Base64'}
                  </button>
                )}
              </div>

              {/* Tabs */}
              <div className="mt-3 flex flex-wrap gap-1.5 font-mono text-[11px]">
                {(
                  [
                    ['required', '402 PAYMENT-REQUIRED'],
                    ['eip712', 'EIP-712 Proof'],
                    ['signature', 'PAYMENT-SIGNATURE'],
                    ['response', '200 PAYMENT-RESPONSE'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => setHeaderTab(id)}
                    className={`rounded-md border px-2.5 py-1.5 transition ${
                      headerTab === id
                        ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                        : 'border-[#1E2C44] bg-[#080D16] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Inspector Body */}
              <div className="mt-3">
                {headerTab === 'eip712' ? (
                  trace.cryptoProof ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 font-mono text-[11px] text-emerald-200">
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        <span>
                          viem <code>verifyTypedData()</code> ==={' '}
                          <strong>{String(trace.cryptoProof.verified)}</strong>
                        </span>
                        {trace.scheme === 'permit2' && (
                          <span className="ml-auto rounded bg-sky-500/20 px-2 py-0.5 text-[10px] text-sky-200">
                            Permit2: NO domain.version ✓ · Witness(to,validAfter) ✓
                          </span>
                        )}
                      </div>
                      <div className="rounded-lg border border-[#1A2538] bg-[#060910] p-3 font-mono text-[11px]">
                        <div className="text-slate-500">PRIMARY TYPE</div>
                        <div className="text-sky-300">{trace.cryptoProof.primaryType}</div>
                        <div className="mt-2 text-slate-500">RECOVERED SIGNER</div>
                        <div className="text-emerald-300">{trace.cryptoProof.signer}</div>
                        <div className="mt-2 text-slate-500">EIP-712 TYPED DATA DIGEST</div>
                        <div className="break-all text-slate-300">{trace.cryptoProof.digest}</div>
                        <div className="mt-2 text-slate-500">65-BYTE ECDSA SIGNATURE</div>
                        <div className="break-all text-amber-300">{trace.cryptoProof.signature}</div>
                      </div>
                      <pre className="max-h-64 overflow-auto rounded-lg border border-[#1A2538] bg-[#060910] p-3 font-mono text-[11px] leading-relaxed text-slate-300">
                        {JSON.stringify(
                          {
                            domain: trace.cryptoProof.domain,
                            message: trace.cryptoProof.message,
                          },
                          null,
                          2
                        )}
                      </pre>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-rose-500/40 bg-rose-950/25 p-4 font-mono text-xs text-rose-200">
                      NO SIGNATURE GENERATED — Local Signing Firewall halted execution prior to
                      invoking private key.
                    </div>
                  )
                ) : headerTab === 'required' ? (
                  <pre className="max-h-[420px] overflow-auto break-all whitespace-pre-wrap rounded-lg border border-[#1A2538] bg-[#060910] p-3 font-mono text-[11px] leading-relaxed text-sky-200">
                    {rawBase64Mode
                      ? trace.paymentRequiredRaw
                      : JSON.stringify(trace.paymentRequiredJson, null, 2)}
                  </pre>
                ) : headerTab === 'signature' ? (
                  trace.paymentSignatureJson ? (
                    <pre className="max-h-[420px] overflow-auto break-all whitespace-pre-wrap rounded-lg border border-[#1A2538] bg-[#060910] p-3 font-mono text-[11px] leading-relaxed text-amber-200">
                      {rawBase64Mode
                        ? trace.paymentSignatureRaw
                        : JSON.stringify(trace.paymentSignatureJson, null, 2)}
                    </pre>
                  ) : (
                    <div className="rounded-lg border border-rose-500/35 bg-rose-950/20 p-4 font-mono text-xs text-rose-300">
                      PAYMENT-SIGNATURE header was NOT emitted (request blocked by Signing
                      Firewall).
                    </div>
                  )
                ) : trace.paymentResponseJson ? (
                  <pre className="max-h-[420px] overflow-auto break-all whitespace-pre-wrap rounded-lg border border-[#1A2538] bg-[#060910] p-3 font-mono text-[11px] leading-relaxed text-emerald-200">
                    {rawBase64Mode
                      ? trace.paymentResponseRaw
                      : JSON.stringify(trace.paymentResponseJson, null, 2)}
                  </pre>
                ) : (
                  <div className="rounded-lg border border-[#1A2538] bg-[#080D16] p-4 font-mono text-xs text-slate-400">
                    No HTTP 200 PAYMENT-RESPONSE receipt (settlement aborted).
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
