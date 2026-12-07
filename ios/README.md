# BeatPulse (iPhone haptic client, stages 1 and 2)

A small iPhone app that plays the beat as strong vibration. Stage 1 (the self-test, no network) checks that the
pulses are felt, steady and measurable: everything is started with buttons on the phone. Stage 2 (the network
client) connects to the laptop over the local network: the laptop sends one pattern per block and this app plays
it, starting it once at a time agreed through a clock sync. Stage 1 still works unchanged.

## What you need

- A Mac with Xcode installed (any recent version; open it once so it finishes installing components).
- The iPhone, a USB cable, and an Apple ID (a free one is fine).
- iPhone 8 or newer (older models have no Core Haptics). iOS 15 or newer.

The app can only be installed from a **Mac**: Xcode does not exist on Windows. A phone that already has the app can be
used with any laptop (Mac or Windows) by typing the laptop's address into the app. See `../SETUP.md` and
`../HUMAN_GUIDE.md` for the whole rig.

## Steps on the Mac

1. Open `ios/BeatPulse.xcodeproj` in Xcode (double-click it).
2. In Xcode: Settings > Accounts > add your Apple ID if it is not there.
3. Click the blue BeatPulse project in the left list, select the BeatPulse target, tab
   "Signing & Capabilities". Tick "Automatically manage signing" and pick your Personal Team.
4. Optional, so the team survives a regenerated project: copy `ios/Local.xcconfig.example` to
   `ios/Local.xcconfig` and put your Team ID in it (the file explains where to find it). It is git-ignored and not part of a
   hand-out zip. **You do not need it to install:** `Signing.xcconfig` includes it only if it exists, so on a copy without
   it, step 3 (pick your own Personal Team) is enough. If Xcode says the bundle identifier is not available, add your
   initials to the end of `se.kth.dt2140g11.beatpulse`. Xcode then writes your team into `BeatPulse.xcodeproj/project.pbxproj`
   of your copy; do not pass that folder on without `npm run pack`, which refuses to build a zip that contains a team id.
5. Connect the iPhone by cable, unlock it, tap "Trust This Computer" if asked.
6. Top bar in Xcode: choose your iPhone as the run destination, press Run (the play button).
   The first run on a new iPhone asks to enable Developer Mode (Settings > Privacy & Security >
   Developer Mode, then restart the phone) and Xcode will wait for it.

## Steps on the phone

1. First launch may say "Untrusted Developer". Go to Settings > General > VPN & Device Management,
   tap your Apple ID under Developer App, tap Trust.
2. Check that vibration is allowed: Settings > Accessibility > Touch > Vibration must be ON, and the
   ring/silent switch does not matter. Turn Low Power Mode off. Haptics can be silently disabled by
   these settings and the app cannot detect that, which is why the pre-flight button exists.
3. A build from a free Apple ID stops launching after 7 days. Press Run again from Xcode to renew it.

## On-device checklist

1. Open the app. The top line must say "Haptics: supported" and the status "Engine running".
2. Press the big orange "Pre-flight pulse". You must feel one strong buzz. If not, fix step 2 above.
3. Feel test through the jogging belt: strap the phone to the abdomen as in the study. For each style in
   the picker (A to E), press "Single pulse" a few times, then play a short self-test and rank how clear
   and strong each feels. Write the ranking down. Pick the style for the study from this. First result
   (2 Dec): A to C were not felt clearly enough, only the long pre-flight shape was, so style E (continuous,
   400 ms, intensity 1, sharpness 0.5) is the default and the rig's default pulse matches it.
   The "Rhythm demo" button plays 30 s at 80 BPM (a kick on every beat, a double kick at the end of bars 4 and 10,
   a break in bar 7) so the rhythm can be felt. It is a feel test only; the study cue is a steady beat.
4. Timing test: put the phone on a table next to the laptop microphone, record audio (raw, no
   processing) in any recorder, pick one style, press "Self-test 240 beats at 750 ms" and leave it for the
   full 3 minutes (the screen stays on by itself; keep the app in the foreground).
   Compare onsets in the recording against the CSV (next section). Good result: constant delay and the
   spread of onset times (standard deviation) about 10 ms or less over the block, no drift trend.
5. Note anything in the on-screen log such as "Engine stopped" and its reason.

## Network test with the laptop (stage 2)

The tab is the protocol server (it owns the master clock); a hub only relays frames. Until the real server exists,
`tools/dev-hub.ts` is a stand-in, and `dev/haptic-test.html` is a plain tab page that drives the phone.

**On the Mac** (laptop and phone on the same Wi-Fi, no VPN, no guest network that isolates clients):

1. `npm install` once, then `npx tsx tools/dev-hub.ts`. It prints the laptop's addresses, for example
   `phone app: enter 192.168.1.20 and port 8080`. The rig server (`npm run session`) uses the same port, so run one of the two at a time; against the rig server the phone gets the same address and port. Use the address of the Wi-Fi interface (`ipconfig getifaddr en0`
   prints it too on a Mac, and `npm run doctor` on any computer).
2. In a second terminal: `npx vite --port 5175 --strictPort --host 127.0.0.1`, then open
   `http://127.0.0.1:5175/dev/haptic-test.html` in Chrome and press Connect (the URL field defaults to the hub
   on port 8080).

**On the phone** (once):

1. Settings > Accessibility > Touch > Vibration: ON. Low Power Mode off. Do Not Disturb or a Focus on.
2. Settings > Display & Brightness > Auto-Lock: Never (the app also keeps the screen awake while it is in the
   foreground).
