// Command devtunnel-gateway is the public server that agents connect to.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"github.com/sury24-alt/devtunnel/gateway/controlplane"
	"github.com/sury24-alt/devtunnel/gateway/metrics"
	"github.com/sury24-alt/devtunnel/gateway/routing"
	"github.com/sury24-alt/devtunnel/gateway/security"
	"github.com/sury24-alt/devtunnel/gateway/server"
)

func main() {
	var dir string
	root := &cobra.Command{Use: "devtunnel-gateway", Short: "DevTunnel public gateway", SilenceUsage: true}
	root.PersistentFlags().StringVar(&dir, "data-dir", ".devtunnel-gateway", "directory for keys, names and the signing secret")
	root.PersistentPreRunE = func(*cobra.Command, []string) error { return os.MkdirAll(dir, 0o700) }
	root.AddCommand(serveCmd(&dir), keysCmd(&dir))
	if root.Execute() != nil {
		os.Exit(1)
	}
}

func serveCmd(dir *string) *cobra.Command {
	var (
		cfg                                                  server.Config
		listen, certFile, keyFile, redirectAddr, metricsAddr string
		devTLS, plainHTTP                                    bool
		trusted                                              []string
	)
	var controlURL, gatewayID string
	host, _ := os.Hostname()
	c := &cobra.Command{Use: "serve", Short: "Run the gateway", Args: cobra.NoArgs}
	f := c.Flags()
	f.StringVar(&cfg.PublicURL, "public-url", "https://devtunnel.localhost:8443", "base address; tunnels get its subdomains")
	f.StringVar(&listen, "listen", "127.0.0.1:8443", "address to listen on")
	f.StringVar(&certFile, "tls-cert", "", "wildcard certificate chain (PEM); reloaded when renewed")
	f.StringVar(&keyFile, "tls-key", "", "certificate's private key (PEM)")
	f.BoolVar(&devTLS, "dev-tls", false, "create and use a local development CA")
	f.BoolVar(&plainHTTP, "behind-tls-proxy", false, "speak plain HTTP because a reverse proxy such as Nginx terminates TLS")
	f.StringVar(&redirectAddr, "http-redirect", "", "also listen here and redirect HTTP to HTTPS, e.g. :80")
	f.StringVar(&metricsAddr, "metrics-listen", "", "also serve Prometheus metrics here, e.g. 127.0.0.1:9100; keep it off the internet")
	f.StringSliceVar(&trusted, "trusted-proxy", nil, "CIDR whose X-Forwarded-* headers are believed (repeatable)")
	f.StringVar(&cfg.Region, "region", "", "region name shown to agents")
	f.IntVar(&cfg.MaxTunnelsPerUser, "max-tunnels-per-user", 10, "connected tunnels per user, or per workspace with a control plane")
	f.StringVar(&controlURL, "control-plane-url", "", "backend address, e.g. http://127.0.0.1:8000; needs DEVTUNNEL_GATEWAY_TOKEN and DEVTUNNEL_SIGNING_SECRET. Without it, keys and names are local files")
	f.StringVar(&gatewayID, "gateway-id", host, "unique name of this gateway for the control plane")
	f.IntVar(&cfg.MaxTunnels, "max-tunnels", 1000, "connected tunnels in total")
	f.IntVar(&cfg.MaxStreams, "max-concurrent-requests", 256, "requests in flight per tunnel")
	f.Float64Var(&cfg.TunnelRate, "tunnel-rate", 100, "requests per second per tunnel")
	f.IntVar(&cfg.TunnelBurst, "tunnel-burst", 200, "request burst per tunnel")
	f.Float64Var(&cfg.APIRate, "api-rate", 2, "agent API requests per second per client IP")
	f.IntVar(&cfg.APIBurst, "api-burst", 30, "agent API burst per client IP")
	f.DurationVar(&cfg.ResponseTimeout, "response-timeout", time.Minute, "how long to wait for a local application")
	c.RunE = func(*cobra.Command, []string) error {
		log := slog.New(slog.NewJSONHandler(os.Stderr, nil))
		cfg.Log = log
		for _, s := range trusted {
			p, err := netip.ParsePrefix(s)
			if err != nil {
				return fmt.Errorf("--trusted-proxy: %w", err)
			}
			cfg.TrustedProxies = append(cfg.TrustedProxies, p)
		}
		var err error
		if controlURL != "" {
			if os.Getenv("DEVTUNNEL_SIGNING_SECRET") == "" {
				return errors.New("--control-plane-url needs DEVTUNNEL_SIGNING_SECRET, the same as the backend's")
			}
			if cfg.Control, err = controlplane.New(controlURL, os.Getenv("DEVTUNNEL_GATEWAY_TOKEN"), gatewayID); err != nil {
				return err
			}
		} else {
			if cfg.Keys, err = security.OpenKeyStore(*dir); err != nil {
				return err
			}
			if cfg.Names, err = security.OpenNameStore(*dir, 20); err != nil {
				return err
			}
		}
		secret, err := security.LoadSecret(os.Getenv("DEVTUNNEL_SIGNING_SECRET"), *dir)
		if err != nil {
			return err
		}
		if cfg.Signer, err = security.NewSigner(secret); err != nil {
			return err
		}
		if metricsAddr != "" {
			cfg.Metrics = metrics.New()
		}
		srv, err := server.New(cfg)
		if err != nil {
			return err
		}

		if devTLS {
			u, _ := url.Parse(cfg.PublicURL) // New validated it
			var ca string
			if ca, certFile, keyFile, err = security.DevCertificate(*dir, routing.Hostname(u.Host)); err != nil {
				return err
			}
			ca, _ = filepath.Abs(ca)
			log.Warn("using a development certificate; agents need --ca-file", "ca_file", ca)
		}
		var tlsCfg *tls.Config
		switch {
		case certFile != "" && keyFile != "":
			r, err := security.NewCertReloader(certFile, keyFile)
			if err != nil {
				return err
			}
			tlsCfg = r.TLSConfig()
		case certFile != "" || keyFile != "":
			return errors.New("--tls-cert and --tls-key must be given together")
		case !plainHTTP && !loopback(listen):
			return errors.New("refusing to serve plain HTTP on a public address: use --tls-cert and --tls-key, --dev-tls, or --behind-tls-proxy")
		}

		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		ln, err := net.Listen("tcp", listen)
		if err != nil {
			return err
		}
		if redirectAddr != "" {
			rln, err := net.Listen("tcp", redirectAddr)
			if err != nil {
				return err
			}
			rs := &http.Server{Handler: srv.RedirectHandler(), ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second}
			defer rs.Close()
			go rs.Serve(rln)
		}
		if metricsAddr != "" {
			mln, err := net.Listen("tcp", metricsAddr)
			if err != nil {
				return err
			}
			mux := http.NewServeMux()
			mux.Handle("GET /metrics", cfg.Metrics.Handler())
			ms := &http.Server{Handler: mux, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second}
			defer ms.Close()
			go ms.Serve(mln)
		}
		log.Info("gateway listening", "address", ln.Addr().String(), "public_url", cfg.PublicURL, "tls", tlsCfg != nil)
		return srv.Serve(ctx, ln, tlsCfg)
	}
	return c
}

