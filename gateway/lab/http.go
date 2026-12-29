package lab

import (
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
)

// Header names the fault in answers that the gateway made up, so that nobody
// mistakes them for the application's.
const Header = "X-Devtunnel-Fault"

// answer stands in for the application, which never sees the request.
func (a *Active) answer(req *http.Request) *http.Response {
	if req.Body != nil {
		_ = req.Body.Close()
	}
	s := a.Settings
	kind := "text/plain; charset=utf-8"
	body := fmt.Sprintf("%d %s (injected by DevTunnel's network lab)\n", s.Status, http.StatusText(s.Status))
	if accept := req.Header.Get("Accept"); !strings.Contains(accept, "text/html") {
		kind = "application/json"
		body = fmt.Sprintf("{\"error\": %q, \"injected_by\": \"devtunnel\"}\n", http.StatusText(s.Status))
	}
	h := http.Header{
		"Content-Type": {kind}, "Content-Length": {strconv.Itoa(len(body))},
		"Cache-Control": {"no-store"}, Header: {a.Kind},
	}
	if s.RetryAfter > 0 {
		h.Set("Retry-After", strconv.Itoa(s.RetryAfter))
	}
	length := int64(len(body))
	if req.Method == http.MethodHead {
		body = ""
	}
	return &http.Response{
		StatusCode: s.Status, Status: http.StatusText(s.Status), Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: h, ContentLength: length, Body: io.NopCloser(strings.NewReader(body)), Request: req,
	}
}
