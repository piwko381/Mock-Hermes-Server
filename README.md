# MOCK HERMES SERVER

A simple demo of the Hermes server - the heart of a bigger system managing different devices and data.

## The Stack

1. At the heart of the whole system lies an MQTT broker **Eclipse Mosquitto** that manages whole communication between other subsystems.
2. **InfluxDB** stores all the data gathered from different devices on all MQTT topics.
3. A **Telegraf** instance works as a liaison between the Mosquitto and InfluxDB parsing all the incoming data and storing it appropriately on the database.
4. **Grafana** provides transparent dashboards that help visualizing all data collected from different sensors.
5. **Hermes-UI** is a simple web interface that acts as a control panel for toggles / switches.


## Security

To prevent unwated listeners all topics are secured with a password and only specified users are able to read/write to certain topics.  

There are three users needed for the system to work properly:  

- `telegraf_user`
- `mock_pub_user`
- `hermes_ui_user`

They are also specified at ```/mosquitto/config/passwd.example```


### Creating an user:

First user:  
```docker exec -it mosquitto mosquitto_passwd -c /mosquitto/config/passwd <username>```

Every other user:  
```docker exec -it mosquitto mosquitto_passwd /mosquitto/config/passwd <username>```

### User permissions:

User permissions are handled at ```/mosquitto/config/aclfile``` where every user can be greated a permission to read/write/readwrite to any topic.


## Adding another sensor

To add another device sending data, first its user should be [added](#creating-an-user) and granted all necessary permissions in the [aclfile](#user-permissions).

Obviously, you will need a topic for your new device, so come up with one.

For telegraf to gather and save the data correctly, it needs to know the new topic:
```
[[inputs.mqtt_consumer]]
  servers = ["tcp://mosquitto:1883"]
  topics = ["kitchen/sensor", "kitchen/led"] <-- add the topic
  topic_tag = "topic"
  qos = 0
  username = "telegraf_user"
  password = "${MQTT_TELEGRAF_PASS}"
  data_format = "json"
```

InfluxDB will figure out how to handle the new data, but to visualize it you have to, on Grafana, create a data source (if not yet created) and a new dashboard (or edit an existing one).

To configure a dashboard to access the data from an InfluxDB data source, it needs a query that, depending on the data can look something like this:

```
from(bucket: "telemetry")
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r["_measurement"] == "mqtt_consumer")
  |> filter(fn: (r) => r["_field"] == "temperature_c")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> yield(name: "mean")
```  
where "telemetry" is the value of INFLUXDB_BUCKET and "temperature_c" is a field from an MQTT message:
```{"temperature_c": 24.43}```