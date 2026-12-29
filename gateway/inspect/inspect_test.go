package inspect

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSensitiveNames(t *testing.T) {
	for name, want := range map[string]bool{
		"Authorization": true, "X-Api-Key": true, "newPassword": true, "csrfmiddlewaretoken": true, "sessionId": true,
		"PIN": true, "user_pin": true, "cardNumber": true, "refresh_token": true, "X-CSRF": true,
		"shipping": false, "author": false, "Content-Type": false, "promo_code": false, "state": false, "opinion": false,
	} {
		if sensitive(name) != want {
			t.Errorf("sensitive(%q) = %v", name, !want)
		}
	}
}

func capture(t *testing.T, reqBody, reqType string, resp *http.Response) (Entry, string) {
	t.Helper()
	in := &Inspector{}
	in.SetEnabled([]string{"w"})
	r := httptest.NewRequest("POST", "/login?next=%2Fa&access_token=S3CRET&zip=1&state=short&code=S3CRET-of-16-chars", strings.NewReader(reqBody))
	r.Header.Set("Content-Type", reqType)
	r.Header.Set("Authorization", "Bearer S3CRET")
	r.Header.Set("Cookie", "a=S3CRET")
	r.Header.Set("Referer", "https://x.test/?token=S3CRET#S3CRET")
	c := in.Begin(r, "w", "t", "", "", "web")
	c.Request(r)
	_, _ = io.Copy(io.Discard, r.Body)
	c.Response(resp)
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	got := in.Take()
	if len(got) != 1 {
		t.Fatalf("%d entries", len(got))
	}
	if strings.Contains(string(got[0]), "S3CRET") {
		t.Errorf("a secret was kept: %s", got[0])
	}
	var e Entry
	if err := json.Unmarshal(got[0], &e); err != nil {
		t.Fatal(err)
	}
	return e, string(got[0])
}

func response(kind, encoding string, body []byte) *http.Response {
	h := http.Header{"Content-Type": {kind}, "Set-Cookie": {"sid=S3CRET"}}
	if encoding != "" {
		h.Set("Content-Encoding", encoding)
	}
	return &http.Response{StatusCode: 200, Header: h, Body: io.NopCloser(bytes.NewReader(body))}
}

func TestSecretsAreRemoved(t *testing.T) {
	var z bytes.Buffer
	w := gzip.NewWriter(&z)
	_, _ = w.Write([]byte(`{"user":{"name":"Ann","apiKey":"S3CRET"},"list":[{"token":["S3CRET"]}],"note":"eyJhbGciOiJI.eyJzdWIiOiS3CRET.x"}`))
	w.Close()
	e, _ := capture(t, `{"email":"a@b.c","password":"S3CRET","n":12345678901234567890}`, "application/json", response("application/json; charset=utf-8", "gzip", z.Bytes()))
	if !strings.Contains(e.Request.Body.Text, `"email": "a@b.c"`) || !strings.Contains(e.Request.Body.Text, "12345678901234567890") {
		t.Errorf("request body: %s", e.Request.Body.Text)
	}
	if !strings.Contains(e.Response.Body.Text, `"name": "Ann"`) {
		t.Errorf("response body: %+v", e.Response.Body)
	}
	if e.Path != "/login?next=%2Fa&access_token=[redacted]&zip=1&state=short&code=[redacted]" {
		t.Errorf("path: %s", e.Path)
	}
	e, _ = capture(t, "user=ann&password=S3CRET", "application/x-www-form-urlencoded", response("text/html", "", []byte("<p>S3CRET")))
	if e.Request.Body.Text != "user=ann&password=[redacted]" || e.Response.Body.Text != "" || e.Response.Body.Size != 9 {
		t.Errorf("form: %+v %+v", e.Request.Body, e.Response.Body)
	}
}

func TestWhatCannotBeCheckedIsNotKept(t *testing.T) {
	big := append([]byte(`{"a":"`), bytes.Repeat([]byte("x"), maxBody)...)
	for _, c := range []struct{ encoding, body string }{
		{"", `{"password":"S3CRET"`}, {"", `{} S3CRET`}, {"br", "S3CRET"}, {"gzip", "S3CRET"}, {"", string(big) + "S3CRET"},
		{"", strings.Repeat("[", 9000) + strings.Repeat("]", 9000)}, {"", strings.Repeat(`{"[":`, 65) + "1" + strings.Repeat("}", 65)},
	} {
		e, _ := capture(t, "", "", response("application/json", c.encoding, []byte(c.body)))
		if e.Response.Body.Text != "" || e.Response.Body.Omitted == "" {
			t.Errorf("%q: %+v", c.encoding, e.Response.Body)
		}
	}
}

func TestBracketsInTextAreNotNesting(t *testing.T) {
	body := `{"a":"` + strings.Repeat(`[\"{`, 200) + `"}`
	if e, _ := capture(t, "", "", response("application/json", "", []byte(body))); e.Response.Body.Text == "" {
		t.Errorf("%+v", e.Response.Body)
	}
}

func TestLongTypeIsShortened(t *testing.T) {
	// The control plane refuses reports with longer ones.
	e, _ := capture(t, "", "", response("application/"+strings.Repeat("a", 5000), "", []byte("x")))
	if n := len(e.Response.Body.Type); n != 100 {
		t.Errorf("%d characters", n)
	}
}

func TestOnlyWhereTurnedOn(t *testing.T) {
	in := &Inspector{}
	r := httptest.NewRequest("GET", "/", nil)
	if in.Begin(r, "w", "t", "", "", "web") != nil {
		t.Error("captured before being turned on")
	}
	in.SetEnabled([]string{"w"})
	if in.Begin(r, "other", "t", "", "", "web") != nil {
		t.Error("captured another workspace")
	}
	if in.Begin(r, "other", "t", "rec", "", "web") == nil {
		t.Error("a recording must be captured")
	}
	if in.Begin(r, "other", "t", "", "rpl", "web") == nil {
		t.Error("a replay must be captured")
	}
	var none *Inspector
	none.Begin(r, "w", "t", "rec", "", "web").Failed(502)
}

func TestPendingIsBounded(t *testing.T) {
	in := &Inspector{}
	for range 1000 {
		in.add(&Entry{Path: strings.Repeat("x", 10000)})
	}
	if n := len(in.Take()); n < 300 || n > 420 {
		t.Errorf("%d entries kept", n)
	}
}
