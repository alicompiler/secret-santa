#!/bin/bash
set -eu
cd "$(dirname "$0")"
editor='https://supabase.com/dashboard/project/xblmbjcvntjbdumnesao/sql/new'
pbcopy < supabase/migrations/20261216030000_private_matches.sql
echo 'Secret Santa update copied. In Supabase SQL Editor, paste with Command+V and click Run.'
echo 'The update removes old participant emails. Names, offices, codes and matches are preserved.'
echo 'After "Secret Santa registration ready", refresh the app and register again.'
open "$editor" || echo "$editor"
