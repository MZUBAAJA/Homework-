function getCookie(name) {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : "";
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-csrf-token": getCookie("openstudy_csrf")
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function populatePlatformSelects(platforms) {
  for (const id of ["hw-platform", "sch-platform", "acc-platform"]) {
    const sel = document.getElementById(id);
    if (!sel) continue;
    for (const p of platforms) {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = p;
      sel.appendChild(opt);
    }
  }
}

function setupTabs() {
  const buttons = document.querySelectorAll("nav button[data-tab]");
  const panels = new Map();
  for (const btn of buttons) {
    const key = btn.getAttribute("data-tab");
    panels.set(key, document.getElementById(`tab-${key}`));
  }

  for (const btn of buttons) {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-tab");
      for (const b of buttons) b.classList.toggle("primary", b === btn);
      for (const [k, el] of panels.entries()) {
        if (el) el.classList.toggle("hidden", k !== target);
      }
    });
  }
}

async function initSessionAndConfig() {
  const box = document.getElementById("session-info");
  const brand = document.getElementById("brand-title");
  const mcpBox = document.getElementById("mcp-url");
  if (mcpBox) mcpBox.textContent = `${location.origin}/api/mcp`;

  try {
    const res = await fetch("/api/me");
    const data = await res.json();
    if (brand && data.config?.brandName) brand.textContent = data.config.brandName;
    populatePlatformSelects(data.config?.enabledPlatforms || ["maths", "reader", "science"]);

    if (box) {
      box.textContent = data.authenticated
        ? `Signed in: ${data.session.email || data.session.userId} (${data.session.provider})`
        : "Not signed in. Open Login tab to sign in with Google, Microsoft, or Discord.";
    }
  } catch {
    if (box) box.textContent = "Unable to reach API server.";
  }
}

