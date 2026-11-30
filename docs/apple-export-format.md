# Apple Health export: the shape Meridian parses

Calibrated against a real export written by iOS 26 (`HealthKit Export Version: 17`). Every
value below is invented; only the shapes are real. The synthetic generator must reproduce
these shapes, including the awkward ones, because they are what broke naive parsers.

## Archive

```
export.zip
  apple_health_export/export.xml            ~95% of the bytes
  apple_health_export/export_cda.xml        a second, CDA-formatted copy; can be a third of the archive
  apple_health_export/electrocardiograms/ecg_2025-05-23.csv      (suffix _1, _2 when several in a day)
  apple_health_export/workout-routes/route_2025-06-03_6.51pm.gpx
  apple_health_export/clinical-records/*.json                    only with connected health records
```

A real 18-month Watch export: 607 MB `export.xml`, 290 MB `export_cda.xml`, 33 MB zipped
(the XML compresses about 23:1). 1.15 million `Record` elements, 1.3 million
`InstantaneousBeatsPerMinute` children, 0.94 million `MetadataEntry` children.

## export.xml

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!-- HealthKit Export Version: 17 -->
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary|ClinicalRecord|Audiogram|VisionPrescription)*)>
... about 165 lines of DTD ...
]>
<HealthData locale="en_AU">
 <ExportDate value="2026-11-30 14:37:27 +1100"/>
 <Me HKCharacteristicTypeIdentifierDateOfBirth="1990-01-01" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexMale" HKCharacteristicTypeIdentifierBloodType="HKBloodTypeNotSet" HKCharacteristicTypeIdentifierFitzpatrickSkinType="HKFitzpatrickSkinTypeNotSet" HKCharacteristicTypeIdentifierCardioFitnessMedicationsUse="None"/>
 <Record .../>
 ...
</HealthData>
```

One element per line, indented one space per nesting level, `\n` line ends. Do not rely on
that in the parser; do reproduce it in the generator.

### Record

Attribute order is always: `type sourceName sourceVersion device unit creationDate startDate endDate value`.
`device` and `unit` are omitted when absent (sleep records have neither; category records have no unit).

```xml
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Alex’s iPhone" sourceVersion="26.5" device="&lt;&lt;HKDevice: 0x7a41038180&gt;, name:iPhone, manufacturer:Apple Inc., model:iPhone, hardware:iPhone17,1, software:26.5, creation date:2026-06-24 05:33:55 +0000&gt;" unit="count" creationDate="2026-06-24 17:00:07 +1100" startDate="2026-06-24 16:50:04 +1100" endDate="2026-06-24 16:50:30 +1100" value="23"/>
 <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Alex’s Apple Watch" sourceVersion="31.2" device="&lt;&lt;HKDevice: 0x7a3fd70540&gt;, name:Apple Watch, manufacturer:Apple Inc., model:Watch, hardware:Watch7,8, software:26.4, creation date:2026-04-17 08:19:32 +0000&gt;" unit="count/min" creationDate="2026-06-22 19:31:43 +1100" startDate="2026-06-22 19:29:22 +1100" endDate="2026-06-22 19:29:22 +1100" value="71">
  <MetadataEntry key="HKMetadataKeyHeartRateMotionContext" value="1"/>
 </Record>
 <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Alex’s Apple Watch" sourceVersion="11.1" creationDate="2025-05-24 08:30:50 +1100" startDate="2025-05-23 23:07:35 +1100" endDate="2025-05-23 23:27:05 +1100" value="HKCategoryValueSleepAnalysisAsleepCore">
  <MetadataEntry key="HKTimeZone" value="Australia/Sydney"/>
 </Record>
 <Record type="HKQuantityTypeIdentifierHeartRateVariabilitySDNN" sourceName="Alex’s Apple Watch" sourceVersion="11.1" device="..." unit="ms" creationDate="2025-05-23 20:47:32 +1100" startDate="2025-05-23 20:46:29 +1100" endDate="2025-05-23 20:47:29 +1100" value="38.0826">
  <MetadataEntry key="HKAlgorithmVersion" value="2"/>
  <HeartRateVariabilityMetadataList>
   <InstantaneousBeatsPerMinute bpm="110" time="7:46:38.87 pm"/>
   <InstantaneousBeatsPerMinute bpm="108" time="7:46:39.43 pm"/>
  </HeartRateVariabilityMetadataList>
 </Record>
