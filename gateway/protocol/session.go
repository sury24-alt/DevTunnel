package protocol

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"sync"
	"time"

	"github.com/coder/websocket"
)

var (
	ErrSessionClosed  = errors.New("tunnel connection closed")
	ErrTooManyStreams = errors.New("too many concurrent requests on this tunnel")
)

const (
	writeTimeout = 20 * time.Second

	DefaultMaxStreams = 256
	DefaultPing       = 10 * time.Second
)

// Handler serves one incoming stream. The session closes the stream when the
// handler returns.
type Handler func(*Stream, *RequestHead)

type Config struct {
	// Handler is set on the agent side only. A session without a handler
	// treats an incoming REQUEST frame as a protocol violation.
	Handler      Handler
	MaxStreams   int
	PingInterval time.Duration
}

// Session multiplexes streams over one WebSocket connection.
//
// The read loop never writes to the connection and never waits for a stream
// consumer. That is what prevents the two peers from deadlocking when both
// directions are full.
type Session struct {
	ws     *websocket.Conn
	cfg    Config
	ctx    context.Context
	cancel context.CancelCauseFunc

	mu      sync.Mutex
	streams map[uint32]*Stream // streams that can still receive frames
	open    int                // streams not yet closed by their local user
	nextID  uint32
	closed  bool
}

func NewSession(ws *websocket.Conn, cfg Config) *Session {
	if cfg.MaxStreams <= 0 {
		cfg.MaxStreams = DefaultMaxStreams
	}
	if cfg.PingInterval <= 0 {
		cfg.PingInterval = DefaultPing
	}
	ws.SetReadLimit(MaxMessage)
	ctx, cancel := context.WithCancelCause(context.Background())
	return &Session{ws: ws, cfg: cfg, ctx: ctx, cancel: cancel, streams: map[uint32]*Stream{}}
}

// Run processes frames until the connection ends or ctx is done. The returned
// error is never nil.
func (s *Session) Run(ctx context.Context) error {
	stop := context.AfterFunc(ctx, func() { s.fail(context.Cause(ctx)) })
	defer stop()
	go s.heartbeat()
	for {
		typ, msg, err := s.ws.Read(s.ctx)
		if err == nil && typ != websocket.MessageBinary {
			err = errMalformed
		}
		if err == nil {
			err = s.dispatch(msg)
		}
		if err != nil {
			s.fail(err)
			// The first cause wins, e.g. a missed heartbeat rather than
			// the read error it provoked.
			return context.Cause(s.ctx)
		}
	}
}

// Done is closed when the session has ended.
func (s *Session) Done() <-chan struct{} { return s.ctx.Done() }

// Close ends the session, telling the peer why. Streams fail at once, even if
// the peer is unresponsive and the closing handshake has to time out.
func (s *Session) Close(code websocket.StatusCode, reason string) {
	s.abortStreams(ErrSessionClosed)
	_ = s.ws.Close(code, reason)
	s.fail(ErrSessionClosed)
}

func (s *Session) fail(err error) {
	s.cancel(err)
	s.abortStreams(fmt.Errorf("%w: %w", ErrSessionClosed, err))
	_ = s.ws.CloseNow()
}

// abortStreams refuses new streams and fails the existing ones.
func (s *Session) abortStreams(err error) {
	s.mu.Lock()
	s.closed = true
	streams := s.streams
	s.streams = map[uint32]*Stream{}
	s.mu.Unlock()
	for _, st := range streams {
		st.abort(err)
	}
}

func (s *Session) heartbeat() {
	t := time.NewTicker(s.cfg.PingInterval)
	defer t.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-t.C:
		}
		ctx, cancel := context.WithTimeout(s.ctx, s.cfg.PingInterval)
		err := s.ws.Ping(ctx)
		cancel()
		if err != nil {
			s.fail(fmt.Errorf("heartbeat: %w", err))
			return
		}
	}
}

