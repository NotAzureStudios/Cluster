//go:build windows

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

type nativeSettingKind string

const (
	settingText     nativeSettingKind = "text"
	settingNumber   nativeSettingKind = "number"
	settingBoolean  nativeSettingKind = "boolean"
	settingSelect   nativeSettingKind = "select"
	settingSecret   nativeSettingKind = "secret"
	settingTextarea nativeSettingKind = "textarea"
)

type nativeSettingSpec struct {
	Key       string
	Label     string
	Section   string
	Kind      nativeSettingKind
	Default   any
	Options   []string
	Min       *float64
	Max       *float64
	Integer   bool
	Restart   bool
	Sensitive bool
	Help      string
}

func num(v float64) *float64 { return &v }

// Only what's needed when the web app can't be opened: how to reach Cluster,
// where its data is, and its backups. Everything else is in Admin.
var nativeServerSettings = []nativeSettingSpec{
	{"publicWebUrl", "Web address", "Web address", settingText, "http://localhost:3000", nil, nil, nil, false, true, false, "What people type to open Cluster."},
	{"publicApiUrl", "API address", "Web address", settingText, "http://localhost:3000", nil, nil, nil, false, true, false, "Usually the same as the web address."},
	{"corsOrigins", "Also allow", "Web address", settingTextarea, "http://localhost:3000, http://127.0.0.1:3000", nil, nil, nil, false, true, false, "Separate several with commas."},
	{"trustedProxy", "Behind a reverse proxy", "Web address", settingBoolean, false, []string{"false", "true"}, nil, nil, false, true, false, "On when another server passes requests to this one."},
	{"webPort", "Web port", "Ports", settingNumber, 3000, nil, num(1), num(65535), true, true, false, ""},
	{"serverPort", "API port, this server only", "Ports", settingNumber, 4000, nil, num(1), num(65535), true, true, false, ""},
	{"webHost", "Web listens on", "Ports", settingText, "localhost", nil, nil, nil, false, true, false, "localhost for a proxy on this server, 0.0.0.0 for the whole network."},
	{"serverHost", "API listens on", "Ports", settingText, "127.0.0.1", nil, nil, nil, false, true, false, "Leave at 127.0.0.1."},
	{"webTlsCertFile", "Certificate file", "Certificate", settingText, "", nil, nil, nil, false, true, false, "A PEM file. Leave empty when a proxy handles HTTPS."},
	{"webTlsKeyFile", "Private key file", "Certificate", settingText, "", nil, nil, nil, false, true, false, ""},
	{"allowInsecureLanHttp", "Allow HTTP on this network", "Certificate", settingBoolean, false, []string{"false", "true"}, nil, nil, false, true, false, "Only for a network you trust."},
	{"dataRootOverride", "Data folder", "Storage", settingText, "", nil, nil, nil, false, true, false, "Empty uses the folder beside Cluster."},
	{"uploadRootOverride", "Uploads folder", "Storage", settingText, "", nil, nil, nil, false, true, false, ""},
	{"configFileOverride", "Config file", "Storage", settingText, "", nil, nil, nil, false, true, false, ""},
	{"databaseUrlOverride", "Database address", "Storage", settingSecret, "", nil, nil, nil, false, true, true, "Only for a database Cluster doesn't manage. The saved value isn't shown."},
	{"backupEnabled", "Automatic backups", "Backups", settingBoolean, false, []string{"false", "true"}, nil, nil, false, false, false, ""},
	{"backupFrequency", "How often", "Backups", settingSelect, "daily", []string{"hourly", "daily", "weekly", "monthly", "custom"}, nil, nil, false, false, false, ""},
	{"backupScheduleTime", "Time", "Backups", settingText, "03:00", nil, nil, nil, false, false, false, "24-hour time, like 03:00."},
	{"backupScheduleDaysCsv", "Days", "Backups", settingText, "Mon, Tue, Wed, Thu, Fri", nil, nil, nil, false, false, false, ""},
	{"backupTimezone", "Time zone", "Backups", settingText, "America/New_York", nil, nil, nil, false, false, false, ""},
	{"backupRetentionDays", "Keep for (days)", "Backups", settingNumber, 14, nil, num(1), num(3650), true, false, false, ""},
	{"backupVerifyAfterCreate", "Check each backup", "Backups", settingBoolean, true, []string{"false", "true"}, nil, nil, false, false, false, ""},
}

