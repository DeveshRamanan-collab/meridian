# Mock of macOS `pmset`: only `-g batt`. Set ARTIFACT_MOCK_POWER=battery for the other answer.
if [ "$1" = "-g" ] && [ "$2" = "batt" ]; then
  if [ "$ARTIFACT_MOCK_POWER" = "battery" ]; then
    printf "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=4391011)\t83%%; discharging; 6:12 remaining present: true\n"
  else
    printf "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4391011)\t100%%; charged; 0:00 remaining present: true\n"
  fi
  exit 0
fi
echo "pmset: the mock only answers '-g batt'" >&2
exit 1
