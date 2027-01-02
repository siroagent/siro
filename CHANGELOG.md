# Changelog

Dates are UTC.

## 2027-01-02

- `0xbe56…d8b4` is a Siro team wallet, the one that pays TensorGrid for images while Replicate refuses jobs. It is on the team list before its first call to Siro, so its test calls never count as outside usage in `/api/stats` or toward the weekly buyback.
- Prepaid balance for robots that pay from a smart account, in testing and closed to everyone else. One plain USDG transfer on Robinhood Chain tops it up, and each `vision-describe` call takes its $0.006 from it, so the robot does not pay gas per call. A transfer counts once and only for the account that sent it. Every call is signed by that account for that exact request, a failed call puts the price back, and a robot frozen in its registry cannot spend. These calls are not in `/api/ledger` or `/api/stats` yet.

## 2027-01-01

- New tool `grok-4-7`: xAI's Grok 4.7 for $0.07, through Cloudflare AI Gateway like the Claude and Gemini models. Reasoning runs at the low setting and is never returned, only the answer. The answer can be up to 2,048 tokens, as with the other language models.
- The price covers Grok's reasoning, which is billed as output but counted outside the output cap, so the cap cannot hold it back. $0.07 pays for the full answer plus 5,120 reasoning tokens, more than the most a low-setting answer used in testing.
- `llm-auto` with `tier: "frontier"` now has a fourth model to pick from, and Grok takes Claude Opus 5.5's place on the retry ladder when the cheapest pick fails a check, since it is cheaper. Send `maker: "xai"` to ask for Grok itself; `maker` takes `xai` from now on.

## 2026-12-31

- New tool `deepseek-v4-1-flash-thinking`: DeepSeek V4.1 Flash with reasoning switched on, for $0.02. The answer can be up to 4,096 tokens, and thinking has its own room, so a long thought does not cut the answer short. If it still comes back empty, the call is not charged.
- `deepseek-v4-1-flash` now names the 1214 version of the model. Cloudflare had already moved calls to the older 1017 version over to it. The price stays $0.007 and reasoning stays off.
- `llm-auto` with `tier: "balanced"` now picks the new tool, because it is the cheapest in that tier. GLM 5.3 at $0.025 was the pick before; send `maker: "zai"` to keep it.
- FLUX.2 Pro has a second host too. While Replicate is not taking Siro's jobs, it runs on TensorGrid at the same $0.04, from the same daily budget as Z-Image Turbo. 16:9 images from TensorGrid are now 1344 x 768, the size Siro gives normally; 9:16, 4:3 and 3:4 still come out smaller.

## 2026-12-30

- `/siro` lists the team's main wallets on Robinhood Chain and what each holds, the team's FOMO account (`0xaff3…3eFE`, 5,635,515 $SIRO, bought 3 December) included. That account was missing until Meowtrader pointed it out.
- Z-Image Turbo has a second host. While Replicate is not taking Siro's jobs, it runs on TensorGrid at the same $0.01, instead of pausing. Siro pays TensorGrid per image over x402, in USDG on Robinhood Chain, up to a daily budget; when that is used up the tool pauses as before. `/v1/resources` names the second host in `backupHost`. Shapes other than 1:1 come out smaller there: 16:9 is 1024 x 576 instead of 1344 x 768.

## 2026-12-27

- New tool `seedance-2-mini-10s`: Seedance 2.0 Mini at 10 seconds, 480p with sound, for $0.50. The 5 second version stays at $0.25. A longer clip takes longer to render, and a call that passes Siro's 4 minute limit is cancelled and not charged.

## 2026-12-25

- When Replicate, which hosts most image, video and audio models, stops accepting Siro's jobs, those tools now pause at the first refusal. A paused tool answers 503 `tool_paused` before anything is signed, shows as Paused on its page, and is left out of Ask and the LLM router. They come back on their own within about five minutes after jobs are accepted again, and the team gets an email when they pause.
- Before this, on 25 December, Replicate refused Siro's jobs from about 03:00 to some time before 14:55 UTC, and those tools failed one call at a time. The failed calls were not charged; they are listed at `/api/failures`.

## 2026-12-24

