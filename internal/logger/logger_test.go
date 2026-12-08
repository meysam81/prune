package logger

import (
	"os"
	"testing"
)

func TestNopPtrDiscards(t *testing.T) {
	l := NopPtr()
	if l.Info().Enabled() || l.Error().Enabled() {
		t.Fatal("NopPtr must not emit at any level")
	}
	l.Info().Str("k", "v").Msg("discarded") // must not panic
}

func TestUseColor(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := r.Close(); err != nil {
			t.Error(err)
		}
		if err := w.Close(); err != nil {
			t.Error(err)
		}
	})
	if UseColor(w, "") {
		t.Fatal("a pipe got colour")
	}
	null, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := null.Close(); err != nil {
			t.Error(err)
		}
	})
	if !UseColor(null, "") {
		t.Fatal("a character device got no colour")
	}
	if UseColor(null, "1") {
		t.Fatal("NO_COLOR was ignored")
	}
}
