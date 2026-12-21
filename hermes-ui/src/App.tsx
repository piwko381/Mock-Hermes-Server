import './App.css'
import { useMemo, useState } from "react"
import { useMqtt, type MqttStatus } from "./hooks/useMqtt"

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

const STATUS_META: Record<MqttStatus, { label: string; tone: "ok" | "warn" | "bad" | "idle" }> = {
  connected: { label: "Connected", tone: "ok" },
  connecting: { label: "Connecting…", tone: "warn" },
  reconnecting: { label: "Reconnecting…", tone: "warn" },
  disconnected: { label: "Disconnected", tone: "bad" },
  idle: { label: "Not configured", tone: "idle" },
}

function formatTime(timestamp: number | undefined): string {
  if(timestamp === undefined) return "—"
  return new Date(timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
}

function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean
  onChange: () => void
  disabled?: boolean
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`switch ${checked ? "switch--on" : ""}`}
      onClick={onChange}
      disabled={disabled}
    >
      <span className="switch__thumb" />
    </button>
  )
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

  const [ledOn, setLedOn] = useState(false)

  const sensorStatusMessage = messages[SENSOR_STATUS_TOPIC]
  const sensorStatus = parseSensorStatus(sensorStatusMessage?.payload)
  const nextSensorValue = sensorStatus === null ? null : sensorStatus ? "0" : "1"
  const sensorEnabled = sensorStatus === true
  const isConnected = status === "connected"
  const statusMeta = STATUS_META[status]

  const handleSensorToggle = () => {
    if(nextSensorValue === null) return
    const published = publish(SENSOR_ENABLED_TOPIC, nextSensorValue, { qos: 1 })
    if(!published){
      console.error("Failed to publish sensor state: MQTT client is not connected")
    }
  }

  const handleLedToggle = () => {
    const next = !ledOn
    const published = publish(LED_TOPIC, { status: next }, { qos: 1 })
    if(!published){
      console.error("Failed to publish LED state: MQTT client is not connected")
      return
    }
    setLedOn(next)
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand__mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2v4" />
              <path d="M12 18v4" />
              <path d="M4.9 4.9l2.9 2.9" />
              <path d="M16.2 16.2l2.9 2.9" />
              <path d="M2 12h4" />
              <path d="M18 12h4" />
              <path d="M4.9 19.1l2.9-2.9" />
              <path d="M16.2 7.8l2.9-2.9" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </div>
          <div>
            <h1 className="brand__title">Hermes Demo</h1>
            <p className="brand__subtitle">Hermes Demo control panel</p>
          </div>
        </div>

        <div className={`broker-pill broker-pill--${statusMeta.tone}`} role="status" aria-live="polite">
          <span className="broker-pill__dot" aria-hidden="true" />
          <div className="broker-pill__text">
            <span className="broker-pill__label">Broker · {statusMeta.label}</span>
            <span className="broker-pill__url">{brokerUrl ?? "No broker URL configured"}</span>
          </div>
        </div>
      </header>

      <main className="dashboard">
        <section className="panel" aria-labelledby="sensor-panel-title">
          <div className="panel__header">
            <div className="panel__icon panel__icon--sensor" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
                <circle cx="12" cy="12" r="2.5" />
              </svg>
            </div>
            <div>
              <h2 id="sensor-panel-title">Sensor data flow</h2>
              <p className="panel__subtitle">Control whether the kitchen sensor publishes data.</p>
            </div>
          </div>

          <div className="control-card">
            <div className="control-card__top">
              <div className="control-card__identity">
                <span className={`device-dot ${sensorEnabled ? "device-dot--on" : sensorStatus === false ? "device-dot--off" : "device-dot--unknown"}`} />
                <div>
                  <h3>Kitchen sensor</h3>
                  <code>{SENSOR_STATUS_TOPIC}</code>
                </div>
              </div>
              <span className={`state-badge ${sensorEnabled ? "state-badge--on" : sensorStatus === false ? "state-badge--off" : "state-badge--unknown"}`}>
                {sensorStatus === null ? "Unknown" : sensorEnabled ? "Enabled" : "Disabled"}
              </span>
            </div>

            <dl className="meta-list">
              <div>
                <dt>Last status</dt>
                <dd className="meta-list__value">{sensorStatusMessage?.payload ?? "No message yet"}</dd>
              </div>
              <div>
                <dt>Updated</dt>
                <dd>{formatTime(sensorStatusMessage?.receivedAt)}</dd>
              </div>
            </dl>

            <div className="control-row">
              <div>
                <p className="control-row__label">{sensorEnabled ? "Stop data flow" : "Start data flow"}</p>
                <p className="control-row__hint">
                  {sensorStatus === null
                    ? "Waiting for sensor status…"
                    : `Publishes to ${SENSOR_ENABLED_TOPIC}`}
                </p>
              </div>
              <Switch
                checked={sensorEnabled}
                onChange={handleSensorToggle}
                disabled={!isConnected || nextSensorValue === null}
                label={sensorEnabled ? "Disable kitchen sensor" : "Enable kitchen sensor"}
              />
            </div>
          </div>
        </section>

        <section className="panel" aria-labelledby="devices-panel-title">
          <div className="panel__header">
            <div className="panel__icon panel__icon--devices" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 18h6" />
                <path d="M10 22h4" />
                <path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2V17h6v-.3c0-.8.4-1.5 1-2A7 7 0 0 0 12 2z" />
              </svg>
            </div>
            <div>
              <h2 id="devices-panel-title">Device toggles</h2>
              <p className="panel__subtitle">Switch other connected devices on and off.</p>
            </div>
          </div>

          <div className={`control-card control-card--toggle ${ledOn ? "control-card--active" : ""}`}>
            <div className="control-card__top">
              <div className="control-card__identity">
                <span className={`device-dot ${ledOn ? "device-dot--on" : "device-dot--off"}`} />
                <div>
                  <h3>Kitchen LED</h3>
                  <code>{LED_TOPIC}</code>
                </div>
              </div>
              <span className={`state-badge ${ledOn ? "state-badge--on" : "state-badge--off"}`}>
                {ledOn ? "On" : "Off"}
              </span>
            </div>

            <div className="control-row">
              <div>
                <p className="control-row__label">{ledOn ? "LED is on" : "LED is off"}</p>
                <p className="control-row__hint">Sends status to {LED_TOPIC}</p>
              </div>
              <Switch
                checked={ledOn}
                onChange={handleLedToggle}
                disabled={!isConnected}
                label={ledOn ? "Turn kitchen LED off" : "Turn kitchen LED on"}
              />
            </div>
          </div>
        </section>
      </main>
    </div>
  )
}
