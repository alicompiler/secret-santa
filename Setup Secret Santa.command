#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
echo 'Secret Santa • Supabase setup for xblmbjcvntjbdumnesao'
echo 'This will disable sign-ups and anonymous access, install the database,'
echo 'and create the shared account if needed. Existing draws are preserved.'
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
echo 'Inputs are hidden. Press Return after each one.'
IFS= read -rs -p 'Supabase access token: ' token
echo
IFS= read -rs -p 'Shared Santa password (8 or more characters): ' password
echo
IFS= read -rs -p 'Confirm shared password: ' confirm
echo
if [[ "$password" != "$confirm" ]]; then
  echo 'Passwords did not match. No changes made.'
  exit 1
fi
# Bash builtin and a pipe keep both values out of argument lists, files and history.
builtin printf '%s\n' "$token" "$password" | node supabase/setup.mjs
unset token password confirm
echo 'You can now revoke the temporary token on the access tokens page.'
open index.html
