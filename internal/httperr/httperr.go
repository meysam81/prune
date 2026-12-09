// Package httperr owns every user-facing API error message. Handlers log the
// raw error and answer with one of these; err.Error() never reaches a client.
package httperr

import (
	"net/http"
	"strconv"

	"github.com/goccy/go-json"
)

// Code is the machine-readable error code; clients branch on it, never on
// the message.
type Code string

// Codes of the API error table, in the order the API documents them.
const (
	CodeInvalid              Code = "invalid"
	CodeAltcha               Code = "altcha"
	CodeUnauthorized         Code = "unauthorized"
	CodeClockSkew            Code = "clock_skew"
	CodeNotFound             Code = "not_found"
	CodeMethodNotAllowed     Code = "method_not_allowed"
	CodeConflict             Code = "conflict"
	CodeTooLarge             Code = "too_large"
	CodeUnsupportedMediaType Code = "unsupported_media_type"
	CodeRateLimited          Code = "rate_limited"
	CodeUnavailable          Code = "unavailable"
	CodeFull                 Code = "full"
)

// User-facing messages, one per code.
const (
	MsgInvalid              = "That request could not be understood."
	MsgAltcha               = "The proof of work was refused. Try again."
	MsgUnauthorized         = "That request was not accepted."
	MsgClockSkew            = "Your device's clock is off. Correct it and try again."
	MsgNotFound             = "Not found."
	MsgMethod               = "That method is not allowed here."
	MsgConflict             = "The board changed in the meantime. Try again."
	MsgTooLarge             = "That request is too large."
	MsgUnsupportedMediaType = "That content type is not supported."
	MsgRateLimited          = "Too many requests. Try again later."
	MsgUnavailable          = "Something went wrong on our side. Try again in a minute."
	// MsgBusy answers a 503 whose Retry-After is a few seconds.
	MsgBusy = "The server is busy. Try again in a moment."
	MsgFull = "This server is not taking new boards right now."
)

// Body is the JSON shape of every error response.
type Body struct {
	Code    Code   `json:"code"`
	Message string `json:"message"`
}

// Write answers status with a Body.
func Write(w http.ResponseWriter, status int, code Code, msg string) {
	WriteJSON(w, status, Body{Code: code, Message: msg})
}

// WriteRetry answers like Write and tells the client when to come back:
// Retry-After is set first, in whole seconds, never below 1.
func WriteRetry(w http.ResponseWriter, status int, code Code, msg string, retrySeconds int) {
	w.Header().Set("Retry-After", strconv.Itoa(max(retrySeconds, 1)))
	Write(w, status, code, msg)
}

// writeFailure is the panic value of a response write that failed. The
// status line may already be out, so nothing can answer the client; the
// recovering middleware logs it and closes the request.
type writeFailure struct{ err error } //nolint:errname // a panic value, not an error type callers match on

func (f writeFailure) Error() string { return "response write failed" }

// Unwrap returns the underlying write error.
func (f writeFailure) Unwrap() error { return f.err }

// IsWriteFailure reports whether v, a recovered panic value, is a failed
// response write, and returns the write error.
func IsWriteFailure(v any) (error, bool) { //nolint:revive // the error is the payload, not the result
	f, ok := v.(writeFailure)
	return f.err, ok
}

// WriteJSON writes v as JSON with status. The body is built first; a failed
// write panics with a writeFailure for the recoverer, never goes unnoticed.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		status = http.StatusInternalServerError
		b, err = json.Marshal(Body{Code: CodeUnavailable, Message: MsgUnavailable})
		if err != nil {
			b = []byte(`{"code":"unavailable","message":"` + MsgUnavailable + `"}`)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if _, err := w.Write(append(b, '\n')); err != nil {
		panic(writeFailure{err: err})
	}
}

// NotFound answers 404.
func NotFound(w http.ResponseWriter) {
	Write(w, http.StatusNotFound, CodeNotFound, MsgNotFound)
}

// MethodNotAllowed answers 405.
func MethodNotAllowed(w http.ResponseWriter) {
	Write(w, http.StatusMethodNotAllowed, CodeMethodNotAllowed, MsgMethod)
}

// TooLarge answers 413.
func TooLarge(w http.ResponseWriter) {
	Write(w, http.StatusRequestEntityTooLarge, CodeTooLarge, MsgTooLarge)
}

// Unavailable answers 500 for a recovered panic.
func Unavailable(w http.ResponseWriter) {
	Write(w, http.StatusInternalServerError, CodeUnavailable, MsgUnavailable)
}