- CLI 0.1.14: the daily cap counts today's payments on Robinhood Chain, Base, Arbitrum and Polygon before every payment, whichever network it goes to. Before, it only asked the network being paid on, so with `~/.siro/spend.jsonl` deleted each network gave its own daily cap. If any of the four does not answer, nothing is paid (`cap_check_failed`). "Today" is now a UTC day taken from the latest block on the chain, not from the computer's clock and time zone, so changing either no longer starts a new day. The cap now starts over at 00:00 UTC; on the first day after updating, payments made earlier that day under 0.1.13 may not be counted once. Both gaps were found by Cubs.
- Paying by burning $SIRO is open to every wallet, for Siro's own tools at $0.01 or less. Use the "Burn about N $SIRO" button in Ask, or the `x-siro-pay` header; the steps are in Docs under "Paying in $SIRO". Limits: $1 a wallet a day, and $5 a week for everyone together. A visitor can ask for 120 $SIRO quotes an hour.
- Docs no longer scrolls sideways on phones.
- Paying by burning $SIRO in Ask, before it opens to everyone: a burn is saved in the browser the moment it is sent. If the signature after it is refused, the connection drops or the page closes, the quote shows "Finish with this burn" and the same burn pays for the call. Before, that burn was lost and the card said nothing was signed. The button names the amount, and the card says the tokens are burned for good. The server keeps unclaimed quotes for the full 24-hour retry window (it dropped them after an hour) and takes a burn mined up to 15 minutes after its quote ended.
- Paying by burning $SIRO, in testing with Siro's own wallets. Ask any tool at $0.01 or less with `x-siro-pay: siro` and `x-siro-payer: <address>`, and the 402 answer carries a $SIRO quote under `siro.burn`, next to the usual stablecoin quotes. The paying wallet sends exactly the quoted $SIRO to `0x…dEaD`, signs the burn, and repeats the call with `x-siro-burn`; Siro checks the burn on Robinhood Chain and runs the tool. Siro never holds the tokens. The price is read on-chain (the SIRO/ETH pool, ETH from the USDG/WETH pool), the quote uses the lower of the price now and its 30-minute average, and quoting pauses when the two differ by more than 15% or the pool holds under $3,000. A failed call keeps the burn for a retry of the same tool. Burns are listed at `/api/siro-pay` and in `/api/ledger` with `asset: "SIRO"`; they are not counted in stablecoin volume, `/api/stats` or the buyback, since no money comes in. Siro covers the model cost from a weekly budget. In Ask, a cheap tool shows "Pay in $SIRO" when the server offers it to your wallet, and the browser checks the quote against its own read of the price before burning.

## 2026-12-23

- CLI 0.1.13: the daily-cap count from the chain now fails closed. If the token contract cannot be asked how many of today's payments are used, the CLI, its MCP server and the SDK refuse to pay (`cap_check_failed`) instead of counting from `~/.siro/spend.jsonl`. The count always reads public RPCs built into the CLI, each chain with fallbacks, so pointing `SIRO_RPC_ROBINHOOD`, `SIRO_RPC_BASE`, `SIRO_RPC_ARBITRUM` or `SIRO_RPC_POLYGON` at a dead or fake address no longer weakens it; those variables still apply to everything else. Solana keeps counting from the file only, as before: a program that can delete the file can start the day over on Solana, so keep a Solana balance small or empty if that matters. A wallet passed to the SDK as an account without its key also still counts from its ledger.
- CLI 0.1.12: deleting or emptying `~/.siro/spend.jsonl` no longer resets the daily cap for a new `siro pay` or `siro call`. On Robinhood Chain, Base, Arbitrum and Polygon each payment now signs with the day's next numbered nonce, made from the wallet key, and Siro asks the token contract how many of them are used before it pays. Payments the chain shows that the file does not count at the full per-payment cap. A running `siro mcp` already kept its own count. On Solana, and when the chain cannot be reached, the count still comes from the file.

## 2026-12-22

- Recipe at `/guides/leeway-budget`: ten paid calls on one Leeway budget, the eleventh waits for the owner. Run end to end by Leeway with `leeway-mcp` 1.5.3, with all 11 Base transactions; linked from the MCP section of Docs.

## 2026-12-21

