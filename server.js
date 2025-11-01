const WebSocket = require('ws');
const http = require('http');

// Create HTTP server with a basic response for health checks
const server = http.createServer((req, res) => {
    // Respond to HTTP requests (for health checks)
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Game of Life Multiplayer Server Running\n');
});

const wss = new WebSocket.Server({ server });

// Store active rooms
const rooms = new Map();

// Generate random 4-letter room codes
function generateRoomCode() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let code = '';
    for (let i = 0; i < 4; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
}

// Clean up empty rooms
function cleanupRoom(roomCode) {
    const room = rooms.get(roomCode);
    if (room && room.players.length === 0) {
        rooms.delete(roomCode);
        console.log(`Room ${roomCode} deleted (empty)`);
    }
}

// Handle client connections
wss.on('connection', (ws) => {
    console.log('New client connected');
    
    // Store player info on the WebSocket object
    ws.roomCode = null;
    ws.playerId = null;
    
    // Handle incoming messages
    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);
            
            switch(data.type) {
                case 'create_room':
                    handleCreateRoom(ws, data);
                    break;
                    
                case 'join_room':
                    handleJoinRoom(ws, data);
                    break;
                    
                case 'game_state':
                    handleGameState(ws, data);
                    break;
                    
                case 'round_complete':
                    handleRoundComplete(ws, data);
                    break;
                    
                case 'start_new_round':
                    handleNewRound(ws, data);
                    break;
                    
                case 'leave_room':
                    handleLeaveRoom(ws);
                    break;
            }
        } catch (error) {
            console.error('Error processing message:', error);
            ws.send(JSON.stringify({
                type: 'error',
                message: 'Invalid message format'
            }));
        }
    });
    
    // Handle disconnection
    ws.on('close', () => {
        console.log('Client disconnected');
        if (ws.roomCode) {
            handleLeaveRoom(ws);
        }
    });
});

// Handler functions
function handleCreateRoom(ws, data) {
    // Generate unique room code
    let roomCode;
    do {
        roomCode = generateRoomCode();
    } while (rooms.has(roomCode));
    
    // Create new room
    const room = {
        code: roomCode,
        players: [ws],
        state: 'waiting', // waiting, ready, playing
        roundNumber: 1
    };
    
    rooms.set(roomCode, room);
    ws.roomCode = roomCode;
    ws.playerId = 1;
    
    // Send confirmation
    ws.send(JSON.stringify({
        type: 'room_created',
        roomCode: roomCode,
        playerId: 1
    }));
    
    console.log(`Room ${roomCode} created`);
}

function handleJoinRoom(ws, data) {
    const roomCode = data.roomCode.toUpperCase();
    const room = rooms.get(roomCode);
    
    if (!room) {
        ws.send(JSON.stringify({
            type: 'error',
            message: 'Room not found'
        }));
        return;
    }
    
    if (room.players.length >= 2) {
        ws.send(JSON.stringify({
            type: 'error',
            message: 'Room is full'
        }));
        return;
    }
    
    // Add player to room
    room.players.push(ws);
    ws.roomCode = roomCode;
    ws.playerId = 2;
    
    // Notify both players
    ws.send(JSON.stringify({
        type: 'room_joined',
        roomCode: roomCode,
        playerId: 2
    }));
    
    // Notify first player that someone joined
    if (room.players[0] && room.players[0].readyState === WebSocket.OPEN) {
        room.players[0].send(JSON.stringify({
            type: 'player_joined',
            playerId: 2
        }));
    }
    
    // Update room state
    room.state = 'ready';
    
    // Tell both players the game can start
    room.players.forEach(player => {
        if (player.readyState === WebSocket.OPEN) {
            player.send(JSON.stringify({
                type: 'game_ready',
                roundNumber: room.roundNumber
            }));
        }
    });
    
    console.log(`Player 2 joined room ${roomCode}`);
}

function handleGameState(ws, data) {
    const room = rooms.get(ws.roomCode);
    if (!room) return;
    
    // Forward the game state to the other player
    room.players.forEach(player => {
        if (player !== ws && player.readyState === WebSocket.OPEN) {
            player.send(JSON.stringify({
                type: 'game_state',
                boardState: data.boardState,
                fromPlayer: ws.playerId,
                roundNumber: room.roundNumber
            }));
        }
    });
    
    room.state = 'playing';
    console.log(`Game state shared in room ${ws.roomCode}`);
}

function handleRoundComplete(ws, data) {
    const room = rooms.get(ws.roomCode);
    if (!room) return;
    
    // Mark this player as ready for next round
    if (!room.playersReady) {
        room.playersReady = new Set();
    }
    room.playersReady.add(ws.playerId);
    
    // Check if both players are ready
    if (room.playersReady.size === 2) {
        room.roundNumber++;
        room.playersReady.clear();
        room.state = 'ready';
        
        // Notify both players to start new round
        room.players.forEach(player => {
            if (player.readyState === WebSocket.OPEN) {
                player.send(JSON.stringify({
                    type: 'start_new_round',
                    roundNumber: room.roundNumber
                }));
            }
        });
        
        console.log(`Room ${ws.roomCode} starting round ${room.roundNumber}`);
    } else {
        // Tell the other player this one is waiting
        room.players.forEach(player => {
            if (player !== ws && player.readyState === WebSocket.OPEN) {
                player.send(JSON.stringify({
                    type: 'opponent_ready',
                    playerId: ws.playerId
                }));
            }
        });
    }
}

function handleNewRound(ws, data) {
    const room = rooms.get(ws.roomCode);
    if (!room) return;
    
    // Reset for new round
    room.state = 'ready';
    
    // Forward new board state to other player
    room.players.forEach(player => {
        if (player !== ws && player.readyState === WebSocket.OPEN) {
            player.send(JSON.stringify({
                type: 'new_round_state',
                boardState: data.boardState,
                fromPlayer: ws.playerId
            }));
        }
    });
}

function handleLeaveRoom(ws) {
    const room = rooms.get(ws.roomCode);
    if (!room) return;
    
    // Remove player from room
    room.players = room.players.filter(p => p !== ws);
    
    // Notify remaining player
    room.players.forEach(player => {
        if (player.readyState === WebSocket.OPEN) {
            player.send(JSON.stringify({
                type: 'opponent_left'
            }));
        }
    });
    
    // Clean up room if empty
    cleanupRoom(ws.roomCode);
    
    ws.roomCode = null;
    ws.playerId = null;
}

// Start server
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0'; // Important for Render
server.listen(PORT, HOST, () => {
    console.log(`Server running on ${HOST}:${PORT}`);
});
