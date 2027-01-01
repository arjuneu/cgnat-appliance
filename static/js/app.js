function formatDiskSpeed(mibs) {
  if (mibs === undefined || mibs === null || isNaN(mibs)) return "0.0 MB/s";
  if (mibs <= 0.001) return "0.0 MB/s";
  if (mibs < 1.0) {
    const kibs = Math.round(mibs * 1024);
    return `${kibs} KB/s`;
  }
  return `${Number(mibs).toFixed(2)} MB/s`;
}


// ==============================================================================
// THEME CONTROLLER (Light / Dark Mode Dual Toggle)
// ==============================================================================
function initTheme() {
  const saved = localStorage.getItem('cgnat_theme') || 'light';
  applyTheme(saved);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  applyTheme(next);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('cgnat_theme', theme);
  const icon = document.getElementById('theme-icon');
  const label = document.getElementById('theme-label');
  if (icon) icon.textContent = theme === 'dark' ? '🌙' : '☀️';
  if (label) label.textContent = theme === 'dark' ? 'Dark' : 'Light';
}

// Auto-initialize theme on load
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initTheme);
} else {
  initTheme();
}

// Global Fetch Interceptor for Authentication
const _nativeFetch = window.fetch;
window.fetch = async function (url, options = {}) {
  const token = authToken || localStorage.getItem("nat_ai_token");
  options = options || {};
  options.headers = options.headers || {};

  if (token) {
    if (options.headers instanceof Headers) {
      if (!options.headers.has("Authorization")) {
        options.headers.set("Authorization", "Bearer " + token);
      }
    } else if (Array.isArray(options.headers)) {
      if (!options.headers.some(h => h[0].toLowerCase() === "authorization")) {
        options.headers.push(["Authorization", "Bearer " + token]);
      }
    } else {
      if (!options.headers["Authorization"] && !options.headers["authorization"]) {
        options.headers["Authorization"] = "Bearer " + token;
      }
    }
  }

  const res = await _nativeFetch(url, options);
  if (res.status === 401 && !String(url).includes("/api/v1/auth/login")) {
    console.warn("Session expired or unauthorized request to:", url);
    const modal = document.getElementById("modal-login");
    if (modal && modal.style.display !== "flex") {
      openLoginModal();
    }
  }
  return res;
};

