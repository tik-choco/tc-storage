package app

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"tc-storage-cli/internal/domain"
	"tc-storage-cli/internal/protocol"
)

// ownerClient plays the owner of a shared folder: answer returns the grants for
// one request, which are signed as the owner.
type ownerClient struct {
	*syncTestClient
	t        *testing.T
	identity protocol.DidIdentity
	answer   func(request protocol.ShareEnvelope) []protocol.ShareEnvelope
}

func (c *ownerClient) SendMessage(ctx context.Context, target string, data []byte, method int) error {
	request, ok := protocol.ParseEnvelopeBytes(data)
	if !ok || !protocol.VerifyEnvelope(request) {
		c.t.Error("the CLI sent an invalid envelope")
		return nil
	}
	for _, grant := range c.answer(request) {
		signed, err := protocol.SignEnvelope(grant, c.identity)
		if err != nil {
			c.t.Error(err)
			return nil
		}
		raw, _ := json.Marshal(signed)
		c.callback(0, c.identity.Did, raw)
	}
	return c.syncTestClient.SendMessage(ctx, target, data, method)
}

const accessTestKey = "dummy-folder-key"

func grantFor(t *testing.T, request protocol.ShareEnvelope, owner string) protocol.ShareEnvelope {
	t.Helper()
	grant := protocol.ShareEnvelope{
		Type: "folder-access-grant", From: owner, RoomID: request.RoomID, SentAt: "now",
		FolderID: request.FolderID, TargetNodeID: request.From, RequestID: request.RequestID,
	}
	if request.Type == "folder-access-request-v2" {
		sealed, err := protocol.EncryptFolderKeyHybrid(accessTestKey, request.AccessPublicKey, request.AccessKemPublicKey, protocol.HybridGrantContext{
			RoomID: request.RoomID, FolderID: request.FolderID, FolderKeyHash: request.FolderKeyHash,
			RequestID: request.RequestID, RequesterNodeID: request.From, ApproverNodeID: owner,
		})
		if err != nil {
			t.Fatal(err)
		}
		grant.Type = "folder-access-grant-v2"
		grant.AccessVersion, grant.AccessSuite = protocol.AccessGrantVersion, protocol.AccessGrantSuite
		grant.AccessGrantPublicKey, grant.AccessGrantKemCipherText = sealed.PublicKey, sealed.KemCipherText
		grant.AccessGrantIv, grant.AccessGrantCipherText = sealed.Iv, sealed.CipherText
		return grant
	}
	raw, err := base64.RawURLEncoding.DecodeString(request.AccessPublicKey)
	if err != nil {
		t.Fatal(err)
	}
	public, err := ecdh.P256().NewPublicKey(raw)
	if err != nil {
		t.Fatal(err)
	}
	private, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	secret, err := private.ECDH(public)
	if err != nil {
		t.Fatal(err)
	}
	block, err := aes.NewCipher(secret)
	if err != nil {
		t.Fatal(err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	iv := make([]byte, 12)
	_, _ = rand.Read(iv)
	grant.AccessGrantPublicKey = base64.RawURLEncoding.EncodeToString(private.PublicKey().Bytes())
	grant.AccessGrantIv = base64.StdEncoding.EncodeToString(iv)
	grant.AccessGrantCipherText = base64.StdEncoding.EncodeToString(aead.Seal(nil, iv, []byte(`{"key":"`+accessTestKey+`"}`), nil))
	return grant
}

type accessFixture struct {
	t               *testing.T
	root            string
	owner, identity protocol.DidIdentity
}

func newAccessFixture(t *testing.T) accessFixture {
	t.Helper()
	owner, err := protocol.GenerateDidIdentity()
	if err != nil {
		t.Fatal(err)
	}
	identity, err := protocol.GenerateDidIdentity()
	if err != nil {
		t.Fatal(err)
	}
	return accessFixture{t: t, root: t.TempDir(), owner: owner, identity: identity}
}

// request starts a new CLI process on the same data and asks for the folder key.
func (f accessFixture) request(answer func(request protocol.ShareEnvelope) []protocol.ShareEnvelope) (key string, sent []string, err error) {
	f.t.Helper()
	client := &ownerClient{syncTestClient: newSyncTestClient(filepath.Join(f.root, "store")), t: f.t, identity: f.owner, answer: answer}
	rt, err := NewRuntime(Config{SandboxRoot: filepath.Join(f.root, "sandbox"), StatePath: filepath.Join(f.root, "state.json"), RoomID: "room-1", Mist: client, Identity: f.identity})
	if err != nil {
		f.t.Fatal(err)
	}
	envelopes, unsubscribe := rt.subscribeEnvelopes()
	defer unsubscribe()
	p256Key, err := protocol.CreateAccessRequestKey()
	if err != nil {
		f.t.Fatal(err)
	}
	hybridKey, err := protocol.CreateHybridAccessRequestKey()
	if err != nil {
		f.t.Fatal(err)
	}
	share := protocol.PendingShare{Type: "folder-share", RoomID: "room-1", FolderID: "folder-1", OwnerNodeID: f.owner.Did, FolderKeyHash: protocol.FolderKeyHash("folder-1", accessTestKey)}
	request := protocol.ShareEnvelope{
		Type: "folder-access-request", From: f.identity.Did, RoomID: "room-1", SentAt: "now", FolderID: "folder-1", FolderKeyHash: share.FolderKeyHash,
		TargetNodeID: f.owner.Did, RequestID: hybridKey.RequestID(), AccessPublicKey: p256Key.PublicKey,
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	key, _, err = rt.requestAndAwaitGrant(ctx, share, request, p256Key, hybridKey, envelopes, func(string, ...any) {})
	for _, env := range client.sent {
		sent = append(sent, env.Type)
	}
	return key, sent, err
}

func (f accessFixture) answerOnly(requestType string) func(protocol.ShareEnvelope) []protocol.ShareEnvelope {
	return func(request protocol.ShareEnvelope) []protocol.ShareEnvelope {
		if request.Type != requestType {
			return nil
		}
		return []protocol.ShareEnvelope{grantFor(f.t, request, f.owner.Did)}
	}
}

func TestFolderAccessFallsBackOnlyForUnconfirmedOwners(t *testing.T) {
	f := newAccessFixture(t)
	both := []string{"folder-access-request-v2", "folder-access-request"}

	key, sent, err := f.request(f.answerOnly("folder-access-request"))
	if err != nil || key != accessTestKey || !slices.Equal(sent, both) {
		t.Fatalf("P-256-only owner: key %q, sent %v, %v", key, sent, err)
	}
	// The owner updates.
	key, sent, err = f.request(f.answerOnly("folder-access-request-v2"))
	if err != nil || key != accessTestKey || !slices.Equal(sent, both) {
		t.Fatalf("updated owner: key %q, sent %v, %v", key, sent, err)
	}
	// From now on, also in a new process, P-256 alone is neither offered nor accepted.
	key, sent, err = f.request(func(request protocol.ShareEnvelope) []protocol.ShareEnvelope {
		grant := grantFor(t, protocol.ShareEnvelope{
			Type: "folder-access-request", From: request.From, RoomID: request.RoomID, FolderID: request.FolderID,
			RequestID: request.RequestID, AccessPublicKey: request.AccessPublicKey,
		}, f.owner.Did)
		return []protocol.ShareEnvelope{grant}
	})
	if err != context.DeadlineExceeded || key != "" || !slices.Equal(sent, both[:1]) {
		t.Fatalf("downgraded owner: key %q, sent %v, %v", key, sent, err)
	}
}

func TestFolderAccessRejectsChangedHybridGrant(t *testing.T) {
	for name, change := range map[string]func(*protocol.ShareEnvelope){
		"ciphertext":     func(e *protocol.ShareEnvelope) { e.AccessGrantCipherText = "AAAA" + e.AccessGrantCipherText[4:] },
		"kem ciphertext": func(e *protocol.ShareEnvelope) { e.AccessGrantKemCipherText = "AAAA" + e.AccessGrantKemCipherText[4:] },
		"version":        func(e *protocol.ShareEnvelope) { e.AccessVersion = 3 },
		"suite":          func(e *protocol.ShareEnvelope) { e.AccessSuite = "other" },
		"type":           func(e *protocol.ShareEnvelope) { e.Type = "folder-access-grant" },
	} {
		t.Run(name, func(t *testing.T) {
			f := newAccessFixture(t)
			key, _, err := f.request(func(request protocol.ShareEnvelope) []protocol.ShareEnvelope {
				grants := f.answerOnly("folder-access-request-v2")(request)
				for i := range grants {
					change(&grants[i])
				}
				return grants
			})
			if err == nil || key != "" {
				t.Fatalf("a changed grant was accepted: %q", key)
			}
		})
	}
}

func TestFolderContentCIDUsesTheFolderKeyCopy(t *testing.T) {
	for _, test := range []struct{ last, share, want string }{
		{"folder-copy", "single-file-copy", "folder-copy"},
		{"folder-copy", "", "folder-copy"},
		{"", "older", "older"},
	} {
		if got := folderContentCID(domain.FileRecord{LastCID: test.last, LastShareCID: test.share}); got != test.want {
			t.Errorf("%+v: got %q", test, got)
		}
	}
}
