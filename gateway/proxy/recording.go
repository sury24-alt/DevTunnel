package proxy

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/sury24-alt/devtunnel/gateway/recorder"
	"github.com/sury24-alt/devtunnel/gateway/security"
)

const (
	// RecordParam carries a recording token in a link to record a bug.
	RecordParam = "__devtunnel_record"

	recordSecure   = "__Host-devtunnel_record"
	recordInsecure = "devtunnel_record" // plain-HTTP development only
	// Set by the recorder's script while the visitor is recording.
	cookieRecording = "devtunnel_recording"

	recordingAPI  = recorder.Prefix + "recording"
	maxRecordBody = 5 << 20
)

// None of these is passed on to applications.
var ownCookies = map[string]bool{
	cookieSecure: true, cookieInsecure: true, recordSecure: true, recordInsecure: true, cookieRecording: true,
}

func recordCookie(https bool) string {
	if https {
		return recordSecure
	}
	return recordInsecure
}

// recordClaims returns the recording that this visitor opened a link for, or
// nil. Opening the link records nothing yet; the visitor starts that.
func (p *Proxy) recordClaims(r *http.Request, https bool, owner, name string) *security.RecordClaims {
	if p.Recordings == nil {
		return nil
	}
	for _, c := range r.CookiesNamed(recordCookie(https)) {
		if claims, err := p.Signer.VerifyRecord(c.Value, owner, name); err == nil {
			return claims
		}
	}
	return nil
}

// recording answers recording links and the recorder's own paths. It returns
// false if the request is for the application.
func (p *Proxy) recording(w http.ResponseWriter, r *http.Request, https bool, owner, name string) bool {
	if p.Recordings == nil {
		return false
	}
	if tok := r.URL.Query().Get(RecordParam); tok != "" && r.Method == http.MethodGet {
		if c, err := p.Signer.VerifyRecord(tok, owner, name); err == nil {
			http.SetCookie(w, &http.Cookie{
				Name: recordCookie(https), Value: tok, Path: "/", Expires: c.ExpiresAt.Time,
				HttpOnly: true, Secure: https, SameSite: http.SameSiteLaxMode,
			})
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			// A public address leaves the access parameter in place.
			w.Header().Set("Location", withoutParams(r.URL, RecordParam, AccessParam))
			w.WriteHeader(http.StatusSeeOther)
			return true
		}
	}
	path := r.URL.Path
	if !strings.HasPrefix(path, recorder.Prefix) {
		return false
	}
	switch {
	case path == recorder.ScriptPath && r.Method == http.MethodGet:
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_, _ = w.Write(recorder.Script)
	case path == recordingAPI || strings.HasPrefix(path, recordingAPI+"/"):
		p.recordingCall(w, r, https, owner, name)
	default:
		p.fail(w, http.StatusNotFound, "There is nothing at this path.")
	}
	return true
}

func (p *Proxy) recordingCall(w http.ResponseWriter, r *http.Request, https bool, owner, name string) {
	// Tunnels share a parent domain, so SameSite cookies alone would let one
	// tunnel's page write to a recording at another.
	if r.Method != http.MethodGet {
		if o, err := url.Parse(r.Header.Get("Origin")); err != nil || o.Host != r.Host {
			p.fail(w, http.StatusForbidden, "Recordings accept data only from their own page.")
			return
		}
	}
	token := ""
	for _, c := range r.CookiesNamed(recordCookie(https)) {
		if _, err := p.Signer.VerifyRecord(c.Value, owner, name); err == nil {
			token = c.Value
			break
		}
	}
	if token == "" {
		p.fail(w, http.StatusUnauthorized, "This recording link has expired. Ask for a new one.")
		return
	}
	in := r.Clone(r.Context())
	in.Body = http.MaxBytesReader(w, r.Body, maxRecordBody)
	in.URL.Path = "/recorder/v1/recording" + strings.TrimPrefix(r.URL.Path, recordingAPI)
	in.URL.RawPath, in.URL.RawQuery = "", ""
	in.Header = http.Header{"Authorization": {"Bearer " + token}, "Content-Type": {"application/json"}}
	p.Recordings.ServeHTTP(w, in)
}