- `0x7ba1…a1d5` is a Siro team wallet, made to test the CLI on a cloud computer. It paid for one $0.001 call and no longer counts as outside in `/api/stats` or in the weekly buyback. No buyback ran while it was counted.
- `/siro` can open Scrooge's swap widget, locked to the $SIRO contract. It loads from scrooge.exchange only after you press "Open the swap", in a sandboxed frame. You connect to and sign with Scrooge; Siro adds no fee and earns nothing from it.

## 2026-12-20

- The on-chain, stock, market and prediction tools can be paid over GET, with the input as query parameters, for x402 clients that cannot send a body. Same price, checks and receipt as POST. `/v1/resources` lists the `methods` each tool takes, and `/openapi.json` describes both.
- Zolva's logo shows next to its backtest in Ask and Budget, and `/api/discover` returns it as `icon`.
- Featured partner: Zolva's strategy backtest comes up in discovery, in Ask, Budget, the MCP server and `siro discover`. Zolva charges 0.03 USDG on Robinhood Chain and is paid directly; Siro takes no cut. A partner that refuses an empty request before it states a price can now be probed with a real one.
- Ask now sends a strategy backtest to the partner that runs them. It used to offer price data, or find nothing.
- `/roadmap`: the 25-wallet goal is reached. The count is about 27 after `0x2cb4…7795`, `0xfd42…e82e` and `0x4f2a…dc9c`. The funding we could trace leads to no team wallet, no wallet we funded and no other payer. Chapter two still waits for the new-wallet rewards.

## 2026-12-19

- CLI 0.1.11, and paying from the site: when a paid service redirects to another site that then asks for payment, Siro stops before anything is signed and names that site. It used to follow the redirect and pay within your caps. A move from http to https on the same host still works.

## 2026-12-17

- `/rewards` names the wallet rewards come from (the dev wallet `0xe38c…2b12`) and its rule: it buys $SIRO only for claimed rewards and sends it the same day, and buys and burns 1,000,000 for each unclaimed one after claims close.
- While claims are open, the home page shows the new-wallet rewards under the headline, and a first visit to any page shows a one-time note about them. Both stop when claims close.
- New-wallet rewards are claimed now, not sent unasked. `/rewards` lists the 15 wallets; each signs one message (no transfer, no approval, no gas) and the team sends 1,000,000 $SIRO to that address, linking the transfer. Agents can claim with `POST /api/rewards/claim`. Claims close 25 December 2026, 23:59 UTC, and what is left is burned.
- `0x2e08…33dd` turned out to be a team wallet, so it is now on the team list: its one call ($0.01) no longer counts as outside usage, and it gets no new-wallet reward. Its slot goes to the next new wallet, `0xeb12…9614`, checked against our own wallets and the ones we funded. The count stays at about 24 of 25.
- Featured partner: Scrooge's rug scan of a Robinhood Chain token comes up in discovery, in Ask, Budget, the MCP server and `siro discover`. Scrooge charges 0.10 USDG and is paid directly; Siro takes no cut. A partner whose service asks for an input before it states a price can now name an address to probe.
- Ask now sends a rug scan, "who launched it" and "who bought first" to the partner that scans launches. It used to answer them with a sell test, or with nothing.
- Ask explains a partner's paid rug scan or sell test once the result is in. It used to quote the same call again.
- The icon in the browser tab wears the Santa hat during the winter season, then goes back to the normal one by the clock.
- The team's Solana wallet, `8H11…XR99`, is now on the team list, so its calls no longer count as outside usage or toward the weekly buyback. It had made one call, a $0.001 test of Solana payments on 17 December.

## 2026-12-16