let authToken = localStorage.getItem("nat_ai_token");

    let currentUser = localStorage.getItem("nat_ai_user") || "admin";

    let currentUserRole = localStorage.getItem("nat_ai_role") || "admin";

    

    let currentView = "health";

    let refreshTimer = null;

    let refreshIntervalMs = 10000;

    let cachedSubscribers = [];

    let cachedUsers = [];



    // Active Telemetry Time State

    let activeTimeMode = "relative"; // "relative" or "absolute"

    let activeMinutes = 5;

    let activeStartTime = null;

    let activeEndTime = null;

    let activeRangeLabel = "Last 5 minutes";



    let resetTargetUser = "";





    // 15-Minute Inactivity Auto-Logout

    let inactivityTimer = null;

    const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes



    function resetInactivityTimer() {

      if (inactivityTimer) {

        clearTimeout(inactivityTimer);

        inactivityTimer = null;

      }

      if (!authToken) return;

      inactivityTimer = setTimeout(function() {

        if (authToken) {

          console.warn("Auto-logging out due to 15 minutes of inactivity");

          logout();

        }

      }, INACTIVITY_TIMEOUT_MS);

    }



    function setupInactivityListeners() {

      const events = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];

      let lastReset = 0;

      events.forEach(function(evt) {

        window.addEventListener(evt, function() {

          const now = Date.now();

          if (now - lastReset > 2000) {

            lastReset = now;

            resetInactivityTimer();

          }

        }, { passive: true });

      });

      resetInactivityTimer();

    }



    window.onload = function() {
      setupInactivityListeners();
      loadRecentRanges();
      
      try {
        if (authToken) {
          const loginOverlay = document.getElementById("login-overlay");
          if (loginOverlay) loginOverlay.style.display = "none";
          const userDisplay = document.getElementById("user-display");
          if (userDisplay) userDisplay.innerText = currentUser;
          updateRoleVisibility();
          verifySession();
        } else {
          const loginOverlay = document.getElementById("login-overlay");
          if (loginOverlay) loginOverlay.style.display = "flex";
        }
      } catch (e) {
        console.error("Session check error:", e);
      }



      try {

        applyExportPreset('1h');

      } catch (e) {}



      try {

        loadRoutersList();

      } catch (e) {}



      loadTelemetry();

      setupRefreshTimer();



      // Close popover when clicking anywhere outside

      document.addEventListener("click", function(e) {

        const popover = document.getElementById("grafana-popover");

        const trigger = document.getElementById("time-picker-btn");

        if (popover && popover.classList.contains("open") && !popover.contains(e.target) && !trigger.contains(e.target)) {

          popover.classList.remove("open");

          trigger.classList.remove("active");

        }

      });

    };



    function toggleMobileMenu() {

      const sidebar = document.getElementById("app-sidebar");

      const backdrop = document.getElementById("sidebar-backdrop");

      sidebar.classList.toggle("open");

      backdrop.classList.toggle("open");

    }



    // Auto-refresh when tab comes back into focus

    document.addEventListener("visibilitychange", function() {

      if (document.visibilityState === "visible") {

        loadTelemetry();

        setupRefreshTimer();

      }

    });



    function setupRefreshTimer() {

      if (refreshTimer) {

        clearInterval(refreshTimer);

        refreshTimer = null;

      }

      if (refreshIntervalMs > 0) {

        refreshTimer = setInterval(function() {

          loadTelemetry();

        }, refreshIntervalMs);

      }

    }



    function changeRefreshInterval() {

      const selectEl = document.getElementById("refresh-interval");

      if (selectEl) {

        const val = parseInt(selectEl.value, 10);

        refreshIntervalMs = isNaN(val) ? 10000 : val;

        setupRefreshTimer();

      }

    }



    function updateRoleVisibility() {
      const isAdm = (currentUserRole === "admin");
      const isOp = (currentUserRole === "admin" || currentUserRole === "operator");
      
      const tabSystem = document.getElementById("tab-btn-system") || document.getElementById("tab-btn-users");
      if (tabSystem) tabSystem.style.display = isOp ? "flex" : "none";
      
      const btnSubUsers = document.getElementById("btn-sub-users");
      const btnSubAI = document.getElementById("btn-sub-aikeys");
      const btnSubRadius = document.getElementById("btn-sub-radius");
      const btnSubRouters = document.getElementById("btn-sub-routers");
      const btnSubDiscord = document.getElementById("btn-sub-discord");

      if (btnSubUsers) btnSubUsers.style.display = isAdm ? "inline-flex" : "none";
      if (btnSubAI) btnSubAI.style.display = isAdm ? "inline-flex" : "none";
      if (btnSubRadius) btnSubRadius.style.display = isAdm ? "inline-flex" : "none";
      if (btnSubRouters) btnSubRouters.style.display = isOp ? "inline-flex" : "none";
      if (btnSubDiscord) btnSubDiscord.style.display = isOp ? "inline-flex" : "none";

      const userRoleDisplay = document.getElementById("user-role-display");
      if (userRoleDisplay) userRoleDisplay.innerText = currentUserRole.toUpperCase();
      const badgeNavRole = document.getElementById("badge-nav-role");
      if (badgeNavRole) badgeNavRole.innerText = currentUserRole.toUpperCase();
    }



    function switchView(viewName) {

      currentView = viewName;

      const healthView = document.getElementById("view-health");
      const poolsView = document.getElementById("view-pools");
      const subsView = document.getElementById("view-subscribers");
      const exportView = document.getElementById("view-export");
      const threatsView = document.getElementById("view-threats");
      const systemView = document.getElementById("view-system") || document.getElementById("view-users");

      const healthBtn = document.getElementById("tab-btn-health");
      const poolsBtn = document.getElementById("tab-btn-pools");
      const subsBtn = document.getElementById("tab-btn-subscribers");
      const exportBtn = document.getElementById("tab-btn-export");
      const threatsBtn = document.getElementById("tab-btn-threats");
      const systemBtn = document.getElementById("tab-btn-system") || document.getElementById("tab-btn-users");



      const title = document.getElementById("view-title");



      if (healthBtn) healthBtn.classList.toggle("active", viewName === "health");

      if (poolsBtn) poolsBtn.classList.toggle("active", viewName === "pools");

      if (subsBtn) subsBtn.classList.toggle("active", viewName === "subscribers");

      if (exportBtn) exportBtn.classList.toggle("active", viewName === "export");

      if (threatsBtn) threatsBtn.classList.toggle("active", viewName === "threats");

      if (systemBtn) systemBtn.classList.toggle("active", viewName === "system" || viewName === "users");



      if (healthView) healthView.classList.toggle("active", viewName === "health");

      if (poolsView) poolsView.classList.toggle("active", viewName === "pools");

      if (subsView) subsView.classList.toggle("active", viewName === "subscribers");

      if (exportView) exportView.classList.toggle("active", viewName === "export");

      if (threatsView) threatsView.classList.toggle("active", viewName === "threats");

      if (systemView) systemView.classList.toggle("active", viewName === "system" || viewName === "users");



      // Close mobile drawer on navigation

      const sidebar = document.getElementById("app-sidebar");

      const backdrop = document.getElementById("sidebar-backdrop");

      if (sidebar) sidebar.classList.remove("open");

      if (backdrop) backdrop.classList.remove("open");



      if (viewName !== "pools") {

        stopLiveLogsPoller();

      }

      if (viewName === "health") {

        title.innerHTML = "&#128202; Server &amp; Pipeline Telemetry Health";

        loadTelemetry();

      } else if (viewName === "pools") {

        title.innerHTML = "&#128421;&#65039; Ingestion &amp; NAT Pools";

        loadTelemetry();

        if (activeTableTab === "livelogs" && !liveLogsPaused) {

          startLiveLogsPoller();

        }

      } else if (viewName === "subscribers") {

        title.innerHTML = "&#128101; Private Pool &amp; Heavy Subscribers Monitoring";

        loadTelemetry();

      } else if (viewName === "export") {

        title.innerHTML = "&#128229; Carrier-Grade Forensics Log Exporter";

      } else if (viewName === "threats") {

        title.innerHTML = "&#128737;&#65039; Multi-Vendor Threat Shield &amp; Fleet Blocker";

        loadRouters();

        loadThreatData();

            } else if (viewName === "system" || viewName === "users") {
        title.innerHTML = "&#9881;&#65039; System Configuration &amp; Administration";
        updateRoleVisibility();
        let defaultSub = window.activeSystemSubTab;
        if (currentUserRole !== "admin") {
          if (!defaultSub || defaultSub === "users" || defaultSub === "aikeys" || defaultSub === "radius") {
            defaultSub = "routers";
          }
        } else {
          if (!defaultSub) defaultSub = "users";
        }
        switchSystemSubTab(defaultSub);
      }

    }



    let activeTableTab = "routers";
    let liveLogsPaused = false;
    let liveLogsTimer = null;
    let liveLogsFetching = false;

    function switchTableTab(tab) {

      activeTableTab = tab;
      const btnRouters = document.getElementById("btn-table-routers");
      const btnNat = document.getElementById("btn-table-nat");
      const btnLive = document.getElementById("btn-table-livelogs");
      const btnPrivate = document.getElementById("btn-table-private");
      if (btnRouters) btnRouters.classList.toggle("active", tab === "routers");
      if (btnNat) btnNat.classList.toggle("active", tab === "nat");
      if (btnLive) btnLive.classList.toggle("active", tab === "livelogs");
      if (btnPrivate) btnPrivate.classList.toggle("active", tab === "private");

      const viewRouters = document.getElementById("table-view-routers");
      const viewNat = document.getElementById("table-view-nat");
      const viewLive = document.getElementById("table-view-livelogs");
      const viewPrivate = document.getElementById("table-view-private");
      if (viewRouters) viewRouters.style.display = (tab === "routers") ? "block" : "none";
      if (viewNat) viewNat.style.display = (tab === "nat") ? "block" : "none";
      if (viewLive) viewLive.style.display = (tab === "livelogs") ? "block" : "none";
      if (viewPrivate) viewPrivate.style.display = (tab === "private") ? "block" : "none";

      if (tab === "livelogs" && currentView === "pools" && !liveLogsPaused) {
        fetchLiveLogs();
        startLiveLogsPoller();
      } else {
        stopLiveLogsPoller();
      }

    }

    function populateLiveLogsRouters(routers) {
      const sel = document.getElementById("livelogs-router");
      if (!sel || !Array.isArray(routers)) return;
      const prev = sel.value;
      const ips = routers.map(r => r.router_ip).filter(Boolean);
      sel.innerHTML = '<option value="">All Routers</option>' + ips.map(ip => `<option value="${ip}">${ip}</option>`).join("");
      if (prev && ips.includes(prev)) sel.value = prev;
    }

    function startLiveLogsPoller() {
      stopLiveLogsPoller();
      if (liveLogsPaused) return;
      const intervalEl = document.getElementById("livelogs-interval");
      const ms = intervalEl ? parseInt(intervalEl.value || "3000", 10) : 3000;
      liveLogsTimer = setInterval(() => {
        if (currentView === "pools" && activeTableTab === "livelogs" && !liveLogsPaused) {
          fetchLiveLogs();
        }
      }, ms);
    }

    function stopLiveLogsPoller() {
      if (liveLogsTimer) {
        clearInterval(liveLogsTimer);
        liveLogsTimer = null;
      }
    }

    function restartLiveLogsPoller() {
      if (currentView === "pools" && activeTableTab === "livelogs" && !liveLogsPaused) {
        startLiveLogsPoller();
      }
    }

    function toggleLiveLogsPause() {
      liveLogsPaused = !liveLogsPaused;
      const btn = document.getElementById("livelogs-toggle-btn");
      const statusEl = document.getElementById("livelogs-status");
      if (liveLogsPaused) {
        stopLiveLogsPoller();
        if (btn) btn.innerHTML = "&#9654; Resume";
        if (statusEl) statusEl.innerText = "Paused";
      } else {
        if (btn) btn.innerHTML = "&#9208; Pause";
        fetchLiveLogs();
        startLiveLogsPoller();
      }
    }

    async function fetchLiveLogs() {
      if (liveLogsFetching) return;
      const tbody = document.getElementById("tbody-livelogs");
      if (!tbody) return;
      // Avoid jumping rows while operator is selecting text to copy
      const sel = window.getSelection ? window.getSelection().toString() : "";
      if (sel && sel.trim().length > 0) return;

      liveLogsFetching = true;
      try {
        const params = new URLSearchParams();
        const routerIp = (document.getElementById("livelogs-router") || {}).value || "";
        const srcIp = ((document.getElementById("livelogs-src-ip") || {}).value || "").trim();
        const natIp = ((document.getElementById("livelogs-nat-ip") || {}).value || "").trim();
        const dstIp = ((document.getElementById("livelogs-dst-ip") || {}).value || "").trim();
        const port = ((document.getElementById("livelogs-port") || {}).value || "").trim();
        const limit = (document.getElementById("livelogs-limit") || {}).value || "100";

        if (routerIp) params.set("router_ip", routerIp);
        if (srcIp) params.set("src_ip", srcIp);
        if (natIp) params.set("nat_src_ip", natIp);
        if (dstIp) params.set("dst_ip", dstIp);
        if (port) params.set("port", port);
        params.set("limit", limit);

        const res = await fetch(`/api/v1/live-logs?${params.toString()}`);
        if (!res.ok) return;
        const data = await res.json();
        const rows = data.rows || [];

        const statusEl = document.getElementById("livelogs-status");
        if (statusEl) {
          statusEl.innerText = `${liveLogsPaused ? "Paused" : "Live"} • ${rows.length} rows (${data.query_time_ms || 0} ms)`;
        }

        if (!rows.length) {
          tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--text-dim);">No matching NAT flows in the last 2 minutes</td></tr>';
          return;
        }

        tbody.innerHTML = rows.map(r => {
          const protoUpper = String(r.protocol || "").toUpperCase();
          const protoCls = protoUpper === "TCP" ? "cyan" : (protoUpper === "UDP" ? "purple" : "green");
          return `
          <tr>
            <td style="color: var(--text-dim); font-family: monospace;">${r.timestamp}</td>
            <td><strong>${r.router_ip}</strong></td>
            <td style="font-family: monospace;">${r.src_ip}:${r.src_port}</td>
            <td style="font-family: monospace; color: var(--cyan);">${r.nat_src_ip}:${r.nat_src_port}</td>
            <td style="font-family: monospace;">${r.dst_ip}:${r.dst_port}</td>
            <td><span class="badge-tag ${protoCls}">${r.protocol}</span></td>
          </tr>
        `;
        }).join("");
      } catch (e) {
        console.error("Live logs fetch failed:", e);
      } finally {
        liveLogsFetching = false;
      }
    }



    /* ================= GRAFANA TIME PICKER LOGIC ================= */

    function toggleTimePicker(e) {

      if (e) e.stopPropagation();

      const popover = document.getElementById("grafana-popover");

      const btn = document.getElementById("time-picker-btn");

      popover.classList.toggle("open");

      btn.classList.toggle("active");

    }



    function selectQuickRange(minutes, label, el) {

      activeTimeMode = "relative";

      activeMinutes = minutes;

      activeStartTime = null;

      activeEndTime = null;

      activeRangeLabel = label;



      document.querySelectorAll(".quick-range-btn").forEach(b => b.classList.remove("active"));

      if (el) el.classList.add("active");



      document.getElementById("active-range-label").innerText = label;

      document.getElementById("health-window-text").innerText = label;

      document.getElementById("subs-window-text").innerText = label;

      

      toggleTimePicker();

      setupRefreshTimer();

      loadTelemetry();

    }



    function selectNamedRange(preset, label, el) {

      const now = new Date();

      let start = new Date();

      let end = new Date();



      if (preset === 'today') {

        start.setHours(0, 0, 0, 0);

      } else if (preset === 'yesterday') {

        start.setDate(start.getDate() - 1);

        start.setHours(0, 0, 0, 0);

        end.setDate(end.getDate() - 1);

        end.setHours(23, 59, 59, 999);

      }



      const stStr = toLocalISOString(start).replace('T', ' ');

      const etStr = toLocalISOString(end).replace('T', ' ');



      activeTimeMode = "absolute";

      activeStartTime = stStr;

      activeEndTime = etStr;

      activeRangeLabel = label;



      document.querySelectorAll(".quick-range-btn").forEach(b => b.classList.remove("active"));

      if (el) el.classList.add("active");



      document.getElementById("active-range-label").innerText = label;

      document.getElementById("health-window-text").innerText = `${label} (${stStr.slice(11,16)} - ${etStr.slice(11,16)})`;

      document.getElementById("subs-window-text").innerText = label;



      addRecentRange(stStr, etStr);

      toggleTimePicker();

      setupRefreshTimer();

      loadTelemetry();

    }



    function applyAbsoluteTimeRange() {

      let fromVal = document.getElementById("picker-from-input").value.trim();

      let toVal = document.getElementById("picker-to-input").value.trim();



      if (!fromVal) {

        alert("Please enter a valid From date/time (e.g. now-1h or YYYY-MM-DD HH:MM:SS)");

        return;

      }

      if (!toVal) toVal = "now";



      const now = new Date();

      let start = new Date();

      let end = new Date();



      // Parse From

      if (fromVal.startsWith("now-")) {

        const unit = fromVal.slice(4).trim();

        if (unit.endsWith("m")) start = new Date(now.getTime() - parseInt(unit, 10) * 60 * 1000);

        else if (unit.endsWith("h")) start = new Date(now.getTime() - parseInt(unit, 10) * 3600 * 1000);

        else if (unit.endsWith("d")) start = new Date(now.getTime() - parseInt(unit, 10) * 86400 * 1000);

      } else {

        start = new Date(fromVal.replace(' ', 'T'));

      }



      // Parse To

      if (toVal === "now") {

        end = now;

      } else if (toVal.startsWith("now-")) {

        const unit = toVal.slice(4).trim();

        if (unit.endsWith("m")) end = new Date(now.getTime() - parseInt(unit, 10) * 60 * 1000);

        else if (unit.endsWith("h")) end = new Date(now.getTime() - parseInt(unit, 10) * 3600 * 1000);

        else if (unit.endsWith("d")) end = new Date(now.getTime() - parseInt(unit, 10) * 86400 * 1000);

      } else {

        end = new Date(toVal.replace(' ', 'T'));

      }



      if (isNaN(start.getTime()) || isNaN(end.getTime())) {

        alert("Invalid Date format. Use YYYY-MM-DD HH:MM:SS (e.g. 2026-09-17 12:00:00)");

        return;

      }



      const stStr = toLocalISOString(start).replace('T', ' ');

      const etStr = toLocalISOString(end).replace('T', ' ');



      activeTimeMode = "absolute";

      activeStartTime = stStr;

      activeEndTime = etStr;

      activeRangeLabel = `${stStr.slice(5, 16)} to ${etStr.slice(5, 16)}`;



      document.querySelectorAll(".quick-range-btn").forEach(b => b.classList.remove("active"));

      document.getElementById("active-range-label").innerText = activeRangeLabel;

      document.getElementById("health-window-text").innerText = `${stStr} to ${etStr}`;

      document.getElementById("subs-window-text").innerText = `${stStr} to ${etStr}`;



      addRecentRange(stStr, etStr);

      toggleTimePicker();

      setupRefreshTimer();

      loadTelemetry();

    }



    function addRecentRange(st, et) {

      let recents = JSON.parse(localStorage.getItem("nat_ai_recent_ranges") || "[]");

      const entry = `${st} to ${et}`;

      recents = recents.filter(r => r !== entry);

      recents.unshift(entry);

      if (recents.length > 5) recents.pop();

      localStorage.setItem("nat_ai_recent_ranges", JSON.stringify(recents));

      loadRecentRanges();

    }



    function loadRecentRanges() {

      const recents = JSON.parse(localStorage.getItem("nat_ai_recent_ranges") || "[]");

      const container = document.getElementById("recent-ranges-container");

      if (recents.length === 0) {

        container.innerHTML = '<div style="font-size: 11px; color: #5f6672; padding: 4px;">No recent ranges</div>';

        return;

      }

      let html = "";

      recents.forEach(r => {

        html += `<div class="recent-range-item" onclick="applyRecentRangeString('${r}')">${r}</div>`;

      });

      container.innerHTML = html;

    }



    function applyRecentRangeString(str) {

      const parts = str.split(" to ");

      if (parts.length === 2) {

        document.getElementById("picker-from-input").value = parts[0];

        document.getElementById("picker-to-input").value = parts[1];

        applyAbsoluteTimeRange();

      }

    }



    function filterQuickRanges() {

      const q = (document.getElementById("quick-search-input").value || "").toLowerCase().trim();

      const buttons = document.querySelectorAll(".quick-range-btn");

      buttons.forEach(btn => {

        const text = btn.innerText.toLowerCase();

        btn.style.display = text.includes(q) ? "block" : "none";

      });

    }



    /* ================= USER MANAGEMENT & AUTH ================= */

    async function performLogin() {

      const u = document.getElementById("login-user").value.trim();

      const p = document.getElementById("login-pass").value;

      const errEl = document.getElementById("login-err");

      const btn = document.getElementById("btn-login");

      errEl.style.display = "none";



      if (!u || !p) {

        errEl.innerText = "Please enter both username and password";

        errEl.style.display = "block";

        return;

      }



      btn.disabled = true;

      btn.innerText = "Authenticating...";



      try {

        const res = await fetch("/api/v1/auth/login", {

          method: "POST",

          headers: {"Content-Type": "application/json"},

          body: JSON.stringify({username: u, password: p})

        });

        const data = await res.json();

        btn.disabled = false;

        btn.innerText = "Log In";



        if (res.ok) {

          authToken = data.token;

          currentUser = data.username;

          currentUserRole = data.role || "operator";

          

          localStorage.setItem("nat_ai_token", authToken);

          localStorage.setItem("nat_ai_user", currentUser);

          localStorage.setItem("nat_ai_role", currentUserRole);



          document.getElementById("login-overlay").style.display = "none";

          document.getElementById("user-display").innerText = currentUser;

          updateRoleVisibility();

          loadTelemetry();

          resetInactivityTimer();

        } else {

          errEl.innerText = data.detail || "Invalid username or password";

          errEl.style.display = "block";

        }

      } catch (e) {

        btn.disabled = false;

        btn.innerText = "Log In";

        errEl.innerText = "Network connection failed";

        errEl.style.display = "block";

      }

    }



    async function verifySession() {
      if (!authToken) {
        const loginOverlay = document.getElementById("login-overlay");
        if (loginOverlay) loginOverlay.style.display = "flex";
        return;
      }
      try {
        const res = await fetch("/api/v1/auth/me", {
          headers: {"Authorization": "Bearer " + authToken}
        });
        if (res.ok) {
          const data = await res.json();
          currentUser = data.username;
          currentUserRole = data.role || "operator";
          localStorage.setItem("nat_ai_user", currentUser);
          localStorage.setItem("nat_ai_role", currentUserRole);

          const loginOverlay = document.getElementById("login-overlay");
          if (loginOverlay) loginOverlay.style.display = "none";
          const userDisplay = document.getElementById("user-display");
          if (userDisplay) userDisplay.innerText = currentUser;
          updateRoleVisibility();
          resetInactivityTimer();
        } else if (res.status === 401) {
          localStorage.removeItem("nat_ai_token");
          localStorage.removeItem("nat_ai_user");
          localStorage.removeItem("nat_ai_role");
          const loginOverlay = document.getElementById("login-overlay");
          if (loginOverlay) loginOverlay.style.display = "flex";
        }
      } catch (e) {
        console.error("verifySession network error:", e);
      }
    }

    function logout() {

      localStorage.removeItem("nat_ai_token");

      localStorage.removeItem("nat_ai_user");

      localStorage.removeItem("nat_ai_role");

      location.reload();

    }



    function openPasswordModal() {

      document.getElementById("cp-current").value = "";

      document.getElementById("cp-new").value = "";

      document.getElementById("cp-confirm").value = "";

      document.getElementById("cp-status").style.display = "none";

      document.getElementById("modal-change-password").style.display = "flex";

    }



    function closePasswordModal() {

      document.getElementById("modal-change-password").style.display = "none";

    }



    async function submitPasswordChange() {

      const cur = document.getElementById("cp-current").value;

      const nw = document.getElementById("cp-new").value;

      const cf = document.getElementById("cp-confirm").value;

      const statusEl = document.getElementById("cp-status");



      if (!cur) {

        statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; Please enter your current password</span>';

        statusEl.style.display = "block";

        return;

      }

      if (nw.length < 4) {

        statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; New password must be at least 4 characters</span>';

        statusEl.style.display = "block";

        return;

      }

      if (nw !== cf) {

        statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; Passwords do not match</span>';

        statusEl.style.display = "block";

        return;

      }



      try {

        const res = await fetch("/api/v1/auth/change-password", {

          method: "POST",

          headers: {

            "Content-Type": "application/json",

            "Authorization": "Bearer " + authToken

          },

          body: JSON.stringify({current_password: cur, new_password: nw})

        });

        const data = await res.json();

        if (res.ok) {

          statusEl.innerHTML = '<span style="color: var(--success); font-weight: 600;">&#10004; Password updated successfully!</span>';

          statusEl.style.display = "block";

          setTimeout(() => closePasswordModal(), 1200);

        } else {

          statusEl.innerHTML = `<span style="color: var(--danger);">&#9888; ${data.detail || "Password update failed"}</span>`;

          statusEl.style.display = "block";

        }

      } catch (e) {

        statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; Network error</span>';

        statusEl.style.display = "block";

      }

    }



    async function loadUsersList() {
      if (currentUserRole !== "admin") return;
      try {
        const res = await fetch("/api/v1/users", {
          headers: {"Authorization": "Bearer " + authToken}
        });
        if (res.ok) {
          const data = await res.json();
          cachedUsers = data.users || [];
          
          let total = cachedUsers.length;
          let admins = 0, operators = 0;
          cachedUsers.forEach(u => {
            if (u.role === "admin") admins++;
            else operators++;
          });

          const elTotal = document.getElementById("kpi-user-total");
          const elAdmins = document.getElementById("kpi-user-admins");
          const elOps = document.getElementById("kpi-user-operators");
          const elBadge = document.getElementById("users-count-badge");

          if (elTotal) elTotal.innerText = total;
          if (elAdmins) elAdmins.innerText = admins;
          if (elOps) elOps.innerText = operators;
          if (elBadge) elBadge.innerText = `${total} Accounts`;

          let html = "";
          cachedUsers.forEach(u => {
            const isSelf = (u.username === currentUser);
            const isOnline = !!u.is_online;
            const dotStyle = isOnline
              ? "display: inline-block; vertical-align: middle; margin-right: 8px; width: 8px; height: 8px; background: var(--success); border-radius: 50%; box-shadow: 0 0 8px var(--success); animation: pulse 2s infinite;"
              : "display: inline-block; vertical-align: middle; margin-right: 8px; width: 8px; height: 8px; background: #ef4444; border-radius: 50%; box-shadow: 0 0 6px rgba(239, 68, 68, 0.6);";

            let roleHtml = "";
            if (u.username.toLowerCase() === "admin") {
              roleHtml = `<span class="badge-tag purple" style="font-weight: 600;" title="Primary Administrator account role is permanently locked">&#128274; ADMIN</span>`;
            } else {
              roleHtml = `
                <select class="form-control" style="display: inline-block; width: auto; min-width: 105px; padding: 3px 8px; font-size: 11px; height: 26px; background: var(--input-bg); border: 1px solid var(--border-light); color: ${u.role === 'admin' ? '#c084fc' : (u.role === 'operator' ? '#38bdf8' : '#4ade80')}; font-weight: 600; border-radius: 4px;" onchange="changeUserRole('${u.username}', this.value)">
                  <option value="operator" ${u.role === 'operator' ? 'selected' : ''} style="color: #38bdf8;">OPERATOR</option>
                  <option value="admin" ${u.role === 'admin' ? 'selected' : ''} style="color: #c084fc;">ADMIN</option>
                  <option value="viewer" ${u.role === 'viewer' ? 'selected' : ''} style="color: #4ade80;">VIEWER</option>
                </select>
              `;
            }

            html += `
              <tr>
                <td><span style="${dotStyle}" title="${isOnline ? 'Online' : 'Offline'}"></span><strong style="color: var(--text-main);">${u.username}</strong> ${isSelf ? '<span style="color: var(--text-dim); font-size: 10px;">(You)</span>' : ''}</td>
                <td>${roleHtml}</td>
                <td style="color: var(--text-dim);">${u.created_at || "--"}</td>
                <td style="color: var(--text-muted);">${u.last_login || "Never"}</td>
                <td style="text-align: right;">
                  <button class="btn-table-action" onclick="openAdminResetModal('${u.username}')">&#128273; Reset</button>
                  ${!isSelf && u.username.toLowerCase() !== 'admin' ? `<button class="btn-table-action danger" onclick="deleteUser('${u.username}')">&#128465; Delete</button>` : ''}
                </td>
              </tr>
            `;
          });
          const tbody = document.getElementById("tbody-users");
          if (tbody) tbody.innerHTML = html || '<tr><td colspan="5" style="text-align: center; color: var(--text-dim); padding: 24px;">No users found</td></tr>';
        }
      } catch (e) {
        console.error("Failed to load users:", e);
      }
    }

    async function changeUserRole(username, newRole) {
      if (username.toLowerCase() === "admin") {
        alert("The primary admin account role cannot be changed.");
        loadUsersList();
        return;
      }
      try {
        const res = await fetch(`/api/v1/users/${encodeURIComponent(username)}/role`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + authToken
          },
          body: JSON.stringify({ role: newRole })
        });
        const data = await res.json();
        if (res.ok) {
          loadUsersList();
        } else {
          alert(data.detail || "Failed to update user role");
          loadUsersList();
        }
      } catch (e) {
        alert("Network error updating user role");
        loadUsersList();
      }
    }

    async function submitCreateUser() {
      const uEl = document.getElementById("new-user-username") || document.getElementById("new-user-name");
      const pEl = document.getElementById("new-user-password") || document.getElementById("new-user-pass");
      const rEl = document.getElementById("new-user-role");
      const cEl = document.getElementById("new-user-pass-confirm");

      const u = uEl ? uEl.value.trim() : "";
      const p = pEl ? pEl.value : "";
      const r = rEl ? rEl.value : "operator";
      const c = cEl ? cEl.value : p;
      const statusEl = document.getElementById("create-user-status");

      if (u.length < 3) {
        if (statusEl) {
          statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; Username must be at least 3 characters</span>';
          statusEl.style.display = "block";
        }
        return;
      }
      if (p.length < 4) {
        if (statusEl) {
          statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; Password must be at least 4 characters</span>';
          statusEl.style.display = "block";
        }
        return;
      }
      if (c && p !== c) {
        if (statusEl) {
          statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; Passwords do not match</span>';
          statusEl.style.display = "block";
        }
        return;
      }

      try {
        const res = await fetch("/api/v1/users", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + authToken
          },
          body: JSON.stringify({username: u, password: p, role: r})
        });
        const data = await res.json();
        if (res.ok) {
          if (statusEl) {
            statusEl.innerHTML = `<span style="color: var(--success); font-weight: 600;">&#10004; ${data.message}</span>`;
            statusEl.style.display = "block";
          }
          if (uEl) uEl.value = "";
          if (pEl) pEl.value = "";
          if (cEl) cEl.value = "";
          loadUsersList();
          if (statusEl) setTimeout(() => { statusEl.style.display = "none"; }, 3000);
        } else {
          if (statusEl) {
            statusEl.innerHTML = `<span style="color: var(--danger);">&#9888; ${data.detail || "Creation failed"}</span>`;
            statusEl.style.display = "block";
          }
        }
      } catch (e) {
        if (statusEl) {
          statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; Network error</span>';
          statusEl.style.display = "block";
        }
      }
    }

    function openAdminResetModal(targetUser) {

      resetTargetUser = targetUser;

      document.getElementById("admin-reset-target-user").innerText = targetUser;

      document.getElementById("admin-reset-new-pwd").value = "";

      document.getElementById("admin-reset-status").style.display = "none";

      document.getElementById("modal-admin-reset-pwd").style.display = "flex";

    }



    function closeAdminResetModal() {

      document.getElementById("modal-admin-reset-pwd").style.display = "none";

    }



    async function submitAdminResetPassword() {

      const pwd = document.getElementById("admin-reset-new-pwd").value;

      const statusEl = document.getElementById("admin-reset-status");



      if (pwd.length < 4) {

        statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; New password must be at least 4 characters</span>';

        statusEl.style.display = "block";

        return;

      }



      try {

        const res = await fetch(`/api/v1/users/${resetTargetUser}/reset-password`, {

          method: "PUT",

          headers: {

            "Content-Type": "application/json",

            "Authorization": "Bearer " + authToken

          },

          body: JSON.stringify({new_password: pwd})

        });

        const data = await res.json();

        if (res.ok) {

          statusEl.innerHTML = `<span style="color: var(--success); font-weight: 600;">&#10004; ${data.message}</span>`;

          statusEl.style.display = "block";

          setTimeout(() => closeAdminResetModal(), 1200);

        } else {

          statusEl.innerHTML = `<span style="color: var(--danger);">&#9888; ${data.detail || "Reset failed"}</span>`;

          statusEl.style.display = "block";

        }

      } catch (e) {

        statusEl.innerHTML = '<span style="color: var(--danger);">&#9888; Network error</span>';

        statusEl.style.display = "block";

      }

    }



    async function deleteUser(username) {

      if (!confirm(`Are you sure you want to permanently delete account "${username}"?`)) return;

      try {

        const res = await fetch(`/api/v1/users/${username}`, {

          method: "DELETE",

          headers: {"Authorization": "Bearer " + authToken}

        });

        const data = await res.json();

        if (res.ok) {

          loadUsersList();

        } else {

          alert(data.detail || "Failed to delete user");

        }

      } catch (e) {

        alert("Network error");

      }

    }



    /* ================= TELEMETRY LOADING & DATA POPULATION ================= */

    function formatBytes(bytes, decimals = 1) {

      if (!bytes || bytes === 0) return '0 B';

      const k = 1024;

      const dm = decimals < 0 ? 0 : decimals;

      const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

      const i = Math.floor(Math.log(bytes) / Math.log(k));

      return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];

    }



    async function loadTelemetry() {

      try {

        let url = "/api/v1/telemetry";

        if (activeTimeMode === "relative") {

          url += `?minutes=${activeMinutes}`;

        } else if (activeTimeMode === "absolute" && activeStartTime && activeEndTime) {

          url += `?start_time=${encodeURIComponent(activeStartTime)}&end_time=${encodeURIComponent(activeEndTime)}`;

        }



        const res = await fetch(url);

        if (!res.ok) return;

        const data = await res.json();



        document.getElementById("health-last-updated").innerText = data.timestamp || new Date().toLocaleTimeString();

        var v6Pane = document.getElementById("v6-subs-pane");
        if (v6Pane && v6Pane.style.display !== "none" && typeof window.__v6LoadSubs === "function") {
          window.__v6LoadSubs();
        } else if (typeof window.__v4LoadTopDsts === "function") {
          window.__v4LoadTopDsts();
        }
        if (typeof refreshIPv6KPIs === "function") {
          refreshIPv6KPIs();
        }



        // System Health

        const sys = data.system || {};

        const cpuLoad = sys.load_avg ? `${sys.load_avg['1m']}` : "--";

        const cpuPct = sys.load_pct || 0;

        document.getElementById("kpi-cpu-load").innerText = `${cpuLoad} (${cpuPct}%)`;

        document.getElementById("kpi-cpu-bar").style.width = `${Math.min(100, cpuPct)}%`;

        document.getElementById("kpi-cpu-cores").innerText = `${sys.cpu_cores || 32} vCPUs`;

        document.getElementById("kpi-uptime").innerText = sys.uptime || "--";



        // Memory

        const mem = sys.memory || {};

        document.getElementById("kpi-mem-used").innerText = `${formatBytes(mem.used_bytes, 1)} (${mem.pct}%)`;

        document.getElementById("kpi-mem-bar").style.width = `${mem.pct || 0}%`;

        document.getElementById("kpi-mem-total").innerText = formatBytes(mem.total_bytes, 1);

        document.getElementById("kpi-mem-free").innerText = formatBytes(mem.free_bytes, 1);



        // Disk
        const disk = sys.disk || {};
        const elDiskFree = document.getElementById("kpi-disk-free");
        if (elDiskFree) elDiskFree.innerText = `${formatBytes(disk.root_free, 1)} Free`;
        const elDiskBar = document.getElementById("kpi-disk-bar");
        if (elDiskBar) elDiskBar.style.width = `${disk.root_pct || 2}%`;
        const elDiskUsed = document.getElementById("kpi-disk-used");
        if (elDiskUsed) elDiskUsed.innerText = `${formatBytes(disk.root_used, 1)} (${disk.root_pct}%)`;
        const elDiskTotal = document.getElementById("kpi-disk-total");
        if (elDiskTotal) elDiskTotal.innerText = formatBytes(disk.root_total, 1);

        // Disk I/O
        const diskIo = sys.disk_io || {};
        const elIoRate = document.getElementById("kpi-disk-io-rate");
        if (elIoRate) {
          const totMib = diskIo.total_mibs !== undefined ? diskIo.total_mibs : 0;
          elIoRate.innerText = formatDiskSpeed(totMib);
        }
        const elIoBar = document.getElementById("kpi-disk-io-bar");
        if (elIoBar) {
          const w = Math.min(100, Math.max(3, (diskIo.total_mibs || 0) * 5));
          elIoBar.style.width = `${w}%`;
        }
        const elIoRead = document.getElementById("kpi-disk-io-read");
        if (elIoRead) {
          const rMib = diskIo.read_mibs || 0;
          const rIops = diskIo.read_iops || 0;
          elIoRead.innerText = `${formatDiskSpeed(rMib)} (${rIops} IOPS)`;
        }
        const elIoWrite = document.getElementById("kpi-disk-io-write");
        if (elIoWrite) {
          const wMib = diskIo.write_mibs || 0;
          const wIops = diskIo.write_iops || 0;
          elIoWrite.innerText = `${formatDiskSpeed(wMib)} (${wIops} IOPS)`;
        }



        // Services

        const svcs = sys.services || {};

        updateServiceBadge("svc-clickhouse", svcs['clickhouse-server']);

        updateServiceBadge("svc-vector", svcs['vector']);


        updateServiceBadge("svc-agent", svcs['nat-ai-agent']);



        // Ingestion & Rates

        const ingest = data.ingestion || {};

        const currentEps = ingest.current_eps || 0;

        const windowEps = ingest.window_eps || 0;

        document.getElementById("kpi-eps").innerText = `~${Math.round(currentEps).toLocaleString()} eps`;

        document.getElementById("stat-fps").innerText = `~${Math.round(currentEps).toLocaleString()} eps`;

        document.getElementById("kpi-5m-rate").innerText = `~${Math.round(windowEps).toLocaleString()} eps`;

        document.getElementById("kpi-routers-count").innerText = `${ingest.active_routers_count || 0} Nodes`;

        document.getElementById("stat-routers").innerText = `${ingest.active_routers_count || 0} Online`;



        // Protocols

        const protocols = ingest.protocols || [];

        const renderProtoSplit = (barId, v6BarId, pctId, protoObj) => {
          const v4Pct = protoObj ? Number(protoObj.v4_pct ?? protoObj.pct ?? 0) : 0;
          const v6Pct = protoObj ? Number(protoObj.v6_pct ?? 0) : 0;
          const totPct = protoObj ? Number(protoObj.pct ?? (v4Pct + v6Pct)) : 0;
          const v4Bar = document.getElementById(barId);
          if (v4Bar) {
            const track = v4Bar.parentElement;
            if (track) {
              track.style.display = "flex";
              track.style.overflow = "hidden";
              let v6Bar = document.getElementById(v6BarId);
              if (!v6Bar) {
                v6Bar = document.createElement("div");
                v6Bar.id = v6BarId;
                v6Bar.style.cssText = "height:100%;background:#7c3aed;transition:width 0.3s ease;";
                track.appendChild(v6Bar);
              }
              v4Bar.style.background = "#2563eb";
              v4Bar.style.borderRadius = "0";
              v4Bar.style.width = `${Math.max(0, v4Pct)}%`;
              v6Bar.style.width = `${Math.max(0, v6Pct)}%`;
            }
          }
          const lbl = document.getElementById(pctId);
          if (lbl) {
            lbl.innerHTML = `${totPct}% <span style="font-weight:500;font-size:10.5px;margin-left:5px;"><span style="color:#2563eb;">v4 ${v4Pct}%</span> · <span style="color:#7c3aed;">v6 ${v6Pct}%</span></span>`;
          }
        };

        const tcpObj = protocols.find(p => p.protocol === "TCP");
        const udpObj = protocols.find(p => p.protocol === "UDP");
        renderProtoSplit("proto-tcp-bar", "proto-tcp-v6-bar", "proto-tcp-pct", tcpObj);
        renderProtoSplit("proto-udp-bar", "proto-udp-v6-bar", "proto-udp-pct", udpObj);



        // Top ports badges

        const topPorts = ingest.top_ports || [];

        const portBadgesHtml = topPorts.map(p => `<span class="badge-tag green">Port ${p.port} (${p.proto}): ${p.flows.toLocaleString()} flows</span>`).join("");

        document.getElementById("top-ports-badges").innerHTML = portBadgesHtml || '<span class="badge-tag green">Port 443 (HTTPS)</span>';



        // Storage

        const storage = data.storage || {};

        const totalRows = storage.total_rows || 0;

        const totalRowsStr = totalRows >= 1000000 ? (totalRows / 1000000).toFixed(2) + "M rows" : totalRows.toLocaleString() + " rows";

        document.getElementById("kpi-total-logs").innerText = totalRowsStr;

        document.getElementById("kpi-comp-ratio").innerText = `${storage.compression_ratio || 6.2}x Ratio`;

        document.getElementById("kpi-bytes-row").innerText = `${storage.bytes_per_row || 4.67} B/row`;



        // NAT Pools & Subscribers

        const nat = data.nat_pool || {};

        const priv = data.private_pool || {};

        document.getElementById("kpi-public-nat-count").innerText = `${nat.total_public_nat_ips || 0} Public IPs`;

        document.getElementById("kpi-nat-ips").innerText = `${nat.total_public_nat_ips || 0} IPs`;

        document.getElementById("kpi-priv-subs").innerText = `${(priv.total_private_subscribers || 0).toLocaleString()} Subs`;



        // Dedicated Subscriber KPIs

        const totalSubs = priv.total_private_subscribers || 0;

        const totalFlows = priv.total_flows || 0;

        document.getElementById("subs-kpi-total-subs").innerText = totalSubs.toLocaleString();

        document.getElementById("subs-kpi-sub-count").innerText = `${totalSubs.toLocaleString()} IPs`;

        document.getElementById("subs-kpi-total-flows").innerText = totalFlows >= 1000000 ? (totalFlows / 1000000).toFixed(2) + "M flows" : totalFlows.toLocaleString() + " flows";

        

        const winSec = (data.window && data.window.seconds) ? data.window.seconds : 300;

        document.getElementById("subs-kpi-flows-rate").innerText = `~${Math.round(totalFlows / winSec).toLocaleString()} eps`;



        cachedSubscribers = priv.top_subscribers || [];

        let heavyCount = 0, scannerCount = 0;

        cachedSubscribers.forEach(s => {

          if (s.behavior.includes("HEAVY")) heavyCount++;

          if (s.behavior.includes("SCANNER")) scannerCount++;

        });



        document.getElementById("subs-kpi-heavy-count").innerText = `${heavyCount} Subs`;

        document.getElementById("subs-kpi-heavy-pct").innerText = cachedSubscribers.length > 0 ? `${Math.round((heavyCount / cachedSubscribers.length) * 100)}%` : "0%";

        document.getElementById("subs-kpi-scanners-count").innerText = `${scannerCount} Threats`;



        // Table 1: Routers

        const routers = ingest.routers || [];

        populateLiveLogsRouters(routers);

        let rHtml = "";

        routers.forEach(r => {

          const lastSeen = String(r.last_seen || "").replace("T", " ").replace(/(\.\d+)?([+-]\d{2}:?\d{2}|Z)?$/, "").trim();

          rHtml += `

            <tr>

              <td><strong>${r.router_ip}</strong></td>

              <td><span style="color: var(--success); font-weight: 600;">${r.eps.toLocaleString()} eps</span></td>

              <td>${r.flows.toLocaleString()}</td>

              <td>${r.subscribers.toLocaleString()}</td>

              <td>${r.nat_ips}</td>

              <td style="color: var(--text-dim);">${lastSeen}</td>

              <td><span class="badge-tag green">ACTIVE</span></td>

            </tr>

          `;

        });

        document.getElementById("tbody-routers").innerHTML = rHtml || '<tr><td colspan="7">No active routers streaming</td></tr>';



        // Table 2: Public NAT Pool

        cachedNatList = (nat.top_nat_ips || []).slice();

        renderNatPoolTable();



        // Table 3: Private Pool Preview

        let pHtml = "";

        cachedSubscribers.slice(0, 50).forEach(s => {

          const isScanner = s.behavior.includes("SCANNER");

          const isHeavy = s.behavior.includes("HEAVY");

          const tagClass = isScanner ? "red" : (isHeavy ? "yellow" : "green");

          pHtml += `

            <tr>

              <td><strong style="color: #93c5fd;">${s.src_ip}</strong></td>

              <td>${s.router_ip}</td>

              <td>${s.flows.toLocaleString()}</td>

              <td><span style="color: ${isScanner ? 'var(--danger)' : 'inherit'}; font-weight: ${isScanner ? 'bold' : 'normal'};">${s.distinct_dests.toLocaleString()}</span></td>

              <td>${s.distinct_ports.toLocaleString()}</td>

              <td>${s.assigned_nat_ip}</td>

              <td><span class="badge-tag ${tagClass}">${s.behavior}</span></td>

              <td><button class="btn-table-action" onclick="investigateSubscriber('${s.src_ip}')">&#128269; Forensics</button></td>

            </tr>

          `;

        });

        const tbodyPrivate = document.getElementById("tbody-private");
        if (tbodyPrivate) {
          tbodyPrivate.innerHTML = pHtml || '<tr><td colspan="8">No subscribers recorded</td></tr>';
        }



        filterSubscribersTable();



      } catch (e) {

        console.error("Telemetry load failed:", e);

      }

    }



    
    // Multi-Column Subscriber Sorting State (Default: distinct_ports DESC)
    let currentSubsSortColumn = 'distinct_ports';
    let currentSubsSortDir = 'desc';

    function sortSubscribersBy(column) {
      if (column === 'distinct_ports') {
        // Distinct Ports in descending order cannot be changed (always high to low)
        currentSubsSortColumn = 'distinct_ports';
        currentSubsSortDir = 'desc';
      } else {
        if (currentSubsSortColumn === column) {
          // Toggle direction for other columns
          currentSubsSortDir = (currentSubsSortDir === 'desc') ? 'asc' : 'desc';
        } else {
          currentSubsSortColumn = column;
          currentSubsSortDir = (column === 'src_ip' || column === 'router_ip' || column === 'assigned_nat_ip' || column === 'behavior') ? 'asc' : 'desc';
        }
      }
      updateSubsSortIcons();
      filterSubscribersTable();
    }

    function updateSubsSortIcons() {
      const columns = ['src_ip', 'router_ip', 'flows', 'distinct_dests', 'distinct_ports', 'assigned_nat_ip', 'behavior'];
      columns.forEach(col => {
        const iconEl = document.getElementById(`sort-icon-${col}`);
        const thEl = iconEl ? iconEl.closest('th') : null;
        if (!iconEl) return;

        if (col === currentSubsSortColumn) {
          iconEl.innerHTML = currentSubsSortDir === 'desc' ? ' &#9660;' : ' &#9650;';
          if (thEl) {
            thEl.style.color = 'var(--accent)';
            thEl.style.fontWeight = '700';
          }
        } else if (col === 'distinct_ports') {
          // Show persistent secondary sort indicator
          iconEl.innerHTML = ' <span style="font-size: 9px; opacity: 0.6;" title="Permanent secondary tie-breaker">&#9660;</span>';
          if (thEl) {
            thEl.style.color = '';
            thEl.style.fontWeight = '';
          }
        } else {
          iconEl.innerHTML = '';
          if (thEl) {
            thEl.style.color = '';
            thEl.style.fontWeight = '';
          }
        }
      });

      const badgeEl = document.getElementById("subs-active-sort-badge");
      if (badgeEl) {
        const colLabels = {
          distinct_ports: "Distinct Ports",
          flows: "Window Flows",
          distinct_dests: "Unique Targets",
          src_ip: "Subscriber IP",
          router_ip: "Router Ingress",
          assigned_nat_ip: "Public NAT IP",
          behavior: "Behavior Tag"
        };
        const activeLabel = colLabels[currentSubsSortColumn] || currentSubsSortColumn;
        const arrow = currentSubsSortDir === 'desc' ? '&darr;' : '&uarr;';
        if (currentSubsSortColumn === 'distinct_ports') {
          badgeEl.innerHTML = `&bull; Sorted: Distinct Ports ${arrow} (Fixed)`;
          badgeEl.className = "badge-tag cyan";
        } else {
          badgeEl.innerHTML = `&bull; Sorted: ${activeLabel} ${arrow} (2nd: Distinct Ports &darr;)`;
          badgeEl.className = "badge-tag orange";
        }
      }
    }

    function filterSubscribersTable() {

      const search = (document.getElementById("subs-search-input").value || "").toLowerCase().trim();

      const routerFilter = document.getElementById("subs-filter-router").value || "ALL";

      const behaviorFilter = document.getElementById("subs-filter-behavior").value || "ALL";

      const tbody = document.getElementById("tbody-full-subscribers");



      let filtered = cachedSubscribers.filter(s => {

        if (routerFilter !== "ALL" && s.router_ip !== routerFilter) return false;

        if (behaviorFilter !== "ALL" && !s.behavior.includes(behaviorFilter)) return false;

        if (search) {

          const matchIp = s.src_ip.toLowerCase().includes(search);

          const matchNat = (s.assigned_nat_ip || "").toLowerCase().includes(search);

          const matchRouter = s.router_ip.toLowerCase().includes(search);

          const matchBehavior = s.behavior.toLowerCase().includes(search);

          if (!matchIp && !matchNat && !matchRouter && !matchBehavior) return false;

        }

        return true;

      });



      if (filtered.length === 0) {

        tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; color: var(--text-dim); padding: 30px;">&#9888;&#65039; No subscribers match filter criteria.</td></tr>`;

        return;

      }



      let html = "";

      const visibleSubs = window.__v4SubsShowAll ? filtered : filtered.slice(0, 10);
      const subsSubEl = document.getElementById("subs-table-sub");
      if (subsSubEl) {
        subsSubEl.textContent = `Showing Top ${window.__v4SubsShowAll ? "100" : "10"} Most Active Subscribers`;
      }
      const subsMoreBtn = document.getElementById("v4s-subs-more-btn");
      if (subsMoreBtn) {
        subsMoreBtn.textContent = window.__v4SubsShowAll ? "Show Top 10" : "More (Top 100) →";
      }
      visibleSubs.forEach((s, idx) => {

        const isScanner = s.behavior.includes("SCANNER");

        const isHeavy = s.behavior.includes("HEAVY");

        const tagClass = isScanner ? "red" : (isHeavy ? "yellow" : "green");

        

        const radiusInfo = (isSubsRadiusEnabled && subscriberRadiusCache[s.src_ip]) ? subscriberRadiusCache[s.src_ip] : null;

        const userBadge = radiusInfo && radiusInfo.username && radiusInfo.username !== "N/A"

          ? `<div style="font-size: 11px; color: #a78bfa; margin-top: 2px;">👤 <strong>${radiusInfo.username}</strong>${radiusInfo.name && radiusInfo.name !== 'N/A' ? ` <span style="color: var(--text-dim);">(${radiusInfo.name})</span>` : ''}</div>`

          : (isSubsRadiusEnabled && !radiusInfo ? `<div style="font-size: 10px; color: var(--text-dim); margin-top: 2px;">Resolving...</div>` : '');



        html += `

          <tr>

            <td style="color: var(--text-dim); font-size: 11px;">#${idx + 1}</td>

            <td>

              <strong style="color: #93c5fd; font-size: 12.5px;">${s.src_ip}</strong>

              ${userBadge}

            </td>

            <td><span style="color: var(--text-muted);">${s.router_ip}</span></td>

            <td><strong style="color: var(--text-main);">${s.flows.toLocaleString()}</strong></td>

            <td><span style="color: ${isScanner ? 'var(--danger)' : '#cbd5e1'}; font-weight: ${isScanner ? 'bold' : 'normal'};">${s.distinct_dests.toLocaleString()}</span></td>

            <td>${s.distinct_ports.toLocaleString()}</td>

            <td><strong style="color: var(--cyan);">${s.assigned_nat_ip}</strong></td>

            <td><span class="badge-tag ${tagClass}">${s.behavior}</span></td>

            <td style="text-align: right;">

              <button class="btn-table-action" onclick="investigateSubscriber('${s.src_ip}')">&#128269; Forensics Search</button>

            </td>

          </tr>

        `;

      });

      tbody.innerHTML = html;

    }



    let subscriberRadiusCache = {};

    let isSubsRadiusEnabled = false;



    async function toggleSubsRadius() {

      const checkbox = document.getElementById("toggle-subs-radius");

      isSubsRadiusEnabled = checkbox ? checkbox.checked : false;



      if (isSubsRadiusEnabled) {

        renderSubscribersTable();

        const missingIps = (allSubscribersData || [])

          .map(s => s.src_ip)

          .filter(ip => ip && !subscriberRadiusCache[ip]);



        if (missingIps.length > 0) {

          try {

            const res = await fetch("/api/v1/subscribers/enrich-radius", {

              method: "POST",

              headers: {

                "Content-Type": "application/json",

                "Authorization": "Bearer " + (authToken || localStorage.getItem('nat_ai_token'))

              },

              body: JSON.stringify({ subscribers: missingIps.slice(0, 100) })

            });

            if (res.ok) {

              const data = await res.json();

              if (data.data) {

                Object.assign(subscriberRadiusCache, data.data);

              }

            }

          } catch (e) {

            console.error("Error fetching subscriber RADIUS data:", e);

          }

        }

      }

      renderSubscribersTable();

    }



    function resetSubsFilter() {

      document.getElementById("subs-search-input").value = "";

      document.getElementById("subs-filter-router").value = "ALL";

      document.getElementById("subs-filter-behavior").value = "ALL";

      filterSubscribersTable();

    }



    function updateServiceBadge(elementId, isActive) {

      const el = document.getElementById(elementId);

      if (!el) return;

      if (isActive) {

        el.className = "badge-status active";

        el.innerText = "ACTIVE RUNNING";

      } else {

        el.className = "badge-status inactive";

        el.innerText = "OFFLINE / STOPPED";

      }

    }



    async function loadRoutersList() {

      try {

        const token = authToken || localStorage.getItem("nat_ai_token");
        const res = await fetch("/api/v1/export/routers", { headers: token ? { "Authorization": "Bearer " + token } : {} });

        if (res.ok) {

          const data = await res.json();

          const routers = data.routers || [];

          

          const select = document.getElementById("filter-router");

          select.innerHTML = '<option value="ALL">All Connected Routers</option>';

          routers.forEach(r => { select.innerHTML += `<option value="${r}">${r}</option>`; });



          const subsRouterSelect = document.getElementById("subs-filter-router");

          subsRouterSelect.innerHTML = '<option value="ALL">All Router Nodes</option>';

          routers.forEach(r => { subsRouterSelect.innerHTML += `<option value="${r}">${r}</option>`; });

        }

      } catch (e) {}

    }



    function investigateSubscriber(ip) {

      switchView('export');

      applyExportPreset('15m');

      document.getElementById('filter-src-ip').value = ip;

      document.getElementById('filter-nat-ip').value = "";

      document.getElementById('filter-nat-port').value = "";

      document.getElementById('filter-src-port').value = "";

      document.getElementById('filter-dst-ip').value = "";

      document.getElementById('filter-dst-port').value = "";

      document.getElementById('filter-router').value = "ALL";

      document.getElementById('filter-protocol').value = "ALL";

      setTimeout(() => {

        previewLogs();

      }, 100);

    }



    /* ================= FORENSICS LOGIC ================= */

    function toLocalISOString(date) {

      const pad = (n) => String(n).padStart(2, '0');

      const y = date.getFullYear();

      const m = pad(date.getMonth() + 1);

      const d = pad(date.getDate());

      const hh = pad(date.getHours());

      const mm = pad(date.getMinutes());

      const ss = pad(date.getSeconds());

      return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;

    }



    function applyExportPreset(preset, evt) {

      const now = new Date();

      let start = new Date();

      let end = new Date();



      document.querySelectorAll(".preset-chip").forEach(c => {

        c.classList.remove("active");

        if (!evt && c.getAttribute('onclick') && c.getAttribute('onclick').includes(`'${preset}'`)) {

          c.classList.add("active");

        }

      });

      if (evt && evt.target) evt.target.classList.add("active");



      if (preset === '15m') start = new Date(now.getTime() - 15 * 60 * 1000);

      else if (preset === '1h') start = new Date(now.getTime() - 60 * 60 * 1000);

      else if (preset === '6h') start = new Date(now.getTime() - 6 * 60 * 60 * 1000);

      else if (preset === '24h') start = new Date(now.getTime() - 24 * 60 * 60 * 1000);

      else if (preset === 'today') start.setHours(0, 0, 0, 0);

      else if (preset === 'yesterday') {

        start.setDate(start.getDate() - 1);

        start.setHours(0, 0, 0, 0);

        end.setDate(end.getDate() - 1);

        end.setHours(23, 59, 59, 999);

      }



      document.getElementById("filter-start-time").value = toLocalISOString(start);

      document.getElementById("filter-end-time").value = toLocalISOString(end);

    }



    function resetForensicFilters() {

      applyExportPreset('1h');

      document.getElementById("filter-router").value = "ALL";

      document.getElementById("filter-protocol").value = "ALL";

      document.getElementById("filter-nat-ip").value = "";

      document.getElementById("filter-nat-port").value = "";

      document.getElementById("filter-src-ip").value = "";

      document.getElementById("filter-src-port").value = "";

      document.getElementById("filter-dst-ip").value = "";

      document.getElementById("filter-dst-port").value = "";

      document.getElementById("filter-limit").value = "5000";

      document.getElementById("export-action-status").innerText = "Filters reset to defaults";

      document.getElementById("export-total-badge").innerText = "--";

      document.getElementById("export-latency-badge").innerText = "-- ms";

      document.getElementById("tbody-export-preview").innerHTML = `

        <tr>

          <td colspan="6" style="text-align: center; padding: 36px 0; color: var(--text-dim);">

            <div>&#128269; Select your filters above and click <strong>"Live Preview"</strong> or <strong>"Download Excel"</strong> to extract matching records.</div>

          </td>

        </tr>

      `;

    }



    function getFilterPayload() {

      const detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

      return {

        start_time: document.getElementById("filter-start-time").value || null,

        end_time: document.getElementById("filter-end-time").value || null,

        router_ip: document.getElementById("filter-router").value || "ALL",

        protocol: document.getElementById("filter-protocol").value || "ALL",

        nat_src_ip: document.getElementById("filter-nat-ip").value.trim() || null,

        nat_src_port: parseInt(document.getElementById("filter-nat-port").value, 10) || null,

        src_ip: document.getElementById("filter-src-ip").value.trim() || null,

        src_port: parseInt(document.getElementById("filter-src-port").value, 10) || null,

        dst_ip: document.getElementById("filter-dst-ip").value.trim() || null,

        dst_port: parseInt(document.getElementById("filter-dst-port").value, 10) || null,

        timezone: detectedTz,

        limit: parseInt(document.getElementById("filter-limit").value, 10) || 5000

      };

    }



    async function previewLogs(withRadius = false) {

      if (typeof isExporterIPv6 === "function" && isExporterIPv6()) {
        return previewIPv6Logs();
      }

      const payload = getFilterPayload();

      payload.with_radius = Boolean(withRadius);

      const statusEl = document.getElementById("export-action-status");

      const tbody = document.getElementById("tbody-export-preview");

      const previewBtn = document.getElementById("btn-preview-export");

      const previewRadiusBtn = document.getElementById("btn-preview-radius-export");



      statusEl.innerText = withRadius ? "Querying ClickHouse & resolving RADIUS sessions..." : "Querying ClickHouse records...";

      if (previewBtn) previewBtn.disabled = true;

      if (previewRadiusBtn) previewRadiusBtn.disabled = true;

      tbody.innerHTML = `

        <tr>

          <td colspan="7" style="text-align: center; padding: 36px 0; color: var(--accent);">

            <div style="display: inline-block; animation: pulse 1s infinite;">&#9889; Scanning ClickHouse partitions (${payload.timezone})${withRadius ? ' & correlating RADIUS...' : ''}</div>

          </td>

        </tr>

      `;



      try {

        const res = await fetch("/api/v1/export/preview", {

          method: "POST",

          headers: {

            "Content-Type": "application/json",

            "Authorization": "Bearer " + authToken

          },

          body: JSON.stringify(payload)

        });



        if (previewBtn) previewBtn.disabled = false;

        if (previewRadiusBtn) previewRadiusBtn.disabled = false;



        if (res.ok) {

          const resp = await res.json();

          const data = resp.data || {};

          const rows = data.rows || [];

          const totalCount = data.total_count || 0;

          const latency = data.query_time_ms || 0;



          document.getElementById("export-total-badge").innerText = totalCount >= 1000000 ? (totalCount / 1000000).toFixed(2) + "M rows" : totalCount.toLocaleString() + " rows";

          document.getElementById("export-latency-badge").innerText = `${latency} ms`;

          statusEl.innerHTML = `<span style="color: var(--success); font-weight: 600;">&#10004; Query completed in ${latency}ms (${totalCount.toLocaleString()} matches)${withRadius ? ' with RADIUS usernames' : ''}</span>`;



          if (rows.length === 0) {

            tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 36px 0; color: var(--warning);">&#9888;&#65039; No matching forensic translations found for selected criteria.</td></tr>`;

            return;

          }



          let html = "";

          rows.forEach(r => {

            const protoBadge = r.protocol === "TCP" ? "badge-tag" : "badge-tag purple";

            const userStr = r.username && r.username !== "--" && r.username !== "N/A"

              ? `<strong style="color: #c084fc;">👤 ${r.username}</strong>`

              : `<span style="color: var(--text-dim);">--</span>`;



            html += `

              <tr>

                <td style="color: #cbd5e1;">${r.timestamp}</td>

                <td><span style="color: var(--text-muted);">${r.router_ip}</span></td>

                <td><span class="${protoBadge}">${r.protocol}</span></td>

                <td><strong style="color: #93c5fd;">${r.subscriber}</strong></td>

                <td>${userStr}</td>

                <td><strong style="color: var(--cyan);">${r.public_nat}</strong></td>

                <td><span style="color: #a7f3d0;">${r.destination}</span></td>

              </tr>

            `;

          });

          tbody.innerHTML = html;



        } else {

          statusEl.innerText = "Query execution error";

          tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--danger);">Failed to execute preview query.</td></tr>`;

        }

      } catch (e) {

        if (previewBtn) previewBtn.disabled = false;

        if (previewRadiusBtn) previewRadiusBtn.disabled = false;

        statusEl.innerText = "Network connection failed";

        tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--danger);">Error connecting to backend service.</td></tr>`;

      }

    }



    async function downloadLogs(format = 'xlsx', enriched = false) {

      if (typeof isExporterIPv6 === "function" && isExporterIPv6()) {
        return downloadIPv6Logs();
      }

      const payload = getFilterPayload();

      payload.format = format;

      payload.enriched = Boolean(enriched);

      const statusEl = document.getElementById("export-action-status");

      const btn = enriched ? document.getElementById("btn-download-nta-xlsx") : document.getElementById("btn-download-xlsx");

      

      const originalText = btn ? btn.innerHTML : "";

      if (btn) {

        btn.disabled = true;

        btn.innerHTML = `<span>&#8987; Exporting ${enriched ? 'NTA 14-Col...' : `${payload.limit.toLocaleString()} rows...`}</span>`;

      }

      statusEl.innerHTML = `<span style="color: var(--accent);">&#9889; Generating ${enriched ? 'NTA Lawful Interception Report (with RADIUS)' : `${format.toUpperCase()} export file`} in memory...</span>`;



      try {

        const res = await fetch("/api/v1/export/download", {

          method: "POST",

          headers: {

            "Content-Type": "application/json",

            "Authorization": "Bearer " + authToken

          },

          body: JSON.stringify(payload)

        });



        if (btn) {

          btn.disabled = false;

          btn.innerHTML = originalText;

        }



        if (res.ok) {

          const blob = await res.blob();

          const contentDisposition = res.headers.get('Content-Disposition') || '';

          let filename = enriched 

            ? `NTA_Lawful_Interception_Report_${new Date().toISOString().slice(0,10)}.${format}`

            : `NAT_Forensic_Export_${new Date().toISOString().slice(0,10)}.${format}`;

          if (contentDisposition && contentDisposition.indexOf('filename=') !== -1) {

            const matches = /filename="?([^"]+)"?/.exec(contentDisposition);

            if (matches != null && matches[1]) filename = matches[1];

          }



          const url = window.URL.createObjectURL(blob);

          const a = document.createElement('a');

          a.style.display = 'none';

          a.href = url;

          a.download = filename;

          document.body.appendChild(a);

          a.click();

          window.URL.revokeObjectURL(url);

          document.body.removeChild(a);



          statusEl.innerHTML = `<span style="color: var(--success); font-weight: 600;">&#10004; Successfully downloaded ${filename} (${formatBytes(blob.size)})</span>`;

        } else {

          statusEl.innerHTML = `<span style="color: var(--danger);">&#9888;&#65039; Export error (${res.status}). Try reducing the record limit.</span>`;

        }

      } catch (e) {

        if (btn) {

          btn.disabled = false;

          btn.innerHTML = originalText;

        }

        statusEl.innerHTML = `<span style="color: var(--danger);">&#9888;&#65039; Download failed. Network connection interrupted.</span>`;

      }

    }

  

    // -------------------------------------------------------------

    // Threat Shield & MikroTik Synchronization UI Functions

    // -------------------------------------------------------------

    let currentThreatConfig = { min_ports: 1000, max_subscribers: 4, flood_min_flows: 10000, enabled: true };

    let currentSyncEnabled = true;



    function updateThreatThresholdLabels() {

      const minPorts = currentThreatConfig.min_ports || 1000;

      const maxSubs = currentThreatConfig.max_subscribers !== undefined ? currentThreatConfig.max_subscribers : 4;

      const subHosts = currentThreatConfig.subnet_min_hosts || 8;

      const subFlows = currentThreatConfig.subnet_min_flows || 20000;

      

      const headerLabel = document.getElementById("threat-header-label");

      if (headerLabel) {

        headerLabel.innerHTML = `MikroTik Scanner &amp; Flood Shield &bull; Router: <strong>192.0.2.1</strong> (List: <code>scanner</code> &bull; &ge;${minPorts} Ports, &le;${maxSubs} Subs)`;

      }

      const threshKpi = document.getElementById("kpi-threat-threshold-label");

      if (threshKpi) {

        threshKpi.innerText = `\u2265${minPorts} Ports \u2022 \u2264${maxSubs} Subs`;

      }

      const syncKpiSub = document.getElementById("kpi-sync-threshold-sub");

      if (syncKpiSub) {

        syncKpiSub.innerText = `\u2265${minPorts} ports, \u2264${maxSubs} subs`;

      }

    }



    let currentRouterFleet = [];

    let selectedThreatRouter = 'all';



    async function loadRouters() {

      try {

        const res = await fetch("/api/v1/routers", {

          headers: { "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}` }

        });

        if (res.ok) {

          const data = await res.json();

          currentRouterFleet = data.routers || [];

          

          // Populate Threat View Router Selector Dropdown

          const selectEl = document.getElementById("select-threat-router");

          if (selectEl) {

            let opts = '<option value="all">🌐 All Fleet Routers (Aggregated)</option>';

            currentRouterFleet.forEach(r => {

              const icon = r.vendor === 'juniper' ? '⚡' : '🛡️';

              const selected = r.router_id === selectedThreatRouter ? 'selected' : '';

              opts += `<option value="${r.router_id}" ${selected}>${icon} ${r.name} (${r.ip})</option>`;

            });

            selectEl.innerHTML = opts;

          }



          // Populate Add Threat Target Router Dropdown

          const addTargetEl = document.getElementById("add-threat-target-router");

          if (addTargetEl) {

            let addOpts = '<option value="all">🌐 All Enabled Fleet Routers</option>';

            currentRouterFleet.forEach(r => {

              const icon = r.vendor === 'juniper' ? '⚡' : '🛡️';

              addOpts += `<option value="${r.router_id}">${icon} ${r.name} (${r.ip})</option>`;

            });

            addTargetEl.innerHTML = addOpts;

          }



          renderRouterFleetTable(currentRouterFleet);

        }

      } catch (err) {

        console.error("Error loading router fleet:", err);

      }

    }



        
    function updateScopeVisuals(scope) {
      const selectEl = document.getElementById("select-enforcement-scope");
      const badgeEl = document.getElementById("active-scope-badge");
      if (!selectEl) return;

      if (selectEl.value !== scope) {
        selectEl.value = scope;
      }

      const scopeMeta = {
        fleet_wide: {
          color: "var(--accent)",
          borderColor: "rgba(59, 130, 246, 0.5)",
          badgeClass: "badge-tag cyan",
          label: "Fleet-Wide Active",
          title: "Active Policy: 🌐 All Fleet Routers (AS-Wide Autonomous Mitigation)"
        },
        originating_router: {
          color: "var(--success)",
          borderColor: "rgba(16, 185, 129, 0.5)",
          badgeClass: "badge-tag green",
          label: "Originating Active",
          title: "Active Policy: 🎯 Originating Router Only (Isolated Gateway Table)"
        },
        hybrid: {
          color: "var(--warning)",
          borderColor: "rgba(245, 158, 11, 0.5)",
          badgeClass: "badge-tag orange",
          label: "Hybrid Active",
          title: "Active Policy: ⚡ Smart Hybrid Mode (Local Scans on Originating, Large Sweeps Fleet-Wide)"
        }
      };

      const meta = scopeMeta[scope] || scopeMeta.fleet_wide;
      selectEl.style.color = meta.color;
      selectEl.style.borderColor = meta.borderColor;
      selectEl.title = meta.title;

      if (badgeEl) {
        badgeEl.className = meta.badgeClass;
        badgeEl.innerHTML = `&bull; ${meta.label}`;
      }
    }

    async function onEnforcementScopeChange() {
      const selectEl = document.getElementById("select-enforcement-scope");
      if (!selectEl) return;
      const newScope = selectEl.value;
      updateScopeVisuals(newScope);
      const statusEl = document.getElementById("threat-sync-status");

      try {
        const res = await fetch("/api/v1/threats/config", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}`
          },
          body: JSON.stringify({ enforcement_scope: newScope })
        });

        if (res.ok) {
          const data = await res.json();
          currentThreatConfig = data.config || currentThreatConfig;
          if (statusEl) {
            statusEl.style.display = "block";
            statusEl.style.background = "rgba(16, 185, 129, 0.15)";
            statusEl.style.color = "var(--success)";
            statusEl.style.border = "1px solid rgba(16, 185, 129, 0.3)";
            const labels = {
              fleet_wide: "🌐 All Fleet Routers (AS-Wide Perimeter Defense)",
              originating_router: "🎯 Originating Router Only (Localized Isolation)",
              hybrid: "⚡ Smart Hybrid Mode (Scans -> Local, Sweeps -> Fleet-Wide)"
            };
            statusEl.innerHTML = `&#10003; <strong>Enforcement Scope Updated:</strong> ${labels[newScope] || newScope}`;
            setTimeout(() => { statusEl.style.display = "none"; }, 5000);
          }
          updateThreatThresholdLabels();
        }
      } catch (err) {
        console.error("Error updating enforcement scope:", err);
      }
    }

    function onThreatRouterChange() {

      const selectEl = document.getElementById("select-threat-router");

      if (selectEl) {

        selectedThreatRouter = selectEl.value;

      }

      loadThreatData();

    }



    async function loadThreatData() {

      try {

        const [scannersRes, fleetRes, configRes, aiFeedRes] = await Promise.all([
          fetch("/api/v1/threats/scanners?minutes=15", {
            headers: { "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}` }
          }),
          fetch(`/api/v1/threats/fleet-list?router_id=${selectedThreatRouter}`, {
            headers: { "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}` }
          }),
          fetch("/api/v1/threats/config", {
            headers: { "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}` }
          }),
          fetch("/api/v1/threats/ai-feed", {
            headers: { "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}` }
          })
        ]);



        if (scannersRes.status === 401 || fleetRes.status === 401 || configRes.status === 401) {

          logout();

          return;

        }



        const scannersData = await scannersRes.json();

        const fleetData = await fleetRes.json();

        if (configRes.ok) {

          const cfgData = await configRes.json();

          if (cfgData.config) {

            currentThreatConfig = cfgData.config;

          }

        }



        const minPorts = scannersData.min_ports_threshold || currentThreatConfig.min_ports || 1000;

        const maxSubs = scannersData.max_subscribers_threshold !== undefined ? scannersData.max_subscribers_threshold : (currentThreatConfig.max_subscribers !== undefined ? currentThreatConfig.max_subscribers : 4);



        // Update Sync Engine Toggle UI State

        const syncState = scannersData.sync_state || fleetData.sync_state || currentThreatConfig || { enabled: true };

        updateSyncUiState(syncState.enabled !== false, syncState);



        let aiVerdicts = [];
        if (aiFeedRes && aiFeedRes.ok) {
          try {
            const aiJson = await aiFeedRes.json();
            if (aiJson && aiJson.data && Array.isArray(aiJson.data.verdicts)) {
              aiVerdicts = aiJson.data.verdicts;
            }
          } catch (e) {}
        }
        renderThreatCandidates(scannersData.candidates || [], aiVerdicts);

        renderMikrotikEntries(fleetData.entries || []);

        // Load Threat Whitelist
        loadThreatWhitelist();
        if (typeof loadQuarantineEntries === 'function') loadQuarantineEntries();



        // Update Dynamic Header & KPI Labels

        updateThreatThresholdLabels();



        // Update KPIs

        const candidates = scannersData.candidates || [];

        const entries = fleetData.entries || [];

        const sweeps = candidates.filter(c => c.threat_type === "UDP_PORT_SWEEP" || c.threat_type === "SUBNET_SWEEP").length;

        const pending = candidates.filter(c => !c.is_blocked_in_mikrotik).length;



        document.getElementById("kpi-threat-candidates").innerText = candidates.length;

        document.getElementById("kpi-threat-sweeps").innerText = `${sweeps} sweeps`;

        document.getElementById("kpi-mikrotik-blocked").innerText = entries.length;

        document.getElementById("kpi-threat-pending").innerText = pending;

        document.getElementById("kpi-threat-pending-sub").innerText = pending > 0 ? `${pending} ready to block` : "All blocked";

        document.getElementById("badge-threat-count").innerText = pending > 0 ? `${pending} NEW` : "SYNCED";



      } catch (err) {

        console.error("Error loading threat data:", err);

      }

    }



    function updateSyncUiState(enabled, syncState) {
      currentSyncEnabled = enabled;
      const toggleBtn = document.getElementById("btn-toggle-sync");
      const dotEl = document.getElementById("dot-sync-status");
      const statusVal = document.getElementById("kpi-sync-status-val");
      const subDesc = document.getElementById("kpi-sync-sub-desc");
      const threshSub = document.getElementById("kpi-sync-threshold-sub");
      const syncCard = document.getElementById("kpi-card-sync-service");
      const syncIcon = document.getElementById("kpi-sync-icon");
      const statusBanner = document.getElementById("threat-sync-status");

      const hasAiKeys = (syncState && syncState.has_ai_keys !== undefined) ? !!syncState.has_ai_keys : (window.hasAiApiKeys !== undefined ? window.hasAiApiKeys : true);
      window.hasAiApiKeys = hasAiKeys;

      const minPorts = (syncState && (syncState.udp_sweep_min_ports || syncState.min_ports)) || (currentThreatConfig && currentThreatConfig.min_ports) || 1000;
      const maxSubs = (syncState && (syncState.max_subscribers_for_block || syncState.max_subscribers)) || (currentThreatConfig && currentThreatConfig.max_subscribers) || 4;

      if (threshSub) {
        threshSub.innerHTML = `&ge;${minPorts} ports, &le;${maxSubs} subs`;
      }

      if (!hasAiKeys) {
        // Strict guardrail: Automated sync is completely blocked without AI API keys
        if (toggleBtn) {
          toggleBtn.innerHTML = "&#128683; Threat Sync Blocked (No AI Keys)";
          toggleBtn.title = "Automated sync is blocked because no AI API keys are configured. You must add threat rules manually or configure an AI API key.";
          toggleBtn.style.color = "#fbbf24";
          toggleBtn.style.borderColor = "rgba(245, 158, 11, 0.4)";
          toggleBtn.style.background = "rgba(245, 158, 11, 0.1)";
        }
        if (dotEl) { dotEl.style.background = "#fbbf24"; }
        if (statusVal) { statusVal.innerText = "BLOCKED (No AI Keys)"; statusVal.style.color = "#fbbf24"; }
        if (subDesc) { subDesc.innerText = "Automated sync disabled. Add threat rules manually."; }
        if (syncIcon) { syncIcon.innerHTML = "&#9888;&#65039;"; }
        if (syncCard) { syncCard.className = "kpi-card warning"; }

        if (statusBanner) {
          statusBanner.style.display = "block";
          statusBanner.style.background = "rgba(245, 158, 11, 0.15)";
          statusBanner.style.color = "var(--warning)";
          statusBanner.style.border = "1px solid rgba(245, 158, 11, 0.35)";
          statusBanner.innerHTML = `<div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
            <div>
              <strong>⚠️ Automated Threat Sync Strictly Blocked:</strong> No active Gemini AI API keys configured. Automated mitigation is disabled to prevent false-positive service disruptions.
            </div>
            <div style="display: flex; gap: 8px;">
              <button class="btn-refresh" onclick="openAddAddressModal()" style="padding: 4px 10px; font-size: 11px; font-weight: 600;">➕ Add Threat Rule Manually</button>
              <button class="btn-action primary" onclick="openAIKeysModal()" style="padding: 4px 10px; font-size: 11px; font-weight: 600;">🔑 Configure AI Keys</button>
            </div>
          </div>`;
        }
        return;
      }

      if (toggleBtn) {
        if (enabled) {
          toggleBtn.innerHTML = "&#9209; Stop Threat Shield";
          toggleBtn.title = "Pause AI Threat Reasoning & Prefix/Address-list Sync";
          toggleBtn.style.color = "#f87171";
          toggleBtn.style.borderColor = "rgba(239, 68, 68, 0.4)";
          toggleBtn.style.background = "rgba(239, 68, 68, 0.1)";
          if (dotEl) { dotEl.style.background = "var(--green)"; }
          if (statusVal) { statusVal.innerText = "Active (15m)"; statusVal.style.color = "var(--green)"; }
          if (subDesc) { subDesc.innerText = "AI reasoning & router sync ACTIVE"; }
          if (syncIcon) { syncIcon.innerHTML = "&#128994;"; }
          if (syncCard) { syncCard.className = "kpi-card cyan"; }
        } else {
          toggleBtn.innerHTML = "&#9654; Resume Threat Shield";
          toggleBtn.title = "Resume AI Threat Reasoning & Prefix/Address-list Sync";
          toggleBtn.style.color = "#34d399";
          toggleBtn.style.borderColor = "rgba(52, 211, 153, 0.4)";
          toggleBtn.style.background = "rgba(52, 211, 153, 0.1)";
          if (dotEl) { dotEl.style.background = "var(--danger)"; }
          if (statusVal) { statusVal.innerText = "STOPPED (Paused)"; statusVal.style.color = "var(--danger)"; }
          if (subDesc) { subDesc.innerText = "AI reasoning & router sync PAUSED"; }
          if (syncIcon) { syncIcon.innerHTML = "&#128308;"; }
          if (syncCard) { syncCard.className = "kpi-card danger"; }
        }
      }
    }

    async function toggleMikrotikSync() {
      if (window.hasAiApiKeys === false && !currentSyncEnabled) {
        alert("Cannot enable Automated Threat Sync: No active Gemini AI API keys configured.\n\nAutomated syncing is strictly blocked to prevent false-positive blocks without LLM reasoning.\n\nPlease add a Gemini API key in System Management > AI Keys first, or add threat rules manually using '+ Add Threat Rule'.");
        openAIKeysModal();
        return;
      }

      const newEnabled = !currentSyncEnabled;
      const toggleBtn = document.getElementById("btn-toggle-sync");
      if (toggleBtn) {
        toggleBtn.disabled = true;
        toggleBtn.innerText = newEnabled ? "Resuming..." : "Stopping...";
      }

      try {
        const res = await fetch("/api/v1/threats/sync/toggle", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}`
          },
          body: JSON.stringify({ enabled: newEnabled })
        });
        const data = await res.json();
        if (res.ok) {
          updateSyncUiState(newEnabled, data.sync_state);
          const statusBanner = document.getElementById("threat-sync-status");
          if (statusBanner) {
            statusBanner.style.display = "block";
            if (newEnabled) {
              statusBanner.style.background = "rgba(16, 185, 129, 0.15)";
              statusBanner.style.color = "var(--success)";
              statusBanner.style.border = "1px solid rgba(16, 185, 129, 0.3)";
              statusBanner.innerHTML = `&#10003; <strong>Threat Shield Resumed:</strong> AI threat reasoning and address-list / prefix-list sync are now <strong>ACTIVE</strong>.`;
            } else {
              statusBanner.style.background = "rgba(239, 68, 68, 0.15)";
              statusBanner.style.color = "var(--danger)";
              statusBanner.style.border = "1px solid rgba(239, 68, 68, 0.3)";
              statusBanner.innerHTML = `&#9888; <strong>Threat Shield Stopped:</strong> AI threat reasoning and address-list / prefix-list sync are now <strong>PAUSED</strong>.`;
            }
          }
        } else {
          alert(`Threat Shield: ${data.detail || data.message || 'Failed to update sync state'}`);
          if (data.detail && data.detail.includes("AI API keys")) {
            openAIKeysModal();
          }
        }
      } catch (err) {
        alert(`Error toggling sync: ${err.message}`);
      } finally {
        if (toggleBtn) toggleBtn.disabled = false;
        loadThreatData();
      }

    }



    function openThreatConfigModal() {

      document.getElementById("cfg-subnet-hosts").value = currentThreatConfig.subnet_min_hosts || 8;

      document.getElementById("cfg-subnet-ports").value = currentThreatConfig.subnet_min_ports || 100;

      document.getElementById("cfg-subnet-flows").value = currentThreatConfig.subnet_min_flows || 2000;

      document.getElementById("cfg-min-ports").value = currentThreatConfig.min_ports || 1000;

      document.getElementById("cfg-flood-flows").value = currentThreatConfig.flood_min_flows || 10000;

      document.getElementById("cfg-max-subs").value = currentThreatConfig.max_subscribers !== undefined ? currentThreatConfig.max_subscribers : 4;

      document.getElementById("cfg-sync-enabled").checked = currentThreatConfig.enabled !== false;

      document.getElementById("cfg-sub-flows").value = currentThreatConfig.private_ip_flow_threshold || 2500;

      document.getElementById("cfg-sub-targets").value = currentThreatConfig.private_ip_target_threshold || 400;

      document.getElementById("cfg-sub-ports").value = currentThreatConfig.private_ip_port_threshold || 1000;

      document.getElementById("cfg-nat-exhaustion").value = currentThreatConfig.port_exhaustion_threshold || 45000;

      document.getElementById("cfg-dest-spike").value = currentThreatConfig.destination_spike_flows || 150000;

      document.getElementById("cfg-status").style.display = "none";

      document.getElementById("modal-threat-config").style.display = "flex";

    }



    function closeThreatConfigModal() {

      document.getElementById("modal-threat-config").style.display = "none";

    }



    async function submitThreatConfig() {

      const subnetHosts = parseInt(document.getElementById("cfg-subnet-hosts").value, 10);

      const subnetPorts = parseInt(document.getElementById("cfg-subnet-ports").value, 10);

      const subnetFlows = parseInt(document.getElementById("cfg-subnet-flows").value, 10);

      const minPorts = parseInt(document.getElementById("cfg-min-ports").value, 10);

      const floodFlows = parseInt(document.getElementById("cfg-flood-flows").value, 10);

      const maxSubs = parseInt(document.getElementById("cfg-max-subs").value, 10);

      const enabled = document.getElementById("cfg-sync-enabled").checked;

      const subFlows = parseInt(document.getElementById("cfg-sub-flows").value, 10);

      const subTargets = parseInt(document.getElementById("cfg-sub-targets").value, 10);

      const subPorts = parseInt(document.getElementById("cfg-sub-ports").value, 10);

      const natExhaustion = parseInt(document.getElementById("cfg-nat-exhaustion").value, 10);

      const destSpike = parseInt(document.getElementById("cfg-dest-spike").value, 10);

      const statusEl = document.getElementById("cfg-status");



      if (isNaN(minPorts) || minPorts < 1) {

        statusEl.style.display = "block";

        statusEl.style.color = "var(--danger)";

        statusEl.innerText = "Please enter a valid minimum ports number.";

        return;

      }

      if (isNaN(maxSubs) || maxSubs < 0) {

        statusEl.style.display = "block";

        statusEl.style.color = "var(--danger)";

        statusEl.innerText = "Please enter a valid max subscribers number.";

        return;

      }



      statusEl.style.display = "block";

      statusEl.style.color = "var(--cyan)";

      statusEl.innerText = "Saving configuration...";



      try {

        const res = await fetch("/api/v1/threats/config", {

          method: "POST",

          headers: {

            "Content-Type": "application/json",

            "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}`

          },

          body: JSON.stringify({

            enabled: enabled,

            subnet_min_hosts: isNaN(subnetHosts) ? 8 : subnetHosts,

            subnet_min_ports: isNaN(subnetPorts) ? 100 : subnetPorts,

            subnet_min_flows: isNaN(subnetFlows) ? 2000 : subnetFlows,

            min_ports: minPorts,

            flood_min_flows: isNaN(floodFlows) ? 10000 : floodFlows,

            max_subscribers: maxSubs,

            private_ip_flow_threshold: isNaN(subFlows) ? 2500 : subFlows,

            private_ip_target_threshold: isNaN(subTargets) ? 400 : subTargets,

            private_ip_port_threshold: isNaN(subPorts) ? 1000 : subPorts,

            port_exhaustion_threshold: isNaN(natExhaustion) ? 45000 : natExhaustion,

            destination_spike_flows: isNaN(destSpike) ? 150000 : destSpike

          })

        });

        const data = await res.json();

        if (res.ok) {

          currentThreatConfig = data.config || currentThreatConfig;

          statusEl.style.color = "var(--success)";

          statusEl.innerHTML = "&#10003; <strong>Parameters Saved!</strong> Updated threat thresholds.";

          updateThreatThresholdLabels();

          setTimeout(() => {

            closeThreatConfigModal();

            loadThreatData();

          }, 800);

        } else {

          statusEl.style.color = "var(--danger)";

          statusEl.innerText = `Error: ${data.detail || data.message}`;

        }

      } catch (err) {

        statusEl.style.color = "var(--danger)";

        statusEl.innerText = `Error: ${err.message}`;

      }

    }





    function openAuditPruneModal() {

      document.getElementById("ap-min-ports").value = currentThreatConfig.min_ports || 1000;

      document.getElementById("ap-max-subs").value = currentThreatConfig.max_subscribers !== undefined ? currentThreatConfig.max_subscribers : 4;

      document.getElementById("ap-results-box").style.display = "none";

      document.getElementById("ap-status").style.display = "none";

      document.getElementById("modal-audit-prune").style.display = "flex";

    }



    function closeAuditPruneModal() {

      document.getElementById("modal-audit-prune").style.display = "none";

    }



    async function runAuditPrune(dryRun) {

      const minPortsVal = document.getElementById("ap-min-ports").value;

      const maxSubsVal = document.getElementById("ap-max-subs").value;

      const minPorts = minPortsVal ? parseInt(minPortsVal, 10) : null;

      const maxSubs = maxSubsVal ? parseInt(maxSubsVal, 10) : null;



      const btnDry = document.getElementById("btn-ap-dryrun");

      const btnExec = document.getElementById("btn-ap-execute");

      const statusEl = document.getElementById("ap-status");

      const resultsBox = document.getElementById("ap-results-box");

      const summaryEl = document.getElementById("ap-results-summary");

      const reasonsList = document.getElementById("ap-reasons-list");



      btnDry.disabled = true;

      btnExec.disabled = true;

      statusEl.style.display = "block";

      statusEl.style.color = "var(--cyan)";

      statusEl.innerText = dryRun ? "Auditing address list against thresholds..." : "Auditing and executing pruning on MikroTik...";



      try {

        const res = await fetch("/api/v1/threats/audit-prune", {

          method: "POST",

          headers: {

            "Content-Type": "application/json",

            "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}`

          },

          body: JSON.stringify({

            dry_run: dryRun,

            min_ports: minPorts,

            max_subscribers: maxSubs

          })

        });

        const data = await res.json();

        if (res.ok) {

          resultsBox.style.display = "block";

          statusEl.style.color = "var(--success)";

          statusEl.innerHTML = dryRun 

            ? `&#10003; <strong>Audit Complete (Dry-Run):</strong> Evaluated ${data.total_before} entries.` 

            : `&#10003; <strong>Pruning Complete:</strong> Removed ${data.removed_count} entries from MikroTik.`;



          summaryEl.innerHTML = `

            <div>Total Entries Before: <strong>${data.total_before}</strong> &bull; Compliant to Keep: <strong style="color: var(--success);">${data.to_keep_count}</strong> &bull; Non-Compliant: <strong style="color: var(--danger);">${data.to_remove_count}</strong></div>

            <div style="font-size: 11px; color: var(--text-dim); margin-top: 4px;">Applied Thresholds: Min Ports &ge; ${data.thresholds_applied.min_ports}, Max Subscribers &le; ${data.thresholds_applied.max_subscribers}</div>

          `;



          let reasonsHtml = "<div style='margin-top: 8px; font-weight: 600; color: var(--text-main);'>Removal Breakdown:</div><ul style='margin-left: 18px; margin-top: 4px;'>";

          for (const [rKey, rCount] of Object.entries(data.reasons_summary || {})) {

            reasonsHtml += `<li><strong>${rCount}</strong> &times; ${rKey}</li>`;

          }

          reasonsHtml += "</ul>";



          if (data.removed_entries && data.removed_entries.length > 0) {

            reasonsHtml += "<div style='margin-top: 8px; font-weight: 600; color: var(--text-main);'>Sample Evaluated Entries:</div>";

            data.removed_entries.slice(0, 10).forEach(x => {

              reasonsHtml += `<div style="font-family: 'JetBrains Mono', monospace; font-size: 11px; margin-top: 2px; color: #f87171;">&bull; ${x.address} (${x.reason})</div>`;

            });

          }



          reasonsList.innerHTML = reasonsHtml;

          if (!dryRun) {

            loadThreatData();

          }

        } else {

          statusEl.style.color = "var(--danger)";

          statusEl.innerText = `Error: ${data.detail || data.message}`;

        }

      } catch (err) {

        statusEl.style.color = "var(--danger)";

        statusEl.innerText = `Error: ${err.message}`;

      } finally {

        btnDry.disabled = false;

        btnExec.disabled = false;

      }

    }





    function renderThreatCandidates(candidates, aiVerdicts = []) {
      const tbody = document.getElementById("tbody-threat-candidates");
      const countEl = document.getElementById("threat-candidate-count");

      // Prefer rich AI verdicts stream if available, otherwise heuristic candidates
      const useAiStream = Array.isArray(aiVerdicts) && aiVerdicts.length > 0;
      const displayItems = useAiStream ? aiVerdicts : candidates;

      if (countEl) {
        countEl.innerText = `${displayItems.length} evaluated clusters in live stream`;
      }

      if (!displayItems.length) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-dim); padding: 24px;">No active scanner or flood targets detected in last 15m.</td></tr>`;
        return;
      }

      let html = "";
      displayItems.slice(0, 50).forEach(item => {
        if (useAiStream) {
          const target = item.target || "Unknown";
          const attribution = item.service_attribution || item.threat_type || "General Internet";
          const owner = item.asn_network_owner || "External ISP";
          const nature = item.traffic_nature || "Internet Traffic";
          const flows = (item.total_flows || 0).toLocaleString();
          const subs = item.distinct_subscribers || 1;
          const hosts = item.distinct_host_ips || 1;
          const action = (item.action || "MONITOR").toUpperCase();
          const conf = Math.round((item.confidence || 0.8) * 100);
          const rationale = item.rationale || "";
          const targetType = item.target_type || (target.endsWith("/32") ? "SINGLE_IP_32" : (target.endsWith("/24") ? "SUBNET_24" : "SINGLE_IP_32"));
          const isSubnet = targetType === "SUBNET_24" || target.endsWith("/24");

          let targetBadge = "";
          if (isSubnet) {
            targetBadge = `<span class="badge-tag red" style="font-size: 10px; margin-left: 6px; padding: 1px 6px;" title="Multi-host attack: ${hosts} hosts aggregated">/24 Botnet (${hosts}h)</span>`;
          } else {
            targetBadge = `<span class="badge-tag cyan" style="font-size: 10px; margin-left: 6px; padding: 1px 6px;" title="Single IP /32 enforcement (zero neighbor collateral damage)">/32 Single Host</span>`;
          }

          let verdictBadge = "";
          if (action === "BLOCK") {
            verdictBadge = `<span class="badge-tag red" title="${rationale.replace(/"/g, '&quot;')}">🛑 BLOCK (${conf}%)</span>`;
          } else if (action === "SUGGEST_WHITELIST") {
            verdictBadge = `<span class="badge-tag green" title="${rationale.replace(/"/g, '&quot;')}">🔰 WHITELIST (${conf}%)</span>`;
          } else if (action === "ALLOW") {
            verdictBadge = `<span class="badge-tag green" title="${rationale.replace(/"/g, '&quot;')}">✅ ALLOW (${conf}%)</span>`;
          } else {
            verdictBadge = `<span class="badge-tag warning" title="${rationale.replace(/"/g, '&quot;')}">👁️ MONITOR (${conf}%)</span>`;
          }

          const natureBadge = `<span class="badge-tag" style="background: rgba(99, 102, 241, 0.15); color: #818cf8; border: 1px solid rgba(99, 102, 241, 0.3); font-size: 11px;">${nature}</span>`;

          const cleanTarget = target.split("/")[0];
          const wlBtn = `<button class="btn btn-secondary" style="padding: 3px 7px; font-size: 10px;" onclick="openAddWhitelistModal('${target}', 'Camera / Cloud IoT', '${attribution.replace(/'/g, "\\'")} (${owner.replace(/'/g, "\\'")})')">+ Whitelist</button>`;
          const drillBtn = `<button class="btn btn-secondary" style="padding: 3px 7px; font-size: 10px;" onclick="drilldownForensics('${cleanTarget}')">&#128269; Forensics</button>`;
          const blockBtn = (action === "BLOCK")
            ? `<button class="btn btn-primary" style="padding: 3px 8px; font-size: 10px;" onclick="blockSingleIp('${target}', '${attribution.replace(/'/g, "\\'")}')">🛡️ Block ${isSubnet ? '/24' : '/32'}</button>`
            : "";

          html += `
            <tr title="${rationale.replace(/"/g, '&quot;')}">
              <td><strong style="color: var(--text-main); font-family: 'JetBrains Mono', monospace;">${target}</strong>${targetBadge}</td>
              <td><span style="color: #60a5fa; font-weight: 600;">${attribution}</span></td>
              <td><span style="color: var(--text-dim); font-size: 11px;">${owner}</span></td>
              <td>${natureBadge}</td>
              <td style="color: var(--cyan); font-weight: 600;">${flows} flows</td>
              <td>${subs} subs</td>
              <td>${verdictBadge}</td>
              <td><div style="display: flex; gap: 4px; justify-content: flex-end;">${wlBtn} ${blockBtn} ${drillBtn}</div></td>
            </tr>
          `;
        } else {
          // Fallback heuristic rendering
          const isBlocked = item.is_blocked_in_mikrotik;
          const statusBadge = isBlocked 
            ? `<span class="badge-tag green">&#10003; BLOCKED</span>`
            : `<span class="badge-tag danger">&#9888; UNBLOCKED</span>`;
          const typeBadge = (item.threat_type === "UDP_PORT_SWEEP")
            ? `<span class="badge-tag red">UDP SWEEP</span>`
            : (item.threat_type === "VERTICAL_PORT_SCAN" ? `<span class="badge-tag purple">PORT SCAN</span>` : `<span class="badge-tag orange">FLOOD</span>`);
          const blockBtn = isBlocked 
            ? `<button class="btn btn-secondary" style="padding: 3px 7px; font-size: 10px; opacity: 0.6;" disabled>Blocked</button>`
            : `<button class="btn btn-primary" style="padding: 3px 8px; font-size: 10px;" onclick="blockSingleIp('${item.dst_ip}/32', '${item.threat_type}')">+ Block (/32)</button>`;
          const drillBtn = `<button class="btn btn-secondary" style="padding: 3px 7px; font-size: 10px;" onclick="drilldownForensics('${item.dst_ip}')">&#128269; Forensics</button>`;

          html += `
            <tr>
              <td><strong style="color: var(--text-main); font-family: 'JetBrains Mono', monospace;">${item.dst_ip}</strong><span class="badge-tag cyan" style="font-size: 10px; margin-left: 6px; padding: 1px 6px;">/32</span></td>
              <td><span style="color: var(--text-dim);">${item.threat_type || 'Unknown'}</span></td>
              <td><span style="color: var(--text-dim); font-size: 11px;">External ISP</span></td>
              <td>${typeBadge}</td>
              <td>${item.total_flows.toLocaleString()} flows</td>
              <td>${item.subscriber_count} subs</td>
              <td>${statusBadge}</td>
              <td><div style="display: flex; gap: 4px; justify-content: flex-end;">${blockBtn} ${drillBtn}</div></td>
            </tr>
          `;
        }
      });
      tbody.innerHTML = html;
    }

    let currentRawMikrotikEntries = [];

    function renderMikrotikEntries(entries, isFilter = false) {
      if (!isFilter) {
        currentRawMikrotikEntries = entries || [];
      }
      const tbody = document.getElementById("tbody-mikrotik-entries");
      const countEl = document.getElementById("mikrotik-list-count");
      const modalCountEl = document.getElementById("modal-blocklist-count");
      const topBadge = document.getElementById("top-blocklist-badge");

      const totalCount = (entries || []).length;
      if (countEl) countEl.innerText = `${totalCount} active dropped rules`;
      if (modalCountEl) modalCountEl.innerText = `${totalCount} Rules`;
      if (topBadge && !isFilter) topBadge.innerText = totalCount;



      if (!entries.length) {

        tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; color: var(--text-dim); padding: 24px;">No active threat block rules on selected router / fleet.</td></tr>`;

        return;

      }



      let html = "";

      entries.forEach(item => {

        const addr = item.address || "";

        const comment = item.comment || item.list || "";

        const creation = item.creation_time || "--";

        const routerIp = item.router_ip || "Fleet";

        const vendor = item.vendor || "mikrotik";

        const vendorBadge = vendor === "juniper" ? `<span class="badge-tag purple" style="font-size: 10px; padding: 2px 6px;">⚡ Juniper Junos</span>` : `<span class="badge-tag cyan" style="font-size: 10px; padding: 2px 6px;">🛡️ MikroTik</span>`;



        html += `

          <tr>

            <td>

              <div style="display: flex; flex-direction: column; gap: 2px;">

                <span style="font-size: 11.5px; font-weight: 600; color: var(--text-main);">${routerIp}</span>

                ${vendorBadge}

              </div>

            </td>

            <td><strong style="color: var(--danger); font-family: 'JetBrains Mono', monospace;">${addr}</strong></td>

            <td style="font-size: 11px; color: var(--text-muted); max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${comment}">${comment}</td>

            <td style="font-size: 11px; color: var(--text-dim);">${creation}</td>

            <td style="text-align: right;">

              <div style="display: flex; gap: 4px; justify-content: flex-end;">

                <button class="btn btn-secondary" style="padding: 2px 6px; font-size: 10px;" onclick="drilldownForensics('${addr.split('/')[0]}')">&#128269; Forensics</button>

                <button class="btn btn-secondary" style="padding: 2px 6px; font-size: 10px; color: var(--danger);" onclick="removeMikrotikEntry('${addr}', '${item.router_id || routerIp}')">&#10005; Remove</button>

              </div>

            </td>

          </tr>

        `;

      });

      tbody.innerHTML = html;

    }



    async function triggerManualSync() {

      const btn = document.getElementById("btn-sync-mikrotik");

      const statusEl = document.getElementById("threat-sync-status");

      btn.disabled = true;

      btn.innerText = "Syncing with Fleet...";



      try {

        const res = await fetch(`/api/v1/threats/fleet-sync?minutes=15&router_id=${selectedThreatRouter}`, {

          method: "POST",

          headers: { "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}` }

        });

        const data = await res.json();

        

        statusEl.style.display = "block";

        statusEl.style.background = "rgba(16, 185, 129, 0.15)";

        statusEl.style.color = "var(--success)";

        statusEl.style.border = "1px solid rgba(16, 185, 129, 0.3)";

        statusEl.innerHTML = `&#10003; <strong>Fleet Sync Complete:</strong> Scanned ${data.candidates_found || 0} candidates across ${data.target_routers ? data.target_routers.join(', ') : 'fleet'}.`;



        loadThreatData();

      } catch (err) {

        statusEl.style.display = "block";

        statusEl.style.background = "rgba(239, 68, 68, 0.15)";

        statusEl.style.color = "var(--danger)";

        statusEl.style.border = "1px solid rgba(239, 68, 68, 0.3)";

        statusEl.innerText = `Fleet Sync failed: ${err.message}`;

      } finally {

        btn.disabled = false;

        btn.innerText = "⚡ Sync to Fleet";

      }

    }



        function onThreatTargetRouterChange() {
      const routerSelect = document.getElementById("add-threat-target-router");
      const listSelect = document.getElementById("add-threat-list-name");
      const customGroup = document.getElementById("add-threat-custom-list-group");
      const customInput = document.getElementById("add-threat-custom-list");
      if (!routerSelect || !listSelect) return;

      const targetVal = routerSelect.value;
      let lists = [];

      if (targetVal === "all") {
        const listSet = new Set(["scanner"]);
        currentRouterFleet.forEach(r => {
          if (r.address_list) listSet.add(r.address_list);
          if (Array.isArray(r.supported_lists)) {
            r.supported_lists.forEach(l => listSet.add(l));
          }
        });
        lists = Array.from(listSet);
      } else {
        const matchedRouter = currentRouterFleet.find(r => r.router_id === targetVal || r.ip === targetVal);
        if (matchedRouter) {
          const listSet = new Set();
          if (matchedRouter.address_list) listSet.add(matchedRouter.address_list);
          if (Array.isArray(matchedRouter.supported_lists)) {
            matchedRouter.supported_lists.forEach(l => listSet.add(l));
          } else if (matchedRouter.vendor === 'juniper') {
            listSet.add('THREAT-SHIELD-PREFIXES');
          } else {
            listSet.add('scanner');
          }
          lists = Array.from(listSet);
        } else {
          lists = ["scanner"];
        }
      }

      let html = '';
      lists.forEach((l, idx) => {
        html += `<option value="${l}" ${idx === 0 ? 'selected' : ''}>${l} (Standard)</option>`;
      });
      html += '<option value="__custom__">➕ Custom List / Prefix-List...</option>';
      listSelect.innerHTML = html;

      if (customGroup) customGroup.style.display = "none";
      if (customInput) customInput.value = "";
    }

    function onThreatListNameChange() {
      const listSelect = document.getElementById("add-threat-list-name");
      const customGroup = document.getElementById("add-threat-custom-list-group");
      const customInput = document.getElementById("add-threat-custom-list");
      if (listSelect && customGroup) {
        if (listSelect.value === "__custom__") {
          customGroup.style.display = "block";
          if (customInput) customInput.focus();
        } else {
          customGroup.style.display = "none";
        }
      }
    }

    function openAddAddressModal(prefillIp, prefillReason, targetRouter) {
      document.getElementById("add-mt-address").value = prefillIp || "";
      document.getElementById("add-mt-comment").value = prefillReason || "";
      const statusEl = document.getElementById("add-mt-status");
      if (statusEl) statusEl.style.display = "none";

      const tout = document.getElementById("add-threat-timeout");
      if (tout) tout.value = "";

      const routerSelect = document.getElementById("add-threat-target-router");
      if (routerSelect) {
        if (targetRouter) {
          routerSelect.value = targetRouter;
        } else if (selectedThreatRouter && selectedThreatRouter !== "all") {
          routerSelect.value = selectedThreatRouter;
        } else {
          routerSelect.value = "all";
        }
      }

      document.getElementById("modal-add-address").style.display = "flex";
      loadRouters().then(() => {
        if (targetRouter && routerSelect) {
          routerSelect.value = targetRouter;
        }
        onThreatTargetRouterChange();
      });
    }

    function closeAddAddressModal() {
      document.getElementById("modal-add-address").style.display = "none";
    }

    async function submitAddAddress() {
      const addr = document.getElementById("add-mt-address").value.trim();
      const comment = document.getElementById("add-mt-comment").value.trim();
      const targetRouter = document.getElementById("add-threat-target-router").value;
      const listSelect = document.getElementById("add-threat-list-name");
      const customInput = document.getElementById("add-threat-custom-list");
      const timeoutSelect = document.getElementById("add-threat-timeout");
      const statusEl = document.getElementById("add-mt-status");
      const btn = document.getElementById("btn-submit-add-threat");

      let listName = listSelect ? listSelect.value : "scanner";
      if (listName === "__custom__" && customInput) {
        listName = customInput.value.trim();
        if (!listName) {
          statusEl.style.display = "block";
          statusEl.style.background = "rgba(239, 68, 68, 0.15)";
          statusEl.style.color = "var(--danger)";
          statusEl.innerText = "Please specify a custom address-list/prefix-list name";
          return;
        }
      }
      const timeout = timeoutSelect ? timeoutSelect.value : "";

      if (!addr) {
        statusEl.style.display = "block";
        statusEl.style.background = "rgba(239, 68, 68, 0.15)";
        statusEl.style.color = "var(--danger)";
        statusEl.innerText = "Please enter an IP address or CIDR subnet";
        return;
      }

      statusEl.style.display = "block";
      statusEl.style.background = "rgba(56, 189, 248, 0.15)";
      statusEl.style.color = "var(--cyan)";
      statusEl.innerText = "Applying block rule across target router(s)...";
      if (btn) btn.disabled = true;

      try {
        const res = await fetch(`/api/v1/threats/fleet-add?router_id=${targetRouter}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}`
          },
          body: JSON.stringify({ 
            address: addr, 
            comment: comment || "Manual fleet block",
            router_id: targetRouter,
            list_name: listName,
            timeout: timeout
          })
        });

        if (res.ok) {
          closeAddAddressModal();
          loadThreatData();
        } else {
          const err = await res.json();
          statusEl.style.display = "block";
          statusEl.style.background = "rgba(239, 68, 68, 0.15)";
          statusEl.style.color = "var(--danger)";
          statusEl.innerText = `Failed to add: ${err.detail || err.message}`;
        }
      } catch (err) {
        statusEl.style.display = "block";
        statusEl.style.background = "rgba(239, 68, 68, 0.15)";
        statusEl.style.color = "var(--danger)";
        statusEl.innerText = `Error: ${err.message}`;
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    async function blockSingleIp(ip, threatType) {
      const formattedIp = (ip && !ip.includes('/')) ? `${ip}/32` : ip;
      openAddAddressModal(formattedIp, `Manual block: ${threatType || 'Threat'}`, selectedThreatRouter);
    }

    // ==========================================
    // THREAT SHIELD WHITELIST / BYPASS ENGINE UI
    // ==========================================
    let currentWhitelistEntries = [];

    function escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    function openAddWhitelistModal(target, category, description) {
      const targetInput = document.getElementById("add-wl-target");
      if (targetInput) targetInput.value = target || "";
      const catInput = document.getElementById("add-wl-category");
      if (catInput) {
        if (category) catInput.value = category;
        else catInput.value = "Camera & IoT";
      }
      const descInput = document.getElementById("add-wl-description");
      if (descInput) descInput.value = description || "";
      const statusEl = document.getElementById("add-wl-status");
      if (statusEl) {
        statusEl.style.display = "none";
        statusEl.innerText = "";
      }
      const modal = document.getElementById("modal-add-whitelist");
      if (modal) modal.style.display = "flex";
      if (targetInput) targetInput.focus();
    }

    function closeAddWhitelistModal() {
      const modal = document.getElementById("modal-add-whitelist");
      if (modal) modal.style.display = "none";
    }

    async function submitAddWhitelist() {
      const targetInput = document.getElementById("add-wl-target");
      const categoryInput = document.getElementById("add-wl-category");
      const descInput = document.getElementById("add-wl-description");
      const statusEl = document.getElementById("add-wl-status");
      const btn = document.getElementById("btn-submit-add-whitelist");

      const target = targetInput ? targetInput.value.trim() : "";
      const category = categoryInput ? categoryInput.value : "General";
      const description = descInput ? descInput.value.trim() : "";

      if (!target) {
        if (statusEl) {
          statusEl.style.display = "block";
          statusEl.style.background = "rgba(239, 68, 68, 0.15)";
          statusEl.style.color = "var(--danger)";
          statusEl.innerText = "Target IP or CIDR prefix is required.";
        }
        return;
      }

      if (btn) {
        btn.disabled = true;
        btn.innerText = "Adding...";
      }
      if (statusEl) statusEl.style.display = "none";

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/threats/whitelist", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${token}`
          },
          body: JSON.stringify({ target, category, description })
        });
        const data = await res.json();
        if (res.ok && data.status === "ok") {
          if (statusEl) {
            statusEl.style.display = "block";
            statusEl.style.background = "rgba(34, 197, 94, 0.15)";
            statusEl.style.color = "var(--success)";
            statusEl.innerText = data.message || `Successfully added ${target} to whitelist`;
          }
          setTimeout(() => {
            closeAddWhitelistModal();
            loadThreatWhitelist();
          }, 600);
        } else {
          throw new Error(data.detail || data.message || "Failed to add whitelist entry");
        }
      } catch (err) {
        if (statusEl) {
          statusEl.style.display = "block";
          statusEl.style.background = "rgba(239, 68, 68, 0.15)";
          statusEl.style.color = "var(--danger)";
          statusEl.innerText = `Error: ${err.message}`;
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.innerText = "🛡️ Add to Whitelist";
        }
      }
    }

    async function loadThreatWhitelist() {
      const tbody = document.getElementById("tbody-threat-whitelist");
      const badge = document.getElementById("whitelist-count-badge");
      if (!tbody) return;

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/threats/whitelist", {
          headers: {
            "Authorization": `Bearer ${token}`
          }
        });
        if (res.status === 401) {
          logout();
          return;
        }
        const data = await res.json();
        if (res.ok && data.status === "ok" && data.whitelist) {
          const wl = data.whitelist;
          const entriesDict = wl.entries || {};
          currentWhitelistEntries = Object.values(entriesDict);
          renderThreatWhitelist(currentWhitelistEntries);
          if (badge) {
            badge.innerText = `${currentWhitelistEntries.length} Prefixes`;
          }
          const topWlBadge = document.getElementById("top-whitelist-badge");
          if (topWlBadge) {
            topWlBadge.innerText = currentWhitelistEntries.length;
          }
        } else {
          tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--danger); padding: 20px;">Failed to load whitelist: ${escapeHtml(data.detail || data.message || 'Unknown error')}</td></tr>`;
        }
      } catch (err) {
        console.error("Failed to load threat whitelist:", err);
        tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--danger); padding: 20px;">Failed to load whitelist: ${escapeHtml(err.message)}</td></tr>`;
      }
    }

    function renderThreatWhitelist(entries) {
      const tbody = document.getElementById("tbody-threat-whitelist");
      if (!tbody) return;

      if (!entries || entries.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-dim); padding: 30px;">No whitelisted prefixes found. Click "Add Whitelist Prefix" to protect critical subnets.</td></tr>`;
        return;
      }

      tbody.innerHTML = entries.map(entry => {
        const target = escapeHtml(entry.target || "");
        const desc = escapeHtml(entry.description || "—");
        const category = escapeHtml(entry.category || "General");
        const asn = escapeHtml(entry.asn ? `${entry.asn} ${entry.as_name || ''}`.trim() : "—");
        const createdAt = escapeHtml(entry.created_at || "—");

        let badgeColor = "var(--primary)";
        if (category.toLowerCase().includes("camera")) badgeColor = "var(--warning)";
        else if (category.toLowerCase().includes("cloud")) badgeColor = "var(--info, #38bdf8)";
        else if (category.toLowerCase().includes("social")) badgeColor = "var(--purple, #a855f7)";
        else if (category.toLowerCase().includes("peering")) badgeColor = "var(--success)";
        else if (category.toLowerCase().includes("protected")) badgeColor = "var(--primary)";

        return `<tr>
          <td>
            <div style="font-family: var(--font-mono, monospace); font-weight: 600; color: var(--text-main); font-size: 12.5px;">${target}</div>
          </td>
          <td>
            <div style="font-weight: 500; color: var(--text-main);">${desc}</div>
          </td>
          <td>
            <span class="badge-tag" style="background: rgba(255,255,255,0.06); color: ${badgeColor}; border: 1px solid ${badgeColor}; font-size: 10.5px; padding: 2px 7px;">${category}</span>
          </td>
          <td>
            <div style="font-size: 11px; color: var(--text-dim); max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${asn}">${asn}</div>
          </td>
          <td>
            <div style="font-size: 11px; color: var(--text-muted);">${createdAt}</div>
          </td>
          <td style="text-align: right;">
            ${entry.is_protected_service 
              ? `<span class="badge-tag" style="background: rgba(56, 189, 248, 0.1); color: var(--primary); font-size: 10.5px; padding: 2px 7px; border: 1px solid rgba(56, 189, 248, 0.3);">Core Protected</span>`
              : `<button class="btn-action secondary" onclick="removeThreatWhitelistEntry('${entry.target}')" style="padding: 3px 8px; font-size: 11px; color: var(--danger); border-color: rgba(239, 68, 68, 0.4);" title="Remove from whitelist">Remove</button>`
            }
          </td>
        </tr>`;
      }).join("");
    }

    function filterThreatWhitelist() {
      const searchInput = document.getElementById("search-threat-whitelist");
      if (!searchInput) return;
      const query = searchInput.value.toLowerCase().trim();
      if (!query) {
        renderThreatWhitelist(currentWhitelistEntries);
        return;
      }
      const filtered = currentWhitelistEntries.filter(e => {
        const target = (e.target || "").toLowerCase();
        const desc = (e.description || "").toLowerCase();
        const cat = (e.category || "").toLowerCase();
        const asn = (e.asn || "").toLowerCase();
        const asName = (e.as_name || "").toLowerCase();
        return target.includes(query) || desc.includes(query) || cat.includes(query) || asn.includes(query) || asName.includes(query);
      });
      renderThreatWhitelist(filtered);
    }

    async function removeThreatWhitelistEntry(target) {
      if (!confirm(`Are you sure you want to remove ${target} from the Threat Shield Whitelist?\n\nOnce removed, Threat Shield and Gemini AI will resume monitoring and may flag this subnet if suspicious flows occur.`)) {
        return;
      }

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch(`/api/v1/threats/whitelist/${encodeURIComponent(target)}`, {
          method: "DELETE",
          headers: {
            "Authorization": `Bearer ${token}`
          }
        });
        const data = await res.json();
        if (res.ok && data.status === "ok") {
          loadThreatWhitelist();
        } else {
          alert(`Failed to remove: ${data.detail || data.message || "Unknown error"}`);
        }
      } catch (err) {
        alert(`Error removing entry: ${err.message}`);
      }
    }

    window.openAddWhitelistModal = openAddWhitelistModal;
    window.closeAddWhitelistModal = closeAddWhitelistModal;
    window.submitAddWhitelist = submitAddWhitelist;
    window.loadThreatWhitelist = loadThreatWhitelist;
    window.renderThreatWhitelist = renderThreatWhitelist;
    window.filterThreatWhitelist = filterThreatWhitelist;
    window.removeThreatWhitelistEntry = removeThreatWhitelistEntry;

    function openActiveBlocklistModal() {
      const modal = document.getElementById("modal-view-blocklist");
      if (modal) modal.style.display = "flex";
      const input = document.getElementById("search-active-blocklist");
      if (input) input.focus();
    }

    function closeActiveBlocklistModal() {
      const modal = document.getElementById("modal-view-blocklist");
      if (modal) modal.style.display = "none";
    }

    function filterActiveBlocklist() {
      const input = document.getElementById("search-active-blocklist");
      if (!input) return;
      const q = input.value.toLowerCase().trim();
      if (!q) {
        renderMikrotikEntries(currentRawMikrotikEntries, true);
        return;
      }
      const filtered = (currentRawMikrotikEntries || []).filter(item => {
        const addr = (item.address || "").toLowerCase();
        const comment = (item.comment || item.list || "").toLowerCase();
        const rip = (item.router_ip || "").toLowerCase();
        const vendor = (item.vendor || "").toLowerCase();
        return addr.includes(q) || comment.includes(q) || rip.includes(q) || vendor.includes(q);
      });
      renderMikrotikEntries(filtered, true);
    }

    function openViewWhitelistModal() {
      const modal = document.getElementById("modal-view-whitelist");
      if (modal) modal.style.display = "flex";
      loadThreatWhitelist();
      const input = document.getElementById("search-threat-whitelist");
      if (input) input.focus();
    }

    function closeViewWhitelistModal() {
      const modal = document.getElementById("modal-view-whitelist");
      if (modal) modal.style.display = "none";
    }

    window.openActiveBlocklistModal = openActiveBlocklistModal;
    window.closeActiveBlocklistModal = closeActiveBlocklistModal;
    window.filterActiveBlocklist = filterActiveBlocklist;
    window.openViewWhitelistModal = openViewWhitelistModal;
    window.closeViewWhitelistModal = closeViewWhitelistModal;

    function editRouterNode(routerId) {
      const r = currentRouterFleet.find(item => item.router_id === routerId);
      if (!r) return;
      document.getElementById("router-form-title").innerHTML = `✎ Edit Router Node: <strong>${r.name}</strong>`;
      document.getElementById("rf-router-id").value = r.router_id;
      document.getElementById("rf-name").value = r.name || '';
      document.getElementById("rf-vendor").value = r.vendor || 'mikrotik';
      document.getElementById("rf-ip").value = r.ip || '';
      document.getElementById("rf-port").value = r.port || 22;
      document.getElementById("rf-user").value = r.user || r.username || 'natlog';
      document.getElementById("rf-password").value = '';
      document.getElementById("rf-list").value = r.address_list || 'scanner';
      if (document.getElementById("rf-role")) document.getElementById("rf-role").value = r.role || 'cgnat';
      if (document.getElementById("rf-supported-lists")) {
        document.getElementById("rf-supported-lists").value = Array.isArray(r.supported_lists) ? r.supported_lists.join(', ') : (r.address_list || 'scanner');
      }
      document.getElementById("rf-sync-enabled").checked = r.sync_enabled !== false;
      document.getElementById("btn-cancel-router-edit").style.display = "inline-block";
      onVendorSelectChange();
    }

    function resetRouterForm() {
      document.getElementById("router-form-title").innerHTML = "&#10010; Add New Router Node";
      document.getElementById("rf-router-id").value = "";
      document.getElementById("rf-name").value = "";
      document.getElementById("rf-vendor").value = "mikrotik";
      document.getElementById("rf-ip").value = "";
      document.getElementById("rf-port").value = 22;
      document.getElementById("rf-user").value = "natlog";
      document.getElementById("rf-password").value = "";
      document.getElementById("rf-list").value = "scanner";
      if (document.getElementById("rf-role")) document.getElementById("rf-role").value = 'cgnat';
      if (document.getElementById("rf-supported-lists")) document.getElementById("rf-supported-lists").value = "scanner, drop-flood";
      document.getElementById("rf-sync-enabled").checked = true;
      document.getElementById("btn-cancel-router-edit").style.display = "none";
      document.getElementById("router-test-status").style.display = "none";
      onVendorSelectChange();
    }



        async function submitRouterForm() {
      const routerId = document.getElementById("rf-router-id").value.trim();
      const name = document.getElementById("rf-name").value.trim();
      const vendor = document.getElementById("rf-vendor").value;
      const ip = document.getElementById("rf-ip").value.trim();
      const port = parseInt(document.getElementById("rf-port").value) || 22;
      const user = document.getElementById("rf-user").value.trim() || 'natlog';
      const password = document.getElementById("rf-password").value;
      const addressList = document.getElementById("rf-list").value.trim() || 'scanner';
      const role = document.getElementById("rf-role") ? document.getElementById("rf-role").value : 'cgnat';
      const suppStr = document.getElementById("rf-supported-lists") ? document.getElementById("rf-supported-lists").value : '';
      const supportedLists = suppStr.split(',').map(s => s.trim()).filter(s => s.length > 0);
      const syncEnabled = document.getElementById("rf-sync-enabled").checked;

      if (!name || !ip) {
        alert("Router Name and Management IP are required.");
        return;
      }

      const payload = {
        name: name,
        vendor: vendor,
        ip: ip,
        port: port,
        user: user,
        username: user,
        address_list: addressList,
        supported_lists: supportedLists.length > 0 ? supportedLists : [addressList],
        role: role,
        sync_enabled: syncEnabled
      };

      if (password) {
        payload.password = password;
      }



      const isEdit = !!routerId;

      const url = isEdit ? `/api/v1/routers/${routerId}` : "/api/v1/routers";

      const method = isEdit ? "PUT" : "POST";



      try {

        const res = await fetch(url, {

          method: method,

          headers: {

            "Content-Type": "application/json",

            "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}`

          },

          body: JSON.stringify(payload)

        });

        const data = await res.json();

        if (res.ok) {

          resetRouterForm();

          loadRouters();

          loadThreatData();

        } else {

          alert(`Error saving router: ${data.detail || data.message}`);

        }

      } catch (err) {

        alert(`Request failed: ${err.message}`);

      }

    }



    async function deleteRouterNode(routerId, name) {

      if (!confirm(`Are you sure you want to remove router '${name}' (${routerId}) from the fleet?`)) return;

      try {

        const res = await fetch(`/api/v1/routers/${routerId}`, {

          method: "DELETE",

          headers: { "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}` }

        });

        const data = await res.json();

        if (res.ok) {

          loadRouters();

          loadThreatData();

        } else {

          alert(`Error deleting router: ${data.detail || data.message}`);

        }

      } catch (err) {

        alert(`Request failed: ${err.message}`);

      }

    }



    // --- RADIUS & BILLING API INTEGRATION FUNCTIONS ---

    async function openRadiusConfigModal() {

      const modal = document.getElementById("modal-radius-config");

      modal.style.display = "flex";

      document.getElementById("rc-status").style.display = "none";

      document.getElementById("rc-test-results").style.display = "none";

      document.getElementById("rc-api-token").value = "";



      try {

        const res = await fetch("/api/v1/vault/config", {

          headers: { "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}` }

        });

        if (res.ok) {

          const data = await res.json();

          const cfg = data.config || {};

          document.getElementById("rc-api-url").value = cfg.RADIUS_API_URL || "";

          document.getElementById("rc-auth-type").value = cfg.RADIUS_AUTH_TYPE || "bearer";

          document.getElementById("rc-auth-header").value = cfg.RADIUS_AUTH_HEADER || "Authorization";

          document.getElementById("rc-http-method").value = cfg.RADIUS_HTTP_METHOD || "GET";

          document.getElementById("rc-field-username").value = cfg.RADIUS_FIELD_USERNAME || "session.username";

          document.getElementById("rc-field-name").value = cfg.RADIUS_FIELD_NAME || "customer.name";

          document.getElementById("rc-field-phone").value = cfg.RADIUS_FIELD_PHONE || "customer.contact.primary";

          document.getElementById("rc-field-address").value = cfg.RADIUS_FIELD_ADDRESS || "customer.address";

          document.getElementById("rc-field-code").value = cfg.RADIUS_FIELD_CODE || "customer.customer_code";

        }

      } catch (err) {

        console.warn("Could not load vault config:", err);

      }

    }



    function closeRadiusConfigModal() {

      document.getElementById("modal-radius-config").style.display = "none";

    }



    async function submitRadiusConfig() {

      const apiUrl = document.getElementById("rc-api-url").value.trim();

      const authType = document.getElementById("rc-auth-type").value;

      const authHeader = document.getElementById("rc-auth-header").value.trim() || "Authorization";

      const httpMethod = document.getElementById("rc-http-method").value;

      const apiToken = document.getElementById("rc-api-token").value.trim();

      const fUsername = document.getElementById("rc-field-username").value.trim() || "session.username";

      const fName = document.getElementById("rc-field-name").value.trim() || "customer.name";

      const fPhone = document.getElementById("rc-field-phone").value.trim() || "customer.contact.primary";

      const fAddress = document.getElementById("rc-field-address").value.trim() || "customer.address";

      const fCode = document.getElementById("rc-field-code").value.trim() || "customer.customer_code";



      const statusEl = document.getElementById("rc-status");

      statusEl.style.display = "block";

      statusEl.style.color = "var(--cyan)";

      statusEl.innerText = "Encrypting parameters and saving to appliance vault...";



      const updates = [

        { key: "RADIUS_API_URL", value: apiUrl },

        { key: "RADIUS_AUTH_TYPE", value: authType },

        { key: "RADIUS_AUTH_HEADER", value: authHeader },

        { key: "RADIUS_HTTP_METHOD", value: httpMethod },

        { key: "RADIUS_FIELD_USERNAME", value: fUsername },

        { key: "RADIUS_FIELD_NAME", value: fName },

        { key: "RADIUS_FIELD_PHONE", value: fPhone },

        { key: "RADIUS_FIELD_ADDRESS", value: fAddress },

        { key: "RADIUS_FIELD_CODE", value: fCode }

      ];

      if (apiToken) {

        updates.push({ key: "RADIUS_API_TOKEN", value: apiToken });

      }



      try {

        for (const item of updates) {

          await fetch("/api/v1/vault/update", {

            method: "POST",

            headers: {

              "Content-Type": "application/json",

              "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}`

            },

            body: JSON.stringify(item)

          });

        }

        statusEl.style.color = "var(--success)";

        statusEl.innerHTML = "✓ <strong>Saved!</strong> RADIUS & billing integration parameters safely vaulted.";

        setTimeout(() => {

          closeRadiusConfigModal();

        }, 1000);

      } catch (err) {

        statusEl.style.color = "var(--danger)";

        statusEl.innerText = `Save error: ${err.message}`;

      }

    }



    async function testRadiusLookupLive() {

      const testIp = document.getElementById("rc-test-ip").value.trim();

      if (!testIp) {

        alert("Please enter a subscriber IP address (e.g. 100.64.10.50) to test lookup.");

        return;

      }

      const resultsEl = document.getElementById("rc-test-results");

      resultsEl.style.display = "block";

      resultsEl.style.color = "var(--cyan)";

      resultsEl.innerText = `Querying billing API for subscriber ${testIp}...`;



      try {

        const res = await fetch("/api/v1/radius/test", {

          method: "POST",

          headers: {

            "Content-Type": "application/json",

            "Authorization": `Bearer ${authToken || localStorage.getItem('nat_ai_token')}`

          },

          body: JSON.stringify({ ip: testIp })

        });

        const data = await res.json();

        if (res.ok && data.result) {

          resultsEl.style.color = "var(--success)";

          resultsEl.innerHTML = `<div style="color: #38bdf8; margin-bottom: 4px;">✓ Response from ${data.api_url}:</div><pre style="margin: 0; color: #a7f3d0;">${JSON.stringify(data.result, null, 2)}</pre>`;

        } else {

          resultsEl.style.color = "var(--danger)";

          resultsEl.innerHTML = `<div style="color: #f87171;">Lookup returned no subscriber data (or error):</div><pre style="margin: 0;">${JSON.stringify(data, null, 2)}</pre>`;

        }

      } catch (err) {

        resultsEl.style.color = "var(--danger)";

        resultsEl.innerText = `Test request failed: ${err.message}`;

      }

    }



    function drilldownForensics(dstIp) {

      switchView('export');

      applyExportPreset('15m');

      document.getElementById("filter-src-ip").value = "";

      document.getElementById("filter-src-port").value = "";

      document.getElementById("filter-nat-ip").value = "";

      document.getElementById("filter-nat-port").value = "";

      document.getElementById("filter-dst-ip").value = dstIp;

      document.getElementById("filter-dst-port").value = "";

      document.getElementById("filter-router").value = "ALL";

      document.getElementById("filter-protocol").value = "ALL";

      // Trigger instant forensics query

      setTimeout(() => {

        previewLogs();

      }, 150);

    }



  

    // Public NAT Pool Interactive Sorting & Search

    let cachedNatList = [];

    let currentNatSortField = 'active_ports';

    let currentNatSortAsc = false;



    function sortNatPool(field) {

      if (currentNatSortField === field) {

        currentNatSortAsc = !currentNatSortAsc;

      } else {

        currentNatSortField = field;

        currentNatSortAsc = (field === 'nat_src_ip' || field === 'router_ip');

      }

      renderNatPoolTable();

    }



    function filterNatPoolTable() {

      renderNatPoolTable();

    }



    function renderNatPoolTable() {

      if (!document.getElementById("tbody-nat")) return;

      const searchInput = document.getElementById("nat-pool-search");

      const query = searchInput ? searchInput.value.trim().toLowerCase() : "";



      let list = [...cachedNatList];

      if (query) {

        list = list.filter(n => 

          (n.nat_src_ip && n.nat_src_ip.toLowerCase().includes(query)) ||

          (n.router_ip && n.router_ip.toLowerCase().includes(query)) ||

          (n.status && n.status.toLowerCase().includes(query))

        );

      }



      list.sort((a, b) => {

        let vA = a[currentNatSortField];

        let vB = b[currentNatSortField];

        if (typeof vA === 'string') {

          return currentNatSortAsc ? vA.localeCompare(vB) : vB.localeCompare(vA);

        }

        return currentNatSortAsc ? ((vA || 0) - (vB || 0)) : ((vB || 0) - (vA || 0));

      });



      // Update sort indicators

      const fields = ['nat_src_ip', 'router_ip', 'active_ports', 'util_pct', 'active_subscribers', 'total_flows', 'status'];

      fields.forEach(f => {

        const iconEl = document.getElementById(`sort-icon-${f}`);

        if (iconEl) {

          if (f === currentNatSortField) {

            iconEl.innerText = currentNatSortAsc ? '▲' : '▼';

            iconEl.style.color = 'var(--cyan)';

            iconEl.style.opacity = '1';

          } else {

            iconEl.innerText = '↕';

            iconEl.style.color = 'inherit';

            iconEl.style.opacity = '0.5';

          }

        }

      });



      const summaryEl = document.getElementById("nat-pool-summary-text");

      if (summaryEl) {

        const fieldName = currentNatSortField.replace('_', ' ').toUpperCase();

        summaryEl.innerText = `Showing ${list.length} of ${cachedNatList.length} Public NAT IPs (Sorted by ${fieldName}: ${currentNatSortAsc ? 'Ascending' : 'High to Low (Top Usage First)'}).`;

      }



      let nHtml = "";

      list.forEach(n => {

        const badgeClass = n.status === "CRITICAL" ? "red" : (n.status === "WARNING" ? "yellow" : "green");

        nHtml += `

          <tr>

            <td><strong style="color: var(--cyan);">${n.nat_src_ip}</strong></td>

            <td>${n.router_ip}</td>

            <td><strong style="color: var(--text-main);">${Number(n.active_ports || 0).toLocaleString()}</strong> <span style="color: var(--text-dim); font-size: 11px;">/ 64.5k</span></td>

            <td>

              <div style="display: flex; align-items: center; gap: 8px;">

                <div class="progress-bar-container" style="width: 80px; margin: 0; background: rgba(255,255,255,0.08);">

                  <div class="progress-bar ${badgeClass}" style="width: ${Math.min(100, n.util_pct || 0)}%;"></div>

                </div>

                <strong style="color: ${n.util_pct >= 70 ? 'var(--danger)' : 'inherit'};">${n.util_pct}%</strong>

              </div>

            </td>

            <td>${Number(n.active_subscribers || 0).toLocaleString()}</td>

            <td>${Number(n.total_flows || 0).toLocaleString()}</td>

            <td><span class="badge-tag ${badgeClass}">${n.status}</span></td>

          </tr>

        `;

      });



      document.getElementById("tbody-nat").innerHTML = nHtml || '<tr><td colspan="7" style="text-align: center; color: var(--text-dim); padding: 18px;">No public NAT IPs matching query</td></tr>';

    }



    function downloadNatPoolCSV() {

      if (!cachedNatList || cachedNatList.length === 0) return;

      let csv = "Public NAT IP,Router,Active Ports,Port Utilization %,Bound Subscribers,Total Flows,Pool Status\n";

      // Export in current sorted order

      let list = [...cachedNatList];

      list.sort((a, b) => (b.active_ports || 0) - (a.active_ports || 0));

      list.forEach(n => {

        csv += `"${n.nat_src_ip}","${n.router_ip}",${n.active_ports},${n.util_pct},${n.active_subscribers},${n.total_flows},"${n.status}"\n`;

      });

      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });

      const link = document.createElement("a");

      link.href = URL.createObjectURL(blob);

      link.setAttribute("download", `NAT_Port_Utilization_${new Date().toISOString().slice(0,10)}.csv`);

      document.body.appendChild(link);

      link.click();

      document.body.removeChild(link);

    }

    // =========================================================================
    // AI KEY VAULT & REAL-TIME AI THREAT STREAM FUNCTIONS
    // =========================================================================

    function openAIKeysModal() {
      const modal = document.getElementById("modal-ai-keys");
      if (modal) {
        modal.style.display = "flex";
        modal.style.zIndex = "99999";
        loadAIKeys();
      }
    }

    function closeAIKeysModal() {
      const modal = document.getElementById("modal-ai-keys");
      if (modal) {
        modal.style.display = "none";
      }
    }

    async function loadAIKeys() {
      const tbody = document.getElementById("tbody-ai-keys");
      const badgeCount = document.getElementById("badge-aikeys-count");
      if (!tbody) return;
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:var(--text-dim); padding:16px;">Loading encrypted keys...</td></tr>';
      
      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/ai/keys", {
          headers: token ? { "Authorization": `Bearer ${token}` } : {}
        });
        const data = await res.json();
        const keys = data.keys || [];
        window.hasAiApiKeys = (keys.length > 0);

        if (badgeCount) {
          badgeCount.innerText = `${keys.length} POOLED`;
        }

        if (keys.length === 0) {
          tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:var(--text-dim); padding:20px;">No Gemini keys in vault. Click "+ Add Key" below.</td></tr>';
          return;
        }

        tbody.innerHTML = keys.map((k, idx) => {
          const isFirst = idx === 0;
          const isLast = idx === keys.length - 1;
          const upDisabled = isFirst ? 'disabled style="opacity:0.3; cursor:not-allowed;"' : '';
          const downDisabled = isLast ? 'disabled style="opacity:0.3; cursor:not-allowed;"' : '';

          return `
            <tr>
              <td style="text-align:center; font-weight:700; color:var(--cyan);">#${k.priority}</td>
              <td>
                <span style="font-weight:600;" id="key-name-${k.id}">${k.name}</span>
                <button class="btn-refresh" onclick="renameAIKey('${k.id}', '${k.name.replace(/'/g, "\\'")}')" style="padding:1px 6px; font-size:10px; margin-left:6px;" title="Rename Key">&#9998;</button>
              </td>
              <td><code style="font-size:12px; color:var(--text-muted);">${k.key}</code></td>
              <td style="text-align:center;">
                <span class="badge-tag green" id="badge-key-status-${k.id}">Active</span>
              </td>
              <td style="text-align:right; white-space:nowrap;">
                <button class="btn-refresh" onclick="moveAIKey('${k.id}', 'up')" ${upDisabled} title="Move Up in Priority">&#128314;</button>
                <button class="btn-refresh" onclick="moveAIKey('${k.id}', 'down')" ${downDisabled} title="Move Down in Priority">&#128315;</button>
                <button class="btn-refresh" onclick="testAIKey('${k.id}')" title="Test Live Auth" style="padding:3px 8px; font-size:11px;">&#128260; Test</button>
                <button class="btn-refresh" onclick="deleteAIKey('${k.id}', '${k.name.replace(/'/g, "\\'")}')" title="Delete Key" style="color:#f87171; padding:3px 7px; font-size:11px;">&#128465;</button>
              </td>
            </tr>
          `;
        }).join("");
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--danger); padding:16px;">Failed to load keys: ${err.message}</td></tr>`;
      }
    }

    async function moveAIKey(keyId, direction) {
      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch(`/api/v1/ai/keys/${keyId}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { "Authorization": `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ direction: direction })
        });
        if (res.ok) {
          loadAIKeys();
        } else {
          const err = await res.json();
          alert(`Error moving key: ${err.detail || 'Failed'}`);
        }
      } catch (err) {
        alert(`Request failed: ${err.message}`);
      }
    }

    async function renameAIKey(keyId, currentName) {
      const newName = prompt("Enter new friendly name for this Gemini Key/Account:", currentName);
      if (!newName || newName.trim() === "" || newName.trim() === currentName) return;

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch(`/api/v1/ai/keys/${keyId}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { "Authorization": `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ name: newName.trim() })
        });
        if (res.ok) {
          loadAIKeys();
        } else {
          const err = await res.json();
          alert(`Error renaming key: ${err.detail || 'Failed'}`);
        }
      } catch (err) {
        alert(`Request failed: ${err.message}`);
      }
    }

    async function submitAddNewAIKey() {
      const nameInput = document.getElementById("input-new-key-name");
      const tokenInput = document.getElementById("input-new-key-token");
      const name = nameInput ? nameInput.value.trim() : "";
      const token = tokenInput ? tokenInput.value.trim() : "";

      if (!token) {
        alert("Please paste the Gemini API Key token.");
        return;
      }

      try {
        const authTok = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/ai/keys", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(authTok ? { "Authorization": `Bearer ${authTok}` } : {})
          },
          body: JSON.stringify({ name: name || "New Account Key", key: token })
        });
        if (res.ok) {
          if (nameInput) nameInput.value = "";
          if (tokenInput) tokenInput.value = "";
          loadAIKeys();
          if (typeof loadThreatData === 'function') loadThreatData();
          alert("Key added to encrypted vault successfully!");
        } else {
          const err = await res.json();
          alert(`Error adding key: ${err.detail || 'Failed'}`);
        }
      } catch (err) {
        alert(`Request failed: ${err.message}`);
      }
    }

    async function testAIKey(keyId) {
      const badge = document.getElementById(`badge-key-status-${keyId}`);
      if (badge) {
        badge.className = "badge-tag warning";
        badge.innerText = "Testing...";
      }

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/ai/keys/test", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { "Authorization": `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ key_id: keyId })
        });
        const data = await res.json();
        if (badge) {
          if (data.success) {
            badge.className = "badge-tag green";
            badge.innerText = "200 OK";
          } else {
            badge.className = "badge-tag danger";
            badge.innerText = "Failed";
            alert(`Key test result: ${data.message}`);
          }
        }
      } catch (err) {
        if (badge) {
          badge.className = "badge-tag danger";
          badge.innerText = "Error";
        }
      }
    }

    async function testAllAIKeys() {
      const token = authToken || localStorage.getItem('nat_ai_token');
      const res = await fetch("/api/v1/ai/keys", {
        headers: token ? { "Authorization": `Bearer ${token}` } : {}
      });
      const data = await res.json();
      const keys = data.keys || [];
      for (const k of keys) {
        await testAIKey(k.id);
      }
    }

    async function deleteAIKey(keyId, name) {
      if (!confirm(`Are you sure you want to delete '${name}' from the encrypted key vault?`)) return;

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch(`/api/v1/ai/keys/${keyId}`, {
          method: "DELETE",
          headers: token ? { "Authorization": `Bearer ${token}` } : {}
        });
        if (res.ok) {
          loadAIKeys();
          if (typeof loadThreatData === 'function') loadThreatData();
        } else {
          const err = await res.json();
          alert(`Error deleting key: ${err.detail || 'Failed'}`);
        }
      } catch (err) {
        alert(`Request failed: ${err.message}`);
      }
    }

    async function triggerManualAIScan() {
      if (window.hasAiApiKeys === false) {
        alert("Cannot run AI Threat Scan: No active Gemini AI API keys configured.\n\nCloud AI reasoning requires at least one API key.\nPlease add an AI key in System Management > AI Keys, or add threat rules manually using '+ Add Threat Rule'.");
        openAIKeysModal();
        return;
      }

      const btn = document.getElementById("btn-sync-mikrotik");
      if (btn) {
        btn.disabled = true;
        btn.innerText = "Running AI Scan...";
      }
      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/threats/sync/daily?hours=24", {
          method: "POST",
          headers: token ? { "Authorization": `Bearer ${token}` } : {}
        });
        const data = await res.json();
        if (res.ok) {
          alert("AI Threat Scan completed successfully! Refreshing dashboard.");
          loadThreatData();
        } else {
          alert(`AI scan: ${data.detail || 'Execution failed'}`);
          if (data.detail && data.detail.includes("AI API keys")) {
            openAIKeysModal();
          }
        }
      } catch (err) {
        alert(`AI scan error: ${err.message}`);
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = "&#9889; Run AI Scan Now";
        }
      }
    }

    // Expose functions globally on window
    window.openAIKeysModal = openAIKeysModal;
    window.closeAIKeysModal = closeAIKeysModal;
    window.loadAIKeys = loadAIKeys;
    window.moveAIKey = moveAIKey;
    window.renameAIKey = renameAIKey;
    window.submitAddNewAIKey = submitAddNewAIKey;
    window.testAIKey = testAIKey;
    window.testAllAIKeys = testAllAIKeys;
    window.deleteAIKey = deleteAIKey;
    window.triggerManualAIScan = triggerManualAIScan;

    // Attach backdrop and escape key listeners for modal-ai-keys
    document.addEventListener("DOMContentLoaded", function() {
      const m = document.getElementById("modal-ai-keys");
      if (m) {
        m.addEventListener("click", function(e) {
          if (e.target === m) closeAIKeysModal();
        });
      }
    });
    document.addEventListener("keydown", function(e) {
      if (e.key === "Escape") {
        closeAIKeysModal();
      }
    });



    // =========================================================================
    // UNIFIED SYSTEM MANAGEMENT SUB-MODULE CONTROLLER
    // =========================================================================

    window.activeSystemSubTab = "users";

    function switchSystemSubTab(subTab) {
      if (currentUserRole !== "admin" && (subTab === "users" || subTab === "aikeys" || subTab === "radius" || subTab === "services")) {
        subTab = "routers";
      }
      window.activeSystemSubTab = subTab;
      const subTabs = ["users", "aikeys", "routers", "radius", "discord", "services"];
      
      subTabs.forEach(t => {
        const sec = document.getElementById(`sec-sys-${t}`);
        const btn = document.getElementById(`btn-sub-${t}`);
        if (sec) sec.style.display = (t === subTab) ? "block" : "none";
        if (btn) {
          if (t === subTab) {
            btn.classList.add("active");
            btn.style.color = "var(--cyan)";
            btn.style.borderColor = "var(--cyan)";
          } else {
            btn.classList.remove("active");
            btn.style.color = "";
            btn.style.borderColor = "";
          }
        }
      });

      if (subTab === "users" && currentUserRole === "admin") loadUsersList();
      else if (subTab === "services" && currentUserRole === "admin") loadServicesDashboard();
      else if (subTab === "aikeys" && currentUserRole === "admin") loadAIKeys();
      else if (subTab === "routers") loadRoutersFleet();
      else if (subTab === "radius" && currentUserRole === "admin") loadRadiusSettings();
      else if (subTab === "discord") loadDiscordSettings();
    }

    // -------------------------------------------------------------------------
    // 1. ROUTERS FLEET MANAGEMENT
    // -------------------------------------------------------------------------

    async function loadRoutersFleet() {
      const tbody = document.getElementById("tbody-routers-fleet");
      if (!tbody) return;
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-dim); padding:20px;">Loading router fleet...</td></tr>';

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/routers", {
          headers: token ? { "Authorization": `Bearer ${token}` } : {}
        });
        const data = await res.json();
        const routers = data.routers || [];

        if (routers.length === 0) {
          tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-dim); padding:24px;">No routers in fleet. Use the form on the right to add your first edge router.</td></tr>';
          return;
        }

        tbody.innerHTML = routers.map(r => {
          const isOnline = r.status === "online" || r.status === "active";
          const statusBadge = isOnline ? '<span class="badge-tag green">Online</span>' : '<span class="badge-tag danger">Offline</span>';
          const syncBadge = r.sync_enabled !== false ? '<span class="badge-tag green" style="font-size:9px; padding:2px 5px;">SYNC ON</span>' : '<span class="badge-tag" style="background:rgba(255,255,255,0.06); color:var(--text-dim); font-size:9px; padding:2px 5px;">SYNC OFF</span>';
          const vendorTag = (r.vendor || 'mikrotik').toLowerCase();
          let vendorBadgeClass = "badge-tag purple";
          if (vendorTag === "juniper") vendorBadgeClass = "badge-tag cyan";
          else if (vendorTag === "cisco") vendorBadgeClass = "badge-tag green";
          else if (vendorTag === "huawei") vendorBadgeClass = "badge-tag orange";
          
          const routerDisplayName = r.name || `${vendorTag.toUpperCase()} Core (${r.router_ip})`;

          return `
            <tr>
              <td>
                <strong style="color:var(--text-bright); font-size:13px;">${routerDisplayName}</strong><br>
                <span style="color:var(--text-dim); font-size:11px; font-family:monospace;">${r.router_ip}</span>
              </td>
              <td><span class="${vendorBadgeClass}">${vendorTag.toUpperCase()}</span></td>
              <td><code>${r.port || 22}</code></td>
              <td>${r.username || 'natlog'}</td>
              <td><span class="badge-tag cyan">${r.address_list || 'scanner'}</span></td>
              <td>${syncBadge}</td>
              <td>${statusBadge}</td>
              <td style="text-align:right; white-space:nowrap;">
                <button class="btn-refresh" onclick="testRouterConnection('${r.router_ip}')" style="padding:3px 8px; font-size:11px;" title="Test Live SSH">&#9889; Test</button>
                <button class="btn-refresh" onclick="editRouterEntry('${r.router_ip}', '${escape(r.name || '')}', '${r.vendor || 'mikrotik'}', ${r.port || 22}, '${r.username || 'natlog'}', '${r.address_list || 'scanner'}', ${r.sync_enabled !== false})" style="padding:3px 7px; font-size:11px;" title="Edit Router">&#9998;</button>
                <button class="btn-refresh" onclick="deleteRouterEntry('${r.router_ip}')" style="color:#f87171; padding:3px 7px; font-size:11px;" title="Delete Router">&#128465;</button>
              </td>
            </tr>
          `;
        }).join("");
      } catch (err) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--danger); padding:20px;">Failed to load fleet: ${err.message}</td></tr>`;
      }
    }

    async function submitSaveRouter() {
      const name = document.getElementById("input-router-name") ? document.getElementById("input-router-name").value.trim() : "";
      const ip = document.getElementById("input-router-ip").value.trim();
      const vendor = document.getElementById("select-router-vendor").value;
      const port = parseInt(document.getElementById("input-router-port").value.trim()) || 22;
      const user = document.getElementById("input-router-user").value.trim();
      const pass = document.getElementById("input-router-pass").value.trim();
      const list = document.getElementById("input-router-list").value.trim() || "scanner";
      const syncEnabled = document.getElementById("input-router-sync") ? document.getElementById("input-router-sync").checked : true;
      const statusEl = document.getElementById("router-add-status");

      if (!ip) {
        alert("Please enter a valid Router IP.");
        return;
      }

      if (statusEl) {
        statusEl.style.display = "block";
        statusEl.style.color = "var(--cyan)";
        statusEl.innerText = "Saving router configuration...";
      }

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/routers", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { "Authorization": `Bearer ${token}` } : {})
          },
          body: JSON.stringify({
            name: name || `${vendor.toUpperCase()} Core (${ip})`,
            router_ip: ip,
            vendor: vendor,
            port: port,
            username: user,
            password: pass,
            address_list: list,
            sync_enabled: syncEnabled
          })
        });

        if (res.ok) {
          if (statusEl) {
            statusEl.style.color = "var(--green)";
            statusEl.innerText = "Router saved to fleet successfully!";
            setTimeout(() => { statusEl.style.display = "none"; }, 3000);
          }
          if (document.getElementById("input-router-name")) document.getElementById("input-router-name").value = "";
          document.getElementById("input-router-ip").value = "";
          document.getElementById("input-router-pass").value = "";
          const title = document.getElementById("router-form-title");
          if (title) title.innerText = "➕ Add Router to Fleet";
          const btnText = document.getElementById("btn-save-router-text");
          if (btnText) btnText.innerText = "➕ Save Router to Fleet";
          loadRoutersFleet();
        } else {
          const err = await res.json();
          if (statusEl) {
            statusEl.style.color = "var(--danger)";
            statusEl.innerText = `Error: ${err.detail || 'Failed'}`;
          }
        }
      } catch (e) {
        if (statusEl) {
          statusEl.style.color = "var(--danger)";
          statusEl.innerText = `Request error: ${e.message}`;
        }
      }
    }

    async function testRouterConnection(routerIp) {
      alert(`Testing live SSH connection to router ${routerIp}...`);
      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch(`/api/v1/routers/${routerIp}/test`, {
          method: "POST",
          headers: token ? { "Authorization": `Bearer ${token}` } : {}
        });
        const data = await res.json();
        alert(data.message || (data.status === 'ok' ? 'Connection Successful!' : 'Connection Failed'));
        loadRoutersFleet();
      } catch (err) {
        alert(`Test error: ${err.message}`);
      }
    }

    function editRouterEntry(ip, nameEscaped, vendor, port, user, list, syncEnabled) {
      if (document.getElementById("input-router-name")) document.getElementById("input-router-name").value = unescape(nameEscaped || "");
      document.getElementById("input-router-ip").value = ip;
      document.getElementById("select-router-vendor").value = vendor;
      document.getElementById("input-router-port").value = port;
      document.getElementById("input-router-user").value = user;
      document.getElementById("input-router-list").value = list;
      if (document.getElementById("input-router-sync")) document.getElementById("input-router-sync").checked = (syncEnabled !== false);
      const title = document.getElementById("router-form-title");
      if (title) title.innerText = `✏️ Edit Router (${ip})`;
      const btnText = document.getElementById("btn-save-router-text");
      if (btnText) btnText.innerText = "💾 Update Router in Fleet";
      const m = document.getElementById("modal-add-router");
      if (m) m.style.display = "flex";
    }

    async function deleteRouterEntry(routerIp) {
      if (!confirm(`Are you sure you want to remove router ${routerIp} from the appliance fleet?`)) return;
      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch(`/api/v1/routers/${routerIp}`, {
          method: "DELETE",
          headers: token ? { "Authorization": `Bearer ${token}` } : {}
        });
        if (res.ok) {
          loadRoutersFleet();
        } else {
          const err = await res.json();
          alert(`Error: ${err.detail || 'Delete failed'}`);
        }
      } catch (e) {
        alert(`Request failed: ${e.message}`);
      }
    }

    // -------------------------------------------------------------------------
    // 2. RADIUS MANAGEMENT
    // -------------------------------------------------------------------------

    async function loadRadiusSettings() {
      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/vault/config", {
          headers: token ? { "Authorization": `Bearer ${token}` } : {}
        });
        if (res.ok) {
          const data = await res.json();
          const cfg = data.config || {};
          if (document.getElementById("rad-api-url")) document.getElementById("rad-api-url").value = cfg.RADIUS_API_URL || "";
          if (document.getElementById("rad-api-token")) document.getElementById("rad-api-token").value = cfg.RADIUS_API_TOKEN || "";
          if (document.getElementById("rad-auth-header")) document.getElementById("rad-auth-header").value = cfg.RADIUS_AUTH_HEADER || "Authorization";
          if (document.getElementById("rad-auth-type")) document.getElementById("rad-auth-type").value = cfg.RADIUS_AUTH_TYPE || "bearer";
          if (document.getElementById("rad-http-method")) document.getElementById("rad-http-method").value = cfg.RADIUS_HTTP_METHOD || "GET";
          if (document.getElementById("rad-field-username")) document.getElementById("rad-field-username").value = cfg.RADIUS_FIELD_USERNAME || "session.username";
          if (document.getElementById("rad-field-name")) document.getElementById("rad-field-name").value = cfg.RADIUS_FIELD_NAME || "customer.name";
          if (document.getElementById("rad-field-code")) document.getElementById("rad-field-code").value = cfg.RADIUS_FIELD_CODE || "customer.customer_code";
          if (document.getElementById("rad-field-phone")) document.getElementById("rad-field-phone").value = cfg.RADIUS_FIELD_PHONE || "customer.contact.primary";
        }
      } catch (err) {
        console.warn("Could not load RADIUS vault config:", err);
      }
    }

    async function saveRadiusSettings() {
      const statusEl = document.getElementById("rad-save-status");
      const settings = {
        RADIUS_API_URL: document.getElementById("rad-api-url").value.trim(),
        RADIUS_API_TOKEN: document.getElementById("rad-api-token").value.trim(),
        RADIUS_AUTH_HEADER: document.getElementById("rad-auth-header").value.trim(),
        RADIUS_AUTH_TYPE: document.getElementById("rad-auth-type").value,
        RADIUS_HTTP_METHOD: document.getElementById("rad-http-method").value,
        RADIUS_FIELD_USERNAME: document.getElementById("rad-field-username").value.trim(),
        RADIUS_FIELD_NAME: document.getElementById("rad-field-name").value.trim(),
        RADIUS_FIELD_CODE: document.getElementById("rad-field-code").value.trim(),
        RADIUS_FIELD_PHONE: document.getElementById("rad-field-phone").value.trim()
      };

      if (statusEl) {
        statusEl.style.display = "block";
        statusEl.style.color = "var(--cyan)";
        statusEl.innerText = "Encrypting and saving RADIUS settings to appliance vault...";
      }

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/vault/bulk-update", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { "Authorization": `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ settings: settings })
        });

        if (res.ok) {
          if (statusEl) {
            statusEl.style.color = "var(--green)";
            statusEl.innerText = "RADIUS settings safely encrypted & saved!";
            setTimeout(() => { statusEl.style.display = "none"; }, 3000);
          }
        } else {
          const err = await res.json();
          if (statusEl) {
            statusEl.style.color = "var(--danger)";
            statusEl.innerText = `Save error: ${err.detail || 'Failed'}`;
          }
        }
      } catch (e) {
        if (statusEl) {
          statusEl.style.color = "var(--danger)";
          statusEl.innerText = `Request error: ${e.message}`;
        }
      }
    }

    async function testRadiusLookupFromForm() {
      const ip = document.getElementById("test-rad-ip").value.trim();
      const ts = document.getElementById("test-rad-ts").value.trim();
      const output = document.getElementById("test-rad-output");

      if (!ip) {
        alert("Please enter a subscriber IP to test (e.g. 100.64.0.15).");
        return;
      }

      if (output) output.innerText = "Executing live RADIUS API lookup query...";

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/radius/test", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { "Authorization": `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ ip: ip, timestamp: ts || null })
        });
        const data = await res.json();
        if (output) {
          output.innerText = JSON.stringify(data, null, 2);
        }
      } catch (err) {
        if (output) output.innerText = `Lookup Error: ${err.message}`;
      }
    }

    // -------------------------------------------------------------------------
    // 3. DISCORD CHANNEL MANAGEMENT
    // -------------------------------------------------------------------------

    async function loadDiscordSettings() {
      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/vault/config", {
          headers: token ? { "Authorization": `Bearer ${token}` } : {}
        });
        if (res.ok) {
          const data = await res.json();
          const cfg = data.config || {};
          if (document.getElementById("disc-webhook-url")) document.getElementById("disc-webhook-url").value = cfg.DISCORD_WEBHOOK_URL || "";
        }
      } catch (err) {
        console.warn("Could not load Discord config:", err);
      }
    }

    async function saveDiscordSettings() {
      const statusEl = document.getElementById("disc-save-status");
      const url = document.getElementById("disc-webhook-url").value.trim();
      const settings = { DISCORD_WEBHOOK_URL: url };

      if (statusEl) {
        statusEl.style.display = "block";
        statusEl.style.color = "var(--cyan)";
        statusEl.innerText = "Saving Discord webhook to encrypted vault...";
      }

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/vault/bulk-update", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { "Authorization": `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ settings: settings })
        });

        if (res.ok) {
          if (statusEl) {
            statusEl.style.color = "var(--green)";
            statusEl.innerText = "Discord Webhook saved successfully!";
            setTimeout(() => { statusEl.style.display = "none"; }, 3000);
          }
        } else {
          const err = await res.json();
          if (statusEl) {
            statusEl.style.color = "var(--danger)";
            statusEl.innerText = `Save error: ${err.detail || 'Failed'}`;
          }
        }
      } catch (e) {
        if (statusEl) {
          statusEl.style.color = "var(--danger)";
          statusEl.innerText = `Request error: ${e.message}`;
        }
      }
    }

    async function testDiscordWebhookFromForm() {
      const statusEl = document.getElementById("disc-test-status");
      const url = document.getElementById("disc-webhook-url").value.trim();

      if (statusEl) {
        statusEl.style.display = "block";
        statusEl.style.color = "var(--cyan)";
        statusEl.innerText = "Sending test embed to Discord channel...";
      }

      try {
        const token = authToken || localStorage.getItem('nat_ai_token');
        const res = await fetch("/api/v1/discord/test", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { "Authorization": `Bearer ${token}` } : {})
          },
          body: JSON.stringify({ webhook_url: url || null })
        });

        const data = await res.json();
        if (res.ok && data.status === "ok") {
          if (statusEl) {
            statusEl.style.color = "var(--green)";
            statusEl.innerText = "Test Alert sent! Check your Discord channel.";
          }
        } else {
          if (statusEl) {
            statusEl.style.color = "var(--danger)";
            statusEl.innerText = `Test failed: ${data.message || data.detail || 'Error'}`;
          }
        }
      } catch (e) {
        if (statusEl) {
          statusEl.style.color = "var(--danger)";
          statusEl.innerText = `Connection failed: ${e.message}`;
        }
      }
    }

    // Expose all System Management functions globally
    window.switchSystemSubTab = switchSystemSubTab;
    window.loadRoutersFleet = loadRoutersFleet;
    window.submitSaveRouter = submitSaveRouter;
    window.testRouterConnection = testRouterConnection;
    window.editRouterEntry = editRouterEntry;
    window.deleteRouterEntry = deleteRouterEntry;
    window.loadRadiusSettings = loadRadiusSettings;
    window.saveRadiusSettings = saveRadiusSettings;
    window.testRadiusLookupFromForm = testRadiusLookupFromForm;
    window.loadDiscordSettings = loadDiscordSettings;
    window.saveDiscordSettings = saveDiscordSettings;
    window.testDiscordWebhookFromForm = testDiscordWebhookFromForm;


