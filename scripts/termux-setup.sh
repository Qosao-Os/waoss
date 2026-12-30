#!/usr/bin/env sh
# Sets WAOSS up in Termux on Android. Run it from the waoss folder:
#   sh scripts/termux-setup.sh
set -eu

case "${PREFIX:-}" in
  *com.termux*) ;;
  *)
    echo "This script is for Termux. Elsewhere, run: pnpm install && pnpm build"
    exit 1
    ;;
esac

case "$(pwd -P)" in
  /sdcard* | /storage/*)
    echo "Move the waoss folder under your Termux home first."
    echo "Shared storage cannot run programs or hold the links that pnpm creates."
    exit 1
    ;;
esac

if [ ! -f pnpm-workspace.yaml ]; then
  echo "Run this from the waoss folder."
  exit 1
fi

pkg install -y nodejs-lts git termux-exec
npm install -g pnpm@10
pnpm install
pnpm build

# A small launcher, so that "waoss" works from any project.
here="$(pwd -P)"
cat >"$PREFIX/bin/waoss" <<LAUNCHER
#!$PREFIX/bin/sh
exec node "$here/packages/cli/dist/bin.js" "\$@"
LAUNCHER
chmod +x "$PREFIX/bin/waoss"

echo
echo "Done. Next:"
echo "  export GROQ_API_KEY=your-key      (or another provider)"
echo "  waoss use groq your-model-id"
echo "  cd your-project && waoss agent"
