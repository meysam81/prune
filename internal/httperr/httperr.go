// Package httperr owns every user-facing API error message. Handlers log the
// raw error and answer with one of these; err.Error() never reaches a client.
package httperr

import (
	"net/http"

	"github.com/goccy/go-json"
)

// Code is the machine-readable error code; clients branch on it, never on
// the message.
type Code string

// Codes of the API error table.
const (
	CodeInvalid              Code = "invalid"
	CodeAltcha               Code = "altcha"
	CodeUnauthorized         Code = "unauthorized"
	CodeSigninFailed         Code = "signin_failed"
	CodeReauth               Code = "reauth"
	CodeForbidden            Code = "forbidden"
	CodeNotFound             Code = "not_found"
	CodeMethodNotAllowed     Code = "method_not_allowed"
	CodeConflict             Code = "conflict"
	CodeKeysChanged          Code = "keys_changed"
	CodePasskeyLimit         Code = "passkey_limit"
	CodeTooLarge             Code = "too_large"
	CodeUnsupportedMediaType Code = "unsupported_media_type"
	CodeRateLimited          Code = "rate_limited"
	CodeUnavailable          Code = "unavailable"
)

// User-facing messages.
const (
	MsgNotFound    = "Not found."
	MsgMethod      = "That method is not allowed here."
	MsgTooLarge    = "That request is too large."
	MsgUnavailable = "Something went wrong on our side. Try again in a minute."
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

// WriteJSON writes v as JSON with status.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	// The status line is already out, so a failed encode cannot be retried
	// or reported to the client; it can only be a broken connection, which
	// the server's own logging records.
	if err := json.NewEncoder(w).Encode(v); err != nil {
		return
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
