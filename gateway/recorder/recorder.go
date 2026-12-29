// Package recorder adds the bug recorder to the pages of visitors who opened
// a recording link, so that applications need no changes.
package recorder

import (
	"bytes"
	_ "embed"
	"io"
	"net/http"
	"regexp"
	"strings"
)

const (
	// Prefix holds the paths that the gateway answers itself on every tunnel.
	Prefix     = "/__devtunnel/"
	ScriptPath = Prefix + "recorder.js"

	searchLimit = 64 << 10
)

// Script is built from sdk/browser-recorder with `make recorder`.
//
//go:embed recorder.js
var Script []byte

// IsPage reports whether a request loads a document, not data for one.
func IsPage(r *http.Request) bool {
	if r.Method != http.MethodGet {
		return false
	}
	// Browsers send Sec-Fetch-Dest only over HTTPS and to localhost.
	if dest := r.Header.Get("Sec-Fetch-Dest"); dest != "" {
		return dest == "document"
	}
	return strings.Contains(r.Header.Get("Accept"), "text/html")
}

var nonceRE = regexp.MustCompile(`'nonce-([A-Za-z0-9+/_=-]+)'`)

// Inject adds the script to an HTML response.
func Inject(resp *http.Response) {
	h := resp.Header
	if !strings.HasPrefix(strings.ToLower(h.Get("Content-Type")), "text/html") || h.Get("Content-Encoding") != "" ||
		resp.StatusCode == http.StatusNoContent || (resp.StatusCode >= 300 && resp.StatusCode < 400) {
		return
	}
	tag := `<script src="` + ScriptPath + `"`
	if m := nonceRE.FindStringSubmatch(h.Get("Content-Security-Policy")); m != nil {
		tag += ` nonce="` + m[1] + `"`
	}
	resp.Body = &injector{ReadCloser: resp.Body, tag: tag + "></script>"}
	resp.ContentLength = -1
	h.Del("Content-Length")
	h.Del("Etag")
	h.Del("Last-Modified")
	h.Del("Accept-Ranges")
	// Without the recording, this page must come from the application again.
	h.Set("Cache-Control", "no-store")
}

type injector struct {
	io.ReadCloser
	tag  string
	buf  []byte // read, but not passed on yet
	done bool   // the tag has been placed
	err  error
}

func (i *injector) Read(p []byte) (int, error) {
	for !i.done {
		chunk := make([]byte, 16<<10)
		n, err := i.ReadCloser.Read(chunk)
		i.buf = append(i.buf, chunk[:n]...)
		i.err = err
		at := position(i.buf, err != nil || len(i.buf) >= searchLimit)
		if at >= 0 {
			i.buf = append(i.buf[:at:at], append([]byte(i.tag), i.buf[at:]...)...)
			i.done = true
		}
	}
	if len(i.buf) > 0 {
		n := copy(p, i.buf)
		i.buf = i.buf[n:]
		return n, nil
	}
	if i.err != nil {
		return 0, i.err
	}
	return i.ReadCloser.Read(p)
}

var (
	headRE = regexp.MustCompile(`(?i)<head(?:\s[^>]*)?>`)
	bodyRE = regexp.MustCompile(`(?i)<body[\s>]`)
	topRE  = regexp.MustCompile(`(?i)^\s*(?:<!doctype[^>]*>)?\s*(?:<html[^>]*>)?`)
)

// position returns where the script goes: first in the head, so that it runs
// before the application's own scripts. It returns -1 to ask for more.
func position(b []byte, last bool) int {
	if m := headRE.FindIndex(b); m != nil {
		return m[1]
	}
	if m := bodyRE.FindIndex(b); m != nil {
		return m[0]
	}
	if !last {
		return -1
	}
	if len(bytes.TrimSpace(b)) == 0 {
		return len(b)
	}
	return topRE.FindIndex(b)[1]
}