```

Quirks that matter:

1. **Every date in one export carries the same offset**: the phone's offset when the export
   was made. A summer export writes `+1100` on winter records. The instant is correct; the
   offset says nothing about where or when the record was made.
2. **The device string begins with a memory address** that varies between records and
   between exports. Everything after the first `, ` is stable.
3. **Source names contain typographic characters**: a right single quote (U+2019) and often
   a no-break space (U+00A0) in `Alex’s Apple Watch`. Attribute values are XML-escaped
   (`&lt;`, `&gt;`, `&amp;`, `&quot;`, `&apos;`); multi-byte UTF-8 is written raw.
4. **Order is not chronological**, within a type or overall.
5. **HRV beat times are 12-hour locale strings in the true local zone**, so in winter they
   read one hour earlier than the record's own `+1100` date.
6. **Values print with up to six significant digits** (`22.9179`, `46`, `0.0570506`), in the
   unit the user chose in Health (`kJ` or `kcal`, `km` or `mi`, `degC` or `degF`).
7. Category values are identifiers (`HKCategoryValueSleepAnalysisAsleepREM`,
   `HKCategoryValueAppleStandHourStood`, `HKCategoryValueNotApplicable`).
8. Metadata values carry their own units as text: `100.444 kPa`, `12001 lx`, `120 count/min`,
   `6100 %` (humidity times 100), `60.666 degF`.
9. `HKMetadataKeySyncIdentifier`/`HKMetadataKeySyncVersion` appear on records that apps
   update in place (VO2max, third-party apps).

Sleep stage values: `InBed`, `AsleepUnspecified`, `AsleepCore`, `AsleepDeep`, `AsleepREM`,
`Awake`, each prefixed `HKCategoryValueSleepAnalysis`. A Watch night is 20 to 60 contiguous
stage intervals created together shortly after waking.

Heart-rate motion context: `0` not set, `1` sedentary, `2` active.

### Workout

```xml
 <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="31.606479732195536" durationUnit="min" sourceName="Alex’s Apple Watch" sourceVersion="11.1" device="..." creationDate="2025-05-26 15:26:02 +1100" startDate="2025-05-26 14:53:59 +1100" endDate="2025-05-26 15:25:36 +1100">
  <MetadataEntry key="HKIndoorWorkout" value="0"/>
  <MetadataEntry key="HKTimeZone" value="Australia/Sydney"/>
  <MetadataEntry key="HKWeatherHumidity" value="5400 %"/>
  <MetadataEntry key="HKWeatherTemperature" value="65.6737 degF"/>
  <MetadataEntry key="HKAverageMETs" value="8.78156 kcal/hr·kg"/>
  <MetadataEntry key="HKElevationAscended" value="4321 cm"/>
  <WorkoutEvent type="HKWorkoutEventTypePause" date="2025-05-26 15:05:36 +1100"/>
  <WorkoutEvent type="HKWorkoutEventTypeResume" date="2025-05-26 15:06:10 +1100"/>
  <WorkoutEvent type="HKWorkoutEventTypeSegment" date="2025-05-26 14:53:59 +1100" duration="5.2" durationUnit="min"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="2025-05-26 14:53:59 +1100" endDate="2025-05-26 15:25:36 +1100" average="148.665" minimum="112" maximum="171" unit="count/min"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" startDate="..." endDate="..." sum="5.0570506" unit="km"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" startDate="..." endDate="..." sum="1313.89" unit="kJ"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierBasalEnergyBurned" startDate="..." endDate="..." sum="206.6" unit="kJ"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierStepCount" startDate="..." endDate="..." sum="4699.96" unit="count"/>
  <WorkoutRoute sourceName="Alex’s Apple Watch" sourceVersion="11.1" creationDate="..." startDate="..." endDate="...">
   <MetadataEntry key="HKMetadataKeySyncVersion" value="2"/>
   <FileReference path="/workout-routes/route_2025-05-26_3.25pm.gpx"/>
  </WorkoutRoute>
  <WorkoutZoneGroup type="HKQuantityTypeIdentifierHeartRate" source="system" unit="count/min">
   <WorkoutZone maximum="140" duration="1.53402" durationUnit="min"/>
   <WorkoutZone minimum="140" maximum="154" duration="12.2" durationUnit="min"/>
  </WorkoutZoneGroup>
  <Record type="HKQuantityTypeIdentifierWorkoutEffortScore" sourceName="Alex’s Apple Watch" sourceVersion="11.1" unit="appleEffortScore" creationDate="..." startDate="..." endDate="..." value="8"/>
 </Workout>
