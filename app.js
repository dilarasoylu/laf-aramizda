/* ==========================================================================
   Laf Aramızda — Full Multiplayer & Pass-and-Play Game Engine
   ========================================================================== */

(function (global) {
  "use strict";

  const {
    DECKS,
    ALL_DECK_IDS,
    AVATARS,
    escapeHtml,
    formatPromptHtml,
    generatePromptsForTopic,
    generateRoomCode,
  } = global.LafPrompts;
  const { normalizeRoomCode } = global.LafCrypto;
  const { RoomTransport, uid } = global.LafTransport;

  const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

  const dom = {
    shell: document.getElementById("app-shell"),
    topbar: document.getElementById("topbar"),
    btnHomeLogo: document.getElementById("btn-home-logo"),
    roomPill: document.getElementById("topbar-room-pill"),
    connBadge: document.getElementById("conn-badge"),
    btnScoreboard: document.getElementById("btn-scoreboard-toggle"),
    btnLeave: document.getElementById("btn-leave-room"),
    stage: document.getElementById("stage"),
    modalBackdrop: document.getElementById("modal-backdrop"),
    modalTitle: document.getElementById("modal-title"),
    modalBody: document.getElementById("modal-body"),
    modalClose: document.getElementById("modal-close"),
    toastRegion: document.getElementById("toast-region"),
  };

  /* ------------------------------------------------------------------------
     App Runtime State
     ------------------------------------------------------------------------ */
  const runtime = {
    view: "home", // "home" | "room" | "passplay"
    homeTab: "create", // "create" | "join"
    profileName: localStorage.getItem("laf_name") || "",
    profileAvatar: localStorage.getItem("laf_avatar") || AVATARS[0],
    joinCodeInput: "",
    sharedScreenCreate: false,

    // Online Room session
    transport: null,
    isHost: false,
    isSharedScreen: false,
    roomCode: "",
    playerId: "",
    connState: "idle", // "idle" | "connecting" | "connected" | "error"
    connLabel: "",

    // Authoritative state (only Host mutates this directly)
    hostState: null,
    // Public synced state (both Host & Guest render from this)
    publicState: null,

    // Per-round local client state
    myAnswerDraft: "",
    mySubmittedNonce: null,
    mySubmittedRound: -1,
    myTruthVote: null,
    myBestVote: null,
    myVoteSubmitted: false,
    myVotedRound: -1,
    joinRetryTimer: null,
    submitRetryTimer: null,
    voteRetryTimer: null,
    customPromptDraft: "",
    topicDraft: "",
    promptWriteMode: false,

    // Pass & Play (Single Device) state
    pp: null,
  };

  /* ------------------------------------------------------------------------
     Utilities
     ------------------------------------------------------------------------ */
  function showToast(message, variant) {
    const el = document.createElement("div");
    el.className = "toast" + (variant ? " " + variant : "");
    el.textContent = message;
    dom.toastRegion.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3000);
  }

  function normalizeAnswer(str) {
    return String(str || "")
      .trim()
      .toLocaleLowerCase("tr-TR")
      .replace(/[.,!?;:'"“”‘’\-–—()]/g, "")
      .replace(/\s+/g, " ");
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function getInviteUrl(roomCode) {
    const base = location.href.split("#")[0].split("?")[0];
    return `${base}#oda=${encodeURIComponent(roomCode)}`;
  }

  function renderQrSvg(text) {
    if (typeof global.qrcode !== "function") {
      return `<div class="small-note" style="text-align:center;">QR yüklenemedi.<br/>Kodu paylaş.</div>`;
    }
    try {
      if (global.qrcode.stringToBytesFuncs && global.qrcode.stringToBytesFuncs["UTF-8"]) {
        global.qrcode.stringToBytes = global.qrcode.stringToBytesFuncs["UTF-8"];
      }
      const qr = global.qrcode(0, "M");
      qr.addData(text);
      qr.make();
      return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    } catch (_e) {
      return `<div class="small-note" style="text-align:center;">Kodu paylaş</div>`;
    }
  }

  function saveProfile(name, avatar) {
    runtime.profileName = name;
    runtime.profileAvatar = avatar;
    try {
      localStorage.setItem("laf_name", name);
      localStorage.setItem("laf_avatar", avatar);
    } catch (_e) {}
  }

  function saveSession() {
    if (runtime.view !== "room" || !runtime.roomCode) return;
    try {
      sessionStorage.setItem(
        "laf_session",
        JSON.stringify({
          roomCode: runtime.roomCode,
          playerId: runtime.playerId,
          isHost: runtime.isHost,
          isSharedScreen: runtime.isSharedScreen,
          name: runtime.profileName,
          avatar: runtime.profileAvatar,
        })
      );
      if (runtime.isHost && runtime.hostState) {
        sessionStorage.setItem("laf_host_state_" + runtime.roomCode, JSON.stringify(runtime.hostState));
      }
    } catch (_e) {}
  }

  function clearSession() {
    try {
      if (runtime.roomCode) {
        sessionStorage.removeItem("laf_host_state_" + runtime.roomCode);
      }
      sessionStorage.removeItem("laf_session");
    } catch (_e) {}
  }

  function clearTimers() {
    clearInterval(runtime.joinRetryTimer);
    clearInterval(runtime.submitRetryTimer);
    clearInterval(runtime.voteRetryTimer);
    runtime.joinRetryTimer = null;
    runtime.submitRetryTimer = null;
    runtime.voteRetryTimer = null;
  }

  /* ------------------------------------------------------------------------
     Host Authoritative Game Engine
     ------------------------------------------------------------------------ */
  function createInitialHostState(roomCode, hostPlayer, isSharedScreen) {
    return {
      roomCode,
      roomEpoch: uid("ep"),
      phase: "lobby", // "lobby" | "prompt_pick" | "writing" | "voting" | "reveal" | "gameover"
      players: isSharedScreen ? [] : [hostPlayer],
      settings: {
        decks: ALL_DECK_IDS.slice(),
        roundsMode: "once", // "once" | "twice" | "free"
        focusBalancePoint: true,
        bestBluffBonus: true,
      },
      customPrompts: [], // [{ id, text, addedBy }]
      usedPromptTexts: [],
      roundNumber: 0,
      totalPlannedRounds: 0,
      focusOrder: [],
      round: null,
      stats: {}, // { [playerId]: { fooledCount, truthFound, bestBluffVotes, focusReveals, focusHidden } }
    };
  }

  function createEmptyStats() {
    return {
      fooledCount: 0,
      truthFound: 0,
      bestBluffVotes: 0,
      focusRounds: 0,
      focusUnsolved: 0,
      focusSolvedTotal: 0,
      fooledByOthers: 0,
      totalCharsWritten: 0,
      answersWritten: 0,
      firstSubmitCount: 0,
      lastSubmitCount: 0,
      loneWolfVotes: 0,
    };
  }

  function ensurePlayerStats(state, playerId) {
    if (!state.stats[playerId]) {
      state.stats[playerId] = createEmptyStats();
    } else {
      const defaults = createEmptyStats();
      for (const k of Object.keys(defaults)) {
        if (typeof state.stats[playerId][k] !== "number") {
          state.stats[playerId][k] = 0;
        }
      }
    }
    return state.stats[playerId];
  }

  function getPromptPool(state) {
    const pool = [];
    for (const deckId of state.settings.decks) {
      const deck = DECKS[deckId];
      if (!deck) continue;
      for (const text of deck.prompts) {
        pool.push({ text, deckId, deckLabel: deck.label });
      }
    }
    for (const cp of state.customPrompts) {
      pool.push({ text: cp.text, deckId: "custom", deckLabel: "Bizim Sorularımız", isCustom: true });
    }
    if (pool.length === 0) {
      for (const text of DECKS.sohbet.prompts) {
        pool.push({ text, deckId: "sohbet", deckLabel: DECKS.sohbet.label });
      }
    }
    return pool;
  }

  function drawCandidatePrompts(state, count) {
    const pool = getPromptPool(state);
    const unused = pool.filter((p) => !state.usedPromptTexts.includes(p.text));
    const source = unused.length >= count ? unused : pool;
    const picked = [];
    const usedDecks = new Set();

    // Prioritize 1 unused custom prompt when available
    const customUnused = unused.filter((p) => p.isCustom);
    if (customUnused.length > 0) {
      const chosenCustom = shuffle(customUnused)[0];
      picked.push(chosenCustom);
      usedDecks.add(chosenCustom.deckId);
    }

    // Spread remaining candidates across distinct decks for maximum variety
    const shuffled = shuffle(source.filter((p) => !picked.some((x) => x.text === p.text)));
    for (const item of shuffled) {
      if (picked.length >= count) break;
      if (!usedDecks.has(item.deckId)) {
        picked.push(item);
        usedDecks.add(item.deckId);
      }
    }

    // Fill any remaining slots if fewer decks than requested candidates
    for (const item of shuffled) {
      if (picked.length >= count) break;
      if (!picked.some((x) => x.text === item.text)) {
        picked.push(item);
      }
    }
    return picked;
  }

  function buildPublicState(hs) {
    const pub = {
      roomCode: hs.roomCode,
      roomEpoch: hs.roomEpoch,
      phase: hs.phase,
      players: hs.players.map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        score: p.score,
        isHost: Boolean(p.isHost),
      })),
      settings: hs.settings,
      customPrompts: hs.customPrompts,
      roundNumber: hs.roundNumber,
      totalPlannedRounds: hs.totalPlannedRounds,
      stats: hs.stats,
      round: null,
    };

    if (hs.round) {
      const r = hs.round;
      if (hs.phase === "prompt_pick") {
        pub.round = {
          number: r.number,
          focusId: r.focusId,
          candidates: r.candidates,
        };
      } else if (hs.phase === "writing") {
        pub.round = {
          number: r.number,
          focusId: r.focusId,
          promptText: r.promptText,
          deckLabel: r.deckLabel,
          submittedIds: Object.keys(r.submissions),
        };
      } else if (hs.phase === "voting") {
        pub.round = {
          number: r.number,
          focusId: r.focusId,
          promptText: r.promptText,
          deckLabel: r.deckLabel,
          options: r.shuffledOptions.map((o) => ({
            id: o.id,
            text: o.text,
            nonce: o.nonce,
          })),
          votedIds: Object.keys(r.truthVotes),
          bestVotedIds: Object.keys(r.bestVotes),
        };
      } else if (hs.phase === "reveal") {
        pub.round = {
          number: r.number,
          focusId: r.focusId,
          promptText: r.promptText,
          deckLabel: r.deckLabel,
          revealOptions: r.revealOptions,
          deltas: r.deltas,
          focusGotBalance: r.focusGotBalance,
          bestBluffWinnerIds: r.bestBluffWinnerIds,
        };
      }
    }
    return pub;
  }

  function hostSyncAndRender() {
    if (!runtime.isHost || !runtime.hostState) return;
    runtime.publicState = buildPublicState(runtime.hostState);
    saveSession();
    if (runtime.transport) {
      runtime.transport.send("STATE_SYNC", { state: runtime.publicState }, { retainState: true });
    }
    render();
  }

  function hostStartGame() {
    const hs = runtime.hostState;
    if (!hs) return;
    if (hs.players.length < 3) {
      showToast("Oyuna başlamak için en az 3 oyuncu gerekli.", "error");
      return;
    }
    hs.players.forEach((p) => {
      p.score = 0;
      hs.stats[p.id] = createEmptyStats();
    });
    hs.usedPromptTexts = [];
    hs.roundNumber = 0;
    const baseOrder = shuffle(hs.players.map((p) => p.id));
    if (hs.settings.roundsMode === "once") {
      hs.focusOrder = baseOrder;
      hs.totalPlannedRounds = baseOrder.length;
    } else if (hs.settings.roundsMode === "twice") {
      hs.focusOrder = baseOrder.concat(shuffle(baseOrder));
      hs.totalPlannedRounds = hs.focusOrder.length;
    } else {
      hs.focusOrder = baseOrder;
      hs.totalPlannedRounds = 0; // unlimited
    }
    hostAdvanceToPromptPick();
  }

  function hostAdvanceToPromptPick() {
    const hs = runtime.hostState;
    if (!hs || hs.players.length < 2) return;

    if (hs.totalPlannedRounds > 0 && hs.roundNumber >= hs.totalPlannedRounds) {
      hs.phase = "gameover";
      hs.round = null;
      hostSyncAndRender();
      return;
    }

    hs.roundNumber += 1;
    // Choose next focus player among currently active players
    const activeIds = hs.players.map((p) => p.id);
    let focusId = null;
    while (hs.focusOrder.length > 0 && !focusId) {
      const next = hs.focusOrder.shift();
      if (activeIds.includes(next)) focusId = next;
    }
    if (!focusId) {
      const fresh = shuffle(activeIds);
      focusId = fresh.shift();
      hs.focusOrder = fresh;
    }

    hs.phase = "prompt_pick";
    hs.round = {
      number: hs.roundNumber,
      focusId,
      candidates: drawCandidatePrompts(hs, 3),
      promptText: "",
      deckLabel: "",
      submissions: {}, // { [playerId]: { text, nonce, isTruth, submittedAt } }
      submitOrder: [],
      shuffledOptions: [],
      truthVotes: {}, // { [voterId]: optionId }
      bestVotes: {}, // { [voterId]: optionId }
      revealOptions: [],
      deltas: {},
      focusGotBalance: false,
      bestBluffWinnerIds: [],
    };
    runtime.promptWriteMode = false;
    hostSyncAndRender();
  }

  function hostRerollCandidates() {
    const hs = runtime.hostState;
    if (!hs || hs.phase !== "prompt_pick" || !hs.round) return;
    hs.round.candidates = drawCandidatePrompts(hs, 3);
    hostSyncAndRender();
  }

  function hostSelectPrompt(promptText, deckLabel) {
    const hs = runtime.hostState;
    if (!hs || hs.phase !== "prompt_pick" || !hs.round) return;
    const clean = String(promptText || "").trim();
    if (!clean) return;
    hs.round.promptText = clean;
    hs.round.deckLabel = deckLabel || "Özel Soru";
    if (!hs.usedPromptTexts.includes(clean)) {
      hs.usedPromptTexts.push(clean);
    }
    hs.phase = "writing";
    runtime.myAnswerDraft = "";
    runtime.mySubmittedNonce = null;
    runtime.mySubmittedRound = -1;
    hostSyncAndRender();
  }

  function hostHandleSubmission(playerId, text, nonce) {
    const hs = runtime.hostState;
    if (!hs || hs.phase !== "writing" || !hs.round) return;
    if (!hs.players.some((p) => p.id === playerId)) return;

    const clean = String(text || "").trim().slice(0, 180);
    if (!clean) return;
    const norm = normalizeAnswer(clean);
    const isTruth = playerId === hs.round.focusId;

    // Duplicate detection against existing answers
    for (const [otherId, sub] of Object.entries(hs.round.submissions)) {
      if (otherId === playerId) continue;
      if (normalizeAnswer(sub.text) === norm) {
        if (isTruth) {
          // Truth wins over prior matching bluff — ask that bluffer to write a new bluff!
          delete hs.round.submissions[otherId];
          hostNotifyRejected(otherId, "Eyvah! Gerçek cevaba aşırı yakın yazdın, başka bir blöf uydur.");
        } else {
          const msg = sub.isTruth
            ? "Eyvah! Gerçek cevabı yakaladın, başka bir blöf uydur!"
            : "Bir başkası tam bunu yazdı! Farklı bir blöf dene.";
          hostNotifyRejected(playerId, msg);
          return;
        }
      }
    }

    hs.round.submissions[playerId] = { text: clean, nonce: nonce || uid("n"), isTruth, submittedAt: Date.now() };
    if (!Array.isArray(hs.round.submitOrder)) hs.round.submitOrder = [];
    hs.round.submitOrder = hs.round.submitOrder.filter((id) => id !== playerId);
    hs.round.submitOrder.push(playerId);

    // Auto-advance once all players have submitted
    const allDone = hs.players.every((p) => Boolean(hs.round.submissions[p.id]));
    if (allDone) {
      hostBeginVoting();
    } else {
      hostSyncAndRender();
    }
  }

  function hostNotifyRejected(targetPlayerId, reason) {
    if (targetPlayerId === runtime.playerId) {
      runtime.mySubmittedNonce = null;
      runtime.mySubmittedRound = -1;
      showToast(reason, "error");
    } else if (runtime.transport) {
      runtime.transport.send("ANSWER_REJECTED", { targetPlayerId, reason });
    }
  }

  function hostBeginVoting() {
    const hs = runtime.hostState;
    if (!hs || hs.phase !== "writing" || !hs.round) return;
    const subs = hs.round.submissions;
    if (!subs[hs.round.focusId]) {
      showToast("Önce odak kişinin gerçek cevabı yazması gerekiyor.", "error");
      return;
    }
    const entries = Object.entries(subs);
    if (entries.length < 2) {
      showToast("En az 1 blöf cevabı gerekiyor.", "error");
      return;
    }

    hs.round.shuffledOptions = shuffle(
      entries.map(([authorId, sub]) => ({
        id: uid("opt"),
        authorId,
        text: sub.text,
        nonce: sub.nonce,
        isTruth: sub.isTruth,
      }))
    );
    hs.phase = "voting";
    runtime.myTruthVote = null;
    runtime.myBestVote = null;
    runtime.myVoteSubmitted = false;
    runtime.myVotedRound = -1;
    hostSyncAndRender();
  }

  function hostHandleVote(voterId, truthOptionId, bestOptionId) {
    const hs = runtime.hostState;
    if (!hs || hs.phase !== "voting" || !hs.round) return;
    if (!hs.players.some((p) => p.id === voterId)) return;

    const isFocus = voterId === hs.round.focusId;
    if (!isFocus && truthOptionId) {
      const opt = hs.round.shuffledOptions.find((o) => o.id === truthOptionId);
      if (opt && opt.authorId !== voterId) {
        hs.round.truthVotes[voterId] = truthOptionId;
      }
    }

    if (hs.settings.bestBluffBonus) {
      if (bestOptionId) {
        const opt = hs.round.shuffledOptions.find((o) => o.id === bestOptionId);
        if (opt && opt.authorId !== voterId) {
          hs.round.bestVotes[voterId] = bestOptionId;
        }
      } else if (isFocus) {
        delete hs.round.bestVotes[voterId];
      }
    }

    const expectedVoters = hs.players.filter((p) => p.id !== hs.round.focusId);
    const allTruthVoted = expectedVoters.every((p) => Boolean(hs.round.truthVotes[p.id]));

    if (allTruthVoted) {
      hostRevealRound();
    } else {
      hostSyncAndRender();
    }
  }

  function hostRevealRound() {
    const hs = runtime.hostState;
    if (!hs || hs.phase !== "voting" || !hs.round) return;
    const r = hs.round;
    const deltas = {};
    hs.players.forEach((p) => (deltas[p.id] = 0));

    const truthOpt = r.shuffledOptions.find((o) => o.isTruth);
    let truthGuessCount = 0;

    // Count best bluff votes (only on non-truth options)
    const bestCounts = {};
    if (hs.settings.bestBluffBonus) {
      for (const [_voterId, optId] of Object.entries(r.bestVotes)) {
        const opt = r.shuffledOptions.find((o) => o.id === optId);
        if (opt && !opt.isTruth) {
          bestCounts[opt.authorId] = (bestCounts[opt.authorId] || 0) + 1;
          ensurePlayerStats(hs, opt.authorId).bestBluffVotes += 1;
        }
      }
    }

    let maxBest = 0;
    for (const c of Object.values(bestCounts)) {
      if (c > maxBest) maxBest = c;
    }
    const bestWinners = maxBest > 0 ? Object.keys(bestCounts).filter((pid) => bestCounts[pid] === maxBest) : [];

    // Record writing & speed stats for this round
    const order = Array.isArray(r.submitOrder) ? r.submitOrder : Object.keys(r.submissions || {});
    if (order.length >= 2) {
      ensurePlayerStats(hs, order[0]).firstSubmitCount += 1;
      ensurePlayerStats(hs, order[order.length - 1]).lastSubmitCount += 1;
    }
    for (const [authorId, sub] of Object.entries(r.submissions || {})) {
      const st = ensurePlayerStats(hs, authorId);
      st.answersWritten += 1;
      st.totalCharsWritten += String(sub.text || "").trim().length;
    }

    const revealOptions = r.shuffledOptions.map((opt) => {
      const voters = Object.entries(r.truthVotes)
        .filter(([_vid, oid]) => oid === opt.id)
        .map(([vid]) => vid);
      const bestVoters = Object.entries(r.bestVotes)
        .filter(([_vid, oid]) => oid === opt.id)
        .map(([vid]) => vid);

      if (voters.length === 1 && Object.keys(r.truthVotes).length >= 3) {
        ensurePlayerStats(hs, voters[0]).loneWolfVotes += 1;
      }

      if (opt.isTruth) {
        truthGuessCount = voters.length;
        for (const vid of voters) {
          deltas[vid] = (deltas[vid] || 0) + 1;
          ensurePlayerStats(hs, vid).truthFound += 1;
        }
      } else {
        const fooled = voters.length;
        if (fooled > 0) {
          deltas[opt.authorId] = (deltas[opt.authorId] || 0) + fooled * 2;
          ensurePlayerStats(hs, opt.authorId).fooledCount += fooled;
          for (const vid of voters) {
            ensurePlayerStats(hs, vid).fooledByOthers += 1;
          }
        }
      }

      return {
        id: opt.id,
        text: opt.text,
        authorId: opt.authorId,
        isTruth: opt.isTruth,
        voters,
        bestVoters,
      };
    });

    // Focus player balance point (+1 if at least 1 person guessed truth)
    let focusGotBalance = false;
    const focusStats = ensurePlayerStats(hs, r.focusId);
    focusStats.focusRounds += 1;
    focusStats.focusSolvedTotal += truthGuessCount;
    if (truthGuessCount === 0) {
      focusStats.focusUnsolved += 1;
    } else if (hs.settings.focusBalancePoint) {
      deltas[r.focusId] = (deltas[r.focusId] || 0) + 1;
      focusGotBalance = true;
    }

    // Best bluff bonus (+1)
    for (const wid of bestWinners) {
      deltas[wid] = (deltas[wid] || 0) + 1;
    }

    // Apply deltas to scores
    hs.players.forEach((p) => {
      p.score += deltas[p.id] || 0;
    });

    r.revealOptions = revealOptions;
    r.deltas = deltas;
    r.focusGotBalance = focusGotBalance;
    r.bestBluffWinnerIds = bestWinners;
    hs.phase = "reveal";
    hostSyncAndRender();
  }

  function hostAddCustomPrompt(text, addedBy) {
    const hs = runtime.hostState;
    if (!hs) return;
    const clean = String(text || "").trim().slice(0, 220);
    if (!clean) return;
    if (hs.customPrompts.some((p) => p.text === clean)) return;
    hs.customPrompts.unshift({ id: uid("cp"), text: clean, addedBy: addedBy || "Biri" });
    hostSyncAndRender();
  }

  function hostProcessIncoming(env) {
    const hs = runtime.hostState;
    if (!hs) return;
    const { type, data } = env;

    if (type === "HELLO") {
      hostSyncAndRender();
      return;
    }

    if (type === "JOIN") {
      const { playerId, name, avatar } = data;
      if (!playerId || !name) return;
      const cleanName = String(name).trim().slice(0, 20);
      const existing = hs.players.find((p) => p.id === playerId);
      if (existing) {
        existing.name = cleanName;
        existing.avatar = avatar || existing.avatar;
      } else {
        hs.players.push({
          id: playerId,
          name: cleanName,
          avatar: avatar || AVATARS[hs.players.length % AVATARS.length],
          score: 0,
          isHost: false,
        });
        ensurePlayerStats(hs, playerId);
        showToast(`${cleanName} odaya katıldı.`, "success");
      }
      hostSyncAndRender();
      return;
    }

    if (type === "ADD_PROMPT") {
      hostAddCustomPrompt(data.text, data.addedBy);
      return;
    }

    if (type === "ADD_TOPIC") {
      const list = generatePromptsForTopic(data.topic);
      for (const item of list) {
        if (!hs.customPrompts.some((p) => p.text === item)) {
          hs.customPrompts.unshift({ id: uid("cp"), text: item, addedBy: data.addedBy || "Sohbet" });
        }
      }
      hostSyncAndRender();
      return;
    }

    if (type === "PICK_PROMPT") {
      if (hs.phase === "prompt_pick" && hs.round && data.playerId === hs.round.focusId) {
        hostSelectPrompt(data.promptText, data.deckLabel);
      }
      return;
    }

    if (type === "REROLL_PROMPTS") {
      if (hs.phase === "prompt_pick" && hs.round && data.playerId === hs.round.focusId) {
        hostRerollCandidates();
      }
      return;
    }

    if (type === "SUBMIT_ANSWER") {
      hostHandleSubmission(data.playerId, data.text, data.nonce);
      return;
    }

    if (type === "SUBMIT_VOTE") {
      hostHandleVote(data.playerId, data.truthOptionId, data.bestOptionId);
      return;
    }
  }

  /* ------------------------------------------------------------------------
     Guest Incoming Handler
     ------------------------------------------------------------------------ */
  function guestProcessIncoming(env) {
    const { type, data } = env;
    if (type === "STATE_SYNC" && data && data.state) {
      const incoming = data.state;
      if (normalizeRoomCode(incoming.roomCode) !== normalizeRoomCode(runtime.roomCode)) return;

      const prevPhase = runtime.publicState ? runtime.publicState.phase : null;
      const prevRound = runtime.publicState ? runtime.publicState.roundNumber : -1;
      runtime.publicState = incoming;

      // Reset per-round local state when entering a new round
      if (incoming.roundNumber !== prevRound || incoming.phase === "prompt_pick") {
        runtime.myAnswerDraft = "";
        runtime.mySubmittedNonce = null;
        runtime.mySubmittedRound = -1;
        runtime.myTruthVote = null;
        runtime.myBestVote = null;
        runtime.myVoteSubmitted = false;
        runtime.myVotedRound = -1;
        runtime.promptWriteMode = false;
      }

      // Stop join retry once we appear in players
      if (incoming.players.some((p) => p.id === runtime.playerId)) {
        clearInterval(runtime.joinRetryTimer);
        runtime.joinRetryTimer = null;
      }

      // Stop submit retry once our id appears in submittedIds
      if (
        incoming.phase === "writing" &&
        incoming.round &&
        incoming.round.submittedIds.includes(runtime.playerId)
      ) {
        clearInterval(runtime.submitRetryTimer);
        runtime.submitRetryTimer = null;
      }

      // Stop vote retry once our vote is recorded
      if (
        incoming.phase === "voting" &&
        incoming.round &&
        incoming.round.votedIds.includes(runtime.playerId)
      ) {
        clearInterval(runtime.voteRetryTimer);
        runtime.voteRetryTimer = null;
      }

      if (prevPhase !== incoming.phase) {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
      render();
      return;
    }

    if (type === "ANSWER_REJECTED" && data && data.targetPlayerId === runtime.playerId) {
      clearInterval(runtime.submitRetryTimer);
      runtime.submitRetryTimer = null;
      runtime.mySubmittedNonce = null;
      runtime.mySubmittedRound = -1;
      showToast(data.reason || "Başka bir cevap dene!", "error");
      render();
    }
  }

  /* ------------------------------------------------------------------------
     Room Lifecycle (Create / Join / Restore / Leave)
     ------------------------------------------------------------------------ */
  function startRoom({ isHost, roomCode, name, avatar, isSharedScreen, existingPlayerId, restoredHostState }) {
    leaveRoom(true);

    const code = normalizeRoomCode(roomCode);
    runtime.view = "room";
    runtime.isHost = isHost;
    runtime.isSharedScreen = Boolean(isHost && isSharedScreen);
    runtime.roomCode = code;
    runtime.playerId = existingPlayerId || uid("p");
    if (name) saveProfile(name, avatar || runtime.profileAvatar);

    if (isHost) {
      if (restoredHostState) {
        runtime.hostState = restoredHostState;
      } else {
        const hostPlayer = {
          id: runtime.playerId,
          name: name || "Host",
          avatar: avatar || AVATARS[0],
          score: 0,
          isHost: true,
        };
        runtime.hostState = createInitialHostState(code, hostPlayer, runtime.isSharedScreen);
        if (!runtime.isSharedScreen) ensurePlayerStats(runtime.hostState, hostPlayer.id);
      }
      runtime.publicState = buildPublicState(runtime.hostState);
    } else {
      runtime.hostState = null;
      runtime.publicState = null;
    }

    saveSession();

    const transport = new RoomTransport({
      roomCode: code,
      clientId: runtime.playerId,
      onMessage: (env) => {
        if (runtime.isHost) hostProcessIncoming(env);
        else guestProcessIncoming(env);
      },
      onStatus: (state, label) => {
        runtime.connState = state;
        runtime.connLabel = label;
        updateTopbar();
        if (state === "connected") {
          if (runtime.isHost) {
            hostSyncAndRender();
          } else {
            sendGuestJoin();
          }
        }
      },
    });

    runtime.transport = transport;
    transport.connect();

    if (!isHost) {
      runtime.joinRetryTimer = setInterval(() => {
        if (
          runtime.transport &&
          runtime.transport.connected &&
          (!runtime.publicState || !runtime.publicState.players.some((p) => p.id === runtime.playerId))
        ) {
          sendGuestJoin();
        }
      }, 2400);
    }

    render();
  }

  function sendGuestJoin() {
    if (!runtime.transport) return;
    runtime.transport.send("HELLO", { playerId: runtime.playerId });
    runtime.transport.send("JOIN", {
      playerId: runtime.playerId,
      name: runtime.profileName,
      avatar: runtime.profileAvatar,
    });
  }

  function leaveRoom(silent) {
    clearTimers();
    if (runtime.transport) {
      runtime.transport.close();
      runtime.transport = null;
    }
    if (!silent) clearSession();
    runtime.hostState = null;
    runtime.publicState = null;
    runtime.roomCode = "";
    runtime.isHost = false;
    runtime.isSharedScreen = false;
    runtime.connState = "idle";
    runtime.connLabel = "";
    runtime.pp = null;
    runtime.view = "home";
    if (!silent) {
      try {
        if (location.hash) history.replaceState(null, "", location.pathname + location.search);
      } catch (_e) {}
      render();
    }
  }

  /* ------------------------------------------------------------------------
     Client Actions (Work identically for Host-as-Player and Guest)
     ------------------------------------------------------------------------ */
  function actionAddCustomPrompt(text) {
    const clean = String(text || "").trim();
    if (!clean) return;
    if (runtime.isHost) {
      hostAddCustomPrompt(clean, runtime.profileName || "Host");
    } else if (runtime.transport) {
      runtime.transport.send("ADD_PROMPT", { text: clean, addedBy: runtime.profileName });
    }
    showToast("Soru havuza eklendi!", "success");
  }

  function actionAddTopic(topic) {
    const clean = String(topic || "").trim();
    if (!clean) return;
    if (runtime.isHost) {
      const list = generatePromptsForTopic(clean);
      for (const item of list) {
        if (!runtime.hostState.customPrompts.some((p) => p.text === item)) {
          runtime.hostState.customPrompts.unshift({
            id: uid("cp"),
            text: item,
            addedBy: runtime.profileName || "Sohbet",
          });
        }
      }
      hostSyncAndRender();
    } else if (runtime.transport) {
      runtime.transport.send("ADD_TOPIC", { topic: clean, addedBy: runtime.profileName });
    }
    showToast(`"${clean}" konusunda 4 soru eklendi!`, "success");
  }

  function actionPickPrompt(promptText, deckLabel) {
    if (runtime.isHost) {
      hostSelectPrompt(promptText, deckLabel);
    } else if (runtime.transport) {
      runtime.transport.send("PICK_PROMPT", {
        playerId: runtime.playerId,
        promptText,
        deckLabel,
      });
    }
  }

  function actionRerollPrompts() {
    if (runtime.isHost) {
      hostRerollCandidates();
    } else if (runtime.transport) {
      runtime.transport.send("REROLL_PROMPTS", { playerId: runtime.playerId });
    }
  }

  function actionSubmitAnswer(text) {
    const clean = String(text || "").trim();
    if (!clean) {
      showToast("Boş cevap gönderemezsin.", "error");
      return;
    }
    const nonce = uid("n");
    runtime.myAnswerDraft = clean;
    runtime.mySubmittedNonce = nonce;
    runtime.mySubmittedRound = runtime.publicState ? runtime.publicState.roundNumber : -1;

    if (runtime.isHost) {
      hostHandleSubmission(runtime.playerId, clean, nonce);
    } else if (runtime.transport) {
      const payload = { playerId: runtime.playerId, text: clean, nonce };
      runtime.transport.send("SUBMIT_ANSWER", payload);
      clearInterval(runtime.submitRetryTimer);
      runtime.submitRetryTimer = setInterval(() => {
        if (
          runtime.publicState &&
          runtime.publicState.phase === "writing" &&
          !runtime.publicState.round.submittedIds.includes(runtime.playerId)
        ) {
          runtime.transport.send("SUBMIT_ANSWER", payload);
        } else {
          clearInterval(runtime.submitRetryTimer);
          runtime.submitRetryTimer = null;
        }
      }, 2400);
      render();
    }
  }

  function actionSubmitVote(truthOptionId, bestOptionId, lockVote) {
    runtime.myTruthVote = truthOptionId !== undefined ? truthOptionId : runtime.myTruthVote;
    runtime.myBestVote = bestOptionId !== undefined ? bestOptionId : runtime.myBestVote;
    if (lockVote) {
      runtime.myVoteSubmitted = true;
      runtime.myVotedRound = runtime.publicState ? runtime.publicState.roundNumber : -1;
    }

    if (runtime.isHost) {
      hostHandleVote(runtime.playerId, runtime.myTruthVote, runtime.myBestVote);
    } else if (runtime.transport) {
      const payload = {
        playerId: runtime.playerId,
        truthOptionId: runtime.myTruthVote,
        bestOptionId: runtime.myBestVote,
      };
      runtime.transport.send("SUBMIT_VOTE", payload);
      if (lockVote && runtime.myTruthVote) {
        clearInterval(runtime.voteRetryTimer);
        runtime.voteRetryTimer = setInterval(() => {
          if (
            runtime.publicState &&
            runtime.publicState.phase === "voting" &&
            runtime.myTruthVote &&
            !runtime.publicState.round.votedIds.includes(runtime.playerId)
          ) {
            runtime.transport.send("SUBMIT_VOTE", payload);
          } else {
            clearInterval(runtime.voteRetryTimer);
            runtime.voteRetryTimer = null;
          }
        }, 2400);
      }
      render();
    }
  }

  /* ------------------------------------------------------------------------
     Pass & Play (Single Device) Engine
     ------------------------------------------------------------------------ */
  function startPassPlaySetup() {
    leaveRoom(true);
    runtime.view = "passplay";
    runtime.pp = {
      step: "setup", // "setup" | "prompt_pick" | "cover_write" | "write" | "cover_vote" | "vote" | "reveal" | "gameover"
      setupNames: ["", "", ""],
      decks: ALL_DECK_IDS.slice(),
      customPrompts: [],
      usedPromptTexts: [],
      focusBalancePoint: true,
      bestBluffBonus: true,
      players: [],
      stats: {},
      roundNumber: 0,
      focusOrder: [],
      round: null,
      turnQueue: [],
      currentTurnIdx: 0,
    };
    render();
  }

  function ppBeginGame() {
    const pp = runtime.pp;
    const names = pp.setupNames.map((n) => n.trim()).filter(Boolean);
    if (names.length < 3) {
      showToast("En az 3 oyuncu ismi gir.", "error");
      return;
    }
    pp.players = names.map((name, i) => ({
      id: uid("pp"),
      name,
      avatar: AVATARS[i % AVATARS.length],
      score: 0,
    }));
    pp.stats = {};
    pp.players.forEach((p) => {
      pp.stats[p.id] = createEmptyStats();
    });
    pp.roundNumber = 0;
    pp.usedPromptTexts = [];
    pp.focusOrder = shuffle(pp.players.map((p) => p.id));
    ppNextRound();
  }

  function ppGetCandidates(pp) {
    const fakeState = {
      settings: { decks: pp.decks },
      customPrompts: pp.customPrompts,
      usedPromptTexts: pp.usedPromptTexts,
    };
    return drawCandidatePrompts(fakeState, 3);
  }

  function ppNextRound() {
    const pp = runtime.pp;
    pp.roundNumber += 1;
    if (pp.focusOrder.length === 0) {
      pp.focusOrder = shuffle(pp.players.map((p) => p.id));
    }
    const focusId = pp.focusOrder.shift();
    pp.round = {
      number: pp.roundNumber,
      focusId,
      candidates: ppGetCandidates(pp),
      promptText: "",
      deckLabel: "",
      submissions: {},
      shuffledOptions: [],
      truthVotes: {},
      bestVotes: {},
      revealOptions: [],
      deltas: {},
      focusGotBalance: false,
      bestBluffWinnerIds: [],
    };
    pp.step = "prompt_pick";
    render();
  }

  function ppStartWriting(promptText, deckLabel) {
    const pp = runtime.pp;
    pp.round.promptText = promptText;
    pp.round.deckLabel = deckLabel;
    if (!pp.usedPromptTexts.includes(promptText)) pp.usedPromptTexts.push(promptText);
    // Focus player writes first so duplicate check works cleanly!
    pp.turnQueue = [
      pp.round.focusId,
      ...pp.players.filter((p) => p.id !== pp.round.focusId).map((p) => p.id),
    ];
    pp.currentTurnIdx = 0;
    pp.step = "cover_write";
    render();
  }

  function ppSubmitTurnAnswer(text) {
    const pp = runtime.pp;
    const pid = pp.turnQueue[pp.currentTurnIdx];
    const clean = String(text || "").trim().slice(0, 180);
    if (!clean) {
      showToast("Boş cevap gönderemezsin.", "error");
      return;
    }
    const norm = normalizeAnswer(clean);
    const isTruth = pid === pp.round.focusId;
    for (const sub of Object.values(pp.round.submissions)) {
      if (normalizeAnswer(sub.text) === norm) {
        showToast(
          sub.isTruth
            ? "Eyvah! Gerçek cevabı yakaladın, başka bir blöf uydur!"
            : "Bu cevap zaten yazılmış, farklı bir şey dene!",
          "error"
        );
        return;
      }
    }
    pp.round.submissions[pid] = { text: clean, isTruth };
    pp.currentTurnIdx += 1;
    if (pp.currentTurnIdx < pp.turnQueue.length) {
      pp.step = "cover_write";
    } else {
      pp.round.shuffledOptions = shuffle(
        Object.entries(pp.round.submissions).map(([authorId, sub]) => ({
          id: uid("opt"),
          authorId,
          text: sub.text,
          isTruth: sub.isTruth,
        }))
      );
      // Everyone except focus votes truth (focus can still vote best bluff if enabled)
      pp.turnQueue = pp.players.filter((p) => p.id !== pp.round.focusId).map((p) => p.id);
      if (pp.bestBluffBonus) pp.turnQueue.push(pp.round.focusId);
      pp.currentTurnIdx = 0;
      pp.step = "cover_vote";
    }
    render();
  }

  function ppSubmitTurnVote(truthOptionId, bestOptionId) {
    const pp = runtime.pp;
    const pid = pp.turnQueue[pp.currentTurnIdx];
    const isFocus = pid === pp.round.focusId;
    if (!isFocus) {
      if (!truthOptionId) {
        showToast("Önce gerçek olduğunu düşündüğün şıkkı seç.", "error");
        return;
      }
      pp.round.truthVotes[pid] = truthOptionId;
    }
    if (pp.bestBluffBonus && bestOptionId) {
      pp.round.bestVotes[pid] = bestOptionId;
    }

    pp.currentTurnIdx += 1;
    if (pp.currentTurnIdx < pp.turnQueue.length) {
      pp.step = "cover_vote";
    } else {
      ppComputeReveal();
    }
    render();
  }

  function ppComputeReveal() {
    const pp = runtime.pp;
    const r = pp.round;
    const deltas = {};
    pp.players.forEach((p) => (deltas[p.id] = 0));

    let truthGuessCount = 0;
    const bestCounts = {};
    if (pp.bestBluffBonus) {
      for (const optId of Object.values(r.bestVotes)) {
        const opt = r.shuffledOptions.find((o) => o.id === optId);
        if (opt && !opt.isTruth) {
          bestCounts[opt.authorId] = (bestCounts[opt.authorId] || 0) + 1;
          pp.stats[opt.authorId].bestBluffVotes += 1;
        }
      }
    }
    const maxBest = Math.max(0, ...Object.values(bestCounts));
    const bestWinners = maxBest > 0 ? Object.keys(bestCounts).filter((pid) => bestCounts[pid] === maxBest) : [];

    for (const [authorId, sub] of Object.entries(r.submissions || {})) {
      const st = ensurePlayerStats(pp, authorId);
      st.answersWritten += 1;
      st.totalCharsWritten += String(sub.text || "").trim().length;
    }

    r.revealOptions = r.shuffledOptions.map((opt) => {
      const voters = Object.entries(r.truthVotes)
        .filter(([_vid, oid]) => oid === opt.id)
        .map(([vid]) => vid);
      const bestVoters = Object.entries(r.bestVotes)
        .filter(([_vid, oid]) => oid === opt.id)
        .map(([vid]) => vid);

      if (voters.length === 1 && Object.keys(r.truthVotes).length >= 3) {
        ensurePlayerStats(pp, voters[0]).loneWolfVotes += 1;
      }

      if (opt.isTruth) {
        truthGuessCount = voters.length;
        voters.forEach((vid) => {
          deltas[vid] += 1;
          ensurePlayerStats(pp, vid).truthFound += 1;
        });
      } else if (voters.length > 0) {
        deltas[opt.authorId] += voters.length * 2;
        ensurePlayerStats(pp, opt.authorId).fooledCount += voters.length;
        voters.forEach((vid) => {
          ensurePlayerStats(pp, vid).fooledByOthers += 1;
        });
      }
      return { id: opt.id, text: opt.text, authorId: opt.authorId, isTruth: opt.isTruth, voters, bestVoters };
    });

    const ppFocusStats = ensurePlayerStats(pp, r.focusId);
    ppFocusStats.focusRounds += 1;
    ppFocusStats.focusSolvedTotal += truthGuessCount;
    if (truthGuessCount === 0) {
      ppFocusStats.focusUnsolved += 1;
    } else if (pp.focusBalancePoint) {
      deltas[r.focusId] += 1;
      r.focusGotBalance = true;
    }
    bestWinners.forEach((wid) => (deltas[wid] += 1));
    pp.players.forEach((p) => (p.score += deltas[p.id] || 0));

    r.deltas = deltas;
    r.bestBluffWinnerIds = bestWinners;
    pp.step = "reveal";
  }

  /* ------------------------------------------------------------------------
     Rendering Helpers
     ------------------------------------------------------------------------ */
  function updateTopbar() {
    const inGame = runtime.view !== "home";
    dom.topbar.classList.toggle("hidden", !inGame);
    dom.shell.classList.toggle("shared-screen", runtime.isSharedScreen);

    if (!inGame) return;

    if (runtime.view === "room") {
      dom.roomPill.textContent = runtime.roomCode;
      dom.roomPill.classList.remove("hidden");

      dom.connBadge.textContent = runtime.connLabel || "Bağlanıyor...";
      dom.connBadge.className =
        "conn-badge " +
        (runtime.connState === "connected" ? "ok" : runtime.connState === "error" ? "err" : "warn");
      dom.connBadge.classList.remove("hidden");

      const showScore = runtime.publicState && runtime.publicState.phase !== "lobby";
      dom.btnScoreboard.classList.toggle("hidden", !showScore);
      dom.btnLeave.classList.remove("hidden");
    } else if (runtime.view === "passplay") {
      dom.roomPill.textContent = "TEK CİHAZ";
      dom.roomPill.classList.remove("hidden");
      dom.connBadge.classList.add("hidden");
      const showScore = runtime.pp && runtime.pp.step !== "setup";
      dom.btnScoreboard.classList.toggle("hidden", !showScore);
      dom.btnLeave.classList.remove("hidden");
    }
  }

  function findPlayer(players, id) {
    return (players || []).find((p) => p.id === id) || { id, name: "Oyuncu", avatar: "👤", score: 0 };
  }

  function renderScoreListHtml(players, deltas) {
    const sorted = players.slice().sort((a, b) => b.score - a.score);
    return `
      <div class="score-list">
        ${sorted
          .map((p, idx) => {
            const delta = deltas ? deltas[p.id] || 0 : 0;
            return `
              <div class="score-row ${idx === 0 && p.score > 0 ? "rank-1" : ""}">
                <div class="score-left">
                  <span class="score-rank">#${idx + 1}</span>
                  <span>${escapeHtml(p.avatar)}</span>
                  <span>${escapeHtml(p.name)}</span>
                </div>
                <div class="score-right">
                  ${delta > 0 ? `<span class="score-delta">+${delta}</span>` : ""}
                  <span class="score-num">${p.score}</span>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  function deterministicHash(str) {
    let h = 2166136261;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  const FALLBACK_NICKNAMES = [
    { title: "Masanın Neşesi", desc: "Oyunun havasını yükseltti, iyi ki bu masadaydı" },
    { title: "Gizli Joker", desc: "Asıl büyük hamlesini bir dahaki oyuna sakladı" },
    { title: "Stratejik Gözlemci", desc: "Herkesi sessizce okudu, bir sonraki elde tehlikeli" },
    { title: "Kaos Mühendisi", desc: "Masaya tatlı bir şüphe tohumu ekti" },
    { title: "Sohbetin Ruhu", desc: "Bu akşamın en keyifli renklerinden biriydi" },
    { title: "Sürpriz Faktörü", desc: "Ne yazacağı hiç tahmin edilemeyen joker oyuncu" },
    { title: "Soğukkanlı Taktisyen", desc: "Hiç renk vermeden oyunu okudu" },
    { title: "Masadaki Dedektif", desc: "Her şıkkı ince ince süzdü, kolay lokma değil" },
    { title: "İyi Niyet Elçisi", desc: "Kimseyi kırmadan oyunu güzelleştirdi" },
    { title: "Gece Kuşu", desc: "Bu saatte bile enerjisini hiç düşürmedi" },
    { title: "Kulak Misafiri", desc: "Sohbetteki en küçük detayları bile kaçırmadı" },
    { title: "Buz Kıran", desc: "Ortamı ısıtan hamlelerle masayı hareketlendirdi" },
  ];

  function computeAwards(players, stats) {
    if (!players || players.length === 0) return [];
    const statOf = (p) => (stats && stats[p.id]) || {};
    const assigned = new Map(); // playerId -> { playerId, title, winner, desc }
    const usedTitles = new Set();

    const assignToBest = (title, scoreFn, minVal, descFn, preferLowest) => {
      let chosen = null;
      let chosenVal = null;
      for (const p of players) {
        if (assigned.has(p.id)) continue;
        const val = scoreFn(p, statOf(p));
        if (val === null || val === undefined || Number.isNaN(val)) continue;
        if (!preferLowest && val < minVal) continue;
        if (preferLowest && val <= 0) continue;
        if (
          chosen === null ||
          (preferLowest ? val < chosenVal : val > chosenVal) ||
          (val === chosenVal && p.score > chosen.score)
        ) {
          chosen = p;
          chosenVal = val;
        }
      }
      if (chosen && !usedTitles.has(title)) {
        usedTitles.add(title);
        assigned.set(chosen.id, {
          playerId: chosen.id,
          title,
          winner: `${chosen.avatar} ${chosen.name}`,
          desc: descFn(chosenVal, chosen, statOf(chosen)),
        });
      }
    };

    // 1. Primary stat-driven nicknames (each assigned to a distinct player)
    assignToBest(
      "Usta Yalancı",
      (_p, s) => s.fooledCount || 0,
      1,
      (v) => `${v} kişiyi blöfüne düşürdü`
    );
    assignToBest(
      "İnsan Sarrafı",
      (_p, s) => s.truthFound || 0,
      1,
      (v) => `${v} kez gerçek cevabı nokta atışı buldu`
    );
    assignToBest(
      "Masanın Senaristi",
      (_p, s) => s.bestBluffVotes || 0,
      1,
      (v) => `${v} kez "En İyi Blöf" yıldızı kaptı`
    );
    assignToBest(
      "Kapalı Kutu",
      (_p, s) => s.focusUnsolved || 0,
      1,
      (v) => `${v} turda kimse gerçek cevabını çözemedi`
    );
    assignToBest(
      "Temiz Kalp",
      (_p, s) => s.fooledByOthers || 0,
      1,
      (v) => `${v} kez arkadaşlarının blöfüne inandı`
    );
    assignToBest(
      "Açık Kitap",
      (_p, s) => s.focusSolvedTotal || 0,
      2,
      (v) => `Odak kişiyken ${v} kişi onu şıp diye tanıdı`
    );
    assignToBest(
      "Hızlı Kalem",
      (_p, s) => s.firstSubmitCount || 0,
      1,
      (v) => `${v} turda cevabını ilk gönderen oldu`
    );
    assignToBest(
      "Son Saniye Sanatçısı",
      (_p, s) => s.lastSubmitCount || 0,
      1,
      (v) => `${v} turda en son ama özenle düşünüp gönderdi`
    );
    assignToBest(
      "Roman Yazar",
      (_p, s) => (s.answersWritten > 0 ? Math.round(s.totalCharsWritten / s.answersWritten) : 0),
      34,
      (v) => `Ortalama ${v} karakterlik detaylı cevaplarla döktürdü`
    );
    assignToBest(
      "Az ve Öz",
      (_p, s) => (s.answersWritten > 0 ? Math.round(s.totalCharsWritten / s.answersWritten) : null),
      1,
      (v) => `Ortalama ${v} karakterle kısa ve net oynadı`,
      true
    );
    assignToBest(
      "Yalnız Kurt",
      (_p, s) => s.loneWolfVotes || 0,
      1,
      (v) => `${v} kez çoğunluktan bambaşka bir şık seçti`
    );
    assignToBest(
      "Sessiz Tehlike",
      (p) => p.score || 0,
      2,
      (v) => `Çaktırmadan ${v} puan topladı`
    );

    // 2. Guaranteed unique fallback nickname for EVERY remaining player (100% deterministic across phones)
    const remaining = players.filter((p) => !assigned.has(p.id));
    if (remaining.length > 0) {
      const seed = deterministicHash(players.map((p) => p.name).join("|"));
      const available = FALLBACK_NICKNAMES.filter((f) => !usedTitles.has(f.title));
      remaining.forEach((p, idx) => {
        const pick = available.length > 0
          ? available.splice((seed + deterministicHash(p.id) + idx) % available.length, 1)[0]
          : { title: `Efsane Oyuncu #${idx + 1}`, desc: "Bu gecenin unutulmaz masasında yerini aldı" };
        usedTitles.add(pick.title);
        assigned.set(p.id, {
          playerId: p.id,
          title: pick.title,
          winner: `${p.avatar} ${p.name}`,
          desc: pick.desc,
        });
      });
    }

    // Return ordered by final scoreboard rank so every player sees themselves clearly
    const sortedPlayers = players.slice().sort((a, b) => b.score - a.score);
    return sortedPlayers.map((p) => assigned.get(p.id)).filter(Boolean);
  }

  function renderRevealOptionsHtml(players, revealOptions, bestBluffWinnerIds) {
    return `
      <div class="options-list">
        ${revealOptions
          .map((opt, idx) => {
            const author = findPlayer(players, opt.authorId);
            const letter = LETTERS[idx] || idx + 1;
            const isBestWinner = (bestBluffWinnerIds || []).includes(opt.authorId) && !opt.isTruth;
            const cardCls = opt.isTruth
              ? "reveal-truth"
              : opt.voters.length > 0
              ? "reveal-bluff-hit"
              : "";

            const voterChips = opt.voters
              .map((vid) => {
                const vp = findPlayer(players, vid);
                return `<span class="voter-chip">${escapeHtml(vp.avatar)} ${escapeHtml(vp.name)}</span>`;
              })
              .join("");

            return `
              <div class="option-card ${cardCls}">
                <div class="option-top">
                  <span class="option-letter">${letter}</span>
                  <div class="option-body">
                    <div class="option-text">${escapeHtml(opt.text)}</div>
                  </div>
                </div>
                <div class="reveal-meta">
                  ${opt.isTruth ? `<span class="truth-pill">Gerçek Cevap</span>` : ""}
                  ${isBestWinner ? `<span class="best-pill">★ En İyi Blöf (+1)</span>` : ""}
                  <span class="author-badge">${escapeHtml(author.avatar)} ${escapeHtml(author.name)}</span>
                  ${
                    opt.voters.length > 0
                      ? `<div class="fooled-list">
                           <span>${opt.isTruth ? "Bilenler (+1):" : `Düşenler (+${opt.voters.length * 2}):`}</span>
                           ${voterChips}
                         </div>`
                      : `<span class="small-note">${opt.isTruth ? "Kimse bilemedi" : "Kimse düşmedi"}</span>`
                  }
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     View Renderers
     ------------------------------------------------------------------------ */
  function render() {
    updateTopbar();
    if (runtime.view === "home") {
      renderHome();
    } else if (runtime.view === "room") {
      renderRoom();
    } else if (runtime.view === "passplay") {
      renderPassPlay();
    }
  }

  function renderHome() {
    const avatarButtons = AVATARS.map(
      (av) =>
        `<button type="button" class="avatar-opt ${runtime.profileAvatar === av ? "selected" : ""}" data-avatar="${av}">${av}</button>`
    ).join("");

    dom.stage.innerHTML = `
      <section class="hero-header">
        <p class="hero-eyebrow">Yazılı Blöf &amp; Cümle Tamamlama</p>
        <h1 class="hero-title">Laf Aramızda</h1>
        <p class="hero-subtitle">
          Trivia yok, sıkıcı tanışma soruları yok. Sadece bugünkü sohbet, anlık tahminler ve inandırıcı blöfler.
        </p>
      </section>

      <section class="card">
        <div class="segmented-tabs" role="tablist">
          <button id="tab-create" type="button" class="seg-tab ${runtime.homeTab === "create" ? "active" : ""}" role="tab">
            Yeni Oda Kur
          </button>
          <button id="tab-join" type="button" class="seg-tab ${runtime.homeTab === "join" ? "active" : ""}" role="tab">
            Odaya Katıl
          </button>
        </div>

        ${
          runtime.homeTab === "join"
            ? `
              <div class="field">
                <label for="input-room-code">Oda Kodu</label>
                <input
                  id="input-room-code"
                  class="input input-code"
                  type="text"
                  maxlength="14"
                  autocomplete="off"
                  placeholder="Örn. KAHVE42"
                  value="${escapeHtml(runtime.joinCodeInput)}"
                />
              </div>
            `
            : ""
        }

        ${
          runtime.homeTab === "create" && runtime.sharedScreenCreate
            ? ""
            : `
              <div class="field">
                <label for="input-player-name">Adın / Takma Adın</label>
                <input
                  id="input-player-name"
                  class="input"
                  type="text"
                  maxlength="20"
                  autocomplete="nickname"
                  placeholder="Örn. Deniz"
                  value="${escapeHtml(runtime.profileName)}"
                />
              </div>

              <div class="field">
                <label>Simgen</label>
                <div class="avatar-grid">${avatarButtons}</div>
              </div>
            `
        }

        ${
          runtime.homeTab === "create"
            ? `
              <div class="toggle-row" style="margin-bottom: 14px;">
                <div class="toggle-text">
                  <span class="toggle-title">Ortak Ekran Modu (Laptop / TV)</span>
                  <span class="toggle-desc">Bu ekran sadece tahta olur, herkes telefonundan oynar.</span>
                </div>
                <label class="switch">
                  <input id="chk-shared-screen" type="checkbox" ${runtime.sharedScreenCreate ? "checked" : ""} />
                  <span class="switch-track"></span>
                </label>
              </div>
              <button id="btn-create-room" class="btn btn-primary btn-full" type="button">
                Odayı Kur &amp; QR Kodu Aç
              </button>
            `
            : `
              <button id="btn-join-room" class="btn btn-primary btn-full" type="button">
                Odaya Katıl
              </button>
            `
        }
      </section>

      <div class="divider-text">veya tek telefonla</div>

      <section class="card card-compact card-tinted">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;">
          <div>
            <div style="font-weight:700; font-size:0.96rem;">Tek Cihaz (Elden Ele) Modu</div>
            <div class="small-note">İnternetsiz veya bağlantısız: tek telefonu sırayla dolaştırıp oynayın.</div>
          </div>
          <button id="btn-start-passplay" class="btn btn-secondary btn-sm" type="button">
            Başlat
          </button>
        </div>
      </section>
    `;

    // Wire events
    document.getElementById("tab-create").addEventListener("click", () => {
      runtime.homeTab = "create";
      renderHome();
    });
    document.getElementById("tab-join").addEventListener("click", () => {
      runtime.homeTab = "join";
      renderHome();
    });

    const nameEl = document.getElementById("input-player-name");
    if (nameEl) {
      nameEl.addEventListener("input", (e) => {
        runtime.profileName = e.target.value;
      });
    }

    const codeEl = document.getElementById("input-room-code");
    if (codeEl) {
      codeEl.addEventListener("input", (e) => {
        runtime.joinCodeInput = e.target.value.toUpperCase();
      });
    }

    dom.stage.querySelectorAll(".avatar-opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        runtime.profileAvatar = btn.dataset.avatar;
        renderHome();
      });
    });

    const sharedChk = document.getElementById("chk-shared-screen");
    if (sharedChk) {
      sharedChk.addEventListener("change", (e) => {
        runtime.sharedScreenCreate = e.target.checked;
        renderHome();
      });
    }

    const btnCreate = document.getElementById("btn-create-room");
    if (btnCreate) {
      btnCreate.addEventListener("click", () => {
        const name = runtime.profileName.trim();
        if (!runtime.sharedScreenCreate && !name) {
          showToast("Önce adını yaz.", "error");
          return;
        }
        const roomCode = generateRoomCode();
        startRoom({
          isHost: true,
          roomCode,
          name: name || "Ortak Ekran",
          avatar: runtime.profileAvatar,
          isSharedScreen: runtime.sharedScreenCreate,
        });
      });
    }

    const btnJoin = document.getElementById("btn-join-room");
    if (btnJoin) {
      btnJoin.addEventListener("click", () => {
        const code = normalizeRoomCode(runtime.joinCodeInput);
        const name = runtime.profileName.trim();
        if (code.length < 3) {
          showToast("Geçerli bir oda kodu gir.", "error");
          return;
        }
        if (!name) {
          showToast("Önce adını yaz.", "error");
          return;
        }
        startRoom({
          isHost: false,
          roomCode: code,
          name,
          avatar: runtime.profileAvatar,
        });
      });
    }

    document.getElementById("btn-start-passplay").addEventListener("click", startPassPlaySetup);
  }

  function renderRoom() {
    const st = runtime.publicState;
    if (!st) {
      dom.stage.innerHTML = `
        <section class="card" style="text-align:center; padding: 34px 20px;">
          <p class="section-label">Oda ${escapeHtml(runtime.roomCode)}</p>
          <h2 class="card-title">Odaya bağlanılıyor...</h2>
          <p class="muted">
            Oda sahibinin ekranının açık olduğundan ve oda kodunun doğru olduğundan emin ol.
          </p>
          <div style="margin-top: 18px;">
            <button id="btn-retry-join" class="btn btn-secondary btn-sm" type="button">Tekrar Dene</button>
          </div>
        </section>
      `;
      document.getElementById("btn-retry-join").addEventListener("click", sendGuestJoin);
      return;
    }

    if (st.phase === "lobby") {
      renderRoomLobby(st);
    } else if (st.phase === "prompt_pick") {
      renderRoomPromptPick(st);
    } else if (st.phase === "writing") {
      renderRoomWriting(st);
    } else if (st.phase === "voting") {
      renderRoomVoting(st);
    } else if (st.phase === "reveal") {
      renderRoomReveal(st);
    } else if (st.phase === "gameover") {
      renderRoomGameOver(st);
    }
  }

  function renderRoomLobby(st) {
    const inviteUrl = getInviteUrl(st.roomCode);
    const qrSvg = renderQrSvg(inviteUrl);

    const playersHtml = st.players
      .map(
        (p) => `
          <span class="player-pill ${p.id === runtime.playerId ? "is-me" : ""}">
            <span>${escapeHtml(p.avatar)}</span>
            <span>${escapeHtml(p.name)}</span>
            ${p.isHost ? `<span class="pill-tag">Kurucu</span>` : ""}
            ${
              runtime.isHost && !p.isHost
                ? `<button type="button" class="pill-kick" data-kick="${p.id}" title="Çıkar">✕</button>`
                : ""
            }
          </span>
        `
      )
      .join("");

    const deckChips = Object.values(DECKS)
      .map((deck) => {
        const active = st.settings.decks.includes(deck.id);
        return `
          <button
            type="button"
            class="chip ${active ? "active" : ""}"
            data-deck="${deck.id}"
            ${runtime.isHost ? "" : "disabled"}
          >
            ${escapeHtml(deck.label)}
          </button>
        `;
      })
      .join("");

    const customListHtml = st.customPrompts.length
      ? `
        <div class="custom-prompt-list">
          ${st.customPrompts
            .map(
              (cp) => `
                <div class="custom-prompt-item">
                  <span>${escapeHtml(cp.text.replace(/\{X(?::[a-z]+)?\}/g, "[Kişi]"))}</span>
                  ${
                    runtime.isHost
                      ? `<button type="button" class="pill-kick" data-del-cp="${cp.id}" title="Sil">✕</button>`
                      : ""
                  }
                </div>
              `
            )
            .join("")}
        </div>
      `
      : `<p class="small-note" style="margin:6px 0 0;">Henüz özel soru eklenmedi. Yukarıdan bugünkü sohbetten bir konu yazabilirsin!</p>`;

    dom.stage.innerHTML = `
      <section class="card">
        <p class="section-label">Arkadaşlarını Davet Et</p>
        <div class="room-invite-box">
          <div class="qr-frame">${qrSvg}</div>
          <div class="invite-meta">
            <div class="small-note">Telefon kamerasıyla QR'ı okut veya kodu gir:</div>
            <div class="big-code">${escapeHtml(st.roomCode)}</div>
            <div class="btn-row">
              <button id="btn-copy-link" class="btn btn-secondary btn-sm" type="button">Linki Kopyala</button>
              <button id="btn-copy-code" class="btn btn-ghost btn-sm" type="button">Kodu Kopyala</button>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
          <p class="section-label" style="margin:0;">Masadakiler (${st.players.length})</p>
          ${st.players.length < 3 ? `<span class="small-note">En az 3 kişi gerekli</span>` : `<span class="small-note" style="color:var(--sage); font-weight:600;">Başlamaya hazır!</span>`}
        </div>
        <div class="player-grid">
          ${playersHtml || `<span class="small-note">Oyuncuların katılması bekleniyor...</span>`}
        </div>
      </section>

      <section class="card">
        <p class="section-label">Bugünkü Sohbetten Soru Üret (Herkes Ekleyebilir)</p>
        <p class="small-note" style="margin:0 0 10px;">
          Son 3-4 saatte konuştuğunuz bir konuyu yaz (örn. <em>İtalya tatili</em>, <em>kahve</em>, <em>iş mülakatı</em>) — o konudan anında 4 blöf sorusu oluşsun:
        </p>
        <div class="inline-add-row" style="margin-bottom:12px;">
          <input id="input-topic" class="input" type="text" maxlength="60" placeholder="Konuştuğumuz bir konu..." value="${escapeHtml(runtime.topicDraft)}" />
          <button id="btn-add-topic" class="btn btn-secondary btn-sm" type="button">+4 Soru</button>
        </div>

        <div class="inline-add-row">
          <input id="input-custom-prompt" class="input" type="text" maxlength="180" placeholder="Veya tam soru yaz (kişi yerine [X] koy)..." value="${escapeHtml(runtime.customPromptDraft)}" />
          <button id="btn-add-custom" class="btn btn-ghost btn-sm" type="button">Ekle</button>
        </div>
        ${customListHtml}
      </section>

      <section class="card">
        <p class="section-label">Oyun Ayarları</p>
        <div class="field">
          <label>Soru Desteleri (${getPromptPool(st).length} soru aktif)</label>
          <div class="chip-group">${deckChips}</div>
        </div>

        <div class="field">
          <label for="select-rounds">Tur Uzunluğu</label>
          <select id="select-rounds" class="select" ${runtime.isHost ? "" : "disabled"}>
            <option value="once" ${st.settings.roundsMode === "once" ? "selected" : ""}>Herkes 1 kez odak kişi olsun</option>
            <option value="twice" ${st.settings.roundsMode === "twice" ? "selected" : ""}>Herkes 2 kez odak kişi olsun</option>
            <option value="free" ${st.settings.roundsMode === "free" ? "selected" : ""}>Serbest (İstediğimiz zaman bitiririz)</option>
          </select>
        </div>

        <div class="toggle-row">
          <div class="toggle-text">
            <span class="toggle-title">En İyi Blöf Bonusu (+1)</span>
            <span class="toggle-desc">Doğru olmasa da en komik/yaratıcı cevaba ekstra oylama.</span>
          </div>
          <label class="switch">
            <input id="chk-best-bluff" type="checkbox" ${st.settings.bestBluffBonus ? "checked" : ""} ${runtime.isHost ? "" : "disabled"} />
            <span class="switch-track"></span>
          </label>
        </div>

        <div class="toggle-row">
          <div class="toggle-text">
            <span class="toggle-title">Odak Kişi Denge Puanı (+1)</span>
            <span class="toggle-desc">En az 1 kişi gerçeği bulursa odak kişi de +1 alır.</span>
          </div>
          <label class="switch">
            <input id="chk-focus-bal" type="checkbox" ${st.settings.focusBalancePoint ? "checked" : ""} ${runtime.isHost ? "" : "disabled"} />
            <span class="switch-track"></span>
          </label>
        </div>

        ${
          runtime.isHost
            ? `
              <div style="margin-top:16px;">
                <button id="btn-start-game" class="btn btn-primary btn-full" type="button" ${st.players.length < 3 ? "disabled" : ""}>
                  Oyunu Başlat (${st.players.length} Oyuncu)
                </button>
              </div>
            `
            : `<p class="small-note" style="text-align:center; margin:14px 0 0;">Oda kurucusu oyunu başlattığında otomatik geçeceksin.</p>`
        }
      </section>
    `;

    // Wire lobby events
    document.getElementById("btn-copy-link").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(inviteUrl);
        showToast("Oda linki kopyalandı!", "success");
      } catch (_e) {
        showToast("Link: " + inviteUrl);
      }
    });

    document.getElementById("btn-copy-code").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(st.roomCode);
        showToast("Oda kodu kopyalandı!", "success");
      } catch (_e) {
        showToast("Kod: " + st.roomCode);
      }
    });

    const topicInput = document.getElementById("input-topic");
    topicInput.addEventListener("input", (e) => (runtime.topicDraft = e.target.value));
    document.getElementById("btn-add-topic").addEventListener("click", () => {
      if (!runtime.topicDraft.trim()) return;
      actionAddTopic(runtime.topicDraft);
      runtime.topicDraft = "";
      topicInput.value = "";
    });

    const cpInput = document.getElementById("input-custom-prompt");
    cpInput.addEventListener("input", (e) => (runtime.customPromptDraft = e.target.value));
    document.getElementById("btn-add-custom").addEventListener("click", () => {
      if (!runtime.customPromptDraft.trim()) return;
      actionAddCustomPrompt(runtime.customPromptDraft);
      runtime.customPromptDraft = "";
      cpInput.value = "";
    });

    if (runtime.isHost) {
      dom.stage.querySelectorAll("[data-kick]").forEach((btn) => {
        btn.addEventListener("click", () => {
          runtime.hostState.players = runtime.hostState.players.filter((p) => p.id !== btn.dataset.kick);
          hostSyncAndRender();
        });
      });

      dom.stage.querySelectorAll("[data-del-cp]").forEach((btn) => {
        btn.addEventListener("click", () => {
          runtime.hostState.customPrompts = runtime.hostState.customPrompts.filter((c) => c.id !== btn.dataset.delCp);
          hostSyncAndRender();
        });
      });

      dom.stage.querySelectorAll("[data-deck]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.deck;
          const decks = runtime.hostState.settings.decks;
          if (decks.includes(id)) {
            if (decks.length === 1 && runtime.hostState.customPrompts.length === 0) {
              showToast("En az bir deste seçili olmalı.", "error");
              return;
            }
            runtime.hostState.settings.decks = decks.filter((d) => d !== id);
          } else {
            runtime.hostState.settings.decks = [...decks, id];
          }
          hostSyncAndRender();
        });
      });

      document.getElementById("select-rounds").addEventListener("change", (e) => {
        runtime.hostState.settings.roundsMode = e.target.value;
        hostSyncAndRender();
      });
      document.getElementById("chk-best-bluff").addEventListener("change", (e) => {
        runtime.hostState.settings.bestBluffBonus = e.target.checked;
        hostSyncAndRender();
      });
      document.getElementById("chk-focus-bal").addEventListener("change", (e) => {
        runtime.hostState.settings.focusBalancePoint = e.target.checked;
        hostSyncAndRender();
      });
      document.getElementById("btn-start-game").addEventListener("click", hostStartGame);
    }
  }

  function renderRoomPromptPick(st) {
    const r = st.round;
    const focus = findPlayer(st.players, r.focusId);
    const canPick = runtime.playerId === r.focusId || runtime.isHost;
    const roundStr = st.totalPlannedRounds > 0 ? `TUR ${r.number} / ${st.totalPlannedRounds}` : `TUR ${r.number}`;

    if (!canPick) {
      dom.stage.innerHTML = `
        <section class="card" style="text-align:center; padding: 34px 20px;">
          <p class="round-counter">${roundStr}</p>
          <div style="font-size:2.6rem; margin: 10px 0 6px;">${escapeHtml(focus.avatar)}</div>
          <h2 class="card-title">Bu turun odak kişisi: ${escapeHtml(focus.name)}</h2>
          <p class="muted">${escapeHtml(focus.name)} şimdi bu turun sorusunu seçiyor...</p>
        </section>
      `;
      return;
    }

    const candHtml = r.candidates
      .map(
        (c, i) => `
          <button type="button" class="candidate-card" data-cand="${i}">
            <span class="cand-tag">${escapeHtml(c.deckLabel)}</span>
            ${formatPromptHtml(c.text, focus.name)}
          </button>
        `
      )
      .join("");

    dom.stage.innerHTML = `
      <section class="card">
        <div class="round-meta-bar">
          <span class="round-counter">${roundStr}</span>
          <span class="role-badge focus">${escapeHtml(focus.avatar)} Odak: ${escapeHtml(focus.name)}</span>
        </div>
        <h2 class="card-title">Bu turun sorusunu seç</h2>
        <p class="muted" style="margin:0 0 14px;">
          ${runtime.playerId === r.focusId ? "Hoşuna giden soruya dokun, ya da anlık bir soru yaz:" : `${escapeHtml(focus.name)} yerine sen de seçebilirsin:`}
        </p>

        <div class="options-list" style="margin-bottom:14px;">
          ${candHtml}
        </div>

        <div class="btn-row">
          <button id="btn-reroll" class="btn btn-secondary btn-sm" type="button">↻ Başka Sorular Getir</button>
          <button id="btn-toggle-custom-round" class="btn btn-ghost btn-sm" type="button">✎ Kendi Sorunu Yaz</button>
        </div>

        ${
          runtime.promptWriteMode
            ? `
              <div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--border);">
                <div class="field">
                  <label for="input-round-custom">Bu tur için özel soru (${escapeHtml(focus.name)} hakkında)</label>
                  <textarea id="input-round-custom" class="textarea" rows="2" placeholder="Örn. Az önce konuştuğumuz konuda ${escapeHtml(focus.name)} aslında şunu düşünüyordu: ___"></textarea>
                </div>
                <button id="btn-use-round-custom" class="btn btn-primary btn-full btn-sm" type="button">Bu Soruyla Başla</button>
              </div>
            `
            : ""
        }
      </section>
    `;

    dom.stage.querySelectorAll("[data-cand]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const c = r.candidates[Number(btn.dataset.cand)];
        if (c) actionPickPrompt(c.text, c.deckLabel);
      });
    });

    document.getElementById("btn-reroll").addEventListener("click", actionRerollPrompts);
    document.getElementById("btn-toggle-custom-round").addEventListener("click", () => {
      runtime.promptWriteMode = !runtime.promptWriteMode;
      renderRoomPromptPick(st);
    });

    const useCustom = document.getElementById("btn-use-round-custom");
    if (useCustom) {
      useCustom.addEventListener("click", () => {
        const val = document.getElementById("input-round-custom").value.trim();
        if (!val) {
          showToast("Önce soruyu yaz.", "error");
          return;
        }
        actionPickPrompt(val, "Anlık Özel Soru");
      });
    }
  }

  function renderRoomWriting(st) {
    const r = st.round;
    const focus = findPlayer(st.players, r.focusId);
    const isFocus = runtime.playerId === r.focusId;
    const isSubmitted =
      r.submittedIds.includes(runtime.playerId) ||
      (runtime.mySubmittedRound === r.number && Boolean(runtime.mySubmittedNonce));
    const roundStr = st.totalPlannedRounds > 0 ? `TUR ${r.number} / ${st.totalPlannedRounds}` : `TUR ${r.number}`;

    const statusPills = st.players
      .map((p) => {
        const done = r.submittedIds.includes(p.id);
        return `
          <span class="player-pill ${done ? "done" : "waiting"}">
            <span>${escapeHtml(p.avatar)}</span>
            <span>${escapeHtml(p.name)}</span>
            <span>${done ? "✓" : "…"}</span>
          </span>
        `;
      })
      .join("");

    const roleBadge = runtime.isSharedScreen
      ? `<span class="role-badge neutral">Ortak Ekran</span>`
      : isFocus
      ? `<span class="role-badge focus">Odak Kişi Sensin</span>`
      : `<span class="role-badge bluff">Blöf Zamanı</span>`;

    dom.stage.innerHTML = `
      <div class="round-meta-bar">
        <span class="round-counter">${roundStr}</span>
        ${roleBadge}
      </div>

      <section class="prompt-card">
        <span class="prompt-deck-tag">${escapeHtml(r.deckLabel)}</span>
        <p class="prompt-text">${formatPromptHtml(r.promptText, focus.name)}</p>
      </section>

      ${
        runtime.isSharedScreen
          ? `
            <section class="card">
              <p class="section-label">Herkes telefonundan yazıyor (${r.submittedIds.length}/${st.players.length})</p>
              <div class="player-grid">${statusPills}</div>
              ${
                r.submittedIds.includes(r.focusId) && r.submittedIds.length >= 2
                  ? `<div style="margin-top:16px;"><button id="btn-force-vote" class="btn btn-secondary btn-sm" type="button">Eksiklere Rağmen Oylamaya Geç</button></div>`
                  : ""
              }
            </section>
          `
          : isSubmitted
          ? `
            <section class="card" style="text-align:center;">
              <h2 class="card-title" style="color:var(--sage);">Cevabın alındı ✓</h2>
              <p class="muted" style="margin:0 0 14px;">Diğerleri yazmayı bitirince şıklar otomatik açılacak.</p>
              <div class="player-grid" style="justify-content:center;">${statusPills}</div>
              ${
                runtime.isHost && r.submittedIds.includes(r.focusId) && r.submittedIds.length >= 2
                  ? `<div style="margin-top:16px;"><button id="btn-force-vote" class="btn btn-secondary btn-sm" type="button">Beklemeden Oylamaya Geç</button></div>`
                  : ""
              }
            </section>
          `
          : `
            <section class="card">
              <p class="muted" style="margin:0 0 10px;">
                ${
                  isFocus
                    ? "Kendi <strong>gerçek cevabını</strong> yaz. Çok bariz olmasın ama seni bilenler yakalayabilsin!"
                    : `<strong>${escapeHtml(focus.name)}</strong> gibi düşün! Diğerlerini kandıracak inandırıcı bir sahte cevap uydur.`
                }
              </p>
              <div class="field" style="margin-bottom:6px;">
                <textarea
                  id="input-answer"
                  class="textarea"
                  maxlength="180"
                  placeholder="${isFocus ? "Gerçek cevabın..." : `${escapeHtml(focus.name)} ne yazmış olabilir?`}"
                >${escapeHtml(runtime.myAnswerDraft)}</textarea>
                <div id="char-count" class="char-count">${runtime.myAnswerDraft.length}/180</div>
              </div>
              <button id="btn-submit-answer" class="btn ${isFocus ? "btn-sage" : "btn-primary"} btn-full" type="button">
                ${isFocus ? "Gerçek Cevabımı Gönder" : "Blöfümü Gönder"}
              </button>
            </section>
          `
      }
    `;

    const ansEl = document.getElementById("input-answer");
    if (ansEl) {
      ansEl.addEventListener("input", (e) => {
        runtime.myAnswerDraft = e.target.value;
        const cc = document.getElementById("char-count");
        if (cc) cc.textContent = `${e.target.value.length}/180`;
      });
      document.getElementById("btn-submit-answer").addEventListener("click", () => {
        actionSubmitAnswer(ansEl.value);
      });
    }

    const forceBtn = document.getElementById("btn-force-vote");
    if (forceBtn) {
      forceBtn.addEventListener("click", hostBeginVoting);
    }
  }

  function renderRoomVoting(st) {
    const r = st.round;
    const focus = findPlayer(st.players, r.focusId);
    const isFocus = runtime.playerId === r.focusId;
    const expectedVoters = st.players.filter((p) => p.id !== r.focusId);
    const hasVotedTruth =
      r.votedIds.includes(runtime.playerId) ||
      (runtime.myVoteSubmitted && runtime.myVotedRound === r.number && Boolean(runtime.myTruthVote));
    const roundStr = st.totalPlannedRounds > 0 ? `TUR ${r.number} / ${st.totalPlannedRounds}` : `TUR ${r.number}`;

    const optionsHtml = r.options
      .map((opt, idx) => {
        const letter = LETTERS[idx] || idx + 1;
        const isMine = !runtime.isSharedScreen && runtime.mySubmittedNonce && opt.nonce === runtime.mySubmittedNonce;
        const pickedTruth = runtime.myTruthVote === opt.id;
        const pickedBest = runtime.myBestVote === opt.id;

        const canVoteTruth = !runtime.isSharedScreen && !isFocus && !isMine && !hasVotedTruth;
        const canVoteBest = !runtime.isSharedScreen && st.settings.bestBluffBonus && !isMine && (!hasVotedTruth || isFocus);

        return `
          <div class="option-card ${isMine ? "is-mine" : ""} ${pickedTruth ? "selected-truth" : ""}">
            <div class="option-top">
              <span class="option-letter">${letter}</span>
              <div class="option-body">
                <div class="option-text">${escapeHtml(opt.text)}</div>
              </div>
            </div>
            ${
              runtime.isSharedScreen
                ? ""
                : `
                  <div class="option-actions">
                    ${
                      isMine
                        ? `<span class="small-note">${isFocus ? "Senin gerçek cevabın" : "Senin blöfün (oy veremezsin)"}</span>`
                        : hasVotedTruth && !isFocus
                        ? `<span class="small-note">${pickedTruth ? "✓ Gerçek cevap olarak seçtin" : pickedBest ? "★ En İyi Blöf seçimin" : "Oyun kilitlendi"}</span>`
                        : `
                          <div style="display:flex; gap:8px; flex-wrap:wrap;">
                            ${
                              canVoteTruth
                                ? `<button type="button" class="vote-btn ${pickedTruth ? "active-truth" : ""}" data-pick-truth="${opt.id}">
                                     ${pickedTruth ? "✓ Gerçek Bu" : "Gerçek Cevap Bu"}
                                   </button>`
                                : ""
                            }
                            ${
                              canVoteBest
                                ? `<button type="button" class="vote-btn ${pickedBest ? "active-best" : ""}" data-pick-best="${opt.id}">
                                     ${pickedBest ? "★ En İyi Blöf" : "☆ En İyi Blöf"}
                                   </button>`
                                : ""
                            }
                          </div>
                        `
                    }
                  </div>
                `
            }
          </div>
        `;
      })
      .join("");

    const voterStatusHtml = expectedVoters
      .map((p) => {
        const done = r.votedIds.includes(p.id);
        return `
          <span class="player-pill ${done ? "done" : "waiting"}">
            <span>${escapeHtml(p.avatar)}</span>
            <span>${escapeHtml(p.name)}</span>
            <span>${done ? "✓" : "…"}</span>
          </span>
        `;
      })
      .join("");

    dom.stage.innerHTML = `
      <div class="round-meta-bar">
        <span class="round-counter">${roundStr} · OYLAMA</span>
        <span class="role-badge ${isFocus ? "focus" : "neutral"}">
          ${escapeHtml(focus.avatar)} ${escapeHtml(focus.name)}
        </span>
      </div>

      <section class="prompt-card">
        <span class="prompt-deck-tag">${escapeHtml(r.deckLabel)}</span>
        <p class="prompt-text">${formatPromptHtml(r.promptText, focus.name)}</p>
      </section>

      <div class="info-banner">
        ${
          runtime.isSharedScreen
            ? "Şıklar açıldı! Masada 30 saniye tartışıp herkes telefonundan gerçek cevabı seçsin."
            : isFocus
            ? `İşte senin hakkında uydurulanlar! ${st.settings.bestBluffBonus ? "İstersen favori blöfüne ☆ verebilirsin — ama belli etme!" : "Belli etmeden masadakilerin tahminlerini izle!"}`
            : hasVotedTruth
            ? "Oyun kaydedildi ✓ Diğer oyuncular bitirince maskeler düşecek."
            : `Hangisi <strong>${escapeHtml(focus.name)}</strong> tarafından yazılan gerçek cevap? Seçimini yapıp gönder!`
        }
      </div>

      <div class="options-list">
        ${optionsHtml}
      </div>

      ${
        !runtime.isSharedScreen && !isFocus && !hasVotedTruth
          ? `
            <button id="btn-confirm-vote" class="btn btn-primary btn-full" type="button" ${runtime.myTruthVote ? "" : "disabled"}>
              ${runtime.myTruthVote ? "Oyumu Gönder" : "Önce Gerçek Cevabı Seç"}
            </button>
          `
          : ""
      }

      <section class="card card-compact">
        <p class="section-label">Oy Durumu (${r.votedIds.length}/${expectedVoters.length})</p>
        <div class="player-grid">${voterStatusHtml}</div>
        ${
          runtime.isHost
            ? `<div style="margin-top:14px;"><button id="btn-force-reveal" class="btn btn-secondary btn-sm" type="button">Sonuçları Şimdi Aç</button></div>`
            : ""
        }
      </section>
    `;

    dom.stage.querySelectorAll("[data-pick-truth]").forEach((btn) => {
      btn.addEventListener("click", () => {
        runtime.myTruthVote = btn.dataset.pickTruth;
        renderRoomVoting(st);
      });
    });

    dom.stage.querySelectorAll("[data-pick-best]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const oid = btn.dataset.pickBest;
        runtime.myBestVote = runtime.myBestVote === oid ? null : oid;
        if (isFocus) {
          actionSubmitVote(null, runtime.myBestVote, false);
          showToast(runtime.myBestVote ? "Favori blöfün kaydedildi ★" : "Favori blöf seçimi kaldırıldı.");
        }
        renderRoomVoting(st);
      });
    });

    const confirmBtn = document.getElementById("btn-confirm-vote");
    if (confirmBtn) {
      confirmBtn.addEventListener("click", () => {
        if (!runtime.myTruthVote) return;
        actionSubmitVote(runtime.myTruthVote, runtime.myBestVote, true);
      });
    }

    const forceReveal = document.getElementById("btn-force-reveal");
    if (forceReveal) {
      forceReveal.addEventListener("click", hostRevealRound);
    }
  }

  function renderRoomReveal(st) {
    const r = st.round;
    const focus = findPlayer(st.players, r.focusId);
    const isLastPlanned = st.totalPlannedRounds > 0 && r.number >= st.totalPlannedRounds;

    dom.stage.innerHTML = `
      <div class="round-meta-bar">
        <span class="round-counter">TUR ${r.number} · MASKELER DÜŞTÜ</span>
        <span class="role-badge focus">${escapeHtml(focus.avatar)} ${escapeHtml(focus.name)}</span>
      </div>

      <section class="prompt-card">
        <span class="prompt-deck-tag">${escapeHtml(r.deckLabel)}</span>
        <p class="prompt-text">${formatPromptHtml(r.promptText, focus.name)}</p>
      </section>

      ${renderRevealOptionsHtml(st.players, r.revealOptions, r.bestBluffWinnerIds)}

      ${
        r.focusGotBalance
          ? `<div class="info-banner" style="background:var(--sage-soft); border-color:var(--sage-border); color:var(--sage);">
               ${escapeHtml(focus.avatar)} <strong>${escapeHtml(focus.name)}</strong>, cevabını bilen çıktığı için <strong>+1 denge puanı</strong> kazandı!
             </div>`
          : ""
      }

      <section class="card">
        <p class="section-label">Skor Tablosu</p>
        ${renderScoreListHtml(st.players, r.deltas)}
        ${
          runtime.isHost
            ? `
              <div class="btn-row" style="margin-top:16px;">
                <button id="btn-next-round" class="btn btn-primary" type="button">
                  ${isLastPlanned ? "Final Sonuçlarını Göster" : "Sonraki Tur →"}
                </button>
                ${
                  !isLastPlanned
                    ? `<button id="btn-end-game" class="btn btn-ghost btn-sm" type="button">Oyunu Bitir</button>`
                    : ""
                }
              </div>
            `
            : `<p class="small-note" style="text-align:center; margin:14px 0 0;">Oda kurucusu sonraki tura geçince devam edeceğiz.</p>`
        }
      </section>
    `;

    if (runtime.isHost) {
      document.getElementById("btn-next-round").addEventListener("click", hostAdvanceToPromptPick);
      const endBtn = document.getElementById("btn-end-game");
      if (endBtn) {
        endBtn.addEventListener("click", () => {
          runtime.hostState.phase = "gameover";
          runtime.hostState.round = null;
          hostSyncAndRender();
        });
      }
    }
  }

  function renderRoomGameOver(st) {
    const sorted = st.players.slice().sort((a, b) => b.score - a.score);
    const champ = sorted[0];
    const awards = computeAwards(st.players, st.stats);

    dom.stage.innerHTML = `
      <section class="card" style="text-align:center; padding: 28px 20px;">
        <p class="hero-eyebrow">Oyun Bitti</p>
        <div style="font-size:3rem; margin-bottom:6px;">${champ ? escapeHtml(champ.avatar) : "🏆"}</div>
        <h1 class="card-title" style="font-size:1.8rem;">
          ${champ ? `${escapeHtml(champ.name)} Gecenin Lideri!` : "Harika Oyundu!"}
        </h1>
        <p class="muted" style="margin:0;">${champ ? `${champ.score} puanla zirvede.` : ""}</p>
      </section>

      ${
        awards.length
          ? `
            <section class="card">
              <p class="section-label">Gecenin Lakapları (Herkese Özel)</p>
              <div class="awards-grid">
                ${awards
                  .map(
                    (a) => `
                      <div class="award-tile ${a.playerId === runtime.playerId ? "is-me" : ""}">
                        <div class="award-title">${escapeHtml(a.title)}</div>
                        <div class="award-winner">${escapeHtml(a.winner)}</div>
                        <div class="small-note">${escapeHtml(a.desc)}</div>
                      </div>
                    `
                  )
                  .join("")}
              </div>
            </section>
          `
          : ""
      }

      <section class="card">
        <p class="section-label">Final Skor Tablosu</p>
        ${renderScoreListHtml(st.players)}
        ${
          runtime.isHost
            ? `
              <div class="btn-row" style="margin-top:16px;">
                <button id="btn-play-again" class="btn btn-primary" type="button">Aynı Grupla Yeni Oyun</button>
                <button id="btn-back-lobby" class="btn btn-secondary" type="button">Lobiye Dön</button>
              </div>
            `
            : `<p class="small-note" style="text-align:center; margin:14px 0 0;">Oda kurucusu yeni oyun başlatabilir.</p>`
        }
      </section>
    `;

    if (runtime.isHost) {
      document.getElementById("btn-play-again").addEventListener("click", hostStartGame);
      document.getElementById("btn-back-lobby").addEventListener("click", () => {
        runtime.hostState.phase = "lobby";
        runtime.hostState.round = null;
        hostSyncAndRender();
      });
    }
  }

  /* ------------------------------------------------------------------------
     Pass & Play Renderer
     ------------------------------------------------------------------------ */
  function renderPassPlay() {
    const pp = runtime.pp;
    if (!pp) return;

    if (pp.step === "setup") {
      const inputsHtml = pp.setupNames
        .map(
          (val, idx) => `
            <div class="inline-add-row" style="margin-bottom:8px;">
              <input class="input pp-name-input" data-idx="${idx}" type="text" maxlength="20" placeholder="${idx + 1}. Oyuncu adı" value="${escapeHtml(val)}" />
              ${
                pp.setupNames.length > 3
                  ? `<button type="button" class="btn btn-ghost btn-sm pp-del-name" data-idx="${idx}">✕</button>`
                  : ""
              }
            </div>
          `
        )
        .join("");

      const deckChips = Object.values(DECKS)
        .map(
          (d) => `
            <button type="button" class="chip ${pp.decks.includes(d.id) ? "active" : ""}" data-pp-deck="${d.id}">
              ${escapeHtml(d.label)}
            </button>
          `
        )
        .join("");

      dom.stage.innerHTML = `
        <section class="card">
          <p class="section-label">Tek Cihaz (Elden Ele) Kurulum</p>
          <h2 class="card-title">Kimler oynuyor?</h2>
          <p class="muted" style="margin:0 0 14px;">Sırası gelen kişi ekranı gizlice görüp cevabını yazar, sonra telefonu sıradakine verir.</p>
          ${inputsHtml}
          <button id="pp-add-player" class="btn btn-ghost btn-sm" type="button" style="margin-bottom:16px;">+ Oyuncu Ekle</button>

          <div class="field">
            <label>Soru Desteleri</label>
            <div class="chip-group">${deckChips}</div>
          </div>

          <div class="field">
            <label>Bugünkü Sohbetten Konu Ekle (Opsiyonel)</label>
            <div class="inline-add-row">
              <input id="pp-topic" class="input" type="text" placeholder="Örn. kahve, tatil planı..." />
              <button id="pp-add-topic" class="btn btn-secondary btn-sm" type="button">+4 Soru</button>
            </div>
            ${pp.customPrompts.length ? `<span class="small-note">${pp.customPrompts.length} özel soru eklendi.</span>` : ""}
          </div>

          <button id="pp-start" class="btn btn-primary btn-full" type="button">Oyunu Başlat</button>
        </section>
      `;

      dom.stage.querySelectorAll(".pp-name-input").forEach((inp) => {
        inp.addEventListener("input", (e) => {
          pp.setupNames[Number(inp.dataset.idx)] = e.target.value;
        });
      });
      dom.stage.querySelectorAll(".pp-del-name").forEach((btn) => {
        btn.addEventListener("click", () => {
          pp.setupNames.splice(Number(btn.dataset.idx), 1);
          renderPassPlay();
        });
      });
      document.getElementById("pp-add-player").addEventListener("click", () => {
        if (pp.setupNames.length >= 12) return;
        pp.setupNames.push("");
        renderPassPlay();
      });
      dom.stage.querySelectorAll("[data-pp-deck]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.ppDeck;
          if (pp.decks.includes(id)) {
            if (pp.decks.length === 1 && pp.customPrompts.length === 0) return;
            pp.decks = pp.decks.filter((d) => d !== id);
          } else {
            pp.decks.push(id);
          }
          renderPassPlay();
        });
      });
      document.getElementById("pp-add-topic").addEventListener("click", () => {
        const val = document.getElementById("pp-topic").value.trim();
        if (!val) return;
        generatePromptsForTopic(val).forEach((t) => pp.customPrompts.unshift({ id: uid("cp"), text: t }));
        showToast(`"${val}" için 4 soru eklendi!`, "success");
        renderPassPlay();
      });
      document.getElementById("pp-start").addEventListener("click", ppBeginGame);
      return;
    }

    const r = pp.round;
    const focus = r ? findPlayer(pp.players, r.focusId) : null;

    if (pp.step === "prompt_pick") {
      dom.stage.innerHTML = `
        <section class="card">
          <div class="round-meta-bar">
            <span class="round-counter">TUR ${r.number}</span>
            <span class="role-badge focus">${escapeHtml(focus.avatar)} Odak: ${escapeHtml(focus.name)}</span>
          </div>
          <h2 class="card-title">Bu turun sorusunu seçin</h2>
          <div class="options-list" style="margin:14px 0;">
            ${r.candidates
              .map(
                (c, i) => `
                  <button type="button" class="candidate-card" data-pp-cand="${i}">
                    <span class="cand-tag">${escapeHtml(c.deckLabel)}</span>
                    ${formatPromptHtml(c.text, focus.name)}
                  </button>
                `
              )
              .join("")}
          </div>
          <button id="pp-reroll" class="btn btn-secondary btn-sm" type="button">↻ Başka Sorular Getir</button>
        </section>
      `;
      dom.stage.querySelectorAll("[data-pp-cand]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const c = r.candidates[Number(btn.dataset.ppCand)];
          ppStartWriting(c.text, c.deckLabel);
        });
      });
      document.getElementById("pp-reroll").addEventListener("click", () => {
        r.candidates = ppGetCandidates(pp);
        renderPassPlay();
      });
      return;
    }

    if (pp.step === "cover_write" || pp.step === "cover_vote") {
      const current = findPlayer(pp.players, pp.turnQueue[pp.currentTurnIdx]);
      const isWrite = pp.step === "cover_write";
      dom.stage.innerHTML = `
        <section class="card privacy-cover">
          <p class="section-label">TUR ${r.number} · ${isWrite ? "YAZMA SIRASI" : "OYLAMA SIRASI"}</p>
          <div class="privacy-avatar">${escapeHtml(current.avatar)}</div>
          <h2 class="card-title">Telefonu ${escapeHtml(current.name)} alsın</h2>
          <p class="muted" style="margin:0 0 22px;">Diğerleri ekrana bakmasın!</p>
          <button id="pp-ready" class="btn btn-primary btn-full" type="button">
            Ben ${escapeHtml(current.name)}, Hazırım
          </button>
        </section>
      `;
      document.getElementById("pp-ready").addEventListener("click", () => {
        pp.step = isWrite ? "write" : "vote";
        runtime.myTruthVote = null;
        runtime.myBestVote = null;
        renderPassPlay();
      });
      return;
    }

    if (pp.step === "write") {
      const current = findPlayer(pp.players, pp.turnQueue[pp.currentTurnIdx]);
      const isFocus = current.id === r.focusId;
      dom.stage.innerHTML = `
        <div class="round-meta-bar">
          <span class="round-counter">TUR ${r.number}</span>
          <span class="role-badge ${isFocus ? "focus" : "bluff"}">${escapeHtml(current.avatar)} ${escapeHtml(current.name)}</span>
        </div>
        <section class="prompt-card">
          <span class="prompt-deck-tag">${escapeHtml(r.deckLabel)}</span>
          <p class="prompt-text">${formatPromptHtml(r.promptText, focus.name)}</p>
        </section>
        <section class="card">
          <p class="muted" style="margin:0 0 10px;">
            ${isFocus ? "Kendi <strong>gerçek cevabını</strong> yaz:" : `<strong>${escapeHtml(focus.name)}</strong> gibi düşün ve inandırıcı bir blöf yaz:`}
          </p>
          <div class="field">
            <textarea id="pp-answer" class="textarea" maxlength="180" placeholder="Cevabın..."></textarea>
          </div>
          <button id="pp-submit-ans" class="btn ${isFocus ? "btn-sage" : "btn-primary"} btn-full" type="button">
            Kaydet &amp; Ekranı Gizle
          </button>
        </section>
      `;
      document.getElementById("pp-submit-ans").addEventListener("click", () => {
        ppSubmitTurnAnswer(document.getElementById("pp-answer").value);
      });
      return;
    }

    if (pp.step === "vote") {
      const current = findPlayer(pp.players, pp.turnQueue[pp.currentTurnIdx]);
      const isFocus = current.id === r.focusId;
      dom.stage.innerHTML = `
        <div class="round-meta-bar">
          <span class="round-counter">TUR ${r.number} · OYLAMA</span>
          <span class="role-badge ${isFocus ? "focus" : "neutral"}">${escapeHtml(current.avatar)} ${escapeHtml(current.name)}</span>
        </div>
        <section class="prompt-card">
          <p class="prompt-text">${formatPromptHtml(r.promptText, focus.name)}</p>
        </section>
        <div class="options-list">
          ${r.shuffledOptions
            .map((opt, idx) => {
              const isMine = opt.authorId === current.id;
              const pickedTruth = runtime.myTruthVote === opt.id;
              const pickedBest = runtime.myBestVote === opt.id;
              return `
                <div class="option-card ${isMine ? "is-mine" : ""} ${pickedTruth ? "selected-truth" : ""}">
                  <div class="option-top">
                    <span class="option-letter">${LETTERS[idx] || idx + 1}</span>
                    <div class="option-body"><div class="option-text">${escapeHtml(opt.text)}</div></div>
                  </div>
                  <div class="option-actions">
                    ${
                      isMine
                        ? `<span class="small-note">${isFocus ? "Senin gerçek cevabın" : "Senin blöfün"}</span>`
                        : `
                          <div style="display:flex; gap:8px; flex-wrap:wrap;">
                            ${
                              !isFocus
                                ? `<button type="button" class="vote-btn ${pickedTruth ? "active-truth" : ""}" data-pp-truth="${opt.id}">
                                     ${pickedTruth ? "✓ Gerçek Bu" : "Gerçek Cevap Bu"}
                                   </button>`
                                : ""
                            }
                            ${
                              pp.bestBluffBonus
                                ? `<button type="button" class="vote-btn ${pickedBest ? "active-best" : ""}" data-pp-best="${opt.id}">
                                     ${pickedBest ? "★ En İyi Blöf" : "☆ En İyi Blöf"}
                                   </button>`
                                : ""
                            }
                          </div>
                        `
                    }
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
        <button id="pp-confirm-vote" class="btn btn-primary btn-full" type="button">
          ${isFocus ? "Tamamla &amp; Sonuçları Aç" : "Oyumu Kaydet"}
        </button>
      `;

      dom.stage.querySelectorAll("[data-pp-truth]").forEach((btn) => {
        btn.addEventListener("click", () => {
          runtime.myTruthVote = btn.dataset.ppTruth;
          renderPassPlay();
        });
      });
      dom.stage.querySelectorAll("[data-pp-best]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const oid = btn.dataset.ppBest;
          runtime.myBestVote = runtime.myBestVote === oid ? null : oid;
          renderPassPlay();
        });
      });
      document.getElementById("pp-confirm-vote").addEventListener("click", () => {
        ppSubmitTurnVote(runtime.myTruthVote, runtime.myBestVote);
      });
      return;
    }

    if (pp.step === "reveal") {
      dom.stage.innerHTML = `
        <div class="round-meta-bar">
          <span class="round-counter">TUR ${r.number} · MASKELER DÜŞTÜ</span>
          <span class="role-badge focus">${escapeHtml(focus.avatar)} ${escapeHtml(focus.name)}</span>
        </div>
        <section class="prompt-card">
          <p class="prompt-text">${formatPromptHtml(r.promptText, focus.name)}</p>
        </section>
        ${renderRevealOptionsHtml(pp.players, r.revealOptions, r.bestBluffWinnerIds)}
        <section class="card">
          <p class="section-label">Skor Tablosu</p>
          ${renderScoreListHtml(pp.players, r.deltas)}
          <div class="btn-row" style="margin-top:16px;">
            <button id="pp-next" class="btn btn-primary" type="button">Sonraki Tur →</button>
            <button id="pp-finish" class="btn btn-ghost btn-sm" type="button">Oyunu Bitir</button>
          </div>
        </section>
      `;
      document.getElementById("pp-next").addEventListener("click", ppNextRound);
      document.getElementById("pp-finish").addEventListener("click", () => {
        pp.step = "gameover";
        renderPassPlay();
      });
      return;
    }

    if (pp.step === "gameover") {
      const awards = computeAwards(pp.players, pp.stats);
      const sorted = pp.players.slice().sort((a, b) => b.score - a.score);
      const champ = sorted[0];
      dom.stage.innerHTML = `
        <section class="card" style="text-align:center;">
          <p class="hero-eyebrow">Oyun Bitti</p>
          <div style="font-size:3rem;">${champ ? escapeHtml(champ.avatar) : "🏆"}</div>
          <h1 class="card-title">${champ ? `${escapeHtml(champ.name)} Gecenin Lideri!` : "Harika Oyundu!"}</h1>
        </section>
        ${
          awards.length
            ? `<section class="card"><p class="section-label">Gecenin Lakapları (Herkese Özel)</p><div class="awards-grid">${awards
                .map(
                  (a) =>
                    `<div class="award-tile"><div class="award-title">${escapeHtml(a.title)}</div><div class="award-winner">${escapeHtml(a.winner)}</div><div class="small-note">${escapeHtml(a.desc)}</div></div>`
                )
                .join("")}</div></section>`
            : ""
        }
        <section class="card">
          <p class="section-label">Final Skor Tablosu</p>
          ${renderScoreListHtml(pp.players)}
          <div class="btn-row" style="margin-top:16px;">
            <button id="pp-again" class="btn btn-primary" type="button">Tekrar Oyna</button>
            <button id="pp-home" class="btn btn-secondary" type="button">Ana Sayfa</button>
          </div>
        </section>
      `;
      document.getElementById("pp-again").addEventListener("click", ppBeginGame);
      document.getElementById("pp-home").addEventListener("click", () => leaveRoom(false));
    }
  }

  /* ------------------------------------------------------------------------
     Modal & Topbar Events
     ------------------------------------------------------------------------ */
  function openModal(title, html) {
    dom.modalTitle.textContent = title;
    dom.modalBody.innerHTML = html;
    dom.modalBackdrop.classList.remove("hidden");
  }

  function closeModal() {
    dom.modalBackdrop.classList.add("hidden");
  }

  dom.modalClose.addEventListener("click", closeModal);
  dom.modalBackdrop.addEventListener("click", (e) => {
    if (e.target === dom.modalBackdrop) closeModal();
  });

  dom.btnScoreboard.addEventListener("click", () => {
    const players = runtime.view === "room" ? (runtime.publicState ? runtime.publicState.players : []) : runtime.pp ? runtime.pp.players : [];
    openModal("Skor Tablosu", renderScoreListHtml(players));
  });

  dom.btnLeave.addEventListener("click", () => {
    if (confirm("Odadan çıkmak istediğine emin misin?")) {
      leaveRoom(false);
    }
  });

  dom.btnHomeLogo.addEventListener("click", () => {
    if (runtime.view !== "home" && confirm("Ana sayfaya dönmek istediğine emin misin?")) {
      leaveRoom(false);
    }
  });

  /* ------------------------------------------------------------------------
     Boot: URL Hash Invite Auto-Fill & Session Restore
     ------------------------------------------------------------------------ */
  function boot() {
    const hash = location.hash || "";
    const match = hash.match(/oda=([A-Za-z0-9]+)/i);
    if (match && match[1]) {
      runtime.homeTab = "join";
      runtime.joinCodeInput = normalizeRoomCode(match[1]);
    }

    // Attempt seamless reload recovery
    try {
      const savedRaw = sessionStorage.getItem("laf_session");
      if (savedRaw) {
        const saved = JSON.parse(savedRaw);
        const hashCode = match ? normalizeRoomCode(match[1]) : null;
        if (saved && saved.roomCode && (!hashCode || hashCode === normalizeRoomCode(saved.roomCode))) {
          let restoredHost = null;
          if (saved.isHost) {
            const hsRaw = sessionStorage.getItem("laf_host_state_" + saved.roomCode);
            if (hsRaw) restoredHost = JSON.parse(hsRaw);
          }
          startRoom({
            isHost: Boolean(saved.isHost),
            roomCode: saved.roomCode,
            name: saved.name || runtime.profileName,
            avatar: saved.avatar || runtime.profileAvatar,
            isSharedScreen: Boolean(saved.isSharedScreen),
            existingPlayerId: saved.playerId,
            restoredHostState: restoredHost,
          });
          return;
        }
      }
    } catch (_e) {}

    render();
  }

  boot();
})(window);