function setupForms() {
  const pacingSelect = document.getElementById("hw-pacing");
  const intervalBox = document.getElementById("interval-box");
  pacingSelect?.addEventListener("change", () => {
    const showMinutes = pacingSelect.value === "interval" || pacingSelect.value === "fake_time";
    intervalBox?.classList.toggle("hidden", !showMinutes);
  });

  // 1. Live My Homework Scanner + Homework URL Form
  const hwForm = document.getElementById("homework-form");
  const hwStatus = document.getElementById("hw-status");
  const scanHwBtn = document.getElementById("scan-hw-btn");
  const pendingHwList = document.getElementById("pending-hw-list");

  function renderPendingHomework(items) {
    if (!pendingHwList) return;
    pendingHwList.textContent = "";
    if (!Array.isArray(items) || items.length === 0) {
      pendingHwList.textContent = "No pending homework found yet. Click Scan Pending Homework after saving your school login.";
      return;
    }
    for (const item of items) {
      const card = document.createElement("div");
      card.className = `hw-card badge-${item.statusBadge || "due"}`;

      const left = document.createElement("div");
      const meta = document.createElement("div");
      meta.className = "hw-card-meta";
      meta.textContent = [item.dueLabel, item.platform].filter(Boolean).join(" • ");
      const title = document.createElement("strong");
      title.textContent = item.title;
      left.append(meta, title);

      const right = document.createElement("div");
      right.className = "hw-card-right";
      if (item.progressText) {
        const prog = document.createElement("span");
        prog.className = "hw-card-meta";
        prog.textContent = item.progressText;
        right.appendChild(prog);
      }
      if (item.statusBadge) {
        const pill = document.createElement("span");
        pill.className = "hw-pill";
        pill.textContent = item.statusBadge.toUpperCase();
        right.appendChild(pill);
      }
      const solveBtn = document.createElement("button");
      solveBtn.type = "button";
      solveBtn.className = "primary";
      solveBtn.textContent = "Solve";
      solveBtn.addEventListener("click", async () => {
        if (!hwStatus) return;
        hwStatus.classList.remove("hidden");
        const { ok, data } = await postJson("/api/homework/submit", {
          homeworkUrl: item.url,
          platform: item.platform,
          pacingMode: String(pacingSelect?.value || "instant"),
          targetDurationMinutes: Number(document.getElementById("hw-minutes")?.value || 30)
        });
        hwStatus.textContent = ok
          ? `Queued Job ${data.jobId} for "${item.title}" (${data.platform}, ${data.pacingMode})`
          : `Error: ${data.error || "Failed to queue"}`;
      });
      right.appendChild(solveBtn);

      card.append(left, right);
      pendingHwList.appendChild(card);
    }
  }

  async function loadPendingHomework() {
    const res = await fetch("/api/homework/pending");
    if (!res.ok) return;
    const data = await res.json();
    renderPendingHomework(data.items || []);
  }

  scanHwBtn?.addEventListener("click", async () => {
    if (!pendingHwList) return;
    pendingHwList.textContent = "Scanning school portal for pending homework...";
    const platformVal = document.getElementById("hw-platform")?.value;
    const { ok, data } = await postJson("/api/homework/scan", {
      platform: platformVal && platformVal !== "auto" ? platformVal : undefined
    });
    if (ok) {
      renderPendingHomework(data.items || []);
    } else {
      pendingHwList.textContent = `Error: ${data.error || "Sign in and save your school account first."}`;
    }
  });
  void loadPendingHomework();

  hwForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!hwStatus) return;
    hwStatus.classList.remove("hidden");
    const fd = new FormData(hwForm);
    const { ok, data } = await postJson("/api/homework/submit", {
      homeworkUrl: String(fd.get("homeworkUrl") || ""),
      platform: String(fd.get("platform") || "auto"),
      pacingMode: String(fd.get("pacingMode") || "instant"),
      targetDurationMinutes: Number(fd.get("targetDurationMinutes") || 0)
    });
    hwStatus.textContent = ok
      ? `Queued Job ${data.jobId} (${data.platform}, ${data.pacingMode})`
      : `Error: ${data.error || "Sign in first"}`;
  });

  // 2. Weekly Schedule Form
  const schForm = document.getElementById("schedule-form");
  const schList = document.getElementById("sch-list");
  async function loadSchedules() {
    if (!schList) return;
    const res = await fetch("/api/schedules");
    if (!res.ok) return;
    const data = await res.json();
    schList.textContent =
      data.schedules?.length > 0
        ? data.schedules.map((s) => `${s.platform} | Day ${s.dayOfWeek} @ ${s.timeUtc} UTC`).join("\n")
        : "No weekly schedules yet.";
  }
  schForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(schForm);
    const { ok, data } = await postJson("/api/schedules", {
      platform: String(fd.get("platform") || "maths"),
      dayOfWeek: Number(fd.get("dayOfWeek") || 1),
      timeUtc: String(fd.get("timeUtc") || "17:00"),
      homeworkUrl: String(fd.get("homeworkUrl") || "") || undefined
    });
    if (ok) await loadSchedules();
    else if (schList) schList.textContent = `Error: ${data.error || "Sign in first"}`;
  });
  loadSchedules();

  // 3. Account Form
  const accForm = document.getElementById("account-form");
  const accStatus = document.getElementById("acc-status");
  accForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!accStatus) return;
    accStatus.classList.remove("hidden");
    const fd = new FormData(accForm);
    const { ok, data } = await postJson("/api/accounts", {
      platform: String(fd.get("platform") || "maths"),
      schoolName: String(fd.get("schoolName") || ""),
      emailOrUsername: String(fd.get("emailOrUsername") || ""),
      password: String(fd.get("password") || ""),
      loginType: String(fd.get("loginType") || "google")
    });
    accStatus.textContent = ok
      ? `Saved encrypted ${data.platform} (${data.maskedEmail})`
      : `Error: ${data.error || "Sign in first"}`;
  });

  // 4. Question / Sample Paper Form
  const paperForm = document.getElementById("paper-form");
  const paperOut = document.getElementById("paper-output");
  paperForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!paperOut) return;
    paperOut.classList.remove("hidden");
    paperOut.textContent = "Generating paper...";
    const fd = new FormData(paperForm);
    const { ok, data } = await postJson("/api/papers/generate", {
      gradeOrClass: String(fd.get("gradeOrClass") || "Year 10"),
      schoolName: String(fd.get("schoolName") || ""),
      subject: String(fd.get("subject") || "Maths"),
      chapters: String(fd.get("chapters") || ""),
      paperMode: String(fd.get("paperMode") || "prep")
    });
    paperOut.textContent = ok
      ? `${data.title} (${data.totalMarks} marks)\n\n` +
        (data.questions || []).map((q) => `Q${q.number} (${q.marks}m): ${q.question}\nMark Scheme: ${q.markScheme}`).join("\n\n")
      : `Error: ${data.error || "Failed to generate paper"}`;
  });

  // 5. Revision Session Form + Interactive Follow-Up Chat
  const revForm = document.getElementById("revision-form");
  const revOut = document.getElementById("revision-output");
  const revChatForm = document.getElementById("rev-chat-form");
  let activeRevTopic = "Core Revision";
  let activeRevGrade = "";
  let revHistory = [];

  revForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!revOut) return;
    revOut.classList.remove("hidden");
    revOut.textContent = "Starting AI revision session...";
    const fd = new FormData(revForm);
    activeRevGrade = String(fd.get("gradeOrClass") || "");
    const { ok, data } = await postJson("/api/tutor/revise", {
      chosenTopic: String(fd.get("chosenTopic") || "") || undefined,
      gradeOrClass: activeRevGrade || undefined,
      referenceUrl: String(fd.get("referenceUrl") || "") || undefined
    });
    if (ok) {
      activeRevTopic = data.topic || "Revision";
      revHistory = [{ role: "assistant", content: data.lessonText }];
      revOut.textContent = `${activeRevTopic}\n\n${data.lessonText}`;
      revChatForm?.classList.remove("hidden");
    } else {
      revOut.textContent = `Error: ${data.error || "Failed"}`;
    }
  });

  revChatForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!revOut) return;
    const fd = new FormData(revChatForm);
    const question = String(fd.get("question") || "").trim();
    if (!question) return;
    revOut.textContent += `\n\nYou: ${question}\nTutor: Thinking...`;
    const { ok, data } = await postJson("/api/revision/chat", {
      topic: activeRevTopic,
      gradeOrClass: activeRevGrade || undefined,
      question,
      history: revHistory
    });
    if (ok) {
      revHistory.push({ role: "user", content: question }, { role: "assistant", content: data.reply });
      revOut.textContent = revOut.textContent.replace(/\nTutor: Thinking\.\.\.$/, `\nTutor: ${data.reply}`);
      revChatForm.reset();
    } else {
      revOut.textContent += `\nError: ${data.error || "Failed"}`;
    }
  });

  if (window.location.hash === "#revision") {
    document.querySelector('[data-tab="revision"]')?.click();
  } else if (window.location.hash === "#flashcards") {
    document.querySelector('[data-tab="flashcards"]')?.click();
  }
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
      deckBox.textContent = "No flashcards yet.";
      controls.classList.add("hidden");
      return;
    }
    const card = cards[idx % cards.length];
    controls.classList.remove("hidden");
    deckBox.textContent = showingBack
      ? `${card.subject} - ${card.topic}\nQ: ${card.front}\nA: ${card.back}\n(${card.intervalDays}d)`
      : `${card.subject} - ${card.topic}\nQ: ${card.front}`;
  }

  async function loadDeck() {
    if (!deckBox) return;
    const res = await fetch("/api/flashcards");
    if (!res.ok) return;
    const data = await res.json();
    cards = data.cards || [];
    idx = 0;
    showingBack = false;
    renderCard();
  }

  flipBtn?.addEventListener("click", () => {
    showingBack = !showingBack;
    renderCard();
  });
  refreshBtn?.addEventListener("click", loadDeck);
  genForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(genForm);
    const { ok } = await postJson("/api/flashcards/generate", {
      mode: String(fd.get("mode") || "past_revision"),
      topic: String(fd.get("topic") || "").trim() || undefined
    });
    if (ok) await loadDeck();
  });
  controls?.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-rating]");
    if (!btn || cards.length === 0) return;
    const card = cards[idx % cards.length];
    await postJson("/api/flashcards/review", {
      cardId: card.id,
      rating: Number(btn.getAttribute("data-rating"))
    });
    idx++;
    showingBack = false;
    renderCard();
  });
  loadDeck();
}

setupTabs();
initSessionAndConfig();
setupForms();
setupFlashcards();
