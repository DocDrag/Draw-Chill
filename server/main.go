package main

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

//go:embed all:static
var embeddedStatic embed.FS

func main() {
	openBrowser := flag.Bool("open", false, "open default browser automatically on startup")
	flag.Parse()

	ln, port, portNotice, err := acquireServerListener(os.Getenv("PORT"))
	if err != nil {
		log.Fatalf("%v", err)
	}
	// Dual-stack bind (accepts both IPv4 LAN/VPN and IPv6 localhost ::1 immediately).
	addr := ":" + port

	maxRooms, warnRooms := parseEnvNonNegInt("MAX_ROOMS", DefaultMaxRooms)
	if warnRooms != "" {
		log.Print(warnRooms)
	}
	emptyRoomTTL, warnTTL := parseEnvMinutes("EMPTY_ROOM_TTL_MIN", DefaultEmptyRoomTTL)
	if warnTTL != "" {
		log.Print(warnTTL)
	}

	hub := NewHub()
	hub.MaxRooms = maxRooms
	hub.EmptyRoomTTL = emptyRoomTTL
	hub.DrawerGrace = emptyRoomTTL // Drawer reconnect grace follows room TTL.
	hub.StartCleanupLoop(DefaultCleanupInterval)
	defer hub.Stop()

	staticFS, err := fs.Sub(embeddedStatic, "static")
	if err != nil {
		log.Fatalf("failed to open embedded static fs: %v", err)
	}
	buildID := computeBuildID(staticFS)

	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, _ *http.Request) {
		handleHealth(w, buildID)
	})
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
			// Allow LAN IPs, Tailscale IPs, and Vite dev proxy origins.
			InsecureSkipVerify: true,
		})
		if err != nil {
			log.Printf("ws accept error: %v", err)
			return
		}
		client := newClient(conn, hub)
		client.SendJSON(HelloMsg{
			Type:      "hello",
			BuildID:   buildID,
			ServerNow: time.Now().UnixMilli(),
		})
		client.run(r.Context())
	})
	mux.Handle("/", newSPAHandler(staticFS))

	server := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	localURL := fmt.Sprintf("http://localhost:%s", port)
	printStartupBanner(localURL, port, portNotice, maxRooms, emptyRoomTTL)

	if *openBrowser {
		go func() {
			time.Sleep(350 * time.Millisecond)
			openURL(localURL)
		}()
	}

	if err := server.Serve(ln); err != nil && err != http.ErrServerClosed {
		log.Fatalf("server error: %v", err)
	}
}

func computeBuildID(staticFS fs.FS) string {
	data, err := fs.ReadFile(staticFS, "index.html")
	if err != nil {
		return "dev"
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])[:12]
}

func handleHealth(w http.ResponseWriter, buildID string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "build_id": buildID})
}

func newSPAHandler(staticFS fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(staticFS))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cleanPath := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if cleanPath == "" || cleanPath == "." {
			serveIndexOrFallback(w, staticFS)
			return
		}
		// Never expose placeholder file.
		if cleanPath == ".keep" {
			http.NotFound(w, r)
			return
		}
		if info, err := fs.Stat(staticFS, cleanPath); err == nil && !info.IsDir() {
			fileServer.ServeHTTP(w, r)
			return
		}
		// Evict any leftover third-party Service Worker registered on this origin.
		if cleanPath == "sw.js" || cleanPath == "service-worker.js" {
			serveKillSwitchSW(w)
			return
		}
		// Return 404 for missing API routes and static asset paths instead of HTML fallback.
		if strings.HasPrefix(cleanPath, "api/") ||
			strings.HasPrefix(cleanPath, "assets/") ||
			strings.HasPrefix(cleanPath, "_app/") ||
			path.Ext(cleanPath) != "" {
			w.Header().Set("Cache-Control", "no-store")
			http.NotFound(w, r)
			return
		}
		serveIndexOrFallback(w, staticFS)
	})
}

func serveKillSwitchSW(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`self.addEventListener('install', function () {
  self.skipWaiting();
});
self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    try {
      if (self.caches && self.caches.keys) {
        var keys = await self.caches.keys();
        await Promise.all(keys.map(function (k) { return self.caches.delete(k); }));
      }
    } catch (_) {}
    try {
      await self.registration.unregister();
    } catch (_) {}
    try {
      var clients = await self.clients.matchAll({ type: 'window' });
      for (var i = 0; i < clients.length; i++) {
        if (clients[i].navigate) {
          clients[i].navigate(clients[i].url);
        }
      }
    } catch (_) {}
  })());
});
`))
}

