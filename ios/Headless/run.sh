#!/bin/sh
# Builds the headless phone stand-in from the app's own protocol files and runs the end-to-end protocol check
# against the dev hub and the real tab-side haptic port. Needs the Swift toolchain (Xcode) and Node 24.
set -e
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
out="$(mktemp -d)"
swiftc -swift-version 5 -o "$out/headless-phone" "$here/main.swift" \
  "$here/../BeatPulse/Protocol.swift" "$here/../BeatPulse/HapticClient.swift" \
  "$here/../BeatPulse/WebSocketTransport.swift" "$here/../BeatPulse/Config.swift" \
  "$here/../BeatPulse/PatternBuilder.swift"
cd "$repo"
npx tsx tools/e2e-headless.ts "$out/headless-phone"