```

A `<Record>` nested in a `<Workout>` is a real record (effort scores). Older exports put
`totalDistance`, `totalEnergyBurned` and their units on the `<Workout>` element itself.
`WorkoutActivity` (multi-sport) repeats events, statistics and zones one level down.
`WorkoutStrengthTraining` holds `StrengthExercise` > `StrengthSet` > `StrengthMetric`, with `Rest`.

### Other elements

```xml
 <ActivitySummary dateComponents="2025-05-16" activeEnergyBurned="472.026" activeEnergyBurnedGoal="880" activeEnergyBurnedUnit="kJ" appleMoveTime="0" appleMoveTimeGoal="0" appleExerciseTime="32" appleExerciseTimeGoal="30" appleStandHours="11" appleStandHoursGoal="12"/>
 <Correlation type="HKCorrelationTypeIdentifierBloodPressure" sourceName="Cuff" sourceVersion="1" creationDate="..." startDate="..." endDate="...">
  <Record type="HKQuantityTypeIdentifierBloodPressureSystolic" .../>
  <Record type="HKQuantityTypeIdentifierBloodPressureDiastolic" .../>
 </Correlation>
 <Audiogram type="HKDataTypeIdentifierAudiogram" sourceName="Settings" sourceVersion="1308.4.4" device="..." creationDate="..." startDate="..." endDate="...">
  <MetadataEntry key="HKAlgorithmVersion" value="1"/>
  <SensitivityPoint frequencyValue="250" frequencyUnit="Hz" leftEarValue="6.6" leftEarUnit="dBHL" leftEarMasked="NO" leftEarClampingRangeLowerBound="6.6" rightEarValue="3.4" rightEarUnit="dBHL" rightEarMasked="NO" rightEarClampingRangeLowerBound="3.4"/>
 </Audiogram>
 <ClinicalRecord type="HKClinicalTypeIdentifierLabResultRecord" identifier="..." sourceName="..." sourceURL="..." fhirVersion="4.0.1" receivedDate="..." resourceFilePath="/clinical-records/Observation-XYZ.json"/>
```

`ActivitySummary` holds Apple's own resolved daily totals, which makes it a free check on
Meridian's source resolution for active energy, exercise minutes and stand hours. Steps are
not in it.

## Attachments

ECG CSV: header lines `Name`, `Date of Birth`, `Recorded Date`, `Classification`, `Symptoms`,
`Software Version`, `Device`, `Sample Rate` (`512 hertz`), two blank lines, `Lead,Lead I`,
`Unit,µV`, a blank line, then one voltage per line (about 15,000 lines). Meridian drops the
name and date-of-birth lines at parse time.

GPX 1.1: `<trkpt lon lat><ele/><time>2025-06-03T08:33:57Z</time><extensions><speed/><course/><hAcc/><vAcc/></extensions></trkpt>`,
one point per second, times in UTC.

## What a typical Watch wearer's export contains

Types seen, most frequent first: PhysicalEffort, HeartRate, ActiveEnergyBurned,
DistanceWalkingRunning, BasalEnergyBurned, StepCount, AppleStandTime, AppleExerciseTime,
HeartRateVariabilitySDNN, EnvironmentalAudioExposure, RespiratoryRate, WalkingSpeed,
WalkingStepLength, WalkingDoubleSupportPercentage, SleepAnalysis, AppleStandHour,
HeadphoneAudioExposure, WalkingAsymmetryPercentage, OxygenSaturation, TimeInDaylight,
FlightsClimbed, DietaryWater, EnvironmentalSoundReduction, StairAscentSpeed,
StairDescentSpeed, HandwashingEvent, RestingHeartRate, WalkingHeartRateAverage,
WorkoutEffortScore, EstimatedWorkoutEffortScore, AppleSleepingWristTemperature,
WaterTemperature, AppleWalkingSteadiness, AtrialFibrillationBurden,
SixMinuteWalkTestDistance, AudioExposureEvent, SwimmingStrokeCount, DistanceSwimming,
MindfulSession, HighHeartRateEvent, VO2Max, DistanceCycling, UnderwaterDepth, RunningPower,
RunningSpeed, BodyMass, HeartRateRecoveryOneMinute, Height, NumberOfAlcoholicBeverages,
RunningStrideLength, RunningVerticalOscillation, RunningGroundContactTime, BodyMassIndex,
BodyFatPercentage, LeanBodyMass, DietaryCaffeine, and `HKDataTypeSleepDurationGoal`.

Sources by volume: the Watch (about 88% of records), the iPhone (9%, mobility and steps),
gym treadmills through GymKit (2%), a smart water bottle, a sleep app, a gym body-composition
scale. iPhone and Watch both write steps, distance, flights and energy for the same minutes,
which is the overlap that source resolution must not double count.

Absent from this export: symptoms, State of Mind, medications, blood pressure, glucose,
clinical records, cycle tracking. Fixtures must still cover them (PLAN.md 28.1).