// === Dual-Stack IPv4 / IPv6 Telemetry, Live Logs, Subscribers & Forensics ===
    let v6LogsOffset = 0;
    let v6LiveTimer = null;
    let v6LivePaused = false;
    let v6DstLimit = 10;
    let v4DstLimit = 10;
    let cachedV6Dsts = [];
    let cachedV4Dsts = [];
    let v6DstSort = { col: "distinct_ports", dir: "desc" };
    let v4DstSort = { col: "distinct_ports", dir: "desc" };
    window.__v4SubsShowAll = false;

    function v6Esc(s) {
      return String(s == null ? "" : s).replace(/[&<>"']/g, function (m) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m];
      });
    }
    function fmtN(n) { return Number(n || 0).toLocaleString(); }
    function fmtRows(n) {
      const v = Number(n || 0);
      if (v >= 1e9) return (v / 1e9).toFixed(2) + "B";
      if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
      if (v >= 1e3) return (v / 1e3).toFixed(2) + "K";
      return String(v);
    }
    function fmtB(b) {
      const n = Number(b || 0);
      if (n < 1024) return n + " B";
      const u = ["KB", "MB", "GB", "TB"];
      let v = n / 1024, i = 0;
      while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
      return v.toFixed(v >= 10 ? 1 : 2) + " " + u[i];
    }
    function setT(id, val) {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    }
    function hasToken() {
      return Boolean(localStorage.getItem("nat_ai_token"));
    }

    async function refreshIPv6KPIs() {
      if (!hasToken()) return;
      try {
        const r = await fetch("/api/v1/ipv6/summary");
        if (!r.ok) return;
        const d = await r.json();
        setT("kpi-v4-eps", "~" + fmtN(d.ipv4.eps_60s) + " eps");
        setT("kpi-v6-eps", "~" + fmtN(d.ipv6.eps_60s) + " eps");
        setT("kpi-v4-logs", fmtRows(d.ipv4.total_rows));
        setT("kpi-v6-logs", fmtRows(d.ipv6.total_rows));
        setT("kpi-v6-prefixes", fmtN(d.ipv6.active_prefixes_1h) + " Subs");
        setT("kpi-v6-nodes", fmtN(d.ipv6.active_routers_1h || 0) + " Node" + ((d.ipv6.active_routers_1h || 0) === 1 ? "" : "s"));
        setT("kpi-v6-bpr", (d.ipv6.bytes_per_row || 0) + " B/row");
        renderComparisonCard(d);
      } catch (e) {
        // silent during login screen
      }
    }

    function renderComparisonCard(d) {
      const tbody = document.getElementById("v4-v6-compare-tbody");
      if (!tbody) return;
      const v4 = d.ipv4 || {}, v6 = d.ipv6 || {}, c = d.combined || {};
      const totRows = Number(c.total_rows || 0) || 1;
      const totDisk = Number(v4.bytes_on_disk || 0) + Number(v6.bytes_on_disk || 0);
      const totEps = Number(c.eps_60s || 0) || 1;
      const subPct = Number(v4.active_subs_1h || 0) ? ((Number(v6.active_prefixes_1h || 0) / Number(v4.active_subs_1h)) * 100).toFixed(1) + "% v6 ratio" : "—";
      const epsPct = ((Number(v6.eps_60s || 0) / totEps) * 100).toFixed(1) + "% v6";
      const rowPct = ((Number(v6.total_rows || 0) / totRows) * 100).toFixed(3) + "% v6";

      tbody.innerHTML = [
        ["Total Stored Logs", fmtRows(v4.total_rows) + " rows", fmtRows(v6.total_rows) + " rows", fmtRows(c.total_rows) + " rows · " + rowPct],
        ["Disk Size (Compressed)", fmtB(v4.bytes_on_disk), fmtB(v6.bytes_on_disk), fmtB(totDisk)],
        ["Footprint (Bytes / Row)", (v4.bytes_per_row || 0) + " B/row", (v6.bytes_per_row || 0) + " B/row", (v6.bytes_per_row < v4.bytes_per_row ? "IPv6 smaller" : "IPv4 smaller")],
        ["Live Rate (60s EPS)", "~" + fmtN(v4.eps_60s) + " eps", "~" + fmtN(v6.eps_60s) + " eps", "~" + fmtN(c.eps_60s) + " eps · " + epsPct],
        ["Active Routers (1h)", fmtN(v4.active_routers_1h) + " Nodes", fmtN(v6.active_routers_1h) + " Node" + (v6.active_routers_1h === 1 ? "" : "s"), fmtN(c.active_routers_1h) + " Nodes"],
        ["Active Subscribers (1h)", fmtN(v4.active_subs_1h) + " Subs", fmtN(v6.active_prefixes_1h) + " Subs", subPct]
      ].map(function (r) {
        return "<tr>" +
          '<td style="font-weight:600;">' + r[0] + "</td>" +
          '<td class="v6-mono">' + r[1] + "</td>" +
          '<td class="v6-mono">' + r[2] + "</td>" +
          '<td class="v6-mono" style="color:var(--text-muted);">' + r[3] + "</td>" +
          "</tr>";
      }).join("");
    }

    function v6LogsParams(withPaging) {
      const p = new URLSearchParams();
      const rtr = document.getElementById("v6l-rtr");
      const src = document.getElementById("v6l-src");
      const dst = document.getElementById("v6l-dst");
      const dp = document.getElementById("v6l-dport");
      const lim = document.getElementById("v6l-limit");
      if (rtr && rtr.value.trim()) p.set("router_ip", rtr.value.trim());
      if (src && src.value.trim()) p.set("src_ip", src.value.trim());
      if (dst && dst.value.trim()) p.set("dst_ip", dst.value.trim());
      if (dp && dp.value.trim()) p.set("dst_port", dp.value.trim());
      p.set("window_minutes", "60");
      if (withPaging) {
        p.set("limit", lim ? lim.value : "100");
        p.set("offset", v6LogsOffset);
      }
      return p;
    }

    function startV6LivePoller() {
      stopV6LivePoller();
      const sel = document.getElementById("v6l-interval");
      const ms = sel ? parseInt(sel.value, 10) || 3000 : 3000;
      v6LiveTimer = setInterval(function () {
        const pane = document.getElementById("v6-livelogs-pane");
        if (!v6LivePaused && pane && pane.style.display !== "none") {
          loadV6Logs();
        }
      }, ms);
    }

    function stopV6LivePoller() {
      if (v6LiveTimer) { clearInterval(v6LiveTimer); v6LiveTimer = null; }
    }

    function toggleV6LiveLogsPause() {
      v6LivePaused = !v6LivePaused;
      const btn = document.getElementById("v6l-pause-btn");
      if (btn) btn.innerHTML = v6LivePaused ? "&#9654; Resume" : "&#9208; Pause";
      if (!v6LivePaused) loadV6Logs();
    }

    function switchLiveLogsStack(stack) {
      const btnV4 = document.getElementById("btn-ll-v4");
      const btnV6 = document.getElementById("btn-ll-v6");
      const v4Wrap = document.getElementById("v4-livelogs-native");
      const v6Wrap = document.getElementById("v6-livelogs-pane");
      if (stack === "v6") {
        if (btnV6) btnV6.classList.add("active");
        if (btnV4) btnV4.classList.remove("active");
        if (v4Wrap) v4Wrap.style.display = "none";
        if (v6Wrap) v6Wrap.style.display = "block";
        v6LogsOffset = 0;
        loadV6Logs();
        startV6LivePoller();
      } else {
        if (btnV4) btnV4.classList.add("active");
        if (btnV6) btnV6.classList.remove("active");
        if (v4Wrap) v4Wrap.style.display = "";
        if (v6Wrap) v6Wrap.style.display = "none";
        stopV6LivePoller();
      }
    }

    async function loadV6Logs() {
      const body = document.getElementById("v6l-body");
      if (!body || !hasToken()) return;
      try {
        const r = await fetch("/api/v1/ipv6/logs?" + v6LogsParams(true).toString());
        const d = await r.json();
        if (!r.ok) {
          body.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--danger);">' + v6Esc(d.detail || "Error") + "</td></tr>";
          return;
        }
        setT("v6l-status", "Showing " + (d.rows ? d.rows.length : 0) + " live rows · " + new Date().toLocaleTimeString());
        body.innerHTML = (d.rows || []).length
          ? d.rows.map(function (x) {
              const srcStr = "[" + x.src_ip + "]:" + x.src_port;
              const dstStr = "[" + x.dst_ip + "]:" + x.dst_port;
              const tsShort = String(x.timestamp || "").split(".")[0];
              const cls = x.protocol === "TCP" ? "cyan" : x.protocol === "UDP" ? "purple" : "green";
              return "<tr>" +
                '<td class="v6-mono" style="color:var(--text-dim);font-size:11.5px;">' + v6Esc(tsShort) + "</td>" +
                '<td class="v6-mono" style="font-weight:600;">' + v6Esc(x.router_ip) + "</td>" +
                '<td class="v6-mono v6-click" onclick="document.getElementById(\'v6l-src\').value=\'' + v6Esc(x.src_ip) + '\';window.__v6LoadLogs(0)">' + v6Esc(srcStr) + "</td>" +
                '<td class="v6-mono" style="color:var(--text-dim);">—</td>' +
                '<td class="v6-mono v6-click" onclick="document.getElementById(\'v6l-dst\').value=\'' + v6Esc(x.dst_ip) + '\';window.__v6LoadLogs(0)">' + v6Esc(dstStr) + "</td>" +
                '<td><span class="badge-tag ' + cls + '">' + v6Esc(x.protocol) + "</span></td>" +
                "</tr>";
            }).join("")
          : '<tr><td colspan="6" style="text-align:center;color:var(--text-dim);">No matching IPv6 flows.</td></tr>';
      } catch (e) { console.error(e); }
    }
    window.__v6LoadLogs = function (offset) { if (offset !== undefined) v6LogsOffset = offset; loadV6Logs(); };

    function sortDstRows(rows, sortState) {
      const list = (rows || []).slice();
      const col = sortState.col;
      const mul = sortState.dir === "asc" ? 1 : -1;
      list.sort(function (a, b) {
        if (col === "dst_ip") {
          return mul * String(a.dst_ip || "").localeCompare(String(b.dst_ip || ""), undefined, { numeric: true });
        }
        if (col === "asn") {
          const sa = (String(a.asn || "") + " " + String(a.org || "")).trim();
          const sb = (String(b.asn || "") + " " + String(b.org || "")).trim();
          return mul * sa.localeCompare(sb);
        }
        return mul * ((Number(a[col]) || 0) - (Number(b[col]) || 0));
      });
      return list;
    }

    function renderDstTable(tbodyId, rows, sortState, emptyMsg, iconPrefix) {
      const body = document.getElementById(tbodyId);
      if (!body) return;
      ["dst_ip", "asn", "flows", "unique_subs", "distinct_ports"].forEach(function (c) {
        const el = document.getElementById(iconPrefix + "-" + c);
        if (!el) return;
        el.innerHTML = sortState.col === c ? (sortState.dir === "desc" ? " &#9660;" : " &#9650;") : " &#8693;";
      });
      const sorted = sortDstRows(rows, sortState);
      body.innerHTML = sorted.length
        ? sorted.map(function (x, i) {
            const asnTxt = x.asn ? ('<span class="badge-tag cyan" style="margin-right:6px;">' + v6Esc(x.asn) + '</span>' + v6Esc(x.org || "")) : '<span style="color:var(--text-dim);">—</span>';
            return "<tr>" +
              '<td style="color:var(--text-dim);">' + (i + 1) + "</td>" +
              '<td class="v6-mono" style="font-weight:600;">' + v6Esc(x.dst_ip) + "</td>" +
              '<td style="font-size:11.5px;">' + asnTxt + "</td>" +
              '<td class="v6-mono" style="font-weight:600;">' + fmtN(x.flows) + "</td>" +
              '<td class="v6-mono">' + fmtN(x.unique_subs) + "</td>" +
              '<td class="v6-mono">' + fmtN(x.distinct_ports) + "</td>" +
              '<td style="text-align:right;"><button class="btn-table-action" onclick="window.__v6InspectDst(\'' + v6Esc(x.dst_ip) + '\')">Inspect &rarr;</button></td>' +
              "</tr>";
          }).join("")
        : '<tr><td colspan="7" style="text-align:center;color:var(--text-dim);">' + emptyMsg + '</td></tr>';
    }

    window.__sortV4Dst = function (col) {
      if (v4DstSort.col === col) {
        v4DstSort.dir = v4DstSort.dir === "desc" ? "asc" : "desc";
      } else {
        v4DstSort.col = col;
        v4DstSort.dir = (col === "dst_ip" || col === "asn") ? "asc" : "desc";
      }
      renderDstTable("v4s-dst-tbody", cachedV4Dsts, v4DstSort, "No IPv4 destination data in this window.", "v4dst-sort");
    };

    window.__sortV6Dst = function (col) {
      if (v6DstSort.col === col) {
        v6DstSort.dir = v6DstSort.dir === "desc" ? "asc" : "desc";
      } else {
        v6DstSort.col = col;
        v6DstSort.dir = (col === "dst_ip" || col === "asn") ? "asc" : "desc";
      }
      renderDstTable("v6s-dst-tbody", cachedV6Dsts, v6DstSort, "No destination data in this window.", "v6dst-sort");
    };

    function getGlobalWindowMinutes() {
      let win = 5;
      if (typeof activeTimeMode !== "undefined" && activeTimeMode === "relative" && typeof activeMinutes !== "undefined") {
        win = parseInt(activeMinutes, 10) || 5;
      } else if (typeof activeStartTime !== "undefined" && activeStartTime && typeof activeEndTime !== "undefined" && activeEndTime) {
        const diffMin = Math.round((new Date(activeEndTime.replace(" ", "T")) - new Date(activeStartTime.replace(" ", "T"))) / 60000);
        if (diffMin > 0) win = diffMin;
      }
      return Math.max(1, Math.min(1440, win));
    }

    async function loadV6Subs() {
      if (!hasToken()) return;
      const win = getGlobalWindowMinutes();
      const dstPfx = (document.getElementById("v6s-dst-pfx") || {}).value || "48";
      try {
        const r = await fetch("/api/v1/ipv6/subscribers?window_minutes=" + win + "&top_n=10&dst_prefix=" + dstPfx + "&dst_limit=" + v6DstLimit);
        const d = await r.json();
        if (!r.ok) return;
        setT("v6s-kpi-subs", fmtN(d.total_subscribers));
        setT("v6s-kpi-flows", fmtN(d.total_flows));
        setT("v6s-kpi-eps", "~" + fmtN(d.eps) + " eps");
        setT("v6s-kpi-heavy", fmtN(d.heavy_count));
        setT("v6s-kpi-scan", fmtN(d.scanners_count));
        const subsWinEl = document.getElementById("subs-window-text");
        const winLabel = (subsWinEl && subsWinEl.innerText) ? subsWinEl.innerText : (typeof activeRangeLabel !== "undefined" ? activeRangeLabel : ("Last " + win + " minutes"));
        setT("v6s-win-label", winLabel);

        const tbody = document.getElementById("v6s-tbody");
        if (!tbody) return;
        tbody.innerHTML = (d.subscribers || []).length
          ? d.subscribers.map(function (x, i) {
              const badge = x.tag === "Scanner"
                ? '<span class="badge-tag danger">Scanner</span>'
                : x.tag === "Heavy"
                  ? '<span class="badge-tag purple">Heavy</span>'
                  : '<span class="badge-tag green">Normal</span>';
              return "<tr>" +
                '<td style="color:var(--text-dim);">' + (i + 1) + "</td>" +
                '<td class="v6-mono" style="font-weight:600;">' + v6Esc(x.prefix) + "</td>" +
                '<td class="v6-mono">' + v6Esc(x.router_ip) + "</td>" +
                '<td class="v6-mono" style="font-weight:600;">' + fmtN(x.flows) + "</td>" +
                '<td class="v6-mono">' + fmtN(x.unique_targets) + "</td>" +
                '<td class="v6-mono">' + fmtN(x.distinct_ports) + "</td>" +
                "<td>" + badge + "</td>" +
                '<td style="text-align:right;"><button class="btn-table-action" onclick="window.__v6InspectPrefix(\'' + v6Esc(x.prefix) + '\')">Inspect &rarr;</button></td>' +
                "</tr>";
            }).join("")
          : '<tr><td colspan="8" style="text-align:center;color:var(--text-dim);">No active IPv6 subscribers in this window.</td></tr>';

        cachedV6Dsts = d.top_destinations || [];
        renderDstTable("v6s-dst-tbody", cachedV6Dsts, v6DstSort, "No destination data in this window.", "v6dst-sort");
      } catch (e) { console.error(e); }
    }
    window.__v6LoadSubs = loadV6Subs;

    function resetForensicTargetFilters() {
      ["filter-src-ip", "filter-src-port", "filter-nat-ip", "filter-nat-port", "filter-dst-ip", "filter-dst-port"].forEach(function (id) {
        const el = document.getElementById(id);
        if (el) el.value = "";
      });
      const rtr = document.getElementById("filter-router");
      if (rtr) rtr.value = "ALL";
      const proto = document.getElementById("filter-protocol");
      if (proto) proto.value = "ALL";
    }

    window.__v6InspectDst = function (dst) {
      if (typeof window.switchView === "function") window.switchView("export");
      if (typeof applyExportPreset === "function") applyExportPreset("15m");
      resetForensicTargetFilters();
      const el = document.getElementById("filter-dst-ip");
      if (el) { el.value = dst; el.dispatchEvent(new Event("input")); }
      if (typeof window.previewLogs === "function") window.previewLogs(false);
    };

    async function loadV4TopDsts() {
      if (!hasToken()) return;
      const pfx = (document.getElementById("v4s-dst-pfx") || {}).value || "24";
      const body = document.getElementById("v4s-dst-tbody");
      if (!body) return;
      try {
        const r = await fetch("/api/v1/ipv6/v4-top-destinations?window_minutes=" + getGlobalWindowMinutes() + "&dst_prefix=" + pfx + "&dst_limit=" + v4DstLimit);
        const d = await r.json();
        if (!r.ok) return;
        cachedV4Dsts = d.top_destinations || [];
        renderDstTable("v4s-dst-tbody", cachedV4Dsts, v4DstSort, "No IPv4 destination data in this window.", "v4dst-sort");
      } catch (e) { console.error(e); }
    }
    window.__v4LoadTopDsts = loadV4TopDsts;

    window.__toggleV6DstLimit = function () {
      v6DstLimit = v6DstLimit === 10 ? 100 : 10;
      setT("v6s-dst-title", "Top " + v6DstLimit + " IPv6 Destinations");
      setT("v6s-dst-more-btn", v6DstLimit === 10 ? "More (Top 100) →" : "Show Top 10");
      loadV6Subs();
    };

    window.__toggleV4DstLimit = function () {
      v4DstLimit = v4DstLimit === 10 ? 100 : 10;
      setT("v4s-dst-title", "Top " + v4DstLimit + " IPv4 Destinations");
      setT("v4s-dst-more-btn", v4DstLimit === 10 ? "More (Top 100) →" : "Show Top 10");
      loadV4TopDsts();
    };

    window.__v6InspectPrefix = function (prefix) {
      if (typeof window.switchView === "function") window.switchView("export");
      if (typeof applyExportPreset === "function") applyExportPreset("15m");
      resetForensicTargetFilters();
      const src = document.getElementById("filter-src-ip");
      if (src) {
        src.value = prefix;
        src.dispatchEvent(new Event("input"));
      }
      if (typeof window.previewLogs === "function") window.previewLogs(false);
    };

    function switchSubsStack(stack) {
      const btnV4 = document.getElementById("btn-ss-v4");
      const btnV6 = document.getElementById("btn-ss-v6");
      const v4Wrap = document.getElementById("v4-subs-native");
      const v6Wrap = document.getElementById("v6-subs-pane");
      const toggleWrap = document.getElementById("v6-subs-toggle-wrap");
      const v4Actions = v4Wrap ? v4Wrap.querySelector(".health-control-bar .health-actions") : null;
      const v6Actions = v6Wrap ? v6Wrap.querySelector(".health-control-bar .health-actions") : null;

      if (stack === "v6") {
        if (btnV6) btnV6.classList.add("active");
        if (btnV4) btnV4.classList.remove("active");
        if (v4Wrap) v4Wrap.style.display = "none";
        if (v6Wrap) v6Wrap.style.display = "block";
        if (toggleWrap && v6Actions && toggleWrap.parentNode !== v6Actions) {
          v6Actions.insertBefore(toggleWrap, v6Actions.firstChild);
        }
        loadV6Subs();
      } else {
        if (btnV4) btnV4.classList.add("active");
        if (btnV6) btnV6.classList.remove("active");
        if (v4Wrap) v4Wrap.style.display = "";
        if (v6Wrap) v6Wrap.style.display = "none";
        if (toggleWrap && v4Actions && toggleWrap.parentNode !== v4Actions) {
          v4Actions.insertBefore(toggleWrap, v4Actions.firstChild);
        }
        loadV4TopDsts();
      }
    }

    function toggleV4SubsLimit() {
      window.__v4SubsShowAll = !window.__v4SubsShowAll;
      if (typeof filterSubscribersTable === "function") filterSubscribersTable();
    }

    function isExporterIPv6() {
      const natIp = ((document.getElementById("filter-nat-ip") || {}).value || "");
      const srcIp = ((document.getElementById("filter-src-ip") || {}).value || "");
      const dstIp = ((document.getElementById("filter-dst-ip") || {}).value || "");
      return natIp.includes(":") || srcIp.includes(":") || dstIp.includes(":");
    }

    function buildExporterV6Params(includeLimit) {
      const p = new URLSearchParams();
      const natIp = ((document.getElementById("filter-nat-ip") || {}).value || "").trim();
      const srcIp = ((document.getElementById("filter-src-ip") || {}).value || "").trim();
      const dstIp = ((document.getElementById("filter-dst-ip") || {}).value || "").trim();
      const rtr = ((document.getElementById("filter-router") || {}).value || "").trim();
      const proto = ((document.getElementById("filter-protocol") || {}).value || "").trim();
      const sPort = ((document.getElementById("filter-src-port") || {}).value || "").trim();
      const dPort = ((document.getElementById("filter-dst-port") || {}).value || "").trim();
      const st = ((document.getElementById("filter-start-time") || {}).value || "").trim();
      const en = ((document.getElementById("filter-end-time") || {}).value || "").trim();
      const lim = ((document.getElementById("filter-limit") || {}).value || "100").trim();

      const effectiveSrc = srcIp.includes(":") ? srcIp : (natIp.includes(":") ? natIp : "");
      if (effectiveSrc) p.set("src_ip", effectiveSrc);
      if (dstIp && dstIp.includes(":")) p.set("dst_ip", dstIp);
      if (rtr && rtr !== "ALL" && rtr.includes(".")) p.set("router_ip", rtr);
      if (proto && proto !== "ALL") p.set("protocol", proto);
      if (sPort) p.set("src_port", sPort);
      if (dPort) p.set("dst_port", dPort);
      if (st) { p.set("from_ts", st); p.set("window_minutes", "0"); }
      if (en) p.set("to_ts", en);
      if (!st && !en) p.set("window_minutes", "1440");
      if (includeLimit) p.set("limit", Math.min(1000, Math.max(1, parseInt(lim, 10) || 100)));
      return p;
    }

    async function previewIPv6Logs() {
      const tbody = document.getElementById("tbody-export-preview");
      const stEl = document.getElementById("export-action-status");
      const t0 = performance.now();
      if (stEl) stEl.textContent = "Querying IPv6 connections_v6…";
      try {
        const r = await fetch("/api/v1/ipv6/logs?" + buildExporterV6Params(true).toString());
        const d = await r.json();
        const ms = Math.round(performance.now() - t0);
        setT("export-latency-badge", ms + " ms");
        if (!r.ok) {
          if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--danger);padding:18px;">' + v6Esc(d.detail || "IPv6 query failed") + "</td></tr>";
          if (stEl) stEl.textContent = "IPv6 query error";
          return;
        }
        setT("export-total-badge", fmtN(d.total || 0));
        if (stEl) stEl.innerHTML = '<span style="color:#7c3aed;font-weight:600;">IPv6 preview loaded (' + fmtN((d.rows || []).length) + " of " + fmtN(d.total || 0) + " rows)</span>";
        if (tbody) {
          tbody.innerHTML = (d.rows || []).length
            ? d.rows.map(function (x) {
                const srcFmt = "[" + x.src_ip + "]:" + x.src_port;
                const dstFmt = "[" + x.dst_ip + "]:" + x.dst_port;
                return "<tr>" +
                  '<td class="v6-mono">' + v6Esc(x.timestamp) + "</td>" +
                  '<td class="v6-mono">' + v6Esc(x.router_ip) + "</td>" +
                  '<td><span class="badge-tag cyan">' + v6Esc(x.protocol) + "</span></td>" +
                  '<td class="v6-mono">' + v6Esc(srcFmt) + "</td>" +
                  '<td class="v6-mono" style="color:var(--text-dim);">—</td>' +
                  '<td class="v6-mono" style="color:var(--text-dim);">Direct (No NAT)</td>' +
                  '<td class="v6-mono">' + v6Esc(dstFmt) + "</td>" +
                  "</tr>";
              }).join("")
            : '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:18px;">No matching IPv6 records found.</td></tr>';
        }
      } catch (e) {
        if (stEl) stEl.textContent = "IPv6 query failed: " + e.message;
      }
    }

    async function downloadIPv6Logs() {
      const stEl = document.getElementById("export-action-status");
      if (stEl) stEl.textContent = "Preparing IPv6 CSV export…";
      const p = buildExporterV6Params(false);
      p.set("limit", "50000");
      const r = await fetch("/api/v1/ipv6/export?" + p.toString());
      if (!r.ok) { if (stEl) stEl.textContent = "IPv6 CSV export failed"; return; }
      const blob = await r.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "ipv6_forensic_export.csv";
      a.click();
      URL.revokeObjectURL(a.href);
      if (stEl) stEl.innerHTML = '<span style="color:var(--success);font-weight:600;">IPv6 CSV downloaded</span>';
    }

    document.addEventListener("DOMContentLoaded", function () {
      ["filter-nat-ip", "filter-src-ip", "filter-dst-ip"].forEach(function (id) {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener("input", function () {
          const stEl = document.getElementById("export-action-status");
          if (!stEl) return;
          if (isExporterIPv6()) {
            stEl.innerHTML = '<span style="color:#7c3aed;font-weight:600;">IPv6 detected — will query nat_logs.connections_v6</span>';
          } else {
            stEl.textContent = "Ready to extract forensic records";
          }
        });
      });
    });


