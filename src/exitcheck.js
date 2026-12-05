// ExitCheck core: Solana wallet holdings + CoinGecko onchain pricing/liquidity
// -> an honest estimate of what each position could realise on exit.

export const WRAPPED_SOL = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function isValidSolanaAddress(address) {
  if (typeof address !== "string") return false;
  const value = address.trim();
  if (value.length < 32 || value.length > 44) return false;
  // Decode base58 and require exactly 32 bytes (a Solana public key).
  const bytes = [0];
  for (const char of value) {
    const digit = BASE58.indexOf(char);
    if (digit === -1) return false;
    let carry = digit;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  while (leadingZeros < value.length && value[leadingZeros] === "1") leadingZeros++;
  const valueBytes = bytes.length === 1 && bytes[0] === 0 ? 0 : bytes.length;
  return leadingZeros + valueBytes === 32;
}

/**
 * Constant-product exit estimate.
 * Selling a position worth `valueUsd` at spot into a pool whose total reserve
 * is `reserveUsd` (roughly half of it on the quote side) realises about
 *   quoteSide * value / (quoteSide + value).
 * Concentrated-liquidity pools and multi-pool routing differ, so this is a
 * deliberately conservative estimate, never a quote.
 */
export function estimateExit(valueUsd, reserveUsd) {
  if (!Number.isFinite(valueUsd) || valueUsd <= 0) {
    return { realizableUsd: 0, penaltyUsd: 0, haircut: 0 };
  }
  if (!Number.isFinite(reserveUsd) || reserveUsd <= 0) {
    return { realizableUsd: null, penaltyUsd: null, haircut: null };
  }
  const quoteSide = reserveUsd / 2;
  const realizableUsd = (quoteSide * valueUsd) / (quoteSide + valueUsd);
  return {
    realizableUsd,
    penaltyUsd: valueUsd - realizableUsd,
    haircut: 1 - realizableUsd / valueUsd,
  };
}

export function classifyHolding(holding) {
  const flags = [];
  if (holding.priceUsd == null || holding.reserveUsd == null) flags.push("no-market");
  if (holding.haircut != null && holding.haircut >= 0.15) flags.push("trapped");
  else if (holding.haircut != null && holding.haircut >= 0.02) flags.push("costly");
  else if (holding.haircut != null) flags.push("easy");
  if (holding.valueUsd != null && holding.valueUsd > 0 && holding.valueUsd < 1) flags.push("dust");
  return flags;
}

const num = (v) => {
  const n = typeof v === "string" ? Number(v) : v;
  return Number.isFinite(n) ? n : null;
};

/** Aggregate parsed Solana token accounts into one row per mint. */
export function aggregateTokenAccounts(rpcResults) {
  const byMint = new Map();
  for (const result of rpcResults) {
    for (const entry of result?.value ?? []) {
      const info = entry?.account?.data?.parsed?.info;
      if (!info?.mint) continue;
      const amount = num(info.tokenAmount?.uiAmountString ?? info.tokenAmount?.uiAmount);
      if (!amount || amount <= 0) continue;
      const existing = byMint.get(info.mint) ?? {
        mint: info.mint,
        amount: 0,
        decimals: info.tokenAmount?.decimals ?? null,
      };
      existing.amount += amount;
      byMint.set(info.mint, existing);
    }
  }
  return [...byMint.values()];
}

/** Normalise a CoinGecko /onchain tokens/multi response into a mint -> market map. */
export function parseCoinGeckoTokens(payload) {
  const pools = new Map();
  for (const item of payload?.included ?? []) {
    if (item?.type === "pool") pools.set(item.id, item.attributes ?? {});
  }
  const markets = new Map();
  for (const token of payload?.data ?? []) {
    const a = token.attributes ?? {};
    if (!a.address) continue;
    const topPoolRef = token.relationships?.top_pools?.data?.[0];
    const topPool = topPoolRef ? pools.get(topPoolRef.id) : null;
    markets.set(a.address, {
      name: a.name ?? null,
      symbol: a.symbol ?? null,
      imageUrl: a.image_url ?? null,
      priceUsd: num(a.price_usd),
      totalReserveUsd: num(a.total_reserve_in_usd),
      volume24hUsd: num(a.volume_usd?.h24),
      marketCapUsd: num(a.market_cap_usd),
      priceChange24h: num(a.price_change_percentage?.h24),
      topPool: topPool
        ? {
            name: topPool.name ?? null,
            address: topPool.address ?? null,
            reserveUsd: num(topPool.reserve_in_usd),
            volume24hUsd: num(topPool.volume_usd?.h24),
            createdAt: topPool.pool_created_at ?? null,
          }
        : null,
    });
  }
  return markets;
}

export function buildReport({ wallet, holdings, source, checkedAt, truncatedMints = 0 }) {
  const rows = holdings.map((h) => {
    const valueUsd = h.priceUsd != null ? h.amount * h.priceUsd : null;
    const reserveUsd = h.topPool?.reserveUsd ?? h.totalReserveUsd ?? null;
    const exit = valueUsd != null ? estimateExit(valueUsd, reserveUsd) : { realizableUsd: null, penaltyUsd: null, haircut: null };
    const row = { ...h, valueUsd, reserveUsd, ...exit };
    row.flags = classifyHolding(row);
    row.verdict = verdictFor(row);
    return row;
  });
  rows.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));

  const paperValueUsd = sum(rows.map((r) => r.valueUsd));
  const realizableUsd = sum(rows.map((r) => r.realizableUsd));
  const penaltyUsd = sum(rows.map((r) => r.penaltyUsd));
  const unknownValueUsd = sum(rows.filter((r) => r.valueUsd != null && r.realizableUsd == null).map((r) => r.valueUsd));
  const trapped = rows.filter(
    (r) => (r.flags.includes("trapped") || r.flags.includes("no-market")) && (r.valueUsd ?? 0) >= 1,
  );
  const top = rows[0];

  return {
    wallet,
    source,
    checkedAt,
    truncatedMints,
    holdings: rows,
    totals: {
      paperValueUsd,
      realizableUsd,
      penaltyUsd,
      unknownValueUsd,
      penaltyShare: paperValueUsd > 0 ? penaltyUsd / paperValueUsd : 0,
      trappedCount: trapped.length,
      trappedValueUsd: sum(trapped.map((r) => r.valueUsd)),
      dustCount: rows.filter((r) => r.flags.includes("dust")).length,
      holdingCount: rows.length,
      topHoldingShare: top && paperValueUsd > 0 ? (top.valueUsd ?? 0) / paperValueUsd : 0,
      topHoldingSymbol: top?.symbol ?? null,
    },
    biggestLeaks: [...rows]
      .filter((r) => r.penaltyUsd >= 0.5)
      .sort((a, b) => b.penaltyUsd - a.penaltyUsd)
      .slice(0, 3)
      .map((r) => ({ symbol: r.symbol, mint: r.mint, penaltyUsd: r.penaltyUsd, haircut: r.haircut })),
  };
}

