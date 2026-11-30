import AppKit
import Foundation

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 2,
      ["check", "quit"].contains(arguments[0]),
      arguments[1].hasPrefix("/") else {
    fputs("Usage: mac-lifecycle <check|quit> <absolute-app-path>\n", stderr)
    exit(2)
}
let action = arguments[0]
let expected = URL(fileURLWithPath: arguments[1]).standardizedFileURL.resolvingSymlinksInPath()
let matches = NSRunningApplication.runningApplications(withBundleIdentifier: "local.bloom.companion")
    .filter { $0.bundleURL?.standardizedFileURL.resolvingSymlinksInPath() == expected }

if action == "quit" {
    for application in matches {
        guard application.terminate() else {
            fputs("Could not request graceful quit\n", stderr)
            exit(1)
        }
    }
    let deadline = Date().addingTimeInterval(8)
    while matches.contains(where: { !$0.isTerminated }) && Date() < deadline {
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    }
    guard matches.allSatisfy({ $0.isTerminated }) else {
        fputs("App has not exited\n", stderr)
        exit(1)
    }
    print("Application exited normally.")
} else {
    guard matches.count == 1 else {
        fputs("Expected one running app at the requested path\n", stderr)
        exit(1)
    }
    let policy = matches[0].activationPolicy
    print("Running application activation policy: \(policy.rawValue)")
    guard policy == .accessory else {
        fputs("Dock is not hidden\n", stderr)
        exit(1)
    }
}
