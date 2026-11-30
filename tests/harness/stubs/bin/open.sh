# Mock of macOS `open`: opens nothing; appends its arguments to a log a test can read.
mkdir -p "$ARTIFACT_MOCK_STATE"
printf '%s\n' "$*" >> "$ARTIFACT_MOCK_STATE/open.log"
