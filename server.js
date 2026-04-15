const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// In-memory sessions store
const sessions = {};

// ─── Helpers ────────────────────────────────────────────────────────────────

function broadcastPlayerList(sessionId) {
  const session = sessions[sessionId];
  if (!session) return;

  const players = Object.values(session.players).map((p) => ({
    id: p.id,
    name: p.name,
    score: p.score,
    attempts: p.attempts,
    isGameMaster: p.id === session.gameMaster,
  }));

  io.to(sessionId).emit('playerList', { players, count: players.length });
}

function rotateGameMaster(sessionId) {
  const session = sessions[sessionId];
  if (!session) return;

  const playerIds = Object.keys(session.players);
  if (playerIds.length === 0) return;

  // Pick next player as game master (round-robin)
  const currentIdx = playerIds.indexOf(session.gameMaster);
  const nextIdx = (currentIdx + 1) % playerIds.length;
  const newMasterId = playerIds[nextIdx];

  session.gameMaster = newMasterId;
  session.question = null;
  session.answer = null;
  session.status = 'waiting';

  // Reset all attempts
  Object.values(session.players).forEach((p) => {
    p.attempts = 0;
  });

  const newMasterName = session.players[newMasterId]?.name || 'Unknown';

  io.to(sessionId).emit('newGameMaster', {
    gameMasterId: newMasterId,
    gameMasterName: newMasterName,
  });

  io.to(sessionId).emit('chatMessage', {
    type: 'system',
    message: `👑 ${newMasterName} is now the Game Master! Set a question to start a new round.`,
  });

  broadcastPlayerList(sessionId);
}

function endGame(sessionId, reason, winnerId = null) {
  const session = sessions[sessionId];
  if (!session) return;

  if (session.timer) {
    clearInterval(session.timer);
    session.timer = null;
  }

  session.status = 'waiting';

  const winner = winnerId ? session.players[winnerId] : null;

  if (reason === 'correct' && winner) {
    winner.score += 10;

    io.to(sessionId).emit('gameOver', {
      reason: 'correct',
      winner: winner.name,
      winnerId,
      answer: session.answer,
    });

    // Tell winner specifically
    const winnerSocket = io.sockets.sockets.get(winnerId);
    if (winnerSocket) {
      winnerSocket.emit('youWon', { score: winner.score });
    }

    io.to(sessionId).emit('chatMessage', {
      type: 'system',
      message: `🎉 ${winner.name} guessed correctly! Answer: "${session.answer}" | +10 points awarded!`,
    });
  } else if (reason === 'timeout') {
    io.to(sessionId).emit('gameOver', {
      reason: 'timeout',
      winner: null,
      answer: session.answer,
    });

    io.to(sessionId).emit('chatMessage', {
      type: 'system',
      message: `⏰ Time's up! The answer was: "${session.answer}". No winner this round.`,
    });
  } else if (reason === 'no_attempts') {
    io.to(sessionId).emit('gameOver', {
      reason: 'no_attempts',
      winner: null,
      answer: session.answer,
    });

    io.to(sessionId).emit('chatMessage', {
      type: 'system',
      message: `😔 All players used their attempts! The answer was: "${session.answer}".`,
    });
  } else if (reason === 'master_left') {
    io.to(sessionId).emit('gameOver', {
      reason: 'master_left',
      winner: null,
      answer: session.answer,
    });

    io.to(sessionId).emit('chatMessage', {
      type: 'system',
      message: `🚪 Game Master left. Game ended. Answer was: "${session.answer || 'N/A'}".`,
    });
  }

  broadcastPlayerList(sessionId);
  rotateGameMaster(sessionId);
}

// ─── Socket Events ───────────────────────────────────────────────────────────

