package app

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"tc-storage-cli/internal/mist"
	"tc-storage-cli/internal/protocol"
)

// This file is started by scripts/folder-access-interop.mjs, which also copies
// it into the last P-256-only version of the CLI. It may only use what exists
// there as well.

// webPeer is a mist client whose only peer is the web app's code in a Node.js
// process (tests/cliInteropPeer.ts).
type webPeer struct {
	*mist.LocalClient
	owner string
	url   string
	blobs map[string]json.RawMessage
	stdin io.WriteCloser
	lines *bufio.Reader

	mu       sync.Mutex
	callback mist.EventFunc
	sent     []string
	received []string
	rejected []string // sent messages whose signature the web app did not accept
	accepted []string
}

func startWebPeer(t *testing.T, version, identityPath string) *webPeer {
	t.Helper()
	cmd := exec.Command("node", os.Getenv("TC_INTEROP_PEER"), version, identityPath)
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	peer := &webPeer{LocalClient: mist.NewLocalClient(t.TempDir()), stdin: stdin, lines: bufio.NewReader(stdout)}
	t.Cleanup(func() {
		_ = stdin.Close()
		_ = cmd.Wait()
	})
	var first struct {
		Hello struct {
			Owner string                     `json:"owner"`
			URL   string                     `json:"url"`
			Blobs map[string]json.RawMessage `json:"blobs"`
		} `json:"hello"`
	}
	line, err := peer.lines.ReadBytes('\n')
	if err != nil {
		t.Fatalf("web peer did not start: %v", err)
	}
	if err := json.Unmarshal(line, &first); err != nil {
		t.Fatal(err)
	}
	peer.owner, peer.url, peer.blobs = first.Hello.Owner, first.Hello.URL, first.Hello.Blobs
	go peer.readEnvelopes()
	return peer
}

func (p *webPeer) readEnvelopes() {
	for {
		line, err := p.lines.ReadBytes('\n')
		if err != nil {
			return
		}
		var message struct {
			Envelope json.RawMessage `json:"envelope"`
			Checked  *struct {
				Type     string `json:"type"`
				Verified bool   `json:"verified"`
			} `json:"checked"`
		}
		if json.Unmarshal(line, &message) != nil {
			continue
		}
		if checked := message.Checked; checked != nil {
			p.mu.Lock()
			if checked.Verified {
				p.accepted = append(p.accepted, checked.Type)
			} else {
				p.rejected = append(p.rejected, checked.Type)
			}
			p.mu.Unlock()
		}
		if message.Envelope == nil {
			continue
		}
		p.mu.Lock()
		p.received = append(p.received, envelopeType(message.Envelope))
		callback := p.callback
		p.mu.Unlock()
		if callback != nil {
			callback(0, p.owner, message.Envelope)
		}
	}
}

func envelopeType(data []byte) string {
	var env struct {
		Type string `json:"type"`
	}
	_ = json.Unmarshal(data, &env)
	return env.Type
}

func (p *webPeer) Networked() bool { return true }
func (p *webPeer) SetEventCallback(fn mist.EventFunc) {
	p.mu.Lock()
	p.callback = fn
	p.mu.Unlock()
}
func (p *webPeer) Stats(context.Context) ([]byte, error) {
	return []byte(fmt.Sprintf(`{"nodes":[{"id":%q,"connectionState":"connected"}]}`, p.owner)), nil
}
func (p *webPeer) SendMessage(_ context.Context, _ string, data []byte, _ int) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.sent = append(p.sent, envelopeType(data))
	_, err := p.stdin.Write(append(slices.Clone(data), '\n'))
	return err
}
func (p *webPeer) StorageGet(_ context.Context, cid string) ([]byte, error) {
	if blob, ok := p.blobs[cid]; ok {
		return blob, nil
	}
	return nil, fmt.Errorf("unknown cid %q", cid)
}
func (p *webPeer) types() (sent, received []string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.sent), slices.Clone(p.received)
}

func (p *webPeer) announceFolders(t *testing.T) {
	t.Helper()
	p.mu.Lock()
	defer p.mu.Unlock()
	if _, err := io.WriteString(p.stdin, "{\"announceFolder\":true}\n"); err != nil {
		t.Fatal(err)
	}
}

// waitForCheck returns whether the web app accepted the signature of a message
// of this type.
func (p *webPeer) waitForCheck(t *testing.T, messageType string) bool {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		p.mu.Lock()
		accepted, rejected := slices.Contains(p.accepted, messageType), slices.Contains(p.rejected, messageType)
		p.mu.Unlock()
		if accepted || rejected {
			return !rejected
		}
	}
	t.Fatalf("the web app did not receive %s", messageType)
	return false
}

