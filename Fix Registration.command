#!/bin/bash
set -eu
cd "$(dirname "$0")"
ref=$(sed -nE 's#.*https://([a-z0-9]+)\.supabase\.co.*#\1#p' config.js)
editor="https://supabase.com/dashboard/project/$ref/sql/new"
# One transaction, so a failure changes nothing.
{
  sed '/^commit;/,$d' supabase/migrations/20261216030000_private_matches.sql
  sed '/^begin;/d' supabase/migrations/20261216040000_coordinator.sql
} | pbcopy
echo 'Secret Santa update copied. In Supabase SQL Editor, paste with Command+V and click Run.'
echo 'The update removes old participant emails. Names, offices, codes and matches are preserved.'
echo 'Only the coordinator account can start the draw. See README.md to create it.'
echo 'After "Secret Santa coordinator ready", refresh the app and register again.'
open "$editor" || echo "$editor"
