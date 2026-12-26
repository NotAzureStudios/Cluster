package main

// The part of ACME (RFC 8555) that gets one certificate for one address over
// HTTP: an account, an order, the proof, and the certificate.
import (
	"bytes"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

type acmeClient struct {
	directoryURL string
	http         *http.Client
	keyFile      string
	wait         time.Duration // between asking; zero means two seconds

	key       *ecdsa.PrivateKey
	account   string
	nonce     string
	directory struct{ NewNonce, NewAccount, NewOrder string }
}

type acmeProblem struct {
	Type   string `json:"type"`
	Detail string `json:"detail"`
}

func b64(data []byte) string { return base64.RawURLEncoding.EncodeToString(data) }

func (c *acmeClient) loadKey() error {
	if data, err := os.ReadFile(c.keyFile); err == nil {
		block, _ := pem.Decode(data)
		if block == nil { return errors.New("the saved Let's Encrypt account is damaged") }
		c.key, err = x509.ParseECPrivateKey(block.Bytes)
		return err
	} else if !errors.Is(err, os.ErrNotExist) { return err }
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil { return err }
	encoded, err := x509.MarshalECPrivateKey(key)
	if err != nil { return err }
	c.key = key
	return replaceFile(c.keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: encoded}))
}

func (c *acmeClient) publicKey() map[string]string {
	x, y := make([]byte, 32), make([]byte, 32)
	c.key.X.FillBytes(x)
	c.key.Y.FillBytes(y)
	return map[string]string{"crv": "P-256", "kty": "EC", "x": b64(x), "y": b64(y)}
}

func (c *acmeClient) thumbprint() string {
	key := c.publicKey()
	sum := sha256.Sum256([]byte(fmt.Sprintf(`{"crv":"%s","kty":"%s","x":"%s","y":"%s"}`, key["crv"], key["kty"], key["x"], key["y"])))
	return b64(sum[:])
}

func (c *acmeClient) sign(url string, payload any) ([]byte, error) {
	header := map[string]any{"alg": "ES256", "nonce": c.nonce, "url": url}
	if c.account != "" { header["kid"] = c.account } else { header["jwk"] = c.publicKey() }
	protected, err := json.Marshal(header)
	if err != nil { return nil, err }
	body := "" // asking for something rather than changing it
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil { return nil, err }
		body = b64(data)
	}
	digest := sha256.Sum256([]byte(b64(protected) + "." + body))
	r, s, err := ecdsa.Sign(rand.Reader, c.key, digest[:])
	if err != nil { return nil, err }
	signature := make([]byte, 64)
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return json.Marshal(map[string]string{"protected": b64(protected), "payload": body, "signature": b64(signature)})
}

func (c *acmeClient) send(ctx context.Context, method, url, kind string, body []byte) (*http.Response, []byte, error) {
	request, err := http.NewRequestWithContext(ctx, method, url, bytes.NewReader(body))
	if err != nil { return nil, nil, err }
	request.Header.Set("User-Agent", "Cluster")
	if kind != "" { request.Header.Set("Content-Type", kind) }
	response, err := c.http.Do(request)
	if err != nil { return nil, nil, errors.New("Let's Encrypt didn't answer") }
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if nonce := response.Header.Get("Replay-Nonce"); nonce != "" { c.nonce = nonce }
	return response, data, err
}

func (c *acmeClient) post(ctx context.Context, url string, payload, into any) (*http.Response, []byte, error) {
	for attempt := 0; ; attempt++ {
		if c.nonce == "" { if _, _, err := c.send(ctx, http.MethodHead, c.directory.NewNonce, "", nil); err != nil { return nil, nil, err } }
		body, err := c.sign(url, payload)
		if err != nil { return nil, nil, err }
		c.nonce = ""
		response, data, err := c.send(ctx, http.MethodPost, url, "application/jose+json", body)
		if err != nil { return nil, nil, err }
		if response.StatusCode >= 400 {
			var problem acmeProblem
			_ = json.Unmarshal(data, &problem)
			if strings.HasSuffix(problem.Type, ":badNonce") && attempt < 3 { continue }
			return nil, nil, plainACME(problem, response.StatusCode)
		}
		if into != nil { if err := json.Unmarshal(data, into); err != nil { return nil, nil, err } }
		return response, data, nil
	}
}

