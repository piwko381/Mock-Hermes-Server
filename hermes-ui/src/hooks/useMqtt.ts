import { useCallback, useEffect, useRef, useState } from "react"
import mqtt, { type IClientOptions, type MqttClient } from "mqtt"

export type MqttStatus =
    | "idle"
    | "connecting"
    | "connected"
    | "reconnecting"
    | "disconnected"

export interface MqttMessage {
    topic: string
    payload: string
    receivedAt: number
}

export interface PublishOptions {
    qos?: 0 | 1 | 2
    retain?: boolean
}

export type TopicAccessState = "pending" | "subscribed" | "denied"

export interface TopicAccess {
    state: TopicAccessState
    error?: string
}

export interface PublishResult {
    ok: boolean
    error?: string
    code?: number
    denied?: boolean
}

// The browser MQTT client only supports WebSockets. Accept http(s) URLs as a
// convenience and convert them to their ws(s) equivalents.
function toWebSocketUrl(brokerUrl: string): string {
    const trimmed = brokerUrl.trim()
    if(trimmed.startsWith("http://")){
        return `ws://${trimmed.slice("http://".length)}`
    }
    if(trimmed.startsWith("https://")){
        return `wss://${trimmed.slice("https://".length)}`
    }
    return trimmed
}

function isDeniedReasonCode(code: number | undefined): boolean {
    // MQTT 5: 135 = Not authorized, 5 = Not authorized (connack/reason alias).
    return code === 135 || code === 5
}

