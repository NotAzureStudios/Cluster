package main

// The two things the Manager looks up online itself, so they work when Cluster
// is down: what a release changed, and whether this server can be reached.
import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

var releaseBookkeeping = regexp.MustCompile(`(?i)^(release|merge|chore|ci|tests?)\b`)

// releaseChanges lists what's new after one version up to another, newest first.
// It's only shown; the signed feed decides what can be installed.
func releaseChanges(installed, release string) []string {
	client := &http.Client{Timeout: 8 * time.Second}
	request, err := http.NewRequest(http.MethodGet, "https://api.github.com/repos/NotAzureStudios/Cluster/releases?per_page=30", nil)
	if err != nil { return nil }
	request.Header.Set("Accept", "application/vnd.github+json")
	request.Header.Set("User-Agent", "ClusterServer/"+version)
	response, err := client.Do(request)
	if err != nil { return nil }
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 4*1024*1024))
	if err != nil || response.StatusCode != http.StatusOK { return nil }
	return changesBetween(data, installed, release, 6)
}

func changesBetween(releases []byte, installed, release string, most int) []string {
	var published []struct {
		TagName string `json:"tag_name"`
		Body    string `json:"body"`
		Draft   bool   `json:"draft"`
	}
	if json.Unmarshal(releases, &published) != nil { return nil }
	from, _ := serverUpdateSequence(installed, "main")
	until, ok := serverUpdateSequence(release, "main")
	if !ok { return nil }
	var changes []string
	for _, entry := range published {
		sequence, valid := serverUpdateSequence(strings.TrimPrefix(entry.TagName, "v"), "main")
		if !valid || entry.Draft || !strings.HasPrefix(entry.TagName, "v") || sequence <= from || sequence > until { continue }
		for _, line := range strings.Split(entry.Body, "\n") {
			line = strings.TrimSpace(line)
			change, bullet := strings.CutPrefix(line, "- ")
			if !bullet || change == "" || releaseBookkeeping.MatchString(change) { continue }
			if len(changes) == most { return append(changes, "and more") }
			changes = append(changes, clipText(change, 110))
		}
	}
	return changes
}

func clipText(text string, length int) string {
	runes := []rune(text)
	if len(runes) <= length { return text }
	return string(runes[:length-1]) + "…"
}

// outsideAnswer matches the one in server-overview.ts.
func outsideAnswer(host string, status int) string {
	switch {
	case status == 401 || status == 403 || status == 429: return fmt.Sprintf("%s turned the check away (%d). It may still work for people.", host, status)
	case status >= 500: return fmt.Sprintf("%s is there, but it can't reach this server (%d).", host, status)
	case status == 200: return host + " answered, but not from this server."
	}
	return fmt.Sprintf("%s answered, but not from this server (%d).", host, status)
}

func testOutsideAccess(address string, now time.Time) accessCheck {
	check := accessCheck{State: "warn", CheckedAt: now}
	target, err := url.Parse(address)
	if err != nil || target.Hostname() == "" { check.Problem = "The public address isn't valid."; return check }
	host := target.Hostname()
	client := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Get(strings.TrimRight(address, "/") + "/health")
	if err != nil {
		var dns *net.DNSError
		var certificate *tls.CertificateVerificationError
		switch {
		case errors.As(err, &certificate): check.Problem = host + "'s certificate isn't valid."
		case errors.As(err, &dns): check.Problem = host + " doesn't point anywhere."
		// Many routers can't reach their own public address, so this isn't proof.
		default: check.Problem = host + " didn't answer from this server. It may still work from outside."
		}
		return check
	}
	defer response.Body.Close()
	if response.TLS != nil && len(response.TLS.PeerCertificates) > 0 { check.CertificateExpiresAt = response.TLS.PeerCertificates[0].NotAfter }
	var body struct{ OK bool `json:"ok"` }
	if json.NewDecoder(io.LimitReader(response.Body, 64*1024)).Decode(&body) != nil || !body.OK || response.StatusCode != http.StatusOK {
		check.Problem = outsideAnswer(host, response.StatusCode)
		return check
	}
	if left := check.CertificateExpiresAt.Sub(now); !check.CertificateExpiresAt.IsZero() && left < 14*24*time.Hour {
		check.Problem = fmt.Sprintf("The certificate expires in %s.", plural(max(int(left.Hours()/24), 0), "day"))
		return check
	}
	check.State = "ok"
	return check
}