func plainACME(problem acmeProblem, status int) error {
	switch problem.Type[strings.LastIndex(problem.Type, ":")+1:] {
	case "rateLimited": return errors.New("Let's Encrypt has had too many tries for this address; it's tried again later")
	case "connection", "unauthorized", "dns", "tls": return errors.New("Let's Encrypt couldn't reach this server on port 80 at that address")
	case "rejectedIdentifier": return errors.New("Let's Encrypt doesn't give certificates for that address")
	case "invalidContact": return errors.New("Let's Encrypt didn't accept that email address")
	}
	if problem.Detail != "" { return errors.New("Let's Encrypt: " + problem.Detail) }
	return fmt.Errorf("Let's Encrypt answered %d", status)
}

func (c *acmeClient) pause(ctx context.Context) error {
	wait := c.wait
	if wait == 0 { wait = 2 * time.Second }
	select {
	case <-ctx.Done(): return errors.New("Let's Encrypt took too long")
	case <-time.After(wait): return nil
	}
}

func (c *acmeClient) obtain(ctx context.Context, domain, email string, answer func(token, value string)) (chain, key []byte, err error) {
	if err := c.loadKey(); err != nil { return nil, nil, err }
	response, data, err := c.send(ctx, http.MethodGet, c.directoryURL, "", nil)
	if err != nil { return nil, nil, err }
	if response.StatusCode != http.StatusOK || json.Unmarshal(data, &c.directory) != nil || c.directory.NewOrder == "" { return nil, nil, errors.New("Let's Encrypt isn't available right now") }

	account := map[string]any{"termsOfServiceAgreed": true}
	if email != "" { account["contact"] = []string{"mailto:" + email} }
	if response, _, err = c.post(ctx, c.directory.NewAccount, account, nil); err != nil { return nil, nil, err }
	c.account = response.Header.Get("Location")

	var order struct {
		Status         string
		Authorizations []string
		Finalize       string
		Certificate    string
		Error          acmeProblem
	}
	if response, _, err = c.post(ctx, c.directory.NewOrder, map[string]any{"identifiers": []map[string]string{{"type": "dns", "value": domain}}}, &order); err != nil { return nil, nil, err }
	orderURL := response.Header.Get("Location")
	for _, authorization := range order.Authorizations { if err := c.prove(ctx, authorization, answer); err != nil { return nil, nil, err } }

	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil { return nil, nil, err }
	request, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{DNSNames: []string{domain}}, crypto.Signer(private))
	if err != nil { return nil, nil, err }
	if _, _, err := c.post(ctx, order.Finalize, map[string]string{"csr": b64(request)}, &order); err != nil { return nil, nil, err }
	for order.Status != "valid" {
		if order.Status == "invalid" { return nil, nil, plainACME(order.Error, 0) }
		if err := c.pause(ctx); err != nil { return nil, nil, err }
		if _, _, err := c.post(ctx, orderURL, nil, &order); err != nil { return nil, nil, err }
	}
	if _, chain, err = c.post(ctx, order.Certificate, nil, nil); err != nil { return nil, nil, err }
	encoded, err := x509.MarshalECPrivateKey(private)
	if err != nil { return nil, nil, err }
	return chain, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: encoded}), nil
}

func (c *acmeClient) prove(ctx context.Context, url string, answer func(token, value string)) error {
	var authorization struct {
		Status     string
		Challenges []struct {
			Type, URL, Token string
			Error            acmeProblem
		}
	}
	if _, _, err := c.post(ctx, url, nil, &authorization); err != nil { return err }
	if authorization.Status == "valid" { return nil }
	for _, challenge := range authorization.Challenges {
		if challenge.Type != "http-01" { continue }
		answer(challenge.Token, challenge.Token+"."+c.thumbprint())
		defer answer(challenge.Token, "")
		if _, _, err := c.post(ctx, challenge.URL, map[string]any{}, nil); err != nil { return err }
		for {
			if err := c.pause(ctx); err != nil { return err }
			if _, _, err := c.post(ctx, url, nil, &authorization); err != nil { return err }
			if authorization.Status == "valid" { return nil }
			if authorization.Status != "pending" && authorization.Status != "processing" {
				for _, tried := range authorization.Challenges { if tried.Error.Type != "" { return plainACME(tried.Error, 0) } }
				return errors.New("Let's Encrypt couldn't confirm that address leads here")
			}
		}
	}
	return errors.New("Let's Encrypt didn't offer a way to check that address")
}
