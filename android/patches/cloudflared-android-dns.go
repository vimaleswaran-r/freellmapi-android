package main

import (
	"context"
	"net"
	"os"
	"strings"
	"time"
)

// Android apps do not have /etc/resolv.conf, and Termux's patched Go toolchain
// hardcodes /data/data/com.termux/files/usr/etc/resolv.conf which is unreadable
// outside Termux. Inject ConnectivityManager DNS servers via FREEAPI_ANDROID_DNS
// with resilient public resolvers as a fallback so Quick Tunnels resolve on-device.
func init() {
	servers := parseAndroidDNSServers(os.Getenv("FREEAPI_ANDROID_DNS"))
	net.DefaultResolver.PreferGo = true
	net.DefaultResolver.Dial = func(ctx context.Context, network, _ string) (net.Conn, error) {
		proto := "udp"
		if strings.HasPrefix(network, "tcp") {
			proto = "tcp"
		}
		var lastErr error
		for _, srv := range servers {
			d := net.Dialer{Timeout: 4 * time.Second}
			conn, err := d.DialContext(ctx, proto, srv)
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
		if lastErr != nil {
			return nil, lastErr
		}
		return (&net.Dialer{Timeout: 4 * time.Second}).DialContext(ctx, proto, "1.1.1.1:53")
	}
}

func parseAndroidDNSServers(raw string) []string {
	var out []string
	seen := map[string]bool{}
	add := func(entry string) {
		s := strings.TrimSpace(entry)
		if s == "" {
			return
		}
		if _, _, err := net.SplitHostPort(s); err != nil {
			s = net.JoinHostPort(s, "53")
		}
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	for _, part := range strings.Split(raw, ",") {
		add(part)
	}
	add("1.1.1.1:53")
	add("8.8.8.8:53")
	return out
}
