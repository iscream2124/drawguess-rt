import express from "express";
import http from "http";
import { Server } from "socket.io";

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static("public"));

const randCode = () => Math.random().toString(36).slice(2, 6).toUpperCase();
const maskWord = (w) => Array.from(w).map(ch => /[A-Za-z0-9가-힣]/.test(ch) ? "_" : ch).join("");
const planHints = (total, mode) => {
  if (mode === 0) return [];
  if (mode === 1) return [Math.floor(total * 0.6), Math.floor(total * 0.3)];
  return [Math.floor(total * 0.7), Math.floor(total * 0.45), Math.floor(total * 0.2)];
};

const rooms = new Map();

app.get("/r/:code", (req, res) => {
  res.sendFile(process.cwd() + "/public/index.html");
});

io.on("connection", (socket) => {
  socket.on("room:create", ({ roundsTotal=5, secondsLimit=80, hintPlan=1, difficulty="mix", customWords=[] }, cb) => {
    const code = randCode();
    const wordPool = buildWordPool(difficulty, customWords);
    rooms.set(code, {
      code, stage:"lobby",
      players: {}, order: [], drawerIdx: -1,
      roundsTotal, secondsLimit, hintPlan, difficulty,
      wordPool, roundNo: 0, wordSecret: "", mask: "",
      timeLeft: 0, timer: null, hintedAt: new Set(), guessed: new Set(),
      firstGuesserId: null
    });
    cb?.({ code });
  });

  socket.on("room:join", ({ code, name }, cb) => {
    const room = rooms.get(code);
    if (!room) return cb?.({ error: "NO_ROOM" });
    if (room.stage !== "lobby" && !room.players[socket.id] && Object.keys(room.players).length >= 12) {
      return cb?.({ error: "ROOM_FULL" });
    }
    room.players[socket.id] = { id: socket.id, name: (name||"Guest").slice(0,16), score: 0 };
    if (!room.order.includes(socket.id)) room.order.push(socket.id);
    socket.join(code);
    io.to(code).emit("room:update", publicState(room));
    cb?.({ ok: true, state: publicState(room) });
  });

  socket.on("game:start", ({ code }, cb) => {
    const room = rooms.get(code);
    if (!room) return;
    if (Object.keys(room.players).length < 2) return cb?.({ error: "NEED_2_PLAYERS" });
    if (room.stage !== "lobby") return cb?.({ error: "ALREADY_STARTED" });
    room.stage = "playing";
    room.roundNo = 0;
    room.drawerIdx = -1;
    room.order = room.order.filter(id => room.players[id]);
    startNextRound(room);
    io.to(code).emit("room:update", publicState(room));
    cb?.({ ok: true });
  });

  socket.on("round:choose", ({ code, word }, cb) => {
    const room = rooms.get(code); if (!room) return;
    const drawerId = getDrawer(room);
    if (socket.id !== drawerId) return;
    room.wordSecret = word;
    room.mask = maskWord(word);
    room.guessed = new Set();
    room.hintedAt = new Set();
    room.firstGuesserId = null;
    startTimer(room);
    io.to(code).emit("round:start", {
      roundNo: room.roundNo,
      drawerId,
      mask: room.mask,
      endsAt: Date.now() + room.secondsLimit * 1000
    });
    cb?.({ ok:true });
  });

  socket.on("draw:stroke", ({ code, stroke }) => {
    const room = rooms.get(code); if (!room) return;
    if (socket.id !== getDrawer(room)) return;
    socket.to(code).emit("draw:stroke", stroke);
  });

  socket.on("chat:guess", ({ code, text }, cb) => {
    const room = rooms.get(code); if (!room || room.stage!=="playing" || !room.wordSecret) return;
    const norm = (s)=> String(s||"").trim().toLowerCase();
    if (socket.id === getDrawer(room)) return;
    const isCorrect = norm(text) === norm(room.wordSecret);
    if (isCorrect) {
      if (room.guessed.has(socket.id)) return;
      room.guessed.add(socket.id);
      if (!room.firstGuesserId) room.firstGuesserId = socket.id; // 가장 먼저 맞춘 사람 기록
      const pts = scoreFor(room);
      room.players[socket.id].score += pts;
      const drawerId = getDrawer(room);
      if (room.players[drawerId]) room.players[drawerId].score += Math.floor(pts*0.5);

      io.to(socket.id).emit("guess:correct", { you: true, points: pts, first: room.firstGuesserId===socket.id });
      io.to(code).emit("score:update", {
        playerId: socket.id,
        score: room.players[socket.id].score,
        drawerId,
        drawerScore: room.players[drawerId]?.score ?? 0
      });

      const totalGuessers = Object.keys(room.players).length - 1;
      if (room.guessed.size >= totalGuessers) {
        endRound(room, "all-guessed");
      }
    } else {
      io.to(code).emit("chat:message", { from: room.players[socket.id]?.name ?? "?", text });
    }
    cb?.({ ok:true });
  });

  socket.on("disconnect", () => {
    for (const [code, room] of rooms) {
      if (room.players[socket.id]) {
        delete room.players[socket.id];
        room.order = room.order.filter(id => id !== socket.id);
        io.to(code).emit("room:update", publicState(room));
        if (Object.keys(room.players).length === 0) {
          stopTimer(room);
          rooms.delete(code);
        }
      }
    }
  });
});

