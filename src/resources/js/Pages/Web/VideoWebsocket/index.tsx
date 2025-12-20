import Button from '@/Components/Button'
import TextInput from '@/Components/TextInput'
import TitleText from '@/Components/TitleText'
import WebLayout from '@/Layouts/WebLayout'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

type Props = {
    initialRoom?: string | null
}

type WsMessage = {
    type: 'join' | 'peer-joined' | 'peer-left' | 'chunk' | 'leave'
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

const bufferToBase64 = (buffer: ArrayBuffer) => {
    const bytes = new Uint8Array(buffer)
    let binary = ''
    bytes.forEach((b) => { binary += String.fromCharCode(b) })
    return btoa(binary)
}

const base64ToUint8Array = (base64: string) => {
    const binary = atob(base64)
    const len = binary.length
    const bytes = new Uint8Array(len)
    for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i)
    }
    return bytes
}

const VideoWebsocket = React.memo(function VideoWebsocket({ initialRoom }: Props) {
    const [roomId, setRoomId] = useState(() => getInitialRoom(initialRoom))
    const [roomInput, setRoomInput] = useState(() => getInitialRoom(initialRoom))
    const [wsStatus, setWsStatus] = useState<'connecting' | 'open' | 'closed'>('connecting')
    const [error, setError] = useState<string | null>(null)
    const [infoMessage, setInfoMessage] = useState<string | null>(null)
    const [localReady, setLocalReady] = useState(false)
    const [sending, setSending] = useState(false)
    const [remoteActive, setRemoteActive] = useState(false)
    const [lastChunkAt, setLastChunkAt] = useState<number | null>(null)
    const [sendIntervalMs, setSendIntervalMs] = useState(700)
    const clientIdRef = useRef<string>(createClientId())
    const wsRef = useRef<WebSocket | null>(null)
    const localVideoRef = useRef<HTMLVideoElement | null>(null)
    const remoteVideoRef = useRef<HTMLVideoElement | null>(null)
    const localStreamRef = useRef<MediaStream | null>(null)
    const recorderRef = useRef<MediaRecorder | null>(null)
    const recorderMimeRef = useRef<string>('video/webm;codecs=vp8,opus')
    const sendTimerRef = useRef<number | null>(null)
    const remoteSenderRef = useRef<string | null>(null)
    const mediaSourceRef = useRef<MediaSource | null>(null)
    const sourceBufferRef = useRef<SourceBuffer | null>(null)
    const chunkQueueRef = useRef<ArrayBuffer[]>([])
    const remoteObjectUrlRef = useRef<string | null>(null)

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

    const resetRemotePlayback = useCallback(() => {
        sourceBufferRef.current?.removeEventListener('updateend', () => undefined)
        sourceBufferRef.current = null
        mediaSourceRef.current?.endOfStream?.()
        mediaSourceRef.current = null
        chunkQueueRef.current = []
        setRemoteActive(false)
        if (remoteVideoRef.current) {
            remoteVideoRef.current.srcObject = null
            remoteVideoRef.current.removeAttribute('src')
            remoteVideoRef.current.load()
        }
        if (remoteObjectUrlRef.current) {
            URL.revokeObjectURL(remoteObjectUrlRef.current)
            remoteObjectUrlRef.current = null
        }
    }, [])

    const appendQueued = useCallback(() => {
        const buffer = sourceBufferRef.current
        if (!buffer || buffer.updating) {
            return
        }
        const next = chunkQueueRef.current.shift()
        if (!next) {
            return
        }
        buffer.appendBuffer(next)
    }, [])

    const ensureRemoteMediaSource = useCallback((mimeType: string) => {
        if (!MediaSource.isTypeSupported(mimeType)) {
            setError(`ブラウザが MIME type ${mimeType} をサポートしていません`)
            return false
        }

        if (!mediaSourceRef.current) {
            const mediaSource = new MediaSource()
            mediaSourceRef.current = mediaSource
            const objectUrl = URL.createObjectURL(mediaSource)
            remoteObjectUrlRef.current = objectUrl
            if (remoteVideoRef.current) {
                remoteVideoRef.current.src = objectUrl
            }
            mediaSource.onsourceopen = () => {
                if (!mediaSourceRef.current || sourceBufferRef.current) {
                    return
                }
                const buffer = mediaSourceRef.current.addSourceBuffer(mimeType)
                sourceBufferRef.current = buffer
                buffer.addEventListener('updateend', appendQueued)
                appendQueued()
            }
            return true
        }

        if (!sourceBufferRef.current) {
            mediaSourceRef.current.addEventListener('sourceopen', () => {
                if (sourceBufferRef.current) {
                    return
                }
                const buffer = mediaSourceRef.current?.addSourceBuffer(mimeType)
                if (buffer) {
                    sourceBufferRef.current = buffer
                    buffer.addEventListener('updateend', appendQueued)
                    appendQueued()
                }
            })
        }

        return true
    }, [appendQueued])

    const handleChunk = useCallback((payload: { data: string, mimeType: string }) => {
        if (!payload?.data || !payload?.mimeType) {
            return
        }
        const supported = ensureRemoteMediaSource(payload.mimeType)
        if (!supported) {
            return
        }
        const bytes = base64ToUint8Array(payload.data)
        chunkQueueRef.current.push(bytes.buffer)
        appendQueued()
        setRemoteActive(true)
        setLastChunkAt(Date.now())
    }, [appendQueued, ensureRemoteMediaSource])

    const handleIncoming = useCallback((message: WsMessage) => {
        if (message.roomId !== roomId || message.senderId === clientIdRef.current) {
            return
        }

        if (message.type === 'peer-joined') {
            remoteSenderRef.current = message.senderId
            setInfoMessage('相手が入室しました（WebSocket でエンコード済みチャンクを送受信します）')
            return
        }

        if (message.type === 'peer-left' || message.type === 'leave') {
            remoteSenderRef.current = null
            resetRemotePlayback()
            setInfoMessage('相手が退出しました')
            return
        }

        if (message.type === 'chunk') {
            handleChunk(message.payload as { data: string, mimeType: string })
            return
        }
    }, [handleChunk, resetRemotePlayback, roomId])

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
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
            recorderRef.current.stop()
        }
        recorderRef.current = null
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

    const startLocalMedia = useCallback(async () => {
        if (localReady) {
            return
        }
        if (!navigator.mediaDevices?.getUserMedia) {
            setError('お使いのブラウザではカメラ・マイクへのアクセスが許可されていません')
            return
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
            localStreamRef.current = stream
            if (localVideoRef.current) {
                localVideoRef.current.srcObject = stream
            }

            const candidateMime = [
                'video/webm;codecs=vp8,opus',
                'video/webm;codecs=vp8',
                'video/webm',
            ].find((mime) => MediaRecorder.isTypeSupported(mime))
            recorderMimeRef.current = candidateMime ?? 'video/webm'

            setLocalReady(true)
            setError(null)
            setInfoMessage('カメラ/マイクを取得しました。WebSocketでエンコード済みチャンクを送ります（遅延大きめのデモ）。')
        } catch (err) {
            console.error(err)
            setError('カメラ・マイクの取得に失敗しました。ブラウザの権限設定を確認してください。')
        }
    }, [localReady])

    const sendChunk = useCallback(async (blob: Blob) => {
        const buffer = await blob.arrayBuffer()
        const base64 = bufferToBase64(buffer)
        sendMessage({ type: 'chunk', payload: { data: base64, mimeType: recorderMimeRef.current } })
    }, [sendMessage])

    const startSending = useCallback(() => {
        if (!localReady) {
            setError('カメラ/マイクをオンにしてから送信してください')
            return
        }
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
            setError('WebSocket が未接続です')
            return
        }
        if (!localStreamRef.current) {
            setError('ローカルの映像が取得できていません')
            return
        }

        stopSending()

        const recorder = new MediaRecorder(localStreamRef.current, {
            mimeType: recorderMimeRef.current,
            videoBitsPerSecond: 750_000,
            audioBitsPerSecond: 64_000,
        })
        recorderRef.current = recorder
        recorder.ondataavailable = (event) => {
            if (event.data && event.data.size > 0) {
                void sendChunk(event.data)
            }
        }
        recorder.onerror = (event) => {
            console.error(event.error)
            setError('MediaRecorder エラーが発生しました')
            stopSending()
        }

        recorder.start(sendIntervalMs)
        setSending(true)
        setInfoMessage(`WebSocketで ${Math.round(1000 / sendIntervalMs)}fps 目安のチャンク送信中（遅延と帯域が増えるデモ）`)
    }, [localReady, sendChunk, sendIntervalMs, stopSending])

    const leaveRoom = useCallback(() => {
        stopSending()
        sendMessage({ type: 'leave' })
        remoteSenderRef.current = null
        resetRemotePlayback()
        stopLocalStream()
    }, [resetRemotePlayback, sendMessage, stopLocalStream, stopSending])

    const switchRoom = useCallback(() => {
        const trimmed = roomInput.trim() || 'lobby'
        if (trimmed === roomId) {
            return
        }
        leaveRoom()
        setRoomId(trimmed)
        syncRoomToUrl(trimmed)
        setInfoMessage(`ルームを ${trimmed} に変更しました。同じURLを共有してください。`)
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            sendMessage({ type: 'join' })
        }
    }, [leaveRoom, roomId, roomInput, sendMessage, syncRoomToUrl])

    useEffect(() => {
        connectWebSocket()
        return () => {
            wsRef.current?.close()
        }
    }, [connectWebSocket])

    useEffect(() => {
        return () => {
            stopSending()
            stopLocalStream()
            resetRemotePlayback()
        }
    }, [resetRemotePlayback, stopLocalStream, stopSending])

    useEffect(() => {
        if (sending) {
            stopSending()
            startSending()
        }
    }, [sendIntervalMs, sending, startSending, stopSending])

    return (
        <WebLayout>
            <div className='mx-auto flex w-full max-w-5xl flex-col gap-6 p-4'>
                <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
                    <TitleText>WebSocket 映像/音声チャンク送信デモ</TitleText>
                    <div className='text-xs text-gray-500'>Room ID: {roomId}</div>
                </div>
                <p className='text-sm text-gray-600'>
                    WebRTC を使わず WebSocket だけで MediaRecorder のチャンク（webm/opus+vp8）を送受信します。
                    コーデック管理や遅延吸収を自前でやらないため遅延・帯域消費が大きいことを確認するためのデモです。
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
                            <p className='text-xs text-gray-500'>同じルーム名で開いたブラウザ同士にチャンクを中継します。</p>
                        </div>
                        <div className='flex flex-wrap gap-2'>
                            <Button onClick={connectWebSocket} disabled={wsStatus === 'open'} variant='default'>
                                WebSocket再接続
                            </Button>
                            <Button onClick={startLocalMedia} variant='blue' disabled={localReady}>
                                カメラ/マイクをオン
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
                                    送信間隔(ms)
                                    <input
                                        type="range"
                                        min={200}
                                        max={2000}
                                        step={100}
                                        value={sendIntervalMs}
                                        onChange={(e) => setSendIntervalMs(Number(e.target.value))}
                                    />
                                    <span className='font-semibold'>{sendIntervalMs}ms</span>
                                </label>
                                <span className='text-[11px] text-gray-500'>短くするほど帯域とCPU負荷↑・遅延↓（ただしWebSocketでは限界大）</span>
                            </div>
                        </div>
                        <div className='flex-1'>
                            <p className='text-sm font-semibold text-gray-700'>相手（受信再生）</p>
                            <video ref={remoteVideoRef} autoPlay playsInline controls className='mt-2 h-56 w-full rounded-lg bg-black object-contain shadow-inner' />
                            <div className='mt-2 text-xs text-gray-600'>
                                {remoteSenderRef.current && <div>送信相手ID: <span className='font-mono text-[11px]'>{remoteSenderRef.current}</span></div>}
                                {lastChunkAt && <div>最終受信: {new Date(lastChunkAt).toLocaleTimeString()}</div>}
                                <div>再生状態: {remoteActive ? 'チャンク受信中 (高遅延想定)' : '未受信'}</div>
                            </div>
                        </div>
                    </div>

                    <div className='flex flex-col gap-2 rounded-lg bg-gray-100 p-3 sm:flex-row sm:items-center sm:justify-between'>
                        <div className='text-sm text-gray-700'>
                            <div>WebSocket: <span className='font-semibold'>{wsStatus}</span></div>
                            <div>カメラ/マイク: <span className='font-semibold'>{localReady ? '取得済み' : '未取得'}</span></div>
                            <div>送信: <span className='font-semibold'>{sending ? 'MediaRecorderチャンク送信中' : '停止中'}</span></div>
                        </div>
                        <div className='flex flex-wrap gap-2 text-sm text-gray-600'>
                            <Button onClick={() => navigator.clipboard?.writeText(shareLink)} variant='default'>
                                招待リンクをコピー
                            </Button>
                            <span className='text-xs text-gray-500'>別ブラウザで同じリンクを開くとチャンクが届きます。</span>
                        </div>
                    </div>

                    {infoMessage && <div className='rounded-md bg-blue-50 p-3 text-sm text-blue-700'>{infoMessage}</div>}
                    {error && <div className='rounded-md bg-red-50 p-3 text-sm text-red-700'>{error}</div>}
                </div>
            </div>
        </WebLayout>
    )
})

export default VideoWebsocket
