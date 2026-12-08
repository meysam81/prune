package board

import (
	"testing"
)

func seqID(start byte) ID {
	var id ID
	for i := range id {
		id[i] = start + byte(i)
	}
	return id
}

func TestIDStringMatchesClient(t *testing.T) {
	if got := seqID(0).String(); got != "000G40R40M30E209185GR38E1W" {
		t.Fatalf("00..0f = %s", got)
	}
	if got := seqID(0xa0).String(); got != "M2GT58X4MPKAFA59NANTSBDENW" {
		t.Fatalf("a0..af = %s", got)
	}
}

func TestParseIDRoundTrip(t *testing.T) {
	kit := ID{0x78, 0x1c, 0x44, 0x5e, 0xba, 0x81, 0xa9, 0x50, 0xaf, 0x0c, 0xdb, 0x6f, 0x8d, 0xdf, 0xa8, 0x35}
	if kit.String() != "F0E48QNTG6MN1BRCVDQRVQX86M" {
		t.Fatalf("kit id = %s", kit.String())
	}
	for _, id := range []ID{seqID(0), seqID(0xa0), kit} {
		got, ok := ParseID(id.String())
		if !ok || got != id {
			t.Fatalf("round trip of %s: ok=%v got=%x", id.String(), ok, got)
		}
	}
}

func TestParseIDRefuses(t *testing.T) {
	good := "000G40R40M30E209185GR38E1W"
	for name, s := range map[string]string{
		"lower case":   "000g40r40m30e209185gr38e1w",
		"I":            "I00G40R40M30E209185GR38E1W",
		"L":            "L00G40R40M30E209185GR38E1W",
		"O":            "O00G40R40M30E209185GR38E1W",
		"U":            "U00G40R40M30E209185GR38E1W",
		"25 chars":     good[:25],
		"27 chars":     good + "0",
		"empty":        "",
		"low bits set": "000G40R40M30E209185GR38E1X",
		"NUL":          "000G40R40M30E209185GR38E\x00W",
		"non-ASCII":    "000G40R40M30E209185GR38Eé1",
	} {
		if _, ok := ParseID(s); ok {
			t.Errorf("%s: accepted %q", name, s)
		}
	}
}
