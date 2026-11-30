# Mock of macOS `fdesetup`: only `status`. Set ARTIFACT_MOCK_FILEVAULT=off for the other answer.
if [ "$1" = "status" ]; then
  if [ "$ARTIFACT_MOCK_FILEVAULT" = "off" ]; then echo "FileVault is Off."; else echo "FileVault is On."; fi
  exit 0
fi
echo "fdesetup: the mock only answers 'status'" >&2
exit 1
