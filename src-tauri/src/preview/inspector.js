(() => {
  if (window.top !== window.self) return;
  if (window.__pulsePreviewInitialized) return;
  window.__pulsePreviewInitialized = true;

  const NONCE = "__PULSE_NONCE__";
  const STYLE_KEYS = [
    "display",
    "position",
    "width",
    "height",
    "padding",
    "margin",
    "gap",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "color",
    "backgroundColor",
    "border",
    "borderRadius",
    "zIndex",
  ];

  const post = (type, payload) => {
    const packet = JSON.stringify({ __pulseNonce: NONCE, type, payload });
    try {
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
        window.chrome.webview.postMessage(packet);
        return;
      }
      if (
        window.webkit &&
        window.webkit.messageHandlers &&
        window.webkit.messageHandlers.__pulsePreview &&
        typeof window.webkit.messageHandlers.__pulsePreview.postMessage === "function"
      ) {
        window.webkit.messageHandlers.__pulsePreview.postMessage(packet);
        return;
      }
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ __pulsePreview: true, type, payload }, "*");
      }
    } catch {
      // Ignore bridge delivery failures cleanly inside target pages.
    }
  };

  let inspectEnabled = false;
  let hostEl = null;
  let boxEl = null;
  let badgeEl = null;
  let currentTarget = null;

  const ensureOverlay = () => {
    if (hostEl && document.documentElement.contains(hostEl)) return;
    hostEl = document.createElement("div");
    hostEl.setAttribute("data-pulse-preview-overlay", "true");
    hostEl.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;pointer-events:none;margin:0;padding:0;border:0;";
    const shadow = hostEl.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      .box {
        position: fixed;
        display: none;
        box-sizing: border-box;
        border: 2px solid #10b981;
        background: rgba(16, 185, 129, 0.12);
        border-radius: 3px;
        pointer-events: none;
        transition: all 40ms ease-out;
      }
      .badge {
        position: fixed;
        display: none;
        max-width: 360px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 3px 7px;
        border-radius: 5px;
        background: #09090b;
        color: #f4f4f5;
        border: 1px solid rgba(16, 185, 129, 0.65);
        font: 600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
        pointer-events: none;
      }
    `;
    boxEl = document.createElement("div");
    boxEl.className = "box";
    badgeEl = document.createElement("div");
    badgeEl.className = "badge";
    shadow.append(style, boxEl, badgeEl);
    (document.documentElement || document.body).appendChild(hostEl);
  };

  const hideOverlay = () => {
    currentTarget = null;
    if (boxEl) boxEl.style.display = "none";
    if (badgeEl) badgeEl.style.display = "none";
  };

  const escapeIdent = (value) => {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
      return CSS.escape(value);
    }
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  };

  const uniqueSelector = (el) => {
    if (!(el instanceof Element)) return "";
    if (el.id) {
      const idSel = "#" + escapeIdent(el.id);
      try {
        if (document.querySelectorAll(idSel).length === 1) return idSel;
      } catch {
        // Ignore invalid query selector edge cases.
      }
    }
    const testId = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
    if (testId) {
      const attrSel = `[data-testid="${String(testId).replace(/"/g, '\\"')}"]`;
      try {
        if (document.querySelectorAll(attrSel).length === 1) return attrSel;
      } catch {
        // Fallback below.
      }
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === Node.ELEMENT_NODE && parts.length < 5) {
      let part = node.tagName.toLowerCase();
      if (node.id) {
        parts.unshift("#" + escapeIdent(node.id));
        break;
      }
      const classes = Array.from(node.classList || [])
        .filter((cls) => cls && !cls.startsWith("__") && cls.length <= 40)
        .slice(0, 2);
      if (classes.length > 0) {
        part += "." + classes.map(escapeIdent).join(".");
      }
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(
          (child) => child.tagName === node.tagName
        );
        if (siblings.length > 1) {
          part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  };

  const componentHint = (el) => {
    try {
      const keys = Object.keys(el);
      const reactKey = keys.find(
        (key) => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")
      );
      if (reactKey) {
        let fiber = el[reactKey];
        for (let depth = 0; fiber && depth < 12; depth++) {
          const type = fiber.type;
          if (typeof type === "function" || (type && typeof type === "object")) {
            const name = type.displayName || type.name;
            if (name && /^[A-Z]/.test(name)) return String(name).slice(0, 120);
          }
          fiber = fiber.return;
        }
      }
      const vue = el.__vueParentComponent;
      const vueName = vue && vue.type && (vue.type.name || vue.type.__name);
      if (vueName) return String(vueName).slice(0, 120);
    } catch {
      // Ignore framework inspection issues.
    }
    return undefined;
  };

  const curatedStyles = (el) => {
    const computed = window.getComputedStyle(el);
    const out = {};
    for (const key of STYLE_KEYS) {
      const val = computed[key];
      if (typeof val === "string" && val.length > 0) {
        out[key] = val.slice(0, 160);
      }
    }
    return out;
  };

  const renderHighlight = (el) => {
    if (!inspectEnabled || !(el instanceof Element)) return;
    if (hostEl && (el === hostEl || hostEl.contains(el))) return;
    ensureOverlay();
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      hideOverlay();
      return;
    }
    currentTarget = el;
    boxEl.style.display = "block";
    boxEl.style.left = `${rect.left}px`;
    boxEl.style.top = `${rect.top}px`;
    boxEl.style.width = `${rect.width}px`;
    boxEl.style.height = `${rect.height}px`;

    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : "";
    const firstClass =
      el.classList && el.classList.length > 0 ? `.${el.classList[0]}` : "";
    const comp = componentHint(el);
    const labelPrefix = comp ? `<${comp}> ` : "";
    badgeEl.textContent = `${labelPrefix}${tag}${id}${firstClass} • ${Math.round(rect.width)}×${Math.round(rect.height)}`;
    badgeEl.style.display = "block";
    const badgeTop = rect.top >= 28 ? rect.top - 24 : Math.min(window.innerHeight - 26, rect.bottom + 4);
    const badgeLeft = Math.max(4, Math.min(window.innerWidth - 220, rect.left));
    badgeEl.style.top = `${badgeTop}px`;
    badgeEl.style.left = `${badgeLeft}px`;
  };

  const buildPickPayload = (el) => {
    const rect = el.getBoundingClientRect();
    const rawHtml = String(el.outerHTML || "");
    const outerHtml = rawHtml.length > 4096 ? rawHtml.slice(0, 4093) + "..." : rawHtml;
    return {
      url: String(window.location.href || ""),
      selector: uniqueSelector(el).slice(0, 1024),
      tag: el.tagName.toLowerCase(),
      componentName: componentHint(el),
      outerHtml,
      styles: curatedStyles(el),
      rect: {
        x: Math.max(0, rect.left),
        y: Math.max(0, rect.top),
        width: Math.max(1, rect.width),
        height: Math.max(1, rect.height),
      },
      viewport: {
        width: Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1),
        height: Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1),
        dpr: window.devicePixelRatio || 1,
      },
    };
  };

  document.addEventListener(
    "pointermove",
    (event) => {
      if (!inspectEnabled) return;
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (target) renderHighlight(target);
    },
    true
  );

  document.addEventListener(
    "click",
    (event) => {
      if (!inspectEnabled) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const target =
        currentTarget ||
        document.elementFromPoint(event.clientX, event.clientY) ||
        event.target;
      if (!(target instanceof Element)) return;
      // Hide highlight before host snapshots so the picked PNG shows clean UI pixels.
      hideOverlay();
      inspectEnabled = false;
      const payload = buildPickPayload(target);
      window.requestAnimationFrame(() => {
        post("pick", payload);
      });
    },
    true
  );

  window.__pulsePreviewSetInspect = (enabled) => {
    inspectEnabled = Boolean(enabled);
    if (!inspectEnabled) {
      hideOverlay();
    } else {
      ensureOverlay();
    }
  };

  window.__pulsePreviewMeasureSelector = (requestId, selector) => {
    let rect = null;
    try {
      const el = selector ? document.querySelector(selector) : null;
      if (el instanceof Element) {
        const r = el.getBoundingClientRect();
        rect = {
          x: Math.max(0, r.left),
          y: Math.max(0, r.top),
          width: Math.max(1, r.width),
          height: Math.max(1, r.height),
        };
      }
    } catch {
      rect = null;
    }
    post("measure", {
      requestId: String(requestId || ""),
      rect,
      viewport: {
        width: Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1),
        height: Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1),
        dpr: window.devicePixelRatio || 1,
      },
    });
  };

  const recentSignatures = new Map();
  let burstWindowStart = 0;
  let burstCount = 0;
  let inConsoleReport = false;
  const SENSITIVE_QUERY_KEYS = new Set([
    "token",
    "key",
    "secret",
    "password",
    "auth",
    "sig",
    "code",
  ]);
  const RESOURCE_TAGS = new Set(["img", "script", "link", "video", "audio"]);

  const sanitizeRequestUrl = (rawUrl) => {
    if (typeof rawUrl !== "string") return undefined;
    const trimmed = rawUrl.trim();
    if (!trimmed) return undefined;
    if (/^data:/i.test(trimmed)) return "data:...";
    if (/^blob:/i.test(trimmed)) return "blob:...";
    try {
      const parsed = new URL(trimmed, window.location.href);
      if (parsed.protocol === "data:") return "data:...";
      if (parsed.protocol === "blob:") return "blob:...";
      parsed.username = "";
      parsed.password = "";
      parsed.hash = "";
      const queryParts = [];
      for (const [k, v] of parsed.searchParams.entries()) {
        const encodedKey = encodeURIComponent(k);
        if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) {
          queryParts.push(`${encodedKey}=[redacted]`);
        } else {
          queryParts.push(`${encodedKey}=${encodeURIComponent(v)}`);
        }
      }
      const query = queryParts.length > 0 ? `?${queryParts.join("&")}` : "";
      const base =
        parsed.origin && parsed.origin !== "null"
          ? `${parsed.origin}${parsed.pathname}`
          : `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
      return `${base}${query}`.slice(0, 256);
    } catch {
      return trimmed.slice(0, 256);
    }
  };

  const extractStackLocation = (stack) => {
    if (typeof stack !== "string" || !stack) return {};
    const match = stack.match(/(https?:\/\/[^\s)]+?):(\d+):\d+/);
    if (!match) return {};
    const line = Number(match[2]);
    return {
      source: sanitizeRequestUrl(match[1]) || match[1].slice(0, 256),
      line: Number.isFinite(line) && line > 0 ? Math.trunc(line) : undefined,
    };
  };

  const formatConsoleArgs = (args) => {
    const parts = [];
    let source;
    let line;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg instanceof Error) {
        const msg = arg.message || arg.name || "Error";
        parts.push(msg);
        if (!source && arg.stack) {
          const loc = extractStackLocation(arg.stack);
          source = loc.source;
          line = loc.line;
        }
      } else if (
        arg === null ||
        arg === undefined ||
        typeof arg === "string" ||
        typeof arg === "number" ||
        typeof arg === "boolean" ||
        typeof arg === "bigint" ||
        typeof arg === "symbol"
      ) {
        parts.push(String(arg));
      } else {
        try {
          const serialized = JSON.stringify(arg);
          parts.push(serialized === undefined ? String(arg) : serialized);
        } catch {
          parts.push("[Object]");
        }
      }
    }
    return {
      text: parts.join(" "),
      source,
      line,
    };
  };

  const reportError = (entry) => {
    try {
      const kind = entry && typeof entry.kind === "string" ? entry.kind : "runtime";
      const text = String((entry && entry.message) || "Runtime error")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 512);
      if (!text) return;

      const requestUrl =
        entry && entry.requestUrl ? sanitizeRequestUrl(String(entry.requestUrl)) : undefined;
      const now = Date.now();
      const signature = `${kind}|${text}|${requestUrl || ""}`;
      const lastSeen = recentSignatures.get(signature);
      if (typeof lastSeen === "number" && now - lastSeen < 1000) return;

      if (now - burstWindowStart > 2000) {
        burstWindowStart = now;
        burstCount = 0;
      }
      if (burstCount >= 30) return;
      burstCount += 1;

      if (recentSignatures.size >= 100) {
        const oldest = recentSignatures.keys().next().value;
        if (oldest !== undefined) recentSignatures.delete(oldest);
      }
      recentSignatures.set(signature, now);

      const payload = {
        kind,
        message: text,
        source: entry && entry.source ? String(entry.source).slice(0, 256) : undefined,
        line:
          entry && typeof entry.line === "number" && Number.isFinite(entry.line)
            ? Math.max(0, Math.trunc(entry.line))
            : undefined,
        method:
          entry && entry.method
            ? String(entry.method).trim().toUpperCase().slice(0, 16)
            : undefined,
        status:
          entry && typeof entry.status === "number" && Number.isFinite(entry.status)
            ? Math.max(0, Math.trunc(entry.status))
            : undefined,
        durationMs:
          entry && typeof entry.durationMs === "number" && Number.isFinite(entry.durationMs)
            ? Math.max(0, Math.round(entry.durationMs))
            : undefined,
        requestUrl,
      };
      post("consoleError", payload);
    } catch {
      // Never allow telemetry failure to disrupt inspected page behavior.
    }
  };

  window.addEventListener(
    "error",
    (event) => {
      if (event && event.target instanceof Element && event.target !== window) return;
      const loc =
        !event.filename && event.error && event.error.stack
          ? extractStackLocation(event.error.stack)
          : {};
      reportError({
        kind: "runtime",
        message: event.message || (event.error && event.error.message),
        source: event.filename || loc.source,
        line: event.lineno || loc.line,
      });
    },
    false,
  );

  window.addEventListener(
    "error",
    (event) => {
      const target = event && event.target;
      if (!target || target === window || !(target instanceof Element)) return;
      const tag = (target.tagName || "").toLowerCase();
      if (!RESOURCE_TAGS.has(tag)) return;
      const rawUrl =
        target.currentSrc ||
        target.getAttribute("src") ||
        target.getAttribute("href") ||
        "";
      reportError({
        kind: "resource",
        message: `Failed to load <${tag}>`,
        requestUrl: rawUrl,
      });
    },
    true,
  );

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const msg =
      reason && typeof reason === "object" && "message" in reason
        ? reason.message
        : String(reason || "Unhandled promise rejection");
    const loc =
      reason && typeof reason === "object" && "stack" in reason
        ? extractStackLocation(reason.stack)
        : {};
    reportError({
      kind: "runtime",
      message: msg,
      source: loc.source,
      line: loc.line,
    });
  });

  if (typeof console !== "undefined" && typeof console.error === "function") {
    const origConsoleError = console.error.bind(console);
    console.error = (...args) => {
      if (!inConsoleReport) {
        inConsoleReport = true;
        try {
          const formatted = formatConsoleArgs(args);
          reportError({
            kind: "console",
            message: formatted.text || "console.error",
            source: formatted.source,
            line: formatted.line,
          });
        } finally {
          inConsoleReport = false;
        }
      }
      return origConsoleError(...args);
    };
  }

  if (typeof window.fetch === "function") {
    const origFetch = window.fetch.bind(window);
    window.fetch = (...args) => {
      const input = args[0];
      const init = args[1];
      let rawUrl = "";
      let method = "GET";
      try {
        if (typeof Request !== "undefined" && input instanceof Request) {
          rawUrl = input.url || "";
          method = input.method || "GET";
        } else {
          rawUrl = input !== undefined && input !== null ? String(input) : "";
        }
        if (init && typeof init === "object" && init.method) {
          method = String(init.method);
        }
        method = method.trim().toUpperCase() || "GET";
      } catch {
        // Ignore argument introspection failures.
      }
      const startAt =
        typeof performance !== "undefined" && typeof performance.now === "function"
          ? performance.now()
          : Date.now();
      const elapsed = () =>
        typeof performance !== "undefined" && typeof performance.now === "function"
          ? performance.now() - startAt
          : Date.now() - startAt;

      return origFetch(...args).then(
        (response) => {
          try {
            if (response && !response.ok && response.status >= 400) {
              const statusText = response.statusText ? ` ${response.statusText}` : "";
              reportError({
                kind: "network",
                method,
                status: response.status,
                durationMs: elapsed(),
                requestUrl: rawUrl,
                message: `${method} ${response.status}${statusText}`.trim(),
              });
            }
          } catch {
            // Never alter fetch response delivery.
          }
          return response;
        },
        (err) => {
          try {
            if (!(err && err.name === "AbortError")) {
              const errMsg =
                err && typeof err === "object" && "message" in err
                  ? err.message
                  : String(err || "Network error");
              reportError({
                kind: "network",
                method,
                durationMs: elapsed(),
                requestUrl: rawUrl,
                message: `Network request failed: ${errMsg}`,
              });
            }
          } catch {
            // Preserve original error propagation.
          }
          throw err;
        },
      );
    };
  }

  if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype) {
    const xhrProto = XMLHttpRequest.prototype;
    const xhrMeta = new WeakMap();
    const xhrListened = new WeakSet();
    const origOpen = xhrProto.open;
    const origAbort = xhrProto.abort;
    const origSend = xhrProto.send;

    xhrProto.open = function open(method, url) {
      try {
        xhrMeta.set(this, {
          method: method ? String(method).trim().toUpperCase() : "GET",
          requestUrl: url !== undefined && url !== null ? String(url) : "",
          aborted: false,
          startAt: undefined,
        });
      } catch {
        // Ignore tracking failure.
      }
      return origOpen.apply(this, arguments);
    };

    xhrProto.abort = function abort() {
      try {
        const meta = xhrMeta.get(this);
        if (meta) meta.aborted = true;
      } catch {
        // Ignore tracking failure.
      }
      return origAbort.apply(this, arguments);
    };

    xhrProto.send = function send() {
      try {
        let meta = xhrMeta.get(this);
        if (!meta) {
          meta = { method: "GET", requestUrl: "", aborted: false, startAt: undefined };
          xhrMeta.set(this, meta);
        }
        meta.aborted = false;
        meta.startAt =
          typeof performance !== "undefined" && typeof performance.now === "function"
            ? performance.now()
            : Date.now();

        if (!xhrListened.has(this)) {
          xhrListened.add(this);
          this.addEventListener("loadend", () => {
            try {
              const currentMeta = xhrMeta.get(this);
              if (!currentMeta || currentMeta.aborted) return;
              const durationMs =
                typeof currentMeta.startAt === "number"
                  ? (typeof performance !== "undefined" && typeof performance.now === "function"
                      ? performance.now()
                      : Date.now()) - currentMeta.startAt
                  : undefined;
              const status = Number(this.status);
              if (status >= 400) {
                const statusText = this.statusText ? ` ${this.statusText}` : "";
                reportError({
                  kind: "network",
                  method: currentMeta.method || "GET",
                  status,
                  durationMs,
                  requestUrl: this.responseURL || currentMeta.requestUrl,
                  message: `${currentMeta.method || "GET"} ${status}${statusText}`.trim(),
                });
              } else if (status === 0) {
                reportError({
                  kind: "network",
                  method: currentMeta.method || "GET",
                  durationMs,
                  requestUrl: currentMeta.requestUrl,
                  message: `Network request failed: ${currentMeta.method || "GET"}`,
                });
              }
            } catch {
              // Ignore listener errors.
            }
          });
        }
      } catch {
        // Ignore send hook errors.
      }
      return origSend.apply(this, arguments);
    };
  }
})();