func nativeSettingSections() []string {
	result := []string{}
	for _, spec := range nativeServerSettings {
		if len(result) == 0 || result[len(result)-1] != spec.Section { result = append(result, spec.Section) }
	}
	return append(result, "Updates")
}

func nativeSettingsForSection(section string) []nativeSettingSpec {
	if section == "Updates" {
		return []nativeSettingSpec{
			{Key: "native.updateChannel", Label: "Releases", Section: "Updates", Kind: settingSelect, Default: "main", Options: []string{"main", "development"}, Help: "Development installs test releases."},
			{Key: "native.developmentUpdateManifestUrl", Label: "Development feed", Section: "Updates", Kind: settingText, Default: "", Help: "The signed feed's HTTPS address."},
		}
	}
	var result []nativeSettingSpec
	for _, spec := range nativeServerSettings { if spec.Section == section { result = append(result, spec) } }
	return result
}

func findNativeSetting(key string) (nativeSettingSpec, bool) {
	if strings.HasPrefix(key, "native.") {
		for _, section := range []string{"Updates", "Control panel"} {
			for _, spec := range nativeSettingsForSection(section) {
				if spec.Key == key {
					return spec, true
				}
			}
		}
	}
	for _, spec := range nativeServerSettings {
		if spec.Key == key {
			return spec, true
		}
	}
	return nativeSettingSpec{}, false
}

type clusterConfigDisk struct {
	Version         int            `json:"version,omitempty"`
	UpdatedAt       string         `json:"updatedAt,omitempty"`
	SecretPolicy    string         `json:"secretPolicy,omitempty"`
	EncryptionKeyID any            `json:"encryptionKeyId,omitempty"`
	Settings        map[string]any `json:"settings"`
}

func serverConfigPath(root string) string { return clusterConfigFile(root) }

func loadServerConfig(root string) (clusterConfigDisk, error) {
	path := serverConfigPath(root)
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return clusterConfigDisk{Version: 2, SecretPolicy: "server-managed-only", Settings: map[string]any{}}, nil
	}
	if err != nil {
		return clusterConfigDisk{}, err
	}
	var generic map[string]any
	if err := json.Unmarshal(raw, &generic); err != nil {
		return clusterConfigDisk{}, fmt.Errorf("config JSON is invalid: %w", err)
	}
	cfg := clusterConfigDisk{Version: 2, SecretPolicy: "server-managed-only", Settings: map[string]any{}}
	if versionValue, ok := generic["version"].(float64); ok {
		cfg.Version = int(versionValue)
	}
	if value, ok := generic["updatedAt"].(string); ok {
		cfg.UpdatedAt = value
	}
	if value, ok := generic["secretPolicy"].(string); ok {
		cfg.SecretPolicy = value
	}
	cfg.EncryptionKeyID = generic["encryptionKeyId"]
	if nested, ok := generic["settings"].(map[string]any); ok {
		cfg.Settings = nested
	} else {
		// Legacy flat files are accepted because the server itself still migrates them.
		for key, value := range generic {
			if key == "version" || key == "updatedAt" || key == "secretPolicy" || key == "encryptionKeyId" {
				continue
			}
			cfg.Settings[key] = value
		}
	}
	return cfg, nil
}

