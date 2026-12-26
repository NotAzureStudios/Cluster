package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// certificateAuthority is a small stand-in for Let's Encrypt: it checks every
// signature and the proof, then signs what was asked for.
func certificateAuthority(t *testing.T, reach func(token string) string) *httptest.Server {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Test CA"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(1, 0, 0), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	var account *ecdsa.PublicKey
	thumbprint, authorized, ready := "", "pending", false
	var issued []byte
	nonces, count := map[string]bool{}, 0
	mux := http.NewServeMux()
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	fresh := func(w http.ResponseWriter) { count++; nonce := base64.RawURLEncoding.EncodeToString([]byte{byte(count), 7}); nonces[nonce] = true; w.Header().Set("Replay-Nonce", nonce) }
	decode := func(value string) []byte { data, _ := base64.RawURLEncoding.DecodeString(value); return data }
	signed := func(path string, act func(w http.ResponseWriter, payload []byte)) {
		mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
			var message struct{ Protected, Payload, Signature string }
			data, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(data, &message)
			var header struct {
				Alg, Nonce, URL, Kid string
				JWK                  struct{ X, Y string }
			}
			_ = json.Unmarshal(decode(message.Protected), &header)
			defer func() { _ = recover() }()
			fresh(w)
			if !nonces[header.Nonce] || count == 3 { // one stale nonce, as happens for real
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"type":"urn:ietf:params:acme:error:badNonce"}`))
				return
			}
			delete(nonces, header.Nonce)
			if header.JWK.X != "" {
				account = &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(decode(header.JWK.X)), Y: new(big.Int).SetBytes(decode(header.JWK.Y))}
				sum := sha256.Sum256([]byte(`{"crv":"P-256","kty":"EC","x":"` + header.JWK.X + `","y":"` + header.JWK.Y + `"}`))
				thumbprint = base64.RawURLEncoding.EncodeToString(sum[:])
			} else if header.Kid != server.URL+"/account/1" { t.Errorf("wrong account %q", header.Kid) }
			digest := sha256.Sum256([]byte(message.Protected + "." + message.Payload))
			signature := decode(message.Signature)
			if header.URL != server.URL+path || header.Alg != "ES256" || len(signature) != 64 || !ecdsa.Verify(account, digest[:], new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:])) { t.Errorf("%s: bad signature", path) }
			act(w, decode(message.Payload))
		})
	}
	mux.HandleFunc("/directory", func(w http.ResponseWriter, _ *http.Request) { _ = json.NewEncoder(w).Encode(map[string]string{"newNonce": server.URL + "/nonce", "newAccount": server.URL + "/new-account", "newOrder": server.URL + "/new-order"}) })
	mux.HandleFunc("/nonce", func(w http.ResponseWriter, _ *http.Request) { fresh(w) })
	signed("/new-account", func(w http.ResponseWriter, payload []byte) {
		if !strings.Contains(string(payload), `"termsOfServiceAgreed":true`) || !strings.Contains(string(payload), "mailto:alex@example.com") { t.Errorf("account %s", payload) }
		w.Header().Set("Location", server.URL+"/account/1")
		w.WriteHeader(201)
	})
	order := func(w http.ResponseWriter) {
		status := "pending"
		if issued != nil { if ready { status = "valid" } else { status, ready = "processing", true } }
		_ = json.NewEncoder(w).Encode(map[string]any{"status": status, "authorizations": []string{server.URL + "/authorization"}, "finalize": server.URL + "/finalize", "certificate": server.URL + "/certificate"})
	}
	signed("/new-order", func(w http.ResponseWriter, _ []byte) { w.Header().Set("Location", server.URL+"/order"); w.WriteHeader(201); order(w) })
	signed("/order", func(w http.ResponseWriter, _ []byte) { order(w) })
	signed("/authorization", func(w http.ResponseWriter, _ []byte) {
		challenge := map[string]any{"type": "http-01", "url": server.URL + "/challenge", "token": "token-1"}
		if authorized == "invalid" { challenge["error"] = map[string]string{"type": "urn:ietf:params:acme:error:connection"} }
		_ = json.NewEncoder(w).Encode(map[string]any{"status": authorized, "challenges": []any{map[string]any{"type": "dns-01"}, challenge}})
	})
	signed("/challenge", func(w http.ResponseWriter, _ []byte) {
		if reach("token-1") == "token-1."+thumbprint { authorized = "valid" } else { authorized = "invalid" }
		_, _ = w.Write([]byte("{}"))
	})
	signed("/finalize", func(w http.ResponseWriter, payload []byte) {
		var body struct{ CSR string }
		_ = json.Unmarshal(payload, &body)
		request, err := x509.ParseCertificateRequest(decode(body.CSR))
		if err != nil || request.CheckSignature() != nil { t.Errorf("request: %v", err); return }
		leaf := &x509.Certificate{SerialNumber: big.NewInt(2), DNSNames: request.DNSNames, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(0, 0, 90)}
		der, err := x509.CreateCertificate(rand.Reader, leaf, template, request.PublicKey, key)
		if err != nil { t.Error(err) }
		issued = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
		order(w)
	})
	signed("/certificate", func(w http.ResponseWriter, _ []byte) { _, _ = w.Write(issued) })
	return server
}

func TestACertificateIsFetchedAndRenewed(t *testing.T) {
	root := t.TempDir()
	h := &host{root: root, origin: "https://cluster.example.com"}
	authority := certificateAuthority(t, func(token string) string {
		response := httptest.NewRecorder()
		if !h.challenges.serve(response, httptest.NewRequest("GET", challengePath+token, nil)) { return "" }
		return response.Body.String()
	})
	if err := saveCertificatePlan(root, func(plan *certificatePlan) { *plan = certificatePlan{Automatic: true, Email: "alex@example.com", Directory: authority.URL + "/directory"} }); err != nil { t.Fatal(err) }
	h.renewCertificate(context.Background(), time.Now())
	plan, err := readCertificatePlan(root)
	if err != nil || plan.Error != "" || plan.Domain != "cluster.example.com" || plan.ExpiresAt == "" { t.Fatalf("%+v %v", plan, err) }
	if certificateDue(root, "cluster.example.com", time.Now()) { t.Fatal("a new certificate isn't due") }
	if !certificateDue(root, "cluster.example.com", time.Now().AddDate(0, 0, 61)) || !certificateDue(root, "other.example.com", time.Now()) { t.Fatal("running out or for another address, it is") }
	if h.challenges.serve(httptest.NewRecorder(), httptest.NewRequest("GET", challengePath+"token-1", nil)) { t.Fatal("the answer is still given out") }
}

func TestAnAddressThatDoesntLeadHereIsExplainedAndNotRetriedAtOnce(t *testing.T) {
	root := t.TempDir()
	h := &host{root: root, origin: "https://cluster.example.com"}
	asked := 0
	authority := certificateAuthority(t, func(string) string { asked++; return "someone else" })
	_ = saveCertificatePlan(root, func(plan *certificatePlan) { *plan = certificatePlan{Automatic: true, Email: "alex@example.com", Directory: authority.URL + "/directory"} })
	now := time.Now()
	h.renewCertificate(context.Background(), now)
	if plan, _ := readCertificatePlan(root); !strings.Contains(plan.Error, "port 80") { t.Fatalf("%+v", plan) }
	h.renewCertificate(context.Background(), now.Add(time.Hour))
	if asked != 1 { t.Fatalf("asked %d times", asked) }
	if _, err := os.Stat(filepath.Join(certificateFolder(root), "certificate.pem")); err == nil { t.Fatal("nothing was issued") }
	h.origin = "http://192.168.1.5:3000"
	_ = saveCertificatePlan(root, func(plan *certificatePlan) { plan.Ask = true })
	h.renewCertificate(context.Background(), now)
	if plan, _ := readCertificatePlan(root); !strings.Contains(plan.Error, "public web address") || plan.Ask { t.Fatalf("%+v", plan) }
}

func TestARenewedFileIsUsedWithoutARestart(t *testing.T) {
	dir := t.TempDir()
	write := func(name string) {
		key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		leaf := &x509.Certificate{SerialNumber: big.NewInt(time.Now().UnixNano()), DNSNames: []string{name}, NotAfter: time.Now().AddDate(0, 0, 90)}
		der, _ := x509.CreateCertificate(rand.Reader, leaf, leaf, &key.PublicKey, key)
		encoded, _ := x509.MarshalECPrivateKey(key)
		_ = replaceFile(filepath.Join(dir, "c.pem"), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
		_ = replaceFile(filepath.Join(dir, "k.pem"), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: encoded}))
	}
	name := func(pair *tls.Certificate) string { leaf, _ := x509.ParseCertificate(pair.Certificate[0]); return leaf.DNSNames[0] }
	files := &certificateFiles{certFile: filepath.Join(dir, "c.pem"), keyFile: filepath.Join(dir, "k.pem")}
	write("one.example.com")
	if pair, err := files.get(nil); err != nil || name(pair) != "one.example.com" { t.Fatal(err) }
	write("two.example.com")
	files.checked = time.Time{}
	if pair, err := files.get(nil); err != nil || name(pair) != "two.example.com" { t.Fatal(err) }
	_ = os.WriteFile(filepath.Join(dir, "c.pem"), []byte("half written"), 0o600)
	files.checked = time.Time{}
	if pair, err := files.get(nil); err != nil || name(pair) != "two.example.com" { t.Fatal("the one in use must keep working") }
}
