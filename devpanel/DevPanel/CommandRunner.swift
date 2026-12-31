import Foundation

// MARK: - Command runner (streams a subprocess)

/// Runs a command as a child process, streaming merged stdout+stderr to
/// `onOutput` and the exit code to `onExit`, both on `callbackQueue`.
final class CommandRunner {
    private let callbackQueue: DispatchQueue
    private var process: Process?
    var onOutput: ((String) -> Void)?
    var onExit: ((Int32) -> Void)?

    init(callbackQueue: DispatchQueue = .main) { self.callbackQueue = callbackQueue }

    var isRunning: Bool { process?.isRunning ?? false }

    func run(executable: String, arguments: [String], environment: [String: String]? = nil) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: executable)
        p.arguments = arguments
        if let extra = environment {
            p.environment = ProcessInfo.processInfo.environment.merging(extra) { _, new in new }
        }
        let drained = stream(from: p)
        p.terminationHandler = { [weak self] proc in
            // What the child printed just before exiting can still be in the
            // pipe; wait for EOF so it reaches onOutput before onExit. Bounded,
            // because a forked grandchild (a JVM sbt forks) can hold the pipe
            // open long after the action itself has exited.
            _ = drained.wait(timeout: .now() + 1)
            self?.process = nil
            self?.callbackQueue.async { self?.onExit?(proc.terminationStatus) }
        }

        self.process = p
        do {
            try p.run()
        } catch {
            self.process = nil
            callbackQueue.async {
                self.onOutput?("✗ failed to start: \(error.localizedDescription)\n")
                self.onExit?(-1)
            }
        }
    }

    /// Feed the child's merged stdout+stderr to `onOutput`; the semaphore is signalled at EOF.
    private func stream(from process: Process) -> DispatchSemaphore {
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        let drained = DispatchSemaphore(value: 0)
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty else {          // EOF: every writer has closed the pipe
                handle.readabilityHandler = nil
                drained.signal()
                return
            }
            let text = String(decoding: data, as: UTF8.self)
            self?.callbackQueue.async { self?.onOutput?(text) }
        }
        return drained
    }

    /// SIGTERM the child's whole process group, so sbt/gradle children die too.
    func stop() {
        guard let p = process, p.isRunning else { return }
        kill(-p.processIdentifier, SIGTERM)
        p.terminate()
    }
}
