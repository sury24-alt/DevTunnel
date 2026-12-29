package security

import (
	"bytes"
	"testing"
	"time"
)

func TestReplayMark(t *testing.T) {
	s, _ := NewSigner(bytes.Repeat([]byte("a"), 32))
	other, _ := NewSigner(bytes.Repeat([]byte("b"), 32))
	mark := func(s *Signer, aud, sub, name, id string, ttl time.Duration) string {
		rc, _ := registered(sub, aud, ttl)
		tok, err := s.sign(&ReplayClaims{VisitClaims{rc, name}, id})
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	good := mark(s, audienceReplay, "w", "web", "r1", time.Minute)
	if c, err := s.VerifyReplay(good, "w", "web"); err != nil || c.ReplayID != "r1" {
		t.Errorf("%v %v", c, err)
	}
	if _, err := s.VerifyVisit(good, "w", "web"); err == nil {
		t.Error("a mark must not open a private address")
	}
	for name, tok := range map[string]string{
		"forged":         mark(other, audienceReplay, "w", "web", "r1", time.Minute),
		"access link":    mark(s, audienceVisit, "w", "web", "r1", time.Minute),
		"workspace":      mark(s, audienceReplay, "x", "web", "r1", time.Minute),
		"other address":  mark(s, audienceReplay, "w", "api", "r1", time.Minute),
		"without replay": mark(s, audienceReplay, "w", "web", "", time.Minute),
		"expired":        mark(s, audienceReplay, "w", "web", "r1", -time.Minute),
	} {
		if _, err := s.VerifyReplay(tok, "w", "web"); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