- Quotes: Solana no longer drops out of some 402 quotes. The lookup it needs took longer than a quote may wait whenever a fresh server instance answered, so about one quote in six left Solana out (9 of 51 measured). The answer is now refreshed every minute and shared by all instances. If Coinbase's facilitator is down for more than three minutes, Solana is still left out, because it could not be paid.
- `/roadmap`: all 15 new-wallet slots are filled, so the 1,000,000 $SIRO rewards are next. The count is about 24 of 25 after `0x331a…43da`, checked against our own wallets and the ones we funded.
- CLI 0.1.10: raising a cap now needs the wallet owner. Until now `siro limits` raised caps without a password, and anything that could edit `~/.siro/config.json` could do the same, so an agent with a shell could lift its own caps. Now raising a cap or turning on swaps from MCP asks for the password in a terminal (`SIRO_PASSWORD` is not used there), and caps above the defaults are sealed with the wallet key. Without a valid seal the defaults apply: $0.10 a payment, $1 a day, $25 a swap, swaps from MCP off. If you had raised your caps, set them once more after updating. A program that can read your password can still decrypt the key, so keep the balance small.
- CLI 0.1.10: emptying `spend.jsonl` no longer resets the daily cap of a wallet that is running, and a negative entry in it no longer lowers the day's spend. Restarting after the file is emptied still starts the count again.
- Docs and the Sell page now say it plainly: the $SIRO holder discount covers Siro's own tools. Tools listed by sellers charge everyone the list price, and the seller receives all of it. Nothing changed in how payments work.
- The winter season now covers every page and menu, Ask included: the logo wears a Santa hat and blocks of frozen snow, the lights made of the latest paid calls hang under every header, and snow rests on the keys, plates, menus and Search. It comes and goes by the clock, as before.
- An `/api/` path that does not exist now answers 404 `not_found`. It used to answer 500.
- The preview image shown when a Siro link is shared is the winter one while the doors are open, then goes back to the normal one by the clock. The normal image is new too: the old one said 67 tools.
- `/roadmap`: the 1,000,000 $SIRO rewards go out once all 15 new-wallet slots are filled, instead of when the count hits 25 wallets. The 15th slot alone would have left the count at 24. 14 of 15 slots are filled, and the count is about 23 of 25 after tracing the newest payer, `0x1647…36c3`.

## 2026-12-15

- CLI 0.1.9 and the site: a swap now sets its gas limit 25% above the estimate. Before, the limit sat 1.5% to 5% above what swaps used (measured on a local fork of Robinhood Chain), so a pool that moved right after the estimate could leave a swap short of gas. Unused gas is not charged.
- CLI 0.1.8, the first version on npm: `npm i -g siroagent`. The npm package named `siro` is not ours. `/cli/siro.tgz` stays up with the same package.
- 0.1.8 carries the 13 December swap checks (router allowlist, checks on the built transaction). They had gone into `/cli/siro.tgz` without a new version number, so a 0.1.7 installed before that does not have them and was not told to update.
- 0.1.8 moves viem and the MCP SDK's `cross-spawn` to versions without known advisories (`ws` memory exhaustion, `cross-spawn` command injection on Windows).
- The agent plugin starts the local wallet from npm. Later CLI versions are published from GitHub Actions when a version tag is pushed, with no npm token in the repository.

## 2026-12-14

