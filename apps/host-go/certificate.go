package main

// Keeping HTTPS certificates current. A certificate file that changes is used
// for the next visitor without a restart, whoever renewed it. When automatic
// certificates are on, the Host also gets and renews one from Let's Encrypt.
import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	letsEncryptDirectory = "https://acme-v02.api.letsencrypt.org/directory"
	challengePath        = "/.well-known/acme-challenge/"
	renewBefore          = 30 * 24 * time.Hour
)

/* ---- Using a renewed file without a restart ---- */

type certificateFiles struct {
	certFile, keyFile string
	mu                sync.Mutex
	checked           time.Time
	stamp             string
	loaded            *tls.Certificate
}

func (c *certificateFiles) get(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.loaded != nil && time.Since(c.checked) < 30*time.Second { return c.loaded, nil }
	c.checked = time.Now()
	stamp := ""
	for _, file := range []string{c.certFile, c.keyFile} {
		if info, err := os.Stat(file); err == nil { stamp += fmt.Sprint(info.Size(), info.ModTime().UnixNano(), ";") }
	}
	if c.loaded != nil && stamp == c.stamp { return c.loaded, nil }
	pair, err := tls.LoadX509KeyPair(c.certFile, c.keyFile)
	if err != nil {
		// Caught between the two files being replaced: the one in use still works.
		if c.loaded != nil { return c.loaded, nil }
		return nil, err
	}
	if c.loaded != nil { log.Printf("The renewed certificate is in use.") }
	c.loaded, c.stamp = &pair, stamp
	return c.loaded, nil
}

/* ---- Automatic certificates ---- */

// certificatePlan is what Admin › Server saves, and what happened last. The
// names match apps/server/src/core/server-certificate.ts.
type certificatePlan struct {
	Automatic bool   `json:"automatic"`
	Email     string `json:"email"`
	Domain    string `json:"domain"`
	ExpiresAt string `json:"expiresAt"`
	TriedAt   string `json:"triedAt"`
	Error     string `json:"error"`
	// Ask is set when someone wants it tried now.
	Ask       bool   `json:"ask"`
	Directory string `json:"directory,omitempty"` // tests only
}

func certificatePlanFile(root string) string { return filepath.Join(root, "data", "system", "operations", "certificate.json") }
func certificateFolder(root string) string   { return filepath.Join(root, "data", "system", "tls") }

func readCertificatePlan(root string) (certificatePlan, error) {
	var plan certificatePlan
	data, err := os.ReadFile(certificatePlanFile(root))
	if errors.Is(err, os.ErrNotExist) { return plan, nil }
	if err != nil { return plan, err }
	return plan, json.Unmarshal(data, &plan)
}

func saveCertificatePlan(root string, change func(*certificatePlan)) error {
	plan, err := readCertificatePlan(root)
	if err != nil { return err }
	change(&plan)
	data, err := json.MarshalIndent(plan, "", "  ")
	if err != nil { return err }
	return replaceFile(certificatePlanFile(root), data)
}

func replaceFile(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil { return err }
	next := path + ".next"
	if err := os.WriteFile(next, data, 0o600); err != nil { return err }
	return os.Rename(next, path)
}

// certificateDue: missing, for another address, or a month from running out.
func certificateDue(root, domain string, now time.Time) bool {
	pair, err := tls.LoadX509KeyPair(filepath.Join(certificateFolder(root), "certificate.pem"), filepath.Join(certificateFolder(root), "key.pem"))
	if err != nil { return true }
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	return err != nil || leaf.VerifyHostname(domain) != nil || leaf.NotAfter.Sub(now) < renewBefore
}

// challengeAnswers are what Let's Encrypt asks this server to say, to prove the
// address leads here.
type challengeAnswers struct {
	mu     sync.Mutex
	values map[string]string
}

func (c *challengeAnswers) set(token, answer string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.values == nil { c.values = map[string]string{} }
	if answer == "" { delete(c.values, token) } else { c.values[token] = answer }
}

func (c *challengeAnswers) serve(response http.ResponseWriter, request *http.Request) bool {
	token, ok := strings.CutPrefix(request.URL.Path, challengePath)
	if !ok { return false }
	c.mu.Lock()
	answer := c.values[token]
	c.mu.Unlock()
	if answer == "" { return false }
	response.Header().Set("Content-Type", "text/plain")
	response.Header().Set("Cache-Control", "no-store")
	_, _ = response.Write([]byte(answer))
	return true
}

func (h *host) keepCertificate(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		h.renewCertificate(ctx, time.Now())
		select {
		case <-ctx.Done(): return
		case <-ticker.C:
		}
	}
}

func (h *host) renewCertificate(ctx context.Context, now time.Time) {
	plan, err := readCertificatePlan(h.root)
	if err != nil || !plan.Automatic { return }
	origin, err := url.Parse(h.origin)
	if err != nil || origin.Hostname() == "" { return }
	domain := strings.ToLower(origin.Hostname())
	if !plan.Ask {
		if !certificateDue(h.root, domain, now) { return }
		// Let's Encrypt allows few failures an hour; twice a day is plenty.
		if tried, err := time.Parse(time.RFC3339, plan.TriedAt); err == nil && now.Sub(tried) < 12*time.Hour { return }
	}
	expires, err := h.orderCertificate(ctx, plan, domain)
	problem := ""
	if err != nil { problem = err.Error(); log.Printf("Certificate for %s: %v", domain, err) } else { log.Printf("Certificate for %s is valid until %s.", domain, expires.Format("2006-01-02")) }
	if err := saveCertificatePlan(h.root, func(plan *certificatePlan) {
		plan.Ask, plan.Domain, plan.TriedAt, plan.Error = false, domain, now.UTC().Format(time.RFC3339), problem
		if problem == "" { plan.ExpiresAt = expires.UTC().Format(time.RFC3339) }
	}); err != nil { log.Printf("Certificate status could not be saved: %v", err) }
}

func (h *host) orderCertificate(ctx context.Context, plan certificatePlan, domain string) (time.Time, error) {
	if net.ParseIP(domain) != nil || !strings.Contains(domain, ".") || strings.HasSuffix(domain, ".local") { return time.Time{}, errors.New("certificates need a public web address") }
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	// Port 80 is only open while the address is being checked. When something
	// else has it, like a proxy that leads here, the web port answers as well.
	if listener, err := net.Listen("tcp", ":80"); err == nil {
		server := &http.Server{ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
			if !h.challenges.serve(response, request) { http.NotFound(response, request) }
		})}
		go func() { _ = server.Serve(listener) }()
		defer server.Close()
	}
	directory := plan.Directory
	if directory == "" { directory = letsEncryptDirectory }
	client := &acmeClient{directoryURL: directory, http: &http.Client{Timeout: 30 * time.Second}, keyFile: filepath.Join(certificateFolder(h.root), "account.pem")}
	chain, key, err := client.obtain(ctx, domain, plan.Email, h.challenges.set)
	if err != nil { return time.Time{}, err }
	pair, err := tls.X509KeyPair(chain, key)
	if err != nil { return time.Time{}, fmt.Errorf("the certificate that came back doesn't work: %w", err) }
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil { return time.Time{}, err }
	if err := leaf.VerifyHostname(domain); err != nil { return time.Time{}, err }
	if err := replaceFile(filepath.Join(certificateFolder(h.root), "key.pem"), key); err != nil { return time.Time{}, err }
	if err := replaceFile(filepath.Join(certificateFolder(h.root), "certificate.pem"), chain); err != nil { return time.Time{}, err }
	return leaf.NotAfter, nil
}
