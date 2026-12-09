package boardtest

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"os"
	"strings"
	"testing"

	"github.com/goccy/go-json"
)

// The vector, once. vectors.json (the client's copy) is checked against these.
const (
	secretHex    = "000102030405060708090a0b0c0d0e0f"
	boardID      = "F0E48QNTG6MN1BRCVDQRVQX86M"
	derivIDHex   = "781c445eba81a950af0cdb6f8ddfa835"
	signSeedHex  = "a3d1573b8967af285d5f3b852bb4287b442db09e0bb69ee837351fdc1e04183e"
	pubHex       = "0b0f12c259b43275493d6a535dd348fa06e1f6227f36d35241a235587d2565d4"
	dekHex       = "eaa31d2bd57bc4f93995c0e1a631f96867b106948acd3fb4efb2c8dae7a544b5"
	dHex         = "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
	messageHex   = "7072756e652f76312f72657100505554004630453438514e5447364d4e314252435644515256515838364d00313739363730303030300044136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
	sigHex       = "b75409e91e0303d31081a9d4f14fc1222a3fd73bf31b1d0496727d8e579de21fee2cb53a0ad9f69a7f42dd9527885b8150365d1fc9003cc81c57a565315c790d"
	vectorsPath  = "../../src/sync/crypto/vectors.json"
	vectorMethod = "PUT"
	vectorT      = 1796700000
	vectorBody   = "7b7d"
)

func unhex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func kitSecret(t *testing.T) []byte { return unhex(t, secretHex) }

func TestDerivationVector(t *testing.T) {
	k := DeriveKeys(kitSecret(t))
	if hex.EncodeToString(k.ID[:]) != derivIDHex {
		t.Errorf("id bytes = %x", k.ID)
	}
	if k.ID.String() != boardID {
		t.Errorf("id = %s", k.ID.String())
	}
	if hex.EncodeToString(k.Seed[:]) != signSeedHex {
		t.Errorf("seed = %x", k.Seed)
	}
	if hex.EncodeToString(k.Pub) != pubHex {
		t.Errorf("pub = %x", k.Pub)
	}
	if hex.EncodeToString(k.DEK[:]) != dekHex {
		t.Errorf("dek = %x", k.DEK)
	}
}

func TestSignatureVector(t *testing.T) {
	k := DeriveKeys(kitSecret(t))
	body := []byte("{}")
	if hex.EncodeToString(body) != "7b7d" {
		t.Fatal("body")
	}
	d := sha256.Sum256(body)
	if hex.EncodeToString(d[:]) != dHex {
		t.Errorf("d = %x", d)
	}
	if got := base64.RawURLEncoding.EncodeToString(d[:]); got != "RBNvo1WzZ4oRRq0W9-hknpT7T8If536DEMBg9hyq_4o" {
		t.Errorf("d b64 = %s", got)
	}
	msg := Message("PUT", k.ID, 1796700000, d)
	if hex.EncodeToString(msg) != messageHex {
		t.Fatalf("message = %x", msg)
	}
	if got := base64.RawURLEncoding.EncodeToString(k.Pub); got != "Cw8Swlm0MnVJPWpTXdNI-gbh9iJ_NtNSQaI1WH0lZdQ" {
		t.Errorf("pub b64 = %s", got)
	}
	sig := unhex(t, sigHex)
	if got := base64.RawURLEncoding.EncodeToString(sig); got != "t1QJ6R4DA9MQganU8U_BIio_1zvzGx0ElnJ9jled4h_uLLU6Ctn2mn9C3ZUniFuBUDZdH8kAPMgcV6VlMVx5DQ" {
		t.Errorf("sig b64 = %s", got)
	}
	if !ed25519.Verify(k.Pub, msg, sig) {
		t.Error("recorded signature does not verify")
	}
	bent := append([]byte(nil), msg...)
	bent[len(bent)-1] ^= 1
	if ed25519.Verify(k.Pub, bent, sig) {
		t.Error("signature verifies over a changed message")
	}
}

func TestAuthHeaderShape(t *testing.T) {
	k := DeriveKeys(kitSecret(t))
	plain := AuthHeader(k, "PUT", 1796700000, []byte("{}"), false)
	const prefix = "Prune-Sig id=F0E48QNTG6MN1BRCVDQRVQX86M, t=1796700000, d=RBNvo1WzZ4oRRq0W9-hknpT7T8If536DEMBg9hyq_4o, sig="
	if !strings.HasPrefix(plain, prefix) || strings.Contains(plain, "k=") {
		t.Fatalf("plain header = %s", plain)
	}
	if got := strings.TrimPrefix(plain, prefix); got != "t1QJ6R4DA9MQganU8U_BIio_1zvzGx0ElnJ9jled4h_uLLU6Ctn2mn9C3ZUniFuBUDZdH8kAPMgcV6VlMVx5DQ" {
		t.Errorf("sig = %s", got)
	}
	withKey := AuthHeader(k, "PUT", 1796700000, []byte("{}"), true)
	if !strings.HasPrefix(withKey, "Prune-Sig id=F0E48QNTG6MN1BRCVDQRVQX86M, t=1796700000, d=") ||
		!strings.HasSuffix(withKey, ", k=Cw8Swlm0MnVJPWpTXdNI-gbh9iJ_NtNSQaI1WH0lZdQ") {
		t.Errorf("keyed header = %s", withKey)
	}
}

type clientVectors struct {
	Signature struct {
		SeedHex      string `json:"seedHex"`
		BoardID      string `json:"boardId"`
		Method       string `json:"method"`
		T            int64  `json:"t"`
		BodyHex      string `json:"bodyHex"`
		DHex         string `json:"dHex"`
		MessageHex   string `json:"messageHex"`
		PublicKeyHex string `json:"publicKeyHex"`
		SignatureHex string `json:"signatureHex"`
	} `json:"signature"`
	Derivation struct {
		SecretHex    string `json:"secretHex"`
		BoardID      string `json:"boardId"`
		SignSeedHex  string `json:"signSeedHex"`
		PublicKeyHex string `json:"publicKeyHex"`
		DekHex       string `json:"dekHex"`
	} `json:"derivation"`
}

// The client's copy of the vectors must equal this package's, field by field.
// An unreadable file fails the test; it never skips.
func TestVectorsMatchTheClientCopy(t *testing.T) {
	raw, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatalf("the client vectors must be readable from the repository: %v", err)
	}
	var v clientVectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	s, d := v.Signature, v.Derivation
	for name, p := range map[string][2]string{
		"signature.seedHex":       {s.SeedHex, signSeedHex},
		"signature.boardId":       {s.BoardID, boardID},
		"signature.method":        {s.Method, vectorMethod},
		"signature.bodyHex":       {s.BodyHex, vectorBody},
		"signature.dHex":          {s.DHex, dHex},
		"signature.messageHex":    {s.MessageHex, messageHex},
		"signature.publicKeyHex":  {s.PublicKeyHex, pubHex},
		"signature.signatureHex":  {s.SignatureHex, sigHex},
		"derivation.secretHex":    {d.SecretHex, secretHex},
		"derivation.boardId":      {d.BoardID, boardID},
		"derivation.signSeedHex":  {d.SignSeedHex, signSeedHex},
		"derivation.publicKeyHex": {d.PublicKeyHex, pubHex},
		"derivation.dekHex":       {d.DekHex, dekHex},
	} {
		if p[0] != p[1] {
			t.Errorf("%s: client has %q, Go has %q", name, p[0], p[1])
		}
	}
	if s.T != vectorT {
		t.Errorf("signature.t: client has %d, Go has %d", s.T, vectorT)
	}
}
