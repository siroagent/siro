---
name: siro-catalog
description: Look up Siro's pay-per-call x402 tools and other x402 services before paying for anything. Use when the user asks what an x402 tool costs, which tool fits a task (language models, image, video, music and speech models, web reading and translation, gas and contract reads on Robinhood Chain or Base, tokenized stock prices and signals, Polymarket markets), what input a tool takes, or which x402 API can do something Siro does not.
---

# Siro Catalog

Siro sells AI, media and on-chain data tools per call over x402. This plugin connects the remote `siro-catalog` MCP server (https://siroagent.com/mcp). It lists and describes tools; it never signs or sends a payment, and it reads nothing from the user's machine.

## Flow

1. Find a tool with `siro_resources`. Pass `query` (for example "stock", "image", "polymarket") or a `category`.
2. Read its price, input schema and an example input with `siro_resource_schema`.
3. If nothing in Siro's catalog fits, search other x402 services with `siro_discover`. It returns each service's URL, price and accepted networks.
4. To resolve a stock ticker to its token contract on Robinhood Chain or Base, use `siro_tokens`.

Report the price in USD with every tool you suggest. Bad input is refused before any payment, so check the schema first.

## Paying

`siro_call` on this server returns the payment requirements (price, networks, pay-to address) unless the request carries a signed x402 payment. Do not try to build or sign a payment yourself. If the user wants to run a tool, tell them the price and point them to https://siroagent.com/docs, where they choose how to pay with their own wallet.

Failed calls are never charged: the work runs before the payment settles.
