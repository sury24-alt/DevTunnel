package routing

import "testing"

func TestMatch(t *testing.T) {
	var table Workspaces
	table.Replace([]Workspace{
		{Slug: "acme", Routes: []Route{{PathPrefix: "/api", Tunnel: "api"}, {PathPrefix: "/", Tunnel: "web"}, {PathPrefix: "/api/pay", Tunnel: "pay"}}},
		{Slug: "partial", Routes: []Route{{PathPrefix: "/api", Tunnel: "api"}}},
	})
	for _, c := range []struct{ slug, path, want string }{
		{"acme", "/", "web"},
		{"acme", "/api", "api"},
		{"acme", "/api/", "api"},
		{"acme", "/api/x", "api"},
		{"acme", "/apis", "web"},
		{"acme", "/api/pay", "pay"},
		{"acme", "/api/pay/1", "pay"},
		{"acme", "/api/payments", "api"},
		{"acme", "/api%2Fpay", "web"},
		{"partial", "/other", ""},
	} {
		got := ""
		if r := table.Lookup(c.slug).Match(c.path); r != nil {
			got = r.Tunnel
		}
		if got != c.want {
			t.Errorf("%s%s: got %q, want %q", c.slug, c.path, got, c.want)
		}
	}
	if table.Lookup("nobody") != nil || (*Workspaces)(nil).Lookup("acme") != nil {
		t.Error("found a workspace that does not exist")
	}
}
