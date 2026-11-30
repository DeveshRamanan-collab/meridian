# Mock of macOS `mkfile [-n] size[b|k|m|g] file...`: makes a file of that size. Always sparse.
while [ $# -gt 0 ]; do
  case "$1" in -n|-v|-nv|-vn) shift ;; *) break ;; esac
done
size="$1"; shift
[ -n "$size" ] && [ $# -gt 0 ] || { echo "usage: mkfile [-nv] size[b|k|m|g] filename ..." >&2; exit 1; }
num="${size%[bkmgBKMG]}"
case "$num" in ''|*[!0-9]*) echo "mkfile: bad size '$size'" >&2; exit 1 ;; esac
case "$size" in
  *b|*B) bytes=$(( num * 512 )) ;;
  *k|*K) bytes=$(( num * 1024 )) ;;
  *m|*M) bytes=$(( num * 1048576 )) ;;
  *g|*G) bytes=$(( num * 1073741824 )) ;;
  *) bytes="$num" ;;
esac
for f in "$@"; do
  : > "$f" || exit 1
  if [ "$bytes" -gt 0 ]; then
    dd if=/dev/zero of="$f" bs=1 count=0 seek="$bytes" 2>/dev/null || exit 1
  fi
done
