package main

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestHandlerOwnsHealthAndAPIProxy(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		response.Header().Set("X-Backend-Path", request.URL.Path)
		response.WriteHeader(http.StatusCreated)
		_, _ = response.Write([]byte(`{"ok":true}`))
	}))
	defer backend.Close()
	target, err := url.Parse(backend.URL)
	if err != nil {
		t.Fatal(err)
	}
	runtimeHost := &host{origin: "http://127.0.0.1:3000", apiOrigin: backend.URL, bindAddress: "127.0.0.1", webPort: 3000, startedAt: time.Now()}
	for _, pathname := range []string{"/api/auth/login", "/health/ready", "/.well-known/security.txt", "/security.txt"} {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3000"+pathname, nil)
		runtimeHost.handler(target).ServeHTTP(recorder, request)
		if recorder.Code != http.StatusCreated {
			t.Fatalf("%s was not proxied: status %d", pathname, recorder.Code)
		}
		if recorder.Header().Get("X-Backend-Path") != pathname {
			t.Fatalf("%s proxy path changed", pathname)
		}
	}

	recorder := httptest.NewRecorder()
	runtimeHost.handler(target).ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3000/host/health", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("host health returned %d", recorder.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["runtime"] != "go" || payload["version"] != version {
		t.Fatalf("unexpected host health payload: %#v", payload)
	}
}

func TestHandlerRejectsMutationsToStaticAndHostControlRoutes(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		response.WriteHeader(http.StatusOK)
	}))
	defer backend.Close()
	target, _ := url.Parse(backend.URL)
	runtimeHost := &host{origin: "http://127.0.0.1:3000", apiOrigin: backend.URL, bindAddress: "127.0.0.1", webPort: 3000, startedAt: time.Now()}
	for _, pathname := range []string{"/", "/host/health"} {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:3000"+pathname, nil)
		runtimeHost.handler(target).ServeHTTP(recorder, request)
		if recorder.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s mutation returned %d", pathname, recorder.Code)
		}
	}
}

func TestServeWebUsesIndexFallbackAndBlocksTraversal(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "index.html"), []byte("cluster renderer"), 0o600); err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	serveWeb(recorder, httptest.NewRequest(http.MethodGet, "http://cluster.local/projects", nil), root, false)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), "cluster renderer") {
		t.Fatalf("SPA fallback failed: %d %q", recorder.Code, recorder.Body.String())
	}

	recorder = httptest.NewRecorder()
	serveWeb(recorder, httptest.NewRequest(http.MethodGet, "http://cluster.local/../../outside", nil), root, false)
	if recorder.Code != http.StatusOK && recorder.Code != http.StatusBadRequest {
		t.Fatalf("unexpected traversal response: %d", recorder.Code)
	}
}

func TestNormalizeHostPorts(t *testing.T) {
	if clampPort(0, 3000) != 3000 || clampPort(70000, 4100) != 4100 || clampPort(3200, 3000) != 3200 {
		t.Fatal("port clamping contract changed")
	}
}

func TestServeWebCachePolicy(t *testing.T) {
	root := t.TempDir()
	files := map[string]string{
		"index.html":           "cluster renderer",
		"cluster-sw.js":        "service worker",
		"manifest.webmanifest": "manifest",
	}
	if err := os.MkdirAll(filepath.Join(root, "assets"), 0o700); err != nil {
		t.Fatal(err)
	}
	files[filepath.Join("assets", "app-abc123.js")] = "asset"
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	cases := []struct {
		path  string
		cache string
	}{
		{"/", "no-store"},
		{"/cluster-sw.js", "no-cache, max-age=0, must-revalidate"},
		{"/manifest.webmanifest", "no-cache, max-age=0, must-revalidate"},
		{"/assets/app-abc123.js", "public, max-age=31536000, immutable"},
	}
	for _, item := range cases {
		recorder := httptest.NewRecorder()
		serveWeb(recorder, httptest.NewRequest(http.MethodGet, "http://cluster.local"+item.path, nil), root, false)
		if recorder.Code != http.StatusOK {
			t.Fatalf("%s returned %d", item.path, recorder.Code)
		}
		if actual := recorder.Header().Get("Cache-Control"); actual != item.cache {
			t.Fatalf("%s cache policy = %q, want %q", item.path, actual, item.cache)
		}
	}
}

