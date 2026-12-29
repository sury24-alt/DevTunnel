// Package protocol implements the DevTunnel wire protocol: many independent
// HTTP exchanges multiplexed over one WebSocket connection, with per-stream
// flow control. See docs/protocol.md for the specification.
package protocol

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net/http"
)

// Subprotocol is negotiated during the WebSocket handshake. An incompatible
// change to the frame format must use a new value.
const Subprotocol = "devtunnel.v1"

type FrameType byte

const (
	FrameHello    FrameType = 1 // agent -> gateway, JSON Hello
	FrameWelcome  FrameType = 2 // gateway -> agent, JSON Welcome
	FrameRequest  FrameType = 3 // gateway -> agent, opens a stream
	FrameResponse FrameType = 4 // agent -> gateway, response head
	FrameData     FrameType = 5 // either way, body bytes
	FrameEnd      FrameType = 6 // either way, half-close; may carry trailers
	FrameReset    FrameType = 7 // either way, abort the stream
	FrameWindow   FrameType = 8 // either way, grant send credit
)

const (
	headerSize = 5 // type (1) + stream ID (4)

	// MaxData is the largest DATA payload. Small enough that one large
	// download cannot hold the connection for long while others wait.
	MaxData = 32 << 10
	// MaxHead bounds an encoded request or response head.
	MaxHead = 128 << 10
	// MaxMessage is the WebSocket read limit.
	MaxMessage = headerSize + MaxHead
	// Window is how many unread bytes each direction of a stream may buffer.
	Window = 256 << 10
)

// Reset codes.
const (
	ResetCancel   uint32 = 1 // the peer no longer needs the exchange
	ResetInternal uint32 = 2 // the exchange failed part way
	ResetRefused  uint32 = 3 // too many concurrent streams
)

var (
	errMalformed = errors.New("malformed frame")
	// ErrHeadTooLarge is returned when headers do not fit in MaxHead.
	ErrHeadTooLarge = errors.New("headers too large")
)

func putHeader(b []byte, t FrameType, id uint32) {
	b[0] = byte(t)
	binary.BigEndian.PutUint32(b[1:], id)
}

func parseFrame(b []byte) (FrameType, uint32, []byte, error) {
	if len(b) < headerSize {
		return 0, 0, nil, errMalformed
	}
	return FrameType(b[0]), binary.BigEndian.Uint32(b[1:]), b[headerSize:], nil
}

// RequestHead is everything about a request except its body.
type RequestHead struct {
	Method        string
	Path          string // origin-form request target, always starting with "/"
	Host          string
	ContentLength int64 // -1 if unknown
	Header        http.Header
}

// ResponseHead is everything about a response except its body.
type ResponseHead struct {
	Status        int
	ContentLength int64 // -1 if unknown
	Header        http.Header
}

// Heads use a small length-prefixed binary encoding instead of JSON because
// HTTP header values may hold bytes that are not valid UTF-8, which JSON
// would silently replace.

func appendString(b []byte, s string) []byte {
	b = binary.AppendUvarint(b, uint64(len(s)))
	return append(b, s...)
}

func appendHeader(b []byte, h http.Header) []byte {
	n := 0
	for _, vv := range h {
		n += len(vv)
	}
	b = binary.AppendUvarint(b, uint64(n))
	for k, vv := range h {
		for _, v := range vv {
			b = appendString(b, k)
			b = appendString(b, v)
		}
	}
	return b
}

func (r *RequestHead) encode() []byte {
	b := appendString(nil, r.Method)
	b = appendString(b, r.Path)
	b = appendString(b, r.Host)
	b = binary.AppendVarint(b, r.ContentLength)
	return appendHeader(b, r.Header)
}

func (r *ResponseHead) encode() []byte {
	b := binary.AppendUvarint(nil, uint64(r.Status))
	b = binary.AppendVarint(b, r.ContentLength)
	return appendHeader(b, r.Header)
}

type decoder struct {
	b   []byte
	bad bool
}

func (d *decoder) uvarint() uint64 {
	v, n := binary.Uvarint(d.b)
	if n <= 0 {
		d.bad, d.b = true, nil
		return 0
	}
	d.b = d.b[n:]
	return v
}

func (d *decoder) varint() int64 {
	v, n := binary.Varint(d.b)
	if n <= 0 {
		d.bad, d.b = true, nil
		return 0
	}
	d.b = d.b[n:]
	return v
}

func (d *decoder) str() string {
	n := d.uvarint()
	if n > uint64(len(d.b)) {
		d.bad, d.b = true, nil
		return ""
	}
	s := string(d.b[:n])
	d.b = d.b[n:]
	return s
}

func (d *decoder) header() http.Header {
	n := d.uvarint()
	h := http.Header{}
	for i := uint64(0); i < n && !d.bad; i++ {
		// The gateway's rules, such as those for cookies, look names up in
		// this form. A hostile agent must not get around them with another.
		k := http.CanonicalHeaderKey(d.str())
		v := d.str()
		if !d.bad {
			h[k] = append(h[k], v)
		}
	}
	return h
}

func (d *decoder) finish() error {
	if d.bad || len(d.b) != 0 {
		return errMalformed
	}
	return nil
}

func decodeRequest(b []byte) (*RequestHead, error) {
	d := &decoder{b: b}
	r := &RequestHead{Method: d.str(), Path: d.str(), Host: d.str(), ContentLength: d.varint(), Header: d.header()}
	if err := d.finish(); err != nil {
		return nil, err
	}
	if r.Method == "" || r.Path == "" || r.Path[0] != '/' || r.ContentLength < -1 {
		return nil, errMalformed
	}
	return r, nil
}

func decodeResponse(b []byte) (*ResponseHead, error) {
	d := &decoder{b: b}
	status := d.uvarint()
	r := &ResponseHead{ContentLength: d.varint(), Header: d.header()}
	if err := d.finish(); err != nil {
		return nil, err
	}
	// 101 is the only informational status that ends the head.
	if status != http.StatusSwitchingProtocols && (status < 200 || status > 999) {
		return nil, fmt.Errorf("%w: status %d", errMalformed, status)
	}
	if r.ContentLength < -1 {
		return nil, errMalformed
	}
	r.Status = int(status)
	return r, nil
}

func decodeTrailer(b []byte) (http.Header, error) {
	if len(b) == 0 {
		return nil, nil
	}
	d := &decoder{b: b}
	h := d.header()
	return h, d.finish()
}
