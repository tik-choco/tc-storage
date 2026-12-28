package app

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// confirmHybridPeer records that a node completed a hybrid folder key handover.
// From then on this CLI neither offers it a P-256-only request nor accepts a
// P-256-only grant from it. One file per node, only ever added, so concurrent
// CLI processes cannot drop each other's entries.
func (r *Runtime) confirmHybridPeer(nodeID string) error {
	r.syncMu.Lock()
	r.hybridPeers[nodeID] = true
	r.syncMu.Unlock()
	path := r.hybridPeerPath(nodeID)
	if path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(nodeID+"\n"), 0o600)
}

func (r *Runtime) isHybridPeer(nodeID string) bool {
	r.syncMu.Lock()
	known := r.hybridPeers[nodeID]
	r.syncMu.Unlock()
	if known {
		return true
	}
	path := r.hybridPeerPath(nodeID)
	if path == "" {
		return false
	}
	// Any error but "no such file" counts as confirmed: an unreadable record must
	// not lift the protection.
	_, err := os.Stat(path)
	return !errors.Is(err, fs.ErrNotExist)
}

func (r *Runtime) hybridPeerPath(nodeID string) string {
	if r.statePath == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(nodeID))
	return filepath.Join(filepath.Dir(r.statePath), "hybrid-access-peers", hex.EncodeToString(sum[:]))
}
