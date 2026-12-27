#!/bin/sh
set -eu
CDPATH=''
cd "$(dirname "$0")"
umask 077
case "${1:-start}" in
  start) exec ./runtime/node --env-file-if-exists=.env src/main.js ;;
  demo) exec ./runtime/node scripts/demo.js ;;
  check) exec ./runtime/node scripts/smoke.js ;;
  --version|version) exec ./runtime/node -p "'NiceAPI v'+require('./package.json').version" ;;
  backup) shift; exec ./runtime/node --env-file-if-exists=.env scripts/backup.js "$@" ;;
  *) printf '%s\n' 'Usage: ./niceapi [start|demo|check|--version|backup ...]' >&2; exit 2 ;;
esac
