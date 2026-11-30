# Mock of macOS `sysctl`: a few of the keys a Mac answers.
quiet=0
if [ "$1" = "-n" ]; then quiet=1; shift; fi
status=0
for key in "$@"; do
  case "$key" in
    machdep.cpu.brand_string) value="Apple M4 Pro" ;;
    hw.memsize) value="38654705664" ;;
    hw.ncpu|hw.logicalcpu|hw.physicalcpu) value="12" ;;
    hw.model) value="Mac16,8" ;;
    kern.osrelease) value="25.1.0" ;;
    kern.ostype) value="Darwin" ;;
    *) echo "sysctl: unknown oid '$key'" >&2; status=1; continue ;;
  esac
  if [ "$quiet" = 1 ]; then echo "$value"; else echo "$key: $value"; fi
done
exit $status
