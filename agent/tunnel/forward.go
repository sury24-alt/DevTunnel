package tunnel

import (
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/sury24-alt/devtunnel/gateway/protocol"
)

// RequestLog describes one forwarded request, for display.
type RequestLog struct {
	Method, Path string // Path is percent-encoded and has no query string
	Status       int    // 0 if the visitor left before a response
	Duration     time.Duration
}

// forwarder sends requests to the local application. The destination is
// fixed when the CLI starts; nothing in a request can change it.
type forwarder struct {
	target      string // host:port
	rewriteHost bool
	transport   *http.Transport
	onRequest   func(RequestLog)
}

func newForwarder(port int, rewriteHost bool, onRequest func(RequestLog)) *forwarder {
	return &forwarder{
		target: net.JoinHostPort("localhost", strconv.Itoa(port)), rewriteHost: rewriteHost, onRequest: onRequest,
		transport: &http.Transport{
			Proxy:               nil, // never send local traffic through a proxy
			DialContext:         (&net.Dialer{Timeout: 5 * time.Second}).DialContext,
			DisableCompression:  true, // pass bodies through untouched
			MaxIdleConnsPerHost: protocol.DefaultMaxStreams,
			// Shorter than the 5 s keep-alive of Node.js and Uvicorn, so a
			// request is not sent on a connection they are just closing.
			IdleConnTimeout: 3 * time.Second,
		},
	}
}

func (f *forwarder) serve(st *protocol.Stream, head *protocol.RequestHead) {
	start := time.Now()
	entry := RequestLog{Method: head.Method}
	defer func() {
		entry.Duration = time.Since(start)
		if f.onRequest != nil {
			f.onRequest(entry)
		}
	}()

	u, err := url.ParseRequestURI(head.Path)
	if err != nil {
		entry.Status = http.StatusBadRequest
		f.refuse(st, entry.Status, "The request address is not valid.")
		return
	}
	entry.Path = u.EscapedPath()
	u.Scheme, u.Host = "http", f.target
	req := (&http.Request{
		Method: head.Method, URL: u, Header: head.Header, Host: head.Host,
		Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
	}).WithContext(st.Context())
	if f.rewriteHost {
		req.Host = f.target
	}
	if head.ContentLength != 0 {
		req.Body, req.ContentLength = io.NopCloser(st), head.ContentLength
	}
	if req.Header.Get("User-Agent") == "" {
		req.Header["User-Agent"] = nil // do not let net/http add its own
	}

	resp, err := f.transport.RoundTrip(req)
	if err != nil {
		if st.Context().Err() != nil {
			return
		}
		entry.Status = http.StatusBadGateway
		f.refuse(st, entry.Status, "The tunnel works, but the application on "+f.target+" did not answer. Is it running?")
		return
	}
	defer resp.Body.Close()
	entry.Status = resp.StatusCode
	err = st.SendResponse(&protocol.ResponseHead{Status: resp.StatusCode, ContentLength: resp.ContentLength, Header: resp.Header})
	if err != nil {
		if err == protocol.ErrHeadTooLarge {
			entry.Status = http.StatusBadGateway
			f.refuse(st, entry.Status, "The application's response headers are too large.")
		}
		return
	}
	if local, ok := resp.Body.(io.ReadWriteCloser); ok && resp.StatusCode == http.StatusSwitchingProtocols {
		splice(st, local)
		return
	}
	if _, err := io.Copy(struct{ io.Writer }{st}, resp.Body); err != nil {
		// Abort instead of ending normally, so that the visitor can tell
		// that the response is incomplete.
		st.Reset(protocol.ResetInternal)
		return
	}
	_ = st.CloseWriteTrailer(resp.Trailer)
}

// splice copies an upgraded connection both ways until both sides finish.
func splice(st *protocol.Stream, local io.ReadWriteCloser) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = io.Copy(local, struct{ io.Reader }{st})
		_ = local.Close()
	}()
	_, _ = io.Copy(struct{ io.Writer }{st}, local)
	_ = st.CloseWrite()
	<-done
}

func (f *forwarder) refuse(st *protocol.Stream, code int, msg string) {
	msg = "DevTunnel: " + msg + "\n"
	err := st.SendResponse(&protocol.ResponseHead{Status: code, ContentLength: int64(len(msg)), Header: http.Header{
		"Content-Type":      {"text/plain; charset=utf-8"},
		"Content-Length":    {strconv.Itoa(len(msg))},
		"Cache-Control":     {"no-store"},
		"X-Devtunnel-Error": {http.StatusText(code)},
	}})
	if err == nil {
		_, _ = io.Copy(st, strings.NewReader(msg))
		_ = st.CloseWrite()
	}
}