// =========================================================================
// GRANULAR SERVICES & PIPELINE CONFIGURATION (ADMIN ONLY)
// =========================================================================
function openServicesConfig() {
  switchView("system");
  switchSystemSubTab("services");
}

function _svcAuthHeaders(jsonContent = false) {
  const token = authToken || localStorage.getItem("nat_ai_token");
  const h = { "Authorization": `Bearer ${token}` };
  if (jsonContent) h["Content-Type"] = "application/json";
  return h;
}

function _fmtBytesShort(b) {
  const n = Number(b || 0);
  if (n >= 1024 ** 3) return (n / (1024 ** 3)).toFixed(2) + " GB";
  if (n >= 1024 ** 2) return (n / (1024 ** 2)).toFixed(1) + " MB";
  if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
  return n + " B";
}

function _showSvcMsg(elId, text, isErr = false) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.style.display = "block";
  el.style.color = isErr ? "var(--red, #ef4444)" : "var(--green, #22c55e)";
  el.textContent = text;
}

window.selectedServiceUnit = window.selectedServiceUnit || null;

function selectServicePanel(unit) {
  window.selectedServiceUnit = unit;
  const ph = document.getElementById("svc-settings-placeholder");
  if (ph) ph.style.display = unit ? "none" : "block";
  document.querySelectorAll(".svc-detail-panel").forEach(el => { el.style.display = "none"; });
  document.querySelectorAll("#tbody-services-units tr").forEach(tr => {
    tr.style.background = (tr.dataset.unit === unit) ? "rgba(6, 182, 212, 0.08)" : "";
  });
  if (!unit) return;
  const panel = document.getElementById(`svc-panel-${unit}`);
  if (panel) panel.style.display = "block";
  if (unit === "vector") loadVectorConfig();
  else if (unit === "clickhouse-server") { loadClickhouseConfig(); loadClickhouseQueries(); }
  else if (unit === "nat-ai-agent") loadApplianceThresholds();
}

