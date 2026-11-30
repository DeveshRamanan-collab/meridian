# Mock of macOS `pbpaste`: prints what `pbcopy` kept.
[ -f "$ARTIFACT_MOCK_STATE/pasteboard" ] && cat "$ARTIFACT_MOCK_STATE/pasteboard"
exit 0
