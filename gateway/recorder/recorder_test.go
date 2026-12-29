package recorder

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/iotest"
)

func TestInject(t *testing.T) {
	const tag = `<script src="/__devtunnel/recorder.js"></script>`
	for in, want := range map[string]string{
		`<!DOCTYPE html><html><head lang="en"><title>x</title>`: `<!DOCTYPE html><html><head lang="en">` + tag + `<title>x</title>`,
		`<html><header>x</header><body class="a">y`:             `<html><header>x</header>` + tag + `<body class="a">y`,
		`<!doctype html><p>x`:                                   `<!doctype html>` + tag + `<p>x`,
		`<p>x`:                                                  tag + `<p>x`,
		"":                                                      tag,
		strings.Repeat("x", 200<<10):                            tag + strings.Repeat("x", 200<<10),
	} {
		for name, r := range map[string]io.Reader{"whole": strings.NewReader(in), "bytes": iotest.OneByteReader(strings.NewReader(in))} {
			resp := &http.Response{StatusCode: 200, Body: io.NopCloser(r), ContentLength: int64(len(in)),
				Header: http.Header{"Content-Type": {"text/html; charset=utf-8"}, "Content-Length": {"1"}, "Etag": {"x"}}}
			Inject(resp)
			got, err := io.ReadAll(resp.Body)
			if err != nil || string(got) != want {
				t.Errorf("%s %.40q: got %.120q, %v", name, in, got, err)
			}
			if resp.ContentLength != -1 || resp.Header.Get("Content-Length") != "" || resp.Header.Get("Etag") != "" {
				t.Error("stale headers")
			}
		}
	}
}

func TestInjectLeavesOtherResponsesAlone(t *testing.T) {
	for _, resp := range []*http.Response{
		{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}},
		{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html"}, "Content-Encoding": {"br"}}},
		{StatusCode: 304, Header: http.Header{"Content-Type": {"text/html"}}},
	} {
		resp.Body = io.NopCloser(strings.NewReader("<head>"))
		Inject(resp)
		if b, _ := io.ReadAll(resp.Body); string(b) != "<head>" {
			t.Errorf("changed: %s", b)
		}
	}
}

func TestInjectUsesTheNonce(t *testing.T) {
	resp := &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("<head>")), Header: http.Header{
		"Content-Type": {"text/html"}, "Content-Security-Policy": {"script-src 'nonce-aB3+/=' 'strict-dynamic'"}}}
	Inject(resp)
	if b, _ := io.ReadAll(resp.Body); !strings.Contains(string(b), ` nonce="aB3+/="></script>`) {
		t.Errorf("got %s", b)
	}
}
