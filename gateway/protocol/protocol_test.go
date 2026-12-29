package protocol

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// pair connects a gateway-side session and an agent-side one.
func pair(t *testing.T, h Handler, max int) (gw, agent *Session) {
	t.Helper()
	conn := make(chan *websocket.Conn, 1)
	hold := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		conn <- c
		<-hold
	}))
	t.Cleanup(func() { close(hold); srv.Close() })
	c, _, err := websocket.Dial(t.Context(), srv.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	gw = NewSession(<-conn, Config{MaxStreams: max})
	agent = NewSession(c, Config{Handler: h, MaxStreams: 4 * DefaultMaxStreams})
	go gw.Run(context.Background())
	go agent.Run(context.Background())
	t.Cleanup(func() { gw.fail(ErrSessionClosed); agent.fail(ErrSessionClosed) })
	return gw, agent
}

var get = &RequestHead{Method: "GET", Path: "/", Header: http.Header{}}

func TestHeadRoundTrip(t *testing.T) {
	in := &RequestHead{Method: "POST", Path: "//a%2Fb?x=1;y", Host: "h", ContentLength: -1,
		Header: http.Header{"X-Latin1": {"caf\xe9"}, "Cookie": {"a=1", "b=2"}, "X-Empty": {""}}}
	out, err := decodeRequest(in.encode())
	if err != nil || !reflect.DeepEqual(in, out) {
		t.Fatalf("got %+v, %v", out, err)
	}
	rin := &ResponseHead{Status: 404, ContentLength: 12, Header: http.Header{"Set-Cookie": {"a", "b"}}}
	rout, err := decodeResponse(rin.encode())
	if err != nil || !reflect.DeepEqual(rin, rout) {
		t.Fatalf("got %+v, %v", rout, err)
	}
}

func TestDecodeRejectsInvalidHeads(t *testing.T) {
	for name, r := range map[string]*RequestHead{
		"absolute URL": {Method: "GET", Path: "http://169.254.169.254/"},
		"empty path":   {Method: "GET"},
		"no method":    {Path: "/"},
		"bad length":   {Method: "GET", Path: "/", ContentLength: -2},
	} {
		if _, err := decodeRequest(r.encode()); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	for _, s := range []int{0, 99, 100, 103, 199, 1000} {
		if _, err := decodeResponse((&ResponseHead{Status: s}).encode()); err == nil {
			t.Errorf("status %d accepted", s)
		}
	}
	if _, err := decodeRequest(append(get.encode(), 0)); err == nil {
		t.Error("trailing bytes accepted")
	}
}

func FuzzDecode(f *testing.F) {
	f.Add(get.encode())
	f.Add((&ResponseHead{Status: 200, Header: http.Header{"A": {"b"}}}).encode())
	f.Add(binary.AppendUvarint(nil, 1<<63))
	f.Fuzz(func(t *testing.T, b []byte) {
		if r, err := decodeRequest(b); err == nil {
			if r2, err := decodeRequest(r.encode()); err != nil || !reflect.DeepEqual(r, r2) {
				t.Fatalf("unstable: %+v %+v %v", r, r2, err)
			}
		}
		_, _ = decodeResponse(b)
		_, _ = decodeTrailer(b)
		_, _, _, _ = parseFrame(b)
	})
}

func TestEchoLargerThanWindow(t *testing.T) {
	gw, _ := pair(t, func(s *Stream, _ *RequestHead) {
		_ = s.SendResponse(&ResponseHead{Status: 200, ContentLength: -1})
		_, _ = io.Copy(struct{ io.Writer }{s}, struct{ io.Reader }{s})
		_ = s.CloseWriteTrailer(http.Header{"X-T": {"1"}})
	}, 0)
	st, err := gw.Open(get)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	want := make([]byte, 5*Window+123)
	rand.Read(want)
	go func() { _, _ = st.Write(want); _ = st.CloseWrite() }()
	if h, err := st.WaitResponse(t.Context()); err != nil || h.Status != 200 {
		t.Fatal(h, err)
	}
	got, err := io.ReadAll(st)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("got %d bytes, %v", len(got), err)
	}
	if st.Trailer().Get("X-T") != "1" {
		t.Error("trailer lost")
	}
}

