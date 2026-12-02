const PLATFORMS = [
  "Maths",
  "Reader",
  "Science",
  "LanguageNut",
  "Bedrock",
  "Educake",
  "Century",
  "MathsWatch",
  "Carousel",
  "DrFrost",
  "Tassomai",
  "SentenceBuilders",
  "ActiveHub"
];

function getCookie(name) {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : "";
}

function renderPlatformPills() {
  const root = document.getElementById("platform-pills");
  if (!root) return;
  for (const name of PLATFORMS) {
    const pill = document.createElement("span");
    pill.className = "pill";
    const dot = document.createElement("span");
    dot.className = "dot";
    const label = document.createTextNode(name);
    pill.append(dot, label);
    root.appendChild(pill);
  }
}

function setupTabs() {
  const buttons = document.querySelectorAll(".nav button[data-tab]");
  const sections = {
    dashboard: document.getElementById("tab-dashboard"),
    login: document.getElementById("tab-login"),
    papers: document.getElementById("tab-papers"),
    revision: document.getElementById("tab-revision"),
    flashcards: document.getElementById("tab-flashcards"),
    security: document.getElementById("tab-security")
  };

  for (const btn of buttons) {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-tab");
      for (const b of buttons) b.classList.remove("active");
      btn.classList.add("active");
      for (const [key, el] of Object.entries(sections)) {
        if (!el) continue;
        el.classList.toggle("hidden", key !== target);
      }
    });
  }
}

async function loadSession() {
  const box = document.getElementById("session-info");
  if (!box) return;
  try {
    const res = await fetch("/api/me");
    const data = await res.json();
    box.textContent = data.authenticated
      ? `Signed in: ${data.session.email || data.session.userId} (${data.session.provider})`
      : "Not signed in yet. Open the Student Login tab to sign in with Google, Microsoft, or Discord.";
  } catch {
    box.textContent = "Unable to reach API server.";
  }
}

function setupHomeworkForm() {
  const pacingSelect = document.getElementById("hw-pacing");
  const intervalBox = document.getElementById("interval-box");
  const form = document.getElementById("homework-form");
  const statusBox = document.getElementById("hw-status");

  pacingSelect?.addEventListener("change", () => {
    intervalBox?.classList.toggle("hidden", pacingSelect.value !== "interval");
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!statusBox) return;
    statusBox.classList.remove("hidden");
    statusBox.textContent = "Submitting job to queue...";

    const fd = new FormData(form);
    const payload = {
      homeworkUrl: String(fd.get("homeworkUrl") || ""),
      platform: String(fd.get("platform") || "auto"),
      loginType: String(fd.get("loginType") || "google"),
      pacingMode: String(fd.get("pacingMode") || "instant"),
      targetDurationMinutes: Number(fd.get("targetDurationMinutes") || 0)
    };

    try {
      const res = await fetch("/api/homework/submit", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": getCookie("openstudy_csrf")
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      statusBox.textContent = res.ok
        ? `Queued Job ${data.jobId} for ${data.platform} (${data.pacingMode}).`
        : `Error: ${data.error || "Request rejected"}`;
    } catch {
      statusBox.textContent = "Network error while submitting homework URL.";
    }
  });
}

function setupAccountForm() {
  const form = document.getElementById("account-form");
  const statusBox = document.getElementById("acc-status");
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!statusBox) return;
    statusBox.classList.remove("hidden");
    statusBox.textContent = "Encrypting and saving account...";
    const fd = new FormData(form);
    const payload = {
      platform: String(fd.get("platform") || "maths"),
      schoolName: String(fd.get("schoolName") || ""),
      emailOrUsername: String(fd.get("emailOrUsername") || ""),
      password: String(fd.get("password") || ""),
      loginType: String(fd.get("loginType") || "google")
    };
    try {
      const res = await fetch("/api/accounts", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": getCookie("openstudy_csrf")
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      statusBox.textContent = res.ok
        ? `Saved encrypted ${data.platform} account (${data.maskedEmail}, ${data.loginType}).`
        : `Error: ${data.error || "Sign in first to save accounts."}`;
    } catch {
      statusBox.textContent = "Network error while saving account.";
    }
  });
}

function setupFlashcards() {
  const deckBox = document.getElementById("fc-deck");
  const controls = document.getElementById("fc-controls");
  const flipBtn = document.getElementById("fc-flip-btn");
  const refreshBtn = document.getElementById("fc-refresh-btn");
  const genForm = document.getElementById("fc-gen-form");

  let cards = [];
  let idx = 0;
  let showingBack = false;

  function renderCard() {
    if (!deckBox || !controls) return;
    if (cards.length === 0) {
      deckBox.textContent = "No flashcards in your profile yet. Generate some above!";
      controls.classList.add("hidden");
      return;
    }
    const card = cards[idx % cards.length];
    controls.classList.remove("hidden");
    deckBox.textContent = showingBack
      ? `[${card.subject} - ${card.topic}]\n\nQ: ${card.front}\n\nA: ${card.back}\n\n(Interval: ${card.intervalDays}d | Card ${(idx % cards.length) + 1}/${cards.length})`
      : `[${card.subject} - ${card.topic}]\n\nQ: ${card.front}\n\n(Click "Show Answer" to flip | Card ${(idx % cards.length) + 1}/${cards.length})`;
  }

  async function loadDeck() {
    if (!deckBox) return;
    try {
      const res = await fetch("/api/flashcards");
      if (!res.ok) {
        deckBox.textContent = "Sign in on the Student Login tab to view your profile flashcards.";
        return;
      }
      const data = await res.json();
      cards = data.cards || [];
      idx = 0;
      showingBack = false;
      renderCard();
    } catch {
      deckBox.textContent = "Could not load flashcards.";
    }
  }

  flipBtn?.addEventListener("click", () => {
    showingBack = !showingBack;
    renderCard();
  });

  refreshBtn?.addEventListener("click", loadDeck);

  genForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(genForm);
    const topic = String(fd.get("topic") || "").trim();
    const res = await fetch("/api/flashcards/generate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-csrf-token": getCookie("openstudy_csrf")
      },
      body: JSON.stringify({ topic: topic || undefined })
    });
    if (res.ok) {
      await loadDeck();
    } else if (deckBox) {
      deckBox.textContent = "Sign in first to generate profile flashcards.";
    }
  });

  controls?.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-rating]");
    if (!btn || cards.length === 0) return;
    const card = cards[idx % cards.length];
    const rating = Number(btn.getAttribute("data-rating"));
    await fetch("/api/flashcards/review", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-csrf-token": getCookie("openstudy_csrf")
      },
      body: JSON.stringify({ cardId: card.id, rating })
    });
    idx++;
    showingBack = false;
    renderCard();
  });

  loadDeck();
}

renderPlatformPills();
setupTabs();
loadSession();
setupHomeworkForm();
setupAccountForm();
setupFlashcards();
