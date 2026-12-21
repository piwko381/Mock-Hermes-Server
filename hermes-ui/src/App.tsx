import './App.css'
import { useMemo } from "react"
import { useMqtt } from "./hooks/useMqtt"

const SENSOR_STATUS_TOPIC = "kitchen/sensor/status"
const SENSOR_ENABLED_TOPIC = "kitchen/sensor/enabled"
const LED_TOPIC = "kitchen/led"

function parseSensorStatus(raw: string | undefined): boolean | null {
  if(raw === undefined) return null

  const value = raw.trim().toLowerCase()
  if(value === "1" || value === "true") return true
  if(value === "0" || value === "false") return false

  try {
    const parsed: unknown = JSON.parse(raw)
    if(parsed === 1 || parsed === true) return true
    if(parsed === 0 || parsed === false) return false
    if(typeof parsed === "object" && parsed !== null && "status" in parsed){
      const nested = (parsed as { status?: unknown }).status
      if(nested === 1 || nested === true || nested === "1" || nested === "true") return true
      if(nested === 0 || nested === false || nested === "0" || nested === "false") return false
    }
  } catch {
    // Not JSON, fall through to unknown.
  }

  return null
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

  const { status, messages, publish } = useMqtt(
    brokerUrl,
    [SENSOR_STATUS_TOPIC],
    mqttOptions
  )

  const sensorStatusMessage = messages[SENSOR_STATUS_TOPIC]
  const sensorStatus = parseSensorStatus(sensorStatusMessage?.payload)
  const nextSensorValue = sensorStatus === null ? null : sensorStatus ? "0" : "1"
  const sensorButtonLabel =
    sensorStatus === null
      ? "Waiting for sensor status"
      : sensorStatus
        ? "Disable sensor"
        : "Enable sensor"

  const handleSensorToggle = () => {
    if(nextSensorValue === null) return
    const published = publish(SENSOR_ENABLED_TOPIC, nextSensorValue, { qos: 1 })
    if(!published){
      console.error("Failed to publish sensor state: MQTT client is not connected")
    }
  }

  return (
    <div className="app">
      <p>Status: {status}</p>

      <section className="sensor-panel">
        <h2>Kitchen sensor</h2>
        <p>
          <code>{SENSOR_STATUS_TOPIC}</code>:{" "}
          <span>{sensorStatusMessage?.payload ?? "No message yet"}</span>
        </p>
        <p>
          Sensor:{" "}
          {sensorStatus === null ? "Unknown" : sensorStatus ? "Enabled" : "Disabled"}
        </p>
        <button
          type="button"
          onClick={handleSensorToggle}
          disabled={status !== "connected" || nextSensorValue === null}
        >
          {sensorButtonLabel}
        </button>
      </section>

      <button
        type="button"
        onClick={() => publish(LED_TOPIC, { status: true }, { qos: 1 })}
        disabled={status !== "connected"}
      >
        Toggle LED
      </button>
    </div>
  )
}
