import Foundation

// MARK: - headless self-test

// Drives the real CommandRunner — output streaming AND the environment
// passthrough the worktree picker relies on — and the pure rules, then exits
// 0/1. Lets the tests (and build.sh) verify the runtime path without a click.

private func runOnce(_ executable: String, _ args: [String], _ env: [String: String]?) -> (String, Int32) {
    let runner = CommandRunner(callbackQueue: DispatchQueue(label: "devpanel.selftest"))
    var out = ""
    var status: Int32 = -999
    let done = DispatchSemaphore(value: 0)
    runner.onOutput = { out += $0 }
    runner.onExit = { status = $0; done.signal() }
    runner.run(executable: executable, arguments: args, environment: env)
    _ = done.wait(timeout: .now() + 10)
    return (out, status)
}

private func streamingWorks() -> Bool {
    let (first, status) = runOnce("/bin/sh", ["-c", "printf 'SELFTEST_OK\\n'"], nil)
    guard status == 0, first.contains("SELFTEST_OK") else { return false }
    // Repeated: output printed right before exit used to be dropped when the
    // exit won the race against the pipe reader (rarely, hence the repeats).
    for _ in 0..<200 {
        let (out, code) = runOnce("/bin/sh", ["-c", "printf 'ROOT=%s\\n' \"$DEVPANEL_REPO_ROOT\""],
                                  ["DEVPANEL_REPO_ROOT": "/tmp/devpanel-selftest-root"])
        if code != 0 || !out.contains("ROOT=/tmp/devpanel-selftest-root") { return false }
    }
    return true
}

/// Stop takes the action's children with it (a Gradle or sbt it started), not only the shell.
private func stopWorks() -> Bool {
    let runner = CommandRunner(callbackQueue: DispatchQueue(label: "devpanel.selftest.stop"))
    var out = ""
    let started = DispatchSemaphore(value: 0)
    let done = DispatchSemaphore(value: 0)
    runner.onOutput = { out += $0; started.signal() }
    runner.onExit = { _ in done.signal() }
    runner.run(executable: "/bin/sh", arguments: ["-c", "sleep 30 & echo $!; wait"])
    _ = started.wait(timeout: .now() + 10)
    runner.stop()
    _ = done.wait(timeout: .now() + 10)
    guard let child = Int32(out.trimmingCharacters(in: .whitespacesAndNewlines)) else { return false }
    for _ in 0..<50 where kill(child, 0) == 0 { usleep(100_000) }
    let gone = kill(child, 0) != 0
    if !gone { kill(child, SIGKILL) }
    return gone
}

/// Several services run at once, and stopping one leaves the others running.
private func servicesRunSideBySide() -> Bool {
    let runners = (0..<2).map { CommandRunner(callbackQueue: DispatchQueue(label: "devpanel.selftest.service\($0)")) }
    let exits = runners.map { runner -> DispatchSemaphore in
        let exited = DispatchSemaphore(value: 0)
        runner.onExit = { _ in exited.signal() }
        runner.run(executable: "/bin/sh", arguments: ["-c", "sleep 30"])
        return exited
    }
    let together = runners.allSatisfy(\.isRunning)
    runners[0].stop()
    let firstStopped = exits[0].wait(timeout: .now() + 10) == .success
    let secondRuns = runners[1].isRunning
    runners[1].stop()
    let secondStopped = exits[1].wait(timeout: .now() + 10) == .success
    return together && firstStopped && secondRuns && secondStopped && !runners.contains(where: \.isRunning)
}

/// The real button command line reaches devpanel.py (an unknown button prints its
/// usage and exits 2), and a runner path that is shell syntax stays a path.
private func commandLineWorks(_ installation: Installation) -> Bool {
    let (out, status) = runOnce("/bin/bash", installation.arguments(button: "bogus", variant: nil), nil)
    let marker = NSTemporaryDirectory() + "devpanel-selftest-injected-\(getpid())"
    let hostile = Installation(runner: "/nonexistent/$(touch \(marker))", config: installation.config)
    let (_, injected) = runOnce("/bin/bash", hostile.arguments(button: "bogus", variant: nil), nil)
    return status == 2 && out.contains("usage: devpanel.py")
        && injected == 2 && !FileManager.default.fileExists(atPath: marker)
}

/// Site-local wins over a public address regardless of order, loopback is never
/// offered, and a lone non-loopback is the fallback (172.32 is not site-local).
private func addressRuleWorks() -> Bool {
    let picks: [([String], String?)] = [
        (["8.8.8.8", "192.168.1.5"], "192.168.1.5"), (["8.8.8.8", "10.0.0.4"], "10.0.0.4"),
        (["172.20.0.3"], "172.20.0.3"), (["172.32.0.1"], "172.32.0.1"), (["8.8.8.8"], "8.8.8.8"),
        (["127.0.0.1", "127.0.0.53"], nil), ([], nil),
    ]
    let ranges = [("172.16.0.1", true), ("172.31.9.9", true), ("172.15.0.1", false), ("172.32.0.1", false)]
    return picks.allSatisfy { LocalHostIp.pick($0.0) == $0.1 }
        && ranges.allSatisfy { LocalHostIp.isSiteLocal($0.0) == $0.1 }
}

private func configWorks(_ installation: Installation) -> Bool {
    guard let config = try? PanelConfig.load(installation.config) else { return false }
    let consoles = Set(config.allConsoles.map(\.id))
    return !config.runnable.isEmpty && config.runnable.allSatisfy { consoles.contains($0.console) }
        && (config.services ?? []).compactMap(\.open_url).allSatisfy { URL(string: $0) != nil }
        && config.repoRoot(configPath: installation.config).hasPrefix("/")
        && worktreePaths("worktree /a b\nHEAD x\n\nworktree /c\n") == ["/a b", "/c"]
}

func runSelfTest(_ installation: Installation) -> Never {
    let results = [("stream", streamingWorks()), ("stop", stopWorks()),
                   ("services", servicesRunSideBySide()), ("command", commandLineWorks(installation)),
                   ("ip", addressRuleWorks()), ("config", configWorks(installation))]
    let failed = results.filter { !$0.1 }.map(\.0)
    print(failed.isEmpty ? "SELFTEST_OK stream+stop+services+command+ip+config" : "SELFTEST_FAIL \(failed)")
    exit(failed.isEmpty ? 0 : 1)
}