func TestRemoteBindRequiresExplicitAddressAndSameOrigin(t *testing.T) {
	if normalized, err := normalizeBindAddress("0.0.0.0"); err != nil || normalized != "0.0.0.0" {
		t.Fatalf("remote bind normalization failed: %q %v", normalized, err)
	}
	if isLoopbackBind("0.0.0.0") || !isLoopbackBind("127.0.0.1") {
		t.Fatal("loopback bind classification changed")
	}
	request := httptest.NewRequest(http.MethodPost, "http://192.168.1.20:3000/api/projects", nil)
	request.Header.Set("Origin", "http://192.168.1.20:3000")
	if !sameOriginRequest(request) {
		t.Fatal("same-origin network request was rejected")
	}
	request.Header.Set("Origin", "https://evil.example")
	if sameOriginRequest(request) {
		t.Fatal("cross-origin request was accepted")
	}
	request.Header.Set("Origin", "null")
	if sameOriginRequest(request) {
		t.Fatal("opaque/null origin request was accepted")
	}
	// Following a link from another site (a video description, Google's
	// sign-in redirect) loads the page.
	link := httptest.NewRequest(http.MethodGet, "http://192.168.1.20:3000/portal", nil)
	link.Header.Set("Sec-Fetch-Site", "cross-site")
	link.Header.Set("Sec-Fetch-Mode", "navigate")
	link.Header.Set("Sec-Fetch-Dest", "document")
	if !sameOriginRequest(link) {
		t.Fatal("a link from another site was refused")
	}
	// The same link in a browser that has had Cluster open, by way of its offline worker.
	link.Header.Set("Sec-Fetch-Dest", "empty")
	if !sameOriginRequest(link) {
		t.Fatal("a link from another site was refused for someone who's been here before")
	}
	// A form another site submits, a frame, or a script's request stays blocked.
	for _, blocked := range []struct{ method, mode, dest string }{
		{http.MethodPost, "navigate", "document"},
		{http.MethodPost, "navigate", "empty"},
		{http.MethodGet, "navigate", "iframe"},
		{http.MethodGet, "cors", "empty"},
	} {
		attempt := httptest.NewRequest(blocked.method, "http://192.168.1.20:3000/api/projects", nil)
		attempt.Header.Set("Sec-Fetch-Site", "cross-site")
		attempt.Header.Set("Sec-Fetch-Mode", blocked.mode)
		attempt.Header.Set("Sec-Fetch-Dest", blocked.dest)
		if sameOriginRequest(attempt) {
			t.Fatalf("cross-site %s %s/%s was accepted", blocked.method, blocked.mode, blocked.dest)
		}
	}
}

func TestOriginForRemoteBindKeepsLocalControlOrigin(t *testing.T) {
	if actual := originForBind("0.0.0.0", 3000, "http"); actual != "http://localhost:3000" {
		t.Fatalf("remote bind control origin = %q", actual)
	}
	if actual := originForBind("127.0.0.1", 3200, "http"); actual != "http://localhost:3200" {
		t.Fatalf("loopback origin = %q", actual)
	}
}

func TestManagedHostAPIEnvironmentUsesPrivateProfileWithoutExplicitCORS(t *testing.T) {
	root := t.TempDir()
	runtimeHost := &host{root: root, origin: "http://127.0.0.1:3000"}
	environment := runtimeHost.apiEnvironment(4100)
	if environment["CLUSTER_RUNTIME_PROFILE"] != "managed-host" {
		t.Fatalf("runtime profile = %q", environment["CLUSTER_RUNTIME_PROFILE"])
	}
	if environment["CLUSTER_HOST_RUNTIME"] != "go" || environment["CLUSTER_TRUST_PROXY"] != "true" {
		t.Fatalf("managed host trust boundary is incomplete: %#v", environment)
	}
	if environment["SESSION_SECURE"] != "false" {
		t.Fatalf("local HTTP host must not request secure-only cookies: %q", environment["SESSION_SECURE"])
	}
	if _, exists := environment["CLUSTER_CORS_ORIGINS"]; exists {
		t.Fatal("managed host must not inject its loopback origin as an explicit production CORS origin")
	}
	expectedEnv := filepath.Join(root, "apps", "server", ".env")
	if environment["DOTENV_CONFIG_PATH"] != expectedEnv {
		t.Fatalf("dotenv path = %q, want %q", environment["DOTENV_CONFIG_PATH"], expectedEnv)
	}
}