function verdictFor(row) {
  if (row.flags.includes("no-market")) return "No live market found — treat this value as locked until a pool exists.";
  if (row.flags.includes("trapped")) return "Thin pool: selling it all at once would move the price hard. Exit in slices, or not at all.";
  if (row.flags.includes("costly")) return "Exit is possible, but the pool will take a visible cut.";
  if (row.flags.includes("dust")) return "Dust. Worth less than the attention it takes to manage.";
  return "Deep enough pool for a clean exit at this size.";
}

const sum = (values) => values.reduce((acc, v) => acc + (Number.isFinite(v) ? v : 0), 0);

export function createClient({ fetchFn = fetch, env = process.env } = {}) {
  const proKey = env.COINGECKO_API_KEY?.trim();
  const demoKey = env.COINGECKO_DEMO_API_KEY?.trim();
  // With a key: CoinGecko API onchain endpoints (Analyst/Lite/Pro or Demo).
  // Keyless: GeckoTerminal's public API — CoinGecko's onchain product, same
  // response schema — so judges can run the demo with zero setup.
  const hasKey = Boolean(proKey || demoKey);
  const cgBase = proKey
    ? "https://pro-api.coingecko.com/api/v3"
    : demoKey
      ? "https://api.coingecko.com/api/v3"
      : "https://api.geckoterminal.com/api/v2";
  const onchainPrefix = hasKey ? "/onchain/networks/solana" : "/networks/solana";
  const cgHeaders = proKey
    ? { "x-cg-pro-api-key": proKey }
    : demoKey
      ? { "x-cg-demo-api-key": demoKey }
      : {};
  const rpcUrl = env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
  const mode = proKey ? "coingecko-pro" : demoKey ? "coingecko-demo" : "geckoterminal-public";

  async function rpc(method, params) {
    const res = await fetchFn(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!res.ok) throw new Error(`Solana RPC failed (${res.status}). Try again in a moment.`);
    const payload = await res.json();
    if (payload.error) throw new Error(`Solana RPC error: ${payload.error.message ?? "unknown"}`);
    return payload.result;
  }

  async function coinGecko(path) {
    const res = await fetchFn(`${cgBase}${path}`, { headers: cgHeaders });
    if (res.status === 429) {
      throw new Error("CoinGecko rate limit hit. Wait a minute, or add a CoinGecko API key in .env (see .env.example).");
    }
    if (!res.ok) throw new Error(`CoinGecko request failed (${res.status}).`);
    return res.json();
  }

  async function fetchMarkets(mints) {
    const markets = new Map();
    for (let i = 0; i < mints.length; i += 30) {
      const batch = mints.slice(i, i + 30);
      const payload = await coinGecko(
        `${onchainPrefix}/tokens/multi/${batch.join(",")}?include=top_pools`,
      );
      for (const [mint, market] of parseCoinGeckoTokens(payload)) markets.set(mint, market);
    }
    return markets;
  }

  async function checkWallet(wallet) {
    if (!isValidSolanaAddress(wallet)) throw new Error("That does not look like a Solana wallet address.");
    const [balance, classic, token2022] = await Promise.all([
      rpc("getBalance", [wallet]),
      rpc("getTokenAccountsByOwner", [wallet, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }]),
      rpc("getTokenAccountsByOwner", [wallet, { programId: TOKEN_2022_PROGRAM }, { encoding: "jsonParsed" }]),
    ]);
    const solAmount = (balance?.value ?? 0) / 1e9;
    let tokenHoldings = aggregateTokenAccounts([classic, token2022]).filter((h) => h.mint !== WRAPPED_SOL);
    const truncatedMints = Math.max(0, tokenHoldings.length - 90);
    tokenHoldings = tokenHoldings.slice(0, 90);

    const mints = [...tokenHoldings.map((h) => h.mint), ...(solAmount > 0 ? [WRAPPED_SOL] : [])];
    const markets = mints.length ? await fetchMarkets(mints) : new Map();

    const holdings = tokenHoldings.map((h) => ({ ...h, ...(markets.get(h.mint) ?? emptyMarket()) }));
    if (solAmount > 0) {
      holdings.push({
        mint: WRAPPED_SOL,
        amount: solAmount,
        decimals: 9,
        native: true,
        ...(markets.get(WRAPPED_SOL) ?? emptyMarket()),
        name: "Solana",
        symbol: "SOL",
      });
    }
    return buildReport({
      wallet,
      holdings,
      source: mode,
      checkedAt: new Date().toISOString(),
      truncatedMints,
    });
  }

  async function tokenInfo(mint) {
    if (!isValidSolanaAddress(mint)) throw new Error("Invalid token address.");
    const payload = await coinGecko(`${onchainPrefix}/tokens/${mint}/info`);
    const a = payload?.data?.attributes ?? {};
    return {
      mint,
      name: a.name ?? null,
      symbol: a.symbol ?? null,
      gtScore: num(a.gt_score),
      gtVerified: a.gt_verified ?? null,
      holders: a.holders?.count ?? null,
      top10HolderShare: num(a.holders?.distribution_percentage?.top_10),
      mintAuthority: a.mint_authority ?? null,
      freezeAuthority: a.freeze_authority ?? null,
      isHoneypot: a.is_honeypot ?? null,
    };
  }

  return { checkWallet, tokenInfo, mode };
}

