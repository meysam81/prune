package board

import (
	"encoding/base64"
	"errors"
	"fmt"
	"mime"
	"net/http"

	"github.com/goccy/go-json"
	"github.com/meysam81/x/altcha"

	"github.com/meysam81/prune/internal/httperr"
)

// PutRequest is the body of PUT /board.
type PutRequest struct {
	BaseVer  int64     `json:"baseVer"`
	Envelope *Envelope `json:"envelope"`
	Altcha   string    `json:"altcha"`
}

// PutResponse is the body of a 200 or 201.
type PutResponse struct {
	Ver int64 `json:"ver"`
}

// ConflictBody is a 409: the error, plus the current envelope after a lost
// compare-and-swap (never after a lost create race).
type ConflictBody struct {
	httperr.Body
	Board *Envelope `json:"board,omitempty"`
}

var (
	errTooLarge   = errors.New("board: ciphertext too large")
	errBadRequest = errors.New("board: invalid request body")
)

var strictB64 = base64.RawURLEncoding.Strict()

// parsePut decodes and checks a PUT body. Unknown fields are ignored. A
// ciphertext over MaxCt is errTooLarge (413); every other refusal is
// errBadRequest (400). The server never looks inside ct.
func parsePut(body []byte) (PutRequest, Record, error) {
	var req PutRequest
	if err := json.Unmarshal(body, &req); err != nil {
		return PutRequest{}, Record{}, errBadRequest
	}
	e := req.Envelope
	if e == nil || e.V != 1 || e.Ver < 1 || e.Ver > MaxVer || req.BaseVer < 0 || req.BaseVer > MaxVer {
		return PutRequest{}, Record{}, errBadRequest
	}
	if len(e.Ct) > strictB64.EncodedLen(MaxCt) {
		return PutRequest{}, Record{}, errTooLarge
	}
	nonce := make([]byte, NonceLen)
	if len(e.N) != strictB64.EncodedLen(NonceLen) {
		return PutRequest{}, Record{}, errBadRequest
	}
	if n, err := strictB64.Decode(nonce, []byte(e.N)); err != nil || n != NonceLen {
		return PutRequest{}, Record{}, errBadRequest
	}
	ct, err := strictB64.DecodeString(e.Ct)
	if err != nil || len(ct) < MinCt {
		return PutRequest{}, Record{}, errBadRequest
	}
	if len(ct) > MaxCt {
		return PutRequest{}, Record{}, errTooLarge
	}
	return req, Record{Ver: e.Ver, Nonce: nonce, Ct: ct}, nil
}

// jsonContentType reports whether the request declares application/json
// (parameters allowed). PUT only: GET and DELETE ignore the type.
func jsonContentType(r *http.Request) bool {
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return err == nil && mt == "application/json"
}

func unsupportedMedia(w http.ResponseWriter) {
	httperr.Write(w, http.StatusUnsupportedMediaType, httperr.CodeUnsupportedMediaType, httperr.MsgUnsupportedMediaType)
}

// refuseParse answers a parsePut failure.
func refuseParse(w http.ResponseWriter, err error) {
	if errors.Is(err, errTooLarge) {
		httperr.TooLarge(w)
		return
	}
	invalid(w)
}

// put answers PUT /board: an update when the board exists, else a create.
func (h *Handler) put(w http.ResponseWriter, r *http.Request) {
	a, _, found, ok := h.authenticate(w, r, http.MethodPut)
	if !ok {
		return
	}
	noStore(w)
	if found {
		h.update(w, r, a)
		return
	}
	h.create(w, r, a)
}

// parseBody runs the parser and turns a panic in it into a refusal: the body
// is attacker bytes and a decoder bug must never take a request, let alone a
// transfer slot, down with it. The log carries the panic's type, never its
// value or the body: a parser's panic text can quote the bytes it choked on.
func (h *Handler) parseBody(body []byte) (req PutRequest, rec Record, err error) {
	defer func() {
		if v := recover(); v != nil {
			h.log.Error().Str("panic_type", fmt.Sprintf("%T", v)).Msg("request body parser panicked")
			req, rec, err = PutRequest{}, Record{}, errBadRequest
		}
	}()
	return h.parse(body)
}