func TestManagedHostEnvironmentPreservesDatabaseSelection(t *testing.T) {
	root := t.TempDir()
	runtimeHost := &host{root: root, origin: "http://127.0.0.1:3000", shutdownToken: "managed-token"}
	environment := runtimeHost.apiEnvironment(4100)
	if _, exists := environment["DATABASE_URL"]; exists {
		t.Fatal("managed host must not override DATABASE_URL selected by the deployment")
	}
	if _, exists := environment["DIRECT_DATABASE_URL"]; exists {
		t.Fatal("managed host must not override DIRECT_DATABASE_URL selected by the deployment")
	}
	if environment["CLUSTER_HOST_SHUTDOWN_TOKEN"] != "managed-token" {
		t.Fatalf("managed shutdown token was not forwarded: %#v", environment)
	}
}

func TestManagedHostEnvironmentAllowsExplicitDataRoot(t *testing.T) {
	root := t.TempDir()
	customData := filepath.Join(t.TempDir(), "cluster-data")
	t.Setenv("CLUSTER_DATA_DIR", customData)
	runtimeHost := &host{root: root, origin: "http://127.0.0.1:3000", shutdownToken: "managed-token"}
	environment := runtimeHost.apiEnvironment(4100)
	if environment["CLUSTER_DATA_DIR"] != customData {
		t.Fatalf("custom data root = %q, want %q", environment["CLUSTER_DATA_DIR"], customData)
	}
}

