# Mock of macOS `sw_vers`.
case "$1" in
  -productName|--productName) echo "macOS" ;;
  -productVersion|--productVersion) echo "26.1" ;;
  -buildVersion|--buildVersion) echo "25B78" ;;
  "") printf 'ProductName:\t\tmacOS\nProductVersion:\t\t26.1\nBuildVersion:\t\t25B78\n' ;;
  *) echo "Usage: sw_vers [--productName|--productVersion|--buildVersion]" >&2; exit 1 ;;
esac
