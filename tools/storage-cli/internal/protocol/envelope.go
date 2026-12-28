package protocol

import (
	"encoding/json"
	"fmt"

	"tc-storage-cli/internal/domain"
)

type ShareEnvelope struct {
	Type            string               `json:"type"`
	From            string               `json:"from"`
	RoomID          string               `json:"roomId"`
	SentAt          string               `json:"sentAt"`
	Clock           int64                `json:"clock"`
	ChangeType      string               `json:"changeType,omitempty"`
	FolderSignature string               `json:"folderSignature,omitempty"`
	FolderID        string               `json:"folderId,omitempty"`
	FolderName      string               `json:"folderName,omitempty"`
	Folder          *domain.FolderRecord `json:"folder,omitempty"`
	FileID          string               `json:"fileId,omitempty"`
	FileName        string               `json:"fileName,omitempty"`
	File            *domain.FileRecord   `json:"file,omitempty"`
	CID             string               `json:"cid,omitempty"`
	SenderProfile   *ShareProfile        `json:"senderProfile,omitempty"`
	Signature       string               `json:"signature,omitempty"`
	OwnerNodeID     string               `json:"ownerNodeId,omitempty"`
	AccessGrantMode string               `json:"accessGrantMode,omitempty"`
	FolderKeyHash   string               `json:"folderKeyHash,omitempty"`
	TargetNodeID    string               `json:"targetNodeId,omitempty"`
	RequestID       string               `json:"requestId,omitempty"`

	AccessPublicKey       string `json:"accessPublicKey,omitempty"`
	AccessGrantProof      string `json:"accessGrantProof,omitempty"`
	AccessGrantPublicKey  string `json:"accessGrantPublicKey,omitempty"`
	AccessGrantIv         string `json:"accessGrantIv,omitempty"`
	AccessGrantCipherText string `json:"accessGrantCipherText,omitempty"`

	// folder-access-request-v2 and folder-access-grant-v2 only.
	AccessGrantKemCipherText string `json:"accessGrantKemCipherText,omitempty"`
	AccessKemPublicKey       string `json:"accessKemPublicKey,omitempty"`
	AccessSuite              string `json:"accessSuite,omitempty"`
	AccessVersion            int    `json:"accessVersion,omitempty"`
}

// SignEnvelope returns a copy of envelope with an Ed25519 signature over the
// deterministic signing payload (matches signShareEnvelope in p2pEnvelope.ts).
func SignEnvelope(envelope ShareEnvelope, identity DidIdentity) (ShareEnvelope, error) {
	if !IsEd25519DidKey(envelope.From) {
		return ShareEnvelope{}, fmt.Errorf("envelope sender must be an Ed25519 did:key")
	}
	payload, err := EnvelopeSigningPayload(envelope)
	if err != nil {
		return ShareEnvelope{}, err
	}
	envelope.Signature = identity.Sign(payload)
	return envelope, nil
}

// VerifyEnvelope checks the Ed25519 signature of an envelope made in this
// process. Received messages need ParseSignedEnvelope.
func VerifyEnvelope(envelope ShareEnvelope) bool {
	payload, err := EnvelopeSigningPayload(envelope)
	return err == nil && verifyPayload(envelope, payload)
}

// ParseSignedEnvelope decodes a received message like ParseEnvelopeBytes and
// reports whether its Ed25519 signature matches the sender's did:key. The
// signature is checked against the message as received, including fields that
// ShareEnvelope does not have.
func ParseSignedEnvelope(data []byte) (envelope ShareEnvelope, verified, ok bool) {
	envelope, ok = ParseEnvelopeBytes(data)
	if !ok {
		return ShareEnvelope{}, false, false
	}
	payload, err := canonicalEnvelope(data)
	return envelope, err == nil && verifyPayload(envelope, payload), true
}

func verifyPayload(envelope ShareEnvelope, payload string) bool {
	return envelope.Signature != "" && VerifyWithDid(envelope.From, payload, envelope.Signature)
}

// Short abbreviates long identifiers (did:key, cids) for log/progress output.
func Short(value string) string {
	if len(value) <= 28 {
		return value
	}
	return value[:14] + "..." + value[len(value)-8:]
}

// ParseEnvelopeBytes decodes a JSON share envelope from a raw mist message.
// It returns false when the bytes are not a recognizable envelope.
func ParseEnvelopeBytes(data []byte) (ShareEnvelope, bool) {
	var env ShareEnvelope
	if err := json.Unmarshal(data, &env); err != nil {
		return ShareEnvelope{}, false
	}
	if env.Type == "" || env.From == "" || env.RoomID == "" || env.SentAt == "" {
		return ShareEnvelope{}, false
	}
	return env, true
}

// EnvelopeSigningPayload returns the text that is signed for an envelope.
func EnvelopeSigningPayload(envelope ShareEnvelope) (string, error) {
	raw, err := json.Marshal(envelope)
	if err != nil {
		return "", err
	}
	return canonicalEnvelope(raw)
}