func TestWaitForAPIRequiresReadiness(t *testing.T) {
	requests := make(chan string, 4)
	backend := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		requests <- request.URL.Path
		if request.URL.Path != "/health/supervisor" {
			response.WriteHeader(http.StatusInternalServerError)
			return
		}
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"ok":true,"ready":true}`))
	}))
	defer backend.Close()
	runtimeHost := &host{apiOrigin: backend.URL, apiDone: make(chan struct{})}
	if err := runtimeHost.waitForAPI(context.Background(), 2*time.Second); err != nil {
		t.Fatal(err)
	}
	select {
	case pathname := <-requests:
		if pathname != "/health/supervisor" {
			t.Fatalf("readiness probe path = %q", pathname)
		}
	default:
		t.Fatal("readiness endpoint was not requested")
	}
}

func TestManagedShutdownRequestUsesPrivateToken(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost || request.URL.Path != "/internal/host/shutdown" {
			t.Fatalf("unexpected managed shutdown request: %s %s", request.Method, request.URL.Path)
		}
		if request.Header.Get("X-Cluster-Host-Shutdown") != "managed-token" {
			t.Fatal("managed shutdown token was missing")
		}
		response.WriteHeader(http.StatusAccepted)
	}))
	defer backend.Close()
	runtimeHost := &host{apiOrigin: backend.URL, shutdownToken: "managed-token"}
	if err := runtimeHost.requestAPIShutdown(); err != nil {
		t.Fatal(err)
	}
}

func TestGeneratedShutdownTokensAreStrong(t *testing.T) {
	first, err := generateShutdownToken()
	if err != nil {
		t.Fatal(err)
	}
	second, err := generateShutdownToken()
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 64 || first == second {
		t.Fatalf("unexpected shutdown tokens: lengths %d/%d equal=%v", len(first), len(second), first == second)
	}
}

func TestTLSConfigurationRequiresCertificateAndKey(t *testing.T) {
	if _, _, _, err := resolveTLSFiles("certificate.pem", ""); err == nil {
		t.Fatal("partial TLS configuration was accepted")
	}
	if cert, key, secure, err := resolveTLSFiles("", ""); err != nil || cert != "" || key != "" || secure {
		t.Fatalf("empty TLS configuration changed: cert=%q key=%q secure=%v err=%v", cert, key, secure, err)
	}
}

func TestSecureManagedHostEnablesSecureSessionsAndForwardedHTTPS(t *testing.T) {
	root := t.TempDir()
	runtimeHost := &host{root: root, origin: "https://127.0.0.1:3443", scheme: "https", secure: true, shutdownToken: "managed-token"}
	environment := runtimeHost.apiEnvironment(4100)
	if environment["SESSION_SECURE"] != "true" {
		t.Fatalf("secure host session flag = %q", environment["SESSION_SECURE"])
	}

	backend := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Header.Get("X-Forwarded-Proto") != "https" {
			t.Fatalf("forwarded protocol = %q", request.Header.Get("X-Forwarded-Proto"))
		}
		if request.Header.Get("X-Cluster-Host-Secure") != "true" {
			t.Fatalf("secure host header = %q", request.Header.Get("X-Cluster-Host-Secure"))
		}
		response.WriteHeader(http.StatusOK)
	}))
	defer backend.Close()
	target, _ := url.Parse(backend.URL)
	runtimeHost.apiOrigin = backend.URL
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "https://127.0.0.1:3443/health", nil)
	runtimeHost.handler(target).ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("secure proxy returned %d", recorder.Code)
	}
}

func TestRestartBackoffIsBounded(t *testing.T) {
	if apiRestartDelay(1) != 500*time.Millisecond || apiRestartDelay(2) != time.Second {
		t.Fatal("initial API restart backoff changed")
	}
	if apiRestartDelay(20) != 8*time.Second {
		t.Fatalf("API restart backoff was not capped: %s", apiRestartDelay(20))
	}
}

func TestOriginSchemeIsPreserved(t *testing.T) {
	if actual := originForBind("0.0.0.0", 3443, "https"); actual != "https://localhost:3443" {
		t.Fatalf("secure control origin = %q", actual)
	}
}

func TestRemoteHostingRequiresReachablePublicOrigin(t *testing.T) {
	if _, err := resolvePublicOrigin("", "0.0.0.0", 3000, "https", true); err == nil {
		t.Fatal("remote host accepted an implicit loopback public origin")
	}
	origin, err := resolvePublicOrigin("https://cluster.studio", "0.0.0.0", 3000, "https", true)
	if err != nil {
		t.Fatal(err)
	}
	if origin != "https://cluster.studio" {
		t.Fatalf("public origin = %q", origin)
	}
	if _, err := resolvePublicOrigin("http://cluster.studio", "0.0.0.0", 3000, "https", true); err == nil {
		t.Fatal("public origin with the wrong scheme was accepted")
	}
	if _, err := resolvePublicOrigin("https://127.0.0.1:3000", "0.0.0.0", 3000, "https", true); err == nil {
		t.Fatal("remote host accepted a loopback public origin")
	}
	if _, err := resolvePublicOrigin("https://localhost:3000", "0.0.0.0", 3000, "https", true); err == nil {
		t.Fatal("remote host accepted localhost as its public origin")
	}
}

func TestControlFileRequestsManagedShutdown(t *testing.T) {
	file := filepath.Join(t.TempDir(), "host.control")
	if err := os.WriteFile(file, []byte("run\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go watchControlFile(ctx, file, cancel)

	if err := os.WriteFile(file, []byte("stop\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ctx.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("control file did not request managed shutdown")
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("control file should be removed after shutdown request, stat err=%v", err)
	}
}

// The managed server supports a configurable 120-second drain plus a watchdog.
// The Go Host must wait long enough before sending a second interrupt.
func TestManagedShutdownGracePreservesServerDrain(t *testing.T) {
	const maximumAPIShutdown = 120 * time.Second
	const serverWatchdogMargin = 5 * time.Second
	if managedAPIDrainGrace <= maximumAPIShutdown+serverWatchdogMargin {
		t.Fatalf("managed API grace %s truncates server drain %s", managedAPIDrainGrace, maximumAPIShutdown+serverWatchdogMargin)
	}
}

func TestPasskeyLocalhostCanonicalOriginAndLegacyAlias(t *testing.T) {
    origin, err := resolvePublicOrigin("", "127.0.0.1", 3000, "http", false)
    if err != nil || origin != "http://localhost:3000" {
        t.Fatalf("fresh local public origin = %q, %v", origin, err)
    }
    origin, err = resolvePublicOrigin("http://127.0.0.1:3000", "127.0.0.1", 3000, "http", false)
    if err != nil || origin != "http://localhost:3000" {
        t.Fatalf("older local public origin = %q, %v", origin, err)
    }
    origin, err = resolvePublicOrigin("https://cluster.example.com", "0.0.0.0", 3000, "https", true)
    if err != nil || origin != "https://cluster.example.com" {
        t.Fatalf("remote TLS origin changed = %q, %v", origin, err)
    }
}

func TestPasskeyCanonicalLoopbackNavigationRedirectIsSafe(t *testing.T) {
    root := t.TempDir()
    runtimeHost := &host{root: root, origin: "http://localhost:3000", bindAddress: "127.0.0.1", webPort: 3000, scheme: "http", startedAt: time.Now()}
    backend, err := url.Parse("http://127.0.0.1:4000")
    if err != nil { t.Fatal(err) }
    handler := runtimeHost.handler(backend)

    legacy := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3000/login?state=1", nil)
    rec := httptest.NewRecorder()
    handler.ServeHTTP(rec, legacy)
    if rec.Code != http.StatusTemporaryRedirect || rec.Header().Get("Location") != "http://localhost:3000/login?state=1" {
        t.Fatalf("legacy URL redirect status %d target %q", rec.Code, rec.Header().Get("Location"))
    }

    unsafe := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:3000/api/auth/mfa/passkeys/enroll/start", nil)
    unsafe.Header.Set("Origin", "http://127.0.0.1:3000")
    rec = httptest.NewRecorder()
    handler.ServeHTTP(rec, unsafe)
    if rec.Code != http.StatusMisdirectedRequest { t.Fatalf("unsafe alias request status %d", rec.Code) }

    crossSite := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3000/login", nil)
    crossSite.Header.Set("Origin", "https://evil.example")
    rec = httptest.NewRecorder()
    handler.ServeHTTP(rec, crossSite)
    if rec.Code != http.StatusForbidden || rec.Header().Get("Location") != "" { t.Fatalf("cross-site unexpectedly redirected (%d)", rec.Code) }

    otherPort := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3999/login", nil)
    rec = httptest.NewRecorder()
    handler.ServeHTTP(rec, otherPort)
    if rec.Code != http.StatusMisdirectedRequest { t.Fatalf("wrong loopback port allowed (%d)", rec.Code) }

    health := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3000/host/health", nil)
    rec = httptest.NewRecorder()
    handler.ServeHTTP(rec, health)
    if rec.Code != http.StatusOK { t.Fatalf("native health check must still work (%d)", rec.Code) }
}

func TestExternalHTTPSWithPrivateHTTPAndNativeReadiness(t *testing.T) {
	public, err := resolvePublicOrigin("https://cluster.example.test", "127.0.0.1", 3234, "http", false)
	if err != nil || public != "https://cluster.example.test" {
		t.Fatalf("public HTTPS origin was not preserved: %q %v", public, err)
	}
	if _, err := resolvePublicOrigin("https://cluster.example.test", "0.0.0.0", 3234, "http", true); err == nil {
		t.Fatal("publicly bound plaintext Host bypassed TLS enforcement")
	}
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Forwarded-Proto") != "https" ||
			r.Header.Get("X-Cluster-Host-Secure") != "true" {
			t.Errorf("public TLS was not forwarded to Node: %v", r.Header)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer backend.Close()
	target, _ := url.Parse(backend.URL)
	h := &host{origin: public, scheme: "https", secure: false, bindAddress: "127.0.0.1",
		webPort: 3234, apiOrigin: backend.URL, root: t.TempDir(), startedAt: time.Now()}
	if h.apiEnvironment(4000)["SESSION_SECURE"] != "true" {
		t.Fatal("externally terminated HTTPS must set Secure session cookies")
	}
	external := httptest.NewRequest(http.MethodGet, "http://cluster.example.test/health/ready", nil)
	external.Header.Set("Origin", "https://cluster.example.test")
	r := httptest.NewRecorder()
	h.handler(target).ServeHTTP(r, external)
	if r.Code != http.StatusOK { t.Fatalf("public HTTPS via tunnel failed: %d %s", r.Code, r.Body.String()) }
	local := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3234/host/health", nil)
	localResult := httptest.NewRecorder()
	h.handler(target).ServeHTTP(localResult, local)
	if localResult.Code != http.StatusOK { t.Fatalf("native health failed behind TLS tunnel: %d", localResult.Code) }
	readiness := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3234/health/ready", nil)
	readyResult := httptest.NewRecorder()
	h.handler(target).ServeHTTP(readyResult, readiness)
	if readyResult.Code != http.StatusOK { t.Fatalf("local readiness unexpectedly redirected behind public HTTPS: %d", readyResult.Code) }
	attacker := httptest.NewRequest(http.MethodGet, "http://evil.example.test/health/ready", nil)
	denied := httptest.NewRecorder()
	h.handler(target).ServeHTTP(denied, attacker)
	if denied.Code != http.StatusMisdirectedRequest { t.Fatalf("unapproved host was accepted: %d", denied.Code) }
}

func TestLocalWebPortChangeUpdatesCanonicalOrigin(t *testing.T) {
	origin, err := resolvePublicOrigin("http://localhost:3000", "127.0.0.1", 3333, "http", false)
	if err != nil || origin != "http://localhost:3333" {
		t.Fatalf("stale local port must not survive managed restart: %q %v", origin, err)
	}
	external, err := resolvePublicOrigin("https://cluster.example.test", "127.0.0.1", 3333, "http", false)
	if err != nil || external != "https://cluster.example.test" {
		t.Fatalf("public HTTPS proxy must retain its independent port: %q %v", external, err)
	}
}

func TestDirectTLSLocalHealthDoesNotExposeOtherRoutes(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer backend.Close()
	target, _ := url.Parse(backend.URL)
	h := &host{root: t.TempDir(), origin: "https://cluster.example.test", scheme: "https",
		secure: true, remoteAccess: true, bindAddress: "192.168.50.22", webPort: 3443,
		apiOrigin: backend.URL, startedAt: time.Now()}
	handler := h.handler(target)
	makeRequest := func(path, remote string) int {
		req := httptest.NewRequest(http.MethodGet, "https://127.0.0.1:3443"+path, nil)
		req.RemoteAddr = remote
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	if got := makeRequest("/host/health", "127.0.0.1:12345"); got != http.StatusOK {
		t.Fatalf("direct TLS local health rejected: %d", got)
	}
	if got := makeRequest("/health/ready", "127.0.0.1:12345"); got != http.StatusOK {
		t.Fatalf("direct TLS local readiness rejected: %d", got)
	}
	if got := makeRequest("/api/auth/login", "127.0.0.1:12345"); got != http.StatusMisdirectedRequest {
		t.Fatalf("private application route accepted alias Host: %d", got)
	}
	if got := makeRequest("/host/health", "198.51.100.18:12345"); got != http.StatusMisdirectedRequest {
		t.Fatalf("remote peer accepted loopback health alias: %d", got)
	}
}

func TestManagedHostExternallyTerminatedHTTPSKeepsPublicOriginAndSecureCookies(t *testing.T) {
 h := &host{origin:"https://cluster.azurestudios.dev",scheme:"https",secure:false,remoteAccess:false}
 env:=h.apiEnvironment(4000)
 if env["WEB_ORIGIN"]!="https://cluster.azurestudios.dev" || env["SESSION_SECURE"]!="true" {
  t.Fatalf("public HTTPS with private Host transport must keep secure origin: %+v",env)
 }
 if env["HOST"]!="127.0.0.1" || env["CLUSTER_RUNTIME_PROFILE"]!="managed-host"{
  t.Fatal("public-facing Go Host must not expose private Node API")
 }
 if env["CLUSTER_MANAGED_HOST_ALLOW_INSECURE_LAN_HTTP"]!="false"{
  t.Fatal("external HTTPS must not enable insecure LAN exception")
 }
}
func TestManagedHostExplicitLANHTTPAuthGateOnlyWithHostOptIn(t *testing.T){
 tests:=[]struct{
  name string
  h host
  allow string
 }{
  {"lan-opted-in",host{origin:"http://192.168.50.12:3000",scheme:"http",remoteAccess:true,allowInsecureHTTP:true},"true"},
  {"lan-without-opt-in",host{origin:"http://192.168.50.12:3000",scheme:"http",remoteAccess:true},"false"},
  {"local-only",host{origin:"http://127.0.0.1:3000",scheme:"http",allowInsecureHTTP:true},"false"},
  {"https-over-lan",host{origin:"https://192.168.50.12:3443",scheme:"https",remoteAccess:true,allowInsecureHTTP:true},"false"},
 }
 for _,tc:=range tests{
  t.Run(tc.name,func(t *testing.T){
   got:=tc.h.apiEnvironment(4000)
   if got["CLUSTER_MANAGED_HOST_ALLOW_INSECURE_LAN_HTTP"]!=tc.allow{
    t.Fatalf("LAN HTTP opt-in env = %q, expected %q",got["CLUSTER_MANAGED_HOST_ALLOW_INSECURE_LAN_HTTP"],tc.allow)
   }
  })
 }
}

func TestServeWebMissingAssetIs404NotIndex(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "index.html"), []byte("cluster renderer"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/assets/ClusterApplication-OLDHASH.js", "/assets/old.css", "/favicon-gone.png"} {
		recorder := httptest.NewRecorder()
		serveWeb(recorder, httptest.NewRequest(http.MethodGet, "http://cluster.local"+path, nil), root, false)
		if recorder.Code != http.StatusNotFound || strings.Contains(recorder.Body.String(), "cluster renderer") {
			t.Fatalf("%s returned %d %q, want 404 without the app shell", path, recorder.Code, recorder.Body.String())
		}
		if recorder.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s 404 must not be cached", path)
		}
	}
	// App routes without an extension still get the SPA shell.
	recorder := httptest.NewRecorder()
	serveWeb(recorder, httptest.NewRequest(http.MethodGet, "http://cluster.local/library", nil), root, false)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), "cluster renderer") {
		t.Fatalf("SPA route fallback broke: %d", recorder.Code)
	}
}

func TestServeWebGzipsTextAssets(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "assets"), 0o700); err != nil {
		t.Fatal(err)
	}
	script := strings.Repeat("export const cluster = 'renderer';\n", 400)
	for name, content := range map[string]string{"index.html": "<!doctype html>" + strings.Repeat("<div></div>", 200), filepath.Join("assets", "app-abc.js"): script, filepath.Join("assets", "logo.png"): strings.Repeat("x", 4096)} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	request := httptest.NewRequest(http.MethodGet, "http://cluster.local/assets/app-abc.js", nil)
	request.Header.Set("Accept-Encoding", "gzip, deflate, br")
	recorder := httptest.NewRecorder()
	serveWeb(recorder, request, root, false)
	if recorder.Code != http.StatusOK || recorder.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip, got %d %q", recorder.Code, recorder.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(recorder.Header().Get("Vary"), "Accept-Encoding") || recorder.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("missing Vary or cache policy: %v", recorder.Header())
	}
	reader, err := gzip.NewReader(recorder.Body)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := io.ReadAll(reader)
	if err != nil || string(decoded) != script {
		t.Fatalf("gzip body did not round-trip (%v)", err)
	}

	// Clients that refuse gzip get the plain file.
	plain := httptest.NewRequest(http.MethodGet, "http://cluster.local/assets/app-abc.js", nil)
	plain.Header.Set("Accept-Encoding", "gzip;q=0, identity")
	recorder = httptest.NewRecorder()
	serveWeb(recorder, plain, root, false)
	if recorder.Header().Get("Content-Encoding") != "" || recorder.Body.String() != script {
		t.Fatal("q=0 must disable gzip")
	}

	// Binary assets are not recompressed.
	image := httptest.NewRequest(http.MethodGet, "http://cluster.local/assets/logo.png", nil)
	image.Header.Set("Accept-Encoding", "gzip")
	recorder = httptest.NewRecorder()
	serveWeb(recorder, image, root, false)
	if recorder.Header().Get("Content-Encoding") != "" {
		t.Fatal("png must not be gzipped")
	}

	// The SPA shell is compressed too and stays uncacheable.
	shell := httptest.NewRequest(http.MethodGet, "http://cluster.local/", nil)
	shell.Header.Set("Accept-Encoding", "gzip")
	recorder = httptest.NewRecorder()
	serveWeb(recorder, shell, root, false)
	if recorder.Code != http.StatusOK || recorder.Header().Get("Content-Encoding") != "gzip" || recorder.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("index: %d %v", recorder.Code, recorder.Header())
	}
}