// servePut receives a PUT body and hands it parsed to handle. While the body
// is arriving the request holds an upload slot and no transfer slot, so a slow
// uploader cannot starve other boards' transfers; the upload slot is given back
// the moment the body is in (or fails), and only then is a transfer slot taken
// and held until handle returns. Every slot is released by a defer.
func (h *Handler) servePut(w http.ResponseWriter, r *http.Request, a Auth, handle func(PutRequest, Record)) {
	if !jsonContentType(r) {
		unsupportedMedia(w)
		return
	}
	ip := h.clientIP(r)
	uploadDone, got := h.uploads.Acquire(ip)
	if !got {
		busy(w)
		return
	}
	defer uploadDone()
	body, ok := h.readBody(w, r, a, MaxPutBody)
	uploadDone() // idempotent: the upload is over, whatever happened
	if !ok {
		return
	}
	release, got := h.gate.Acquire(ip)
	if !got {
		busy(w) // the body that arrived is dropped
		return
	}
	defer release()
	req, rec, err := h.parseBody(body)
	if err != nil {
		refuseParse(w, err)
		return
	}
	handle(req, rec)
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request, a Auth) {
	if retry, over := h.committed.Over(a.ID); over {
		rateLimited(w, retry)
		return
	}
	h.servePut(w, r, a, func(req PutRequest, rec Record) { h.applyUpdate(w, r, a, req, rec) })
}

func (h *Handler) applyUpdate(w http.ResponseWriter, r *http.Request, a Auth, req PutRequest, rec Record) {
	if rec.Ver > req.BaseVer {
		won, err := h.d.Store.Update(r.Context(), a.ID, req.BaseVer, rec, dayOf(h.d.Now()))
		if err != nil {
			h.fault(w, "update", err)
			return
		}
		if won {
			h.committed.Charge(a.ID, int64(len(rec.Ct)))
			httperr.WriteJSON(w, http.StatusOK, PutResponse{Ver: rec.Ver})
			return
		}
	}
	// A lost race, or a version that does not increase: the signature holds,
	// so the caller gets the current board to merge against.
	cur, err := h.d.Store.Read(r.Context(), a.ID)
	if errors.Is(err, ErrNotFound) {
		httperr.NotFound(w)
		return
	}
	if err != nil {
		h.fault(w, "read", err)
		return
	}
	env := envelope(cur)
	httperr.WriteJSON(w, http.StatusConflict, ConflictBody{
		Body:  httperr.Body{Code: httperr.CodeConflict, Message: httperr.MsgConflict},
		Board: &env,
	})
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request, a Auth) {
	if retry, ok := h.creates.Allow(h.clientIP(r), 1); !ok {
		rateLimited(w, retry)
		return
	}
	n, err := h.d.Store.Count(r.Context())
	if err != nil {
		h.fault(w, "count", err)
		return
	}
	if n >= h.d.MaxBoards {
		httperr.Write(w, http.StatusInsufficientStorage, httperr.CodeFull, httperr.MsgFull)
		return
	}
	if a.Key == nil {
		invalid(w)
		return
	}
	if !a.Verify(http.MethodPut, a.Key) {
		unauthorized(w)
		return
	}
	h.servePut(w, r, a, func(req PutRequest, rec Record) { h.applyCreate(w, r, a, req, rec) })
}

func (h *Handler) applyCreate(w http.ResponseWriter, r *http.Request, a Auth, req PutRequest, rec Record) {
	if req.BaseVer != 0 {
		invalid(w)
		return
	}
	if !h.spendProof(w, r, req.Altcha) {
		return
	}
	err := h.d.Store.Create(r.Context(), NewRecord{ID: a.ID, PublicKey: a.Key, Record: rec, Day: dayOf(h.d.Now())}, h.d.MaxBoards)
	switch {
	case errors.Is(err, ErrExists):
		// A lost create race: the caller's key is unproven here, so no board.
		httperr.Write(w, http.StatusConflict, httperr.CodeConflict, httperr.MsgConflict)
	case errors.Is(err, ErrFull):
		httperr.Write(w, http.StatusInsufficientStorage, httperr.CodeFull, httperr.MsgFull)
	case err != nil:
		h.fault(w, "create", err)
	default:
		h.committed.Charge(a.ID, int64(len(rec.Ct)))
		httperr.WriteJSON(w, http.StatusCreated, PutResponse{Ver: rec.Ver})
	}
}

// spendProof verifies and spends the ALTCHA payload. A refused or spent proof
// is 400 altcha; a full or failing proof store is 503, never 400 altcha.
func (h *Handler) spendProof(w http.ResponseWriter, r *http.Request, payload string) bool {
	if payload == "" {
		httperr.Write(w, http.StatusBadRequest, httperr.CodeAltcha, httperr.MsgAltcha)
		return false
	}
	err := h.d.Altcha.Verify(r.Context(), payload)
	switch {
	case err == nil:
		return true
	case errors.Is(err, altcha.ErrInvalid), errors.Is(err, altcha.ErrReplayed):
		httperr.Write(w, http.StatusBadRequest, httperr.CodeAltcha, httperr.MsgAltcha)
	default:
		h.unavailable(w, "altcha", err, 60, httperr.MsgUnavailable)
	}
	return false
}