func (s *Session) dispatch(msg []byte) error {
	t, id, body, err := parseFrame(msg)
	if err != nil {
		return err
	}
	if t == FrameRequest {
		return s.accept(id, body)
	}
	s.mu.Lock()
	st := s.streams[id]
	s.mu.Unlock()
	if st == nil {
		return nil // late frame for a stream that already finished
	}
	switch t {
	case FrameResponse:
		if s.cfg.Handler != nil {
			return errMalformed
		}
		head, err := decodeResponse(body)
		if err != nil {
			return err
		}
		select {
		case st.response <- head:
			return nil
		default:
			return fmt.Errorf("%w: duplicate response", errMalformed)
		}
	case FrameData:
		return st.onData(body)
	case FrameEnd:
		trailer, err := decodeTrailer(body)
		if err != nil {
			return err
		}
		return st.onEnd(trailer)
	case FrameReset:
		if len(body) != 4 {
			return errMalformed
		}
		s.forget(id)
		st.abort(&ResetError{Code: binary.BigEndian.Uint32(body)})
		return nil
	case FrameWindow:
		if len(body) != 4 {
			return errMalformed
		}
		return st.onWindow(binary.BigEndian.Uint32(body))
	}
	return fmt.Errorf("%w: unknown type %d", errMalformed, t)
}

func (s *Session) accept(id uint32, body []byte) error {
	if s.cfg.Handler == nil {
		return fmt.Errorf("%w: unexpected request", errMalformed)
	}
	head, err := decodeRequest(body)
	if err != nil {
		return err
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return ErrSessionClosed
	}
	if s.streams[id] != nil {
		s.mu.Unlock()
		return fmt.Errorf("%w: stream %d reused", errMalformed, id)
	}
	if s.open >= s.cfg.MaxStreams {
		s.mu.Unlock()
		go s.writeUint32(FrameReset, id, ResetRefused)
		return nil
	}
	st := newStream(s, id)
	s.streams[id] = st
	s.open++
	s.mu.Unlock()
	go func() {
		defer st.Close()
		s.cfg.Handler(st, head)
	}()
	return nil
}

// Open starts a new exchange. The caller must Close the returned stream.
func (s *Session) Open(head *RequestHead) (*Stream, error) {
	body := head.encode()
	if len(body) > MaxHead {
		return nil, ErrHeadTooLarge
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, ErrSessionClosed
	}
	if s.open >= s.cfg.MaxStreams {
		s.mu.Unlock()
		return nil, ErrTooManyStreams
	}
	if s.nextID == math.MaxUint32 {
		s.mu.Unlock()
		s.fail(errors.New("stream IDs exhausted")) // the agent reconnects
		return nil, ErrSessionClosed
	}
	s.nextID++
	st := newStream(s, s.nextID)
	s.streams[st.id] = st
	s.open++
	s.mu.Unlock()
	if err := s.write(FrameRequest, st.id, body); err != nil {
		st.Close()
		return nil, err
	}
	return st, nil
}

func (s *Session) forget(id uint32) {
	s.mu.Lock()
	delete(s.streams, id)
	s.mu.Unlock()
}

func (s *Session) release() {
	s.mu.Lock()
	s.open--
	s.mu.Unlock()
}

var framePool = sync.Pool{New: func() any {
	b := make([]byte, 0, headerSize+MaxData)
	return &b
}}

// write sends one frame. It deliberately uses the session's context: the
// WebSocket library closes the whole connection when a write is cancelled, so
// one visitor going away must never cancel a write.
func (s *Session) write(t FrameType, id uint32, body []byte) error {
	bp := framePool.Get().(*[]byte)
	defer framePool.Put(bp)
	msg := (*bp)[:headerSize]
	putHeader(msg, t, id)
	msg = append(msg, body...)
	ctx, cancel := context.WithTimeout(s.ctx, writeTimeout)
	defer cancel()
	if err := s.ws.Write(ctx, websocket.MessageBinary, msg); err != nil {
		s.fail(err)
		return ErrSessionClosed
	}
	return nil
}

func (s *Session) writeUint32(t FrameType, id, v uint32) error {
	return s.write(t, id, binary.BigEndian.AppendUint32(nil, v))
}
