//go:build !web

package web

import "testing"

func TestNilWithoutTag(t *testing.T) {
	if Handler() != nil {
		t.Fatal("Handler() must be the nil interface without the web tag")
	}
}
