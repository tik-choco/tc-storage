package protocol

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"strconv"
)

// Folder key handover, method 2: P-256 ECDH and ML-KEM-768, combined with
// HKDF-SHA-256 for AES-256-GCM. Matches src/crypto/accessGrantHybrid.ts; the
// wire format is specified in docs/folder-access-key-exchange.md. Any change to
// the inputs, their order or the algorithms needs a new suite name.
const (
	AccessGrantVersion = 2
	AccessGrantSuite   = "tc-storage/folder-access/p256-mlkem768-hkdfsha256-aes256gcm"

	hybridRequestIDLabel = "tc-storage/folder-access/request-id"
	hybridGrantLabel     = "tc-storage/folder-access/grant"
)

// HybridAccessRequestKey holds the requester's keys for one request, in memory only.
type HybridAccessRequestKey struct {
	private      *ecdh.PrivateKey
	kem          *mlkem.DecapsulationKey768
	PublicKey    string // base64url raw uncompressed P-256 point
	KemPublicKey string // base64url ML-KEM-768 encapsulation key
}

// HybridGrantContext is everything the derived key is bound to besides the
// method and the public keys.
type HybridGrantContext struct {
	RoomID          string `json:"roomId"`
	FolderID        string `json:"folderId"`
	FolderKeyHash   string `json:"folderKeyHash"`
	RequestID       string `json:"requestId"`
	RequesterNodeID string `json:"requesterNodeId"`
	ApproverNodeID  string `json:"approverNodeId"`
}

// HybridAccessGrant is the encrypted folder key: publicKey and kemCipherText
// are base64url, cipherText and iv standard base64.
type HybridAccessGrant struct {
	CipherText    string `json:"cipherText"`
	Iv            string `json:"iv"`
	KemCipherText string `json:"kemCipherText"`
	PublicKey     string `json:"publicKey"`
}

// CreateHybridAccessRequestKey generates the key pairs for a folder-access-request-v2.
func CreateHybridAccessRequestKey() (HybridAccessRequestKey, error) {
	private, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return HybridAccessRequestKey{}, err
	}
	kem, err := mlkem.GenerateKey768()
	if err != nil {
		return HybridAccessRequestKey{}, err
	}
	return newHybridAccessRequestKey(private, kem), nil
}

func newHybridAccessRequestKey(private *ecdh.PrivateKey, kem *mlkem.DecapsulationKey768) HybridAccessRequestKey {
	return HybridAccessRequestKey{
		private:      private,
		kem:          kem,
		PublicKey:    base64.RawURLEncoding.EncodeToString(private.PublicKey().Bytes()),
		KemPublicKey: base64.RawURLEncoding.EncodeToString(kem.EncapsulationKey().Bytes()),
	}
}

// RequestID derives the request id from the public keys. The P-256-only request
// carries the same id, whose signature then proves that this requester supports
// method 2, so an approver that does as well never answers with P-256 alone.
func (k HybridAccessRequestKey) RequestID() string {
	sum := sha256.Sum256(encodeParts(
		[]byte(hybridRequestIDLabel), []byte(strconv.Itoa(AccessGrantVersion)), []byte(AccessGrantSuite),
		k.private.PublicKey().Bytes(), k.kem.EncapsulationKey().Bytes(),
	))
	return "access-v2." + base64.RawURLEncoding.EncodeToString(sum[:])
}

// EncryptFolderKeyHybrid seals a folder key for a folder-access-request-v2. The
// CLI itself never approves requests; its tests play the owner with this.
func EncryptFolderKeyHybrid(folderKey, publicKey, kemPublicKey string, context HybridGrantContext) (HybridAccessGrant, error) {
	requesterRaw, err := decodeBase64URL(publicKey)
	if err != nil {
		return HybridAccessGrant{}, err
	}
	requesterPublic, err := ecdh.P256().NewPublicKey(requesterRaw)
	if err != nil {
		return HybridAccessGrant{}, err
	}
	kemRaw, err := decodeBase64URL(kemPublicKey)
	if err != nil {
		return HybridAccessGrant{}, err
	}
	kem, err := mlkem.NewEncapsulationKey768(kemRaw)
	if err != nil {
		return HybridAccessGrant{}, err
	}
	private, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return HybridAccessGrant{}, err
	}
	ecdhSecret, err := private.ECDH(requesterPublic)
	if err != nil {
		return HybridAccessGrant{}, err
	}
	kemSecret, kemCipherText := kem.Encapsulate()
	own := private.PublicKey().Bytes()
	aead, info, err := hybridGrantCipher(kemSecret, ecdhSecret, context, requesterRaw, kemRaw, own, kemCipherText)
	if err != nil {
		return HybridAccessGrant{}, err
	}
	plain, err := json.Marshal(map[string]string{"key": folderKey})
	if err != nil {
		return HybridAccessGrant{}, err
	}
	iv := make([]byte, aead.NonceSize())
	if _, err := rand.Read(iv); err != nil {
		return HybridAccessGrant{}, err
	}
	return HybridAccessGrant{
		CipherText:    base64.StdEncoding.EncodeToString(aead.Seal(nil, iv, plain, info)),
		Iv:            base64.StdEncoding.EncodeToString(iv),
		KemCipherText: base64.RawURLEncoding.EncodeToString(kemCipherText),
		PublicKey:     base64.RawURLEncoding.EncodeToString(own),
	}, nil
}

