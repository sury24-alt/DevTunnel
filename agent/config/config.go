// Package config stores the CLI's login.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

type Config struct {
	Server string `json:"server"`
	APIKey string `json:"api_key"`
	CAFile string `json:"ca_file,omitempty"`
}

var ErrNotLoggedIn = errors.New("not logged in: run `devtunnel login` first")

// Path returns the config file location. DEVTUNNEL_CONFIG overrides it.
func Path() (string, error) {
	if p := os.Getenv("DEVTUNNEL_CONFIG"); p != "" {
		return p, nil
	}
	dir, err := os.UserConfigDir()
	return filepath.Join(dir, "devtunnel", "config.json"), err
}

// Load reads the saved login. DEVTUNNEL_SERVER, DEVTUNNEL_API_KEY and
// DEVTUNNEL_CA_FILE take precedence, for CI use.
func Load() (*Config, error) {
	path, err := Path()
	if err != nil {
		return nil, err
	}
	c := &Config{}
	b, err := os.ReadFile(path)
	if err == nil {
		err = json.Unmarshal(b, c)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	for env, dst := range map[string]*string{
		"DEVTUNNEL_SERVER": &c.Server, "DEVTUNNEL_API_KEY": &c.APIKey, "DEVTUNNEL_CA_FILE": &c.CAFile,
	} {
		if v := os.Getenv(env); v != "" {
			*dst = v
		}
	}
	if c.Server == "" || c.APIKey == "" {
		return nil, ErrNotLoggedIn
	}
	c.Server, err = NormalizeServer(c.Server)
	return c, err
}

// Save writes the config readable by its owner only.
func (c *Config) Save() error {
	path, err := Path()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".config-*") // mode 0600
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(b)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// Delete removes the saved login.
func Delete() error {
	path, err := Path()
	if err != nil {
		return err
	}
	if err := os.Remove(path); !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// NormalizeServer validates a gateway address. Plain HTTP is accepted only
// for this machine, because the API key would otherwise travel unencrypted.
func NormalizeServer(s string) (string, error) {
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil || u.Host == "" || strings.Trim(u.Path, "/") != "" {
		return "", fmt.Errorf("invalid server address %q", s)
	}
	switch u.Scheme {
	case "https":
	case "http":
		ip := net.ParseIP(u.Hostname())
		if u.Hostname() != "localhost" && !strings.HasSuffix(u.Hostname(), ".localhost") && (ip == nil || !ip.IsLoopback()) {
			return "", errors.New("the server address must use https://")
		}
	default:
		return "", fmt.Errorf("unsupported scheme %q", u.Scheme)
	}
	return u.Scheme + "://" + u.Host, nil
}
