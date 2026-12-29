// Package cmd implements the devtunnel command line.
package cmd

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/spf13/cobra"
	"golang.org/x/term"

	"github.com/sury24-alt/devtunnel/agent/auth"
	"github.com/sury24-alt/devtunnel/agent/config"
	"github.com/sury24-alt/devtunnel/agent/transport"
	"github.com/sury24-alt/devtunnel/agent/tunnel"
	"github.com/sury24-alt/devtunnel/gateway/protocol"
)

// Version is set at build time.
var Version = "dev"

func Execute() int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	root := &cobra.Command{
		Use: "devtunnel", Short: "Share a local application through a secure tunnel",
		Version: Version, SilenceUsage: true, SilenceErrors: true,
	}
	root.AddCommand(loginCmd(), logoutCmd(), whoamiCmd(), exposeCmd(), shareCmd())
	if err := root.ExecuteContext(ctx); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintln(os.Stderr, "✗", err)
		return 1
	}
	return 0
}

func client(c *config.Config) (*auth.Client, error) {
	hc, err := transport.NewHTTPClient(c.CAFile)
	return &auth.Client{HTTP: hc, Server: c.Server, APIKey: c.APIKey}, err
}

func savedClient() (*auth.Client, error) {
	c, err := config.Load()
	if err != nil {
		return nil, err
	}
	return client(c)
}

func loginCmd() *cobra.Command {
	var server, caFile string
	c := &cobra.Command{
		Use: "login", Short: "Save an API key for a gateway", Args: cobra.NoArgs,
		Long: "Save an API key for a gateway.\n\nThe key is read from the terminal without being shown, or from standard\ninput. It is not accepted as a flag, because flags end up in shell history.",
		RunE: func(cmd *cobra.Command, _ []string) error {
			server, err := config.NormalizeServer(server)
			if err != nil {
				return err
			}
			if caFile != "" { // saved, so it must work from any directory
				if caFile, err = filepath.Abs(caFile); err != nil {
					return err
				}
			}
			key, err := readKey(cmd.ErrOrStderr())
			if err != nil {
				return err
			}
			cfg := &config.Config{Server: server, APIKey: key, CAFile: caFile}
			ac, err := client(cfg)
			if err != nil {
				return err
			}
			id, err := ac.WhoAmI(cmd.Context())
			if err != nil {
				return err
			}
			if err := cfg.Save(); err != nil {
				return err
			}
			fmt.Fprintf(cmd.OutOrStdout(), "✓ Logged in to %s as %s\n", server, id.User)
			return nil
		},
	}
	c.Flags().StringVar(&server, "server", os.Getenv("DEVTUNNEL_SERVER"), "gateway address, e.g. https://devtunnel.example")
	c.Flags().StringVar(&caFile, "ca-file", "", "extra CA certificate to trust (for a gateway using --dev-tls)")
	return c
}

func readKey(prompt io.Writer) (string, error) {
	var key string
	if fd := int(os.Stdin.Fd()); term.IsTerminal(fd) {
		fmt.Fprint(prompt, "API key: ")
		b, err := term.ReadPassword(fd)
		fmt.Fprintln(prompt)
		if err != nil {
			return "", err
		}
		key = string(b)
	} else {
		line, err := bufio.NewReader(io.LimitReader(os.Stdin, 4096)).ReadString('\n')
		if err != nil && err != io.EOF {
			return "", err
		}
		key = line
	}
	if key = strings.TrimSpace(key); key == "" {
		return "", errors.New("no API key given")
	}
	return key, nil
}

func logoutCmd() *cobra.Command {
	return &cobra.Command{Use: "logout", Short: "Delete the saved API key from this computer", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := config.Delete(); err != nil {
				return err
			}
			fmt.Fprintln(cmd.OutOrStdout(), "✓ Logged out")
			return nil
		}}
}

func whoamiCmd() *cobra.Command {
	return &cobra.Command{Use: "whoami", Short: "Show the current login", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ac, err := savedClient()
			if err != nil {
				return err
			}
			id, err := ac.WhoAmI(cmd.Context())
			if err != nil {
				return err
			}
			fmt.Fprintf(cmd.OutOrStdout(), "%s (key %s) on %s\n", id.User, id.KeyID, ac.Server)
			return nil
		}}
}

