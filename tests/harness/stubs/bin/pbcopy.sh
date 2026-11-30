# Mock of macOS `pbcopy`: keeps standard input as the mock's pasteboard.
mkdir -p "$ARTIFACT_MOCK_STATE"
cat > "$ARTIFACT_MOCK_STATE/pasteboard"