// A consumer that stops reading must block only its own stream.
func TestBackpressureIsPerStream(t *testing.T) {
	wrote := make(chan int, 1)
	gw, _ := pair(t, func(s *Stream, r *RequestHead) {
		_ = s.SendResponse(&ResponseHead{Status: 200, ContentLength: -1})
		if r.Path == "/big" {
			n, _ := s.Write(make([]byte, 4*Window))
			wrote <- n
			return
		}
		_ = s.CloseWrite()
	}, 0)
	big, err := gw.Open(&RequestHead{Method: "GET", Path: "/big"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := big.WaitResponse(t.Context()); err != nil {
		t.Fatal(err)
	}
	for range 50 {
		st, err := gw.Open(get)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.WaitResponse(t.Context()); err != nil {
			t.Fatal(err)
		}
		if _, err := io.ReadAll(st); err != nil {
			t.Fatal(err)
		}
		st.Close()
	}
	select {
	case <-wrote:
		t.Fatal("writer was not held back")
	default:
	}
	big.mu.Lock()
	n := big.buf.Len()
	big.mu.Unlock()
	if n > Window {
		t.Fatalf("buffered %d bytes", n)
	}
	big.Close() // must release the blocked writer
	select {
	case n := <-wrote:
		if n > Window {
			t.Fatalf("wrote %d", n)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("writer still blocked after reset")
	}
}

func TestStreamLimitAndRelease(t *testing.T) {
	gw, _ := pair(t, func(s *Stream, _ *RequestHead) { <-s.Context().Done() }, 2)
	a, _ := gw.Open(get)
	b, _ := gw.Open(get)
	if _, err := gw.Open(get); !errors.Is(err, ErrTooManyStreams) {
		t.Fatalf("got %v", err)
	}
	a.Close()
	a.Close() // must not release twice
	c, err := gw.Open(get)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := gw.Open(get); !errors.Is(err, ErrTooManyStreams) {
		t.Fatalf("double release: %v", err)
	}
	b.Close()
	c.Close()
}

func TestSessionEndUnblocksEverything(t *testing.T) {
	gw, agent := pair(t, func(s *Stream, _ *RequestHead) { <-s.Context().Done() }, 0)
	st, _ := gw.Open(get)
	defer st.Close()
	errs := make(chan error, 3)
	go func() { _, err := st.WaitResponse(context.Background()); errs <- err }()
	go func() { _, err := st.Read(make([]byte, 1)); errs <- err }()
	go func() { _, err := st.Write(make([]byte, 2*Window)); errs <- err }()
	time.Sleep(50 * time.Millisecond)
	agent.fail(errors.New("bye"))
	for range 3 {
		select {
		case err := <-errs:
			if err == nil {
				t.Error("nil error")
			}
		case <-time.After(5 * time.Second):
			t.Fatal("still blocked")
		}
	}
	if _, err := gw.Open(get); !errors.Is(err, ErrSessionClosed) {
		t.Errorf("got %v", err)
	}
}

// A misbehaving peer must lose its connection, not exhaust memory.
func TestViolationsEndTheSession(t *testing.T) {
	w := func(a *Session, t FrameType, id uint32, b []byte) { _ = a.write(t, id, b) }
	ok := (&ResponseHead{Status: 200}).encode()
	for name, attack := range map[string]func(a *Session, id uint32){
		"window exceeded": func(a *Session, id uint32) {
			for range Window/MaxData + 1 {
				w(a, FrameData, id, make([]byte, MaxData))
			}
		},
		"credit overflow":       func(a *Session, id uint32) { _ = a.writeUint32(FrameWindow, id, 1<<31) },
		"duplicate response":    func(a *Session, id uint32) { w(a, FrameResponse, id, ok); w(a, FrameResponse, id, ok) },
		"data after end":        func(a *Session, id uint32) { w(a, FrameEnd, id, nil); w(a, FrameData, id, []byte("x")) },
		"agent sends a request": func(a *Session, id uint32) { w(a, FrameRequest, 99, get.encode()) },
		"unknown type":          func(a *Session, id uint32) { w(a, 77, id, nil) },
		"short frame":           func(a *Session, _ uint32) { _ = a.ws.Write(context.Background(), websocket.MessageBinary, []byte{1}) },
		"text message": func(a *Session, _ uint32) {
			_ = a.ws.Write(context.Background(), websocket.MessageText, []byte("hello"))
		},
		"message over the limit": func(a *Session, id uint32) { w(a, FrameData, id, make([]byte, MaxMessage)) },
	} {
		t.Run(name, func(t *testing.T) {
			gw, agent := pair(t, func(s *Stream, _ *RequestHead) { <-s.Context().Done() }, 0)
			st, err := gw.Open(get)
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			attack(agent, st.id)
			select {
			case <-gw.Done():
			case <-time.After(5 * time.Second):
				t.Fatal("session survived")
			}
		})
	}
}

func TestHeadTooLarge(t *testing.T) {
	gw, _ := pair(t, func(*Stream, *RequestHead) {}, 0)
	_, err := gw.Open(&RequestHead{Method: "GET", Path: "/", Header: http.Header{"X": {strings.Repeat("a", MaxHead)}}})
	if !errors.Is(err, ErrHeadTooLarge) {
		t.Fatalf("got %v", err)
	}
}
