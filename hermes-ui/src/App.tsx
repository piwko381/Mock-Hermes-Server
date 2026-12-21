import './App.css'
import { useEffect, useMemo, useState, type FormEvent } from "react"
import { useMqtt, type MqttStatus, type TopicAccess } from "./hooks/useMqtt"

const STORAGE_KEY = "hermes-ui.config.v1"

interface SensorConfig {
  id: string
  name: string
  baseTopic: string
}

interface DeviceConfig {
  id: string
  name: string
  topic: string
}

interface PanelConfig {
  sensors: SensorConfig[]
  devices: DeviceConfig[]
}

const DEFAULT_CONFIG: PanelConfig = {
  sensors: [
    { id: "sensor-kitchen", name: "Kitchen sensor", baseTopic: "kitchen/sensor" },
  ],
  devices: [
    { id: "device-kitchen-led", name: "Kitchen LED", topic: "kitchen/led" },
  ],
}

function createId(): string {
  if(typeof crypto !== "undefined" && "randomUUID" in crypto){
    return crypto.randomUUID()
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function normalizeTopic(topic: string): string {
  return topic.trim().replace(/^\/+|\/+$/g, "")
}

function isValidTopic(topic: string): boolean {
  return /^[^\s+#/]+(?:\/[^\s+#/]+)*$/.test(topic)
}

function sensorStatusTopic(sensor: SensorConfig): string {
  return `${normalizeTopic(sensor.baseTopic)}/status`
}

function sensorEnabledTopic(sensor: SensorConfig): string {
  return `${normalizeTopic(sensor.baseTopic)}/enabled`
}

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

function loadConfig(): PanelConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if(!raw) return DEFAULT_CONFIG

    const parsed: unknown = JSON.parse(raw)
    if(typeof parsed !== "object" || parsed === null) return DEFAULT_CONFIG

    const candidate = parsed as { sensors?: unknown; devices?: unknown }
    const sensors = Array.isArray(candidate.sensors)
      ? candidate.sensors.filter((item): item is SensorConfig => (
          typeof item === "object" && item !== null
          && typeof (item as SensorConfig).id === "string"
          && typeof (item as SensorConfig).name === "string"
          && typeof (item as SensorConfig).baseTopic === "string"
        ))
      : DEFAULT_CONFIG.sensors
    const devices = Array.isArray(candidate.devices)
      ? candidate.devices.filter((item): item is DeviceConfig => (
          typeof item === "object" && item !== null
          && typeof (item as DeviceConfig).id === "string"
          && typeof (item as DeviceConfig).name === "string"
          && typeof (item as DeviceConfig).topic === "string"
        ))
      : DEFAULT_CONFIG.devices

    return { sensors, devices }
  } catch {
    return DEFAULT_CONFIG
  }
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

interface WriteAccess {
  state: "checking" | "ok" | "denied" | "error"
  message?: string
}

type ChipState = "checking" | "ok" | "denied" | "error" | "unconfirmed" | "unknown"

function readChipState(access: TopicAccess | undefined, hasMessage: boolean): ChipState {
  // Receiving a message is definitive proof that this client can read the topic.
  if(hasMessage) return "ok"
  if(!access) return "unknown"
  if(access.state === "pending") return "checking"
  if(access.state === "denied") return "denied"
  // A successful SUBACK only proves the broker accepted the subscription.
  // Read access stays unconfirmed until an actual message arrives.
  return "unconfirmed"
}

function shortTopicLabel(topic: string): string {
  const normalized = topic.replace(/^\/+|\/+$/g, "")
  const lastSegment = normalized.split("/").pop() ?? normalized
  return `/${lastSegment}`
}

function defaultAccessDetail(kind: "read" | "write", state: ChipState): string | undefined {
  if(kind === "read"){
    if(state === "ok") return "a message was received from this topic, so read access is confirmed"
    if(state === "unconfirmed") return "subscription accepted, but no message has been received yet, so read access is unconfirmed"
    if(state === "denied") return "the broker rejected the subscription"
  }
  if(kind === "write"){
    if(state === "ok") return "the broker acknowledged a publish, so write access is confirmed"
    if(state === "denied") return "the broker rejected the publish"
  }
  return undefined
}

function AccessChip({
  kind,
  topic,
  state,
  detail,
}: {
  kind: "read" | "write"
  topic: string
  state: ChipState
  detail?: string
}) {
  const shortTopic = shortTopicLabel(topic)
  const labels: Record<"read" | "write", Record<ChipState, string>> = {
    read: {
      checking: `${shortTopic} read checking…`,
      ok: `${shortTopic} read allowed`,
      denied: `${shortTopic} read denied`,
      error: `${shortTopic} read failed`,
      unconfirmed: `${shortTopic} read unconfirmed`,
      unknown: `${shortTopic} read untested`,
    },
    write: {
      checking: `${shortTopic} write checking…`,
      ok: `${shortTopic} write allowed`,
      denied: `${shortTopic} write denied`,
      error: `${shortTopic} write failed`,
      unconfirmed: `${shortTopic} write unconfirmed`,
      unknown: `${shortTopic} write untested`,
    },
  }

  const explanation = detail ?? defaultAccessDetail(kind, state)
  const title = `${kind === "read" ? "Read" : "Write"} ${topic}${explanation ? ` — ${explanation}` : ""}`

  return (
    <span
      className={`access-chip access-chip--${state}`}
      title={title}
      aria-label={title}
    >
      <span className="access-chip__dot" aria-hidden="true" />
      {labels[kind][state]}
    </span>
  )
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

function EditIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14H6L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  )
}

function SensorForm({
  initialName = "",
  initialBaseTopic = "",
  existingSensors,
  excludeId,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initialName?: string
  initialBaseTopic?: string
  existingSensors: SensorConfig[]
  excludeId?: string
  submitLabel: string
  onSubmit: (values: { name: string; baseTopic: string }) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initialName)
  const [baseTopic, setBaseTopic] = useState(initialBaseTopic)
  const [error, setError] = useState<string | null>(null)

  const normalized = normalizeTopic(baseTopic)
  const previewValid = isValidTopic(normalized)

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const cleanName = name.trim()
    const cleanTopic = normalizeTopic(baseTopic)

    if(!cleanName){
      setError("Give the sensor a name.")
      return
    }
    if(!isValidTopic(cleanTopic)){
      setError("Base topic must look like kitchen/sensor (no spaces, + or #).")
      return
    }
    const duplicate = existingSensors.some(
      (sensor) => sensor.id !== excludeId && normalizeTopic(sensor.baseTopic) === cleanTopic
    )
    if(duplicate){
      setError(`A sensor with base topic "${cleanTopic}" already exists.`)
      return
    }

    onSubmit({ name: cleanName, baseTopic: cleanTopic })
  }

  return (
    <form className="config-form" onSubmit={handleSubmit}>
      <div className="config-form__fields">
        <label className="field">
          <span>Sensor name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Living room sensor"
            autoFocus
          />
        </label>
        <label className="field">
          <span>Base topic</span>
          <input
            value={baseTopic}
            onChange={(event) => setBaseTopic(event.target.value)}
            placeholder="livingroom/sensor"
            spellCheck={false}
            autoComplete="off"
          />
        </label>
      </div>
      <div className="topic-preview">
        <span className="topic-preview__label">Derived topics</span>
        <div className="topic-preview__row">
          <span>Status · read</span>
          <code>{previewValid ? `${normalized}/status` : "…"}</code>
        </div>
        <div className="topic-preview__row">
          <span>Enabled · write</span>
          <code>{previewValid ? `${normalized}/enabled` : "…"}</code>
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="submit" className="btn btn--primary">{submitLabel}</button>
        <button type="button" className="btn btn--ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

function DeviceForm({
  initialName = "",
  initialTopic = "",
  existingDevices,
  excludeId,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initialName?: string
  initialTopic?: string
  existingDevices: DeviceConfig[]
  excludeId?: string
  submitLabel: string
  onSubmit: (values: { name: string; topic: string }) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initialName)
  const [topic, setTopic] = useState(initialTopic)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const cleanName = name.trim()
    const cleanTopic = normalizeTopic(topic)

    if(!cleanName){
      setError("Give the device a name.")
      return
    }
    if(!isValidTopic(cleanTopic)){
      setError("Topic must look like kitchen/led (no spaces, + or #).")
      return
    }
    const duplicate = existingDevices.some(
      (device) => device.id !== excludeId && normalizeTopic(device.topic) === cleanTopic
    )
    if(duplicate){
      setError(`A device with topic "${cleanTopic}" already exists.`)
      return
    }

    onSubmit({ name: cleanName, topic: cleanTopic })
  }

  return (
    <form className="config-form" onSubmit={handleSubmit}>
      <div className="config-form__fields">
        <label className="field">
          <span>Device name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Living room lamp"
            autoFocus
          />
        </label>
        <label className="field">
          <span>Topic</span>
          <input
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
            placeholder="livingroom/led"
            spellCheck={false}
            autoComplete="off"
          />
        </label>
      </div>
      <div className="topic-preview">
        <span className="topic-preview__label">Payloads</span>
        <div className="topic-preview__row">
          <span>Turn on</span>
          <code>{'{"status": true}'}</code>
        </div>
        <div className="topic-preview__row">
          <span>Turn off</span>
          <code>{'{"status": false}'}</code>
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="submit" className="btn btn--primary">{submitLabel}</button>
        <button type="button" className="btn btn--ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

function SensorCard({
  sensor,
  message,
  hasMessage,
  statusAccess,
  write,
  connected,
  existingSensors,
  onToggle,
  onSave,
  onDelete,
}: {
  sensor: SensorConfig
  message: { payload: string; receivedAt: number } | undefined
  hasMessage: boolean
  statusAccess: TopicAccess | undefined
  write: WriteAccess | undefined
  connected: boolean
  existingSensors: SensorConfig[]
  onToggle: () => void
  onSave: (values: { name: string; baseTopic: string }) => void
  onDelete: () => void
}) {
  const [editing, setEditing] = useState(false)

  const statusTopic = sensorStatusTopic(sensor)
  const enabledTopic = sensorEnabledTopic(sensor)
  const sensorStatus = parseSensorStatus(message?.payload)
  const sensorEnabled = sensorStatus === true
  const readState = readChipState(statusAccess, hasMessage)
  const readDenied = statusAccess?.state === "denied"
  const writeState: ChipState = write?.state ?? "unknown"
  const writing = write?.state === "checking"
  const canToggle = connected && sensorStatus !== null && !writing && !readDenied

  if(editing){
    return (
      <div className="control-card control-card--editing">
        <SensorForm
          initialName={sensor.name}
          initialBaseTopic={sensor.baseTopic}
          existingSensors={existingSensors}
          excludeId={sensor.id}
          submitLabel="Save sensor"
          onSubmit={(values) => {
            onSave(values)
            setEditing(false)
          }}
          onCancel={() => setEditing(false)}
        />
      </div>
    )
  }

  return (
    <div className="control-card">
      <div className="control-card__top">
        <div className="control-card__identity">
          <span className={`device-dot ${sensorEnabled ? "device-dot--on" : sensorStatus === false ? "device-dot--off" : "device-dot--unknown"}`} />
          <div className="control-card__titles">
            <h3>{sensor.name}</h3>
            <code>{sensor.baseTopic}</code>
          </div>
        </div>
        <div className="control-card__actions">
          <span className={`state-badge ${sensorEnabled ? "state-badge--on" : sensorStatus === false ? "state-badge--off" : "state-badge--unknown"}`}>
            {sensorStatus === null ? "Unknown" : sensorEnabled ? "Enabled" : "Disabled"}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Edit ${sensor.name}`}
            title="Edit sensor"
            onClick={() => setEditing(true)}
          >
            <EditIcon />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--danger"
            aria-label={`Delete ${sensor.name}`}
            title="Delete sensor"
            onClick={onDelete}
          >
            <TrashIcon />
          </button>
        </div>
      </div>

      <dl className="meta-list">
        <div>
          <dt>Last status</dt>
          <dd className="meta-list__value">{message?.payload ?? "No message yet"}</dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>{formatTime(message?.receivedAt)}</dd>
        </div>
      </dl>

      <div className="access-row">
        <AccessChip kind="read" topic={statusTopic} state={readState} detail={statusAccess?.error} />
        <AccessChip kind="write" topic={enabledTopic} state={writeState} detail={write?.message} />
      </div>

      {readDenied && (
        <div className="alert alert--error" role="alert">
          No read access to <code>{statusTopic}</code>
          {statusAccess?.error ? ` (${statusAccess.error})` : ""}. Check the ACL entry for this UI user.
        </div>
      )}
      {write?.state === "denied" && (
        <div className="alert alert--error" role="alert">
          Write to <code>{enabledTopic}</code> was rejected: {write.message ?? "Not authorized"}.
        </div>
      )}
      {write?.state === "error" && (
        <div className="alert alert--warn" role="alert">
          Publishing to <code>{enabledTopic}</code> failed: {write.message ?? "Unknown error"}.
        </div>
      )}

      <div className="control-row">
        <div>
          <p className="control-row__label">{sensorEnabled ? "Stop data flow" : "Start data flow"}</p>
          <p className="control-row__hint">
            {readDenied
              ? `Read access to ${statusTopic} is missing`
              : sensorStatus === null
                ? "Waiting for sensor status…"
                : `Publishes to ${enabledTopic}`}
          </p>
        </div>
        <Switch
          checked={sensorEnabled}
          onChange={onToggle}
          disabled={!canToggle}
          label={sensorEnabled ? `Disable ${sensor.name}` : `Enable ${sensor.name}`}
        />
      </div>
    </div>
  )
}

function DeviceCard({
  device,
  isOn,
  write,
  connected,
  existingDevices,
  onToggle,
  onSave,
  onDelete,
}: {
  device: DeviceConfig
  isOn: boolean
  write: WriteAccess | undefined
  connected: boolean
  existingDevices: DeviceConfig[]
  onToggle: () => void
  onSave: (values: { name: string; topic: string }) => void
  onDelete: () => void
}) {
  const [editing, setEditing] = useState(false)

  const topic = normalizeTopic(device.topic)
  const writeState: ChipState = write?.state ?? "unknown"
  const writing = write?.state === "checking"
  const canToggle = connected && !writing

  if(editing){
    return (
      <div className="control-card control-card--editing">
        <DeviceForm
          initialName={device.name}
          initialTopic={device.topic}
          existingDevices={existingDevices}
          excludeId={device.id}
          submitLabel="Save device"
          onSubmit={(values) => {
            onSave(values)
            setEditing(false)
          }}
          onCancel={() => setEditing(false)}
        />
      </div>
    )
  }

  return (
    <div className={`control-card control-card--toggle ${isOn ? "control-card--active" : ""}`}>
      <div className="control-card__top">
        <div className="control-card__identity">
          <span className={`device-dot ${isOn ? "device-dot--on" : "device-dot--off"}`} />
          <div className="control-card__titles">
            <h3>{device.name}</h3>
            <code>{device.topic}</code>
          </div>
        </div>
        <div className="control-card__actions">
          <span className={`state-badge ${isOn ? "state-badge--on" : "state-badge--off"}`}>
            {isOn ? "On" : "Off"}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Edit ${device.name}`}
            title="Edit device"
            onClick={() => setEditing(true)}
          >
            <EditIcon />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--danger"
            aria-label={`Delete ${device.name}`}
            title="Delete device"
            onClick={onDelete}
          >
            <TrashIcon />
          </button>
        </div>
      </div>

      <div className="access-row">
        <AccessChip kind="write" topic={topic} state={writeState} detail={write?.message} />
      </div>

      {write?.state === "denied" && (
        <div className="alert alert--error" role="alert">
          Write to <code>{topic}</code> was rejected: {write.message ?? "Not authorized"}.
        </div>
      )}
      {write?.state === "error" && (
        <div className="alert alert--warn" role="alert">
          Publishing to <code>{topic}</code> failed: {write.message ?? "Unknown error"}.
        </div>
      )}

      <div className="control-row">
        <div>
          <p className="control-row__label">{device.name} is {isOn ? "on" : "off"}</p>
          <p className="control-row__hint">Publishes {'{"status": '}{isOn ? "true" : "false"}{'}'} to {topic}</p>
        </div>
        <Switch
          checked={isOn}
          onChange={onToggle}
          disabled={!canToggle}
          label={isOn ? `Turn ${device.name} off` : `Turn ${device.name} on`}
        />
      </div>
    </div>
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

  const [config, setConfig] = useState<PanelConfig>(() => loadConfig())
  const [addingSensor, setAddingSensor] = useState(false)
  const [addingDevice, setAddingDevice] = useState(false)
  const [deviceStates, setDeviceStates] = useState<Record<string, boolean>>({})
  const [writeAccess, setWriteAccess] = useState<Record<string, WriteAccess>>({})

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
    } catch {
      // Storage may be unavailable; the panel still works for this session.
    }
  }, [config])

  const sensorTopics = useMemo(
    () => config.sensors.map((sensor) => sensorStatusTopic(sensor)),
    [config.sensors]
  )

  const { status, messages, publishAsync, topicAccess, receivedTopics } = useMqtt(
    brokerUrl,
    sensorTopics,
    mqttOptions
  )

  const isConnected = status === "connected"
  const statusMeta = STATUS_META[status]

  const runPublish = async (
    topic: string,
    payload: string | Record<string, unknown>
  ) => {
    setWriteAccess((prev) => ({ ...prev, [topic]: { state: "checking" } }))
    const result = await publishAsync(topic, payload, { qos: 1 })
    setWriteAccess((prev) => ({
      ...prev,
      [topic]: result.ok
        ? { state: "ok" }
        : {
            state: result.denied ? "denied" : "error",
            message: result.error ?? "Publish failed",
          },
    }))
    return result
  }

  const handleSensorToggle = (sensor: SensorConfig) => {
    const current = parseSensorStatus(messages[sensorStatusTopic(sensor)]?.payload)
    if(current === null) return
    const nextValue = current ? "0" : "1"
    void runPublish(sensorEnabledTopic(sensor), nextValue)
  }

  const handleDeviceToggle = async (device: DeviceConfig) => {
    const next = !(deviceStates[device.id] ?? false)
    const result = await runPublish(normalizeTopic(device.topic), { status: next })
    if(result.ok){
      setDeviceStates((prev) => ({ ...prev, [device.id]: next }))
    }
  }

  const addSensor = (values: { name: string; baseTopic: string }) => {
    setConfig((prev) => ({
      ...prev,
      sensors: [...prev.sensors, { id: createId(), ...values }],
    }))
    setAddingSensor(false)
  }

  const saveSensor = (id: string, values: { name: string; baseTopic: string }) => {
    const previous = config.sensors.find((sensor) => sensor.id === id)
    if(previous){
      const oldStatus = sensorStatusTopic(previous)
      const oldEnabled = sensorEnabledTopic(previous)
      if(oldStatus !== sensorStatusTopic({ ...previous, ...values })){
        setWriteAccess((prev) => {
          const next = { ...prev }
          delete next[oldEnabled]
          return next
        })
      }
    }
    setConfig((prev) => ({
      ...prev,
      sensors: prev.sensors.map((sensor) => (
        sensor.id === id ? { ...sensor, ...values } : sensor
      )),
    }))
  }

  const deleteSensor = (sensor: SensorConfig) => {
    if(!window.confirm(`Delete sensor "${sensor.name}"?`)) return
    setConfig((prev) => ({
      ...prev,
      sensors: prev.sensors.filter((item) => item.id !== sensor.id),
    }))
  }

  const addDevice = (values: { name: string; topic: string }) => {
    setConfig((prev) => ({
      ...prev,
      devices: [...prev.devices, { id: createId(), ...values }],
    }))
    setAddingDevice(false)
  }

  const saveDevice = (id: string, values: { name: string; topic: string }) => {
    const previous = config.devices.find((device) => device.id === id)
    if(previous && normalizeTopic(previous.topic) !== values.topic){
      setDeviceStates((prev) => ({ ...prev, [id]: false }))
      setWriteAccess((prev) => {
        const next = { ...prev }
        delete next[normalizeTopic(previous.topic)]
        return next
      })
    }
    setConfig((prev) => ({
      ...prev,
      devices: prev.devices.map((device) => (
        device.id === id ? { ...device, ...values } : device
      )),
    }))
  }

  const deleteDevice = (device: DeviceConfig) => {
    if(!window.confirm(`Delete device "${device.name}"?`)) return
    setConfig((prev) => ({
      ...prev,
      devices: prev.devices.filter((item) => item.id !== device.id),
    }))
    setDeviceStates((prev) => {
      const next = { ...prev }
      delete next[device.id]
      return next
    })
    setWriteAccess((prev) => {
      const next = { ...prev }
      delete next[normalizeTopic(device.topic)]
      return next
    })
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
            <div className="panel__title-row">
              <div className="panel__icon panel__icon--sensor" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
                  <circle cx="12" cy="12" r="2.5" />
                </svg>
              </div>
              <div>
                <h2 id="sensor-panel-title">Sensor data flow</h2>
                <p className="panel__subtitle">Each base topic uses <code>/status</code> and <code>/enabled</code>.</p>
              </div>
            </div>
            <button
              type="button"
              className="btn btn--small btn--primary"
              onClick={() => setAddingSensor((open) => !open)}
            >
              {addingSensor ? "Close" : "+ Add sensor"}
            </button>
          </div>

          {config.sensors.length === 0 && !addingSensor && (
            <p className="empty-state">No sensors configured yet. Add a base topic to control its data flow.</p>
          )}

          {config.sensors.map((sensor) => (
            <SensorCard
              key={sensor.id}
              sensor={sensor}
              message={messages[sensorStatusTopic(sensor)]}
              hasMessage={
                messages[sensorStatusTopic(sensor)] !== undefined
                || receivedTopics.has(sensorStatusTopic(sensor))
              }
              statusAccess={topicAccess[sensorStatusTopic(sensor)]}
              write={writeAccess[sensorEnabledTopic(sensor)]}
              connected={isConnected}
              existingSensors={config.sensors}
              onToggle={() => handleSensorToggle(sensor)}
              onSave={(values) => saveSensor(sensor.id, values)}
              onDelete={() => deleteSensor(sensor)}
            />
          ))}

          {addingSensor && (
            <div className="control-card control-card--editing">
              <SensorForm
                existingSensors={config.sensors}
                submitLabel="Add sensor"
                onSubmit={addSensor}
                onCancel={() => setAddingSensor(false)}
              />
            </div>
          )}
        </section>

        <section className="panel" aria-labelledby="devices-panel-title">
          <div className="panel__header">
            <div className="panel__title-row">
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
            <button
              type="button"
              className="btn btn--small btn--primary"
              onClick={() => setAddingDevice((open) => !open)}
            >
              {addingDevice ? "Close" : "+ Add device"}
            </button>
          </div>

          {config.devices.length === 0 && !addingDevice && (
            <p className="empty-state">No device toggles configured yet. Add a topic to control a device.</p>
          )}

          {config.devices.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              isOn={deviceStates[device.id] ?? false}
              write={writeAccess[normalizeTopic(device.topic)]}
              connected={isConnected}
              existingDevices={config.devices}
              onToggle={() => void handleDeviceToggle(device)}
              onSave={(values) => saveDevice(device.id, values)}
              onDelete={() => deleteDevice(device)}
            />
          ))}

          {addingDevice && (
            <div className="control-card control-card--editing">
              <DeviceForm
                existingDevices={config.devices}
                submitLabel="Add device"
                onSubmit={addDevice}
                onCancel={() => setAddingDevice(false)}
              />
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