export function useMqtt(
    brokerUrl: string | undefined,
    topics: readonly string[] = [],
    options: IClientOptions = {}
){
    const [status, setStatus] = useState<MqttStatus>(brokerUrl ? "connecting": "idle")
    const [messages, setMessages] = useState<Record<string, MqttMessage>>({})
    const [lastMessage, setLastMessage] = useState<MqttMessage | null>(null)
    const [topicAccess, setTopicAccess] = useState<Record<string, TopicAccess>>({})
    const [receivedTopics, setReceivedTopics] = useState<Set<string>>(() => new Set())
    const clientRef = useRef<MqttClient | null>(null)
    const desiredTopicsRef = useRef<string[]>([...topics])
    const activeTopicsRef = useRef<Set<string>>(new Set())

    const topicsKey = JSON.stringify(topics)
    const optionsKey = JSON.stringify(options)

    const subscribeTopic = useCallback((client: MqttClient, topic: string) => {
        if(!desiredTopicsRef.current.includes(topic)) return
        activeTopicsRef.current.add(topic)
        setTopicAccess((prev) => ({ ...prev, [topic]: { state: "pending" } }))

        client.subscribe(topic, { qos: 0 }, (err, granted) => {
            // Ignore callbacks for topics that were removed while subscribing.
            if(!desiredTopicsRef.current.includes(topic)) return

            const grantedList = granted ?? []
            const rejectedByQos = grantedList.some((grant) => (grant.qos & 0x80) !== 0)
            if(err || rejectedByQos){
                const code = (err as { code?: number } | null)?.code
                    ?? (rejectedByQos ? 135 : undefined)
                setTopicAccess((prev) => ({
                    ...prev,
                    [topic]: {
                        state: "denied",
                        error: isDeniedReasonCode(code)
                            ? "Not authorized"
                            : err?.message ?? "Subscription rejected by broker",
                    },
                }))
                return
            }

            setTopicAccess((prev) => ({ ...prev, [topic]: { state: "subscribed" } }))
        })
    }, [])

    const syncSubscriptions = useCallback((client: MqttClient) => {
        const desired = desiredTopicsRef.current

        // Drop subscriptions that are no longer part of the panel config.
        for(const topic of Array.from(activeTopicsRef.current)){
            if(!desired.includes(topic)){
                activeTopicsRef.current.delete(topic)
                client.unsubscribe(topic)
                setMessages((prev) => {
                    const next = { ...prev }
                    delete next[topic]
                    return next
                })
                setReceivedTopics((prev) => {
                    if(!prev.has(topic)) return prev
                    const next = new Set(prev)
                    next.delete(topic)
                    return next
                })
                setTopicAccess((prev) => {
                    const next = { ...prev }
                    delete next[topic]
                    return next
                })
            }
        }

        if(!client.connected) return

        for(const topic of desired){
            if(!activeTopicsRef.current.has(topic)){
                subscribeTopic(client, topic)
            }
        }
    }, [subscribeTopic])

    useEffect(() => {
        desiredTopicsRef.current = JSON.parse(topicsKey) as string[]
        const client = clientRef.current

        if(client && client.connected){
            syncSubscriptions(client)
            return
        }

        // Remove stale access info while disconnected/connecting.
        setTopicAccess((prev) => {
            const next: Record<string, TopicAccess> = {}
            for(const topic of desiredTopicsRef.current){
                if(prev[topic]){
                    next[topic] = prev[topic]
                }
            }
            return next
        })
    }, [topicsKey, syncSubscriptions])

    useEffect(() => {
        if(!brokerUrl){
            setStatus("idle")
            return
        }

        setStatus("connecting")
        const parsedOptions = JSON.parse(optionsKey) as IClientOptions

        const client = mqtt.connect(toWebSocketUrl(brokerUrl), {
            clean: true,
            reconnectPeriod: 3000,
            protocolVersion: 5,
            resubscribe: false,
            ...parsedOptions,
        })
        const activeTopics = activeTopicsRef.current
        clientRef.current = client
        activeTopics.clear()
        setTopicAccess({})
        setReceivedTopics((prev) => (prev.size === 0 ? prev : new Set()))

        client.on("connect", () => {
            setStatus("connected")
            syncSubscriptions(client)
        })

        client.on("reconnect", () => setStatus("reconnecting"))
        client.on("close", () => {
            activeTopics.clear()
            setStatus("disconnected")
        })
        client.on("error", (err: Error) => console.error("MQTT error:", err))

        client.on("message", (topic: string, payload: Uint8Array) => {
            const decoder = new TextDecoder("utf-8")
            const message: MqttMessage = {
                topic,
                payload: decoder.decode(payload),
                receivedAt: Date.now(),
            }
            setMessages((prev) => ({ ...prev, [topic]: message }))
            setLastMessage(message)
            setReceivedTopics((prev) => {
                if(prev.has(topic)) return prev
                const next = new Set(prev)
                next.add(topic)
                return next
            })
        })

        return () => {
            client.end(true)
            clientRef.current = null
            activeTopics.clear()
        }
    }, [brokerUrl, optionsKey, syncSubscriptions])

    const publish = useCallback(
        (
            topic: string,
            message: string | Record<string, unknown>,
            opts: PublishOptions = { qos: 0, retain: false }
        ): boolean => {
            const client = clientRef.current
            if(!client || !client.connected){
                return false
            }

            const body = typeof message === "string" ? message : JSON.stringify(message)
            client.publish(topic, body, {
                qos: opts.qos ?? 0,
                retain: opts.retain ?? false,
            })
            return true
        },
        []
    )

    const publishAsync = useCallback(
        (
            topic: string,
            message: string | Record<string, unknown>,
            opts: PublishOptions = { qos: 1, retain: false }
        ): Promise<PublishResult> => {
            return new Promise((resolve) => {
                const client = clientRef.current
                if(!client || !client.connected){
                    resolve({ ok: false, error: "Not connected to the broker" })
                    return
                }

                const body = typeof message === "string" ? message : JSON.stringify(message)
                let settled = false

                const timer = window.setTimeout(() => {
                    if(settled) return
                    settled = true
                    resolve({ ok: false, error: "Timed out waiting for broker acknowledgement" })
                }, 6000)

                client.publish(topic, body, {
                    qos: opts.qos ?? 1,
                    retain: opts.retain ?? false,
                }, (err, packet) => {
                    if(settled) return
                    settled = true
                    window.clearTimeout(timer)

                    if(err){
                        const packetCode = packet && "reasonCode" in packet
                            ? (packet as { reasonCode?: number }).reasonCode
                            : undefined
                        const code = (err as { code?: number }).code ?? packetCode
                        const denied = isDeniedReasonCode(code)
                        resolve({
                            ok: false,
                            code,
                            denied,
                            error: denied ? "Not authorized" : err.message,
                        })
                        return
                    }

                    resolve({ ok: true })
                })
            })
        },
        []
    )

    return { status, messages, lastMessage, publish, publishAsync, topicAccess, receivedTopics }
}
