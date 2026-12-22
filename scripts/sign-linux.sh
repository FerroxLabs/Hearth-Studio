#!/bin/sh
# Run inside the isolated Linux artifact directory. Uses an existing signing agent.
set -eu
umask 077
version=$(node -p 'require(process.argv[1]).version' "$(cd "$(dirname "$0")/.." && pwd)/package.json")
image="Hearth-Studio-$version-linux-x64.AppImage"
manifest=SHA256SUMS-linux-x64.txt
key=C90576F59F4B171A42B8E748A7B7C89D9F8EDDA0
test -s "$image" && test ! -L "$image" || exit 1
test ! -e "$manifest" && test ! -e "$manifest.asc" || exit 1
stage=$(mktemp -d ./.signature-XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
sha256sum "$image" > "$stage/$manifest"
if test "${RELEASE_GPG_PASSPHRASE+x}" = x; then
  printf '%s\n' "$RELEASE_GPG_PASSPHRASE" | gpg --batch --pinentry-mode loopback --passphrase-fd 0 --local-user "$key" --armor --output "$stage/$manifest.asc" --detach-sign "$stage/$manifest"
else
  gpg --local-user "$key" --armor --output "$stage/$manifest.asc" --detach-sign "$stage/$manifest"
fi
gpg --verify "$stage/$manifest.asc" "$stage/$manifest"
sha256sum -c "$stage/$manifest"
mv "$stage/$manifest" "$stage/$manifest.asc" .
