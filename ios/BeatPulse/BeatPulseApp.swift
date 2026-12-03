import SwiftUI

@main
struct BeatPulseApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView(model: model)
                .onChange(of: scenePhase) { phase in
                    if phase == .active { model.onBecameActive() }
                    model.onForegroundChange(phase == .active)
                }
        }
    }
}
