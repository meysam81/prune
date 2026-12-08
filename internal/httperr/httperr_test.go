package httperr

import (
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
