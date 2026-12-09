// Package board holds the types of the signed board store: the id codec,
// the stored records and the Store interface storage satisfies.
package board

// ID is a board's lookup id: 16 bytes derived from the recovery key.
type ID [16]byte

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

// String is the 26-character upper-case Crockford form the client uses
// (MSB first, the two pad bits of the last character are zero).
func (id ID) String() string {
	var out [26]byte
	var acc uint
	var bits int
	n := 0
	for _, b := range id {
		acc = acc<<8 | uint(b)
		bits += 8
		for bits >= 5 {
			out[n] = alphabet[(acc>>uint(bits-5))&31]
			n++
			bits -= 5
		}
	}
	if bits > 0 {
		out[n] = alphabet[(acc<<uint(5-bits))&31]
	}
	return string(out[:])
}

// ParseID is strict: exactly 26 characters of the alphabet, upper case, the
// last character's two low bits zero. It never normalises I, L, O, U or case.
func ParseID(s string) (ID, bool) {
	var id ID
	if len(s) != 26 {
		return id, false
	}
	var acc uint
	var bits, n int
	for i := 0; i < len(s); i++ {
		v := decode(s[i])
		if v < 0 {
			return ID{}, false
		}
		if i == 25 && v&3 != 0 {
			return ID{}, false
		}
		acc = acc<<5 | uint(v)
		bits += 5
		if bits >= 8 && n < 16 {
			id[n] = byte((acc >> uint(bits-8)) & 0xff)
			n++
			bits -= 8
		}
	}
	return id, n == 16
}

func decode(c byte) int {
	for i := 0; i < len(alphabet); i++ {
		if alphabet[i] == c {
			return i
		}
	}
	return -1
}
