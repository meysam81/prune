package logger

import "testing"

func TestNopPtrDiscards(t *testing.T) {
	l := NopPtr()
	if l.Info().Enabled() || l.Error().Enabled() {
		t.Fatal("NopPtr must not emit at any level")
	}
	l.Info().Str("k", "v").Msg("discarded") // must not panic
}