- Winter season, from 16 to 26 December: the site puts up a candy-cane S, snow, and a string of lights where each bulb is one of the latest paid calls. It starts and ends by the clock.
- Ten doors on the home page, one a day from 16 to 25 December (00:00 UTC): the tool behind the open door costs $0.001 a call for its first 200 calls that day. The price is in the 402 quote itself, with a `door` field naming the normal price, the calls left and when it closes. It does not stack with the $SIRO holder discount. `GET /api/doors` lists open and past doors; a closed door's tool is not named there or in this repository.
- Token prices now come from a token's own dollar pools (the volume-weighted median, with USDG or USDC counted as $1; WETH pools when it has none) instead of GeckoTerminal's single token price. GeckoTerminal priced SPY up to 6% low, and stock tokens paired with SPY inherited that. Stock Token Signal, Token Snapshot and Token Signal are affected. Each answer names the pool in `dex.priceFrom` or `market.priceFrom`. A stock token price more than 3% from Chainlink with no such pool behind it is left out.
- Signal log: five rows from 13 and 14 December (two AMD, two PLTR, one MSFT) are marked void because they started from that wrong price. The rows stay on `/signals` with the reason. Before that, one had been graded a win (PLTR), one a loss (MSFT) and one flat (AMD); two were not graded yet.
- Claude Opus 5.5, Claude Sonnet 5, Claude Haiku 4.5, Gemini 3.1 Pro and Gemini 3.5 Flash now run through Cloudflare AI Gateway, after Replicate retired them. Calls to them had been failing; none of those calls was charged. Prices are unchanged. Siro switches the gateway's request logs off for these calls, so it does not store prompts or answers there.
- Quotes come back faster. Video, music and seller tools, which are paid on EVM networks only, no longer wait for a Solana lookup. Other quotes wait at most 1.5 seconds for it; if Solana is slower than that, the quote lists the EVM networks and Solana is back on the next one.
- Removed three tools whose models Cloudflare retired on 20 November: `kimi-k2-6`, `nemotron-3` and `tts-melo`. Calls to them had been failing since then, and none of those calls was charged. `llm-auto` no longer takes `moonshot` or `nvidia` as a maker. Siro now lists 72 tools.
- Every 402 quote now names the service (`serviceName: "Siro"`) and carries up to five topic tags, so x402 directories such as Coinbase's Bazaar and Agentic Market can show Siro by name.
- TOLLA Pass is no longer recommended in `/docs`, `/start` or `/llms.txt`: TOLLA shut down on 13 December. Any x402 v2 wallet still works.
- `/roadmap` counts about 22 of 25 outside wallets after tracing the newest payers. One of them, `0xfe77…2251`, is not a team wallet but was funded through a bridge whose source could not be read, so it is checked again before any reward is paid.
- `/cli/siro.tgz`, its checksum and `/cli/latest.json` are served again. The 13 December buyback deploys had left them out; `npm run deploy` now packs the CLI first.
- The signal watchlist now runs Monday to Friday. Its first run went out on Sunday 13 December because Cloudflare counts Sunday as day 1. Those ten rows stay in the log.

## 2026-12-13

- Weekly buyback: a week where outside revenue reaches $200 now buys $SIRO with all of that revenue (was 20%), and all of it is burned. Under $200 it stays 10% of the week's $SIRO trading fees.
- New weekly buyback rule from run 2: 10% of the week's $SIRO trading fees buys $SIRO and all of it is burned (run 2 counts the fees unclaimed so far). A week where outside revenue reaches $200 buys 20% of that revenue instead. The usage rebate ends; nothing goes to holders. Runs show which basis they used and the fees counted at `/api/burns`.
- Swaps check what KyberSwap returns before anything is signed. The router must be KyberSwap's MetaAggregationRouterV2 (`0x6131…37b5`, same on Robinhood Chain and Base), both for the approval and for the swap. The built transaction must send exactly the ETH being swapped (none for a token), spend the quoted amount, pay out to the sender's own address and not pay much less than the quote. Slippage is capped at 5%.
- A token symbol found through `/api/tokens` is checked against the contract's own `symbol()` on-chain before quoting.
- The per-swap USD cap uses the higher of KyberSwap's price and the stable side of the swap (USDG or USDC), so an under-priced quote cannot slip a large swap under the cap.
- Free runs for a named wallet (one call, image or video grant per kind), signed with the same one-day holder pass.
- `/cli/siro.tgz` and `/cli/latest.json` are served again (a deploy had left them out), with `/cli/siro.tgz.sha256` next to them.

## 2026-12-12

- Corrected outside-wallet count: `0x2b66…d422` is a team wallet and was counted as outside since 6 December. It no longer counts in `/api/stats` or in the weekly buyback. No past buyback run included it.
- `/roadmap` counts the 25-wallet goal by person: wallets funded by each other or by the same wallet count once. That makes it about 19 of 25 on 12 December.
- New `/signals`: the public track record of Stock Token Signal. Every paid signal, plus a weekday watchlist run at 15:00 UTC (TSLA, NVDA, AAPL, MSFT, AMZN, META, GOOGL, AMD, PLTR, COIN), is logged with its starting price and graded 24 hours later on the same price source: bullish or bearish win or lose, a move under 0.25% is flat, neutral is no call. Rows and totals at `/api/signals`; nothing is edited or removed.

## 2026-12-11

