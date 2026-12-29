// Package routing maps public hostnames to tunnels.
package routing

import (
	"crypto/rand"
	"encoding/base32"
	"net"
	"regexp"
	"strings"
)

// GeneratedPrefix marks names the gateway made up. They are never reserved
// for a user, so they do not count against the reservation quota.
const GeneratedPrefix = "t-"

var nameRE = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{1,48}[a-z0-9])$`)

var reserved = map[string]bool{
	"www": true, "api": true, "app": true, "admin": true, "auth": true,
	"login": true, "connect": true, "dashboard": true, "status": true,
	"docs": true, "mail": true, "smtp": true, "ftp": true, "cdn": true,
	"static": true, "assets": true, "support": true, "billing": true,
	"security": true, "abuse": true, "gateway": true, "devtunnel": true,
}

// ValidName reports whether name may be used as a tunnel subdomain. "--" is
// refused because it would allow punycode (xn--) lookalike names.
func ValidName(name string) bool {
	return nameRE.MatchString(name) && !reserved[name] && !strings.Contains(name, "--")
}

// IsGenerated reports whether name has the form GenerateName produces.
func IsGenerated(name string) bool { return strings.HasPrefix(name, GeneratedPrefix) }

// GenerateName returns an unguessable name with 80 bits of randomness.
func GenerateName() string {
	b := make([]byte, 10)
	rand.Read(b) // never fails; crypto/rand aborts the program instead
	return GeneratedPrefix + strings.ToLower(base32.StdEncoding.EncodeToString(b))
}

// Hostname lower-cases host and removes any port and trailing dot.
func Hostname(host string) string {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return strings.ToLower(strings.TrimSuffix(host, "."))
}

// Subdomain extracts the tunnel name from a request's Host. Only a direct
// child of base matches: the wildcard certificate covers nothing deeper.
func Subdomain(host, base string) (string, bool) {
	name, ok := strings.CutSuffix(Hostname(host), "."+base)
	if !ok || name == "" || strings.Contains(name, ".") {
		return "", false
	}
	return name, true
}