async function loadServicesDashboard() {
  await loadServiceUnits();
  if (window.selectedServiceUnit) {
    selectServicePanel(window.selectedServiceUnit);
  }
}

async function loadServiceUnits() {
  const tbody = document.getElementById("tbody-services-units");
  if (!tbody) return;
  try {
    const res = await fetch("/api/v1/services/status", { headers: _svcAuthHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed to load units");
    tbody.innerHTML = (data.units || []).map(u => {
      const ok = u.active_state === "active";
      const badge = `<span class="badge-tag ${ok ? "green" : "red"}">${u.active_state} (${u.sub_state})</span>`;
      const mem = u.memory_mb !== null ? `${u.memory_mb} MB` : "--";
      const isSel = window.selectedServiceUnit === u.unit;
      const sinceParts = (u.active_since || "").trim().split(/\s+/);
      const sinceHtml = sinceParts.length >= 3
        ? `<div>${sinceParts[0]} ${sinceParts[1]}</div><div style="font-size:10.5px; color:var(--text-dim);">${sinceParts.slice(2).join(" ")}</div>`
        : (u.active_since || "--");
      return `<tr data-unit="${u.unit}" onclick="selectServicePanel('${u.unit}')" style="cursor:pointer;${isSel ? " background:rgba(6,182,212,0.08);" : ""}">
        <td style="white-space:normal; word-break:break-word;"><strong>${u.unit}.service</strong><div style="font-size:10.5px; color:var(--text-dim);">${u.description || ""}</div></td>
        <td style="white-space:nowrap;">${badge}</td>
        <td style="text-align:right; font-variant-numeric:tabular-nums;">${u.pid || "--"}</td>
        <td style="text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap;">${mem}</td>
        <td style="text-align:center; font-variant-numeric:tabular-nums;">${u.restarts}</td>
        <td style="font-size:11px; white-space:normal; line-height:1.35;">${sinceHtml}</td>
        <td style="text-align:right; white-space:nowrap;">
          <div style="display:flex; justify-content:flex-end; align-items:center; gap:6px; flex-wrap:nowrap;">
            <button class="btn-refresh" style="font-size:10.5px; padding:3px 8px; width:auto;" onclick="event.stopPropagation(); viewServiceLogs('${u.unit}')">Logs</button>
            <button class="btn-refresh" style="font-size:10.5px; padding:3px 8px; width:auto;" onclick="event.stopPropagation(); controlServiceUnit('${u.unit}','reload')">Reload</button>
            <button class="btn-refresh" style="font-size:10.5px; padding:3px 8px; width:auto; border-color:var(--gold,#f59e0b);" onclick="event.stopPropagation(); controlServiceUnit('${u.unit}','restart')">Restart</button>
          </div>
        </td>
      </tr>`;
    }).join("");
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:#ef4444; text-align:center;">${e.message}</td></tr>`;
  }
}

async function controlServiceUnit(unit, action) {
  if (!confirm(`Execute 'systemctl ${action} ${unit}.service'?`)) return;
  try {
    const res = await fetch(`/api/v1/services/${unit}/action`, {
      method: "POST",
      headers: _svcAuthHeaders(true),
      body: JSON.stringify({ action }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Action failed");
    alert(data.message || "Done");
    setTimeout(loadServiceUnits, 1500);
  } catch (e) {
    alert("Error: " + e.message);
  }
}

async function viewServiceLogs(unit) {
  const modal = document.getElementById("modal-service-logs");
  const title = document.getElementById("svc-logs-title");
  const pre = document.getElementById("svc-logs-pre");
  if (!modal || !pre) return;
  title.textContent = `Journald Logs: ${unit}.service (last 120 lines)`;
  pre.textContent = "Loading logs...";
  modal.style.display = "flex";
  try {
    const res = await fetch(`/api/v1/services/${unit}/logs?lines=120`, { headers: _svcAuthHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed to load logs");
    pre.textContent = data.logs || "(empty)";
    pre.scrollTop = pre.scrollHeight;
  } catch (e) {
    pre.textContent = "Error: " + e.message;
  }
}

function closeServiceLogsModal() {
  const modal = document.getElementById("modal-service-logs");
  if (modal) modal.style.display = "none";
}

async function loadVectorConfig() {
  try {
    const [res, bRes] = await Promise.all([
      fetch("/api/v1/services/vector/config", { headers: _svcAuthHeaders() }),
      fetch("/api/v1/services/vector/backups", { headers: _svcAuthHeaders() }),
    ]);
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed");
    const v = data.vector;
    const s4 = v.sinks.clickhouse_v4_out || {};
    const s6 = v.sinks.clickhouse_v6_out || {};
    const src = v.sources || {};
    document.getElementById("vec-v4-batch-events").value = s4.batch_max_events || 50000;
    document.getElementById("vec-v4-batch-timeout").value = s4.batch_timeout_secs || 2;
    document.getElementById("vec-v4-buf-type").value = s4.buffer_type || "disk";
    document.getElementById("vec-v4-buf-mb").value = s4.buffer_max_size_mb || 5120;
    document.getElementById("vec-v6-batch-events").value = s6.batch_max_events || 50000;
    document.getElementById("vec-v6-batch-timeout").value = s6.batch_timeout_secs || 2;
    document.getElementById("vec-v6-buf-type").value = s6.buffer_type || "disk";
    document.getElementById("vec-v6-buf-mb").value = s6.buffer_max_size_mb || 5120;
    document.getElementById("vec-compression").value = s4.compression || "none";
    document.getElementById("vec-concurrency").value = s4.request_concurrency || 1;
    document.getElementById("vec-v4-src-path").value = src.v4_include || "";
    document.getElementById("vec-v4-read-from").value = src.v4_read_from || "end";
    document.getElementById("vec-v6-src-path").value = src.v6_include || "";
    document.getElementById("vec-v6-read-from").value = src.v6_read_from || "end";
    document.getElementById("vec-v4-cidrs").value = (v.filters.v4_private_cidrs || []).join(", ");
    document.getElementById("vec-v6-cidrs").value = (v.filters.v6_noise_cidrs || []).join(", ");
    const badge = document.getElementById("vec-api-badge");
    if (badge) {
      const ok = !!v.api_health;
      badge.textContent = ok ? "Vector API (gRPC): ONLINE" : "Vector API (gRPC): OFFLINE";
      badge.className = `badge-tag ${ok ? "green" : "red"}`;
    }
    const sel = document.getElementById("vec-backup-select");
    if (sel && bRes.ok) {
      const bData = await bRes.json();
      const baks = bData.backups || [];
      sel.innerHTML = baks.length
        ? baks.map(b => `<option value="${b.name}">${b.name} (${b.mtime})</option>`).join("")
        : '<option value="">No backups available</option>';
    }
  } catch (e) {
    _showSvcMsg("vec-status-msg", e.message, true);
  }
}

async function saveVectorConfig(dryRun) {
  const comp = document.getElementById("vec-compression").value;
  const conc = Number(document.getElementById("vec-concurrency").value || 1);
  const payload = {
    dry_run: dryRun,
    sources: {
      v4_include: document.getElementById("vec-v4-src-path").value.trim(),
      v4_read_from: document.getElementById("vec-v4-read-from").value,
      v6_include: document.getElementById("vec-v6-src-path").value.trim(),
      v6_read_from: document.getElementById("vec-v6-read-from").value,
    },
    sinks: {
      clickhouse_v4_out: {
        batch_max_events: Number(document.getElementById("vec-v4-batch-events").value),
        batch_timeout_secs: Number(document.getElementById("vec-v4-batch-timeout").value),
        buffer_type: document.getElementById("vec-v4-buf-type").value,
        buffer_max_size_mb: Number(document.getElementById("vec-v4-buf-mb").value),
        compression: comp,
        request_concurrency: conc,
      },
      clickhouse_v6_out: {
        batch_max_events: Number(document.getElementById("vec-v6-batch-events").value),
        batch_timeout_secs: Number(document.getElementById("vec-v6-batch-timeout").value),
        buffer_type: document.getElementById("vec-v6-buf-type").value,
        buffer_max_size_mb: Number(document.getElementById("vec-v6-buf-mb").value),
        compression: comp,
        request_concurrency: conc,
      },
    },
    filters: {
      v4_private_cidrs: document.getElementById("vec-v4-cidrs").value.split(",").map(s => s.trim()).filter(Boolean),
      v6_noise_cidrs: document.getElementById("vec-v6-cidrs").value.split(",").map(s => s.trim()).filter(Boolean),
    },
  };
  try {
    const res = await fetch("/api/v1/services/vector/config", {
      method: "POST",
      headers: _svcAuthHeaders(true),
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Vector update failed");
    _showSvcMsg("vec-status-msg", dryRun ? "Validation passed! Config is valid." : (data.message || "Applied & reloaded."), false);
    if (!dryRun) {
      loadVectorConfig();
      loadServiceUnits();
    }
  } catch (e) {
    _showSvcMsg("vec-status-msg", e.message, true);
  }
}

async function rollbackVectorConfig() {
  const sel = document.getElementById("vec-backup-select");
  const bak = sel ? sel.value : "";
  if (!bak) { alert("No backup selected."); return; }
  if (!confirm(`Roll back /etc/vector/vector.yaml to ${bak} and reload Vector?`)) return;
  try {
    const res = await fetch("/api/v1/services/vector/rollback", {
      method: "POST",
      headers: _svcAuthHeaders(true),
      body: JSON.stringify({ backup_name: bak }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Rollback failed");
    _showSvcMsg("vec-status-msg", data.message, false);
    loadVectorConfig();
    loadServiceUnits();
  } catch (e) {
    _showSvcMsg("vec-status-msg", e.message, true);
  }
}

async function loadClickhouseConfig() {
  try {
    const res = await fetch("/api/v1/services/clickhouse/config", { headers: _svcAuthHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed");
    const ch = data.clickhouse;
    document.getElementById("ch-max-mem-gb").value = ch.profile.max_memory_usage_gb;
    document.getElementById("ch-max-exec-sec").value = ch.profile.max_execution_time;
    document.getElementById("ch-max-threads").value = ch.profile.max_threads;
    document.getElementById("ch-max-concurrent").value = ch.profile.max_concurrent_queries || 100;
    document.getElementById("ch-bg-pool").value = ch.profile.background_pool_size || 16;
    const tbody = document.getElementById("tbody-ch-tables");
    tbody.innerHTML = (ch.tables || []).map(t => `<tr>
      <td><strong>${t.table}</strong></td>
      <td>${Number(t.total_rows || 0).toLocaleString()}</td>
      <td>${_fmtBytesShort(t.compressed_bytes)}</td>
      <td>${t.active_parts} (${t.partitions}p)</td>
      <td style="font-size:10.5px;">${t.ttl || "None"}</td>
      <td style="text-align:right; white-space:nowrap;">
        <button class="btn-refresh" style="font-size:10.5px; padding:2px 6px;" onclick="viewClickhousePartitions('${t.table}')">Partitions</button>
        <button class="btn-refresh" style="font-size:10.5px; padding:2px 6px;" onclick="optimizeClickhouseTable('${t.table}')">Optimize</button>
      </td>
    </tr>`).join("") || '<tr><td colspan="6" style="text-align:center;">No active tables</td></tr>';
  } catch (e) {
    _showSvcMsg("ch-status-msg", e.message, true);
  }
}

async function viewClickhousePartitions(table) {
  const box = document.getElementById("ch-partitions-box");
  const title = document.getElementById("ch-partitions-title");
  const tbody = document.getElementById("tbody-ch-partitions");
  if (!box || !tbody) return;
  title.textContent = `Partitions: ${table}`;
  tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">Loading...</td></tr>';
  box.style.display = "block";
  try {
    const res = await fetch(`/api/v1/services/clickhouse/partitions?table=${encodeURIComponent(table)}`, { headers: _svcAuthHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed");
    const rows = data.partitions || [];
    tbody.innerHTML = rows.length ? rows.map(p => `<tr>
      <td><strong>${p.partition}</strong></td>
      <td>${Number(p.rows || 0).toLocaleString()}</td>
      <td>${_fmtBytesShort(p.compressed_bytes)}</td>
      <td>${p.parts}</td>
      <td style="text-align:right;"><button class="btn-refresh" style="font-size:10.5px; color:#ef4444;" onclick="dropClickhousePartition('${table}','${p.partition}')">Drop</button></td>
    </tr>`).join("") : '<tr><td colspan="5" style="text-align:center;">No partitions found</td></tr>';
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:#ef4444;">${e.message}</td></tr>`;
  }
}

async function dropClickhousePartition(table, partition) {
  if (!confirm(`PERMANENTLY DROP partition '${partition}' from '${table}'? This cannot be undone.`)) return;
  try {
    const res = await fetch("/api/v1/services/clickhouse/partitions/drop", {
      method: "POST",
      headers: _svcAuthHeaders(true),
      body: JSON.stringify({ table, partition }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Drop failed");
    _showSvcMsg("ch-status-msg", data.message, false);
    viewClickhousePartitions(table);
    loadClickhouseConfig();
  } catch (e) {
    alert(e.message);
  }
}

async function optimizeClickhouseTable(table) {
  if (!confirm(`Run OPTIMIZE TABLE on '${table}'?`)) return;
  try {
    const res = await fetch("/api/v1/services/clickhouse/optimize", {
      method: "POST",
      headers: _svcAuthHeaders(true),
      body: JSON.stringify({ table }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Optimize failed");
    _showSvcMsg("ch-status-msg", data.message, false);
    loadClickhouseConfig();
  } catch (e) {
    alert(e.message);
  }
}

async function saveClickhouseConfig() {
  const payload = {
    max_memory_usage_gb: Number(document.getElementById("ch-max-mem-gb").value),
    max_execution_time: Number(document.getElementById("ch-max-exec-sec").value),
    max_threads: Number(document.getElementById("ch-max-threads").value),
    max_concurrent_queries: Number(document.getElementById("ch-max-concurrent").value),
    background_pool_size: Number(document.getElementById("ch-bg-pool").value),
  };
  const v4Ttl = document.getElementById("ch-ttl-v4").value;
  const v6Ttl = document.getElementById("ch-ttl-v6").value;
  if (v4Ttl) payload.ttl_v4_days = Number(v4Ttl);
  if (v6Ttl) payload.ttl_v6_days = Number(v6Ttl);
  try {
    const res = await fetch("/api/v1/services/clickhouse/config", {
      method: "POST",
      headers: _svcAuthHeaders(true),
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "ClickHouse update failed");
    _showSvcMsg("ch-status-msg", (data.messages || []).join(" "), false);
    loadClickhouseConfig();
  } catch (e) {
    _showSvcMsg("ch-status-msg", e.message, true);
  }
}

async function rollbackClickhouseConfig() {
  if (!confirm("Roll back ClickHouse limits to the previous backup and reload?")) return;
  try {
    const res = await fetch("/api/v1/services/clickhouse/rollback", {
      method: "POST",
      headers: _svcAuthHeaders(true),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Rollback failed");
    _showSvcMsg("ch-status-msg", data.message, false);
    loadClickhouseConfig();
  } catch (e) {
    _showSvcMsg("ch-status-msg", e.message, true);
  }
}

async function loadClickhouseQueries() {
  const tbody = document.getElementById("tbody-ch-queries");
  if (!tbody) return;
  try {
    const res = await fetch("/api/v1/services/clickhouse/queries", { headers: _svcAuthHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed");
    const rows = data.queries || [];
    tbody.innerHTML = rows.length ? rows.map(q => `<tr>
      <td style="font-family:monospace; font-size:10.5px;">${q.query_id}</td>
      <td>${q.user}</td>
      <td>${Number(q.elapsed || 0).toFixed(2)}s</td>
      <td>${Number(q.read_rows || 0).toLocaleString()}</td>
      <td style="font-family:monospace; font-size:10.5px; max-width:340px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${q.query_preview || ""}</td>
      <td style="text-align:right;"><button class="btn-refresh" style="font-size:10.5px; color:#ef4444;" onclick="killClickhouseQuery('${q.query_id}')">Kill</button></td>
    </tr>`).join("") : '<tr><td colspan="6" style="text-align:center; color:var(--text-dim);">No active queries running</td></tr>';
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="6" style="color:#ef4444;">${e.message}</td></tr>`;
  }
}

async function killClickhouseQuery(queryId) {
  if (!confirm(`Kill ClickHouse query ${queryId}?`)) return;
  try {
    const res = await fetch("/api/v1/services/clickhouse/kill-query", {
      method: "POST",
      headers: _svcAuthHeaders(true),
      body: JSON.stringify({ query_id: queryId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed");
    loadClickhouseQueries();
  } catch (e) {
    alert(e.message);
  }
}

async function loadNfacctdConfig() {}
async function saveNfacctdConfig() {}

async function loadApplianceThresholds() {
  try {
    const res = await fetch("/api/v1/vault/config", { headers: _svcAuthHeaders() });
    const data = await res.json();
    if (!res.ok) return;
    const c = data.config || {};
    document.getElementById("cfg-isp-name").value = c.ISP_NAME || "Enterprise ISP";
    document.getElementById("cfg-public-pools").value = c.ISP_PUBLIC_POOLS || "";
    document.getElementById("cfg-cgnat-pools").value = c.CGNAT_POOLS || "";
    document.getElementById("cfg-scan-interval").value = c.SCAN_INTERVAL_SECONDS || "300";
    document.getElementById("cfg-port-exhaust").value = c.PORT_EXHAUSTION_THRESHOLD || "45000";
    document.getElementById("cfg-priv-flow").value = c.PRIVATE_IP_FLOW_THRESHOLD || "2500";
    document.getElementById("cfg-priv-target").value = c.PRIVATE_IP_TARGET_THRESHOLD || "400";
    document.getElementById("cfg-timezone").value = c.SERVER_TIMEZONE || "Asia/Kathmandu";
    document.getElementById("cfg-ai-fallback").value = String(c.AI_OFFLINE_FALLBACK_ENABLED || "false").toLowerCase();
    document.getElementById("cfg-ch-host").value = c.CLICKHOUSE_HOST || "127.0.0.1";
    document.getElementById("cfg-ch-port").value = c.CLICKHOUSE_PORT || "8123";
    document.getElementById("cfg-ch-db").value = c.CLICKHOUSE_DB || "nat_logs";
    document.getElementById("cfg-ch-user").value = c.CLICKHOUSE_USER || "default";
    document.getElementById("cfg-ch-pass").value = "";
    document.getElementById("cfg-api-host").value = c.API_HOST || "0.0.0.0";
    document.getElementById("cfg-api-port").value = c.API_PORT || "8088";
  } catch (e) {}
}

async function saveApplianceThresholds() {
  const settings = {
    ISP_NAME: document.getElementById("cfg-isp-name").value.trim(),
    ISP_PUBLIC_POOLS: document.getElementById("cfg-public-pools").value.trim(),
    CGNAT_POOLS: document.getElementById("cfg-cgnat-pools").value.trim(),
    SCAN_INTERVAL_SECONDS: document.getElementById("cfg-scan-interval").value,
    PORT_EXHAUSTION_THRESHOLD: document.getElementById("cfg-port-exhaust").value,
    PRIVATE_IP_FLOW_THRESHOLD: document.getElementById("cfg-priv-flow").value,
    PRIVATE_IP_TARGET_THRESHOLD: document.getElementById("cfg-priv-target").value,
    SERVER_TIMEZONE: document.getElementById("cfg-timezone").value.trim(),
    AI_OFFLINE_FALLBACK_ENABLED: document.getElementById("cfg-ai-fallback").value,
    CLICKHOUSE_HOST: document.getElementById("cfg-ch-host").value.trim(),
    CLICKHOUSE_PORT: document.getElementById("cfg-ch-port").value,
    CLICKHOUSE_DB: document.getElementById("cfg-ch-db").value.trim(),
    CLICKHOUSE_USER: document.getElementById("cfg-ch-user").value.trim(),
    API_HOST: document.getElementById("cfg-api-host").value.trim(),
    API_PORT: document.getElementById("cfg-api-port").value,
  };
  const chPass = document.getElementById("cfg-ch-pass").value;
  if (chPass) settings.CLICKHOUSE_PASSWORD = chPass;
  try {
    await fetch("/api/v1/services/vault/snapshot", { method: "POST", headers: _svcAuthHeaders() });
    const res = await fetch("/api/v1/vault/bulk-update", {
      method: "POST",
      headers: _svcAuthHeaders(true),
      body: JSON.stringify({ settings }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed");
    _showSvcMsg("cfg-status-msg", data.message || "Saved to vault (snapshot created for rollback).", false);
  } catch (e) {
    _showSvcMsg("cfg-status-msg", e.message, true);
  }
}

async function rollbackVaultSettings() {
  if (!confirm("Roll back appliance vault settings to the previous snapshot?")) return;
  try {
    const res = await fetch("/api/v1/services/vault/rollback", {
      method: "POST",
      headers: _svcAuthHeaders(true),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Rollback failed");
    _showSvcMsg("cfg-status-msg", data.message, false);
    loadApplianceThresholds();
  } catch (e) {
    _showSvcMsg("cfg-status-msg", e.message, true);
  }
}

function openAddUserModal() {
  const st = document.getElementById("create-user-status");
  if (st) st.style.display = "none";
  const m = document.getElementById("modal-add-user");
  if (m) m.style.display = "flex";
}
function closeAddUserModal() {
  const m = document.getElementById("modal-add-user");
  if (m) m.style.display = "none";
}

function openAddAIKeyModal() {
  const st = document.getElementById("add-key-status");
  if (st) st.style.display = "none";
  const m = document.getElementById("modal-add-aikey");
  if (m) m.style.display = "flex";
}
function closeAddAIKeyModal() {
  const m = document.getElementById("modal-add-aikey");
  if (m) m.style.display = "none";
}

function openAddRouterModal() {
  const title = document.getElementById("router-form-title");
  if (title) title.innerText = "\u2795 Add Router to Fleet";
  const btnText = document.getElementById("btn-save-router-text");
  if (btnText) btnText.innerText = "\u2795 Save Router to Fleet";
  if (document.getElementById("input-router-name")) document.getElementById("input-router-name").value = "";
  if (document.getElementById("input-router-ip")) document.getElementById("input-router-ip").value = "";
  if (document.getElementById("input-router-port")) document.getElementById("input-router-port").value = "22";
  if (document.getElementById("input-router-user")) document.getElementById("input-router-user").value = "natlog";
  if (document.getElementById("input-router-pass")) document.getElementById("input-router-pass").value = "";
  if (document.getElementById("input-router-list")) document.getElementById("input-router-list").value = "scanner";
  if (document.getElementById("input-router-sync")) document.getElementById("input-router-sync").checked = true;
  const st = document.getElementById("router-add-status");
  if (st) st.style.display = "none";
  const m = document.getElementById("modal-add-router");
  if (m) m.style.display = "flex";
}
function closeAddRouterModal() {
  const m = document.getElementById("modal-add-router");
  if (m) m.style.display = "none";
}
