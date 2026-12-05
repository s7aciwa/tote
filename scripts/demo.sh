#!/usr/bin/env sh
# Live demo for the 60-second video (T-13). Lead runs it by hand; it makes live Shopify and
# model calls with the values in .env (the CLI loads .env itself). It prints no secret: it
# never echoes a variable, never uses set -x, and never passes --show-handoff, so the
# checkout link appears only when stdout is a terminal (the CLI's default).
# Usage: scripts/demo.sh   (from anywhere; needs Node 22.19+ and a filled .env)
set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
TOTE="$ROOT/packages/cli/bin/tote.js"

title() {
  printf '\n=== %s ===\n\n' "$1"
}

title "1. Running shoes, size EU 43, under 120 EUR, delivered to Poland: cart and checkout"
node "$TOTE" ask "running shoes size EU 43 under 120 EUR, put the best one in a cart and start checkout" --ships-to PL

title "2. A water bottle under 120 PLN, delivered to Poland: cart and checkout"
node "$TOTE" ask "a reusable water bottle under 120 PLN, put the cheapest one in a cart and start checkout" --ships-to PL

title "3. A request nothing meets: Tote says so instead of guessing"
node "$TOTE" ask "running shoes size EU 43 under 10 EUR" --ships-to PL

printf '\n=== Done. Tote never pays: you finish at the merchant. ===\n'
