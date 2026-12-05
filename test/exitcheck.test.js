import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateTokenAccounts,
  buildReport,
  createClient,
  estimateExit,
  isValidSolanaAddress,
  parseCoinGeckoTokens,
  sampleReport,
  WRAPPED_SOL,
} from "../src/exitcheck.js";
import { createAppServer } from "../server.js";

const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

test("address validation accepts real keys and rejects junk", () => {
  assert.equal(isValidSolanaAddress(WALLET), true);
  assert.equal(isValidSolanaAddress(WRAPPED_SOL), true);
  assert.equal(isValidSolanaAddress("not-an-address"), false);
  assert.equal(isValidSolanaAddress(""), false);
  assert.equal(isValidSolanaAddress("11111111111111111111111111111111"), true); // system program
});

test("exit model: deep pool ~no haircut, thin pool heavy haircut, no pool unknown", () => {
  const deep = estimateExit(1_000, 10_000_000);
  assert.ok(deep.haircut < 0.001);
  const thin = estimateExit(500, 1_000);
  assert.equal(thin.realizableUsd, 250);
  assert.equal(thin.haircut, 0.5);
  assert.equal(estimateExit(500, null).realizableUsd, null);
  assert.equal(estimateExit(0, 1_000).realizableUsd, 0);
});

test("token accounts aggregate by mint and drop zero balances", () => {
  const rpc = {
    value: [
      { account: { data: { parsed: { info: { mint: "MintA", tokenAmount: { uiAmountString: "1.5", decimals: 6 } } } } } },
      { account: { data: { parsed: { info: { mint: "MintA", tokenAmount: { uiAmountString: "2.5", decimals: 6 } } } } } },
      { account: { data: { parsed: { info: { mint: "MintB", tokenAmount: { uiAmountString: "0", decimals: 6 } } } } } },
    ],
  };
  assert.deepEqual(aggregateTokenAccounts([rpc]), [{ mint: "MintA", amount: 4, decimals: 6 }]);
});

test("CoinGecko multi-token payload parses price, reserve and top pool", () => {
  const markets = parseCoinGeckoTokens({
    data: [{
      id: "solana_MintA", type: "token",
      attributes: { address: "MintA", name: "Alpha", symbol: "ALP", price_usd: "2.5", total_reserve_in_usd: "12000", volume_usd: { h24: "900" } },
      relationships: { top_pools: { data: [{ id: "solana_PoolA", type: "pool" }] } },
    }],
    included: [{ id: "solana_PoolA", type: "pool", attributes: { name: "ALP / SOL", address: "PoolA", reserve_in_usd: "8000", volume_usd: { h24: "700" } } }],
  });
  const market = markets.get("MintA");
  assert.equal(market.priceUsd, 2.5);
  assert.equal(market.topPool.reserveUsd, 8000);
});

test("report totals, flags and leaks are internally consistent", () => {
  const report = buildReport({
    wallet: WALLET,
    source: "test",
    checkedAt: new Date().toISOString(),
    holdings: [
      { mint: "A", amount: 100, symbol: "AAA", priceUsd: 10, totalReserveUsd: 1_000_000, topPool: { reserveUsd: 1_000_000 } },
      { mint: "B", amount: 1_000, symbol: "BBB", priceUsd: 0.5, totalReserveUsd: 800, topPool: { reserveUsd: 800 } },
      { mint: "C", amount: 10, symbol: "CCC", priceUsd: null, totalReserveUsd: null, topPool: null },
    ],
  });
  assert.equal(report.totals.paperValueUsd, 1500);
  assert.ok(report.totals.realizableUsd < 1500);
  assert.equal(report.totals.trappedCount, 1); // BBB trapped; CCC has no measurable value
  assert.equal(report.biggestLeaks[0].symbol, "BBB");
  assert.equal(report.holdings[0].symbol, "AAA");
});

test("sample report is labelled and shows a real penalty", () => {
  const report = sampleReport();
  assert.equal(report.source, "sample");
  assert.ok(report.totals.penaltyUsd > 100);
  assert.ok(report.totals.trappedCount >= 2);
});

test("client checkWallet wires Solana RPC to CoinGecko pricing", async () => {
  const calls = [];
  const fetchFn = async (url, options = {}) => {
    calls.push(String(url));
    if (String(url).includes("api.mainnet-beta")) {
      const { method, params } = JSON.parse(options.body);
      const isClassic = params?.[1]?.programId?.startsWith("Tokenkeg");
      const result =
        method === "getBalance"
          ? { value: 2_000_000_000 }
          : isClassic
            ? { value: [{ account: { data: { parsed: { info: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", tokenAmount: { uiAmountString: "100", decimals: 6 } } } } } }] }
            : { value: [] };
      return { ok: true, json: async () => ({ result }) };
    }
    return {
      ok: true,
      json: async () => ({
        data: [
          { attributes: { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", name: "USD Coin", symbol: "USDC", price_usd: "1", total_reserve_in_usd: "1000000" }, relationships: { top_pools: { data: [] } } },
          { attributes: { address: WRAPPED_SOL, name: "Wrapped SOL", symbol: "SOL", price_usd: "150", total_reserve_in_usd: "9000000" }, relationships: { top_pools: { data: [] } } },
        ],
        included: [],
      }),
    };
  };
  const client = createClient({ fetchFn, env: {} });
  const report = await client.checkWallet(WALLET);
  assert.equal(report.totals.paperValueUsd, 400); // 100 USDC + 2 SOL at $150
  assert.ok(calls.some((u) => u.includes("/networks/solana/tokens/multi/")));
});

test("server serves health, sample and the page", async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    const sample = await (await fetch(`${base}/api/sample`)).json();
    assert.equal(sample.source, "sample");
    const page = await (await fetch(`${base}/`)).text();
    assert.match(page, /ExitCheck/);
    assert.match(page, /CoinGecko API/);
    const bad = await fetch(`${base}/api/check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: "nope" }),
    });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});
