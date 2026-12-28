package protocol

import (
	"crypto/ecdh"
	"crypto/mlkem"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

// hybridVector is one handover. The file has one made by
// the web app and one made by this package; tests/accessHybrid.test.ts opens
// the same two. The private keys are not in the file: they are the SHA-256
// (P-256) and SHA-512 (ML-KEM seed) of the public dummy text in Requester.
type hybridVector struct {
	Source       string             `json:"source"`
	Requester    string             `json:"requester"`
	PublicKey    string             `json:"publicKey"`
	KemPublicKey string             `json:"kemPublicKey"`
	Context      HybridGrantContext `json:"context"`
	Grant        HybridAccessGrant  `json:"grant"`
	FolderKey    string             `json:"folderKey"`
}

func (v hybridVector) requestKey(t *testing.T) HybridAccessRequestKey {
	t.Helper()
	scalar := sha256.Sum256([]byte(v.Requester))
	private, err := ecdh.P256().NewPrivateKey(scalar[:])
	if err != nil {
		t.Fatal(err)
	}
	seed := sha512.Sum512([]byte(v.Requester))
	kem, err := mlkem.NewDecapsulationKey768(seed[:])
	if err != nil {
		t.Fatal(err)
	}
	return newHybridAccessRequestKey(private, kem)
}

func TestHybridVectorsFromWebAndCLI(t *testing.T) {
	raw, err := os.ReadFile("testdata/folder-access-v2.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors []hybridVector
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors) != 2 {
		t.Fatalf("got %d vectors", len(vectors))
	}
	for _, vector := range vectors {
		key := vector.requestKey(t)
		vector.Context.FolderKeyHash = FolderKeyHash(vector.Context.FolderID, vector.FolderKey)
		if key.PublicKey != vector.PublicKey || key.KemPublicKey != vector.KemPublicKey || key.RequestID() != vector.Context.RequestID {
			t.Fatalf("%s: public keys or request id differ", vector.Source)
		}
		got, err := DecryptFolderKeyHybrid(vector.Grant, key, vector.Context)
		if err != nil || got != vector.FolderKey {
			t.Fatalf("%s: got %q, %v", vector.Source, got, err)
		}
	}
}

func TestHybridGrantRejectsChanges(t *testing.T) {
	key, err := CreateHybridAccessRequestKey()
	if err != nil {
		t.Fatal(err)
	}
	context := HybridGrantContext{RoomID: "r", FolderID: "f", FolderKeyHash: "h", RequestID: key.RequestID(), RequesterNodeID: "a", ApproverNodeID: "b"}
	grant, err := EncryptFolderKeyHybrid("dummy-folder-key", key.PublicKey, key.KemPublicKey, context)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := DecryptFolderKeyHybrid(grant, key, context); err != nil || got != "dummy-folder-key" {
		t.Fatalf("got %q, %v", got, err)
	}
	for i := range reflect.TypeFor[HybridGrantContext]().NumField() {
		changed := context
		field := reflect.ValueOf(&changed).Elem().Field(i)
		field.SetString(field.String() + "x")
		if _, err := DecryptFolderKeyHybrid(grant, key, changed); err == nil {
			t.Fatalf("a changed context field %d was accepted", i)
		}
	}
	for i := range reflect.TypeFor[HybridAccessGrant]().NumField() {
		for _, change := range []func(string) string{
			func(s string) string { return map[bool]string{true: "B", false: "A"}[s[0] == 'A'] + s[1:] },
			func(s string) string { return s[4:] },
			func(string) string { return "" },
		} {
			changed := grant
			field := reflect.ValueOf(&changed).Elem().Field(i)
			field.SetString(change(field.String()))
			if _, err := DecryptFolderKeyHybrid(changed, key, context); err == nil {
				t.Fatalf("a changed grant field %d was accepted", i)
			}
		}
	}
	other, err := CreateHybridAccessRequestKey()
	if err != nil {
		t.Fatal(err)
	}
	for _, mixed := range []HybridAccessRequestKey{{private: other.private, kem: key.kem}, {private: key.private, kem: other.kem}} {
		if _, err := DecryptFolderKeyHybrid(grant, mixed, context); err == nil {
			t.Fatal("one of the two private keys was enough")
		}
	}
}
