package security

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	issuer          = "devtunnel"
	audienceConnect = "devtunnel-connect"
	audienceVisit   = "devtunnel-visit"
	// A link to a workspace never opens a tunnel of the same name, nor the
	// reverse.
	audienceWorkspace = "devtunnel-visit-workspace"
	audienceRecord    = "devtunnel-record"
	audienceReplay    = "devtunnel-replay"

	// ConnectTTL is short because the token is only used once, immediately,
	// to open a connection. Agents fetch a new one for every reconnect.
	ConnectTTL  = 2 * time.Minute
	MaxVisitTTL = 7 * 24 * time.Hour
)

var ErrBadToken = errors.New("invalid or expired token")

// ConnectClaims let an agent open one named tunnel. Subject owns the tunnel:
// a user in standalone mode, a workspace ID with a control plane.
type ConnectClaims struct {
	jwt.RegisteredClaims
	Tunnel      string `json:"tunnel"`
	KeyID       string `json:"kid"`
	AllowPublic bool   `json:"allow_public"`
	TunnelID    string `json:"tid,omitempty"` // set by the control plane
}

// VisitClaims let a visitor open one private tunnel. Subject is the tunnel's
// owner, so a link never works for a different user's tunnel, even if that
// user later gets the same name.
type VisitClaims struct {
	jwt.RegisteredClaims
	Tunnel string `json:"tunnel"`
}

// RecordClaims let a visitor record a bug at one address. Only the control
// plane issues these.
type RecordClaims struct {
	VisitClaims
	RecordingID string `json:"rid"`
}

// ReplayClaims mark a request as a replay, so that the gateway reports its
// answer. They do not open a private address.
type ReplayClaims struct {
	VisitClaims
	ReplayID string `json:"rpl"`
}

type Signer struct{ secret []byte }

func NewSigner(secret []byte) (*Signer, error) {
	if len(secret) < 32 {
		return nil, errors.New("signing secret must be at least 32 bytes")
	}
	return &Signer{secret}, nil
}

// LoadSecret returns the signing secret from the environment value if set,
// otherwise from dir, creating it on first use.
func LoadSecret(env, dir string) ([]byte, error) {
	if env != "" {
		return []byte(env), nil
	}
	path := filepath.Join(dir, "signing-secret")
	b, err := os.ReadFile(path)
	if err == nil {
		return []byte(strings.TrimSpace(string(b))), nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	raw := make([]byte, 32)
	rand.Read(raw)
	s := []byte(base64.RawURLEncoding.EncodeToString(raw))
	return s, WriteFileAtomic(path, s)
}

func registered(sub, aud string, ttl time.Duration) (jwt.RegisteredClaims, time.Time) {
	now := time.Now()
	exp := now.Add(ttl)
	return jwt.RegisteredClaims{
		Issuer: issuer, Subject: sub, Audience: jwt.ClaimStrings{aud},
		IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(exp),
	}, exp
}

func (s *Signer) sign(c jwt.Claims) (string, error) {
	return jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString(s.secret)
}

func (s *Signer) parse(token, aud string, c jwt.Claims) error {
	_, err := jwt.ParseWithClaims(token, c,
		func(*jwt.Token) (any, error) { return s.secret, nil },
		jwt.WithValidMethods([]string{"HS256"}),
		jwt.WithIssuer(issuer), jwt.WithAudience(aud),
		jwt.WithExpirationRequired(), jwt.WithIssuedAt())
	if err != nil {
		return fmt.Errorf("%w: %w", ErrBadToken, err)
	}
	return nil
}

func (s *Signer) Connect(user, keyID, tunnel string, allowPublic bool) (string, time.Time, error) {
	rc, exp := registered(user, audienceConnect, ConnectTTL)
	t, err := s.sign(&ConnectClaims{RegisteredClaims: rc, Tunnel: tunnel, KeyID: keyID, AllowPublic: allowPublic})
	return t, exp, err
}

func (s *Signer) VerifyConnect(token string) (*ConnectClaims, error) {
	c := &ConnectClaims{}
	return c, s.parse(token, audienceConnect, c)
}

func (s *Signer) Visit(owner, tunnel string, ttl time.Duration) (string, time.Time, error) {
	rc, exp := registered(owner, audienceVisit, ttl)
	t, err := s.sign(&VisitClaims{RegisteredClaims: rc, Tunnel: tunnel})
	return t, exp, err
}

func (s *Signer) VerifyVisit(token, owner, tunnel string) (*VisitClaims, error) {
	return s.verifyVisit(token, audienceVisit, owner, tunnel)
}

// VerifyWorkspaceVisit checks a link to a workspace's shared address. Only
// the control plane issues these.
func (s *Signer) VerifyWorkspaceVisit(token, workspaceID, slug string) (*VisitClaims, error) {
	return s.verifyVisit(token, audienceWorkspace, workspaceID, slug)
}

// VerifyRecord checks a recording link for a tunnel or a workspace's address.
func (s *Signer) VerifyRecord(token, owner, name string) (*RecordClaims, error) {
	c := &RecordClaims{}
	if err := s.parse(token, audienceRecord, c); err != nil {
		return nil, err
	}
	if c.Subject != owner || c.Tunnel != name || c.RecordingID == "" {
		return nil, ErrBadToken
	}
	return c, nil
}

// VerifyReplay checks the mark that the control plane's worker puts on a
// request to a tunnel or a workspace's address.
func (s *Signer) VerifyReplay(token, owner, name string) (*ReplayClaims, error) {
	c := &ReplayClaims{}
	if err := s.parse(token, audienceReplay, c); err != nil {
		return nil, err
	}
	if c.Subject != owner || c.Tunnel != name || c.ReplayID == "" {
		return nil, ErrBadToken
	}
	return c, nil
}

func (s *Signer) verifyVisit(token, audience, owner, tunnel string) (*VisitClaims, error) {
	c := &VisitClaims{}
	if err := s.parse(token, audience, c); err != nil {
		return nil, err
	}
	if c.Subject != owner || c.Tunnel != tunnel {
		return nil, ErrBadToken
	}
	return c, nil
}