function startNextRound(room){
  stopTimer(room);
  room.roundNo++;
  if (room.roundNo > room.roundsTotal) {
    room.stage = "ended";
    io.to(room.code).emit("game:end", { finalScores: finalScores(room) });
    return;
  }
  room.drawerIdx = (room.drawerIdx + 1) % room.order.length;
  room.wordSecret = ""; room.mask = ""; room.guessed = new Set(); room.hintedAt = new Set();
  io.to(room.code).emit("round:prepare", {
    roundNo: room.roundNo,
    drawerId: getDrawer(room),
    choices: pickWordChoices(room)
  });
}

function startTimer(room){
  stopTimer(room);
  room.timeLeft = room.secondsLimit;
  const hintMarks = planHints(room.secondsLimit, room.hintPlan);
  room.timer = setInterval(()=>{
    room.timeLeft--;
    if (hintMarks.includes(room.timeLeft) && !room.hintedAt.has(room.timeLeft)) {
      room.hintedAt.add(room.timeLeft);
      revealOne(room);
    }
    io.to(room.code).emit("timer:tick", { timeLeft: room.timeLeft, mask: room.mask });
    if (room.timeLeft <= 0) {
      endRound(room, "timeup");
    }
  }, 1000);
}

function stopTimer(room){ if (room?.timer) { clearInterval(room.timer); room.timer = null; } }

function endRound(room, reason){
  stopTimer(room);
  io.to(room.code).emit("round:end", { reason, answer: room.wordSecret, firstGuesserId: room.firstGuesserId });
  setTimeout(()=> startNextRound(room), 1200);
}

function buildWordPool(difficulty, customWords){
  const base = {
    easy: ["사과","고양이","해","비","나무","집","책","물고기","자동차","꽃","ball","cat","dog","sun","tree","house","book","fish","car","star"],
    med: ["비행기","우산","학교","자전거","바다","로봇","축구","피자","열쇠","train","banana","guitar","camera","robot","bridge","rocket","castle","island","volcano"],
    hard:["현미경","번개","소방차","잠수함","만화경","xylophone","satellite","helicopter","pyramid","lighthouse","microscope","submarine","constellation","parachute","telescope"]
  };
  let pool = [];
  if (Array.isArray(customWords) && customWords.length) pool = customWords;
  else if (difficulty === "mix") pool = [...base.easy, ...base.med, ...base.hard];
  else pool = base[difficulty] || [...base.easy, ...base.med];
  return pool.sort(()=>Math.random()-0.5);
}

function pickWordChoices(room){
  const set = new Set();
  while (set.size < 3) set.add(room.wordPool[Math.floor(Math.random()*room.wordPool.length)]);
  // 한/영 단어가 섞이도록 토대 풀은 이미 믹스되어 있음. 필요시 여기서 필터/가중치 가능.
  return [...set];
}

function revealOne(room){
  if (!room.wordSecret || !room.mask) return;
  const w = room.wordSecret;
  const m = room.mask.split("");
  const idxs = [];
  for (let i=0;i<w.length;i++){
    if (m[i]==="_" && /[A-Za-z0-9가-힣]/.test(w[i])) idxs.push(i);
  }
  if (!idxs.length) return;
  const i = idxs[Math.floor(Math.random()*idxs.length)];
  m[i] = w[i];
  room.mask = m.join("");
  io.to(room.code).emit("hint:reveal", { mask: room.mask });
}

function scoreFor(room){
  const base = 200;
  const timeBonus = Math.max(0, room.timeLeft);
  const orderBonus = (room.guessed.size===1 ? 100 : (room.guessed.size===2 ? 50 : 0));
  return base + timeBonus + orderBonus;
}

function getDrawer(room){ return room.order[room.drawerIdx]; }

function publicState(room){
  return {
    code: room.code,
    stage: room.stage,
    players: Object.values(room.players).map(p=>({id:p.id, name:p.name, score:p.score})),
    drawerId: getDrawer(room),
    roundNo: room.roundNo,
    roundsTotal: room.roundsTotal,
    secondsLimit: room.secondsLimit
  };
}

function finalScores(room){
  return Object.values(room.players).sort((a,b)=>b.score-a.score);
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log("Server on http://localhost:"+PORT);
});