io.on('connection', (socket) => {
  console.log(`[+] Connected: ${socket.id}`);

  // ── Create Session ──────────────────────────────────────────────────────
  socket.on('createSession', ({ playerName }) => {
    if (!playerName || !playerName.trim()) {
      return socket.emit('error', { message: 'Player name is required.' });
    }

    const name = playerName.trim();
    const sessionId = Math.random().toString(36).substring(2, 8).toUpperCase();

    sessions[sessionId] = {
      id: sessionId,
      status: 'waiting',
      gameMaster: socket.id,
      players: {},
      question: null,
      answer: null,
      timer: null,
      timeLeft: 60,
    };

    sessions[sessionId].players[socket.id] = {
      id: socket.id,
      name,
      score: 0,
      attempts: 0,
    };

    socket.join(sessionId);
    socket.sessionId = sessionId;

    socket.emit('sessionCreated', { sessionId, playerId: socket.id });
    socket.emit('chatMessage', {
      type: 'system',
      message: `✅ Session created! Your session code is: ${sessionId}. Share it with friends to join.`,
    });

    broadcastPlayerList(sessionId);
  });

  // ── Join Session ────────────────────────────────────────────────────────
  socket.on('joinSession', ({ sessionId, playerName }) => {
    if (!playerName || !playerName.trim()) {
      return socket.emit('error', { message: 'Player name is required.' });
    }

    const id = sessionId?.toUpperCase().trim();
    const name = playerName.trim();
    const session = sessions[id];

    if (!session) {
      return socket.emit('error', { message: `Session "${id}" not found. Check the code.` });
    }

    if (session.status === 'active') {
      return socket.emit('error', { message: 'A game is already in progress. Please wait.' });
    }

    const nameTaken = Object.values(session.players).some(
      (p) => p.name.toLowerCase() === name.toLowerCase()
    );
    if (nameTaken) {
      return socket.emit('error', { message: 'That name is already taken in this session.' });
    }

    session.players[socket.id] = {
      id: socket.id,
      name,
      score: 0,
      attempts: 0,
    };

    socket.join(id);
    socket.sessionId = id;

    socket.emit('sessionJoined', {
      sessionId: id,
      playerId: socket.id,
      isGameMaster: false,
      gameMasterId: session.gameMaster,
    });

    socket.emit('chatMessage', {
      type: 'system',
      message: `✅ Joined session ${id}! Waiting for the Game Master to start...`,
    });

    // Notify room
    io.to(id).emit('chatMessage', {
      type: 'system',
      message: `🙋 ${name} joined the session.`,
    });

    broadcastPlayerList(id);
  });

  // ── Set Question (Game Master only) ─────────────────────────────────────
  socket.on('setQuestion', ({ question, answer }) => {
    const sessionId = socket.sessionId;
    const session = sessions[sessionId];

    if (!session) return socket.emit('error', { message: 'Session not found.' });
    if (session.gameMaster !== socket.id)
      return socket.emit('error', { message: 'Only the Game Master can set the question.' });
    if (!question?.trim() || !answer?.trim())
      return socket.emit('error', { message: 'Both question and answer are required.' });
    if (session.status === 'active')
      return socket.emit('error', { message: 'Cannot change question during active game.' });

    session.question = question.trim();
    session.answer = answer.trim().toLowerCase();

    socket.emit('questionSet', { question: session.question });
    socket.emit('chatMessage', {
      type: 'system',
      message: `✏️ Question set: "${session.question}". You can now start the game!`,
    });
  });

  // ── Start Game (Game Master only) ────────────────────────────────────────
  socket.on('startGame', () => {
    const sessionId = socket.sessionId;
    const session = sessions[sessionId];

    if (!session) return socket.emit('error', { message: 'Session not found.' });
    if (session.gameMaster !== socket.id)
      return socket.emit('error', { message: 'Only the Game Master can start the game.' });
    if (!session.question || !session.answer)
      return socket.emit('error', { message: 'Please set a question and answer first.' });

    const playerCount = Object.keys(session.players).length;
    if (playerCount < 3) {
      return socket.emit('error', {
        message: `Need more than 2 players. Currently ${playerCount} player(s) in session.`,
      });
    }

    // Reset attempts
    Object.values(session.players).forEach((p) => {
      p.attempts = 0;
    });

    session.status = 'active';
    session.timeLeft = 60;

    io.to(sessionId).emit('gameStarted', {
      question: session.question,
      timeLimit: 60,
      gameMasterId: session.gameMaster,
    });

    io.to(sessionId).emit('chatMessage', {
      type: 'system',
      message: `🚀 Game Started! Question: "${session.question}" | 60 seconds | 3 attempts each. GO!`,
    });

    broadcastPlayerList(sessionId);

    // Countdown timer
    session.timer = setInterval(() => {
      session.timeLeft -= 1;
      io.to(sessionId).emit('timerUpdate', { timeLeft: session.timeLeft });

      if (session.timeLeft <= 0) {
        clearInterval(session.timer);
        session.timer = null;
        endGame(sessionId, 'timeout');
      }
    }, 1000);
  });

  // ── Submit Guess (Players only) ──────────────────────────────────────────
  socket.on('submitGuess', ({ guess }) => {
    const sessionId = socket.sessionId;
    const session = sessions[sessionId];

    if (!session) return socket.emit('error', { message: 'Session not found.' });
    if (session.status !== 'active')
      return socket.emit('error', { message: 'No active game right now.' });
    if (session.gameMaster === socket.id)
      return socket.emit('error', { message: 'Game Master cannot guess.' });
    if (!guess?.trim()) return socket.emit('error', { message: 'Guess cannot be empty.' });

    const player = session.players[socket.id];
    if (!player) return socket.emit('error', { message: 'Player not found.' });

    if (player.attempts >= 3) {
      return socket.emit('error', { message: 'You have used all 3 attempts.' });
    }

    player.attempts += 1;
    const isCorrect = guess.trim().toLowerCase() === session.answer;
    const attemptsLeft = 3 - player.attempts;

    // Broadcast guess to room (but not the answer)
    io.to(sessionId).emit('chatMessage', {
      type: 'guess',
      playerName: player.name,
      playerId: socket.id,
      message: `${player.name}: "${guess}"`,
    });

    if (isCorrect) {
      endGame(sessionId, 'correct', socket.id);
    } else {
      socket.emit('wrongGuess', { attemptsLeft, attempts: player.attempts });
      socket.emit('chatMessage', {
        type: 'system',
        message:
          attemptsLeft > 0
            ? `❌ Wrong! ${attemptsLeft} attempt(s) left.`
            : `❌ No attempts left for you this round.`,
      });

      // Check if ALL non-master players exhausted attempts
      const nonMasters = Object.entries(session.players).filter(
        ([id]) => id !== session.gameMaster
      );
      const allExhausted = nonMasters.every(([, p]) => p.attempts >= 3);
      if (allExhausted) {
        endGame(sessionId, 'no_attempts');
      } else {
        broadcastPlayerList(sessionId);
      }
    }
  });

  // ── Disconnect ───────────────────────────────────────────────────────────
  socket.on('disconnect', () => {
    const sessionId = socket.sessionId;
    if (!sessionId) return;

    const session = sessions[sessionId];
    if (!session) return;

    const player = session.players[socket.id];
    const playerName = player?.name || 'A player';
    delete session.players[socket.id];

    console.log(`[-] Disconnected: ${socket.id} (${playerName}) from session ${sessionId}`);

    const remaining = Object.keys(session.players).length;

    if (remaining === 0) {
      if (session.timer) clearInterval(session.timer);
      delete sessions[sessionId];
      console.log(`[~] Session ${sessionId} deleted — all players left.`);
      return;
    }

    io.to(sessionId).emit('chatMessage', {
      type: 'system',
      message: `🚪 ${playerName} left the session.`,
    });

    // If game master left mid-game
    if (session.gameMaster === socket.id) {
      if (session.status === 'active') {
        endGame(sessionId, 'master_left');
      } else {
        rotateGameMaster(sessionId);
      }
    } else {
      // If game was active, check if all remaining guessers exhausted
      if (session.status === 'active') {
        const nonMasters = Object.entries(session.players).filter(
          ([id]) => id !== session.gameMaster
        );
        if (nonMasters.length === 0) {
          endGame(sessionId, 'timeout');
        } else {
          const allExhausted = nonMasters.every(([, p]) => p.attempts >= 3);
          if (allExhausted) endGame(sessionId, 'no_attempts');
          else broadcastPlayerList(sessionId);
        }
      } else {
        broadcastPlayerList(sessionId);
      }
    }
  });
});

// ─── Start Server ────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n🎮 Guessing Game Server running at http://localhost:${PORT}\n`);
});
