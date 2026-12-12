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

export function useMqtt(
    brokerUrl: string | undefined,
    topics: readonly string[] = [],
    options: IClientOptions = {}
){
    const [status, setStatus] = useState<MqttStatus>(brokerUrl ? "connecting": "idle")
    const [lastMessage, setLastMessage] = useState<MqttMessage | null>(null)
    const clientRef = useRef<MqttClient | null>(null)

    const topicsKey = JSON.stringify(topics)
    const optionsKey = JSON.stringify(options)

    useEffect(() => {
        if(!brokerUrl){
            setStatus("idle")
            return
        }

        setStatus("connecting")
        const parsedTopics = JSON.parse(topicsKey) as string[]
        const parsedOptions = JSON.parse(optionsKey) as IClientOptions

        const client = mqtt.connect(brokerUrl, {
            clean: true,
            reconnectPeriod: 3000,
            ...parsedOptions,
        })
        clientRef.current = client

        client.on("connect", () => {
            setStatus("connected")
            if(parsedTopics.length> 0){
                client.subscribe(parsedTopics, (err)=> {
                    if(err){
                        console.error("MQTT subscribe error:", err)
                    }
                })
            }
        })

        client.on("reconnect", () => setStatus("reconnecting"))
        client.on("close", () => setStatus("disconnected"))
        client.on("error", (err: Error) => console.error("MQTT error:", err))

        client.on("message", (topic: string, payload: Uint8Array) => {
            const decoder = new TextDecoder("utf-8")
            setLastMessage({
                topic,
                payload: decoder.decode(payload),
                receivedAt: Date.now(),
            })
        })

        return () => {
            client.end(true)
            clientRef.current = null
        }
    }, [brokerUrl, topicsKey, optionsKey])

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

    return { status, lastMessage, publish }
}