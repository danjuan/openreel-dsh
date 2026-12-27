#!/bin/zsh
# Finder opens .command files in Terminal without the repository as its cwd.
cd -- "${0:A:h}" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.npm-global/bin"
if ! command -v node >/dev/null; then
  echo '请先安装 Node.js 24，再运行更新。'
  exit 1
fi
exec node scripts/update-harness.mjs "$@"