3. Open BeatPulse. Type the laptop address and the port in the two fields at the top and press Connect. The
   address and port are remembered; the app reconnects by itself when it starts or when the link drops.
4. The first connection triggers "BeatPulse would like to find and connect to devices on your local network".
   Allow it. If it was refused, turn it on in Settings > Privacy & Security > Local Network > BeatPulse.
5. The line under the fields must read "Connected | ARMED | RTT x ms". ARMED needs the engine running and the
   app in the foreground. The RTT is the phone's own ping to the tab; it appears after about two seconds.
6. For a real run, start Guided Access (Settings > Accessibility > Guided Access, turn it on; open BeatPulse,
   triple-click the side button, Options, turn Touch OFF, press Start) so the jogging belt cannot tap the screen.
   Triple-click and the passcode ends it.

**Then on the tab page:** the page shows the phone link and ARMED state. Press Sync (offset and RTT appear; the
validator wants a minimum RTT of 20 ms or less), Preflight pulse (three buzzes on the phone: say whether you felt
them), then Run block (syncs again, picks T0 as now plus the lead, sends the 240 beat pattern, the phone starts it
once). The page shows the requested start, the phone's reported start call and the lead it computed. Put the phone
on a table next to a microphone to measure the onsets as in the stage 1 timing test.

If the phone connects but the tab shows no phone, the hub is not reachable from the phone: check the address, that
the firewall allows Node to accept incoming connections (System Settings > Network > Firewall), and the Local
Network permission above.

### What the app sends and does

`hello` and `arm` on connect (armed means engine running and app in the foreground), a `heartbeat` every second,
`sync_pong` for every `sync_ping` (the receive stamp is taken at the earliest point the frame is in hand), and a
ping of its own every two seconds only to show the RTT. A `block_pattern` is handled in this order: make the player,
read engine time and phone uptime back to back, answer `pattern_ready {ok: false, error: "late"}` if the start is
less than 500 ms ahead (nothing starts), otherwise make the one `start(atTime:)` call and send `pattern_ready` ok
and `pattern_started` (`engine_time_s`, `engine_start_at_s`, `uptime_ms`, `requested_start_ms`) at once. All `*_ms`
fields on the wire are milliseconds of the phone's monotonic clock (`systemUptime` times 1000); the CSV of the
stage 1 self-test keeps seconds. `engine_stopped {reason}` goes out when the engine stops or resets, then the app
restarts it and re-sends `arm`.

### Headless protocol check (no phone needed)

`ios/Headless/run.sh` compiles the app's own protocol files with a simulated engine, then runs the dev hub, the real
tab-side port and that stand-in over real sockets and prints PASS or FAIL per check. It proves the wire format, the
units, the pre-advance sign and the late refusal. It cannot prove anything about the Taptic Engine.

## The CSV

Each self-test writes `BeatPulse_selftest_<date>_<time>.csv`. To get it: Files app > On My iPhone >
BeatPulse, then share it (AirDrop or cable). Lines starting with `#` hold the record: device, style,
interval, and the engine time and phone uptime at the moment of the start call. Then one row per beat:

| column | meaning |
|---|---|
| beat | 0 is the first beat |
| is_lead_in | 1 for the first 8 beats (warm-up, excluded from analysis) |
| nominal_offset_s | beat number times 0.75 s |
| nominal_engine_time_s | where the beat should sound on the haptic engine clock |
| nominal_uptime_s | the same on the phone's uptime clock, in seconds since boot |

These are the planned beat times, not measured ones. The pattern starts 0.25 s after the start call.
To measure: detect the buzz onsets in the recording. Subtract `nominal_offset_s` from each onset's
recording time, after aligning on beat 0. A constant remainder is the latency, a slope across the 3
minutes is drift, and the scatter around the mean is the spread. In pandas: `read_csv(path, comment="#")`.

Style D (double pulse) plays two pulses per beat, 80 ms apart. The beat time is the first one.

## Developer notes

- `project.yml` generates the Xcode project: `brew install xcodegen`, then `xcodegen generate` in `ios/`.
  The generated `BeatPulse.xcodeproj` is committed so you do not need XcodeGen to just run the app.
- All tunables are in `BeatPulse/Config.swift`. Protocol constants that mirror the TypeScript config (version,
  minimum start lead, heartbeat, path, port) are compared with the TypeScript values by a test.
- Tests (Product > Test in Xcode, or `xcodebuild test -project BeatPulse.xcodeproj -scheme BeatPulse -destination
  'platform=iOS Simulator,name=iPhone 17'`): `PatternBuilderTests`, `ProtocolFixtureTests` and `HapticClientTests`.
  The protocol tests decode and re-encode the JSON files in `BeatPulseTests/Fixtures/`, which are WRITTEN BY the
  TypeScript side: after any protocol change run `npx tsx tools/export-protocol-fixtures.ts` (a TypeScript test
  fails when the files are stale), then `xcodegen generate` if files were added.
- Layout: `Protocol.swift` (messages), `HapticClient.swift` (protocol logic, no UI and no hardware),
  `WebSocketTransport.swift`, `EngineBackend.swift` and `HapticEngine.swift` (hardware), `AppModel.swift` and
  `ContentView.swift` (screen).
- The Simulator has no haptic hardware: the app launches there and shows "NOT supported", nothing plays.
