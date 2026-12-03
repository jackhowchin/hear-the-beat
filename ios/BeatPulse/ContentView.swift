import SwiftUI

struct ContentView: View {
    @ObservedObject var model: AppModel
    @ObservedObject private var haptics: HapticEngine

    init(model: AppModel) {
        self.model = model
        self.haptics = model.haptics
    }

    var body: some View {
        VStack(spacing: 12) {
            Text(haptics.supportsHaptics ? "Haptics: supported" : "Haptics: NOT supported")
                .font(.headline)
                .foregroundColor(haptics.supportsHaptics ? .primary : .red)
            Text(haptics.statusText)
                .font(.subheadline)
                .multilineTextAlignment(.center)

            laptopLink

            Button(action: model.preflightPulse) {
                Text("Pre-flight pulse")
                    .font(.title2.bold())
                    .frame(maxWidth: .infinity, minHeight: 72)
            }
            .buttonStyle(.borderedProminent)
            .tint(.orange)

            Picker("Pulse style", selection: $model.style) {
                ForEach(PulseStyle.allCases) { s in Text(s.label).tag(s) }
            }
            .pickerStyle(.menu)

            HStack(spacing: 8) {
                Button("Single pulse", action: model.singlePulse)
                    .buttonStyle(.bordered)
                Button("Stop", action: model.stop)
                    .buttonStyle(.bordered)
                    .tint(.red)
            }
            Button(action: model.selfTest) {
                Text("Self-test \(Config.selfTestBeatCount) beats at \(Int((Config.ioiSeconds * 1000).rounded())) ms")
                    .frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.borderedProminent)
            Button(action: model.rhythmDemo) {
                Text("Rhythm demo: \(Int(Config.rhythmDemoSeconds)) s at \(Config.beatsPerMinute) BPM")
                    .frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.bordered)

            ScrollView {
                Text(model.logText.isEmpty ? "Log is empty." : model.logText)
                    .font(.system(.caption, design: .monospaced))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
            }
            .padding(8)
            .background(Color(.secondarySystemBackground))
            .cornerRadius(8)
        }
        .padding()
        .onAppear(perform: model.onAppear)
    }

    /// Stage 2: the link to the laptop. Address and port are remembered.
    private var laptopLink: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                TextField("Laptop address, e.g. 192.168.1.20", text: $model.host)
                    .textFieldStyle(.roundedBorder)
                    .keyboardType(.numbersAndPunctuation)
                    .autocapitalization(.none)
                    .disableAutocorrection(true)
                TextField("Port", text: $model.portText)
                    .textFieldStyle(.roundedBorder)
                    .keyboardType(.numberPad)
                    .frame(width: 70)
            }
            HStack(spacing: 8) {
                Button("Connect", action: model.connect).buttonStyle(.borderedProminent)
                Button("Disconnect", action: model.disconnect).buttonStyle(.bordered)
            }
            Text("\(model.link.connected ? "Connected" : "Not connected") | \(model.link.armed ? "ARMED" : "not armed") | RTT \(rttText)")
                .font(.system(.footnote, design: .monospaced))
                .foregroundColor(model.link.armed ? .green : .primary)
            Text(model.link.message).font(.caption).foregroundColor(.secondary)
            if let block = model.link.lastBlock { Text(block).font(.caption) }
            if let start = model.link.lastStart { Text(start).font(.caption2).foregroundColor(.secondary) }
        }
    }

    private var rttText: String {
        model.link.lastRttMs.map { String(format: "%.1f ms", $0) } ?? "n/a"
    }
}
