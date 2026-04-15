# GuessMaster — Live Multiplayer Guessing Game
### AltSchool Assessment 1

A real-time multiplayer guessing game built with Node.js, Express, and Socket.io.

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Run the server
npm start

# 3. Open browser at
http://localhost:3000
```

For development with auto-reload:
```bash
npm run dev
```

---

## How to Play

1. **Player 1** opens the app and clicks **"Create Session"** — they become the Game Master.
2. **Other players** click **"Join Session"** and enter the session code.
3. The Game Master enters a **question** and **answer**, then clicks **Set Question**.
4. Once **3+ players** are in the session, the Game Master clicks **Start Game**.
5. All players have **60 seconds** and **3 attempts** to guess the answer.
6. **First correct guess wins 10 points** and ends the round.
7. A new Game Master is automatically selected for the next round.

---

## Features
- Real-time chat-style interface
- Live player list with attempt tracking
- 60-second countdown timer
- 3 attempts per player
- Score tracking across rounds
- Automatic Game Master rotation
- Session cleanup when all players leave
"# guessing-game" 
