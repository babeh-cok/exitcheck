# ExitCheck — your Solana wallet's exit number

**Your portfolio value is a paper number. ExitCheck shows the exit number.**

Paste any Solana wallet and ExitCheck reads its holdings onchain, prices them
with CoinGecko onchain data, checks the deepest pool behind each token, and
estimates what selling would actually realise after the liquidity haircut.
Long-tail tokens can look valuable on a portfolio page while sitting in a pool
too thin to exit. ExitCheck makes that penalty visible in plain language:
*Easy exit*, *Costly exit*, *Trapped*, *No market*, *Dust*.

Built for the **Long Tail hackathon** (CoinGecko API × Superteam), Consumer
Apps track, during the 1–15 December 2026 build window. This is a new project,
not an extension of earlier work.

![ExitCheck home with the labelled sample portfolio](docs/screenshots/01-home-sample.png)
![ExitCheck live wallet check](docs/screenshots/02-live-wallet.png)
![ExitCheck on mobile](docs/screenshots/03-mobile.png)

## Run it

Requires Node.js 20+. No dependencies to install.

```bash
npm start          # http://localhost:4173
npm run check      # syntax check + test suite
```

Optional configuration — copy `.env.example` to `.env`:

```bash
COINGECKO_API_KEY=       # Analyst/Lite/Pro key (e.g. from the hackathon access form)
COINGECKO_DEMO_API_KEY=  # or a free Demo key instead
SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
PORT=4173
```

With no key the app uses GeckoTerminal's public API (CoinGecko's onchain
product, same response schema) so it runs with zero setup. Adding a CoinGecko
key switches every market call to the CoinGecko API onchain endpoints.
API keys live only in `.env` on the server and are never sent to the browser.

## How CoinGecko API is used

CoinGecko data is the pricing and liquidity backbone — without it there is no
product:

- `GET /onchain/networks/solana/tokens/multi/{addresses}?include=top_pools`
  prices every mint found in the wallet (batches of 30) and returns each
  token's top pool with its reserve in USD and 24h volume.
- `GET /onchain/networks/solana/tokens/{address}/info` powers the per-token
  detail view: GT score, holder count, top-10 holder concentration, and
  mint/freeze authority status.
- The exit estimate is computed from CoinGecko's pool reserve: selling a
  position worth `V` at spot into a pool with reserve `R` realises roughly
  `(R/2 · V) / (R/2 + V)` under a constant-product model. Deep pools show
  almost no penalty; thin long-tail pools show the real cost of leaving.
- Market data is attributed to CoinGecko in the header, the methodology
  section, and exported summaries.

## How Solana is used

- Holdings come from Solana mainnet RPC: `getBalance` for native SOL and
  `getTokenAccountsByOwner` for both the classic SPL Token program and
  Token-2022, aggregated per mint.
- Wallet addresses are validated as 32-byte base58 public keys before any call.
- Phantom connect is supported and only fills in the user's address.
  ExitCheck is read-only: it never asks for a signature or a transaction.
- Each holding links out to its Jupiter swap page and GeckoTerminal pool so
  the user can act on the verdict.

## What you get

- Paper value vs estimated exit value, with the penalty in dollars and percent
- Biggest exit leaks, ranked by dollars lost to thin liquidity
- Per-holding verdicts with pool reserve, volume, and plain-language advice
- A clearly labelled sample portfolio on first load, so the idea is obvious
  before any API call; live checks are labelled with their data source
- Copyable summary, CSV export, and shareable `?wallet=` links
- Graceful handling of dust, spam mints with no market, rate limits, and
  wallets with more mints than the 90 checked per request

## Honest limits

The exit number is a conservative estimate from the top pool's reserve, not a
quote. Multi-pool routing, concentrated liquidity, timing, and MEV will change
real fills. It is a warning light for trapped value, not financial advice.
