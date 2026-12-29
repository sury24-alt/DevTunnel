package security

import "testing"

// The gateway rereads the key file all the time. A reread that overlaps a
// change must not bring back what the file said before it.
func TestReloadDoesNotUndoAChange(t *testing.T) {
	ks, err := OpenKeyStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	stop, stopped := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(stopped)
		for {
			select {
			case <-stop:
				return
			default:
				if err := ks.Reload(); err != nil {
					t.Error(err)
					return
				}
			}
		}
	}()
	defer func() { close(stop); <-stopped }()
	for range 20 {
		secret, k, err := ks.Create("alice")
		if err != nil {
			t.Fatal(err)
		}
		for range 20 {
			if _, err := ks.Verify(secret); err != nil {
				t.Fatal("a new key was forgotten")
			}
		}
		if err := ks.Revoke(k.ID); err != nil {
			t.Fatal(err)
		}
		for range 20 {
			if ks.Active(k.ID) {
				t.Fatal("a revoked key works again")
			}
		}
	}
}
