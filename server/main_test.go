package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestClassifyInterface(t *testing.T) {
	// Generic sample fixtures only; real interfaces are auto-detected at runtime.
	cases := []struct {
		name string
		ip   string
		ones int
		want addrCategory
	}{
		{"Wi-Fi", "192.168.1.10", 24, catLAN},
		{"Ethernet", "192.168.0.10", 24, catLAN},
		{"eth0", "10.0.0.5", 24, catLAN},
		{"en0", "192.168.1.50", 24, catLAN},
		{"Tailscale", "100.64.0.10", 32, catVPN},
		{"wg0", "10.8.0.2", 24, catVPN},
		{"tun0", "172.16.0.2", 32, catVPN},
		{"Unknown", "100.100.10.2", 32, catVPN},
		{"Ethernet 2", "192.168.56.1", 24, catOther},
		{"docker0", "172.17.0.1", 16, catOther},
		{"vmnet1", "192.168.99.1", 24, catOther},
	}

	for _, tc := range cases {
		got := classifyInterface(tc.name, net.ParseIP(tc.ip), tc.ones)
		if got != tc.want {
			t.Errorf("classifyInterface(%q, %q, /%d) = %v, want %v", tc.name, tc.ip, tc.ones, got, tc.want)
		}
	}
}

func TestNewSPAHandlerAsset404AndSWCleanup(t *testing.T) {
	staticFS := fstest.MapFS{
		"index.html":    &fstest.MapFile{Data: []byte("<!doctype html><html><body>ok</body></html>")},
		"assets/app.js": &fstest.MapFile{Data: []byte("console.log('ok');")},
		".keep":         &fstest.MapFile{Data: []byte("keep")},
	}
	handler := newSPAHandler(staticFS)

	htmlRoutes := []string{"/", "/lobby"}
	for _, route := range htmlRoutes {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, route, nil)
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Errorf("GET %s status = %d, want 200", route, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
			t.Errorf("GET %s Content-Type = %q, want text/html", route, ct)
		}
	}

	// Existing static asset must return 200.
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/app.js", nil))
	if rec.Code != http.StatusOK {
		t.Errorf("GET /assets/app.js status = %d, want 200", rec.Code)
	}

	// Missing static assets, manifest, API routes, and .keep must return 404 (not 200 text/html).
	notFoundRoutes := []string{
		"/assets/index-old.js",
		"/apiPath-C4Fo7Cxg.js",
		"/site.webmanifest",
		"/api/missing",
		"/.keep",
	}
	for _, route := range notFoundRoutes {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, route, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("GET %s status = %d, want 404", route, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); strings.Contains(ct, "text/html") {
			t.Errorf("GET %s Content-Type = %q, must not be text/html", route, ct)
		}
	}

	// Self-unregistering kill-switch service worker routes.
	for _, route := range []string{"/sw.js", "/service-worker.js"} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, route, nil))
		if rec.Code != http.StatusOK {
			t.Errorf("GET %s status = %d, want 200", route, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/javascript") {
			t.Errorf("GET %s Content-Type = %q, want application/javascript", route, ct)
		}
		body, _ := io.ReadAll(rec.Result().Body)
		if !strings.Contains(string(body), "unregister") {
			t.Errorf("GET %s body missing unregister kill-switch", route)
		}
	}
}

func TestLoopbackPortConflictDetection(t *testing.T) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to bind ephemeral loopback port: %v", err)
	}
	defer ln.Close()

	_, port, err := net.SplitHostPort(ln.Addr().String())
	if err != nil {
		t.Fatalf("failed to split host/port: %v", err)
	}

	if !isLoopbackPortInUse(port) {
		t.Errorf("isLoopbackPortInUse(%s) = false, want true", port)
	}

	gotLn, _, _, err := acquireServerListener(port)
	if gotLn != nil {
		_ = gotLn.Close()
	}
	if err == nil {
		t.Errorf("acquireServerListener(%s) error = nil, want conflict error", port)
	}
}

func TestEnvParsers(t *testing.T) {
	t.Setenv("TEST_DC_ROOMS", "")
	if v, w := parseEnvNonNegInt("TEST_DC_ROOMS", 5); v != 5 || w != "" {
		t.Errorf("empty int = (%d, %q), want (5, \"\")", v, w)
	}
	t.Setenv("TEST_DC_ROOMS", "0")
	if v, w := parseEnvNonNegInt("TEST_DC_ROOMS", 5); v != 0 || w != "" {
		t.Errorf("zero int = (%d, %q), want (0, \"\")", v, w)
	}
	t.Setenv("TEST_DC_ROOMS", "-3")
	if v, w := parseEnvNonNegInt("TEST_DC_ROOMS", 5); v != 5 || w == "" {
		t.Errorf("negative int = (%d, %q), want fallback (5, warn)", v, w)
	}
	t.Setenv("TEST_DC_TTL", "2.5")
	if d, w := parseEnvMinutes("TEST_DC_TTL", 2*time.Minute); d != 150*time.Second || w != "" {
		t.Errorf("2.5 min = (%v, %q), want (2m30s, \"\")", d, w)
	}
	t.Setenv("TEST_DC_TTL", "bad")
	if d, w := parseEnvMinutes("TEST_DC_TTL", 2*time.Minute); d != 2*time.Minute || w == "" {
		t.Errorf("invalid ttl = (%v, %q), want fallback (2m, warn)", d, w)
	}
}
