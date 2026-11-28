import { useState } from 'react';
import { Layers, Shield, ShieldCheck, Zap } from 'lucide-react';
import { Track1TradingConsole } from './components/Track1TradingConsole';
import { Track2SettlementInspector } from './components/Track2SettlementInspector';
import { ArchitectureBlueprint } from './components/ArchitectureBlueprint';

type ActiveTab = 'track1' | 'track2' | 'architecture';

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('track1');
  const [signalHint, setSignalHint] = useState<string | null>(null);

  const handleRouteSignalToTrack1 = (rationale: string) => {
    setSignalHint(rationale);
    setActiveTab('track1');
  };

  return (
    <div className="min-h-screen">
      {/* Institutional Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-[#1A2538] bg-[#060910]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6">
          {/* Brand Identity */}
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/15 shadow-[0_0_20px_rgba(14,165,233,0.18)]">
              <Shield className="h-5 w-5 text-sky-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-display text-base font-bold tracking-tight text-white">
                  AegisHSK
                </h1>
                <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                  HSK CHAIN HORIZON · SEOUL
                </span>
              </div>
              <p className="font-mono text-[11px] text-slate-400">
                Non-Custodial AI Trading Vault &amp; x402 v2 / HSP A2A Settlement Terminal
              </p>
            </div>
          </div>

          {/* Operational Mode Switcher */}
          <nav className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#1A2538] bg-[#0A101B] p-1 font-mono text-xs">
            <button
              onClick={() => setActiveTab('track1')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                activeTab === 'track1'
                  ? 'bg-sky-500/20 font-semibold text-sky-200 shadow-inner'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Zap className="h-3.5 w-3.5 text-emerald-400" />
              Track 1 · Trading Guardrails
            </button>
            <button
              onClick={() => setActiveTab('track2')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                activeTab === 'track2'
                  ? 'bg-sky-500/20 font-semibold text-sky-200 shadow-inner'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 text-amber-400" />
              Track 2 · x402 &amp; HSP A2A
            </button>
            <button
              onClick={() => setActiveTab('architecture')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition ${
                activeTab === 'architecture'
                  ? 'bg-sky-500/20 font-semibold text-sky-200 shadow-inner'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="h-3.5 w-3.5 text-sky-400" />
              Architecture &amp; Contracts
            </button>
          </nav>
        </div>
      </header>

      {/* Active Workspace (all 3 views stay mounted via CSS visibility to preserve state & cached RPC quotes) */}
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <div className={activeTab === 'track1' ? 'block' : 'hidden'} aria-hidden={activeTab !== 'track1'}>
          <Track1TradingConsole
            incomingSignalHint={signalHint}
            onClearSignalHint={() => setSignalHint(null)}
          />
        </div>
        <div className={activeTab === 'track2' ? 'block' : 'hidden'} aria-hidden={activeTab !== 'track2'}>
          <Track2SettlementInspector onRouteSignalToTrack1={handleRouteSignalToTrack1} />
        </div>
        <div
          className={activeTab === 'architecture' ? 'block' : 'hidden'}
          aria-hidden={activeTab !== 'architecture'}
        >
          <ArchitectureBlueprint />
        </div>
      </main>

      {/* Institutional Status Footer */}
      <footer className="mt-8 border-t border-[#141E30] bg-[#060910] py-4">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 font-mono text-[11px] text-slate-500 sm:px-6">
          <span>
            AegisHSK · Dual-Track Submission (Track 1 AI Trading + Track 2 Agent Payments &amp; A2A
            Settlement)
          </span>
          <span>HashKey Chain Mainnet eip155:177 · Foundry + Viem + x402 v2 + HSP 8-Tool MCP</span>
        </div>
      </footer>
    </div>
  );
}

export default App;