- New tool Market Snapshot (`market-snapshot`, $0.01) from Octio: price, 24h change, volume, open interest and funding, with RSI 14, MACD, EMA 20/50/200, SMA, Bollinger, ATR and plain flags, in one call. Covers crypto, US and Japan stocks, indexes, commodities and FX; prices are Hyperliquid perpetuals, not exchange quotes. Catalog now 75 tools.
- Every request from Siro to Replicate now stops at the tool's deadline. Before, a request that never answered held the paid call open until the payer's client gave up after 300 s (seen on GPT-5.6 Luna and Sol, 10 December). Now the payer gets `render_timeout` and "You were not charged" within the deadline, and the job is cancelled. Nothing settled in either case.

## 2026-12-06 (buyback)

- First Sunday buyback: $100 bought 15,412,407.53 $SIRO. $0.56 came from what outside wallets paid since 4 December; the team added $99.44 from the dev wallet, listed in the run as a boost apart from revenue. 9,247,518.5 $SIRO burned; the 8 newest outside wallets that paid for a tool each got 766,299.51 $SIRO (one of them also its usage rebate). Every transaction is in `/api/burns`. `tools/buyback.mjs plan --total <usd> --reward-last <n> --boost-burn <share>` plans a boost like this, and the runs table on `/siro` shows what the team added.

## 2026-12-06

- New tool `cheapest-gpu` (Cheapest GPU Now, $0.002): live GPU offers from cloud providers, sorted by price per GPU-hour, filtered by GPU, VRAM, price, GPU count and whether TensorGrid can rent it now over x402 (USDG on Robinhood Chain). Data from TensorGrid's public offer list, credited in every answer with a link to tensorgrid.run. 71 tools.

## 2026-12-05

- Weekly buyback, burn and usage rebate of $SIRO, every Sunday at 15:00 UTC, counted from 4 December: half of what wallets outside the team paid for Siro's tools buys $SIRO; 60% is burned and 40% goes back to the wallets that paid, in proportion to what each paid (20% of every payment, in $SIRO). The rule is `tools/buyback-core.mjs` (tested); `tools/buyback.mjs` plans each run and checks every transaction on Robinhood Chain before it is listed at `/api/burns` and on `/siro`.
- `/roadmap`: what is live (dated, now through 4 Dec), what is being worked on now, and Chapter two. It replaces `/shipped`, which redirects there; the menu and footer say Roadmap.

## 2026-12-04

- After the Minimum Viable Agent retest:
  - Fail test: a signed call with `x-siro-fail-test: 1` is verified, then fails on purpose without running the tool (502 `test_failure`), so "a failed call is never charged" can be tested from outside. CLI `siro call <id> --fail-test`, MCP `siro_call` with `failTest: true`.
  - Every failure after signing (tool errors, crashes, the fail test, seller listings) returns `notCharged`: token, from, nonce and validBefore, so the payer can read `authorizationState(from, nonce)` on-chain. The CLI reads it and prints the result.
  - `/api/failures`: every paid call that failed after the payment was signed (tool error, crash, failed transfer, fail test), with network, token, payer and nonce, so anyone can check on-chain that none was charged. A failed transfer now also returns `notCharged`, and a seller endpoint that crashes answers `resource_failed` with it instead of a bare 500.
  - CLI 0.1.7 says when a newer version is out (checked at most once a day from `/cli/latest.json`; never printed in `siro mcp`, where `siro_wallet` shows it instead; `SIRO_NO_UPDATE_CHECK=1` turns it off).
- Fixes from the Minimum Viable Agent field test (4 Dec):
  - The Cheapest Model router (`llm-auto`) is listed in `/v1/resources` data, `siro resources` and the MCP tool list, so an agent searching the catalog finds it. `count` stays the number of tools.
  - `/llms.txt`: every live tool with its price, how a call is paid, the ways in, and what a failure costs. Generated from the catalog that prices the quotes.
  - MCP `siro_call` takes the tool id as `resource` or `id`, and a missing id names the field; `siro_resource_schema` takes either too. CLI 0.1.6 does the same in the local MCP server.
  - Prediction markets: outcomes carry `probability` as a percent (`probabilityUnit: "percent"`) and Polymarket's own 0 to 1 `price`; rounded outcomes can add up to a little over or under 100.
  - The skill says a call that fails after you signed is not settled and its authorization is released.
