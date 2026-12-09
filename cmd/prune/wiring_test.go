package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	lib "github.com/altcha-org/altcha-lib-go/v2"
	"github.com/goccy/go-json"

	"github.com/meysam81/prune/internal/board"
	"github.com/meysam81/prune/internal/boardtest"
	"github.com/meysam81/prune/internal/storage"
)

// Wiring tests: each proves one thing runServer connects, through the real
// server on a loopback port.

func req(t *testing.T, method, url string, hdr map[string]string) *http.Response {
	t.Helper()
	r, err := http.NewRequest(method, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	return resp
}

func TestWiringCORSIsMounted(t *testing.T) {
	const origin = "https://prune.day"
	base, _, _ := boot(t, map[string]string{"PRUNE_WEB_ORIGIN": origin})
	resp := req(t, "GET", base+"/api/v1/version", map[string]string{"Origin": origin})
	if resp.Header.Get("Access-Control-Allow-Origin") != origin {
		t.Fatalf("no CORS header on a normal response: %v", resp.Header)
	}
	pre := req(t, "OPTIONS", base+"/api/v1/board", map[string]string{"Origin": origin, "Access-Control-Request-Method": "PUT"})
	if pre.StatusCode != 204 || pre.Header.Get("Access-Control-Allow-Methods") != "GET, PUT, DELETE" {
		t.Fatalf("preflight = %d %v", pre.StatusCode, pre.Header)
	}

	plain, _, _ := boot(t, nil)
	resp = req(t, "GET", plain+"/api/v1/version", map[string]string{"Origin": origin})
	for k := range resp.Header {
		if strings.HasPrefix(k, "Access-Control-") {
			t.Fatalf("CORS header %s with no PRUNE_WEB_ORIGIN", k)
		}
	}
}

// challenges fires n challenge requests, each with the given X-Forwarded-For,
// and returns how many were answered 429.
func challenges(t *testing.T, base string, n int, xff func(i int) string) (limited int) {
	t.Helper()
	for i := range n {
		hdr := map[string]string{}
		if xff != nil {
			hdr["X-Forwarded-For"] = xff(i)
		}
		if req(t, "GET", base+"/api/v1/altcha/challenge", hdr).StatusCode == 429 {
			limited++
		}
	}
	return limited
}

func TestWiringTrustedProxies(t *testing.T) {
	rotate := func(i int) string { return fmt.Sprintf("198.51.100.%d", i+1) }
	// Behind a trusted proxy every forwarded address has its own bucket.
	base, _, _ := boot(t, map[string]string{"PRUNE_TRUSTED_PROXIES": "127.0.0.0/8"})
	if n := challenges(t, base, 35, rotate); n != 0 {
		t.Fatalf("%d of 35 distinct clients were limited: the trusted proxies do not reach the limiter", n)
	}
	// Without it a spoofed header changes nothing: one bucket, 30 per minute.
	open, _, _ := boot(t, map[string]string{"PRUNE_TRUSTED_PROXIES": ""})
	if n := challenges(t, open, 35, rotate); n != 5 {
		t.Fatalf("limited = %d, want 5 of 35", n)
	}
}

func challengeCost(t *testing.T, base string) int {
	t.Helper()
	var ch struct {
		Parameters struct {
			Cost int `json:"cost"`
		} `json:"parameters"`
	}
	if err := json.Unmarshal(get(t, base+"/api/v1/altcha/challenge"), &ch); err != nil {
		t.Fatal(err)
	}
	return ch.Parameters.Cost
}

func TestWiringAltchaCost(t *testing.T) {
	for env, want := range map[string]int{"2500": 2500, "0": 5000, "50000": 50000} {
		base, _, _ := boot(t, map[string]string{"PRUNE_ALTCHA_COST": env})
		if got := challengeCost(t, base); got != want {
			t.Errorf("PRUNE_ALTCHA_COST=%s: challenge cost %d, want %d", env, got, want)
		}
	}
}

// solve fetches a challenge from base and solves it.
func solve(t *testing.T, base string) string {
	t.Helper()
	var ch lib.Challenge
	if err := json.Unmarshal(get(t, base+"/api/v1/altcha/challenge"), &ch); err != nil {
		t.Fatal(err)
	}
	sol, err := lib.SolveChallenge(lib.SolveChallengeOptions{Challenge: ch, DeriveKey: lib.DeriveKeyPBKDF2(), Timeout: time.Minute})
	if err != nil || sol == nil {
		t.Fatalf("solve: %v", err)
	}
	raw, err := json.Marshal(lib.Payload{Challenge: ch, Solution: *sol})
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(raw)
}

// createWith sends a create to base with the given proof and returns the
// status and the error code.
func createWith(t *testing.T, base, proof string) (int, string) {
	t.Helper()
	e := base64.RawURLEncoding
	body, err := json.Marshal(board.PutRequest{Envelope: &board.Envelope{V: 1, Ver: 1,
		N: e.EncodeToString(make([]byte, 12)), Ct: e.EncodeToString(make([]byte, 32))}, Altcha: proof})
	if err != nil {
		t.Fatal(err)
	}
	secret := make([]byte, 16)
	for i := range secret {
		secret[i] = byte(i)
	}
	r, err := http.NewRequest(http.MethodPut, base+"/api/v1/board", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", boardtest.AuthHeader(boardtest.DeriveKeys(secret), "PUT", time.Now().Unix(), body, true))
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close() //nolint:errcheck // test
	b, _ := io.ReadAll(resp.Body)
	var eb struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(b, &eb)
	return resp.StatusCode, eb.Code
}

// The challenge signing key is random per process: a proof solved against one
// server run is refused by the next. (Run one after the other: two servers in
// one test process would race on the logger's package state.)
func TestWiringAltchaKeyIsPerProcess(t *testing.T) {
	a, _, stopA := boot(t, nil)
	proof := solve(t, a)
	if err := stopA(); err != nil {
		t.Fatal(err)
	}
	b, _, _ := boot(t, nil)
	if status, code := createWith(t, b, proof); status != 400 || code != "altcha" {
		t.Fatalf("a proof from another process = %d %q, want 400 altcha", status, code)
	}
	// Control: the same server accepts a proof it issued.
	if status, code := createWith(t, b, solve(t, b)); status != 201 {
		t.Fatalf("its own proof = %d %q", status, code)
	}
}

type testClock struct{ offset atomic.Int64 }

func (c *testClock) Now() time.Time { return time.Now().Add(time.Duration(c.offset.Load())) }

func TestWiringSweeperRuns(t *testing.T) {
	clk := &testClock{}
	var mu sync.Mutex
	var handler *board.Handler
	origNow, origSweep, origNew := nowFn, sweepEvery, newBoard
	t.Cleanup(func() { nowFn, sweepEvery, newBoard = origNow, origSweep, origNew })
	nowFn, sweepEvery = clk.Now, 10*time.Millisecond
	newBoard = func(d board.Deps) *board.Handler {
		h := board.New(d)
		mu.Lock()
		handler = h
		mu.Unlock()
		return h
	}
	base, _, _ := boot(t, nil)
	challenges(t, base, 3, nil)
	tracked := func() int {
		mu.Lock()
		defer mu.Unlock()
		return handler.TrackedKeys()
	}
	if tracked() == 0 {
		t.Fatal("the limiter tracks nothing after challenge requests")
	}
	clk.offset.Store(int64(3 * time.Hour)) // every window is expired now
	deadline := time.Now().Add(5 * time.Second)
	for tracked() != 0 {
		if time.Now().After(deadline) {
			t.Fatalf("%d limiter keys still held: the sweeper does not run", tracked())
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestWiringHousekeeperRuns(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "prune.db")
	st, err := storage.Open(t.Context(), dbPath)
	if err != nil {
		t.Fatal(err)
	}
	// A board created in 1970 and never seen on a later day: due for reaping.
	err = st.Create(t.Context(), board.NewRecord{ID: board.ID{1}, PublicKey: make([]byte, 32),
		Record: board.Record{Ver: 1, Nonce: make([]byte, 12), Ct: make([]byte, 32)}, Day: 1}, 10)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	origReap := reapEvery
	t.Cleanup(func() { reapEvery = origReap })
	reapEvery = 20 * time.Millisecond
	base, _, _ := boot(t, map[string]string{"PRUNE_DB_PATH": dbPath})
	deadline := time.Now().Add(5 * time.Second)
	for !strings.Contains(string(get(t, base+"/metrics")), "\nprune_boards 0\n") {
		if time.Now().After(deadline) {
			t.Fatal("the stale board was never reaped: the housekeeper does not run")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// The housekeeper runs on the injected clock, not on the wall clock.
func TestWiringHousekeeperUsesTheServerClock(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "prune.db")
	st, err := storage.Open(t.Context(), dbPath)
	if err != nil {
		t.Fatal(err)
	}
	// Created today and never seen again: only a clock 40 days ahead reaps it.
	err = st.Create(t.Context(), board.NewRecord{ID: board.ID{1}, PublicKey: make([]byte, 32),
		Record: board.Record{Ver: 1, Nonce: make([]byte, 12), Ct: make([]byte, 32)}, Day: storage.Day(time.Now())}, 10)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	clk := &testClock{}
	clk.offset.Store(int64(40 * 24 * time.Hour))
	origNow, origReap := nowFn, reapEvery
	t.Cleanup(func() { nowFn, reapEvery = origNow, origReap })
	nowFn, reapEvery = clk.Now, 20*time.Millisecond
	base, _, _ := boot(t, map[string]string{"PRUNE_DB_PATH": dbPath})
	deadline := time.Now().Add(5 * time.Second)
	for !strings.Contains(string(get(t, base+"/metrics")), "\nprune_boards 0\n") {
		if time.Now().After(deadline) {
			t.Fatal("the board was not reaped on the injected clock")
		}
		time.Sleep(20 * time.Millisecond)
	}
}