func isLoopbackPortInUse(port string) bool {
	targets := []string{
		net.JoinHostPort("127.0.0.1", port),
		net.JoinHostPort("::1", port),
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	inUse := false
	for _, target := range targets {
		wg.Add(1)
		go func(addr string) {
			defer wg.Done()
			conn, err := net.DialTimeout("tcp", addr, 150*time.Millisecond)
			if err == nil {
				_ = conn.Close()
				mu.Lock()
				inUse = true
				mu.Unlock()
			}
		}(target)
	}
	wg.Wait()
	return inUse
}

func acquireServerListener(rawPortEnv string) (net.Listener, string, string, error) {
	rawPort := strings.TrimSpace(rawPortEnv)
	if rawPort != "" {
		if isLoopbackPortInUse(rawPort) {
			return nil, "", "", fmt.Errorf("พอร์ต %s มีโปรแกรมอื่นใช้งานอยู่แล้ว กรุณาปิดโปรแกรมที่ใช้พอร์ตนี้ หรือเปลี่ยนพอร์ต เช่น set PORT=3000 && start.bat", rawPort)
		}
		ln, err := net.Listen("tcp", ":"+rawPort)
		if err != nil {
			return nil, "", "", fmt.Errorf("ไม่สามารถเปิดพอร์ต %s ได้ (%v) กรุณาปิดโปรแกรมที่ใช้พอร์ตนี้ หรือเปลี่ยนพอร์ต เช่น set PORT=3000 && start.bat", rawPort, err)
		}
		return ln, rawPort, "", nil
	}

	for p := 8080; p <= 8090; p++ {
		candidate := strconv.Itoa(p)
		if isLoopbackPortInUse(candidate) {
			continue
		}
		ln, err := net.Listen("tcp", ":"+candidate)
		if err == nil {
			notice := ""
			if p != 8080 {
				notice = fmt.Sprintf("พอร์ต 8080 มีโปรแกรมอื่นใช้งานอยู่ ระบบจึงสลับมาใช้พอร์ต %s ให้อัตโนมัติ", candidate)
			}
			return ln, candidate, notice, nil
		}
	}
	return nil, "", "", fmt.Errorf("พอร์ต 8080–8090 มีโปรแกรมอื่นใช้งานอยู่ทั้งหมด กรุณาปิดโปรแกรมที่ใช้พอร์ตนี้ หรือเปลี่ยนพอร์ต เช่น set PORT=3000 && start.bat")
}

func serveIndexOrFallback(w http.ResponseWriter, staticFS fs.FS) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")
	data, err := fs.ReadFile(staticFS, "index.html")
	if err != nil {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>วาดรูปชิล ๆ</title></head><body><h1>เซิร์ฟเวอร์ทำงานแล้ว</h1><p>ยังไม่ได้ build หน้าเว็บ — กรุณารัน <code>start.bat --rebuild</code> หรือ <code>npm --prefix client run build</code></p></body></html>`))
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

type addrCategory int

const (
	catLAN addrCategory = iota
	catVPN
	catOther
)

type localAddrEntry struct {
	ip        string
	ifaceName string
	category  addrCategory
	primary   bool
}

func parseEnvNonNegInt(name string, defaultVal int) (int, string) {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return defaultVal, ""
	}
	val, err := strconv.Atoi(raw)
	if err != nil || val < 0 {
		return defaultVal, fmt.Sprintf("[!] ค่า %s=%q ไม่ถูกต้อง ใช้ค่าเริ่มต้น %d แทน", name, raw, defaultVal)
	}
	return val, ""
}

func parseEnvMinutes(name string, defaultDur time.Duration) (time.Duration, string) {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return defaultDur, ""
	}
	mins, err := strconv.ParseFloat(raw, 64)
	if err != nil || mins <= 0 || mins > 10080 {
		return defaultDur, fmt.Sprintf("[!] ค่า %s=%q ไม่ถูกต้อง ใช้ค่าเริ่มต้น %g นาทีแทน", name, raw, defaultDur.Minutes())
	}
	return time.Duration(mins * float64(time.Minute)), ""
}

func printStartupBanner(localURL, port, portNotice string, maxRooms int, emptyRoomTTL time.Duration) {
	entries := detectLocalIPv4s()

	var lan, vpn, other []localAddrEntry
	for _, e := range entries {
		switch e.category {
		case catLAN:
			lan = append(lan, e)
		case catVPN:
			vpn = append(vpn, e)
		default:
			other = append(other, e)
		}
	}

	printGroup := func(title string, list []localAddrEntry) {
		if len(list) == 0 {
			return
		}
		fmt.Println()
		fmt.Printf("  [%s]\n", title)
		for _, e := range list {
			url := fmt.Sprintf("http://%s:%s", e.ip, port)
			tag := e.ifaceName
			if tag == "" {
				tag = "ไม่ทราบชื่อ"
			}
			fmt.Printf("    %-30s (%s)\n", url, tag)
		}
	}

	fmt.Println("=======================================================")
	fmt.Println("  Draw Chill Server (วาดรูปชิล ๆ) พร้อมใช้งานแล้ว!")
	fmt.Println("=======================================================")
	if portNotice != "" {
		fmt.Printf("  [!] %s\n\n", portNotice)
	}
	fmt.Println("  [เครื่องนี้]")
	fmt.Printf("    %s\n", localURL)

	printGroup("วง Wi-Fi / LAN — ส่งให้เครื่องใน Wi-Fi เดียวกัน", lan)
	printGroup("VPN — ส่งให้เพื่อนที่อยู่ในวง VPN เดียวกัน", vpn)
	printGroup("การ์ดเครือข่ายอื่น / เสมือน (ปกติไม่ต้องใช้)", other)

	fmt.Println("-------------------------------------------------------")
	if maxRooms == 0 {
		fmt.Println("  จำกัดห้องสูงสุด: ไม่จำกัด (env MAX_ROOMS)")
	} else {
		fmt.Printf("  จำกัดห้องสูงสุด: %d ห้อง (เปลี่ยนได้ด้วย env MAX_ROOMS)\n", maxRooms)
	}
	fmt.Printf("  อายุห้องร้าง / จองสล็อตผู้วาด: %s (env EMPTY_ROOM_TTL_MIN)\n", formatDurationTH(emptyRoomTTL))
	fmt.Println("  กด Ctrl+C หรือปิดหน้าต่างนี้เพื่อหยุดเซิร์ฟเวอร์")
	fmt.Println("=======================================================")
}

func formatDurationTH(d time.Duration) string {
	if d%time.Minute == 0 {
		return fmt.Sprintf("%d นาที", int(d/time.Minute))
	}
	if d >= time.Minute {
		return fmt.Sprintf("%.1f นาที", d.Minutes())
	}
	return fmt.Sprintf("%d วินาที", int(d/time.Second))
}

func classifyInterface(name string, ip net.IP, ones int) addrCategory {
	low := strings.ToLower(strings.TrimSpace(name))
	ip4 := ip.To4()

	// Explicit VPN / mesh keywords or Tailscale CGNAT range (100.64.0.0/10)
	if ip4 != nil && ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127 {
		return catVPN
	}
	vpnKeywords := []string{
		"tailscale", "zerotier", "wireguard", "openvpn", "hamachi",
		"radmin", "softether", "proton", "nord", "mullvad", "surfshark",
		"vpn", "wg", "tun", "tap", "vgate", "netbird", "nebula", "clash",
	}
	for _, kw := range vpnKeywords {
		if strings.Contains(low, kw) {
			return catVPN
		}
	}

	// Virtual / container / hypervisor adapters
	virtualKeywords := []string{
		"vethernet", "virtualbox", "vbox", "vmware", "vmnet",
		"docker", "wsl", "hyper-v", "virtual", "bridge", "br-",
	}
	for _, kw := range virtualKeywords {
		if strings.Contains(low, kw) {
			return catOther
		}
	}
	// Point-to-point /32 tunnels not matched above are rarely physical home LANs
	if ones >= 32 {
		return catOther
	}
	// Common VirtualBox Host-Only default subnet
	if ip4 != nil && ip4[0] == 192 && ip4[1] == 168 && ip4[2] == 56 {
		return catOther
	}

	// Real Wi-Fi / Ethernet adapters
	lanKeywords := []string{"wi-fi", "wifi", "wlan", "wireless", "ethernet", "อีเธอร์เน็ต"}
	for _, kw := range lanKeywords {
		if strings.Contains(low, kw) {
			return catLAN
		}
	}
	// Fallback for generic Unix/macOS names (en0, eth0, wlp2s0)
	if strings.HasPrefix(low, "en") || strings.HasPrefix(low, "eth") || strings.HasPrefix(low, "wl") {
		return catLAN
	}

	return catOther
}

func detectPrimaryIPv4() string {
	conn, err := net.Dial("udp4", "8.8.8.8:80")
	if err != nil {
		return ""
	}
	defer conn.Close()
	if addr, ok := conn.LocalAddr().(*net.UDPAddr); ok && addr.IP != nil {
		return addr.IP.String()
	}
	return ""
}

func detectLocalIPv4s() []localAddrEntry {
	var entries []localAddrEntry
	seen := make(map[string]bool)
	primaryIP := detectPrimaryIPv4()

	ifaces, err := net.Interfaces()
	if err != nil {
		return entries
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			ipNet, ok := addr.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipNet.IP.To4()
			if ip == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
				continue
			}
			s := ip.String()
			if seen[s] {
				continue
			}
			seen[s] = true
			ones, _ := ipNet.Mask.Size()
			cat := classifyInterface(iface.Name, ip, ones)
			entries = append(entries, localAddrEntry{
				ip:        s,
				ifaceName: iface.Name,
				category:  cat,
				primary:   cat == catLAN && s == primaryIP,
			})
		}
	}

	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].category != entries[j].category {
			return entries[i].category < entries[j].category
		}
		if entries[i].primary != entries[j].primary {
			return entries[i].primary
		}
		return entries[i].ifaceName < entries[j].ifaceName
	})
	return entries
}

func openURL(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	_ = cmd.Start()
}
