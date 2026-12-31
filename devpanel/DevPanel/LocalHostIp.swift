import Foundation

// MARK: - LAN IP

/// The Mac's LAN IPv4, shown in the header so the local dev server can be
/// reached from another device (a phone on the same Wi-Fi). Loopback is useless
/// for that, so a site-local address (`192.168.x`, `10.x`, `172.16–31.x`) wins
/// when one exists.
enum LocalHostIp {

    /// RFC-1918 private ranges — the addresses a phone on the same network can
    /// actually reach.
    static func isSiteLocal(_ ip: String) -> Bool {
        if ip.hasPrefix("10.") || ip.hasPrefix("192.168.") { return true }
        if ip.hasPrefix("172.") {
            let octets = ip.split(separator: ".")
            if octets.count >= 2, let second = Int(octets[1]) { return (16...31).contains(second) }
        }
        return false
    }

    /// Pure selection rule (unit-testable, no IO): a site-local IPv4 if any,
    /// else the first non-loopback IPv4, else `nil`.
    static func pick(_ candidates: [String]) -> String? {
        let usable = candidates.filter { !$0.hasPrefix("127.") }
        return usable.first(where: isSiteLocal) ?? usable.first
    }

    /// Every IPv4 address bound to an up interface (loopback included — `pick`
    /// drops it), in the order `getifaddrs` reports them.
    static func ipv4Addresses() -> [String] {
        var out: [String] = []
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0 else { return out }
        defer { freeifaddrs(head) }
        var cursor = head
        while let cur = cursor {
            defer { cursor = cur.pointee.ifa_next }
            let flags = Int32(cur.pointee.ifa_flags)
            guard (flags & IFF_UP) == IFF_UP, let sa = cur.pointee.ifa_addr,
                  sa.pointee.sa_family == UInt8(AF_INET) else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(sa, socklen_t(sa.pointee.sa_len), &host, socklen_t(host.count),
                           nil, 0, NI_NUMERICHOST) == 0 {
                out.append(String(cString: host))
            }
        }
        return out
    }

    /// The best LAN IPv4 for this Mac right now, or `nil` if none is bound.
    static func current() -> String? { pick(ipv4Addresses()) }
}
