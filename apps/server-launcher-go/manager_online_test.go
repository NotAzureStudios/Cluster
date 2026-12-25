package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestWhatsNewCoversEveryVersionBetween(t *testing.T) {
	releases := []byte(`[{"tag_name":"v2.8.1","body":"**Changes**\n\n- Fix A\n- ci: tidy"},{"tag_name":"v2.8.0","body":"- release: Cluster 2.8\r\n- New B"},{"tag_name":"v2.7.0","body":"- Old"},{"tag_name":"server-v2.8.1","body":"- no"},{"tag_name":"v2.9.0","body":"- Later"}]`)
	if got := strings.Join(changesBetween(releases, "2.7.0", "2.8.1", 6), ","); got != "Fix A,New B" { t.Fatal(got) }
	if got := strings.Join(changesBetween(releases, "2.6.0", "2.9.0", 2), ","); got != "Fix A,New B,and more" { t.Fatal(got) }
	if changesBetween([]byte("not json"), "2.7.0", "2.8.1", 6) != nil || changesBetween(releases, "2.7.0", "newest", 6) != nil { t.Fatal("nothing to show") }
}

func TestOutsideAccessKnowsThisServerFromAnother(t *testing.T) {
	answer := `{"ok":true}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" { http.NotFound(w, r); return }
		_, _ = w.Write([]byte(answer))
	}))
	defer server.Close()
	if check := testOutsideAccess(server.URL+"/", time.Now()); check.State != "ok" || check.Problem != "" { t.Fatalf("%+v", check) }
	answer = "<html>router</html>"
	if check := testOutsideAccess(server.URL, time.Now()); !strings.Contains(check.Problem, "not from this server") { t.Fatalf("%+v", check) }
	server.Close()
	if check := testOutsideAccess(server.URL, time.Now()); !strings.Contains(check.Problem, "may still work from outside") { t.Fatalf("%+v", check) }
	secure := httptest.NewTLSServer(http.NotFoundHandler())
	defer secure.Close()
	if check := testOutsideAccess(secure.URL, time.Now()); !strings.Contains(check.Problem, "certificate isn't valid") { t.Fatalf("%+v", check) }
}

func TestAFailedStartIsExplainedFromTheLog(t *testing.T) {
	for log, want := range map[string]string{
		"2026-12-25T09:00:00Z Native service starting\n2026-12-25T09:00:01Z Application preparation failed: the database is damaged\n": "The database is damaged",
		"2026-12-25T09:00:00Z Native service starting\n2026-12-25T09:00:01Z API and web readiness confirmed\n2026-12-25T09:10:00Z SCM stop requested; draining host\n2026-12-25T09:10:01Z Host drained\n": "",
		"2026-12-25T09:00:00Z Service preflight blocked: x\n2026-12-25T10:00:00Z Native service starting\n2026-12-25T10:00:10Z API and web readiness confirmed\n": "",
	} {
		path := t.TempDir() + "/windows-service.log"
		writeTestFile(t, path, log)
		if got := serviceFailure(path); got != want { t.Errorf("got %q, want %q", got, want) }
	}
}

func writeTestFile(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(contents), 0600); err != nil { t.Fatal(err) }
}
