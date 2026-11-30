# Mock of macOS `ditto`: `-c -k` makes a zip with the real `zip`, `-x -k` unpacks one with the
# real `unzip`, and plain `ditto src dst` copies.
create=0; extract=0; zipmode=0; keep=0
while [ $# -gt 0 ]; do
  case "$1" in
    -c) create=1; shift ;;
    -x) extract=1; shift ;;
    -k) zipmode=1; shift ;;
    --keepParent) keep=1; shift ;;
    --sequesterRsrc|--rsrc|--norsrc|--noqtn|--noacl|--noextattr|-V|-v) shift ;;
    -ck|-kc) create=1; zipmode=1; shift ;;
    -xk|-kx) extract=1; zipmode=1; shift ;;
    --) shift; break ;;
    -*) echo "ditto: the mock does not know $1" >&2; exit 1 ;;
    *) break ;;
  esac
done
src="$1"; dst="$2"
if [ -z "$src" ] || [ -z "$dst" ]; then echo "ditto: need a source and a destination" >&2; exit 1; fi
if [ ! -e "$src" ]; then echo "ditto: can't get real path for source '$src'" >&2; exit 1; fi
case "$dst" in /*) ;; *) dst="$PWD/$dst" ;; esac
if [ "$create" = 1 ] && [ "$zipmode" = 1 ]; then
  command -v zip >/dev/null 2>&1 || { echo "ditto: the mock needs 'zip' on this machine" >&2; exit 1; }
  rm -f "$dst"
  if [ "$keep" = 1 ] || [ ! -d "$src" ]; then
    (cd "$(dirname "$src")" && zip -qr "$dst" "$(basename "$src")")
  else
    (cd "$src" && zip -qr "$dst" .)
  fi
elif [ "$extract" = 1 ] && [ "$zipmode" = 1 ]; then
  mkdir -p "$dst" && unzip -qo "$src" -d "$dst"
else
  if [ -d "$src" ]; then mkdir -p "$dst" && cp -R "$src/." "$dst/"; else cp "$src" "$dst"; fi
fi
