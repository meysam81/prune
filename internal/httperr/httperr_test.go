package httperr

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/goccy/go-json"
)

func TestWriteShape(t *testing.T) {
	tests := []struct {
		name   string
		write  func(http.ResponseWriter)
		status int
		body   Body
	}{
		{"not found", NotFound, http.StatusNotFound, Body{Code: CodeNotFound, Message: MsgNotFound}},
		{"method", MethodNotAllowed, http.StatusMethodNotAllowed, Body{Code: CodeMethodNotAllowed, Message: MsgMethod}},
		{"too large", TooLarge, http.StatusRequestEntityTooLarge, Body{Code: CodeTooLarge, Message: MsgTooLarge}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			tt.write(rec)
			if rec.Code != tt.status {
				t.Fatalf("status = %d", rec.Code)
			}
			if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
				t.Fatalf("content-type = %q", ct)
			}
			var got Body
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if got != tt.body {
				t.Fatalf("body = %+v, want %+v", got, tt.body)
			}
			if strings.Contains(rec.Body.String(), `"error"`) {
				t.Fatalf("body has an error key: %s", rec.Body)
			}
		})
	}
}

func TestWriteAndWriteJSON(t *testing.T) {
	rec := httptest.NewRecorder()
	Write(rec, http.StatusUnavailableForLegalReasons, CodeUnavailable, MsgUnavailable)
	if rec.Code != http.StatusUnavailableForLegalReasons || !strings.Contains(rec.Body.String(), `"code":"unavailable"`) {
		t.Fatalf("Write: %d %s", rec.Code, rec.Body)
	}
	rec = httptest.NewRecorder()
	WriteJSON(rec, http.StatusOK, map[string]int{"n": 1})
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"n":1}` {
		t.Fatalf("WriteJSON: %d %s", rec.Code, rec.Body)
	}
}

func TestCodesAreExactlySpec63(t *testing.T) {
	got := []Code{CodeInvalid, CodeAltcha, CodeUnauthorized, CodeClockSkew, CodeNotFound, CodeMethodNotAllowed,
		CodeConflict, CodeTooLarge, CodeUnsupportedMediaType, CodeRateLimited, CodeUnavailable, CodeFull}
	want := []string{"invalid", "altcha", "unauthorized", "clock_skew", "not_found", "method_not_allowed",
		"conflict", "too_large", "unsupported_media_type", "rate_limited", "unavailable", "full"}
	if len(got) != 12 {
		t.Fatalf("len = %d", len(got))
	}
	for i := range want {
		if string(got[i]) != want[i] {
			t.Fatalf("code %d = %q, want %q", i, got[i], want[i])
		}
	}
}

func TestEveryCodeHasOneMessage(t *testing.T) {
	msgs := map[Code]string{
		CodeInvalid: MsgInvalid, CodeAltcha: MsgAltcha, CodeUnauthorized: MsgUnauthorized,
		CodeClockSkew: MsgClockSkew, CodeNotFound: MsgNotFound, CodeMethodNotAllowed: MsgMethod,
		CodeConflict: MsgConflict, CodeTooLarge: MsgTooLarge, CodeUnsupportedMediaType: MsgUnsupportedMediaType,
		CodeRateLimited: MsgRateLimited, CodeUnavailable: MsgUnavailable, CodeFull: MsgFull,
	}
	if len(msgs) != 12 {
		t.Fatalf("rows = %d", len(msgs))
	}
	seen := map[string]Code{}
	for c, m := range msgs {
		if m == "" {
			t.Fatalf("%s has no message", c)
		}
		if other, dup := seen[m]; dup {
			t.Fatalf("%s and %s share a message", c, other)
		}
		seen[m] = c
	}
}

func TestMethodNotAllowedBody(t *testing.T) {
	rec := httptest.NewRecorder()
	MethodNotAllowed(rec)
	want := `{"code":"method_not_allowed","message":"That method is not allowed here."}`
	if rec.Code != http.StatusMethodNotAllowed || strings.TrimSpace(rec.Body.String()) != want {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
}

func TestUnavailableIs500(t *testing.T) {
	rec := httptest.NewRecorder()
	Unavailable(rec)
	want := `{"code":"unavailable","message":"Something went wrong on our side. Try again in a minute."}`
	if rec.Code != http.StatusInternalServerError || strings.TrimSpace(rec.Body.String()) != want {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
}

type failingWriter struct {
	http.ResponseWriter
	err error
}

func (f failingWriter) Write([]byte) (int, error) { return 0, f.err }

func TestWriteJSONFailedWritePanicsWriteFailure(t *testing.T) {
	boom := errors.New("broken pipe")
	defer func() {
		got, ok := IsWriteFailure(recover())
		if !ok || !errors.Is(got, boom) {
			t.Fatalf("IsWriteFailure = %v, %v", got, ok)
		}
	}()
	WriteJSON(failingWriter{httptest.NewRecorder(), boom}, http.StatusOK, Body{})
	t.Fatal("no panic")
}

func TestWriteRetry(t *testing.T) {
	for _, tc := range []struct {
		in   int
		want string
	}{{5, "5"}, {1, "1"}, {0, "1"}, {-3, "1"}, {60, "60"}} {
		rec := httptest.NewRecorder()
		WriteRetry(rec, http.StatusServiceUnavailable, CodeUnavailable, MsgUnavailable, tc.in)
		if got := rec.Header().Get("Retry-After"); got != tc.want {
			t.Errorf("retry %d: Retry-After = %q, want %q", tc.in, got, tc.want)
		}
		if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"code":"unavailable"`) {
			t.Errorf("retry %d: %d %s", tc.in, rec.Code, rec.Body)
		}
	}
}
