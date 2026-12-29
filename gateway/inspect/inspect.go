// Package inspect keeps a redacted copy of requests for the dashboard. It
// does so only for workspaces that turned inspection on, for visitors who are
// recording a bug, and for replayed requests. Secrets are removed here, before anything leaves the
// gateway's memory.
package inspect

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	maxBody    = 32 << 10 // larger bodies are described, not kept
	maxPending = 4 << 20  // bytes waiting for the next report
)

// Body describes a request or response body. Text is set only if secrets in
// it could be recognised; otherwise Omitted says why not.
type Body struct {
	Type    string `json:"type"`
	Size    int64  `json:"size"`
	Text    string `json:"text,omitempty"`
	Omitted string `json:"omitted,omitempty"`
}

type Message struct {
	Headers [][2]string `json:"headers"`
	Body    *Body       `json:"body"`
}

type Entry struct {
	WorkspaceID string    `json:"workspace_id"`
	TunnelID    string    `json:"tunnel_id"`
	RecordingID string    `json:"recording_id,omitempty"`
	ReplayID    string    `json:"replay_id,omitempty"`
	Fault       string    `json:"fault,omitempty"` // what the network lab did to it
	Host        string    `json:"host"`            // tunnel name or workspace address
	At          time.Time `json:"at"`
	Method      string    `json:"method"`
	Path        string    `json:"path"`
	Status      int       `json:"status"`
	DurationMS  float64   `json:"duration_ms"`
	Request     Message   `json:"request"`
	Response    Message   `json:"response"`
}

// Inspector collects entries until they are reported. A nil *Inspector
// captures nothing.
type Inspector struct {
	enabled atomic.Pointer[map[string]bool]

	mu      sync.Mutex
	pending []json.RawMessage
	size    int
}

func (i *Inspector) SetEnabled(workspaces []string) {
	m := map[string]bool{}
	for _, w := range workspaces {
		m[w] = true
	}
	i.enabled.Store(&m)
}

func (i *Inspector) wants(workspace string) bool {
	m := i.enabled.Load()
	return m != nil && (*m)[workspace]
}

// Take returns the entries so far. They are not put back if reporting fails:
// inspection is a convenience and must not use up the gateway's memory.
func (i *Inspector) Take() []json.RawMessage {
	i.mu.Lock()
	defer i.mu.Unlock()
	out := i.pending
	i.pending, i.size = nil, 0
	return out
}

func (i *Inspector) add(e *Entry) {
	b, err := json.Marshal(e)
	if err != nil {
		return
	}
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.size+len(b) <= maxPending {
		i.pending = append(i.pending, b)
		i.size += len(b)
	}
}

// Capture follows one request. Its methods do nothing on nil.
type Capture struct {
	in        *Inspector
	entry     Entry
	req, resp *tee
	once      sync.Once
}

// Begin returns nil if this request is not to be captured.
func (i *Inspector) Begin(r *http.Request, workspaceID, tunnelID, recordingID, replayID, host string) *Capture {
	if i == nil || (recordingID == "" && replayID == "" && !i.wants(workspaceID)) {
		return nil
	}
	return &Capture{in: i, entry: Entry{
		WorkspaceID: workspaceID, TunnelID: tunnelID, RecordingID: recordingID, ReplayID: replayID, Host: host,
		At: time.Now(), Method: clean(r.Method), Path: redactPath(r.URL),
	}}
}

// Fault notes that the network lab disturbs this request.
func (c *Capture) Fault(kind string) {
	if c != nil {
		c.entry.Fault = kind
	}
}

// Request notes what the application receives.
func (c *Capture) Request(r *http.Request) {
	if c == nil {
		return
	}
	c.entry.Request.Headers = redactHeader(r.Header)
	if r.Body != nil && r.Body != http.NoBody {
		c.req = &tee{ReadCloser: r.Body, header: r.Header.Clone()}
		r.Body = c.req
	}
}

// Response notes the answer and files the entry once its body is closed.
func (c *Capture) Response(resp *http.Response) {
	if c == nil {
		return
	}
	c.entry.Status = resp.StatusCode
	c.entry.Response.Headers = redactHeader(resp.Header)
	if resp.StatusCode == http.StatusSwitchingProtocols {
		c.finish() // the body must stay writable, so it is not wrapped
		return
	}
	c.resp = &tee{ReadCloser: resp.Body, header: resp.Header.Clone(), closed: c.finish}
	resp.Body = c.resp
}

// Failed files a request that the application did not answer.
func (c *Capture) Failed(status int) {
	if c == nil {
		return
	}
	c.entry.Status = status
	c.entry.Response.Headers = [][2]string{}
	c.finish()
}

func (c *Capture) finish() {
	c.once.Do(func() {
		c.entry.DurationMS = float64(time.Since(c.entry.At).Microseconds()) / 1000
		c.entry.Request.Body = c.req.describe()
		c.entry.Response.Body = c.resp.describe()
		c.in.add(&c.entry)
	})
}

// tee keeps the start of a body as it passes through.
type tee struct {
	io.ReadCloser
	header http.Header
	closed func()

	mu   sync.Mutex // the request body may still be read when the response ends
	kept []byte
	size int64
}

func (t *tee) Read(p []byte) (int, error) {
	n, err := t.ReadCloser.Read(p)
	t.mu.Lock()
	t.size += int64(n)
	if room := maxBody + 1 - len(t.kept); room > 0 {
		t.kept = append(t.kept, p[:min(n, room)]...)
	}
	t.mu.Unlock()
	return n, err
}

func (t *tee) Close() error {
	err := t.ReadCloser.Close()
	if t.closed != nil {
		t.closed()
	}
	return err
}

// shorten keeps a media type within what the control plane accepts.
func shorten(s string) string {
	if len(s) > 100 {
		return s[:100]
	}
	return s
}

func (t *tee) describe() *Body {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.size == 0 {
		return nil
	}
	kind, _, _ := mime.ParseMediaType(t.header.Get("Content-Type"))
	b := &Body{Type: shorten(clean(kind)), Size: t.size}
	isJSON := kind == "application/json" || strings.HasSuffix(kind, "+json")
	if !isJSON && kind != "application/x-www-form-urlencoded" {
		b.Omitted = "only JSON and form data are kept"
		return b
	}
	raw := t.kept
	switch strings.ToLower(t.header.Get("Content-Encoding")) {
	case "", "identity":
	case "gzip":
		if z, err := gzip.NewReader(bytes.NewReader(raw)); err == nil {
			raw, _ = io.ReadAll(io.LimitReader(z, maxBody+1))
		}
	default:
		b.Omitted = "compressed in a way that cannot be read here"
		return b
	}
	if len(t.kept) > maxBody || len(raw) > maxBody {
		b.Omitted = "larger than 32 KB"
		return b
	}
	if isJSON && tooDeep(raw) {
		b.Omitted = "nested too deeply"
		return b
	}
	if !isJSON {
		b.Text = redactQuery(string(raw))
	} else if text, ok := redactJSON(raw); ok {
		b.Text = text
	} else {
		b.Omitted = "not valid JSON"
	}
	return b
}
