package protocol

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
)

// ResetError reports that the peer aborted the stream.
type ResetError struct{ Code uint32 }

func (e *ResetError) Error() string { return fmt.Sprintf("stream reset by peer (code %d)", e.Code) }

var errStreamClosed = errors.New("stream closed")

// Stream is one HTTP exchange. Read and Write may be used concurrently with
// each other, but each by only one goroutine at a time.
type Stream struct {
	id       uint32
	s        *Session
	response chan *ResponseHead
	ctx      context.Context
	cancel   context.CancelFunc

	mu       sync.Mutex
	readable sync.Cond
	writable sync.Cond

	buf      bytes.Buffer // received but unread; never exceeds Window
	unacked  int          // read, but credit not yet returned to the peer
	gotEnd   bool
	trailer  http.Header
	credit   int // bytes we may still send
	sentEnd  bool
	err      error // the stream was aborted
	isClosed bool  // Close was called
}

func newStream(s *Session, id uint32) *Stream {
	st := &Stream{id: id, s: s, response: make(chan *ResponseHead, 1), credit: Window}
	st.readable.L, st.writable.L = &st.mu, &st.mu
	st.ctx, st.cancel = context.WithCancel(context.Background())
	return st
}

// Context is cancelled when the exchange completes or is aborted.
func (st *Stream) Context() context.Context { return st.ctx }

// Read returns received body bytes. Data that arrived before an abort is
// still delivered before the error.
func (st *Stream) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	st.mu.Lock()
	for st.buf.Len() == 0 && !st.gotEnd && st.err == nil && !st.isClosed {
		st.readable.Wait()
	}
	if st.isClosed {
		st.mu.Unlock()
		return 0, errStreamClosed
	}
	if st.buf.Len() == 0 {
		defer st.mu.Unlock()
		if st.gotEnd {
			return 0, io.EOF
		}
		return 0, st.err
	}
	n, _ := st.buf.Read(p)
	st.unacked += n
	grant := 0
	if st.unacked >= Window/4 && !st.gotEnd && st.err == nil {
		grant, st.unacked = st.unacked, 0
	}
	st.mu.Unlock()
	if grant > 0 {
		// A failure here surfaces on the next Read.
		_ = st.s.writeUint32(FrameWindow, st.id, uint32(grant))
	}
	return n, nil
}

// Write sends body bytes, blocking while the peer's window is full.
func (st *Stream) Write(p []byte) (int, error) {
	total := 0
	for len(p) > 0 {
		st.mu.Lock()
		for st.credit == 0 && st.err == nil && !st.sentEnd && !st.isClosed {
			st.writable.Wait()
		}
		if st.err != nil || st.sentEnd || st.isClosed {
			err := st.err
			if err == nil {
				err = errStreamClosed
			}
			st.mu.Unlock()
			return total, err
		}
		n := min(len(p), st.credit, MaxData)
		st.credit -= n
		st.mu.Unlock()
		if err := st.s.write(FrameData, st.id, p[:n]); err != nil {
			return total, err
		}
		total += n
		p = p[n:]
	}
	return total, nil
}

// SendResponse sends the response head (agent side).
func (st *Stream) SendResponse(h *ResponseHead) error {
	body := h.encode()
	if len(body) > MaxHead {
		return ErrHeadTooLarge
	}
	return st.s.write(FrameResponse, st.id, body)
}

// WaitResponse waits for the response head (gateway side).
func (st *Stream) WaitResponse(ctx context.Context) (*ResponseHead, error) {
	select {
	case h := <-st.response:
		return h, nil
	case <-ctx.Done():
		return nil, context.Cause(ctx)
	case <-st.ctx.Done():
	}
	// A short exchange can complete before we get here, so a finished
	// stream may well have a response waiting.
	select {
	case h := <-st.response:
		return h, nil
	default:
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.err != nil {
		return nil, st.err
	}
	return nil, errStreamClosed
}

// CloseWrite tells the peer that no more data follows.
func (st *Stream) CloseWrite() error { return st.CloseWriteTrailer(nil) }

func (st *Stream) CloseWriteTrailer(trailer http.Header) error {
	var body []byte
	if len(trailer) > 0 {
		if body = appendHeader(nil, trailer); len(body) > MaxHead {
			return ErrHeadTooLarge
		}
	}
	st.mu.Lock()
	if st.err != nil || st.sentEnd || st.isClosed {
		err := st.err
		st.mu.Unlock()
		return err
	}
	st.sentEnd = true
	done := st.gotEnd
	st.writable.Broadcast()
	st.mu.Unlock()
	err := st.s.write(FrameEnd, st.id, body)
	if done {
		st.s.forget(st.id)
		st.cancel()
	}
	return err
}

// Trailer returns the peer's trailers. Valid once Read has returned io.EOF.
func (st *Stream) Trailer() http.Header {
	st.mu.Lock()
	defer st.mu.Unlock()
	return st.trailer
}

// Reset aborts the exchange, telling the peer if it is still active.
func (st *Stream) Reset(code uint32) {
	st.mu.Lock()
	if st.err != nil || st.isClosed || (st.sentEnd && st.gotEnd) {
		st.mu.Unlock()
		return
	}
	st.mu.Unlock()
	st.s.forget(st.id)
	st.abort(errStreamClosed)
	_ = st.s.writeUint32(FrameReset, st.id, code)
}

// Close releases the stream, aborting it if it has not completed.
func (st *Stream) Close() error {
	st.Reset(ResetCancel)
	st.mu.Lock()
	first := !st.isClosed
	st.isClosed = true
	st.buf = bytes.Buffer{}
	st.readable.Broadcast()
	st.writable.Broadcast()
	st.mu.Unlock()
	if first {
		st.cancel()
		st.s.release()
	}
	return nil
}

func (st *Stream) abort(err error) {
	st.mu.Lock()
	if st.err == nil {
		st.err = err
	}
	st.readable.Broadcast()
	st.writable.Broadcast()
	st.mu.Unlock()
	st.cancel()
}

func (st *Stream) onData(p []byte) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.gotEnd {
		return fmt.Errorf("%w: data after end", errMalformed)
	}
	if st.isClosed || st.err != nil {
		return nil
	}
	if st.buf.Len()+st.unacked+len(p) > Window {
		return fmt.Errorf("%w: flow control window exceeded", errMalformed)
	}
	st.buf.Write(p)
	st.readable.Broadcast()
	return nil
}

func (st *Stream) onEnd(trailer http.Header) error {
	st.mu.Lock()
	if st.gotEnd {
		st.mu.Unlock()
		return fmt.Errorf("%w: duplicate end", errMalformed)
	}
	st.gotEnd, st.trailer = true, trailer
	done := st.sentEnd
	st.readable.Broadcast()
	st.mu.Unlock()
	if done {
		st.s.forget(st.id)
		st.cancel()
	}
	return nil
}

func (st *Stream) onWindow(n uint32) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	if n > Window || st.credit+int(n) > Window {
		return fmt.Errorf("%w: window overflow", errMalformed)
	}
	st.credit += int(n)
	st.writable.Broadcast()
	return nil
}