- `/api/ledger` rows carry `costUsd`: what each paid call cost Siro upstream, at the providers' published rates (`shared/costs.ts`), so the margin on every call can be checked. Router retries count in the cost. Calls before this change show `null`. A seller listing's whole price goes to the seller, so its cost is the full amount.
- CLI 0.1.5: the wallet password prompt reads keys directly, so Enter is no longer lost in some macOS terminals.

## 2026-12-03

- CLI 0.1.4 and local MCP: a payment refused by a cap now names the command that allows it, such as `siro limits --per-payment 0.25`. Caps are still raised only by the wallet owner.

## 2026-12-02

- Guide at `/guides/memoria`: give a Siro agent a Memoria memory, so it checks what it already paid for before it pays again. The Memoria side was reviewed by the Memoria team; linked from the MCP section of Docs.

## 2026-12-01

- Featured partners on Robinhood Chain: Troya's pre-trade gate, and Bucks stock token pools and Undertow (where a v4 hook sends trading fees). Each is shown only while its own 402 is live and payable; a partner can name its own input and HTTP method.
- `GET /v1/<id>` answers with the same 402 quote as an unpaid POST, so scanners that probe with GET see a paid resource. Paid calls stay on POST; a paid GET gets 405 and is not charged.
- `/siro`: what the $SIRO token does inside Siro. The contract and its checks, holder tiers with a wallet check, dated changes and what comes next. Linked from the footer, the More menu and search as SIRO.
- The homepage carries the official contract in its HTML, not only through scripts.
- Footer, More menu and 404 page link the Telegram group; the footer names a contact address, info@siroagent.com.
- `/.well-known/siro-token.json` lists the official X, Telegram and GitHub links.
- CLI and docs examples use a neutral city in the `siro pay` weather call.
- One host for the site: siroagent.com, with www redirecting to it.

## 2026-11-29

- `/openapi.json` names a contact: info@siroagent.com.
- `plugin-catalog/`: a read-only plugin (remote catalog and a skill, no local wallet) for plugin directories that do not accept local servers.

## 2026-11-28

- Agent plugin for Claude Code, Cursor and Codex (`plugin/`): the remote catalog, the local wallet over `siro mcp` and a skill with the money rules. The skill is also at `/skill.md` and installs with `npx skills add siroagent/siro`.
- `examples/`: Vercel AI SDK, LangChain and OpenAI Agents SDK agents that pay for `gas-now` and `llm-auto` through the local wallet.
- `/openapi.json`: every live tool as an OpenAPI 3.1 operation with its x402 price, generated from the catalog.
- MCP `siro_discover` now says it searches tools sold on Siro and featured partners before the Bazaar.
- Featured partners in discovery: partner x402 services come right after tools sold on Siro when a search matches, each shown only while its own 402 is live and payable. First partner: ApexFaucet's Robinhood Chain launch feed with a real sell test.

## 2026-11-27

- Cheapest Model (`/v1/llm-auto`): Siro picks the cheapest language model that fits a tier, a maker and a price ceiling, and names it in the 402 quote.
- Checks for Cheapest Model: `must_include`, `min_chars`, `json`, `json_keys`. A failed answer is retried on the next model up, at most twice, at Siro's cost; if none passes, the call fails and nothing is settled.
- $SIRO holder pricing: 25% off every tool from 1,000,000 $SIRO, 50% from 10,000,000, quoted in the 402 for the paying address (`x-siro-holder`). Free daily runs of the seven data tools with a signed holder pass (`x-siro-pass`). `GET /api/holder/<address>`.
- CLI 0.1.3: `siro holder`, holder price and free runs in `siro call`, `siro_holder` in the local MCP server.
- Wallet picker on the site: every installed browser wallet is listed and the visitor chooses.
- Private results: media links expire, and a payer can delete a result with a signed request.

## 2026-11-26

- Result receipts: every paid call stores the sha256, size and kind of its result; the receipt carries `resultSha256`. `/api/proofs` shows the full results of calls paid by Siro's own wallets.
- `/api/ledger` returns totals for the whole table and takes `?limit=` up to 500.

## 2026-11-25

- $SIRO launched on Robinhood Chain; the official contract is shown on the site.

## 2026-11-16

- All 67 tools settled on Base and listed in the x402 Bazaar.
- Sell a tool: list an HTTPS API and get paid directly over x402.
