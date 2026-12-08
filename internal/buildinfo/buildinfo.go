// Package buildinfo identifies the running build.
package buildinfo

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
)

// ExecutableDigest is the sha256 of the running binary. The updater compares
// it with the release asset's digest to know which build answers /readyz.
func ExecutableDigest() (sum string, err error) {
	path, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("executable path: %w", err)
	}
	f, err := os.Open(path) // #nosec G304 -- our own binary
	if err != nil {
		return "", fmt.Errorf("open executable: %w", err)
	}
	defer func() {
		if cerr := f.Close(); cerr != nil && err == nil {
			sum, err = "", fmt.Errorf("close executable: %w", cerr)
		}
	}()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", fmt.Errorf("hash executable: %w", err)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
