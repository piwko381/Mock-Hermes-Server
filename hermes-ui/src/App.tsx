import './App.css'
import { useMemo } from "react"
import { useMqtt } from "./hooks/useMqtt"

interface SensorPayload {
  sensor?: string
  temperature_c?: number
  unit?: string
}

function parseSensorPayload(raw: string | undefined): SensorPayload | null {
  if(!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if(typeof parsed === "object" && parsed !== null){
      return parsed as SensorPayload
    }
    return null
  } catch {
    return null
  }
}


export default function App() {
  const brokerUrl = import.meta.env.VITE_MQTT_URL as string | undefined
  const username = import.meta.env.VITE_MQTT_USERNAME as string | undefined
  const password = import.meta.env.VITE_MQTT_PASSWORD as string | undefined

  const mqttOptions = useMemo(
    () => ({
      username,
      password,
    }),
    [username, password]
  )

  const { status, lastMessage, publish } = useMqtt(
    brokerUrl,
    ["kitchen/sensor"],
    mqttOptions
  )

  useMemo(
    () => parseSensorPayload(lastMessage?.payload),
    [lastMessage?.payload]
  )

  return (
    <div>
      <p>Status: {status}</p>
      <button
        type="button"
        onClick={() => publish("kitchen/led", { status: true }, { qos: 1 })}
      >
        Toggle 
      </button>
    </div>
  )
}