// DecryptFolderKeyHybrid opens a folder-access-grant-v2. It fails when any
// bound value or any part of the grant differs from what the approver used.
func DecryptFolderKeyHybrid(grant HybridAccessGrant, key HybridAccessRequestKey, context HybridGrantContext) (string, error) {
	approverRaw, err := decodeBase64URL(grant.PublicKey)
	if err != nil {
		return "", fmt.Errorf("grant public key: %w", err)
	}
	approverPublic, err := ecdh.P256().NewPublicKey(approverRaw)
	if err != nil {
		return "", fmt.Errorf("grant public key: %w", err)
	}
	kemCipherText, err := decodeBase64URL(grant.KemCipherText)
	if err != nil {
		return "", fmt.Errorf("grant KEM ciphertext: %w", err)
	}
	// A changed ciphertext of the right length does not fail here (ML-KEM rejects
	// implicitly); it yields another secret and AES-GCM fails below.
	kemSecret, err := key.kem.Decapsulate(kemCipherText)
	if err != nil {
		return "", fmt.Errorf("grant KEM ciphertext: %w", err)
	}
	ecdhSecret, err := key.private.ECDH(approverPublic)
	if err != nil {
		return "", err
	}
	aead, info, err := hybridGrantCipher(kemSecret, ecdhSecret, context,
		key.private.PublicKey().Bytes(), key.kem.EncapsulationKey().Bytes(), approverRaw, kemCipherText)
	if err != nil {
		return "", err
	}
	iv, err := base64.StdEncoding.DecodeString(grant.Iv)
	if err != nil {
		return "", fmt.Errorf("grant iv: %w", err)
	}
	if len(iv) != aead.NonceSize() {
		return "", fmt.Errorf("grant iv has %d bytes", len(iv))
	}
	cipherText, err := base64.StdEncoding.DecodeString(grant.CipherText)
	if err != nil {
		return "", fmt.Errorf("grant ciphertext: %w", err)
	}
	plain, err := aead.Open(nil, iv, cipherText, info)
	if err != nil {
		return "", err
	}
	var payload struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(plain, &payload); err != nil {
		return "", err
	}
	if payload.Key == "" {
		return "", fmt.Errorf("access grant did not contain a folder key")
	}
	return payload.Key, nil
}

func hybridGrantCipher(kemSecret, ecdhSecret []byte, context HybridGrantContext, exchange ...[]byte) (cipher.AEAD, []byte, error) {
	method := [][]byte{[]byte(hybridGrantLabel), []byte(strconv.Itoa(AccessGrantVersion)), []byte(AccessGrantSuite)}
	parts := append([][]byte{}, method...)
	parts = append(parts,
		[]byte(context.RoomID), []byte(context.FolderID), []byte(context.FolderKeyHash), []byte(context.RequestID),
		[]byte(context.RequesterNodeID), []byte(context.ApproverNodeID),
	)
	transcript := sha256.Sum256(encodeParts(append(parts, exchange...)...))
	info := encodeParts(append(method, transcript[:])...)
	secrets := append(append(make([]byte, 0, 64), kemSecret...), ecdhSecret...)
	key, err := hkdf.Key(sha256.New, secrets, nil, string(info), 32)
	if err != nil {
		return nil, nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, err
	}
	aead, err := cipher.NewGCM(block)
	return aead, info, err
}

// encodeParts concatenates unambiguously: every part is preceded by its byte
// length (32-bit big endian).
func encodeParts(parts ...[]byte) []byte {
	var out []byte
	for _, part := range parts {
		out = binary.BigEndian.AppendUint32(out, uint32(len(part)))
		out = append(out, part...)
	}
	return out
}
