package inspect

import (
	"bytes"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

const (
	redacted = "[redacted]"
	// Indenting makes text grow with the square of its depth: without a limit,
	// 20 KB of brackets became 200 MB.
	maxDepth = 64
)

// The same names as in sdk/browser-recorder/src/redact.ts.
var (
	// Anywhere in a name: csrfmiddlewaretoken, newPassword.
	partRE = regexp.MustCompile(`(?i)token|passw|secret|credential|api[-_]?key|private[-_]?key|access[-_]?key`)
	// Only as a whole word: "pin" is one, "shipping" is not.
	wordRE  = regexp.MustCompile(`(?i)(?:^|[^a-z])(?:pwd|pass(?:code|phrase)?|jwt|otp|pin|cvv|cvc|ssn|[cx]srf|session|sess|sid|auth|authorization|signature|sig|card[-_ ]?(?:number|no))(?:$|[^a-z])`)
	camelRE = regexp.MustCompile(`([a-z0-9])([A-Z])`)
	jwtRE   = regexp.MustCompile(`eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*`)
)

func sensitive(name string) bool {
	return partRE.MatchString(name) || wordRE.MatchString(camelRE.ReplaceAllString(name, "$1 $2"))
}

// clean removes what may hide in any text, and what PostgreSQL cannot store.
func clean(s string) string {
	s = strings.ReplaceAll(strings.ToValidUTF8(s, "\ufffd"), "\x00", "\ufffd")
	return jwtRE.ReplaceAllString(s, redacted)
}

// redactQuery works on query strings and URL-encoded forms.
func redactQuery(q string) string {
	parts := strings.Split(q, "&")
	for i, p := range parts {
		k, v, ok := strings.Cut(p, "=")
		name, err := url.QueryUnescape(k)
		if err != nil {
			name = k
		}
		// OAuth sends long codes back in the address. A coupon or postal code
		// is shorter.
		if ok && v != "" && (sensitive(name) || ((name == "code" || name == "state") && len(v) >= 16)) {
			parts[i] = k + "=" + redacted
		}
	}
	return clean(strings.Join(parts, "&"))
}

func redactPath(u *url.URL) string {
	p := clean(u.EscapedPath())
	if u.RawQuery != "" {
		p += "?" + redactQuery(u.RawQuery)
	}
	return p
}

func redactHeader(h http.Header) [][2]string {
	out := [][2]string{}
	for _, k := range slices.Sorted(maps.Keys(h)) {
		for _, v := range h[k] {
			switch {
			case strings.EqualFold(k, "Cookie") || strings.EqualFold(k, "Set-Cookie") || sensitive(k):
				v = redacted
			case strings.EqualFold(k, "Referer") || strings.EqualFold(k, "Location"):
				if u, err := url.Parse(v); err == nil {
					u.User = nil
					u.RawQuery = redactQuery(u.RawQuery)
					u.Fragment = "" // may carry OAuth tokens
					v = u.String()
				} else {
					v = redacted
				}
			}
			out = append(out, [2]string{clean(k), clean(v)})
		}
	}
	return out
}

// tooDeep reports whether JSON is nested more deeply than maxDepth.
func tooDeep(b []byte) bool {
	depth, quoted := 0, false
	for i := 0; i < len(b); i++ {
		switch c := b[i]; {
		case quoted && c == '\\':
			i++
		case c == '"':
			quoted = !quoted
		case quoted:
		case c == '[' || c == '{':
			if depth++; depth > maxDepth {
				return true
			}
		case c == ']' || c == '}':
			depth--
		}
	}
	return false
}

// redactJSON returns false if b is not JSON, because then nothing in it can
// be recognised as a secret.
func redactJSON(b []byte) (string, bool) {
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	var v any
	if d.Decode(&v) != nil {
		return "", false
	}
	if _, err := d.Token(); err != io.EOF {
		return "", false
	}
	var out bytes.Buffer
	e := json.NewEncoder(&out)
	e.SetEscapeHTML(false)
	e.SetIndent("", "  ")
	if e.Encode(redactValue(v)) != nil {
		return "", false
	}
	return strings.TrimSpace(out.String()), true
}

func redactValue(v any) any {
	switch v := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, x := range v {
			if x != nil && x != "" && sensitive(k) {
				out[clean(k)] = redacted
			} else {
				out[clean(k)] = redactValue(x)
			}
		}
		return out
	case []any:
		for i, x := range v {
			v[i] = redactValue(x)
		}
	case string:
		return clean(v)
	}
	return v
}