// checkFolderChanges exchanges complete folder records in both directions.
func checkFolderChanges(t *testing.T, web *webPeer, rt *Runtime) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	events := rt.StartContentSync(ctx)
	web.announceFolders(t)
	for range 2 {
		select {
		case event := <-events:
			if event.Type != "folder-change" || event.Err != nil {
				t.Fatalf("unexpected event %+v", event)
			}
		case <-ctx.Done():
			t.Fatal("a folder change of the web app was not accepted")
		}
	}
	const child = "共有\u3000資料/下位\u3000資料"
	path, err := rt.Sandbox.Resolve(child)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := rt.DeleteLocalPath(ctx, child); err != nil {
		t.Fatal(err)
	}
	if !web.waitForCheck(t, "folder-deleted") {
		t.Fatal("the web app rejected the signature of a folder change")
	}
	name := "共有\u3000資料/追加\u3000分.txt"
	if _, err := rt.writeSandboxFile(name, []byte("added")); err != nil {
		t.Fatal(err)
	}
	if _, err := rt.StoreLocalFile(ctx, name); err != nil {
		t.Fatal(err)
	}
	if !web.waitForCheck(t, "file-upserted") {
		t.Fatal("the web app rejected the signature of a file change")
	}
}

func TestInteropFolderShareWithWebApp(t *testing.T) {
	if os.Getenv("TC_INTEROP_PEER") == "" {
		t.Skip("run scripts/folder-access-interop.mjs")
	}
	currentCLI := os.Getenv("TC_INTEROP_CLI") == "current"
	for _, webVersion := range []string{"current", "p256"} {
		t.Run("web "+webVersion, func(t *testing.T) {
			t.Parallel()
			root := t.TempDir()
			identity, err := protocol.GenerateDidIdentity()
			if err != nil {
				t.Fatal(err)
			}
			fetch := func(web *webPeer, sandbox string, timeout time.Duration) (FolderShareResult, *Runtime, error) {
				rt, err := NewRuntime(Config{
					SandboxRoot: filepath.Join(root, sandbox),
					StatePath:   filepath.Join(root, "state.json"),
					RoomID:      "tc-storage-main",
					Mist:        web,
					Identity:    identity,
				})
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(context.Background(), timeout)
				defer cancel()
				result, err := rt.FetchFolderShare(ctx, web.url, func(line string) { t.Log(line) })
				return result, rt, err
			}

			identityPath := filepath.Join(root, "owner.json")
			web := startWebPeer(t, webVersion, identityPath)
			result, rt, err := fetch(web, "first", 60*time.Second)
			sent, received := web.types()
			if err != nil {
				t.Fatalf("%v (sent %v, received %v)", err, sent, received)
			}
			want := map[string]string{"Shared/hello.txt": "hello"}
			if currentCLI {
				want = map[string]string{"共有\u3000資料/報告\u3000書.txt": "hello", "共有\u3000資料/legacy.txt": "older"}
			}
			if len(result.Files) != len(want) || len(result.Skipped) != 0 {
				t.Fatalf("result %+v", result)
			}
			for name, content := range want {
				if data, _, err := rt.Sandbox.ReadFile(name); err != nil || string(data) != content {
					t.Fatalf("%s: content %q, error %v", name, data, err)
				}
			}
			wantSent, wantGrant := "folder-access-request", "folder-access-grant"
			if currentCLI {
				wantSent = "folder-access-request-v2,folder-access-request"
				if webVersion == "current" {
					wantGrant = "folder-access-grant-v2"
				}
			}
			if strings.Join(sent, ",") != wantSent || !slices.Contains(received, wantGrant) || len(slices.Compact(received)) != 1 {
				t.Fatalf("sent %v, received %v", sent, received)
			}

			if !web.waitForCheck(t, "folder-access-request") {
				t.Fatal("the web app rejected the signature of the request")
			}

			if currentCLI {
				checkFolderChanges(t, web, rt)
			}
			if !currentCLI || webVersion != "current" {
				return
			}
			// The same owner now runs the old version: no key may be offered or accepted.
			downgraded := startWebPeer(t, "p256", identityPath)
			if downgraded.owner != web.owner {
				t.Fatal("the owner identity changed")
			}
			if _, _, err := fetch(downgraded, "second", 7*time.Second); err == nil {
				t.Fatal("a confirmed owner was downgraded")
			}
			sent, received = downgraded.types()
			if len(sent) == 0 || slices.Contains(sent, "folder-access-request") || len(received) != 0 {
				t.Fatalf("sent %v, received %v", sent, received)
			}
		})
	}
}
