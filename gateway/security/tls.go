package security

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// CertReloader serves a certificate from disk and picks up renewals, so that
// certbot can renew without dropping any tunnel.
type CertReloader struct {
	certFile, keyFile string

	mu      sync.Mutex
	cert    *tls.Certificate
	modTime time.Time
	checked time.Time
}

func NewCertReloader(certFile, keyFile string) (*CertReloader, error) {
	r := &CertReloader{certFile: certFile, keyFile: keyFile}
	_, err := r.get(nil)
	return r, err
}

func (r *CertReloader) get(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cert != nil && time.Since(r.checked) < 30*time.Second {
		return r.cert, nil
	}
	r.checked = time.Now()
	cert, mod, err := r.load()
	if err != nil {
		if r.cert != nil {
			return r.cert, nil // renewal in progress: keep the current one
		}
		return nil, err
	}
	if cert != nil {
		r.cert, r.modTime = cert, mod
	}
	return r.cert, nil
}

func (r *CertReloader) load() (*tls.Certificate, time.Time, error) {
	fi, err := os.Stat(r.certFile)
	if err != nil {
		return nil, time.Time{}, err
	}
	if r.cert != nil && fi.ModTime().Equal(r.modTime) {
		return nil, time.Time{}, nil
	}
	c, err := tls.LoadX509KeyPair(r.certFile, r.keyFile)
	return &c, fi.ModTime(), err
}

func (r *CertReloader) TLSConfig() *tls.Config {
	return &tls.Config{MinVersion: tls.VersionTLS12, GetCertificate: r.get}
}

// DevCertificate creates a private CA and a certificate for domain and
// *.domain in dir, or reuses the existing ones. For local development only.
func DevCertificate(dir, domain string) (caFile, certFile, keyFile string, err error) {
	caFile = filepath.Join(dir, "dev-ca.pem")
	certFile = filepath.Join(dir, "dev-cert.pem")
	keyFile = filepath.Join(dir, "dev-key.pem")
	if c, err := tls.LoadX509KeyPair(certFile, keyFile); err == nil &&
		c.Leaf.VerifyHostname("x."+domain) == nil && time.Until(c.Leaf.NotAfter) > 24*time.Hour {
		if _, err := os.Stat(caFile); err == nil {
			return caFile, certFile, keyFile, nil
		}
	}
	now := time.Now()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return
	}
	ca := &x509.Certificate{
		SerialNumber: big.NewInt(now.UnixNano()), Subject: pkix.Name{CommonName: "DevTunnel development CA"},
		NotBefore: now.Add(-time.Hour), NotAfter: now.AddDate(0, 3, 0),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign,
		// Limits the damage if someone trusts this CA system-wide.
		PermittedDNSDomainsCritical: true, PermittedDNSDomains: []string{domain},
	}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if err != nil {
		return
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return
	}
	leaf := &x509.Certificate{
		SerialNumber: big.NewInt(now.UnixNano() + 1), Subject: pkix.Name{CommonName: domain},
		NotBefore: now.Add(-time.Hour), NotAfter: now.AddDate(0, 3, 0),
		DNSNames: []string{domain, "*." + domain},
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leaf, ca, &key.PublicKey, caKey)
	if err != nil {
		return
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return
	}
	// The CA's private key is discarded on purpose: it can sign nothing more.
	for _, f := range []struct {
		path, typ string
		der       []byte
	}{{caFile, "CERTIFICATE", caDER}, {certFile, "CERTIFICATE", leafDER}, {keyFile, "PRIVATE KEY", keyDER}} {
		if err = WriteFileAtomic(f.path, pem.EncodeToMemory(&pem.Block{Type: f.typ, Bytes: f.der})); err != nil {
			return
		}
	}
	return
}
