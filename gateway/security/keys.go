// Package security holds the gateway's credential, token, rate limiting and
// TLS code.
package security

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const keyPrefix = "dtk"

var (
	ErrBadKey       = errors.New("invalid or revoked API key")
	ErrNameTaken    = errors.New("this name is reserved by another user")
	ErrNameQuota    = errors.New("reserved name quota reached")
	ErrKeyNotFound  = errors.New("no such key")
	errUserRequired = errors.New("user is required")
)

// Key is a stored API key. Only a hash of the secret is kept. The secret has
// 256 bits of entropy, so a fast hash is enough: there is nothing to guess.
type Key struct {
	ID      string     `json:"id"`
	User    string     `json:"user"`
	Hash    string     `json:"hash"`
	Created time.Time  `json:"created"`
	Revoked *time.Time `json:"revoked,omitempty"`
}

// KeyStore is a JSON file of API keys. The admin commands write it; a running
// gateway only reads it. Phase 2 replaces it with the control plane.
type KeyStore struct {
	path string
	mu   sync.RWMutex
	keys map[string]Key
}

func OpenKeyStore(dir string) (*KeyStore, error) {
	ks := &KeyStore{path: filepath.Join(dir, "keys.json")}
	return ks, ks.Reload()
}

// Reload rereads the file. On error the previous keys stay in effect.
func (ks *KeyStore) Reload() error {
	// Locked while reading too: otherwise a key created or revoked meanwhile
	// would be replaced by what the file said before.
	ks.mu.Lock()
	defer ks.mu.Unlock()
	keys := map[string]Key{}
	if err := readJSON(ks.path, &keys); err != nil {
		return err
	}
	ks.keys = keys
	return nil
}

// Create adds a key and returns the full secret, which is not recoverable.
func (ks *KeyStore) Create(user string) (string, Key, error) {
	if user == "" {
		return "", Key{}, errUserRequired
	}
	id, secret := make([]byte, 6), make([]byte, 32)
	rand.Read(id)
	rand.Read(secret)
	s := base64.RawURLEncoding.EncodeToString(secret)
	k := Key{ID: hex.EncodeToString(id), User: user, Hash: hashSecret(s), Created: time.Now().UTC()}
	ks.mu.Lock()
	defer ks.mu.Unlock()
	next := maps.Clone(ks.keys)
	next[k.ID] = k
	if err := writeJSON(ks.path, next); err != nil {
		return "", Key{}, err
	}
	ks.keys = next
	return fmt.Sprintf("%s_%s_%s", keyPrefix, k.ID, s), k, nil
}

func (ks *KeyStore) Revoke(id string) error {
	ks.mu.Lock()
	defer ks.mu.Unlock()
	k, ok := ks.keys[id]
	if !ok {
		return ErrKeyNotFound
	}
	if k.Revoked != nil {
		return nil
	}
	now := time.Now().UTC()
	k.Revoked = &now
	next := maps.Clone(ks.keys)
	next[id] = k
	if err := writeJSON(ks.path, next); err != nil {
		return err
	}
	ks.keys = next
	return nil
}

func (ks *KeyStore) List() []Key {
	ks.mu.RLock()
	defer ks.mu.RUnlock()
	return slices.SortedFunc(maps.Values(ks.keys), func(a, b Key) int { return a.Created.Compare(b.Created) })
}

// Verify checks a presented API key.
func (ks *KeyStore) Verify(presented string) (Key, error) {
	parts := strings.SplitN(presented, "_", 3)
	if len(parts) != 3 || parts[0] != keyPrefix {
		return Key{}, ErrBadKey
	}
	ks.mu.RLock()
	k, ok := ks.keys[parts[1]]
	ks.mu.RUnlock()
	if !ok || k.Revoked != nil ||
		subtle.ConstantTimeCompare([]byte(k.Hash), []byte(hashSecret(parts[2]))) != 1 {
		return Key{}, ErrBadKey
	}
	return k, nil
}

// Active reports whether the key exists and has not been revoked.
func (ks *KeyStore) Active(id string) bool {
	ks.mu.RLock()
	defer ks.mu.RUnlock()
	k, ok := ks.keys[id]
	return ok && k.Revoked == nil
}

func hashSecret(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

// NameStore remembers which user owns each custom subdomain, so that nobody
// can take over a name (and its visitors) while the owner is offline.
type NameStore struct {
	path       string
	maxPerUser int
	mu         sync.Mutex
	owner      map[string]string
}

func OpenNameStore(dir string, maxPerUser int) (*NameStore, error) {
	ns := &NameStore{path: filepath.Join(dir, "names.json"), maxPerUser: maxPerUser, owner: map[string]string{}}
	return ns, readJSON(ns.path, &ns.owner)
}

// Claim reserves name for user, or confirms that they already hold it.
func (ns *NameStore) Claim(name, user string) error {
	ns.mu.Lock()
	defer ns.mu.Unlock()
	if o, ok := ns.owner[name]; ok {
		if o == user {
			return nil
		}
		return ErrNameTaken
	}
	n := 0
	for _, o := range ns.owner {
		if o == user {
			n++
		}
	}
	if n >= ns.maxPerUser {
		return ErrNameQuota
	}
	next := maps.Clone(ns.owner)
	next[name] = user
	if err := writeJSON(ns.path, next); err != nil {
		return err
	}
	ns.owner = next
	return nil
}

func (ns *NameStore) Owner(name string) string {
	ns.mu.Lock()
	defer ns.mu.Unlock()
	return ns.owner[name]
}

func readJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, v); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

func writeJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return WriteFileAtomic(path, b)
}

// WriteFileAtomic replaces path with an owner-only file, never exposing a
// half-written one.
func WriteFileAtomic(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*") // created with mode 0600
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
