import http from 'node:http';
import { parseUnits } from 'viem';
import { HASHKEY_MAINNET } from './config/chains.js';
import { LocalSigningFirewall } from './firewall/signingFirewall.js';
import { HspMcpClient } from './hsp/mcpClient.js';
import { HskSwapV3Client, buildGuardedSwapCalldata } from './trading/hskSwapClient.js';
import {
  DEFAULT_VAULT_RISK_POLICY,
  evaluateTradeGuardrails,
  parseConversationalRiskCommand,
} from './trading/riskController.js';
import { executeBuyerA2APaymentFlow, startX402SellerServer } from './x402/a2aOrchestrator.js';

const PORT = Number(process.env.AEGIS_API_PORT ?? 3001);
const DEMO_BUYER_PK =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const;
const DEMO_SELLER_ADDR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const DEMO_VAULT_ADDR = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const;

const hskClient = new HskSwapV3Client();
let currentPolicy = { ...DEFAULT_VAULT_RISK_POLICY };

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    sendJson(res, 200, { ok: true });
    return;
  }

  try {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);

    if (url.pathname === '/api/health') {
      sendJson(res, 200, { status: 'ok', service: 'aegis-hsk-agent-engine', chainId: 177 });
      return;
    }

    if (url.pathname === '/api/quote' && req.method === 'GET') {
      const symbolIn = (url.searchParams.get('symbolIn') ?? 'USDT') as 'WHSK' | 'USDT' | 'USDC.e';
      const symbolOut = (url.searchParams.get('symbolOut') ?? 'WHSK') as 'WHSK' | 'USDT' | 'USDC.e';
      const amount = url.searchParams.get('amount') ?? '100';
      const decimals = HASHKEY_MAINNET.tokens[symbolIn].decimals;
      const quote = await hskClient.quoteExactInputSingle({
        symbolIn,
        symbolOut,
        amountInAtomic: parseUnits(amount, decimals),
        fee: 3000,
      });
      const calldata = buildGuardedSwapCalldata({
        vaultAddress: DEMO_VAULT_ADDR,
        tokenIn: quote.tokenIn,
        tokenOut: quote.tokenOut,
        fee: 3000,
        amountInAtomic: BigInt(quote.amountInAtomic),
        quotedAmountOutAtomic: BigInt(quote.amountOutAtomic),
        maxSlippageBps: currentPolicy.maxSlippageBps,
        deadline: Math.floor(Date.now() / 1000) + 300,
      });
      const preflight = evaluateTradeGuardrails({
        policy: currentPolicy,
        tradeNotionalUsd: Number(amount) * HASHKEY_MAINNET.tokens[symbolIn].referencePriceUsd,
        feeTier: 3000,
        estimatedPriceImpactBps: quote.estimatedPriceImpactBps,
      });
      sendJson(res, 200, { quote, calldata, preflight, policy: currentPolicy });
      return;
    }

    if (url.pathname === '/api/risk/command' && req.method === 'POST') {
      const body = await readBody(req);
      const parsed = parseConversationalRiskCommand(String(body.command ?? ''), currentPolicy);
      currentPolicy = parsed.nextPolicy;
      sendJson(res, 200, parsed);
      return;
    }

    if (url.pathname === '/api/a2a/demo' && req.method === 'POST') {
      const body = await readBody(req);
      const malicious = Boolean(body.malicious);
      const scheme = body.scheme === 'permit2' ? 'permit2' : 'eip3009';

      const hspClient = new HspMcpClient({ forceLocalSandbox: true });
      const firewall = new LocalSigningFirewall({
        maxSingleSpendAtomic: 10_000_000n,
        dailyBudgetAtomic: 50_000_000n,
        allowedPayees: [DEMO_SELLER_ADDR],
        enforcePayeeAllowlist: true,
        allowedAssets: [HASHKEY_MAINNET.tokens.USDT.address, HASHKEY_MAINNET.tokens['USDC.e'].address],
        allowedNetworks: ['eip155:177', 'eip155:133', 'eip155:11155111'],
        maxValidityWindowSeconds: 3600,
        minRemainingValiditySeconds: 30,
      });

      const seller = await startX402SellerServer(
        {
          sellerAddress: malicious
            ? '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc'
            : DEMO_SELLER_ADDR,
          priceAtomic: malicious ? '250000000' : '2500000',
          scheme,
        },
        hspClient
      );

      try {
        const result = await executeBuyerA2APaymentFlow({
          resourceUrl: seller.url,
          buyerPrivateKey: DEMO_BUYER_PK,
          firewall,
          hspClient,
          preferredScheme: scheme,
        });
        sendJson(res, 200, result);
      } finally {
        await seller.close();
      }
      return;
    }

    sendJson(res, 404, { error: 'Route not found' });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[AegisHSK Agent Engine] listening on http://127.0.0.1:${PORT}`);
});
