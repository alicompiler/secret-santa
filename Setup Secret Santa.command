#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
echo 'Secret Santa • Supabase setup for the project in config.js'
echo 'This will disable sign-ups and anonymous access, install the database,'
echo 'and create the shared and coordinator accounts if needed. Existing draws are preserved.'
echo 'The upgrade removes participant emails, matches within offices and assigns private codes.'
echo 'See README.md to distribute codes to previously registered participants.'
echo
echo 'Create a short-lived access token for this project only.'
echo '  Read and write    Project settings, Auth config, Database'
echo '  Read only         API keys, API key secrets'
echo 'https://supabase.com/dashboard/account/tokens'
echo
if [[ ! -t 0 ]]; then
  echo 'Please open this file in Terminal.'
  exit 1
fi
open https://supabase.com/dashboard/account/tokens || true
node supabase/setup.mjs
echo 'You can now revoke the temporary token on the access tokens page.'
open index.html