func loopback(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return host == "localhost" || (ip != nil && ip.IsLoopback())
}

func keysCmd(dir *string) *cobra.Command {
	root := &cobra.Command{Use: "keys", Short: "Manage API keys (a running gateway picks changes up)"}
	var user string
	create := &cobra.Command{Use: "create --user NAME", Short: "Create an API key and print it once", Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			ks, err := security.OpenKeyStore(*dir)
			if err != nil {
				return err
			}
			secret, k, err := ks.Create(user)
			if err != nil {
				return err
			}
			fmt.Fprintf(c.ErrOrStderr(), "Created key %s for %s. It is shown only once:\n", k.ID, k.User)
			fmt.Fprintln(c.OutOrStdout(), secret)
			return nil
		}}
	create.Flags().StringVar(&user, "user", "", "user the key belongs to")
	_ = create.MarkFlagRequired("user")
	revoke := &cobra.Command{Use: "revoke KEY_ID", Short: "Revoke a key and end its tunnels", Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			ks, err := security.OpenKeyStore(*dir)
			if err != nil {
				return err
			}
			return ks.Revoke(args[0])
		}}
	list := &cobra.Command{Use: "list", Short: "List keys", Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			ks, err := security.OpenKeyStore(*dir)
			if err != nil {
				return err
			}
			w := tabwriter.NewWriter(c.OutOrStdout(), 0, 0, 2, ' ', 0)
			fmt.Fprintln(w, "ID\tUSER\tCREATED\tSTATUS")
			for _, k := range ks.List() {
				status := "active"
				if k.Revoked != nil {
					status = "revoked"
				}
				fmt.Fprintf(w, "%s\t%s\t%s\t%s\n", k.ID, k.User, k.Created.Format(time.DateTime), status)
			}
			return w.Flush()
		}}
	root.AddCommand(create, revoke, list)
	return root
}
