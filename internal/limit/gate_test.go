package limit

import "testing"

func TestGateInstanceAndPerKey(t *testing.T) {
	g := NewGate[int](8, 2)
	var rel []func()
	for i := 0; i < 2; i++ {
		r, ok := g.Acquire(1)
		if !ok {
			t.Fatalf("acquire %d refused", i)
		}
		rel = append(rel, r)
	}
	if _, ok := g.Acquire(1); ok {
		t.Fatal("third for one key admitted")
	}
	for k := 2; k <= 4; k++ {
		for i := 0; i < 2; i++ {
			r, ok := g.Acquire(k)
			if !ok {
				t.Fatalf("key %d acquire %d refused", k, i)
			}
			rel = append(rel, r)
		}
	}
	if _, ok := g.Acquire(5); ok {
		t.Fatal("ninth overall admitted")
	}
	rel[0]()
	rel[0]() // idempotent: frees nothing more
	if _, ok := g.Acquire(1); !ok {
		t.Fatal("release did not free a slot")
	}
	if _, ok := g.Acquire(1); ok {
		t.Fatal("second release call freed a second slot")
	}
}

func TestGateNoKeyLeak(t *testing.T) {
	g := NewGate[int](8, 2)
	var rel []func()
	for k := 0; k < 4; k++ {
		r, ok := g.Acquire(k)
		if !ok {
			t.Fatal("refused")
		}
		rel = append(rel, r)
	}
	for _, r := range rel {
		r()
		r()
	}
	if n := len(g.counts); n != 0 || g.used != 0 {
		t.Fatalf("leak: %d keys, %d used", n, g.used)
	}
}

func TestGateInUseAndLen(t *testing.T) {
	g := NewGate[string](3, 2)
	r1, _ := g.Acquire("a")
	r2, _ := g.Acquire("a")
	r3, _ := g.Acquire("b")
	if g.InUse() != 3 || g.Len() != 2 {
		t.Fatalf("in use %d, keys %d", g.InUse(), g.Len())
	}
	r1()
	r1() // idempotent
	if g.InUse() != 2 || g.Len() != 2 {
		t.Fatalf("after one release: %d, %d", g.InUse(), g.Len())
	}
	r2()
	r3()
	if g.InUse() != 0 || g.Len() != 0 {
		t.Fatalf("after all: %d, %d", g.InUse(), g.Len())
	}
}