function emptyMarket() {
  return {
    name: null, symbol: null, imageUrl: null, priceUsd: null,
    totalReserveUsd: null, volume24hUsd: null, marketCapUsd: null,
    priceChange24h: null, topPool: null,
  };
}

/** Clearly-labelled sample so the product is understandable before any API call. */
export function sampleReport() {
  const holdings = [
    { mint: WRAPPED_SOL, amount: 4.2, decimals: 9, native: true, name: "Solana", symbol: "SOL", priceUsd: 172.4, totalReserveUsd: 480_000_000, volume24hUsd: 910_000_000, topPool: { name: "SOL / USDC", address: null, reserveUsd: 96_000_000, volume24hUsd: 210_000_000 } },
    { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: 850, decimals: 6, name: "USD Coin", symbol: "USDC", priceUsd: 1, totalReserveUsd: 390_000_000, volume24hUsd: 640_000_000, topPool: { name: "USDC / SOL", address: null, reserveUsd: 88_000_000, volume24hUsd: 190_000_000 } },
    { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", amount: 2_400_000, decimals: 5, name: "Bonk", symbol: "BONK", priceUsd: 0.000021, totalReserveUsd: 18_000_000, volume24hUsd: 42_000_000, topPool: { name: "BONK / SOL", address: null, reserveUsd: 3_900_000, volume24hUsd: 9_800_000 } },
    { mint: "SampleMoon111111111111111111111111111111111", amount: 1_800_000, decimals: 6, name: "Sample Moon", symbol: "SMOON", priceUsd: 0.00042, totalReserveUsd: 6_000, volume24hUsd: 1_150, topPool: { name: "SMOON / SOL", address: null, reserveUsd: 6_000, volume24hUsd: 1_150 } },
    { mint: "SampleDead111111111111111111111111111111111", amount: 950_000, decimals: 6, name: "Sample Dead", symbol: "SDEAD", priceUsd: 0.00031, totalReserveUsd: 620, volume24hUsd: 18, topPool: { name: "SDEAD / SOL", address: null, reserveUsd: 620, volume24hUsd: 18 } },
    { mint: "SampleDust111111111111111111111111111111111", amount: 12, decimals: 6, name: "Sample Dust", symbol: "SDUST", priceUsd: 0.02, totalReserveUsd: 54_000, volume24hUsd: 900, topPool: { name: "SDUST / SOL", address: null, reserveUsd: 54_000, volume24hUsd: 900 } },
    { mint: "SampleGhost11111111111111111111111111111111", amount: 77_000, decimals: 6, name: "Sample Ghost", symbol: "SGHOST", priceUsd: null, totalReserveUsd: null, volume24hUsd: null, topPool: null },
  ].map((h) => ({ imageUrl: null, marketCapUsd: null, priceChange24h: null, ...h }));
  return buildReport({
    wallet: "Sample portfolio",
    holdings,
    source: "sample",
    checkedAt: new Date().toISOString(),
  });
}