func exposeCmd() *cobra.Command {
	var (
		o          tunnel.Options
		hostHeader string
		linkTTL    time.Duration
		quiet      bool
	)
	c := &cobra.Command{Use: "expose --port PORT", Short: "Expose a local port", Args: cobra.NoArgs,
		Long:    "Expose a local port.\n\nTunnels are private: visitors need the access link that is printed. Use\n--public to let anyone with the address in.",
		Example: "  devtunnel expose --port 3000\n  devtunnel expose --port 3000 --name demo\n  devtunnel expose --port 8080 --public",
		RunE: func(cmd *cobra.Command, _ []string) error {
			if o.Port < 1 || o.Port > 65535 {
				return errors.New("--port must be between 1 and 65535")
			}
			switch hostHeader {
			case "preserve":
			case "rewrite":
				o.RewriteHost = true
			default:
				return errors.New("--host-header must be preserve or rewrite")
			}
			ac, err := savedClient()
			if err != nil {
				return err
			}
			out := cmd.OutOrStdout()
			var mu sync.Mutex
			say := func(format string, a ...any) {
				mu.Lock()
				defer mu.Unlock()
				fmt.Fprintf(out, format+"\n", a...)
			}
			o.Auth, o.Version = ac, Version
			first := true
			o.OnConnected = func(name string, w *protocol.Welcome) {
				if !first {
					say("✓ Reconnected")
					return
				}
				first = false
				say("✓ Tunnel established\n")
				say("Local:   http://localhost:%d", o.Port)
				say("Public:  %s", w.PublicURL)
				if w.Region != "" {
					say("Region:  %s", w.Region)
				}
				if o.Public {
					say("Access:  PUBLIC, anyone with the address can open it")
				} else {
					link, err := ac.AccessLink(cmd.Context(), name, linkTTL)
					if err != nil {
						say("Access:  private; could not create a link: %v", err)
					} else {
						say("Access:  private; share this link (valid until %s):\n\n%s", link.ExpiresAt.Local().Format("2 Jan 15:04"), link.URL)
					}
				}
				say("\nWaiting for incoming requests...")
			}
			o.OnDisconnected = func(err error, retry time.Duration) {
				say("! Disconnected (%v). Retrying in %s", err, retry.Round(10*time.Millisecond))
			}
			if !quiet {
				o.OnRequest = func(r tunnel.RequestLog) {
					status := "---"
					if r.Status != 0 {
						status = fmt.Sprint(r.Status)
					}
					say("%s  %s  %-7s %s  %s", time.Now().Format(time.TimeOnly), status, r.Method, r.Path, r.Duration.Round(time.Millisecond))
				}
			}
			return tunnel.Run(cmd.Context(), o)
		}}
	f := c.Flags()
	f.IntVarP(&o.Port, "port", "p", 0, "local port to expose")
	f.StringVar(&o.Name, "name", "", "subdomain to use; it stays reserved for you (default: random)")
	f.BoolVar(&o.Public, "public", false, "allow access without a link")
	f.StringVar(&hostHeader, "host-header", "preserve", "Host sent to the application: preserve (public name) or rewrite (localhost:PORT)")
	f.DurationVar(&linkTTL, "link-ttl", 8*time.Hour, "lifetime of the printed access link (at most 168h)")
	f.BoolVarP(&quiet, "quiet", "q", false, "do not print requests")
	_ = c.MarkFlagRequired("port")
	return c
}

func shareCmd() *cobra.Command {
	var ttl time.Duration
	c := &cobra.Command{Use: "share NAME", Short: "Create another access link for a running private tunnel", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			ac, err := savedClient()
			if err != nil {
				return err
			}
			l, err := ac.AccessLink(cmd.Context(), args[0], ttl)
			if err != nil {
				return err
			}
			fmt.Fprintln(cmd.OutOrStdout(), l.URL)
			fmt.Fprintf(cmd.ErrOrStderr(), "Valid until %s\n", l.ExpiresAt.Local().Format("2 Jan 15:04"))
			return nil
		}}
	c.Flags().DurationVar(&ttl, "ttl", time.Hour, "link lifetime (at most 168h)")
	return c
}
