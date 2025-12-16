import { WebSocketServer, WebSocket } from 'ws'

const port = Number(process.env.SIGNALING_PORT ?? 4000)
const rooms = new Map()

const broadcast = (roomId, message, exclude) => {
    const room = rooms.get(roomId)
    if (!room) {
        return
    }
    const payload = JSON.stringify(message)
    room.forEach((client) => {
        if (client !== exclude && client.readyState === WebSocket.OPEN) {
            client.send(payload)
        }
    })
}

const server = new WebSocketServer({ port })

server.on('connection', (socket) => {
    let currentRoom = null
    let clientId = null

    socket.on('message', (data) => {
        try {
            const message = JSON.parse(data.toString())
            const { type, roomId, senderId, payload } = message
            if (!type || !roomId || !senderId) {
                return
            }

            currentRoom = roomId
            clientId = senderId

            if (!rooms.has(roomId)) {
                rooms.set(roomId, new Set())
            }
            const room = rooms.get(roomId)

            if (type === 'join') {
                room.add(socket)
                broadcast(roomId, { type: 'peer-joined', roomId, senderId }, socket)
                return
            }

            if (type === 'leave') {
                broadcast(roomId, { type: 'peer-left', roomId, senderId }, socket)
                room.delete(socket)
                return
            }

            broadcast(roomId, { type, roomId, senderId, payload }, socket)
        } catch (error) {
            console.error('Failed to handle message', error)
        }
    })

    socket.on('close', () => {
        if (!currentRoom) {
            return
        }

        const room = rooms.get(currentRoom)
        room?.delete(socket)

        if (room && room.size === 0) {
            rooms.delete(currentRoom)
        } else {
            broadcast(currentRoom, { type: 'peer-left', roomId: currentRoom, senderId: clientId ?? 'unknown' }, socket)
        }
    })
})

console.log(`WebSocket signaling server listening on ws://localhost:${port}`)
