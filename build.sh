#!/bin/sh
# Rebuilds account.js after changing anything in src/. Needs Node.js.
npm install --no-save firebase@13 esbuild && npx esbuild src/account.js --bundle --minify --format=esm --outfile=account.js
