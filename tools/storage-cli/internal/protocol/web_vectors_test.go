package protocol

import (
	"crypto/sha256"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// The files in testdata are read by tests/cliVectors.test.ts as well, so that
// each side checks what the other one makes.

func readVectors(t *testing.T, name string, target any) {
	t.Helper()
	raw, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, target); err != nil {
		t.Fatal(err)
	}
}

type envelopeVectors struct {
	Signer    string `json:"signer"`
	Envelopes []struct {
		Name     string          `json:"name"`
		CLI      bool            `json:"cli"` // ShareEnvelope can hold all of it
		Envelope json.RawMessage `json:"envelope"`
	} `json:"envelopes"`
}

func TestShareEnvelopeVectors(t *testing.T) {
	var vectors envelopeVectors
	readVectors(t, "share-envelopes.json", &vectors)
	seed := sha256.Sum256([]byte(vectors.Signer))
	identity, err := NewDidIdentityFromSeed(seed[:])
	if err != nil {
		t.Fatal(err)
	}
	if len(vectors.Envelopes) == 0 {
		t.Fatal("no vectors")
	}
	for _, vector := range vectors.Envelopes {
		t.Run(vector.Name, func(t *testing.T) {
			envelope, verified, ok := ParseSignedEnvelope(vector.Envelope)
			if !ok || !verified {
				t.Fatalf("the web app's signature was rejected (parsed %v)", ok)
			}
			if vector.CLI {
				signed, err := SignEnvelope(envelope, identity)
				if err != nil {
					t.Fatal(err)
				}
				if signed.Signature != envelope.Signature {
					t.Fatal("the CLI signs a different text than the web app")
				}
			}
			tampered := strings.Replace(string(vector.Envelope), "dummy-room", "other-room", 1)
			if _, verified, _ := ParseSignedEnvelope([]byte(tampered)); verified {
				t.Fatal("a changed envelope was accepted")
			}
		})
	}
}

func TestParseSignedEnvelopeCoversEveryField(t *testing.T) {
	identity, err := GenerateDidIdentity()
	if err != nil {
		t.Fatal(err)
	}
	signed, err := SignEnvelope(ShareEnvelope{Type: "folder-change", From: identity.Did, RoomID: "r", SentAt: "t", FolderName: "a\u3000b"}, identity)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(signed)
	if err != nil {
		t.Fatal(err)
	}
	if _, verified, _ := ParseSignedEnvelope(raw); !verified {
		t.Fatal("a valid envelope was rejected")
	}
	for name, member := range map[string]string{
		"unknown field": `"extra":1`,
		"null field":    `"cid":null`,
		"case variant":  `"CID":"other"`,
		"duplicate":     `"folderName":"other"`,
	} {
		if _, verified, _ := ParseSignedEnvelope([]byte("{" + member + "," + string(raw[1:]))); verified {
			t.Errorf("%s: a changed envelope was accepted", name)
		}
	}
	// The name with a normal space is a different name.
	if _, verified, _ := ParseSignedEnvelope([]byte(strings.Replace(string(raw), "\u3000", " ", 1))); verified {
		t.Error("spaces are interchangeable")
	}
	for _, broken := range []string{"", "[]", "null", `"x"`, "{", `{"type":"\ud800`, string(raw) + "x"} {
		if _, verified, _ := ParseSignedEnvelope([]byte(broken)); verified {
			t.Errorf("accepted %q", broken)
		}
	}
}

type payloadVector struct {
	Source     string           `json:"source"`
	Passphrase string           `json:"passphrase"`
	Value      any              `json:"value"`
	Payload    EncryptedPayload `json:"payload"`
}

func TestEncryptedPayloadVectors(t *testing.T) {
	var vectors []payloadVector
	readVectors(t, "encrypted-payloads.json", &vectors)
	var sources []string
	for _, vector := range vectors {
		sources = append(sources, vector.Source+" "+vector.Payload.KDF)
		got, err := DecryptJSON[any](vector.Payload, vector.Passphrase)
		if err != nil {
			t.Fatalf("%s: %v", vector.Source, err)
		}
		left, _ := json.Marshal(got)
		right, _ := json.Marshal(vector.Value)
		if string(left) != string(right) {
			t.Fatalf("%s: got %s, want %s", vector.Source, left, right)
		}
		if _, err := DecryptJSON[any](vector.Payload, "other"); err == nil {
			t.Fatalf("%s: opened with another key", vector.Source)
		}
	}
	if got := strings.Join(sources, ", "); got != "web HKDF-SHA256, cli PBKDF2-SHA256" {
		t.Fatalf("vectors: %s", got)
	}
}

func TestEncryptedPayloadIterations(t *testing.T) {
	valid := EncryptedPayload{Version: 1, Algorithm: "AES-GCM", Salt: "AAAAAAAAAAAAAAAAAAAAAA==", IV: "AAAAAAAAAAAAAAAA", CipherText: "AAAA"}
	for _, test := range []struct {
		kdf        string
		iterations int
		ok         bool
	}{
		{"HKDF-SHA256", 0, true}, {"HKDF-SHA256", 210000, false},
		{"PBKDF2-SHA256", 210000, true}, {"PBKDF2-SHA256", 0, false}, {"PBKDF2-SHA256", 1000001, false},
		{"", 0, false},
	} {
		payload := valid
		payload.KDF, payload.Iterations = test.kdf, test.iterations
		if err := payload.Validate(); (err == nil) != test.ok {
			t.Errorf("%s with %d iterations: %v", test.kdf, test.iterations, err)
		}
	}
}

func TestTrimSpaceMatchesJavaScript(t *testing.T) {
	const spaces = "\t\n\v\f\r \u00a0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
	if got := TrimSpace(spaces + "a\u3000b" + spaces); got != "a\u3000b" {
		t.Errorf("got %q", got)
	}
	for _, kept := range []string{"\u0085", "\u200b", "\u180e"} {
		if TrimSpace(kept) != kept {
			t.Errorf("%q was removed", kept)
		}
	}
}
