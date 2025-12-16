import Button from '@/Components/Button'
import TextInput from '@/Components/TextInput'
import TitleText from '@/Components/TitleText'
import WebLayout from '@/Layouts/WebLayout'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

type Props = {
    initialRoom?: string | null
}

type WsMessage = {
    type: 'join' | 'peer-joined' | 'peer-left' | 'frame' | 'leave'
    roomId: string
    senderId: string
    payload?: unknown
}

const signalingServerUrl = (import.meta.env.VITE_SIGNALING_WS_URL as string | undefined) ?? 'ws://localhost:4000'

const createClientId = () => typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2, 10)

const getInitialRoom = (initialRoom?: string | null) => {
    if (initialRoom && initialRoom.trim().length > 0) {
        return initialRoom
    }
    if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search)
        const roomParam = params.get('room')
        if (roomParam) {
            return roomParam
        }
    }
    return 'lobby'
}

const VideoWebsocket = React.memo(function VideoWebsocket({ initialRoom }: Props) {
    const [roomId, setRoomId] = useState(() => getInitialRoom(initialRoom))
    const [roomInput, setRoomInput] = useState(() => getInitialRoom(initialRoom))
    const [wsStatus, setWsStatus] = useState<'connecting' | 'open' | 'closed'>('connecting')
    const [error, setError] = useState<string | null>(null)
    const [infoMessage, setInfoMessage] = useState<string | null>(null)
    const [localReady, setLocalReady] = useState(false)
    const [sending, setSending] = useState(false)
    const [remoteFrame, setRemoteFrame] = useState<string | null>(null)
    const [sendFps, setSendFps] = useState(5)
    const [lastFrameAt, setLastFrameAt] = useState<number | null>(null)
    const clientIdRef = useRef<string>(createClientId())
    const wsRef = useRef<WebSocket | null>(null)
    const localVideoRef = useRef<HTMLVideoElement | null>(null)
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const localStreamRef = useRef<MediaStream | null>(null)
    const sendTimerRef = useRef<number | null>(null)
    const remoteSenderRef = useRef<string | null>(null)

    const shareLink = useMemo(() => {
        if (typeof window === 'undefined') {
            return ''
        }
        const url = new URL(window.location.href)
        url.searchParams.set('room', roomId)
        return url.toString()
    }, [roomId])

    const syncRoomToUrl = useCallback((value: string) => {
        if (typeof window === 'undefined') {
            return
        }
        const url = new URL(window.location.href)
        url.searchParams.set('room', value)
        window.history.replaceState({}, '', url.toString())
    }, [])

    const sendMessage = useCallback((message: Omit<WsMessage, 'senderId' | 'roomId'>) => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
            return
        }
        wsRef.current.send(JSON.stringify({
            ...message,
            senderId: clientIdRef.current,
            roomId,
        }))
    }, [roomId])

    const handleIncoming = useCallback((message: WsMessage) => {
        if (message.roomId !== roomId || message.senderId === clientIdRef.current) {
            return
        }

        if (message.type === 'peer-joined') {
            remoteSenderRef.current = message.senderId
            setInfoMessage('相手が入室しました（WebSocketでJPEGフレームを転送します）')
            return
        }

        if (message.type === 'peer-left' || message.type === 'leave') {
            remoteSenderRef.current = null
            setRemoteFrame(null)
            setInfoMessage('相手が退出しました')
            return
        }

        if (message.type === 'frame') {
            const payload = message.payload as { dataUrl: string, ts?: number }
            setRemoteFrame(payload?.dataUrl ?? null)
            setLastFrameAt(payload?.ts ?? Date.now())
            return
        }
    }, [roomId])

    const connectWebSocket = useCallback(() => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            return
        }
        const socket = new WebSocket(signalingServerUrl)
        wsRef.current = socket
        setWsStatus('connecting')

        socket.onopen = () => {
            setWsStatus('open')
            setError(null)
            sendMessage({ type: 'join' })
        }

        socket.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data) as WsMessage
                handleIncoming(data)
            } catch (err) {
                console.error(err)
            }
        }

        socket.onerror = () => {
            setError('WebSocketの接続に失敗しました。サーバーを確認してください。')
        }

        socket.onclose = () => {
            setWsStatus('closed')
            setSending(false)
        }
    }, [handleIncoming, sendMessage])

    const stopSending = useCallback(() => {
        if (sendTimerRef.current) {
            window.clearInterval(sendTimerRef.current)
            sendTimerRef.current = null
        }
        setSending(false)
    }, [])

    const stopLocalStream = useCallback(() => {
        localStreamRef.current?.getTracks().forEach((track) => track.stop())
        localStreamRef.current = null
        if (localVideoRef.current) {
            localVideoRef.current.srcObject = null
        }
        setLocalReady(false)
    }, [])

    const sendFrame = useCallback(() => {
        const video = localVideoRef.current
        const canvas = canvasRef.current
        if (!video || !canvas || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
            return
        }

        const context = canvas.getContext('2d')
        if (!context) {
            return
        }
        canvas.width = video.videoWidth || 640
        canvas.height = video.videoHeight || 360
        context.drawImage(video, 0, 0, canvas.width, canvas.height)

        const dataUrl = canvas.toDataURL('image/jpeg', 0.4)
        sendMessage({ type: 'frame', payload: { dataUrl, ts: Date.now() } })
    }, [sendMessage])

    const startSending = useCallback(() => {
        if (!localReady) {
            setError('カメラをオンにしてから送信してください')
            return
        }
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
            setError('WebSocket が未接続です')
            return
        }

        stopSending()
        sendFrame()
        const intervalMs = Math.max(1000 / sendFps, 50)
        sendTimerRef.current = window.setInterval(sendFrame, intervalMs)
        setSending(true)
        setInfoMessage(`WebSocketで ${sendFps}fps 目安のJPEGフレームを送信中（遅延・帯域消費が大きいデモ）`)
    }, [localReady, sendFps, sendFrame, stopSending])

    const startLocalMedia = useCallback(async () => {
        if (localReady) {
            return
        }
        if (!navigator.mediaDevices?.getUserMedia) {
            setError('お使いのブラウザではカメラへのアクセスが許可されていません')
            return
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
            localStreamRef.current = stream
            if (localVideoRef.current) {
                localVideoRef.current.srcObject = stream
            }
            setLocalReady(true)
            setError(null)
            setInfoMessage('カメラの映像を取得しました。WebSocket越しにJPEGで送ります（高負荷のデモ）。')
        } catch (err) {
            console.error(err)
            setError('カメラの取得に失敗しました。ブラウザの権限設定を確認してください。')
        }
    }, [localReady])

    const leaveRoom = useCallback(() => {
        stopSending()
        sendMessage({ type: 'leave' })
        remoteSenderRef.current = null
        setRemoteFrame(null)
        stopLocalStream()
    }, [sendMessage, stopLocalStream, stopSending])

    const switchRoom = useCallback(() => {
        const trimmed = roomInput.trim() || 'lobby'
        if (trimmed === roomId) {
            return
        }
        leaveRoom()
        setRoomId(trimmed)
        syncRoomToUrl(trimmed)
        setInfoMessage(`ルームを ${trimmed} に変更しました。同じURLを共有してください。`)
    }, [leaveRoom, roomId, roomInput, syncRoomToUrl])

    useEffect(() => {
        connectWebSocket()
        return () => {
            wsRef.current?.close()
        }
    }, [connectWebSocket])

    useEffect(() => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            sendMessage({ type: 'join' })
        }
    }, [roomId, sendMessage])

    useEffect(() => {
        return () => {
            stopSending()
            stopLocalStream()
        }
    }, [stopLocalStream, stopSending])

    useEffect(() => {
        if (sending) {
            stopSending()
            startSending()
        }
    }, [sendFps, sending, startSending, stopSending])

    return (
        <WebLayout>
            <div className='mx-auto flex w-full max-w-5xl flex-col gap-6 p-4'>
                <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
                    <TitleText>WebSocket ビデオ送信デモ</TitleText>
                    <div className='text-xs text-gray-500'>Room ID: {roomId}</div>
                </div>
                <p className='text-sm text-gray-600'>
                    WebRTC を使わずに WebSocket だけでカメラの JPEG フレームを送り合うデモです。圧縮/再送が重く、遅延や帯域消費が大きいことを確認する用途です（音声は送っていません）。
                </p>

                <div className='flex flex-col gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm'>
                    <div className='flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between'>
                        <div className='flex flex-1 flex-col gap-2 sm:max-w-md'>
                            <label className='text-sm font-semibold text-gray-700'>ルーム名</label>
                            <div className='flex gap-2'>
                                <TextInput
                                    value={roomInput}
                                    onChange={(e) => setRoomInput(e.target.value)}
                                    className='w-full'
                                    placeholder='lobby'
                                />
                                <Button variant='blue' onClick={switchRoom}>変更</Button>
                            </div>
                            <p className='text-xs text-gray-500'>同じルーム名で開いたブラウザ同士にフレームを中継します。</p>
                        </div>
                        <div className='flex flex-wrap gap-2'>
                            <Button onClick={connectWebSocket} disabled={wsStatus === 'open'} variant='default'>
                                WebSocket再接続
                            </Button>
                            <Button onClick={startLocalMedia} variant='blue' disabled={localReady}>
                                カメラをオン
                            </Button>
                            <Button onClick={startSending} variant='blue' disabled={sending}>
                                送信開始
                            </Button>
                            <Button onClick={stopSending} variant='default' disabled={!sending}>
                                送信停止
                            </Button>
                            <Button onClick={leaveRoom} variant='red'>
                                退出
                            </Button>
                        </div>
                    </div>

                    <div className='flex flex-col gap-4 rounded-lg border border-dashed border-gray-200 bg-gray-50 p-3 sm:flex-row sm:gap-4'>
                        <div className='flex-1'>
                            <p className='text-sm font-semibold text-gray-700'>あなた（送信源）</p>
                            <video ref={localVideoRef} autoPlay playsInline muted className='mt-2 h-56 w-full rounded-lg bg-black object-cover shadow-inner' />
                            <div className='mt-2 flex items-center gap-2 text-xs text-gray-600'>
                                <label className='flex items-center gap-1'>
                                    送信FPS
                                    <input
                                        type="range"
                                        min={1}
                                        max={15}
                                        value={sendFps}
                                        onChange={(e) => setSendFps(Number(e.target.value))}
                                    />
                                    <span className='font-semibold'>{sendFps}fps</span>
                                </label>
                            </div>
                        </div>
                        <div className='flex-1'>
                            <p className='text-sm font-semibold text-gray-700'>相手（受信表示）</p>
                            <div className='mt-2 flex h-56 w-full items-center justify-center rounded-lg bg-black shadow-inner'>
                                {remoteFrame ? (
                                    <img src={remoteFrame} alt="Remote frame" className='h-full w-full object-contain' />
                                ) : (
                                    <span className='text-xs text-gray-300'>フレーム未受信</span>
                                )}
                            </div>
                            <div className='mt-2 text-xs text-gray-600'>
                                {remoteSenderRef.current && <div>送信相手ID: <span className='font-mono text-[11px]'>{remoteSenderRef.current}</span></div>}
                                {lastFrameAt && <div>最終受信: {new Date(lastFrameAt).toLocaleTimeString()}</div>}
                            </div>
                        </div>
                    </div>

                    <div className='flex flex-col gap-2 rounded-lg bg-gray-100 p-3 sm:flex-row sm:items-center sm:justify-between'>
                        <div className='text-sm text-gray-700'>
                            <div>WebSocket: <span className='font-semibold'>{wsStatus}</span></div>
                            <div>カメラ: <span className='font-semibold'>{localReady ? '取得済み' : '未取得'}</span></div>
                            <div>送信: <span className='font-semibold'>{sending ? '実行中 (JPEG over WS)' : '停止中'}</span></div>
                        </div>
                        <div className='flex flex-wrap gap-2 text-sm text-gray-600'>
                            <Button onClick={() => navigator.clipboard?.writeText(shareLink)} variant='default'>
                                招待リンクをコピー
                            </Button>
                            <span className='text-xs text-gray-500'>別ブラウザで同じリンクを開くとフレームが届きます。</span>
                        </div>
                    </div>

                    {infoMessage && <div className='rounded-md bg-blue-50 p-3 text-sm text-blue-700'>{infoMessage}</div>}
                    {error && <div className='rounded-md bg-red-50 p-3 text-sm text-red-700'>{error}</div>}
                </div>
                <canvas ref={canvasRef} className='hidden' />
            </div>
        </WebLayout>
    )
})

export default VideoWebsocket
