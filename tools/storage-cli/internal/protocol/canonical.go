package protocol

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

// The web app signs the text that stableStringify in src/p2p/p2pEnvelope.ts
// makes of an envelope. This file reproduces that text byte for byte: strings
// and numbers as JSON.stringify writes them, null values included, and keys in
// the order of Intl.Collator('en').

// TrimSpace removes the same characters as String.prototype.trim in JavaScript.
// strings.TrimSpace differs: it removes U+0085 and keeps U+FEFF.
func TrimSpace(value string) string {
	return strings.TrimFunc(value, func(r rune) bool {
		return r == '\uFEFF' || (unicode.IsSpace(r) && r != '\u0085')
	})
}

// canonicalEnvelope returns the signed text of a JSON envelope. It works on the
// JSON itself, because decoding into ShareEnvelope would lose fields this
// version does not know and unpaired surrogates in names.
func canonicalEnvelope(data []byte) (string, error) {
	if !json.Valid(data) || !utf8.Valid(data) {
		return "", fmt.Errorf("invalid envelope JSON")
	}
	c := canonicalizer{data: data}
	c.skipSpace()
	if c.data[c.pos] != '{' {
		return "", fmt.Errorf("envelope is not an object")
	}
	return c.object(`"signature"`)
}

// canonicalizer walks JSON that json.Valid has accepted.
type canonicalizer struct {
	data []byte
	pos  int
}

func (c *canonicalizer) skipSpace() {
	for c.pos < len(c.data) && strings.IndexByte(" \t\r\n", c.data[c.pos]) >= 0 {
		c.pos++
	}
}

func (c *canonicalizer) value() (string, error) {
	c.skipSpace()
	switch c.data[c.pos] {
	case '{':
		return c.object("")
	case '[':
		return c.array()
	case '"':
		return c.string(), nil
	}
	start := c.pos
	for c.pos < len(c.data) && strings.IndexByte(" \t\r\n,]}", c.data[c.pos]) < 0 {
		c.pos++
	}
	token := string(c.data[start:c.pos])
	if token == "null" || token == "true" || token == "false" {
		return token, nil
	}
	return canonicalNumber(token)
}

func (c *canonicalizer) array() (string, error) {
	var items []string
	c.pos++
	for c.skipSpace(); c.data[c.pos] != ']'; c.skipSpace() {
		if c.data[c.pos] == ',' {
			c.pos++
		}
		item, err := c.value()
		if err != nil {
			return "", err
		}
		items = append(items, item)
	}
	c.pos++
	return "[" + strings.Join(items, ",") + "]", nil
}

// object leaves out the member with the quoted key omit.
func (c *canonicalizer) object(omit string) (string, error) {
	members := map[string]string{}
	var keys []string
	c.pos++
	for c.skipSpace(); c.data[c.pos] != '}'; c.skipSpace() {
		if c.data[c.pos] == ',' {
			c.pos++
			c.skipSpace()
		}
		key := c.string()
		c.skipSpace()
		c.pos++ // colon
		item, err := c.value()
		if err != nil {
			return "", err
		}
		// JavaScript keeps the last of two equal keys, but encoding/json merges
		// their objects, so the signature would not cover what is used.
		if _, exists := members[key]; exists {
			return "", fmt.Errorf("duplicate key %s", key)
		}
		members[key] = item
		if key != omit {
			keys = append(keys, key)
		}
	}
	c.pos++
	sort.SliceStable(keys, func(i, j int) bool { return collatesBefore(keys[i], keys[j]) })
	for i, key := range keys {
		keys[i] = key + ":" + members[key]
	}
	return "{" + strings.Join(keys, ",") + "}", nil
}

// string reads a JSON string and quotes it like JSON.stringify, which escapes
// quotes, backslashes, control characters and unpaired surrogates only.
// strconv.Quote is no replacement: it also escapes U+3000 and other spaces.
func (c *canonicalizer) string() string {
	var out strings.Builder
	out.WriteByte('"')
	c.pos++
	for c.data[c.pos] != '"' {
		r, size := utf8.DecodeRune(c.data[c.pos:])
		c.pos += size
		if r == '\\' {
			r = c.escape()
		}
		switch {
		case r == '"' || r == '\\':
			out.WriteByte('\\')
			out.WriteRune(r)
		case r < 0x20 && strings.ContainsRune("\b\t\n\f\r", r):
			out.WriteByte('\\')
			out.WriteByte("btn-fr"[r-'\b'])
		case r < 0x20 || utf16.IsSurrogate(r):
			fmt.Fprintf(&out, `\u%04x`, r)
		default:
			out.WriteRune(r)
		}
	}
	c.pos++
	out.WriteByte('"')
	return out.String()
}

// escape reads an escape sequence after its backslash. An unpaired surrogate is
// returned as it is.
func (c *canonicalizer) escape() rune {
	kind := c.data[c.pos]
	c.pos++
	if kind != 'u' {
		if index := strings.IndexByte("btnfr", kind); index >= 0 {
			return rune("\b\t\n\f\r"[index])
		}
		return rune(kind)
	}
	r := c.hexUnit(c.pos)
	c.pos += 4
	if utf16.IsSurrogate(r) && c.data[c.pos] == '\\' && c.data[c.pos+1] == 'u' {
		if pair := utf16.DecodeRune(r, c.hexUnit(c.pos+2)); pair != unicode.ReplacementChar {
			c.pos += 6
			return pair
		}
	}
	return r
}

func (c *canonicalizer) hexUnit(pos int) rune {
	unit, _ := strconv.ParseUint(string(c.data[pos:pos+4]), 16, 16)
	return rune(unit)
}

// canonicalNumber writes a number like Number.prototype.toString.
func canonicalNumber(token string) (string, error) {
	number, err := strconv.ParseFloat(token, 64)
	if err != nil {
		return "", fmt.Errorf("invalid number %s", token)
	}
	if number == 0 {
		return "0", nil // also for -0
	}
	if abs := math.Abs(number); abs >= 1e-6 && abs < 1e21 {
		return strconv.FormatFloat(number, 'f', -1, 64), nil
	}
	text := strconv.FormatFloat(number, 'e', -1, 64)
	return strings.Replace(text, "e-0", "e-", 1), nil // 1e-07 is 1e-7 in JavaScript
}

// Characters in the primary order of the English collation. Letters follow.
const collationOrder = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789"

// collatesBefore orders quoted keys like Intl.Collator('en').compare. It is
// exact for printable ASCII, which covers all field names. Letters compare
// without case first, so sharedRoomId comes before shareEnabled.
func collatesBefore(left, right string) bool {
	a, b := collationKey(left), collationKey(right)
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] != b[i] {
			return a[i] < b[i]
		}
	}
	if len(a) != len(b) {
		return len(a) < len(b)
	}
	return left > right // equal except for case: lower case comes first
}

func collationKey(quoted string) []int {
	var name string
	_ = json.Unmarshal([]byte(quoted), &name)
	key := make([]int, 0, len(name))
	for _, r := range name {
		if index := strings.IndexRune(collationOrder, r); index >= 0 {
			key = append(key, index)
		} else if r == ' ' {
			key = append(key, -1)
		} else {
			key = append(key, len(collationOrder)+int(unicode.ToLower(r)))
		}
	}
	return key
}
