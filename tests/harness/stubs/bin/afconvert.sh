# Mock of macOS `afconvert`: needs an input file that exists and writes a small file that
# starts like an MPEG-4 audio file. It converts nothing.
in=""; out=""
while [ $# -gt 0 ]; do
  case "$1" in
    -f|-d|-b|-q|-s|-c|-l|-o|--mix|--src-quality|--src-complexity|-u)
      if [ "$1" = "-o" ]; then out="$2"; fi
      shift 2 ;;
    -*) shift ;;
    *) if [ -z "$in" ]; then in="$1"; elif [ -z "$out" ]; then out="$1"; fi; shift ;;
  esac
done
if [ -z "$in" ] || [ ! -f "$in" ]; then
  echo "Error: ExtAudioFileOpenURL failed ('fnf?')" >&2
  exit 1
fi
[ -n "$out" ] || out="${in%.*}.m4a"
size=$(wc -c < "$in")
printf '\000\000\000\034ftypM4A \000\000\000\000M4A mp42isom\000\000\000\000' > "$out" || exit 1
head -c $(( size / 10 + 64 )) /dev/zero >> "$out"
