# x402 with curl

x402 uses HTTP to quote and authorize a payment: an unpaid request gets a
402 quote, then a client signs one payment option and retries with a
`PAYMENT-SIGNATURE` header. Siro verifies the payment before running the tool
and settles only after a result is ready. This walkthrough stops at inspecting
the quote; it needs no wallet, API key, or payment.

Run the commands in order in Bash with `curl`, `awk`, `base64` (supporting `-d`),
and `jq` available. Response files go in a temporary directory.

## Request a quote

```bash
quote_dir=$(mktemp -d)
curl --silent --show-error --max-time 30 \
  --request POST https://siroagent.com/v1/gas-now \
  --header 'Content-Type: application/json' \
  --data '{"network":"robinhood"}' \
  --dump-header "$quote_dir/headers" \
  --output "$quote_dir/body.json" \
  --write-out '%{http_code}\n'
```

Expect status `402`, with `Content-Type: application/json` and a
`PAYMENT-REQUIRED` header containing Base64-encoded JSON. HTTP versions and
header capitalization can vary. Curl treats this expected HTTP error as a
completed transfer; a transport error means no quote was obtained.

```bash
cat "$quote_dir/headers"
jq . "$quote_dir/body.json"
```

The JSON body and decoded header contain the same quote:
`x402Version: 2`, `error: "payment_required"`, `resource`, and `accepts`.
Each entry in `accepts` is a payment option currently offered by the server.
The request's `network` selects the chain whose gas is read; the payment
network is chosen separately from `accepts`.

## Decode and inspect the payment requirements

Extract the header case-insensitively, strip the CR from HTTP's CRLF line
endings, and reset at each HTTP status line so only the final response counts:

```bash
payment_required=$(awk '
  { sub(/\r$/, "") }
  /^HTTP\// { value = "" }
  tolower($0) ~ /^payment-required:/ {
    value = substr($0, index($0, ":") + 1)
    sub(/^[ \t]+/, "", value)
    sub(/[ \t]+$/, "", value)
  }
  END { printf "%s", value }
' "$quote_dir/headers")
test -n "$payment_required" || { echo 'No PAYMENT-REQUIRED header received.' >&2; exit 1; }
printf '%s' "$payment_required" | base64 -d | jq . > "$quote_dir/quote.json"
jq '.accepts[] | {scheme, network, amount, asset, payTo, maxTimeoutSeconds, extra}' \
  "$quote_dir/quote.json"
```

Inspect `accepts[].amount` for the exact price as a string in the token's base
units, `network` for the CAIP-2 payment network identifier, `asset` for the token
contract or mint, and `payTo` for the recipient. Siro's quoted USDG and USDC
tokens have six decimals, so divide the amount by 1,000,000 to read the price
in whole tokens; retain the original integer string when signing. Use the
returned options rather than assuming a fixed price, recipient, or network list.

`maxTimeoutSeconds` gives the payment authorization window in seconds. Siro's
EVM client sets `validBefore` to the current time plus this value, capped at
300 seconds. This is separate from curl's `--max-time` transfer timeout.

## What an EVM client signs next

After checking one EVM option against its spending limit, the client signs an
EIP-3009 `TransferWithAuthorization` as EIP-712 typed data, binding the payer,
`payTo`, exact `amount`, validity window, and a fresh nonce to that option's
chain and `asset` contract (using the token domain name and version in `extra`).
It then retries the same request with the Base64-encoded x402 v2 payment payload
in `PAYMENT-SIGNATURE`, including the chosen option as `accepted` and the signed
authorization; Siro verifies it and settles after the tool succeeds.

See [Siro's x402 documentation](https://siroagent.com/docs#x402) for full signing
and payment details, and the [official HTTP header reference](https://docs.x402.org/core-concepts/http-402).