func saveServerConfig(root string, cfg clusterConfigDisk) error {
	path := serverConfigPath(root)
	if cfg.Settings == nil {
		cfg.Settings = map[string]any{}
	}
	if _, err := parseNativeNetwork(cfg.Settings); err != nil {
		return fmt.Errorf("invalid network settings; existing configuration preserved: %w", err)
	}
	cfg.Version = 2
	cfg.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if cfg.SecretPolicy == "" {
		cfg.SecretPolicy = "server-managed-only"
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	temporary := fmt.Sprintf("%s.tmp-%d", path, os.Getpid())
	if err := os.WriteFile(temporary, append(raw, '\n'), 0o600); err != nil {
		return err
	}
	if err := os.Rename(temporary, path); err != nil {
		_ = os.Remove(temporary)
		return err
	}
	_ = os.Chmod(path, 0o600)
	return nil
}

type nativePanelPreferences struct {
	Configured          bool   `json:"configured"`
	UseInterface        bool   `json:"useInterface"`
	DarkMode            bool   `json:"darkMode"`
	PerformanceView     *bool  `json:"performanceView,omitempty"`
	StartServerOnLaunch bool   `json:"startServerOnLaunch"`
	StartWithWindows    bool   `json:"startWithWindows"`
	AlwaysOnTop         bool   `json:"alwaysOnTop"`
	MinimizeToTray      bool   `json:"minimizeToTray"`
	CloseToTray         bool   `json:"closeToTray"`
	StartMinimized      bool   `json:"startMinimized"`
	DevelopmentUpdateManifestURL string `json:"developmentUpdateManifestUrl"`
	UpdateChannel string `json:"updateChannel"`
}

func nativePerformanceEnabled(prefs nativePanelPreferences) bool {
	return prefs.PerformanceView == nil || *prefs.PerformanceView
}

func nativePanelPreferencesPath(root string) string {
	return filepath.Join(root, "data", "system", "config", "windows-server-ui.json")
}
func loadNativePanelPreferences(root string) nativePanelPreferences {
	raw, err := os.ReadFile(nativePanelPreferencesPath(root))
	if err != nil {
		return nativePanelPreferences{UseInterface: true}
	}
	var prefs nativePanelPreferences
	if json.Unmarshal(raw, &prefs) != nil {
		return nativePanelPreferences{UseInterface: true}
	}
	if prefs.UpdateChannel != "main" && prefs.UpdateChannel != "development" {
		prefs.UpdateChannel = "main"
	}
	if !prefs.Configured {
		// v0.450 only stored the update URL. Preserve it while making the next
		// launch ask for a mode before any server/bootstrap work begins.
		prefs.UseInterface = true
	}
	return prefs
}
func saveNativePanelPreferences(root string, prefs nativePanelPreferences) error {
	path := nativePanelPreferencesPath(root)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, _ := json.MarshalIndent(prefs, "", "  ")
	return os.WriteFile(path, append(raw, '\n'), 0o600)
}

func settingDisplayValue(root string, spec nativeSettingSpec) (string, bool, error) {
	if strings.HasPrefix(spec.Key, "native.") {
		prefs := loadNativePanelPreferences(root)
		switch spec.Key {
		case "native.updateChannel":
			return prefs.UpdateChannel, prefs.UpdateChannel != "", nil
		case "native.developmentUpdateManifestUrl":
			return prefs.DevelopmentUpdateManifestURL, prefs.DevelopmentUpdateManifestURL != "", nil
		}
	}
	cfg, err := loadServerConfig(root)
	if err != nil {
		return "", false, err
	}
	value, exists := cfg.Settings[spec.Key]
	if !exists {
		value = spec.Default
	}
	if spec.Sensitive {
		if exists && strings.TrimSpace(fmt.Sprint(value)) != "" {
			return "", true, nil
		}
		return "", false, nil
	}
	switch typed := value.(type) {
	case bool:
		return strconv.FormatBool(typed), exists, nil
	case float64:
		if typed == float64(int64(typed)) {
			return strconv.FormatInt(int64(typed), 10), exists, nil
		}
		return strconv.FormatFloat(typed, 'f', -1, 64), exists, nil
	case nil:
		return "", exists, nil
	default:
		return fmt.Sprint(typed), exists, nil
	}
}

func parseNativeSettingValue(spec nativeSettingSpec, raw string) (any, error) {
	value := strings.TrimSpace(raw)
	// A release EXE is not a JSON feed. Reject this mistake at Save instead
	// of downloading megabytes just to show an opaque 256 KiB error.
	if spec.Key == "native.developmentUpdateManifestUrl" && value != "" {
		uri, err := url.Parse(value)
		if err != nil || !allowedServerUpdateURL(uri) {
			return nil, fmt.Errorf("Server update feeds require credential-free HTTPS (localhost HTTP only)")
		}
		if hint := serverUpdateFeedLinkHint(uri); hint != "" {
			return nil, errors.New(hint)
		}
	}
	if spec.Kind == settingSecret || spec.Kind == settingText || spec.Kind == settingTextarea {
		if strings.HasSuffix(strings.ToLower(spec.Key), "url") && value != "" {
			parsed, err := url.Parse(value)
			if err != nil || parsed.Scheme == "" {
				return nil, fmt.Errorf("enter a complete URL including http:// or https://")
			}
			if parsed.Scheme != "http" && parsed.Scheme != "https" && spec.Key != "databaseUrlOverride" {
				return nil, fmt.Errorf("only http:// and https:// URLs are accepted here")
			}
		}
		return raw, nil
	}
	if spec.Kind == settingBoolean {
		switch strings.ToLower(value) {
		case "true", "1", "yes", "on", "enabled":
			return true, nil
		case "false", "0", "no", "off", "disabled":
			return false, nil
		default:
			return nil, fmt.Errorf("enter true or false")
		}
	}
	if spec.Kind == settingSelect {
		for _, option := range spec.Options {
			if strings.EqualFold(option, value) {
				return option, nil
			}
		}
		return nil, fmt.Errorf("choose one of: %s", strings.Join(spec.Options, ", "))
	}
	if spec.Kind == settingNumber {
		number, err := strconv.ParseFloat(value, 64)
		if err != nil {
			return nil, fmt.Errorf("enter a number")
		}
		if spec.Min != nil && number < *spec.Min {
			return nil, fmt.Errorf("minimum is %v", *spec.Min)
		}
		if spec.Max != nil && number > *spec.Max {
			return nil, fmt.Errorf("maximum is %v", *spec.Max)
		}
		if spec.Integer {
			if number != float64(int64(number)) {
				return nil, fmt.Errorf("enter a whole number")
			}
			return int64(number), nil
		}
		return number, nil
	}
	return raw, nil
}

func saveNativeSetting(root string, spec nativeSettingSpec, raw string, clear bool) error {
	if strings.HasPrefix(spec.Key, "native.") {
		value := spec.Default
		if !clear {
			parsed, err := parseNativeSettingValue(spec, raw)
			if err != nil { return err }
			value = parsed
		}
		prefs := loadNativePanelPreferences(root)
		prefs.Configured = true
		switch spec.Key {
		case "native.updateChannel": prefs.UpdateChannel = fmt.Sprint(value)
		case "native.developmentUpdateManifestUrl": prefs.DevelopmentUpdateManifestURL = strings.TrimSpace(fmt.Sprint(value))
		}
		return saveNativePanelPreferences(root, prefs)
	}
	cfg, err := loadServerConfig(root)
	if err != nil {
		return err
	}
	if clear {
		delete(cfg.Settings, spec.Key)
	} else {
		if spec.Sensitive && strings.TrimSpace(raw) == "" {
			return nil
		}
		parsed, err := parseNativeSettingValue(spec, raw)
		if err != nil {
			return err
		}
		cfg.Settings[spec.Key] = parsed
	}
	return saveServerConfig(root, cfg)
}

func syncWindowsStartupRegistration(enabled bool) error {
	const taskName = `Cluster Server`
	// Remove the old HKCU Run entry from v0.451.0 so upgraded servers do not launch
	// twice. An elevated scheduled task is required now that ClusterServer.exe
	// requests administrator rights on normal launches.
	const legacyRunKey = `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
	legacy := exec.Command("reg.exe", "DELETE", legacyRunKey, "/v", "ClusterServer", "/f")
	configureChildProcess(legacy)
	_ = legacy.Run()

	if !enabled {
		cmd := exec.Command("schtasks.exe", "/Delete", "/TN", taskName, "/F")
		configureChildProcess(cmd)
		_ = cmd.Run() // Missing task is already the desired state.
		return nil
	}
	executable, err := trustedManager()
	if err != nil {
		return fmt.Errorf("could not resolve ClusterServer.exe for Windows startup: %w", err)
	}
	taskCommand := fmt.Sprintf(`"%s" --startup`, executable)
	cmd := exec.Command("schtasks.exe", "/Create", "/SC", "ONLOGON", "/TN", taskName, "/TR", taskCommand, "/RL", "HIGHEST", "/F")
	configureChildProcess(cmd)
	output, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("could not update elevated Windows startup task: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}

type updateCheckResult struct {
	Message          string
	DownloadURL      string
	Available        bool
	ManualReleaseURL string // UI-only GitHub link, never authorized for staging/install
	// The signed feed's newest release, so a staged installer it has
	// superseded is replaced rather than installed.
	Release  string
	Sequence int
}

func configuredUpdateManifestURL(root string) string {
	prefs := loadNativePanelPreferences(root)
	if prefs.UpdateChannel == "development" {
		if override := strings.TrimSpace(os.Getenv("CLUSTER_SERVER_DEVELOPMENT_MANIFEST_URL")); override != "" { return override }
		return strings.TrimSpace(prefs.DevelopmentUpdateManifestURL)
	}
	if override := strings.TrimSpace(os.Getenv("CLUSTER_SERVER_MAIN_MANIFEST_URL")); override != "" { return override }
	if legacy := strings.TrimSpace(os.Getenv("CLUSTER_UPDATE_MANIFEST_URL")); legacy != "" { return legacy }
	// Main releases are signed with the pinned publisher key, so only the
	// official feed can serve them; a saved custom main URL is ignored.
	return defaultOfficialMainServerUpdateFeedURL
}

// A missing publisher-signed feed still permits a DISPLAY-ONLY check of the
// studio's canonical GitHub release. GitHub release metadata is never treated
// as an authenticated update manifest and cannot stage or execute an EXE.
func checkOfficialServerRelease(root string) updateCheckResult {
	client := &http.Client{Timeout: 8*time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		return errors.New("official release API redirected unexpectedly")
	}}
	return checkOfficialServerReleaseWithClient(root, client)
}

// GitHub's latest release response is informational only: it is never an
// installer admission path. The injected client permits offline regression
// tests without contacting GitHub or changing the pinned signing trust root.
func checkOfficialServerReleaseWithClient(root string, client *http.Client) updateCheckResult {
	const latestEndpoint = "https://api.github.com/repos/NotAzureStudios/Cluster/releases/latest"
	req, err := http.NewRequest(http.MethodGet, latestEndpoint, nil)
	if err != nil { return updateCheckResult{Message:"No signed Server update feed is configured."} }
	req.Header.Set("User-Agent", "ClusterServer/"+version)
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := client.Do(req)
	if err != nil { return updateCheckResult{Message:"No signed Server update feed configured; GitHub release check unavailable. Use the official Release page for manual updates."} }
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return updateCheckResult{Message:fmt.Sprintf("No signed Server update feed configured. Official GitHub release check returned HTTP %d; private repositories may require authentication.", resp.StatusCode)}
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024+1))
	if err != nil || len(raw)>256*1024 { return updateCheckResult{Message:"Official release metadata could not be read within the size limit."} }
	var latest struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
		Assets []struct { Name string `json:"name"` } `json:"assets"`
	}
	if json.Unmarshal(raw, &latest)!=nil { return updateCheckResult{Message:"Official GitHub release metadata was invalid."} }
	release := strings.TrimPrefix(strings.TrimSpace(latest.TagName), "v")
	next, valid := serverUpdateSequence(release, "main")
	if !valid || latest.HTMLURL != "https://github.com/NotAzureStudios/Cluster/releases/tag/"+latest.TagName {
		return updateCheckResult{Message:"Official release metadata did not identify a supported Cluster Server release."}
	}
	hasInstaller := false
	hasReceipt := false
	for _, asset := range latest.Assets {
		if asset.Name == "Cluster-Installer.exe" { hasInstaller = true }
		if asset.Name == "Cluster-server-build-receipt.json" { hasReceipt = true }
	}
	if !hasInstaller || !hasReceipt {
		return updateCheckResult{Message:"The latest GitHub release has no complete Cluster Windows Server installer and integrity receipt. No automatic update is available."}
	}
	current := installedServerReleaseSequence(root)
	if current == 0 {
		return updateCheckResult{Message:fmt.Sprintf("Official release %s found. Installed release could not be verified; manual review required. A signed automatic-update feed is not configured. Release: %s",release,latest.HTMLURL)}
	}
	if next > current {
		return updateCheckResult{
			Message: fmt.Sprintf("Cluster Server %s is published. Your installation is older. The signed automatic-update feed is not configured. Review and back up your installation before using the official manual installer: %s",release,latest.HTMLURL),
			ManualReleaseURL: latest.HTMLURL,
		}
	}
	return updateCheckResult{Message:fmt.Sprintf("Cluster Server %s is the latest published release (installed sequence %d). No signed automatic-update feed is configured. Manual releases: %s",release,current,latest.HTMLURL)}
}

func checkUpdateManifest(root string) updateCheckResult {
	return checkUpdateManifestWithTransport(root, http.DefaultTransport, checkOfficialServerRelease)
}

// Signed feeds remain the ONLY source of executable update authority.
// When the official main feed is unpublished or answers with a GitHub HTML
// page/archive, Check Updates may display canonical release metadata instead.
// An operator-supplied feed must still fail closed on malformed content.
func checkUpdateManifestWithTransport(root string, transport http.RoundTripper, releaseLookup func(string) updateCheckResult) updateCheckResult {
	prefs := loadNativePanelPreferences(root)
	channel := prefs.UpdateChannel
	if channel != "development" {
		channel = "main"
	}
	source := configuredUpdateManifestURL(root)
	officialFeed := channel == "main" && source == defaultOfficialMainServerUpdateFeedURL
	informationalFallback := func(reason string) updateCheckResult {
		result := releaseLookup(root)
		// Never admit an unsigned GitHub release to the signed staging path.
		result.Available = false
		result.DownloadURL = ""
		result.Message = "Signed automatic-update feed unavailable (" + reason + "). " + result.Message
		return result
	}
	if source == "" {
		if channel == "main" {
			return informationalFallback("no feed configured")
		}
		return updateCheckResult{Message: "No signed development update feed is configured. Configure a trusted manifest URL in Settings → Updates."}
	}
	parsed, err := url.Parse(source)
	if err != nil || !allowedServerUpdateURL(parsed) {
		return updateCheckResult{Message: "Invalid release feed: use credential-free HTTPS (localhost HTTP only)."}
	}
	if hint := serverUpdateFeedLinkHint(parsed); hint != "" {
		return updateCheckResult{Message: hint}
	}
	client := &http.Client{Timeout: 8 * time.Second, Transport: transport, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 || !serverUpdateRedirectAllowed(parsed, req.URL) {
			return errors.New("update feed redirected to an untrusted origin")
		}
		return nil
	}}
	req, err := http.NewRequest(http.MethodGet, source, nil)
	if err != nil {
		return updateCheckResult{Message: "Invalid update request: " + err.Error()}
	}
	req.Header.Set("User-Agent", "ClusterServer/"+version)
	response, err := client.Do(req)
	if err != nil {
		if officialFeed {
			return informationalFallback("official feed request failed")
		}
		return updateCheckResult{Message: "Update check failed: " + err.Error()}
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if officialFeed {
			return informationalFallback(fmt.Sprintf("official feed HTTP %d", response.StatusCode))
		}
		return updateCheckResult{Message: fmt.Sprintf("Signed Server update feed returned HTTP %d; update discovery is not available.", response.StatusCode)}
	}
	// Reject oversized downloads using Content-Length before reading any body
	// bytes. Also bound unknown-length streams. Never increase the manifest cap.
	if response.ContentLength > maxServerManifestBytes {
		if officialFeed {
			return informationalFallback("official feed returned oversized content")
		}
		return updateCheckResult{Message: "The configured update feed returned an oversized response, not a signed JSON Server manifest. Check Settings → Updates."}
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxServerManifestBytes+1))
	if err != nil {
		return updateCheckResult{Message: "Update manifest could not be read: " + err.Error()}
	}
	if len(raw) > maxServerManifestBytes {
		if officialFeed {
			return informationalFallback("official feed returned oversized content")
		}
		return updateCheckResult{Message: "The configured update feed returned an oversized response, not a signed JSON Server manifest. Check Settings → Updates."}
	}
	prefix := strings.ToLower(strings.TrimSpace(string(raw[:min(len(raw), 96)])))
	if strings.HasPrefix(prefix, "mz") || strings.HasPrefix(prefix, "pk") || strings.HasPrefix(prefix, "<!doctype") || strings.HasPrefix(prefix, "<html") || (officialFeed && !strings.HasPrefix(prefix, "{")) {
		if officialFeed {
			return informationalFallback("official feed returned non-JSON content")
		}
		return updateCheckResult{Message: "The configured update URL returned an executable, archive or HTML page, not a signed JSON manifest. Correct Settings → Updates."}
	}
	manifest, err := verifyServerUpdateManifest(raw, parsed, channel)
	if err != nil {
		// A syntactically JSON manifest with a wrong/missing signature is a
		// security failure, not permission to use an unsigned release instead.
		return updateCheckResult{Message: "Server update rejected: " + err.Error()}
	}
	current := installedServerReleaseSequence(root)
	if manifest.Sequence > current {
		return updateCheckResult{
			Message: fmt.Sprintf("%s Windows Server channel: signed Cluster %s (sequence %d) available; currently %s (sequence %d). Download only a matching verified installer.", channel, manifest.Release, manifest.Sequence, displayReleaseVersion(root), current),
			DownloadURL: manifest.Artifact.URL, Available: true, Release: manifest.Release, Sequence: manifest.Sequence,
		}
	}
	if manifest.Sequence == current {
		return updateCheckResult{Message: fmt.Sprintf("%s Windows Server channel is current (%s).", channel, displayReleaseVersion(root)), Release: manifest.Release, Sequence: manifest.Sequence}
	}
	return updateCheckResult{Message: fmt.Sprintf("Selected %s release %s is older than installed %s; automatic downgrades are disabled.", channel, manifest.Release, displayReleaseVersion(root)), Release: manifest.Release, Sequence: manifest.Sequence}
}

func firstManifestString(m map[string]any, keys ...string) string {
	for _, key := range keys {
		if value, ok := m[key].(string); ok && strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

var versionPart = regexp.MustCompile(`\d+`)

func compareVersions(a, b string) int {
	parse := func(value string) []int {
		parts := strings.Split(strings.TrimPrefix(strings.TrimSpace(value), "v"), ".")
		out := make([]int, 0, len(parts))
		for _, part := range parts {
			match := versionPart.FindString(part)
			if match == "" {
				out = append(out, 0)
				continue
			}
			n, _ := strconv.Atoi(match)
			out = append(out, n)
		}
		return out
	}
	left, right := parse(a), parse(b)
	n := len(left)
	if len(right) > n {
		n = len(right)
	}
	for i := 0; i < n; i++ {
		lv, rv := 0, 0
		if i < len(left) {
			lv = left[i]
		}
		if i < len(right) {
			rv = right[i]
		}
		if lv < rv {
			return -1
		}
		if lv > rv {
			return 1
		}
	}
	return 0
}

// Resource sampling is deliberately timer-driven and uses only cheap Win32 counters.
// Nothing is sampled while the native panel is not running.
type fileTime struct{ LowDateTime, HighDateTime uint32 }
type memoryStatusEx struct {
	Length                                                                                               uint32
	MemoryLoad                                                                                           uint32
	TotalPhys, AvailPhys, TotalPageFile, AvailPageFile, TotalVirtual, AvailVirtual, AvailExtendedVirtual uint64
}
type processMemoryCounters struct {
	Cb                                                                                                                                                                     uint32
	PageFaultCount                                                                                                                                                         uint32
	PeakWorkingSetSize, WorkingSetSize, QuotaPeakPagedPoolUsage, QuotaPagedPoolUsage, QuotaPeakNonPagedPoolUsage, QuotaNonPagedPoolUsage, PagefileUsage, PeakPagefileUsage uintptr
}
type resourceSnapshot struct {
	CPUPercent        float64
	MemoryPercent     uint32
	ServerMemoryBytes uint64
	DiskFreeBytes     uint64
	DiskTotalBytes    uint64
}
type systemResourceSampler struct {
	lastIdle, lastKernel, lastUser uint64
	initialized                    bool
}

var (
	procGetSystemTimes       = kernel32.NewProc("GetSystemTimes")
	procGlobalMemoryStatusEx = kernel32.NewProc("GlobalMemoryStatusEx")
	procGetDiskFreeSpaceExW  = kernel32.NewProc("GetDiskFreeSpaceExW")
	procOpenProcess          = kernel32.NewProc("OpenProcess")
	psapi                    = syscall.NewLazyDLL("psapi.dll")
	procGetProcessMemoryInfo = psapi.NewProc("GetProcessMemoryInfo")
)

func fileTimeValue(value fileTime) uint64 {
	return uint64(value.HighDateTime)<<32 | uint64(value.LowDateTime)
}
func (sampler *systemResourceSampler) sample(root string, pid int) resourceSnapshot {
	snapshot := resourceSnapshot{}
	var idle, kernel, user fileTime
	if ok, _, _ := procGetSystemTimes.Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user))); ok != 0 {
		i, k, u := fileTimeValue(idle), fileTimeValue(kernel), fileTimeValue(user)
		if sampler.initialized {
			idleDelta, totalDelta := i-sampler.lastIdle, (k-sampler.lastKernel)+(u-sampler.lastUser)
			if totalDelta > 0 && idleDelta <= totalDelta {
				snapshot.CPUPercent = float64(totalDelta-idleDelta) * 100 / float64(totalDelta)
			}
		}
		sampler.lastIdle, sampler.lastKernel, sampler.lastUser, sampler.initialized = i, k, u, true
	}
	mem := memoryStatusEx{Length: uint32(unsafe.Sizeof(memoryStatusEx{}))}
	if ok, _, _ := procGlobalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&mem))); ok != 0 {
		snapshot.MemoryPercent = mem.MemoryLoad
	}
	var freeAvailable, total, totalFree uint64
	if ok, _, _ := procGetDiskFreeSpaceExW.Call(uintptr(unsafe.Pointer(utf16(root))), uintptr(unsafe.Pointer(&freeAvailable)), uintptr(unsafe.Pointer(&total)), uintptr(unsafe.Pointer(&totalFree))); ok != 0 {
		snapshot.DiskFreeBytes, snapshot.DiskTotalBytes = freeAvailable, total
	}
	if pid > 0 {
		const processQueryInformation = 0x0400
		const processVMRead = 0x0010
		handle, _, _ := procOpenProcess.Call(processQueryInformation|processVMRead, 0, uintptr(pid))
		if handle != 0 {
			counters := processMemoryCounters{Cb: uint32(unsafe.Sizeof(processMemoryCounters{}))}
			if ok, _, _ := procGetProcessMemoryInfo.Call(handle, uintptr(unsafe.Pointer(&counters)), uintptr(counters.Cb)); ok != 0 {
				snapshot.ServerMemoryBytes = uint64(counters.WorkingSetSize)
			}
			procCloseHandle.Call(handle)
		}
	}
	return snapshot
}
